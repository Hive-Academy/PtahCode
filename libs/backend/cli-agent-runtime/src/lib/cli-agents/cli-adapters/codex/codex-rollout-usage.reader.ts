/**
 * Codex rollout usage reader (TASK_2026_597, component 14).
 *
 * Codex writes one rollout per thread under
 * `<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<local timestamp>-<thread id>.jsonl`.
 * A resumed thread appends to the file it started in, so the file stays under
 * the date directory of its FIRST turn. The resume gate needs one figure from
 * it: the input size of the thread's most recent request, which is
 * `event_msg` / `token_count` → `info.last_token_usage.input_tokens` on the last
 * such record. Field names match the M reader
 * (`scripts/agent-usage/codex-rollout.reader.ts`).
 *
 * Never the `turn.completed` usage the adapter streams: that is the SUM of
 * every request in a turn, so a ten-request turn reads as ten times the
 * context it actually holds.
 *
 * Read-only, and read from the file tail: the last `token_count` is near the
 * end, and a long thread's rollout runs to tens of megabytes.
 */

import { open, readdir, stat } from 'fs/promises';
import type { Dirent } from 'node:fs';
import { join } from 'path';
import { basename } from 'path';
import { isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { codexHomeDir } from '@ptah-extension/harness-sync';
import {
  isUsageSentinelModelId,
  type AgentUsageDatum,
} from '@ptah-extension/shared';
import type {
  IFileSystemProvider,
  SessionUsageContribution,
} from '@ptah-extension/platform-core';
import type {
  UsageCollector,
  UsageSourceCursor,
} from '@ptah-extension/agent-sdk';

/** What the gate reads from one rollout. */
export interface CodexRolloutUsage {
  /** Absolute path of the rollout file that was read. */
  readonly file: string;
  /** `info.last_token_usage.input_tokens` of the last `token_count` record. */
  readonly lastRequestInputTokens: number;
  /** Most recent request context, separate from cumulative turn usage. */
  readonly requestContext?: AgentUsageDatum;
  /** The file's modification time: the thread's last write. */
  readonly modifiedAtMs: number;
}

export interface CodexRolloutUsageOptions {
  /** Overrides `<codexHomeDir()>/sessions`. Specs only. */
  readonly sessionsDir?: string;
}

/**
 * Tail windows tried in order. Most threads end with a `token_count` inside the
 * first window; a turn whose final record is a very large tool output needs a
 * wider one. The last window bounds the read on a pathological file.
 */
const TAIL_WINDOWS_BYTES = [64 * 1024, 1024 * 1024, 16 * 1024 * 1024] as const;

/** Codex thread ids are UUIDs; anything else cannot name a rollout. */
const THREAD_ID_RE = /^[A-Za-z0-9-]+$/;

/** A `YYYY`, `MM` or `DD` directory name. */
const DATE_DIR_RE = /^\d+$/;
const ROLLOUT_RE =
  /^rollout-.*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
const MAX_RANGE = 256 * 1024;
const MAX_PARTIAL_LINE = 1024 * 1024;
/** Current Codex versions write a `session_meta` line of about 20-30 KB. */
const FIRST_LINE_CHUNK = 64 * 1024;
/** Prefix of the first line that the stored cursor fingerprints cover. */
const FINGERPRINT_BYTES = 4096;
/** Bytes just before a remembered offset that must be unchanged for its state to apply. */
const TAIL_CHECK_BYTES = 4096;
const number = z.number().finite().nonnegative();
const totalsSchema = z.object({
  input_tokens: number,
  cached_input_tokens: number.optional(),
  cache_write_input_tokens: number.optional(),
  output_tokens: number,
});
const replayRecordSchema = z.object({
  type: z.string(),
  timestamp: z.string().optional(),
  payload: z
    .object({
      type: z.string().optional(),
      id: z.string().optional(),
      cwd: z.string().optional(),
      model: z.string().nullish(),
      info: z
        .object({ total_token_usage: totalsSchema.optional() })
        .nullable()
        .optional(),
    })
    .optional(),
});
type Totals = z.infer<typeof totalsSchema>;
/** Enough of an unreadable record to reach its `type`, which Codex writes before the payload. */
const RECORD_HEAD_BYTES = 1024;
/** The first top-level `type`, after scalar fields only. */
const RECORD_TYPE_RE =
  /^\s*\{(?:\s*"[^"\\]+"\s*:\s*(?:"(?:[^"\\]|\\.)*"|[-+\d.eE]+|true|false|null)\s*,)*?\s*"type"\s*:\s*"([^"\\]*)"/;
