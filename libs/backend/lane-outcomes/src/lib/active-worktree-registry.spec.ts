jest.mock('node:fs', () => ({ existsSync: jest.fn(), realpathSync: jest.fn() }));
import { existsSync, realpathSync } from 'node:fs';
import { ActiveWorktreeRegistry } from './active-worktree-registry';

/** `gitDirs`: directories that have a `.git` entry. `realPaths`: symlink → real path. */
function fakeGitTree(gitDirs: readonly string[], realPaths: Readonly<Record<string, string>> = {}) {
  (existsSync as unknown as jest.Mock).mockImplementation(
    (p: string) => gitDirs.some((dir) => p === `${dir}/.git`),
  );
  (realpathSync as unknown as jest.Mock).mockImplementation((p: string) => realPaths[p] ?? p);
}

describe('ActiveWorktreeRegistry', () => {
  afterEach(() => jest.resetAllMocks());

  it('marks both live runs through the last snapshot, independently of completion order', () => {
    fakeGitTree(['/repo']);
    const registry = new ActiveWorktreeRegistry();
    const first = registry.register('/repo', 'one', 'implement');
    expect(registry.register('/repo', 'one', 'implement')).toBe(first);
    expect(first.overlapped).toBe(false);
    const second = registry.register('/repo/.', 'two', 'tests');
    second.unregister();
    expect(first.overlapped).toBe(true);
    expect(second.overlapped).toBe(true);
    first.unregister();
    expect(registry.register('/repo', 'one', null).overlapped).toBe(false);
  });

  it('leaves a review run unjoined and its own coverage unknown', () => {
    fakeGitTree(['/repo', '/other']);
    const registry = new ActiveWorktreeRegistry();
    const first = registry.register('/repo', 'one', 'batch');
    for (const kind of ['review', 'document-review', 'visual-review'] as const) {
      expect(registry.register('/repo', kind, kind).overlapped).toBeNull();
    }
    expect(registry.register('/other', 'two', 'implement').overlapped).toBe(false);
    expect(first.overlapped).toBe(false);
  });

  it('keys two subdirectories of one worktree on the same Git root, so they overlap', () => {
    fakeGitTree(['/repo/wt']);
    const registry = new ActiveWorktreeRegistry();
    const a = registry.register('/repo/wt/pkg-a', 'one', 'implement');
    const b = registry.register('/repo/wt/pkg-b', 'two', 'implement');
    expect(a.overlapped).toBe(true);
    expect(b.overlapped).toBe(true);
  });

  it('keys a symlink and its real path on the same Git root, so they overlap', () => {
    fakeGitTree(['/link/to/wt', '/real/wt'], { '/link/to/wt': '/real/wt' });
    const registry = new ActiveWorktreeRegistry();
    const viaSymlink = registry.register('/link/to/wt', 'one', 'implement');
    const viaRealPath = registry.register('/real/wt', 'two', 'implement');
    expect(viaSymlink.overlapped).toBe(true);
    expect(viaRealPath.overlapped).toBe(true);
  });

  it('does not overlap the main checkout with a worktree nested inside it', () => {
    // Each has its own `.git` entry at its own top level (a worktree's is a
    // file, not a directory), so the walk-up stops locally and never
    // reaches the main checkout's `.git`: a naive parent-folder check would
    // wrongly see the nested worktree as part of the main checkout's tree.
    fakeGitTree(['/main', '/main/.claude-worktrees/wt']);
    const registry = new ActiveWorktreeRegistry();
    const main = registry.register('/main', 'one', 'implement');
    const worktree = registry.register('/main/.claude-worktrees/wt', 'two', 'implement');
    expect(main.overlapped).toBe(false);
    expect(worktree.overlapped).toBe(false);
  });

  it('leaves an unresolvable Git root unjoined and its own coverage unknown', () => {
    fakeGitTree([]);
    const registry = new ActiveWorktreeRegistry();
    const registration = registry.register('/nowhere', 'one', 'implement');
    expect(registration.overlapped).toBeNull();
    expect(() => registration.unregister()).not.toThrow();
  });
});
