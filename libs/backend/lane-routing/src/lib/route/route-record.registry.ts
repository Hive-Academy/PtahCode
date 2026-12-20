import {
  SYSTEM_CLI_TYPES,
  type RouteCalibration,
  LANE_DEFAULT_MODEL,
  MACHINE_CAPABILITIES,
  getDiscoveredContextWindow,
  type OutcomeDecisionSnapshot,
  type SystemCliType,
  type TaskType,
} from '@ptah-extension/shared';
import type { HostPhase, PhaseHints } from '../contracts/route-decide-args.schema';
import type { ChosenEntry, GateResult } from '../contracts/route-decide-result.schema';
import type { KnownPhaseExecutor, PhaseKind } from '../ranking/hard-constraints';
import type { RouteSpawnFacts } from '../route-spawn.types';
import type { GatheredCall } from '../pipeline/gather';
import type { PhasePlan } from '../pipeline/phase-plan';
import { capabilitiesFromTools } from '../ranking/capability';
import { ROUTE_RECORD_CAP } from '../routing-constants';

const MAX_DECISION_MODEL_ID_LENGTH = 128;
const MAX_KNOWN_ROUTES_PER_SESSION = 64;

export type RouteOwnershipStatus =
  | 'active'
  | 'active-phase-missing'
  | 'expired-own'
  | 'foreign'
  | 'unknown';

export interface RouteRecordReader {
  spawnFacts(routeId: string, phaseId: string, callerSessionId?: string): RouteSpawnFacts | null;
  spawnContext?(routeId: string, phaseId: string, callerSessionId?: string): RoutePhaseContext | null;
  sessionPhaseContext?(sessionId: string, routeId?: string): SessionPhaseContext | null;
  markPrimaryDispatched?(routeId: string, phaseId: string, callerSessionId: string, executor: RouteLaneSelector): boolean;
  fallbackAllowed?(routeId: string, phaseId: string, callerSessionId: string, candidate: RouteLaneFallback): boolean;
  routeOwnership?(routeId: string, phaseId: string, callerSessionId?: string): RouteOwnershipStatus;
}

type RouteExecutor =
  | { readonly kind: 'lane'; readonly selector: { readonly cli: SystemCliType } | { readonly ptahCliId: string } }
  | { readonly kind: 'subagent'; readonly selector: { readonly role: string } | { readonly phaseKind: PhaseKind } }
  | { readonly kind: 'child-session'; readonly selector: null };

interface PhaseContext {
  readonly phaseKind: PhaseKind;
  readonly earlierAuthors: readonly KnownPhaseExecutor[];
}

export interface RoutePhaseContext extends PhaseContext {
  readonly executor: RouteExecutor;
  readonly calibration: RouteCalibration | null;
  /** True only when Dispatch M attested a validated gate pinReason for this phase/selector pair. */
  readonly gatePinValidated?: boolean;
}

export function gatePinAttestationKey(phaseId: string, executor: string): string {
  return `${phaseId}\0${executor}`;
}

export interface StoredSessionPhasePin {
  readonly laneId: string;
  readonly selector?: { readonly cli: SystemCliType } | { readonly ptahCliId: string };
  readonly model?: string;
  readonly gatePinValidated?: boolean;
}

export interface StoredSessionPhase {
  readonly phase: HostPhase;
  readonly earlierAuthors: readonly KnownPhaseExecutor[];
  readonly executorKind?: RouteExecutor['kind'];
  readonly requiresAuthorContext?: boolean;
  /** Present when this phase was deliberately pinned (never stores pinReason text). */
  readonly pin?: StoredSessionPhasePin;
}

/** Latest validated phase context for one caller session, kept separately from expiring route picks. */
export interface SessionPhaseContext {
  readonly sessionId: string;
  readonly routeId?: string;
  readonly revision: number;
  readonly taskType: TaskType;
  readonly depth: NonNullable<PhaseHints['depth']>;
  readonly calibration: RouteCalibration | null;
  readonly phases: readonly StoredSessionPhase[];
}

