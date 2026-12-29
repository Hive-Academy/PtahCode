import type {
  CliDetectionResult,
  LaneLimitState,
  PhaseKind,
} from '@ptah-extension/shared';
import { SUBAGENT_LANE_ID } from '@ptah-extension/shared';
import {
  isCatalogRefreshDue,
  type LaneCatalogRefresher,
  type LaneCatalogSnapshotReader,
} from '../catalog/lane-catalog.types';
import {
  effectiveMachineCapabilities,
  PhaseDefinitionError,
  resolvePhaseDefinition,
} from '../contracts/phase-definition-resolver';
import type { RouteDecideArgs } from '../contracts/route-decide-args.schema';
import type {
  ModelListStatus,
} from '../contracts/route-decide-result.schema';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import type {
  LaneModelEntry,
  LaneModelListing,
} from '../lane-model-listing.port';
import {
  MATRIX_INVALID_PREFIX,
  OUTCOMES_READER_ABSENT_REASON,
  OUTCOMES_UNAVAILABLE_REASON,
  NO_OUTCOME_HISTORY_REASON,
  MATRIX_LOAD_FAILED_REASON,
  MATRIX_TIMEOUT_REASON,
  OUTCOMES_TIMEOUT_REASON,
  type CapabilityMatrixSnapshot,
  type CapabilityMatrixStore,
  type MatrixLoadInput,
  type MatrixOutcomeQuery,
} from '../matrix/capability-matrix.store';
import { FAMILY_PROFILE_MODEL } from '../matrix/matrix.types';
import { EMPTY_OUTCOME_FIGURES } from '../matrix/outcome-figures';
import type { PhaseDefinitionReader } from '../phase-definition-reader.port';
import {
  laneCandidateId,
  toLaneCandidate,
  type LaneCandidate,
} from '../ranking/candidate.types';
import {
  emptyRotationState,
  ROTATION_UNAVAILABLE_REASON,
  type ChallengeClock,
  type RotationLoad,
  type RotationState,
} from '../ranking/rotation.store';
import { isPromotable, type FallbackModel, type ListedModel } from '../ranking/score';
import { MISSING_INPUTS, type MissingInput } from '../reasons/compile-reasons';
import type {
  RouteCandidateSource,
  RouteLimitEvidence,
  RouteRecentLimitInputs,
} from '../route-candidate-source.port';
import {
  GATHER_BUDGET_MS,
  LIMIT_SETTLEMENT_MARGIN_MS,
  NEUTRAL_SCORE,
  RECENT_USAGE_LIMIT_WINDOW_MS,
} from '../routing-constants';
import { applyLaneHealth, applyRecentLimits } from './recent-limit';
import {
  readCandidateToolsIncremental,
  sanitizeGatherReason,
} from './candidate-tools';
import {
  capRouteDeadline,
  createRouteDeadline,
  withinBudget,
  type RouteDeadline,
} from './route-deadline';

type GatePhases = Extract<RouteDecideArgs, { stage: 'gate-0.1' }>['phases'];

/**
 * Gather (data-flow step 4). One deadline races each input and each model list
 * on its own; a late or failed row stays eligible as `lane-default` and records
 * `models unknown for <lane> (<status>)`. Other missing inputs are recorded and
 * do not reject the call (Requirements 4.5, 11.2, 11.5).
 */

export interface LaneModelFacts {
  readonly models: readonly ListedModel[];
  readonly configuredModel?: FallbackModel;
  readonly status?: ModelListStatus;
}

export interface GatheredCall {
  readonly deadlineReads?: {
    readonly rows?: boolean;
    readonly roles?: boolean;
    readonly phaseDefinitions?: ReadonlySet<string>;
    readonly tools?: ReadonlyMap<string, ReadonlySet<string>>;
  };
  readonly childSessionEligible?: boolean;
  readonly lanes: readonly LaneCandidate[];
  readonly roles: readonly string[];
  readonly matrix: CapabilityMatrixSnapshot;
  readonly rotation: RotationState;
  readonly rotationUnavailable: boolean;
  readonly historyUnavailable?: boolean;
  readonly models: ReadonlyMap<string, LaneModelFacts>;
  readonly missing: readonly MissingInput[];
  /** Store phrases and per-lane/gather diagnostics not covered by `missing`. */
  readonly detailReasons: readonly string[];
  /** Wall-clock timestamp captured for this gather, used for evidence age. */
  readonly nowMs?: number;
  /**
   * The `seed-catalog-unmatched:` host text for this call (R10.3 `seed-unmatched`).
   * The same line also stays in `matrix.reasons` for the trace.
   */
  readonly seedUnmatched?: string;
  /** Phases with resolved machine capabilities when `phases` was provided. */
  readonly resolvedPhases?: GatePhases;
  /** Candidate tool lists by phase when `phases` was provided. */
  readonly toolNamesByPhase?: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly string[] | null>
  >;
}

export interface RouteMatrix {
  prepareRoute?: CapabilityMatrixStore['prepareRoute'];
  load(input: MatrixLoadInput): Promise<CapabilityMatrixSnapshot>;
}

