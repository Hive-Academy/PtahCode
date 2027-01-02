/**
 * Shared RPC Handler Classes.
 *
 * Platform-agnostic RPC handler classes that can be used by both
 * VS Code and Electron applications. These handlers have NO vscode imports
 * and depend only on library-level services via DI tokens.
 *
 * Tier 1 handlers: Zero refactoring needed (no vscode imports).
 * Tier 2 handlers: Refactored to use platform abstractions.
 */
export { AgentRpcHandlers } from './agent-rpc.handlers';
export {
  AgentMessageRpcHandlers,
  isValidSendMessageParams,
  SEND_MESSAGE_IDEMPOTENCY_KEY_MAX_CHARS,
} from './agent-message-rpc.handlers';
export { AgentOutcomeRpcHandlers } from './agent-outcome-rpc.handlers';
export { CapabilityMatrixRpcHandlers } from './capability-matrix-rpc.handlers';
export { RoutingEvidenceRpcHandlers } from './routing-evidence-rpc.handlers';
export { DecisionModelCatalogRpcHandlers } from './decision-model-catalog-rpc.handlers';
export { LanePlanLimitsRpcHandlers } from './lane-plan-limits-rpc.handlers';
export { CliSetupRpcHandlers } from './cli-setup-rpc.handlers';
export { BrowserProfileRpcHandlers } from './browser-profile-rpc.handlers';
export { LocalProviderHealthRpcHandlers } from './local-provider-health-rpc.handlers';
export { GithubSetupRpcHandlers } from './github-setup-rpc.handlers';
export { SpaceRpcHandlers } from './space-rpc.handlers';
export {
  BROWSER_PROFILE_ADMIN_TOKEN,
  type IBrowserProfileAdmin,
} from './browser-profile-admin.port';
export { BootRpcHandlers } from './boot-rpc.handlers';
export { PeerSessionRpcHandlers } from './peer-session-rpc.handlers';
export { SurfaceRpcHandlers } from './surface-rpc.handlers';
export { CommandRpcHandlers } from './command-rpc.handlers';
export {
  FileSystemRpcHandlers,
  FilePickerRpcHandlers,
  ImagePickerRpcHandlers,
} from './file-rpc.handlers';
export { SessionRpcHandlers } from './session-rpc.handlers';
export { ChildTabCloseCoordinator } from './child-tab-close-coordinator';
export { SessionHandoffCloser } from './session-handoff-closer';
export { ContextRpcHandlers } from './context-rpc.handlers';
export {
  AUTOCOMPLETE_ANTIGRAVITY_LOOKUP,
  AutocompleteRpcHandlers,
  type AntigravityCommandLookup,
} from './autocomplete-rpc.handlers';
export { SubagentRpcHandlers } from './subagent-rpc.handlers';
export { LlmRpcHandlers } from './llm-rpc-app.handlers';
export { PluginRpcHandlers } from './plugin-rpc.handlers';
export { PtahCliRpcHandlers } from './ptah-cli-rpc.handlers';
export { SetupRpcHandlers } from './setup-rpc.handlers';
export { WizardGenerationRpcHandlers } from './wizard-generation-rpc.handlers';
export { ConfigRpcHandlers } from './config-rpc.handlers';
export { ChatRpcHandlers } from './chat-rpc.handlers';
export { AuthRpcHandlers } from './auth-rpc.handlers';
export { asAuthCommandRunner } from './auth-command-runner';
export type {
  AuthCommandRequest,
  AuthCommandResult,
  IAuthCommandRunner,
} from './auth-command-runner';
export { EnhancedPromptsRpcHandlers } from './enhanced-prompts-rpc.handlers';
export { QualityRpcHandlers } from './quality-rpc.handlers';
export { ProviderRpcHandlers } from './provider-rpc.handlers';
export { WebSearchRpcHandlers } from './web-search-rpc.handlers';
export { HarnessRpcHandlers } from './harness-rpc.handlers';
export { McpDirectoryRpcHandlers } from './mcp-directory-rpc.handlers';
export { McpDirectoryImportRpcHandlers } from './mcp-directory-import-rpc.handlers';
export { CapabilityRpcHandlers } from './capability-rpc.handlers';
export { OutputStyleRpcHandlers } from './output-style-rpc.handlers';
export { SkillsShRpcHandlers } from './skills-sh-rpc.handlers';
export { GitRpcHandlers } from './git-rpc.handlers';
export { GitChangeSetRpcHandlers } from './git-change-set-rpc.handlers';
export { GitWorkflowRpcHandlers } from './git-workflow-rpc.handlers';
export { WorkspaceRpcHandlers } from './workspace-rpc.handlers';
export { SettingsRpcHandlers } from './settings-rpc.handlers';
export { AttentionRpcHandlers } from './attention-rpc.handlers';
export { UsageRpcHandlers } from './usage-rpc.handlers';
export { MemoryRpcHandlers } from './memory-rpc.handlers';
export { MemRpcHandlers } from './mem-rpc.handlers';
export { CorpusRpcHandlers } from './corpus-rpc.handlers';
export {
  KnowledgeRpcHandlers,
  toWireInjectedPayload,
} from './knowledge-rpc.handlers';
export { IndexingRpcHandlers } from './indexing-rpc.handlers';
export { SkillsSynthesisRpcHandlers } from './skills-synthesis-rpc.handlers';
export { CronRpcHandlers } from './cron-rpc.handlers';
export { ReviewRpcHandlers } from './review-rpc.handlers';
export { GatewayRpcHandlers } from './gateway-rpc.handlers';
export { VoiceRpcHandlers } from './voice-rpc.handlers';
export { UpdateRpcHandlers } from './update-rpc.handlers';
export { GitWatchRpcHandlers } from './git-watch-rpc.handlers';
export {
  PersistenceRpcHandlers,
  mintResetChallengeToken,
} from './persistence-rpc.handlers';
export {
  SessionLifecycleNotifier,
  type WebviewBroadcaster as SessionLifecycleWebviewBroadcaster,
} from './session-lifecycle-notifier';
export { PlanLimitsBroadcaster } from './plan-limits-broadcaster';
export type {
  DbHealthResult,
  DbHealthParams,
  DbResetParams,
  DbResetResult,
  DbReloadVecResult,
  DbOpenBindingFolderResult,
} from './persistence-rpc.handlers';
export { EmbedderRpcHandlers } from './embedder-rpc.handlers';
export { AnalyticsRpcHandlers } from './analytics-rpc.handlers';
export { TasksRpcHandlers } from './tasks-rpc.handlers';
export { TasksHygieneRpcHandlers } from './tasks-hygiene-rpc.handlers';
export { TasksEvidenceRpcHandlers } from './tasks-evidence-rpc.handlers';
export { SessionOrganizationRpcHandlers } from './session-organization-rpc.handlers';
export { SessionHandoffChainRpcHandlers } from './session-handoff-rpc.handlers';
export { ElectronFileOpenRpcHandlers } from './file-open-rpc.handlers';
export { EditorRpcHandlers } from './editor-rpc.handlers';
export { FileViewRpcHandlers } from './file-view-rpc.handlers';
export { FileEditRpcHandlers } from './file-edit-rpc.handlers';
export {
  FileLinkRootPolicy,
  CREDENTIAL_DENY_LIST,
  isCredentialPath,
} from './file-link-root-policy';

export { ConfigScopeRpcHandlers } from './config-scope-rpc.handlers';

export * from './bots-rpc.handlers';
