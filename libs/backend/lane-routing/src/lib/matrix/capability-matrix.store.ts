import { join } from 'node:path';
import {
  LANE_DEFAULT_MODEL,
  OUTCOME_TASK_KINDS,
  SUBAGENT_LANE_ID,
  type LaneOutcomeReader,
  type LaneOutcomeSummary,
  type OutcomeTaskKind,
  type SourceRegistry,
} from '@ptah-extension/shared';
import type { IFileSystemProvider, IWorkspaceProvider } from '@ptah-extension/platform-core';
import type { ModelEffort } from '../contracts/route-decide-result.schema';
import { NEUTRAL_SCORE, OUTCOME_WINDOW_MS } from '../routing-constants';
import type { LaneRoutingLogMeta, LaneRoutingLogger } from '../lane-routing-logger';
import { CapabilityMatrixSchema } from './matrix.schema';
import { ANY_EFFORT, deriveChoiceEvidence, type ChoiceEvidence } from './choice-evidence';
import {
  CAPABILITY_MATRIX_VERSION,
  FAMILY_PROFILE_MODEL,
  type CapabilityMatrix,
  type MatrixCell,
  type MatrixCellSource,
  type MatrixProfile,
  type StrengthProfile,
  type ValueMatrixCell,
} from './matrix.types';
import { AUTOMATIC_MATRIX_MODEL, deriveLocalMatrix } from './local-derivation';
import {
  EMPTY_OUTCOME_FIGURES,
  outcomeFiguresFrom,
  type OutcomeFigureLookup,
} from './outcome-figures';
import { isStale } from './seed-source';
import {
  BenchmarkSeedLayer,
  benchmarkViewMetadata,
  type BenchmarkViewMetadata,
  hasStaleSeedCell,
  isMissingFile,
  isProjectedSeedSummary,
  packagedRefreshDue,
  readSeedOverride,
} from './seed-layer';
import { catalogDiagnostics, type SeedCatalogLane } from './seed-catalog-match';

/**
 * Capability matrix store (part A §3, Requirements 6.4-6.8).
 *
 * Precedence per cell is user, then local, then seed, then unknown. An
 * unknown cell does not hide a lower layer. Lookup of `LANE_DEFAULT_MODEL`
 * or `auto`, and lookup of a model with no profile row, reads the family
 * profile (`*`, Requirement 11.3).
 *
 * The `~/.ptah` directory is injected. platform-core has no host-neutral
 * home helper (PA-2); AB14 passes the absolute directory per host.
 *
 * Files, both under `{ptahHomeDir}/routing/`:
 * - `capability-matrix.json` — user edits. Read at most once per `load`.
 *   Created once as an empty version-1 matrix when it is missing, and never
 *   rewritten after that. A bad edit keeps the last valid copy in memory.
 * - `capability-matrix.view.json` — the merged cells routing will use.
 *   Written only when the canonical text changed.
 */

export const MATRIX_INVALID_PREFIX = 'matrix-invalid:';

export const MATRIX_TIMEOUT_REASON = 'matrix-timeout';
export const OUTCOMES_TIMEOUT_REASON = 'outcomes-timeout';
export const MATRIX_LOAD_FAILED_REASON = 'matrix-load-failed';
export const OUTCOMES_READER_ABSENT_REASON = 'outcomes-reader-absent';

/** Reader failure, including a read that breaks the SC-2 "never rejects" contract. */
export const OUTCOMES_UNAVAILABLE_REASON = 'outcomes-unavailable';

/** `LaneOutcomeReader.isPersistent()` is false (SC-2, Requirement 4.5). */
export const NO_OUTCOME_HISTORY_REASON = 'no outcome history';

/** Pretty-printed empty user template. The store writes this at most once. */
export const EMPTY_CAPABILITY_MATRIX_TEXT = `${JSON.stringify(
  { version: CAPABILITY_MATRIX_VERSION, profiles: [] },
  null,
  2,
)}\n`;

const MAX_MATRIX_INVALID_REASONS = 20;

export function capabilityMatrixUserPath(ptahHomeDir: string): string {
  return join(ptahHomeDir, 'routing', 'capability-matrix.json');
}

