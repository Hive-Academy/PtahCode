import {
  DestroyRef,
  Injectable,
  NgZone,
  computed,
  effect,
  inject,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import {
  AppStateManager,
  ClaudeRpcService,
  FILE_LINK_OPENER,
} from '@ptah-extension/core';
import {
  BULK_CHUNK_SIZE,
  DEFAULT_TASK_SORT,
  EMPTY_TASK_FILTER,
  TASK_ESTIMATES,
  TASK_STATUSES,
  buildTaskGraph,
  computeDoctorBatchCloseOut,
  filterTasks,
  isTaskFilterActive,
  sortTasks,
  type DoctorBatchPlan,
  type DoctorBatchResult,
  type ExcludedTaskFolder,
  type TaskEstimate,
  type TaskFilterSpec,
  type TaskGraph,
  type TaskMetadataPatch,
  type TaskSortSpec,
  isDocFile,
  type DocFile,
  type TasksSweepResult,
  type TaskSpecDetail,
  type TaskSpecSummary,
  type TaskStatus,
  type TaskType,
  type TaskWorktreeRef,
  type TasksBoardResult,
  type TasksBulkLabelMode,
  type TasksBulkResultItem,
  type TasksChangedNotification,
  type TasksCreateParams,
  type TasksCreateResult,
  type TasksHygieneDiffResult,
  type TasksHygieneError,
  type TasksHygieneRestoreResult,
  type TasksPrScanStatusResult,
  type TasksRowsResult,
  type TasksUpdateMetadataResult,
} from '@ptah-extension/shared';
import {
  TASK_STATUS_LABELS,
  isTaskExclusionReason,
} from '../task-presentation';
import {
  TaskFolderStore,
  type TaskDocumentState,
  type TaskFolderListing,
} from './task-folder.store';
import {
  isOpenableRootFile,
  type TaskFolderBreadcrumb,
  type TaskFolderEntry,
} from './task-folder-entries';
import { TASKS_CHANGED_MESSAGE_TYPE } from '../tasks-changed';
import { TasksChangedFeed } from './tasks-changed-feed.service';

/**
 * Re-exported under its original name so `services.ts` and every existing
 * importer keep working; the constant itself lives in `../tasks-changed`.
 */
export { TASKS_CHANGED_MESSAGE_TYPE };

/** Full scans may cover hundreds of task folders and need a batch-sized budget. */
const REINDEX_TIMEOUT_MS = 120_000;

/** A sweep may delete dozens of folders; the 30s default is too tight. */
const SWEEP_TIMEOUT_MS = 60_000;

/** A hygiene scan reads git history and every carrier; apply commits once. */
const HYGIENE_TIMEOUT_MS = 120_000;

/** Where the doctor batch dialog is: see {@link TaskHygieneState}. */
export type TaskHygienePhase =
  'scanning' | 'ready' | 'applying' | 'applied' | 'error';

/** The "View changes" diff of an applied batch. */
export type TaskHygieneDiff = Extract<TasksHygieneDiffResult, { ok: true }>;

/**
 * Apply was sent but no reply came back (timeout or transport drop). Not a
 * host code: the host may still have committed the batch, so the dialog must
 * not claim a rollback the way `COMMIT_FAILED` does.
 */
export interface TaskHygieneApplyUnconfirmed {
  readonly code: 'APPLY_UNCONFIRMED';
  readonly message: string;
  /** The branch the batch would be committed on, for the user to check. */
  readonly targetBranch: string;
}

/** A failure the doctor dialog shows: a host refusal or a local one. */
export type TaskHygieneError = TasksHygieneError | TaskHygieneApplyUnconfirmed;

/**
 * The doctor batch ("Review stale tasks…") session, or `null` when the
 * dialog is closed. One immutable value per transition so the dialog reads one
 * input; `plan` keeps its reference across transitions, which is what keeps
 * the dialog's row selection from resetting on a progress push.
 */
export interface TaskHygieneState {
  readonly phase: TaskHygienePhase;
  readonly plan: DoctorBatchPlan | null;
  readonly result: DoctorBatchResult | null;
  /** Rows written so far, from `tasks:hygieneProgress` (applying only). */
  readonly progress: { readonly done: number; readonly total: number } | null;
  /** Why the scan or the apply failed (`phase === 'error'`). */
  readonly error: TaskHygieneError | null;
  readonly undoing: boolean;
  /** The discarded commit once Undo succeeded. */
  readonly undoneCommitSha: string | null;
  readonly undoError: TasksHygieneError | null;
  readonly diffLoading: boolean;
  readonly diff: TaskHygieneDiff | null;
  readonly diffError: TasksHygieneError | null;
}

const HYGIENE_IDLE: Omit<TaskHygieneState, 'phase'> = {
  plan: null,
  result: null,
  progress: null,
  error: null,
  undoing: false,
  undoneCommitSha: null,
  undoError: null,
  diffLoading: false,
  diff: null,
  diffError: null,
};

/** A transport failure, shaped like the host's typed refusal. */
function hygieneTransportError(
  code: TasksHygieneError['code'],
  error: unknown,
  fallback: string,
): TasksHygieneError {
  return {
    code,
    message:
      typeof error === 'string' && error !== ''
        ? error
        : error instanceof Error
          ? error.message
          : fallback,
  };
}

/** Narrow an untrusted `tasks:hygieneProgress` payload. */
function parseHygieneProgress(
  payload: unknown,
): { batchId: string; done: number; total: number } | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const { batchId, done, total } = payload as Record<string, unknown>;
  if (typeof batchId !== 'string' || batchId === '') return null;
  if (typeof done !== 'number' || typeof total !== 'number') return null;
  if (!Number.isFinite(done) || !Number.isFinite(total) || total < 0) {
    return null;
  }
  return { batchId, done: Math.max(0, Math.min(done, total)), total };
}

/** Board-refresh outcome recorded on a restore receipt (Finding 8). */
export type TaskRestoreRefreshStatus =
  | { readonly state: 'ok' }
  | { readonly state: 'skipped' }
  | { readonly state: 'failed'; readonly message: string };

/**
 * Delivery receipt for one committed, pending-merge restore (Finding 2 + 8).
 *
 * Restore writes its commit on a separate `chore/task-hygiene-*` branch in a
 * dedicated worktree; the open checkout stays archived until that branch
 * merges. Keeping this receipt per `(workspaceRoot, taskId)` lets the store
 * report the exact branch/commit, preserve non-throwing board-refresh failures,
 * and deduplicate repeated Restore clicks before merge.
 */
export interface TaskRestoreReceipt {
  readonly taskId: string;
  readonly workspaceRoot: string | undefined;
  readonly status: TaskStatus;
  readonly statusInferred: boolean;
  readonly targetBranch: string;
  readonly targetWorktree: string;
  readonly commitSha: string;
  readonly refresh: TaskRestoreRefreshStatus;
}

/** Format a restore receipt banner — always states committed branch + pending merge. */
export function formatRestoreReceiptMessage(receipt: TaskRestoreReceipt): string {
  const statusLabel = TASK_STATUS_LABELS[receipt.status];
  const statusText = receipt.statusInferred
    ? `${statusLabel} (inferred)`
    : statusLabel;
  const shortSha = receipt.commitSha.slice(0, 7);
  const base = `Restore for ${receipt.taskId} (${statusText}) committed on ${receipt.targetBranch} (${shortSha}) — pending merge.`;
  if (receipt.refresh.state === 'failed') {
    return `${base} Board refresh failed: ${receipt.refresh.message}`;
  }
  return base;
}

/**
 * How many rows the host will write for `rowIds`: every selected row, minus
 * the non-retired finishing rows over `queueCap` when the close-out hook is on
 * (the host's X1.2 rule, `TaskHygieneBatchService.apply`). Progress pushes
 * carry this as `total`, so a push with another total belongs to another batch.
 */
function expectedHygieneTotal(
  plan: DoctorBatchPlan,
  rowIds: readonly string[],
): number {
  const selected = new Set(rowIds);
  const selectedRows = plan.rows.filter((row) => selected.has(row.id));
  const { deferredRunRowIds } = computeDoctorBatchCloseOut(selectedRows, {
    closeOutHookEnabled: plan.closeOutHookEnabled,
    queueCap: plan.queueCap,
  });
  return rowIds.length - deferredRunRowIds.length;
}

/**
 * One rendered board column: a status, the tasks currently visible in it, and
 * how many the workspace holds for that status regardless of the filter.
 *
 * Both counts, because a column that says `3` while the header says `181 total`
 * cannot be read: the user cannot tell a nearly-empty status from a heavily
 * filtered one. `total` is what makes `3 of 12` sayable per column, the same
 * contract the header states for the board (FR-C1.2).
 */
export interface TaskBoardColumn {
  status: TaskStatus;
  tasks: TaskSpecSummary[];
  /** Indexed count for this status — unfiltered, straight off the payload. */
  total: number;
}

/**
 * How many tasks carry each estimate, plus how many carry none.
 *
 * Counted over the INDEXED set, never the filtered one: these numbers label the
 * choices in the estimate menu, and a menu whose counts collapse as you select
 * from it cannot tell you what selecting the next entry would do.
 */
export interface TaskEstimateBuckets {
  readonly sized: Readonly<Record<TaskEstimate, number>>;
  readonly unestimated: number;
}

/**
 * Cached, per-workspace board snapshot. The store keeps one of these per
 * workspace key so a workspace switch can paint the last-known board instantly
 * (stale-while-revalidate) instead of flashing empty while the refetch lands.
 */
interface BoardSlice {
  columns: Record<TaskStatus, TaskSpecSummary[]>;
  /** Every folder the scan refused, by name and typed reason. */
  excluded: readonly ExcludedTaskFolder[];
  excludedCount: number;
  specsDirExists: boolean;
}

/**
 * Most folder names a `tasks:changed` push may carry and still be answered by a
 * `tasks:rows` delta. A larger push (a reindex, a bulk write, a branch switch)
 * touches enough of the board that one full `tasks:board` fetch is cheaper
 * than merging, and it also refreshes the excluded-folders list, which the
 * delta does not. Plan Component 1; below the host's `TASKS_ROWS_MAX_FOLDERS`.
 */
export const DELTA_REFRESH_MAX = 20;

/**
 * The folder names a push asks to refresh as a delta, or `null` when the push
 * must be answered by a full board fetch: no names, an empty list, or more
 * than {@link DELTA_REFRESH_MAX}. Non-string and empty entries are dropped and
 * duplicates folded, since the payload crosses the host boundary untyped.
 */
export function deltaFolderNames(
  payload: TasksChangedNotification | undefined,
): readonly string[] | null {
  const raw: unknown = payload?.folderNames;
  if (!Array.isArray(raw)) return null;
  const names = new Set<string>();
  for (const name of raw) {
    if (typeof name === 'string' && name !== '') names.add(name);
  }
  if (names.size === 0 || names.size > DELTA_REFRESH_MAX) return null;
  return [...names];
}

/**
 * Merge a `tasks:rows` answer into a board's columns. Every row whose folder is
 * in `owned` is removed; each returned row for an owned folder is put back in
 * its (effective) status column, at its old position when it stayed in the
 * same column and at the end of the column otherwise. A folder named in
 * `missing` therefore just disappears. Columns that did not change keep their
 * array identity.
 */
function mergeRows(
  columns: Record<TaskStatus, TaskSpecSummary[]>,
  rows: readonly TaskSpecSummary[],
  owned: ReadonlySet<string>,
): Record<TaskStatus, TaskSpecSummary[]> {
  const previous = new Map<string, TaskSpecSummary>();
  for (const status of TASK_STATUSES) {
    for (const task of columns[status]) {
      if (owned.has(task.folderName)) previous.set(task.folderName, task);
    }
  }
  const incoming = new Map<string, TaskSpecSummary>();
  for (const row of rows) {
    if (owned.has(row.folderName) && TASK_STATUSES.includes(row.status)) {
      incoming.set(
        row.folderName,
        withSiblingIdentity(
          withRelationArrays(row),
          previous.get(row.folderName),
        ),
      );
    }
  }
  const placed = new Set<string>();
  const next = emptyColumns();
  for (const status of TASK_STATUSES) {
    const column = columns[status];
    if (!column.some((task) => owned.has(task.folderName))) {
      next[status] = column;
      continue;
    }
    next[status] = column.flatMap((task) => {
      if (!owned.has(task.folderName)) return [task];
      const row = incoming.get(task.folderName);
      // A delta asks the OPEN root, which never holds a sibling-only folder,
      // so "missing" says nothing about it: the row keeps its sibling
      // identity until the next full board fetch reads the worktrees again.
      if (row === undefined) return task.worktree === undefined ? [] : [task];
      if (row.status !== status) return [];
      placed.add(task.folderName);
      return [row];
    });
  }
  // New rows and rows whose status moved are appended at the END of their
  // column. This deviates from the host's canonical order (`orderSummaries`:
  // newest `created` first) until the next full `tasks:board` fetch replaces
  // the columns; accepted delta semantics, it self-heals.
  for (const [folderName, row] of incoming) {
    if (placed.has(folderName)) continue;
    next[row.status] = [...next[row.status], row];
  }
  return next;
}

/**
 * Carry the sibling-worktree facts a `tasks:rows` delta cannot know onto the
 * row it returns, so they last until the next full board fetch (0f.1, 0f.2).
 *
 * `tasks:rows` reads the open root only and never annotates `siblingCopies`.
 * An open row keeps the copies it had. A sibling row whose folder now answers
 * from the open root becomes that open row, and both the worktree it came from
 * and any other sibling copies it carried remain copies of it (deduplicated).
 * The row is returned unchanged when there is nothing to carry.
 */
function withSiblingIdentity(
  row: TaskSpecSummary,
  previous: TaskSpecSummary | undefined,
): TaskSpecSummary {
  if (previous === undefined || row.siblingCopies !== undefined) return row;
  if (previous.worktree !== undefined) {
    const copies: TaskWorktreeRef[] = [previous.worktree];
    if (previous.siblingCopies !== undefined && previous.siblingCopies.length > 0) {
      const seen = new Set<string>([normalizeRootKey(previous.worktree.path)]);
      for (const copy of previous.siblingCopies) {
        const key = normalizeRootKey(copy.path);
        if (seen.has(key)) continue;
        seen.add(key);
        copies.push(copy);
      }
    }
    return { ...row, siblingCopies: copies };
  }
  if (previous.siblingCopies !== undefined) {
    return { ...row, siblingCopies: previous.siblingCopies };
  }
  return row;
}

/**
 * A `tasks:board` sibling row that is safe to render and to route writes by:
 * its `worktree.path` is a non-empty string and its status is one of the six.
 * The payload crosses the host bridge unvalidated (see `withRelationArrays`),
 * and a sibling row with no usable path would send its writes to the open
 * root, which is the one thing 0f.3 forbids.
 */
function isRoutableSiblingRow(row: unknown): row is TaskSpecSummary & {
  worktree: TaskWorktreeRef;
} {
  if (typeof row !== 'object' || row === null) return false;
  const { worktree, status, id } = row as Partial<TaskSpecSummary>;
  return (
    typeof id === 'string' &&
    id !== '' &&
    status !== undefined &&
    TASK_STATUSES.includes(status) &&
    typeof worktree === 'object' &&
    worktree !== null &&
    typeof worktree.path === 'string' &&
    worktree.path !== ''
  );
}

/**
 * Read the typed exclusion list off a `tasks:board` payload.
 *
 * The board result declares `excludedCount` for the header total and carries
 * the named list as an `excluded` array. Both halves are read defensively
 * rather than trusted: this is an external boundary (the payload crosses the
 * host bridge), the field is optional on hosts that predate the named-exclusion
 * contract, and a malformed entry must never reach the template. Anything that
 * is not a non-empty folder name paired with a reason from the shared union is
 * dropped.
 */
export function readExcludedFolders(
  data: TasksBoardResult,
): readonly ExcludedTaskFolder[] {
  const raw = (data as TasksBoardResult & { readonly excluded?: unknown })
    .excluded;
  if (!Array.isArray(raw)) return [];

  const parsed: ExcludedTaskFolder[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { folderName, reason } = entry as {
      folderName?: unknown;
      reason?: unknown;
    };
    if (typeof folderName !== 'string' || folderName.trim().length === 0) {
      continue;
    }
    if (!isTaskExclusionReason(reason)) continue;
    parsed.push({ folderName, reason });
  }
  return parsed;
}

/**
 * Guarantee the four array-valued relation fields on a summary that crossed the
 * host bridge.
 *
 * The contract says `dependsOn`, `labels`, `duplicates` and `relatesTo` are
 * ALWAYS arrays — absent, malformed and empty all collapse to `[]` at the parse
 * boundary — and `buildTaskGraph` iterates all four unconditionally. A payload
 * missing any of them takes the whole board down with a `TypeError` on the
 * first render.
 *
 * ## Why this is not dead code
 *
 * It is NOT a version-skew guard. The extension ships host and webview as one
 * artifact, so a webview can never meet a host built from different sources —
 * that scenario was investigated and is impossible here.
 *
 * The reason is narrower and it still holds: **`tasks:board` crosses the
 * postMessage bridge and nothing on that path validates it.** There is no Zod
 * schema, no runtime narrowing, no assertion anywhere between the host's
 * `JSON.stringify` and this function — the payload is `as`-cast into
 * `TasksBoardResult` and trusted. BR-9 puts validation at every external
 * boundary; this is one, and this is the only validation on it. Until that
 * boundary gets a real schema, deleting this line means any malformed frame —
 * a truncated message, a bug in a future host handler, a replayed frame — is a
 * blank board rather than a card with no metadata on it.
 *
 * The task object is returned UNCHANGED when it is already well-formed, so the
 * normal path allocates nothing and object identity survives a reload.
 */
function withRelationArrays(task: TaskSpecSummary): TaskSpecSummary {
  if (
    Array.isArray(task.dependsOn) &&
    Array.isArray(task.labels) &&
    Array.isArray(task.duplicates) &&
    Array.isArray(task.relatesTo)
  ) {
    return task;
  }
  return {
    ...task,
    dependsOn: Array.isArray(task.dependsOn) ? task.dependsOn : [],
    labels: Array.isArray(task.labels) ? task.labels : [],
    duplicates: Array.isArray(task.duplicates) ? task.duplicates : [],
    relatesTo: Array.isArray(task.relatesTo) ? task.relatesTo : [],
  };
}

/**
 * The checkout identity captured when a per-task action is issued (Finding 3).
 *
 * `workspaceRoot` is the open workspace root at issue time (`undefined` when
 * no workspace was open). `worktree` is set when the target row or displayed
 * detail lives in a sibling worktree, and `undefined` when it lives in the
 * open root. Once captured, this identity is carried through the write queue,
 * the RPC call and its refresh — never re-derived from the board at execution
 * time.
 */
export interface TaskCheckoutTarget {
  readonly workspaceRoot: string | undefined;
  readonly worktree: TaskWorktreeRef | undefined;
}

/**
 * A task copy paired with the checkout identity that owns it. Used by
 * {@link TasksStore.selectedTaskSnapshot} so the command palette builds its
 * displayed labels/status, computed patch, label precondition and write target
 * from one copy and cannot mix a promoted board row with an open detail.
 */
export interface TaskSelectedSnapshot {
  readonly task: TaskSpecSummary;
  readonly target: TaskCheckoutTarget;
}

function sameOptionalRoot(
  a: string | undefined,
  b: string | undefined,
): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return normalizeRootKey(a) === normalizeRootKey(b);
}

function sameCheckoutTarget(
  a: TaskCheckoutTarget,
  b: TaskCheckoutTarget,
): boolean {
  return (
    sameOptionalRoot(a.workspaceRoot, b.workspaceRoot) &&
    sameOptionalRoot(a.worktree?.path, b.worktree?.path)
  );
}

