/**
 * Agent SDK Integration Library
 *
 * Official Claude Agent SDK wrapper providing IAIProvider implementation
 * with 10x performance improvements over CLI-based integration.
 *
 * Session Architecture:
 * - SDK handles message persistence natively to ~/.claude/projects/{sessionId}.jsonl
 * - SessionMetadataStore only tracks UI metadata (names, timestamps, cost)
 * - Single sessionId used everywhere (SDK's UUID from system 'init' message)
 */
export { SdkAgentAdapter } from './lib/sdk-agent-adapter';
export type {
  SessionIdResolvedCallback,
  ResultStatsCallback,
} from './lib/sdk-agent-adapter';
export {
  InternalQueryService,
  DEFAULT_INTERNAL_QUERY_LANE,
  USER_ACTION_QUERY_LANE,
  MEMORY_CURATOR_QUERY_LANE,
  SKILL_SYNTHESIS_QUERY_LANE,
  GOVERNED_BACKGROUND_LANES,
} from './lib/internal-query';
export type {
  InternalQueryConfig,
  InternalQueryHandle,
} from './lib/internal-query';
export {
  classifyThrownNetworkFailure,
  networkSignalForHttpStatus,
  QueryNetworkObserver,
  NetworkBackoff,
  NETWORK_BACKOFF_CEILING_LEVEL,
  NETWORK_BACKOFF_INITIAL_MS,
  NETWORK_BACKOFF_MAX_MS,
  NETWORK_BACKOFF_JITTER_RATIO,
} from './lib/internal-query';
export type {
  NetworkFailureSignal,
  NetworkObservableMessage,
  QueryNetworkVerdict,
  NetworkBackoffOptions,
} from './lib/internal-query';
export * from './lib/background-run';
export type {
  BackgroundTargetRequest,
  IBackgroundTargetResolver,
  SavedSetupPair,
  SetupLaunch,
  SetupPin,
  SetupTargetResolution,
  WorkspaceTargetResolution,
} from './lib/auth/background-target-resolver.port';
export {
  CommitMessageGenerator,
  COMMIT_MESSAGE_TIMEOUT_MS,
} from './lib/commit-message/commit-message-generator.service';
export { SdkMessageTransformer } from './lib/sdk-message-transformer';
export {
  AgentOutputCursorStaleError,
  SessionMetadataStore,
  flushSessionMetadataStores,
  SESSION_METADATA_MIGRATION,
  SESSION_METADATA_WORKER_CACHE_EXCLUSIONS,
  ProviderSessionMetadataError,
  nativeExecutionOf,
  parseProviderSessionThreadRecord,
  sessionQuestionCards,
} from './lib/session-metadata-store';
export {
  LegacySessionStoreMigrator,
  openReadOnlyJsonStateFile,
  type LegacySessionKeyMapping,
  type LegacySessionMigrationResult,
  type LegacySessionSource,
} from './lib/session-store-migrator';
export type {
  SessionMetadata,
  PersistedAgentOutput,
  PersistedAgentOutputHeader,
  TaggedAgentOutputItem,
  ProviderSessionThreadRecord,
  ProviderSessionThreadRecordUpdater,
} from './lib/session-metadata-store';
export { SessionImporterService } from './lib/session-importer.service';
export {
  SessionHistoryReaderService,
  SubagentHistoryValidationError,
  SUBAGENT_EVENTS_TAIL_LIMIT,
  retainSubagentEventsTail,
  MESSAGE_ID_NOT_FOUND_PHRASE,
} from './lib/session-history-reader.service';
export type { SubagentEventsReadResult } from './lib/session-history-reader.service';
export {
  SessionHistoryRouter,
  SessionHistoryRouteError,
} from './lib/codex-app-server/session-history-router';
export type {
  NativeSessionHistoryPort,
  ProviderSessionHistory,
  ProviderSessionHistoryPort,
  SessionHistoryReadResult,
  SessionHistoryRouteErrorCode,
} from './lib/codex-app-server/session-history-router';
export { PROVIDER_HISTORY_GAP } from './lib/codex-app-server/provider-session-carry-over-projector';

export {
  SessionStatsReaderService,
  PARENT_FILE_CONCURRENCY,
  SUBAGENT_FILE_CONCURRENCY,
} from './lib/session-stats';
export type {
  SessionStatsRequest,
  DatedUsageRecord,
  DatedUsageScanEntry,
  SessionStatsReadEntry,
  SessionStatsScopeSelection,
} from './lib/session-stats';

