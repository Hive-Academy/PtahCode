import { AsyncLocalStorage } from 'node:async_hooks';
import {
  DEFAULT_SPAWN_ROUTING_POLICY,
  ROUTE_DEADLINE_MS,
  ROUTE_RETURN_RESERVE_MS,
  type RouteDecideService,
  type RouteLaneSelector,
  type StoredSessionPhase,
} from '@ptah-extension/lane-routing';
import type { TrustedSpawnRouteFacts } from '@ptah-extension/cli-agent-runtime';
import {
  modelPoolKeyForModel,
  type CliDetectionResult,
  type RoutingBypassEvent,
  type SpawnRoutingBypass,
  type SpawnRoutingPolicy,
  type SpawnRoutingSummary,
  type SpawnRoutingWarning,
} from '@ptah-extension/shared';
import type { AgentNamespace } from '../types';
import { AgentSpawnArgsSchema } from './agent-spawn-args.schema';

type SpawnArgs = ReturnType<typeof AgentSpawnArgsSchema.parse>;
type RankInput = Parameters<RouteDecideService['rankForSpawn']>[0];
type RankResult = Awaited<ReturnType<RouteDecideService['rankForSpawn']>>;
type Selector = Pick<SpawnArgs, 'cli' | 'ptahCliId'>;

type VerifyUserPin = (callerSessionId: string | undefined, lane: RouteLaneSelector) => 'named' | 'not-named';

export interface SpawnRouteReader {
  verifyUserPin?: VerifyUserPin;
  fallbackAllowed?: RouteDecideService['fallbackAllowed'];
  spawnFacts: RouteDecideService['spawnFacts'];
  spawnContext: RouteDecideService['spawnContext'];
  sessionPhaseContext?: RouteDecideService['sessionPhaseContext'];
  routeOwnership?: RouteDecideService['routeOwnership'];
  rankForSpawn(input: RankInput, captureRows?: (rows: readonly CliDetectionResult[]) => void): Promise<RankResult>;
  readSpawnRoutingPolicy(): SpawnRoutingPolicy;
  /** True for a matching installed selector, false for authoritative absence. */
  hasSpawnLane(selector: Selector, signal: AbortSignal): Promise<boolean | undefined>;
}

export interface TrustedSpawnRouting extends SpawnRoutingSummary {
  readonly facts: TrustedSpawnRouteFacts;
}

/** Strip execution-only facts before returning a routing summary over MCP. */
export function publicSpawnRouting(routing: TrustedSpawnRouting | undefined): SpawnRoutingSummary | undefined {
  if (!routing) return undefined;
  const { pinOverride: _override, spawnRoutingPolicy: _policy, ...facts } = routing.facts;
  return { facts, alternative: routing.alternative };
}

const spawnRouteResolved = new AsyncLocalStorage<boolean>();

class SpawnRouteContextStorage extends AsyncLocalStorage<TrustedSpawnRouting | undefined> {
  override run<R>(store: TrustedSpawnRouting | undefined, callback: () => R): R;
  override run<R, TArgs extends unknown[]>(
    store: TrustedSpawnRouting | undefined,
    callback: (...args: TArgs) => R,
    ...args: TArgs
  ): R;
  override run<R, TArgs extends unknown[]>(
    store: TrustedSpawnRouting | undefined,
    callback: (...args: TArgs) => R,
    ...args: TArgs
  ): R {
    return spawnRouteResolved.run(true, () => super.run(store, callback, ...args));
  }
}

export const spawnRouteContext: AsyncLocalStorage<TrustedSpawnRouting | undefined> =
  new SpawnRouteContextStorage();

/** True while executing inside a dispatcher's `spawnRouteContext.run(...)` scope. */
export function isSpawnRouteResolved(): boolean {
  return spawnRouteResolved.getStore() === true;
}

export interface BoundSpawnRoute extends Partial<SpawnRouteReader> {
  readonly markPrimaryDispatched?: RouteDecideService['markPrimaryDispatched'];
  readonly recordBypass?: (event: RoutingBypassEvent) => void;
  readonly noteBypassDropped?: () => void;
}

const boundAgentRoutes = new WeakMap<object, BoundSpawnRoute>();

/** Bind a host's RouteNamespace to its AgentNamespace so Code Mode spawns share policy and ranking. */
export function bindSpawnRouteToAgent(agent: object, route: BoundSpawnRoute): void {
  boundAgentRoutes.set(agent, route);
}

export function getBoundSpawnRoute(agent: object): BoundSpawnRoute | undefined {
  return boundAgentRoutes.get(agent);
}

export interface SpawnRouteResolverDependencies {
  readonly verifyUserPin?: VerifyUserPin;
  readonly fallbackAllowed?: RouteDecideService['fallbackAllowed'];
  readonly route: Partial<SpawnRouteReader>;
  readonly spawnLimitModel?: AgentNamespace['spawnLimitModel'];
  readonly resumeRecord?: AgentNamespace['resumeRecord'];
  readonly callerSessionId?: string;
  readonly limitedByChild?: boolean;
  readonly transport?: 'http' | 'stdio';
  readonly debug?: (message: string) => void;
}

