import {
  laneEnvelopePeerLabel,
  parseJoinedLaneBatch,
  parseLaneEnvelope,
  type ExecutionChatMessage,
  type LaneDeliverableCheckFact,
  type LaneEnvelope,
} from '@ptah-extension/shared';
import type {
  LaneEventItem,
  LaneEventRow,
  LaneSlot,
} from '../../molecules/lane-event/lane-event-row.types';
import {
  laneCompletionOutcome,
  laneRowOutcome,
  type LaneEventMetrics,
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
        laneEventItem(
          envelope,
          message,
          0,
          senderFitsEnvelope(message.inboundPeer?.label, envelope),
        ),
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
        laneEventItem(
          part,
          message,
          index,
          // The batch message is labelled with its first sender, so that label must name part 1.
          senderFitsEnvelope(message.inboundPeer?.label, batch.envelopes[0]) &&
            senderFitsEnvelope(batch.labels[index], part),
        ),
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

/** The sender label is the one the envelope names (a peer that only carries the text is not the lane). */
function senderFitsEnvelope(label: string | undefined, envelope: LaneEnvelope): boolean {
  return label !== undefined && label.trim() === laneEnvelopePeerLabel(envelope).trim();
}

/** Only the first part of a batch takes the attachments: the message has one attachment list. */
function laneEventItem(
  envelope: LaneEnvelope,
  message: ExecutionChatMessage,
  partIndex: number,
  senderFits: boolean,
): LaneEventItem {
  return {
    key: partIndex === 0 ? message.id : `${message.id}-notice-${partIndex + 1}`,
    kind: envelope.kind,
    status: envelope.status,
    verdict: envelope.verdict,
    stopReason: envelope.stopReason,
    senderFits,
    ...(envelope.cliSessionId ? { cliSessionId: envelope.cliSessionId } : {}),
    ...(envelope.completedAt !== undefined ? { completedAt: envelope.completedAt } : {}),
    ...(envelope.deliverableChecks ? { deliverableChecks: envelope.deliverableChecks } : {}),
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

/** What ties two completions to the same work: the lane, or its CLI session (a resume). Host facts only. */
function workKeys(agentId: string, event: LaneEventItem): string[] {
  return [`agent:${agentId}`, ...(event.cliSessionId ? [`session:${event.cliSessionId}`] : [])];
}

/** The file a check is about: where the host looked for it, not how the spawn spelled it. */
function fileIdentity(fact: LaneDeliverableCheckFact): string {
  return JSON.stringify(fact.candidates);
}

/** The deliverables a completion found written, by file identity. */
function writtenPaths(event: LaneEventItem): ReadonlySet<string> {
  return new Set(
    (event.deliverableChecks ?? []).filter((fact) => fact.state === 'written').map(fileIdentity),
  );
}

/**
 * Failure cards that are history, by row key. A card that reads as failed, timed out or
 * incomplete (no deliverable) is `superseded` when another completion of the SAME lane or the
 * SAME CLI session finished well AFTER it, and, for an incomplete card, that later run shows
 * every declared path the card lacked (missing, empty or stale) as written.
 *
 * Only the host's facts in the envelope tag decide this (agent id, CLI session id, completion
 * time, the per-path check), and only from a message whose sender label is the one the
 * envelope names (a peer that merely carries a lane's envelope in its text is no proof),
 * never the body text or the arrival order: a late or replayed
 * notice compares by its completion time. A notice without those facts (older history) is
 * never superseded and supersedes nothing. Every doubt keeps the card red: an unequal path
 * spelling, a missing check, equal times. Stops and budget stops are never marked.
 */
export function staleLaneRows(
  slots: ReadonlyMap<string, LaneSlot>,
): ReadonlyMap<string, LaneStaleReason> {
  const rows = [...slots.values()].flatMap(laneSlotRows);
  const finishes: { keys: string[]; at: number; written: ReadonlySet<string> }[] = [];
  for (const row of rows) {
    for (const event of row.events) {
      if (event.kind !== 'completed' || event.completedAt === undefined || !event.senderFits) continue;
      // The tag itself must say the run completed with a known good verdict.
      if (event.status !== 'completed' || (event.verdict !== 'delivered' && event.verdict !== 'unverified')) continue;
      if (!laneCompletionOutcome(event).finishedWell) continue;
      finishes.push({ keys: workKeys(row.agentId, event), at: event.completedAt, written: writtenPaths(event) });
    }
  }
  const stale = new Map<string, LaneStaleReason>();
  for (const row of rows) {
    const outcome = laneRowOutcome(row);
    const card = outcome.completed;
    if (!outcome.needsAttention || !card || card.completedAt === undefined || !card.senderFits) continue;
    const incomplete = outcome.noDeliverable && !outcome.failed && !outcome.timedOut;
    const lacking = (card.deliverableChecks ?? []).filter((fact) => fact.state !== 'written').map(fileIdentity);
    // An incomplete card with no lacking path cannot be proven replaced. A card of any kind that
    // lacks a file is replaced only by a run that wrote that same file.
    if (incomplete && lacking.length === 0) continue;
    const keys = workKeys(row.agentId, card);
    const replaced = finishes.some(
      (finish) =>
        finish.at > (card.completedAt as number) &&
        finish.keys.some((key) => keys.includes(key)) &&
        lacking.every((path) => finish.written.has(path)),
    );
    if (replaced) stale.set(row.rowKey, 'superseded');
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
