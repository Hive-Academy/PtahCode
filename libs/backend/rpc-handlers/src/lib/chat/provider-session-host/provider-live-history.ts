import {
  createFlatStreamProjector,
  type ProviderSession,
  type ProviderSessionEvent,
  type ProviderTurnInput,
} from '@ptah-extension/provider-session-contracts';
import type { FlatStreamEventUnion } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';

// The original ACP replay is already bounded. Give subsequent turns a
// separate, fixed budget (including serialized tool payloads and row ids).
const MAX_EVENTS = 5_000;
const MAX_CHARS = 2_000_000;
const MAX_INPUT = 4_096;
const TRUNCATION_NOTICE = '… [Provider history truncated]';

interface Turn {
  readonly rows: FlatStreamEventUnion[];
  chars: number;
  readonly timestamp: number;
  readonly promptLength: number;
  readonly steerGroups: Set<string>;
  /** Roots whose start was trimmed; a late row of one has nothing to attach to. */
  readonly trimmedRoots: Set<string>;
}

/** One journal per pool entry. No process or credential survives its entry. */
export class ProviderLiveHistory {
  private readonly turns: Turn[] = [];
  private gapTimestamp?: number;
  private warned = false;
  private inputShortened = false;
  private count = 0;
  private chars = 0;
  private readonly lifetime = new AbortController();

  constructor(
    private readonly sessionId: string,
    private readonly session: ProviderSession,
    private readonly logger: Pick<Logger, 'warn'>,
    readonly missingPrefix = false,
  ) {
    if (missingPrefix) this.gapTimestamp = Date.now();
    // Keep the runtime object's identity (holds, lease and permission checks).
    // ACP broadcasts output only. The prompt receipt supplies the turn id and
    // is the first point at which the user's input belongs in the transcript.
    const prompt = session.prompt;
    session.prompt = async (input) => {
      const subscription = new AbortController();
      const signal = AbortSignal.any([
        this.lifetime.signal,
        subscription.signal,
      ]);
      const events = session.events(signal)[Symbol.asyncIterator]();
      try {
        const receipt = await prompt.call(session, input);
        void this.record(
          promptRows(this.sessionId, receipt.turnId, input),
          receipt.turnId,
          events,
          signal,
        )
          .catch((error: unknown) => {
            this.logger.warn('Provider history recording failed', {
              error: error instanceof Error ? error.name : 'unknown',
            });
          })
          .finally(() => subscription.abort());
        return receipt;
      } catch (error) {
        subscription.abort();
        throw error;
      }
    };
  }

  dispose(): void {
    this.lifetime.abort();
    this.turns.length = 0;
  }

  get incomplete(): boolean {
    return this.gapTimestamp !== undefined || this.inputShortened;
  }

  private markTruncated(timestamp: number): void {
    this.gapTimestamp ??= timestamp;
    if (this.warned) return;
    this.warned = true;
    this.logger.warn('Provider live history truncated.');
  }

  snapshot(): FlatStreamEventUnion[] {
    const projector = createFlatStreamProjector({ sessionId: this.sessionId });
    const rows = this.missingPrefix
      ? []
      : this.session.replay.flatMap((event) =>
          projector.project({ ...event, sessionId: this.sessionId }),
        );
    if (this.gapTimestamp !== undefined) {
      rows.push(...gapRows(this.sessionId, this.gapTimestamp));
    }
    for (const turn of this.turns) rows.push(...turn.rows);
    return rows;
  }

