import { z } from 'zod';
import { OUTCOME_TASK_KINDS } from '@ptah-extension/shared';
import { ModelEffortSchema } from '../contracts/route-decide-result.schema';
import {
  SCORE_MAX,
  SCORE_MIN,
  SEED_LABEL_SCORE,
  STALENESS_AGE_MS,
} from '../routing-constants';
import { AsOf, NonBlank, SourceId } from './matrix.schema';
import {
  CAPABILITY_MATRIX_VERSION,
  type CapabilityMatrix,
  type MatrixCell,
  type MatrixProfile,
} from './matrix.types';

/** One benchmark result row with its provenance (FA9). */
export const SeedSourceRowSchema = z
  .object({
    sourceId: SourceId,
    licenseId: NonBlank(64),
    fetchedAt: AsOf,
    sourceRow: NonBlank(200),
    benchmarkModel: NonBlank(200),
    /** As the board names it; null when the board has none. */
    benchmarkEffort: NonBlank(32).nullable(),
    /** Exactly one kind per row. */
    taskKind: z.enum(OUTCOME_TASK_KINDS),
    /** Publication date of the result. */
    asOf: AsOf,
    note: NonBlank(500),
    sourceRef: NonBlank(500),
    value: z.union([
      z.object({ label: z.enum(['strong', 'good', 'weak']) }).strict(),
      z
        .object({ score: z.number().int().min(SCORE_MIN).max(SCORE_MAX) })
        .strict(),
    ]),
  })
  .strict();

export type SeedSourceRow = z.infer<typeof SeedSourceRowSchema>;

