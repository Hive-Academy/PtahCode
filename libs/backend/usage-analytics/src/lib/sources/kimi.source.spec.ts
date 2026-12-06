import 'reflect-metadata';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { KimiSource } from './kimi.source';
import { UsagePricingService } from '../usage-pricing.service';

const at = Date.parse('2026-12-04T13:00:00Z');
const model = 'kimi-code/kimi-for-coding';
const highspeed = 'kimi-code/kimi-for-coding-highspeed';
const metadata = { type: 'metadata', protocol_version: '1.5', created_at: at };
const buckets = { inputOther: 11, inputCacheRead: 22, inputCacheCreation: 3, output: 4 };

const prompt = (turnId: number, promptId?: string) => ({
  type: 'turn.prompt', agentId: 'main', turnId, promptId, time: at,
});
const usage = (time: number, modelId = model) => ({
  type: 'usage.record', agentId: 'main', usageScope: 'turn', time, model: modelId, usage: buckets,
});
const end = (turnId: number, time?: number) => ({ type: 'turn.ended', agentId: 'main', turnId, time });
const complete = (promptId: string, time: number) => ({
  type: 'prompt.completed', agentId: 'main', promptId, finishedAt: new Date(time).toISOString(),
});

describe('KimiSource', () => {
  let home: string;
  let cwd: string;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-kimi-'));
    cwd = path.join(home, 'workspace', 'child');
  });

  afterEach(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });

  async function writeSession(records: unknown[], options: {
    id?: string;
    cwd?: string;
    tail?: string;
    stateVersion?: number | null;
  } = {}) {
    const id = options.id ?? 'session_example';
    const directory = path.join(home, 'sessions', 'wd_workspace_hash', id);
    const agent = path.join(directory, 'agents', 'main');
    await fs.mkdir(agent, { recursive: true });
    if (options.stateVersion !== null) {
      await fs.writeFile(path.join(directory, 'state.json'), JSON.stringify({
        id, version: options.stateVersion ?? 2, cwd: options.cwd ?? cwd,
      }));
    }
    const wire = path.join(agent, 'wire.jsonl');
    const lines = records.map((record) => JSON.stringify(record)).join('\n');
    await fs.writeFile(wire, lines + '\n' + (options.tail ?? ''));
    return { directory, wire };
  }

  it('reports a missing session store as unavailable', async () => {
    const result = await new KimiSource(home).read('', at, at + 100);
    expect(result.status).toMatchObject({ sourceId: 'kimi-cli', status: 'unavailable' });
  });

  it('sums each usage record once and counts one request across exact models', async () => {
    await writeSession([
      metadata, prompt(0, 'prompt-first'), usage(at + 1),
      { type: 'event', event: { type: 'step.end', turnId: '0', step: 1, usage: buckets } },
      usage(at + 2),
      { type: 'event', event: { type: 'step.end', turnId: '0', step: 2, usage: buckets } },
      usage(at + 3, highspeed), end(0, at + 10),
      { type: 'token_counting.turn_recorded', tokens: 100_000 },
      complete('prompt-first', at + 11),
    ]);
    const result = await new KimiSource(home).read(path.dirname(cwd), at + 10, at + 11);
    expect(result.status).toMatchObject({ status: 'complete', scannedFiles: 1, malformedRecords: 0 });
    expect(result.contributions).toHaveLength(2);
    expect(result.contributions[0]).toMatchObject({
      providerId: 'kimi-cli', sourceId: 'kimi-cli', sessionId: 'session_example', workspaceRoot: cwd,
      nativePromptId: 'prompt-first', timestampMs: at + 10, modelId: model,
      inputUncachedTokens: 22, cacheReadTokens: 44, cacheWriteTokens: 6, outputTokens: 8, requestCount: 1,
    });
    expect(result.contributions[1]).toMatchObject({
      nativePromptId: 'prompt-first', timestampMs: at + 10, modelId: highspeed,
      inputUncachedTokens: 11, cacheReadTokens: 22, cacheWriteTokens: 3, outputTokens: 4, requestCount: 0,
    });
    expect(result.contributions[0]).not.toHaveProperty('reportedCostUsd');
    expect(result.contributions[0].key).not.toBe(result.contributions[1].key);
  });

  it('isolates resumed prompts and uses matching completion time when end time is missing', async () => {
    await writeSession([
      metadata, prompt(0, 'first'), usage(at + 1), end(0), complete('first', at + 10),
      prompt(0, 'second'), usage(at + 11), end(0, at + 20), complete('second', at + 21),
      prompt(2), usage(at + 22), end(2, at + 30),
    ]);
    const source = new KimiSource(home);
    const result = await source.read(cwd, at, at + 31);
    expect(result.contributions.map((fact) => fact.timestampMs)).toEqual([at + 10, at + 20, at + 30]);
    expect(result.contributions.map((fact) => fact.requestCount)).toEqual([1, 1, 1]);
    expect(result.contributions.map((fact) => fact.nativePromptId)).toEqual(['first', 'second', undefined]);
    expect(new Set(result.contributions.map((fact) => fact.key)).size).toBe(3);
    expect(result.status.status).toBe('complete');
    expect((await source.read(cwd, at + 10, at + 20)).contributions).toEqual([result.contributions[0]]);
  });

  it('preserves partial-tail usage and keeps its key when the file gains a terminal record', async () => {
    const records = [metadata, prompt(0, 'partial'), usage(at + 1), usage(at + 2)];
    const { wire } = await writeSession(records, { tail: '{"type":' });
    const source = new KimiSource(home);
    const partial = await source.read(cwd, at, at + 100);
    expect(partial.status).toMatchObject({ status: 'partial', malformedRecords: 1 });
    expect(partial.contributions).toHaveLength(1);
    expect(partial.contributions[0]).toMatchObject({
      nativePromptId: 'partial', timestampMs: at + 2, inputUncachedTokens: 22,
    });

    await fs.appendFile(wire, '"turn.ended","turnId":0,"time":' + (at + 10) + '}\n');
    const finished = await source.read(cwd, at, at + 100);
    expect(finished.status.status).toBe('complete');
    expect(finished.contributions).toEqual([{ ...partial.contributions[0], timestampMs: at + 10 }]);
  });

  it('excludes unsupported wire and session state versions', async () => {
    const records = [prompt(0, 'p1'), usage(at + 1), end(0, at + 10)];
    await writeSession([{ ...metadata, protocol_version: '2.0' }, ...records], { id: 'session_wire' });
    await writeSession([metadata, ...records], { id: 'session_state', stateVersion: 3 });
    const result = await new KimiSource(home).read(cwd, at, at + 100);
    expect(result.status).toMatchObject({ status: 'partial', malformedRecords: 2 });
    expect(result.contributions).toEqual([]);
  });

  it('uses a validated index fallback and limits reads to matching workspace trees', async () => {
    const records = [metadata, prompt(0, 'p1'), usage(at + 1), end(0, at + 10)];
    const fallback = await writeSession(records, { id: 'session_indexed', stateVersion: null });
    const invalid = await writeSession(records, { id: 'session_invalid', stateVersion: null });
    await writeSession(records, { id: 'session_sibling', cwd: path.dirname(cwd) + '-other' });
    await fs.writeFile(path.join(home, 'session_index.jsonl'), [
      { sessionId: 'session_indexed', sessionDir: fallback.directory, workDir: cwd },
      { sessionId: 'session_wrong', sessionDir: invalid.directory, workDir: cwd },
    ].map((row) => JSON.stringify(row)).join('\n'));

    const result = await new KimiSource(home).read(path.dirname(cwd), at, at + 100);
    expect(result.status).toMatchObject({ status: 'partial', scannedFiles: 1 });
    expect(result.contributions).toHaveLength(1);
    expect(result.contributions[0]).toMatchObject({ sessionId: 'session_indexed', workspaceRoot: cwd });
  });

  it('reports an unreadable index and keeps usage from sessions with valid state', async () => {
    const records = [metadata, prompt(0, 'p1'), usage(at + 1), end(0, at + 10)];
    await writeSession(records, { id: 'session_valid' });
    await writeSession(records, { id: 'session_needs_index', stateVersion: null });

    const result = await new KimiSource(home).read(cwd, at, at + 100);
    expect(result.status).toMatchObject({
      status: 'partial', scannedFiles: 1, reason: 'Kimi session index was unreadable or incomplete',
    });
    expect(result.contributions.map((fact) => fact.sessionId)).toEqual(['session_valid']);
  });

  it('skips unowned calls, mismatched terminal events, and invalid buckets', async () => {
    await writeSession([
      metadata, usage(at + 1), prompt(1, 'owned'),
      { ...usage(at + 2), turnId: 0 },
      { ...usage(at + 3), usage: { ...buckets, output: Number.MAX_SAFE_INTEGER + 1 } },
      usage(at + 4), end(0, at + 5), complete('other', at + 6),
      { type: null }, usage(at + 7), end(1, at + 8),
    ]);
    const result = await new KimiSource(home).read(cwd, at, at + 100);
    expect(result.status).toMatchObject({ status: 'partial', malformedRecords: 7 });
    expect(result.contributions).toHaveLength(1);
    expect(result.contributions[0]).toMatchObject({
      nativePromptId: 'owned', timestampMs: at + 8, inputUncachedTokens: 11, outputTokens: 4,
    });
  });

  it.each([model, highspeed])('prices a disk turn for %s at the D11 subscription estimate', async (modelId) => {
    const record = usage(at + 1, modelId);
    await writeSession([
      metadata, prompt(0, 'priced'),
      { ...record, usage: { inputOther: 11_000, inputCacheRead: 22_000, inputCacheCreation: 3_000, output: 4_000 } },
      end(0, at + 10),
    ]);
    const { contributions } = await new KimiSource(home).read(cwd, at, at + 100);
    expect(contributions).toHaveLength(1);
    expect(contributions[0]).toMatchObject({ modelId, cacheWriteTokens: 3_000 });

    const pricing = new UsagePricingService({ getPricing: jest.fn().mockResolvedValue(null), ensureHydrated: async () => false });
    const result = await pricing.price(contributions[0]);
    expect(result).toMatchObject({ costSource: 'model-priced', priceSource: 'bundled' });
    expect(result.costUsd).toBeCloseTo((11_000 * 0.63 + 22_000 * 0.15 + 4_000 * 3.5) / 1e6, 12);
  });

  it.each(['state.json', 'wire.jsonl'])('marks an oversized %s partial', async (name) => {
    const { directory, wire } = await writeSession([metadata, prompt(0), usage(at + 1), end(0, at + 2)]);
    await fs.truncate(name === 'state.json' ? path.join(directory, name) : wire, 64 * 1024 * 1024 + 1);
    const result = await new KimiSource(home).read(cwd, at, at + 100);
    expect(result.status.status).toBe('partial');
    expect(result.contributions).toEqual([]);
  });

  it('honors an aborted read', async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await new KimiSource(home).read('', at, at + 100, controller.signal);
    expect(result.status).toMatchObject({ status: 'partial', reason: 'time-budget' });
    expect(result.contributions).toEqual([]);
  });

  it('retains measured usage from a failed prompt as partial at its last recorded call', async () => {
    await writeSession([
      metadata, prompt(1, 'failed'), usage(at + 2),
      { ...end(1, at + 8), reason: 'failed' },
      { ...complete('failed', at + 9), reason: 'failed' },
    ]);
    const result = await new KimiSource(home).read(cwd, at, at + 100);
    expect(result.status).toMatchObject({ status: 'partial', malformedRecords: 0 });
    expect(result.contributions).toEqual([expect.objectContaining({ timestampMs: at + 2, nativePromptId: 'failed' })]);
  });
});
