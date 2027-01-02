import { lstatSync, readFileSync, realpathSync } from 'fs';
import { basename, dirname, join, resolve } from 'path';

function sameText(a: string, b: string): boolean {
  return process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

/** Compare two paths, also through symlinks and junctions. */
function samePath(a: string, b: string): boolean {
  if (sameText(a, b)) return true;
  try {
    return sameText(realpathSync.native(a), realpathSync.native(b));
  } catch {
    // degradation-audit: optional-capability - a path that cannot be
    // resolved is not proved to be the same file.
    return false;
  }
}

/** Only trust a registration owned by the checkout's .git/worktrees directory. */
function registeredMainRoot(gitDir: string, marker: string): string | null {
  const registrations = dirname(gitDir);
  const common = dirname(registrations);
  if (
    basename(common) !== '.git' ||
    basename(registrations) !== 'worktrees' ||
    !lstatSync(common).isDirectory() ||
    !lstatSync(registrations).isDirectory() ||
    !lstatSync(gitDir).isDirectory()
  ) {
    return null;
  }

  const commonFile = join(gitDir, 'commondir');
  const backFile = join(gitDir, 'gitdir');
  if (!lstatSync(commonFile).isFile() || !lstatSync(backFile).isFile()) {
    return null;
  }
  const declared = resolve(gitDir, readFileSync(commonFile, 'utf-8').trim());
  if (!sameText(declared, common)) return null;
  const back = resolve(gitDir, readFileSync(backFile, 'utf-8').trim());
  return samePath(back, marker) ? dirname(common) : null;
}

/** A linked git worktree: its own root and the main checkout it belongs to. */
export interface LinkedWorktree {
  readonly worktreeRoot: string;
  readonly mainRoot: string;
}

/** Resolve the main checkout of a linked git worktree without starting git. */
export function worktreeMainRoot(start: string): string | null {
  return linkedWorktreeOf(start)?.mainRoot ?? null;
}

/**
 * Find the linked worktree that holds `start` (the nearest `.git` marker) and
 * the main checkout behind it, without starting git.
 */
export function linkedWorktreeOf(start: string): LinkedWorktree | null {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    const marker = join(dir, '.git');
    let markerIsFile: boolean;
    try {
      // lstat: a `.git` symlink to another worktree's file must not pass the
      // real-path back-pointer check below.
      const stat = lstatSync(marker);
      if (stat.isSymbolicLink()) return null;
      markerIsFile = stat.isFile();
    } catch (error: unknown) {
      // degradation-audit: optional-capability - only an absent marker permits
      // walking up. A permission error might hide a nested repository.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
      const parent = dirname(dir);
      if (parent === dir) return null;
      continue;
    }
    if (!markerIsFile) return null;
    try {
      const pointer = /^gitdir: (.+)$/.exec(
        readFileSync(marker, 'utf-8').trimEnd(),
      );
      if (pointer === null) return null;
      const mainRoot = registeredMainRoot(resolve(dir, pointer[1]), marker);
      return mainRoot === null ? null : { worktreeRoot: dir, mainRoot };
    } catch {
      // degradation-audit: optional-capability - an unreadable worktree pointer
      // cannot supply a trustworthy main checkout key.
      return null;
    }
  }
}
