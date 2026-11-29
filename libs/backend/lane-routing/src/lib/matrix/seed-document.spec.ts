import { OUTCOME_TASK_KINDS } from '@ptah-extension/shared';
import { STALENESS_AGE_MS } from '../routing-constants';
import { CapabilityMatrixSchema, MatrixCellSchema, MatrixCellsSchema } from './matrix.schema';
import { FAMILY_PROFILE_MODEL } from './matrix.types';
import { compileSeed, isStale } from './seed-source';
import { parseSeedDocument } from './seed-document';

const identity = { sourceId: 'test-board', benchmarkModel: 'Model A', benchmarkEffort: null };
const row = {
  ...identity,
  taskKind: 'implement' as const,
  value: { score: 80 },
  sourceRow: 'results/1',
  sourceRef: 'Fixture dataset',
  note: 'Fixture implementation task',
  fetchedAt: '2026-01-03',
  asOf: '2026-01-01',
  licenseId: 'NOASSERTION',
};
const alias = { ...identity, evidenceRef: 'Fixture catalog', targets: [{ family: 'test', model: 'a' }] };
const gap = { family: 'test', models: ['b'], reason: 'No row', checkedSources: ['Fixture dataset'] };
const doc = { schemaVersion: 1, generatedAt: '2026-01-03', rows: [row], aliases: [alias], gaps: [gap] };
const parse = (input: unknown) => parseSeedDocument(input, 'fixture.json', Date.UTC(2026, 0, 4));

describe('parseSeedDocument', () => {
  it('compiles a versioned document and preserves informational gaps', () => {
    const result = parse(JSON.stringify(doc));
    expect(result).toMatchObject({ whollyInvalid: false, validRows: 1, reasons: [], gaps: [gap] });
    expect(result.matrix.profiles[0]?.cells).toMatchObject({
      implement: { score: 80 }, review: { kind: 'unknown' },
    });
  });

  it.each([
    ['taskKind', 'other'], ['value', {}], ['value', { score: 101 }], ['value', { label: 'best' }],
    ['sourceId', 'invalid id'], ['sourceRef', ''], ['sourceRow', 1], ['note', ' '],
    ['licenseId', 'not declared'], ['benchmarkModel', null], ['benchmarkEffort', false],
    ['fetchedAt', 'yesterday'], ['asOf', '2026-02-31'], ['fetchedAt', '2025-12-31'],
  ])('rejects a bad %s and retains the valid row', (field, value) => {
    const result = parse({ ...doc, rows: [{ ...row, [field]: value }, row] });
    expect(result).toMatchObject({ whollyInvalid: false, validRows: 1, rejected: { invalidRow: 1 } });
    expect(result.reasons).toEqual([expect.stringContaining(`fixture.json rows[0].${field}`)]);
    expect(result.matrix).toEqual(parse(doc).matrix);
  });

  it.each([
    ['{private text', 'unparseable JSON'],
    [{ ...doc, schemaVersion: 2 }, 'schemaVersion'],
    [{ ...doc, generatedAt: 'bad' }, 'generatedAt'],
    [{ ...doc, rows: {} }, 'rows'],
  ])('reports malformed input without echoing its contents', (input, reason) => {
    const result = parse(input);
    expect(result.whollyInvalid).toBe(true);
    expect(result.reasons).toEqual([expect.stringContaining(reason)]);
  });

  it('keeps ranking data when an informational gap is malformed', () => {
    const result = parse({ ...doc, gaps: [gap, { ...gap, models: 'invalid' }] });
    expect(result).toMatchObject({ whollyInvalid: false, invalidGaps: 1, gaps: [gap] });
    expect(result.matrix).toEqual(parse(doc).matrix);
  });


  it('returns fresh profiles on every parse', () => {
    const first = parse(doc).matrix;
    const second = parse(doc).matrix;
    expect(second).toEqual(first);
    expect(second.profiles[0]).not.toBe(first.profiles[0]);
  });
  it('accepts the empty fallback', () => {
    expect(parse({ schemaVersion: 1, rows: [], aliases: [] })).toMatchObject({
      whollyInvalid: false, reasons: [], matrix: { profiles: [] },
    });
  });

  it('rejects orphan, malformed, and repeated aliases independently', () => {
    const result = parse({ ...doc, aliases: [
      { ...alias, benchmarkModel: 'model a' }, { ...alias, evidenceRef: undefined },
      { ...alias, targets: [] }, alias, alias,
    ] });
    expect(result.rejected).toMatchObject({ invalidAlias: 3, duplicateAlias: 1 });
    expect(result.reasons).toHaveLength(4);
    expect(result.matrix).toEqual(parse(doc).matrix);
  });

  it('rejects both uses of one source row across kinds', () => {
    const result = parse({ ...doc, rows: [row, { ...row, taskKind: 'review' }] });
    expect(result).toMatchObject({
      whollyInvalid: true, validRows: 0, rejected: { copiedTaskKind: 2 }, matrix: { profiles: [] },
    });
    expect(result.reasons.filter(reason => reason.includes('copied-task-kind'))).toHaveLength(2);
  });

  it('caps reasons while counting every invalid row', () => {
    const result = parse({ ...doc, rows: Array.from({ length: 25 }, () => null) });
    expect(result).toMatchObject({ whollyInvalid: true, rejected: { invalidRow: 25 } });
    expect(result.reasons).toHaveLength(20);
  });
});

