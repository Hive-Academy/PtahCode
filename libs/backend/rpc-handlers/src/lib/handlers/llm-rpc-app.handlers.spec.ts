/**
 * LlmRpcHandlers — unit specs.
 *
 * Surface under test: nine RPC methods that back the LLM provider admin
 * UI (`getProviderStatus`, `setApiKey`, `removeApiKey`,
 * `getDefaultProvider`, `setDefaultProvider`, `setDefaultModel`,
 * `validateApiKeyFormat`, `listVsCodeModels`, `listProviderModels`).
 *
 * Behavioural contracts locked in here:
 *
 *   - Registration: `register()` wires all nine methods into the mock
 *     RpcHandler.
 *
 *   - Lazy DI: the handler resolves `ISecretStorage`, `IModelDiscovery`,
 *     and `ConfigManager` lazily via `container.resolve`. Every test
 *     seeds the mock container so the handler can pick up its
 *     collaborators at call time (the factory pattern the handler
 *     documents in `getSecretStorage()`).
 *
 *   - `llm:getProviderStatus`: returns both configured Anthropic and
 *     OpenRouter slots with `hasApiKey` reflecting secret-storage state
 *     and `isDefault` reflecting config-manager state. On collaborator
 *     failure it returns `{ providers: [] }` rather than throwing.
 *
 *   - `llm:setApiKey` / `llm:removeApiKey`: update SecretStorage AND
 *     mutate `process.env[PROVIDER_ENV_VAR]` so SDK adapters pick up the
 *     new key without a restart. Missing params return a structured
 *     error — never throw.
 *
 *   - `llm:validateApiKeyFormat`: known providers (anthropic, openrouter)
 *     enforce keyPrefix + minLength; unknown providers fall back to
 *     `length > 10`. Missing params return a structured error.
 *
 *   - `llm:listVsCodeModels` / `llm:listProviderModels`: map
 *     `IModelDiscovery` output into the wire shape. `listProviderModels`
 *     routes `copilot` → `getCopilotModels` and everything else →
 *     `getCodexModels`. Errors are captured and returned structurally.
 *
 *   - SECURITY: API keys MUST never appear in logger calls — the handler
 *     logs only `{ provider }`, never the raw `apiKey`.
 *
 * Mocking posture: direct constructor injection, narrow `jest.Mocked<T>`
 * surfaces, no `as any` casts. The tsyringe `DependencyContainer` is
 * replaced by a hand-rolled `Pick<DependencyContainer, 'resolve'>` mock
 * so tests don't pull in the real container.
 *
 * Source-under-test:
 *   `libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts`
 */

import 'reflect-metadata';
import {
  setCustomProviderEntries,
  clearCustomProviderEntries,
} from '@ptah-extension/shared';

import type { DependencyContainer } from 'tsyringe';
import type {
  IAuthSecretsService,
  Logger,
  SentryService,
} from '@ptah-extension/vscode-core';
import { runWithRpcSource } from '../remote-access';
import { TOKENS } from '@ptah-extension/vscode-core';
import {
  createMockConfigManager,
  createMockRpcHandler,
  createMockSentryService,
  createMockAuthSecretsService,
  type MockConfigManager,
  type MockRpcHandler,
  type MockSentryService,
  type MockAuthSecretsService,
} from '@ptah-extension/vscode-core/testing';
import {
  PLATFORM_TOKENS,
  type IModelDiscovery,
} from '@ptah-extension/platform-core';
import {
  createMockSecretStorage,
  type MockSecretStorage,
} from '@ptah-extension/platform-core/testing';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';

import { NativeApiKeyAccess } from '@ptah-extension/auth-providers';
import { LlmRpcHandlers } from './llm-rpc-app.handlers';
import { ConnectionCheckRecorder } from '../utils/connection-check-recorder';

// ---------------------------------------------------------------------------
// Narrow mock surfaces
// ---------------------------------------------------------------------------

type MockModelDiscovery = jest.Mocked<IModelDiscovery>;

function createMockModelDiscovery(): MockModelDiscovery {
  return {
    getCopilotModels: jest.fn().mockResolvedValue([]),
    getCodexModels: jest.fn().mockResolvedValue([]),
  };
}

type MockContainer = jest.Mocked<Pick<DependencyContainer, 'resolve'>>;

