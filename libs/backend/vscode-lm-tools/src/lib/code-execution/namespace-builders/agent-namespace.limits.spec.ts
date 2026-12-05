/**
 * `ptah.agent.list` → `ptah.agent.limits` binding (TASK_2026_596, Batch 14;
 * binding carried from Batch 13).
 *
 * Wired to the real `LaneLimitLookupService`: a Ptah CLI row listed by the
 * namespace must carry its `providerId`, or the lookup cannot apply the
 * Ollama Cloud key rule and the lane is left with no owner. A lookup that
 * throws yields one explicit `unknown` per row and borrows no owner.
 */
// The cli-agent-runtime barrel reaches tsyringe, which needs the polyfill.
import 'reflect-metadata';
import {
  LaneLimitLookupService,
  type AgentProcessManager,
  type CliDetectionService,
} from '@ptah-extension/cli-agent-runtime';
import {
  applicableLimits,
  classifyLaneState,
  FRESHNESS_MS,
  NEAR_LIMIT_PERCENT,
  type AgentProcessInfo,
  type CliDetectionResult,
  type LaneOutcomeSummary,
  type PlanLimitOwnerSnapshot,
  type PlanLimitWindow,
  type QuotaOwnerRef,
} from '@ptah-extension/shared';
import { formatLimitColumn } from '../mcp-core/agent-limit.formatter';
import type { AgentLimitWithEvidence, LaneLocalEvidence } from '../types';
import {
  buildAgentNamespace,
  type AgentNamespaceDependencies,
} from './agent-namespace.builder';

type LookupArgs = ConstructorParameters<typeof LaneLimitLookupService>;
type Registry = NonNullable<
  ReturnType<NonNullable<AgentNamespaceDependencies['getPtahCliRegistry']>>
>;

const CLOUD_OWNER: QuotaOwnerRef = {
  key: 'ollama-cloud#credential:011a',
  providerId: 'ollama-cloud',
  identityKind: 'credential',
  label: 'Cloud key',
};

const CLOUD_SNAPSHOT: PlanLimitOwnerSnapshot = {
  owner: CLOUD_OWNER,
  status: 'available',
  windowSetEstablished: false,
  windows: [],
  ownerEvidence: [],
};

const CODEX_ROW: CliDetectionResult = {
  cli: 'codex',
  installed: true,
  messagingMode: 'steer',
};

function lookupService(): {
  service: LaneLimitLookupService;
  ownerForPtahCliKey: jest.Mock;
} {
  const logger = { debug: jest.fn() };
  const ownerForPtahCliKey = jest.fn<Promise<QuotaOwnerRef>, [string, string]>(
    async () => CLOUD_OWNER,
  );
  const owners: LookupArgs[1] = {
    resolveOwnerForLane: async () => undefined,
    lastLaneOwner: () => undefined,
    ownerForPtahCliKey,
  };
  const snapshots: LookupArgs[2] = {
    getOwnerSnapshot: async () => CLOUD_SNAPSHOT,
  };
  const ledger: LookupArgs[3] = { snapshotFor: () => undefined };
  const service = new LaneLimitLookupService(
    logger as Pick<LookupArgs[0], 'debug'> as LookupArgs[0],
    owners,
    snapshots,
    ledger,
  );
  return { service, ownerForPtahCliKey };
}

function deps(
  getLaneLimits: AgentNamespaceDependencies['getLaneLimits'],
): AgentNamespaceDependencies {
  const detection: Pick<CliDetectionService, 'detectAll'> = {
    detectAll: async () => [CODEX_ROW],
  };
  const registry: Pick<Registry, 'listAgents'> = {
    listAgents: async () => [
      {
        id: 'glm-1',
        name: 'Glm',
        providerName: 'Cloud provider',
        providerId: 'ollama-cloud',
        hasApiKey: true,
        enabled: true,
      },
    ],
  };
  return {
    agentProcessManager: {} as AgentProcessManager,
    cliDetectionService: detection as CliDetectionService,
    getWorkspaceRoot: () => 'D:/ws',
    getPtahCliRegistry: () => registry as Registry,
    getLaneLimits,
    logger: { warn: jest.fn() },
  };
}

