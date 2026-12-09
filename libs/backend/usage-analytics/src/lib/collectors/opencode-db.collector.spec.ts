import 'reflect-metadata';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SessionUsageContribution } from '@ptah-extension/platform-core';
import type { CollectResult, ReconciliationCursor } from '../usage-reconciliation.service';
import { OpenCodeDbCollector, SourceUnreadableError } from './opencode-db.collector';
import { IMPORT_STATUS_PROVIDER_IDS, type ImportCollectorId } from './import-collector-ids';

interface TestStatement { run(...args: (string | number | null)[]): void; get(...args: (string | number | null)[]): unknown }
interface TestDatabase { exec(sql: string): void; prepare(sql: string): TestStatement; pragma(sql: string): unknown; close(): void }
type TestDatabaseCtor = new (file: string) => TestDatabase;

function resolveDriver(): TestDatabaseCtor | null {
  try {
    const Driver = require('better-sqlite3') as TestDatabaseCtor;
    new Driver(':memory:').close();
    return Driver;
  } catch {
    // degradation-audit: optional-capability - the native driver is not built for this runtime; the DB specs skip.
    return null;
  }
}

const Driver = resolveDriver();
const describeDb = Driver ? describe : describe.skip;
/** Only called inside describeDb, which is skipped when no driver loads. */
const openDb = (file: string): TestDatabase => {
  if (!Driver) throw new Error('no SQLite driver');
  return new Driver(file);
};

/** Upserts by (session, event key) when the revision grows, and keeps one cursor per file, like the session store. */
class FakeLedger {
  readonly rows = new Map<string, SessionUsageContribution>();
  readonly cursors = new Map<string, ReconciliationCursor>();
  malformed = 0;
  skipped = 0;
  chunks: CollectResult[] = [];

  async importFile(collector: OpenCodeDbCollector, file: string, budgetBytes = 1024 * 1024): Promise<void> {
    let cursor = this.cursors.get(file) ?? null;
    for (let chunks = 0; chunks < 100; chunks++) {
      const chunk = await collector.collect(file, cursor, budgetBytes);
      this.chunks.push(chunk);
      for (const event of chunk.events) {
        const key = `${event.sessionId}\0${event.eventKey}`;
        const stored = this.rows.get(key);
        if (!stored || stored.revision < event.revision) this.rows.set(key, event);
      }
      this.cursors.set(file, chunk.next);
      this.malformed += chunk.malformed ?? 0;
      this.skipped += chunk.skipped ?? 0;
      if (!chunk.more || chunk.next.byteOffset === cursor?.byteOffset) return;
      cursor = chunk.next;
    }
    throw new Error('Import did not finish');
  }
}

const NOW = Date.parse('2026-11-01T12:00:00Z');
const HOUR = 60 * 60_000;

function assistant(fields: { created: number; completed?: number; sessionID?: string; input?: number; cost?: number; model?: string | null }): string {
  return JSON.stringify({
    role: 'assistant',
    ...(fields.sessionID ? { sessionID: fields.sessionID } : {}),
    time: { created: fields.created, ...(fields.completed !== undefined ? { completed: fields.completed } : {}) },
    tokens: { input: fields.input ?? 10, output: 4, reasoning: 1, cache: { read: 6, write: 2 } },
    ...(fields.cost !== undefined ? { cost: fields.cost } : {}),
    ...(fields.model === null ? {} : { modelID: fields.model ?? 'gpt-5', providerID: 'openai' }),
  });
}

