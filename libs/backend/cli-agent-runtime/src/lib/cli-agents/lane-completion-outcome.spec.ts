import { EventEmitter } from 'node:events';
import { container } from 'tsyringe';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  InMemoryLaneOutcomeStore,
  LANE_OUTCOME_PIPELINE,
  LANE_OUTCOME_TOKENS,
  startLaneOutcomes,
  LaneOutcomeRecorder,
  OutcomeWritePipeline,
} from '@ptah-extension/lane-outcomes';
import {
  AgentId,
  registerProviderPricing,
  resetPricingMapForTesting,
  type AgentProcessInfo,
  type LaneCompletionSignal,
  type PhaseKind,
} from '@ptah-extension/shared';
import { Logger, TOKENS } from '@ptah-extension/vscode-core';
import type {
  SessionUsageSink,
  SessionUsageContribution,
} from '@ptah-extension/platform-core';
import {
  enqueueLaneCompletionOutcome,
  recordLaneUsageOutcome,
} from './lane-completion-outcome';

describe('enqueueLaneCompletionOutcome', () => {
  const info: AgentProcessInfo = {
    agentId: AgentId.create(),
    cli: 'claude',
    task: 'test',
    workingDirectory: '/workspace',
    status: 'completed',
    startedAt: '2026-11-08T00:00:00.000Z',
    model: 'requested-alias',
  };
  const signal: LaneCompletionSignal = {
    agentId: info.agentId,
    cli: info.cli,
    agentLabel: 'Claude',
    status: info.status,
    startedAt: info.startedAt,
    completedAt: '2026-11-08T00:01:00.000Z',
    durationMs: 60_000,
    taskHeadline: 'test',
    deliverables: [],
    verdict: 'delivered',
    reportsDelivered: 0,
  };
  const routeFacts: NonNullable<AgentProcessInfo['routeFacts']> = {
    routeId: 'route-1',
    phaseId: 'phase-1',
    laneId: 'claude',
    model: 'routed-model',
    effort: 'display-only',
    routedEffort: 'max',
    source: 'model',
    decisionModel: `claude:${'a'.repeat(128)}`,
    proposalConfidence: 0.75,
    calibration: {
      taskType: 'FEATURE',
      depth: 'Full',
      proposalTaskType: 'BUG',
      proposalDepth: 'Partial',
      proposalConfidence: 0.5,
    },
  };

  async function writeOutcome(
    overrides: Partial<Parameters<typeof enqueueLaneCompletionOutcome>[2]>,
    reports: Partial<Parameters<typeof enqueueLaneCompletionOutcome>[4]> = {},
  ) {
    const logger = Object.create(Logger.prototype) as Logger;
    jest.spyOn(logger, 'warn').mockImplementation();
    jest.spyOn(logger, 'error').mockImplementation();
    const store = new InMemoryLaneOutcomeStore();
    const pipeline = new OutcomeWritePipeline(store, logger);
    const recorder = new LaneOutcomeRecorder(pipeline, store, logger);
    try {
      enqueueLaneCompletionOutcome(
        () => recorder,
        logger,
        { ...info, ...overrides },
        'run-1',
        { ...signal, ...reports },
        { authMatched: false },
        null,
      );
      await pipeline.flush();
      return await store.get('run-1');
    } finally {
      await pipeline.dispose();
    }
  }

  it('stores working directory case on case-sensitive hosts', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    if (!platform) throw new Error('Expected a platform descriptor');
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
    try {
      expect(
        await writeOutcome({ workingDirectory: '/work/Repo' }),
      ).toMatchObject({
        workspaceRoot: '/work/Repo',
      });
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  const phaseCases: {
    overrides: Partial<AgentProcessInfo>;
    expected: PhaseKind | null;
  }[] = [
    { overrides: { taskKind: 'implement' }, expected: 'implement' },
    {
      overrides: { taskKind: 'review', phaseKind: 'visual-review' },
      expected: 'visual-review',
    },
    { overrides: {}, expected: null },
  ];

  it.each(phaseCases)(
    'records phase $expected for $overrides',
    async ({ overrides, expected }) => {
      const outcome = await writeOutcome(overrides);
      expect(outcome).toMatchObject({
        phaseKind: expected,
        phaseKindOrigin: expected ? 'host' : null,
        verdict: 'delivered',
        failureClass: null,
      });
      expect(outcome).not.toHaveProperty('declaredSkills');

      const logger = Object.create(Logger.prototype) as Logger;
      const recordUsage = jest.fn<void, [SessionUsageContribution]>();
      recordLaneUsageOutcome(
        { recordUsage },
        logger,
        { ...info, ...overrides },
        signal.completedAt,
        {
          inputTokens: 1,
          outputTokens: 1,
        },
      );
      expect(recordUsage).toHaveBeenCalledTimes(1);
      const [contribution] = recordUsage.mock.calls[0];
      expect(contribution.sessionId).toBe(String(info.agentId));
      expect(contribution.phaseKind ?? null).toBe(expected);
    },
  );

  it.each([
    [
      'verified override',
      { ...routeFacts, source: 'pin', pinOverride: true },
      'route-1',
      'phase-1',
    ],
    ['synthetic pin', { ...routeFacts, source: 'pin' }, 'route-1', 'phase-1'],
    [
      'policy off',
      {
        ...routeFacts,
        source: 'pin',
        pinOverride: true,
        spawnRoutingPolicy: 'off',
      },
      'route-1',
      'phase-1',
    ],
  ] as const)(
    'retains the supplied route identity for %s',
    async (_name, facts, routeId, phaseId) => {
      expect(await writeOutcome({ routeFacts: facts })).toMatchObject({
        routingSource: 'pin',
        routeId,
        phaseId,
      });
    },
  );

  it('retains the original decision but takes capabilities from the lane that actually executed', async () => {
    // `chosenIndex` points at "codex", the candidate ranking originally
    // favored. An authorized pin override can still run a different lane
    // (laneId "claude" below) while keeping this same snapshot: capabilities
    // must come from "claude"'s own candidate, never "codex"'s.
    const decisionSnapshot = {
      decidedAt: 123,
      chosenIndex: 1,
      candidates: ['claude', 'codex'].map((lane) => ({
        lane,
        model: 'm',
        effort: null,
        contextTokens: lane === 'codex' ? 8192 : 2048,
        machineCapabilities: lane === 'codex' ? ['browser'] : [],
        limitState: null,
        usedPct: null,
        hoursToReset: null,
        billing: null,
      })),
    };
    for (const source of ['model', 'ranking', 'pin'] as const) {
      const facts = {
        ...routeFacts,
        source,
        decisionSnapshot,
        ...(source === 'pin' ? { pinOverride: true as const } : {}),
      };
      expect(
        await writeOutcome(
          { routeFacts: facts, taskKind: 'implement' },
          { plannedTokens: 123 },
        ),
      ).toMatchObject({
        routeId: 'route-1',
        phaseId: 'phase-1',
        laneId: 'claude',
        decisionSnapshot,
        routingSource: source,
        phaseKindOrigin: 'host',
        machineCapabilities: null,
        machineCapabilitiesOrigin: null,
        // plannedTokens never comes from the chosen candidate's contextTokens (that is context-window
        // capacity, not a plan): only a value the agent itself reported counts.
        plannedTokens: 123,
        plannedTokensOrigin: 'agent',
        userVerifiedPin: source === 'pin' ? null : false,
      });
    }
    expect(await writeOutcome({})).toMatchObject({
      decisionSnapshot: null,
      routeId: null,
      phaseId: null,
    });
  });

  it('falls back to reported evidence when the executed lane has no matching candidate', async () => {
    const decisionSnapshot = {
      decidedAt: 123,
      chosenIndex: 0,
      candidates: [
        {
          lane: 'codex',
          model: 'm',
          effort: null,
          contextTokens: 8192,
          machineCapabilities: ['browser'],
          limitState: null,
          usedPct: null,
          hoursToReset: null,
          billing: null,
        },
      ],
    };
    const facts = { ...routeFacts, laneId: 'claude', decisionSnapshot };
    expect(
      await writeOutcome(
        { routeFacts: facts },
        { machineCapabilities: ['browser'] },
      ),
    ).toMatchObject({
      laneId: 'claude',
      decisionSnapshot,
      machineCapabilities: ['browser'],
      machineCapabilitiesOrigin: 'agent',
    });
  });

  it('attributes only reported facts to the agent and leaves missing facts unknown', async () => {
    expect(
      await writeOutcome(
        {},
        {
          phaseKind: 'review',
          machineCapabilities: ['browser', 'unknown', 'browser'],
          plannedTokens: 4096,
        },
      ),
    ).toMatchObject({
      phaseKind: 'review',
      phaseKindOrigin: 'agent',
      machineCapabilities: ['browser'],
      machineCapabilitiesOrigin: 'agent',
      plannedTokens: 4096,
      plannedTokensOrigin: 'agent',
      userVerifiedPin: null,
    });
    expect(
      await writeOutcome({}, { machineCapabilities: [], plannedTokens: 0 }),
    ).toMatchObject({
      machineCapabilities: null,
      machineCapabilitiesOrigin: null,
      plannedTokens: null,
      plannedTokensOrigin: null,
      phaseKindOrigin: null,
      userVerifiedPin: null,
    });
  });

  it('distinguishes user verification from a pin override or a pin reason', async () => {
    for (const userVerifiedPin of [true, false, null]) {
      const facts = { ...routeFacts, source: 'pin' as const, userVerifiedPin };
      expect(await writeOutcome({ routeFacts: facts })).toMatchObject({
        userVerifiedPin,
      });
    }
  });

  it('persists run evidence separately and marks concurrent writers on both rows', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lane-evidence-'));
    // The evidence store stays outside the observed worktree, as in the app:
    // inside it, each run's evidence file shows up in the other run's capture.
    const storage = mkdtempSync(join(tmpdir(), 'lane-evidence-store-'));
    const logger = Object.create(Logger.prototype) as Logger;
    jest.spyOn(logger, 'warn').mockImplementation();
    const store = new InMemoryLaneOutcomeStore();
    const pipeline = new OutcomeWritePipeline(store, logger);
    const recorder = new LaneOutcomeRecorder(pipeline, store, logger);
    const host = container.createChildContainer();
    const events = new EventEmitter();
    host.registerInstance(LANE_OUTCOME_TOKENS.RECORDER, recorder);
    host.registerInstance(LANE_OUTCOME_PIPELINE, pipeline);
    host.registerInstance(PLATFORM_TOKENS.PLATFORM_INFO, {
      extensionPath: root,
      globalStoragePath: storage,
    });
    host.registerInstance(TOKENS.AGENT_PROCESS_MANAGER, {
      events,
      findAgentInfo: () => info,
    });
    const dispose = startLaneOutcomes(host, logger);
    try {
      host.resolve(TOKENS.AGENT_PROCESS_MANAGER);
      host.resolve(TOKENS.AGENT_PROCESS_MANAGER);
      expect(events.listenerCount('agent:lane-run-started')).toBe(1);
      // hostVersion() still reads this file, but its mtime is pinned well
      // before the run starts: a real delay here would still race the
      // baseline snapshot's own clock-skew tolerance under load.
      writeFileSync(
        join(root, 'package.json'),
        JSON.stringify({ version: '1.2.3' }),
      );
      const longAgo = new Date(Date.now() - 60_000);
      utimesSync(join(root, 'package.json'), longAgo, longAgo);
      execFileSync('git', ['init', '-q'], { cwd: root });
      execFileSync(
        'git',
        [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.org',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '--allow-empty',
          '-qm',
          'start',
        ],
        { cwd: root },
      );
      const head = () =>
        execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: root,
          encoding: 'utf8',
        }).trim();
      const baseCommit = head();
      execFileSync(
        'git',
        ['update-ref', 'refs/remotes/origin/main', baseCommit],
        { cwd: root },
      );
      execFileSync(
        'git',
        [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.org',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '--allow-empty',
          '-qm',
          'task',
        ],
        { cwd: root },
      );
      const headSha = head();
      const agents = [info, { ...info, agentId: AgentId.create() }].map(
        (agent) => ({ ...agent, workingDirectory: root }),
      );
      events.emit('agent:lane-run-started', {
        agentId: agents[0].agentId,
        turnSeq: 1,
        workingDirectory: root,
      });
      for (const agent of agents) events.emit('agent:spawned', agent);
      for (const agent of agents) {
        events.emit('agent:turn-settled', agent);
        enqueueLaneCompletionOutcome(
          () => recorder,
          logger,
          agent,
          agent.agentId,
          signal,
          { authMatched: false },
          null,
        );
      }
      await dispose();
      for (const { agentId } of agents) {
        expect(await store.get(agentId)).toMatchObject({
          hostVersion: '1.2.3',
          headSha,
          baseCommit,
          overlapped: true,
        });
        const key = createHash('sha256').update(agentId).digest('hex');
        expect(
          JSON.parse(
            readFileSync(
              join(storage, 'lane-run-changes', key + '.json'),
              'utf8',
            ),
          ),
        ).toMatchObject({
          runId: agentId,
          source: 'git',
          paths: expect.any(Array),
        });
      }
    } finally {
      if (events.listenerCount('agent:lane-run-started')) await dispose();
      rmSync(root, { recursive: true, force: true });
      rmSync(storage, { recursive: true, force: true });
    }
    expect(events.eventNames()).toEqual([]);
  });

  it('leaves the routed values null when routing supplies only display defaults', async () => {
    expect(
      await writeOutcome({
        routeFacts: {
          ...routeFacts,
          model: 'lane-default',
          routedEffort: undefined,
        },
        modelSource: 'setting',
      }),
    ).toMatchObject({
      modelSource: 'setting',
      routedModel: null,
      routedEffort: null,
    });
  });

  it('persists all routing and native facts, including a truncated decision model', async () => {
    expect(
      await writeOutcome({
        modelSource: 'request',
        observedModel: 'telemetry-model',
        reportedSession: {
          model: 'native-model',
          effort: 'medium',
          efforts: { provenance: 'unknown' },
        },
        spawnEffort: {
          requested: 'max',
          sent: 'high',
          source: 'request',
          provenance: 'ptah-fallback',
          disposition: 'fallback-mapped',
        },
        routeFacts,
        routingSource: 'pin',
      }),
    ).toMatchObject({
      model: 'requested-alias',
      modelSource: 'request',
      resolvedModel: 'native-model',
      resolvedModelProvenance: 'native',
      requestedEffort: 'max',
      effort: 'high',
      effortSource: 'request',
      effortProvenance: 'ptah-fallback',
      effortDisposition: 'fallback-mapped',
      resolvedEffort: 'medium',
      resolvedEffortProvenance: 'native',
      routedModel: 'routed-model',
      routedEffort: 'max',
      decisionModel: `claude:${'a'.repeat(121)}`,
      proposalConfidence: 0.75,
      routingSource: 'model',
      calibrationTaskType: 'FEATURE',
      calibrationDepth: 'Full',
      proposalTaskType: 'BUG',
      proposalDepth: 'Partial',
    });
  });

  it('records unequal gate and pre-flight proposal confidences independently', async () => {
    expect(await writeOutcome({ routeFacts })).toMatchObject({
      proposalConfidence: 0.75,
      calibrationProposalConfidence: 0.5,
    });
  });

  it('preserves explicit null calibration fields and zero pre-flight confidence', async () => {
    expect(
      await writeOutcome({
        routeFacts: {
          ...routeFacts,
          proposalConfidence: null,
          calibration: {
            taskType: null,
            depth: null,
            proposalTaskType: null,
            proposalDepth: null,
            proposalConfidence: 0,
          },
        },
      }),
    ).toMatchObject({
      calibrationTaskType: null,
      calibrationDepth: null,
      proposalTaskType: null,
      proposalDepth: null,
      proposalConfidence: null,
      calibrationProposalConfidence: 0,
    });
  });

  it('stores an outcome even when model and effort values exceed the row bounds', async () => {
    expect(
      await writeOutcome({
        reportedSession: {
          model: ` ${'m'.repeat(205)} `,
          effort: ` ${'e'.repeat(38)} `,
          efforts: { provenance: 'unknown' },
        },
        spawnEffort: {
          requested: 'r'.repeat(33),
          sent: 's'.repeat(34),
          source: 'request',
          provenance: 'native',
          disposition: 'native-match',
        },
        routeFacts: {
          ...routeFacts,
          model: 'n'.repeat(201),
          routedEffort: 't'.repeat(33),
        },
      }),
    ).toMatchObject({
      resolvedModel: 'm'.repeat(200),
      resolvedModelProvenance: 'native',
      resolvedEffort: 'e'.repeat(32),
      resolvedEffortProvenance: 'native',
      requestedEffort: 'r'.repeat(32),
      effort: 's'.repeat(32),
      routedModel: 'n'.repeat(200),
      routedEffort: 't'.repeat(32),
    });
  });

  it('records blank reported model, effort and decision model as absent', async () => {
    expect(
      await writeOutcome({
        reportedSession: {
          model: '',
          effort: '  ',
          efforts: { provenance: 'unknown' },
        },
        routeFacts: { ...routeFacts, decisionModel: '  ' },
      }),
    ).toMatchObject({
      resolvedModel: null,
      resolvedModelProvenance: 'unknown',
      resolvedEffort: null,
      resolvedEffortProvenance: 'unknown',
      decisionModel: null,
    });
  });

  it('uses telemetry only when the adapter has no session state', async () => {
    expect(
      await writeOutcome({ observedModel: 'telemetry-model', routeFacts }),
    ).toMatchObject({
      resolvedModel: 'telemetry-model',
      resolvedModelProvenance: 'native',
      resolvedEffort: null,
      resolvedEffortProvenance: 'unknown',
      routingSource: 'model',
    });
    expect(
      await writeOutcome({
        observedModel: 'telemetry-model',
        reportedSession: {
          model: null,
          effort: null,
          efforts: { provenance: 'unknown' },
        },
      }),
    ).toMatchObject({
      resolvedModel: null,
      resolvedModelProvenance: 'unknown',
      resolvedEffort: null,
      resolvedEffortProvenance: 'unknown',
    });
  });

  it('records unknown resolved values and null facts when neither source reports them', async () => {
    expect(await writeOutcome({})).toMatchObject({
      modelSource: null,
      resolvedModel: null,
      resolvedModelProvenance: 'unknown',
      requestedEffort: null,
      effort: null,
      effortSource: null,
      effortProvenance: null,
      effortDisposition: null,
      resolvedEffort: null,
      resolvedEffortProvenance: 'unknown',
      routedModel: null,
      routedEffort: null,
      decisionModel: null,
      proposalConfidence: null,
      routingSource: 'not-routed',
      calibrationTaskType: null,
      calibrationDepth: null,
      proposalTaskType: null,
      proposalDepth: null,
    });
  });
});

