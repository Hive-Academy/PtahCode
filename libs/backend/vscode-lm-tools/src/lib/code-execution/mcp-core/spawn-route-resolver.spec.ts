import type { RouteSpawnFacts } from '@ptah-extension/shared';
import { spawnRequestTarget } from './agent-limit.formatter';
import { evaluateSpawnLimitGate } from './agent-spawn-limit-gate';
import { resolveSpawnRoute, type SpawnRouteReader } from './spawn-route-resolver';

const calibration = {
  taskType: null, depth: null, proposalTaskType: null, proposalDepth: null, proposalConfidence: null,
};
const recorded: RouteSpawnFacts = {
  routeId: 'stored', phaseId: 'p1', laneId: 'custom-cli', source: 'model',
  model: 'saved-model', effort: 'medium', decisionModel: null, proposalConfidence: null, calibration,
};
const ref = { routeId: recorded.routeId, phaseId: recorded.phaseId };

function ports(held = false) {
  const rankForSpawn = jest.fn<ReturnType<SpawnRouteReader['rankForSpawn']>, Parameters<SpawnRouteReader['rankForSpawn']>>(
    async (input) => {
      const laneId = input.pin ?? 'codex';
      const facts: RouteSpawnFacts = {
        ...recorded, routeId: 'new', phaseId: 'spawn', laneId,
        source: input.sourceOverride ?? (input.pin ? 'pin' : 'ranking'), calibration: input.calibration,
      };
      const pick = { facts, executor: laneId === 'codex' ? { cli: laneId } : { ptahCliId: laneId },
        alternative: { laneId: 'cursor', total: 75 } };
      return held ? { kind: 'pin-held', reason: 'at-limit', ...pick } : { kind: 'chosen', ...pick };
    },
  );
  return { route: { rankForSpawn, spawnFacts: jest.fn((): RouteSpawnFacts | null => recorded) },
    callerSessionId: 'caller' };
}

