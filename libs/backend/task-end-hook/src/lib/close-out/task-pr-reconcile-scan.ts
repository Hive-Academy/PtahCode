import { normalizeWorkspaceRoot } from '@ptah-extension/platform-core';
import type { TaskPhaseReading } from '@ptah-extension/shared';
import type { CloseOutRunRecord } from '../persistence/task-end-store.interface';
import type { TaskCloseOutRequest } from './task-close-out.service';
import type {
  TaskPrReconcileResult,
  TaskPrReconcileTask,
} from './task-pr-reconciler.service';

export interface ReconcileScanDeps {
  listTasks(root: string): Promise<{
    readonly tasks: readonly {
      readonly id: string;
      readonly frontmatterValid: boolean;
      readonly status: string;
    }[];
  }>;
  /** Links ordered by creation time, oldest first. */
  listTaskLinks(
    root: string,
    taskId: string,
  ): readonly {
    readonly sessionId: string;
    readonly worktreePath?: string;
    readonly branch?: string;
  }[];
  resolveRepoId(root: string): Promise<string | null>;
  resolveMainRoot(root: string): Promise<string | null>;
  getCloseOutForTask(
    repoId: string,
    taskId: string,
    prNumber: number,
  ): CloseOutRunRecord | null;
  listIncompleteRuns(repoId: string): readonly CloseOutRunRecord[];
  isOptedIn(): boolean;
  isAutoCloseSessionsEnabled?(): boolean;
  scheduleContinuation(delayMs: number): void;
  /** What the phase tables say in the task's `context.md` under `root`. */
  readPhaseState(root: string, taskId: string): Promise<TaskPhaseReading>;
  /** `isHeld` is read again when a later poll finds the PR merged. */
  reconcile(
    input: TaskPrReconcileTask,
    hasCloseOut: (prNumber: number) => boolean,
    isHeld: () => Promise<boolean>,
  ): Promise<TaskPrReconcileResult>;
  resumeStored(
    run: CloseOutRunRecord,
    request: TaskCloseOutRequest,
  ): Promise<CloseOutRunRecord>;
  warnLearningWait(
    record: CloseOutRunRecord,
    request: TaskCloseOutRequest,
  ): void;
  logger: { warn(message: string, meta?: unknown): void };
}

export interface ReconcileScanSummary {
  readonly scanned: number;
  readonly resumed: number;
  readonly merged: number;
  readonly skipped: Readonly<Record<string, number>>;
  readonly failed: Readonly<Record<string, number>>;
}

const MAX_FAILURE_PAIRS = 20;
const MAX_LOGGED_TASKS = 20;
const CONTINUATION_DELAY_MS = 5 * 60_000;
/**
 * A held task is read again after this delay, so a table fixed by a `context.md`
 * edit alone (which may not raise an index change) releases it without a restart.
 */
export const HELD_RECHECK_DELAY_MS = 30 * 60_000;
/** The last logged list per root, so an unchanged list is logged once, not at every scan. */
const lastLogged = new Map<string, string>();

/** Forget what was logged. For specs only. */
export function resetScanLogMemory(): void {
  lastLogged.clear();
}

function logWhenChanged(
  deps: ReconcileScanDeps,
  root: string,
  kind: string,
  message: string,
  list: readonly unknown[],
  meta: Record<string, unknown>,
): void {
  const key = `${root}\0${kind}`;
  const text = JSON.stringify(list);
  if (!list.length) {
    lastLogged.delete(key);
    return;
  }
  if (lastLogged.get(key) === text) return;
  // Remember the list only after the line went out; a logger that throws or drops
  // the call must not suppress the next one.
  deps.logger.warn(message, meta);
  lastLogged.set(key, text);
}

