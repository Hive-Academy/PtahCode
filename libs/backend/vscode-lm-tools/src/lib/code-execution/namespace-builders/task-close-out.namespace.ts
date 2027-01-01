import { realpathSync } from 'node:fs';
import { normalize } from 'node:path';
import type { PhaseTableState } from '@ptah-extension/shared';
import type { TaskDoctorService } from '@ptah-extension/task-specs';
import type { TaskSpecIndexLike } from './tasks-namespace.builder';

// Keep manual eligibility aligned with the automatic scan in task-pr-reconcile-scan.ts.
const CLOSE_OUT_STATUSES: ReadonlySet<string> = new Set([
  'in_progress',
  'in_review',
  'done',
]);

export interface CloseOutSessionsLike {
  readonly state: string;
  readonly reason: string | null;
  readonly closed: readonly string[];
  readonly deferred: readonly string[];
  readonly skipped: readonly {
    readonly sessionId: string;
    readonly reason: string;
  }[];
}

export interface CloseOutRunLike {
  readonly runId: string;
  readonly taskId: string;
  readonly mainRoot: string;
  readonly identityConflict?: {
    readonly fields: readonly {
      field: string;
      stored: string;
      incoming: string;
    }[];
    readonly observedAt: number;
  } | null;
  readonly steps: readonly {
    readonly step: string;
    readonly state: string;
    readonly reason: string | null;
    readonly attempts: number;
    readonly waits: number;
    readonly detail: string | null;
  }[];
  readonly sessions?: CloseOutSessionsLike;
}

type CloseOutStartLike =
  | { readonly kind: 'run'; readonly record: CloseOutRunLike }
  | {
      readonly kind: 'conflict';
      readonly record: CloseOutRunLike;
      readonly fields: readonly ('prUrl' | 'mainRoot')[];
    };

export interface TaskCloseOutServiceLike {
  start(
    input: {
      repoId: string;
      taskId: string;
      prNumber: number;
      prUrl: string;
      mainRoot: string;
      worktreePath: string;
      branch: string;
      merged: true;
      sessionIds: string[];
      /** `false` when the confirmed branch belongs to no recorded link with a worktree. */
      linked: boolean;
      autoRemoveMergedWorktreeAndBranch: boolean;
      autoCloseSessions?: boolean;
    },
    manual?: boolean,
  ): CloseOutStartLike;
  status(runId: string): CloseOutRunLike | null;
  cleanupCompleted(
    runId: string,
    allowRemoval: boolean,
  ): Promise<CloseOutRunLike | null>;
}

export interface TaskCloseOutDeps {
  taskDoctor?: Pick<TaskDoctorService, 'proposeTaskRepair'>;
  getCloseOutService?: () => TaskCloseOutServiceLike | undefined;
  getIndex: () => TaskSpecIndexLike | undefined;
  getWorkspaceRoot: () => string;
  getRepoId?: () => string | null;
  getLinks?: (
    root: string,
    taskId: string,
  ) => readonly { sessionId: string; worktreePath?: string; branch?: string }[];
  getPrStatus?: (
    root: string,
    branch: string,
  ) => Promise<{
    kind: string;
    number?: number;
    url?: string;
    readonly lookupFailed?: boolean;
  }>;
  /** The phase table state of the task's `context.md` under `root`. */
  readPhaseState(root: string, taskId: string): Promise<PhaseTableState>;
  allowRemoval?: () => boolean;
  autoCloseSessions?: () => boolean;
  logger?: { error(message: string, error: Error): void };
}

export interface TaskCloseOutNamespace {
  closeOut(input: {
    taskId: string;
    workspaceRoot: string;
    /**
     * The live link branch is tried first. If it has no confirmed merged PR
     * or no live link exists, this branch is a fallback except for in_progress tasks.
     */
    branch?: string;
    /** Optional cross-check against the resolved PR's own number. */
    prNumber?: number;
  }): Promise<object>;
  closeOutStatus(input: { runId: string }): Promise<object>;
  cleanupCompleted(input: {
    runId: string;
    taskId: string;
    workspaceRoot: string;
  }): Promise<object>;
}

