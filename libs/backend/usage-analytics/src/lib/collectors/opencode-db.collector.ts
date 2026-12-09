import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { z } from 'zod';
import type { SessionUsageContribution } from '@ptah-extension/platform-core';
import type { CollectResult, ImportCollector, ReconciliationCursor } from '../usage-reconciliation.service';
import { parseOpenCodeMessage, type OpenCodeAssistantUsage } from '../sources/opencode.source';
import type { ImportCollectorId } from './import-collector-ids';

const DB_DIR = 'opencode';
const DB_FILE = 'opencode.db';
/** Most message rows read per chunk. */
const MAX_PAGE_ROWS = 500;
/** Nominal budget cost of one row, so the pass byte budget also bounds database reads. */
const ROW_BUDGET_BYTES = 512;
/** A message without `time.completed` counts as settled once it is this old. */
const SETTLE_AGE_MS = 60 * 60_000;
/** Fingerprint of a cursor at rowid 0 (nothing read yet); the cursor store requires a non-empty value. */
const EMPTY_FINGERPRINT = 'empty';
/**
 * Most open messages the cursor tracks below its scan high-water mark. A scan
 * that meets one more stops before it until a tracked message settles, so the
 * cursor value stays small and each chunk re-reads a bounded set of rows.
 */
const MAX_OPEN_ROWS = 50;
/** `lastEventKey` form of the open-message rowid list. */
const OPEN_KEY_PREFIX = 'opencode-open:';
const OPEN_KEY = /^opencode-open:(\d+(?:,\d+)*)$/;

const SELECT_ROWS =
  'SELECT m.rowid AS rowid, m.id AS id, m.session_id AS sessionId, m.time_created AS timeCreated, m.data AS data, s.directory AS directory ' +
  'FROM message m LEFT JOIN session s ON s.id = m.session_id';

interface Statement { all(...params: number[]): unknown[]; get(...params: number[]): unknown }
interface Database { prepare(sql: string): Statement; close(): void }
type DatabaseCtor = new (file: string, options: { readonly: boolean; fileMustExist: boolean; timeout: number }) => Database;

const rowIdSchema = z.object({ rowid: z.number().int().positive() });
const rowSchema = z.object({
  rowid: z.number().int().positive(),
  id: z.string().min(1),
  sessionId: z.string().min(1),
  timeCreated: z.number().int().nonnegative().nullable(),
  data: z.string(),
  directory: z.string().nullable(),
});
const idSchema = z.object({ id: z.string().min(1) });

/**
 * The OpenCode database could not be opened or queried: the native driver is
 * unavailable, another process holds a lock, or its WAL needs a recovery a
 * read-only connection cannot run. The reconciler records the `code` as the
 * collector's `error` reason, keeps the stored rows and cursor, and retries on
 * a later pass.
 */
export class SourceUnreadableError extends Error {
  readonly code = 'source-unreadable';

  constructor(cause: unknown) {
    super('OpenCode database could not be read', { cause });
    this.name = 'SourceUnreadableError';
  }
}

/** How the import sees one message row. */
type RowOutcome =
  | { readonly rowid: number; readonly kind: 'open' }
  | { readonly rowid: number; readonly kind: 'settled'; readonly event: SessionUsageContribution | null; readonly malformed: boolean; readonly skipped: boolean };

/** Where a chunk starts: the scan high-water rowid and the open messages below it. */
interface ResumePoint { scan: number; open: number[] }

interface Page extends ResumePoint {
  fingerprint: string;
  events: SessionUsageContribution[];
  rowsRead: number;
  malformed: number;
  skipped: number;
  more: boolean;
  /** The scan is held before an open message it cannot track; rows after it stay unread. */
  held: boolean;
}

/**
 * Replays assistant messages from OpenCode's `opencode.db` into the usage
 * ledger. The one "file" is the database. The cursor's `byteOffset` is the
 * rowid high-water mark of every row read, and its `fingerprint` is the id of
 * the row at that rowid: a deleted or reused cursor row (which includes a
 * table shrunk below the cursor) re-reads the table from rowid 0, while
 * deleting older rows does not. A message still open (no `time.completed`
 * and under an hour old) does not stop the scan: its rowid is kept in
 * `lastEventKey` and re-read on every chunk until it settles, and the last
 * page reports the database `incomplete` while any such message is tracked. Content keys and
 * revisions make every re-read an idempotent upsert.
 */
export class OpenCodeDbCollector implements ImportCollector {
  readonly sourceId: ImportCollectorId = 'opencode-db';

  constructor(
    private readonly dataHome = process.env['XDG_DATA_HOME'] || path.join(os.homedir(), '.local', 'share'),
    private readonly now: () => number = Date.now,
  ) {}

