/**
 * Plan-limit text on both `ptah_agent_spawn` transports (TASK_2026_596,
 * Batch 14, F52 transport legs; design §5.2).
 *
 * - A named lane is looked up before `agent.spawn`: a lane at its limit, in a
 *   cooldown or reading a fresh 100 % window is refused unless `force: true`
 *   (cli-lane-limits). An auto-detected spawn keeps the lookup after
 *   `agent.spawn` settled.
 * - Success and the role / command-line-too-long failures carry the limit
 *   block of the lane the request named, with the same `Limit state`.
 * - Without `agent.limits` the text is byte-identical to the pre-limits text.
 * - The protocol transport still re-throws any other error to its generic
 *   handler; the stdio transport still answers `agent_spawn failed`.
 * - A failing lookup never changes the outcome or its text.
 */
// The cli-agent-runtime barrel reaches tsyringe, which needs the polyfill.
import 'reflect-metadata';
import {
  UserLanePinRegistry,
  userLaneInventory,
} from '@ptah-extension/lane-routing';
import { createHash } from 'node:crypto';
import {
  AgentRoleError,
  CliCommandLineTooLongError,
  LaneLimitLookupService,
} from '@ptah-extension/cli-agent-runtime';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  applicableLimits,
  classifyLaneState,
  FRESHNESS_MS,
  NEAR_LIMIT_PERCENT,
  normalizeWorkspaceRoot,
  type AgentId,
  type AgentProcessInfo,
  type CliDetectionResult,
  type PlanLimitWindow,
  type QuotaOwnerRef,
  type SpawnAgentRequest,
  type SpawnAgentResult,
  type SpawnRoutingSummary,
} from '@ptah-extension/shared';
import type {
  AgentNamespace,
  MCPRequest,
  MCPResponse,
  PtahAPI,
} from '../types';
import { AgentToolDispatcher } from '../mcp-stdio/agent-tool.dispatcher';
import { attachLaneEvidence } from '../namespace-builders/agent-limit-evidence';
import { spawnRouteContext } from './spawn-route-resolver';
import type { AgentLimit } from './agent-limit.formatter';
import { formatAgentList, formatAgentSpawn } from './mcp-response-formatter';
import {
  handleMCPRequest,
  type ProtocolHandlerDependencies,
} from './protocol-dispatcher';

const NOW = Date.now();
const MIN = 60_000;

const NEAR_WINDOW: PlanLimitWindow = {
  key: 'five_hour',
  kind: 'five_hour',
  label: '5-hour session',
  used: { kind: 'percent', percent: 94 },
  usedSource: 'provider-api',
  resetsAt: NOW + 3 * 60 * MIN,
  resetSource: 'provider-api',
  lastResetAt: NOW - 60 * MIN,
  observedAt: NOW - MIN,
};

const CODEX_ROW: CliDetectionResult = {
  cli: 'codex',
  installed: true,
  messagingMode: 'steer',
};
const GLM_ROW: CliDetectionResult = {
  cli: 'ptah-cli',
  installed: true,
  messagingMode: 'queue',
  ptahCliId: 'glm-1',
  ptahCliName: 'Glm',
  providerId: 'ollama-cloud',
};

const CODEX_NEAR: AgentLimit = {
  row: CODEX_ROW,
  lookup: 'ok',
  state: classifyLaneState(
    applicableLimits(
      {
        owner: {
          key: 'provider#account:c0de',
          providerId: 'provider',
          identityKind: 'account',
          label: 'Account',
        },
        status: 'available',
        windowSetEstablished: true,
        windows: [NEAR_WINDOW],
        ownerEvidence: [],
      },
      null,
    ),
    {
      now: NOW,
      nearLimitPercent: NEAR_LIMIT_PERCENT,
      freshnessMs: FRESHNESS_MS,
    },
  ),
};
const GLM_TIMED_OUT: AgentLimit = {
  row: GLM_ROW,
  lookup: 'timeout',
  state: classifyLaneState(undefined, {
    now: NOW,
    nearLimitPercent: NEAR_LIMIT_PERCENT,
    freshnessMs: FRESHNESS_MS,
    lookupFailure: 'timed-out',
  }),
};
const LIMITS: readonly AgentLimit[] = [CODEX_NEAR, GLM_TIMED_OUT];

const SPAWNED: SpawnAgentResult = {
  agentId: 'a-1' as AgentId,
  cli: 'codex',
  status: 'running',
  startedAt: '2026-10-03T12:00:00.000Z',
};

const CODEX_STATE = '**Limit state:** near limit (5-hour session 94%)';
const GLM_STATE = '**Limit state:** unknown (limit lookup timed out)';

/** A Codex lane built from a snapshot, as `LaneLimitLookupService` would. */
function codexLane(
  overrides: Partial<{
    windows: PlanLimitWindow[];
    cooldown: { until: number; observedAt: number };
  }>,
): AgentLimit {
  const owner = {
    key: 'provider#account:c0de',
    providerId: 'provider',
    identityKind: 'account' as const,
    label: 'Account',
  };
  const snapshot = {
    owner,
    status: 'available' as const,
    windowSetEstablished: true,
    windows: overrides.windows ?? [],
    ownerEvidence: [],
    ...(overrides.cooldown ? { cooldown: overrides.cooldown } : {}),
  };
  return {
    row: CODEX_ROW,
    lookup: 'ok',
    owner,
    snapshot,
    state: classifyLaneState(applicableLimits(snapshot, null), {
      now: NOW,
      nearLimitPercent: NEAR_LIMIT_PERCENT,
      freshnessMs: FRESHNESS_MS,
    }),
  };
}

const CODEX_COOLDOWN = codexLane({
  windows: [{ ...NEAR_WINDOW, used: { kind: 'percent', percent: 40 } }],
  cooldown: { until: NOW + 10 * MIN, observedAt: NOW - MIN },
});
const CODEX_EXHAUSTED = codexLane({
  windows: [
    {
      ...NEAR_WINDOW,
      used: { kind: 'percent', percent: 100 },
      exhaustion: { observedAt: NOW - MIN, source: 'error-derived' },
    },
  ],
});

type AgentStub = Pick<AgentNamespace, 'spawn' | 'list' | 'limits'>;

interface Harness {
  readonly spawn: jest.Mock<
    Promise<SpawnAgentResult>,
    [SpawnAgentRequest, boolean | undefined]
  >;
  readonly list: jest.Mock<Promise<CliDetectionResult[]>, []>;
  readonly limits: jest.Mock<
    Promise<readonly AgentLimit[] | undefined>,
    [readonly CliDetectionResult[]]
  >;
  readonly ptahAPI: PtahAPI;
}

function fixtureRouting(pin?: string): SpawnRoutingSummary {
  return {
    facts: {
      routeId: 'transport-route',
      phaseId: 'spawn',
      laneId: pin ?? 'codex',
      source: pin ? 'pin' : 'ranking',
      model: 'default',
      effort: 'medium',
      decisionModel: null,
      proposalConfidence: null,
    },
    alternative: null,
  };
}

function harness(outcome: SpawnAgentResult | Error): Harness {
  const spawn = jest.fn<
    Promise<SpawnAgentResult>,
    [SpawnAgentRequest, boolean | undefined]
  >(async () => {
    if (outcome instanceof Error) throw outcome;
    return outcome;
  });
  const list = jest.fn<Promise<CliDetectionResult[]>, []>(async () => [
    CODEX_ROW,
    GLM_ROW,
  ]);
  const limits = jest.fn<
    Promise<readonly AgentLimit[] | undefined>,
    [readonly CliDetectionResult[]]
  >(async () => LIMITS);
  const agent: AgentStub = { spawn, list, limits };
  const route: PtahAPI['route'] = {
    decide: jest.fn(),
    readSpawnRoutingPolicy: () => 'advise',
    rankForSpawn: async ({ pin }) => ({
      kind: 'chosen',
      executor:
        pin === GLM_ROW.ptahCliId
          ? { ptahCliId: pin }
          : { cli: pin ?? 'codex' },
      ...fixtureRouting(pin),
    }),
    spawnFacts: () => null,
  };
  return {
    spawn,
    list,
    limits,
    ptahAPI: {
      agent: agent as AgentNamespace,
      route,
    } as PtahAPI,
  };
}

function quietLogger(): Logger {
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  return logger as Pick<Logger, keyof typeof logger> as Logger;
}

function resultText(response: MCPResponse | null): {
  text: string;
  isError: boolean;
  structuredContent?: unknown;
} {
  const result = response?.result as
    | {
        content: Array<{ text: string }>;
        isError?: boolean;
        structuredContent?: unknown;
      }
    | undefined;
  return {
    text: result?.content[0]?.text ?? '',
    isError: result?.isError === true,
    structuredContent: result?.structuredContent,
  };
}

async function overHttp(
  h: Harness,
  args: Record<string, unknown>,
  callerSessionId: string | null = 'caller-B',
  logger = quietLogger(),
  getSessionTabId?: ProtocolHandlerDependencies['getSessionTabId'],
  requestId = 'limits',
): Promise<ReturnType<typeof resultText>> {
  const deps: ProtocolHandlerDependencies = {
    ptahAPI: h.ptahAPI,
    permissionPromptService:
      {} as ProtocolHandlerDependencies['permissionPromptService'],
    logger,
    getSessionTabId,
    workspaceProvider: { getWorkspaceFolders: () => [process.cwd()] },
    getSessionWorkspace: () => process.cwd(),
  };
  const request: MCPRequest = {
    jsonrpc: '2.0',
    id: requestId,
    method: 'tools/call',
    _callerSessionId: callerSessionId ?? undefined,
    params: { name: 'ptah_agent_spawn', arguments: args },
  };
  return resultText(await handleMCPRequest(request, deps));
}

