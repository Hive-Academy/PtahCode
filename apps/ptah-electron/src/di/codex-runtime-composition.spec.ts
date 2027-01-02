import 'reflect-metadata';
import { container } from 'tsyringe';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BackgroundRunOwner,
  SDK_TOKENS,
  type BackgroundRunRequest,
  type BackgroundRunTarget,
} from '@ptah-extension/agent-sdk';
import { CodexBackgroundRunner } from '@ptah-extension/cli-agent-runtime';
import {
  AUTH_PROVIDERS_TOKENS,
  CodexAccountRefService,
  CodexHomeAuthService,
  NativeApiKeyAccess,
} from '@ptah-extension/auth-providers';
import {
  CODEX_RUNTIME_TOKENS,
  assertCodexApiExecutableSupported,
  type CodexExecutionProfile,
  CodexActiveSkillCatalog,
  CodexRuntime,
  type CodexContext,
  CodexSelectionSnapshot,
} from '@ptah-extension/codex-runtime';
import { CHAT_TOKENS } from '@ptah-extension/rpc-handlers';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { SessionId } from '@ptah-extension/shared';
import {
  createElectronCodexBackgroundPorts,
  createElectronCodexDriverGate,
  createElectronCodexHomeAuth,
  createElectronCodexRouting,
  createElectronCodexScopeFactory,
  resolveElectronCodexUsageRef,
} from './codex-runtime-composition';
import {
  createElectronCodexControls,
  createElectronCodexSessionState,
} from './codex-session-binding';

jest.mock('@ptah-extension/codex-runtime', () => ({
  ...jest.requireActual('@ptah-extension/codex-runtime'),
  assertCodexApiExecutableSupported: jest.fn().mockResolvedValue(undefined),
}));

const platforms = ['linux', 'darwin', 'win32'] as const;
const arches = ['arm64', 'x64'] as const;
const hosts = platforms.flatMap((platform) =>
  arches.flatMap((arch) =>
    [false, true].map((isPackaged) => ({ platform, arch, isPackaged })),
  ),
);

function snapshot(installedVersion: string) {
  return new CodexSelectionSnapshot({
    installedCandidates: async () => ['/installed'],
    bundledCandidate: async () => '/bundled',
    canonicalNativePath: async (path) => path,
    readVersion: async (path) =>
      path === '/installed'
        ? `codex-cli ${installedVersion}`
        : 'codex-cli 0.165.0',
  });
}

/**
 * `resolveElectronCodexUsageRef` is now one delegation to the single resolution path. The rules it
 * delegates to (named, ambient, degraded) are tested on the service and the registry; the cases
 * covering the error text and the launched-home listing live in `codex-usage-roots.spec.ts`.
 */
