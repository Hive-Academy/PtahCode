import 'reflect-metadata';
import type { RouteSpawnFacts, SpawnRoutingPolicy } from '@ptah-extension/shared';
import { ROUTE_DEADLINE_MS, ROUTE_RETURN_RESERVE_MS } from '@ptah-extension/lane-routing';
import { resolveSpawnRoute, type SpawnRouteReader } from './spawn-route-resolver';

const route = { routeId: 'stored', phaseId: 'review' };
const recorded: RouteSpawnFacts = {
  ...route, laneId: 'claude', source: 'model', model: 'claude-model', effort: 'high',
  decisionModel: null, proposalConfidence: null,
};
const alternative = { laneId: 'cursor', model: 'gpt-5', effort: 'high', total: 75 };
const unavailable = { kind: 'unavailable', cause: 'no-ranking', reason: 'no eligible lane' } as const;

function ports(policy: SpawnRoutingPolicy = 'advise') {
  const rankForSpawn = jest.fn<
    ReturnType<SpawnRouteReader['rankForSpawn']>, Parameters<SpawnRouteReader['rankForSpawn']>
  >(async ({ pin }) => {
    const pick = {
      facts: { ...recorded, routeId: 'ranked', phaseId: 'spawn', laneId: pin ?? 'codex',
        source: pin ? 'pin' as const : 'ranking' as const, model: 'ranked-model' },
      executor: { cli: pin ?? 'codex' },
      alternative,
    };
    return pin ? { ...pick, kind: 'pin-held', reason: 'at-limit' } : { ...pick, kind: 'chosen' };
  });
  const spawnContext = jest.fn<ReturnType<SpawnRouteReader['spawnContext']>, []>(() => ({
    phaseKind: 'review',
    executor: { kind: 'lane', selector: { cli: 'claude' } },
    earlierAuthors: [{ phaseId: 'author', kind: 'implement', family: 'claude' }],
    calibration: null,
  }));
  return {
    route: {
      rankForSpawn, spawnContext,
      spawnFacts: jest.fn((): RouteSpawnFacts | null => recorded),
      readSpawnRoutingPolicy: jest.fn(() => policy),
    },
    resumeRecord: async () => ({ cli: 'claude' as const, routeFacts: recorded }),
    callerSessionId: 'caller',
  };
}

describe.each(['off', 'advise', 'enforce'] as const)('spawn policy %s', (policy) => {
  it.each([
    ['pinned', { cli: 'codex' }],
    ['route', { route }],
    ['route-plus-pin', { route, cli: 'codex' }],
    ['unpinned', {}],
    ['resume', { resume_session_id: 'previous' }],
  ] as const)('resolves %s intent and snapshots the policy', async (intent, args) => {
    const deps = ports(policy);
    const result = await resolveSpawnRoute({ task: 'work', ...args }, deps);
    expect(result.audit).toMatchObject({ policy, intent, hasPinReason: false });
    expect(deps.route.readSpawnRoutingPolicy).toHaveBeenCalledTimes(1);
    if (policy === 'off' || intent === 'route' || intent === 'resume') {
      expect(deps.route.rankForSpawn).not.toHaveBeenCalled();
    }
    if (policy === 'off' || intent !== 'pinned') expect(result.routingBypass).toBeUndefined();
    if (intent === 'pinned' && policy === 'enforce') {
      expect(result.refusal).toEqual({
        code: 'policy-unjustified-pin', message: expect.stringContaining('cursor (gpt-5)'),
      });
    } else {
      expect(result.refusal).toBeUndefined();
    }
    if (intent === 'pinned' && policy === 'advise') {
      expect(result.routingBypass).toMatchObject({ pinHeld: true, reason: 'at-limit', alternative });
    }
  });
});

it('preserves original IDs and ranks an override with the recorded review context (14/15)', async () => {
  const deps = ports();
  const result = await resolveSpawnRoute({ task: 'work', route, cli: 'codex', model: 'request', effort: 'low' }, deps);
  expect(deps.route.rankForSpawn.mock.calls[0][0]).toMatchObject({
    phaseId: 'review', phaseKind: 'review', pin: 'codex', earlierAuthors: [{ phaseId: 'author', kind: 'implement', family: 'claude' }],
    callerSessionId: 'caller', deadlineAtMs: expect.any(Number),
  });
  expect(result.spawnArgs).toMatchObject({ route, cli: 'codex', model: 'request', effort: 'low', routingSource: 'pin' });
  expect(result.routing?.facts).toMatchObject({
    ...route, laneId: 'codex', model: 'ranked-model', source: 'pin', pinOverride: true,
  });
});

