/**
 * CLI Agents Module - Barrel Exports
 *
 * library. CLI agents are external agent processes (Codex, Copilot, Cursor)
 * that Ptah spawns and coordinates via stdio — they are peers of the Agent SDK,
 * not LLM providers, hence `cli-agents/` lives as a sibling of `providers/`.
 */

export { CliDetectionService } from './cli-detection.service';
export {
  AgentProcessManager,
  AgentContinueError,
  AgentCapacityError,
  LaneModelBlockedError,
  MIN_CONCURRENT_AGENTS,
  MAX_CONCURRENT_AGENTS,
  DEFAULT_CONCURRENT_AGENTS,
  MAX_AGENT_WAIT_MS,
} from './agent-process-manager.service';
export type {
  AgentContinueErrorCode,
  AgentReleaseReason,
  AgentRoleStamp,
  AgentWaitEntry,
  AgentWaitMode,
  AgentWaitResult,
  GatedResume,
  PreparedSdkHandleSpawn,
} from './agent-process-manager.service';
export {
  AgentMessageError,
  AgentMessageRouter,
  MAX_PENDING_MESSAGES,
} from './agent-message-router.service';
export type {
  AgentMessageErrorCode,
  ContinuationDispatcher,
  MessageRoutableAgent,
} from './agent-message-router.service';
export {
  AgentReportRouter,
  MAX_AGENT_REPORT_LENGTH,
  AGENT_REPORT_BURST_LIMIT,
  AGENT_REPORT_BURST_WINDOW_MS,
  AGENT_REPORT_HISTORY_SIZE,
} from './agent-report-router.service';
export type {
  AgentReportDelivery,
  AgentReportInput,
  AgentReportRefusalReason,
} from './agent-report-router.service';
export {
  LaneCompletionNotifier,
  buildSessionChildCompletionEnvelope,
  sessionChildVerdictOf,
  checkLaneDeliverable,
} from './lane-completion-notifier.service';
export {
  acknowledgeTerminalRead,
  reconcilePendingCompletionRead,
  wasTerminalReadAcknowledged,
} from './completion-read-ack';
export type {
  LaneCompletionContext,
  DeliverableTarget,
} from './lane-completion-notifier.service';
export {
  renderLaneCompletionContract,
  type LaneCompletionContractInput,
} from './lane-reporting-contract';
export * from './cli-adapters';
export {
  createContainerHarnessCliDetector,
  createHarnessCliDetector,
  type HarnessCliDetectionReader,
} from './harness-cli-detector';
export {
  decideCompletionWake,
  formatStaleRecapLine,
  isContainedIn,
  normalizeNoticeText,
  QUIET_AFTER_REPORT_MAX_MS,
  staleRecapNote,
  type ChildNoticeFacts,
  type ChildNoticeSnapshot,
  type ChildReportRecord,
  type CompletionWakeDecision,
  type CompletionWakeInput,
} from './parent-notice-policy';
export {
  CHILD_NOTICE_LEDGER_MAX_CHILDREN,
  CHILD_NOTICE_LEDGER_MAX_TOLD_TEXTS,
  ChildNoticeLedger,
} from './child-notice-ledger';
export {
  JOINED_NOTICE_HEADER_PREFIX,
  JOINED_NOTICE_MAX_CHARS,
  joinedNoticeHeader,
  joinedNoticePartHeader,
  ParentNoticeGate,
  type GateNotice,
  type QuietCarryItem,
  type QuietCarrySource,
} from './parent-delivery/parent-notice-gate';
export {
  AGENT_REPORT_COALESCE_WINDOW_MS,
  AgentReportCoalescer,
  attachFinalReport,
  type HeldReport,
} from './agent-report-coalescer';
