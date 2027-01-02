export type {
  IDisposable,
  IEvent,
  FileStat,
  DirectoryEntry,
  IFileWatcher,
  IProgress,
  ProgressOptions,
  QuickPickItem,
  QuickPickOptions,
  InputBoxOptions,
  HostKind,
  IPlatformInfo,
  ConfigurationChangeEvent,
  SecretChangeEvent,
  ICancellationToken,
} from './types/platform.types';

export { FileType, PlatformType } from './types/platform.types';
export type { IFileSystemProvider } from './interfaces/file-system-provider.interface';
export type {
  WindowsJobPolicy,
  WindowsJobHandle,
  IWindowsJobAssigner,
} from './interfaces/windows-job-assigner.interface';
export type {
  IHostAttentionNotifications,
  SafeHostAttentionNotice,
} from './interfaces/host-attention-notifications.interface';
export type {
  IHostAttentionIngress,
  IHostAttentionObserverHost,
} from './interfaces/host-attention-ingress.interface';
export type {
  IPtahViewVisibility,
  PtahViewVisibility,
} from './interfaces/ptah-view-visibility.interface';
export type { IStateStorage } from './interfaces/state-storage.interface';
export type {
  IAsyncStateStorage,
  StateStorageGetOptions,
  StateStorageSequencePage,
  StateStorageSequenceReadOptions,
  StateStorageSequenceWriteChunk,
  StateStorageTruncatedItem,
  StateStorageValueProjection,
} from './interfaces/async-state-storage.interface';
export { isAsyncStateStorage } from './interfaces/async-state-storage.interface';
export type {
  IStateStorageReadiness,
  StateStorageReadinessState,
  StateStorageRecoveryReason,
} from './interfaces/state-storage-readiness.interface';
export { hasStateStorageReadiness } from './interfaces/state-storage-readiness.interface';
export type {
  IStateStorageMaintenance,
  StateStorageArraySplitPlan,
  StateStorageExtractionConflictPolicy,
  StateStorageFieldProjection,
  StateStorageJsonPath,
  StateStorageJsonPathSegment,
  StateStorageMigrationReceipt,
  StateStorageNestedExtractionPlan,
} from './interfaces/state-storage-maintenance.interface';
export { hasStateStorageMaintenance } from './interfaces/state-storage-maintenance.interface';
export {
  StateStorageCursorStaleError,
  StateStorageNotReadyError,
  StateStorageRecoveryRequiredError,
  StateStorageValueTooLargeError,
} from './state-storage-errors';
export type { IWorkspaceScopedStateStorage } from './interfaces/workspace-scoped-state-storage.interface';
export { isWorkspaceScopedStateStorage } from './interfaces/workspace-scoped-state-storage.interface';
export type { ISecretStorage } from './interfaces/secret-storage.interface';
export type { IWorkspaceProvider } from './interfaces/workspace-provider.interface';
export type { IWorkspaceLifecycleProvider } from './interfaces/workspace-lifecycle.interface';
export type { IUserInteraction } from './interfaces/user-interaction.interface';
export type { IOutputChannel } from './interfaces/output-channel.interface';
export type { ICommandRegistry } from './interfaces/command-registry.interface';
export type { IEditorProvider } from './interfaces/editor-provider.interface';
export type {
  IEditorLauncher,
  EditorMergeLaunchResult,
  EditorMergeRequest,
  EditorTarget,
  EditorTargetId,
} from './interfaces/editor-launcher.interface';
export type { ITokenCounter } from './interfaces/token-counter.interface';
export type {
  IDiagnosticsProvider,
  DiagnosticSeverity,
  DiagnosticEntry,
  FileDiagnostics,
  DiagnosticsCoverageFields,
  DiagnosticsResult,
  DiagnosticsScope,
  NotCheckedFiles,
} from './interfaces/diagnostics-provider.interface';
export { MAX_NOT_CHECKED_FILES_LISTED } from './interfaces/diagnostics-provider.interface';
export type {
  Approximation,
  Count,
  CompactCleanCoverage,
  CompactCoverage,
  CompactFailedByReason,
  CompactQualifiedCoverage,
  CoverageCensus,
  CoverageChecks,
  CoverageFields,
  CoverageReason,
  CoverageResolution,
  CoverageState,
  FailureReason,
  LanguageCoverage,
  LanguageId,
  RecognisedLanguageId,
  UnsupportedLanguageAnswer,
} from './interfaces/language-coverage.interface';
export {
  APPROXIMATION_PRIORITY,
  COVERAGE_COUNT_MAX,
  COVERAGE_REASONS,
  FAILURE_REASONS,
  LANGUAGE_IDS,
  MAX_COMPACT_FAILURE_REASONS,
  MAX_REPORTED_APPROXIMATIONS,
  MAX_REPORTED_REASONS,
  MAX_UNSUPPORTED_LANGUAGE_KEYS,
  RECOGNISED_LANGUAGE_IDS,
  compactCoverage,
  coverageReasons,
  isCleanAnswer,
  limitApproximations,
  withCoverageVerdict,
} from './interfaces/language-coverage.interface';
export type {
  IMemoryWriter,
  MemoryWriteRequest,
  MemoryWriteResult,
} from './interfaces/memory-writer.interface';
export type {
  AgentTaskUnlinkFailure,
  AgentTaskUnlinkInput,
  AgentTaskUnlinkResult,
  ISessionOrganizationRecorder,
} from './interfaces/session-organization-recorder.interface';
export type { IHarnessProposalStore } from './interfaces/harness-proposal-store.interface';
export type {
  ISessionBlobStore,
  ISessionRecordRepository,
  ISessionStoreGate,
  SessionRecord,
  SessionRecordHost,
  SessionRecordInput,
  SessionRecordListOptions,
} from './interfaces/session-record-repository.interface';
export type {
  HostRunLeaseRecord,
  IHostRunLeaseRepository,
} from './interfaces/host-run-lease-repository.interface';
export type {
  IHttpServerProvider,
  IHttpServerHandle,
  HttpServerRequestHandler,
} from './interfaces/http-server-provider.interface';
export type {
  IOAuthCallbackListener,
  OAuthCallbackHandle,
} from './interfaces/oauth-callback-listener.interface';
export type { IMasterKeyProvider } from './interfaces/master-key-provider.interface';
export type {
  IMcpServerStatus,
  McpSessionWiring,
} from './interfaces/mcp-server-status.interface';
export { resolveMcpSessionWiring } from './interfaces/mcp-server-status.interface';
export {
  GATEWAY_ROUTING_ID_PREFIX,
  INTERACTIVE_MCP_CREDENTIAL_MAX_AGE_MS,
  isGatewayRoutingId,
} from './interfaces/mcp-caller-credentials.interface';
export type {
  IMcpCallerCredentials,
  McpCallerBinding,
  McpCallerBindingKind,
  McpCallerCapability,
  McpCallerToolProfile,
} from './interfaces/mcp-caller-credentials.interface';
export type {
  IMcpGateway,
  McpGatewayCallResult,
  McpGatewayScope,
  McpGatewayServerState,
  McpGatewayServerStatus,
  McpGatewayTool,
} from './interfaces/mcp-gateway.interface';
export type { McpGatewayCaller } from './interfaces/mcp-gateway-caller-policy';
export {
  gatewayScopeFromBinding,
  internalQueryGatewayScope,
  isGatewayCallerPermitted,
  sessionGatewayScope,
} from './interfaces/mcp-gateway-caller-policy';
export {
  PTAH_MCP_TOOL_PREFIX,
  hasPtahMcpToolPrefix,
  stripPtahMcpToolPrefix,
  withPtahMcpToolPrefix,
} from './interfaces/ptah-mcp-tool-name';
export type {
  IMcpSubagentRootRegistrar,
  McpSubagentRootRetention,
} from './interfaces/mcp-subagent-root-registrar.interface';
export type { ICallerWorkspaceResolver } from './interfaces/caller-workspace-resolver.interface';
export type {
  IArtifactStore,
  ArtifactScope,
  ArtifactStoreErrorCode,
} from './interfaces/artifact-store.interface';
export { ArtifactStoreError } from './interfaces/artifact-store.interface';
export type { IDisplayWindowHost } from './interfaces/display-window-host.interface';
export type { GitWindowHost } from './interfaces/git-window-host.interface';
export type { ISpaceHost } from './interfaces/space-host.interface';
export { DesktopOnlyDisplayWindowHost } from './display-window/desktop-only-display-window-host';
export type { ITracer } from './interfaces/tracer.interface';
export type {
  IProcessSpawner,
  ProcessSpawnRequest,
  SpawnLaunchGuard,
  SpawnedProcessHandle,
  ProcessExitListener,
  ProcessErrorListener,
} from './interfaces/process-spawner.interface';
export { LAUNCH_GUARD_REFUSED } from './interfaces/process-spawner.interface';
export { launchGuardRefusal } from './utils/launch-guard';
export type { ISessionAttachmentGuard } from './interfaces/session-attachment-guard.interface';
export type { IBootReadinessProvider } from './interfaces/boot-readiness.interface';
export type {
  IWorkspaceWatcher,
  WorkspaceChange,
  WorkspaceChangeBatch,
  WorkspaceChangeKind,
  WorkspaceChangeListener,
  WorkspaceWatchOptions,
} from './interfaces/workspace-watcher.interface';
export type {
  IAppUpdater,
  AppUpdateState,
} from './interfaces/app-updater.interface';
export type {
  IGitRootWatchRegistry,
  GitRootWatchLeaseOutcome,
} from './interfaces/git-root-watch-registry.interface';
export type {
  IPlatformCommands,
  IPlatformAuthProvider,
  ISaveDialogProvider,
  IModelDiscovery,
  IFileDialog,
} from './interfaces/platform-abstractions.interface';
export type {
  LiveChatSession,
  LiveChatSessionResolution,
  LiveChatSessionResolver,
} from './live-chat-session';
export { PLATFORM_TOKENS } from './di';
export { createEvent } from './utils/event-emitter';
export { isUnsafeWorkspacePath } from './utils/workspace-path-guards';
export type { WorkspacePathSafety } from './utils/workspace-path-guards';
export { isPathWithinRoots } from './utils/path-containment';
export {
  GIT_HOST_BASE_OPTION_ARGS,
  GIT_HOST_OPTION_ARGS,
  gitHostOptionArgs,
  parseGitCommand,
  withGitHostOptions,
} from './utils/git-host-options';
export type { ParsedGitCommand } from './utils/git-host-options';
export {
  JSON_PATH_WILDCARD,
  jsonUtf8Bytes,
  omitJsonPaths,
  packJsonSequencePage,
  shrinkJsonStringLeaves,
} from './utils/json-budget';
export type {
  JsonSequenceEstimatorBudget,
  JsonSequencePageSource,
  PackedJsonSequencePage,
  PackJsonSequencePageOptions,
  ShrinkJsonStringLeavesOptions,
} from './utils/json-budget';
export { planGlobWatch } from './utils/glob-watch-plan';
export { collectBounded } from './utils/bounded-collect';
export {
  COALESCE_MS,
  createGlobFileWatcher,
  createRecursiveFileWatcher,
  shouldUseRecursiveWatch,
  watcherModeFor,
} from './utils/recursive-file-watcher';
export type {
  FileWatcherHostOptions,
  FsWatchFn,
  FsWatchHandle,
  FsWatchListener,
  GlobFileWatcherOptions,
  RecursiveFileWatcherOptions,
  WatcherLogger,
  WatcherLoggerGetter,
  WatcherMode,
} from './utils/recursive-file-watcher';
export {
  WATCH_BUDGET_WARN_FRACTION,
  describeWatchBudget,
  readInotifyWatchBudget,
} from './utils/inotify-watch-budget';
export type {
  WatchBudgetProbeOptions,
  WatchBudgetSnapshot,
} from './utils/inotify-watch-budget';
export { classifyWatchBurst } from './utils/recursive-watch-events';
export type {
  FileEventKind,
  WatchBurst,
  WatchedPathState,
} from './utils/recursive-watch-events';
export {
  DestinationWriteLock,
  destinationLockKey,
  destinationWriteLock,
} from './utils/destination-write-lock';
export {
  IncompleteFileSearchError,
  createFailureTally,
  searchRootError,
  walkGlobMatches,
  type BoundedGlobWalkOptions,
  type FileSearchFailures,
} from './utils/bounded-glob-walk';
export type {
  GlobWatchPlan,
  GlobWatchPlanOptions,
} from './utils/glob-watch-plan';
export {
  EVENT_STORM_BREAKER_DEFAULTS,
  EVENT_STORM_BREAKER_ENV,
  EventStormBreaker,
  readEventStormBreakerOptionsFromEnv,
} from './utils/event-storm-breaker';
export type {
  EventStormBreakerOptions,
  EventStormStats,
  StormExitReason,
  StormPollResult,
  StormRecordResult,
} from './utils/event-storm-breaker';
export {
  WORKSPACE_WATCH_LIMITS,
  WorkspaceChangeCoalescer,
  isExcludedBySegmentRules,
} from './utils/workspace-change-coalescer';
export type {
  CoalescerTimerHandle,
  WorkspaceChangeCoalescerClock,
  WorkspaceChangeCoalescerHooks,
} from './utils/workspace-change-coalescer';
export {
  WORKSPACE_WATCH_HOST_DEFAULTS,
  WorkspaceWatchHostCore,
} from './workspace-watch/workspace-watch-host-core';
export type {
  WorkspaceWatchEngine,
  WorkspaceWatchEngineCallback,
  WorkspaceWatchEngineEvent,
  WorkspaceWatchEngineSubscription,
  WorkspaceWatchHostCoreOptions,
} from './workspace-watch/workspace-watch-host-core';
export type {
  WorkspaceWatchDirectoryEntry,
  WorkspaceWatchListDirectory,
} from './workspace-watch/created-directory-reconciler';
export {
  bootWorkspaceWatchHost,
  toWorkspaceWatchEngine,
  workspaceWatchListDirectoryFor,
} from './workspace-watch/workspace-watch-host-boot';
export type { WorkspaceWatchHostBootOptions } from './workspace-watch/workspace-watch-host-boot';
export {
  WORKSPACE_WATCH_SUPERVISION_DEFAULTS,
  WorkspaceWatchSupervisor,
} from './workspace-watch/workspace-watch-supervisor';
export type {
  WorkspaceWatchHostForker,
  WorkspaceWatchHostProcess,
  WorkspaceWatchSupervision,
  WorkspaceWatchSupervisorOptions,
  WorkspaceWatcherDegradation,
  WorkspaceWatcherDiagnostic,
} from './workspace-watch/workspace-watch-supervisor';
export {
  WORKSPACE_WATCH_ERROR_CODES,
  WORKSPACE_WATCH_NOTICE_CODES,
  WORKSPACE_WATCH_PROTOCOL_LIMITS,
  clipWorkspaceWatchText,
  parseWorkspaceWatchHostInbound,
  parseWorkspaceWatchHostOutbound,
  toWorkspaceWatchBatchMessage,
  toWorkspaceWatchPathKey,
  toWorkspaceWatchSubscribeMessage,
  workspaceWatchHostInboundSchema,
  workspaceWatchHostOutboundSchema,
} from './workspace-watch/workspace-watch-protocol';
export type {
  WorkspaceWatchBatchMessage,
  WorkspaceWatchErrorCode,
  WorkspaceWatchErrorMessage,
  WorkspaceWatchFatalMessage,
  WorkspaceWatchHeartbeatMessage,
  WorkspaceWatchHostInbound,
  WorkspaceWatchHostOutbound,
  WorkspaceWatchNoticeCode,
  WorkspaceWatchNoticeMessage,
  WorkspaceWatchSubscribeMessage,
  WorkspaceWatchSubscribedMessage,
  WorkspaceWatchUnsubscribeMessage,
} from './workspace-watch/workspace-watch-protocol';
export { normalizeWorkspaceRoot } from './utils/normalize-workspace-root';
export { worktreeMainRoot } from './utils/worktree-main-root';
export {
  checkoutMemoryRoot,
  checkoutMemoryScope,
  type CheckoutMemoryScope,
} from './utils/checkout-memory-root';
export { maskHomePaths } from './utils/mask-home-paths';
export { formatSourceHash } from './utils/source-hash';
export {
  PROCESS_TREE_KILL_GRACE_MS,
  killProcessTree,
  preloadProcessTreeKill,
} from './utils/process-tree-reaper';
export {
  runProcessToCompletion,
  stopProcessTree,
  type ProcessRunOptions,
  type ProcessRunResult,
} from './utils/run-process-to-completion';
export {
  WindowsOrphanDescendants,
  WindowsOrphanSurvivorError,
  queryWindowsProcesses,
  type ProcessQuery,
} from './utils/windows-orphan-descendants';
export {
  ProcessTerminationError,
  terminateProcessHandle,
} from './utils/terminate-process-handle';
export {
  defaultOrphanCleanupDependencies,
  scheduleWindowsOrphanCleanup,
  type OrphanCleanupDependencies,
} from './utils/windows-orphan-cleanup';
export {
  createExecutableEditorDefinitions,
  detectEditorTargets,
  EDITOR_DESCRIPTORS,
  EDITOR_PROBE_CONCURRENCY,
  EditorTargetCache,
  editorExecutableCandidates,
  prepareEditorFileLaunch,
  prepareEditorMergeLaunch,
  prepareEditorWorkspaceLaunch,
  spawnEditorProcess,
} from './utils/editor-launcher-detection';
export type {
  EditorDetectionDefinition,
  EditorDetectionOptions,
  EditorDescriptor,
  EditorExecutableCandidate,
  EditorFileLaunch,
  EditorMergeLaunch,
  EditorWorkspaceLaunch,
} from './utils/editor-launcher-detection';
export {
  prepareProgramTerminalLaunch,
  prepareTerminalLaunch,
  spawnProgramInTerminal,
  spawnTerminalProcess,
  TERMINAL_DISPLAY_NAME,
  TERMINAL_EXIT_PROBE_MS,
  terminalCommand,
  terminalExecutableCandidates,
} from './utils/terminal-launch';
export type {
  ProgramTerminalLaunchResult,
  TerminalLaunch,
} from './utils/terminal-launch';
export {
  PtahFileSettingsManager,
  resolvePtahHomeDir,
  resolvePtahSettingsDir,
  seedPtahSettingsFile,
} from './file-settings-manager';
export { migrateLegacyCompactionThreshold } from './legacy-threshold-migration';
export { migrateAgentBudgetSettings } from './agent-budget-settings-migration';
export { migrateSessionBudgetMeasure } from './session-budget-measure-migration';
export type { FileSettingsDefaults } from './file-settings-manager';
export { SettingsPersistError } from './file-settings-errors';
export {
  ENHANCE_TIMEOUT_DEFAULT_MS,
  ENHANCE_TIMEOUT_MAX_MS,
  ENHANCE_TIMEOUT_MIN_MS,
  FILE_BASED_SETTINGS_KEYS,
  FILE_BASED_SETTINGS_DEFAULTS,
  isFileBasedSettingKey,
} from './file-settings-keys';
export {
  BROWSER_AUDIT_RETENTION_DAYS_KEY,
  BROWSER_CHROME_PATH_KEY,
  BROWSER_GLOBAL_AND_KIND_SETTING_DEFAULTS,
  BROWSER_PROFILE_SETTING_FIELDS,
  BROWSER_PROFILE_SETTING_KEY_PATTERN,
  BROWSER_PROFILES_KEY,
  BROWSER_REAL_PROFILE_ENABLED_KEY,
  BROWSER_SESSION_KINDS,
  browserAccessKey,
  browserApprovalKey,
  browserProfileKey,
  isBrowserPolicySettingKey,
  type BrowserSessionKindKey,
} from './browser-policy-settings-keys';
export { ContentDownloadService } from './content-download.service';
export type {
  ContentDownloadResult,
  ContentProgressCallback,
} from './content-download.service';
export {
  AgentPackDownloadService,
  hashPackContent,
} from './agent-pack-download.service';
export type {
  AgentPackInfo,
  AgentPackEntry,
  AgentPackFilePlan,
  AgentPackPlanResult,
  AgentPackInstallItem,
  AgentPackInstallOutcome,
  PackFileGuard,
} from './agent-pack-download.service';
export { resolveAuthProviderKey } from './settings-auth-key';
export {
  PROVIDER_KEY_SECRET_PREFIX,
  NON_AUTH_PROVIDER_KEY_SLOT_PREFIXES,
  NON_AUTH_PROVIDER_KEY_SLOT_IDS,
  isSdkAuthSecretKey,
  authProviderIdOfSecretKey,
  embeddingProviderKeySlot,
} from './provider-key-slots';
export type {
  SessionUsageSink,
  SessionUsageContribution,
  SessionUsageModelDelta,
  SessionUsageModelTotals,
  SessionUsageTotals,
  UsageScope,
  UsageMissingReason,
  UsageReconciliationTrigger,
  RepositoryIdentityResolver,
  UsageExecutorType,
} from './interfaces/session-usage-sink.interface';
export * from './first-call-metrics';
export type {
  ISessionDriverLock,
  DriverHolder,
  DriverLockAcquisition,
  HeldDriverLock,
  DriverLockReleaseGate,
} from './interfaces/session-driver-lock.interface';
export { KernelSessionDriverLock } from './session-driver-lock/kernel-session-driver-lock';
export { NullSessionDriverLock } from './session-driver-lock/null-session-driver-lock';
export { createSessionDriverLock } from './session-driver-lock/create-session-driver-lock';
export { sessionDriverEndpoint } from './session-driver-lock/endpoint-names';

export {
  listLocalDriverLocks,
  requestRelease,
} from './session-driver-lock/local-lock-client';
export type {
  LocalLockListing,
  RequestReleaseResult,
} from './session-driver-lock/local-lock-client';
export type {
  ControlListing,
  ListedControlLock,
  ControlReleaseResult,
} from './session-driver-lock/control-endpoint';
export {
  resolveWorkspaceSkillPath,
  SkillPathRefusalError,
} from './lib/resolve-workspace-skill-path';

export {
  shouldUseWindowsJob,
  WINDOWS_JOB_SETTING_KEY,
  WINDOWS_JOB_ENV_KEY,
} from './utils/windows-job-gate';

export type { LaneSpendReader } from './interfaces/lane-spend-reader.interface';
export {
  CompositeSessionUsageSink,
  type CompositeSessionUsageSinkLogger,
} from './composite-session-usage-sink';
export { YAML_FRONTMATTER_OPTIONS } from './utils/yaml-frontmatter-options';
