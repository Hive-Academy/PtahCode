/**
 * Removes the content of files attached to a chat message from bot-owned
 * curation text (TASK_2026_2696 A6).
 *
 * Defense in depth only: bot curation first excludes every unit that holds
 * the attachment opening (`attachment-exclusion.ts`), so this strip runs on
 * what remains and never decides whether a text is safe to curate.
 *
 * The chat message factory embeds a small attached text file verbatim as
 * `<file path="<path>" size="<bytes>" embedded="true">\n<content>\n</file>`
 * (agent-sdk `AttachmentProcessorService.processTextFile`, fixed attribute
 * order, path not escaped). `size` is the UTF-8 length of `<content>`; an
 * older producer wrote the file's byte count, which differs for a file that
 * is not valid UTF-8 or that changed while it was read. Each such block
 * becomes one neutral marker; its path goes too.
 *
 * Conservative by design: only an opening tag of exactly that shape, followed
 * by a newline, starts a block. A bare `</file>`, a path reference
 * (`<file ... />`) or a typed tag of another shape is ordinary text and is
 * never touched. Images carry no text here (an image block renders to none).
 *
 * Callers strip text before it is truncated or stored. A block without its
 * closing tag (a typed tag, or text cut before the tag closed) is bounded: by
 * its `size` when the text holds that many bytes, otherwise by the next
 * message, observation row or section the transcript formats write
 * (`USER: ` / `ASSISTANT: `, `- [kind]`, `# `) or the next block. Later
 * messages and rows are kept.
 */

import { CHAT_TURN_ATTACHMENT_LIMITS } from '@ptah-extension/shared';

export const ATTACHED_FILE_MARKER = '[attached file]';

/**
 * The factory's opening tag. The path is matched lazily up to the trailing
 * `" size="N" embedded="true">`, so a quote, `>` or line break in a file name
 * is part of the path, not the end of the tag. The path is at most the chat
 * turn's file path length, which bounds the search from each opening prefix.
 * It never spans another `<file path="`, so a literal one earlier in the text
 * keeps the text after it.
 */
const EMBEDDED_FILE_OPEN = new RegExp(
  `<file path="(?:(?!<file path=")[\\s\\S]){0,${CHAT_TURN_ATTACHMENT_LIMITS.maxFilePathLength}}?" size="(\\d{1,9})" embedded="true">\\n`,
  'g',
);
const BODY_CLOSE = '\n</file>';
/** What a UTF-8 decode writes for a byte sequence that is not valid UTF-8. */
const DECODE_REPLACEMENT = '\uFFFD';
/**
 * Where a message, observation row or section starts in the curation formats:
 * `SdkTranscriptReaderAdapter` (`USER: ` / `ASSISTANT: ` records) and the
 * trigger's `composeTranscript` (`- [kind]` rows, `# ` sections).
 */
export const UNIT_BOUNDARY =
  /\n\n(?:USER|ASSISTANT): |\n\n# |\n- \[(?:user|assistant|tool|failure|read|commit)\]/g;

/** UTF-8 bytes and U+FFFD characters of the text before an offset. */
interface Tally {
  bytes: number;
  replaced: number;
}

/** A `\n</file>` in the text, with the tally before it. */
interface Close extends Tally {
  at: number;
}

export function stripEmbeddedAttachments(text: string): string {
  const open = new RegExp(EMBEDDED_FILE_OPEN);
  let match = open.exec(text);
  if (match === null) return text;
  const closes = closingTags(text);
  const tally = new TextTally(text);
  const parts: string[] = [];
  let cursor = 0;
  while (match !== null) {
    const bodyStart = match.index + match[0].length;
    const block = { bodyStart, size: Number(match[1]), ...tally.at(bodyStart) };
    const end = blockEnd(text, block, closes, open);
    parts.push(text.slice(cursor, match.index), ATTACHED_FILE_MARKER);
    cursor = end;
    open.lastIndex = end;
    match = open.exec(text);
  }
  parts.push(text.slice(cursor));
  return parts.join('');
}

/**
 * End offset of a block whose content starts at `bodyStart`.
 *
 * The producer writes `size` bytes of UTF-8 content, then `\n</file>`. A
 * closing tag exactly `size` bytes on ends the block, so a closing tag inside
 * the content leaks nothing and the text after the block is kept, whatever
 * the content holds.
 *
 * Without that tag, content that holds U+FFFD may come from an older
 * producer that wrote the file's byte count: each U+FFFD (3 bytes) stands for
 * 1 to 3 of the file's bytes, so that count fits a range of tags, and the
 * last one wins (fail closed). Such a block ends early only when an inner
 * `\n</file>` falls exactly at the file's byte count, which is a coincidence.
 *
 * A size that fits no closing tag (the file changed while it was read, a
 * typed tag, or text cut short) cannot place the end. The block then ends at
 * the last closing tag before the next message, row or section, also failing
 * closed against a closing line inside the content; content that holds
 * U+FFFD may hold boundary-like lines (a markdown `# ` heading), so for it
 * only the next block limits that search. Without a closing tag the block is
 * not complete: it ends after `size` bytes, or at the limit when the text
 * holds fewer.
 */