// Durable live usage capture (TASK_2026_870 Phase 1). The sink is an
// optional host binding under `SESSION_USAGE_SINK`, implemented by
// `persistence-sqlite` and bound in `registerSessionStoreServices`; every
// producer hook is a no-op without it.
export {
  sessionUsageContributionSchema,
  parseSessionUsageContribution,
  usdToMicroUsd,
  SESSION_USAGE_SINK,
  SESSION_USAGE_PRODUCERS,
  SESSION_USAGE_COST_AUTHORITIES,
  MAX_USAGE_MODELS_PER_CONTRIBUTION,
} from './lib/session-stats/session-usage-sink';
export type {
  SessionUsageContribution,
  SessionUsageModelDelta,
  SessionUsageProducer,
  SessionUsageCostAuthority,
  SessionUsageSink,
} from './lib/session-stats/session-usage-sink';
export type {
  UsageCollector,
  UsageSourceCursor,
} from './lib/session-stats/usage-collector.interface';
export { ClaudeJsonlUsageCollector } from './lib/session-stats/claude-jsonl-usage-collector';
export { ClaudeUsageSourceRegistry } from './lib/session-stats/usage-source-registry';

// Session budget (TASK_2026_597 N7): resolved by rpc-handlers through
// `SDK_TOKENS.SDK_SESSION_BUDGET` to publish the advisory state on load.
export { SessionBudgetService } from './lib/helpers/session-budget/session-budget.service';

