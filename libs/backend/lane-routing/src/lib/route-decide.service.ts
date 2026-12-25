/**
 * Route-decide pipeline (part A §6, Batch 21).
 *
 * Gather, constrain, score, spread, then at most two decision-model
 * requests. A live System One 404/405 is handed to
 * `recheckAfterLiveNotFound`. This service never calls `markUnsupported`
 * (decision #46, R3-2).
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  GateResultSchema,
  PreflightResultSchema,
  type ChosenEntry,
  type GateResult,
  type PreflightResult,
} from './contracts/route-decide-result.schema';
import {
  DecisionBriefSchema,
  type DecisionBrief,
} from './contracts/decision-brief.schema';
import { assembleDecisionBrief } from './brief/assemble-brief';
import { briefInputOf, type GateFacts } from './brief/brief-input';
import {
  PHASE_KINDS,
  PhaseHintsSchema,
  PhaseSchema,
  RouteDecideArgsSchema,
  type RouteDecideArgs,
} from './contracts/route-decide-args.schema';
import {
  DECISION_MODEL_TIMEOUT_MIN_MS,
  LANE_DEFAULT_MODEL,
  SYSTEM_CLI_TYPES,
  isRetiredRole,
  loggableErrorName,
  type LoggableErrorName,
} from '@ptah-extension/shared';
import type { LaneCatalogRefresher, LaneCatalogSnapshotReader } from './catalog/lane-catalog.types';
import type { DecisionModelConfig } from './decision-model/decision-model.config';
import { DecisionCaller, type DecisionCallerDependencies } from './decision-model/decision-caller';
import type { StructuredDecisionCompleter } from './decision-model/structured-decision.port';
import type { SystemOneClientOptions } from './decision-model/system-one.client';
import type { LaneModelListing } from './lane-model-listing.port';
import type { LaneRoutingLogger } from './lane-routing-logger';
import type { OutcomeFigureLookup } from './matrix/outcome-figures';
import type { RouteCandidateSource } from './route-candidate-source.port';
import type { RouteSpawnFacts, RankForSpawnInput, RankForSpawnResult, RankedReminderRoster, RankReminderInput } from './route-spawn.types';
import type { PhaseDefinitionReader } from './phase-definition-reader.port';
import type { RotationPick } from './ranking/rotation.store';
import { assembleGateResult } from './pipeline/assemble-gate';
import {
  emptyTally,
  noteUsage,
  preflightQuestions,
  readPreflight,
  usageOf,
} from './pipeline/preflight-answer';
import {
  gatherRouteCall,
  type GatheredCall,
  type RouteMatrix,
  type RouteRotation,
} from './pipeline/gather';
import {
  cappedPrimaries,
  runFixedRequest,
  runLaneRequest,
  type ModelDispatch,
  type ModelRequestOutcome,
  type SystemOneCaller,
} from './pipeline/model-refine';
import {
  dispatchMode,
  effectiveTotal,
  isReviewPhase,
  laneQuestion,
  planRoutePhases,
  storePass,
  type DispatchMode,
  type GateArgs,
  type OpenedCaller,
  type PassContext,
  type PhasePlan,
  type PhaseResolution,
} from './pipeline/phase-plan';
import { isSendable } from './pipeline/phase-resolve';
import { byStakes, stakesOf } from './pipeline/question-order';
import { reviewCoverageOf, reviewTargetsOf, type ReviewCoverage } from './pipeline/review-coverage';
import { laneForModel, scoreModelPool, scoreSiblingPool } from './pipeline/phase-pool';
import { constrainPhase, type KnownPhaseExecutor } from './ranking/hard-constraints';
import { emptyOutcome } from './pipeline/model-call';
import {
  capRouteDeadline,
  createRouteDeadline,
  withinBudget,
  type RouteDeadline,
} from './pipeline/route-deadline';
import { laneCandidateId, type RoutingCandidate } from './ranking/candidate.types';
import { advanceClock } from './ranking/challenger';
import {
  emptyRotationState,
  optionRotationKey,
  rotationKey,
  withPick,
  type ChallengeClock,
  type RotationState,
} from './ranking/rotation.store';
import { overallConfidence } from './reasons/confidence';
import { compilePreflightReasons } from './reasons/compile-reasons';
import { gateSummary, preflightSummary, type DecisionSummaryFacts } from './reasons/decision-summary';
import {
  gatePinAttestationKey,
  RouteRecordRegistry,
  type RouteOwnershipStatus,
  type RoutePhaseContext,
  type RouteLaneFallback,
  type RouteLaneSelector,
  type RouteRecordReader,
  type SessionPhaseContext,
  type StoredSessionPhase,
  type StoredSessionPhasePin,
} from './route/route-record.registry';
import type { PreflightReuseCache } from './scope/preflight-reuse-cache';
import type { RoutingRulesReadResult } from './scope/routing-rules-setting';
import {
  DECISION_QUESTIONS_PER_CALL,
  CHALLENGE_DUE,
  DECISION_REQUEST_TIMEOUT_MS,
  MAX_DECISION_REQUESTS,
  MODEL_LISTING_BUDGET_MS,
  QUESTIONS_PER_REQUEST,
  REQUEST_SIZE_LIMIT_BYTES,
  ROUTE_DEADLINE_MS,
  ROUTE_RETURN_RESERVE_MS,
} from './routing-constants';

/**
 * What `decide()` returns. Gate 0.1 is the Decision Brief (or brief + trace).
 * Pre-flight stays the internal result: the host coordinator records its
 * proposal labels for calibration (R20.3), and the MCP tool projects it with
 * `toPreflightWire` before it reaches an agent (R18.1).
 */
export type RouteDecideOutput = PreflightResult | DecisionBrief;

export interface RouteDecideSeams {
  readonly now?: () => number;
  readonly monotonicNow?: () => number;
  readonly maxRequestBytes?: number;
  readonly listingBudgetMs?: number;
  /** Receives the options the default client would use, including the timeout. */
  readonly systemOne?: (options: SystemOneClientOptions) => SystemOneCaller;
}

export interface RouteDecideDependencies extends Pick<DecisionCallerDependencies, 'guard'> {
  readonly routingRulesSetting?: {
    read(): RoutingRulesReadResult | Promise<RoutingRulesReadResult>;
  };
  /** Standing routing guidance for the decision model (default none). */
  readonly routingGuidanceSetting?: { read(): string | Promise<string> };
  readonly rotationSetting?: { isEnabled(): boolean };
  readonly performanceRouting?: { isEnabled(): boolean };
  /** `burnRatePenalty` setting (default on). Absent reads as on. */
  readonly burnRatePenaltySetting?: { isEnabled(): boolean | Promise<boolean> };
  /** `laneHealthBreaker` setting (default on). Absent reads as on. */
  readonly laneHealthBreakerSetting?: { isEnabled(): boolean };
  readonly catalog?: Pick<LaneCatalogSnapshotReader, 'get'> & LaneCatalogRefresher;
  readonly newRouteId?: () => string;
  readonly config: DecisionModelConfig;
  readonly readPrefillTokensPerSecond?: () => unknown;
  readonly matrix: RouteMatrix;
  readonly rotation: RouteRotation;
  readonly logger: LaneRoutingLogger;
  readonly listing?: LaneModelListing;
  readonly structured?: StructuredDecisionCompleter;
  readonly reuse?: PreflightReuseCache;
  readonly phaseDefinitionReader?: PhaseDefinitionReader;
  readonly seams?: RouteDecideSeams;
}

const ROTATION_SAVE_TIMEOUT_MS = 1000;

type PreflightArgs = Extract<RouteDecideArgs, { stage: 'pre-flight' }>;

/**
 * Plain class. The register function builds it with `useFactory` because
 * the listing and structured ports are optional and the seams are not
 * constructor tokens.
 */
export interface RotationStateReader {
  getLastPicks(): { readonly entries: readonly RotationPick[]; readonly reason: string | null };
}

const EarlierAuthorsSchema = z.array(z.object({
  phaseId: z.string().regex(/\S/),
  kind: z.enum(PHASE_KINDS),
  family: z.string().regex(/\S/),
})).optional();
const RequestModelSchema = z.string().regex(/\S/).max(200).optional();
const OptionalPhaseHintsSchema = PhaseHintsSchema.optional();
const OptionalHostPhaseSchema = PhaseSchema.optional();