async function overStdio(
  h: Harness,
  args: Record<string, unknown>,
  callerSessionId: string | null = 'caller-B',
  logger = quietLogger(),
  _getSessionTabId?: ProtocolHandlerDependencies['getSessionTabId'],
  requestId = 'limits',
): Promise<ReturnType<typeof resultText>> {
  const dispatcher = new AgentToolDispatcher(
    h.ptahAPI,
    logger,
    callerSessionId ?? undefined,
  );
  const request: MCPRequest = {
    jsonrpc: '2.0',
    id: requestId,
    method: 'tools/call',
  };
  return resultText(await dispatcher.dispatch('agent_spawn', request, args));
}

const ROLE_ERROR = new AgentRoleError('unknown_role', 'no role named x');
const TOO_LONG = new CliCommandLineTooLongError(
  9_000,
  8_191,
  2,
  8_500,
  'UTF-16 units',
);

describe('HTTP spawn routing', () => {
  it.each([{}, { cli: 'codex' }])(
    'ranks with the caller tab ID for %j',
    async (args) => {
      const h = harness(SPAWNED);
      const rank = jest.spyOn(h.ptahAPI.route, 'rankForSpawn');
      await overHttp(
        h,
        { task: 'rank lane', ...args },
        'sdk-a',
        quietLogger(),
        (id) => (id === 'sdk-a' ? 'tab-a' : undefined),
      );
      expect(rank).toHaveBeenCalledWith(
        expect.objectContaining({ callerSessionId: 'tab-a' }),
        expect.any(Function),
      );
    },
  );
});

describe.each([
  ['http', overHttp],
  ['stdio', overStdio],
] as const)('spawn audit over %s', (_transport, call) => {
  it('uses stable refusal IDs across fresh clients and changed request IDs, with fresh IDs for force and unkeyed calls', async () => {
    const recordBypass = jest.fn();
    const dispatchRefusal = async (
      id: string,
      options: Record<string, unknown>,
      sessionId = 'caller-B',
    ) => {
      const h = harness(SPAWNED);
      h.ptahAPI.route.readSpawnRoutingPolicy = () => 'enforce';
      h.ptahAPI.route.recordBypass = recordBypass;
      const reply = await call(
        h,
        { task: 'audit refusal', cli: 'codex', ...options },
        sessionId,
        quietLogger(),
        undefined,
        id,
      );
      expect(reply.isError).toBe(true);
      expect(h.spawn).not.toHaveBeenCalled();
    };
    const key = { idempotencyKey: 'stable-op' };
    await dispatchRefusal('first', key);
    await dispatchRefusal('second', key);
    await dispatchRefusal('first', key, 'another-caller');
    await dispatchRefusal('first', { ...key, force: true });
    await dispatchRefusal('first', { ...key, force: true });
    await dispatchRefusal('first', {});
    await dispatchRefusal('first', {});

    expect(recordBypass).toHaveBeenCalledTimes(7);
    const ids = recordBypass.mock.calls.map(([event]) => event.eventId);
    expect(ids[0]).toBe(
      'refusal:' +
        createHash('sha256').update('caller-B\0stable-op').digest('hex'),
    );
    expect(ids[1]).toBe(ids[0]);
    expect(new Set(ids).size).toBe(6);
    expect(ids.slice(3)).toEqual(
      Array.from({ length: 4 }, () =>
        expect.stringMatching(/^refusal:[0-9a-f-]{36}$/),
      ),
    );
    expect(recordBypass).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'refusal',
        policy: 'enforce',
        sessionId: 'caller-B',
        laneId: 'codex',
        workspaceRoot: normalizeWorkspaceRoot(process.cwd()),
        hasPinReason: false,
      }),
    );
  });

  it('records only successful new starts and keeps dispatch working without a recorder', async () => {
    const recordBypass = jest.fn();
    const h = harness(SPAWNED);
    h.ptahAPI.route.readSpawnRoutingPolicy = () => 'advise';
    h.ptahAPI.route.recordBypass = recordBypass;
    const args = {
      task: 'audit start',
      cli: 'codex',
      pinReason: 'private reason',
    };
    expect((await call(h, args)).isError).toBe(false);
    expect(recordBypass).toHaveBeenCalledTimes(1);
    expect(recordBypass).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: SPAWNED.agentId,
        kind: 'pinned',
        policy: 'advise',
        hasPinReason: true,
        sessionId: 'caller-B',
        workspaceRoot: normalizeWorkspaceRoot(process.cwd()),
      }),
    );
    expect(JSON.stringify(recordBypass.mock.calls)).not.toContain(
      'private reason',
    );
    h.spawn.mockRejectedValueOnce(new Error('start failed'));
    expect((await call(h, { ...args, force: true })).isError).toBe(true);
    expect((await call(h, { ...args, force: true }, null)).isError).toBe(false);
    expect((await call(h, { cli: 'codex' })).isError).toBe(true);
    h.limits.mockResolvedValue([CODEX_EXHAUSTED]);
    expect((await call(h, { ...args, task: 'audit limit' })).isError).toBe(
      true,
    );
    expect(recordBypass).toHaveBeenCalledTimes(1);
    delete h.ptahAPI.route.recordBypass;
    expect((await call(h, { ...args, force: true })).isError).toBe(false);
  });
});

/** Two identical calls on one stdio dispatcher, which owns the dedupe store. */
async function twiceOverStdio(
  h: Harness,
  args: Record<string, unknown>,
  between?: () => void,
): Promise<ReturnType<typeof resultText>[]> {
  const dispatcher = new AgentToolDispatcher(
    h.ptahAPI,
    quietLogger(),
    'caller-B',
  );
  const request: MCPRequest = {
    jsonrpc: '2.0',
    id: 'limits',
    method: 'tools/call',
  };
  const first = resultText(
    await dispatcher.dispatch('agent_spawn', request, args),
  );
  between?.();
  return [
    first,
    resultText(await dispatcher.dispatch('agent_spawn', request, args)),
  ];
}

async function twiceOverHttp(
  h: Harness,
  args: Record<string, unknown>,
  between?: () => void,
): Promise<ReturnType<typeof resultText>[]> {
  const first = await overHttp(h, args);
  between?.();
  return [first, await overHttp(h, args)];
}