export function capabilityMatrixViewPath(ptahHomeDir: string): string {
  return join(ptahHomeDir, 'routing', 'capability-matrix.view.json');
}

export interface CapabilityMatrixStoreDependencies {
  readonly fileSystem: IFileSystemProvider;
  readonly workspace?: IWorkspaceProvider;
  /** Absolute `~/.ptah` directory. The store does not expand `~`. */
  readonly ptahHomeDir: string;
  readonly outcomeReader?: LaneOutcomeReader;
  readonly logger?: LaneRoutingLogger;
}

/** One lane whose recent outcomes feed local cells for this call. */
export interface MatrixOutcomeQuery {
  readonly laneId: string;
  /** When true, outcomes are read with `SUBAGENT_LANE_ID`, not `laneId`. */
  readonly subagent: boolean;
}

interface SettledMatrixOutcomes {
  readonly outcomeFigures: OutcomeFigureLookup;
  readonly reasons: readonly string[];
}

export interface MatrixLoadInput {
  readonly onOutcomesSettled?: (outcomes: SettledMatrixOutcomes) => void;
  readonly catalogLanes?: readonly SeedCatalogLane[];
  readonly nowMs: number;
  readonly outcomeQueries: readonly MatrixOutcomeQuery[];
  readonly choice?: boolean;
}

/** Value cells for the same resolved profile and task kind. */
export interface ScoreLayers {
  readonly user?: ValueMatrixCell;
  readonly seed?: ValueMatrixCell;
  readonly local?: ValueMatrixCell;
}

export interface ResolvedMatrixCell {
  readonly layers?: ScoreLayers;
  readonly family: string;
  readonly model: string;
  /** `*` when the lookup used the family profile. */
  readonly profileModel: string;
  readonly taskKind: OutcomeTaskKind;
  readonly cell: MatrixCell;
  /** The cell score, or `NEUTRAL_SCORE` when the cell is unknown (Req 6.4). */
  readonly score: number;
  /**
   * True when the resolved cell is unknown. Reason text for that case is
   * "no profile" (`compile-reasons.ts`).
   */
  readonly noProfile: boolean;
  readonly pairProfile?: boolean;
  readonly strength?: StrengthProfile;
}

interface BenchmarkSourceReadback {
  readonly benchmarkSources?: SourceRegistry;
  readonly unmatchedBySource?: Readonly<Record<string, number>>;
}

export interface CapabilityMatrixSnapshot extends BenchmarkSourceReadback {
  readonly diagnoseCatalog?: (
    lanes: readonly SeedCatalogLane[],
    incompleteFamilies?: ReadonlySet<string>,
  ) => string | undefined;
  /** `matrix-invalid:` entries, then an outcome-reader reason when one applies. */
  readonly reasons: readonly string[];
  readonly outcomeFigures: OutcomeFigureLookup;
  readonly evidence?: ChoiceEvidence;
  /** True when any seed value cell is older than the staleness age (R10.3 `seed-stale`). */
  readonly seedStale?: boolean;
  resolve(
    family: string,
    model: string,
    taskKind: OutcomeTaskKind,
  ): ResolvedMatrixCell;
  resolvePair?(
    family: string,
    model: string,
    taskKind: OutcomeTaskKind,
    effort: ModelEffort,
  ): ResolvedMatrixCell;
}

/** Value row of the view file. `sourceRef` and `sampleCount` are null when absent. */
export interface MatrixViewValue {
  readonly kind: 'value';
  readonly score: number;
  readonly source: MatrixCellSource;
  readonly sourceRef: string | null;
  readonly asOf: string;
  readonly stale: boolean;
  readonly sampleCount: number | null;
  readonly note?: string;
}

export interface MatrixViewUnknown {
  readonly kind: 'unknown';
}

export type MatrixViewCell = MatrixViewValue | MatrixViewUnknown;

export interface MatrixViewProfile {
  readonly family: string;
  readonly model: string;
  readonly cells: Readonly<Record<OutcomeTaskKind, MatrixViewCell>>;
}

