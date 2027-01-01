import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { worktreeMainRoot } from './worktree-main-root';

describe('worktreeMainRoot', () => {
  let base: string;
  let main: string;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'git-main-root-'));
    main = join(base, 'repo');
    mkdirSync(join(main, '.git', 'worktrees', 'wt'), { recursive: true });
    writeFileSync(
      join(main, '.git', 'worktrees', 'wt', 'commondir'),
      '../..\n',
    );
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  function linkWorktree(
    dir: string,
    pointer: string,
    backPointer = true,
  ): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.git'), `gitdir: ${pointer}\n`);
    const gitDir = resolve(dir, pointer);
    if (backPointer) {
      mkdirSync(gitDir, { recursive: true });
      writeFileSync(
        join(gitDir, 'gitdir'),
        `${join(dir, '.git').replace(/\\/g, '/')}\n`,
      );
    }
  }

  it('returns null for a forged pointer that the main repository does not link back', () => {
    const real = join(main, '.claude-worktrees', 'wt');
    linkWorktree(real, join(main, '.git', 'worktrees', 'wt'));
    const forged = join(base, 'other-workspace');
    linkWorktree(forged, join(main, '.git', 'worktrees', 'wt'), false);
    expect(worktreeMainRoot(forged)).toBeNull();
  });

  it('rejects a matching back-pointer with a redirected commondir', () => {
    const wt = join(base, 'wt');
    const admin = join(base, 'other', '.git', 'worktrees', 'wt');
    linkWorktree(wt, admin);
    writeFileSync(join(admin, 'commondir'), join(main, '.git'));
    expect(worktreeMainRoot(wt)).toBeNull();
  });

  it('rejects an admin directory symlinked outside the checkout', () => {
    const wt = join(base, 'wt');
    const admin = join(base, 'outside');
    const registration = join(main, '.git', 'worktrees', 'alias');
    mkdirSync(admin);
    symlinkSync(admin, registration, 'junction');
    linkWorktree(wt, registration);
    writeFileSync(join(admin, 'commondir'), '../..\n');
    expect(worktreeMainRoot(wt)).toBeNull();
  });

  // Windows can return ENOENT instead of ENOTDIR for a file in the path.
  (process.platform === 'win32' ? it.skip : it)(
    'stops on a non-directory instead of adopting its parent worktree',
    () => {
      const wt = join(base, 'wt');
      linkWorktree(wt, join(main, '.git', 'worktrees', 'wt'));
      const file = join(wt, 'file');
      writeFileSync(file, '');
      expect(worktreeMainRoot(file)).toBeNull();
    },
  );

  it('stops at a malformed marker inside a worktree', () => {
    const wt = join(base, 'wt');
    linkWorktree(wt, join(main, '.git', 'worktrees', 'wt'));
    const nested = join(wt, 'nested');
    const admin = join(main, '.git', 'worktrees', 'nested');
    linkWorktree(nested, admin);
    writeFileSync(join(admin, 'commondir'), '../..\n');
    writeFileSync(join(nested, '.git'), `broken\ngitdir: ${admin}\n`);
    expect(worktreeMainRoot(nested)).toBeNull();
  });

  it('accepts a worktree opened through a directory symlink or junction', () => {
    const wt = join(main, '.claude-worktrees', 'wt');
    linkWorktree(wt, join(main, '.git', 'worktrees', 'wt'));
    const alias = join(base, 'alias');
    symlinkSync(wt, alias, 'junction');
    expect(worktreeMainRoot(alias)).toBe(resolve(main));
  });

  it('returns null when the .git marker is a symlink to a real worktree file', () => {
    const wt = join(main, '.claude-worktrees', 'wt');
    linkWorktree(wt, join(main, '.git', 'worktrees', 'wt'));
    const forged = join(base, 'forged');
    mkdirSync(forged, { recursive: true });
    try {
      symlinkSync(join(wt, '.git'), join(forged, '.git'), 'file');
    } catch {
      return; // file symlinks need a privilege on Windows; nothing to test.
    }
    expect(worktreeMainRoot(forged)).toBeNull();
  });

  it('returns null when the back-pointer file is missing', () => {
    const wt = join(base, 'no-back');
    linkWorktree(wt, join(main, '.git', 'worktrees', 'wt'), false);
    expect(worktreeMainRoot(wt)).toBeNull();
  });

  it('returns the main checkout for a linked worktree with an absolute gitdir', () => {
    const wt = join(main, '.claude-worktrees', 'wt');
    linkWorktree(wt, join(main, '.git', 'worktrees', 'wt').replace(/\\/g, '/'));
    expect(worktreeMainRoot(wt)).toBe(resolve(main));
  });

  it('resolves a relative gitdir against the worktree folder', () => {
    const wt = join(base, 'sibling-wt');
    linkWorktree(wt, '../repo/.git/worktrees/wt');
    expect(worktreeMainRoot(wt)).toBe(resolve(main));
  });

  it('walks up from a nested folder of the worktree', () => {
    const wt = join(main, '.claude-worktrees', 'wt');
    linkWorktree(wt, join(main, '.git', 'worktrees', 'wt'));
    const nested = join(wt, 'libs', 'a');
    mkdirSync(nested, { recursive: true });
    expect(worktreeMainRoot(nested)).toBe(resolve(main));
  });

  it('returns null for the main checkout itself', () => {
    expect(worktreeMainRoot(main)).toBeNull();
  });

  it('returns null for a submodule-style pointer with no commondir', () => {
    const gitDir = join(base, 'modules', 'sub');
    mkdirSync(gitDir, { recursive: true });
    const sub = join(base, 'sub');
    linkWorktree(sub, gitDir);
    expect(worktreeMainRoot(sub)).toBeNull();
  });

  it('returns null for a .git file without a gitdir line', () => {
    const wt = join(base, 'broken');
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(wt, '.git'), 'not a pointer\n');
    expect(worktreeMainRoot(wt)).toBeNull();
  });
});
