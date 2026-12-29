import type { StreamingState } from '@ptah-extension/chat-types';
import { SentenceChunker } from '../engine/sentence-chunker';
import {
  authoredSpokenDirectives,
  cleanSpokenChunk,
  spokenBlocks,
} from '../engine/spoken-text';

type MessageEvents = NonNullable<
  ReturnType<StreamingState['eventsByMessage']['get']>
>;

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
type Span = readonly [number, number];

const CONTAINER_PREFIX = /^(?:[ ]{0,3}>[ \t]?)*/;
const FENCE_LINE = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*(.*)$/;
const PARTIAL_FENCE_LINE = /^[ ]{0,3}(?:`{1,2}|~{1,2})$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const POTENTIAL_TABLE_SEPARATOR_TAIL = /^[ \t|:-]*$/;
const QUOTED_PATH_OPEN = /(["'])(?:[a-z]:[\\/]|[~/\\]|\.{1,2}[/\\])[^"'\n]*$/i;
const ANGLE_URL_OPEN = /<(?:https?:\/\/|www\.)[^>\s\n]*$/i;
const INCOMPLETE_LINE_FILTER =
  /^[ ]{0,3}(?:Tool(?:\s+(?:(?:call|result)(?::.*)?)?)?\s*$|(?:Calling|Called)(?:\s+(?:tool(?::.*)?)?)?\s*$|diff(?:\s+(?:--git.*)?)?\s*$|---(?:\s+a(?:\/.*)?)?\s*$|\+\+\+(?:\s+b(?:\/.*)?)?\s*$|@@(?:\s.*)?\s*$|\[[^\]\n]+\]:)/i;
const INCOMPLETE_JS_DECL =
  /^[ ]{0,3}(?:const|let|var)(?:\s+\w+(?:\s*=.*)?)?\s*$/;
const INCOMPLETE_MARKDOWN_LINE =
  /^[ \t]*(?:#{1,6}\s|(?:>\s*)*(?:[-*+•]|\d{1,3}[.)])\s|>)/;
const NO_ADVANCE = {
  text: null,
  closesBlock: false,
  newlyDiverged: false,
} as const;

/** One speakable chunk yielded for an authored spoken block. */
export interface SpokenChunk {
  readonly blockKey: string;
  readonly text: string;
  readonly closesBlock: boolean;
}

/** New speakable chunks produced for a streaming turn on a tab. */
export interface PendingSpeech {
  readonly messageId: string;
  readonly chunks: readonly SpokenChunk[];
  readonly diverged?: boolean;
}

/** One unoffered spoken block at turn end, keyed to its streamed block when tracked. */
export interface SpeechRemainderEntry {
  readonly blockKey?: string;
  readonly text: string;
}

/** Unoffered spoken blocks left at the end of a turn. */
export interface SpeechRemainder {
  readonly blocks: readonly string[];
  readonly heardAny: boolean;
  readonly entries?: readonly SpeechRemainderEntry[];
}

interface BlockState {
  chunker: SentenceChunker;
  /** Cleaned text already pushed into `chunker` (may end with ' ' for boundary lookahead). */
  pushedClean: string;
  /** Prefix of `forChunker` already consumed out of `chunker`. */
  consumedSourceClean: string;
  /** Cleaned text of chunks already offered or silently consumed for this block. */
  offeredClean: string;
  /** Individual sentences already offered or silently consumed for this block. */
  readonly offeredSentences: string[];
  /** True if a live non-empty chunk with `closesBlock: false` opened a speech group. */
  hasOpenGroup: boolean;
  /** True if replaced text no longer starts with the offered prefix. */
  diverged: boolean;
  /** True once `complete === true` has closed this block. */
  closed: boolean;
  /** Cached raw content & completion state to skip unchanged blocks in O(1). */
  lastRawContent: string;
  lastComplete: boolean;
}

interface MessageState {
  readonly messageId: string;
  /** Incremental event cursor for `eventsByMessage.get(messageId)`. */
  eventLength: number;
  lastEventId: string | undefined;
  lastEventsRef: MessageEvents | undefined;
  lastRevision: number | undefined;
  readonly textByBlockIndex: Map<number, string>;
  hasCommentMarker: boolean;
  hasText: boolean;
  written: string;
  /** Per-authored-block state, indexed by directive ordinal. */
  readonly blocks: BlockState[];
  skipWholeMessage: boolean;
}

interface TurnEntry {
  readonly messages: Map<string, MessageState>;
  readonly messageOrder: string[];
  lastMessageId: string;
  settled: boolean;
  heardAny: boolean;
  skipWholeTurn?: boolean;
}

function inSpans(spans: readonly Span[], at: number): boolean {
  for (const [start, end] of spans) {
    if (at >= start && at < end) return true;
  }
  return false;
}

/**
 * Finds the end of the safe, cleanable prefix of an open spoken block's raw
 * content by iterating holds and the trailing-whitespace cut to a fixed point
 * so truncation never slices inside a closed construct.
 */
function safePrefixEnd(raw: string): number {
  if (!raw) return 0;
  let limit = raw.length;
  for (;;) {
    const held = computeSafeHolds(raw.slice(0, limit));
    const cut = cutAtTrailingWhitespace(raw, held);
    if (cut === limit) return cut;
    limit = cut;
  }
}

function cutAtTrailingWhitespace(raw: string, limit: number): number {
  for (let i = limit - 1; i >= 0; i--) {
    if (/\s/.test(raw[i])) return i + 1;
  }
  return 0;
}

function isIncompleteFilterLine(cleanLine: string): boolean {
  return /^[ ]{0,3}(?:const|let|var)\b/i.test(cleanLine)
    ? INCOMPLETE_JS_DECL.test(cleanLine)
    : INCOMPLETE_LINE_FILTER.test(cleanLine);
}

function computeSafeHolds(raw: string): number {
  if (!raw) return 0;
  let limit = raw.length;
  const closedFences: Span[] = [];
  let openFence: {
    char: string;
    length: number;
    start: number;
    prefix: string;
  } | null = null;
  let tableHoldStart: number | null = null;
  let inTable = false;

  const lines = raw.split('\n');
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const isLast = i === lines.length - 1;
    const lineEnd = offset + line.length;
    const cleanLine = line.endsWith('\r') ? line.slice(0, -1) : line;
    const prefix = CONTAINER_PREFIX.exec(cleanLine)?.[0] ?? '';
    const match = FENCE_LINE.exec(cleanLine.slice(prefix.length));

    if (openFence) {
      if (
        match &&
        prefix === openFence.prefix &&
        match[1][0] === openFence.char &&
        match[1].length >= openFence.length &&
        match[2] === ''
      ) {
        closedFences.push([openFence.start, lineEnd]);
        openFence = null;
      }
    } else if (match && !(match[1][0] === '`' && match[2].includes('`'))) {
      openFence = {
        char: match[1][0],
        length: match[1].length,
        start: offset,
        prefix,
      };
      tableHoldStart = null;
      inTable = false;
    } else {
      if (inTable) {
        if (cleanLine.includes('|')) {
          if (isLast) limit = Math.min(limit, offset);
        } else if (!isLast) {
          tableHoldStart = null;
          inTable = false;
        }
      } else if (tableHoldStart !== null) {
        if (TABLE_SEPARATOR.test(cleanLine)) inTable = true;
        else if (!isLast || !POTENTIAL_TABLE_SEPARATOR_TAIL.test(cleanLine))
          tableHoldStart = null;
      }
      if (!inTable && tableHoldStart === null && cleanLine.includes('|'))
        tableHoldStart = offset;
      if (
        isLast &&
        (PARTIAL_FENCE_LINE.test(cleanLine) ||
          isIncompleteFilterLine(cleanLine) ||
          INCOMPLETE_MARKDOWN_LINE.test(cleanLine) ||
          cleanLine.includes('|'))
      ) {
        limit = Math.min(limit, offset);
      }
    }
    offset = lineEnd + 1;
  }

  if (openFence) limit = Math.min(limit, openFence.start);
  if (tableHoldStart !== null) limit = Math.min(limit, tableHoldStart);

  // Hold from any unclosed inline fence (``` or ~~~) or inline code run (`...`).
  const closedSpans: Span[] = [...closedFences];
  const prefixSlice = raw.slice(0, limit);
  const inlineFenceRegex = /(`{3,}|~{3,})/g;
  for (
    let m = inlineFenceRegex.exec(prefixSlice);
    m;
    m = inlineFenceRegex.exec(prefixSlice)
  ) {
    if (inSpans(closedFences, m.index)) continue;
    const closer = prefixSlice.indexOf(m[0], m.index + m[0].length);
    if (closer === -1) {
      limit = Math.min(limit, m.index);
      break;
    }
    const end = closer + m[0].length;
    closedSpans.push([m.index, end]);
    inlineFenceRegex.lastIndex = end;
  }

  const bounded = raw.slice(0, limit);
  const backtickRegex = /`+/g;
  for (
    let m = backtickRegex.exec(bounded);
    m;
    m = backtickRegex.exec(bounded)
  ) {
    if (inSpans(closedSpans, m.index)) continue;
    let foundCloser = -1;
    for (
      let next = backtickRegex.exec(bounded);
      next;
      next = backtickRegex.exec(bounded)
    ) {
      if (inSpans(closedSpans, next.index)) continue;
      if (next[0].length === m[0].length) {
        foundCloser = next.index + next[0].length;
      }
      // `removeNonProse` uses `[^`]*?` so a mismatched backtick stops matching.
      break;
    }
    if (foundCloser === -1) {
      limit = Math.min(limit, m.index);
      break;
    }
    closedSpans.push([m.index, foundCloser]);
    backtickRegex.lastIndex = foundCloser;
  }

  // Hold from any unclosed nested comment or tool tag outside closed code spans.
  limit = holdUnclosedTag(raw, limit, closedSpans, '<!--', '-->', false);
  limit = holdUnclosedTag(
    raw,
    limit,
    closedSpans,
    '<tool_call>',
    '</tool_call>',
    true,
  );
  limit = holdUnclosedTag(
    raw,
    limit,
    closedSpans,
    '<tool_result>',
    '</tool_result>',
    true,
  );

  // Hold unclosed single-line link, angle-bracket URL, or quoted path on the tail line.
  const tailLineStart = raw.lastIndexOf('\n', limit - 1) + 1;
  const maskedTail = maskSpansOnTail(
    raw.slice(tailLineStart, limit),
    tailLineStart,
    closedSpans,
  );
  const quotedPath = QUOTED_PATH_OPEN.exec(maskedTail);
  if (quotedPath) limit = Math.min(limit, tailLineStart + quotedPath.index);
  const angleUrl = ANGLE_URL_OPEN.exec(maskedTail);
  if (angleUrl) limit = Math.min(limit, tailLineStart + angleUrl.index);
  const unclosedBracket = findUnclosedLinkStart(maskedTail);
  if (unclosedBracket >= 0)
    limit = Math.min(limit, tailLineStart + unclosedBracket);

  return limit;
}

