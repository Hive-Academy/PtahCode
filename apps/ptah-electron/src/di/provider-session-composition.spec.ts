import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import which from 'which';
import { container, type DependencyContainer } from 'tsyringe';
import {
  TOKENS,
  type AuthSecretsService,
  type Logger,
  type SentryService,
} from '@ptah-extension/vscode-core';
import {
  PLATFORM_TOKENS,
  ProcessTerminationError,
  type IProcessSpawner,
} from '@ptah-extension/platform-core';
import {
  AUTH_PROVIDERS_TOKENS,
  NativeApiKeyAccess,
  ProviderOwnerResolver,
  prewarmAntigravityCliUsage,
} from '@ptah-extension/auth-providers';
import {
  BackgroundNativeRunnerRegistry,
  BackgroundRunOwner,
  SDK_TOKENS,
  UnattendedSessionPolicyRegistry,
  type BackgroundRunRequest,
  type BackgroundRunTarget,
  type NativeSessionControls,
  type ProviderSessionHistoryPort,
} from '@ptah-extension/agent-sdk';
import {
  CHAT_TOKENS,
  ConnectionCheckRecorder,
  ProviderSessionPool,
  type ProviderSessionChatHostPorts,
  SESSION_DELETE_TOKENS,
  type ProviderSessionAuthStatusProbe,
  type ProviderSessionDeleteRelease,
} from '@ptah-extension/rpc-handlers';
import {
  AcpProviderSessionError,
  createAcpProviderSessionRuntime,
} from '@ptah-extension/acp-runtime';
import {
  createFakeAcpAgent,
  createFakeAcpTransport,
} from '@ptah-extension/acp-runtime/testing';
import {
  CliDetectionService,
  createProviderSessionBackgroundRunner,
  laneAcpCommandPreparer,
  type ProviderSessionBackgroundRunnerOptions,
} from '@ptah-extension/cli-agent-runtime';
import {
  CustomAcpAgentStore,
  ReactiveSettingsStore,
  SETTINGS_TOKENS,
} from '@ptah-extension/settings-core';
import {
  SessionId,
  setCustomAcpAgentEntries,
  type CustomAcpProviderId,
  type PermissionLevel,
  type ProviderSessionProfileId,
} from '@ptah-extension/shared';
import { ContainedCommandTemplates } from '@ptah-extension/workspace-intelligence';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  ELECTRON_PROVIDER_SESSION_PROFILES,
  bindElectronProviderSessionChat,
  createProviderSessionContextDeps,
  createProviderSessionControlSettings,
  withAntigravityUsagePrewarm,
} from './provider-session-composition';
import { ELECTRON_PROVIDER_SESSION_BOUND_TOKENS } from './expected-resolvable';
import { hasElectronProviderSessionBindings } from './provider-session-binding-registry';

jest.mock('@ptah-extension/acp-runtime', () => ({
  ...jest.requireActual<typeof import('@ptah-extension/acp-runtime')>(
    '@ptah-extension/acp-runtime',
  ),
  createAcpProviderSessionRuntime: jest.fn(() => ({ open: jest.fn() })),
}));

jest.mock('@ptah-extension/cli-agent-runtime', () => {
  const actual = jest.requireActual<
    typeof import('@ptah-extension/cli-agent-runtime')
  >('@ptah-extension/cli-agent-runtime');
  return {
    ...actual,
    createProviderSessionBackgroundRunner: jest.fn(
      actual.createProviderSessionBackgroundRunner,
    ),
  };
});

jest.mock('which', () => Object.assign(jest.fn(), { sync: jest.fn() }));

jest.mock('@ptah-extension/auth-providers', () => ({
  ...jest.requireActual<typeof import('@ptah-extension/auth-providers')>(
    '@ptah-extension/auth-providers',
  ),
  prewarmAntigravityCliUsage: jest.fn(),
}));

const SESSION = SessionId.from('11111111-1111-4111-8111-111111111111');

interface Harness {
  readonly scope: DependencyContainer;
  readonly backgroundRegistry: BackgroundNativeRunnerRegistry;
  readonly getDetection: jest.Mock;
  readonly adapter: { detect: jest.Mock; listModels: jest.Mock };
  readonly kimiAdapter: { detect: jest.Mock };
}

function harness(): Harness {
  const scope = container.createChildContainer();
  const adapter = {
    detect: jest.fn(async () => ({ installed: true, version: '1.2.3' })),
    listModels: jest.fn(async () => []),
  };
  const kimiAdapter = {
    detect: jest.fn(async () => ({ installed: true })),
  };
  scope.registerInstance(TOKENS.LOGGER, createMockLogger());
  const backgroundRegistry = new BackgroundNativeRunnerRegistry(
    createMockLogger(),
  );
  scope.registerInstance(
    SDK_TOKENS.SDK_BACKGROUND_NATIVE_RUNNER_REGISTRY,
    backgroundRegistry,
  );
  scope.registerInstance(SDK_TOKENS.SDK_PROCESS_SPAWNER, { spawn: jest.fn() });
  const getDetection = jest.fn(async () => ({
    installed: true,
    path: '/bin/copilot',
  }));
  scope.registerInstance(TOKENS.CLI_DETECTION_SERVICE, {
    getDetection,
    getAdapter: jest.fn((profile: ProviderSessionProfileId) =>
      profile === 'kimi' ? kimiAdapter : adapter,
    ),
  });
  scope.registerInstance(SDK_TOKENS.SDK_SESSION_METADATA_STORE, {
    get: jest.fn(async () => null),
    updateProviderSessionExecution: jest.fn(),
  });
  scope.registerInstance(
    AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER,
    { resolveExecutionProfile: jest.fn() },
  );
  scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {});
  scope.registerInstance(PLATFORM_TOKENS.PLATFORM_INFO, {
    extensionPath: '/app',
    globalStoragePath: '/storage',
  });
  scope.registerInstance(TOKENS.WEBVIEW_MANAGER, {
    broadcastMessage: jest.fn(),
  });
  scope.registerInstance(SDK_TOKENS.HOST_ATTENTION_COORDINATOR, {
    resolve: jest.fn(),
  });
  return { scope, adapter, kimiAdapter, getDetection, backgroundRegistry };
}

function input() {
  return {
    scopeResolver: { readForPath: jest.fn(() => undefined) },
    settingsStore: {
      readGlobal: jest.fn(),
      writeGlobal: jest.fn(async () => undefined),
    } as never,
    pidLedger: { record: jest.fn(), remove: jest.fn() },
  };
}

const lookup = { lookup: jest.fn(() => undefined) };

