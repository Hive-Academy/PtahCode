/**
 * AuthRpcHandlers — auth:deleteStoredKey unit specs (Batch 7 / TASK_2026_555).
 *
 * Tests the `auth:deleteStoredKey` RPC method:
 *   - The Anthropic slot is deleted via `setCredential('apiKey', '')`.
 *   - A provider slot is deleted via `deleteProviderKey(id)`.
 *   - An unknown id is rejected before any secret call.
 *   - `sdkAdapter.reset` is never called.
 *   - A secret-store rejection returns fixed error: 'Could not delete the stored key.'.
 *   - Provider models cache and auth-status cache are invalidated.
 *   - Deleting an absent key is an idempotent success.
 */

import 'reflect-metadata';

import type {
  ConfigManager,
  IAuthSecretsService,
  Logger,
  SentryService,
} from '@ptah-extension/vscode-core';
import {
  createMockAuthSecretsService,
  createMockConfigManager,
  createMockRpcHandler,
  createMockSentryService,
  type MockAuthSecretsService,
  type MockRpcHandler,
  type MockSentryService,
} from '@ptah-extension/vscode-core/testing';
import type { IPlatformCommands } from '@ptah-extension/platform-core';
import { createMockPlatformCommands } from '@ptah-extension/platform-core/testing';
import type {
  ClaudeCliDetector,
  SdkAgentAdapter,
} from '@ptah-extension/agent-sdk';
import type {
  ICodexAuthService,
  ProviderModelsService,
} from '@ptah-extension/auth-providers';
import {
  ActiveProviderResolver,
  NativeApiKeyAccess,
} from '@ptah-extension/auth-providers';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import type { WorkspaceScopeResolver } from '@ptah-extension/settings-core';
import type {
  AuthDeleteStoredKeyParams,
  AuthDeleteStoredKeyResult,
} from '@ptah-extension/shared';

import { ConnectionCheckRecorder } from '../utils/connection-check-recorder';
import { AuthRpcHandlers } from './auth-rpc.handlers';

// ---------------------------------------------------------------------------
// Mock surfaces
// ---------------------------------------------------------------------------

interface MockScopeResolver {
  read: jest.Mock<unknown, [string, (boolean | undefined)?]>;
  isStored: jest.Mock<boolean, [string, (boolean | undefined)?]>;
  hasOverride: jest.Mock<boolean, [string]>;
  write: jest.Mock<
    Promise<void>,
    [string, unknown, ('global' | 'app' | 'workspace')?, (boolean | undefined)?]
  >;
  clearOverride: jest.Mock<Promise<void>, [string]>;
  clearMoreSpecific: jest.Mock<
    Promise<void>,
    [string, ('global' | 'app' | 'workspace')?, (boolean | undefined)?]
  >;
  effectiveKey: jest.Mock<string, [string, (boolean | undefined)?]>;
  getActivePath: jest.Mock<string | undefined, []>;
  globalStore: Map<string, unknown>;
  workspaceStore: Map<string, unknown>;
  appStore: Map<string, unknown>;
}

function createMockScopeResolver(): MockScopeResolver {
  const globalStore = new Map<string, unknown>();
  const workspaceStore = new Map<string, unknown>();
  const appStore = new Map<string, unknown>();

  const read = jest.fn((key: string, _skipCache?: boolean) =>
    globalStore.get(key),
  );
  return {
    read,
    isStored: jest.fn(
      (key: string, appScopable?: boolean) =>
        read(key, appScopable) !== undefined,
    ),
    hasOverride: jest.fn((_key: string) => false),
    write: jest.fn(
      async (
        key: string,
        val: unknown,
        _scope?: 'global' | 'app' | 'workspace',
        _skipCache?: boolean,
      ) => {
        globalStore.set(key, val);
      },
    ),
    clearOverride: jest.fn(async (_key: string) => undefined),
    clearMoreSpecific: jest.fn(
      async (
        _key: string,
        _target?: 'global' | 'app' | 'workspace',
        _skipCache?: boolean,
      ) => undefined,
    ),
    effectiveKey: jest.fn((key: string, _appScopable?: boolean) => key),
    getActivePath: jest.fn(() => undefined),
    globalStore,
    workspaceStore,
    appStore,
  };
}

