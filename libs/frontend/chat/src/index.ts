/**
 * Chat Library - Main Entry Point
 *
 * ARCHITECTURE: Chat feature library for Ptah Extension
 *
 * EXPORTS:
 * - Components: ChatComponent and related UI components
 * - Settings: SettingsComponent and AuthConfigComponent
 * - Services: Chat-specific services (ChatStateManagerService, FilePickerService)
 * - Types: AgentOption, ChatFile, FileSuggestion
 */

export * from './lib/components';
export * from './lib/settings';
export * from './lib/services';
export { CodexSignInBlockComponent } from './lib/settings/providers/connection-drawer/codex-sign-in-block.component';
export {
  CliSetupGuideComponent,
  type CliSetupGuidePhase,
} from './lib/settings/providers/cli-setup/cli-setup-guide.component';
export { isTabBusyGenerating } from './lib/services/chat-store/tab-busy';
export { CloudSpeechConsentService } from './lib/services/chat-voice/cloud-speech-consent.service';
export {
  BotTabLauncherService,
  type BotTabOpenRequest,
  type BotTabOpenResult,
} from './lib/services/bot-tab-launcher.service';
export { BOT_RENAME_REASON } from './lib/components/molecules/bot-tab-banner/bot-tab-labels';
export { BotConversationFeed } from './lib/services/bot-conversation-feed.service';
export { BotTabHistoryService } from './lib/services/bot-tab-history.service';
export { BotTabSyncService } from './lib/services/bot-tab-sync.service';
export { ChildTabCloseBlocker } from './lib/services/child-tab-close-blocker.service';
export * from './lib/directives';
export {
  ComposerAttachmentsService,
  type ComposerImage,
} from './lib/services/composer-attachments.service';
export { AttachmentTrayComponent } from './lib/components/molecules/attachment-tray/attachment-tray.component';
export { ComposerAttachMenuComponent } from './lib/components/molecules/composer-controls/composer-attach-menu.component';
export { LaneComposerComponent } from './lib/components/molecules/lane-composer/lane-composer.component';

export { UpdateDialogService } from './lib/update-dialog/update-dialog.service';
export { UpdateDialogComponent } from './lib/update-dialog/update-dialog.component';

export {
  ChangeSetStore,
  type ChangeSetMarks,
} from './lib/services/change-set/change-set.store';
export { ChangeSetActionsService } from './lib/services/change-set/change-set-actions.service';
/**
 * `KnowledgeInjectionStore` is a `MESSAGE_HANDLERS` entry for
 * `knowledge:injected` and must register at bootstrap: the host injects from a
 * hook, so a turn can carry knowledge before the transcript asks for any.
 */
export {
  KnowledgeInjectionStore,
  type KnowledgeInjectionRecord,
} from './lib/services/knowledge-injection.store';
/** Registered at bootstrap: `bots:draft-changed` refreshes open review cards. */
export {
  BotDraftClient,
  provideBotDraftClientMessageHandler,
} from './lib/services/bot-draft/bot-draft.client';
export { KnowledgeUsedStripComponent } from './lib/components/molecules/turn/knowledge-used-strip.component';
export {
  SessionGitStatsStore,
  sessionWorkingRoot,
} from './lib/services/session-git-stats/session-git-stats.store';
export { ChatGitSessionScopeSource } from './lib/services/session-git-scope/chat-git-session-scope.source';
export { SessionGitDockOpener } from './lib/services/session-git-scope/session-git-dock-opener.service';
export { GitWindowSync } from './lib/services/git-window/git-window-sync.service';
export { SessionWorktreeLookup } from './lib/services/session-git-scope/session-worktree-lookup.service';
export { ChatAgentFeedbackSender } from './lib/services/agent-feedback/chat-agent-feedback-sender.service';
export { AgentPermissionResponder } from './lib/services/agent-permission-responder';
export {
  LanePermissionView,
  COPILOT_ALWAYS_ALLOW_ONCE_TEXT,
  LANE_ANSWER_REFUSED_TEXT,
  LANE_WAITING_LABEL,
  toLanePermissionRequest,
  type LanePermissionViewSources,
} from './lib/services/lane-permission-view';
export {
  buildLaneSummary,
  LANE_KEY_PREFIX,
  laneKey,
  parseLaneKey,
} from './lib/components/molecules/compact-session/compact-lane-rows';
export { SESSION_CARD_ACTIONS } from './lib/tokens/session-context.token';
export { SESSION_FORCED_CARD } from './lib/tokens/session-context.token';
export { SESSION_START_GUARD } from './lib/tokens/session-context.token';
export type { SessionStartGuard } from './lib/tokens/session-context.token';
export { SESSION_STOP_HANDLER } from './lib/tokens/session-context.token';
export type { SessionStopHandler } from './lib/tokens/session-context.token';
export { StreamPresentationStore } from './lib/services/stream-presentation-store.service';
export type { SessionCardActions } from './lib/tokens/session-context.token';

