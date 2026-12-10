import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  execGit,
  GitQueueDeadlineError,
  WORKTREE_GIT_TIMEOUT_MS,
} from './exec-git';
import {
  clearPendingWorktreeCheckout,
  isMissing,
  readManagedWorktrees,
  reconcilePendingWorktreeCheckout,
  recordPendingWorktreeCheckout,
  withWorktreeMutationLease,
  worktreePathKey,
} from './worktree-mutation';
import type { GitWriteRunner } from '../services/git/git-write-lock';
import { beginWorktreeRemoval } from './worktree-registration';

export type WorktreeNodeModulesState =
  | { readonly status: 'linked'; readonly linkPath: string }
  | { readonly status: 'absent'; readonly linkPath: string }
  | { readonly status: 'source-absent'; readonly linkPath: string }
  | { readonly status: 'removed'; readonly linkPath: string };

/**
 * Windows only: the native real path, so an 8.3 short name (RUNNER~1)
 * and Git's long name compare equal. A missing path keeps its spelling.
 */
async function realPathOnWindows(value: string): Promise<string> {
  if (process.platform !== 'win32') return value;
  try {
    const real = await fs.realpath(value);
    return (await isCanonicalWorktreePath(value, real)) ? real : value;
  } catch (error: unknown) {
    if (isMissing(error)) return value;
    throw error;
  }
}

async function isCanonicalWorktreePath(value: string, real: string): Promise<boolean> {
  if (worktreePathKey(value) === worktreePathKey(real)) return true;
  if (process.platform !== 'win32') return false;

  // Native realpath expands 8.3 names and follows junctions. Allow spelling
  // differences only when no component redirects through a link.
  let current = path.resolve(value);
  while (current !== path.dirname(current)) {
    if (!(await fs.lstat(current)).isDirectory()) return false;
    current = path.dirname(current);
  }
  return true;
}

async function inspect(
  root: string,
  worktreePath: string,
  run: GitWriteRunner,
) {
  const [primary, ...siblings] = await readManagedWorktrees(root, run);
  if (primary.isBare)
    throw new Error(
      'Cannot resolve dependencies from a bare primary repository',
    );
  const realParent = await fs.realpath(worktreePath);
  const key = worktreePathKey(realParent);
  const primaryPath = await fs.realpath(primary.path);
  const registeredPaths = await Promise.all(siblings.map(async (entry) => {
    if (process.platform !== 'win32') return entry.path;
    const real = await fs.realpath(entry.path).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
    if (real && await isCanonicalWorktreePath(entry.path, real)) return real;
    return undefined;
  }));
  if (
    !(await isCanonicalWorktreePath(worktreePath, realParent)) ||
    key === worktreePathKey(primaryPath) ||
    !registeredPaths.some((registered) => registered && worktreePathKey(registered) === key)
  ) {
    throw new Error(
      `Not a canonical registered secondary worktree: ${worktreePath}`,
    );
  }
  const source = path.join(primaryPath, 'node_modules');
  const linkPath = path.join(realParent, 'node_modules');
  const [parent, leaf] = await Promise.all([
    fs.stat(realParent),
    fs.lstat(linkPath).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    }),
  ]);
  if (leaf) {
    if (!leaf.isSymbolicLink())
      throw new Error(
        `Refusing to replace or remove ${linkPath}: expected a managed link`,
      );
    const target = await fs.readlink(linkPath);
    if (
      worktreePathKey(path.resolve(realParent, target)) !==
      worktreePathKey(source)
    ) {
      throw new Error(`Unexpected link target at ${linkPath}: ${target}`);
    }
    const actual = await fs.realpath(linkPath);
    if (
      worktreePathKey(actual) !== worktreePathKey(source) ||
      !(await fs.stat(source)).isDirectory()
    ) {
      throw new Error(`Cannot verify dependency link at ${linkPath}`);
    }
  }
  const nested = siblings.find((candidate, index) =>
    isNestedWorktree(realParent, registeredPaths[index] ?? candidate.path) ||
    isNestedWorktree(worktreePath, candidate.path),
  );
  return { realParent, parent, leaf, source, linkPath, nested };
}