type GatePhaseContext = Pick<RoutePhaseContext, 'phaseKind' | 'earlierAuthors'>;

function storedLanePinOf(
  row: Pick<ChosenEntry, 'status' | 'executor' | 'source' | 'phaseId'> | { status: 'unavailable' } | undefined,
  pinModel: string | undefined,
  attestedGatePins?: ReadonlySet<string>,
): StoredSessionPhasePin | undefined {
  if (row?.status !== 'chosen' || row.source !== 'pin') return undefined;
  let selector: StoredSessionPhasePin['selector'];
  if (row.executor.kind === 'lane') {
    if (row.executor.ptahCliId !== undefined) {
      selector = { ptahCliId: row.executor.ptahCliId };
    } else {
      const cli = SYSTEM_CLI_TYPES.find((candidate) => candidate === row.executor.cli);
      if (cli !== undefined) selector = { cli };
    }
  }
  const gatePinValidated = attestedGatePins?.has(gatePinAttestationKey(row.phaseId, row.executor.id)) ? true : undefined;
  return {
    laneId: row.executor.id,
    ...(selector !== undefined ? { selector } : {}),
    ...(pinModel !== undefined ? { model: pinModel } : {}),
    ...(gatePinValidated ? { gatePinValidated: true } : {}),
  };
}

function buildSessionPhaseContext(
  args: GateArgs,
  roster: GateResult['roster'],
  phaseContexts: ReadonlyMap<string, GatePhaseContext>,
  calibration: RouteSpawnFacts['calibration'],
  revision: number,
  attestedGatePins?: ReadonlySet<string>,
): Omit<SessionPhaseContext, 'sessionId'> {
  const unresolved = new Map<string, PhaseResolution>();
  const pinModelByPhase = new Map(args.pins?.map((pin) => [pin.phaseId, pin.model]));
  const phases: StoredSessionPhase[] = args.phases.map((phase) => {
    const row = roster.find((entry) => entry.phaseId === phase.id);
    const ctx = phaseContexts.get(phase.id);
    const requiresAuthorContext = isReviewPhase(phase.kind) &&
      reviewTargetsOf(phase, args.phases, unresolved).length > 0;
    const pin = storedLanePinOf(row, pinModelByPhase.get(phase.id), attestedGatePins);
    return {
      phase,
      earlierAuthors: ctx?.earlierAuthors ?? [],
      ...(row?.status === 'chosen' ? { executorKind: row.executor.kind } : {}),
      ...(requiresAuthorContext ? { requiresAuthorContext: true } : {}),
      ...(pin !== undefined ? { pin } : {}),
    };
  });
  return { revision, taskType: args.taskType, depth: args.depth, calibration: calibration ?? null, phases };
}

export class RouteDecideService implements RotationStateReader, RouteRecordReader {
  private rotationWrites = Promise.resolve();
  private readonly decisionCaller: DecisionCaller;
  private readonly routeRecords = new RouteRecordRegistry();

  constructor(private readonly deps: RouteDecideDependencies) {
    this.decisionCaller = new DecisionCaller(deps);
  }

  getLastPicks(): { readonly entries: readonly RotationPick[]; readonly reason: string | null } {
    const loaded = this.deps.rotation.load();
    return { entries: loaded.state.entries, reason: loaded.reason };
  }

  spawnFacts(routeId: string, phaseId: string, callerSessionId?: string): RouteSpawnFacts | null {
    return this.routeRecords.spawnFacts(routeId, phaseId, callerSessionId);
  }

  markPrimaryDispatched(routeId: string, phaseId: string, callerSessionId: string, executor: RouteLaneSelector): boolean {
    return this.routeRecords.markPrimaryDispatched(routeId, phaseId, callerSessionId, executor);
  }

  fallbackAllowed(routeId: string, phaseId: string, callerSessionId: string, candidate: RouteLaneFallback): boolean {
    return this.routeRecords.fallbackAllowed(routeId, phaseId, callerSessionId, candidate);
  }

  spawnContext(routeId: string, phaseId: string, callerSessionId?: string): RoutePhaseContext | null {
    return this.routeRecords.spawnContext(routeId, phaseId, callerSessionId);
  }

  sessionPhaseContext(sessionId: string, routeId?: string): SessionPhaseContext | null {
    return this.routeRecords.sessionPhaseContext(sessionId, routeId);
  }

  routeOwnership(routeId: string, phaseId: string, callerSessionId?: string): RouteOwnershipStatus {
    return this.routeRecords.routeOwnership(routeId, phaseId, callerSessionId);
  }

  setSessionPhaseContext(sessionId: string, context: Omit<SessionPhaseContext, 'sessionId'>): void {
    this.routeRecords.setSessionPhaseContext(sessionId, context);
  }

  setHostRouteSession(tabId: string, sessionId: string): void {
    this.routeRecords.setHostRouteSession(tabId, sessionId);
  }

  clearSessionPhaseContext(sessionId: string): void {
    this.routeRecords.clearSessionPhaseContext(sessionId);
  }

  async decide(
    args: unknown,
    source: RouteCandidateSource,
    context?: {
      readonly sessionKey?: string;
      readonly deadlineAtMs?: number;
      readonly validatedGatePins?: ReadonlySet<string>;
    },
  ): Promise<RouteDecideOutput> {
    const started = this.nowMs;
    const monotonicNow = this.deps.seams?.monotonicNow ?? (() => performance.now());
    const enteredAt = monotonicNow();
    let stage: 'pre-flight' | 'gate-0.1' | 'unknown' = 'unknown';
    try {
      const parsed = RouteDecideArgsSchema.safeParse(args);
      if (!parsed.success) {
        throw schemaError('invalid route decide args', parsed.error);
      }
      stage = parsed.data.stage;
      const suppliedDeadline = context?.deadlineAtMs;
      const deadline = createRouteDeadline(
        suppliedDeadline !== undefined && Number.isFinite(suppliedDeadline)
          ? suppliedDeadline
          : enteredAt + ROUTE_DEADLINE_MS[stage],
        monotonicNow,
      );
      const ioDeadline = createRouteDeadline(
        deadline.deadlineAtMs - ROUTE_RETURN_RESERVE_MS,
        monotonicNow,
      );
      if (parsed.data.stage === 'pre-flight') {
        if (context?.sessionKey !== undefined && this.deps.reuse !== undefined) {
          const fingerprint = JSON.stringify(this.deps.config.getSelection());
          const cached = this.deps.reuse.get(context.sessionKey, fingerprint);
          if (cached !== null) {
            const reused = PreflightResultSchema.safeParse({
              ...cached,
              reasons: [...cached.reasons, 'reused host pre-flight result'],
              usage: {
                requests: 0,
                inputTokens: null,
                outputTokens: null,
                costUsd: null,
              },
            });
            if (!reused.success) {
              throw schemaError(
                'route decide result failed schema',
                reused.error,
              );
            }
            this.logSummary(() => preflightSummary(reused.data, {
              durationMs: this.nowMs - started, caller: 'unset', model: null,
              timeoutMs: null, reused: true, outcomeFigures: 0,
            }));
            return reused.data;
          }
        }
        return await this.decidePreflight(parsed.data, started, ioDeadline);
      }
      const strippedGateArgs: GateArgs = parsed.data.pins
        ? { ...parsed.data, pins: parsed.data.pins.map(({ pinReason: _reason, ...pin }) => pin) }
        : parsed.data;
      const revision = context?.sessionKey === undefined ? 0 : this.sessionPhaseContext(context.sessionKey)?.revision ?? 0;
      const fingerprint = context?.sessionKey !== undefined && this.deps.reuse
        ? JSON.stringify(this.deps.config.getSelection()) : undefined;
      const savePreflight = context?.sessionKey !== undefined && fingerprint !== undefined
        ? this.deps.reuse?.captureMiss(context.sessionKey, fingerprint) : null;
      const gate = await this.computeGate(
        strippedGateArgs, source, started, deadline, ioDeadline, !!savePreflight, undefined,
        context?.validatedGatePins, revision,
      );
      const brief = gate.brief(parsed.data.detail ?? 'brief');
      if (
        savePreflight && gate.preflight &&
        gate.modelFingerprint === fingerprint &&
        JSON.stringify(this.deps.config.getSelection()) === fingerprint &&
        [gate.preflight.taskType, gate.preflight.depth].every(
          (answer) => answer.source === 'model' || answer.fallbackCause === 'low-confidence',
        )
      ) {
        savePreflight(gate.preflight);
      }
      gate.commit(context?.sessionKey, context?.sessionKey);
      return brief;
    } catch (error: unknown) {
      this.logSummary(() => ({
        stage, outcome: 'error', name: errorFacts(error).name,
        durationMs: this.nowMs - started,
      }));
      throw error;
    }
  }