describe.each([
  ['http', twiceOverHttp],
  ['stdio', twiceOverStdio],
] as const)('spawn replay over %s', (transport, twice) => {
  it.each([
    { cli: 'codex' },
    { ptahCliId: 'custom-agent' },
    { cli: 'claude', accountSelection: { kind: 'ambient' } },
    { cli: 'antigravity', nativeConnectionId: 'gemini-api' },
  ])(
    'drops the stale %j pin from the launch and reports it on replay',
    async (pin) => {
      const h = harness({ ...SPAWNED, cli: 'ptah-cli', ptahCliId: 'glm-1' });
      const registry = new UserLanePinRegistry();
      const ignoredLane = pin.ptahCliId ?? pin.cli;
      const inventory = userLaneInventory([
        { id: 'custom-agent', name: 'Custom Helper' },
      ]);
      registry.noteUserMessage(
        { tabId: 'caller-B', text: 'Codex for helper lanes' },
        inventory,
      );
      registry.noteUserMessage(
        { tabId: 'caller-B', text: 'Review the new tests' },
        inventory,
      );
      const route = h.ptahAPI.route;
      route.readSpawnRoutingPolicy = () => 'enforce';
      route.verifyUserPin = (caller, selector) => {
        const id = 'ptahCliId' in selector ? selector.ptahCliId : selector.cli;
        const lane = inventory.find((entry) => entry.id === id);
        return caller && lane
          ? registry.verify([caller], lane, inventory)
          : 'not-named';
      };
      route.recordBypass = jest.fn();
      route.rankForSpawn = jest.fn(async () => ({
        kind: 'chosen' as const,
        executor: { ptahCliId: 'glm-1' },
        facts: { ...fixtureRouting().facts, laneId: 'glm-1' },
        alternative: null,
      }));
      const args = {
        ...pin,
        task: 'Review implementation',
        pinReason: 'private reason',
        model: 'private-model',
        modelTier: 'opus',
        effort: 'high',
      };
      const [first, replay] = await twice(h, args);
      expect(first.isError).toBe(false);
      expect(h.spawn).toHaveBeenCalledTimes(1);
      const [request] = h.spawn.mock.calls[0];
      expect(request.cli).toBeUndefined();
      expect(request.ptahCliId).toBe('glm-1');
      expect(request.model).not.toBe('private-model');
      expect(request.effort).not.toBe('high');
      expect(request.modelTier).toBeUndefined();
      expect(request.accountSelection).toBeUndefined();
      expect(request.nativeConnectionId).toBeUndefined();
      for (const reply of [first, replay]) {
        expect(reply.text).toContain(
          `Ignored pin for ${ignoredLane}. Started glm-1.`,
        );
        expect(reply.text).not.toContain('opus');
        expect(reply.text).toContain('Only the user can name a lane');
        expect(reply.structuredContent).toMatchObject({
          routingWarnings: [
            { code: 'pin-not-user-named', ignoredLane, startedLane: 'glm-1' },
          ],
        });
        expect(JSON.stringify(reply)).not.toContain('private reason');
      }
      expect(replay.text).toContain('Replay of earlier spawn');
      expect(route.recordBypass).toHaveBeenCalledTimes(2);
      expect(route.recordBypass).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'routed',
          eventId: SPAWNED.agentId,
          laneId: 'glm-1',
        }),
      );
      expect(route.recordBypass).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'refusal',
          eventId: 'ignored-pin:' + SPAWNED.agentId,
          laneId: ignoredLane,
        }),
      );
      h.spawn.mockRejectedValueOnce(new Error('launch failed'));
      const call = transport === 'http' ? overHttp : overStdio;
      const failed = await call(h, { ...args, force: true });
      expect(failed.isError).toBe(true);
      expect(h.spawn).toHaveBeenCalledTimes(2);
      expect(route.recordBypass).toHaveBeenCalledTimes(2);
    },
  );

  it('starts the pinned lane when the user names it between two identical calls', async () => {
    const h = harness(SPAWNED);
    let named = false;
    const route = h.ptahAPI.route;
    route.readSpawnRoutingPolicy = () => 'enforce';
    route.verifyUserPin = (_caller, selector) =>
      named && 'cli' in selector && selector.cli === 'codex'
        ? 'named'
        : 'not-named';
    route.rankForSpawn = jest.fn(async ({ pin }) => ({
      kind: 'chosen' as const,
      executor: { cli: pin ?? 'antigravity' },
      facts: { ...fixtureRouting().facts, laneId: pin ?? 'antigravity' },
      alternative: null,
    }));
    const args = {
      cli: 'codex',
      task: `named later over ${transport}`,
      pinReason: 'user asked',
    };
    const [first, second] = await twice(h, args, () => {
      named = true;
    });
    expect(first.text).toContain('Ignored pin for codex');
    expect(second.text).not.toContain('Replay of earlier spawn');
    expect(second.text).not.toContain('Ignored pin');
    expect(h.spawn.mock.calls.map(([request]) => request.cli)).toEqual([
      'antigravity',
      'codex',
    ]);
  });

  it.each([
    ['replays the started lane', {}, 1],
    ['starts the pinned model', { model: 'pinned-model' }, 2],
    ['starts the pinned effort', { effort: 'high' as const }, 2],
  ])(
    '%s when the user names the lane the router already chose',
    async (name, pinned, spawns) => {
      const h = harness(SPAWNED);
      let named = false;
      const route = h.ptahAPI.route;
      route.readSpawnRoutingPolicy = () => 'enforce';
      route.verifyUserPin = () => (named ? 'named' : 'not-named');
      route.rankForSpawn = async () => ({
        kind: 'chosen',
        executor: { cli: 'codex' },
        facts: { ...fixtureRouting().facts, laneId: 'codex' },
        alternative: null,
      });
      const args = {
        cli: 'codex',
        ...pinned,
        task: `same lane ${name} over ${transport}`,
        pinReason: 'user asked',
      };
      const [first, second] = await twice(h, args, () => {
        named = true;
      });
      expect(first.structuredContent).toMatchObject({
        routingWarnings: [
          {
            code: 'pin-not-user-named',
            ignoredLane: 'codex',
            startedLane: 'codex',
          },
        ],
      });
      expect(second.text.includes('Replay of earlier spawn')).toBe(
        spawns === 1,
      );
      expect(h.spawn).toHaveBeenCalledTimes(spawns);
      expect(h.spawn.mock.calls[0][0]).not.toMatchObject({
        model: 'pinned-model',
      });
      if (spawns === 2)
        expect(h.spawn).toHaveBeenLastCalledWith(
          expect.objectContaining(pinned),
          undefined,
        );
    },
  );

  it('keeps the pinned-at-limit warning on an identical retry (PR #1684 review)', async () => {
    const h = harness(SPAWNED);
    h.ptahAPI.route.readSpawnRoutingPolicy = () => 'advise';
    h.ptahAPI.route.rankForSpawn = async () => ({
      kind: 'pin-held',
      reason: 'at-limit',
      executor: { cli: 'codex' },
      ...fixtureRouting('codex'),
    });
    const args = {
      task: `replay keeps warning over ${transport}`,
      cli: 'codex',
      pinReason: 'requires codex',
    };
    const warning = {
      routingWarnings: [{ code: 'pinned-at-limit', lane: 'codex' }],
    };
    const [first, replay] = await twice(h, args);
    expect(first.structuredContent).toMatchObject(warning);
    expect(replay.text).toContain('Replay of earlier spawn');
    expect(h.spawn).toHaveBeenCalledTimes(1);
    expect(replay.structuredContent).toMatchObject(warning);
  });
});

describe.each([
  ['http', overHttp],
  ['stdio', overStdio],
] as const)('enforce spawn over %s', (_transport, call) => {
  it('starts a justified provider pin with the nested parent session', async () => {
    const h = harness(SPAWNED);
    h.ptahAPI.route.readSpawnRoutingPolicy = () => 'enforce';
    const reply = await call(
      h,
      {
        task: 'nested provider',
        ptahCliId: GLM_ROW.ptahCliId,
        pinReason: 'provider required',
      },
      'nested-provider-session',
    );
    expect(reply).toMatchObject({ isError: false });
    expect(h.spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        ptahCliId: GLM_ROW.ptahCliId,
        parentSessionId: 'nested-provider-session',
      }),
      undefined,
    );
  });

  it('refuses before admission and starts a verified override with the nested caller', async () => {
    const h = harness(SPAWNED);
    const facts = fixtureRouting('claude').facts;
    h.ptahAPI.route.readSpawnRoutingPolicy = () => 'enforce';
    h.ptahAPI.route.spawnFacts = () => facts;
    h.ptahAPI.agent.beginSpawn = jest.fn(() => ({
      agentId: SPAWNED.agentId,
      startedAt: SPAWNED.startedAt,
    }));
    const previewContext = jest.fn();
    h.ptahAPI.agent.spawnLimitModel = (request) => {
      previewContext(spawnRouteContext.getStore()?.facts);
      return request.model;
    };
    const execute = jest.fn().mockImplementation(async (_ticket, request) => {
      expect(spawnRouteContext.getStore()?.facts).toMatchObject({
        routeId: facts.routeId,
        phaseId: facts.phaseId,
        laneId: 'codex',
        pinOverride: true,
      });
      expect(request).toMatchObject({
        parentSessionId: 'nested-session',
        cli: 'codex',
        model: 'explicit-model',
      });
      return SPAWNED;
    });
    h.ptahAPI.agent.executeSpawn = execute;
    const args = {
      task: 'nested enforce',
      cli: 'codex',
      model: 'explicit-model',
    };
    const refused = await call(h, { ...args, force: true }, 'nested-session');
    expect(refused).toMatchObject({
      isError: true,
      text: expect.stringContaining('requires a route'),
    });
    expect(h.ptahAPI.agent.beginSpawn).not.toHaveBeenCalled();
    const refusedOverride = await call(
      h,
      { ...args, route: { routeId: facts.routeId, phaseId: facts.phaseId } },
      'nested-session',
    );
    expect(refusedOverride).toMatchObject({
      isError: true,
      text: expect.stringContaining('requires a pinReason'),
    });
    expect(h.ptahAPI.agent.beginSpawn).not.toHaveBeenCalled();
    const started = await call(
      h,
      {
        ...args,
        route: { routeId: facts.routeId, phaseId: facts.phaseId },
        pinReason: 'explicit route override',
      },
      'nested-session',
    );
    expect(execute).toHaveBeenCalledTimes(1);
    expect(previewContext).toHaveBeenLastCalledWith(
      expect.objectContaining({
        pinOverride: true,
        laneId: 'codex',
      }),
    );
    expect(started.structuredContent).toMatchObject({
      routing: {
        facts: {
          routeId: facts.routeId,
          phaseId: facts.phaseId,
          laneId: 'codex',
          source: 'pin',
        },
      },
    });
    expect(JSON.stringify(started.structuredContent)).not.toContain(
      'pinOverride',
    );
    expect(started.structuredContent).not.toHaveProperty('routingBypass');
  });

  it('defaults to enforce when policy reader is absent, allows user-pin reason, and rejects blank/501 reasons', async () => {
    const h = harness(SPAWNED);
    delete h.ptahAPI.route.readSpawnRoutingPolicy;
    const denied = await call(
      h,
      { task: 'unjustified pin', cli: 'codex' },
      'caller-default',
    );
    expect(denied.isError).toBe(true);
    expect(h.spawn).not.toHaveBeenCalled();

    const blank = await call(
      h,
      { task: 'blank pin', cli: 'codex', pinReason: '   ' },
      'caller-default',
    );
    expect(blank.isError).toBe(true);
    expect(h.spawn).not.toHaveBeenCalled();

    const tooLong = await call(
      h,
      { task: 'long pin', cli: 'codex', pinReason: 'x'.repeat(501) },
      'caller-default',
    );
    expect(tooLong.isError).toBe(true);
    expect(h.spawn).not.toHaveBeenCalled();

    const allowed = await call(
      h,
      {
        task: 'user pin',
        cli: 'codex',
        pinReason: 'user: explicitly requested this lane',
      },
      'caller-default',
    );
    expect(allowed.isError).toBe(false);
    expect(h.spawn).toHaveBeenCalledTimes(1);
  });
});