interface MatrixViewDocument {
  readonly version: typeof CAPABILITY_MATRIX_VERSION;
  readonly profiles: readonly MatrixViewProfile[];
}

export type CapabilityMatrixView = MatrixViewDocument &
  Required<BenchmarkSourceReadback> & BenchmarkViewMetadata;

/** Read-only merged matrix for host RPC surfaces. */
export interface CapabilityMatrixViewReader {
  readMergedView(): Promise<CapabilityMatrixView>;
}

interface LayerLoad {
  readonly matrix: CapabilityMatrix;
  readonly reasons: readonly string[];
}

interface OutcomeLoad {
  readonly summaries?: readonly LaneOutcomeSummary[];
  readonly reasons: readonly string[];
}

interface ProfileIndex {
  readonly byKey: ReadonlyMap<string, MatrixProfile>;
}

type Persistence = 'yes' | 'no' | 'unavailable';

export class CapabilityMatrixStore {
  private readonly userFilePath: string;
  private readonly viewPath: string;
  private lastValidUser: CapabilityMatrix = emptyMatrix();
  private lastViewText: string | undefined;
  private viewTextKnown = false;
  private viewWrites = Promise.resolve();
  private routeSequence = 0;
  private publishedSequence = 0;
  private readonly benchmarkSeed: BenchmarkSeedLayer;

  constructor(private readonly deps: CapabilityMatrixStoreDependencies) {
    if (!/\S/.test(deps.ptahHomeDir)) {
      throw new Error('ptahHomeDir must be the absolute ~/.ptah directory');
    }
    this.userFilePath = capabilityMatrixUserPath(deps.ptahHomeDir);
    this.viewPath = capabilityMatrixViewPath(deps.ptahHomeDir);
    this.benchmarkSeed = new BenchmarkSeedLayer(deps.workspace);
  }

  private lastSeedDiagnostics = '';
  private refreshDue = false;
  private lastUserSeed?: CapabilityMatrix;

  private async readSeed(nowMs: number) {
    const path = join(this.deps.ptahHomeDir, 'routing', 'capability-seed.json');
    const override = await readSeedOverride(this.deps.fileSystem, path, nowMs, this.lastUserSeed);
    this.lastUserSeed = override.matrix;
    const generation = this.benchmarkSeed.forGeneration();
    const { benchmarkSources, unmatchedBySource, reason } = generation;
    const reasons = reason === undefined ? override.reasons : [...override.reasons, reason];
    const diagnostics = reasons.join('\n');
    if (diagnostics && diagnostics !== this.lastSeedDiagnostics) this.deps.logger?.warn(diagnostics);
    this.lastSeedDiagnostics = diagnostics;
    const refreshDue = override.matrix === undefined &&
      benchmarkSources.sources[0]?.enabled === true && packagedRefreshDue(nowMs);
    if (refreshDue && !this.refreshDue) this.deps.logger?.warn('Packaged benchmark seed is due for review');
    this.refreshDue = refreshDue;
    return (catalog?: readonly SeedCatalogLane[]) => ({
      ...generation.project(nowMs, override.matrix, catalog),
      hasSeedOverride: override.matrix !== undefined,
      readback: { benchmarkSources, unmatchedBySource },
      reasons,
      isCurrent: () => this.benchmarkSeed.forGeneration().index === generation.index,
    });
  }

  async readMergedView(): Promise<CapabilityMatrixView> {
    const nowMs = Date.now();
    const user = await this.readUserMatrix(false);
    const project = await this.readSeed(nowMs);
    const seed = project();
    const local = await this.readWorkspaceLocalMatrix(nowMs, seed.matrix.profiles);
    const layers = [user.matrix, local.matrix, seed.matrix].map(indexMatrix);
    return {
      ...viewDocument(layers, nowMs),
      ...seed.readback,
      ...benchmarkViewMetadata(nowMs, seed.hasSeedOverride),
    };
  }