const NOW = Date.UTC(2026, 9, 15);

const unknownCells = {
  plan: { kind: 'unknown' },
  implement: { kind: 'unknown' },
  review: { kind: 'unknown' },
  research: { kind: 'unknown' },
  tests: { kind: 'unknown' },
  docs: { kind: 'unknown' },
};

const seedCell = {
  kind: 'value',
  score: 80,
  source: 'seed',
  sourceRef: row.sourceRef,
  asOf: row.asOf,
  stale: true,
  note: row.note,
  sourceId: row.sourceId,
  licenseId: 'NOASSERTION',
  fetchedAt: row.fetchedAt,
  sourceRow: row.sourceRow,
};

function matrixWith(...profiles: unknown[]) {
  return { version: 1, profiles };
}

describe('compileSeed', () => {
  const compilerAlias = { ...identity, targets: alias.targets };

  it('drops a row with no exact alias match', () => {
    const result = compileSeed(
      [{ ...row, benchmarkModel: row.benchmarkModel.toLowerCase() }],
      [compilerAlias],
      NOW,
    );
    expect(result.dropped.noAlias).toBe(1);
    expect(result.matrix.profiles).toHaveLength(0);
  });

  it('drops an invalid row', () => {
    const result = compileSeed([{ ...row, licenseId: ' ' }], [compilerAlias], NOW);
    expect(result.dropped.invalid).toBe(1);
  });

  it('keeps the first of two rows for the same key', () => {
    const second = { ...row, value: { score: 10 } };
    const result = compileSeed([row, second], [compilerAlias], NOW);
    expect(result.dropped.duplicate).toBe(1);
    expect(result.matrix.profiles[0].cells.implement).toMatchObject({
      score: 80,
    });
  });

  it('counts an occupied target while filling a new target from the same row', () => {
    const second = { ...row, benchmarkModel: 'another model', value: { score: 55 } };
    const targets = [compilerAlias.targets[0], { ...compilerAlias.targets[0], effort: 'high' }];
    const result = compileSeed(
      [row, second],
      [compilerAlias, { ...compilerAlias, benchmarkModel: second.benchmarkModel, targets }],
      NOW,
    );
    expect(result.dropped).toEqual({ noAlias: 0, duplicate: 1, invalid: 0 });
    expect(result.matrix.profiles).toMatchObject([
      { cells: { implement: { score: 80 } } },
      { effort: 'high', cells: { implement: { score: 55 } } },
    ]);
  });

  it('fills one kind per row and keeps effort buckets apart', () => {
    const aliases = [
      {
        ...compilerAlias,
        targets: [{ ...compilerAlias.targets[0], effort: 'high' }, ...compilerAlias.targets],
      },
    ];
    const result = compileSeed(
      [row, { ...row, taskKind: 'review', value: { score: 55 } }],
      aliases,
      NOW,
    );
    expect(result.dropped).toEqual({ noAlias: 0, duplicate: 0, invalid: 0 });
    expect(result.matrix.profiles).toHaveLength(2);
    expect(CapabilityMatrixSchema.safeParse(result.matrix).success).toBe(true);
    for (const profile of result.matrix.profiles) {
      expect(profile.cells.review).toMatchObject({ score: 55 });
      expect(profile.cells.plan).toEqual({ kind: 'unknown' });
    }
  });
});

describe('isStale', () => {
  const asOf = '2026-02-17';
  const asOfMs = Date.parse(asOf);

  it('is not stale at exactly the staleness age', () => {
    expect(isStale(asOf, asOfMs + STALENESS_AGE_MS)).toBe(false);
  });

  it('is stale one millisecond past the staleness age', () => {
    expect(isStale(asOf, asOfMs + STALENESS_AGE_MS + 1)).toBe(true);
  });

  it('accepts an ISO date-time', () => {
    expect(isStale('2026-10-01T12:00:00.000Z', NOW)).toBe(false);
  });

  it('treats an unparseable date as stale', () => {
    expect(isStale('not a date', NOW)).toBe(true);
  });
});