it('refuses a route-only subagent and preserves its explicit lane override (34)', async () => {
  const deps = ports();
  deps.route.spawnFacts.mockReturnValue({ ...recorded, laneId: 'subagent:architecture' });
  deps.route.spawnContext.mockReturnValue({
    phaseKind: 'review', executor: { kind: 'subagent', selector: { role: 'architecture' } },
    earlierAuthors: [], calibration: null,
  });
  const result = await resolveSpawnRoute({ task: 'work', route }, deps);
  expect(result.refusal).toEqual({
    code: 'non-lane-executor',
    message: 'Route phase review selects subagent role architecture. Use the Agent tool with that role.',
  });
  const override = await resolveSpawnRoute({ task: 'work', route, cli: 'codex' }, deps);
  expect(override.routing?.facts).toMatchObject({ ...route, laneId: 'codex', pinOverride: true });
});

it.each([unavailable, { ...unavailable, cause: 'unknown-lane' } as const])(
  'keeps an installed override without an alternative when discovery reports $cause (35)', async (pick) => {
    const deps = ports();
    deps.route.rankForSpawn.mockResolvedValue(pick);
    const hasSpawnLane = jest.fn(async () => true);
    const result = await resolveSpawnRoute({ task: 'work', route, cli: 'kimi' }, {
      ...deps, route: { ...deps.route, hasSpawnLane },
    });
    expect(hasSpawnLane).toHaveBeenCalledWith({ cli: 'kimi' }, expect.any(AbortSignal));
    expect(result.refusal).toBeUndefined();
    expect(result.routing).toMatchObject({
      facts: { ...route, laneId: 'kimi', source: 'pin', model: 'lane-default', pinOverride: true },
      alternative: null,
    });
  },
);

it('enforces before admission even with force, and echoes only the trimmed reason on success', async () => {
  const deps = ports('enforce');
  const forced = { task: 'work', cli: 'codex', force: true } as const;
  expect((await resolveSpawnRoute(forced, deps)).refusal?.code).toBe('policy-unjustified-pin');
  const result = await resolveSpawnRoute({ ...forced, pinReason: '  required  ' }, deps);
  expect(result.refusal).toBeUndefined();
  expect(result.spawnArgs).not.toHaveProperty('pinReason');
  expect(result.routingBypass?.pinReason).toBe('required');
});

it('preserves authoritative unknown-lane even when justified', async () => {
  const deps = ports('enforce');
  deps.route.rankForSpawn.mockResolvedValue({ ...unavailable, cause: 'unknown-lane', reason: 'Unknown lane' });
  const result = await resolveSpawnRoute({ task: 'work', ptahCliId: 'absent', pinReason: 'intentional' }, deps);
  expect(result.refusal).toEqual({ code: 'unknown-lane', message: 'Unknown lane' });
});

