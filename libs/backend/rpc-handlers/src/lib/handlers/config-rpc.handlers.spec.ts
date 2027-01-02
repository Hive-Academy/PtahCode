/**
 * ConfigRpcHandlers — unit specs.
 *
 * Surface under test: seven RPC methods covering model switching, model-list
 * aggregation, autopilot toggle, and reasoning-effort persistence. These specs
 * lock in the behaviour the webview Settings panel depends on.
 *
 * Behavioural contracts locked in here:
 *
 *   - Registration: `register()` wires all seven methods into the mock
 *     RpcHandler AND seeds the SdkPermissionHandler's level from the saved
 *     autopilot config (ask / auto-edit / yolo / plan). When autopilot is
 *     disabled at startup, the seeded level MUST collapse to 'ask' regardless
 *     of what was previously saved.
 *
 *   - `config:model-switch`: Applies the live change before persisting the
 *     selection. Application failures reject without saving.
 *
 *   - `config:model-get`: a pure read. The stored value is returned
 *     verbatim and nothing is written (a read used to re-save at the
 *     global scope and wipe the workspace override).
 *
 *   - `config:autopilot-toggle`: Sends frontend levels through runtime
 *     controls before saving. The SDK owns legacy permission aliases;
 *     yolo keeps callbacks active using SDK default mode.
 *
 *   - `config:models-list`: Merges SDK-supported models (tier shortcuts)
 *     with the /v1/models API response, dedupes by id, projects tier
 *     overrides (OpenRouter etc. → `providerModelId` populated), and
 *     guarantees EXACTLY one `isSelected: true` entry even when resolve()
 *     would otherwise mark both a tier name and its full ID.
 *
 *   - `config:effort-get` / `config:effort-set`: Round-trip a reasoning
 *     effort string through ConfigManager. Empty values are stored as ''
 *     and surfaced back as `undefined`.
 *
 * Mocking posture: direct constructor injection, narrow `jest.Mocked<Pick<T,...>>`
 * surfaces, no `as any` casts, no tsyringe container.
 *
 * Source-under-test:
 *   `libs/backend/rpc-handlers/src/lib/handlers/config-rpc.handlers.ts`
 */

import 'reflect-metadata';
import { RpcUserError } from '@ptah-extension/vscode-core';
import { SessionUnavailableError } from '@ptah-extension/agent-sdk';

import type {
  ConfigManager,
  Logger,
  SentryService,
} from '@ptah-extension/vscode-core';
import {
  createMockConfigManager,
  createMockRpcHandler,
  createMockSentryService,
  type MockConfigManager,
  type MockRpcHandler,
  type MockSentryService,
} from '@ptah-extension/vscode-core/testing';
import type {
  SdkAgentAdapter,
  SdkPermissionHandler,
  SessionLifecycleManager,
} from '@ptah-extension/agent-sdk';
import type {
  ModelResolver,
  ProviderModelsService,
} from '@ptah-extension/auth-providers';
import {
  CODEX_PROXY_TOKEN_PLACEHOLDER,
  MESSAGE_TYPES,
  type AuthEnv,
  type PermissionLevel,
} from '@ptah-extension/shared';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import type { IDisposable } from '@ptah-extension/platform-core';
import {
  ModelSettings as RealModelSettings,
  WorkspaceScopeResolver,
  type IActiveWorkspaceSource,
  type ISettingsStore,
  type ModelSettings,
  type ReasoningSettings,
} from '@ptah-extension/settings-core';

import {
  createMockModelSettings,
  createMockReasoningSettings,
  type MockModelSettings,
  type MockReasoningSettings,
} from '../../test-utils/mock-settings';
import {
  BOT_SESSION_OWNED_MESSAGE,
  BotSessionOwnershipGuard,
} from '../bots/bot-session-ownership.guard';
import { runWithRpcSource } from '../remote-access';
import { ConfigRpcHandlers } from './config-rpc.handlers';
import type { ActiveAuthEnvView } from '@ptah-extension/auth-providers-tokens';
import type { SessionRuntimeControls } from '@ptah-extension/shared';

// ---------------------------------------------------------------------------
// Narrow mock surfaces — only what the handler touches
// ---------------------------------------------------------------------------

type MockSdkAdapter = jest.Mocked<
  Pick<
    SdkAgentAdapter,
    | 'setSessionModel'
    | 'setSessionEffort'
    | 'setSessionPermissionLevel'
    | 'recordUserPermissionLevel'
    | 'readUserPermissionLevel'
    | 'restoreUserPermissionLevel'
    | 'getActiveSessionIds'
    | 'getSupportedModels'
    | 'getApiModels'
  >
>;

function createMockSdkAdapter(): MockSdkAdapter {
  return {
    setSessionModel: jest.fn().mockResolvedValue(undefined),
    setSessionEffort: jest.fn().mockResolvedValue(undefined),
    setSessionPermissionLevel: jest.fn().mockResolvedValue(undefined),
    recordUserPermissionLevel: jest.fn().mockResolvedValue(undefined),
    readUserPermissionLevel: jest.fn().mockResolvedValue(undefined),
    restoreUserPermissionLevel: jest.fn().mockResolvedValue(undefined),
    getActiveSessionIds: jest.fn().mockReturnValue([]),
    getSupportedModels: jest.fn().mockResolvedValue([]),
    getApiModels: jest.fn().mockResolvedValue([]),
  };
}

type MockProviderModels = jest.Mocked<
  Pick<
    ProviderModelsService,
    | 'getModelTiers'
    | 'resolveActiveProviderId'
    | 'getCachedModelIds'
    | 'fetchModels'
  >
>;

function createMockProviderModels(): MockProviderModels {
  return {
    getModelTiers: jest
      .fn()
      .mockReturnValue({ default: null, fast: null, reasoning: null }),
    resolveActiveProviderId: jest.fn().mockReturnValue('anthropic'),
    getCachedModelIds: jest.fn().mockReturnValue(null),
    fetchModels: jest.fn().mockResolvedValue({
      models: [],
      totalCount: 0,
      source: 'live',
    }),
  };
}

type MockPermissionHandler = jest.Mocked<
  Pick<SdkPermissionHandler, 'setPermissionLevel'>
>;

function createMockPermissionHandler(): MockPermissionHandler {
  return { setPermissionLevel: jest.fn() };
}

type MockModelResolver = jest.Mocked<
  Pick<ModelResolver, 'resolve' | 'detectTier' | 'isSubscriptionCovered'>
>;

