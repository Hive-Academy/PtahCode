import type { ChildProcess } from 'child_process';
import type {
  AgentActionNotice,
  AgentProcessInfo,
  ExternalOwnerKey,
  CliOutputSegment,
  FlatStreamEventUnion,
  ToolCallSummary,
} from '@ptah-extension/shared';
import type { SdkHandle } from './cli-adapters/cli-adapter.interface';
import type { PendingAgentMessage } from './agent-message-router.service';
import type { AgentBudgetCoordinator } from './agent-budget-coordinator';
import type { LaneModelLogState } from './lane-model-log';

/** Ptah monitors that can ask a lane for a handoff and then pause it. */
export type LaneAdmissionSource = 'budget' | 'inactivity';

export interface TrackedAgent {
  /** Authenticated external transport owner; never exposed through AgentProcessInfo. */
  externalOwner?: ExternalOwnerKey;
  /** In-memory model selection and adapter-reported evidence for terminal logging. */
  modelLog?: LaneModelLogState;
  budget?: AgentBudgetCoordinator;
  budgetTimer?: NodeJS.Timeout;
  budgetCostWarned?: boolean;
  /** Warning withheld at a turn boundary; attached to the next parent message once. */
  heldBudgetWarning?: string;
  /**
   * Set when `stop()` stamps the terminal status, before it awaits the kill.
   * Continuations are refused from then on; `subprocessReleased` follows.
   */
  stopInProgress?: boolean;
  /**
   * Latest Ptah ask or pause per monitor (TASK_2026_2297, P4). Budget and repeat notices stay
   * latched until the lane settles; an inactivity notice is cleared by real output. Kept in
   * sync with `info.actionNotice` through {@link setLaneAdmission}.
   */
  laneAdmission?: Partial<Record<LaneAdmissionSource, AgentActionNotice>>;
  /** `source:action:reason` keys already announced, so each notice is sent once. */
  laneNoticesAnnounced?: Set<string>;
  /**
   * Called when a clear changes the lane's current notice: `current` is the notice that
   * remains (a lower phase from another monitor) or undefined. Set once the lane is live, so the
   * renderer card drops a pause or ask that no longer holds.
   */
  laneNoticeChanged?: (current: AgentActionNotice | undefined) => void;
  /**
   * Settle the Ptah MCP attachment state from the probe: `attached` when the
   * probe saw `initialize`, else a not-attached warning. Completion calls it
   * before its snapshot, so a lane stopped before the handshake is not left
   * at "status unavailable". Set only for a lane with a port and a probe.
   */
  finalizeMcpAttachment?: () => void;
  info: AgentProcessInfo;
  /**
   * The current turn runs a raw user `/command` (no Ptah header). A command
   * turn that completes sends the parent no completion envelope: the user
   * asked the lane directly, and the parent assigned no work.
   */
  rawCommandTurn?: boolean;
  /** Steer availability last published on an `agent:output` delta (D1). */
  publishedSteerAvailable?: boolean;
  /** Admission has been returned to an MCP caller. */
  spawnReplied?: boolean;
  /** CLI label was filled only to satisfy the record shape. */
  provisionalCli?: boolean;
  admissionTimer?: NodeJS.Timeout;
  /** Aborted by a stop that lands while `runSdk` has not returned its handle. */
  startupAbort?: AbortController;
  /** Child process for CLI-based agents, null for SDK-based agents */
  process: ChildProcess | null;
  sdkHandle?: SdkHandle;
  /** Abort controller for SDK-based agents (null/undefined for CLI agents) */
  sdkAbortController?: AbortController;
  stdoutBuffer: string;
  stderrBuffer: string;
  /** Absent for a restored record, and for an agent whose watchdog is disabled. */
  timeoutHandle?: NodeJS.Timeout;
  /** Start of the current silence window, updated when adapter output arrives. */
  inactivitySinceMs?: number;
  /** Silence window this agent's watchdog uses, or undefined when disabled. */
  inactivityTimeoutMs?: number;
  stdoutLineCount: number;
  stderrLineCount: number;
  truncated: boolean;
  /** Guard against double handleExit (error + exit events firing) */
  hasExited: boolean;
  /** The grant epoch of the last redispatch after a held turn; one per grant change. */
  heldRedispatchEpoch?: number;
  /**
   * Messages whose turn a desktop grant refused and that wait in the queue.
   * Cleared when the message starts a turn again.
   */
  heldMessageIds?: Set<string>;
  /** Cleanup timer handle for TTL-based removal from map */
  cleanupHandle?: NodeJS.Timeout;
  /** Deferred `agent:exited` emit timer (GRACEFUL_EXIT_DELAY); cleared if the
   * agent is re-opened via continueConversation so a stale exit from the prior
   * turn can't clobber the running continuation. */
  exitEmitHandle?: NodeJS.Timeout;
  /** Idle-release timer armed at exit for continuation-capable handles; cleared
   * when a continuation re-opens the agent. */
  idleReleaseHandle?: NodeJS.Timeout;
  /** Wall-clock ms at which the current idle window started, for the release log. */
  idleSince?: number;
  /** True once the SDK subprocess has been aborted and reaped. The record and
   * its buffers stay readable; only in-process continuation is gone. */
  subprocessReleased: boolean;
  /** Accumulated structured segments for persistence (capped at MAX_ACCUMULATED_SEGMENTS) */
  accumulatedSegments: CliOutputSegment[];
  /** True once a structured segment was dropped after hitting MAX_ACCUMULATED_SEGMENTS. */
  segmentsTruncated?: boolean;
  /** Metadata-only tool-call summary updated across all segments, including past the cap. */
  toolCallSummary?: ToolCallSummary;
  /** Usage reported for the current turn, retained even if output is capped. */
  outcomeUsage?: CliOutputSegment['usage'];
  /**
   * Host-internal ledger key copied from `SpawnAgentRequest.usageWorkspaceRoot`.
   * When set, this lane's usage rows are keyed here instead of `workingDirectory`.
   */
  usageWorkspaceRoot?: string;
  /** Accumulated rich stream events for persistence (Ptah CLI only, capped at MAX_ACCUMULATED_STREAM_EVENTS) */
  accumulatedStreamEvents: FlatStreamEventUnion[];
  /** True once the stream-events cap has been logged — suppresses per-event log spam for long-running agents. */
  streamCapLogged: boolean;
  /**
   * Settles when the turn currently in flight has torn down. Written in
   * {@link AgentProcessManager.trackSdkHandle} from `SdkHandle.done` and
   * re-written in {@link AgentProcessManager.continueConversation} from the
   * continued turn's `done`. The `interrupt-resume` path awaits it: without it
   * the router re-enters `continueConversation` while the record is still
   * `running` and is refused as `busy`.
   */
  currentTurnDone?: Promise<number>;
  /**
   * Messages waiting for the current turn to end, in arrival order. In-memory,
   * capped at `MAX_PENDING_MESSAGES`, never persisted, and cleared when
   * the record's subprocess is released or the record is dropped.
   */
  pendingMessages: PendingAgentMessage[];
  /**
   * How many `ptah_agent_report` bodies this lane delivered. Carried on the
   * completion signal so the orchestrator can tell a lane that accounted for
   * itself from one that exited without a word (TASK_2026_515).
   */
  reportsDelivered: number;
  reportAttempts?: number;
  reportsFailed?: number;
  /** Authentication wording from the failed turn's bounded output. */
  authMatched?: boolean;
  /**
   * API rate-limit (HTTP 429) wording in this turn's bounded output, set in
   * `handleExit` before the output is discarded. In memory only; it is not
   * quota and never sets `failureKind`.
   */
  rateLimitMatched?: boolean;
  /** Provider transport failure matched in the current turn. */
  infrastructureMatched?: boolean;
  /** Bounded raw adapter stdout for the current turn, excluding host output. */
  turnAdapterStdoutTail?: string;
  /**
   * Index into `accumulatedSegments` where the current turn's segments begin:
   * 0 at spawn, the segment count when a continuation starts. Keeps an
   * earlier turn's 429 out of a later turn's rate-limit match.
   */
  turnSegmentStart?: number;
  turnStartedAt?: string;
  /**
   * Tool calls the lane counter counted, saved when the counter is released so the
   * completion signal can still report them.
   */
  guardToolCalls?: number;
  /** Caller messages a host stop discarded from the queue. */
  queuedMessagesDropped?: number;
  /**
   * Set only by {@link AgentProcessManager.restoreAgents}: this record was
   * rebuilt from persisted session state, not from a run this host supervised.
   * Its output is readable; nothing about it is live.
   */
  restored?: true;
}

