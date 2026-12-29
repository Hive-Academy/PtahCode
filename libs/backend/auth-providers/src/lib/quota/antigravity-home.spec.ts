import {
  chmodSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import {
  ANTIGRAVITY_ACCOUNT_FILES,
  antigravityAccountEvidence,
  antigravityAcpLaunchHome,
  antigravityAcpLaunchProfileDir,
  antigravityProfileDir,
  antigravityUserHome,
  isPathInsideHome,
  isTrustedAntigravityOverride,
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

  it('validates regular account markers and rejects foreign links and malformed files', () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-evidence-'));
    const home = join(root, 'home');
    const profile = join(home, '.gemini');
    const foreign = join(root, 'foreign');
    const dirType = process.platform === 'win32' ? 'junction' : 'dir';
    mkdirSync(profile, { recursive: true });
    mkdirSync(foreign);
    const marker = join(profile, 'google_accounts.json');
    const foreignMarker = join(foreign, 'google_accounts.json');
    writeFileSync(
      foreignMarker,
      JSON.stringify({ active: 'synthetic-account' }),
    );
    const check = (present: boolean) => {
      const env = { HOME: home, USERPROFILE: home };
      expect(antigravityAccountEvidence(env)).toBe(
        present ? 'present' : 'absent',
      );
      expect(antigravityAcpLaunchProfileDir(env)).toBe(
        present ? profile : null,
      );
    };
    try {
      for (const body of ['', '{', '{}', '[]', '{"active":42}']) {
        writeFileSync(marker, body);
        check(false);
      }
      rmSync(marker);
      mkdirSync(marker);
      check(false);
      rmSync(marker, { recursive: true });
      symlinkSync(foreignMarker, marker, 'file');
      check(false);
      rmSync(marker);
      writeFileSync(marker, JSON.stringify({ active: 'synthetic-account' }));
      check(true);
      chmodSync(home, 0o700);
      chmodSync(profile, 0o700);
      expect(
        antigravityAcpLaunchProfileDir({
          HOME: home,
          USERPROFILE: home,
          ANTIGRAVITY_HOME: home,
        }),
      ).toBeNull();
      expect(
        antigravityAcpLaunchProfileDir({
          HOME: home,
          USERPROFILE: home,
          ANTIGRAVITY_HOME: profile,
        }),
      ).toBe(profile);
      rmSync(profile, { recursive: true });
      symlinkSync(foreign, profile, dirType);
      check(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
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
      expect(
        isPathInsideHome(home, `${home}${sep}in-link${sep}..${sep}..config`),
      ).toBe(false);
      expect(isPathInsideHome(`${home}${sep}in-link${sep}..`, home)).toBe(
        false,
      );
      expect(isPathInsideHome(home, join(home, 'dangling'))).toBe(false);
      expect(isPathInsideHome(home, join(home, 'in-link', 'sub'))).toBe(true);
      expect(isPathInsideHome(home, join(home, '..plain-missing'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects overrides beneath a directory writable by other users', () => {
    if (process.platform === 'win32') return;
    const home = mkdtempSync(join(tmpdir(), 'agy-permissions-'));
    const config = join(home, 'config');
    mkdirSync(config);
    try {
      chmodSync(config, 0o777);
      expect(isTrustedAntigravityOverride(home, join(config, 'missing'))).toBe(
        false,
      );
      chmodSync(config, 0o700);
      mkdirSync(join(home, '.gemini'), { mode: 0o700 });
      expect(
        isTrustedAntigravityOverride(
          home,
          config,
          process.platform,
          'ANTIGRAVITY_HOME',
        ),
      ).toBe(false);
      expect(
        isTrustedAntigravityOverride(
          home,
          join(home, '.gemini'),
          process.platform,
          'ANTIGRAVITY_HOME',
        ),
      ).toBe(true);
      expect(isTrustedAntigravityOverride(home, join(config, 'missing'))).toBe(
        true,
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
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
    ).toBeNull();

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