describe('buildAgentNamespace — limits', () => {
  it('lists a ptah-cli ollama-cloud row with its providerId, and the lookup gives it an owner', async () => {
    const { service, ownerForPtahCliKey } = lookupService();
    const agent = buildAgentNamespace(deps(service.lookup.bind(service)));

    const rows = await agent.list();
    const glm = rows.find((row) => row.ptahCliId === 'glm-1');
    expect(glm?.providerId).toBe('ollama-cloud');

    const limits = await agent.limits?.(rows);
    const glmLimit = limits?.find((limit) => limit.row.ptahCliId === 'glm-1');
    expect(ownerForPtahCliKey).toHaveBeenCalledWith('glm-1', 'ollama-cloud');
    expect(glmLimit?.lookup).toBe('ok');
    expect(glmLimit?.owner).toEqual(CLOUD_OWNER);
    expect(glmLimit?.snapshot).toEqual(CLOUD_SNAPSHOT);
  });

  it('leaves a ptah-cli row without providerId with no owner (why the binding matters)', async () => {
    const { service, ownerForPtahCliKey } = lookupService();
    const agent = buildAgentNamespace(deps(service.lookup.bind(service)));

    const rows = await agent.list();
    const stripped = rows.map((row) => ({ ...row, providerId: undefined }));
    const limits = await agent.limits?.(stripped);

    expect(ownerForPtahCliKey).not.toHaveBeenCalled();
    expect(
      limits?.find((limit) => limit.row.ptahCliId === 'glm-1')?.lookup,
    ).toBe('no-owner');
  });

  it('returns one explicit unknown per row, with no owner, when the lookup throws', async () => {
    const getLaneLimits = jest.fn(async () => {
      throw new Error('lookup down');
    });
    const agent = buildAgentNamespace(deps(getLaneLimits));

    const rows = await agent.list();
    const limits = await agent.limits?.(rows);

    expect(limits).toHaveLength(rows.length);
    for (const [index, limit] of (limits ?? []).entries()) {
      expect(limit.row).toBe(rows[index]);
      expect(limit.lookup).toBe('failed');
      expect(limit.owner).toBeUndefined();
      expect(limit.snapshot).toBeUndefined();
      expect(limit.state).toEqual({
        state: 'unknown',
        reasons: [{ kind: 'lookup-failed', failure: 'failed' }],
        windows: [],
      });
    }
  });

  it('returns undefined when no lookup is wired', async () => {
    const agent = buildAgentNamespace(deps(undefined));
    await expect(agent.limits?.([CODEX_ROW])).resolves.toBeUndefined();
  });
});