function isNestedWorktree(parent: string, candidate: string): boolean {
  const relative = path.relative(
    worktreePathKey(parent),
    worktreePathKey(candidate),
  );
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/** Inspect without mutation. Hold the repository lease across inspection and removal. */
export async function inspectWorktreeNodeModules(
  root: string,
  worktreePath: string,
  run: GitWriteRunner = execGit,
): Promise<WorktreeNodeModulesState> {
  const { leaf, linkPath } = await inspect(root, worktreePath, run);
  return { status: leaf ? 'linked' : 'absent', linkPath };
}

export async function linkWorktreeNodeModules(
  root: string,
  worktreePath: string,
  run: GitWriteRunner = execGit,
): Promise<WorktreeNodeModulesState> {
  const { leaf, source, linkPath } = await inspect(root, worktreePath, run);
  if (!leaf) {
    const actual = await fs.realpath(source).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
    if (!actual) return { status: 'source-absent', linkPath };
    if (
      worktreePathKey(actual) !== worktreePathKey(source) ||
      !(await fs.stat(actual)).isDirectory()
    ) {
      throw new Error(`Expected canonical directory at ${source}`);
    }
    await fs.symlink(
      source,
      linkPath,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  }
  return { status: 'linked', linkPath };
}

/** Unlink only the verified leaf. Call immediately before Git removal inside the lease. */
export async function unlinkWorktreeNodeModules(
  root: string,
  worktreePath: string,
  run: GitWriteRunner = execGit,
): Promise<WorktreeNodeModulesState> {
  const { realParent, parent, leaf, linkPath, nested } = await inspect(
    root,
    worktreePath,
    run,
  );
  if (nested) {
    throw new Error(
      `Refusing to prepare removal of a worktree containing another registered worktree: ${nested.path}`,
    );
  }
  if (!leaf) return { status: 'absent', linkPath };
  const currentParent = await fs.lstat(realParent);
  const currentLeaf = await fs.lstat(linkPath);
  if (
    !currentParent.isDirectory() ||
    currentParent.dev !== parent.dev ||
    currentParent.ino !== parent.ino ||
    !currentLeaf.isSymbolicLink() ||
    currentLeaf.dev !== leaf.dev ||
    currentLeaf.ino !== leaf.ino
  ) {
    throw new Error(
      `Dependency link or parent changed during inspection: ${linkPath}`,
    );
  }
  if (process.platform === 'win32') await fs.rmdir(linkPath);
  else await fs.unlink(linkPath);
  return { status: 'removed', linkPath };
}

async function resolveCheckoutBase(
  root: string,
  branch: string,
  createBranch: boolean,
  run: GitWriteRunner,
  startPoint?: string,
): Promise<{ baseSha: string; trackingRef?: string }> {
  const verify = (ref: string) =>
    run(['rev-parse', '--verify', '--end-of-options', ref], root);
  const base = await verify(
    createBranch ? (startPoint ?? 'HEAD') : `refs/heads/${branch}`,
  );
  if (base.exitCode === 0 && base.stdout.trim()) {
    return { baseSha: base.stdout.trim() };
  }
  const resolutionError = () =>
    new Error(base.stderr.trim() || 'Cannot resolve checkout commit');
  if (createBranch) throw resolutionError();

  const remotes = await run(['remote'], root);
  if (remotes.exitCode !== 0) throw resolutionError();
  const source = `refs/heads/${branch}`;
  const candidates: Array<{ remote: string; baseSha: string; trackingRef: string }> = [];
  for (const remote of remotes.stdout.trim().split(/\r?\n/).filter(Boolean)) {
    const fetch = await run(['config', '--get-all', `remote.${remote}.fetch`], root);
    if (fetch.exitCode === 1) continue;
    if (fetch.exitCode !== 0) throw resolutionError();
    // Git resolves the branch through the remote's fetch mapping.
    for (const refspec of fetch.stdout.trim().split(/\r?\n/)) {
      const [from, to] = refspec.replace(/^\+/, '').split(':');
      if (!to?.startsWith('refs/')) continue;
      const star = from.indexOf('*');
      let trackingRef: string;
      if (star === -1) {
        if (from !== source) continue;
        trackingRef = to;
      } else {
        const prefix = from.slice(0, star);
        const suffix = from.slice(star + 1);
        if (!source.startsWith(prefix) || !source.endsWith(suffix) ||
          source.length < prefix.length + suffix.length) continue;
        trackingRef = to.replace('*', () =>
          source.slice(prefix.length, source.length - suffix.length),
        );
      }
      const resolved = await verify(trackingRef);
      if (resolved.exitCode === 0 && resolved.stdout.trim()) {
        candidates.push({ remote, trackingRef, baseSha: resolved.stdout.trim() });
      }
      break;
    }
  }
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) {
    const preferred = await run(['config', '--get', 'checkout.defaultRemote'], root);
    const selected = preferred.exitCode === 0 &&
      candidates.find(({ remote }) => remote === preferred.stdout.trim());
    if (selected) return selected;
    throw new Error(`Multiple remotes track branch: ${branch}`);
  }
  throw resolutionError();
}

/** Optional checkout settings for {@link addManagedWorktree}. */
export interface AddManagedWorktreeOptions {
  /**
   * Commit the new branch starts from. Used only when `createBranch` is true;
   * the default is the current `HEAD` of `root`.
   */
  readonly startPoint?: string;
}

export async function addManagedWorktree(
  root: string,
  worktreePath: string,
  branch: string,
  createBranch: boolean,
  run: GitWriteRunner = execGit,
  options: AddManagedWorktreeOptions = {},
): Promise<WorktreeNodeModulesState> {
  return withWorktreeMutationLease(
    root,
    async (commonDir) => {
      const pending = await reconcilePendingWorktreeCheckout(commonDir, root, worktreePath, run);
      if (pending.kind !== 'absent') {
        if (
          pending.kind !== 'complete' || pending.checkout.branch !== branch
        ) {
          throw new Error(`Checkout requires reconciliation: ${worktreePath}`);
        }
      } else {
        const entries = await readManagedWorktrees(root, run);
        if (
          entries.some(
            (entry) =>
              worktreePathKey(entry.path) === worktreePathKey(worktreePath),
          )
        ) {
          throw new Error(`Worktree already registered: ${worktreePath}`);
        }
        const target = await fs.lstat(worktreePath).catch((error: unknown) => {
          if (isMissing(error)) return undefined;
          throw error;
        });
        if (target && !target.isDirectory())
          throw new Error(`Worktree path is not a directory: ${worktreePath}`);
        const { baseSha, trackingRef } = await resolveCheckoutBase(
          root,
          branch,
          createBranch,
          run,
          options.startPoint,
        );
        const checkout = {
          root,
          worktreePath,
          branch,
          baseSha,
        };
        const tracking = await recordPendingWorktreeCheckout(commonDir, checkout, run);
        const args = createBranch || trackingRef
          ? [
              'worktree',
              'add',
              ...(trackingRef ? ['--track'] : []),
              '-b',
              branch,
              '--end-of-options',
              worktreePath,
              trackingRef ?? checkout.baseSha,
            ]
          : ['worktree', 'add', '--end-of-options', worktreePath, branch];
        const added = await run(args, root, {
          timeoutMs: WORKTREE_GIT_TIMEOUT_MS,
          ...tracking,
        }).catch(async (error: unknown) => {
          if (error instanceof GitQueueDeadlineError) {
            await clearPendingWorktreeCheckout(commonDir, worktreePath);
            throw error;
          }
          if ((await reconcilePendingWorktreeCheckout(commonDir, root, worktreePath, run))
            .kind === 'complete')
            return undefined;
          throw new Error(`Checkout requires reconciliation: ${worktreePath}`, {
            cause: error,
          });
        });
        if (added && added.exitCode !== 0) {
          const after = await readManagedWorktrees(root, run);
          if (
            !after.some(
              (entry) =>
                worktreePathKey(entry.path) === worktreePathKey(worktreePath),
            )
          ) {
            await clearPendingWorktreeCheckout(commonDir, worktreePath);
          }
          throw new Error(added.stderr.trim() || 'Failed to add worktree');
        }
      }
      const link = await linkWorktreeNodeModules(root, worktreePath, run);
      await clearPendingWorktreeCheckout(commonDir, worktreePath);
      return link;
    },
    run,
  );
}

export async function removeManagedWorktree(
  root: string,
  worktreePath: string,
  force: boolean,
  run: GitWriteRunner = execGit,
): Promise<WorktreeNodeModulesState> {
  const target = path.resolve(root, worktreePath);
  return withWorktreeMutationLease(
    root,
    async (commonDir) => {
      const pending = await reconcilePendingWorktreeCheckout(commonDir, root, target, run);
      if (pending.kind === 'liveness-unknown' || pending.kind === 'incomplete') {
        throw new Error(`Checkout requires reconciliation: ${target}`);
      }
      const entries = await readManagedWorktrees(root, run);
      const targetKey = worktreePathKey(await realPathOnWindows(target));
      const secondaries = entries.slice(1);
      const realKeys = await Promise.all(
        secondaries.map(async (candidate) =>
          worktreePathKey(await realPathOnWindows(candidate.path)),
        ),
      );
      const entry = secondaries.find(
        (candidate, index) =>
          worktreePathKey(candidate.path) === worktreePathKey(target) ||
          realKeys[index] === targetKey,
      );
      if (!entry)
        throw new Error(`Not a registered secondary worktree: ${target}`);
      if (entry.locked)
        throw new Error(
          `Worktree is locked${entry.lockReason ? ` (${entry.lockReason})` : ''}; unlock it before removing it.`,
        );
      if (!force) {
        const dependencies = await inspectWorktreeNodeModules(root, target, run);
        if (dependencies.status === 'linked') {
          const status = await run(
            ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'],
            target,
            { timeoutMs: WORKTREE_GIT_TIMEOUT_MS },
          );
          if (status.exitCode !== 0) {
            throw new Error(status.stderr.trim() || 'Cannot verify worktree cleanliness');
          }
          const dirty = status.stdout.split('\0').some((record) =>
            record && record !== '?? node_modules' && !record.startsWith('?? node_modules/'),
          );
          if (dirty) {
            throw new Error('Worktree contains modified or untracked files');
          }
        }
      }
      const link = await unlinkWorktreeNodeModules(root, target, run);
      const args = [
        'worktree',
        'remove',
        ...(force ? ['--force'] : []),
        '--',
        target,
      ];
      try {
        const checked = await inspectWorktreeNodeModules(root, target, run);
        if (checked.status !== 'absent')
          throw new Error(`Dependency link reappeared at ${checked.linkPath}`);
        const finishRemoval = beginWorktreeRemoval(await fs.realpath(target).catch(() => target), entries[0].path);
        try {
          const result = await run(args, root, {
            timeoutMs: WORKTREE_GIT_TIMEOUT_MS,
          });
          if (result.exitCode !== 0)
            throw new Error(result.stderr.trim() || 'Failed to remove worktree');
        } finally {
          finishRemoval();
        }
      } catch (error) {
        if (link.status !== 'removed') throw error;
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(
          `Unlinked ${link.linkPath}, then Git removal failed: ${detail}`,
          { cause: error },
        );
      }
      if (pending.kind === 'complete') await clearPendingWorktreeCheckout(commonDir, target);
      return link;
    },
    run,
  );
}