export type RouteLaneSelector = { readonly cli: string } | { readonly ptahCliId: string };

export interface RouteLaneFallback {
  readonly cli?: string;
  readonly ptahCliId?: string;
  readonly model?: string;
  readonly effort?: string;
}

interface RecordedPhase {
  readonly laneFallbacks: readonly RouteLaneFallback[];
  primaryDispatched: boolean;
  readonly facts: RouteSpawnFacts;
  readonly context: RoutePhaseContext | null;
}

function cloneHostPhase(phase: HostPhase): HostPhase {
  return {
    ...phase,
    ...(phase.requiredCapabilities !== undefined ? { requiredCapabilities: [...phase.requiredCapabilities] } : {}),
    ...(phase.toolProfile !== undefined ? { toolProfile: { disallowedTools: [...phase.toolProfile.disallowedTools] } } : {}),
    ...(phase.reviews !== undefined ? { reviews: [...phase.reviews] } : {}),
  };
}

function cloneSessionPhaseContext(context: SessionPhaseContext): SessionPhaseContext {
  return {
    sessionId: context.sessionId,
    ...(context.routeId !== undefined ? { routeId: context.routeId } : {}),
    revision: context.revision,
    taskType: context.taskType,
    depth: context.depth,
    calibration: context.calibration === null ? null : { ...context.calibration },
    phases: context.phases.map((entry) => ({
      phase: cloneHostPhase(entry.phase),
      earlierAuthors: entry.earlierAuthors.map((author) => ({ ...author })),
      ...(entry.executorKind !== undefined ? { executorKind: entry.executorKind } : {}),
      ...(entry.requiresAuthorContext !== undefined ? { requiresAuthorContext: entry.requiresAuthorContext } : {}),
      ...(entry.pin !== undefined
        ? {
            pin: {
              laneId: entry.pin.laneId,
              ...(entry.pin.selector !== undefined ? { selector: { ...entry.pin.selector } } : {}),
              ...(entry.pin.model !== undefined ? { model: entry.pin.model } : {}),
              ...(entry.pin.gatePinValidated !== undefined ? { gatePinValidated: entry.pin.gatePinValidated } : {}),
            },
          }
        : {}),
    })),
  };
}

function routeExecutor(executor: ChosenEntry['executor']): RouteExecutor | null {
  switch (executor.kind) {
    case 'lane': {
      if (executor.ptahCliId !== undefined) return { kind: 'lane', selector: { ptahCliId: executor.ptahCliId } };
      const cli = SYSTEM_CLI_TYPES.find((candidate) => candidate === executor.cli);
      return cli === undefined ? null : { kind: 'lane', selector: { cli } };
    }
    case 'subagent':
      if (executor.role !== undefined) return { kind: 'subagent', selector: { role: executor.role } };
      return executor.phaseKind === undefined ? null : { kind: 'subagent', selector: { phaseKind: executor.phaseKind } };
    case 'child-session':
      return { kind: 'child-session', selector: null };
  }
}

type DecisionInputs = GatheredCall & { readonly providersByLane?: ReadonlyMap<string, string> };