/** An unescaped model record, for example one appended to a torn line. */
const MODEL_RECORD_RE = /"type"\s*:\s*"(?:turn_context|session_meta)"/;
/** Resume states kept in memory. Only files that grow while the process runs need one. */
const MAX_RESUME_STATES = 256;

/** What a read needs to know about the records before its offset. */
interface ReplayState {
  readonly totals: Totals | null;
  readonly model: string | null;
  /** The offset is inside an oversized record, so the bytes up to the next newline are its tail. */
  readonly midRecord: boolean;
}

/** A backward search for the replay state, which continues over several calls. */
interface StateScan {
  /** Records from here to the start of the search are examined. */
  end: number;
  /** The part of a record that reaches back beyond `end`. */
  suffix: Uint8Array;
  /** The record that reaches back beyond `end` is oversized. */
  discardLine: boolean;
  totals: Totals | null;
  newer: Totals | null;
  /** Undefined until a record decides it; null once a record withdrew the model. */
  model: string | null | undefined;
  /** Also search for the last reported cache writes. */
  readonly requireWrites: boolean;
  readonly midRecord: boolean;
  done: boolean;
}

/** Where a read ended, and what identifies the file content before that offset. */
interface ResumeState {
  readonly offset: number;
  readonly fingerprint: string;
  readonly ino: number | undefined;
  readonly size: number;
  readonly mtime: number;
  readonly tailHash: string;
  /** Null until the state at the offset is recovered. */
  readonly state: ReplayState | null;
  /** An unfinished recovery of that state. */
  readonly scan: StateScan | null;
  /** The cursor offset from which replaced content was skipped, in case that skip was not committed. */
  readonly skippedFrom?: number;
}

interface FileIdentity {
  readonly ino?: number;
  readonly size: number;
  readonly mtime: number;
}

/** Whether both observations prove two different files. A missing or zero inode proves nothing. */
function isOtherFile(a: FileIdentity, b: FileIdentity): boolean {
  return Boolean(a.ino) && Boolean(b.ino) && a.ino !== b.ino;
}

function startScan(
  offset: number,
  midRecord: boolean,
  requireWrites = false,
): StateScan {
  return {
    end: offset,
    suffix: new Uint8Array(0),
    discardLine: false,
    totals: null,
    newer: null,
    model: undefined,
    requireWrites,
    midRecord,
    done: offset === 0,
  };
}

/** The state a finished scan found. A search for writes that found none proves zero. */
function scannedState(scan: StateScan): ReplayState {
  const writes =
    scan.totals?.cache_write_input_tokens ??
    (scan.requireWrites ? 0 : undefined);
  return {
    totals: scan.totals && {
      ...scan.totals,
      cache_write_input_tokens: writes,
    },
    model: scan.model ?? null,
    midRecord: scan.midRecord,
  };
}

function resetBetween(older: Totals, newer: Totals): boolean {
  return (
    newer.input_tokens < older.input_tokens ||
    newer.output_tokens < older.output_tokens ||
    (newer.cached_input_tokens ?? 0) < (older.cached_input_tokens ?? 0) ||
    (newer.cache_write_input_tokens !== undefined &&
      newer.cache_write_input_tokens < (older.cache_write_input_tokens ?? 0))
  );
}

/** The one Codex sessions tree selected by the current host environment. */
export function selectedCodexUsageRoots(): readonly string[] {
  return [join(codexHomeDir(), 'sessions')];
}

