import type { IFileSystemProvider, IWorkspaceProvider } from '@ptah-extension/platform-core';
import {
  BENCHMARK_EFFORTS,
  DEFAULT_BENCHMARK_SOURCES,
  OUTCOME_TASK_KINDS,
  type Effort,
  type Observation,
  type OutcomeTaskKind,
  type SourceRegistry,
} from '@ptah-extension/shared';
import { SourceRegistrySchema } from '@ptah-extension/shared/schemas';
import { STALENESS_AGE_MS } from '../routing-constants';
import { CAPABILITY_SEED } from './seed/capability-seed.asset';
import { parseSeedDocument, type SeedDocumentResult } from './seed-document';
import { isStale } from './seed-source';
import type { SeedCatalogLane } from './seed-catalog-match';
import {
  CAPABILITY_MATRIX_VERSION,
  type CapabilityMatrix,
  type MatrixCell,
  type MatrixProfile,
  type PackagedPrior,
  type StrengthProfile,
  type ValueMatrixCell,
} from './matrix.types';
import { MODEL_REGISTRY } from './model-registry';
import { StrengthProfileIndex } from './strength-profile';

const USER_FILE = 'capability-seed.json';
const SECTION = 'ptah';
const REGISTRY_KEY = 'agentOrchestration.benchmarkSources';
const REFRESH_AGE_MS = STALENESS_AGE_MS - 30 * 24 * 60 * 60 * 1000;
export const INVALID_BENCHMARK_SOURCES = 'benchmark-sources-invalid: using last valid registry or packaged default';

type BenchmarkWorkspace = Pick<IWorkspaceProvider,
  'getConfiguration' | 'getRoutingConfigurationGeneration' | 'onDidChangeConfiguration'>;

interface ProjectedSeed {
  readonly matrix: CapabilityMatrix;
  readonly measured: CapabilityMatrix;
  readonly legacy: CapabilityMatrix;
  readonly strengths: WeakMap<ValueMatrixCell, StrengthProfile>;
}

interface RegistrySnapshot {
  readonly registry: SourceRegistry;
  readonly index: StrengthProfileIndex;
  readonly project: (
    nowMs: number,
    override?: CapabilityMatrix,
    catalog?: readonly SeedCatalogLane[],
  ) => ProjectedSeed;
}

const packagedRows: readonly PackagedPrior[] = CAPABILITY_SEED.priors;
const packagedByRow = new Map(packagedRows.map((row) => [row.row, row]));
const projectedSummaries = new WeakSet<ValueMatrixCell>();

export interface BenchmarkViewMetadata {
  readonly hasSeedOverride: boolean;
  readonly packagedRows: readonly Pick<Observation, 'modelId' | 'taskKind' | 'asOf'>[];
  readonly staleBeforeMs: number;
}

/** Report the shipped rows even when the active seed excludes them. */
export function benchmarkViewMetadata(nowMs: number, hasSeedOverride: boolean): BenchmarkViewMetadata {
  return {
    hasSeedOverride,
    packagedRows: packagedRows.map(({ modelId, taskKind, asOf }) => ({ modelId, taskKind, asOf })),
    staleBeforeMs: nowMs - STALENESS_AGE_MS,
  };
}

/** Derived summaries are displayed on their own. Only legacy cells can act as wildcards. */
export function isProjectedSeedSummary(cell: ValueMatrixCell): boolean {
  return projectedSummaries.has(cell);
}

// Legacy ranking compares the model score with measured efforts. Keep the
// shipped score for both, without inheriting other models' packaged priors.
function legacyCell(
  cell: ValueMatrixCell,
  strength: StrengthProfile,
  effort?: Effort,
): MatrixCell {
  const shipped = cell.sourceRow && packagedByRow.get(cell.sourceRow);
  if (!shipped) return cell;
  if (strength.match !== 'exact') return { kind: 'unknown' };
  // Estimated pairs remain queryable but cannot promote an effort.
  if (effort !== undefined && shipped.effort !== effort) return cell;
  const prior = { ...cell, score: shipped.score };
  if (effort === undefined) projectedSummaries.add(prior);
  return prior;
}

