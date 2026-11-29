import { AsyncLocalStorage } from 'node:async_hooks';
import type { RouteDecideService } from '@ptah-extension/lane-routing';
import type { RouteSpawnFacts, SpawnRoutingSummary } from '@ptah-extension/shared';
import type { AgentNamespace } from '../types';
import { AgentSpawnArgsSchema } from './agent-spawn-args.schema';

type SpawnArgs = ReturnType<typeof AgentSpawnArgsSchema.parse>;
type RankInput = Parameters<RouteDecideService['rankForSpawn']>[0];

export interface SpawnRouteReader {
  spawnFacts: RouteDecideService['spawnFacts'];
  rankForSpawn(input: RankInput): ReturnType<RouteDecideService['rankForSpawn']>;
}

export const spawnRouteContext = new AsyncLocalStorage<SpawnRoutingSummary | undefined>();

interface ResolverDependencies {
  readonly route: Partial<SpawnRouteReader>;
  readonly resumeRecord?: AgentNamespace['resumeRecord'];
  readonly callerSessionId?: string;
}

export async function resolveSpawnRoute(
  input: SpawnArgs,
  deps: ResolverDependencies,
): Promise<{ spawnArgs: SpawnArgs; routing?: SpawnRoutingSummary }> {
  const rankForSpawn = deps.route.rankForSpawn;
  if (!rankForSpawn) return { spawnArgs: input };
  const namedLane = input.ptahCliId ?? input.cli;
  const resolve = (laneId: string, routing: SpawnRoutingSummary, ptahCliId?: string) => {
    const cli = AgentSpawnArgsSchema.shape.cli.safeParse(laneId);
    return {
      spawnArgs: {
        ...input,
        cli: ptahCliId === undefined && cli.success ? cli.data : undefined,
        ptahCliId: ptahCliId ?? (cli.success ? undefined : laneId),
        route: { routeId: routing.facts.routeId, phaseId: routing.facts.phaseId },
        routingSource: routing.facts.source,
      },
      routing,
    };
  };
  const readFacts = (route: NonNullable<SpawnArgs['route']>) => {
    if (!deps.route.spawnFacts) throw new Error('Spawn routing is unavailable in this host.');
    return deps.route.spawnFacts(route.routeId, route.phaseId);
  };
  const rank = async (args: Omit<RankInput, 'task' | 'callerSessionId'>, ptahCliId?: string) => {
    const pick = await rankForSpawn.call(deps.route, {
      ...args, task: input.task, callerSessionId: deps.callerSessionId,
    });
    if (pick.kind === 'unavailable') throw new Error(pick.reason);
    return resolve(args.pin ?? pick.facts.laneId, {
      facts: pick.facts, alternative: pick.alternative,
    }, ptahCliId ?? pick.executor.ptahCliId);
  };

  if (input.resume_session_id) {
    const record = await deps.resumeRecord?.(input.resume_session_id);
    if (record) {
      const lane = record.ptahCliId ?? record.cli;
      const facts = record.routeFacts;
      if (facts && readFacts(facts)) {
        return resolve(lane, { facts, alternative: null }, record.ptahCliId);
      }
      return rank({
        pin: lane, sourceOverride: facts?.source ?? 'pin', calibration: facts?.calibration ?? null,
      }, record.ptahCliId);
    }
    if (!namedLane) throw new Error(`No resume record for ${input.resume_session_id}; name a CLI lane.`);
  }
  let calibration: RouteSpawnFacts['calibration'] = null;
  if (input.route) {
    const facts = readFacts(input.route);
    if (!facts) throw new Error(
      `Unknown or expired route ${input.route.routeId}/${input.route.phaseId}; call ptah_route_decide again or spawn without route.`,
    );
    if (!namedLane || namedLane === facts.laneId) {
      return resolve(facts.laneId, { facts, alternative: null }, input.ptahCliId);
    }
    calibration = facts.calibration ?? null;
  }
  if (namedLane) return rank({ pin: namedLane, calibration }, input.ptahCliId);
  return rank({ phaseKind: input.phase?.kind ?? input.taskKind ?? 'implement', calibration: null });
}
