/**
 * @ptah-extension/task-end-hook — journals task-end transitions and runs the
 * report-only end-of-task steps (TASK_2026_886).
 */

// DI tokens
export { TASK_END_TOKENS, type TaskEndDIToken } from './lib/di/tokens';

// Host ports
export type { CurationPort } from './lib/ports/curation.port';
export type {
  HarvestPort,
  TaskEndHarvestPortResult,
} from './lib/ports/harvest.port';
export type { CensusPort } from './lib/ports/census.port';
export type { SessionLinkPort } from './lib/ports/session-link.port';
export type { SessionBackgroundUsePort } from './lib/ports/session-background-use.port';
export type {
  ActivityPort,
  TaskEndProbeResult,
} from './lib/ports/activity.port';
export type {
  PrStatusPort,
  TaskEndPrStatus,
  CloseOutPrStatusPort,
  TaskCloseOutPrStatus,
} from './lib/ports/pr-status.port';
export type {
  GitCleanupPort,
  TaskWorktreeInspection,
  GitCleanupResult,
} from './lib/ports/git-cleanup.port';
export type {
  CloseOutSessionCloseInput,
  CloseOutSessionCloseResult,
  SessionClosePort,
} from './lib/ports/session-close.port';
export {
  TASK_END_HOOK_SECTION,
  TASK_END_HOOK_KEYS,
  TASK_END_HOOK_DEFAULTS,
} from './lib/config/task-end-hook-config';
export {
  TaskCloseOutService,
  type CloseOutStartResult,
} from './lib/close-out/task-close-out.service';
export {
  TaskPrReconcilerService,
  type TaskPrReconcileTask,
} from './lib/close-out/task-pr-reconciler.service';
export {
  reconcileScanPass,
  type ReconcileScanDeps,
  type ReconcileScanSummary,
} from './lib/close-out/task-pr-reconcile-scan';
export {
  PrReconcileScanStatusHolder,
  type PrReconcileScanStatus,
} from './lib/close-out/pr-reconcile-scan-status';
export type {
  GitReadResult,
  GitReadRunner,
  GitReadRunOptions,
} from './lib/ports/git-read-runner.port';

// Persistence contract
export type {
  ITaskEndStore,
  ITaskCloseOutStore,
  CloseOutConflictField,
  CloseOutIdentity,
  CloseOutIdentityConflict,
  CloseOutLookup,
  CloseOutRunRecord,
  CloseOutSessionOutcome,
  CloseOutStep,
  CloseOutStepRecord,
  CloseOutStepState,
  TaskEndBaselineEntry,
  TaskEndDedupeKey,
  TaskEndDeferredCensusStep,
  TaskEndEntryResult,
  TaskEndExpandableStep,
  TaskEndObservation,
  TaskEndObservationClass,
  TaskEndPendingCensus,
  TaskEndRunLookup,
  TaskEndRunPolicy,
} from './lib/persistence/task-end-store.interface';

// Registration and runtime (host composition roots)
export {
  registerTaskEndHook,
  connectTaskEndHook,
  type TaskEndHookHandle,
} from './lib/di/register';
export type { TaskEndTransitionDetector } from './lib/trigger/task-end-transition-detector';
export type { TaskEndRunWorker } from './lib/worker/task-end-run-worker';
export type { TaskEndRunReader } from './lib/read/task-end-run.reader';
export { RepositoryIdentityResolver } from './lib/trigger/repository-identity';
export { READ_ONLY_GIT_VECTORS, ReadOnlyGit } from './lib/ports/read-only-git';
