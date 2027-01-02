/**
 * @ptah-extension/rpc-handlers
 *
 * Shared RPC handler classes for the Ptah Extension.
 * These handlers are platform-agnostic (no vscode imports) and can be
 * used by both VS Code and Electron applications.
 */

export { SessionDriverLockCoordinator } from './lib/chat/session/session-driver-lock-coordinator';
export { ChildTabCloseCoordinator } from './lib/handlers/child-tab-close-coordinator';
export { SessionHandoffCloser } from './lib/handlers/session-handoff-closer';
export {
  SKILL_RECOMMENDATION_SERVICE,
  SKILL_JUDGE_SERVICE,
  SKILL_DRAFT_GENERATION_SERVICE,
  SKILL_PROJECT_GUIDANCE_SERVICE,
  SKILL_SELECTION_SERVICE,
  SKILL_CONSENT_SERVICE,
} from './lib/di/tokens';
export {
  SkillJudgeService,
  SkillDraftGenerationService,
  type SkillJudgeInputItem,
  type SkillJudgeRequest,
} from './lib/skills-sh/services';

export {
  AgentRpcHandlers,
  AgentMessageRpcHandlers,
  isValidSendMessageParams,
  SEND_MESSAGE_IDEMPOTENCY_KEY_MAX_CHARS,
  AgentOutcomeRpcHandlers,
  CapabilityMatrixRpcHandlers,
  RoutingEvidenceRpcHandlers,
  AnalyticsRpcHandlers,
  DecisionModelCatalogRpcHandlers,
  CommandRpcHandlers,
  FileSystemRpcHandlers,
  FilePickerRpcHandlers,
  ImagePickerRpcHandlers,
  SessionRpcHandlers,
  ContextRpcHandlers,
  AUTOCOMPLETE_ANTIGRAVITY_LOOKUP,
  type AntigravityCommandLookup,
  AutocompleteRpcHandlers,
  SubagentRpcHandlers,
  LlmRpcHandlers,
  BootRpcHandlers,
  PluginRpcHandlers,
  PtahCliRpcHandlers,
  SetupRpcHandlers,
  WizardGenerationRpcHandlers,
  ConfigRpcHandlers,
  ChatRpcHandlers,
  ConfigScopeRpcHandlers,
  AuthRpcHandlers,
  EnhancedPromptsRpcHandlers,
  QualityRpcHandlers,
  ProviderRpcHandlers,
  WebSearchRpcHandlers,
  HarnessRpcHandlers,
  McpDirectoryRpcHandlers,
  CapabilityRpcHandlers,
  OutputStyleRpcHandlers,
  SkillsShRpcHandlers,
  GitRpcHandlers,
  WorkspaceRpcHandlers,
  SettingsRpcHandlers,
  AttentionRpcHandlers,
  UsageRpcHandlers,
  MemoryRpcHandlers,
  MemRpcHandlers,
  CorpusRpcHandlers,
  KnowledgeRpcHandlers,
  toWireInjectedPayload,
  SkillsSynthesisRpcHandlers,
  CronRpcHandlers,
  ReviewRpcHandlers,
  EmbedderRpcHandlers,
  GatewayRpcHandlers,
  VoiceRpcHandlers,
  UpdateRpcHandlers,
  GitWatchRpcHandlers,
  PersistenceRpcHandlers,
  mintResetChallengeToken,
  IndexingRpcHandlers,
  TasksRpcHandlers,
  TasksHygieneRpcHandlers,
  SessionOrganizationRpcHandlers,
  SessionHandoffChainRpcHandlers,
  LanePlanLimitsRpcHandlers,
  CliSetupRpcHandlers,
  BrowserProfileRpcHandlers,
  LocalProviderHealthRpcHandlers,
  GithubSetupRpcHandlers,
  SpaceRpcHandlers,
  BROWSER_PROFILE_ADMIN_TOKEN,
  type IBrowserProfileAdmin,
  asAuthCommandRunner,
  ElectronFileOpenRpcHandlers,
  EditorRpcHandlers,
  FileViewRpcHandlers,
  FileEditRpcHandlers,
  FileLinkRootPolicy,
  CREDENTIAL_DENY_LIST,
  isCredentialPath,
} from './lib/handlers';
// Provider accounts (TASK_2026_712), next to LanePlanLimitsRpcHandlers above.
// Imported from its file: `lib/handlers/index.ts` is outside Batch 27b.
export { ProviderAccountRpcHandlers } from './lib/handlers/provider-account-rpc.handlers';
// Provider-session delete release (TASK_2026_2297 P8), bound by Electron.
export {
  SESSION_DELETE_TOKENS,
  type ProviderSessionDeleteRelease,
} from './lib/handlers/session-rpc.handlers';
/**
 * Path-policy surface exported for the HOSTS that must apply the same rules.
 *
 * `FileOpenRpcParamsSchema` and `checkLinkedPathForm` are consumed by the VS
 * Code `file:open` handler, which lives in the app rather than this library.
 * Exporting them keeps ONE definition of the wire shape and the form gate —
 * a second copy in the host is exactly how the two drift into disagreeing
 * about what a safe path looks like.
 */