function maskSpansOnTail(
  tail: string,
  tailStart: number,
  spans: readonly Span[],
): string {
  const tailEnd = tailStart + tail.length;
  let masked = tail;
  for (const [start, end] of spans) {
    if (end <= tailStart || start >= tailEnd) continue;
    const localStart = Math.max(0, start - tailStart);
    const localEnd = Math.min(tail.length, end - tailStart);
    masked =
      masked.slice(0, localStart) +
      ' '.repeat(localEnd - localStart) +
      masked.slice(localEnd);
  }
  return masked;
}

function holdUnclosedTag(
  raw: string,
  limit: number,
  closedSpans: Span[],
  openTag: string,
  closeTag: string,
  caseInsensitive: boolean,
): number {
  const haystack = caseInsensitive
    ? raw.slice(0, limit).toLowerCase()
    : raw.slice(0, limit);
  const openNeedle = caseInsensitive ? openTag.toLowerCase() : openTag;
  const closeNeedle = caseInsensitive ? closeTag.toLowerCase() : closeTag;
  let searchFrom = 0;
  while (searchFrom < haystack.length) {
    const start = haystack.indexOf(openNeedle, searchFrom);
    if (start === -1) break;
    if (inSpans(closedSpans, start)) {
      searchFrom = start + openNeedle.length;
      continue;
    }
    const close = haystack.indexOf(closeNeedle, start + openNeedle.length);
    if (close === -1) return Math.min(limit, start);
    const end = close + closeNeedle.length;
    closedSpans.push([start, end]);
    searchFrom = end;
  }
  return limit;
}

