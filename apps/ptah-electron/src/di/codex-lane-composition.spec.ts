import 'reflect-metadata';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import { AUTH_PROVIDERS_TOKENS, CodexUsageRefResolver } from '@ptah-extension/auth-providers';
import { SessionId } from '@ptah-extension/shared';
import { createElectronCodexHistoryPort, createElectronCodexHomeAuth } from './codex-runtime-composition';
import { electronCodexUsageRoots, registerElectronCodexLaunchedHomes } from './codex-usage-roots';
import { container } from 'tsyringe';
import { CLI_AGENT_RUNTIME_TOKENS, type CodexAdapterFactory, type CodexLaneProfileResolver, type CodexLaneRuntimeProvider } from '@ptah-extension/cli-agent-runtime';
import {
  CODEX_RUNTIME_TOKENS,
  CodexAccountProbe,
  CodexRuntime,
  CodexSelectionSnapshot,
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

const hosts = ['linux', 'darwin', 'win32'].flatMap((platform) =>
  ['arm64', 'x64'].flatMap((arch) => [false, true].map((isPackaged) =>
    ({ platform, arch, isPackaged }))));

function snapshot(version: string) {
  return new CodexSelectionSnapshot({
    installedCandidates: async () => ['/installed'],
    bundledCandidate: async () => '/bundled',
    canonicalNativePath: async (path) => path,
    readVersion: async (path) => path === '/installed'
      ? `codex-cli ${version}` : 'codex-cli 0.165.0',
  });
}

describe('Electron Codex lanes', () => {
  const logger = Object.create(Logger.prototype) as Logger;
  it('uses a bundled lane selection once after an unsupported installed method', async () => {
    const selected = snapshot('0.166.0');
    const first = await selected.selectForOpen();
    expect(first.selected.source).toBe('installed');
    const fallback = await selected.activateFallback(first.selected, 'turn/start');
    expect(fallback).toMatchObject({ source: 'bundled', path: '/bundled' });
    expect(fallback.reason).toContain('turn/start');
    await expect(selected.activateFallback(first.selected, 'turn/start')).rejects.toThrow();
  });
  it.each(hosts)('registers a lane on $platform/$arch packaged=$isPackaged',
    async ({ platform, arch, isPackaged }) => {
      const scope = container.createChildContainer();
      const runtime = { marker: 'runtime' };
      const input = {
        isPackaged, platform: { platform, arch },
        resourcesPath: '/fixture', appPath: '/fixture', env: {},
      };
      scope.register(CODEX_RUNTIME_TOKENS.Runtime, { useValue: runtime });
      try {
        expect(isElectronCodexLaneAdmitted(input)).toBe(true);
        registerElectronCodexLaneFactory(scope, logger, input);
        expect(scope.isRegistered(CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY)).toBe(true);
        expect(resolveElectronCodexLaneRuntime(scope, input)).toBe(runtime);
      } finally {
        await scope.dispose();
      }
    });

  it.each([['win32', 1], ['linux', 0]])('prewarms WRITE_DAC for workspace folders on %s', async (platform, calls) => {
    const scope = container.createChildContainer();
    const workspace = {
      getWorkspaceFolders: jest.fn((): string[] => []),
      getConfiguration: jest.fn((_section: string, key: string) =>
        key === 'agentOrchestration.cliLaneDefaults' ? {} : 'workspace-write-no-network'),
      onDidChangeWorkspaceFolders: jest.fn(),
    };
    scope.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { useValue: workspace });
    try {
      registerElectronCodexLaneFactory(scope, logger, {
        isPackaged: true, platform: { platform, arch: 'x64' },
        resourcesPath: '/fixture', appPath: '/fixture', env: {},
      });
      expect(workspace.getWorkspaceFolders).toHaveBeenCalledTimes(calls);
      expect(workspace.onDidChangeWorkspaceFolders).toHaveBeenCalledTimes(calls);
    } finally {
      await scope.dispose();
    }
  });

  it.each([
    ['0.166.0', 'installed'],
    ['0.164.0', 'bundled'],
  ])('detects the shared %s selection', async (version, source) => {
    const scope = container.createChildContainer();
    const selected = snapshot(version);
    scope.register(CODEX_RUNTIME_TOKENS.SelectionSnapshot, { useValue: selected });
    registerElectronCodexLaneFactory(scope, logger, {
      isPackaged: true, platform: { platform: 'linux', arch: 'arm64' },
      resourcesPath: '/fixture', appPath: '/fixture', env: {},
    });
    try {
      const factory = scope.resolve<CodexAdapterFactory>(
        CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY,
      );
      const result = await factory.create().detect();
      expect(result?.version).toBe('0.165.0' === version ? '0.165.0' :
        source === 'installed' ? version : '0.165.0');
      expect(selected.current()?.source).toBe(source);
    } finally {
      await scope.dispose();
    }
  });

  it.each([
    ['chatgpt', 'openai-codex', 'subscription'],
    ['apiKey', 'codex-api', 'api-key'],
  ])('pins %s to %s for execution and catalog and rechecks dispatch', async (type, providerId, mode) => {
    const scope = container.createChildContainer();
    const home = realpathSync(tmpdir());
    const log = jest.fn();
    const laneLogger = { debug: log, info: log, warn: log, error: log } as unknown as Logger;
    const probe = jest.fn().mockResolvedValue({ status: 'signed-in', account: { type } });
    const admit = jest.fn().mockResolvedValue(true);
    const readBillingMode = jest.fn().mockResolvedValue(mode);
    const open = jest.spyOn(CodexRuntime.prototype, 'open').mockResolvedValue(
      { readBillingMode } as unknown as CodexContext,
    );
    const selection = new CodexSelectionSnapshot({
      installedCandidates: async () => ['/installed'],
      bundledCandidate: async () => '/bundled',
      canonicalNativePath: async (path) => path,
      readVersion: async () => 'codex-cli 0.166.0',
    });
    scope.registerInstance(CODEX_RUNTIME_TOKENS.SelectionSnapshot, selection);
    scope.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_AUTH, { admit });
    scope.registerInstance(SDK_TOKENS.SDK_SESSION_METADATA_STORE, {});
    scope.registerInstance(SDK_TOKENS.SDK_PROCESS_SPAWNER, {});
    scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
      getConfiguration: (_section: string, _key: string, fallback: unknown) => fallback,
    });
    scope.register(CodexAccountProbe, { useValue: { probe } as unknown as CodexAccountProbe });
    try {
      registerElectronCodexLaneFactory(scope, laneLogger, {
        env: { CODEX_HOME: home }, platform: { platform: 'linux', arch: 'x64' },
        isPackaged: true, resourcesPath: '/fixture', appPath: '/fixture',
      });
      const { profiles, runtime } = scope.resolve<CodexAdapterFactory>(
        CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY,
      ).create() as unknown as {
        profiles: CodexLaneProfileResolver;
        runtime: CodexLaneRuntimeProvider;
      };
      const options = { workingDirectory: home, task: 'fixture' };
      const routeFingerprint = 'b'.repeat(64);
      const profileId = type === 'apiKey' ? 'profile-1' : null;
      const usageRef = profileId ?? `ambient:${routeFingerprint}`;
      const resolve = jest.fn().mockResolvedValue(usageRef);
      // Discovery lists nothing: the lane's selected home still resolves through the one path.
      scope.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY, {
        identifyHome: (candidate: string) => candidate !== home ? { kind: 'degraded' } : profileId
          ? { kind: 'named', profileId, canonicalPath: home, routeFingerprint }
          : { kind: 'ambient', canonicalPath: home, routeFingerprint },
        distinctUsageRoots: () => ({ roots: [], coverage: 'complete' }),
      });
      scope.registerInstance<Pick<CodexUsageRefResolver, 'resolve'>>(CodexUsageRefResolver, { resolve });
      const { lane } = await profiles.resolve(options, 'first-turn');
      await expect(profiles.usageRefForHome?.(lane.identity.normalizedHome)).resolves.toBe(usageRef);
      expect(resolve).toHaveBeenCalledWith({ routeFingerprint, profileId, legacyEligible: profileId === null });
      expect(lane.identity).toMatchObject({ normalizedHome: home, providerId });
      expect(probe).toHaveBeenCalledWith(home, expect.objectContaining({ refresh: true }));

      const context = await runtime.openCatalog('/installed', home);
      try {
        expect(admit).toHaveBeenCalledWith(home, providerId);
        expect(admit.mock.invocationCallOrder[0]).toBeLessThan(open.mock.invocationCallOrder[0]);
        await expect(context.readBillingMode?.()).resolves.toBe(mode);
        const profile = open.mock.calls[0][0] as CodexExecutionProfile & {
          admitChatDispatch(home: string, id: string): Promise<boolean>;
        };
        expect(profile.providerId).toBe(providerId);
        await expect(profile.admitChatDispatch(home, providerId)).resolves.toBe(true);
        admit.mockResolvedValue(false);
        await expect(profile.admitChatDispatch(home, providerId)).resolves.toBe(false);
        await expect(profile.admitChatDispatch(home, 'codex')).resolves.toBe(false);
        await expect(profile.admitChatDispatch(home + '-other', providerId)).resolves.toBe(false);
        expect(admit).toHaveBeenCalledTimes(3);
        await expect(runtime.openCatalog('/installed', home)).rejects.toThrow('Codex lane account unavailable.');
        expect(open).toHaveBeenCalledTimes(1);
      } finally {
        await context.close();
      }
      probe.mockResolvedValueOnce({ status: 'signed-in' });
      await expect(profiles.resolve(options, 'first-turn')).rejects.toThrow('Codex lane account unavailable.');
      probe.mockRejectedValueOnce(new Error('PRIVATE_SENTINEL'));
      await expect(profiles.resolve(options, 'first-turn')).rejects.toThrow(/^Codex lane account unavailable\.$/);
      const output = JSON.stringify({ lane, logs: log.mock.calls }, (_key, value) =>
        value instanceof Error ? value.message : value,
      );
      expect(output).not.toContain('PRIVATE_SENTINEL');
    } finally {
      jest.restoreAllMocks();
      await scope.dispose();
    }
  });

  describe('usage admission of the selected home', () => {
    let base: string;
    beforeEach(() => {
      base = realpathSync(mkdtempSync(join(tmpdir(), 'codex-lane-usage-')));
    });
    afterEach(() => {
      rmSync(base, { recursive: true, force: true });
    });

    function laneScope(env: Record<string, string>, status: 'signed-in' | 'signed-out') {
      const scope = container.createChildContainer();
      const probe = jest.fn().mockResolvedValue(
        status === 'signed-in' ? { status, account: { type: 'chatgpt' } } : { status },
      );
      const routeFingerprint = 'c'.repeat(64);
      const resolve = jest.fn(async ({ routeFingerprint: route }: { routeFingerprint: string }) => `ambient:${route}`);
      // Discovery lists no roots, as when the OS default home is missing but the lane selects
      // a valid signed-in home through USERPROFILE.
      const identifyHome = jest.fn((candidate: string) => {
        try {
          return { kind: 'ambient', canonicalPath: realpathSync(candidate), routeFingerprint };
        } catch {
          return { kind: 'degraded' };
        }
      });
      scope.registerInstance(CODEX_RUNTIME_TOKENS.SelectionSnapshot, snapshot('0.166.0'));
      scope.registerInstance(SDK_TOKENS.SDK_SESSION_METADATA_STORE, {});
      scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
        getConfiguration: (_section: string, _key: string, fallback: unknown) => fallback,
      });
      scope.register(CodexAccountProbe, { useValue: { probe } as unknown as CodexAccountProbe });
      scope.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY, {
        identifyHome,
        distinctUsageRoots: () => ({ roots: [], coverage: 'complete' }),
      });
      scope.registerInstance<Pick<CodexUsageRefResolver, 'resolve'>>(CodexUsageRefResolver, { resolve });
      registerElectronCodexLaunchedHomes(scope);
      registerElectronCodexLaneFactory(scope, logger, {
        env, platform: { platform: 'linux', arch: 'x64' },
        isPackaged: true, resourcesPath: '/fixture', appPath: '/fixture',
      });
      const { profiles } = scope.resolve<CodexAdapterFactory>(
        CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY,
      ).create() as unknown as { profiles: CodexLaneProfileResolver };
      return { scope, profiles, probe, resolve, routeFingerprint };
    }

    it('launches a signed-in default lane whose home discovery did not list, and lists it for import', async () => {
      const userHome = join(base, 'user-profile');
      const codexHome = join(userHome, '.codex');
      mkdirSync(join(codexHome, 'sessions'), { recursive: true });
      const { scope, profiles, resolve, routeFingerprint } = laneScope({ HOME: '', USERPROFILE: userHome }, 'signed-in');
      try {
        const { lane } = await profiles.resolve({ workingDirectory: base, task: 'fixture' }, 'first-turn');
        expect(lane.identity).toMatchObject({ normalizedHome: codexHome, providerId: 'openai-codex' });
        await expect(profiles.usageRefForHome?.(lane.identity.normalizedHome))
          .resolves.toBe(`ambient:${routeFingerprint}`);
        expect(resolve).toHaveBeenCalledWith({ routeFingerprint, profileId: null, legacyEligible: true });
        // Discoverability: live turns and imports of this home share one scope.
        await expect(electronCodexUsageRoots(scope)).resolves.toEqual({
          coverage: 'complete',
          roots: [{
            root: join(codexHome, 'sessions'), accountRef: `ambient:${routeFingerprint}`, routeFingerprint, homePath: codexHome,
          }],
        });
      } finally {
        await scope.dispose();
      }
    });

    it('refuses a pre-login lane at the account probe, and its missing home gets no reference', async () => {
      const missing = join(base, 'not-created');
      const { scope, profiles, probe, resolve } = laneScope({ CODEX_HOME: missing }, 'signed-out');
      try {
        // canonical() tolerates the missing home, so the probe runs and refuses the launch first.
        await expect(profiles.resolve({ workingDirectory: base, task: 'fixture' }, 'first-turn'))
          .rejects.toThrow(/^Codex lane account unavailable\.$/);
        expect(probe).toHaveBeenCalledWith(missing, expect.anything());
        // Even if asked directly, a home that does not exist is degraded and fails closed.
        await expect(profiles.usageRefForHome?.(missing)).rejects.toMatchObject({ code: 'unavailable-storage' });
        expect(resolve).not.toHaveBeenCalled();
        await expect(electronCodexUsageRoots(scope)).resolves.toEqual({ roots: [], coverage: 'complete' });
      } finally {
        await scope.dispose();
      }
    });
  });

  it('admits only the requested chat connection before forwarding the original profile', async () => {
    const scope = container.createChildContainer();
    const admit = jest.fn().mockResolvedValue(false);
    scope.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_AUTH, { admit });
    const open = jest.fn();
    const runtime = createElectronCodexHomeAuth(scope).guardChatRuntime({ open } as unknown as CodexRuntime);
    const profile = Object.freeze({
      normalizedHome: '/fixture', providerId: 'codex-api', admitChatDispatch: jest.fn(),
    }) as unknown as CodexExecutionProfile;
    try {
      await expect(runtime.open(profile)).rejects.toThrow('Codex account unavailable');
      expect(admit).toHaveBeenCalledWith('/fixture', 'codex-api');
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
    const readHistory = jest.fn().mockResolvedValue({ rootThreadId: sessionId, threads: [] });
    const port = createElectronCodexHistoryPort({
      currentHome: () => home,
      verifyBinary: async () => undefined,
      createScope: () => ({ container, dispose: async () => undefined }),
      resolveRuntime: () => ({ open: jest.fn(), readHistory }),
      liveProfiles: new Map(),
      logger: { error: jest.fn() },
    });
    const session = {
      sessionId, name: 'fixture', workspaceId: home, createdAt: 1, lastActiveAt: 2,
      totalCost: 0, totalTokens: { input: 0, output: 0 },
      codexExecution: {
        version: 1, runtime: 'codex-app-server', sessionId, providerId: 'codex-api',
        workspaceId: normalizeCodexWorkspaceKey(home, process.platform),
        codex: { normalizedHome: normalizeCodexHomeKey(home, process.platform) },
      },
    } as const;
    await port.readHistory(session);
    const [profile, resume] = readHistory.mock.calls[0];
    expect(profile.providerId).toBe('codex-api');
    expect(resume.providerId).toBe('codex-api');
    await expect(port.readHistory({
      ...session, sessionId: SessionId.from('22222222-2222-4222-8222-222222222222'),
    })).rejects.toMatchObject({ code: 'invalidIdentity' });
    expect(readHistory).toHaveBeenCalledTimes(1);
  });
});