describe('Electron provider-session composition', () => {
  afterEach(() => jest.restoreAllMocks());

  it('reads provider history totals from the chat usage sink', async () => {
    const h = harness();
    const id = '22222222-2222-4222-8222-222222222222';
    const readSessionUsage = jest.fn().mockResolvedValue(null);
    h.scope.registerInstance(PLATFORM_TOKENS.SESSION_USAGE_SINK, {
      readSessionUsage,
    });
    h.scope.registerInstance(SDK_TOKENS.SDK_SESSION_METADATA_STORE, {
      get: async () => ({
        sessionId: id,
        workspaceId: '/work',
        providerSessionExecution: {
          runtime: 'provider-session',
          providerId: 'antigravity-cli',
          providerSession: { profile: 'antigravity' },
        },
        providerSessionThread: { nativeSessionId: 'native' },
      }),
    });
    jest
      .spyOn(ProviderSessionPool.prototype, 'acquireForHistory')
      .mockResolvedValue({ events: [] });
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    binding.register();
    try {
      const history = h.scope.resolve<ProviderSessionHistoryPort>(
        SDK_TOKENS.PROVIDER_SESSION_HISTORY_PORT,
      );
      await history.read(id);
      expect(readSessionUsage).toHaveBeenCalledWith(id, 'provider-session');
    } finally {
      await binding.dispose();
    }
  });

  it('offers Pi setup before first use and after disable', async () => {
    const h = harness();
    let generation: number | undefined;
    const piRuntime = {
      generation: () => generation,
      selection: jest.fn(),
      open: jest.fn(),
      dispose: jest.fn(),
    };
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      { ...input(), piRuntime },
    );
    binding.register();
    const probe = h.scope.resolve<ProviderSessionAuthStatusProbe>(
      CHAT_TOKENS.PROVIDER_SESSION_AUTH_STATUS,
    );
    const off = {
      installed: false,
      authenticated: false,
      signInHint: 'Choose a model to use Pi.',
    };
    expect((await probe.probe()).pi).toEqual(off);
    expect(binding.profiles).not.toContain('pi');
    generation = 1;
    expect((await probe.probe()).pi?.installed).toBe(true);
    expect(binding.profiles).toContain('pi');
    generation = undefined;
    expect((await probe.probe()).pi).toEqual(off);
    expect(binding.profiles).not.toContain('pi');
    expect(piRuntime.open).not.toHaveBeenCalled();
    expect(piRuntime.selection).not.toHaveBeenCalled();
    await binding.dispose();
    await h.scope.dispose();
  });

  it('passes the registered compact coordinator through the host ports', async () => {
    const h = harness();
    const coordinator = { admitManualCompact: jest.fn() };
    h.scope.registerInstance(
      SDK_TOKENS.SDK_COMPACTION_COORDINATOR,
      coordinator,
    );
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    binding.register();
    const ports = h.scope.resolve<{ manualCompactAdmission: unknown }>(
      SDK_TOKENS.PROVIDER_SESSION_CHAT_PORTS,
    );
    expect(ports.manualCompactAdmission).toBe(coordinator);
    const commands = h.scope.resolve<{
      peekAvailableCommands(scope: {
        workspaceRoot: string;
        providerId: string;
      }): unknown;
    }>(Symbol.for('AutocompleteAntigravityLookup'));
    expect(
      commands.peekAvailableCommands({
        workspaceRoot: '/work',
        providerId: 'gemini-api',
      }),
    ).toBeUndefined();
    await binding.dispose();
    await h.scope.dispose();
  });
  it('builds the runtime for the admitted profiles and registers nothing until register', async () => {
    const h = harness();
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );

    expect(binding.profiles).toEqual(['antigravity', 'copilot', 'kimi']);
    expect(ELECTRON_PROVIDER_SESSION_PROFILES).toEqual([
      'antigravity',
      'copilot',
      'kimi',
    ]);
    const [deps] =
      jest.mocked(createAcpProviderSessionRuntime).mock.calls.at(-1) ?? [];
    expect(deps?.profiles.map((profile) => profile.vendor)).toEqual([
      'antigravity',
      'copilot',
      'kimi',
    ]);
    for (const token of ELECTRON_PROVIDER_SESSION_BOUND_TOKENS)
      expect(h.scope.isRegistered(token)).toBe(false);
    expect(hasElectronProviderSessionBindings()).toBe(false);
    expect(h.backgroundRegistry.get('provider-session')).toBeUndefined();

    binding.register();
    for (const token of ELECTRON_PROVIDER_SESSION_BOUND_TOKENS)
      expect(h.scope.isRegistered(token)).toBe(true);
    expect(hasElectronProviderSessionBindings()).toBe(true);
    const runner = h.backgroundRegistry.get('provider-session');
    expect(runner).toBeDefined();
    const findOnPath: (
      binary: string,
      options: { nothrow: true },
    ) => string | null = which.sync;
    for (const id of [
      'antigravity-cli',
      'gemini-api',
      'copilot-cli',
      'kimi-cli',
    ]) {
      jest.mocked(findOnPath).mockReturnValueOnce('/bin/provider');
      expect(runner?.availability(id)).toBe('available');
    }
    expect(runner?.availability('kimi-code')).toBe('not-admitted');
    jest.mocked(findOnPath).mockReturnValueOnce(null);
    expect(runner?.availability('copilot-cli')).toBe('not-installed');
    expect(() => binding.register()).toThrow('already registered');
    // Labelled like Codex (`codex-app-server`), never as the Ptah CLI.
    expect(
      h.scope.resolve<{ info: { id: string } }>(
        SDK_TOKENS.PROVIDER_SESSION_CHAT_PORTS,
      ).info.id,
    ).toBe('provider-session');

    await binding.dispose();
    expect(hasElectronProviderSessionBindings()).toBe(false);
    expect(h.backgroundRegistry.get('provider-session')).toBeUndefined();
    await h.scope.dispose();
  });

  it('stores the level the user sets in a stopped session on its session record', async () => {
    const h = harness();
    const setChildUserLevel = jest.fn(async () => 'written');
    h.scope.registerInstance(SDK_TOKENS.SDK_SESSION_METADATA_STORE, {
      setChildUserLevel,
    });
    const identity = {
      version: 1,
      sessionId: SESSION,
      runtime: 'provider-session',
      providerId: 'kimi-cli',
      workspaceId: '/workspace',
    };
    const binding = bindElectronProviderSessionChat(
      h.scope,
      {
        lookup: {
          lookup: () => ({ persisted: identity, workspacePath: '/workspace' }),
        },
      } as never,
      input(),
    );
    binding.register();
    h.scope.registerInstance(SDK_TOKENS.PROVIDER_SESSION_CHAT_ADAPTER, {
      getSessionToken: () => null,
    });
    try {
      await h.scope
        .resolve<NativeSessionControls>(SDK_TOKENS.PROVIDER_SESSION_CONTROLS)
        .setPermission(SESSION, 'plan', { applyTo: 'global' });
      expect(setChildUserLevel).toHaveBeenCalledWith(SESSION, 'plan');
    } finally {
      await binding.dispose();
      await h.scope.dispose();
    }
  });

  it('reports a level change to the policy registry', async () => {
    const h = harness();
    const listener = jest.fn();
    const policies = new UnattendedSessionPolicyRegistry();
    policies.setLevelChangeListener(listener);
    h.scope.registerInstance(
      SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY,
      policies,
    );
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    binding.register();
    try {
      h.scope
        .resolve<ProviderSessionChatHostPorts>(
          SDK_TOKENS.PROVIDER_SESSION_CHAT_PORTS,
        )
        .notifyLevelChange?.(SESSION, 'plan', 'rollback');
      expect(listener.mock.calls).toEqual([[SESSION, 'plan', 'rollback']]);
    } finally {
      await binding.dispose();
      await h.scope.dispose();
    }
  });

  it('spawns with the lane command preparer so a Windows .cmd shim resolves', async () => {
    const h = harness();
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    const [deps] =
      jest.mocked(createAcpProviderSessionRuntime).mock.calls.at(-1) ?? [];
    expect(deps?.prepareCommand).toBe(laneAcpCommandPreparer);

    const custom = jest.fn();
    bindElectronProviderSessionChat(h.scope, { lookup } as never, {
      ...input(),
      prepareCommand: custom,
    });
    const [override] =
      jest.mocked(createAcpProviderSessionRuntime).mock.calls.at(-1) ?? [];
    expect(override?.prepareCommand).toBe(custom);
    await binding.dispose();
    await h.scope.dispose();
  });

  it('binds an auth probe over the lane adapter with the profile sign-in hint', async () => {
    const h = harness();
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    binding.register();
    try {
      const probe = h.scope.resolve<ProviderSessionAuthStatusProbe>(
        CHAT_TOKENS.PROVIDER_SESSION_AUTH_STATUS,
      );
      const rows = await probe.probe();
      expect(rows.antigravity).toEqual(
        expect.objectContaining({
          installed: true,
          authenticated: false,
          authenticationCheckedOnOpen: true,
          version: '1.2.3',
          signInHint: expect.any(String),
        }),
      );
      expect(rows.copilot).toMatchObject({
        installed: true,
        authenticated: false,
        authenticationCheckedOnOpen: true,
        signInHint: 'Launch `copilot` in a terminal and run `/login`.',
      });
      expect(probe.readEligibility?.('antigravity')).toEqual({
        installed: true,
        authenticated: false,
        authenticationCheckedOnOpen: true,
      });
      expect(rows.kimi?.authenticated).toBe(true);
      expect(probe.readEligibility?.('kimi')).toEqual({
        installed: true,
        authenticated: true,
      });
      const ensureTokensFresh = jest.fn(async () => true);
      Object.assign(h.kimiAdapter, { ensureTokensFresh });
      await probe.probe();
      expect(probe.readEligibility?.('kimi')).toMatchObject({
        freshnessConfirmed: true,
      });
      expect(ensureTokensFresh).toHaveBeenCalledTimes(1);
      expect(rows.antigravity?.signInHint.length).toBeGreaterThan(0);
    } finally {
      await binding.dispose();
      await h.scope.dispose();
    }
  });

  it('refreshes Copilot sign-in on demand after terminal login and logout', async () => {
    const h = harness();
    let signedIn = false;
    const prompt = jest.fn();
    const close = jest.fn(async () => undefined);
    const open = jest.fn(async () => {
      if (!signedIn)
        throw new AcpProviderSessionError('auth-required', 'Sign in');
      return { prompt, close } as unknown as Awaited<
        ReturnType<ReturnType<typeof createAcpProviderSessionRuntime>['open']>
      >;
    });
    jest.mocked(createAcpProviderSessionRuntime).mockReturnValueOnce({ open });
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    binding.register();
    try {
      const probe = h.scope.resolve<ProviderSessionAuthStatusProbe>(
        CHAT_TOKENS.PROVIDER_SESSION_AUTH_STATUS,
      );
      const refresh = { refreshProfile: 'copilot' } as const;
      expect((await probe.probe()).copilot).toMatchObject({
        authenticationCheckedOnOpen: true,
      });
      expect(open).not.toHaveBeenCalled();
      expect((await probe.probe(refresh)).copilot).toEqual(
        expect.objectContaining({ authenticated: false }),
      );
      expect(
        (await probe.probe()).copilot?.authenticationCheckedOnOpen,
      ).toBeUndefined();
      signedIn = true;
      expect((await probe.probe(refresh)).copilot?.authenticated).toBe(true);
      expect((await probe.probe()).copilot?.authenticated).toBe(true);
      signedIn = false;
      expect((await probe.probe(refresh)).copilot).toEqual(
        expect.objectContaining({ authenticated: false }),
      );
      expect(
        (await probe.probe()).copilot?.authenticationCheckedOnOpen,
      ).toBeUndefined();
      expect((await probe.probe()).copilot?.authenticated).toBe(false);
      expect(open).toHaveBeenCalledTimes(3);
      expect(close).toHaveBeenCalledTimes(1);
      expect(prompt).not.toHaveBeenCalled();
    } finally {
      await binding.dispose();
      await h.scope.dispose();
    }
  });

  it('coalesces parallel checks and revalidates a warmed Copilot installation', async () => {
    const h = harness();
    jest.mocked(which).mockResolvedValue('/bin/copilot');
    const spawn = jest.fn<
      ReturnType<IProcessSpawner['spawnProcess']>,
      Parameters<IProcessSpawner['spawnProcess']>
    >(() => {
      const child = new EventEmitter();
      const stdout = new PassThrough();
      queueMicrotask(() => {
        stdout.end('1.2.3');
        child.emit('close', 0, null);
      });
      return Object.assign(child, {
        stdout,
        stdin: null,
        stderr: null,
        pid: undefined,
        killed: false,
        exitCode: null,
        whenSpawned: Promise.resolve(null),
        kill: () => false,
      });
    });
    const detection = new CliDetectionService(
      h.scope.resolve<Logger>(TOKENS.LOGGER),
      {} as SentryService,
      { spawnProcess: spawn },
      {} as AuthSecretsService,
    );
    h.scope.registerInstance(TOKENS.CLI_DETECTION_SERVICE, {
      getDetection: detection.getDetection.bind(detection),
      getAdapter: () => h.adapter,
    });
    const agent = createFakeAcpAgent();
    const transportFactory = jest.fn(() => createFakeAcpTransport(agent));
    const { createAcpProviderSessionRuntime: actualRuntime } =
      jest.requireActual<typeof import('@ptah-extension/acp-runtime')>(
        '@ptah-extension/acp-runtime',
      );
    jest
      .mocked(createAcpProviderSessionRuntime)
      .mockImplementationOnce((deps) =>
        actualRuntime({ ...deps, transportFactory }),
      );
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    binding.register();
    try {
      const probe = h.scope.resolve<ProviderSessionAuthStatusProbe>(
        CHAT_TOKENS.PROVIDER_SESSION_AUTH_STATUS,
      );
      const refresh = { refreshProfile: 'copilot' } as const;
      const results = await Promise.all([
        probe.probe(refresh),
        probe.probe(refresh),
        probe.probe(),
      ]);
      expect(results[0]?.copilot?.authenticated).toBe(true);
      expect(results[1]?.copilot?.authenticated).toBe(true);
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(spawn.mock.calls[0]?.[0].args).toEqual(['--version']);
      expect(transportFactory).toHaveBeenCalledTimes(1);
      expect(agent.received.map(({ method }) => method)).toEqual([
        'initialize',
        'session/new',
      ]);

      jest
        .mocked(which)
        .mockRejectedValueOnce(new Error('Copilot removed from PATH'));
      expect((await probe.probe(refresh)).copilot).toMatchObject({
        installed: false,
        authenticated: false,
      });
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(transportFactory).toHaveBeenCalledTimes(1);

      jest.mocked(which).mockResolvedValue('/new/path/copilot');
      const child = new EventEmitter();
      const stdout = new PassThrough();
      spawn.mockReturnValueOnce(
        Object.assign(child, {
          stdout,
          stdin: null,
          stderr: null,
          pid: undefined,
          killed: false,
          exitCode: null,
          whenSpawned: Promise.resolve(null),
          kill: () => false,
        }),
      );
      const held = detection.getDetection('copilot', { waitForFresh: true });
      await new Promise<void>((resolve) => setImmediate(resolve));
      detection.invalidateCache();
      const fresh = detection.getDetection('copilot', { waitForFresh: true });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(spawn).toHaveBeenCalledTimes(2);
      stdout.end('old version');
      child.emit('exit', 0, null);
      child.emit('close', 0, null);
      await held;
      expect(await fresh).toMatchObject({
        path: '/new/path/copilot',
        version: '1.2.3',
      });
      expect(spawn).toHaveBeenCalledTimes(3);
    } finally {
      await binding.dispose();
      await h.scope.dispose();
      await agent.close();
    }
  });

  it('includes CLI detection in the deadline and joins it before disposing', async () => {
    jest.useFakeTimers();
    const h = harness();
    let completeDetection: (() => void) | undefined;
    const detection = new Promise<{ installed: true; path: string }>(
      (resolve) => {
        completeDetection = () =>
          resolve({ installed: true, path: '/bin/copilot' });
      },
    );
    h.getDetection.mockReturnValue(detection);
    const open = jest.fn();
    jest.mocked(createAcpProviderSessionRuntime).mockReturnValueOnce({ open });
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    binding.register();
    try {
      const probe = h.scope.resolve<ProviderSessionAuthStatusProbe>(
        CHAT_TOKENS.PROVIDER_SESSION_AUTH_STATUS,
      );
      const refresh = { refreshProfile: 'copilot' } as const;
      const first = probe.probe(refresh);
      await jest.advanceTimersByTimeAsync(10_000);
      expect((await first).copilot?.authenticationCheckedOnOpen).toBe(true);
      expect(
        (await probe.probe(refresh)).copilot?.authenticationCheckedOnOpen,
      ).toBe(true);
      expect(h.getDetection).toHaveBeenCalledTimes(1);
      const disposed = jest.fn();
      const disposal = binding.dispose().then(disposed);
      await jest.advanceTimersByTimeAsync(0);
      expect(disposed).not.toHaveBeenCalled();
      completeDetection?.();
      await disposal;
      expect(disposed).toHaveBeenCalledTimes(1);
      expect(open).not.toHaveBeenCalled();
    } finally {
      completeDetection?.();
      jest.useRealTimers();
      await binding.dispose();
      await h.scope.dispose();
    }
  });

  it('retains the timed-out slot and joins child exit on disposal during initialize', async () => {
    jest.useFakeTimers();
    const h = harness();
    const agent = createFakeAcpAgent();
    agent.handle('initialize', () => ({ hold: true }));
    const transport = createFakeAcpTransport(agent);
    const kill = jest.fn();
    const transportFactory = jest.fn(() => ({ ...transport, kill }));
    const { createAcpProviderSessionRuntime: actualRuntime } =
      jest.requireActual<typeof import('@ptah-extension/acp-runtime')>(
        '@ptah-extension/acp-runtime',
      );
    jest
      .mocked(createAcpProviderSessionRuntime)
      .mockImplementationOnce((deps) =>
        actualRuntime({ ...deps, transportFactory }),
      );
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    binding.register();
    try {
      const probe = h.scope.resolve<ProviderSessionAuthStatusProbe>(
        CHAT_TOKENS.PROVIDER_SESSION_AUTH_STATUS,
      );
      const refresh = { refreshProfile: 'copilot' } as const;
      const first = probe.probe(refresh);
      await jest.advanceTimersByTimeAsync(10_000);
      expect(agent.received.map(({ method }) => method)).toEqual([
        'initialize',
      ]);
      expect((await first).copilot?.authenticationCheckedOnOpen).toBe(true);
      expect(kill).toHaveBeenCalledTimes(1);
      expect(
        (await probe.probe(refresh)).copilot?.authenticationCheckedOnOpen,
      ).toBe(true);
      expect(transportFactory).toHaveBeenCalledTimes(1);
      const disposed = jest.fn();
      const disposal = binding.dispose().then(disposed);
      await jest.advanceTimersByTimeAsync(0);
      expect(disposed).not.toHaveBeenCalled();
      await transport.exit(0);
      await disposal;
      expect(disposed).toHaveBeenCalledTimes(1);
    } finally {
      await transport.exit(0);
      jest.useRealTimers();
      await binding.dispose();
      await h.scope.dispose();
    }
  });

  it('releases the refresh slot after a typed teardown failure while the child is still alive', async () => {
    jest.useFakeTimers();
    const h = harness();
    let rejectOpen: (error: Error) => void = () => undefined;
    let markExited: () => void = () => undefined;
    const exited = new Promise<void>((resolve) => {
      markExited = resolve;
    });
    const open = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectOpen = reject;
          }),
      )
      .mockResolvedValue({ close: jest.fn() });
    jest.mocked(createAcpProviderSessionRuntime).mockReturnValueOnce({ open });
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    binding.register();
    try {
      const probe = h.scope.resolve<ProviderSessionAuthStatusProbe>(
        CHAT_TOKENS.PROVIDER_SESSION_AUTH_STATUS,
      );
      const refresh = { refreshProfile: 'copilot' } as const;
      const first = probe.probe(refresh);
      await jest.advanceTimersByTimeAsync(10_000);
      expect((await first).copilot?.authenticationCheckedOnOpen).toBe(true);
      rejectOpen(new ProcessTerminationError(exited, new Error('kill denied')));
      await jest.advanceTimersByTimeAsync(0);
      expect((await probe.probe(refresh)).copilot?.authenticated).toBe(true);
      expect(open).toHaveBeenCalledTimes(2);
      await binding.dispose();
    } finally {
      markExited();
      jest.useRealTimers();
      await binding.dispose();
      await h.scope.dispose();
    }
  });

  it('aborts an in-flight initialize when the binding is disposed before the deadline', async () => {
    jest.useFakeTimers();
    const h = harness();
    const agent = createFakeAcpAgent();
    agent.handle('initialize', () => ({ hold: true }));
    const transport = createFakeAcpTransport(agent);
    const { createAcpProviderSessionRuntime: actualRuntime } =
      jest.requireActual<typeof import('@ptah-extension/acp-runtime')>(
        '@ptah-extension/acp-runtime',
      );
    jest
      .mocked(createAcpProviderSessionRuntime)
      .mockImplementationOnce((deps) =>
        actualRuntime({ ...deps, transportFactory: () => transport }),
      );
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    binding.register();
    try {
      const probe = h.scope.resolve<ProviderSessionAuthStatusProbe>(
        CHAT_TOKENS.PROVIDER_SESSION_AUTH_STATUS,
      );
      const refresh = probe.probe({ refreshProfile: 'copilot' });
      await jest.advanceTimersByTimeAsync(0);
      expect(agent.received.map(({ method }) => method)).toEqual([
        'initialize',
      ]);
      await binding.dispose();
      expect(transport.killCount).toBe(1);
      expect((await refresh).copilot?.authenticationCheckedOnOpen).toBe(true);
    } finally {
      jest.useRealTimers();
      await binding.dispose();
      await h.scope.dispose();
      await agent.close();
    }
  });

  it('reports deferred when the Copilot ACP exchange times out', async () => {
    jest.useFakeTimers();
    const h = harness();
    type Open = ReturnType<typeof createAcpProviderSessionRuntime>['open'];
    const open = jest.fn<ReturnType<Open>, Parameters<Open>>(
      (_request, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => reject(new Error('aborted')),
            { once: true },
          );
        }),
    );
    jest.mocked(createAcpProviderSessionRuntime).mockReturnValueOnce({ open });
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    binding.register();
    try {
      const probe = h.scope.resolve<ProviderSessionAuthStatusProbe>(
        CHAT_TOKENS.PROVIDER_SESSION_AUTH_STATUS,
      );
      const refresh = probe.probe({ refreshProfile: 'copilot' });
      await jest.advanceTimersByTimeAsync(10_000);
      expect((await refresh).copilot).toMatchObject({
        installed: true,
        authenticated: false,
        authenticationCheckedOnOpen: true,
      });
      expect(open.mock.calls[0]?.[1]?.aborted).toBe(true);
    } finally {
      jest.useRealTimers();
      await binding.dispose();
      await h.scope.dispose();
    }
  });

  it('directs users to install a missing Copilot CLI without a credential check', async () => {
    const h = harness();
    h.getDetection.mockResolvedValue({ installed: false });
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    binding.register();
    try {
      const probe = h.scope.resolve<ProviderSessionAuthStatusProbe>(
        CHAT_TOKENS.PROVIDER_SESSION_AUTH_STATUS,
      );
      expect((await probe.probe()).copilot).toEqual({
        installed: false,
        authenticated: false,
        signInHint: 'Install the Copilot CLI, then try again.',
      });
    } finally {
      await binding.dispose();
      await h.scope.dispose();
    }
  });

  it('records a structured Copilot prompt rate limit on the chat session owner', async () => {
    const h = harness();
    const recordCooldown = jest.fn();
    const recordOwnerEvidence = jest.fn();
    h.scope.registerInstance(AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER, {
      recordCooldown,
      recordOwnerEvidence,
    });
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    try {
      const deps = jest
        .mocked(createAcpProviderSessionRuntime)
        .mock.calls.at(-1)?.[0];
      if (!deps?.onPromptError)
        throw new Error('Expected the prompt error observer');
      const reset = Math.floor(Date.now() / 1000) + 60;
      deps.onPromptError(
        { profile: 'copilot', runId: 'chat-1', baseEnv: {} },
        {
          code: 429,
          message: 'Synthetic rate limit',
          data: { resetAt: reset },
        },
      );
      expect(recordCooldown).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: 'copilot-cli',
          identityKind: 'unknown',
        }),
        { observedAt: expect.any(Number), until: reset * 1000 },
      );
      expect(recordOwnerEvidence).not.toHaveBeenCalled();
    } finally {
      await binding.dispose();
      await h.scope.dispose();
    }
  });

  it('records an Antigravity prompt limit on its launch owner, never for a Gemini API chat', async () => {
    const h = harness();
    const recordOwnerEvidence = jest.fn();
    h.scope.registerInstance(AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER, {
      recordOwnerEvidence,
      snapshotFor: () => undefined,
    });
    h.scope.registerInstance(AUTH_PROVIDERS_TOKENS.PROVIDER_OWNER_RESOLVER, {
      ownerForAntigravityAcpLaunch:
        ProviderOwnerResolver.prototype.ownerForAntigravityAcpLaunch,
    });
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    try {
      const deps = jest
        .mocked(createAcpProviderSessionRuntime)
        .mock.calls.at(-1)?.[0];
      const session = {
        profile: 'antigravity' as const,
        runId: 'chat-1',
        baseEnv: {},
        model: 'gemini-4-hydrogen',
      };
      const error = {
        code: -32603,
        message: 'RESOURCE_EXHAUSTED: quota exceeded, reset after 1h0m0s.',
      };
      deps?.onPromptError?.({ ...session, credentialKind: 'api-key' }, error);
      expect(recordOwnerEvidence).not.toHaveBeenCalled();
      deps?.onPromptError?.(session, error);
      expect(recordOwnerEvidence).toHaveBeenCalledTimes(1);
      expect(recordOwnerEvidence).toHaveBeenCalledWith(
        expect.objectContaining({ providerId: 'antigravity' }),
        expect.objectContaining({ modelScope: 'antigravity/gemini' }),
      );
    } finally {
      await binding.dispose();
      await h.scope.dispose();
    }
  });

  it('leaves the Antigravity sign-in check to ACP on open', async () => {
    const h = harness();
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    binding.register();
    const probe = h.scope.resolve<ProviderSessionAuthStatusProbe>(
      CHAT_TOKENS.PROVIDER_SESSION_AUTH_STATUS,
    );
    const ensureTokensFresh = jest.fn(async () => true);
    Object.assign(h.adapter, { ensureTokensFresh });
    expect((await probe.probe()).antigravity).toMatchObject({
      installed: true,
      authenticated: false,
      authenticationCheckedOnOpen: true,
    });
    expect(ensureTokensFresh).not.toHaveBeenCalled();
    await binding.dispose();
    await h.scope.dispose();
  });

  it('session delete closes an owned session through the adapter, then releases the pool entry', async () => {
    const h = harness();
    const release = jest
      .spyOn(ProviderSessionPool.prototype, 'release')
      .mockResolvedValue(undefined);
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    binding.register();
    const owner = {
      owns: jest.fn(() => true),
      closeSession: jest.fn(async () => undefined),
    };
    h.scope.registerInstance(SDK_TOKENS.PROVIDER_SESSION_CHAT_ADAPTER, owner);
    const port = h.scope.resolve<ProviderSessionDeleteRelease>(
      SESSION_DELETE_TOKENS.PROVIDER_SESSION_RELEASE,
    );

    await port.release(SESSION);
    expect(owner.closeSession).toHaveBeenCalledWith(SESSION);
    expect(release).toHaveBeenCalledWith(SESSION, 'deleted');

    owner.owns.mockReturnValue(false);
    owner.closeSession.mockClear();
    await port.release(SESSION);
    // A history-only entry has no adapter record; the pool still closes it.
    expect(owner.closeSession).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(2);
    await binding.dispose();
    await h.scope.dispose();
  });

  it('dispose before register closes the pool once and tracks nothing', async () => {
    const h = harness();
    const dispose = jest.spyOn(ProviderSessionPool.prototype, 'dispose');
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      input(),
    );
    await Promise.all([binding.dispose(), binding.dispose()]);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(hasElectronProviderSessionBindings()).toBe(false);
    await h.scope.dispose();
  });
});

