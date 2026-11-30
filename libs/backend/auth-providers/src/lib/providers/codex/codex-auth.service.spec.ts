import 'reflect-metadata';
import { resolve } from 'node:path';
import type { CodexAccountProbeResult } from '@ptah-extension/codex-runtime';
import { CodexAuthService } from './codex-auth.service';
import { CodexHomeAuthService } from './codex-home-auth.service';
import { CodexHomeResolver } from './codex-home-resolver';

describe('CodexAuthService', () => {
  it('reads the account for the configured home', async () => {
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
      watch: jest.fn(),
    }));
    const service = new CodexAuthService(owner, new CodexHomeResolver(home));
    await expect(service.getBillingMode()).resolves.toBe('api-key');
    expect(probe).toHaveBeenCalledWith(home, { refresh: false });
  });
});