function findUnclosedLinkStart(line: string): number {
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '[') continue;
    const start = i > 0 && line[i - 1] === '!' ? i - 1 : i;
    const closeBracket = line.indexOf(']', i + 1);
    if (closeBracket === -1) return start;
    const after = line[closeBracket + 1];
    if (after === '(' || after === '[') {
      const close = line.indexOf(after === '(' ? ')' : ']', closeBracket + 2);
      if (close === -1) return start;
      i = close;
    } else {
      i = closeBracket;
    }
  }
  return -1;
}

function matchesPrefix(text: string, prefix: string): boolean {
  if (!text.startsWith(prefix)) return false;
  if (text.length === prefix.length) return true;
  return /\s/.test(text[prefix.length]) || /[.!?؟۔…]$/u.test(prefix);
}

function splitSentences(cleanText: string): string[] {
  if (!cleanText) return [];
  const chunker = new SentenceChunker();
  return [...chunker.push(cleanText), ...chunker.flush()];
}

function sentencesAfterLastMatch(
  finalSentences: readonly string[],
  offeredSentences: readonly string[],
): string[] {
  if (offeredSentences.length === 0) return [...finalSentences];
  let cursor = 0;
  let lastMatch = -1;
  for (const offered of offeredSentences) {
    const found = finalSentences.indexOf(offered, cursor);
    if (found !== -1) {
      lastMatch = found;
      cursor = found + 1;
    }
  }
  // Drop the tail when no offered sentence matches to avoid repeating spoken content.
  if (lastMatch < 0) return [];
  return finalSentences.slice(lastMatch + 1);
}