function createMockContainer(registry: {
  secretStorage: MockSecretStorage;
  modelDiscovery: MockModelDiscovery;
  configManager: MockConfigManager;
}): MockContainer {
  const mock: MockContainer = {
    resolve: jest.fn((token: unknown) => {
      if (token === PLATFORM_TOKENS.SECRET_STORAGE)
        return registry.secretStorage;
      if (token === TOKENS.MODEL_DISCOVERY) return registry.modelDiscovery;
      if (token === TOKENS.CONFIG_MANAGER) return registry.configManager;
      throw new Error(`MockContainer: unexpected token ${String(token)}`);
    }) as unknown as MockContainer['resolve'],
  };
  return mock;
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

interface Harness {
  handlers: LlmRpcHandlers;
  logger: MockLogger;
  rpcHandler: MockRpcHandler;
  container: MockContainer;
  secretStorage: MockSecretStorage;
  modelDiscovery: MockModelDiscovery;
  configManager: MockConfigManager;
  authSecrets: MockAuthSecretsService;
  sentry: MockSentryService;
  /** AuthManager's ambient-capture invalidation, narrowed (#1715). */
  ambientCredentials: { forgetAmbientCredential: jest.Mock };
}

function makeHarness(
  opts: {
    configSeed?: Record<string, unknown>;
    secretSeed?: Record<string, string>;
    authCredentials?: Partial<Record<'apiKey', string>>;
    authProviderKeys?: Record<string, string>;
    /** Leave the optional invalidator port unbound, as a host may (#1715). */
    withoutAmbientCredentials?: boolean;
    /** Bind the native key access and the provider-session probe. */
    nativeHost?: boolean;
    nativeCodex?: boolean;
    withoutKeyAccess?: boolean;
  } = {},
): Harness {
  const logger = createMockLogger();
  const rpcHandler = createMockRpcHandler();
  const secretStorage = createMockSecretStorage({ seed: opts.secretSeed });
  const modelDiscovery = createMockModelDiscovery();
  const configManager = createMockConfigManager({ values: opts.configSeed });
  const authSecrets = createMockAuthSecretsService({
    credentials: opts.authCredentials,
    providerKeys: opts.authProviderKeys,
  });
  const sentry = createMockSentryService();
  const container = createMockContainer({
    secretStorage,
    modelDiscovery,
    configManager,
  });

  /** AuthManager's ambient-capture invalidation, narrowed (#1715). */
  const ambientCredentials = { forgetAmbientCredential: jest.fn() };

  const handlers = new LlmRpcHandlers(
    logger as unknown as Logger,
    rpcHandler as unknown as import('@ptah-extension/vscode-core').RpcHandler,
    sentry as unknown as SentryService,
    secretStorage as unknown as ConstructorParameters<typeof LlmRpcHandlers>[3],
    modelDiscovery as unknown as ConstructorParameters<
      typeof LlmRpcHandlers
    >[4],
    configManager as unknown as ConstructorParameters<typeof LlmRpcHandlers>[5],
    authSecrets as unknown as ConstructorParameters<typeof LlmRpcHandlers>[6],
    new ConnectionCheckRecorder(),
    opts.withoutAmbientCredentials ? undefined : ambientCredentials,
    (opts.nativeHost || opts.nativeCodex) && !opts.withoutKeyAccess
      ? new NativeApiKeyAccess(authSecrets as unknown as IAuthSecretsService)
      : undefined,
    opts.nativeHost ? { probe: jest.fn() } : undefined,
    opts.nativeCodex === undefined
      ? undefined
      : { nativeCodex: opts.nativeCodex },
  );

  return {
    handlers,
    logger,
    rpcHandler,
    container,
    secretStorage,
    modelDiscovery,
    configManager,
    authSecrets,
    sentry,
    ambientCredentials,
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

// Avoid leaking env-var mutations across tests — setApiKey/removeApiKey
// mutate process.env for known providers.
const ENV_KEYS = ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'Z_AI_API_KEY'];

let envSnapshot: Record<string, string | undefined>;

beforeEach(() => {
  envSnapshot = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (envSnapshot[k] === undefined) delete process.env[k];
    else process.env[k] = envSnapshot[k];
  }
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('LlmRpcHandlers', () => {
  describe('register()', () => {
    it('registers all twelve LLM RPC methods', () => {
      const h = makeHarness();
      h.handlers.register();

      expect(h.rpcHandler.getRegisteredMethods().sort()).toEqual(
        [
          'llm:clearProviderBaseUrl',
          'llm:getDefaultProvider',
          'llm:getProviderBaseUrl',
          'llm:getProviderStatus',
          'llm:listProviderModels',
          'llm:listVsCodeModels',
          'llm:removeApiKey',
          'llm:setApiKey',
          'llm:setDefaultModel',
          'llm:setDefaultProvider',
          'llm:setProviderBaseUrl',
          'llm:validateApiKeyFormat',
        ].sort(),
      );
    });
  });

  // -------------------------------------------------------------------------
  // llm:getProviderStatus
  // -------------------------------------------------------------------------

  describe('llm:getProviderStatus', () => {
    it('reports hasApiKey + isDefault for each status provider', async () => {
      const h = makeHarness({
        configSeed: {
          'llm.defaultProvider': 'openrouter',
          authMethod: 'apiKey',
        },
        secretSeed: { 'ptah.apiKey.anthropic': 'sk-ant-abc' },
      });
      h.handlers.register();

      const result = await call<{
        providers: Array<{
          name: string;
          displayName: string;
          hasApiKey: boolean;
          isDefault: boolean;
        }>;
        defaultProvider: string;
      }>(h, 'llm:getProviderStatus');

      expect(result.defaultProvider).toBe('openrouter');
      expect(result.providers.map((p) => p.name)).toEqual(
        expect.arrayContaining(['anthropic', 'openrouter']),
      );

      const anthropic = result.providers.find((p) => p.name === 'anthropic');
      expect(anthropic?.hasApiKey).toBe(true);
      expect(anthropic?.isDefault).toBe(false);

      const openrouter = result.providers.find((p) => p.name === 'openrouter');
      expect(openrouter?.hasApiKey).toBe(false);
      expect(openrouter?.isDefault).toBe(true);
    });

    it('reports hasApiKey=true for anthropic when only the SDK slot is populated', async () => {
      const h = makeHarness({
        configSeed: { authMethod: 'apiKey' },
        authCredentials: { apiKey: `sk-ant-${'a'.repeat(25)}` },
      });
      h.handlers.register();

      const result = await call<{
        providers: Array<{ name: string; hasApiKey: boolean }>;
      }>(h, 'llm:getProviderStatus');

      const anthropic = result.providers.find((p) => p.name === 'anthropic');
      expect(anthropic?.hasApiKey).toBe(true);
    });

    it('reports independent API and CLI modes while Claude CLI is active', async () => {
      const h = makeHarness({
        configSeed: { authMethod: 'claudeCli' },
        authCredentials: { apiKey: `sk-ant-${'a'.repeat(25)}` },
      });
      h.handlers.register();

      const result = await call<{
        providers: Array<{
          name: string;
          authType: string;
          hasApiKey: boolean;
        }>;
      }>(h, 'llm:getProviderStatus');

      const anthropic = result.providers.find((p) => p.name === 'anthropic');
      expect(anthropic).toMatchObject({ authType: 'apiKey', hasApiKey: true });
      expect(
        result.providers.find((p) => p.name === 'claude-cli')?.authType,
      ).toBe('cli');
    });

    it('reports hasApiKey=true for a third-party provider via the SDK provider slot', async () => {
      const h = makeHarness({
        authProviderKeys: { openrouter: `sk-or-${'b'.repeat(25)}` },
      });
      h.handlers.register();

      const result = await call<{
        providers: Array<{ name: string; hasApiKey: boolean }>;
      }>(h, 'llm:getProviderStatus');

      const openrouter = result.providers.find((p) => p.name === 'openrouter');
      expect(openrouter?.hasApiKey).toBe(true);
    });

    it('does not report an Unsloth key that the secrets service refuses', async () => {
      const h = makeHarness({
        secretSeed: {
          'ptah.apiKey.unsloth-studio': 'fake words only',
          'ptah.apiKey.z-ai': 'fake words only',
        },
      });
      h.handlers.register();

      const result = await call<{
        providers: Array<{ name: string; hasApiKey: boolean }>;
      }>(h, 'llm:getProviderStatus');

      const hasKey = (name: string) =>
        result.providers.find((p) => p.name === name)?.hasApiKey;
      expect(hasKey('unsloth-studio')).toBe(false);
      expect(hasKey('z-ai')).toBe(true);
    });

    it('reports a stored key for key-optional Ollama Cloud, which stays authType none', async () => {
      const h = makeHarness({
        authProviderKeys: { 'ollama-cloud': 'ollama-key' },
      });
      h.handlers.register();

      const result = await call<{
        providers: Array<{
          name: string;
          hasApiKey: boolean;
          authType: string;
        }>;
      }>(h, 'llm:getProviderStatus');

      const cloud = result.providers.find((p) => p.name === 'ollama-cloud');
      expect(cloud?.authType).toBe('none');
      expect(cloud?.hasApiKey).toBe(true);
      expect(result.providers.find((p) => p.name === 'ollama')?.hasApiKey).toBe(
        false,
      );
    });

    it('defaults to anthropic when config has no defaultProvider set', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ defaultProvider: string }>(
        h,
        'llm:getProviderStatus',
      );
      expect(result.defaultProvider).toBe('anthropic');
    });

    it('returns { providers: [] } on collaborator failure (never throws)', async () => {
      const h = makeHarness();
      // Force secretStorage.get to reject so the inner Promise.all rejects.
      h.secretStorage.get.mockRejectedValue(new Error('keychain locked'));
      h.handlers.register();

      const result = await call<{ providers: unknown[] }>(
        h,
        'llm:getProviderStatus',
      );

      expect(result.providers).toEqual([]);
      expect(h.sentry.captureException).toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // llm:setApiKey / llm:removeApiKey
  // -------------------------------------------------------------------------

  describe('llm:setApiKey', () => {
    it('rejects missing params with a structured error', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ success: boolean; error?: string }>(
        h,
        'llm:setApiKey',
        {},
      );

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/provider and apiKey are required/i);
      expect(h.secretStorage.store).not.toHaveBeenCalled();
    });

    it('rejects a malformed key without writing to any slot', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{
        success: boolean;
        verified?: boolean;
        error?: string;
      }>(h, 'llm:setApiKey', {
        provider: 'anthropic',
        apiKey: 'sk-ant-tooshort',
      });

      expect(result.success).toBe(false);
      expect(result.verified).toBe(false);
      expect(result.error).toMatch(/sk-ant-/);
      expect(h.secretStorage.store).not.toHaveBeenCalled();
      expect(h.authSecrets.setCredential).not.toHaveBeenCalled();
    });

    it('stores the key and populates the SDK-read slot for anthropic', async () => {
      const h = makeHarness();
      h.handlers.register();

      const key = `sk-ant-${'a'.repeat(25)}`;
      const result = await call<{ success: boolean; verified?: boolean }>(
        h,
        'llm:setApiKey',
        { provider: 'anthropic', apiKey: key },
      );

      expect(result.success).toBe(true);
      expect(result.verified).toBe(true);
      expect(h.secretStorage.store).toHaveBeenCalledWith(
        'ptah.apiKey.anthropic',
        key,
      );
      // The key never enters this process's environment (GitHub issue
      // #1715): it went to every child the host spawns, lanes included.
      expect(process.env['ANTHROPIC_API_KEY']).toBe(
        envSnapshot['ANTHROPIC_API_KEY'],
      );
      // SDK-read slot (AuthSecretsService) + active auth method persisted.
      expect(h.authSecrets.setCredential).toHaveBeenCalledWith('apiKey', key);
      expect(h.configManager.set).toHaveBeenCalledWith('authMethod', 'apiKey');
    });

    it('writes the per-provider SDK slot + thirdParty method for third-party providers', async () => {
      const h = makeHarness();
      h.handlers.register();

      const key = `sk-or-${'b'.repeat(25)}`;
      const result = await call<{ success: boolean }>(h, 'llm:setApiKey', {
        provider: 'openrouter',
        apiKey: key,
      });

      expect(result.success).toBe(true);
      expect(h.secretStorage.store).toHaveBeenCalledWith(
        'ptah.apiKey.openrouter',
        key,
      );
      expect(h.authSecrets.setProviderKey).toHaveBeenCalledWith(
        'openrouter',
        key,
      );
      expect(h.authSecrets.setCredential).not.toHaveBeenCalled();
      expect(h.configManager.set).toHaveBeenCalledWith(
        'authMethod',
        'thirdParty',
      );
      expect(h.configManager.set).toHaveBeenCalledWith(
        'anthropicProviderId',
        'openrouter',
      );
    });

    it('stores an OpenRouter key without touching the global env', async () => {
      // The write this replaces was the only delivery of a Ptah-stored
      // OpenRouter key into the opencode and pi lanes, which is why its
      // removal ships together with those adapters' explicit spawn env
      // (GitHub issue #1715, decision O-6).
      const h = makeHarness();
      h.handlers.register();

      const key = `sk-or-${'c'.repeat(25)}`;
      const result = await call<{ success: boolean }>(h, 'llm:setApiKey', {
        provider: 'openrouter',
        apiKey: key,
      });

      expect(result.success).toBe(true);
      expect(h.authSecrets.setProviderKey).toHaveBeenCalledWith(
        'openrouter',
        key,
      );
      expect(process.env['OPENROUTER_API_KEY']).toBe(
        envSnapshot['OPENROUTER_API_KEY'],
      );
    });

    it('stores the key without env mutation for unknown providers', async () => {
      const h = makeHarness();
      h.handlers.register();

      const key = 'custom-key-abcdefghij';
      const result = await call<{ success: boolean }>(h, 'llm:setApiKey', {
        provider: 'custom',
        apiKey: key,
      });

      expect(result.success).toBe(true);
      expect(h.secretStorage.store).toHaveBeenCalledWith(
        'ptah.apiKey.custom',
        key,
      );
      // Unknown providers have no env var entry → no env mutation.
      expect(process.env['ANTHROPIC_API_KEY']).toBe(
        envSnapshot['ANTHROPIC_API_KEY'],
      );
      // Unknown providers route to the per-provider SDK slot (thirdParty path).
      expect(h.authSecrets.setProviderKey).toHaveBeenCalledWith('custom', key);
    });

    it('never logs the raw apiKey (security)', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'llm:setApiKey', {
        provider: 'anthropic',
        apiKey: `sk-ant-${'SECRETVALUE'.repeat(2)}`,
      });

      const allLogArgs = [
        ...h.logger.debug.mock.calls,
        ...h.logger.info.mock.calls,
      ].flat();
      for (const arg of allLogArgs) {
        expect(JSON.stringify(arg)).not.toContain('SECRETVALUE');
      }
    });
  });

  describe('llm:removeApiKey', () => {
    it('rejects missing provider with a structured error', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ success: boolean; error?: string }>(
        h,
        'llm:removeApiKey',
        {},
      );

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/provider is required/i);
    });

    it('deletes from secret storage and leaves the user’s own env alone', async () => {
      const h = makeHarness({
        secretSeed: { 'ptah.apiKey.anthropic': 'sk-ant-old' },
      });
      // A value in this process's env can only be the user's own now, since
      // `llm:setApiKey` no longer writes one (GitHub issue #1715). Removing a
      // stored key must not destroy it.
      process.env['ANTHROPIC_API_KEY'] = 'user-own-key';
      h.handlers.register();

      const result = await call<{ success: boolean }>(h, 'llm:removeApiKey', {
        provider: 'anthropic',
      });

      expect(result.success).toBe(true);
      expect(h.secretStorage.delete).toHaveBeenCalledWith(
        'ptah.apiKey.anthropic',
      );
      expect(process.env['ANTHROPIC_API_KEY']).toBe('user-own-key');
      // Also clears the SDK-read slot so removal is honored at session start.
      expect(h.authSecrets.deleteCredential).toHaveBeenCalledWith('apiKey');
      // This is now the ONLY thing that makes the removal take effect when
      // the user's shell exports the same variable: AuthManager's captured
      // copy survives the clean-slate wipe, so without it the next
      // configuration would authenticate from the key just removed (#1715).
      expect(h.ambientCredentials.forgetAmbientCredential).toHaveBeenCalledWith(
        ['ANTHROPIC_API_KEY'],
      );
    });

    it("forgets a third-party provider's ambient auth variable", async () => {
      const h = makeHarness({
        secretSeed: { 'ptah.apiKey.openrouter': 'sk-or-old' },
      });
      h.handlers.register();

      const result = await call<{ success: boolean }>(h, 'llm:removeApiKey', {
        provider: 'openrouter',
      });

      expect(result.success).toBe(true);
      expect(h.authSecrets.deleteProviderKey).toHaveBeenCalledWith(
        'openrouter',
      );
      expect(h.ambientCredentials.forgetAmbientCredential).toHaveBeenCalledWith(
        ['ANTHROPIC_AUTH_TOKEN'],
      );
    });

    it('forgets nothing for a provider keyed by ANTHROPIC_API_KEY', async () => {
      // A registry provider whose authEnvVar is ANTHROPIC_API_KEY cannot be
      // configured from the ambient value at all, so forgetting it would only
      // strip direct Anthropic's shell key (CodeRabbit on #1719).
      const h = makeHarness({
        authProviderKeys: { 'claude-cli': 'sk-ant-cli-key' },
      });
      h.handlers.register();

      const result = await call<{ success: boolean }>(h, 'llm:removeApiKey', {
        provider: 'claude-cli',
      });

      expect(result.success).toBe(true);
      expect(h.authSecrets.deleteProviderKey).toHaveBeenCalledWith(
        'claude-cli',
      );
      expect(
        h.ambientCredentials.forgetAmbientCredential,
      ).not.toHaveBeenCalled();
    });

    it('forgets nothing for an unregistered provider id', async () => {
      // `params.provider` is unvalidated here, so an id with no registry
      // entry must not be defaulted onto the shared bearer variable and
      // strip another provider's shell token (CodeRabbit review on #1719).
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ success: boolean }>(h, 'llm:removeApiKey', {
        provider: 'not-a-registered-provider',
      });

      expect(result.success).toBe(true);
      expect(h.authSecrets.deleteProviderKey).toHaveBeenCalledWith(
        'not-a-registered-provider',
      );
      expect(
        h.ambientCredentials.forgetAmbientCredential,
      ).not.toHaveBeenCalled();
    });

    it('refuses the generic removal of the codex slot that codex-api owns (D-12)', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ success: boolean }>(h, 'llm:removeApiKey', {
        provider: 'codex',
      });

      expect(result.success).toBe(false);
      expect(h.authSecrets.deleteProviderKey).not.toHaveBeenCalled();
      expect(
        h.ambientCredentials.forgetAmbientCredential,
      ).not.toHaveBeenCalled();
    });

    it('still removes the key when no host bound the invalidator port', async () => {
      // The port is injected optionally so a shared handler library never
      // forces a host to bind it (#1715). Removal must not throw there.
      const h = makeHarness({
        secretSeed: { 'ptah.apiKey.anthropic': 'sk-ant-old' },
        withoutAmbientCredentials: true,
      });
      h.handlers.register();

      const result = await call<{ success: boolean }>(h, 'llm:removeApiKey', {
        provider: 'anthropic',
      });

      expect(result.success).toBe(true);
      expect(h.secretStorage.delete).toHaveBeenCalledWith(
        'ptah.apiKey.anthropic',
      );
      expect(h.sentry.captureException).not.toHaveBeenCalled();
      expect(
        h.ambientCredentials.forgetAmbientCredential,
      ).not.toHaveBeenCalled();
    });

    it('captures storage failures to Sentry and returns structured error', async () => {
      const h = makeHarness();
      h.secretStorage.delete.mockRejectedValue(new Error('fs read-only'));
      h.handlers.register();

      const result = await call<{ success: boolean; error?: string }>(
        h,
        'llm:removeApiKey',
        { provider: 'anthropic' },
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('fs read-only');
      expect(h.sentry.captureException).toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // llm:getDefaultProvider / llm:setDefaultProvider / llm:setDefaultModel
  // -------------------------------------------------------------------------

  describe('llm:getDefaultProvider', () => {
    it('returns the configured default provider', async () => {
      const h = makeHarness({
        configSeed: { 'llm.defaultProvider': 'z-ai' },
      });
      h.handlers.register();

      const result = await call<{ provider: string }>(
        h,
        'llm:getDefaultProvider',
      );
      expect(result.provider).toBe('z-ai');
    });

    it('falls back to "anthropic" when unset', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ provider: string }>(
        h,
        'llm:getDefaultProvider',
      );
      expect(result.provider).toBe('anthropic');
    });
  });

  describe('llm:setDefaultProvider', () => {
    it('writes the provider through ConfigManager', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ success: boolean }>(
        h,
        'llm:setDefaultProvider',
        { provider: 'z-ai' },
      );

      expect(result.success).toBe(true);
      expect(h.configManager.set).toHaveBeenCalledWith(
        'llm.defaultProvider',
        'z-ai',
      );
    });

    it('falls back to "anthropic" when params are absent', async () => {
      const h = makeHarness();
      h.handlers.register();

      await call(h, 'llm:setDefaultProvider', {});
      expect(h.configManager.set).toHaveBeenCalledWith(
        'llm.defaultProvider',
        'anthropic',
      );
    });
  });

  describe('provider-session entries (Antigravity)', () => {
    it('are not listed by llm:getProviderStatus', async () => {
      const h = makeHarness();
      h.handlers.register();
      const result = await call<{ providers: Array<{ name: string }> }>(
        h,
        'llm:getProviderStatus',
      );
      expect(result.providers.map((p) => p.name)).not.toContain(
        'antigravity-cli',
      );
    });

    it('refuse a key, a base URL and the internal default provider', async () => {
      const h = makeHarness();
      h.handlers.register();
      const refused = expect.objectContaining({
        success: false,
        error: expect.stringContaining(
          "cannot serve Ptah's internal model calls",
        ),
      });
      await expect(
        call(h, 'llm:setApiKey', {
          provider: 'antigravity-cli',
          apiKey: 'k'.repeat(30),
        }),
      ).resolves.toEqual(refused);
      await expect(
        call(h, 'llm:setDefaultProvider', { provider: 'antigravity-cli' }),
      ).resolves.toEqual(refused);
      await expect(
        call(h, 'llm:setProviderBaseUrl', {
          provider: 'antigravity-cli',
          baseUrl: 'https://example.com',
        }),
      ).resolves.toEqual(refused);
      expect(h.configManager.set).not.toHaveBeenCalled();
    });
  });

  describe('native API connections', () => {
    const SENTINEL = 'SENTINEL-native-key-not-real';

    it.each(['gemini-api', 'antigravity', 'codex-api', 'codex'])(
      'llm:setApiKey refuses "%s" and writes nothing',
      async (provider) => {
        const h = makeHarness();
        h.handlers.register();

        const result = await call<{ success: boolean; error?: string }>(
          h,
          'llm:setApiKey',
          { provider, apiKey: SENTINEL },
        );

        expect(result).toEqual({
          success: false,
          error:
            'This API key cannot be set here. Save it from the provider settings.',
        });
        expect(h.secretStorage.store).not.toHaveBeenCalled();
        expect(h.authSecrets.setProviderKey).not.toHaveBeenCalled();
        expect(h.configManager.set).not.toHaveBeenCalled();
        const logged = [h.logger.debug, h.logger.warn, h.logger.error].map(
          (fn) => (fn as jest.Mock).mock.calls,
        );
        expect(JSON.stringify(logged)).not.toContain(SENTINEL);
      },
    );

    it('llm:removeApiKey does not delete the slot without the key access', async () => {
      const h = makeHarness({ authProviderKeys: { antigravity: SENTINEL } });
      h.handlers.register();

      const result = await call<{ success: boolean; error?: string }>(
        h,
        'llm:removeApiKey',
        { provider: 'gemini-api' },
      );

      expect(result).toEqual({
        success: false,
        error: 'The API key could not be removed.',
      });
      expect(h.authSecrets.deleteProviderKey).not.toHaveBeenCalled();
    });

    it('lists Codex API on an App Server host without provider sessions', async () => {
      const h = makeHarness({
        nativeCodex: true,
        authProviderKeys: { codex: SENTINEL },
      });
      h.handlers.register();

      const result = await call<{
        providers: Array<{ name: string; hasApiKey: boolean }>;
      }>(h, 'llm:getProviderStatus');

      expect(result.providers).toContainEqual(
        expect.objectContaining({ name: 'codex-api', hasApiKey: true }),
      );
      expect(result.providers.map((p) => p.name)).not.toContain('gemini-api');
      expect(h.authSecrets.getProviderKey.mock.calls).toEqual([['codex']]);
      for (const id of ['codex-api', 'openai-codex']) {
        expect(h.authSecrets.hasProviderKey).not.toHaveBeenCalledWith(id);
        expect(h.secretStorage.get).not.toHaveBeenCalledWith(
          `ptah.apiKey.${id}`,
        );
      }
      expect(JSON.stringify(result)).not.toContain(SENTINEL);
    });

    it.each([
      { nativeHost: true },
      { nativeHost: true, nativeCodex: false },
      { nativeCodex: true, withoutKeyAccess: true },
    ])(
      'omits Codex API without both runtime and key access (%j)',
      async (opts) => {
        const h = makeHarness({
          ...opts,
          authProviderKeys: { codex: SENTINEL },
        });
        h.handlers.register();

        const result = await call<{ providers: Array<{ name: string }> }>(
          h,
          'llm:getProviderStatus',
        );

        expect(result.providers.map((p) => p.name)).not.toContain('codex-api');
        expect(h.authSecrets.getProviderKey).not.toHaveBeenCalledWith('codex');
        expect(JSON.stringify(result)).not.toContain(SENTINEL);
      },
    );

    it('is listed with its saved-key state on a native host', async () => {
      const h = makeHarness({
        nativeHost: true,
        authProviderKeys: { antigravity: SENTINEL },
      });
      h.handlers.register();

      const result = await call<{
        providers: Array<{ name: string; hasApiKey: boolean }>;
      }>(h, 'llm:getProviderStatus');

      expect(
        result.providers.find((p) => p.name === 'gemini-api')?.hasApiKey,
      ).toBe(true);
      expect(result.providers.map((p) => p.name)).not.toContain(
        'antigravity-cli',
      );
      expect(JSON.stringify(result)).not.toContain(SENTINEL);
    });

    it('llm:removeApiKey deletes the slot through the key access', async () => {
      const h = makeHarness({
        nativeHost: true,
        authProviderKeys: { antigravity: SENTINEL },
      });
      h.handlers.register();

      await expect(
        call(h, 'llm:removeApiKey', { provider: 'gemini-api' }),
      ).resolves.toEqual({ success: true });
      expect(h.authSecrets.deleteProviderKey.mock.calls[0]).toEqual([
        'antigravity',
      ]);
    });

    it('is not listed on a host without the native capability', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ providers: Array<{ name: string }> }>(
        h,
        'llm:getProviderStatus',
      );

      expect(result.providers.map((p) => p.name)).not.toContain('gemini-api');
    });
  });

  describe('llm:setDefaultModel', () => {
    it('writes the model under the provider-scoped config key', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ success: boolean }>(
        h,
        'llm:setDefaultModel',
        { provider: 'openrouter', model: 'anthropic/claude-3.5-sonnet' },
      );

      expect(result.success).toBe(true);
      expect(h.configManager.set).toHaveBeenCalledWith(
        'llm.openrouter.model',
        'anthropic/claude-3.5-sonnet',
      );
    });
  });

  // -------------------------------------------------------------------------
  // llm:validateApiKeyFormat
  // -------------------------------------------------------------------------

  describe('llm:validateApiKeyFormat', () => {
    it('rejects missing params', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ valid: boolean; error?: string }>(
        h,
        'llm:validateApiKeyFormat',
        {},
      );
      expect(result.valid).toBe(false);
    });

    it('validates Anthropic keys via sk-ant- prefix + minLength', async () => {
      const h = makeHarness();
      h.handlers.register();

      const good = await call<{ valid: boolean }>(
        h,
        'llm:validateApiKeyFormat',
        { provider: 'anthropic', apiKey: `sk-ant-${'a'.repeat(25)}` },
      );
      expect(good.valid).toBe(true);

      const badPrefix = await call<{ valid: boolean; error?: string }>(
        h,
        'llm:validateApiKeyFormat',
        { provider: 'anthropic', apiKey: `sk-or-${'a'.repeat(25)}` },
      );
      expect(badPrefix.valid).toBe(false);
      expect(badPrefix.error).toMatch(/sk-ant-/);
    });

    it('validates OpenRouter keys via sk-or- prefix', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ valid: boolean }>(
        h,
        'llm:validateApiKeyFormat',
        { provider: 'openrouter', apiKey: `sk-or-${'x'.repeat(25)}` },
      );
      expect(result.valid).toBe(true);
    });

    it('falls back to length>10 heuristic for unknown providers', async () => {
      const h = makeHarness();
      h.handlers.register();

      const shortKey = await call<{ valid: boolean }>(
        h,
        'llm:validateApiKeyFormat',
        { provider: 'custom', apiKey: 'abc' },
      );
      expect(shortKey.valid).toBe(false);

      const longKey = await call<{ valid: boolean }>(
        h,
        'llm:validateApiKeyFormat',
        { provider: 'custom', apiKey: 'abcdefghijklmnop' },
      );
      expect(longKey.valid).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // llm:listVsCodeModels
  // -------------------------------------------------------------------------

  describe('llm:listVsCodeModels', () => {
    it('maps IModelDiscovery.getCopilotModels output into the wire shape', async () => {
      const h = makeHarness();
      h.modelDiscovery.getCopilotModels.mockResolvedValue([
        { id: 'gpt-4', name: 'GPT-4', contextLength: 128_000 },
        { id: 'gpt-4o', name: 'GPT-4o', contextLength: 200_000 },
      ]);
      h.handlers.register();

      const result = await call<
        Array<{ id: string; displayName: string; contextLength: number }>
      >(h, 'llm:listVsCodeModels');

      expect(result).toEqual([
        { id: 'gpt-4', displayName: 'GPT-4', contextLength: 128_000 },
        { id: 'gpt-4o', displayName: 'GPT-4o', contextLength: 200_000 },
      ]);
    });

    it('returns [] when the discovery service throws', async () => {
      const h = makeHarness();
      h.modelDiscovery.getCopilotModels.mockRejectedValue(
        new Error('vscode unavailable'),
      );
      h.handlers.register();

      const result = await call<unknown[]>(h, 'llm:listVsCodeModels');
      expect(result).toEqual([]);
      expect(h.sentry.captureException).toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // llm:listProviderModels
  // -------------------------------------------------------------------------

  describe('llm:listProviderModels', () => {
    it('rejects missing provider with a structured error', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ models: unknown[]; error?: string }>(
        h,
        'llm:listProviderModels',
        {},
      );

      expect(result.models).toEqual([]);
      expect(result.error).toMatch(/provider is required/i);
    });

    it('routes provider="copilot" to getCopilotModels', async () => {
      const h = makeHarness();
      h.modelDiscovery.getCopilotModels.mockResolvedValue([
        { id: 'gpt-4o', name: 'GPT-4o', contextLength: 200_000 },
      ]);
      h.handlers.register();

      const result = await call<{
        models: Array<{ id: string; displayName: string }>;
      }>(h, 'llm:listProviderModels', { provider: 'copilot' });

      expect(h.modelDiscovery.getCopilotModels).toHaveBeenCalled();
      expect(h.modelDiscovery.getCodexModels).not.toHaveBeenCalled();
      expect(result.models).toEqual([{ id: 'gpt-4o', displayName: 'GPT-4o' }]);
    });

    it('routes non-copilot providers to getCodexModels', async () => {
      const h = makeHarness();
      h.modelDiscovery.getCodexModels.mockResolvedValue([
        { id: 'gpt-5', name: 'GPT-5', contextLength: 400_000 },
      ]);
      h.handlers.register();

      const result = await call<{
        models: Array<{ id: string; displayName: string }>;
      }>(h, 'llm:listProviderModels', { provider: 'openai-codex' });

      expect(h.modelDiscovery.getCodexModels).toHaveBeenCalled();
      expect(h.modelDiscovery.getCopilotModels).not.toHaveBeenCalled();
      expect(result.models).toEqual([{ id: 'gpt-5', displayName: 'GPT-5' }]);
    });

    it('captures discovery errors and returns structured failure', async () => {
      const h = makeHarness();
      h.modelDiscovery.getCopilotModels.mockRejectedValue(
        new Error('rate limited'),
      );
      h.handlers.register();

      const result = await call<{ models: unknown[]; error?: string }>(
        h,
        'llm:listProviderModels',
        { provider: 'copilot' },
      );

      expect(result.models).toEqual([]);
      expect(result.error).toBe('rate limited');
      expect(h.sentry.captureException).toHaveBeenCalled();
    });
  });
});

describe('llm key and address writes from a paired device', () => {
  const asDevice = <T>(work: () => Promise<T>) =>
    runWithRpcSource({ kind: 'remote', deviceId: 'd', clientId: 'c' }, work);
  const change = { provider: 'openrouter', baseUrl: 'https://new.test/v1' };
  const seeded = async () => {
    const h = makeHarness();
    h.handlers.register();
    await h.authSecrets.setProviderKey('openrouter', 'saved-key');
    h.authSecrets.setProviderKey.mockClear();
    return h;
  };

  it.each([false, true])(
    'refuses a second destination for a custom entry (remote=%s)',
    async (remote) => {
      setCustomProviderEntries([
        {
          id: 'fixture-gateway',
          name: 'Fixture gateway',
          baseUrl: 'https://saved.test/v1',
          lane: 'anthropic',
          authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
          keyPrefix: '',
          helpUrl: '',
        },
      ]);
      try {
        const h = await seeded();
        const write = () =>
          call(h, 'llm:setProviderBaseUrl', {
            provider: 'fixture-gateway',
            baseUrl: 'https://other.test/v1',
            apiKey: 'invented-key',
          });
        expect(await (remote ? asDevice(write) : write())).toEqual({
          success: false,
          error: expect.stringContaining('provider:updateCustomEntry'),
        });
        expect(h.configManager.set).not.toHaveBeenCalled();
        expect(h.authSecrets.setProviderKey).not.toHaveBeenCalled();
      } finally {
        clearCustomProviderEntries();
      }
    },
  );

  it('deletes an unreadable key slot before resetting its destination', async () => {
    const h = makeHarness({
      configSeed: { 'provider.z-ai.baseUrl': 'https://gateway.test/v1' },
      authProviderKeys: { 'z-ai': 'invented-encrypted-key' },
    });
    h.handlers.register();
    h.authSecrets.getProviderKey.mockResolvedValue(undefined);
    expect(
      await asDevice(() =>
        call(h, 'llm:clearProviderBaseUrl', { provider: 'z-ai' }),
      ),
    ).toEqual({ success: true });
    expect(h.authSecrets.__dumpProviderKeys().has('z-ai')).toBe(false);
    expect(
      h.authSecrets.deleteProviderKey.mock.invocationCallOrder[0],
    ).toBeLessThan(h.configManager.set.mock.invocationCallOrder[0]);
  });

  it.each(['llm:setProviderBaseUrl', 'llm:clearProviderBaseUrl'])(
    '%s invalidates checks on success and partial failure',
    async (method) => {
      const clear = jest.spyOn(ConnectionCheckRecorder.prototype, 'clear');
      try {
        const h = await seeded();
        await call(h, method, change);
        expect(clear).toHaveBeenCalledWith(change.provider);
        clear.mockClear();
        h.configManager.set.mockRejectedValueOnce(
          new Error('invented-write-failure'),
        );
        expect(await call(h, method, change)).toMatchObject({ success: false });
        expect(clear).toHaveBeenCalledWith(change.provider);
      } finally {
        clear.mockRestore();
      }
    },
  );

  it('refuses a new address without a new key; the desktop can save it', async () => {
    const h = await seeded();
    await expect(
      asDevice(() => call(h, 'llm:setProviderBaseUrl', change)),
    ).rejects.toThrow('Enter the API key again');
    expect(h.configManager.set).not.toHaveBeenCalled();
    expect(await call(h, 'llm:setProviderBaseUrl', change)).toEqual({
      success: true,
    });
    expect(h.authSecrets.deleteProviderKey).not.toHaveBeenCalled();
    expect(await h.authSecrets.getProviderKey('openrouter')).toBe('saved-key');
  });

  it('accepts a new address with a new key and replaces the saved key', async () => {
    const h = await seeded();
    expect(
      await asDevice(() =>
        call(h, 'llm:setProviderBaseUrl', { ...change, apiKey: 'new-key' }),
      ),
    ).toEqual({ success: true });
    const order = (mock: unknown) =>
      (mock as jest.Mock).mock.invocationCallOrder[0];
    expect(order(h.authSecrets.deleteProviderKey)).toBeLessThan(
      order(h.configManager.set),
    );
    expect(await h.authSecrets.getProviderKey('openrouter')).toBe('new-key');
  });

  it('gives a device no storage error text', async () => {
    const h = await seeded();
    const planted = 'sk-or-planted-key-0123456789';
    h.authSecrets.setProviderKey.mockRejectedValue(
      new Error('cannot store ' + planted),
    );
    const params = { provider: 'openrouter', apiKey: planted };
    const result = await asDevice(() => call(h, 'llm:setApiKey', params));
    expect(h.logger.error).toHaveBeenCalledWith(
      'RPC: llm:setApiKey failed',
      new Error('Could not save the provider setting.'),
    );
    expect(h.sentry.captureException).toHaveBeenCalledWith(
      new Error('Could not save the provider setting.'),
      { errorSource: 'LlmRpcHandlers.registerSetApiKey' },
    );

    expect(result).toEqual({
      success: false,
      error: 'Could not save the provider setting.',
    });
    expect(await call(h, 'llm:setApiKey', params)).toEqual({
      success: false,
      error: 'cannot store ' + planted,
    });
  });
  it('refuses clearing an address that would redirect a saved key', async () => {
    const h = makeHarness({
      configSeed: { 'provider.z-ai.baseUrl': 'https://gateway.test/v1' },
      authProviderKeys: { 'z-ai': 'saved-key' },
    });
    h.handlers.register();
    await expect(
      asDevice(() => call(h, 'llm:clearProviderBaseUrl', { provider: 'z-ai' })),
    ).rejects.toThrow('Enter the API key again');
    expect(h.configManager.set).not.toHaveBeenCalled();
    expect(await h.authSecrets.getProviderKey('z-ai')).toBe('saved-key');
  });

  it.each([
    [
      'z-ai',
      { ptahCliAgents: [{ id: 'worker', providerId: 'z-ai' }] },
      { 'ptahCli.worker': 'cli-key' },
      'A CLI agent has its own key',
    ],
    ['anthropic', {}, {}, 'only on the desktop'],
  ])(
    'applies address guards when clearing %s',
    async (provider, configSeed, authProviderKeys, refusal) => {
      const h = makeHarness({
        configSeed: {
          ...configSeed,
          [`provider.${provider}.baseUrl`]: 'https://gateway.test/v1',
        },
        authProviderKeys,
      });
      h.handlers.register();
      await expect(
        asDevice(() => call(h, 'llm:clearProviderBaseUrl', { provider })),
      ).rejects.toThrow(refusal);
      expect(h.configManager.set).not.toHaveBeenCalled();
    },
  );

  it('lets a device clear an override when no key is saved', async () => {
    const h = makeHarness({
      configSeed: { 'provider.z-ai.baseUrl': 'https://gateway.test/v1' },
    });
    h.handlers.register();
    expect(
      await asDevice(() =>
        call(h, 'llm:clearProviderBaseUrl', { provider: 'z-ai' }),
      ),
    ).toEqual({ success: true });
    expect(h.configManager.set).toHaveBeenCalledWith(
      'provider.z-ai.baseUrl',
      '',
    );
  });

  it('allows clearing when no effective address changes', async () => {
    const h = await seeded();
    expect(
      await asDevice(() =>
        call(h, 'llm:clearProviderBaseUrl', { provider: 'openrouter' }),
      ),
    ).toEqual({ success: true });
  });

  it('serializes saves through the final key write, including a failed second write', async () => {
    const h = await seeded();
    let release!: () => void;
    let entered!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const store = h.authSecrets.setProviderKey.getMockImplementation();
    if (!store) throw new Error('Missing mock key store');
    h.authSecrets.setProviderKey
      .mockImplementationOnce(async (id, key) => {
        entered();
        await pending;
        await store(id, key);
      })
      .mockRejectedValueOnce(new Error('store failed'));
    const first = asDevice(() =>
      call(h, 'llm:setProviderBaseUrl', { ...change, apiKey: 'first-key' }),
    );
    await firstEntered;
    const second = asDevice(() =>
      call(h, 'llm:setProviderBaseUrl', {
        ...change,
        baseUrl: 'https://second.test/v1',
        apiKey: 'second-key',
      }),
    );
    await Promise.resolve();
    expect(h.configManager.set).toHaveBeenCalledTimes(1);
    release();
    expect(await first).toEqual({ success: true });
    expect(await second).toMatchObject({ success: false });
    expect(await h.authSecrets.getProviderKey('openrouter')).toBeUndefined();
  });
});
