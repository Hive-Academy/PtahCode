/**
 * @ptah-extension/task-specs — public API.
 *
 * Owns the `.ptah/specs/TASK_YYYY_NNN/task.md` frontmatter contract: pure
 * parse/serialize, folder scan, deterministic registry generation, and task
 * writes. Files are the source of truth; the SQLite derived index + watcher
 * (Batch B) rides on top. Depends only on `shared`, `platform-core` (ports),
 * `vscode-core` (Logger), and `persistence-sqlite` — never adapters, never
 * agent-sdk, never frontend.
 */

export { resolveTaskCarrier, taskCarrierError } from './lib/task-carrier';
export type { ContainedTaskReadOptions } from './lib/contained-task-folder';

// Pure parser / writer (frontmatter).
export {
  parseTaskFile,
  updateFrontmatter,
  TaskFrontmatterSchema,
  type TaskFrontmatter,
  type ParseTaskFileResult,
  type UpdateFrontmatterOptions,
} from './lib/task-frontmatter';

// Pure helpers.
export { allocateTaskId } from './lib/id-allocator';
export { randomIdSuffix, TASK_ID_SUFFIX_RE } from './lib/id-suffix';
export {
  readTaskPhaseReading,
  readTaskPhaseState,
} from './lib/task-phase-state';
export { normalizeWorkspaceRoot } from './lib/normalize-workspace-root';
export { canonicalPath, pathIdentity } from './lib/canonical-path';
export {
  effectiveTaskStatus,
  mergeKnowledgeOf,
  type MergeKnowledge,
  type MergeObservation,
  type TaskStatusOverlay,
} from './lib/task-status-overlay';

// Services.
export {
  TaskScannerService,
  type ScannedTask,
  type TaskScanResult,
} from './lib/task-scanner.service';
export {
  TaskWriterService,
  type CreateTaskInput,
  type CreateTaskResult,
  type UpdateStatusResult,
  type UpdateMetadataInput,
  type UpdateMetadataResult,
  type AdoptFolderInput,
  type AdoptFolderResult,
  type TaskWritesSettledEvent,
} from './lib/task-writer.service';
export { TaskSweepService } from './lib/task-sweep.service';
export {
  TaskStatusTransitionRegistry,
  type TaskStatusTransition,
} from './lib/task-status-transition.registry';
export {
  TaskDoctorService,
  type AdoptAction,
  type RenameBatchesAction,
  type DoctorAction,
  type DoctorWarning,
  type DoctorPlan,
  type DoctorPlanResult,
  type DoctorApplyResult,
  type DoctorUndoResult,
  type DoctorErrorCode,
  type DoctorJournal,
  type DoctorJournalEntry,
  type CarrierDefect,
  type CarrierRepairProposal,
  proposeCarrierRepair,
} from './lib/task-doctor.service';
export {
  RegistryGeneratorService,
  type GenerateRegistryResult,
} from './lib/registry-generator.service';

// Derived index store (SQLite + in-memory fallback).
export {
  SqliteTaskIndexStore,
  InMemoryTaskIndexStore,
  type ITaskIndexStore,
  type TaskIndexFilters,
  type TaskIndexMeta,
} from './lib/task-index.store';

// Index service (lazy start + watcher + debounce + onDidChangeIndex).
export {
  TaskIndexService,
  type TaskIndexChangeEvent,
  type ReindexResult,
  type IndexListResult,
} from './lib/task-index.service';

// Write-order seam (Batch B replaces the NoOp with TaskIndexService).
export {
  TASK_INDEX_NOTIFIER_TOKEN,
  NoOpTaskIndexNotifier,
  type ITaskIndexNotifier,
} from './lib/task-index.port';

// Cross-checkout visibility seam (TASK_2026_403). `NoOpTaskFolderVisibility` is
// exported because consumers that construct `TaskWriterService` directly — the
// CLI's spec command spec among them — need the null object as a fixture.
export {
  TASK_FOLDER_VISIBILITY_TOKEN,
  NoOpTaskFolderVisibility,
  type ITaskFolderVisibility,
  type DescribeWorktreesOptions,
  type WorktreeTaskFolderEntry,
  type WorktreeTaskFolders,
} from './lib/task-folder-visibility.port';
export { GitTaskFolderVisibility } from './lib/git-task-folder-visibility.service';
export {
  SiblingTaskReader,
  type SiblingBoardView,
} from './lib/sibling-task-reader';

// Session task link resolution (TASK_2026_2412 S1).
export {
  TaskLinkResolver,
  type TaskLinkRequest,
} from './lib/task-link-resolver';

// Doctor batch / task hygiene (TASK_2026_2412 0c, X1).
export {
  TASK_HYGIENE_GIT_PORT,
  UnavailableTaskHygieneGitPort,
  HygieneError,
  isHygieneError,
  HYGIENE_STAMP_RE,
  HYGIENE_BRANCH_PREFIX,
  HYGIENE_WORKTREE_PREFIX,
  HYGIENE_TRAILER_KEY,
  hygieneBranchName,
  hygieneCommitSubject,
  hygieneWorktreePath,
  type TaskHygieneGitPort,
  type PreparedHygieneWorktree,
  type HygieneBaseTarget,
  type HygieneBatchTarget,
  type HygieneBatchDescription,
  type HygieneCommitPatch,
  type HygieneCloseOutPolicy,
  type HygieneErrorCode,
} from './lib/hygiene/task-hygiene-git.port';
export {
  TaskHygieneBatchService,
  HYGIENE_PLAN_TTL_MS,
  hygieneStamp,
  type HygieneOutcome,
  type HygieneProgressListener,
} from './lib/hygiene/task-hygiene-batch.service';
// Read-only git merged evidence (TASK_2026_2412 0b/0d).
export {
  GitMergedEvidenceService,
  type GitEvidenceReadResult,
} from './lib/git-evidence/git-merged-evidence.service';
export {
  evidenceForTask,
  type GitEvidenceCommit,
  type GitEvidenceError,
  type GitEvidenceErrorCode,
  type GitEvidenceSnapshot,
  type GitEvidenceStrength,
  type GitEvidenceVerdict,
  type GitTaskEvidence,
} from './lib/git-evidence/git-evidence-classifier';

// DI.
export { TASK_SPECS_TOKENS, type TaskSpecsDIToken } from './lib/di/tokens';
export { registerTaskSpecsServices } from './lib/di/register';
export { startTaskSpecsIndex } from './lib/di/start-index';

export { TaskDigestService } from './lib/task-digest/task-digest.service';