export interface RouteRotation {
  readonly challengeRevision?: number;
  loadChallengeClock?(): ChallengeClock | undefined;
  saveChallengeClock?(clock: ChallengeClock): Promise<{ readonly persisted: boolean }>;
  load(): RotationLoad;
  save(state: RotationState): Promise<{ readonly persisted: boolean }>;
}

export async function gatherRouteCall(input: {
  readonly source: RouteCandidateSource;
  readonly listing: LaneModelListing | undefined;
  readonly choice?: boolean;
  /** `burnRatePenalty` setting; default true (D8). Off drops `facts.burn` from every lane. */
  readonly burnRatePenalty?: boolean;
  /** `laneHealthBreaker` setting; default true. Off leaves every lane healthy. */
  readonly laneHealthBreaker?: boolean;
  readonly catalog?: Pick<LaneCatalogSnapshotReader, 'get'> & LaneCatalogRefresher;
  readonly matrix: RouteMatrix;
  readonly rotation: RouteRotation;
  readonly logger: LaneRoutingLogger;
  readonly nowMs: number;
  readonly listingBudgetMs: number;
  readonly deadline?: RouteDeadline;
  readonly gatherBudgetMs?: number;
  readonly phases?: GatePhases;
  readonly phaseDefinitionReader?: PhaseDefinitionReader;
}): Promise<GatheredCall> {
  const gatherDeadline =
    input.deadline === undefined || input.deadline.remainingMs() === Infinity
      ? undefined
      : capRouteDeadline(
          input.deadline,
          input.gatherBudgetMs ?? GATHER_BUDGET_MS,
        );

  // Synchronous state reads do not await I/O.
  const rotation = loadRotation(input.rotation, input.logger);
  let childSessionEligible = false;
  let childEligibilityReason: string | undefined;
  try {
    childSessionEligible = input.source.childSessionEligible?.() ?? false;
  } catch (error: unknown) {
    input.logger.warn(
      '[lane-routing] child session eligibility could not be checked',
      logFacts(error),
    );
    childEligibilityReason = 'Child session eligibility could not be checked';
  }

  // Start row-independent reads immediately in parallel with rows().
  const rowsPromise = readRows(input.source, input.logger, gatherDeadline);
  const rolesPromise = readRoles(input.source, input.logger, gatherDeadline);
  const phaseDefs =
    input.phases === undefined
      ? undefined
      : startPhaseDefinitions(
          input.phases,
          input.phaseDefinitionReader,
          input.logger,
          gatherDeadline,
        );

  // Build provisional lane identities from rows so tool proofs start as soon as
  // candidate identities and phase requirements are known, independent of
  // limits, model lists, matrix, and (for non-custom-role candidates) roles.
  let rowsById: Awaited<ReturnType<RouteCandidateSource['rows']>>['rowsById'];
  const provisionalLanesPromise = rowsPromise.then(({ rows }) => {
    rowsById = rows.rowsById;
    return rows.map((row) => toLaneCandidate(row, null, null));
  });
  const provisionalRolesPromise = rolesPromise.then(
    (rolesResult) => rolesResult.roles,
  );
  const sourceTools = input.source.tools?.bind(input.source);
  const toolResultPromise =
    phaseDefs === undefined
      ? Promise.resolve(undefined)
      : readCandidateToolsIncremental(
          phaseDefs.phasePromises,
          {
            lanes: provisionalLanesPromise,
            roles: provisionalRolesPromise,
            childSessionEligible,
          },
          {
            ...input.source,
            tools: sourceTools === undefined ? undefined : (candidate, phase) =>
              rowsById === undefined
                ? sourceTools(candidate, phase)
                : sourceTools(candidate, phase, rowsById),
          },
          input.logger,
          gatherDeadline,
        );
  // A rows failure rethrows below before Promise.all observes the derived
  // reads, so mark them handled now. Promise.all still sees their outcome.
  observeLateFailure(provisionalLanesPromise);
  observeLateFailure(provisionalRolesPromise);
  observeLateFailure(toolResultPromise);
  observeLateFailure(rolesPromise);
  if (phaseDefs !== undefined) {
    phaseDefs.phasePromises.forEach(observeLateFailure);
    observeLateFailure(phaseDefs.reasonsPromise);
    observeLateFailure(phaseDefs.timedOutPhasesPromise);
  }

  const rows = await rowsPromise;
  const rowSnapshot = [...rows.rows];

  if (phaseDefs !== undefined) {
    // Let ready tool-proof reactions (provisional lane proofs and immediately
    // settled phase definitions or tool reads) start and observe their settled
    // outcomes before invoking independent adapters whose synchronous setup
    // could spend the remaining deadline budget.
    await provisionalLanesPromise;
    await flushReadyToolProofTurns();
  }

  const matrixPromise = loadMatrix(
    input.matrix,
    rowSnapshot,
    input.nowMs,
    input.logger,
    input.choice,
    gatherDeadline,
  );
  const burnOn = input.burnRatePenalty ?? true;
  const limitsPromise = readLimits(input.source, rowSnapshot, input.logger, burnOn, gatherDeadline);
  const recentPromise = readRecentLimitInputs(input.source, rowSnapshot, input.logger, gatherDeadline);
  const listedPromise = input.choice === true && input.catalog !== undefined
    ? readCatalogModels(
        input.catalog,
        input.listing,
        rowSnapshot,
        input.nowMs,
        input.listingBudgetMs,
        input.logger,
        gatherDeadline,
      )
    : listModels(
        // Without a catalog, on mode keeps today's listing path.
        input.listing,
        rowSnapshot,
        input.listingBudgetMs,
        input.logger,
        gatherDeadline,
      );
  const [
    limits,
    roles,
    listed,
    preparedMatrix,
    resolvedPhases,
    phaseDefReasons,
    timedOutPhaseDefinitions,
    toolResult,
    recentInputs,
  ] = await Promise.all([
    limitsPromise,
    rolesPromise,
    listedPromise,
    matrixPromise,
    phaseDefs === undefined
      ? Promise.resolve(undefined)
      : Promise.all(phaseDefs.phasePromises),
    phaseDefs === undefined
      ? Promise.resolve<readonly string[]>([])
      : phaseDefs.reasonsPromise,
    phaseDefs?.timedOutPhasesPromise,
    toolResultPromise,
    recentPromise,
  ]);

  const lanes = applyLaneHealth(
    applyRecentLimits(
      rowSnapshot.map((row) => {
        const lane = toLaneCandidate(row, limits.map, limits.evidence, input.nowMs);
        if (burnOn) return lane;
        const { burn: _burn, ...facts } = lane.facts;
        return {
          ...lane,
          facts,
          ...(lane.modelLimits && { modelLimits: { ...lane.modelLimits, burnRatePenalty: false } }),
        };
      }),
      recentInputs,
      input.nowMs,
    ),
    recentInputs,
    input.nowMs,
    input.laneHealthBreaker ?? true,
  );

  const { catalogLanes, incompleteFamilies } = routingCatalog(lanes, listed.byLaneId);
  const loadedMatrix = typeof preparedMatrix === 'function' ? preparedMatrix(catalogLanes) : preparedMatrix;
  const catalogReason = loadedMatrix.diagnoseCatalog?.(catalogLanes, incompleteFamilies);
  const matrix = catalogReason === undefined
    ? loadedMatrix
    : { ...loadedMatrix, reasons: [...loadedMatrix.reasons, catalogReason] };
  const matrixNotes = classifyMatrixReasons(matrix.reasons);
  const missing = orderedMissing([
    ...(rows.failed ? (['agent-list'] as const) : []),
    ...(limits.failed ? (['limits'] as const) : []),
    ...(roles.failed ? (['roles'] as const) : []),
    ...(listed.failed && listed.reasons.length === 0
      ? (['model-lists'] as const)
      : []),
    ...matrixNotes.missing,
    ...(rotation.reason !== null ? (['rotation-store'] as const) : []),
  ]);

  const detailReasons: string[] = [
    ...matrixNotes.extra,
    ...listed.reasons,
    ...phaseDefReasons,
    ...(toolResult?.reasons ?? []),
    ...(childEligibilityReason ? [childEligibilityReason] : []),
  ];

  return {
    childSessionEligible,
    ...(rows.timedOut || roles.timedOut || timedOutPhaseDefinitions?.size || toolResult?.timedOutCandidatesByPhase.size
      ? { deadlineReads: {
          rows: rows.timedOut,
          roles: roles.timedOut,
          phaseDefinitions: timedOutPhaseDefinitions,
          tools: toolResult?.timedOutCandidatesByPhase,
        } }
      : {}),
    lanes,
    roles: [...roles.roles],
    matrix,
    rotation: rotation.state,
    rotationUnavailable: rotation.reason !== null,
    historyUnavailable: input.choice === true && (!matrix.evidence || matrix.reasons.some(reason => [
      OUTCOMES_READER_ABSENT_REASON, OUTCOMES_UNAVAILABLE_REASON, OUTCOMES_TIMEOUT_REASON,
      NO_OUTCOME_HISTORY_REASON, MATRIX_TIMEOUT_REASON, MATRIX_LOAD_FAILED_REASON,
    ].includes(reason))),
    models: listed.byLaneId,
    missing,
    detailReasons,
    nowMs: input.nowMs,
    ...(catalogReason === undefined ? {} : { seedUnmatched: catalogReason }),
    ...(resolvedPhases === undefined ? {} : { resolvedPhases }),
    ...(toolResult === undefined ? {} : { toolNamesByPhase: toolResult.byPhase }),
  };
}

