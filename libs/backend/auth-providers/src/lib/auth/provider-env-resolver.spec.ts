/**
 * The per-scope provider env resolver (#1715, batch B5).
 *
 * The load-bearing tests here are the two the plan calls out by name:
 * - the module **contains no `process.env` reference at all** (criterion 2),
 *   strengthened from "no write" because the old resolver's leak was a
 *   *read* (`{ ...process.env }`);
 * - `resolve()` **starts no proxy** (criterion 3), which is what makes it
 *   safe to call on a chat hot path.
 */

import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getAnthropicProvider, type AuthScope } from '@ptah-extension/shared';
import { DraftVerificationService } from './draft-verification.service';
import { ProviderAuthResolver } from './provider-auth-resolver';
import { ProviderEnvResolver } from './provider-env-resolver';
import { ProviderProxyPool } from './provider-proxy-pool';
import { ApiKeyStrategy } from './strategies/api-key.strategy';
import { ProviderAuthError } from './provider-auth.error';
import { ProviderQuotaError } from './provider-quota.error';

type Mutable = Record<string, unknown>;

const laneScope = (providerId: string): AuthScope => ({
  kind: 'lane',
  laneId: 'lane-1',
  providerId,
});

function makeHarness(overrides: Mutable = {}) {
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const config = { get: jest.fn().mockReturnValue(undefined) };
  const authSecrets = {
    getCredential: jest.fn().mockResolvedValue('sk-ant-direct'),
    getProviderKey: jest.fn().mockResolvedValue('sk-provider'),
  };
  const providerModels = {
    getModelTiers: jest.fn().mockReturnValue({}),
    resolveEffectiveTiers: jest
      .fn()
      .mockReturnValue({ sonnet: 's', opus: 'o', haiku: 'h' }),
  };
  const proxies = {
    ensureProxy: jest
      .fn()
      .mockResolvedValue({ url: 'http://127.0.0.1:1', token: 'tok' }),
    getRunningProxy: jest.fn().mockReturnValue(null),
  };
  const openRouterAuth = { isAuthenticated: jest.fn().mockResolvedValue(true) };
  const quota = { retryAfterMs: jest.fn().mockReturnValue(0) };
  const apiKeyProxyBindings: unknown[] = [];
  const deps = {
    logger,
    config,
    authSecrets,
    providerModels,
    proxies,
    openRouterAuth,
    quota,
    apiKeyProxyBindings,
    ...overrides,
  };
  const resolver = new ProviderEnvResolver(
    deps.logger as never,
    deps.config as never,
    deps.authSecrets as never,
    deps.providerModels as never,
    deps.proxies as never,
    deps.openRouterAuth as never,
    deps.quota as never,
    deps.apiKeyProxyBindings as never,
  );
  return { resolver, ...deps };
}

