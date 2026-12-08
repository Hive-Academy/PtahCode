import { DatabaseSync } from 'node:sqlite';
import { worktreePathKey, worktreePathKeySql } from './worktree-path-key';

/**
 * `worktreePathKey` (TypeScript) and `worktreePathKeySql` (SQLite) are twins:
 * the ledger keys rows in SQL and the readers key requests in TS. Every input
 * here must key the same in both, except the documented non-ASCII gap below.
 */
describe('worktree path key parity (TS and SQL)', () => {
  let db: DatabaseSync;
  const sqlKey = (path: string): unknown =>
    db.prepare(`SELECT ${worktreePathKeySql('p.value')} AS key FROM (SELECT ? AS value) p`).get(path);

  beforeAll(() => { db = new DatabaseSync(':memory:'); });
  afterAll(() => { db.close(); });

  it.each([
    // Windows drive paths: separators and case fold, trailing separators go.
    ['C:\\Work\\Repo', 'c:/work/repo'],
    ['C:\\Work\\Repo\\', 'c:/work/repo'],
    ['c:/work/repo//', 'c:/work/repo'],
    ['C:/Work\\Mixed/Repo', 'c:/work/mixed/repo'],
    ['D:\\', 'd:'],
    ['z:', 'z:'],
    // UNC paths.
    ['\\\\Host\\Share\\Repo\\', '//host/share/repo'],
    ['\\\\HOST\\share', '//host/share'],
    // POSIX paths keep their case; only trailing slashes go.
    ['/home/User/Repo', '/home/User/Repo'],
    ['/home/user/repo/', '/home/user/repo'],
    ['/home/user/repo///', '/home/user/repo'],
    ['/', '/'],
    ['//', '//'],
    // Anything else is not a Windows path: case and backslashes stay.
    ['relative\\Path\\', 'relative\\Path\\'],
    ['Relative/Path/', 'Relative/Path'],
    ['1:\\not-a-drive', '1:\\not-a-drive'],
    ['', ''],
    // Non-ASCII POSIX paths are not folded on either side.
    ['/home/dev/Größe/Café', '/home/dev/Größe/Café'],
  ])('keys %j as %j in TS and in SQL', (path, key) => {
    expect(worktreePathKey(path)).toBe(key);
    expect(sqlKey(path)).toEqual({ key });
  });

  it('documents the one known gap: SQLite lower() folds only ASCII letters in a Windows path', () => {
    const path = 'C:\\Users\\dev\\ÜBER\\Ärger';
    expect(worktreePathKey(path)).toBe('c:/users/dev/über/ärger');
    expect(sqlKey(path)).toEqual({ key: 'c:/users/dev/Über/Ärger' });
  });
});