async function readRows(
  source: RouteCandidateSource,
  logger: LaneRoutingLogger,
  deadline?: RouteDeadline,
): Promise<{
  readonly rows: Awaited<ReturnType<RouteCandidateSource['rows']>>;
  readonly failed: boolean;
  readonly timedOut?: true;
}> {
  if (deadline !== undefined) {
    const raced = await withinBudget(
      deadline,
      () => source.rows(),
      (error) => {
        logger.warn(
          '[lane-routing] agent list rejected after deadline',
          logFacts(error),
        );
      },
    );
    if (raced.kind === 'ok') return { rows: raced.value, failed: false };
    if (raced.kind === 'deadline') {
      logger.warn('[lane-routing] agent list timed out');
      return { rows: [], failed: true, timedOut: true };
    }
    logger.warn('[lane-routing] agent list failed', logFacts(raced.error));
    return { rows: [], failed: true };
  }
  try {
    const rows = await source.rows();
    return { rows, failed: false };
  } catch (error: unknown) {
    logger.warn('[lane-routing] agent list failed', logFacts(error));
    return { rows: [], failed: true };
  }
}

async function readLimits(
  source: RouteCandidateSource,
  rows: readonly CliDetectionResult[],
  logger: LaneRoutingLogger,
  burnRatePenalty: boolean,
  deadline?: RouteDeadline,
): Promise<{
  readonly map: ReadonlyMap<string, LaneLimitState> | null;
  readonly evidence: ReadonlyMap<string, RouteLimitEvidence> | null;
  readonly failed: boolean;
}> {
  const map = new Map<string, LaneLimitState>();
  const evidence = new Map<string, RouteLimitEvidence>();
  const remaining = deadline?.remainingMs() ?? Infinity;
  const deadlineMs = Number.isFinite(remaining) ? remaining - LIMIT_SETTLEMENT_MARGIN_MS : undefined;
  const readEvidence = source.limitEvidence;
  const settled = await Promise.all(rows.map(async (row) => {
    const id = laneCandidateId(row);
    const read = async (signal?: AbortSignal) => {
      const options = deadlineMs === undefined ? undefined : { deadlineMs, signal };
      if (readEvidence !== undefined) {
        const result = await readEvidence.call(source, [row], burnRatePenalty ? options : { ...options, burnRatePenalty });
        return { failed: result === null, entry: result?.get(id) };
      }
      const result = await source.limits([row], options);
      return { failed: result === null, state: result?.get(id) };
    };
    if (deadlineMs !== undefined && deadlineMs <= 0) {
      return { id, result: { kind: 'deadline' } as const };
    }
    if (deadline !== undefined) {
      const result = await withinBudget(deadline, read, (error) => {
        logger.warn('[lane-routing] lane limits rejected after deadline', logFacts(error));
      });
      return { id, result };
    }
    try {
      return { id, result: { kind: 'ok', value: await read() } as const };
    } catch (error: unknown) {
      return { id, result: { kind: 'error', error } as const };
    }
  }));

  let failed = false;
  for (const { id, result } of settled) {
    if (result.kind === 'deadline') {
      evidence.set(id, { state: 'unknown', lookup: 'timeout', status: null, readAt: null });
      logger.warn('[lane-routing] lane limits timed out', { lane: id });
      failed = true;
    } else if (result.kind === 'error') {
      logger.warn('[lane-routing] lane limits failed', logFacts(result.error));
      failed = true;
    } else {
      const { entry, state } = result.value;
      if (entry !== undefined) evidence.set(id, entry);
      if (state !== undefined) map.set(id, state);
      failed ||= result.value.failed;
    }
  }
  return { map, evidence, failed };
}