describe.each(['gemini-api', 'antigravity-cli', 'openai-codex', 'codex-api'])(
  'native connection %s',
  (providerId) => {
    const sentinel = 'NATIVE_KEY_SENTINEL';

    it('returns an empty env without using generic credentials or proxies', async () => {
      const h = makeHarness();
      h.authSecrets.getProviderKey.mockResolvedValue(sentinel);
      const findBinding = jest.spyOn(h.apiKeyProxyBindings, 'find');
      const env = await h.resolver.resolve(laneScope(providerId));
      expect(env).toMatchObject({ providerId, scopeKind: 'lane' });
      expect(env.vars).toEqual({});
      expect(env.emptyReason).toMatch(/native runtime|app-server/i);
      expect(JSON.stringify(env)).not.toContain(sentinel);
      expect(h.authSecrets.getCredential).not.toHaveBeenCalled();
      expect(h.authSecrets.getProviderKey).not.toHaveBeenCalled();
      expect(h.proxies.ensureProxy).not.toHaveBeenCalled();
      expect(h.proxies.getRunningProxy).not.toHaveBeenCalled();
      if (providerId !== 'antigravity-cli') expect(findBinding).not.toHaveBeenCalled();

      h.authSecrets.getCredential.mockResolvedValue('CLAUDE_KEY_SENTINEL');
      const claude = await h.resolver.resolve(laneScope('anthropic'));
      expect(claude.vars).toEqual({ ANTHROPIC_API_KEY: 'CLAUDE_KEY_SENTINEL' });
      expect(JSON.stringify(claude)).not.toContain(sentinel);
      for (const log of Object.values(h.logger)) {
        expect(JSON.stringify(log.mock.calls)).not.toContain(sentinel);
      }
    });

    it('refuses generic auth, proxies and draft probes before any key read or SDK call', async () => {
      const h = makeHarness();
      h.authSecrets.getProviderKey.mockResolvedValue(sentinel);
      const models = {
        ...h.providerModels,
        resolveActiveProviderId: () => providerId,
      };
      const common = [h.logger as never, h.config as never, h.authSecrets as never] as const;
      const auth = new ProviderAuthResolver(
        ...common,
        models as never,
        h.proxies as never,
        h.openRouterAuth as never,
        h.quota as never,
      );
      const pool = new ProviderProxyPool(...common, h.openRouterAuth as never);
      const createProxy = jest.spyOn(
        pool as unknown as { createProxy(): Promise<unknown> },
        'createProxy',
      );
      const strategy = new ApiKeyStrategy(...common, models as never, [], {} as never);
      const execute = jest.fn();
      const drafts = new DraftVerificationService(
        h.logger as never,
        models as never,
        auth,
        { execute } as never,
        h.authSecrets as never,
      );
      const credential = { kind: 'apiKey', value: sentinel } as const;
      const draft = { providerId, authMode: 'apiKey', credential } as const;
      const provider = getAnthropicProvider(providerId);
      if (!provider) throw new Error(`Missing provider ${providerId}`);
      const refusal = {
        name: 'AuthRequiredError',
        providerId,
        message: expect.not.stringContaining(sentinel),
      };
      await expect(auth.resolve(providerId)).rejects.toMatchObject(refusal);
      await expect(auth.resolve('')).rejects.toMatchObject(refusal);
      await expect(auth.buildDraftOverride(draft)).rejects.toMatchObject(refusal);
      await expect(h.resolver.ensureProxy(providerId)).rejects.toMatchObject(refusal);
      await expect(pool.acquire('/ws', providerId, provider)).rejects.toMatchObject(refusal);

      const configured = await strategy.configure({
        providerId,
        envSnapshot: { ANTHROPIC_API_KEY: sentinel },
      });
      expect(configured.configured).toBe(false);
      expect(JSON.stringify(configured)).not.toContain(sentinel);
      for (const input of [credential, { kind: 'stored' } as const]) {
        const result = await drafts.verify({
          ...draft,
          probeId: input.kind,
          credential: input,
        });
        expect(result).toMatchObject({
          outcome: 'failed',
          reason: 'credential-rejected',
          modelUsed: null,
          latencyMs: null,
        });
        expect(JSON.stringify(result)).not.toContain(sentinel);
      }
      expect(execute).not.toHaveBeenCalled();
      expect(createProxy).not.toHaveBeenCalled();
      expect(h.authSecrets.getCredential).not.toHaveBeenCalled();
      expect(h.authSecrets.getProviderKey).not.toHaveBeenCalled();
      expect(h.proxies.ensureProxy).not.toHaveBeenCalled();
      expect(h.proxies.getRunningProxy).not.toHaveBeenCalled();
      for (const log of Object.values(h.logger)) {
        expect(JSON.stringify(log.mock.calls)).not.toContain(sentinel);
      }
    });
  },
);