describe.each([
  ['http', overHttp],
  ['stdio', overStdio],
] as const)('I6 spawn over %s', (_transport, call) => {
  it.each(['off', 'advise', 'enforce'] as const)(
    'gates the effective pinned model and allows the sibling retry in %s',
    async (policy) => {
      const h = harness(SPAWNED);
      const row = {
        ...CODEX_ROW,
        cli: 'antigravity' as const,
        name: 'Antigravity',
      };
      const limit = codexLane({
        windows: [
          {
            ...NEAR_WINDOW,
            used: { kind: 'percent', percent: 100 },
            modelScope: 'antigravity/claude-gpt',
          },
          {
            ...NEAR_WINDOW,
            used: { kind: 'percent', percent: 0 },
            modelScope: 'antigravity/gemini',
          },
        ],
      });
      h.list.mockResolvedValue([row]);
      if (!limit.owner || !limit.snapshot)
        throw new Error('Missing test quota ownership');
      const owner = { ...limit.owner, providerId: 'antigravity' };
      h.limits.mockResolvedValue([
        { ...limit, row, owner, snapshot: { ...limit.snapshot, owner } },
      ]);
      const model = 'claude-opus-4';
      const sibling = {
        laneId: 'antigravity',
        model: 'gemini-3-pro',
        effort: 'high',
        total: 70,
      };
      const rankForSpawn = jest.fn(
        async ({ requestModel }: { requestModel?: string }) => {
          const facts = {
            ...fixtureRouting('antigravity').facts,
            model: requestModel ?? 'lane-default',
          };
          const executor = { cli: 'antigravity' };
          return requestModel === sibling.model
            ? { kind: 'chosen', facts, executor, alternative: null }
            : {
                kind: 'pin-held',
                facts,
                executor,
                reason: 'at-limit',
                alternative: sibling,
              };
        },
      );
      h.ptahAPI.route.readSpawnRoutingPolicy = () => policy;
      h.ptahAPI.route.rankForSpawn =
        rankForSpawn as PtahAPI['route']['rankForSpawn'];
      h.ptahAPI.agent.spawnLimitModel = (request) => request.model ?? model;
      const clock = jest.spyOn(Date, 'now').mockReturnValue(NOW);
      try {
        const args = {
          task: 'pool-bound',
          cli: 'antigravity',
          pinReason: 'requires this lane',
        };
        const refused = await call(h, args);
        expect(refused.isError).toBe(true);
        expect(h.spawn).not.toHaveBeenCalled();
        if (policy === 'off') {
          expect(refused.text).not.toContain('Retry this lane');
          expect(rankForSpawn).not.toHaveBeenCalled();
        } else {
          expect(refused.text).toMatch(
            /Retry this lane with "model": "gemini-3-pro"\.[\s\S]*Alternatives/,
          );
          expect(rankForSpawn).toHaveBeenCalledWith(
            expect.objectContaining({ requestModel: model }),
            expect.any(Function),
          );
        }
        const forced = await call(h, { ...args, force: true, model });
        expect(forced.isError).toBe(false);
        expect(h.spawn).toHaveBeenLastCalledWith(
          expect.objectContaining({ cli: 'antigravity', model }),
          true,
        );
        if (policy !== 'off') {
          expect(forced.structuredContent).toMatchObject({
            routingBypass: { pinHeld: true, alternative: sibling },
          });
          // R21.2: the pin proceeds and the reply carries the structured warning.
          expect(forced.structuredContent).toMatchObject({
            routingWarnings: [
              {
                code: 'pinned-at-limit',
                lane: 'antigravity',
                alternative: sibling,
              },
            ],
          });
        }
        rankForSpawn.mockResolvedValueOnce({
          kind: 'pin-held',
          reason: 'at-limit',
          executor: { cli: 'antigravity' },
          facts: {
            ...fixtureRouting('antigravity').facts,
            model: 'claude-sonnet-4',
          },
          alternative: { ...sibling, model: 'claude-opus-4' },
        });
        const control = await call(h, { ...args, model: 'claude-sonnet-4' });
        expect(control.isError).toBe(true);
        expect(control.text).not.toContain('Retry this lane');
        const retry = await call(h, { ...args, model: sibling.model });
        expect(retry.isError).toBe(false);
        expect(h.spawn).toHaveBeenLastCalledWith(
          expect.objectContaining({ model: sibling.model }),
          undefined,
        );
      } finally {
        clock.mockRestore();
      }
    },
  );
});

describe('spawn reply deadline', () => {
  afterEach(() => jest.useRealTimers());

  it('admits only one of two concurrent HTTP spawns for the last slot', async () => {
    jest.useFakeTimers();
    const h = harness(SPAWNED);
    let admitted = false;
    h.ptahAPI.agent.beginSpawn = jest.fn(() => {
      if (admitted)
        throw new Error('Maximum concurrent agent limit reached (1)');
      admitted = true;
      return { agentId: SPAWNED.agentId, startedAt: SPAWNED.startedAt };
    });
    h.ptahAPI.agent.executeSpawn = jest.fn(
      () => new Promise<SpawnAgentResult>(() => undefined),
    );
    h.ptahAPI.agent.failSpawn = jest.fn();
    h.ptahAPI.agent.markSpawnReplied = jest.fn(() => true);
    const first = overHttp(h, { task: 'first', cli: 'codex' });
    const second = overHttp(h, { task: 'second', cli: 'codex' });
    await jest.advanceTimersByTimeAsync(2_000);
    expect((await first).isError).toBe(false);
    expect((await second).isError).toBe(true);
    expect(h.ptahAPI.agent.beginSpawn).toHaveBeenCalledTimes(2);
    expect(h.ptahAPI.agent.executeSpawn).toHaveBeenCalledTimes(1);
  });

  it('returns a starting reply with structured routing bypass over stdio at the deadline', async () => {
    jest.useFakeTimers();
    const h = harness(SPAWNED);
    const recordBypass = jest.fn();
    h.ptahAPI.route.recordBypass = recordBypass;
    let finish: (result: SpawnAgentResult) => void = () => {
      throw new Error('missing resolver');
    };
    const pending = new Promise<SpawnAgentResult>((resolve) => {
      finish = resolve;
    });
    h.ptahAPI.agent.beginSpawn = jest.fn(() => ({
      agentId: SPAWNED.agentId,
      startedAt: SPAWNED.startedAt,
    }));
    h.ptahAPI.agent.executeSpawn = jest.fn(() => pending);
    h.ptahAPI.agent.failSpawn = jest.fn();
    h.ptahAPI.agent.markSpawnReplied = jest.fn(() => true);
    h.ptahAPI.route.readSpawnRoutingPolicy = () => 'advise';
    const reply = overStdio(h, {
      task: 'stdio-deadline',
      cli: 'codex',
      pinReason: 'pending private reason',
    });
    await jest.advanceTimersByTimeAsync(2_000);
    const result = await reply;
    expect(result.text).toContain('starting');
    expect(result.text).not.toContain('Spawn gate unavailable');
    expect(result.structuredContent).toMatchObject({
      routingBypass: { pinReason: 'pending private reason' },
    });
    expect(result.text).not.toContain('pending private reason');
    expect(h.ptahAPI.agent.executeSpawn).toHaveBeenCalledWith(
      expect.anything(),
      expect.not.objectContaining({ pinReason: expect.anything() }),
      undefined,
    );
    expect(h.ptahAPI.agent.markSpawnReplied).toHaveBeenCalledTimes(1);
    expect(recordBypass).not.toHaveBeenCalled();
    finish(SPAWNED);
    await jest.advanceTimersByTimeAsync(0);
    expect(recordBypass).toHaveBeenCalledTimes(1);
  });

  it('returns the running result when execution finishes before the deadline', async () => {
    jest.useFakeTimers();
    const h = harness(SPAWNED);
    h.ptahAPI.agent.beginSpawn = jest.fn(() => ({
      agentId: SPAWNED.agentId,
      startedAt: SPAWNED.startedAt,
    }));
    h.ptahAPI.agent.executeSpawn = jest.fn(async () => SPAWNED);
    h.ptahAPI.agent.failSpawn = jest.fn();
    h.ptahAPI.agent.markSpawnReplied = jest.fn(() => true);
    const result = await overHttp(h, { task: 'fast-deadline', cli: 'codex' });
    expect(result.isError).toBe(false);
    expect(result.text).toContain('## Agent Spawned');
    expect(result.text).not.toContain('still starting');
    expect(h.ptahAPI.agent.executeSpawn).toHaveBeenCalledTimes(1);
  });

  it('refuses a blocked lane after synchronous admission without a signal', async () => {
    jest.useFakeTimers();
    const h = harness(SPAWNED);
    h.limits.mockResolvedValue([CODEX_EXHAUSTED]);
    h.ptahAPI.agent.beginSpawn = jest.fn(() => ({
      agentId: SPAWNED.agentId,
      startedAt: SPAWNED.startedAt,
    }));
    h.ptahAPI.agent.executeSpawn = jest.fn(async () => SPAWNED);
    h.ptahAPI.agent.failSpawn = jest.fn();
    h.ptahAPI.agent.markSpawnReplied = jest.fn(() => true);
    const result = await overHttp(h, { task: 'limit-deadline', cli: 'codex' });
    expect(result.isError).toBe(true);
    expect(h.ptahAPI.agent.beginSpawn).toHaveBeenCalledTimes(1);
    expect(h.ptahAPI.agent.executeSpawn).not.toHaveBeenCalled();
    expect(h.ptahAPI.agent.failSpawn).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: SPAWNED.agentId }),
      expect.any(Error),
    );
  });

  it('keeps a late execution rejection observed after the starting reply', async () => {
    jest.useFakeTimers();
    const h = harness(SPAWNED);
    let fail: (error: Error) => void = () => {
      throw new Error('missing rejecter');
    };
    const pending = new Promise<SpawnAgentResult>((_resolve, reject) => {
      fail = reject;
    });
    h.ptahAPI.agent.beginSpawn = jest.fn(() => ({
      agentId: SPAWNED.agentId,
      startedAt: SPAWNED.startedAt,
    }));
    h.ptahAPI.agent.executeSpawn = jest.fn(() => pending);
    h.ptahAPI.agent.failSpawn = jest.fn();
    h.ptahAPI.agent.markSpawnReplied = jest.fn(() => true);
    const reply = overHttp(h, { task: 'late-failure', cli: 'codex' });
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(2_000);
    expect((await reply).text).toContain('starting');
    fail(new Error('late failure'));
    await jest.advanceTimersByTimeAsync(0);
    expect(h.ptahAPI.agent.executeSpawn).toHaveBeenCalledTimes(1);
  });

  it('does not extend the reply past the deadline for auto lane limit text', async () => {
    jest.useFakeTimers();
    const h = harness(SPAWNED);
    h.limits.mockImplementation(() => new Promise(() => undefined));
    h.ptahAPI.agent.beginSpawn = jest.fn(() => ({
      agentId: SPAWNED.agentId,
      startedAt: SPAWNED.startedAt,
    }));
    h.ptahAPI.agent.executeSpawn = jest.fn(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(SPAWNED), 1_700);
        }),
    );
    h.ptahAPI.agent.failSpawn = jest.fn();
    h.ptahAPI.agent.markSpawnReplied = jest.fn(() => true);
    let settled = false;
    const reply = overHttp(h, { task: 'auto-deadline' });
    void reply.then(() => {
      settled = true;
    });
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(settled).toBe(true);
    expect((await reply).isError).toBe(false);
  });

  it('admits immediately, replies starting at the deadline, and replays the same lane', async () => {
    jest.useFakeTimers();
    const h = harness(SPAWNED);
    const recordBypass = jest.fn();
    h.ptahAPI.route.recordBypass = recordBypass;
    let finish: (result: SpawnAgentResult) => void = () => {
      throw new Error('missing resolver');
    };
    const pending = new Promise<SpawnAgentResult>((resolve) => {
      finish = resolve;
    });
    h.ptahAPI.agent.beginSpawn = jest.fn(() => ({
      agentId: SPAWNED.agentId,
      startedAt: SPAWNED.startedAt,
    }));
    h.ptahAPI.agent.executeSpawn = jest.fn(() => pending);
    h.ptahAPI.agent.failSpawn = jest.fn();
    h.ptahAPI.agent.markSpawnReplied = jest.fn(() => true);
    h.ptahAPI.agent.status = jest.fn(async () => ({
      ...SPAWNED,
      status: 'starting' as const,
      task: 'deadline-test',
      workingDirectory: process.cwd(),
    }));
    const reply = overHttp(h, {
      task: 'deadline-test',
      cli: 'codex',
      idempotencyKey: 'deadline-test',
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(h.ptahAPI.agent.beginSpawn).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(2_000);
    const result = await reply;
    expect(result.isError).toBe(false);
    expect(result.text).toContain('starting');
    const replay = await overHttp(h, {
      task: 'deadline-test',
      cli: 'codex',
      idempotencyKey: 'deadline-test',
    });
    expect(replay.text).toContain(SPAWNED.agentId);
    expect(h.ptahAPI.agent.beginSpawn).toHaveBeenCalledTimes(1);
    expect(recordBypass).not.toHaveBeenCalled();
    finish(SPAWNED);
    await jest.advanceTimersByTimeAsync(0);
    expect(recordBypass).toHaveBeenCalledTimes(1);
  });
});