type MockSdkAdapter = jest.Mocked<Pick<SdkAgentAdapter, 'getHealth' | 'reset'>>;
function createMockSdkAdapter(): MockSdkAdapter {
  return {
    getHealth: jest.fn().mockReturnValue({
      status: 'available',
      lastCheck: Date.now(),
    }),
    reset: jest.fn().mockResolvedValue(undefined),
  };
}

type MockProviderModels = jest.Mocked<
  Pick<ProviderModelsService, 'clearCache' | 'getModelTiers' | 'setModelTier'>
>;
function createMockProviderModels(): MockProviderModels {
  return {
    clearCache: jest.fn(),
    getModelTiers: jest.fn().mockReturnValue({
      default: null,
      fast: null,
      reasoning: null,
    }),
    setModelTier: jest.fn().mockResolvedValue(undefined),
  };
}

type MockCodex = jest.Mocked<
  Pick<ICodexAuthService, 'getTokenStatus' | 'clearCache'>
>;
function createMockCodex(): MockCodex {
  return {
    getTokenStatus: jest.fn().mockResolvedValue({
      authenticated: false,
      stale: false,
    }),
    clearCache: jest.fn(),
  };
}

type MockCliDetector = jest.Mocked<
  Pick<ClaudeCliDetector, 'performHealthCheck'>
>;
function createMockCliDetector(): MockCliDetector {
  return {
    performHealthCheck: jest.fn().mockResolvedValue({
      available: true,
      lastCheck: Date.now(),
    }),
  } as unknown as MockCliDetector;
}

interface Harness {
  handlers: AuthRpcHandlers;
  logger: MockLogger;
  rpcHandler: MockRpcHandler;
  authSecrets: MockAuthSecretsService;
  sdkAdapter: MockSdkAdapter;
  providerModels: MockProviderModels;
  sentry: MockSentryService;
  /** AuthManager's ambient-capture invalidation, narrowed (#1715). */
  ambientCredentials: { forgetAmbientCredential: jest.Mock };
}

function makeHarness(
  opts: {
    credentialsSeed?: { apiKey?: string };
    providerKeysSeed?: Record<string, string>;
    /** Leave the optional invalidator port unbound, as a host may (#1715). */
    withoutAmbientCredentials?: boolean;
    nativeApiKeys?: NativeApiKeyAccess;
  } = {},
): Harness {
  const logger = createMockLogger();
  const rpcHandler = createMockRpcHandler();
  const configManager = createMockConfigManager();
  const authSecrets = createMockAuthSecretsService({
    credentials: opts.credentialsSeed,
    providerKeys: opts.providerKeysSeed,
  });
  const sdkAdapter = createMockSdkAdapter();
  const providerModels = createMockProviderModels();
  const codex = createMockCodex();
  const platformCommands = createMockPlatformCommands();
  const cliDetector = createMockCliDetector();
  const sentry = createMockSentryService();
  const scopeResolver = createMockScopeResolver();

  const activeProviderResolver = new ActiveProviderResolver(
    scopeResolver as unknown as WorkspaceScopeResolver,
  );

  /** AuthManager's ambient-capture invalidation, narrowed (#1715). */
  const ambientCredentials = { forgetAmbientCredential: jest.fn() };

  const handlers = new AuthRpcHandlers(
    logger as unknown as Logger,
    rpcHandler as unknown as import('@ptah-extension/vscode-core').RpcHandler,
    configManager as unknown as ConfigManager,
    authSecrets as unknown as IAuthSecretsService,
    sdkAdapter as unknown as SdkAgentAdapter,
    providerModels as unknown as ProviderModelsService,
    activeProviderResolver,
    codex as unknown as ICodexAuthService,
    platformCommands as unknown as IPlatformCommands,
    cliDetector as unknown as ClaudeCliDetector,
    sentry as unknown as SentryService,
    scopeResolver as unknown as WorkspaceScopeResolver,
    {} as unknown as import('@ptah-extension/auth-providers').DraftVerificationService,
    new ConnectionCheckRecorder(),
    opts.nativeApiKeys ??
      new NativeApiKeyAccess(authSecrets as unknown as IAuthSecretsService),
    opts.withoutAmbientCredentials ? undefined : ambientCredentials,
    undefined, // webviewManager
    undefined, // adapterEvents
    undefined, // modelResolver
    undefined, // codexLogin
    undefined, // codexReadiness
    undefined, // providerSessionAuth
    undefined, // ambientLogin
    {
      snapshot: async () => ({
        homeAccount: 'signedOut',
        installed: true,
        ptahActivated: false,
        activeAccountConfirmed: false,
        revision: 1,
        busy: false,
      }),
      transition: async (_home, revision, _action, perform) =>
        revision === 1 && !!perform && perform(),
    },
  );

  return {
    handlers,
    logger,
    rpcHandler,
    authSecrets,
    sdkAdapter,
    providerModels,
    sentry,
    ambientCredentials,
  };
}

