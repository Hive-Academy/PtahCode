import 'reflect-metadata';

import type {
  Logger,
  ConfigManager,
  IAuthSecretsService,
} from '@ptah-extension/vscode-core';
import {
  OLLAMA_AUTH_TOKEN_PLACEHOLDER,
  getAnthropicProvider,
  type ProviderTierScope,
} from '@ptah-extension/shared';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import {
  createMockConfigManager,
  createMockAuthSecretsService,
  type MockConfigManager,
  type MockAuthSecretsService,
} from '@ptah-extension/vscode-core/testing';

import { ProviderAuthResolver } from './provider-auth-resolver';
import { ProviderAuthError } from './provider-auth.error';
import { ProviderQuotaError } from './provider-quota.error';
import {
  ProviderQuotaStore,
  PROVIDER_QUOTA_DEFAULT_COOLDOWN_MS,
} from './provider-quota.store';
import type { CuratorProxyManager } from './curator-proxy-manager';
import { ProviderModelsService } from '../provider-models.service';
import type { IOpenRouterAuthService } from '../providers/openrouter/openrouter-provider.types';

function asLogger(mock: MockLogger): Logger {
  return mock as unknown as Logger;
}
function asConfig(mock: MockConfigManager): ConfigManager {
  return mock as unknown as ConfigManager;
}

type ProviderModelsSurface = Pick<
  ProviderModelsService,
  | 'resolveActiveProviderId'
  | 'getModelTiers'
  | 'getLiveDerivedTiers'
  | 'getCachedModelIds'
  | 'resolveEffectiveTiers'
>;

type TierMap = Partial<Record<'sonnet' | 'opus' | 'haiku', string>>;
type ProxyManagerSurface = Pick<
  CuratorProxyManager,
  'ensureProxy' | 'isProxyProvider'
>;

interface Harness {
  resolver: ProviderAuthResolver;
  authSecrets: MockAuthSecretsService;
  config: MockConfigManager;
  /** This harness's OWN quota store — never the process-wide singleton. */
  quota: ProviderQuotaStore;
  ensureProxy: jest.Mock;
  /** Records the `(providerId, scope)` pairs the resolver read tiers for. */
  getModelTiers: jest.Mock;
  /** Records which providers the resolver asked for a live-catalogue derivation. */
  getLiveDerivedTiers: jest.Mock;
  logger: MockLogger;
}

function createHarness(opts: {
  activeProviderId: string;
  credentials?: Record<string, string>;
  providerKeys?: Record<string, string>;
  configValues?: Record<string, unknown>;
  proxyUrl?: string;
  openRouterAuthed?: boolean;
  /**
   * Persisted tier overrides, keyed by provider id then scope. A scope with
   * no entry reads back as all-nulls, which is what a lane sees before the
   * user has pinned anything.
   */
  tierOverrides?: Record<string, Partial<Record<ProviderTierScope, TierMap>>>;
  /**
   * What `ProviderModelsService.getLiveDerivedTiers` returns per provider — the
   * tiers that provider's OWN catalogue implies. Absent means `{}`, which is
   * what a provider with no catalogue on hand yields and what every case
   * written before TASK_2026_262 assumed.
   */
  derivedTiers?: Record<string, TierMap>;
  knownModelIds?: Record<string, string[]>;
  /**
   * Providers already cooling down from a 429 when the case starts, keyed by
   * registry id. The value is the raw `retry-after` header the upstream sent,
   * or `undefined` for the normal bare case.
   */
  rateLimited?: Record<string, string | undefined>;
}): Harness {
  const logger = createMockLogger();
  const config = createMockConfigManager({ values: opts.configValues ?? {} });
  const authSecrets = createMockAuthSecretsService({
    credentials: opts.credentials,
    providerKeys: opts.providerKeys,
  });

  const getModelTiers = jest.fn(
    (providerId: string, scope: ProviderTierScope) => {
      const overrides = opts.tierOverrides?.[providerId]?.[scope] ?? {};
      return {
        sonnet: overrides.sonnet ?? null,
        opus: overrides.opus ?? null,
        haiku: overrides.haiku ?? null,
      };
    },
  );
  const getLiveDerivedTiers = jest.fn(
    (providerId: string) => opts.derivedTiers?.[providerId] ?? {},
  );
  const providerModels = {
    resolveActiveProviderId: jest.fn(() => opts.activeProviderId),
    getModelTiers,
    getLiveDerivedTiers,
    resolveEffectiveTiers:
      ProviderModelsService.prototype.resolveEffectiveTiers,
    logger: asLogger(logger),
    getCachedModelIds: jest.fn(
      (providerId: string) => opts.knownModelIds?.[providerId] ?? null,
    ),
  } satisfies ProviderModelsSurface & { logger: Logger };

  const ensureProxy = jest.fn(async () => ({
    url: opts.proxyUrl ?? 'http://127.0.0.1:51234',
    token: 'test-proxy-token',
  }));
  const proxyManager: ProxyManagerSurface = {
    ensureProxy,
    isProxyProvider: jest.fn(() => true),
  };

  const openRouterAuth = {
    isAuthenticated: jest.fn(async () => opts.openRouterAuthed ?? true),
  } as unknown as IOpenRouterAuthService;
  // A fresh store per harness. The production one is a module singleton and a
  // shared instance across cases would make the quota specs order-dependent.
  const quota = new ProviderQuotaStore();
  for (const [providerId, retryAfter] of Object.entries(
    opts.rateLimited ?? {},
  )) {
    quota.recordRateLimit(providerId, retryAfter);
  }

  const resolver = new ProviderAuthResolver(
    asLogger(logger),
    asConfig(config),
    authSecrets as unknown as IAuthSecretsService,
    providerModels as unknown as ProviderModelsService,
    proxyManager as unknown as CuratorProxyManager,
    openRouterAuth,
    quota,
  );

  return {
    resolver,
    authSecrets,
    config,
    quota,
    ensureProxy,
    getModelTiers,
    getLiveDerivedTiers,
    logger,
  };
}