  /** Throws ENOENT/ENOTDIR when OpenCode has never run here; the reconciler records that as `missing`. */
  async listRoots(): Promise<readonly string[]> {
    const root = path.join(this.dataHome, DB_DIR);
    const stat = await fs.stat(path.join(root, DB_FILE));
    return stat.isFile() ? [root] : [];
  }

  async *listFiles(root: string, startAfter?: string): AsyncIterable<string> {
    const file = path.join(root, DB_FILE);
    if (startAfter === file) return;
    if (await isFile(file)) yield file;
  }

  /**
   * Re-reads the tracked open messages, then reads one page of rows after the
   * scan high-water mark. A missing database rejects with ENOENT (the
   * reconciler treats it as gone); any driver, lock or query failure rejects
   * with `SourceUnreadableError` before a cursor moves.
   */
  async collect(file: string, cursor: ReconciliationCursor | null, budgetBytes: number): Promise<CollectResult> {
    const stat = await fs.stat(file);
    const limit = Math.max(1, Math.min(MAX_PAGE_ROWS, Math.floor(budgetBytes / ROW_BUDGET_BYTES)));
    const settledBefore = this.now() - SETTLE_AGE_MS;
    const page = readPage(file, cursor, limit, (raw) => classifyRow(raw, settledBefore));
    return {
      events: page.events,
      next: {
        sourceId: this.sourceId,
        sourcePath: file,
        fingerprint: page.fingerprint,
        mtimeMs: Math.floor(stat.mtimeMs),
        byteOffset: page.scan,
        lastEventKey: page.open.length > 0 ? `${OPEN_KEY_PREFIX}${page.open.join(',')}` : null,
      },
      more: page.more,
      // A held scan, or open messages still tracked once the scan reaches the end, leave the
      // database unread: the reconciler must not move the watermark past those messages.
      ...(page.held || (!page.more && page.open.length > 0) ? { incomplete: true } : {}),
      consumedBytes: page.rowsRead * ROW_BUDGET_BYTES,
      malformed: page.malformed,
      skipped: page.skipped,
    };
  }
}

/** Opens the database read-only, reads one chunk and closes it; any failure is `SourceUnreadableError`. */
function readPage(file: string, cursor: ReconciliationCursor | null, limit: number, classify: (raw: unknown) => RowOutcome | null): Page {
  let db: Database | undefined;
  try {
    // Lazy load keeps hosts without the native module usable (precedent: opencode.source.ts).
    const Driver = require('better-sqlite3') as DatabaseCtor;
    // timeout 0: a locked database fails at once instead of blocking the host thread; the next pass retries.
    db = new Driver(file, { readonly: true, fileMustExist: true, timeout: 0 });
    const hasMessages = db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'message'").all().length > 0;
    if (!hasMessages) {
      return { scan: 0, open: [], fingerprint: EMPTY_FINGERPRINT, events: [], rowsRead: 0, malformed: 0, skipped: 0, more: false, held: false };
    }
    return readChunk(db, resumePoint(db, cursor), limit, classify);
  } catch (error: unknown) {
    throw new SourceUnreadableError(error);
  } finally {
    db?.close();
  }
}

/** The cursor's scan point, or rowid 0 when the row it names is gone or now holds another message. */
function resumePoint(db: Database, cursor: ReconciliationCursor | null): ResumePoint {
  if (cursor === null || cursor.byteOffset <= 0) return { scan: 0, open: [] };
  if (rowFingerprint(db, cursor.byteOffset) !== cursor.fingerprint) return { scan: 0, open: [] };
  return { scan: cursor.byteOffset, open: parseOpenRows(cursor.lastEventKey, cursor.byteOffset) };
}

function readChunk(db: Database, start: ResumePoint, limit: number, classify: (raw: unknown) => RowOutcome | null): Page {
  const page: Page = { scan: start.scan, open: [], fingerprint: EMPTY_FINGERPRINT, events: [], rowsRead: 0, malformed: 0, skipped: 0, more: false, held: false };
  // 1. Tracked open messages: a settled one is imported and counted now; a deleted one is dropped.
  if (start.open.length > 0) {
    const placeholders = start.open.map(() => '?').join(', ');
    const rows = db.prepare(`${SELECT_ROWS} WHERE m.rowid IN (${placeholders}) ORDER BY m.rowid`).all(...start.open);
    page.rowsRead += rows.length;
    for (const raw of rows) {
      const row = classify(raw);
      if (row) settle(page, row);
    }
  }
  // 2. New rows after the scan high-water mark, within what the open re-read left of the page.
  // At least one new row is read, so a page the re-read used up still moves the scan forward
  // instead of returning no progress, which the service would take as the end of the file.
  const remaining = Math.max(1, limit - page.rowsRead);
  const rows = db.prepare(`${SELECT_ROWS} WHERE m.rowid > ? ORDER BY m.rowid LIMIT ?`).all(page.scan, remaining);
  page.rowsRead += rows.length;
  page.more = rows.length === remaining;
  for (const raw of rows) {
    const row = classify(raw);
    if (!row) continue;
    if (row.kind === 'open' && page.open.length >= MAX_OPEN_ROWS) {
      // Too many open messages to track: hold the scan before this one until a tracked
      // message settles, and report the rows after it as unread rather than complete.
      page.more = false;
      page.held = true;
      break;
    }
    settle(page, row);
    page.scan = row.rowid;
  }
  page.fingerprint = page.scan === 0 ? EMPTY_FINGERPRINT : rowFingerprint(db, page.scan) ?? EMPTY_FINGERPRINT;
  return page;
}

