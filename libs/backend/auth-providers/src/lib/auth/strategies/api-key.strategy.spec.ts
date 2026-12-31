/**
 * ApiKeyStrategy — unit specs.
 *
 * The API-key strategy multiplexes these flows:
 *   1. Direct Anthropic ('anthropic' / legacy 'apiKey'): read key from
 *      SecretStorage (primary) or the pre-wipe env snapshot (fallback).
 *      Also stops the OpenRouter proxy if it was left running.
 *   2. OpenRouter / Sakana: start the DI-singleton translation proxy, point
 *      the SDK at its URL, and leave ANTHROPIC_API_KEY unset.
 *   3. Other Anthropic-compatible providers (Z.AI, Requesty): read the
 *      per-provider key, set base URL + provider-specific auth env var.
 *   4. User-defined entries, OpenAI lane (requiresProxy: true): build a
 *      CustomOpenAiTranslationProxy for that id at runtime, cache it, and
 *      include it in the mutual-exclusion teardown set.
 *   5. User-defined entries, Anthropic lane (requiresProxy: false): flow 3
 *      unchanged — no proxy, no custom-entry-specific code.
 *
 * Tests cover each path's happy path, each path's "no credentials" negative
 * path, the OpenRouter proxy restart-hint branch, and the OpenRouter proxy
 * start failure. Exactly one apiKey proxy may listen at a time, so every
 * switch-away case asserts the previous proxy was stopped. Teardown stops
 * whichever proxies are running.
 *
 * No retry / expiry logic exists in source (keys are either present or not).
 *
 * Source-under-test:
 *   `libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts`
 */

import 'reflect-metadata';

import type {
  Logger,
  ConfigManager,
  SentryService,
  IAuthSecretsService,
} from '@ptah-extension/vscode-core';
import type {
  AuthEnv,
  AnthropicProvider,
  CustomProviderEntry,
} from '@ptah-extension/shared';
import {
  setCustomProviderEntries,
  getAnthropicProvider,
  getProviderAuthEnvVar,
  clearCustomProviderEntries,
} from '@ptah-extension/shared';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import {
  createMockConfigManager,
  createMockAuthSecretsService,
  createMockSentryService,
  type MockConfigManager,
  type MockAuthSecretsService,
} from '@ptah-extension/vscode-core/testing';

import { ApiKeyStrategy } from './api-key.strategy';
import { missingCustomKeyMessage } from '../provider-auth.error';
import type { AuthConfigureContext } from '../auth-strategy.types';
import type { ITranslationProxy } from '../../translation';
import type { ProviderModelsService } from '../../provider-models.service';
import { OPENROUTER_PROXY_TOKEN_PLACEHOLDER } from '../../providers/openrouter';
import { SAKANA_PROXY_TOKEN_PLACEHOLDER } from '../../providers/sakana';
import { OPENCODE_PROXY_TOKEN_PLACEHOLDER } from '../../providers/opencode';
import { CUSTOM_PROXY_TOKEN_PLACEHOLDER } from '../../providers/custom';

// ---------------------------------------------------------------------------
// User-defined provider entries
//
// These go through the REAL registry merge (`setCustomProviderEntries`), not a
// module mock, so these tests exercise the actual lane -> requiresProxy
// projection the strategy branches on rather than a hand-built stand-in.
// ---------------------------------------------------------------------------

/** Entries registered so far in the current test; re-set on every addition. */
const definedCustomEntries: CustomProviderEntry[] = [];

/** Register a user-defined entry for the duration of a test. */
function defineCustomProvider(
  entry: Omit<CustomProviderEntry, 'authEnvVar' | 'keyPrefix' | 'helpUrl'> &
    Partial<Pick<CustomProviderEntry, 'authEnvVar' | 'keyPrefix' | 'helpUrl'>>,
): void {
  definedCustomEntries.push({
    authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
    keyPrefix: '',
    helpUrl: '',
    ...entry,
  });
  const { rejected } = setCustomProviderEntries(definedCustomEntries);
  if (rejected.length > 0) {
    throw new Error(
      `Test fixture rejected by the registry: ${rejected
        .map((r) => `${r.id} (${r.reason})`)
        .join(', ')}`,
    );
  }
}

/**
 * Stand-in for `createCustomOpenAiProxy`. The real factory is covered by
 * custom-openai-translation-proxy.spec.ts; here we only care that the strategy
 * builds ONE proxy per custom id, with the right base URL, and manages its
 * lifecycle — so we hand back a mock proxy instead of binding a real socket.
 */
const mockCreatedCustomProxies: Array<{
  providerId: string;
  baseUrl: string;
  proxy: jest.Mocked<ITranslationProxy>;
}> = [];

const mockCustomProxyFactory = jest.fn<
  jest.Mocked<ITranslationProxy>,
  [{ provider: AnthropicProvider; baseUrl: string }]
>();

jest.mock('../../providers/custom', () => {
  const actual = jest.requireActual<typeof import('../../providers/custom')>(
    '../../providers/custom',
  );
  return {
    ...actual,
    createCustomOpenAiProxy: (params: {
      provider: AnthropicProvider;
      baseUrl: string;
    }) => mockCustomProxyFactory(params),
  };
});

/** The mock proxy the strategy built for a custom id (fails loudly if none). */
function customProxyFor(providerId: string): jest.Mocked<ITranslationProxy> {
  const created = mockCreatedCustomProxies.filter(
    (p) => p.providerId === providerId,
  );
  if (created.length === 0) {
    throw new Error(`No custom proxy was created for "${providerId}"`);
  }
  return created[created.length - 1].proxy;
}

// ---------------------------------------------------------------------------
// Typed mock helpers
// ---------------------------------------------------------------------------

function asLogger(mock: MockLogger): Logger {
  return mock as unknown as Logger;
}
function asConfig(mock: MockConfigManager): ConfigManager {
  return mock as unknown as ConfigManager;
}

function createMockProxy(): jest.Mocked<ITranslationProxy> {
  return {
    start: jest
      .fn<Promise<{ port: number; url: string }>, []>()
      .mockResolvedValue({ port: 0, url: '' }),
    stop: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
    isRunning: jest.fn<boolean, []>().mockReturnValue(false),
    getUrl: jest.fn<string | undefined, []>().mockReturnValue(undefined),
  };
}

type ProviderModelsSurface = Pick<
  ProviderModelsService,
  'switchActiveProvider' | 'clearAllTierEnvVars'
>;

function createMockProviderModels(): jest.Mocked<ProviderModelsSurface> {
  return {
    switchActiveProvider: jest.fn<
      void,
      [string, { apiKey?: string | null }?]
    >(),
    clearAllTierEnvVars: jest.fn<void, []>(),
  };
}

function makeContext(
  providerId: string,
  envSnapshot?: {
    ANTHROPIC_API_KEY?: string;
    ANTHROPIC_AUTH_TOKEN?: string;
    ANTHROPIC_BASE_URL?: string;
  },
): AuthConfigureContext {
  return { providerId, envSnapshot };
}

/**
 * The three auth variables the strategy must never write globally
 * (GitHub issues #1582, #1715). `result.providerEnv` is the only channel; a
 * `process.env` write would export the credential to every child process
 * the host spawns.
 */
const AUTH_ENV_VAR_NAMES = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
] as const;