export { FileOpenRpcParamsSchema } from './lib/handlers/file-open-rpc.schema';
export { resolveGuardedTaskFile } from './lib/handlers/file-link-root-policy';
export {
  checkLinkedPathForm,
  type LinkedFileResolution,
} from './lib/handlers/workspace-file-path';
export { ArtifactRpcHandlers } from './lib/handlers/artifact-rpc.handlers';
export { DisplayWindowRpcHandlers } from './lib/handlers/display-window-rpc.handlers';
export { GitWindowRpcHandlers } from './lib/handlers/git-window-rpc.handlers';
export type {
  DbHealthResult,
  DbHealthParams,
  DbResetParams,
  DbResetResult,
  AuthCommandRequest,
  AuthCommandResult,
  IAuthCommandRunner,
} from './lib/handlers';
export type {
  IPlatformCommands,
  IPlatformAuthProvider,
  ISaveDialogProvider,
  IModelDiscovery,
} from '@ptah-extension/platform-core';
export * from './lib/host-profile';
export * from './lib/verify-and-report';
export { migrateCursorApiKeyToSecrets } from './lib/migrations/cursor-api-key-migration';
export { runCursorApiKeyMigration } from './lib/migrations/run-cursor-api-key-migration';
export {
  registerSharedRpcHandlers,
  activateSessionLifecycleNotifier,
} from './lib/register-shared-rpc-handlers';
/** Registered by `registerSharedRpcHandlers`; exported for the DI guards. */
export { RecentWorkspacesService } from './lib/services/recent-workspaces.service';
export { InstallScopeMigrationService } from './lib/install-scope/install-scope-migration.service';
export { InstallScopeNoticeRpcHandlers } from './lib/install-scope/install-scope-notice-rpc.handlers';
/**
 * Key prefix of the per-session turn change sets. Exported for the Electron
 * worker storage, which keeps keys with this prefix out of its startup cache.
 */
export {
  TURN_CHANGE_SETS_BLOB,
  TURN_CHANGE_SETS_KEY_PREFIX,
} from './lib/chat/change-set/turn-change-set.store';
export { HARNESS_TOKENS, registerHarnessServices } from './lib/harness';
export { UserLaneSubmissionRecorder } from './lib/chat/session/user-lane-submission-recorder';
export { CHAT_TOKENS, registerChatServices } from './lib/chat';
export { ParentActivationHostAdapter } from './lib/chat/session/parent-activation-host.adapter';
/** Host pre-flight routing (TASK_2026_857); registered by Electron only. */
export {
  HostRoutingCoordinator,
  type AdmitUserTurnInput,
} from './lib/chat/host-routing/host-routing.coordinator';
export { registerHostRouting } from './lib/chat/host-routing/register-host-routing';
export { isAuthorizedWorkspace } from './lib/utils/workspace-authorization';

/**
 * The `agent:resumeCliSession` wire contract, exported so PRODUCERS of that
 * payload can be tested against the schema that will actually judge them
 * (TASK_2026_297).
 *
 * This is the first boundary schema exported from this lib and it is a
 * deliberate, narrow precedent: `ptah agent-cli resume` spent its entire life
 * sending a payload the backend could not route, and stayed green because its
 * only test mocked the transport and asserted call shape. A test that mocks the
 * transport must not be the only coverage of a value the transport validates —
 * so `apps/ptah-cli`'s spec now parses its real payload with this exact schema.
 *
 * Export only. Nothing about the schema or the handler changed; in particular
 * the `.min(1)` rules on `task` and `cliSessionId` are correct as written
 * (TASK_2026_296) and must not be relaxed to accommodate a caller.
 */