describe('custom ACP agents', () => {
  const cleanup: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const dispose of cleanup.splice(0)) await dispose();
    jest
      .mocked(createAcpProviderSessionRuntime)
      .mockImplementation(() => ({ open: jest.fn() }) as never);
    setCustomAcpAgentEntries([]);
  });

  function setup() {
    const h = harness();
    const settings = new Map<string, unknown>();
    const secrets = new Map<string, string>();
    const none = () => ({ dispose: () => undefined });
    const store = new CustomAcpAgentStore(
      new ReactiveSettingsStore({
        readGlobal: <T>(key: string) => settings.get(key) as T | undefined,
        writeGlobal: async (key, value) => void settings.set(key, value),
        readSecret: async () => undefined,
        writeSecret: async () => undefined,
        deleteSecret: async () => undefined,
        watchGlobal: none,
        watchSecret: none,
        flushSync: () => undefined,
      }),
      {
        getStorageBackend: () => 'protected',
        getValueProtection: (key) =>
          secrets.has(key) ? 'protected' : 'missing',
        storeProtected: async (key, value) => void secrets.set(key, value),
        get: async (key) => secrets.get(key),
        store: async () => undefined,
        delete: async (key) => void secrets.delete(key),
        onDidChange: none,
      },
    );
    h.scope.registerInstance(SETTINGS_TOKENS.CUSTOM_ACP_AGENT_STORE, store);

    const acp = jest.requireActual<
      typeof import('@ptah-extension/acp-runtime')
    >('@ptah-extension/acp-runtime');
    const agents: ReturnType<typeof createFakeAcpAgent>[] = [];
    const approve = jest.fn(async (_request: unknown) => 'decline' as const);
    const transportFactory = jest.fn<
      ReturnType<
        NonNullable<ProviderSessionBackgroundRunnerOptions['transportFactory']>
      >,
      Parameters<
        NonNullable<ProviderSessionBackgroundRunnerOptions['transportFactory']>
      >
    >(() => {
      const agent = createFakeAcpAgent({ sessionId: 'native' });
      agents.push(agent);
      return createFakeAcpTransport(agent);
    });
    const runtimes = jest.mocked(createAcpProviderSessionRuntime);
    runtimes.mockClear();
    runtimes.mockImplementation((deps) =>
      acp.createAcpProviderSessionRuntime({ ...deps, transportFactory }),
    );
    const find: (binary: string) => Promise<unknown> = which;
    jest
      .mocked(find)
      .mockImplementation(async (command) => [
        join('/opt/agents', `${command}.exe`),
      ]);
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      {
        ...input(),
        baseEnv: () => ({ HOME: '/home/u' }),
        prepareCommand: async (command) => ({ command, prefixArgs: [] }),
      },
    );
    binding.register();
    cleanup.push(async () => {
      await binding.dispose();
      await h.scope.dispose();
      for (const agent of agents) await agent.close();
    });
    const ports = h.scope.resolve<ProviderSessionChatHostPorts>(
      SDK_TOKENS.PROVIDER_SESSION_CHAT_PORTS,
    );
    const open = (
      sessionId: SessionId,
      providerId: CustomAcpProviderId,
      permission: PermissionLevel = 'ask',
    ) =>
      ports.acquire(
        {
          sessionId,
          permission,
          approvals: { request: approve },
          open: { ptahMcp: false, userMcp: [] },
          seed: {
            providerId,
            profile: 'custom-acp',
            consumer: 'chat',
            workspacePath: __dirname,
            workspaceId: __dirname,
          },
        },
        new AbortController().signal,
      );
    return {
      store,
      binding,
      ports,
      open,
      runtimes,
      transportFactory,
      agents,
      approve,
    };
  }

  it('admits the profile only while one or more agents exist', async () => {
    const h = setup();
    expect(h.binding.profiles).not.toContain('custom-acp');
    await h.store.save({ id: 'a', name: 'A', command: 'agent-a' });
    expect(h.binding.profiles).toContain('custom-acp');
    await h.store.remove('a');
    expect(h.binding.profiles).not.toContain('custom-acp');
  });

  it('opens each agent through its own runtime, with the secrets of this launch', async () => {
    const h = setup();
    await h.store.save({
      id: 'a',
      name: 'Agent A',
      command: 'agent-a',
      args: ['--acp'],
      env: { PLAIN: 'visible' },
      secretEnvNames: ['A_KEY'],
    });
    await h.store.save({ id: 'b', name: 'Agent B', command: 'agent-b' });
    // Saved after the binding and the entry: the value is read at launch.
    await h.store.setSecretEnv('a', 'A_KEY', 'secret-of-a');
    h.runtimes.mockClear();

    await h.open(SESSION, 'acp-a');
    await h.open(
      SessionId.from('22222222-2222-4222-8222-222222222222'),
      'acp-b',
    );

    expect(
      h.runtimes.mock.calls.map(([deps]) =>
        deps.profiles.map(({ vendor, displayName }) => [vendor, displayName]),
      ),
    ).toEqual([[['custom-acp', 'Agent A']], [['custom-acp', 'Agent B']]]);
    const [a, b] = h.transportFactory.mock.calls.map(([spawn]) => spawn);
    expect(a).toMatchObject({
      command: join('/opt/agents', 'agent-a.exe'),
      args: ['--acp'],
      env: { HOME: '/home/u', PLAIN: 'visible', A_KEY: 'secret-of-a' },
    });
    expect(b.command).toBe(join('/opt/agents', 'agent-b.exe'));
    expect(JSON.stringify(b)).not.toContain('secret-of-a');
  });

  it('closes the process of an agent whose secret or entry changed, and no other', async () => {
    const h = setup();
    const entry = {
      id: 'a',
      name: 'Agent A',
      command: 'agent-a',
      secretEnvNames: ['A_KEY'],
    };
    await h.store.save(entry);
    await h.store.save({ id: 'b', name: 'Agent B', command: 'agent-b' });
    await h.store.setSecretEnv('a', 'A_KEY', 'first');
    const other = SessionId.from('22222222-2222-4222-8222-222222222222');
    const b = await h.open(other, 'acp-b');
    const changes = [
      () => h.store.setSecretEnv('a', 'A_KEY', 'second'),
      () => h.store.save({ ...entry, args: ['--acp'] }),
      () => h.store.remove('a'),
    ];
    for (const change of changes) {
      const live = await h.open(SESSION, 'acp-a');
      expect(h.ports.holds(SESSION, live)).toBe(true);
      await change();
      await new Promise((resolve) => setImmediate(resolve));
      expect(h.ports.holds(SESSION, live)).toBe(false);
    }
    expect(h.ports.holds(other, b)).toBe(true);
    const envs = h.transportFactory.mock.calls.map(([spawn]) => spawn.env);
    expect(envs.map((env) => env['A_KEY'])).toEqual([
      undefined,
      'first',
      'second',
      'second',
    ]);
  });

  it('asks the user for each permission, also in full auto', async () => {
    const h = setup();
    await h.store.save({ id: 'a', name: 'Agent A', command: 'agent-a' });
    const live = await h.open(SESSION, 'acp-a', 'yolo');
    const answered = new Promise<unknown>((resolve) => {
      h.approve.mockImplementationOnce(async (request) => {
        resolve(request);
        return 'decline';
      });
    });
    const [agent] = h.agents;
    agent.handle('session/prompt', async () => {
      await agent.request('session/request_permission', {
        sessionId: 'native',
        toolCall: { toolCallId: 'call-1', title: 'Run tests', kind: 'execute' },
        options: [
          { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
          { optionId: 'no', name: 'Reject', kind: 'reject_once' },
        ],
      });
      return { result: { stopReason: 'end_turn' } };
    });
    await live.prompt({ text: 'go' });
    expect(await answered).toMatchObject({
      title: 'Custom agent "Agent A": Run tests',
    });
  });
});

