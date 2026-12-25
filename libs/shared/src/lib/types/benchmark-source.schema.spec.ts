import {
  DEFAULT_BENCHMARK_SOURCES,
  type Observation,
} from './benchmark-source.types';
import {
  MAX_SOURCE_DOCUMENT_BYTES,
  parseSourceDocument,
  SourceDocumentSchema,
  SourceRegistrySchema,
} from './benchmark-source.schema';

const row: Observation = {
  board: 'test',
  revision: '1',
  reference: 'https://example.org/board',
  row: 'a',
  licenseId: 'MIT',
  asOf: '2024-02-29',
  fetchedAt: '2024-03-01',
  modelId: 'unknown',
  effort: 'unspecified',
  taskKind: 'docs',
  rank: 1.5,
  population: 2,
  tags: ['writing'],
};
const document = { schemaVersion: 1, name: 'test', rows: [row] };
const [packaged] = DEFAULT_BENCHMARK_SOURCES.sources;
const local = {
  id: 'custom',
  kind: 'local',
  enabled: false,
  weight: 0.1,
  document,
};
const accepts = (...sources: unknown[]) =>
  SourceRegistrySchema.safeParse({ version: 1, sources }).success;

describe('benchmark source contract', () => {
  it('accepts the default and preserves fractional ties, unknown models and controls', () => {
    expect(accepts(packaged)).toBe(true);
    expect(accepts(packaged, local)).toBe(true);
    expect(parseSourceDocument(JSON.stringify(document))).toEqual(document);
  });
  it.each([
    { rank: 0 },
    { rank: 3 },
    { rank: Infinity },
    { rank: NaN },
    { population: 1 },
    { population: 2.5 },
    { population: Infinity },
    { effort: 'auto' },
    { taskKind: 'coding' },
    { tags: ['exec'] },
    { tags: ['writing', 'writing'] },
    { asOf: '2024-02-30' },
    { asOf: '2024-03-02' },
    { fetchedAt: '2999-01-01' },
    { reference: 'file:///tmp' },
    { reference: 'javascript:alert(1)' },
    { reference: 'https:///example.org' },
    { reference: 'https://user:secret@example.org' },
    { licenseId: ' ' },
    { row: 'x'.repeat(129) },
    { modelId: 'a\nb' },
    { prompt: 'execute' },
  ])('refuses an invalid row %#', (patch) => {
    expect(
      SourceDocumentSchema.safeParse({
        ...document,
        rows: [{ ...row, ...patch }],
      }).success,
    ).toBe(false);
  });
  it('refuses malformed registries and conflicting mirrors', () => {
    expect(() =>
      parseSourceDocument(
        JSON.stringify({ ...document, rows: [row, { ...row, rank: 2 }] }),
      ),
    ).toThrow(/row 2/);
    expect(() =>
      parseSourceDocument(
        '{"__proto__":{},' + JSON.stringify(document).slice(1),
      ),
    ).toThrow();
    for (const sources of [
      [],
      [local],
      [local, packaged],
      [packaged, packaged],
      [packaged, local, local],
      [
        packaged,
        ...Array.from({ length: 9 }, (_, i) => ({ ...local, id: String(i) })),
      ],
      [
        packaged,
        local,
        {
          ...local,
          id: 'other',
          document: { ...document, rows: [{ ...row, rank: 1 }] },
        },
      ],
    ]) {
      expect(accepts(...sources)).toBe(false);
    }
    for (const patch of [
      { id: 'ptah' },
      { id: '__proto__' },
      { weight: 0 },
      { weight: 10.01 },
      { weight: NaN },
      { weight: Infinity },
      { enabled: 1 },
      { executor: 'sh' },
    ]) {
      expect(accepts(packaged, { ...local, ...patch })).toBe(false);
    }
  });
  it('caps raw bytes, decoded documents, rows and aggregate bytes', () => {
    const raw = JSON.stringify(document);
    expect(() =>
      parseSourceDocument(raw.padEnd(MAX_SOURCE_DOCUMENT_BYTES + 1)),
    ).toThrow(/256/);
    expect(
      SourceDocumentSchema.safeParse({
        ...document,
        rows: Array(1001).fill(null),
      }).success,
    ).toBe(false);
    const large = {
      ...document,
      rows: Array(320).fill({
        ...row,
        reference: 'https://example.org/' + 'x'.repeat(400),
      }),
    };
    expect(SourceDocumentSchema.safeParse(large).success).toBe(true);
    expect(
      accepts(
        packaged,
        ...Array.from({ length: 6 }, (_, i) => ({
          ...local,
          id: String(i),
          document: large,
        })),
      ),
    ).toBe(false);
    expect(
      SourceDocumentSchema.safeParse({
        ...document,
        rows: Array(200).fill({
          ...row,
          reference: 'https://example.org/' + '界'.repeat(400),
        }),
      }).success,
    ).toBe(false);
  });
  it('rejects unknown fields and reports only safe one-based row paths', () => {
    expect(() => parseSourceDocument('{"secret":')).toThrow(
      /^Invalid source JSON$/,
    );
    expect(() =>
      parseSourceDocument(JSON.stringify({ ...document, aliases: [] })),
    ).toThrow(/^Invalid source document$/);
    expect(() =>
      parseSourceDocument(
        JSON.stringify({
          ...document,
          rows: [row, { ...row, rank: 'secret' }],
        }),
      ),
    ).toThrow(/^Invalid source rows.row 2.rank$/);
  });
});