describe('ProviderEnvResolver purity', () => {
  it('the module code contains no process.env reference at all', () => {
    // Criterion 2, strengthened (R-G): the OLD resolver passed a
    // "no process.env WRITE" check precisely because its leak was a read,
    // `const base = { ...process.env }`. A read is the failure mode.
    //
    // Comments are stripped first: this file documents what it does NOT do,
    // and naming `process.env` in prose is the documentation working.
    const source = readFileSync(
      join(__dirname, 'provider-env-resolver.ts'),
      'utf8',
    );
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/process\s*\.\s*env/);
    // Guard the guard: the stripper must not have eaten the body.
    expect(code).toMatch(/class ProviderEnvResolver/);
  });

  it('resolves without touching the ambient environment', async () => {
    const previous = process.env['ANTHROPIC_BASE_URL'];
    process.env['ANTHROPIC_BASE_URL'] = 'https://ambient.example';
    try {
      const h = makeHarness();
      const env = await h.resolver.resolve(laneScope('anthropic'));
      // The ambient value is neither read into the result nor written over.
      expect(env.vars).not.toHaveProperty('ANTHROPIC_BASE_URL');
      expect(process.env['ANTHROPIC_BASE_URL']).toBe('https://ambient.example');
    } finally {
      if (previous === undefined) delete process.env['ANTHROPIC_BASE_URL'];
      else process.env['ANTHROPIC_BASE_URL'] = previous;
    }
  });
});

describe('ProviderEnvResolver.resolve', () => {
  it('uses the CLI credential store without looking up a key', async () => {
    const h = makeHarness();
    const env = await h.resolver.resolve(laneScope('claude-cli'));
    expect(env.providerId).toBe('claude-cli');
    expect(env.vars).toEqual({});
    expect(h.authSecrets.getCredential).not.toHaveBeenCalled();
    expect(h.authSecrets.getProviderKey).not.toHaveBeenCalled();
  });

  it('rejects an auth method passed as a provider id', async () => {
    const h = makeHarness();
    await expect(h.resolver.resolve(laneScope('claudeCli'))).rejects.toThrow(
      'Unknown provider: claudeCli',
    );
  });

  it('returns a frozen, positive env for direct Anthropic', async () => {
    const h = makeHarness();
    const env = await h.resolver.resolve(laneScope('anthropic'));
    expect(env.vars).toEqual({ ANTHROPIC_API_KEY: 'sk-ant-direct' });
    expect(Object.isFrozen(env)).toBe(true);
    expect(env.providerId).toBe('anthropic');
    expect(env.scopeKind).toBe('lane');
  });

  it('refuses direct Anthropic with no stored key', async () => {
    const h = makeHarness({
      authSecrets: {
        getCredential: jest.fn().mockResolvedValue(''),
        getProviderKey: jest.fn(),
      },
    });
    const result = h.resolver.resolve(laneScope('anthropic'));
    await expect(result).rejects.toThrow(ProviderAuthError);
    await expect(result).rejects.toThrow('Anthropic API key is not configured.');
  });

  it('emits no ANTHROPIC_BASE_URL for direct Anthropic (O-7)', async () => {
    // Emitting a canonical base URL would override a user's own ambient
    // gateway, which the user chose to keep at Gate 2.
    const h = makeHarness();
    const env = await h.resolver.resolve(laneScope('anthropic'));
    expect(Object.keys(env.vars)).toEqual(['ANTHROPIC_API_KEY']);
  });

  it('gates on the 429 cooldown before anything else', async () => {
    const h = makeHarness({
      quota: { retryAfterMs: jest.fn().mockReturnValue(120_000) },
    });
    await expect(h.resolver.resolve(laneScope('anthropic'))).rejects.toThrow(
      ProviderQuotaError,
    );
    // Short-circuits: no credential is read for a run that cannot proceed.
    expect(h.authSecrets.getCredential).not.toHaveBeenCalled();
  });

  it('treats Codex as a first-class empty env, not a failure', async () => {
    const h = makeHarness();
    const env = await h.resolver.resolve(laneScope('codex'));
    expect(env.providerId).toBe('codex');
    expect(h.authSecrets.getProviderKey).not.toHaveBeenCalled();
    expect(h.proxies.ensureProxy).not.toHaveBeenCalled();
    expect(env.vars).toEqual({});
    expect(env.emptyReason).toMatch(/app-server/i);
  });

  it('refuses an unknown provider by name', async () => {
    const h = makeHarness();
    await expect(
      h.resolver.resolve(laneScope('not-a-provider')),
    ).rejects.toThrow(/Unknown provider/);
  });
});