  clearRouteRecords(sessionId?: string): void {
    if (sessionId === undefined) this.routeRecords.clearAll();
    else this.routeRecords.clearSession(sessionId);
  }

  clearRoute(routeId: string, options?: { readonly revoke?: boolean }): void {
    this.routeRecords.clearRoute(routeId, options);
  }

  async rankReminderRoster(input: RankReminderInput, source: RouteCandidateSource): Promise<RankedReminderRoster | null> {
    if (!input.phases.length) return null;
    const started = this.nowMs;
    const now = this.deps.seams?.monotonicNow ?? (() => performance.now());
    const end = Math.min(now() + ROUTE_DEADLINE_MS['gate-0.1'], input.deadlineAtMs ?? Infinity);
    const ioEnd = end - ROUTE_RETURN_RESERVE_MS;
    if (now() >= ioEnd) return null;
    const parsed = RouteDecideArgsSchema.safeParse({
      stage: 'gate-0.1', request: input.request.slice(0, 8000), taskType: input.taskType, depth: input.depth,
      phases: input.phases,
    });
    if (!parsed.success || parsed.data.stage !== 'gate-0.1') return null;
    try {
      const revision = input.revision ?? 0;
      const storedPins = this.routeRecords.reminderPins(input.sessionId, revision, parsed.data.phases);
      const args: GateArgs = {
        ...parsed.data,
        pins: Array.from(storedPins, ([phaseId, pin]) => ({
          phaseId, executor: pin.laneId, ...(pin.model === undefined ? {} : { model: pin.model }),
        })),
      };
      const { result, plans, gathered, routeId, routedEfforts, phaseContexts } = await this.runGate(
        args, source, started, createRouteDeadline(ioEnd, now), Promise.resolve({ kind: 'unset' }), true,
      );
      if (now() >= ioEnd || !Array.from(plans.values()).some((plan) => plan.inventory?.length)) return null;
      const lanes = new Set<string>();
      const phases = parsed.data.phases.map(({ id: phaseId, kind }) => {
        const plan = plans.get(phaseId);
        for (const { candidate } of plan?.ranked ?? []) {
          if (candidate.kind === 'lane' && candidate.limitState !== 'at-limit') lanes.add(candidate.id);
        }
        const row = result.roster.find((entry) => entry.phaseId === phaseId);
        return { phaseId, kind, laneLabel: row?.status === 'chosen' ? row.executor.id : null };
      });
      const validatedGatePins = new Set<string>();
      for (const row of result.roster) {
        const pin = storedPins.get(row.phaseId);
        const rankedPin = storedLanePinOf(row, pin?.model);
        if (pin?.selector && rankedPin?.selector && rankedPin.laneId === pin.laneId &&
          JSON.stringify(rankedPin.selector) === JSON.stringify(pin.selector)) {
          validatedGatePins.add(gatePinAttestationKey(row.phaseId, pin.laneId));
        }
      }
      return {
        routeId, phases, lanes: [...lanes],
        publish: () => this.routeRecords.store(routeId, result.roster, null, {
          plans, gathered,
          sessionId: input.sessionId,
          calibration: input.calibration,
          routedEfforts,
          phaseContexts,
          validatedGatePins,
          sessionPhaseContext: buildSessionPhaseContext(
            args, result.roster, phaseContexts, input.calibration, revision, validatedGatePins,
          ),
        }),
      };
    } catch (error: unknown) {
      // degradation-audit: reported - a failed roster ranking is logged; the reminder then states that no roster is available.
      this.logSummary(() => ({ stage: 'gate-0.1', outcome: 'error', name: errorFacts(error).name }));
      return null;
    }
  }