function createMessageState(messageId: string): MessageState {
  return {
    messageId,
    eventLength: 0,
    lastEventId: undefined,
    lastEventsRef: undefined,
    lastRevision: undefined,
    textByBlockIndex: new Map(),
    hasCommentMarker: false,
    hasText: false,
    written: '',
    blocks: [],
    skipWholeMessage: false,
  };
}

function createBlockState(): BlockState {
  return {
    chunker: new SentenceChunker({ requireNextSentence: true }),
    pushedClean: '',
    consumedSourceClean: '',
    offeredClean: '',
    offeredSentences: [],
    hasOpenGroup: false,
    diverged: false,
    closed: false,
    lastRawContent: '',
    lastComplete: false,
  };
}

function recordOffered(
  block: BlockState,
  sentences: readonly string[],
): string {
  const chunkText = sentences.join(' ');
  block.offeredSentences.push(...sentences);
  block.offeredClean = block.offeredClean
    ? `${block.offeredClean} ${chunkText}`
    : chunkText;
  return chunkText;
}

function isUserMessageStart(state: StreamingState, messageId: string): boolean {
  const start = state.eventsByMessage
    .get(messageId)
    ?.find((event) => event.eventType === 'message_start');
  return start?.eventType === 'message_start' && start.role === 'user';
}

/**
 * Per-tab ledger of streamed spoken sentences for the running turn. Tracks
 * every root message of the turn, holds open code spans until they can be
 * cleaned, deduplicates complete/history replacements via per-block offsets,
 * and computes the unoffered remainder at turn end.
 */
export class SpeechStreamLedger {
  private readonly turns = new Map<string, TurnEntry>();
  private readonly settledIds = new Map<string, Set<string>>();

  /**
   * Returns new speakable chunks for the running turn on `tabId` and consumes
   * them immediately so offered chunks are never repeated.
   */
  public pending(
    tabId: string,
    state: StreamingState | null | undefined,
    streaming: boolean,
  ): PendingSpeech | null {
    return this.collect(tabId, state, streaming, false);
  }

  /**
   * Silently consumes everything written before voice was heard (including
   * complete sentences of an open block). With `wholeMessage`, also consumes
   * any later text written by the currently running message.
   */
  public skipCurrent(
    tabId: string,
    state: StreamingState | null | undefined,
    streaming: boolean,
    options: { readonly wholeMessage?: boolean } = {},
  ): void {
    this.collect(tabId, state, streaming, true);
    if (!streaming) {
      this.markSettledBaseline(tabId, state);
      return;
    }
    if (!options.wholeMessage) return;
    const turn = this.turns.get(tabId);
    if (turn) turn.skipWholeTurn = true;
    const messageId = state?.currentMessageId;
    const msg = messageId ? turn?.messages.get(messageId) : undefined;
    if (msg) msg.skipWholeMessage = true;
  }

  /**
   * At the terminal pulse, returns the spoken blocks of `assistantText` minus
   * what was already offered (dropping fully offered blocks, trimming partly
   * offered blocks to their unoffered tail, and keeping unseen blocks), along
   * with whether any chunk was offered live during the turn.
   */
  public remainderAtTurnEnd(
    tabId: string,
    assistantText: string,
  ): SpeechRemainder {
    const { blocks, heardAny } = this.computeRemainder(tabId, assistantText);
    return { blocks, heardAny };
  }