describe('matrix schema', () => {
  it('has exactly one cell key per outcome task kind', () => {
    expect(Object.keys(MatrixCellsSchema.shape).sort()).toEqual(
      [...OUTCOME_TASK_KINDS].sort(),
    );
  });

  it('accepts a family-level profile with user and local cells', () => {
    const result = CapabilityMatrixSchema.safeParse(
      matrixWith({
        family: 'codex',
        model: FAMILY_PROFILE_MODEL,
        cells: {
          ...unknownCells,
          review: {
            kind: 'value',
            score: 70,
            source: 'user',
            asOf: '2026-10-01',
            stale: false,
          },
          tests: {
            kind: 'value',
            score: 60,
            source: 'local',
            asOf: '2026-10-10T08:30:00.000Z',
            stale: false,
            sampleCount: 5,
          },
        },
      }),
    );
    expect(result.success).toBe(true);
  });

  it('rejects a missing task kind and names the entry', () => {
    const withoutDocs = Object.fromEntries(
      Object.entries(unknownCells).filter(([kind]) => kind !== 'docs'),
    );
    const result = CapabilityMatrixSchema.safeParse(
      matrixWith({ family: 'codex', model: '*', cells: withoutDocs }),
    );
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual([
      'profiles',
      0,
      'cells',
      'docs',
    ]);
  });

  it('rejects an unknown task kind', () => {
    const result = CapabilityMatrixSchema.safeParse(
      matrixWith({
        family: 'codex',
        model: '*',
        cells: { ...unknownCells, architecture: { kind: 'unknown' } },
      }),
    );
    expect(result.success).toBe(false);
  });

  it('rejects a duplicate profile key and names the entry', () => {
    const profile = {
      family: 'codex',
      model: 'future-codex-model',
      cells: unknownCells,
    };
    const result = CapabilityMatrixSchema.safeParse(
      matrixWith(profile, profile),
    );
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['profiles', 1, 'model']);
  });

  it('keeps profiles with the same model in different families apart', () => {
    const result = CapabilityMatrixSchema.safeParse(
      matrixWith(
        { family: 'z-ai', model: 'glm-5', cells: unknownCells },
        { family: 'ollama-cloud', model: 'glm-5', cells: unknownCells },
      ),
    );
    expect(result.success).toBe(true);
  });

  it('keeps profiles with different effort apart', () => {
    const base = { family: 'z-ai', model: 'glm-5', cells: unknownCells };
    const result = CapabilityMatrixSchema.safeParse(
      matrixWith(base, { ...base, effort: 'high' }, { ...base, effort: 'high' }),
    );
    expect(result.success).toBe(false);
    expect(result.error?.issues).toHaveLength(1);
    expect(result.error?.issues[0]?.path).toEqual(['profiles', 2, 'model']);
  });

  it('rejects a blank family or model', () => {
    expect(
      CapabilityMatrixSchema.safeParse(
        matrixWith({ family: ' ', model: '*', cells: unknownCells }),
      ).success,
    ).toBe(false);
    expect(
      CapabilityMatrixSchema.safeParse(
        matrixWith({ family: 'codex', model: '', cells: unknownCells }),
      ).success,
    ).toBe(false);
  });

  it('rejects an unsupported version', () => {
    expect(
      CapabilityMatrixSchema.safeParse({ version: 2, profiles: [] }).success,
    ).toBe(false);
  });

  it.each([
    ['a fractional score', { ...seedCell, score: 72.5 }],
    ['a score above the scale', { ...seedCell, score: 101 }],
    ['a negative score', { ...seedCell, score: -1 }],
    ['a seed value without a source', { ...seedCell, sourceRef: undefined }],
    ['a seed value without a note', { ...seedCell, note: undefined }],
    ['a seed value without a source id', { ...seedCell, sourceId: undefined }],
    ['a seed value without a license', { ...seedCell, licenseId: undefined }],
    ['a seed value without fetchedAt', { ...seedCell, fetchedAt: undefined }],
    ['a seed value without a source row', { ...seedCell, sourceRow: undefined }],
    [
      'a user value with a seed-only field',
      { ...seedCell, source: 'user' },
    ],
    ['a seed value with a sample count', { ...seedCell, sampleCount: 9 }],
    [
      'a user value with a sample count',
      { ...seedCell, source: 'user', sampleCount: 9 },
    ],
    [
      'a local value without a sample count',
      { ...seedCell, source: 'local', sourceRef: undefined },
    ],
    [
      'a local value below the minimum sample count',
      {
        ...seedCell,
        source: 'local',
        sourceRef: undefined,
        sampleCount: 0,
      },
    ],
    [
      'a local value with an external source',
      { ...seedCell, source: 'local', sampleCount: 5 },
    ],
    ['an unknown source', { ...seedCell, source: 'vendor' }],
    ['a malformed asOf', { ...seedCell, asOf: '17/02/2026' }],
    ['a missing stale flag', { ...seedCell, stale: undefined }],
    ['an extra field', { ...seedCell, label: 'strong' }],
    ['an unknown cell with a score', { kind: 'unknown', score: 50 }],
    ['an unknown kind', { kind: 'guess' }],
  ])('rejects %s', (_name, cell) => {
    expect(MatrixCellSchema.safeParse(cell).success).toBe(false);
  });

  it('accepts a well-formed seed cell', () => {
    expect(MatrixCellSchema.safeParse(seedCell).success).toBe(true);
  });
});
