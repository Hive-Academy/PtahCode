import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual, TextDecoder } from 'node:util';
import { z } from 'zod';
import {
  checkSessionRecord,
  isSessionEventType,
  Record2Schema,
  type Cursor,
} from '@ptah-extension/worker-protocol';

export type Projection = {
  canonical: Cursor;
  legacy: Cursor;
  visible: boolean;
};
export type LegacyLink = { epoch: string; seq: number; digest: string } | null;

export class TranscriptUnavailableError extends Error {
  readonly code = 'TRANSCRIPT_UNAVAILABLE' as const;
  constructor() {
    super('The session transcript is unavailable.');
    this.name = 'TranscriptUnavailableError';
  }
}

const epoch = z.string().min(1).max(64);
const header = z.strictObject({
  h: z.literal(1),
  epoch,
  sessionId: z.string(),
  createdAt: z.string(),
});
const canonicalHeader = header.extend({
  h: z.literal(2),
  projection: z.literal(1),
  legacyEpoch: epoch,
});
const row = z.strictObject({
  s: z.number().int().positive(),
  t: z.string(),
  ts: z.number().int().nonnegative(),
  p: z.unknown(),
});
const entry = row.extend({
  legacy: z
    .strictObject({ epoch, seq: row.shape.s, digest: z.string() })
    .nullable(),
});
type Row = z.infer<typeof row>;
type Entry = z.infer<typeof entry>;

function parse<T>(schema: z.ZodType<T>, line: string): T {
  const result = schema.safeParse(JSON.parse(line));
  if (!result.success) throw new TranscriptUnavailableError();
  return result.data;
}

function link(epoch: string, seq: number, line: string): LegacyLink {
  return {
    epoch,
    seq,
    digest: createHash('sha256').update(line).digest('hex'),
  };
}

function validateIdentity(payload: unknown, sessionId: string): void {
  if (
    payload &&
    typeof payload === 'object' &&
    'sessionId' in payload &&
    payload.sessionId !== sessionId
  )
    throw new TranscriptUnavailableError();
}

function checkedLegacy(record: Row): Row {
  const checked = checkSessionRecord(record.t, record.p);
  if (!checked.ok || record.p === undefined)
    throw new TranscriptUnavailableError();
  return { s: record.s, t: record.t, ts: record.ts, p: checked.payload };
}

function project(record: Row, seq: number, sessionId: string): Row | null {
  if (isSessionEventType(record.t)) return checkedLegacy({ ...record, s: seq });
  validateIdentity(record.p, sessionId);
  const result = Record2Schema.safeParse({ type: record.t, payload: record.p });
  if (!result.success) throw new TranscriptUnavailableError();
  const event = result.data;
  if (event.type !== 'worker:permission.outcome') return null;
  const { requestId, outcome } = event.payload;
  if (outcome?.kind !== 'permission') return null;
  return checkedLegacy({
    s: seq,
    t: 'worker:permission.answered',
    ts: record.ts,
    p: {
      requestId,
      decision: outcome.value.decision === 'deny' ? 'deny' : 'allow',
      by: outcome.by.displayName.slice(0, 128) || 'Worker',
    },
  });
}

async function syncDirectory(path: string): Promise<void> {
  const dir = await open(path, 'r');
  try {
    await dir.sync();
  } finally {
    await dir.close();
  }
}

async function lines(handle: FileHandle): Promise<string[]> {
  const bytes = await handle.readFile();
  const end = bytes.lastIndexOf(10) + 1;
  if (end !== bytes.length) await handle.truncate(end);
  if (!end) return [];
  try {
    return new TextDecoder('utf-8', { fatal: true })
      .decode(bytes.subarray(0, end - 1))
      .split('\n');
  } catch {
    throw new TranscriptUnavailableError();
  }
}

