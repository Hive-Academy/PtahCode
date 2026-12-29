/**
 * Child → parent reporting (TASK_2026_402, Component 7).
 *
 * A spawned agent calls `ptah_agent_report({ message })`. This router turns
 * that call into a turn in the session that spawned it, plus a line on that
 * agent's own tile — or into an honest refusal carrying a reason.
 *
 * Three properties hold the design together:
 *
 *  - **The caller does not name itself.** The agent id arrives on the MCP URL
 *    (`/agent/{id}`, built by `ptahMcpServerUrl` at spawn time and parsed onto
 *    `MCPRequest._callerAgentId` by `http-server.handler.ts`). The tool takes
 *    no `agentId` argument, so one child cannot report as another.
 *  - **The parent is the one recorded at spawn.** `info.parentSessionId` is
 *    written when the agent is tracked. It is never derived from the MCP
 *    caller session — a spawned CLI carries no `_callerSessionId`, so
 *    caller-derived attribution would land the report in whichever session
 *    resolved first (the defect TASK_2026_295 fixed for spawn attribution).
 *  - **It never reports a delivery it did not make.** Final reports may be
 *    held in memory for the completion signal; the result says pending.
 *

 * No new port and no new lib: `IAgentAdapter` already carries both
 * `isSessionActive` and `sendMessageToSession` (it extends `IAIProvider`), and
 * `gateway-chat-bridge` is the precedent for a backend lib driving a chat
 * session through it.
 */
import { inject, injectable } from 'tsyringe';
import { createHash } from 'node:crypto';
import { TOKENS, Logger } from '@ptah-extension/vscode-core';
import {
  SDK_TOKENS,
  type SessionLifecycleManager,
} from '@ptah-extension/agent-sdk';
import { SessionId } from '@ptah-extension/shared';
import type {
  AgentProcessInfo,
  IAgentAdapter,
  ParentDeliveryState,
} from '@ptah-extension/shared';
import { AgentProcessManager } from './agent-process-manager.service';
import { ParentDeliveryDrainerService } from './parent-delivery/parent-delivery-drainer.service';
import type { ParentDeliveryEnvelope } from './parent-delivery/parent-envelope-store.service';
import { PARENT_ENVELOPE_MAX_BODY_CHARS } from './parent-delivery/parent-envelope.schema';
import type { SessionChildRecord } from '../session-children/session-child.registry';
import { SessionChildRegistry } from '../session-children/session-child.registry';
import {
  AgentReportCoalescer,
  PermanentReportRefusal,
  reportBody,
  type HeldReport,
} from './agent-report-coalescer';
import { ParentNoticeGate } from './parent-delivery/parent-notice-gate';
import { ChildNoticeLedger } from './child-notice-ledger';
import { CLI_AGENT_RUNTIME_TOKENS } from '../di/tokens';
import type { SessionHandoffAckStore } from '../session-children/session-handoff-ack.store';
import { deliveryTarget } from '../session-children/session-handoff-lineage';

/*
 * ---------------------------------------------------------------------------
 * Inbox-guard limits — MEASURED, not chosen (TASK_2026_402, Batch 5).
 *
 * Batch 4 landed these as reasoned guesses and said so, because the Claude
 * CLI's own inbox guard lives in a bun-compiled native binary and the
 * `@anthropic-ai/claude-agent-sdk` package carries no `crossSessionInbound`
 * literal at all. It is readable anyway: the bundle is embedded as plain text
 * in the executable. Read off claude-code **2.1.268**
 * (`~/.local/share/claude/versions/2.1.268`), the cross-session inbox guard's
 * defaults are exactly:
 *
 *   { bucketCapacity: 30, refillPerSecond: 0.5, dedupWindowMs: 30000,
 *     maxSelfHops: 10, maxChainLength: 28, maxTrackedSenders: 256 }
 *
 * and its size check is `if (framedLength > 1048576) throw messageTooLarge`.
 * The user-facing strings that go with them are
 * `sender exceeded the peer message rate limit`,
 * `identical to the previous message from this sender` and
 * `cross-session message exceeds the line cap`.
 *
 * Re-measure by grepping the version binary for `bucketCapacity:` — the values
 * are on one line. Do not re-derive them from the SDK package; it has none.
 * ---------------------------------------------------------------------------
 */

/**
 * Body cap, in characters. The Claude channel's own cap, confirmed as the
 * literal `1048576` in its size check (see the measurement note above), so an
 * agent that learns the limit on one vendor has learned it everywhere
 * (Req 6.5). Batch 5's `ptah_agent_report` Zod schema pins the same number at
 * the tool boundary; this is the enforcing copy, because the router is also
 * reachable from the stdio surface.
 */
export const MAX_AGENT_REPORT_LENGTH = 1_048_576;

/**
 * Burst limit: at most this many DELIVERED reports from one agent inside
 * {@link AGENT_REPORT_BURST_WINDOW_MS}. A report loop between a parent and a
 * child would otherwise drive the parent's session as fast as the child can
 * call a tool.
 *
 * 30 per 60 s is the Claude channel's own sustained rate expressed in the
 * shape this router implements. Its guard is a token bucket — capacity 30,
 * refilling at 0.5 tokens per second — so a fresh sender may burst 30 and then
 * earns one every two seconds. A 30-per-60 s sliding window has the identical
 * sustained rate and the identical burst ceiling; the two differ only in the
 * recovery curve, where the bucket drips and the window releases in a block.
 * That difference is deliberate and is the whole delta: adopting a second rate
 * limiter shape here would be a bigger change than the accuracy is worth.
 *
 * Only deliveries count. A refused call consumes no budget, so an agent cannot
 * lock itself out by retrying into a refusal.
 */
export const AGENT_REPORT_BURST_LIMIT = 30;

/** Sliding window the burst limit is measured over. */
export const AGENT_REPORT_BURST_WINDOW_MS = 60_000;

/**
 * How many recent report bodies are remembered per agent for identical-repeat
 * suppression. Bounded so a long-running agent cannot grow this without limit;
 * the window doubles as the burst window's backing store.
 *
 * This one is deliberately STRICTER than the measured channel and stays as it
 * is. Claude's guard compares against the single immediately-previous body
 * inside `dedupWindowMs` (30 s) — its refusal string says "identical to the
 * PREVIOUS message from this sender". An 8-entry ring also catches an A-B-A
 * alternation, which is the shape a stuck agent actually produces. Loosening
 * it to one entry to match would trade a real protection for a symmetry
 * nothing needs, so the divergence is recorded rather than removed.
 */
export const AGENT_REPORT_HISTORY_SIZE = 8;

