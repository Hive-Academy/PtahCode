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
import {
  isAbsolute,
  resolve,
  posix as posixPath,
  win32 as win32Path,
} from 'path';
import { inject, injectable } from 'tsyringe';
import { SessionHandoffAckStore } from '../session-children/session-handoff-ack.store';
import { deliveryTarget } from '../session-children/session-handoff-lineage';
import { TOKENS, Logger } from '@ptah-extension/vscode-core';
import {
  PLATFORM_TOKENS,
  type IFileSystemProvider,
} from '@ptah-extension/platform-core';
import { SessionId, isAgentBudgetStopReason } from '@ptah-extension/shared';
import {
  resolveTaskKind,
  type LaneOutcomeRecorder,
} from '@ptah-extension/lane-outcomes';
import { enqueueLaneCompletionOutcome } from './lane-completion-outcome';
import {
  AgentReportCoalescer,
  attachFinalReport,
  type HeldReport,
} from './agent-report-coalescer';
import { buildLaneCompletionEnvelope } from './lane-completion-envelope';
import { clearPendingCompletionRead, reconcilePendingCompletionRead, wasTerminalReadAcknowledged } from './completion-read-ack';
import {
  buildLaneCompletionResult,
  buildSessionCompletionResult,
  phaseKindFromAgentInfo,
} from './lane-completion-result';
import { ParentDeliveryDrainerService } from './parent-delivery/parent-delivery-drainer.service';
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
function escapeAttribute(value: string): string {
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
  const path = resolveDeliverablePath(target, entry);
  try {
    if (!(await fileSystem.exists(path))) return { path, exists: false };
    const stat = await fileSystem.stat(path);
    return {
      path,
      exists: true,
      bytes: stat.size,
      ...(Number.isFinite(startedMs)
        ? { writtenAfterSpawn: stat.mtime >= startedMs }
        : {}),
    };
  } catch (error: unknown) {
    onError(path, error);
    return { path, exists: false };
  }
}

/** The subset of `node:path` this resolver needs, so a test can supply `path.posix` or `path.win32` directly. */
interface PlatformPath {
  isAbsolute(path: string): boolean;
  resolve(...paths: string[]): string;
}

/**
 * Resolves a declared deliverable to the path this host checks on disk.
 *
 * Contract for a foreign-platform spelling (exercised directly with
 * `path.posix` / `path.win32` in the spec, not only through the ambient,
 * platform-native `platformPath` default below):
 *
 *  - A path absolute in the FOREIGN platform's syntax only (a Windows
 *    drive-absolute or UNC path read on POSIX; there is no POSIX-only
 *    absolute syntax win32 fails to recognize, since it accepts `/` too) is
 *    NOT absolute here. It is one opaque, literal path segment — never
 *    split on the foreign separator — joined under the task folder like
 *    any other entry. This is deliberately the boring, safe case: it
 *    produces an odd-looking deliverable name instead of escaping to a
 *    local path the caller never named (TASK_2026_2377 review R2).
 *  - A path absolute in the CURRENT platform's own syntax resolves exactly
 *    as `platformPath.resolve` defines it — including a Windows
 *    drive-relative or root-relative spelling, which Node resolves against
 *    the current drive's working directory, not this function's
 *    `workingDirectory` argument.
 *
 * `startsWithFolder` below is intentionally separator-agnostic regardless
 * of platform: unlike absoluteness, "does this entry already name the task
 * folder" is a question about the entry's OWN written form, not about how
 * the current OS resolves paths, so treating `\` and `/` alike there does
 * not misclassify anything the way normalizing before the absoluteness
 * test did.
 */
function resolveDeliverablePathFor(
  platformPath: PlatformPath,
  target: DeliverableTarget,
  entry: string,
): string {
  if (platformPath.isAbsolute(entry)) return platformPath.resolve(entry);
  const { taskFolder, workingDirectory } = target;
  if (!taskFolder) return platformPath.resolve(workingDirectory, entry);
  if (platformPath.isAbsolute(taskFolder))
    return platformPath.resolve(taskFolder, entry);
  // An entry already written relative to the working directory names the
  // task folder itself; joining it onto the task folder again doubles it.
  if (startsWithFolder(entry, taskFolder))
    return platformPath.resolve(workingDirectory, entry);
  return platformPath.resolve(workingDirectory, taskFolder, entry);
}