describe('ProviderAuthResolver.resolve', () => {
  it('returns null for an empty provider id (ride the active provider)', async () => {
    const { resolver } = createHarness({ activeProviderId: 'anthropic' });
    await expect(resolver.resolve('')).resolves.toBeNull();
  });

  it('returns null when the requested provider IS the active provider', async () => {
    const { resolver } = createHarness({ activeProviderId: 'z-ai' });
    await expect(resolver.resolve('z-ai')).resolves.toBeNull();
  });

  it('api-key (Anthropic direct) sets ANTHROPIC_API_KEY and no base url', async () => {
    const { resolver } = createHarness({
      activeProviderId: 'z-ai',
      credentials: { apiKey: 'sk-ant-curator' },
    });
    const result = await resolver.resolve('anthropic');
    expect(result).not.toBeNull();
    expect(result?.env.ANTHROPIC_API_KEY).toBe('sk-ant-curator');
    expect(result?.env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(result?.baseUrl).toBeUndefined();
  });

  it('api-key (Anthropic direct) throws ProviderAuthError when key missing', async () => {
    const { resolver } = createHarness({ activeProviderId: 'z-ai' });
    await expect(resolver.resolve('anthropic')).rejects.toBeInstanceOf(
      ProviderAuthError,
    );
  });

  it('third-party api-key sets base url + provider auth env var + tier envs', async () => {
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
    });
    const result = await resolver.resolve('z-ai');
    expect(result).not.toBeNull();
    expect(result?.env.ANTHROPIC_BASE_URL).toBe(
      'https://api.z.ai/api/anthropic',
    );
    // Z.AI authenticates with a bearer, so only ANTHROPIC_AUTH_TOKEN is set.
    expect(result?.env.ANTHROPIC_AUTH_TOKEN).toBe('zai-key');
    expect(result?.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe(
      getAnthropicProvider('z-ai')?.defaultTiers?.sonnet,
    );
    expect(result?.env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('an unknown provider id (the retired moonshot) throws without reading a key', async () => {
    const { resolver, authSecrets } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { moonshot: 'stale-moonshot-key' },
    });
    await expect(resolver.resolve('moonshot')).rejects.toBeInstanceOf(
      ProviderAuthError,
    );
    expect(authSecrets.getProviderKey).not.toHaveBeenCalled();
  });

  it.each(['', 'github-copilot'])('rejects the retired active Copilot selection (%s) before reading a key', async (requested) => {
    const { resolver, authSecrets, ensureProxy } = createHarness({
      activeProviderId: 'github-copilot',
      providerKeys: { 'github-copilot': 'stale-copilot-key' },
    });
    await expect(resolver.resolve(requested)).rejects.toMatchObject({
      name: 'ProviderAuthError',
      providerId: 'github-copilot',
      message: expect.stringContaining('not available in this version'),
    });
    expect(authSecrets.getCredential).not.toHaveBeenCalled();
    expect(authSecrets.getProviderKey).not.toHaveBeenCalled();
    expect(ensureProxy).not.toHaveBeenCalled();
  });

  it('refuses the native Copilot provider on the Claude SDK auth path', async () => {
    const { resolver, authSecrets, ensureProxy } = createHarness({
      activeProviderId: 'copilot-cli',
    });
    await expect(resolver.resolve('')).rejects.toMatchObject({
      name: 'AuthRequiredError',
      providerId: 'copilot-cli',
    });
    expect(authSecrets.getProviderKey).not.toHaveBeenCalled();
    expect(ensureProxy).not.toHaveBeenCalled();
  });

  it('an unknown provider id (the retired kimi-code) throws without reading a key, and never falls back to the default provider host', async () => {
    // Same fail-closed guard as the `moonshot` case above (TASK_2026_2350):
    // `kimi-code` is retired from the registry, so `resolve('kimi-code')`
    // must refuse before `getProviderBaseUrl`/`getProviderAuthEnvVar` can
    // silently route a stale stored key to the DEFAULT provider's host.
    const { resolver, authSecrets } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'kimi-code': 'stale-kimi-code-key' },
    });
    const attempt = resolver.resolve('kimi-code');
    await expect(attempt).rejects.toBeInstanceOf(ProviderAuthError);
    await expect(attempt).rejects.toThrow(
      "Provider 'kimi-code' is not available in this version of Ptah. Choose a provider in Settings.",
    );
    expect(authSecrets.getProviderKey).not.toHaveBeenCalled();
  });

  it('refuses to inherit when the SAVED ACTIVE provider itself is a retired id', async () => {
    // P1's finding (TASK_2026_2337_6d89): the two `return null` ("ride the
    // active provider") branches sit ABOVE the registry check, so a session
    // whose saved anthropicProviderId is a retired id (here kimi-code) must
    // still refuse on an inherit call, not silently answer "usable".
    const { resolver, authSecrets } = createHarness({
      activeProviderId: 'kimi-code',
      providerKeys: { 'kimi-code': 'stale-kimi-code-key' },
    });
    const inherited = resolver.resolve('');
    await expect(inherited).rejects.toBeInstanceOf(ProviderAuthError);
    await expect(inherited).rejects.toThrow(
      "Provider 'kimi-code' is not available in this version of Ptah. Choose a provider in Settings.",
    );

    const namedActive = resolver.resolve('kimi-code');
    await expect(namedActive).rejects.toBeInstanceOf(ProviderAuthError);
    expect(authSecrets.getProviderKey).not.toHaveBeenCalled();
  });

  it('third-party api-key honors a provider.<id>.baseUrl override', async () => {
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
      configValues: { 'provider.z-ai.baseUrl': 'https://custom.example/' },
    });
    const result = await resolver.resolve('z-ai');
    expect(result?.env.ANTHROPIC_BASE_URL).toBe('https://custom.example/');
    expect(result?.baseUrl).toBe('https://custom.example/');
  });

  it('third-party api-key throws ProviderAuthError when provider key missing', async () => {
    const { resolver } = createHarness({ activeProviderId: 'anthropic' });
    await expect(resolver.resolve('z-ai')).rejects.toBeInstanceOf(
      ProviderAuthError,
    );
  });

  it('proxy class calls ensureProxy and sets proxy url + placeholder token', async () => {
    const { resolver, ensureProxy } = createHarness({
      activeProviderId: 'anthropic',
      proxyUrl: 'http://127.0.0.1:60001',
    });
    const result = await resolver.resolve('openrouter');
    expect(ensureProxy).toHaveBeenCalledWith('openrouter');
    expect(result?.env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:60001');
    expect(result?.env.ANTHROPIC_AUTH_TOKEN).toBe(
      'test-proxy-token',
    );
    expect(result?.baseUrl).toBe('http://127.0.0.1:60001');
  });

  it('proxy class throws ProviderAuthError when unauthenticated', async () => {
    const { resolver, ensureProxy } = createHarness({
      activeProviderId: 'anthropic',
      openRouterAuthed: false,
    });
    await expect(resolver.resolve('openrouter')).rejects.toBeInstanceOf(
      ProviderAuthError,
    );
    expect(ensureProxy).not.toHaveBeenCalled();
  });

  it('inherits the active CLI login for an explicit CLI connection', async () => {
    const { resolver } = createHarness({ activeProviderId: 'claude-cli' });
    await expect(resolver.resolve('claude-cli')).resolves.toBeNull();
  });

  it('legacy CLI pin yields an empty auth env (no base url / token)', async () => {
    const { resolver } = createHarness({ activeProviderId: 'anthropic' });
    const result = await resolver.resolve('claudeCli');
    expect(result).not.toBeNull();
    expect(result?.env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(result?.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(result?.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  /**
   * TASK_2026_172 Issue 1. `resolve()` routes off `resolveStrategy`, so the
   * claude-cli misroute reached the curator too: the provider fell into
   * `resolveLocalNative`, whose `getProviderBaseUrl('claude-cli')` returns the
   * entry's empty `baseUrl` — i.e. the curator ran with
   * `ANTHROPIC_BASE_URL: ''`, which overrides the ambient `~/.claude` login
   * rather than inheriting it. The `nativeAuth` route sends it to
   * `resolveCli()` instead, which is the empty-env path.
   */
  it("curator on the 'claude-cli' provider inherits the ambient login (empty auth env, no tier overrides)", async () => {
    const { resolver } = createHarness({ activeProviderId: 'z-ai' });
    const result = await resolver.resolve('claude-cli');

    expect(result).not.toBeNull();
    expect(result?.env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(result?.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(result?.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(result?.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBeUndefined();
    expect(result?.baseUrl).toBeUndefined();
  });

  it("curator on 'ollama' still gets the local base url — the claude-cli fix is scoped to nativeAuth", async () => {
    const { resolver } = createHarness({ activeProviderId: 'anthropic' });
    const result = await resolver.resolve('ollama');

    expect(result?.env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:11434');
    expect(result?.baseUrl).toBe('http://127.0.0.1:11434');
  });
});

describe('ProviderAuthResolver.buildLaneEnv', () => {
  const ORIGINAL_ENV = process.env;

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it('strips the three chat auth vars and preserves PATH', () => {
    process.env = {
      ...ORIGINAL_ENV,
      PATH: '/usr/local/bin:/usr/bin',
      ANTHROPIC_API_KEY: 'chat-key',
      ANTHROPIC_AUTH_TOKEN: 'chat-token',
      ANTHROPIC_BASE_URL: 'http://chat-proxy',
    };
    const { resolver } = createHarness({ activeProviderId: 'anthropic' });
    const env = resolver.buildLaneEnv({
      ANTHROPIC_API_KEY: 'curator-key',
    }) as Record<string, string | undefined>;

    expect(env['PATH']).toBe('/usr/local/bin:/usr/bin');
    expect(env['ANTHROPIC_API_KEY']).toBe('curator-key');
    expect(env['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
    expect(env['ANTHROPIC_BASE_URL']).toBeUndefined();
  });

  it('leaves all three chat auth vars undefined for the CLI case', () => {
    process.env = {
      ...ORIGINAL_ENV,
      ANTHROPIC_API_KEY: 'chat-key',
      ANTHROPIC_AUTH_TOKEN: 'chat-token',
      ANTHROPIC_BASE_URL: 'http://chat-proxy',
    };
    const { resolver } = createHarness({ activeProviderId: 'anthropic' });
    const env = resolver.buildLaneEnv({}) as Record<string, string | undefined>;
    expect(env['ANTHROPIC_API_KEY']).toBeUndefined();
    expect(env['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
    expect(env['ANTHROPIC_BASE_URL']).toBeUndefined();
  });

  // ── The nine tier-METADATA vars (the other half of TASK_2026_159) ──────────
  //
  // 159 stripped the three `_MODEL` vars and left the nine `_NAME` /
  // `_DESCRIPTION` / `_SUPPORTED_CAPABILITIES` vars that
  // `ProviderModelsService.applyTierMetadata` writes for the CHAT provider.
  // `_SUPPORTED_CAPABILITIES` is an SDK ALLOWLIST, so leaving it in place let
  // the chat provider's capability list gate the curator provider's features.
  const TIER_METADATA_KEYS = [
    'ANTHROPIC_DEFAULT_OPUS_MODEL_NAME',
    'ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION',
    'ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES',
    'ANTHROPIC_DEFAULT_SONNET_MODEL_NAME',
    'ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION',
    'ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES',
    'ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME',
    'ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION',
    'ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES',
  ] as const;

  /** Ambient env carrying a chat-provider value on every stripped key. */
  function chatAmbientEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      ...ORIGINAL_ENV,
      ANTHROPIC_API_KEY: 'chat-key',
      ANTHROPIC_AUTH_TOKEN: 'chat-token',
      ANTHROPIC_BASE_URL: 'http://chat-proxy',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'chat-opus',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'chat-sonnet',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'chat-haiku',
    };
    for (const key of TIER_METADATA_KEYS) env[key] = `chat-${key}`;
    return env;
  }

  it("strips the chat provider's nine tier-metadata vars", () => {
    process.env = chatAmbientEnv();
    const { resolver } = createHarness({ activeProviderId: 'ollama-cloud' });
    const env = resolver.buildLaneEnv({}) as Record<string, string | undefined>;

    for (const key of TIER_METADATA_KEYS) {
      expect([key, env[key]]).toEqual([key, undefined]);
    }
  });

  it("strips the chat provider's _SUPPORTED_CAPABILITIES allowlist", () => {
    process.env = chatAmbientEnv();
    const { resolver } = createHarness({ activeProviderId: 'ollama-cloud' });
    const env = resolver.buildLaneEnv({
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'curator-haiku',
    }) as Record<string, string | undefined>;

    // The curator's OWN tier value survives; the chat provider's allowlist for
    // that same tier does not ride along with it.
    expect(env['ANTHROPIC_DEFAULT_HAIKU_MODEL']).toBe('curator-haiku');
    expect(
      env['ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES'],
    ).toBeUndefined();
  });

  // ── The `undefined`-PRESENCE contract ─────────────────────────────────────
  //
  // The strip only survives `sdk-query-runner.service.ts`'s
  // `{ ...process.env, ...buildTierEnvDefaults(authEnv), ...authEnv }` because
  // every stripped key is an own enumerable property whose value is
  // `undefined`, and that last spread therefore blanks the ambient value. If a
  // future refactor drops undefined-valued keys from this return — a JSON
  // round-trip, `Object.fromEntries(...filter(Boolean))`, a Zod `.parse()`, a
  // `structuredClone` across IPC — the key vanishes from the spread and the
  // chat provider's `process.env` value survives untouched.
  //
  // `toBeUndefined()` CANNOT catch that: it passes for an absent key too.
  // These two tests use `hasOwnProperty` and the re-spread itself.
  describe('the undefined-presence contract', () => {
    it('keeps every stripped key PRESENT with an undefined value', () => {
      process.env = chatAmbientEnv();
      const { resolver } = createHarness({ activeProviderId: 'ollama-cloud' });
      const env = resolver.buildLaneEnv({}) as Record<
        string,
        string | undefined
      >;

      const stripped = [
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_AUTH_TOKEN',
        'ANTHROPIC_BASE_URL',
        'ANTHROPIC_DEFAULT_OPUS_MODEL',
        'ANTHROPIC_DEFAULT_SONNET_MODEL',
        'ANTHROPIC_DEFAULT_HAIKU_MODEL',
        ...TIER_METADATA_KEYS,
      ];

      for (const key of stripped) {
        expect([
          key,
          Object.prototype.hasOwnProperty.call(env, key),
          env[key],
        ]).toEqual([key, true, undefined]);
      }
    });

    it('survives a later re-spread of ambient process.env', () => {
      process.env = chatAmbientEnv();
      const { resolver } = createHarness({ activeProviderId: 'ollama-cloud' });
      const curatorEnv = resolver.buildLaneEnv({}) as Record<
        string,
        string | undefined
      >;

      // Exactly the shape `sdk-query-runner.service.ts` builds: the FULL
      // ambient env re-spread first, the curator env last.
      const subprocessEnv: Record<string, string | undefined> = {
        ...process.env,
        ...curatorEnv,
      };

      expect(subprocessEnv['ANTHROPIC_API_KEY']).toBeUndefined();
      expect(subprocessEnv['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
      for (const key of TIER_METADATA_KEYS) {
        expect([key, subprocessEnv[key]]).toEqual([key, undefined]);
      }
    });

    it('a filtered copy does NOT survive it — this is what the contract guards', () => {
      process.env = chatAmbientEnv();
      const { resolver } = createHarness({ activeProviderId: 'ollama-cloud' });
      const curatorEnv = resolver.buildLaneEnv({}) as Record<
        string,
        string | undefined
      >;

      // The refactor the comment at `buildLaneEnv` warns about, applied
      // here so the failure mode is demonstrated rather than only described.
      const filtered = Object.fromEntries(
        Object.entries(curatorEnv).filter(([, value]) => value !== undefined),
      );
      const subprocessEnv: Record<string, string | undefined> = {
        ...process.env,
        ...filtered,
      };

      expect(subprocessEnv['ANTHROPIC_API_KEY']).toBe('chat-key');
      expect(
        subprocessEnv['ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES'],
      ).toBe('chat-ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES');
    });
  });
});

describe('ProviderAuthResolver — curator tier mapping (TASK_2026_159)', () => {
  const ORIGINAL_ENV = process.env;

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("prefers the user's persisted haiku override over the provider entry default", async () => {
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
      tierOverrides: {
        'z-ai': { mainAgent: { haiku: 'kimi-k2-turbo-preview' } },
      },
    });
    const result = await resolver.resolve('z-ai');

    expect(result?.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe(
      'kimi-k2-turbo-preview',
    );
    expect(result?.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).not.toBe(
      getAnthropicProvider('z-ai')?.defaultTiers?.haiku,
    );
  });

  it('still falls back to the provider entry default for tiers the user has not overridden', async () => {
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
      tierOverrides: {
        'z-ai': { mainAgent: { haiku: 'kimi-k2-turbo-preview' } },
      },
    });
    const result = await resolver.resolve('z-ai');

    expect(result?.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe(
      getAnthropicProvider('z-ai')?.defaultTiers?.sonnet,
    );
  });

  it("does not leak the CHAT provider's haiku mapping into a curator on a provider that has none", async () => {
    process.env = {
      ...ORIGINAL_ENV,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'ministral-3:cloud',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'kimi-k2.5:cloud',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'deepseek-v3.2:cloud',
    };
    expect(getAnthropicProvider('lm-studio')?.defaultTiers).toBeUndefined();

    const { resolver } = createHarness({ activeProviderId: 'ollama-cloud' });
    const result = await resolver.resolve('lm-studio');

    expect(result?.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBeUndefined();
    expect(result?.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBeUndefined();
    expect(result?.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBeUndefined();
  });

  it('gives a tier-less provider a haiku mapping once the user overrides it', async () => {
    const { resolver } = createHarness({
      activeProviderId: 'ollama-cloud',
      tierOverrides: { 'lm-studio': { mainAgent: { haiku: 'qwen3-4b' } } },
    });
    const result = await resolver.resolve('lm-studio');

    expect(result?.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('qwen3-4b');
  });
});

/**
 * TASK_2026_180 B1.3. The port widened by one OPTIONAL `scope` parameter so
 * background lanes can read their own persisted tier mapping without a second
 * resolver and without the pre-existing curator call site changing at all.
 */
describe('ProviderAuthResolver — tier scope (TASK_2026_180)', () => {
  const ORIGINAL_ENV = process.env;

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("defaults to the 'mainAgent' scope when the caller passes none", async () => {
    const { resolver, getModelTiers } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
    });

    await resolver.resolve('z-ai');

    expect(getModelTiers).toHaveBeenCalledWith('z-ai', 'mainAgent');
  });

  it("forwards an explicit 'lane' scope to the tier lookup", async () => {
    const { resolver, getModelTiers } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
    });

    await resolver.resolve('z-ai', 'lane');

    expect(getModelTiers).toHaveBeenCalledWith('z-ai', 'lane');
    expect(getModelTiers).not.toHaveBeenCalledWith('z-ai', 'mainAgent');
  });

  it("reads the lane mapping, not the user's mainAgent remap", async () => {
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
      tierOverrides: {
        'z-ai': {
          mainAgent: { haiku: 'foreground-haiku' },
          lane: { haiku: 'background-haiku' },
        },
      },
    });

    const result = await resolver.resolve('z-ai', 'lane');

    expect(result?.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('background-haiku');
  });

  /**
   * The "haiku tier of the selected provider" semantics, with no hardcoded
   * model id: an install that has never touched the lane pickers persists
   * nothing on the lane scope, so every tier falls through to the provider
   * entry's own `defaultTiers`.
   */
  it("falls back to the provider entry's defaultTiers when the lane scope is empty", async () => {
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
      tierOverrides: {
        'z-ai': { mainAgent: { haiku: 'foreground-haiku' } },
      },
    });

    const result = await resolver.resolve('z-ai', 'lane');
    const defaults = getAnthropicProvider('z-ai')?.defaultTiers;

    expect(result?.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe(defaults?.haiku);
    expect(result?.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe(defaults?.sonnet);
    expect(result?.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).not.toBe(
      'foreground-haiku',
    );
  });

  /**
   * Risk R7. `getActiveProviderId` matches registry entries by hostname
   * SUBSTRING of `ANTHROPIC_BASE_URL`, ignoring port, so a local-proxy lane can
   * be identified as another provider entirely. Fixing that matcher is a
   * tracked follow-up; the mitigation carried here is that a lane always
   * leaves with explicit `ANTHROPIC_DEFAULT_*_MODEL` values, so downstream tier
   * resolution never has to consult the match at all.
   */
  it('leaves a proxy-class lane with explicit tier model values (R7 mitigation)', async () => {
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      proxyUrl: 'http://127.0.0.1:60001',
      tierOverrides: {
        'openrouter': {
          lane: { haiku: 'lane-haiku', sonnet: 'lane-sonnet' },
        },
      },
    });

    const result = await resolver.resolve('openrouter', 'lane');

    expect(result?.env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:60001');
    expect(result?.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('lane-haiku');
    expect(result?.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('lane-sonnet');
  });

  /**
   * Risk R2, asserted end-to-end through `resolve` rather than only on
   * `buildLaneEnv`: the strip that keeps the user's foreground credentials out
   * of a background lane is carried by keys that are PRESENT with the value
   * `undefined`. `toBeUndefined()` alone passes for an absent key too, which is
   * exactly the regression this guards.
   */
  it('returns the unused chat auth keys PRESENT-with-undefined on a lane resolve', async () => {
    process.env = {
      ...ORIGINAL_ENV,
      ANTHROPIC_API_KEY: 'foreground-key',
      ANTHROPIC_AUTH_TOKEN: 'foreground-token',
      ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES: 'foreground-caps',
    };
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
    });

    const result = await resolver.resolve('z-ai', 'lane');
    const env = result?.env as Record<string, string | undefined>;

    // Keys the lane itself supplies carry the LANE's value, never the
    // foreground one.
    expect(env['ANTHROPIC_AUTH_TOKEN']).toBe('zai-key');

    // Every key the lane does not supply is blanked by presence, not absence.
    for (const key of [
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES',
    ]) {
      expect([
        key,
        Object.prototype.hasOwnProperty.call(env, key),
        env[key],
      ]).toEqual([key, true, undefined]);
    }
  });

  /** A lane builds a snapshot. It never repoints the live chat session. */
  it('does not mutate process.env while resolving a lane', async () => {
    process.env = {
      ...ORIGINAL_ENV,
      ANTHROPIC_API_KEY: 'foreground-key',
      ANTHROPIC_BASE_URL: 'https://foreground.example',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'foreground-haiku',
    };
    const before = { ...process.env };
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
      tierOverrides: { 'z-ai': { lane: { haiku: 'lane-haiku' } } },
    });

    await resolver.resolve('z-ai', 'lane');

    expect({ ...process.env }).toEqual(before);
  });
});

/**
 * TASK_2026_262 Batch 2, task 2.2 — the link the chat-path fix could NOT reach.
 *
 * Batch 1 closed the foreground gap by giving `applyPersistedTiers` a third
 * precedence link and writing the result into the global `authEnv` +
 * `process.env`. `buildLaneEnv` blanks every one of `ALL_TIER_ENV_KEYS` out of
 * the ambient env on purpose, so that fix arrives here only to be deleted — a
 * background lane pinned to a provider with no `defaultTiers` still had no tier
 * mapping at all, and `SdkQueryRunner` resolves the lane's model against THIS
 * env (`sdk-query-runner.service.ts:292-295`). These lock in that the resolved
 * provider's own catalogue now supplies it, without weakening the strip.
 */
describe('ProviderAuthResolver — live-catalogue tiers for a lane (TASK_2026_262)', () => {
  const ORIGINAL_ENV = process.env;

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it('keeps overrides in every catalog state', async () => {
    for (const knownModelIds of [undefined, [], ['catalogue-new']]) {
      const { resolver } = createHarness({
        activeProviderId: 'anthropic',
        providerKeys: { 'z-ai': 'zai-key' },
        tierOverrides: { 'z-ai': { lane: { sonnet: 'user-choice' } } },
        knownModelIds: knownModelIds && { 'z-ai': knownModelIds },
        derivedTiers: { 'z-ai': { sonnet: 'catalogue-new' } },
      });
      const result = await resolver.resolve('z-ai', 'lane');
      expect(result?.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('user-choice');
    }
  });

  it('keeps a static default without a known live catalog or with static fallback only', async () => {
    const fallback = getAnthropicProvider('z-ai')?.defaultTiers?.sonnet;
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
      derivedTiers: { 'z-ai': { sonnet: 'catalogue-new' } },
    });
    expect(
      (await resolver.resolve('z-ai', 'lane'))?.env
        .ANTHROPIC_DEFAULT_SONNET_MODEL,
    ).toBe(fallback);
  });

  it('keeps a static default when the catalog contains its id with a trailing context suffix', async () => {
    const fallback = getAnthropicProvider('z-ai')?.defaultTiers?.sonnet;
    if (!fallback) throw new Error('Z.AI fixture needs sonnet');
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
      knownModelIds: { 'z-ai': [`${fallback}[1m]`] },
      derivedTiers: { 'z-ai': { sonnet: 'catalogue-new' } },
    });
    expect(
      (await resolver.resolve('z-ai', 'lane'))?.env
        .ANTHROPIC_DEFAULT_SONNET_MODEL,
    ).toBe(fallback);
  });

  it('uses a live tier when the static id disappears and logs once', async () => {
    const fallback = getAnthropicProvider('z-ai')?.defaultTiers?.sonnet;
    const { resolver, logger } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
      knownModelIds: { 'z-ai': ['catalogue-new'] },
      derivedTiers: { 'z-ai': { sonnet: 'catalogue-new' } },
    });
    const first = await resolver.resolve('z-ai', 'lane');
    expect(first?.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('catalogue-new');
    const replacementWarnings = () =>
      (logger.warn as jest.Mock).mock.calls.filter(
        ([message]) =>
          message === '[provider-auth] tier preference not in live catalog',
      );
    expect(replacementWarnings()).toEqual([
      [
        '[provider-auth] tier preference not in live catalog',
        {
          providerId: 'z-ai',
          tier: 'sonnet',
          preferred: fallback,
          resolved: 'catalogue-new',
          rule: 'derived',
        },
      ],
    ]);
    await resolver.resolve('z-ai', 'lane');
    expect(replacementWarnings()).toHaveLength(1);
  });

  it('keeps a static default when no live tier can replace it', async () => {
    const fallback = getAnthropicProvider('z-ai')?.defaultTiers?.sonnet;
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
      knownModelIds: { 'z-ai': ['other-model'] },
    });
    expect(
      (await resolver.resolve('z-ai', 'lane'))?.env
        .ANTHROPIC_DEFAULT_SONNET_MODEL,
    ).toBe(fallback);
  });

  /** The case lanes exist for: background work moved off the paid quota. */
  it('gives a lane on a no-defaultTiers provider a tier mapping from that provider’s own catalogue', async () => {
    expect(getAnthropicProvider('lm-studio')?.defaultTiers).toBeUndefined();

    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      derivedTiers: {
        'lm-studio': {
          opus: 'qwen3-coder-30b',
          sonnet: 'qwen3-coder-30b',
          haiku: 'gemma-3-12b',
        },
      },
    });

    const result = await resolver.resolve('lm-studio', 'lane');

    // `resolveLaneModel` returns the bare alias for a lane that names a
    // provider; this is the value that alias now resolves through.
    expect(result?.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('gemma-3-12b');
    expect(result?.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('qwen3-coder-30b');
  });

  it('lets the lane-scoped user override outrank the catalogue, and the registry map outrank it too', async () => {
    // Same precedence as the chat path and the profile resolver:
    // user tier > registry defaultTiers > live catalogue. One order, three
    // writers.
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
      tierOverrides: { 'z-ai': { lane: { haiku: 'lane-haiku' } } },
      derivedTiers: {
        'z-ai': { haiku: 'catalogue-haiku', sonnet: 'catalogue-sonnet' },
      },
    });

    const result = await resolver.resolve('z-ai', 'lane');

    expect(result?.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('lane-haiku');
    expect(result?.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe(
      getAnthropicProvider('z-ai')?.defaultTiers?.sonnet,
    );
  });

  it('never reaches for a catalogue when the static data already covers every tier', async () => {
    // Bounded work, and the reason the derivation is consulted lazily: z-ai
    // declares all three tiers, so there is no hole to fill.
    const { resolver, getLiveDerivedTiers } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
    });

    await resolver.resolve('z-ai', 'lane');

    expect(getLiveDerivedTiers).not.toHaveBeenCalled();
  });

  it('still leaves the tier absent when the provider has no catalogue either', async () => {
    // `{}` is a complete answer. The pre-262 behaviour is exactly what an
    // unreadable catalogue degrades to — never a fabricated id.
    const { resolver } = createHarness({ activeProviderId: 'anthropic' });

    const result = await resolver.resolve('lm-studio', 'lane');

    expect(result?.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBeUndefined();
  });

  it('derives from the RESOLVED provider, never the active chat one', async () => {
    // The whole point of the strip. If this ever reads the chat provider's
    // catalogue, a lane pinned to LM Studio gets OpenRouter's model ids.
    const { resolver, getLiveDerivedTiers } = createHarness({
      activeProviderId: 'openrouter',
      derivedTiers: {
        openrouter: { haiku: 'anthropic/claude-haiku-4.5' },
        'lm-studio': { haiku: 'gemma-3-12b' },
      },
    });

    const result = await resolver.resolve('lm-studio', 'lane');

    expect(result?.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('gemma-3-12b');
    expect(getLiveDerivedTiers).toHaveBeenCalledWith('lm-studio', undefined);
    expect(getLiveDerivedTiers).not.toHaveBeenCalledWith('openrouter');
  });
});

/**
 * The quota gate (TASK_2026_306 defect B).
 *
 * The load-bearing case is the FIRST one. `resolve()` answers `null` early for
 * an empty provider id and for a requested id that IS the active provider, and
 * background lanes hit both: every lane ships `provider: ''`, and the run that
 * produced this task had the exhausted subscription as the active provider. A
 * gate below those returns compiles, reads correctly, and does nothing at all
 * on the only path that mattered.
 */
describe('ProviderAuthResolver.resolve — the quota gate', () => {
  it('gates an INHERITING caller when the ACTIVE provider is cooling down (R1)', async () => {
    // `provider: ''` + an exhausted active provider. If this passes with the
    // check placed below the early returns, the check is not being reached.
    const { resolver } = createHarness({
      activeProviderId: 'openrouter',
      rateLimited: { openrouter: undefined },
    });

    await expect(resolver.resolve('')).rejects.toBeInstanceOf(
      ProviderQuotaError,
    );
  });

  it('gates a caller that NAMES the active provider while it is cooling down', async () => {
    // The second early return. Same reasoning: "you are already on it" is not
    // an answer when "it" is rate-limited.
    const { resolver } = createHarness({
      activeProviderId: 'openrouter',
      rateLimited: { openrouter: undefined },
    });

    await expect(resolver.resolve('openrouter')).rejects.toBeInstanceOf(
      ProviderQuotaError,
    );
  });

  it('gates a NON-active provider the caller asked for by id', async () => {
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      rateLimited: { 'lm-studio': undefined },
    });

    await expect(resolver.resolve('lm-studio', 'lane')).rejects.toBeInstanceOf(
      ProviderQuotaError,
    );
  });

  it('throws rather than returning null — a null would ride the exhausted quota', async () => {
    // This is the distinction the whole defect turns on: `null` means "usable,
    // inherit", and inheriting an exhausted provider is the failure.
    const { resolver } = createHarness({
      activeProviderId: 'openrouter',
      rateLimited: { openrouter: undefined },
    });

    const error = await resolver.resolve('').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderQuotaError);
    expect((error as ProviderQuotaError).name).toBe('ProviderQuotaError');
    expect((error as ProviderQuotaError).providerId).toBe('openrouter');
    expect((error as ProviderQuotaError).retryAfterMs).toBeGreaterThan(0);
    expect((error as ProviderQuotaError).retryAfterMs).toBeLessThanOrEqual(
      PROVIDER_QUOTA_DEFAULT_COOLDOWN_MS,
    );
  });

  it('carries the upstream retry-after when one arrived, not the default', async () => {
    const { resolver } = createHarness({
      activeProviderId: 'openrouter',
      rateLimited: { openrouter: '90' },
    });

    const error = (await resolver
      .resolve('')
      .catch((e: unknown) => e)) as ProviderQuotaError;
    expect(error.retryAfterMs).toBeGreaterThan(80_000);
    expect(error.retryAfterMs).toBeLessThanOrEqual(90_000);
  });

  it('names no provider in the message — the id travels on the error', async () => {
    // The reason string is written verbatim to `skill_synthesis_queue.reason`
    // and read by a user. It must be short, honest, and must not say "timed
    // out" — that is the misclassification this whole task removes.
    const { resolver } = createHarness({
      activeProviderId: 'openrouter',
      rateLimited: { openrouter: undefined },
    });

    const error = (await resolver
      .resolve('')
      .catch((e: unknown) => e)) as ProviderQuotaError;
    expect(error.message).not.toMatch(/timed out/i);
    expect(error.message).not.toContain('openrouter');
    expect(error.message).toMatch(/quota/i);
  });

  it('lets a DIFFERENT provider through while one is cooling down', async () => {
    // The gate is per provider. Gating everything would take out background
    // work on providers that are perfectly healthy.
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      providerKeys: { 'z-ai': 'zai-key' },
      rateLimited: { 'lm-studio': undefined },
    });

    await expect(resolver.resolve('z-ai', 'lane')).resolves.not.toBeNull();
  });

  it('re-opens once the cooldown expires', async () => {
    const { resolver, quota } = createHarness({
      activeProviderId: 'openrouter',
      rateLimited: { openrouter: undefined },
    });
    await expect(resolver.resolve('')).rejects.toBeInstanceOf(
      ProviderQuotaError,
    );

    jest
      .spyOn(Date, 'now')
      .mockReturnValue(Date.now() + PROVIDER_QUOTA_DEFAULT_COOLDOWN_MS + 1_000);
    try {
      expect(quota.retryAfterMs('openrouter')).toBe(0);
      await expect(resolver.resolve('')).resolves.toBeNull();
    } finally {
      jest.spyOn(Date, 'now').mockRestore();
    }
  });

  it('re-opens immediately once the provider answers again', async () => {
    const { resolver, quota } = createHarness({
      activeProviderId: 'openrouter',
      rateLimited: { openrouter: undefined },
    });
    await expect(resolver.resolve('')).rejects.toBeInstanceOf(
      ProviderQuotaError,
    );

    quota.recordSuccess('openrouter');

    await expect(resolver.resolve('')).resolves.toBeNull();
  });

  it('is inert when nothing is cooling down', async () => {
    const { resolver } = createHarness({ activeProviderId: 'openrouter' });
    await expect(resolver.resolve('')).resolves.toBeNull();
    await expect(resolver.resolve('openrouter')).resolves.toBeNull();
  });
});