const PHASE_RANK: Readonly<Record<AgentActionNotice['action'], number>> = {
  'asked-handoff': 1,
  paused: 2,
  ended: 0,
};

/** The highest-phase notice across the lane's monitors: a pause wins over an ask. */
export function currentLaneNotice(
  tracked: Pick<TrackedAgent, 'laneAdmission'>,
): AgentActionNotice | undefined {
  let best: AgentActionNotice | undefined;
  for (const notice of Object.values(tracked.laneAdmission ?? {})) {
    if (
      notice &&
      (!best || PHASE_RANK[notice.action] > PHASE_RANK[best.action])
    )
      best = notice;
  }
  return best;
}

/** True while any Ptah monitor holds the lane paused. */
export function isLanePaused(
  tracked: Pick<TrackedAgent, 'laneAdmission'>,
): boolean {
  return currentLaneNotice(tracked)?.action === 'paused';
}

/** Set or clear one monitor's notice and mirror the current notice onto `info.actionNotice`. */
export function setLaneAdmission(
  tracked: Pick<TrackedAgent, 'laneAdmission' | 'info' | 'laneNoticeChanged'>,
  source: LaneAdmissionSource,
  notice: AgentActionNotice | undefined,
): void {
  const before = currentLaneNotice(tracked);
  const next = { ...(tracked.laneAdmission ?? {}) };
  if (notice) next[source] = notice;
  else delete next[source];
  tracked.laneAdmission = next;
  const current = currentLaneNotice(tracked);
  const info = { ...tracked.info };
  if (current) info.actionNotice = current;
  else delete info.actionNotice;
  tracked.info = info;
  if (
    !notice &&
    (before?.action !== current?.action || before?.reason !== current?.reason)
  )
    tracked.laneNoticeChanged?.(current);
}