  /**
   * Same as {@link remainderAtTurnEnd}, plus per-block `blockKey` metadata so
   * the loop can drop cut blocks whose closing delta landed at turn end.
   */
  public remainderWithKeysAtTurnEnd(
    tabId: string,
    assistantText: string,
  ): SpeechRemainder {
    return this.computeRemainder(tabId, assistantText);
  }

  private computeRemainder(
    tabId: string,
    assistantText: string,
  ): {
    readonly blocks: string[];
    readonly heardAny: boolean;
    readonly entries: SpeechRemainderEntry[];
  } {
    const blocks = spokenBlocks(assistantText);
    const turn = this.turns.get(tabId);
    const heardAny = turn?.heardAny ?? false;
    if (blocks.length === 0 || !turn) {
      return {
        blocks,
        heardAny,
        entries: blocks.map((text) => ({ text })),
      };
    }

    const finalAuthored = authoredSpokenDirectives(assistantText, {
      allowUnboundedTail: false,
    }).filter((m) => m.complete);
    // Fenced-fallback replies were never spoken live during streaming.
    if (finalAuthored.length === 0) {
      return {
        blocks,
        heardAny,
        entries: blocks.map((text) => ({ text })),
      };
    }

    const cleanedAuthored = finalAuthored.map((match) =>
      cleanSpokenChunk(match.content),
    );
    const tracked = this.matchingMessageForReply(
      turn,
      assistantText,
      cleanedAuthored,
    );
    if (!tracked) {
      return {
        blocks,
        heardAny,
        entries: blocks.map((text) => ({ text })),
      };
    }

    const remaining: string[] = [];
    const entries: SpeechRemainderEntry[] = [];
    const push = (ordinal: number, text: string): void => {
      remaining.push(text);
      entries.push({ blockKey: `${tracked.messageId}:${ordinal}`, text });
    };
    for (let i = 0; i < cleanedAuthored.length; i++) {
      const full = cleanedAuthored[i];
      if (!full) continue;
      const state = tracked.blocks[i];
      if (!state) {
        push(i, full);
        continue;
      }
      if (state.diverged) {
        const tail = sentencesAfterLastMatch(
          splitSentences(full),
          state.offeredSentences,
        );
        if (tail.length > 0) push(i, tail.join(' '));
        continue;
      }
      const prefix = state.consumedSourceClean || state.offeredClean;
      if (!prefix) {
        push(i, full);
        continue;
      }
      const matchedPrefix = matchesPrefix(full, prefix)
        ? prefix
        : state.offeredClean && matchesPrefix(full, state.offeredClean)
          ? state.offeredClean
          : null;
      if (matchedPrefix) {
        const tail = full.slice(matchedPrefix.length).trim();
        if (tail) push(i, tail);
      } else {
        push(i, full);
      }
    }
    return { blocks: remaining, heardAny, entries };
  }

  private markSettledBaseline(
    tabId: string,
    state: StreamingState | null | undefined,
  ): void {
    if (!state) return;
    const currentMessageId = state.currentMessageId;
    const ids = state.messageEventIds ?? [];
    if (!currentMessageId && ids.length === 0) return;
    let settled = this.settledIds.get(tabId);
    if (!settled) {
      settled = new Set();
      this.settledIds.set(tabId, settled);
    }
    if (currentMessageId) settled.add(currentMessageId);
    const limit = currentMessageId ? ids.indexOf(currentMessageId) : -1;
    const end = limit >= 0 ? limit : ids.length - 1;
    for (let i = 0; i <= end; i++) settled.add(ids[i]);
  }

  /** Forgets the turn state for `tabId`. */
  public clear(tabId: string): void {
    this.turns.delete(tabId);
    this.settledIds.delete(tabId);
  }

  /** Forgets turn state for all tabs. */
  public clearAll(): void {
    this.turns.clear();
    this.settledIds.clear();
  }

