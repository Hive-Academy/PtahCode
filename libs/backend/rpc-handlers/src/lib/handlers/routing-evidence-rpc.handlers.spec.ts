jest.mock('@ptah-extension/cli-agent-runtime', () => ({
  CLI_AGENT_RUNTIME_TOKENS: {
    LANE_LIMIT_LOOKUP: Symbol.for('LaneLimitLookup'),
    SDK_PTAH_CLI_REGISTRY: Symbol.for('SdkPtahCliRegistry'),
  },
}));

import 'reflect-metadata';

import { DatabaseSync } from 'node:sqlite';
import { container } from 'tsyringe';
import { CLI_AGENT_RUNTIME_TOKENS } from '@ptah-extension/cli-agent-runtime';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { LANE_ROUTING_TOKENS, RoutingEvidenceService } from '@ptah-extension/lane-routing';
import { TOKENS, RpcUserError } from '@ptah-extension/vscode-core';
import { RoutingBypassReader, RoutingBypassRecorder, SqliteRoutingBypassStore } from '@ptah-extension/lane-outcomes';
import { MIGRATIONS, type SqliteDatabase } from '@ptah-extension/persistence-sqlite';
import {
  applicableLimits,
  classifyLaneState,
  type AgentGetRoutingEvidenceResult,
  type CliDetectionResult,
  type LaneOutcomeSummary,
  type PlanLimitOwnerSnapshot,
  type PlanLimitWindow,
  type RoutingBypassEvent,
} from '@ptah-extension/shared';
import { RoutingEvidenceRpcHandlers } from './routing-evidence-rpc.handlers';

const METHOD = 'agent:getRoutingEvidence';
const SERVICE_TOKEN = LANE_ROUTING_TOKENS.ROUTING_EVIDENCE_SERVICE;
const rows: CliDetectionResult[] = [
  { cli: 'codex', installed: true, messagingMode: 'queue' },
];
const result: AgentGetRoutingEvidenceResult = {
  windowDays: 30,
  performanceRouting: true,
  lanes: [
    {
      laneId: 'codex',
      family: 'codex',
      catalog: { status: 'never', fetchedAt: null, lastOkAt: null, modelCount: 0 },
      models: [],
    },
  ],
  laneFunnels: [{
    laneId: 'codex', family: 'codex',
    funnel: {
      spawned: 1, completed: 1, delivered: 1, reviewed: 1, approved: 1,
      capacityDropped: 0, failed: 0, noDeliverable: 0, rejected: 0,
      unverified: 0, unresolvedRevise: 0, reviseRounds: 0,
    },
  }],
  bypass: null,
  decisionModels: [],
};
const unavailable = {
  errorCode: 'PERSISTENCE_UNAVAILABLE',
  message: 'Routing evidence is unavailable.',
};

function setup(serviceRegistered = true, listAgents?: () => Promise<unknown>) {
  const runtime = container.createChildContainer();
  const scope = runtime.createChildContainer();
  const registerMethod = jest.fn<
    void,
    [string, (params: unknown) => Promise<AgentGetRoutingEvidenceResult>]
  >();
  const detectAll = jest.fn(async () => rows);
  const read = jest.fn(async (_rows: readonly CliDetectionResult[]) => result);
  const getConfiguration = jest.fn<string[] | undefined, [string, string, string[]]>();

  scope.registerInstance(TOKENS.LOGGER, { error: jest.fn(), warn: jest.fn() });
  scope.registerInstance(TOKENS.RPC_HANDLER, { registerMethod });
  scope.registerInstance(TOKENS.CLI_DETECTION_SERVICE, { detectAll });
  scope.registerInstance(PLATFORM_TOKENS.DI_CONTAINER, scope);
  runtime.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { getConfiguration });
  if (listAgents) {
    runtime.registerInstance(CLI_AGENT_RUNTIME_TOKENS.SDK_PTAH_CLI_REGISTRY, { listAgents });
  }
  if (serviceRegistered) {
    runtime.registerInstance(SERVICE_TOKEN, { read });
  }
  scope.resolve(RoutingEvidenceRpcHandlers).register();

  expect(registerMethod).toHaveBeenCalledTimes(1);
  expect(registerMethod).toHaveBeenCalledWith(METHOD, expect.any(Function));
  const call = registerMethod.mock.calls[0][1];
  return { call, detectAll, getConfiguration, read, runtime };
}