export const SeedAliasSchema = z
  .object({
    sourceId: SourceId,
    benchmarkModel: NonBlank(200),
    benchmarkEffort: NonBlank(32).nullable(),
    targets: z
      .array(
        z
          .object({
            family: NonBlank(200),
            model: NonBlank(200),
            /** Absent: bucket `*`. */
            effort: ModelEffortSchema.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(16),
  })
  .strict();

export type SeedAlias = z.infer<typeof SeedAliasSchema>;

const DocumentAliasSchema = SeedAliasSchema.extend({ evidenceRef: NonBlank(500) });
const DocumentRowSchema = SeedSourceRowSchema.extend({
  licenseId: NonBlank(64).regex(/^[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*$/, 'expected a license identifier or NOASSERTION'),
}).refine(row => Date.parse(row.fetchedAt) >= Date.parse(row.asOf), {
  path: ['fetchedAt'],
  message: 'fetch predates publication',
});

function benchmarkKey(entry: Pick<SeedAlias, 'sourceId' | 'benchmarkModel' | 'benchmarkEffort'>): string {
  return JSON.stringify([entry.sourceId, entry.benchmarkModel, entry.benchmarkEffort]);
}

function evidenceKey(row: SeedSourceRow): string {
  return JSON.stringify([row.sourceRef, row.sourceRow]);
}

export interface SeedCompileResult {
  readonly validRows: number;
  readonly reasons: readonly string[];
  readonly rejected: Readonly<Record<'invalidRow' | 'invalidAlias' | 'duplicateAlias' | 'noAlias' | 'duplicate' | 'copiedTaskKind', number>>;
  readonly matrix: CapabilityMatrix;
  readonly dropped: {
    /** No exact alias match. */
    readonly noAlias: number;
    /** Second row for the same `[family, model, effort, taskKind]`. */
    readonly duplicate: number;
    /** Failed `SeedSourceRowSchema`. */
    readonly invalid: number;
  };
}

/**
 * `now - asOf > STALENESS_AGE_MS`. An `asOf` that does not parse has no
 * known age and counts as stale.
 */
export function isStale(asOf: string, nowMs: number): boolean {
  const asOfMs = Date.parse(asOf);
  return Number.isNaN(asOfMs) || nowMs - asOfMs > STALENESS_AGE_MS;
}

type MutableCells = {
  -readonly [K in keyof MatrixProfile['cells']]: MatrixCell;
};

function emptyCells(): MutableCells {
  return {
    plan: { kind: 'unknown' },
    implement: { kind: 'unknown' },
    review: { kind: 'unknown' },
    research: { kind: 'unknown' },
    tests: { kind: 'unknown' },
    docs: { kind: 'unknown' },
  };
}

function cellOf(row: SeedSourceRow, nowMs: number): MatrixCell {
  const score =
    'label' in row.value ? SEED_LABEL_SCORE[row.value.label] : row.value.score;
  return {
    kind: 'value',
    score,
    source: 'seed',
    sourceRef: row.sourceRef,
    asOf: row.asOf,
    stale: isStale(row.asOf, nowMs),
    note: row.note,
    sourceId: row.sourceId,
    licenseId: row.licenseId,
    fetchedAt: row.fetchedAt,
    sourceRow: row.sourceRow,
  };
}

/**
 * Pure. Exact match on `[sourceId, benchmarkModel, benchmarkEffort]`; no
 * case folding, trimming or fuzzy match. One row fills one task kind of each
 * target profile. A second row for the same key keeps the first.
 */
export function compileSeed(
  rows: readonly unknown[],
  aliases: readonly unknown[],
  nowMs: number,
  file?: string,
): SeedCompileResult {
  const rejected = { invalidRow: 0, invalidAlias: 0, duplicateAlias: 0, noAlias: 0, duplicate: 0, copiedTaskKind: 0 };
  const reasons: string[] = [];
  const reject = (kind: keyof typeof rejected, path: string, detail: string) => {
    rejected[kind] += 1;
    if (reasons.length < 20) reasons.push(`seed-invalid: ${file ?? 'seed'} ${path}: ${detail}`);
  };
  const fieldError = (kind: 'invalidRow' | 'invalidAlias', path: string, error: z.ZodError) => {
    const issue = error.issues[0];
    const field = issue?.path.map(String).join('.');
    reject(kind, field ? `${path}.${field}` : path, issue?.code === 'custom' ? issue.message : issue?.code ?? 'invalid entry');
  };

  const candidates: { row: SeedSourceRow; index: number }[] = [];
  const kinds = new Map<string, SeedSourceRow['taskKind']>();
  const copied = new Set<string>();
  const rowSchema = file === undefined ? SeedSourceRowSchema : DocumentRowSchema;
  for (const [index, candidate] of rows.entries()) {
    const parsed = rowSchema.safeParse(candidate);
    if (!parsed.success) {
      fieldError('invalidRow', `rows[${index}]`, parsed.error);
      continue;
    }
    const row = parsed.data;
    if (file !== undefined) {
      const key = evidenceKey(row);
      const previous = kinds.get(key);
      if (previous !== undefined && previous !== row.taskKind) copied.add(key);
      kinds.set(key, row.taskKind);
    }
    candidates.push({ row, index });
  }
  const valid = candidates.filter(({ row, index }) => {
    if (!copied.has(evidenceKey(row))) return true;
    reject('copiedTaskKind', `rows[${index}].taskKind`, 'copied-task-kind');
    return false;
  });
  const benchmarks = new Set(valid.map(({ row }) => benchmarkKey(row)));
  const aliasByKey = new Map<string, SeedAlias>();
  const aliasSchema = file === undefined ? SeedAliasSchema : DocumentAliasSchema;
  for (const [index, candidate] of aliases.entries()) {
    const parsed = aliasSchema.safeParse(candidate);
    const path = `aliases[${index}]`;
    if (!parsed.success) {
      fieldError('invalidAlias', path, parsed.error);
      continue;
    }
    const key = benchmarkKey(parsed.data);
    if (file !== undefined && !benchmarks.has(key)) reject('invalidAlias', path, 'no matching row');
    else if (aliasByKey.has(key)) reject('duplicateAlias', path, 'duplicate alias');
    else aliasByKey.set(key, parsed.data);
  }

  const profiles = new Map<string, Omit<MatrixProfile, 'cells'> & { cells: MutableCells }>();
  for (const { row, index } of valid) {
    const alias = aliasByKey.get(benchmarkKey(row));
    if (alias === undefined) {
      reject('noAlias', `rows[${index}]`, 'no matching alias');
      continue;
    }
    const visited = new Set<string>();
    for (const target of alias.targets) {
      const key = JSON.stringify([
        target.family,
        target.model,
        target.effort ?? '*',
      ]);
      if (visited.has(key)) continue;
      visited.add(key);
      let profile = profiles.get(key);
      if (profile === undefined) {
        profile = { ...target, cells: emptyCells() };
        profiles.set(key, profile);
      }
      if (profile.cells[row.taskKind].kind === 'value') {
        reject('duplicate', `rows[${index}]`, 'duplicate target cell');
        continue;
      }
      profile.cells[row.taskKind] = cellOf(row, nowMs);
    }
  }

  return {
    matrix: {
      version: CAPABILITY_MATRIX_VERSION,
      profiles: [...profiles.values()],
    },
    validRows: valid.length,
    reasons,
    rejected,
    dropped: { noAlias: rejected.noAlias, duplicate: rejected.duplicate, invalid: rejected.invalidRow },
  };
}
