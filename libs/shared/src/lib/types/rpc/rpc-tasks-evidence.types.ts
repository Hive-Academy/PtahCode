/**
 * `tasks:gitReconcileReport` — read-only git merged-evidence report
 * (TASK_2026_2412 Comp 6, acceptance 0b.1-0b.7).
 */
import type { TaskStatus } from '../task-spec.types';

/** `merged`: an implementation commit cites the ID; `indeterminate`: only status-sync/docs commits do. */
export type TaskGitEvidenceVerdict = 'merged' | 'indeterminate' | 'no-evidence';

/** `strong`: subject or merged-PR title cites the ID; `weak`: body mentions only. */
export type TaskGitEvidenceStrength = 'strong' | 'weak';

export interface TaskGitEvidenceCommit {
  shortSha: string;
  /** `YYYY-MM-DD`. */
  date: string;
  subject: string;
  prNumber: number | null;
  kind: 'implementation' | 'status-sync';
}

export type TaskGitEvidenceErrorCode =
  | 'NOT_A_REPOSITORY'
  | 'GIT_UNAVAILABLE'
  | 'NO_BASE_BRANCH'
  | 'GIT_FAILED'
  /**
   * Report only: `.ptah/specs/` or a carrier could not be read, so the entry
   * list would be incomplete. An absent or empty specs folder is not this error.
   */
  | 'CARRIERS_UNREADABLE';

export interface TaskGitEvidenceError {
  code: TaskGitEvidenceErrorCode;
  message: string;
}

export interface TasksGitReconcileReportParams {
  workspaceRoot?: string;
}

export interface TaskGitReconcileEntry {
  taskId: string;
  title: string;
  /** Raw `task.md` status; always non-terminal (`backlog`, `in_progress`, `in_review`, `blocked`). */
  carrierStatus: TaskStatus;
  verdict: TaskGitEvidenceVerdict;
  strength: TaskGitEvidenceStrength | null;
  /** Newest first, at most 5. Empty for `no-evidence`. */
  commits: TaskGitEvidenceCommit[];
}

export type TasksGitReconcileReportResult =
  | {
      ok: true;
      /** Default branch read, e.g. `origin/main`. */
      base: string;
      baseSha: string;
      commitsRead: number;
      entries: TaskGitReconcileEntry[];
      counts: Record<TaskGitEvidenceVerdict, number>;
    }
  | { ok: false; error: TaskGitEvidenceError };
