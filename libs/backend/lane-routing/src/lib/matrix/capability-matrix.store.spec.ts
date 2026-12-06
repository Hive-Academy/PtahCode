import { join } from 'node:path';
import {
  LANE_DEFAULT_MODEL,
  SUBAGENT_LANE_ID,
  type LaneOutcomeReader,
  type LaneOutcomeSummary,
  type OutcomeTaskKind,
} from '@ptah-extension/shared';
import type { IFileSystemProvider } from '@ptah-extension/platform-core';
import {
  NEUTRAL_SCORE,
  OUTCOME_WINDOW_MS,
  SEED_LABEL_SCORE,
  STALENESS_AGE_MS,
} from '../routing-constants';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import { isStale } from './seed-source';
import { CAPABILITY_SEED_ASSET } from './seed/capability-seed.asset';
import { parseSeedDocument } from './seed-document';
import {
  FAMILY_PROFILE_MODEL,
  type MatrixCell,
  type MatrixProfile,
  type ValueMatrixCell,
} from './matrix.types';
import { AUTOMATIC_MATRIX_MODEL } from './local-derivation';
import {
  CapabilityMatrixStore,
  EMPTY_CAPABILITY_MATRIX_TEXT,
  MATRIX_INVALID_PREFIX,
  NO_OUTCOME_HISTORY_REASON,
  OUTCOMES_UNAVAILABLE_REASON,
  OUTCOMES_READER_ABSENT_REASON,
  capabilityMatrixUserPath,
  capabilityMatrixViewPath,
  type CapabilityMatrixSnapshot,
  type MatrixOutcomeQuery,
} from './capability-matrix.store';

const HOME = join('C:', 'ptah-home');
const USER_PATH = capabilityMatrixUserPath(HOME);
const VIEW_PATH = capabilityMatrixViewPath(HOME);
const NOW = Date.parse('2026-10-15T00:00:00.000Z');
const SEED_PATH = join(HOME, 'routing', 'capability-seed.json');
const SEED_NOTE = 'Test benchmark result';
const SEED_SOURCE_REF = 'https://example.test/benchmark';

function seedFixture(score = 80, effort?: 'high') {
  const key = { sourceId: 'test', benchmarkModel: 'GLM-5', benchmarkEffort: effort ?? null };
  return {
    schemaVersion: 1,
    rows: [{
      ...key, sourceRef: SEED_SOURCE_REF, sourceRow: effort ?? 'model', taskKind: 'implement',
      asOf: '2026-02-17', fetchedAt: '2026-02-18', note: SEED_NOTE,
      licenseId: 'NOASSERTION', value: { score },
    }],
    aliases: [{ ...key, evidenceRef: SEED_SOURCE_REF, targets: [{ family: 'z-ai', model: 'glm-5', effort }] }],
  };
}

function coded(message: string, code: string): Error {
  const error = new Error(message);
  Object.assign(error, { code });
  return error;
}

function unsupported(method: string): never {
  throw new Error(`${method} is not used by CapabilityMatrixStore`);
}

class MemoryFiles implements IFileSystemProvider {
  readonly files = new Map<string, string>();
  readonly writes: string[] = [];
  readonly reads: string[] = [];
  readonly failReads = new Map<string, Error>();

  async readFile(path: string): Promise<string> {
    this.reads.push(path);
    const failure = this.failReads.get(path);
    if (failure !== undefined) throw failure;
    const text = this.files.get(path);
    if (text === undefined) throw coded(`ENOENT: ${path}`, 'ENOENT');
    return text;
  }