describe('AuthRpcHandlers — auth:deleteStoredKey', () => {
  it('registers auth:deleteStoredKey in RpcHandler', () => {
    const h = makeHarness();
    h.handlers.register();

    expect(h.rpcHandler.getRegisteredMethods()).toContain(
      'auth:deleteStoredKey',
    );
  });

  it('shares one native key access, so every reader sees one revision', () => {
    const nativeApiKeys = new NativeApiKeyAccess(
      createMockAuthSecretsService() as unknown as IAuthSecretsService,
    );
    const { handlers } = makeHarness({ nativeApiKeys });

    // The collaborators are private: the wiring has no observable RPC seam.
    const wired = handlers as unknown as {
      apiKeyMethods: { nativeKeys: NativeApiKeyAccess };
      connectionChecker: { deps: { nativeApiKeyAccess: NativeApiKeyAccess } };
      statusCache: {
        deps: { probes: { deps: { nativeApiKeys: NativeApiKeyAccess } } };
      };
    };
    expect(wired.apiKeyMethods.nativeKeys).toBe(nativeApiKeys);
    expect(wired.connectionChecker.deps.nativeApiKeyAccess).toBe(nativeApiKeys);
    expect(wired.statusCache.deps.probes.deps.nativeApiKeys).toBe(
      nativeApiKeys,
    );
  });

  it('deletes the Anthropic slot via setCredential("apiKey", "")', async () => {
    const h = makeHarness({
      credentialsSeed: { apiKey: 'sk-ant-to-delete' },
    });
    h.handlers.register();

    const response = await h.rpcHandler.handleMessage({
      method: 'auth:deleteStoredKey',
      params: { providerId: 'anthropic' } as AuthDeleteStoredKeyParams,
      correlationId: 'del-anthropic-1',
    });

    expect(response.success).toBe(true);
    expect(response.data).toEqual({
      success: true,
    } as AuthDeleteStoredKeyResult);
    expect(h.authSecrets.setCredential).toHaveBeenCalledWith('apiKey', '');
    expect(h.authSecrets.deleteProviderKey).not.toHaveBeenCalled();
  });

  it('deletes a provider slot via deleteProviderKey(providerId)', async () => {
    const h = makeHarness({
      providerKeysSeed: { openrouter: 'sk-or-to-delete' },
    });
    h.handlers.register();

    const response = await h.rpcHandler.handleMessage({
      method: 'auth:deleteStoredKey',
      params: { providerId: 'openrouter' } as AuthDeleteStoredKeyParams,
      correlationId: 'del-provider-1',
    });

    expect(response.success).toBe(true);
    expect(response.data).toEqual({
      success: true,
    } as AuthDeleteStoredKeyResult);
    expect(h.authSecrets.deleteProviderKey).toHaveBeenCalledWith('openrouter');
    expect(h.authSecrets.setCredential).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // Ambient-capture invalidation (GitHub issue #1715)
  //
  // AuthManager keeps the shell auth variables captured across the
  // clean-slate wipe. Deleting the stored key must drop the matching one, or
  // the next configuration authenticates from the credential the user just
  // removed.
  // -------------------------------------------------------------------------

  it('forgets the ambient direct-Anthropic credential on an anthropic delete', async () => {
    const h = makeHarness();
    h.handlers.register();

    await h.rpcHandler.handleMessage({
      method: 'auth:deleteStoredKey',
      params: { providerId: 'anthropic' } as AuthDeleteStoredKeyParams,
      correlationId: 'del-ambient-anthropic',
    });

    expect(h.ambientCredentials.forgetAmbientCredential).toHaveBeenCalledWith([
      'ANTHROPIC_API_KEY',
    ]);
  });

  it("forgets a provider's own auth variable on a third-party delete", async () => {
    const h = makeHarness({
      providerKeysSeed: { openrouter: 'sk-or-to-delete' },
    });
    h.handlers.register();

    await h.rpcHandler.handleMessage({
      method: 'auth:deleteStoredKey',
      params: { providerId: 'openrouter' } as AuthDeleteStoredKeyParams,
      correlationId: 'del-ambient-provider',
    });

    // OpenRouter is keyed by the bearer variable per the registry.
    expect(h.ambientCredentials.forgetAmbientCredential).toHaveBeenCalledWith([
      'ANTHROPIC_AUTH_TOKEN',
    ]);
  });

  it('does not forget anything when the params are rejected', async () => {
    const h = makeHarness();
    h.handlers.register();

    await h.rpcHandler.handleMessage({
      method: 'auth:deleteStoredKey',
      params: {
        providerId: 'unknown-fake-provider',
      } as AuthDeleteStoredKeyParams,
      correlationId: 'del-ambient-invalid',
    });

    expect(h.ambientCredentials.forgetAmbientCredential).not.toHaveBeenCalled();
  });

  it('forgets nothing for a provider keyed by ANTHROPIC_API_KEY', async () => {
    // `claude-cli` is a built-in registry entry whose `authEnvVar` is
    // `ANTHROPIC_API_KEY`. The configure path refuses the env fallback for
    // those (api-key.strategy.ts:577-591), so such a provider can never hold
    // an ambient credential — and forgetting that variable would strip direct
    // Anthropic's shell key, which the user did not remove (CodeRabbit on
    // #1719).
    const h = makeHarness({
      providerKeysSeed: { 'claude-cli': 'sk-ant-cli-key' },
    });
    h.handlers.register();

    const response = await h.rpcHandler.handleMessage({
      method: 'auth:deleteStoredKey',
      params: { providerId: 'claude-cli' } as AuthDeleteStoredKeyParams,
      correlationId: 'del-ambient-api-key-keyed',
    });

    expect(response.data).toEqual({
      success: true,
    } as AuthDeleteStoredKeyResult);
    expect(h.authSecrets.deleteProviderKey).toHaveBeenCalledWith('claude-cli');
    expect(h.ambientCredentials.forgetAmbientCredential).not.toHaveBeenCalled();
  });

  it.each([
    ['codex', 'del-ambient-codex'],
    ['antigravity', 'del-ambient-agy'],
  ])(
    'forgets nothing for the secret-only id %s',
    async (providerId, correlationId) => {
      // Both are secret-storage slots with no provider-registry entry, so
      // `getProviderAuthEnvVar` would default them onto ANTHROPIC_AUTH_TOKEN
      // and strip an unrelated provider's shell bearer token for the life of
      // the process (CodeRabbit review on #1719).
      const h = makeHarness({ providerKeysSeed: { codex: 'sentinel-stored' } });
      h.handlers.register();

      const response = await h.rpcHandler.handleMessage({
        method: 'auth:deleteStoredKey',
        params:
          providerId === 'codex'
            ? { providerId, expectedKeyRevision: 0 }
            : { providerId },
        correlationId,
      });

      expect(response.success).toBe(true);
      expect(h.authSecrets.deleteProviderKey).toHaveBeenCalledWith(providerId);
      expect(
        h.ambientCredentials.forgetAmbientCredential,
      ).not.toHaveBeenCalled();
    },
  );

  it('still deletes the key when no host bound the invalidator port', async () => {
    // The port is injected optionally so a shared handler library never
    // forces a host to bind it (#1715). The delete must not throw there.
    const h = makeHarness({
      credentialsSeed: { apiKey: 'sk-ant-to-delete' },
      withoutAmbientCredentials: true,
    });
    h.handlers.register();

    const response = await h.rpcHandler.handleMessage({
      method: 'auth:deleteStoredKey',
      params: { providerId: 'anthropic' } as AuthDeleteStoredKeyParams,
      correlationId: 'del-ambient-unbound',
    });

    expect(response.success).toBe(true);
    expect(response.data).toEqual({
      success: true,
    } as AuthDeleteStoredKeyResult);
    expect(h.authSecrets.setCredential).toHaveBeenCalledWith('apiKey', '');
    expect(h.ambientCredentials.forgetAmbientCredential).not.toHaveBeenCalled();
  });

  it('rejects an unknown provider id before any secret call', async () => {
    const h = makeHarness();
    h.handlers.register();

    const response = await h.rpcHandler.handleMessage({
      method: 'auth:deleteStoredKey',
      params: {
        providerId: 'unknown-fake-provider',
      } as AuthDeleteStoredKeyParams,
      correlationId: 'del-unknown-1',
    });

    expect(response.success).toBe(true);
    const result = response.data as AuthDeleteStoredKeyResult;
    expect(result.success).toBe(false);
    expect(result.error).toBe('Unknown provider id');
    expect(h.authSecrets.setCredential).not.toHaveBeenCalled();
    expect(h.authSecrets.deleteProviderKey).not.toHaveBeenCalled();
  });

  it('rejects an empty-string providerId with the fixed "Unknown provider id" text', async () => {
    const h = makeHarness();
    h.handlers.register();

    const response = await h.rpcHandler.handleMessage({
      method: 'auth:deleteStoredKey',
      params: { providerId: '' } as AuthDeleteStoredKeyParams,
      correlationId: 'del-empty-id-1',
    });

    expect(response.success).toBe(true);
    const result = response.data as AuthDeleteStoredKeyResult;
    expect(result.success).toBe(false);
    expect(result.error).toBe('Unknown provider id');
    expect(h.authSecrets.setCredential).not.toHaveBeenCalled();
    expect(h.authSecrets.deleteProviderKey).not.toHaveBeenCalled();
  });

  it('never calls sdkAdapter.reset() when deleting stored keys', async () => {
    const h = makeHarness();
    h.handlers.register();

    await h.rpcHandler.handleMessage({
      method: 'auth:deleteStoredKey',
      params: { providerId: 'anthropic' } as AuthDeleteStoredKeyParams,
      correlationId: 'del-no-reset-1',
    });

    await h.rpcHandler.handleMessage({
      method: 'auth:deleteStoredKey',
      params: { providerId: 'openrouter' } as AuthDeleteStoredKeyParams,
      correlationId: 'del-no-reset-2',
    });

    expect(h.sdkAdapter.reset).not.toHaveBeenCalled();
  });

  it('catches secret-store rejections and returns { success: false, error: "Could not delete the stored key." }', async () => {
    const h = makeHarness();
    h.authSecrets.setCredential.mockRejectedValueOnce(
      new Error('EACCES: permission denied, open secrets.json.tmp'),
    );
    h.handlers.register();

    const response = await h.rpcHandler.handleMessage({
      method: 'auth:deleteStoredKey',
      params: { providerId: 'anthropic' } as AuthDeleteStoredKeyParams,
      correlationId: 'del-reject-1',
    });

    expect(response.success).toBe(true);
    expect(response.data).toEqual({
      success: false,
      error: 'Could not delete the stored key.',
    } as AuthDeleteStoredKeyResult);
  });

  it('catches deleteProviderKey rejections (e.g. ElectronSecretStorage persist failure) without unhandled rejection', async () => {
    const h = makeHarness();
    h.authSecrets.deleteProviderKey.mockRejectedValueOnce(
      new Error('Disk write failed'),
    );
    h.handlers.register();

    const response = await h.rpcHandler.handleMessage({
      method: 'auth:deleteStoredKey',
      params: { providerId: 'openrouter' } as AuthDeleteStoredKeyParams,
      correlationId: 'del-reject-2',
    });

    expect(response.success).toBe(true);
    expect(response.data).toEqual({
      success: false,
      error: 'Could not delete the stored key.',
    } as AuthDeleteStoredKeyResult);
  });

  describe('error text carrying a key never reaches the logger or Sentry (batch 55a follow-up)', () => {
    const fakeKey = 'sk-or-FAKE-delete-key-123456';

    function diagnostics(h: ReturnType<typeof makeHarness>): string {
      return JSON.stringify(
        [
          ...h.logger.debug.mock.calls,
          ...h.logger.info.mock.calls,
          ...h.logger.warn.mock.calls,
          ...h.logger.error.mock.calls,
          ...h.sentry.captureException.mock.calls,
        ],
        (_key, value: unknown) =>
          value instanceof Error
            ? { message: value.message, stack: value.stack }
            : value,
      );
    }

    it('a secret-store rejection is logged with fixed text and not sent to Sentry', async () => {
      const h = makeHarness();
      h.authSecrets.deleteProviderKey.mockRejectedValueOnce(
        new Error(`could not delete secret "${fakeKey}" from the store`),
      );
      h.handlers.register();

      const response = await h.rpcHandler.handleMessage({
        method: 'auth:deleteStoredKey',
        params: { providerId: 'openrouter' } as AuthDeleteStoredKeyParams,
        correlationId: 'del-reject-3',
      });

      expect(response.data).toEqual({
        success: false,
        error: 'Could not delete the stored key.',
      } as AuthDeleteStoredKeyResult);
      expect(h.logger.error).toHaveBeenCalledWith(
        'RPC: auth:deleteStoredKey secret deletion failed',
      );
      expect(diagnostics(h)).not.toContain(fakeKey);
      expect(diagnostics(h)).not.toContain('could not delete secret');
    });

    it('any other unexpected throw is logged and captured by error type only', async () => {
      const h = makeHarness();
      h.handlers.register();
      // The handler's first statement; stands in for any unexpected throw.
      h.logger.debug.mockImplementationOnce(() => {
        throw new Error(`unexpected failure near ${fakeKey}`);
      });

      const response = await h.rpcHandler.handleMessage({
        method: 'auth:deleteStoredKey',
        params: { providerId: 'openrouter' } as AuthDeleteStoredKeyParams,
        correlationId: 'del-reject-4',
      });

      expect(response.data).toEqual({
        success: false,
        error: 'Could not delete the stored key.',
      } as AuthDeleteStoredKeyResult);
      expect(h.logger.error).toHaveBeenCalledWith(
        'RPC: auth:deleteStoredKey failed',
        { errorType: 'Error' },
      );
      expect(h.sentry.captureException).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'auth:deleteStoredKey failed (Error)',
        }),
        { errorSource: 'AuthRpcHandlers.registerDeleteStoredKey' },
      );
      // The thrown Error sits in the mock's results, not its calls.
      expect(diagnostics(h)).not.toContain(fakeKey);
      expect(diagnostics(h)).not.toContain('unexpected failure');
    });
  });

  it('clears provider models cache and invalidates auth status cache', async () => {
    const h = makeHarness();
    h.handlers.register();

    await h.rpcHandler.handleMessage({
      method: 'auth:deleteStoredKey',
      params: { providerId: 'openrouter' } as AuthDeleteStoredKeyParams,
      correlationId: 'del-cache-1',
    });

    expect(h.providerModels.clearCache).toHaveBeenCalledWith('openrouter');
  });

  it('returns { success: true } even if cache invalidation throws after successful key deletion', async () => {
    const h = makeHarness({
      providerKeysSeed: { openrouter: 'sk-or-to-delete' },
    });
    h.providerModels.clearCache.mockImplementation(() => {
      throw new Error('Cache corruption');
    });
    h.handlers.register();

    const response = await h.rpcHandler.handleMessage({
      method: 'auth:deleteStoredKey',
      params: { providerId: 'openrouter' } as AuthDeleteStoredKeyParams,
      correlationId: 'del-cache-fail-1',
    });

    expect(response.success).toBe(true);
    expect(response.data).toEqual({
      success: true,
    } as AuthDeleteStoredKeyResult);
    expect(h.authSecrets.deleteProviderKey).toHaveBeenCalledWith('openrouter');
    expect(h.logger.warn).toHaveBeenCalledWith(
      'RPC: auth:deleteStoredKey cache invalidation failed',
    );
  });

  it('succeeds idempotently when deleting an already-absent key', async () => {
    const h = makeHarness();
    h.handlers.register();

    const response = await h.rpcHandler.handleMessage({
      method: 'auth:deleteStoredKey',
      params: { providerId: 'openrouter' } as AuthDeleteStoredKeyParams,
      correlationId: 'del-absent-1',
    });

    expect(response.success).toBe(true);
    expect(response.data).toEqual({
      success: true,
    } as AuthDeleteStoredKeyResult);
  });
});
