import 'reflect-metadata';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SessionUsageContribution } from '@ptah-extension/platform-core';
import type { CollectResult, ReconciliationCursor } from '../usage-reconciliation.service';
import { KIMI_MAX_TURN_BYTES, KIMI_WIRE_SETTLE_MS, KimiWireCollector } from './kimi-wire.collector';
import { IMPORT_STATUS_PROVIDER_IDS, type ImportCollectorId } from './index';

/** Upserts by (session, event key) and keeps one cursor per file, like the session store. */
class FakeLedger {
  readonly rows = new Map<string, SessionUsageContribution>();
  readonly cursors = new Map<string, ReconciliationCursor>();
  malformed = 0;
  skipped = 0;
  chunks = 0;

  async importFile(collector: KimiWireCollector, file: string, budgetBytes = 1024 * 1024): Promise<void> {
    let cursor = this.cursors.get(file) ?? null;
    for (let chunks = 0; chunks < 100; chunks++) {
      const chunk: CollectResult = await collector.collect(file, cursor, budgetBytes);
      this.chunks++;
      for (const event of chunk.events) {
        const key = `${event.sessionId}\0${event.eventKey}`;
        const prior = this.rows.get(key);
        if (!prior || event.revision > prior.revision) this.rows.set(key, event);
      }
      this.cursors.set(file, chunk.next);
      this.malformed += chunk.malformed ?? 0;
      this.skipped += chunk.skipped ?? 0;
      if (!chunk.more || chunk.next.byteOffset === cursor?.byteOffset) return;
      cursor = chunk.next;
    }
    throw new Error('Import did not finish');
  }

  tokens(): number {
    return [...this.rows.values()].reduce((sum, row) => sum + row.models.reduce((acc, m) => acc + (m.inputTokens ?? 0) + (m.outputTokens ?? 0), 0), 0);
  }
}

const at = Date.parse('2026-12-04T13:00:00Z');
const model = 'kimi-code/kimi-for-coding';
const buckets = { inputOther: 11, inputCacheRead: 22, inputCacheCreation: 3, output: 4 };
const metadata = { type: 'metadata', protocol_version: '1.5', created_at: at };
const prompt = (turnId: number, promptId: string) => ({ type: 'turn.prompt', agentId: 'main', turnId, promptId, time: at });
const usage = (time: number, modelId = model) => ({ type: 'usage.record', agentId: 'main', usageScope: 'turn', time, model: modelId, usage: buckets });
const end = (turnId: number, time: number) => ({ type: 'turn.ended', agentId: 'main', turnId, time });
const complete = (promptId: string, time: number) => ({ type: 'prompt.completed', agentId: 'main', promptId, finishedAt: new Date(time).toISOString() });
const fullTurn = (turnId: number, promptId: string, offsetMs = turnId * 100) =>
  [prompt(turnId, promptId), usage(at + offsetMs + 1), end(turnId, at + offsetMs + 5), complete(promptId, at + offsetMs + 10)];
const jsonl = (records: readonly unknown[]) => records.map((record) => (typeof record === 'string' ? record : JSON.stringify(record)) + '\n').join('');

