import { injectable } from 'tsyringe';
import * as path from 'path';

/**
 * Port for the git side of a doctor batch (decision 15, plan Comp 7).
 *
 * A doctor batch never writes into the open checkout. Its carrier edits land
 * in a new worktree on a new branch `chore/task-hygiene-<stamp>`, committed
 * once, for the user to review before anything reaches main. The host-neutral
 * batch service runs no git itself; it asks this port for every git step.
 *
 * The default binding is {@link UnavailableTaskHygieneGitPort}; the Electron
 * composition root rebinds it to the real adapter.
 */

/** `yyyyMMdd-HHmmss`; the batch id, and the suffix of its branch and worktree. */
export const HYGIENE_STAMP_RE = /^\d{8}-\d{6}$/;

export const HYGIENE_BRANCH_PREFIX = 'chore/task-hygiene-';
export const HYGIENE_WORKTREE_PREFIX = 'task-hygiene-';
/** Trailer key, one line per applied row: `Ptah-Hygiene: <taskId> <kind> from=<status>`. */
export const HYGIENE_TRAILER_KEY = 'Ptah-Hygiene';

export function hygieneBranchName(stamp: string): string {
  return `${HYGIENE_BRANCH_PREFIX}${stamp}`;
}

/** Commit subject the host writes, and the only one Undo accepts (guard 3). */
export function hygieneCommitSubject(stamp: string): string {
  return `chore(task-specs): apply task hygiene batch ${stamp}`;
}

/** A worktree `prepare` created; `token` binds it to this process (abortPrepared). */
export interface PreparedHygieneWorktree {
  mainRoot: string;
  /** Base branch name, e.g. `main`. */
  base: string;
  baseSha: string;
  branch: string;
  worktreePath: string;
  stamp: string;
  token: symbol;
}

export interface HygieneBatchTarget {
  mainRoot: string;
  stamp: string;
  commitSha: string;
}

export interface HygieneBatchDescription {
  commitSha: string;
  baseSha: string;
  /** Registered worktree path, or null when the worktree is gone. */
  worktreePath: string | null;
  /** True when any remote, upstream, other branch or the base contains the commit. */
  published: boolean;
  subject: string;
  /** Raw `Ptah-Hygiene:` trailer values, in commit-message order. */
  trailers: readonly string[];
}

export interface HygieneCommitPatch {
  files: Array<{ path: string; patch: string }>;
  truncated: boolean;
}

/** Parsed `Ptah-Hygiene: <taskId> <kind> from=<status>` trailer from git log. */
export interface HygieneTrailerRecord {
  commitSha: string;
  kind: string;
  fromStatus: string;
}

/** Existing unmerged hygiene restore branch for one `(taskId, baseSha)` pair. */
export interface ExistingHygieneRestoreBranch {
  stamp: string;
  branch: string;
  commitSha: string;
  baseSha: string;
  worktreePath: string;
  /** Raw `task.md` from the restore commit, or null if unreadable. */
  carrierText: string | null;
}

export interface HygieneCloseOutPolicy {
  queueCap: number;
  hookEnabled: boolean;
}

export type HygieneErrorCode =
  | 'PREPARE_FAILED'
  | 'COMMIT_FAILED'
  | 'DISCARD_REFUSED'
  | 'HYGIENE_UNAVAILABLE';

/** Typed failure every port method throws; `guard` names the refusing guard. */
export class HygieneError extends Error {
  constructor(
    readonly code: HygieneErrorCode,
    message: string,
    readonly guard?: string,
  ) {
    super(message);
    this.name = 'HygieneError';
  }
}

export function isHygieneError(error: unknown): error is HygieneError {
  return error instanceof HygieneError;
}

/** Where a batch for an open root would be delivered (read-only). */
export interface HygieneBaseTarget {
  /** The repository's main checkout; worktrees go under `<mainRoot>/.claude-worktrees/`. */
  mainRoot: string;
  base: string;
  baseSha: string;
}

export function hygieneWorktreePath(mainRoot: string, stamp: string): string {
  return path.join(mainRoot, '.claude-worktrees', `${HYGIENE_WORKTREE_PREFIX}${stamp}`);
}