function createMockModelResolver(): MockModelResolver {
  return {
    // Default: identity resolve (handler tests override as needed)
    resolve: jest.fn((model: string) => model),
    detectTier: jest.fn((_model: string) => undefined),
    // Default: a usage-billed provider, so price lines read as dollar rates
    isSubscriptionCovered: jest.fn(() => false),
  };
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

interface MockPricingProvider {
  getPricing: jest.Mock;
  ensureHydrated: jest.Mock;
}

interface MockLifecycle {
  /** Live session records by id; `find` returns undefined for any other id. */
  levels: Map<string, string>;
  find: jest.Mock;
}

interface Harness {
  handlers: ConfigRpcHandlers;
  pricingProvider: MockPricingProvider;
  lifecycle: MockLifecycle;
  logger: MockLogger;
  rpcHandler: MockRpcHandler;
  configManager: MockConfigManager;
  sdkAdapter: MockSdkAdapter;
  nativePermissions: {
    getPermissionLevel: jest.Mock<PermissionLevel | undefined, [string]>;
  };
  providerModels: MockProviderModels;
  permissionHandler: MockPermissionHandler;
  modelResolver: MockModelResolver;
  sentry: MockSentryService;
  modelSettings: MockModelSettings;
  reasoningSettings: MockReasoningSettings;
  /** The object the handler copies for either scope. */
  authEnv: AuthEnv;
  /** Publish a new active entry (`null` = none), as a provider switch does. */
  setActiveAuthEnv: (env: AuthEnv | null) => void;
}

function makeHarness(
  opts: {
    configSeed?: Record<string, unknown>;
    modelSelected?: string;
    reasoningEffort?: string;
    /** A real settings repository instead of the mock (storage-level specs). */
    modelSettings?: ModelSettings;
    /** Path-scoped reads. Omitted means a workspace path cannot be answered. */
    scopeResolver?: WorkspaceScopeResolver | null;
    /**
     * Shared auth env the handler copies for either scope. Omitted starts
     * from an empty object, which is the native Claude CLI shape.
     */
    authEnv?: AuthEnv;
    runtimeControls?: SessionRuntimeControls | null;
    botOwnershipGuard?: Pick<
      BotSessionOwnershipGuard,
      'assertNotBotOwned'
    > | null;
    chatSession?: {
      applyExplicitRestartLevel: (
        sessionId: string,
        level: PermissionLevel,
      ) => void;
      capStartLevel: (sessionId: string, level: PermissionLevel) => () => void;
    } | null;
    webviewManager?: { broadcastMessage: jest.Mock };
  } = {},
): Harness {
  const logger = createMockLogger();
  const rpcHandler = createMockRpcHandler();
  const configManager = createMockConfigManager({ values: opts.configSeed });
  const sdkAdapter = createMockSdkAdapter();
  const nativePermissions = {
    getPermissionLevel: jest.fn<PermissionLevel | undefined, [string]>(),
  };
  const providerModels = createMockProviderModels();
  const permissionHandler = createMockPermissionHandler();
  const modelResolver = createMockModelResolver();
  const sentry = createMockSentryService();
  const modelSettings = createMockModelSettings();
  const reasoningSettings = createMockReasoningSettings();

  if (opts.modelSelected !== undefined) {
    modelSettings.selectedModel.get.mockReturnValue(opts.modelSelected);
  }
  if (opts.reasoningEffort !== undefined) {
    reasoningSettings.effort.get.mockReturnValue(opts.reasoningEffort);
  }

  const pricingProvider = {
    getPricing: jest.fn().mockResolvedValue(null),
    ensureHydrated: jest.fn().mockResolvedValue(true),
  };

  const levels = new Map<string, string>();
  const lifecycle: MockLifecycle = {
    levels,
    find: jest.fn((id: string) =>
      levels.has(id) ? { permissionLevel: levels.get(id) } : undefined,
    ),
  };

  const authEnv = opts.authEnv ?? {};
  let activeAuthEnv: AuthEnv | null = authEnv;
  const activeAuthView: ActiveAuthEnvView = {
    get: () => activeAuthEnv,
    active: () => activeAuthEnv,
    revision: () => 0,
  };
  const handlers = new ConfigRpcHandlers(
    logger as unknown as Logger,
    rpcHandler as unknown as import('@ptah-extension/vscode-core').RpcHandler,
    configManager as unknown as ConfigManager,
    sdkAdapter as unknown as SdkAgentAdapter,
    providerModels as unknown as ProviderModelsService,
    permissionHandler as unknown as SdkPermissionHandler,
    modelResolver as unknown as ModelResolver,
    sentry as unknown as SentryService,
    opts.modelSettings ?? (modelSettings as unknown as ModelSettings),
    reasoningSettings as unknown as ReasoningSettings,
    pricingProvider,
    lifecycle as unknown as SessionLifecycleManager,
    opts.runtimeControls ?? null,
    opts.scopeResolver ?? null,
    activeAuthView,
    nativePermissions,
    undefined,
    undefined,
    opts.botOwnershipGuard ?? null,
    opts.chatSession ?? null,
    opts.webviewManager,
  );

  return {
    handlers,
    pricingProvider,
    lifecycle,
    logger,
    rpcHandler,
    configManager,
    sdkAdapter,
    nativePermissions,
    providerModels,
    permissionHandler,
    modelResolver,
    sentry,
    modelSettings,
    reasoningSettings,
    authEnv,
    setActiveAuthEnv: (env: AuthEnv | null) => {
      activeAuthEnv = env;
    },
  };
}

async function call<TResult>(
  h: Harness,
  method: string,
  params: unknown = {},
): Promise<TResult> {
  const response = await h.rpcHandler.handleMessage({
    method,
    params: params as Record<string, unknown>,
    correlationId: `corr-${method}`,
  });
  if (!response.success) {
    throw new Error(`RPC ${method} failed: ${response.error}`);
  }
  return response.data as TResult;
}

function memorySettingsStore(): ISettingsStore {
  const data = new Map<string, unknown>();
  const noop = (): IDisposable => ({ dispose: () => undefined });
  return {
    readGlobal<T>(key: string): T | undefined {
      const value = data.get(key);
      return value === undefined ? undefined : (value as T);
    },
    writeGlobal<T>(key: string, value: T): Promise<void> {
      if (value === undefined) {
        data.delete(key);
      } else {
        data.set(key, value);
      }
      return Promise.resolve();
    },
    readSecret: () => Promise.resolve(undefined),
    writeSecret: () => Promise.resolve(),
    deleteSecret: () => Promise.resolve(),
    watchGlobal: () => noop(),
    watchSecret: () => noop(),
    flushSync: () => undefined,
  };
}

function idleWorkspaceSource(): IActiveWorkspaceSource {
  return {
    getActivePath: () => undefined,
    onDidChange: () => ({ dispose: () => undefined }),
  };
}

/** Seed explicit-path settings. The active folder stays unset on purpose. */
async function scopedResolver(
  workspacePath: string,
  entries: Readonly<Record<string, string>>,
): Promise<WorkspaceScopeResolver> {
  const resolver = new WorkspaceScopeResolver(
    memorySettingsStore(),
    idleWorkspaceSource(),
  );
  for (const [key, value] of Object.entries(entries)) {
    await resolver.writeForPath(key, workspacePath, value);
  }
  return resolver;
}

const CODEX_BASE_LIST = [
  { value: 'default', displayName: 'Default', description: '' },
  { value: 'gpt-6.1-sol', displayName: 'GPT 6.1 Sol', description: '' },
  { value: 'gpt-5.6-terra', displayName: 'GPT 5.6 Terra', description: '' },
  { value: 'gpt-5.6-luna', displayName: 'GPT 5.6 Luna', description: '' },
];

/**
 * Map a tier word the way `ModelResolver.resolve` does when the env carries
 * the tier. An env with no tier var leaves the word unchanged, so a spec
 * fails closed when the handler passes an empty or synthetic env.
 */
function resolveTierFromEnv(model: string, env?: AuthEnv): string {
  const lower = model.toLowerCase();
  if (lower === 'default' || lower === 'opus' || lower.includes('opus')) {
    return env?.ANTHROPIC_DEFAULT_OPUS_MODEL ?? model;
  }
  if (lower === 'sonnet' || lower.includes('sonnet')) {
    return env?.ANTHROPIC_DEFAULT_SONNET_MODEL ?? model;
  }
  if (lower === 'haiku' || lower.includes('haiku')) {
    return env?.ANTHROPIC_DEFAULT_HAIKU_MODEL ?? model;
  }
  return model;
}

/** Claude id override: a tier var replaces the saved id, as `ModelResolver` does. */
function resolveClaudeIdFromEnv(model: string, env?: AuthEnv): string {
  if (!model.startsWith('claude-')) return model;
  const lower = model.toLowerCase();
  const override = lower.includes('opus')
    ? env?.ANTHROPIC_DEFAULT_OPUS_MODEL
    : lower.includes('sonnet')
      ? env?.ANTHROPIC_DEFAULT_SONNET_MODEL
      : lower.includes('haiku')
        ? env?.ANTHROPIC_DEFAULT_HAIKU_MODEL
        : undefined;
  if (override && override !== model) return override;
  return model;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ConfigRpcHandlers', () => {
  describe('register()', () => {
    it('seeds permission handler from saved autopilot config when enabled', () => {
      const h = makeHarness({
        configSeed: {
          'autopilot.enabled': true,
          'autopilot.permissionLevel': 'auto-edit',
        },
      });
      h.handlers.register();

      expect(h.permissionHandler.setPermissionLevel).toHaveBeenCalledWith(
        'auto-edit',
      );
    });

    it('collapses saved level to "ask" when autopilot is disabled on startup', () => {
      const h = makeHarness({
        configSeed: {
          'autopilot.enabled': false,
          // Even if a dangerous level was saved, disabled → 'ask' wins.
          'autopilot.permissionLevel': 'yolo',
        },
      });
      h.handlers.register();

      expect(h.permissionHandler.setPermissionLevel).toHaveBeenCalledWith(
        'ask',
      );
    });
  });

  // -------------------------------------------------------------------------
  // config:model-switch
  // -------------------------------------------------------------------------

  describe('config:model-switch', () => {
    it('persists the selected model via ModelSettings', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ model: string }>(h, 'config:model-switch', {
        model: 'claude-opus-4-7',
      });

      expect(result.model).toBe('claude-opus-4-7');
      expect(h.modelSettings.selectedModel.set).toHaveBeenCalledWith(
        'claude-opus-4-7',
        'app',
      );
    });

    it('syncs to an active SDK session when sessionId is provided', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'config:model-switch', {
        model: 'claude-sonnet-4-6',
        sessionId: 'sess-123',
      });

      expect(h.sdkAdapter.setSessionModel).toHaveBeenCalledWith(
        'sess-123',
        'claude-sonnet-4-6',
      );
    });

    it('rejects live apply failures before persisting', async () => {
      const h = makeHarness();
      h.sdkAdapter.setSessionModel.mockRejectedValue(new Error('sync failed'));
      h.handlers.register();

      await expect(
        call(h, 'config:model-switch', {
          model: 'claude-haiku-4-5',
          sessionId: 'sess-xyz',
        }),
      ).rejects.toThrow('sync failed');
      expect(h.modelSettings.selectedModel.set).not.toHaveBeenCalled();
    });

    it('threads applyTo:workspace into the workspace-scoped model write', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'config:model-switch', {
        model: 'claude-opus-4-7',
        applyTo: 'workspace',
      });

      expect(h.modelSettings.selectedModel.set).toHaveBeenCalledWith(
        'claude-opus-4-7',
        'workspace',
      );
    });

    it('returns a failed result when the workspace save is rejected (no open workspace)', async () => {
      const h = makeHarness();
      h.modelSettings.selectedModel.set.mockRejectedValue(
        new Error(
          "Cannot save 'provider.claudeCli.selectedModel' for this workspace: no workspace is open.",
        ),
      );
      h.handlers.register();

      const response = await h.rpcHandler.handleMessage({
        method: 'config:model-switch',
        params: { model: 'claude-opus-4-7', applyTo: 'workspace' },
        correlationId: 'corr',
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/no workspace is open/);
      expect(h.sdkAdapter.setSessionModel).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // config:model-get (migration paths)
  // -------------------------------------------------------------------------

  describe('config:model-get', () => {
    it('returns "default" tier when nothing is stored', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ model: string }>(h, 'config:model-get');

      expect(result.model).toBe('default');
    });

    it('preserves "default" as-is (valid SDK tier meaning "let SDK choose")', async () => {
      const h = makeHarness({ modelSelected: 'default' });
      h.handlers.register();

      const result = await call<{ model: string }>(h, 'config:model-get');

      expect(result.model).toBe('default');
      expect(h.modelResolver.resolve).not.toHaveBeenCalled();
    });

    it('returns a tier alias verbatim and never writes', async () => {
      const h = makeHarness({ modelSelected: 'opus' });
      h.modelResolver.resolve.mockReturnValue('claude-opus-4-7');
      h.handlers.register();

      const result = await call<{ model: string }>(h, 'config:model-get');

      expect(result.model).toBe('opus');
      expect(h.modelSettings.selectedModel.set).not.toHaveBeenCalled();
    });

    it('returns a third-party model id verbatim and never writes', async () => {
      const h = makeHarness({ modelSelected: 'gpt-6-luna' });
      h.handlers.register();

      const result = await call<{ model: string }>(h, 'config:model-get');

      expect(result.model).toBe('gpt-6-luna');
      expect(h.modelSettings.selectedModel.set).not.toHaveBeenCalled();
    });

    it('a read leaves storage unchanged and keeps the workspace override', async () => {
      const data = new Map<string, unknown>([
        ['authMethod', 'thirdParty'],
        ['anthropicProviderId', 'openai-codex'],
        ['provider.thirdParty.openai-codex.selectedModel', 'gpt-6.1-sol'],
      ]);
      const writeGlobal = jest.fn(async (key: string, value: unknown) => {
        if (value === undefined) data.delete(key);
        else data.set(key, value);
      });
      const store = {
        readGlobal: <T>(key: string): T | undefined => data.get(key) as T,
        writeGlobal,
        readSecret: async () => undefined,
        writeSecret: async () => undefined,
        deleteSecret: async () => undefined,
        watchGlobal: () => ({ dispose: () => undefined }),
        watchSecret: () => ({ dispose: () => undefined }),
        flushSync: () => undefined,
      } as ISettingsStore;
      const resolver = new WorkspaceScopeResolver(store, {
        getActivePath: () => '/ws/codex',
        onDidChange: () => ({ dispose: () => undefined }),
      });
      const settings = new RealModelSettings(store, resolver);
      await settings.selectedModel.set('gpt-6-luna', 'workspace');
      const before = JSON.stringify([...data.entries()]);
      writeGlobal.mockClear();

      const h = makeHarness({ modelSettings: settings });
      h.handlers.register();
      const result = await call<{ model: string }>(h, 'config:model-get');

      expect(result.model).toBe('gpt-6-luna');
      expect(writeGlobal).not.toHaveBeenCalled();
      expect(JSON.stringify([...data.entries()])).toBe(before);
      expect(
        resolver.hasOverride(
          'provider.thirdParty.openai-codex.selectedModel',
          true,
        ),
      ).toBe(true);
      expect(data.get('provider.thirdParty.openai-codex.selectedModel')).toBe(
        'gpt-6.1-sol',
      );
    });

    it('preserves a Claude ID unchanged (SDK owns tier resolution)', async () => {
      const h = makeHarness({ modelSelected: 'claude-opus-4-7-20251101' });
      h.handlers.register();

      const result = await call<{ model: string }>(h, 'config:model-get');

      expect(result.model).toBe('claude-opus-4-7-20251101');
      expect(h.modelSettings.selectedModel.set).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // config:autopilot-toggle
  // -------------------------------------------------------------------------

  describe('config:autopilot-toggle push to every client', () => {
    function pushingHarness(): {
      h: Harness;
      broadcastMessage: jest.Mock;
    } {
      const broadcastMessage = jest.fn().mockResolvedValue(undefined);
      const h = makeHarness({ webviewManager: { broadcastMessage } });
      h.handlers.register();
      return { h, broadcastMessage };
    }

    it('pushes the change with the re-gated session after a toggle', async () => {
      const { h, broadcastMessage } = pushingHarness();
      await call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
        sessionId: 'sess-1',
      });
      expect(broadcastMessage).toHaveBeenCalledTimes(1);
      expect(broadcastMessage).toHaveBeenCalledWith(
        MESSAGE_TYPES.AUTOPILOT_CHANGED,
        { sessionId: 'sess-1' },
      );
    });

    it('pushes with no session when the toggle re-gates none', async () => {
      const { h, broadcastMessage } = pushingHarness();
      await call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'auto-edit',
        sessionId: null,
      });
      expect(broadcastMessage).toHaveBeenCalledWith(
        MESSAGE_TYPES.AUTOPILOT_CHANGED,
        {},
      );
    });

    it('pushes nothing after a refused toggle', async () => {
      const { h, broadcastMessage } = pushingHarness();
      const response = await h.rpcHandler.handleMessage({
        method: 'config:autopilot-toggle',
        params: { enabled: true, permissionLevel: 'nuke' },
        correlationId: 'corr',
      });
      expect(response.success).toBe(false);
      expect(broadcastMessage).not.toHaveBeenCalled();
    });

    it('pushes nothing when the level cannot be saved', async () => {
      const { h, broadcastMessage } = pushingHarness();
      h.configManager.set.mockRejectedValue(new Error('disk full'));
      const response = await h.rpcHandler.handleMessage({
        method: 'config:autopilot-toggle',
        params: { enabled: true, permissionLevel: 'yolo' },
        correlationId: 'corr',
      });
      expect(response.success).toBe(false);
      expect(broadcastMessage).not.toHaveBeenCalled();
    });

    it('keeps the toggle successful when the push cannot be delivered', async () => {
      const { h, broadcastMessage } = pushingHarness();
      broadcastMessage.mockRejectedValue(new Error('no window'));
      const result = await call<{ enabled: boolean }>(
        h,
        'config:autopilot-toggle',
        { enabled: true, permissionLevel: 'yolo' },
      );
      expect(result.enabled).toBe(true);
    });
  });

  describe('config:autopilot-toggle', () => {
    it('rejects an invalid permission level', async () => {
      const h = makeHarness();
      h.handlers.register();

      const response = await h.rpcHandler.handleMessage({
        method: 'config:autopilot-toggle',
        params: { enabled: true, permissionLevel: 'nuke' },
        correlationId: 'corr',
      });

      expect(response.success).toBe(false);
      expect(h.sentry.captureException).toHaveBeenCalled();
    });

    it('allows YOLO for everyone and mirrors level to permission handler', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{
        enabled: boolean;
        permissionLevel: string;
      }>(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
      });

      expect(result.enabled).toBe(true);
      expect(result.permissionLevel).toBe('yolo');
      expect(h.permissionHandler.setPermissionLevel).toHaveBeenCalledWith(
        'yolo',
      );
    });

    it('persists enabled + level to ConfigManager', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'auto-edit',
      });

      expect(h.configManager.set).toHaveBeenCalledWith(
        'autopilot.enabled',
        true,
      );
      expect(h.configManager.set).toHaveBeenCalledWith(
        'autopilot.permissionLevel',
        'auto-edit',
      );
    });

    it('maps auto-edit → acceptEdits for the active SDK session', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'auto-edit',
        sessionId: 'sess-1',
      });

      expect(h.sdkAdapter.setSessionPermissionLevel).toHaveBeenCalledWith(
        'sess-1',
        'auto-edit',
      );
    });

    it('falls back to the most-recently-active session when no sessionId is supplied', async () => {
      const h = makeHarness();
      h.sdkAdapter.getActiveSessionIds.mockReturnValue([
        'active-sess',
      ] as unknown as ReturnType<SdkAgentAdapter['getActiveSessionIds']>);
      h.handlers.register();

      // Legacy CLI/TUI callers omit sessionId — the toggle must still reach the
      // running session so per-session gating takes effect.
      await call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
      });

      expect(h.sdkAdapter.setSessionPermissionLevel).toHaveBeenCalledWith(
        'active-sess',
        'yolo',
        'live-only',
      );
    });

    // TASK_2026_295 — `sessionId ?? getActiveSessionIds()[0]` KEEPS '' (?? only
    // falls through on null/undefined), and the truthiness check below it then
    // discarded that ''. Net effect: the toggle reached no session at all and
    // the active-session fallback never fired.
    it('treats an empty sessionId as absent and falls back to the active session', async () => {
      const h = makeHarness();
      h.sdkAdapter.getActiveSessionIds.mockReturnValue([
        'active-sess',
      ] as unknown as ReturnType<SdkAgentAdapter['getActiveSessionIds']>);
      h.handlers.register();

      await call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
        sessionId: '',
      });

      expect(h.sdkAdapter.setSessionPermissionLevel).toHaveBeenCalledWith(
        'active-sess',
        'yolo',
        'live-only',
      );
    });

    // TASK_2026_660 — the webview popover sends `null` for a tab that has no
    // SDK session yet. Falling back to the most recently active session there
    // re-gated an unrelated session (e.g. set a parent to bypassPermissions).
    it('changes no live session when the sessionId is explicitly null', async () => {
      const h = makeHarness();
      h.sdkAdapter.getActiveSessionIds.mockReturnValue([
        'sess-a',
        'sess-b',
      ] as unknown as ReturnType<SdkAgentAdapter['getActiveSessionIds']>);
      h.handlers.register();

      const result = await call<{ enabled: boolean; permissionLevel: string }>(
        h,
        'config:autopilot-toggle',
        { enabled: true, permissionLevel: 'yolo', sessionId: null },
      );

      expect(h.sdkAdapter.setSessionPermissionLevel).not.toHaveBeenCalled();
      // The default for new sessions is still saved.
      expect(result).toEqual({ enabled: true, permissionLevel: 'yolo' });
      expect(h.configManager.set).toHaveBeenCalledWith(
        'autopilot.enabled',
        true,
      );
      expect(h.configManager.set).toHaveBeenCalledWith(
        'autopilot.permissionLevel',
        'yolo',
      );
      expect(h.permissionHandler.setPermissionLevel).toHaveBeenCalledWith(
        'yolo',
      );
    });

    it('changes only the named session when two sessions are live', async () => {
      const h = makeHarness();
      h.sdkAdapter.getActiveSessionIds.mockReturnValue([
        'sess-a',
        'sess-b',
      ] as unknown as ReturnType<SdkAgentAdapter['getActiveSessionIds']>);
      h.handlers.register();

      await call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
        sessionId: 'sess-b',
      });

      expect(h.sdkAdapter.setSessionPermissionLevel).toHaveBeenCalledTimes(1);
      expect(h.sdkAdapter.setSessionPermissionLevel).toHaveBeenCalledWith(
        'sess-b',
        'yolo',
      );
    });

    it('skips session sync when no sessionId and no active session', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
      });

      expect(h.sdkAdapter.setSessionPermissionLevel).not.toHaveBeenCalled();
    });

    it('maps plan → plan for the active SDK session', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'plan',
        sessionId: 'sess-1',
      });

      expect(h.sdkAdapter.setSessionPermissionLevel).toHaveBeenCalledWith(
        'sess-1',
        'plan',
      );
    });

    it('delegates ask when autopilot is disabled', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'config:autopilot-toggle', {
        enabled: false,
        permissionLevel: 'auto-edit',
        sessionId: 'sess-2',
      });

      expect(h.sdkAdapter.setSessionPermissionLevel).toHaveBeenCalledWith(
        'sess-2',
        'ask',
      );
      // Permission handler collapses to 'ask' when disabled.
      expect(h.permissionHandler.setPermissionLevel).toHaveBeenCalledWith(
        'ask',
      );
    });

    it('swallows session-sync failures so the config write still succeeds for missing sessions', async () => {
      const h = makeHarness();
      h.sdkAdapter.setSessionPermissionLevel.mockRejectedValue(
        new SessionUnavailableError('session not found'),
      );
      h.handlers.register();
      await expect(
        call(h, 'config:autopilot-toggle', {
          enabled: true,
          permissionLevel: 'auto-edit',
          sessionId: 'sess-bad',
        }),
      ).resolves.toEqual({ enabled: true, permissionLevel: 'auto-edit' });
      expect(h.configManager.set).toHaveBeenCalledWith(
        'autopilot.enabled',
        true,
      );
      expect(h.configManager.set).toHaveBeenCalledTimes(2);
    });

    it('forwards explicit chat level to chatSession.applyExplicitRestartLevel when session has no live record (ask -> yolo and yolo -> ask)', async () => {
      const applyExplicitRestartLevel = jest.fn();
      const h = makeHarness({
        configSeed: {
          'autopilot.enabled': false,
          'autopilot.permissionLevel': 'ask',
        },
        chatSession: {
          applyExplicitRestartLevel,
          capStartLevel: () => () => undefined,
        },
      });
      h.sdkAdapter.setSessionPermissionLevel.mockRejectedValue(
        new SessionUnavailableError('session not found'),
      );
      h.handlers.register();

      await call(h, 'config:autopilot-toggle', {
        enabled: false,
        permissionLevel: 'ask',
        sessionId: 'sess-pending',
      });
      expect(applyExplicitRestartLevel).toHaveBeenCalledWith(
        'sess-pending',
        'ask',
      );

      await call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
        sessionId: 'sess-pending',
      });
      expect(applyExplicitRestartLevel).toHaveBeenCalledWith(
        'sess-pending',
        'yolo',
      );
    });

    it('applies the change to a replacement query that started while it was saved', async () => {
      const h = makeHarness({
        chatSession: {
          applyExplicitRestartLevel: jest.fn(),
          capStartLevel: () => () => undefined,
        },
      });
      h.sdkAdapter.setSessionPermissionLevel.mockRejectedValueOnce(
        new SessionUnavailableError('session not found'),
      );
      h.configManager.set.mockImplementation(async () => {
        h.lifecycle.find.mockReturnValue({
          query: {},
          permissionLevel: 'yolo',
        });
      });
      h.handlers.register();

      await call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'plan',
        sessionId: 'sess-restarting',
      });
      expect(h.sdkAdapter.setSessionPermissionLevel).toHaveBeenCalledTimes(2);
      expect(h.sdkAdapter.setSessionPermissionLevel).toHaveBeenLastCalledWith(
        'sess-restarting',
        'plan',
      );
    });

    it.each([false, true])(
      'caps the start of the chat before the save and releases the cap after it (save fails: %s)',
      async (fails) => {
        const order: string[] = [];
        const h = makeHarness({
          chatSession: {
            applyExplicitRestartLevel: () => void order.push('forward'),
            capStartLevel: (id, level) => {
              order.push(`cap ${id} ${level}`);
              return () => void order.push('release');
            },
          },
        });
        h.sdkAdapter.setSessionPermissionLevel.mockRejectedValue(
          new SessionUnavailableError('session not found'),
        );
        h.configManager.set.mockImplementation(async () => {
          order.push('save');
          if (fails) throw new Error('disk full');
        });
        h.handlers.register();
        const toggled = call(h, 'config:autopilot-toggle', {
          enabled: true,
          permissionLevel: 'plan',
          sessionId: 'sess-restarting',
        });
        if (fails) await expect(toggled).rejects.toThrow('disk full');
        else await toggled;
        expect(order.slice(0, 2)).toEqual(['cap sess-restarting plan', 'save']);
        expect(order.at(-1)).toBe('release');
        expect(order.includes('forward')).toBe(!fails);
      },
    );

    it('brings a change that reached only the replaced query to its replacement', async () => {
      const applyExplicitRestartLevel = jest.fn();
      const h = makeHarness({
        chatSession: {
          applyExplicitRestartLevel,
          capStartLevel: () => () => undefined,
        },
      });
      const oldQuery = {};
      h.lifecycle.find.mockReturnValue({
        query: oldQuery,
        permissionLevel: 'ask',
      });
      h.configManager.set.mockImplementation(async () => {
        h.lifecycle.find.mockReturnValue({ query: {}, permissionLevel: 'ask' });
      });
      h.handlers.register();
      await call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
        sessionId: 'sess-replaced',
      });
      expect(applyExplicitRestartLevel).toHaveBeenCalledWith(
        'sess-replaced',
        'yolo',
      );
      expect(h.sdkAdapter.setSessionPermissionLevel).toHaveBeenCalledTimes(2);
    });

    it('succeeds with the saved level when the restarted query refuses the late change', async () => {
      const h = makeHarness();
      h.sdkAdapter.setSessionPermissionLevel
        .mockRejectedValueOnce(new SessionUnavailableError('not found'))
        .mockRejectedValueOnce(new Error('mode refused'));
      h.configManager.set.mockImplementation(async () => {
        h.lifecycle.find.mockReturnValue({ query: {}, permissionLevel: 'ask' });
      });
      h.handlers.register();
      await expect(
        call(h, 'config:autopilot-toggle', {
          enabled: true,
          permissionLevel: 'yolo',
          sessionId: 'sess-late',
        }),
      ).resolves.toEqual({ enabled: true, permissionLevel: 'yolo' });
      expect(h.permissionHandler.setPermissionLevel).toHaveBeenCalledWith(
        'yolo',
      );
      expect(h.logger.error).toHaveBeenCalled();
    });

    it('forwards explicit chat level through runtimeControls when revision is 0 (no live record), and skips when live or unnamed', async () => {
      const applyExplicitRestartLevel = jest.fn();
      const runtimeControls: SessionRuntimeControls = {
        setModel: jest.fn(),
        setEffort: jest.fn(),
        setPermission: jest
          .fn()
          .mockResolvedValueOnce({ timing: 'nextTurn', revision: 0 })
          .mockResolvedValueOnce({ timing: 'effectiveNow', revision: 1 })
          .mockResolvedValueOnce({ timing: 'nextTurn', revision: 0 }),
        interrupt: jest.fn(),
        compact: jest.fn(),
      };
      const h = makeHarness({
        runtimeControls,
        chatSession: {
          applyExplicitRestartLevel,
          capStartLevel: () => () => undefined,
        },
      });
      h.sdkAdapter.getActiveSessionIds.mockReturnValue([
        'active-sess',
      ] as unknown as ReturnType<SdkAgentAdapter['getActiveSessionIds']>);
      h.handlers.register();

      // No live record (revision 0) with explicit sessionId -> updates restart level.
      await call(h, 'config:autopilot-toggle', {
        enabled: false,
        permissionLevel: 'ask',
        sessionId: 'tab-or-sess',
      });
      expect(applyExplicitRestartLevel).toHaveBeenCalledTimes(1);
      expect(applyExplicitRestartLevel).toHaveBeenCalledWith(
        'tab-or-sess',
        'ask',
      );

      // Live record (revision > 0) -> does not touch restart level.
      await call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
        sessionId: 'live-sess',
      });
      expect(applyExplicitRestartLevel).toHaveBeenCalledTimes(1);

      // Omitted sessionId (live-only) -> does not touch restart level.
      await call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
      });
      expect(applyExplicitRestartLevel).toHaveBeenCalledTimes(1);

      // Ending live record (teardown in progress) -> forwards to restart level.
      h.lifecycle.find.mockImplementation((id: string) =>
        id === 'ending-sess'
          ? { permissionLevel: 'yolo', ending: true }
          : undefined,
      );
      const endingControls = runtimeControls.setPermission as jest.Mock;
      endingControls.mockResolvedValueOnce({
        timing: 'effectiveNow',
        revision: 2,
      });
      await call(h, 'config:autopilot-toggle', {
        enabled: false,
        permissionLevel: 'ask',
        sessionId: 'ending-sess',
      });
      expect(applyExplicitRestartLevel).toHaveBeenCalledTimes(2);
      expect(applyExplicitRestartLevel).toHaveBeenLastCalledWith(
        'ending-sess',
        'ask',
      );
    });
  });

  // -------------------------------------------------------------------------
  // config:autopilot-get
  // -------------------------------------------------------------------------

  describe('config:autopilot-get', () => {
    it('returns the saved state with defaults when unset', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{
        enabled: boolean;
        permissionLevel: string;
      }>(h, 'config:autopilot-get');

      expect(result.enabled).toBe(false);
      expect(result.permissionLevel).toBe('ask');
    });

    it('returns the persisted values when seeded', async () => {
      const h = makeHarness({
        configSeed: {
          'autopilot.enabled': true,
          'autopilot.permissionLevel': 'plan',
        },
      });
      h.handlers.register();

      const result = await call<{
        enabled: boolean;
        permissionLevel: string;
      }>(h, 'config:autopilot-get');

      expect(result.enabled).toBe(true);
      expect(result.permissionLevel).toBe('plan');
    });

    // TASK_2026_660 — each tab's popover shows its own session's live level,
    // not the default the last toggle (made in any tab) saved.
    it("reports the requested session's live level next to the saved default", async () => {
      const h = makeHarness({
        configSeed: {
          'autopilot.enabled': true,
          'autopilot.permissionLevel': 'yolo',
        },
      });
      h.lifecycle.levels.set('sess-a', 'yolo');
      h.lifecycle.levels.set('sess-b', 'auto-edit');
      h.handlers.register();

      const result = await call<Record<string, unknown>>(
        h,
        'config:autopilot-get',
        { sessionId: 'sess-b' },
      );

      expect(result).toEqual({
        enabled: true,
        permissionLevel: 'yolo',
        sessionPermissionLevel: 'auto-edit',
      });
    });

    it('falls back to nativePermissions.getPermissionLevel when lifecycle has no record', async () => {
      const h = makeHarness({
        configSeed: {
          'autopilot.enabled': true,
          'autopilot.permissionLevel': 'ask',
        },
      });
      h.nativePermissions.getPermissionLevel.mockReturnValue('yolo');
      h.handlers.register();

      const result = await call<Record<string, unknown>>(
        h,
        'config:autopilot-get',
        { sessionId: 'sess-provider' },
      );

      expect(h.lifecycle.find).toHaveBeenCalledWith('sess-provider');
      expect(h.nativePermissions.getPermissionLevel).toHaveBeenCalledWith(
        'sess-provider',
      );
      expect(result).toEqual({
        enabled: true,
        permissionLevel: 'ask',
        sessionPermissionLevel: 'yolo',
      });
    });

    it('reports null for a session that is not live', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<Record<string, unknown>>(
        h,
        'config:autopilot-get',
        { sessionId: 'sess-gone' },
      );

      expect(h.lifecycle.find).toHaveBeenCalledWith('sess-gone');
      expect(h.nativePermissions.getPermissionLevel).toHaveBeenCalledWith(
        'sess-gone',
      );
      expect(result['sessionPermissionLevel']).toBeNull();
    });

    it('omits the session level and skips lookup when sessionId is null or omitted', async () => {
      const h = makeHarness();
      h.handlers.register();

      const nullResult = await call<Record<string, unknown>>(
        h,
        'config:autopilot-get',
        { sessionId: null },
      );

      expect(nullResult).not.toHaveProperty('sessionPermissionLevel');
      expect(h.lifecycle.find).not.toHaveBeenCalled();
      expect(h.nativePermissions.getPermissionLevel).not.toHaveBeenCalled();

      const omittedResult = await call<Record<string, unknown>>(
        h,
        'config:autopilot-get',
      );

      expect(omittedResult).not.toHaveProperty('sessionPermissionLevel');
      expect(h.lifecycle.find).not.toHaveBeenCalled();
      expect(h.nativePermissions.getPermissionLevel).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // config:models-list
  // -------------------------------------------------------------------------

  describe('config:models-list', () => {
    it('groups direct SDK aliases and leaves API rows ungrouped', async () => {
      const h = makeHarness({ modelSelected: 'default' });
      h.sdkAdapter.getSupportedModels.mockResolvedValue([
        {
          value: 'default',
          resolvedModel: 'claude-fable-5-2',
          displayName: 'Default',
          description: '',
        },
        {
          value: 'fable',
          resolvedModel: 'claude-fable-5-2',
          displayName: 'Fable',
          description: '',
        },
        {
          value: 'claude-fable-5-1',
          resolvedModel: 'claude-fable-5-1',
          displayName: 'Fable 5.1',
          description: '',
        },
      ]);
      h.sdkAdapter.getApiModels.mockResolvedValue([
        { value: 'claude-haiku-4-5', displayName: 'Haiku', description: '' },
      ]);
      h.handlers.register();
      const result = await call<{
        models: Array<{ id: string; group?: string }>;
      }>(h, 'config:models-list');
      expect(result.models.map((model) => model.group)).toEqual([
        'primary',
        'primary',
        'other',
        undefined,
      ]);
      expect(result.models[0]).not.toHaveProperty('isRecommended');
    });

    it('merges SDK models + API models and dedupes by id', async () => {
      const h = makeHarness({ modelSelected: 'claude-opus-4-7' });
      h.sdkAdapter.getSupportedModels.mockResolvedValue([
        {
          value: 'claude-opus-4-7',
          displayName: 'Opus',
          description: 'Most powerful',
        },
        {
          value: 'claude-sonnet-4-6',
          displayName: 'Sonnet',
          description: 'Balanced',
        },
      ] as unknown as Awaited<
        ReturnType<SdkAgentAdapter['getSupportedModels']>
      >);
      h.sdkAdapter.getApiModels.mockResolvedValue([
        // Duplicate — must be dropped
        {
          value: 'claude-opus-4-7',
          displayName: 'Opus (API)',
          description: 'from API',
        },
        // Unique — kept
        {
          value: 'claude-haiku-4-5',
          displayName: 'Haiku',
          description: 'Fast',
        },
      ] as unknown as Awaited<ReturnType<SdkAgentAdapter['getApiModels']>>);
      h.modelResolver.resolve.mockImplementation((m) => m);
      h.modelResolver.detectTier.mockImplementation((m: string) => {
        if (m.includes('opus')) return 'opus';
        if (m.includes('sonnet')) return 'sonnet';
        if (m.includes('haiku')) return 'haiku';
        return undefined;
      });
      h.handlers.register();

      const result = await call<{
        models: Array<{ id: string; isSelected: boolean }>;
        workspacePath: string | null;
      }>(h, 'config:models-list');

      expect(result.workspacePath).toBeNull();
      const ids = result.models.map((m) => m.id);
      // Opus dedup + sonnet + haiku
      expect(ids).toContain('claude-opus-4-7');
      expect(ids).toContain('claude-sonnet-4-6');
      expect(ids).toContain('claude-haiku-4-5');
      expect(ids.filter((id) => id === 'claude-opus-4-7').length).toBe(1);
    });

    it('guarantees exactly one isSelected entry even when resolve matches multiple', async () => {
      const h = makeHarness({ modelSelected: 'claude-opus-4-7' });
      h.sdkAdapter.getSupportedModels.mockResolvedValue([
        {
          value: 'claude-opus-4-7',
          displayName: 'Opus',
          description: '',
        },
        {
          value: 'opus',
          displayName: 'Opus (tier)',
          description: '',
        },
      ] as unknown as Awaited<
        ReturnType<SdkAgentAdapter['getSupportedModels']>
      >);
      h.sdkAdapter.getApiModels.mockResolvedValue([]);
      // The resolve-matched branch would mark both entries selected because
      // both resolve to 'claude-opus-4-7'. The handler's "exact match" pass
      // must reduce this to a single selection.
      h.modelResolver.resolve.mockReturnValue('claude-opus-4-7');
      h.modelResolver.detectTier.mockImplementation((m: string) =>
        m.includes('opus') ? 'opus' : undefined,
      );
      h.handlers.register();

      const result = await call<{
        models: Array<{ id: string; isSelected: boolean }>;
      }>(h, 'config:models-list');

      const selected = result.models.filter((m) => m.isSelected);
      expect(selected).toHaveLength(1);
      // Exact-match wins
      expect(selected[0].id).toBe('claude-opus-4-7');
    });

    it('populates providerModelId from tier overrides for non-Anthropic providers', async () => {
      const h = makeHarness({ modelSelected: 'claude-sonnet-4-6' });
      h.providerModels.resolveActiveProviderId.mockReturnValue('openrouter');
      h.providerModels.getModelTiers.mockReturnValue({
        default: null,
        fast: null,
        reasoning: null,
        // The handler looks up tiers by 'opus' | 'sonnet' | 'haiku' keys.
        opus: 'anthropic/claude-opus-4',
        sonnet: 'anthropic/claude-sonnet-4',
        haiku: 'anthropic/claude-haiku-4',
      } as unknown as ReturnType<ProviderModelsService['getModelTiers']>);
      h.sdkAdapter.getSupportedModels.mockResolvedValue([
        { value: 'claude-sonnet-4-6', displayName: 'Sonnet', description: '' },
      ] as unknown as Awaited<
        ReturnType<SdkAgentAdapter['getSupportedModels']>
      >);
      h.sdkAdapter.getApiModels.mockResolvedValue([]);
      h.modelResolver.detectTier.mockReturnValue('sonnet');
      h.handlers.register();

      const result = await call<{
        models: Array<{ id: string; providerModelId: string | null }>;
      }>(h, 'config:models-list');

      expect(result.models[0].providerModelId).toBe(
        'anthropic/claude-sonnet-4',
      );
    });

    it.each(['anthropic', 'claude-cli'])(
      'skips tier overrides for %s',
      async (providerId) => {
        const h = makeHarness({ modelSelected: 'claude-sonnet-4-6' });
        h.providerModels.resolveActiveProviderId.mockReturnValue(providerId);
        h.sdkAdapter.getSupportedModels.mockResolvedValue([
          {
            value: 'claude-sonnet-4-6',
            displayName: 'Sonnet',
            description: '',
          },
        ] as unknown as Awaited<
          ReturnType<SdkAgentAdapter['getSupportedModels']>
        >);
        h.sdkAdapter.getApiModels.mockResolvedValue([]);
        h.modelResolver.detectTier.mockReturnValue('sonnet');
        h.handlers.register();

        const result = await call<{
          models: Array<{ providerModelId: string | null }>;
        }>(h, 'config:models-list');

        expect(result.models[0].providerModelId).toBeNull();
        expect(h.providerModels.getModelTiers).not.toHaveBeenCalled();
      },
    );

    describe('provider-session provider (Antigravity)', () => {
      const agyCatalog = [
        {
          id: 'gemini-4-neon',
          name: 'Gemini 4 Neon',
          description: '',
          contextLength: 0,
          supportsToolUse: true,
        },
        {
          id: 'gemini-4-hydrogen-low',
          name: 'Gemini 4 Hydrogen (Low)',
          description: '',
          contextLength: 0,
          supportsToolUse: true,
        },
      ];

      function agyHarness(saved: string): Harness {
        const h = makeHarness({ modelSelected: saved });
        h.providerModels.resolveActiveProviderId.mockReturnValue(
          'antigravity-cli',
        );
        h.providerModels.fetchModels.mockResolvedValue({
          models: agyCatalog,
          totalCount: agyCatalog.length,
          source: 'live',
        });
        return h;
      }

      it('lists the provider CLI catalog, not the Claude SDK tier slots, with the saved model selected', async () => {
        // Live test: the composer offered "Default (recommended) / Opus / Sonnet /
        // Haiku" for an Antigravity session and the saved model was unselected.
        const h = agyHarness('gemini-4-hydrogen-low');
        h.handlers.register();

        const result = await call<{
          models: Array<{ id: string; name: string; isSelected: boolean }>;
        }>(h, 'config:models-list');

        expect(result.models.map((m) => m.id)).toEqual([
          'default',
          'gemini-4-neon',
          'gemini-4-hydrogen-low',
        ]);
        expect(result.models[0].name).toBe(
          'Default (chosen by Antigravity (subscription))',
        );
        expect(
          result.models.filter((m) => m.isSelected).map((m) => m.id),
        ).toEqual(['gemini-4-hydrogen-low']);
        expect(h.providerModels.fetchModels).toHaveBeenCalledWith(
          'antigravity-cli',
          null,
        );
        expect(h.sdkAdapter.getSupportedModels).not.toHaveBeenCalled();
      });

      it('lists the catalog under the gemini-api connection id', async () => {
        const h = agyHarness('gemini-4-hydrogen-low');
        h.providerModels.resolveActiveProviderId.mockReturnValue('gemini-api');
        h.handlers.register();

        const result = await call<{
          models: Array<{ id: string; isSelected: boolean }>;
        }>(h, 'config:models-list');

        expect(
          result.models.filter((m) => m.isSelected).map((m) => m.id),
        ).toEqual(['gemini-4-hydrogen-low']);
        expect(h.providerModels.fetchModels).toHaveBeenCalledWith(
          'gemini-api',
          null,
        );
        expect(h.sdkAdapter.getSupportedModels).not.toHaveBeenCalled();
      });

      it('selects the provider default when nothing is saved', async () => {
        const h = agyHarness('');
        h.handlers.register();
        const result = await call<{
          models: Array<{ id: string; isSelected: boolean }>;
        }>(h, 'config:models-list');
        expect(
          result.models.filter((m) => m.isSelected).map((m) => m.id),
        ).toEqual(['default']);
      });

      it('keeps the saved model selectable and warns when the list is unavailable', async () => {
        const h = agyHarness('gemini-4-hydrogen-low');
        h.providerModels.fetchModels.mockResolvedValue({
          models: [],
          totalCount: 0,
          source: 'unavailable',
          failureReason: 'not-signed-in',
        });
        h.handlers.register();
        const result = await call<{
          models: Array<{ id: string; isSelected: boolean }>;
        }>(h, 'config:models-list');
        expect(result.models.map((m) => [m.id, m.isSelected])).toEqual([
          ['default', false],
          ['gemini-4-hydrogen-low', true],
        ]);
        expect(h.logger.warn).toHaveBeenCalledWith(
          'RPC: config:models-list - provider catalog unavailable',
          {
            providerId: 'antigravity-cli',
            error: 'Model list unavailable: not-signed-in',
          },
        );
      });

      it('keeps the saved model selectable when the catalog read fails', async () => {
        const h = agyHarness('gemini-4-hydrogen-low');
        h.providerModels.fetchModels.mockRejectedValue(
          new Error('agy models timed out'),
        );
        h.handlers.register();
        const result = await call<{
          models: Array<{ id: string; isSelected: boolean }>;
        }>(h, 'config:models-list');
        expect(result.models.map((m) => [m.id, m.isSelected])).toEqual([
          ['default', false],
          ['gemini-4-hydrogen-low', true],
        ]);
      });
    });

    describe('saved model that is not a tier mapping (Codex)', () => {
      const codexTierList = [
        { value: 'default', displayName: 'Default', description: '' },
        { value: 'gpt-6.1-sol', displayName: 'Opus', description: '' },
        { value: 'gpt-6-sol', displayName: 'Sonnet', description: '' },
        { value: 'gpt-5.6-terra', displayName: 'Haiku', description: '' },
      ] as unknown as Awaited<
        ReturnType<SdkAgentAdapter['getSupportedModels']>
      >;

      function codexHarness(saved: string): Harness {
        const h = makeHarness({ modelSelected: saved });
        h.providerModels.resolveActiveProviderId.mockReturnValue(
          'openai-codex',
        );
        h.sdkAdapter.getSupportedModels.mockResolvedValue(codexTierList);
        h.sdkAdapter.getApiModels.mockResolvedValue([]);
        return h;
      }

      it('does not offer a saved Codex model absent from the live catalog', async () => {
        const h = codexHarness('gpt-6-luna');
        h.handlers.register();

        const result = await call<{
          models: Array<{ id: string; name: string; isSelected: boolean }>;
        }>(h, 'config:models-list');

        const selected = result.models.filter((m) => m.isSelected);
        expect(selected).toEqual([]);
        expect(result.models.some((model) => model.id === 'gpt-6-luna')).toBe(
          false,
        );
      });

      it('offers a saved model found only in the live catalog', async () => {
        const h = codexHarness('gpt-7-nova');
        h.providerModels.getCachedModelIds.mockReturnValue([
          'gpt-6.1-sol',
          'gpt-7-nova',
        ]);
        h.handlers.register();

        const result = await call<{
          models: Array<{ id: string; isSelected: boolean }>;
        }>(h, 'config:models-list');

        expect(result.models.find((m) => m.isSelected)?.id).toBe('gpt-7-nova');
      });

      it('does not offer a static model that the live catalog leaves out', async () => {
        const h = codexHarness('gpt-6-luna');
        h.providerModels.getCachedModelIds.mockReturnValue(['gpt-6.1-sol']);
        h.handlers.register();

        const result = await call<{
          models: Array<{ id: string; isSelected: boolean }>;
        }>(h, 'config:models-list');

        expect(result.models.map((m) => m.id)).not.toContain('gpt-6-luna');
        expect(result.models.some((m) => m.isSelected)).toBe(false);
      });

      it('does not invent an entry for a model the provider does not declare', async () => {
        const h = codexHarness('not-a-codex-model');
        h.handlers.register();

        const result = await call<{
          models: Array<{ id: string; isSelected: boolean }>;
        }>(h, 'config:models-list');

        expect(result.models.map((m) => m.id)).not.toContain(
          'not-a-codex-model',
        );
        expect(result.models.some((m) => m.isSelected)).toBe(false);
      });

      it('selects the tier entry a saved tier alias resolves to', async () => {
        const h = codexHarness('haiku');
        h.modelResolver.resolve.mockImplementation((m: string) =>
          m === 'haiku' ? 'gpt-5.6-terra' : m,
        );
        h.handlers.register();

        const result = await call<{
          models: Array<{ id: string; isSelected: boolean }>;
        }>(h, 'config:models-list');

        expect(result.models.filter((m) => m.isSelected)).toEqual([
          expect.objectContaining({ id: 'gpt-5.6-terra' }),
        ]);
      });
    });

    describe('workspace scope', () => {
      const workspacePath = 'D:/projects/codex-workspace';

      it('rejects a workspacePath that is not a string or null', async () => {
        const h = makeHarness();
        h.handlers.register();

        await expect(
          call(h, 'config:models-list', { workspacePath: 4 }),
        ).rejects.toThrow(/workspacePath/);
      });

      it('refuses a workspace path when no scope resolver is registered', async () => {
        const h = makeHarness({ modelSelected: 'gpt-6-astra' });
        h.handlers.register();

        await expect(
          call(h, 'config:models-list', { workspacePath }),
        ).rejects.toThrow(/scope resolver/);
        expect(h.modelSettings.selectedModel.get).not.toHaveBeenCalled();
      });

      it('offers a workspace-saved model the base list omits', async () => {
        const resolver = await scopedResolver(workspacePath, {
          authMethod: 'thirdParty',
          anthropicProviderId: 'openai-codex',
          'provider.thirdParty.openai-codex.selectedModel': 'gpt-6-sol',
        });
        const h = makeHarness({
          modelSelected: 'gpt-6-astra',
          scopeResolver: resolver,
        });
        h.sdkAdapter.getSupportedModels.mockResolvedValue(CODEX_BASE_LIST);
        h.sdkAdapter.getApiModels.mockResolvedValue([]);
        h.providerModels.getCachedModelIds.mockReturnValue(['gpt-6-sol']);
        h.handlers.register();

        const result = await call<{
          workspacePath: string | null;
          models: Array<{ id: string; name: string; isSelected: boolean }>;
        }>(h, 'config:models-list', { workspacePath });

        expect(result.workspacePath).toBe(workspacePath);
        expect(result.models.map((model) => model.id)).toEqual([
          'default',
          'gpt-6.1-sol',
          'gpt-5.6-terra',
          'gpt-5.6-luna',
          'gpt-6-sol',
        ]);
        // No static Codex display names: a cached-only ID is shown as itself.
        expect(result.models.filter((model) => model.isSelected)).toEqual([
          expect.objectContaining({ id: 'gpt-6-sol', name: 'gpt-6-sol' }),
        ]);
        expect(h.modelSettings.selectedModel.get).not.toHaveBeenCalled();
      });

      it('keeps each in-flight scope when ambient selection changes before the catalog returns', async () => {
        const resolver = await scopedResolver(workspacePath, {
          authMethod: 'thirdParty',
          anthropicProviderId: 'openai-codex',
          'provider.thirdParty.openai-codex.selectedModel': 'gpt-6-sol',
        });
        const h = makeHarness({
          modelSelected: 'gpt-6-astra',
          scopeResolver: resolver,
        });
        let releaseCatalog: () => void = () => undefined;
        const catalogGate = new Promise<void>((resolve) => {
          releaseCatalog = resolve;
        });
        h.sdkAdapter.getSupportedModels.mockImplementation(() =>
          catalogGate.then(() => CODEX_BASE_LIST),
        );
        h.sdkAdapter.getApiModels.mockResolvedValue([]);
        h.providerModels.getCachedModelIds.mockReturnValue(['gpt-6-sol']);
        h.handlers.register();

        const workspaceResult = call<{
          workspacePath: string | null;
          models: Array<{ id: string; isSelected: boolean }>;
        }>(h, 'config:models-list', { workspacePath });
        // Each request uses the catalogue for its own scope even when the
        // ambient selection changes before model discovery resolves.
        h.providerModels.getCachedModelIds.mockReturnValue(['gpt-6-astra']);
        const globalResult = call<{
          workspacePath: string | null;
          models: Array<{ id: string; isSelected: boolean }>;
        }>(h, 'config:models-list', { workspacePath: null });

        releaseCatalog();
        const [workspaceAnswer, globalAnswer] = await Promise.all([
          workspaceResult,
          globalResult,
        ]);

        expect(workspaceAnswer.workspacePath).toBe(workspacePath);
        expect(
          workspaceAnswer.models.find((model) => model.isSelected)?.id,
        ).toBe('gpt-6-sol');
        expect(globalAnswer.workspacePath).toBeNull();
        expect(globalAnswer.models.find((model) => model.isSelected)?.id).toBe(
          'gpt-6-astra',
        );
      });

      it('selects the Claude model saved for the workspace after the ambient provider changes', async () => {
        const claudeWorkspace = 'D:/projects/claude-workspace';
        const resolver = await scopedResolver(claudeWorkspace, {
          authMethod: 'apiKey',
          'provider.apiKey.selectedModel': 'claude-opus-4-7',
        });
        const h = makeHarness({
          modelSelected: 'gpt-6-astra',
          scopeResolver: resolver,
        });
        let releaseCatalog: () => void = () => undefined;
        const catalogGate = new Promise<void>((resolve) => {
          releaseCatalog = resolve;
        });
        h.sdkAdapter.getSupportedModels.mockImplementation(() =>
          catalogGate.then(() => [
            {
              value: 'claude-opus-4-7',
              displayName: 'Opus',
              description: '',
            },
            {
              value: 'claude-sonnet-4-6',
              displayName: 'Sonnet',
              description: '',
            },
          ]),
        );
        h.sdkAdapter.getApiModels.mockResolvedValue([]);
        h.handlers.register();

        const pending = call<{
          workspacePath: string | null;
          models: Array<{
            id: string;
            isSelected: boolean;
            providerModelId: string | null;
          }>;
        }>(h, 'config:models-list', { workspacePath: claudeWorkspace });
        h.modelSettings.selectedModel.get.mockReturnValue('gpt-6-astra');
        h.providerModels.resolveActiveProviderId.mockReturnValue(
          'openai-codex',
        );
        h.providerModels.getCachedModelIds.mockReturnValue(['gpt-6-astra']);
        releaseCatalog();

        const result = await pending;
        expect(result.workspacePath).toBe(claudeWorkspace);
        expect(result.models.filter((model) => model.isSelected)).toEqual([
          expect.objectContaining({
            id: 'claude-opus-4-7',
            providerModelId: null,
          }),
        ]);
        expect(h.providerModels.getModelTiers).not.toHaveBeenCalled();
        expect(h.providerModels.resolveActiveProviderId).not.toHaveBeenCalled();
        expect(h.modelSettings.selectedModel.get).not.toHaveBeenCalled();
      });

      it('appends a saved Claude id the tier list omits but the cached catalog lists, when the null-scope env is native Claude CLI', async () => {
        const authEnv: AuthEnv = {};
        const h = makeHarness({
          modelSelected: 'claude-haiku-4-5',
          authEnv,
        });
        h.providerModels.resolveActiveProviderId.mockReturnValue('claude-cli');
        h.providerModels.getCachedModelIds.mockReturnValue([
          'claude-haiku-4-5',
          'claude-haiku-5-5',
        ]);
        h.sdkAdapter.getSupportedModels.mockResolvedValue([
          {
            value: 'claude-haiku-5-5',
            displayName: 'Haiku 5.5',
            description: '',
          },
          {
            value: 'claude-sonnet-5-5',
            displayName: 'Sonnet 5.5',
            description: '',
          },
        ]);
        h.sdkAdapter.getApiModels.mockResolvedValue([]);
        h.modelResolver.resolve.mockImplementation(resolveClaudeIdFromEnv);
        h.handlers.register();

        const result = await call<{
          workspacePath: string | null;
          models: Array<{ id: string; name: string; isSelected: boolean }>;
        }>(h, 'config:models-list', { workspacePath: null });

        expect(result.workspacePath).toBeNull();
        expect(result.models.filter((model) => model.isSelected)).toEqual([
          // No repository display name: a cached-only id is shown as itself.
          expect.objectContaining({
            id: 'claude-haiku-4-5',
            name: 'claude-haiku-4-5',
          }),
        ]);
        expect(h.modelResolver.resolve.mock.calls.length).toBeGreaterThan(0);
        for (const args of h.modelResolver.resolve.mock.calls) {
          expect(args[1]).not.toBe(authEnv);
          expect(args[1]?.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBeUndefined();
          expect(args[1]?.ANTHROPIC_BASE_URL).toBeUndefined();
        }
      });

      it('resolves against the active view per request, so a provider switch is visible', async () => {
        const h = makeHarness({
          modelSelected: 'haiku',
          authEnv: { ANTHROPIC_BASE_URL: 'https://first.example' },
        });
        h.sdkAdapter.getSupportedModels.mockResolvedValue([]);
        h.sdkAdapter.getApiModels.mockResolvedValue([]);
        h.handlers.register();
        const baseUrls = () =>
          new Set(
            h.modelResolver.resolve.mock.calls.map(
              (args) => args[1]?.ANTHROPIC_BASE_URL,
            ),
          );

        await call(h, 'config:models-list', { workspacePath: null });
        expect(baseUrls()).toEqual(new Set(['https://first.example']));

        h.modelResolver.resolve.mockClear();
        h.setActiveAuthEnv({ ANTHROPIC_BASE_URL: 'https://second.example' });
        await call(h, 'config:models-list', { workspacePath: null });
        expect(baseUrls()).toEqual(new Set(['https://second.example']));

        h.modelResolver.resolve.mockClear();
        h.setActiveAuthEnv(null);
        await call(h, 'config:models-list', { workspacePath: null });
        for (const args of h.modelResolver.resolve.mock.calls) {
          expect(args[1]).toEqual({});
        }
      });

      it.each([
        ['thirdParty', 'provider.thirdParty.claude-cli.selectedModel'],
        ['claudeCli', 'provider.claudeCli.selectedModel'],
      ])(
        'uses the CLI cache without remapping tiers for a %s workspace',
        async (authMethod, key) => {
          const claudeWorkspace = 'D:/projects/claude-cli-workspace';
          const resolver = await scopedResolver(claudeWorkspace, {
            authMethod,
            anthropicProviderId: 'claude-cli',
            [key]: 'claude-haiku-4-5',
          });
          const authEnv: AuthEnv = {};
          const h = makeHarness({
            modelSelected: 'claude-haiku-5-5',
            scopeResolver: resolver,
            authEnv,
          });
          h.providerModels.getCachedModelIds.mockReturnValue([
            'claude-haiku-4-5',
          ]);
          h.sdkAdapter.getSupportedModels.mockResolvedValue([
            {
              value: 'claude-haiku-5-5',
              displayName: 'Haiku 5.5',
              description: '',
            },
          ]);
          h.sdkAdapter.getApiModels.mockResolvedValue([]);
          h.modelResolver.resolve.mockImplementation(resolveClaudeIdFromEnv);
          h.handlers.register();

          const result = await call<{
            models: Array<{ id: string; name: string; isSelected: boolean }>;
          }>(h, 'config:models-list', { workspacePath: claudeWorkspace });

          expect(result.models.filter((model) => model.isSelected)).toEqual([
            // No repository display name: a cached-only id is shown as itself.
            expect.objectContaining({
              id: 'claude-haiku-4-5',
              name: 'claude-haiku-4-5',
            }),
          ]);
          expect(h.providerModels.getCachedModelIds).toHaveBeenCalledWith(
            'claude-cli',
          );
          expect(h.providerModels.getModelTiers).not.toHaveBeenCalled();
          expect(h.modelResolver.resolve.mock.calls[0]?.[0]).toBe(
            'claude-haiku-4-5',
          );
          for (const args of h.modelResolver.resolve.mock.calls) {
            expect(args[1]).not.toBe(authEnv);
            expect(args[1]?.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBeUndefined();
            expect(args[1]?.ANTHROPIC_BASE_URL).toBeUndefined();
          }
          expect(
            h.providerModels.resolveActiveProviderId,
          ).not.toHaveBeenCalled();
          expect(h.modelSettings.selectedModel.get).not.toHaveBeenCalled();
        },
      );

      it('resolves a null-scope saved alias from the live-derived tier on the shared auth env', async () => {
        const resolver = await scopedResolver(workspacePath, {
          authMethod: 'thirdParty',
          anthropicProviderId: 'openai-codex',
          'provider.thirdParty.openai-codex.selectedModel': 'haiku',
        });
        const authEnv: AuthEnv = {
          ANTHROPIC_BASE_URL: 'https://openrouter.ai/api/v1',
          ANTHROPIC_AUTH_TOKEN: 'openrouter-token',
          ANTHROPIC_DEFAULT_HAIKU_MODEL: 'live-derived-haiku',
        };
        const h = makeHarness({
          modelSelected: 'haiku',
          scopeResolver: resolver,
          authEnv,
        });
        h.providerModels.resolveActiveProviderId.mockReturnValue('openrouter');
        h.providerModels.getModelTiers.mockReturnValue({
          sonnet: null,
          opus: null,
          haiku: null,
        });
        h.sdkAdapter.getSupportedModels.mockImplementation(
          () =>
            new Promise((resolve) => {
              authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL = 'mutated-after-snapshot';
              resolve([
                {
                  value: 'live-derived-haiku',
                  displayName: 'Live haiku',
                  description: '',
                },
              ]);
            }),
        );
        h.sdkAdapter.getApiModels.mockResolvedValue([]);
        h.modelResolver.resolve.mockImplementation(resolveTierFromEnv);
        h.handlers.register();

        const result = await call<{
          workspacePath: string | null;
          models: Array<{ id: string; isSelected: boolean }>;
        }>(h, 'config:models-list', { workspacePath: null });

        expect(result.workspacePath).toBeNull();
        expect(result.models.filter((model) => model.isSelected)).toEqual([
          expect.objectContaining({ id: 'live-derived-haiku' }),
        ]);
        for (const args of h.modelResolver.resolve.mock.calls) {
          expect(args[1]).not.toBe(authEnv);
          expect(args[1]?.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe(
            'live-derived-haiku',
          );
        }
        expect(h.modelResolver.isSubscriptionCovered).toHaveBeenCalled();
        expect(
          h.modelResolver.isSubscriptionCovered.mock.calls[0]?.[0]
            ?.ANTHROPIC_DEFAULT_HAIKU_MODEL,
        ).toBe('live-derived-haiku');
      });

      it('resolves an explicit-scope saved alias from the shared env snapshot before the catalog await', async () => {
        const resolver = await scopedResolver(workspacePath, {
          authMethod: 'thirdParty',
          anthropicProviderId: 'openrouter',
          'provider.thirdParty.openrouter.selectedModel': 'haiku',
        });
        const authEnv: AuthEnv = {
          ANTHROPIC_BASE_URL: 'https://openrouter.ai/api/v1',
          ANTHROPIC_AUTH_TOKEN: 'openrouter-token',
          ANTHROPIC_DEFAULT_HAIKU_MODEL: 'live-derived-haiku',
        };
        const h = makeHarness({
          modelSelected: 'ambient-haiku',
          scopeResolver: resolver,
          authEnv,
        });
        h.providerModels.getModelTiers.mockReturnValue({
          sonnet: null,
          opus: null,
          haiku: null,
        });
        let releaseCatalog: () => void = () => undefined;
        const catalogGate = new Promise<void>((resolve) => {
          releaseCatalog = resolve;
        });
        h.sdkAdapter.getSupportedModels.mockImplementation(() =>
          catalogGate.then(() => [
            {
              value: 'live-derived-haiku',
              displayName: 'Live haiku',
              description: '',
            },
            {
              value: 'ambient-haiku',
              displayName: 'Ambient haiku',
              description: '',
            },
          ]),
        );
        h.sdkAdapter.getApiModels.mockResolvedValue([]);
        h.modelResolver.resolve.mockImplementation(resolveTierFromEnv);
        h.handlers.register();

        const pending = call<{
          models: Array<{ id: string; isSelected: boolean }>;
        }>(h, 'config:models-list', { workspacePath });
        authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL = 'mutated-after-snapshot';
        releaseCatalog();
        const result = await pending;

        expect(result.models.filter((model) => model.isSelected)).toEqual([
          expect.objectContaining({ id: 'live-derived-haiku' }),
        ]);
        expect(h.providerModels.getCachedModelIds).toHaveBeenCalledWith(
          'openrouter',
        );
        expect(h.modelResolver.resolve.mock.calls[0]?.[0]).toBe('haiku');
        for (const args of h.modelResolver.resolve.mock.calls) {
          expect(args[1]?.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe(
            'live-derived-haiku',
          );
          expect(args[1]).not.toBe(authEnv);
        }
        expect(
          h.modelResolver.isSubscriptionCovered.mock.calls[0]?.[0]
            ?.ANTHROPIC_DEFAULT_HAIKU_MODEL,
        ).toBe('live-derived-haiku');
        expect(h.providerModels.resolveActiveProviderId).not.toHaveBeenCalled();
        expect(h.modelSettings.selectedModel.get).not.toHaveBeenCalled();
      });

      it('resolves and prices an explicit workspace alias from the shared env while the ambient model differs', async () => {
        const resolver = await scopedResolver(workspacePath, {
          authMethod: 'thirdParty',
          anthropicProviderId: 'openai-codex',
          'provider.thirdParty.openai-codex.selectedModel': 'haiku',
        });
        const authEnv: AuthEnv = {
          ANTHROPIC_API_KEY: '',
          ANTHROPIC_AUTH_TOKEN: CODEX_PROXY_TOKEN_PLACEHOLDER,
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:4317',
          ANTHROPIC_DEFAULT_HAIKU_MODEL: 'gpt-4o',
        };
        const h = makeHarness({
          modelSelected: 'claude-haiku-4-5',
          scopeResolver: resolver,
          authEnv,
        });
        h.providerModels.getModelTiers.mockReturnValue({
          sonnet: 'gpt-4o-mini',
          opus: 'gpt-4o',
          haiku: 'gpt-4o',
        });
        h.sdkAdapter.getSupportedModels.mockResolvedValue([
          { value: 'gpt-4o', displayName: 'GPT-4o', description: 'sdk' },
        ]);
        h.sdkAdapter.getApiModels.mockResolvedValue([]);
        h.modelResolver.resolve.mockImplementation(resolveTierFromEnv);
        h.modelResolver.detectTier.mockImplementation((model: string) =>
          model === 'gpt-4o' ? 'haiku' : undefined,
        );
        h.modelResolver.isSubscriptionCovered.mockImplementation(
          (env?: AuthEnv) =>
            env?.ANTHROPIC_AUTH_TOKEN === CODEX_PROXY_TOKEN_PLACEHOLDER,
        );
        h.handlers.register();

        const result = await call<{
          models: Array<{
            id: string;
            isSelected: boolean;
            description: string;
          }>;
        }>(h, 'config:models-list', { workspacePath });

        const selected = result.models.filter((model) => model.isSelected);
        expect(selected).toEqual([expect.objectContaining({ id: 'gpt-4o' })]);
        expect(selected[0]?.description).toContain('covered by subscription');
        expect(h.providerModels.resolveActiveProviderId).not.toHaveBeenCalled();
        expect(h.modelSettings.selectedModel.get).not.toHaveBeenCalled();
        expect(h.providerModels.getCachedModelIds).toHaveBeenCalledWith(
          'openai-codex',
        );
        expect(h.modelResolver.resolve.mock.calls[0]?.[0]).toBe('haiku');
        const coverageEnv =
          h.modelResolver.isSubscriptionCovered.mock.calls[0]?.[0];
        expect(coverageEnv?.ANTHROPIC_AUTH_TOKEN).toBe(
          CODEX_PROXY_TOKEN_PLACEHOLDER,
        );
        expect(coverageEnv?.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:4317');
        for (const args of h.modelResolver.resolve.mock.calls) {
          expect(args[1]?.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('gpt-4o');
          expect(args[1]?.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:4317');
          expect(args[1]).not.toBe(authEnv);
        }
      });

      it('uses the shared auth env and ambient model for a null scope', async () => {
        const resolver = await scopedResolver(workspacePath, {
          authMethod: 'thirdParty',
          anthropicProviderId: 'openai-codex',
          'provider.thirdParty.openai-codex.selectedModel': 'haiku',
        });
        const authEnv: AuthEnv = {
          ANTHROPIC_BASE_URL: 'https://openrouter.ai/api/v1',
          ANTHROPIC_AUTH_TOKEN: 'shared-openrouter-token',
          ANTHROPIC_DEFAULT_HAIKU_MODEL: 'gpt-4o',
        };
        const h = makeHarness({
          modelSelected: 'haiku',
          scopeResolver: resolver,
          authEnv,
        });
        h.providerModels.resolveActiveProviderId.mockReturnValue('openrouter');
        h.providerModels.getModelTiers.mockReturnValue({
          sonnet: 'gpt-4o-mini',
          opus: 'gpt-4o',
          haiku: 'gpt-4o',
        });
        h.sdkAdapter.getSupportedModels.mockResolvedValue([
          { value: 'gpt-4o', displayName: 'GPT-4o', description: 'sdk' },
          {
            value: 'gpt-6-luna',
            displayName: 'GPT 6 Luna',
            description: 'sdk luna',
          },
        ]);
        h.sdkAdapter.getApiModels.mockResolvedValue([]);
        h.modelResolver.resolve.mockImplementation(resolveTierFromEnv);
        h.modelResolver.detectTier.mockImplementation((model: string) =>
          model === 'gpt-4o' ? 'haiku' : undefined,
        );
        h.handlers.register();

        const result = await call<{
          workspacePath: string | null;
          models: Array<{
            id: string;
            isSelected: boolean;
            description: string;
          }>;
        }>(h, 'config:models-list', { workspacePath: null });

        expect(result.workspacePath).toBeNull();
        const selected = result.models.filter((model) => model.isSelected);
        expect(selected).toEqual([expect.objectContaining({ id: 'gpt-4o' })]);
        expect(selected[0]?.description).toContain('Input:');
        expect(selected[0]?.description).not.toContain(
          'covered by subscription',
        );
        expect(h.modelSettings.selectedModel.get).toHaveBeenCalled();
        const coverageEnv =
          h.modelResolver.isSubscriptionCovered.mock.calls[0]?.[0];
        expect(coverageEnv?.ANTHROPIC_AUTH_TOKEN).toBe(
          'shared-openrouter-token',
        );
        for (const args of h.modelResolver.resolve.mock.calls) {
          expect(args[1]?.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('gpt-4o');
          expect(args[1]?.ANTHROPIC_AUTH_TOKEN).toBe('shared-openrouter-token');
          expect(args[1]).not.toBe(authEnv);
        }
      });

      it('uses the shared auth env for an explicit workspace scope', async () => {
        const resolver = await scopedResolver(workspacePath, {
          authMethod: 'thirdParty',
          anthropicProviderId: 'openrouter',
          'provider.thirdParty.openrouter.selectedModel': 'haiku',
        });
        const authEnv: AuthEnv = {
          ANTHROPIC_BASE_URL: 'https://openrouter.ai/api/v1',
          ANTHROPIC_DEFAULT_HAIKU_MODEL: 'live-derived-haiku',
        };
        const h = makeHarness({
          modelSelected: 'claude-haiku-4-5',
          scopeResolver: resolver,
          authEnv,
        });
        h.providerModels.getModelTiers.mockReturnValue({
          sonnet: null,
          opus: null,
          haiku: null,
        });
        h.sdkAdapter.getSupportedModels.mockResolvedValue([
          {
            value: 'live-derived-haiku',
            displayName: 'Live haiku',
            description: '',
          },
        ]);
        h.sdkAdapter.getApiModels.mockResolvedValue([]);
        h.modelResolver.resolve.mockImplementation(resolveTierFromEnv);
        h.handlers.register();

        const result = await call<{
          models: Array<{ id: string; isSelected: boolean }>;
        }>(h, 'config:models-list', { workspacePath });

        expect(result.models.filter((model) => model.isSelected)).toEqual([
          expect.objectContaining({ id: 'live-derived-haiku' }),
        ]);
        for (const args of h.modelResolver.resolve.mock.calls) {
          expect(args[1]?.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe(
            'live-derived-haiku',
          );
          expect(args[1]).not.toBe(authEnv);
        }
      });
    });
  });

  // -------------------------------------------------------------------------
  // config:effort-get / config:effort-set
  // -------------------------------------------------------------------------

  describe('config:effort-get / config:effort-set', () => {
    it('returns undefined when no effort is set', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ effort?: string }>(h, 'config:effort-get');

      expect(result.effort).toBeUndefined();
    });

    it('round-trips an effort value through ReasoningSettings', async () => {
      const h = makeHarness();
      h.handlers.register();

      const setResult = await call<{ effort?: string }>(
        h,
        'config:effort-set',
        { effort: 'high' },
      );
      expect(setResult.effort).toBe('high');
      expect(h.reasoningSettings.effort.set).toHaveBeenCalledWith(
        'high',
        'app',
      );

      // Simulate the effect of the set so get returns the updated value.
      h.reasoningSettings.effort.get.mockReturnValue('high');
      const getResult = await call<{ effort?: string }>(h, 'config:effort-get');
      expect(getResult.effort).toBe('high');
    });

    it('clears the effort when an empty value is passed', async () => {
      const h = makeHarness({ reasoningEffort: 'medium' });
      h.handlers.register();

      await call(h, 'config:effort-set', { effort: '' });

      expect(h.reasoningSettings.effort.set).toHaveBeenCalledWith('', 'app');

      // Simulate the effect of clearing so get reflects the cleared state.
      h.reasoningSettings.effort.get.mockReturnValue('');
      const getResult = await call<{ effort?: string }>(h, 'config:effort-get');
      expect(getResult.effort).toBeUndefined();
    });

    it('syncs effort to the active session when sessionId is provided', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'config:effort-set', {
        effort: 'high',
        sessionId: 'sess-1',
      });

      expect(h.reasoningSettings.effort.set).toHaveBeenCalledWith(
        'high',
        'app',
      );
      expect(h.sdkAdapter.setSessionEffort).toHaveBeenCalledWith(
        'sess-1',
        'high',
      );
    });

    it('does not sync to a session when sessionId is absent', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'config:effort-set', { effort: 'low' });

      expect(h.sdkAdapter.setSessionEffort).not.toHaveBeenCalled();
    });

    it('rejects live apply failures before persisting', async () => {
      const h = makeHarness();
      h.handlers.register();
      h.sdkAdapter.setSessionEffort.mockRejectedValue(new Error('sync failed'));

      await expect(
        call(h, 'config:effort-set', { effort: 'xhigh', sessionId: 'sess-1' }),
      ).rejects.toThrow('sync failed');
      expect(h.reasoningSettings.effort.set).not.toHaveBeenCalled();
    });

    it('threads applyTo:workspace into the workspace-scoped effort write', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'config:effort-set', {
        effort: 'high',
        applyTo: 'workspace',
      });

      expect(h.reasoningSettings.effort.set).toHaveBeenCalledWith(
        'high',
        'workspace',
      );
    });
  });

  describe('config:pricing-get', () => {
    it('waits for catalog hydration before serving the map', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{
        pricing: Record<string, unknown>;
        hydrated: boolean;
      }>(h, 'config:pricing-get');

      // The webview owns a SEPARATE module instance of `pricing.utils`, so a
      // response that raced the OpenRouter fetch would cache the bundled table
      // in the renderer for the rest of the run.
      expect(h.pricingProvider.ensureHydrated).toHaveBeenCalled();
      expect(result.hydrated).toBe(true);
      expect(Object.keys(result.pricing).length).toBeGreaterThan(0);
    });

    it('still serves the bundled map when hydration fails', async () => {
      const h = makeHarness();
      h.pricingProvider.ensureHydrated.mockRejectedValue(new Error('offline'));
      h.handlers.register();

      const result = await call<{
        pricing: Record<string, unknown>;
        hydrated: boolean;
      }>(h, 'config:pricing-get');

      // Degraded, not broken — a renderer on the bundled table is exactly what
      // shipped before, and `hydrated: false` tells it to ask again.
      expect(result.hydrated).toBe(false);
      expect(Object.keys(result.pricing).length).toBeGreaterThan(0);
    });
  });
  it.each(['model', 'effort'] as const)(
    'saves %s once for a session not found',
    async (setting) => {
      const h = makeHarness();
      h.handlers.register();
      h.sdkAdapter.setSessionModel.mockRejectedValue(
        new SessionUnavailableError('Session not found: history'),
      );
      h.sdkAdapter.setSessionEffort.mockRejectedValue(
        new SessionUnavailableError('Session not found: history'),
      );
      await expect(
        call(
          h,
          setting === 'model' ? 'config:model-switch' : 'config:effort-set',
          {
            model: 'new',
            effort: 'high',
            sessionId: 'history',
            applyTo: 'workspace',
          },
        ),
      ).resolves.toEqual(
        setting === 'model' ? { model: 'new' } : { effort: 'high' },
      );
      const save =
        setting === 'model'
          ? h.modelSettings.selectedModel.set
          : h.reasoningSettings.effort.set;
      expect(save).toHaveBeenCalledTimes(1);
      expect(save).toHaveBeenCalledWith(
        setting === 'model' ? 'new' : 'high',
        'workspace',
      );
    },
  );

  it('restores live model after a failed save', async () => {
    const h = makeHarness();
    h.handlers.register();
    h.lifecycle.find.mockReturnValue({ currentModel: 'previous' });
    h.modelSettings.selectedModel.set.mockRejectedValue(
      new Error('save failed'),
    );
    await expect(
      call(h, 'config:model-switch', { model: 'new', sessionId: 'live' }),
    ).rejects.toThrow('save failed');
    expect(h.sdkAdapter.setSessionModel.mock.calls).toEqual([
      ['live', 'new'],
      ['live', 'previous'],
    ]);
  });

  it('returns an unsupported effort refusal without saving or logging an app error', async () => {
    const h = makeHarness();
    h.handlers.register();
    const refusal = new RpcUserError(
      'Not available',
      'PROVIDER_SESSION_UNSUPPORTED_OPTION',
    );
    h.sdkAdapter.setSessionEffort.mockRejectedValue(refusal);
    await expect(
      call(h, 'config:effort-set', { effort: 'high', sessionId: 'live' }),
    ).rejects.toThrow('Not available');
    expect(h.reasoningSettings.effort.set).not.toHaveBeenCalled();
    expect(h.logger.error).not.toHaveBeenCalled();
    expect(h.sentry.captureException).not.toHaveBeenCalled();
  });
  it('reports unknown live effort instead of restoring stale launch effort', async () => {
    const h = makeHarness();
    h.handlers.register();
    h.lifecycle.find.mockReturnValue({ config: { effort: 'low' } });
    h.reasoningSettings.effort.set.mockRejectedValue(new Error('save failed'));
    await expect(
      call(h, 'config:effort-set', { effort: 'high', sessionId: 'live' }),
    ).rejects.toThrow('save failed');
    expect(h.sdkAdapter.setSessionEffort).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalledWith(
      'Cannot restore live setting: previous session value unavailable',
    );
  });

  describe('the stored level of the user', () => {
    const toggle = (h: Harness, sessionId?: string) =>
      call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
        ...(sessionId ? { sessionId } : {}),
      });

    it.each(['plan', undefined] as const)(
      'restores the earlier stored level %s after a failed save',
      async (earlier) => {
        const h = makeHarness();
        h.handlers.register();
        h.lifecycle.levels.set('live', 'ask');
        h.sdkAdapter.readUserPermissionLevel.mockResolvedValue(earlier);
        h.configManager.set.mockRejectedValueOnce(new Error('save failed'));
        await expect(toggle(h, 'live')).rejects.toThrow('save failed');
        expect(
          h.sdkAdapter.readUserPermissionLevel.mock.invocationCallOrder[0],
        ).toBeLessThan(
          h.sdkAdapter.setSessionPermissionLevel.mock.invocationCallOrder[0],
        );
        expect(h.sdkAdapter.restoreUserPermissionLevel.mock.calls).toEqual([
          ['live', earlier],
        ]);
      },
    );

    it.each(['known', 'unknown'])(
      'restores the stored level when the previous live level is %s and its rollback fails',
      async (previous) => {
        const h = makeHarness();
        h.handlers.register();
        if (previous === 'known') h.lifecycle.levels.set('live', 'ask');
        h.sdkAdapter.setSessionPermissionLevel
          .mockResolvedValueOnce(undefined)
          .mockRejectedValueOnce(new Error('live rollback'));
        h.configManager.set.mockRejectedValueOnce(new Error('save failed'));
        await expect(toggle(h, 'live')).rejects.toThrow('save failed');
        expect(h.sdkAdapter.restoreUserPermissionLevel).toHaveBeenCalledTimes(
          1,
        );
      },
    );

    it.each(['resolves', 'rejects'])(
      'rolls the live level back only after a late restore %s',
      async (outcome) => {
        const h = makeHarness();
        h.handlers.register();
        h.lifecycle.levels.set('live', 'ask');
        h.configManager.set.mockRejectedValueOnce(new Error('save failed'));
        let settle: () => void = () => undefined;
        h.sdkAdapter.restoreUserPermissionLevel.mockImplementationOnce(
          () =>
            new Promise<void>((resolve, reject) => {
              settle = () =>
                outcome === 'resolves'
                  ? resolve()
                  : reject(new Error('restore offline'));
            }),
        );
        const pending = expect(toggle(h, 'live')).rejects.toThrow(
          'save failed',
        );
        for (let i = 0; i < 50; i++) await Promise.resolve();
        expect(h.sdkAdapter.restoreUserPermissionLevel).toHaveBeenCalledTimes(
          1,
        );
        expect(h.sdkAdapter.setSessionPermissionLevel.mock.calls).toEqual([
          ['live', 'yolo'],
        ]);

        settle();
        await pending;
        expect(h.sdkAdapter.setSessionPermissionLevel.mock.calls).toEqual([
          ['live', 'yolo'],
          ['live', 'ask', 'rollback'],
        ]);
      },
    );

    it('does not store the level of a stopped session whose record cannot be read', async () => {
      const h = makeHarness();
      h.handlers.register();
      h.sdkAdapter.readUserPermissionLevel.mockRejectedValue(
        new Error('offline'),
      );
      h.sdkAdapter.setSessionPermissionLevel.mockRejectedValueOnce(
        new SessionUnavailableError('stopped'),
      );
      await toggle(h, 'stopped');
      expect(h.sdkAdapter.recordUserPermissionLevel).not.toHaveBeenCalled();
      expect(h.logger.warn).toHaveBeenCalledWith(
        'The permission level of a stopped session was not stored: its record cannot be read',
        { sessionId: 'stopped' },
      );
    });

    it('applies without storing when the earlier level cannot be read', async () => {
      const h = makeHarness();
      h.handlers.register();
      h.sdkAdapter.readUserPermissionLevel.mockRejectedValue(
        new Error('offline'),
      );
      await toggle(h, 'live');
      expect(h.sdkAdapter.setSessionPermissionLevel.mock.calls).toEqual([
        ['live', 'yolo', 'live-only'],
      ]);
      expect(h.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('stored permission level'),
        expect.objectContaining({ message: 'offline' }),
      );
    });

    it('does not read, store or restore for the active-session fallback', async () => {
      const h = makeHarness();
      h.handlers.register();
      h.sdkAdapter.getActiveSessionIds.mockReturnValue([
        'active-sess',
      ] as unknown as ReturnType<SdkAgentAdapter['getActiveSessionIds']>);
      h.sdkAdapter.setSessionPermissionLevel.mockRejectedValueOnce(
        new SessionUnavailableError('stopped'),
      );
      await toggle(h);
      expect(h.sdkAdapter.readUserPermissionLevel).not.toHaveBeenCalled();
      expect(h.sdkAdapter.recordUserPermissionLevel).not.toHaveBeenCalled();
      expect(h.sdkAdapter.restoreUserPermissionLevel).not.toHaveBeenCalled();
    });

    it('stores the level of a named session that has no live query', async () => {
      const h = makeHarness();
      h.handlers.register();
      h.sdkAdapter.setSessionPermissionLevel.mockRejectedValueOnce(
        new SessionUnavailableError('stopped'),
      );
      await toggle(h, 'stopped');
      expect(h.sdkAdapter.recordUserPermissionLevel.mock.calls).toEqual([
        ['stopped', 'yolo'],
      ]);
    });
  });

  it('keeps the original save error when permission restore fails and restores live permission', async () => {
    const h = makeHarness();
    h.handlers.register();
    h.lifecycle.levels.set('live', 'plan');
    h.configManager.set
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('original save'))
      .mockRejectedValueOnce(new Error('restore failed'));
    await expect(
      call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
        sessionId: 'live',
      }),
    ).rejects.toThrow('original save');
    // The sequential restore stops at the first failed write (restoring
    // `enabled`), so `permissionLevel` is never retried: 2 forward writes
    // (level, then the failing enabled write) plus 1 restore attempt.
    expect(h.configManager.set).toHaveBeenCalledTimes(3);
    expect(h.sdkAdapter.setSessionPermissionLevel.mock.calls).toEqual([
      ['live', 'yolo'],
      ['live', 'plan', 'rollback'],
    ]);
    expect(h.logger.error).toHaveBeenCalledWith(
      'Permission settings restore failed',
      expect.objectContaining({ message: 'restore failed' }),
    );
  });

  // -------------------------------------------------------------------------
  // Bot session ownership guard (P3)
  // -------------------------------------------------------------------------

  describe('bot session ownership guard (P3)', () => {
    function makeBotGuard(botSessionIds: readonly string[]) {
      const botIds = new Set(botSessionIds);
      return new BotSessionOwnershipGuard(
        {
          findLinkBySession: jest.fn((id: string) =>
            botIds.has(id)
              ? {
                  id: `link-${id}`,
                  conversationId: `conv-${id}`,
                  tabId: id,
                  sdkSessionId: id,
                  role: 'primary',
                  state: 'active',
                  handoffSummary: null,
                  createdAt: 1,
                  activatedAt: 1,
                  supersededAt: null,
                }
              : null,
          ),
        } as unknown as ConstructorParameters<
          typeof BotSessionOwnershipGuard
        >[0],
        null,
        null,
      );
    }

    it('refuses config:model-switch on a bot-owned session with no runtime or persistence calls', async () => {
      const runtimeControls: SessionRuntimeControls = {
        setModel: jest.fn(),
        setPermission: jest.fn(),
        setEffort: jest.fn(),
        interrupt: jest.fn(),
        compact: jest.fn(),
      };
      const hWithRuntime = makeHarness({
        runtimeControls,
        botOwnershipGuard: makeBotGuard(['bot-sess-1']),
      });
      hWithRuntime.handlers.register();

      const runtimeRes = await hWithRuntime.rpcHandler.handleMessage({
        method: 'config:model-switch',
        params: { model: 'claude-opus-4-7', sessionId: 'bot-sess-1' },
        correlationId: 'corr-model-runtime',
      });

      expect(runtimeRes).toMatchObject({
        success: false,
        errorCode: 'BOT_SESSION_OWNED',
        error: BOT_SESSION_OWNED_MESSAGE,
      });
      expect(runtimeControls.setModel).not.toHaveBeenCalled();
      expect(
        hWithRuntime.modelSettings.selectedModel.set,
      ).not.toHaveBeenCalled();
      expect(hWithRuntime.sentry.captureException).not.toHaveBeenCalled();

      const hLegacy = makeHarness({
        botOwnershipGuard: makeBotGuard(['bot-sess-1']),
      });
      hLegacy.handlers.register();

      const legacyRes = await hLegacy.rpcHandler.handleMessage({
        method: 'config:model-switch',
        params: { model: 'claude-opus-4-7', sessionId: 'bot-sess-1' },
        correlationId: 'corr-model-legacy',
      });

      expect(legacyRes).toMatchObject({
        success: false,
        errorCode: 'BOT_SESSION_OWNED',
      });
      expect(hLegacy.sdkAdapter.setSessionModel).not.toHaveBeenCalled();
      expect(hLegacy.modelSettings.selectedModel.set).not.toHaveBeenCalled();
      expect(hLegacy.sentry.captureException).not.toHaveBeenCalled();
    });

    it('refuses config:effort-set on a bot-owned session with no runtime or persistence calls', async () => {
      const runtimeControls: SessionRuntimeControls = {
        setModel: jest.fn(),
        setPermission: jest.fn(),
        setEffort: jest.fn(),
        interrupt: jest.fn(),
        compact: jest.fn(),
      };
      const hWithRuntime = makeHarness({
        runtimeControls,
        botOwnershipGuard: makeBotGuard(['bot-sess-1']),
      });
      hWithRuntime.handlers.register();

      const runtimeRes = await hWithRuntime.rpcHandler.handleMessage({
        method: 'config:effort-set',
        params: { effort: 'high', sessionId: 'bot-sess-1' },
        correlationId: 'corr-effort-runtime',
      });

      expect(runtimeRes).toMatchObject({
        success: false,
        errorCode: 'BOT_SESSION_OWNED',
        error: BOT_SESSION_OWNED_MESSAGE,
      });
      expect(runtimeControls.setEffort).not.toHaveBeenCalled();
      expect(hWithRuntime.reasoningSettings.effort.set).not.toHaveBeenCalled();
      expect(hWithRuntime.sentry.captureException).not.toHaveBeenCalled();

      const hLegacy = makeHarness({
        botOwnershipGuard: makeBotGuard(['bot-sess-1']),
      });
      hLegacy.handlers.register();

      const legacyRes = await hLegacy.rpcHandler.handleMessage({
        method: 'config:effort-set',
        params: { effort: 'high', sessionId: 'bot-sess-1' },
        correlationId: 'corr-effort-legacy',
      });

      expect(legacyRes).toMatchObject({
        success: false,
        errorCode: 'BOT_SESSION_OWNED',
      });
      expect(hLegacy.sdkAdapter.setSessionEffort).not.toHaveBeenCalled();
      expect(hLegacy.reasoningSettings.effort.set).not.toHaveBeenCalled();
      expect(hLegacy.sentry.captureException).not.toHaveBeenCalled();
    });

    it('allows config:model-switch and config:effort-set on an ordinary session', async () => {
      const h = makeHarness({
        botOwnershipGuard: makeBotGuard(['bot-sess-1']),
      });
      h.handlers.register();

      const modelResult = await call<{ model: string }>(
        h,
        'config:model-switch',
        { model: 'claude-opus-4-7', sessionId: 'ordinary-sess' },
      );
      expect(modelResult).toEqual({ model: 'claude-opus-4-7' });
      expect(h.sdkAdapter.setSessionModel).toHaveBeenCalledWith(
        'ordinary-sess',
        'claude-opus-4-7',
      );
      expect(h.modelSettings.selectedModel.set).toHaveBeenCalledWith(
        'claude-opus-4-7',
        'app',
      );

      const effortResult = await call<{ effort: string | undefined }>(
        h,
        'config:effort-set',
        { effort: 'high', sessionId: 'ordinary-sess' },
      );
      expect(effortResult).toEqual({ effort: 'high' });
      expect(h.sdkAdapter.setSessionEffort).toHaveBeenCalledWith(
        'ordinary-sess',
        'high',
      );
      expect(h.reasoningSettings.effort.set).toHaveBeenCalledWith(
        'high',
        'app',
      );
    });

    it('skips bot-owned active sessions when sessionId is omitted on config:autopilot-toggle', async () => {
      const h = makeHarness({
        botOwnershipGuard: makeBotGuard(['bot-sess-1']),
      });
      h.sdkAdapter.getActiveSessionIds.mockReturnValue([
        'bot-sess-1',
        'ordinary-sess',
      ] as unknown as ReturnType<SdkAgentAdapter['getActiveSessionIds']>);
      h.handlers.register();

      await call(h, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
      });

      expect(h.sdkAdapter.setSessionPermissionLevel).toHaveBeenCalledTimes(1);
      expect(h.sdkAdapter.setSessionPermissionLevel).toHaveBeenCalledWith(
        'ordinary-sess',
        'yolo',
        'live-only',
      );

      const hBotOnly = makeHarness({
        botOwnershipGuard: makeBotGuard(['bot-sess-1']),
      });
      hBotOnly.sdkAdapter.getActiveSessionIds.mockReturnValue([
        'bot-sess-1',
      ] as unknown as ReturnType<SdkAgentAdapter['getActiveSessionIds']>);
      hBotOnly.handlers.register();

      await call(hBotOnly, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
      });

      expect(
        hBotOnly.sdkAdapter.setSessionPermissionLevel,
      ).not.toHaveBeenCalled();
      expect(hBotOnly.configManager.set).toHaveBeenCalledWith(
        'autopilot.enabled',
        true,
      );
    });

    it('refuses a local config:autopilot-toggle that names a bot-owned session', async () => {
      const h = makeHarness({
        botOwnershipGuard: makeBotGuard(['bot-sess-1']),
      });
      h.handlers.register();

      const response = await runWithRpcSource({ kind: 'desktop' }, () =>
        h.rpcHandler.handleMessage({
          method: 'config:autopilot-toggle',
          params: {
            enabled: true,
            permissionLevel: 'yolo',
            sessionId: 'bot-sess-1',
          },
          correlationId: 'corr-local-autopilot-bot',
        }),
      );

      expect(response).toMatchObject({
        success: false,
        errorCode: 'BOT_SESSION_OWNED',
        error: BOT_SESSION_OWNED_MESSAGE,
      });
      expect(h.sdkAdapter.setSessionPermissionLevel).not.toHaveBeenCalled();
      expect(h.configManager.set).not.toHaveBeenCalled();
    });

    it('refuses an internal config:autopilot-toggle that names a bot-owned session', async () => {
      const h = makeHarness({
        botOwnershipGuard: makeBotGuard(['bot-sess-1']),
      });
      h.handlers.register();

      await expect(
        call(h, 'config:autopilot-toggle', {
          enabled: true,
          permissionLevel: 'yolo',
          sessionId: 'bot-sess-1',
        }),
      ).rejects.toThrow(BOT_SESSION_OWNED_MESSAGE);
      expect(h.sdkAdapter.setSessionPermissionLevel).not.toHaveBeenCalled();
      expect(h.configManager.set).not.toHaveBeenCalled();
    });

    it('refuses a remote config:autopilot-toggle that names a bot-owned session', async () => {
      const h = makeHarness({
        botOwnershipGuard: makeBotGuard(['bot-sess-1']),
      });
      h.handlers.register();

      const response = await runWithRpcSource(
        { kind: 'remote', deviceId: 'd', clientId: 'c' },
        () =>
          h.rpcHandler.handleMessage({
            method: 'config:autopilot-toggle',
            params: {
              enabled: true,
              permissionLevel: 'auto-edit',
              sessionId: 'bot-sess-1',
            },
            correlationId: 'corr-remote-autopilot-bot',
          }),
      );

      // The harness has no permission settings provider, so a request that
      // reached the transition guard would answer REMOTE_FORBIDDEN: the
      // ownership refusal comes first.
      expect(response).toMatchObject({
        success: false,
        errorCode: 'BOT_SESSION_OWNED',
        error: BOT_SESSION_OWNED_MESSAGE,
      });
      expect(h.sdkAdapter.setSessionPermissionLevel).not.toHaveBeenCalled();
      expect(h.configManager.set).not.toHaveBeenCalled();
    });
  });
});