  async rankForSpawn(input: RankForSpawnInput, source: RouteCandidateSource): Promise<RankForSpawnResult> {
    const started = this.nowMs;
    const now = this.deps.seams?.monotonicNow ?? (() => performance.now());
    const deadline = Math.min(now() + ROUTE_DEADLINE_MS['gate-0.1'], input.deadlineAtMs ?? Infinity);
    const ioDeadline = createRouteDeadline(deadline - ROUTE_RETURN_RESERVE_MS, now);
    const earlierAuthors = EarlierAuthorsSchema.safeParse(input.earlierAuthors);
    if (!earlierAuthors.success) throw schemaError('invalid earlier authors for spawn ranking', earlierAuthors.error);
    const requestModel = RequestModelSchema.safeParse(input.requestModel);
    if (!requestModel.success) throw schemaError('invalid request model for spawn ranking', requestModel.error);
    const routingHints = OptionalPhaseHintsSchema.safeParse(input.routingContext);
    if (!routingHints.success) throw schemaError('invalid routingContext for spawn ranking', routingHints.error);
    const hostPhaseParsed = OptionalHostPhaseSchema.safeParse(input.hostPhase);
    if (!hostPhaseParsed.success) throw schemaError('invalid hostPhase for spawn ranking', hostPhaseParsed.error);
    const hints = routingHints.data;
    const sessionCtx = input.callerSessionId !== undefined
      ? this.routeRecords.sessionPhaseContext(input.callerSessionId)
      : null;
    const preflight = input.calibration === undefined && input.callerSessionId !== undefined
      ? this.deps.reuse?.get(input.callerSessionId, JSON.stringify(this.deps.config.getSelection()))
      : undefined;
    const requestedPhaseId = input.phaseId ?? hints?.phaseId;
    let matchedSessionPhase: StoredSessionPhase | undefined;
    if (hostPhaseParsed.data === undefined && sessionCtx !== null) {
      if (requestedPhaseId !== undefined) {
        const byId = sessionCtx.phases.find((entry) => entry.phase.id === requestedPhaseId);
        if (byId && (input.phaseKind === undefined || byId.phase.kind === input.phaseKind)) {
          matchedSessionPhase = byId;
        }
      } else if (input.phaseKind !== undefined) {
        const byKind = sessionCtx.phases.filter((entry) => entry.phase.kind === input.phaseKind);
        if (byKind.length === 1) {
          matchedSessionPhase = byKind[0];
        }
      }
    }
    const resolvedHostPhase = hostPhaseParsed.data ?? matchedSessionPhase?.phase;
    const phaseId = resolvedHostPhase?.id ?? requestedPhaseId ?? 'spawn';
    const resolvedPhaseKind = resolvedHostPhase?.kind ?? input.phaseKind ?? 'implement';
    // Research needs a read-only scope and implementation needs an explicit mechanical shape.
    const defaultShape = resolvedPhaseKind === 'docs' ? 'docs' : resolvedPhaseKind === 'tests' ? 'test' : undefined;
    const resolvedShape = resolvedHostPhase?.shape ?? input.shape ?? hints?.shape ?? defaultShape;
    const resolvedTaskType =
      (hostPhaseParsed.data === undefined ? sessionCtx?.taskType : undefined) ??
      input.calibration?.taskType ??
      preflight?.taskType.value ??
      hints?.taskType ??
      'FEATURE';
    const resolvedDepth =
      (hostPhaseParsed.data === undefined ? sessionCtx?.depth : undefined) ??
      input.calibration?.depth ??
      preflight?.depth.value ??
      hints?.depth ??
      'Partial';
    const hasExplicitContext =
      resolvedHostPhase !== undefined ||
      sessionCtx !== null ||
      input.calibration?.taskType != null ||
      input.calibration?.depth != null ||
      preflight != null ||
      hints?.taskType !== undefined ||
      hints?.depth !== undefined ||
      hints?.phaseId !== undefined ||
      hints?.shape !== undefined ||
      input.phaseId !== undefined ||
      input.phaseKind !== undefined ||
      input.shape !== undefined;
    const disableExploration = !hasExplicitContext;
    const resolvedEarlierAuthors =
      earlierAuthors.data ?? matchedSessionPhase?.earlierAuthors ?? [];
    const { reviews: _reviews, ...hostPhaseConstraints } = resolvedHostPhase ?? {};
    const parsed = RouteDecideArgsSchema.safeParse({
      stage: 'gate-0.1',
      request: input.task.slice(0, 8000),
      taskType: resolvedTaskType,
      depth: resolvedDepth,
      phases: [{
        ...hostPhaseConstraints,
        id: phaseId,
        kind: resolvedPhaseKind,
        ...(resolvedShape !== undefined ? { shape: resolvedShape } : {}),
      }],
    });
    if (!parsed.success) throw schemaError('invalid route decide args', parsed.error);
    const args = parsed.data;
    if (args.stage !== 'gate-0.1') throw new Error('expected a gate for spawn ranking');

    // Rank independently of the pin so a held pin retains the best eligible alternative.
    const automatic = input.pin === undefined && input.sourceOverride !== 'pin';
    const { result, plans, gathered, routeId, routedEfforts, phaseContexts, prepareClock } = await this.runGate(
      args, source, started, ioDeadline, Promise.resolve({ kind: 'unset' }), true,
      resolvedEarlierAuthors, undefined, false, disableExploration, automatic,
    );
    const saveClock = prepareClock();
    const row = result.roster[0];
    const chosen = row?.status === 'chosen' ? row : undefined;
    const target = input.pin ?? chosen?.executor.id;
    const plan = plans.get(phaseId);
    // Gather marks both failed and timed-out row reads as missing agent-list.
    if (gathered.missing.includes('agent-list')) {
      return { kind: 'unavailable', cause: 'no-ranking', reason: row?.reason ?? 'lane discovery unavailable' };
    }
    if (!row || plan?.inventory === undefined) {
      return { kind: 'unavailable', cause: 'no-ranking', reason: row?.reason ?? 'phase inventory unavailable' };
    }
    if (input.pin !== undefined && !gathered.lanes.some((lane) => lane.id === input.pin)) {
      return { kind: 'unavailable', cause: 'unknown-lane', reason: `unknown lane ${input.pin}` };
    }
    const lane = plan.inventory.find((candidate) => candidate.id === target);
    if (lane?.kind !== 'lane') {
      return { kind: 'unavailable', cause: 'no-ranking', reason: row.reason };
    }

    const ranked = plan.ranked.find((entry) => entry.candidate.id === lane.id)?.scored;
    const pinnedModel = input.pin === undefined ? undefined : requestModel.data;
    const pinnedLane = pinnedModel === undefined ? lane : laneForModel(lane, pinnedModel);
    // Only the pinned lane gets gate pin semantics. Alternatives keep the original choice.
    let scored = ranked;
    if (input.pin !== undefined && ranked !== undefined) {
      const fixedChoice = {
        evidence: plan.choice?.evidence,
        policyEffort: plan.policy.effort,
        effortFixed: true,
        exploreTurn: false,
      };
      const pinned = scoreModelPool(lane, plan.policy.tier, plan.taskKind, pinnedModel, gathered, fixedChoice);
      scored = pinnedModel === undefined || pinned.scored?.model === pinnedModel ? pinned.scored : undefined;
    }
    const sibling = pinnedModel === undefined || ranked === undefined ? undefined
      : scoreSiblingPool(lane, pinnedModel, plan.taskKind, gathered, plan.choice);
    const sameLaneAlternative = sibling !== undefined && (pinnedLane.limitState === 'at-limit' ||
      (scored !== undefined && sibling.total > effectiveTotal(scored))) ? sibling : undefined;
    const held = chosen?.executor.id !== lane.id || sameLaneAlternative !== undefined ||
      (pinnedModel !== undefined && pinnedLane.limitState === 'at-limit');
    const useChosenRecord = input.pin === undefined && chosen !== undefined;
    const executor = lane.ptahCliId === undefined ? { cli: lane.cli } : { ptahCliId: lane.ptahCliId };
    const sourceOfPick = input.sourceOverride ?? (input.pin === undefined ? 'ranking' : 'pin');
    const record = useChosenRecord ? { ...chosen, source: sourceOfPick } : {
      decisionSnapshot: null,
      phaseId, status: 'chosen' as const, source: sourceOfPick, modelProposal: null,
      executor: { ...executor, id: lane.id, kind: lane.kind, family: lane.family },
      model: pinnedModel ?? scored?.model ?? gathered.models.get(lane.id)?.configuredModel?.id ?? LANE_DEFAULT_MODEL,
      effort: scored?.effort ?? plan.policy.effort,
    };
    const calibration = input.calibration === undefined ? {
      taskType: args.taskType, depth: args.depth,
      proposalTaskType: preflight?.taskType.modelProposal?.option ?? null,
      proposalDepth: preflight?.depth.modelProposal?.option ?? null,
      proposalConfidence: proposalConfidence(preflight),
    } : input.calibration;
    const heldEffort = scored?.routedEffort;
    this.routeRecords.store(routeId, [record], null, {
      plans, gathered,
      sessionId: input.callerSessionId,
      calibration,
      phaseContexts,
      ...(sourceOfPick === 'pin' && input.callerSessionId !== undefined ? {
        publishSessionPhaseContext: false,
        sessionPhaseContext: {
          revision: sessionCtx?.revision ?? 0,
          taskType: resolvedTaskType,
          depth: resolvedDepth,
          calibration,
          phases: [{
            phase: resolvedHostPhase ?? args.phases[0],
            earlierAuthors: resolvedEarlierAuthors,
            executorKind: 'lane',
            requiresAuthorContext: matchedSessionPhase?.requiresAuthorContext || !!resolvedHostPhase?.reviews?.length,
            pin: storedLanePinOf(record, pinnedModel),
          }],
        },
      } : {}),
      routedEfforts: useChosenRecord
        ? routedEfforts
        : new Map(heldEffort === undefined ? [] : [[phaseId, heldEffort]]),
    });
    const facts = this.routeRecords.spawnFacts(routeId, phaseId, input.callerSessionId);
    if (facts === null) throw new Error('missing stored spawn route');

    const best = sameLaneAlternative !== undefined ? { candidate: lane, scored: sameLaneAlternative }
      : input.pin !== undefined && !held ? undefined : (plan.rankedByTotal ?? plan.ranked).find(
        ({ candidate }) => candidate.kind === 'lane' && candidate.id !== lane.id && candidate.limitState !== 'at-limit',
      );
    const alternative = best ? {
      laneId: best.candidate.id,
      total: effectiveTotal(best.scored),
      model: best.scored.model,
      effort: best.scored.routedEffort ?? best.scored.effort ?? LANE_DEFAULT_MODEL,
    } : null;
    if (held) {
      if (pinnedLane.limitState === 'at-limit') {
        const eligibility = constrainPhase({
          phase: args.phases[0],
          candidates: [{ ...pinnedLane, limitState: 'confirmed-room' }],
          knownExecutors: resolvedEarlierAuthors,
          toolNames: gathered.toolNamesByPhase?.get(phaseId),
        });
        return {
          kind: 'pin-held', reason: 'at-limit', facts, executor, alternative,
          eligibleIgnoringQuota: eligibility.status === 'eligible',
        };
      }
      const reason = ranked ? 'ranked-lower' : 'ineligible';
      return { kind: 'pin-held', reason, facts, executor, alternative };
    }
    if (useChosenRecord && automatic) saveClock();
    return { kind: 'chosen', facts, executor, alternative };
  }

  private async decidePreflight(
    args: PreflightArgs,
    started: number,
    deadline: RouteDeadline,
  ): Promise<PreflightResult> {
    const caller = await this.openCaller(deadline);
    const outcome = await this.requestPreflight(args.request, caller, deadline);
    const result = this.preflightResult(caller, outcome);
    this.logSummary(() => preflightSummary(result, this.summaryFacts(caller, started, 0)));
    return result;
  }

  private requestPreflight(request: string, caller: OpenedCaller, deadline: RouteDeadline) {
    if (caller.kind !== 'system-one' && caller.kind !== 'structured') return null;
    return this.requestWithinDeadline(caller, deadline, (dispatch) => runFixedRequest({
      request, questions: preflightQuestions(), maxRequestBytes: this.maxBytes,
      dispatch, logger: this.deps.logger,
    }));
  }