describe('recordLaneUsageOutcome model attribution', () => {
  const info: AgentProcessInfo = {
    agentId: AgentId.create(),
    cli: 'claude',
    task: 'test',
    workingDirectory: 'C:/workspace',
    status: 'completed',
    startedAt: '2026-11-08T00:00:00.000Z',
    model: 'requested-alias',
  };
  const logger = Object.create(Logger.prototype) as Logger;
  jest.spyOn(logger, 'warn').mockImplementation();
  jest.spyOn(logger, 'error').mockImplementation();

  it('counts missing API usage while preserving the API provider without a subscription reference', async () => {
    const count = jest
      .spyOn(LaneOutcomeRecorder, 'countCodexUsageReason')
      .mockImplementation();
    try {
      const recordUsage = jest.fn();
      const completedAt = '2026-11-08T00:01:00.000Z';
      recordLaneUsageOutcome(
        { recordUsage },
        logger,
        {
          ...info,
          cli: 'codex-api',
          providerId: 'codex-api',
        },
        completedAt,
        undefined,
      );
      await Promise.resolve();
      expect(recordUsage).toHaveBeenCalledWith(
        expect.objectContaining({ providerId: 'codex-api' }),
      );
      expect(recordUsage.mock.calls[0][0]).not.toHaveProperty('accountRef');
      expect(count).toHaveBeenCalledWith(
        `${info.agentId}:${completedAt}`,
        'no-usage-event',
      );
    } finally {
      count.mockRestore();
    }
  });

  it.each(['ambient', `ambient:${'b'.repeat(64)}`, 'profile-1'])(
    'uses the admitted Codex reference %s',
    (usageRef) => {
      const recordUsage = jest.fn();
      recordLaneUsageOutcome(
        { recordUsage },
        logger,
        {
          ...info,
          cli: 'codex',
          codexAccount: { route: { usageRef } },
        },
        '2026-11-08T00:01:00.000Z',
        { inputTokens: 10, outputTokens: 2 },
      );
      expect(recordUsage).toHaveBeenCalledWith(
        expect.objectContaining({ accountRef: usageRef }),
      );
    },
  );

  it.each([
    undefined,
    { route: {} },
    { route: { usageRef: '' } },
    { route: { usageRef: 'x'.repeat(129) } },
  ])(
    'omits accountRef without a usable Codex admission (%j)',
    (codexAccount) => {
      const records: SessionUsageContribution[] = [];
      recordLaneUsageOutcome(
        {
          recordUsage: (value) => {
            records.push(value);
          },
        },
        logger,
        {
          ...info,
          cli: 'codex',
          codexAccount,
        },
        '2026-11-08T00:01:00.000Z',
        undefined,
      );
      expect(records).toHaveLength(1);
      expect(records[0]).not.toHaveProperty('accountRef');
    },
  );

  it.each([
    ['one model', 'actual-model', 'actual-model'],
    ['mixed models', undefined, null],
    ['missing model', undefined, null],
  ])(
    '%s does not attribute cost to the requested alias',
    (_, model, expected) => {
      const records: SessionUsageContribution[] = [];
      const sink: SessionUsageSink = {
        recordUsage: (value) => {
          records.push(value);
        },
      };
      recordLaneUsageOutcome(sink, logger, info, '2026-11-08T00:01:00.000Z', {
        inputTokens: 10,
        outputTokens: 2,
        costUsd: 0.001,
        ...(model ? { model } : {}),
      });
      expect(records).toHaveLength(1);
      expect(records[0].models[0].modelId).toBe(expected);
    },
  );

  const launch = {
    key: 'gemini-api#credential:0123456789abcdef',
    providerId: 'gemini-api',
    identityKind: 'credential',
    label: 'Gemini API',
  } as const;

  it.each([undefined, 'antigravity-cli', 'gemini-api'] as const)(
    'attributes agy usage to %s only',
    (nativeConnectionId) => {
      const records: SessionUsageContribution[] = [];
      const api = nativeConnectionId === 'gemini-api';
      recordLaneUsageOutcome(
        {
          recordUsage: (value) => {
            records.push(value);
          },
        },
        logger,
        {
          ...info,
          cli: 'antigravity',
          nativeConnectionId,
          quotaOwner: launch,
        },
        '2026-11-08T00:01:00.000Z',
        {
          model: 'observed',
          inputTokens: 10,
          outputTokens: 2,
          cacheReadTokens: 1,
          cacheWriteTokens: 3,
          costUsd: 0.001,
        },
      );
      expect(records[0]).toMatchObject({
        providerId: nativeConnectionId ?? 'antigravity-cli',
        billingMode: api ? 'api-key' : 'subscription',
        totalCostBasis: api ? 'reported' : 'covered-by-subscription',
        totalCostMicroUsd: 1000,
        totalCostAuthority: 'provider-reported',
        models: [
          expect.objectContaining({
            modelId: 'observed',
            cacheReadTokens: 1,
            cacheCreationTokens: 3,
          }),
        ],
      });
      expect(records[0].ownerKey).toBe(api ? launch.key : undefined);
    },
  );

  it.each(['gemini-api', 'antigravity-cli'] as const)(
    'prices observed %s tokens with the shared catalog',
    (nativeConnectionId) => {
      const records: SessionUsageContribution[] = [];
      registerProviderPricing({
        'google/gemini-4-hydrogen': {
          inputCostPerToken: 1e-6,
          outputCostPerToken: 4e-6,
          cacheReadCostPerToken: 2e-7,
          cacheCreationCostPerToken: 2e-6,
          catalogVersion: 'test-version',
        },
      });
      try {
        recordLaneUsageOutcome(
          {
            recordUsage: (value) => {
              records.push(value);
            },
          },
          logger,
          {
            ...info,
            cli: 'antigravity',
            nativeConnectionId,
            quotaOwner: launch,
          },
          '2026-11-08T00:01:00.000Z',
          {
            model: 'gemini-4-hydrogen-low',
            inputTokens: 1000,
            outputTokens: 100,
            cacheReadTokens: 500,
            cacheWriteTokens: 10,
          },
        );
        expect(records[0]).toMatchObject({
          totalCostBasis:
            nativeConnectionId === 'gemini-api'
              ? 'estimated'
              : 'covered-by-subscription',
          totalCostMicroUsd: 1520,
          totalCostAuthority: 'model-priced',
          pricingVersion: 'test-version',
          models: [
            {
              modelId: 'gemini-4-hydrogen-low',
              rate: {
                inputMicroUsdPerMtok: 1_000_000,
                outputMicroUsdPerMtok: 4_000_000,
                cacheReadMicroUsdPerMtok: 200_000,
                cacheCreationMicroUsdPerMtok: 2_000_000,
                source: 'openrouter',
                version: 'test-version',
              },
            },
          ],
        });
      } finally {
        resetPricingMapForTesting();
      }
    },
  );

  it.each([
    {
      inputTokens: 100_000,
      contextTokens: undefined,
      expectedCostMicroUsd: 10_000,
      inputRate: 100_000,
      outputRate: 500_000,
    },
    {
      inputTokens: 100_001,
      contextTokens: undefined,
      expectedCostMicroUsd: 50_000,
      inputRate: 500_000,
      outputRate: 2_500_000,
    },
    {
      inputTokens: 1_000,
      contextTokens: 100_000,
      expectedCostMicroUsd: 100,
      inputRate: 100_000,
      outputRate: 500_000,
    },
    {
      inputTokens: 1_000,
      contextTokens: 100_001,
      expectedCostMicroUsd: 500,
      inputRate: 500_000,
      outputRate: 2_500_000,
    },
  ])(
    'stores the Haiku 5.5 tier applied for input=$inputTokens context=$contextTokens',
    ({
      inputTokens,
      contextTokens,
      expectedCostMicroUsd,
      inputRate,
      outputRate,
    }) => {
      const records: SessionUsageContribution[] = [];
      recordLaneUsageOutcome(
        {
          recordUsage: (value) => {
            records.push(value);
          },
        },
        logger,
        {
          ...info,
          cli: 'antigravity',
          nativeConnectionId: 'antigravity-cli',
          quotaOwner: launch,
        },
        '2026-11-08T00:01:00.000Z',
        {
          model: 'claude-haiku-5-5',
          inputTokens,
          outputTokens: 0,
          ...(contextTokens !== undefined ? { contextTokens } : {}),
        },
      );
      expect(records[0]).toMatchObject({
        totalCostMicroUsd: expectedCostMicroUsd,
        models: [
          {
            modelId: 'claude-haiku-5-5',
            rate: {
              inputMicroUsdPerMtok: inputRate,
              outputMicroUsdPerMtok: outputRate,
              source: 'bundled',
            },
          },
        ],
      });
    },
  );

  it('rejects malformed owner material and leaves an unpriced model unknown', () => {
    const sentinel = 'invalid-credential-sentinel';
    const records: SessionUsageContribution[] = [];
    recordLaneUsageOutcome(
      {
        recordUsage: (value) => {
          records.push(value);
        },
      },
      logger,
      {
        ...info,
        cli: 'antigravity',
        nativeConnectionId: 'gemini-api',
        quotaOwner: { ...launch, key: sentinel },
      },
      '2026-11-08T00:01:00.000Z',
      { model: 'unknown-model', inputTokens: 10, outputTokens: 2 },
    );
    expect(records[0]).toMatchObject({
      billingMode: 'api-key',
      totalCostBasis: 'unknown',
      totalCostMicroUsd: null,
    });
    expect(records[0].ownerKey).toBeUndefined();
    expect(JSON.stringify(records)).not.toContain(sentinel);
  });

  it('records lane executor and phase dimensions', () => {
    const records: SessionUsageContribution[] = [];
    const sink: SessionUsageSink = {
      recordUsage: (value) => {
        records.push(value);
      },
    };
    const phasedInfo: AgentProcessInfo = { ...info, phaseKind: 'implement' };
    recordLaneUsageOutcome(
      sink,
      logger,
      phasedInfo,
      '2026-11-08T00:01:00.000Z',
      {
        inputTokens: 1,
        outputTokens: 1,
      },
    );
    expect(records[0]).toMatchObject({
      executorType: 'lane',
      phaseKind: 'implement',
    });
  });

  it('keys the contribution by the workspace override when one is given', () => {
    const records: SessionUsageContribution[] = [];
    const sink: SessionUsageSink = {
      recordUsage: (value) => {
        records.push(value);
      },
    };
    recordLaneUsageOutcome(
      sink,
      logger,
      info,
      '2026-11-08T00:01:00.000Z',
      {
        inputTokens: 1,
        outputTokens: 1,
      },
      null,
      undefined,
      undefined,
      'D:/review-root',
    );
    expect(records).toHaveLength(1);
    expect(records[0].workspaceKey).toBe('D:/review-root');
  });

  it('keys the contribution by the working directory without an override', () => {
    const records: SessionUsageContribution[] = [];
    const sink: SessionUsageSink = {
      recordUsage: (value) => {
        records.push(value);
      },
    };
    recordLaneUsageOutcome(sink, logger, info, '2026-11-08T00:01:00.000Z', {
      inputTokens: 1,
      outputTokens: 1,
    });
    expect(records).toHaveLength(1);
    expect(records[0].workspaceKey).toBe('C:/workspace');
  });
});

