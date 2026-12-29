import {
  BENCHMARK_EFFORTS,
  type Effort,
  type Observation,
  type OutcomeTaskKind,
  type SourceRegistry,
  type StrengthTag,
} from '@ptah-extension/shared';
import type { PackagedPrior, StrengthProfile } from './matrix.types';
import { MODEL_REGISTRY, type ModelRegistry } from './model-registry';
import { CAPABILITY_SEED } from './seed/capability-seed.asset';
import { isStale } from './seed-source';

const identityConfidence = { exact: 1, lineage: 0.65, series: 0.4 };

/** Rank is descending by metric, with ties occupying their mean rank.
 * Imported observations already use descending performance rank.
 */
export function rankScore(
  rank: number,
  population: number,
  direction: 'higher' | 'lower' = 'higher',
): number {
  if (
    !Number.isSafeInteger(population) ||
    population < 2 ||
    !Number.isFinite(rank) ||
    rank < 1 ||
    rank > population
  )
    throw new Error('Invalid benchmark rank');
  const better = direction === 'higher' ? population - rank : rank - 1;
  return 20 + 60 * (better / (population - 1));
}

export interface StrengthQuery {
  readonly family: string;
  readonly nativeId: string;
  readonly taskKind: OutcomeTaskKind;
  readonly effort?: Effort;
  readonly supportedEfforts?: readonly Effort[];
}

type Bucket = Observation['effort'];
type Match = StrengthProfile['match'];
interface Evidence {
  readonly sourceId: string;
  readonly weight: number;
  readonly prior: PackagedPrior;
}

function priorOf(row: Observation | PackagedPrior): PackagedPrior {
  if ('score' in row) {
    if (!Number.isFinite(row.score) || row.score < 0 || row.score > 100)
      throw new Error('Invalid packaged score');
    return row;
  }
  const { rank, population, ...metadata } = row;
  return { ...metadata, score: rankScore(rank, population) };
}

function identityOf(row: Observation | PackagedPrior): string {
  return JSON.stringify([row.board, row.revision, row.row]);
}

function signature(row: PackagedPrior): string {
  return JSON.stringify([
    row.modelId,
    row.taskKind,
    row.effort,
    row.score,
    row.asOf,
    row.reference,
    row.licenseId,
    [...row.tags].sort(),
  ]);
}

const packagedRows: readonly PackagedPrior[] = CAPABILITY_SEED.priors;
const packagedSignatures = new Map(
  packagedRows
    .filter((row) => MODEL_REGISTRY.has(row.modelId))
    .map((row) => [identityOf(row), signature(row)] as const),
);

/** Return only a schema path, so callers never need to expose evidence. */
export function findPackagedConflict(
  registry: SourceRegistry,
): readonly (string | number)[] | undefined {
  if (!registry.sources[0]?.enabled) return;
  for (const [i, source] of registry.sources.entries()) {
    if (source.kind !== 'local' || !source.enabled) continue;
    const j = source.document.rows.findIndex((row) => {
      const expected = packagedSignatures.get(identityOf(row));
      return (
        expected !== undefined &&
        MODEL_REGISTRY.has(row.modelId) &&
        expected !== signature(priorOf(row))
      );
    });
    if (j >= 0) return ['sources', i, 'document', 'rows', j];
  }
  return undefined;
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    const group = groups.get(id) ?? [];
    group.push(item);
    groups.set(id, group);
  }
  return [...groups.values()];
}

interface Estimate {
  score: number;
  confidence: number;
}

function average(
  items: readonly Estimate[],
  weights = items.map(() => 1),
): Estimate {
  let score = 0,
    confidence = 0,
    total = 0;
  items.forEach((item, i) => {
    total += weights[i];
    score += item.score * weights[i];
    confidence += item.confidence * weights[i];
  });
  return { score: score / total, confidence: confidence / total };
}

function aggregate(rows: readonly (Evidence & Estimate)[]): Estimate {
  const sources = groupBy(rows, (row) => row.sourceId);
  const estimates = sources.map((source) =>
    average(
      groupBy(source, (row) => row.prior.board).map((board) => average(board)),
    ),
  );
  return average(
    estimates,
    sources.map((source) => source[0].weight),
  );
}

function estimate(
  rows: readonly (Evidence & Estimate)[],
  match: Match,
): Estimate {
  if (match !== 'series') return aggregate(rows);
  const peers = groupBy(rows, (row) => row.prior.modelId)
    .map(aggregate)
    .sort((a, b) => a.score - b.score);
  const mid = Math.floor(peers.length / 2);
  return peers.length % 2 ? peers[mid] : average([peers[mid - 1], peers[mid]]);
}