  private preflightResult(
    caller: OpenedCaller,
    outcome: ModelRequestOutcome | null,
    accountedByGate = false,
  ): PreflightResult {
    const tally = emptyTally();
    if (!accountedByGate) noteUsage(tally, outcome);
    const read = readPreflight(caller, outcome);
    const reasons = compilePreflightReasons({
      answers: [read.taskType.facts, read.depth.facts],
      missingInputs: [],
    });
    const result: PreflightResult = {
      stage: 'pre-flight',
      taskType: read.taskType.answer,
      depth: read.depth.answer,
      overallConfidence: overallConfidence([
        {
          source: read.taskType.answer.source,
          reportedConfidence: read.taskType.answer.confidence,
        },
        {
          source: read.depth.answer.source,
          reportedConfidence: read.depth.answer.confidence,
        },
      ]),
      reasons: outcome?.requestReason === undefined ? [...reasons] : [...reasons, outcome.requestReason],
      usage: usageOf(tally),
    };
    const validated = PreflightResultSchema.safeParse(result);
    if (!validated.success) {
      throw schemaError('route decide result failed schema', validated.error);
    }
    return validated.data;
  }

  async decideHostGate(
    args: unknown,
    source: RouteCandidateSource,
    { modelBudget, revision = 0 }: { readonly modelBudget: 0 | 1; readonly revision?: number },
  ): Promise<{
    result: GateResult;
    preflight?: PreflightResult | null;
    routeId: string;
    publish(sessionKey: string, publishedRevision?: number): void;
  }> {
    const parsed = RouteDecideArgsSchema.safeParse(args);
    if (!parsed.success) throw schemaError('invalid route decide args', parsed.error);
    if (parsed.data.stage !== 'gate-0.1') throw new Error('Expected Gate 0.1 arguments');
    const now = this.deps.seams?.monotonicNow ?? (() => performance.now());
    const deadline = createRouteDeadline(now() + ROUTE_DEADLINE_MS['gate-0.1'], now);
    const ioDeadline = createRouteDeadline(deadline.deadlineAtMs - ROUTE_RETURN_RESERVE_MS, now);
    const { result, routeId, preflight, commit } = await this.computeGate(
      parsed.data, source, this.nowMs, deadline, ioDeadline, modelBudget === 1, { remaining: modelBudget },
      undefined, revision,
    );
    return {
      result, routeId, preflight,
      publish: (sessionKey, publishedRevision = revision) => commit(sessionKey, sessionKey, publishedRevision),
    };
  }

  private async computeGate(
    args: GateArgs,
    source: RouteCandidateSource,
    started: number,
    deadline: RouteDeadline,
    ioDeadline: RouteDeadline,
    needPreflight: boolean,
    budget?: { remaining: number },
    validatedGatePins?: ReadonlySet<string>,
    revision = 0,
  ): Promise<{
    result: GateResult;
    routeId: string;
    preflight: PreflightResult | null;
    modelFingerprint: string;
    commit(sessionKey?: string, sessionId?: string, publishRevision?: number): void;
    brief(detail: GateFacts['detail']): DecisionBrief;
  }> {
    const opened: Promise<OpenedCaller> = budget?.remaining === 0
      ? Promise.resolve({ kind: 'unset' })
      : this.openCaller(ioDeadline);
    const {
      result, routeId, caller, gathered, optionPicks, routedEfforts, phaseContexts,
      plans, resolutions, coverage, passes, usageUnreported, batchedPreflight, prepareClock,
    } = await this.runGate(args, source, started, ioDeadline, opened, false, [], budget, needPreflight, false, true);
    const nowMs = this.nowMs;
    // A throw is treated the same as "named": the card then omits `model`
    // rather than risk a guaranteed `model-catalog-unavailable` refusal. The
    // try/catch also covers a synchronous throw from `namedAccountParent()`
    // itself, which `.catch()` alone would miss.
    let namedAccountParent = false;
    try {
      namedAccountParent = (await source.namedAccountParent?.()) ?? false;
    } catch {
      namedAccountParent = true;
    }
    // The brief and commit run synchronously together. Host previews stay provisional until publish.
    let saveClock: (() => void) | undefined;
    const laneFallbacks = new Map<string, RouteLaneFallback[]>();
    let committed = false;
    const brief = (detail: GateFacts['detail']): DecisionBrief => {
      saveClock = prepareClock();
      const assembled = assembleDecisionBrief(briefInputOf({
        detail, result, routeId, nowMs, plans, resolutions, coverage, gathered, passes,
        decisionModel: decisionModelIdOf(caller), usageUnreported, namedAccountParent,
      }));
      const validated = DecisionBriefSchema.safeParse(assembled);
      if (!validated.success) throw schemaError('route decide brief failed schema', validated.error);
      for (const card of validated.data.phases) {
        if (card.do?.tool !== 'ptah_agent_spawn') continue;
        laneFallbacks.set(card.phase, card.fallbacks.flatMap(({ do: spawn }) => {
          if (spawn.tool !== 'ptah_agent_spawn') return [];
          const { cli, ptahCliId, model, effort } = spawn.args;
          return [{ cli, ptahCliId, model, effort }];
        }));
      }
      return validated.data;
    };
    const commit = (sessionKey?: string, sessionId?: string, publishRevision?: number): void => {
      if (committed) return;
      saveClock ??= prepareClock();
      const cached = sessionKey === undefined ? null
        : this.deps.reuse?.get(sessionKey, JSON.stringify(this.deps.config.getSelection()));
      const preflight = cached ?? batchedPreflight;
      const calibration = {
        taskType: args.taskType, depth: args.depth,
        proposalTaskType: preflight?.taskType.modelProposal?.option ?? null,
        proposalDepth: preflight?.depth.modelProposal?.option ?? null,
        proposalConfidence: proposalConfidence(preflight),
      };
      const attestedGatePins = (() => {
        if (!validatedGatePins || !args.pins || args.pins.length === 0) return undefined;
        const phaseCounts = new Map<string, number>();
        for (const pin of args.pins) {
          phaseCounts.set(pin.phaseId, (phaseCounts.get(pin.phaseId) ?? 0) + 1);
        }
        const attested = new Set<string>();
        for (const pin of args.pins) {
          // Fail safe: duplicate pins for one phase carry no attestation.
          if (phaseCounts.get(pin.phaseId) !== 1) continue;
          if (!validatedGatePins.has(gatePinAttestationKey(pin.phaseId, pin.executor))) continue;
          const row = result.roster.find(
            (entry) => entry.phaseId === pin.phaseId && entry.status === 'chosen' && entry.source === 'pin',
          );
          if (row?.status === 'chosen') attested.add(gatePinAttestationKey(row.phaseId, row.executor.id));
        }
        return attested.size > 0 ? attested : undefined;
      })();
      this.routeRecords.store(routeId, result.roster, decisionModelIdOf(caller), {
        plans, gathered,
        sessionId,
        laneFallbacks,
        routedEfforts,
        phaseContexts,
        calibration,
        ...(attestedGatePins ? { validatedGatePins: attestedGatePins } : {}),
        ...(sessionId !== undefined
          ? {
              sessionPhaseContext: buildSessionPhaseContext(
                 args, result.roster, phaseContexts, calibration, publishRevision ?? revision, attestedGatePins,
              ),
               publishSessionPhaseContext: publishRevision !== undefined,
            }
          : {}),
      });
      committed = true;
      saveClock();
      if (!gathered.rotationUnavailable) {
        let picks = optionPicks;
        for (const row of result.roster) {
          if (row.status === 'chosen') {
            picks = withPick(picks, rotationKey(row.phaseId, row.taskKind), row.executor.id);
          }
        }
        if (picks.entries.length > 0) this.queueRotationWrite(picks, deadline);
      }
    };
    const modelFingerprint = JSON.stringify(caller.kind === 'system-one' ? caller.selection : caller);
    return { result, routeId, preflight: batchedPreflight, modelFingerprint, commit, brief };
  }

  private readClock(): ChallengeClock | undefined {
    const { rotation, logger } = this.deps;
    if (!rotation.loadChallengeClock || !rotation.saveChallengeClock) {
      logger.warn('[lane-routing] challenge clock port unavailable');
      return undefined;
    }
    try {
      return rotation.loadChallengeClock();
    } catch (error) {
      // degradation-audit: reported - a failed clock read is logged; forced challenger picks stay off for this decision.
      logger.warn('[lane-routing] challenge clock read failed', errorFacts(error));
      return undefined;
    }
  }