/**
 * One read of recent outcome rows and stops for every row (R21), inside the
 * gather deadline. Absent, rejected, timed-out or null -> null, so every lane
 * keeps the state its usage source gave (enrichment only, never `missing`).
 */
async function readRecentLimitInputs(
  source: RouteCandidateSource,
  rows: readonly CliDetectionResult[],
  logger: LaneRoutingLogger,
  deadline?: RouteDeadline,
): Promise<ReadonlyMap<string, RouteRecentLimitInputs> | null> {
  const readInputs = source.recentLimitInputs;
  if (readInputs === undefined || rows.length === 0) return null;
  const remaining = deadline?.remainingMs() ?? Infinity;
  const deadlineMs = Number.isFinite(remaining) ? remaining - LIMIT_SETTLEMENT_MARGIN_MS : undefined;
  if (deadlineMs !== undefined && deadlineMs <= 0) return null;
  const read = (signal?: AbortSignal) => readInputs.call(source, rows, {
    windowMs: RECENT_USAGE_LIMIT_WINDOW_MS,
    ...(deadlineMs === undefined ? {} : { deadlineMs }),
    ...(signal === undefined ? {} : { signal }),
  });
  if (deadline !== undefined) {
    const raced = await withinBudget(deadline, read, (error) => {
      logger.warn('[lane-routing] recent usage-limit evidence rejected after deadline', logFacts(error));
    });
    if (raced.kind === 'ok') return raced.value;
    if (raced.kind === 'deadline') {
      logger.warn('[lane-routing] recent usage-limit evidence timed out');
    } else {
      logger.warn('[lane-routing] recent usage-limit evidence failed', logFacts(raced.error));
    }
    return null;
  }
  try {
    return await read();
  } catch (error: unknown) {
    // degradation-audit: reported - logged; lanes keep the usage-source state (R21 enrichment only).
    logger.warn('[lane-routing] recent usage-limit evidence failed', logFacts(error));
    return null;
  }
}

