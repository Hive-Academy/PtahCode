import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import {
  ANTIGRAVITY_ACCOUNT_FILES,
  antigravityAccountEvidence,
  antigravityAcpLaunchHome,
  antigravityAcpLaunchProfileDir,
  antigravityProfileDir,
  antigravityUserHome,
  isPathInsideHome,
} from './antigravity-home';

describe('antigravity home resolution', () => {
  it('prefers a HOME override the platform can use, on every platform', () => {
    expect(
      antigravityUserHome(
        { HOME: 'C:\\isolated', USERPROFILE: 'C:\\Users\\dev' },
        'win32',
      ),
    ).toBe('C:\\isolated');
    expect(
      antigravityUserHome({ HOME: '/isolated', USERPROFILE: '/real' }, 'linux'),
    ).toBe('/isolated');
  });

  it('falls back to USERPROFILE for a POSIX-style HOME on Windows (Git Bash)', () => {
    expect(
      antigravityUserHome(
        { HOME: '/c/Users/dev', USERPROFILE: 'C:\\Users\\dev' },
        'win32',
      ),
    ).toBe('C:\\Users\\dev');
  });

  it('reads the .gemini profile from the effective home', () => {
    expect(antigravityProfileDir({ HOME: 'C:\\isolated' }, 'win32')).toBe(
      'C:\\isolated\\.gemini',
    );
    expect(antigravityProfileDir({ HOME: '/isolated' }, 'linux')).toBe(
      '/isolated/.gemini',
    );
  });

  it('reports account evidence only from the effective profile', () => {
    const env = { HOME: resolve('synthetic-home') };
    const profile = antigravityProfileDir(env);
    expect(
      antigravityAccountEvidence(
        env,
        (path) => path === join(profile, 'oauth_creds.json'),
      ),
    ).toBe('present');
    expect(
      antigravityAccountEvidence(
        env,
        (path) => path === join(profile, 'antigravity-acp', 'acp_token.json'),
      ),
    ).toBe('present');
    // Config and cache files exist in a fresh profile after any agy run.
    expect(
      antigravityAccountEvidence(
        env,
        (path) => path === join(profile, 'config', 'mcp_config.json'),
      ),
    ).toBe('absent');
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

  it('rejects symlink escapes and dangling links in isPathInsideHome', () => {
    const root = realpathSync.native(
      mkdtempSync(join(tmpdir(), 'agy-home-links-')),
    );
    try {
      const home = join(root, 'home');
      const outside = join(root, 'outside');
      const insideDir = join(home, 'real-config');
      mkdirSync(insideDir, { recursive: true });
      mkdirSync(join(outside, 'nested'), { recursive: true });
      const dirType = process.platform === 'win32' ? 'junction' : 'dir';
      symlinkSync(outside, join(home, '..config'), dirType);
      symlinkSync(insideDir, join(home, 'in-link'), dirType);
      symlinkSync(join(outside, 'nested'), join(home, 'escape-link'), dirType);
      symlinkSync(
        join(outside, 'missing-target'),
        join(home, 'dangling'),
        dirType,
      );

      expect(isPathInsideHome(home, join(home, '..config'))).toBe(false);
      expect(
        isPathInsideHome(home, join(home, '..config', 'nonexistent')),
      ).toBe(false);
      expect(
        isPathInsideHome(home, `${home}${sep}escape-link${sep}..${sep}inside`),
      ).toBe(false);
      expect(isPathInsideHome(home, join(home, 'dangling'))).toBe(false);
      expect(isPathInsideHome(home, join(home, 'in-link', 'sub'))).toBe(true);
      expect(isPathInsideHome(home, join(home, '..plain-missing'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('resolves ACP launch profile from the launch home only when verified', () => {
    expect(
      antigravityAcpLaunchHome(
        { HOME: 'C:\\isolated', USERPROFILE: 'C:\\Users\\dev' },
        'win32',
      ),
    ).toBe('C:\\Users\\dev');
    expect(
      antigravityAcpLaunchHome(
        { HOME: '/isolated', USERPROFILE: '/other' },
        'linux',
      ),
    ).toBe('/isolated');

    const winProfile = 'C:\\Users\\dev\\.gemini';
    expect(
      antigravityAcpLaunchProfileDir(
        { HOME: 'C:\\isolated', USERPROFILE: 'C:\\Users\\dev' },
        (path) => path === `${winProfile}\\google_accounts.json`,
        'win32',
      ),
    ).toBe(winProfile);

    expect(
      antigravityAcpLaunchProfileDir(
        { HOME: '/isolated' },
        () => false,
        'linux',
      ),
    ).toBeNull();

    expect(
      antigravityAcpLaunchProfileDir(
        { HOME: '/isolated', ANTIGRAVITY_HOME: '/other/.gemini' },
        () => true,
        'linux',
      ),
    ).toBeNull();

    expect(antigravityAcpLaunchProfileDir({}, () => true, 'linux')).toBeNull();
  });
});