// The trace fixes membership and order. Only enrich those IDs from this phase.
function decisionSnapshot(
  entry: Pick<ChosenEntry, 'phaseId' | 'model' | 'effort' | 'candidates'>,
  plan?: PhasePlan,
  gathered?: DecisionInputs,
): OutcomeDecisionSnapshot | null {
  const trace = entry.candidates;
  if (!trace) return null;
  const chosenIndex = trace.findIndex(row => row.disposition === 'chosen');
  if (chosenIndex < 0) return null;
  const decidedAt = gathered?.nowMs ?? Date.now();
  const tools = gathered?.toolNamesByPhase?.get(entry.phaseId);
  const ranked = new Map((plan?.rankedByTotal ?? plan?.ranked ?? []).map(row => [row.candidate.id, row]));
  const inventory = new Map(plan?.inventory?.map(item => [item.id, item]));
  const candidates = trace.map(({ candidate: lane, total }, index) => {
    const rank = ranked.get(lane);
    const item = rank?.candidate ?? inventory.get(lane);
    const facts = item?.kind === 'lane' ? item.facts : undefined;
    const reset = facts?.window?.resetsAt;
    // A lane this phase never enumerated tools for has unknown capabilities,
    // not zero: `?? []` would turn "never looked" into "found none".
    const toolNames = tools?.get(lane);
    const capabilities = toolNames ? capabilitiesFromTools(toolNames) : null;
    const model = index === chosenIndex ? entry.model
      : rank?.scored.model ?? gathered?.models.get(lane)?.configuredModel?.id ?? LANE_DEFAULT_MODEL;
    const provider = gathered?.providersByLane?.get(lane);
    const capacity = provider && model !== LANE_DEFAULT_MODEL ? getDiscoveredContextWindow(model, provider) : 0;
    return {
      lane, model,
      effort: index === chosenIndex ? entry.effort : rank?.scored.effort ?? null,
      contextTokens: capacity || null,
      machineCapabilities: capabilities
        ? MACHINE_CAPABILITIES.filter(value => capabilities.has(value)).sort()
        : null,
      limitState: item?.kind === 'lane' ? item.limitState : null,
      usedPct: facts?.window?.usedPct ?? null,
      hoursToReset: reset == null ? null : Math.max(0, reset - decidedAt) / 3_600_000,
      billing: facts?.billing ?? null,
      ...(total === null ? {} : { score: total }),
    };
  });
  // Match the shared record's identifier contract before any facts leave
  // routing, including the `[1m]` suffix a supported model id can carry
  // (child-model-tier.ts): rejecting it here would lose the whole snapshot,
  // not just that one field.
  const identifier = /^[\w.:@+/~[\]-]{1,200}$/;
  if (candidates.some(row => !identifier.test(row.lane) || !identifier.test(row.model) ||
    (row.effort !== null && !identifier.test(row.effort)))) return null;
  return { decidedAt, chosenIndex, candidates };
}

export class RouteRecordRegistry implements RouteRecordReader {
  private readonly routes = new Map<string, ReadonlyMap<string, RecordedPhase>>();

  private readonly sessionRoutes = new Map<string, Map<string, ReadonlyMap<string, RecordedPhase>>>();

  private readonly sessionPhaseContexts = new Map<string, SessionPhaseContext>();

  private readonly sessionKnownRoutes = new Map<string, Map<string, SessionPhaseContext | undefined>>();

  // HTTP uses the tab ID, while the dispatcher uses its current SDK session.
  private readonly tabBySession = new Map<string, string>();

  setHostRouteSession(tabId: string, sessionId: string): void {
    for (const [alias, owner] of this.tabBySession) {
      if (owner === tabId) this.tabBySession.delete(alias);
    }
    if (sessionId !== tabId) this.tabBySession.set(sessionId, tabId);
  }

  private routeOwner(sessionId: string, routeId?: string): string {
    const tabId = this.tabBySession.get(sessionId);
    if (tabId === undefined) return sessionId;
    const live = this.sessionPhaseContexts.get(tabId);
    if (routeId === undefined) return live ? tabId : sessionId;
    return live?.routeId === routeId || this.sessionRoutes.get(tabId)?.has(routeId) ||
      this.sessionKnownRoutes.get(tabId)?.has(routeId) ? tabId : sessionId;
  }

