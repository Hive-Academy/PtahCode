import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { ReconciliationCursor } from '../usage-reconciliation.service';

/** A JSONL line with no usable content past this size is discarded (as `codex-rollout-usage.reader.ts`). */
export const MAX_JSONL_LINE_BYTES = 1024 * 1024;
const READ_SIZE = 256 * 1024;
const HEAD_BYTES = 4096;
const NEWLINE = 0x0a;

/** One complete line and the absolute byte offset in the file where it starts. */
export interface JsonlLine {
  line: string;
  offset: number;
}

export interface JsonlChunk {
  /** Complete, non-blank lines in file order, without the line terminator. */
  lines: readonly JsonlLine[];
  /** sha256 (32 hex chars) of the first line, capped at the first 4 KiB. */
  fingerprint: string;
  size: number;
  mtimeMs: number;
  /** Where this read began: the cursor offset, or 0 after a reset. */
  startOffset: number;
  /** Offset just past the last consumed line; the next read starts here. */
  nextOffset: number;
  /** True while bytes past `nextOffset` remain (a trailing unterminated line stays unread). */
  more: boolean;
  /** Lines discarded because they exceeded `MAX_JSONL_LINE_BYTES`. */
  oversized: number;
}

export type JsonlCursorPosition = Pick<ReconciliationCursor, 'sourcePath' | 'fingerprint' | 'byteOffset'>;

/**
 * Reads the complete lines of an append-only JSONL file from a byte cursor.
 *
 * The read restarts at 0 when the cursor belongs to another path, the first
 * line's fingerprint changed (the file was rewritten) or the offset is past
 * the end (the file was truncated). It reads about `budgetBytes`; the line
 * that crosses the budget is finished so every call makes progress, which
 * bounds one call by `max(budgetBytes, MAX_JSONL_LINE_BYTES)`.
 */
export async function readJsonlChunk(file: string, cursor: JsonlCursorPosition | null, budgetBytes: number): Promise<JsonlChunk> {
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Not a regular file');
    const size = stat.size;
    const fingerprint = await firstLineFingerprint(handle, size);
    const startOffset = cursor && cursor.sourcePath === file && cursor.fingerprint === fingerprint && cursor.byteOffset <= size
      ? cursor.byteOffset
      : 0;
    const { lines, nextOffset, oversized } = await readLines(handle, startOffset, size, Math.max(1, budgetBytes));
    return { lines, fingerprint, size, mtimeMs: Math.floor(stat.mtimeMs), startOffset, nextOffset, more: nextOffset < size, oversized };
  } finally {
    await handle.close();
  }
}

async function firstLineFingerprint(handle: FileHandle, size: number): Promise<string> {
  const head = Buffer.alloc(Math.min(HEAD_BYTES, size));
  const { bytesRead } = head.length > 0 ? await handle.read(head, 0, head.length, 0) : { bytesRead: 0 };
  const bytes = head.subarray(0, bytesRead);
  const end = bytes.indexOf(NEWLINE);
  return createHash('sha256').update(end < 0 ? bytes : bytes.subarray(0, end)).digest('hex').slice(0, 32);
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
