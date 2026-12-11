import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { ReconciliationCursor } from '../usage-reconciliation.service';

/** A JSONL line with no usable content past this size is discarded (as `codex-rollout-usage.reader.ts`). */
export const MAX_JSONL_LINE_BYTES = 1024 * 1024;
const READ_SIZE = 256 * 1024;
const HEAD_BYTES = 4096;
/** Bytes before a cursor offset that its fingerprint covers. */
const WINDOW_BYTES = 4096;
const NEWLINE = 0x0a;

/** One complete line and the absolute byte offset in the file where it starts. */
export interface JsonlLine {
  line: string;
  offset: number;
}

export interface JsonlChunk {
  /** Complete, non-blank lines in file order, without the line terminator. */
  lines: readonly JsonlLine[];
  /** Fingerprint of the file at `nextOffset`; store it with that offset as the cursor. */
  fingerprint: string;
  /** Fingerprint of the file at `startOffset`; store it to keep the cursor where this read began. */
  startFingerprint: string;
  size: number;
  mtimeMs: number;
  /** Where this read began: the cursor offset, or 0 after a reset. */
  startOffset: number;
  /** Offset just past the last consumed line; the next read starts here. */
  nextOffset: number;
  /** Bytes this call read from `startOffset`, unconsumed lines included. A reset re-read costs its full span. */
  readBytes: number;
  /**
   * True while bytes past the read remain: the read stopped at the budget, or a
   * trailing unterminated line stays unread. Lines left unconsumed by `consume` do not count.
   */
  more: boolean;
  /** Lines discarded because they exceeded `MAX_JSONL_LINE_BYTES`. */
  oversized: number;
}

export type JsonlCursorPosition = Pick<ReconciliationCursor, 'sourcePath' | 'fingerprint' | 'byteOffset'>;

/**
 * Picks how many leading lines of a read to consume. `nextOffset` then stops at
 * the first unconsumed line, and `fingerprint` is taken there while the file is
 * still open, so the stored cursor and its fingerprint describe the same bytes.
 * `startOffset` differs from the cursor's offset when the read restarted at 0.
 */
export type JsonlConsume = (lines: readonly JsonlLine[], read: { more: boolean; mtimeMs: number; startOffset: number }) => number;

/**
 * Reads the complete lines of an append-only JSONL file from a byte cursor.
 *
 * The read restarts at 0 when the cursor belongs to another path, the offset is
 * past the end (the file was truncated) or the fingerprint at the offset changed
 * (the file was rewritten). The fingerprint covers the first line and the 4 KiB
 * that end at the offset, so a rewrite that keeps the first line but changes the
 * bytes just before the cursor is also caught. It reads about `budgetBytes`; the
 * line that crosses the budget is finished so every call makes progress, which
 * bounds one call by `max(budgetBytes, MAX_JSONL_LINE_BYTES)`.
 */
export async function readJsonlChunk(
  file: string,
  cursor: JsonlCursorPosition | null,
  budgetBytes: number,
  consume?: JsonlConsume,
): Promise<JsonlChunk> {
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Not a regular file');
    const size = stat.size;
    const mtimeMs = Math.floor(stat.mtimeMs);
    const head = await firstLineHash(handle, size);
    const resume = cursor !== null && cursor.sourcePath === file && cursor.byteOffset <= size &&
      cursor.fingerprint === await fingerprintAt(handle, head, cursor.byteOffset);
    const startOffset = resume ? cursor.byteOffset : 0;
    const startFingerprint = resume ? cursor.fingerprint : await fingerprintAt(handle, head, 0);
    const read = await readLines(handle, startOffset, size, Math.max(1, budgetBytes));
    const more = read.nextOffset < size;
    let lines: readonly JsonlLine[] = read.lines;
    let nextOffset = read.nextOffset;
    if (consume) {
      const kept = Math.max(0, Math.min(lines.length, Math.floor(consume(lines, { more, mtimeMs, startOffset }))));
      if (kept < lines.length) {
        nextOffset = lines[kept].offset;
        lines = lines.slice(0, kept);
      }
    }
    const fingerprint = nextOffset === startOffset ? startFingerprint : await fingerprintAt(handle, head, nextOffset);
    return {
      lines,
      fingerprint,
      startFingerprint,
      size,
      mtimeMs,
      startOffset,
      nextOffset,
      readBytes: read.nextOffset - startOffset,
      more,
      oversized: read.oversized,
    };
  } finally {
    await handle.close();
  }
}

