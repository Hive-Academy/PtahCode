import 'reflect-metadata';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  AUTH_PROVIDERS_TOKENS,
  CodexUsageRefResolver,
  CodexHomeAuthService,
  NativeApiKeyAccess,
} from '@ptah-extension/auth-providers';
import { SessionId } from '@ptah-extension/shared';
import {
  createElectronCodexHistoryPort,
  createElectronCodexHomeAuth,
} from './codex-runtime-composition';
import {
  electronCodexUsageRoots,
  registerElectronCodexLaunchedHomes,
} from './codex-usage-roots';
import { container } from 'tsyringe';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  type CodexAdapterFactory,
  type CodexLaneProfileResolver,
  type CodexLaneRuntimeProvider,
} from '@ptah-extension/cli-agent-runtime';
import {
  CODEX_RUNTIME_TOKENS,
  CodexAccountProbe,
  type CodexAccountProbeResult,
  CodexRuntime,
  CodexSelectionSnapshot,
  assertCodexSpawnAllowed,
  bindCodexSpawnGate,
  normalizeCodexHomeKey,
  normalizeCodexWorkspaceKey,
  type CodexContext,
  type CodexExecutionProfile,
} from '@ptah-extension/codex-runtime';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { Logger } from '@ptah-extension/vscode-core';
import {
  isElectronCodexLaneAdmitted,
  registerElectronCodexLaneFactory,
  resolveElectronCodexLaneRuntime,
} from './codex-lane-composition';

jest.mock('@ptah-extension/codex-runtime', () => ({
  ...jest.requireActual('@ptah-extension/codex-runtime'),
  assertCodexApiExecutableSupported: jest.fn().mockResolvedValue(undefined),
}));

const hosts = ['linux', 'darwin', 'win32'].flatMap((platform) =>
  ['arm64', 'x64'].flatMap((arch) =>
    [false, true].map((isPackaged) => ({ platform, arch, isPackaged })),
  ),
);

function snapshot(version: string) {
  return new CodexSelectionSnapshot({
    installedCandidates: async () => ['/installed'],
    bundledCandidate: async () => '/bundled',
    canonicalNativePath: async (path) => path,
    readVersion: async (path) =>
      path === '/installed' ? `codex-cli ${version}` : 'codex-cli 0.165.0',
  });
}