/** Asserts the strategy left all three global auth variables untouched. */
function expectNoGlobalAuthEnvWrites(): void {
  for (const name of AUTH_ENV_VAR_NAMES) {
    expect(process.env[name]).toBeUndefined();
  }
}

interface Harness {
  strategy: ApiKeyStrategy;
  logger: MockLogger;
  config: MockConfigManager;
  authSecrets: MockAuthSecretsService;
  providerModels: jest.Mocked<ProviderModelsSurface>;
  openRouterProxy: jest.Mocked<ITranslationProxy>;
  sakanaProxy: jest.Mocked<ITranslationProxy>;
  zenProxy: jest.Mocked<ITranslationProxy>;
  goProxy: jest.Mocked<ITranslationProxy>;
}

function makeStrategy(
  options: {
    config?: Record<string, unknown>;
    credentials?: { apiKey?: string };
    providerKeys?: Record<string, string>;
  } = {},
): Harness {
  const logger = createMockLogger();
  const config = createMockConfigManager({ values: options.config });
  const authSecrets = createMockAuthSecretsService({
    credentials: options.credentials,
    providerKeys: options.providerKeys,
  });
  const providerModels = createMockProviderModels();
  const openRouterProxy = createMockProxy();
  const sakanaProxy = createMockProxy();
  const zenProxy = createMockProxy();
  const goProxy = createMockProxy();
  const sentry = createMockSentryService();

  const strategy = new ApiKeyStrategy(
    asLogger(logger),
    asConfig(config),
    authSecrets as unknown as IAuthSecretsService,
    providerModels as unknown as ProviderModelsService,
    [
      {
        providerId: 'openrouter',
        proxy: openRouterProxy,
        placeholder: OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
      },
      {
        providerId: 'sakana',
        proxy: sakanaProxy,
        placeholder: SAKANA_PROXY_TOKEN_PLACEHOLDER,
      },
      {
        providerId: 'opencode-zen',
        proxy: zenProxy,
        placeholder: OPENCODE_PROXY_TOKEN_PLACEHOLDER,
      },
      {
        providerId: 'opencode-go',
        proxy: goProxy,
        placeholder: OPENCODE_PROXY_TOKEN_PLACEHOLDER,
      },
    ],
    sentry as unknown as SentryService,
  );

  return {
    strategy,
    logger,
    config,
    authSecrets,
    providerModels,
    openRouterProxy,
    sakanaProxy,
    zenProxy,
    goProxy,
  };
}

