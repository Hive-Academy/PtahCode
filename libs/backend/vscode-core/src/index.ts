export { TOKENS, LANE_SPEND_LEDGER, LANE_SPEND_READER } from './di/tokens';
export {
  LaneSpendLedgerService,
  LANE_SPEND_STORAGE_KEY,
  LANE_SPEND_CORRUPT_BACKUP_KEY,
} from './services/lane-spend-ledger.service';
export {
  SpendEventSchema,
  SpendLedgerSchema,
} from './services/lane-spend-ledger.schema';
export type {
  SpendLedger,
  SpendEvent,
} from './services/lane-spend-ledger.schema';
export { classifyLaneUsage } from './services/plan-usage/plan-usage.classifier';
export { registerVsCodeCoreServices } from './di';
export { registerVsCodeCorePlatformAgnostic } from './di/register-platform-agnostic';
export type { PlatformAgnosticRegistrationOptions } from './di/register-platform-agnostic';
export {
  registerExtensionContextShim,
  registerStateStorageAdapters,
} from './di/register-storage-shims';
export type { ExtensionContextShimPaths } from './di/register-storage-shims';
export { registerLaneSpendServices } from './di/register-lane-spend';
export { Logger } from './logging';
export type { LogLevel, LogContext, LogEntry } from './logging';
export { DegradationReporter, MAX_TRACKED_DEGRADATION_CODES } from './logging';
export {
  RepeatedWarningLimiter,
  DEFAULT_REPEATED_WARNING_INTERVAL_MS,
} from './logging';
export type { RepeatedWarningLimiterOptions } from './logging';
export type {
  DegradationReport,
  DegradationCount,
  DegradationSnapshot,
} from './logging';

export { ErrorHandler } from './error-handling';
export type {
  ErrorContext,
  ErrorAction,
  ErrorBoundaryResult,
} from './error-handling';