  private async record(
    prompt: FlatStreamEventUnion[],
    turnId: string,
    events: AsyncIterator<ProviderSessionEvent>,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) return;
    const turn: Turn = {
      rows: [],
      chars: 0,
      timestamp: prompt[0].timestamp,
      promptLength: prompt.length,
      steerGroups: new Set(),
      trimmedRoots: new Set(),
    };
    this.turns.push(turn);
    for (const row of prompt) this.append(turn, row);
    // Release any oversized prompt rows before awaiting the rest of the turn.
    prompt.length = 0;
    const projector = createFlatStreamProjector({ sessionId: this.sessionId });
    while (!signal.aborted) {
      const next = await events.next();
      if (next.done || signal.aborted) return;
      const event = next.value;
      if (event.turnId !== undefined && event.turnId !== turnId) continue;
      // Project as the adapter does. Stream deltas append, whereas history
      // deltas replace a block. The ids must also match delayed live chunks.
      const bounded = boundedToolEvent(event);
      // No row is lost, so there is no visible gap. An idle read still
      // reloads the native history to restore the full input.
      if (bounded !== event) this.inputShortened = true;
      for (const row of projector.project({
        ...bounded,
        sessionId: this.sessionId,
      })) {
        if (
          event.type === 'steerInjected' &&
          row.eventType === 'message_start'
        ) {
          const { promptBoundary: _boundary, ...start } = row;
          const base = {
            sessionId: this.sessionId,
            messageId: row.messageId,
            timestamp: row.timestamp,
            source: 'history' as const,
          };
          const group: FlatStreamEventUnion[] = [
            { ...start, source: 'history' },
            {
              ...base,
              id: row.id + ':text',
              eventType: 'text_delta',
              blockIndex: 0,
              delta: event.text,
            },
            {
              ...base,
              id: row.id + ':complete',
              eventType: 'message_complete',
            },
          ];
          this.appendGroup(turn, group);
        } else this.append(turn, row);
      }
      if (event.type === 'terminal') return;
    }
  }

  private appendGroup(turn: Turn, rows: FlatStreamEventUnion[]): void {
    const size = rows.reduce((sum, row) => sum + JSON.stringify(row).length, 0);
    if (size > MAX_CHARS) {
      this.markTruncated(turn.timestamp);
      return;
    }
    while (
      this.count + rows.length > MAX_EVENTS ||
      this.chars + size > MAX_CHARS
    ) {
      const oldest = this.turns[0];
      this.markTruncated(oldest.timestamp);
      if (oldest !== turn) {
        this.turns.shift();
        this.chars -= oldest.chars;
        this.count -= oldest.rows.length;
      } else if (!this.trimTurn(turn)) return;
    }
    turn.steerGroups.add(rows[0].messageId);
    turn.rows.push(...rows);
    turn.chars += size;
    this.chars += size;
    this.count += rows.length;
  }

  private append(turn: Turn, row: FlatStreamEventUnion): void {
    let chars = JSON.stringify(row).length;
    // Even a single oversized chunk must not prevent later chunks arriving.
    if (chars > MAX_CHARS) {
      this.markTruncated(turn.timestamp);
      if (row.eventType !== 'text_delta' && row.eventType !== 'thinking_delta')
        return;
      row = { ...row, delta: row.delta.slice(-MAX_INPUT) };
      chars = JSON.stringify(row).length;
      if (chars > MAX_CHARS) return;
    }
    while (this.count >= MAX_EVENTS || this.chars + chars > MAX_CHARS) {
      const oldest = this.turns[0];
      this.markTruncated(oldest.timestamp);
      if (oldest !== turn) {
        this.turns.shift();
        this.chars -= oldest.chars;
        this.count -= oldest.rows.length;
        continue;
      }
      if (this.trimTurn(turn)) continue;
      // Only the anchors remain. A single near-limit chunk may not fit
      // alongside them, even with the rest of the journal empty.
      if (
        (row.eventType !== 'text_delta' &&
          row.eventType !== 'thinking_delta') ||
        row.delta.length <= MAX_INPUT
      )
        return;
      row = { ...row, delta: row.delta.slice(-MAX_INPUT) };
      chars = JSON.stringify(row).length;
    }
    if (turn.trimmedRoots.has(row.messageId)) return;
    turn.rows.push(row);
    turn.chars += chars;
    this.count++;
    this.chars += chars;
  }

  private trimTurn(turn: Turn): boolean {
    // The renderer starts its id fence at the user echo and tracks the
    // open reply from the assistant start. Keep both anchors and leave
    // individual live delta ids intact.
    const index = oldestTrimmableRow(turn);
    const candidate = turn.rows[index];
    if (candidate && turn.steerGroups.has(candidate.messageId)) {
      const group = turn.rows.filter(
        (row) => row.messageId === candidate.messageId,
      );
      const size = group.reduce(
        (sum, row) => sum + JSON.stringify(row).length,
        0,
      );
      for (let i = turn.rows.length - 1; i >= 0; i--) {
        if (turn.rows[i].messageId === candidate.messageId)
          turn.rows.splice(i, 1);
      }
      turn.steerGroups.delete(candidate.messageId);
      this.count -= group.length;
      turn.chars -= size;
      this.chars -= size;
      return true;
    }
    const [removed] = turn.rows.splice(index, 1);
    let size: number;
    if (removed) {
      size = JSON.stringify(removed).length;
      this.count--;
      if (
        isRootStart(removed) &&
        !turn.rows.some((row) => row.messageId === removed.messageId)
      )
        turn.trimmedRoots.add(removed.messageId);
    } else {
      const input = turn.rows[1];
      if (input?.eventType !== 'text_delta' || input.delta.length <= MAX_INPUT)
        return false;
      const clipped = { ...input, delta: input.delta.slice(-MAX_INPUT) };
      size = JSON.stringify(input).length - JSON.stringify(clipped).length;
      turn.rows[1] = clipped;
    }
    turn.chars -= size;
    this.chars -= size;
    return true;
  }
}