  async writeFile(path: string, content: string): Promise<void> {
    this.writes.push(path);
    this.files.set(path, content);
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  readFileBytes(_path: string): Promise<Uint8Array> {
    return unsupported('readFileBytes');
  }

  writeFileBytes(_path: string, _content: Uint8Array): Promise<void> {
    return unsupported('writeFileBytes');
  }

  readDirectory(_path: string): Promise<never> {
    return unsupported('readDirectory');
  }

  stat(_path: string): Promise<never> {
    return unsupported('stat');
  }

  lstat(_path: string): Promise<never> { return unsupported('lstat'); }
  realpath(_path: string): Promise<string> { return unsupported('realpath'); }
  readFileBoundedNoFollow(_path: string, _maxBytes: number): Promise<never> { return unsupported('readFileBoundedNoFollow'); }

  rename(_source: string, _destination: string): Promise<void> { return unsupported('rename'); }

  delete(_path: string, _options?: { recursive?: boolean }): Promise<void> {
    return unsupported('delete');
  }

  createDirectory(_path: string): Promise<void> {
    return unsupported('createDirectory');
  }

  createDirectoryExclusive(_path: string): Promise<void> {
    return unsupported('createDirectoryExclusive');
  }

  writeFileExclusive(_path: string, _content: string): Promise<void> {
    return unsupported('writeFileExclusive');
  }

  copy(
    _source: string,
    _destination: string,
    _options?: { overwrite?: boolean },
  ): Promise<void> {
    return unsupported('copy');
  }

  findFiles(
    _pattern: string,
    _exclude?: string[],
    _maxResults?: number,
    _cwd?: string,
  ): Promise<string[]> {
    return unsupported('findFiles');
  }

  createFileWatcher(
    _pattern: string,
    _options?: { exclude?: string[]; cwd?: string },
  ): never {
    return unsupported('createFileWatcher');
  }
}

function unknownCells(): MatrixProfile['cells'] {
  return {
    plan: { kind: 'unknown' },
    implement: { kind: 'unknown' },
    review: { kind: 'unknown' },
    research: { kind: 'unknown' },
    tests: { kind: 'unknown' },
    docs: { kind: 'unknown' },
  };
}

function profile(
  family: string,
  model: string,
  cells: Partial<MatrixProfile['cells']> = {},
): MatrixProfile {
  return { family, model, cells: { ...unknownCells(), ...cells } };
}

function userCell(
  score: number,
  asOf = '2026-10-01',
  stale = false,
  sourceRef?: string,
): ValueMatrixCell {
  const cell: ValueMatrixCell = {
    kind: 'value',
    score,
    source: 'user',
    asOf,
    stale,
  };
  if (sourceRef !== undefined) return { ...cell, sourceRef };
  return cell;
}

function summary(
  partial: Pick<
    LaneOutcomeSummary,
    'runId' | 'family' | 'model' | 'taskKind' | 'verdict' | 'endedAt'
  > &
    Partial<LaneOutcomeSummary>,
): LaneOutcomeSummary {
  return {
    runId: partial.runId,
    laneId: partial.laneId ?? 'codex',
    family: partial.family,
    model: partial.model,
    taskKind: partial.taskKind,
    verdict: partial.verdict,
    failureClass: null,
    finalReview: partial.finalReview ?? null,
    reviseRounds: 0,
    durationMs: null,
    endedAt: partial.endedAt,
    routingSource: 'ranking',
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    effort: partial.effort,
  };
}

function deliveredRuns(count: number, model = 'glm-5'): LaneOutcomeSummary[] {
  return Array.from({ length: count }, (_, index) =>
    summary({
      runId: `local-${model}-${index}`,
      family: 'z-ai',
      model,
      taskKind: 'implement',
      verdict: 'delivered',
      endedAt: NOW - (count - index) * 1000,
    }),
  );
}

interface ReaderDouble {
  readonly reader: LaneOutcomeReader;
  readonly calls: { laneId: string; sinceMs: number }[];
}

function outcomeReader(options: {
  persistent?: boolean;
  summaries?: readonly LaneOutcomeSummary[];
  persistThrows?: boolean;
  readThrows?: boolean;
}): ReaderDouble {
  const calls: { laneId: string; sinceMs: number }[] = [];
  const reader: LaneOutcomeReader = {
    isPersistent: () => {
      if (options.persistThrows === true) {
        throw new Error('persistence failed');
      }
      return options.persistent ?? true;
    },
    recentOutcomes: (laneId, window) => {
      calls.push({ laneId, sinceMs: window.sinceMs });
      if (options.readThrows === true) {
        return Promise.reject(new Error('outcome read failed'));
      }
      return Promise.resolve(options.summaries ?? []);
    },
    recentWorkspaceOutcomes: () => Promise.resolve(options.summaries ?? []),
  };
  return { reader, calls };
}

function warningsOf(): { logger: LaneRoutingLogger; warnings: string[] } {
  const warnings: string[] = [];
  const logger: LaneRoutingLogger = {
    debug: () => undefined,
    info: () => undefined,
    warn: (message) => {
      warnings.push(message);
    },
    error: () => undefined,
  };
  return { logger, warnings };
}

function harness(
  options: {
    reader?: LaneOutcomeReader;
    home?: string;
  } = {},
): {
  store: CapabilityMatrixStore;
  files: MemoryFiles;
  warnings: string[];
} {
  const files = new MemoryFiles();
  files.files.set(join(options.home ?? HOME, 'routing', 'capability-seed.json'), JSON.stringify(seedFixture()));
  const { logger, warnings } = warningsOf();
  const store = new CapabilityMatrixStore({
    fileSystem: files,
    ptahHomeDir: options.home ?? HOME,
    outcomeReader: options.reader,
    logger,
  });
  return { store, files, warnings };
}

function writeUser(
  files: MemoryFiles,
  profiles: readonly MatrixProfile[],
): void {
  files.files.set(USER_PATH, JSON.stringify({ version: 1, profiles }));
}

function load(
  store: CapabilityMatrixStore,
  outcomeQueries: readonly MatrixOutcomeQuery[] = [],
  nowMs = NOW,
): Promise<CapabilityMatrixSnapshot> {
  return store.load({ nowMs, outcomeQueries });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function viewCell(
  text: string,
  family: string,
  model: string,
  kind: OutcomeTaskKind,
): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || !Array.isArray(parsed['profiles'])) {
    throw new Error('view profiles missing');
  }
  for (const profile of parsed['profiles']) {
    if (!isRecord(profile)) continue;
    if (profile['family'] !== family || profile['model'] !== model) continue;
    const cells = profile['cells'];
    if (!isRecord(cells)) throw new Error('view cells missing');
    const cell = cells[kind];
    if (!isRecord(cell)) throw new Error(`view cell ${kind} missing`);
    return cell;
  }
  throw new Error(`view profile ${family}/${model} missing`);
}