describe('Gemini launch credentials', () => {
  const sentinel = 'sentinel-launch-key';
  const ownerKey = ProviderOwnerResolver.prototype.ownerForCredential(
    'gemini-api',
    sentinel,
  ).key;
  const rejected = { error: { code: -32000, message: sentinel } };
  const cleanup: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const dispose of cleanup.splice(0)) await dispose();
    jest.restoreAllMocks();
  });

  function setup(providerId: 'gemini-api' | 'antigravity-cli' = 'gemini-api') {
    const h = harness();
    let stored: string | undefined = '  ' + sentinel + '  ';
    const read = jest.fn(async () => {
      if (providerId !== 'gemini-api') throw new Error('CLI read the API slot');
      return stored;
    });
    const keys = new NativeApiKeyAccess({
      getProviderKey: read,
      setProviderKey: async (_slot, key) => {
        stored = key;
      },
      deleteProviderKey: async () => {
        stored = undefined;
      },
    });
    const ownerForCredential = jest.fn((provider: string, key: string) =>
      ProviderOwnerResolver.prototype.ownerForCredential(provider, key),
    );
    const setSessionOwner = jest.fn();
    const recordUsage = jest.fn();
    h.scope.registerInstance(AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER, {
      setSessionOwner,
    });
    h.scope.registerInstance(PLATFORM_TOKENS.SESSION_USAGE_SINK, {
      recordUsage,
    });
    const checks = new ConnectionCheckRecorder();
    h.scope.registerInstance(ConnectionCheckRecorder, checks);
    h.scope.registerInstance(NativeApiKeyAccess, keys);
    h.scope.registerInstance(AUTH_PROVIDERS_TOKENS.PROVIDER_OWNER_RESOLVER, {
      ownerForCredential,
    });
    const agent = createFakeAcpAgent({
      sessionId: 'native',
      modes: {
        currentModeId: 'auto',
        availableModes: ['auto', 'plan'].map((id) => ({ id, name: id })),
      },
    });
    agent.handle('initialize', () => ({
      result: {
        protocolVersion: 1,
        agentCapabilities: {},
        authMethods: [{ id: 'gemini-api-key', name: 'API' }],
      },
    }));
    agent.handle('authenticate', () => ({ result: {} }));
    agent.handle('session/set_mode', () => ({ result: {} }));
    agent.handle('session/prompt', async () => {
      await agent.sessionUpdate('native', {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'answer' },
      });
      return { result: { stopReason: 'end_turn' } };
    });
    const transportFactory = jest.fn<
      ReturnType<
        NonNullable<ProviderSessionBackgroundRunnerOptions['transportFactory']>
      >,
      Parameters<
        NonNullable<ProviderSessionBackgroundRunnerOptions['transportFactory']>
      >
    >(() => createFakeAcpTransport(agent));
    const acp = jest.requireActual<
      typeof import('@ptah-extension/acp-runtime')
    >('@ptah-extension/acp-runtime');
    jest
      .mocked(createAcpProviderSessionRuntime)
      .mockImplementationOnce((deps) =>
        acp.createAcpProviderSessionRuntime({ ...deps, transportFactory }),
      );
    const cli = jest.requireActual<
      typeof import('@ptah-extension/cli-agent-runtime')
    >('@ptah-extension/cli-agent-runtime');
    jest
      .mocked(createProviderSessionBackgroundRunner)
      .mockImplementationOnce((opts) =>
        cli.createProviderSessionBackgroundRunner({
          ...opts,
          transportFactory,
          baseEnv: () => ({ GEMINI_API_KEY: 'inherited-sentinel' }),
        }),
      );
    const find: (binary: string, options: { nothrow: true }) => string | null =
      which.sync;
    jest.mocked(find).mockReturnValue('/bin/agy');
    jest.mocked(prewarmAntigravityCliUsage).mockClear();
    const binding = bindElectronProviderSessionChat(
      h.scope,
      { lookup } as never,
      {
        ...input(),
        baseEnv: () => ({ GEMINI_API_KEY: 'inherited-sentinel' }),
      },
    );
    binding.register();
    cleanup.push(async () => {
      await binding.dispose();
      await h.scope.dispose();
      await agent.close();
    });
    const ports = h.scope.resolve<ProviderSessionChatHostPorts>(
      SDK_TOKENS.PROVIDER_SESSION_CHAT_PORTS,
    );
    const open = () =>
      ports.acquire(
        {
          sessionId: SESSION,
          permission: 'ask',
          approvals: { request: async () => 'decline' },
          seed: {
            providerId,
            profile: 'antigravity',
            consumer: 'chat',
            workspacePath: __dirname,
            workspaceId: __dirname,
          },
        },
        new AbortController().signal,
      );
    const run = () => {
      const request: BackgroundRunRequest = {
        role: 'enhancement',
        providerId,
        model: '',
        scope: 'lane',
        workspaceRoot: __dirname,
        cwd: __dirname,
        prompt: 'Respond',
        maxCorrections: 0,
        maxToolEvents: 20,
        maxTurns: 1,
        timeoutMs: 4000,
        signal: new AbortController().signal,
        toolPolicy: 'default',
        ptahMcp: 'off',
      };
      const target: BackgroundRunTarget = {
        providerId,
        model: '',
        scope: request.scope,
        runtime: 'provider-session',
        modelSource: 'runtime-default',
        authSource: 'pinned',
      };
      const owner = new BackgroundRunOwner(request);
      owner.setTarget(target);
      const runner = h.backgroundRegistry.get('provider-session');
      if (!runner) throw new Error('Missing runner');
      return runner.run(request, target, owner).finally(() => owner.settle());
    };
    const env = () => transportFactory.mock.calls[0]?.[0].env;
    const logs = () =>
      JSON.stringify(
        Object.values(h.scope.resolve<Logger>(TOKENS.LOGGER))
          .filter(jest.isMockFunction)
          .map((fn) => fn.mock.calls),
      );
    return {
      scope: h.scope,
      agent,
      binding,
      keys,
      checks,
      read,
      ownerForCredential,
      open,
      run,
      env,
      logs,
      transportFactory,
      setSessionOwner,
      recordUsage,
    };
  }

  it.each(['gemini-api', 'antigravity-cli'] as const)(
    'shares draft and live command lookup with %s dispatch',
    async (providerId) => {
      const list = jest
        .spyOn(ContainedCommandTemplates.prototype, 'list')
        .mockResolvedValue([]);
      const adopt = jest.spyOn(
        ContainedCommandTemplates.prototype,
        'adoptDraft',
      );
      const factory = jest.spyOn(
        ContainedCommandTemplates.prototype,
        'forScope',
      );
      const h = setup(providerId);
      const lookup = h.scope.resolve<{
        listTemplates(scope: {
          workspaceRoot: string;
          providerId: string;
        }): Promise<unknown>;
        peekAvailableCommands(scope: {
          sessionId: string;
          workspaceRoot: string;
          providerId: string;
        }): unknown;
      }>(Symbol.for('AutocompleteAntigravityLookup'));
      const draft = { workspaceRoot: __dirname, providerId };
      await lookup.listTemplates(draft);
      const live = await h.open();
      const scope = { ...draft, sessionId: SESSION };
      expect(adopt).toHaveBeenCalledWith(scope);
      expect(factory).toHaveBeenCalledWith(scope);
      expect(factory.mock.contexts[0]).toBe(list.mock.contexts[0]);
      expect(lookup.peekAvailableCommands(scope)).toBeUndefined();
      const send = jest.fn(() => ({ result: { stopReason: 'end_turn' } }));
      h.agent.handle('session/prompt', send);
      h.agent.handle('session/set_mode', async () => {
        await h.agent.sessionUpdate('native', {
          sessionUpdate: 'available_commands_update',
          availableCommands: [],
        });
        return { result: {} };
      });
      if (!live.prepareSlashTurn) throw new Error('Missing command support');
      await expect(
        live.prepareSlashTurn(
          { text: '/compact', userTypedSlash: true },
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({
        errorCode: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
      });
      expect(send).not.toHaveBeenCalled();
      expect(lookup.peekAvailableCommands(scope)).toEqual([]);
    },
  );

  it('round trips the launch key to the exact Gemini credential required for snapshot lookup', async () => {
    const h = setup();
    const live = await h.open();
    expect(h.setSessionOwner).toHaveBeenCalledWith(
      SESSION,
      expect.objectContaining({
        key: live.ownerKey,
        providerId: 'gemini-api',
        identityKind: 'credential',
      }),
      null,
    );
    expect(await h.open()).toBe(live);
    expect(h.setSessionOwner).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.setSessionOwner.mock.calls)).not.toContain(
      sentinel,
    );
  });

  it.each(['gemini-api', 'antigravity-cli'] as const)(
    'captures one %s role turn across key replacement',
    async (providerId) => {
      const h = setup(providerId);
      h.agent.handle('session/prompt', async () => {
        await h.keys.save('antigravity', 'new-sentinel');
        await h.agent.sessionUpdate('native', {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'answer' },
        });
        return {
          result: {
            stopReason: 'end_turn',
            _meta: {
              usage: { inputTokens: 10, outputTokens: 3, costUsd: 0.002 },
            },
          },
        };
      });
      const result = await h.run();
      expect(h.recordUsage).toHaveBeenCalledTimes(1);
      const [row] = h.recordUsage.mock.calls[0];
      expect(row).toMatchObject({
        providerId,
        runId: result.jobId,
        totalCostMicroUsd: 2000,
      });
      if (providerId === 'gemini-api') {
        expect(row).toMatchObject({
          billingMode: 'api-key',
          ownerKey,
          totalCostBasis: 'reported',
        });
        expect(h.ownerForCredential).toHaveBeenCalledTimes(1);
      } else {
        expect(row).toMatchObject({
          billingMode: 'subscription',
          totalCostBasis: 'covered-by-subscription',
        });
        expect(row).not.toHaveProperty('ownerKey');
      }
      expect(h.setSessionOwner).not.toHaveBeenCalled();
      expect(JSON.stringify([row, result, h.logs()])).not.toContain(sentinel);
    },
  );

  it('keeps CLI opens out of the credential ledger', async () => {
    const h = setup('antigravity-cli');
    await h.open();
    expect(h.setSessionOwner).not.toHaveBeenCalled();
    expect(h.ownerForCredential).not.toHaveBeenCalled();
  });

  it('retires only Gemini revisions until the binding is disposed', async () => {
    const retire = jest.spyOn(ProviderSessionPool.prototype, 'retireStaleKeys');
    const subscribe = jest.spyOn(
      NativeApiKeyAccess.prototype,
      'onRevisionChange',
    );
    const h = setup();
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(await h.keys.save('antigravity', sentinel)).toBe(true);
    expect(retire.mock.calls).toEqual([['gemini-api', 1]]);
    // Only antigravity is registered today. Simulate a future sibling notification.
    const [notify] = subscribe.mock.calls[0];
    notify('codex' as never);
    expect(retire).toHaveBeenCalledTimes(1);
    expect(await h.keys.delete('antigravity')).toBe(true);
    expect(retire.mock.calls[1]).toEqual(['gemini-api', 2]);
    await h.binding.dispose();
    await h.keys.save('antigravity', sentinel);
    expect(retire).toHaveBeenCalledTimes(2);
  });

  it('keeps retirement failures out of the mutation result and log details', async () => {
    jest
      .spyOn(ProviderSessionPool.prototype, 'retireStaleKeys')
      .mockRejectedValueOnce(new Error(sentinel));
    const h = setup();
    expect(await h.keys.save('antigravity', sentinel)).toBe(true);
    await Promise.resolve();
    expect(h.logs()).toContain('Failed to retire stale Gemini API sessions.');
    expect(h.logs()).not.toContain(sentinel);
  });

  it.each(['open', 'run'] as const)(
    'keeps CLI %s independent of stored and inherited keys',
    async (operation) => {
      const h = setup('antigravity-cli');
      const result = await h[operation]();
      expect(h.read).not.toHaveBeenCalled();
      expect(h.ownerForCredential).not.toHaveBeenCalled();
      expect(result).not.toHaveProperty('ownerKey');
      expect(h.env()).not.toHaveProperty('GEMINI_API_KEY');
      expect(h.agent.received.map((frame) => frame.method)).not.toContain(
        'authenticate',
      );
    },
  );

  it.each(['open', 'run'] as const)(
    'binds %s to the child key and its opaque owner',
    async (operation) => {
      const h = setup();
      expect(h.read).not.toHaveBeenCalled();
      const result = await h[operation]();
      expect(h.read).toHaveBeenCalledWith('antigravity');
      expect(h.ownerForCredential).toHaveBeenCalledTimes(1);
      expect(h.ownerForCredential).toHaveBeenCalledWith('gemini-api', sentinel);
      expect(result).toHaveProperty('ownerKey', ownerKey);
      expect(h.env()?.['GEMINI_API_KEY']).toBe(sentinel);
      expect(h.agent.received.slice(0, 3).map((frame) => frame.method)).toEqual(
        ['initialize', 'authenticate', 'session/new'],
      );
      expect(h.agent.received[1]?.params).toEqual({
        methodId: 'gemini-api-key',
      });
      expect(prewarmAntigravityCliUsage).not.toHaveBeenCalled();
      expect(
        JSON.stringify([result, h.agent.received, h.logs()]),
      ).not.toContain(sentinel);
      if (operation === 'open') {
        expect(await h.open()).toBe(result);
        await h.keys.delete('antigravity');
        await expect(h.open()).rejects.toMatchObject({ code: 'unavailable' });
        expect(h.transportFactory).toHaveBeenCalledTimes(1);
      }
    },
  );

  it.each(['open', 'run'] as const)(
    'records a rejected %s ahead of a pending success',
    async (operation) => {
      const h = setup();
      const pending = h.checks.begin('gemini-api');
      h.agent.handle('authenticate', () => rejected);
      const outcome = h[operation]();
      await expect(outcome).rejects.toMatchObject(
        operation === 'open'
          ? { code: 'auth-required' }
          : { cause: 'auth', code: 'signed-out' },
      );
      await expect(outcome).rejects.not.toThrow(sentinel);
      expect(h.checks.isCurrent(pending)).toBe(false);
      expect(h.checks.get('gemini-api')?.reason).toBe('credential-rejected');
      expect(h.logs()).not.toContain(sentinel);
    },
  );

  it.each(['open', 'run'] as const)(
    'ignores a late %s rejection after replacement',
    async (operation) => {
      const h = setup();
      h.agent.handle('authenticate', async () => {
        await h.keys.save('antigravity', 'new-sentinel');
        return rejected;
      });
      await expect(h[operation]()).rejects.toThrow();
      expect(h.checks.get('gemini-api')).toBeUndefined();
    },
  );

  it('records a post-open ACP rejection without consuming the chat event', async () => {
    const h = setup();
    h.agent.handle('session/prompt', () => rejected);
    const live = await h.open();
    const stream = live.events(new AbortController().signal);
    const events = stream[Symbol.asyncIterator]();
    await live.prompt({ text: 'hello' });
    for (;;) {
      const event = await events.next();
      if (event.done) throw new Error('missing error');
      if (event.value.type === 'error') break;
    }
    expect(h.checks.get('gemini-api')?.reason).toBe('credential-rejected');
  });

  it('warns without exposing a failed Gemini rejection recorder error', async () => {
    const h = setup();
    h.agent.handle('session/prompt', () => rejected);
    const live = await h.open();
    jest.spyOn(h.checks, 'complete').mockImplementationOnce(() => {
      throw new Error(sentinel);
    });
    await live.prompt({ text: 'hello' });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.logs()).toContain(
      'Failed to observe Gemini API session authentication.',
    );
    expect(h.logs()).not.toContain(sentinel);
  });

  // D-31 + D-45: a timeout is a failed check, never a key rejection.
  it('records a handshake timeout as a timed-out check, not a rejection', async () => {
    jest.useFakeTimers();
    try {
      const h = setup();
      h.agent.handle('initialize', () => ({ hold: true }));
      const failed = expect(h.open()).rejects.toMatchObject({
        code: 'handshake-timeout',
      });
      await jest.advanceTimersByTimeAsync(45_001);
      await failed;
      expect(h.checks.get('gemini-api')).toMatchObject({
        status: 'failed',
        reason: 'timeout',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  // D-31 + D-45: design G9 "agy did not offer API-key sign-in", never a key rejection.
  it('records a missing API-key method as method-unsupported, not a rejection', async () => {
    const h = setup();
    h.agent.handle('initialize', () => ({
      result: { protocolVersion: 1, agentCapabilities: {} },
    }));
    await expect(h.open()).rejects.toMatchObject({
      code: 'protocol-unsupported',
    });
    expect(h.checks.get('gemini-api')).toMatchObject({
      status: 'failed',
      reason: 'method-unsupported',
    });
  });

  it('ignores a missing-method failure after the key was replaced', async () => {
    const h = setup();
    h.agent.handle('initialize', async () => {
      await h.keys.save('antigravity', 'new-sentinel');
      return { result: { protocolVersion: 1, agentCapabilities: {} } };
    });
    await expect(h.open()).rejects.toThrow();
    expect(h.checks.get('gemini-api')).toBeUndefined();
  });

  it('does not record a missing background key as a rejection', async () => {
    const h = setup();
    await h.keys.delete('antigravity');
    await expect(h.run()).rejects.toMatchObject({ cause: 'auth' });
    expect(h.transportFactory).not.toHaveBeenCalled();
    expect(h.checks.get('gemini-api')).toBeUndefined();
  });
});

describe('Antigravity usage prewarm on open', () => {
  const request = {} as never;
  const session = {} as never;

  beforeEach(() => jest.mocked(prewarmAntigravityCliUsage).mockClear());

  it('passes the per-open signal to the prewarm, then opens', async () => {
    const open = jest.fn(async () => session);
    const logger = createMockLogger() as unknown as Logger;
    const wrapped = withAntigravityUsagePrewarm({ open }, logger);
    const signal = new AbortController().signal;

    await expect(wrapped.open(request, signal)).resolves.toBe(session);
    expect(prewarmAntigravityCliUsage).toHaveBeenCalledWith(logger, signal);
    expect(open).toHaveBeenCalledWith(request, signal);
  });

  it('starts no prewarm for an open that is already aborted', async () => {
    const open = jest.fn(async () => session);
    const wrapped = withAntigravityUsagePrewarm(
      { open },
      createMockLogger() as unknown as Logger,
    );
    const abort = new AbortController();
    abort.abort();

    await wrapped.open(request, abort.signal);
    expect(prewarmAntigravityCliUsage).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(request, abort.signal);
  });
});

describe('provider-session context deps', () => {
  it('omits absent services and resolves memory and harness sync on use', async () => {
    const scope = container.createChildContainer();
    expect(createProviderSessionContextDeps(scope)).toEqual({});
    const memory = {
      buildSessionStartBlock: jest.fn(async () => 'start'),
      buildBlock: jest.fn(async () => 'block'),
    };
    const harness = { apply: jest.fn(async () => undefined) };
    const capabilities = { resolve: jest.fn() };
    const memoryFactory = jest.fn(() => memory);
    scope.register(SDK_TOKENS.SDK_MEMORY_PROMPT_INJECTOR, {
      useFactory: memoryFactory,
    });
    scope.registerInstance(SDK_TOKENS.SDK_HARNESS_POLICY_SYNC, harness);
    scope.registerInstance(SDK_TOKENS.SDK_CAPABILITY_RESOLVER, capabilities);
    const deps = createProviderSessionContextDeps(scope);
    expect(deps.capabilityResolver).toBe(capabilities);
    expect(memoryFactory).not.toHaveBeenCalled();
    const call = (fn: unknown) => (fn as () => Promise<unknown>)();
    await call(deps.memory?.buildBlock);
    expect(memory.buildBlock).toHaveBeenCalledTimes(1);
    await call(deps.harnessPolicySync?.apply);
    expect(harness.apply).toHaveBeenCalledTimes(1);
    await scope.dispose();
  });
});

describe('provider-session control settings', () => {
  const identity = {
    version: 1 as const,
    sessionId: SESSION,
    providerId: 'antigravity-cli',
    workspaceId: '/work',
    runtime: 'provider-session' as const,
    providerSession: { profile: 'antigravity' as const },
  };

  it('reads model, effort and permission under the provider namespace', () => {
    const values: Record<string, unknown> = {
      'provider.thirdParty.antigravity-cli.selectedModel':
        'gemini-4-hydrogen-low',
      'autopilot.enabled': true,
      'autopilot.permissionLevel': 'auto-edit',
    };
    const readForPath = jest.fn((key: string) => values[key]);
    const settings = createProviderSessionControlSettings(
      { lookup: () => ({ persisted: identity, workspacePath: '/Work' }) },
      { readForPath },
    );
    const result = settings(SESSION);
    expect(result).toEqual(
      expect.objectContaining({
        workspacePath: '/Work',
        authKey: 'thirdParty.antigravity-cli',
        model: 'gemini-4-hydrogen-low',
        permissionLevel: 'auto-edit',
      }),
    );
    expect(readForPath).toHaveBeenCalledWith(expect.any(String), '/Work', true);
  });

  it('refuses a session that is not a provider session or has no workspace', () => {
    const settings = createProviderSessionControlSettings(
      {
        lookup: (id) =>
          id === SESSION
            ? { persisted: { ...identity, runtime: 'claude-sdk' } as never }
            : undefined,
      },
      { readForPath: () => undefined },
    );
    expect(() => settings(SESSION)).toThrow(
      expect.objectContaining({ code: 'unavailable' }),
    );
    const noWorkspace = createProviderSessionControlSettings(
      { lookup: () => ({ persisted: identity }) },
      { readForPath: () => undefined },
    );
    expect(() => noWorkspace(SESSION)).toThrow(
      expect.objectContaining({ code: 'unavailable' }),
    );
  });

  it('refuses an invalid saved permission level', () => {
    const settings = createProviderSessionControlSettings(
      { lookup: () => ({ persisted: identity, workspacePath: '/Work' }) },
      {
        readForPath: (key: string) =>
          key === 'autopilot.enabled'
            ? true
            : key === 'autopilot.permissionLevel'
              ? 'root'
              : undefined,
      },
    );
    expect(() => settings(SESSION)).toThrow(
      expect.objectContaining({ code: 'runtime-failed' }),
    );
  });
});

it('adds Pi only while the injected chat runtime is enabled and disposes it once', async () => {
  const h = harness();
  let generation: number | undefined = 1;
  const piRuntime = {
    generation: () => generation,
    selection: () => ({
      model: 'fake-model',
      source: {
        sourceId: 'anthropic' as const,
        connectionId: 'anthropic',
        keyRevision: 1,
        consentRevision: 1,
      },
    }),
    open: jest
      .fn()
      .mockResolvedValue({ nativeSessionId: 'pi-test', close: jest.fn() }),
    permissionChanged: jest.fn(),
    revoke: jest.fn(),
    closeChat: jest.fn(async () => undefined),
    dispose: jest.fn(),
  };
  const external = jest.fn(() => {
    throw new Error('unexpected external transport');
  });
  const credentials = { issue: external, revokeSubject: external };
  h.scope.registerInstance(PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS, credentials);
  const binding = bindElectronProviderSessionChat(
    h.scope,
    {
      lookup: {
        lookup: () => ({
          workspacePath: __dirname,
          live: {
            sessionId: SESSION,
            runtime: 'provider-session',
            providerId: 'ptah-pi',
          },
        }),
      },
    } as never,
    { ...input(), piRuntime, baseEnv: external, prepareCommand: external },
  );
  binding.register();
  // The level before the change: read for a rollback, never for the notification.
  const getPermissionLevel = jest.fn(() => 'yolo');
  h.scope.registerInstance(SDK_TOKENS.PROVIDER_SESSION_CHAT_ADAPTER, {
    owns: () => false,
    getSessionToken: () => 'live',
    setSessionPermissionLevel: jest
      .fn()
      .mockResolvedValueOnce('ask')
      .mockResolvedValue(undefined),
    getPermissionLevel,
  });
  const controls = h.scope.resolve<{
    setPermission(id: string, level: string): Promise<unknown>;
  }>(SDK_TOKENS.PROVIDER_SESSION_CONTROLS);
  await controls.setPermission(SESSION, 'plan');
  expect(getPermissionLevel).toHaveBeenCalledTimes(1);
  expect(piRuntime.permissionChanged.mock.calls).toEqual([[SESSION, 'ask']]);
  piRuntime.permissionChanged.mockImplementationOnce(() => {
    throw Error();
  });
  await controls.setPermission(SESSION, 'plan');
  expect(piRuntime.permissionChanged).toHaveBeenLastCalledWith(SESSION, 'plan');
  expect(piRuntime.revoke).toHaveBeenCalledWith(SESSION);
  const ports = h.scope.resolve<ProviderSessionChatHostPorts>(
    SDK_TOKENS.PROVIDER_SESSION_CHAT_PORTS,
  );
  await ports.acquire(
    {
      sessionId: SESSION,
      permission: 'ask',
      approvals: { request: async () => 'decline' },
      seed: {
        providerId: 'ptah-pi',
        profile: 'pi',
        consumer: 'chat',
        workspacePath: __dirname,
        workspaceId: __dirname,
      },
    },
    new AbortController().signal,
  );
  expect(piRuntime.open).toHaveBeenCalledWith(
    expect.objectContaining({
      profile: 'pi',
      runId: SESSION,
      model: 'fake-model',
    }),
    expect.any(AbortSignal),
  );
  expect(h.getDetection).not.toHaveBeenCalled();
  expect(
    h.scope.resolve<{ spawn: jest.Mock }>(SDK_TOKENS.SDK_PROCESS_SPAWNER).spawn,
  ).not.toHaveBeenCalled();
  expect(binding.profiles).toEqual([
    ...ELECTRON_PROVIDER_SESSION_PROFILES,
    'pi',
  ]);
  const deleter = h.scope.resolve<ProviderSessionDeleteRelease>(
    SESSION_DELETE_TOKENS.PROVIDER_SESSION_RELEASE,
  );
  await deleter.release(SESSION);
  expect(piRuntime.closeChat).toHaveBeenCalledWith(SESSION);
  generation = undefined;
  expect(binding.profiles).toEqual(ELECTRON_PROVIDER_SESSION_PROFILES);
  await Promise.all([binding.dispose(), binding.dispose()]);
  expect(piRuntime.dispose).toHaveBeenCalledTimes(1);
  expect(external).not.toHaveBeenCalled();
  await h.scope.dispose();
});