  store(
    routeId: string,
    roster: readonly (GateResult['roster'][number] | (Pick<ChosenEntry,
      'status' | 'phaseId' | 'executor' | 'model' | 'belowFloorModel' | 'effort' | 'source' | 'modelProposal' | 'candidates'> & { decisionSnapshot?: null }))[],
    decisionModel: string | null,
    options?: {
      readonly plans?: ReadonlyMap<string, PhasePlan>;
      readonly gathered?: DecisionInputs;
      readonly sessionId?: string;
      readonly calibration: RouteCalibration | null;
      readonly laneFallbacks?: ReadonlyMap<string, readonly RouteLaneFallback[]>;
      readonly routedEfforts?: ReadonlyMap<string, string>;
      readonly phaseContexts?: ReadonlyMap<string, PhaseContext>;
      readonly validatedGatePins?: ReadonlySet<string>;
      readonly sessionPhaseContext?: Omit<SessionPhaseContext, 'sessionId'>;
      readonly publishSessionPhaseContext?: boolean;
    },
  ): void {
    const phases = new Map<string, RecordedPhase>();
    const modelId = decisionModel?.slice(0, MAX_DECISION_MODEL_ID_LENGTH) ?? null;
    const calibration = options?.calibration ?? null;
    for (const entry of roster) {
      if (entry.status !== 'chosen') continue;
      const routedEffort = options?.routedEfforts?.get(entry.phaseId);
      const facts: RouteSpawnFacts = {
        decisionSnapshot: decisionSnapshot(entry, options?.plans?.get(entry.phaseId), options?.gathered),
        routeId,
        calibration,
        phaseId: entry.phaseId,
        laneId: entry.executor.id,
        model: entry.model,
        ...(entry.belowFloorModel && { belowFloorModel: entry.belowFloorModel }),
        effort: entry.effort,
        ...(routedEffort === undefined ? {} : { routedEffort }),
        source: entry.source,
        decisionModel: entry.modelProposal === null ? null : modelId,
        proposalConfidence: entry.modelProposal?.confidence ?? null,
      };
      const phase = options?.phaseContexts?.get(entry.phaseId);
      const executor = routeExecutor(entry.executor);
      const gatePinValidated =
        entry.source === 'pin' &&
        options?.validatedGatePins?.has(gatePinAttestationKey(entry.phaseId, entry.executor.id))
          ? true
          : undefined;
      const context = phase && executor ? {
        phaseKind: phase.phaseKind,
        earlierAuthors: phase.earlierAuthors.map((author) => ({ ...author })),
        executor,
        calibration,
        ...(gatePinValidated ? { gatePinValidated: true } : {}),
      } : null;
      phases.set(entry.phaseId, {
        facts, context, primaryDispatched: false,
        laneFallbacks: options?.laneFallbacks?.get(entry.phaseId)?.map((fallback) => ({ ...fallback })) ?? [],
      });
    }
    if (options?.sessionId !== undefined) {
      const routes = this.sessionRoutes.get(options.sessionId) ?? new Map<string, ReadonlyMap<string, RecordedPhase>>();
      routes.delete(routeId);
      routes.set(routeId, phases);
      this.sessionRoutes.set(options.sessionId, routes);
      const context = options.sessionPhaseContext === undefined ? undefined : cloneSessionPhaseContext({
        ...options.sessionPhaseContext, sessionId: options.sessionId, routeId,
      });
      this.rememberSessionRoute(options.sessionId, routeId, context);
      if (context && options.publishSessionPhaseContext !== false) {
        this.sessionPhaseContexts.set(options.sessionId, context);
      }
      if (routes.size > ROUTE_RECORD_CAP) {
        const liveRoute = this.sessionPhaseContexts.get(options.sessionId)?.routeId;
        for (const candidate of routes.keys()) {
          if (candidate === liveRoute) continue;
          routes.delete(candidate);
          break;
        }
      }
      return;
    }
    this.routes.set(routeId, phases);
    if (this.routes.size > ROUTE_RECORD_CAP) {
      const oldest = this.routes.keys().next();
      if (!oldest.done) this.routes.delete(oldest.value);
    }
  }