  private async saveClock(clock: ChallengeClock): Promise<void> {
    try {
      const saved = await this.deps.rotation.saveChallengeClock?.(clock);
      if (!saved?.persisted) this.deps.logger.warn('[lane-routing] challenge clock unavailable');
    } catch (error) {
      this.deps.logger.warn('[lane-routing] challenge clock save failed', errorFacts(error));
    }
  }

  private async runGate(
    args: GateArgs,
    source: RouteCandidateSource,
    started: number,
    ioDeadline: RouteDeadline,
    opened: Promise<OpenedCaller>,
    laneOnly: boolean,
    verifiedEarlierAuthors: readonly KnownPhaseExecutor[] = [],
    budget?: { remaining: number },
    needPreflight = false,
    disableExploration = false,
    countDecisions = false,
  ): Promise<{
    prepareClock(): () => void;
    result: GateResult;
    batchedPreflight: PreflightResult | null;
    routeId: string;
    caller: OpenedCaller;
    plans: ReadonlyMap<string, PhasePlan>;
    gathered: GatheredCall & { readonly providersByLane: ReadonlyMap<string, string> };
    optionPicks: RotationState;
    routedEfforts: ReadonlyMap<string, string>;
    phaseContexts: ReadonlyMap<string, GatePhaseContext>;
    resolutions: ReadonlyMap<string, PhaseResolution>;
    coverage: ReadonlyMap<string, ReviewCoverage>;
    passes: PassFacts;
    usageUnreported: boolean;
  }> {
    const choice = this.deps.performanceRouting?.isEnabled() ?? false;
    const routeId = (this.deps.newRouteId ?? randomUUID)();
    const rotate = this.deps.rotationSetting?.isEnabled() ?? true;
    const routingRules = await this.deps.routingRulesSetting?.read();
    const guidance = (await this.deps.routingGuidanceSetting?.read()) ?? '';
    const burnRatePenalty = (await this.deps.burnRatePenaltySetting?.isEnabled()) ?? true;
    // Capture provider identity from the same inventory read as ranking. A lane
    // id or family alone cannot identify the provider's model catalog.
    const providersByLane = new Map<string, string>();
    const [caller, gathered] = await Promise.all([
      opened,
      gatherRouteCall({
        source: {
          async rows() {
            const rows = await source.rows();
            for (const row of rows) {
              const provider = row.nativeConnectionId ?? row.providerId;
              if (provider) providersByLane.set(laneCandidateId(row), provider);
            }
            return rows;
          },
          roles: source.roles.bind(source),
          limits: source.limits.bind(source),
          tools: source.tools?.bind(source),
          limitEvidence: source.limitEvidence?.bind(source),
          recentLimitInputs: source.recentLimitInputs?.bind(source),
          childSessionEligible: source.childSessionEligible?.bind(source),
          namedAccountParent: source.namedAccountParent?.bind(source),
        },
        listing: this.deps.listing,
        choice,
        burnRatePenalty,
        laneHealthBreaker: this.deps.laneHealthBreakerSetting?.isEnabled() ?? true,
        catalog: this.deps.catalog,
        matrix: this.deps.matrix,
        rotation: this.deps.rotation,
        logger: this.deps.logger,
        nowMs: this.nowMs,
        listingBudgetMs: this.listingBudget,
        deadline: ioDeadline,
        phases: args.phases,
        phaseDefinitionReader: this.deps.phaseDefinitionReader,
      }),
    ]);
    const mode = dispatchMode(caller);
    const phases = gathered.resolvedPhases ?? args.phases;
    const effectiveArgs: GateArgs = { ...args, phases };
    const toolNamesByPhase = gathered.toolNamesByPhase;
    const inputRowIds: string[] = [];
    const remember = (candidates: readonly RoutingCandidate[]): void => {
      for (const candidate of candidates) {
        if (!inputRowIds.includes(candidate.id)) inputRowIds.push(candidate.id);
      }
    };

    const effectiveRotate = disableExploration ? false : rotate;
    const effectiveGathered: GatheredCall =
      disableExploration && gathered.matrix.evidence !== undefined
        ? {
            ...gathered,
            matrix: {
              ...gathered.matrix,
              evidence: {
                ...gathered.matrix.evidence,
                routedRuns: () => 0,
              },
            },
          }
        : gathered;
    const nonReview = phases.filter((phase) => !isReviewPhase(phase.kind));
    const clock = countDecisions && choice && effectiveRotate && !gathered.rotationUnavailable
      ? this.readClock() : undefined;
    const revision = this.deps.rotation.challengeRevision;
    const pass1 = planRoutePhases(
      nonReview,
      effectiveArgs,
      effectiveGathered,
      effectiveGathered.rotation,
      true,
      [],
      remember,
      effectiveRotate,
      toolNamesByPhase,
      routingRules,
      laneOnly,
      clock,
    );
    const planOrder = phases.map((phase) => phase.id);
    const pass1Stakes = new Map(nonReview.map((phase) => [phase.id, stakesOf(phase)]));
    const pass1Run = await this.runPass(
      pass1.plans, args, caller, mode, gathered.matrix.outcomeFigures, ioDeadline,
      byStakes(pass1Stakes, planOrder), budget, guidance, needPreflight,
    );
    const resolutions = new Map<string, PhaseResolution>();
    const plans = new Map<string, PhasePlan>();
    storePass(pass1.plans, pass1Run.context, plans, resolutions);

    const reviews = phases.filter((phase) => isReviewPhase(phase.kind));
    const planReview = (phase: GateArgs['phases'][number], earlierAuthors: readonly KnownPhaseExecutor[]): PhasePlan => planRoutePhases(
      [phase],
      effectiveArgs,
      effectiveGathered,
      pass1.cursor,
      false,
      earlierAuthors,
      remember,
      effectiveRotate,
      toolNamesByPhase,
      routingRules,
      laneOnly,
    ).plans[0];
    // R7: a review forbids only the families of the phases it covers.
    const phaseById = new Map(phases.map((phase) => [phase.id, phase]));
    const coverageOf = (phase: GateArgs['phases'][number]): ReviewCoverage =>
      reviewCoverageOf(phase, phases, resolutions);
    const authorsFor = (covered: ReviewCoverage): KnownPhaseExecutor[] => [
      ...verifiedEarlierAuthors, ...covered.authors,
    ];
    const pass2Stakes = new Map<string, number>();
    const reviewQuestions = reviews.map((phase) => {
      // Stakes count earlier review targets that resolve later in this pass.
      pass2Stakes.set(phase.id, stakesOf(phase, reviewTargetsOf(phase, phases, resolutions)));
      return planReview(phase, authorsFor(coverageOf(phase)));
    });
    const pass2Run = await this.runPass(
      reviewQuestions, args, caller, mode, gathered.matrix.outcomeFigures, ioDeadline,
      byStakes(pass2Stakes, planOrder), budget, guidance,
      needPreflight && !pass1Run.outcome?.includedFixed && !pass1Run.outcome?.requestCause,
    );
    const phaseContexts = new Map<string, GatePhaseContext>();
    for (const phase of nonReview) {
      phaseContexts.set(phase.id, { phaseKind: phase.kind, earlierAuthors: [] });
    }
    const coverage = new Map<string, ReviewCoverage>();
    const resolveReviews = () => {
      for (const phase of reviews) {
        const covered = coverageOf(phase);
        const earlierAuthors = authorsFor(covered);
        coverage.set(phase.id, covered);
        phaseContexts.set(phase.id, { phaseKind: phase.kind, earlierAuthors });
        storePass([planReview(phase, earlierAuthors)], pass2Run.context, plans, resolutions);
      }
    };
    resolveReviews();
    const passes = passFactsOf(planOrder, [pass1Run, pass2Run]);

    let optionPicks = emptyRotationState();
    for (const [questions, outcome] of [
      [pass1.plans, pass1Run.outcome],
      [reviewQuestions, pass2Run.outcome],
    ] as const) {
      if (!outcome?.sent) continue;
      for (const plan of questions) {
        const offered = outcome.offered.get(plan.phaseId);
        if (offered === undefined) continue;
        const { firstBoundaryId } = cappedPrimaries(laneQuestion(plan), offered.length);
        if (firstBoundaryId !== undefined) {
          optionPicks = withPick(optionPicks, optionRotationKey(plan.phaseId, plan.taskKind), firstBoundaryId);
        }
      }
    }

    const tally = emptyTally();
    noteUsage(tally, pass1Run.outcome);
    noteUsage(tally, pass2Run.outcome);
    // Caller-supplied task/depth remain authoritative for policy and pins.
    const combined = [pass1Run.outcome, pass2Run.outcome].find((run) => run?.includedFixed);
    let batchedPreflight: PreflightResult | null = null;
    if (needPreflight) {
      let classification = combined ?? null;
      // A key collision or oversized batch can leave the fixed questions
      // unasked. Never retry a failed submission or exceed the host budget.
      const spare = budget?.remaining ?? (MAX_DECISION_REQUESTS - tally.requests);
      const failure = pass1Run.outcome?.requestCause ?? pass2Run.outcome?.requestCause;
      if (!classification && failure) {
        classification = emptyOutcome(failure);
      } else if (!classification && spare > 0) {
        if (budget) budget.remaining--;
        classification = await this.requestPreflight(args.request, caller, ioDeadline);
        noteUsage(tally, classification);
      }
      batchedPreflight = this.preflightResult(caller, classification, true);
    }
    const assemble = () => {
      const result = assembleGateResult(
        args,
        gathered,
        plans,
        resolutions,
        inputRowIds,
        tally,
        [pass1Run.outcome, pass2Run.outcome],
        routeId,
      );
      const costReasons = new Map<string, string>();
      for (const [pass, run] of [[pass1.plans, pass1Run], [reviewQuestions, pass2Run]] as const) {
        const reason = run.outcome?.requestReason;
        if (reason === undefined) continue;
        for (const plan of pass) costReasons.set(plan.phaseId, reason);
      }
      const deadlineReads = gathered.deadlineReads;
      const pinById = new Map(args.pins?.map((pin) => [pin.phaseId, pin.executor]));
      const validated = GateResultSchema.safeParse(costReasons.size > 0 || deadlineReads !== undefined ? {
        ...result,
        roster: result.roster.map((row) => {
          const costReason = costReasons.get(row.phaseId);
          if (row.fallbackCause === 'deadline' && costReason !== undefined) {
            return { ...row, reason: `${row.reason}; ${costReason}` };
          }
          if (row.status === 'unavailable' && deadlineReads !== undefined && unavailableReadTimedOut(
            row,
            phaseById.get(row.phaseId)?.role,
            pinById.get(row.phaseId),
            plans.get(row.phaseId)?.inventory ?? [],
            deadlineReads,
          )) {
            return {
              ...row,
              reason: `${row.reason}; route deadline reached`,
              ...(row.explanation === undefined ? {} : {
                explanation: `${row.explanation}; route deadline reached`,
              }),
            };
          }
          return row;
        }),
      } : result);
      if (!validated.success) {
        throw schemaError('route decide result failed schema', validated.error);
      }
      return validated.data;
    };
    const result = assemble();
    this.logSummary(() => gateSummary(result, this.summaryFacts(
      caller, started,
      (pass1Run.outcome?.outcomeFigures ?? 0) + (pass2Run.outcome?.outcomeFigures ?? 0),
    )));
    const routedEfforts = new Map<string, string>();
    const collectEfforts = () => {
      routedEfforts.clear();
      for (const [phaseId, resolution] of resolutions) {
        if (resolution.kind !== 'chosen') continue;
        const selected = resolution.selectedScore ?? plans.get(phaseId)?.ranked
          .find(({ candidate }) => candidate.id === resolution.candidate.id)?.scored;
        if (selected?.routedEffort !== undefined) routedEfforts.set(phaseId, selected.routedEffort);
      }
    };
    collectEfforts();

    // Publication can follow an asynchronous preview. Replay only the final roster
    // against the latest committed counters, including queued host writes.
    const prepareClock = () => {
      const unchanged = revision !== undefined && revision === this.deps.rotation.challengeRevision;
      const current = unchanged ? clock : clock && this.readClock();
      let next = current;
      for (const phase of phases) {
        const plan = plans.get(phase.id);
        if (!plan?.countsForChallenge) continue;
        const kind = plan.taskKind;
        if (plan.challenge && plan.ordinary && (next?.sinceLastChallenge[kind] !== CHALLENGE_DUE ||
            next.lastChallenger?.[kind] !== clock?.lastChallenger?.[kind])) {
          storePass([plan.ordinary], pass1Run.context, plans, resolutions);
          resolveReviews();
          collectEfforts();
          Object.assign(result, assemble());
        }
        const final = resolutions.get(phase.id);
        if (next && final?.kind === 'chosen' && final.source !== 'pin' && final.candidate.kind === 'lane') {
          const selected = plans.get(phase.id)?.challenge?.laneId;
          next = advanceClock(next, kind, selected === final.candidate.id ? selected : undefined);
        }
      }
      return () => {
        if (next && next !== current) void this.saveClock(next);
      };
    };
    return {
      result, prepareClock, routeId, caller, batchedPreflight, plans,
      gathered: { ...gathered, providersByLane }, optionPicks, routedEfforts,
      phaseContexts,
      resolutions, coverage, passes, usageUnreported: tally.requests > 0 && tally.unreported === true,
    };
  }