/** Iterate rollout files by date, newest first, using the same directory rules as the gate. */
export async function* listCodexRolloutFiles(
  sessionsDir = selectedCodexUsageRoots()[0],
  startAfter?: string,
): AsyncGenerator<string> {
  for (const year of await dateDirsNewestFirst(sessionsDir)) {
    if (startAfter && year > startAfter) continue;
    for (const month of await dateDirsNewestFirst(year)) {
      if (startAfter && month > startAfter) continue;
      for (const day of await dateDirsNewestFirst(month)) {
        if (startAfter && day > startAfter) continue;
        for (const name of (await listRegularFiles(day)).sort().reverse()) {
          const file = join(day, name);
          if (startAfter && file >= startAfter) continue;
          if (ROLLOUT_RE.test(name)) yield file;
        }
      }
    }
  }
}

/** Bounded, append-safe replay of Codex's cumulative token_count records. */
export class CodexRolloutUsageCollector implements UsageCollector {
  readonly sourceId = 'codex-rollout' as const;
  /** The state each recent read ended in, so the next one does not search backwards for it. */
  private readonly resumeStates = new Map<string, ResumeState>();

  constructor(
    private readonly files: Pick<
      IFileSystemProvider,
      'lstat' | 'readFileRangeNoFollow'
    >,
  ) {}

