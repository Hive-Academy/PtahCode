import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import { AgentToolDispatcher } from '../mcp-stdio/agent-tool.dispatcher';
import type { PtahAPI } from '../types';
import type { RouteSpawnFacts, SpawnRoutingPolicy } from '@ptah-extension/shared';
import {
  DecisionGuard, DecisionModelConfig, RouteDecideService, UserLanePinRegistry,
  gatePinAttestationKey, userLaneInventory, ROUTE_DEADLINE_MS, ROUTE_RETURN_RESERVE_MS,
  type RouteCandidateSource,
} from '@ptah-extension/lane-routing';
import { createMockSecretStorage, createMockStateStorage, createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type { BriefCard, SpawnDo } from '@ptah-extension/lane-routing';
import { referenceRouteBrief } from '@ptah-extension/lane-routing/testing';
import { AgentSpawnArgsSchema } from './agent-spawn-args.schema';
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

it('only lifts a route exclusion for an explicit model pin with a reason', async () => {
  const deps = ports('enforce');
  const model = 'gemini-4-hydrogen-low';
  deps.route.spawnFacts.mockReturnValue({
    ...recorded, laneId: 'antigravity', model: 'lane-default', belowFloorModel: model,
  });
  deps.route.spawnContext.mockReturnValue({
    phaseKind: 'review', earlierAuthors: [], calibration: null,
    executor: { kind: 'lane', selector: { cli: 'antigravity' } },
  });
  const args = { task: 'work', route, cli: 'antigravity', model } as const;
  expect((await resolveSpawnRoute(args, deps)).routing?.facts.belowFloorModel).toBe(model);
  const pinned = await resolveSpawnRoute({ ...args, pinReason: 'user requested this model' }, deps);
  expect(pinned.spawnArgs?.model).toBe(model);
  expect(pinned.routing?.facts.belowFloorModel).toBeUndefined();
});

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
    if ((intent === 'pinned' || intent === 'route-plus-pin') && policy === 'enforce') {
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

  const limited = await resolveSpawnRoute(
    { task: 'work', ptahCliId: 'absent', pinReason: 'intentional' },
    { ...deps, limitedByChild: true },
  );
  expect(limited.refusal).toEqual({
    code: 'unknown-lane',
    message: '[limited-child-lane-refused] Unknown lane',
  });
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
    const settled = resolveSpawnRoute(
      { task: 'work', cli: 'codex' },
      mode === 'missing' ? { route: { readSpawnRoutingPolicy: () => 'advise' } } : deps,
    );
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

it('reports unavailable ranking to enforce with coded refusal on HTTP, and keeps unpinned stdio native (M4)', async () => {
  const deps = ports('enforce');
  deps.route.rankForSpawn.mockResolvedValue(unavailable);
  const result = await resolveSpawnRoute({ task: 'work', cli: 'codex' }, deps);
  expect(result.refusal?.message).toContain('Spawn ranking is unavailable.');
  const unpinnedHttp = await resolveSpawnRoute({ task: 'work' }, deps);
  expect(unpinnedHttp.refusal).toEqual({
    code: 'ranking-unavailable',
    message: 'no eligible lane Retry or call ptah_route_decide again.',
  });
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
  expect(debug).toHaveBeenCalledWith('Spawn routing policy read failed. Using enforce.');
  expect(result.audit.policy).toBe('enforce');
  expect(result.spawnArgs).not.toHaveProperty('routingSource');
  expect(result.routing).toBeUndefined();
});

it.each(['http', 'stdio'] as const)('replays the actual model on a %s resume with an excluded default', async (transport) => {
  const routeFacts = {
    ...recorded, laneId: 'antigravity', model: 'lane-default', belowFloorModel: 'gemini-4-hydrogen-low',
  };
  const model = 'gemini-4-hydrogen-high';
  const deps = {
    ...ports('enforce'), transport,
    resumeRecord: async () => ({ cli: 'antigravity' as const, model, routeFacts }),
  };
  deps.route.spawnFacts.mockReturnValue(routeFacts);
  const args = { task: 'continue', resume_session_id: 'previous' };
  const resumed = await resolveSpawnRoute(args, deps);
  expect(resumed.spawnArgs).toMatchObject({ cli: 'antigravity', model });
  expect(resumed.routing?.facts).toMatchObject(routeFacts);

  const override = await resolveSpawnRoute({ ...args, model: routeFacts.belowFloorModel }, deps);
  expect(override.spawnArgs.model).toBe(routeFacts.belowFloorModel);
  expect(override.routing?.facts.belowFloorModel).toBe(routeFacts.belowFloorModel);
});

it.each(['http', 'stdio'] as const)('retains the model and exclusion after %s route eviction', async transport => {
  const routeFacts = { ...recorded, model: 'lane-default', belowFloorModel: 'low' };
  const deps = {
    ...ports('enforce'), transport,
    resumeRecord: async () => ({ cli: 'claude' as const, model: 'high', routeFacts }),
  };
  deps.route.spawnFacts.mockReturnValue(null);
  const args = { task: 'continue', resume_session_id: 'previous' };
  const replay = await resolveSpawnRoute(args, deps);
  expect(replay.spawnArgs).toMatchObject({ cli: 'claude', model: 'high' });
  expect(replay.routing?.facts).toMatchObject({ ...routeFacts, spawnRoutingPolicy: 'enforce' });
  const override = await resolveSpawnRoute({ ...args, model: 'low' }, deps);
  expect(override.spawnArgs.model).toBe('low');
  expect(override.routing?.facts.belowFloorModel).toBe('low');
  const noModel = await resolveSpawnRoute(args, {
    ...deps, route: { ...deps.route, routeOwnership: () => 'expired-own' },
    resumeRecord: async () => ({ cli: 'claude', routeFacts }),
  });
  expect(noModel.spawnArgs.model).toBeUndefined();
  expect(noModel.routing?.facts.belowFloorModel).toBe('low');
  expect(deps.route.rankForSpawn).not.toHaveBeenCalled();
});

it.each(['foreign', 'active-phase-missing'] as const)('does not replay a %s resume route as evicted', async ownership => {
  const deps = ports('enforce');
  deps.route.spawnFacts.mockReturnValue(null);
  const routeFacts = { ...recorded, model: 'lane-default', belowFloorModel: 'low' };
  const result = await resolveSpawnRoute({ task: 'continue', resume_session_id: 'previous' }, {
    ...deps, route: { ...deps.route, routeOwnership: () => ownership },
    resumeRecord: async () => ({ cli: 'claude', model: 'high', routeFacts }),
  });
  expect(result.spawnArgs.model).toBeUndefined();
  expect(result.routing?.facts.routeId).toBe('ranked');
});

it('passes through an unnamed HTTP resume when the host has no ranker', async () => {
  const input = { task: 'resume', resume_session_id: 'missing' };
  await expect(resolveSpawnRoute(input, {
    route: {}, transport: 'http', resumeRecord: jest.fn().mockResolvedValue(undefined),
  })).resolves.toMatchObject({ spawnArgs: input, audit: { laneSelectedBy: 'native-fallback' } });
});

it('returns coded refusals for expired route and unnamed resume errors (M5)', async () => {
  const deps = ports();
  deps.route.spawnFacts.mockReturnValue(null);
  const expired = await resolveSpawnRoute({ task: 'work', route }, deps);
  expect(expired.refusal).toMatchObject({
    code: 'expired-route',
    message: expect.stringContaining('Unknown or expired route stored/review'),
  });
  const missingResume = await resolveSpawnRoute({ task: 'work', resume_session_id: 'missing' }, { route: deps.route });
  expect(missingResume.refusal).toMatchObject({
    code: 'resume-record-missing',
    message: expect.stringContaining('No resume record for missing'),
  });
});

it('enforces pinReason on resume with an unknown session id and a named lane across HTTP and stdio (M3)', async () => {
  for (const transport of ['http', 'stdio'] as const) {
    const deps = { ...ports('enforce'), transport, resumeRecord: jest.fn().mockResolvedValue(null) };
    const denied = await resolveSpawnRoute({ task: 'resume', resume_session_id: 'unknown-sess', cli: 'codex' }, deps);
    expect(denied.refusal?.code).toBe('policy-unjustified-pin');

    const allowed = await resolveSpawnRoute({
      task: 'resume',
      resume_session_id: 'unknown-sess',
      cli: 'codex',
      pinReason: 'user: explicitly requested resuming on codex',
    }, deps);
    expect(allowed.refusal).toBeUndefined();
    expect(allowed.spawnArgs).toMatchObject({ cli: 'codex', resume_session_id: 'unknown-sess' });
  }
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

describe('Decision Brief do.args on the spawn path (R2.3)', () => {
  type LaneDo = Extract<SpawnDo, { tool: 'ptah_agent_spawn' }>;
  const isLane = (spawn: SpawnDo | null): spawn is LaneDo => spawn?.tool === 'ptah_agent_spawn';
  const laneOf = (spawn: LaneDo): string => spawn.args.ptahCliId ?? spawn.args.cli ?? '';
  const found = referenceRouteBrief().phases.find((entry): entry is BriefCard & { do: LaneDo } =>
    isLane(entry.do) && entry.fallbacks.some((fallback) =>
      isLane(fallback.do) && laneOf(fallback.do) !== laneOf(entry.do as LaneDo)));
  if (found === undefined) throw new Error('reference brief has no lane card with a lane fallback');
  const card = found;
  const primary = card.do;
  const fallback = card.fallbacks.map((entry) => entry.do).find(
    (spawn): spawn is LaneDo => isLane(spawn) && laneOf(spawn) !== laneOf(primary));
  if (fallback === undefined) throw new Error('lane fallback expected');

  function cardPorts(policy: SpawnRoutingPolicy) {
    const deps = ports(policy);
    const facts: RouteSpawnFacts = {
      ...recorded, ...primary.args.route, laneId: laneOf(primary), source: card.source,
    };
    deps.route.spawnFacts.mockReturnValue(facts);
    deps.route.spawnContext.mockReturnValue({
      phaseKind: card.kind, earlierAuthors: [], calibration: null,
      executor: { kind: 'lane', selector: primary.args.ptahCliId
        ? { ptahCliId: primary.args.ptahCliId } : { cli: primary.args.cli as 'codex' } },
    });
    return deps;
  }

  it.each(['off', 'advise', 'enforce'] as const)('resolves the card do.args through its route with the card source (%s)', async (policy) => {
    const deps = cardPorts(policy);
    const result = await resolveSpawnRoute(AgentSpawnArgsSchema.parse({ ...primary.args, task: 'x' }), deps);
    expect(result.refusal).toBeUndefined();
    expect(result.routing?.facts).toMatchObject({ ...primary.args.route, source: card.source });
    expect(deps.route.rankForSpawn).not.toHaveBeenCalled();
  });

  it('resolves a lane fallback on the same route under advise, refuses without pinReason under enforce, and allows with pinReason', async () => {
    const advise = await resolveSpawnRoute(AgentSpawnArgsSchema.parse({ ...fallback.args, task: 'x' }), cardPorts('advise'));
    expect(fallback.args.route).toEqual(primary.args.route);
    expect(advise.refusal).toBeUndefined();
    expect(advise.routing?.facts).toMatchObject({
      ...fallback.args.route, laneId: laneOf(fallback), source: 'pin', pinOverride: true,
    });

    const enforcedNoReason = await resolveSpawnRoute(AgentSpawnArgsSchema.parse({ ...fallback.args, task: 'x' }), cardPorts('enforce'));
    expect(enforcedNoReason.refusal?.code).toBe('policy-unjustified-pin');

    const enforcedWithReason = await resolveSpawnRoute(
      AgentSpawnArgsSchema.parse({ ...fallback.args, task: 'x', pinReason: 'primary hit limit; using card fallback' }),
      cardPorts('enforce'),
    );
    expect(enforcedWithReason.refusal).toBeUndefined();
    expect(enforcedWithReason.routing?.facts).toMatchObject({
      ...fallback.args.route, laneId: laneOf(fallback), source: 'pin', pinOverride: true,
    });
  });
});

describe('pinned-at-limit spawn warning (R21.2)', () => {
  it('lets an at-limit pin proceed and adds a structured warning naming the lane and alternative', async () => {
    const result = await resolveSpawnRoute({ task: 'work', cli: 'codex', pinReason: 'user asked' }, ports('advise'));
    expect(result.refusal).toBeUndefined();
    expect(result.spawnArgs.cli).toBe('codex');
    expect(result.routingBypass).toMatchObject({ pinHeld: true, reason: 'at-limit' });
    expect(result.routingWarnings).toEqual([{ code: 'pinned-at-limit', lane: 'codex', alternative }]);
    // Policy 'advise' never calls verifyUserPin: a real pin run under it must record
    // "unknown", not a guessed true/false.
    expect(result.routing?.facts.userVerifiedPin).toBeNull();
  });

  it('warns on a card lane fallback too (route + a different lane held at its limit)', async () => {
    const result = await resolveSpawnRoute({ task: 'work', route, cli: 'codex' }, ports('advise'));
    expect(result.refusal).toBeUndefined();
    expect(result.routing?.facts).toMatchObject({ laneId: 'codex', pinOverride: true });
    expect(result.routingWarnings).toEqual([{ code: 'pinned-at-limit', lane: 'codex', alternative }]);
  });

  it('adds no warning when the pin is held for another reason, chosen, or ranking is unavailable', async () => {
    const lower = ports();
    lower.route.rankForSpawn.mockImplementation(async ({ pin }) => ({
      kind: 'pin-held', reason: 'ranked-lower',
      facts: { ...recorded, laneId: pin ?? 'codex', source: 'pin' }, executor: { cli: pin ?? 'codex' }, alternative,
    }));
    expect((await resolveSpawnRoute({ task: 'work', cli: 'codex' }, lower)).routingWarnings).toBeUndefined();
    const none = ports();
    none.route.rankForSpawn.mockResolvedValue(unavailable);
    expect((await resolveSpawnRoute({ task: 'work', cli: 'codex' }, none)).routingWarnings).toBeUndefined();
    expect((await resolveSpawnRoute({ task: 'work' }, ports())).routingWarnings).toBeUndefined();
  });

  it('resolver seam: a `chosen` pin result (as ranking returns for R21.1 near-limit, never at-limit) proceeds with no refusal or warning (Phase B review finding 3)', async () => {
    // This test checks only `spawn-route-resolver.ts`'s own behavior given
    // `rankForSpawn`'s result; it does not exercise the R21.1 ranking logic
    // itself (that is `lane-routing`'s job, already covered end-to-end by
    // `recent-limit.spec.ts:67-81` and the sibling `ranked-lower` case at
    // `:292-298` above). Per Component 5, a confirmed-room/near-limit engine
    // with a fresh parsed-reset override reaches routing as `near-limit`,
    // never `at-limit` (`RankForSpawnResult.reason` has no `'near-limit'`
    // member), so ranking never holds this pin for `reason: 'at-limit'` and
    // returns `chosen` instead; `spawn-route-resolver.ts` has no source
    // change for this task, so this only confirms that seam: a `chosen`
    // result still proceeds with no blocking refusal and no
    // `pinned-at-limit` warning.
    const deps = ports();
    deps.route.rankForSpawn.mockImplementation(async ({ pin }) => ({
      kind: 'chosen',
      facts: { ...recorded, laneId: pin ?? 'codex', source: 'pin' },
      executor: { cli: pin ?? 'codex' },
      alternative,
    }));
    const result = await resolveSpawnRoute({ task: 'work', cli: 'codex', pinReason: 'user asked' }, deps);
    expect(result.refusal).toBeUndefined();
    expect(result.spawnArgs.cli).toBe('codex');
    expect(result.routingWarnings).toBeUndefined();
  });
});

describe('PR4 A1/A3/A4 enforce default, gate pin proof, expired route fallback and phase hints', () => {
  it('defaults to enforce when policy reader is missing, throws, or returns invalid value', async () => {
    for (const reader of [undefined, () => { throw new Error('boom'); }, () => 'bogus' as SpawnRoutingPolicy]) {
      const deps = ports('enforce');
      deps.route.readSpawnRoutingPolicy = reader as unknown as jest.Mock<SpawnRoutingPolicy>;
      const result = await resolveSpawnRoute({ task: 'work', cli: 'codex' }, deps);
      expect(result.audit.policy).toBe('enforce');
      expect(result.refusal?.code).toBe('policy-unjustified-pin');
    }
  });

  it('refuses an unjustified pin under enforce even when ranking is unavailable, and allows a chat user-pin reason', async () => {
    const deps = ports('enforce');
    deps.route.rankForSpawn.mockResolvedValue(unavailable);
    const denied = await resolveSpawnRoute({ task: 'work', cli: 'codex' }, deps);
    expect(denied.refusal?.code).toBe('policy-unjustified-pin');
    expect(denied.refusal?.message).toContain('Spawn ranking is unavailable.');

    const allowed = await resolveSpawnRoute({
      task: 'work', cli: 'codex', pinReason: 'user: explicitly requested this lane',
    }, deps);
    expect(allowed.refusal).toBeUndefined();
    expect(allowed.audit.hasPinReason).toBe(true);
  });

  it('requires host gatePinValidated proof when reusing a route with source=pin under enforce', async () => {
    const deps = ports('enforce');
    deps.route.spawnFacts.mockReturnValue({ ...recorded, source: 'pin' });
    deps.route.spawnContext.mockReturnValue({
      phaseKind: 'implement',
      executor: { kind: 'lane', selector: { cli: 'claude' } },
      earlierAuthors: [],
      calibration: null,
    });
    expect((await resolveSpawnRoute({ task: 'work', route }, deps)).refusal?.code).toBe('policy-unjustified-pin');
    expect((await resolveSpawnRoute({ task: 'work', route, pinReason: 'user asked' }, deps)).refusal).toBeUndefined();

    deps.route.spawnContext.mockReturnValue({
      phaseKind: 'implement',
      executor: { kind: 'lane', selector: { cli: 'claude' } },
      earlierAuthors: [],
      calibration: null,
      gatePinValidated: true,
    });
    expect((await resolveSpawnRoute({ task: 'work', route }, deps)).refusal).toBeUndefined();
  });

  it('re-ranks an expired unpinned route once against live session phase context with route-reranked warning and review constraints', async () => {
    const deps = ports('enforce');
    deps.route.spawnFacts.mockReturnValue(null);
    const liveContext = {
      sessionId: 'caller',
      routeId: route.routeId,
      revision: 2,
      taskType: 'FEATURE' as const,
      depth: 'Full' as const,
      calibration: null,
      phases: [{
        phase: { id: 'review', kind: 'document-review' as const, shape: 'review' as const },
        earlierAuthors: [{ phaseId: 'arch', kind: 'architecture' as const, family: 'openai' }],
        requiresAuthorContext: true,
      }],
    };
    const result = await resolveSpawnRoute({ task: 'review arch', route }, {
      ...deps,
      route: {
        ...deps.route,
        routeOwnership: () => 'expired-own',
        sessionPhaseContext: (sid) => (sid === 'caller' ? liveContext : null),
      },
    });
    expect(deps.route.rankForSpawn).toHaveBeenCalledTimes(1);
    expect(deps.route.rankForSpawn.mock.calls[0][0]).toMatchObject({
      phaseId: 'review',
      phaseKind: 'document-review',
      earlierAuthors: [{ phaseId: 'arch', kind: 'architecture', family: 'openai' }],
      routingContext: { taskType: 'FEATURE', depth: 'Full', phaseId: 'review', shape: 'review' },
    });
    expect(result.refusal).toBeUndefined();
    expect(result.routing?.facts.routeId).toBe('ranked');
    expect(result.routingWarnings).toEqual([{ code: 'route-reranked', lane: 'codex', alternative: null }]);
  });

  it('refuses an unknown route ID even when its phase matches live session context', async () => {
    const deps = ports('enforce');
    deps.route.spawnFacts.mockReturnValue(null);
    const result = await resolveSpawnRoute({ task: 'work', route: { ...route, routeId: 'typo' } }, {
      ...deps,
      route: {
        ...deps.route,
        routeOwnership: () => 'unknown',
        sessionPhaseContext: () => ({
          sessionId: 'caller', routeId: route.routeId, revision: 1, taskType: 'FEATURE', depth: 'Full',
          calibration: null, phases: [{ phase: { id: route.phaseId, kind: 'review' }, earlierAuthors: [] }],
        }),
      },
    });
    expect(result.refusal?.code).toBe('expired-route');
    expect(deps.route.rankForSpawn).not.toHaveBeenCalled();
  });

  it('returns coded refusals for foreign routes, mismatched live phase, non-lane executor, missing author context, and enforces pin policy on stale route+pin (M5)', async () => {
    const deps = ports('enforce');
    deps.route.spawnFacts.mockReturnValue(null);

    const foreign = await resolveSpawnRoute({ task: 'work', route }, {
      ...deps, route: { ...deps.route, routeOwnership: () => 'foreign' },
    });
    expect(foreign.refusal).toMatchObject({
      code: 'foreign-route',
      message: expect.stringContaining('belongs to another session'),
    });

    const mismatched = await resolveSpawnRoute({ task: 'work', route }, {
      ...deps,
      route: {
        ...deps.route,
        routeOwnership: () => 'expired-own',
        sessionPhaseContext: () => ({
          sessionId: 'caller', routeId: route.routeId, revision: 1, taskType: 'FEATURE', depth: 'Full', calibration: null,
          phases: [{ phase: { id: 'other', kind: 'implement' }, earlierAuthors: [] }],
        }),
      },
    });
    expect(mismatched.refusal).toMatchObject({
      code: 'invalid-route-phase',
      message: expect.stringContaining('does not match the live phase context'),
    });

    const nonLane = await resolveSpawnRoute({ task: 'work', route }, {
      ...deps,
      route: {
        ...deps.route,
        routeOwnership: () => 'expired-own',
        sessionPhaseContext: () => ({
          sessionId: 'caller', routeId: route.routeId, revision: 1, taskType: 'FEATURE', depth: 'Full', calibration: null,
          phases: [{ phase: { id: 'review', kind: 'review' }, earlierAuthors: [], executorKind: 'subagent' }],
        }),
      },
    });
    expect(nonLane.refusal?.code).toBe('non-lane-executor');

    const missingAuthor = await resolveSpawnRoute({ task: 'work', route }, {
      ...deps,
      route: {
        ...deps.route,
        routeOwnership: () => 'expired-own',
        sessionPhaseContext: () => ({
          sessionId: 'caller', routeId: route.routeId, revision: 1, taskType: 'FEATURE', depth: 'Full', calibration: null,
          phases: [{ phase: { id: 'review', kind: 'review' }, earlierAuthors: [], requiresAuthorContext: true }],
        }),
      },
    });
    expect(missingAuthor.refusal).toMatchObject({
      code: 'missing-author-context',
      message: expect.stringContaining('missing required author context'),
    });

    const stalePin = await resolveSpawnRoute({ task: 'work', route, cli: 'codex' }, {
      ...deps,
      route: {
        ...deps.route,
        routeOwnership: () => 'expired-own',
        sessionPhaseContext: () => ({
          sessionId: 'caller', routeId: route.routeId, revision: 1, taskType: 'FEATURE', depth: 'Full', calibration: null,
          phases: [{ phase: { id: 'review', kind: 'implement' }, earlierAuthors: [] }],
        }),
      },
    });
    expect(stalePin.refusal?.code).toBe('policy-unjustified-pin');
  });

  it.each([
    { selector: {}, reason: 'ineligible', eligibleIgnoringQuota: undefined, allowed: false },
    { selector: { cli: 'codex' }, reason: 'ineligible', eligibleIgnoringQuota: undefined, allowed: false },
    { selector: {}, reason: 'at-limit', eligibleIgnoringQuota: false, allowed: false },
    { selector: { cli: 'codex' }, reason: 'at-limit', eligibleIgnoringQuota: false, allowed: false },
    { selector: {}, reason: 'at-limit', eligibleIgnoringQuota: true, allowed: true },
  ] as const)('checks browser eligibility on expired pins (%j)', async ({ selector, reason, eligibleIgnoringQuota, allowed }) => {
    const deps = ports('enforce');
    deps.route.spawnFacts.mockReturnValue(null);
    deps.route.rankForSpawn.mockResolvedValue({
      kind: 'pin-held',
      reason,
      eligibleIgnoringQuota,
      facts: { ...recorded, laneId: 'codex', source: 'pin' },
      executor: { cli: 'codex' },
      alternative: null,
    });
    const result = await resolveSpawnRoute({ task: 'work', route, pinReason: 'user requested Codex', ...selector }, {
      ...deps,
      route: {
        ...deps.route,
        routeOwnership: () => 'expired-own',
        sessionPhaseContext: () => ({
          sessionId: 'caller', routeId: route.routeId, revision: 1, taskType: 'FEATURE', depth: 'Full', calibration: null,
          phases: [{
            phase: { id: 'review', kind: 'implement', requiredCapabilities: ['browser'] },
            earlierAuthors: [],
            pin: { laneId: 'codex', selector: { cli: 'codex' }, gatePinValidated: true },
          }],
        }),
      },
    });
    if (allowed) {
      expect(result.refusal).toBeUndefined();
      expect(result.routingWarnings).toContainEqual({ code: 'pinned-at-limit', lane: 'codex', alternative: null });
    } else {
      expect(result.refusal?.code).toBe('ranking-unavailable');
      expect(result.routing).toBeUndefined();
    }
  });

  it('honors a matching attestation from the expired route and preserves its requested model (S1)', async () => {
    const pinnedContext = {
      sessionId: 'caller',
      routeId: route.routeId,
      revision: 3,
      taskType: 'FEATURE' as const,
      depth: 'Full' as const,
      calibration: null,
      phases: [{
        phase: { id: 'review', kind: 'implement' as const, shape: 'logic' as const },
        earlierAuthors: [],
        executorKind: 'lane' as const,
        pin: {
          laneId: 'codex',
          selector: { cli: 'codex' as const },
          model: 'gpt-5.4',
          gatePinValidated: true,
        },
      }],
    };
    const deps = ports('enforce');
    deps.route.spawnFacts.mockReturnValue(null);
    deps.route.rankForSpawn.mockImplementation(async (input) => {
      if (input.pin === 'codex') {
        return {
          kind: 'pin-held',
          reason: 'at-limit',
          facts: { ...recorded, routeId: 'ranked-pin', laneId: 'codex', source: 'pin', model: input.requestModel ?? 'gpt-5.4' },
          executor: { cli: 'codex' },
          alternative: { laneId: 'claude', total: 80, model: 'claude-sonnet', effort: 'high' },
        };
      }
      return {
        kind: 'chosen',
        facts: { ...recorded, routeId: 'ranked-other', laneId: 'claude', source: 'ranking' },
        executor: { cli: 'claude' },
        alternative: null,
      };
    });
    const scopedDeps = {
      ...deps,
      callerSessionId: 'caller',
      route: {
        ...deps.route,
        routeOwnership: () => 'expired-own' as const,
        sessionPhaseContext: (sid: string) => (sid === 'caller' ? pinnedContext : null),
      },
    };

    const implicit = await resolveSpawnRoute({ task: 'work', route }, scopedDeps);
    expect(implicit.refusal).toBeUndefined();
    expect(implicit.spawnArgs).toMatchObject({ cli: 'codex', model: 'gpt-5.4' });
    const explicit = await resolveSpawnRoute({ task: 'work', route, cli: 'codex' }, scopedDeps);
    expect(explicit.refusal).toBeUndefined();
    expect(explicit.spawnArgs).toMatchObject({ cli: 'codex', model: 'gpt-5.4' });
    expect(deps.route.rankForSpawn).toHaveBeenLastCalledWith(
      expect.objectContaining({ pin: 'codex', requestModel: 'gpt-5.4' }),
      expect.any(Function),
    );

    const changedLane = await resolveSpawnRoute({ task: 'work', route, cli: 'claude' }, scopedDeps);
    expect(changedLane.refusal?.code).toBe('policy-unjustified-pin');
    expect(deps.route.rankForSpawn.mock.calls.at(-1)?.[0].requestModel).toBeUndefined();

    const unverified = {
      ...pinnedContext,
      phases: pinnedContext.phases.map((entry) => ({ ...entry, pin: { ...entry.pin, gatePinValidated: false } })),
    };
    const refused = await resolveSpawnRoute({ task: 'work', route }, {
      ...scopedDeps,
      route: { ...scopedDeps.route, sessionPhaseContext: () => unverified },
    });
    expect(refused.refusal?.code).toBe('policy-unjustified-pin');
    expect(deps.route.rankForSpawn).toHaveBeenCalledWith(
      expect.objectContaining({ pin: 'codex', requestModel: 'gpt-5.4' }),
      expect.any(Function),
    );

    // Under enforce with pinReason: re-resolves through pin path, preserves codex + gpt-5.4 + pinHeld warning.
    const allowed = await resolveSpawnRoute({
      task: 'work',
      route,
      pinReason: 'user: explicitly requested codex',
    }, scopedDeps);
    expect(allowed.refusal).toBeUndefined();
    expect(allowed.spawnArgs).toMatchObject({ cli: 'codex', model: 'gpt-5.4', routingSource: 'pin' });
    expect(allowed.routing?.facts.laneId).toBe('codex');
    expect(allowed.routing?.facts.source).toBe('pin');
    expect(allowed.routingWarnings).toEqual([
      { code: 'route-reranked', lane: 'codex', alternative: null },
      {
        code: 'pinned-at-limit',
        lane: 'codex',
        alternative: { laneId: 'claude', total: 80, model: 'claude-sonnet', effort: 'high' },
      },
    ]);
  });

  it('strips routingContext from spawnArgs and forwards it to rankForSpawn', async () => {
    const deps = ports('enforce');
    const result = await resolveSpawnRoute({
      task: 'work',
      taskKind: 'tests',
      routingContext: { taskType: 'BUGFIX', depth: 'Minimal', phaseId: 't1', shape: 'test' },
    }, deps);
    expect(result.spawnArgs).not.toHaveProperty('routingContext');
    expect(deps.route.rankForSpawn.mock.calls[0][0]).toMatchObject({
      phaseKind: 'tests',
      routingContext: { taskType: 'BUGFIX', depth: 'Minimal', phaseId: 't1', shape: 'test' },
    });
  });
});

describe('host-verified spawn pins', () => {
  function fixture() {
    const registry = new UserLanePinRegistry();
    const inventory = userLaneInventory([{ id: 'custom-agent', name: 'Custom Helper' }]);
    const note = (text: string) => registry.noteUserMessage({ tabId: 'tab', sessionId: 'caller', text }, inventory);
    const verifyUserPin: NonNullable<SpawnRouteReader['verifyUserPin']> = (caller, selector) => {
      const lane = inventory.find(entry => 'cli' in selector ? entry.cli === selector.cli : entry.id === selector.ptahCliId);
      return caller && lane ? registry.verify([caller], lane, inventory) : 'not-named';
    };
    const deps = ports('enforce');
    deps.route.rankForSpawn.mockImplementation(async ({ pin }) => ({
      kind: 'chosen', facts: { ...recorded, source: pin ? 'pin' : 'ranking', laneId: pin ?? 'claude' },
      executor: { cli: pin ?? 'claude' }, alternative: null,
    }));
    return { ...deps, verifyUserPin, note };
  }

  it('replaces the Codex incident pin before storing a pinned rank', async () => {
    const deps = fixture();
    deps.note('Codex for helper lanes');
    const args = { task: 'implementation', cli: 'codex', pinReason: 'user requested Codex', model: 'old-model',
      modelTier: 'opus', effort: 'high' } as const;
    expect((await resolveSpawnRoute(args, deps)).spawnArgs.cli).toBe('codex');
    deps.note('Please continue the implementation');
    deps.route.rankForSpawn.mockClear();
    const decision = await resolveSpawnRoute(args, deps);
    expect(deps.route.rankForSpawn).toHaveBeenCalledTimes(1);
    expect(deps.route.rankForSpawn.mock.calls[0][0]).not.toHaveProperty('pin');
    expect(deps.route.rankForSpawn.mock.calls[0][0]).not.toHaveProperty('requestModel');
    expect(decision.spawnArgs.cli).toBe('claude');
    for (const field of ['model', 'effort', 'modelTier', 'pinReason']) expect(decision.spawnArgs).not.toHaveProperty(field);
    expect(decision.routingWarnings).toEqual([{ code: 'pin-not-user-named', ignoredLane: 'codex', startedLane: 'claude' }]);
    expect(decision.routingBypass).toBeUndefined();
  });

  it.each([
    ['use Gemini', { cli: 'antigravity' }, 'antigravity'],
    ['/orchestrate use Gemini', { cli: 'antigravity' }, 'antigravity'],
    ['use Custom Helper', { ptahCliId: 'custom-agent' }, 'custom-agent'],
  ] as const)('accepts a named selector from %s and still requires a reason', async (message, selector, lane) => {
    const deps = fixture();
    deps.note(message);
    const args = { task: 'work', ...selector };
    expect((await resolveSpawnRoute(args, deps)).refusal?.code).toBe('policy-unjustified-pin');
    const decision = await resolveSpawnRoute({ ...args, pinReason: 'the user named it' }, deps);
    expect(decision.spawnArgs).toMatchObject(selector);
    expect(decision.routing?.facts.laneId).toBe(lane);
    expect(decision.routingWarnings).toBeUndefined();
    // The caller's own message named this exact lane: verifyUserPin must have confirmed it,
    // and that real outcome (not a test double) must reach the recorded facts.
    expect(decision.routing?.facts.source).toBe('pin');
    expect(decision.routing?.facts.userVerifiedPin).toBe(true);
  });

  it.each(['child', 'authenticated-agent', undefined])('does not borrow a parent grant for %s', async callerSessionId => {
    const deps = fixture();
    deps.note('use Codex');
    const decision = await resolveSpawnRoute({ task: 'use Codex', cli: 'codex' }, { ...deps, callerSessionId });
    expect(decision.spawnArgs.cli).toBe('claude');
    expect(decision.routingWarnings).toContainEqual({ code: 'pin-not-user-named', ignoredLane: 'codex', startedLane: 'claude' });
  });

  it('drops the provider credential and the explanation that could bypass the model floor', async () => {
    const deps = fixture();
    deps.route.spawnFacts.mockReturnValue({ ...recorded, belowFloorModel: 'old-model' });
    const decision = await resolveSpawnRoute({ task: 'work', cli: 'antigravity', nativeConnectionId: 'gemini-api',
      model: 'old-model', pinReason: 'please override', route }, deps);
    expect(decision.spawnArgs.cli).toBe('claude');
    expect(decision.spawnArgs).not.toHaveProperty('nativeConnectionId');
    expect(decision.routing?.facts.belowFloorModel).toBe('old-model');
    expect(deps.route.rankForSpawn).not.toHaveBeenCalled();

    const account = await resolveSpawnRoute({ task: 'work', cli: 'claude', accountSelection: { kind: 'ambient' } }, deps);
    expect(account.spawnArgs).not.toHaveProperty('accountSelection');
  });

  it('uses a matching ranked primary as a normal route', async () => {
    const deps = fixture();
    const decision = await resolveSpawnRoute({ task: 'work', route, cli: 'claude' }, deps);
    expect(decision.routingWarnings).toBeUndefined();
    expect(decision.audit.laneSelectedBy).toBe('route');
    expect(deps.route.rankForSpawn).not.toHaveBeenCalled();
  });

  it.each(['subagent', 'child-session'] as const)('keeps the %s refusal for an unverified override', async kind => {
    const deps = fixture();
    deps.route.spawnContext.mockReturnValue({
      phaseKind: 'review', earlierAuthors: [], calibration: null,
      executor: kind === 'subagent' ? { kind, selector: { role: 'reviewer' } } : { kind, selector: null },
    });
    deps.route.spawnFacts.mockReturnValue({ ...recorded, laneId: kind === 'subagent' ? 'subagent:reviewer' : kind });
    const decision = await resolveSpawnRoute({ task: 'work', route, cli: 'codex', pinReason: 'override' }, deps);
    expect(decision.refusal?.code).toBe('non-lane-executor');
    expect(deps.route.rankForSpawn).not.toHaveBeenCalled();
  });

  it('decides at most twice when the authorization keeps changing during ranking', async () => {
    const deps = fixture();
    let calls = 0;
    // Named at each entry, not named after each ranking.
    const verifyUserPin = jest.fn(() => (calls++ % 3 === 2 ? 'not-named' as const : 'named' as const));
    const decision = await resolveSpawnRoute(
      { task: 'work', cli: 'codex', pinReason: 'user' }, { ...deps, verifyUserPin },
    );
    expect(decision.refusal?.code).toBe('ranking-unavailable');
    expect(deps.route.rankForSpawn).toHaveBeenCalledTimes(2);
  });

  it.each(['http', 'stdio'] as const)('fails closed on missing ranking and unknown resumes over %s', async transport => {
    const deps = { ...fixture(), transport };
    const args = { task: 'work', cli: 'codex' } as const;
    deps.route.rankForSpawn.mockResolvedValue(unavailable);
    const refused = (await resolveSpawnRoute(args, deps)).refusal;
    expect(refused?.code).toBe('ranking-unavailable');
    expect(refused?.message).toContain('Ignored pin for codex. Only the user can name a lane');
    expect((await resolveSpawnRoute(args, { ...deps, route: {} })).refusal?.code).toBe('ranking-unavailable');
    const resume = { ...args, task: 'Resume the Codex lane and use Codex again', resume_session_id: 'previous' };
    expect((await resolveSpawnRoute(resume, deps)).spawnArgs.cli).toBe('claude');
    const unknown = { ...deps, resumeRecord: async () => null };
    for (const pinReason of [undefined, 'self-attested']) {
      expect((await resolveSpawnRoute({ ...resume, pinReason }, unknown)).refusal?.code).toBe('resume-record-missing');
    }
    expect((await resolveSpawnRoute({ ...resume, cli: undefined }, unknown)).refusal?.code).toBe('resume-record-missing');
    deps.note('use Codex');
    const verified = await resolveSpawnRoute({ ...resume, pinReason: 'user named Codex' }, unknown);
    expect(verified.refusal).toBeUndefined();
    expect(verified.spawnArgs).toMatchObject({ cli: 'codex', resume_session_id: 'previous' });
  });

  it('rechecks authorization after ranking yields to a new typed turn', async () => {
    const deps = fixture();
    deps.note('use Codex');
    deps.route.rankForSpawn.mockImplementationOnce(async () => {
      deps.note('continue');
      return { kind: 'chosen', facts: { ...recorded, laneId: 'codex', source: 'pin' }, executor: { cli: 'codex' }, alternative: null };
    });
    const decision = await resolveSpawnRoute({ task: 'work', cli: 'codex', pinReason: 'user requested' }, deps);
    expect(decision.spawnArgs.cli).toBe('claude');
    expect(decision.routingWarnings).toContainEqual({ code: 'pin-not-user-named', ignoredLane: 'codex', startedLane: 'claude' });
    expect(deps.route.rankForSpawn.mock.calls.map(([input]) => input.pin)).toEqual(['codex', undefined]);
  });

  function gateFixture() {
    const logger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const service = new RouteDecideService({
      logger,
      guard: new DecisionGuard(logger),
      config: new DecisionModelConfig(createMockWorkspaceProvider(), createMockSecretStorage(), createMockStateStorage(), logger),
      rotation: {
        load: () => ({ state: { version: 1, entries: [] }, reason: null }),
        save: async () => ({ persisted: true }),
      },
      matrix: { load: async () => ({
        outcomeFigures: () => null, reasons: [],
        resolve: (family, model, taskKind) => ({
          family, model, taskKind, profileModel: '*', cell: { kind: 'unknown' }, score: 50, noProfile: true,
        }),
      }) },
    });
    const source: RouteCandidateSource = {
      rows: async () => [
        { cli: 'claude', installed: true, messagingMode: 'none', preferredRank: 1 },
        { cli: 'codex', installed: true, messagingMode: 'none', preferredRank: 2 },
      ],
      roles: async () => [], limits: async () => new Map(),
    };
    const deps = fixture();
    return { service, source, deps: { ...deps, route: { ...deps.route,
      spawnFacts: service.spawnFacts.bind(service),
      spawnContext: service.spawnContext.bind(service),
      sessionPhaseContext: service.sessionPhaseContext.bind(service),
      routeOwnership: service.routeOwnership.bind(service),
      fallbackAllowed: service.fallbackAllowed.bind(service),
    } } };
  }

  function gateTransport(deps: ReturnType<typeof gateFixture>['deps'], service: RouteDecideService) {
    const spawn = jest.fn(async () => ({
      agentId: 'child', cli: 'claude', status: 'running', startedAt: new Date().toISOString(),
    }));
    const api = {
      agent: { spawn },
      route: { ...deps.route, verifyUserPin: deps.verifyUserPin, markPrimaryDispatched: service.markPrimaryDispatched.bind(service) },
    } as unknown as PtahAPI;
    const logger = { debug: jest.fn(), warn: jest.fn(), info: jest.fn(), error: jest.fn() } as unknown as Logger;
    const dispatcher = new AgentToolDispatcher(api, logger, deps.callerSessionId);
    const dispatch = (args: Parameters<typeof resolveSpawnRoute>[0]) =>
      dispatcher.dispatch('agent_spawn', { id: 'spawn', jsonrpc: '2.0', method: 'tools/call' }, args);
    return { spawn, dispatch };
  }

  it.each(['live', 'expired', 'republished'] as const)('rechecks the user turn for a %s gate pin without a CLI argument', async state => {
    const { service, source, deps } = gateFixture();
    const phases = [{ id: 'build', kind: 'implement', shape: 'mechanical' }] as const;
    const phaseId = phases[0].id;
    deps.note('Codex for helper lanes');
    const brief = await service.decide({
      stage: 'gate-0.1', request: 'implement', taskType: 'FEATURE', depth: 'Full', phases,
      pins: [{ phaseId, executor: 'codex', pinReason: 'user named Codex' }],
    }, source, { sessionKey: 'caller', validatedGatePins: new Set([gatePinAttestationKey(phaseId, 'codex')]) });
    if (brief.stage === 'pre-flight') throw new Error('expected gate brief');
    let routeId = brief.routeId;
    const authorized = await resolveSpawnRoute({ task: 'work', route: { routeId, phaseId } }, deps);
    expect(authorized.spawnArgs.cli).toBe('codex');
    expect(authorized.refusal).toBeUndefined();
    deps.note('Continue the implementation');
    if (state === 'expired') {
      service.clearRoute(routeId);
      expect(service.routeOwnership(routeId, phaseId, 'caller')).toBe('expired-own');
    } else if (state === 'republished') {
      const reminder = await service.rankReminderRoster({
        request: 'continue', taskType: 'FEATURE', depth: 'Full', phases, sessionId: 'caller', calibration: null,
      }, source);
      if (!reminder) throw new Error('expected a reminder roster');
      reminder.publish();
      routeId = reminder.routeId;
      expect(service.spawnContext(routeId, phaseId, 'caller')?.gatePinValidated).toBe(true);
    }
    deps.route.rankForSpawn.mockImplementation(input => service.rankForSpawn(input, {
      ...source, rows: async () => [{ cli: 'claude', installed: true, messagingMode: 'none' }],
    }));
    const decision = await resolveSpawnRoute({ task: 'work', route: { routeId, phaseId }, model: 'old-model' }, deps);
    expect(deps.route.rankForSpawn).toHaveBeenCalledTimes(1);
    const rankInput = deps.route.rankForSpawn.mock.calls[0][0];
    expect(rankInput).toMatchObject({ hostPhase: phases[0], phaseId, earlierAuthors: [],
      callerSessionId: 'caller', routingContext: { taskType: 'FEATURE', depth: 'Full' } });
    for (const field of ['pin', 'requestModel', 'sourceOverride']) expect(rankInput).not.toHaveProperty(field);
    expect(decision.refusal).toBeUndefined();
    expect(decision.spawnArgs.cli).toBe('claude');
    expect(decision.spawnArgs).not.toHaveProperty('model');
    expect(decision.routingWarnings).toContainEqual({ code: 'pin-not-user-named', ignoredLane: 'codex', startedLane: 'claude' });
    const { dispatch, spawn } = gateTransport(deps, service);
    await dispatch({ task: 'start the phase', route: { routeId, phaseId }, model: 'old-model' });
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ cli: 'claude', model: undefined }), undefined);
  });

  it('replays the full host phase and earlier authors after an owned spawn rank expires', async () => {
    const { service, source, deps } = gateFixture();
    const hostPhase = { id: 'build', kind: 'implement' as const, shape: 'mechanical' as const };
    const earlierAuthors = [{ phaseId: 'plan', kind: 'plan' as const, family: 'anthropic' }];
    deps.note('Use Codex');
    const original = await service.rankForSpawn({
      task: 'implement', callerSessionId: 'caller', hostPhase, earlierAuthors, pin: 'codex',
    }, source);
    if (original.kind === 'unavailable') throw new Error(original.reason);
    service.clearRoute(original.facts.routeId);
    deps.note('Please continue');
    const args = { task: 'implement', cli: 'codex', model: 'old-model',
      route: { routeId: original.facts.routeId, phaseId: hostPhase.id } } as const;
    const decision = await resolveSpawnRoute(args, deps);
    expect(decision.spawnArgs.cli).toBe('claude');
    expect(decision.spawnArgs).not.toHaveProperty('model');
    const input = deps.route.rankForSpawn.mock.calls[0][0];
    expect(input).toMatchObject({ hostPhase, earlierAuthors });
    expect(input).not.toHaveProperty('pin');
    expect(input).not.toHaveProperty('requestModel');
    deps.route.rankForSpawn.mockResolvedValue(unavailable);
    const failed = await resolveSpawnRoute(args, { ...deps, transport: 'stdio' });
    expect(failed.refusal?.code).toBe('ranking-unavailable');
  });

  it('admits the exact card fallback only after its owned primary has been dispatched', async () => {
    const { service, source, deps } = gateFixture();
    const brief = await service.decide({ stage: 'gate-0.1', request: 'implement', taskType: 'FEATURE', depth: 'Full',
      phases: [{ id: 'build', kind: 'implement', shape: 'mechanical' }] }, source, { sessionKey: 'caller' });
    if (brief.stage === 'pre-flight') throw new Error('expected gate brief');
    const card = brief.phases[0];
    const primary = card.do;
    const fallback = card.fallbacks.find(entry => entry.do.tool === 'ptah_agent_spawn')?.do;
    if (primary?.tool !== 'ptah_agent_spawn' || !primary.args.cli || fallback?.tool !== 'ptah_agent_spawn') {
      throw new Error('expected a lane primary and lane fallback');
    }
    const args = AgentSpawnArgsSchema.parse({ ...fallback.args, task: 'work', pinReason: 'card fallback' });
    const early = await resolveSpawnRoute(args, deps);
    expect(early.spawnArgs.cli).toBe(primary.args.cli);
    expect(early.routingWarnings).toContainEqual({ code: 'pin-not-user-named', ignoredLane: args.cli, startedLane: primary.args.cli });
    const { dispatch, spawn } = gateTransport(deps, service);
    spawn.mockRejectedValueOnce(new Error('primary launch failed'));
    await dispatch(args);
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ cli: primary.args.cli }), undefined);
    const withoutReason = await resolveSpawnRoute({ ...args, pinReason: undefined }, deps);
    expect(withoutReason.refusal?.code).toBe('policy-unjustified-pin');
    const allowed = await resolveSpawnRoute(args, deps);
    expect(allowed.refusal).toBeUndefined();
    expect(allowed.spawnArgs.cli).toBe(args.cli);
    expect(allowed.spawnArgs.model).toBe(args.model);
    expect(allowed.spawnArgs.effort).toBe(args.effort);
    expect(allowed.routingWarnings).toBeUndefined();
    await dispatch({ ...args, task: 'retry from the card' });
    expect(spawn).toHaveBeenLastCalledWith(expect.objectContaining({
      cli: args.cli, model: args.model, effort: args.effort,
    }), undefined);
    const changed = await resolveSpawnRoute({ ...args, model: 'different-model' }, deps);
    expect(changed.spawnArgs.cli).toBe(primary.args.cli);
    expect(changed.spawnArgs).not.toHaveProperty('model');
  });
});