/** Imports a settled row and counts its records once; keeps an open row for the next chunk. */
function settle(page: Page, row: RowOutcome): void {
  if (row.kind === 'open') {
    page.open.push(row.rowid);
    return;
  }
  if (row.malformed) page.malformed++;
  if (row.skipped) page.skipped++;
  if (row.event) page.events.push(row.event);
}

function classifyRow(raw: unknown, settledBefore: number): RowOutcome | null {
  const rowId = rowIdSchema.safeParse(raw);
  if (!rowId.success) return null;
  const rowid = rowId.data.rowid;
  const row = rowSchema.safeParse(raw);
  const parsed = row.success ? parseOpenCodeMessage(row.data.data) : { kind: 'malformed' as const };
  if (!row.success || parsed.kind === 'malformed') return { rowid, kind: 'settled', event: null, malformed: true, skipped: false };
  if (parsed.kind !== 'assistant') return { rowid, kind: 'settled', event: null, malformed: false, skipped: false };
  const createdMs = row.data.timeCreated ?? parsed.usage.createdMs;
  if (parsed.usage.completedMs === null && createdMs >= settledBefore) return { rowid, kind: 'open' };
  if (!row.data.directory) return { rowid, kind: 'settled', event: null, malformed: false, skipped: true };
  return { rowid, kind: 'settled', event: toContribution(row.data.id, row.data.sessionId, row.data.directory, parsed.usage), malformed: false, skipped: false };
}

/** The id of the message at `rowid` (a stand-in when the id is unusable), or null when no row has it. */
function rowFingerprint(db: Database, rowid: number): string | null {
  const row: unknown = db.prepare('SELECT id FROM message WHERE rowid = ?').get(rowid);
  if (row === undefined) return null;
  const parsed = idSchema.safeParse(row);
  return parsed.success ? parsed.data.id : `rowid:${rowid}`;
}

/** Open rowids stored by an earlier chunk; anything malformed or past the scan is ignored. */
function parseOpenRows(lastEventKey: string | null, scan: number): number[] {
  const match = OPEN_KEY.exec(lastEventKey ?? '');
  if (!match) return [];
  const rowids = match[1].split(',').map(Number).filter((rowid) => Number.isSafeInteger(rowid) && rowid > 0 && rowid <= scan);
  return [...new Set(rowids)].slice(0, MAX_OPEN_ROWS);
}

function toContribution(messageId: string, sessionId: string, worktreePath: string, usage: OpenCodeAssistantUsage): SessionUsageContribution {
  const costMicroUsd = usage.reportedCostUsd === null ? null : Math.round(usage.reportedCostUsd * 1_000_000);
  const costAuthority = costMicroUsd === null ? 'unpriced' : 'provider-reported';
  return {
    // `message.session_id` is the `ses_...` id the OpenCode lane reports as `sessionID`.
    sessionId,
    producer: 'transcript-replay',
    runId: sessionId,
    nativeThreadId: sessionId,
    turnId: null,
    eventKey: `opencode:${messageId}`,
    parentSessionId: null,
    subagentId: null,
    providerId: 'opencode',
    workspaceKey: worktreePath,
    worktreePath,
    occurredAtMs: usage.createdMs,
    // Completion time only grows once set, so a settled re-read upserts over an age-settled one.
    revision: usage.completedMs ?? usage.createdMs,
    models: [{
      modelId: usage.modelId,
      inputTokens: usage.inputUncachedTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheCreationTokens: usage.cacheWriteTokens,
      knownCostMicroUsd: costMicroUsd,
      costAuthority,
    }],
    totalCostMicroUsd: costMicroUsd,
    totalCostAuthority: costAuthority,
    pricingVersion: null,
    source: 'replay',
    missingReason: null,
    billable: true,
    coverageStartMs: null,
    coverageEndMs: null,
  };
}

async function isFile(file: string): Promise<boolean> {
  try {
    // `stat` follows a symlink, as `listRoots` and the live reader do; a broken link fails and is excluded.
    return (await fs.stat(file)).isFile();
  } catch {
    // degradation-audit: optional-capability - a database removed while listed (or a broken link) has nothing to import.
    return false;
  }
}