export function buildTaskCloseOutNamespace(
  deps: TaskCloseOutDeps,
): TaskCloseOutNamespace {
  const outcome = (run: CloseOutRunLike, stepName: string): object => {
    const step = run.steps.find((item) => item.step === stepName);
    const state =
      step?.state === 'ok'
        ? 'succeeded'
        : step?.state === 'refused'
          ? 'blocked'
          : (step?.state ?? 'pending');
    return {
      state,
      reason: step?.reason ?? null,
      detail: step?.detail ?? null,
      retryable: state === 'failed' || state === 'blocked',
    };
  };
  const canonical = (path: string): string => {
    const value = normalize(realpathSync(path));
    return process.platform === 'win32' ? value.toLowerCase() : value;
  };
  const rootAllowed = (root: string): boolean => {
    try {
      return canonical(root) === canonical(deps.getWorkspaceRoot());
    } catch (error: unknown) {
      deps.logger?.error(
        '[task-close-out] workspace validation failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      return false;
    }
  };
  const unavailable = {
    status: 'unavailable',
    reason: 'Task close-out is unavailable on this host.',
  };
  const proposeRepair = async (root: string, taskId: string) => {
    try {
      return await deps.taskDoctor?.proposeTaskRepair(root, taskId);
    } catch (error: unknown) {
      deps.logger?.error(
        '[task-close-out] could not propose a carrier repair',
        error instanceof Error ? error : new Error(String(error)),
      );
      return null;
    }
  };
  const readPhaseState = async (
    root: string,
    taskId: string,
  ): Promise<PhaseTableState> => {
    try {
      return await deps.readPhaseState(root, taskId);
    } catch (error: unknown) {
      deps.logger?.error(
        '[task-close-out] could not read the phase table',
        error instanceof Error ? error : new Error(String(error)),
      );
      return 'unreadable';
    }
  };
  const failed = {
    status: 'retryable-failure',
    reason: 'Task close-out is temporarily unavailable.',
  };
  // Not a real worktree: used only as the stored worktreePath for an
  // evidence-only (unlinked) run, which dispose skips before ever probing it.
  const UNLINKED_WORKTREE_PATH = '(no linked worktree)';
  return {
    async closeOut({
      taskId,
      workspaceRoot,
      branch: explicitBranch,
      prNumber: expectedPrNumber,
    }) {
      const service = deps.getCloseOutService?.();
      if (!service) return unavailable;
      if (!rootAllowed(workspaceRoot))
        return {
          status: 'refused',
          reason: 'workspaceRoot must be the open workspace root.',
        };
      try {
        const index = deps.getIndex();
        if (!index) return unavailable;
        await index.ensureStarted(workspaceRoot);
        const task = await index.getDetail(workspaceRoot, taskId);
        if (
          !task ||
          !CLOSE_OUT_STATUSES.has(task.status) ||
          !task.frontmatterValid
        ) {
          const repairProposal = task?.frontmatterValid
            ? null
            : await proposeRepair(workspaceRoot, taskId);
          return {
            status: 'refused',
            reason: 'Task must be valid and in progress, in review or done.',
            ...(repairProposal && { repairProposal }),
          };
        }
        // A merged PR does not end a task with an open or unreadable phase table.
        const phaseRefusal = async (): Promise<object | null> => {
          const phases = await readPhaseState(workspaceRoot, taskId);
          if (phases === 'open')
            return {
              status: 'refused',
              reason: 'open-phases',
              message: `The phase table in context.md of ${taskId} has a row that is not merged, cancelled or dropped. Mark each row merged, cancelled or dropped in the change that merges its PR, then call close-out again. There is no override.`,
            };
          if (phases === 'unreadable')
            return {
              status: 'refused',
              reason: 'phases-unreadable',
              message: `The phase table in context.md of ${taskId} is malformed or context.md could not be read. Fix the table (form: | Phase | PR | State | Batches |). There is no override.`,
            };
          return null;
        };
        const heldBefore = await phaseRefusal();
        if (heldBefore) return heldBefore;
        const repoId = deps.getRepoId?.();
        if (!repoId)
          return {
            status: 'retryable-failure',
            reason: 'Repository identity is unavailable.',
          };
        const links = deps.getLinks?.(workspaceRoot, taskId) ?? [];
        // Use the newest live link, as the automatic PR reconciliation scan does.
        const liveLink = [...links]
          .reverse()
          .find((link) => link.worktreePath && link.branch);
        if (!liveLink && task.status === 'in_progress')
          return {
            status: 'refused',
            reason:
              'Without a session link, the task must be in review or done.',
          };
        const branches: string[] = [];
        if (liveLink?.branch) branches.push(liveLink.branch);
        const linkBranch = liveLink?.branch?.trim();
        const callerBranch = explicitBranch?.trim();
        // Only the host-recorded branch can close an in-progress task because it identifies the active work.
        if (
          callerBranch &&
          callerBranch !== linkBranch &&
          task.status !== 'in_progress'
        )
          branches.push(callerBranch);
        if (branches.length === 0)
          return {
            status: 'refused',
            reason: 'No linked task worktree and branch.',
          };
        let confirmedPr:
          { branch: string; number: number; url: string } | undefined;
        for (const branch of branches) {
          const pr = await deps.getPrStatus?.(workspaceRoot, branch);
          // Honor lookupFailed to match the automatic scan in task-pr-reconcile-scan.ts.
          if (pr?.kind === 'unknown' && pr.lookupFailed === true) return failed;
          if (pr?.kind === 'merged' && pr.number && pr.url) {
            confirmedPr = { branch, number: pr.number, url: pr.url };
            break;
          }
        }
        if (!confirmedPr)
          return {
            status: 'refused',
            reason: 'A merged PR could not be confirmed.',
          };
        const { branch, number: prNumber, url: prUrl } = confirmedPr;
        if (expectedPrNumber !== undefined && prNumber !== expectedPrNumber)
          return { status: 'refused', reason: 'pr-number-mismatch' };
        // Search newest first, matching live-link selection and the automatic scan.
        const worktreePath = [...links]
          .reverse()
          .find(
            (link) => link.branch === branch && link.worktreePath,
          )?.worktreePath;
        const linked = Boolean(worktreePath);
        const autoCloseSessions = deps.autoCloseSessions?.() === true;
        // The PR lookup above awaits; read the table once more before the run starts.
        const heldAfter = await phaseRefusal();
        if (heldAfter) return heldAfter;
        const result = service.start(
          {
            repoId,
            taskId,
            prNumber,
            prUrl,
            mainRoot: workspaceRoot,
            worktreePath: worktreePath || UNLINKED_WORKTREE_PATH,
            branch,
            merged: true,
            sessionIds: links.map((link) => link.sessionId),
            linked,
            // Nothing to remove on the evidence-only path; never honor the
            // user's auto-remove setting there regardless of its value.
            autoRemoveMergedWorktreeAndBranch:
              linked && deps.allowRemoval?.() === true,
            ...(autoCloseSessions ? { autoCloseSessions: true } : {}),
          },
          true,
        );
        const runId = result.record.runId;
        if (result.kind === 'conflict') {
          return {
            status: 'refused',
            reason: 'identity-conflict',
            runId,
            fields: result.fields,
          };
        }
        return { status: 'accepted', runId };
      } catch (error: unknown) {
        deps.logger?.error(
          '[task-close-out] start failed',
          error instanceof Error ? error : new Error(String(error)),
        );
        return failed;
      }
    },
    async closeOutStatus({ runId }) {
      const service = deps.getCloseOutService?.();
      if (!service) return unavailable;
      try {
        const run = service.status(runId);
        return run
          ? {
              status: 'found',
              runId: run.runId,
              identityConflict: run.identityConflict ?? null,
              outcomes: {
                memory: outcome(run, 'memory'),
                learning: outcome(run, 'learning'),
                worktree: outcome(run, 'worktree'),
                branch: outcome(run, 'branch'),
              },
              ...(run.sessions ? { sessions: run.sessions } : {}),
            }
          : { status: 'not-found' };
      } catch (error: unknown) {
        deps.logger?.error(
          '[task-close-out] status failed',
          error instanceof Error ? error : new Error(String(error)),
        );
        return failed;
      }
    },
    async cleanupCompleted({ runId, taskId, workspaceRoot }) {
      const service = deps.getCloseOutService?.();
      if (!service) return unavailable;
      if (!rootAllowed(workspaceRoot))
        return {
          status: 'refused',
          reason: 'workspaceRoot must be the open workspace root.',
        };
      try {
        const run = service.status(runId);
        if (
          !run ||
          run.taskId !== taskId ||
          canonical(run.mainRoot) !== canonical(workspaceRoot)
        )
          return {
            status: 'refused',
            reason: 'Run does not belong to this task and workspace.',
          };
        const updated = await service.cleanupCompleted(
          runId,
          deps.allowRemoval?.() === true,
        );
        const worktree = updated?.steps.find(
          (step) => step.step === 'worktree',
        );
        const branch = updated?.steps.find((step) => step.step === 'branch');
        const pending =
          worktree?.reason === 'pending-user-approval' ||
          branch?.reason === 'pending-user-approval';
        const refusal = [worktree, branch].find(
          (step) => step?.state === 'refused',
        );
        return {
          status: pending
            ? 'pending-user-approval'
            : refusal
              ? 'refused'
              : worktree?.state === 'failed' || branch?.state === 'failed'
                ? 'retryable-failure'
                : 'completed',
          ...(refusal && !pending ? { reason: refusal.reason } : {}),
          run: updated,
        };
      } catch (error: unknown) {
        deps.logger?.error(
          '[task-close-out] cleanup failed',
          error instanceof Error ? error : new Error(String(error)),
        );
        return failed;
      }
    },
  };
}