function summarize(
  rows: Evidence[],
  match: Match,
  effort: Bucket,
  nowMs: number,
) {
  const tags = new Set<StrengthTag>();
  const adjusted = rows.map((row) => {
    const { prior } = row;
    const stale = isStale(prior.asOf, nowMs);
    const effortFactor =
      prior.effort === 'unspecified' ? 0.35 : prior.effort === effort ? 1 : 0.5;
    const confidence =
      identityConfidence[match] * effortFactor * (stale ? 0.25 : 1);
    const score = 50 + confidence * (prior.score - 50);
    if (!stale && score >= 65) for (const tag of prior.tags) tags.add(tag);
    return { ...row, confidence, score };
  });
  const result = estimate(adjusted, match);
  return {
    match,
    score: Math.round(result.score),
    confidence: result.confidence,
    estimatedEffort:
      effort === 'unspecified' ||
      rows.some((row) => row.prior.effort !== effort),
    tags: result.score >= 65 ? [...tags].slice(0, 3) : [],
    contributions: rows.map(({ sourceId, prior: { board, row, asOf } }) => ({
      sourceId,
      board,
      row,
      asOf,
    })),
  };
}

function effortOrder(
  target: Effort,
  supported: readonly Effort[] = BENCHMARK_EFFORTS,
): Bucket[] {
  const distance = (effort: Effort) =>
    Math.abs(
      BENCHMARK_EFFORTS.indexOf(effort) - BENCHMARK_EFFORTS.indexOf(target),
    );
  // Stable sort retains lower effort first at equal distance.
  return [
    target,
    ...BENCHMARK_EFFORTS.filter(
      (e) => e !== target && supported.includes(e),
    ).sort((a, b) => distance(a) - distance(b)),
    'unspecified',
  ];
}

/** Build once per validated settings generation. No lane discovery or scoring side effects. */
export class StrengthProfileIndex {
  private readonly index = new Map<string, Evidence[]>();
  readonly unmatchedBySource: Readonly<Record<string, number>>;

  constructor(
    registry: SourceRegistry,
    packaged: readonly PackagedPrior[] = [],
    private readonly models: ModelRegistry = MODEL_REGISTRY,
  ) {
    const seen = new Map<string, string>();
    const counts = new Map<string, number>();
    for (const source of registry.sources) {
      const rows = source.kind === 'packaged' ? packaged : source.document.rows;
      let unmatched = 0;
      for (const row of rows) {
        if (!models.has(row.modelId)) {
          unmatched++;
          continue;
        }
        if (!source.enabled) continue;
        const prior = priorOf(row);
        const identity = identityOf(row);
        const fingerprint = signature(prior);
        if (seen.has(identity)) {
          if (seen.get(identity) !== fingerprint)
            throw new Error('Conflicting benchmark evidence');
          continue;
        }
        seen.set(identity, fingerprint);
        const key = JSON.stringify([row.modelId, row.taskKind, row.effort]);
        const entries = this.index.get(key) ?? [];
        entries.push({ sourceId: source.id, weight: source.weight, prior });
        this.index.set(key, entries);
      }
      counts.set(source.id, unmatched);
    }
    this.unmatchedBySource = Object.fromEntries(counts);
  }

  resolve(query: StrengthQuery, nowMs: number): StrengthProfile {
    const { family, nativeId, taskKind } = query;
    const alias = this.models.lookup(family, nativeId);
    const modelId = alias?.record.id ?? nativeId;
    const effort = alias?.fixedEffort ?? query.effort ?? 'unspecified';
    const base = { modelId, taskKind, effort } as const;
    const neutral: StrengthProfile = {
      ...base,
      score: 50,
      confidence: 0,
      match: 'exact',
      estimatedEffort: true,
      tags: [],
      contributions: [],
    };
    if (!alias) return neutral;
    const buckets: Bucket[][] =
      effort === 'unspecified'
        ? [[...BENCHMARK_EFFORTS, 'unspecified']]
        : effortOrder(effort, query.supportedEfforts).map((e) => [e]);
    for (const { match, ids } of this.models.tiers(modelId)) {
      for (const bucket of buckets) {
        const rows = ids.flatMap((id) =>
          bucket.flatMap(
            (e) => this.index.get(JSON.stringify([id, taskKind, e])) ?? [],
          ),
        );
        if (rows.length)
          return { ...base, ...summarize(rows, match, effort, nowMs) };
      }
    }
    return neutral;
  }
}