/** Characters of the report echoed onto the tile when no summary was given. */
const TILE_NOTE_PREVIEW_LENGTH = 160;

/** `originName` limit in the parent envelope schema. */
const MAX_ORIGIN_NAME_LENGTH = 200;

/** Child ids up to this length appear verbatim in a queued report's dedupe key. */
const MAX_KEY_ID_LENGTH = 200;

/**
 * Why a report was not delivered. Every value is a state the caller can act
 * on; none of them is "something went wrong".
 */
export type AgentReportRefusalReason =
  /** No `_callerAgentId` on the request, or no tracked record under it. */
  | 'unattributed-caller'
  /** The agent exists but was spawned with no parent session recorded. */
  | 'no-parent-recorded'
  /** The parent session is recorded but is no longer live in memory. */
  | 'parent-session-not-active'
  /** Body exceeds {@link MAX_AGENT_REPORT_LENGTH}. */
  | 'report-too-large'
  /** Burst limit exceeded for this agent. */
  | 'rate-limited'
  /** Byte-identical to a report this agent already delivered recently. */
  | 'duplicate-report'
  /** No chat runtime is registered in this host, so nothing can be delivered. */
  | 'chat-runtime-unavailable'
  /** The chat runtime rejected the injected turn. */
  | 'delivery-failed'
  /** The parent inbox holds its maximum of undelivered or retained reports. */
  | 'parent-inbox-full'
  /** The report could not be saved; the lane may report again. */
  | 'storage-unavailable'
  /** The parent session is being deleted or was deleted. */
  | 'parent-session-deleted'
  /** A saved copy of this report is being sent right now; do not resend it. */
  | 'delivery-in-progress'
  /** A saved copy of this report was sent but its outcome is not known. */
  | 'delivery-outcome-unknown'
  | 'held-for-completion';

/**
 * One report. The reporter is either a spawned CLI agent (`agentId`, from the
 * `/agent/{id}` MCP URL) or a child chat session started with
 * `ptah_session_start` (`childSessionId`, from the `/session/{id}` MCP URL).
 * Both come from the transport — NEVER from the tool arguments.
 */
export type AgentReportInput =
  | {
      readonly agentId: string;
      readonly message: string;
      readonly summary?: string;
      readonly final?: boolean;
    }
  | {
      readonly childSessionId: string;
      readonly message: string;
      readonly summary?: string;
      readonly final?: boolean;
    };

export interface AgentReportDelivery {
  readonly delivered: boolean;
  readonly recorded?: boolean;
  readonly pending?: boolean;
  readonly deliveryId?: string;
  /** A refusal or the reason a report is pending. */
  readonly reason?: AgentReportRefusalReason;
  /** The session the report reached. Present only on a delivery. */
  readonly parentSessionId?: string;
  /** A child session report saved for its inactive verified parent. */
  readonly queued?: true;
  /**
   * The stored envelope id of a saved report: with `queued`, with a
   * `delivery-in-progress` / `delivery-outcome-unknown` refusal, or with a
   * refusal of a repeat whose retained copy was cancelled.
   */
  readonly receiptId?: string;
  /** The stored state behind `receiptId`. */
  readonly receiptState?: ParentDeliveryState;
}

/** Per-agent delivery bookkeeping. Bounded; discarded with the record. */
interface ReportHistoryEntry {
  readonly at: number;
  readonly message: string;
}

/** XML attribute values are model-facing text; a stray quote must not reshape the envelope. */
function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The label a person recognises this agent by, without naming a vendor in code. */
function agentLabel(info: AgentProcessInfo): string {
  return info.ptahCliName ?? info.displayName ?? info.cli;
}

function firstLine(message: string, limit: number): string {
  const line = message.split('\n', 1)[0] ?? '';
  const trimmed = line.trim();
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed;
}

type SessionChildReportInput = Extract<
  AgentReportInput,
  { readonly childSessionId: string }
>;

interface SessionChildReportOptions {
  /** A flush of a held report: never held again and not counted twice. */
  readonly skipHold?: boolean;
  /** The child turn the report was written in. */
  readonly turn: number;
}

/** Refusals of a held report that no later attempt can change. */
const PERMANENT_FLUSH_REASONS: ReadonlySet<AgentReportRefusalReason> = new Set([
  'unattributed-caller',
  'no-parent-recorded',
  'parent-session-deleted',
  'report-too-large',
]);

/** The inbox has a row for the report that is being sent or may have arrived. */
const INBOX_OWNS_REPORT: ReadonlySet<AgentReportRefusalReason> = new Set([
  'delivery-in-progress',
  'delivery-outcome-unknown',
]);

/** The error of a held report that was not accepted, or `null` when it was. */
function heldReportFailure(result: AgentReportDelivery): Error | null {
  const { reason } = result;
  if (result.delivered || result.queued) return null;
  if (reason && INBOX_OWNS_REPORT.has(reason)) return null;
  const message = `Held report refused: ${reason ?? 'unknown'}`;
  // A cancelled row stays cancelled for the same owner.
  return result.receiptState === 'cancelled' ||
    (reason && PERMANENT_FLUSH_REASONS.has(reason))
    ? new PermanentReportRefusal(message)
    : new Error(message);
}

/** The same text from another turn is another report. */
function isAlreadyHeld(
  held: readonly HeldReport[],
  message: string,
  turn: number,
): boolean {
  return held.some(
    (report) => report.message === message && report.turn === turn,
  );
}

function isSessionChildInput(
  input: AgentReportInput,
): input is SessionChildReportInput {
  const candidate = (input as { childSessionId?: unknown }).childSessionId;
  return typeof candidate === 'string' && candidate.trim().length > 0;
}

/** The parent ids a child session was recorded under, trimmed. */
interface SessionOwnerBinding {
  readonly tab: string | undefined;
  readonly sdk: string | undefined;
}

function sessionOwnerBinding(child: SessionChildRecord): SessionOwnerBinding {
  return {
    tab: child.parentSessionId?.trim() || undefined,
    sdk: child.parentSdkSessionId?.trim() || undefined,
  };
}

const UNATTRIBUTED_SESSION_CHILD_DETAIL =
  'this host holds no child-session record for this caller: the session was ' +
  'not started with ptah_session_start, or the in-memory record was lost at ' +
  'a host restart or pruned from the ended history';