function blockEnd(
  text: string,
  block: Tally & { bodyStart: number; size: number },
  closes: readonly Close[],
  open: RegExp,
): number {
  const { bodyStart, size } = block;
  const first = partition(closes, 0, (c) => c.at < bodyStart);
  // Byte offsets of the closing tags only grow, so at most one is exact.
  const exact = partition(closes, first, (c) => c.bytes - block.bytes < size);
  if (exact < closes.length && closes[exact].bytes - block.bytes === size) {
    return closes[exact].at + BODY_CLOSE.length;
  }
  const fits = partition(
    closes,
    first,
    (c) => fewestBytes(c) - fewestBytes(block) <= size,
  );
  if (fits > first && closes[fits - 1].bytes - block.bytes >= size) {
    return closes[fits - 1].at + BODY_CLOSE.length;
  }

  // `bodyStart - 1` is the newline after the opening tag, so `>\n</file>`
  // closes an empty block too.
  const lastCloseBefore = (limit: number): number => {
    const index = partition(closes, 0, (c) => c.at < limit) - 1;
    return index >= 0 && closes[index].at >= bodyStart - 1
      ? closes[index].at
      : -1;
  };
  const nextBlock = nextIndex(open, text, bodyStart);
  const close = lastCloseBefore(nextBlock);
  const body = text.slice(bodyStart, close === -1 ? nextBlock : close);
  if (body.includes(DECODE_REPLACEMENT)) {
    return close === -1 ? nextBlock : close + BODY_CLOSE.length;
  }
  const unit = text.slice(bodyStart, nextBlock).search(UNIT_BOUNDARY);
  const limit = unit === -1 ? nextBlock : bodyStart + unit;
  const unitClose = lastCloseBefore(limit);
  if (unitClose !== -1) return unitClose + BODY_CLOSE.length;
  return endAfterBytes(text, bodyStart, size, limit) ?? limit;
}

/**
 * The fewest file bytes that decode to the text before this point: each
 * U+FFFD (3 bytes) may stand for a single byte. Never decreases.
 */
function fewestBytes(tally: Tally): number {
  return tally.bytes - 2 * tally.replaced;
}

/**
 * First index at or after `from` where `holds` is false. `holds` is true for
 * every close before that index and false for every one after it.
 */
function partition(
  closes: readonly Close[],
  from: number,
  holds: (close: Close) => boolean,
): number {
  let low = from;
  let high = closes.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (holds(closes[mid])) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Every closing tag in the text, in order, with its tally (one pass). */
function closingTags(text: string): Close[] {
  const tally = new TextTally(text);
  const closes: Close[] = [];
  for (
    let at = text.indexOf(BODY_CLOSE);
    at !== -1;
    at = text.indexOf(BODY_CLOSE, at + 1)
  ) {
    closes.push({ at, ...tally.at(at) });
  }
  return closes;
}

/** Counts the text from its start; each call moves forward only. */
class TextTally {
  private index = 0;
  private bytes = 0;
  private replaced = 0;

  constructor(private readonly text: string) {}

  at(offset: number): Tally {
    while (this.index < offset) {
      const codePoint = this.text.codePointAt(this.index) as number;
      this.bytes += utf8Length(codePoint);
      if (codePoint === 0xfffd) this.replaced += 1;
      this.index += codePoint > 0xffff ? 2 : 1;
    }
    return { bytes: this.bytes, replaced: this.replaced };
  }
}

/** Start of the next match of a global pattern at or after `from`. */
function nextIndex(pattern: RegExp, text: string, from: number): number {
  const probe = new RegExp(pattern);
  probe.lastIndex = from;
  return probe.exec(text)?.index ?? text.length;
}

/** Offset after `size` UTF-8 bytes from `start`, or `null` past `limit`. */
function endAfterBytes(
  text: string,
  start: number,
  size: number,
  limit: number,
): number | null {
  let bytes = 0;
  let i = start;
  while (bytes < size && i < limit) {
    const codePoint = text.codePointAt(i) as number;
    bytes += utf8Length(codePoint);
    i += codePoint > 0xffff ? 2 : 1;
  }
  return bytes === size ? i : null;
}

function utf8Length(codePoint: number): number {
  if (codePoint < 0x80) return 1;
  if (codePoint < 0x800) return 2;
  return codePoint < 0x10000 ? 3 : 4;
}