describe('ProviderEnvResolver and proxy providers', () => {
  it('never starts a proxy while resolving', async () => {
    // Criterion 3. A spawn finds a binding or is refused; it does not open
    // a socket on a hot path.
    const h = makeHarness();
    await expect(h.resolver.resolve(laneScope('openrouter'))).rejects.toThrow(
      /never starts one/,
    );
    expect(h.proxies.ensureProxy).not.toHaveBeenCalled();
  });

  it('uses a proxy binding that already exists', async () => {
    const h = makeHarness({
      proxies: {
        ensureProxy: jest.fn(),
        getRunningProxy: jest
          .fn()
          .mockReturnValue({ url: 'http://127.0.0.1:41000', token: 'tok' }),
      },
    });
    const env = await h.resolver.resolve(laneScope('openrouter'));
    expect(env.vars['ANTHROPIC_BASE_URL']).toBe('http://127.0.0.1:41000');
    expect(env.vars['ANTHROPIC_AUTH_TOKEN']).toBe('tok');
    expect(h.proxies.ensureProxy).not.toHaveBeenCalled();
  });

  it('refuses an unauthenticated OpenRouter before looking for a proxy', async () => {
    const h = makeHarness({
      openRouterAuth: { isAuthenticated: jest.fn().mockResolvedValue(false) },
    });
    await expect(h.resolver.resolve(laneScope('openrouter'))).rejects.toThrow(
      /not authenticated/,
    );
  });

  it('ensureProxy starts one and is the only thing that can', async () => {
    const h = makeHarness();
    const binding = await h.resolver.ensureProxy('openrouter');
    expect(binding).toEqual({
      providerId: 'openrouter',
      url: 'http://127.0.0.1:1',
      token: 'tok',
    });
    expect(h.proxies.ensureProxy).toHaveBeenCalledWith('openrouter');
  });

  it('ensureProxy twice yields one socket (idempotent, provider-keyed)', async () => {
    const h = makeHarness();
    await h.resolver.ensureProxy('openrouter');
    await h.resolver.ensureProxy('openrouter');
    // CuratorProxyManager keys by provider and reuses a running proxy, so
    // per-scope resolution cannot multiply live sockets.
    expect(h.proxies.ensureProxy).toHaveBeenCalledTimes(2);
    expect(h.proxies.ensureProxy).toHaveBeenNthCalledWith(1, 'openrouter');
    expect(h.proxies.ensureProxy).toHaveBeenNthCalledWith(2, 'openrouter');
  });

  it('wraps a proxy start failure as a provider auth error', async () => {
    const h = makeHarness({
      proxies: {
        ensureProxy: jest.fn().mockRejectedValue(new Error('port in use')),
        getRunningProxy: jest.fn().mockReturnValue(null),
      },
    });
    await expect(h.resolver.ensureProxy('openrouter')).rejects.toThrow(
      /Failed to start the local proxy/,
    );
  });
});

