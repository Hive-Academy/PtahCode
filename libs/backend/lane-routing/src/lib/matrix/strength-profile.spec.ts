import {
  DEFAULT_BENCHMARK_SOURCES,
  type Observation,
  type SourceEntry,
} from '@ptah-extension/shared';
import { STALENESS_AGE_MS } from '../routing-constants';
import { ModelRegistry } from './model-registry';
import {
  rankScore,
  StrengthProfileIndex,
  type StrengthQuery,
} from './strength-profile';

const today = '2025-01-01';
const now = Date.parse(today);
const query: StrengthQuery = {
  family: 'codex',
  nativeId: 'gpt-6.3-astra',
  effort: 'high',
  taskKind: 'implement',
};
function row(board: string, patch: Partial<Observation> = {}): Observation {
  return {
    board,
    revision: '1',
    reference: 'https://example.org/',
    row: 'a',
    licenseId: 'MIT',
    asOf: today,
    fetchedAt: today,
    modelId: query.nativeId,
    effort: 'high',
    taskKind: 'implement',
    rank: 1,
    population: 2,
    tags: ['backend'],
    ...patch,
  };
}
function local(
  id: string,
  rows: Observation[],
  weight = 1,
  enabled = true,
): SourceEntry {
  return {
    id,
    kind: 'local',
    enabled,
    weight,
    document: { schemaVersion: 1, name: id, rows },
  };
}
function index(...sources: SourceEntry[]) {
  return new StrengthProfileIndex({
    version: 1,
    sources: [...DEFAULT_BENCHMARK_SOURCES.sources, ...sources],
  });
}