function cellOf(strength: StrengthProfile, nowMs: number): ValueMatrixCell {
  const { contributions, score } = strength;
  const first = contributions[0];
  const packaged = contributions.length === 1 && first.sourceId === 'ptah'
    ? packagedByRow.get(first.row)
    : undefined;
  const asOf = contributions.reduce((latest, row) =>
    Date.parse(row.asOf) > Date.parse(latest) ? row.asOf : latest, first.asOf);
  return {
    kind: 'value',
    source: 'seed',
    score,
    asOf,
    stale: isStale(asOf, nowMs),
    note: 'Benchmark strength prior',
    sourceId: packaged?.board ?? 'benchmark-sources',
    sourceRef: packaged?.reference ?? 'Benchmark sources',
    licenseId: packaged?.licenseId ?? 'NOASSERTION',
    fetchedAt: packaged?.fetchedAt ?? asOf,
    sourceRow: packaged?.row ?? 'aggregate',
  };
}

function catalogEfforts(
  catalog: readonly SeedCatalogLane[],
  family: string,
  model: string,
): readonly Effort[] | undefined {
  const efforts = catalog
    .filter((lane) => lane.family === family)
    .map((lane) => lane.effortsByModel?.get(model))
    .filter((supported) => supported !== undefined);
  return efforts.length === 0
    ? undefined
    : BENCHMARK_EFFORTS.filter((effort) => efforts.some((supported) => supported.includes(effort)));
}

function projectSeed(
  index: StrengthProfileIndex,
  nowMs: number,
  catalog: readonly SeedCatalogLane[] = [],
): ProjectedSeed {
  const profiles: MatrixProfile[] = [];
  const legacy: MatrixProfile[] = [];
  // Keep the first packaged occurrence of each model in diagnostic order.
  // Registry traversal groups aliases by lineage and can differ from seed order.
  const measured = new Map<string, MatrixProfile[]>();
  for (const { modelId } of packagedRows) measured.set(modelId, []);
  const strengths = new WeakMap<ValueMatrixCell, StrengthProfile>();
  for (const { family, nativeId, fixedEffort } of MODEL_REGISTRY.modelAliases()) {
    const alias = MODEL_REGISTRY.lookup(family, nativeId);
    const nativeEfforts = fixedEffort === undefined ? undefined : BENCHMARK_EFFORTS.filter((effort) =>
      alias?.record.aliases.some((candidate) => candidate.family === family && candidate.fixedEffort === effort));
    const supportedEfforts = catalogEfforts(catalog, family, nativeId) ?? nativeEfforts;
    const efforts: readonly (Effort | undefined)[] = fixedEffort === undefined
      ? [undefined, ...BENCHMARK_EFFORTS]
      : [undefined, fixedEffort];
    for (const effort of efforts) {
      const cells = emptyCells();
      const measuredCells = emptyCells();
      const legacyCells = emptyCells();
      for (const taskKind of OUTCOME_TASK_KINDS) {
        const strength = index.resolve({ family, nativeId, effort, taskKind, supportedEfforts }, nowMs);
        if (strength.contributions.length === 0) continue;
        const cell = cellOf(strength, nowMs);
        cells[taskKind] = cell;
        strengths.set(cell, strength);
        if (effort === undefined) projectedSummaries.add(cell);
        legacyCells[taskKind] = legacyCell(cell, strength, effort);
        // Catalog diagnostics describe shipped measurements, including stale ones.
        // Use the model summary for unspecified evidence and the native bucket otherwise.
        if (strength.match === 'exact' && strength.contributions.some(({ sourceId, row }) =>
          sourceId === 'ptah' && packagedByRow.get(row)?.effort === (effort ?? 'unspecified'))) {
          measuredCells[taskKind] = cell;
        }
      }
      const key = { family, model: nativeId, ...(effort === undefined ? {} : { effort }) };
      if (hasValues(cells)) profiles.push({ ...key, cells });
      if (hasValues(legacyCells)) legacy.push({ ...key, cells: legacyCells });
      if (alias && hasValues(measuredCells)) {
        measured.get(alias.record.id)?.push({ ...key, cells: measuredCells });
      }
    }
  }
  return {
    matrix: { version: CAPABILITY_MATRIX_VERSION, profiles },
    legacy: { version: CAPABILITY_MATRIX_VERSION, profiles: legacy },
    measured: { version: CAPABILITY_MATRIX_VERSION, profiles: [...measured.values()].flat() },
    strengths,
  };
}

