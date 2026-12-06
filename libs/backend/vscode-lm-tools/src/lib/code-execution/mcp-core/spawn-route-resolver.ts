import { AsyncLocalStorage } from 'node:async_hooks';
import { ROUTE_DEADLINE_MS, ROUTE_RETURN_RESERVE_MS, type RouteDecideService } from '@ptah-extension/lane-routing';
import type { TrustedSpawnRouteFacts } from '@ptah-extension/cli-agent-runtime';
import {
  modelPoolKeyForModel,
  type CliDetectionResult,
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

export interface SpawnRouteReader {
  spawnFacts: RouteDecideService['spawnFacts'];
  spawnContext: RouteDecideService['spawnContext'];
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

export const spawnRouteContext = new AsyncLocalStorage<TrustedSpawnRouting | undefined>();

export interface SpawnRouteResolverDependencies {
  readonly route: Partial<SpawnRouteReader>;
  readonly spawnLimitModel?: AgentNamespace['spawnLimitModel'];
  readonly resumeRecord?: AgentNamespace['resumeRecord'];
  readonly callerSessionId?: string;
  readonly transport?: 'http' | 'stdio';
  readonly debug?: (message: string) => void;
}

export interface SpawnRouteAudit {
  readonly policy: SpawnRoutingPolicy;
  readonly intent: 'pinned' | 'route' | 'route-plus-pin' | 'unpinned' | 'resume';
  readonly laneSelectedBy: 'route' | 'ranking' | 'pin' | 'native-fallback';
  readonly hasPinReason: boolean;
}

export interface SpawnRouteResolution {
  readonly spawnArgs: SpawnArgs;
  readonly routing?: TrustedSpawnRouting;
  readonly routingBypass?: SpawnRoutingBypass;
  /** R21.2: e.g. `pinned-at-limit` when a pin proceeds to a lane held at its limit. */
  readonly routingWarnings?: readonly SpawnRoutingWarning[];
  readonly refusal?: {
    readonly code: 'policy-unjustified-pin' | 'unknown-lane' | 'non-lane-executor';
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

export async function resolveSpawnRoute(
  input: SpawnArgs,
  deps: SpawnRouteResolverDependencies,
): Promise<SpawnRouteResolution> {
  const { pinReason, routingSource: _clientSource, ...spawnArgs } = AgentSpawnArgsSchema.parse(input);
  const reason = pinReason ?? null;
  let policy: SpawnRoutingPolicy = 'advise';
  try {
    const setting = deps.route.readSpawnRoutingPolicy?.();
    if (setting === 'off' || setting === 'enforce') policy = setting;
  } catch {
    deps.debug?.('Spawn routing policy read failed. Using advise.');
  }
  const namedLane = spawnArgs.ptahCliId ?? spawnArgs.cli;
  const pin = { cli: spawnArgs.ptahCliId ? undefined : spawnArgs.cli, ptahCliId: spawnArgs.ptahCliId };
  const intent = spawnArgs.resume_session_id ? 'resume'
    : spawnArgs.route ? (namedLane ? 'route-plus-pin' : 'route')
    : namedLane ? 'pinned' : 'unpinned';
  const result = (
    laneSelectedBy: SpawnRouteAudit['laneSelectedBy'],
    values: Partial<Omit<SpawnRouteResolution, 'audit'>> = {},
  ): SpawnRouteResolution => ({
    spawnArgs,
    ...values,
    audit: { policy, intent, laneSelectedBy, hasPinReason: reason !== null },
  });
  const refuse = (code: NonNullable<SpawnRouteResolution['refusal']>['code'], message: string) =>
    result(namedLane ? 'pin' : 'route', { refusal: { code, message } });

  const selected = (
    selector: Selector,
    facts: TrustedSpawnRouteFacts,
    alternative: SpawnRoutingSummary['alternative'],
    selectedBy: SpawnRouteAudit['laneSelectedBy'],
    routingBypass?: SpawnRoutingBypass,
    routingWarnings?: readonly SpawnRoutingWarning[],
  ) => result(selectedBy, {
    spawnArgs: {
      ...spawnArgs, cli: selector.cli, ptahCliId: selector.ptahCliId,
      route: { routeId: facts.routeId, phaseId: facts.phaseId },
      routingSource: facts.source,
    },
    routing: { facts: { ...facts, spawnRoutingPolicy: policy }, alternative },
    ...(routingBypass && { routingBypass }),
    ...(routingWarnings && { routingWarnings }),
  });

  let readyRows: readonly CliDetectionResult[] | undefined;
  const rank = (
    args: Omit<RankInput, 'task' | 'callerSessionId' | 'deadlineAtMs' | 'requestModel'>,
    selector: Selector = pin,
  ) => {
    if (policy === 'off') return Promise.resolve<RankResult>(NO_RANKING);
    const rankForSpawn = deps.route.rankForSpawn;
    if (!rankForSpawn) return Promise.resolve<RankResult>(NO_RANKING);
    const budget = ROUTE_DEADLINE_MS['gate-0.1'];
    const deadlineAtMs = performance.now() + budget;
    return withinBudget<RankResult>((signal) => {
      const requestModel = args.pin
        ? deps.spawnLimitModel
          ? deps.spawnLimitModel({ ...spawnArgs, ...selector })
          : spawnArgs.model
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
      const provider = readyRows?.find((row) => row.ptahCliId === namedLane)?.providerId ?? facts.laneId;
      const pinnedPool = modelPoolKeyForModel(provider, facts.model);
      const alternativePool = modelPoolKeyForModel(provider, alternative.model);
      if (!pinnedPool || !alternativePool || pinnedPool === alternativePool) return null;
    }
    return { ...alternative, model: alternative.model ?? 'lane-default', effort: alternative.effort ?? 'lane-default' };
  };

  if (deps.transport === 'stdio' && policy === 'off') {
    const route = spawnArgs.route;
    const facts = route && namedLane && deps.route.spawnFacts?.(route.routeId, route.phaseId);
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
      if (selector && facts?.laneId === laneId && deps.route.spawnFacts?.(facts.routeId, facts.phaseId)) {
        const { pinOverride: _pastOverride, ...resumedFacts }: TrustedSpawnRouteFacts = facts;
        return selected(selector, resumedFacts, null, 'route');
      }
      if (!selector) return result('native-fallback');
      const pick = await rank({ pin: laneId, sourceOverride: facts?.source ?? 'pin', calibration: facts?.calibration ?? null }, selector);
      if (pick.kind !== 'unavailable' && pick.facts.laneId === laneId) {
        return selected(selector, pick.facts, pick.alternative, 'pin');
      }
      return result('native-fallback', { spawnArgs: { ...spawnArgs, cli: selector.cli,
        ptahCliId: selector.ptahCliId, route: undefined } });
    }
    if (deps.transport === 'stdio') {
      return result('native-fallback', { spawnArgs: { ...spawnArgs, route: undefined } });
    }
    if (!deps.route.rankForSpawn) return result('native-fallback');
    if (!namedLane) {
      throw new Error(`No resume record for ${spawnArgs.resume_session_id}; name a CLI lane.`);
    }
    if (!spawnArgs.route) return result('native-fallback');
  }

  if (spawnArgs.route) {
    const { routeId, phaseId } = spawnArgs.route;
    if (!deps.route.spawnFacts) throw new Error('Spawn routing is unavailable in this host.');
    const facts = deps.route.spawnFacts(routeId, phaseId);
    if (!facts || facts.routeId !== routeId || facts.phaseId !== phaseId) {
      throw new Error(`Unknown or expired route ${routeId}/${phaseId}; call ptah_route_decide again or spawn without route.`);
    }
    const context = deps.route.spawnContext?.(routeId, phaseId);
    if (!namedLane || namedLane === facts.laneId) {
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
      const selector: Selector | undefined = executor?.selector ?? (namedLane ? pin : systemSelector(facts.laneId)) ??
        (policy !== 'off' && await checkLane({ ptahCliId: facts.laneId })
          ? { ptahCliId: facts.laneId } : undefined);
      if (!selector || (selector.ptahCliId ?? selector.cli) !== facts.laneId) {
        return refuse('non-lane-executor', `Route phase ${phaseId} has no verified lane selector. Choose an installed lane explicitly.`);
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
      if (pick.kind === 'unavailable' && pick.cause === 'unknown-lane' &&
        (installed === false || !deps.route.hasSpawnLane)) return refuse('unknown-lane', pick.reason);
    }
    const overrideAlternative = heldAlternative(ranked);
    // R21.2 also on a card's lane fallback (route + a different lane): the
    // fallback pin still wins, but the caller learns it is at its limit.
    const overrideWarnings: SpawnRoutingWarning[] | undefined =
      ranked?.kind === 'pin-held' && ranked.reason === 'at-limit'
        ? [{ code: 'pinned-at-limit', lane: namedLane, alternative: overrideAlternative }]
        : undefined;
    return selected(pin, {
      ...ranked?.facts,
      routeId, phaseId, laneId: namedLane, source: 'pin', pinOverride: true,
      model: ranked?.facts.model ?? 'lane-default',
      effort: ranked?.facts.effort ?? 'lane-default',
      decisionModel: facts.decisionModel, proposalConfidence: facts.proposalConfidence,
      calibration: context?.calibration ?? facts.calibration,
    }, overrideAlternative, 'pin', undefined, overrideWarnings);
  }

  if (policy === 'off') return result(namedLane ? 'pin' : 'native-fallback');
  if (namedLane) {
    const pick = await rank({ pin: namedLane });
    const ranked = pick.kind !== 'unavailable' && pick.facts.laneId === namedLane ? pick : undefined;
    if (pick.kind === 'unavailable' && pick.cause === 'unknown-lane') {
      const installed = await checkLane(pin);
      if (installed === false || !deps.route.hasSpawnLane) return refuse('unknown-lane', pick.reason);
    }
    const alternative = heldAlternative(ranked);
    const held = ranked?.kind === 'pin-held' ? ranked : undefined;
    if (policy === 'enforce' && !reason) {
      const guidance = alternative
        ? `Ranked alternative: ${alternative.laneId}${alternative.model ? ` (${alternative.model})` : ''}.`
        : ranked ? 'No ranked alternative is available.' : 'Spawn ranking is unavailable.';
      return refuse('policy-unjustified-pin',
        `A pin to ${namedLane} requires a route from ptah_route_decide or a pinReason. ${guidance}`);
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

  const pick = await rank({ phaseKind: spawnArgs.phase?.kind ?? spawnArgs.taskKind ?? 'implement' });
  if (pick.kind === 'unavailable') {
    if (deps.transport !== 'stdio' && deps.route.rankForSpawn) throw new Error(pick.reason);
    return result('native-fallback');
  }
  const selector: Selector | undefined = pick.executor.ptahCliId ? { ptahCliId: pick.executor.ptahCliId }
    : systemSelector(pick.executor.cli ?? pick.facts.laneId);
  return selector && (selector.ptahCliId ?? selector.cli) === pick.facts.laneId
    ? selected(selector, pick.facts, pick.alternative, 'ranking')
    : result('native-fallback');
}