describe('strength resolution', () => {
  it('normalizes opposite directions and mean occupied ranks for ties', () => {
    expect(rankScore(1, 4)).toBe(80);
    expect(rankScore(1, 4, 'lower')).toBe(20);
    expect(rankScore(1.5, 4)).toBe(70);
    expect(rankScore(3.5, 4, 'lower')).toBe(70);
    expect(rankScore(2.5, 4)).toBe(50);
    expect(() => rankScore(1, 1)).toThrow();
    expect(() => rankScore(3, 2)).toThrow();
    expect(() => rankScore(NaN, 2)).toThrow();
  });
  it('averages boards before weighting 80 and 20 at 3:1, ignoring disabled and irrelevant sources', () => {
    const result = index(
      local('a', [row('one'), row('two')], 3),
      local('b', [row('three', { rank: 2 })]),
      local('c', [row('four')], 10, false),
      local('d', [row('five', { taskKind: 'review' })], 9),
    ).resolve(query, now);
    expect(result).toMatchObject({
      score: 65,
      confidence: 1,
      match: 'exact',
      estimatedEffort: false,
      tags: ['backend'],
    });
    expect(result.contributions).toEqual(
      ['one', 'two', 'three'].map((board) => ({
        sourceId: board === 'three' ? 'b' : 'a',
        board,
        row: 'a',
        asOf: today,
      })),
    );
  });
  it('counts repeated board evidence once and rejects conflicting mirrors', () => {
    const a = row('a');
    const result = index(
      local('x', [a, { ...a, row: 'b' }, row('b', { rank: 2 })]),
      local('y', [a], 10),
    ).resolve(query, now);
    expect(result.score).toBe(50);
    expect(result.contributions).toHaveLength(3);
    expect(() =>
      index(local('x', [a]), local('y', [{ ...a, rank: 2 }])),
    ).toThrow(/Conflicting/);
  });
  it('uses derived packaged scores directly and respects source switches', () => {
    const packaged = { ...row('p'), score: 73 };
    const enabled = new StrengthProfileIndex(DEFAULT_BENCHMARK_SOURCES, [
      packaged,
    ]);
    expect(enabled.resolve(query, now).score).toBe(73);
    const disabled = new StrengthProfileIndex(
      {
        version: 1,
        sources: [
          { id: 'ptah', kind: 'packaged', enabled: false, weight: 1 },
          local('x', [row('a')], 1, false),
        ],
      },
      [packaged],
    );
    expect(disabled.resolve(query, now)).toMatchObject({
      score: 50,
      confidence: 0,
      tags: [],
      contributions: [],
    });
  });
  it('shrinks each stale row by publication date, rounding only after combining', () => {
    const data = index(
      local('x', [row('x', { asOf: '2024-01-01' }), row('y')]),
    );
    expect(data.resolve(query, now)).toMatchObject({
      score: 69,
      confidence: 0.625,
    });
    const fresh = index(local('a', [row('x')]));
    expect(fresh.resolve(query, now + STALENESS_AGE_MS).score).toBe(80);
    expect(fresh.resolve(query, now + STALENESS_AGE_MS + 1)).toMatchObject({
      score: 58,
      confidence: 0.25,
      tags: [],
    });
  });
  it('prefers exact identity, then the nearest explicit predecessor', () => {
    const near = row('near', { modelId: 'gpt-6.2-astra' });
    const far = row('far', { modelId: 'gpt-6-astra', rank: 2 });
    expect(index(local('a', [near, far])).resolve(query, now)).toMatchObject({
      score: 70,
      confidence: 0.65,
      match: 'lineage',
    });
    expect(
      index(
        local('a', [near, far, row('own', { effort: 'unspecified' })]),
      ).resolve(query, now),
    ).toMatchObject({
      score: 61,
      confidence: 0.35,
      estimatedEffort: true,
      match: 'exact',
      tags: [],
    });
  });
  it('uses the same-series median across distinct models only', () => {
    const models = new ModelRegistry(
      ['a', 'b', 'c', 'd', 'e'].map((id) => ({
        id,
        lineage: id,
        series: id === 'e' ? 'other' : 'one',
        aliases: [{ family: 'test', nativeId: id }],
      })),
    );
    const rows = ['a', 'b', 'c', 'e'].map((modelId) =>
      row(modelId, {
        modelId,
        rank: modelId === 'a' || modelId === 'e' ? 2 : 1,
      }),
    );
    const data = new StrengthProfileIndex(
      {
        version: 1,
        sources: [...DEFAULT_BENCHMARK_SOURCES.sources, local('s', rows)],
      },
      [],
      models,
    );
    expect(
      data.resolve({ ...query, family: 'test', nativeId: 'd' }, now),
    ).toMatchObject({ match: 'series', score: 62, confidence: 0.4, tags: [] });
  });
  it('reports unknown rows and keeps unsupported aliases and unrelated models neutral', () => {
    const data = index(local('x', [row('a'), row('b', { modelId: 'fake' })]));
    expect(data.unmatchedBySource).toEqual({ ptah: 0, x: 1 });
    for (const patch of [
      { nativeId: 'fake' },
      { family: 'other' },
      { nativeId: 'gpt-6-sol' },
    ]) {
      expect(data.resolve({ ...query, ...patch }, now)).toMatchObject({
        score: 50,
        tags: [],
        contributions: [],
      });
    }
  });
  it('chooses exact effort, then nearest supported with ties toward lower, then unspecified', () => {
    const data = index(
      local('x', [
        row('a', { effort: 'medium' }),
        row('b', { effort: 'xhigh', rank: 2 }),
        row('c', { effort: 'unspecified' }),
      ]),
    );
    expect(data.resolve({ ...query, effort: 'xhigh' }, now)).toMatchObject({
      score: 20,
      estimatedEffort: false,
    });
    expect(data.resolve(query, now)).toMatchObject({
      score: 65,
      estimatedEffort: true,
      confidence: 0.5,
    });
    expect(
      data.resolve({ ...query, supportedEfforts: ['high', 'xhigh'] }, now)
        .score,
    ).toBe(35);
    expect(
      data.resolve({ ...query, supportedEfforts: ['high'] }, now),
    ).toMatchObject({ score: 61, estimatedEffort: true });
  });
  it('labels generic queries, limits tags and honors fixed effort', () => {
    const data = index(
      local('x', [
        row('a', {
          modelId: 'gemini-4-hydrogen',
          tags: ['testing', 'frontend', 'backend', 'research'],
        }),
        row('b', { effort: 'max' }),
      ]),
    );
    expect(data.resolve({ ...query, effort: undefined }, now)).toMatchObject({
      effort: 'unspecified',
      score: 65,
      estimatedEffort: true,
    });
    expect(
      data.resolve(
        {
          ...query,
          family: 'antigravity',
          nativeId: 'gemini-4-neon-high',
          effort: 'low',
        },
        now,
      ),
    ).toMatchObject({
      match: 'lineage',
      effort: 'high',
      score: 70,
      tags: ['testing', 'frontend', 'backend'],
    });
  });
});
