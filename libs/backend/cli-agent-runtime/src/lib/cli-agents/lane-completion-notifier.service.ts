/**
 * Lane → orchestrator completion signal (TASK_2026_515).
 *
 * A lane spawned with `ptah_agent_spawn` used to end in silence. The
 * orchestrator had two options, both bad: poll `ptah_agent_status` in a loop,
 * or wait with no information. This service closes that gap — when a lane
 * reaches a terminal status, it pushes ONE turn into the session that spawned
 * the lane.
 *
 * Three properties hold the design together:
 *
 *  - **It is the same transport `ptah_agent_report` already uses.**
 *    `IAgentAdapter.sendMessageToSession` drives a chat session from a backend
 *    lib and is registered in every host that registers `agent-sdk`, so the
 *    signal fires in VS Code, Electron and the headless CLI alike. There is no
 *    new port, no new RPC namespace and no dependence on an open webview — the
 *    `background_agent_completed` stream event was rejected for exactly that
 *    reason (see `implementation-notes.md`).
 *  - **It reports the WORK, not the exit.** Exit code 0 with no deliverable
 *    written is the failure this task was filed for, so every signal carries a
 *    {@link LaneCompletionVerdict} derived from the declared deliverables as
 *    observed on disk. A lane that exits clean without writing its file
 *    produces `no-deliverable`, not a success.
 *  - **It never claims a delivery it did not make.** Every branch either
 *    performed a `sendMessageToSession` or returns `delivered: false` with a
 *    reason. A refusal leaves the poll-based read path (§4 of the
 *    `agent-lanes` skill) as the fallback, which is why that path stays
 *    documented rather than being replaced.
 *
 * Deliberately NOT rate-limited and NOT deduplicated by body: one signal per
 * terminal transition is already the ceiling, and {@link signalledKeys} pins
 * it. The per-agent burst limits in `AgentReportRouter` exist because a model
 * chooses when to call that tool; nothing chooses when a process exits.
 */
import { isAbsolute, resolve } from 'path';
import type { PlatformPath } from 'path';
import * as nodePath from 'path';
import { inject, injectable } from 'tsyringe';
import { SessionHandoffAckStore } from '../session-children/session-handoff-ack.store';
import { deliveryTarget } from '../session-children/session-handoff-lineage';
import { TOKENS, Logger } from '@ptah-extension/vscode-core';
import {
  FileType,
  PLATFORM_TOKENS,
  type IFileSystemProvider,
} from '@ptah-extension/platform-core';
import { SessionId, isAgentBudgetStopReason } from '@ptah-extension/shared';
import {
  resolveTaskKind,
  type LaneOutcomeRecorder,
} from '@ptah-extension/lane-outcomes';
import type { LaneTerminalPort } from '@ptah-extension/agent-sdk';
import { enqueueLaneCompletionOutcome } from './lane-completion-outcome';
import { laneChangesEvent, laneEndedEvent } from './lane-terminal-event';
import {
  AgentReportCoalescer,
  attachFinalReport,
  reportBody,
  type ClaimedReports,
  type HeldReport,
} from './agent-report-coalescer';
import {
  buildLaneCompletionEnvelope,
  deliverableChecksAttribute,
  OUTSIDE_TASK_FOLDER_NOTE,
} from './lane-completion-envelope';
import {
  clearPendingCompletionRead,
  reconcilePendingCompletionRead,
  wasTerminalReadAcknowledged,
} from './completion-read-ack';
import {
  buildLaneCompletionResult,
  buildSessionCompletionResult,
  phaseKindFromAgentInfo,
} from './lane-completion-result';
import { ParentDeliveryDrainerService } from './parent-delivery/parent-delivery-drainer.service';
import { PARENT_ENVELOPE_MAX_BODY_CHARS } from './parent-delivery/parent-envelope.schema';
import { ParentNoticeGate } from './parent-delivery/parent-notice-gate';
import { ChildNoticeLedger } from './child-notice-ledger';
import {
  decideCompletionWake,
  formatStaleRecapLine,
  type ChildNoticeFacts,
} from './parent-notice-policy';
import { readReviewDeliverables } from './review-deliverable.reader';
import type {
  LaneTerminalCheckpoint,
  LaneCheckpointResult,
} from './lane-terminal-checkpoint.port';
import type { ParentCompletionOutboxEntry } from './parent-delivery/parent-envelope.schema';
import type { ParentEnqueueResult } from './parent-delivery/parent-envelope-store.service';
import {
  type LaneCompletionResult,
  PendingCompletionReplays,
  completionDeliveryId,
  completionEnqueueInput,
  unsavedCompletionView,
} from './lane-completion-replay';
import type {
  AgentActionNotice,
  AgentProcessInfo,
  CliOutputSegment,
  IAgentAdapter,
  LaneCompletionDelivery,
  LaneCompletionRefusalReason,
  LaneCompletionSignal,
  LaneCompletionVerdict,
  LaneDeliverableCheck,
  ParentDeliveryView,
} from '@ptah-extension/shared';
import type {
  SessionChildCompletionDelivery,
  SessionChildCompletionEnvelope,
  SessionChildCompletionRefusalReason,
  SessionChildCompletionSubject,
  SessionChildRollbackStep,
  SessionChildSettle,
} from '../session-children/session-spawner.port';

/** Characters of the task echoed into the signal for recognition. */
const TASK_HEADLINE_LENGTH = 120;

/**
 * How many terminal transitions are remembered, so a long-lived host cannot
 * grow {@link LaneCompletionNotifier.signalledKeys} without limit. One entry
 * per lane turn; a host that ran more lanes than this has long since lost
 * interest in the oldest.
 */
const SIGNALLED_HISTORY_SIZE = 256;

/** XML attribute values are model-facing text; a stray quote must not reshape the envelope. */
export function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The label a person recognizes this lane by, without naming a vendor in code. */
function laneLabel(info: AgentProcessInfo): string {
  return info.ptahCliName ?? info.displayName ?? info.cli;
}