export {
  AgentResumeCliSessionParamsSchema,
  type AgentResumeCliSessionInput,
} from './lib/handlers/agent-rpc.schema';
export {
  createCodexChatHostPorts,
  resolveCodexBillingOwner,
  type CodexChatHostPorts,
  type CodexChatHostPortsDeps,
} from './lib/chat/codex-host/codex-chat-host-ports';
export {
  createChatRuntimeAdmission,
  type ChatRuntimeAdmissionDeps,
} from './lib/chat/session/chat-runtime-admission';
export { resolveSavedCodexPermissionLevel } from './lib/chat/codex-host/codex-saved-permission-level';
export {
  createCodexChatUserQuestions,
  type CodexChatUserQuestionsDeps,
} from './lib/chat/codex-host/codex-chat-user-questions';
export {
  createNativeSessionControls,
  createLegacySessionControlPorts,
  type NativeSessionControlsDeps,
  type LegacySessionControlPortsDeps,
  type SessionControlPersistenceDeps,
  type SessionControlSettings,
} from './lib/chat/codex-host/native-session-controls';
export {
  createCodexChatEventCallbacks,
  type CodexChatEventCallbacksDeps,
} from './lib/chat/codex-host/codex-chat-event-callbacks';
export {
  createCodexSessionSettingsRecord,
  type CodexSessionSettingsRecordDeps,
  CodexSessionSettingsError,
} from './lib/chat/codex-host/codex-session-settings-record';
export {
  createLegacyCodexSessionSettings,
  type LegacyCodexSessionSettingsDeps,
} from './lib/chat/codex-host/codex-legacy-session-settings';
export {
  ProviderSessionPool,
  ProviderSessionHistoryError,
  PROVIDER_SESSION_MAX_LIVE,
  type ProviderSessionPoolDeps,
  type ProviderSessionPoolRuntime,
  type ProviderSessionPoolRequest,
  type ProviderSessionPoolOpenContext,
  type ProviderSessionPoolReleaseReason,
  type ProviderSessionHistoryErrorReason,
} from './lib/chat/provider-session-host/provider-session-pool';
export type {
  CustomAcpAgentsPort,
  CustomAcpLaunch,
  CustomAcpOpen,
} from './lib/chat/provider-session-host/custom-acp-agents-port';
export type {
  ProviderSessionPidEntry,
  ProviderSessionPidLedger,
} from './lib/chat/provider-session-host/provider-session-pid-ledger';
export { ConnectionCheckRecorder } from './lib/utils/connection-check-recorder';
export {
  createProviderSessionOpenRequests,
  type ProviderSessionOpenInput,
  type ProviderSessionOpenRequestDeps,
  type ProviderSessionOpenRequests,
} from './lib/chat/provider-session-host/provider-session-open-request';
export {
  createProviderSessionChatHostPorts,
  type ProviderSessionChatHostPorts,
  type ProviderSessionChatHostPortsDeps,
} from './lib/chat/provider-session-host/provider-session-chat-host-ports';
export {
  createProviderSessionApprovalPresentation,
  type ProviderSessionApprovalPresentation,
  type ProviderSessionApprovalPresentationPorts,
} from './lib/chat/provider-session-host/provider-session-approval-presentation';
export {
  createProviderSessionHistoryPort,
  type ProviderSessionHistoryPortDeps,
} from './lib/chat/provider-session-host/provider-session-history-port';
export {
  createProviderSessionAuthStatusProbe,
  type ProviderSessionAuthLane,
  type ProviderSessionAuthProfile,
  type ProviderSessionAuthStatusProbe,
  type ProviderSessionAuthStatusRows,
} from './lib/chat/provider-session-host/provider-session-auth-status';
export {
  createProviderSessionNativeControls,
  type ProviderSessionNativeControlsDeps,
} from './lib/chat/provider-session-host/provider-session-native-controls';

export { registerBotAdapters } from './lib/bots/register-bot-adapters';
export {
  BOT_TRANSCRIPT_READER_TOKEN,
  type BotTranscriptReaderPort,
} from './lib/bots/bot-transcript-reader';
export {
  BOT_SESSION_OWNERSHIP_GUARD_TOKEN,
  BOT_SESSION_OWNED_MESSAGE,
  BotSessionOwnershipGuard,
  type BotOwnershipCheckIds,
  type BotOwnershipInspection,
} from './lib/bots/bot-session-ownership.guard';
export {
  BOT_CHAT_COMMAND_ROUTER_TOKEN,
  BOT_CHAT_METHOD_CLASSES,
  BotChatCommandRouter,
  type BotMethodClass,
} from './lib/bots/bot-chat-command.router';
export { createBotConversationChangedBroadcaster } from './lib/bots/bot-conversation-change-broadcaster';
export { createBotChangedBroadcaster } from './lib/bots/bot-change-broadcaster';
export {
  BotsRpcHandlers,
  type BotApplicationResolver,
  type BotConversationResolver,
  type BotConversationRpcSource,
  type BotsRpcHandlerOptions,
} from './lib/handlers/bots-rpc.handlers';
export {
  BotDraftsRpcHandlers,
  type BotDraftServiceResolver,
} from './lib/bots/drafts/bot-drafts-rpc.handlers';
export {
  registerBotDraftAdapters,
  registerBotDraftToolBindings,
  expireDueBotDrafts,
} from './lib/bots/drafts/register-bot-draft-adapters';

export * from './lib/remote-access';
export {
  REMOTE_GUARDED_CONTENT_METHODS,
  REMOTE_FILE_REFUSAL_MESSAGE,
  isRemoteCaller,
  isRemoteRestrictedPath,
} from './lib/remote-access/remote-file-access-policy';