async function readRoles(
  source: RouteCandidateSource,
  logger: LaneRoutingLogger,
  deadline?: RouteDeadline,
): Promise<{ readonly roles: readonly string[]; readonly failed: boolean; readonly timedOut?: true }> {
  if (deadline !== undefined) {
    const raced = await withinBudget(
      deadline,
      () => source.roles(),
      (error) => {
        logger.warn(
          '[lane-routing] role list rejected after deadline',
          logFacts(error),
        );
      },
    );
    if (raced.kind === 'ok') return { roles: raced.value, failed: false };
    if (raced.kind === 'deadline') {
      logger.warn('[lane-routing] role list timed out');
      return { roles: [], failed: true, timedOut: true };
    }
    logger.warn('[lane-routing] role list failed', logFacts(raced.error));
    return { roles: [], failed: true };
  }
  try {
    const roles = await source.roles();
    return { roles, failed: false };
  } catch (error: unknown) {
    logger.warn('[lane-routing] role list failed', logFacts(error));
    return { roles: [], failed: true };
  }
}

async function listModels(
  listing: LaneModelListing | undefined,
  rows: readonly CliDetectionResult[],
  budgetMs: number,
  logger: LaneRoutingLogger,
  deadline?: RouteDeadline,
): Promise<{
  readonly byLaneId: ReadonlyMap<string, LaneModelFacts>;
  readonly failed: boolean;
  readonly reasons: readonly string[];
}> {
  if (rows.length === 0) {
    return { byLaneId: new Map(), failed: false, reasons: [] };
  }
  if (listing === undefined) {
    logger.warn('[lane-routing] model listing is not registered');
    const byLaneId = new Map<string, LaneModelFacts>();
    const reasons: string[] = [];
    for (const row of rows) {
      const id = laneCandidateId(row);
      byLaneId.set(id, { models: [], status: 'unregistered' });
      reasons.push(modelUnknownReason(id, 'unregistered'));
    }
    return { byLaneId, failed: true, reasons };
  }
  const pairs = await Promise.all(
    rows.map(async (row) => {
      const result = await listOne(listing, row, budgetMs, logger, deadline);
      return [row, result] as const;
    }),
  );
  const byLaneId = new Map<string, LaneModelFacts>();
  const reasons: string[] = [];
  let failed = false;
  for (const [row, result] of pairs) {
    const id = laneCandidateId(row);
    if (result.status !== 'ok') {
      failed = true;
      byLaneId.set(id, { models: [], status: result.status });
      reasons.push(modelUnknownReason(id, result.status));
      continue;
    }
    byLaneId.set(id, { ...factsFrom(result.models, row, listing), status: 'ok' });
  }
  return { byLaneId, failed, reasons };
}

async function readCatalogModels(
  catalog: Pick<LaneCatalogSnapshotReader, 'get'> & LaneCatalogRefresher,
  listing: LaneModelListing | undefined,
  rows: readonly CliDetectionResult[],
  nowMs: number,
  budgetMs: number,
  logger: LaneRoutingLogger,
  deadline?: RouteDeadline,
): Promise<Awaited<ReturnType<typeof listModels>>> {
  const pairs = await Promise.all(
    rows.map(async (row) => {
      const id = laneCandidateId(row);
      let entry = catalog.get(id);
      if (entry?.lastOkAt != null) {
        catalog.refreshIfDue(row, nowMs);
      } else if (isCatalogRefreshDue(entry, nowMs)) {
        const rowDeadline =
          deadline === undefined
            ? createRouteDeadline(performance.now() + budgetMs)
            : capRouteDeadline(deadline, budgetMs);
        // The catalog owns the refresh lifetime, so only the route's wait is bounded here.
        const raced = await withinBudget(
          rowDeadline,
          () => catalog.refresh(row, nowMs),
          (error) => logger.warn('[lane-routing] catalog refresh rejected after deadline', {
            laneId: id,
            ...logFacts(error),
          }),
        );
        if (raced.kind === 'deadline') {
          return { id, facts: { models: [], status: 'timeout' } as const };
        }
        if (raced.kind === 'error') {
          logger.warn('[lane-routing] catalog refresh failed', {
            laneId: id,
            ...logFacts(raced.error),
          });
          return { id, facts: { models: [], status: 'error' } as const };
        }
        entry = raced.value;
      }

      if (entry?.lastOkAt == null) {
        const status = entry?.status === 'timeout' || entry?.status === 'error' ? entry.status : 'empty';
        return { id, facts: { models: [], status } as const };
      }

      const ageMs = Math.max(0, nowMs - entry.lastOkAt);
      return {
        id,
        facts: { ...factsFrom(entry.models, row, listing), status: 'ok' } as const,
        reason: entry.status === 'ok'
          ? undefined
          : `catalog for ${id} is ${ageMs}ms old (${entry.status})`,
      };
    }),
  );
  const byLaneId = new Map<string, LaneModelFacts>();
  const reasons: string[] = [];
  let failed = false;
  for (const { id, facts, reason } of pairs) {
    byLaneId.set(id, facts);
    if (facts.status !== 'ok') {
      failed = true;
      reasons.push(modelUnknownReason(id, facts.status));
    } else if (reason !== undefined) {
      reasons.push(reason);
    }
  }
  return { byLaneId, failed, reasons };
}