describe('ProviderEnvResolver and strategy-owned api-key proxies (D-044)', () => {
  // Sakana's upstream speaks OpenAI Chat Completions, not the Anthropic
  // Messages protocol, so a direct connection (the pre-existing bug
  // CodeRabbit found on #1721) is wrong for it in a way it is not for a
  // plain api-key provider. `ApiKeyStrategy` owns starting its proxy; the
  // resolver must read that binding rather than fall to the direct branch.
  it('routes a strategy-owned api-key proxy provider through its binding, never directly', async () => {
    const proxy = {
      isRunning: jest.fn().mockReturnValue(true),
      getUrl: jest.fn().mockReturnValue('http://127.0.0.1:41100'),
    };
    const h = makeHarness({
      apiKeyProxyBindings: [
        { providerId: 'sakana', proxy, placeholder: 'sakana-proxy-token' },
      ],
    });
    const env = await h.resolver.resolve(laneScope('sakana'));
    expect(env.vars['ANTHROPIC_BASE_URL']).toBe('http://127.0.0.1:41100');
    expect(env.vars['ANTHROPIC_AUTH_TOKEN']).toBe('sakana-proxy-token');
    expect(h.authSecrets.getProviderKey).not.toHaveBeenCalled();
  });

  it('refuses rather than connecting directly when the binding has no running proxy', async () => {
    const h = makeHarness({
      apiKeyProxyBindings: [
        {
          providerId: 'sakana',
          proxy: { isRunning: jest.fn().mockReturnValue(false) },
          placeholder: 'sakana-proxy-token',
        },
      ],
    });
    await expect(h.resolver.resolve(laneScope('sakana'))).rejects.toThrow(
      /never starts one/,
    );
  });

  it('never caches a strategy-owned api-key proxy resolution', async () => {
    const proxy = {
      isRunning: jest.fn().mockReturnValue(true),
      getUrl: jest.fn().mockReturnValue('http://127.0.0.1:41100'),
    };
    const h = makeHarness({
      apiKeyProxyBindings: [
        { providerId: 'sakana', proxy, placeholder: 'sakana-proxy-token' },
      ],
    });
    await h.resolver.resolve(laneScope('sakana'));
    await h.resolver.resolve(laneScope('sakana'));
    expect(proxy.getUrl).toHaveBeenCalledTimes(2);
  });
});

describe('ProviderEnvResolver and local-native providers', () => {
  // The route is credential-dependent, and these three cases are
  // LocalNativeStrategy.configure()'s. Raised by CodeRabbit on #1721: the
  // first draft ignored the saved key and always emitted the daemon URL,
  // which also contradicted the plan's own worked examples.
  const ollamaCloud = () => laneScope('ollama-cloud');

  it('routes Ollama Cloud at ollama.com with the saved key', async () => {
    const h = makeHarness({
      authSecrets: {
        getCredential: jest.fn(),
        getProviderKey: jest.fn().mockResolvedValue('ollama-real-key'),
      },
    });
    const env = await h.resolver.resolve(ollamaCloud());
    expect(env.vars['ANTHROPIC_BASE_URL']).toBe('https://ollama.com');
    expect(env.vars['ANTHROPIC_AUTH_TOKEN']).toBe('ollama-real-key');
  });

  it('falls back to the daemon with a placeholder token when no key is saved', async () => {
    const h = makeHarness({
      authSecrets: {
        getCredential: jest.fn(),
        getProviderKey: jest.fn().mockResolvedValue('   '),
      },
    });
    const env = await h.resolver.resolve(ollamaCloud());
    expect(env.vars['ANTHROPIC_BASE_URL']).not.toBe('https://ollama.com');
    // Not a secret: the daemon ignores it, but the Anthropic client refuses
    // to send a request carrying no credential at all.
    expect(env.vars['ANTHROPIC_AUTH_TOKEN']).toBe('ollama');
  });

  it('lets a base-URL override suppress the direct cloud route', async () => {
    // The documented escape hatch back to a daemon-proxied setup. An
    // override must win over the key, not the other way round.
    const h = makeHarness({
      config: { get: jest.fn().mockReturnValue('http://127.0.0.1:11434') },
      authSecrets: {
        getCredential: jest.fn(),
        getProviderKey: jest.fn().mockResolvedValue('ollama-real-key'),
      },
    });
    const env = await h.resolver.resolve(ollamaCloud());
    expect(env.vars['ANTHROPIC_BASE_URL']).toBe('http://127.0.0.1:11434');
    expect(env.vars['ANTHROPIC_AUTH_TOKEN']).toBe('ollama');
  });
});

