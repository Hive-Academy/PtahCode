import type { StreamingState } from '@ptah-extension/chat-types';
import { authoredSpokenDirectives, spokenBlocks } from '../engine/spoken-text';

type MessageEvents = NonNullable<
  ReturnType<StreamingState['eventsByMessage']['get']>
>;

/** The spoken blocks a message wrote before its first tool call. */
export interface LiveOpenings {
  readonly messageId: string;
  readonly blocks: readonly string[];
}

/**
 * Spoken blocks of the message being streamed that the model wrote before its
 * first tool call, once that call has started. The work has begun, so the user
 * can hear what it is. A reply without tools gives none: it is spoken at the
 * turn end as before. A block still open (no closing marker) never counts, and
 * neither does a marker quoted in a code fence, inline code, a blockquote or
 * prose ({@link authoredSpokenDirectives}). Text of sub-agents is not part of
 * the reply.
 */
export function liveOpenings(
  state: StreamingState | null | undefined,
): LiveOpenings | null {
  const messageId = state?.currentMessageId;
  if (!state || !messageId) return null;
  const events = state.eventsByMessage.get(messageId);
  if (!events) return null;
  // The first tool call fixes the opening text; without one there is nothing to scan.
  const toolAt = events.findIndex(
    (event) => !event.parentToolUseId && event.eventType === 'tool_start',
  );
  if (toolAt < 0) return null;
  const blocks = spokenBlocks(writtenText(events.slice(0, toolAt)), {
    fencedFallback: false,
  });
  return blocks.length ? { messageId, blocks } : null;
}

/** Applies one event to a per-blockIndex root text map. Returns true when root text changed. */
export function applyRootTextEvent(
  text: Map<number, string>,
  event: MessageEvents[number],
): boolean {
  if (event.parentToolUseId || event.eventType !== 'text_delta') return false;
  // A complete or replayed block replaces the streamed deltas of that block.
  const replaces = event.source === 'complete' || event.source === 'history';
  text.set(
    event.blockIndex,
    (replaces ? '' : (text.get(event.blockIndex) ?? '')) + event.delta,
  );
  return true;
}

/** Joins root text segments in ascending `blockIndex` order. */
export function joinRootTextBlocks(text: ReadonlyMap<number, string>): string {
  return [...text.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, content]) => content)
    .join('\n\n');
}

/** The text a message wrote at root level, in block order. */
function writtenText(events: MessageEvents): string {
  const text = new Map<number, string>();
  for (const event of events) applyRootTextEvent(text, event);
  return joinRootTextBlocks(text);
}

/**
 * How many spoken blocks the message has begun, a still open one included. A
 * guess that errs high is safe: a block counted here is never spoken late.
 */
function startedBlocks(events: MessageEvents): number {
  const written = writtenText(events);
  // An authored marker open at the tail counts; a quoted one does not.
  const open = authoredSpokenDirectives(written, {
    allowUnboundedTail: true,
  }).some((match) => !match.complete)
    ? 1
    : 0;
  return spokenBlocks(written, { fencedFallback: false }).length + open;
}

/** True when a user message began after `messageId`: what follows is a new turn. */
export function userMessageFollows(
  state: StreamingState,
  messageId: string,
): boolean {
  const ids = state.messageEventIds ?? [];
  const at = ids.indexOf(messageId);
  // Its message is gone from a state that tracks the current one: a new turn.
  // A current message the state never listed is part of the running turn.
  if (at < 0) return ids.includes(state.currentMessageId ?? '');
  return ids.slice(at + 1).some((id) => {
    const start = state.eventsByMessage
      .get(id)
      ?.find((event) => event.eventType === 'message_start');
    return start?.eventType === 'message_start' && start.role === 'user';
  });
}

interface LedgerEntry {
  readonly messageId: string;
  /** The opening blocks of the message, fixed once its first tool call started. */
  blocks: readonly string[];
  /**
   * Set while the first tool call has not started yet: blocks written before
   * voice was heard (`skip` of them) are never spoken when the tool starts.
   */
  scanning: boolean;
  skip: number;
  /** Opening blocks that were spoken, or dropped because voice could not speak them. */
  readonly spoken: string[];
  /** The stream of this turn ended; a new message id is then a new turn. */
  settled: boolean;
}

/**
 * Which opening blocks of a tab's running turn were already handled. It lives
 * with the service, not with the voice session of a tab, so a new session, a
 * tab change or a restored transcript never speaks a block twice. The turn end
 * takes the record, so the closing block is the only one left to speak.
 */
export class OpeningLedger {
  private readonly entries = new Map<string, LedgerEntry>();
  /**
   * Per tab, how many events of a message were searched for a first tool call
   * without finding one, so a growing text-only reply is not scanned again from
   * its start on every delta. Events are appended in time order.
   */
  private readonly searched = new Map<
    string,
    { messageId: string; length: number; lastId: string | undefined }
  >();