@injectable()
export class AgentReportRouter {
  /**
   * Delivery timestamps per agent, for the burst limit. SEPARATE from
   * {@link recentBodies} on purpose: these two were one list until the burst
   * limit was corrected to the measured 30, at which point the bug became
   * visible — the counter read a list the ring had already truncated to 8, so
   * no limit above 8 could ever fire. Two structures, two bounds, and neither
   * silently caps the other.
   *
   * Bounded by the window AND by the limit: a 31st entry is never reached
   * because the 31st delivery inside the window is refused.
   */
  private readonly burstTimestamps = new Map<string, number[]>();

  /** Per canonical child session: the tail of its serialized report chain. */
  private readonly sessionAdmissions = new Map<string, Promise<void>>();

  /**
   * The last {@link AGENT_REPORT_HISTORY_SIZE} delivered bodies per agent, for
   * identical-repeat suppression. Bodies are capped at
   * {@link MAX_AGENT_REPORT_LENGTH}, so this ring — not the burst list — is
   * what bounds the memory an agent's history can cost.
   */
  private readonly recentBodies = new Map<string, ReportHistoryEntry[]>();

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.AGENT_PROCESS_MANAGER)
    private readonly agents: AgentProcessManager,
    /**
     * Optional because a host may register `cli-agent-runtime` without a chat
     * runtime. Absence is reported as `chat-runtime-unavailable`, not silently
     * swallowed — the caller must never be told a report landed when this host
     * has nowhere to land it.
     */
    @inject(TOKENS.AGENT_ADAPTER, { isOptional: true })
    private readonly agentAdapter: IAgentAdapter | null = null,
    /**
     * The parent → child session link (TASK_2026_584). Registered as a
     * singleton in every host that registers this lib; absent only in tests
     * that exercise the agent branch, where every child report is
     * `unattributed-caller`.
     */
    @inject(SessionChildRegistry, { isOptional: true })
    private readonly sessionChildren: SessionChildRegistry | null = null,
    @inject(ParentDeliveryDrainerService, { isOptional: true })
    private readonly parentDelivery: ParentDeliveryDrainerService | null = null,
    @inject(AgentReportCoalescer, { isOptional: true })
    private readonly coalescer: AgentReportCoalescer | null = null,
    @inject(CLI_AGENT_RUNTIME_TOKENS.SESSION_HANDOFF_ACK_STORE, {
      isOptional: true,
    })
    private readonly handoffAcks: SessionHandoffAckStore | null = null,
    /** Maps a resumed child's new tab id to its SDK session id. */
    @inject(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER, { isOptional: true })
    private readonly lifecycle: Pick<
      SessionLifecycleManager,
      'find'
    > | null = null,
    @inject(ParentNoticeGate, { isOptional: true })
    private readonly noticeGate: ParentNoticeGate | null = null,
    @inject(ChildNoticeLedger, { isOptional: true })
    private readonly noticeLedger: ChildNoticeLedger | null = null,
  ) {}

  /** Delivery only: a report addressed to a handed-off session goes to its successor. */
  private forwardTarget(target: string): Promise<string> {
    return deliveryTarget(this.handoffAcks, target, (error) =>
      this.logger.error('Handoff delivery lineage read failed', error),
    );
  }

  /** The session that owns the lane now, or `undefined` when none is recorded. */
  private async laneParent(
    info: AgentProcessInfo,
  ): Promise<string | undefined> {
    // `safeParse`, not `from`: an unresolved parent is a MODELLED state, not an
    // exception. `parentSessionId` holds the frontend tab id until the real SDK
    // uuid arrives and `resolveParentSessionId` backfills it, so a value that
    // is not a session id means the parent never resolved one — there is no
    // session to deliver into, and saying so is the honest answer.
    const recorded =
      SessionId.safeParse(info.parentSessionId?.trim()) ??
      info.parentSessionId?.trim();
    return recorded ? this.forwardTarget(recorded) : undefined;
  }

  /**
   * Deliver one report, or refuse it with a reason.
   *
   * Check order is deliberate: identity, then size, then attribution, then the
   * volume limits. A caller with a forged-looking id learns that first, and an
   * over-size body is rejected before any session state is consulted.
   */
  async deliver(input: AgentReportInput): Promise<AgentReportDelivery> {
    if (
      isSessionChildInput(input) ||
      !input.agentId ||
      !this.agents.findAgentInfo(input.agentId)
    )
      return this.deliverOnce(input);
    try {
      const result = await this.deliverOnce(input);
      this.agents.markReportAttempt?.(
        input.agentId,
        !result.delivered && !result.pending,
      );
      return result;
    } catch (error: unknown) {
      this.agents.markReportAttempt?.(input.agentId, true);
      throw error;
    }
  }

  private async deliverOnce(
    input: AgentReportInput,
  ): Promise<AgentReportDelivery> {
    // A non-empty string, not mere key presence: an input built as
    // `{ agentId, childSessionId: undefined }` belongs on the agent path.
    if (isSessionChildInput(input)) {
      return this.deliverFromSessionChild(input);
    }
    const { agentId, message, summary, final } = input;

    if (!agentId) {
      return this.refuse('unattributed-caller', agentId, {
        detail:
          'the MCP request carried no /agent/{id} segment, so the report ' +
          'belongs to no known spawn',
      });
    }

    const info = this.agents.findAgentInfo(agentId);
    if (!info) {
      return this.refuse('unattributed-caller', agentId, {
        detail: 'this host holds no tracked record under that agent id',
      });
    }

    if (message.length > MAX_AGENT_REPORT_LENGTH) {
      return this.refuse('report-too-large', agentId, {
        length: message.length,
        cap: MAX_AGENT_REPORT_LENGTH,
      });
    }

    const parentSessionId = await this.laneParent(info);
    if (!parentSessionId) {
      return this.refuse('no-parent-recorded', agentId, {
        detail: info.parentSessionId
          ? 'the parent session recorded at spawn never resolved to a real session id'
          : 'the agent was spawned without a parent session',
      });
    }

    if (!this.agentAdapter) {
      return this.refuse('chat-runtime-unavailable', agentId, {
        detail:
          'no agent adapter is registered in this host, so no chat session ' +
          'can be driven',
      });
    }

    if (!SessionId.safeParse(parentSessionId) && !this.parentDelivery) {
      return this.refuse('no-parent-recorded', agentId);
    }
    if (
      !this.parentDelivery &&
      !this.agentAdapter.isSessionActive(SessionId.from(parentSessionId))
    ) {
      return this.refuse('parent-session-not-active', agentId, {
        parentSessionId,
      });
    }

    const now = Date.now();
    const hash = createHash('sha256').update(message).digest('hex');
    const key = `report:${agentId}:${info.turnSeq ?? 0}:${hash}`;
    const previous = this.parentDelivery?.find(key);
    if (previous)
      return {
        delivered: previous.state === 'delivered',
        recorded: true,
        pending: previous.state === 'pending',
        deliveryId: previous.id,
        parentSessionId,
      };
    const held = this.coalescer?.pending(agentId) ?? [];
    // A held lane report is counted here: it spends budget only when it leaves.
    if (
      this.recentDeliveryCount(agentId, now) + held.length >=
      AGENT_REPORT_BURST_LIMIT
    ) {
      return this.refuse('rate-limited', agentId, {
        limit: AGENT_REPORT_BURST_LIMIT,
        windowMs: AGENT_REPORT_BURST_WINDOW_MS,
      });
    }
    if (
      this.recentBodyEntries(agentId, now).some((e) => e.message === message)
    ) {
      return this.refuse('duplicate-report', agentId, {
        detail: 'an identical report from this agent was delivered recently',
      });
    }

    const envelope = AgentReportRouter.buildEnvelope(info, message, summary);
    if (this.parentDelivery && envelope.length > 1_048_476)
      return this.refuse('report-too-large', agentId, {
        length: envelope.length,
        cap: 1_048_476,
      });
    // A report without `final` must not pass a held one: it goes behind it.
    if (
      (final === true || held.length > 0) &&
      this.coalescer &&
      this.parentDelivery
    ) {
      const turn = info.turnSeq ?? 0;
      // An identical repeat leaves the held report in place: flushing it first
      // would wake the parent standalone and again with the completion.
      if (isAlreadyHeld(held, message, turn)) {
        return this.refuse('duplicate-report', agentId, {
          detail:
            'an identical final report is already held for the completion signal',
        });
      }
      const laneInfo = () => this.agents.findAgentInfo(agentId) ?? info;
      // A host crash during the window loses this in-memory report; the lane
      // process also dies, while its deliverable file and completion replay remain.
      const report: HeldReport = {
        message,
        summary,
        envelopeBody: envelope,
        heldAt: now,
        turn,
        deliverStandalone: async () => {
          await this.enqueueStandalone(
            info,
            // A handoff can move the lane to another parent while it waits.
            (await this.laneParent(laneInfo())) ?? parentSessionId,
            key,
            envelope,
            message,
            summary,
          );
        },
        markEnqueued: () => {
          this.remember(agentId, { at: Date.now(), message });
          this.agents.markReportDelivered(agentId);
          this.agents.recordAgentNote(agentId, {
            type: 'info',
            content: `Reported to the spawning session: ${
              summary?.trim() || firstLine(message, TILE_NOTE_PREVIEW_LENGTH)
            }`,
          });
        },
      };
      return AgentReportRouter.queueReport(
        this.coalescer,
        agentId,
        report,
        final === true,
        parentSessionId,
      );
    }
    if (this.parentDelivery) {
      const saved = await this.parentDelivery.enqueue(
        {
          id: `lane-delivery:${key}`,
          dedupeKey: key,
          agentId,
          parentSessionId,
          kind: 'report',
          body: envelope,
          createdAt: now,
          originName: `${info.cli} · ${agentLabel(info)}`,
        },
        () => {
          this.agents.markReportDelivered(agentId);
          this.agents.recordAgentNote(agentId, {
            type: 'info',
            content: `Reported to the spawning session: ${summary?.trim() || firstLine(message, TILE_NOTE_PREVIEW_LENGTH)}`,
          });
        },
      );
      if ('refused' in saved)
        return this.refuse(saved.refused, agentId, { parentSessionId });
      this.remember(agentId, { at: now, message });
      await this.parentDelivery.drain(parentSessionId);
      const delivered = this.parentDelivery.find(key)?.state === 'delivered';
      const state = this.parentDelivery.find(key)?.state;
      return {
        delivered,
        recorded: true,
        pending: state === 'pending',
        deliveryId: saved.id,
        parentSessionId,
      };
    }
    const laneOriginName = `${info.cli} · ${agentLabel(info)}`;
    const laneOrigin = {
      kind: 'peer' as const,
      from: `ptah-agent:${agentId}`,
      name: laneOriginName,
    };
    try {
      if (this.noticeGate) {
        await this.noticeGate.send(this.agentAdapter, parentSessionId, {
          text: envelope,
          label: laneOriginName,
          origin: laneOrigin,
        });
      } else {
        await this.agentAdapter.sendMessageToSession(
          SessionId.from(parentSessionId),
          envelope,
          { origin: laneOrigin },
        );
      }
    } catch (_error: unknown) {
      return this.refuse('delivery-failed', agentId, {
        parentSessionId,
        detail: 'parent-send-failed',
      });
    }

    this.remember(agentId, { at: now, message });

    // Counted only on a DELIVERED report, so the completion signal's
    // `reportsDelivered` means "the spawning session heard from this lane",
    // never "the lane tried" (TASK_2026_515).
    this.agents.markReportDelivered(agentId);

    // Written ONLY here, after the delivery succeeded, so the tile can never
    // show a report the parent did not receive (Req 6.4).
    this.agents.recordAgentNote(agentId, {
      type: 'info',
      content: `Reported to the spawning session: ${
        summary?.trim() || firstLine(message, TILE_NOTE_PREVIEW_LENGTH)
      }`,
    });

    this.logger.info('[AgentReportRouter] Report delivered', {
      agentId,
      parentSessionId,
      cli: info.cli,
      length: message.length,
    });

    return { delivered: true, parentSessionId };
  }

  /**
   * The envelope the parent's model reads. It mirrors the CLI's own inbound
   * cross-session wrapper so a model meets ONE mental model for "a message
   * from another agent" regardless of which vendor produced it.
   */
  private async enqueueStandalone(
    info: AgentProcessInfo,
    parentSessionId: string,
    key: string,
    envelope: string,
    message: string,
    summary?: string,
  ): Promise<void> {
    if (!this.parentDelivery) throw new Error('Parent delivery unavailable');
    const saved = await this.parentDelivery.enqueue(
      {
        id: `lane-delivery:${key}`,
        dedupeKey: key,
        agentId: info.agentId,
        parentSessionId,
        kind: 'report',
        body: envelope,
        createdAt: Date.now(),
        originName: `${info.cli} · ${agentLabel(info)}`,
      },
      () => {
        this.agents.markReportDelivered(info.agentId);
        this.agents.recordAgentNote(info.agentId, {
          type: 'info',
          content: `Reported to the spawning session: ${
            summary?.trim() || firstLine(message, TILE_NOTE_PREVIEW_LENGTH)
          }`,
        });
      },
    );
    const failure =
      'refused' in saved &&
      heldReportFailure({ delivered: false, reason: saved.refused });
    if (failure) throw failure;
    this.remember(info.agentId, { at: Date.now(), message });
    await this.parentDelivery.drain(parentSessionId);
  }

  /** Hold a final report; send any other one behind the reports that are held. */
  private static queueReport(
    coalescer: AgentReportCoalescer,
    key: string,
    report: HeldReport,
    final: boolean,
    parentSessionId: string,
  ): AgentReportDelivery {
    if (!final) {
      coalescer.sendBehind(key, report);
      return { delivered: false, pending: true, parentSessionId };
    }
    coalescer.hold(key, report);
    return {
      delivered: false,
      pending: true,
      reason: 'held-for-completion',
      parentSessionId,
    };
  }

  private static buildEnvelope(
    info: AgentProcessInfo,
    message: string,
    summary?: string,
  ): string {
    const attrs = [
      `agent-id="${escapeAttribute(info.agentId)}"`,
      `agent="${escapeAttribute(agentLabel(info))}"`,
      `cli="${escapeAttribute(info.cli)}"`,
    ].join(' ');
    return `<agent-report ${attrs}>\n${reportBody(
      message,
      summary,
    )}\n</agent-report>`;
  }

  /**
   * Child chat session → parent session (TASK_2026_584).
   *
   * The same checks as the agent branch, in the same order, against the link
   * `SessionChildRegistry` recorded at `ptah_session_start`. The parent is the
   * recorded parent TAB id while that tab is live, else the recorded parent
   * SDK id — a parent reopened from the sidebar runs under a new tab id but
   * the same SDK session. Rate and duplicate history is keyed
   * `session:{childSessionId}` so it can never collide with an agent id.
   *
   * A live parent receives the report directly. An inactive parent whose
   * owner is unchanged gets the report QUEUED in the durable parent inbox
   * (`ParentDeliveryDrainerService`), which delivers it once when the parent
   * becomes active and rechecks the owner before that send. The result is
   * `queued` with the stored envelope id only after the store confirmed the
   * write. A host without the durable inbox, a changed owner, or a refused
   * write is a refusal, counted on the child record for `ptah_session_status`.
   */
  private async deliverFromSessionChild(
    input: SessionChildReportInput,
    options: Partial<SessionChildReportOptions> = {},
  ): Promise<AgentReportDelivery> {
    const { message } = input;
    const reportedId = input.childSessionId.trim();

    const child = this.findSessionChild(reportedId);
    if (!child) {
      return this.refuseSessionChild('unattributed-caller', reportedId, {
        detail: UNATTRIBUTED_SESSION_CHILD_DETAIL,
      });
    }
    const childSessionId = child.childSessionId;

    if (message.length > MAX_AGENT_REPORT_LENGTH) {
      return this.refuseSessionChild('report-too-large', childSessionId, {
        length: message.length,
        cap: MAX_AGENT_REPORT_LENGTH,
      });
    }

    // One report per child at a time: the rate and duplicate bounds read
    // history that only a finished report writes, so parallel calls from one
    // child would otherwise all pass them.
    // The turn is read before the wait: this report belongs to the turn that
    // is open now, also when that turn settles while the report is queued.
    const turn = options.turn ?? child.turnsSettled + 1;
    return this.serializeSessionChild(childSessionId, async () => {
      // An earlier report can move the child to a verified successor while this
      // one waits, so the current record is read when its turn comes.
      const current = this.sessionChildren?.get(childSessionId);
      if (!current) {
        return this.refuseSessionChild('unattributed-caller', childSessionId, {
          detail: 'this session was not started with ptah_session_start',
        });
      }
      return this.deliverSessionChildReport(input, current, {
        ...options,
        turn,
      });
    });
  }

  /**
   * Deliver a held report without its completion. `input` names the recorded
   * child, not the tab that sent the report. Rejects when it was not accepted.
   * Must not run inside the serialized chain of the child: it queues on that
   * chain.
   */
  private async deliverHeldSessionReport(
    input: SessionChildReportInput,
    turn: number,
  ): Promise<void> {
    const { childSessionId } = input;
    const attempt = () =>
      this.deliverFromSessionChild(input, { skipHold: true, turn });
    const child = this.sessionChildren?.get(childSessionId);
    let failure = heldReportFailure(await attempt());
    // A handoff moved the child during the attempt: any refusal is about the old
    // owner, and at shutdown there is no later attempt for the new one.
    if (
      failure &&
      child &&
      !this.ownerBindingHolds(childSessionId, sessionOwnerBinding(child))
    )
      failure = heldReportFailure(await attempt());
    if (failure) throw failure;
  }

  /**
   * The record of the calling session, by its tab id or its SDK session id.
   * A child resumed from the sidebar runs under a new tab id but the same SDK
   * session, and the MCP URL carries the new tab id, so the session lifecycle
   * maps that tab to its SDK id. An SDK id inferred from the worktree path
   * can belong to another chat in the same worktree and never attributes.
   */
  private findSessionChild(reportedId: string): SessionChildRecord | undefined {
    const registry = this.sessionChildren;
    if (!registry) return undefined;
    const trusted = (record: SessionChildRecord | undefined) =>
      record &&
      (record.childSessionId === reportedId || !record.sdkSessionIdInferred)
        ? record
        : undefined;
    const direct = registry.get(reportedId);
    if (direct || !this.lifecycle) return trusted(direct);
    try {
      const sdkId = this.lifecycle.find(reportedId)?.realSessionId ?? undefined;
      const resumed = registry.get(sdkId);
      return resumed?.sdkSessionIdInferred ? undefined : resumed;
    } catch (error: unknown) {
      // degradation-audit: reported - logged here, and the caller refuses the
      // report as `unattributed-caller`, which the child and the log both see.
      this.logger.error(
        '[AgentReportRouter] Session lifecycle read failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      return undefined;
    }
  }

  private serializeSessionChild<T>(
    childSessionId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const previous =
      this.sessionAdmissions.get(childSessionId) ?? Promise.resolve();
    const run = previous.then(work);
    // The tail only orders the next report; each caller sees its own result.
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.sessionAdmissions.set(childSessionId, tail);
    void tail.then(() => {
      if (this.sessionAdmissions.get(childSessionId) === tail)
        this.sessionAdmissions.delete(childSessionId);
    });
    return run;
  }

  private async deliverSessionChildReport(
    input: SessionChildReportInput,
    child: SessionChildRecord,
    options: SessionChildReportOptions,
  ): Promise<AgentReportDelivery> {
    const { message, summary } = input;
    const childSessionId = child.childSessionId;
    const binding = sessionOwnerBinding(child);

    const candidates = [binding.tab, binding.sdk]
      .map((id) => SessionId.safeParse(id))
      .filter((id): id is SessionId => !!id);
    if (candidates.length === 0) {
      return this.refuseSessionChild('no-parent-recorded', childSessionId, {
        detail: 'the parent recorded at ptah_session_start is not a session id',
      });
    }

    if (!this.agentAdapter) {
      return this.refuseSessionChild(
        'chat-runtime-unavailable',
        childSessionId,
        {
          detail:
            'no agent adapter is registered in this host, so no chat session ' +
            'can be driven',
        },
      );
    }

    const adapter = this.agentAdapter;
    // The first recorded parseable parent is the owner. A later live ID
    // does not authorize rerouting a report from an unreachable owner.
    const owner = candidates[0];
    const forwardedOwner = SessionId.from(await this.forwardTarget(owner));
    let parentSessionId = forwardedOwner;
    if (!adapter.isSessionActive(parentSessionId) && this.handoffAcks) {
      try {
        const handoff = await this.handoffAcks.findBySuccessor(parentSessionId);
        if (
          handoff?.successorTabId === parentSessionId &&
          handoff.state !== 'starting' &&
          handoff.successorSdkId &&
          adapter.isSessionActive(SessionId.from(handoff.successorSdkId))
        )
          parentSessionId = SessionId.from(handoff.successorSdkId);
      } catch (error: unknown) {
        this.logger.error(
          'Failed to verify handoff report parent',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }
    const refusedSummary =
      summary?.trim() || firstLine(message, TILE_NOTE_PREVIEW_LENGTH);
    // Both lineage and binding reads are async; refuse a stale owner snapshot.
    if (!this.ownerBindingHolds(childSessionId, binding)) {
      this.sessionChildren?.markReportRefused(childSessionId, refusedSummary);
      return this.refuseSessionChild(
        'parent-session-not-active',
        childSessionId,
        { parentSessionIds: candidates, detail: 'the recorded owner changed' },
      );
    }

    // A saved receipt for this exact report outranks the report bounds and a
    // live parent: a repeat gets its receipt, and a row
    // that is sending or whose outcome is unknown may already have reached
    // the parent, so a direct send here could deliver it twice.
    // The lookup reads the in-memory index, so the restore must be done first.
    if (this.parentDelivery) {
      try {
        await this.parentDelivery.restored();
      } catch (error: unknown) {
        this.sessionChildren?.markReportRefused(childSessionId, refusedSummary);
        return this.refuseSessionChild('delivery-failed', childSessionId, {
          parentSessionId,
          detail: `saved reports could not be read: ${
            error instanceof Error ? error.message : String(error)
          }`,
        });
      }
      if (!this.ownerBindingHolds(childSessionId, binding)) {
        this.sessionChildren?.markReportRefused(childSessionId, refusedSummary);
        return this.refuseSessionChild(
          'parent-session-not-active',
          childSessionId,
          {
            parentSessionIds: candidates,
            detail: 'the recorded owner changed',
          },
        );
      }
    }
    const stored = this.storedSessionReceipt(
      childSessionId,
      binding,
      message,
      refusedSummary,
    );
    if (stored) return stored;

    // Before the delivery branch, so the bounds also apply to queued reports.
    const rateKey = `session:${childSessionId}`;
    const now = Date.now();
    if (!options.skipHold) {
      if (this.recentDeliveryCount(rateKey, now) >= AGENT_REPORT_BURST_LIMIT) {
        return this.refuseSessionChild('rate-limited', childSessionId, {
          limit: AGENT_REPORT_BURST_LIMIT,
          windowMs: AGENT_REPORT_BURST_WINDOW_MS,
        });
      }
      if (
        this.recentBodyEntries(rateKey, now).some((e) => e.message === message)
      ) {
        return this.refuseSessionChild('duplicate-report', childSessionId, {
          detail:
            'an identical report from this session was delivered recently',
        });
      }
    }

    const attrs = [
      `agent-id="${escapeAttribute(childSessionId)}"`,
      `agent="${escapeAttribute(child.label)}"`,
      `cli="ptah-session"`,
    ].join(' ');
    const envelope = `<agent-report ${attrs}>\n${reportBody(
      message,
      summary,
    )}\n</agent-report>`;
    // The stored and the sent body share one cap; a message near the tool
    // limit plus the wrapper and summary would be saved but never readable.
    if (envelope.length > PARENT_ENVELOPE_MAX_BODY_CHARS) {
      return this.refuseSessionChild('report-too-large', childSessionId, {
        length: envelope.length,
        cap: PARENT_ENVELOPE_MAX_BODY_CHARS,
        detail:
          'the message plus the report wrapper and summary exceed the ' +
          'parent delivery limit; shorten the message',
      });
    }
    const originName = `session · ${child.label}`;

    const held = this.coalescer?.pending(rateKey) ?? [];
    // A report without `final` must not pass a held one: it goes behind it.
    if (
      (input.final === true || held.length > 0) &&
      this.coalescer &&
      this.parentDelivery &&
      !options.skipHold
    ) {
      if (isAlreadyHeld(held, message, options.turn)) {
        return this.refuseSessionChild('duplicate-report', childSessionId, {
          detail:
            'an identical final report is already held for the completion signal',
        });
      }
      this.remember(rateKey, { at: now, message });
      const report: HeldReport = {
        message,
        summary,
        envelopeBody: envelope,
        heldAt: now,
        turn: options.turn,
        // Under the child verified above: the lifecycle can lose or reuse the
        // tab id of the caller while the report is held.
        deliverStandalone: () =>
          this.deliverHeldSessionReport(
            { ...input, childSessionId },
            options.turn,
          ),
        markEnqueued: () => {
          this.sessionChildren?.markReportDelivered(childSessionId);
        },
      };
      return AgentReportRouter.queueReport(
        this.coalescer,
        rateKey,
        report,
        input.final === true,
        parentSessionId,
      );
    }

    const activeParent = adapter.isSessionActive(parentSessionId);
    if (!activeParent || (options.skipHold && this.parentDelivery)) {
      // An offline owner is addressed by the id it comes back under: a
      // verified successor when lineage moved it, else the SDK session a
      // reopened parent keeps on any new tab, else the recorded tab.
      let targetParent = parentSessionId;
      if (!activeParent) {
        const sdk = SessionId.safeParse(binding.sdk);
        targetParent =
          forwardedOwner !== owner
            ? forwardedOwner
            : sdk && sdk !== owner
              ? SessionId.from(await this.forwardTarget(sdk))
              : forwardedOwner;
      }
      if (!this.ownerBindingHolds(childSessionId, binding)) {
        this.sessionChildren?.markReportRefused(childSessionId, refusedSummary);
        return this.refuseSessionChild(
          'parent-session-not-active',
          childSessionId,
          {
            parentSessionIds: candidates,
            detail: 'the recorded owner changed',
          },
        );
      }
      return this.queueSessionChildReport({
        childSessionId,
        parentSessionId: targetParent,
        binding,
        rateKey,
        envelope,
        originName,
        message,
        turn: options.turn,
        refusedSummary,
        candidates,
        skipRemember: options.skipHold,
        drainAfterQueue: options.skipHold,
      });
    }

    const childOrigin = {
      kind: 'peer' as const,
      from: `ptah-session:${childSessionId}`,
      name: originName,
    };
    try {
      if (this.noticeGate) {
        await this.noticeGate.send(adapter, parentSessionId, {
          text: envelope,
          label: originName,
          origin: childOrigin,
        });
      } else {
        await adapter.sendMessageToSession(parentSessionId, envelope, {
          origin: childOrigin,
        });
      }
    } catch (error: unknown) {
      return this.refuseSessionChild('delivery-failed', childSessionId, {
        parentSessionId,
        detail: error instanceof Error ? error.message : String(error),
      });
    }

    if (!options.skipHold) {
      this.remember(rateKey, { at: now, message });
    }
    this.sessionChildren?.markReportDelivered(childSessionId);
    this.noticeLedger?.recordReportSent(childSessionId, message, options.turn);

    this.logger.info('[AgentReportRouter] Session child report delivered', {
      childSessionId,
      parentSessionId,
      length: message.length,
    });

    return { delivered: true, parentSessionId };
  }

  /** The child is still recorded under the owner binding this report validated. */
  private ownerBindingHolds(
    childSessionId: string,
    binding: SessionOwnerBinding,
  ): boolean {
    const current = this.sessionChildren?.get(childSessionId);
    if (!current || current.childSessionId !== childSessionId) return false;
    const now = sessionOwnerBinding(current);
    return now.tab === binding.tab && now.sdk === binding.sdk;
  }

  /**
   * Save a child report for its inactive verified parent. The dedupe key is
   * derived from the child id, its owner binding and the report text, so a
   * repeat to the same owner returns the receipt the store already holds and
   * the same text after a reparent creates work for the new owner.
   */
  private async queueSessionChildReport(report: {
    readonly childSessionId: string;
    readonly parentSessionId: string;
    readonly binding: SessionOwnerBinding;
    readonly rateKey: string;
    readonly envelope: string;
    readonly originName: string;
    readonly message: string;
    readonly turn: number;
    readonly refusedSummary: string;
    readonly candidates: readonly string[];
    readonly skipRemember?: boolean;
    readonly drainAfterQueue?: boolean;
  }): Promise<AgentReportDelivery> {
    const { childSessionId, parentSessionId, refusedSummary } = report;
    if (!this.parentDelivery) {
      this.sessionChildren?.markReportRefused(childSessionId, refusedSummary);
      return this.refuseSessionChild(
        'parent-session-not-active',
        childSessionId,
        {
          parentSessionIds: report.candidates,
          detail: 'no durable parent inbox is registered in this host',
        },
      );
    }
    const dedupeKey = AgentReportRouter.sessionReportKey(
      childSessionId,
      report.binding,
      report.message,
    );
    const ownsRow = (row: ParentDeliveryEnvelope): boolean =>
      AgentReportRouter.ownsSessionRow(row, childSessionId);

    // A repeat returns its stored outcome without spending report budget.
    const previous = this.storedSessionReceipt(
      childSessionId,
      report.binding,
      report.message,
      refusedSummary,
    );
    if (previous) {
      if (report.drainAfterQueue && previous.queued) {
        await this.parentDelivery.drain(parentSessionId);
      }
      return previous;
    }

    const saved = await this.parentDelivery.enqueueAdmitted(
      {
        id: `lane-delivery:${dedupeKey}`,
        dedupeKey,
        agentId: childSessionId,
        parentSessionId,
        kind: 'report',
        body: report.envelope,
        createdAt: Date.now(),
        originName: report.originName.slice(0, MAX_ORIGIN_NAME_LENGTH),
        originKind: 'session',
        sessionOwner: report.binding,
      },
      // Runs inside the store's serialized write: an owner change after the
      // checks above must not leave a receipt for the old owner.
      (existing) =>
        this.ownerBindingHolds(childSessionId, report.binding) &&
        (!existing || ownsRow(existing)),
      () => {
        this.sessionChildren?.markReportDelivered(childSessionId);
        this.noticeLedger?.recordReportSent(
          childSessionId,
          report.message,
          report.turn,
        );
      },
    );
    if ('refused' in saved) {
      this.sessionChildren?.markReportRefused(childSessionId, refusedSummary);
      if (saved.refused === 'admission-refused')
        return this.refuseSessionChild(
          'parent-session-not-active',
          childSessionId,
          {
            parentSessionIds: report.candidates,
            detail: 'the recorded owner changed while the report was saved',
          },
        );
      return this.refuseSessionChild(saved.refused, childSessionId, {
        parentSessionId,
      });
    }
    // The per-child chain means no other caller can write this key between
    // the pre-check and the store's write, so only a fresh row is pending
    // here; anything else is a stored outcome, mapped without new budget.
    if (saved.state !== 'pending')
      return this.sessionReceipt(saved, childSessionId, refusedSummary);
    if (!report.skipRemember) {
      this.remember(report.rateKey, {
        at: Date.now(),
        message: report.message,
      });
    }
    this.logger.info('[AgentReportRouter] Session child report queued', {
      childSessionId,
      parentSessionId: saved.parentSessionId,
      receiptId: saved.id,
      state: saved.state,
    });
    if (report.drainAfterQueue) {
      await this.parentDelivery.drain(saved.parentSessionId);
      const updated = this.parentDelivery.find(dedupeKey);
      if (updated && updated.state !== 'pending') {
        return this.sessionReceipt(updated, childSessionId, refusedSummary);
      }
    }
    return {
      delivered: false,
      queued: true,
      receiptId: saved.id,
      receiptState: saved.state,
    };
  }

  /**
   * The mapped outcome of the saved row for this child, owner binding and
   * text, or `null` when none is saved. A repeat spends no report budget.
   */
  private storedSessionReceipt(
    childSessionId: string,
    binding: SessionOwnerBinding,
    message: string,
    refusedSummary: string,
  ): AgentReportDelivery | null {
    if (!this.parentDelivery) return null;
    for (const key of AgentReportRouter.sessionReportKeys(
      childSessionId,
      binding,
      message,
    )) {
      const previous = this.parentDelivery.find(key);
      if (
        previous &&
        AgentReportRouter.ownsSessionRow(previous, childSessionId)
      )
        return this.sessionReceipt(previous, childSessionId, refusedSummary);
    }
    return null;
  }

  private static ownsSessionRow(
    row: ParentDeliveryEnvelope,
    childSessionId: string,
  ): boolean {
    return row.agentId === childSessionId && row.originKind === 'session';
  }

  /** The caller-facing outcome of a stored report, mapped state by state. */
  private sessionReceipt(
    saved: ParentDeliveryEnvelope,
    childSessionId: string,
    refusedSummary: string,
  ): AgentReportDelivery {
    switch (saved.state) {
      case 'pending':
      case 'blocked-retryable':
        return {
          delivered: false,
          queued: true,
          receiptId: saved.id,
          receiptState: saved.state,
        };
      case 'delivered':
        return { delivered: true, parentSessionId: saved.parentSessionId };
      case 'sending':
      case 'outcome-unknown':
        this.logger.warn('[AgentReportRouter] Session child report refused', {
          reason: saved.state,
          childSessionId,
          receiptId: saved.id,
        });
        return {
          delivered: false,
          reason:
            saved.state === 'sending'
              ? 'delivery-in-progress'
              : 'delivery-outcome-unknown',
          receiptId: saved.id,
          receiptState: saved.state,
        };
      case 'cancelled':
      case 'not-saved':
        // The store returns the retained record for a repeat of a cancelled
        // report; that copy will never be sent, so the repeat is not "queued".
        this.sessionChildren?.markReportRefused(childSessionId, refusedSummary);
        return {
          ...this.refuseSessionChild('delivery-failed', childSessionId, {
            parentSessionId: saved.parentSessionId,
            receiptId: saved.id,
            detail: 'an earlier copy of this report was cancelled',
          }),
          receiptId: saved.id,
          receiptState: saved.state,
        };
    }
  }

  /**
   * Deterministic and within the store's `^\S{1,470}$` dedupe key pattern.
   * Scoped to the recorded owner tab; the summary is not part of the identity.
   * The SDK alias of the same owner is not part of it either: an owner that
   * gains its alias after a report was queued is still the same owner, so a
   * repeat gets the saved receipt instead of a second queued copy.
   * A JSON tuple keeps field boundaries unambiguous for any text.
   */
  private static sessionReportKey(
    childSessionId: string,
    binding: SessionOwnerBinding,
    message: string,
  ): string {
    const digest = createHash('sha256')
      .update(JSON.stringify(['v3', binding.tab, message]))
      .digest('hex');
    return `session-report:v3:${AgentReportRouter.keyIdPart(childSessionId)}:${digest}`;
  }

  /**
   * The key of a row saved before the alias left the identity (`v2` carried
   * the SDK alias), so a repeat of that report still finds its receipt.
   */
  private static legacySessionReportKey(
    childSessionId: string,
    binding: SessionOwnerBinding,
    message: string,
  ): string {
    const digest = createHash('sha256')
      .update(JSON.stringify(['v2', binding.tab, binding.sdk ?? '', message]))
      .digest('hex');
    return `session-report:v2:${AgentReportRouter.keyIdPart(childSessionId)}:${digest}`;
  }

  /** Current key first, then the legacy key. */
  private static sessionReportKeys(
    childSessionId: string,
    binding: SessionOwnerBinding,
    message: string,
  ): readonly string[] {
    return [
      AgentReportRouter.sessionReportKey(childSessionId, binding, message),
      AgentReportRouter.legacySessionReportKey(
        childSessionId,
        binding,
        message,
      ),
    ];
  }

  private static keyIdPart(childSessionId: string): string {
    return /^\S+$/.test(childSessionId) &&
      childSessionId.length <= MAX_KEY_ID_LENGTH
      ? childSessionId
      : createHash('sha256').update(childSessionId).digest('hex');
  }

  private refuseSessionChild(
    reason: AgentReportRefusalReason,
    childSessionId: string,
    context: Record<string, unknown> = {},
  ): AgentReportDelivery {
    this.logger.warn('[AgentReportRouter] Session child report refused', {
      reason,
      childSessionId,
      ...context,
    });
    return { delivered: false, reason };
  }

  /**
   * A refusal is logged at `warn` with its reason: on the parent side a
   * refused report is otherwise completely invisible — no chat turn, no tile
   * segment, nothing but a `delivered: false` the child alone can see.
   */
  private refuse(
    reason: AgentReportRefusalReason,
    agentId: string,
    context: Record<string, unknown> = {},
  ): AgentReportDelivery {
    this.logger.warn('[AgentReportRouter] Report refused', {
      reason,
      agentId,
      ...context,
    });
    return { delivered: false, reason };
  }

  /** How many deliveries from this agent are still inside the burst window. */
  private recentDeliveryCount(agentId: string, now: number): number {
    const stamps = this.burstTimestamps.get(agentId);
    if (!stamps) return 0;
    const cutoff = now - AGENT_REPORT_BURST_WINDOW_MS;
    const live = stamps.filter((at) => at > cutoff);
    if (live.length === 0) {
      this.burstTimestamps.delete(agentId);
    } else if (live.length !== stamps.length) {
      this.burstTimestamps.set(agentId, live);
    }
    return live.length;
  }

  /** Recently delivered bodies from this agent, still inside the window. */
  private recentBodyEntries(
    agentId: string,
    now: number,
  ): readonly ReportHistoryEntry[] {
    const entries = this.recentBodies.get(agentId);
    if (!entries) return [];
    const cutoff = now - AGENT_REPORT_BURST_WINDOW_MS;
    const live = entries.filter((entry) => entry.at > cutoff);
    if (live.length === 0) {
      this.recentBodies.delete(agentId);
    } else if (live.length !== entries.length) {
      this.recentBodies.set(agentId, live);
    }
    return live;
  }

  private remember(agentId: string, entry: ReportHistoryEntry): void {
    const stamps = this.burstTimestamps.get(agentId) ?? [];
    stamps.push(entry.at);
    this.burstTimestamps.set(agentId, stamps);

    const entries = [...(this.recentBodies.get(agentId) ?? []), entry];
    // Bounded ring: the oldest bodies fall off, so one agent's history costs
    // at most AGENT_REPORT_HISTORY_SIZE bodies no matter how long it runs.
    this.recentBodies.set(
      agentId,
      entries.slice(Math.max(entries.length - AGENT_REPORT_HISTORY_SIZE, 0)),
    );
  }
}
