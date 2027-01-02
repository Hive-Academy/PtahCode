import * as os from 'os';
import { maskHomePaths } from './mask-home-paths';

const OTHER_HOME = '/srv/people/carol';

describe('maskHomePaths', () => {
  it.each([
    ['/home/alice/proj/a.ts', '~/proj/a.ts'],
    ['/home/alice', '~'],
    ['/Users/alice/proj/a.ts', '~/proj/a.ts'],
    ['/root/proj/a.ts', '~/proj/a.ts'],
    ['in /root.', 'in ~.'],
    ['/var/home/alice/proj', '~/proj'],
    ['/mnt/c/Users/alice/proj', '~/proj'],
    ['C:\\Users\\alice\\proj\\a.ts', '~\\proj\\a.ts'],
    ['c:\\users\\alice\\proj', '~\\proj'],
    ['D:/Users/alice/proj', '~/proj'],
    ['C:/Users\\alice/proj', '~/proj'],
    ['{"cwd":"C:\\\\Users\\\\alice\\\\proj"}', '{"cwd":"~\\\\proj"}'],
    ['\\\\server\\share\\Users\\alice\\proj', '~\\proj'],
    ['\\\\server\\Users\\alice\\proj', '~\\proj'],
    ['"\\\\\\\\server\\\\share\\\\Users\\\\alice\\\\proj"', '"~\\\\proj"'],
    ['\\\\wsl$\\Distro\\home\\alice\\proj', '~\\proj'],
    ['file:///home/alice/proj/a.ts', 'file://~/proj/a.ts'],
    ['file:///root/a.ts', 'file://~/a.ts'],
    ['file:///C:/Users/alice/proj', 'file://~/proj'],
    ['file:///c%3A/Users/alice/proj', 'file://~/proj'],
    ['file://localhost/home/alice/proj', 'file://~/proj'],
  ])('masks %s', (input, expected) => {
    expect(maskHomePaths(input, OTHER_HOME)).toBe(expected);
  });

  it.each([
    ['open "/home/alice/a b" now', 'open "~/a b" now'],
    ["see '/home/alice' and `/Users/bob`", "see '~' and `~`"],
    ['[a](/home/alice) [/home/bob]', '[a](~) [~]'],
    ['cwd=/home/alice/x', 'cwd=~/x'],
    ['dev@host:/home/alice/x', 'dev@host:~/x'],
    ['cp /home/alice/a /home/bob/b', 'cp ~/a ~/b'],
    // The two characters backslash and n, as in JSON text.
    ['"a\\n/home/alice/x\\nC:\\\\Users\\\\bob"', '"a\\n~/x\\n~"'],
  ])('finds the path in %s', (input, expected) => {
    expect(maskHomePaths(input, OTHER_HOME)).toBe(expected);
  });

  it.each([
    'She went home, and the users stayed at the root of the tree.',
    '/home',
    '/home/',
    'the /home folder',
    'home/alice',
    './home/alice',
    'src/home/index.ts',
    '/homework/x',
    '/usr/home',
    '/usr/home/x',
    '/Users',
    'C:\\Users',
    'C:\\Windows\\System32',
    '"C:\\\\repo\\\\src\\\\home\\\\index.ts"',
    '/rootfs/x',
    '/root-cause',
    '/srv/root/x',
    'GET /users/:id',
    'https://example.com/home/news',
    '/mnt/data/x',
    '~/proj/a.ts',
  ])('keeps %s unchanged', (input) => {
    expect(maskHomePaths(input, OTHER_HOME)).toBe(input);
  });

  it('masks the given home folder in an unusual place', () => {
    expect(maskHomePaths('a /srv/people/carol/x b', OTHER_HOME)).toBe(
      'a ~/x b',
    );
    expect(maskHomePaths('/srv/people/carol/x', `${OTHER_HOME}/`)).toBe('~/x');
    expect(maskHomePaths('file:///srv/people/carol/x', OTHER_HOME)).toBe(
      'file://~/x',
    );
  });

  it('does not mask a folder whose name only starts with the home folder', () => {
    expect(maskHomePaths('/srv/people/caroline/x', OTHER_HOME)).toBe(
      '/srv/people/caroline/x',
    );
  });

  it('takes the characters of the home folder literally', () => {
    expect(maskHomePaths('/srv/a+b/x /srv/aab/x', '/srv/a+b')).toBe(
      '~/x /srv/aab/x',
    );
  });

  it('uses the home folder of the current user by default', () => {
    expect(maskHomePaths(`${os.homedir()}/x`)).toBe('~/x');
  });

  it.each(['', '/', '//', 'srv', 'srv/people'])(
    'ignores the unusable home folder "%s" and still masks usual homes',
    (homeDir) => {
      expect(maskHomePaths('/srv/people/a /home/alice/b', homeDir)).toBe(
        '/srv/people/a ~/b',
      );
    },
  );

  it('is stable when it runs again', () => {
    const once = maskHomePaths('/home/alice/x C:\\Users\\bob\\y', OTHER_HOME);
    expect(maskHomePaths(once, OTHER_HOME)).toBe(once);
  });

  it('stays fast on long text without a home path', () => {
    const start = Date.now();
    maskHomePaths('\\\\a'.repeat(50_000), OTHER_HOME);
    maskHomePaths('/home'.repeat(50_000), OTHER_HOME);
    maskHomePaths('file://'.repeat(30_000), OTHER_HOME);
    maskHomePaths(`\\\\${'a'.repeat(200_000)}`, OTHER_HOME);
    expect(Date.now() - start).toBeLessThan(2000);
  });
});