describe('KimiWireCollector', () => {
  let home: string;
  let cwd: string;
  let now: number;
  let collector: KimiWireCollector;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-kimi-import-'));
    cwd = path.join(home, 'workspace');
    now = Date.now();
    collector = new KimiWireCollector(home, () => now);
  });
  afterEach(async () => { await fs.rm(home, { recursive: true, force: true }); });

  const sessionDir = (id: string) => path.join(home, 'sessions', 'wd_hash', id);

  async function writeIndex(entries: readonly object[]): Promise<void> {
    await fs.mkdir(home, { recursive: true });
    await fs.writeFile(path.join(home, 'session_index.jsonl'), jsonl(entries));
  }

  async function writeWire(id: string, records: readonly unknown[]): Promise<string> {
    const folder = path.join(sessionDir(id), 'agents', 'main');
    await fs.mkdir(folder, { recursive: true });
    const file = path.join(folder, 'wire.jsonl');
    await fs.writeFile(file, jsonl(records));
    return file;
  }

  async function indexedSession(id: string, records: readonly unknown[]): Promise<string> {
    await writeIndex([{ sessionId: id, sessionDir: sessionDir(id), workDir: cwd }]);
    return writeWire(id, records);
  }

  it('types its own collector id and maps it to the kimi-cli provider', () => {
    const id: ImportCollectorId = collector.sourceId;
    expect(id).toBe('kimi-wire');
    expect(IMPORT_STATUS_PROVIDER_IDS[id]).toBe('kimi-cli');
  });

  it('rejects with a missing-file code when Kimi Code or its session index does not exist', async () => {
    await expect(collector.listRoots()).rejects.toMatchObject({ code: expect.stringMatching(/^(ENOENT|ENOTDIR)$/) });
    await fs.mkdir(home, { recursive: true });
    await expect(collector.listRoots()).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('lists indexed wire logs in sorted order, skips sessions without a log and resumes after a discovery key', async () => {
    await writeIndex([
      { sessionId: 'session_c', sessionDir: sessionDir('session_c'), workDir: cwd },
      { sessionId: 'session_a', sessionDir: sessionDir('session_a'), workDir: cwd },
      { sessionId: 'session_b', sessionDir: sessionDir('session_b') },
      { sessionId: 'session_gone', sessionDir: sessionDir('session_gone'), workDir: cwd },
    ]);
    const c = await writeWire('session_c', [metadata]);
    const a = await writeWire('session_a', [metadata]);
    const b = await writeWire('session_b', [metadata]);
    const [root] = await collector.listRoots();
    expect(root).toBe(home);
    const all: string[] = [];
    for await (const file of collector.listFiles(root)) all.push(file);
    expect(all).toEqual([a, b, c]);
    const resumed: string[] = [];
    for await (const file of collector.listFiles(root, a)) resumed.push(file);
    expect(resumed).toEqual([b, c]);
  });

  it('discovers a session stored under sessions/wd_*/session_* with a version 2 state but no index entry', async () => {
    await writeIndex([{ sessionId: 'session_indexed', sessionDir: sessionDir('session_indexed'), workDir: cwd }]);
    const indexed = await writeWire('session_indexed', [metadata]);
    const stateOnly = await writeWire('session_state_only', [metadata, ...fullTurn(0, 'p0')]);
    await fs.writeFile(path.join(sessionDir('session_state_only'), 'state.json'),
      JSON.stringify({ version: 2, id: 'session_state_only', cwd }));
    // A non-session folder beside it is not a session.
    await fs.mkdir(path.join(home, 'sessions', 'wd_hash', 'notes', 'agents', 'main'), { recursive: true });
    await fs.writeFile(path.join(home, 'sessions', 'wd_hash', 'notes', 'agents', 'main', 'wire.jsonl'), jsonl([metadata]));
    const [root] = await collector.listRoots();
    const files: string[] = [];
    for await (const file of collector.listFiles(root)) files.push(file);
    expect(files).toEqual([indexed, stateOnly].sort());
    const ledger = new FakeLedger();
    for (const file of files) await ledger.importFile(collector, file);
    expect([...ledger.rows.values()].map((row) => [row.eventKey, row.workspaceKey]))
      .toEqual([[`kimi:session_state_only:p0:${model}`, cwd]]);
  });

  it('reports a file incomplete while its open last turn is held, and complete once that turn ends', async () => {
    const file = await indexedSession('session_held', [metadata, ...fullTurn(0, 'p0'), prompt(1, 'p1'), usage(at + 101)]);
    const first = await collector.collect(file, null, KIMI_MAX_TURN_BYTES);
    expect(first.events.map((event) => event.eventKey)).toEqual([`kimi:session_held:p0:${model}`]);
    expect(first).toMatchObject({ more: false, incomplete: true });
    // The next pass reads the open turn whole and remembers it; while the log is unchanged the cached return holds too.
    const whole = await collector.collect(file, first.next, KIMI_MAX_TURN_BYTES);
    expect(whole).toMatchObject({ events: [], more: false, incomplete: true });
    const cached = await collector.collect(file, whole.next, KIMI_MAX_TURN_BYTES);
    expect(cached).toMatchObject({ events: [], more: false, incomplete: true, consumedBytes: 0 });

    await fs.appendFile(file, jsonl([end(1, at + 105), complete('p1', at + 110)]));
    const done = await collector.collect(file, cached.next, KIMI_MAX_TURN_BYTES);
    expect(done.events.map((event) => event.eventKey)).toEqual([`kimi:session_held:p1:${model}`]);
    expect(done.incomplete).toBeUndefined();
    expect(done.more).toBe(false);
  });

  it('emits unpriced replay contributions keyed by session, prompt and model with the indexed workspace', async () => {
    const file = await indexedSession('session_one', [metadata, ...fullTurn(0, 'prompt-1')]);
    const result = await collector.collect(file, null, 1024 * 1024);
    expect(result.malformed).toBe(0);
    expect(result.skipped).toBe(0);
    expect(result.more).toBe(false);
    expect(result.events).toEqual([expect.objectContaining({
      sessionId: 'session_one',
      runId: 'session_one',
      nativeThreadId: 'session_one',
      producer: 'transcript-replay',
      source: 'replay',
      providerId: 'kimi-cli',
      eventKey: `kimi:session_one:prompt-1:${model}`,
      workspaceKey: cwd,
      worktreePath: cwd,
      // The parser takes the turn's end time.
      occurredAtMs: at + 5,
      billable: true,
      totalCostMicroUsd: null,
      totalCostAuthority: 'unpriced',
      models: [{ modelId: model, inputTokens: 11, outputTokens: 4, cacheReadTokens: 22, cacheCreationTokens: 3, knownCostMicroUsd: null, costAuthority: 'unpriced' }],
    })]);
    expect(result.next).toMatchObject({ sourceId: 'kimi-wire', sourcePath: file, byteOffset: (await fs.stat(file)).size, lastEventKey: `kimi:session_one:prompt-1:${model}` });
  });

  it('prefers a version 2 state.json identity over the index, as the live source does', async () => {
    const stateCwd = path.join(home, 'from-state');
    const file = await indexedSession('session_state', [metadata, ...fullTurn(0, 'p')]);
    await fs.writeFile(path.join(sessionDir('session_state'), 'state.json'), JSON.stringify({ version: 2, id: 'session_state', cwd: stateCwd }));
    const result = await collector.collect(file, null, 1024 * 1024);
    expect(result.events.map((event) => event.worktreePath)).toEqual([stateCwd]);
  });

  it('imports only appended turns and is idempotent on re-read', async () => {
    const file = await indexedSession('session_append', [metadata, ...fullTurn(0, 'p0')]);
    const ledger = new FakeLedger();
    await ledger.importFile(collector, file);
    expect([...ledger.rows.values()].map((row) => row.eventKey)).toEqual([`kimi:session_append:p0:${model}`]);

    await fs.appendFile(file, jsonl(fullTurn(1, 'p1')));
    const appended = await collector.collect(file, ledger.cursors.get(file) ?? null, 1024 * 1024);
    expect(appended.events.map((event) => event.eventKey)).toEqual([`kimi:session_append:p1:${model}`]);
    expect(appended.malformed).toBe(0);

    await ledger.importFile(collector, file);
    await ledger.importFile(collector, file);
    expect(ledger.rows.size).toBe(2);
    expect(ledger.tokens()).toBe(2 * (11 + 4));
  });

  it('holds back a turn still being written and imports it whole once it completes', async () => {
    const file = await indexedSession('session_open', [metadata, ...fullTurn(0, 'p0'), prompt(1, 'p1'), usage(at + 101)]);
    const ledger = new FakeLedger();
    await ledger.importFile(collector, file);
    expect([...ledger.rows.keys()].map((key) => key.split('\0')[1])).toEqual([`kimi:session_open:p0:${model}`]);
    const held = ledger.cursors.get(file);
    expect(held?.byteOffset).toBeLessThan((await fs.stat(file)).size);

    await fs.appendFile(file, jsonl([usage(at + 102), end(1, at + 105), complete('p1', at + 110)]));
    await ledger.importFile(collector, file);
    const second = ledger.rows.get(`session_open\0kimi:session_open:p1:${model}`);
    expect(second?.models[0]).toMatchObject({ inputTokens: 22, outputTokens: 8 });
    expect(ledger.rows.size).toBe(2);
    expect(ledger.malformed).toBe(0);
  });

  it('imports an open last turn once the log has been quiet past the settle time', async () => {
    const file = await indexedSession('session_quiet', [metadata, prompt(0, 'p0'), usage(at + 1)]);
    const ledger = new FakeLedger();
    await ledger.importFile(collector, file);
    expect(ledger.rows.size).toBe(0);
    now += KIMI_WIRE_SETTLE_MS + 1000;
    await ledger.importFile(collector, file);
    expect([...ledger.rows.values()].map((row) => row.eventKey)).toEqual([`kimi:session_quiet:p0:${model}`]);
    expect(ledger.cursors.get(file)?.byteOffset).toBe((await fs.stat(file)).size);
  });

  it('cuts budget-bounded chunks at turn boundaries so split reads sum to the full totals', async () => {
    const records = [metadata, ...fullTurn(0, 'p0'), ...fullTurn(1, 'p1'), ...fullTurn(2, 'p2')];
    const file = await indexedSession('session_budget', records);
    // About one and a half turns per chunk.
    const budget = Buffer.byteLength(jsonl(records.slice(0, 7)));
    const ledger = new FakeLedger();
    await ledger.importFile(collector, file, budget);
    expect(ledger.chunks).toBeGreaterThan(1);
    expect(ledger.rows.size).toBe(3);
    expect(ledger.tokens()).toBe(3 * (11 + 4));
    expect(ledger.malformed).toBe(0);
  });

  it('keeps event keys free of mtime and duplicates nothing after a rewrite or truncate', async () => {
    const file = await indexedSession('session_rewrite', [metadata, ...fullTurn(0, 'p0'), ...fullTurn(1, 'p1')]);
    const ledger = new FakeLedger();
    await ledger.importFile(collector, file);
    const before = [...ledger.rows.keys()].sort();
    const mtimeMs = ledger.cursors.get(file)?.mtimeMs;

    // Truncate: the stored offset is past the end, so the read restarts at 0.
    await writeWire('session_rewrite', [metadata, ...fullTurn(0, 'p0')]);
    await fs.utimes(file, new Date(now - 60_000), new Date(now - 60_000));
    await ledger.importFile(collector, file);
    expect(ledger.cursors.get(file)?.byteOffset).toBe((await fs.stat(file)).size);
    // Rewrite: same first line, longer content and a new mtime; the read continues from the cursor.
    await writeWire('session_rewrite', [metadata, ...fullTurn(0, 'p0'), ...fullTurn(1, 'p1')]);
    await fs.utimes(file, new Date(now + 5000), new Date(now + 5000));
    await ledger.importFile(collector, file);

    expect([...ledger.rows.keys()].sort()).toEqual(before);
    for (const row of ledger.rows.values()) {
      expect(row.eventKey).not.toContain(String(mtimeMs));
      expect(row.eventKey).toMatch(/^kimi:session_rewrite:p[01]:/);
    }
  });

  it('counts malformed wire records', async () => {
    const file = await indexedSession('session_bad', [metadata, ...fullTurn(0, 'p0'), '{not json', { type: 'usage.record', agentId: 'main', usageScope: 7 }]);
    const result = await collector.collect(file, null, 1024 * 1024);
    expect(result.malformed).toBe(2);
    expect(result.events).toHaveLength(1);
  });

  it('skips and counts the turns of a session whose workspace stays unresolved past the hold', async () => {
    await writeIndex([{ sessionId: 'session_nowd', sessionDir: sessionDir('session_nowd') }]);
    const file = await writeWire('session_nowd', [metadata, ...fullTurn(0, 'p0'), ...fullTurn(1, 'p1')]);
    now += KIMI_WIRE_SETTLE_MS + 1000;
    const result = await collector.collect(file, null, 1024 * 1024);
    expect(result.events).toEqual([]);
    expect(result.skipped).toBe(2);
    expect(result.next.byteOffset).toBe((await fs.stat(file)).size);
  });

  it('holds the cursor while the session is not indexed yet and imports its turns once it is', async () => {
    await writeIndex([]);
    const file = await writeWire('session_late', [metadata, ...fullTurn(0, 'p0'), ...fullTurn(1, 'p1')]);
    // Held turns leave the file incomplete, so the provider cannot be reported caught up meanwhile.
    expect(await collector.collect(file, null, 1024 * 1024)).toMatchObject({ events: [], more: false, incomplete: true });
    const ledger = new FakeLedger();
    await ledger.importFile(collector, file);
    expect(ledger.rows.size).toBe(0);
    expect(ledger.skipped).toBe(0);
    expect(ledger.malformed).toBe(0);
    expect(ledger.cursors.get(file)?.byteOffset).toBe(0);

    await writeIndex([{ sessionId: 'session_late', sessionDir: sessionDir('session_late'), workDir: cwd }]);
    await ledger.importFile(collector, file);
    expect([...ledger.rows.values()].map((row) => row.eventKey).sort()).toEqual([`kimi:session_late:p0:${model}`, `kimi:session_late:p1:${model}`]);
    expect(ledger.cursors.get(file)?.byteOffset).toBe((await fs.stat(file)).size);
  });

  it('re-reads a turn larger than the budget whole instead of overwriting its first part', async () => {
    const calls = Array.from({ length: 10 }, (_, index) => usage(at + index + 1));
    const records = [metadata, prompt(0, 'p0'), ...calls, end(0, at + 50), complete('p0', at + 60), ...fullTurn(1, 'p1')];
    const file = await indexedSession('session_long', records);
    // A budget of three records ends inside the first turn.
    const budget = Buffer.byteLength(jsonl(records.slice(0, 3)));
    const ledger = new FakeLedger();
    await ledger.importFile(collector, file, budget);
    expect(ledger.rows.get(`session_long\0kimi:session_long:p0:${model}`)?.models[0]).toMatchObject({ inputTokens: 10 * 11, outputTokens: 10 * 4 });
    expect(ledger.rows.size).toBe(2);
    expect(ledger.malformed).toBe(0);
  });

  it('skips a turn larger than the whole-turn cap and imports the turns after it', async () => {
    const pad = 'x'.repeat(600 * 1024);
    const padded = (time: number) => ({ ...usage(time), pad });
    const huge = Array.from({ length: Math.ceil(KIMI_MAX_TURN_BYTES / pad.length) + 1 }, (_, index) => padded(at + index + 1));
    const records = [metadata, prompt(0, 'p0'), ...huge, end(0, at + 50), complete('p0', at + 60), ...fullTurn(1, 'p1')];
    const file = await indexedSession('session_huge', records);
    const ledger = new FakeLedger();
    await ledger.importFile(collector, file);
    expect([...ledger.rows.values()].map((row) => row.eventKey)).toEqual([`kimi:session_huge:p1:${model}`]);
    expect(ledger.skipped).toBe(1);
    expect(ledger.tokens()).toBe(11 + 4);
  });

  it('skips an oversized turn still being written whole, without importing its later lines as a fragment', async () => {
    const pad = 'x'.repeat(600 * 1024);
    const huge = Array.from({ length: Math.ceil(KIMI_MAX_TURN_BYTES / pad.length) + 1 }, (_, index) => ({ ...usage(at + index + 1), pad }));
    const file = await indexedSession('session_growing', [metadata, prompt(0, 'p0'), ...huge]);
    const ledger = new FakeLedger();
    await ledger.importFile(collector, file);
    expect(ledger.rows.size).toBe(0);
    expect(ledger.skipped).toBe(1);

    // The turn goes on: its remaining usage and completion arrive, then a normal turn.
    await fs.appendFile(file, jsonl([usage(at + 40), usage(at + 41), end(0, at + 50), complete('p0', at + 60)]));
    await ledger.importFile(collector, file);
    expect(ledger.rows.size).toBe(0);
    await fs.appendFile(file, jsonl(fullTurn(1, 'p1')));
    await ledger.importFile(collector, file);
    expect([...ledger.rows.values()].map((row) => row.eventKey)).toEqual([`kimi:session_growing:p1:${model}`]);
    expect(ledger.tokens()).toBe(11 + 4);
    expect(ledger.skipped).toBe(1);
    expect(ledger.cursors.get(file)?.byteOffset).toBe((await fs.stat(file)).size);
  });

  it('reads an open turn larger than the budget once, and not again while the log is unchanged', async () => {
    const pad = 'x'.repeat(100 * 1024);
    const records = [metadata, ...fullTurn(0, 'p0'), prompt(1, 'p1'), ...Array.from({ length: 4 }, (_, index) => ({ ...usage(at + 101 + index), pad }))];
    const file = await indexedSession('session_open_big', records);
    const first = await collector.collect(file, null, 256 * 1024);
    expect(first.events.map((event) => event.eventKey)).toEqual([`kimi:session_open_big:p0:${model}`]);
    const openAt = first.next.byteOffset;
    const size = (await fs.stat(file)).size;

    const held = await collector.collect(file, first.next, 256 * 1024);
    expect(held.next.byteOffset).toBe(openAt);
    expect(held.consumedBytes).toBeGreaterThan(size - openAt);

    const again = await collector.collect(file, held.next, 256 * 1024);
    expect(again).toMatchObject({ events: [], more: false, consumedBytes: 0 });
    expect(again.next).toEqual(held.next);

    await fs.appendFile(file, jsonl([end(1, at + 120), complete('p1', at + 130)]));
    const done = await collector.collect(file, again.next, 256 * 1024);
    expect(done.events.map((event) => event.eventKey)).toEqual([`kimi:session_open_big:p1:${model}`]);
    // One whole-turn read, not a budget read followed by a whole-turn read.
    expect(done.consumedBytes).toBe((await fs.stat(file)).size - openAt);
  });

  it('counts a malformed session state once per file read, not once per chunk', async () => {
    const records = [metadata, ...fullTurn(0, 'p0'), ...fullTurn(1, 'p1'), ...fullTurn(2, 'p2')];
    const file = await indexedSession('session_chunks', records);
    // A state file naming another session is malformed; the index entry resolves the workspace.
    await fs.writeFile(path.join(sessionDir('session_chunks'), 'state.json'), JSON.stringify({ version: 2, id: 'session_other', cwd }));
    const ledger = new FakeLedger();
    await ledger.importFile(collector, file, Buffer.byteLength(jsonl(records.slice(0, 5))));
    expect(ledger.chunks).toBeGreaterThan(1);
    expect(ledger.rows.size).toBe(3);
    expect(ledger.malformed).toBe(1);
  });

  it('charges a reset re-read its whole span against the pass budget', async () => {
    const file = await indexedSession('session_reset', [metadata, ...fullTurn(0, 'p0')]);
    const size = (await fs.stat(file)).size;
    const stale: ReconciliationCursor = { sourceId: 'kimi-wire', sourcePath: file, fingerprint: 'stale', mtimeMs: 0, byteOffset: size, lastEventKey: null };
    const result = await collector.collect(file, stale, 1024 * 1024);
    expect(result.next.byteOffset).toBe(size);
    expect(result.consumedBytes).toBe(size);
  });
});
