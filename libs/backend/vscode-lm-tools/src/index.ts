/**
 * VS Code Language Model Tools Library
 *
 * Provides Code Execution MCP server for Ptah API integration.
 */
export {
  PtahAPIBuilder,
  IDE_CAPABILITIES_TOKEN,
  BROWSER_CAPABILITIES_TOKEN,
  DESKTOP_CAPABILITIES_TOKEN,
} from './lib/code-execution/ptah-api-builder.service';
export {
  CodeExecutionMCP,
  type IMcpExternalCallerAccessUpdater,
  type McpRegistrationFailure,
  type McpSubagentRegistration,
} from './lib/code-execution/mcp-http/http-mcp-server.service';
export {
  mcpAttachmentObserver,
  type McpSessionEvidence,
  type McpSessionEvidenceKey,
} from './lib/code-execution/mcp-http/mcp-attachment-observer';
export { TreeSitterCodeOutliner } from './lib/code-execution/mcp-core/code-outliner.adapter';
export { McpCallerWorkspaceResolver } from './lib/code-execution/mcp-caller-workspace-resolver';
export { buildRouteCandidateSource } from './lib/code-execution/namespace-builders/route-namespace.builder';
export {
  composeEffectiveToolList,
  type EffectiveToolListDependencies,
} from './lib/code-execution/mcp-core/effective-tool-list';
// Choice of the runtime that executes `execute_code` runs. Hosts that ship a
// dedicated runtime pass its path at start.
export {
  configureSandboxRuntime,
  type SandboxRuntimeConfig,
} from './lib/code-execution/mcp-core/sandbox-runtime';
// The flags of the execution process, for the packed-app check of a host.
export { buildSandboxFlags } from './lib/code-execution/mcp-core/sandbox-process';
// The per-call MCP caller context (session, workspace, tool profile). Hosts
// and composition tests use it to run `ptah.*` calls as a given caller.
export { buildSessionNamespace } from './lib/code-execution/namespace-builders/session-namespace.builder';
export {
  getCallerSessionId,
  getCallerSpawnRoot,
  runWithMcpRequestContext,
} from './lib/code-execution/mcp-core/mcp-request-context';
// The `ptah_agent_list` Plan limits rows; the `$limits` host read builds its
// rows from the same function so both show the same text.
export {
  effectiveLaneState,
  formatPlanLimitRows,
  type AgentLimit,
} from './lib/code-execution/mcp-core/agent-limit.formatter';
export {
  killRunningChecks,
  runningCheckPids,
} from './lib/code-execution/mcp-core/run-check.tool';
export {
  DiagnosticsCacheInvalidator,
  DIAGNOSTICS_CACHE_INVALIDATOR,
  type DiagnosticsInvalidationPayload,
  type DiagnosticsInvalidationSource,
} from './lib/diagnostics/diagnostics-cache-invalidator.service';
export type {
  PtahAPI,
  BrowserRecordStartResult,
  BrowserRecordStopResult,
  Location,
  LspLocationReport,
  LspMechanism,
  HoverInfo,
  SignatureHelp,
  ActiveEditorInfo,
  CodeAction,
  VisibleRange,
} from './lib/code-execution/types';
export type { IIDECapabilities } from './lib/code-execution/namespace-builders/ide-namespace.builder';
export type {
  ToolResultCallback,
  MCPRequest,
  MCPResponse,
  MCPError,
  MCPNotification,
  MCPToolDefinition,
} from './lib/code-execution/mcp-core';
export {
  StdioTransport,
  StdioMcpServerService,
  createStdioMcpServer,
  MCP_PROTOCOL_VERSION,
  MCP_MVP_TOOL_NAMES,
  buildMcpMvpTools,
  registerMcpStdioServices,
  STDIO_MCP_SERVER_TOKEN,
  AgentToolDispatcher,
  type McpStdioNotifier,
  type StdioMcpServerConfig,
  type StdioMcpServerInfo,
  type McpMvpToolName,
  type ISessionSubmitHandler,
  type SessionSubmitCancellation,
} from './lib/code-execution/mcp-stdio';
export { PermissionPromptService } from './lib/permission/permission-prompt.service';
export {
  TavilySearchProvider,
  SerperSearchProvider,
  ExaSearchProvider,
  KeenableSearchProvider,
} from './lib/code-execution/services/providers';
export type {
  WebSearchProviderType,
  IWebSearchProvider,
  WebSearchFailureReason,
  WebSearchProviderOutcome,
  WebSearchAttributedResultItem,
} from './lib/code-execution/services/web-search-provider.interface';
export type {
  IBrowserCapabilities,
  BrowserSessionOptions,
} from './lib/code-execution/namespace-builders/browser-namespace.builder';
export type { IDesktopCapabilities } from './lib/code-execution/namespace-builders/desktop-namespace.builder';
export { classifyHost } from './lib/code-execution/namespace-builders/private-network';
export {
  canonicalPathInsideRoot,
  evaluateFileUrl,
  fileUrlFailsClosedLexically,
  readContainedWorkspaceFile,
  sameWorkspaceRoots,
  toolMayReadPage,
  ESCAPED_PAGE_MESSAGE,
  FILE_URL_BLOCKED_MESSAGE,
  MAX_CONTAINED_FILE_BYTES,
} from './lib/code-execution/namespace-builders/browser-file-url';
export type {
  ContainedFilePayload,
  FileUrlDecision,
} from './lib/code-execution/namespace-builders/browser-file-url';
export {
  BrowserApprovalCard,
  BrowserProfileRuntime,
  type BrowserProfileAdmin,
  type BrowserProfileRuntimeDeps,
} from './lib/code-execution/browser-policy';
export {
  BROWSER_PROFILE_HOST_TOKEN,
  type BrowserProfileHost,
} from './lib/code-execution/namespace-builders/browser-profile-gate';
export { ChromeLauncherBrowserCapabilities } from './lib/code-execution/services/chrome-launcher-browser-capabilities';
export { ScreenRecorderService } from './lib/code-execution/services/screen-recorder.service';
export { registerVsCodeLmToolsServices } from './lib/di';
export {
  ARTIFACT_NOTIFICATION_TOKEN,
  PROJECT_STATE_NOTIFICATION_TOKEN,
} from './lib/code-execution/mcp-http/http-mcp-server.service';
export {
  BOT_DRAFT_TOOLS_TOKEN,
  BOT_SESSION_PROBE_TOKEN,
  BOT_DRAFT_SESSION_LOOKUP_TOKEN,
  type BotDraftSessionLookup,
} from './lib/code-execution/mcp-core/bot-draft-tokens';
export {
  canListBotDraftTools,
  handleBotDraftToolCall,
  type BotDraftCaller,
  type BotDraftToolReply,
  type BotDraftToolsPort,
  type BotSessionProbe,
} from './lib/code-execution/mcp-core/bot-draft-tool-handlers';
export type { ProjectStateNotification } from './lib/code-execution/mcp-core/project-state-tool-handlers';
export {
  projectStateFilePath,
  readProjectState,
  seedProjectStateFile,
  updateProjectState,
} from './lib/project-state/project-state-io';
export type {
  ProjectStateIoOptions,
  ProjectStateIoUpdateResult,
  ProjectStateSeedFileResult,
} from './lib/project-state/project-state-io';