describe('Electron Codex lanes', () => {
  const logger = Object.create(Logger.prototype) as Logger;
  it('reuses the same bundled lane selection after an unsupported installed method', async () => {
    const selected = snapshot('0.166.0');
    const first = await selected.selectForOpen();
    expect(first.selected.source).toBe('installed');
    const fallback = await selected.activateFallback(
      first.selected,
      'turn/start',
    );
    expect(fallback).toMatchObject({ source: 'bundled', path: '/bundled' });
    expect(fallback.reason).toContain('turn/start');
    await expect(
      selected.activateFallback(first.selected, 'turn/start'),
    ).resolves.toBe(fallback);
  });
  it.each(hosts)(
    'registers a lane on $platform/$arch packaged=$isPackaged',
    async ({ platform, arch, isPackaged }) => {
      const scope = container.createChildContainer();
      const runtime = { marker: 'runtime' };
      const input = {
        isPackaged,
        platform: { platform, arch },
        resourcesPath: '/fixture',
        appPath: '/fixture',
        env: {},
      };
      scope.register(CODEX_RUNTIME_TOKENS.Runtime, { useValue: runtime });
      try {
        expect(isElectronCodexLaneAdmitted(input)).toBe(true);
        registerElectronCodexLaneFactory(scope, logger, input);
        expect(
          scope.isRegistered(CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY),
        ).toBe(true);
        expect(resolveElectronCodexLaneRuntime(scope, input)).toBe(runtime);
      } finally {
        await scope.dispose();
      }
    },
  );

  it.each([
    ['win32', 1],
    ['linux', 0],
  ])(
    'prewarms WRITE_DAC for workspace folders on %s',
    async (platform, calls) => {
      const scope = container.createChildContainer();
      const workspace = {
        getWorkspaceFolders: jest.fn((): string[] => []),
        getConfiguration: jest.fn((_section: string, key: string) =>
          key === 'agentOrchestration.cliLaneDefaults'
            ? {}
            : 'workspace-write-no-network',
        ),
        onDidChangeWorkspaceFolders: jest.fn(),
      };
      scope.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
        useValue: workspace,
      });
      try {
        registerElectronCodexLaneFactory(scope, logger, {
          isPackaged: true,
          platform: { platform, arch: 'x64' },
          resourcesPath: '/fixture',
          appPath: '/fixture',
          env: {},
        });
        expect(workspace.getWorkspaceFolders).toHaveBeenCalledTimes(calls);
        expect(workspace.onDidChangeWorkspaceFolders).toHaveBeenCalledTimes(
          calls,
        );
      } finally {
        await scope.dispose();
      }
    },
  );

  it.each([
    ['0.166.0', 'installed'],
    ['0.164.0', 'bundled'],
  ])('detects the shared %s selection', async (version, source) => {
    const scope = container.createChildContainer();
    const selected = snapshot(version);
    scope.register(CODEX_RUNTIME_TOKENS.SelectionSnapshot, {
      useValue: selected,
    });
    registerElectronCodexLaneFactory(scope, logger, {
      isPackaged: true,
      platform: { platform: 'linux', arch: 'arm64' },
      resourcesPath: '/fixture',
      appPath: '/fixture',
      env: {},
    });
    try {
      const factory = scope.resolve<CodexAdapterFactory>(
        CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY,
      );
      const result = await factory.create().detect();
      expect(result?.version).toBe(
        '0.165.0' === version
          ? '0.165.0'
          : source === 'installed'
            ? version
            : '0.165.0',
      );
      expect(selected.current()?.source).toBe(source);
    } finally {
      await scope.dispose();
    }
  });

  it.each(['saved', 'missing', 'unreadable', 'absent', 'legacy'])(
    'binds both catalogs independently with a %s slot or legacy home',
    async (state) => {
      const scope = container.createChildContainer();
      const home = realpathSync(mkdtempSync(join(tmpdir(), 'codex-catalog-')));
      const type = state === 'legacy' ? 'apiKey' : 'chatgpt';
      const getProviderKey = jest
        .fn()
        .mockResolvedValue(
          state === 'missing' ? undefined : 'PRIVATE_SENTINEL',
        );
      if (state === 'unreadable')
        getProviderKey.mockRejectedValue(new Error('PRIVATE_SENTINEL'));
      if (state !== 'absent')
        scope.registerInstance(
          NativeApiKeyAccess,
          new NativeApiKeyAccess({
            getProviderKey,
            setProviderKey: jest.fn(),
            deleteProviderKey: jest.fn(),
          }),
        );
      writeFileSync(
        join(home, 'config.toml'),
        '[mcp_servers.local]\ncommand = "fake"\n',
      );
      const log = jest.fn();
      const laneLogger = {
        debug: log,
        info: log,
        warn: log,
        error: log,
      } as unknown as Logger;
      const probe = jest
        .fn()
        .mockResolvedValue({ status: 'signed-in', account: { type } });
      const homeAuth = new CodexHomeAuthService(() => ({
        probe,
        clearCache: jest.fn(),
        watch: () => ({ dispose: jest.fn() }),
      }));
      const admit = jest.spyOn(homeAuth, 'admit');
      const open = jest
        .spyOn(CodexRuntime.prototype, 'open')
        .mockResolvedValue({ close: jest.fn() } as unknown as CodexContext);
      const selection = new CodexSelectionSnapshot({
        installedCandidates: async () => ['/installed'],
        bundledCandidate: async () => '/bundled',
        canonicalNativePath: async (path) => path,
        readVersion: async () => 'codex-cli 0.177.3',
      });
      scope.registerInstance(CODEX_RUNTIME_TOKENS.SelectionSnapshot, selection);
      scope.registerInstance(
        AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_AUTH,
        homeAuth,
      );
      scope.registerInstance(SDK_TOKENS.SDK_SESSION_METADATA_STORE, {});
      scope.registerInstance(SDK_TOKENS.SDK_PROCESS_SPAWNER, {});
      scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
        getConfiguration: (_section: string, _key: string, fallback: unknown) =>
          fallback,
      });
      scope.register(CodexAccountProbe, {
        useValue: { probe } as unknown as CodexAccountProbe,
      });
      try {
        registerElectronCodexLaneFactory(scope, laneLogger, {
          env: { CODEX_HOME: home },
          platform: { platform: 'linux', arch: 'x64' },
          isPackaged: true,
          resourcesPath: '/fixture',
          appPath: '/fixture',
        });
        const factory = scope.resolve<CodexAdapterFactory>(
          CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY,
        );
        type Adapter = {
          profiles: CodexLaneProfileResolver;
          runtime: CodexLaneRuntimeProvider;
        };
        const { profiles, runtime } = factory.create() as unknown as Adapter;
        const apiAdapter = factory.createApi?.();
        const api = apiAdapter as unknown as Adapter;
        const options = { workingDirectory: home, task: 'fixture' };
        const [{ lane }, { lane: apiLane }] = await Promise.all([
          profiles.resolve(options, 'first-turn'),
          api.profiles.resolve(options, 'first-turn'),
        ]);
        expect(lane.identity).toMatchObject({
          normalizedHome: home,
          providerId: 'openai-codex',
        });
        expect(apiLane.identity).toMatchObject({
          normalizedHome: home,
          providerId: 'codex-api',
        });
        expect(probe).not.toHaveBeenCalled();
        expect(getProviderKey).not.toHaveBeenCalled();
        expect(api.runtime.probeAccount).toBeUndefined();
        if (state === 'legacy') {
          await expect(runtime.openCatalog('/installed', home)).rejects.toThrow(
            'ChatGPT',
          );
          expect(getProviderKey).not.toHaveBeenCalled();
          expect(open).not.toHaveBeenCalled();
          return;
        }
        await expect(apiAdapter?.detect()).resolves.toMatchObject({
          cli: 'codex-api',
          installed: state === 'saved',
        });
        const [subscription, catalog] = await Promise.allSettled([
          runtime.openCatalog('/installed', home),
          api.runtime.openCatalog('/installed', home),
        ]);
        expect(subscription.status).toBe('fulfilled');
        expect(admit).toHaveBeenCalledTimes(1);
        expect(admit).toHaveBeenCalledWith(home, 'openai-codex');
        expect(probe).toHaveBeenCalledTimes(1);
        const sub = open.mock.calls.find(
          ([p]) => p.providerId === 'openai-codex',
        );
        expect(sub?.[4]?.apiCredential).toBeUndefined();
        const bound = sub?.[0] as Parameters<
          CodexLaneRuntimeProvider['open']
        >[0];
        expect(await bound.admitChatDispatch?.(home, 'openai-codex')).toBe(
          true,
        );
        probe.mockResolvedValueOnce({
          status: 'signed-in',
          account: { type: 'apiKey' },
        });
        expect(await bound.admitChatDispatch?.(home, 'openai-codex')).toBe(
          false,
        );
        if (subscription.status === 'fulfilled')
          await subscription.value.close();
        if (state === 'saved') {
          expect(catalog.status).toBe('fulfilled');
          const call = open.mock.calls.find(
            ([p]) => p.providerId === 'codex-api',
          );
          if (!call) throw new Error('API catalog did not open');
          const profile = call[0] as Parameters<
            CodexLaneRuntimeProvider['open']
          >[0];
          expect(profile.lane?.disabledUserMcpServers).toEqual(['local']);
          expect(call[4]?.apiCredential?.revision).toBe(0);
          writeFileSync(
            join(home, 'config.toml'),
            '[mcp_servers.ptah]\ncommand = "fake"\n',
          );
          await expect(
            api.runtime.openCatalog('/installed', home),
          ).rejects.toThrow('codexApiConfigRejected');
          expect(await profile.admitChatDispatch?.(home, 'codex-api')).toBe(
            true,
          );
          expect(await profile.admitChatDispatch?.(home, 'openai-codex')).toBe(
            false,
          );
          const decline = { request: jest.fn() };
          const fallback = await api.runtime.openFallback?.(
            profile,
            undefined,
            decline,
            '/installed',
            'turn/start',
            call[3],
            new Map(),
            call[4],
          );
          expect(open.mock.calls[2][0]).toBe(profile);
          expect(open.mock.calls[2][3]?.selected.path).toBe('/bundled');
          expect(open.mock.calls[2][4]?.apiCredential).toBe(
            call[4]?.apiCredential,
          );
          getProviderKey.mockResolvedValue('changed');
          expect(await profile.admitChatDispatch?.(home, 'codex-api')).toBe(
            false,
          );
          await fallback?.close();
          if (catalog.status === 'fulfilled') await catalog.value.close();
        } else {
          expect(catalog).toMatchObject({
            status: 'rejected',
            reason: new Error('codexApiKeyUnavailable'),
          });
          expect(open).toHaveBeenCalledTimes(1);
        }
        const output = JSON.stringify(
          { lane, apiLane, calls: open.mock.calls, logs: log.mock.calls },
          (_key, value) => (value instanceof Error ? value.message : value),
        );
        expect(output).not.toContain('PRIVATE_SENTINEL');
      } finally {
        jest.restoreAllMocks();
        await scope.dispose();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  describe('usage admission of the selected home', () => {
    let base: string;
    beforeEach(() => {
      base = realpathSync(mkdtempSync(join(tmpdir(), 'codex-lane-usage-')));
    });
    afterEach(() => {
      rmSync(base, { recursive: true, force: true });
    });

    function laneScope(
      env: Record<string, string>,
      status: 'signed-in' | 'signed-out',
    ) {
      const scope = container.createChildContainer();
      const probe = jest
        .fn()
        .mockResolvedValue(
          status === 'signed-in'
            ? { status, account: { type: 'chatgpt' } }
            : { status },
        );
      const routeFingerprint = 'c'.repeat(64);
      const resolve = jest.fn(
        async ({ routeFingerprint: route }: { routeFingerprint: string }) =>
          `ambient:${route}`,
      );
      // Discovery lists no roots, as when the OS default home is missing but the lane selects
      // a valid signed-in home through USERPROFILE.
      const identifyHome = jest.fn((candidate: string) => {
        try {
          return {
            kind: 'ambient',
            canonicalPath: realpathSync(candidate),
            routeFingerprint,
          };
        } catch {
          return { kind: 'degraded' };
        }
      });
      scope.registerInstance(
        CODEX_RUNTIME_TOKENS.SelectionSnapshot,
        snapshot('0.166.0'),
      );
      scope.registerInstance(SDK_TOKENS.SDK_SESSION_METADATA_STORE, {});
      scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
        getConfiguration: (_section: string, _key: string, fallback: unknown) =>
          fallback,
      });
      scope.register(CodexAccountProbe, {
        useValue: { probe } as unknown as CodexAccountProbe,
      });
      scope.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY, {
        identifyHome,
        distinctUsageRoots: () => ({ roots: [], coverage: 'complete' }),
      });
      scope.registerInstance<Pick<CodexUsageRefResolver, 'resolve'>>(
        CodexUsageRefResolver,
        { resolve },
      );
      registerElectronCodexLaunchedHomes(scope);
      registerElectronCodexLaneFactory(scope, logger, {
        env,
        platform: { platform: 'linux', arch: 'x64' },
        isPackaged: true,
        resourcesPath: '/fixture',
        appPath: '/fixture',
      });
      const { profiles } = scope
        .resolve<CodexAdapterFactory>(
          CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY,
        )
        .create() as unknown as { profiles: CodexLaneProfileResolver };
      return { scope, profiles, probe, resolve, routeFingerprint };
    }

    it.each(['openai-codex', 'codex-api'])(
      'refuses a direct resume from %s on the other provider',
      async (providerId) => {
        const { scope, probe } = laneScope({ CODEX_HOME: base }, 'signed-in');
        const sessionId = '11111111-1111-4111-8111-111111111111';
        const row = {
          sessionId,
          codexExecution: { providerId, codex: { normalizedHome: base } },
          codexThread: {
            version: 1,
            consumer: 'lane',
            contextId: 'fixture',
            processGeneration: 1,
            workspaceId: base,
            profileFingerprint: 'fixture',
            state: 'inactive',
            ...(providerId === 'codex-api' && { apiTransport: 'env-key' }),
          },
        };
        scope.registerInstance(SDK_TOKENS.SDK_SESSION_METADATA_STORE, {
          get: async () => row,
          getAll: async () => [row],
        });
        try {
          const factory = scope.resolve<CodexAdapterFactory>(
            CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY,
          );
          const adapter =
            providerId === 'codex-api'
              ? factory.create()
              : factory.createApi?.();
          await expect(
            adapter?.runSdk({
              task: 'resume',
              workingDirectory: base,
              resumeSessionId: sessionId,
            }),
          ).rejects.toMatchObject({
            name: 'CodexLaneResumeIdentityError',
            message:
              'This thread was created under a different Codex provider or legacy login. Start a new thread to continue.',
          });
          expect(probe).not.toHaveBeenCalled();
        } finally {
          await scope.dispose();
        }
      },
    );

    it('launches the updated Codex when the detected path is from before the update', async () => {
      const { scope } = laneScope({ CODEX_HOME: base }, 'signed-in');
      let current = '/releases/0.179.0/codex';
      scope.registerInstance(
        CODEX_RUNTIME_TOKENS.SelectionSnapshot,
        new CodexSelectionSnapshot({
          installedCandidates: async () => [current],
          bundledCandidate: async () => undefined,
          canonicalNativePath: async (path) => path,
          readVersion: async (path) => `codex-cli ${path.split('/')[2]}`,
        }),
      );
      const log = Object.create(Logger.prototype) as Logger;
      Object.assign(log, {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      });
      registerElectronCodexLaneFactory(scope, log, {
        env: { CODEX_HOME: base },
        platform: { platform: 'linux', arch: 'x64' },
        isPackaged: true,
        resourcesPath: '/fixture',
        appPath: '/fixture',
      });
      try {
        const adapter = scope
          .resolve<CodexAdapterFactory>(
            CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY,
          )
          .create();
        const { runtime } = adapter as unknown as {
          runtime: CodexLaneRuntimeProvider;
        };
        const open = jest
          .spyOn(runtime, 'open')
          .mockRejectedValue(new Error('fixture: opened'));
        const detected = await adapter.detect();
        expect(detected).toMatchObject({
          installed: true,
          path: current,
          version: '0.179.0',
        });

        current = '/releases/0.180.0/codex';
        await expect(
          adapter.runSdk?.({
            task: 'fixture',
            workingDirectory: base,
            binaryPath: detected.path,
            cliVersion: detected.version,
          }),
        ).rejects.toThrow('fixture: opened');
        expect(open.mock.calls[0][3]).toBe(current);
      } finally {
        await scope.dispose();
      }
    });

    it('launches a signed-in default lane whose home discovery did not list, and lists it for import', async () => {
      const userHome = join(base, 'user-profile');
      const codexHome = join(userHome, '.codex');
      mkdirSync(join(codexHome, 'sessions'), { recursive: true });
      const { scope, profiles, resolve, routeFingerprint } = laneScope(
        { HOME: '', USERPROFILE: userHome },
        'signed-in',
      );
      try {
        const { lane } = await profiles.resolve(
          { workingDirectory: base, task: 'fixture' },
          'first-turn',
        );
        expect(lane.identity).toMatchObject({
          normalizedHome: codexHome,
          providerId: 'openai-codex',
        });
        await expect(
          profiles.usageRefForHome?.(lane.identity.normalizedHome),
        ).resolves.toBe(`ambient:${routeFingerprint}`);
        expect(resolve).toHaveBeenCalledWith({
          routeFingerprint,
          profileId: null,
          legacyEligible: true,
        });
        // Discoverability: live turns and imports of this home share one scope.
        await expect(electronCodexUsageRoots(scope)).resolves.toEqual({
          coverage: 'complete',
          roots: [
            {
              root: join(codexHome, 'sessions'),
              accountRef: `ambient:${routeFingerprint}`,
              routeFingerprint,
              homePath: codexHome,
            },
          ],
        });
      } finally {
        await scope.dispose();
      }
    });

    it('binds a missing subscription home without probing and gives it no reference', async () => {
      const missing = join(base, 'not-created');
      const { scope, profiles, probe, resolve } = laneScope(
        { CODEX_HOME: missing },
        'signed-out',
      );
      try {
        const { lane } = await profiles.resolve(
          { workingDirectory: base, task: 'fixture' },
          'first-turn',
        );
        expect(lane.identity.providerId).toBe('openai-codex');
        expect(probe).not.toHaveBeenCalled();
        // Even if asked directly, a home that does not exist is degraded and fails closed.
        await expect(profiles.usageRefForHome?.(missing)).rejects.toMatchObject(
          { code: 'unavailable-storage' },
        );
        expect(resolve).not.toHaveBeenCalled();
        await expect(electronCodexUsageRoots(scope)).resolves.toEqual({
          roots: [],
          coverage: 'complete',
        });
      } finally {
        await scope.dispose();
      }
    });
  });

  it('keeps the spawn gate refusal of the account probe instead of reporting the account unreadable', async () => {
    const scope = container.createChildContainer();
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'codex-refusal-')));
    const log = jest.fn();
    const laneLogger = {
      debug: log,
      info: log,
      warn: log,
      error: log,
    } as unknown as Logger;
    const refusal = new Error('desktop grant active');
    // The probe starts an App Server process, so the host gate refuses it and
    // the probe reports that refusal on its result.
    const probe = jest.fn(async (): Promise<CodexAccountProbeResult> => {
      try {
        assertCodexSpawnAllowed();
      } catch (error: unknown) {
        if (!(error instanceof Error)) throw error;
        return {
          source: 'provider-cli',
          checkedAt: 0,
          status: 'unavailable',
          stage: 'start',
          refusal: error,
        };
      }
      return {
        source: 'provider-cli',
        checkedAt: 0,
        status: 'signed-in',
        account: { type: 'chatgpt' },
      };
    });
    scope.registerInstance(
      CODEX_RUNTIME_TOKENS.SelectionSnapshot,
      snapshot('0.177.3'),
    );
    scope.registerInstance(
      AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_AUTH,
      new CodexHomeAuthService(() => ({
        probe,
        clearCache: jest.fn(),
        watch: () => ({ dispose: jest.fn() }),
      })),
    );
    scope.registerInstance(SDK_TOKENS.SDK_SESSION_METADATA_STORE, {});
    scope.registerInstance(SDK_TOKENS.SDK_PROCESS_SPAWNER, {});
    scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
      getConfiguration: (_section: string, _key: string, fallback: unknown) =>
        fallback,
    });
    scope.register(CodexAccountProbe, {
      useValue: { probe } as unknown as CodexAccountProbe,
    });
    const release = bindCodexSpawnGate(() => {
      throw refusal;
    });
    try {
      registerElectronCodexLaneFactory(scope, laneLogger, {
        env: { CODEX_HOME: home },
        platform: { platform: 'linux', arch: 'x64' },
        isPackaged: true,
        resourcesPath: '/fixture',
        appPath: '/fixture',
      });
      const factory = scope.resolve<CodexAdapterFactory>(
        CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY,
      );
      const { credentials } = factory.create() as unknown as {
        credentials: { check(home?: string): Promise<string> };
      };
      // A refusal is no verdict on the account: the callback throws it.
      await expect(credentials.check(home)).rejects.toBe(refusal);
      expect(probe).toHaveBeenCalled();
    } finally {
      release();
      await scope.dispose();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('passes a spawn gate refusal of the lane admission on, not as a missing sign-in', async () => {
    const scope = container.createChildContainer();
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'codex-refusal-')));
    const open = jest.spyOn(CodexRuntime.prototype, 'open');
    const refusal = new Error('desktop grant active');
    const admit = jest.fn(async () => {
      assertCodexSpawnAllowed();
      return true;
    });
    scope.registerInstance(
      CODEX_RUNTIME_TOKENS.SelectionSnapshot,
      snapshot('0.177.3'),
    );
    scope.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_AUTH, {
      admit,
    });
    scope.registerInstance(SDK_TOKENS.SDK_SESSION_METADATA_STORE, {});
    scope.registerInstance(SDK_TOKENS.SDK_PROCESS_SPAWNER, {});
    scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
      getConfiguration: (_section: string, _key: string, fallback: unknown) =>
        fallback,
    });
    const release = bindCodexSpawnGate(() => {
      throw refusal;
    });
    try {
      registerElectronCodexLaneFactory(scope, logger, {
        env: { CODEX_HOME: home },
        platform: { platform: 'linux', arch: 'x64' },
        isPackaged: true,
        resourcesPath: '/fixture',
        appPath: '/fixture',
      });
      const { runtime } = scope
        .resolve<CodexAdapterFactory>(
          CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY,
        )
        .create() as unknown as { runtime: CodexLaneRuntimeProvider };
      await expect(runtime.openCatalog('/installed', home)).rejects.toBe(
        refusal,
      );
      expect(admit).toHaveBeenCalledWith(home, 'openai-codex');
      // Any other admission error keeps the fixed sign-in text.
      admit.mockRejectedValueOnce(new Error('private probe detail'));
      await expect(runtime.openCatalog('/installed', home)).rejects.toThrow(
        /^Codex lane account unavailable\. Sign in to Codex with ChatGPT/,
      );
      expect(open).not.toHaveBeenCalled();
    } finally {
      release();
      open.mockRestore();
      await scope.dispose();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('passes a spawn gate refusal of the chat admission on, not as an unavailable account', async () => {
    const scope = container.createChildContainer();
    const refusal = new Error('desktop grant active');
    const admit = jest.fn(async () => {
      assertCodexSpawnAllowed();
      return true;
    });
    scope.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_AUTH, {
      admit,
    });
    const open = jest.fn();
    const runtime = createElectronCodexHomeAuth(scope).guardChatRuntime({
      open,
    } as unknown as CodexRuntime);
    const profile = Object.freeze({
      normalizedHome: '/fixture',
      providerId: 'openai-codex',
    }) as unknown as CodexExecutionProfile;
    const release = bindCodexSpawnGate(() => {
      throw refusal;
    });
    try {
      await expect(runtime.open(profile)).rejects.toBe(refusal);
      // Any other admission error keeps the fixed account text.
      admit.mockRejectedValueOnce(new Error('private probe detail'));
      await expect(runtime.open(profile)).rejects.toThrow(
        /^Codex account unavailable for the selected connection\.$/,
      );
      expect(open).not.toHaveBeenCalled();
    } finally {
      release();
      await scope.dispose();
    }
  });

  it('admits only the requested chat connection before forwarding the original profile', async () => {
    const scope = container.createChildContainer();
    const admit = jest.fn().mockResolvedValue(false);
    scope.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_AUTH, {
      admit,
    });
    const open = jest.fn();
    const runtime = createElectronCodexHomeAuth(scope).guardChatRuntime({
      open,
    } as unknown as CodexRuntime);
    const profile = Object.freeze({
      normalizedHome: '/fixture',
      providerId: 'openai-codex',
      admitChatDispatch: jest.fn(),
    }) as unknown as CodexExecutionProfile;
    try {
      await expect(runtime.open(profile)).rejects.toThrow(
        'Codex account unavailable',
      );
      expect(admit).toHaveBeenCalledWith('/fixture', 'openai-codex');
      expect(open).not.toHaveBeenCalled();
      admit.mockResolvedValue(true);
      await runtime.open(profile);
      expect(open.mock.calls[0][0]).toBe(profile);
      expect(admit).toHaveBeenCalledTimes(2);
    } finally {
      await scope.dispose();
    }
  });

  it('preserves the API connection for history and rejects a different session', async () => {
    const home = realpathSync(tmpdir());
    const sessionId = SessionId.from('11111111-1111-4111-8111-111111111111');
    const readHistory = jest
      .fn()
      .mockResolvedValue({ rootThreadId: sessionId, threads: [] });
    const port = createElectronCodexHistoryPort({
      currentHome: () => home,
      verifyBinary: async () => undefined,
      createScope: () => ({ container, dispose: async () => undefined }),
      resolveRuntime: () => ({ open: jest.fn(), readHistory }),
      liveProfiles: new Map(),
      logger: { error: jest.fn() },
    });
    const session = {
      sessionId,
      name: 'fixture',
      workspaceId: home,
      createdAt: 1,
      lastActiveAt: 2,
      totalCost: 0,
      totalTokens: { input: 0, output: 0 },
      codexExecution: {
        version: 1,
        runtime: 'codex-app-server',
        sessionId,
        providerId: 'codex-api',
        workspaceId: normalizeCodexWorkspaceKey(home, process.platform),
        codex: {
          normalizedHome: normalizeCodexHomeKey(home, process.platform),
        },
      },
    } as const;
    await port.readHistory(session);
    const [profile, resume] = readHistory.mock.calls[0];
    expect(profile.providerId).toBe('codex-api');
    expect(resume.providerId).toBe('codex-api');
    await expect(
      port.readHistory({
        ...session,
        sessionId: SessionId.from('22222222-2222-4222-8222-222222222222'),
      }),
    ).rejects.toMatchObject({ code: 'invalidIdentity' });
    expect(readHistory).toHaveBeenCalledTimes(1);
  });
});