describeDb('OpenCodeDbCollector', () => {
  let dataHome: string;
  let dbFile: string;
  let collector: OpenCodeDbCollector;
  const workspace = path.resolve(os.tmpdir(), 'opencode-work');

  beforeEach(async () => {
    dataHome = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-opencode-import-'));
    dbFile = path.join(dataHome, 'opencode', 'opencode.db');
    collector = new OpenCodeDbCollector(dataHome, () => NOW);
  });
  afterEach(async () => { await fs.rm(dataHome, { recursive: true, force: true }); });

  /** Creates the OpenCode schema with session `ses_a` in the workspace and `ses_nodir` without one. */
  async function createDb(): Promise<TestDatabase> {
    await fs.mkdir(path.dirname(dbFile), { recursive: true });
    const db = openDb(dbFile);
    db.exec('CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT); CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT)');
    db.prepare('INSERT INTO session VALUES (?, ?, ?)').run('ses_a', workspace, 'Task');
    db.prepare('INSERT INTO session VALUES (?, ?, ?)').run('ses_nodir', null, null);
    return db;
  }

  function insert(db: TestDatabase, id: string, sessionId: string, created: number, data: string): void {
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(id, sessionId, created, data);
  }

  it('types its own id and maps it to the opencode provider', () => {
    const id: ImportCollectorId = collector.sourceId;
    expect(id).toBe('opencode-db');
    expect(IMPORT_STATUS_PROVIDER_IDS[id]).toBe('opencode');
  });

  it('rejects with a missing code when OpenCode has no database', async () => {
    await expect(collector.listRoots()).rejects.toMatchObject({ code: expect.stringMatching(/^(ENOENT|ENOTDIR)$/) });
    await expect(collector.collect(dbFile, null, 1024 * 1024)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('lists the database as its one file and resumes after it', async () => {
    (await createDb()).close();
    const [root] = await collector.listRoots();
    const all: string[] = [];
    for await (const file of collector.listFiles(root)) all.push(file);
    expect(all).toEqual([dbFile]);
    const resumed: string[] = [];
    for await (const file of collector.listFiles(root, dbFile)) resumed.push(file);
    expect(resumed).toEqual([]);
  });

  it('lists a database reached through a symlink, as listRoots does, and skips a broken link', async () => {
    const real = path.join(dataHome, 'real', 'opencode.db');
    await fs.mkdir(path.dirname(real), { recursive: true });
    await fs.mkdir(path.dirname(dbFile), { recursive: true });
    openDb(real).close();
    try {
      await fs.symlink(real, dbFile, 'file');
    } catch (error: unknown) {
      // Windows without the symlink privilege cannot create the link; there is nothing to assert.
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return;
      throw error;
    }
    const [root] = await collector.listRoots();
    const listed: string[] = [];
    for await (const file of collector.listFiles(root)) listed.push(file);
    expect(listed).toEqual([dbFile]);

    await fs.rm(real);
    const broken: string[] = [];
    for await (const file of collector.listFiles(root)) broken.push(file);
    expect(broken).toEqual([]);
  });

  it('imports settled assistant messages once with the session id as native id', async () => {
    const db = await createDb();
    const t = NOW - 3 * HOUR;
    insert(db, 'msg_user', 'ses_a', t, JSON.stringify({ role: 'user', time: { created: t } }));
    insert(db, 'msg_1', 'ses_a', t, assistant({ created: t, completed: t + 500, cost: 0.25 }));
    insert(db, 'msg_free', 'ses_a', t, assistant({ created: t, completed: t + 900, cost: 0, model: null }));
    insert(db, 'msg_bad', 'ses_a', t, '{bad');
    insert(db, 'msg_nodir', 'ses_nodir', t, assistant({ created: t, completed: t + 1 }));
    db.close();
    const ledger = new FakeLedger();
    await ledger.importFile(collector, dbFile);
    await ledger.importFile(collector, dbFile);
    expect([...ledger.rows.values()].map((row) => row.eventKey).sort()).toEqual(['opencode:msg_1', 'opencode:msg_free']);
    const paid = [...ledger.rows.values()].find((row) => row.eventKey === 'opencode:msg_1');
    expect(paid).toMatchObject({
      sessionId: 'ses_a', runId: 'ses_a', nativeThreadId: 'ses_a', producer: 'transcript-replay', source: 'replay',
      providerId: 'opencode', workspaceKey: workspace, worktreePath: workspace, occurredAtMs: t, revision: t + 500,
      totalCostMicroUsd: 250_000, totalCostAuthority: 'provider-reported', billable: true,
    });
    expect(paid?.models).toEqual([{ modelId: 'openai/gpt-5', inputTokens: 10, outputTokens: 4, cacheReadTokens: 6, cacheCreationTokens: 2, knownCostMicroUsd: 250_000, costAuthority: 'provider-reported' }]);
    const free = [...ledger.rows.values()].find((row) => row.eventKey === 'opencode:msg_free');
    expect(free).toMatchObject({ totalCostMicroUsd: null, totalCostAuthority: 'unpriced' });
    expect(free?.models[0].modelId).toBeNull();
    // The second import starts at the high-water mark and reads nothing new.
    expect(ledger.malformed).toBe(1);
    expect(ledger.skipped).toBe(1);
    expect(ledger.cursors.get(dbFile)).toMatchObject({ sourceId: 'opencode-db', sourcePath: dbFile, fingerprint: 'msg_nodir', byteOffset: 5, lastEventKey: null });
    expect(ledger.chunks.at(-1)?.events).toEqual([]);
  });

  it('tracks an open message past the scan and imports it once it completes', async () => {
    const db = await createDb();
    const t = NOW - 10 * 60_000;
    insert(db, 'msg_1', 'ses_a', t, assistant({ created: t, completed: t + 100 }));
    insert(db, 'msg_open', 'ses_a', t + 200, assistant({ created: t + 200, input: 0 }));
    insert(db, 'msg_3', 'ses_a', t + 300, assistant({ created: t + 300, completed: t + 400 }));
    const ledger = new FakeLedger();
    await ledger.importFile(collector, dbFile);
    expect([...ledger.rows.keys()].map((key) => key.split('\0')[1]).sort()).toEqual(['opencode:msg_1', 'opencode:msg_3']);
    expect(ledger.cursors.get(dbFile)).toMatchObject({ byteOffset: 3, fingerprint: 'msg_3', lastEventKey: 'opencode-open:2' });
    expect(ledger.chunks.at(-1)?.more).toBe(false);

    db.prepare('UPDATE message SET data = ? WHERE id = ?').run(assistant({ created: t + 200, completed: t + 250, input: 30 }), 'msg_open');
    db.close();
    await ledger.importFile(collector, dbFile);
    expect(ledger.rows.size).toBe(3);
    expect(ledger.rows.get('ses_a\0opencode:msg_open')).toMatchObject({ revision: t + 250 });
    expect(ledger.rows.get('ses_a\0opencode:msg_open')?.models[0].inputTokens).toBe(30);
    expect(ledger.cursors.get(dbFile)).toMatchObject({ byteOffset: 3, lastEventKey: null });
  });

  it('settles a message without a completion time once it is an hour old', async () => {
    const db = await createDb();
    const t = NOW - 2 * HOUR;
    insert(db, 'msg_aged', 'ses_a', t, assistant({ created: t }));
    db.close();
    const ledger = new FakeLedger();
    await ledger.importFile(collector, dbFile);
    expect(ledger.rows.get('ses_a\0opencode:msg_aged')).toMatchObject({ revision: t, occurredAtMs: t });
    expect(ledger.cursors.get(dbFile)?.byteOffset).toBe(1);
  });

  it('resets to rowid 0 when the row at the cursor changes or the table shrinks below the cursor', async () => {
    const db = await createDb();
    const t = NOW - 3 * HOUR;
    insert(db, 'msg_1', 'ses_a', t, assistant({ created: t, completed: t + 1 }));
    insert(db, 'msg_2', 'ses_a', t, assistant({ created: t, completed: t + 2 }));
    const ledger = new FakeLedger();
    await ledger.importFile(collector, dbFile);
    expect(ledger.cursors.get(dbFile)).toMatchObject({ fingerprint: 'msg_2', byteOffset: 2 });

    // A recreated table puts another message at the cursor rowid, so it is read from the start; existing keys upsert.
    db.exec('DELETE FROM message');
    insert(db, 'msg_new', 'ses_a', t, assistant({ created: t, completed: t + 3 }));
    insert(db, 'msg_2b', 'ses_a', t, assistant({ created: t, completed: t + 4 }));
    insert(db, 'msg_2c', 'ses_a', t, assistant({ created: t, completed: t + 5 }));
    await ledger.importFile(collector, dbFile);
    // An emptied table restarts rowids at 1, so only the fingerprint shows the rewrite.
    expect(ledger.cursors.get(dbFile)).toMatchObject({ fingerprint: 'msg_2c', byteOffset: 3 });
    expect([...ledger.rows.keys()].filter((key) => key.endsWith('msg_new') || key.endsWith('msg_2c'))).toHaveLength(2);

    // MAX(rowid) below the cursor: the cursor row is gone.
    db.exec("DELETE FROM message WHERE id <> 'msg_new'");
    insert(db, 'msg_after', 'ses_a', t, assistant({ created: t, completed: t + 6 }));
    db.close();
    const cursor = ledger.cursors.get(dbFile) ?? null;
    const chunk = await collector.collect(dbFile, cursor, 1024 * 1024);
    expect(chunk.next.byteOffset).toBeLessThan(cursor?.byteOffset ?? 0);
    expect(chunk.events.map((event) => event.eventKey)).toEqual(['opencode:msg_new', 'opencode:msg_after']);
  });

  it('bounds a page by the byte budget and reports nominal consumed bytes', async () => {
    const db = await createDb();
    const t = NOW - 3 * HOUR;
    for (let index = 0; index < 7; index++) insert(db, `msg_${index}`, 'ses_a', t, assistant({ created: t, completed: t + index }));
    db.close();
    const first = await collector.collect(dbFile, null, 3 * 512);
    expect(first).toMatchObject({ more: true, consumedBytes: 3 * 512 });
    expect(first.events).toHaveLength(3);
    expect(first.next.byteOffset).toBe(3);
    const big = await collector.collect(dbFile, null, 100 * 1024 * 1024);
    expect(big).toMatchObject({ more: false, consumedBytes: 7 * 512 });
    const ledger = new FakeLedger();
    await ledger.importFile(collector, dbFile, 2 * 512);
    expect(ledger.rows.size).toBe(7);
    expect(ledger.chunks.reduce((sum, chunk) => sum + (chunk.consumedBytes ?? 0), 0)).toBe(7 * 512);
  });

  it('fails a locked database as unreadable, keeps the imported rows and retries later', async () => {
    const db = await createDb();
    const t = NOW - 3 * HOUR;
    insert(db, 'msg_1', 'ses_a', t, assistant({ created: t, completed: t + 1 }));
    const ledger = new FakeLedger();
    await ledger.importFile(collector, dbFile);
    insert(db, 'msg_2', 'ses_a', t, assistant({ created: t, completed: t + 2 }));
    const cursorBefore = ledger.cursors.get(dbFile);
    db.exec('BEGIN EXCLUSIVE');
    const error = await ledger.importFile(collector, dbFile).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(SourceUnreadableError);
    expect(error).toMatchObject({ code: 'source-unreadable' });
    expect(ledger.rows.size).toBe(1);
    expect(ledger.cursors.get(dbFile)).toEqual(cursorBefore);

    db.exec('COMMIT');
    db.close();
    await ledger.importFile(collector, dbFile);
    expect(ledger.rows.size).toBe(2);
  });

  it('fails a WAL database whose shared-memory index cannot be opened as unreadable', async () => {
    const db = await createDb();
    db.pragma('journal_mode = WAL');
    db.pragma('wal_autocheckpoint = 0');
    const t = NOW - 3 * HOUR;
    insert(db, 'msg_1', 'ses_a', t, assistant({ created: t, completed: t + 1 }));
    // A copy of the database and its un-checkpointed WAL whose `-shm` index is unusable, so a
    // read-only connection cannot rebuild the WAL index.
    const copy = path.join(dataHome, 'copy', 'opencode', 'opencode.db');
    await fs.mkdir(path.dirname(copy), { recursive: true });
    await fs.copyFile(dbFile, copy);
    await fs.copyFile(`${dbFile}-wal`, `${copy}-wal`);
    await fs.mkdir(`${copy}-shm`);
    db.close();
    const ledger = new FakeLedger();
    const outcome = await ledger.importFile(new OpenCodeDbCollector(path.join(dataHome, 'copy'), () => NOW), copy).then(
      () => 'read' as const,
      (reason: unknown) => reason,
    );
    if (process.platform === 'win32' || outcome !== 'read') {
      // Windows cannot open the directory as the WAL index: the read fails as unreadable and
      // nothing moves.
      expect(outcome).toBeInstanceOf(SourceUnreadableError);
      expect(ledger.rows.size).toBe(0);
      expect(ledger.cursors.size).toBe(0);
    } else {
      // POSIX SQLite may fall back to a private read-only WAL index; then the read is complete.
      expect(ledger.rows.size).toBe(1);
    }
  });

  it('reads a database without a message table as empty', async () => {
    await fs.mkdir(path.dirname(dbFile), { recursive: true });
    const db = openDb(dbFile);
    db.exec('CREATE TABLE other (id TEXT)');
    db.close();
    const chunk = await collector.collect(dbFile, null, 1024 * 1024);
    expect(chunk).toMatchObject({ events: [], more: false, consumedBytes: 0, next: { fingerprint: 'empty', byteOffset: 0 } });
  });

  it('records the same native session id the OpenCode lane reports as sessionID', async () => {
    const db = await createDb();
    const t = NOW - 3 * HOUR;
    db.prepare('INSERT INTO session VALUES (?, ?, ?)').run('ses_7f3c2a91dfffe', workspace, 'Lane run');
    insert(db, 'msg_lane', 'ses_7f3c2a91dfffe', t, assistant({ created: t, completed: t + 1, sessionID: 'ses_7f3c2a91dfffe' }));
    // The lane's JSONL `step_finish` event carries the session that wrote this message
    // (opencode-cli.adapter.ts captures the top-level `sessionID`); derive it from the same DB.
    const sessionRow = db.prepare("SELECT session_id AS sessionId FROM message WHERE id = 'msg_lane'").get() as { sessionId: string };
    const laneEvent = JSON.parse(JSON.stringify({ type: 'step_finish', sessionID: sessionRow.sessionId, part: { type: 'step-finish' } })) as { sessionID: string };
    db.close();
    const ledger = new FakeLedger();
    await ledger.importFile(collector, dbFile);
    const row = ledger.rows.get(`${laneEvent.sessionID}\0opencode:msg_lane`);
    expect(row).toMatchObject({ sessionId: laneEvent.sessionID, runId: laneEvent.sessionID, nativeThreadId: laneEvent.sessionID });
  });

  it('keeps paging past an open message instead of waiting an hour for it to settle', async () => {
    const db = await createDb();
    const t = NOW - 10 * 60_000;
    insert(db, 'msg_open', 'ses_a', t, assistant({ created: t, input: 0 }));
    db.exec('BEGIN');
    for (let index = 0; index < 1200; index++) insert(db, `msg_${index}`, 'ses_a', t, assistant({ created: t, completed: t + index }));
    db.exec('COMMIT');
    const ledger = new FakeLedger();
    await ledger.importFile(collector, dbFile);
    // Every settled row past the open message lands in one import, page by page.
    expect(ledger.rows.size).toBe(1200);
    expect(ledger.rows.has('ses_a\0opencode:msg_open')).toBe(false);
    expect(ledger.chunks.length).toBeGreaterThan(2);
    expect(ledger.chunks.every((chunk) => (chunk.consumedBytes ?? 0) <= 500 * 512)).toBe(true);
    expect(ledger.cursors.get(dbFile)).toMatchObject({ byteOffset: 1201, fingerprint: 'msg_1199', lastEventKey: 'opencode-open:1' });
    // Paging is not cut short by the tracked message, but the last page reports the database
    // unread so the watermark cannot pass a message that has usage and is still open.
    expect(ledger.chunks.slice(0, -1).some((chunk) => chunk.incomplete)).toBe(false);
    expect(ledger.chunks.at(-1)).toMatchObject({ more: false, incomplete: true });

    // While it stays open, a later import re-reads only the open row.
    ledger.chunks = [];
    await ledger.importFile(collector, dbFile);
    expect(ledger.chunks).toHaveLength(1);
    expect(ledger.chunks[0]).toMatchObject({ events: [], more: false, incomplete: true, consumedBytes: 512 });

    db.prepare('UPDATE message SET data = ? WHERE id = ?').run(assistant({ created: t, completed: t + 5, input: 40 }), 'msg_open');
    db.close();
    ledger.chunks = [];
    await ledger.importFile(collector, dbFile);
    expect(ledger.chunks.some((chunk) => chunk.incomplete)).toBe(false);
    expect(ledger.rows.get('ses_a\0opencode:msg_open')).toMatchObject({ revision: t + 5 });
    expect(ledger.rows.get('ses_a\0opencode:msg_open')?.models[0].inputTokens).toBe(40);
    expect(ledger.cursors.get(dbFile)).toMatchObject({ byteOffset: 1201, lastEventKey: null });
  });

  it('settles a tracked open message by age and counts each record once', async () => {
    const db = await createDb();
    const t = NOW - 30 * 60_000;
    insert(db, 'msg_open', 'ses_nodir', t, assistant({ created: t }));
    insert(db, 'msg_bad', 'ses_a', t, '{bad');
    insert(db, 'msg_ok', 'ses_a', t, assistant({ created: t, completed: t + 1 }));
    db.close();
    const ledger = new FakeLedger();
    await ledger.importFile(collector, dbFile);
    expect(ledger).toMatchObject({ malformed: 1, skipped: 0 });
    expect(ledger.cursors.get(dbFile)?.lastEventKey).toBe('opencode-open:1');
    await ledger.importFile(collector, dbFile);
    expect(ledger).toMatchObject({ malformed: 1, skipped: 0 });

    // An hour later the open message settles; it has no workspace, so it is skipped exactly once.
    const later = new OpenCodeDbCollector(dataHome, () => NOW + HOUR);
    await ledger.importFile(later, dbFile);
    await ledger.importFile(later, dbFile);
    expect(ledger).toMatchObject({ malformed: 1, skipped: 1 });
    expect(ledger.cursors.get(dbFile)).toMatchObject({ byteOffset: 3, lastEventKey: null });
  });

  it('drops a tracked open message whose row was deleted', async () => {
    const db = await createDb();
    const t = NOW - 10 * 60_000;
    insert(db, 'msg_open', 'ses_a', t, assistant({ created: t }));
    insert(db, 'msg_ok', 'ses_a', t, assistant({ created: t, completed: t + 1 }));
    const ledger = new FakeLedger();
    await ledger.importFile(collector, dbFile);
    expect(ledger.cursors.get(dbFile)?.lastEventKey).toBe('opencode-open:1');
    db.exec("DELETE FROM message WHERE id = 'msg_open'");
    db.close();
    await ledger.importFile(collector, dbFile);
    expect(ledger.cursors.get(dbFile)).toMatchObject({ byteOffset: 2, fingerprint: 'msg_ok', lastEventKey: null });
    expect(ledger.rows.size).toBe(1);
  });

  it('holds the scan before an open message it has no room to track', async () => {
    const db = await createDb();
    const t = NOW - 10 * 60_000;
    db.exec('BEGIN');
    for (let index = 0; index < 51; index++) insert(db, `msg_open_${index}`, 'ses_a', t, assistant({ created: t }));
    insert(db, 'msg_ok', 'ses_a', t, assistant({ created: t, completed: t + 1 }));
    db.exec('COMMIT');
    const ledger = new FakeLedger();
    await ledger.importFile(collector, dbFile);
    const cursor = ledger.cursors.get(dbFile);
    expect(cursor?.byteOffset).toBe(50);
    expect(cursor?.lastEventKey?.split(',')).toHaveLength(50);
    expect(ledger.rows.size).toBe(0);
    // The held rows are unread, so the chunk says so instead of passing as complete.
    expect(ledger.chunks.at(-1)).toMatchObject({ more: false, incomplete: true });

    // Once the tracked messages complete, the scan moves on.
    db.prepare("UPDATE message SET data = ? WHERE id LIKE 'msg_open_%'").run(assistant({ created: t, completed: t + 2 }));
    db.close();
    ledger.chunks = [];
    await ledger.importFile(collector, dbFile);
    expect(ledger.rows.size).toBe(52);
    expect(ledger.cursors.get(dbFile)).toMatchObject({ byteOffset: 52, lastEventKey: null });
    expect(ledger.chunks.some((chunk) => chunk.incomplete)).toBe(false);
  });

  it('reads at least one new row when re-reading open messages uses up the page', async () => {
    const db = await createDb();
    const t = NOW - 10 * 60_000;
    for (let index = 0; index < 3; index++) insert(db, `msg_open_${index}`, 'ses_a', t, assistant({ created: t }));
    insert(db, 'msg_done', 'ses_a', t, assistant({ created: t, completed: t + 1 }));
    const first = await collector.collect(dbFile, null, 1024 * 1024);
    expect(first.next).toMatchObject({ byteOffset: 4, lastEventKey: 'opencode-open:1,2,3' });
    insert(db, 'msg_new_1', 'ses_a', t, assistant({ created: t, completed: t + 2 }));
    insert(db, 'msg_new_2', 'ses_a', t, assistant({ created: t, completed: t + 3 }));
    db.close();
    // A two-row page: the three open rows alone would use it up.
    const second = await collector.collect(dbFile, first.next, 2 * 512);
    expect(second.next.byteOffset).toBe(5);
    expect(second).toMatchObject({ more: true });
    expect(second.events.map((event) => event.eventKey)).toEqual(['opencode:msg_new_1']);
  });

  it('keeps its place when the oldest session is deleted', async () => {
    const db = await createDb();
    db.prepare('INSERT INTO session VALUES (?, ?, ?)').run('ses_old', workspace, 'Old');
    const t = NOW - 3 * HOUR;
    insert(db, 'msg_old_1', 'ses_old', t, assistant({ created: t, completed: t + 1, sessionID: 'ses_old' }));
    insert(db, 'msg_old_bad', 'ses_old', t, '{bad');
    insert(db, 'msg_a_1', 'ses_a', t, assistant({ created: t, completed: t + 2 }));
    const ledger = new FakeLedger();
    await ledger.importFile(collector, dbFile);
    expect(ledger.rows.size).toBe(2);
    expect(ledger.malformed).toBe(1);

    db.exec("DELETE FROM message WHERE session_id = 'ses_old'; DELETE FROM session WHERE id = 'ses_old'");
    insert(db, 'msg_a_2', 'ses_a', t, assistant({ created: t, completed: t + 3 }));
    db.close();
    ledger.chunks = [];
    await ledger.importFile(collector, dbFile);
    // Only the new row is read: no reset, no re-read of the remaining rows, no recount.
    expect(ledger.chunks).toHaveLength(1);
    expect(ledger.chunks[0].events.map((event) => event.eventKey)).toEqual(['opencode:msg_a_2']);
    expect(ledger.chunks[0].consumedBytes).toBe(512);
    expect(ledger.malformed).toBe(1);
    expect(ledger.cursors.get(dbFile)).toMatchObject({ byteOffset: 4, fingerprint: 'msg_a_2' });
  });

  it('resets when deleted top rows have their rowids reused by new messages', async () => {
    const db = await createDb();
    const t = NOW - 3 * HOUR;
    insert(db, 'msg_1', 'ses_a', t, assistant({ created: t, completed: t + 1 }));
    insert(db, 'msg_2', 'ses_a', t, assistant({ created: t, completed: t + 2 }));
    insert(db, 'msg_3', 'ses_a', t, assistant({ created: t, completed: t + 3 }));
    const ledger = new FakeLedger();
    await ledger.importFile(collector, dbFile);
    expect(ledger.cursors.get(dbFile)).toMatchObject({ byteOffset: 3, fingerprint: 'msg_3' });

    // Without AUTOINCREMENT the next rowids are 2 and 3 again; MAX(rowid) equals the cursor and the first row is unchanged.
    db.exec("DELETE FROM message WHERE id IN ('msg_2', 'msg_3')");
    insert(db, 'msg_4', 'ses_a', t, assistant({ created: t, completed: t + 4 }));
    insert(db, 'msg_5', 'ses_a', t, assistant({ created: t, completed: t + 5 }));
    db.close();
    await ledger.importFile(collector, dbFile);
    expect(ledger.rows.has('ses_a\0opencode:msg_4')).toBe(true);
    expect(ledger.rows.has('ses_a\0opencode:msg_5')).toBe(true);
    expect(ledger.cursors.get(dbFile)).toMatchObject({ byteOffset: 3, fingerprint: 'msg_5' });
  });
});
