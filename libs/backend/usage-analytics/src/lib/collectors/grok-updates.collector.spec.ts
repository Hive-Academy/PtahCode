import 'reflect-metadata';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SessionUsageContribution } from '@ptah-extension/platform-core';
import type { CollectResult, ReconciliationCursor } from '../usage-reconciliation.service';
import { GrokUpdatesCollector } from './grok-updates.collector';
import { IMPORT_STATUS_PROVIDER_IDS, type ImportCollectorId } from './index';

jest.mock('node:fs/promises', () => {
  const actual = jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
  return { ...actual, lstat: jest.fn(actual.lstat) };
});
const lstatSpy = jest.mocked(fs.lstat);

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

  async importFile(collector: GrokUpdatesCollector, file: string, budgetBytes = 1024 * 1024): Promise<void> {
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

const turn = (fields: { prompt?: string; timestamp?: number; agentMs?: number; models?: Record<string, object> }) => JSON.stringify({
  ...(fields.timestamp !== undefined ? { timestamp: fields.timestamp } : {}),
  ...(fields.agentMs !== undefined ? { _meta: { agentTimestampMs: fields.agentMs } } : {}),
  params: { update: {
    sessionUpdate: 'turn_completed',
    ...(fields.prompt ? { prompt_id: fields.prompt } : {}),
    usage: { modelUsage: fields.models ?? { 'grok-4': { inputTokens: 10, outputTokens: 1 } } },
  } },
});

describe('GrokUpdatesCollector', () => {
  let home: string;
  let collector: GrokUpdatesCollector;
  const workspace = path.resolve(os.tmpdir(), 'grok-work');

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-grok-import-'));
    collector = new GrokUpdatesCollector(home);
  });
  afterEach(async () => { await fs.rm(home, { recursive: true, force: true }); });

  async function sessionFile(session: string, lines: string[], cwd = workspace): Promise<string> {
    const folder = path.join(home, 'sessions', encodeURIComponent(cwd), session);
    await fs.mkdir(folder, { recursive: true });
    const file = path.join(folder, 'updates.jsonl');
    await fs.writeFile(file, lines.map((line) => `${line}\n`).join(''));
    return file;
  }

  it('maps every collector id to its provider id and types its own id', () => {
    const id: ImportCollectorId = collector.sourceId;
    expect(IMPORT_STATUS_PROVIDER_IDS).toEqual({ 'grok-updates': 'grok', 'kimi-wire': 'kimi-cli', 'opencode-db': 'opencode', 'antigravity-transcript': 'antigravity' });
    expect(IMPORT_STATUS_PROVIDER_IDS[id]).toBe('grok');
  });

  it('rejects with a missing-directory code when the Grok store does not exist', async () => {
    await expect(collector.listRoots()).rejects.toMatchObject({ code: expect.stringMatching(/^(ENOENT|ENOTDIR)$/) });
  });

  it('lists updates files in sorted order and resumes after a discovery key', async () => {
    const b = await sessionFile('s2', [turn({ prompt: 'p' })], path.resolve(os.tmpdir(), 'b-work'));
    const a1 = await sessionFile('s1', [turn({ prompt: 'p' })], path.resolve(os.tmpdir(), 'a-work'));
    const a2 = await sessionFile('s3', [turn({ prompt: 'p' })], path.resolve(os.tmpdir(), 'a-work'));
    await fs.mkdir(path.join(home, 'sessions', encodeURIComponent(workspace), 'empty-session'), { recursive: true });
    const [root] = await collector.listRoots();
    const all: string[] = [];
    for await (const file of collector.listFiles(root)) all.push(file);
    expect(all).toEqual([a1, a2, b]);
    const resumed: string[] = [];
    for await (const file of collector.listFiles(root, a1)) resumed.push(file);
    expect(resumed).toEqual([a2, b]);
  });

  it('emits replay contributions with provider-reported cost and prompt keys', async () => {
    const at = Date.parse('2026-10-20T12:00:00Z');
    const file = await sessionFile('sess-1', [turn({ prompt: 'p1', timestamp: at, models: {
      'grok-4.5-build': { inputTokens: 100, cachedReadTokens: 40, cacheCreationTokens: 2, outputTokens: 5, costUsdTicks: 2_000_000_000 },
      'grok-3': { inputTokens: 20, outputTokens: 2 },
    } })]);
    const ledger = new FakeLedger();
    await ledger.importFile(collector, file);
    const rows = [...ledger.rows.values()];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      sessionId: 'sess-1', runId: 'sess-1', nativeThreadId: 'sess-1', producer: 'transcript-replay', source: 'replay',
      eventKey: 'grok:sess-1:p1:grok-4.5', providerId: 'grok', workspaceKey: workspace, worktreePath: workspace,
      occurredAtMs: at, billable: true, totalCostMicroUsd: 200_000, totalCostAuthority: 'provider-reported',
      models: [{ modelId: 'grok-4.5', inputTokens: 58, cacheReadTokens: 40, cacheCreationTokens: 2, outputTokens: 5, knownCostMicroUsd: 200_000, costAuthority: 'provider-reported' }],
    });
    expect(rows[1]).toMatchObject({ eventKey: 'grok:sess-1:p1:grok-3', totalCostMicroUsd: null, totalCostAuthority: 'unpriced' });
  });

  it('imports only the appended rows on the next read', async () => {
    const file = await sessionFile('sess-1', [turn({ prompt: 'p1', timestamp: 1_000 })]);
    const ledger = new FakeLedger();
    await ledger.importFile(collector, file);
    await fs.appendFile(file, `${turn({ prompt: 'p2', timestamp: 2_000 })}\n`);
    const appended = await collector.collect(file, ledger.cursors.get(file) ?? null, 1024 * 1024);
    expect(appended.events.map((event) => event.eventKey)).toEqual(['grok:sess-1:p2:grok-4']);
  });

  it('keys records without prompt or time by line content, so a rewrite that moves them adds no rows', async () => {
    const lines = [turn({ prompt: 'p1', timestamp: 1_000 }), turn({}), turn({ models: { 'grok-4': { inputTokens: 30, outputTokens: 3 } } })];
    const file = await sessionFile('sess-1', lines);
    const firstMtime = new Date('2026-10-01T00:00:00Z');
    await fs.utimes(file, firstMtime, firstMtime);
    const ledger = new FakeLedger();
    // A tiny budget forces one line per chunk.
    await ledger.importFile(collector, file, 1);
    const firstKeys = [...ledger.rows.keys()].sort();
    const hashKey = (line: string) => `sess-1\0grok:sess-1:#${createHash('sha256').update(line).digest('hex').slice(0, 16)}:grok-4`;
    expect(firstKeys).toEqual([hashKey(lines[1]), hashKey(lines[2]), 'sess-1\0grok:sess-1:p1:grok-4'].sort());
    expect(ledger.rows.get(hashKey(lines[1]))?.occurredAtMs).toBe(firstMtime.getTime());

    // Same content, same first line, new mtime: the cursor resumes and nothing is duplicated.
    await fs.writeFile(file, lines.map((line) => `${line}
`).join(''));
    const secondMtime = new Date('2026-11-15T00:00:00Z');
    await fs.utimes(file, secondMtime, secondMtime);
    await ledger.importFile(collector, file);
    expect(ledger.rows.size).toBe(3);

    // A rewrite that inserts a line moves the others: the read restarts at 0 and upserts onto the same keys.
    await fs.writeFile(file, [lines[0], turn({ prompt: 'p0', timestamp: 500 }), lines[1], lines[2]].map((line) => `${line}
`).join(''));
    await ledger.importFile(collector, file);
    expect([...ledger.rows.keys()].sort()).toEqual([...firstKeys, 'sess-1\0grok:sess-1:p0:grok-4'].sort());
    expect(ledger.rows.size).toBe(4);
    for (const key of ledger.rows.keys()) {
      expect(key).not.toContain(String(firstMtime.getTime()));
      expect(key).not.toContain(String(secondMtime.getTime()));
    }
  });

  it('replaces a prompt whose rewrite keeps its offset, and a retry from the same cursor changes nothing', async () => {
    const usage = (inputTokens: number) => ({ 'grok-4': { inputTokens, outputTokens: 1 } });
    const file = await sessionFile('sess-1', [turn({ prompt: 'p1', timestamp: 1_000, models: usage(10) })]);
    const ledger = new FakeLedger();
    await ledger.importFile(collector, file);
    const before = ledger.cursors.get(file) ?? null;

    await fs.writeFile(file, `${turn({ prompt: 'p1', timestamp: 1_000, models: usage(20) })}
`);
    const rewritten = await collector.collect(file, before, 1024 * 1024);
    const retried = await collector.collect(file, before, 1024 * 1024);
    expect(retried.events.map((event) => event.revision)).toEqual(rewritten.events.map((event) => event.revision));
    ledger.upsert(rewritten.events);
    ledger.cursors.set(file, rewritten.next);
    expect([...ledger.rows.values()].map((row) => row.models[0].inputTokens)).toEqual([20]);

    await ledger.importFile(collector, file);
    expect([...ledger.rows.values()].map((row) => row.models[0].inputTokens)).toEqual([20]);

    await fs.writeFile(file, `${turn({ prompt: 'p1', timestamp: 1_000, models: usage(30) })}
`);
    await ledger.importFile(collector, file);
    expect([...ledger.rows.values()].map((row) => row.models[0].inputTokens)).toEqual([30]);
  });

  it('propagates an updates-file lstat failure other than a missing file to the root scan', async () => {
    await sessionFile('sess-1', [turn({ prompt: 'p1' })]);
    lstatSpy.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }));
    const [root] = await collector.listRoots();
    const drain = async () => { for await (const file of collector.listFiles(root)) void file; };
    await expect(drain()).rejects.toMatchObject({ code: 'EACCES' });
  });

  it('re-reads a rewritten file with a new first line without duplicating prompt rows', async () => {
    const file = await sessionFile('sess-1', [turn({ prompt: 'p1', timestamp: 1_000 }), turn({ prompt: 'p2', timestamp: 2_000 })]);
    const ledger = new FakeLedger();
    await ledger.importFile(collector, file);
    const rewritten = [turn({ prompt: 'p0', timestamp: 500 }), turn({ prompt: 'p1', timestamp: 1_000 }), turn({ prompt: 'p2', timestamp: 2_000 })].map((line) => `${line}\n`).join('');
    await fs.writeFile(file, rewritten);
    // The reset re-reads the whole file, so the pass budget is charged its full size.
    const reset = await collector.collect(file, ledger.cursors.get(file) ?? null, 1024 * 1024);
    expect(reset.consumedBytes).toBe(Buffer.byteLength(rewritten));
    await ledger.importFile(collector, file);
    expect([...ledger.rows.values()].map((row) => row.eventKey).sort()).toEqual(['grok:sess-1:p0:grok-4', 'grok:sess-1:p1:grok-4', 'grok:sess-1:p2:grok-4']);
  });

  it('counts malformed lines and skips turns without a resolvable workspace', async () => {
    const good = await sessionFile('sess-1', ['{bad', JSON.stringify({ params: {} }), turn({ prompt: 'p1', models: { 'grok-4': { inputTokens: 1, cachedReadTokens: 5 } } }), turn({ prompt: 'p2' })]);
    const ledger = new FakeLedger();
    await ledger.importFile(collector, good);
    expect(ledger.malformed).toBe(3);
    expect(ledger.skipped).toBe(1); // p1 had only an invalid model
    expect([...ledger.rows.values()].map((row) => row.eventKey)).toEqual(['grok:sess-1:p2:grok-4']);

    const relative = await sessionFile('sess-2', [turn({ prompt: 'p1' })], 'relative-dir');
    const other = new FakeLedger();
    await other.importFile(collector, relative);
    expect(other.rows.size).toBe(0);
    expect(other.skipped).toBe(1);
  });
});