function valueCell(cell: MatrixCell): ValueMatrixCell {
  if (cell.kind !== 'value') throw new Error('expected a value cell');
  return cell;
}

describe('CapabilityMatrixStore', () => {
  it('shows learned cells on a fresh read and does not create the user template', async () => {
    const { store, files } = harness({ reader: outcomeReader({ summaries: deliveredRuns(5) }).reader });
    const view = await store.readMergedView();
    const profile = view.profiles.find((entry) => entry.family === 'z-ai' && entry.model === 'glm-5');
    expect(profile?.cells.implement).toMatchObject({ kind: 'value', source: 'local', sampleCount: 5 });
    expect(files.writes).toEqual([]);
  });
  it('reads a typed merged view with unknown cells and local sample counts', async () => {
    const { store } = harness({ reader: outcomeReader({ summaries: deliveredRuns(5) }).reader });
    await load(store, [{ laneId: 'codex', subagent: false }]);
    const view = await store.readMergedView();
    const profile = view.profiles.find((entry) => entry.family === 'z-ai' && entry.model === 'glm-5');
    expect(profile?.cells.plan).toEqual({ kind: 'unknown' });
    expect(profile?.cells.implement).toMatchObject({ kind: 'value', source: 'local', sampleCount: 5 });
  });
  it('resolves an unseen family to the neutral score (Req 6.4)', async () => {
    const { store } = harness();
    const snapshot = await load(store);
    const resolved = snapshot.resolve('not-a-family', 'missing', 'implement');
    expect(resolved).toMatchObject({
      cell: { kind: 'unknown' },
      score: NEUTRAL_SCORE,
      noProfile: true,
      profileModel: FAMILY_PROFILE_MODEL,
    });
    expect(snapshot.resolve('z-ai', 'glm-5', 'plan')).toMatchObject({
      cell: { kind: 'unknown' },
      score: NEUTRAL_SCORE,
      noProfile: true,
    });
  });

  it('keeps a user value over the seed and over later local rows (Req 6.5)', async () => {
    const { store, files } = harness({
      reader: outcomeReader({ summaries: deliveredRuns(5) }).reader,
    });
    writeUser(files, [
      profile('z-ai', 'glm-5', {
        implement: userCell(42, '2026-10-01', false, 'editor'),
      }),
    ]);
    const first = await load(store, [{ laneId: 'codex', subagent: false }]);
    expect(
      valueCell(first.resolve('z-ai', 'glm-5', 'implement').cell),
    ).toMatchObject({
      score: 42,
      source: 'user',
      sourceRef: 'editor',
    });
    const later = Date.parse('2026-02-17T00:00:00.000Z') + STALENESS_AGE_MS + 1;
    const second = await load(
      store,
      [{ laneId: 'codex', subagent: false }],
      later,
    );
    expect(
      valueCell(second.resolve('z-ai', 'glm-5', 'implement').cell).score,
    ).toBe(42);
    expect(second.resolve('z-ai', 'glm-5', 'implement').cell).toMatchObject({
      source: 'user',
    });
  });

  it('exposes independent score layers for the resolved profile without changing the effective cell', async () => {
    const { store, files } = harness({
      reader: outcomeReader({ summaries: deliveredRuns(5) }).reader,
    });
    writeUser(files, [
      profile('z-ai', 'glm-5', { implement: userCell(42, '2026-10-01') }),
      profile('z-ai', FAMILY_PROFILE_MODEL, { implement: userCell(70) }),
    ]);
    const snapshot = await load(store, [{ laneId: 'codex', subagent: false }]);
    const exact = snapshot.resolve('z-ai', 'glm-5', 'implement');
    expect(exact.layers).toEqual({
      user: expect.objectContaining({ source: 'user', score: 42 }),
      local: expect.objectContaining({ source: 'local', score: 87, sampleCount: 5 }),
      seed: expect.objectContaining({ source: 'seed', score: 80 }),
    });
    expect(exact.cell).toEqual(exact.layers?.user);
    expect(snapshot.resolve('z-ai', 'missing', 'implement')).toMatchObject({
      profileModel: FAMILY_PROFILE_MODEL,
      layers: { user: expect.objectContaining({ score: 70 }) },
    });
    expect(snapshot.resolve('z-ai', 'missing', 'implement').layers?.seed).toBeUndefined();
    expect(snapshot.resolve('z-ai', 'glm-5', 'plan').layers).toEqual({});
  });

  it('resolves pair profiles before model-wide profiles in each layer and excludes them from the view', async () => {
    const { store, files } = harness();
    const base = seedFixture();
    const high = seedFixture(95, 'high');
    files.files.set(SEED_PATH, JSON.stringify({
      ...base, rows: [...base.rows, ...high.rows], aliases: [...base.aliases, ...high.aliases],
    }));
    writeUser(files, [
      profile('z-ai', 'glm-5', { implement: userCell(42), plan: userCell(73) }),
      { ...profile('z-ai', 'glm-5', { implement: userCell(64) }), effort: 'high' },
      { ...profile('z-ai', 'glm-5', { implement: userCell(35) }), effort: 'low' },
      { ...profile('z-ai', 'effort-only', { implement: userCell(71) }), effort: 'high' },
    ]);

    const off = await load(store);
    const before = files.files.get(VIEW_PATH);
    const on = await store.load({ nowMs: NOW, outcomeQueries: [], choice: true });
    expect(on.resolvePair?.('z-ai', 'glm-5', 'implement', 'high')?.layers).toMatchObject({
      user: { score: 64 },
      seed: { score: 95 },
    });
    expect(on.resolvePair?.('z-ai', 'glm-5', 'plan', 'high')?.layers).toMatchObject({
      user: { score: 73 },
    });
    expect(on.resolvePair?.('z-ai', 'glm-5', 'implement', 'low')?.layers).toMatchObject({
      user: { score: 35 },
      seed: { score: 80 },
    });
    expect(on.resolvePair?.('z-ai', 'glm-5', 'implement', 'medium')?.layers).toMatchObject({
      user: { score: 42 },
      seed: { score: 80 },
    });
    expect(on.resolvePair?.('z-ai', 'effort-only', 'implement', 'high')).toMatchObject({
      score: 71,
      profileModel: 'effort-only',
    });
    expect(on.resolve('z-ai', 'effort-only', 'implement').noProfile).toBe(true);
    const ordinary = on.resolve('z-ai', 'glm-5', 'implement');
    expect(ordinary.layers).toMatchObject({ user: { score: 42 }, seed: { score: 80 } });
    expect(off.resolve('z-ai', 'glm-5', 'implement')).toEqual(ordinary);
    expect(files.files.get(VIEW_PATH)).toBe(before);
    const view = await store.readMergedView();
    expect(view.profiles.map(({ model }) => model)).toEqual(['glm-5']);
    expect(view.profiles[0]?.cells.implement).toMatchObject({ source: 'user', score: 42 });
    expect(on.evidence?.cells()).toEqual([]);
  });

  it('replaces the seed with blended local cells (Req 6.6, Req 8)', async () => {
    const four = harness({
      reader: outcomeReader({ summaries: deliveredRuns(4) }).reader,
    });
    const fourSnapshot = await load(four.store, [
      { laneId: 'codex', subagent: false },
    ]);
    // Four delivered runs blend with the seed prior 80: round(1200/14).
    expect(
      valueCell(fourSnapshot.resolve('z-ai', 'glm-5', 'implement').cell),
    ).toMatchObject({
      source: 'local',
      score: 86,
      sampleCount: 4,
    });

    const ready = harness({
      reader: outcomeReader({ summaries: deliveredRuns(5) }).reader,
    });
    const snapshot = await load(ready.store, [
      { laneId: 'codex', subagent: false },
    ]);
    // Five delivered runs blend with the seed prior 80: round(1300/15).
    expect(
      valueCell(snapshot.resolve('z-ai', 'glm-5', 'implement').cell),
    ).toMatchObject({
      source: 'local',
      score: 87,
      sampleCount: 5,
    });
    expect(snapshot.reasons).toEqual([]);
  });

  it('rejects a user file whose source is not user and names the entry (Req 6.7)', async () => {
    const { store, files } = harness({
      reader: outcomeReader({ summaries: [] }).reader,
    });
    writeUser(files, [profile('z-ai', 'glm-5', { implement: userCell(42) })]);
    await load(store);

    writeUser(files, [
      profile('z-ai', 'glm-5', {
        implement: {
          kind: 'value',
          score: 80,
          source: 'seed',
          sourceRef: SEED_SOURCE_REF,
          sourceId: 'swe-bench-verified',
          licenseId: 'NOASSERTION',
          fetchedAt: '2026-10-14',
          sourceRow: 'GLM-5 high',
          asOf: '2026-02-17',
          stale: true,
          note: SEED_NOTE,
        },
      }),
    ]);
    const seeded = await load(store);
    expect(seeded.reasons).toEqual([
      `${MATRIX_INVALID_PREFIX} family "z-ai" model "glm-5" task "implement" source must be "user" (found "seed")`,
    ]);
    expect(
      valueCell(seeded.resolve('z-ai', 'glm-5', 'implement').cell).score,
    ).toBe(42);

    writeUser(files, [
      profile('codex', 'gpt-5', {
        review: {
          kind: 'value',
          score: 70,
          source: 'local',
          asOf: '2026-10-10T00:00:00.000Z',
          stale: false,
          sampleCount: 5,
        },
      }),
    ]);
    const local = await load(store);
    expect(local.reasons[0]).toContain(
      'family "codex" model "gpt-5" task "review" source must be "user" (found "local")',
    );
    expect(
      valueCell(local.resolve('z-ai', 'glm-5', 'implement').cell).score,
    ).toBe(42);
  });

  it('rejects a malformed edit by name and keeps the last valid matrix (Req 6.7)', async () => {
    const { store, files, warnings } = harness({
      reader: outcomeReader({ summaries: [] }).reader,
    });
    writeUser(files, [
      profile('z-ai', 'glm-5', {
        implement: userCell(42),
        plan: userCell(70),
      }),
    ]);
    await load(store);

    writeUser(files, [
      profile('z-ai', 'glm-5', {
        implement: { ...userCell(42), score: 101 },
        plan: userCell(99),
      }),
    ]);
    const malformed = await load(store);
    expect(
      malformed.reasons.some(
        (reason) =>
          reason.startsWith(MATRIX_INVALID_PREFIX) &&
          reason.includes('family "z-ai"') &&
          reason.includes('model "glm-5"') &&
          reason.includes('task "implement"'),
      ),
    ).toBe(true);
    expect(malformed.resolve('z-ai', 'glm-5', 'implement').score).toBe(42);
    expect(malformed.resolve('z-ai', 'glm-5', 'plan').score).toBe(70);

    files.files.set(USER_PATH, '{');
    const invalid = await load(store);
    expect(invalid.reasons).toEqual([
      `${MATRIX_INVALID_PREFIX} capability-matrix.json (not valid JSON)`,
    ]);
    expect(invalid.reasons.join(' ')).not.toContain('Unexpected');
    expect(warnings.length).toBeGreaterThan(0);
    expect(invalid.resolve('z-ai', 'glm-5', 'implement').score).toBe(42);

    writeUser(files, [
      profile('z-ai', 'glm-5', { implement: userCell(42) }),
      profile('z-ai', 'glm-5', { implement: userCell(7) }),
    ]);
    const duplicate = await load(store);
    expect(
      duplicate.reasons.some(
        (reason) =>
          reason.includes('family "z-ai"') && reason.includes('model "glm-5"'),
      ),
    ).toBe(true);
    expect(duplicate.resolve('z-ai', 'glm-5', 'implement').score).toBe(42);
  });

  it('caps named rejections and still names the entries it shows (Req 6.7)', async () => {
    const { store, files } = harness({
      reader: outcomeReader({ summaries: [] }).reader,
    });
    const localCell: ValueMatrixCell = {
      kind: 'value',
      score: 80,
      source: 'local',
      asOf: '2026-10-10T00:00:00.000Z',
      stale: false,
      sampleCount: 5,
    };
    const everyKind = {
      plan: localCell,
      implement: localCell,
      review: localCell,
      research: localCell,
      tests: localCell,
      docs: localCell,
    };
    writeUser(
      files,
      ['a', 'b', 'c', 'd'].map((family) => profile(family, 'm', everyKind)),
    );
    const snapshot = await load(store);
    expect(snapshot.reasons).toHaveLength(21);
    expect(snapshot.reasons[0]).toContain('family "a" model "m" task "plan"');
    expect(snapshot.reasons[20]).toBe(
      `${MATRIX_INVALID_PREFIX} 4 more entries`,
    );
    expect(
      snapshot.reasons.some(
        (reason) =>
          reason.includes('family "a"') && reason.includes('task "docs"'),
      ),
    ).toBe(true);
    expect(
      snapshot.reasons.some(
        (reason) =>
          reason.includes('family "d"') && reason.includes('task "docs"'),
      ),
    ).toBe(false);
  });

  it('writes the view with provenance only when its content changes (Req 6.8)', async () => {
    const { store, files } = harness();
    const first = await load(store);
    expect(files.files.get(USER_PATH)).toBe(EMPTY_CAPABILITY_MATRIX_TEXT);
    expect(files.writes.filter((path) => path === USER_PATH)).toEqual([
      USER_PATH,
    ]);
    expect(files.reads.filter((path) => path === USER_PATH)).toHaveLength(1);
    const seedCell = viewCell(
      files.files.get(VIEW_PATH) ?? '',
      'z-ai',
      'glm-5',
      'implement',
    );
    expect(seedCell).toMatchObject({
      kind: 'value',
      source: 'seed',
      sourceRef: SEED_SOURCE_REF,
      asOf: '2026-02-17',
      stale: true,
      sampleCount: null,
      note: SEED_NOTE,
    });
    expect(
      viewCell(files.files.get(VIEW_PATH) ?? '', 'z-ai', 'glm-5', 'plan'),
    ).toEqual({
      kind: 'unknown',
    });
    expect(first.resolve('z-ai', 'glm-5', 'implement').cell).toMatchObject({
      source: 'seed',
      stale: isStale('2026-02-17', NOW),
    });

    const viewWrites = files.writes.filter((path) => path === VIEW_PATH).length;
    await load(store);
    expect(files.writes.filter((path) => path === USER_PATH)).toEqual([
      USER_PATH,
    ]);
    expect(files.writes.filter((path) => path === VIEW_PATH)).toHaveLength(
      viewWrites,
    );
    expect(files.reads.filter((path) => path === USER_PATH)).toHaveLength(2);
    expect(files.reads.filter((path) => path === VIEW_PATH)).toHaveLength(1);

    const restarted = new CapabilityMatrixStore({
      fileSystem: files,
      ptahHomeDir: HOME,
      logger: warningsOf().logger,
    });
    await load(restarted);
    expect(files.writes.filter((path) => path === VIEW_PATH)).toHaveLength(
      viewWrites,
    );

    writeUser(files, [
      profile('z-ai', 'glm-5', {
        implement: userCell(42, '2020-01-01', false, 'editor'),
      }),
    ]);
    const edited = await load(store);
    expect(
      files.writes.filter((path) => path === VIEW_PATH).length,
    ).toBeGreaterThan(viewWrites);
    expect(files.writes.filter((path) => path === USER_PATH)).toEqual([
      USER_PATH,
    ]);
    const shown = viewCell(
      files.files.get(VIEW_PATH) ?? '',
      'z-ai',
      'glm-5',
      'implement',
    );
    expect(shown).toMatchObject({
      source: 'user',
      sourceRef: 'editor',
      asOf: '2020-01-01',
      stale: true,
      sampleCount: null,
    });
    expect(files.files.get(USER_PATH)).toContain('"stale":false');
    expect(edited.resolve('z-ai', 'glm-5', 'implement').cell).toMatchObject({
      stale: isStale('2020-01-01', NOW),
    });
  });

  it('falls back to the family profile for lane-default, auto and an unknown model', async () => {
    const { store, files } = harness();
    writeUser(files, [
      profile('z-ai', FAMILY_PROFILE_MODEL, { implement: userCell(70) }),
      profile('z-ai', LANE_DEFAULT_MODEL, { implement: userCell(11) }),
      profile('z-ai', AUTOMATIC_MATRIX_MODEL, { implement: userCell(12) }),
    ]);
    const snapshot = await load(store);
    expect(
      snapshot.resolve('z-ai', LANE_DEFAULT_MODEL, 'implement'),
    ).toMatchObject({
      score: 70,
      profileModel: FAMILY_PROFILE_MODEL,
    });
    expect(
      snapshot.resolve('z-ai', AUTOMATIC_MATRIX_MODEL, 'implement').score,
    ).toBe(70);
    expect(snapshot.resolve('z-ai', 'other-model', 'implement')).toMatchObject({
      score: 70,
      profileModel: FAMILY_PROFILE_MODEL,
    });
    expect(snapshot.resolve('z-ai', 'glm-5', 'implement').cell).toMatchObject({
      source: 'seed',
      score: SEED_LABEL_SCORE.strong,
    });
  });

  it('puts lane-default outcomes on the family profile', async () => {
    const doubled = outcomeReader({
      summaries: deliveredRuns(5, LANE_DEFAULT_MODEL),
    });
    const { store } = harness({ reader: doubled.reader });
    const snapshot = await load(store, [{ laneId: 'codex', subagent: false }]);
    expect(snapshot.outcomeFigures('codex', 'implement')).toEqual({
      laneId: 'codex',
      taskKind: 'implement',
      delivered: 5,
      failed: 0,
    });
    expect(snapshot.outcomeFigures('codex', 'review')).toBeNull();
    expect(doubled.calls).toEqual([
      { laneId: 'codex', sinceMs: NOW - OUTCOME_WINDOW_MS },
    ]);
    // The family profile has no seed, so the prior is 50: round(1000/15).
    expect(
      snapshot.resolve('z-ai', LANE_DEFAULT_MODEL, 'implement').cell,
    ).toMatchObject({
      source: 'local',
      score: 67,
      sampleCount: 5,
    });
    expect(
      snapshot.resolve('z-ai', LANE_DEFAULT_MODEL, 'implement').profileModel,
    ).toBe(FAMILY_PROFILE_MODEL);
  });

  it('shares one outcome read per load and gates choice evidence and figure keys on choice mode', async () => {
    const summaries: LaneOutcomeSummary[] = [
      ...deliveredRuns(1).map((run) => ({ ...run, effort: 'high' as const })),
      summary({
        runId: 'failed-medium',
        family: 'z-ai',
        model: 'glm-5',
        taskKind: 'implement',
        verdict: 'failed',
        effort: 'medium',
        endedAt: NOW,
      }),
    ];
    const { reader, calls } = outcomeReader({ summaries });
    const { store } = harness({ reader });
    const input = { nowMs: NOW, outcomeQueries: [{ laneId: 'codex', subagent: false }] };
    const off = await store.load(input);
    const explicitOff = await store.load({ ...input, choice: false });
    const on = await store.load({ ...input, choice: true });

    for (const snapshot of [off, explicitOff]) {
      // plan-part-GHI.md H3 carries supported pair effort in both ranking modes.
      expect(Object.keys(snapshot)).toEqual(['reasons', 'diagnoseCatalog', 'outcomeFigures', 'resolve', 'resolvePair', 'seedStale']);
      expect(snapshot.outcomeFigures('codex', 'implement')).toEqual({
        laneId: 'codex', taskKind: 'implement', delivered: 1, failed: 1,
      });
    }
    expect(on.outcomeFigures('codex', 'implement')).toBeNull();
    expect(on.outcomeFigures('codex', 'implement', 'glm-5', 'high')).toEqual({
      laneId: 'codex', taskKind: 'implement', model: 'glm-5', effort: 'high', delivered: 1, failed: 0,
    });
    expect(on.outcomeFigures('codex', 'implement', 'glm-5', 'medium')).toEqual({
      laneId: 'codex', taskKind: 'implement', model: 'glm-5', effort: 'medium', delivered: 0, failed: 1,
    });
    expect(on.evidence?.cell({ family: 'z-ai', model: 'glm-5', effort: 'high', taskKind: 'implement' })?.funnel)
      .toMatchObject({ delivered: 1, failed: 0 });
    expect(on.evidence?.routedRuns('codex', 'implement')).toBe(2);
    expect(on.resolve('z-ai', 'glm-5', 'implement')).toEqual(off.resolve('z-ai', 'glm-5', 'implement'));
    expect(calls).toEqual(Array.from({ length: 3 }, () => ({
      laneId: 'codex', sinceMs: NOW - OUTCOME_WINDOW_MS,
    })));
  });

  it('skips local cells when the outcome store is not persistent', async () => {
    const doubled = outcomeReader({
      persistent: false,
      summaries: deliveredRuns(5),
    });
    const { store } = harness({ reader: doubled.reader });
    const snapshot = await load(store, [{ laneId: 'codex', subagent: false }]);
    expect(doubled.calls).toEqual([]);
    expect(snapshot.reasons).toEqual([NO_OUTCOME_HISTORY_REASON]);
    expect(snapshot.outcomeFigures('codex', 'implement')).toBeNull();
    expect(snapshot.resolve('z-ai', 'glm-5', 'implement').cell).toMatchObject({
      source: 'seed',
    });
  });

  it('flags seedStale only when a seed cell is past the staleness age (R10.3)', async () => {
    const { files } = harness();
    const store = new CapabilityMatrixStore({ fileSystem: files, ptahHomeDir: HOME });
    const fresh = Date.parse('2026-02-20T00:00:00.000Z');
    expect(isStale('2026-02-17', fresh)).toBe(false);
    expect(isStale('2026-02-17', NOW)).toBe(true);
    expect((await store.load({ nowMs: fresh, outcomeQueries: [] })).seedStale).toBe(false);
    expect((await store.load({ nowMs: NOW, outcomeQueries: [] })).seedStale).toBe(true);
  });

  it('reports the unmatched seed profile in both direct catalog results and debug logs', async () => {
    const { files } = harness();
    const { logger } = warningsOf();
    const debug = jest.spyOn(logger, 'debug');
    const store = new CapabilityMatrixStore({ fileSystem: files, ptahHomeDir: HOME, logger });
    files.files.set(SEED_PATH, JSON.stringify(seedFixture(80, 'high')));
    const result = await store.load({
      nowMs: NOW,
      outcomeQueries: [],
      catalogLanes: [{ family: 'z-ai', modelIds: ['glm-5'], effortsByModel: new Map([['glm-5', ['medium']]]) }],
    });
    expect(result.reasons).toContain('seed-catalog-unmatched: z-ai/glm-5/high');
    expect(debug).toHaveBeenCalledWith('[lane-routing] seed profiles with no installed lane', {
      unmatched: ['z-ai/glm-5/high'],
    });
  });

  it('names a missing or throwing outcome reader and still uses the seed', async () => {
    const absent = harness();
    const absentSnapshot = await load(absent.store);
    expect(absentSnapshot.reasons).toEqual([OUTCOMES_READER_ABSENT_REASON]);
    expect(absentSnapshot.outcomeFigures('codex', 'implement')).toBeNull();

    const doubled = outcomeReader({
      readThrows: true,
      summaries: deliveredRuns(5),
    });
    const { store, warnings } = harness({ reader: doubled.reader });
    const snapshot = await load(store, [{ laneId: 'codex', subagent: false }]);
    expect(snapshot.reasons).toEqual([OUTCOMES_UNAVAILABLE_REASON]);
    expect(snapshot.outcomeFigures('codex', 'implement')).toBeNull();
    expect(warnings).toContain('lane outcome read failed');
    expect(snapshot.resolve('z-ai', 'glm-5', 'implement').cell).toMatchObject({
      source: 'seed',
      score: SEED_LABEL_SCORE.strong,
    });
  });

  it('returns empty figures when the persistence check throws', async () => {
    const doubled = outcomeReader({ persistThrows: true });
    const { store, warnings } = harness({ reader: doubled.reader });
    const snapshot = await load(store, [{ laneId: 'codex', subagent: false }]);
    expect(snapshot.outcomeFigures('codex', 'implement')).toBeNull();
    expect(snapshot.reasons).toEqual([OUTCOMES_UNAVAILABLE_REASON]);
    expect(warnings).toContain('lane outcome persistence check failed');
    expect(doubled.calls).toEqual([]);
  });

  it('returns empty figures when the outcome reader returns a non-array', async () => {
    const reader: LaneOutcomeReader = {
      isPersistent: () => true,
      recentOutcomes: async () => null as unknown as LaneOutcomeSummary[],
    };
    const { store, warnings } = harness({ reader });
    const snapshot = await load(store, [{ laneId: 'codex', subagent: false }]);
    expect(snapshot.outcomeFigures('codex', 'implement')).toBeNull();
    expect(snapshot.reasons).toEqual([OUTCOMES_UNAVAILABLE_REASON]);
    expect(warnings).toContain('lane outcome read failed');
  });

  it('reads each lane once and uses the subagent lane id', async () => {
    const doubled = outcomeReader({ summaries: [] });
    const { store } = harness({ reader: doubled.reader });
    await load(store, [
      { laneId: 'codex', subagent: false },
      { laneId: 'codex', subagent: false },
      { laneId: 'subagent:researcher', subagent: true },
      { laneId: 'subagent:reviewer', subagent: true },
      { laneId: '   ', subagent: false },
    ]);
    expect(doubled.calls.map((call) => call.laneId).sort()).toEqual(
      ['codex', SUBAGENT_LANE_ID].sort(),
    );
    expect(
      doubled.calls.every((call) => call.sinceMs === NOW - OUTCOME_WINDOW_MS),
    ).toBe(true);
  });

  it('reloads valid seed rows and counts rejected entries', async () => {
    const { store, files, warnings } = harness();
    for (const score of [31, 65]) {
      const seed = seedFixture(score);
      files.files.set(SEED_PATH, JSON.stringify({ ...seed, rows: [...seed.rows, {}, null] }));
      const snapshot = await load(store);
      expect(snapshot.resolve('z-ai', 'glm-5', 'implement').score).toBe(score);
      expect(snapshot.reasons).toContain('seed-invalid: capability-seed.json invalidRow=2');
      expect(snapshot.reasons.some(reason => reason.includes('rows[1]'))).toBe(true);
    }
    expect(warnings.filter(message => message.includes('seed-invalid:'))).toHaveLength(1);
  });

  it('retains the last user score across an invalid edit and reloads a repair', async () => {
    const { files, store } = harness();
    files.files.set(SEED_PATH, JSON.stringify(seedFixture(31)));
    expect((await load(store)).resolve('z-ai', 'glm-5', 'implement').score).toBe(31);
    files.files.set(SEED_PATH, '{');
    const invalid = await load(store);
    expect(invalid.resolve('z-ai', 'glm-5', 'implement').score).toBe(31);
    expect(invalid.reasons).toContain('seed-invalid: capability-seed.json unparseable JSON');
    files.files.set(SEED_PATH, JSON.stringify(seedFixture(65)));
    const repaired = await load(store);
    expect(repaired.resolve('z-ai', 'glm-5', 'implement').score).toBe(65);
    expect(repaired.reasons).toEqual([OUTCOMES_READER_ABSENT_REASON]);
  });

  it('uses the packaged asset on an invalid first load and clears the user seed on deletion', async () => {
    const { files, store } = harness();
    const packaged = parseSeedDocument(CAPABILITY_SEED_ASSET, 'asset', NOW);
    const profile = packaged.matrix.profiles[0];
    if (!profile) throw new Error('expected packaged profile');
    const taskKinds: readonly OutcomeTaskKind[] = ['implement', 'review', 'research', 'plan', 'docs'];
    const task = taskKinds.find(kind => profile.cells[kind].kind === 'value');
    if (!task) throw new Error('expected packaged score');
    const resolvePackaged = (snapshot: CapabilityMatrixSnapshot) => profile.effort
      ? snapshot.resolvePair?.(profile.family, profile.model, task, profile.effort)?.cell
      : snapshot.resolve(profile.family, profile.model, task).cell;
    const input = { nowMs: NOW, outcomeQueries: [], choice: true };
    files.files.set(SEED_PATH, '{');
    const first = await store.load(input);
    expect(first.reasons).toContain('seed-invalid: capability-seed.json unparseable JSON');
    expect(resolvePackaged(first)).toEqual(profile.cells[task]);
    files.files.set(SEED_PATH, JSON.stringify(seedFixture(31)));
    expect((await store.load(input)).resolve('z-ai', 'glm-5', 'implement').score).toBe(31);
    files.files.delete(SEED_PATH);
    const missing = await store.load(input);
    expect(missing.reasons).toEqual([OUTCOMES_READER_ABSENT_REASON]);
    expect(resolvePackaged(missing)).toEqual(profile.cells[task]);
    files.files.set(SEED_PATH, '{');
    const invalid = await store.load(input);
    expect(invalid.reasons).toContain('seed-invalid: capability-seed.json unparseable JSON');
    expect(resolvePackaged(invalid)).toEqual(profile.cells[task]);
  });

  it('keeps the seed when the user file is missing or unreadable', async () => {
    const created = harness();
    const snapshot = await load(created.store);
    expect(snapshot.reasons).toEqual([OUTCOMES_READER_ABSENT_REASON]);
    expect(snapshot.resolve('z-ai', 'glm-5', 'implement').score).toBe(
      SEED_LABEL_SCORE.strong,
    );

    const blocked = harness();
    blocked.files.failReads.set(USER_PATH, coded('denied', 'EACCES'));
    const unreadable = await load(blocked.store);
    expect(unreadable.reasons).toContain(
      `${MATRIX_INVALID_PREFIX} capability-matrix.json (unreadable)`,
    );
    expect(blocked.files.writes.filter((path) => path === USER_PATH)).toEqual(
      [],
    );
    expect(blocked.warnings).toContain(
      'capability matrix user file could not be read',
    );
    expect(unreadable.resolve('z-ai', 'glm-5', 'implement').cell).toMatchObject(
      {
        source: 'seed',
      },
    );
  });

  it('refuses a blank home directory and a non-finite clock before any write', async () => {
    const blank = new MemoryFiles();
    expect(
      () =>
        new CapabilityMatrixStore({
          fileSystem: blank,
          ptahHomeDir: '   ',
        }),
    ).toThrow('ptahHomeDir must be the absolute ~/.ptah directory');
    const { store, files } = harness();
    await expect(
      store.load({ nowMs: Number.POSITIVE_INFINITY, outcomeQueries: [] }),
    ).rejects.toThrow('nowMs must be a finite epoch millisecond');
    expect(files.writes).toEqual([]);
  });
});