describe.each([
  ['protocol', overHttp],
  ['stdio', overStdio],
] as const)('ptah_agent_spawn limit block over %s', (_name, call) => {
  const expectedSpawn =
    _name === 'protocol'
      ? { ...SPAWNED, routing: fixtureRouting('codex') }
      : SPAWNED;

  it.each([null, '   ', 'caller-B'])(
    'records only the verified caller identity (%p)',
    async (caller) => {
      const h = harness(SPAWNED);
      const logger = quietLogger();
      const result = await call(h, { task: 'Review' }, caller, logger);
      const owner = caller?.trim() || undefined;
      expect(h.spawn).toHaveBeenCalledWith(
        expect.objectContaining({ parentSessionId: owner }),
        undefined,
      );
      const sentence =
        _name === 'protocol'
          ? 'No parent session or exclusive external owner: completion delivery is unavailable. Re-check with ptah_agent_status / ptah_agent_read at most 5 times, each at least 60 s apart.'
          : 'External completion: check the next tool result for a Completion ID block, or re-check with agent_status / agent_read at most 5 times, each at least 60 s apart.';
      expect(result.text.includes(sentence)).toBe(!owner);
      if (!owner) {
        expect(logger.warn).toHaveBeenCalledWith(
          expect.any(String),
          ...(_name === 'protocol' ? ['CodeExecutionMCP'] : []),
          expect.objectContaining({
            transport: _name === 'protocol' ? 'http' : 'stdio',
            agentId: SPAWNED.agentId,
          }),
        );
      }
    },
  );
  it('checks a named lane before the spawn and appends its block once', async () => {
    const h = harness(SPAWNED);
    const { text, isError } = await call(h, { task: 'Review', cli: 'codex' });

    expect(isError).toBe(false);
    expect(text).toContain('## Agent Spawned');
    expect(text).toContain(CODEX_STATE);
    expect(text).toContain('The spawn was still started.');
    expect(h.list.mock.invocationCallOrder[0]).toBeLessThan(
      h.spawn.mock.invocationCallOrder[0],
    );
    expect(h.limits).toHaveBeenCalledTimes(1);
    expect(h.limits).toHaveBeenCalledWith([CODEX_ROW, GLM_ROW], {
      includeLocalEvidence: true,
    });
  });

  it('checks the protocol-ranked lane before spawn and the stdio auto-detected lane after spawn', async () => {
    const h = harness(SPAWNED);
    if (_name === 'stdio') h.ptahAPI.route.readSpawnRoutingPolicy = () => 'off';
    const { isError } = await call(h, { task: 'Review' });

    expect(isError).toBe(false);
    const lookupOrder = h.list.mock.invocationCallOrder[0];
    const spawnOrder = h.spawn.mock.invocationCallOrder[0];
    if (_name === 'protocol') {
      expect(lookupOrder).toBeLessThan(spawnOrder);
      expect(h.spawn.mock.calls[0]?.[0].cli).toBe('codex');
    } else {
      expect(lookupOrder).toBeGreaterThan(spawnOrder);
    }
  });

  it('passes the requested model on the target row only', async () => {
    const h = harness(SPAWNED);
    await call(h, { task: 'Review', cli: 'codex', model: 'm-1' });

    expect(h.limits).toHaveBeenCalledWith(
      [{ ...CODEX_ROW, model: 'm-1' }, GLM_ROW],
      { includeLocalEvidence: true },
    );
  });

  it('keeps the text byte-identical when agent.limits is absent', async () => {
    const h = harness(SPAWNED);
    if (_name === 'stdio') h.ptahAPI.route.readSpawnRoutingPolicy = () => 'off';
    const agent = h.ptahAPI.agent as { limits?: unknown };
    delete agent.limits;
    const { text, isError } = await call(h, {
      task: 'Review',
      cli: 'codex',
      force: true,
    });

    expect(isError).toBe(false);
    expect(h.spawn).toHaveBeenCalledTimes(1);
    expect(h.list).not.toHaveBeenCalled();
    expect(text).toBe(formatAgentSpawn(expectedSpawn));
  });

  it('spawns an unknown lane with the one-line note', async () => {
    const h = harness(ROLE_ERROR);
    const { text } = await call(h, {
      task: 'Review',
      ptahCliId: 'glm-1',
      role: 'reviewer',
    });

    expect(h.spawn).toHaveBeenCalledTimes(1);
    expect(text).toContain(
      '> Note: limit state unknown (limit lookup timed out); attempted without a limit check.',
    );
  });

  it('shows the same Limit state on a role failure as on success', async () => {
    const h = harness(ROLE_ERROR);
    const { text, isError } = await call(h, {
      task: 'Review',
      cli: 'codex',
      role: 'reviewer',
    });

    expect(isError).toBe(true);
    expect(text).toContain('role unknown_role: no role named x');
    expect(text).toContain(CODEX_STATE);
    expect(text).toContain('The spawn was still attempted.');
  });

  it('shows the Limit state on a command-line-too-long failure', async () => {
    const h = harness(TOO_LONG);
    const { text, isError } = await call(h, { task: 'Review', cli: 'codex' });

    expect(isError).toBe(true);
    expect(text).toMatch(
      /command line too long \(9000 against a limit of 8191\)/,
    );
    expect(text).toContain(CODEX_STATE);
  });

  it('resolves a failed Ptah CLI spawn to its own lane by ptahCliId', async () => {
    const h = harness(ROLE_ERROR);
    const { text } = await call(h, {
      task: 'Review',
      ptahCliId: 'glm-1',
      role: 'reviewer',
    });

    expect(text).toContain(GLM_STATE);
    expect(text).not.toContain(CODEX_STATE);
  });

  it('keeps a role failure text unchanged when the lookup throws', async () => {
    const h = harness(ROLE_ERROR);
    h.limits.mockRejectedValue(new Error('lookup down'));
    const { text, isError } = await call(h, {
      task: 'Review',
      cli: 'codex',
      role: 'reviewer',
    });

    expect(isError).toBe(true);
    expect(text).toMatch(/role unknown_role: no role named x$/);
    expect(text).not.toContain('Limit state');
  });

  it('refuses a spawn under an active cooldown', async () => {
    const h = harness(SPAWNED);
    h.limits.mockResolvedValue([CODEX_COOLDOWN, GLM_TIMED_OUT]);
    const { text, isError } = await call(h, { task: 'Review', cli: 'codex' });

    expect(h.spawn).not.toHaveBeenCalled();
    expect(isError).toBe(true);
    expect(text).toContain('agent_spawn refused:');
    expect(text).toContain('cooldown');
    expect(text).toContain('Nothing was spawned');
  });

  it('refuses an exhausted lane and lists alternatives', async () => {
    const h = harness(SPAWNED);
    h.limits.mockResolvedValue([CODEX_EXHAUSTED, GLM_TIMED_OUT]);
    const { text, isError } = await call(h, { task: 'Review', cli: 'codex' });

    expect(h.spawn).not.toHaveBeenCalled();
    expect(isError).toBe(true);
    expect(text).toContain('agent_spawn refused:');
    expect(text).toContain('Nothing was spawned');
    expect(text).toContain('### Alternatives by limit state');
  });

  it('allows force past the gate without forwarding it to agent.spawn', async () => {
    const h = harness(SPAWNED);
    h.limits.mockResolvedValue([CODEX_EXHAUSTED, GLM_TIMED_OUT]);
    const { text, isError } = await call(h, {
      task: 'Review',
      cli: 'codex',
      force: true,
    });

    expect(isError).toBe(false);
    expect(h.spawn).toHaveBeenCalledTimes(1);
    expect(h.spawn.mock.calls[0]?.[0]).not.toHaveProperty('force');
    expect(text).toContain('The spawn was forced past the limit gate.');
    expect(h.limits).toHaveBeenCalledTimes(1);
  });

  it('F52: a failed lookup never blocks the spawn', async () => {
    const h = harness(SPAWNED);
    if (_name === 'stdio') h.ptahAPI.route.readSpawnRoutingPolicy = () => 'off';
    h.limits.mockRejectedValue(new Error('lookup down'));
    const { text, isError } = await call(h, { task: 'Review', cli: 'codex' });

    expect(h.spawn).toHaveBeenCalledTimes(1);
    expect(isError).toBe(false);
    expect(text).toBe(formatAgentSpawn(expectedSpawn));
  });

  it('keeps the success text unchanged when the lookup throws', async () => {
    const h = harness(SPAWNED);
    if (_name === 'stdio') h.ptahAPI.route.readSpawnRoutingPolicy = () => 'off';
    h.list.mockRejectedValue(new Error('detection down'));
    const { text, isError } = await call(h, { task: 'Review', cli: 'codex' });

    expect(isError).toBe(false);
    expect(text).toBe(formatAgentSpawn(expectedSpawn));
  });
});

