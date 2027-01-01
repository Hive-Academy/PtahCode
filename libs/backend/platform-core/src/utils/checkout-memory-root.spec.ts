import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { checkoutMemoryRoot } from './checkout-memory-root';

describe('checkoutMemoryRoot', () => {
  let base: string;
  let main: string;
  let worktree: string;
  let gitDir: string;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'checkout-memory-root-'));
    main = join(base, 'repo');
    worktree = join(base, 'wt');
    gitDir = join(main, '.git', 'worktrees', 'wt');
    mkdirSync(gitDir, { recursive: true });
    mkdirSync(worktree);
    writeFileSync(join(gitDir, 'commondir'), '../..\n');
    writeFileSync(join(gitDir, 'gitdir'), `${join(worktree, '.git')}\n`);
    writeFileSync(join(worktree, '.git'), `gitdir: ${gitDir}\n`);
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('returns the main checkout for a linked worktree', () => {
    expect(checkoutMemoryRoot(worktree)).toBe(main);
  });

  it('returns the main checkout for a folder inside a linked worktree', () => {
    const nested = join(worktree, 'libs', 'core');
    mkdirSync(nested, { recursive: true });
    expect(checkoutMemoryRoot(nested)).toBe(main);
  });

  it('returns the input for a plain repository and a folder inside it', () => {
    const nested = join(main, 'libs');
    mkdirSync(nested);
    expect(checkoutMemoryRoot(main)).toBe(main);
    expect(checkoutMemoryRoot(nested)).toBe(nested);
  });

  it('returns the input for a forged pointer', () => {
    const forged = join(base, 'forged');
    mkdirSync(forged);
    writeFileSync(join(forged, '.git'), `gitdir: ${gitDir}\n`);
    expect(checkoutMemoryRoot(forged)).toBe(forged);
  });

  // File symlinks need extra rights on Windows.
  (process.platform === 'win32' ? it.skip : it)(
    'returns the input when .git is a symlink to the file of a worktree',
    () => {
      const linked = join(base, 'linked');
      mkdirSync(linked);
      symlinkSync(join(worktree, '.git'), join(linked, '.git'));
      expect(checkoutMemoryRoot(linked)).toBe(linked);
    },
  );

  it('returns a missing path unchanged', () => {
    const missing = join(base, 'missing', 'folder');
    expect(checkoutMemoryRoot(missing)).toBe(missing);
  });

  it('returns a blank or relative path unchanged, also when the process runs in a worktree', () => {
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(worktree);
    try {
      for (const input of ['', '  ', 'libs']) {
        expect(checkoutMemoryRoot(input)).toBe(input);
      }
    } finally {
      cwd.mockRestore();
    }
  });
});
