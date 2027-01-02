/**
 * Creates, verifies and rolls back one child session's git worktree
 * (TASK_2026_584). Nothing else: the spawner owns the session.
 *
 * Every git call is an argument array through `execGit` (no shell), with the
 * worktree timeout and, in Electron, the off-thread process spawner. The
 * directory name comes from `resolveWorktreePath` (hashed, no traversal). The
 * target's nearest existing ancestor is checked by realpath containment in the
 * root before the checkout, and the created path again after it.
 *
 * Rollback removes only what this call created and reports every step; it
 * never throws and never hides a failed step.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { inject, injectable } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  isPathWithinRoots,
  type IOutputChannel,
  type IProcessSpawner,
} from '@ptah-extension/platform-core';
import {
  DEFAULT_GIT_TIMEOUT_MS,
  GitQueueDeadlineError,
  WORKTREE_GIT_TIMEOUT_MS,
  clearPendingWorktreeCheckout,
  inspectWorktreeNodeModules,
  linkWorktreeNodeModules,
  readManagedWorktrees,
  readPendingWorktreeCheckout,
  reconcilePendingWorktreeCheckout,
  recordPendingWorktreeCheckout,
  unlinkWorktreeNodeModules,
  withWorktreeMutationLease,
  worktreePathKey,
  execGit,
  type ExecGitOptions,
  resolveWorktreePath,
} from '@ptah-extension/vscode-core';
import { SDK_TOKENS, insideNotesWorkspace } from '@ptah-extension/agent-sdk';
import type {
  SessionChildRollbackStep,
  SessionSpawnRefusalCode,
} from './session-spawner.port';

const LOG_PREFIX = '[ChildWorktreeProvisioner]';

/**
 * The records harness sync writes when a session starts in a root. They hold
 * no user work. Other files there are kept: `.history/` has saved user copies,
 * and a `.lock` means that a sync may still write.
 */
const HARNESS_BOOKKEEPING_FILE =
  /^\.ptah\/harness\/(?:state|[a-z]+\.manifest)\.json$/;

/** A worktree this provisioner created. */
export interface ChildWorktree {
  /** The repository root the worktree was added from. */
  readonly root: string;
  readonly branch: string;
  /** The path git was given; also the path to remove on rollback. */
  readonly worktreePath: string;
  /** The commit the branch was created at. */
  readonly baseSha: string;
  readonly childStartId?: string;
  /** Only a worktree created by this start may be rolled back. */
  readonly owned?: boolean;
}

export type ChildWorktreeRefusal = Extract<
  SessionSpawnRefusalCode,
  | 'invalid-arguments'
  | 'branch-exists'
  | 'worktree-failed'
  | 'worktree-outside-workspace'
>;

export interface ChildWorktreeRollbackStep extends SessionChildRollbackStep {
  readonly phase: 'unlock' | 'index-lock' | 'unlink' | 'remove' | 'branch';
  readonly status: 'done' | 'failed' | 'skipped';
  readonly resource: string;
}

export type ChildWorktreeCreateResult =
  | { readonly ok: true; readonly worktree: ChildWorktree }
  | {
      readonly ok: false;
      readonly refusal: ChildWorktreeRefusal;
      readonly detail: string;
      /** Present when this call created something and had to remove it. */
      readonly rollback?: readonly ChildWorktreeRollbackStep[];
      readonly reconciliationRequired?: {
        readonly branch: string;
        readonly worktreePath: string;
        readonly baseSha: string;
      };
    };

export type ChildCheckoutReconciliation =
  | { readonly kind: 'absent' | 'complete' }
  | {
      readonly kind: 'incomplete';
      readonly cleaned: boolean;
      readonly rollback: readonly ChildWorktreeRollbackStep[];
    }
  | { readonly kind: 'liveness-unknown' };

@injectable()
export class ChildWorktreeProvisioner {
  constructor(
    @inject(PLATFORM_TOKENS.OUTPUT_CHANNEL)
    private readonly output: IOutputChannel,
    /** Electron binds the off-thread spawner; elsewhere git runs inline. */
    @inject(SDK_TOKENS.SDK_PROCESS_SPAWNER, { isOptional: true })
    private readonly spawner: IProcessSpawner | null = null,
  ) {}