describe.each(['openai-codex', 'codex-api'])('ProviderAuthResolver %s refusal', (providerId) => {
  it('surfaces an existing Codex quota cooldown before native-runtime refusal', async () => {
    const { resolver } = createHarness({
      activeProviderId: providerId,
      rateLimited: { [providerId]: '90' },
    });
    await expect(resolver.resolve('')).rejects.toMatchObject({
      name: 'ProviderQuotaError',
      providerId,
    });
  });

  it.each(['', providerId])(
    'rejects active Codex for request %j with a coded error',
    async (requested) => {
      const { resolver, authSecrets, ensureProxy } = createHarness({ activeProviderId: providerId });
      await expect(resolver.resolve(requested)).rejects.toMatchObject({
        name: 'AuthRequiredError',
        providerId,
        message: 'Codex chat requires a host with the native Codex runtime.',
      });
      expect(authSecrets.getProviderKey).not.toHaveBeenCalled();
      expect(ensureProxy).not.toHaveBeenCalled();
    },
  );

  it('rejects a Codex draft before acquiring a proxy', async () => {
    const { resolver, ensureProxy } = createHarness({
      activeProviderId: 'anthropic',
    });
    await expect(
      resolver.buildDraftOverride({
        providerId,
        authMode: providerId === 'codex-api' ? 'apiKey' : 'oauth',
      }),
    ).rejects.toMatchObject({
      name: 'AuthRequiredError',
      providerId,
    });
    expect(ensureProxy).not.toHaveBeenCalled();
  });
});