function headline(task: string): string {
  const line = (task.split('\n', 1)[0] ?? '').trim();
  return line.length > TASK_HEADLINE_LENGTH
    ? `${line.slice(0, TASK_HEADLINE_LENGTH)}…`
    : line;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

/** What the deliverable check needs, for a lane and a session child alike. */
export interface DeliverableTarget {
  readonly deliverables: readonly string[];
  readonly taskFolder?: string;
  readonly workingDirectory: string;
  /** Agent or child id, for the log line only. */
  readonly id: string;
}

/** The notifier's disk rule, shared with outcome reporting. */
export async function checkLaneDeliverable(
  fileSystem: IFileSystemProvider,
  target: DeliverableTarget,
  entry: string,
  startedMs: number,
  onError: (path: string, error: unknown) => void,
): Promise<LaneDeliverableCheck> {
  const candidates = deliverableCandidates(target, entry);
  // A lane runs in its working directory, so a path it was told to write
  // as `.ptah/tmp/x.md` lands there, not under the task folder. Every
  // existing candidate is read, because an empty or old file in one place
  // must not hide a fresh file in the other: prefer a non-empty file written
  // after the spawn, else the first that exists (task folder first). A read
  // error on one candidate is logged and skipped, so it cannot hide a good
  // file at the other. When none is found the preferred (task folder) path
  // is reported as missing.
  const found: { path: string; size: number; mtime: number }[] = [];
  for (const candidate of candidates) {
    try {
      if (!(await fileSystem.exists(candidate))) continue;
      const stat = await fileSystem.stat(candidate);
      // A directory is never a deliverable file, whatever its size or mtime says.
      if (stat.type !== FileType.File) continue;
      found.push({ path: candidate, size: stat.size, mtime: stat.mtime });
    } catch (error: unknown) {
      onError(candidate, error);
    }
  }
  if (found.length === 0) return { path: candidates[0], exists: false };
  const fresh = (file: { size: number; mtime: number }) =>
    file.size > 0 && (!Number.isFinite(startedMs) || file.mtime >= startedMs);
  const chosen = found.find(fresh) ?? found[0];
  return {
    path: chosen.path,
    exists: true,
    bytes: chosen.size,
    // Found only through the working-directory fallback and not inside the task folder: another
    // lane in the same directory could have written it, so it is not proof of this lane's work.
    // A workspace-relative entry that already names the task folder lands inside it.
    ...(chosen.path !== candidates[0] &&
    !isInsideTaskFolder(target, chosen.path)
      ? { foundOutsideTaskFolder: true }
      : {}),
    ...(Number.isFinite(startedMs)
      ? { writtenAfterSpawn: chosen.mtime >= startedMs }
      : {}),
  };
}

/** The task folder as an absolute path, or `undefined` when none was given. */
function resolvedTaskFolder(target: DeliverableTarget): string | undefined {
  const { taskFolder, workingDirectory } = target;
  if (!taskFolder) return undefined;
  return isAbsolute(taskFolder)
    ? resolve(taskFolder)
    : resolve(workingDirectory, taskFolder);
}

/**
 * True when `candidate` is `base` or lies below it. A relative check, not a string prefix: a
 * sibling that only starts with the same name is outside, a `..` segment leaves the folder, and
 * the path module decides letter case, separators and drive letters (`path.win32` on Windows).
 */
export function isPathInside(
  base: string,
  candidate: string,
  api: PlatformPath = nodePath,
): boolean {
  const rel = api.relative(base, candidate);
  if (rel === '') return true;
  if (api.isAbsolute(rel)) return false; // another drive
  return rel !== '..' && !rel.startsWith(`..${api.sep}`);
}

function isInsideTaskFolder(target: DeliverableTarget, path: string): boolean {
  const base = resolvedTaskFolder(target);
  return base !== undefined && isPathInside(base, path);
}

/**
 * Where a declared deliverable may live, preferred path first. An absolute
 * entry has one place. A relative entry resolves under the task folder when
 * one was given, and also under the lane's working directory: the lane's
 * prompt lists the entry verbatim and the lane writes relative to its own
 * working directory, so `.ptah/tmp/x.md` is there, not under the task folder.
 */
function deliverableCandidates(
  target: DeliverableTarget,
  entry: string,
): readonly [string, ...string[]] {
  if (isAbsolute(entry)) return [resolve(entry)];
  const { taskFolder, workingDirectory } = target;
  const fromWorkingDirectory = resolve(workingDirectory, entry);
  if (!taskFolder) return [fromWorkingDirectory];
  const base = resolvedTaskFolder(target) as string;
  const fromTaskFolder = resolve(base, entry);
  return fromTaskFolder === fromWorkingDirectory
    ? [fromTaskFolder]
    : [fromTaskFolder, fromWorkingDirectory];
}

/** One rendered deliverable line: `- {path} — MISSING | EMPTY | N bytes [(NOT written by this run)]`. */
function deliverableLine(check: LaneDeliverableCheck): string {
  return `- ${check.path} — ${deliverableState(check)}`;
}

function deliverableState(check: LaneDeliverableCheck): string {
  if (!check.exists) return 'MISSING';
  if ((check.bytes ?? 0) === 0) return 'EMPTY';
  const stale =
    check.writtenAfterSpawn === false ? ' (NOT written by this run)' : '';
  const outside = check.foundOutsideTaskFolder ? OUTSIDE_TASK_FOLDER_NOTE : '';
  return `${check.bytes} bytes${stale}${outside}`;
}

/**
 * The verdict for a session child's settled turn.
 *
 * The lane semantics, plus one stricter rule (TASK_2026_584, Revision 1 fix
 * 3): a deliverable whose mtime is earlier than the child's `startedAt`
 * (`writtenAfterSpawn === false`) counts as NOT delivered. A child works in a
 * fresh worktree, so every tracked file already "exists" there with a
 * checkout-time mtime; existence alone must not read as the child's work. An
 * absent flag (mtime unreadable) keeps the lane rule: existence + non-empty.
 */
export function sessionChildVerdictOf(
  status: SessionChildSettle['status'],
  deliverables: readonly LaneDeliverableCheck[],
): LaneCompletionVerdict {
  if (status === 'handed-off') return 'unverified';
  if (status !== 'completed') return 'failed';
  if (deliverables.length === 0) return 'unverified';
  const allWritten = deliverables.every(
    (check) =>
      check.exists &&
      (check.bytes ?? 0) > 0 &&
      check.writtenAfterSpawn !== false,
  );
  if (!allWritten) return 'no-deliverable';
  return deliverables.some((check) => check.foundOutsideTaskFolder)
    ? 'unverified'
    : 'delivered';
}

function sessionChildNextAction(
  verdict: LaneCompletionVerdict,
  deliverables: readonly LaneDeliverableCheck[] = [],
): string {
  const keepOpen =
    'The child stays open in its tab and holds a slot until ' +
    'ptah_session_stop; the user owns merge, PR and worktree cleanup.';
  switch (verdict) {
    case 'delivered':
      return (
        'Next: read the deliverable files in the worktree and verify the work ' +
        'yourself; a file being written is not proof the content is right. ' +
        'Steer the child with ptah_session_send or inspect it with ' +
        `ptah_session_read. ${keepOpen}`
      );
    case 'no-deliverable':
      return (
        'Next: the child went idle without writing every deliverable it was ' +
        'given, so treat the task as NOT done. Inspect it with ' +
        'ptah_session_read, then steer it with ptah_session_send naming the ' +
        `missing paths. ${keepOpen}`
      );
    case 'failed':
      return (
        'Next: the turn did not finish. Inspect the child with ' +
        'ptah_session_read, then steer it with ptah_session_send or stop it ' +
        `with ptah_session_stop. ${keepOpen}`
      );
    case 'unverified':
    default:
      if (deliverables.some((check) => check.foundOutsideTaskFolder)) {
        return (
          'Next: a deliverable was found only outside the task folder, so nothing ties it ' +
          'to this child. Read it by hand, inspect the child with ptah_session_read and ' +
          'check its claims against the project tests. ' +
          keepOpen
        );
      }
      return (
        'Next: no deliverables were declared, so nothing was checked. Inspect ' +
        'the child with ptah_session_read and check its claims against the ' +
        'files and the project tests; steer it with ptah_session_send. ' +
        keepOpen
      );
  }
}

/**
 * The completion envelope for one settled turn of a session child. Pure: the
 * deliverable checks are passed in, so a held completion is rendered exactly
 * as it would have been delivered.
 */
/** `settle` with the cause that is authoritative now (TASK_2026_2378 D16). */
function withLatestCause(settle: SessionChildSettle): SessionChildSettle {
  const latest = settle.latestCause?.();
  return latest && latest !== settle.cause
    ? { ...settle, cause: latest }
    : settle;
}

export function buildSessionChildCompletionEnvelope(
  subject: SessionChildCompletionSubject,
  settle: SessionChildSettle,
  deliverables: readonly LaneDeliverableCheck[],
  stopped?: ReturnType<NonNullable<SessionChildCompletionSubject['endState']>>,
): SessionChildCompletionEnvelope {
  const verdict = subject.neverStartedReason?.startsWith(
    'cancelled before start',
  )
    ? 'unverified'
    : sessionChildVerdictOf(settle.status, deliverables);
  const startedMs = Date.parse(subject.startedAt);
  const completedMs = Date.parse(settle.completedAt);
  const durationMs =
    Number.isFinite(startedMs) && Number.isFinite(completedMs)
      ? Math.max(completedMs - startedMs, 0)
      : 0;

  const checksAttribute = deliverableChecksAttribute(
    subject.deliverables,
    subject.deliverables.map((entry) => [
      ...deliverableCandidates(
        {
          deliverables: subject.deliverables,
          taskFolder: subject.taskFolder,
          workingDirectory: subject.worktreePath,
          id: subject.childSessionId,
        },
        entry,
      ),
    ]),
    deliverables,
  );
  const attrs = [
    `agent-id="${escapeAttribute(subject.childSessionId)}"`,
    `agent="${escapeAttribute(subject.label)}"`,
    'cli="ptah-session"',
    `status="${escapeAttribute(settle.status)}"`,
    `verdict="${escapeAttribute(verdict)}"`,
    `turn="${settle.turn}"`,
    // Host facts: a later turn of this child supersedes an earlier failed one by time. A replayed
    // or held signal keeps the time its turn settled at.
    `completed-at="${escapeAttribute(settle.completedAt)}"`,
    ...(checksAttribute ? [checksAttribute] : []),
  ].join(' ');

  const lines: string[] = [
    subject.neverStartedReason
      ? `Child session ${subject.label} did not start: ${subject.neverStartedReason}.`
      : `Child session ${subject.label} settled: ${settle.status} after ` +
        `${formatDuration(durationMs)} (settled turn ${settle.turn}).`,
    `Task: ${headline(subject.task) || '(no task headline)'}`,
    `Branch: ${subject.branch}`,
    subject.neverStartedReason
      ? rollbackResourceLine(
          subject.rollback,
          subject.worktreePath,
          subject.branch,
        )
      : `Worktree: ${subject.worktreePath}`,
  ];
  if (stopped) {
    lines.unshift(
      `This signal is from before the child session was stopped at ${stopped.endedAt}. Do not treat it as new work.`,
      `Stop reason: ${stopped.reason}`,
    );
  }
  if (settle.status === 'handed-off' && subject.succeededBy) {
    lines.push(
      `Work continues in successor child session ${subject.succeededBy}.`,
    );
    if (subject.undeliveredHeldMessages?.length) {
      lines.push(
        `Not delivered: handed off to ${subject.succeededBy}, but ${subject.undeliveredHeldMessages.length} held message(s) could not be sent to it: ` +
          subject.undeliveredHeldMessages
            .map((m) => `#${m.index} "${m.preview}"`)
            .join('; ') +
          '. Send them again to the successor.',
      );
    }
  }
  if (settle.cause) lines.push(`Cause: ${settle.cause}.`);
  if (settle.correction) {
    lines.push(
      `Correction: this replaces the earlier signal for settled turn ${settle.turn}.`,
    );
  }
  if (subject.taskFolder) lines.push(`Task folder: ${subject.taskFolder}`);
  if (deliverables.length === 0) {
    lines.push('Deliverables: none were declared, so nothing was checked.');
  } else {
    lines.push('Deliverables:', ...deliverables.map(deliverableLine));
  }
  lines.push(`Reports sent by this child so far: ${subject.reportsDelivered}.`);
  const recap = subject.lastRecap?.trim();
  if (recap) {
    const recapAtMs = subject.lastRecapAt
      ? Date.parse(subject.lastRecapAt)
      : undefined;
    const parentMessageAtMs = subject.lastParentMessageAt
      ? Date.parse(subject.lastParentMessageAt)
      : undefined;
    lines.push(formatStaleRecapLine(recap, recapAtMs, parentMessageAtMs));
  }
  lines.push(
    subject.neverStartedReason
      ? 'Next: review the reason and start a new child if the task still needs work; this admission holds no slot.'
      : sessionChildNextAction(verdict, deliverables),
  );

  const baseText = `<agent-lane-completed ${attrs}>\n${lines.join(
    '\n',
  )}\n</agent-lane-completed>`;
  const closingReport = subject.closingReport?.trim();
  const withReport = closingReport
    ? attachFinalReport(baseText, closingReport)
    : baseText;
  const carriedQuietNote = subject.carriedQuietNote?.trim();
  const text = carriedQuietNote
    ? appendQuietNoteToEnvelopeText(withReport, carriedQuietNote)
    : withReport;
  return {
    childSessionId: subject.childSessionId,
    turn: settle.turn,
    verdict,
    text,
    ...(settle.cause ? { cause: settle.cause } : {}),
    completion: buildSessionCompletionResult({
      executorId: 'session',
      phaseKind: subject.phaseKind ?? null,
      deliverableCheck: deliverables,
      verdict,
      parentSignal: text,
      disallowedTools: subject.phaseDisallowedTools,
      toolProfileApplied: subject.toolProfileApplied,
    }),
  };
}

function rollbackResourceLine(
  rollback: readonly SessionChildRollbackStep[] | undefined,
  worktreePath: string,
  branch: string,
): string {
  const failed = rollback?.filter((step) => !step.ok) ?? [];
  if (!failed.length) return 'No worktree or child tab was created.';
  const resources = failed.map(({ step }) => {
    switch (step) {
      case 'remove-worktree':
        return `worktree ${worktreePath}`;
      case 'delete-branch':
        return `branch ${branch}`;
      case 'remove-link':
        return 'child tab or link';
      case 'release-mcp-root':
        return 'Ptah tool access for the worktree';
      case 'release-policy':
        return 'child permission policy';
    }
  });
  return `Rollback incomplete; may remain: ${resources.join(', ')}.`;
}

export interface LaneCompletionContext {
  readonly heldBudgetWarning?: boolean;
  /** Reports this lane delivered through `ptah_agent_report` before it ended. */
  readonly reportsDelivered: number;
  readonly reportAttempts?: number;
  readonly reportsFailed?: number;
  readonly reportClaimsCompletion?: boolean;
  /** Provider-reported usage for this lane turn, when available. */
  readonly usage?: CliOutputSegment['usage'];
  readonly authMatched?: boolean;
  /** API rate-limit wording seen in this turn's bounded output; in memory only. */
  readonly rateLimited?: boolean;
  readonly infrastructureMatched?: boolean;
  /** Tool calls the lane counter counted for the lane's last task. */
  readonly toolCalls?: number;
  /** Caller messages a host stop discarded from the queue. */
  readonly queuedMessagesDropped?: number;
  /**
   * Legacy: times the repeated call ran, for a `repeat-call` stop. Only builds
   * before TASK_2026_2423 (which removed the repeat-call guard) supplied it.
   */
  readonly repeatedCalls?: number;
}

function markEnqueued(reports: readonly HeldReport[]): void {
  for (const report of reports) report.markEnqueued();
}

@injectable()
export class LaneCompletionNotifier {
  /**
   * Terminal transitions already signalled, keyed by
   * `${agentId}:${completedAt}`.
   *
   * The timestamp is part of the key on purpose. A continuation-capable lane
   * goes back to `running` and ends again, and that SECOND ending is a real
   * new event the orchestrator must hear about — keying on the agent id alone
   * would swallow it. Within one ending, every terminal path stamps the same
   * `completedAt`, so the timeout path and the exit path that follows it
   * collapse to one signal.
   */
  private readonly signalledKeys: string[] = [];
  /** Keys whose first signal is still running, so its side effects run once. */
  private readonly inFlightKeys = new Set<string>();
  /** An outcome can already be queued when durable delivery needs a retry. */
  private readonly outcomeKeys = new Set<string>();
  private readonly pendingReportMarks = new Map<
    string,
    readonly HeldReport[]
  >();
  /** Completions with no durable record anywhere; retried on the drainer tick. */
  private readonly pendingReplays: PendingCompletionReplays;
  private checkpointMissingLogged = false;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER)
    private readonly fileSystem: IFileSystemProvider,
    /**
     * Optional because a host may register `cli-agent-runtime` without a chat
     * runtime. Absence is reported as `chat-runtime-unavailable`, never
     * silently swallowed.
     */
    @inject(TOKENS.AGENT_ADAPTER, { isOptional: true })
    private readonly agentAdapter: IAgentAdapter | null = null,
    private readonly outcomeRecorder: () =>
      | (Pick<LaneOutcomeRecorder, 'recordLaneCompletion'> &
          Partial<Pick<LaneOutcomeRecorder, 'captureReview'>>)
      | null = () => null,
    private readonly parentDelivery: ParentDeliveryDrainerService | null = null,
    private readonly terminalCheckpoint: () => LaneTerminalCheckpoint | null = () =>
      null,
    private readonly coalescer: AgentReportCoalescer | null = null,
    /** Built by the `register.ts` factory, which passes the ack store. */
    private readonly handoffs: SessionHandoffAckStore | null = null,
    /** Read at each event: the host can register the port after this service. */
    private readonly terminalPort: () => LaneTerminalPort | null = () => null,
    private readonly noticeGate: ParentNoticeGate | null = null,
    private readonly noticeLedger: ChildNoticeLedger | null = null,
  ) {
    this.pendingReplays = new PendingCompletionReplays(logger);
    this.parentDelivery?.onRetryTick(() => this.retryTick());
    void this.scheduleStartupOutboxReplay();
  }

  /**
   * Shutdown: save the held reports. The drainer stops first, so a saved report
   * stays pending for the next start. A send now would mark it delivered in a
   * parent session that ends before it reads the message.
   */
  dispose(): Promise<void> {
    this.parentDelivery?.dispose();
    return this.coalescer ? this.coalescer.dispose() : Promise.resolve();
  }

  /** Delivery only: a completion addressed to a handed-off session goes to its successor. */
  private forwardTarget(target: string): Promise<string> {
    return deliveryTarget(this.handoffs, target, (error) =>
      this.logger.error('Handoff delivery lineage read failed', error),
    );
  }

  /**
   * Tell the parent about a Ptah ask/pause notice on a live lane. Non-terminal:
   * no completion, outcome or checkpoint. One message per
   * `${agentId}:notice:${action}:${reason}`; a lane without a parent is logged only.
   */
  async notifyActionNotice(
    info: AgentProcessInfo,
    notice: AgentActionNotice,
    text: string,
  ): Promise<'delivered' | 'queued' | 'duplicate' | 'no-parent' | 'failed'> {
    const key = `${info.agentId}:notice:${notice.action}:${notice.reason}`;
    if (this.signalledKeys.includes(key)) return 'duplicate';
    const recorded = info.parentSessionId?.trim();
    if (!recorded) {
      this.logger.info('[LaneCompletionNotifier] Lane notice has no parent', {
        agentId: info.agentId,
        action: notice.action,
        reason: notice.reason,
      });
      return 'no-parent';
    }
    this.remember(key);
    try {
      const parentSessionId = await this.forwardTarget(recorded);
      const originName = `${info.cli} · ${laneLabel(info)}`;
      if (this.parentDelivery) {
        const saved = await this.parentDelivery.enqueue({
          id: `lane-delivery:${key}`,
          dedupeKey: key,
          agentId: info.agentId,
          parentSessionId,
          kind: 'report',
          body: text,
          createdAt: Date.now(),
          originName,
        });
        if (!('refused' in saved)) return 'queued';
        throw new Error(`Lane notice enqueue refused: ${saved.refused}`);
      }
      const target = SessionId.safeParse(parentSessionId);
      if (
        !this.agentAdapter ||
        !target ||
        !this.agentAdapter.isSessionActive(target)
      )
        throw new Error('Parent session is not active');
      await this.agentAdapter.sendMessageToSession(target, text, {
        origin: {
          kind: 'peer',
          from: `ptah-agent:${info.agentId}`,
          name: originName,
        },
      });
      return 'delivered';
    } catch (error: unknown) {
      // Forget the key so a later crossing of the same notice can retry delivery.
      const index = this.signalledKeys.indexOf(key);
      if (index >= 0) this.signalledKeys.splice(index, 1);
      this.logger.error(
        '[LaneCompletionNotifier] Lane notice delivery failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      return 'failed';
    }
  }

  /**
   * Build and deliver the completion signal for a lane that has just reached a
   * terminal status.
   *
   * Safe to call from every terminal path — the duplicate guard is inside.
   * `info` must already carry its terminal `status` and `completedAt`.
   */
  async signal(
    info: AgentProcessInfo,
    context: LaneCompletionContext = { reportsDelivered: 0 },
  ): Promise<
    LaneCompletionDelivery & {
      readonly recorded?: boolean;
      readonly pending?: boolean;
      readonly deliveryId?: string;
    }
  > {
    if (info.status === 'running' || info.status === 'starting') {
      // Not a modelled refusal: a caller that reaches here has a bug, and the
      // orchestrator must never be told a running lane finished.
      this.logger.warn(
        '[LaneCompletionNotifier] Ignored a signal for a running lane',
        { agentId: info.agentId, cli: info.cli },
      );
      return { delivered: false, reason: 'already-signalled' };
    }

    const completedAt = info.completedAt ?? new Date().toISOString();
    const key = `${info.agentId}:${completedAt}`;
    if (this.skipAcknowledged(key, info.agentId)) {
      if (
        !this.signalledKeys.includes(key) &&
        !this.inFlightKeys.has(key) &&
        !this.outcomeKeys.has(key)
      ) {
        this.remember(key);
        void this.noteAcknowledgedEnding(info, context, completedAt, key);
      }
      await this.consumeAcknowledged(info.parentSessionId, key);
      return { delivered: false, reason: 'already-signalled' };
    }
    const existing = this.parentDelivery?.find(key);
    if (existing)
      return {
        delivered: existing.state === 'delivered',
        parentSessionId: existing.parentSessionId,
        recorded: true,
        pending: existing.state === 'pending',
        deliveryId: existing.id,
      };
    if (
      this.signalledKeys.includes(key) &&
      (!this.parentDelivery || !info.parentSessionId?.trim())
    ) {
      return { delivered: false, reason: 'already-signalled' };
    }
    const firstSignal =
      !this.signalledKeys.includes(key) && !this.inFlightKeys.has(key);
    if (firstSignal && !this.parentDelivery) this.remember(key);
    if (firstSignal) this.inFlightKeys.add(key);
    let claim: ClaimedReports | undefined;
    try {
      return await this.signalOnce(
        info,
        context,
        completedAt,
        key,
        firstSignal,
        async () =>
          (claim = await this.coalescer?.claim(
            info.agentId,
            info.turnSeq ?? 0,
          )),
      );
    } finally {
      // Reports that the completion did not take over go alone.
      await claim?.release();
      if (firstSignal) this.inFlightKeys.delete(key);
    }
  }

  private async signalOnce(
    info: AgentProcessInfo,
    context: LaneCompletionContext,
    completedAt: string,
    key: string,
    firstSignal: boolean,
    claimReports: () => Promise<ClaimedReports | undefined>,
  ): Promise<LaneCompletionResult> {
    let signal = await this.buildSignal(info, completedAt, context);
    const parentSessionId = await this.resolveParent(info);
    // Before the acknowledged check: a parent that already read the lane
    // returns early there, and the ending still counts.
    const onChanges =
      firstSignal && parentSessionId
        ? this.noteLaneEnded(info, signal, context, key, parentSessionId)
        : undefined;
    const activeParentSessionId = this.activeParent(parentSessionId);
    if (this.skipAcknowledged(key, info.agentId)) {
      if (firstSignal) {
        if (this.parentDelivery) this.remember(key);
        if (parentSessionId && this.isParentGated(parentSessionId)) {
          this.enqueueOutcome(
            info,
            context,
            key,
            signal,
            activeParentSessionId,
            onChanges,
          );
        }
      }
      return { delivered: false, reason: 'already-signalled', signal };
    }
    const claim = await claimReports();
    const held = claim?.reports ?? [];
    const withReport = {
      ...signal,
      reportsDelivered: signal.reportsDelivered + held.length,
    };
    const candidate =
      held.length > 0
        ? attachFinalReport(
            this.completionEnvelope(withReport, info),
            held.map((report) => report.envelopeBody).join('\n'),
          )
        : undefined;
    const fits = candidate !== undefined && candidate.length <= 1_048_476;
    let completionSignal = fits ? withReport : signal;
    let completionBody =
      fits && candidate ? candidate : this.completionEnvelope(signal, info);
    if (claim && !fits) {
      const accepted = await claim.release();
      signal = {
        ...signal,
        reportsDelivered: signal.reportsDelivered + accepted,
      };
      completionSignal = signal;
      completionBody = this.completionEnvelope(signal, info);
    }
    const completion = buildLaneCompletionResult({
      signal: completionSignal,
      executorId: info.cli,
      phaseKind: phaseKindFromAgentInfo(info),
      parentSignal: completionBody,
      toolProfileAdapter: info.toolProfileAdapter ?? null,
    });
    if (firstSignal)
      this.enqueueOutcome(
        info,
        context,
        key,
        signal,
        activeParentSessionId,
        onChanges,
      );

    const queueReviewCapture = (): void => {
      if (firstSignal && LaneCompletionNotifier.capturesReview(info, signal))
        void this.captureReview(info, key, signal.deliverables).catch(
          (error: unknown) => {
            this.logger.error(
              '[LaneCompletionNotifier] Review capture failed',
              error instanceof Error
                ? error
                : new Error('Review capture failed'),
            );
          },
        );
    };

    // A parent tab id stays pending until the SDK resolves its session id.
    // Direct delivery requires a session id because it cannot re-key a tab.
    if (
      !parentSessionId ||
      (!this.parentDelivery && !SessionId.safeParse(parentSessionId))
    ) {
      queueReviewCapture();
      if (firstSignal) this.remember(key);
      return {
        ...this.refuse('no-parent-recorded', signal, {
          detail: info.parentSessionId
            ? 'the parent session recorded at spawn never resolved to a real session id'
            : 'the lane was spawned without a parent session',
        }),
        completion,
      };
    }

    if (!this.agentAdapter) {
      queueReviewCapture();
      if (firstSignal) this.remember(key);
      return {
        ...this.refuse('chat-runtime-unavailable', signal, {
          detail:
            'no agent adapter is registered in this host, so no chat session ' +
            'can be driven',
        }),
        completion,
      };
    }

    if (this.parentDelivery) {
      const entry: ParentCompletionOutboxEntry = {
        dedupeKey: key,
        agentId: info.agentId,
        parentSessionId,
        completedAt,
        body: completionBody,
        verdict: signal.verdict,
        ...(signal.stopReason ? { stopReason: signal.stopReason } : {}),
        originName: `${signal.cli} · ${signal.agentLabel}`,
        createdAt: Date.now(),
      };
      try {
        await reconcilePendingCompletionRead(key, async () => {
          const queued = this.parentDelivery?.find(key);
          if (
            queued &&
            queued.state !== 'delivered' &&
            queued.state !== 'cancelled'
          ) {
            const cancelled = await this.parentDelivery?.cancel(queued.id);
            if (cancelled && 'refused' in cancelled)
              throw new Error(
                `Completion cancellation refused: ${cancelled.refused}`,
              );
          }
        });
      } catch (error: unknown) {
        this.logger.warn(
          '[LaneCompletionNotifier] Completion read reconciliation deferred',
          error instanceof Error
            ? error
            : new Error('Completion reconciliation failed'),
        );
      }
      const checkpoint = await this.checkpoint(entry);
      if (this.skipAcknowledged(key, info.agentId)) {
        await this.consumeAcknowledged(parentSessionId, key);
        return { delivered: false, reason: 'already-signalled', signal };
      }
      // A durable checkpoint owns the report even when envelope indexing fails.
      if (fits && checkpoint === 'durable') {
        claim?.accept();
        markEnqueued(held);
      }
      const saved = await this.parentDelivery.enqueue(
        completionEnqueueInput(entry),
      );
      if (fits && checkpoint !== 'durable') {
        // A refused completion keeps its text, with the reports, for the replay.
        claim?.accept();
        if ('refused' in saved) this.pendingReportMarks.set(key, held);
        else markEnqueued(held);
      }
      queueReviewCapture();
      const result = await this.settleEnqueue(
        entry,
        saved,
        checkpoint === 'durable',
      );
      if (result.delivered) clearPendingCompletionRead(key);
      if (!result.delivered && result.deliveryId) {
        const deliveryId = result.deliveryId;
        try {
          await reconcilePendingCompletionRead(key, async () => {
            try {
              await this.parentDelivery?.consumeCompletion(
                parentSessionId,
                key,
              );
              const queued = this.parentDelivery?.find(key);
              if (
                queued &&
                queued.state !== 'delivered' &&
                queued.state !== 'cancelled'
              ) {
                const cancelled = await this.parentDelivery?.cancel(deliveryId);
                if (cancelled && 'refused' in cancelled)
                  throw new Error(
                    `Completion cancellation refused: ${cancelled.refused}`,
                  );
              }
            } catch (error: unknown) {
              this.logger.warn(
                '[LaneCompletionNotifier] Could not cancel acknowledged completion',
                error instanceof Error
                  ? error
                  : new Error('Completion cancellation failed'),
              );
              throw error;
            }
          });
        } catch (error: unknown) {
          this.logger.warn(
            '[LaneCompletionNotifier] Completion cancellation remains pending',
            error instanceof Error
              ? error
              : new Error('Completion cancellation failed'),
          );
        }
      }
      if (result.reason !== 'storage-unavailable') this.remember(key);
      return {
        ...result,
        signal:
          checkpoint === 'durable' || !('refused' in saved)
            ? completionSignal
            : signal,
        completion,
      };
    }

    if (!activeParentSessionId) {
      queueReviewCapture();
      return {
        ...this.refuse('parent-session-not-active', signal, {
          parentSessionId: SessionId.from(parentSessionId),
        }),
        completion,
      };
    }

    try {
      await this.agentAdapter.sendMessageToSession(
        SessionId.from(parentSessionId),
        this.completionEnvelope(signal, info),
        {
          origin: {
            kind: 'peer',
            from: `ptah-agent:${signal.agentId}`,
            name: `${signal.cli} · ${signal.agentLabel}`,
          },
        },
      );
    } catch (error: unknown) {
      this.logger.warn(
        '[LaneCompletionNotifier] Completion signal send to parent failed',
        { agentId: signal.agentId, parentSessionId, error: String(error) },
      );
      queueReviewCapture();
      return {
        ...this.refuse('delivery-failed', signal, {
          parentSessionId,
          detail: 'parent-send-failed',
        }),
        completion,
      };
    }

    queueReviewCapture();

    this.logger.info('[LaneCompletionNotifier] Completion signal delivered', {
      agentId: signal.agentId,
      parentSessionId,
      cli: signal.cli,
      status: signal.status,
      verdict: signal.verdict,
      deliverables: signal.deliverables.length,
    });

    return { delivered: true, parentSessionId, signal, completion };
  }

  /**
   * Re-enqueue a durable or pending completion without rebuilding its signal,
   * rerunning the outcome recorder or the review capture. A key already in the
   * parent index or key shard enqueues nothing.
   */
  async replay(
    entry: ParentCompletionOutboxEntry,
  ): Promise<LaneCompletionResult> {
    if (this.skipAcknowledged(entry.dedupeKey, entry.agentId)) {
      await this.consumeAcknowledged(entry.parentSessionId, entry.dedupeKey);
      return { delivered: false, reason: 'already-signalled' };
    }
    const parentDelivery = this.parentDelivery;
    if (!parentDelivery)
      return { delivered: false, reason: 'chat-runtime-unavailable' };
    if (parentDelivery.isParentFrozen(entry.parentSessionId)) {
      this.pendingReplays.delete(entry.dedupeKey);
      return { delivered: false, reason: 'parent-session-not-active' };
    }
    let satisfied: boolean;
    try {
      satisfied = await parentDelivery.isCompletionSatisfied(
        entry.parentSessionId,
        entry.dedupeKey,
      );
    } catch (error: unknown) {
      this.logger.error(
        '[LaneCompletionNotifier] Completion replay blocked by unreadable storage',
        error instanceof Error
          ? error
          : new Error('Completion dedupe read failed'),
      );
      return {
        delivered: false,
        recorded: false,
        reason: 'storage-unavailable',
      };
    }
    if (satisfied) {
      this.settleReportMarks(entry.dedupeKey);
      return this.settleSatisfied(entry);
    }
    if (this.skipAcknowledged(entry.dedupeKey, entry.agentId)) {
      await this.consumeAcknowledged(entry.parentSessionId, entry.dedupeKey);
      return { delivered: false, reason: 'already-signalled' };
    }
    const saved = await parentDelivery.enqueue(completionEnqueueInput(entry));
    if (!('refused' in saved)) {
      this.settleReportMarks(entry.dedupeKey);
    }
    return this.settleEnqueue(entry, saved, true);
  }

  /** The completion that carries these reports is saved now. */
  private settleReportMarks(key: string): void {
    markEnqueued(this.pendingReportMarks.get(key) ?? []);
    this.pendingReportMarks.delete(key);
  }

  /** Replays every durable outbox entry; throws while any entry is still unsaved. */
  async replayOutbox(parentSessionId?: string): Promise<void> {
    if (!this.parentDelivery) return;
    const entries =
      await this.parentDelivery.listCompletionOutbox(parentSessionId);
    let unsaved = 0;
    for (const entry of entries) {
      const result = await this.replay(entry);
      if (result.reason === 'storage-unavailable') unsaved++;
    }
    if (unsaved > 0)
      throw new Error(`Completion outbox replay left ${unsaved} unsaved`);
  }

  /** Retry of a view-only `not-saved` delivery; undefined when no such entry exists. */
  async retryUnsaved(
    deliveryId: string,
  ): Promise<ParentDeliveryView | undefined> {
    if (!this.parentDelivery) return undefined;
    const key = deliveryId.slice('lane-delivery:'.length);
    const entry =
      this.pendingReplays.get(key) ??
      (await this.parentDelivery.listCompletionOutbox()).find(
        (candidate) => candidate.dedupeKey === key,
      );
    if (!entry) return undefined;
    await this.replay(entry);
    const saved = this.parentDelivery.find(key);
    return saved
      ? this.parentDelivery.toView(saved)
      : unsavedCompletionView(entry, Date.now());
  }

  /** Drainer tick: the durable outbox first, then completions with no durable record. */
  private async retryTick(): Promise<void> {
    let failed = false;
    try {
      await this.replayOutbox();
    } catch (error: unknown) {
      failed = true;
      this.logger.error(
        '[LaneCompletionNotifier] Completion outbox replay failed',
        error instanceof Error
          ? error
          : new Error('Completion outbox replay failed'),
      );
    }
    for (const entry of this.pendingReplays.values()) {
      const result = await this.replay(entry);
      if (result.reason === 'storage-unavailable') failed = true;
    }
    if (failed)
      throw new Error(
        'Completion replay incomplete; retrying on the next tick',
      );
  }

  private async scheduleStartupOutboxReplay(): Promise<void> {
    if (!this.parentDelivery) return;
    try {
      const entries = await this.parentDelivery.listCompletionOutbox();
      if (entries.length > 0) this.parentDelivery.scheduleRetry();
    } catch (error: unknown) {
      this.logger.error(
        '[LaneCompletionNotifier] Startup completion outbox check failed',
        error instanceof Error
          ? error
          : new Error('Startup completion outbox check failed'),
      );
      this.parentDelivery.scheduleRetry();
    }
  }

  private async checkpoint(
    entry: ParentCompletionOutboxEntry,
  ): Promise<LaneCheckpointResult> {
    const checkpointer = this.terminalCheckpoint();
    if (!checkpointer) {
      if (!this.checkpointMissingLogged)
        this.logger.warn(
          '[LaneCompletionNotifier] No terminal checkpoint; completions are live only',
        );
      this.checkpointMissingLogged = true;
      return 'not-applicable';
    }
    try {
      const result = await checkpointer.checkpoint(entry);
      if (result === 'failed')
        this.logger.error(
          '[LaneCompletionNotifier] Completion checkpoint failed',
          new Error(`Checkpoint failed for ${entry.dedupeKey}`),
        );
      return result;
    } catch (error: unknown) {
      this.logger.error(
        '[LaneCompletionNotifier] Completion checkpoint threw',
        error instanceof Error
          ? error
          : new Error('Completion checkpoint threw'),
      );
      return 'failed';
    }
  }

  private async settleSatisfied(
    entry: ParentCompletionOutboxEntry,
  ): Promise<LaneCompletionResult> {
    const parentDelivery = this.parentDelivery;
    const deliveryId = completionDeliveryId(entry.dedupeKey);
    this.pendingReplays.delete(entry.dedupeKey);
    parentDelivery?.clearUnsaved(deliveryId);
    await this.consumeAcknowledged(entry.parentSessionId, entry.dedupeKey);
    await parentDelivery?.backfillCompletionKeys(entry.parentSessionId);
    const delivered =
      parentDelivery?.find(entry.dedupeKey)?.state === 'delivered';
    return {
      delivered,
      recorded: true,
      deliveryId,
      parentSessionId: entry.parentSessionId,
      ...(delivered ? {} : { reason: 'already-signalled' as const }),
    };
  }

  /** Maps the store's answer; an unsaved completion is never reported as pending or recorded. */
  private async settleEnqueue(
    entry: ParentCompletionOutboxEntry,
    saved: ParentEnqueueResult,
    durable: boolean,
  ): Promise<LaneCompletionResult> {
    const parentDelivery = this.parentDelivery;
    if (!('refused' in saved) && wasTerminalReadAcknowledged(entry.dedupeKey)) {
      try {
        const cancelled = await parentDelivery?.cancel(saved.id);
        if (cancelled && 'refused' in cancelled)
          throw new Error(
            `Completion cancellation refused: ${cancelled.refused}`,
          );
      } catch (error: unknown) {
        this.logger.warn(
          '[LaneCompletionNotifier] Could not cancel acknowledged completion',
          error instanceof Error
            ? error
            : new Error('Completion cancellation failed'),
        );
        this.pendingReplays.set(entry);
      }
      this.skipAcknowledged(entry.dedupeKey, entry.agentId);
      return { delivered: false, reason: 'already-signalled' };
    }
    if ('refused' in saved) {
      if (saved.refused === 'parent-session-deleted') {
        this.pendingReplays.delete(entry.dedupeKey);
        this.pendingReportMarks.delete(entry.dedupeKey);
        this.logger.warn(
          '[LaneCompletionNotifier] Completion dropped for a deleted parent',
          {
            agentId: entry.agentId,
            parentSessionId: entry.parentSessionId,
          },
        );
        return { delivered: false, reason: 'parent-session-not-active' };
      }
      this.logger.error(
        '[LaneCompletionNotifier] Completion could not be saved',
        new Error(`Completion ${saved.refused}: ${entry.dedupeKey}`),
      );
      if (!durable) this.pendingReplays.set(entry);
      parentDelivery?.publishUnsaved(unsavedCompletionView(entry, Date.now()));
      return {
        delivered: false,
        recorded: false,
        reason: 'storage-unavailable',
      };
    }
    this.pendingReplays.delete(entry.dedupeKey);
    parentDelivery?.clearUnsaved(saved.id);
    await parentDelivery?.drain(entry.parentSessionId);
    const state = parentDelivery?.find(entry.dedupeKey)?.state;
    return {
      delivered: state === 'delivered',
      recorded: true,
      pending: state === 'pending',
      deliveryId: saved.id,
      parentSessionId: entry.parentSessionId,
    };
  }

  /**
   * Push the completion of one settled turn of a session child
   * (`ptah_session_start`, TASK_2026_584) into its parent.
   *
   * One signal per `{childSessionId}:turn:{n}` — the spawner may observe the
   * same settle twice (turn-ended and session-end paths) and the second call
   * is `already-signalled`. A `settle.correction` re-signal of a turn whose
   * outcome changed after it was signalled (TASK_2026_2378 D10) has its own
   * `{childSessionId}:turn:{n}:correction` key, so it is delivered once.
   * Deliverables are checked against the child's
   * `startedAt`, which is fixed for the child's life: a file written in an
   * earlier turn is still this run's work.
   *
   * When no parent id is live the refusal carries the BUILT envelope, so the
   * spawner can hold it and hand it to the parent's next `ptah_session_*`
   * call. Nothing here queues or retries.
   */
  async signalSessionChild(
    subject: SessionChildCompletionSubject,
    settle: SessionChildSettle,
  ): Promise<SessionChildCompletionDelivery> {
    const key =
      `${subject.childSessionId}:turn:${settle.turn}` +
      (settle.correction ? ':correction' : '');
    if (this.signalledKeys.includes(key)) {
      return { delivered: false, reason: 'already-signalled' };
    }
    this.remember(key);

    const claim = settle.correction
      ? undefined
      : await this.coalescer?.claim(
          `session:${subject.childSessionId}`,
          settle.turn,
        );

    try {
      let held = claim?.reports ?? [];
      let reportsDelivered = subject.reportsDelivered + held.length;
      let closingReport = held
        .map((report) => reportBody(report.message, report.summary))
        .join('\n\n');
      const startedMs = Date.parse(subject.startedAt);
      const measured = await this.checkDeliverables(
        {
          deliverables: subject.deliverables,
          taskFolder: subject.taskFolder,
          workingDirectory: subject.worktreePath,
          id: subject.childSessionId,
        },
        startedMs,
      );
      // Without a reference time nothing can prove a deliverable is this
      // child's work, and in a fresh worktree every tracked file already
      // exists. Fail closed: every deliverable counts as NOT written by this run
      // (verdict `no-deliverable`), never as delivered. Session subjects only —
      // the lane path keeps omitting the flag.
      let checks = measured;
      if (!Number.isFinite(startedMs)) {
        this.logger.warn(
          '[LaneCompletionNotifier] Session child startedAt is not a date; ' +
            'treating every deliverable as not written by this run',
          {
            childSessionId: subject.childSessionId,
            startedAt: subject.startedAt,
          },
        );
        checks = measured.map((check) => ({
          ...check,
          writtenAfterSpawn: false,
        }));
      }
      const latestSettle = withLatestCause(settle);
      const plainEnvelope = buildSessionChildCompletionEnvelope(
        subject,
        latestSettle,
        checks,
      );
      let joinedSubject: SessionChildCompletionSubject = {
        ...subject,
        closingReport,
        reportsDelivered,
      };
      let envelope = buildSessionChildCompletionEnvelope(
        joinedSubject,
        latestSettle,
        checks,
      );
      if (
        claim &&
        held.length > 0 &&
        envelope.text.length > PARENT_ENVELOPE_MAX_BODY_CHARS
      ) {
        // Each report fits into one turn, but the joined completion envelope does not.
        reportsDelivered = subject.reportsDelivered + (await claim.release());
        held = [];
        closingReport = '';
        joinedSubject = { ...subject, closingReport, reportsDelivered };
        envelope = buildSessionChildCompletionEnvelope(
          joinedSubject,
          latestSettle,
          checks,
        );
      }

      const candidates = subject.parentSessionIds
        .map((id) => SessionId.safeParse(id?.trim()))
        .filter((id): id is SessionId => !!id);
      if (candidates.length === 0) {
        return this.refuseSessionChild('no-parent-recorded', plainEnvelope, {
          detail: 'the child records no parent session id',
        });
      }

      if (!this.agentAdapter) {
        return this.refuseSessionChild(
          'chat-runtime-unavailable',
          plainEnvelope,
          {
            detail:
              'no agent adapter is registered in this host, so no chat session ' +
              'can be driven',
          },
        );
      }

      const adapter = this.agentAdapter;
      // The first recorded parent is the owner. An unreachable owner never
      // authorizes delivery to a later session in the list.
      const parentSessionId = SessionId.from(
        await this.forwardTarget(candidates[0]),
      );

      const facts: ChildNoticeFacts = {
        status: settle.status,
        verdict: plainEnvelope.verdict,
        deliverableSignature: buildDeliverableSignature(checks),
      };
      const recapText =
        subject.turnRecap?.trim() || subject.lastRecap?.trim() || '';

      if (held.length === 0 && this.noticeLedger) {
        const ledgerSnapshot = this.noticeLedger.snapshot(
          subject.childSessionId,
        );
        const parentMsgMs = subject.lastParentMessageAt
          ? Date.parse(subject.lastParentMessageAt)
          : undefined;
        const parentMessagedSinceLastTold =
          parentMsgMs !== undefined &&
          Number.isFinite(parentMsgMs) &&
          ledgerSnapshot?.lastToldAtMs !== undefined &&
          parentMsgMs > ledgerSnapshot.lastToldAtMs;
        const parsedSettleMs = Date.parse(settle.completedAt);
        const nowMs = Date.now();
        const settleMs = Number.isFinite(parsedSettleMs)
          ? parsedSettleMs
          : nowMs;
        const decision = decideCompletionWake({
          turn: settle.turn,
          status: settle.status,
          verdict: plainEnvelope.verdict,
          correction: !!settle.correction,
          stopped: !!subject.endState?.(),
          neverStarted: !!subject.neverStartedReason,
          handedOff: settle.status === 'handed-off',
          hasNotice: subject.hasNotice ?? false,
          pendingInput: subject.pendingInput ?? false,
          rollbackFailed: subject.rollback?.some((step) => !step.ok) ?? false,
          foundOutsideTaskFolder: checks.some(
            (check) => check.foundOutsideTaskFolder,
          ),
          cause: latestSettle.cause,
          turnRecap: subject.turnRecap,
          facts,
          ledger: ledgerSnapshot,
          parentMessagedSinceLastTold,
          nowMs,
          settleMs,
        });
        if (!decision.wake) {
          const quietCarryText = subject.turnRecap?.trim() ?? '';
          this.noticeLedger.recordQuietCompletion(
            subject.childSessionId,
            facts,
            settle.turn,
            quietCarryText || undefined,
          );
          const quietBase = subject.carriedQuietNote?.trim()
            ? buildSessionChildCompletionEnvelope(
                { ...subject, carriedQuietNote: undefined },
                latestSettle,
                checks,
              )
            : plainEnvelope;
          const quietEnvelope = attachQuietNote(quietBase, quietCarryText);
          this.logger.info(
            '[LaneCompletionNotifier] Session child completion suppressed (quiet)',
            {
              childSessionId: subject.childSessionId,
              parentSessionId,
              turn: settle.turn,
              reason: decision.reason,
              verdict: quietEnvelope.verdict,
            },
          );
          return {
            delivered: true,
            quiet: true,
            parentSessionId,
            envelope: quietEnvelope,
          };
        }
      }

      if (!adapter.isSessionActive(parentSessionId)) {
        return this.refuseSessionChild(
          'parent-session-not-active',
          plainEnvelope,
          {
            parentSessionIds: candidates,
          },
        );
      }

      // Called here and again by the adapter at its enqueue (D16, D18), so the
      // envelope returned below is the one the parent queue accepted.
      const admitText = (): string => {
        const latest = withLatestCause(settle);
        if (latest.cause !== envelope.cause) {
          envelope = buildSessionChildCompletionEnvelope(
            joinedSubject,
            latest,
            checks,
          );
        }
        return envelope.text;
      };
      const origin = {
        kind: 'peer' as const,
        from: `ptah-session:${subject.childSessionId}`,
        name: `session · ${subject.label}`,
      };
      const render = (): string | undefined => {
        const stopped = joinedSubject.endState?.();
        if (!stopped) return admitText();
        return buildSessionChildCompletionEnvelope(
          joinedSubject,
          withLatestCause(settle),
          checks,
          stopped,
        ).text;
      };
      try {
        if (this.noticeGate) {
          await this.noticeGate.send(adapter, parentSessionId, {
            text: admitText(),
            label: `session · ${subject.label}`,
            origin,
            resolveContent: admitText,
            render,
          });
        } else {
          await adapter.sendMessageToSession(parentSessionId, admitText(), {
            origin,
            resolveContent: admitText,
            renderAtDelivery: render,
          });
        }
      } catch (error: unknown) {
        return this.refuseSessionChild('delivery-failed', plainEnvelope, {
          parentSessionId,
          detail: error instanceof Error ? error.message : String(error),
        });
      }

      claim?.accept();
      markEnqueued(held);
      for (const report of held)
        this.noticeLedger?.recordReportSent(
          subject.childSessionId,
          report.message,
          report.turn ?? settle.turn,
        );
      this.noticeLedger?.recordCompletionTold(
        subject.childSessionId,
        facts,
        recapText,
        settle.turn,
      );

      this.logger.info(
        '[LaneCompletionNotifier] Session child completion delivered',
        {
          childSessionId: subject.childSessionId,
          parentSessionId,
          turn: settle.turn,
          status: settle.status,
          verdict: envelope.verdict,
          deliverables: checks.length,
        },
      );

      return { delivered: true, parentSessionId, envelope };
    } finally {
      // Reports that the completion did not carry go alone.
      await claim?.release();
    }
  }

  private refuseSessionChild(
    reason: SessionChildCompletionRefusalReason,
    envelope: SessionChildCompletionEnvelope,
    context: Record<string, unknown> & { detail?: string } = {},
  ): SessionChildCompletionDelivery {
    this.logger.warn(
      '[LaneCompletionNotifier] Session child completion not delivered',
      {
        reason,
        childSessionId: envelope.childSessionId,
        turn: envelope.turn,
        verdict: envelope.verdict,
        ...context,
      },
    );
    return {
      delivered: false,
      reason,
      ...(context.detail ? { detail: context.detail } : {}),
      envelope,
    };
  }

  /** The signal, with every declared deliverable checked against disk. */
  private async buildSignal(
    info: AgentProcessInfo,
    completedAt: string,
    context: LaneCompletionContext,
  ): Promise<LaneCompletionSignal> {
    const startedMs = Date.parse(info.startedAt);
    const completedMs = Date.parse(completedAt);
    const durationMs =
      Number.isFinite(startedMs) && Number.isFinite(completedMs)
        ? Math.max(completedMs - startedMs, 0)
        : 0;

    const deliverables = await this.checkDeliverables(
      {
        deliverables: info.deliverables ?? [],
        taskFolder: info.taskFolder,
        workingDirectory: info.workingDirectory,
        id: info.agentId,
      },
      startedMs,
    );

    return {
      agentId: info.agentId,
      cli: info.cli,
      agentLabel: laneLabel(info),
      ...(info.role ? { role: info.role } : {}),
      status: info.status,
      ...(info.exitCode !== undefined ? { exitCode: info.exitCode } : {}),
      startedAt: info.startedAt,
      completedAt,
      durationMs,
      ...(info.taskFolder ? { taskFolder: info.taskFolder } : {}),
      taskHeadline: headline(info.task),
      deliverables,
      declaredDeliverables: info.deliverables ?? [],
      deliverableCandidates: (info.deliverables ?? []).map((entry) => [
        ...deliverableCandidates(
          {
            deliverables: info.deliverables ?? [],
            taskFolder: info.taskFolder,
            workingDirectory: info.workingDirectory,
            id: info.agentId,
          },
          entry,
        ),
      ]),
      verdict: LaneCompletionNotifier.verdictOf(
        info.status,
        info.stopReason,
        deliverables,
        context.rateLimited ?? false,
        context.reportsDelivered,
      ),
      reportsDelivered: context.reportsDelivered,
      reportAttempts: context.reportAttempts ?? 0,
      reportsFailed: context.reportsFailed ?? 0,
      ...(context.heldBudgetWarning ? { heldBudgetWarning: true } : {}),
      ...(info.mcpAttachment ? { mcpAttachment: info.mcpAttachment } : {}),
      ...(info.mcpAttachmentWarning
        ? { mcpAttachmentWarning: info.mcpAttachmentWarning }
        : {}),
      ...(info.cliSessionId ? { cliSessionId: info.cliSessionId } : {}),
      ...(info.stopReason ? { stopReason: info.stopReason } : {}),
      ...(isAgentBudgetStopReason(info.stopReason)
        ? {
            progressPointer:
              deliverables.find(
                (item) =>
                  item.exists &&
                  (item.bytes ?? 0) > 0 &&
                  item.writtenAfterSpawn !== false,
              )?.path ??
              `last completed turn ${info.agentBudget?.turnIds.at(-1) ?? 'unavailable'} in CLI Session ID ${info.cliSessionId ?? 'unavailable'}`,
            budgetLimit:
              info.stopReason === 'budget'
                ? `${info.agentBudget?.stopWeightedTokens ?? 'configured'} weighted tokens`
                : info.stopReason === 'duration'
                  ? `${info.agentBudget?.maxDurationMin ?? 'configured'} minutes`
                  : 'completed-turn telemetry required',
          }
        : {}),
      ...(context.toolCalls !== undefined
        ? { toolCalls: context.toolCalls }
        : {}),
      ...(context.queuedMessagesDropped
        ? { queuedMessagesDropped: context.queuedMessagesDropped }
        : {}),
      ...(info.stopReason === 'repeat-call' && context.repeatedCalls
        ? { repeatedCalls: context.repeatedCalls }
        : {}),
    };
  }

  private async checkDeliverables(
    target: DeliverableTarget,
    startedMs: number,
  ): Promise<readonly LaneDeliverableCheck[]> {
    // Independent read-only checks; `Promise.all` keeps the declared order.
    return Promise.all(
      target.deliverables.map((entry) =>
        this.checkOne(target, entry, startedMs),
      ),
    );
  }

  /**
   * One deliverable. A read failure is reported as `exists: false` rather than
   * thrown: the signal is worth more than its most pessimistic field, and an
   * unreadable deliverable is indistinguishable from a missing one for every
   * decision the orchestrator makes next.
   */
  private async checkOne(
    target: DeliverableTarget,
    entry: string,
    startedMs: number,
  ): Promise<LaneDeliverableCheck> {
    return checkLaneDeliverable(
      this.fileSystem,
      target,
      entry,
      startedMs,
      (path, error) => {
        this.logger.warn(
          '[LaneCompletionNotifier] Could not read a declared deliverable',
          {
            agentId: target.id,
            path,
            detail: error instanceof Error ? error.message : String(error),
          },
        );
      },
    );
  }

  /**
   * An existing but EMPTY deliverable counts as missing. A zero-byte file is
   * what a lane leaves behind when it opened its output and then died, and
   * calling that `delivered` would reintroduce the defect in a new shape.
   *
   * A lane the HOST stopped (`stopReason`) may already
   * have written its deliverables, so it is judged by them like a completed
   * lane. A caller stop (the user's Stop or `ptah_agent_stop`: status
   * `stopped`, no `stopReason`) is `stopped`, not a failure. `failed` stays
   * for a crash or a timeout.
   */
  private static verdictOf(
    status: AgentProcessInfo['status'],
    stopReason: AgentProcessInfo['stopReason'],
    deliverables: readonly LaneDeliverableCheck[],
    rateLimited: boolean,
    _reportsDelivered = 0,
  ): LaneCompletionVerdict {
    if (stopReason === 'usage-limit' || stopReason === 'auth') return 'failed';
    if (status === 'stopped' && stopReason === undefined) return 'stopped';
    const hostStopped = status === 'stopped' && stopReason !== undefined;
    if (status !== 'completed' && !hostStopped) return 'failed';
    const allFresh =
      deliverables.length > 0 &&
      deliverables.every(
        (check) =>
          check.exists &&
          (check.bytes ?? 0) > 0 &&
          check.writtenAfterSpawn !== false,
      );
    if (rateLimited && !allFresh) return 'failed';
    if (deliverables.length === 0) return 'unverified';
    if (!allFresh) return 'no-deliverable';
    // A file that only the working-directory fallback found is not tied to this lane.
    return deliverables.some((check) => check.foundOutsideTaskFolder)
      ? 'unverified'
      : 'delivered';
  }

  private completionEnvelope(
    signal: LaneCompletionSignal,
    info: AgentProcessInfo,
  ): string {
    const failed = signal.reportsFailed ?? 0;
    const reports = `Report delivery: ${signal.reportsDelivered} sent; ${failed} failed.`;
    const body = buildLaneCompletionEnvelope(signal)
      .replace(
        `verdict="${signal.verdict}"`,
        `verdict="${signal.verdict}"` +
          ` report-delivery="${signal.reportsDelivered}-sent" reports-failed="${failed}"`,
      )
      .replace(
        '\nDeliverables:',
        `\n${reports}${failed ? `\nNext: ${failed} report attempts failed; inspect the lane output and deliverable.` : ''}\nDeliverables:`,
      );
    if (info.stopReason !== 'usage-limit' && info.stopReason !== 'auth')
      return body;
    const resetDate =
      info.stopResetAt === undefined ? undefined : new Date(info.stopResetAt);
    const reset =
      resetDate && Number.isFinite(resetDate.getTime())
        ? ` reset-at="${resetDate.toISOString()}"`
        : '';
    return reset
      ? body.replace('<agent-lane-completed ', `<agent-lane-completed${reset} `)
      : body;
  }

  /**
   * A review lane's run is captured only when it delivered: a failed run or
   * one whose deliverables are missing, empty or stale left no review of its
   * own, and a file from an earlier run must not count again under this run.
   * Review kind is explicit task kind, then phase kind, then the role alias.
   */
  private static capturesReview(
    info: AgentProcessInfo,
    signal: LaneCompletionSignal,
  ): boolean {
    return (
      resolveTaskKind(
        info.taskKind ?? null,
        phaseKindFromAgentInfo(info),
        info.role ?? null,
      ).taskKind === 'review' &&
      // A stopped review is unfinished: its file can be partial.
      signal.verdict !== 'failed' &&
      signal.verdict !== 'stopped' &&
      signal.verdict !== 'no-deliverable' &&
      signal.deliverables.length > 0
    );
  }

  private async captureReview(
    info: AgentProcessInfo,
    runId: string,
    deliverables: readonly LaneDeliverableCheck[],
  ): Promise<void> {
    try {
      const recorder = this.outcomeRecorder();
      if (!recorder?.captureReview) return;
      const workingDirectory = resolve(info.workingDirectory);
      const roots = info.taskFolder
        ? [workingDirectory, resolve(workingDirectory, info.taskFolder)]
        : [workingDirectory];
      // A file that only the working-directory fallback found can belong to
      // another lane in the shared directory: it is not this reviewer's verdict.
      const atDeclaredPlace = deliverables.filter(
        (check) => !check.foundOutsideTaskFolder,
      );
      if (atDeclaredPlace.length < deliverables.length)
        this.logger.warn(
          '[LaneCompletionNotifier] Review deliverables found outside the task folder not captured',
          { runId, count: deliverables.length - atDeclaredPlace.length },
        );
      const read = await readReviewDeliverables(atDeclaredPlace, roots, {
        fileSystem: this.fileSystem,
      });
      if (read.skipped.length > 0)
        this.logger.warn(
          '[LaneCompletionNotifier] Review deliverables skipped',
          { runId, skipped: read.skipped },
        );
      if (read.filesRead === 0) return;
      await recorder.captureReview({ reviewerRunId: runId, text: read.text });
    } catch (error: unknown) {
      // degradation-audit: reported - review capture is optional evidence
      this.logger.warn('[LaneCompletionNotifier] Review capture failed', {
        runId,
        code: error instanceof Error ? error.name : 'UNKNOWN',
      });
    }
  }

  /**
   * A refusal is logged at `warn` with its reason: on the orchestrator side an
   * undelivered signal is completely invisible, and the poll fallback is only
   * reachable by someone who knows the push did not arrive.
   */
  private refuse(
    reason: LaneCompletionRefusalReason,
    signal: LaneCompletionSignal,
    context: Record<string, unknown> = {},
  ): LaneCompletionDelivery {
    this.logger.warn(
      '[LaneCompletionNotifier] Completion signal not delivered',
      {
        reason,
        agentId: signal.agentId,
        cli: signal.cli,
        status: signal.status,
        verdict: signal.verdict,
        ...context,
      },
    );
    return { delivered: false, reason, signal };
  }

  /** The session that owns the lane now, after any kept handoff. */
  private async resolveParent(
    info: AgentProcessInfo,
  ): Promise<string | undefined> {
    const recorded = info.parentSessionId?.trim();
    return recorded
      ? this.forwardTarget(SessionId.safeParse(recorded) ?? recorded)
      : undefined;
  }

  private activeParent(parentSessionId: string | undefined): string | null {
    const sessionId = SessionId.safeParse(parentSessionId);
    return sessionId && this.agentAdapter?.isSessionActive(sessionId)
      ? sessionId
      : null;
  }

  private isParentGated(parentSessionId: string): boolean {
    let gated = false;
    this.notifyTerminalPort((port) => {
      gated = port.isGated(parentSessionId);
    });
    return gated;
  }

  private enqueueOutcome(
    info: AgentProcessInfo,
    context: LaneCompletionContext,
    key: string,
    signal: LaneCompletionSignal,
    activeParentSessionId: string | null,
    onChanges: ((filesChanged: number | null) => void) | undefined,
  ): void {
    if (this.outcomeKeys.has(key)) return;
    this.outcomeKeys.add(key);
    if (this.outcomeKeys.size > SIGNALLED_HISTORY_SIZE) {
      const oldest = this.outcomeKeys.values().next().value;
      if (oldest !== undefined) this.outcomeKeys.delete(oldest);
    }
    enqueueLaneCompletionOutcome(
      this.outcomeRecorder,
      this.logger,
      info,
      key,
      signal,
      {
        authMatched: context.authMatched ?? false,
        rateLimited: context.rateLimited,
        infrastructureMatched: context.infrastructureMatched,
      },
      activeParentSessionId,
      context.usage,
      onChanges,
    );
  }

  /**
   * The parent read the ending before its signal started, so nothing is
   * delivered, but an active gate still needs the ending and file count.
   */
  private async noteAcknowledgedEnding(
    info: AgentProcessInfo,
    context: LaneCompletionContext,
    completedAt: string,
    key: string,
  ): Promise<void> {
    try {
      const parentSessionId = await this.resolveParent(info);
      if (!parentSessionId || !this.isParentGated(parentSessionId)) return;
      const signal = await this.buildSignal(info, completedAt, context);
      if (!this.isParentGated(parentSessionId)) return;
      const onChanges = this.noteLaneEnded(
        info,
        signal,
        context,
        key,
        parentSessionId,
      );
      this.enqueueOutcome(
        info,
        context,
        key,
        signal,
        this.activeParent(parentSessionId),
        onChanges,
      );
    } catch (error: unknown) {
      // degradation-audit: reported - gate updates must not delay settlement.
      this.logTerminalEventError(error);
    }
  }

  /**
   * Sends the terminal event and returns the callback for the changed-file
   * count, or `undefined` when the host has no port.
   */
  private noteLaneEnded(
    info: AgentProcessInfo,
    signal: LaneCompletionSignal,
    context: LaneCompletionContext,
    key: string,
    parentSessionId: string,
  ): ((filesChanged: number | null) => void) | undefined {
    const ended = laneEndedEvent(info, signal, context, key, parentSessionId);
    if (!this.notifyTerminalPort((port) => port.noteLaneEnded(ended)))
      return undefined;
    return (filesChanged) => {
      this.notifyTerminalPort((port) =>
        port.noteLaneChanges(laneChangesEvent(ended, filesChanged)),
      );
    };
  }

  /**
   * False only when the host has no port. A port error is logged and never
   * stops the completion.
   */
  private notifyTerminalPort(
    notify: (port: LaneTerminalPort) => void,
  ): boolean {
    try {
      const port = this.terminalPort();
      if (!port) return false;
      notify(port);
    } catch (error: unknown) {
      this.logTerminalEventError(error);
    }
    return true;
  }

  private logTerminalEventError(error: unknown): void {
    this.logger.error(
      '[LaneCompletionNotifier] Lane terminal event failed',
      error instanceof Error ? error : new Error(String(error)),
    );
  }

  private remember(key: string): void {
    this.signalledKeys.push(key);
    if (this.signalledKeys.length > SIGNALLED_HISTORY_SIZE) {
      this.signalledKeys.splice(
        0,
        this.signalledKeys.length - SIGNALLED_HISTORY_SIZE,
      );
    }
  }

  private skipAcknowledged(key: string, agentId: string): boolean {
    if (!wasTerminalReadAcknowledged(key)) return false;
    this.logger.debug(
      '[LaneCompletionNotifier] Skipped acknowledged completion',
      {
        agentId,
        key,
      },
    );
    return true;
  }

  private async consumeAcknowledged(
    parentSessionId: string | undefined,
    key: string,
  ): Promise<void> {
    if (!parentSessionId) return;
    try {
      await this.parentDelivery?.consumeCompletion(parentSessionId, key);
    } catch (error: unknown) {
      this.logger.warn(
        '[LaneCompletionNotifier] Could not settle acknowledged completion',
        error instanceof Error
          ? error
          : new Error('Completion settlement failed'),
      );
    }
  }
}

