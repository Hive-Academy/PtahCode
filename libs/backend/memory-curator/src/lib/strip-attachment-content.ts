/**
 * Removes the content of files attached to a chat message from bot-owned
 * curation text, so a bot pass never stores or curates it (TASK_2026_2696 A6).
 *
 * The chat message factory embeds a small attached text file verbatim as
 * `<file path="<path>" size="<bytes>" embedded="true">\n<content>\n</file>`
 * (agent-sdk `AttachmentProcessorService.processTextFile`, fixed attribute
 * order, path not escaped). Each such block becomes one neutral marker; its
 * path goes too.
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
const UNIT_BOUNDARY =
  /\n\n(?:USER|ASSISTANT): |\n\n# |\n- \[(?:user|assistant|tool|failure|read|commit)\]/g;

export function stripEmbeddedAttachments(text: string): string {
  const open = new RegExp(EMBEDDED_FILE_OPEN);
  const parts: string[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = open.exec(text)) !== null) {
    const bodyStart = match.index + match[0].length;
    const end = blockEnd(text, bodyStart, Number(match[1]), open);
    parts.push(text.slice(cursor, match.index), ATTACHED_FILE_MARKER);
    cursor = end;
    open.lastIndex = end;
  }
  if (cursor === 0) return text;
  parts.push(text.slice(cursor));
  return parts.join('');
}

/**
 * End offset of a block whose content starts at `bodyStart`. The producer
 * writes `size` bytes of UTF-8 content, then `\n</file>`: the byte count is a
 * hint that finds the right closing tag when the content itself contains one.
 * When the hint does not fit, the first closing tag before the next block
 * ends it, and for valid UTF-8 text also only before the next message, row or
 * section. Without one the block is not complete: it ends after `size` bytes,
 * or at that limit when the text holds fewer.
 *
 * A body that holds U+FFFD came from a file that was not valid UTF-8: its
 * `size` cannot be trusted and its own lines may look like boundaries (a
 * markdown `# ` heading), so no boundary limits it. It ends at its closing
 * tag, else at the next block or the end of the text, never early (A6).
 */
function blockEnd(
  text: string,
  bodyStart: number,
  size: number,
  open: RegExp,
): number {
  const hinted = endAfterBytes(text, bodyStart, size);
  if (hinted !== null && text.startsWith(BODY_CLOSE, hinted)) {
    return hinted + BODY_CLOSE.length;
  }
  const nextBlock = nextIndex(open, text, bodyStart);
  // `bodyStart - 1` is the newline after the opening tag: an empty file is
  // written as `>\n\n</file>`.
  const found = text.indexOf(BODY_CLOSE, bodyStart - 1);
  const close = found !== -1 && found < nextBlock ? found : -1;
  const bodyEnd = close === -1 ? nextBlock : close;
  if (text.slice(bodyStart, bodyEnd).includes(DECODE_REPLACEMENT)) {
    return close === -1 ? nextBlock : close + BODY_CLOSE.length;
  }
  const limit = Math.min(nextIndex(UNIT_BOUNDARY, text, bodyStart), nextBlock);
  if (close !== -1 && close < limit) return close + BODY_CLOSE.length;
  return hinted === null ? limit : Math.min(hinted, limit);
}

/** Start of the next match of a global pattern at or after `from`. */
function nextIndex(pattern: RegExp, text: string, from: number): number {
  const probe = new RegExp(pattern);
  probe.lastIndex = from;
  return probe.exec(text)?.index ?? text.length;
}

/** Offset after `size` UTF-8 bytes from `start`, or `null` past the end. */
function endAfterBytes(
  text: string,
  start: number,
  size: number,
): number | null {
  let bytes = 0;
  let i = start;
  while (bytes < size && i < text.length) {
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
