/**
 * AuthManager — unit specs.
 *
 * The AuthManager is a thin orchestrator: it does NOT contain auth logic.
 * Tests here focus on the orchestration contract documented in the source
 * header:
 *   1. Concurrency guard — one configure call in flight at a time.
 *   2. Clean-slate wipe of auth env vars before every reconfiguration.
 *   3. Strategy selection via resolveStrategy(legacyMethod, provider).
 *   4. Delegation to the resolved strategy's configure() method.
 *   5. Active-strategy tracking for later teardown.
 *   6. Legacy method normalization ('openrouter' → 'thirdParty').
 *
 * No DI container is used — each IAuthStrategy is injected as a jest.Mocked
 * stub via the constructor, matching the pattern in
 * `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.spec.ts`.
 *
 * Source-under-test:
 *   `libs/backend/agent-sdk/src/lib/helpers/auth-manager.ts`
 */

import 'reflect-metadata';

import type { Logger } from '@ptah-extension/vscode-core';
import type {
  AuthEnv,
  ProviderAmbientClaudeStatus,
} from '@ptah-extension/shared';
import type { WorkspaceScopeResolver } from '@ptah-extension/settings-core';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';

import { SdkError } from '@ptah-extension/agent-sdk';
import { AuthManager } from './auth-manager';
import { ActiveProviderResolver } from './active-provider-resolver';
import { ActiveAuthEnvStore } from './active-auth-env-store';
import type {
  AuthOperationContext,
  IAuthStrategy,
  AuthConfigureContext,
  AuthConfigureResult,
} from '../auth/auth-strategy.types';
import type { ProviderModelsService } from '../provider-models.service';

// ---------------------------------------------------------------------------
// Typed mock helpers
// ---------------------------------------------------------------------------

/**
 * `WorkspaceScopeResolver` is the single source AuthManager reads
 * `anthropicProviderId` from. Only `read` is exercised here; the stub returns
 * whatever provider id the test seeds (undefined → AuthManager falls back to
 * DEFAULT_PROVIDER_ID).
 */
type MockScopeResolver = {
  read: jest.Mock<unknown, [string]>;
  isStored: (key: string) => boolean;
};

function createMockScopeResolver(
  values: Record<string, unknown> = {},
): MockScopeResolver {
  const read = jest.fn((key: string) => values[key]);
  // A key is stored when `read` (including a later mockImplementation)
  // returns a value for it.
  return { read, isStored: (key: string) => read(key) !== undefined };
}

function asResolver(mock: MockScopeResolver): WorkspaceScopeResolver {
  return mock as unknown as WorkspaceScopeResolver;
}

function asLogger(mock: MockLogger): Logger {
  return mock as unknown as Logger;
}

/** jest.Mocked<IAuthStrategy> factory with a configurable name. */
function createMockStrategy(name: string): jest.Mocked<IAuthStrategy> {
  return {
    name,
    configure: jest.fn<Promise<AuthConfigureResult>, [AuthConfigureContext]>(),
    teardown: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
  };
}

/**
 * Build a ProviderModelsService stub that only exposes `clearAllTierEnvVars`
 * — the single method AuthManager invokes on it. A full jest.Mocked of the
 * real class is unnecessary and noisy; this keeps the spec honest about what
 * it actually depends on.
 */
function createMockProviderModels(): jest.Mocked<
  Pick<ProviderModelsService, 'clearAllTierEnvVars'>
> {
  return {
    clearAllTierEnvVars: jest.fn<void, []>(),
  };
}

interface ManagerHarness {
  manager: AuthManager;
  /** The stored credential lookup (`authSecrets.getCredential`). */
  getCredential: jest.Mock<Promise<string | undefined>, [string]>;
  /** The ambient Claude CLI login read. */
  ambientRead: jest.Mock<Promise<ProviderAmbientClaudeStatus>, []>;
  logger: MockLogger;
  scopeResolver: MockScopeResolver;
  providerModels: jest.Mocked<
    Pick<ProviderModelsService, 'clearAllTierEnvVars'>
  >;
  authEnv: AuthEnv;
  /** The real active-view store AuthManager publishes to. */
  activeView: ActiveAuthEnvStore;
  strategies: {
    apiKey: jest.Mocked<IAuthStrategy>;
    oauthProxy: jest.Mocked<IAuthStrategy>;
    localNative: jest.Mocked<IAuthStrategy>;
    localProxy: jest.Mocked<IAuthStrategy>;
    cli: jest.Mocked<IAuthStrategy>;
  };
}

function makeManager(
  options: {
    config?: Record<string, unknown>;
    /** The Anthropic API key in SecretStorage. */
    storedApiKey?: string;
    /** What the ambient Claude CLI login reader answers (default signed-out). */
    ambientState?: 'connected' | 'signed-out';
  } = {},
): ManagerHarness {
  const logger = createMockLogger();
  const scopeResolver = createMockScopeResolver(options.config);
  const providerModels = createMockProviderModels();
  const authEnv: AuthEnv = {};
  const activeView = new ActiveAuthEnvStore();

  const strategies = {
    apiKey: createMockStrategy('ApiKeyStrategy'),
    oauthProxy: createMockStrategy('OAuthProxyStrategy'),
    localNative: createMockStrategy('LocalNativeStrategy'),
    localProxy: createMockStrategy('LocalProxyStrategy'),
    cli: createMockStrategy('CliStrategy'),
  };

  const activeProviderResolver = new ActiveProviderResolver(
    asResolver(scopeResolver),
  );

  const getCredential = jest.fn(async (type: string) =>
    type === 'apiKey' ? options.storedApiKey : undefined,
  );
  const ambientRead = jest.fn(
    async (): Promise<ProviderAmbientClaudeStatus> => ({
      state: options.ambientState ?? 'signed-out',
      checkedAt: '2026-10-29T00:00:00.000Z',
    }),
  );

  const manager = new AuthManager(
    asLogger(logger),
    providerModels as unknown as ProviderModelsService,
    authEnv,
    strategies.apiKey,
    strategies.oauthProxy,
    strategies.localNative,
    strategies.localProxy,
    strategies.cli,
    activeProviderResolver,
    { getCredential },
    { read: ambientRead },
    undefined,
    activeView,
  );

  return {
    manager,
    getCredential,
    ambientRead,
    logger,
    scopeResolver,
    providerModels,
    authEnv,
    activeView,
    strategies,
  };
}

