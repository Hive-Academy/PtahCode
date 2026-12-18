import 'reflect-metadata';
import type { ProviderSessionAuthStatusRows } from '../../chat/provider-session-host/provider-session-auth-status';
import { AuthStatusCache, type AuthStatusCacheDeps } from './auth-status-cache';

jest.mock('@ptah-extension/agent-sdk', () => ({
  getAllAnthropicProviders: () => [],
}));
jest.mock('./claude-cli-health-probe', () => ({
  ClaudeCliHealthProbe: jest.fn().mockImplementation(() => ({
    probe: jest.fn(async () => true),
    forget: jest.fn(),
    health: null,
  })),
}));

const kimi: ProviderSessionAuthStatusRows = {
  kimi: { installed: true, authenticated: true, signInHint: 'run `kimi`' },
};

type NativeStatus = {
  'codex-api'?: { status: 'saved' | 'missing' | 'unreadable' };
  'gemini-api':
    | { status: 'saved'; keyHint?: string }
    | { status: 'missing' | 'unreadable' | 'disabled' };
};

function cache(
  rows: Array<ProviderSessionAuthStatusRows | undefined>,
  bound = true,
  native: NativeStatus = { 'gemini-api': { status: 'disabled' } },
  codexHomeAuth?: AuthStatusCacheDeps['codexHomeAuth'],
) {
  const probeProviderSessions = jest.fn(async () => rows.shift());
  const probes = {
    probeNativeApiKeys: jest.fn(async () => native),
    probeSecrets: jest.fn(async () => ({
      hasApiKey: false,
      hasOpenRouterKey: false,
      hasAnyProviderKey: false,
    })),
    probeCodex: jest.fn(async () => ({
      codexAuthenticated: false,
      codexTokenStale: false,
    })),
    probeProviderSessions,
    hasProviderSessionProbe: bound,
  };
  const subject = new AuthStatusCache({
    logger: { debug: jest.fn(), warn: jest.fn(), info: jest.fn() },
    scopeResolver: { getActivePath: () => '/ws' },
    activeProviderResolver: {
      resolveActiveAuth: () => ({
        authMethod: 'claudeCli',
        providerId: 'claude-cli',
      }),
    },
    cliDetector: {},
    probes,
    codexHomeAuth,
    codexKeyRevision: () => 4,
  } as unknown as AuthStatusCacheDeps);
  return { subject, probeProviderSessions, probeCodex: probes.probeCodex };
}