describe('RoutingEvidenceRpcHandlers', () => {
  it.each([{}, undefined])('returns the evidence when called with %p', async (params) => {
    const { call, detectAll, read } = setup();
    await expect(call(params)).resolves.toEqual(result);
    expect(detectAll).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(rows);
  });

  it('marks disabled system CLIs without changing the detection rows', async () => {
    const { call, detectAll, getConfiguration, read } = setup();
    const installed: CliDetectionResult[] = [
      { cli: 'codex', installed: true, messagingMode: 'queue' },
      { cli: 'claude', installed: true, messagingMode: 'queue' },
    ];
    detectAll.mockResolvedValueOnce(installed);
    getConfiguration.mockReturnValue(['codex']);

    await call({});

    expect(getConfiguration).toHaveBeenCalledWith('ptah', 'agentOrchestration.disabledClis', []);
    expect(read).toHaveBeenCalledWith([{ ...installed[0], disabled: true }, installed[1]]);
    expect(installed[0]).not.toHaveProperty('disabled');
  });

  it('includes only runnable Ptah CLI lanes from the parent registry', async () => {
    const ready = {
      id: 'ptah-kimi',
      name: 'Kimi',
      providerName: 'Kimi Code',
      providerId: 'z-ai',
      enabled: true,
      hasApiKey: true,
    };
    const listAgents = jest.fn(async () => [
      ready,
      { ...ready, id: 'disabled', enabled: false },
      { ...ready, id: 'unconfigured', hasApiKey: false },
    ]);
    const { call, read } = setup(true, listAgents);

    await call({});

    expect(listAgents).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith([
      ...rows,
      expect.objectContaining({
        cli: 'ptah-cli',
        installed: true,
        messagingMode: 'queue',
        ptahCliId: ready.id,
        ptahCliName: ready.name,
        providerName: ready.providerName,
        providerId: ready.providerId,
      }),
    ]);
  });

  it('still returns system CLI evidence when the registry list fails', async () => {
    const listAgents = jest.fn().mockRejectedValue(new Error('registry read failed'));
    const { call, read } = setup(true, listAgents);

    await expect(call({})).resolves.toEqual(result);

    expect(listAgents).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(rows);
  });

  it.each([{ refresh: true }, null, 'refresh'])('rejects params %p', async (params) => {
    const { call, detectAll, read } = setup();
    await expect(call(params)).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });
    expect(detectAll).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('returns a user error when the service is absent', async () => {
    const { call, detectAll } = setup(false);
    const response = call({});
    await expect(response).rejects.toBeInstanceOf(RpcUserError);
    await expect(response).rejects.toMatchObject(unavailable);
    expect(detectAll).not.toHaveBeenCalled();
  });

  it('returns a user error when resolving the service fails', async () => {
    const { call, detectAll, runtime } = setup(false);
    runtime.register(SERVICE_TOKEN, {
      useFactory: () => {
        throw new Error('service construction failed');
      },
    });
    await expect(call({})).rejects.toMatchObject(unavailable);
    expect(detectAll).not.toHaveBeenCalled();
  });

  it('returns a user error when detection fails', async () => {
    const { call, detectAll, read } = setup();
    detectAll.mockRejectedValueOnce(new Error('detection failed'));
    await expect(call({})).rejects.toMatchObject(unavailable);
    expect(read).not.toHaveBeenCalled();
  });

  it('returns a user error when the service read rejects', async () => {
    const { call, read } = setup();
    read.mockRejectedValueOnce(new Error('workspace outcome store unavailable'));
    await expect(call({})).rejects.toMatchObject(unavailable);
  });
});

const NOW = Date.UTC(2026, 11, 2);
const ANTIGRAVITY: CliDetectionResult = { cli: 'antigravity', installed: true, messagingMode: 'queue' };

function evidenceService(bypassReader?: RoutingBypassReader) {
  const outcome: LaneOutcomeSummary = {
    runId: 'completed', laneId: 'antigravity', family: 'antigravity', model: 'gemini',
    taskKind: 'implement', verdict: 'delivered', failureClass: null, finalReview: null,
    reviseRounds: 0, endedAt: NOW - 1, durationMs: null, inputTokens: null,
    outputTokens: null, costUsd: null, routingSource: 'ranking',
  };
  return new RoutingEvidenceService({
    bypassReader,
    now: () => NOW,
    performanceRouting: { isEnabled: () => true },
    catalog: {
      get: () => ({ laneId: 'antigravity', status: 'ok', fetchedAt: NOW, lastOkAt: NOW, models: [] }),
      refreshIfDue: jest.fn(),
    },
    outcomeReader: {
      isPersistent: () => true,
      recentOutcomes: async () => [],
      recentWorkspaceOutcomes: async () => [outcome],
    },
  });
}

