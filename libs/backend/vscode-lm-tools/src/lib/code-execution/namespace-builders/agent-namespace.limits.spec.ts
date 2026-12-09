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
import { engineOf } from './agent-limit-evidence';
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
    getScopedWorkspaceRoot: () => 'D:/ws',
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

  /** codex: a single confirmed-room window, well under NEAR_LIMIT_PERCENT. */
  const codexLimit = result(CODEX_ROW, {
    owner: owner('codex'),
    status: 'available',
    windowSetEstablished: true,
    windows: [window('primary', 10)],
    ownerEvidence: [],
  });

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
    // PR #1684 review: every usage-limit stop the verdict reads is forwarded.
    expect(evidence.usageLimitStops).toEqual([evidence.lastStop]);
  });

  it('a confirmed-room engine with a fresh parsed-reset stop is marked at-limit (TASK_2026_2408, finding 7)', async () => {
    expect(codexLimit.state.state).toBe('confirmed-room');
    const reader = { recentOutcomes: jest.fn(async () => []) };
    const agent = buildAgentNamespace(
      evidenceDeps({
        limits: [codexLimit],
        reader,
        records: [
          {
            cli: 'codex',
            status: 'failed',
            startedAt: new Date(NOW - 10 * MIN).toISOString(),
            completedAt: new Date(NOW - 5 * MIN).toISOString(),
            stopReason: 'usage-limit',
            stopResetAt: NOW + HOUR,
            stopWindowKind: 'five_hour',
            stopResetSource: 'error-derived',
          },
        ],
      }),
    );

    const limits = await agent.limits?.([CODEX_ROW], {
      includeLocalEvidence: true,
    });

    const evidence = present(limits?.[0].localEvidence);
    expect(evidence.lane).toMatchObject({
      verdict: 'at-limit',
      basis: 'recent-failure',
      provenance: 'error-derived',
      resetsAt: NOW + HOUR,
      windowKind: 'five_hour',
    });
  });

  it('carries a persisted limitWindowKind/limitResetAt through compactOutcome() into recentOutcomes (review round 2, finding 1)', async () => {
    const reader = {
      recentOutcomes: jest.fn(async () => [
        outcome('grok', { limitWindowKind: 'weekly', limitResetAt: NOW + 2 * HOUR }),
      ]),
    };
    const agent = buildAgentNamespace(evidenceDeps({ limits: [grokLimit], reader }));

    const limits = await agent.limits?.([GROK_ROW], {
      includeLocalEvidence: true,
    });

    const evidence = present(limits?.[0].localEvidence);
    expect(evidence.recentOutcomes[0]).toMatchObject({
      limitWindowKind: 'weekly',
      limitResetAt: NOW + 2 * HOUR,
    });
  });

  it('carries durationMs through compactOutcome() so the health breaker can read it', async () => {
    const reader = {
      recentOutcomes: jest.fn(async () => [outcome('grok', { durationMs: 14_000 })]),
    };
    const agent = buildAgentNamespace(evidenceDeps({ limits: [grokLimit], reader }));

    const limits = await agent.limits?.([GROK_ROW], { includeLocalEvidence: true });

    expect(present(limits?.[0].localEvidence).recentOutcomes[0]).toMatchObject({ durationMs: 14_000 });
  });

  it('drops another workspace\'s stop record, consistent with the outcome reader\'s own workspace scoping (PR #1680 follow-up)', async () => {
    const reader = { recentOutcomes: jest.fn(async () => []) };
    const agent = buildAgentNamespace(
      evidenceDeps({
        limits: [grokLimit],
        reader,
        records: [
          {
            // Newer than the same-workspace stop below, so dropping it (not
            // merely sorting it second) is the only way `lastStop`/
            // `usageLimitStops` can end up pointing at the other record.
            cli: 'grok',
            status: 'failed',
            startedAt: new Date(NOW - 10 * MIN).toISOString(),
            completedAt: new Date(NOW - 5 * MIN).toISOString(),
            stopReason: 'usage-limit',
            workspaceKey: 'D:/other-workspace',
          },
          {
            cli: 'grok',
            status: 'failed',
            startedAt: new Date(NOW - 40 * MIN).toISOString(),
            completedAt: new Date(NOW - 30 * MIN).toISOString(),
            stopReason: 'usage-limit',
            workspaceKey: 'D:/ws',
          },
        ],
      }),
    );

    // `deps()` resolves the call's workspace to 'D:/ws' (`getScopedWorkspaceRoot`).
    const limits = await agent.limits?.([GROK_ROW], {
      includeLocalEvidence: true,
    });

    const evidence = present(limits?.[0].localEvidence);
    expect(evidence.lastStop).toMatchObject({ at: NOW - 30 * MIN });
    expect(evidence.usageLimitStops).toHaveLength(1);
    expect(evidence.totals?.usageLimitFailures).toBe(1);
  });

  it('keeps a worktree stop (a descendant of the scoped root) and one with no workspaceKey, dropping only the other workspace', async () => {
    const reader = { recentOutcomes: jest.fn(async () => []) };
    const agent = buildAgentNamespace(
      evidenceDeps({
        limits: [grokLimit],
        reader,
        records: [
          {
            cli: 'grok',
            status: 'failed',
            startedAt: new Date(NOW - 50 * MIN).toISOString(),
            completedAt: new Date(NOW - 45 * MIN).toISOString(),
            stopReason: 'usage-limit',
            // A worktree under the scoped root, declared with its own
            // (deeper) path — must still count as the same workspace.
            workspaceKey: 'D:/ws/.claude-worktrees/task',
          },
          {
            cli: 'grok',
            status: 'failed',
            startedAt: new Date(NOW - 40 * MIN).toISOString(),
            completedAt: new Date(NOW - 35 * MIN).toISOString(),
            stopReason: 'usage-limit',
            // Unattributable: never filtered out.
          },
          {
            cli: 'grok',
            status: 'failed',
            startedAt: new Date(NOW - 10 * MIN).toISOString(),
            completedAt: new Date(NOW - 5 * MIN).toISOString(),
            stopReason: 'usage-limit',
            workspaceKey: 'D:/other-workspace',
          },
        ],
      }),
    );

    const limits = await agent.limits?.([GROK_ROW], {
      includeLocalEvidence: true,
    });

    const evidence = present(limits?.[0].localEvidence);
    expect(evidence.usageLimitStops).toHaveLength(2);
    expect(evidence.totals?.usageLimitFailures).toBe(2);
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

  it('FA F1: a model-scoped row reads only its own pool for the verdict', async () => {
    const base = antigravity(undefined);
    const scoped: AgentLimitWithEvidence = {
      ...base,
      row: { ...ANTIGRAVITY_ROW, model: 'gemini-2.5-pro' } as CliDetectionResult,
      state: { ...base.state, poolAlternatives: undefined },
    };
    const agent = buildAgentNamespace(
      evidenceDeps({
        limits: [scoped],
        reader: {
          recentOutcomes: jest.fn(async () => [
            outcome('antigravity', { model: 'claude-sonnet-4-5' }),
          ]),
        },
      }),
    );

    const limits = await agent.limits?.([scoped.row], { includeLocalEvidence: true });

    const evidence = present(limits?.[0].localEvidence);
    expect(evidence.lane.verdict).not.toBe('at-limit');
    expect(evidence.pools?.['antigravity/gemini']).toBeDefined();
    expect(evidence.pools?.['antigravity/claude-gpt']).toBeUndefined();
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

  /** `count` newer non-usage-limit rows, all after `NOW - 2 * HOUR`. */
  function newerRows(
    laneId: string,
    count: number,
    fields: Partial<LaneOutcomeSummary>,
  ): LaneOutcomeSummary[] {
    return Array.from({ length: count }, (_, index) =>
      outcome(laneId, {
        runId: `${laneId}-newer-${index}`,
        // Inside RECENT_FAILURE_BLOCK_MS, so an older row can still block.
        endedAt: NOW - 40 * MIN + index * MIN,
        ...fields,
      }),
    );
  }

  it('code review F2: a usage-limit row older than the newest 20 still decides the verdict', async () => {
    const rows = [
      outcome('grok', { endedAt: NOW - 50 * MIN }),
      ...newerRows('grok', 20, {
        failureClass: 'timeout',
      } as Partial<LaneOutcomeSummary>),
    ];
    const agent = buildAgentNamespace(
      evidenceDeps({
        limits: [grokLimit],
        reader: { recentOutcomes: jest.fn(async () => rows) },
      }),
    );

    const limits = await agent.limits?.([GROK_ROW], {
      includeLocalEvidence: true,
    });

    const evidence = present(limits?.[0].localEvidence);
    expect(evidence.recentOutcomes).toHaveLength(20);
    expect(evidence.lane).toMatchObject({
      verdict: 'at-limit',
      basis: 'recent-failure',
      usageLimitFailures: 1,
    });
    expect(evidence.totals).toMatchObject({
      usageLimitFailures: 1,
      lastUsageLimitAt: NOW - 50 * MIN,
      outcomes: 21,
      tokens: 21 * 15,
    });
  });

  it('code review F2: a pooled lane splits every row, not only the newest 20', async () => {
    const rows = [
      outcome('antigravity', {
        model: 'gemini-2.5-pro',
        endedAt: NOW - 50 * MIN,
      }),
      ...newerRows('antigravity', 20, {
        model: 'claude-sonnet-4-5',
        verdict: 'delivered',
        failureClass: null,
      } as Partial<LaneOutcomeSummary>),
    ];
    const agent = buildAgentNamespace(
      evidenceDeps({
        limits: [antigravity(undefined)],
        reader: { recentOutcomes: jest.fn(async () => rows) },
      }),
    );

    const limits = await agent.limits?.([ANTIGRAVITY_ROW], {
      includeLocalEvidence: true,
    });

    const evidence = present(limits?.[0].localEvidence);
    expect(evidence.pools?.['antigravity/gemini']?.verdict).toBe('at-limit');
    expect(evidence.pools?.['antigravity/claude-gpt']?.verdict).toBe('unknown');
    expect(evidence.lane.verdict).toBe('at-limit');
  });

  it('code review F3: totals span every pool, not only the worst one', async () => {
    const rows = [
      outcome('antigravity', {
        runId: 'g1',
        model: 'gemini-2.5-pro',
        endedAt: NOW - 30 * MIN,
      }),
      outcome('antigravity', {
        runId: 'g2',
        model: 'gemini-2.5-pro',
        endedAt: NOW - 20 * MIN,
      }),
      outcome('antigravity', {
        runId: 'g3',
        model: 'gemini-2.5-pro',
        verdict: 'delivered',
        failureClass: null,
        endedAt: NOW - 5 * MIN,
      } as Partial<LaneOutcomeSummary>),
    ];
    const agent = buildAgentNamespace(
      evidenceDeps({
        limits: [antigravity(92)],
        reader: { recentOutcomes: jest.fn(async () => rows) },
      }),
    );

    const limits = await agent.limits?.([ANTIGRAVITY_ROW], {
      includeLocalEvidence: true,
    });

    const evidence = present(limits?.[0].localEvidence);
    // The lane verdict is the near-limit claude-gpt pool, which saw no failure.
    expect(evidence.lane).toMatchObject({
      verdict: 'near-limit',
      usageLimitFailures: 0,
    });
    expect(evidence.totals).toEqual({
      usageLimitFailures: 2,
      lastUsageLimitAt: NOW - 20 * MIN,
      lastSuccessAt: NOW - 5 * MIN,
      usageLimitModels: ['gemini-2.5-pro'],
      outcomes: 3,
      tokens: 45,
      costUsd: 0,
      sinceMs: NOW - 24 * HOUR,
    });
  });

  it('code review F4: a reader that rejects after the timeout leaves no unhandled rejection', async () => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const agent = buildAgentNamespace(
        evidenceDeps({
          limits: [grokLimit],
          reader: {
            recentOutcomes: jest.fn(
              () =>
                new Promise((_resolve, reject) => {
                  setTimeout(() => reject(new Error('late store error')), 2_500);
                }),
            ),
          },
        }),
      );

      const pending = agent.limits?.([GROK_ROW], { includeLocalEvidence: true });
      await jest.advanceTimersByTimeAsync(2_000);
      expect((await pending)?.[0].localEvidence).toEqual({ unavailable: true });
      await jest.advanceTimersByTimeAsync(1_000);
      await new Promise<void>((resolve) =>
        jest.requireActual<typeof import('timers')>('timers').setImmediate(resolve),
      );
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('code review F8: engineOf ignores attached evidence', async () => {
    const agent = buildAgentNamespace(
      evidenceDeps({
        limits: [grokLimit],
        reader: { recentOutcomes: jest.fn(async () => [outcome('grok', {})]) },
      }),
    );
    const limits = await agent.limits?.([GROK_ROW], {
      includeLocalEvidence: true,
    });
    expect(present(limits?.[0].localEvidence).lane.verdict).toBe('at-limit');
    expect(engineOf(limits![0], NOW)).toEqual(engineOf(grokLimit, NOW));
    expect(engineOf(limits![0], NOW)).toEqual({ state: 'unknown', basis: 'none' });
  });
});
