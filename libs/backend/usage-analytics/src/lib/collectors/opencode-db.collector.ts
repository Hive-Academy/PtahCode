import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { z } from 'zod';
import type { SessionUsageContribution } from '@ptah-extension/platform-core';
import type { CollectResult, ImportCollector, ReconciliationCursor } from '../usage-reconciliation.service';
import { parseOpenCodeMessage, type OpenCodeAssistantUsage } from '../sources/opencode.source';
import type { ImportCollectorId } from './index';

const DB_DIR = 'opencode';
const DB_FILE = 'opencode.db';
/** Most message rows read per chunk. */
const MAX_PAGE_ROWS = 500;
/** Nominal budget cost of one row, so the pass byte budget also bounds database reads. */
const ROW_BUDGET_BYTES = 512;
/** A message without `time.completed` counts as settled once it is this old. */
const SETTLE_AGE_MS = 60 * 60_000;
/** Fingerprint of a message table with no rows; the cursor store requires a non-empty value. */
const EMPTY_FINGERPRINT = 'empty';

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
const firstIdSchema = z.object({ id: z.string().min(1) });
const maxRowIdSchema = z.object({ maxRowId: z.number().int().nonnegative().nullable() });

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

/**
 * Replays assistant messages from OpenCode's `opencode.db` into the usage
 * ledger. The one "file" is the database; the cursor's `byteOffset` is the
 * rowid high-water mark of a contiguous prefix of settled messages (completed,
 * or older than an hour). Settled messages past an open one are imported too
 * and re-read until the prefix passes them; their content keys and revisions
 * make the re-read an idempotent upsert.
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
   * Reads one page of message rows after the cursor. A missing database
   * rejects with ENOENT (the reconciler treats it as gone); any driver, lock or
   * query failure rejects with `SourceUnreadableError` before a cursor moves.
   */
  async collect(file: string, cursor: ReconciliationCursor | null, budgetBytes: number): Promise<CollectResult> {
    const stat = await fs.stat(file);
    const limit = Math.max(1, Math.min(MAX_PAGE_ROWS, Math.floor(budgetBytes / ROW_BUDGET_BYTES)));
    const page = readPage(file, cursor, limit);
    const settledBefore = this.now() - SETTLE_AGE_MS;
    const events: SessionUsageContribution[] = [];
    let highWater = page.start;
    let prefixOpen = true;
    let malformed = 0;
    let skipped = 0;
    for (const raw of page.rows) {
      const rowId = rowIdSchema.safeParse(raw);
      if (!rowId.success) continue;
      const row = rowSchema.safeParse(raw);
      const parsed = row.success ? parseOpenCodeMessage(row.data.data) : { kind: 'malformed' as const };
      if (!row.success || parsed.kind === 'malformed') {
        // Rows past an open message are read again later; count each one once, when the prefix passes it.
        if (prefixOpen) malformed++;
      } else if (parsed.kind === 'assistant') {
        const createdMs = row.data.timeCreated ?? parsed.usage.createdMs;
        if (parsed.usage.completedMs === null && createdMs >= settledBefore) prefixOpen = false;
        else if (!row.data.directory) skipped += prefixOpen ? 1 : 0;
        else events.push(toContribution(row.data.id, row.data.sessionId, row.data.directory, parsed.usage));
      }
      if (prefixOpen) highWater = rowId.data.rowid;
    }
    // A page cut by its limit has more rows only while the settled prefix reached its end.
    const more = page.rows.length === limit && prefixOpen;
    return {
      events,
      next: {
        sourceId: this.sourceId,
        sourcePath: file,
        fingerprint: page.fingerprint,
        mtimeMs: Math.floor(stat.mtimeMs),
        byteOffset: highWater,
        lastEventKey: events.at(-1)?.eventKey ?? (page.start === cursor?.byteOffset ? cursor.lastEventKey : null),
      },
      more,
      consumedBytes: page.rows.length * ROW_BUDGET_BYTES,
      malformed,
      skipped,
    };
  }
}

interface Page {
  /** Rowid the page starts after: the cursor, or 0 after a reset. */
  start: number;
  fingerprint: string;
  rows: unknown[];
}

/** Opens the database read-only, reads one page and closes it; any failure is `SourceUnreadableError`. */
function readPage(file: string, cursor: ReconciliationCursor | null, limit: number): Page {
  let db: Database | undefined;
  try {
    // Lazy load keeps hosts without the native module usable (precedent: opencode.source.ts).
    const Driver = require('better-sqlite3') as DatabaseCtor;
    // timeout 0: a locked database fails at once instead of blocking the host thread; the next pass retries.
    db = new Driver(file, { readonly: true, fileMustExist: true, timeout: 0 });
    const hasMessages = db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'message'").all().length > 0;
    if (!hasMessages) return { start: 0, fingerprint: EMPTY_FINGERPRINT, rows: [] };
    const first = firstIdSchema.safeParse(db.prepare('SELECT id FROM message ORDER BY rowid LIMIT 1').get());
    const fingerprint = first.success ? first.data.id : EMPTY_FINGERPRINT;
    const max = maxRowIdSchema.parse(db.prepare('SELECT MAX(rowid) AS maxRowId FROM message').get());
    const reset = cursor === null || cursor.fingerprint !== fingerprint || (max.maxRowId ?? 0) < cursor.byteOffset;
    const start = reset ? 0 : cursor.byteOffset;
    const rows = db.prepare(
      'SELECT m.rowid AS rowid, m.id AS id, m.session_id AS sessionId, m.time_created AS timeCreated, m.data AS data, s.directory AS directory ' +
      'FROM message m LEFT JOIN session s ON s.id = m.session_id WHERE m.rowid > ? ORDER BY m.rowid LIMIT ?',
    ).all(start, limit);
    return { start, fingerprint, rows };
  } catch (error: unknown) {
    throw new SourceUnreadableError(error);
  } finally {
    db?.close();
  }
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
    return (await fs.lstat(file)).isFile();
  } catch {
    // degradation-audit: optional-capability - a database removed while listed has nothing to import.
    return false;
  }
}
