/**
 * Joins a provider session's host transcript with the turns the tab shows.
 *
 * A host read of a live session can miss the turns made after its replay, and
 * it can leave a gap where it dropped turns. The tab shows them, so they are
 * put back at their place. A turn the two sides write differently is carried
 * twice: a duplicate is acceptable, a silent loss is not. Pure; it neither
 * reads, logs nor throws.
 */
import { PROVIDER_HISTORY_GAP } from '@ptah-extension/agent-sdk';
import { stripSpokenBlock, type ChatCarryOverParams } from '@ptah-extension/shared';
import type { CarryOverTranscript } from './chat-carry-over-transcript';

type CarryOverTurn = CarryOverTranscript['turns'][number];

/** Most places one visible text is looked for; the newest ones win. */
const MAX_MATCHES_PER_TURN = 1_000;

/** Lines the host projection adds and a tab never shows as prose. */
const HOST_ONLY_LINE = /^\[(?:tool: .*|image omitted)\]$/;

/** What the tab hides from a prompt or an answer; same rule as the renderer's. */
const INJECTED_BLOCK = /<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)/g;

/** Pi's own history notices, which the tab shows as the assistant's words. */
const PI_NOTICES: ReadonlySet<string> = new Set([
  'Earlier messages were omitted from this view.',
  'The last saved entry was damaged and is not shown.',
]);

/** A visible turn found in the host transcript, and the chain up to it. */
interface Link {
  readonly visible: number;
  readonly hostTurn: number;
  readonly end: number;
  readonly previous?: Link;
}

/** The tab's prose as transcript turns, without blank turns and gap notices. */
export function visibleTranscript(
  visibleTurns: ChatCarryOverParams['visibleTurns'],
): CarryOverTranscript {
  return {
    turns: (visibleTurns ?? [])
      .map(({ role, text }) => ({
        role,
        // The tab shows the notice as the assistant's words; they are not.
        text: role === 'assistant' ? text.split(PROVIDER_HISTORY_GAP.text).join('') : text,
        compactionSummary: false,
      }))
      .filter(
        ({ role, text }) =>
          text.trim() && !(role === 'assistant' && PI_NOTICES.has(text.trim())),
      ),
    // A tab can show less than the whole chat, so it never counts as all of it.
    windowCoversWholeHistory: false,
    startsAtCompactionSummary: false,
  };
}

/**
 * The text two copies of one turn share. A user text keeps its lines, so a
 * short one ("continue") matches whole lines only. An assistant text loses
 * all whitespace, because the two sides join its blocks differently. The tab
 * hides injected and spoken blocks, so neither side counts them.
 */
function compareKey({ role, text }: CarryOverTurn): string {
  const lines = stripSpokenBlock(text)
    .replace(INJECTED_BLOCK, '')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line && !HOST_ONLY_LINE.test(line));
  if (lines.length === 0) return '';
  return role === 'user'
    ? `\n${lines.join('\n')}\n`
    : lines.join('').replaceAll(' ', '');
}

/** Finds a text in the host turns of one role, newest place first. */
function hostIndex(turns: readonly CarryOverTurn[]) {
  const keys = turns.map(compareKey);
  const starts: number[] = [];
  let size = 0;
  for (const key of keys) {
    starts.push(size);
    size += key.length + 1;
  }
  return (role: CarryOverTurn['role'], key: string) => {
    const places: { hostTurn: number; start: number }[] = [];
    for (let turn = turns.length - 1; turn >= 0; turn--) {
      if (turns[turn].role !== role) continue;
      let at = keys[turn].lastIndexOf(key);
      while (at >= 0) {
        places.push({ hostTurn: turn, start: starts[turn] + at });
        if (places.length === MAX_MATCHES_PER_TURN) return places;
        at = at > 0 ? keys[turn].lastIndexOf(key, at - 1) : -1;
      }
    }
    return places;
  };
}

/**
 * The longest run of visible turns the host holds in the same order, by
 * visible index. Order makes a repeated text count: the host's one "continue"
 * answers for one visible "continue", and of equal runs the older one wins,
 * so what is left over is the newest.
 */
function alignTurns(
  host: readonly CarryOverTurn[],
  visible: readonly CarryOverTurn[],
): Map<number, Link> {
  const find = hostIndex(host);
  // runs[n]: the run of n + 1 turns that ends earliest in the host text.
  const runs: Link[] = [];
  visible.forEach((turn, index) => {
    const key = compareKey(turn);
    if (!key) return;
    // Neighbouring user lines share one line break.
    const length = turn.role === 'user' ? key.length - 1 : key.length;
    // Newest place first, so one visible turn never follows itself in a run.
    for (const { hostTurn, start } of find(turn.role, key)) {
      let low = 0;
      let high = runs.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (runs[middle].end <= start) low = middle + 1;
        else high = middle;
      }
      const end = start + length;
      if (runs[low] && runs[low].end <= end) continue;
      runs[low] = { visible: index, hostTurn, end, previous: runs[low - 1] };
    }
  });
  const matched = new Map<number, Link>();
  for (let link = runs.at(-1); link; link = link.previous) matched.set(link.visible, link);
  return matched;
}

/**
 * The host transcript with the visible turns it misses put in. It stays as it
 * is, complete or not, when it holds every visible user turn and the answers
 * after them. Any missing turn makes the result an incomplete history.
 */
export function mergeVisibleTurns(
  host: CarryOverTranscript,
  visibleTurns: ChatCarryOverParams['visibleTurns'],
): CarryOverTranscript {
  const visible = visibleTranscript(visibleTurns).turns;
  const matched = alignTurns(host.turns, visible);
  const isUser = (index: number) => visible[index].role === 'user';
  const newestUser = visible.map((turn) => turn.role).lastIndexOf('user');
  const anchored = [...matched.keys()].some(isUser);

  /** Turns to put in before the host turn at the key; the end is `host.turns.length`. */
  const insertions = new Map<number, CarryOverTurn[]>();
  let complete = true;
  const following: (Link | undefined)[] = [];
  let next: Link | undefined;
  for (let index = visible.length - 1; index >= 0; index--) {
    following[index] = next;
    next = matched.get(index) ?? next;
  }

  let before: Link | undefined;
  let userMatched = false;
  visible.forEach((turn, index) => {
    const link = matched.get(index);
    if (isUser(index)) userMatched = link !== undefined;
    if (link) {
      before = link;
      return;
    }
    const after = following[index];
    if (!isUser(index) && userMatched && index < newestUser) {
      const answers = host.turns
        .slice((before?.hostTurn ?? -1) + 1, after?.hostTurn)
        .filter(({ role }) => role === 'assistant');
      const hostKey = answers.map(compareKey).join('');
      const key = compareKey(turn);
      // The host words an older answer differently when it holds one at its
      // place. But when it holds only the start of this one, the rest is lost.
      if (answers.length > 0 && (hostKey === key || !key.startsWith(hostKey))) return;
    }
    complete = false;
    // Its place is inside one host turn: the host order stays as it is.
    if (after && after.hostTurn === before?.hostTurn) return;
    const place = anchored && after ? after.hostTurn : host.turns.length;
    insertions.set(place, [...(insertions.get(place) ?? []), turn]);
  });
  if (complete) return host;

  if (!anchored) insertions.set(host.turns.length, [...visible]);
  return {
    ...host,
    turns: [...host.turns, undefined].flatMap((turn, index) => [
      ...(insertions.get(index) ?? []),
      ...(turn ? [turn] : []),
    ]),
    windowCoversWholeHistory: false,
  };
}