  /**
   * Merge seed, the user file and local cells for one routing call.
   * Reads the user file at most once. Writes the view only on change.
   */
  async load(input: MatrixLoadInput): Promise<CapabilityMatrixSnapshot> {
    const finalize = await this.prepareRoute(input);
    const snapshot = finalize(input.catalogLanes);
    const reason = input.catalogLanes && snapshot.diagnoseCatalog?.(input.catalogLanes);
    await this.viewWrites;
    return reason ? { ...snapshot, reasons: [...snapshot.reasons, reason] } : snapshot;
  }

  /** Race only the reads against the route deadline. A listing can consume
   * the full budget without invalidating an already settled matrix. */
  async prepareRoute(input: Omit<MatrixLoadInput, 'catalogLanes'>) {
    const { nowMs, outcomeQueries, choice = false } = input;
    if (!Number.isFinite(nowMs)) {
      throw new Error('nowMs must be a finite epoch millisecond');
    }
    // Catalog finalizers can run in a different order from the reads.
    const sequence = ++this.routeSequence;
    const outcomes = this.readLaneOutcomes(nowMs, outcomeQueries).then(({ summaries, reasons }) => {
      const outcomeFigures = summaries === undefined
        ? EMPTY_OUTCOME_FIGURES
        : outcomeFiguresFrom(summaries, { byModelEffort: choice });
      input.onOutcomesSettled?.({ outcomeFigures, reasons });
      return { summaries, reasons, outcomeFigures };
    });
    const [userLoad, project, { summaries, reasons, outcomeFigures }] = await Promise.all([
      this.readUserMatrix(),
      this.readSeed(nowMs),
      outcomes,
    ]);
    return (catalog: MatrixLoadInput['catalogLanes']): CapabilityMatrixSnapshot => {
      const seed = project(catalog);
      const matrix = choice ? seed.matrix : seed.legacy;
      const local = summaries === undefined ? emptyMatrix() : deriveLocalMatrix(summaries, nowMs, matrix.profiles);
      const layers = [indexMatrix(userLoad.matrix), indexMatrix(local), indexMatrix(matrix)] as const;
      const snapshot: CapabilityMatrixSnapshot = {
        ...seed.readback,
        reasons: [...userLoad.reasons, ...seed.reasons, ...reasons],
        diagnoseCatalog: catalogDiagnostics(seed, nowMs, this.deps.logger),
        outcomeFigures,
        resolve: (family, model, taskKind) =>
          resolveIndexed(layers, seed.strengths, family, model, taskKind, nowMs),
        resolvePair: (family, model, taskKind, effort) =>
          resolveIndexed(layers, seed.strengths, family, model, taskKind, nowMs, effort),
        ...(choice ? { evidence: deriveChoiceEvidence(summaries ?? [], nowMs, seed.matrix.profiles) } : {}),
        seedStale: hasStaleSeedCell(matrix, nowMs),
      };
      this.viewWrites = this.viewWrites
        .then(() => this.writeViewIfChanged(layers, nowMs, seed.isCurrent, sequence))
        .catch((error: unknown) => this.warn('capability matrix view refresh failed', error));
      return snapshot;
    };
  }

  private async readUserMatrix(createTemplate = true): Promise<LayerLoad> {
    let text: string;
    try {
      text = await this.deps.fileSystem.readFile(this.userFilePath);
    } catch (error: unknown) {
      // degradation-audit: reported - a missing user file is created once; any other read failure keeps the last valid matrix
      if (isMissingFile(error)) {
        this.lastValidUser = emptyMatrix();
        if (createTemplate) await this.writeEmptyTemplate();
        return { matrix: this.lastValidUser, reasons: [] };
      }
      this.warn('capability matrix user file could not be read', error);
      return {
        matrix: this.lastValidUser,
        reasons: [matrixInvalid('capability-matrix.json (unreadable)')],
      };
    }
    return this.acceptUserText(text);
  }

  private async writeEmptyTemplate(): Promise<void> {
    try {
      await this.deps.fileSystem.writeFile(
        this.userFilePath,
        EMPTY_CAPABILITY_MATRIX_TEXT,
      );
    } catch (error: unknown) {
      // degradation-audit: reported - routing still uses the seed when the empty template cannot be created; the next load retries
      this.warn('capability matrix template write failed', error);
    }
  }

