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
/** Bytes just before a remembered offset that must be unchanged for its model to apply. */
const TAIL_CHECK_BYTES = 4096;
const number = z.number().finite().nonnegative();
const totalsSchema = z.object({
  input_tokens: number,
  cached_input_tokens: number.optional(),
  // Optional evidence: an unusable value means "not reported" and keeps the other counters.
  cache_write_input_tokens: z
    .unknown()
    .transform((value) =>
      typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
        ? value
        : undefined,
    )
    .optional(),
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
      // Any type: an unusable model must not invalidate the counters beside it.
      model: z.unknown().optional(),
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
/** Resume models kept in memory. Only files that grow while the process runs need one. */
const MAX_RESUME_MODELS = 256;
/**
 * Search four ranges for the model in force. Cumulative counters, including cache writes,
 * have no such bound because a missing baseline would count the history again.
 */
const EVIDENCE_SEARCH_BYTES = 4 * MAX_RANGE;

/** What the records before an offset say about the next one. */
interface PriorState {
  readonly totals: Totals | null;
  /** Null when the model is withdrawn or not decided within the search bound. */
  readonly model: string | null;
  readonly readBytes: number;
}

/** The model in force where a read ended, and what identifies the file content before it. */
interface ResumeModel {
  readonly offset: number;
  readonly fingerprint: string;
  readonly ino: number | undefined;
  readonly tailHash: string;
  readonly model: string | null;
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

/** Whether a new cumulative epoch starts. A decrease of cache writes alone is a correction. */
function resetBetween(older: Totals, newer: Totals): boolean {
  return (
    newer.input_tokens < older.input_tokens ||
    newer.output_tokens < older.output_tokens ||
    (newer.cached_input_tokens ?? 0) < (older.cached_input_tokens ?? 0)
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
  /** The model each recent read ended with, so the next one does not search backwards for it. */
  private readonly resumeModels = new Map<string, ResumeModel>();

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
    // Like the previous reader, a first line that is unfinished or unreadable stays billable.
    // Only a parsed session_meta that names another thread withholds the bill.
    const nativeMatch =
      meta === null ||
      meta.type !== 'session_meta' ||
      !meta.payload?.id ||
      meta.payload.id.toLowerCase() === threadId;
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
    let offset =
      cursor?.sourcePath === file &&
      cursor.fingerprint === fingerprint &&
      cursor.byteOffset <= stat.size
        ? cursor.byteOffset
        : 0;
    // An unchanged file has nothing to attribute, so it needs no state.
    const hasUnread = offset < stat.size;
    const known = this.resumeModels.get(file);
    let tail: Uint8Array =
      offset > 0 && (known || hasUnread)
        ? await this.tailBefore(file, offset)
        : new Uint8Array(0);
    // A missing or zero inode proves nothing, so it never confirms a remembered model.
    const resume =
      known &&
      known.offset === offset &&
      known.fingerprint === fingerprint &&
      Boolean(known.ino) &&
      known.ino === stat.ino &&
      known.tailHash === hash(tail)
        ? known
        : undefined;
    if (known && !resume) this.resumeModels.delete(file);
    const originalOffset = offset;
    const cursorTail = tail;
    /** The cursor is inside a record, so the bytes up to the next newline are only its tail. */
    const cutsRecord = offset > 0 && hasUnread && tail.at(-1) !== 10;
    // Include the identity reads before the forward scan replaces the cursor tail.
    let recoveredBytes = firstLine.readBytes + tail.length;
    let totals: Totals | null = null;
    // Undefined needs recovery. Null is a decision, including a model withdrawn on this pass.
    let model = offset === 0 ? null : resume?.model;
    const events: SessionUsageContribution[] = [];
    const decoder = new TextDecoder();
    const started = Date.now();
    let readOffset = offset;
    let pending = new Uint8Array(0);
    let discardLine = cutsRecord;
    // The cursor tail also covers a marker split across a discarded chunk or pass boundary.
    // Stop at the last newline so a previous record cannot invalidate this one.
    const hidesModel = (part: Uint8Array) =>
      MODEL_RECORD_RE.test(
        decoder.decode(tail.subarray(tail.lastIndexOf(10) + 1)) +
          decoder.decode(part),
      );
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
        if (discardLine) {
          if (hidesModel(joined.subarray(start, i))) model = null;
        } else {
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
              // Recover the baseline from the current file only when a delta needs it.
              // Otherwise each token-free pass could read all the way back to byte zero.
              if (!totals && originalOffset > 0) {
                const previous = await this.scanBack(
                  file,
                  originalOffset,
                  cutsRecord,
                  model === undefined ? 'totals-and-model' : 'totals',
                  cursorTail,
                );
                recoveredBytes += previous.readBytes;
                totals = previous.totals;
                if (model === undefined) model = previous.model;
              }
              // Most rollouts never report writes. Only search older records
              // when a reported count actually needs an omitted baseline.
              if (
                totals &&
                totals.cache_write_input_tokens === undefined &&
                current.cache_write_input_tokens !== undefined
              ) {
                const prior = await this.scanBack(
                  file,
                  originalOffset,
                  cutsRecord,
                  'writes',
                );
                recoveredBytes += prior.readBytes;
                totals = {
                  ...totals,
                  cache_write_input_tokens:
                    prior.totals?.cache_write_input_tokens ?? 0,
                };
              }
              if (totals && resetBetween(totals, current)) totals = null;
              current.cache_write_input_tokens ??= totals
                ? totals.cache_write_input_tokens
                : 0;
              const input = current.input_tokens - (totals?.input_tokens ?? 0);
              const output =
                current.output_tokens - (totals?.output_tokens ?? 0);
              // Reads are saved as reported. Writes are clamped to the gross input left after
              // the reads, keeping the raw totals for the next delta.
              const cache =
                (current.cached_input_tokens ?? 0) -
                (totals?.cached_input_tokens ?? 0);
              const cacheWrite = Math.max(
                0,
                Math.min(
                  Math.max(0, input - cache),
                  (current.cache_write_input_tokens ?? 0) -
                    (totals?.cache_write_input_tokens ?? 0),
                ),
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
                      modelId: model ?? null,
                      inputTokens: Math.max(0, input - cache - cacheWrite),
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
        if (
          discardLine
            ? hidesModel(pending)
            : unreadableChange(decoder.decode(pending)) === null
        )
          model = null;
        tail = lastBytes(tail, pending);
        pending = new Uint8Array(0);
        discardLine = true;
        offset = readOffset;
      }
      if (Date.now() - started >= 20)
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
    // Preserve the model before it falls outside the search window on a later pass.
    if (hasUnread && !cutsRecord && model === undefined) {
      const previous = await this.scanBack(
        file,
        originalOffset,
        cutsRecord,
        'model',
      );
      recoveredBytes += previous.readBytes;
      model = previous.model;
    }
    await this.assertUnchanged(file, stat);
    // A model judged by the head of a cut record alone is settled by the next read, where that
    // record is whole.
    if (hasUnread && (resume || !cutsRecord))
      this.rememberModel(file, {
        offset,
        fingerprint,
        ino: stat.ino,
        tailHash: hash(tail),
        model: model ?? null,
      });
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

  private rememberModel(file: string, resume: ResumeModel): void {
    this.resumeModels.delete(file);
    this.resumeModels.set(file, resume);
    if (this.resumeModels.size <= MAX_RESUME_MODELS) return;
    const oldest = this.resumeModels.keys().next().value;
    if (oldest !== undefined) this.resumeModels.delete(oldest);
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
  ): Promise<{ bytes: Uint8Array; complete: boolean; readBytes: number }> {
    if (!this.files.readFileRangeNoFollow)
      throw new Error('Bounded range read is unavailable');
    const cap = Math.min(size, MAX_PARTIAL_LINE);
    const parts: Uint8Array[] = [];
    let length = 0;
    let readBytes = 0;
    let complete = false;
    while (!complete && length < cap) {
      const { bytes } = await this.files.readFileRangeNoFollow(
        file,
        length,
        Math.min(FIRST_LINE_CHUNK, cap - length),
      );
      if (bytes.length === 0) break;
      readBytes += bytes.length;
      const end = bytes.indexOf(10);
      complete = end >= 0;
      const part = complete ? bytes.subarray(0, end) : bytes;
      parts.push(part);
      length += part.length;
    }
    return { bytes: Buffer.concat(parts, length), complete, readBytes };
  }

  /**
   * Search backwards from `offset` for the requested cumulative totals or cache writes.
   * Only the model search is bounded by `EVIDENCE_SEARCH_BYTES`.
   */
  private async scanBack(
    file: string,
    offset: number,
    cutsRecord: boolean,
    wanted: 'totals' | 'totals-and-model' | 'model' | 'writes',
    cursorTail?: Uint8Array,
  ): Promise<PriorState> {
    if (!this.files.readFileRangeNoFollow)
      throw new Error('Bounded range read is unavailable');
    let readBytes = 0;
    let totals: Totals | null = null;
    let newer: Totals | null = null;
    /** Undefined until a record decides it; null once a record withdrew the model. */
    let model: string | null | undefined =
      wanted === 'model' || wanted === 'totals-and-model' ? undefined : null;
    let cutLine = cutsRecord;
    let discardLine = false;
    let suffix: Uint8Array = new Uint8Array(0);
    // The last byte is the newline of the last record. Dropping it from a cut record as well
    // leaves that record unreadable, so its counters are no baseline.
    let end = offset - 1;
    // The identity check already read and charged this range on this pass.
    // Exclude the last byte just like the normal backward read.
    let recent =
      wanted === 'totals' &&
      cursorTail?.length === Math.min(offset, TAIL_CHECK_BYTES)
        ? cursorTail.subarray(0, -1)
        : undefined;
    const evidenceStart = end - EVIDENCE_SEARCH_BYTES;
    const isDone = () => {
      if (wanted === 'writes')
        return totals?.cache_write_input_tokens !== undefined;
      const modelDone = model !== undefined || end <= evidenceStart;
      return modelDone && (wanted === 'model' || totals !== null);
    };
    while (end > 0 && !isDone()) {
      const start = Math.max(0, end - (recent?.length ?? MAX_RANGE));
      const part =
        recent ??
        (await this.files.readFileRangeNoFollow(file, start, end - start))
          .bytes;
      if (!recent) readBytes += part.length;
      recent = undefined;
      const bytes = new Uint8Array(part.length + suffix.length);
      bytes.set(part);
      bytes.set(suffix, part.length);
      // The suffix already excludes its newline. Treat byte zero of the
      // file as a record boundary even without a preceding newline.
      let lineEnd = bytes.length;
      for (let i = lineEnd - 1; i >= (start === 0 ? -1 : 0); i--) {
        if (i >= 0 && bytes[i] !== 10) continue;
        const line = discardLine
          ? ''
          : new TextDecoder().decode(bytes.subarray(i + 1, lineEnd));
        const record = parseReplayLine(line);
        const found =
          record?.type === 'event_msg' && record.payload?.type === 'token_count'
            ? record.payload.info?.total_token_usage
            : null;
        if (found && totals?.cache_write_input_tokens === undefined) {
          totals = {
            ...(totals ?? found),
            // An omitted counter inherits only within the same cumulative epoch.
            cache_write_input_tokens:
              newer && resetBetween(found, newer)
                ? 0
                : found.cache_write_input_tokens,
          };
          newer = found;
        }
        if (model === undefined && start >= evidenceStart) {
          // A discarded line is longer than the bound, so it never gets here.
          if (cutLine) {
            // Only the head of this record tells its type. It may be short: do not judge it by
            // the record after it.
            const head = await this.files.readFileRangeNoFollow(
              file,
              start + i + 1,
              RECORD_HEAD_BYTES,
            );
            readBytes += head.bytes.length;
            model = MODEL_RECORD_RE.test(line)
              ? null
              : unreadableChange(
                  new TextDecoder().decode(head.bytes).split('\n', 1)[0],
                );
          } else {
            model = record ? modelChange(record) : unreadableChange(line);
          }
        }
        discardLine = false;
        cutLine = false;
        lineEnd = i;
        if (isDone()) break;
      }
      end = start;
      discardLine ||= lineEnd > MAX_PARTIAL_LINE;
      suffix = discardLine ? new Uint8Array(0) : bytes.slice(0, lineEnd);
    }
    return { totals, model: model ?? null, readBytes };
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
  if (typeof model !== 'string' && model !== null && model !== undefined)
    return null;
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
