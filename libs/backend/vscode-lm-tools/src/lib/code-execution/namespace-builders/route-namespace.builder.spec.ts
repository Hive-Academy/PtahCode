import 'reflect-metadata';
import { deriveLaneBurn } from '@ptah-extension/shared';
import type {
  AgentProcessManager,
  CliDetectionService,
  LaneLimitResult,
} from '@ptah-extension/cli-agent-runtime';
import type { AgentLimitWithEvidence } from '../agent-limit-evidence.types';
import {
  DecisionGuard,
  DecisionModelConfig,
  gatePinAttestationKey,
  LANE_ROUTING_TOKENS,
  RouteDecideService,
  UserLanePinRegistry,
  userLaneInventory,
  type RouteCandidateSource,
  type RouteDecideArgs,
  type RouteDecideResult,
} from '@ptah-extension/lane-routing';
import {
  createMockSecretStorage,
  createMockStateStorage,
  createMockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  CliDetectionResult,
  LaneLimitState,
  PlanLimitWindow,
} from '@ptah-extension/shared';
import { runWithMcpRequestContext } from '../mcp-core/mcp-request-context';
import { resolveSpawnRoute } from '../mcp-core/spawn-route-resolver';
import type { AgentNamespace } from '../types';
import { buildAgentNamespace } from './agent-namespace.builder';
import {
  ROUTING_UNAVAILABLE_MESSAGE,
  RoutingUnavailableError,
  buildRouteNamespace,
  buildRouteCandidateSource,
  laneLimitWindow,
  resolveRouteDecideService,
  type RouteServiceLocator,
} from './route-namespace.builder';

const ARGS: RouteDecideArgs = {
  stage: 'pre-flight',
  request: 'ship the parser',
};

const RESULT: RouteDecideResult = {
  stage: 'pre-flight',
  taskType: {
    value: null,
    source: 'skill-table',
    confidence: null,
    fallbackCause: null,
    modelProposal: null,
  },
  depth: {
    value: null,
    source: 'skill-table',
    confidence: null,
    fallbackCause: null,
    modelProposal: null,
  },
  overallConfidence: null,
  reasons: [],
  usage: {
    requests: 0,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
  },
};

function cliRow(
  cli: CliDetectionResult['cli'],
  ptahCliId?: string,
): CliDetectionResult {
  return {
    cli,
    installed: true,
    messagingMode: 'steer',
    ...(ptahCliId ? { ptahCliId } : {}),
  };
}

function limitEntry(
  row: CliDetectionResult,
  state: LaneLimitState,
): LaneLimitResult<CliDetectionResult> {
  return {
    row,
    lookup: 'ok',
    state: { state, reasons: [], windows: [] },
  };
}

function isSource(value: unknown): value is RouteCandidateSource {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record['rows'] === 'function' &&
    typeof record['limits'] === 'function' &&
    typeof record['roles'] === 'function'
  );
}

function sourceOf(decide: jest.Mock): RouteCandidateSource {
  const call: unknown = decide.mock.calls[0];
  if (!Array.isArray(call) || !isSource(call[1])) {
    throw new Error('decide was not called with a candidate source');
  }
  return call[1];
}

function locator(options: {
  readonly registered: boolean;
  readonly registry?: UserLanePinRegistry;
  readonly service?: Partial<Pick<RouteDecideService,
    'decide' | 'spawnFacts' | 'rankForSpawn' | 'fallbackAllowed' | 'markPrimaryDispatched'>>;
}): {
  readonly container: RouteServiceLocator;
  readonly isRegistered: jest.Mock;
  readonly resolve: jest.Mock;
} {
  const isRegistered = jest.fn((token: symbol, recursive?: boolean) => {
    return (
      options.registered &&
      recursive === true &&
      (token === LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE ||
        (options.registry !== undefined && token === LANE_ROUTING_TOKENS.USER_LANE_PIN_REGISTRY))
    );
  });
  const resolve = jest.fn(<T>(token: symbol): T => {
    if (token === LANE_ROUTING_TOKENS.USER_LANE_PIN_REGISTRY && options.registry) {
      return options.registry as T;
    }
    if (token !== LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE) {
      throw new Error('unexpected token');
    }
    const service = options.service;
    if (!service) throw new Error('no service');
    return service as T;
  });
  const container: RouteServiceLocator = {
    isRegistered,
    resolve: <T>(token: symbol): T => resolve(token) as T,
  };
  return { container, isRegistered, resolve };
}