export { SdkTranscriptReaderAdapter } from './lib/sdk-transcript-reader.adapter';
export { JsonlReaderService } from './lib/helpers/history/jsonl-reader.service';
export type {
  JsonlReadOptions,
  JsonlTailOptions,
  JsonlProjectionOptions,
  JsonlProjectionResult,
} from './lib/helpers/history/jsonl-reader.service';
// The replay's "visible user message" rules, for the session:list counter.
export {
  isHiddenTranscriptRecord,
  isSkillOrMetaText,
} from './lib/message-transform/message-transform-helpers';
export * from './lib/types/sdk-types/claude-sdk.types';
export { SdkPermissionHandler } from './lib/sdk-permission-handler';
export { PAGE_QUESTION_DENY_MESSAGE } from './lib/permission/page-question-policy';
export type {
  PermissionPromptLifecycleEvent,
  PermissionPromptLifecycleListener,
} from './lib/sdk-permission-handler';
export {
  UNROUTABLE_PERMISSION_TIMEOUT_MS,
  buildSystemAbortPermissionMessage,
} from './lib/system-abort-permission-message';
export {
  UnattendedSessionPolicyRegistry,
  type UnattendedSessionPolicy,
} from './lib/permission/unattended-session-policy.registry';
export {
  resolveSdkPermissionMode,
  limitSdkPermissionMode,
  isLimitedChildPolicy,
  type SdkPermissionMode,
  type SdkPermissionModeOptions,
} from './lib/permission/sdk-permission-mode';
export {
  SessionToolDispositionRegistry,
  type SessionToolDisposition,
  type SessionToolDispositionIds,
  type SessionToolDispositionPort,
} from './lib/helpers/session-tool-disposition.port';
export {
  PLAN_LANE_PTAH_TOOLS,
  isPlanLaneAllowedPtahTool,
} from './lib/permission/plan-lane-tool-policy';
export { checkLimitedChildPathArgs } from './lib/permission/limited-child-path-args';
export {
  appendToSystemPrompt,
  readLimitedChildInstructions,
  LIMITED_CHILD_INSTRUCTIONS_MAX_CHARS,
} from './lib/permission/limited-child-instructions';
export {
  CHILD_LIMIT_RECORD_VERSION,
  readChildLimit,
  policyFromChildLimit,
  levelOfChildLimit,
  narrowerChildLevel,
} from './lib/permission/child-limit-record';
export type {
  SessionChildLimit,
  ChildLimitLevel,
  ChildSessionLevel,
  ChildLimitRead,
} from './lib/permission/child-limit-record';
export {
  restoreChildLimit,
  resolveChildResume,
} from './lib/permission/restore-child-limit';
export type {
  ChildLimitMetadataReader,
  RestoreChildLimitInput,
  RestoredChildLimit,
  ResolveChildResumeInput,
  ResolvedChildResume,
} from './lib/permission/restore-child-limit';
export {
  decideLimitedToolCall,
  isPlanChildAllowedTool,
  type LimitedToolDecision,
} from './lib/permission/limited-tool-decision';
export {
  LIMITED_CHILD_FREE_PTAH_TOOLS,
  LIMITED_CHILD_PROMPTED_PTAH_TOOLS,
  isLimitedChildFreePtahTool,
  isPlanChildHandoffTool,
  limitedChildPtahToolClass,
} from './lib/permission/limited-child-ptah-tools';
export {
  CRON_MUTATING_TOOL_BASE_NAMES,
  CRON_MUTATING_TOOL_NAMES,
  CRON_UNATTENDED_DENY_MESSAGE,
  isCronMutatingTool,
  type CronMutatingToolBaseName,
} from './lib/permission/cron-tool-policy';
export {
  BOT_RUN_POLICY_PROVIDER_TOKEN,
  botPolicyInitialLevel,
  type BotRunPolicyLookup,
  type BotRunPolicyLookupIds,
  type BotRunPolicyProvider,
} from './lib/permission/bot-run-policy.provider';
export {
  CALLER_CAP_PROVIDER_TOKEN,
  type CallerCapProvider,
} from './lib/permission/caller-cap.provider';
export { classifyToolAtLevel } from './lib/permission/classify-tool-at-level';
export type { BotCallerCap, BotCallerLevel } from '@ptah-extension/shared';
export { COMMAND_CENTER_DISALLOWED_TOOLS } from './lib/helpers/command-center-tools';
export {
  BOT_RUN_ATTENDANCE_TOKEN,
  UNATTENDED_BOT_RUN_ATTENDANCE,
  type BotRunAttendanceLookup,
  type BotRunAttendancePort,
  type PromptAnswerSource,
} from './lib/permission/bot-run-attendance.port';
export {
  SAFE_TOOLS,
  DANGEROUS_TOOLS,
  NETWORK_TOOLS,
} from './lib/permission/permission-tool-classifier';
export {
  BOT_HOST_DENIED_BUILTIN_TOOLS,
  BOT_HOST_DENIED_MCP_BASE_NAMES,
  BOT_HOST_DENIED_TOOLS,
  isBotHostDeniedTool,
  matchesBotToolEntry,
  matchesBotToolList,
} from './lib/permission/bot-host-denied-tools';
export {
  BOT_POLICY_ERROR_DENY_MESSAGE,
  BOT_POLICY_INACTIVE_DENY_MESSAGE,
  BOT_POLICY_NO_NEXT_CALLBACK_DENY_MESSAGE,
  BOT_POLICY_UNAVAILABLE_DENY_MESSAGE,
  createBotRunPolicyGate,
  decideBotToolCall,
  type BotRunPolicyGate,
  type BotRunPolicyGateOptions,
  type BotToolCallDecision,
  type BotToolCallSeam,
  type DecideBotToolCallInput,
} from './lib/permission/bot-run-policy-gate';
export type { IAuthEnvProvider } from './lib/auth-env.port';
export {
  MODEL_DISPATCH_PROVENANCE_TAP,
  type ModelDispatchProvenance,
  type ModelDispatchProvenanceTap,
  type ModelDispatchRoute,
} from './lib/curator-llm-adapter/model-dispatch-provenance';
export type { IProviderAuthResolver } from './lib/auth/provider-auth-resolver.port';
// The per-scope env resolver port (#1715). Interface only: the
// implementation lives in `auth-providers` and never crosses back.
export type {
  IProviderEnvResolver,
  ProxyBinding,
} from './lib/auth/provider-env-resolver.port';
export type {
  IWorkspaceLlmResolver,
  WorkspaceLlmSnapshot,
  WorkspaceLlmResolveOptions,
  ResolvedSetupSnapshot,
  SetupResolution,
} from './lib/auth/workspace-llm-resolver.port';
export type { OneShotAuthOverride } from './lib/helpers';
export type { IPricingProvider } from './lib/pricing.port';
export {
  SdkError,
  SessionNotActiveError,
  SessionAdmissionRefusedError,
  type SessionAdmissionRefusedReason,
  ModelNotAvailableError,
  AuthRequiredError,
  CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE,
  isCodexNativeRuntimeRefusal,
  isNativeRuntimeRefusal,
  isProviderSessionNativeRuntimeRefusal,
  InternalQueryQueueTimeoutError,
} from './lib/errors';
// Electron codex-runtime-composition.spec.ts and di/register.ts consume registration; hosts must override only nullable port tokens.
export {
  registerSdkServices,
  /** @internal Electron composition specs only. */
  registerCodexChatServices,
  wireAgentAdapterAliases,
} from './lib/di/register';
export { initializeSessionRuntimeIdentityLookup } from './lib/wiring/session-runtime-identity-cache';
export { createCodexThreadIdentityStore } from './lib/wiring/codex-thread-identity-store';
export { createCodexChatMetadataPort } from './lib/wiring/codex-chat-metadata-port';
export { SessionUnavailableError } from './lib/helpers/session-lifecycle/session-control.service';
export type { LegacySessionControlPorts } from './lib/wiring/legacy-session-controls-composition';
export type { AuthOperationContext } from './lib/auth-env.port';
export { SDK_TOKENS } from './lib/di/tokens';
export type {
  SdkCliAgentOwnerLookup,
  SdkSessionLivenessLookup,
} from './lib/di/tokens';
// Electron codex-runtime-composition.spec.ts constructs this adapter; hosts must override only nullable port tokens.
export {
  /** @internal Electron composition specs only. */
  CodexChatAdapter,
  type CodexChatAdapterPorts,
  type CodexChatScope,
  type CodexChatSessionLifecycle,
  type CodexChatDriverGate,
  type CodexChatDriverLease,
} from './lib/codex-app-server/codex-chat-adapter';
export {
  CodexChatAdapterError,
  isCodexChatAdapterError,
  isWebviewReportedError,
  type CodexChatAdapterErrorCode,
} from './lib/codex-app-server/codex-chat-adapter-error';
export {
  ProviderSessionChatAdapterError,
  isProviderSessionChatAdapterError,
  type ProviderSessionChatAdapterErrorCode,
  type ProviderSessionChatAdapterErrorOptions,
} from './lib/provider-session/provider-session-chat-adapter-error';
export {
  /** @internal Composition specs only; hosts resolve PROVIDER_SESSION_CHAT_ADAPTER. */
  ProviderSessionChatAdapter,
  type ProviderSessionChatAdapterDependencies,
} from './lib/provider-session/provider-session-chat-adapter';
export {
  createProviderSessionUsagePersistence,
  providerSessionUsageContribution,
  readProviderSessionStats,
} from './lib/provider-session/provider-session-usage-capture';
export { ProviderSessionUsageLedger } from './lib/provider-session/provider-session-usage-ledger';
export type {
  ProviderSessionAcquireRequest,
  ProviderSessionApprovalPrompt,
  ProviderSessionChatApprovalPresentation,
  ProviderSessionChatBinding,
  ProviderSessionChatIdentityPort,
  ProviderSessionChatPorts,
  ProviderSessionChatPrepared,
  ProviderSessionExecutionIdentity,
  ProviderSessionReleaseReason,
} from './lib/provider-session/provider-session-chat-ports';
export type { RuntimeAdmissionPort } from './lib/codex-app-server/routing-agent-adapter';
export type {
  SessionApprovalRouter,
  ProviderSessionApprovalOwnerSink,
  ProviderSessionApprovalReply,
} from './lib/codex-app-server/session-approval-router';
export type {
  NativeSessionControls,
  StreamlessFollowUpAdmission,
} from './lib/codex-app-server/session-runtime-router';
export type { SessionRuntimeIdentityLookup } from './lib/codex-app-server/session-runtime-identity';
export {
  legacyClaudeSessionRuntimeIdentity,
  resolveSessionRuntimeIdentity,
} from './lib/codex-app-server/session-runtime-identity';
export type { LegacySettingsPersistence } from './lib/codex-app-server/legacy-session-controls';
export {
  type CodexChatEventCallbacks,
  type CodexChatTurnIdentity,
} from './lib/codex-app-server/codex-chat-events';
export {
  presentCodexApproval,
  presentCodexTool,
} from './lib/codex-app-server/codex-tool-presentation';
export { HostAttentionCoordinator } from './lib/permission/host-attention-coordinator';
// Native Codex questions reuse Claude's AskUserQuestion service and registry.
export {
  AskUserQuestionService,
  ASK_USER_QUESTION_IDLE_TIMEOUT_MS,
} from './lib/permission/ask-user-question.service';
export { PendingResponseRegistry } from './lib/permission/pending-response-registry';
export type { SdkDIToken } from './lib/di/tokens';
export {
  SubagentMessageDispatcher,
  SUBAGENT_DISPATCHER_TOKEN,
} from './lib/helpers';
export { CompactionCallbackRegistry } from './lib/helpers';
export { isChildExitProved, spawnedChildPid } from './lib/helpers';
export type {
  ManualCompactAdmission,
  ManualCompactDecision,
} from './lib/helpers';
export {
  SubagentBudgetStopCallbackRegistry,
  type SubagentBudgetStopCallback,
  type SubagentBudgetStopPayload,
} from './lib/helpers/subagent-budget-stop-callback-registry';
// The 8th `SdkMessageTransformer` constructor argument. Exported because a
// consumer that constructs the transformer directly — `auth-providers`' Codex
// stream-parity spec — cannot reach the internal helpers barrel.
export { CompactionBoundaryGenerationRegistry } from './lib/helpers';
export { SubagentStopNotices } from './lib/helpers/compaction/subagent-stop-notices';
export { insideNotesWorkspace } from './lib/helpers/compaction/subagent-notes-path';
export {
  SessionTurnStateRegistry,
  toTurnStateEvent,
  type TurnStopSnapshot,
  type TurnFailureSnapshot,
} from './lib/helpers';
export { SessionLifecycleManager } from './lib/helpers';
export { SessionRegistry } from './lib/helpers/session-lifecycle/session-registry.service';
export type {
  BotTurnDispatch,
  BotTurnDispatchListener,
} from './lib/helpers/session-lifecycle/session-stream-pump.service';
export {
  isRootBusy,
  whenRootQuiet,
} from './lib/helpers/session-lifecycle/root-quiet';
export { SessionTitleService } from './lib/helpers';
export {
  CallbackRegistryBase,
  type CallbackRegistryCallback,
} from './lib/helpers';
export {
  SessionEndCallbackRegistry,
  SESSION_END_CAUSES,
  SessionEndCauseSchema,
  parseSessionEndCause,
  type SessionEndCause,
  type SessionEndCallback,
  type SessionEndPayload,
  SessionActivityRegistry,
  type SessionActivityCallback,
  type SessionActivityPayload,
  SubagentStopCallbackRegistry,
  type SubagentStopCallback,
  type SubagentStopPayload,
  PostToolUseCallbackRegistry,
  type PostToolUseCallback,
  type PostToolUsePayload,
  SubagentToolStartCallbackRegistry,
  type SubagentToolStartPayload,
  PostToolUseHookHandler,
  SessionIdResolvedCallbackRegistry,
  AgentNoticeCallbackRegistry,
  type SessionIdResolvedPayload,
  type SessionIdResolvedRegistryCallback,
  SessionMcpStatusCallbackRegistry,
  classifyCliNotice,
  CLAUDE_AI_CONNECTORS_DISABLED_MARKER,
  type SessionMcpStatusEvent,
  type SessionMcpServersPayload,
  type SessionCliNoticePayload,
  type SessionMcpStatusRegistryCallback,
  McpServerBackoffService,
  STDERR_MCP_FAILURE_PATTERN,
  type McpServerBackoffRecord,
  type McpServerBackoffOptions,
  SessionStartCallbackRegistry,
  type SessionStartCallback,
  type SessionStartPayload,
  type SessionStartSource,
  SessionStartHookHandler,
  UserPromptSubmitCallbackRegistry,
  type UserPromptSubmitCallback,
  type UserPromptSubmitPayload,
  UserPromptSubmitHookHandler,
  UserPromptExpansionCallbackRegistry,
  type UserPromptExpansionCallback,
  type UserPromptExpansionPayload,
  UserPromptExpansionHookHandler,
  StopCallbackRegistry,
  type StopCallback,
  type StopPayload,
  StopHookHandler,
  StopFailureHookHandler,
  SubagentStopHookHandler,
  isStopFailureHook,
  isSubagentStopHook,
  narrowTerminalReason,
  SessionEndHookCallbackRegistry,
  type SessionEndHookCallback,
  type SessionEndHookPayload,
  SessionEndHookHandler,
  ToolFailureCallbackRegistry,
  type ToolFailureCallback,
  type ToolFailurePayload,
  ToolFailureHookHandler,
  CuratorRateLimitService,
  type RateLimitDecision,
  type RateLimitSnapshot,
} from './lib/helpers';
export {
  CompactionHookHandler,
  type CompactionStartCallback,
  isPostCompactHook,
} from './lib/helpers';
export { CompactionConfigProvider } from './lib/helpers';
// Plan limits (TASK_2026_596)
export {
  SessionPlanLimitCallbackRegistry,
  type SessionPlanLimitEvent,
  type SessionPlanLimitSignal,
} from './lib/helpers/plan-limits/session-plan-limit-callback-registry';
export {
  mapClaudePlanLimitMessage,
  claudeModelFamily,
  billingFromRateLimitInfo,
  type ClaudePlanLimitEvidence,
  type ClaudePlanLimitMapping,
  type ClaudeTurnBilling,
} from './lib/helpers/plan-limits/claude-rate-limit.mapper';
export type {
  SessionQuotaProbe,
  SessionQuotaRoute,
  ClaudePlanUsage,
} from './lib/helpers/plan-limits/session-quota-probe.service';
export {
  CLAUDE_IDLE_USAGE_PROBE_TIMEOUT_MS,
  type ClaudeIdleUsageProbe,
  type ClaudeIdleUsageProbeOptions,
  type ClaudeIdleUsageOutcome,
} from './lib/helpers/plan-limits/claude-idle-usage-probe.service';
export { parseQuotaOwnerRef } from './lib/helpers/plan-limits/quota-owner-ref.schema';
export {
  adviseSubagentResume,
  buildBudgetResumeRefusal,
  type SubagentBudgetMonitor,
  type AgentBudgetState,
  type SubagentResumeAdvice,
  type SubagentResumeAdviceInput,
} from './lib/helpers';
export { SdkModuleLoader, SubagentHookHandler } from './lib/helpers';
export {
  NextTurnReminderQueue,
  type ReminderTicket,
} from './lib/helpers/next-turn-reminder.queue';
export {
  PlanApprovedCallbackRegistry,
  type PlanApprovedPayload,
} from './lib/helpers/plan-approved-callback-registry';
export {
  SdkAdapterEvents,
  type SdkAdapterInitializedEvent,
  type SdkAdapterDisposedEvent,
  type SdkAdapterConfigChangedEvent,
  type SdkAdapterAuthFileChangedEvent,
  type SdkAdapterCompactionCompleteEvent,
  type SdkAdapterTurnEndedEvent,
  type SdkAdapterTurnFailedEvent,
  type SdkAdapterSubagentEndedEvent,
} from './lib/helpers';
export type { SdkQueryOptions } from './lib/helpers';
// The flag-tier serializer and the session-name builder are consumed by
// `cli-agent-runtime` for its own Ptah CLI spawns. Both call sites must share
// ONE definition, so the public barrel is the only route in.
export {
  buildFlagSettingsArg,
  CROSS_SESSION_INBOUND_VALUES,
  type CrossSessionInbound,
  buildSessionName,
  buildUniqueSuffix,
  deriveWorkspaceLabel,
  type SessionNameInput,
} from './lib/helpers';
export { buildSafeEnv } from './lib/helpers/build-safe-env';
// The two env models of the provider-auth redesign (#1715). Both artifacts
// come from one module so their disjointness invariant stays checkable.
export {
  BUILD_SAFE_ENV_PLATFORM_NAMES,
  hostEnvAllowlist,
  hostEnvAllowlistNames,
  providerEnvStripSet,
  stripProviderEnv,
} from './lib/helpers/host-env-allowlist';
export {
  AmbientEnvSeed,
  resetSharedAmbientEnvSeedForTests,
  sharedAmbientEnvSeed,
} from './lib/helpers/ambient-env-seed';
export {
  ambientRoutingNotice,
  composeChildEnv,
  composeNamedRouteChildEnv,
  describeAmbientRouting,
  shouldReportAmbientRouting,
  resetReportedAmbientRoutesForTests,
  type AmbientRoutingNotice,
  type ChildEnv,
} from './lib/helpers/compose-child-env';
// The capability-policy rules (TASK_2026_560, C5), shared with the Ptah CLI spawn path so it enforces ONE definition.
export {
  capabilityFlagsFor,
  capabilityIsolationOptions,
  filterMcpServersByPolicy,
  resolveSessionCapabilityPolicy,
  unverifiedCapabilityPolicy,
  withClaudeBuiltinSkillDenials,
} from './lib/helpers/sdk-query-options-builder';
// Strict MCP when the gateway serves `ptah` (TASK_2026_979 C11), shared with the Claude lanes.
export { gatewayServesPtah } from './lib/helpers/gateway-session-wiring';
// Claude built-ins Ptah turns off by default (TASK_2026_853, A-1), shared with
// the Claude lanes and the settings RPC so all three apply ONE catalog.
export {
  CLAUDE_BUNDLED_SKILL_IDS,
  CLAUDE_BUNDLED_SKILLS,
  CLAUDE_BUILTIN_TOOLS,
  CLAUDE_BUILTIN_TERMINAL_SKILLS,
  CLAUDE_BUILTIN_TOOL_IDS,
  CLAUDE_BUILTIN_TERMINAL_SKILL_IDS,
  CLAUDE_BUILTIN_SETTING_KEYS,
  PROTECTED_CLAUDE_TOOLS,
  SYNCED_CLAUDE_SKILL_PREFIX,
  isSyncedClaudeSkillId,
  syncedClaudeSkillId,
  normalizeClaudeBuiltinIds,
  readClaudeBuiltinOptIns,
  readClaudeBuiltinOptInSettings,
  resolveClaudeBuiltinPolicy,
  withoutCollidingBuiltinSkillDenials,
  type ClaudeBuiltinSkillCollisionResult,
  type ClaudeBuiltinSkillKeptVisible,
  type ClaudeSameNameSkills,
  type ClaudeSkillSourceKind,
  type ClaudeBuiltinToolRow,
  type ClaudeBuiltinSkillRow,
  type ClaudeBuiltinPolicy,
  type ClaudeBuiltinPolicyInput,
  type ClaudeBuiltinOptIns,
} from './lib/helpers/claude-builtin-catalog';
// A bare built-in skill denial must never hide a same-name user skill
// (TASK_2026_853 review fix R1); the three session paths share this guard.
export {
  discoverClaudeSkillNames,
  guardClaudeBuiltinSkillDenials,
  type ClaudeSkillDiscoveryInput,
  type ClaudeSkillNameDiscovery,
} from './lib/helpers/claude-skill-name-discovery';
// claude.ai account-synced skills, hidden by default under their qualified
// `anthropic-skills:<name>` key (TASK_2026_853, Phase B); shared with the
// Claude lanes and the settings RPC.
export {
  readSyncedClaudeSkills,
  resolveClaudeConfigDir,
  type SyncedClaudeSkill,
} from './lib/helpers/synced-claude-skills.reader';
export {
  redactMcpUrl,
  redactMcpOverrideMap,
  redactMcpErrorText,
} from './lib/helpers';
export {
  TIER_ENV_VAR_MAP,
  TIER_METADATA_ENV_VAR_MAP,
  ALL_TIER_ENV_KEYS,
  buildTierEnvDefaults,
  buildTierCapabilityEnv,
  SdkModelService,
  MemoryPromptInjector,
  CodeSymbolPromptInjector,
} from './lib/helpers';
export { renderMemorySnapshot } from './lib/helpers/memory-block-renderer';
export type { ModelTier, EnvMappedTier, ApiModelsRead } from './lib/helpers';
export {
  ANTHROPIC_PROVIDERS,
  DEFAULT_PROVIDER_ID,
  ANTHROPIC_DIRECT_PROVIDER_ID,
  getAnthropicProvider,
  getAllAnthropicProviders,
  getProviderBaseUrl,
  getProviderAuthEnvVar,
  setCustomProviderEntries,
  clearCustomProviderEntries,
  getCustomProviderEntries,
  getCustomProviderEntry,
  isCustomProviderId,
  customEntryToAnthropicProvider,
  CustomProviderEntrySchema,
  CustomProviderEntriesSchema,
  CUSTOM_PROVIDER_LANES,
} from '@ptah-extension/shared';
export type {
  AnthropicProvider,
  AnthropicProviderId,
  CustomProviderEntry,
  CustomProviderLane,
  CustomProviderPricing,
  SetCustomProviderEntriesResult,
} from '@ptah-extension/shared';
export { ClaudeCliDetector } from './lib/detector/claude-cli-detector';
export {
  resolveCodexNativeBinaryPath,
  withAsarUnpackedTwin,
} from './lib/detector/codex-native-binary-path';
export {
  assembleSystemPrompt,
  buildModelIdentityPrompt,
  // The one builder of the output-style FLAG tier. Exported so the CLI-agent
  // spawn path in `cli-agent-runtime` reuses it instead of growing a second
  // definition of `Options.settings`.
  buildFlagSettings,
  getActiveProviderId,
  // The one translation of compaction settings into runtime controls, shared
  // by the interactive builder and the CLI-agent spawn path.
  resolveAutoCompactControl,
  isValidAutoCompactWindow,
  SDK_AUTO_COMPACT_WINDOW_MIN,
  SDK_AUTO_COMPACT_WINDOW_MAX,
} from './lib/helpers';
export type {
  AssembleSystemPromptInput,
  SystemPromptAssemblyResult,
  AutoCompactSettings,
  AutoCompactControlInput,
} from './lib/helpers';
export {
  PTAH_CORE_SYSTEM_PROMPT,
  PTAH_CORE_SYSTEM_PROMPT_TOKENS,
  PTAH_MCP_SUBSTITUTION_SECTION,
} from './lib/prompt-harness';
export {
  PTAH_UI_HINT,
  PTAH_UI_HINT_CODEX,
  routeSurfaceRequest,
  surfaceHookGuidance,
  type SurfaceRequestKind,
  type SurfaceRoute,
  type SurfaceRouteOptions,
  VISUAL_REPORTS_FORM_TABLE,
  VISUAL_REPORTS_TEXT,
  VISUAL_REPORTS_TEXT_CODEX,
  visualReportsActive,
  type VisualReportsGateSession,
} from './lib/prompt-harness';
export { PluginLoaderService } from './lib/helpers';
export {
  discoverPluginSkills,
  formatSkillsForPrompt,
  type PluginSkillInfo,
} from './lib/helpers';
export { SlashCommandInterceptor } from './lib/helpers';
export type { SlashCommandResult, SlashCommandConfig } from './lib/helpers';
export { SettingsExportService } from './lib/settings-export.service';
export { SettingsImportService } from './lib/settings-import.service';
export type { SettingsImportOptions } from './lib/settings-import.service';
export {
  SETTINGS_EXPORT_VERSION,
  KNOWN_PROVIDER_IDS,
  KNOWN_CONFIG_KEYS,
  SECRET_KEYS,
  providerSecretKey,
  countPopulatedSecrets,
} from './lib/types/settings-export.types';
export type {
  PtahSettingsExport,
  SettingsImportResult,
  KnownProviderId,
  KnownConfigKey,
} from './lib/types/settings-export.types';
export { SdkStreamProcessor } from './lib/stream-processing';
export type {
  SdkStreamProcessorConfig,
  StreamEventEmitter,
  StreamEvent,
  PhaseTracker,
  StreamProcessorResult,
} from './lib/stream-processing';
export { PTAH_MCP_PORT, setPtahMcpPort } from './lib/constants';
export {
  HARNESS_PREFLIGHT_TOKEN,
  type HarnessPreflightRequest,
  type IHarnessPreflight,
} from './lib/harness/harness-preflight.port';
export {
  HarnessPolicySync,
  type HarnessPolicySyncResult,
} from './lib/harness/harness-policy-sync';
export {
  CapabilityPolicyUnknownError,
  type EffectivePluginConfig,
  type PluginLoaderInitOptions,
  type PluginSourceDescriptor,
} from './lib/helpers/plugin-loader.service';
export {
  wireSessionMetadataEvents,
  type WireSessionMetadataEventsContext,
  type SessionMetadataEventPlatform,
} from './lib/wiring/session-metadata-events';
export {
  MAX_PEER_MESSAGE_LENGTH,
  PEER_SEND_ACCEPTANCE_CAVEAT,
  PeerSessionDirectory,
  PeerSessionMessenger,
  PeerSessionRecordSchema,
  ProcessStartTimeProbe,
  composePeerMessageRequest,
  currentPidDomain,
  decodeStartFingerprint,
  peerSessionRegistryDirectory,
  recordStartFingerprint,
  resolveName,
  resolveUnreachableReason,
  scanPeerSessionRegistry,
  type PeerMessageTarget,
  type PeerSessionListOptions,
  type PeerSessionRecord,
  type PeerSessionSendInput,
} from './lib/peer-sessions';