  setSessionPhaseContext(sessionId: string, context: Omit<SessionPhaseContext, 'sessionId'>): void {
    this.sessionPhaseContexts.set(sessionId, cloneSessionPhaseContext({ ...context, sessionId }));
  }

  sessionPhaseContext(sessionId: string, routeId?: string): SessionPhaseContext | null {
    const owner = this.routeOwner(sessionId, routeId);
    const live = this.sessionPhaseContexts.get(owner);
    const stored = routeId === undefined || live?.routeId === routeId
      ? live
      : this.sessionKnownRoutes.get(owner)?.get(routeId);
    return stored ? cloneSessionPhaseContext({ ...stored, sessionId }) : null;
  }

  clearSessionPhaseContext(sessionId: string): void {
    this.sessionPhaseContexts.delete(this.routeOwner(sessionId));
    this.sessionPhaseContexts.delete(sessionId);
  }

  reminderPins(sessionId: string, revision: number, phases: readonly HostPhase[]): ReadonlyMap<string, StoredSessionPhasePin> {
    const known = this.sessionKnownRoutes.get(sessionId);
    const live = this.sessionPhaseContexts.get(sessionId);
    const tabId = this.tabBySession.get(sessionId);
    const contexts = [live, ...(known?.values() ?? [])];
    if (tabId !== undefined) {
      contexts.push(this.sessionPhaseContexts.get(tabId), ...(this.sessionKnownRoutes.get(tabId)?.values() ?? []));
    }
    const phaseKeys = new Set(phases.map((phase) => JSON.stringify(phase)));
    const pins = new Map<string, StoredSessionPhasePin>();
    for (const context of contexts) {
      if (context?.revision !== revision) continue;
      for (const { phase, pin } of context.phases) {
        if (pin?.gatePinValidated === true && phaseKeys.has(JSON.stringify(phase))) pins.set(phase.id, pin);
      }
    }
    return pins;
  }

  spawnFacts(routeId: string, phaseId: string, callerSessionId?: string): RouteSpawnFacts | null {
    return this.lookup(routeId, phaseId, callerSessionId)?.facts ?? null;
  }

  spawnContext(routeId: string, phaseId: string, callerSessionId?: string): RoutePhaseContext | null {
    return this.lookup(routeId, phaseId, callerSessionId)?.context ?? null;
  }

  private ownedPhase(routeId: string, phaseId: string, callerSessionId: string): RecordedPhase | undefined {
    return this.sessionRoutes.get(this.routeOwner(callerSessionId, routeId))?.get(routeId)?.get(phaseId);
  }

  markPrimaryDispatched(routeId: string, phaseId: string, callerSessionId: string, executor: RouteLaneSelector): boolean {
    const phase = this.ownedPhase(routeId, phaseId, callerSessionId);
    if (phase?.context?.executor.kind !== 'lane') return false;
    const primary: RouteLaneFallback = phase.context.executor.selector;
    const dispatched: RouteLaneFallback = executor;
    if (primary.cli !== dispatched.cli || primary.ptahCliId !== dispatched.ptahCliId) return false;
    phase.primaryDispatched = true;
    return true;
  }

  fallbackAllowed(routeId: string, phaseId: string, callerSessionId: string, candidate: RouteLaneFallback): boolean {
    const phase = this.ownedPhase(routeId, phaseId, callerSessionId);
    return phase?.primaryDispatched === true && phase.laneFallbacks.some((fallback) =>
      fallback.cli === candidate.cli && fallback.ptahCliId === candidate.ptahCliId &&
      fallback.model === candidate.model && fallback.effort === candidate.effort);
  }