  /**
   * Create `branch` at `baseRef` (default `HEAD`) in a fresh worktree under
   * `root`. A refused start can report a partial checkout for reconciliation.
   */
  async create(
    root: string,
    branch: string,
    baseRef?: string,
    signal?: AbortSignal,
    onLeaseAcquired?: () => void,
    childStartId?: string,
    guard?: () => void,
  ): Promise<ChildWorktreeCreateResult> {
    // A leading '-' would reach git as an option, never as a name.
    if (!branch.trim() || branch.startsWith('-')) {
      return refuse('invalid-arguments', `invalid branch name "${branch}"`);
    }
    const base = baseRef?.trim() || 'HEAD';
    if (base.startsWith('-')) {
      return refuse('invalid-arguments', `invalid base ref "${base}"`);
    }
    // A checkout runs hooks, so a stopped start must not begin one, also when
    // the stop comes after the lease.
    const mayStart =
      signal || guard
        ? () => {
            if (signal?.aborted)
              throw new Error('The start was stopped before the checkout.');
            guard?.();
          }
        : undefined;

    try {
      return await withWorktreeMutationLease(
        root,
        async (commonDir) => {
          try {
            onLeaseAcquired?.();
          } catch (error) {
            this.log(`Worktree lease callback failed: ${errorMessage(error)}`);
          }
          mayStart?.();
          const format = await this.git(
            ['check-ref-format', '--branch', branch],
            root,
          );
          if (format.exitCode !== 0 || format.stdout.trim() !== branch) {
            return refuse(
              'invalid-arguments',
              `"${branch}" is not a valid branch name${stderrSuffix(format.stderr)}`,
            );
          }

          const worktreePath = resolveWorktreePath(root, branch);
          // Git follows a linked parent, so check it before anything is written.
          if (!insideNotesWorkspace(root, worktreePath)) {
            return refuse(
              'worktree-outside-workspace',
              `the worktree ${worktreePath} resolves outside ${root}`,
            );
          }
          const journal = await readPendingWorktreeCheckout(
            commonDir,
            worktreePath,
          );
          if (
            journal &&
            journal.phase !== 'prepared' &&
            (!childStartId || journal.childStartId !== childStartId)
          ) {
            return refuse(
              'branch-exists',
              'A different operation owns the pending checkout',
            );
          }
          const pending = await reconcilePendingWorktreeCheckout(
            commonDir,
            root,
            worktreePath,
            this.git,
            childStartId,
          );
          if (pending.kind !== 'absent') {
            const worktree = {
              ...pending.checkout,
              root,
              owned: true,
              childStartId,
            };
            if (worktree.branch !== branch || pending.kind !== 'complete') {
              return this.unresolved(
                worktree,
                'A previous checkout requires reconciliation',
              );
            }
            return this.finishCheckout(worktree, commonDir);
          }
          const existing = await this.git(
            ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
            root,
          );
          if (existing.exitCode === 0) {
            return refuse(
              'branch-exists',
              `branch "${branch}" already exists; pick a new branch name`,
            );
          }
          if (existing.exitCode !== 1) {
            throw new Error(
              existing.stderr.trim() ||
                `Cannot verify absence of branch ${branch}`,
            );
          }

          const resolved = await this.git(
            ['rev-parse', '--verify', '--quiet', `${base}^{commit}`],
            root,
          );
          const baseSha = resolved.stdout.trim();
          if (resolved.exitCode !== 0 || !baseSha) {
            return refuse(
              'invalid-arguments',
              `base ref "${base}" does not name a commit`,
            );
          }

          const entries = await readManagedWorktrees(root, this.git);
          if (
            (await pathExists(worktreePath)) ||
            entries.some(
              (entry) =>
                worktreePathKey(entry.path) === worktreePathKey(worktreePath),
            )
          ) {
            return refuse(
              'worktree-failed',
              `the worktree directory ${worktreePath} already exists`,
            );
          }

          const worktree: ChildWorktree = {
            root,
            branch,
            worktreePath,
            baseSha,
            owned: true,
            ...(childStartId ? { childStartId } : {}),
          };
          return this.addAndVerify(worktree, commonDir, mayStart);
        },
        this.git,
        signal,
      );
    } catch (error: unknown) {
      // degradation-audit: reported - the git failure (timeout, spawn error)
      // is returned to the caller as `worktree-failed` with its message.
      const detail = error instanceof Error ? error.message : String(error);
      this.log(`git failed before the worktree existed: ${detail}`);
      return refuse('worktree-failed', detail);
    }
  }