  async collect(
    file: string,
    cursor: UsageSourceCursor | null,
    budgetBytes: number,
    { accountRef = 'ambient' }: { accountRef?: string } = {},
  ): Promise<{
    events: readonly SessionUsageContribution[];
    next: UsageSourceCursor;
    more: boolean;
    /** Usage in this file is not imported yet, or was skipped because the file was replaced. */
    incomplete?: boolean;
    consumedBytes: number;
  }> {
    const match = ROLLOUT_RE.exec(basename(file));
    if (!match) throw new Error('Invalid Codex rollout filename');
    if (!this.files.readFileRangeNoFollow)
      throw new Error('Bounded range read is unavailable');
    const threadId = match[1].toLowerCase();
    // Only the ledger's original ambient home keeps the unscoped replay keys.
    const prefix = accountRef === 'ambient' ? 'codex' : `codex:${accountRef}`;
    const stat = await this.files.lstat(file);
    const firstLine = await this.firstLine(file, stat.size);
    // Hash only the prefix. A wider hash would invalidate every stored cursor and replay its file.
    const fingerprint = createHash('sha256')
      .update(firstLine.bytes.subarray(0, FINGERPRINT_BYTES))
      .digest('hex')
      .slice(0, 32);
    const meta = firstLine.complete
      ? parseReplayLine(new TextDecoder().decode(firstLine.bytes))
      : null;
    // An unfinished or unreadable first line can name another thread, so it proves no ownership.
    const nativeMatch =
      meta !== null &&
      (meta.type !== 'session_meta' ||
        !meta.payload?.id ||
        meta.payload.id.toLowerCase() === threadId);
    const worktreePath =
      meta?.type === 'session_meta' &&
      meta.payload?.cwd &&
      isAbsolute(meta.payload.cwd)
        ? meta.payload.cwd
        : null;
    const limit = Math.min(Math.max(1, budgetBytes), 1024 * 1024);
    const cursorAt = (byteOffset: number, lastEventKey?: string) => ({
      sourceId: this.sourceId,
      sourcePath: file,
      fingerprint,
      mtimeMs: Math.floor(stat.mtime),
      byteOffset,
      lastEventKey: lastEventKey ?? cursor?.lastEventKey ?? null,
    });
    const remember = async (
      at: number,
      before: Uint8Array,
      state: ReplayState | null,
      scan: StateScan | null = null,
      skippedFrom?: number,
    ) => {
      await this.assertUnchanged(file, stat);
      this.rememberState(file, {
        offset: at,
        fingerprint,
        ino: stat.ino,
        size: stat.size,
        mtime: stat.mtime,
        tailHash: hash(before),
        state,
        scan,
        skippedFrom,
      });
    };

    let offset = cursor?.sourcePath === file ? cursor.byteOffset : 0;
    let replaced =
      offset > 0 && (cursor?.fingerprint !== fingerprint || offset > stat.size);
    let resume: ResumeState | undefined;
    let tail: Uint8Array = new Uint8Array(0);
    if (offset > 0 && !replaced) {
      const known = this.resumeStates.get(file);
      if (known?.offset === offset && known.fingerprint === fingerprint)
        resume = known;
      if (resume || offset < stat.size)
        tail = await this.tailBefore(file, offset);
      replaced = resume
        ? isOtherFile(resume, stat) || resume.tailHash !== hash(tail)
        : known?.skippedFrom === offset && known.fingerprint === fingerprint;
    }
    if (replaced) {
      // The ledger holds usage from other content at this path. Its keys are byte offsets, so a
      // replay would count moved records twice and drop changed ones. Skip the present content;
      // the next call takes it as the baseline for later records.
      const end = await this.recordStart(file, stat.size);
      await remember(
        end.offset,
        await this.tailBefore(file, end.offset),
        null,
        null,
        offset,
      );
      return {
        events: [],
        next: cursorAt(end.offset),
        more: false,
        incomplete: true,
        consumedBytes: end.readBytes,
      };
    }

    // An unchanged file has nothing to attribute, so it needs no state.
    const hasUnread = offset < stat.size;
    let previous: ReplayState | null = null;
    let recoveredBytes = 0;
    if (offset > 0 && hasUnread) {
      const sameInode = Boolean(resume?.ino) && resume?.ino === stat.ino;
      const untouched =
        resume?.size === stat.size && resume.mtime === stat.mtime;
      if (resume?.state && sameInode) {
        previous = resume.state;
      } else {
        let scan: StateScan;
        if (resume?.scan && (sameInode || untouched)) {
          scan = { ...resume.scan };
        } else {
          let midRecord = false;
          if (tail.at(-1) !== 10) {
            // Only an oversized record is read in parts. Any other record starts again.
            const start = await this.recordStart(file, offset);
            recoveredBytes += start.readBytes;
            midRecord = start.offset === offset;
            if (!midRecord) {
              offset = start.offset;
              tail = await this.tailBefore(file, offset);
            }
          }
          scan = startScan(offset, midRecord);
        }
        recoveredBytes += await this.scanBack(file, scan, limit);
        if (!scan.done) {
          await remember(offset, tail, null, scan);
          return {
            events: [],
            next: cursorAt(offset),
            more: false,
            incomplete: true,
            consumedBytes: recoveredBytes,
          };
        }
        previous = scannedState(scan);
      }
    }
    const originalOffset = offset;
    const originalTail = tail;
    let totals = previous?.totals ?? null;
    let model = previous?.model ?? null;
    const events: SessionUsageContribution[] = [];
    const decoder = new TextDecoder();
    const started = Date.now();
    let readOffset = offset;
    let pending = new Uint8Array(0);
    let discardLine = previous?.midRecord ?? false;
    let readBytes = 0;
    // The budget and the time slice end a call only after the cursor advanced, so a record
    // longer than the budget is still read; MAX_PARTIAL_LINE bounds that overrun.
    while (
      readOffset < stat.size &&
      (offset === originalOffset ||
        (readBytes < limit && Date.now() - started < 20))
    ) {
      const room = readBytes < limit ? limit - readBytes : MAX_RANGE;
      const chunk = await this.files.readFileRangeNoFollow(
        file,
        readOffset,
        Math.min(MAX_RANGE, stat.size - readOffset, room),
      );
      if (chunk.bytes.length === 0) break;
      readOffset += chunk.bytes.length;
      readBytes += chunk.bytes.length;
      const joined = new Uint8Array(pending.length + chunk.bytes.length);
      joined.set(pending);
      joined.set(chunk.bytes, pending.length);
      const baseOffset = offset;
      let start = 0;
      for (let i = 0; i < joined.length; i++) {
        if (joined[i] !== 10) continue;
        const lineOffset = baseOffset + i + 1;
        if (!discardLine) {
          const line = decoder.decode(joined.subarray(start, i));
          const record = parseReplayLine(line);
          const change = record ? modelChange(record) : unreadableChange(line);
          if (change !== undefined) model = change;
          if (
            record?.type === 'event_msg' &&
            record.payload?.type === 'token_count'
          ) {
            const current = record.payload.info?.total_token_usage;
            if (current) {
              // Most rollouts never report writes. Only search older records
              // when a reported count actually needs an omitted baseline.
              if (
                totals &&
                totals.cache_write_input_tokens === undefined &&
                current.cache_write_input_tokens !== undefined
              ) {
                const scan = startScan(
                  originalOffset,
                  previous?.midRecord ?? false,
                  true,
                );
                recoveredBytes += await this.scanBack(file, scan, limit);
                if (!scan.done) {
                  // Emit nothing: the next call continues the search from the same cursor.
                  await remember(originalOffset, originalTail, null, scan);
                  return {
                    events: [],
                    next: cursorAt(originalOffset),
                    more: false,
                    incomplete: true,
                    consumedBytes: recoveredBytes + readBytes,
                  };
                }
                totals = {
                  ...totals,
                  cache_write_input_tokens:
                    scannedState(scan).totals?.cache_write_input_tokens ?? 0,
                };
              }
              if (totals && resetBetween(totals, current)) totals = null;
              current.cache_write_input_tokens ??= totals
                ? totals.cache_write_input_tokens
                : 0;
              const input = current.input_tokens - (totals?.input_tokens ?? 0);
              const output =
                current.output_tokens - (totals?.output_tokens ?? 0);
              // Gross input bounds both buckets. Clamp reads first, then writes
              // to the remainder, keeping the raw totals for the next delta.
              const cache = Math.min(
                input,
                (current.cached_input_tokens ?? 0) -
                  (totals?.cached_input_tokens ?? 0),
              );
              const cacheWrite = Math.min(
                input - cache,
                (current.cache_write_input_tokens ?? 0) -
                  (totals?.cache_write_input_tokens ?? 0),
              );
              totals = current;
              if (
                input !== 0 ||
                output !== 0 ||
                cache !== 0 ||
                cacheWrite !== 0
              ) {
                const occurredAt = record.timestamp
                  ? Date.parse(record.timestamp)
                  : NaN;
                const eventKey = `${prefix}:${threadId}:0:${lineOffset}`;
                events.push({
                  accountRef,
                  sessionId: threadId,
                  producer: 'transcript-replay',
                  runId: threadId,
                  nativeThreadId: threadId,
                  turnId: null,
                  eventKey,
                  parentSessionId: null,
                  subagentId: null,
                  providerId: 'codex',
                  workspaceKey: worktreePath ?? null,
                  worktreePath,
                  occurredAtMs: Number.isFinite(occurredAt)
                    ? occurredAt
                    : Math.floor(stat.mtime),
                  revision: lineOffset,
                  models: [
                    {
                      modelId: model,
                      inputTokens: input - cache - cacheWrite,
                      // A rollout that reports no cache writes means zero, not unknown: the
                      // valuation filter skips a row whose cache-write count is NULL.
                      outputTokens: output,
                      cacheReadTokens: cache,
                      cacheCreationTokens: cacheWrite,
                      knownCostMicroUsd: null,
                      costAuthority: 'unpriced',
                    },
                  ],
                  totalCostMicroUsd: null,
                  totalCostAuthority: 'unpriced',
                  pricingVersion: null,
                  source: 'replay',
                  missingReason: nativeMatch
                    ? null
                    : 'unmatched-provider-event',
                  billable: nativeMatch,
                  coverageStartMs: null,
                  coverageEndMs: null,
                });
              }
            }
          }
        }
        discardLine = false;
        start = i + 1;
        offset = lineOffset;
      }
      pending = joined.slice(start);
      tail = lastBytes(tail, joined.subarray(0, start));
      if (pending.length >= MAX_PARTIAL_LINE) {
        // An oversized JSONL line has no trustworthy usage.
        if (!discardLine) {
          const head = decoder.decode(pending.subarray(0, RECORD_HEAD_BYTES));
          if (unreadableChange(head) === null) model = null;
        }
        tail = lastBytes(tail, pending);
        pending = new Uint8Array(0);
        discardLine = true;
        offset = readOffset;
      }
      if (Date.now() - started >= 20)
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (hasUnread)
      await remember(offset, tail, { totals, model, midRecord: discardLine });
    else await this.assertUnchanged(file, stat);
    return {
      events,
      next: cursorAt(offset, events.at(-1)?.eventKey),
      more: offset < stat.size,
      consumedBytes: recoveredBytes + readBytes,
    };
  }

  /** Every range read opens the path again, so one call must see one file from start to end. */
  private async assertUnchanged(
    file: string,
    before: FileIdentity,
  ): Promise<void> {
    const after = await this.files.lstat(file);
    if (
      isOtherFile(before, after) ||
      after.size < before.size ||
      (after.size === before.size && after.mtime !== before.mtime)
    )
      throw new Error('File changed');
  }

  private rememberState(file: string, state: ResumeState): void {
    this.resumeStates.delete(file);
    this.resumeStates.set(file, state);
    if (this.resumeStates.size <= MAX_RESUME_STATES) return;
    const oldest = this.resumeStates.keys().next().value;
    if (oldest !== undefined) this.resumeStates.delete(oldest);
  }

  private async tailBefore(file: string, offset: number): Promise<Uint8Array> {
    if (!this.files.readFileRangeNoFollow)
      throw new Error('Bounded range read is unavailable');
    const length = Math.min(offset, TAIL_CHECK_BYTES);
    if (length === 0) return new Uint8Array(0);
    const { bytes } = await this.files.readFileRangeNoFollow(
      file,
      offset - length,
      length,
    );
    return bytes;
  }

  /** The first line without its newline; incomplete when none ends it within the size or the cap. */
  private async firstLine(
    file: string,
    size: number,
  ): Promise<{ bytes: Uint8Array; complete: boolean }> {
    if (!this.files.readFileRangeNoFollow)
      throw new Error('Bounded range read is unavailable');
    const cap = Math.min(size, MAX_PARTIAL_LINE);
    const parts: Uint8Array[] = [];
    let length = 0;
    let complete = false;
    while (!complete && length < cap) {
      const { bytes } = await this.files.readFileRangeNoFollow(
        file,
        length,
        Math.min(FIRST_LINE_CHUNK, cap - length),
      );
      if (bytes.length === 0) break;
      const end = bytes.indexOf(10);
      complete = end >= 0;
      const part = complete ? bytes.subarray(0, end) : bytes;
      parts.push(part);
      length += part.length;
    }
    return { bytes: Buffer.concat(parts, length), complete };
  }

  /** The start of the record that contains `offset`, or `offset` itself inside an oversized one. */
  private async recordStart(
    file: string,
    offset: number,
  ): Promise<{ offset: number; readBytes: number }> {
    if (!this.files.readFileRangeNoFollow)
      throw new Error('Bounded range read is unavailable');
    const floor = Math.max(0, offset - MAX_PARTIAL_LINE);
    let end = offset;
    let length = TAIL_CHECK_BYTES;
    while (end > floor) {
      const start = Math.max(floor, end - length);
      const { bytes } = await this.files.readFileRangeNoFollow(
        file,
        start,
        end - start,
      );
      const newline = bytes.lastIndexOf(10);
      if (newline >= 0)
        return {
          offset: start + newline + 1,
          readBytes: offset - start,
        };
      end = start;
      length = MAX_RANGE;
    }
    return {
      offset: offset < MAX_PARTIAL_LINE ? 0 : offset,
      readBytes: offset - floor,
    };
  }

  /**
   * Search backwards for the cumulative totals and the model in force, for about `budgetBytes`.
   * `scan.done` tells whether both are known or the file start was reached.
   */
  private async scanBack(
    file: string,
    scan: StateScan,
    budgetBytes: number,
  ): Promise<number> {
    if (!this.files.readFileRangeNoFollow)
      throw new Error('Bounded range read is unavailable');
    let readBytes = 0;
    while (!scan.done && readBytes < budgetBytes) {
      const start = Math.max(
        0,
        scan.end - Math.min(MAX_RANGE, budgetBytes - readBytes),
      );
      const part = await this.files.readFileRangeNoFollow(
        file,
        start,
        scan.end - start,
      );
      readBytes += part.bytes.length;
      const bytes = new Uint8Array(part.bytes.length + scan.suffix.length);
      bytes.set(part.bytes);
      bytes.set(scan.suffix, part.bytes.length);
      // The suffix already excludes its newline. Treat byte zero of the
      // file as a record boundary even without a preceding newline.
      let lineEnd = bytes.length;
      for (let i = lineEnd - 1; i >= (start === 0 ? -1 : 0); i--) {
        if (i >= 0 && bytes[i] !== 10) continue;
        if (scan.discardLine || i + 1 === lineEnd) {
          if (scan.discardLine && scan.model === undefined) {
            const head = await this.files.readFileRangeNoFollow(
              file,
              start + i + 1,
              RECORD_HEAD_BYTES,
            );
            readBytes += head.bytes.length;
            scan.model = unreadableChange(new TextDecoder().decode(head.bytes));
          }
          scan.discardLine = false;
          lineEnd = i;
          continue;
        }
        const line = new TextDecoder().decode(bytes.subarray(i + 1, lineEnd));
        const record = parseReplayLine(line);
        const found =
          record?.type === 'event_msg' && record.payload?.type === 'token_count'
            ? record.payload.info?.total_token_usage
            : null;
        if (found && scan.totals?.cache_write_input_tokens === undefined) {
          scan.totals = {
            ...(scan.totals ?? found),
            // An omitted counter inherits only within the same cumulative epoch.
            cache_write_input_tokens:
              scan.newer && resetBetween(found, scan.newer)
                ? 0
                : found.cache_write_input_tokens,
          };
          scan.newer = found;
        }
        if (scan.model === undefined)
          scan.model = record ? modelChange(record) : unreadableChange(line);
        if (
          scan.totals &&
          scan.model !== undefined &&
          (!scan.requireWrites ||
            scan.totals.cache_write_input_tokens !== undefined)
        ) {
          scan.done = true;
          return readBytes;
        }
        lineEnd = i;
      }
      scan.end = start;
      scan.done = start === 0;
      scan.discardLine ||= lineEnd > MAX_PARTIAL_LINE;
      scan.suffix = scan.discardLine
        ? new Uint8Array(0)
        : bytes.slice(0, lineEnd);
    }
    return readBytes;
  }
}

function hash(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The last `TAIL_CHECK_BYTES` of `before` followed by `added`. */
function lastBytes(before: Uint8Array, added: Uint8Array): Uint8Array {
  return Buffer.concat([before, added.subarray(-TAIL_CHECK_BYTES)]).subarray(
    -TAIL_CHECK_BYTES,
  );
}

/**
 * What a record does to the model in force: a string sets it, null withdraws it and undefined
 * leaves it. A `turn_context` that names no real model starts a turn whose model is unknown, so
 * the model of an earlier turn must not carry over.
 */
function modelChange(
  record: z.infer<typeof replayRecordSchema>,
): string | null | undefined {
  if (record.type !== 'turn_context' && record.type !== 'session_meta')
    return undefined;
  const model = record.payload?.model;
  if (model && model !== 'unknown' && !isUsageSentinelModelId(model))
    return model;
  return record.type === 'turn_context' ? null : undefined;
}

/** `modelChange` for a malformed or oversized record: withdraws unless it cannot name a model. */
function unreadableChange(text: string): null | undefined {
  if (!text.trim()) return undefined;
  return RECORD_TYPE_RE.test(text.slice(0, RECORD_HEAD_BYTES)) &&
    !MODEL_RECORD_RE.test(text)
    ? undefined
    : null;
}

function parseReplayLine(
  line: string,
): z.infer<typeof replayRecordSchema> | null {
  try {
    const raw: unknown = JSON.parse(line);
    const parsed = replayRecordSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    // degradation-audit: optional-capability - malformed or torn JSONL has no trustworthy usage.
    return null;
  }
}

/**
 * Read the last per-request input size of a Codex thread.
 *
 * @returns `null` when no rollout for the thread exists, or when the rollout
 *   holds no `token_count` with a per-request figure.
 * @throws when the rollout exists but cannot be read. The caller decides what
 *   an unreadable rollout means; this reader does not guess.
 */
export async function readCodexRolloutUsage(
  threadId: string,
  options: CodexRolloutUsageOptions = {},
): Promise<CodexRolloutUsage | null> {
  if (!THREAD_ID_RE.test(threadId)) return null;
  const sessionsDir = options.sessionsDir ?? join(codexHomeDir(), 'sessions');
  const file = await findRolloutFile(sessionsDir, threadId);
  if (file === null) return null;

  const { size, mtimeMs } = await stat(file);
  const tokens = await readLastRequestInputTokens(file, size);
  return tokens === null
    ? null
    : {
        file,
        lastRequestInputTokens: tokens,
        requestContext: {
          status: 'reported',
          value: tokens,
          source: 'session-file',
        },
        modifiedAtMs: mtimeMs,
      };
}

/**
 * Find `rollout-*-<threadId>.jsonl`, newest date directories first. Stops at
 * the first match, so a recent thread costs a few directory listings.
 */
async function findRolloutFile(
  sessionsDir: string,
  threadId: string,
): Promise<string | null> {
  const suffix = `-${threadId}.jsonl`;
  for (const year of await dateDirsNewestFirst(sessionsDir)) {
    for (const month of await dateDirsNewestFirst(year)) {
      for (const day of await dateDirsNewestFirst(month)) {
        const names = await listDir(day);
        const match = names.find(
          (name) => name.startsWith('rollout-') && name.endsWith(suffix),
        );
        if (match !== undefined) return join(day, match);
      }
    }
  }
  return null;
}

async function dateDirsNewestFirst(dir: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error: unknown) {
    if (isMissing(error)) return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isDirectory() && DATE_DIR_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => Number(b) - Number(a))
    .map((name) => join(dir, name));
}

async function listRegularFiles(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
  } catch (error: unknown) {
    if (isMissing(error)) return [];
    throw error;
  }
}