describe('Electron Codex usage references', () => {
  it('resolves a selected home that discovery does not list', async () => {
    const home = await mkdtemp(join(tmpdir(), 'codex-usage-'));
    try {
      const child = container.createChildContainer();
      const claimForHome = jest.fn().mockResolvedValue({
        ref: 'resolved-ref',
        profileId: null,
        canonicalPath: home,
        routeFingerprint: 'ab',
      });
      child.registerInstance(CodexAccountRefService, {
        claimForHome,
      } as unknown as CodexAccountRefService);
      await expect(
        resolveElectronCodexUsageRef(child, { warn: jest.fn() }, home),
      ).resolves.toBe('resolved-ref');
      expect(claimForHome).toHaveBeenCalledWith(home);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('fails closed when the service cannot establish ownership', async () => {
    const home = await mkdtemp(join(tmpdir(), 'codex-usage-'));
    try {
      const child = container.createChildContainer();
      const refused = Object.assign(
        new Error('The local account operation could not be completed.'),
        {
          code: 'unavailable-storage',
        },
      );
      const claimForHome = jest.fn().mockRejectedValue(refused);
      child.registerInstance(CodexAccountRefService, {
        claimForHome,
      } as unknown as CodexAccountRefService);
      // The refusal must propagate: a guessed reference would pool two accounts in one ledger scope.
      await expect(
        resolveElectronCodexUsageRef(child, { warn: jest.fn() }, home),
      ).rejects.toMatchObject({ code: 'unavailable-storage' });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('Electron Codex session controls', () => {
  it('store the level the user sets in a stopped session on its session record', async () => {
    const id = SessionId.from('77777777-7777-4777-8777-777777777777');
    const scope = container.createChildContainer();
    scope.registerInstance(SDK_TOKENS.CODEX_CHAT_ADAPTER, {
      getSessionToken: () => null,
    });
    const store = {
      getChildUserLevel: jest.fn(async () => undefined),
      setChildUserLevel: jest.fn(async () => 'written' as const),
    };
    const { controls } = createElectronCodexControls(
      scope,
      {
        settingsStore: {
          readGlobal: jest.fn(),
          writeGlobal: jest.fn(async () => undefined),
        },
      } as never,
      createElectronCodexSessionState(scope),
      { settings: () => ({ workspacePath: '/workspace' }) } as never,
      {} as never,
      { streamEventsToWebview: jest.fn() },
      { store, logger: { warn: jest.fn() } },
    );
    await controls.setPermission(id, 'plan', { applyTo: 'global' });
    expect(store.setChildUserLevel).toHaveBeenCalledWith(id, 'plan');
    await scope.dispose();
  });
});

describe('Electron Codex background admission', () => {
  const selection = {
    selected: {
      path: '/fake/codex',
      version: 'test',
      source: 'bundled',
      reason: 'test',
    },
  } as const;

  function fixture(type: string, allowed = true) {
    const probe = jest.fn().mockResolvedValue({
      status: 'signed-in',
      account: { type },
      source: 'provider-cli',
      checkedAt: 1,
    });
    const admit = jest.fn().mockResolvedValue(allowed);
    const requirePayer = jest.fn().mockResolvedValue(undefined);
    const prepareApi = jest.fn().mockResolvedValue({
      apiCredential: { revision: 0, materializeEnv: jest.fn() },
      admitChatDispatch: jest.fn().mockResolvedValue(true),
    });
    const ports = createElectronCodexBackgroundPorts(
      { probe },
      { admit, requirePayer, prepareApi },
      {
        spawnProcess: jest.fn(() => {
          throw new Error('Unexpected spawn');
        }),
      },
      { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    );
    return { ports, probe, admit, requirePayer, prepareApi };
  }

  it.each([
    ['openai-codex', 'chatgpt', true, 'signed-in'],
    ['codex-api', 'apiKey', true, 'signed-out'],
    ['openai-codex', 'apiKey', true, 'signed-out'],
    ['codex-api', 'chatgpt', true, 'signed-out'],
    ['codex-api', 'unknown', true, 'signed-out'],
    ['openai-codex', 'chatgpt', false, 'signed-out'],
    ['codex-api', 'apiKey', false, 'signed-out'],
  ] as const)(
    'checks %s against %s with admission %s',
    async (providerId, type, allowed, status) => {
      const { ports, probe, admit } = fixture(type, allowed);
      const codexHome = 'test-home';
      const signal = new AbortController().signal;
      await expect(
        ports.readAccount({ codexHome, providerId, selection, signal }),
      ).resolves.toEqual({ status });
      if (providerId === 'codex-api') {
        expect(probe).not.toHaveBeenCalled();
        expect(admit).not.toHaveBeenCalled();
        return;
      }
      expect(probe).toHaveBeenCalledWith(codexHome, {
        executable: selection.selected,
        refresh: true,
      });
      if (status === 'signed-in' || !allowed)
        expect(admit).toHaveBeenCalledWith(codexHome, providerId);
      else expect(admit).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    'forwards the exit promise and checks for displacement during admission (%s)',
    async (displaced) => {
      const cwd = await mkdtemp(join(tmpdir(), 'codex-scope-'));
      const { ports, probe, prepareApi, requirePayer } = fixture('signed-out');
      const target: BackgroundRunTarget = {
        providerId: 'codex-api',
        model: 'test',
        runtime: 'codex-app-server',
        scope: 'mainAgent',
        modelSource: 'pinned',
        authSource: 'pinned',
      };
      const signal = new AbortController().signal;
      const request = {
        providerId: target.providerId,
        model: target.model,
        scope: target.scope,
        role: 'enhancement',
        cwd,
        workspaceRoot: cwd,
        prompt: 'test',
        toolPolicy: 'none',
        ptahMcp: 'off',
        signal,
        maxTurns: 1,
        maxCorrections: 0,
        maxToolEvents: 10,
        timeoutMs: 5000,
      } as BackgroundRunRequest;
      const owner = new BackgroundRunOwner(request, signal);
      owner.setTarget(target);
      const identity = {
        contextId: owner.jobId,
        normalizedHome: cwd,
        processGeneration: 1,
        apiTransport: 'env-key',
        providerId: target.providerId,
        threadId: 'root',
        workspaceId: cwd,
        profileFingerprint: 'fixture',
      };
      if (displaced)
        requirePayer.mockImplementationOnce(async () => {
          identity.processGeneration++;
        });
      const exited = Promise.resolve();
      const live = {
        identity,
        exited,
        readBillingMode: async () => 'api-key',
        reportedSettings: () => ({ model: 'test', effort: null }),
        listModels: async () => [{ model: 'test' }],
        startTurn: jest.fn(async () => ({
          threadId: 'root',
          turnId: 'turn',
          revision: 0,
        })),
        async *events() {
          yield {
            ...identity,
            turnId: 'turn',
            type: 'textFinal',
            itemId: 'answer',
            text: 'Done',
          };
          yield {
            ...identity,
            turnId: 'turn',
            type: 'terminal',
            status: 'completed',
          };
        },
        close: jest.fn(async () => undefined),
      };
      const open = jest
        .spyOn(CodexRuntime.prototype, 'open')
        .mockResolvedValue(live as unknown as CodexContext);
      let receipt: unknown;
      const runner = new CodexBackgroundRunner({
        ...ports,
        resolveExecutable: async () => selection,
        capturePaths: async () => ({
          codexHome: cwd,
          paths: {
            platform: process.platform === 'win32' ? 'win32' : 'posix',
            baseDirectory: cwd,
            entries: { [cwd]: { kind: 'directory', realpath: cwd } },
          },
        }),
        attachmentFactory: { acquire: jest.fn() },
        createScope: async (input) => {
          const scope = await ports.createScope(input);
          return {
            ...scope,
            runtime: {
              async open(...args) {
                const session = await scope.runtime.open(...args);
                receipt = 'exited' in session && session.exited;
                return session;
              },
            },
          };
        },
      });
      try {
        const run = runner.run(request, target, owner);
        if (displaced) {
          await expect(run).rejects.toThrow();
          expect(live.startTurn).not.toHaveBeenCalled();
        } else {
          await expect(run).resolves.toMatchObject({ text: 'Done' });
          expect(live.startTurn).toHaveBeenCalledTimes(1);
        }
        expect(receipt).toBeInstanceOf(Promise);
        expect(receipt).toBe(exited);
        expect(probe).not.toHaveBeenCalled();
        expect(prepareApi).toHaveBeenCalledWith(cwd, selection, owner.signal);
        expect(open.mock.calls[0][4]?.apiCredential).toBe(
          (await prepareApi.mock.results[0].value).apiCredential,
        );
        expect(requirePayer).toHaveBeenCalledWith(
          {
            providerId: target.providerId,
            normalizedHome: cwd,
            apiTransport: 'env-key',
          },
          'api-key',
        );
      } finally {
        open.mockRestore();
        await owner.settle();
        await rm(cwd, { recursive: true, force: true });
      }
      expect(live.close).toHaveBeenCalledTimes(1);
    },
  );
});

describe('Electron Codex runtime composition', () => {
  it('passes only the host-issued chat handle, checking the binary before key access and refusing rotation', async () => {
    const child = container.createChildContainer();
    const gate = createElectronCodexHomeAuth(child);
    const getProviderKey = jest.fn().mockResolvedValue('fake-sentinel');
    child.registerInstance(
      NativeApiKeyAccess,
      new NativeApiKeyAccess({
        getProviderKey,
        setProviderKey: jest.fn(),
        deleteProviderKey: jest.fn(),
      }),
    );
    const open = jest.fn();
    const runtime = gate.guardChatRuntime({ open } as unknown as CodexRuntime);
    const selection = await snapshot('0.177.3').selectForOpen();
    const home = '/test';
    try {
      jest
        .mocked(assertCodexApiExecutableSupported)
        .mockRejectedValueOnce(new Error('unsupported'));
      await expect(gate.prepareApi(home, selection)).rejects.toThrow(
        'unsupported',
      );
      expect(getProviderKey).not.toHaveBeenCalled();
      const api = await gate.prepareApi(home, selection);
      if (!api) throw new Error('Missing fixture credential');
      const profile = Object.freeze({
        normalizedHome: home,
        providerId: 'codex-api',
        mcpServers: [],
        disabledUserMcpServers: ['user'],
        admitChatDispatch: api.admitChatDispatch,
      }) as unknown as CodexExecutionProfile;
      const options = {
        apiCredential: api.apiCredential,
        preserveTurnSettings: true,
      };
      const reserved = { ...profile, disabledUserMcpServers: ['ptah'] };
      await expect(
        runtime.open(reserved, undefined, undefined, selection, options),
      ).rejects.toThrow('codexApiConfigRejected');
      const unknown = {
        apiCredential: { revision: 0, materializeEnv: jest.fn() },
      };
      await expect(
        runtime.open(profile, undefined, undefined, selection, unknown),
      ).rejects.toThrow('codexApiKeyUnavailable');
      await runtime.open(profile, undefined, undefined, selection, options);
      expect(open).toHaveBeenCalledWith(
        profile,
        undefined,
        undefined,
        selection,
        options,
      );
      expect(JSON.stringify(open.mock.calls)).not.toContain('fake-sentinel');
      await expect(
        gate.apiCredentials.isCurrent({
          revision: 0,
          materializeEnv: jest.fn(),
        }),
      ).resolves.toBe(false);
      await expect(api.admitChatDispatch(home, 'codex-api')).resolves.toBe(
        true,
      );
      await expect(api.admitChatDispatch(home, 'openai-codex')).resolves.toBe(
        false,
      );
      await expect(api.admitChatDispatch('/other', 'codex-api')).resolves.toBe(
        false,
      );
      getProviderKey.mockResolvedValue('rotated');
      await expect(api.admitChatDispatch(home, 'codex-api')).resolves.toBe(
        false,
      );
      await expect(
        runtime.open(profile, undefined, undefined, selection, options),
      ).rejects.toThrow('codexApiKeyUnavailable');
      expect(open).toHaveBeenCalledTimes(1);
    } finally {
      await child.dispose();
    }
  });

  it('rejects late subscription evidence and API billing without env-key transport', async () => {
    const child = container.createChildContainer();
    const gate = createElectronCodexHomeAuth(child);
    const home = 'codex-test-home';
    const chat = { normalizedHome: home, providerId: 'openai-codex' };
    const api = { normalizedHome: home, providerId: 'codex-api' };
    const probe = jest.fn(async () => ({
      source: 'provider-cli' as const,
      checkedAt: 1,
      status: 'signed-in' as const,
      account: { type: 'chatgpt' },
    }));
    const owner = new CodexHomeAuthService(() => ({
      probe,
      clearCache: jest.fn(),
      watch: () => ({ dispose: jest.fn() }),
    }));
    child.register(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_AUTH, {
      useValue: owner,
    });
    const { revision } = await owner.snapshot(home);
    let finish!: (ok: boolean) => void;
    const terminal = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const late = gate.requirePayer(chat, 'subscription');
    const command = owner.transition(home, revision, 'chatgpt', () => terminal);
    await expect(late).rejects.toThrow('Codex account unavailable');
    await expect(gate.requirePayer(api, 'api-key')).rejects.toThrow(
      'Codex account unavailable',
    );
    await expect(
      gate.requirePayer({ ...api, apiTransport: 'env-key' }, 'api-key'),
    ).resolves.toBeUndefined();
    expect(await gate.admit(home, 'openai-codex')).toBe(false);
    expect(await gate.admit(home, 'codex-api')).toBe(false);
    finish(false);
    await expect(command).resolves.toBe(false);
    await expect(
      gate.requirePayer(chat, 'subscription'),
    ).resolves.toBeUndefined();
    await expect(gate.requirePayer(chat, 'api-key')).rejects.toThrow(
      'Codex account unavailable',
    );
    await expect(gate.requirePayer(api, 'subscription')).rejects.toThrow(
      'Codex account unavailable',
    );
    expect(await gate.admit(home, 'codex')).toBe(false);
    await child.dispose();
  });

  it('resolves the native driver coordinator when admitting a session', async () => {
    const child = container.createChildContainer();
    const driver = createElectronCodexDriverGate(child);
    const release = jest.fn();
    const admitNative = jest.fn(async () => ({ release }));
    child.register(CHAT_TOKENS.SESSION_DRIVER_LOCK_COORDINATOR, {
      useValue: { admitNative },
    });
    const sessionId = SessionId.from('11111111-1111-4111-8111-111111111111');
    const context = { consumer: 'chat', kind: 'start' } as const;
    const lease = await driver.admit(sessionId, context);
    expect(admitNative).toHaveBeenCalledWith(sessionId, context);
    lease.release();
    expect(release).toHaveBeenCalledTimes(1);
    await child.dispose();
  });
  it.each(hosts)(
    'binds chat on $platform/$arch packaged=$isPackaged',
    async ({ platform, arch, isPackaged }) => {
      expect(
        createElectronCodexRouting({
          platform: { platform, arch },
          isPackaged,
          env: {},
        }).capabilities.nativeCodex,
      ).toBe(true);
      const parent = container.createChildContainer();
      parent.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
        useValue: {
          getConfiguration: jest.fn(
            (_section: string, _key: string, fallback: unknown) => fallback,
          ),
        },
      });
      const selected = snapshot('0.166.0');
      const scope = createElectronCodexScopeFactory({
        parent,
        isPackaged,
        platform: { platform, arch },
        env: {},
        ports: {
          selectionSnapshot: selected,
          spawner: {
            spawnProcess: jest.fn(() => {
              throw new Error('Unexpected spawn');
            }),
          },
          store: {
            persist: jest.fn(async () => undefined),
            markInactive: jest.fn(async () => undefined),
            read: jest.fn(async () => undefined),
          },
          clock: {
            now: () => 0,
            setTimeout: () => ({ dispose: () => undefined }),
          },
          logger: {
            debug: jest.fn(),
            info: jest.fn(),
            warn: jest.fn(),
            error: jest.fn(),
          },
          usage: null,
        },
      })({ request: async () => 'decline' });
      try {
        expect(
          scope.container.resolve(CODEX_RUNTIME_TOKENS.Runtime),
        ).toBeDefined();
        expect(
          scope.container.resolve(CODEX_RUNTIME_TOKENS.SelectionSnapshot),
        ).toBe(selected);
      } finally {
        await scope.dispose();
        await parent.dispose();
      }
    },
  );

  it.each([
    ['0.166.0', 'installed'],
    ['0.164.0', 'bundled'],
  ])(
    'shares selected %s executable with each runtime scope',
    async (version, source) => {
      const selected = snapshot(version);
      const selection = await selected.selectForOpen();
      expect(selection.selected.source).toBe(source);
      const parent = container.createChildContainer();
      parent.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
        useValue: {
          getConfiguration: jest.fn(
            (_section: string, _key: string, fallback: unknown) => fallback,
          ),
        },
      });
      const ports = {
        selectionSnapshot: selected,
        spawner: {
          spawnProcess: jest.fn(() => {
            throw new Error('Unexpected spawn');
          }),
        },
        store: {
          persist: jest.fn(async () => undefined),
          markInactive: jest.fn(async () => undefined),
          read: jest.fn(async () => undefined),
        },
        clock: {
          now: () => 0,
          setTimeout: () => ({ dispose: () => undefined }),
        },
        logger: {
          debug: jest.fn(),
          info: jest.fn(),
          warn: jest.fn(),
          error: jest.fn(),
        },
        usage: null,
      };
      const scope = createElectronCodexScopeFactory({
        parent,
        ports,
        platform: { platform: 'linux', arch: 'arm64' },
        isPackaged: true,
        env: {},
      })({ request: async () => 'decline' });
      try {
        expect(
          scope.container.resolve(CODEX_RUNTIME_TOKENS.SelectionSnapshot),
        ).toBe(selected);
        expect(
          scope.container.resolve(CODEX_RUNTIME_TOKENS.ExecutableSource),
        ).toEqual(selection.selected);
        expect(ports.spawner.spawnProcess).not.toHaveBeenCalled();
      } finally {
        await scope.dispose();
        await parent.dispose();
      }
    },
  );

  it.each([
    ['chat', true],
    ['lane', false],
  ] as const)(
    'registers %s contexts in the main-chat skill catalog: %s',
    async (consumer, registered) => {
      const parent = container.createChildContainer();
      parent.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
        useValue: {
          getConfiguration: jest.fn(
            (_section: string, _key: string, fallback: unknown) => fallback,
          ),
        },
      });
      const catalog = new CodexActiveSkillCatalog();
      parent.register(CODEX_RUNTIME_TOKENS.ActiveSkillCatalog, {
        useValue: catalog,
      });
      const scope = createElectronCodexScopeFactory(
        {
          parent,
          platform: { platform: 'linux', arch: 'arm64' },
          isPackaged: true,
          env: {},
          ports: {
            selectionSnapshot: snapshot('0.166.0'),
            spawner: {
              spawnProcess: jest.fn(() => {
                throw new Error('Unexpected spawn');
              }),
            },
            store: {
              persist: jest.fn(async () => undefined),
              markInactive: jest.fn(async () => undefined),
              read: jest.fn(async () => undefined),
            },
            clock: {
              now: () => 0,
              setTimeout: () => ({ dispose: () => undefined }),
            },
            logger: {
              debug: jest.fn(),
              info: jest.fn(),
              warn: jest.fn(),
              error: jest.fn(),
            },
            usage: null,
          },
        },
        consumer,
      )({ request: async () => 'decline' });
      try {
        // The runtime registers each opened context in this catalog.
        const runtime = scope.container.resolve(
          CODEX_RUNTIME_TOKENS.Runtime,
        ) as unknown as {
          readonly options: {
            readonly activeSkillCatalog?: CodexActiveSkillCatalog;
          };
        };
        expect(runtime.options.activeSkillCatalog).toBe(
          registered ? catalog : undefined,
        );
      } finally {
        await scope.dispose();
        await parent.dispose();
      }
    },
  );

  it('reuses the same bundled fallback for an unsupported installed executable', async () => {
    const selected = snapshot('0.166.0');
    const first = (await selected.selectForOpen()).selected;
    const fallback = await selected.activateFallback(first, 'model/list');
    expect(fallback.source).toBe('bundled');
    expect(fallback.reason).toContain('model/list');
    await expect(selected.activateFallback(first, 'model/list')).resolves.toBe(
      fallback,
    );
  });
});
