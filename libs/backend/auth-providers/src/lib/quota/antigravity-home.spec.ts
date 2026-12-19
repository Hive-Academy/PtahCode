import { join, resolve } from 'node:path';
import {
  ANTIGRAVITY_ACCOUNT_FILES,
  antigravityAccountEvidence,
  antigravityProfileDir,
  antigravityUserHome,
} from './antigravity-home';

describe('antigravity home resolution', () => {
  it('prefers a HOME override the platform can use, on every platform', () => {
    expect(antigravityUserHome({ HOME: 'C:\\isolated', USERPROFILE: 'C:\\Users\\dev' }, 'win32'))
      .toBe('C:\\isolated');
    expect(antigravityUserHome({ HOME: '/isolated', USERPROFILE: '/real' }, 'linux'))
      .toBe('/isolated');
  });

  it('falls back to USERPROFILE for a POSIX-style HOME on Windows (Git Bash)', () => {
    expect(antigravityUserHome({ HOME: '/c/Users/dev', USERPROFILE: 'C:\\Users\\dev' }, 'win32'))
      .toBe('C:\\Users\\dev');
  });

  it('reads the .gemini profile from the effective home', () => {
    expect(antigravityProfileDir({ HOME: 'C:\\isolated' }, 'win32'))
      .toBe('C:\\isolated\\.gemini');
    expect(antigravityProfileDir({ HOME: '/isolated' }, 'linux'))
      .toBe('/isolated/.gemini');
  });

  it('reports account evidence only from the effective profile', () => {
    const env = { HOME: resolve('synthetic-home') };
    const profile = antigravityProfileDir(env);
    expect(antigravityAccountEvidence(env,
      (path) => path === join(profile, 'oauth_creds.json'))).toBe('present');
    expect(antigravityAccountEvidence(env,
      (path) => path === join(profile, 'antigravity-acp', 'acp_token.json'))).toBe('present');
    // Config and cache files exist in a fresh profile after any agy run.
    expect(antigravityAccountEvidence(env,
      (path) => path === join(profile, 'config', 'mcp_config.json'))).toBe('absent');
    expect(antigravityAccountEvidence(env, () => false)).toBe('absent');
  });

  it('cannot judge a profile the environment does not name', () => {
    expect(antigravityAccountEvidence({}, () => true)).toBe('unknown');
  });

  it('names only account-bearing files, never config or cache', () => {
    const names = ANTIGRAVITY_ACCOUNT_FILES.map((parts) => parts.join('/'));
    expect(names).toEqual([
      'google_accounts.json',
      'oauth_creds.json',
      'antigravity-acp/acp_token.json',
    ]);
  });
});