describe('ptah_agent_spawn generic failure', () => {
  it('protocol: still re-throws to the generic handler after the pre-spawn lookup', async () => {
    const h = harness(new Error('no slot'));
    const { text, isError } = await overHttp(h, {
      task: 'Review',
      cli: 'codex',
    });

    expect(isError).toBe(true);
    expect(text).toBe('Tool ptah_agent_spawn failed: no slot');
    expect(h.list).toHaveBeenCalledTimes(1);
    expect(h.limits).toHaveBeenCalledTimes(1);
  });

  it('stdio: still answers agent_spawn failed, with the target lane block', async () => {
    const h = harness(new Error('no slot'));
    const { text, isError } = await overStdio(h, {
      task: 'Review',
      cli: 'codex',
    });

    expect(isError).toBe(true);
    expect(text.startsWith('agent_spawn failed: no slot\n\n')).toBe(true);
    expect(text).toContain(CODEX_STATE);
  });

  it('stdio: keeps the generic text unchanged when the lookup throws', async () => {
    const h = harness(new Error('no slot'));
    h.limits.mockRejectedValue(new Error('lookup down'));
    const { text } = await overStdio(h, { task: 'Review', cli: 'codex' });

    expect(text).toBe('agent_spawn failed: no slot');
  });
});

it('stdio refusal carries the lane-at-limit machine-readable state', async () => {
  const h = harness(SPAWNED);
  h.limits.mockResolvedValue([CODEX_COOLDOWN, GLM_TIMED_OUT]);
  const dispatcher = new AgentToolDispatcher(h.ptahAPI, quietLogger());
  const response = await dispatcher.dispatch(
    'agent_spawn',
    { jsonrpc: '2.0', id: 'gate', method: 'tools/call' },
    { task: 'Review', cli: 'codex' },
  );
  const result = response?.result as
    { structuredContent?: Record<string, unknown> } | undefined;

  expect(result?.structuredContent).toMatchObject({
    ptah_code: 'mcp_tool_failed',
    tool: 'agent_spawn',
    state: 'lane_at_limit',
    reason: 'cooldown',
    resetsAt: new Date(
      CODEX_COOLDOWN.snapshot?.cooldown?.until ?? 0,
    ).toISOString(),
  });
  expect(h.spawn).not.toHaveBeenCalled();
});

describe('stdio spawn limits under enforce (PR4 M2, M5)', () => {
  it('ranks unpinned spawns before limit check and enforces limits on the ranked lane', async () => {
    const h = harness(SPAWNED);
    h.ptahAPI.route.readSpawnRoutingPolicy = () => 'enforce';
    const { isError } = await overStdio(h, { task: 'Review' });
    expect(isError).toBe(false);
    expect(h.spawn).toHaveBeenCalledTimes(1);
    expect(h.spawn.mock.calls[0]?.[0].cli).toBe('codex');
    expect(h.list.mock.invocationCallOrder[0]).toBeLessThan(
      h.spawn.mock.invocationCallOrder[0],
    );

    const limited = harness(SPAWNED);
    limited.ptahAPI.route.readSpawnRoutingPolicy = () => 'enforce';
    limited.limits.mockResolvedValue([CODEX_COOLDOWN, GLM_TIMED_OUT]);
    const refused = await overStdio(limited, { task: 'Review' });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toMatchObject({ state: 'lane_at_limit' });
    expect(limited.spawn).not.toHaveBeenCalled();
  });

  it('refuses unjustified pins before limit check and gates reasoned pins under enforce', async () => {
    const h = harness(SPAWNED);
    h.ptahAPI.route.readSpawnRoutingPolicy = () => 'enforce';
    const denied = await overStdio(h, { task: 'Review', cli: 'codex' });
    expect(denied.isError).toBe(true);
    expect(denied.structuredContent).toMatchObject({
      state: 'policy-unjustified-pin',
    });
    expect(h.limits).not.toHaveBeenCalled();
    expect(h.spawn).not.toHaveBeenCalled();

    const limited = harness(SPAWNED);
    limited.ptahAPI.route.readSpawnRoutingPolicy = () => 'enforce';
    limited.limits.mockResolvedValue([CODEX_COOLDOWN, GLM_TIMED_OUT]);
    const atLimit = await overStdio(limited, {
      task: 'Review',
      cli: 'codex',
      pinReason: 'user: explicitly requested codex',
    });
    expect(atLimit.isError).toBe(true);
    expect(atLimit.structuredContent).toMatchObject({ state: 'lane_at_limit' });
    expect(limited.spawn).not.toHaveBeenCalled();

    const forced = await overStdio(limited, {
      task: 'Review',
      cli: 'codex',
      pinReason: 'user: explicitly requested codex',
      force: true,
    });
    expect(forced.isError).toBe(false);
    expect(limited.spawn).toHaveBeenCalledTimes(1);
  });

  it('survives failed limit/list lookup and absent agent.limits on reasoned stdio pins under enforce', async () => {
    const failedLookup = harness(SPAWNED);
    failedLookup.ptahAPI.route.readSpawnRoutingPolicy = () => 'enforce';
    failedLookup.limits.mockRejectedValue(new Error('lookup down'));
    const r1 = await overStdio(failedLookup, {
      task: 'Review',
      cli: 'codex',
      pinReason: 'user: explicitly requested codex',
    });
    expect(r1.isError).toBe(false);
    expect(failedLookup.spawn).toHaveBeenCalledTimes(1);

    const absentLimits = harness(SPAWNED);
    absentLimits.ptahAPI.route.readSpawnRoutingPolicy = () => 'enforce';
    delete (absentLimits.ptahAPI.agent as { limits?: unknown }).limits;
    const r2 = await overStdio(absentLimits, {
      task: 'Review',
      cli: 'codex',
      pinReason: 'user: explicitly requested codex',
    });
    expect(r2.isError).toBe(false);
    expect(absentLimits.spawn).toHaveBeenCalledTimes(1);
  });

  it('surfaces coded refusal states on stdio for expired and foreign routes', async () => {
    const h = harness(SPAWNED);
    h.ptahAPI.route.readSpawnRoutingPolicy = () => 'enforce';
    h.ptahAPI.route.spawnFacts = () => null;
    h.ptahAPI.route.routeOwnership = () => 'foreign';
    const foreign = await overStdio(h, {
      task: 'Review',
      route: { routeId: 'r-other', phaseId: 'build' },
    });
    expect(foreign.isError).toBe(true);
    expect(foreign.structuredContent).toMatchObject({ state: 'foreign-route' });
    expect(h.spawn).not.toHaveBeenCalled();
  });
});