export class LegacyProjection {
  readonly legacy: Row[] = [];
  readonly canonical: Row[] = [];
  private readonly offsets = [0];
  // Keep the canonical file behind the durable legacy prefix. A crash
  // before the next fence is repaired by importing the surviving suffix.
  private pendingLines: string[] = [];
  private failed = false;
  private writing = false;
  private closed = false;
  private closing?: Promise<void>;
  private ioQueue: Promise<void> = Promise.resolve();

  private constructor(
    private readonly first: FileHandle,
    private readonly second: FileHandle,
    private readonly sessionId: string,
    readonly epoch: string,
    readonly canonicalEpoch: string,
  ) {}

  static async open(
    events: string,
    sessionId: string,
  ): Promise<LegacyProjection> {
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(sessionId))
      throw new TranscriptUnavailableError();
    const sibling = join(dirname(events), 'events-v2');
    for (const dir of [events, sibling])
      await mkdir(dir, { recursive: true, mode: 0o700 });
    const name = sessionId + '.jsonl';
    const first = await open(join(events, name), 'a+', 0o600);
    let second: FileHandle | undefined;
    try {
      second = await open(join(sibling, name), 'a+', 0o600);
      const oldLines = await lines(first);
      const newLines = await lines(second);
      if (!oldLines.length && newLines.length)
        throw new TranscriptUnavailableError();
      const createdAt = new Date().toISOString();
      const old = oldLines.length
        ? parse(header, oldLines[0])
        : { h: 1, epoch: randomUUID(), sessionId, createdAt };
      const next = newLines.length
        ? parse(canonicalHeader, newLines[0])
        : {
            h: 2,
            epoch: randomUUID(),
            sessionId,
            createdAt,
            projection: 1,
            legacyEpoch: old.epoch,
          };
      if (
        old.sessionId !== sessionId ||
        next.sessionId !== sessionId ||
        next.legacyEpoch !== old.epoch ||
        next.epoch === old.epoch
      )
        throw new TranscriptUnavailableError();
      const storage = new LegacyProjection(
        first,
        second,
        sessionId,
        old.epoch,
        next.epoch,
      );
      storage.validate(oldLines, newLines);

      // A complete tail can survive process death before its datasync.
      // Fence both files, even on a restart with no suffix to import.
      if (!oldLines.length) await first.appendFile(JSON.stringify(old) + '\n');
      await first.datasync();
      await syncDirectory(events);
      await syncDirectory(dirname(events));
      if (!newLines.length)
        await second.appendFile(JSON.stringify(next) + '\n');
      await second.datasync();
      await syncDirectory(sibling);
      await storage.importSuffix(oldLines);
      return storage;
    } catch (error) {
      await Promise.allSettled([first.close(), second?.close()]);
      if (error instanceof SyntaxError) throw new TranscriptUnavailableError();
      throw error;
    }
  }

  private validate(oldLines: string[], newLines: string[]): void {
    for (let s = 1; s < oldLines.length; s++) {
      const record = parse(row, oldLines[s]);
      if (record.s !== s) throw new TranscriptUnavailableError();
      this.legacy.push(checkedLegacy(record));
    }
    for (let s = 1; s < newLines.length; s++) {
      const { legacy, ...record } = parse(entry, newLines[s]);
      const offset = this.offsets[s - 1];
      const visible = project(record, offset + 1, this.sessionId);
      if (record.s !== s || (visible === null) !== (legacy === null))
        throw new TranscriptUnavailableError();
      if (
        visible &&
        (!isDeepStrictEqual(visible, this.legacy[offset]) ||
          !isDeepStrictEqual(
            legacy,
            link(this.epoch, offset + 1, oldLines[offset + 1]),
          ))
      )
        throw new TranscriptUnavailableError();
      this.canonical.push(record);
      this.offsets.push(visible ? offset + 1 : offset);
    }
  }

  private async importSuffix(oldLines: string[]): Promise<void> {
    const start = this.offsets[this.canonical.length];
    for (let i = start; i < this.legacy.length; i++) {
      const record = { ...this.legacy[i], s: this.canonical.length + 1 };
      await this.writeCanonical(
        record,
        link(this.epoch, i + 1, oldLines[i + 1]),
        'import',
      );
    }
    if (start < this.legacy.length) await this.second.datasync();
  }

  private async writeCanonical(
    record: Row,
    legacy: LegacyLink,
    mode: 'import' | 'defer' | 'sync',
    visible?: Row | null,
  ): Promise<void> {
    const value: Entry = { ...record, legacy };
    const line = JSON.stringify(value) + '\n';
    if (mode === 'defer') this.pendingLines.push(line);
    else {
      await this.second.appendFile(line);
      if (mode === 'sync') await this.second.datasync();
    }
    if (visible) this.legacy.push(visible);
    this.canonical.push(record);
    this.offsets.push(legacy?.seq ?? this.offsets[record.s - 1]);
  }

  projection(seq = this.canonical.length): Projection {
    const offset = this.offsets[seq];
    if (!Number.isSafeInteger(seq) || offset === undefined)
      throw new RangeError('Invalid canonical cursor');
    return {
      canonical: { epoch: this.canonicalEpoch, afterSeq: seq },
      legacy: { epoch: this.epoch, afterSeq: offset },
      visible: seq > 0 && offset !== this.offsets[seq - 1],
    };
  }

  async append(
    type: string,
    payload: unknown,
    deferSync = false,
  ): Promise<void> {
    if (this.failed || this.writing || this.closed)
      throw new TranscriptUnavailableError();
    // Freeze the JSON representation before either write can yield.
    const record = parse(
      row,
      JSON.stringify({
        s: this.canonical.length + 1,
        t: type,
        ts: Date.now(),
        p: payload,
      }),
    );
    const visible = project(record, this.legacy.length + 1, this.sessionId);
    if (isSessionEventType(type) && visible) record.p = visible.p;
    this.writing = true;
    // degradation-audit: reported - prior ioQueue rejections already
    // surfaced to their caller and latched this.failed, which throws
    // TranscriptUnavailableError in .then().
    const op = this.ioQueue
      .catch(() => undefined)
      .then(async () => {
        if (this.failed || this.closed) throw new TranscriptUnavailableError();
        try {
          let legacy: LegacyLink = null;
          if (visible) {
            const line = JSON.stringify(visible);
            legacy = link(this.epoch, visible.s, line);
            await this.first.appendFile(line + '\n');
          }
          const defer = deferSync && isSessionEventType(type);
          if (!defer && (visible || this.pendingLines.length))
            await this.flushLegacy();
          await this.writeCanonical(
            record,
            legacy,
            defer ? 'defer' : 'sync',
            visible,
          );
        } catch (error) {
          this.failed = true;
          throw error;
        }
      });
    this.ioQueue = op;
    try {
      await op;
    } finally {
      this.writing = false;
    }
  }

  private async flushLegacy(): Promise<void> {
    await this.first.datasync();
    if (this.pendingLines.length) {
      const batch = this.pendingLines.splice(0);
      await this.second.appendFile(batch.join(''));
    }
  }

  async sync(): Promise<void> {
    // degradation-audit: reported - prior ioQueue rejections already
    // surfaced to their caller and latched this.failed, which throws
    // TranscriptUnavailableError in .then().
    const op = this.ioQueue
      .catch(() => undefined)
      .then(async () => {
        if (this.failed) throw new TranscriptUnavailableError();
        try {
          await this.flushLegacy();
          await this.second.datasync();
        } catch (error) {
          this.failed = true;
          throw error;
        }
      });
    this.ioQueue = op;
    return op;
  }
  async close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.closing = (async () => {
      try {
        // degradation-audit: reported - prior ioQueue rejections already
        // surfaced to their caller and latched this.failed; close waits only
        // to settle before closing handles.
        await this.ioQueue.catch(() => undefined);
        if (!this.failed && this.pendingLines.length) await this.sync();
      } finally {
        await Promise.all([this.first.close(), this.second.close()]);
      }
    })();
    return this.closing;
  }
}
