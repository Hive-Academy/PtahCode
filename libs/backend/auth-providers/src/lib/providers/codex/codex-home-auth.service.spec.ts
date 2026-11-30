import 'reflect-metadata';
import { resolve } from 'node:path';
import type { CodexAccountProbeResult } from '@ptah-extension/codex-runtime';
import { CodexHomeAuthService, resolveCodexHome } from './codex-home-auth.service';

describe('CodexHomeAuthService', () => {
  const home = resolve('test-codex-home');
  const probe = jest.fn<Promise<CodexAccountProbeResult>, [string, { refresh?: boolean }?]>();
  const clearCache = jest.fn();
  const watch = jest.fn(() => ({ dispose: jest.fn() }));
  const owner = new CodexHomeAuthService(() => ({ probe, clearCache, watch }));
  const auth = owner.forHome(home);
  const metadata = { source: 'provider-cli', checkedAt: 1 } as const;

  beforeEach(() => jest.clearAllMocks());

  it.each([
    [{ ...metadata, status: 'signed-out' }, 'signed-out', undefined, false],
    [{ ...metadata, status: 'signed-in' }, 'signed-in', undefined, true],
    [{ ...metadata, status: 'signed-in', account: { type: 'apiKey' } }, 'signed-in', 'api-key', true],
    [{ ...metadata, status: 'signed-in', account: { type: 'chatgpt', planType: 'plus' } }, 'signed-in', 'subscription', true],
    [{ ...metadata, status: 'unavailable', stage: 'request' }, 'unreadable', undefined, false],
    [{ ...metadata, status: 'timeout' }, 'unreadable', undefined, false],
  ] satisfies Array<[CodexAccountProbeResult, string, string | undefined, boolean]>)(
    'derives sign-in and billing from %j',
    async (snapshot, outcome, mode, authenticated) => {
      probe.mockResolvedValue(snapshot);
      await expect(auth.getSignInOutcome()).resolves.toBe(outcome);
      expect(probe).toHaveBeenLastCalledWith(home, { refresh: true });
      await expect(auth.getBillingMode()).resolves.toBe(mode);
      await expect(auth.isAuthenticated()).resolves.toBe(authenticated);
      await expect(auth.getTokenStatus()).resolves.toEqual({
        authenticated,
        stale: false,
        ...(outcome === 'unreadable' ? { unavailable: true } : {}),
      });
    },
  );

  it('invalidates the selected home', () => {
    auth.clearCache();
    expect(clearCache).toHaveBeenCalledWith(home);
  });

  it('resolves the configured home relative to the host cwd', () => {
    expect(resolveCodexHome({ CODEX_HOME: ' test-codex-home ' })).toBe(home);
  });
});
