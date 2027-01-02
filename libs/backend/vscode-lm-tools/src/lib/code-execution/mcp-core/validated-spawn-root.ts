/**
 * Validated spawn root.
 *
 * Decides whether a caller-supplied `cwd` may be used as a spawn root: it must
 * be an absolute, local, existing directory that lies inside an open workspace
 * folder or inside a registered linked git worktree of an open folder. The
 * answer is the canonical (realpath) directory, or `undefined` — every
 * uncertainty fails closed.
 */

import * as fs from 'fs';
import * as path from 'path';
import { execGit } from '@ptah-extension/vscode-core';
import { parseWorktreeList } from '@ptah-extension/shared';
import { canonicalPathInsideRoot } from '../namespace-builders/browser-file-url';

/** Short: a hung git probe must not stall a spawn. */
const GIT_PROBE_TIMEOUT_MS = 5000;

/** UNC / device / `//host` paths, refused before any I/O can touch a share. */
function isUncLike(p: string): boolean {
  return /^[\\/]{2}/.test(p);
}

function isUsablePath(p: unknown): p is string {
  return (
    typeof p === 'string' &&
    p.length > 0 &&
    !p.includes('\0') &&
    !isUncLike(p) &&
    path.isAbsolute(p)
  );
}

/** Canonical existing directory for `p`, or `undefined`. */
async function realDirectory(p: unknown): Promise<string | undefined> {
  if (!isUsablePath(p)) return undefined;
  try {
    const real = await fs.promises.realpath(p);
    if (isUncLike(real)) return undefined;
    return (await fs.promises.stat(real)).isDirectory() ? real : undefined;
  } catch {
    // degradation-audit: reported — an unreadable root grants no access.
    return undefined;
  }
}

function key(p: string): string {
  return process.platform === 'win32' ? path.normalize(p).toLowerCase() : p;
}

/** Identify the checkout containing a canonical directory, including subfolders. */
async function checkoutOf(
  dir: string,
  signal?: AbortSignal,
): Promise<{ root: string; commonDir: string } | undefined> {
  try {
    const { stdout, exitCode } = await execGit(
      ['rev-parse', '--show-toplevel', '--git-common-dir'],
      dir,
      { timeoutMs: GIT_PROBE_TIMEOUT_MS, signal },
    );
    const lines = stdout.replace(/\r?\n$/, '').split(/\r?\n/);
    const [top, common] = lines;
    if (
      exitCode !== 0 ||
      lines.length !== 2 ||
      !isUsablePath(top) ||
      !common ||
      isUncLike(common)
    )
      return undefined;
    const root = await realDirectory(top);
    if (!root || key(root) !== key(top) || !canonicalPathInsideRoot(dir, root))
      return undefined;
    const commonDir = await realDirectory(path.resolve(dir, common));
    return commonDir ? { root, commonDir } : undefined;
  } catch {
    // degradation-audit: reported — a failed Git probe denies the extra root.
    return undefined;
  }
}

/**
 * Whether `cwd` lies inside one of `folder`'s registered worktrees. `folder`
 * and `cwd` are canonical. git runs only in `folder` (for the list) and then
 * in a listed, live, non-prunable worktree.
 */
async function registeredWorktreeContaining(
  folder: string,
  cwd: string,
  signal?: AbortSignal,
): Promise<boolean> {
  let listed: ReturnType<typeof parseWorktreeList>;
  try {
    const { stdout, exitCode } = await execGit(
      ['worktree', 'list', '--porcelain', '-z'],
      folder,
      { timeoutMs: GIT_PROBE_TIMEOUT_MS, signal },
    );
    if (exitCode !== 0) return false;
    listed = parseWorktreeList(stdout);
  } catch {
    // degradation-audit: reported — no worktree is accepted without a listing.
    return false;
  }

  // Match the canonical paths before touching any listed directory. A link
  // substituted anywhere in a listed path must not redirect the grant.
  const live = listed.filter(
    (entry) => !entry.isBare && !entry.prunable && isUsablePath(entry.path),
  );
  const source = await checkoutOf(folder, signal);
  if (!source || !live.some((entry) => key(entry.path) === key(source.root)))
    return false;

  // Opening a subfolder identifies the repository but does not grant access
  // to the rest of its checkout. A nested worktree has its own listed root.
  const match = live
    .filter((entry) => canonicalPathInsideRoot(cwd, entry.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (!match || signal?.aborted) return false;
  if (key(match.path) === key(source.root)) return false;
  const candidate = await realDirectory(match.path);
  if (!candidate || key(candidate) !== key(match.path)) return false;

  const target = await checkoutOf(candidate, signal);
  return (
    target !== undefined &&
    key(target.root) === key(candidate) &&
    key(target.commonDir) === key(source.commonDir)
  );
}

/**
 * The canonical real directory of `cwd` iff `cwd` is an absolute, local,
 * existing directory inside a real open folder or inside a registered linked
 * git worktree of an open folder; otherwise `undefined`.
 */
export async function validatedSpawnRoot(
  cwd: string,
  openFolders: readonly string[],
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (signal?.aborted || !openFolders.length) return undefined;
  const realCwd = await realDirectory(cwd);
  // Downstream readers trim roots and normalize backslashes as separators.
  if (
    !realCwd ||
    realCwd.trim() !== realCwd ||
    (process.platform !== 'win32' && realCwd.includes('\\'))
  )
    return undefined;

  const folders: string[] = [];
  for (const folder of openFolders) {
    if (signal?.aborted) return undefined;
    const real = await realDirectory(folder);
    if (!real) continue;
    if (canonicalPathInsideRoot(realCwd, real)) return realCwd;
    folders.push(real);
  }

  for (const folder of folders) {
    if (signal?.aborted) return undefined;
    if (await registeredWorktreeContaining(folder, realCwd, signal)) {
      return signal?.aborted ? undefined : realCwd;
    }
  }
  return undefined;
}
