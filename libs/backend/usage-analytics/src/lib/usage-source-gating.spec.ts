import 'reflect-metadata';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { UsageImportStatus } from '@ptah-extension/persistence-sqlite';
import { GrokUpdatesCollector } from './collectors/grok-updates.collector';
import { KimiWireCollector } from './collectors/kimi-wire.collector';
import { OpenCodeDbCollector } from './collectors/opencode-db.collector';
import { GrokSource } from './sources/grok.source';
import { KimiSource } from './sources/kimi.source';
import { OpenCodeSource } from './sources/opencode.source';
import type { ImportCollector } from './usage-reconciliation.types';
import type { UsageSource } from './usage-source.types';
import {
  IMPORT_NOTES, planProviderReads, STALE_IMPORT_MS, TAIL_OVERLAP_MS,
  type ImportStatusRead, type ProviderReadPlan,
} from './usage-source-gating';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-07T12:00:00Z');
const SINCE = NOW - 7 * DAY;
const UNTIL = NOW + DAY;

const row = (sourceId: string, fields: Partial<UsageImportStatus> = {}): UsageImportStatus => ({
  sourceId, state: 'caught-up', windowStartMs: SINCE - 90 * DAY, firstPassStartedAtMs: NOW - 10 * DAY,
  caughtUpAtMs: NOW - 9 * DAY, lastPassAtMs: NOW - 60_000, lastError: null,
  cycleIncomplete: false, malformedRecords: 0, skippedRecords: 0, updatedAtMs: NOW, ...fields,
});

describe('planProviderReads', () => {
  const plan = (statuses: ImportStatusRead, health: Parameters<typeof planProviderReads>[1] = 'running') =>
    planProviderReads(statuses, health, SINCE, UNTIL, NOW);

  it.each<[string, UsageImportStatus, Parameters<typeof planProviderReads>[1], ProviderReadPlan]>([
    ['caughtUpAtMs null → live', row('grok-updates', { state: 'importing', caughtUpAtMs: null, lastPassAtMs: null }), 'running',
      { mode: 'live', since: SINCE, notes: [IMPORT_NOTES.live] }],
    ['caught-up with a fresh lastPassAtMs → ledger and a 10 min tail', row('grok-updates'), 'running',
      { mode: 'ledger', tail: { since: NOW - 60_000 - TAIL_OVERLAP_MS }, notes: [] }],
    ['caught-up then error → still ledger, with a tail and the retrying note', row('grok-updates', { state: 'error', lastError: 'locked' }), 'running',
      { mode: 'ledger', tail: { since: NOW - 60_000 - TAIL_OVERLAP_MS }, notes: [IMPORT_NOTES.retrying] }],
    ['a later cycle importing → still ledger', row('grok-updates', { state: 'importing' }), 'running',
      { mode: 'ledger', tail: { since: NOW - 60_000 - TAIL_OVERLAP_MS }, notes: [] }],
    ['health failed → still ledger, with the not-running note', row('grok-updates'), 'failed',
      { mode: 'ledger', tail: { since: NOW - 60_000 - TAIL_OVERLAP_MS }, notes: [IMPORT_NOTES.notRunning] }],
    ['health backing-off → still ledger, with the not-running note', row('grok-updates'), 'backing-off',
      { mode: 'ledger', tail: { since: NOW - 60_000 - TAIL_OVERLAP_MS }, notes: [IMPORT_NOTES.notRunning] }],
    ['lastPassAtMs older than 24 h → ledger, a tail and the stale note', row('grok-updates', { lastPassAtMs: NOW - 2 * DAY }), 'running',
      { mode: 'ledger', tail: { since: NOW - 2 * DAY - TAIL_OVERLAP_MS }, notes: [IMPORT_NOTES.stale(NOW - 2 * DAY)] }],
    ['health unbound (CLI) with a 3-day-old pass → ledger and a tail from lastPassAtMs − 10 min', row('grok-updates', { lastPassAtMs: NOW - 3 * DAY }), 'stopped',
      { mode: 'ledger', tail: { since: NOW - 3 * DAY - TAIL_OVERLAP_MS }, notes: [IMPORT_NOTES.stale(NOW - 3 * DAY)] }],
    ['no completed-cycle watermark → the first pass start bounds the tail', row('grok-updates', { lastPassAtMs: null, firstPassStartedAtMs: NOW - 2 * HOUR }), 'running',
      { mode: 'ledger', tail: { since: NOW - 2 * HOUR - TAIL_OVERLAP_MS }, notes: [] }],
    ['no watermark at all → the tail covers the whole window', row('grok-updates', { lastPassAtMs: null, firstPassStartedAtMs: null }), 'running',
      { mode: 'ledger', tail: { since: SINCE }, notes: [] }],
    ['a watermark before the window → the tail starts at the window', row('grok-updates', { lastPassAtMs: SINCE - DAY }), 'running',
      { mode: 'ledger', tail: { since: SINCE }, notes: [IMPORT_NOTES.stale(SINCE - DAY)] }],
  ])('%s', (_name, status, health, expected) => {
    const plans = plan([status], health);
    expect(plans.providers.grok).toEqual(expected);
    expect(plans.excludeReplayProviders.includes('grok')).toBe(expected.mode === 'live');
  });

  it('keeps the stale threshold at 24 h', () => {
    expect(plan([row('grok-updates', { lastPassAtMs: NOW - STALE_IMPORT_MS })]).providers.grok).toMatchObject({ notes: [] });
    expect(plan([row('grok-updates', { lastPassAtMs: NOW - STALE_IMPORT_MS - 1 })]).providers.grok)
      .toMatchObject({ notes: [IMPORT_NOTES.stale(NOW - STALE_IMPORT_MS - 1)] });
  });

  it('keeps Antigravity in ledger mode with no tail, adding only the stale note', () => {
    expect(plan([]).providers.antigravity).toEqual({ mode: 'ledger', tail: null, notes: [] });
    expect(plan([row('antigravity-transcript', { state: 'error' })], 'failed').providers.antigravity)
      .toEqual({ mode: 'ledger', tail: null, notes: [] });
    expect(plan([row('antigravity-transcript', { lastPassAtMs: NOW - 2 * DAY })]).providers.antigravity)
      .toEqual({ mode: 'ledger', tail: null, notes: [IMPORT_NOTES.stale(NOW - 2 * DAY)] });
  });

  it('lists only live-mode providers for replay exclusion and ignores unknown collectors', () => {
    const plans = plan([row('grok-updates'), row('kimi-wire', { caughtUpAtMs: null }), row('claude-jsonl', { caughtUpAtMs: null })]);
    expect(plans.excludeReplayProviders).toEqual(['kimi-cli', 'opencode']);
    expect(plans.providers.opencode).toEqual({ mode: 'live', since: SINCE, notes: [IMPORT_NOTES.live] });
  });

  it.each(['failed', 'aborted'] as const)('puts every provider with a live reader in live mode when the status read %s', (read) => {
    const plans = plan(read);
    expect(plans.excludeReplayProviders).toEqual(['grok', 'kimi-cli', 'opencode']);
    for (const providerId of ['grok', 'kimi-cli', 'opencode'] as const) {
      expect(plans.providers[providerId]).toEqual({ mode: 'live', since: SINCE, notes: [IMPORT_NOTES.statusUnreadable] });
    }
    expect(plans.providers.antigravity).toEqual({ mode: 'ledger', tail: null, notes: [] });
  });
});