export { ConfigManager } from './config';
export type {
  ConfigurationChangeEvent,
  IFileSettingsStore,
  ConfigWatcher,
  ConfigurationSchema,
  ConfigUpdateOptions,
} from './config';
export {
  MessageValidatorService,
  ValidationError,
  MessageValidationError,
  PtahError,
} from './validation';
export {
  CommandManager,
  WebviewManager,
  OutputManager,
  StatusBarManager,
  FileSystemManager,
} from './api-wrappers';
export type {
  CommandDefinition,
  WebviewPanelConfig,
  OutputChannelConfig,
  WriteOptions,
  StatusBarItemConfig,
  StatusBarItemUpdate,
  FileOperationType,
  FileOperationOptions,
  FileWatcherConfig,
  IWebviewHtmlGenerator,
  WebviewHtmlOptions,
} from './api-wrappers';
export {
  RpcHandler,
  FixedTextUserError,
  RemoteCallerRefusal,
  RpcUserError,
  ALLOWED_METHOD_PREFIXES,
} from './messaging';
export { RemoteRewindRefusal } from './messaging/rpc-handler';
export {
  assertNoAgentApprovalWhileDesktopGrant,
  desktopApprovalGuard,
  DESKTOP_APPROVAL_GUARD_SITES,
  DESKTOP_GRANT_APPROVAL_METHODS,
  DESKTOP_GRANT_REFUSED_TOOLS,
  DesktopApprovalGuard,
  NON_APPROVAL_METHOD_NAMES,
  PENDING_APPROVAL_METHOD_NAMES,
  type DesktopApprovalGuardSite,
  type DesktopApprovalRefusalReason,
  type DesktopControlWaitingApproval,
  type DesktopGrantRefusedToolName,
} from './messaging';
export type { RpcMessage, RpcResponse, RpcMethodHandler } from './messaging';
export {
  verifyRpcRegistration,
  assertRpcRegistration,
} from './messaging/rpc-verification';
export type { RpcVerificationResult } from './messaging/rpc-verification';
export { SubagentRegistryService } from './services/subagent-registry.service';
export type { SubagentRegistration } from './services/subagent-registry.service';
export { WebviewMessageHandlerService } from './services/webview-message-handler.service';
export type {
  CustomMessageHandler,
  WebviewMessageHandlerConfig,
  WebviewMessage,
} from './services/webview-message-handler.service';
export { AuthSecretsService } from './services/auth-secrets.service';
export type {
  IAuthSecretsService,
  AuthCredentialType,
} from './services/auth-secrets.service';
export { SentryService } from './services/sentry.service';
export type {
  SentryInitOptions,
  SentryErrorContext,
} from './services/sentry.service';
export { NoopTracer } from './services/noop-tracer';
export { NullSessionAttachmentGuard } from './services/null-session-attachment-guard';
export {
  GitFileRefusedError,
  type DiffFileReadOptions,
  GitInfoService,
} from './services/git-info.service';
export {
  readPatchSectionPaths,
  splitPatchSections,
} from './services/git/git-patch-paths';
export {
  knownWorktreeOwner,
  isWorktreeBeingRemoved,
  worktreeRemovalEpoch,
  rememberOpenedTaskWorktree,
  rememberRemovedTaskWorktree,
  rememberWorktreeListing,
} from './utils/worktree-registration';
export type {
  CommonDirRead,
  WorktreeListRead,
} from './services/git/git-probe-outcome';
export {
  addManagedWorktree,
  inspectWorktreeNodeModules,
  linkWorktreeNodeModules,
  removeManagedWorktree,
  unlinkWorktreeNodeModules,
} from './utils/worktree-node-modules';
export type {
  AddManagedWorktreeOptions,
  WorktreeNodeModulesState,
} from './utils/worktree-node-modules';
export {
  clearPendingWorktreeCheckout,
  isManagedCheckoutComplete,
  readManagedWorktrees,
  readPendingWorktreeCheckout,
  reconcilePendingWorktreeCheckout,
  recordPendingWorktreeCheckout,
  withWorktreeMutationLease,
  worktreePathKey,
} from './utils/worktree-mutation';
export type { ManagedCheckout } from './utils/worktree-mutation';
export type {
  WorktreeFileReader,
  DiffFileRequest,
  GitCommitOptions,
} from './services/git-info.service';
export type { StagedPatchRead } from './services/git/git-staged-patch.reader';
export {
  assertSafeRef,
  GitInvalidRefError,
} from './services/git/git-ref-guard';
export type { GitConflictStagesResult } from './services/git/git-operation-actions';
export {
  execGit,
  configureGitProcessGate,
  GitOutputLimitError,
  GitQueueDeadlineError,
  DEFAULT_GIT_TIMEOUT_MS,
  WORKTREE_GIT_TIMEOUT_MS,
  DEFAULT_GIT_MAX_OUTPUT_BYTES,
  GIT_STATUS_MAX_OUTPUT_BYTES,
  DEFAULT_GIT_MAX_CONCURRENT,
  MIN_GIT_MAX_CONCURRENT,
} from './utils/exec-git';
export type {
  ExecGitOptions,
  ExecGitResult,
  GitGateLane,
  GitProcessGateConfig,
} from './utils/exec-git';
export {
  resolveWorktreePath,
  worktreeDirectoryName,
} from './utils/worktree-path';
export { WorkspaceContextManager } from './services/workspace-context-manager';
export { WorkspaceAwareStateStorage } from './services/workspace-aware-state-storage';
export type { StateStorageFactory } from './services/workspace-aware-state-storage';
export {
  bringUpSubsystems,
  registerCodeExecutionMcpForSubagents,
  startCodeExecutionMcp,
} from './services/subsystem-bringup';
export type { SubsystemBringUpDeps } from './services/subsystem-bringup';
export {
  EventLoopMonitor,
  CpuProfileCapture,
  MainLoopWatchdog,
  BackgroundWorkGovernor,
  DEFAULT_MAX_DEFER_MS,
  appendHangLogLine,
  armDiagnostics,
  readMsEnv,
  roundMs,
  EVENT_LOOP_LAG_WARN_MS_ENV,
  DEFAULT_EVENT_LOOP_LAG_WARN_MS,
  DEFAULT_EVENT_LOOP_SAMPLE_INTERVAL_MS,
  CPU_PROFILE_ON_LAG_MS_ENV,
  CPU_PROFILE_DIR_ENV,
  DEFAULT_CPU_PROFILE_DURATION_MS,
  AUTO_CAPTURE_COOLDOWN_MS,
  HANG_LOG_FILE_NAME,
  HANG_LOG_MAX_BYTES,
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_HANG_THRESHOLD_MS,
  DEFAULT_HANG_CHECK_INTERVAL_MS,
  MAX_BREADCRUMB_KEYS,
  MAX_BREADCRUMB_VALUE_LENGTH,
  MAX_WORKER_RESTARTS,
  WORKER_RESTART_WINDOW_MS,
  HangBreadcrumbs,
  hangBreadcrumbs,
  HANG_PROFILE_ENV,
} from './diagnostics';
export type {
  HangOpKind,
  BackgroundWorkAdmission,
  BackgroundWorkSignal,
  BackgroundWorkState,
  BackgroundWorkStateListener,
  ForegroundActivitySource,
  WhenClearOptions,
  WhenClearOutcome,
  MainLoopWatchdogOptions,
  EventLoopLagSample,
  EventLoopLagListener,
  EventLoopMonitorOptions,
  ArmDiagnosticsOptions,
  DiagnosticsHandle,
} from './diagnostics';