/** Exported for the spec to drive `resolveDeliverablePathFor` directly with `path.posix` / `path.win32`. */
export function resolveDeliverablePathOn(
  platform: 'posix' | 'win32',
  target: DeliverableTarget,
  entry: string,
): string {
  return resolveDeliverablePathFor(
    platform === 'win32' ? win32Path : posixPath,
    target,
    entry,
  );
}

function resolveDeliverablePath(
  target: DeliverableTarget,
  entry: string,
): string {
  return resolveDeliverablePathFor(
    process.platform === 'win32' ? win32Path : posixPath,
    target,
    entry,
  );
}

/** True when relative `entry` begins with the relative `folder` as whole path segments. */
function startsWithFolder(entry: string, folder: string): boolean {
  const segments = (path: string): string[] =>
    path.split(/[\\/]+/).filter((segment) => segment !== '' && segment !== '.');
  const folderSegments = segments(folder);
  const entrySegments = segments(entry);
  return (
    folderSegments.length > 0 &&
    entrySegments.length > folderSegments.length &&
    folderSegments.every((segment, index) => entrySegments[index] === segment)
  );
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
  return `${check.bytes} bytes${stale}`;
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
  return allWritten ? 'delivered' : 'no-deliverable';
}

function sessionChildNextAction(verdict: LaneCompletionVerdict): string {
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
export function buildSessionChildCompletionEnvelope(
  subject: SessionChildCompletionSubject,
  settle: SessionChildSettle,
  deliverables: readonly LaneDeliverableCheck[],
): SessionChildCompletionEnvelope {
  const verdict = subject.neverStartedReason?.startsWith('cancelled before start')
    ? 'unverified' : sessionChildVerdictOf(settle.status, deliverables);
  const startedMs = Date.parse(subject.startedAt);
  const completedMs = Date.parse(settle.completedAt);
  const durationMs =
    Number.isFinite(startedMs) && Number.isFinite(completedMs)
      ? Math.max(completedMs - startedMs, 0)
      : 0;

  const attrs = [
    `agent-id="${escapeAttribute(subject.childSessionId)}"`,
    `agent="${escapeAttribute(subject.label)}"`,
    'cli="ptah-session"',
    `status="${escapeAttribute(settle.status)}"`,
    `verdict="${escapeAttribute(verdict)}"`,
    `turn="${settle.turn}"`,
  ].join(' ');

  const lines: string[] = [
    subject.neverStartedReason
      ? `Child session ${subject.label} did not start: ${subject.neverStartedReason}.`
      : `Child session ${subject.label} settled: ${settle.status} after ` +
        `${formatDuration(durationMs)} (settled turn ${settle.turn}).`,
    `Task: ${headline(subject.task) || '(no task headline)'}`,
    `Branch: ${subject.branch}`,
    subject.neverStartedReason
      ? rollbackResourceLine(subject.rollback, subject.worktreePath, subject.branch)
      : `Worktree: ${subject.worktreePath}`,
  ];
  if (settle.status === 'handed-off' && subject.succeededBy) {
    lines.push(
      `Work continues in successor child session ${subject.succeededBy}.`,
    );
    if (subject.undeliveredHeldMessages?.length) {
      lines.push(
        `Not delivered: ${subject.undeliveredHeldMessages.length} held message(s) were lost during the handoff: ` +
          subject.undeliveredHeldMessages
            .map((m) => `#${m.index} "${m.preview}"`)
            .join('; ') +
          '. Send them again to the successor.',
      );
    }
  }
  if (subject.taskFolder) lines.push(`Task folder: ${subject.taskFolder}`);
  if (deliverables.length === 0) {
    lines.push('Deliverables: none were declared, so nothing was checked.');
  } else {
    lines.push('Deliverables:', ...deliverables.map(deliverableLine));
  }
  lines.push(`Reports sent by this child so far: ${subject.reportsDelivered}.`);
  const recap = subject.lastRecap?.trim();
  if (recap) lines.push(`Last message: ${recap}`);
  lines.push(subject.neverStartedReason
    ? 'Next: review the reason and start a new child if the task still needs work; this admission holds no slot.'
    : sessionChildNextAction(verdict));

  const text = `<agent-lane-completed ${attrs}>\n${lines.join(
    '\n',
  )}\n</agent-lane-completed>`;
  return {
    childSessionId: subject.childSessionId,
    turn: settle.turn,
    verdict,
    text,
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
      case 'remove-worktree': return `worktree ${worktreePath}`;
      case 'delete-branch': return `branch ${branch}`;
      case 'remove-link': return 'child tab or link';
      case 'release-mcp-root': return 'Ptah tool access for the worktree';
      case 'release-policy': return 'child permission policy';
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
  /** Tool calls the lane guard counted for the lane's last task. */
  readonly toolCalls?: number;
  /** Caller messages a host stop discarded from the queue. */
  readonly queuedMessagesDropped?: number;
  /** Times the repeated call ran, for a `repeat-call` stop. */
  readonly repeatedCalls?: number;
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
  private readonly pendingReportMarks = new Map<string, HeldReport>();
  /** Lanes whose parent retired them; their completions are never delivered. */
  private readonly retiredAgents = new Set<string>();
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
  ) {
    this.pendingReplays = new PendingCompletionReplays(logger);
    this.parentDelivery?.onRetryTick(() => this.retryTick());
    void this.scheduleStartupOutboxReplay();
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
      if (!this.agentAdapter || !target || !this.agentAdapter.isSessionActive(target))
        throw new Error('Parent session is not active');
      await this.agentAdapter.sendMessageToSession(target, text, {
        origin: { kind: 'peer', from: `ptah-agent:${info.agentId}`, name: originName },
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
   * Retire a lane: its parent no longer wants its result. Drops the report the
   * coalescer holds for it, cancels its undelivered outbox entries and
   * unsaved replays, and refuses every later completion signal for it.
   * Never throws; a lane with nothing queued is a no-op.
   */
  async retire(agentId: string): Promise<void> {
    this.retiredAgents.add(agentId);
    while (this.retiredAgents.size > SIGNALLED_HISTORY_SIZE) {
      const oldest = this.retiredAgents.values().next().value;
      if (oldest === undefined) break;
      this.retiredAgents.delete(oldest);
    }
    this.coalescer?.take(agentId);
    for (const entry of this.pendingReplays.values()) {
      if (entry.agentId === agentId) this.pendingReplays.delete(entry.dedupeKey);
    }
    if (!this.parentDelivery) return;
    const queued = this.parentDelivery
      .list()
      .filter(
        (entry) =>
          entry.agentId === agentId &&
          entry.state !== 'delivered' &&
          entry.state !== 'cancelled',
      );
    for (const entry of queued) {
      try {
        const cancelled = await this.parentDelivery.cancel(entry.id, 'lane retired');
        if ('refused' in cancelled)
          this.logger.warn('[LaneCompletionNotifier] Retired lane delivery not cancelled', {
            agentId,
            deliveryId: entry.id,
            refused: cancelled.refused,
          });
      } catch (error: unknown) {
        // Retiring is best effort per entry: one failed cancel must not keep
        // the rest queued, and stop() must not fail because of it.
        this.logger.error(
          '[LaneCompletionNotifier] Retired lane delivery cancel failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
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
    try {
      return await this.signalOnce(
        info,
        context,
        completedAt,
        key,
        firstSignal,
      );
    } finally {
      if (firstSignal) this.inFlightKeys.delete(key);
    }
  }

  private async signalOnce(
    info: AgentProcessInfo,
    context: LaneCompletionContext,
    completedAt: string,
    key: string,
    firstSignal: boolean,
  ): Promise<LaneCompletionResult> {
    let signal = await this.buildSignal(info, completedAt, context);
    const recordedParent = SessionId.safeParse(info.parentSessionId?.trim()) ??
      info.parentSessionId?.trim();
    const parentSessionId = recordedParent ? await this.forwardTarget(recordedParent) : undefined;
    const activeParentSessionId =
      parentSessionId &&
      SessionId.safeParse(parentSessionId) &&
      this.agentAdapter?.isSessionActive(SessionId.from(parentSessionId))
        ? parentSessionId
        : null;
    if (this.retiredAgents.has(info.agentId)) {
      // Drop a report held after retirement too; the outcome is still recorded.
      this.coalescer?.take(info.agentId);
      if (firstSignal) {
        enqueueLaneCompletionOutcome(
          this.outcomeRecorder,
          this.logger,
          info,
          key,
          signal,
          context.authMatched ?? false,
          context.rateLimited ?? false,
          activeParentSessionId,
          context.usage,
        );
        this.remember(key);
      }
      // No dedicated 'retired' reason exists in LaneCompletionRefusalReason yet.
      return this.refuse('already-signalled', signal, {
        detail: 'the lane was retired by its parent',
      });
    }
    const held = this.coalescer?.take(info.agentId);
    const withReport = held
      ? { ...signal, reportsDelivered: signal.reportsDelivered + 1 }
      : signal;
    const candidate = held
      ? attachFinalReport(
          this.completionEnvelope(withReport, info),
          held.envelopeBody,
        )
      : undefined;
    const fits = candidate !== undefined && candidate.length <= 1_048_476;
    let completionSignal = fits ? withReport : signal;
    let completionBody =
      fits && candidate ? candidate : this.completionEnvelope(signal, info);
    if (held && !fits && (await this.releaseStandalone(info.agentId, held))) {
      signal = { ...signal, reportsDelivered: signal.reportsDelivered + 1 };
      completionSignal = signal;
      completionBody = this.completionEnvelope(signal, info);
    }
    if (this.skipAcknowledged(key, info.agentId))
      return { delivered: false, reason: 'already-signalled', signal };
    const completion = buildLaneCompletionResult({
      signal: completionSignal,
      executorId: info.cli,
      phaseKind: phaseKindFromAgentInfo(info),
      parentSignal: completionBody,
      toolProfileAdapter: info.toolProfileAdapter ?? null,
    });
    if (firstSignal)
      enqueueLaneCompletionOutcome(
        this.outcomeRecorder,
        this.logger,
        info,
        key,
        signal,
        context.authMatched ?? false,
        context.rateLimited ?? false,
        activeParentSessionId,
        context.usage,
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
          if (queued && queued.state !== 'delivered' && queued.state !== 'cancelled') {
            const cancelled = await this.parentDelivery?.cancel(queued.id);
            if (cancelled && 'refused' in cancelled)
              throw new Error(`Completion cancellation refused: ${cancelled.refused}`);
          }
        });
      } catch (error: unknown) {
        this.logger.warn('[LaneCompletionNotifier] Completion read reconciliation deferred', error instanceof Error ? error : new Error('Completion reconciliation failed'));
      }
      const checkpoint = await this.checkpoint(entry);
      // Re-check retirement: the top-of-function check above raced the
      // reconciliation and checkpoint awaits just completed. `checkpoint`
      // may already have written this entry durably, so dropping the
      // in-memory signal is not enough — consume that entry too, the same
      // way `replay()`'s own re-check does.
      if (this.retiredAgents.has(info.agentId)) {
        this.coalescer?.take(info.agentId);
        await this.consumeRetiredCompletion(parentSessionId, key);
        return { delivered: false, reason: 'already-signalled', signal };
      }
      if (this.skipAcknowledged(key, info.agentId)) {
        await this.consumeAcknowledged(parentSessionId, key);
        return { delivered: false, reason: 'already-signalled', signal };
      }
      // A durable checkpoint owns the report even when envelope indexing fails.
      if (held && fits && checkpoint === 'durable') held.markEnqueued();
      const saved = await this.parentDelivery.enqueue(
        completionEnqueueInput(entry),
      );
      if (held && fits && checkpoint !== 'durable' && !('refused' in saved))
        held.markEnqueued();
      if (held && fits && checkpoint !== 'durable' && 'refused' in saved)
        this.pendingReportMarks.set(key, held);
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
              await this.parentDelivery?.consumeCompletion(parentSessionId, key);
              const queued = this.parentDelivery?.find(key);
              if (queued && queued.state !== 'delivered' && queued.state !== 'cancelled') {
                const cancelled = await this.parentDelivery?.cancel(deliveryId);
                if (cancelled && 'refused' in cancelled)
                  throw new Error(`Completion cancellation refused: ${cancelled.refused}`);
              }
            } catch (error: unknown) {
              this.logger.warn('[LaneCompletionNotifier] Could not cancel acknowledged completion', error instanceof Error ? error : new Error('Completion cancellation failed'));
              throw error;
            }
          });
        } catch (error: unknown) {
          this.logger.warn('[LaneCompletionNotifier] Completion cancellation remains pending', error instanceof Error ? error : new Error('Completion cancellation failed'));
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
    } catch (_error: unknown) {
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

  private async releaseStandalone(
    agentId: string,
    report: HeldReport,
  ): Promise<boolean> {
    try {
      await report.deliverStandalone();
      return true;
    } catch (error: unknown) {
      this.logger.error(
        '[LaneCompletionNotifier] Standalone report delivery failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      this.coalescer?.hold(agentId, report, (expired) => {
        void expired
          .deliverStandalone()
          .catch((retryError: unknown) =>
            this.logger.error(
              '[LaneCompletionNotifier] Report retry failed',
              retryError instanceof Error
                ? retryError
                : new Error(String(retryError)),
            ),
          );
      });
      return false;
    }
  }

  /**
   * Drops a retired lane's durable completion entry, not only the in-memory
   * signal. An entry left in the durable outbox would reappear on the next
   * `replayOutbox()` tick — after a restart, or once this process's
   * in-memory {@link retiredAgents} set evicts the id at its 256-entry cap.
   * A storage failure here is caught and logged, not escalated: the entry
   * stays queued and the next replay tick retries the same consume.
   */
  private async consumeRetiredCompletion(
    parentSessionId: string,
    dedupeKey: string,
  ): Promise<void> {
    try {
      await this.parentDelivery?.consumeCompletion(parentSessionId, dedupeKey);
    } catch (error: unknown) {
      this.logger.error(
        "[LaneCompletionNotifier] Could not consume a retired lane's durable completion",
        error instanceof Error
          ? error
          : new Error('Consume completion failed'),
      );
    }
  }

  /**
   * Re-enqueue a durable or pending completion without rebuilding its signal,
   * rerunning the outcome recorder or the review capture. A key already in the
   * parent index or key shard enqueues nothing.
   */
  async replay(
    entry: ParentCompletionOutboxEntry,
  ): Promise<LaneCompletionResult> {
    // A completion that was still unsaved, or lived only in durable
    // storage, when `retire()` ran skipped that snapshot entirely. Refuse it
    // here too, so retirement holds regardless of which path replays it.
    if (this.retiredAgents.has(entry.agentId)) {
      await this.consumeRetiredCompletion(entry.parentSessionId, entry.dedupeKey);
      return { delivered: false, reason: 'already-signalled' };
    }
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
      const report = this.pendingReportMarks.get(entry.dedupeKey);
      if (report) {
        report.markEnqueued();
        this.pendingReportMarks.delete(entry.dedupeKey);
      }
      return this.settleSatisfied(entry);
    }
    if (this.skipAcknowledged(entry.dedupeKey, entry.agentId)) {
      await this.consumeAcknowledged(entry.parentSessionId, entry.dedupeKey);
      return { delivered: false, reason: 'already-signalled' };
    }
    // Re-check retirement: `isCompletionSatisfied` above awaited storage, and
    // `retire()` (and the coordinator-facing stop it runs under) can land in
    // that window. Without this, a retire that loses the earlier race at the
    // top of this function would still reach enqueue below.
    if (this.retiredAgents.has(entry.agentId)) {
      await this.consumeRetiredCompletion(entry.parentSessionId, entry.dedupeKey);
      return { delivered: false, reason: 'already-signalled' };
    }
    const saved = await parentDelivery.enqueue(completionEnqueueInput(entry));
    if (!('refused' in saved)) {
      const report = this.pendingReportMarks.get(entry.dedupeKey);
      if (report) {
        report.markEnqueued();
        this.pendingReportMarks.delete(entry.dedupeKey);
      }
    }
    return this.settleEnqueue(entry, saved, true);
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
          throw new Error(`Completion cancellation refused: ${cancelled.refused}`);
      } catch (error: unknown) {
        this.logger.warn('[LaneCompletionNotifier] Could not cancel acknowledged completion', error instanceof Error ? error : new Error('Completion cancellation failed'));
        this.pendingReplays.set(entry);
      }
      this.skipAcknowledged(entry.dedupeKey, entry.agentId);
      return { delivered: false, reason: 'already-signalled' };
    }
    if ('refused' in saved) {
      if (saved.refused === 'parent-session-deleted') {
        this.pendingReplays.delete(entry.dedupeKey);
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
   * is `already-signalled`. Deliverables are checked against the child's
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
    const key = `${subject.childSessionId}:turn:${settle.turn}`;
    if (this.signalledKeys.includes(key)) {
      return { delivered: false, reason: 'already-signalled' };
    }
    this.remember(key);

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
    const envelope = buildSessionChildCompletionEnvelope(
      subject,
      settle,
      checks,
    );

    const candidates = subject.parentSessionIds
      .map((id) => SessionId.safeParse(id?.trim()))
      .filter((id): id is SessionId => !!id);
    if (candidates.length === 0) {
      return this.refuseSessionChild('no-parent-recorded', envelope, {
        detail: 'the child records no parent session id',
      });
    }

    if (!this.agentAdapter) {
      return this.refuseSessionChild('chat-runtime-unavailable', envelope, {
        detail:
          'no agent adapter is registered in this host, so no chat session ' +
          'can be driven',
      });
    }

    const adapter = this.agentAdapter;
    // The first recorded parent is the owner. An unreachable owner never
    // authorizes delivery to a later session in the list.
    const parentSessionId = SessionId.from(await this.forwardTarget(candidates[0]));
    if (!adapter.isSessionActive(parentSessionId)) {
      return this.refuseSessionChild('parent-session-not-active', envelope, {
        parentSessionIds: candidates,
      });
    }

    try {
      await adapter.sendMessageToSession(parentSessionId, envelope.text, {
        origin: {
          kind: 'peer',
          from: `ptah-session:${subject.childSessionId}`,
          name: `session · ${subject.label}`,
        },
      });
    } catch (error: unknown) {
      return this.refuseSessionChild('delivery-failed', envelope, {
        parentSessionId,
        detail: error instanceof Error ? error.message : String(error),
      });
    }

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
      ...(info.stopReason && context.repeatedCalls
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
   * A lane the HOST stopped (`stopReason`, a repeat-call loop) may already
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
    return allFresh ? 'delivered' : 'no-deliverable';
  }

  private completionEnvelope(
    signal: LaneCompletionSignal,
    info: AgentProcessInfo,
  ): string {
    const failed = signal.reportsFailed ?? 0;
    const reports = `Report delivery: ${signal.reportsDelivered} sent; ${failed} failed.`;
    const body = buildLaneCompletionEnvelope(signal).replace(
      `verdict="${signal.verdict}"`,
      `verdict="${signal.verdict}"` +
        ` report-delivery="${signal.reportsDelivered}-sent" reports-failed="${failed}"`,
    ).replace('\nDeliverables:', `\n${reports}${failed ? `\nNext: ${failed} report attempts failed; inspect the lane output and deliverable.` : ''}\nDeliverables:`);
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
      const read = await readReviewDeliverables(deliverables, roots, {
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
    this.logger.debug('[LaneCompletionNotifier] Skipped acknowledged completion', {
      agentId,
      key,
    });
    return true;
  }

  private async consumeAcknowledged(parentSessionId: string | undefined, key: string): Promise<void> {
    if (!parentSessionId) return;
    try {
      await this.parentDelivery?.consumeCompletion(parentSessionId, key);
    } catch (error: unknown) {
      this.logger.warn('[LaneCompletionNotifier] Could not settle acknowledged completion', error instanceof Error ? error : new Error('Completion settlement failed'));
    }
  }
}
