/**
 * Doctor batch (task hygiene) RPC contract — TASK_2026_2412 0c + X1.
 *
 * One plan/apply/undo surface. P3 fills it with carrier repairs and
 * adoptions; P4 adds retirement rows (`merged`/`superseded`/`artifacts`).
 * Edits never land in the open checkout: they are committed on a new branch
 * `chore/task-hygiene-<stamp>` in its own worktree (decision 15).
 *
 * Methods: `tasks:hygienePlan`, `tasks:hygieneApply`, `tasks:hygieneUndo`,
 * `tasks:hygieneDiff`. Push: `tasks:hygieneProgress`.
 */
import { z } from 'zod';
import type { TaskStatus } from '../task-spec.types';

export type DoctorBatchRowKind =
  'repair' | 'adopt' | 'merged' | 'superseded' | 'artifacts';

/** Carrier defects a `repair` row fixes. */
export type DoctorBatchCarrierDefect =
  | 'bom'
  | 'no-frontmatter'
  | 'status-alias'
  | 'status-in-body'
  | 'status-missing'
  | 'title-missing';

/** Why a row is proposed. P4 adds the retirement variants. */
export type DoctorBatchEvidence =
  | {
      kind: 'carrier-defects';
      defects: DoctorBatchCarrierDefect[];
      /** Status as declared before the repair, verbatim; null when none. */
      declaredStatus: string | null;
    }
  | {
      kind: 'adoption';
      inferredStatus: TaskStatus;
      /** Artifact file names the status was inferred from; empty ⇒ `backlog`. */
      inferredFrom: string[];
    }
  | {
      kind: 'merged';
      strength: 'strong' | 'weak';
      shortSha: string;
      date: string;
      subject: string;
      prNumber: number | null;
    }
  | {
      kind: 'superseded';
      supersededBy: string;
      supersededByTitle: string;
      relation: 'duplicates' | 'relates_to';
    }
  | {
      kind: 'artifacts';
      artifacts: string[];
    };

export interface DoctorBatchRow {
  /** Stable within one plan: `<kind>:<folderName>`. */
  id: string;
  kind: DoctorBatchRowKind;
  /** The folder name (the task id). */
  taskId: string;
  title: string;
  evidence: DoctorBatchEvidence;
  /** Explicit successor when a merged row also has successor evidence. */
  supersededBy?: string;
  /** One token per change, e.g. `strip BOM`, `status: completed → done`. */
  changes: string[];
  /** The row moves the task into `done` or `cancelled`. */
  becomesTerminal: boolean;
  /** Repairs and adoptions: true. Retirement rows (P4): false. */
  defaultSelected: boolean;
  /** Exact carrier text written (repair/adopt); null for retirement rows. */
  proposedText: string | null;
  /** Days since the carrier's `updated`/`created`, 0 when unknown. */
  ageDays: number;
}

/** Effective links for the confirmed selection. Null means the chain is cyclic or contains an unverified edge. */
export function retirementSuccessors(
  rows: readonly DoctorBatchRow[],
  invalidEdges: ReadonlySet<string> = new Set(),
): Map<string, string | null> {
  const links = new Map<string, string>();
  for (const row of rows) {
    if (!isDoctorBatchRetirementKind(row.kind)) continue;
    const successor =
      row.evidence.kind === 'superseded'
        ? row.evidence.supersededBy
        : row.supersededBy;
    // A selected retirement without an outgoing edge remains a durable destination.
    if (successor) links.set(row.taskId, successor);
  }
  const resolved = new Map<string, string | null>();
  for (const origin of links.keys()) {
    if (resolved.has(origin)) continue;
    const visited = new Set<string>();
    let current = origin;
    while (
      links.has(current) &&
      !resolved.has(current) &&
      !visited.has(current)
    ) {
      visited.add(current);
      const next = links.get(current);
      if (!next || invalidEdges.has(current)) break;
      current = next;
    }
    const survivor = links.has(current)
      ? (resolved.get(current) ?? null)
      : current;
    for (const id of visited) resolved.set(id, survivor);
  }
  return resolved;
}

export interface DoctorBatchPlan {
  planId: string;
  /** Base branch the hygiene branch starts from, e.g. `main`. */
  base: string;
  baseSha: string;
  /** Commits of base history read for evidence (0 until P4 retirement rows). */
  commitsRead: number;
  openTasksChecked: number;
  rows: DoctorBatchRow[];
  /** The specs root the edits apply to, inside the hygiene worktree. */
  targetRoot: string;
  targetBranch: string;
  targetWorktree: string;
  /** Close-out runs the default selection would start once merged (X1.1). */
  plannedCloseOutRuns: number;
  queueCap: number;
  /** False when the close-out hook is disabled (then `plannedCloseOutRuns` is 0). */
  closeOutHookEnabled: boolean;
}

