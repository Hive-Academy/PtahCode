import {
  laneEnvelopePeerLabel,
  parseJoinedLaneBatch,
  parseLaneEnvelope,
  type ExecutionChatMessage,
  type LaneEnvelope,
} from '@ptah-extension/shared';
import type {
  LaneEventItem,
  LaneEventRow,
  LaneSlot,
} from '../../molecules/lane-event/lane-event-row.types';
import { isCompactionContinuationMessage } from '../../../utils/turn-facts.utils';
import {
  laneRowOutcome,
  type LaneEventMetrics,
  type LaneRowOutcome,
  type LaneStaleReason,
} from '../../molecules/lane-event/lane-event-row.presentation';

export interface LaneMonitorSnapshot extends LaneEventMetrics {
  readonly agentId: string;
  readonly status: string;
  readonly startedAt: number;
  readonly completedAt?: number;
  /** ISO time a host restart cut the lane's output at. */
  readonly outputLostAfter?: string;
  /** Provider of a Ptah CLI lane; picks the lane's provider mark. */
  readonly providerId?: string;
}

export function sameLaneMonitorSnapshot(
  a: LaneMonitorSnapshot,
  b: LaneMonitorSnapshot,
): boolean {
  return (
    a.agentId === b.agentId &&
    a.status === b.status &&
    a.startedAt === b.startedAt &&
    a.completedAt === b.completedAt &&
    a.outputLostAfter === b.outputLostAfter &&
    a.providerId === b.providerId &&
    a.model === b.model &&
    a.usageTotals?.model === b.usageTotals?.model &&
    a.usageTotals?.totalTokens === b.usageTotals?.totalTokens &&
    a.usageTotals?.inputTokens === b.usageTotals?.inputTokens &&
    a.usageTotals?.outputTokens === b.usageTotals?.outputTokens &&
    a.usageTotals?.costUsd === b.usageTotals?.costUsd
  );
}

export function laneMetricsForRow(
  row: LaneEventRow,
  newest: ReadonlyMap<string, string>,
  monitor: LaneMonitorSnapshot | undefined,
): LaneEventMetrics | null {
  if (
    !monitor ||
    monitor.agentId !== row.agentId ||
    newest.get(row.agentId) !== row.rowKey
  )
    return null;
  const last = row.events.at(-1);
  if (!last || monitor.startedAt > last.timestamp) return null;
  const completion = row.events
    .filter((event) => event.kind === 'completed')
    .at(-1);
  if (
    completion &&
    (monitor.status === 'running' ||
      monitor.status === 'starting' ||
      (monitor.completedAt !== undefined &&
        Math.abs(monitor.completedAt - completion.timestamp) > 60_000))
  )
    return null;
  return monitor;
}

/**
 * Preserves each message's slot while merging only within a contiguous envelope run.
 * A joined notice batch gives one event per part, in the original order.
 */