/** sha256 (32 hex chars) of the first line, capped at the first 4 KiB. */
async function firstLineHash(handle: FileHandle, size: number): Promise<string> {
  const bytes = await readRange(handle, 0, Math.min(HEAD_BYTES, size));
  const end = bytes.indexOf(NEWLINE);
  return createHash('sha256').update(end < 0 ? bytes : bytes.subarray(0, end)).digest('hex').slice(0, 32);
}

/** `<first-line hash>:<sha1 of the 4 KiB ending at offset>`. */
async function fingerprintAt(handle: FileHandle, head: string, offset: number): Promise<string> {
  const from = Math.max(0, offset - WINDOW_BYTES);
  const window = await readRange(handle, from, offset - from);
  return `${head}:${createHash('sha1').update(window).digest('hex')}`;
}

async function readRange(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

async function followsNewline(handle: FileHandle, offset: number): Promise<boolean> {
  const byte = Buffer.alloc(1);
  const { bytesRead } = await handle.read(byte, 0, 1, offset - 1);
  return bytesRead === 1 && byte[0] === NEWLINE;
}

async function readLines(handle: FileHandle, startOffset: number, size: number, budgetBytes: number): Promise<{ lines: JsonlLine[]; nextOffset: number; oversized: number }> {
  const decoder = new TextDecoder();
  const lines: JsonlLine[] = [];
  let oversized = 0;
  let nextOffset = startOffset;
  /** Bytes of the line being assembled, starting at `nextOffset`. */
  let pending: Buffer = Buffer.alloc(0);
  /**
   * True while skipping the rest of an oversized line. A consumed line always
   * ends in a newline, so a resume offset that does not follow one sits inside
   * a line an earlier call already discarded.
   */
  let discarding = startOffset > 0 && !(await followsNewline(handle, startOffset));
  let readOffset = startOffset;
  while (readOffset < size) {
    // Past the budget, keep reading only to finish the line that crossed it.
    if (readOffset - startOffset >= budgetBytes && (nextOffset > startOffset || discarding)) break;
    const buffer = Buffer.alloc(Math.min(READ_SIZE, size - readOffset));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, readOffset);
    if (bytesRead === 0) break; // Truncated while reading; the next call re-checks the size.
    const piece = buffer.subarray(0, bytesRead);
    const pieceStart = readOffset;
    readOffset += bytesRead;
    let from = 0;
    for (let newline = piece.indexOf(NEWLINE); newline >= 0; newline = piece.indexOf(NEWLINE, from)) {
      const lineEnd = pieceStart + newline + 1;
      if (discarding) {
        discarding = false;
      } else {
        const bytes = pending.length > 0 ? Buffer.concat([pending, piece.subarray(from, newline)]) : piece.subarray(from, newline);
        const text = decoder.decode(bytes).replace(/\r$/, '');
        if (text.trim().length > 0) lines.push({ line: text, offset: nextOffset });
      }
      pending = Buffer.alloc(0);
      nextOffset = lineEnd;
      from = newline + 1;
      if (lineEnd - startOffset >= budgetBytes) break;
    }
    if (nextOffset - startOffset >= budgetBytes) break;
    if (discarding) {
      nextOffset = readOffset;
      continue;
    }
    pending = Buffer.concat([pending, piece.subarray(from)]);
    if (pending.length >= MAX_JSONL_LINE_BYTES) {
      // An oversized JSONL line has no trustworthy usage; skip to its end.
      oversized++;
      pending = Buffer.alloc(0);
      discarding = true;
      nextOffset = readOffset;
    }
  }
  return { lines, nextOffset, oversized };
}
