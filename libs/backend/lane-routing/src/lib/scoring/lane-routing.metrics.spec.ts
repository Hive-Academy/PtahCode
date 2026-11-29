import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createMockSecretStorage, createMockStateStorage, createMockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import { DecisionCaller } from '../decision-model/decision-caller';
import { DecisionGuard } from '../decision-model/decision-guard';
import { DecisionModelConfig } from '../decision-model/decision-model.config';
import { SystemOneClient, type SystemOneFetch } from '../decision-model/system-one.client';
import { CAPABILITY_SEED_ASSET } from '../matrix/seed/capability-seed.asset';
import { matchSeedToCatalog } from '../matrix/seed-catalog-match';
import { parseSeedDocument } from '../matrix/seed-document';
import { recordMetric, SCORING_BASELINES } from './scoring.test-support';

const now = Date.UTC(2026, 10, 29);
const seed = parseSeedDocument(CAPABILITY_SEED_ASSET, 'packaged', now);
const codex = [
  'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6.1-terra',
  'gpt-6-sol', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-6-luna',
];
const gemini = 'gemini-4-hydrogen-high';
const catalog = [
  { family: 'codex', modelIds: codex, effortsByModel: new Map(codex.map(id => [id, ['max']])) },
  { family: 'antigravity', modelIds: [gemini], effortsByModel: new Map([[gemini, ['high']]]) },
  { family: 'kimi-code', modelIds: [] },
];

describe('lane routing scores', () => {
  it('pins a baseline for every lane-routing metric', () => {
    for (const id of [3, 4, 6, 7, 8, 10, 11] as const) expect(SCORING_BASELINES[id].baseline).toBeTruthy();
  });

  it('counts fresh installed families with cited seed profiles', () => {
    const { freshMatchedFamilies } = matchSeedToCatalog(seed.matrix, catalog, now);
    const pass = freshMatchedFamilies >= 2 && seed.gaps.some(gap => gap.family === 'kimi-code');
    recordMetric({ id: 6, ...SCORING_BASELINES[6], value: freshMatchedFamilies, pass });
    expect(pass).toBe(true);
  });

  it('traces compiled values to distinct cited source rows', () => {
    const rows = CAPABILITY_SEED_ASSET.rows;
    const distinct = new Set(rows.map(row => JSON.stringify([row.sourceRef, row.sourceRow, row.taskKind])));
    let total = 0;
    let cited = 0;
    for (const profile of seed.matrix.profiles) {
      for (const [kind, cell] of Object.entries(profile.cells)) {
        if (cell.kind !== 'value') continue;
        total++;
        if (cell.source === 'seed' && cell.sourceId && cell.licenseId && cell.fetchedAt &&
          cell.asOf && cell.sourceRef && cell.sourceRow && rows.some(row =>
            row.taskKind === kind && row.sourceRow === cell.sourceRow && row.sourceRef === cell.sourceRef &&
            row.sourceId === cell.sourceId && row.licenseId === cell.licenseId &&
            row.fetchedAt === cell.fetchedAt && row.asOf === cell.asOf)) cited++;
      }
    }
    const value = total ? 100 * cited / total : 0;
    const pass = value === 100 && distinct.size === rows.length && !seed.whollyInvalid &&
      Object.values(seed.rejected).every(count => count === 0);
    recordMetric({ id: 7, ...SCORING_BASELINES[7], value: value + '%', pass });
    expect(pass).toBe(true);
  });
});

describe('metric output', () => {
  let directory: string;
  let file: string;
  const original = process.env['PTAH_SCORING_OUT'];
  const row = { id: 6, ...SCORING_BASELINES[6], value: 2, pass: true } as const;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'ptah-scoring-'));
    file = join(directory, 'results.jsonl');
  });
  afterEach(() => {
    if (original === undefined) delete process.env['PTAH_SCORING_OUT'];
    else process.env['PTAH_SCORING_OUT'] = original;
    rmSync(directory, { recursive: true, force: true });
  });

  it('writes only when an output file is specified', () => {
    delete process.env['PTAH_SCORING_OUT'];
    recordMetric(row);
    expect(readdirSync(directory)).toEqual([]);
    process.env['PTAH_SCORING_OUT'] = file;
    recordMetric(row);
    expect(readFileSync(file, 'utf8')).toBe(JSON.stringify(row) + '\n');
  });

  it('renders in scoring order and fails for failed or missing rows', () => {
    const rows = Object.entries(SCORING_BASELINES).reverse().map(([id, labels]) => ({
      id: Number(id), ...labels, value: 1, pass: true,
    }));
    const render = () => {
      writeFileSync(file, rows.map(entry => JSON.stringify(entry)).join('\n'));
      return execFileSync(process.execPath, [
        resolve(__dirname, '../../../../../../scripts/routing-scoring-table.mjs'), file,
      ], { encoding: 'utf8', stdio: 'pipe' });
    };
    expect(render().trim().split('\n').slice(2).map(line => Number(line.split('|')[1])))
      .toEqual(Array.from({ length: 12 }, (_, index) => index + 1));
    rows[0].pass = false;
    expect(render).toThrow();
    rows.shift();
    expect(render).toThrow();
  });
});

it('counts System One POSTs for cold local and remote models under a short budget', async () => {
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const calls: { url: string; method: string }[] = [];
  const fetch: SystemOneFetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    const models = new URL(url).pathname === '/api/tags' ? [{ name: 'nimble:latest', size: 6e9 }] : [];
    return { ok: true, status: 200, text: async () => JSON.stringify({ models }) };
  };
  const caller = new DecisionCaller({
    config: new DecisionModelConfig(createMockWorkspaceProvider(), createMockSecretStorage(), createMockStateStorage(), logger),
    guard: new DecisionGuard(logger, { fetch, now: () => 1000, freeMemoryBytes: () => 16e9 }),
    logger,
    seams: { systemOne: options => new SystemOneClient(options, { fetch }) },
  });
  for (const locality of ['local', 'remote'] as const) {
    const baseUrl = locality === 'local' ? 'http://localhost:11434' : 'http://192.168.1.20:11434';
    const dispatch = caller.dispatchFor({
      kind: 'system-one', provider: 'ollama', selection: { kind: 'ollama', model: 'nimble' },
      target: { baseUrl, locality, model: 'nimble', probe: 'daemon', timeoutMs: 3000, timeoutExplicit: false },
    }, { signal: new AbortController().signal, remainingMs: () => 3000 });
    if (dispatch.kind !== 'system-one') throw new Error('Expected System One dispatch');
    const result = await dispatch.caller.decide({
      state: { request: 'classify', availableExecutors: {}, pastOutcomes: {} }, questions: {},
    });
    expect(calls).toContainEqual({ url: baseUrl + '/api/ps', method: 'GET' });
    expect(result).toMatchObject({ ok: false, cause: 'model-cold', skipped: 'model-cold' });
  }
  const value = calls.filter(call => call.method === 'POST' && new URL(call.url).pathname === '/v1/systemone').length;
  expect(value).toBe(0);
  recordMetric({ id: 10, ...SCORING_BASELINES[10], value, pass: value === 0 });
});