export type DoctorBatchSkipReason =
  'changed-since-preview' | 'not-on-base' | 'queue-cap' | 'unknown-row';

export interface DoctorBatchItemOutcome {
  rowId: string;
  taskId: string;
  kind: DoctorBatchRowKind;
  /** Skip reason, or a failure code such as `write-failed`, `commit-failed`, `rollback-refused`. */
  reason?: string;
  message?: string;
}

export interface DoctorBatchResult {
  /** The stamp `yyyyMMdd-HHmmss`; branch and worktree derive from it. */
  batchId: string;
  applied: DoctorBatchItemOutcome[];
  skipped: DoctorBatchItemOutcome[];
  failed: DoctorBatchItemOutcome[];
  deliveredAs: 'commit' | 'pr';
  /** Null when nothing was committed (the worktree and branch were rolled back). */
  commitSha: string | null;
  prNumber: number | null;
  prUrl: string | null;
  targetBranch: string;
  targetWorktree: string;
  /** Always 0 at apply time: runs start only when the branch merges (X1.2). */
  closeOutRunsStarted: number;
}

export type TasksHygieneErrorCode =
  | 'HYGIENE_UNAVAILABLE'
  | 'GIT_HISTORY_UNREADABLE'
  | 'SCAN_FAILED'
  | 'PLAN_NOT_FOUND'
  | 'PREPARE_FAILED'
  | 'COMMIT_FAILED'
  | 'BATCH_NOT_FOUND'
  | 'UNDO_UNAVAILABLE'
  | 'DISCARD_REFUSED'
  | 'DIFF_FAILED';

export interface TasksHygieneError {
  code: TasksHygieneErrorCode;
  message: string;
  /** For `DISCARD_REFUSED`: the guard that refused. */
  guard?: string;
}

export type TasksHygieneFailure = { ok: false; error: TasksHygieneError };

const workspaceRoot = z.string().min(1).optional();
const batchId = z.string().regex(/^\d{8}-\d{6}$/);

export const TasksHygienePlanParamsSchema = z
  .object({ workspaceRoot })
  .strict();
export const TasksHygieneApplyParamsSchema = z
  .object({
    workspaceRoot,
    planId: z.string().min(1).max(128),
    rowIds: z.array(z.string().min(1).max(512)).max(2000),
  })
  .strict();
export const TasksHygieneUndoParamsSchema = z
  .object({ workspaceRoot, batchId })
  .strict();
export const TasksHygieneDiffParamsSchema = z
  .object({ workspaceRoot, batchId })
  .strict();
/**
 * Restore one archived/retired task (TASK_2026_2412 0e.9): remove the archived
 * label and clear superseded_by. Status is only rewritten when the carrier is
 * currently cancelled (to the trailer's from-status, else backlog/inferred).
 */
export const TasksHygieneRestoreParamsSchema = z
  .object({
    workspaceRoot,
    taskId: z.string().min(1).max(128),
    /**
     * Optional client-generated operation id reused across transport-timeout
     * retries so the host can deduplicate without creating a second branch.
     */
    requestId: z.string().min(1).max(128).optional(),
  })
  .strict();

export type TasksHygienePlanParams = z.infer<
  typeof TasksHygienePlanParamsSchema
>;
export type TasksHygieneApplyParams = z.infer<
  typeof TasksHygieneApplyParamsSchema
>;
export type TasksHygieneUndoParams = z.infer<
  typeof TasksHygieneUndoParamsSchema
>;
export type TasksHygieneDiffParams = z.infer<
  typeof TasksHygieneDiffParamsSchema
>;
export type TasksHygieneRestoreParams = z.infer<
  typeof TasksHygieneRestoreParamsSchema
>;

export type TasksHygienePlanResult =
  { ok: true; plan: DoctorBatchPlan } | TasksHygieneFailure;
export type TasksHygieneApplyResult =
  { ok: true; result: DoctorBatchResult } | TasksHygieneFailure;
export type TasksHygieneUndoResult =
  { ok: true; batchId: string; commitSha: string } | TasksHygieneFailure;
export type TasksHygieneDiffResult =
  | {
      ok: true;
      files: Array<{ path: string; patch: string }>;
      truncated: boolean;
      /** Files of the commit are left out because this caller may not read them. */
      someFilesHidden?: true;
    }
  | TasksHygieneFailure;
export interface TasksHygieneRestoreSuccess {
  ok: true;
  taskId: string;
  status: TaskStatus;
  statusInferred: boolean;
  /** Hygiene branch carrying the restore commit (pending merge). */
  targetBranch: string;
  /** Worktree path where the restore branch is checked out. */
  targetWorktree: string;
  /** Full SHA of the restore commit on `targetBranch`. */
  commitSha: string;
}