function poolSnapshot(): PlanLimitOwnerSnapshot {
  const window: PlanLimitWindow = {
    key: 'five_hour', kind: 'five_hour', label: '5-hour session',
    group: 'Claude and GPT models', used: { kind: 'percent', percent: 100 },
    usedSource: 'provider-unofficial', observedAt: NOW - 1,
    resetsAt: NOW + 1_000, lastResetAt: NOW - 60_000,
  };
  return {
    owner: { key: 'antigravity', providerId: 'antigravity', identityKind: 'account', label: 'Account' },
    status: 'available',
    windowSetEstablished: true,
    ownerEvidence: [],
    windows: [window, {
      ...window, group: 'Gemini Models', used: { kind: 'percent', percent: 21 }, resetsAt: NOW + 2_000,
    }, {
      ...window, key: 'weekly', kind: 'weekly', group: 'Gemini Models',
      used: { kind: 'percent', percent: 12 }, resetsAt: NOW + 3_000,
    }],
  };
}

it('returns pool evidence and saturated audit status together with sorted sessions and zero-filled counts', async () => {
  const { call, runtime, detectAll } = setup(false);
  detectAll.mockResolvedValue([ANTIGRAVITY]);
  const state = classifyLaneState(applicableLimits(poolSnapshot(), undefined), {
    now: NOW, nearLimitPercent: 90, freshnessMs: 60_000,
  });
  runtime.registerInstance(CLI_AGENT_RUNTIME_TOKENS.LANE_LIMIT_LOOKUP, {
    lookup: async () => [{ row: ANTIGRAVITY, lookup: 'ok', state }],
  });
  const db = new DatabaseSync(':memory:');
  db.exec(MIGRATIONS.find(({ version }) => version === 84)?.sql ?? '');
  const store = new SqliteRoutingBypassStore({ db: db as unknown as SqliteDatabase });
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const recorder = new RoutingBypassRecorder(store, logger, 1);
  const reader = new RoutingBypassReader(store, recorder, { getWorkspaceRoot: () => '/Workspace/' });
  runtime.registerInstance(SERVICE_TOKEN, evidenceService(reader));
  const event: RoutingBypassEvent = {
    eventId: '1', kind: 'routed', sessionId: 'z', workspaceRoot: '/workspace', occurredAt: NOW,
  };
  const zeroCounts = {
    routedSpawns: 0, pinnedWithoutRoute: 0, enforceRefusals: 0, unroutedSubagentRuns: 0,
    pinnedByPolicy: { off: 0, advise: 0, enforce: 0 },
    pinnedByPinReason: { withPinReason: 0, withoutPinReason: 0 },
  };
  try {
    expect((await call({})).bypass).toEqual({
      degraded: false, droppedCount: 0, totals: zeroCounts, sessions: [],
    });
    recorder.record(event);
    recorder.record({ ...event, eventId: '2', sessionId: 'a' });
    expect((await call({})).bypass).toMatchObject({ degraded: true, droppedCount: 0 });
    await recorder.drain();
    const response = await call({});
    expect(response.lanes[0].pools).toEqual([
      { poolKey: 'antigravity/claude-gpt', label: 'Claude and GPT', state: 'at-limit', usedPercent: 100, resetAt: NOW + 1_000 },
      { poolKey: 'antigravity/gemini', label: 'Gemini', state: 'confirmed-room', usedPercent: 21, resetAt: NOW + 2_000 },
    ]);
    expect(response.bypass).toEqual({
      degraded: true, droppedCount: 0,
      totals: { ...zeroCounts, routedSpawns: 2 },
      sessions: ['a', 'z'].map((sessionId) => ({ ...zeroCounts, sessionId, latestAt: NOW, routedSpawns: 1 })),
    });
    recorder.record({ ...event, eventId: '' });
    expect((await call({})).bypass).toMatchObject({ degraded: true, droppedCount: 1 });
  } finally {
    await recorder.drain();
    db.close();
  }
});

it('retains the catalog and outcome funnel when the quota lookup reports a timeout', async () => {
  const { call, runtime, detectAll } = setup(false);
  detectAll.mockResolvedValue([ANTIGRAVITY]);
  runtime.registerInstance(SERVICE_TOKEN, evidenceService());
  runtime.registerInstance(CLI_AGENT_RUNTIME_TOKENS.LANE_LIMIT_LOOKUP, {
    lookup: async () => [{ row: ANTIGRAVITY, lookup: 'timeout' }],
  });
  const response = await call({});
  expect(response.lanes[0].catalog.status).toBe('ok');
  expect(response.lanes[0]).not.toHaveProperty('pools');
  expect(response.laneFunnels[0].funnel.delivered).toBe(1);
  expect(response.bypass).toBeNull();
});