/** A missing directory lists as empty; any other failure propagates. */
async function listDir(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (error: unknown) {
    if (isMissing(error)) return [];
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

async function readLastRequestInputTokens(
  file: string,
  size: number,
): Promise<number | null> {
  const handle = await open(file, 'r');
  try {
    for (const window of TAIL_WINDOWS_BYTES) {
      const length = Math.min(window, size);
      const start = size - length;
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, start);
      const lines = buffer.toString('utf8').split('\n');
      // A window that does not start at byte 0 begins mid-line.
      if (start > 0) lines.shift();
      const tokens = lastRequestInputTokensIn(lines);
      if (tokens !== null) return tokens;
      if (start === 0) return null;
    }
    return null;
  } finally {
    await handle.close();
  }
}

/** Scan lines from the end for the last usable `token_count`. */
export function lastRequestInputTokensIn(
  lines: readonly string[],
): number | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.includes('"token_count"')) continue;
    const tokens = parseTokenCountLine(line);
    if (tokens !== null) return tokens;
  }
  return null;
}

function parseTokenCountLine(line: string): number | null {
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    // degradation-audit: optional-capability — a torn final line (Codex still
    // writing) is not a record; the caller scans on to the one before it.
    return null;
  }
  const payload = field(record, 'payload');
  if (field(record, 'type') !== 'event_msg') return null;
  if (field(payload, 'type') !== 'token_count') return null;
  const input = field(
    field(field(payload, 'info'), 'last_token_usage'),
    'input_tokens',
  );
  return typeof input === 'number' && Number.isFinite(input) && input >= 0
    ? input
    : null;
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}