it.each(['missing', 'unavailable', 'throw', 'timeout'] as const)('degrades a %s ranker', async (mode) => {
  jest.useFakeTimers();
  try {
    const deps = ports();
    if (mode === 'unavailable') deps.route.rankForSpawn.mockResolvedValue(unavailable);
    if (mode === 'throw') deps.route.rankForSpawn.mockRejectedValue(new Error('failure'));
    let rejectLate: (reason: Error) => void = () => undefined;
    if (mode === 'timeout') deps.route.rankForSpawn.mockImplementation(() => new Promise((_, reject) => {
      rejectLate = reject;
    }));
    const settled = resolveSpawnRoute({ task: 'work', cli: 'codex' }, mode === 'missing' ? { route: {} } : deps);
    if (mode === 'timeout') await jest.advanceTimersByTimeAsync(ROUTE_DEADLINE_MS['gate-0.1'] + ROUTE_RETURN_RESERVE_MS);
    const result = await settled;
    rejectLate(new Error('late'));
    expect(result.routing).toBeUndefined();
    expect(result.routingBypass).toMatchObject({ ranking: 'unavailable', pinHeld: false, reason: null, alternative: null });
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

it('reports unavailable ranking to enforce, and keeps unpinned stdio native', async () => {
  const deps = ports('enforce');
  deps.route.rankForSpawn.mockResolvedValue(unavailable);
  const result = await resolveSpawnRoute({ task: 'work', cli: 'codex' }, deps);
  expect(result.refusal?.message).toContain('Spawn ranking is unavailable.');
  await expect(resolveSpawnRoute({ task: 'work' }, deps)).rejects.toThrow('no eligible lane');
  await expect(resolveSpawnRoute({ task: 'work' }, { ...deps, transport: 'stdio' }))
    .resolves.toMatchObject({ audit: { laneSelectedBy: 'native-fallback' } });
});

it('holds a pin for a ranked sibling model in the same lane (I6)', async () => {
  const deps = ports();
  const sibling = { laneId: 'antigravity', model: 'gemini-3-pro', effort: 'high', total: 70 };
  deps.route.rankForSpawn.mockImplementation(async ({ requestModel }) => ({
    kind: 'pin-held', reason: 'at-limit',
    facts: { ...recorded, laneId: 'antigravity', source: 'pin', model: requestModel ?? 'lane-default' },
    executor: { cli: 'antigravity' }, alternative: sibling,
  }));
  const result = await resolveSpawnRoute({
    task: 'work', cli: 'antigravity', force: true, model: 'model-alias',
  }, { ...deps, spawnLimitModel: () => 'claude-opus-4' });
  expect(result.spawnArgs.model).toBe('model-alias');
  expect(deps.route.rankForSpawn).toHaveBeenCalledWith(
    expect.objectContaining({ requestModel: 'claude-opus-4' }), expect.any(Function),
  );
  expect(result.routingBypass).toMatchObject({ pinHeld: true, alternative: sibling });
  const samePool = await resolveSpawnRoute({ task: 'work', cli: 'antigravity', model: 'gemini-2.5-pro' }, deps);
  expect(samePool.routingBypass).toMatchObject({ pinHeld: true, reason: 'at-limit', alternative: null });
});

it('logs policy read failure without the exception or reason and discards client attribution', async () => {
  const debug = jest.fn();
  const result = await resolveSpawnRoute({ task: 'work', routingSource: 'model' }, {
    route: { readSpawnRoutingPolicy: () => { throw new Error('secret'); } }, debug,
  });
  expect(debug).toHaveBeenCalledWith('Spawn routing policy read failed. Using advise.');
  expect(result.audit.policy).toBe('advise');
  expect(result.spawnArgs).not.toHaveProperty('routingSource');
  expect(result.routing).toBeUndefined();
});

it('passes through an unnamed HTTP resume when the host has no ranker', async () => {
  const input = { task: 'resume', resume_session_id: 'missing' };
  await expect(resolveSpawnRoute(input, {
    route: {}, transport: 'http', resumeRecord: jest.fn().mockResolvedValue(undefined),
  })).resolves.toMatchObject({ spawnArgs: input, audit: { laneSelectedBy: 'native-fallback' } });
});

it('preserves expired route and unnamed resume errors', async () => {
  const deps = ports();
  deps.route.spawnFacts.mockReturnValue(null);
  await expect(resolveSpawnRoute({ task: 'work', route }, deps)).rejects.toThrow('Unknown or expired route stored/review');
  await expect(resolveSpawnRoute({ task: 'work', resume_session_id: 'missing' }, { route: deps.route }))
    .rejects.toThrow('No resume record for missing');
});

it('keeps off-mode stdio native and stamps off on a matching legacy route', async () => {
  const deps = ports('off');
  const stdio = { ...deps, transport: 'stdio' } as const;
  const unpinned = await resolveSpawnRoute({ task: 'work', route }, stdio);
  expect(unpinned.audit.laneSelectedBy).toBe('native-fallback');
  expect(unpinned.spawnArgs.cli).toBeUndefined();
  expect(unpinned.routing).toBeUndefined();
  const named = await resolveSpawnRoute({ task: 'work', route, cli: 'claude' }, stdio);
  expect(named.routing?.facts).toMatchObject({ laneId: 'claude', spawnRoutingPolicy: 'off' });
  expect(deps.route.rankForSpawn).not.toHaveBeenCalled();
});