export function laneNoticeKey(
  source: LaneAdmissionSource,
  notice: AgentActionNotice,
): string {
  return `${source}:${notice.action}:${notice.reason}`;
}

/**
 * Record a monitor's notice once. Returns true when this `source:action:reason` was not
 * announced before. A latched pause is never downgraded to an ask from the same monitor.
 */
export function announceLaneNotice(
  tracked: Pick<
    TrackedAgent,
    'laneAdmission' | 'laneNoticesAnnounced' | 'info' | 'laneNoticeChanged'
  >,
  source: LaneAdmissionSource,
  notice: AgentActionNotice,
): boolean {
  const latched = tracked.laneAdmission?.[source];
  if (latched && PHASE_RANK[latched.action] > PHASE_RANK[notice.action])
    return false;
  setLaneAdmission(tracked, source, notice);
  const key = laneNoticeKey(source, notice);
  const announced = (tracked.laneNoticesAnnounced ??= new Set<string>());
  if (announced.has(key)) return false;
  announced.add(key);
  return true;
}

/** Clear one monitor's notice and its announce keys, so a later crossing is announced again. */
export function clearLaneAdmission(
  tracked: Pick<
    TrackedAgent,
    'laneAdmission' | 'laneNoticesAnnounced' | 'info' | 'laneNoticeChanged'
  >,
  source: LaneAdmissionSource,
): void {
  for (const key of [...(tracked.laneNoticesAnnounced ?? [])]) {
    if (key.startsWith(`${source}:`)) tracked.laneNoticesAnnounced?.delete(key);
  }
  if (tracked.laneAdmission?.[source])
    setLaneAdmission(tracked, source, undefined);
}