  private acceptUserText(text: string): LayerLoad {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error: unknown) {
      // degradation-audit: reported - invalid JSON keeps the last valid matrix and names the file, not the parser text
      this.warn('capability matrix user file is not valid JSON', error);
      return {
        matrix: this.lastValidUser,
        reasons: [matrixInvalid('capability-matrix.json (not valid JSON)')],
      };
    }
    const validated = CapabilityMatrixSchema.safeParse(raw);
    if (!validated.success) {
      const reasons = schemaReasons(validated.error.issues, raw);
      return {
        matrix: this.lastValidUser,
        reasons:
          reasons.length > 0
            ? reasons
            : [matrixInvalid('capability-matrix.json (invalid)')],
      };
    }
    const sourceReasons = nonUserSourceReasons(validated.data);
    if (sourceReasons.length > 0) {
      return { matrix: this.lastValidUser, reasons: sourceReasons };
    }
    this.lastValidUser = validated.data;
    return { matrix: validated.data, reasons: [] };
  }

  private async readLaneOutcomes(
    nowMs: number,
    queries: readonly MatrixOutcomeQuery[],
  ): Promise<OutcomeLoad> {
    const reader = this.deps.outcomeReader;
    if (reader === undefined) {
      return { reasons: [OUTCOMES_READER_ABSENT_REASON] };
    }
    const persistent = this.readPersistent(reader);
    if (persistent === 'unavailable') {
      return { reasons: [OUTCOMES_UNAVAILABLE_REASON] };
    }
    if (persistent === 'no') {
      return { reasons: [NO_OUTCOME_HISTORY_REASON] };
    }
    const laneIds = readerLaneIds(queries);
    if (laneIds.length === 0) {
      return { reasons: [] };
    }
    const sinceMs = nowMs - OUTCOME_WINDOW_MS;
    try {
      const batches = await Promise.all(
        laneIds.map((laneId) => reader.recentOutcomes(laneId, { sinceMs })),
      );
      return { summaries: flattenSummaries(batches), reasons: [] };
    } catch (error: unknown) {
      // degradation-audit: reported - the reader contract never rejects; a throw or a non-array drops local cells for this call
      this.warn('lane outcome read failed', error);
      return { reasons: [OUTCOMES_UNAVAILABLE_REASON] };
    }
  }

  private async readWorkspaceLocalMatrix(nowMs: number, seedProfiles: CapabilityMatrix['profiles']): Promise<LayerLoad> {
    const reader = this.deps.outcomeReader;
    if (reader === undefined || reader.recentWorkspaceOutcomes === undefined) {
      return { matrix: emptyMatrix(), reasons: [OUTCOMES_UNAVAILABLE_REASON] };
    }
    const persistent = this.readPersistent(reader);
    if (persistent !== 'yes') {
      return { matrix: emptyMatrix(), reasons: [persistent === 'no' ? NO_OUTCOME_HISTORY_REASON : OUTCOMES_UNAVAILABLE_REASON] };
    }
    try {
      const summaries = await reader.recentWorkspaceOutcomes({ sinceMs: nowMs - OUTCOME_WINDOW_MS });
      return { matrix: deriveLocalMatrix(summaries, nowMs, seedProfiles), reasons: [] };
    } catch (error: unknown) {
      // degradation-audit: reported - a failed workspace read leaves the read-only view with seed and user cells
      this.warn('lane outcome workspace read failed', error);
      return { matrix: emptyMatrix(), reasons: [OUTCOMES_UNAVAILABLE_REASON] };
    }
  }

  private readPersistent(reader: LaneOutcomeReader): Persistence {
    try {
      const persistent = reader.isPersistent();
      if (persistent === true) return 'yes';
      if (persistent === false) return 'no';
      this.warn(
        'lane outcome persistence check returned a non-boolean',
        new Error('isPersistent returned a non-boolean'),
      );
      return 'unavailable';
    } catch (error: unknown) {
      // degradation-audit: reported - a throwing persistence check means the outcome store is unreadable; local cells are omitted
      this.warn('lane outcome persistence check failed', error);
      return unavailablePersistence();
    }
  }

  private async writeViewIfChanged(
    layers: readonly ProfileIndex[],
    nowMs: number,
    isCurrent: () => boolean,
    sequence: number,
  ): Promise<void> {
    if (sequence <= this.publishedSequence || !isCurrent()) return;
    const text = `${JSON.stringify(viewDocument(layers, nowMs), null, 2)}\n`;
    const previous = await this.rememberedViewText();
    if (!isCurrent()) return;
    try {
      if (previous !== text) {
        await this.deps.fileSystem.writeFile(this.viewPath, text);
        this.lastViewText = text;
      }
      this.publishedSequence = sequence;
    } catch (error: unknown) {
      // degradation-audit: reported - the routing decision does not read the view; a failed write is logged and retried on the next change
      this.warn('capability matrix view write failed', error);
    }
  }

  private async rememberedViewText(): Promise<string | undefined> {
    if (this.viewTextKnown) return this.lastViewText;
    this.viewTextKnown = true;
    try {
      const text = await this.deps.fileSystem.readFile(this.viewPath);
      this.lastViewText = text;
      return text;
    } catch (error: unknown) {
      // degradation-audit: reported - a missing view is created by this load; any other read failure is logged and the view is rewritten
      if (!isMissingFile(error)) {
        this.warn('capability matrix view file could not be read', error);
      }
      this.lastViewText = undefined;
      return undefined;
    }
  }

  private warn(message: string, error: unknown): void {
    this.deps.logger?.warn(message, errorFacts(error));
  }
}

