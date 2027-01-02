/**
 * @ptah-extension/chat-state — Per-tab chat state model and TabManagerService.
 *
 * Boundary: tagged `scope:webview` + `type:data-access`. Per Nx
 * `enforce-module-boundaries`, this lib can only depend on
 * `type:data-access` and `type:util` libs (currently
 * `@ptah-extension/chat-types` and `@ptah-extension/shared`). Cross-cutting
 * dependencies on `type:core` services are inverted via DI tokens
 * (`MODEL_REFRESH_CONTROL`).
 */
export {
  TabManagerService,
  ABORT_REASON_SUPERSEDED,
  ABORT_REASON_TAB_RESET,
  type ClosedTabEvent,
  type AgentSessionAdoptionMode,
  type AgentSessionAdoptionResult,
  type SessionHandoffAdoptionResult,
  type TerminalTurnPulse,
  type TerminalTurnClassification,
} from './lib/tab-manager.service';
export { WorkflowSessionIndexService } from './lib/workflow-session-index.service';
export { SessionTurnActivityStore } from './lib/session-turn-activity.store';
export { isActiveWorkspaceTabSet } from './lib/active-workspace-tab-set';
export {
  consumeLegacySetupTabs,
  type LegacySetupTab,
  type LegacySetupWorkflow,
  validCommandCenterOrigin,
} from './lib/tab-persistence';
export {
  TabWorkspacePartitionService,
  type WorkspaceTabSet,
  type TabLookupResult,
  type WorkspaceRemovalEvent,
} from './lib/tab-workspace-partition.service';
export {
  ConfirmationDialogService,
  type ConfirmationDialogOptions,
  type ConfirmationDialogCheckbox,
  type ConfirmationDialogResult,
} from './lib/confirmation-dialog.service';
export {
  MODEL_REFRESH_CONTROL,
  type ModelRefreshControl,
} from './lib/model-refresh-control';
export {
  COMMAND_CENTER_ORIGIN_STAMP,
  type CommandCenterOriginStamp,
} from './lib/command-center-origin-stamp';
export type { LiveModelStatsPayload } from './lib/tab-state.types';
export { isValidSessionStatsSnapshot } from './lib/session-stats-snapshot';
export { contextFillStats } from './lib/live-context-stats';
export {
  resolveTabModel,
  resolveTabEffort,
  type ResolvedTabModel,
  type ResolvedTabEffort,
  type TabSettingOrigin,
} from './lib/tab-session-settings';
export {
  TabId,
  ConversationId,
  BackgroundAgentId,
  SurfaceId,
  type ClaudeSessionId,
} from './lib/identity/ids';
export {
  ConversationRegistry,
  type ConversationRecord,
  type CompactionMarkerRecord,
  type CompactionStatePatch,
  type CompactionStateView,
} from './lib/conversation-registry.service';
export { TabSessionBinding } from './lib/tab-session-binding.service';
export {
  createTabOwner,
  readTabTarget,
  replaceTabOwner,
  type ResolveOwner,
  type TabOwner,
  type TabTargetRecord,
} from './lib/tab-owner';
export {
  SessionLivenessRegistry,
  type LivenessStatus,
} from './lib/session-liveness.registry';
export {
  SurfaceSessionStatsRegistry,
  type SurfaceSessionStats,
} from './lib/surface-session-stats.registry';
export {
  SessionMcpStatusRegistry,
  MCP_STATUS_MAP_LIMIT,
  type SessionMcpStatus,
} from './lib/session-mcp-status.registry';
export {
  QueuedFollowUpStore,
  type QueuedFollowUpEntry,
  type QueuedFollowUpOutcome,
  type QueuedFollowUpPhase,
  type QueuedFollowUpRef,
} from './lib/queued-follow-up.store';
export {
  BotTabStateStore,
  type BotUnavailableReason,
} from './lib/bot-tab-state.store';
export type {
  OpenBotTabRequest,
  OpenBotTabResult,
  RebindBotTabRequest,
} from './lib/bot-tab';
export { ChildTabCloseService } from './lib/child-tab-close.service';
export {
  AUTO_SESSION_TITLE_MAX_LENGTH,
  DEFAULT_SESSION_NAME_PATTERN,
  deriveSessionTitle,
  workspaceLabelFromPath,
} from './lib/session-identity';
export {
  COMMAND_CENTER_PERSONA,
  COMMAND_CENTER_ORCHESTRATOR_RULES,
  CHAT_DELEGATE_FIRST_PERSONA,
  commandCenterSessionRoleFor,
  commandCenterPersonaFor,
  chatDelegateFirstModeFor,
  sessionPersonaFor,
  delegateFirstProviderSupported,
  knownDelegateFirstProviderFor,
  type DelegateFirstProviderContext,
} from './lib/command-center-persona';
export {
  CommandCenterRecordsService,
  type CommandCenterLastSession,
  type CommandCenterRunManifest,
} from './lib/command-center-records';
export {
  CommandCenterSendLockService,
  type CommandCenterSendLockState,
} from './lib/command-center-send-lock.service';
export {
  VoiceOwnerService,
  type SessionVoice,
  type VoiceClaim,
  type VoiceControls,
  type VoiceOwner,
  type VoicePresence,
  type VoicePresenceState,
  type VoiceReleaseReason,
  type VoiceSurface,
} from './lib/voice-owner.service';
