/**
 * DI Token Registry — Task Specs Tokens.
 *
 * Convention mirrors `libs/backend/skill-synthesis/src/lib/di/tokens.ts`:
 *  - Always `Symbol.for('Name')` (globally interned across bundles).
 *  - Each description globally unique.
 *  - Frozen `as const`.
 *
 * NOTE: the two narrow seam tokens are declared beside their interfaces (ISP),
 * not here — `TASK_INDEX_NOTIFIER_TOKEN` in `../task-index.port.ts` and
 * `TASK_FOLDER_VISIBILITY_TOKEN` in `../task-folder-visibility.port.ts`.
 */
export const TASK_SPECS_TOKENS = {
  TASK_STATUS_OVERLAY: Symbol.for('TaskSpecsStatusOverlay'),
  TASK_STATUS_TRANSITION_REGISTRY: Symbol.for('TaskSpecsStatusTransitionRegistry'),
  /** TaskScannerService — folder scan → included tasks + typed exclusions. */
  TASK_SCANNER: Symbol.for('TaskSpecsScanner'),
  /** TaskWriterService — create + updateStatus (byte-preserving). */
  TASK_WRITER: Symbol.for('TaskSpecsWriter'),
  /** TaskDoctorService — plan()/apply()/undo(). Never runs automatically. */
  TASK_DOCTOR: Symbol.for('TaskSpecsDoctor'),
  /** RegistryGeneratorService — deterministic registry.md table. */
  REGISTRY_GENERATOR: Symbol.for('TaskSpecsRegistryGenerator'),
  /** TaskIndexStore — SQLite derived index (Batch B). */
  TASK_INDEX_STORE: Symbol.for('TaskSpecsIndexStore'),
  /** TaskSweepService — deletes aged-out finished folders. Never automatic. */
  TASK_SWEEP: Symbol.for('TaskSpecsSweep'),
  /** TaskIndexService — lazy start + watcher + debounce (Batch B). */
  TASK_INDEX_SERVICE: Symbol.for('TaskSpecsIndexService'),
  TASK_DIGEST: Symbol.for('TaskSpecsDigest'),
  /** TaskLinkResolver — where a session's linked task folder lives (S1). */
  TASK_LINK_RESOLVER: Symbol.for('TaskSpecsTaskLinkResolver'),
  /** TaskHygieneBatchService — doctor batch plan/apply/undo (TASK_2026_2412 0c). Never automatic. */
  TASK_HYGIENE_BATCH: Symbol.for('TaskSpecsHygieneBatch'),
  /** GitMergedEvidenceService — read-only merged evidence from git history (0b/0d). */
  GIT_MERGED_EVIDENCE: Symbol.for('TaskSpecsGitMergedEvidence'),
  /** SiblingTaskReader — board rows for tasks held only by sibling worktrees (0f). Read-only, index-free. */
  SIBLING_TASK_READER: Symbol.for('TaskSpecsSiblingTaskReader'),
} as const;

export type TaskSpecsDIToken = keyof typeof TASK_SPECS_TOKENS;