  private collect(
    tabId: string,
    state: StreamingState | null | undefined,
    streaming: boolean,
    silent: boolean,
  ): PendingSpeech | null {
    let turn = this.turns.get(tabId);
    if (!streaming) {
      if (turn) turn.settled = true;
      return null;
    }
    const currentMessageId = state?.currentMessageId;
    if (!state || !currentMessageId) return null;

    if (turn) {
      const newTurnAfterSettle =
        turn.settled && currentMessageId !== turn.lastMessageId;
      if (newTurnAfterSettle || userMessageFollows(state, turn.lastMessageId)) {
        this.markTurnSettled(tabId, turn);
        this.turns.delete(tabId);
        turn = undefined;
      }
    }

    if (!turn) {
      turn = {
        messages: new Map(),
        messageOrder: [],
        lastMessageId: currentMessageId,
        settled: false,
        heardAny: false,
      };
      this.turns.set(tabId, turn);
    } else {
      turn.settled = false;
    }

    const messageIds = this.turnMessageIds(
      state,
      turn,
      currentMessageId,
      this.settledIds.get(tabId),
    );
    const chunks: SpokenChunk[] = [];
    let diverged = false;
    let firstMessageId: string | null = null;
    let lastChunkMessageId: string | null = null;

    for (const messageId of messageIds) {
      const events = state.eventsByMessage.get(messageId);
      if (!events) continue;
      let msg = turn.messages.get(messageId);
      if (!msg) {
        msg = createMessageState(messageId);
        turn.messages.set(messageId, msg);
        turn.messageOrder.push(messageId);
      }
      turn.lastMessageId = messageId;

      if (turn.skipWholeTurn || msg.skipWholeMessage) continue;
      const msgRevision = state.messageRevisions?.get(messageId);
      if (!this.syncMessageText(msg, events, msgRevision)) {
        if (silent) {
          for (const block of msg.blocks) this.drainSilentBlock(block);
        }
        continue;
      }

      const directives = authoredSpokenDirectives(msg.written, {
        allowUnboundedTail: true,
      });
      for (let ordinal = 0; ordinal < directives.length; ordinal++) {
        const match = directives[ordinal];
        const block = (msg.blocks[ordinal] ??= createBlockState());
        const result = this.advanceBlock(
          block,
          match.content,
          match.complete,
          silent,
        );
        if (result.newlyDiverged) {
          diverged = true;
          firstMessageId ??= messageId;
        }
        if (result.text !== null) {
          chunks.push({
            blockKey: `${messageId}:${ordinal}`,
            text: result.text,
            closesBlock: result.closesBlock,
          });
          firstMessageId ??= messageId;
          lastChunkMessageId = messageId;
        }
      }
    }

    if (chunks.length === 0 && !diverged) return null;
    if (!silent && chunks.some((chunk) => chunk.text.length > 0))
      turn.heardAny = true;
    const reportedId = lastChunkMessageId ?? firstMessageId ?? currentMessageId;
    return diverged
      ? { messageId: reportedId, chunks, diverged: true }
      : { messageId: reportedId, chunks };
  }

  private markTurnSettled(tabId: string, turn: TurnEntry): void {
    let settled = this.settledIds.get(tabId);
    if (!settled) {
      settled = new Set();
      this.settledIds.set(tabId, settled);
    }
    for (const id of turn.messageOrder) settled.add(id);
    settled.add(turn.lastMessageId);
  }

  private turnMessageIds(
    state: StreamingState,
    turn: TurnEntry,
    currentMessageId: string,
    settled: ReadonlySet<string> | undefined,
  ): string[] {
    const ids = state.messageEventIds ?? [];
    const currentAt = ids.indexOf(currentMessageId);
    if (currentAt < 0) {
      const result = turn.messageOrder.filter((id) => !settled?.has(id));
      if (!result.includes(currentMessageId) && !settled?.has(currentMessageId))
        result.push(currentMessageId);
      return result;
    }

    let startAt = 0;
    const firstTracked = turn.messageOrder[0];
    const trackedAt = firstTracked ? ids.indexOf(firstTracked) : -1;
    if (trackedAt >= 0) {
      startAt = trackedAt;
    } else {
      for (let i = currentAt - 1; i >= 0; i--) {
        if (settled?.has(ids[i]) || isUserMessageStart(state, ids[i])) {
          startAt = i + 1;
          break;
        }
      }
    }

    const result: string[] = [];
    for (let i = startAt; i <= currentAt; i++) {
      const id = ids[i];
      if (!settled?.has(id) && !isUserMessageStart(state, id)) result.push(id);
    }
    return result;
  }

