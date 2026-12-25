import { normalizeProjectRoot } from './project-state.root';

describe('normalizeProjectRoot', () => {
  it.each([
    ['/work/app', '/work/app'],
    ['/work/app/', '/work/app'],
    ['/work/app///', '/work/app'],
    ['/work//app', '/work/app'],
    ['C:\\Work\\App', 'c:/work/app'],
    ['C:\\Work\\App\\', 'c:/work/app'],
    ['c:/Work/App', 'c:/work/app'],
    ['D:/Projects//Shop/', 'd:/projects/shop'],
  ])('maps %s to %s', (input, expected) => {
    expect(normalizeProjectRoot(input)).toBe(expected);
  });

  it('keeps a bare root', () => {
    expect(normalizeProjectRoot('/')).toBe('/');
    expect(normalizeProjectRoot('C:\\')).toBe('c:/');
    expect(normalizeProjectRoot('c:')).toBe('c:/');
  });

  it('keeps the case of a posix path', () => {
    expect(normalizeProjectRoot('/Work/App')).toBe('/Work/App');
  });

  it('gives drive-letter spellings of one folder the same key', () => {
    expect(normalizeProjectRoot('C:\\Users\\Me\\App')).toBe(
      normalizeProjectRoot('c:/users/me/app/'),
    );
  });

  it('is idempotent and tolerates an empty string', () => {
    const once = normalizeProjectRoot('C:\\A\\B\\');
    expect(normalizeProjectRoot(once)).toBe(once);
    expect(normalizeProjectRoot('')).toBe('');
  });
});