/**
 * `ptah_agent_list` holds the same enrichment-only invariant as spawn: a
 * throwing `agent.limits` leaves the list text exactly as it is without a
 * lookup (review phase 5, finding 2).
 */
describe('ptah_agent_list when the limit lookup throws', () => {
  const ROLES = ['reviewer'];

  function listHarness(limits: AgentNamespace['limits']): PtahAPI {
    const agent: Pick<AgentNamespace, 'list' | 'listRoles' | 'limits'> = {
      list: async () => [CODEX_ROW, GLM_ROW],
      listRoles: async () => ROLES,
      limits,
    };
    return { agent: agent as AgentNamespace } as PtahAPI;
  }

  async function listOverHttp(ptahAPI: PtahAPI) {
    const deps: ProtocolHandlerDependencies = {
      ptahAPI,
      permissionPromptService:
        {} as ProtocolHandlerDependencies['permissionPromptService'],
      logger: quietLogger(),
    };
    return resultText(
      await handleMCPRequest(
        {
          jsonrpc: '2.0',
          id: 'list',
          method: 'tools/call',
          params: { name: 'ptah_agent_list', arguments: {} },
        },
        deps,
      ),
    );
  }

  it('opts in only the list path to the CLI fallback and local evidence (TASK_2026_2405, U7)', async () => {
    const limits = jest.fn(async () => [CODEX_COOLDOWN, GLM_TIMED_OUT]);
    await listOverHttp(listHarness(limits));
    expect(limits).toHaveBeenCalledWith([CODEX_ROW, GLM_ROW], {
      allowCliFallback: true,
      includeLocalEvidence: true,
    });
  });

  async function listOverStdio(ptahAPI: PtahAPI) {
    const dispatcher = new AgentToolDispatcher(ptahAPI, quietLogger());
    return resultText(
      await dispatcher.dispatch(
        'agent_list',
        { jsonrpc: '2.0', id: 'list', method: 'tools/call' },
        {},
      ),
    );
  }

  it('stdio agent_list asks for local evidence but not the CLI fallback (T6, U7)', async () => {
    const limits = jest.fn(async () => [CODEX_COOLDOWN, GLM_TIMED_OUT]);
    await listOverStdio(listHarness(limits));
    expect(limits).toHaveBeenCalledWith([CODEX_ROW, GLM_ROW], {
      includeLocalEvidence: true,
    });
  });

  const throwing: ReadonlyArray<[string, AgentNamespace['limits']]> = [
    [
      'rejects',
      async () => {
        throw new Error('lookup down');
      },
    ],
    [
      'throws synchronously',
      () => {
        throw new Error('lookup down');
      },
    ],
  ];

  describe.each([
    ['protocol', listOverHttp],
    ['stdio', listOverStdio],
  ] as const)('over %s', (_name, call) => {
    it.each(throwing)(
      'keeps the list text unchanged when the lookup %s',
      async (_how, limits) => {
        const { text, isError } = await call(listHarness(limits));

        expect(isError).toBe(false);
        expect(text).toBe(formatAgentList([CODEX_ROW, GLM_ROW], ROLES));
        expect(text).not.toContain('Limit state');
      },
    );
  });
});