function modelUnknownReason(
  laneId: string,
  status: Exclude<ModelListStatus, 'ok'>,
): string {
  return `models unknown for ${laneId} (${status})`;
}

type ListOneResult =
  | { readonly status: 'ok'; readonly models: readonly LaneModelEntry[] }
  | { readonly status: 'timeout' | 'error' | 'empty' };

/**
 * Race one row against the listing budget (and optional call deadline).
 * A deadline abort is always classified as `timeout` regardless of callback
 * settlement order, and losing promises are observed so they never surface as
 * unhandled rejections.
 */
async function listOne(
  listing: LaneModelListing,
  row: CliDetectionResult,
  budgetMs: number,
  logger: LaneRoutingLogger,
  deadline?: RouteDeadline,
): Promise<ListOneResult> {
  const rowDeadline =
    deadline !== undefined
      ? capRouteDeadline(deadline, budgetMs)
      : createRouteDeadline(performance.now() + budgetMs);
  const raced = await withinBudget(
    rowDeadline,
    (signal) => listing.list(row, signal),
    (error) => {
      logger.warn('[lane-routing] model list rejected after deadline', {
        cli: row.cli,
        ...logFacts(error),
      });
    },
  );
  if (raced.kind === 'deadline') {
    return { status: 'timeout' };
  }
  if (raced.kind === 'error') {
    logger.warn('[lane-routing] model list failed', {
      cli: row.cli,
      ...logFacts(raced.error),
    });
    return { status: 'error' };
  }
  if (raced.value.length === 0) {
    return { status: 'empty' };
  }
  return { status: 'ok', models: raced.value };
}

function factsFrom(
  entries: readonly LaneModelEntry[],
  row: CliDetectionResult,
  listing: LaneModelListing | undefined,
): LaneModelFacts {
  const setting = row.cli === 'ptah-cli' ? undefined : listing?.configuredModel?.(row.cli);
  const models: ListedModel[] = [];
  let configured: FallbackModel | undefined;
  for (const entry of entries) {
    const provenance = entry.id === setting && isPromotable(entry) ? 'configured' : entry.provenance;
    models.push({
      id: entry.id,
      provenance,
      ...(entry.auto === true ? { auto: true } : {}),
      ...(entry.efforts === undefined ? {} : { efforts: entry.efforts }),
    });
    if (configured === undefined && provenance === 'configured') {
      configured = { id: entry.id, provenance: 'configured' };
    }
  }
  return configured === undefined
    ? { models }
    : { models, configuredModel: configured };
}

function routingCatalog(
  lanes: readonly LaneCandidate[],
  byLaneId: ReadonlyMap<string, LaneModelFacts>,
) {
  const incompleteFamilies = new Set<string>();
  const catalogLanes = lanes.filter(lane => lane.installed).map(lane => {
    const facts = byLaneId.get(lane.id);
    // Only a settled `ok` listing proves which models a family has; any other status
    // (timeout, error, empty, unregistered) must not be reported as an unmatched catalog.
    if (facts?.status !== 'ok') incompleteFamilies.add(lane.family);
    const models = facts?.models ?? [];
    return {
      family: lane.family,
      modelIds: models.map(model => model.id),
      effortsByModel: new Map(models.flatMap(({ id, efforts }) =>
        efforts && efforts.provenance !== 'unknown' ? [[id, efforts.supported] as const] : [],
      )),
    };
  });
  return { catalogLanes, incompleteFamilies };
}

async function loadMatrix(
  matrix: RouteMatrix,
  rows: readonly CliDetectionResult[],
  nowMs: number,
  logger: LaneRoutingLogger,
  choice?: boolean,
  deadline?: RouteDeadline,
) {
  const outcomeQueries: MatrixOutcomeQuery[] = rows.map((row) => ({
    laneId: laneCandidateId(row),
    subagent: false,
  }));
  outcomeQueries.push({ laneId: SUBAGENT_LANE_ID, subagent: true });
  let settledOutcomes: Parameters<NonNullable<MatrixLoadInput['onOutcomesSettled']>>[0] | undefined;
  const failed = (error: unknown) => {
    logger.warn('[lane-routing] capability matrix could not be loaded', logFacts(error));
    return neutralSnapshot([MATRIX_LOAD_FAILED_REASON, ...(settledOutcomes?.reasons ?? [])], settledOutcomes?.outcomeFigures);
  };
  const load = async (signal?: AbortSignal) => {
    const input: MatrixLoadInput = {
      nowMs,
      outcomeQueries,
      ...(choice === true ? { choice: true } : {}),
      onOutcomesSettled: (outcomes) => {
        if (!signal?.aborted && (deadline === undefined || deadline.remainingMs() > 0)) {
          settledOutcomes = outcomes;
        }
      },
    };
    if (!matrix.prepareRoute) return matrix.load(input);
    const finalize = await matrix.prepareRoute(input);
    return (catalog: MatrixLoadInput['catalogLanes']) => {
      try {
        return finalize(catalog);
      } catch (error: unknown) {
        return failed(error);
      }
    };
  };
  if (deadline !== undefined) {
    const raced = await withinBudget(
      deadline,
      load,
      (error) => {
        logger.warn(
          '[lane-routing] capability matrix rejected after deadline',
          logFacts(error),
        );
      },
    );
    if (raced.kind === 'ok') return raced.value;
    if (raced.kind === 'deadline') {
      logger.warn('[lane-routing] capability matrix load timed out');
      return neutralSnapshot(
        [MATRIX_TIMEOUT_REASON, ...(settledOutcomes?.reasons ?? [OUTCOMES_TIMEOUT_REASON])],
        settledOutcomes?.outcomeFigures,
      );
    }
    return failed(raced.error);
  }
  try {
    return await load();
  } catch (error: unknown) {
    return failed(error);
  }
}