  private async openCaller(deadline: RouteDeadline): Promise<OpenedCaller> {
    const opened = await withinBudget(deadline, () => this.decisionCaller.openCaller());
    if (opened.kind === 'ok') return opened.value;
    if (opened.kind === 'error') throw opened.error;
    return { kind: 'blocked', cause: 'deadline' };
  }

  private async requestWithinDeadline(
    caller: Extract<OpenedCaller, { kind: 'system-one' | 'structured' }>,
    deadline: RouteDeadline,
    run: (dispatch: ModelDispatch) => Promise<ModelRequestOutcome>,
  ): Promise<ModelRequestOutcome> {
    if (!(deadline.remainingMs() >= DECISION_MODEL_TIMEOUT_MIN_MS)) return emptyOutcome('deadline');

    let sent = false;
    const configuredTimeoutMs = caller.kind === 'system-one'
      ? caller.target.timeoutMs
      : DECISION_REQUEST_TIMEOUT_MS;
    let cappedByDeadline = false;
    let cappedStructuredSignal: AbortSignal | undefined;
    const result = await withinBudget(deadline, async (signal) => {
      // Arm the outer timer before synchronous payload fitting begins.
      await Promise.resolve();
      const timeoutCapMs = Math.floor(deadline.remainingMs());
      if (!(timeoutCapMs >= DECISION_MODEL_TIMEOUT_MIN_MS)) return emptyOutcome('deadline');
      const dispatch = this.decisionCaller.dispatchFor(caller, { signal, remainingMs: deadline.remainingMs });
      if (dispatch.kind === 'system-one') {
        return run({
          ...dispatch,
          caller: {
            decide: (payload, capMs) => {
              sent = true;
              cappedByDeadline = (capMs ?? timeoutCapMs) <= configuredTimeoutMs;
              return dispatch.caller.decide(payload, capMs);
            },
          },
        });
      }
      if (timeoutCapMs <= configuredTimeoutMs) cappedStructuredSignal = dispatch.signal;
      return run({
        ...dispatch,
        completer: {
          isReady: (id) => dispatch.completer.isReady(id),
          complete: async (input) => {
            sent = true;
            try {
              return await dispatch.completer.complete(input);
            } catch (error: unknown) {
              if (signal.aborted || cappedStructuredSignal?.aborted) {
                throw dispatch.signal.reason;
              }
              throw error;
            }
          },
        },
      });
    });
    if (result.kind === 'error') throw result.error;
    if (result.kind === 'deadline') return { ...emptyOutcome('deadline'), sent };
    void this.decisionCaller.noteLive(caller, result.value).catch(
      (error: unknown) => this.logBackgroundFailure('decision model live recheck failed', error),
    );
    return (cappedByDeadline && result.value.requestCause === 'timeout') ||
      (result.value.requestCause !== null && cappedStructuredSignal?.aborted === true)
      ? { ...result.value, requestCause: 'deadline' }
      : result.value;
  }

  private logBackgroundFailure(message: string, error: unknown): void {
    try {
      this.deps.logger.warn(`[lane-routing] ${message}`, errorFacts(error));
    } catch {
      // degradation-audit: optional-capability - a broken logger cannot reject background work.
    }
  }

