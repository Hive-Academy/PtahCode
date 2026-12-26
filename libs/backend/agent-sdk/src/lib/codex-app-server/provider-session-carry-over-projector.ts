import type { FlatStreamEventUnion } from '@ptah-extension/shared';
import type {
  CarryOverTranscript,
  CarryOverTurn,
} from '../helpers/history/history.types';
import { toolLine } from './codex-carry-over-projector';

/** Most replay events one carry-over projects; only the newest ones are read. */
export const PROVIDER_SESSION_CARRY_OVER_MAX_EVENTS = 200_000;

/**
 * How the provider-session history read marks turns it dropped: a whole
 * message of its own for dropped turns, or one delta inside a turn that was
 * too large. The ids decide. The text alone counts only as a complete delta,
 * because an assistant can write it itself.
 */
export const PROVIDER_HISTORY_GAP = {
  messageIdPrefix: 'provider-history-gap:',
  deltaIdSuffix: ':truncated',
  text: '\u2026 [Provider history truncated]',
} as const;

/**
 * The Pi replay's own notices that it dropped older messages or a damaged
 * last entry; not conversation.
 */
const PI_NOTICE_MESSAGE_IDS: ReadonlySet<string> = new Set(['pi/omitted', 'pi/damaged']);
/** An ACP replay turn number: a replay that lost its oldest turns starts past 1. */
const ACP_REPLAY_TURN = /:replay:(\d+):/;

function marksHistoryGap(event: FlatStreamEventUnion): boolean {
  if (event.messageId?.startsWith(PROVIDER_HISTORY_GAP.messageIdPrefix)) return true;
  return (
    event.eventType === 'text_delta' &&
    (event.id?.endsWith(PROVIDER_HISTORY_GAP.deltaIdSuffix) ||
      event.delta.trim() === PROVIDER_HISTORY_GAP.text)
  );
}

/** Longest start of a cut line that can be a secret without its name. */
const CUT_START_CHARS = 256;

/**
 * The last `room` characters without the line the cut went through: it can
 * hold the value of a secret whose name is gone, which no redaction finds.
 * A line that takes up most of the tail loses only its start.
 */
function tailOf(text: string, room: number): string {
  const tail = text.slice(-room);
  const half = Math.floor(tail.length / 2);
  const lineBreak = tail.indexOf('\n');
  if (lineBreak >= 0 && lineBreak < half) return tail.slice(lineBreak + 1).trim();
  const rest = tail.slice(Math.min(CUT_START_CHARS, half));
  // Not inside a word, unless the rest is one word; never on half a character.
  const space = rest.search(/\s/);
  return rest
    .slice(space >= 0 && space < rest.length / 2 ? space : 0)
    .replace(/^[\uDC00-\uDFFF]/, '')
    .trim();
}

interface OpenTurn {
  readonly role: CarryOverTurn['role'];
  readonly parts: string[];
  /** Text of one block arrives in chunks: they join without a separator. */
  block: string | undefined;
}

/**
 * Projects a provider session's replay events to the carry-over transcript
 * shape: at most the newest `maxChars` characters of prose.
 *
 * As for a Codex tail, only prose and the names of tools are read. Reasoning,
 * tool inputs and outputs, and subagent messages are never touched. Every
 * other event type, one this version does not know included, is skipped, so a
 * compaction or status event leaves the prose on both sides in place. A gap
 * marker ({@link PROVIDER_HISTORY_GAP}) is dropped too, but it makes the
 * history incomplete and keeps the turns on its two sides apart.
 */
export function projectProviderSessionCarryOverTranscript(
  events: readonly FlatStreamEventUnion[],
  maxChars: number,
): CarryOverTranscript {
  const open: OpenTurn[] = [];
  const roles = new Map<string, CarryOverTurn['role']>();
  const namedTools = new Set<string>();
  let coversWholeHistory =
    events.length <= PROVIDER_SESSION_CARRY_OVER_MAX_EVENTS;

  let afterGap = false;

  const add = (role: CarryOverTurn['role'], text: string, block?: string) => {
    if (!text) return;
    const last = open[open.length - 1];
    if (!last || last.role !== role || afterGap) {
      afterGap = false;
      open.push({ role, parts: [text], block });
      return;
    }
    if (block === undefined || last.block !== block) last.parts.push('\n\n');
    last.parts.push(text);
    last.block = block;
  };

  for (const event of events.slice(-PROVIDER_SESSION_CARRY_OVER_MAX_EVENTS)) {
    if (marksHistoryGap(event)) {
      coversWholeHistory = false;
      afterGap = true;
      continue;
    }
    if (event.parentToolUseId) continue;
    if (event.messageId && PI_NOTICE_MESSAGE_IDS.has(event.messageId)) {
      coversWholeHistory = false;
      continue;
    }
    switch (event.eventType) {
      case 'message_start':
        // A chat starts with the user's turn, and ACP numbers replayed turns
        // from 1. Any other start means the replay dropped its oldest events.
        if (
          roles.size === 0 &&
          (event.role !== 'user' ||
            Number(ACP_REPLAY_TURN.exec(event.messageId)?.[1] ?? 1) > 1)
        )
          coversWholeHistory = false;
        roles.set(event.messageId, event.role);
        if (event.imageCount) add(event.role, '[image omitted]');
        break;
      case 'text_delta': {
        const role = roles.get(event.messageId);
        if (role)
          add(role, event.delta, `${event.messageId}#${event.blockIndex}`);
        // The replay dropped its start: nobody knows who wrote this text.
        else if (event.delta) coversWholeHistory = false;
        break;
      }
      case 'tool_start':
        // An updated tool card repeats its start event.
        if (namedTools.has(event.toolCallId)) break;
        namedTools.add(event.toolCallId);
        add('assistant', toolLine(event.toolName));
        break;
    }
  }

  const turns: CarryOverTurn[] = [];
  let room = Math.max(0, Math.floor(maxChars));
  for (const { role, parts } of open.reverse()) {
    const text = parts.join('').trim();
    if (!text) continue;
    if (text.length > room) {
      coversWholeHistory = false;
      // The newest turn alone passes the bound: keep its end.
      if (turns.length === 0 && room > 0)
        turns.push({ role, text: tailOf(text, room), compactionSummary: false });
      break;
    }
    room -= text.length;
    turns.push({ role, text, compactionSummary: false });
  }
  return {
    turns: turns.reverse(),
    windowCoversWholeHistory: coversWholeHistory,
    startsAtCompactionSummary: false,
  };
}