/** Options for {@link TasksStore.applyMetadata}. */
export interface ApplyMetadataOptions {
  /**
   * Re-read the authoritative board (and the open detail, when it is this
   * task) once the write succeeds. Defaults to `true`.
   *
   * The bulk paths pass `false` and issue exactly ONE reload for the whole
   * run instead of one per carrier.
   */
  readonly reload?: boolean;
  /**
   * Explicit checkout identity captured from the exact task copy the caller
   * read when computing `patch` (e.g. a command-palette action built from the
   * displayed detail or from a board row). When omitted, {@link TasksStore}
   * captures the target at issue time via {@link captureActionTarget}.
   */
  readonly target?: TaskCheckoutTarget;
  /**
   * Explicit label baseline (`expectLabels`) taken from the same copy that
   * `patch.labels` was computed from. Honoured only when `patch.labels` is
   * defined; when omitted, {@link TasksStore} derives it from
   * {@link believedLabels} against the resolved target.
   */
  readonly expectLabels?: readonly string[];
}

/**
 * How many tasks must be selected before a bulk status move asks first
 * (FR-C4.12).
 *
 * Ten, and the threshold is EXCLUSIVE: ten tasks run straight away, eleven ask.
 * The number is not a risk assessment — every write in the run is equally
 * irreversible — it is the point past which a user can no longer see the whole
 * selection at once, and therefore can no longer check it by looking. Below it
 * the confirmation would be a dialog whose answer is already on screen.
 *
 * Distinct from {@link BULK_CHUNK_SIZE}, which is a wire limit shared with the
 * RPC boundary. This one is a UI decision and lives only on this side.
 */
export const BULK_CONFIRM_THRESHOLD = 10;

/** The failure codes a bulk item can carry — the write funnel's own (D5). */
type BulkErrorCode = NonNullable<TasksBulkResultItem['error']>['code'];

/**
 * WHAT a bulk run is doing — the one description every stage of the run reads.
 *
 * ## A discriminated union, not two parallel fields
 *
 * The obvious alternative is a `status?: TaskStatus` beside a `label?: string`
 * on {@link BulkProgress} and {@link BulkSummary}. That shape can express two
 * states this feature has no meaning for — both set, and neither set — and the
 * moment it can, every reader has to decide what to do about them, separately.
 * The same refusal {@link TaskBulkOutcome} makes for the board's two still-
 * selected groups: one signal that cannot disagree with itself, rather than two
 * that can.
 *
 * It is also what keeps ONE run method, ONE chunk call and ONE settle: the only
 * place `kind` is inspected is the line that picks which RPC to issue and the
 * sentences that describe it.
 */
export type BulkOperation =
  | { readonly kind: 'status'; readonly status: TaskStatus }
  | {
      readonly kind: 'label';
      readonly label: string;
      readonly mode: TasksBulkLabelMode;
    };

/**
 * A bulk run currently in flight.
 *
 * `done` counts tasks the client has ISSUED a write for and received an answer
 * about — not tasks that succeeded. A run of 120 that ends with 118 failures
 * still reports `120 / 120`, because this number answers "how far through the
 * list are we", and the summary answers "what happened".
 */
export interface BulkProgress {
  /** What every task in this run is having done to it. */
  readonly operation: BulkOperation;
  readonly done: number;
  readonly total: number;
  /**
   * Cancellation has been REQUESTED. It takes effect between chunks — see
   * {@link TasksStore.cancelBulk} — so this being true does not mean the run
   * has stopped, and never means a write was undone.
   */
  readonly cancelled: boolean;
}

/** One task the bulk run could not move, and everything known about why. */
export interface BulkFailure {
  readonly taskId: string;
  /**
   * The task's title as the board last read it, or `null` when the id is no
   * longer on the board (it was deleted, or excluded, between selection and
   * write). Rendered as `{{ interpolation }}` only — it is author text off
   * disk (BR-10).
   */
  readonly title: string | null;
  readonly code: BulkErrorCode;
  /** The backend's own sentence, verbatim. This side invents no wording. */
  readonly message: string;
  /**
   * ON `TASK_CONFLICT` ONLY: what the carrier holds right now (FR-C4.7).
   *
   * The whole reason this field is carried this far. "It changed, try again"
   * is a dead end; "it changed, and it now says In Review" is a decision the
   * user can actually make.
   */
  readonly currentStatus?: TaskStatus;
}

/**
 * One task the run never reached, because it was cancelled first, or because
 * it is a sibling-worktree row that bulk runs skip (0f.6; the row carries
 * `worktree`, which is how the card tells the two apart).
 *
 * A THIRD group, kept apart from {@link BulkFailure} at every layer — the data
 * model, the summary panel, and the card. Nothing was attempted, nothing is on
 * disk, and nothing refused: reporting it beside the failures would tell a user
 * that eighty tasks broke when they pressed Cancel.
 *
 * It carries no `code` and no `message` for the same reason. There is nothing
 * to say about it except that it did not happen yet, and inventing a failure
 * sentence would be the exact false statement this split exists to prevent.
 */
export interface BulkUntouched {
  readonly taskId: string;
  readonly title: string | null;
}

/**
 * How the last run left one task, for the cards that are still selected
 * because of it.
 *
 * After a cancelled run the board holds two kinds of still-checked card that a
 * user must be able to tell apart before deciding what to do: one refused a
 * write, the other was never asked. They are one signal here so the board takes
 * one input rather than two parallel id sets that could disagree.
 */
export type TaskBulkOutcome = 'failed' | 'untouched';

/**
 * What one finished bulk run did. Persistent state, NOT a transient banner
 * (FR-C4.5): it is cleared by the user dismissing it or by the next run, never
 * by a timer, because a list of per-task failures that disappears on its own is
 * a list nobody can act on.
 */
export interface BulkSummary {
  /** What the run was doing to each task. */
  readonly operation: BulkOperation;
  /** How many tasks the user had selected when the run started. */
  readonly requested: number;
  /**
   * How many of them the client actually issued a write for. Equal to
   * `requested` unless the run was cancelled — cancellation is chunk-granular,
   * so this lands on a chunk boundary — or the selection held sibling rows,
   * which are never written by a bulk run.
   */
  readonly attempted: number;
  readonly succeeded: number;
  /**
   * How many of {@link succeeded} needed no write at all — the task already
   * carried the label being added, or already lacked the one being removed.
   *
   * ## A SUB-COUNT of `succeeded`, not a fourth group
   *
   * A no-op is a success: the task ends in the state the user asked for, its
   * `updated` stamp is untouched because nothing was written, and it leaves the
   * selection like any other success. Counting it anywhere else would break the
   * three-group invariant below — and putting it in `untouched` would be the
   * worse of the two mistakes, because that group means "the run never reached
   * this task", which is the opposite of what happened.
   *
   * It is carried separately only so the summary can avoid the false sentence
   * "10 tasks got the label" for a run where 8 of them already had it. Always
   * `0` for a status run: `tasks:bulkUpdateStatus` never sets `noop`, on
   * purpose (see `TasksBulkResultItem.noop`).
   */
  readonly noop: number;
  readonly failures: readonly BulkFailure[];
  /**
   * The tasks the run never reached: the run was cancelled first, or the task
   * is a sibling-worktree row, which bulk runs skip (0f.6). Empty otherwise.
   *
   * `succeeded + failures.length + untouched.length === requested` is the
   * invariant that makes this summary complete: every task the user selected is
   * accounted for in exactly one of the three, so no id can go missing from the
   * report of what happened to it. {@link noop} sits INSIDE `succeeded` and is
   * deliberately absent from that sum.
   */
  readonly untouched: readonly BulkUntouched[];
  readonly cancelled: boolean;
}

/**
 * The shared empty outcome map.
 *
 * One frozen instance rather than a fresh `new Map()` per evaluation: the
 * board, every column and every card read this through an `input`, and a new
 * identity on each read would invalidate their OnPush checks on every change
 * detection pass for the entire time no summary exists — which is nearly all
 * of the time.
 */
const EMPTY_OUTCOMES: ReadonlyMap<string, TaskBulkOutcome> = new Map();

/** Empty six-key column map — every status key is always present (R4). */
function emptyColumns(): Record<TaskStatus, TaskSpecSummary[]> {
  return TASK_STATUSES.reduce(
    (acc, status) => {
      acc[status] = [];
      return acc;
    },
    {} as Record<TaskStatus, TaskSpecSummary[]>,
  );
}

/**
 * Browser-safe workspace-root key used ONLY for cache lookups and for matching
 * the active workspace against a `tasks:changed` push root. Mirrors the intent
 * of the backend `normalizeWorkspaceRoot` (which we cannot import — it lives in
 * a backend lib and pulls in node `path`) without needing Node:
 *
 *  - unify `\` / `/` separators to `/` (the push root is `path.resolve`d, so it
 *    is back-slashed on Windows; `workspaceInfo().path` may use either),
 *  - strip a trailing separator,
 *  - lower-case a leading Windows drive letter (`D:` and `d:` are one root).
 *
 * Both roots are already absolute, so we skip resolution. This is a comparison
 * key only — the raw `workspaceInfo().path` is still sent as the RPC param (the
 * backend re-normalizes it on receipt). The empty string is the "no workspace"
 * key (RPC falls back to the backend's active workspace).
 */
export function normalizeRootKey(root: string): string {
  return root
    .replace(/[\\/]+/g, '/')
    .replace(/\/+$/, '')
    .replace(/^([a-zA-Z]):/, (_m, drive: string) => `${drive.toLowerCase()}:`);
}

/**
 * TasksStore
 *
 * Root-provided signal store for the standalone Tasks board. All data flows
 * through {@link ClaudeRpcService} (`tasks:*`); there is NO optimistic local
 * mutation (R5.7) — status changes and creates re-fetch the authoritative board
 * from the backend, and the `tasks:changed` push (relayed by the eager
 * {@link TasksChangedFeed}, see {@link handleMessage}) refreshes the board
 * whenever the file index moves.
 *
 * Workspace-aware (TASK follow-up): the Electron shell keeps this page mounted
 * across workspace switches. Every `tasks:*` call carries the active workspace
 * root, a constructor {@link effect} reloads the board when the active workspace
 * changes, and a per-workspace {@link boardCache} paints the target board
 * instantly on switch (stale-while-revalidate). A slow response is stamped with
 * the workspace it was issued for so it can never overwrite a board the user has
 * since switched away from.
 */