describe('Claude resume limit gate across transports', () => {
  const AMBIENT_OWNER: QuotaOwnerRef = {
    providerId: 'anthropic',
    identityKind: 'account',
    key: 'anthropic#account:ambient',
    label: 'Ambient',
  };
  const UNKNOWN_OWNER: QuotaOwnerRef = {
    providerId: 'anthropic',
    identityKind: 'unknown',
    key: 'anthropic#unknown:login',
    label: 'Unknown login',
  };
  const CLAUDE_ROW: CliDetectionResult = {
    cli: 'claude',
    installed: true,
    messagingMode: 'queue',
  };
  const OWNER_A = {
    providerId: 'anthropic',
    identityKind: 'account' as const,
    key: 'anthropic#account:a',
    label: 'Account A',
  };
  const OWNER_B = {
    providerId: 'anthropic',
    identityKind: 'account' as const,
    key: 'anthropic#account:b',
    label: 'Account B',
  };
  const ROOM_WINDOW: PlanLimitWindow = {
    ...NEAR_WINDOW,
    used: { kind: 'percent', percent: 10 },
    resetsAt: NOW + 4 * 60 * MIN,
  };
  /** A usage-limit stop of an ambient Claude lane with a parsed future reset. */
  const STOP_ON_A: AgentProcessInfo = {
    agentId: 'claude-old' as AgentId,
    cli: 'claude',
    task: 'earlier run',
    workingDirectory: '.',
    status: 'failed',
    startedAt: new Date(NOW - 2 * 60 * MIN).toISOString(),
    completedAt: new Date(NOW - 2 * 60 * MIN).toISOString(),
    stopReason: 'usage-limit',
    stopResetAt: NOW + 3 * 60 * MIN,
    stopWindowKind: 'five_hour',
    stopResetSource: 'error-derived',
    quotaOwner: OWNER_A,
  };
  /** A stop whose run never recorded its owner. */
  const { quotaOwner: _recorded, ...STOP_WITHOUT_OWNER } = STOP_ON_A;
  const NAMED_BINDING = {
    version: 1,
    provider: 'claude',
    profileId: 'profile-a',
    runId: 'run12345',
    routeRevision: 0,
    authEpoch: 0,
    routeFingerprint: 'a'.repeat(64),
    identity: { kind: 'known', ownerKey: 'b'.repeat(64) },
  };

  function resumeHarness(options: {
    readonly storedProfileId?: string | null;
    readonly exhaustedOwners?: readonly QuotaOwnerRef[];
    /** Owners the ledger confirms room for (a fresh, low-usage window). */
    readonly roomOwners?: readonly QuotaOwnerRef[];
    /** The login the lookup resolves for an unbound lane; default ambient. */
    readonly currentOwner?: QuotaOwnerRef;
    /** Agent records the local evidence reads stops from. */
    readonly agentRecords?: readonly AgentProcessInfo[];
    readonly resumeRecord: NonNullable<AgentNamespace['resumeRecord']>;
  }): Harness {
    const lookup = new LaneLimitLookupService(
      quietLogger(),
      {
        resolveOwnerForLane: jest.fn(async (cli) =>
          cli === 'claude'
            ? (options.currentOwner ?? AMBIENT_OWNER)
            : undefined,
        ),
        ownerForPtahCliKey: jest.fn(async () => undefined),
        lastLaneOwner: jest.fn(() => undefined),
      } as unknown as ConstructorParameters<typeof LaneLimitLookupService>[1],
      { getOwnerSnapshot: jest.fn() } as unknown as ConstructorParameters<
        typeof LaneLimitLookupService
      >[2],
      {
        snapshotFor: jest.fn((key: string) => {
          const room = (options.roomOwners ?? []).find(
            (candidate) => candidate.key === key,
          );
          if (room) {
            return {
              owner: room,
              status: 'available',
              windowSetEstablished: true,
              windows: [ROOM_WINDOW],
              ownerEvidence: [],
            };
          }
          const owner = (options.exhaustedOwners ?? [AMBIENT_OWNER]).find(
            (candidate) => candidate.key === key,
          );
          return owner
            ? {
                owner,
                windows: [],
                ownerEvidence: [{ observedAt: NOW, source: 'error-derived' }],
              }
            : undefined;
        }),
      } as unknown as ConstructorParameters<typeof LaneLimitLookupService>[3],
      {
        readStoredSelection: jest.fn(async () => ({
          profileId: options.storedProfileId ?? null,
        })),
      },
      { workspaceRoot: () => '.' },
    );
    const spawn = jest.fn<
      Promise<SpawnAgentResult>,
      [SpawnAgentRequest, boolean | undefined]
    >(async () => ({
      agentId: 'claude-1' as AgentId,
      cli: 'claude',
      status: 'running',
      startedAt: new Date(NOW).toISOString(),
    }));
    const list = jest.fn<Promise<CliDetectionResult[]>, []>(async () => [
      CLAUDE_ROW,
    ]);
    // Like the real namespace: local evidence only when the caller opts in.
    const limits = jest.fn(
      async (
        rows: readonly CliDetectionResult[],
        limitOptions?: { readonly includeLocalEvidence?: boolean },
      ) => {
        const results = await lookup.lookup(rows);
        if (!limitOptions?.includeLocalEvidence) return results;
        return attachLaneEvidence(
          results,
          {
            getOutcomeReader: () => ({ recentOutcomes: async () => [] }),
            listAgentRecords: () => options.agentRecords ?? [],
            logger: {},
          },
          { now: NOW },
        );
      },
    );
    const agent: Pick<
      AgentNamespace,
      'spawn' | 'list' | 'limits' | 'resumeRecord'
    > = {
      spawn,
      list,
      limits,
      resumeRecord: options.resumeRecord,
    };
    return {
      spawn,
      list,
      limits: limits as unknown as Harness['limits'],
      ptahAPI: {
        agent: agent as AgentNamespace,
        route: {
          decide: jest.fn(),
          readSpawnRoutingPolicy: () => 'off',
          spawnFacts: () => null,
        },
      } as unknown as PtahAPI,
    };
  }

  describe.each([
    ['protocol', overHttp],
    ['stdio', overStdio],
  ] as const)('over %s', (_transport, call) => {
    it('does not refuse a resumed named Claude lane when the ambient account is at its limit', async () => {
      const h = resumeHarness({
        resumeRecord: async () => ({
          cli: 'claude',
          accountBinding: NAMED_BINDING,
          accountBindingId: NAMED_BINDING.runId,
          routeFacts: null,
        }),
      });

      const res = await call(h, {
        task: 'continue named',
        cli: 'claude',
        pinReason: 'resume named',
        resume_session_id: 'sess-named',
      });

      expect(res.isError).toBe(false);
      expect(h.spawn).toHaveBeenCalledTimes(1);
    });

    it('refuses a resumed ambient Claude lane when the ambient account is at its limit, even with a stored named profile', async () => {
      const h = resumeHarness({
        storedProfileId: 'profile-a',
        resumeRecord: async () => ({
          cli: 'claude',
          routeFacts: null,
        }),
      });

      const res = await call(h, {
        task: 'continue ambient',
        cli: 'claude',
        pinReason: 'resume ambient',
        resume_session_id: 'sess-ambient',
      });

      expect(res.isError).toBe(true);
      expect(res.text).toContain(
        'agent_spawn refused: claude is at its plan limit',
      );
      expect(h.spawn).not.toHaveBeenCalled();
    });

    it('gates an unbound resume on the current login, not on the recorded owner', async () => {
      const recordedOwner = {
        providerId: 'anthropic',
        identityKind: 'account' as const,
        key: 'anthropic#account:previous',
        label: 'Previous',
      };
      for (const accountSelection of [
        undefined,
        { kind: 'ambient' as const },
      ]) {
        const h = resumeHarness({
          resumeRecord: async () => ({
            cli: 'claude',
            quotaOwner: recordedOwner,
            routeFacts: null,
          }),
        });

        const res = await call(h, {
          task: 'continue after login change',
          cli: 'claude',
          pinReason: 'resume after login change',
          resume_session_id: 'sess-unbound',
          ...(accountSelection && { accountSelection }),
        });

        expect(res.isError).toBe(true);
        expect(res.text).toContain(
          'agent_spawn refused: claude is at its plan limit',
        );
        expect(h.spawn).not.toHaveBeenCalled();
      }
    });

    it('refuses a resumed named Claude lane when its own account is at its limit', async () => {
      const namedOwner = {
        providerId: 'anthropic',
        identityKind: 'account' as const,
        key: 'anthropic#account:named',
        label: 'Named',
      };
      const h = resumeHarness({
        exhaustedOwners: [namedOwner],
        resumeRecord: async () => ({
          cli: 'claude',
          quotaOwner: namedOwner,
          accountBinding: NAMED_BINDING,
          accountBindingId: NAMED_BINDING.runId,
          routeFacts: null,
        }),
      });

      const res = await call(h, {
        task: 'continue named',
        cli: 'claude',
        pinReason: 'resume named',
        resume_session_id: 'sess-named-full',
      });

      expect(res.isError).toBe(true);
      expect(res.text).toContain(
        'agent_spawn refused: claude is at its plan limit',
      );
      expect(h.spawn).not.toHaveBeenCalled();
    });

    it('does not carry a stop on account A over to a resume on account B with room', async () => {
      const h = resumeHarness({
        currentOwner: OWNER_B,
        exhaustedOwners: [OWNER_A],
        roomOwners: [OWNER_B],
        agentRecords: [STOP_ON_A],
        resumeRecord: async () => ({
          cli: 'claude',
          quotaOwner: OWNER_A,
          routeFacts: null,
        }),
      });

      const res = await call(h, {
        task: 'continue on b',
        cli: 'claude',
        pinReason: 'resume on b',
        resume_session_id: 'sess-b',
      });

      expect(res.isError).toBe(false);
      expect(h.spawn).toHaveBeenCalledTimes(1);
    });

    it('does not carry a stop on account A over to a resume bound to a named account with room', async () => {
      const h = resumeHarness({
        exhaustedOwners: [OWNER_A],
        roomOwners: [OWNER_B],
        agentRecords: [STOP_ON_A],
        resumeRecord: async () => ({
          cli: 'claude',
          quotaOwner: OWNER_B,
          accountBinding: NAMED_BINDING,
          accountBindingId: NAMED_BINDING.runId,
          routeFacts: null,
        }),
      });

      const res = await call(h, {
        task: 'continue named',
        cli: 'claude',
        pinReason: 'resume named',
        resume_session_id: 'sess-named-room',
      });

      expect(res.isError).toBe(false);
      expect(h.spawn).toHaveBeenCalledTimes(1);
    });

    it('does not carry a stop on account A over to a new spawn on a named account', async () => {
      const h = resumeHarness({
        exhaustedOwners: [OWNER_A],
        agentRecords: [STOP_ON_A],
        resumeRecord: async () => null,
      });

      const res = await call(h, {
        task: 'start on named',
        cli: 'claude',
        pinReason: 'new spawn on named',
        accountSelection: { kind: 'named', profileId: 'profile-b' },
      });

      expect(res.isError).toBe(false);
      expect(h.spawn).toHaveBeenCalledTimes(1);
    });

    it('does not carry a stop on account A over to a new spawn on a stored named profile', async () => {
      const h = resumeHarness({
        storedProfileId: 'profile-b',
        exhaustedOwners: [OWNER_A],
        agentRecords: [STOP_ON_A],
        resumeRecord: async () => null,
      });

      const res = await call(h, {
        task: 'start on stored named',
        cli: 'claude',
        pinReason: 'new spawn on stored named',
      });

      expect(res.isError).toBe(false);
      expect(h.spawn).toHaveBeenCalledTimes(1);
    });

    it('still refuses a new ambient spawn after a stop on an unknown login', async () => {
      const h = resumeHarness({
        currentOwner: UNKNOWN_OWNER,
        exhaustedOwners: [],
        agentRecords: [STOP_WITHOUT_OWNER],
        resumeRecord: async () => null,
      });

      const res = await call(h, {
        task: 'start on unknown login',
        cli: 'claude',
        pinReason: 'new spawn on unknown login',
      });

      expect(res.isError).toBe(true);
      expect(res.text).toContain(
        'agent_spawn refused: claude is at its plan limit',
      );
      expect(h.spawn).not.toHaveBeenCalled();
    });

    it('keeps a stop whose run recorded no owner for a row with a known owner', async () => {
      const h = resumeHarness({
        currentOwner: OWNER_B,
        exhaustedOwners: [],
        roomOwners: [OWNER_B],
        agentRecords: [STOP_WITHOUT_OWNER],
        resumeRecord: async () => null,
      });

      const res = await call(h, {
        task: 'start on b',
        cli: 'claude',
        pinReason: 'new spawn on b',
      });

      expect(res.isError).toBe(true);
      expect(res.text).toContain(
        'agent_spawn refused: claude is at its plan limit',
      );
      expect(h.spawn).not.toHaveBeenCalled();
    });

    it('still refuses a resume on account A after its own stop', async () => {
      const h = resumeHarness({
        currentOwner: OWNER_A,
        exhaustedOwners: [OWNER_A],
        roomOwners: [OWNER_B],
        agentRecords: [STOP_ON_A],
        resumeRecord: async () => ({
          cli: 'claude',
          quotaOwner: OWNER_A,
          routeFacts: null,
        }),
      });

      const res = await call(h, {
        task: 'continue on a',
        cli: 'claude',
        pinReason: 'resume on a',
        resume_session_id: 'sess-a',
      });

      expect(res.isError).toBe(true);
      expect(res.text).toContain(
        'agent_spawn refused: claude is at its plan limit',
      );
      expect(h.spawn).not.toHaveBeenCalled();
    });

    it('starts an unbound resume when the recorded owner is exhausted but the current login has room', async () => {
      const h = resumeHarness({
        currentOwner: OWNER_B,
        exhaustedOwners: [OWNER_A],
        roomOwners: [OWNER_B],
        resumeRecord: async () => ({
          cli: 'claude',
          quotaOwner: OWNER_A,
          routeFacts: null,
        }),
      });

      const res = await call(h, {
        task: 'continue after login change',
        cli: 'claude',
        pinReason: 'resume after login change',
        resume_session_id: 'sess-recorded-full',
      });

      expect(res.isError).toBe(false);
      expect(h.spawn).toHaveBeenCalledTimes(1);
    });

    it('fails open when resuming an unknown Claude session while the ambient account is at its limit', async () => {
      const h = resumeHarness({
        resumeRecord: async () => null,
      });

      const res = await call(h, {
        task: 'continue unknown',
        cli: 'claude',
        pinReason: 'resume unknown',
        resume_session_id: 'sess-unknown',
      });

      expect(res.isError).toBe(false);
      expect(h.spawn).toHaveBeenCalledTimes(1);
    });
  });
});