describe('ApiKeyStrategy', () => {
  describe('existing provider regression pins', () => {
    it.each(['openrouter', 'sakana'] as const)(
      '%s retains its singleton proxy and placeholder',
      async (providerId) => {
        const h = makeStrategy({
          providerKeys: { [providerId]: 'stored-key' },
        });
        const proxy =
          providerId === 'openrouter' ? h.openRouterProxy : h.sakanaProxy;
        proxy.start.mockResolvedValue({
          port: 3456,
          url: 'http://127.0.0.1:3456',
        });
        const result = await h.strategy.configure(makeContext(providerId));
        expect(result.configured).toBe(true);
        expect(proxy.start).toHaveBeenCalledTimes(1);
        expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
          'http://127.0.0.1:3456',
        );
        expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBe(
          providerId === 'openrouter'
            ? OPENROUTER_PROXY_TOKEN_PLACEHOLDER
            : SAKANA_PROXY_TOKEN_PLACEHOLDER,
        );
        expect(result.providerEnv?.ANTHROPIC_API_KEY).toBe('');
        expect(h.providerModels.switchActiveProvider).toHaveBeenCalledWith(
          providerId,
          { apiKey: 'stored-key' },
        );
        expect(h.zenProxy.start).not.toHaveBeenCalled();
        expect(h.goProxy.start).not.toHaveBeenCalled();
      },
    );

    it.each(['z-ai', 'requesty'] as const)(
      '%s retains native passthrough and starts no proxy',
      async (providerId) => {
        const h = makeStrategy({
          providerKeys: { [providerId]: 'stored-key' },
        });
        expect(getAnthropicProvider(providerId)?.requiresProxy).not.toBe(true);
        const result = await h.strategy.configure(makeContext(providerId));
        expect(result.configured).toBe(true);
        expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
          getAnthropicProvider(providerId)?.baseUrl,
        );
        expect(
          result.providerEnv?.[
            getProviderAuthEnvVar(providerId) as keyof AuthEnv
          ],
        ).toBe('stored-key');
        for (const proxy of [
          h.openRouterProxy,
          h.sakanaProxy,
          h.zenProxy,
          h.goProxy,
        ]) {
          expect(proxy.start).not.toHaveBeenCalled();
        }
        expect(mockCustomProxyFactory).not.toHaveBeenCalled();
      },
    );
  });

  it.each(['opencode-zen', 'opencode-go'] as const)(
    '%s uses only its own binding and secret',
    async (providerId) => {
      const h = makeStrategy({ providerKeys: { [providerId]: ' own-key ' } });
      const proxy = providerId === 'opencode-zen' ? h.zenProxy : h.goProxy;
      proxy.start.mockResolvedValue({
        port: 3457,
        url: 'http://127.0.0.1:3457',
      });
      const result = await h.strategy.configure(makeContext(providerId));
      expect(result.configured).toBe(true);
      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        'http://127.0.0.1:3457',
      );
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBe(
        OPENCODE_PROXY_TOKEN_PLACEHOLDER,
      );
      expect(result.providerEnv?.ANTHROPIC_API_KEY).toBe('');
      expect(h.authSecrets.getProviderKey).toHaveBeenCalledWith(providerId);
      expect(h.providerModels.switchActiveProvider).toHaveBeenCalledWith(
        providerId,
        { apiKey: 'own-key' },
      );
    },
  );

  it.each(['opencode-zen', 'opencode-go'] as const)(
    '%s cannot use the other subscription key',
    async (providerId) => {
      const other =
        providerId === 'opencode-zen' ? 'opencode-go' : 'opencode-zen';
      const h = makeStrategy({ providerKeys: { [other]: 'other-key' } });
      const result = await h.strategy.configure(makeContext(providerId));
      expect(result.configured).toBe(false);
      expect(result.errorMessage).toBe(
        `No ${getAnthropicProvider(providerId)?.name} API key configured. Add one in Settings.`,
      );
      expect(h.zenProxy.start).not.toHaveBeenCalled();
      expect(h.goProxy.start).not.toHaveBeenCalled();
      expect(result.providerEnv).toBeUndefined();
    },
  );

  it('switches Zen to Go and tears down only owned running proxies', async () => {
    const h = makeStrategy({ providerKeys: { 'opencode-go': 'go-key' } });
    h.zenProxy.isRunning.mockReturnValue(true);
    h.goProxy.start.mockResolvedValue({
      port: 3458,
      url: 'http://127.0.0.1:3458',
    });
    await h.strategy.configure(makeContext('opencode-go'));
    expect(h.zenProxy.stop).toHaveBeenCalledTimes(1);
    expect(h.goProxy.stop).not.toHaveBeenCalled();
    expect(h.openRouterProxy.stop).not.toHaveBeenCalled();
    expect(h.sakanaProxy.stop).not.toHaveBeenCalled();
    h.zenProxy.isRunning.mockReturnValue(false);
    h.goProxy.isRunning.mockReturnValue(true);
    await h.strategy.teardown();
    expect(h.goProxy.stop).toHaveBeenCalledTimes(1);
  });

  /**
   * The auth variables of the real shell, captured per test and restored
   * afterwards. A blind `delete` would wipe a developer's own
   * `ANTHROPIC_API_KEY` for the rest of the worker's run.
   */
  let savedAuthEnvVars: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedAuthEnvVars = Object.fromEntries(
      AUTH_ENV_VAR_NAMES.map((name) => [name, process.env[name]]),
    );
    // Start from a clean slate so the "no global write" assertions hold on a
    // developer machine whose shell exports one of these for real.
    for (const name of AUTH_ENV_VAR_NAMES) delete process.env[name];
    // mockReset (not clear) so a queued mockImplementationOnce can never leak
    // from a test that did not consume it into the next one.
    mockCustomProxyFactory.mockReset();
    mockCustomProxyFactory.mockImplementation(({ provider, baseUrl }) => {
      const proxy = createMockProxy();
      mockCreatedCustomProxies.push({
        providerId: provider.id,
        baseUrl,
        proxy,
      });
      return proxy;
    });
  });

  afterEach(() => {
    for (const name of AUTH_ENV_VAR_NAMES) {
      const saved = savedAuthEnvVars[name];
      if (saved === undefined) delete process.env[name];
      else process.env[name] = saved;
    }
    definedCustomEntries.length = 0;
    clearCustomProviderEntries();
    mockCreatedCustomProxies.length = 0;
    jest.clearAllMocks();
  });

  it('exposes the documented strategy name', () => {
    const { strategy } = makeStrategy();
    expect(strategy.name).toBe('ApiKeyStrategy');
  });

  // -------------------------------------------------------------------------
  // Direct Anthropic flow
  // -------------------------------------------------------------------------

  it('rejects Claude CLI login before reading any API key', async () => {
    const { strategy, authSecrets } = makeStrategy();
    expect(await strategy.configure(makeContext('claude-cli'))).toMatchObject({
      configured: false,
    });
    expect(authSecrets.getCredential).not.toHaveBeenCalled();
    expect(authSecrets.getProviderKey).not.toHaveBeenCalled();
  });

  describe('direct Anthropic flow (providerId = "anthropic")', () => {
    it('happy path: reads API key from SecretStorage, sets env, clears tier vars', async () => {
      const harness = makeStrategy({
        credentials: { apiKey: 'sk-ant-api03-valid-key-xyz' },
      });
      const ctx = makeContext('anthropic');

      const result = await harness.strategy.configure(ctx);

      expect(result.providerEnv?.ANTHROPIC_API_KEY).toBe(
        'sk-ant-api03-valid-key-xyz',
      );
      // Returned as providerEnv only (#1582): never leaked to the global process env.
      expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined();
      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBeUndefined();
      // Direct Anthropic path clears tier env vars (native SDK tier logic).
      expect(harness.providerModels.clearAllTierEnvVars).toHaveBeenCalledTimes(
        1,
      );
      expect(result.configured).toBe(true);
      expect(result.details[0]).toContain('format valid');
    });

    it('falls back to the env snapshot when SecretStorage is empty', async () => {
      const harness = makeStrategy({ credentials: {} });
      const ctx = makeContext('anthropic', {
        ANTHROPIC_API_KEY: 'sk-ant-api-from-env',
      });

      const result = await harness.strategy.configure(ctx);

      expect(result.providerEnv?.ANTHROPIC_API_KEY).toBe('sk-ant-api-from-env');
      // Returned as providerEnv only (#1582): never leaked to the global process env.
      expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined();
      expect(result.configured).toBe(true);
      expect(result.details[0]).toContain('API key from environment');
    });

    it('auth-required: no key anywhere → configured=false, no env mutation', async () => {
      const harness = makeStrategy({ credentials: {} });
      const ctx = makeContext('anthropic');

      const result = await harness.strategy.configure(ctx);

      expect(result.configured).toBe(false);
      expect(result.details).toEqual([]);
      expect(result.providerEnv?.ANTHROPIC_API_KEY).toBeUndefined();
      expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined();
      expect(harness.providerModels.clearAllTierEnvVars).not.toHaveBeenCalled();
    });

    it('warns when the API key is present but missing the sk-ant-api prefix', async () => {
      const harness = makeStrategy({
        credentials: { apiKey: 'not-a-valid-prefix-abc' },
      });

      const result = await harness.strategy.configure(makeContext('anthropic'));

      expect(result.configured).toBe(true);
      expect(result.details[0]).toContain('format INVALID');
      expect(harness.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('sk-ant-api'),
      );
    });

    it('stops the OpenRouter proxy when switching to direct Anthropic', async () => {
      const harness = makeStrategy({
        credentials: { apiKey: 'sk-ant-api03-abc' },
      });
      harness.openRouterProxy.isRunning.mockReturnValue(true);

      await harness.strategy.configure(makeContext('anthropic'));

      expect(harness.openRouterProxy.stop).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // OpenRouter flow
  // -------------------------------------------------------------------------

  describe('OpenRouter flow (providerId = "openrouter")', () => {
    it('happy path: starts the proxy, points SDK at proxy URL, leaves API_KEY blank', async () => {
      const harness = makeStrategy({
        providerKeys: { openrouter: 'sk-or-v1-valid' },
      });
      harness.openRouterProxy.isRunning.mockReturnValue(false);
      harness.openRouterProxy.start.mockResolvedValueOnce({
        port: 9400,
        url: 'http://127.0.0.1:9400',
      });

      const ctx = makeContext('openrouter');
      const result = await harness.strategy.configure(ctx);

      expect(harness.openRouterProxy.start).toHaveBeenCalledTimes(1);
      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        'http://127.0.0.1:9400',
      );
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBe(
        OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
      );
      // Critical: direct API_KEY must be blanked so it doesn't leak past proxy.
      expect(result.providerEnv?.ANTHROPIC_API_KEY).toBe('');
      expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined();

      // The REAL key travels with the switch, not the proxy placeholder that
      // just went into providerEnv: a provider whose tiers can only come from its
      // live catalogue needs an authenticated /v1/models call (TASK_2026_262).
      expect(harness.providerModels.switchActiveProvider).toHaveBeenCalledWith(
        'openrouter',
        { apiKey: 'sk-or-v1-valid' },
      );
      expect(result.configured).toBe(true);
      expect(result.details[0]).toContain('OpenRouter API key');
    });

    it('reuses a running proxy without calling start() again', async () => {
      const harness = makeStrategy({
        providerKeys: { openrouter: 'sk-or-v1-running' },
      });
      harness.openRouterProxy.isRunning.mockReturnValue(true);
      harness.openRouterProxy.getUrl.mockReturnValue('http://127.0.0.1:9500');

      const ctx = makeContext('openrouter');
      const result = await harness.strategy.configure(ctx);

      expect(harness.openRouterProxy.start).not.toHaveBeenCalled();
      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        'http://127.0.0.1:9500',
      );
      expect(result.configured).toBe(true);
    });

    it('running proxy with no URL → restart hint', async () => {
      const harness = makeStrategy({
        providerKeys: { openrouter: 'sk-or-v1-abc' },
      });
      harness.openRouterProxy.isRunning.mockReturnValue(true);
      harness.openRouterProxy.getUrl.mockReturnValue(undefined);

      const result = await harness.strategy.configure(
        makeContext('openrouter'),
      );

      expect(result.configured).toBe(false);
      expect(result.errorMessage).toContain('Try restarting');
    });

    it('start failure → "check if a local port is available" hint', async () => {
      const harness = makeStrategy({
        providerKeys: { openrouter: 'sk-or-v1-abc' },
      });
      harness.openRouterProxy.isRunning.mockReturnValue(false);
      harness.openRouterProxy.start.mockRejectedValueOnce(
        new Error('EADDRINUSE'),
      );

      const result = await harness.strategy.configure(
        makeContext('openrouter'),
      );

      expect(result.configured).toBe(false);
      expect(result.errorMessage).toContain('local port is available');
    });

    it('auth-required: no OpenRouter key in SecretStorage → configured=false, proxy not started', async () => {
      const harness = makeStrategy({ providerKeys: {} });

      const result = await harness.strategy.configure(
        makeContext('openrouter'),
      );

      expect(result.configured).toBe(false);
      expect(result.details).toEqual([]);
      expect(harness.openRouterProxy.start).not.toHaveBeenCalled();
    });

    it('warns when the OpenRouter key lacks the sk-or- prefix', async () => {
      const harness = makeStrategy({
        providerKeys: { openrouter: 'totally-wrong-prefix' },
      });
      harness.openRouterProxy.isRunning.mockReturnValue(false);
      harness.openRouterProxy.start.mockResolvedValueOnce({
        port: 1,
        url: 'http://127.0.0.1:1',
      });

      const result = await harness.strategy.configure(
        makeContext('openrouter'),
      );

      expect(result.configured).toBe(true);
      expect(result.details[0]).toContain('format may be invalid');
      expect(harness.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('sk-or-'),
      );
    });
  });

  // -------------------------------------------------------------------------
  // Sakana flow (apiKey + requiresProxy) — the generalized proxy path
  // -------------------------------------------------------------------------

  describe('Sakana flow (providerId = "sakana", apiKey + requiresProxy)', () => {
    it('happy path: starts the Sakana proxy, points SDK at proxy URL, uses the Sakana placeholder', async () => {
      const harness = makeStrategy({
        providerKeys: { sakana: 'sakana-key-valid' },
      });
      harness.sakanaProxy.isRunning.mockReturnValue(false);
      harness.sakanaProxy.start.mockResolvedValueOnce({
        port: 9600,
        url: 'http://127.0.0.1:9600',
      });

      const ctx = makeContext('sakana');
      const result = await harness.strategy.configure(ctx);

      expect(harness.sakanaProxy.start).toHaveBeenCalledTimes(1);
      // The OpenRouter proxy must NOT be touched for a Sakana configure.
      expect(harness.openRouterProxy.start).not.toHaveBeenCalled();
      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        'http://127.0.0.1:9600',
      );
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBe(
        SAKANA_PROXY_TOKEN_PLACEHOLDER,
      );
      expect(result.providerEnv?.ANTHROPIC_API_KEY).toBe('');
      expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined();
      expect(harness.providerModels.switchActiveProvider).toHaveBeenCalledWith(
        'sakana',
        { apiKey: 'sakana-key-valid' },
      );
      expect(result.configured).toBe(true);
      expect(result.details[0]).toContain('Sakana');
    });

    it('auth-required: no Sakana key in SecretStorage → configured=false, proxy not started', async () => {
      const harness = makeStrategy({ providerKeys: {} });

      const result = await harness.strategy.configure(makeContext('sakana'));

      expect(result.configured).toBe(false);
      expect(harness.sakanaProxy.start).not.toHaveBeenCalled();
    });

    it('stops the OpenRouter proxy when switching from OpenRouter to Sakana', async () => {
      const harness = makeStrategy({
        providerKeys: { sakana: 'sakana-key' },
      });
      harness.openRouterProxy.isRunning.mockReturnValue(true);
      harness.sakanaProxy.isRunning.mockReturnValue(false);
      harness.sakanaProxy.start.mockResolvedValueOnce({
        port: 1,
        url: 'http://127.0.0.1:1',
      });

      await harness.strategy.configure(makeContext('sakana'));

      expect(harness.openRouterProxy.stop).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // Other Anthropic-compatible provider flow (Z.AI, bearer token)
  // -------------------------------------------------------------------------

  describe('third-party Anthropic-compatible flow (providerId = "z-ai")', () => {
    it('happy path: sets the Z.AI base URL + ANTHROPIC_AUTH_TOKEN only', async () => {
      const harness = makeStrategy({
        providerKeys: { 'z-ai': 'zai-key-xyz' },
      });
      const ctx = makeContext('z-ai');

      const result = await harness.strategy.configure(ctx);

      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        'https://api.z.ai/api/anthropic',
      );
      // Z.AI's authEnvVar is ANTHROPIC_AUTH_TOKEN (bearer) per registry.
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBe('zai-key-xyz');
      expect(result.providerEnv?.ANTHROPIC_API_KEY).toBeUndefined();
      // The stored key and the base URL ride `providerEnv` only (#1715).
      expectNoGlobalAuthEnvWrites();

      expect(harness.providerModels.switchActiveProvider).toHaveBeenCalledWith(
        'z-ai',
        { apiKey: 'zai-key-xyz' },
      );
      expect(result.configured).toBe(true);
      expect(result.details[0]).toContain('Z.AI');
    });

    it('auth-required: no provider key in SecretStorage → configured=false', async () => {
      const harness = makeStrategy({ providerKeys: {} });

      const result = await harness.strategy.configure(makeContext('z-ai'));

      expect(result.configured).toBe(false);
      expect(result.details).toEqual([]);
      expect(
        harness.providerModels.switchActiveProvider,
      ).not.toHaveBeenCalled();
    });

    it('stops the OpenRouter proxy when switching to a third-party provider', async () => {
      const harness = makeStrategy({
        providerKeys: { 'z-ai': 'zai-key' },
      });
      harness.openRouterProxy.isRunning.mockReturnValue(true);

      await harness.strategy.configure(makeContext('z-ai'));

      expect(harness.openRouterProxy.stop).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // Unknown provider id (e.g. the retired `moonshot`) fails closed
  //
  // `getProviderBaseUrl` falls back to the default provider's URL for an id it
  // cannot resolve. Without the guard a stale `anthropicProviderId: 'moonshot'`
  // would send the old Moonshot key to OpenRouter's host.
  // -------------------------------------------------------------------------

  describe('unknown provider id', () => {
    it('refuses to configure, reads no key and sets no env', async () => {
      const harness = makeStrategy({
        providerKeys: { moonshot: 'stale-moonshot-key' },
      });
      const ctx = makeContext('moonshot', {
        ANTHROPIC_AUTH_TOKEN: 'env-token-should-be-ignored',
      });

      const result = await harness.strategy.configure(ctx);

      expect(result.configured).toBe(false);
      expect(result.details).toEqual([]);
      expect(result.errorMessage).toContain(
        "Provider 'moonshot' is not available in this version of Ptah",
      );
      expect(harness.authSecrets.getProviderKey).not.toHaveBeenCalled();
      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBeUndefined();
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
      expect(result.providerEnv?.ANTHROPIC_API_KEY).toBeUndefined();
      expect(
        harness.providerModels.switchActiveProvider,
      ).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // Third-party provider env-var fallback
  //
  // Headless flows (e.g. openclaw bridge) pre-set ANTHROPIC_AUTH_TOKEN +
  // ANTHROPIC_BASE_URL instead of populating SecretStorage. The clean-slate
  // wipe in AuthManager removes these from process.env, but they survive in
  // `envSnapshot`. ApiKeyStrategy must honour the snapshot the same way the
  // direct-Anthropic path does.
  //
  // It may read ONLY the variable the registry names for that provider
  // (`getProviderAuthEnvVar`). Reading the other generic variables as a
  // last resort was GitHub issue #1715: a shell exporting ANTHROPIC_API_KEY
  // for direct Anthropic silently became the bearer token of every
  // ANTHROPIC_AUTH_TOKEN-keyed provider.
  // -------------------------------------------------------------------------

  describe('third-party provider env-var fallback', () => {
    it('falls back to envSnapshot.ANTHROPIC_AUTH_TOKEN when SecretStorage is empty', async () => {
      const harness = makeStrategy({ providerKeys: {} });
      const ctx = makeContext('z-ai', {
        ANTHROPIC_AUTH_TOKEN: 'env-zai-token',
      });

      const result = await harness.strategy.configure(ctx);

      expect(result.configured).toBe(true);
      expect(result.details[0]).toContain('API key (from environment)');
      expect(result.details[0]).toContain('Z.AI');
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBe('env-zai-token');
      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        'https://api.z.ai/api/anthropic',
      );
      // The snapshot is honoured, but nothing is written back globally: the
      // AuthManager clean-slate wipe already removed these from process.env
      // and re-exporting them would leak the token to every child process
      // the host spawns (#1715).
      expectNoGlobalAuthEnvWrites();
      expect(harness.providerModels.switchActiveProvider).toHaveBeenCalledWith(
        'z-ai',
        { apiKey: 'env-zai-token' },
      );
    });

    it('refuses envSnapshot.ANTHROPIC_API_KEY for a bearer-token provider', async () => {
      // GitHub issue #1715. ANTHROPIC_API_KEY is the direct-Anthropic
      // credential a developer shell already carries, so a value found there
      // cannot be attributed to Z.AI. Taking it made the user's own Anthropic
      // key the bearer token Ptah sent to Z.AI's host — and logged a success.
      // Only the registry's authEnvVar for this provider may configure it.
      const harness = makeStrategy({ providerKeys: {} });
      const ctx = makeContext('z-ai', {
        ANTHROPIC_API_KEY: 'fake-shell-anthropic-key',
      });

      const result = await harness.strategy.configure(ctx);

      expect(result.configured).toBe(false);
      expect(result.details).toEqual([]);
      expect(result.errorMessage).toContain('Z.AI');
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
      expect(result.providerEnv?.ANTHROPIC_API_KEY).toBeUndefined();
      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBeUndefined();
      expectNoGlobalAuthEnvWrites();
      expect(
        harness.providerModels.switchActiveProvider,
      ).not.toHaveBeenCalled();
    });

    it('refuses envSnapshot.ANTHROPIC_API_KEY for a custom bearer-token entry', async () => {
      // Same leak across the whole ANTHROPIC_AUTH_TOKEN-keyed family
      // (z-ai, requesty, opencode, custom entries, ...), not just Z.AI.
      defineCustomProvider({
        id: 'custom-bearer-entry',
        name: 'Custom Bearer',
        baseUrl: 'https://bearer.example.com',
        lane: 'anthropic',
      });
      expect(getProviderAuthEnvVar('custom-bearer-entry')).toBe(
        'ANTHROPIC_AUTH_TOKEN',
      );
      const harness = makeStrategy({ providerKeys: {} });
      const ctx = makeContext('custom-bearer-entry', {
        ANTHROPIC_API_KEY: 'fake-shell-anthropic-key',
      });

      const result = await harness.strategy.configure(ctx);

      expect(result.configured).toBe(false);
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBeUndefined();
      expectNoGlobalAuthEnvWrites();
    });

    it('never supplies a shell token to a custom model list without a saved key', async () => {
      defineCustomProvider({
        id: 'custom-models',
        name: 'Custom Models',
        baseUrl: 'https://gateway.example.com',
        lane: 'anthropic',
      });
      const harness = makeStrategy({ providerKeys: {} });
      const result = await harness.strategy.configure(
        makeContext('custom-models', {
          ANTHROPIC_AUTH_TOKEN: 'shell-token',
        }),
      );
      expect(result.configured).toBe(false);
      expect(result.errorMessage).toBe(
        missingCustomKeyMessage('Custom Models'),
      );
      expect(result.providerEnv).toBeUndefined();
      expect(
        harness.providerModels.switchActiveProvider,
      ).not.toHaveBeenCalled();
    });

    it('SecretStorage takes precedence over envSnapshot when both present', async () => {
      const harness = makeStrategy({
        providerKeys: { 'z-ai': 'secret-store-key' },
      });
      const ctx = makeContext('z-ai', {
        ANTHROPIC_AUTH_TOKEN: 'env-token-should-be-ignored',
      });

      const result = await harness.strategy.configure(ctx);

      expect(result.configured).toBe(true);
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBe('secret-store-key');
      expect(result.details[0]).not.toContain('from environment');
    });

    // A provider whose key lives in ANTHROPIC_API_KEY, the variable a
    // developer shell already holds for direct Anthropic. Taking it from the
    // snapshot would send the user's Anthropic key to the provider's host.
    it.each([
      ['ANTHROPIC_API_KEY', { ANTHROPIC_API_KEY: 'fake-shell-anthropic-key' }],
      ['ANTHROPIC_AUTH_TOKEN', { ANTHROPIC_AUTH_TOKEN: 'sk-or-other-vendor' }],
    ] as const)(
      'does not configure an x-api-key provider from envSnapshot.%s when no key is stored',
      async (_name, envSnapshot) => {
        defineCustomProvider({
          id: 'x-api-key-gateway',
          name: 'Header Gateway',
          baseUrl: 'https://gw.example.com',
          lane: 'anthropic',
          authEnvVar: 'ANTHROPIC_API_KEY',
        });
        const harness = makeStrategy({ providerKeys: {} });
        const ctx = makeContext('x-api-key-gateway', { ...envSnapshot });

        const result = await harness.strategy.configure(ctx);

        expect(result.configured).toBe(false);
        expect(result.details).toEqual([]);
        expect(result.errorMessage).toContain('Header Gateway');
        expect(result.providerEnv?.ANTHROPIC_API_KEY).toBeUndefined();
        expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
        expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBeUndefined();
        expect(process.env['ANTHROPIC_BASE_URL']).not.toBe(
          'https://gw.example.com',
        );
        expect(
          harness.providerModels.switchActiveProvider,
        ).not.toHaveBeenCalled();
      },
    );

    it('still returns configured=false when both SecretStorage AND envSnapshot are empty', async () => {
      const harness = makeStrategy({ providerKeys: {} });
      const ctx = makeContext('z-ai', {});

      const result = await harness.strategy.configure(ctx);

      expect(result.configured).toBe(false);
      expect(result.details).toEqual([]);
      expect(
        harness.providerModels.switchActiveProvider,
      ).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // No global process.env writes (GitHub issue #1715)
  //
  // Both configure paths used to mirror the resolved credential into
  // `process.env['ANTHROPIC_BASE_URL']` and `process.env[authEnvVar]`. Every
  // child process the host spawns inherits the full host env, so that
  // exported the user's real provider key to unrelated CLI lanes and sibling
  // sessions, and a stray BASE_URL/AUTH_TOKEN pair could misroute their
  // Anthropic traffic. These tests seed unrelated sentinel values and prove
  // the strategy leaves them alone: asserting "unchanged" catches a write
  // that `toBeUndefined` would miss if the value happened to match.
  // -------------------------------------------------------------------------

  describe('global process.env is never written', () => {
    const SENTINEL_BASE_URL = 'https://chat.sentinel.invalid';
    const SENTINEL_TOKEN = 'chat-sentinel-token';

    /** Seeds the env another session's chat provider would own. */
    function seedForeignGlobalEnv(): void {
      process.env['ANTHROPIC_BASE_URL'] = SENTINEL_BASE_URL;
      process.env['ANTHROPIC_AUTH_TOKEN'] = SENTINEL_TOKEN;
    }

    function expectForeignGlobalEnvIntact(): void {
      expect(process.env['ANTHROPIC_BASE_URL']).toBe(SENTINEL_BASE_URL);
      expect(process.env['ANTHROPIC_AUTH_TOKEN']).toBe(SENTINEL_TOKEN);
      expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined();
    }

    it('leaves the global env intact on the stored-key path', async () => {
      seedForeignGlobalEnv();
      const harness = makeStrategy({
        providerKeys: { 'z-ai': 'real-stored-zai-key' },
      });
      const ctx = makeContext('z-ai');

      const result = await harness.strategy.configure(ctx);

      expect(result.configured).toBe(true);
      // The credential reached the carrier the SDK query path reads...
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBe(
        'real-stored-zai-key',
      );
      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        'https://api.z.ai/api/anthropic',
      );
      // ...and nowhere else.
      expectForeignGlobalEnvIntact();
    });

    // -----------------------------------------------------------------------
    // The proxy path: issue #1715's originally named site.
    //
    // `configureProxyProvider` used to write `ANTHROPIC_BASE_URL` and
    // `ANTHROPIC_AUTH_TOKEN` globally and then `delete` the user's own
    // `ANTHROPIC_API_KEY`. The deletion is the only one of the three that
    // destroyed something the *user* owned, which is why it gets its own
    // test rather than being folded into the "unchanged" sweep.
    // -----------------------------------------------------------------------

    it('keeps the API key the user exported when a proxy provider configures', async () => {
      process.env['ANTHROPIC_API_KEY'] = 'user-own-key';
      const harness = makeStrategy({
        providerKeys: { openrouter: 'stored-or-key' },
      });
      harness.openRouterProxy.start.mockResolvedValue({
        port: 3456,
        url: 'http://127.0.0.1:3456',
      });

      const result = await harness.strategy.configure(
        makeContext('openrouter'),
      );

      expect(result.configured).toBe(true);
      // Ptah no longer destroys a variable it does not own.
      expect(process.env['ANTHROPIC_API_KEY']).toBe('user-own-key');
    });

    it('leaves all three globals exactly as seeded on the proxy path', async () => {
      seedForeignGlobalEnv();
      process.env['ANTHROPIC_API_KEY'] = 'user-own-key';
      const harness = makeStrategy({
        providerKeys: { openrouter: 'stored-or-key' },
      });
      harness.openRouterProxy.start.mockResolvedValue({
        port: 3456,
        url: 'http://127.0.0.1:3456',
      });
      const ctx = makeContext('openrouter');

      const result = await harness.strategy.configure(ctx);

      expect(result.configured).toBe(true);
      // The proxy routing reached the carrier...
      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        'http://127.0.0.1:3456',
      );
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBe(
        OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
      );
      // ...while every global keeps the value this test set, including the
      // sentinel base URL the old write replaced with the loopback proxy.
      expect(process.env['ANTHROPIC_BASE_URL']).toBe(SENTINEL_BASE_URL);
      expect(process.env['ANTHROPIC_AUTH_TOKEN']).toBe(SENTINEL_TOKEN);
      expect(process.env['ANTHROPIC_API_KEY']).toBe('user-own-key');
    });

    it('returns the resolved env it mirrored into the carrier', async () => {
      // The carrier is the compatibility channel; the return value is the
      // authoritative one. They must agree, or `AuthManager`'s merge would
      // change what it publishes as the provider's active view.
      const harness = makeStrategy({
        providerKeys: { openrouter: 'stored-or-key' },
      });
      harness.openRouterProxy.start.mockResolvedValue({
        port: 3456,
        url: 'http://127.0.0.1:3456',
      });
      const ctx = makeContext('openrouter');

      const result = await harness.strategy.configure(ctx);

      expect(result.providerEnv).toEqual({
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:3456',
        ANTHROPIC_AUTH_TOKEN: OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
        ANTHROPIC_API_KEY: '',
      });
      for (const [name, value] of Object.entries(result.providerEnv ?? {})) {
        expect(result.providerEnv?.[name as keyof AuthEnv]).toBe(value);
      }
    });

    it('returns the stored provider key it mirrored, on the non-proxy path', async () => {
      const harness = makeStrategy({
        providerKeys: { 'z-ai': 'real-stored-zai-key' },
      });
      const ctx = makeContext('z-ai');

      const result = await harness.strategy.configure(ctx);

      expect(result.providerEnv).toEqual({
        ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
        ANTHROPIC_AUTH_TOKEN: 'real-stored-zai-key',
      });
    });

    it('leaves the global env intact on the env-fallback path', async () => {
      seedForeignGlobalEnv();
      const harness = makeStrategy({ providerKeys: {} });
      const ctx = makeContext('z-ai', {
        ANTHROPIC_AUTH_TOKEN: 'snapshot-zai-token',
      });

      const result = await harness.strategy.configure(ctx);

      expect(result.configured).toBe(true);
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBe(
        'snapshot-zai-token',
      );
      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        'https://api.z.ai/api/anthropic',
      );
      expectForeignGlobalEnvIntact();
    });

    it('leaves the global env intact for an ANTHROPIC_API_KEY-keyed entry', async () => {
      // The one provider family whose authEnvVar is ANTHROPIC_API_KEY, so
      // the removed write would have clobbered the direct-Anthropic variable
      // that ActiveProviderResolver and resolveDirectApiKey probe.
      defineCustomProvider({
        id: 'x-api-key-gateway',
        name: 'Header Gateway',
        baseUrl: 'https://gw.example.com',
        lane: 'anthropic',
        authEnvVar: 'ANTHROPIC_API_KEY',
      });
      seedForeignGlobalEnv();
      const harness = makeStrategy({
        providerKeys: { 'x-api-key-gateway': 'real-gw-key' },
      });
      const ctx = makeContext('x-api-key-gateway');

      const result = await harness.strategy.configure(ctx);

      expect(result.configured).toBe(true);
      expect(result.providerEnv?.ANTHROPIC_API_KEY).toBe('real-gw-key');
      expectForeignGlobalEnvIntact();
    });
  });

  // -------------------------------------------------------------------------
  // User-defined entries, OpenAI lane (requiresProxy: true)
  //
  // These get a CustomOpenAiTranslationProxy built per id at runtime, rather
  // than one of the two DI singletons.
  // -------------------------------------------------------------------------

  describe('custom provider, OpenAI lane (requiresProxy: true)', () => {
    const VLLM_ID = 'my-vllm-box';

    function defineVllm(overrides: Partial<CustomProviderEntry> = {}): void {
      defineCustomProvider({
        id: VLLM_ID,
        name: 'My vLLM Box',
        baseUrl: 'http://192.168.1.50:8000',
        lane: 'openai',
        ...overrides,
      });
    }

    it('builds a proxy for the entry id and points the SDK at it', async () => {
      defineVllm();
      const harness = makeStrategy({
        providerKeys: { [VLLM_ID]: 'vllm-key' },
      });

      const ctx = makeContext(VLLM_ID);
      // The proxy is created during configure(); arm start() via the factory.
      mockCustomProxyFactory.mockImplementationOnce(({ provider, baseUrl }) => {
        const proxy = createMockProxy();
        proxy.start.mockResolvedValue({
          port: 9700,
          url: 'http://127.0.0.1:9700',
        });
        mockCreatedCustomProxies.push({
          providerId: provider.id,
          baseUrl,
          proxy,
        });
        return proxy;
      });

      const result = await harness.strategy.configure(ctx);

      expect(mockCustomProxyFactory).toHaveBeenCalledTimes(1);
      expect(mockCustomProxyFactory).toHaveBeenCalledWith(
        expect.objectContaining({ baseUrl: 'http://192.168.1.50:8000' }),
      );
      expect(customProxyFor(VLLM_ID).start).toHaveBeenCalledTimes(1);

      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        'http://127.0.0.1:9700',
      );
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBe(
        CUSTOM_PROXY_TOKEN_PLACEHOLDER,
      );
      expect(result.providerEnv?.ANTHROPIC_API_KEY).toBe('');
      expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined();

      expect(harness.providerModels.switchActiveProvider).toHaveBeenCalledWith(
        VLLM_ID,
        { apiKey: 'vllm-key' },
      );
      expect(result.configured).toBe(true);
      expect(result.details[0]).toContain('My vLLM Box');
      // Neither built-in singleton may be touched for a custom provider.
      expect(harness.openRouterProxy.start).not.toHaveBeenCalled();
      expect(harness.sakanaProxy.start).not.toHaveBeenCalled();
    });

    it('reuses the cached instance when the same entry is configured again', async () => {
      defineVllm();
      const harness = makeStrategy({
        providerKeys: { [VLLM_ID]: 'vllm-key' },
      });

      await harness.strategy.configure(makeContext(VLLM_ID));
      customProxyFor(VLLM_ID).isRunning.mockReturnValue(true);
      customProxyFor(VLLM_ID).getUrl.mockReturnValue('http://127.0.0.1:9700');

      const result = await harness.strategy.configure(makeContext(VLLM_ID));

      // One instance per id for the lifetime of the strategy — no leak.
      expect(mockCustomProxyFactory).toHaveBeenCalledTimes(1);
      expect(customProxyFor(VLLM_ID).start).toHaveBeenCalledTimes(1);
      expect(result.configured).toBe(true);
    });

    it('prefers a provider.<id>.baseUrl override over the entry base URL', async () => {
      defineVllm();
      const harness = makeStrategy({
        providerKeys: { [VLLM_ID]: 'vllm-key' },
        config: { [`provider.${VLLM_ID}.baseUrl`]: 'http://10.0.0.9:1234' },
      });

      await harness.strategy.configure(makeContext(VLLM_ID));

      expect(mockCustomProxyFactory).toHaveBeenCalledWith(
        expect.objectContaining({ baseUrl: 'http://10.0.0.9:1234' }),
      );
    });

    it('rebuilds the proxy when the resolved base URL changes', async () => {
      defineVllm();
      const harness = makeStrategy({
        providerKeys: { [VLLM_ID]: 'vllm-key' },
      });

      await harness.strategy.configure(makeContext(VLLM_ID));
      const first = customProxyFor(VLLM_ID);
      first.isRunning.mockReturnValue(true);

      // The user edits the entry (or sets a base-URL override).
      harness.config.__seed({
        [`provider.${VLLM_ID}.baseUrl`]: 'http://10.0.0.9:1234',
      });
      await harness.strategy.configure(makeContext(VLLM_ID));

      expect(mockCustomProxyFactory).toHaveBeenCalledTimes(2);
      // The stale instance must be stopped, never left listening on the old URL.
      expect(first.stop).toHaveBeenCalledTimes(1);
      expect(customProxyFor(VLLM_ID)).not.toBe(first);
      expect(customProxyFor(VLLM_ID).start).toHaveBeenCalledTimes(1);
    });

    it('tears the custom proxy down when switching to another provider', async () => {
      defineVllm();
      const harness = makeStrategy({
        providerKeys: { [VLLM_ID]: 'vllm-key', 'z-ai': 'zai-key' },
      });

      await harness.strategy.configure(makeContext(VLLM_ID));
      const customProxy = customProxyFor(VLLM_ID);
      customProxy.isRunning.mockReturnValue(true);

      await harness.strategy.configure(makeContext('z-ai'));

      expect(customProxy.stop).toHaveBeenCalledTimes(1);
    });

    it('tears the custom proxy down when switching to a built-in proxy provider', async () => {
      defineVllm();
      const harness = makeStrategy({
        providerKeys: { [VLLM_ID]: 'vllm-key', openrouter: 'sk-or-v1-abc' },
      });

      await harness.strategy.configure(makeContext(VLLM_ID));
      const customProxy = customProxyFor(VLLM_ID);
      customProxy.isRunning.mockReturnValue(true);
      harness.openRouterProxy.start.mockResolvedValueOnce({
        port: 9800,
        url: 'http://127.0.0.1:9800',
      });

      await harness.strategy.configure(makeContext('openrouter'));

      expect(customProxy.stop).toHaveBeenCalledTimes(1);
      expect(harness.openRouterProxy.start).toHaveBeenCalledTimes(1);
    });

    it('tears down one custom proxy when switching to a different custom provider', async () => {
      defineVllm();
      defineCustomProvider({
        id: 'my-litellm',
        name: 'My LiteLLM',
        baseUrl: 'https://litellm.example.com',
        lane: 'openai',
      });
      const harness = makeStrategy({
        providerKeys: { [VLLM_ID]: 'vllm-key', 'my-litellm': 'litellm-key' },
      });

      await harness.strategy.configure(makeContext(VLLM_ID));
      const vllmProxy = customProxyFor(VLLM_ID);
      vllmProxy.isRunning.mockReturnValue(true);

      await harness.strategy.configure(makeContext('my-litellm'));

      expect(vllmProxy.stop).toHaveBeenCalledTimes(1);
      expect(customProxyFor('my-litellm').start).toHaveBeenCalledTimes(1);
    });

    it('teardown() stops a running custom proxy', async () => {
      defineVllm();
      const harness = makeStrategy({
        providerKeys: { [VLLM_ID]: 'vllm-key' },
      });

      await harness.strategy.configure(makeContext(VLLM_ID));
      const customProxy = customProxyFor(VLLM_ID);
      customProxy.isRunning.mockReturnValue(true);

      await harness.strategy.teardown();

      expect(customProxy.stop).toHaveBeenCalledTimes(1);
    });

    it('auth-required: no key for the entry → configured=false, proxy not started', async () => {
      defineVllm();
      const harness = makeStrategy({ providerKeys: {} });

      const result = await harness.strategy.configure(
        makeContext(VLLM_ID, { ANTHROPIC_AUTH_TOKEN: 'shell-token' }),
      );

      expect(result.configured).toBe(false);
      expect(result.errorMessage).toMatch(/^No API key .* shell .*"local"/);
      expect(customProxyFor(VLLM_ID).start).not.toHaveBeenCalled();
    });

    it('fails loudly when the proxy cannot be built, never silently downgrading to passthrough', async () => {
      // The entry schema rejects a malformed baseUrl at the registry boundary,
      // so the surviving way to reach an unbuildable proxy is a hand-edited
      // `provider.<id>.baseUrl` override, which bypasses that schema.
      defineVllm();
      const harness = makeStrategy({
        providerKeys: { [VLLM_ID]: 'vllm-key' },
        config: { [`provider.${VLLM_ID}.baseUrl`]: 'not-a-url' },
      });
      mockCustomProxyFactory.mockImplementationOnce(() => {
        throw new Error('Custom provider base URL is not a valid URL');
      });

      const ctx = makeContext(VLLM_ID);
      const result = await harness.strategy.configure(ctx);

      expect(result.configured).toBe(false);
      expect(result.errorMessage).toContain('My vLLM Box');
      // The OpenAI-lane entry must NOT be handed to the Anthropic passthrough.
      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBeUndefined();
      expect(
        harness.providerModels.switchActiveProvider,
      ).not.toHaveBeenCalled();
    });

    it('does not hijack a built-in proxy provider owned by another strategy', async () => {
      // LM Studio is configured by LocalProxyStrategy. ApiKeyStrategy must not build a custom proxy for it.
      const harness = makeStrategy({ providerKeys: {} });

      await harness.strategy.configure(makeContext('lm-studio'));

      expect(mockCustomProxyFactory).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // User-defined entries, Anthropic lane (requiresProxy: false)
  //
  // These need no proxy at all — they ride the same direct-passthrough path as
  // Z.AI/Requesty, with no code specific to custom entries involved.
  // -------------------------------------------------------------------------

  describe('custom provider, Anthropic lane (requiresProxy: false)', () => {
    const REQUESTY_ID = 'custom-requesty-eu';

    it('takes the passthrough path: entry base URL + entry auth env var, no proxy', async () => {
      defineCustomProvider({
        id: REQUESTY_ID,
        name: 'Requesty (EU)',
        baseUrl: 'https://router.eu.requesty.ai',
        lane: 'anthropic',
      });
      const harness = makeStrategy({
        providerKeys: { [REQUESTY_ID]: 'requesty-key' },
      });

      const ctx = makeContext(REQUESTY_ID);
      const result = await harness.strategy.configure(ctx);

      expect(mockCustomProxyFactory).not.toHaveBeenCalled();
      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        'https://router.eu.requesty.ai',
      );
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBe('requesty-key');
      expectNoGlobalAuthEnvWrites();
      expect(harness.providerModels.switchActiveProvider).toHaveBeenCalledWith(
        REQUESTY_ID,
        { apiKey: 'requesty-key' },
      );
      expect(result.configured).toBe(true);
      expect(result.details[0]).toContain('Requesty (EU)');
    });

    it('honours ANTHROPIC_API_KEY as the entry auth env var', async () => {
      defineCustomProvider({
        id: 'x-api-key-gateway',
        name: 'Header Gateway',
        baseUrl: 'https://gw.example.com',
        lane: 'anthropic',
        authEnvVar: 'ANTHROPIC_API_KEY',
      });
      const harness = makeStrategy({
        providerKeys: { 'x-api-key-gateway': 'gw-key' },
      });

      const ctx = makeContext('x-api-key-gateway');
      const result = await harness.strategy.configure(ctx);

      expect(result.providerEnv?.ANTHROPIC_API_KEY).toBe('gw-key');
      // ...on `providerEnv` only. The former global write exported the real
      // gateway key to every spawned child process (#1715).
      expectNoGlobalAuthEnvWrites();
    });

    it('prefers a provider.<id>.baseUrl override over the entry base URL', async () => {
      defineCustomProvider({
        id: REQUESTY_ID,
        name: 'Requesty (EU)',
        baseUrl: 'https://router.eu.requesty.ai',
        lane: 'anthropic',
      });
      const harness = makeStrategy({
        providerKeys: { [REQUESTY_ID]: 'requesty-key' },
        config: {
          [`provider.${REQUESTY_ID}.baseUrl`]: 'https://router.requesty.ai',
        },
      });

      const ctx = makeContext(REQUESTY_ID);
      const result = await harness.strategy.configure(ctx);

      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        'https://router.requesty.ai',
      );
    });

    // Reproduces the doubled "/v1/v1" path found while setting up a custom
    // "Unsloth Local" provider: the Claude Agent SDK always appends
    // `/v1/messages` to `ANTHROPIC_BASE_URL`, so an entry base URL the user
    // saved WITH a trailing `/v1` must have that segment stripped before it
    // reaches the SDK.
    it('strips a trailing /v1 segment from the entry base URL', async () => {
      defineCustomProvider({
        id: 'unsloth-local',
        name: 'Unsloth Local',
        baseUrl: 'http://127.0.0.1:8888/v1',
        lane: 'anthropic',
      });
      const harness = makeStrategy({
        providerKeys: { 'unsloth-local': 'local-key' },
      });

      const ctx = makeContext('unsloth-local');
      const result = await harness.strategy.configure(ctx);

      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        'http://127.0.0.1:8888',
      );
    });

    it('stops a running built-in proxy when switching to a custom passthrough entry', async () => {
      defineCustomProvider({
        id: REQUESTY_ID,
        name: 'Requesty (EU)',
        baseUrl: 'https://router.eu.requesty.ai',
        lane: 'anthropic',
      });
      const harness = makeStrategy({
        providerKeys: { [REQUESTY_ID]: 'requesty-key' },
      });
      harness.openRouterProxy.isRunning.mockReturnValue(true);

      await harness.strategy.configure(makeContext(REQUESTY_ID));

      expect(harness.openRouterProxy.stop).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // teardown()
  // -------------------------------------------------------------------------

  describe('teardown()', () => {
    it('stops the OpenRouter proxy when it was left running', async () => {
      const harness = makeStrategy();
      harness.openRouterProxy.isRunning.mockReturnValue(true);

      await harness.strategy.teardown();

      expect(harness.openRouterProxy.stop).toHaveBeenCalledTimes(1);
    });

    it('is a no-op when the OpenRouter proxy is not running', async () => {
      const harness = makeStrategy();
      harness.openRouterProxy.isRunning.mockReturnValue(false);

      await harness.strategy.teardown();

      expect(harness.openRouterProxy.stop).not.toHaveBeenCalled();
    });

    it('swallows stop() errors (best-effort) and logs a warning', async () => {
      const harness = makeStrategy();
      harness.openRouterProxy.isRunning.mockReturnValue(true);
      harness.openRouterProxy.stop.mockRejectedValueOnce(
        new Error('shutdown flaky'),
      );

      await expect(harness.strategy.teardown()).resolves.toBeUndefined();
      expect(harness.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Failed to stop OpenRouter proxy'),
      );
    });
  });
});