  routeOwnership(routeId: string, phaseId: string, callerSessionId?: string): RouteOwnershipStatus {
    if (callerSessionId !== undefined) {
      const owner = this.routeOwner(callerSessionId, routeId);
      const ownActive = this.sessionRoutes.get(owner)?.get(routeId);
      if (ownActive) return ownActive.has(phaseId) ? 'active' : 'active-phase-missing';
      if (this.isForeignRoute(routeId, owner)) return 'foreign';
      const unscoped = this.routes.get(routeId);
      if (unscoped) return unscoped.has(phaseId) ? 'active' : 'active-phase-missing';
      if (this.sessionKnownRoutes.get(owner)?.has(routeId)) return 'expired-own';
      return 'unknown';
    }
    const unscoped = this.routes.get(routeId);
    if (unscoped) return unscoped.has(phaseId) ? 'active' : 'active-phase-missing';
    for (const routes of this.sessionRoutes.values()) {
      const phases = routes.get(routeId);
      if (phases) return phases.has(phaseId) ? 'active' : 'active-phase-missing';
    }
    for (const known of this.sessionKnownRoutes.values()) {
      if (known.has(routeId)) return 'foreign';
    }
    return 'unknown';
  }

  private rememberSessionRoute(sessionId: string, routeId: string, context: SessionPhaseContext | undefined): void {
    const known = this.sessionKnownRoutes.get(sessionId) ?? new Map<string, SessionPhaseContext | undefined>();
    known.delete(routeId);
    known.set(routeId, context);
    if (known.size > MAX_KNOWN_ROUTES_PER_SESSION) {
      const oldest = known.keys().next();
      if (!oldest.done) known.delete(oldest.value);
    }
    this.sessionKnownRoutes.set(sessionId, known);
  }

  private isForeignRoute(routeId: string, callerSessionId: string): boolean {
    for (const [sid, routes] of this.sessionRoutes) {
      if (sid !== callerSessionId && routes.has(routeId)) return true;
    }
    for (const [sid, known] of this.sessionKnownRoutes) {
      if (sid !== callerSessionId && known.has(routeId)) return true;
    }
    return false;
  }

  private lookup(routeId: string, phaseId: string, callerSessionId?: string): RecordedPhase | null {
    if (callerSessionId !== undefined) {
      const owner = this.routeOwner(callerSessionId, routeId);
      const own = this.sessionRoutes.get(owner)?.get(routeId);
      if (own) return own.get(phaseId) ?? null;
      if (this.isForeignRoute(routeId, owner)) return null;
      return this.routes.get(routeId)?.get(phaseId) ?? null;
    }
    for (const routes of this.sessionRoutes.values()) {
      const phases = routes.get(routeId);
      if (phases) return phases.get(phaseId) ?? null;
    }
    return this.routes.get(routeId)?.get(phaseId) ?? null;
  }

  clearSession(sessionId: string): void {
    const tabId = this.tabBySession.get(sessionId) ?? sessionId;
    this.setHostRouteSession(tabId, tabId);
    this.clearSessionRecords(tabId);
    if (sessionId !== tabId) this.clearSessionRecords(sessionId);
  }

  private clearSessionRecords(sessionId: string): void {
    this.sessionRoutes.delete(sessionId);
    this.sessionPhaseContexts.delete(sessionId);
    this.sessionKnownRoutes.delete(sessionId);
  }

  clearRoute(routeId: string, options?: { readonly revoke?: boolean }): void {
    this.routes.delete(routeId);
    for (const [sessionId, routes] of this.sessionRoutes) {
      routes.delete(routeId);
      if (routes.size === 0) this.sessionRoutes.delete(sessionId);
    }
    if (options?.revoke) {
      for (const known of this.sessionKnownRoutes.values()) known.delete(routeId);
      for (const [sessionId, context] of this.sessionPhaseContexts) {
        if (context.routeId === routeId) this.sessionPhaseContexts.delete(sessionId);
      }
    }
  }

  clearAll(): void {
    this.tabBySession.clear();
    this.sessionRoutes.clear();
    this.sessionPhaseContexts.clear();
    this.sessionKnownRoutes.clear();
  }
}