function neutralSnapshot(
  reasons: readonly string[],
  outcomeFigures = EMPTY_OUTCOME_FIGURES,
): CapabilityMatrixSnapshot {
  return {
    outcomeFigures,
    reasons,
    resolve: (family, model, taskKind) => ({
      family,
      model,
      profileModel: FAMILY_PROFILE_MODEL,
      taskKind,
      layers: {},
      cell: { kind: 'unknown' },
      score: NEUTRAL_SCORE,
      noProfile: true,
    }),
  };
}

type GatePhase = GatePhases[number];
type PhaseDefinitionFailureCause = 'timeout' | 'error' | 'invalid';

interface PhaseDefinitionOutcome {
  readonly timedOut?: true;
  readonly capabilities: GatePhase['requiredCapabilities'];
  readonly reason?: string;
}

const MAX_PHASE_KIND_LABEL_CHARS = 64;
const READY_TOOL_PROOF_MICROTASK_TURNS = 6;

async function flushReadyToolProofTurns(): Promise<void> {
  for (let turn = 0; turn < READY_TOOL_PROOF_MICROTASK_TURNS; turn += 1) {
    await Promise.resolve();
  }
}

function phaseDefinitionUnavailableReason(
  kind: PhaseKind,
  cause: PhaseDefinitionFailureCause,
): string {
  const safeKind =
    sanitizeGatherReason(String(kind), MAX_PHASE_KIND_LABEL_CHARS) || 'unknown';
  return sanitizeGatherReason(
    `phase definition unavailable for ${safeKind} (${cause})`,
  );
}

function phaseDefinitionErrorCause(
  error: unknown,
): Exclude<PhaseDefinitionFailureCause, 'timeout'> {
  return error instanceof PhaseDefinitionError && error.code !== 'MISSING'
    ? 'invalid'
    : 'error';
}

function startPhaseDefinitions(
  phases: GatePhases,
  reader: PhaseDefinitionReader | undefined,
  logger: LaneRoutingLogger,
  deadline?: RouteDeadline,
): {
  readonly phasePromises: readonly Promise<GatePhase>[];
  readonly reasonsPromise: Promise<readonly string[]>;
  readonly timedOutPhasesPromise: Promise<ReadonlySet<string>>;
} {
  const kindsToRead: PhaseKind[] = [];
  for (const phase of phases) {
    if (
      phase.requiredCapabilities === undefined &&
      !kindsToRead.includes(phase.kind)
    ) {
      kindsToRead.push(phase.kind);
    }
  }

  const outcomeByKind = new Map<PhaseKind, Promise<PhaseDefinitionOutcome>>();
  const outcomePromises: Promise<PhaseDefinitionOutcome>[] = [];
  for (const kind of kindsToRead) {
    const promise = readOnePhaseDefinition(kind, reader, logger, deadline);
    outcomeByKind.set(kind, promise);
    outcomePromises.push(promise);
  }

  const phasePromises: readonly Promise<GatePhase>[] = phases.map((phase) => {
    if (phase.requiredCapabilities !== undefined) {
      return Promise.resolve(phase);
    }
    const pending = outcomeByKind.get(phase.kind);
    if (pending === undefined) {
      return Promise.resolve({
        ...phase,
        requiredCapabilities: legacyCapabilities(phase.kind),
      });
    }
    return pending.then((outcome) => ({
      ...phase,
      requiredCapabilities:
        outcome.capabilities ?? legacyCapabilities(phase.kind),
    }));
  });

  const outcomes = Promise.all(outcomePromises);
  const reasonsPromise = outcomes.then((outcomes) => {
    const reasons: string[] = [];
    for (const outcome of outcomes) {
      if (outcome.reason !== undefined) {
        reasons.push(outcome.reason);
      }
    }
    return reasons;
  });

  const timedOutPhasesPromise = outcomes.then((outcomes) => {
    const timedOutKinds = new Set(kindsToRead.filter((_, index) => outcomes[index].timedOut));
    return new Set(phases
      .filter((phase) => phase.requiredCapabilities === undefined && timedOutKinds.has(phase.kind))
      .map((phase) => phase.id));
  });

  return { phasePromises, reasonsPromise, timedOutPhasesPromise };
}