function emptyCells(): Record<OutcomeTaskKind, MatrixCell> {
  return {
    plan: { kind: 'unknown' },
    implement: { kind: 'unknown' },
    review: { kind: 'unknown' },
    research: { kind: 'unknown' },
    tests: { kind: 'unknown' },
    docs: { kind: 'unknown' },
  };
}

function hasValues(cells: MatrixProfile['cells']): boolean {
  return OUTCOME_TASK_KINDS.some((task) => cells[task].kind === 'value');
}

function cachedProjection(index: StrengthProfileIndex, registry: SourceRegistry) {
  const boundaries = registry.sources.filter((source) => source.enabled).flatMap((source) =>
    (source.kind === 'local' ? source.document.rows : packagedRows)
      .map((row) => Date.parse(row.asOf) + STALENESS_AGE_MS),
  );
  let cached: { since: number; through: number; seed: ProjectedSeed } | undefined;
  return (nowMs: number, catalog?: readonly SeedCatalogLane[]) => {
    // A per-call catalog can narrow estimates, while the default projection is
    // shared by calls throughout the same settings generation and age window.
    if (catalog?.some((lane) => lane.effortsByModel?.size)) return projectSeed(index, nowMs, catalog);
    if (cached && nowMs > cached.since && nowMs <= cached.through) return cached.seed;
    let since = -Infinity;
    let through = Infinity;
    for (const boundary of boundaries) {
      if (boundary < nowMs) since = Math.max(since, boundary);
      else through = Math.min(through, boundary);
    }
    const seed = projectSeed(index, nowMs);
    cached = { since, through, seed };
    return seed;
  };
}

function layerKey({ family, model, effort }: Omit<MatrixProfile, 'cells'>): string {
  return JSON.stringify([family, model, effort]);
}

function fillOverride(override: CapabilityMatrix, imports: CapabilityMatrix): CapabilityMatrix {
  const overrides = new Map(override.profiles.map((profile) => [layerKey(profile), profile]));
  const profiles = new Map(overrides);
  for (const profile of imports.profiles) {
    const id = layerKey(profile);
    const exact = overrides.get(id);
    const wildcard = profile.effort === undefined ? undefined
      : overrides.get(layerKey({ family: profile.family, model: profile.model }));
    const cells = { ...(exact?.cells ?? profile.cells) };
    for (const task of OUTCOME_TASK_KINDS) {
      if (cells[task].kind === 'value' && exact) continue;
      cells[task] = wildcard?.cells[task].kind === 'value'
        ? { kind: 'unknown' }
        : profile.cells[task];
    }
    if (hasValues(cells) || exact) profiles.set(id, { ...profile, cells });
  }
  return { ...override, profiles: [...profiles.values()] };
}

function registrySnapshot(registry: SourceRegistry): RegistrySnapshot {
  const index = new StrengthProfileIndex(registry, packagedRows);
  const combined = cachedProjection(index, registry);
  let importsOnly: ReturnType<typeof cachedProjection> | undefined;
  return {
    registry,
    index,
    project: (nowMs, override, catalog) => {
      if (!override) return combined(nowMs, catalog);
      if (importsOnly === undefined) {
        const local = { ...registry, sources: registry.sources.filter((source) => source.kind === 'local') };
        importsOnly = cachedProjection(new StrengthProfileIndex(local), local);
      }
      const imported = importsOnly(nowMs, catalog);
      const matrix = fillOverride(override, imported.matrix);
      return { ...imported, matrix, legacy: matrix, measured: override };
    },
  };
}