function unavailablePersistence(): 'unavailable' {
  return 'unavailable';
}

function emptyMatrix(): CapabilityMatrix {
  return { version: CAPABILITY_MATRIX_VERSION, profiles: [] };
}

function readerLaneIds(queries: readonly MatrixOutcomeQuery[]): string[] {
  const ids = new Set<string>();
  for (const query of queries) {
    if (query.subagent) {
      ids.add(SUBAGENT_LANE_ID);
      continue;
    }
    if (!/\S/.test(query.laneId)) continue;
    ids.add(query.laneId);
  }
  return [...ids];
}

function flattenSummaries(
  batches: readonly (readonly LaneOutcomeSummary[])[],
): LaneOutcomeSummary[] {
  const summaries: LaneOutcomeSummary[] = [];
  for (const batch of batches) {
    if (!Array.isArray(batch)) {
      throw new Error('lane outcome reader returned a non-array');
    }
    for (const summary of batch) summaries.push(summary);
  }
  return summaries;
}

function indexMatrix(matrix: CapabilityMatrix): ProfileIndex {
  const byKey = new Map<string, MatrixProfile>();
  for (const profile of matrix.profiles) {
    byKey.set(profileKey(profile.family, profile.model, profile.effort), profile);
  }
  return { byKey };
}

function profileKey(family: string, model: string, effort?: ModelEffort): string {
  return JSON.stringify([family, model, effort ?? ANY_EFFORT]);
}