  /** Opening blocks of the turn streaming on `tabId` that were not handled yet. */
  public pending(
    tabId: string,
    state: StreamingState | null | undefined,
    streaming: boolean,
  ): LiveOpenings | null {
    let entry = this.entries.get(tabId);
    if (!streaming) {
      if (entry) entry.settled = true;
      return null;
    }
    const messageId = state?.currentMessageId;
    if (!messageId) return null;
    // A message that never started its work (only a baseline) is not the
    // turn's first work: the next message of the turn can still open it.
    if (entry?.scanning && entry.messageId !== messageId) {
      this.entries.delete(tabId);
      entry = undefined;
    }
    if (entry && entry.messageId === messageId) {
      if (entry.scanning) {
        if (!this.toolMayHaveStarted(tabId, state, messageId)) return null;
        // What was written before the baseline counts as handled, so the
        // closing text can match the blocks that were heard as its prefix.
        const found = liveOpenings(state)?.blocks ?? [];
        entry.blocks = found;
        entry.spoken.push(...found.slice(0, entry.skip));
        entry.scanning = false;
      }
      return this.rest(entry);
    }
    // Later messages of one running turn never open again; a new turn does.
    if (entry && !entry.settled && !userMessageFollows(state, entry.messageId))
      return null;
    if (!this.toolMayHaveStarted(tabId, state, messageId)) return null;
    // A message with a tool call is the turn's first work; it keeps its entry,
    // with or without blocks, so its later deltas are not searched again.
    const found = liveOpenings(state);
    const created: LedgerEntry = {
      messageId,
      blocks: found?.blocks ?? [],
      spoken: [],
      settled: false,
      scanning: false,
      skip: 0,
    };
    this.entries.set(tabId, created);
    return this.rest(created);
  }

  /** Marks one block as handled. It is never offered again. */
  public record(tabId: string, messageId: string, block: string): void {
    const entry = this.entries.get(tabId);
    if (entry?.messageId === messageId) entry.spoken.push(block);
  }

  /**
   * A voice session starts or a turn is armed while the work may already run:
   * the openings written so far were never heard live, so none is spoken late.
   * Without a running stream the ledger only settles. With `wholeMessage`
   * the running message belongs to another turn (a send follows it): the
   * blocks it writes later are never spoken either.
   */
  public skipCurrent(
    tabId: string,
    state: StreamingState | null | undefined,
    streaming: boolean,
    options: { readonly wholeMessage?: boolean } = {},
  ): void {
    const entry = this.entries.get(tabId);
    // An entry of an older message belongs to an older turn that nobody settled.
    if (entry && entry.messageId !== state?.currentMessageId)
      this.entries.delete(tabId);
    const pending = this.pending(tabId, state, streaming);
    if (pending) {
      for (const block of pending.blocks)
        this.record(tabId, pending.messageId, block);
      return;
    }
    // No tool call yet: what is written now was not heard either, so it is
    // never spoken when the first tool call starts.
    const messageId = state?.currentMessageId;
    const events = messageId ? state?.eventsByMessage.get(messageId) : null;
    if (!streaming || !messageId || !events) return;
    const current = this.entries.get(tabId);
    if (current && !(current.messageId === messageId && current.scanning))
      return;
    this.entries.set(tabId, {
      messageId,
      blocks: [],
      spoken: [],
      settled: false,
      scanning: true,
      skip: options.wholeMessage
        ? Number.POSITIVE_INFINITY
        : startedBlocks(events),
    });
  }

  /** The blocks handled for the turn of `tabId`, in order. */
  public spokenFor(tabId: string): readonly string[] {
    return this.entries.get(tabId)?.spoken ?? [];
  }

  /** The turn ended or was abandoned. */
  public clear(tabId: string): void {
    this.entries.delete(tabId);
    this.searched.delete(tabId);
  }

  public clearAll(): void {
    this.entries.clear();
    this.searched.clear();
  }

  /** False while only text has arrived since the last search of this message. */
  private toolMayHaveStarted(
    tabId: string,
    state: StreamingState,
    messageId: string,
  ): boolean {
    const events = state.eventsByMessage.get(messageId);
    if (!events) return false;
    const seen = this.searched.get(tabId);
    // Only events after the last searched one are new; if that one moved
    // (eviction, a replaced state), search the whole message again.
    const from =
      seen?.messageId === messageId &&
      events[seen.length - 1]?.id === seen.lastId
        ? seen.length
        : 0;
    const found = events
      .slice(from)
      .some(
        (event) => !event.parentToolUseId && event.eventType === 'tool_start',
      );
    if (!found)
      this.searched.set(tabId, {
        messageId,
        length: events.length,
        lastId: events.at(-1)?.id,
      });
    return found;
  }

  private rest(entry: LedgerEntry): LiveOpenings | null {
    const blocks = entry.blocks.slice(entry.spoken.length);
    return blocks.length ? { messageId: entry.messageId, blocks } : null;
  }
}