const packagedRegistry = registrySnapshot(DEFAULT_BENCHMARK_SOURCES);

export function defaultSeedProfiles(nowMs: number): readonly MatrixProfile[] {
  return packagedRegistry.project(nowMs).matrix.profiles;
}

export function packagedMeasurements(nowMs: number): CapabilityMatrix {
  return packagedRegistry.project(nowMs).measured;
}

export function packagedRefreshDue(nowMs: number): boolean {
  return packagedRows.some(({ asOf }) => nowMs - Date.parse(asOf) >= REFRESH_AGE_MS);
}

export function hasStaleSeedCell(matrix: CapabilityMatrix, nowMs: number): boolean {
  return matrix.profiles.some((profile) => OUTCOME_TASK_KINDS.some((task) => {
    const cell = profile.cells[task];
    return cell.kind === 'value' && isStale(cell.asOf, nowMs);
  }));
}

export class BenchmarkSeedLayer {
  private eventGeneration = 0;
  private attemptedGeneration?: number;
  private active = packagedRegistry;
  private invalid = false;

  constructor(private readonly workspace?: BenchmarkWorkspace) {
    if (workspace?.getRoutingConfigurationGeneration === undefined) {
      workspace?.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(`${SECTION}.${REGISTRY_KEY}`)) this.eventGeneration++;
      });
    }
  }

  forGeneration() {
    const generation = this.workspace?.getRoutingConfigurationGeneration?.() ?? this.eventGeneration;
    if (this.workspace && generation !== this.attemptedGeneration) {
      this.attemptedGeneration = generation;
      try {
        const raw = this.workspace.getConfiguration<unknown>(SECTION, REGISTRY_KEY);
        const validated = SourceRegistrySchema.safeParse(raw === undefined ? DEFAULT_BENCHMARK_SOURCES : raw);
        if (!validated.success) throw new Error(INVALID_BENCHMARK_SOURCES);
        if (JSON.stringify(validated.data) !== JSON.stringify(this.active.registry)) {
          this.active = registrySnapshot(validated.data);
        }
        this.invalid = false;
      } catch {
        // Validation issues and provider errors may contain imported content.
        this.invalid = true;
      }
    }
    return {
      ...this.active,
      benchmarkSources: this.active.registry,
      unmatchedBySource: this.active.index.unmatchedBySource,
      reason: this.invalid ? INVALID_BENCHMARK_SOURCES : undefined,
    };
  }
}

function diagnostics(result: SeedDocumentResult, file: string): string[] {
  const counts = Object.entries({ ...result.rejected, invalidGap: result.invalidGaps })
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => `${kind}=${count}`);
  return counts.length
    ? [...result.reasons, `seed-invalid: ${file} ${counts.join(', ')}`]
    : [...result.reasons];
}

export async function readSeedOverride(
  fileSystem: IFileSystemProvider,
  path: string,
  nowMs: number,
  lastUserSeed?: SeedDocumentResult['matrix'],
): Promise<{ matrix?: CapabilityMatrix; reasons: string[] }> {
  const reasons: string[] = [];
  let text: string | undefined;
  let missing = false;
  try {
    text = await fileSystem.readFile(path);
  } catch (error: unknown) {
    missing = isMissingFile(error);
    if (!missing) reasons.push(`seed-invalid: ${USER_FILE} (unreadable)`);
  }
  if (text !== undefined) {
    const user = parseSeedDocument(text, USER_FILE, nowMs);
    reasons.push(...diagnostics(user, USER_FILE));
    if (!user.whollyInvalid) return { matrix: user.matrix, reasons };
  }
  return { matrix: missing ? undefined : lastUserSeed, reasons };
}

export function isMissingFile(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if ('code' in error) {
    const code = error.code;
    if (code === 'ENOENT' || code === 'FileNotFound') return true;
  }
  return error instanceof Error && error.name.startsWith('EntryNotFound');
}