export type TasksHygieneRestoreResult =
  TasksHygieneRestoreSuccess | TasksHygieneFailure;

/**
 * Whether a doctor batch row kind is a retirement action (`merged`,
 * `superseded`, `artifacts`). A retirement row that moves a task to
 * `cancelled` also applies a retirement mark (`archived` / `superseded_by`),
 * so task-end journaling records `no_run_reason = 'retired'` and starts zero
 * close-out runs (X1).
 */
export function isDoctorBatchRetirementKind(kind: DoctorBatchRowKind): boolean {
  return kind === 'merged' || kind === 'superseded' || kind === 'artifacts';
}

/**
 * Whether applying `row` produces a close-out run when the close-out hook is
 * enabled: only non-retirement rows that enter a terminal status (`done` or
 * `cancelled`). Retired cancellations journal `retired` instead of starting a
 * close-out run.
 */
export function rowStartsCloseOutRun(
  row: Pick<DoctorBatchRow, 'kind' | 'becomesTerminal'>,
): boolean {
  return row.becomesTerminal && !isDoctorBatchRetirementKind(row.kind);
}

/**
 * Shared terminal-transition, close-out admission, and `queueCap` deferral
 * breakdown for a selection of doctor batch rows (X1.1 / X1.2).
 */
export interface DoctorBatchCloseOutBreakdown {
  /** Selected rows that move a task into a terminal status (`done` or `cancelled`). */
  readonly terminalRowIds: readonly string[];
  /** Selected terminal rows whose task-end journals `retired` (0 close-out runs). */
  readonly retiredTerminalRowIds: readonly string[];
  /** Selected non-retired terminal rows that admit a close-out run (capped by `queueCap`). */
  readonly admittedRunRowIds: readonly string[];
  /** Selected non-retired terminal rows deferred to a later batch by `queueCap`. */
  readonly deferredRunRowIds: readonly string[];
  /** Rows written in this batch (selected minus deferred). */
  readonly applicableCount: number;
}

/**
 * Compute terminal transitions, actual close-out admissions, and `queueCap`
 * deferrals for a selection of doctor batch rows (X1.1 / X1.2).
 *
 * Shared across backend plan/apply, store progress estimation, and the
 * confirmation dialog so preview counts, apply chunking, and progress totals
 * never diverge. Deferred rows follow the host's oldest-first rule (`ageDays`
 * descending, then `taskId` ascending).
 */
export function computeDoctorBatchCloseOut(
  selectedRows: readonly Pick<
    DoctorBatchRow,
    'id' | 'kind' | 'taskId' | 'becomesTerminal' | 'ageDays'
  >[],
  policy: { readonly closeOutHookEnabled: boolean; readonly queueCap: number },
): DoctorBatchCloseOutBreakdown {
  const terminalRowIds: string[] = [];
  const retiredTerminalRowIds: string[] = [];
  const runCandidates: Pick<
    DoctorBatchRow,
    'id' | 'kind' | 'taskId' | 'becomesTerminal' | 'ageDays'
  >[] = [];

  for (const row of selectedRows) {
    if (!row.becomesTerminal) continue;
    terminalRowIds.push(row.id);
    if (rowStartsCloseOutRun(row)) {
      runCandidates.push(row);
    } else {
      retiredTerminalRowIds.push(row.id);
    }
  }

  if (!policy.closeOutHookEnabled) {
    return {
      terminalRowIds,
      retiredTerminalRowIds,
      admittedRunRowIds: [],
      deferredRunRowIds: [],
      applicableCount: selectedRows.length,
    };
  }

  const cap = Math.max(0, policy.queueCap);
  const ordered = [...runCandidates].sort(
    (a, b) =>
      (b.ageDays ?? 0) - (a.ageDays ?? 0) ||
      (a.taskId ?? a.id).localeCompare(b.taskId ?? b.id),
  );
  const admittedRunRowIds = ordered.slice(0, cap).map((row) => row.id);
  const deferredRunRowIds = ordered.slice(cap).map((row) => row.id);

  return {
    terminalRowIds,
    retiredTerminalRowIds,
    admittedRunRowIds,
    deferredRunRowIds,
    applicableCount: selectedRows.length - deferredRunRowIds.length,
  };
}

/** Payload of the `tasks:hygieneProgress` webview push. */
export interface TasksHygieneProgressEvent {
  batchId: string;
  done: number;
  total: number;
}

export const TASKS_HYGIENE_PROGRESS_MESSAGE_TYPE = 'tasks:hygieneProgress';