describe('worker turn catalog and defaults', () => {
  const WORKSPACE = '/work/project';
  const SUPPORTED = [
    {
      value: 'default',
      resolvedModel: 'claude-opus-5-6',
      displayName: 'Default',
      description: '',
      supportsEffort: true,
      supportedEffortLevels: ['low', 'high', 'max'],
    },
    {
      value: 'opus',
      resolvedModel: 'claude-opus-5-6',
      displayName: 'Opus',
      description: '',
      supportsEffort: true,
      supportedEffortLevels: ['low', 'high', 'max'],
    },
    {
      value: 'haiku',
      resolvedModel: 'claude-haiku-4-5',
      displayName: 'Haiku',
      description: '',
    },
    { value: 'sonnet', displayName: 'Unnamed alias', description: '' },
  ];
  async function catalogHarness(
    saved = 'default',
    opts: Parameters<typeof makeHarness>[0] = {},
  ): Promise<Harness> {
    const h = makeHarness({
      scopeResolver: await scopedResolver(WORKSPACE, {
        authMethod: 'thirdParty',
        anthropicProviderId: 'openrouter',
        'provider.thirdParty.openrouter.selectedModel': saved,
      }),
      ...opts,
    });
    h.providerModels.resolveActiveProviderId.mockReturnValue('openrouter');
    h.modelResolver.resolve.mockImplementation(resolveTierFromEnv);
    h.sdkAdapter.getSupportedModels.mockResolvedValue(
      SUPPORTED as Awaited<ReturnType<SdkAgentAdapter['getSupportedModels']>>,
    );
    return h;
  }

  it('lists each real model once, with its reported efforts', async () => {
    const h = await catalogHarness();
    const catalog = await h.handlers.workerTurnCatalog(WORKSPACE);
    expect(catalog).toEqual({
      defaultModel: 'claude-opus-5-6',
      models: [
        {
          id: 'claude-opus-5-6',
          label: 'Opus',
          efforts: ['low', 'high', 'max'],
          defaultEffort: 'high',
        },
        {
          id: 'claude-haiku-4-5',
          label: 'Haiku',
          efforts: [],
          defaultEffort: null,
        },
      ],
    });
  });

  it('uses the saved effort where the model has it', async () => {
    const first = await (
      await catalogHarness('haiku', { reasoningEffort: 'max' })
    ).handlers.workerTurnCatalog(WORKSPACE);
    expect(first.defaultModel).toBe('claude-haiku-4-5');
    expect(first.models.map((model) => model.defaultEffort)).toEqual([
      'max',
      null,
    ]);
  });

  it('names no default when the saved model is not listed', async () => {
    const h = await catalogHarness('retired-model');
    const catalog = await h.handlers.workerTurnCatalog(WORKSPACE);
    expect(catalog.defaultModel).toBeNull();
  });

  it.each(['openai-codex', 'codex-api'])(
    'refuses the active %s workspace before querying SDK models',
    async (providerId) => {
      const h = await catalogHarness('default', {
        scopeResolver: await scopedResolver(WORKSPACE, {
          authMethod: 'thirdParty',
          anthropicProviderId: providerId,
        }),
      });
      h.providerModels.resolveActiveProviderId.mockReturnValue(providerId);
      await expect(
        h.handlers.workerTurnCatalog(WORKSPACE),
      ).rejects.toMatchObject({
        errorCode: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
      });
      expect(h.sdkAdapter.getSupportedModels).not.toHaveBeenCalled();
    },
  );

  it('refuses a workspace whose provider is not the active one', async () => {
    const h = await catalogHarness();
    h.providerModels.resolveActiveProviderId.mockReturnValue('anthropic');
    await expect(h.handlers.workerTurnCatalog(WORKSPACE)).rejects.toThrow(
      'not active',
    );
    expect(h.sdkAdapter.getSupportedModels).not.toHaveBeenCalled();
  });

  it('reads the level again on each call, and gives Ask when autopilot is off', () => {
    const h = makeHarness({
      configSeed: {
        'autopilot.enabled': true,
        'autopilot.permissionLevel': 'yolo',
      },
    });
    expect(h.handlers.effectivePermissionLevel()).toBe('yolo');
    void h.configManager.set('autopilot.enabled', false);
    expect(h.handlers.effectivePermissionLevel()).toBe('ask');
  });
});
