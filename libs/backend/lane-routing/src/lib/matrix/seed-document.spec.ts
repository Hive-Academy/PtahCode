import { parseSeedDocument } from './seed-document';

const identity = { sourceId: 'test-board', benchmarkModel: 'Model A', benchmarkEffort: null };
const row = {
  ...identity,
  taskKind: 'implement',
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