function count(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

async function readPhases(
  deps: ReconcileScanDeps,
  root: string,
  taskId: string,
): Promise<TaskPhaseReading> {
  try {
    return await deps.readPhaseState(root, taskId);
  } catch {
    // degradation-audit: reported - fails closed: the scan counts the task as
    // phases-unreadable and logs its ID
    return { state: 'unreadable', unprotected: false };
  }
}

/** A merged PR does not end a task with an open or unreadable phase table. */
function heldState(reading: TaskPhaseReading): 'open' | 'unreadable' | null {
  const { state } = reading;
  return state === 'open' || state === 'unreadable' ? state : null;
}

export async function reconcileScanPass(
  deps: ReconcileScanDeps,
  root: string,
): Promise<ReconcileScanSummary> {
  const skipped: Record<string, number> = {};
  const failed: Record<string, number> = {};
  const held: { taskId: string; state: 'open' | 'unreadable' }[] = [];
  const unprotected: string[] = [];
  let resumed = 0;
  let merged = 0;
  let lookupFailed = false;
  const repoId = await deps.resolveRepoId(root);
  if (!repoId) return { scanned: 0, resumed, merged, skipped, failed };

  const incomplete = deps.listIncompleteRuns(repoId);
  const incompleteTaskIds = new Set(incomplete.map((run) => run.taskId));
  const { tasks } = await deps.listTasks(root);
  const carriers = new Map(tasks.map((row) => [row.id, row]));
  const taskIds = new Set([...incompleteTaskIds, ...carriers.keys()]);
  const mainRoot = normalizeWorkspaceRoot(
    (await deps.resolveMainRoot(root)) ?? root,
  );
  const autoRemoveMergedWorktreeAndBranch = deps.isOptedIn();

  const failure = (taskId: string, errorClass: string): void => {
    const key = `${taskId}:${errorClass}`;
    const pairCount =
      Object.keys(failed).length - Number(Object.hasOwn(failed, 'overflow'));
    count(
      failed,
      Object.hasOwn(failed, key) || pairCount < MAX_FAILURE_PAIRS
        ? key
        : 'overflow',
    );
  };

  // A run that already started is finished whatever its table says: the hold
  // applies where a run would start, not where one was stored.
  for (const stored of incomplete) {
    const { taskId } = stored;
    try {
      const request = {
        repoId: stored.repoId,
        taskId,
        mainRoot: stored.mainRoot,
        worktreePath: stored.worktreePath,
        branch: stored.branch,
        prNumber: stored.prNumber,
        prUrl: stored.prUrl,
        merged: true,
        sessionIds: deps
          .listTaskLinks(root, taskId)
          .map((link) => link.sessionId),
        autoRemoveMergedWorktreeAndBranch:
          stored.linked && autoRemoveMergedWorktreeAndBranch,
        ...(deps.isAutoCloseSessionsEnabled?.() === true
          ? { autoCloseSessions: true }
          : {}),
        bypassBackoff: true,
        // Carry forward the stored run's own linked flag: a resumed run may
        // be either an automatic (linked) or evidence-only (unlinked) run.
        linked: stored.linked,
      } satisfies TaskCloseOutRequest;
      const record = await deps.resumeStored(stored, request);
      resumed++;
      deps.warnLearningWait(record, request);
    } catch (error: unknown) {
      failure(taskId, error instanceof Error ? error.name : 'unknown');
    }
  }

  for (const [taskId, row] of carriers) {
    try {
      if (!row.frontmatterValid) {
        count(skipped, 'invalid-frontmatter');
        continue;
      }
      const { status } = row;
      if (
        status !== 'in_progress' &&
        status !== 'in_review' &&
        status !== 'done'
      ) {
        count(skipped, 'ineligible-status');
        continue;
      }
      const links = deps.listTaskLinks(root, taskId);
      const candidate = [...links]
        .reverse()
        .find((link) => link.worktreePath && link.branch);
      if (!candidate?.worktreePath || !candidate.branch) {
        count(
          skipped,
          links.some((link) => link.worktreePath)
            ? 'no-branch'
            : 'no-session-link',
        );
        continue;
      }
      const phases = await readPhases(deps, root, taskId);
      const phaseHold = heldState(phases);
      // A held task is not looked up, so the late enrichment of an already
      // recorded close-out (`recordMerge`) waits until the table is closed again.
      // Accepted: a stored run that is still incomplete is resumed above, and a
      // lookup per held task on every scan would cost more than it protects.
      if (phaseHold) {
        count(
          skipped,
          phaseHold === 'open' ? 'open-phases' : 'phases-unreadable',
        );
        if (held.length < MAX_LOGGED_TASKS)
          held.push({ taskId, state: phaseHold });
        continue;
      }
      if (
        status === 'in_progress' &&
        phases.state === 'none' &&
        phases.unprotected &&
        unprotected.length < MAX_LOGGED_TASKS
      )
        unprotected.push(taskId);
      const result = await deps.reconcile(
        {
          repoId,
          taskId,
          mainRoot,
          status,
          worktreePath: candidate.worktreePath,
          branch: candidate.branch,
          sessionIds: links.map((link) => link.sessionId),
          autoRemoveMergedWorktreeAndBranch,
        },
        (prNumber) =>
          deps.getCloseOutForTask(repoId, taskId, prNumber) !== null,
        async () => heldState(await readPhases(deps, root, taskId)) !== null,
      );
      if (result.kind === 'merged') merged++;
      if (result.kind === 'already-recorded')
        count(skipped, 'close-out-recorded');
      if (result.kind === 'unknown' && result.lookupFailed) {
        lookupFailed = true;
        failure(taskId, 'pr-lookup-failed');
      }
    } catch (error: unknown) {
      failure(taskId, error instanceof Error ? error.name : 'unknown');
    }
  }

  if (lookupFailed) deps.scheduleContinuation(CONTINUATION_DELAY_MS);
  if (held.length) deps.scheduleContinuation(HELD_RECHECK_DELAY_MS);
  logWhenChanged(
    deps,
    root,
    'held',
    '[task-pr-reconciler] tasks held back by phase rows',
    held,
    { held },
  );
  logWhenChanged(
    deps,
    root,
    'unprotected',
    '[task-pr-reconciler] phase table not in the phase form and not protected',
    unprotected,
    { taskIds: unprotected },
  );
  const summary = { scanned: taskIds.size, resumed, merged, skipped, failed };
  if (Object.keys(failed).length)
    deps.logger.warn('[task-pr-reconciler] scan failures', summary);
  return summary;
}