function resolveIndexed(
  layers: readonly [user: ProfileIndex, local: ProfileIndex, seed: ProfileIndex],
  strengths: WeakMap<ValueMatrixCell, StrengthProfile>,
  family: string,
  model: string,
  taskKind: OutcomeTaskKind,
  nowMs: number,
  effort?: ModelEffort,
): ResolvedMatrixCell {
  const [userIndex, localIndex, seedIndex] = layers;
  const hasProfile = (key: string) => {
    if (userIndex.byKey.has(key) || localIndex.byKey.has(key)) return true;
    const profile = seedIndex.byKey.get(key);
    if (!profile) return false;
    // A generated benchmark for another task must not mask the family row.
    return profile.cells[taskKind].kind === 'value' ||
      Object.values(profile.cells).some((cell) => cell.kind === 'value' && !strengths.has(cell));
  };
  const useFamily = model === LANE_DEFAULT_MODEL || model === AUTOMATIC_MATRIX_MODEL ||
    (!hasProfile(profileKey(family, model)) &&
      (effort === undefined || !hasProfile(profileKey(family, model, effort))));
  const profileModel = useFamily ? FAMILY_PROFILE_MODEL : model;
  const key = profileKey(family, profileModel);
  const pairKey = effort === undefined ? undefined : profileKey(family, profileModel, effort);
  const user = valueAt(userIndex, key, taskKind, nowMs, pairKey);
  // The scorer selects pair-local cells from ChoiceEvidence.
  const local = effort === undefined ? valueAt(localIndex, key, taskKind, nowMs) : undefined;
  const projected = valueAt(seedIndex, key, taskKind, nowMs, pairKey);
  const seed = pairKey !== undefined && projected && isProjectedSeedSummary(projected)
    ? undefined
    : projected;
  const strength = seed === undefined ? undefined : strengths.get(seed);
  const cell = user ?? local ?? seed ?? { kind: 'unknown' };
  const scoreLayers: ScoreLayers = {
    ...(user === undefined ? {} : { user }),
    ...(local === undefined ? {} : { local }),
    ...(seed === undefined ? {} : { seed }),
  };
  return {
    family,
    model,
    profileModel,
    taskKind,
    layers: scoreLayers,
    cell,
    score: cell.kind === 'value' ? cell.score : NEUTRAL_SCORE,
    noProfile: cell.kind === 'unknown',
    ...(user === undefined && strength !== undefined ? { strength } : {}),
    ...(pairKey !== undefined && (user !== undefined || strength?.estimatedEffort !== true) &&
      (user !== undefined ? userIndex : seedIndex)
      .byKey.get(pairKey)?.cells[taskKind].kind === 'value' ? { pairProfile: true } : {}),
  };
}

function mergedCell(
  layers: readonly ProfileIndex[],
  family: string,
  model: string,
  taskKind: OutcomeTaskKind,
  nowMs: number,
): MatrixCell {
  const key = profileKey(family, model);
  for (const layer of layers) {
    const cell = valueAt(layer, key, taskKind, nowMs);
    if (cell !== undefined) return cell;
  }
  return { kind: 'unknown' };
}

function valueAt(
  index: ProfileIndex,
  key: string,
  taskKind: OutcomeTaskKind,
  nowMs: number,
  pairKey?: string,
): ValueMatrixCell | undefined {
  const pairCell = pairKey === undefined ? undefined : index.byKey.get(pairKey)?.cells[taskKind];
  const cell = pairCell?.kind === 'value' ? pairCell : index.byKey.get(key)?.cells[taskKind];
  if (cell?.kind !== 'value') return undefined;
  const stale = isStale(cell.asOf, nowMs);
  return cell.stale === stale ? cell : { ...cell, stale };
}

function viewDocument(layers: readonly ProfileIndex[], nowMs: number): MatrixViewDocument {
  const keys = new Map<string, { family: string; model: string }>();
  for (const layer of layers) {
    for (const profile of layer.byKey.values()) {
      if (profile.effort !== undefined) continue;
      keys.set(profileKey(profile.family, profile.model), {
        family: profile.family,
        model: profile.model,
      });
    }
  }
  const profiles = [...keys.values()].sort(compareProfileKeys).map((key) => ({
    family: key.family,
    model: key.model,
    cells: viewCells(layers, key.family, key.model, nowMs),
  }));
  return { version: CAPABILITY_MATRIX_VERSION, profiles };
}

function viewCells(
  layers: readonly ProfileIndex[],
  family: string,
  model: string,
  nowMs: number,
): Record<OutcomeTaskKind, MatrixViewCell> {
  return {
    plan: toViewCell(mergedCell(layers, family, model, 'plan', nowMs)),
    implement: toViewCell(
      mergedCell(layers, family, model, 'implement', nowMs),
    ),
    review: toViewCell(mergedCell(layers, family, model, 'review', nowMs)),
    research: toViewCell(mergedCell(layers, family, model, 'research', nowMs)),
    tests: toViewCell(mergedCell(layers, family, model, 'tests', nowMs)),
    docs: toViewCell(mergedCell(layers, family, model, 'docs', nowMs)),
  };
}