  /**
   * Incrementally incorporates newly appended events into `msg.written`.
   * Falls back to a full rebuild if events were evicted, spliced or replaced.
   */
  private syncMessageText(
    msg: MessageState,
    events: MessageEvents,
    revision: number | undefined,
  ): boolean {
    if (
      revision !== undefined &&
      msg.lastRevision === revision &&
      msg.eventLength === events.length
    ) {
      return false;
    }
    const sameTail =
      msg.eventLength === 0 ||
      events[msg.eventLength - 1]?.id === msg.lastEventId;
    if (
      revision === undefined &&
      events.length === msg.eventLength &&
      events === msg.lastEventsRef &&
      sameTail
    ) {
      return false;
    }

    const canAppend = events.length > msg.eventLength && sameTail;
    let changed = false;
    if (canAppend) {
      for (let i = msg.eventLength; i < events.length; i++) {
        const event = events[i];
        if (event.parentToolUseId || event.eventType !== 'text_delta') continue;
        const prevTail = msg.hasCommentMarker
          ? ''
          : (msg.textByBlockIndex.get(event.blockIndex) ?? '').slice(-3);
        if (applyRootTextEvent(msg.textByBlockIndex, event)) {
          changed = true;
          msg.hasText = true;
          if (
            !msg.hasCommentMarker &&
            (event.delta.includes('<!--') ||
              (prevTail + event.delta.slice(0, 3)).includes('<!--'))
          ) {
            msg.hasCommentMarker = true;
          }
        }
      }
    } else {
      msg.textByBlockIndex.clear();
      msg.hasCommentMarker = false;
      msg.hasText = false;
      for (const event of events) {
        if (applyRootTextEvent(msg.textByBlockIndex, event)) msg.hasText = true;
      }
      for (const content of msg.textByBlockIndex.values()) {
        if (content.includes('<!--')) {
          msg.hasCommentMarker = true;
          break;
        }
      }
      changed = true;
    }

    msg.eventLength = events.length;
    msg.lastEventId = events.at(-1)?.id;
    msg.lastEventsRef = events;
    msg.lastRevision = revision;
    if (!changed || !msg.hasCommentMarker) return false;

    const nextWritten = joinRootTextBlocks(msg.textByBlockIndex);
    if (nextWritten === msg.written) return false;
    msg.written = nextWritten;
    return true;
  }

  private drainSilentBlock(block: BlockState): void {
    if (block.closed || block.diverged || block.chunker.isEmpty) return;
    const emitted = block.chunker.push('', { requireNextSentence: false });
    if (emitted.length === 0) return;
    recordOffered(block, emitted);
    const consumedEnd = Math.max(
      0,
      block.pushedClean.length - block.chunker.bufferedLength,
    );
    block.consumedSourceClean = block.pushedClean
      .slice(0, consumedEnd)
      .trimEnd();
  }

