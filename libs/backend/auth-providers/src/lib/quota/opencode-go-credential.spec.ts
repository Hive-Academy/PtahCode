import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  hasOpenCodeGoCredentialSync,
  openCodeDataDir,
  resetOpenCodeGoCredentialCacheForTests,
} from './opencode-go-credential';

describe('openCodeDataDir', () => {
  it('prefers a non-blank XDG_DATA_HOME, then HOME, USERPROFILE and homedir', () => {
    const xdg = resolve('xdg');
    const home = resolve('home');
    const profile = resolve('profile');
    expect(openCodeDataDir({ XDG_DATA_HOME: xdg, HOME: home })).toBe(
      join(xdg, 'opencode'),
    );
    expect(openCodeDataDir({ XDG_DATA_HOME: '  ', HOME: home })).toBe(
      join(home, '.local', 'share', 'opencode'),
    );
    expect(openCodeDataDir({ USERPROFILE: profile })).toBe(
      join(profile, '.local', 'share', 'opencode'),
    );
    expect(openCodeDataDir({})).toBe(
      join(homedir(), '.local', 'share', 'opencode'),
    );
  });
});

describe('hasOpenCodeGoCredentialSync', () => {
  it('always returns false regardless of env (auth.json/opencode.db sniffing removed)', () => {
    expect(hasOpenCodeGoCredentialSync({})).toBe(false);
    expect(hasOpenCodeGoCredentialSync({ OPENCODE_API_KEY: 'go' })).toBe(false);
    expect(hasOpenCodeGoCredentialSync({ OPENCODE_AUTH_CONTENT: '{}' })).toBe(
      false,
    );
    expect(hasOpenCodeGoCredentialSync()).toBe(false);
  });
});

describe('resetOpenCodeGoCredentialCacheForTests', () => {
  it('is callable with no args and does not throw', () => {
    expect(() => resetOpenCodeGoCredentialCacheForTests()).not.toThrow();
  });
});