export { RAIL_TRANSCRIPT_RETENTION } from './lib/tokens/session-context.token';
export { SESSION_READ_ONLY } from './lib/tokens/session-context.token';
export { SESSION_DISPLAY_DOCK } from './lib/tokens/session-context.token';
export { DisplayDockState } from './lib/services/display-dock/display-dock.state';
export type {
  DisplayDockSelection,
  DisplayDockTabState,
} from './lib/services/display-dock/display-dock.state';
// Detached Display window (TASK_2026_853_3401): the main renderer's sync, and
// the child window's root view and state handler (its own app config).
export {
  DisplayWindowSync,
  type DisplayWindowSource,
} from './lib/services/display-window/display-window-sync.service';
export { DisplayWindowComponent } from './lib/components/templates/display-window/display-window.component';
export { DisplayWindowStateHandler } from './lib/components/templates/display-window/display-window-state.handler';
export { RAIL_MIN_CONTENT_WIDTH } from './lib/components/templates/chat-view.component';
export { questionBelongsToTab } from './lib/services/question-visibility';
export {
  PROJECT_PAGE_HOST_AVAILABLE,
  usesProjectPage,
} from './lib/services/project-question-cards';
export { RailTranscriptRetentionCoordinator } from './lib/services/rail-transcript-retention-coordinator.service';
export {
  SESSION_WORKFLOW_ADDONS,
  sessionWorkflowKind,
  workflowAddonsFor,
  type SessionAddonSlot,
  type SessionWorkflowAddon,
} from './lib/tokens/session-workflow-addons.token';
export {
  injectSessionStatsSource,
  type SessionStatsHost,
  type SessionStatsSource,
} from './lib/services/session-stats/session-stats-source';
export {
  WorkspaceVitalsStore,
  type GitVitals,
  type WorkspaceReadiness,
  type WorkspaceVitalsHost,
} from './lib/services/vitals/workspace-vitals.store';
export type { ActivityVitals } from './lib/services/vitals/usage-vitals.view';
// Registered in MESSAGE_HANDLERS: `usage:ledgerChanged` marks its entries stale.
export { UsageVitalsCache } from './lib/services/vitals/usage-vitals.cache';
// Pure helpers the canvas hero shares with the store, so its `today` and spend
// format match the store's (`activity.today` is `localDayKey` too).
export {
  formatUsd,
  localDayKey,
} from './lib/services/vitals/usage-vitals.model';
export type { VitalsLoad } from './lib/services/vitals/vitals-load';
export {
  SESSION_EMBED_CHROME,
  type SessionEmbedChrome,
} from './lib/tokens/session-embed-chrome.token';
export {
  HarnessChatProposalStore,
  provideHarnessChatProposalStore,
  IDLE_HARNESS_APPLY_STATE,
  buildFullHarnessConfig,
  fingerprintHarnessConfig,
  hasMeaningfulHarnessProposal,
  summarizeHarnessProposal,
  type HarnessProposalApplyState,
  type HarnessProposalRecord,
  type HarnessProposalSummary,
} from './lib/services/harness-chat-proposal.store';
export { HarnessProposalBannerComponent } from './lib/components/molecules/harness-proposal-banner/harness-proposal-banner.component';