  private advanceBlock(
    block: BlockState,
    rawContent: string,
    complete: boolean,
    silent: boolean,
  ): { text: string | null; closesBlock: boolean; newlyDiverged: boolean } {
    if (
      block.closed ||
      (block.lastRawContent === rawContent && block.lastComplete === complete)
    ) {
      if (silent) this.drainSilentBlock(block);
      return NO_ADVANCE;
    }

    if (block.diverged) {
      block.lastRawContent = rawContent;
      block.lastComplete = complete;
      return complete
        ? this.recoverDivergedAtClose(
            block,
            cleanSpokenChunk(rawContent),
            silent,
            false,
          )
        : NO_ADVANCE;
    }

    const safeEnd = complete ? rawContent.length : safePrefixEnd(rawContent);
    const safeRaw = rawContent.slice(0, safeEnd);
    const cleaned = cleanSpokenChunk(safeRaw);
    const forChunker =
      !complete && cleaned && /\s$/.test(safeRaw) ? `${cleaned} ` : cleaned;

    const prefixToMatch = block.consumedSourceClean || block.offeredClean;
    if (prefixToMatch.length > 0 && !matchesPrefix(forChunker, prefixToMatch)) {
      block.lastRawContent = rawContent;
      block.lastComplete = complete;
      if (!complete && prefixToMatch.startsWith(forChunker)) return NO_ADVANCE;
      block.diverged = true;
      return complete
        ? this.recoverDivergedAtClose(block, cleaned, silent, true)
        : { text: null, closesBlock: false, newlyDiverged: true };
    }

    let emitted: string[];
    if (forChunker.startsWith(block.pushedClean)) {
      const delta = forChunker.slice(block.pushedClean.length);
      emitted =
        delta || silent
          ? block.chunker.push(delta, { requireNextSentence: !silent })
          : [];
    } else if (
      complete &&
      block.pushedClean.endsWith(' ') &&
      forChunker === block.pushedClean.trimEnd()
    ) {
      emitted = [];
    } else {
      block.chunker = new SentenceChunker({ requireNextSentence: true });
      const unoffered = forChunker.slice(prefixToMatch.length).trimStart();
      emitted =
        unoffered || silent
          ? block.chunker.push(unoffered, { requireNextSentence: !silent })
          : [];
    }
    block.pushedClean = forChunker;
    if (complete) {
      emitted.push(...block.chunker.flush());
      block.closed = true;
    }
    block.lastRawContent = rawContent;
    block.lastComplete = complete;

    if (emitted.length === 0) {
      const shouldClose = complete && !silent && block.hasOpenGroup;
      if (complete) block.hasOpenGroup = false;
      return shouldClose
        ? { text: '', closesBlock: true, newlyDiverged: false }
        : NO_ADVANCE;
    }

    const chunkText = recordOffered(block, emitted);
    const consumedEnd = Math.max(
      0,
      forChunker.length - block.chunker.bufferedLength,
    );
    block.consumedSourceClean = forChunker.slice(0, consumedEnd).trimEnd();
    block.hasOpenGroup = !complete && (block.hasOpenGroup || !silent);
    return { text: chunkText, closesBlock: complete, newlyDiverged: false };
  }

  private recoverDivergedAtClose(
    block: BlockState,
    finalClean: string,
    silent: boolean,
    newlyDiverged: boolean,
  ): { text: string | null; closesBlock: boolean; newlyDiverged: boolean } {
    block.closed = true;
    const tail = sentencesAfterLastMatch(
      splitSentences(finalClean),
      block.offeredSentences,
    );
    const hadOpenGroup = block.hasOpenGroup;
    block.hasOpenGroup = false;
    if (tail.length > 0) {
      return {
        text: recordOffered(block, tail),
        closesBlock: true,
        newlyDiverged,
      };
    }
    if (!silent && hadOpenGroup) {
      return { text: '', closesBlock: true, newlyDiverged };
    }
    return { text: null, closesBlock: false, newlyDiverged };
  }

  private matchingMessageForReply(
    turn: TurnEntry,
    assistantText: string,
    cleanedAuthored: readonly string[],
  ): MessageState | null {
    // Only the final message with text can correspond to `assistantText`.
    let lastWithText: MessageState | null = null;
    for (let i = turn.messageOrder.length - 1; i >= 0; i--) {
      const msg = turn.messages.get(turn.messageOrder[i]);
      if (msg?.hasText) {
        lastWithText = msg;
        break;
      }
    }
    if (!lastWithText || lastWithText.blocks.length === 0) return null;

    let anyDiverged = false;
    for (let i = 0; i < lastWithText.blocks.length; i++) {
      const block = lastWithText.blocks[i];
      const finalClean = cleanedAuthored[i];
      if (finalClean === undefined) {
        if (block.lastComplete) return null;
        continue;
      }
      if (block.diverged) {
        anyDiverged = true;
        continue;
      }
      if (block.lastComplete) {
        if (cleanSpokenChunk(block.lastRawContent) !== finalClean) return null;
        continue;
      }
      const prefix = block.consumedSourceClean || block.offeredClean;
      if (prefix && !matchesPrefix(finalClean, prefix)) return null;
    }

    if (!anyDiverged) {
      // Match voiceReplySource's blank-block filtering and trim outer whitespace
      // so leading newlines or empty/whitespace-only blocks do not mismatch.
      const nonBlankPrefix = [...lastWithText.textByBlockIndex.entries()]
        .filter(([, content]) => content.trim().length > 0)
        .sort(([a], [b]) => a - b)
        .map(([, content]) => content)
        .join('\n\n')
        .trim();
      if (nonBlankPrefix && !assistantText.trim().startsWith(nonBlankPrefix)) {
        // Check if only an unclosed tail comment/fence changed vs different non-spoken text.
        const lastBlock = lastWithText.blocks.at(-1);
        if (lastBlock?.lastComplete) return null;
      }
    }

    return lastWithText;
  }
}