/** Resolve with a delay so two concurrent calls can be observed overlapping. */
function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('AuthManager', () => {
  // Preserve and restore process.env — clean-slate tests mutate it directly.
  const originalEnv = { ...process.env };

  beforeEach(() => {
    for (const key of [
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_BASE_URL',
      'ANTHROPIC_AUTH_TOKEN',
    ]) {
      delete process.env[key];
    }
  });

  afterEach(() => {
    // Restore env in case any test leaked a key.
    for (const key of [
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_BASE_URL',
      'ANTHROPIC_AUTH_TOKEN',
    ]) {
      delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
    jest.clearAllMocks();
  });

  // -------------------------------------------------------------------------
  // Strategy selection
  // -------------------------------------------------------------------------

  describe('configured identity', () => {
    it('reports the provider of the last successful configuration, and null after a failed one or a clear', async () => {
      const { manager, strategies } = makeManager();
      expect(manager.getConfiguredAuth()).toBeNull();

      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
      });
      await manager.configureAuthentication('apiKey');
      expect(manager.getConfiguredAuth()).toEqual({
        authMethod: 'apiKey',
        providerId: 'anthropic',
      });

      strategies.cli.configure.mockResolvedValueOnce({
        configured: false,
        details: [],
        errorMessage: 'not logged in',
      });
      await manager.configureAuthentication('claudeCli');
      expect(manager.getConfiguredAuth()).toBeNull();

      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
      });
      await manager.configureAuthentication('apiKey');
      manager.clearAuthentication();
      expect(manager.getConfiguredAuth()).toBeNull();
    });
  });

  describe('strategy selection', () => {
    it("routes 'apiKey' to the api-key strategy with anthropic provider id", async () => {
      const { manager, strategies } = makeManager();
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: ['API key from SecretStorage'],
      });

      await manager.configureAuthentication('apiKey');

      expect(strategies.apiKey.configure).toHaveBeenCalledTimes(1);
      const ctx = strategies.apiKey.configure.mock.calls[0][0];
      expect(ctx.providerId).toBe('anthropic');
      expect(ctx.authEnv).toBeDefined();
      // All other strategies sit idle.
      expect(strategies.oauthProxy.configure).not.toHaveBeenCalled();
      expect(strategies.cli.configure).not.toHaveBeenCalled();
      expect(strategies.localNative.configure).not.toHaveBeenCalled();
      expect(strategies.localProxy.configure).not.toHaveBeenCalled();
    });

    it("routes 'claudeCli' to the cli strategy with anthropic provider id", async () => {
      const { manager, strategies } = makeManager();
      strategies.cli.configure.mockResolvedValueOnce({
        configured: true,
        details: ['Claude CLI v1.0.0'],
      });

      await manager.configureAuthentication('claudeCli');

      expect(strategies.cli.configure).toHaveBeenCalledTimes(1);
      expect(strategies.cli.configure.mock.calls[0][0].providerId).toBe(
        'anthropic',
      );
      expect(strategies.apiKey.configure).not.toHaveBeenCalled();
    });

    it("routes 'thirdParty' with configured openrouter provider to api-key strategy", async () => {
      // OpenRouter is registered in ANTHROPIC_PROVIDERS; resolveStrategy
      // returns 'api-key' for it (authType=apiKey + requiresProxy:true falls
      // through to the api-key route; ApiKeyStrategy runs the proxy internally).
      const { manager, strategies } = makeManager({
        config: { anthropicProviderId: 'openrouter' },
      });
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: ['OpenRouter API key'],
      });

      await manager.configureAuthentication('thirdParty');

      expect(strategies.apiKey.configure).toHaveBeenCalledTimes(1);
      expect(strategies.apiKey.configure.mock.calls[0][0].providerId).toBe(
        'openrouter',
      );
    });

    it("routes 'thirdParty' with configured sakana provider to api-key strategy", async () => {
      // Sakana is apiKey + requiresProxy:true; resolveStrategy still returns
      // 'api-key' (the fallback covers apiKey+proxy) — the ApiKeyStrategy
      // starts the translation proxy internally, no separate route needed.
      const { manager, strategies } = makeManager({
        config: { anthropicProviderId: 'sakana' },
      });
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: ['Sakana (Fugu) API key'],
      });

      await manager.configureAuthentication('thirdParty');

      expect(strategies.apiKey.configure).toHaveBeenCalledTimes(1);
      expect(strategies.apiKey.configure.mock.calls[0][0].providerId).toBe(
        'sakana',
      );
      // Proxy strategies must NOT be engaged for Sakana — it routes api-key.
      expect(strategies.oauthProxy.configure).not.toHaveBeenCalled();
      expect(strategies.localProxy.configure).not.toHaveBeenCalled();
    });

    /**
     * TASK_2026_172 Issue 1 — the Claude Subscription tile.
     *
     * The tile persists `authMethod: 'thirdParty'` + `anthropicProviderId:
     * 'claude-cli'`. Its registry entry is `authType: 'none'` with no proxy,
     * which is byte-identical to Ollama's — so before the `nativeAuth`
     * short-circuit it landed on LocalNativeStrategy, which probes an Ollama
     * daemon on 127.0.0.1:11434 and then overwrites `ANTHROPIC_BASE_URL` with
     * `''` plus an Ollama placeholder token, destroying the ambient `~/.claude`
     * login the tile exists to use.
     */
    it("routes 'thirdParty' + claude-cli to the CLI strategy — never local-native", async () => {
      const { manager, strategies } = makeManager({
        config: { anthropicProviderId: 'claude-cli' },
      });
      strategies.cli.configure.mockResolvedValueOnce({
        configured: true,
        details: ['Claude CLI v2.0.0 (credentials managed by CLI)'],
      });

      await manager.configureAuthentication('thirdParty');

      expect(strategies.cli.configure).toHaveBeenCalledTimes(1);
      expect(strategies.cli.configure.mock.calls[0][0].providerId).toBe(
        'claude-cli',
      );
      // The regression: no Ollama probe, no proxy, no API key lookup.
      expect(strategies.localNative.configure).not.toHaveBeenCalled();
      expect(strategies.localProxy.configure).not.toHaveBeenCalled();
      expect(strategies.oauthProxy.configure).not.toHaveBeenCalled();
      expect(strategies.apiKey.configure).not.toHaveBeenCalled();
    });

    it('leaves ANTHROPIC_BASE_URL and the auth token untouched for the claude-cli tile', async () => {
      const { manager, strategies, authEnv } = makeManager({
        config: { anthropicProviderId: 'claude-cli' },
      });
      // CliStrategy writes nothing to authEnv — assert the orchestrator does
      // not inject anything either, so the SDK keeps its default credential
      // chain (`~/.claude`).
      strategies.cli.configure.mockImplementationOnce(async () => ({
        configured: true,
        details: [],
      }));

      await manager.configureAuthentication('thirdParty');

      expect(authEnv.ANTHROPIC_BASE_URL).toBeUndefined();
      expect(authEnv.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
      expect(authEnv.ANTHROPIC_API_KEY).toBeUndefined();
      expect(process.env['ANTHROPIC_BASE_URL']).toBeUndefined();
      expect(process.env['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
    });

    it("routes 'thirdParty' + ollama to local-native — the claude-cli fix must not move local providers", async () => {
      const { manager, strategies } = makeManager({
        config: { anthropicProviderId: 'ollama' },
      });
      strategies.localNative.configure.mockResolvedValueOnce({
        configured: true,
        details: ['Ollama (Anthropic-native at http://127.0.0.1:11434)'],
      });

      await manager.configureAuthentication('thirdParty');

      expect(strategies.localNative.configure).toHaveBeenCalledTimes(1);
      expect(strategies.localNative.configure.mock.calls[0][0].providerId).toBe(
        'ollama',
      );
      expect(strategies.cli.configure).not.toHaveBeenCalled();
    });

    it("routes 'thirdParty' + ollama-cloud to local-native (keyless signin path preserved)", async () => {
      const { manager, strategies } = makeManager({
        config: { anthropicProviderId: 'ollama-cloud' },
      });
      strategies.localNative.configure.mockResolvedValueOnce({
        configured: true,
        details: ['Ollama Cloud'],
      });

      await manager.configureAuthentication('thirdParty');

      expect(strategies.localNative.configure.mock.calls[0][0].providerId).toBe(
        'ollama-cloud',
      );
      expect(strategies.cli.configure).not.toHaveBeenCalled();
    });

    it("routes 'thirdParty' + lm-studio to local-proxy", async () => {
      const { manager, strategies } = makeManager({
        config: { anthropicProviderId: 'lm-studio' },
      });
      strategies.localProxy.configure.mockResolvedValueOnce({
        configured: true,
        details: ['LM Studio via translation proxy'],
      });

      await manager.configureAuthentication('thirdParty');

      expect(strategies.localProxy.configure.mock.calls[0][0].providerId).toBe(
        'lm-studio',
      );
      expect(strategies.cli.configure).not.toHaveBeenCalled();
    });

    it.each(['openai-codex'])(
      "routes 'thirdParty' + %s to oauth-proxy",
      async (providerId) => {
        const { manager, strategies } = makeManager({
          config: { anthropicProviderId: providerId },
        });
        strategies.oauthProxy.configure.mockResolvedValueOnce({
          configured: true,
          details: [],
        });

        await manager.configureAuthentication('thirdParty');

        expect(
          strategies.oauthProxy.configure.mock.calls[0][0].providerId,
        ).toBe(providerId);
        expect(strategies.cli.configure).not.toHaveBeenCalled();
      },
    );

    it.each(['z-ai', 'requesty'])(
      "routes 'thirdParty' + %s to api-key",
      async (providerId) => {
        const { manager, strategies } = makeManager({
          config: { anthropicProviderId: providerId },
        });
        strategies.apiKey.configure.mockResolvedValueOnce({
          configured: true,
          details: [],
        });

        await manager.configureAuthentication('thirdParty');

        expect(strategies.apiKey.configure.mock.calls[0][0].providerId).toBe(
          providerId,
        );
        expect(strategies.cli.configure).not.toHaveBeenCalled();
      },
    );

    it("defaults to the registry default provider when 'thirdParty' has no configured id", async () => {
      const { manager, strategies, scopeResolver } = makeManager();
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
      });

      await manager.configureAuthentication('thirdParty');

      // DEFAULT_PROVIDER_ID is 'openrouter' in the registry.
      expect(strategies.apiKey.configure).toHaveBeenCalledTimes(1);
      expect(strategies.apiKey.configure.mock.calls[0][0].providerId).toBe(
        'openrouter',
      );
      // Lookup went through the workspace scope resolver, not ConfigManager.
      expect(scopeResolver.read).toHaveBeenCalledWith(
        'anthropicProviderId',
        true,
      );
    });

    it('resolves the folder-scoped provider id from the workspace scope resolver', async () => {
      // The resolver returns the active folder's override; AuthManager must
      // route 'thirdParty' to that provider, not the global default.
      const { manager, strategies, scopeResolver } = makeManager({
        config: { anthropicProviderId: 'openrouter' },
      });
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
      });

      await manager.configureAuthentication('thirdParty');

      expect(scopeResolver.read).toHaveBeenCalledWith(
        'anthropicProviderId',
        true,
      );
      expect(strategies.apiKey.configure.mock.calls[0][0].providerId).toBe(
        'openrouter',
      );
    });

    it("normalizes legacy 'openrouter' auth method to 'thirdParty'", async () => {
      const { manager, strategies, logger } = makeManager({
        config: { anthropicProviderId: 'openrouter' },
      });
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
      });

      await manager.configureAuthentication('openrouter');

      expect(strategies.apiKey.configure).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("Normalized auth method 'openrouter'"),
      );
    });

    it('self-resolves the scoped authMethod when called with no argument', async () => {
      const { manager, strategies } = makeManager({
        config: { authMethod: 'thirdParty', anthropicProviderId: 'openrouter' },
      });
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
      });

      await manager.configureAuthentication();

      expect(strategies.apiKey.configure).toHaveBeenCalledTimes(1);
      expect(strategies.apiKey.configure.mock.calls[0][0].providerId).toBe(
        'openrouter',
      );
      expect(strategies.cli.configure).not.toHaveBeenCalled();
    });

    it('self-resolves a scoped claudeCli authMethod when called with no argument', async () => {
      const { manager, strategies } = makeManager({
        config: { authMethod: 'claudeCli' },
      });
      strategies.cli.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
      });

      await manager.configureAuthentication();

      expect(strategies.cli.configure).toHaveBeenCalledTimes(1);
      expect(strategies.apiKey.configure).not.toHaveBeenCalled();
    });

    describe('default when no authMethod is configured', () => {
      const configured = { configured: true, details: [] };

      it('configures the connected Claude CLI login when no API key exists', async () => {
        const { manager, strategies, ambientRead } = makeManager({
          ambientState: 'connected',
        });
        strategies.cli.configure.mockResolvedValueOnce(configured);

        const result = await manager.configureAuthentication();

        expect(result.configured).toBe(true);
        expect(strategies.cli.configure).toHaveBeenCalledTimes(1);
        expect(strategies.apiKey.configure).not.toHaveBeenCalled();
        // With no key the login is the default; it is never read.
        expect(ambientRead).not.toHaveBeenCalled();
        // The synchronous readers (adapter, model service) agree.
        expect(manager.resolveActiveAuth()).toEqual({
          authMethod: 'claudeCli',
          providerId: 'anthropic',
        });
      });

      it('resolveActiveAuthWithDefault applies the default without configuring', async () => {
        const { manager, strategies, ambientRead } = makeManager({
          ambientState: 'connected',
        });

        await expect(manager.resolveActiveAuthWithDefault()).resolves.toEqual({
          authMethod: 'claudeCli',
          providerId: 'anthropic',
        });
        expect(ambientRead).not.toHaveBeenCalled();
        expect(strategies.cli.configure).not.toHaveBeenCalled();
        expect(strategies.apiKey.configure).not.toHaveBeenCalled();
      });

      it('treats an unknown stored spelling like a missing one', async () => {
        const { manager, strategies } = makeManager({
          config: { authMethod: 'garbage' },
          ambientState: 'connected',
        });
        strategies.cli.configure.mockResolvedValueOnce(configured);

        await manager.configureAuthentication();

        expect(strategies.cli.configure).toHaveBeenCalledTimes(1);
      });

      it('keeps the API key when one is stored and the login is signed out', async () => {
        const { manager, strategies } = makeManager({
          storedApiKey: 'test-stored-key',
          ambientState: 'signed-out',
        });
        strategies.apiKey.configure.mockResolvedValueOnce(configured);

        await manager.configureAuthentication();

        expect(strategies.apiKey.configure).toHaveBeenCalledTimes(1);
        expect(strategies.cli.configure).not.toHaveBeenCalled();
        expect(manager.resolveActiveAuth().authMethod).toBe('apiKey');
      });

      it('prefers a connected login over a stored API key', async () => {
        const { manager, strategies } = makeManager({
          storedApiKey: 'test-stored-key',
          ambientState: 'connected',
        });
        strategies.cli.configure.mockResolvedValueOnce(configured);

        await manager.configureAuthentication();

        expect(strategies.cli.configure).toHaveBeenCalledTimes(1);
        expect(strategies.apiKey.configure).not.toHaveBeenCalled();
        expect(manager.resolveActiveAuth().authMethod).toBe('claudeCli');
      });

      it('keeps the API key when ANTHROPIC_API_KEY is set and the login is signed out', async () => {
        process.env['ANTHROPIC_API_KEY'] = 'test-env-key';
        const { manager, strategies } = makeManager({
          ambientState: 'signed-out',
        });
        strategies.apiKey.configure.mockResolvedValueOnce(configured);

        await manager.configureAuthentication();

        expect(strategies.apiKey.configure).toHaveBeenCalledTimes(1);
      });

      it('keeps an explicit apiKey with no key and a connected login', async () => {
        const { manager, strategies, getCredential, ambientRead } = makeManager(
          {
            config: { authMethod: 'apiKey' },
            ambientState: 'connected',
          },
        );
        strategies.apiKey.configure.mockResolvedValueOnce({
          configured: false,
          details: [],
        });

        await manager.configureAuthentication();

        expect(strategies.apiKey.configure).toHaveBeenCalledTimes(1);
        expect(strategies.cli.configure).not.toHaveBeenCalled();
        expect(getCredential).not.toHaveBeenCalled();
        expect(ambientRead).not.toHaveBeenCalled();
        expect(manager.resolveActiveAuth().authMethod).toBe('apiKey');
      });

      it('stays on claudeCli when no key exists and the login is signed out', async () => {
        const { manager, strategies } = makeManager({
          ambientState: 'signed-out',
        });
        strategies.cli.configure.mockResolvedValueOnce({
          configured: false,
          details: [],
        });

        await manager.configureAuthentication();

        expect(strategies.cli.configure).toHaveBeenCalledTimes(1);
        expect(strategies.apiKey.configure).not.toHaveBeenCalled();
      });
    });

    it('falls back to claudeCli when the raw method is unknown', async () => {
      const { manager, strategies, logger } = makeManager();
      strategies.cli.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
      });

      await manager.configureAuthentication('totally-unknown-method');

      expect(strategies.cli.configure).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("→ 'claudeCli'"),
      );
    });
  });

  // -------------------------------------------------------------------------
  // Clean slate + delegation contract
  // -------------------------------------------------------------------------

  describe('clean slate and delegation', () => {
    it('clears auth env vars and tier env vars on every configure call', async () => {
      const { manager, strategies, providerModels, authEnv } = makeManager();
      // Pre-seed both the shared AuthEnv and process.env so we can observe
      // the wipe.
      authEnv.ANTHROPIC_API_KEY = 'leftover';
      authEnv.ANTHROPIC_BASE_URL = 'https://stale.example.com';
      authEnv.ANTHROPIC_AUTH_TOKEN = 'stale-token';
      process.env['ANTHROPIC_API_KEY'] = 'leftover';
      process.env['ANTHROPIC_BASE_URL'] = 'https://stale.example.com';
      process.env['ANTHROPIC_AUTH_TOKEN'] = 'stale-token';

      strategies.apiKey.configure.mockImplementationOnce(
        async (ctx): Promise<AuthConfigureResult> => {
          // When the strategy runs, the shared AuthEnv must already be blank.
          expect(ctx.authEnv.ANTHROPIC_API_KEY).toBeUndefined();
          expect(ctx.authEnv.ANTHROPIC_BASE_URL).toBeUndefined();
          expect(ctx.authEnv.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
          expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined();
          return { configured: true, details: [] };
        },
      );

      await manager.configureAuthentication('apiKey');

      // Tier env vars wiped exactly once per configure call.
      expect(providerModels.clearAllTierEnvVars).toHaveBeenCalledTimes(1);
    });

    it('captures ANTHROPIC_API_KEY snapshot BEFORE wiping so strategy can restore', async () => {
      const { manager, strategies } = makeManager();
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-api-env-key';

      strategies.apiKey.configure.mockImplementationOnce(
        async (ctx): Promise<AuthConfigureResult> => {
          // Snapshot preserves the pre-wipe value for the strategy's fallback.
          expect(ctx.envSnapshot?.ANTHROPIC_API_KEY).toBe('sk-ant-api-env-key');
          // But the live env var was cleared.
          expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined();
          return { configured: true, details: [] };
        },
      );

      await manager.configureAuthentication('apiKey');
      expect(strategies.apiKey.configure).toHaveBeenCalledTimes(1);
    });

    // -----------------------------------------------------------------------
    // Ambient env capture across reconfigurations (GitHub issue #1715)
    //
    // The clean-slate wipe deletes the auth vars from process.env, and no
    // strategy writes them back any more. Re-reading process.env on a later
    // configure would therefore come back empty, so the ambient values are
    // captured once before the first wipe and reused. Without that, a
    // headless caller that supplies credentials through the environment
    // (the openclaw bridge pre-sets ANTHROPIC_AUTH_TOKEN +
    // ANTHROPIC_BASE_URL instead of populating SecretStorage) would work on
    // the first configure and fail on every provider switch or refresh.
    // -----------------------------------------------------------------------

    /**
     * A strategy that configures only when the ambient variable reached it,
     * mirroring the real env-fallback contract in ApiKeyStrategy.
     */
    function envFallbackStrategy(
      variable: 'ANTHROPIC_API_KEY' | 'ANTHROPIC_AUTH_TOKEN',
    ) {
      return async (ctx: AuthConfigureContext): Promise<AuthConfigureResult> => {
        const ambient = ctx.envSnapshot?.[variable]?.trim();
        return ambient
          ? { configured: true, details: [`key from environment (${ambient})`] }
          : { configured: false, details: [] };
      };
    }

    it('configures an env-fallback third-party provider twice in a row', async () => {
      const { manager, strategies } = makeManager({
        config: { anthropicProviderId: 'z-ai' },
      });
      process.env['ANTHROPIC_AUTH_TOKEN'] = 'ambient-zai-token';
      process.env['ANTHROPIC_BASE_URL'] = 'https://api.z.ai/api/anthropic';
      strategies.apiKey.configure.mockImplementation(
        envFallbackStrategy('ANTHROPIC_AUTH_TOKEN'),
      );

      const first = await manager.configureAuthentication('thirdParty');
      // The first configure wiped the live variables...
      expect(process.env['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
      expect(process.env['ANTHROPIC_BASE_URL']).toBeUndefined();
      // ...so this second one can only succeed from the captured snapshot.
      const second = await manager.configureAuthentication('thirdParty');

      expect(first.configured).toBe(true);
      expect(second.configured).toBe(true);
      const snapshots = strategies.apiKey.configure.mock.calls.map(
        ([ctx]) => ctx.envSnapshot,
      );
      expect(snapshots[0]?.ANTHROPIC_AUTH_TOKEN).toBe('ambient-zai-token');
      expect(snapshots[1]?.ANTHROPIC_AUTH_TOKEN).toBe('ambient-zai-token');
      expect(snapshots[1]?.ANTHROPIC_BASE_URL).toBe(
        'https://api.z.ai/api/anthropic',
      );
    });

    it('configures an env-only direct Anthropic key twice in a row', async () => {
      const { manager, strategies } = makeManager();
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-api-ambient';
      strategies.apiKey.configure.mockImplementation(
        envFallbackStrategy('ANTHROPIC_API_KEY'),
      );

      const first = await manager.configureAuthentication('apiKey');
      expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined();
      const second = await manager.configureAuthentication('apiKey');

      expect(first.configured).toBe(true);
      expect(second.configured).toBe(true);
    });

    it('hands each configure its own snapshot copy, so a strategy cannot corrupt the capture', async () => {
      const { manager, strategies } = makeManager();
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-api-ambient';
      // What each call saw on entry, recorded before that call scribbles on
      // the snapshot it was handed.
      const observed: Array<string | undefined> = [];
      strategies.apiKey.configure.mockImplementation(
        async (ctx): Promise<AuthConfigureResult> => {
          observed.push(ctx.envSnapshot?.ANTHROPIC_API_KEY);
          if (ctx.envSnapshot) ctx.envSnapshot.ANTHROPIC_API_KEY = 'clobbered';
          return { configured: true, details: [] };
        },
      );

      await manager.configureAuthentication('apiKey');
      await manager.configureAuthentication('apiKey');

      // The second call still sees the ambient value, not the first call's
      // scribble, because each gets its own copy of the capture.
      expect(observed).toEqual(['sk-ant-api-ambient', 'sk-ant-api-ambient']);
    });

    it('captures the ambient values even when a clear precedes the first configure', async () => {
      const { manager, strategies } = makeManager();
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-api-ambient';
      strategies.apiKey.configure.mockImplementation(
        envFallbackStrategy('ANTHROPIC_API_KEY'),
      );

      // `clearAuthentication` wipes process.env too; the capture has to
      // happen there as well or the ambient key is gone for good.
      manager.clearAuthentication();
      expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined();

      const result = await manager.configureAuthentication('apiKey');

      expect(result.configured).toBe(true);
    });

    // -----------------------------------------------------------------------
    // Removing a credential must invalidate the capture (#1715)
    //
    // The capture outliving the wipe is what makes a refresh work, but it
    // would also outlive a removal: a host launched with ANTHROPIC_API_KEY=K
    // would keep authenticating from K after the user deleted the key,
    // because a removal handler can delete the live variable and both
    // credential slots but not the capture.
    // -----------------------------------------------------------------------

    it('does not restore a removed ambient key on the next configure', async () => {
      const { manager, strategies, authEnv } = makeManager();
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-api-ambient';
      strategies.apiKey.configure.mockImplementation(
        envFallbackStrategy('ANTHROPIC_API_KEY'),
      );

      // The user authenticates from the shell key...
      expect((await manager.configureAuthentication('apiKey')).configured).toBe(
        true,
      );

      // ...then removes it. The handler clears the slots and the live
      // variable; this is the part only AuthManager can do.
      manager.forgetAmbientCredential(['ANTHROPIC_API_KEY']);

      const after = await manager.configureAuthentication('apiKey');

      expect(after.configured).toBe(false);
      expect(
        strategies.apiKey.configure.mock.calls[1][0].envSnapshot
          ?.ANTHROPIC_API_KEY,
      ).toBeUndefined();
      expect(authEnv.ANTHROPIC_API_KEY).toBeUndefined();
    });

    it('keeps the removal in force for every later configure', async () => {
      const { manager, strategies } = makeManager();
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-api-ambient';
      strategies.apiKey.configure.mockImplementation(
        envFallbackStrategy('ANTHROPIC_API_KEY'),
      );

      await manager.configureAuthentication('apiKey');
      manager.forgetAmbientCredential(['ANTHROPIC_API_KEY']);

      expect((await manager.configureAuthentication('apiKey')).configured).toBe(
        false,
      );
      expect((await manager.configureAuthentication('apiKey')).configured).toBe(
        false,
      );
    });

    it('honours a removal that arrives before the first configure', async () => {
      const { manager, strategies } = makeManager();
      // `auth:deleteStoredKey` does not touch process.env, so the variable is
      // still live when the removal lands and no capture exists yet.
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-api-ambient';
      strategies.apiKey.configure.mockImplementation(
        envFallbackStrategy('ANTHROPIC_API_KEY'),
      );

      manager.forgetAmbientCredential(['ANTHROPIC_API_KEY']);

      expect((await manager.configureAuthentication('apiKey')).configured).toBe(
        false,
      );
    });

    it('forgets only the named variable, and only credentials', async () => {
      const { manager, strategies } = makeManager({
        config: { anthropicProviderId: 'z-ai' },
      });
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-api-ambient';
      process.env['ANTHROPIC_AUTH_TOKEN'] = 'ambient-zai-token';
      process.env['ANTHROPIC_BASE_URL'] = 'https://api.z.ai/api/anthropic';
      strategies.apiKey.configure.mockResolvedValue({
        configured: true,
        details: [],
      });

      await manager.configureAuthentication('thirdParty');
      // Removing the direct Anthropic key must not disturb the third-party
      // bearer token or the routing hint.
      manager.forgetAmbientCredential(['ANTHROPIC_API_KEY']);
      await manager.configureAuthentication('thirdParty');

      const snapshot =
        strategies.apiKey.configure.mock.calls[1][0].envSnapshot;
      expect(snapshot?.ANTHROPIC_API_KEY).toBeUndefined();
      expect(snapshot?.ANTHROPIC_AUTH_TOKEN).toBe('ambient-zai-token');
      expect(snapshot?.ANTHROPIC_BASE_URL).toBe(
        'https://api.z.ai/api/anthropic',
      );
    });

    it("leaves the configured provider's live credential alone", async () => {
      // Providers share `ANTHROPIC_AUTH_TOKEN`: Z.AI is configured from its
      // stored key and holds the live bearer slot, while the key the user
      // removes belongs to OpenRouter. The removal names the same variable,
      // so touching the live AuthEnv here would strip Z.AI's credential with
      // nothing left to reconfigure it (CodeRabbit review on #1719).
      const { manager, strategies, authEnv } = makeManager({
        config: { anthropicProviderId: 'z-ai' },
      });
      strategies.apiKey.configure.mockImplementation(async (ctx) => {
        ctx.authEnv.ANTHROPIC_AUTH_TOKEN = 'stored-zai-key';
        ctx.authEnv.ANTHROPIC_BASE_URL = 'https://api.z.ai/api/anthropic';
        return { configured: true, details: [] };
      });

      await manager.configureAuthentication('thirdParty');
      expect(authEnv.ANTHROPIC_AUTH_TOKEN).toBe('stored-zai-key');

      manager.forgetAmbientCredential(['ANTHROPIC_AUTH_TOKEN']);

      expect(authEnv.ANTHROPIC_AUTH_TOKEN).toBe('stored-zai-key');
      expect(authEnv.ANTHROPIC_BASE_URL).toBe(
        'https://api.z.ai/api/anthropic',
      );
    });

    it('an ordinary refresh keeps the ambient key', async () => {
      const { manager, strategies } = makeManager();
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-api-ambient';
      strategies.apiKey.configure.mockImplementation(
        envFallbackStrategy('ANTHROPIC_API_KEY'),
      );

      // No removal anywhere: repeated configures are refreshes and must all
      // still authenticate from the captured shell key.
      for (let i = 0; i < 3; i++) {
        expect(
          (await manager.configureAuthentication('apiKey')).configured,
        ).toBe(true);
      }
      expect(
        strategies.apiKey.configure.mock.calls[2][0].envSnapshot
          ?.ANTHROPIC_API_KEY,
      ).toBe('sk-ant-api-ambient');
    });

    it('passes the same shared AuthEnv instance to every configure call', async () => {
      const { manager, strategies, authEnv } = makeManager();
      strategies.apiKey.configure.mockResolvedValue({
        configured: true,
        details: [],
      });

      await manager.configureAuthentication('apiKey');
      await manager.configureAuthentication('apiKey');

      expect(strategies.apiKey.configure.mock.calls[0][0].authEnv).toBe(
        authEnv,
      );
      expect(strategies.apiKey.configure.mock.calls[1][0].authEnv).toBe(
        authEnv,
      );
    });
  });

  // -------------------------------------------------------------------------
  // Active strategy tracking + teardown ordering
  // -------------------------------------------------------------------------

  describe('active auth view publishing (#1715, B14a)', () => {
    it('publishes a frozen copy of the configured provider env', async () => {
      const { manager, strategies, activeView, authEnv } = makeManager({
        config: { anthropicProviderId: 'openrouter' },
      });
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
        providerEnv: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:4100' },
      });

      await manager.configureAuthentication('thirdParty');

      const view = activeView.get('openrouter');
      expect(view).toEqual({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:4100' });
      expect(Object.isFrozen(view)).toBe(true);
      // A later carrier write does not reach the published value.
      authEnv.ANTHROPIC_BASE_URL = 'http://elsewhere';
      expect(view?.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:4100');
    });

    it('never shows provider B values under provider A after a switch', async () => {
      const scope: Record<string, unknown> = {
        anthropicProviderId: 'openrouter',
      };
      const { manager, strategies, activeView, scopeResolver } = makeManager({
        config: scope,
      });
      strategies.apiKey.configure
        .mockResolvedValueOnce({
          configured: true,
          details: [],
          providerEnv: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:4100' },
        })
        .mockResolvedValueOnce({
          configured: true,
          details: [],
          providerEnv: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' },
        });

      await manager.configureAuthentication('thirdParty');
      scopeResolver.read.mockImplementation((key: string) =>
        key === 'anthropicProviderId' ? 'z-ai' : undefined,
      );
      await manager.configureAuthentication('thirdParty');

      // A's strategy was torn down, so its entry is gone, not overwritten.
      expect(activeView.get('openrouter')).toBeNull();
      expect(activeView.get('z-ai')).toEqual({
        ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
      });
    });

    it('drops the provider entry when its configure fails', async () => {
      const { manager, strategies, activeView } = makeManager();
      strategies.apiKey.configure
        .mockResolvedValueOnce({
          configured: true,
          details: [],
          providerEnv: { ANTHROPIC_API_KEY: 'sk-ant-stored' },
        })
        .mockResolvedValueOnce({
          configured: false,
          details: [],
          errorMessage: 'no key configured',
        });

      await manager.configureAuthentication('apiKey');
      expect(activeView.get('anthropic')).not.toBeNull();
      await manager.configureAuthentication('apiKey');

      expect(activeView.get('anthropic')).toBeNull();
    });

    it('drops every entry on clearAuthentication', async () => {
      const { manager, strategies, activeView } = makeManager();
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
        providerEnv: { ANTHROPIC_API_KEY: 'sk-ant-stored' },
      });

      await manager.configureAuthentication('apiKey');
      const before = activeView.revision();
      manager.clearAuthentication();

      expect(activeView.get('anthropic')).toBeNull();
      expect(activeView.revision()).toBeGreaterThan(before);
    });

    it('keeps the active entry while the same provider reconfigures (review #1)', async () => {
      const { manager, strategies, activeView } = makeManager({
        config: { anthropicProviderId: 'openrouter' },
      });
      let finish: (r: Awaited<ReturnType<IAuthStrategy['configure']>>) => void =
        () => undefined;
      strategies.apiKey.configure
        .mockResolvedValueOnce({
          configured: true,
          details: [],
          providerEnv: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:4100' },
        })
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        );

      await manager.configureAuthentication('thirdParty');
      const pending = manager.configureAuthentication('thirdParty');
      await new Promise((resolve) => setImmediate(resolve));

      // Mid-configure: the provider's entry is still readable, never null.
      expect(strategies.apiKey.configure).toHaveBeenCalledTimes(2);
      expect(activeView.active()).toEqual({
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:4100',
      });

      finish({
        configured: true,
        details: [],
        providerEnv: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:4200' },
      });
      await pending;
      expect(activeView.active()).toEqual({
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:4200',
      });
    });

    it('drops the kept entry when a same-provider reconfigure throws', async () => {
      const { manager, strategies, activeView } = makeManager();
      strategies.apiKey.configure
        .mockResolvedValueOnce({
          configured: true,
          details: [],
          providerEnv: { ANTHROPIC_API_KEY: 'sk-ant-stored' },
        })
        .mockRejectedValueOnce(new Error('secret read failed'));

      await manager.configureAuthentication('apiKey');
      await expect(manager.configureAuthentication('apiKey')).rejects.toThrow(
        'secret read failed',
      );

      expect(activeView.get('anthropic')).toBeNull();
      expect(activeView.active()).toBeNull();
    });

    it('keeps reading the configured provider when the setting changes before configure (review #2)', async () => {
      const { manager, strategies, activeView, scopeResolver } = makeManager({
        config: { anthropicProviderId: 'openrouter' },
      });
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
        providerEnv: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:4100' },
      });

      await manager.configureAuthentication('thirdParty');
      // The RPC persists the new provider first; its configure has not run.
      scopeResolver.read.mockImplementation((key: string) =>
        key === 'anthropicProviderId' ? 'z-ai' : undefined,
      );

      expect(activeView.get('z-ai')).toBeNull();
      expect(activeView.active()).toEqual({
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:4100',
      });
    });

    it('republishes the configured provider after a tier edit, and nothing when unconfigured', async () => {
      const { manager, strategies, activeView, authEnv } = makeManager();
      manager.republishActiveAuthEnvView();
      expect(activeView.revision()).toBe(0);

      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
        providerEnv: { ANTHROPIC_API_KEY: 'sk-ant-stored' },
      });
      await manager.configureAuthentication('apiKey');
      authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL = 'claude-haiku-edited';
      manager.republishActiveAuthEnvView();

      expect(activeView.get('anthropic')).toEqual({
        ANTHROPIC_API_KEY: 'sk-ant-stored',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-edited',
      });
    });
  });

  describe('active strategy tracking', () => {
    it('tears down the previously active strategy before switching to a new one', async () => {
      const { manager, strategies } = makeManager();
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
      });
      strategies.cli.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
      });

      await manager.configureAuthentication('apiKey');
      await manager.configureAuthentication('claudeCli');

      // apiKey was active → teardown fired on second configure.
      expect(strategies.apiKey.teardown).toHaveBeenCalledTimes(1);
      // cli replaces it — no teardown on cli yet.
      expect(strategies.cli.teardown).not.toHaveBeenCalled();
    });

    it('does NOT track an unsuccessful strategy as active (no teardown on next switch)', async () => {
      const { manager, strategies } = makeManager();
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: false,
        details: [],
        errorMessage: 'no key configured',
      });
      strategies.cli.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
      });

      await manager.configureAuthentication('apiKey');
      await manager.configureAuthentication('claudeCli');

      // First attempt failed → it was never promoted to active → no teardown.
      expect(strategies.apiKey.teardown).not.toHaveBeenCalled();
    });

    it('swallows teardown errors and logs a warning (does not abort reconfigure)', async () => {
      const { manager, strategies, logger } = makeManager();
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
      });
      strategies.apiKey.teardown.mockRejectedValueOnce(
        new Error('proxy stop failed'),
      );
      strategies.cli.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
      });

      await manager.configureAuthentication('apiKey');
      await expect(
        manager.configureAuthentication('claudeCli'),
      ).resolves.toMatchObject({ configured: true });

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Failed to teardown previous strategy'),
      );
    });

    it('clearAuthentication() tears down the active strategy and clears env', async () => {
      const { manager, strategies, providerModels, authEnv } = makeManager();
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
      });

      await manager.configureAuthentication('apiKey');
      authEnv.ANTHROPIC_API_KEY = 'sk-ant-api-seeded';
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-api-seeded';

      manager.clearAuthentication();

      expect(authEnv.ANTHROPIC_API_KEY).toBeUndefined();
      expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined();
      expect(strategies.apiKey.teardown).toHaveBeenCalledTimes(1);
      expect(providerModels.clearAllTierEnvVars).toHaveBeenCalled();
    });

    it('clearAuthentication() is a no-op for teardown when no strategy is active', () => {
      const { manager, strategies, providerModels } = makeManager();

      manager.clearAuthentication();

      expect(strategies.apiKey.teardown).not.toHaveBeenCalled();
      expect(strategies.cli.teardown).not.toHaveBeenCalled();
      expect(providerModels.clearAllTierEnvVars).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // Concurrency guard
  // -------------------------------------------------------------------------

  describe('concurrency guard', () => {
    it('coalesces overlapping configureAuthentication calls into one run', async () => {
      const { manager, strategies } = makeManager();
      const gate = deferred<AuthConfigureResult>();
      strategies.apiKey.configure.mockReturnValueOnce(gate.promise);

      // Two overlapping calls before the first resolves.
      const first = manager.configureAuthentication('apiKey');
      const second = manager.configureAuthentication('apiKey');

      // Only one strategy invocation observed.
      expect(strategies.apiKey.configure).toHaveBeenCalledTimes(1);

      gate.resolve({ configured: true, details: ['single run'] });
      const [firstResult, secondResult] = await Promise.all([first, second]);

      // Both callers receive the same result.
      expect(firstResult).toBe(secondResult);
      expect(firstResult.details).toEqual(['single run']);
    });

    it('releases the guard after completion so the next call runs fresh', async () => {
      const { manager, strategies } = makeManager();
      strategies.apiKey.configure
        .mockResolvedValueOnce({ configured: true, details: ['first'] })
        .mockResolvedValueOnce({ configured: true, details: ['second'] });

      const first = await manager.configureAuthentication('apiKey');
      const second = await manager.configureAuthentication('apiKey');

      expect(strategies.apiKey.configure).toHaveBeenCalledTimes(2);
      expect(first.details).toEqual(['first']);
      expect(second.details).toEqual(['second']);
    });

    it('releases the guard even if the underlying strategy throws', async () => {
      const { manager, strategies } = makeManager();
      strategies.apiKey.configure
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValueOnce({ configured: true, details: ['recovered'] });

      await expect(manager.configureAuthentication('apiKey')).rejects.toThrow(
        'boom',
      );
      // Second call is not blocked by the prior rejection.
      const recovery = await manager.configureAuthentication('apiKey');
      expect(recovery.details).toEqual(['recovered']);
    });
  });

  // -------------------------------------------------------------------------
  // Result propagation and logging
  // -------------------------------------------------------------------------

  describe('operation intent and keyed flights', () => {
    const context: AuthOperationContext = {
      providerId: 'openai-codex',
      reason: 'provider-selection',
      hostNativeCodex: true,
      normalizedHome: '/home/codex-a',
    };

    it.each([
      'startup',
      'provider-selection',
      'reauth',
      'auth-file-changed',
    ] as const)(
      'tears down managed Claude auth and process env on native provider switch for %s',
      async (reason) => {
        const { manager, strategies, authEnv, providerModels } = makeManager();
        strategies.apiKey.configure.mockResolvedValue({
          configured: true,
          details: [],
        });
        await manager.configureAuthentication('apiKey');
        authEnv.ANTHROPIC_API_KEY = 'test-key';
        process.env['ANTHROPIC_API_KEY'] = 'test-key';
        providerModels.clearAllTierEnvVars.mockClear();
        const result = await manager.configureAuthentication('thirdParty', {
          ...context,
          reason,
        });
        expect(result.configured).toBe(false);
        expect(manager.getConfiguredAuth()).toBeNull();
        expect(authEnv.ANTHROPIC_API_KEY).toBeUndefined();
        expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined();
        expect(providerModels.clearAllTierEnvVars).toHaveBeenCalledTimes(1);
        expect(strategies.apiKey.teardown).toHaveBeenCalledTimes(1);
        expect(strategies.oauthProxy.configure).not.toHaveBeenCalled();
        await manager.configureAuthentication('apiKey');
        expect(strategies.apiKey.teardown).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      { ...context, reason: 'legacy-session-start' as const },
      { ...context, hostNativeCodex: false },
    ])(
      'delegates legacy Codex intent to the existing OAuth strategy',
      async (intent) => {
        const { manager, strategies } = makeManager();
        strategies.oauthProxy.configure.mockResolvedValue({
          configured: true,
          details: [],
        });
        await manager.configureAuthentication('thirdParty', intent);
        expect(strategies.oauthProxy.configure).toHaveBeenCalledWith(
          expect.objectContaining({
            providerId: intent.providerId,
            operationContext: intent,
          }),
        );
      },
    );

    it.each([
      { normalizedHome: '/home/codex-b' },
      { reason: 'reauth' as const },
      { hostNativeCodex: true },
      { providerId: 'openrouter' },
    ])(
      'serializes incompatible flights without sharing results: %j',
      async (change) => {
        const { manager, strategies } = makeManager();
        const gate = deferred<AuthConfigureResult>();
        strategies.oauthProxy.configure
          .mockReturnValueOnce(gate.promise)
          .mockResolvedValue({ configured: true, details: ['second'] });
        strategies.apiKey.configure.mockResolvedValue({ configured: true, details: ['second'] });
        const intent = { ...context, hostNativeCodex: false };
        const first = manager.configureAuthentication('thirdParty', intent);
        const second = manager.configureAuthentication('thirdParty', {
          ...intent,
          ...change,
        });
        const duplicate = manager.configureAuthentication('thirdParty', {
          ...intent,
          ...change,
        });
        expect(strategies.oauthProxy.configure).toHaveBeenCalledTimes(1);
        gate.resolve({ configured: true, details: ['first'] });
        const results = await Promise.all([first, second, duplicate]);
        expect(results[0]).not.toBe(results[1]);
        expect(results[1]).toBe(results[2]);
        expect(strategies.oauthProxy.configure).toHaveBeenCalledTimes(
          'hostNativeCodex' in change || 'providerId' in change ? 1 : 2,
        );
      },
    );

    it('runs queued legacy work after a failed operation and snapshots its intent', async () => {
      const { manager, strategies } = makeManager();
      const gate = deferred<AuthConfigureResult>();
      strategies.apiKey.configure.mockReturnValue(
        gate.promise.then(() => {
          throw new Error('failed');
        }),
      );
      strategies.oauthProxy.configure.mockResolvedValue({
        configured: true,
        details: ['legacy'],
      });
      const first = manager.configureAuthentication('apiKey');
      const failure = expect(first).rejects.toThrow('failed');
      const intent: AuthOperationContext = {
        ...context,
        reason: 'legacy-session-start',
      };
      const second = manager.configureAuthentication('thirdParty', intent);
      intent.providerId = 'openrouter';
      gate.resolve({ configured: false, details: [] });
      await failure;
      expect((await second).details).toEqual(['legacy']);
      expect(strategies.oauthProxy.configure).toHaveBeenCalledWith(
        expect.objectContaining({ providerId: 'openai-codex' }),
      );
    });

    it('captures provider settings separately for overlapping context-free callers', async () => {
      const { manager, strategies, scopeResolver } = makeManager({
        config: { anthropicProviderId: 'openai-codex' },
      });
      const gate = deferred<AuthConfigureResult>();
      strategies.oauthProxy.configure.mockReturnValueOnce(gate.promise);
      strategies.apiKey.configure.mockResolvedValueOnce({ configured: true, details: ['openrouter'] });
      const first = manager.configureAuthentication('thirdParty');
      scopeResolver.read.mockImplementation((key) =>
        key === 'anthropicProviderId' ? 'openrouter' : undefined,
      );
      const second = manager.configureAuthentication('thirdParty');
      expect(strategies.oauthProxy.configure).toHaveBeenCalledTimes(1);
      gate.resolve({ configured: true, details: ['codex'] });
      expect((await first).details).toEqual(['codex']);
      expect((await second).details).toEqual(['openrouter']);
      expect(strategies.apiKey.configure).toHaveBeenCalledWith(
        expect.objectContaining({ providerId: 'openrouter' }),
      );
    });

    it('validates context before touching the shared environment', async () => {
      const { manager, providerModels } = makeManager();
      await expect(
        manager.configureAuthentication('thirdParty', {
          ...context,
          providerId: '',
        }),
      ).rejects.toThrow('Invalid auth operation context');
      expect(providerModels.clearAllTierEnvVars).not.toHaveBeenCalled();
    });

    it('honors native intent before checking the stale non-thirdParty auth method', async () => {
      const { manager, strategies } = makeManager();
      expect(
        (await manager.configureAuthentication('apiKey', context)).configured,
      ).toBe(false);
      expect(strategies.apiKey.configure).not.toHaveBeenCalled();
    });

    it('switches legacy proxy to native and back without stale proxy or Claude env', async () => {
      const { manager, strategies, authEnv } = makeManager({
        config: { anthropicProviderId: 'openai-codex' },
      });
      strategies.oauthProxy.configure.mockImplementation(async () => {
        authEnv.ANTHROPIC_BASE_URL = 'http://localhost:1234';
        process.env['ANTHROPIC_BASE_URL'] = 'http://localhost:1234';
        return { configured: true, details: [] };
      });
      await manager.configureAuthentication('thirdParty');
      await manager.configureAuthentication('thirdParty', context);
      expect(strategies.oauthProxy.teardown).toHaveBeenCalledTimes(1);
      expect(authEnv.ANTHROPIC_BASE_URL).toBeUndefined();
      expect(process.env['ANTHROPIC_BASE_URL']).toBeUndefined();
      expect(manager.getConfiguredAuth()).toBeNull();
      await manager.configureAuthentication('thirdParty');
      expect(strategies.oauthProxy.configure).toHaveBeenCalledTimes(2);
      expect(strategies.oauthProxy.teardown).toHaveBeenCalledTimes(1);
      expect(authEnv.ANTHROPIC_BASE_URL).toBe('http://localhost:1234');
    });

    it('rejects mismatched provider intent before disturbing auth', async () => {
      const { manager, strategies, providerModels } = makeManager();
      await expect(
        manager.configureAuthentication('apiKey', {
          ...context,
          hostNativeCodex: false,
        }),
      ).rejects.toBeInstanceOf(SdkError);
      expect(strategies.apiKey.configure).not.toHaveBeenCalled();
      expect(providerModels.clearAllTierEnvVars).not.toHaveBeenCalled();
    });
  });

  describe('result propagation', () => {
    it('returns the strategy result verbatim on success', async () => {
      const { manager, strategies, logger } = makeManager();
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: ['API key from SecretStorage'],
      });

      const result = await manager.configureAuthentication('apiKey');

      expect(result).toEqual({
        configured: true,
        details: ['API key from SecretStorage'],
      });
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Authentication configured'),
      );
    });

    it('passes the strategy errorMessage through when configured=false with a message', async () => {
      const { manager, strategies, logger } = makeManager();
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: false,
        details: [],
        errorMessage: 'No API key configured.',
      });

      const result = await manager.configureAuthentication('apiKey');

      expect(result.configured).toBe(false);
      expect(result.errorMessage).toBe('No API key configured.');
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('No API key configured.'),
      );
    });

    it('injects a default helper message when strategy returns no errorMessage', async () => {
      const { manager, strategies } = makeManager();
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: false,
        details: [],
      });

      const result = await manager.configureAuthentication('apiKey');

      expect(result.configured).toBe(false);
      expect(result.errorMessage).toContain('No authentication configured');
      expect(result.errorMessage).not.toMatch(/Settings|tab/i);
    });
  });

  // ---------------------------------------------------------------------------
  // The strategy's return value is the authoritative env channel (issue #1715).
  //
  // Strategies no longer write `process.env`; they return what they resolved
  // and mirror it into the carrier. These tests pin the manager's half of that
  // contract, so the strategy-side mirror writes can be deleted later without
  // any consumer of `getAuthEnv()` noticing.
  // ---------------------------------------------------------------------------

  describe('resolved provider env', () => {
    it('merges the strategy return value into the carrier it hands out', async () => {
      const { manager, strategies } = makeManager();
      // Note this mock writes NOTHING into `context.authEnv` — it only
      // returns. If the manager relied on the mirror write, this fails.
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: ['API key from SecretStorage'],
        providerEnv: {
          ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
          ANTHROPIC_AUTH_TOKEN: 'stored-zai-key',
        },
      });

      await manager.configureAuthentication('apiKey');

      expect(manager.getAuthEnv().ANTHROPIC_BASE_URL).toBe(
        'https://api.z.ai/api/anthropic',
      );
      expect(manager.getAuthEnv().ANTHROPIC_AUTH_TOKEN).toBe('stored-zai-key');
    });

    it('agrees with the mirror write rather than fighting it', async () => {
      const { manager, strategies } = makeManager();
      // What a real strategy does: mirror AND return the same values. The
      // merge must be idempotent, not order-dependent.
      //
      // The placeholder deliberately avoids Anthropic's real `sk-ant-api03-`
      // prefix: the repository's secret scanner reads a high-entropy string
      // behind that prefix as a leaked credential, and a test fixture is not
      // worth a security finding a reviewer has to triage.
      strategies.apiKey.configure.mockImplementationOnce(async (ctx) => {
        ctx.authEnv.ANTHROPIC_API_KEY = 'stored-anthropic-key';
        return {
          configured: true,
          details: ['API key from SecretStorage'],
          providerEnv: { ANTHROPIC_API_KEY: 'stored-anthropic-key' },
        };
      });

      await manager.configureAuthentication('apiKey');

      expect(manager.getAuthEnv().ANTHROPIC_API_KEY).toBe(
        'stored-anthropic-key',
      );
    });

    it('leaves the carrier alone when a strategy resolves no variables', async () => {
      // The Claude CLI reads its own credential store, so it returns no
      // `providerEnv` at all. Absence must not be read as "clear the carrier".
      const { manager, strategies } = makeManager();
      strategies.cli.configure.mockResolvedValueOnce({
        configured: true,
        details: ['Claude CLI session'],
      });

      const result = await manager.configureAuthentication('claudeCli');

      expect(result.configured).toBe(true);
      expect(manager.getAuthEnv().ANTHROPIC_API_KEY).toBeUndefined();
    });

    // -------------------------------------------------------------------
    // A clear that lands mid-configure wins (CodeRabbit on PR #1723).
    //
    // `configureAuthentication` serialises configurations against each
    // other, but `clearAuthentication` is synchronous and outside that
    // mutex: `SdkAgentAdapter.dispose()` can call it while a strategy is
    // still awaiting its stored key. Merging the result afterwards would
    // put the just-cleared values straight back.
    // -------------------------------------------------------------------

    it('discards a result whose configuration was cleared mid-flight', async () => {
      const { manager, strategies, providerModels } = makeManager();
      // Clearing from inside `configure` is the mid-flight window exactly:
      // the manager has already wiped the slate and read its generation, and
      // has not yet merged anything.
      //
      // The mock MIRRORS into `ctx.authEnv` as well as returning, because
      // that is what every real strategy does (`api-key.strategy.ts:685`) and
      // it happens after the strategy's own await — so the clear has already
      // been undone before the manager looks. A mock that only returned
      // would let a discard that merely skips the merge pass.
      strategies.apiKey.configure.mockImplementationOnce(async (ctx) => {
        manager.clearAuthentication();
        const resolved = {
          ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
          ANTHROPIC_AUTH_TOKEN: 'stored-zai-key',
        };
        Object.assign(ctx.authEnv, resolved);
        return {
          configured: true,
          details: ['API key from SecretStorage'],
          providerEnv: resolved,
        };
      });

      const result = await manager.configureAuthentication('apiKey');

      expect(result.configured).toBe(false);
      expect(result.errorMessage).toMatch(/cleared while/i);
      // The carrier stays cleared: this is the regression itself.
      expect(manager.getAuthEnv().ANTHROPIC_BASE_URL).toBeUndefined();
      expect(manager.getAuthEnv().ANTHROPIC_AUTH_TOKEN).toBeUndefined();
      expect(manager.getConfiguredAuth()).toBeNull();
      // The strategy may have started a proxy during the await, and the
      // clear had no `activeStrategy` to tear down at the time.
      expect(strategies.apiKey.teardown).toHaveBeenCalled();
      // The tier ids a strategy's `switchActiveProvider` would have written
      // are wiped by the same redone clear.
      expect(providerModels.clearAllTierEnvVars).toHaveBeenCalledTimes(3);
    });

    it('abandons a configuration cleared during the previous teardown', async () => {
      const { manager, strategies } = makeManager();
      // First configure succeeds, so there is an `activeStrategy` whose
      // `teardown()` the next configure awaits.
      strategies.apiKey.configure.mockResolvedValueOnce({
        configured: true,
        details: [],
      });
      await manager.configureAuthentication('apiKey');
      strategies.apiKey.teardown.mockImplementationOnce(async () => {
        manager.clearAuthentication();
      });

      const result = await manager.configureAuthentication('apiKey');

      expect(result.configured).toBe(false);
      expect(result.errorMessage).toMatch(/cleared while/i);
      // The strategy is never asked to configure: the secret read and any
      // proxy start would only have been discarded.
      expect(strategies.apiKey.configure).toHaveBeenCalledTimes(1);
    });

    it('keeps a result whose configuration was never cleared', async () => {
      const { manager, strategies } = makeManager();
      // The control for the test above: the same awaited strategy, no clear.
      // An over-eager invalidation would break every ordinary configuration.
      strategies.apiKey.configure.mockImplementationOnce(async () => {
        await Promise.resolve();
        return {
          configured: true,
          details: ['API key from SecretStorage'],
          providerEnv: { ANTHROPIC_API_KEY: 'stored-anthropic-key' },
        };
      });

      const result = await manager.configureAuthentication('apiKey');

      expect(result.configured).toBe(true);
      expect(manager.getAuthEnv().ANTHROPIC_API_KEY).toBe(
        'stored-anthropic-key',
      );
      expect(manager.getConfiguredAuth()?.authMethod).toBe('apiKey');
      expect(strategies.apiKey.teardown).not.toHaveBeenCalled();
    });

    it('does not tear down a cleared configuration that configured nothing', async () => {
      const { manager, strategies } = makeManager();
      strategies.apiKey.configure.mockImplementationOnce(async () => {
        manager.clearAuthentication();
        return { configured: false, details: [] };
      });

      const result = await manager.configureAuthentication('apiKey');

      expect(result.configured).toBe(false);
      // Nothing was configured, so there is nothing of the strategy's to
      // release; a teardown here would only be noise.
      expect(strategies.apiKey.teardown).not.toHaveBeenCalled();
    });
  });
});