function warnPhaseDefUnavailable(
  logger: LaneRoutingLogger,
  kind: PhaseKind,
  error: unknown,
): void {
  logger.warn(
    '[lane-routing] phase definition unavailable; using legacy machine capabilities',
    {
      kind,
      errorName: error instanceof Error ? error.name : 'unknown',
      code: error instanceof PhaseDefinitionError ? error.code : undefined,
    },
  );
}

async function readOnePhaseDefinition(
  kind: PhaseKind,
  reader: PhaseDefinitionReader | undefined,
  logger: LaneRoutingLogger,
  deadline?: RouteDeadline,
): Promise<PhaseDefinitionOutcome> {
  const legacy = legacyCapabilities(kind);
  if (reader === undefined) {
    return { capabilities: legacy };
  }
  if (deadline !== undefined) {
    const raced = await withinBudget(
      deadline,
      () => reader.read(kind),
      (error) => {
        logger.warn(
          '[lane-routing] phase definition rejected after deadline',
          { kind, ...logFacts(error) },
        );
      },
    );
    if (raced.kind === 'deadline') {
      logger.warn(
        '[lane-routing] phase definition timed out; using legacy machine capabilities',
        { kind },
      );
      return {
        capabilities: legacy,
        timedOut: true,
        reason: phaseDefinitionUnavailableReason(kind, 'timeout'),
      };
    }
    if (raced.kind === 'error') {
      warnPhaseDefUnavailable(logger, kind, raced.error);
      return {
        capabilities: legacy,
        reason: phaseDefinitionUnavailableReason(
          kind,
          phaseDefinitionErrorCause(raced.error),
        ),
      };
    }
    return parsePhaseCapabilities(kind, raced.value, logger, legacy);
  }
  try {
    const text = await reader.read(kind);
    return parsePhaseCapabilities(kind, text, logger, legacy);
  } catch (error: unknown) {
    warnPhaseDefUnavailable(logger, kind, error);
    return {
      capabilities: legacy,
      reason: phaseDefinitionUnavailableReason(
        kind,
        phaseDefinitionErrorCause(error),
      ),
    };
  }
}

function parsePhaseCapabilities(
  kind: PhaseKind,
  text: string,
  logger: LaneRoutingLogger,
  legacy: GatePhase['requiredCapabilities'],
): PhaseDefinitionOutcome {
  try {
    const definition = resolvePhaseDefinition(kind, () => text).definition;
    if (definition.version === 1) {
      logger.warn(
        '[lane-routing] version 1 phase definition; using legacy machine capabilities',
        { kind },
      );
    }
    return { capabilities: [...effectiveMachineCapabilities(definition)] };
  } catch (error: unknown) {
    warnPhaseDefUnavailable(logger, kind, error);
    return {
      capabilities: legacy,
      reason: phaseDefinitionUnavailableReason(kind, 'invalid'),
    };
  }
}

function legacyCapabilities(
  kind: PhaseKind,
): NonNullable<GatePhases[number]['requiredCapabilities']> {
  return kind === 'visual-review' || kind === 'design' ? ['browser'] : [];
}

function loadRotation(
  rotation: RouteRotation,
  logger: LaneRoutingLogger,
): RotationLoad {
  try {
    return rotation.load();
  } catch (error: unknown) {
    logger.warn(
      '[lane-routing] rotation state could not be read',
      logFacts(error),
    );
    return { state: emptyRotationState(), reason: ROTATION_UNAVAILABLE_REASON };
  }
}

function classifyMatrixReasons(reasons: readonly string[]): {
  readonly missing: readonly MissingInput[];
  readonly extra: readonly string[];
} {
  const missing: MissingInput[] = [];
  const extra: string[] = [];
  for (const reason of reasons) {
    if (reason.startsWith(MATRIX_INVALID_PREFIX)) {
      pushMissing(missing, 'matrix-file');
      extra.push(reason);
      continue;
    }
    if (reason === NO_OUTCOME_HISTORY_REASON) {
      pushMissing(missing, 'outcome-history');
      continue;
    }
    if (reason.length > 0) extra.push(reason);
  }
  return { missing, extra };
}

function pushMissing(list: MissingInput[], item: MissingInput): void {
  if (!list.includes(item)) list.push(item);
}

function orderedMissing(items: readonly MissingInput[]): MissingInput[] {
  return MISSING_INPUTS.filter((item) => items.includes(item));
}

/** Marks a started read as handled; its awaiting caller still sees the outcome. */
function observeLateFailure(promise: Promise<unknown>): void {
  // degradation-audit: reported - the caller that awaits this promise logs and handles its rejection.
  promise.catch(() => undefined);
}

function logFacts(error: unknown): {
  readonly name: string;
  readonly code?: string;
} {
  const name = error instanceof Error ? error.name : 'UnknownError';
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code;
    if (typeof code === 'string') return { name, code };
  }
  return { name };
}