function isRootStart(row: FlatStreamEventUnion): boolean {
  return (
    row.eventType === 'message_start' &&
    row.role === 'assistant' &&
    !row.parentToolUseId
  );
}

/**
 * Index of the oldest row that can go, or the row count when only anchors are
 * left. A steer splits a turn into roots. The first start of a root stays while
 * rows of that root remain, and the start of the newest root always stays,
 * because the next live row can belong to it.
 */
function oldestTrimmableRow({ rows, promptLength }: Turn): number {
  const anchored = new Set<string>();
  for (let index = promptLength; index < rows.length; index++) {
    const row = rows[index];
    if (!isRootStart(row) || anchored.has(row.messageId)) return index;
    anchored.add(row.messageId);
    const used = rows.some(
      (other, at) => at > index && other.messageId === row.messageId,
    );
    if (!used && rows.some((other, at) => at > index && isRootStart(other)))
      return index;
  }
  return rows.length;
}

/** Snapshot-only, so the notice never consumes or evicts a journal turn. */
function gapRows(sessionId: string, timestamp: number): FlatStreamEventUnion[] {
  const messageId = `provider-history-gap:${sessionId}`;
  const base = { sessionId, messageId, timestamp, source: 'history' as const };
  return [
    {
      ...base,
      id: messageId + ':start',
      eventType: 'message_start',
      role: 'assistant',
    },
    {
      ...base,
      id: messageId + ':text',
      eventType: 'text_delta',
      blockIndex: 0,
      delta: TRUNCATION_NOTICE,
    },
    { ...base, id: messageId + ':complete', eventType: 'message_complete' },
  ];
}

// Compact before projection because task starts also copy the prompt into
// agent rows and retain it for future presentation updates.
function boundedToolEvent(event: ProviderSessionEvent): ProviderSessionEvent {
  if (event.type !== 'toolStarted' && event.type !== 'toolUpdated')
    return event;
  const input =
    event.presentation?.input ??
    (event.type === 'toolStarted' ? event.input : undefined);
  if (!input || JSON.stringify(input).length <= MAX_INPUT) return event;
  if (event.presentation)
    return { ...event, presentation: { ...event.presentation, input: {} } };
  return event.type === 'toolStarted' ? { ...event, input: {} } : event;
}

/** Same identities as the adapter's userEcho, with the text history needs. */
function promptRows(
  sessionId: string,
  turnId: string,
  input: ProviderTurnInput,
): FlatStreamEventUnion[] {
  const peer = input.inboundPeer;
  const id = peer
    ? `provider-session-peer:${sessionId}:${turnId}`
    : `provider-session-user:${sessionId}:${turnId}`;
  const messageId = peer ? id : (input.clientMessageId ?? id);
  const base = {
    sessionId,
    messageId,
    timestamp: Date.now(),
    source: 'history' as const,
  };
  return [
    {
      ...base,
      id: peer ? id + ':start' : id,
      eventType: 'message_start',
      role: 'user',
      ...(peer
        ? { inboundPeer: peer }
        : { clientMessageId: input.clientMessageId }),
      ...(input.images?.length ? { imageCount: input.images.length } : {}),
    },
    {
      ...base,
      id: id + ':text',
      eventType: 'text_delta',
      blockIndex: 0,
      delta: input.text,
    },
    { ...base, id: id + ':complete', eventType: 'message_complete' },
  ];
}
