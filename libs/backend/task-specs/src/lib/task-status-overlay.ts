import type { TaskMergedEvidence, TaskStatus } from '@ptah-extension/shared';
import {
  evidenceForTask,
  type GitEvidenceCommit,
  type GitTaskEvidence,
} from './git-evidence/git-evidence-classifier';

/** A host's durable knowledge of merged task PRs. */
export interface TaskStatusOverlay {
  /** Close-out store: tasks whose PR merge was recorded on this machine. */
  mergedTaskIds(workspaceRoot: string): ReadonlySet<string>;
  /**
   * Strong git merged evidence by upper-case task ID (TASK_2026_2412 0d).
   * Optional: a host without it falls back to the close-out set alone (0d.8).
   * Read entries only through {@link evidenceForTask}.
   */
  gitEvidence?(workspaceRoot: string): ReadonlyMap<string, GitTaskEvidence>;
}

/**
 * Which source says a task merged. `close-out` wins over `git` when both do,
 * because the close-out record is this machine's durable fact.
 */
export type MergeKnowledge = 'none' | 'close-out' | 'git';

/**
 * `close-out` keeps the original scope (`in_progress`/`in_review` → `done`).
 * `git` (strong evidence only) maps every non-terminal status → `done`
 * (plan D2, decisions row 13). Terminal statuses never change.
 */
export function effectiveTaskStatus(carrierStatus: TaskStatus, merge: MergeKnowledge): TaskStatus {
  if (merge === 'close-out') {
    return carrierStatus === 'in_progress' || carrierStatus === 'in_review' ? 'done' : carrierStatus;
  }
  if (merge === 'git') {
    return carrierStatus === 'done' || carrierStatus === 'cancelled' ? carrierStatus : 'done';
  }
  return carrierStatus;
}

/** The overlay's answer for one task. */
export function mergeKnowledgeOf(
  closeOut: ReadonlySet<string>,
  git: ReadonlyMap<string, GitTaskEvidence> | undefined,
  taskId: string,
): MergeKnowledge {
  if (closeOut.has(taskId)) return 'close-out';
  const evidence = git ? evidenceForTask(git, taskId) : undefined;
  return evidence?.verdict === 'merged' && evidence.strength === 'strong' ? 'git' : 'none';
}

/**
 * One overlay read for one task: the merge source and the git strong set it
 * was decided from. A caller that both caches and projects uses the same
 * observation for both, so a cached digest cannot pair one commit's metadata
 * with another commit's verdict.
 */
export interface MergeObservation {
  readonly merge: MergeKnowledge;
  readonly git?: ReadonlyMap<string, GitTaskEvidence>;
}

/** The commit that decided a `git` merge, else `null`: a cache-signature input. */
export function decidingCommit(observation: MergeObservation, taskId: string): GitEvidenceCommit | null {
  if (observation.merge !== 'git' || !observation.git) return null;
  return evidenceForTask(observation.git, taskId)?.mergedBy ?? null;
}

/** The `mergedEvidence` row field: set only when git evidence caused `done`. */
export function mergedEvidenceField(
  carrierStatus: TaskStatus,
  merge: MergeKnowledge,
  git: ReadonlyMap<string, GitTaskEvidence> | undefined,
  taskId: string,
): TaskMergedEvidence | undefined {
  if (merge !== 'git' || effectiveTaskStatus(carrierStatus, merge) === carrierStatus || !git) return undefined;
  const commit = evidenceForTask(git, taskId)?.mergedBy;
  if (!commit) return undefined;
  return { sha: commit.shortSha, date: commit.date, subject: commit.subject, prNumber: commit.prNumber };
}