@Injectable({ providedIn: 'root' })
export class TasksStore {
  private readonly fileLinkOpener = inject(FILE_LINK_OPENER);
  private readonly rpc = inject(ClaudeRpcService);
  private readonly appState = inject(AppStateManager);
  /** Document and folder-browser state, exposed only through this facade. */
  private readonly folder = inject(TaskFolderStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly zone = inject(NgZone);
  private readonly changedFeed = inject(TasksChangedFeed);

  private readonly _columns =
    signal<Record<TaskStatus, TaskSpecSummary[]>>(emptyColumns());
  private readonly _excludedFolders = signal<readonly ExcludedTaskFolder[]>([]);
  private readonly _excludedCount = signal(0);
  private readonly _specsDirExists = signal(true);
  private readonly _loading = signal(false);
  private readonly _loaded = signal(false);
  private readonly _busy = signal(false);
  private readonly _error = signal<string | null>(null);

  /**
   * The last `tasks:board` for the ACTIVE workspace came back refused with the
   * typed `WORKSPACE_NOT_OPEN` code — no folder is open, so the whole `tasks:*`
   * namespace has nothing to answer with (`TasksRpcHandlers.resolveRoot` makes
   * that one check the namespace boundary, deliberately).
   *
   * ## This is NOT a second source of truth for "is a folder open"
   *
   * It records a FETCH OUTCOME, exactly like {@link _error} and
   * {@link _loaded} do — "the host refused the last board read, and why". The
   * only thing this store ever reads the workspace itself from is
   * `AppStateManager.workspaceInfo` (see {@link activeRoot} /
   * {@link activeKey}), and that stays the single source of truth: it is what
   * scopes every RPC, what keys the cache, and what {@link onWorkspaceSwitch}
   * reacts to when a folder finally opens. Deriving this flag from
   * `workspaceInfo` instead would be the wrong call in the other direction —
   * the webview's copy can lag the host's (it is seeded from `ptahConfig` and
   * pushed by the shell), and a board blanked on a stale local read is a worse
   * failure than one blanked on the host's own answer.
   *
   * ## The trade this makes, stated plainly
   *
   * Release depends on an EXTERNAL event moving `workspaceInfo`
   * ({@link onWorkspaceSwitch}) or on a later fetch succeeding. If a refusal
   * ever arrives WITHOUT a matching `workspaceInfo` change — a host-side race,
   * a dropped push — then `activeKey()` never moves, `onWorkspaceSwitch` never
   * fires, and {@link setupVisibilityReconcile}'s guard means no focus event
   * retries either. Recovery in that narrow case is manual, through the
   * "Check again" button, which is deliberately NOT disabled by this flag.
   *
   * That is a trade, not an oversight: the old code self-healed a spurious
   * refusal on the next focus, at the price of an unbounded retry loop for the
   * ordinary case. This buys the bounded loop and pays for it with a manual
   * escape hatch in a case that requires the host to be wrong about its own
   * workspace. Do not "fix" it by re-arming the reconcile — that is the defect.
   */
  private readonly _noWorkspace = signal(false);
  private readonly _actionMessage = signal<string | null>(null);
  /** Committed, pending-merge restore receipts keyed by `(workspaceRoot, taskId)`. */
  private readonly _restoreReceipts = signal<ReadonlyMap<string, TaskRestoreReceipt>>(
    new Map(),
  );
  /** In-flight restore RPCs keyed by `(workspaceRoot, taskId)` for dedupe. */
  private readonly pendingRestores = new Map<
    string,
    Promise<TasksHygieneRestoreResult>
  >();
  /**
   * Operation ids for restore calls whose outcome was unconfirmed (e.g.
   * transport timeout), keyed by `(workspaceRoot, taskId)` so retries reuse
   * the same `requestId` and the host deduplicates to one branch (r3 C).
   */
  private readonly pendingRestoreRequestIds = new Map<string, string>();
  private restoreRequestSeq = 0;
  private readonly _selectedTaskId = signal<string | null>(null);
  private readonly _taskDetail = signal<TaskSpecDetail | null>(null);
  private readonly _detailLoading = signal(false);

  /** The last sweep preview or report — see {@link previewSweep}. */
  private readonly _sweep = signal<TasksSweepResult | null>(null);
  private readonly _sweeping = signal(false);

  /** The doctor batch session — see {@link TaskHygieneState}. */
  private readonly _hygiene = signal<TaskHygieneState | null>(null);
  /**
   * Bumped when a hygiene session opens or closes, so a reply that lands
   * after the dialog closed (or a new scan started) is dropped.
   */
  private hygieneSession = 0;
  /**
   * The batch the progress bar follows: latched from the first progress push
   * that matches the applying total, so a push from another batch (another
   * window, or an earlier apply still running) cannot move the bar.
   */
  private hygieneProgressBatchId: string | null = null;

  /**
   * The active filter and sort. SESSION STATE — never persisted, never sent.
   *
   * Nothing writes these to disk or to settings, and no `tasks:*` call carries
   * them: the whole retrieval layer is `computed()` over the payload the board
   * already holds, so changing a facet issues NO RPC and triggers NO reload
   * (FR-C1.4, NFR-10). Saved views are a separate, explicit act.
   *
   * They survive a reload for free, and deliberately without machinery:
   * `loadBoard` replaces `_columns` and touches nothing else, so a board that
   * refreshes under an active filter comes back filtered (FR-C1.7).
   */
  private readonly _filter = signal<TaskFilterSpec>(EMPTY_TASK_FILTER);
  private readonly _sort = signal<TaskSortSpec>(DEFAULT_TASK_SORT);

  /**
   * The multi-select set (FR-C4.1). SESSION STATE — never persisted, never
   * sent, and never written to a carrier.
   *
   * ## It is COMPLETELY INDEPENDENT of `_selectedTaskId`
   *
   * `_selectedTaskId` is the detail panel: which ONE task is open for reading.
   * This is which tasks a bulk action would write. They are two different
   * questions and they are deliberately not wired together — entering
   * multi-select opens no detail, and clearing the selection closes no detail
   * (plan §6.3). A user checking twelve cards has not asked to read any of
   * them, and a user closing a detail panel has not asked to discard a
   * selection they spent twelve clicks building.
   *
   * The two are also allowed to overlap freely: the open task may or may not be
   * in the set, and neither state constrains the other.
   */
  private readonly _selection = signal<ReadonlySet<string>>(new Set());

  /**
   * Where a Shift-range starts counting from — the last task toggled
   * individually.
   *
   * `null` means "no origin yet", in which case a Shift-click behaves as a
   * plain toggle and becomes the origin itself. That is the only sane reading:
   * a range needs two ends, and inventing the first one (the top of the board,
   * say) would select tasks the user never pointed at.
   */
  private readonly _selectionAnchor = signal<string | null>(null);

  /**
   * Tasks whose bulk write is in flight RIGHT NOW — one chunk's worth
   * (FR-C4.11).
   *
   * Chunks are issued strictly one at a time, so this holds at most
   * {@link BULK_CHUNK_SIZE} ids and is replaced wholesale per chunk rather
   * than accumulated and picked apart. It exists so a card can say "this one is
   * being written" instead of the board going uniformly busy for a run that may
   * take several seconds.
   */
  private readonly _pending = signal<ReadonlySet<string>>(new Set());

  /** The in-flight bulk run, or `null`. See {@link BulkProgress}. */
  private readonly _bulk = signal<BulkProgress | null>(null);

  /** The last finished run's outcome. See {@link BulkSummary}. */
  private readonly _bulkSummary = signal<BulkSummary | null>(null);

  /**
   * A bulk move that is waiting for the user to confirm it (FR-C4.12).
   *
   * ## Why the confirmation decision lives in the store
   *
   * FR-C6.7 requires a bulk action launched from the COMMAND PALETTE to pass
   * through the same confirmation as one launched from the bulk bar. Two
   * surfaces each deciding "is this selection big enough to ask about" is two
   * copies of one rule, and the copy that drifts is the one that writes 120
   * carriers without asking. Every surface calls {@link TasksStore.requestBulk}
   * (through {@link TasksStore.requestBulkStatus} or
   * {@link TasksStore.requestBulkLabel}); this signal is where that one
   * decision is recorded, and the bar renders whatever it holds.
   *
   * It holds the whole {@link BulkOperation}, so a label run passes the same
   * gate as a status run rather than acquiring a second route into the loop.
   */
  private readonly _bulkRequest = signal<BulkOperation | null>(null);

  /** Workspace roots with suppressed `tasks:changed` pushes during this bulk run. */
  private readonly missedPushRoots = new Map<string, string | undefined>();

  /**
   * Last-known board per workspace, keyed by {@link normalizeRootKey}. Used to
   * repaint the target board instantly on switch and to update background
   * workspaces from `tasks:changed` pushes without touching the visible board.
   *
   * Insertion-ordered (LRU): {@link cacheBoard} re-inserts the touched key so
   * the oldest non-active entry is the first eviction candidate once the map
   * exceeds {@link BOARD_CACHE_CAP}. This bounds retained workspaces without
   * coupling to `TabManagerService` (mirrors canvas's `RETAINED_WORKSPACE_CAP`).
   */
  private readonly boardCache = new Map<string, BoardSlice>();

  /** Max retained per-workspace board slices before LRU eviction kicks in. */
  private static readonly BOARD_CACHE_CAP = 8;

  /**
   * Per-key monotonic board-request stamps. Each {@link fetchBoard} bumps its
   * key's counter before firing; on resolve only the latest stamp for that key
   * may write the cache slice or the visible board — so two in-flight fetches
   * for the *same* workspace (switch-revalidate racing a manual reload, or an
   * A→B→A double fetch) can never let the older response win (Issue 4).
   */
  private readonly boardReqSeq = new Map<string, number>();

  /**
   * The board fetch currently in flight per workspace key, for coalescing.
   *
   * {@link boardReqSeq} already keeps an older response from painting over a
   * newer one, but it does so AFTER both round trips have been paid for. Each
   * one costs the host a full `.ptah/specs` rescan, and the triggers that reach
   * this store fan in badly: a `tasks:changed` push per watcher debounce window,
   * a window `focus`, a `visibilitychange`, a workspace switch and the surface's
   * own initial load can all land in the same tick. Nothing deduplicated them,
   * so a burst of five triggers bought five identical scans (observed in the
   * host log as five back-to-back `tasks:board` round trips).
   *
   * REFRESH-ONLY. {@link refreshBoard} joins whatever is already running;
   * {@link loadBoard} never does, and that asymmetry is the whole correctness
   * argument. Every post-write reload goes through `loadBoard`, and joining a
   * fetch that was ISSUED BEFORE the write would resolve it with a board that
   * predates the change the user just made — the one thing no amount of request
   * stamping can repair, because the stale response would be the newest one.
   * A refresh joining a post-write fetch is fine in the other direction: that
   * fetch is strictly fresher than anything the refresh would have issued.
   */
  private readonly boardInFlight = new Map<string, Promise<void>>();

  /**
   * Stamp of the newest {@link refreshRows} call, shared by all workspaces.
   * With {@link rowsOwner} it lets two overlapping delta refreshes naming the
   * same folder resolve in any order: only the newer call writes that row.
   */
  private rowsReqSeq = 0;

  /** Per workspace key: folder name → stamp of the delta call that owns it. */
  private readonly rowsOwner = new Map<string, Map<string, number>>();

  /** Last `tasks:prScanStatus` answer for the active workspace, or `null`. */
  private readonly _prScanStatus = signal<TasksPrScanStatusResult | null>(null);
  /** Why the last `tasks:prScanStatus` call failed, or `null`. */
  private readonly _prScanError = signal<string | null>(null);
  /** True while the newest {@link loadPrScanStatus} call has not answered. */
  private readonly _prScanPending = signal(false);
  /** Monotonic stamp of {@link loadPrScanStatus}; only the newest call writes. */
  private prScanSeq = 0;
  /**
   * True between {@link loadPrScanStatus} and {@link releasePrScanStatus}:
   * someone (the excluded-folders drawer) is showing the scan status, so a
   * workspace switch re-asks for the new workspace instead of leaving it blank.
   */
  private prScanWatched = false;

  /**
   * How many {@link TasksViewComponent} instances are currently mounted.
   *
   * This store is root-provided, so once the Tasks surface has been opened it
   * stays alive (and subscribed to {@link TasksChangedFeed}) for the rest of
   * the session, whether or not the surface is still on screen. Without this counter, every `tasks:changed` push and
   * every window `focus` bought a full board scan to repaint a board nobody was
   * looking at, for the rest of the session.
   *
   * A counter rather than a boolean: the surface is destroyed and re-created on
   * every view switch (`@case ('tasks')` in the app shell), so the new
   * instance's constructor can run before the old instance's `onDestroy`, and a
   * boolean would latch closed on a switch that never actually closed anything.
   *
   * Suppressing a background refresh loses nothing: the surface's constructor
   * issues {@link loadBoard} on mount, so what it renders is always fetched
   * after it appeared.
   */
  private surfaceCount = 0;
  private boardReconcileTimer: number | undefined;
  private boardReconcileDueAt = 0;

  /** Match the host worktree visibility cache TTL. */
  private static readonly BOARD_RECONCILE_INTERVAL_MS = 60_000;

  /**
   * Per-task write queue: the tail of the promise chain currently outstanding
   * for a task id. Consumed by {@link enqueueWrite}; the entry is removed once
   * its own tail settles and nothing newer has replaced it.
   */
  private readonly writeTails = new Map<string, Promise<unknown>>();

  /**
   * Monotonic detail-request stamp. {@link openTask} bumps it before firing and
   * re-checks it after the await so a slower `tasks:get` for an earlier-clicked
   * task (double-click) can never overwrite a fresher selection's detail;
   * {@link closeTask} bumps it too so a late response after a workspace switch
   * (which clears the selection) can never repopulate the detail panel (Issue 2).
   */
  private detailReqSeq = 0;

  /**
   * Monotonic stamp of {@link refreshActiveFromPush} calls. Only the newest
   * call restores the reader, so overlapping pushes restore exactly once.
   */
  private pushRefreshSeq = 0;

  /**
   * What the reader showed before the first of a run of overlapping push
   * refreshes reset it. Kept across those refreshes so a later one never
   * re-reads the target from a reader an earlier one already emptied.
   */
  private pendingRestore: {
    readonly taskId: string;
    readonly file: string | null;
    readonly directory: string;
  } | null = null;

  /**
   * The task and checkout whose content the detail panel is displaying.
   *
   * Captured when {@link openTask} / {@link loadTaskDetail} begins, and cleared
   * by {@link closeTask}. Records both sibling and open-root checkouts
   * (`worktree: undefined` means the open root `workspaceRoot`), so detail
   * actions stay bound to the checkout whose content is on screen even if a
   * background board update promotes, removes or reassigns the board row for
   * the same task id.
   */
  private readonly _openDetailTarget = signal<{
    readonly taskId: string;
    readonly target: TaskCheckoutTarget;
  } | null>(null);

  /**
   * The message a detail load last wrote into {@link _error}, or `null`. The
   * store has one error slot; this marks whether its current content belongs
   * to a detail load, so the next detail request can clear its own stale
   * message without wiping a board or write error set since.
   */
  private detailErrorMessage: string | null = null;

  /**
   * Workspace key the switch effect last observed. Seeded synchronously at
   * construction with the same key the component's initial `loadBoard()` uses,
   * so a switch that lands between construction and the effect's first flush is
   * treated as a real switch (fetch) rather than silently recorded (Issue 7).
   */
  private lastWorkspaceKey = '';

  /** Board columns keyed by status (all six keys always present). */
  public readonly columns = this._columns.asReadonly();
  /**
   * Folders the scan refused, each with the typed reason it was refused for.
   * The board is a lie without this: a folder missing from every column is
   * otherwise indistinguishable from a folder that was never created.
   */
  public readonly excludedFolders = this._excludedFolders.asReadonly();
  public readonly excludedCount = this._excludedCount.asReadonly();
  /**
   * The last PR reconcile scan for the active workspace (0a.7). `null` until
   * {@link loadPrScanStatus} answers; an answer with `lastScanAt: null` means
   * the host has not scanned since it started.
   */
  public readonly prScanStatus = this._prScanStatus.asReadonly();
  public readonly prScanError = this._prScanError.asReadonly();
  /**
   * True while a {@link loadPrScanStatus} answer is outstanding, so the drawer
   * shows a neutral loading line instead of reading `null` as "never scanned".
   */
  public readonly prScanPending = this._prScanPending.asReadonly();
  public readonly specsDirExists = this._specsDirExists.asReadonly();
  public readonly loading = this._loading.asReadonly();
  /**
   * True once at least one board load has resolved for the *current* visible
   * board. The template gates its neutral loading spinner on `loading && !loaded`
   * so a cache-miss switch shows a spinner (not a transient empty board) until
   * the authoritative fetch lands (Issue 8).
   */
  public readonly loaded = this._loaded.asReadonly();
  public readonly busy = this._busy.asReadonly();
  public readonly error = this._error.asReadonly();
  /**
   * True while the host is refusing the board because no folder is open — the
   * board's THIRD empty case, distinct from "no tasks yet" ({@link isEmpty})
   * and from "the filter hides them all" ({@link filteredEmpty}). See
   * {@link _noWorkspace}; the two are mutually exclusive by construction.
   */
  public readonly noWorkspace = this._noWorkspace.asReadonly();

  /**
   * THE ONE ANSWER to "may this surface write into `.ptah/specs` right now".
   *
   * ## Why this is a named signal rather than `!noWorkspace()` written inline
   *
   * Every control that can reach a `tasks:*` write has to be off while the host
   * is refusing the namespace, and there is more than one such control: the
   * four header buttons AND the command palette catalogue — which is a pure
   * function over a snapshot and so cannot read a signal itself. The first cut
   * of this fix gated only the header, and the palette's "Create a task" and
   * "Reindex the workspace tasks" walked straight through, reopening the exact
   * red-banner-over-calm-panel outcome this state exists to remove.
   *
   * Two independent gates that must be kept in sync is how that happened, so
   * now there is one. The header reads this; the palette receives it as
   * `TaskPaletteContext.canWriteSpecs`, where `ACTION_WRITES_SPECS` applies it
   * to every write-capable action kind at once. A future third entry point
   * either reads this signal or is not gated at all — there is no third
   * half-correct copy of the rule for it to inherit.
   *
   * It is `!noWorkspace()` today and nothing more. The value is the name and
   * the single read site, so the next precondition (a read-only workspace, an
   * indexing pass holding the specs dir) lands in one place.
   */
  public readonly canWriteSpecs = computed(() => !this._noWorkspace());
  public readonly actionMessage = this._actionMessage.asReadonly();
  /** Committed, pending-merge restore receipts for this session. */
  public readonly restoreReceipts = this._restoreReceipts.asReadonly();
  public readonly selectedTaskId = this._selectedTaskId.asReadonly();
  /**
   * True while the open task detail is displaying a sibling-worktree checkout.
   * Derived from {@link _openDetailTarget} so background board updates never
   * flip Start availability while the detail panel is open.
   */
  public readonly selectedTaskIsSibling = computed(
    () => this._openDetailTarget()?.target.worktree !== undefined,
  );
  /**
   * The ONE task copy and captured checkout target the open detail panel is
   * bound to, or `null` when no detail is open (or when the open detail has
   * not resolved and no same-checkout board row matches it).
   *
   * Pairing the task copy and its {@link TaskCheckoutTarget} in one signal
   * keeps selection-scoped palette commands from ever combining a promoted
   * board winner's labels/status with the open detail's checkout target.
   */
  public readonly selectedTaskSnapshot = computed<TaskSelectedSnapshot | null>(
    () => {
      const id = this._selectedTaskId();
      const open = this._openDetailTarget();
      if (id === null || open === null || open.taskId !== id) {
        return null;
      }
      const detail = this._taskDetail();
      if (detail != null && detail.id === id) {
        return { task: detail, target: open.target };
      }
      // Detail fetch still in flight: fall back to the board row ONLY when it
      // belongs to the exact same workspace and checkout as the open detail
      // (never a promoted open-root row for an open sibling detail, nor a
      // stale row after a failed detail load).
      if (!this._detailLoading()) {
        return null;
      }
      if (!sameOptionalRoot(this.activeRoot(), open.target.workspaceRoot)) {
        return null;
      }
      const row = this.allTasks().find((task) => task.id === id);
      if (
        row === undefined ||
        !sameOptionalRoot(row.worktree?.path, open.target.worktree?.path)
      ) {
        return null;
      }
      return { task: row, target: open.target };
    },
  );
  public readonly taskDetail = this._taskDetail.asReadonly();
  public readonly detailLoading = this._detailLoading.asReadonly();
  /**
   * The workflow document open in the reader, or `null` when nothing is open
   * or the open file is not one of the `DOC_FILES` (see {@link openFile}).
   */
  public readonly openDocument = computed<DocFile | null>(() => {
    const file = this.folder.openFile();
    return file !== null && isDocFile(file) ? file : null;
  });
  /** The reader's markdown when it is `ready`, otherwise `null`. */
  public readonly documentContent = computed<string | null>(() => {
    const state = this.folder.document();
    return state.status === 'ready' ? state.content : null;
  });
  public readonly documentLoading = computed(
    () => this.folder.document().status === 'loading',
  );
  /** Any direct-child file open in the reader (workflow or extra markdown). */
  public readonly openFile: Signal<string | null> = this.folder.openFile;
  /** The reader's typed state; see {@link TaskDocumentState}. */
  public readonly documentState: Signal<TaskDocumentState> =
    this.folder.document;
  /** The browsed folder directory with its typed status and rows. */
  public readonly folderListing: Signal<TaskFolderListing> =
    this.folder.listing;
  /** Rows of the browsed directory: actual entries plus missing workflow docs. */
  public readonly folderEntries: Signal<readonly TaskFolderEntry[]> =
    this.folder.entries;
  /** Browsed directory relative to the task folder (`''` = the folder). */
  public readonly folderDirectory: Signal<string> = this.folder.directory;
  public readonly folderBreadcrumbs: Signal<readonly TaskFolderBreadcrumb[]> =
    this.folder.breadcrumbs;
  public readonly sweep = this._sweep.asReadonly();
  public readonly sweeping = this._sweeping.asReadonly();
  public readonly hygiene = this._hygiene.asReadonly();

  /** The active filter spec — read-only; mutate through {@link setFilter}. */
  public readonly filter = this._filter.asReadonly();
  /** The active sort spec — read-only; mutate through {@link setSort}. */
  public readonly sort = this._sort.asReadonly();

  /** The multi-select set (FR-C4.1) — see {@link _selection}. */
  public readonly selection = this._selection.asReadonly();
  /** Ids whose bulk write is in flight (FR-C4.11) — see {@link _pending}. */
  public readonly pending = this._pending.asReadonly();
  /** The in-flight bulk run, or `null`. */
  public readonly bulk = this._bulk.asReadonly();
  /** The last finished run's outcome, until dismissed or replaced. */
  public readonly bulkSummary = this._bulkSummary.asReadonly();
  /** A bulk move awaiting confirmation, or `null` (FR-C4.12 / FR-C6.7). */
  public readonly bulkRequest = this._bulkRequest.asReadonly();

  /** How many tasks are selected — the number the bulk bar states. */
  public readonly selectionCount = computed(() => this._selection().size);

  /**
   * How the last run left each still-selected task, keyed by id.
   *
   * ## Why the board needs this at all
   *
   * After a cancelled run, "failed" and "never attempted" both leave a card
   * CHECKED — so without this the two are indistinguishable on the board, and
   * the user is looking at eighty cards in one visual state that mean two
   * different things. The store already refuses to conflate them in
   * {@link BulkSummary}; this is the same refusal carried as far as the pixels,
   * because a distinction the interface does not draw is one the user cannot
   * act on.
   *
   * Derived from the summary rather than stored separately, so it cannot drift
   * from it, and it empties the moment the summary is dismissed or replaced.
   */
  public readonly lastRunOutcomes = computed<
    ReadonlyMap<string, TaskBulkOutcome>
  >(() => {
    const summary = this._bulkSummary();
    if (summary === null) return EMPTY_OUTCOMES;
    const outcomes = new Map<string, TaskBulkOutcome>();
    for (const failure of summary.failures) {
      outcomes.set(failure.taskId, 'failed');
    }
    for (const skipped of summary.untouched) {
      outcomes.set(skipped.taskId, 'untouched');
    }
    return outcomes;
  });

  /**
   * Every board-visible task, flattened in canonical column order.
   *
   * The flattening order is `TASK_STATUSES`, which is fixed, so the graph built
   * from it is deterministic. (`buildTaskGraph` re-sorts by id internally, so
   * this order is a convenience for other consumers rather than a correctness
   * dependency.)
   */
  public readonly allTasks = computed<readonly TaskSpecSummary[]>(() => {
    const columns = this._columns();
    return TASK_STATUSES.flatMap((status) => columns[status]);
  });

  /**
   * Ids of the board's sibling rows: tasks that live only in another worktree
   * of the repository (0f.1). Bulk runs skip them, because a bulk write goes to
   * the open root and 0f.6 keeps sibling rows out of open-root batches.
   */
  public readonly siblingTaskIds = computed<ReadonlySet<string>>(() => {
    const ids = new Set<string>();
    for (const task of this.allTasks()) {
      if (task.worktree !== undefined) ids.add(task.id);
    }
    return ids;
  });

  /**
   * The derived task graph — parentage, child rollups, inverse relations, the
   * label union — over the ALREADY-LOADED board payload.
   *
   * ## One computed, invalidated only by the payload (NFR-10)
   *
   * Its only reactive dependency is `_columns`, which is written exactly once
   * per resolved `tasks:board` response. Nothing a user types, selects, filters
   * or hovers touches it, so the graph is built once per board load and every
   * reader after that gets the memoized value.
   *
   * ## It is derived here rather than fetched
   *
   * `TasksGetResult` is unchanged and gains no relation fields. The detail
   * panel's inverse relations (Blocks, Duplicated by, the derived half of
   * Related) and the card's child rollup all read THIS, not the RPC — the
   * inverses are a property of the whole board, and a per-task fetch cannot see
   * them without the backend re-deriving and re-sending them on every open.
   *
   * ## It cannot produce a write
   *
   * `buildTaskGraph` is a pure function in `libs/shared` with no filesystem
   * access of any kind (FR-B3.2). A parent's carrier is never touched when a
   * child appears — children are read out of each CHILD's frontmatter.
   */
  public readonly graph = computed<TaskGraph>(() =>
    buildTaskGraph(this.allTasks()),
  );

  /**
   * Every distinct label in the workspace, as canonical display text in
   * first-seen order.
   *
   * A projection of the memoized {@link graph}, so label completion costs one
   * map read per keystroke rather than a rebuild (FR-B1.5, NFR-10). There is no
   * label registry file and no persisted list — the union IS the completion
   * source.
   */
  public readonly knownLabels = computed<readonly string[]>(
    () => this.graph().knownLabels,
  );

  /**
   * Every distinct executor named on the board, for the executor facet menu.
   *
   * A projection of the memoized {@link graph}, exactly like
   * {@link knownLabels}. Executors are NOT case-folded (unlike labels) — see
   * `matchesExecutors` in the shared predicate for why.
   */
  public readonly knownExecutors = computed<readonly string[]>(
    () => this.graph().knownExecutors,
  );

  // -------------------------------------------------------------------------
  // The filter path (FR-C1) — `computed()` over an ALREADY-LOADED payload
  //
  // Nothing below issues an RPC, and nothing below is a second predicate. The
  // shared `filterTasks` decides what matches; `sortTasks` decides what order;
  // this store only decides WHICH payload they run over and memoizes the
  // result. A comparison written here that a `TaskFilterSpec` field already
  // describes would be the second implementation FR-C1.5 exists to prevent.
  //
  // The dependency direction is deliberate and one-way: `filtered` reads
  // `graph`, `graph` reads NOTHING a user types. Reading a filter signal inside
  // the graph computed would rebuild the whole graph on every keystroke — the
  // 1 000-task budget in the store spec is the guard on that.
  // -------------------------------------------------------------------------

  /** The tasks matching the active filter, in payload order (unsorted). */
  public readonly filtered = computed<readonly TaskSpecSummary[]>(() =>
    filterTasks(this.allTasks(), this._filter(), this.graph()),
  );

  /**
   * Match set as ids, so {@link board} can partition the columns with a set
   * membership test instead of running the predicate once per column.
   */
  public readonly filteredIds = computed<ReadonlySet<string>>(
    () => new Set(this.filtered().map((task) => task.id)),
  );

  /**
   * How many archived tasks exist in the loaded board payload (unfiltered).
   * Always counts the full payload so the filter bar can advertise "(N)" even
   * while `showArchived` is off and archived rows are excluded from board counts.
   */
  public readonly archivedCount = computed(
    () => this.allTasks().filter((task) => task.archived === true).length,
  );

  /**
   * Memoized projection of `filter().showArchived` so typing in the search box
   * does not invalidate the board's non-text count signals.
   */
  private readonly showArchived = computed(() => this._filter().showArchived);

  /**
   * Ordered board columns (canonical `TASK_STATUSES` / B1 order), narrowed to
   * the filter and sorted by the active sort.
   *
   * Each column keeps its INDEXED total beside its filtered task list — the
   * per-column half of the `23 of 181` contract (FR-C1.2). While `showArchived`
   * is off, archived rows are excluded from the column total (design §3.3).
   */
  public readonly board = computed<TaskBoardColumn[]>(() => {
    const columns = this._columns();
    const keep = this.filteredIds();
    const sort = this._sort();
    const showArchived = this.showArchived();
    return TASK_STATUSES.map((status) => ({
      status,
      tasks: sortTasks(
        columns[status].filter((task) => keep.has(task.id)),
        sort,
      ),
      total: showArchived
        ? columns[status].length
        : columns[status].filter((task) => !task.archived).length,
    }));
  });

  /**
   * Every VISIBLE task id in the order the user reads them: column by column in
   * `TASK_STATUSES` order, each column filtered and sorted exactly as rendered.
   *
   * This is what a Shift-range resolves against (plan §6.3), and reading it off
   * {@link board} rather than off `_columns` is the whole point. A range
   * computed over the raw payload would select tasks the filter is hiding and
   * tasks the sort has moved elsewhere — so "everything between these two
   * cards" would mean something the user cannot see and did not ask for. Here,
   * a range means what the screen shows.
   */
  public readonly visibleOrder = computed<readonly string[]>(() =>
    this.board().flatMap((column) => column.tasks.map((task) => task.id)),
  );

  /**
   * How many SELECTED tasks the active filter is currently hiding.
   *
   * The selection deliberately survives a filter change (it is the user's, not
   * the filter's), which means the two can disagree — twelve selected while
   * three are on screen. Silently pruning the selection to the filter would
   * discard work with no undo; saying nothing would let a bulk write nine
   * carriers the user cannot see. So the bar states the number instead.
   */
  public readonly hiddenSelectionCount = computed(() => {
    const visible = this.filteredIds();
    let hidden = 0;
    for (const id of this._selection()) {
      if (!visible.has(id)) hidden += 1;
    }
    return hidden;
  });

  /** How many tasks the active filter matches — the `23` of `23 of 181`. */
  public readonly matchedCount = computed(() => this.filtered().length);

  /**
   * How many tasks are indexed — the `181` of `23 of 181`.
   *
   * Deliberately NOT the same number as {@link matchedCount} when a filter is
   * on, and deliberately the same signal the header counters
   * ({@link totalCount}, {@link statusCounts}, {@link doneCount},
   * {@link activeCount}) read: those report INDEXED totals while the columns
   * report FILTERED counts. That asymmetry is the contract, not an oversight —
   * "23 of 181" is unsayable if both halves move together.
   */
  public readonly totalIndexed = computed(() =>
    this.showArchived()
      ? this.allTasks().length
      : this.allTasks().filter((task) => !task.archived).length,
  );

  /** True when the active spec would exclude anything at all (FR-C1.6). */
  public readonly filterActive = computed(() =>
    isTaskFilterActive(this._filter()),
  );

  /**
   * Per-estimate counts over the indexed set, plus the unestimated tally.
   *
   * Counted here rather than in the filter bar because the bar is
   * presentational and because this is one memoized pass over a payload that
   * changes once per board load — recounting it per keystroke is exactly the
   * NFR-10 failure the filter path is built to avoid.
   */
  public readonly estimateBuckets = computed<TaskEstimateBuckets>(() => {
    const sized = TASK_ESTIMATES.reduce(
      (acc, estimate) => {
        acc[estimate] = 0;
        return acc;
      },
      {} as Record<TaskEstimate, number>,
    );
    let unestimated = 0;
    const showArchived = this.showArchived();
    for (const task of this.allTasks()) {
      if (!showArchived && task.archived) continue;
      const estimate = task.estimate;
      if (estimate === undefined) unestimated++;
      else sized[estimate]++;
    }
    return { sized, unestimated };
  });

  /**
   * "Your filter matches nothing" — as distinct from "there are no tasks".
   *
   * The two need different words and different actions: one is fixed by
   * clearing a facet, the other by creating a task, and showing the create CTA
   * to someone whose 181 tasks are hidden behind a chip is the failure this
   * flag exists to prevent (FR-C1.3).
   */
  public readonly filteredEmpty = computed(
    () =>
      this._loaded() && this.totalIndexed() > 0 && this.matchedCount() === 0,
  );

  /** Total number of included (board-visible) tasks; excludes archived while `showArchived` is off. */
  public readonly totalCount = computed(() => this.totalIndexed());

  /** Per-status task counts (all six keys always present); excludes archived while `showArchived` is off. */
  public readonly statusCounts = computed<Record<TaskStatus, number>>(() => {
    const columns = this._columns();
    const showArchived = this.showArchived();
    return TASK_STATUSES.reduce(
      (acc, status) => {
        acc[status] = showArchived
          ? columns[status].length
          : columns[status].filter((task) => !task.archived).length;
        return acc;
      },
      {} as Record<TaskStatus, number>,
    );
  });

  /** Count of completed (done) tasks — surfaced in the header summary. */
  public readonly doneCount = computed(() => this.statusCounts().done);

  /** Count of actively-worked tasks (in progress + in review). */
  public readonly activeCount = computed(
    () => this.statusCounts().in_progress + this.statusCounts().in_review,
  );

  /**
   * True when there is nothing to show: either no `.ptah/specs` directory yet,
   * or the directory exists but holds zero valid tasks. Only meaningful once a
   * board load has completed at least once.
   *
   * Explicitly FALSE while {@link noWorkspace} holds. A refused board is empty
   * for a completely different reason and answers with a completely different
   * action: this state offers "create your first task", and there is nowhere to
   * create it without a folder. Made exclusive here rather than left to the
   * template's branch order, so a second surface cannot reach the create CTA by
   * asking the questions in the other order.
   */
  public readonly isEmpty = computed(
    () =>
      !this._noWorkspace() &&
      this._loaded() &&
      (!this._specsDirExists() || this.totalCount() === 0),
  );

  /**
   * The host reported excluded folders but named none of them. Surfaced so the
   * drawer can say so out loud instead of rendering an empty list that reads as
   * "nothing was excluded" — the silent-drop failure this drawer exists to end.
   */
  public readonly excludedNamesUnavailable = computed(
    () => this._excludedCount() > 0 && this._excludedFolders().length === 0,
  );

  /** The detail page covers either the populated board or filtered-empty state. */
  public readonly detailPageVisible = computed(
    () =>
      this._selectedTaskId() !== null &&
      !(this._loading() && !this._loaded()) &&
      !this._noWorkspace() &&
      !this.isEmpty(),
  );

  public constructor() {
    this.setupVisibilityReconcile();
    this.setupWorkspaceSwitch();
    // Not a `MESSAGE_HANDLERS` entry: that would make this store (and the
    // folder store behind it) eager and part of the initial bundle. The feed
    // IS eager, and the store only acts on a push while a surface is mounted
    // or a bulk run is in flight — both of which construct the store first.
    const stopListening = this.changedFeed.listenRaw((payload) =>
      this.handleMessage({ type: TASKS_CHANGED_MESSAGE_TYPE, payload }),
    );
    this.destroyRef.onDestroy(stopListening);
    const stopProgress = this.changedFeed.listenHygieneProgress((payload) =>
      this.onHygieneProgress(payload),
    );
    this.destroyRef.onDestroy(stopProgress);
  }

  /**
   * The Tasks surface is on screen. Called by `TasksViewComponent`'s
   * constructor, paired with {@link detachSurface} on its `DestroyRef`.
   *
   * This is a LIFECYCLE signal, not a data one: it never loads anything (the
   * component's own `loadBoard()` does that) and never renders anything. All it
   * does is tell the background refresh paths — the `tasks:changed` push and
   * the visibility reconcile — whether a board exists for them to refresh. See
   * {@link surfaceCount}.
   */
  public attachSurface(): void {
    this.surfaceCount++;
    if (this.surfaceCount === 1 && this._loaded()) this.restartBoardTimer();
  }

  /** Start the next TTL window after the host has answered the board scan. */
  private restartBoardTimer(): void {
    if (!this.surfaceOpen || this.destroyRef.destroyed || typeof window === 'undefined') {
      return;
    }
    this.stopBoardReconcileTimer();
    this.boardReconcileDueAt = Date.now() + TasksStore.BOARD_RECONCILE_INTERVAL_MS;
    this.boardReconcileTimer = this.zone.runOutsideAngular(() =>
      window.setInterval(
        () => this.zone.run(() => this.reconcileVisibleBoard(true)),
        TasksStore.BOARD_RECONCILE_INTERVAL_MS,
      ),
    );
  }

  /** The Tasks surface was destroyed. See {@link attachSurface}. */
  public detachSurface(): void {
    this.surfaceCount = Math.max(0, this.surfaceCount - 1);
    if (!this.surfaceOpen) this.stopBoardReconcileTimer();
  }

  private stopBoardReconcileTimer(): void {
    if (this.boardReconcileTimer === undefined) return;
    window.clearInterval(this.boardReconcileTimer);
    this.boardReconcileTimer = undefined;
  }

  /** Whether any Tasks surface is currently mounted. */
  private get surfaceOpen(): boolean {
    return this.surfaceCount > 0;
  }

  /**
   * `tasks:changed` — refresh whatever the push says moved.
   *
   * ## The second of the two fronts holding the bulk path to ≤ 1 reload (R5)
   *
   * A bulk run issues several `tasks:bulkUpdateStatus` (or
   * `tasks:bulkUpdateLabel`) calls, and EACH ONE ends
   * with the backend rebuilding the index and broadcasting `tasks:changed`
   * (`TasksRpcHandlers.rebuildAfterBulk`). Those pushes land here while the run
   * is still going. Left alone, every one of them re-enters `loadBoard` — so a
   * 120-task run would issue six board fetches on top of the one the run itself
   * owes, and the first front (the loop never calling `loadBoard`) would be
   * bypassed entirely without a single line of the loop being wrong.
   *
   * During a run, record the workspace each push targets. The final reload
   * covers the bulk workspace's pushes, and {@link reconcileAfterBulk} reloads
   * each other affected workspace once and refreshes affected open detail.
   *
   * ## The third front: no surface, no fetch
   *
   * The push arrives whether or not the Tasks board is on screen, and the
   * backend emits one per watcher debounce window over `.ptah/specs/**` — so an
   * agent writing a spec folder pushes repeatedly, and before the
   * {@link surfaceOpen} guard every one of those bought a full board scan for a
   * surface that was not mounted. The mounted surface is the only thing that
   * can render the result, and it re-fetches on mount, so a push that arrives
   * with nothing mounted has nothing to update.
   */
  public handleMessage(message: { type: string; payload?: unknown }): void {
    if (message.type !== TASKS_CHANGED_MESSAGE_TYPE) return;

    const payload = message.payload as TasksChangedNotification | undefined;
    const changedRoot = payload?.workspaceRoot;
    if (this._bulk() !== null) {
      // Rootless pushes belong to the workspace active when they arrive.
      const root = changedRoot || this.activeRoot();
      const key = root ? normalizeRootKey(root) : '';
      this.missedPushRoots.set(key, root);
      return;
    }

    if (!this.surfaceOpen) return;

    // A short list of named folders is answered by `tasks:rows`; anything
    // else by one full board fetch (0a.1, 0a.2).
    const names = deltaFolderNames(payload);

    // No root in the push → refresh the active workspace only (best effort).
    if (changedRoot === undefined || changedRoot === '') {
      void this.refreshActiveFromPush(names);
      return;
    }

    const changedKey = normalizeRootKey(changedRoot);
    if (changedKey === this.activeKey()) {
      void this.refreshActiveFromPush(names);
    } else if (this.boardCache.has(changedKey)) {
      // A background (visited-but-not-visible) workspace changed on disk —
      // silently refresh just its cached slice so a later switch-back is fresh.
      void this.refreshChanged(changedKey, changedRoot, names);
    }
  }

  /**
   * Refresh what a push says changed: the named rows through
   * {@link refreshRows}, or the whole board through {@link refreshBoard}.
   *
   * The delta needs a cached slice to merge into, and it must not race a full
   * fetch that is already on the wire — that fetch may have been issued before
   * the change and would land after the delta, so the push joins it instead,
   * exactly as the full-refresh path always has.
   */
  private refreshChanged(
    key: string,
    root: string | undefined,
    names: readonly string[] | null,
  ): Promise<void> {
    if (
      names === null ||
      this.boardInFlight.has(key) ||
      !this.boardCache.has(key)
    ) {
      return this.refreshBoard(key, root);
    }
    return this.refreshRows(key, root, names);
  }

  /**
   * One `tasks:rows` round trip for the named folders, merged into the cached
   * slice (and the visible board when the workspace is active): returned rows
   * are upserted into their status column, `missing` folders are removed
   * (0a.3). The excluded-folders list is not touched; a full fetch refreshes it.
   *
   * Falls back to one full board fetch when the call fails or the slice has
   * gone, but only while this call is still current and owns a folder. The answer is dropped when a full board fetch was issued after this
   * call started (it is at least as fresh), and per folder when a newer delta
   * call named the same folder.
   */
  private async refreshRows(
    key: string,
    root: string | undefined,
    names: readonly string[],
  ): Promise<void> {
    const boardSeq = this.boardReqSeq.get(key) ?? 0;
    const stamp = ++this.rowsReqSeq;
    let owners = this.rowsOwner.get(key);
    if (owners === undefined) {
      owners = new Map();
      this.rowsOwner.set(key, owners);
    }
    for (const name of names) owners.set(name, stamp);

    let data: TasksRowsResult | null = null;
    try {
      const result = await this.rpc.call('tasks:rows', {
        ...(root !== undefined ? { workspaceRoot: root } : {}),
        folderNames: [...names],
      });
      if (result.isSuccess() && result.data) data = result.data;
    } catch {
      // Transport failure: the full fetch below is the recovery and reports
      // its own error if the host is really gone.
      data = null;
    }

    const owned = new Set<string>();
    for (const name of names) {
      if (owners.get(name) === stamp) {
        owned.add(name);
        owners.delete(name);
      }
    }
    if (owners.size === 0) this.rowsOwner.delete(key);

    // Staleness and ownership first: a newer full fetch or a newer delta for
    // every folder already covers this call, so even a failure here needs no
    // full board fetch of its own.
    if ((this.boardReqSeq.get(key) ?? 0) !== boardSeq) return;
    if (owned.size === 0) return;
    if (data === null) return this.refreshBoard(key, root);
    const slice = this.boardCache.get(key);
    if (slice === undefined) return this.refreshBoard(key, root);

    const rows = Array.isArray(data.rows) ? data.rows : [];
    const next: BoardSlice = {
      ...slice,
      columns: mergeRows(slice.columns, rows, owned),
    };
    this.cacheBoard(key, next);
    if (key === this.activeKey()) this.applySlice(next);
  }

  /**
   * Ask the host for the last PR reconcile scan's skip counts (0a.7). Called
   * when the excluded-folders drawer opens. A failure is kept on
   * {@link prScanError} so the drawer does not claim "never scanned" when it
   * simply could not ask. {@link prScanPending} is true until the newest call
   * answers; a workspace switch while the status is watched asks again for the
   * new workspace (see {@link releasePrScanStatus}).
   */
  public async loadPrScanStatus(): Promise<void> {
    const seq = ++this.prScanSeq;
    this.prScanWatched = true;
    this._prScanPending.set(true);
    const key = this.activeKey();
    const root = this.activeRoot();
    const isCurrent = (): boolean =>
      seq === this.prScanSeq && key === this.activeKey();
    try {
      const result = await this.rpc.call(
        'tasks:prScanStatus',
        root !== undefined ? { workspaceRoot: root } : {},
      );
      if (!isCurrent()) return;
      this._prScanPending.set(false);
      if (result.isSuccess() && result.data) {
        this._prScanStatus.set(result.data);
        this._prScanError.set(null);
      } else {
        this._prScanStatus.set(null);
        this._prScanError.set(result.error ?? 'request failed');
      }
    } catch (error: unknown) {
      // degradation-audit: reported - the failure is shown in the drawer through prScanError; a stale answer is dropped.
      if (!isCurrent()) return;
      this._prScanPending.set(false);
      this._prScanStatus.set(null);
      this._prScanError.set(
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  /**
   * The scan status is no longer shown (the drawer closed): stop re-asking on
   * workspace switches and drop any answer still in flight.
   */
  public releasePrScanStatus(): void {
    this.prScanWatched = false;
    this.prScanSeq++;
    this._prScanPending.set(false);
  }

  /**
   * Load (or reload) the full board for the active workspace in one
   * `tasks:board` round trip. Shows the loading flag while the request is in
   * flight (explicit reload path — the switch/push paths refresh silently).
   *
   * ALWAYS issues its own fetch — it never joins an in-flight one. Every
   * post-write reload lands here, and a write must never be answered by a
   * response that was already on the wire when it happened. See
   * {@link boardInFlight} for the full argument, and {@link refreshBoard} for
   * the coalescing half.
   */
  public async loadBoard(): Promise<void> {
    this._loading.set(true);
    this._error.set(null);
    // The board now owns the banner; a later detail load must not clear it.
    this.detailErrorMessage = null;
    await this.trackFetch(this.activeKey(), this.activeRoot());
  }

  /**
   * A silent, COALESCING board refresh: joins the fetch already in flight for
   * this workspace when there is one, and issues a new one otherwise.
   *
   * The refresh triggers are all "something may have moved on disk, ask again"
   * — a `tasks:changed` push, a window regaining focus, a workspace switch's
   * revalidate. None of them carries a local change that has to be reflected,
   * so any fetch already in flight answers all of them, and issuing a second is
   * pure duplicated work on both sides of the wire.
   */
  private refreshBoard(key: string, root: string | undefined): Promise<void> {
    return this.boardInFlight.get(key) ?? this.trackFetch(key, root);
  }

  /**
   * Issue a board fetch and publish it as this workspace's in-flight request so
   * concurrent {@link refreshBoard} callers join it instead of duplicating it.
   *
   * The entry is removed only if it is still this fetch's — a newer fetch that
   * replaced it owns the slot and must survive this one settling.
   */
  private trackFetch(
    key: string,
    root: string | undefined,
    background = false,
  ): Promise<void> {
    const startedAt = Date.now();
    const wasLoading = this._loading();
    const run = this.fetchBoard(key, root, background).finally(() => {
      if (this.boardInFlight.get(key) !== run) return;
      this.boardInFlight.delete(key);
      if (key !== this.activeKey()) return;

      if (this.boardReconcileTimer === undefined || startedAt >= this.boardReconcileDueAt) {
        this.restartBoardTimer();
      } else if (Date.now() >= this.boardReconcileDueAt) {
        // The host could have answered from cache before expiry. After releasing
        // the in-flight slot, let one eligible request observe the expired cache.
        this.reconcileVisibleBoard(true);
      } else if (wasLoading) {
        this.restartBoardTimer();
      }
    });
    this.boardInFlight.set(key, run);
    return run;
  }

  /**
   * Fetch and select a single task's detail (frontmatter + markdown body).
   *
   * Stamped with a monotonic {@link detailReqSeq}: after the await resolves the
   * result is applied ONLY if this call is still the newest detail request — a
   * slower response for an earlier-clicked task (double-click) or one that lands
   * after a workspace switch cleared the selection can never clobber a fresher
   * detail (Issue 2).
   */
  public async openTask(taskId: string): Promise<void> {
    const target = this.captureBoardTarget(taskId);
    await this.openTaskWithTarget(taskId, target);
  }

  /**
   * Open or refresh a task detail against an already-captured checkout target.
   * Used by {@link openTask} and by {@link refreshActiveFromPush} so a push
   * refresh keeps the open panel on the checkout it is already displaying.
   */
  private async openTaskWithTarget(
    taskId: string,
    target: TaskCheckoutTarget,
  ): Promise<void> {
    const seq = this.detailReqSeq + 1;
    try {
      await this.loadTaskDetail(taskId, target);
    } catch (error: unknown) {
      // A transport failure is an outcome like any other: surface it on the
      // store-level error instead of rejecting into a template handler. A
      // request superseded by a newer open (or a close) stays silent.
      if (seq === this.detailReqSeq) {
        const detail = error instanceof Error ? error.message : String(error);
        this.setDetailError(`Failed to load task detail (${detail})`);
      }
    }
  }

  /** Set {@link _error} and mark it as owned by a detail load. */
  private setDetailError(message: string): void {
    this.detailErrorMessage = message;
    this._error.set(message);
  }

  /**
   * Clear {@link _error} only when it still holds the message a detail load
   * set; a board or write error raised since is left alone.
   */
  private clearDetailError(): void {
    if (
      this.detailErrorMessage !== null &&
      this._error() === this.detailErrorMessage
    ) {
      this._error.set(null);
    }
    this.detailErrorMessage = null;
  }

  /**
   * The body of {@link openTask} without its transport catch: a rejected
   * `tasks:get` propagates. Post-write refreshes call this directly so their
   * own catch can say the write itself succeeded.
   */
  private async loadTaskDetail(
    taskId: string,
    target: TaskCheckoutTarget,
  ): Promise<void> {
    const seq = ++this.detailReqSeq;
    // This request now owns the detail error: a previous detail failure (for
    // this task or another) must not stay on screen once a newer load starts.
    this.clearDetailError();
    // Bind the open detail panel to the checkout we are reading from (0f.3 /
    // Finding 3): `tasks:get`, folder reads, artifact opens and detail-panel
    // writes all stay on this checkout until closed or replaced by a new open.
    this._openDetailTarget.set({ taskId, target });
    const rootParam = this.rootParamFor(target);
    // Opening a different task must not leave the previous one's plan expanded
    // underneath the new task's heading. Cleared unconditionally: re-opening
    // the SAME task is a re-read, and it is cheaper to reopen a document than
    // to reason about when the old content is still the right content.
    this.folder.selectTask(taskId, rootParam.workspaceRoot);
    this._selectedTaskId.set(taskId);
    // Drop the previous task's detail before awaiting, so no outcome of this
    // request (including a rejected RPC) can leave task A's detail rendered
    // under task B's selection.
    this._taskDetail.set(null);
    this._detailLoading.set(true);
    try {
      const result = await this.rpc.call('tasks:get', {
        taskId,
        ...rootParam,
      });
      if (seq !== this.detailReqSeq) return;
      if (result.isSuccess() && result.data) {
        this._taskDetail.set(result.data.task);
        this.folder.setDetail(result.data.task);
      } else {
        this.setDetailError(result.error ?? 'Failed to load task detail');
      }
    } finally {
      if (seq === this.detailReqSeq) this._detailLoading.set(false);
    }
  }

  /** Clear the selected task / detail panel. */
  public closeTask(): void {
    // Invalidate any in-flight `openTask` so a late `tasks:get` response cannot
    // repopulate the detail after the panel was closed (e.g. on a workspace
    // switch, which funnels through here).
    this.detailReqSeq++;
    this.pendingRestore = null;
    this._openDetailTarget.set(null);
    this._selectedTaskId.set(null);
    this._taskDetail.set(null);
    this._detailLoading.set(false);
    this.folder.reset();
  }

  /**
   * Read ONE workflow document of the open task, for in-place rendering.
   *
   * Sequenced exactly like {@link openTask}, and for the same reason: the user
   * can click three documents faster than the first read returns, and the last
   * one clicked is the one that must win. The response's own `file` is checked
   * against the request as a second guard, so a reply cannot be rendered under
   * a heading naming a different document.
   *
   * `content: null` on success means the folder does not hold that file. It is
   * NOT an error and does not set one — most tasks carry a handful of the
   * fifteen recognised documents.
   */
  public async readDocument(file: DocFile | null): Promise<void> {
    await this.readFolderFile(file);
  }

  /**
   * Read any direct-child file of the open task into the reader: a workflow
   * document through `tasks:getArtifact`, other eligible markdown through
   * `tasks:readFolderMarkdown`. `null` closes the reader.
   *
   * Every outcome lands in {@link documentState}, including `rejected` and
   * transport failures; nothing is thrown. A transport failure is also put on
   * the store-level {@link error}, as `readDocument` always did.
   */
  public async readFolderFile(file: string | null): Promise<void> {
    // The user's own choice: a push refresh must not restore over it.
    this.pendingRestore = null;
    if (this._selectedTaskId() === null) {
      this.folder.closeDocument();
      return;
    }
    const state = await this.folder.readFile(file);
    if (state?.status === 'error') this._error.set(state.message);
  }

  /**
   * Browse the open task's folder: `''` is the folder itself, otherwise a
   * `/`-separated relative directory such as `prototype/assets`. Listing uses
   * `tasks:listFolderEntries`; its typed result lands in {@link folderListing}.
   */
  public async openFolderDirectory(directory: string): Promise<void> {
    // The user's own choice: a push refresh must not restore over it.
    this.pendingRestore = null;
    await this.folder.openDirectory(directory);
  }

  /**
   * Preview the retention sweep. Writes NOTHING.
   *
   * Split from {@link applySweep} at the CALL SITE only — both reach the same
   * method with the same policy, and the backend runs the same scan. The user
   * therefore confirms the exact list the delete will act on.
   */
  public async previewSweep(olderThanDays: number): Promise<void> {
    await this.runSweep(olderThanDays, false);
  }

  /**
   * Run the sweep for real. DESTRUCTIVE.
   *
   * Only ever reached from the confirmation. The board is re-fetched afterwards
   * because folders have left the index; `previewOnly: false` on the stored
   * result is what turns the panel from "about to" into "did".
   */
  public async applySweep(olderThanDays: number): Promise<void> {
    await this.runSweep(olderThanDays, true);
    await this.loadBoard();
  }

  private async runSweep(olderThanDays: number, apply: boolean): Promise<void> {
    if (this._sweeping()) return;
    this._sweeping.set(true);
    this._error.set(null);
    try {
      const result = await this.rpc.call(
        'tasks:sweepFinished',
        { olderThanDays, apply, ...this.workspaceParam() },
        { timeout: SWEEP_TIMEOUT_MS },
      );
      if (result.isSuccess() && result.data) {
        this._sweep.set(result.data);
      } else {
        this._sweep.set(null);
        this._error.set(result.error ?? 'Failed to sweep finished tasks.');
      }
    } catch (error: unknown) {
      // A broken transport still throws. Left unhandled it escapes a template
      // event handler as an unhandled rejection and the user sees a control
      // that did nothing and said nothing — on the one control that deletes.
      this._sweep.set(null);
      this._error.set(
        error instanceof Error
          ? error.message
          : 'Failed to sweep finished tasks.',
      );
    } finally {
      this._sweeping.set(false);
    }
  }

  /**
   * Open the doctor batch dialog and scan. Writes NOTHING: the plan is a
   * preview, and edits land only on a new hygiene branch at apply.
   */
  public async planHygiene(): Promise<void> {
    // A rescan mid-apply would drop the apply result and its Undo handle.
    if (this._hygiene()?.phase === 'applying') return;
    this.hygieneProgressBatchId = null;
    const session = ++this.hygieneSession;
    this._hygiene.set({ ...HYGIENE_IDLE, phase: 'scanning' });
    let next: TaskHygieneState;
    try {
      const result = await this.rpc.call(
        'tasks:hygienePlan',
        { ...this.workspaceParam() },
        { timeout: HYGIENE_TIMEOUT_MS },
      );
      const data = result.isSuccess() ? result.data : undefined;
      if (data?.ok) {
        next = { ...HYGIENE_IDLE, phase: 'ready', plan: data.plan };
      } else {
        next = {
          ...HYGIENE_IDLE,
          phase: 'error',
          error: data
            ? data.error
            : hygieneTransportError(
                'SCAN_FAILED',
                result.error,
                'Scan failed.',
              ),
        };
      }
    } catch (error: unknown) {
      next = {
        ...HYGIENE_IDLE,
        phase: 'error',
        error: hygieneTransportError('SCAN_FAILED', error, 'Scan failed.'),
      };
    }
    if (session === this.hygieneSession) this._hygiene.set(next);
  }

  /**
   * Apply the selected plan rows. The host commits them on a new branch in
   * its own worktree; the open checkout and the board stay unchanged until
   * that branch merges, so nothing here reloads the board.
   */
  public async applyHygiene(rowIds: readonly string[]): Promise<void> {
    const state = this._hygiene();
    const plan = state?.plan;
    if (!state || !plan || state.phase !== 'ready' || rowIds.length === 0) {
      return;
    }
    const session = this.hygieneSession;
    this.hygieneProgressBatchId = null;
    this._hygiene.set({
      ...state,
      phase: 'applying',
      progress: { done: 0, total: expectedHygieneTotal(plan, rowIds) },
    });
    // No reply (timeout, transport drop) is not a rollback: the host may
    // still commit, so the error names the branch to check.
    const unconfirmed = (error: unknown): TaskHygieneApplyUnconfirmed => ({
      code: 'APPLY_UNCONFIRMED',
      message: hygieneTransportError('COMMIT_FAILED', error, 'No reply.')
        .message,
      targetBranch: plan.targetBranch,
    });
    let update: Partial<TaskHygieneState>;
    try {
      const result = await this.rpc.call(
        'tasks:hygieneApply',
        { planId: plan.planId, rowIds: [...rowIds], ...this.workspaceParam() },
        { timeout: HYGIENE_TIMEOUT_MS },
      );
      const data = result.isSuccess() ? result.data : undefined;
      update = data?.ok
        ? { phase: 'applied', result: data.result }
        : {
            phase: 'error',
            error: data ? data.error : unconfirmed(result.error),
          };
    } catch (error: unknown) {
      update = { phase: 'error', error: unconfirmed(error) };
    }
    this.patchHygiene(session, { ...update, progress: null });
  }

  /** Discard an applied, unpublished batch (its commit, branch and worktree). */
  public async undoHygiene(batchId: string): Promise<void> {
    const state = this._hygiene();
    if (!state || state.phase !== 'applied' || state.undoing) return;
    const session = this.hygieneSession;
    this._hygiene.set({ ...state, undoing: true, undoError: null });
    let update: Partial<TaskHygieneState>;
    try {
      const result = await this.rpc.call('tasks:hygieneUndo', {
        batchId,
        ...this.workspaceParam(),
      });
      const data = result.isSuccess() ? result.data : undefined;
      update = data?.ok
        ? { undoneCommitSha: data.commitSha, diff: null, diffError: null }
        : {
            undoError: data
              ? data.error
              : hygieneTransportError(
                  'UNDO_UNAVAILABLE',
                  result.error,
                  'Undo failed.',
                ),
          };
    } catch (error: unknown) {
      update = {
        undoError: hygieneTransportError(
          'UNDO_UNAVAILABLE',
          error,
          'Undo failed.',
        ),
      };
    }
    this.patchHygiene(session, { ...update, undoing: false });
  }

  /** Load the batch commit's patch for the inline "View changes". */
  public async hygieneDiff(batchId: string): Promise<void> {
    const state = this._hygiene();
    if (!state || state.phase !== 'applied' || state.diffLoading) return;
    const session = this.hygieneSession;
    this._hygiene.set({ ...state, diffLoading: true, diffError: null });
    let update: Partial<TaskHygieneState>;
    try {
      const result = await this.rpc.call('tasks:hygieneDiff', {
        batchId,
        ...this.workspaceParam(),
      });
      const data = result.isSuccess() ? result.data : undefined;
      update = data?.ok
        ? { diff: data }
        : {
            diffError: data
              ? data.error
              : hygieneTransportError(
                  'DIFF_FAILED',
                  result.error,
                  'Diff failed.',
                ),
          };
    } catch (error: unknown) {
      update = {
        diffError: hygieneTransportError('DIFF_FAILED', error, 'Diff failed.'),
      };
    }
    this.patchHygiene(session, { ...update, diffLoading: false });
  }

  /**
   * Look up an outstanding (committed, pending-merge) restore receipt for
   * `(workspaceRoot, taskId)`, defaulting to the active workspace root.
   */
  public restoreReceipt(
    taskId: string,
    workspaceRoot: string | undefined = this.activeRoot(),
  ): TaskRestoreReceipt | null {
    return (
      this._restoreReceipts().get(this.restoreKey(workspaceRoot, taskId)) ??
      null
    );
  }

  /**
   * Explicitly clear any cached restore receipt (and pending retry identity)
   * for `taskId` and ask the host to restore again (r3 B).
   *
   * If a hygiene restore branch for `(task, base)` still exists, the host
   * returns that existing receipt; if the user deleted it, the host creates a
   * replacement branch.
   */
  public async restoreTaskAgain(
    taskId: string,
  ): Promise<TasksHygieneRestoreResult> {
    return this.restoreTask(taskId, { force: true });
  }

  /**
   * Restore one archived/retired task (TASK_2026_2412 0e.9).
   *
   * Calls `tasks:hygieneRestore` to commit the restore on a separate hygiene
   * branch (pending merge). Deduplicates concurrent in-flight calls per
   * `(workspaceRoot, taskId)`, reuses a stable `requestId` across retries after
   * an unconfirmed transport error, and delegates post-commit deduplication to
   * the host so a stale receipt for a deleted branch never blocks a replacement
   * restore (Findings 2 & 8, r3 B & C).
   */
  public async restoreTask(
    taskId: string,
    options?: { readonly force?: boolean },
  ): Promise<TasksHygieneRestoreResult> {
    const target = this.captureActionTarget(taskId);
    const rootParam = this.rootParamFor(target);
    const key = this.restoreKey(rootParam.workspaceRoot, taskId);

    // Deduplicate concurrent calls while a restore for this task/checkout is in flight.
    const inFlight = this.pendingRestores.get(key);
    if (inFlight !== undefined) {
      return inFlight;
    }

    if (options?.force) {
      this.clearRestoreReceiptByKey(key);
      this.pendingRestoreRequestIds.delete(key);
    }

    const requestId =
      this.pendingRestoreRequestIds.get(key) ?? this.nextRestoreRequestId();
    this.pendingRestoreRequestIds.set(key, requestId);

    const run = this.executeRestore(taskId, target, rootParam, key, requestId);
    this.pendingRestores.set(key, run);
    try {
      return await run;
    } finally {
      if (this.pendingRestores.get(key) === run) {
        this.pendingRestores.delete(key);
      }
    }
  }

  private async executeRestore(
    taskId: string,
    target: TaskCheckoutTarget,
    rootParam: { workspaceRoot?: string },
    key: string,
    requestId: string,
  ): Promise<TasksHygieneRestoreResult> {
    this._busy.set(true);
    this._error.set(null);
    this._actionMessage.set(null);
    this.detailErrorMessage = null;
    try {
      const result = await this.rpc.call(
        'tasks:hygieneRestore',
        { taskId, ...rootParam, requestId },
        { timeout: HYGIENE_TIMEOUT_MS },
      );
      const data = result.isSuccess() ? result.data : undefined;
      if (data?.ok) {
        this.pendingRestoreRequestIds.delete(key);
        let refresh: TaskRestoreRefreshStatus = { state: 'skipped' };
        if (sameOptionalRoot(this.activeRoot(), target.workspaceRoot)) {
          try {
            await this.loadBoard();
            // `loadBoard` records non-throwing RPC errors into `_error` (or
            // `_noWorkspace`) instead of rejecting; inspect both so the
            // receipt always carries accurate refresh status (Finding 8).
            const boardError = this._error();
            if (boardError !== null) {
              refresh = { state: 'failed', message: boardError };
            } else if (this._noWorkspace()) {
              refresh = { state: 'failed', message: 'No workspace folder open.' };
            } else {
              refresh = { state: 'ok' };
              if (this.matchesOpenDetailTarget(taskId, target)) {
                await this.loadTaskDetail(taskId, target);
                if (this.detailErrorMessage !== null) {
                  refresh = { state: 'failed', message: this.detailErrorMessage };
                }
              }
            }
          } catch (refreshError: unknown) {
            const detail =
              refreshError instanceof Error
                ? refreshError.message
                : String(refreshError);
            refresh = { state: 'failed', message: detail };
          }
        }
        const receipt: TaskRestoreReceipt = {
          taskId: data.taskId,
          workspaceRoot: rootParam.workspaceRoot,
          status: data.status,
          statusInferred: data.statusInferred,
          targetBranch: data.targetBranch,
          targetWorktree: data.targetWorktree,
          commitSha: data.commitSha,
          refresh,
        };
        this.recordRestoreReceipt(key, receipt);
        const message = formatRestoreReceiptMessage(receipt);
        this._actionMessage.set(message);
        if (refresh.state === 'failed') {
          this._error.set(message);
        }
        return data;
      }
      if (data !== undefined) {
        // Definitive typed host failure: operation settled without committing.
        this.pendingRestoreRequestIds.delete(key);
        this.clearRestoreReceiptByKey(key);
        this._error.set(data.error.message);
        return { ok: false, error: data.error };
      }
      // Transport timeout or drop: retain `requestId` for retry deduplication
      // and clear any previously cached receipt so a deleted branch is not
      // falsely reported as still pending merge.
      this.clearRestoreReceiptByKey(key);
      const error = this.unconfirmedRestoreError(taskId, result.error);
      this._error.set(error.message);
      return { ok: false, error };
    } catch (error: unknown) {
      this.clearRestoreReceiptByKey(key);
      const failure = this.unconfirmedRestoreError(taskId, error);
      this._error.set(failure.message);
      return { ok: false, error: failure };
    } finally {
      this._busy.set(false);
    }
  }

  private nextRestoreRequestId(): string {
    const randomUuid = globalThis.crypto?.randomUUID?.bind(globalThis.crypto);
    if (randomUuid) return randomUuid();
    this.restoreRequestSeq += 1;
    return `restore-${Date.now()}-${this.restoreRequestSeq}`;
  }

  private restoreKey(
    workspaceRoot: string | undefined,
    taskId: string,
  ): string {
    const rootKey = workspaceRoot ? normalizeRootKey(workspaceRoot) : '';
    return `${rootKey}\0${taskId}`;
  }

  private recordRestoreReceipt(key: string, receipt: TaskRestoreReceipt): void {
    const next = new Map(this._restoreReceipts());
    next.set(key, receipt);
    this._restoreReceipts.set(next);
  }

  private clearRestoreReceiptByKey(key: string): void {
    const current = this._restoreReceipts();
    if (!current.has(key)) return;
    const next = new Map(current);
    next.delete(key);
    this._restoreReceipts.set(next);
  }

  /**
   * Transport drop or timeout on restore is not a rollback: the host may still
   * have committed on a hygiene branch, so surface that uncertainty clearly.
   */
  private unconfirmedRestoreError(
    taskId: string,
    error: unknown,
  ): TasksHygieneError {
    const detail = hygieneTransportError(
      'COMMIT_FAILED',
      error,
      'No reply.',
    ).message;
    return {
      code: 'COMMIT_FAILED',
      message: `Restore for ${taskId} did not report back (${detail}). A restore commit may still have been created on a chore/task-hygiene-* branch — check git branches before retrying.`,
    };
  }

  /**
   * Close the doctor batch dialog. Ignored while applying, so the apply
   * outcome and its Undo handle are never lost.
   */
  public closeHygiene(): void {
    if (this._hygiene()?.phase === 'applying') return;
    this.hygieneProgressBatchId = null;
    this.hygieneSession++;
    this._hygiene.set(null);
  }

  /** Merge into the live session; a stale session's reply is dropped. */
  private patchHygiene(
    session: number,
    update: Partial<TaskHygieneState>,
  ): void {
    const current = this._hygiene();
    if (session !== this.hygieneSession || current === null) return;
    this._hygiene.set({ ...current, ...update });
  }

  /**
   * `tasks:hygieneProgress` — advisory; only an applying session reads it.
   * The batch id is unknown until the apply reply, so a push is accepted only
   * when its `total` matches this apply's row count; the first such push
   * latches its batch id and later pushes with another id are ignored. After
   * the reply the phase is no longer `applying`, so every push is ignored.
   */
  private onHygieneProgress(payload: unknown): void {
    const state = this._hygiene();
    if (state?.phase !== 'applying' || state.progress === null) return;
    const event = parseHygieneProgress(payload);
    if (event === null || event.total !== state.progress.total) return;
    const latched = this.hygieneProgressBatchId;
    if (latched !== null && latched !== event.batchId) return;
    this.hygieneProgressBatchId = event.batchId;
    this._hygiene.set({
      ...state,
      progress: { done: event.done, total: event.total },
    });
  }

  /** Dismiss the sweep preview / report. */
  public clearSweep(): void {
    this._sweep.set(null);
  }

  /** Close the expanded document and invalidate any read still in flight. */
  public closeDocument(): void {
    this.folder.closeDocument();
  }

  /**
   * Open one of the currently-selected task's artifact files through
   * `FILE_LINK_OPENER` — Ptah's read-only viewer on desktop, the native editor
   * in VS Code. The absolute path is composed here from the webview's known
   * workspace root plus the task folder — the backend never leaks abs paths
   * (R4.4), and the filename is validated against the detail's artifact list to
   * rule out traversal before it reaches the host.
   */
  public async openArtifact(file: string): Promise<void> {
    const detail = this._taskDetail();
    if (!detail || !isOpenableRootFile(detail, file)) return;

    // Bound to the checkout whose content the detail panel is displaying,
    // never re-derived from the board row (Finding 3).
    const bound = this._openDetailTarget();
    const root =
      bound !== null && bound.taskId === detail.id
        ? (bound.target.worktree?.path ?? bound.target.workspaceRoot)
        : this.appState.workspaceInfo()?.path;
    if (!root) {
      this._error.set('Cannot open file — no workspace root is available.');
      return;
    }

    const base = root.replace(/[\\/]+$/, '');
    const absPath = `${base}/.ptah/specs/${detail.folderName}/${file}`;
    try {
      await this.fileLinkOpener.open({ path: absPath });
    } catch (error: unknown) {
      this._error.set(
        error instanceof Error ? error.message : `Failed to open ${file}`,
      );
    }
  }

  /**
   * THE client mutation funnel. Every carrier write this webview issues goes
   * through here and through `tasks:updateMetadata` — there is no second path.
   *
   * ## Full replacement, computed by the caller
   *
   * Each field of the patch REPLACES the carrier's value. Adding or removing a
   * single label or relation is arithmetic the caller performs on the task it
   * already holds, then sends as a whole array. `[]` and `null` remove the key
   * — except `dependsOn: []`, which is still written as `[]` (pre-existing
   * behaviour, deliberately not "fixed"). The writer stays free of
   * read-modify-write semantics it has no way to make atomic.
   *
   * ## Validated against the SHARED schema, not a local copy
   *
   * The three label limits (no newline, ≤ 32 characters, ≤ 12 per task) and the
   * single-path-segment rule for every task reference live in
   * `TaskMetadataPatchSchema` and nowhere else. This method runs that exact
   * schema and surfaces its issue message VERBATIM, so the sentence the user
   * reads is the one the boundary actually enforces. Restating a limit here
   * would drift the moment either side moved.
   *
   * Pre-validating is not redundant with the RPC boundary: the handler
   * deliberately collapses every Zod failure to a generic
   * "Invalid task request parameters." so that no internal detail reaches the
   * wire. A caller told only that would have nothing to act on.
   *
   * ## `patch` is validated here; `taskId` deliberately is not
   *
   * A malformed `taskId` is refused by `TasksUpdateMetadataParamsSchema` at the
   * RPC boundary and reaches the user as that same generic sentence — no
   * specific one. That asymmetry is intentional, not an oversight. `patch`
   * carries values a person TYPED, so a precise message is the difference
   * between a fixable mistake and a dead end. `taskId` never does: every caller
   * takes it from the board graph, a rendered card, or a relation chip, all of
   * which come from folder names the scanner already accepted. There is no free
   * text path into it, so a rejection here would mean a bug in this webview
   * rather than a mistake the user could correct — and the guard that catches it
   * is the shared `TaskIdRefSchema`, on the boundary that joins it onto a path.
   * A client-side copy would be a fourth implementation of a check that exists
   * once on purpose.
   *
   * ## Serialized per task
   *
   * The RPC is issued inside {@link enqueueWrite}, so two edits to the same
   * carrier never overlap. See that method for what this does and does not
   * guarantee.
   *
   * No optimistic state (R5.7): the board moves only on the authoritative
   * re-fetch that follows a successful write.
   *
   * ## Why the schema is imported dynamically
   *
   * `TasksStore` used to be an eager `MESSAGE_HANDLERS` entry, where a static
   * import of the schema pulled the whole Zod runtime (304 kB) into the
   * initial bundle for a check that only ever runs when a user edits task
   * metadata on the (lazily loaded) board. The store is lazy now, and the
   * deferral still keeps Zod out of any graph that reaches the store.
   * Deferring the import moves those bytes into the board's own chunk
   * (TASK_2026_187 Unit 10). The deferral goes through the local
   * `./metadata-patch-schema.lazy` module — see that file for why it is not a
   * direct `import('@ptah-extension/shared/schemas')`.
   *
   * This is safe precisely because it is **not** a streaming path: the method
   * is already `async`, every caller already awaits it, writes are serialized
   * per task by {@link enqueueWrite}, and by the time a user can reach this
   * code the board chunk — which imports the same module statically — has
   * already been fetched. Nothing is queued, reordered or dropped. The chat
   * streaming handlers, where those properties would NOT hold, use
   * hand-written parsers instead.
   */
  public async applyMetadata(
    taskId: string,
    patch: TaskMetadataPatch,
    options: ApplyMetadataOptions = {},
  ): Promise<TasksUpdateMetadataResult> {
    // Capture the checkout identity (and label precondition) synchronously
    // when the action is ISSUED, before awaiting the lazy schema import or
    // entering the write queue. Nothing that happens to the board or active
    // workspace while this edit waits can retarget it (Finding 3). Callers
    // that already computed the patch against a specific copy (such as the
    // command palette) may pass that copy's checkout target and label baseline
    // together so patch, precondition and destination never split across copies.
    const target: TaskCheckoutTarget =
      options.target === undefined
        ? this.captureActionTarget(taskId)
        : {
            workspaceRoot: options.target.workspaceRoot ?? this.activeRoot(),
            worktree: options.target.worktree,
          };
    const hasLabels =
      patch !== null &&
      typeof patch === 'object' &&
      patch.labels !== undefined;
    const believed = hasLabels
      ? options.expectLabels !== undefined
        ? [...options.expectLabels]
        : this.believedLabels(taskId, target)
      : undefined;

    const { TaskMetadataPatchSchema } =
      await import('./metadata-patch-schema.lazy');
    const parsed = TaskMetadataPatchSchema.safeParse(patch);
    if (!parsed.success) {
      // Verbatim, first issue first. The schema owns the wording.
      const message =
        parsed.error.issues[0]?.message ?? 'The requested change is not valid.';
      this._error.set(message);
      return { success: false, error: { code: 'INVALID_PARAMS', message } };
    }

    this._error.set(null);
    const reload = options.reload ?? true;
    // Derived at issue time rather than passed by each caller — see
    // {@link believedLabels} for why this is the honest place to take it from,
    // and `TasksUpdateMetadataParams.expectLabels` for the lost update it
    // closes.
    const expectLabels =
      parsed.data.labels === undefined ? undefined : believed;
    return this.enqueueWrite(this.writeQueueKey(taskId, target), () =>
      this.writeMetadata(taskId, parsed.data, reload, expectLabels, target),
    );
  }

  /**
   * What THIS webview last knew task `taskId` to be labelled.
   *
   * ## Why the store derives it instead of each caller passing it
   *
   * `patch.labels` is a full replacement, so every label writer computes
   * `[...whatItSaw, added]` or `whatItSaw.filter(...)`. There are three such
   * writers — the detail panel's add and remove, and the palette's label
   * toggle — and all three compute `whatItSaw` from state that came from this
   * store: the panel from `taskDetail()`, the palette from the board rows.
   * `expectLabels` therefore is not a new fact any of them holds; it is the
   * value they already read, and taking it from its source makes the
   * precondition impossible to forget at a fourth call site. Threading it
   * through the emit chain would make it another thing to remember, and the
   * whole defect being closed here is a precondition somebody remembered on
   * one path and not the other.
   *
   * ## Why it is taken ONLY for a patch that replaces labels
   *
   * A status move, an estimate, a parent or a `depends_on` edit does not touch
   * `labels`, so a label precondition on those would refuse a write the user
   * asked for because somebody else labelled the task — turning a safety net
   * into a denial of service on the busiest carriers.
   *
   * ## Why the detail is preferred over the board row
   *
   * They can disagree: `openTask` re-reads one carrier, so the open task's
   * detail can be newer than the board payload it was opened from. The detail
   * is what the panel renders and therefore what the user acted on. `null` when
   * this store has never seen the task — an empty array would ASSERT the task
   * carries no labels, which is a different and much stronger claim.
   */
  private believedLabels(
    taskId: string,
    target: TaskCheckoutTarget,
  ): readonly string[] | undefined {
    const detail = this._taskDetail();
    if (detail?.id === taskId && this.matchesOpenDetailTarget(taskId, target)) {
      return detail.labels;
    }
    if (!sameOptionalRoot(this.activeRoot(), target.workspaceRoot)) {
      return undefined;
    }
    const row = this.allTasks().find((task) => task.id === taskId);
    if (row === undefined) return undefined;
    if (!sameOptionalRoot(row.worktree?.path, target.worktree?.path)) {
      return undefined;
    }
    return row.labels;
  }

  /**
   * Move a task to a new status.
   *
   * A thin call onto {@link applyMetadata} rather than a second write path: a
   * status change IS a metadata patch, and the backend `updateStatus` is itself
   * a delegate onto the same `applyFrontmatterPatch`. Keeping a parallel client
   * path would mean two places to serialize, two places to surface a conflict,
   * and two places for Batches 7/9/12/14 to diverge from.
   */
  public async updateStatus(
    taskId: string,
    status: TaskStatus,
    options: ApplyMetadataOptions = {},
  ): Promise<void> {
    await this.applyMetadata(taskId, { status }, options);
  }

  /** Create a new task folder + `task.md`, then reload the board. */
  public async createTask(
    input: Omit<TasksCreateParams, 'workspaceRoot'>,
  ): Promise<TasksCreateResult | null> {
    this._error.set(null);
    const result = await this.rpc.call('tasks:create', {
      ...input,
      ...this.workspaceParam(),
    });
    if (result.isSuccess() && result.data) {
      if (result.data.success) {
        await this.loadBoard();
      } else {
        this._error.set(result.data.error?.message ?? 'Failed to create task');
      }
      return result.data;
    }
    this._error.set(result.error ?? 'Failed to create task');
    return null;
  }

  /** Full backend reindex of `.ptah/specs`, then reload the board. */
  public async reindex(): Promise<void> {
    this._busy.set(true);
    this._error.set(null);
    this._actionMessage.set(null);
    try {
      const result = await this.rpc.call(
        'tasks:reindex',
        this.workspaceParam(),
        { timeout: REINDEX_TIMEOUT_MS },
      );
      if (result.isSuccess() && result.data?.success) {
        this._actionMessage.set(
          `Reindexed ${result.data.indexedCount} task(s) in ${result.data.durationMs}ms`,
        );
        await this.loadBoard();
      } else {
        this._error.set(result.error ?? 'Failed to reindex tasks');
      }
    } finally {
      this._busy.set(false);
    }
  }

  /** Regenerate `.ptah/specs/registry.md` from current frontmatter. */
  public async generateRegistry(): Promise<void> {
    this._busy.set(true);
    this._error.set(null);
    this._actionMessage.set(null);
    try {
      const result = await this.rpc.call(
        'tasks:generateRegistry',
        this.workspaceParam(),
      );
      if (result.isSuccess() && result.data?.success) {
        this._actionMessage.set(
          `Registry generated — ${result.data.includedCount} listed, ${result.data.excludedCount} excluded`,
        );
      } else {
        this._error.set(result.error ?? 'Failed to generate registry');
      }
    } finally {
      this._busy.set(false);
    }
  }

  /** Dismiss the transient action banner. */
  public clearActionMessage(): void {
    this._actionMessage.set(null);
  }

  /**
   * Replace the active filter.
   *
   * A whole spec, not a patch, for the same reason `TaskFilterSpec` has no
   * optional fields: "absent" and "empty" are the difference between a facet
   * that constrains nothing and one that constrains everything, and a partial
   * update is where two callers start disagreeing about which they meant.
   *
   * This writes a signal and returns. It issues no RPC and triggers no reload —
   * every consumer downstream is a `computed()` over the payload already in
   * hand (FR-C1.4).
   */
  public setFilter(filter: TaskFilterSpec): void {
    this._filter.set(filter);
  }

  /** Drop every facet, back to the neutral spec (FR-C1.6). */
  public clearFilter(): void {
    this._filter.set(EMPTY_TASK_FILTER);
  }

  /** Change the board's sort field/direction (FR-C3). */
  public setSort(sort: TaskSortSpec): void {
    this._sort.set(sort);
  }

  /**
   * Narrow the board to one parent's sub-tasks — the card rollup's click
   * target (FR-B3.3).
   *
   * Expressed as the `childrenOf` FACET on the shared spec, so the board runs
   * the one predicate every other surface runs. There is no "show children"
   * code path beside it.
   *
   * The rest of the filter is left standing rather than reset. Two reasons: a
   * click that silently discarded the user's other facets would be a
   * destructive act with no undo affordance, and every surviving facet is
   * visible as a removable chip, so a rollup click that lands on zero cards
   * says why on screen instead of appearing to do nothing.
   */
  public showChildrenOf(parentId: string): void {
    this._filter.update((filter) => ({ ...filter, childrenOf: [parentId] }));
  }

  // -------------------------------------------------------------------------
  // Selection (FR-C4.1–4.2)
  //
  // Nothing below touches `_selectedTaskId`, and nothing in the detail-panel
  // methods above touches `_selection`. That separation is the contract, not an
  // accident of layout — see `_selection`.
  // -------------------------------------------------------------------------

  /**
   * Add or remove one task, and make it the origin for the next Shift-range.
   *
   * The anchor moves on a DESELECT too. A user who unchecks a card has still
   * told us where they are looking, and a range that counted from the last
   * *checked* card would start somewhere they had just moved away from.
   */
  public toggleSelection(taskId: string): void {
    this._selection.update((current) => {
      const next = new Set(current);
      if (!next.delete(taskId)) next.add(taskId);
      return next;
    });
    this._selectionAnchor.set(taskId);
  }

  /**
   * Select every visible task between the anchor and `taskId` (Shift-click).
   *
   * ## Additive, and it never deselects
   *
   * The range is unioned into the existing selection. The alternative —
   * replacing the selection with the range, as a file manager does — means a
   * mis-aimed Shift-click silently discards everything selected before it, and
   * there is no undo on this surface. Extending is recoverable by clicking the
   * cards back off; replacing is not.
   *
   * ## No anchor, or an anchor the filter has hidden → a plain toggle
   *
   * Both ends must be on screen for "everything between them" to mean
   * anything. When either is missing this degrades to {@link toggleSelection},
   * which also re-anchors — so the next Shift-click has the origin this one
   * lacked.
   */
  public selectRangeTo(taskId: string): void {
    const order = this.visibleOrder();
    const anchor = this._selectionAnchor();
    const from = anchor === null ? -1 : order.indexOf(anchor);
    const to = order.indexOf(taskId);
    if (from < 0 || to < 0) {
      this.toggleSelection(taskId);
      return;
    }

    const start = Math.min(from, to);
    const end = Math.max(from, to);
    this._selection.update((current) => {
      const next = new Set(current);
      for (let index = start; index <= end; index += 1) {
        next.add(order[index]);
      }
      return next;
    });
    // The anchor deliberately stays where it was: successive Shift-clicks are
    // meant to grow and shrink one range from a fixed origin, not to walk it.
  }

  /**
   * Select everything the active filter matches (FR-C4.2).
   *
   * `filteredIds()`, not every indexed task: the control that offers this is
   * rendered beside the `23 of 181` counter, so "all matching" has to mean the
   * 23. Selecting 181 tasks from a button that sits next to the number 23 would
   * be the single most destructive misreading available on this surface.
   */
  public selectAllMatching(): void {
    this._selection.set(new Set(this.filteredIds()));
    this._selectionAnchor.set(null);
  }

  /** Drop the whole selection. Does NOT close the detail panel (plan §6.3). */
  public clearSelection(): void {
    this._selection.set(new Set());
    this._selectionAnchor.set(null);
  }

  // -------------------------------------------------------------------------
  // Bulk status and labels (FR-C4 / FR-C5)
  // -------------------------------------------------------------------------

  /**
   * Ask to apply one {@link BulkOperation} to every selected task — the ONE
   * entry point into a run.
   *
   * The bulk bar's status picker, its label controls, the summary's Retry and
   * the command palette's bulk entries all arrive here, which is what makes
   * FR-C6.7 ("palette bulk actions route through the same confirmation")
   * structural rather than a promise — and what makes labels inherit the gate
   * instead of acquiring a second, similar one. Above
   * {@link BULK_CONFIRM_THRESHOLD} it records a pending request and writes
   * nothing; at or below it, it runs.
   */
  public requestBulk(operation: BulkOperation): void {
    if (this._selection().size === 0) return;
    if (this._bulk() !== null) return;
    if (this._selection().size > BULK_CONFIRM_THRESHOLD) {
      this._bulkRequest.set(operation);
      return;
    }
    void this.runBulk(operation);
  }

  /** Ask to move every selected task to `status` (FR-C4). */
  public requestBulkStatus(status: TaskStatus): void {
    this.requestBulk({ kind: 'status', status });
  }

  /**
   * Ask to add `label` to, or remove it from, every selected task (FR-C5).
   *
   * The label is passed through UNCHECKED. Its limits — no newline, not blank,
   * ≤ 32 characters, ≤ 12 per task — live in `LabelSchema` and
   * `TaskMetadataPatchSchema` and nowhere else, so an over-long label comes
   * back as one `INVALID_PARAMS` entry per task carrying the boundary's own
   * sentence, which is the sentence the user should read. A copy of the rule
   * here would be a second enforcer to drift.
   *
   * That per-task shape is a property of the HANDLER, not of the wire: three of
   * the four limits used to sit on `tasks:bulkUpdateLabel`'s request schema,
   * where every Zod failure collapses to one generic throw — and
   * {@link callBulkChunk} expands a throw into a `WRITE_FAILED` entry per task.
   * A 40-character label therefore reported twelve write failures and never the
   * length. The handler now runs `LabelSchema` itself, one line past `parse`,
   * so all four answer the same way.
   */
  public requestBulkLabel(label: string, mode: TasksBulkLabelMode): void {
    this.requestBulk({ kind: 'label', label, mode });
  }

  /** Run the pending request (the user said yes). */
  public confirmBulkRequest(): void {
    const operation = this._bulkRequest();
    if (operation === null) return;
    void this.runBulk(operation);
  }

  /** Discard the pending request. The selection is left exactly as it was. */
  public cancelBulkRequest(): void {
    this._bulkRequest.set(null);
  }

  /**
   * Ask the in-flight run to stop (FR-C4.9).
   *
   * ## Chunk-granular, and this method cannot make it finer
   *
   * It sets a flag the loop reads BETWEEN chunks. Every write already issued is
   * on disk and is not reversed — there is no undo on a carrier file, and
   * inventing one by writing the old status back would be a second write with
   * the same failure modes as the first. The UI says so in those words rather
   * than implying the run stopped where the click landed.
   */
  public cancelBulk(): void {
    this._bulk.update((progress) =>
      progress === null ? null : { ...progress, cancelled: true },
    );
  }

  /** Dismiss the persistent failure summary (FR-C4.5). */
  public clearBulkSummary(): void {
    this._bulkSummary.set(null);
  }

  /**
   * Apply one {@link BulkOperation} to every selected task, in chunks,
   * cancellably, with EXACTLY ONE board reload for the whole run (FR-C4 / R5).
   *
   * ## Partial failure is the outcome, not the error path
   *
   * The RPC answers with a LIST — one entry per task, each describing what
   * happened to that carrier (D5). This method never collapses that list into a
   * verdict. It splits it: successes leave the selection, failures stay in it
   * (FR-C4.6), and every failure is carried into {@link BulkSummary} with the
   * backend's own message and, on a conflict, the status the carrier actually
   * holds now (FR-C4.7).
   *
   * ## No auto-retry, ever (FR-C4.8)
   *
   * Nothing in here re-issues a failed write. Failures stay SELECTED precisely
   * so that Retry is a button the user presses, aimed at exactly what failed. A
   * conflict means somebody else wrote that file; retrying it automatically is
   * how a bulk operation overwrites the change it just detected.
   *
   * ## Exactly one reload, held by two independent fronts
   *
   * (a) This loop never calls `loadBoard` — only the `finally` does, once.
   * (b) `handleMessage` drops `tasks:changed` while `_bulk()` is non-null, so
   *     the backend's per-chunk broadcasts cannot re-enter it either.
   * Either front alone leaves the other's failure mode wide open: without (a)
   * the loop reloads N times on its own; without (b) the pushes do it instead.
   *
   * ## Not routed through `enqueueWrite`, deliberately
   *
   * That queue serializes writes PER TASK ID, and one bulk call covers up to
   * {@link BULK_CHUNK_SIZE} carriers at once — it has no single id to queue on,
   * and queuing it behind every member's tail would serialize the whole run
   * behind unrelated single-card edits. The overlap the queue exists to prevent
   * (this UI conflicting with itself) is therefore possible here, and it is
   * REPORTED rather than prevented: the writer's pre-write re-read refuses, and
   * the entry comes back `TASK_CONFLICT` with `currentStatus`, which is the
   * actionable answer.
   *
   * ## ONE run method for both operations
   *
   * Status and labels differ in exactly one line of this method — which RPC
   * {@link callBulkChunk} issues. Everything the run is actually about (the
   * chunking, the cancel check between chunks, the pending set, the one
   * reload, the push suppression, the three-group settle) is identical, and a
   * second copy of it would be a second place for any of those to be wrong.
   */
  public async runBulk(operation: BulkOperation): Promise<void> {
    if (this._bulk() !== null) return;
    const ids = [...this._selection()];
    if (ids.length === 0) return;
    // Sibling rows are never written by a bulk run: the run writes the open
    // root, and 0f.6 keeps sibling rows out of open-root batches. They get no
    // outcome below, so `settleBulk` reports them as "not attempted" and they
    // stay selected.
    const siblings = this.siblingTaskIds();
    const writable = ids.filter((id) => !siblings.has(id));
    const workspaceRoot = this.activeRoot();

    this._bulkRequest.set(null);
    this._bulkSummary.set(null);
    this._error.set(null);
    this._bulk.set({
      operation,
      done: 0,
      total: writable.length,
      cancelled: false,
    });

    /**
     * Outcomes keyed by the SAME case-folded key the RPC boundary dedupes on
     * (`dedupeTaskIds` in `tasks-rpc.handlers.ts`). Two selected ids differing
     * only in case are one task to the write path — it writes once and answers
     * once, under the first spelling it saw — so keying on the raw string would
     * leave the second spelling looking unanswered. Both get the one true
     * outcome instead.
     */
    const outcomes = new Map<string, TasksBulkResultItem>();
    let attempted = 0;

    try {
      for (let index = 0; index < writable.length; index += BULK_CHUNK_SIZE) {
        if (this._bulk()?.cancelled === true) break;
        const chunk = writable.slice(index, index + BULK_CHUNK_SIZE);
        // Replaced, not accumulated: chunks are issued strictly one at a time,
        // so the previous chunk is always finished by the time this runs.
        this._pending.set(new Set(chunk));
        attempted += chunk.length;

        for (const item of await this.callBulkChunk(
          chunk,
          operation,
          workspaceRoot,
        )) {
          outcomes.set(item.taskId.toLowerCase(), item);
        }

        this._bulk.update(
          (progress) =>
            progress && { ...progress, done: progress.done + chunk.length },
        );
        this._pending.set(new Set());
      }
    } finally {
      this._pending.set(new Set());
      const cancelled = this._bulk()?.cancelled === true;
      this._bulk.set(null);
      this._bulkSummary.set(
        this.settleBulk(ids, operation, outcomes, attempted, cancelled),
      );
      await this.reconcileAfterBulk(ids, workspaceRoot);
    }
  }

  /**
   * One chunk's RPC, answered as a result list whatever happens.
   *
   * A transport-level failure — a throw, a timeout, a refusal by the boundary
   * before the loop started — is not an answer about any individual task, but
   * the caller still needs one per task or those ids silently vanish from the
   * run. So it is expanded into one `WRITE_FAILED` entry per requested id,
   * carrying the transport's own sentence. Those entries are failures, so the
   * tasks stay selected and stay retryable, which is exactly right: nothing is
   * known to have been written.
   *
   * The transport sentence names what the run was doing, because it is read
   * beside a list of task ids and "Failed to update task statuses." under a
   * label run is a false description of the write that did not happen.
   *
   * This is the ONLY place `operation.kind` decides anything on the write path.
   */
  private async callBulkChunk(
    chunk: readonly string[],
    operation: BulkOperation,
    workspaceRoot: string | undefined,
  ): Promise<readonly TasksBulkResultItem[]> {
    const fallback =
      operation.kind === 'status'
        ? 'Failed to update task statuses.'
        : 'Failed to update task labels.';
    const failAll = (message: string): TasksBulkResultItem[] =>
      chunk.map((taskId) => ({
        taskId,
        ok: false,
        error: { code: 'WRITE_FAILED' as const, message },
      }));

    const rootParam =
      workspaceRoot !== undefined ? { workspaceRoot } : {};
    try {
      const result =
        operation.kind === 'status'
          ? await this.rpc.call('tasks:bulkUpdateStatus', {
              taskIds: [...chunk],
              status: operation.status,
              ...rootParam,
            })
          : await this.rpc.call('tasks:bulkUpdateLabel', {
              taskIds: [...chunk],
              label: operation.label,
              mode: operation.mode,
              ...rootParam,
            });
      if (!(result.isSuccess() && result.data)) {
        return failAll(result.error ?? fallback);
      }
      // The payload crossed the host bridge with no schema on it — the same
      // unvalidated boundary `withRelationArrays` guards on the board path. A
      // malformed frame must not take the run's bookkeeping down with it.
      const results = result.data.results;
      if (!Array.isArray(results)) {
        return failAll('The host returned no outcome for these tasks.');
      }
      return results;
    } catch (error: unknown) {
      return failAll(error instanceof Error ? error.message : fallback);
    }
  }

  /**
   * Split the run's outcomes into the next selection and the summary.
   *
   * ## Three groups, not two
   *
   * Failures stay selected (FR-C4.6) and are listed. Successes leave the
   * selection. And a CANCELLED run leaves a third group — ids no write was ever
   * issued for — which stay selected too, and are counted in neither
   * `succeeded` nor `failures`. They are not failures: nothing was attempted,
   * nothing is on disk, and reporting them as failures would tell the user that
   * 80 tasks broke when they pressed Cancel.
   *
   * That third group is why `attempted` is carried separately from `requested`;
   * it is also what makes Retry after a cancel resume the run rather than
   * re-issue the part that already landed.
   *
   * ## And a no-op is NOT a fourth group
   *
   * `noop: true` comes back with `ok: true` — the task is already in the state
   * the user asked for and nothing was written. It is counted in `succeeded`,
   * it leaves the selection like every other success, and {@link
   * BulkSummary.noop} records how many of the successes it accounted for so the
   * summary can say so without inventing writes. Routing it to `untouched`
   * instead would state the opposite of what happened: that group means the run
   * never reached the task.
   */
  private settleBulk(
    ids: readonly string[],
    operation: BulkOperation,
    outcomes: ReadonlyMap<string, TasksBulkResultItem>,
    attempted: number,
    cancelled: boolean,
  ): BulkSummary {
    const titles = new Map(
      this.allTasks().map((task) => [task.id, task.title] as const),
    );
    const nextSelection = new Set<string>();
    const failures: BulkFailure[] = [];
    const untouched: BulkUntouched[] = [];
    let succeeded = 0;
    let noop = 0;

    for (const taskId of ids) {
      const item = outcomes.get(taskId.toLowerCase());
      if (item === undefined) {
        // Never attempted — the run stopped before reaching this chunk, or the
        // task is a sibling row the run skips. It is recorded as its own
        // group, not merged into the failures.
        nextSelection.add(taskId);
        untouched.push({ taskId, title: titles.get(taskId) ?? null });
        continue;
      }
      if (item.ok) {
        succeeded += 1;
        // A sub-count of the line above, deliberately not an `else`: the task
        // succeeded AND wrote nothing, and both facts are reported.
        if (item.noop === true) noop += 1;
        continue;
      }
      nextSelection.add(taskId);
      failures.push({
        taskId,
        title: titles.get(taskId) ?? null,
        code: item.error?.code ?? 'WRITE_FAILED',
        message: item.error?.message ?? 'The write was refused.',
        ...(item.currentStatus === undefined
          ? {}
          : { currentStatus: item.currentStatus }),
      });
    }

    this._selection.set(nextSelection);
    return {
      operation,
      requested: ids.length,
      attempted,
      succeeded,
      noop,
      failures,
      untouched,
      cancelled,
    };
  }

  /** Reload the bulk workspace and each workspace with suppressed pushes once. */
  private async reconcileAfterBulk(
    ids: readonly string[],
    workspaceRoot: string | undefined,
  ): Promise<void> {
    const missed = new Map(this.missedPushRoots);
    this.missedPushRoots.clear();
    const bulkKey = workspaceRoot ? normalizeRootKey(workspaceRoot) : '';
    const roots = new Map(missed);
    roots.set(bulkKey, workspaceRoot);
    await Promise.all(
      [...roots].map(([key, root]) =>
        this.reconcileBulkWorkspace(
          key,
          root,
          missed.has(key),
          key === bulkKey ? ids : [],
        ),
      ),
    );
  }

  private async reconcileBulkWorkspace(
    key: string,
    root: string | undefined,
    missedPush: boolean,
    writtenIds: readonly string[],
  ): Promise<void> {
    try {
      // Issue a fresh fetch even if a pre-write refresh is still in flight.
      await this.reloadBoardFor(key, root);
    } catch (error: unknown) {
      // degradation-audit: reported - the active board shows the refresh error; an inactive board reloads on its next focus or reconcile tick.
      if (key === this.activeKey()) {
        this._error.set(TasksStore.refreshFailedMessage(error));
      }
      return;
    }

    if (key !== this.activeKey()) return;
    const selected = this._selectedTaskId();
    if (selected === null) return;
    if (!missedPush && !writtenIds.includes(selected)) return;
    const openDetail = this._openDetailTarget();
    const detailTarget =
      openDetail !== null && openDetail.taskId === selected
        ? openDetail.target
        : this.captureBoardTarget(selected);
    if (!sameOptionalRoot(detailTarget.workspaceRoot, root)) return;
    if (missedPush) {
      const pushSeq = ++this.pushRefreshSeq;
      const isNewest = (): boolean => pushSeq === this.pushRefreshSeq;
      try {
        await this.refreshDetailPreservingReader(selected, detailTarget, isNewest);
      } finally {
        if (isNewest()) this.pendingRestore = null;
      }
      return;
    }
    const seq = this.detailReqSeq + 1;
    try {
      await this.loadTaskDetail(selected, detailTarget);
    } catch (error: unknown) {
      // Superseded by a newer open (or a close): the user is looking at
      // another task, so this refresh's failure is not theirs to see.
      if (seq === this.detailReqSeq) {
        this.setDetailError(TasksStore.refreshFailedMessage(error));
      }
    }
  }

  /** Convenience filter used by the New Task form's type picker. */
  public isKnownType(value: string): value is TaskType {
    return (
      value === 'FEATURE' ||
      value === 'BUGFIX' ||
      value === 'REFACTORING' ||
      value === 'DOCUMENTATION' ||
      value === 'RESEARCH' ||
      value === 'DEVOPS' ||
      value === 'SAAS_INIT' ||
      value === 'CREATIVE'
    );
  }

  /** Active workspace root sent as the `tasks:*` RPC param (undefined = none). */
  private activeRoot(): string | undefined {
    return this.appState.workspaceInfo()?.path ?? undefined;
  }

  /** Cache/comparison key for the active workspace (`''` when none). */
  private activeKey(): string {
    const root = this.appState.workspaceInfo()?.path;
    return root ? normalizeRootKey(root) : '';
  }

  /** `{ workspaceRoot }` spread for `tasks:*` params, omitted when no workspace. */
  private workspaceParam(): { workspaceRoot?: string } {
    const root = this.appState.workspaceInfo()?.path;
    return root ? { workspaceRoot: root } : {};
  }

  /**
   * Capture the checkout identity of a board row when opening it.
   *
   * Reads the current board row at issue time; if the row is absent (e.g. a
   * direct open by id or a refetch that dropped it), falls back to the open
   * detail's checkout when it matches `taskId`, otherwise the open root.
   */
  private captureBoardTarget(taskId: string): TaskCheckoutTarget {
    const workspaceRoot = this.activeRoot();
    const row = this.allTasks().find((task) => task.id === taskId);
    if (row !== undefined) {
      return { workspaceRoot, worktree: row.worktree };
    }
    const open = this._openDetailTarget();
    if (open !== null && open.taskId === taskId) {
      return open.target;
    }
    return { workspaceRoot, worktree: undefined };
  }

  /**
   * Capture the checkout identity for a per-task mutation when it is ISSUED
   * (Finding 3).
   *
   * When the detail panel is displaying `taskId`, detail-panel actions stay
   * bound to the checkout whose content is on screen ({@link _openDetailTarget})
   * even if the hidden board underneath has promoted, removed or reassigned
   * that row. Otherwise (board/list/palette actions, or an inverse relation
   * write onto another task), captures the board row's checkout at issue time.
   */
  private captureActionTarget(taskId: string): TaskCheckoutTarget {
    const open = this._openDetailTarget();
    if (open !== null && open.taskId === taskId) {
      return open.target;
    }
    return this.captureBoardTarget(taskId);
  }

  /**
   * `{ workspaceRoot }` for a PER-TASK call from a captured checkout target:
   * the sibling worktree's path for a sibling target (admitted by the host),
   * otherwise the captured open workspace root (omitted only when none was open
   * at issue time).
   */
  private rootParamFor(target: TaskCheckoutTarget): { workspaceRoot?: string } {
    const root = target.worktree?.path ?? target.workspaceRoot;
    return root !== undefined ? { workspaceRoot: root } : {};
  }

  /** True when the detail panel is currently displaying `(taskId, target)`. */
  private matchesOpenDetailTarget(
    taskId: string,
    target: TaskCheckoutTarget,
  ): boolean {
    const open = this._openDetailTarget();
    return (
      open !== null &&
      open.taskId === taskId &&
      sameCheckoutTarget(open.target, target)
    );
  }

  /**
   * Per-carrier queue key for {@link writeTails}: pairs the captured checkout
   * root with `taskId` so writes to one carrier serialize without aliasing a
   * different checkout's copy of the same task id.
   */
  private writeQueueKey(taskId: string, target: TaskCheckoutTarget): string {
    const root = target.worktree?.path ?? target.workspaceRoot;
    const rootKey = root !== undefined ? normalizeRootKey(root) : '';
    return `${rootKey}\0${taskId}`;
  }

  /**
   * Reload the board for a captured workspace root after a write. If that
   * workspace is still active, drives the visible loading/error state exactly
   * like {@link loadBoard}; if the user switched workspaces while the write was
   * in flight, refreshes only the captured workspace's cached slice.
   */
  private async reloadBoardFor(
    key: string,
    root: string | undefined,
  ): Promise<void> {
    if (key === this.activeKey()) {
      this._loading.set(true);
      this._error.set(null);
      // The board now owns the banner; a later detail load must not clear it.
      this.detailErrorMessage = null;
    }
    await this.trackFetch(key, root);
  }

  /**
   * Serialize writes to ONE carrier: `op` runs only after every write already
   * queued for `taskId` has settled.
   *
   * ## What this does NOT do
   *
   * It provides no correctness guarantee, and nothing here should be read as
   * one. Correctness comes from the writer's own pre-write re-read: it compares
   * the file byte-for-byte against what it parsed and refuses the write if
   * anything touched it in between. That check is what makes a concurrent
   * editor — another window, an agent, a text editor — safe, and it stays the
   * only thing that does.
   *
   * ## What it DOES do
   *
   * It removes this UI's ability to manufacture a `TASK_CONFLICT` **against
   * itself**. Every patch is a full replacement computed from a snapshot the
   * caller already holds, so two overlapping writes to one carrier means the
   * second was computed before the first landed — the writer sees a file that
   * moved and refuses. Without this queue a user toggling two labels quickly
   * would hit that constantly, and the refusal would be entirely self-inflicted.
   *
   * ## Two details that are not stylistic
   *
   * `prev.then(op, op)` passes `op` as BOTH handlers, so a REJECTED predecessor
   * still starts the next write instead of leaving every later write on that
   * task waiting on a promise that never fulfils.
   *
   * Stated precisely, because a reader who checks will find the second handler
   * never fires today: what is stored in the map is `tail`, not `run`, and
   * `tail` already swallows both outcomes — so `prev` is always a fulfilled
   * promise and the rejection handler is unreachable *as currently wired*. It
   * is kept because the guarantee has to survive the map holding something
   * else. Store `run` instead of `tail` and the two lines stop being
   * equivalent immediately: the queue wedges on the first failed write. That
   * pair is pinned by "does not wedge the queue when a predecessor rejects" —
   * verified to fail when `tail` is swapped for `run` while `then(op)` stands
   * alone, and to pass when either half is present.
   *
   * The identity check before `delete` is what keeps the serialization working
   * under the exact interleaving it exists to prevent. A stale cleanup that
   * deleted unconditionally would drop a NEWER chain from the map, and the next
   * write would find no tail and start immediately — overlapping the chain it
   * was supposed to follow.
   *
   * The map holds only tasks with an outstanding write, so it self-empties.
   */
  private enqueueWrite<T>(taskId: string, op: () => Promise<T>): Promise<T> {
    const prev = this.writeTails.get(taskId) ?? Promise.resolve();
    const run = prev.then(op, op);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.writeTails.set(taskId, tail);
    void tail.then(() => {
      if (this.writeTails.get(taskId) === tail) this.writeTails.delete(taskId);
    });
    return run;
  }

  /**
   * One carrier write plus its authoritative re-read. Always invoked inside
   * {@link enqueueWrite}; never called directly.
   */
  private async writeMetadata(
    taskId: string,
    patch: TaskMetadataPatch,
    reload: boolean,
    expectLabels: readonly string[] | undefined,
    target: TaskCheckoutTarget,
  ): Promise<TasksUpdateMetadataResult> {
    // The RPC service resolves with a failed `RpcResult` on timeout and abort,
    // but a broken transport can still throw. A throw here would escape through
    // a template event handler as an unhandled rejection and leave the user
    // with a silent no-op, so it is turned into the same typed failure every
    // other refusal takes.
    let result: Awaited<
      ReturnType<typeof this.rpc.call<'tasks:updateMetadata'>>
    >;
    try {
      result = await this.rpc.call('tasks:updateMetadata', {
        taskId,
        patch,
        // Omitted, not sent as `undefined`: absent means "no precondition" on
        // the wire, and a `labels` patch for a task this store has never seen
        // has no belief to state.
        ...(expectLabels === undefined ? {} : { expectLabels }),
        ...this.rootParamFor(target),
      });
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to update task metadata';
      this._error.set(message);
      return { success: false, error: { code: 'WRITE_FAILED', message } };
    }

    if (!(result.isSuccess() && result.data)) {
      const message = result.error ?? 'Failed to update task metadata';
      this._error.set(message);
      return { success: false, error: { code: 'WRITE_FAILED', message } };
    }

    const data = result.data;
    if (!data.success) {
      this._error.set(data.error?.message ?? 'Failed to update task metadata');
      return data;
    }

    // Carry the captured checkout identity into the refresh. If a sibling write
    // answered with updated worktree metadata for the same path (e.g. branch),
    // adopt that metadata without ever dropping or switching checkouts.
    const refreshTarget: TaskCheckoutTarget =
      target.worktree !== undefined &&
      data.task?.worktree !== undefined &&
      sameOptionalRoot(data.task.worktree.path, target.worktree.path)
        ? { workspaceRoot: target.workspaceRoot, worktree: data.task.worktree }
        : target;
    if (this.matchesOpenDetailTarget(taskId, target)) {
      this._openDetailTarget.set({ taskId, target: refreshTarget });
    }

    if (reload) {
      // The write has ALREADY LANDED by this point. A failure from here on is a
      // refresh failure, not a write failure, and the two must not be conflated:
      // telling a user their edit failed when it is on disk is worse than
      // telling them nothing, because the obvious response is to make it again.
      //
      // Unguarded, a throw here rejects `applyMetadata`, escapes through a
      // template event handler as an unhandled rejection, and sets no error at
      // all — leaving the user looking at stale state with no signal that it is
      // stale. That is precisely the state this batch newly makes reachable, so
      // it is caught and named here rather than left to the caller.
      // `null` while the board reload runs; the detail request's stamp once
      // the detail refresh fires, so a superseded refresh stays silent.
      const targetBoardKey = target.workspaceRoot
        ? normalizeRootKey(target.workspaceRoot)
        : '';
      let detailSeq: number | null = null;
      try {
        await this.reloadBoardFor(targetBoardKey, target.workspaceRoot);
        if (
          this._selectedTaskId() === taskId &&
          data.task &&
          this.matchesOpenDetailTarget(taskId, refreshTarget)
        ) {
          // Refresh the open detail from the captured checkout (never re-derived
          // from the refetched board).
          detailSeq = this.detailReqSeq + 1;
          await this.loadTaskDetail(taskId, refreshTarget);
        }
      } catch (error: unknown) {
        if (detailSeq === null) {
          if (targetBoardKey === this.activeKey()) {
            this._error.set(TasksStore.refreshFailedMessage(error));
          }
        } else if (detailSeq === this.detailReqSeq) {
          this.setDetailError(TasksStore.refreshFailedMessage(error));
        }
      }
    }
    return data;
  }

  /**
   * The sentence shown when a write succeeded but the re-read that follows it
   * did not. Deliberately distinguishable from every write-failure message: it
   * states the change is saved FIRST, then that the view is stale, then the one
   * action that fixes it.
   */
  private static refreshFailedMessage(error: unknown): string {
    const detail = error instanceof Error ? error.message : String(error);
    return `The change was saved, but the board could not be reloaded, so what you see may be out of date. Reindex or reopen the board to refresh. (${detail})`;
  }

  /**
   * Reload the board whenever the active Electron workspace changes. Mirrors the
   * `ThothStatusService` hook: the first emission only records the key (the
   * component's constructor already issues the initial `loadBoard()`), and every
   * subsequent change repaints from cache (if present) and revalidates.
   */
  private setupWorkspaceSwitch(): void {
    // Seed the baseline synchronously with the key the component's initial
    // `loadBoard()` uses. If the workspace changes before the effect's first
    // flush, `prev !== key` there and we treat it as a real switch (fetch)
    // rather than silently recording the new key without loading it (Issue 7).
    this.lastWorkspaceKey = this.activeKey();
    effect(() => {
      const key = this.activeKey();
      const prev = this.lastWorkspaceKey;
      this.lastWorkspaceKey = key;
      if (prev === key) return;
      untracked(() => this.onWorkspaceSwitch(key));
    });
  }

  /**
   * Paint the target workspace's board immediately (from cache when we have it,
   * otherwise an empty/loading state) and revalidate in the background. Task ids
   * are per-workspace, so the open detail is cleared on switch.
   */
  private onWorkspaceSwitch(key: string): void {
    // A plan or scan belongs to the workspace it was made in; an apply in
    // flight keeps its session so its outcome is still reported.
    if (this._hygiene()?.phase !== 'applying') {
      this.hygieneSession++;
      this._hygiene.set(null);
    }
    this.closeTask();
    this._error.set(null);
    // The refusal belonged to the workspace we just left. Dropping it here is
    // what re-arms the visibility reconcile on the way back in, and it is the
    // reason opening a folder needs no manual refresh: `workspaceInfo` moves,
    // this runs, and the fetch below asks the host again from a clean slate.
    this._noWorkspace.set(false);
    // Task ids are per-workspace folder names, so a selection carried across a
    // switch would name tasks in the workspace the user just left — and the
    // bulk bar would offer to write them. This is the one place the selection
    // is discarded without the user asking, and it is discarded because it has
    // stopped referring to anything on screen. The summary of the last run goes
    // with it for the same reason.
    this.clearSelection();
    this._bulkSummary.set(null);
    this._bulkRequest.set(null);
    // The scan status belongs to the workspace just left; a late answer for it
    // is dropped by the stamp bump. When the drawer is showing it, ask again
    // for the new workspace so the block does not sit on "never scanned".
    this.prScanSeq++;
    this._prScanPending.set(false);
    this._prScanStatus.set(null);
    this._prScanError.set(null);
    if (this.prScanWatched) void this.loadPrScanStatus();

    const cached = this.boardCache.get(key);
    if (cached) {
      this.applySlice(cached);
      // Stale-while-revalidate: repaint instantly, refresh silently.
      void this.refreshBoard(key, this.activeRoot());
    } else {
      this.resetVisibleForLoading();
      this._loading.set(true);
      void this.refreshBoard(key, this.activeRoot());
    }
  }

  /**
   * Single board fetch. Two guards decide whether a response may write state:
   *
   *  - `isLatest()` — the per-key monotonic {@link boardReqSeq}: only the newest
   *    in-flight fetch for `key` may write that key's cache slice or the visible
   *    board, so an older same-workspace response can never overwrite a fresher
   *    one already applied (Issue 4).
   *  - `isActive()` — the workspace `key` is still the visible one, so a response
   *    for a workspace the user switched away from can never paint the visible
   *    board (it still refreshes its own cache slice for a later switch-back).
   *
   * A response is one of THREE things, not two: loaded, refused, or failed.
   * See the `WORKSPACE_NOT_OPEN` branch below for why the refusal is not an
   * error and must not be painted as one.
   */
  private async fetchBoard(
    key: string,
    root: string | undefined,
    background = false,
  ): Promise<void> {
    const seq = (this.boardReqSeq.get(key) ?? 0) + 1;
    this.boardReqSeq.set(key, seq);
    const isLatest = (): boolean => this.boardReqSeq.get(key) === seq;
    const isActive = (): boolean => key === this.activeKey();
    try {
      const result = await this.rpc.call(
        'tasks:board',
        root !== undefined ? { workspaceRoot: root } : {},
      );
      if (!isLatest()) return;
      if (result.isSuccess() && result.data) {
        const slice = this.toSlice(result.data);
        this.cacheBoard(key, slice);
        if (isActive()) {
          this.applySlice(slice);
          if (!background) this._error.set(null);
          this._noWorkspace.set(false);
        }
      } else if (isActive()) {
        // `WORKSPACE_NOT_OPEN` is the one non-success that is not a failure.
        // The host answered correctly: the `tasks:*` namespace is scoped to an
        // open folder, and with none open there is no board — not now and not
        // on the next attempt. Recording it as a refusal instead of an error
        // does two things: the surface can say so in its own words instead of
        // showing a red banner, and the visibility reconcile stops asking (see
        // `setupVisibilityReconcile`).
        //
        // The code is matched EXACTLY. Every other outcome — a timeout, a scan
        // crash, a dropped message — is a real error the user must see, and
        // stays retryable on the next focus. Treating them all as "no
        // workspace" would hide a broken host behind a calm empty state.
        if (result.errorCode === 'WORKSPACE_NOT_OPEN') {
          this._noWorkspace.set(true);
          if (!background) this._error.set(null);
        } else {
          this._noWorkspace.set(false);
          if (!background) {
            this.detailErrorMessage = null;
            this._error.set(result.error ?? 'Failed to load tasks');
          }
        }
      }
    } finally {
      if (isLatest() && isActive()) {
        this._loading.set(false);
        this._loaded.set(true);
      }
    }
  }

  /**
   * Write a board slice into the LRU cache. Re-inserts the key so it becomes the
   * newest (most-recently-used) entry, then evicts the oldest non-active keys
   * until the map is back within {@link BOARD_CACHE_CAP}. The active workspace's
   * slice is never evicted — it backs the visible board.
   */
  private cacheBoard(key: string, slice: BoardSlice): void {
    this.boardCache.delete(key);
    this.boardCache.set(key, slice);
    if (this.boardCache.size <= TasksStore.BOARD_CACHE_CAP) return;
    const activeKey = this.activeKey();
    for (const candidate of this.boardCache.keys()) {
      if (this.boardCache.size <= TasksStore.BOARD_CACHE_CAP) break;
      if (candidate === activeKey) continue;
      this.boardCache.delete(candidate);
    }
  }

  /**
   * Client-side staleness safety net (no optimistic state — R5.7). If a
   * `tasks:changed` push is missed while the webview is backgrounded, the board
   * could sit stale indefinitely. Re-fetch the authoritative board whenever the
   * surface regains visibility/focus. Guarded so it never stacks, never fires
   * before the first load, and never fires with no surface mounted; back-to-back
   * `focus` + `visibilitychange` collapse to one refetch through
   * {@link refreshBoard}'s coalescing. Listeners are torn down with the root
   * injector.
   */
  private setupVisibilityReconcile(): void {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      return;
    }

    let wasInDetail = false;
    effect(() => {
      const inDetail = this.detailPageVisible();
      if (wasInDetail && !inDetail) {
        untracked(() => this.reconcileVisibleBoard(true));
      }
      wasInDetail = inDetail;
    });

    const reconcile = (): void => this.reconcileVisibleBoard();
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') reconcile();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', reconcile);
    this.destroyRef.onDestroy(() => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', reconcile);
      this.stopBoardReconcileTimer();
    });
  }

  /** Refresh sibling metadata even when the visible surface stays focused. */
  private reconcileVisibleBoard(background = false): void {
    if (!this.surfaceOpen || this.detailPageVisible() || document.visibilityState === 'hidden') {
      return;
    }
    if (!this._loaded() || this._loading()) return;
    // A workspace change retries a host refusal. Bulk completion reloads the
    // affected boards after the writes, so skip scans while a run is active.
    if (this._noWorkspace() || this._bulk() !== null) return;
    const key = this.activeKey();
    if (this.boardInFlight.has(key)) return;
    if (background) {
      // degradation-audit: optional-capability - a background reconcile failure is retried on the next tick.
      void this.trackFetch(key, this.activeRoot(), true).catch(() => undefined);
    } else {
      void this.refreshBoard(key, this.activeRoot());
    }
  }

  private async refreshActiveFromPush(
    names: readonly string[] | null = null,
  ): Promise<void> {
    const key = this.activeKey();
    const seq = ++this.pushRefreshSeq;
    const isNewest = (): boolean => seq === this.pushRefreshSeq;
    try {
      await this.refreshChanged(key, this.activeRoot(), names);
      if (!isNewest() || key !== this.activeKey()) return;
      const selected = this._selectedTaskId();
      if (selected === null) return;
      const openDetail = this._openDetailTarget();
      const boundTarget =
        openDetail !== null && openDetail.taskId === selected
          ? openDetail.target
          : this.captureBoardTarget(selected);
      await this.refreshDetailPreservingReader(selected, boundTarget, isNewest);
    } catch (error: unknown) {
      // Callers fire this with `void`; surface a transport failure on the
      // board error slot, as a failed board load does, instead of rejecting.
      if (isNewest()) {
        const detail = error instanceof Error ? error.message : String(error);
        this.detailErrorMessage = null;
        this._error.set(`Failed to refresh tasks (${detail})`);
      }
    } finally {
      // The newest call owns the target: whatever happened, it is spent.
      if (isNewest()) this.pendingRestore = null;
    }
  }

  private async refreshDetailPreservingReader(
    selected: string,
    boundTarget: TaskCheckoutTarget,
    isNewest: () => boolean,
  ): Promise<void> {
    // Re-reading the task resets the reader and the browser. Remember what
    // the user had open AFTER the (slow) board scan, so a document opened
    // during it is the one kept, and with no await before `openTask`. An
    // overlapping push that already remembered a target for this task
    // keeps it: pushes in a burst share one board fetch, and by the time a
    // later one resumes, the first one's re-read has emptied the reader.
    if (this.pendingRestore?.taskId !== selected) {
      this.pendingRestore = {
        taskId: selected,
        file: this.folder.openFile(),
        directory: this.folder.directory(),
      };
    }
    const detailSeq = this.detailReqSeq + 1;
    await this.openTaskWithTarget(selected, boundTarget);
    // Only the newest push restores; an older one leaves the target pending.
    if (!isNewest() || detailSeq !== this.detailReqSeq) return;
    const target = this.pendingRestore;
    this.pendingRestore = null;
    if (
      target === null ||
      target.taskId !== selected ||
      this._selectedTaskId() !== selected ||
      this._taskDetail() === null
    ) {
      return;
    }
    // Restore re-read from disk, so a change on disk refreshes the open
    // document instead of closing it. Only into an untouched reader: a file
    // or directory the user opened while the task re-read is newer. This
    // goes to the folder store directly, NOT through `readFolderFile` /
    // `openFolderDirectory`, which treat the call as the user's choice.
    const { file, directory } = target;
    await Promise.all([
      directory === '' || this.folder.directory() !== ''
        ? Promise.resolve()
        : this.folder.openDirectory(directory),
      file === null || this.folder.openFile() !== null
        ? Promise.resolve()
        : this.folder.readFile(file),
    ]);
  }

  /** Snapshot RPC board data into a cache slice (all six keys guaranteed). */
  private toSlice(data: TasksBoardResult): BoardSlice {
    const normalized = emptyColumns();
    const openIds = new Set<string>();
    for (const status of TASK_STATUSES) {
      normalized[status] = (data.columns[status] ?? []).map(withRelationArrays);
      for (const task of normalized[status]) openIds.add(task.id);
    }
    // Sibling rows (0f.1) join their status column after the open rows. An
    // older host omits `siblings`: that is "no siblings". An id the open root
    // also holds stays the open row (0f.2), so a sibling never duplicates it.
    const siblings: unknown = data.siblings;
    if (Array.isArray(siblings)) {
      for (const row of siblings) {
        if (!isRoutableSiblingRow(row) || openIds.has(row.id)) continue;
        openIds.add(row.id);
        normalized[row.status].push(withRelationArrays(row));
      }
    }
    const excluded = readExcludedFolders(data);
    return {
      columns: normalized,
      excluded,
      // Prefer the host's own total, but never report fewer than the names we
      // actually received — the drawer must not claim "3 excluded" over 12 rows.
      excludedCount: Math.max(data.excludedCount, excluded.length),
      specsDirExists: data.specsDirExists,
    };
  }

  /** Paint a cached/fresh slice onto the visible board signals. */
  private applySlice(slice: BoardSlice): void {
    this._columns.set(slice.columns);
    this._excludedFolders.set(slice.excluded);
    this._excludedCount.set(slice.excludedCount);
    this._specsDirExists.set(slice.specsDirExists);
    this._loaded.set(true);
    this.pruneSelection(slice.columns);
    this.pruneRestoreReceipts(slice.columns);
  }

  /**
   * Drop pending-merge restore receipts (and unconfirmed retry ids) for the
   * active workspace on every board load whenever the board no longer shows
   * the open-root task as archived (restore branch merged, task edited, or
   * task removed).
   */
  private pruneRestoreReceipts(
    columns: Record<TaskStatus, TaskSpecSummary[]>,
  ): void {
    const current = this._restoreReceipts();
    if (current.size === 0 && this.pendingRestoreRequestIds.size === 0) return;
    const activeRoot = this.activeRoot();
    const archivedKeys = new Set<string>();
    for (const status of TASK_STATUSES) {
      for (const task of columns[status]) {
        if (task.worktree === undefined && task.archived === true) {
          archivedKeys.add(this.restoreKey(activeRoot, task.id));
        }
      }
    }
    if (current.size > 0) {
      let next: Map<string, TaskRestoreReceipt> | null = null;
      for (const [key, receipt] of current) {
        if (
          sameOptionalRoot(receipt.workspaceRoot, activeRoot) &&
          !archivedKeys.has(key)
        ) {
          next ??= new Map(current);
          next.delete(key);
        }
      }
      if (next !== null) {
        this._restoreReceipts.set(next);
      }
    }
    if (this.pendingRestoreRequestIds.size > 0) {
      const rootPrefix = `${activeRoot ? normalizeRootKey(activeRoot) : ''}\0`;
      for (const key of this.pendingRestoreRequestIds.keys()) {
        if (key.startsWith(rootPrefix) && !archivedKeys.has(key)) {
          this.pendingRestoreRequestIds.delete(key);
        }
      }
    }
  }

  /**
   * Drop selected ids the newly-painted board no longer holds.
   *
   * A task can leave the index between selection and the next load — deleted,
   * renamed, or newly excluded by the scanner. It is NOT the same case as a
   * task the filter is hiding, which stays selected on purpose and is counted
   * by {@link hiddenSelectionCount}: a hidden task still exists and a bulk
   * write would still land on it, whereas this one has nothing left to write
   * to. Keeping it would leave the bar stating a count that can never be acted
   * on and can never be corrected except by clearing everything.
   *
   * Allocation-free on the normal path: the board reloads on every write and
   * the overwhelming majority of reloads change nothing about membership, so a
   * new `Set` is only built when something actually left.
   */
  private pruneSelection(columns: Record<TaskStatus, TaskSpecSummary[]>): void {
    const selection = this._selection();
    if (selection.size === 0) return;

    const present = new Set<string>();
    for (const status of TASK_STATUSES) {
      for (const task of columns[status]) present.add(task.id);
    }

    let dropped = false;
    for (const id of selection) {
      if (!present.has(id)) {
        dropped = true;
        break;
      }
    }
    if (!dropped) return;

    const next = new Set<string>();
    for (const id of selection) {
      if (present.has(id)) next.add(id);
    }
    this._selection.set(next);

    const anchor = this._selectionAnchor();
    if (anchor !== null && !present.has(anchor)) {
      this._selectionAnchor.set(null);
    }
  }

  /** Reset the visible board to the first-visit empty/loading baseline. */
  private resetVisibleForLoading(): void {
    this._columns.set(emptyColumns());
    this._excludedFolders.set([]);
    this._excludedCount.set(0);
    this._specsDirExists.set(true);
    this._loaded.set(false);
  }
}