describe('buildAgentNamespace — limits with local evidence (TASK_2026_2405)', () => {
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const NOW = Date.UTC(2026, 9, 3, 12, 0);
  const GROK_ROW: CliDetectionResult = {
    cli: 'grok',
    installed: true,
    messagingMode: 'steer',
  };
  const ANTIGRAVITY_ROW: CliDetectionResult = {
    cli: 'antigravity',
    installed: true,
    messagingMode: 'steer',
  };

  function owner(providerId: string): QuotaOwnerRef {
    return {
      key: `${providerId}#account:ab12`,
      providerId,
      identityKind: 'account',
      label: 'Account',
    };
  }

  function result(
    row: CliDetectionResult,
    snapshot: PlanLimitOwnerSnapshot,
  ): AgentLimitWithEvidence {
    return {
      row,
      lookup: 'ok',
      owner: snapshot.owner,
      snapshot,
      state: classifyLaneState(applicableLimits(snapshot, null), {
        now: NOW,
        nearLimitPercent: NEAR_LIMIT_PERCENT,
        freshnessMs: FRESHNESS_MS,
      }),
    };
  }

  /** grok: synthetic no-usage-source snapshot. */
  const grokLimit = result(GROK_ROW, {
    owner: owner('grok'),
    status: 'no-usage-source',
    windowSetEstablished: false,
    windows: [],
    ownerEvidence: [],
  });

  function window(
    group: string,
    percent: number | undefined,
  ): PlanLimitWindow {
    return {
      key: 'five_hour',
      kind: 'five_hour',
      label: '5-hour session',
      group,
      ...(percent !== undefined && {
        used: { kind: 'percent', percent },
        usedSource: 'provider-api',
        resetsAt: NOW + 3 * HOUR,
        resetSource: 'provider-api',
        lastResetAt: NOW - 2 * HOUR,
      }),
      observedAt: NOW - MIN,
    } as PlanLimitWindow;
  }

  function antigravity(
    claudePercent: number | undefined,
  ): AgentLimitWithEvidence {
    return result(ANTIGRAVITY_ROW, {
      owner: owner('antigravity'),
      status: 'available',
      windowSetEstablished: true,
      windows: [
        window('Claude and GPT models', claudePercent),
        window('Gemini Models', undefined),
      ],
      ownerEvidence: [],
    });
  }

  function outcome(
    laneId: string,
    fields: Partial<LaneOutcomeSummary>,
  ): LaneOutcomeSummary {
    return {
      runId: `${laneId}-run`,
      laneId,
      model: 'unknown',
      verdict: 'failed',
      failureClass: 'usage-limit',
      endedAt: NOW - 10 * MIN,
      inputTokens: 10,
      outputTokens: 5,
      costUsd: null,
      ...fields,
    } as LaneOutcomeSummary;
  }

  function evidenceDeps(options: {
    limits: readonly AgentLimitWithEvidence[];
    reader?: { recentOutcomes: jest.Mock };
    records?: readonly Partial<AgentProcessInfo>[];
  }): AgentNamespaceDependencies & { lookupMock: jest.Mock } {
    const lookupMock = jest.fn(async () => [...options.limits]);
    // The lookup is generic over its row type; this fake serves CLI rows only.
    const getLaneLimits = lookupMock as unknown as NonNullable<
      AgentNamespaceDependencies['getLaneLimits']
    >;
    return {
      ...deps(getLaneLimits),
      agentProcessManager: {
        getStatus: () => options.records ?? [],
      } as unknown as AgentProcessManager,
      getLaneOutcomeReader: options.reader ? () => options.reader : undefined,
      lookupMock,
    };
  }

  function present(
    evidence: LaneLocalEvidence | undefined,
  ): Exclude<LaneLocalEvidence, { unavailable: true }> {
    if (!evidence || 'unavailable' in evidence) {
      throw new Error('expected local evidence');
    }
    return evidence;
  }

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('without the flag returns the lookup results unchanged and never reads evidence', async () => {
    const reader = { recentOutcomes: jest.fn() };
    const d = evidenceDeps({ limits: [grokLimit], reader });
    const agent = buildAgentNamespace(d);

    const limits = await agent.limits?.([GROK_ROW], { allowCliFallback: true });

    expect(limits).toEqual([grokLimit]);
    expect(limits?.[0]).not.toHaveProperty('localEvidence');
    expect(reader.recentOutcomes).not.toHaveBeenCalled();
    expect(d.lookupMock).toHaveBeenCalledWith([GROK_ROW], {
      allowCliFallback: true,
    });
  });

  it('grok: a 10-minute-old usage-limit failure with no source is at-limit (U5)', async () => {
    const reader = {
      recentOutcomes: jest.fn(async () => [outcome('grok', {})]),
    };
    const d = evidenceDeps({ limits: [grokLimit], reader });
    const agent = buildAgentNamespace(d);

    const limits = await agent.limits?.([GROK_ROW], {
      includeLocalEvidence: true,
      refresh: true,
    });

    // The evidence keys never reach the lookup.
    expect(d.lookupMock).toHaveBeenCalledWith([GROK_ROW], { refresh: true });
    expect(reader.recentOutcomes).toHaveBeenCalledWith('grok', {
      sinceMs: NOW - 24 * HOUR,
    });
    const evidence = present(limits?.[0].localEvidence);
    expect(evidence.lane).toMatchObject({
      verdict: 'at-limit',
      basis: 'recent-failure',
      provenance: 'error-derived',
      resetEstimated: true,
      resetsAt: NOW + 5 * MIN,
    });
    expect(evidence.recentOutcomes).toEqual([
      {
        runId: 'grok-run',
        laneId: 'grok',
        model: 'unknown',
        verdict: 'failed',
        failureClass: 'usage-limit',
        endedAt: NOW - 10 * MIN,
        inputTokens: 10,
        outputTokens: 5,
        costUsd: null,
      },
    ]);
    expect(formatLimitColumn(limits![0], NOW)).toBe(
      'AT LIMIT (recent usage-limit failure, reset unknown) [error-derived] · no usage source',
    );
  });

  it('uses the recorded stops of the lane: an exact future reset and the last stop', async () => {
    const reader = { recentOutcomes: jest.fn(async () => []) };
    const agent = buildAgentNamespace(
      evidenceDeps({
        limits: [grokLimit],
        reader,
        records: [
          {
            cli: 'grok',
            status: 'failed',
            startedAt: new Date(NOW - 40 * MIN).toISOString(),
            completedAt: new Date(NOW - 30 * MIN).toISOString(),
            stopReason: 'usage-limit',
            stopResetAt: NOW + 2 * HOUR,
          },
          {
            cli: 'codex',
            status: 'failed',
            startedAt: new Date(NOW - 5 * MIN).toISOString(),
            stopReason: 'usage-limit',
          },
        ],
      }),
    );

    const limits = await agent.limits?.([GROK_ROW], {
      includeLocalEvidence: true,
      recentWindowMs: HOUR,
    });

    expect(reader.recentOutcomes).toHaveBeenCalledWith('grok', {
      sinceMs: NOW - HOUR,
    });
    const evidence = present(limits?.[0].localEvidence);
    expect(evidence.lane).toMatchObject({
      verdict: 'at-limit',
      basis: 'recent-failure',
      resetsAt: NOW + 2 * HOUR,
    });
    expect(evidence.lane.resetEstimated).toBeFalsy();
    expect(evidence.lastStop).toEqual({
      stopReason: 'usage-limit',
      at: NOW - 30 * MIN,
      stopResetAt: NOW + 2 * HOUR,
    });
  });

  it('marks the evidence unavailable and keeps the engine verdict when the reader is missing, throws or is slow (U11)', async () => {
    const missing = buildAgentNamespace(evidenceDeps({ limits: [grokLimit] }));
    const throwing = buildAgentNamespace(
      evidenceDeps({
        limits: [grokLimit],
        reader: {
          recentOutcomes: jest.fn(async () => {
            throw new Error('store down');
          }),
        },
      }),
    );
    const slow = buildAgentNamespace(
      evidenceDeps({
        limits: [grokLimit],
        reader: { recentOutcomes: jest.fn(() => new Promise(() => undefined)) },
      }),
    );

    for (const agent of [missing, throwing]) {
      const limits = await agent.limits?.([GROK_ROW], {
        includeLocalEvidence: true,
      });
      expect(limits?.[0].localEvidence).toEqual({ unavailable: true });
      expect(limits?.[0].state).toEqual(grokLimit.state);
      expect(formatLimitColumn(limits![0], NOW)).toBe('no usage source');
    }

    const pending = slow.limits?.([GROK_ROW], { includeLocalEvidence: true });
    await jest.advanceTimersByTimeAsync(2_000);
    const limits = await pending;
    expect(limits?.[0].localEvidence).toEqual({ unavailable: true });
  });

  it('still attaches evidence when the lookup throws', async () => {
    const getLaneLimits = jest.fn(async () => {
      throw new Error('lookup down');
    });
    const agent = buildAgentNamespace({
      ...deps(getLaneLimits),
      getLaneOutcomeReader: () => ({
        recentOutcomes: async () => [outcome('grok', {})],
      }),
    });

    const limits = await agent.limits?.([GROK_ROW], {
      includeLocalEvidence: true,
    });

    expect(limits?.[0].lookup).toBe('failed');
    expect(present(limits?.[0].localEvidence).lane.verdict).toBe('at-limit');
  });

  it('antigravity: splits the evidence by model pool', async () => {
    const limit = antigravity(undefined);
    expect(limit.state.poolAlternatives?.map((pool) => pool.state)).toEqual([
      'unknown',
      'unknown',
    ]);
    const agent = buildAgentNamespace(
      evidenceDeps({
        limits: [limit],
        reader: {
          recentOutcomes: jest.fn(async () => [
            outcome('antigravity', { model: 'claude-sonnet-4-5' }),
          ]),
        },
      }),
    );

    const limits = await agent.limits?.([ANTIGRAVITY_ROW], {
      includeLocalEvidence: true,
    });

    const evidence = present(limits?.[0].localEvidence);
    expect(evidence.pools?.['antigravity/claude-gpt']?.verdict).toBe('at-limit');
    expect(evidence.pools?.['antigravity/gemini']?.verdict).toBe('unknown');
    expect(evidence.lane.verdict).toBe('at-limit');
  });

  it('F3: a near-limit pool does not hide an at-limit pool in the lane verdict', async () => {
    const limit = antigravity(92);
    expect(limit.state.state).toBe('near-limit');
    expect(limit.state.poolAlternatives?.map((pool) => pool.state)).toEqual([
      'near-limit',
      'unknown',
    ]);
    const agent = buildAgentNamespace(
      evidenceDeps({
        limits: [limit],
        reader: {
          recentOutcomes: jest.fn(async () => [
            outcome('antigravity', { model: 'gemini-2.5-pro' }),
          ]),
        },
      }),
    );

    const limits = await agent.limits?.([ANTIGRAVITY_ROW], {
      includeLocalEvidence: true,
    });

    const evidence = present(limits?.[0].localEvidence);
    expect(evidence.pools?.['antigravity/claude-gpt']).toMatchObject({
      verdict: 'near-limit',
      basis: 'windows',
    });
    expect(evidence.pools?.['antigravity/gemini']).toMatchObject({
      verdict: 'at-limit',
      basis: 'recent-failure',
    });
    expect(evidence.lane.verdict).toBe('at-limit');
    expect(evidence.lane.basis).toBe('recent-failure');
  });
});