export function groupLaneEvents(
  messages: readonly ExecutionChatMessage[],
  liveAgentIds: ReadonlySet<string>,
): ReadonlyMap<string, LaneSlot> {
  const slots = new Map<string, LaneSlot>();
  const earlierByAgent = new Map<string, LaneEventItem[]>();
  let previousRow:
    { row: LaneEventRow; events: LaneEventItem[]; cli: string } | undefined;

  /** Adds the event to the preceding row of the same lane, or returns the new row it starts. */
  const addEvent = (
    envelope: LaneEnvelope,
    event: LaneEventItem,
    label: string,
  ): LaneEventRow | null => {
    let started: LaneEventRow | null = null;
    if (
      previousRow?.row.agentId === envelope.agentId &&
      previousRow.cli === envelope.cli
    ) {
      previousRow.events.push(event);
    } else {
      const events = [event];
      started = {
        rowKey: event.key,
        agentId: envelope.agentId,
        agent:
          envelope.cli === 'subagent'
            ? label || envelope.agent
            : envelope.agent,
        cli:
          envelope.cli === 'ptah-budget-monitor'
            ? 'Ptah budget monitor'
            : envelope.cli,
        peerLabel: label || 'peer session',
        events,
        earlier: earlierByAgent.get(envelope.agentId)?.slice() ?? [],
        liveLane: liveAgentIds.has(envelope.agentId),
      };
      previousRow = { row: started, events, cli: envelope.cli };
    }
    const earlier = earlierByAgent.get(envelope.agentId);
    if (earlier) earlier.push(event);
    else earlierByAgent.set(envelope.agentId, [event]);
    return started;
  };

  for (const message of messages) {
    const text = message.inboundPeer ? (message.rawContent ?? '') : '';
    const envelope = parseLaneEnvelope(text);
    if (envelope) {
      const row = addEvent(
        envelope,
        laneEventItem(envelope, message, 0),
        message.inboundPeer?.label.trim() ?? '',
      );
      if (row) slots.set(message.id, { kind: 'row', row });
      else if (previousRow)
        slots.set(message.id, {
          kind: 'merged',
          rowKey: previousRow.row.rowKey,
        });
      continue;
    }
    const batch = parseJoinedLaneBatch(text);
    if (!batch) {
      previousRow = undefined;
      continue;
    }
    const rows: LaneEventRow[] = [];
    batch.envelopes.forEach((part, index) => {
      // The message label names only the first sender, so each part gives its own.
      const row = addEvent(
        part,
        laneEventItem(part, message, index),
        laneEnvelopePeerLabel(part),
      );
      if (row) rows.push(row);
    });
    slots.set(message.id, {
      kind: 'joined',
      rows,
      ...(batch.carried ? { carried: batch.carried } : {}),
    });
    // The note is visible below these rows, so a later event must not move above it.
    if (batch.carried) previousRow = undefined;
  }
  return slots;
}

/** Only the first part of a batch takes the attachments: the message has one attachment list. */
function laneEventItem(
  envelope: LaneEnvelope,
  message: ExecutionChatMessage,
  partIndex: number,
): LaneEventItem {
  return {
    key: partIndex === 0 ? message.id : `${message.id}-notice-${partIndex + 1}`,
    kind: envelope.kind,
    status: envelope.status,
    verdict: envelope.verdict,
    stopReason: envelope.stopReason,
    body: envelope.body,
    timestamp: message.timestamp,
    messageId: message.id,
    files: partIndex === 0 ? message.files : undefined,
    imageCount: partIndex === 0 ? message.imageCount : undefined,
  };
}

/** The rows a slot renders; none for a message merged into the preceding row. */
export function laneSlotRows(slot: LaneSlot): readonly LaneEventRow[] {
  if (slot.kind === 'joined') return slot.rows;
  return slot.kind === 'row' ? [slot.row] : [];
}

/** The final visible row for each agent owns its cumulative monitor totals. */
export function newestLaneRowKeys(
  slots: ReadonlyMap<string, LaneSlot>,
): ReadonlyMap<string, string> {
  const keys = new Map<string, string>();
  for (const slot of slots.values()) {
    for (const row of laneSlotRows(slot)) keys.set(row.agentId, row.rowKey);
  }
  return keys;
}

/**
 * What ties two lane rows to the same work, with no clock involved: the lane itself, or its CLI
 * session (a resume). A task line is not used: two lanes can share a first line, and a notice's
 * arrival time does not say when its lane ran.
 */
function laneWorkKeys(row: LaneEventRow, outcome: LaneRowOutcome): string[] {
  const session = outcome.completion?.cliSessionId?.trim();
  return [`agent:${row.agentId}`, ...(session ? [`session:${session}`] : [])];
}

/** A reply from the model: it has an execution tree or was interrupted, unlike a local notice. */
function isModelReply(message: ExecutionChatMessage): boolean {
  // The interrupted placeholder has no text; a Stop can also tag a local notice, which has.
  return Boolean(message.streamingState) || (message.isInterrupted === true && !message.rawContent);
}