describe('ProviderEnvResolver caching', () => {
  it('resolves one scope once', async () => {
    const h = makeHarness();
    await h.resolver.resolve(laneScope('anthropic'));
    await h.resolver.resolve(laneScope('anthropic'));
    expect(h.authSecrets.getCredential).toHaveBeenCalledTimes(1);
  });

  it('shares one in-flight resolution between concurrent callers', async () => {
    const h = makeHarness();
    await Promise.all([
      h.resolver.resolve(laneScope('anthropic')),
      h.resolver.resolve(laneScope('anthropic')),
    ]);
    expect(h.authSecrets.getCredential).toHaveBeenCalledTimes(1);
  });

  it('keeps two scopes independent', async () => {
    const h = makeHarness();
    const a = await h.resolver.resolve(laneScope('anthropic'));
    const b = await h.resolver.resolve({
      kind: 'lane',
      laneId: 'lane-2',
      providerId: 'anthropic',
    });
    expect(a).not.toBe(b);
    expect(h.authSecrets.getCredential).toHaveBeenCalledTimes(2);
  });

  it('does not cache a failed resolution', async () => {
    // A user fixes the cause and retries; a cached rejection would make that
    // retry fail forever.
    const getCredential = jest
      .fn()
      .mockResolvedValueOnce('')
      .mockResolvedValue('sk-ant-fixed');
    const h = makeHarness({
      authSecrets: { getCredential, getProviderKey: jest.fn() },
    });
    await expect(h.resolver.resolve(laneScope('anthropic'))).rejects.toThrow();
    const env = await h.resolver.resolve(laneScope('anthropic'));
    expect(env.vars).toEqual({ ANTHROPIC_API_KEY: 'sk-ant-fixed' });
  });

  it('invalidate drops one scope', async () => {
    const h = makeHarness();
    const scope = laneScope('anthropic');
    await h.resolver.resolve(scope);
    h.resolver.invalidate(scope);
    await h.resolver.resolve(scope);
    expect(h.authSecrets.getCredential).toHaveBeenCalledTimes(2);
  });

  it('re-checks the 429 cooldown on a CACHE HIT (review finding)', async () => {
    // The cooldown is a property of the clock, not of the resolution. A
    // cached success must stop handing out credentials once the provider's
    // upstream starts rate-limiting. The legacy resolver checked per call.
    const retryAfterMs = jest.fn().mockReturnValue(0);
    const h = makeHarness({ quota: { retryAfterMs } });
    const scope = laneScope('anthropic');
    await h.resolver.resolve(scope);
    retryAfterMs.mockReturnValue(120_000);
    await expect(h.resolver.resolve(scope)).rejects.toThrow(ProviderQuotaError);
  });

  it('resumes serving the cached env once the cooldown expires', async () => {
    const retryAfterMs = jest.fn().mockReturnValue(0);
    const h = makeHarness({ quota: { retryAfterMs } });
    const scope = laneScope('anthropic');
    await h.resolver.resolve(scope);
    retryAfterMs.mockReturnValue(120_000);
    await expect(h.resolver.resolve(scope)).rejects.toThrow();
    retryAfterMs.mockReturnValue(0);
    const env = await h.resolver.resolve(scope);
    expect(env.vars).toEqual({ ANTHROPIC_API_KEY: 'sk-ant-direct' });
    // Still one resolution: the gate rejected without evicting the entry.
    expect(h.authSecrets.getCredential).toHaveBeenCalledTimes(1);
  });

  it('invalidate with no scope drops everything', async () => {
    const h = makeHarness();
    await h.resolver.resolve(laneScope('anthropic'));
    h.resolver.invalidate();
    await h.resolver.resolve(laneScope('anthropic'));
    expect(h.authSecrets.getCredential).toHaveBeenCalledTimes(2);
  });

  it('never caches a proxy-backed resolution (review #1721)', async () => {
    // A proxy URL and token belong to a live socket the idle TTL or a
    // provider switch can dispose. A cached entry would keep handing out a
    // dead 127.0.0.1:<port>; resolving each time also rearms the TTL, so a
    // proxy in active use stays up.
    const getRunningProxy = jest
      .fn()
      .mockReturnValue({ url: 'http://127.0.0.1:41000', token: 'tok' });
    const h = makeHarness({ proxies: { ensureProxy: jest.fn(), getRunningProxy } });
    await h.resolver.resolve(laneScope('openrouter'));
    await h.resolver.resolve(laneScope('openrouter'));
    expect(getRunningProxy).toHaveBeenCalledTimes(2);
  });

  it('observes a proxy that stopped between two resolutions', async () => {
    const getRunningProxy = jest
      .fn()
      .mockReturnValueOnce({ url: 'http://127.0.0.1:41000', token: 'tok' })
      .mockReturnValue(null);
    const h = makeHarness({ proxies: { ensureProxy: jest.fn(), getRunningProxy } });
    await h.resolver.resolve(laneScope('openrouter'));
    // Refuses by name rather than returning the dead port it saw first.
    await expect(h.resolver.resolve(laneScope('openrouter'))).rejects.toThrow(
      /No translation proxy is running/,
    );
  });

  it('keys the cache by provider as well as scope (review #1721)', async () => {
    // A chat-session key is `sessionId:workspacePath` with no provider in
    // it. Two providers on one scope must not share an entry, or a
    // workspace that switched providers is served the previous one's
    // credentials and base URL.
    const h = makeHarness();
    const direct = await h.resolver.resolve(laneScope('anthropic'));
    const zai = await h.resolver.resolve(laneScope('z-ai'));
    expect(direct.providerId).toBe('anthropic');
    expect(zai.providerId).toBe('z-ai');
    expect(zai.vars['ANTHROPIC_API_KEY']).toBeUndefined();
  });

  it('invalidate drops a scope’s entry whatever provider it holds', async () => {
    // The caller invalidating a scope does not know which provider's entry
    // is cached — that is the point of invalidating.
    const h = makeHarness();
    await h.resolver.resolve(laneScope('anthropic'));
    h.resolver.invalidate(laneScope('anthropic'));
    await h.resolver.resolve(laneScope('anthropic'));
    expect(h.authSecrets.getCredential).toHaveBeenCalledTimes(2);
  });
});