// Surface delivery and state tokens
export {
  createDashboardBroadcast,
  type DashboardSurfaceHost,
  type DashboardPushType,
} from './lib/code-execution/namespace-builders/dashboard-namespace.builder';
export { VSCODE_LM_TOOLS_TOKENS } from './lib/di';
export {
  SurfaceStateService,
  type SurfacePushHostProvider,
  type SurfaceAgentUpdateResult,
  type SurfaceMutationOutcome,
  type SurfaceSubmitBegin,
  type SurfaceSubmitTicket,
  type SurfaceSubmitDispatchOutcome,
  type SurfaceChangeRequest,
  type SurfaceSelectRequest,
  type SurfaceSubmitRequest,
  type SurfaceOperationStatusResult,
  type SurfaceActionResolution,
  type SurfaceStoreReadResult,
  type SurfaceAgentReadResult,
} from './lib/surface';
// TASK_2026_538 Batch 14 revision 1: the real MCP entry points for the
// surface tools, so a host-composition test can drive the actual namespace
// and tool-call mapping instead of calling SurfaceStateService directly.
// Only PtahAPIBuilder and the MCP dispatcher construct these in production;
// exporting them does not add a second entry point for the contract itself
// (that stays behind `@ptah-extension/shared/mcp-apps-contracts`).
export {
  buildSurfaceNamespace,
  type SurfaceNamespace,
  type SurfaceCaller,
  type SurfaceUpdateOutcome,
  type SurfaceGetStateOutcome,
} from './lib/code-execution/namespace-builders/surface-namespace.builder';
export {
  handleSurfaceToolCall,
  type SurfaceToolReply,
  type SurfaceToolName,
} from './lib/code-execution/mcp-core/surface-tool-handlers';
export {
  SURFACE_UPDATE_TOOL_NAME,
  SURFACE_GET_STATE_TOOL_NAME,
} from './lib/code-execution/mcp-core/surface-tools';

export * from './lib/code-execution/mcp-core/native-tool-bridge';
export { nativeToolKind } from './lib/code-execution/mcp-core/mcp-caller-policy';

export {
  SpaceStateService,
  SPACE_STATE_SERVICE,
} from './lib/space/space-state.service';

export {
  MAX_SKILL_DRAFT_CONTENT_BYTES,
  MAX_SKILL_DRAFTS_PER_SESSION,
  MAX_SKILL_DRAFTS_STORED,
  MAX_SKILL_DRAFTS_TOTAL,
  MAX_SKILL_SLUG_LENGTH,
  SKILL_DESTINATION_UNSAFE_ERROR_MESSAGE,
  SKILL_DRAFT_CHANGED_ERROR_MESSAGE,
  SKILL_DRAFT_NOT_FOUND_ERROR_MESSAGE,
  SKILL_EXISTS_ERROR_MESSAGE,
  TOO_MANY_SKILL_DRAFTS_MESSAGE,
  TOO_MANY_SKILL_DRAFTS_PER_SESSION_MESSAGE,
  TOO_MANY_SKILL_DRAFTS_STORED_MESSAGE,
  SKILL_DRAFTS_BUSY_MESSAGE,
  SkillDraftRefusalError,
  SkillDraftsBusyError,
  SkillDraftStore,
  assertNoSkillDestinationConflict,
  canonicalizeWorkspaceRoot,
  checkSkillDraftConflict,
  computeSkillDraftContentHash,
  renderHarnessSkillMarkdown,
  resolveSkillDestination,
  sameCanonicalWorkspacePath,
  sanitizeSkillSlug,
  validateAllowedTools,
  verifySkillDraftHash,
  writeHarnessSkillSource,
  type ResolvedSkillDestination,
  type SaveSkillDraftInput,
  type SkillDestinationConflictOptions,
  type SkillDraftErrorCode,
  type SkillDraftProposer,
  type SkillDraftRecord,
  type SkillDraftStoreLogger,
  type SkillDraftStoreOptions,
  type WriteHarnessSkillSourceResult,
} from './lib/code-execution/namespace-builders/skill-drafts';