describe('resolveSpawnRoute', () => {
  it('passes the original arguments through without routing when the host has no ranker', async () => {
    const deps = { route: { spawnFacts: jest.fn() }, resumeRecord: jest.fn() };
    for (const args of [{ task: 'implement' }, {
      task: 'resume', resume_session_id: 'session', route: ref, ptahCliId: 'custom-cli', force: true,
    }]) {
      const result = await resolveSpawnRoute(args, deps);
      expect(result.spawnArgs).toBe(args);
      expect(result.routing).toBeUndefined();
    }
    expect(deps.route.spawnFacts).not.toHaveBeenCalled();
    expect(deps.resumeRecord).not.toHaveBeenCalled();
  });
  it('selects the ranked lane and preserves caller model settings and host source', async () => {
    const deps = ports();
    const result = await resolveSpawnRoute({
      task: 'implement', model: 'caller-model', modelTier: 'opus', effort: 'high', routingSource: 'model',
    }, deps);
    expect(deps.route.rankForSpawn).toHaveBeenCalledWith({
      task: 'implement', phaseKind: 'implement', callerSessionId: 'caller',
    });
    expect(deps.route.rankForSpawn.mock.calls[0][0]).not.toHaveProperty('calibration');
    expect(result.spawnArgs).toMatchObject({
      cli: 'codex', model: 'caller-model', modelTier: 'opus', effort: 'high', routingSource: 'ranking',
    });
  });

  it.each([undefined, recorded.laneId])('uses recorded facts for route and matching lane %s', async (ptahCliId) => {
    const deps = ports();
    const result = await resolveSpawnRoute({ task: 'work', route: ref, ptahCliId }, deps);
    expect(result.spawnArgs.ptahCliId).toBe(recorded.laneId);
    expect(result.routing?.facts).toBe(recorded);
    expect(deps.route.rankForSpawn).not.toHaveBeenCalled();
  });

  it('pins a mismatched lane with the route calibration', async () => {
    const deps = ports();
    const result = await resolveSpawnRoute({ task: 'work', route: ref, cli: 'codex' }, deps);
    expect(deps.route.rankForSpawn).toHaveBeenCalledWith({
      task: 'work', pin: 'codex', callerSessionId: 'caller', calibration,
    });
    expect(result.spawnArgs).toMatchObject({ cli: 'codex', routingSource: 'pin', route: { routeId: 'new' } });
  });

  it('rejects an expired route before ranking or spawning', async () => {
    const deps = ports();
    deps.route.spawnFacts.mockReturnValue(null);
    const spawn = jest.fn();
    await expect(resolveSpawnRoute({ task: 'work', route: ref }, deps).then(spawn)).rejects.toThrow(
      'Unknown or expired route stored/p1; call ptah_route_decide again or spawn without route.',
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each([{ cli: 'codex' } as const, { ptahCliId: 'custom-cli' }])('keeps pin %o', async (pin) => {
    const deps = ports();
    const result = await resolveSpawnRoute({ task: 'work', ...pin }, deps);
    expect(deps.route.rankForSpawn.mock.calls[0][0]).not.toHaveProperty('calibration');
    expect(result.spawnArgs).toMatchObject({ ...pin, routingSource: 'pin' });
    expect(result.routing?.alternative).toEqual({ laneId: 'cursor', total: 75 });
  });

  it.each([false, true])('gates the held pin with force=%s', async (force) => {
    const { spawnArgs } = await resolveSpawnRoute({ task: 'work', cli: 'codex', force }, ports(true));
    const spawn = jest.fn();
    const now = Date.now();
    const gate = await evaluateSpawnLimitGate(spawnRequestTarget(spawnArgs), spawnArgs.force, async () => [{
      row: { cli: 'codex', installed: true, messagingMode: 'queue' }, lookup: 'ok',
      state: { state: 'at-limit', reasons: [], windows: [] },
      snapshot: {
        owner: { key: 'codex', providerId: 'codex', identityKind: 'account', label: 'codex' },
        status: 'available', readAt: now, windowSetEstablished: true, windows: [], ownerEvidence: [],
        cooldown: { observedAt: now, until: now + 60_000 },
      },
    }]);
    if (!gate.refusal) spawn(spawnArgs.cli);
    if (force) expect(spawn).toHaveBeenCalledWith('codex');
    else expect(spawn).not.toHaveBeenCalled();
    expect(gate.forced).toBe(force);
  });

  it.each([true, false])('resumes the stored lane with live route=%s', async (live) => {
    const deps = ports();
    if (!live) deps.route.spawnFacts.mockReturnValue(null);
    const result = await resolveSpawnRoute({ task: 'resume', resume_session_id: 'previous', cli: 'cursor' }, {
      ...deps, resumeRecord: async () => ({ cli: 'ptah-cli', ptahCliId: recorded.laneId, routeFacts: recorded }),
    });
    expect(result.spawnArgs.ptahCliId).toBe(recorded.laneId);
    expect(result.routing?.facts.calibration).toEqual(calibration);
    if (live) expect(deps.route.rankForSpawn).not.toHaveBeenCalled();
    else expect(deps.route.rankForSpawn).toHaveBeenCalledWith({
      task: 'resume', pin: recorded.laneId, sourceOverride: 'model', callerSessionId: 'caller', calibration,
    });
  });

  it('rejects an unnamed resume without a record port', async () => {
    await expect(resolveSpawnRoute({ task: 'resume', resume_session_id: 'absent' }, ports()))
      .rejects.toThrow('No resume record for absent');
  });

  it('surfaces an unavailable ranking reason', async () => {
    const deps = ports();
    deps.route.rankForSpawn.mockResolvedValue({ kind: 'unavailable', cause: 'no-ranking', reason: 'no eligible lane' });
    await expect(resolveSpawnRoute({ task: 'work' }, deps)).rejects.toThrow('no eligible lane');
  });
});