export interface TaskHygieneGitPort {
  /** Read-only: resolve the main checkout and base tip for an open root (plan time). */
  resolveBase(openRoot: string): Promise<HygieneBaseTarget>;
  /** Create the hygiene branch and worktree from the base tip. */
  prepare(openRoot: string, stamp: string): Promise<PreparedHygieneWorktree>;
  readBaseCarrier(prepared: PreparedHygieneWorktree, folder: string): Promise<string | null>;
  /** Commit the supplied carrier text at each worktree-relative path. */
  commit(
    prepared: PreparedHygieneWorktree,
    carriers: ReadonlyMap<string, string>,
    message: string,
  ): Promise<{ commitSha: string }>;
  /** Internal rollback inside the same apply call: nothing committed. */
  abortPrepared(prepared: PreparedHygieneWorktree): Promise<void>;
  /** User-clicked Undo of a committed, unpublished batch (guards 1-5). */
  discardCommitted(target: HygieneBatchTarget): Promise<void>;
  /** Read-only patch of the batch commit for "View changes" (D23). */
  showCommit(target: HygieneBatchTarget): Promise<HygieneCommitPatch>;
  /** Re-derive a batch after restart from its stamp. null = branch gone. */
  describeBatch(mainRoot: string, stamp: string): Promise<HygieneBatchDescription | null>;
  /**
   * Restore (Comp 12): newest retirement `Ptah-Hygiene: <taskId> ...` trailer
   * reachable from `baseSha` (the prepared base commit, not a moving ref).
   * null = none or malformed.
   */
  latestHygieneTrailer(
    mainRoot: string,
    taskId: string,
    baseSha: string,
  ): Promise<HygieneTrailerRecord | null>;
  /**
   * Find the pending hygiene restore branch for `taskId`: one host restore
   * commit whose parent is `baseSha` or an ancestor of it, and which has not
   * landed on `baseSha` yet. The returned `baseSha` is that parent. Returns
   * null when no such branch exists (never created, merged, or deleted).
   */
  findExistingRestoreBranch(
    mainRoot: string,
    taskId: string,
    baseSha: string,
  ): Promise<ExistingHygieneRestoreBranch | null>;
  closeOutPolicy(): HygieneCloseOutPolicy;
}

/** DI token, beside the port (task-folder-visibility pattern). */
export const TASK_HYGIENE_GIT_PORT = Symbol.for('TaskSpecsHygieneGitPort');

/**
 * Default binding for hosts with no hygiene adapter. Every git step throws
 * `HYGIENE_UNAVAILABLE`, so the batch service reports a typed error instead of
 * writing anywhere. The close-out policy reports the hook as disabled: with no
 * adapter nothing can be applied, so no run can start.
 */
@injectable()
export class UnavailableTaskHygieneGitPort implements TaskHygieneGitPort {
  private unavailable(): never {
    throw new HygieneError(
      'HYGIENE_UNAVAILABLE',
      'Task hygiene batches are available in the Ptah desktop app only.',
    );
  }

  async resolveBase(): Promise<HygieneBaseTarget> {
    return this.unavailable();
  }

  async prepare(): Promise<PreparedHygieneWorktree> {
    return this.unavailable();
  }

  async commit(): Promise<{ commitSha: string }> {
    return this.unavailable();
  }

  async readBaseCarrier(): Promise<string | null> {
    return this.unavailable();
  }

  async abortPrepared(): Promise<void> {
    return this.unavailable();
  }

  async discardCommitted(): Promise<void> {
    return this.unavailable();
  }

  async showCommit(): Promise<HygieneCommitPatch> {
    return this.unavailable();
  }

  async describeBatch(): Promise<HygieneBatchDescription | null> {
    return this.unavailable();
  }

  async latestHygieneTrailer(
    _mainRoot: string,
    _taskId: string,
    _baseSha: string,
  ): Promise<HygieneTrailerRecord | null> {
    return this.unavailable();
  }

  async findExistingRestoreBranch(
    _mainRoot: string,
    _taskId: string,
    _baseSha: string,
  ): Promise<ExistingHygieneRestoreBranch | null> {
    return this.unavailable();
  }

  closeOutPolicy(): HygieneCloseOutPolicy {
    return { queueCap: 0, hookEnabled: false };
  }
}
