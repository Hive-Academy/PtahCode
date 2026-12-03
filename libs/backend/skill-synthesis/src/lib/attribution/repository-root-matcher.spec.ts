import { join, resolve, sep } from 'node:path';
import { RepositoryRootMatcher } from './repository-root-matcher';

const main = resolve('main-repository');
const worktree = resolve('external-worktree');
const foreign = join(main, 'vendor', 'foreign');
const nestedWorktree = join(main, 'worktrees', 'known');
const options = {
  realpath: (path: string) => path,
  isRepositoryRoot: (path: string) => [main, worktree, foreign, nestedWorktree].includes(path),
};

describe('RepositoryRootMatcher', () => {
  it('matches the main repository and an explicitly listed external worktree', () => {
    const matcher = new RepositoryRootMatcher([main, worktree], options);
    expect(matcher.match(main)).toBe(main);
    expect(matcher.match(join(worktree, 'src'))).toBe(worktree);
    expect(matcher.match(main + '-neighbor')).toBeNull();
  });

  it('rejects a foreign repository and its descendants below a known root', () => {
    const matcher = new RepositoryRootMatcher([main], options);
    expect(matcher.match(foreign)).toBeNull();
    expect(matcher.match(join(foreign, 'src', 'lib'))).toBeNull();
  });

  it('prefers the most specific known root and allows its own .git marker', () => {
    const matcher = new RepositoryRootMatcher([main, nestedWorktree], options);
    expect(matcher.match(join(nestedWorktree, 'src'))).toBe(nestedWorktree);
  });

  it('compares both sides by realpath and returns the supplied root', () => {
    const alias = resolve('worktree-alias');
    const candidateAlias = resolve('source-alias');
    const realpath = (path: string) => {
      if (path === alias) return worktree;
      if (path === candidateAlias) return join(worktree, 'src');
      return path;
    };
    const matcher = new RepositoryRootMatcher([alias], { ...options, realpath });
    expect(matcher.match(candidateAlias)).toBe(alias);
  });

  it('falls back to normalized literals when realpath fails', () => {
    const root = main + sep;
    const matcher = new RepositoryRootMatcher([root], {
      ...options,
      realpath: () => { throw new Error('Missing directory'); },
    });
    expect(matcher.match(main)).toBe(root);
    expect(matcher.match(join(main, 'src') + sep)).toBe(root);
  });

  it('folds case only on Windows and accepts its mixed separators', () => {
    const matcher = new RepositoryRootMatcher([main], options);
    const variant = main.toUpperCase();
    if (process.platform === 'win32') {
      expect(matcher.match(variant.replace(/\\/g, '/') + '/SRC/')).toBe(main);
    } else {
      expect(matcher.match(variant)).toBeNull();
    }
  });

  const windowsIt = process.platform === 'win32' ? it : it.skip;
  windowsIt.each([
    ['C:\\', 'c:/project/src/'],
    ['\\\\Server\\Share\\', '//SERVER/share/project/src/'],
  ])('matches descendants of Windows filesystem root %s', (root, candidate) => {
    const matcher = new RepositoryRootMatcher([root], options);
    expect(matcher.match(candidate)).toBe(root);
  });
});