describe('AuthStatusCache Codex transitions', () => {
  const home = {
    homeAccount: 'apiKey',
    installed: true,
    ptahActivated: true,
    activeAccountConfirmed: false,
    revision: 7,
    busy: false,
  } as const;

  it('drops the generic revision on invalidation and projects only public fields', async () => {
    const snapshot = jest
      .fn()
      .mockResolvedValueOnce({
        ...home,
        path: 'sentinel-path',
        key: 'sentinel-key',
      })
      .mockResolvedValue({ ...home, revision: 8 });
    const { subject } = cache([], false, undefined, { snapshot });
    const key = subject.cacheKey({});
    const first = await subject.compute(key, {});
    expect(first.codexHome).toEqual(home);
    expect(JSON.stringify(first)).not.toContain('sentinel');
    expect(subject.getFresh(key)?.codexHome).toEqual(home);
    subject.invalidate();
    expect(subject.getFresh(key)).toBeUndefined();
    await subject.compute(key, {});
    expect(subject.getFresh(key)?.codexHome?.revision).toBe(8);
  });

  it('omits the snapshot on an unbound host or a private host error', async () => {
    const snapshot = jest.fn().mockRejectedValue(new Error('sentinel-error'));
    for (const auth of [undefined, { snapshot }]) {
      const { subject } = cache([], false, undefined, auth);
      const result = await subject.compute(subject.cacheKey({}), {});
      expect(result).not.toHaveProperty('codexHome');
      expect(JSON.stringify(result)).not.toContain('sentinel');
    }
  });

  it('returns the busy revision before the transition settles', async () => {
    const busy = {
      ...home,
      homeAccount: 'unknown',
      ptahActivated: false,
      busy: true,
      reason: 'stale',
    } as const;
    const { subject, probeCodex } = cache([], false, {
      'gemini-api': { status: 'disabled' },
      'codex-api': { status: 'saved' },
    }, { snapshot: async () => busy });
    let finish!: () => void;
    const pending = subject.duringCodexTransition(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const key = subject.cacheKey({});
    const result = await subject.compute(key, {});
    expect(result.codexHome).toEqual(busy);
    expect(result.nativeApiKeyStatus?.['codex-api']).toEqual({ status: 'saved', revision: 4 });
    expect(result.codexAuthenticated).toBe(false);
    expect(probeCodex).not.toHaveBeenCalled();
    expect(subject.getFresh(key)).toBeUndefined();
    finish();
    await pending;
  });

  it('keeps Codex evidence across generic invalidation without caching it', async () => {
    const native = {
      'gemini-api': { status: 'missing' },
      'codex-api': { status: 'saved' },
    } as const;
    const snapshot = jest.fn(async () => {
      subject.invalidate();
      return home;
    });
    const { subject, probeCodex } = cache([], false, native, { snapshot });
    probeCodex.mockResolvedValueOnce({
      codexAuthenticated: true,
      codexTokenStale: false,
    });
    const key = subject.cacheKey({});
    expect(await subject.compute(key, {})).toMatchObject({
      codexHome: home,
      nativeApiKeyStatus: native,
      codexAuthenticated: true,
      codexTokenStale: false,
    });
    expect(subject.getFresh(key)).toBeUndefined();
  });

  it.each(['signedOut', 'chatgpt', 'apiKey'] as const)(
    'reports the independent slot revision with a %s home',
    async homeAccount => {
      for (const status of ['saved', 'missing', 'unreadable'] as const) {
        const { subject } = cache([], false, {
          'gemini-api': { status: 'disabled' },
          'codex-api': { status },
        }, { snapshot: async () => ({ ...home, homeAccount }) });
        const result = await subject.compute('key', { providerId: 'codex-api' });
        expect(result.codexHome?.homeAccount).toBe(homeAccount);
        expect(result.nativeApiKeyStatus?.['codex-api']).toEqual({ status, revision: 4 });
        expect(result.hasOpenRouterKey).toBe(status === 'saved');
      }
    },
  );

  it('discards late subscription evidence even after the command has settled', async () => {
    const { subject, probeCodex } = cache(
      [],
      false,
      {
        'gemini-api': { status: 'saved' },
        'codex-api': { status: 'saved' },
      },
      { snapshot: async () => home },
    );
    let finish!: () => void;
    probeCodex.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ codexAuthenticated: true, codexTokenStale: false });
        }),
    );
    const key = subject.cacheKey({});
    const late = subject.compute(key, {});
    await subject.duringCodexTransition(async () => false);
    finish();
    const result = await late;
    expect(result.codexHome).toMatchObject({
      homeAccount: 'unknown',
      ptahActivated: false,
      activeAccountConfirmed: false,
      reason: 'stale',
    });
    expect(result.codexAuthenticated).toBe(false);
    expect(result.nativeApiKeyStatus).toEqual({
      'gemini-api': { status: 'saved' },
      'codex-api': { status: 'saved', revision: 4 },
    });
    expect(subject.getFresh(key)).toBeUndefined();
  });

  it('fences subscription evidence until the last command settles, including failure', async () => {
    const { subject, probeCodex } = cache([], false);
    probeCodex.mockResolvedValue({
      codexAuthenticated: true,
      codexTokenStale: false,
    });
    const key = subject.cacheKey({});
    await subject.compute(key, {});
    expect(subject.getFresh(key)?.codexAuthenticated).toBe(true);
    let finish!: () => void;
    let fail!: () => void;
    const first = subject.duringCodexTransition(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    expect(subject.generation).toBe(1);
    expect(subject.getFresh(key)).toBeUndefined();
    const second = subject.duringCodexTransition(
      () =>
        new Promise<void>((_, reject) => {
          fail = () => reject(new Error('cancelled'));
        }),
    );
    expect(subject.generation).toBe(2);
    finish();
    await first;
    expect(subject.generation).toBe(3);
    for (const providerId of ['openai-codex', 'codex-api']) {
      const params = { providerId };
      const route = subject.cacheKey(params);
      expect((await subject.compute(route, params)).codexAuthenticated).toBe(
        false,
      );
      expect(subject.getFresh(route)).toBeUndefined();
    }
    expect(probeCodex).toHaveBeenCalledTimes(1);
    fail();
    await expect(second).rejects.toThrow('cancelled');
    expect(subject.generation).toBe(4);
    expect((await subject.compute(key, {})).codexAuthenticated).toBe(true);
  });

  it.each(['openai-codex', 'codex-api'])(
    'rechecks explicit %s requests',
    async (providerId) => {
      const { subject } = cache([], false);
      const key = subject.cacheKey({ providerId });
      await subject.compute(key, { providerId });
      expect(subject.getFresh(key)).toBeUndefined();
    },
  );
});

