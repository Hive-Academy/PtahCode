import 'reflect-metadata';
import type { ProviderSessionAuthStatusRows } from '../../chat/provider-session-host/provider-session-auth-status';
import { AuthStatusCache, type AuthStatusCacheDeps } from './auth-status-cache';

jest.mock('@ptah-extension/agent-sdk', () => ({ getAllAnthropicProviders: () => [] }));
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

function cache(rows: Array<ProviderSessionAuthStatusRows | undefined>, bound = true) {
  const probeProviderSessions = jest.fn(async () => rows.shift());
  const probes = {
    probeSecrets: jest.fn(async () => ({ hasApiKey: false, hasOpenRouterKey: false, hasAnyProviderKey: false })),
    probeCodex: jest.fn(async () => ({ codexAuthenticated: false, codexTokenStale: false })),
    probeProviderSessions,
    hasProviderSessionProbe: bound,
  };
  const subject = new AuthStatusCache({
    logger: { debug: jest.fn(), warn: jest.fn(), info: jest.fn() },
    scopeResolver: { getActivePath: () => '/ws' },
    activeProviderResolver: { resolveActiveAuth: () => ({ authMethod: 'claudeCli', providerId: 'claude-cli' }) },
    cliDetector: {},
    probes,
  } as unknown as AuthStatusCacheDeps);
  return { subject, probeProviderSessions };
}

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
});