export const AGENT_SDK_VERSION = '0.0.1';
export { applyClaudeAccountRouteEnv } from './lib/helpers/claude-account-route-env';
export {
  CLAUDE_CERTIFIED_ENV_KEYS,
  claudeSubscriptionFamily,
  claudeVersionIdentity,
  compareClaudeVersions,
  CLAUDE_SETTINGS_SAFE_ENV_KEYS,
  ClaudeCertifiedLaunchRefusal,
  assertCertifiedLaunch,
  buildCertifiedClaudeEnv,
  claudePersonalLoginCheck,
  claudePersonalLoginPassed,
  type ClaudeLoginSubscriptionClass,
  type ClaudePersonalLoginCheck,
  type ClaudeRunningLoginInfo,
  certifiedEnvDigest,
  certifiedNamedEnv,
  claudeSettingsOverride,
  isCertifiedClaudeEnvKey,
  isClaudeSettingsEnvKeyAllowed,
  type ClaudeActualLaunch,
  type ClaudeCertifiedLaunchRefusalCode,
  type ClaudeRunPolicyKey,
} from './lib/helpers/claude-certified-launch';
export { claudeIdentityReference } from './lib/helpers/claude-identity-reference';
export {
  CLAUDE_MCP_INITIALIZE_MIN_VERSION,
  McpServersDeliveryRefusal,
  type McpServersDeliveryRefusalReason,
  claudeSupportsMcpInitializeDelivery,
  secureMcpServersDelivery,
  type SecureMcpServersDeliveryInput,
} from './lib/helpers/mcp-servers-delivery';
export * from './lib/helpers/named-account-prompt-gate';
// Named Claude account host bindings (TASK_2026_719 B17): a certifying host
// replaces the null defaults `registerSdkServices` binds to these tokens.
export { SDK_NAMED_ACCOUNT_PERSISTENCE } from './lib/helpers/sdk-query-runner.service';
export type { NamedAccountPersistencePort } from './lib/helpers/session-lifecycle/session-query-executor.service';
export {
  SDK_SESSION_IMPORT_BINDING_LOOKUP,
  type SessionImportBindingLookup,
} from './lib/session-importer.service';