function buildDeliverableSignature(
  checks: readonly LaneDeliverableCheck[],
): string {
  return checks
    .map(
      (check) =>
        `${check.path}:${check.exists ? '1' : '0'}:${(check.bytes ?? 0) > 0 ? '1' : '0'}:${
          check.writtenAfterSpawn === undefined
            ? 'u'
            : check.writtenAfterSpawn
              ? '1'
              : '0'
        }`,
    )
    .join('|');
}

function appendQuietNoteToEnvelopeText(
  envelopeText: string,
  carriedText: string,
): string {
  const trimmed = carriedText.trim();
  if (!trimmed) return envelopeText;
  const closing = '</agent-lane-completed>';
  if (!envelopeText.endsWith(closing)) return envelopeText;
  return (
    envelopeText.slice(0, -closing.length) +
    `\nNot new, written after the report: ${trimmed}\n` +
    closing
  );
}

function attachQuietNote(
  envelope: SessionChildCompletionEnvelope,
  carriedText: string,
): SessionChildCompletionEnvelope {
  const text = appendQuietNoteToEnvelopeText(envelope.text, carriedText);
  if (text === envelope.text) return envelope;
  return {
    ...envelope,
    text,
    ...(envelope.completion
      ? { completion: { ...envelope.completion, parentSignal: text } }
      : {}),
  };
}
