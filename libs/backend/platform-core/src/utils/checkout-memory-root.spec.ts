import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  checkoutMemoryRoot,
  checkoutMemoryScope,
} from './checkout-memory-root';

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

  it('names the worktree folder as the old key of its scope, and none elsewhere', () => {
    expect(checkoutMemoryScope(worktree)).toEqual({
      root: main,
      legacyRoot: worktree,
    });
    expect(checkoutMemoryScope(main)).toEqual({ root: main });
  });

  it('maps a sub-folder of a linked worktree to the same sub-folder of the main checkout', () => {
    const nested = join(worktree, 'libs', 'core');
    mkdirSync(nested, { recursive: true });
    expect(checkoutMemoryRoot(nested)).toBe(join(main, 'libs', 'core'));
  });

  it('gives a sub-folder workspace the same key in the main checkout and a worktree', () => {
    const inWorktree = join(worktree, 'packages', 'a');
    const inMain = join(main, 'packages', 'a');
    mkdirSync(inWorktree, { recursive: true });
    mkdirSync(inMain, { recursive: true });
    expect(checkoutMemoryRoot(inWorktree)).toBe(checkoutMemoryRoot(inMain));
    expect(checkoutMemoryRoot(inWorktree)).not.toBe(main);
  });

  it.each(['file', 'directory'])(
    'keeps the worktree path at and below a nested .git %s in main',
    (kind) => {
      const folder = join(worktree, 'nested');
      const child = join(folder, 'src');
      mkdirSync(child, { recursive: true });
      mkdirSync(join(main, 'nested'));
      const marker = join(main, 'nested', '.git');
      if (kind === 'directory') mkdirSync(marker);
      else writeFileSync(marker, 'gitdir: ../other\n');

      expect(checkoutMemoryRoot(folder)).toBe(folder);
      expect(checkoutMemoryRoot(child)).toBe(child);
    },
  );

  it.each(['main', 'worktree'])(
    'keeps the worktree path when a component in %s is a symlink',
    (side) => {
      const other = join(base, 'other');
      mkdirSync(join(other, 'src'), { recursive: true });
      if (side === 'main') {
        mkdirSync(join(worktree, 'nested', 'src'), { recursive: true });
      }
      const root = side === 'main' ? main : worktree;
      symlinkSync(other, join(root, 'nested'), 'junction');

      const folder = join(worktree, 'nested');
      expect(checkoutMemoryRoot(folder)).toBe(folder);
      expect(checkoutMemoryRoot(join(folder, 'src'))).toBe(join(folder, 'src'));
    },
  );

  it('keeps the worktree path when main contains a file instead', () => {
    const folder = join(worktree, 'nested');
    mkdirSync(folder);
    writeFileSync(join(main, 'nested'), '');
    expect(checkoutMemoryRoot(folder)).toBe(folder);
  });

  it('uses the nearest worktree for a worktree nested inside a worktree', () => {
    const inner = join(worktree, 'inner');
    const innerGit = join(main, '.git', 'worktrees', 'inner');
    mkdirSync(innerGit, { recursive: true });
    mkdirSync(join(inner, 'src'), { recursive: true });
    writeFileSync(join(innerGit, 'commondir'), '../..\n');
    writeFileSync(join(innerGit, 'gitdir'), `${join(inner, '.git')}\n`);
    writeFileSync(join(inner, '.git'), `gitdir: ${innerGit}\n`);
    expect(checkoutMemoryRoot(inner)).toBe(main);
    expect(checkoutMemoryRoot(join(inner, 'src'))).toBe(join(main, 'src'));
  });

  it('returns a folder that is no git repository unchanged', () => {
    const plain = join(base, 'plain', 'sub');
    mkdirSync(plain, { recursive: true });
    expect(checkoutMemoryRoot(plain)).toBe(plain);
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