function agent(
  overrides: Partial<
    Pick<AgentNamespace, 'list' | 'limits' | 'listRoles'>
  > = {},
): Pick<AgentNamespace, 'list' | 'limits' | 'listRoles'> {
  return {
    list: jest.fn().mockResolvedValue([cliRow('codex')]),
    listRoles: jest.fn().mockResolvedValue(['code-logic-reviewer']),
    limits: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('route candidate effective tools', () => {
  const phase = { kind: 'visual-review', toolProfile: { disallowedTools: [] } };
  const sdk = { kind: 'subagent' as const, id: 'subagent:visual-review',
    phaseKind: 'visual-review' as const, family: 'claude' as const };
  const child = { kind: 'child-session' as const, id: 'child-session' as const, family: 'claude' as const };

  it('offers a child only when the caller may start one and uses session tools', async () => {
    const eligible = jest.fn(() => ({ ok: true as const }));
    const source = buildRouteCandidateSource(agent(), () => ({
      hasIDECapabilities: false, disabledMcpNamespaces: [],
    }), { canStart: eligible });
    expect(source.childSessionEligible?.()).toBe(true);
    expect(eligible).toHaveBeenCalledTimes(1);
    expect(await source.tools?.(child, phase)).toContain('ptah_browser_navigate');
    expect(await source.tools?.(child, { ...phase, toolProfile: { disallowedTools: ['ptah_browser_navigate'] } }))
      .not.toContain('ptah_browser_navigate');
    expect(await buildRouteCandidateSource(agent()).tools?.(child, phase)).toBeNull();
    expect(buildRouteCandidateSource(agent()).childSessionEligible?.()).toBe(false);
    expect(buildRouteCandidateSource(agent(), undefined, { canStart: () => ({ ok: false, code: 'depth-exceeded', reason: 'child' }) })
      .childSessionEligible?.()).toBe(false);
    expect(buildRouteCandidateSource(agent(), undefined, { canStart: () => ({ ok: false, code: 'mcp-unavailable', reason: 'offline' }) })
      .childSessionEligible?.()).toBe(false);
  });

  it('uses the same composed browser names and applies phase denials', async () => {
    const source = buildRouteCandidateSource(agent(), () => ({
      hasIDECapabilities: false, disabledMcpNamespaces: [],
    }));
    const names = await source.tools?.(sdk, phase);
    expect(names).toContain('ptah_browser_navigate');
    expect(await source.tools?.(sdk, {
      ...phase, toolProfile: { disallowedTools: ['ptah_browser_navigate'] },
    })).not.toContain('ptah_browser_navigate');
  });

  it('keeps unknown host config unknown and a tokenless lane empty', async () => {
    const source = buildRouteCandidateSource(agent());
    expect(await source.tools?.(sdk, phase)).toBeNull();
    expect(await source.tools?.({ kind: 'lane', id: 'pi', cli: 'pi',
      family: 'pi', installed: true, disabled: false, limitState: 'unknown',
      facts: {
        limitState: 'unknown',
        billing: 'unknown',
        health: { state: 'healthy', failures: 0 },
      },
    }, phase)).toEqual([]);
  });
});

describe('resolveRouteDecideService', () => {
  it('returns undefined when the container is missing', () => {
    expect(resolveRouteDecideService(undefined)).toBeUndefined();
  });

  it('does not resolve a token the host has not registered', () => {
    const { container, resolve } = locator({ registered: false });
    expect(resolveRouteDecideService(container)).toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();
  });

  it('resolves LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE recursively', () => {
    const service = { decide: jest.fn() };
    const { container, isRegistered, resolve } = locator({
      registered: true,
      service,
    });
    expect(resolveRouteDecideService(container)).toBe(service);
    expect(isRegistered).toHaveBeenCalledWith(
      LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE,
      true,
    );
    expect(resolve).toHaveBeenCalledWith(
      LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE,
    );
  });
});

describe('buildRouteNamespace', () => {
  it('throws F9 and does not touch the agent when the service is absent', async () => {
    const rows = agent();
    const { container, resolve } = locator({ registered: false });
    const namespace = buildRouteNamespace({ hasIDECapabilities: false, agent: rows, container });

    let thrown: unknown;
    try {
      await namespace.decide(ARGS);
    } catch (error: unknown) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(RoutingUnavailableError);
    if (thrown instanceof RoutingUnavailableError) {
      expect(thrown.message).toBe(ROUTING_UNAVAILABLE_MESSAGE);
    }
    expect(resolve).not.toHaveBeenCalled();
    expect(rows.list).not.toHaveBeenCalled();
    expect(rows.listRoles).not.toHaveBeenCalled();
    expect(rows.limits).not.toHaveBeenCalled();
  });

  it('calls the service with a source built from list, limits and listRoles', async () => {
    const codex = cliRow('codex');
    const glm = cliRow('ptah-cli', 'glm');
    const bare = cliRow('ptah-cli');
    const rows = agent({
      list: jest.fn().mockResolvedValue([codex, glm, bare]),
      listRoles: jest
        .fn()
        .mockResolvedValue(['code-logic-reviewer', 'researcher-expert']),
      limits: jest
        .fn()
        .mockResolvedValue([
          limitEntry(codex, 'at-limit'),
          limitEntry(glm, 'near-limit'),
          limitEntry(bare, 'confirmed-room'),
        ]),
    });
    const decide = jest.fn().mockResolvedValue(RESULT);
    const { container } = locator({ registered: true, service: { decide } });
    const namespace = buildRouteNamespace({ hasIDECapabilities: false, agent: rows, container });

    await expect(namespace.decide(ARGS)).resolves.toEqual(RESULT);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide.mock.calls[0]?.[0]).toEqual(ARGS);

    const source = sourceOf(decide);
    await expect(source.rows()).resolves.toEqual([codex, glm, bare]);
    await expect(source.roles()).resolves.toEqual([
      'code-logic-reviewer',
      'researcher-expert',
    ]);
    const limits = await source.limits([codex, glm, bare]);
    expect(limits).toEqual(
      new Map<string, LaneLimitState>([
        ['codex', 'at-limit'],
        ['glm', 'near-limit'],
        ['ptah-cli', 'confirmed-room'],
      ]),
    );
    expect(rows.limits).toHaveBeenCalledWith([codex, glm, bare], {
      allowCliFallback: true,
      background: true,
      includeLocalEvidence: true,
    });
  });

  it('forwards the singleton limit budget and signal through both port methods', async () => {
    const limits = jest.fn().mockResolvedValue([]);
    const source = buildRouteCandidateSource(agent({ limits }));
    const row = cliRow('codex');
    const options = { deadlineMs: 75, signal: new AbortController().signal };
    await source.limitEvidence?.([row], options);
    await source.limits([row], options);
    expect(limits.mock.calls).toEqual([
      [[row], { ...options, allowCliFallback: true, background: true, includeLocalEvidence: true }],
      [[row], { ...options, allowCliFallback: true, background: true, includeLocalEvidence: true }],
    ]);
  });

  it('gives each row read its own identity map', async () => {
    const list = jest.fn().mockResolvedValueOnce([cliRow('codex')]).mockResolvedValueOnce([cliRow('grok')]);
    const source = buildRouteCandidateSource(agent({ list }));
    const first = await source.rows();
    const second = await source.rows();
    expect(first.rowsById).toEqual(new Map([['codex', first[0]]]));
    expect(second.rowsById).toEqual(new Map([['grok', second[0]]]));
  });

  it('projects only state, lookup status, snapshot status and readAt into limit evidence', async () => {
    const codex = cliRow('codex');
    const glm = cliRow('ptah-cli', 'glm');
    const owner = { key: 'private-owner-key', providerId: 'codex', identityKind: 'account', label: 'Private owner' } as const;
    const lookup = jest.fn().mockResolvedValue([
      {
        ...limitEntry(codex, 'near-limit'),
        owner,
        snapshot: {
          owner, status: 'available', fetchedAt: 4321, readAt: 1234,
          windowSetEstablished: true, windows: [], ownerEvidence: [],
        },
      },
      { ...limitEntry(glm, 'unknown'), lookup: 'failed', error: new Error('private error') },
    ]);
    const source = buildRouteCandidateSource(agent({ limits: lookup }));

    await expect(source.limitEvidence?.([codex, glm])).resolves.toEqual(new Map([
      ['codex', { state: 'near-limit', lookup: 'ok', status: 'available', readAt: 1234 }],
      ['glm', { state: 'unknown', lookup: 'failed', status: null, readAt: null }],
    ]));
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith([codex, glm], { allowCliFallback: true, background: true, includeLocalEvidence: true });
  });

  it('forwards separate unofficial Antigravity pool summaries and lookup status', async () => {
    const row = cliRow('antigravity');
    const owner = { key: 'antigravity-owner', providerId: 'antigravity', identityKind: 'account', label: 'Owner' } as const;
    const window = (group: string, percent: number): PlanLimitWindow => ({
      key: 'five_hour', kind: 'five_hour', label: '5-hour', group,
      used: { kind: 'percent', percent }, usedSource: 'provider-unofficial',
      observedAt: 1000, lastResetAt: 500, resetsAt: 2000, resetSource: 'provider-unofficial',
    });
    const limits: NonNullable<AgentNamespace['limits']> = async () => [{
      ...limitEntry(row, 'at-limit'), owner,
      snapshot: {
        owner, status: 'available', readAt: 1000, windowSetEstablished: true,
        windows: [window('Claude and GPT models', 100), window('Gemini Models', 0)], ownerEvidence: [],
      },
    }];
    const source = buildRouteCandidateSource(agent({ limits }), undefined, undefined, () => 1000);
    expect((await source.limitEvidence?.([row]))?.get('antigravity')).toMatchObject({
      lookup: 'ok', status: 'available', readAt: 1000,
      modelLimits: { pools: [
        { key: 'antigravity/claude-gpt', label: 'Claude and GPT', state: 'at-limit', window: { usedPct: 100 } },
        { key: 'antigravity/gemini', label: 'Gemini', state: 'confirmed-room', window: { usedPct: 0 } },
      ] },
    });
  });

  it('FA F2: a pool with an error-derived recent-failure verdict reaches the router as at-limit', async () => {
    const row = cliRow('antigravity');
    const owner = { key: 'antigravity-owner', providerId: 'antigravity', identityKind: 'account', label: 'Owner' } as const;
    const window = (group: string): PlanLimitWindow => ({
      key: 'five_hour', kind: 'five_hour', label: '5-hour', group,
      used: { kind: 'percent', percent: 0 }, usedSource: 'provider-unofficial',
      observedAt: 1000, lastResetAt: 500, resetsAt: 2000, resetSource: 'provider-unofficial',
    });
    const snapshot = {
      owner, status: 'available' as const, readAt: 1000, windowSetEstablished: true,
      windows: [window('Claude and GPT models'), window('Gemini Models')], ownerEvidence: [],
    };
    const limits: NonNullable<AgentNamespace['limits']> = async () => [{
      ...limitEntry(row, 'confirmed-room'), owner, snapshot,
      localEvidence: {
        lane: { verdict: 'at-limit', basis: 'recent-failure', usageLimitFailures: 1, resetsAt: 1500 },
        pools: {
          'antigravity/claude-gpt': { verdict: 'at-limit', basis: 'recent-failure', usageLimitFailures: 1, resetsAt: 1500 },
          'antigravity/gemini': { verdict: 'confirmed-room', basis: 'windows', usageLimitFailures: 0 },
        },
        recentOutcomes: [],
      },
    }];
    const source = buildRouteCandidateSource(agent({ limits }), undefined, undefined, () => 1000);
    expect((await source.limitEvidence?.([row]))?.get('antigravity')).toMatchObject({
      modelLimits: { pools: [
        { key: 'antigravity/claude-gpt', state: 'at-limit' },
        { key: 'antigravity/gemini', state: 'confirmed-room' },
      ] },
    });
  });

  it('uses CLI-only evidence to classify grok at 100% of its weekly window', async () => {
    const grok = cliRow('grok');
    const window = {
      key: 'weekly', kind: 'weekly', label: 'Weekly',
      used: { kind: 'percent', percent: 100 }, observedAt: 900, resetsAt: 2000,
    } as const;
    const entry: LaneLimitResult<CliDetectionResult> = {
      ...limitEntry(grok, 'near-limit'),
      state: { state: 'near-limit', reasons: [], windows: [{ state: 'near-limit', window }] },
      snapshot: {
        owner: { key: 'grok', providerId: 'grok', identityKind: 'account', label: 'Grok' },
        status: 'available', fetchedAt: 900, readAt: 900,
        windowSetEstablished: true, windows: [window], ownerEvidence: [],
      },
    };
    const limits: NonNullable<AgentNamespace['limits']> = async (_rows, options) =>
      options?.allowCliFallback ? [entry] : undefined;
    const source = buildRouteCandidateSource(agent({ limits }), undefined, undefined, () => 1000);

    await expect(limits([grok])).resolves.toBeUndefined();
    await expect(source.limits([grok])).resolves.toEqual(new Map([['grok', 'at-limit']]));
  });

  it('prioritizes high weekly pressure over a fuller but slower five-hour window in either order', async () => {
    const codex = cliRow('codex');
    const now = 1_000_000;
    const slow = {
      key: 'five_hour', kind: 'five_hour', label: '5-hour', observedAt: now,
      used: { kind: 'percent', percent: 85 }, resetsAt: now + 60_000,
    } as const;
    const fast = {
      key: 'weekly', kind: 'weekly', label: 'Weekly', observedAt: now,
      used: { kind: 'percent', percent: 74 }, resetsAt: now + 4 * 86_400_000,
    } as const;
    for (const windows of [[slow, fast], [fast, slow]]) {
      const entry: LaneLimitResult<CliDetectionResult> = {
        ...limitEntry(codex, 'confirmed-room'),
        state: { state: 'confirmed-room', reasons: [], windows: windows.map(window => ({ state: 'ok', window })) },
      };
      const source = buildRouteCandidateSource(agent({ limits: async () => [entry] }), undefined, undefined, () => now);
      expect((await source.limitEvidence?.([codex]))?.get('codex')?.window).toMatchObject({ usedPct: 74, kind: 'weekly' });
      expect((await source.limitEvidence?.([codex], { burnRatePenalty: false }))?.get('codex')?.window)
        .toMatchObject({ usedPct: 85, kind: 'five_hour' });
    }
  });

  it('drops estimates and keeps only a future reset after usage was invalidated', () => {
    const now = 1000;
    const window = {
      key: 'weekly', kind: 'weekly', label: 'Weekly', observedAt: 900, lastResetAt: 950,
      used: { kind: 'percent', percent: 85 }, resetsAt: now + 6 * 86_400_000,
    } as const;
    const reset = { state: 'reset-usage-unknown', window } as const;
    const estimate = { state: 'estimate-only', window: { ...window, usedSource: 'estimated' } } as const;
    const state = { state: 'unknown', reasons: [], windows: [reset, estimate] } as const;
    expect(laneLimitWindow({ state }, now)).toEqual({
      name: 'Weekly', kind: 'weekly', usedPct: null, resetsAt: window.resetsAt,
    });
    expect(laneLimitWindow({ state }, window.resetsAt)).toBeUndefined();
    const fresh = { state: 'ok', window: { ...window, label: 'Fresh', used: { kind: 'percent', percent: 15 } } } as const;
    expect(laneLimitWindow({ state: { ...state, windows: [reset, estimate, fresh] } }, now)?.usedPct).toBe(15);
  });

  it('keeps aged usage for display without deriving burn or outranking fresh pressure', () => {
    const now = 1000;
    const window = {
      key: 'weekly', kind: 'weekly', label: 'Weekly', observedAt: 900, durationMins: 10080,
      used: { kind: 'percent', percent: 85 }, resetsAt: now + 6 * 86_400_000,
    } as const;
    const aged = { state: 'aged', window } as const;
    const state = { state: 'unknown', reasons: [], windows: [aged] } as const;
    const selected = laneLimitWindow({ state }, now);
    expect(selected?.usedPct).toBe(85);
    expect(selected && deriveLaneBurn(selected, now)).toBeUndefined();
    const fresh = { state: 'not-confirmed', window: { ...window, used: { kind: 'percent', percent: 35 } } } as const;
    expect(laneLimitWindow({ state: { ...state, windows: [aged, fresh] } }, now)?.usedPct).toBe(35);
  });

  it('ignores pressure from an inactive window', () => {
    const window: PlanLimitWindow = {
      key: 'weekly', kind: 'weekly', label: 'Weekly', observedAt: 1000, disabled: true,
      used: { kind: 'percent', percent: 74 }, resetsAt: 1000 + 4 * 86_400_000,
    };
    expect(laneLimitWindow({
      state: { state: 'unknown', reasons: [], windows: [{ state: 'ok', window }] },
    }, 1000)).toBeUndefined();
  });

  it('breaks pressure ties by highest used percent (R9.2)', async () => {
    const codex = cliRow('codex');
    const fiveHour = {
      key: 'five_hour', kind: 'five_hour', label: '5-hour',
      used: { kind: 'percent', percent: 40 }, observedAt: 900, resetsAt: 3000,
    } as const;
    const weekly = {
      key: 'weekly', kind: 'weekly', label: 'Weekly',
      used: { kind: 'amount', amount: 91, limit: 100, unit: 'credits' }, observedAt: 900, resetsAt: 9000,
    } as const;
    const entry: LaneLimitResult<CliDetectionResult> = {
      ...limitEntry(codex, 'near-limit'),
      state: {
        state: 'near-limit', reasons: [],
        windows: [{ state: 'ok', window: fiveHour }, { state: 'near-limit', window: weekly }],
      },
    };
    const source = buildRouteCandidateSource(agent({ limits: async () => [entry] }), undefined, undefined, () => 1000);

    expect((await source.limitEvidence?.([codex]))?.get('codex')?.window)
      .toEqual({ name: 'Weekly', usedPct: 91, resetsAt: 9000, kind: 'weekly' });
  });

  it('never estimates a window: none without a used percent or a reset time', () => {
    const bare = { key: 'weekly', kind: 'weekly', label: 'Weekly', observedAt: 900 } as const;
    expect(laneLimitWindow({ state: { state: 'unknown', reasons: [], windows: [] } }, 1000)).toBeUndefined();
    expect(laneLimitWindow({ state: { state: 'unknown', reasons: [], windows: [{ state: 'usage-unknown', window: bare }] } }, 1000))
      .toBeUndefined();
    expect(laneLimitWindow({
      state: { state: 'unknown', reasons: [], windows: [{ state: 'usage-unknown', window: { ...bare, resetsAt: 5000 } }] },
    }, 1000)).toEqual({ name: 'Weekly', usedPct: null, resetsAt: 5000, kind: 'weekly' });
  });

  it('adds window kind and length, billing mode and API-key spend (issue #1734 items 2, 3)', async () => {
    const codex = cliRow('codex');
    const weekly = {
      key: 'weekly', kind: 'weekly', label: 'Weekly', durationMins: 10_080,
      used: { kind: 'percent', percent: 50 }, observedAt: 900, resetsAt: 9000,
    } as const;
    const owner = { key: 'codex', providerId: 'codex', identityKind: 'account', label: 'Codex' } as const;
    const subscription: LaneLimitResult<CliDetectionResult> = {
      ...limitEntry(codex, 'confirmed-room'),
      state: { state: 'confirmed-room', reasons: [], windows: [{ state: 'ok', window: weekly }] },
      snapshot: {
        owner, status: 'available', fetchedAt: 900, readAt: 900,
        windowSetEstablished: true, windows: [weekly], ownerEvidence: [],
      },
    };
    const metered: LaneLimitResult<CliDetectionResult> = {
      ...limitEntry(cliRow('grok'), 'unknown'),
      snapshot: {
        owner: { ...owner, key: 'grok', providerId: 'grok' }, status: 'unavailable', statusReason: 'api-key-no-subscription-quota',
        fetchedAt: 900, readAt: 900, windowSetEstablished: false, windows: [], ownerEvidence: [],
        apiKeyUsage: {
          kind: 'api-spend', availability: 'available', revision: 1, asOf: 900, cumulative: null,
          coverage: 'complete', budget: null, creditEvidence: [],
          periods: {
            today: { startAt: 0, endAt: 1, knownCostMicroUsd: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
            '7d': { startAt: 0, endAt: 1, knownCostMicroUsd: 2_500_000, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
            '30d': { startAt: 0, endAt: 1, knownCostMicroUsd: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
          },
        },
      } as unknown as NonNullable<LaneLimitResult<CliDetectionResult>['snapshot']>,
    };
    const source = buildRouteCandidateSource(
      agent({ limits: async () => [subscription, metered] }), undefined, undefined, () => 1000,
    );
    const evidence = await source.limitEvidence?.([codex, cliRow('grok')]);

    expect(evidence?.get('codex')).toMatchObject({
      billing: 'subscription',
      window: { kind: 'weekly', durationMins: 10_080, usedPct: 50, resetsAt: 9000 },
    });
    expect(evidence?.get('grok')).toMatchObject({ billing: 'api-key', recentSpendUsd: 2.5 });
  });

  it('reads the same at-limit state as the list for an error-derived block (O1)', async () => {
    const codex = cliRow('codex');
    const entry: AgentLimitWithEvidence = {
      ...limitEntry(codex, 'unknown'),
      localEvidence: {
        lane: { verdict: 'at-limit', basis: 'recent-failure', provenance: 'error-derived', resetsAt: 9000, usageLimitFailures: 2 },
        recentOutcomes: [],
      },
    };
    const limits = jest.fn(async (_rows: unknown, options?: { includeLocalEvidence?: boolean }) =>
      options?.includeLocalEvidence ? [entry] : [limitEntry(codex, 'unknown')]);
    const source = buildRouteCandidateSource(agent({ limits: limits as never }), undefined, undefined, () => 1000);

    await expect(source.limits([codex])).resolves.toEqual(new Map([['codex', 'at-limit']]));
  });

  it('passes recent outcomes with their duration for the health breaker', async () => {
    const codex = cliRow('codex');
    const outcome = {
      runId: 'r1', laneId: 'codex', model: 'm', verdict: 'no-deliverable', failureClass: null,
      endedAt: 900, inputTokens: null, outputTokens: null, costUsd: null, durationMs: 14_000,
      limitWindowKind: null, limitResetAt: null,
    } as const;
    const entry: AgentLimitWithEvidence = {
      ...limitEntry(codex, 'unknown'),
      localEvidence: {
        lane: { verdict: 'unknown', basis: 'none', usageLimitFailures: 0 },
        recentOutcomes: [outcome],
      },
    };
    const limits = jest.fn().mockResolvedValue([entry]);
    const source = buildRouteCandidateSource(agent({ limits }), undefined, undefined, () => 1000);
    const inputs = await source.recentLimitInputs?.([codex], { windowMs: 6 * 60_000 });

    expect(inputs?.get('codex')?.outcomes[0]).toMatchObject({ durationMs: 14_000 });
    // The lookback is at least the health breaker's own.
    expect(limits.mock.calls[0][1].recentWindowMs).toBeGreaterThanOrEqual(60 * 60_000);
  });

  it('blocks only the Ptah CLI id with an active cooldown', async () => {
    const hot = cliRow('ptah-cli', 'hot');
    const cold = cliRow('ptah-cli', 'cold');
    const limits: NonNullable<AgentNamespace['limits']> = async (rows) =>
      rows.map(row => ({
        ...limitEntry(row, 'unknown'),
        snapshot: {
          owner: { key: row.ptahCliId ?? row.cli, providerId: 'custom', identityKind: 'account', label: 'Custom' },
          status: 'available', fetchedAt: 900, readAt: 900,
          windowSetEstablished: false, windows: [], ownerEvidence: [],
          cooldown: { observedAt: 900, until: row.ptahCliId === 'hot' ? 1100 : 1000 },
        },
      }));
    const source = buildRouteCandidateSource(agent({ limits }), undefined, undefined, () => 1000);

    await expect(source.limits([hot, cold])).resolves.toEqual(new Map([
      ['hot', 'at-limit'], ['cold', 'unknown'],
    ]));
  });

  it('reports limits unavailable when the agent has no limits method', async () => {
    const rows = {
      list: jest.fn().mockResolvedValue([cliRow('codex')]),
      listRoles: jest.fn().mockResolvedValue(['code-logic-reviewer']),
    };
    const decide = jest.fn().mockResolvedValue(RESULT);
    const namespace = buildRouteNamespace({ hasIDECapabilities: false,
      agent: rows,
      container: locator({ registered: true, service: { decide } }).container,
    });
    await namespace.decide(ARGS);
    const source = sourceOf(decide);
    await expect(source.limits([cliRow('codex')])).resolves.toBeNull();
    await expect(source.limitEvidence?.([cliRow('codex')])).resolves.toBeNull();
  });

  it('reports limits unavailable when the lookup returns undefined', async () => {
    const decide = jest.fn().mockResolvedValue(RESULT);
    const rows = agent({ limits: jest.fn().mockResolvedValue(undefined) });
    const namespace = buildRouteNamespace({ hasIDECapabilities: false,
      agent: rows,
      container: locator({ registered: true, service: { decide } }).container,
    });
    await namespace.decide(ARGS);
    await expect(sourceOf(decide).limits([])).resolves.toBeNull();
  });

  it('lets a role-list failure reject so the service can record it', async () => {
    const decide = jest.fn().mockResolvedValue(RESULT);
    const rows = agent({
      listRoles: jest.fn().mockRejectedValue(new Error('roles down')),
    });
    const namespace = buildRouteNamespace({ hasIDECapabilities: false,
      agent: rows,
      container: locator({ registered: true, service: { decide } }).container,
    });
    await namespace.decide(ARGS);
    await expect(sourceOf(decide).roles()).rejects.toThrow('roles down');
  });

  it('lets an agent-list failure reject', async () => {
    const decide = jest.fn().mockResolvedValue(RESULT);
    const rows = agent({
      list: jest.fn().mockRejectedValue(new Error('agent list down')),
    });
    const namespace = buildRouteNamespace({ hasIDECapabilities: false,
      agent: rows,
      container: locator({ registered: true, service: { decide } }).container,
    });
    await namespace.decide(ARGS);
    await expect(sourceOf(decide).rows()).rejects.toThrow('agent list down');
  });
});

describe('route namespace dispatch context and limit errors', () => {
  it('forwards the session key and deadline to the service', async () => {
    const decide = jest.fn().mockResolvedValue(RESULT);
    const namespace = buildRouteNamespace({
      agent: agent(),
      hasIDECapabilities: false,
      container: locator({ registered: true, service: { decide } }).container,
    });
    const context = { sessionKey: 'tab-1', deadlineAtMs: 1234 };
    await namespace.decide(ARGS, context);
    expect(decide).toHaveBeenCalledWith(ARGS, expect.any(Object), context);
  });

  it('propagates a failed batch lookup so gather has no limit evidence for any row', async () => {
    const failure = new Error('limit read failed');
    const source = buildRouteCandidateSource(agent({ limits: jest.fn().mockRejectedValue(failure) }));
    const rows = [cliRow('codex'), cliRow('grok'), cliRow('ptah-cli', 'glm')];
    await expect(source.limitEvidence?.(rows)).rejects.toBe(failure);
    await expect(source.limits(rows)).rejects.toBe(failure);
  });
});


describe('spawn routing namespace', () => {
  it('reads the live policy without a registered ranker', () => {
    const { container, resolve } = locator({ registered: false });
    const readSpawnRoutingPolicy = jest.fn().mockReturnValueOnce('enforce').mockReturnValueOnce('off');
    const namespace = buildRouteNamespace({
      agent: agent(), hasIDECapabilities: false, container, readSpawnRoutingPolicy,
    });
    expect(namespace.rankForSpawn).toBeUndefined();
    expect(namespace.readSpawnRoutingPolicy?.()).toBe('enforce');
    expect(namespace.readSpawnRoutingPolicy?.()).toBe('off');
    expect(resolve).not.toHaveBeenCalled();
  });
  it('leaves spawn routing unavailable when the service is unregistered', () => {
    const { container, resolve } = locator({ registered: false });
    const namespace = buildRouteNamespace({ agent: agent(), hasIDECapabilities: false, container });
    expect(namespace.rankForSpawn).toBeUndefined();
    expect(namespace.spawnFacts).toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();
  });

  it('ranks with the host candidate source', async () => {
    const result = { kind: 'unavailable', cause: 'no-ranking', reason: 'no eligible lane' } as const;
    const rankForSpawn = jest.fn().mockResolvedValue(result);
    const rows = [cliRow('codex')];
    const host = agent({ list: jest.fn().mockResolvedValue(rows) });
    const namespace = buildRouteNamespace({
      agent: host, hasIDECapabilities: false,
      container: locator({ registered: true, service: { rankForSpawn } }).container,
    });
    const input = { task: 'implement', callerSessionId: 'caller', calibration: null };
    await expect(namespace.rankForSpawn?.(input)).resolves.toBe(result);
    expect(rankForSpawn).toHaveBeenCalledWith(input, expect.any(Object));
    const source = sourceOf(rankForSpawn);
    await expect(source.rows()).resolves.toEqual(rows);
    await source.limits(rows);
    expect(host.limits).toHaveBeenCalledWith(rows, { allowCliFallback: true, background: true, includeLocalEvidence: true });
  });

  function limitedCallerRoutingFixture(claudeLimitState: LaneLimitState = 'confirmed-room') {
    const routingLogger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const service = new RouteDecideService({
      logger: routingLogger,
      guard: new DecisionGuard(routingLogger, { fetch: () => Promise.reject(new Error('unexpected guard probe')) }),
      config: new DecisionModelConfig(
        createMockWorkspaceProvider(),
        createMockSecretStorage(),
        createMockStateStorage(),
        routingLogger,
      ),
      rotationSetting: { isEnabled: () => false },
      rotation: {
        load: () => ({ state: { version: 1, entries: [] }, reason: null }),
        save: async () => ({ persisted: true }),
      },
      matrix: {
        load: async () => ({
          outcomeFigures: () => null,
          reasons: [],
          resolve: (family, model, taskKind) => {
            const score = family === 'codex' ? 90 : 60;
            return {
              family,
              model,
              profileModel: '*',
              taskKind,
              cell: { kind: 'value' as const, score, source: 'seed' as const, asOf: '2026-10-04', stale: false },
              score,
              noProfile: false,
            };
          },
        }),
      },
    });
    const installedRows = [cliRow('codex'), cliRow('claude')];
    const agentProcessManager = {
      getStatus: jest.fn(() => []),
    } as unknown as AgentProcessManager;
    const cliDetectionService = {
      detectAll: jest.fn().mockResolvedValue(installedRows),
    } as unknown as CliDetectionService;
    const agentNamespace = buildAgentNamespace({
      agentProcessManager,
      cliDetectionService,
      getWorkspaceRoot: () => '/ws',
      logger: routingLogger as unknown as Logger,
      getParentLevel: (id) => (id === 'child-ask' ? 'ask' : 'yolo'),
      isChildCaller: (id) => id === 'child-ask' || id === 'child-yolo',
      getLaneLimits: async (rows) =>
        rows.map((row) => ({
          row,
          lookup: 'ok' as const,
          state: {
            state: row.cli === 'claude' ? claudeLimitState : ('confirmed-room' as const),
            reasons: [],
            windows: [],
          },
        })),
    });
    const routeNamespace = buildRouteNamespace({
      agent: agentNamespace,
      hasIDECapabilities: false,
      readSpawnRoutingPolicy: () => 'enforce',
      container: locator({ registered: true, service }).container,
    });
    return { agentNamespace, routeNamespace };
  }

  const singlePhaseGateArgs: RouteDecideArgs = {
    stage: 'gate-0.1',
    request: 'implement parser changes',
    taskType: 'FEATURE',
    depth: 'Partial',
    phases: [{ id: 'build', kind: 'implement' }],
  };

  it('(a) ranks only a Claude lane for a limited caller even when Codex is installed and better ranked', async () => {
    const { routeNamespace } = limitedCallerRoutingFixture();

    const limitedBrief = await runWithMcpRequestContext({ callerSessionId: 'child-ask' }, () =>
      routeNamespace.decide(singlePhaseGateArgs, { sessionKey: 'child-ask' }),
    );
    expect(limitedBrief.stage).toBe('gate-0.1');
    if (limitedBrief.stage !== 'gate-0.1') throw new Error('expected gate brief');
    expect(limitedBrief.lanes.map((entry) => entry.lane)).toEqual(['claude']);
    expect(limitedBrief.phases[0]).toMatchObject({
      phase: 'build',
      status: 'chosen',
      do: { tool: 'ptah_agent_spawn', args: { cli: 'claude' } },
    });

    const unlimitedBrief = await runWithMcpRequestContext({ callerSessionId: 'child-yolo' }, () =>
      routeNamespace.decide(singlePhaseGateArgs, { sessionKey: 'child-yolo' }),
    );
    if (unlimitedBrief.stage !== 'gate-0.1') throw new Error('expected gate brief');
    expect(unlimitedBrief.phases[0]).toMatchObject({
      phase: 'build',
      status: 'chosen',
      do: { tool: 'ptah_agent_spawn', args: { cli: 'codex' } },
    });
  });

  it('(b) routes a Claude pin for a limited caller', async () => {
    const { agentNamespace, routeNamespace } = limitedCallerRoutingFixture();

    await runWithMcpRequestContext({ callerSessionId: 'child-ask' }, async () => {
      const brief = await routeNamespace.decide({
        ...singlePhaseGateArgs,
        pins: [{ phaseId: 'build', executor: 'claude', pinReason: 'user requested claude' }],
      }, { sessionKey: 'child-ask' });
      if (brief.stage !== 'gate-0.1') throw new Error('expected gate brief');
      expect(brief.phases[0]).toMatchObject({
        phase: 'build',
        status: 'chosen',
        source: 'pin',
        do: { tool: 'ptah_agent_spawn', args: { cli: 'claude' } },
      });

      const resolved = await resolveSpawnRoute(
        { task: 'implement parser changes', cli: 'claude', pinReason: 'user requested claude' },
        {
          route: routeNamespace,
          callerSessionId: 'child-ask',
          limitedByChild: agentNamespace.isLimitedChildCaller?.(),
          transport: 'http',
        },
      );
      expect(resolved.refusal).toBeUndefined();
      expect(resolved.spawnArgs.cli).toBe('claude');
      expect(resolved.routing?.facts.laneId).toBe('claude');
    });
  });

  it('(c) refuses a Codex pin for a limited caller while routing it for an unlimited caller', async () => {
    const { agentNamespace, routeNamespace } = limitedCallerRoutingFixture();

    await runWithMcpRequestContext({ callerSessionId: 'child-ask' }, async () => {
      const brief = await routeNamespace.decide({
        ...singlePhaseGateArgs,
        pins: [{ phaseId: 'build', executor: 'codex', pinReason: 'user requested codex' }],
      }, { sessionKey: 'child-ask' });
      if (brief.stage !== 'gate-0.1') throw new Error('expected gate brief');
      expect(brief.phases[0]).toMatchObject({
        phase: 'build',
        status: 'unavailable',
        do: null,
        exclusion: expect.objectContaining({ reason: 'pin-unavailable' }),
      });

      const resolved = await resolveSpawnRoute(
        { task: 'implement parser changes', cli: 'codex', pinReason: 'user requested codex' },
        {
          route: routeNamespace,
          callerSessionId: 'child-ask',
          limitedByChild: agentNamespace.isLimitedChildCaller?.(),
          transport: 'http',
        },
      );
      expect(resolved.refusal).toEqual({
        code: 'unknown-lane',
        message: '[limited-child-lane-refused] unknown lane codex',
      });
    });

    await runWithMcpRequestContext({ callerSessionId: 'child-yolo' }, async () => {
      const brief = await routeNamespace.decide({
        ...singlePhaseGateArgs,
        pins: [{ phaseId: 'build', executor: 'codex', pinReason: 'user requested codex' }],
      }, { sessionKey: 'child-yolo' });
      if (brief.stage !== 'gate-0.1') throw new Error('expected gate brief');
      expect(brief.phases[0]).toMatchObject({
        phase: 'build',
        status: 'chosen',
        source: 'pin',
        do: { tool: 'ptah_agent_spawn', args: { cli: 'codex' } },
      });

      const resolved = await resolveSpawnRoute(
        { task: 'implement parser changes', cli: 'codex', pinReason: 'user requested codex' },
        {
          route: routeNamespace,
          callerSessionId: 'child-yolo',
          limitedByChild: agentNamespace.isLimitedChildCaller?.(),
          transport: 'http',
        },
      );
      expect(resolved.refusal).toBeUndefined();
      expect(resolved.spawnArgs.cli).toBe('codex');
    });
  });

  it('(d) refuses rather than picking a non-Claude lane when Claude is at its limit', async () => {
    const { agentNamespace, routeNamespace } = limitedCallerRoutingFixture('at-limit');

    await runWithMcpRequestContext({ callerSessionId: 'child-ask' }, async () => {
      const brief = await routeNamespace.decide(singlePhaseGateArgs, { sessionKey: 'child-ask' });
      if (brief.stage !== 'gate-0.1') throw new Error('expected gate brief');
      expect(brief.lanes).toEqual([]);
      expect(brief.unavailable).toEqual([{ executor: 'claude', state: 'at-limit' }]);
      expect(brief.phases[0]?.do?.tool).not.toBe('ptah_agent_spawn');

      const ranked = await routeNamespace.rankForSpawn?.({ task: 'implement parser changes' });
      expect(ranked).toMatchObject({ kind: 'unavailable', cause: 'no-ranking' });

      const resolved = await resolveSpawnRoute(
        { task: 'implement parser changes' },
        {
          route: routeNamespace,
          callerSessionId: 'child-ask',
          limitedByChild: agentNamespace.isLimitedChildCaller?.(),
          transport: 'http',
        },
      );
      expect(resolved.refusal?.code).toBe('ranking-unavailable');
      expect(resolved.refusal?.message).toMatch(/^\[limited-child-lane-refused\] /);
      expect(resolved.spawnArgs.cli).toBeUndefined();
    });

    await runWithMcpRequestContext({ callerSessionId: 'child-yolo' }, async () => {
      const brief = await routeNamespace.decide(singlePhaseGateArgs, { sessionKey: 'child-yolo' });
      if (brief.stage !== 'gate-0.1') throw new Error('expected gate brief');
      expect(brief.phases[0]).toMatchObject({
        phase: 'build',
        status: 'chosen',
        do: { tool: 'ptah_agent_spawn', args: { cli: 'codex' } },
      });

      const resolved = await resolveSpawnRoute(
        { task: 'implement parser changes' },
        {
          route: routeNamespace,
          callerSessionId: 'child-yolo',
          limitedByChild: agentNamespace.isLimitedChildCaller?.(),
          transport: 'http',
        },
      );
      expect(resolved.refusal).toBeUndefined();
      expect(resolved.spawnArgs.cli).toBe('codex');
    });
  });

  it('passes owner, phase and exact selectors to the dispatch and fallback methods', () => {
    const service = {
      markPrimaryDispatched: jest.fn().mockReturnValue(true),
      fallbackAllowed: jest.fn().mockReturnValue(false),
    };
    const namespace = buildRouteNamespace({
      agent: agent(), hasIDECapabilities: false, container: locator({ registered: true, service }).container,
    });
    const fallback = { ptahCliId: 'local-id', model: 'local-model', effort: 'low' };
    expect(namespace.markPrimaryDispatched?.('route', 'phase', 'owner', { cli: 'kimi' })).toBe(true);
    expect(service.markPrimaryDispatched).toHaveBeenCalledWith('route', 'phase', 'owner', { cli: 'kimi' });
    expect(namespace.fallbackAllowed?.('route', 'phase', 'owner', fallback)).toBe(false);
    expect(service.fallbackAllowed).toHaveBeenCalledWith('route', 'phase', 'owner', fallback);
  });

  it('reads recorded facts without listing lanes', () => {
    const facts = {
      routeId: 'r', phaseId: 'p', laneId: 'codex', model: 'default', effort: 'medium',
      source: 'ranking', decisionModel: null, proposalConfidence: null,
    } as const;
    const spawnFacts = jest.fn(() => facts);
    const host = agent();
    const namespace = buildRouteNamespace({
      agent: host, hasIDECapabilities: false,
      container: locator({ registered: true, service: { spawnFacts } }).container,
    });
    expect(namespace.spawnFacts?.('r', 'p')).toBe(facts);
    expect(spawnFacts).toHaveBeenCalledWith('r', 'p');
    expect(host.list).not.toHaveBeenCalled();
  });
});

describe('Code Mode pre-flight wire (R18.1)', () => {
  it('returns decoded proposals and never the option label, like the MCP tool', async () => {
    const proposal = { option: 'o3', value: 'BUGFIX', confidence: 0.91, threshold: 0.7 };
    if (RESULT.stage !== 'pre-flight') throw new Error('pre-flight fixture expected');
    const decide = jest.fn().mockResolvedValue({ ...RESULT, taskType: { ...RESULT.taskType, modelProposal: proposal } });
    const { container } = locator({ registered: true, service: { decide } });
    const namespace = buildRouteNamespace({ hasIDECapabilities: false, agent: agent(), container });

    const result = await namespace.decide(ARGS);
    if (result.stage !== 'pre-flight') throw new Error('pre-flight expected');
    expect(result.taskType.modelProposal).toEqual({ value: 'BUGFIX', confidence: 0.91, threshold: 0.7 });
    expect(JSON.stringify(result)).not.toContain('"option"');
  });
});

describe('route candidate recent usage-limit inputs (R21)', () => {
  it('reads outcomes and every usage-limit stop through agent.limits local evidence over the window', async () => {
    const grok = cliRow('grok');
    const glm = cliRow('ptah-cli', 'glm');
    const outcome = { runId: 'r1', laneId: 'grok', model: 'grok-4', verdict: 'failed' as const,
      failureClass: 'usage-limit' as const, endedAt: 1_000 };
    // PR #1684 review: a newer auth stop must not hide an earlier usage-limit
    // stop whose known reset is still ahead.
    const blocking = { stopReason: 'usage-limit' as const, at: 1_000, stopResetAt: 9_000_000 };
    const lastStop = { stopReason: 'auth' as const, at: 3_000 };
    const limits = jest.fn().mockResolvedValue([
      { ...limitEntry(grok, 'unknown'), localEvidence: {
        lane: { verdict: 'at-limit', basis: 'recent-failure', usageLimitFailures: 1 },
        recentOutcomes: [outcome], lastStop, usageLimitStops: [blocking],
      } },
      { ...limitEntry(glm, 'unknown'), localEvidence: { unavailable: true } },
    ]);
    const source = buildRouteCandidateSource(agent({ limits }));

    const inputs = await source.recentLimitInputs?.([grok, glm], { windowMs: 21_600_000, deadlineMs: 500 });
    expect(limits).toHaveBeenCalledWith([grok, glm], {
      deadlineMs: 500, allowCliFallback: true, background: true, includeLocalEvidence: true, recentWindowMs: 21_600_000,
    });
    expect(inputs?.get('grok')).toEqual({ outcomes: [outcome], stops: [blocking] });
    expect(inputs?.has('glm')).toBe(false);
  });

  it('returns null when the host has no limit lookup', async () => {
    const source = buildRouteCandidateSource(agent());
    await expect(source.recentLimitInputs?.([cliRow('grok')], { windowMs: 1 })).resolves.toBeNull();
  });
});

describe('Code Mode RouteNamespace.decide gate-pin enforcement (PR4 A1)', () => {
  const gateBase = {
    stage: 'gate-0.1' as const,
    request: 'Implement routing adoption',
    taskType: 'FEATURE' as const,
    depth: 'Full' as const,
    phases: [
      { id: 'build', kind: 'implement' as const },
      { id: 'review', kind: 'review' as const },
    ],
  };

  const inventory = userLaneInventory([{ id: 'pc-local', name: 'Local Helper' }]);

  function setup(policy?: 'off' | 'advise' | 'enforce', recording = false) {
    const registry = new UserLanePinRegistry();
    registry.noteUserMessage({ tabId: 'caller', text: 'Use Local Helper' }, inventory);
    const decide = jest.fn().mockResolvedValue({
      stage: 'gate-0.1', routeId: 'r-1', phases: [], unavailable: [], lanes: [],
      learn: 'none', expiresAt: '', refreshIf: [],
    });
    const readSpawnRoutingPolicy = policy === undefined ? undefined : jest.fn(() => policy);
    const { container } = locator({ registered: true, service: { decide }, registry });
    const namespace = buildRouteNamespace({
      hasIDECapabilities: false,
      agent: agent(),
      container,
      ...(readSpawnRoutingPolicy ? { readSpawnRoutingPolicy } : {}),
      isUserPinRecordingActive: () => recording,
      readUserLaneInventory: () => inventory,
    });
    return { namespace, decide, readSpawnRoutingPolicy };
  }

  it('omits verification on hosts that have a registry but do not record', () => {
    expect(setup().namespace).not.toHaveProperty('verifyUserPin');
  });

  it('drops an unnamed lane and its model before requiring reasons, then warns on its card', async () => {
    const { namespace, decide } = setup('enforce', true);
    const card = { phase: 'build', warnings: [], do: { tool: 'ptah_agent_spawn', args: { cli: 'kimi' } } };
    decide.mockResolvedValueOnce({ stage: 'gate-0.1', phases: [card] });
    const result = await namespace.decide({
      ...gateBase,
      pins: [
        { phaseId: 'build', executor: 'codex', model: 'ignored' },
        { phaseId: 'review', executor: 'pc-local', pinReason: 'requested' },
      ],
    }, { sessionKey: 'caller' });
    expect(decide.mock.calls[0][0].pins).toEqual([{ phaseId: 'review', executor: 'pc-local' }]);
    expect(decide.mock.calls[0][2].validatedGatePins).toEqual(new Set([gatePinAttestationKey('review', 'pc-local')]));
    expect(result).toMatchObject({ phases: [{ warnings: [
      { code: 'pin-not-user-named', ignoredLane: 'codex', startedLane: 'kimi' },
    ] }] });
  });

  it('refuses duplicate phases before filtering and requires reasons for named and non-lane pins', async () => {
    const { namespace, decide } = setup('enforce', true);
    await expect(namespace.decide({ ...gateBase, pins: [
      { phaseId: 'build', executor: 'codex' }, { phaseId: 'build', executor: 'kimi' },
    ] })).rejects.toThrow(/at most one pin/);
    for (const executor of ['pc-local', 'subagent:review', 'child-session']) {
      await expect(namespace.decide({ ...gateBase, pins: [{ phaseId: 'build', executor }] },
        { sessionKey: 'caller' })).rejects.toThrow(/requires a pinReason/);
    }
    expect(decide).not.toHaveBeenCalled();
  });

  it('drops a reasoned pin when the trusted caller has no grant', async () => {
    const { namespace, decide } = setup('enforce', true);
    for (const sessionKey of [undefined, 'child']) {
      await namespace.decide({ ...gateBase, pins: [
        { phaseId: 'build', executor: 'pc-local', pinReason: 'agent claims user asked' },
      ] }, { sessionKey });
      const lastCall = decide.mock.calls.at(-1);
      expect(lastCall?.[0].pins).toEqual([]);
      expect(lastCall?.[2]).not.toHaveProperty('validatedGatePins');
    }
  });

  it('binds a unique generic Ptah CLI pin to the named configured agent', async () => {
    const { namespace, decide } = setup('enforce', true);
    await namespace.decide({ ...gateBase, pins: [
      { phaseId: 'build', executor: 'ptah-cli', pinReason: 'requested' },
    ] }, { sessionKey: 'caller' });
    expect(decide.mock.calls[0][0].pins).toEqual([{ phaseId: 'build', executor: 'pc-local' }]);
    expect(decide.mock.calls[0][2].validatedGatePins).toEqual(new Set([gatePinAttestationKey('build', 'pc-local')]));
  });

  it('rejects absent, blank, forged, and mixed-validity gate pins under default enforce before calling service', async () => {
    for (const badArgs of [
      { ...gateBase, pins: [{ phaseId: 'build', executor: 'codex' }] },
      { ...gateBase, pins: [{ phaseId: 'build', executor: 'codex', pinReason: '   ' }] },
      { ...gateBase, pins: [{ phaseId: 'build', executor: 'codex', pinReason: 'ok', gatePinValidated: true }] },
      {
        ...gateBase,
        pins: [
          { phaseId: 'build', executor: 'codex', pinReason: 'user: explicitly requested this lane' },
          { phaseId: 'review', executor: 'claude' },
        ],
      },
      {
        ...gateBase,
        pins: [
          { phaseId: 'build', executor: 'codex', pinReason: 'first pin' },
          { phaseId: 'build', executor: 'claude', pinReason: 'duplicate pin' },
        ],
      },
    ]) {
      const { namespace, decide } = setup();
      await expect(namespace.decide(badArgs as unknown as RouteDecideArgs)).rejects.toThrow();
      expect(decide).not.toHaveBeenCalled();
    }
  });

  it('strips pinReason before service invocation, discards caller proof fields, and mints private proof only for validated pins', async () => {
    const { namespace, decide, readSpawnRoutingPolicy } = setup('enforce');
    const forgedContext = {
      sessionKey: 'sess-1',
      deadlineAtMs: 9999,
      validatedGatePins: new Set([gatePinAttestationKey('review', 'forged')]),
    };
    await namespace.decide({
      ...gateBase,
      pins: [{ phaseId: 'build', executor: 'codex', pinReason: '  user: explicitly requested this lane  ' }],
    }, forgedContext as Parameters<typeof namespace.decide>[1]);
    expect(readSpawnRoutingPolicy).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledTimes(1);
    const [forwardedArgs, , forwardedContext] = decide.mock.calls[0];
    expect(forwardedArgs.pins).toEqual([{ phaseId: 'build', executor: 'codex' }]);
    expect(JSON.stringify(forwardedArgs)).not.toContain('explicitly requested');
    expect(forwardedContext).toEqual({
      sessionKey: 'sess-1',
      deadlineAtMs: 9999,
      validatedGatePins: new Set([gatePinAttestationKey('build', 'codex')]),
    });
  });

  it.each(['off', 'advise'] as const)('allows unreasoned gate pins under %s without attesting them', async (policy) => {
    const { namespace, decide } = setup(policy, true);
    await namespace.decide({
      ...gateBase,
      pins: [{ phaseId: 'build', executor: 'codex' }],
    }, { sessionKey: 'sess-1' });
    expect(decide).toHaveBeenCalledTimes(1);
    const [forwardedArgs, , forwardedContext] = decide.mock.calls[0];
    expect(forwardedArgs.pins).toEqual([{ phaseId: 'build', executor: 'codex' }]);
    expect(forwardedContext).toEqual({ sessionKey: 'sess-1' });
    expect(forwardedContext).not.toHaveProperty('validatedGatePins');
  });
});