  private summaryFacts(caller: OpenedCaller, started: number, outcomeFigures: number): DecisionSummaryFacts {
    return {
      durationMs: this.nowMs - started,
      caller: caller.kind,
      model: caller.kind === 'system-one' ? caller.target.model : caller.kind === 'structured' ? caller.model : null,
      timeoutMs: caller.kind === 'system-one' ? caller.target.timeoutMs : null,
      reused: false,
      outcomeFigures,
    };
  }

  private logSummary(build: () => Record<string, unknown>): void {
    try {
      this.deps.logger.info('[lane-routing] route decided', build());
    } catch (error: unknown) {
      // degradation-audit: reported - summary logging must not interrupt a completed route
      try {
        this.deps.logger.warn('[lane-routing] route summary failed', errorFacts(error));
      } catch {
        // degradation-audit: optional-capability - a broken host logger cannot interrupt routing
      }
    }
  }

  private async runPass(
    plans: readonly PhasePlan[],
    args: GateArgs,
    caller: OpenedCaller,
    callerMode: DispatchMode,
    outcomes: OutcomeFigureLookup,
    deadline: RouteDeadline,
    order: (a: PhasePlan, b: PhasePlan) => number,
    budget?: { remaining: number },
    guidance = '',
    needPreflight = false,
  ): Promise<{
    readonly outcome: ModelRequestOutcome | null;
    readonly context: PassContext;
  }> {
    const mode = callerMode === 'model' && budget?.remaining === 0 ? 'ranking' : callerMode;
    const sendable = mode === 'ranking' ? [] : plans.filter(isSendable);
    // R13: stakes first, then the closest in-band call, then plan order.
    sendable.sort(order);
    const isSystemOne = caller.kind === 'system-one';
    const cap = isSystemOne ? DECISION_QUESTIONS_PER_CALL : QUESTIONS_PER_REQUEST;
    const send = sendable.slice(0, cap);
    const capped = new Set(sendable.slice(cap).map((plan) => plan.phaseId));
    // A spent request budget is a limit. It does not mean that no model is in use.
    const unfunded = mode === 'ranking' && callerMode === 'model';
    let outcome: ModelRequestOutcome | null = null;
    if (
      mode === 'model' &&
      send.length > 0 &&
      (caller.kind === 'system-one' || caller.kind === 'structured')
    ) {
      if (budget) budget.remaining--;
      outcome = await this.requestWithinDeadline(caller, deadline, (dispatch) => runLaneRequest({
        provider:
          caller.kind === 'structured' ? 'structuredOutput' : caller.provider,
        request: args.request,
        taskType: args.taskType,
        depth: args.depth,
        ...(needPreflight ? { fixed: preflightQuestions() } : {}),
        ...(guidance === '' ? {} : { guidance }),
        phases: send.map((plan) => laneQuestion(plan, this.nowMs)),
        outcomes,
        maxRequestBytes: this.maxBytes,
        dispatch,
        logger: this.deps.logger,
      }));
      if (isSystemOne && capped.size > 0) outcome = { ...outcome, questionCap: capped };
    }
    return {
      outcome,
      context: {
        mode,
        blockedCause: caller.kind === 'blocked' ? caller.cause : null,
        limited: unfunded
          ? new Set(plans.filter(isSendable).map((plan) => plan.phaseId))
          : isSystemOne ? new Set() : capped,
        budgetSpent: unfunded,
        requested: new Set(send.map((plan) => plan.phaseId)),
        outcome,
      },
    };
  }

  private queueRotationWrite(picks: RotationState, deadline: RouteDeadline): void {
    this.rotationWrites = this.rotationWrites.then(async () => {
      if (deadline.remainingMs() <= 0) return;
      const saved = await withinBudget(
        capRouteDeadline(deadline, ROTATION_SAVE_TIMEOUT_MS),
        () => this.deps.rotation.save(picks),
      );
      if (saved.kind === 'deadline') {
        this.logBackgroundFailure('rotation state save timed out', new Error());
      } else if (saved.kind === 'error') {
        this.logBackgroundFailure('rotation state could not be saved', saved.error);
      }
    }).catch((error: unknown) => this.logBackgroundFailure('rotation state could not be saved', error));
  }

  private get nowMs(): number {
    return this.deps.seams?.now?.() ?? Date.now();
  }

  private get maxBytes(): number {
    return this.deps.seams?.maxRequestBytes ?? REQUEST_SIZE_LIMIT_BYTES;
  }

  private get listingBudget(): number {
    return this.deps.seams?.listingBudgetMs ?? MODEL_LISTING_BUDGET_MS;
  }
}

function proposalConfidence(preflight: PreflightResult | null | undefined): number | null {
  const taskType = preflight?.taskType.modelProposal?.confidence;
  const depth = preflight?.depth.modelProposal?.confidence;
  if (taskType == null) return depth ?? null;
  return depth == null ? taskType : Math.min(taskType, depth);
}

function schemaError(
  prefix: string,
  error: {
    readonly issues: readonly {
      readonly path: readonly PropertyKey[];
      readonly message: string;
    }[];
  },
): Error {
  const first = error.issues[0];
  const path =
    first !== undefined && first.path.length > 0
      ? first.path.map((part) => String(part)).join('.')
      : 'stage';
  return new Error(`${prefix} at ${path}: ${first?.message ?? 'invalid'}`);
}

/**
 * Log facts of a rejection from the key store, the target resolver or the
 * rotation store. Its `name` and `code` are set by that dependency and can
 * carry a key (a key can even equal a real Node code), so only the fixed
 * `loggableErrorName` category is logged and the code is never read.
 */
function unavailableReadTimedOut(
  row: Extract<GateResult['roster'][number], { status: 'unavailable' }>,
  role: string | undefined,
  pin: string | undefined,
  inventory: readonly RoutingCandidate[],
  reads: NonNullable<GatheredCall['deadlineReads']>,
): boolean {
  if (reads.rows && (pin === undefined ||
    row.pinRule === 'not-listed' && pin !== 'child-session' && !pin.startsWith('subagent:'))) {
    return true;
  }
  if (reads.roles && role !== undefined && !isRetiredRole(role) &&
      (pin === undefined || row.pinRule === 'not-listed' && pin === `subagent:${role}`)) {
    return true;
  }
  const capabilityBlocked = row.exclusionReason === 'missing-capability' ||
    row.pinRule === 'missing-capability' || row.pinRule === 'capability-unknown';
  if (!capabilityBlocked) return false;
  if (reads.phaseDefinitions?.has(row.phaseId)) return true;

  const timedOut = reads.tools?.get(row.phaseId);
  if (timedOut === undefined) return false;
  if (pin === undefined) {
    return row.excludedBy.some((entry) => entry.rule === 'capability-unknown' && timedOut.has(entry.candidate));
  }
  if (row.pinRule !== 'capability-unknown') return false;
  const target = inventory.find((candidate) => candidate.id === pin) ??
    inventory.find((candidate) => candidate.kind === 'lane' && candidate.cli === pin);
  return target !== undefined && timedOut.has(target.id);
}

/** Phases the decision model was asked, and phases the question cap left out (R12.3, R13.4). */
export interface PassFacts {
  readonly asked: readonly string[];
  readonly notAsked: readonly string[];
}

function passFactsOf(
  planOrder: readonly string[],
  runs: readonly { readonly outcome: ModelRequestOutcome | null; readonly context: PassContext }[],
): PassFacts {
  const asked = new Set<string>();
  const notAsked = new Set<string>();
  for (const { outcome, context } of runs) {
    if (outcome?.sent) for (const id of outcome.offered.keys()) asked.add(id);
    for (const id of outcome?.questionCap ?? []) notAsked.add(id);
    for (const id of context.limited) notAsked.add(id);
  }
  return {
    asked: planOrder.filter((id) => asked.has(id)),
    notAsked: planOrder.filter((id) => notAsked.has(id) && !asked.has(id)),
  };
}

function decisionModelIdOf(caller: OpenedCaller): string | null {
  if (caller.kind === 'system-one') return `${caller.selection.kind}:${caller.target.model}`;
  if (caller.kind === 'structured') return `structured:${caller.providerId}/${caller.model}`;
  return null;
}

function errorFacts(error: unknown): { readonly name: LoggableErrorName } {
  return { name: loggableErrorName(error) };
}