describe('ProviderAuthResolver draft endpoints', () => {
  it.each(['local-native', 'local-proxy'] as const)(
    'uses the proposed %s URL without resolving the persisted endpoint',
    async (authMode) => {
      const { resolver, ensureProxy } = createHarness({
        activeProviderId: 'anthropic',
        configValues: {
          'provider.lm-studio.baseUrl': 'http://old.example:1234',
        },
      });
      const result = await resolver.buildDraftOverride({
        providerId: 'lm-studio',
        authMode,
        baseUrl: 'http://new.example:4567',
      });
      expect(result.baseUrl).toBe('http://new.example:4567');
      expect(result.env.ANTHROPIC_BASE_URL).toBe('http://new.example:4567');
      // The override is the child's whole provider env, and the Anthropic
      // client sends nothing without a credential.
      expect(result.env.ANTHROPIC_AUTH_TOKEN).toBe(OLLAMA_AUTH_TOKEN_PLACEHOLDER);
      expect(ensureProxy).not.toHaveBeenCalled();
    },
  );
  it('falls back to persisted native resolution when no draft URL is supplied', async () => {
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      configValues: { 'provider.ollama.baseUrl': 'http://saved.example:11434' },
    });
    const result = await resolver.buildDraftOverride({
      providerId: 'ollama',
      authMode: 'local-native',
    });
    expect(result.baseUrl).toBe('http://saved.example:11434');
    expect(result.env.ANTHROPIC_AUTH_TOKEN).toBe(OLLAMA_AUTH_TOKEN_PLACEHOLDER);
  });
  it('keeps a typed credential on a draft local endpoint instead of the placeholder', async () => {
    const { resolver } = createHarness({ activeProviderId: 'anthropic' });
    const result = await resolver.buildDraftOverride({
      providerId: 'lm-studio',
      authMode: 'local-native',
      baseUrl: 'http://new.example:4567',
      credential: { kind: 'apiKey', value: 'typed-key' },
    });
    expect(Object.values(result.env)).toContain('typed-key');
    expect(Object.values(result.env)).not.toContain(OLLAMA_AUTH_TOKEN_PLACEHOLDER);
  });
  it('sends an Ollama Cloud apiKey draft straight to ollama.com, not the local daemon', async () => {
    const { resolver } = createHarness({ activeProviderId: 'anthropic' });
    const result = await resolver.buildDraftOverride({
      providerId: 'ollama-cloud',
      authMode: 'apiKey',
      credential: { kind: 'apiKey', value: 'ollama-key' },
    });
    expect(result.baseUrl).toBe('https://ollama.com');
    expect(result.env.ANTHROPIC_BASE_URL).toBe('https://ollama.com');
    expect(result.env.ANTHROPIC_AUTH_TOKEN).toBe('ollama-key');
  });
  it('keeps a saved Ollama Cloud URL override for an apiKey draft', async () => {
    const { resolver } = createHarness({
      activeProviderId: 'anthropic',
      configValues: {
        'provider.ollama-cloud.baseUrl': 'http://saved.example:11434',
      },
    });
    const result = await resolver.buildDraftOverride({
      providerId: 'ollama-cloud',
      authMode: 'apiKey',
      credential: { kind: 'apiKey', value: 'ollama-key' },
    });
    expect(result.baseUrl).toBe('http://saved.example:11434');
  });
  it('falls back to the existing local proxy when no draft URL is supplied', async () => {
    const { resolver, ensureProxy } = createHarness({
      activeProviderId: 'anthropic',
    });
    const result = await resolver.buildDraftOverride({
      providerId: 'lm-studio',
      authMode: 'local-proxy',
    });
    expect(ensureProxy).toHaveBeenCalledWith('lm-studio');
    expect(result.baseUrl).toBe('http://127.0.0.1:51234');
  });
  it('rejects a retired OAuth draft before attempting to acquire a proxy', async () => {
    const { resolver, ensureProxy } = createHarness({ activeProviderId: 'anthropic' });
    await expect(resolver.buildDraftOverride({
      providerId: 'kimi-code',
      authMode: 'oauth',
    })).rejects.toBeInstanceOf(ProviderAuthError);
    expect(ensureProxy).not.toHaveBeenCalled();
  });
  it('fails closed for an apiKey draft with a retired provider id and no base URL', async () => {
    // `getProviderBaseUrl` falls back to the default provider's host for an id
    // the registry does not know, so the draft key must never get that far.
    const { resolver } = createHarness({ activeProviderId: 'anthropic' });
    const attempt = resolver.buildDraftOverride({
      providerId: 'moonshot',
      authMode: 'apiKey',
      credential: { kind: 'apiKey', value: 'draft-key' },
    });
    await expect(attempt).rejects.toBeInstanceOf(ProviderAuthError);
    await expect(attempt).rejects.toThrow(/not available in this version/);
  });
  it('accepts an apiKey draft for an unregistered id when the draft names its base URL', async () => {
    // A draft custom entry is not in the registry yet; its explicit URL is the
    // destination, so nothing falls back to the default provider.
    const { resolver } = createHarness({ activeProviderId: 'anthropic' });
    const result = await resolver.buildDraftOverride({
      providerId: 'my-draft-endpoint',
      authMode: 'apiKey',
      baseUrl: 'https://draft.example/anthropic',
      credential: { kind: 'apiKey', value: 'draft-key' },
    });
    expect(result.baseUrl).toBe('https://draft.example/anthropic');
    expect(result.env.ANTHROPIC_BASE_URL).toBe(
      'https://draft.example/anthropic',
    );
  });

  // Reproduces the doubled "/v1/v1" path found while setting up a custom
  // "Unsloth Local" provider: the Claude Agent SDK always appends
  // `/v1/messages` to `ANTHROPIC_BASE_URL`, so a draft base URL the user typed
  // WITH a trailing `/v1` (copied from the OpenAI-style docs of a local
  // server) must have that segment stripped before the probe uses it.
  it('strips a trailing /v1 segment from a custom draft base URL', async () => {
    const { resolver } = createHarness({ activeProviderId: 'anthropic' });
    const result = await resolver.buildDraftOverride({
      providerId: 'unsloth-local',
      authMode: 'custom',
      baseUrl: 'http://127.0.0.1:8888/v1',
      credential: { kind: 'apiKey', value: 'draft-key' },
    });
    expect(result.baseUrl).toBe('http://127.0.0.1:8888');
    expect(result.env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:8888');
  });

  it.each(['local-native', 'local-proxy'] as const)(
    'strips a trailing /v1 segment from a draft %s base URL',
    async (authMode) => {
      const { resolver } = createHarness({ activeProviderId: 'anthropic' });
      const result = await resolver.buildDraftOverride({
        providerId: 'lm-studio',
        authMode,
        baseUrl: 'http://127.0.0.1:8888/v1',
      });
      expect(result.baseUrl).toBe('http://127.0.0.1:8888');
      expect(result.env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:8888');
    },
  );
});