export { ProviderTurnEndError } from './lib/helpers/no-activity-watchdog';

// Host-side knowledge injection (TASK_2026_2577 B6b). One injector, one token
// budget, three seams; the host wires it into the PreToolUse and
// UserPromptSubmit hooks.
export {
  KnowledgePromptInjector,
  type KnowledgeInjectionRequest,
} from './lib/helpers/knowledge-prompt-injector';
export {
  buildKnowledgePromptBlock,
  createKnowledgeInjectionGate,
  isKnowledgeInjectionTool,
  KNOWLEDGE_PROMPT_SEAM_TOOL,
  type KnowledgePromptBlockInput,
  knowledgeQueryFromToolInput,
  KNOWLEDGE_INJECTION_BUDGET_MS,
  KNOWLEDGE_INJECTION_HOOK_MATCHER,
  type KnowledgeInjectionGate,
  type KnowledgeInjectionGateOptions,
} from './lib/helpers/knowledge-injection-gate';

// Delegate-first edit gate (TASK_2026_2604): session records, the lane ports
// that the lane runtime reports to, and the shell command classifier.
export { DelegateFirstService } from './lib/delegate-first/delegate-first.service';
export type {
  DelegateFirstKind,
  DelegateFirstMode,
  LaneAvailabilitySnapshot,
  LaneAvailabilitySource,
  LaneChangesEvent,
  LaneEndedEvent,
  LaneTerminalPort,
  SessionRef,
  SpawnFailureCause,
} from './lib/delegate-first/delegate-first.types';
export { classifyShellCommand } from './lib/delegate-first/shell-write-classifier';

// Remote chat engine (TASK_2026_2589). Plain factories with explicit wiring;
// nothing composes them in production yet.
export { createRemoteAdmission, withRemoteQuery } from './lib/remote-admission';
export { decideRemoteEdit } from './lib/permission/prompt-settlement';
export type {
  Admission as RemoteEngineAdmission,
  Answer as RemoteEngineAnswer,
  EngineHandle as RemoteEngineHandle,
  EngineItem as RemoteEngineItem,
  EnginePort as RemoteEnginePort,
  RecoveryOwner as RemoteEngineRecoveryOwner,
  Respondent as RemoteEngineRespondent,
  RemoteAdmissionWiring,
  RemoteQueryBinding,
} from './lib/remote-admission.types';
export type { ProcessHost } from './lib/helpers/session-lifecycle/process-ownership';