function toViewCell(cell: MatrixCell): MatrixViewCell {
  if (cell.kind === 'unknown') return { kind: 'unknown' };
  const view: MatrixViewValue = {
    kind: 'value',
    score: cell.score,
    source: cell.source,
    sourceRef: cell.sourceRef ?? null,
    asOf: cell.asOf,
    stale: cell.stale,
    sampleCount: cell.sampleCount ?? null,
  };
  if (cell.note === undefined) return view;
  return { ...view, note: cell.note };
}

function compareProfileKeys(
  left: { readonly family: string; readonly model: string },
  right: { readonly family: string; readonly model: string },
): number {
  if (left.family < right.family) return -1;
  if (left.family > right.family) return 1;
  if (left.model === right.model) return 0;
  if (left.model === FAMILY_PROFILE_MODEL) return -1;
  if (right.model === FAMILY_PROFILE_MODEL) return 1;
  if (left.model < right.model) return -1;
  return 1;
}

function schemaReasons(
  issues: readonly {
    readonly path: readonly PropertyKey[];
    readonly message: string;
  }[],
  raw: unknown,
): string[] {
  return capReasons(
    issues.map((issue) =>
      matrixInvalid(`${issueEntry(issue.path, raw)} (${issue.message})`),
    ),
  );
}

function issueEntry(path: readonly PropertyKey[], raw: unknown): string {
  const named = namedIssue(path, raw);
  if (named !== undefined) return named;
  if (path.length === 0) return 'capability-matrix.json';
  return path.map((part) => String(part)).join('.');
}

function namedIssue(
  path: readonly PropertyKey[],
  raw: unknown,
): string | undefined {
  if (path[0] !== 'profiles' || typeof path[1] !== 'number') return undefined;
  const identity = profileIdentity(raw, path[1]);
  if (identity === undefined) return undefined;
  const taskKind =
    path[2] === 'cells' && typeof path[3] === 'string' ? path[3] : undefined;
  return namedProfile(identity.family, identity.model, taskKind);
}

function profileIdentity(
  raw: unknown,
  index: number,
): { readonly family: string; readonly model: string } | undefined {
  if (typeof raw !== 'object' || raw === null || !('profiles' in raw)) {
    return undefined;
  }
  const profiles = raw.profiles;
  if (!Array.isArray(profiles)) return undefined;
  const profile: unknown = profiles[index];
  if (typeof profile !== 'object' || profile === null) return undefined;
  if (!('family' in profile) || !('model' in profile)) return undefined;
  const family = profile.family;
  const model = profile.model;
  if (typeof family !== 'string' || typeof model !== 'string') return undefined;
  return { family, model };
}

function nonUserSourceReasons(matrix: CapabilityMatrix): string[] {
  const reasons: string[] = [];
  for (const profile of matrix.profiles) {
    for (const kind of OUTCOME_TASK_KINDS) {
      const cell = profile.cells[kind];
      if (cell.kind !== 'value' || cell.source === 'user') continue;
      reasons.push(
        matrixInvalid(
          `${namedProfile(profile.family, profile.model, kind)} source must be "user" (found "${cell.source}")`,
        ),
      );
    }
  }
  return capReasons(reasons);
}

function namedProfile(
  family: string,
  model: string,
  taskKind: string | undefined,
): string {
  const base = `family "${family}" model "${model}"`;
  if (taskKind === undefined) return base;
  return `${base} task "${taskKind}"`;
}

function capReasons(reasons: readonly string[]): string[] {
  if (reasons.length <= MAX_MATRIX_INVALID_REASONS) return [...reasons];
  const shown = reasons.slice(0, MAX_MATRIX_INVALID_REASONS);
  const omitted = reasons.length - MAX_MATRIX_INVALID_REASONS;
  shown.push(matrixInvalid(`${omitted} more entries`));
  return shown;
}

function matrixInvalid(entry: string): string {
  return `${MATRIX_INVALID_PREFIX} ${entry}`;
}

function errorFacts(error: unknown): LaneRoutingLogMeta {
  const facts: LaneRoutingLogMeta = {};
  facts['name'] = error instanceof Error ? error.name : 'UnknownError';
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code;
    if (typeof code === 'string') facts['code'] = code;
  }
  return facts;
}