/**
 * For the same source record, the live reader and the import
 * collector report the same (native session id, turn time). The tail dedupe
 * matches a live row to its imported row on exactly that pair.
 */
describe('live reader and import collector turn identity', () => {
  let home: string;
  beforeEach(async () => { home = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-a4-')); });
  afterEach(async () => { await fs.rm(home, { recursive: true, force: true }); });

  async function liveTurns(source: UsageSource, workspace: string, since: number, until: number): Promise<string[]> {
    const result = await source.read(workspace, since, until);
    expect(result.contributions.length).toBeGreaterThan(0);
    return [...new Set(result.contributions.map((row) => JSON.stringify([row.sessionId, row.timestampMs])))].sort();
  }

  async function importedTurns(collector: ImportCollector, file: string): Promise<string[]> {
    const result = await collector.collect(file, null, 1024 * 1024);
    expect(result.events.length).toBeGreaterThan(0);
    return [...new Set(result.events.map((event) => JSON.stringify([event.nativeThreadId, event.occurredAtMs])))].sort();
  }

  it('Grok: GrokSource and GrokUpdatesCollector agree on session id and turn time', async () => {
    const workspace = path.resolve(os.tmpdir(), 'a4-grok-work');
    const folder = path.join(home, 'sessions', encodeURIComponent(workspace), 'grok-session-1');
    await fs.mkdir(folder, { recursive: true });
    const at = Date.parse('2026-12-04T13:00:00Z');
    const line = (timestamp: number, prompt: string) => JSON.stringify({ timestamp, params: { update: {
      sessionUpdate: 'turn_completed', prompt_id: prompt,
      usage: { modelUsage: { 'grok-4': { inputTokens: 10, outputTokens: 1 }, 'grok-3': { inputTokens: 5, outputTokens: 1 } } },
    } } });
    const file = path.join(folder, 'updates.jsonl');
    await fs.writeFile(file, `${line(at, 'p1')}\n${line(at + 5_000, 'p2')}\n`);
    const live = await liveTurns(new GrokSource(home), workspace, at - HOUR, at + HOUR);
    expect(live).toEqual(await importedTurns(new GrokUpdatesCollector(home), file));
    expect(live).toEqual([JSON.stringify(['grok-session-1', at]), JSON.stringify(['grok-session-1', at + 5_000])]);
  });

  it('Kimi: KimiSource and KimiWireCollector agree on session id and turn time', async () => {
    const cwd = path.join(home, 'workspace');
    const sessionDir = path.join(home, 'sessions', 'wd_hash', 'session_a4');
    const agent = path.join(sessionDir, 'agents', 'main');
    await fs.mkdir(agent, { recursive: true });
    await fs.writeFile(path.join(sessionDir, 'state.json'), JSON.stringify({ id: 'session_a4', version: 2, cwd }));
    await fs.writeFile(path.join(home, 'session_index.jsonl'), `${JSON.stringify({ sessionId: 'session_a4', sessionDir, workDir: cwd })}\n`);
    const at = Date.parse('2026-12-04T13:00:00Z');
    const usage = { inputOther: 11, inputCacheRead: 22, inputCacheCreation: 3, output: 4 };
    const records = [
      { type: 'metadata', protocol_version: '1.5', created_at: at },
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'prompt-1', time: at },
      { type: 'usage.record', agentId: 'main', usageScope: 'turn', time: at + 1, model: 'kimi-code/kimi-for-coding', usage },
      { type: 'turn.ended', agentId: 'main', turnId: 0, time: at + 5 },
      { type: 'prompt.completed', agentId: 'main', promptId: 'prompt-1', finishedAt: new Date(at + 10).toISOString() },
    ];
    const file = path.join(agent, 'wire.jsonl');
    await fs.writeFile(file, records.map((record) => `${JSON.stringify(record)}\n`).join(''));
    // The collector only reads a wire log once it has settled.
    const collector = new KimiWireCollector(home, () => Date.now() + 2 * HOUR);
    const live = await liveTurns(new KimiSource(home), cwd, at - HOUR, at + HOUR);
    expect(live).toEqual(await importedTurns(collector, file));
    expect(live).toEqual([JSON.stringify(['session_a4', at + 5])]);
  });

  const itDb = openCodeDriver() ? it : it.skip;
  itDb('OpenCode: OpenCodeSource and OpenCodeDbCollector agree on session id and turn time', async () => {
    const Driver = openCodeDriver();
    if (!Driver) throw new Error('no SQLite driver');
    const workspace = path.resolve(os.tmpdir(), 'a4-opencode-work');
    const file = path.join(home, 'opencode', 'opencode.db');
    await fs.mkdir(path.dirname(file), { recursive: true });
    const db = new Driver(file);
    const at = Date.parse('2026-12-04T13:00:00Z');
    db.exec('CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT); CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT)');
    db.prepare('INSERT INTO session VALUES (?, ?, ?)').run('ses_a4', workspace, 'Task');
    const message = (created: number) => JSON.stringify({ role: 'assistant', time: { created, completed: created + 2_000 },
      tokens: { input: 10, output: 4, reasoning: 1, cache: { read: 6, write: 2 } }, cost: 0.01, modelID: 'gpt-5', providerID: 'openai' });
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('msg_1', 'ses_a4', at, message(at));
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('msg_2', 'ses_a4', at + 7_000, message(at + 7_000));
    db.close();
    const live = await liveTurns(new OpenCodeSource(home), workspace, at - HOUR, at + HOUR);
    expect(live).toEqual(await importedTurns(new OpenCodeDbCollector(home, () => at + DAY), file));
    expect(live).toEqual([JSON.stringify(['ses_a4', at]), JSON.stringify(['ses_a4', at + 7_000])]);
  });
});

interface TestDatabase { exec(sql: string): void; prepare(sql: string): { run(...args: (string | number | null)[]): void }; close(): void }
type TestDatabaseCtor = new (file: string) => TestDatabase;

/** The native driver OpenCode's reader and collector use, or null when it is not built for this runtime. */
function openCodeDriver(): TestDatabaseCtor | null {
  try {
    const Driver = require('better-sqlite3') as TestDatabaseCtor;
    new Driver(':memory:').close();
    return Driver;
  } catch {
    // degradation-audit: optional-capability - the native driver is not built for this runtime; the OpenCode turn identity case skips.
    return null;
  }
}