export interface SpawnRouteAudit {
  readonly policy: SpawnRoutingPolicy;
  readonly intent: 'pinned' | 'route' | 'route-plus-pin' | 'unpinned' | 'resume';
  readonly laneSelectedBy: 'route' | 'ranking' | 'pin' | 'native-fallback';
  readonly hasPinReason: boolean;
}

export type SpawnRouteRefusalCode =
  | 'policy-unjustified-pin'
  | 'unknown-lane'
  | 'non-lane-executor'
  | 'ranking-unavailable'
  | 'expired-route'
  | 'foreign-route'
  | 'invalid-route-phase'
  | 'missing-author-context'
  | 'resume-record-missing'
  | 'routing-unavailable';

export interface SpawnRouteResolution {
  readonly spawnArgs: SpawnArgs;
  readonly routing?: TrustedSpawnRouting;
  readonly routingBypass?: SpawnRoutingBypass;
  /** R21.2: e.g. `pinned-at-limit` when a pin proceeds to a lane held at its limit. */
  readonly routingWarnings?: readonly SpawnRoutingWarning[];
  readonly refusal?: {
    readonly code: SpawnRouteRefusalCode;
    readonly message: string;
  };
  readonly audit: SpawnRouteAudit;
}

export class SpawnRouteRefusal extends Error {
  constructor(
    readonly refusal: NonNullable<SpawnRouteResolution['refusal']>,
    readonly audit: SpawnRouteAudit,
  ) {
    super(refusal.message);
  }
}

const NO_RANKING = {
  kind: 'unavailable', cause: 'no-ranking', reason: 'Spawn ranking is unavailable.',
} as const;

