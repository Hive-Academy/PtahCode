import 'reflect-metadata';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { CodexAccountProbeResult } from '@ptah-extension/codex-runtime';
import { CodexAuthService } from './codex-auth.service';
import { CodexHomeAuthService } from './codex-home-auth.service';
import { CodexHomeResolver } from './codex-home-resolver';

describe('CodexAuthService', () => {
  it('follows the same retargeted home for reads and invalidation', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-auth-'));
    try {
      const first = join(root, 'first');
      const second = join(root, 'second');
      const alias = join(root, 'home');
      mkdirSync(first);
      mkdirSync(second);
      symlinkSync(first, alias, 'junction');
      const secondHome = realpathSync(second);
      const probe = jest.fn(
        async (home: string): Promise<CodexAccountProbeResult> =>
          home === secondHome
            ? {
                source: 'provider-cli',
                checkedAt: 1,
                status: 'signed-in',
                account: { type: 'chatgpt' },
              }
            : { source: 'provider-cli', checkedAt: 1, status: 'signed-out' },
      );
      const clearCache = jest.fn();
      const owner = new CodexHomeAuthService(() => ({
        probe,
        clearCache,
        watch: jest.fn(() => ({ dispose: jest.fn() })),
      }));
      const service = new CodexAuthService(owner, new CodexHomeResolver(alias));
      await expect(service.isAuthenticated()).resolves.toBe(false);

      unlinkSync(alias);
      symlinkSync(second, alias, 'junction');

      await expect(service.isAuthenticated()).resolves.toBe(true);
      await expect(service.getTokenStatus()).resolves.toMatchObject({
        authenticated: true,
      });
      await expect(service.getSignInOutcome()).resolves.toBe('signed-in');
      await expect(service.getBillingMode()).resolves.toBe('subscription');
      service.clearCache();
      expect(clearCache).toHaveBeenCalledWith(secondHome);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports API billing without authenticating the ChatGPT route', async () => {
    const home = resolve('custom-codex-home');
    const probe = jest.fn(async (): Promise<CodexAccountProbeResult> => ({
      source: 'provider-cli',
      checkedAt: 1,
      status: 'signed-in',
      account: { type: 'apiKey' },
    }));
    const owner = new CodexHomeAuthService(() => ({
      probe,
      clearCache: jest.fn(),
      watch: jest.fn(() => ({ dispose: jest.fn() })),
    }));
    const service = new CodexAuthService(owner, new CodexHomeResolver(home));
    await expect(service.isAuthenticated()).resolves.toBe(false);
    await expect(service.getTokenStatus()).resolves.toMatchObject({ authenticated: false });
    await expect(service.getBillingMode()).resolves.toBe('api-key');
    expect(probe).toHaveBeenCalledWith(home, { refresh: false });
  });
});
