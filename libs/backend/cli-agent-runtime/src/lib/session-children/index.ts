/**
 * Session children (TASK_2026_584) - barrel exports.
 *
 * Child chat sessions a parent session starts with `ptah_session_start`, each
 * in its own git worktree and its own tab.
 */

export type { ChildTabCloser } from './child-tab-closer.port';
export type {
  ISessionSpawner,
  SessionChildCompletionDelivery,
  SessionChildCompletionEnvelope,
  SessionChildCompletionRefusalReason,
  SessionChildCompletionSubject,
  SessionChildLastCompletion,
  SessionChildLookupRefusal,
  SessionChildStopQuery,
  SessionChildStopHandedOffRefusal,
  SessionChildStopStartingRefusal,
  SessionChildStopResult,
  SessionChildClearQuery,
  SessionChildClearResult,
  SessionChildClearSkipReason,
  SessionChildCloseForTaskQuery,
  SessionChildCloseForTaskResult,
  SessionChildCloseQuery,
  SessionChildCloseRefusalReason,
  SessionChildCloseResult,
  SessionChildCloseTabOutcome,
  SessionChildPendingPermission,
  SessionChildQuery,
  SessionChildReadResult,
  SessionChildRollbackStep,
  SessionChildRollbackStepName,
  SessionChildSendRequest,
  SessionChildSendResult,
  SessionChildSettle,
  SessionChildSnapshot,
  SessionChildStartRequest,
  SessionChildStartResult,
  SessionChildStatus,
  SessionChildSuccessionCause,
  SessionChildSuccessionRequest,
  SessionChildSuccessionRefusalCode,
  SessionChildSuccessionResult,
  SessionChildTerminalStatus,
  SessionSendMode,
  SessionSpawnRefusalCode,
} from './session-spawner.port';
export {
  childSettingSources,
  describeChildSetting,
} from './session-spawner.port';
export type {
  ChildChatSessionStartInput,
  ChildChatSessionStartOutcome,
  HandoffChatSessionStartInput,
  IChildChatSessionHost,
  WatchdogRecoveryInput,
  WatchdogRecoveryOutcome,
} from './child-chat-session-host.port';
export type {
  ChildSettingRoute,
  ChildSettingReason,
  ChildWorkKind,
  IChildSettingRouter,
} from './child-setting-router.port';
export type {
  HandoffTurnFlushNotice,
  IHandoffTurnFlush,
  ISessionHandoff,
  SessionHandoffRefusalCode,
  SessionHandoffRequest,
  SessionHandoffResult,
  SessionHandoffAckRequest,
  SessionHandoffAckResult,
  SessionHandoffStatusRequest,
  SessionHandoffStatusResult,
  HandoffPredecessorCloser,
  HandoffCloseResult,
} from './session-handoff.port';
export {
  SessionHandoffAckStore,
  HANDOFF_ACK_STORAGE_KEY,
} from './session-handoff-ack.store';
export type {
  ISessionHandoffChain,
  SessionHandoffLinkWritten,
} from './session-handoff-chain.port';
export { SessionHandoffChainStore } from './session-handoff-chain.store';
export {
  SessionHandoffService,
  SESSION_HANDOFF_HISTORY_SIZE,
  SESSION_HANDOFF_LABEL_MAX,
} from './session-handoff.service';
export { safeErrorKind } from './safe-error-kind';
export {
  SessionChildRegistry,
  SESSION_CHILD_ENDED_HISTORY_SIZE,
  hasUndeliveredWakingCompletion,
} from './session-child.registry';
export type {
  SessionChildHeldCompletion,
  SessionChildRecord,
  SessionChildRecordPatch,
  SessionChildReservation,
} from './session-child.registry';
export {
  ChildWorktreeProvisioner,
  type ChildWorktree,
  type ChildWorktreeCreateResult,
  type ChildWorktreeRefusal,
} from './child-worktree.provisioner';
export {
  SessionSpawnerService,
  SESSION_CHILD_GRACE_MS,
  SESSION_READ_DEFAULT_TAIL_KIB,
  SESSION_READ_MAX_TAIL_KIB,
} from './session-spawner.service';
export {
  SessionChildCloseController,
  DEFERRED_TAB_CLOSE_MAX_ATTEMPTS,
  DEFERRED_TAB_CLOSE_RETRY_MS,
  type SessionChildCloseHost,
} from './session-child-close';
export {
  renderSessionChildContract,
  composeSessionChildPrompt,
  type SessionChildContractInput,
} from './session-child-contract';
export {
  readSessionChildSettings,
  DEFAULT_SESSION_CHILD_BASH_ALLOWLIST,
  SESSION_CHILD_RUNTIME_WARN_LEAD_MINUTES,
  SESSION_CHILD_HANDOFF_GRACE_MINUTES,
  SESSION_CHILD_MAX_SUCCESSIONS,
  type SessionChildSettings,
} from './session-child-settings';
export {
  SESSION_CHILD_HANDOFF_FILE,
  sessionChildHandoffPath,
  runtimeWarnDelayMs,
  renderRuntimeCapWarning,
  renderSuccessorTask,
  successionEndReason,
} from './session-child-succession';
export {
  childOutcomeOf,
  type SessionChildOutcomeInput,
} from './session-child-outcome';