describe('ProviderEnvResolver chat-session scope', () => {
  // D-049: `chat-session` carries `providerId` like every other scope kind,
  // resolved at the call site that builds the scope — never guessed from
  // global active-auth state via a reader. There is no refusal case left:
  // `providerIdOf` is total over the union.
  const chatScope = (providerId: string): AuthScope => ({
    kind: 'chat-session',
    sessionId: 's1',
    workspacePath: '/w',
    providerId,
  });

  it('resolves from the scope’s own providerId, with no reader involved', async () => {
    const h = makeHarness();
    const env = await h.resolver.resolve(chatScope('anthropic'));
    expect(env.vars['ANTHROPIC_API_KEY']).toBe('sk-ant-direct');
  });

  it('keeps two providers on the same session and workspace independent', async () => {
    // The cache key is self-invalidating on a provider switch by
    // construction: `providerId` is part of the scope, so a workspace that
    // switched providers between turns cannot be served the previous
    // provider's credentials.
    const h = makeHarness({
      proxies: {
        ensureProxy: jest.fn(),
        getRunningProxy: jest
          .fn()
          .mockReturnValue({ url: 'http://127.0.0.1:41000', token: 'tok' }),
      },
    });
    await h.resolver.resolve(chatScope('anthropic'));
    await h.resolver.resolve(chatScope('openrouter'));
    expect(h.authSecrets.getCredential).toHaveBeenCalledTimes(1);
  });

  it('serves a cache hit for the same session, workspace and provider', async () => {
    const h = makeHarness();
    await h.resolver.resolve(chatScope('anthropic'));
    await h.resolver.resolve(chatScope('anthropic'));
    expect(h.authSecrets.getCredential).toHaveBeenCalledTimes(1);
  });
});