  /** Verify a registered worktree still exists on the expected branch. */
  async attach(
    root: string,
    branch: string,
    worktreePath: string,
  ): Promise<ChildWorktreeCreateResult> {
    try {
      const [realRoot, realPath] = await Promise.all([
        fs.realpath(root),
        fs.realpath(worktreePath),
      ]);
      if (!isPathWithinRoots(realPath, [realRoot])) {
        return refuse(
          'worktree-outside-workspace',
          `the worktree ${worktreePath} is outside ${root}`,
        );
      }
      const current = await this.git(
        ['symbolic-ref', '--quiet', '--short', 'HEAD'],
        realPath,
      );
      if (current.exitCode !== 0 || current.stdout.trim() !== branch) {
        return refuse(
          'branch-exists',
          `worktree ${worktreePath} is not on branch "${branch}"`,
        );
      }
      const head = await this.git(['rev-parse', '--verify', 'HEAD'], realPath);
      if (head.exitCode !== 0 || !head.stdout.trim()) {
        return refuse(
          'worktree-failed',
          `cannot resolve HEAD in ${worktreePath}`,
        );
      }
      return {
        ok: true,
        worktree: {
          root,
          branch,
          worktreePath: realPath,
          baseSha: head.stdout.trim(),
          owned: false,
        },
      };
    } catch (error: unknown) {
      return refuse(
        'worktree-failed',
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  /** Reconcile the previous checkout while excluding managed mutations. */
  async reconcile(
    root: string,
    branch: string,
    childStartId: string,
    signal: AbortSignal,
    onLeaseAcquired: () => void,
  ): Promise<ChildCheckoutReconciliation> {
    const worktreePath = resolveWorktreePath(root, branch);
    return withWorktreeMutationLease(
      root,
      async (commonDir) => {
        onLeaseAcquired();
        const journal = await readPendingWorktreeCheckout(
          commonDir,
          worktreePath,
        );
        if (!journal) return { kind: 'absent' };
        if (
          journal.phase !== 'prepared' &&
          journal.childStartId !== childStartId
        )
          return { kind: 'liveness-unknown' };
        const outcome = await reconcilePendingWorktreeCheckout(
          commonDir,
          root,
          worktreePath,
          this.git,
          childStartId,
        );
        if (outcome.kind === 'absent') return outcome;
        if (outcome.checkout.branch !== branch)
          return { kind: 'liveness-unknown' };
        if (outcome.kind !== 'incomplete') return { kind: outcome.kind };
        const rollback = await this.rollbackOwned(
          { ...outcome.checkout, owned: true },
          commonDir,
          true,
        );
        const cleaned = rollback.every((step) => step.status !== 'failed');
        if (cleaned)
          await clearPendingWorktreeCheckout(commonDir, worktreePath);
        return { kind: 'incomplete', cleaned, rollback };
      },
      this.git,
      signal,
    );
  }

  /** Release the startup journal after the provider has accepted the child. */
  async commitCheckout(worktree: ChildWorktree): Promise<void> {
    const { childStartId } = worktree;
    if (!childStartId) return;
    await withWorktreeMutationLease(
      worktree.root,
      async (commonDir) => {
        const journal = await readPendingWorktreeCheckout(
          commonDir,
          worktree.worktreePath,
        );
        if (journal?.childStartId === childStartId)
          await clearPendingWorktreeCheckout(commonDir, worktree.worktreePath);
      },
      this.git,
    );
  }

  /** Roll back a checkout owned by this start. */
  async rollback(
    worktree: ChildWorktree,
  ): Promise<readonly ChildWorktreeRollbackStep[]> {
    if (worktree.owned !== true) return [];
    try {
      return await withWorktreeMutationLease(
        worktree.root,
        async (commonDir) => {
          const journal = await readPendingWorktreeCheckout(
            commonDir,
            worktree.worktreePath,
          );
          if (
            journal &&
            (!worktree.childStartId ||
              journal.childStartId !== worktree.childStartId)
          ) {
            return [
              rollbackStep(
                worktree,
                'remove',
                'failed',
                'Checkout requires reconciliation',
              ),
            ];
          }
          const steps = await this.rollbackOwned(worktree, commonDir, false);
          if (journal && steps.every((step) => step.status !== 'failed'))
            await clearPendingWorktreeCheckout(
              commonDir,
              worktree.worktreePath,
            );
          return steps;
        },
        this.git,
      );
    } catch (error) {
      return [rollbackStep(worktree, 'remove', 'failed', errorMessage(error))];
    }
  }

  private async addAndVerify(
    worktree: ChildWorktree,
    commonDir: string,
    guard?: () => void,
  ): Promise<ChildWorktreeCreateResult> {
    const { root, branch, worktreePath, baseSha, childStartId } = worktree;
    guard?.();
    const tracking = await recordPendingWorktreeCheckout(
      commonDir,
      { root, branch, worktreePath, baseSha, childStartId },
      this.git,
    );
    let guardRefused = false;
    const runGuard = (): void => {
      if (!guard) return;
      try {
        guard();
      } catch (error) {
        guardRefused = true;
        throw error;
      }
    };
    let added;
    try {
      runGuard();
      added = await this.git(
        ['worktree', 'add', '-b', branch, worktreePath, baseSha],
        root,
        {
          timeoutMs: WORKTREE_GIT_TIMEOUT_MS,
          ...tracking,
          ...(guard || tracking?.beforeSpawn
            ? {
                beforeSpawn: () => {
                  runGuard();
                  tracking?.beforeSpawn?.();
                },
              }
            : {}),
        },
      );
    } catch (error) {
      if (error instanceof GitQueueDeadlineError || guardRefused) {
        await clearPendingWorktreeCheckout(commonDir, worktreePath);
        return refuse('worktree-failed', errorMessage(error));
      }
      if (
        (
          await reconcilePendingWorktreeCheckout(
            commonDir,
            root,
            worktreePath,
            this.git,
            childStartId,
          )
        ).kind === 'complete'
      ) {
        return this.finishCheckout(worktree, commonDir);
      }
      return this.unresolved(worktree, errorMessage(error));
    }
    if (added.exitCode !== 0) {
      const rollback = await this.rollbackOwned(worktree, commonDir, true);
      if (rollback.every((step) => step.status !== 'failed')) {
        await clearPendingWorktreeCheckout(commonDir, worktreePath);
      }
      return {
        ok: false,
        refusal: 'worktree-failed',
        detail:
          added.stderr.trim() || `git worktree add exited ${added.exitCode}`,
        rollback,
        ...(rollback.some((step) => step.status === 'failed')
          ? { reconciliationRequired: { branch, worktreePath, baseSha } }
          : {}),
      };
    }
    return this.finishCheckout(worktree, commonDir);
  }

  private async finishCheckout(
    worktree: ChildWorktree,
    commonDir: string,
  ): Promise<ChildWorktreeCreateResult> {
    const { root, branch, worktreePath, baseSha } = worktree;
    try {
      const [realPath, realRoot] = await Promise.all([
        fs.realpath(worktreePath),
        fs.realpath(root),
      ]);
      if (!isPathWithinRoots(realPath, [realRoot])) {
        return this.unresolved(
          worktree,
          `Worktree does not resolve inside ${root}`,
        );
      }
      const link = await linkWorktreeNodeModules(root, worktreePath, this.git);
      if (link.status === 'source-absent')
        this.log(`Skipped dependency link at ${link.linkPath}: source absent`);
      if (!worktree.childStartId)
        await clearPendingWorktreeCheckout(commonDir, worktreePath);
      this.log(`created ${worktreePath} on ${branch} at ${baseSha}`);
      return { ok: true, worktree };
    } catch (error) {
      return this.unresolved(worktree, errorMessage(error));
    }
  }

  private unresolved(
    worktree: ChildWorktree,
    detail: string,
  ): ChildWorktreeCreateResult {
    const { branch, worktreePath, baseSha } = worktree;
    this.log(`Checkout requires reconciliation at ${worktreePath}: ${detail}`);
    return {
      ok: false,
      refusal: 'worktree-failed',
      detail: `Checkout requires reconciliation at ${worktreePath}: ${detail}`,
      reconciliationRequired: { branch, worktreePath, baseSha },
    };
  }

  private async rollbackOwned(
    worktree: ChildWorktree,
    commonDir: string,
    partial: boolean,
  ): Promise<readonly ChildWorktreeRollbackStep[]> {
    const { root, worktreePath, branch, baseSha } = worktree;
    const steps: ChildWorktreeRollbackStep[] = [];
    let phase: ChildWorktreeRollbackStep['phase'] = 'remove';
    const registered = (entry: { path: string }) =>
      worktreePathKey(entry.path) === worktreePathKey(worktreePath);
    try {
      const entries = await readManagedWorktrees(root, this.git);
      const entry = entries.find(registered);
      const exists = await pathExists(worktreePath);
      const ref = `refs/heads/${branch}`;
      const branchRef = await this.git(
        ['show-ref', '--verify', '--hash', ref],
        root,
      );
      if (branchRef.exitCode !== 0) {
        const absent = await this.git(
          ['show-ref', '--verify', '--quiet', ref],
          root,
        );
        if (absent.exitCode !== 1 || entry || exists)
          throw new Error(`Cannot verify owned ref ${ref}`);
      } else if (branchRef.stdout.trim() !== baseSha) {
        throw new Error(`Ref changed: ${ref}`);
      }

      if (entry) {
        if (
          entry.isMain ||
          entry.branch !== branch ||
          entry.head !== baseSha.slice(0, 8)
        ) {
          throw new Error('Registration does not match the owned checkout');
        }
        if (entry.locked && (!partial || entry.lockReason !== 'initializing')) {
          throw new Error(
            `Worktree is locked: ${entry.lockReason ?? 'reason unavailable'}`,
          );
        }
        phase = 'index-lock';
        if (!exists && entry.locked)
          throw new Error(
            'Cannot verify the administrative directory of the missing checkout',
          );
        if (exists) {
          const real = await fs.realpath(worktreePath);
          if (worktreePathKey(real) !== worktreePathKey(worktreePath))
            throw new Error('Worktree path changed');
          const adminResult = await this.git(
            ['rev-parse', '--absolute-git-dir'],
            worktreePath,
          );
          if (adminResult.exitCode !== 0 || !adminResult.stdout.trim())
            throw new Error('Cannot resolve worktree Git directory');
          const admin = await fs.realpath(adminResult.stdout.trim());
          if (!isPathWithinRoots(admin, [join(commonDir, 'worktrees')]))
            throw new Error(
              'Worktree Git directory is outside the common directory',
            );
          // There is no portable owner information in index.lock. An external
          // Git writer may still own it even after our Git process closes.
          if (await pathExists(join(admin, 'index.lock')))
            throw new Error(
              `Cannot prove ${join(admin, 'index.lock')} has no Git writer`,
            );
          steps.push(rollbackStep(worktree, phase, 'skipped', 'No index lock'));
          const status = await this.git(
            [
              '--no-optional-locks',
              'status',
              '--porcelain=v1',
              '-z',
              '--no-renames',
              '--untracked-files=all',
              // Lists each ignored file, not only the ignored directory.
              '--ignored=traditional',
              '--',
              '.',
              ':(exclude,top)node_modules',
            ],
            worktreePath,
          );
          const unexpected = summarizeUnexpectedStatus(status.stdout, partial);
          if (status.exitCode !== 0 || unexpected) {
            phase = 'remove';
            // The stderr of git status can name files, so it is not reported.
            throw new Error(
              status.exitCode !== 0
                ? `Cannot read worktree status: git exited ${status.exitCode}`
                : `Worktree contains unexpected changes: ${unexpected}. Run git status --ignored in the worktree to see them.`,
            );
          }
          phase = 'unlink';
          const link = await unlinkWorktreeNodeModules(
            root,
            worktreePath,
            this.git,
          );
          steps.push(
            rollbackStep(
              worktree,
              phase,
              link.status === 'removed' ? 'done' : 'skipped',
              link.linkPath,
            ),
          );
        }
        if (entry.locked) {
          phase = 'unlock';
          await this.checkedGit(
            ['worktree', 'unlock', '--', worktreePath],
            root,
          );
          steps.push(rollbackStep(worktree, phase, 'done'));
        }
        phase = 'remove';
        if (
          exists &&
          (await inspectWorktreeNodeModules(root, worktreePath, this.git))
            .status !== 'absent'
        ) {
          throw new Error('Dependency link reappeared before Git removal');
        }
        await this.checkedGit(
          ['worktree', 'remove', '--force', '--', worktreePath],
          root,
        );
        if (
          (await pathExists(worktreePath)) ||
          (await readManagedWorktrees(root, this.git)).some(registered)
        ) {
          throw new Error('Checkout path or registration survived removal');
        }
        steps.push(rollbackStep(worktree, phase, 'done'));
      } else if (exists) {
        throw new Error('Unregistered checkout path still exists');
      } else {
        steps.push(
          rollbackStep(
            worktree,
            'remove',
            'skipped',
            'Path and registration absent',
          ),
        );
      }

      phase = 'branch';
      if (branchRef.exitCode === 0) {
        if (
          (await readManagedWorktrees(root, this.git)).some(
            (candidate) => candidate.branch === branch,
          )
        ) {
          throw new Error(`Branch still checked out: ${ref}`);
        }
        await this.checkedGit(['update-ref', '-d', ref, baseSha], root);
        steps.push(rollbackStep(worktree, phase, 'done'));
      } else {
        steps.push(rollbackStep(worktree, phase, 'skipped', 'Branch absent'));
      }
    } catch (error) {
      steps.push(rollbackStep(worktree, phase, 'failed', errorMessage(error)));
      if (phase !== 'branch')
        steps.push(
          rollbackStep(
            worktree,
            'branch',
            'skipped',
            'Worktree removal could not be confirmed',
          ),
        );
    }
    return steps;
  }

  private async checkedGit(args: string[], cwd: string): Promise<void> {
    const result = await this.git(args, cwd, {
      timeoutMs: WORKTREE_GIT_TIMEOUT_MS,
    });
    if (result.exitCode !== 0)
      throw new Error(
        result.stderr.trim() || `git ${args[0]} exited ${result.exitCode}`,
      );
  }

  private readonly git = (
    args: string[],
    cwd: string,
    options?: ExecGitOptions,
  ) =>
    execGit(args, cwd, {
      timeoutMs: DEFAULT_GIT_TIMEOUT_MS,
      ...options,
      ...(this.spawner ? { spawner: this.spawner } : {}),
    });

  private log(message: string): void {
    this.output.appendLine(`${LOG_PREFIX} ${message}`);
  }
}

function refuse(
  refusal: ChildWorktreeRefusal,
  detail: string,
): ChildWorktreeCreateResult {
  return { ok: false, refusal, detail };
}

function stderrSuffix(stderr: string): string {
  const text = stderr.trim();
  return text ? `: ${text}` : '';
}

/**
 * Counts by kind of the `status --porcelain=v1 -z --no-renames` entries that
 * the start did not create, or '' when there are none. An interrupted checkout
 * (`partial`) also has missing files. No file name is returned: the text goes
 * to the model provider and the host log, and a name can hold private text.
 */
function summarizeUnexpectedStatus(stdout: string, partial: boolean): string {
  let untracked = 0;
  let ignored = 0;
  let changed = 0;
  for (const line of stdout.split('\0').filter(Boolean)) {
    const code = line.slice(0, 2);
    if (code === '??' || code === '!!') {
      if (HARNESS_BOOKKEEPING_FILE.test(line.slice(3))) continue;
      if (code === '??') untracked++;
      else ignored++;
    } else if (!(partial && code === ' D')) {
      changed++;
    }
  }
  return [
    untracked && `${untracked} untracked`,
    ignored && `${ignored} ignored`,
    changed && `${changed} modified or deleted`,
  ]
    .filter(Boolean)
    .join(', ');
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await fs.lstat(path);
    return true;
  } catch (error: unknown) {
    // degradation-audit: optional-capability - only ENOENT means "absent";
    // any other error is treated as "present" so nothing is overwritten.
    return (error as NodeJS.ErrnoException)?.code !== 'ENOENT';
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function rollbackStep(
  worktree: ChildWorktree,
  phase: ChildWorktreeRollbackStep['phase'],
  status: ChildWorktreeRollbackStep['status'],
  detail?: string,
): ChildWorktreeRollbackStep {
  return {
    step:
      phase === 'branch'
        ? 'delete-branch'
        : phase === 'unlink'
          ? 'remove-link'
          : 'remove-worktree',
    phase,
    status,
    resource:
      phase === 'branch'
        ? `refs/heads/${worktree.branch}`
        : worktree.worktreePath,
    ok: status !== 'failed',
    ...(detail ? { detail } : {}),
  };
}