async function withinBudget<T>(
  work: (signal: AbortSignal) => Promise<T>,
  waitMs: number,
  fallback: T,
): Promise<T> {
  const controller = new AbortController();
  const deadlineAtMs = performance.now() + waitMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      new Promise<T>((resolve) => {
        timer = setTimeout(() => {
          resolve(fallback);
          controller.abort();
        }, waitMs);
      }),
      Promise.resolve().then(() => work(controller.signal)).then((value) => {
        if (performance.now() < deadlineAtMs) return value;
        controller.abort();
        return fallback;
      }, () => fallback),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function spawnLaneInRows(rows: readonly CliDetectionResult[], selector: Selector): boolean | undefined {
  const row = rows.find((entry) => selector.ptahCliId
    ? entry.cli === 'ptah-cli' && entry.ptahCliId === selector.ptahCliId
    : entry.cli === selector.cli && !entry.ptahCliId);
  if (row) return row.installed && !row.disabled ? true : undefined;
  return rows.length ? false : undefined;
}

function systemSelector(lane: string): Selector | undefined {
  const parsed = AgentSpawnArgsSchema.shape.cli.safeParse(lane);
  return parsed.success ? { cli: parsed.data } : undefined;
}

const REVIEW_PHASE_KINDS = new Set(['review', 'document-review', 'visual-review']);

function hasRequiredPhaseConstraints(phase: StoredSessionPhase): boolean {
  return (
    REVIEW_PHASE_KINDS.has(phase.phase.kind) ||
    phase.earlierAuthors.length > 0 ||
    (phase.phase.reviews?.length ?? 0) > 0 ||
    (phase.phase.requiredCapabilities?.length ?? 0) > 0 ||
    (phase.phase.toolProfile?.disallowedTools?.length ?? 0) > 0 ||
    phase.phase.role !== undefined
  );
}

function canReplayResumeFacts(
  facts: TrustedSpawnRouteFacts,
  { route, callerSessionId }: SpawnRouteResolverDependencies,
): boolean {
  const { routeId, phaseId } = facts;
  if (route.spawnFacts?.(routeId, phaseId, callerSessionId)) return true;
  // Re-ranking an evicted route as a lane pin drops the model and exclusion.
  // A known ownership or phase mismatch is not an eviction.
  if (!facts.belowFloorModel) return false;
  const ownership = route.routeOwnership?.(routeId, phaseId, callerSessionId);
  return ownership !== 'foreign' && ownership !== 'active-phase-missing';
}

/**
 * A replay must not repeat a dropped pin after the user named that lane. The
 * spawn reply tells the agent that the user can do exactly that.
 */
export function droppedPinIsNowNamed(
  request: SpawnArgs,
  spawned: { readonly routingWarnings?: readonly SpawnRoutingWarning[] },
  route: Partial<SpawnRouteReader> | undefined,
  callerSessionId: string | undefined,
): boolean {
  const dropped = spawned.routingWarnings?.find((warning) => warning.code === 'pin-not-user-named');
  if (!dropped) return false;
  // The router chose the same lane, so a second spawn adds nothing. This holds
  // only when the pin carried no other setting, which a drop discards too.
  const laneOnly = !request.route && !request.model && !request.effort && !request.modelTier &&
    !request.nativeConnectionId && !request.accountSelection;
  if (laneOnly && dropped.ignoredLane === dropped.startedLane) return false;
  if (!callerSessionId || !route?.verifyUserPin) return false;
  const system = AgentSpawnArgsSchema.shape.cli.safeParse(dropped.ignoredLane);
  return route.verifyUserPin(callerSessionId, system.success && system.data
    ? { cli: system.data } : { ptahCliId: dropped.ignoredLane }) === 'named';
}

export async function resolveSpawnRoute(
  input: SpawnArgs,
  deps: SpawnRouteResolverDependencies,
  retried = false,
): Promise<SpawnRouteResolution> {
  const { pinReason, routingSource: _clientSource, routingContext, ...spawnArgs } = AgentSpawnArgsSchema.parse(input);
  let reason = pinReason ?? null;
  let policy: SpawnRoutingPolicy = DEFAULT_SPAWN_ROUTING_POLICY;
  try {
    const setting = deps.route.readSpawnRoutingPolicy?.();
    if (setting === 'off' || setting === 'advise' || setting === 'enforce') policy = setting;
  } catch {
    deps.debug?.('Spawn routing policy read failed. Using enforce.');
  }
  let namedLane = spawnArgs.ptahCliId ?? spawnArgs.cli;
  const pin = { cli: spawnArgs.ptahCliId ? undefined : spawnArgs.cli, ptahCliId: spawnArgs.ptahCliId };
  const intent = spawnArgs.resume_session_id ? 'resume'
    : spawnArgs.route ? (namedLane ? 'route-plus-pin' : 'route')
    : namedLane ? 'pinned' : 'unpinned';
  const verify = policy === 'enforce' ? deps.verifyUserPin ?? deps.route.verifyUserPin : undefined;
  const unverified = (selector: Selector | undefined): boolean => {
    if (!verify) return false;
    if (!deps.callerSessionId) return true;
    if (selector?.ptahCliId) return verify(deps.callerSessionId, { ptahCliId: selector.ptahCliId }) !== 'named';
    return !selector?.cli || verify(deps.callerSessionId, { cli: selector.cli }) !== 'named';
  };
  // What to record for a pin run. `null` when the policy never checked (off/advise),
  // distinct from a check that ran and did not find the lane named.
  const pinVerifiedState = (selector: Selector | undefined): boolean | null => {
    if (!verify) return null;
    if (!deps.callerSessionId) return false;
    if (selector?.ptahCliId) return verify(deps.callerSessionId, { ptahCliId: selector.ptahCliId }) === 'named';
    return !!selector?.cli && verify(deps.callerSessionId, { cli: selector.cli }) === 'named';
  };
  let ignoredLane: string | undefined;
  const dropPin = (lane: string) => {
    ignoredLane ??= lane;
    namedLane = undefined;
    reason = null;
    delete spawnArgs.cli;
    delete spawnArgs.ptahCliId;
    delete spawnArgs.model;
    delete spawnArgs.effort;
    delete spawnArgs.modelTier;
    delete spawnArgs.nativeConnectionId;
    delete spawnArgs.accountSelection;
  };
  const result = (
    laneSelectedBy: SpawnRouteAudit['laneSelectedBy'],
    values: Partial<Omit<SpawnRouteResolution, 'audit'>> = {},
  ): SpawnRouteResolution => ({
    spawnArgs,
    ...values,
    audit: { policy, intent, laneSelectedBy, hasPinReason: pinReason !== undefined },
  });
  const refuse = (code: SpawnRouteRefusalCode, message: string) => {
    const baseMessage = ignoredLane
      ? `Ignored pin for ${ignoredLane}. Only the user can name a lane in their latest message. ${message}`
      : message;
    return result(namedLane ? 'pin' : spawnArgs.route ? 'route' : 'ranking', {
      refusal: {
        code,
        message: deps.limitedByChild
          ? `[limited-child-lane-refused] ${baseMessage}`
          : baseMessage,
      },
    });
  };
  // The user spoke while ranking ran. Decide once more, never in a loop.
  const reresolve = () => retried
    ? Promise.resolve(refuse('ranking-unavailable', 'The lane authorization changed during routing. Retry.'))
    : resolveSpawnRoute(input, deps, true);

  const selected = (
    selector: Selector,
    facts: TrustedSpawnRouteFacts,
    alternative: SpawnRoutingSummary['alternative'],
    selectedBy: SpawnRouteAudit['laneSelectedBy'],
    routingBypass?: SpawnRoutingBypass,
    routingWarnings?: readonly SpawnRoutingWarning[],
    extraSpawnArgs?: Partial<SpawnArgs>,
  ) => result(selectedBy, {
    spawnArgs: {
      ...spawnArgs, ...extraSpawnArgs, cli: selector.cli, ptahCliId: selector.ptahCliId,
      route: { routeId: facts.routeId, phaseId: facts.phaseId },
      routingSource: facts.source,
    },
    routing: {
      facts: {
        ...facts,
        spawnRoutingPolicy: policy,
        ...(facts.source === 'pin' ? { userVerifiedPin: pinVerifiedState(selector) } : {}),
        ...(reason && facts.belowFloorModel && spawnArgs.model?.trim() === facts.belowFloorModel
          ? { belowFloorModel: undefined } : {}),
      },
      alternative,
    },
    ...(routingBypass && { routingBypass }),
    ...(ignoredLane
      ? { routingWarnings: [...(routingWarnings ?? []), { code: 'pin-not-user-named', ignoredLane, startedLane: facts.laneId }] }
      : routingWarnings && { routingWarnings }),
  });

  let readyRows: readonly CliDetectionResult[] | undefined;
  const rank = (
    args: Omit<RankInput, 'task' | 'callerSessionId' | 'deadlineAtMs' | 'requestModel'>,
    selector: Selector = pin,
    modelOverride?: string,
    trustedResume = false,
  ) => {
    if (policy === 'off') return Promise.resolve<RankResult>(NO_RANKING);
    const rankForSpawn = deps.route.rankForSpawn;
    if (!rankForSpawn) return Promise.resolve<RankResult>(NO_RANKING);
    const budget = ROUTE_DEADLINE_MS['gate-0.1'];
    const deadlineAtMs = performance.now() + budget;
    return withinBudget<RankResult>((signal) => {
      if (args.pin && !trustedResume && unverified(selector)) return Promise.resolve(NO_RANKING);
      const effectiveModel = spawnArgs.model ?? modelOverride;
      const requestModel = args.pin
        ? deps.spawnLimitModel
          ? deps.spawnLimitModel({ ...spawnArgs, ...selector, ...(effectiveModel ? { model: effectiveModel } : {}) })
          : effectiveModel
        : undefined;
      return rankForSpawn.call(deps.route, {
        ...args,
        ...(requestModel?.trim() && { requestModel }),
        task: spawnArgs.task,
        callerSessionId: deps.callerSessionId,
        deadlineAtMs,
      }, (rows) => {
        if (!signal.aborted) readyRows = rows;
      });
    }, budget + ROUTE_RETURN_RESERVE_MS, NO_RANKING);
  };
  const checkLane = (selector: Selector) => {
    const cached = readyRows && spawnLaneInRows(readyRows, selector);
    if (cached === true || (cached === false && !selector.ptahCliId)) return Promise.resolve(cached);
    return withinBudget(
      (signal) => deps.route.hasSpawnLane?.(selector, signal) ?? Promise.resolve(undefined),
      ROUTE_RETURN_RESERVE_MS, undefined,
    );
  };

  const heldAlternative = (ranked: RankResult | undefined) => {
    if (ranked?.kind !== 'pin-held' || !ranked.alternative) return null;
    const { alternative, facts } = ranked;
    if (alternative.laneId === facts.laneId) {
      const provider = readyRows?.find((row) => row.ptahCliId === facts.laneId)?.providerId ?? facts.laneId;
      const pinnedPool = modelPoolKeyForModel(provider, facts.model);
      const alternativePool = modelPoolKeyForModel(provider, alternative.model);
      if (!pinnedPool || !alternativePool || pinnedPool === alternativePool) return null;
    }
    return { ...alternative, model: alternative.model ?? 'lane-default', effort: alternative.effort ?? 'lane-default' };
  };

  if (deps.transport === 'stdio' && policy === 'off') {
    const route = spawnArgs.route;
    const facts = route && namedLane && deps.route.spawnFacts?.(route.routeId, route.phaseId, deps.callerSessionId);
    if (route && facts && facts.routeId === route.routeId &&
      facts.phaseId === route.phaseId && facts.laneId === namedLane) {
      return selected(pin, facts, null, 'pin');
    }
    return result(namedLane ? 'pin' : 'native-fallback', {
      spawnArgs: { ...spawnArgs, route: undefined },
    });
  }

  if (spawnArgs.resume_session_id) {
    const record = await deps.resumeRecord?.(spawnArgs.resume_session_id);
    if (record) {
      const selector = record.ptahCliId ? { ptahCliId: record.ptahCliId } : systemSelector(record.cli);
      const laneId = record.ptahCliId ?? record.cli;
      const facts = record.routeFacts;
      if (selector && facts?.laneId === laneId && canReplayResumeFacts(facts, deps)) {
        const { pinOverride: _pastOverride, ...resumedFacts }: TrustedSpawnRouteFacts = facts;
        // A lane-default route may have launched on a different explicit model.
        const replayModel = policy !== 'off' && facts.belowFloorModel && !spawnArgs.model?.trim()
          ? record.model : undefined;
        return selected(selector, resumedFacts, null, 'route', undefined, undefined,
          replayModel ? { model: replayModel } : undefined);
      }
      if (!selector) {
        if (verify) return refuse('resume-record-missing', 'The resume record names an unknown lane.');
        return result('native-fallback');
      }
      const pick = await rank({ pin: laneId, sourceOverride: facts?.source ?? 'pin', calibration: facts?.calibration ?? null }, selector, undefined, true);
      if (pick.kind !== 'unavailable' && pick.facts.laneId === laneId) {
        return selected(selector, pick.facts, pick.alternative, 'pin');
      }
      return result('native-fallback', { spawnArgs: { ...spawnArgs, cli: selector.cli,
        ptahCliId: selector.ptahCliId, route: undefined } });
    }
    if (verify && (!namedLane || unverified(pin))) {
      return refuse('resume-record-missing', 'No trusted resume record. Only the user can name a lane for this external resume.');
    }
    if (!namedLane) {
      if (deps.transport === 'stdio') {
        return result('native-fallback', { spawnArgs: { ...spawnArgs, route: undefined } });
      }
      if (!deps.route.rankForSpawn) return result('native-fallback');
      return refuse(
        'resume-record-missing',
        `No resume record for ${spawnArgs.resume_session_id}; name a CLI lane with pinReason.`,
      );
    }
    // M3: unknown session id with a named lane still goes through route/pin checks below.
  }

  if (spawnArgs.route) {
    const { routeId, phaseId } = spawnArgs.route;
    if (!deps.route.spawnFacts) {
      return refuse('routing-unavailable', 'Spawn routing is unavailable in this host.');
    }
    const facts = deps.route.spawnFacts(routeId, phaseId, deps.callerSessionId);
    const live = facts?.routeId === routeId && facts.phaseId === phaseId;
    const context = live ? deps.route.spawnContext?.(routeId, phaseId, deps.callerSessionId) : undefined;
    const primary: Selector | undefined = context?.executor?.kind === 'lane' ? context.executor.selector : undefined;
    const matchesPrimary = live && namedLane === facts.laneId && (!verify || !primary ||
      (primary.cli === pin.cli && primary.ptahCliId === pin.ptahCliId));
    if (namedLane && !matchesPrimary && unverified(pin)) {
      const fallbackAllowed = deps.fallbackAllowed ?? deps.route.fallbackAllowed;
      if (live && primary && deps.callerSessionId && fallbackAllowed?.call(deps.route, routeId, phaseId, deps.callerSessionId, {
        cli: spawnArgs.cli, ptahCliId: spawnArgs.ptahCliId, model: spawnArgs.model, effort: spawnArgs.effort,
      })) {
        if (!reason) return refuse('policy-unjustified-pin', 'Using the recorded fallback requires a pinReason.');
        delete spawnArgs.nativeConnectionId;
        delete spawnArgs.modelTier;
        delete spawnArgs.accountSelection;
        return selected(pin, {
          ...facts, laneId: namedLane, source: 'pin', pinOverride: true,
          model: spawnArgs.model ?? 'lane-default', effort: spawnArgs.effort ?? 'lane-default',
          belowFloorModel: undefined, routedEffort: spawnArgs.effort,
        }, null, 'pin');
      }
      dropPin(namedLane);
    }
    const usePrimary = live && (!namedLane || matchesPrimary);
    const nonLanePrimary = context?.executor ? context.executor.kind !== 'lane'
      : facts?.laneId.startsWith('subagent:') || facts?.laneId === 'child-session';
    const primarySelector: Selector | undefined = usePrimary && !nonLanePrimary
      ? primary ?? (namedLane ? pin : systemSelector(facts.laneId)) ??
        (policy !== 'off' && await checkLane({ ptahCliId: facts.laneId }) ? { ptahCliId: facts.laneId } : undefined)
      : undefined;
    const stalePrimary = usePrimary && !nonLanePrimary && facts.source === 'pin' && unverified(primarySelector);
    if (stalePrimary && facts) dropPin(facts.laneId);
    if (!live || stalePrimary) {
      if (spawnArgs.resume_session_id) {
        return refuse(
          'expired-route',
          `Unknown or expired route ${routeId}/${phaseId}; cannot resume on a different lane.`,
        );
      }
      const ownership = deps.route.routeOwnership?.(routeId, phaseId, deps.callerSessionId);
      if (ownership === 'foreign') {
        return refuse(
          'foreign-route',
          `Route ${routeId}/${phaseId} belongs to another session; call ptah_route_decide again.`,
        );
      }
      if (ownership === 'active-phase-missing') {
        return refuse(
          'invalid-route-phase',
          `Phase ${phaseId} does not match active route ${routeId}; call ptah_route_decide again.`,
        );
      }
      const liveContext = deps.callerSessionId !== undefined
        ? deps.route.sessionPhaseContext?.(deps.callerSessionId, routeId) ?? null
        : null;
      if (stalePrimary && (!liveContext || liveContext.routeId !== routeId)) {
        return refuse('ranking-unavailable', 'Pinned phase context is unavailable. Call ptah_route_decide again.');
      }
      if (!liveContext || liveContext.routeId !== routeId) {
        return refuse(
          'expired-route',
          `Unknown or expired route ${routeId}/${phaseId}; call ptah_route_decide again.`,
        );
      }
      const livePhase = liveContext.phases.find((entry) => entry.phase.id === phaseId);
      if (!livePhase) {
        return refuse(
          'invalid-route-phase',
          `Phase ${phaseId} does not match the live phase context for route ${routeId}; call ptah_route_decide again.`,
        );
      }
      if (livePhase.executorKind === 'subagent') {
        return refuse('non-lane-executor', `Expired route phase ${phaseId} selects a subagent. Use the Agent tool or call ptah_route_decide again.`);
      }
      if (livePhase.executorKind === 'child-session') {
        return refuse('non-lane-executor', `Expired route phase ${phaseId} selects a child session. Use the child-session tool or call ptah_route_decide again.`);
      }
      if (livePhase.requiresAuthorContext && livePhase.earlierAuthors.length === 0) {
        return refuse(
          'missing-author-context',
          `Expired review phase ${phaseId} is missing required author context; call ptah_route_decide again.`,
        );
      }
      const liveRankArgs = {
        hostPhase: livePhase.phase,
        phaseId: livePhase.phase.id,
        phaseKind: livePhase.phase.kind,
        earlierAuthors: livePhase.earlierAuthors,
        calibration: liveContext.calibration,
        routingContext: {
          taskType: liveContext.taskType,
          depth: liveContext.depth,
          phaseId: livePhase.phase.id,
          ...(livePhase.phase.shape !== undefined ? { shape: livePhase.phase.shape } : {}),
        },
      };
      // A stored attestation supplies the reason only while the lane is still authorized.
      const storedSelector: Selector | undefined =
        livePhase.pin?.selector ?? (livePhase.pin ? systemSelector(livePhase.pin.laneId) : undefined);
      const storedPin = livePhase.pin;
      const staleStoredPin = !namedLane && storedPin !== undefined && (stalePrimary || unverified(storedSelector));
      if (staleStoredPin) dropPin(storedPin.laneId);
      const effectivePinnedLane = namedLane ?? (staleStoredPin ? undefined : storedPin?.laneId);
      const effectivePinSelector = namedLane ? pin : storedSelector;
      const matchesStoredPin = storedSelector !== undefined &&
        effectivePinSelector?.cli === storedSelector.cli && effectivePinSelector?.ptahCliId === storedSelector.ptahCliId;
      const preservedPinModel = !spawnArgs.model && matchesStoredPin ? livePhase.pin?.model : undefined;
      if (effectivePinnedLane) {
        if (!effectivePinSelector) {
          return refuse(
            'expired-route',
            `Expired pinned phase ${phaseId} (${effectivePinnedLane}) has no verified lane selector; call ptah_route_decide again.`,
          );
        }
        const pinnedSpawnOverride: Partial<SpawnArgs> = {
          cli: effectivePinSelector.cli,
          ptahCliId: effectivePinSelector.ptahCliId,
          ...(preservedPinModel ? { model: preservedPinModel } : {}),
        };
        if (policy === 'off') {
          if (!namedLane && hasRequiredPhaseConstraints(livePhase)) {
            return refuse(
              'expired-route',
              `Expired route ${routeId}/${phaseId} has required phase constraints; call ptah_route_decide again.`,
            );
          }
          return result('pin', { spawnArgs: { ...spawnArgs, ...pinnedSpawnOverride, route: undefined } });
        }
        const pick = await rank({ ...liveRankArgs, pin: effectivePinnedLane }, effectivePinSelector, preservedPinModel);
        const ranked = pick.kind !== 'unavailable' && pick.facts.laneId === effectivePinnedLane ? pick : undefined;
        if (pick.kind === 'unavailable' && pick.cause === 'unknown-lane') {
          const installed = await checkLane(effectivePinSelector);
          if (unverified(effectivePinSelector)) return reresolve();
          if (installed === false || !deps.route.hasSpawnLane) return refuse('unknown-lane', pick.reason);
        }
        if (unverified(effectivePinSelector)) return reresolve();
        if (ignoredLane && !ranked) return refuse('ranking-unavailable', 'The router could not resolve the authorized phase pin.');
        const alternative = heldAlternative(ranked);
        const held = ranked?.kind === 'pin-held' ? ranked : undefined;
        const constrained = hasRequiredPhaseConstraints(livePhase);
        const ineligible = held?.reason === 'ineligible' ||
          (constrained && held?.reason === 'at-limit' && held.eligibleIgnoringQuota !== true);
        const attested = matchesStoredPin && livePhase.pin?.gatePinValidated === true && ranked &&
          !ineligible;
        if (policy === 'enforce' && !reason && !attested) {
          const guidance = alternative
            ? `Ranked alternative: ${alternative.laneId}${alternative.model ? ` (${alternative.model})` : ''}.`
            : ranked ? 'No ranked alternative is available.' : 'Spawn ranking is unavailable.';
          return refuse(
            'policy-unjustified-pin',
            `A pin to ${effectivePinnedLane} on expired route ${routeId}/${phaseId} requires a pinReason or a fresh ptah_route_decide call. ${guidance}`,
          );
        }
        if (constrained &&
          (ineligible || (!ranked && !namedLane))) {
          return refuse(
            'ranking-unavailable',
            `Expired pinned phase ${phaseId} (${effectivePinnedLane}) could not be re-resolved while required phase constraints are active; call ptah_route_decide again.`,
          );
        }
        const routingBypass: SpawnRoutingBypass = {
          policy, pinnedLane: effectivePinnedLane, ranking: ranked ? 'ranked' : 'unavailable',
          pinHeld: !!held, reason: held?.reason ?? null, pinReason: reason, alternative,
        };
        const warnings: SpawnRoutingWarning[] = [
          { code: 'route-reranked', lane: effectivePinnedLane, alternative: null },
          ...(held?.reason === 'at-limit' ? [{ code: 'pinned-at-limit' as const, lane: effectivePinnedLane, alternative }] : []),
        ];
        return ranked
          ? selected(
              effectivePinSelector,
              { ...ranked.facts, source: 'pin' },
              alternative,
              'pin',
              routingBypass,
              warnings,
              preservedPinModel ? { model: preservedPinModel } : undefined,
            )
          : result('pin', {
              spawnArgs: { ...spawnArgs, ...pinnedSpawnOverride, route: undefined },
              routingBypass,
              routingWarnings: warnings,
            });
      }
      if (policy === 'off') {
        if (hasRequiredPhaseConstraints(livePhase)) {
          return refuse(
            'expired-route',
            `Expired route ${routeId}/${phaseId} has required phase constraints; call ptah_route_decide again.`,
          );
        }
        return result('native-fallback', { spawnArgs: { ...spawnArgs, route: undefined } });
      }
      const pick = await rank(liveRankArgs);
      if (pick.kind === 'unavailable') {
        if (ignoredLane) return refuse('ranking-unavailable', pick.reason);
        if (hasRequiredPhaseConstraints(livePhase)) {
          return refuse(
            'ranking-unavailable',
            `Expired route ${routeId}/${phaseId} could not be re-ranked while required phase constraints are active; call ptah_route_decide again.`,
          );
        }
        if (deps.transport !== 'stdio' && deps.route.rankForSpawn) {
          return refuse(
            'ranking-unavailable',
            `${pick.reason} Retry, or call ptah_route_decide again.`,
          );
        }
        return result('native-fallback', { spawnArgs: { ...spawnArgs, route: undefined } });
      }
      const rerankedSelector: Selector | undefined = pick.executor.ptahCliId
        ? { ptahCliId: pick.executor.ptahCliId }
        : systemSelector(pick.executor.cli ?? pick.facts.laneId);
      if (rerankedSelector && (rerankedSelector.ptahCliId ?? rerankedSelector.cli) === pick.facts.laneId) {
        const rerankedWarning: SpawnRoutingWarning = {
          code: 'route-reranked',
          lane: pick.facts.laneId,
          alternative: null,
        };
        return selected(rerankedSelector, pick.facts, pick.alternative, 'ranking', undefined, live ? undefined : [rerankedWarning]);
      }
      if (ignoredLane) return refuse('ranking-unavailable', 'The router did not select a lane. Call ptah_route_decide again.');
      if (hasRequiredPhaseConstraints(livePhase)) {
        return refuse(
          'non-lane-executor',
          `Expired route ${routeId}/${phaseId} has no verified lane selector; call ptah_route_decide again.`,
        );
      }
      return result('native-fallback', { spawnArgs: { ...spawnArgs, route: undefined } });
    }
    if (!namedLane || matchesPrimary) {
      const executor = context?.executor;
      if (executor?.kind === 'subagent' || (!executor && facts.laneId.startsWith('subagent:'))) {
        const role = executor?.kind === 'subagent'
          ? ('role' in executor.selector ? executor.selector.role : executor.selector.phaseKind)
          : facts.laneId.slice('subagent:'.length);
        return refuse('non-lane-executor', `Route phase ${phaseId} selects subagent role ${role}. Use the Agent tool with that role.`);
      }
      if (executor?.kind === 'child-session' || (!executor && facts.laneId === 'child-session')) {
        return refuse('non-lane-executor', `Route phase ${phaseId} selects a child session. Use the child-session tool.`);
      }
      const selector = primarySelector;
      if (!selector || (selector.ptahCliId ?? selector.cli) !== facts.laneId) {
        return refuse('non-lane-executor', `Route phase ${phaseId} has no verified lane selector. Call ptah_route_decide again.`);
      }
      if (reason && facts.source !== 'pin' && unverified(selector)) reason = null;
      if (policy === 'enforce' && facts.source === 'pin' && context?.gatePinValidated !== true && !reason) {
        return refuse(
          'policy-unjustified-pin',
          `Route phase ${phaseId} uses an unverified pin to ${facts.laneId}. A user-named lane also requires a pinReason.`,
        );
      }
      return selected(selector, facts, null, 'route');
    }

    const pick = await rank({
      pin: namedLane, phaseId, phaseKind: context?.phaseKind, earlierAuthors: context?.earlierAuthors,
      calibration: context?.calibration ?? facts.calibration ?? null,
    });
    const ranked = pick.kind !== 'unavailable' && pick.facts.laneId === namedLane ? pick : undefined;
    if (!ranked && policy !== 'off') {
      const installed = await checkLane(pin);
      if (unverified(pin)) return reresolve();
      if (pick.kind === 'unavailable' && pick.cause === 'unknown-lane' &&
        (installed === false || !deps.route.hasSpawnLane)) return refuse('unknown-lane', pick.reason);
    }
    if (unverified(pin)) return reresolve();
    const overrideAlternative = heldAlternative(ranked);
    if (policy === 'enforce' && !reason) {
      const routeAlt = overrideAlternative ?? (
        facts.laneId && !facts.laneId.startsWith('subagent:') && facts.laneId !== 'child-session'
          ? { laneId: facts.laneId, total: null, model: facts.model, effort: facts.effort }
          : null
      );
      const guidance = routeAlt
        ? `Ranked alternative: ${routeAlt.laneId}${routeAlt.model ? ` (${routeAlt.model})` : ''}.`
        : ranked ? 'No ranked alternative is available.' : 'Spawn ranking is unavailable.';
      return refuse(
        'policy-unjustified-pin',
        `Overriding route ${routeId}/${phaseId} with pin ${namedLane} requires a pinReason. ${guidance}`,
      );
    }
    // R21.2 also on a card's lane fallback (route + a different lane): the
    // fallback pin still wins, but the caller learns it is at its limit.
    const overrideWarnings: SpawnRoutingWarning[] | undefined =
      ranked?.kind === 'pin-held' && ranked.reason === 'at-limit'
        ? [{ code: 'pinned-at-limit', lane: namedLane, alternative: overrideAlternative }]
        : undefined;
    return selected(pin, {
      ...ranked?.facts,
      decisionSnapshot: facts.decisionSnapshot ?? null,
      routeId, phaseId, laneId: namedLane, source: 'pin', pinOverride: true,
      model: ranked?.facts.model ?? 'lane-default',
      effort: ranked?.facts.effort ?? 'lane-default',
      decisionModel: facts.decisionModel, proposalConfidence: facts.proposalConfidence,
      calibration: context?.calibration ?? facts.calibration,
    }, overrideAlternative, 'pin', undefined, overrideWarnings);
  }

  if (policy === 'off') return result(namedLane ? 'pin' : 'native-fallback');
  if (namedLane && unverified(pin)) dropPin(namedLane);
  if (namedLane) {
    const pick = await rank({
      pin: namedLane,
      ...(spawnArgs.phase?.kind || spawnArgs.taskKind ? { phaseKind: spawnArgs.phase?.kind ?? spawnArgs.taskKind } : {}),
      ...(routingContext ? { routingContext } : {}),
    });
    const ranked = pick.kind !== 'unavailable' && pick.facts.laneId === namedLane ? pick : undefined;
    if (pick.kind === 'unavailable' && pick.cause === 'unknown-lane') {
      const installed = await checkLane(pin);
      if (unverified(pin)) return reresolve();
      if (installed === false || !deps.route.hasSpawnLane) return refuse('unknown-lane', pick.reason);
    }
    if (unverified(pin)) return reresolve();
    const alternative = heldAlternative(ranked);
    const held = ranked?.kind === 'pin-held' ? ranked : undefined;
    if (policy === 'enforce' && !reason) {
      const guidance = alternative
        ? `Ranked alternative: ${alternative.laneId}${alternative.model ? ` (${alternative.model})` : ''}.`
        : ranked ? 'No ranked alternative is available.' : 'Spawn ranking is unavailable.';
      return refuse('policy-unjustified-pin',
        verify
          ? `A user-named pin to ${namedLane} requires a pinReason. ${guidance}`
          : `A pin to ${namedLane} requires a route from ptah_route_decide or a pinReason. ${guidance}`);
    }
    const routingBypass: SpawnRoutingBypass = {
      policy, pinnedLane: namedLane, ranking: ranked ? 'ranked' : 'unavailable',
      pinHeld: !!held, reason: held?.reason ?? null, pinReason: reason, alternative,
    };
    // R21.2: pins win; the caller still learns the lane is at its limit.
    const routingWarnings: SpawnRoutingWarning[] | undefined = held?.reason === 'at-limit'
      ? [{ code: 'pinned-at-limit', lane: namedLane, alternative }]
      : undefined;
    return ranked
      ? selected(pin, { ...ranked.facts, source: 'pin' }, alternative, 'pin', routingBypass, routingWarnings)
      : result('pin', { routingBypass });
  }

  const pick = await rank({
    ...(spawnArgs.phase?.kind || spawnArgs.taskKind ? { phaseKind: spawnArgs.phase?.kind ?? spawnArgs.taskKind } : {}),
    ...(routingContext ? { routingContext } : {}),
  });
  if (pick.kind === 'unavailable') {
    if (ignoredLane || (deps.transport !== 'stdio' && deps.route.rankForSpawn)) {
      return refuse(
        'ranking-unavailable',
        `${pick.reason} Retry or call ptah_route_decide again.`,
      );
    }
    return result('native-fallback');
  }
  const selector: Selector | undefined = pick.executor.ptahCliId ? { ptahCliId: pick.executor.ptahCliId }
    : systemSelector(pick.executor.cli ?? pick.facts.laneId);
  return selector && (selector.ptahCliId ?? selector.cli) === pick.facts.laneId
    ? selected(selector, pick.facts, pick.alternative, 'ranking')
    : ignoredLane ? refuse('ranking-unavailable', 'The router did not select a lane. Call ptah_route_decide again.')
    : result('native-fallback');
}
