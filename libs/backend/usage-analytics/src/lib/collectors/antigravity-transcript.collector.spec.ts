import 'reflect-metadata';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { SessionUsageContribution } from '@ptah-extension/platform-core';
import type { CollectResult, ReconciliationCursor } from '../usage-reconciliation.service';
import { ANTIGRAVITY_UNRESOLVED_HOLD_MS, AntigravityTranscriptCollector } from './antigravity-transcript.collector';
import { IMPORT_STATUS_PROVIDER_IDS, type ImportCollectorId } from './index';

jest.mock('node:fs/promises', () => {
  const actual = jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
  return { ...actual, lstat: jest.fn(actual.lstat) };
});
const lstatSpy = jest.mocked(fs.lstat);

interface TestDatabase { exec(sql: string): void; prepare(sql: string): { run(...args: (string | number | null)[]): void }; close(): void }
type TestDatabaseCtor = new (file: string) => TestDatabase;

/**
 * Upserts by (session, event key) and keeps one cursor per file, like the session
 * store, which keeps a row unless a new contribution carries a higher revision.
 */
class FakeLedger {
  readonly rows = new Map<string, SessionUsageContribution>();

  upsert(events: readonly SessionUsageContribution[]): void {
    for (const event of events) {
      const key = `${event.sessionId}\0${event.eventKey}`;
      const prior = this.rows.get(key);
      if (!prior || event.revision > prior.revision) this.rows.set(key, event);
    }
  }

  readonly cursors = new Map<string, ReconciliationCursor>();
  malformed = 0;
  skipped = 0;

  async importFile(collector: AntigravityTranscriptCollector, file: string, budgetBytes = 1024 * 1024): Promise<void> {
    let cursor = this.cursors.get(file) ?? null;
    for (let chunks = 0; chunks < 100; chunks++) {
      const chunk: CollectResult = await collector.collect(file, cursor, budgetBytes);
      this.upsert(chunk.events);
      this.cursors.set(file, chunk.next);
      this.malformed += chunk.malformed ?? 0;
      this.skipped += chunk.skipped ?? 0;
      if (!chunk.more || chunk.next.byteOffset === cursor?.byteOffset) return;
      cursor = chunk.next;
    }
    throw new Error('Import did not finish');
  }
}