describe('AuthStatusCache provider-session rows', () => {
  afterEach(() => jest.useRealTimers());

  it('caches a payload whose provider-session probe timed out for 2 s only', async () => {
    jest.useFakeTimers();
    const { subject, probeProviderSessions } = cache([undefined, kimi]);
    const key = subject.cacheKey({});
    const first = await subject.compute(key, {});
    expect(first.providerSessionStatus).toBeUndefined();
    expect(subject.getFresh(key)).toBeDefined();
    jest.advanceTimersByTime(2_001);
    expect(subject.getFresh(key)).toBeUndefined();

    const second = await subject.compute(key, {});
    expect(second.providerSessionStatus).toEqual(kimi);
    expect(subject.getFresh(key)?.providerSessionStatus).toEqual(kimi);
    expect(probeProviderSessions).toHaveBeenCalledTimes(2);
  });

  it('caches a payload without rows when the host binds no probe', async () => {
    const { subject } = cache([undefined], false);
    const key = subject.cacheKey({});
    await subject.compute(key, {});
    expect(subject.getFresh(key)).toBeDefined();
  });

  it('reports the saved Gemini key status by connection id', async () => {
    const { subject } = cache([undefined], true, {
      'gemini-api': { status: 'saved', keyHint: '•••• 0000' },
    });
    const params = { providerId: 'gemini-api' };
    const result = await subject.compute(subject.cacheKey(params), params);
    expect(result.nativeApiKeyStatus).toEqual({
      'gemini-api': { status: 'saved', keyHint: '•••• 0000' },
    });
    expect(result.hasOpenRouterKey).toBe(true);
    expect(result.hasAnyProviderKey).toBe(true);
  });

  it('counts a saved Codex API key as a provider key', async () => {
    const { subject } = cache([undefined], true, {
      'gemini-api': { status: 'missing' },
      'codex-api': { status: 'saved' },
    });
    const generic = await subject.compute(subject.cacheKey({}), {});
    expect(generic.hasAnyProviderKey).toBe(true);
    expect(generic.hasOpenRouterKey).toBe(false);
    const params = { providerId: 'codex-api' };
    const checked = await subject.compute(subject.cacheKey(params), params);
    expect(checked.hasOpenRouterKey).toBe(true);
  });

  it('does not count a Gemini key for another checked provider', async () => {
    const { subject } = cache([undefined], true, {
      'gemini-api': { status: 'saved' },
    });
    const params = { providerId: 'antigravity-cli' };
    const result = await subject.compute(subject.cacheKey(params), params);
    expect(result.hasOpenRouterKey).toBe(false);
  });
});