describe('enqueueLaneCompletionOutcome verdict', () => {
  it('records a caller stop as a failed row with status stopped', () => {
    const logger = Object.create(Logger.prototype) as Logger;
    jest.spyOn(logger, 'warn').mockImplementation();
    const recordLaneCompletion = jest.fn();
    const info: AgentProcessInfo = {
      agentId: AgentId.create(),
      cli: 'claude',
      task: 'test',
      workingDirectory: 'C:/workspace',
      status: 'stopped',
      startedAt: '2026-11-08T00:00:00.000Z',
    };
    const signal = {
      verdict: 'stopped',
      completedAt: '2026-11-08T00:01:00.000Z',
      durationMs: 60_000,
    } as LaneCompletionSignal;
    enqueueLaneCompletionOutcome(
      () => ({ recordLaneCompletion }),
      logger,
      info,
      'run-1',
      signal,
      { authMatched: false },
      null,
    );
    expect(recordLaneCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        verdict: 'failed',
        status: 'stopped',
        failureClass: 'user-stop',
      }),
      expect.anything(),
    );
  });
});

describe('enqueueLaneCompletionOutcome limit window and reset', () => {
  const reset = Date.parse('2026-11-08T05:00:00.000Z');
  const failedSignal = {
    verdict: 'failed',
    completedAt: '2026-11-08T00:01:00.000Z',
    durationMs: 60_000,
  } as LaneCompletionSignal;

  function recordedRow(
    overrides: Partial<AgentProcessInfo>,
    signal = failedSignal,
    infrastructureMatched?: boolean,
  ) {
    const logger = Object.create(Logger.prototype) as Logger;
    jest.spyOn(logger, 'warn').mockImplementation();
    const recordLaneCompletion = jest.fn();
    const info: AgentProcessInfo = {
      agentId: AgentId.create(),
      cli: 'claude',
      task: 'test',
      workingDirectory: '/workspace',
      status: 'failed',
      startedAt: '2026-11-08T00:00:00.000Z',
      ...overrides,
    };
    enqueueLaneCompletionOutcome(
      () => ({ recordLaneCompletion }),
      logger,
      info,
      'run-1',
      signal,
      { authMatched: false, infrastructureMatched },
      null,
    );
    expect(recordLaneCompletion).toHaveBeenCalledTimes(1);
    return recordLaneCompletion.mock.calls[0][0];
  }

  it('persists a parsed reset and window kind on a usage-limit stop', () => {
    expect(
      recordedRow({
        failureKind: 'quota',
        stopReason: 'usage-limit',
        stopResetAt: reset,
        stopWindowKind: 'weekly',
        stopResetSource: 'error-derived',
      }),
    ).toMatchObject({
      failureClass: 'usage-limit',
      limitWindowKind: 'weekly',
      limitResetAt: reset,
    });
  });

  it.each([0, 1])(
    'persists the Grok weekly window without a reset for exit %i',
    (exitCode) => {
      expect(
        recordedRow({
          cli: 'grok',
          exitCode,
          failureKind: 'quota',
          stopReason: 'usage-limit',
          stopWindowKind: 'weekly',
        }),
      ).toMatchObject({
        failureClass: 'usage-limit',
        limitWindowKind: 'weekly',
        limitResetAt: null,
      });
    },
  );

  it('retains a delivered verdict when transport evidence is also present', () => {
    expect(
      recordedRow(
        { status: 'completed' },
        { ...failedSignal, verdict: 'delivered' },
        true,
      ),
    ).toMatchObject({
      verdict: 'delivered',
      failureClass: null,
      limitWindowKind: null,
      limitResetAt: null,
    });
  });

  it('rounds a fractional-millisecond parsed reset to an integer', () => {
    expect(
      recordedRow({
        failureKind: 'quota',
        stopReason: 'usage-limit',
        stopResetAt: reset + 0.456,
        stopWindowKind: 'weekly',
        stopResetSource: 'error-derived',
      }),
    ).toMatchObject({
      failureClass: 'usage-limit',
      limitWindowKind: 'weekly',
      limitResetAt: reset,
    });
  });

  it('never persists a ledger-sourced reset as a parsed one', () => {
    expect(
      recordedRow({
        failureKind: 'quota',
        stopReason: 'usage-limit',
        stopResetAt: reset,
        stopResetSource: 'ledger',
      }),
    ).toMatchObject({
      failureClass: 'usage-limit',
      limitWindowKind: null,
      limitResetAt: null,
    });
  });

  it('records both fields as null on a run that is not a usage-limit stop', () => {
    expect(
      recordedRow(
        { status: 'completed' },
        { ...failedSignal, verdict: 'delivered' },
      ),
    ).toMatchObject({
      failureClass: null,
      limitWindowKind: null,
      limitResetAt: null,
    });
  });

  it('records both fields as null when the usage-limit class has no usage-limit stop', () => {
    expect(
      recordedRow({
        failureKind: 'quota',
        stopReason: 'session-mismatch',
        stopResetAt: reset,
        stopWindowKind: 'weekly',
        stopResetSource: 'error-derived',
      }),
    ).toMatchObject({
      failureClass: 'usage-limit',
      limitWindowKind: null,
      limitResetAt: null,
    });
  });
});