const modelStep = (index: number, fields: { model?: string; input?: number; cached?: number; output?: number; at?: string } = {}) => JSON.stringify({
  step_index: index,
  source: 'MODEL',
  type: 'PLANNER_RESPONSE',
  status: 'DONE',
  created_at: fields.at ?? '2026-10-20T12:00:00Z',
  model: fields.model ?? 'gemini-test',
  input_tokens: fields.input ?? 100,
  cache_read_tokens: fields.cached ?? 40,
  output_tokens: fields.output ?? 5,
  content: 'synthetic',
});
const userStep = (index: number) => JSON.stringify({ step_index: index, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-10-20T11:59:00Z' });
const genericStep = (index: number) => JSON.stringify({ step_index: index, source: 'MODEL', type: 'GENERIC', created_at: '2026-10-20T12:00:01Z' });

describe('AntigravityTranscriptCollector', () => {
  let home: string;
  let collector: AntigravityTranscriptCollector;
  const workspace = path.resolve(os.tmpdir(), 'agy-work');
  const otherWorkspace = path.resolve(os.tmpdir(), 'agy-other');

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-agy-import-'));
    collector = new AntigravityTranscriptCollector(home);
  });
  afterEach(async () => { await fs.rm(home, { recursive: true, force: true }); });

  async function transcript(conversationId: string, lines: string[]): Promise<string> {
    const logs = path.join(home, 'brain', conversationId, '.system_generated', 'logs');
    await fs.mkdir(logs, { recursive: true });
    const file = path.join(logs, 'transcript_full.jsonl');
    await fs.writeFile(file, lines.map((line) => `${line}\n`).join(''));
    return file;
  }

  /** Backdates a transcript past the unresolved-workspace hold. */
  async function age(file: string): Promise<void> {
    const old = new Date(Date.now() - ANTIGRAVITY_UNRESOLVED_HOLD_MS - 60_000);
    await fs.utimes(file, old, old);
  }

  async function chunkCopy(conversationId: string, lines: string[]): Promise<void> {
    const chunks = path.join(home, 'brain', conversationId, '.system_generated', 'logs', 'chunks', 'transcript_full');
    await fs.mkdir(chunks, { recursive: true });
    await fs.writeFile(path.join(chunks, '00000000.jsonl'), lines.map((line) => `${line}\n`).join(''));
  }

  function summaries(rows: Array<[string, string[]]>): void {
    const Driver = require('better-sqlite3') as TestDatabaseCtor;
    const db = new Driver(path.join(home, 'conversation_summaries.db'));
    try {
      db.exec('CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT "", workspace_uris TEXT NOT NULL)');
      const insert = db.prepare('INSERT OR REPLACE INTO conversation_summaries (conversation_id, workspace_uris) VALUES (?, ?)');
      for (const [id, uris] of rows) insert.run(id, JSON.stringify(uris));
    } finally {
      db.close();
    }
  }

  async function history(entries: Array<{ conversationId?: string; workspace: string }>): Promise<void> {
    const lines = entries.map((entry) => JSON.stringify({ display: '/synthetic', timestamp: 1, type: 'slash_command', ...entry }));
    await fs.writeFile(path.join(home, 'history.jsonl'), lines.map((line) => `${line}\n`).join(''));
  }

  async function listAll(startAfter?: string): Promise<string[]> {
    const [root] = await collector.listRoots();
    const files: string[] = [];
    for await (const file of collector.listFiles(root, startAfter)) files.push(file);
    return files;
  }

  it('types its own id and maps it to the antigravity provider', () => {
    const id: ImportCollectorId = collector.sourceId;
    expect(id).toBe('antigravity-transcript');
    expect(IMPORT_STATUS_PROVIDER_IDS[id]).toBe('antigravity');
  });

  it('rejects with a missing-directory code when the Antigravity brain does not exist', async () => {
    await expect(collector.listRoots()).rejects.toMatchObject({ code: expect.stringMatching(/^(ENOENT|ENOTDIR)$/) });
  });

  it('lists only transcript_full.jsonl files, sorted by conversation, and resumes after a discovery key', async () => {
    const b = await transcript('conv-b', [modelStep(1)]);
    const a = await transcript('conv-a', [modelStep(1)]);
    const c = await transcript('conv-c', [modelStep(1)]);
    await chunkCopy('conv-a', [modelStep(1)]);
    await fs.mkdir(path.join(home, 'brain', 'conv-empty', '.system_generated', 'logs'), { recursive: true });
    await chunkCopy('conv-only-chunks', [modelStep(1)]);
    expect(await listAll()).toEqual([a, b, c]);
    expect(await listAll(a)).toEqual([b, c]);
  });

  it('emits replay contributions keyed by conversation, step index and model, with the workspace from the summaries database', async () => {
    summaries([['conv-1', ['not-a-uri', pathToFileURL(workspace).href]]]);
    const file = await transcript('conv-1', [
      userStep(0),
      modelStep(1, { input: 9_000, cached: 0, output: 1 }),
      genericStep(2),
      modelStep(3, { model: 'gemini-other', input: 2_000, cached: 7_000, output: 50, at: '2026-10-20T12:00:05Z' }),
    ]);
    await chunkCopy('conv-1', [modelStep(1), modelStep(3), modelStep(99)]);
    const ledger = new FakeLedger();
    for (const listed of await listAll()) await ledger.importFile(collector, listed);
    const rows = [...ledger.rows.values()];
    expect(rows.map((row) => row.eventKey)).toEqual(['agy:conv-1:1:gemini-test', 'agy:conv-1:3:gemini-other']);
    expect(rows[1]).toMatchObject({
      sessionId: 'conv-1', runId: 'conv-1', nativeThreadId: 'conv-1', producer: 'transcript-replay', source: 'replay',
      providerId: 'antigravity', workspaceKey: workspace, worktreePath: workspace, billable: true,
      occurredAtMs: Date.parse('2026-10-20T12:00:05Z'), totalCostMicroUsd: null, totalCostAuthority: 'unpriced',
      models: [{ modelId: 'gemini-other', inputTokens: 2_000, cacheReadTokens: 7_000, cacheCreationTokens: 0, outputTokens: 50, knownCostMicroUsd: null, costAuthority: 'unpriced' }],
    });
    expect(ledger.rows.size).toBe(2);
    expect(file).toContain(path.join('logs', 'transcript_full.jsonl'));
  });

  it('keeps replay identity independent of credential claims in transcript data', async () => {
    summaries([['conv-1', [pathToFileURL(workspace).href]]]);
    const sentinel = 'SENTINEL_TRANSCRIPT_KEY';
    const lines = ['antigravity-cli', 'gemini-api'].map((providerId) => JSON.stringify({
      ...JSON.parse(modelStep(1)), providerId, billingMode: 'api-key', ownerKey: sentinel,
      content: sentinel, costBasis: 'estimated', totalCostMicroUsd: 500,
    }));
    const file = await transcript('conv-1', lines);
    const chunk = await collector.collect(file, null, 1024 * 1024);
    expect(JSON.stringify(chunk)).not.toContain(sentinel);
    expect(chunk.events).toHaveLength(2);
    for (const event of chunk.events) {
      expect(event).toMatchObject({
        sessionId: 'conv-1', nativeThreadId: 'conv-1', runId: 'conv-1',
        eventKey: 'agy:conv-1:1:gemini-test', providerId: 'antigravity', source: 'replay',
        totalCostMicroUsd: null, totalCostAuthority: 'unpriced',
      });
      expect(event.billingMode).toBeUndefined();
      expect(event.ownerKey).toBeUndefined();
      expect(event.totalCostBasis).toBeUndefined();
      expect(event.models[0]?.costBasis).toBeUndefined();
    }
    const ledger = new FakeLedger();
    ledger.upsert(chunk.events);
    expect(ledger.rows.size).toBe(1);
  });

  it('skips and counts MODEL steps without token fields, ignores other sources and counts malformed lines', async () => {
    summaries([['conv-1', [pathToFileURL(workspace).href]]]);
    const noModel = JSON.stringify({ step_index: 7, source: 'MODEL', input_tokens: 3 });
    const file = await transcript('conv-1', [userStep(0), modelStep(1), genericStep(2), '{not json', noModel, '[1]']);
    const ledger = new FakeLedger();
    await ledger.importFile(collector, file);
    expect([...ledger.rows.values()].map((row) => row.eventKey)).toEqual(['agy:conv-1:1:gemini-test']);
    expect(ledger.skipped).toBe(1);
    expect(ledger.malformed).toBe(3);
  });

  it('skips and counts every usage step of a conversation whose workspace stays unresolved past the hold', async () => {
    summaries([['conv-mapped', [pathToFileURL(workspace).href]], ['conv-remote', ['https://example.invalid/repo']]]);
    const unmapped = await transcript('conv-unmapped', [modelStep(1), modelStep(2), genericStep(3)]);
    const remote = await transcript('conv-remote', [modelStep(1)]);
    await age(unmapped);
    await age(remote);
    const ledger = new FakeLedger();
    await ledger.importFile(collector, unmapped);
    await ledger.importFile(collector, remote);
    expect(ledger.rows.size).toBe(0);
    expect(ledger.skipped).toBe(4);
  });

  it('falls back to history.jsonl when the summaries database is absent', async () => {
    await history([{ workspace: otherWorkspace }, { conversationId: 'conv-1', workspace: otherWorkspace }, { conversationId: 'conv-1', workspace }, { conversationId: 'conv-2', workspace: 'relative/path' }]);
    const first = await transcript('conv-1', [modelStep(1)]);
    const second = await transcript('conv-2', [modelStep(1)]);
    await age(second);
    const ledger = new FakeLedger();
    await ledger.importFile(collector, first);
    await ledger.importFile(collector, second);
    expect([...ledger.rows.values()].map((row) => [row.eventKey, row.worktreePath])).toEqual([['agy:conv-1:1:gemini-test', workspace]]);
    expect(ledger.skipped).toBe(1);
  });

  it('prefers the summaries database over history and fills unlisted conversations from history', async () => {
    summaries([['conv-1', [pathToFileURL(workspace).href]]]);
    await history([{ conversationId: 'conv-1', workspace: otherWorkspace }, { conversationId: 'conv-2', workspace: otherWorkspace }]);
    const ledger = new FakeLedger();
    await ledger.importFile(collector, await transcript('conv-1', [modelStep(1)]));
    await ledger.importFile(collector, await transcript('conv-2', [modelStep(1)]));
    expect([...ledger.rows.values()].map((row) => row.worktreePath)).toEqual([workspace, otherWorkspace]);
  });

  it('holds the cursor while the workspace is unknown and imports the held steps once the map is rebuilt', async () => {
    summaries([['conv-0', [pathToFileURL(workspace).href]]]);
    const ledger = new FakeLedger();
    const file = await transcript('conv-1', [userStep(0), modelStep(1)]);
    await ledger.importFile(collector, file);
    expect(ledger.rows.size).toBe(0);
    expect(ledger.skipped).toBe(0);
    expect(ledger.cursors.get(file)?.byteOffset).toBe(0);

    summaries([['conv-1', [pathToFileURL(workspace).href]]]);
    const later = new Date(Date.now() + 60_000);
    await fs.utimes(path.join(home, 'conversation_summaries.db'), later, later);
    await fs.appendFile(file, `${modelStep(2)}\n`);
    await ledger.importFile(collector, file);
    expect([...ledger.rows.values()].map((row) => row.eventKey)).toEqual(['agy:conv-1:1:gemini-test', 'agy:conv-1:2:gemini-test']);
    expect(ledger.cursors.get(file)?.byteOffset).toBe((await fs.stat(file)).size);
  });

  it('keeps the cursor of an appended read where it began while the workspace is unknown', async () => {
    summaries([['conv-0', [pathToFileURL(workspace).href]]]);
    const file = await transcript('conv-1', [userStep(0)]);
    const first = await collector.collect(file, null, 1024 * 1024);
    await fs.appendFile(file, `${modelStep(1)}\n`);
    const held = await collector.collect(file, first.next, 1024 * 1024);
    // The held steps leave the file incomplete, so the provider cannot be reported caught up meanwhile.
    expect(held).toMatchObject({ events: [], more: false, incomplete: true, skipped: 0 });
    expect(held.next).toMatchObject({ byteOffset: first.next.byteOffset, fingerprint: first.next.fingerprint });
  });

  it('records a missing input or output count as unknown, not zero', async () => {
    summaries([['conv-1', [pathToFileURL(workspace).href]]]);
    const partial = JSON.stringify({ step_index: 1, source: 'MODEL', model: 'gemini-test', created_at: '2026-10-20T12:00:00Z', cache_read_tokens: 40 });
    const file = await transcript('conv-1', [partial]);
    const result = await collector.collect(file, null, 1024 * 1024);
    expect(result.events.map((event) => event.models[0])).toEqual([expect.objectContaining({ inputTokens: null, outputTokens: null, cacheReadTokens: 40 })]);
  });

  it('charges a reset re-read its whole span against the pass budget', async () => {
    summaries([['conv-1', [pathToFileURL(workspace).href]]]);
    const file = await transcript('conv-1', [modelStep(1), modelStep(2)]);
    const size = (await fs.stat(file)).size;
    const stale: ReconciliationCursor = { sourceId: 'antigravity-transcript', sourcePath: file, fingerprint: 'stale', mtimeMs: 0, byteOffset: size, lastEventKey: null };
    const result = await collector.collect(file, stale, 1024 * 1024);
    expect(result.events).toHaveLength(2);
    expect(result.consumedBytes).toBe(size);
  });

  it('imports only appended steps and adds no rows when the file is rewritten or re-read from the start', async () => {
    summaries([['conv-1', [pathToFileURL(workspace).href]]]);
    const lines = [modelStep(1), modelStep(2)];
    const file = await transcript('conv-1', lines);
    const ledger = new FakeLedger();
    // A tiny budget forces one line per chunk across several reads.
    await ledger.importFile(collector, file, 1);
    expect(ledger.rows.size).toBe(2);

    await fs.appendFile(file, `${modelStep(3)}\n`);
    const appended = await collector.collect(file, ledger.cursors.get(file) ?? null, 1024 * 1024);
    expect(appended.events.map((event) => event.eventKey)).toEqual(['agy:conv-1:3:gemini-test']);
    for (const event of appended.events) ledger.rows.set(`${event.sessionId}\0${event.eventKey}`, event);
    ledger.cursors.set(file, appended.next);

    // Same content, new mtime: the cursor resumes at the end and nothing is re-emitted.
    await fs.writeFile(file, [...lines, modelStep(3)].map((line) => `${line}\n`).join(''));
    const later = new Date(Date.now() + 60_000);
    await fs.utimes(file, later, later);
    const resumed = await collector.collect(file, ledger.cursors.get(file) ?? null, 1024 * 1024);
    expect(resumed.events).toHaveLength(0);

    // A rewrite that changes the first line resets the cursor; the re-read upserts the same keys.
    await fs.writeFile(file, [userStep(0), ...lines, modelStep(3)].map((line) => `${line}\n`).join(''));
    await ledger.importFile(collector, file);
    expect([...ledger.rows.keys()].sort()).toEqual(['conv-1\0agy:conv-1:1:gemini-test', 'conv-1\0agy:conv-1:2:gemini-test', 'conv-1\0agy:conv-1:3:gemini-test']);
  });

  it('replaces a step whose rewrite keeps its offset, and a retry from the same cursor changes nothing', async () => {
    summaries([['conv-1', [pathToFileURL(workspace).href]]]);
    const file = await transcript('conv-1', [modelStep(1, { input: 10 })]);
    const ledger = new FakeLedger();
    await ledger.importFile(collector, file);
    const before = ledger.cursors.get(file) ?? null;

    await fs.writeFile(file, `${modelStep(1, { input: 20 })}\n`);
    const rewritten = await collector.collect(file, before, 1024 * 1024);
    const retried = await collector.collect(file, before, 1024 * 1024);
    expect(retried.events.map((event) => event.revision)).toEqual(rewritten.events.map((event) => event.revision));
    ledger.upsert(rewritten.events);
    ledger.cursors.set(file, rewritten.next);
    expect([...ledger.rows.values()].map((row) => row.models[0].inputTokens)).toEqual([20]);

    // The stored generation survives the next pass: the unchanged file emits nothing new.
    await ledger.importFile(collector, file);
    expect([...ledger.rows.values()].map((row) => row.models[0].inputTokens)).toEqual([20]);

    // A second rewrite outranks the first.
    await fs.writeFile(file, `${modelStep(1, { input: 30 })}\n`);
    await ledger.importFile(collector, file);
    expect([...ledger.rows.values()].map((row) => row.models[0].inputTokens)).toEqual([30]);
  });

  it('propagates a transcript lstat failure other than a missing file to the root scan', async () => {
    await transcript('conv-1', [modelStep(1)]);
    lstatSpy.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }));
    await expect(listAll()).rejects.toMatchObject({ code: 'EACCES' });
  });

  it('throws when the summaries database cannot be read, so the cursor does not advance', async () => {
    await fs.writeFile(path.join(home, 'conversation_summaries.db'), 'not a sqlite database');
    const file = await transcript('conv-1', [modelStep(1)]);
    await expect(collector.collect(file, null, 1024 * 1024)).rejects.toThrow();
  });
});