/** A local bubble (failed send, blocked command): the prompt before it never reached the model. */
function isLocalNotice(message: ExecutionChatMessage | undefined): boolean {
  return message?.role === 'assistant' && !message.streamingState && Boolean(message.rawContent);
}

/**
 * Failure cards that are history, by row key. A card that reads as failed, timed out or
 * incomplete (no deliverable) is stale when:
 *  1. `superseded`: a LATER row finished well (completed, not failed, stopped or handed off)
 *     for the same work: the same lane, or the same CLI session (resumed). An incomplete card
 *     (no deliverable) needs the later row to have its deliverables checked and written
 *     (verdict `delivered`): a resume without declared deliverables ends `unverified` and
 *     proves nothing about the missing file. A task line is not used: two lanes can share a
 *     first line, and a notice's arrival time does not say when its lane ran; or
 *  2. `earlier-turn`: a later real user message STARTED a turn after it, so its turn is over.
 *     A user message counts only when a SETTLED assistant message (`settledIds`) follows it:
 *     a streaming reply proves nothing, because the transcript orders a queued prompt, a new
 *     notice and the streaming reply unreliably ([notice, prompt, reply], then [notice, reply,
 *     prompt] once it settles), and a trailing prompt that nothing answered has not started.
 *     A local notice (a failed send, a blocked-command warning) is no reply: a reply has an
 *     execution tree or was interrupted. The compaction continuation summary is not a prompt.
 * A failure of the newest turn that nothing finished afterwards stays current. Stops
 * and budget stops are not failures and are never marked.
 */
export function staleLaneRows(
  messages: readonly ExecutionChatMessage[],
  slots: ReadonlyMap<string, LaneSlot>,
  settledIds: ReadonlySet<string>,
): ReadonlyMap<string, LaneStaleReason> {
  let lastAssistant = -1;
  messages.forEach((message, index) => {
    if (message.role === 'assistant' && settledIds.has(message.id) && isModelReply(message)) lastAssistant = index;
  });
  const turnOf = new Map<string, number>();
  let turn = 0;
  messages.forEach((message, index) => {
    if (
      index < lastAssistant &&
      message.role === 'user' &&
      !message.inboundPeer &&
      !isLocalNotice(messages[index + 1]) &&
      !isCompactionContinuationMessage(message)
    ) {
      turn++;
    }
    turnOf.set(message.id, turn);
  });
  const stale = new Map<string, LaneStaleReason>();
  const finishedWork = new Set<string>();
  const deliveredWork = new Set<string>();
  const rows = [...slots.values()].flatMap(laneSlotRows);
  for (const row of rows.reverse()) {
    const outcome = laneRowOutcome(row);
    const keys = laneWorkKeys(row, outcome);
    if (outcome.finishedWell) {
      for (const key of keys) finishedWork.add(key);
      if (outcome.delivered) for (const key of keys) deliveredWork.add(key);
    } else if (outcome.needsAttention) {
      const incomplete = outcome.noDeliverable && !outcome.failed && !outcome.timedOut;
      const proof = incomplete ? deliveredWork : finishedWork;
      if (keys.some((key) => proof.has(key))) stale.set(row.rowKey, 'superseded');
      else if ((turnOf.get(row.events[0]?.messageId ?? '') ?? turn) < turn) {
        stale.set(row.rowKey, 'earlier-turn');
      }
    }
  }
  return stale;
}

/** Report rows only become historical once a later row for that agent completes. */
export function laneRowsBeforeCompletion(
  slots: ReadonlyMap<string, LaneSlot>,
): ReadonlySet<string> {
  const completedAgents = new Set<string>();
  const rows = new Set<string>();
  for (const row of [...slots.values()].flatMap(laneSlotRows).reverse()) {
    if (completedAgents.has(row.agentId)) rows.add(row.rowKey);
    if (row.events.some((event) => event.kind === 'completed'))
      completedAgents.add(row.agentId);
  }
  return rows;
}