describe('enqueueLaneCompletionOutcome onChanges', () => {
  const info: AgentProcessInfo = {
    agentId: AgentId.create(),
    cli: 'claude',
    task: 'test',
    workingDirectory: '/workspace',
    status: 'completed',
    startedAt: '2026-11-08T00:00:00.000Z',
  };
  const signal: LaneCompletionSignal = {
    agentId: info.agentId,
    cli: info.cli,
    agentLabel: 'Claude',
    status: info.status,
    startedAt: info.startedAt,
    completedAt: '2026-11-08T00:01:00.000Z',
    durationMs: 60_000,
    taskHeadline: 'test',
    deliverables: [],
    verdict: 'delivered',
    reportsDelivered: 0,
  };

  it('passes onChanges to recordLaneCompletion and calls it once via the recorder', async () => {
    const logger = Object.create(Logger.prototype) as Logger;
    jest.spyOn(logger, 'warn').mockImplementation();
    const store = new InMemoryLaneOutcomeStore();
    const pipeline = new OutcomeWritePipeline(store, logger);
    const recorder = new LaneOutcomeRecorder(pipeline, store, logger);
    const onChanges = jest.fn();
    try {
      enqueueLaneCompletionOutcome(
        () => recorder,
        logger,
        info,
        'run-on-changes',
        signal,
        { authMatched: false },
        null,
        undefined,
        onChanges,
      );
      await pipeline.flush();
      expect(onChanges).toHaveBeenCalledTimes(1);
      expect(onChanges).toHaveBeenCalledWith(null);
      expect(await store.get('run-on-changes')).not.toBeNull();
    } finally {
      await pipeline.dispose();
    }
  });

  it('does not call onChanges when no recorder exists', () => {
    const logger = Object.create(Logger.prototype) as Logger;
    jest.spyOn(logger, 'warn').mockImplementation();
    jest.spyOn(logger, 'debug').mockImplementation();
    const onChanges = jest.fn();
    enqueueLaneCompletionOutcome(
      () => null,
      logger,
      info,
      'run-no-recorder',
      signal,
      { authMatched: false },
      null,
      undefined,
      onChanges,
    );
    expect(onChanges).not.toHaveBeenCalled();
  });
});
