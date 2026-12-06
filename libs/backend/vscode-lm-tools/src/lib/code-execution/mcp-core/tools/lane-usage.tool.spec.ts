import {
  applicableLimits,
  classifyLaneState,
  formatToolUtc,
  FRESHNESS_MS,
  NEAR_LIMIT_PERCENT,
  type CliDetectionResult,
  type AgentProcessInfo,
  type LaneLookupFailure,
  type LaneOutcomeSummary,
  type PlanLimitOwnerSnapshot,
  type PlanLimitWindow,
} from '@ptah-extension/shared';
import { attachLaneEvidence } from '../../namespace-builders/agent-limit-evidence';
import type { AgentLimitsOptions } from '../../agent-limit-evidence.types';
import {
  blockedColumn,
  formatAlternatives,
  formatLimitStatusLines,
  laneBlock,
  targetRowKey,
  unknownCause,
  type AgentLimit,
} from '../agent-limit.formatter';
import { formatAgentList } from '../mcp-response-formatter';
import { LANE_USAGE_RESULT_BUDGET } from '../tool-result-budget';
import { runWithMcpRequestContext } from '../mcp-request-context';
import {
  handleLaneUsageToolCall,
  runLaneUsage,
  type LaneUsageAgent,
} from './lane-usage.handler';
import type { LaneUsageLane, LaneUsageReport } from './lane-usage.report';
import { buildLaneUsageTool, LANE_USAGE_TOOL_NAME } from './lane-usage.tool';

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 9, 3, 12, 0);
const clock = (): number => NOW;

function snapshot(
  overrides: Partial<PlanLimitOwnerSnapshot> = {},
): PlanLimitOwnerSnapshot {
  return {
    owner: {
      key: 'provider#account:secret-fingerprint',
      providerId: 'provider',
      identityKind: 'account',
      label: 'Account',
    },
    status: 'available',
    windowSetEstablished: true,
    windows: [],
    ownerEvidence: [],
    ...overrides,
  };
}

function window(percent: number): PlanLimitWindow {
  return {
    key: 'five_hour',
    kind: 'five_hour',
    label: '5-hour session',
    used: { kind: 'percent', percent },
    usedSource: 'provider-api',
    resetsAt: NOW + 3 * HOUR,
    resetSource: 'provider-api',
    lastResetAt: NOW - 2 * HOUR,
    observedAt: NOW - 20_000,
  };
}

function row(cli: CliDetectionResult['cli'], id?: string): CliDetectionResult {
  return id
    ? {
        cli: 'ptah-cli',
        installed: true,
        messagingMode: 'queue',
        ptahCliId: id,
        ptahCliName: `Agent ${id}`,
      }
    : { cli, installed: true, messagingMode: 'steer' };
}

function lane(
  laneRow: CliDetectionResult,
  owner: PlanLimitOwnerSnapshot | undefined,
  lookupFailure?: LaneLookupFailure,
): AgentLimit {
  const state = classifyLaneState(owner && applicableLimits(owner, null), {
    now: NOW,
    nearLimitPercent: NEAR_LIMIT_PERCENT,
    freshnessMs: FRESHNESS_MS,
    lookupFailure,
  });
  const lookup =
    lookupFailure === 'timed-out'
      ? 'timeout'
      : lookupFailure === 'failed'
        ? 'failed'
        : owner
          ? 'ok'
          : 'no-owner';
  return owner
    ? { row: laneRow, lookup, owner: owner.owner, snapshot: owner, state }
    : { row: laneRow, lookup, state };
}

function outcome(
  laneId: string,
  fields: Partial<LaneOutcomeSummary> = {},
): LaneOutcomeSummary {
  return {
    runId: `${laneId}-run`,
    laneId,
    model: 'model-a',
    verdict: 'failed',
    failureClass: 'usage-limit',
    endedAt: NOW - 10 * MIN,
    inputTokens: 100,
    outputTokens: 50,
    costUsd: 0.25,
    ...fields,
  } as LaneOutcomeSummary;
}

const grok = lane(
  row('grok'),
  snapshot({ status: 'no-usage-source', windowSetEstablished: false }),
);
const cursor = lane(row('cursor'), undefined);
const codexRoom = lane(
  row('codex'),
  snapshot({ windows: [window(20)], source: 'provider-api', readAt: NOW - 20_000 }),
);
const codexNear = lane(
  row('codex'),
  snapshot({ windows: [window(92)], source: 'provider-api', readAt: NOW - 20_000 }),
);
const kimiTimeout = lane(row('kimi'), undefined, 'timed-out');
const ptahFailed = lane(row('ptah-cli', 'glm-1'), undefined, 'failed');

/**
 * A fake `agent` whose `limits` uses the real evidence attachment with a
 * fake outcome reader.
 */
function agentFor(
  lanes: readonly AgentLimit[],
  outcomes: Record<string, readonly LaneOutcomeSummary[]> = {},
  reader: 'ok' | 'missing' = 'ok',
): LaneUsageAgent & { limits: jest.Mock } {
  const limits = jest.fn(
    async (rows: readonly CliDetectionResult[], options?: AgentLimitsOptions) => {
      const keys = new Set(rows.map(targetRowKey));
      const picked = lanes.filter((entry) => keys.has(targetRowKey(entry.row)));
      if (!options?.includeLocalEvidence) return picked;
      return attachLaneEvidence(
        picked,
        {
          getOutcomeReader: () =>
            reader === 'missing'
              ? undefined
              : { recentOutcomes: async (laneId: string) => outcomes[laneId] ?? [] },
          listAgentRecords: () => [],
          logger: {},
        },
        { now: NOW, windowMs: options.recentWindowMs },
      );
    },
  );
  return { list: async () => lanes.map((entry) => entry.row), limits };
}

function laneOf(report: LaneUsageReport, id: string): LaneUsageLane {
  const found = report.lanes.find((entry) => entry.lane === id);
  if (!found) throw new Error(`lane ${id} missing`);
  return found;
}

function hasEmptyKey(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.some(hasEmptyKey);
  if (typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some(
      (entry) => entry === undefined || (entry !== null && hasEmptyKey(entry)),
    );
  }
  return false;
}

describe('ptah_lane_usage (TASK_2026_2405)', () => {
  describe('U1 arguments', () => {
    it.each([
      [{ recentWindowHours: 0 }, 'recentWindowHours'],
      [{ extra: true }, 'extra'],
      [{ lanes: [] }, 'lanes'],
    ])('rejects %j naming the issue', async (args, field) => {
      const reply = await handleLaneUsageToolCall(args, agentFor([grok]), clock);
      expect(reply.isError).toBe(true);
      expect(reply.text).toContain(`invalid ${LANE_USAGE_TOOL_NAME} arguments`);
      expect(reply.text).toContain(field);
    });

    it('matches cli id, ptahCliId and agent name case-insensitively; lists unmatched', async () => {
      const agent = agentFor([grok, codexRoom, ptahFailed]);
      const report = await runLaneUsage(
        { lanes: ['GROK', 'agent glm-1', 'nope'] },
        agent,
        clock,
      );
      expect(report.lanes.map((entry) => entry.lane)).toEqual(['grok', 'glm-1']);
      expect(report.unmatched).toEqual(['nope']);
    });

    it('reports every lane when lanes is omitted and defaults the options', async () => {
      const agent = agentFor([grok, codexRoom]);
      const report = await runLaneUsage({}, agent, clock);
      expect(report.lanes).toHaveLength(2);
      expect(report.windowHours).toBe(24);
      expect(report.refreshed).toBe(false);
      expect(agent.limits).toHaveBeenCalledWith(expect.any(Array), {
        refresh: false,
        allowCliFallback: true,
        includeLocalEvidence: true,
        recentWindowMs: 24 * HOUR,
      });
    });

    it('is a tool error only when the agent namespace or lookup is missing', async () => {
      expect((await handleLaneUsageToolCall({}, undefined, clock)).isError).toBe(true);
      const noLookup = await handleLaneUsageToolCall(
        {},
        { list: async () => [] },
        clock,
      );
      expect(noLookup).toEqual({
        isError: true,
        text: `${LANE_USAGE_TOOL_NAME} failed: lane limit lookup unavailable on this host`,
      });
    });
  });

  describe('U5/U6 grok with a recent usage-limit failure', () => {
    const outcomes = { grok: [outcome('grok')] };

    it('is at-limit on recent-failure and uses the confirmed-room alternative', async () => {
      const report = await runLaneUsage({}, agentFor([grok, codexRoom], outcomes), clock);
      const entry = laneOf(report, 'grok');
      expect(entry.verdict).toBe('at-limit');
      expect(entry.basis).toBe('recent-failure');
      expect(entry.suggestedAction).toBe('use-alternative:codex');
      expect(entry.why).toContain('[error-derived]');
      expect(entry.local?.usageLimitFailures).toEqual({
        count: 1,
        lastAt: new Date(NOW - 10 * MIN).toISOString(),
        models: ['model-a'],
      });
      expect(entry.local?.spend).toEqual({
        tokens: 150,
        costUsd: 0.25,
        since: new Date(NOW - 24 * HOUR).toISOString(),
        source: 'lane-outcomes',
      });
    });

    it('waits for the estimated retry when no lane has room', async () => {
      const report = await runLaneUsage({}, agentFor([grok], outcomes), clock);
      const entry = laneOf(report, 'grok');
      const retry = new Date(NOW + 5 * MIN).toISOString();
      expect(entry.suggestedAction).toBe(`wait-until:${retry}`);
      expect(entry.why).toContain(`retry estimated after ${retry} (estimated)`);
    });

    it('an estimated retry with a parsed window kind (no parsed reset) still shows "reset unknown" and the kind, never the whyOf R3 alignment (Phase B review finding 3)', async () => {
      const report = await runLaneUsage(
        {},
        agentFor(
          [grok],
          { grok: [outcome('grok', { limitWindowKind: 'weekly' } as Partial<LaneOutcomeSummary>)] },
        ),
        clock,
      );
      const entry = laneOf(report, 'grok');
      expect(entry.basis).toBe('recent-failure');
      expect(entry.limitWindowKind).toBe('weekly');
      const retry = new Date(NOW + 5 * MIN).toISOString();
      expect(entry.suggestedAction).toBe(`wait-until:${retry}`);
      expect(entry.why).toContain('reset unknown');
      expect(entry.why).toContain(`retry estimated after ${retry} (estimated)`);
      expect(entry.why).toContain('(weekly window)');
    });

    it('uses the exact list wording: statusLines, blocked why, alternatives (U3, U6, U7)', async () => {
      const agent = agentFor([grok, codexRoom], outcomes);
      const report = await runLaneUsage({}, agent, clock);
      const evidenced = (await agent.limits([grok.row, codexRoom.row], {
        includeLocalEvidence: true,
      })) as AgentLimit[];
      const grokLimit = evidenced[0];
      const block = laneBlock(grokLimit, NOW);
      if (!block) throw new Error('grok should be blocked');
      expect(block.kind).toBe('recent-failure');
      const entry = laneOf(report, 'grok');
      expect(entry.statusLines).toEqual(formatLimitStatusLines(grokLimit, NOW));
      expect(entry.why.startsWith(blockedColumn(block))).toBe(true);
      // The list cell carries the same blocked text. `formatAgentList` has no
      // `now` parameter of its own (it defaults to real `Date.now()`), and
      // TASK_2026_2408's D5 re-read (`currentLaneLimitVerdict`) now expires an
      // estimated-reset recent-failure verdict once `RECENT_FAILURE_BLOCK_MS`
      // has elapsed since `lastUsageLimitAt` — real time, not this file's
      // fixed `NOW` — so the real clock must be pinned for this one call.
      const dateNowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
      try {
        expect(formatAgentList([grok.row], undefined, [grokLimit])).toContain(
          'AT LIMIT (recent usage-limit failure, reset unknown) [error-derived] · no usage source',
        );
      } finally {
        dateNowSpy.mockRestore();
      }
      expect(report.alternatives).toEqual({
        confirmedRoom: ['codex'],
        nearLimit: [],
        unknown: [],
        atLimit: ['grok'],
      });
      const text = formatAlternatives(evidenced, { now: NOW });
      expect(text).toContain('**Confirmed room:**\n- codex');
      expect(text).toContain('**At limit:**\n- grok');
    });

    it('a success since clears it: unknown, why says so', async () => {
      const report = await runLaneUsage(
        {},
        agentFor([grok], {
          grok: [outcome('grok'), outcome('grok', { verdict: 'delivered', failureClass: null, endedAt: NOW - 2 * MIN } as Partial<LaneOutcomeSummary>)],
        }),
        clock,
      );
      const entry = laneOf(report, 'grok');
      expect(entry.verdict).toBe('unknown');
      expect(entry.why).toBe(`${unknownCause(grok)}; usage-limit failure cleared by a success since`);
      expect(entry.suggestedAction).toBe('treat-as-risky');
    });
  });

  describe('TASK_2026_2408: parsed limit window kind and reset', () => {
    it('an estimated retry from a 40-minute-old failure never reports a time before now (Requirement 4 AC2)', async () => {
      const report = await runLaneUsage(
        {},
        agentFor([grok], { grok: [outcome('grok', { endedAt: NOW - 40 * MIN })] }),
        clock,
      );
      const entry = laneOf(report, 'grok');
      expect(entry.suggestedAction.startsWith('wait-until:')).toBe(true);
      const waitUntil = Date.parse(entry.suggestedAction.slice('wait-until:'.length));
      expect(waitUntil).toBeGreaterThanOrEqual(NOW);
    });

    it('a confirmed-room lane with a fresh parsed weekly reset is at-limit until that reset, naming the window kind (finding 7)', async () => {
      const report = await runLaneUsage(
        {},
        agentFor([codexRoom], {
          codex: [
            outcome('codex', {
              limitWindowKind: 'weekly',
              limitResetAt: NOW + 90 * MIN,
            } as Partial<LaneOutcomeSummary>),
          ],
        }),
        clock,
      );
      const entry = laneOf(report, 'codex');
      expect(entry.verdict).toBe('at-limit');
      expect(entry.basis).toBe('recent-failure');
      expect(entry.limitWindowKind).toBe('weekly');
      expect(entry.suggestedAction).toBe(
        `wait-until:${new Date(NOW + 90 * MIN).toISOString()}`,
      );
      expect(entry.why).toContain('(weekly window)');
    });

    it('a parsed pool reset carries its own window kind to the lane row, not the other pool\'s (Phase B review finding 1)', async () => {
      const limit = lane(
        row('antigravity'),
        snapshot({
          owner: { key: 'antigravity#account:ab12', providerId: 'antigravity', identityKind: 'account', label: 'Account' },
          windows: [
            { key: 'five_hour', kind: 'five_hour', label: '5-hour session', group: 'Claude and GPT models', observedAt: NOW - MIN } as PlanLimitWindow,
            { key: 'five_hour', kind: 'five_hour', label: '5-hour session', group: 'Gemini Models', observedAt: NOW - MIN } as PlanLimitWindow,
          ],
        }),
      );
      // Both pools are at-limit with different resets and window kinds, so a
      // fallthrough to the wrong pool's kind (or to the worst pool via
      // `evidence.lane`) would be caught: the Claude/GPT pool resets later
      // with `five_hour`, the Gemini pool (the one that actually supplies
      // `suggestedAction`'s earlier reset) resets sooner with `weekly`.
      const report = await runLaneUsage(
        {},
        agentFor([limit], {
          antigravity: [
            outcome('antigravity', {
              model: 'claude-3-5-sonnet',
              limitWindowKind: 'five_hour',
              limitResetAt: NOW + 3 * HOUR,
            } as Partial<LaneOutcomeSummary>),
            outcome('antigravity', {
              model: 'gemini-2.5-pro',
              limitWindowKind: 'weekly',
              limitResetAt: NOW + HOUR,
            } as Partial<LaneOutcomeSummary>),
          ],
        }),
        clock,
      );
      const entry = laneOf(report, 'antigravity');
      expect(entry.verdict).toBe('at-limit');
      expect(entry.suggestedAction).toBe(`wait-until:${new Date(NOW + HOUR).toISOString()}`);
      expect(entry.limitWindowKind).toBe('weekly');
    });

    it('a parsed pool reset with no window kind of its own stays undefined, never leaking another pool\'s kind (Phase B review finding 1)', async () => {
      const limit = lane(
        row('antigravity'),
        snapshot({
          owner: { key: 'antigravity#account:ab12', providerId: 'antigravity', identityKind: 'account', label: 'Account' },
          windows: [
            { key: 'five_hour', kind: 'five_hour', label: '5-hour session', group: 'Claude and GPT models', observedAt: NOW - MIN } as PlanLimitWindow,
            // Pool 1 (Gemini) is at-limit purely from the engine's own
            // reading (no outcome, so no evidence-derived windowKind), and
            // resets earlier than Pool 0's evidence-derived reset.
            {
              key: 'five_hour',
              kind: 'five_hour',
              label: '5-hour session',
              group: 'Gemini Models',
              used: { kind: 'percent', percent: 100 },
              usedSource: 'provider-api',
              resetsAt: NOW + HOUR,
              resetSource: 'provider-api',
              lastResetAt: NOW - 2 * HOUR,
              observedAt: NOW - 20_000,
            } as PlanLimitWindow,
          ],
        }),
      );
      const report = await runLaneUsage(
        {},
        agentFor([limit], {
          antigravity: [
            outcome('antigravity', {
              model: 'claude-3-5-sonnet',
              limitWindowKind: 'weekly',
              limitResetAt: NOW + 3 * HOUR,
            } as Partial<LaneOutcomeSummary>),
          ],
        }),
        clock,
      );
      const entry = laneOf(report, 'antigravity');
      expect(entry.verdict).toBe('at-limit');
      expect(entry.suggestedAction).toBe(`wait-until:${new Date(NOW + HOUR).toISOString()}`);
      expect(entry.limitWindowKind).toBeUndefined();
    });

    it('R3: an engine at-limit lowered to an earlier parsed local reset keeps basis, why and suggestedAction cite the same lowered time (review round 2, finding 3)', async () => {
      const limit = lane(
        row('codex'),
        snapshot({ windows: [window(100)], source: 'provider-api', readAt: NOW - 20_000 }),
      );
      expect(limit.state.state).toBe('at-limit');
      const report = await runLaneUsage(
        {},
        agentFor([limit], {
          codex: [
            outcome('codex', {
              limitWindowKind: 'weekly',
              limitResetAt: NOW + HOUR,
            } as Partial<LaneOutcomeSummary>),
          ],
        }),
        clock,
      );
      const entry = laneOf(report, 'codex');
      expect(entry.verdict).toBe('at-limit');
      expect(entry.basis).toBe('windows');
      expect(entry.limitWindowKind).toBe('weekly');
      const lowered = NOW + HOUR;
      expect(entry.suggestedAction).toBe(`wait-until:${new Date(lowered).toISOString()}`);
      expect(entry.why).toContain(formatToolUtc(lowered));
      expect(entry.why).not.toContain(formatToolUtc(NOW + 3 * HOUR));
      expect(entry.why).toContain('(weekly window)');
    });

    it('R3: an engine at-limit with an elapsed own reset (active exhaustion) is also lowered to the parsed local reset (Phase B review finding 2)', async () => {
      // The window's own `resetsAt` has already passed, but its `exhaustion`
      // keeps it active until later: `atLimitBlock()` still reports the
      // elapsed `window.resetsAt`, not the active exhaustion's. Before the
      // fix, `whyOf()`'s alignment only replaced a still-future `resetsAt`
      // that was *later* than the parsed reset, so an elapsed one slipped
      // through untouched.
      const limit = lane(
        row('codex'),
        snapshot({
          windows: [
            {
              ...window(100),
              resetsAt: NOW - HOUR,
              exhaustion: {
                observedAt: NOW - 20_000,
                source: 'provider-api',
                resetsAt: NOW + 3 * HOUR,
              },
            },
          ],
          source: 'provider-api',
          readAt: NOW - 20_000,
        }),
      );
      expect(limit.state.state).toBe('at-limit');
      const report = await runLaneUsage(
        {},
        agentFor([limit], {
          codex: [
            outcome('codex', {
              limitWindowKind: 'weekly',
              limitResetAt: NOW + HOUR,
            } as Partial<LaneOutcomeSummary>),
          ],
        }),
        clock,
      );
      const entry = laneOf(report, 'codex');
      expect(entry.verdict).toBe('at-limit');
      expect(entry.basis).toBe('windows');
      expect(entry.limitWindowKind).toBe('weekly');
      const lowered = NOW + HOUR;
      expect(entry.suggestedAction).toBe(`wait-until:${new Date(lowered).toISOString()}`);
      expect(entry.why).toContain(formatToolUtc(lowered));
      expect(entry.why).not.toContain(formatToolUtc(NOW - HOUR));
      expect(entry.why).not.toContain(formatToolUtc(NOW + 3 * HOUR));
      expect(entry.why).toContain('(weekly window)');
    });
  });

  describe('other lanes', () => {
    it('cursor with no owner but a usage-limit outcome is at-limit', async () => {
      const report = await runLaneUsage({}, agentFor([cursor], { cursor: [outcome('cursor')] }), clock);
      expect(laneOf(report, 'cursor').verdict).toBe('at-limit');
    });

    it('cursor with no owner and no evidence is unknown and risky', async () => {
      const report = await runLaneUsage({}, agentFor([cursor]), clock);
      const entry = laneOf(report, 'cursor');
      expect(entry.verdict).toBe('unknown');
      expect(entry.why).toBe('limits not tracked');
      expect(entry.suggestedAction).toBe('treat-as-risky');
      expect(entry.read).toEqual({ lookup: 'no-owner', cache: 'none' });
    });

    it('codex near limit: spawn-with-care, source age and cached read (U8)', async () => {
      const report = await runLaneUsage({}, agentFor([codexNear]), clock);
      const entry = laneOf(report, 'codex');
      expect(entry.verdict).toBe('near-limit');
      expect(entry.suggestedAction).toBe('spawn-with-care');
      expect(entry.source).toEqual({
        label: 'provider-api',
        readAt: new Date(NOW - 20_000).toISOString(),
        ageSec: 20,
        stale: false,
      });
      expect(entry.read.cache).toBe('cached');
      expect(entry.windows).toEqual([
        {
          label: '5-hour session',
          used: 92,
          resetsAt: new Date(NOW + 3 * HOUR).toISOString(),
          state: 'near-limit',
          provenance: 'provider-api',
          ageSec: 20,
        },
      ]);
      expect(JSON.stringify(report)).not.toContain('secret-fingerprint');
    });

    it('refresh: a reading at or after the request start is refreshed (U8)', async () => {
      const fresh = lane(
        row('codex'),
        snapshot({ windows: [window(20)], source: 'provider-api', readAt: NOW }),
      );
      const agent = agentFor([fresh]);
      const report = await runLaneUsage({ refresh: true }, agent, clock);
      expect(report.refreshed).toBe(true);
      expect(laneOf(report, 'codex').read.cache).toBe('refreshed');
      expect(agent.limits).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ refresh: true, allowCliFallback: true }),
      );
    });

    it('lookup timeout and failure: unknown, retry-lookup, read.lookup set (U11)', async () => {
      const report = await runLaneUsage({}, agentFor([kimiTimeout, ptahFailed]), clock);
      expect(laneOf(report, 'kimi')).toMatchObject({
        verdict: 'unknown',
        suggestedAction: 'retry-lookup',
        read: { lookup: 'timeout' },
      });
      expect(laneOf(report, 'glm-1')).toMatchObject({
        verdict: 'unknown',
        suggestedAction: 'retry-lookup',
        read: { lookup: 'failed' },
      });
    });

    it('a missing outcome reader marks evidence unavailable and keeps the engine verdict (U11)', async () => {
      const report = await runLaneUsage({}, agentFor([grok], {}, 'missing'), clock);
      const entry = laneOf(report, 'grok');
      expect(entry.localEvidence).toBe('unavailable');
      expect(entry.verdict).toBe('unknown');
      expect(entry.local).toBeUndefined();
    });
  });

  it('U2: emits no undefined or null keys outside window fields', async () => {
    const report = await runLaneUsage(
      {},
      agentFor([grok, cursor, codexNear, kimiTimeout], { grok: [outcome('grok')] }),
      clock,
    );
    for (const entry of report.lanes) {
      const { windows: _windows, pools: _pools, ...rest } = entry;
      expect(hasEmptyKey(rest)).toBe(false);
      expect(Object.keys(entry)).toEqual(
        expect.arrayContaining(['lane', 'name', 'verdict', 'basis', 'why', 'statusLines', 'read', 'suggestedAction']),
      );
    }
  });

  it('U10: 60 lanes stay under the budget with truncated:true', async () => {
    const lanes = Array.from({ length: 60 }, (_, index) =>
      lane(
        row('ptah-cli', `agent-${index}`),
        snapshot({
          windows: [window(20), { ...window(30), key: 'weekly', kind: 'weekly', label: 'Weekly' }],
          source: 'provider-api',
          readAt: NOW - 20_000,
          ownerEvidence: [
            { observedAt: NOW - HOUR, source: 'error-derived', resetsAt: NOW - 30 * MIN },
          ],
        }),
      ),
    );
    const outcomes = Object.fromEntries(
      lanes.map((entry) => [entry.row.ptahCliId as string, [outcome(entry.row.ptahCliId as string, { verdict: 'delivered', failureClass: null } as Partial<LaneOutcomeSummary>)]]),
    );
    const reply = await handleLaneUsageToolCall({}, agentFor(lanes, outcomes), clock);
    expect(reply.isError).toBe(false);
    expect(reply.text.length).toBeLessThanOrEqual(LANE_USAGE_RESULT_BUDGET.chars);
    const report = JSON.parse(reply.text) as LaneUsageReport;
    expect(report.truncated).toBe(true);
    expect(report.lanes).toHaveLength(60);
  });

  it('code review F5: an all-pressed roster stays under the budget; leftover lanes are counted', async () => {
    const pressed = (count: number): AgentLimit[] =>
      Array.from({ length: count }, (_, index) =>
        lane(
          row('ptah-cli', `pressed-agent-with-a-long-id-${index}`),
          snapshot({
            windows: [
              window(100),
              { ...window(95), key: 'weekly', kind: 'weekly', label: 'Weekly' },
            ],
            source: 'provider-api',
            readAt: NOW - 20_000,
            ownerEvidence: [
              { observedAt: NOW - HOUR, source: 'error-derived', resetsAt: NOW + 30 * MIN },
            ],
          }),
        ),
      );

    const sixty = pressed(60);
    expect(sixty.every((entry) => entry.state.state !== 'confirmed-room')).toBe(true);
    const reply = await handleLaneUsageToolCall({}, agentFor(sixty), clock);
    expect(reply.isError).toBe(false);
    expect(reply.text.length).toBeLessThanOrEqual(LANE_USAGE_RESULT_BUDGET.chars);
    const report = JSON.parse(reply.text) as LaneUsageReport;
    expect(report.truncated).toBe(true);
    expect(report.lanes.length + (report.omittedLanes ?? 0)).toBe(60);
    expect(report.lanes.every((entry) => entry.verdict === 'at-limit')).toBe(true);

    const huge = pressed(400);
    const hugeReply = await handleLaneUsageToolCall({}, agentFor(huge), clock);
    expect(hugeReply.text.length).toBeLessThanOrEqual(LANE_USAGE_RESULT_BUDGET.chars);
    const hugeReport = JSON.parse(hugeReply.text) as LaneUsageReport;
    expect(hugeReport.omittedLanes).toBeGreaterThan(0);
    expect(hugeReport.lanes.length + (hugeReport.omittedLanes ?? 0)).toBe(400);
    // The kept lanes are the leading ones, in roster order.
    expect(hugeReport.lanes[0].lane).toBe('pressed-agent-with-a-long-id-0');
  });

  describe('pooled lane (antigravity) at tool level (code review F3, F6, F9)', () => {
    function poolWindow(group: string, percent: number | undefined): PlanLimitWindow {
      if (percent !== undefined) {
        return {
          ...window(percent),
          group,
          // A full reading with no exhaustion evidence: the engine files it as near limit.
          ...(percent >= 100 && {
            usedSource: 'stream-event' as const,
            resetsAt: undefined,
            resetSource: undefined,
          }),
          observedAt: NOW - MIN,
        };
      }
      return {
        key: 'five_hour',
        kind: 'five_hour',
        label: '5-hour session',
        group,
        observedAt: NOW - MIN,
      } as PlanLimitWindow;
    }
    function antigravity(claude: number | undefined, gemini: number | undefined): AgentLimit {
      const base = snapshot();
      return lane(
        row('antigravity'),
        snapshot({
          owner: { ...base.owner, key: 'antigravity#account:ab12', providerId: 'antigravity' },
          windows: [
            poolWindow('Claude and GPT models', claude),
            poolWindow('Gemini Models', gemini),
          ],
        }),
      );
    }

    it('F3: local counts are lane-wide, agreeing with the failure models', async () => {
      const limit = antigravity(92, undefined);
      expect(limit.state.poolAlternatives?.map((pool) => pool.state)).toEqual([
        'near-limit',
        'unknown',
      ]);
      const report = await runLaneUsage(
        {},
        agentFor([limit], {
          antigravity: [
            outcome('antigravity', { runId: 'g1', model: 'gemini-2.5-pro', endedAt: NOW - 30 * MIN }),
            outcome('antigravity', { runId: 'g2', model: 'gemini-2.5-pro', endedAt: NOW - 20 * MIN }),
            outcome('antigravity', {
              runId: 'g3',
              model: 'gemini-2.5-pro',
              verdict: 'delivered',
              failureClass: null,
              endedAt: NOW - 5 * MIN,
            } as Partial<LaneOutcomeSummary>),
          ],
        }),
        clock,
      );
      const entry = laneOf(report, 'antigravity');
      expect(entry.verdict).toBe('near-limit');
      expect(entry.pools?.map((pool) => pool.verdict)).toEqual(['near-limit', 'unknown']);
      expect(entry.local?.usageLimitFailures).toEqual({
        count: 2,
        lastAt: new Date(NOW - 20 * MIN).toISOString(),
        models: ['gemini-2.5-pro'],
      });
      expect(entry.local?.lastSuccessAt).toBe(new Date(NOW - 5 * MIN).toISOString());
      expect(entry.local?.spend).toMatchObject({ tokens: 450, costUsd: 0.75 });
    });

    it('F3: a recent-failure pool outranks a near-limit pool', async () => {
      const limit = antigravity(92, undefined);
      const report = await runLaneUsage(
        {},
        agentFor([limit], {
          antigravity: [outcome('antigravity', { model: 'gemini-2.5-pro' })],
        }),
        clock,
      );
      const entry = laneOf(report, 'antigravity');
      expect(entry.verdict).toBe('at-limit');
      expect(entry.basis).toBe('recent-failure');
      expect(entry.pools?.map((pool) => pool.verdict)).toEqual(['near-limit', 'at-limit']);
      expect(entry.local?.usageLimitFailures?.count).toBe(1);
    });

    it('PR review: a CLI-default run is filed under its resolved model pool only', async () => {
      const limit = antigravity(undefined, undefined);
      expect(limit.state.poolAlternatives?.map((pool) => pool.state)).toEqual([
        'unknown',
        'unknown',
      ]);
      const report = await runLaneUsage(
        {},
        agentFor([limit], {
          antigravity: [
            outcome('antigravity', {
              model: 'lane-default',
              resolvedModel: 'gemini-2.5-pro',
            } as Partial<LaneOutcomeSummary>),
          ],
        }),
        clock,
      );
      expect(laneOf(report, 'antigravity').pools?.map((pool) => pool.verdict)).toEqual([
        'unknown',
        'at-limit',
      ]);
      // The failure model list names the resolved model, not the placeholder.
      expect(laneOf(report, 'antigravity').local?.usageLimitFailures?.models).toEqual([
        'gemini-2.5-pro',
      ]);
    });

    it('PR review: a fully blocked pooled lane waits for the earliest pool reset', async () => {
      const limit = antigravity(undefined, undefined);
      const report = await runLaneUsage(
        {},
        agentFor([limit], {
          antigravity: [
            // Claude pool: estimated reset NOW + 10 min; Gemini: NOW + 5 min.
            outcome('antigravity', { runId: 'c1', model: 'claude-sonnet-4-5', endedAt: NOW - 5 * MIN }),
            outcome('antigravity', { runId: 'g1', model: 'gemini-2.5-pro', endedAt: NOW - 10 * MIN }),
          ],
        }),
        clock,
      );
      const entry = laneOf(report, 'antigravity');
      expect(entry.pools?.map((pool) => pool.verdict)).toEqual(['at-limit', 'at-limit']);
      expect(entry.suggestedAction).toBe(`wait-until:${new Date(NOW + 5 * MIN).toISOString()}`);
    });

    it('PR review: an at-limit pooled lane falls back to its own pool with room', async () => {
      const limit = antigravity(20, undefined);
      expect(limit.state.poolAlternatives?.map((pool) => pool.state)).toEqual([
        'confirmed-room',
        'unknown',
      ]);
      const report = await runLaneUsage(
        {},
        agentFor([limit], {
          antigravity: [outcome('antigravity', { model: 'gemini-2.5-pro' })],
        }),
        clock,
      );
      const entry = laneOf(report, 'antigravity');
      expect(entry.verdict).toBe('at-limit');
      expect(report.alternatives.confirmedRoom).toEqual([
        expect.stringMatching(/^antigravity · Claude/),
      ]);
      expect(entry.suggestedAction).toBe(
        `use-alternative:${report.alternatives.confirmedRoom[0]}`,
      );
    });

    it('F6: without evidence the lane verdict is the worst pool verdict', async () => {
      const limit = antigravity(92, 100);
      // Both pools tie at near-limit, so the engine's lane windows are the
      // first pool's; only Gemini's full window blocks a spawn.
      expect(limit.state.poolAlternatives?.map((pool) => pool.state)).toEqual([
        'near-limit',
        'near-limit',
      ]);
      expect(limit.state.windows.map((entry) => entry.window.group)).toEqual([
        'Claude and GPT models',
      ]);
      const report = await runLaneUsage({ includeLocalEvidence: false }, agentFor([limit]), clock);
      const entry = laneOf(report, 'antigravity');
      expect(entry.pools?.map((pool) => pool.verdict)).toEqual(['near-limit', 'at-limit']);
      expect(entry.verdict).toBe('at-limit');
      expect(entry.basis).toBe('windows');
      // The full Gemini window carries no reset.
      expect(entry.suggestedAction).toBe('wait-until:unknown');
      expect(report.alternatives.atLimit).toContain('antigravity · Gemini');
    });
  });

  it('code review F7: a source usage figure keeps its own range, never the evidence window', async () => {
    const withUsage = (localUsage: PlanLimitOwnerSnapshot['localUsage']): AgentLimit =>
      lane(row('codex'), snapshot({ windows: [window(20)], localUsage }));
    const report = await runLaneUsage(
      { recentWindowHours: 1 },
      agentFor([
        withUsage({
          kind: 'local-usage',
          label: 'Local usage',
          tokens: 5_000_000,
          estimatedCostUsd: 42,
          observedAt: NOW - 2 * MIN,
          source: 'local-cli',
          range: '30d',
        }),
      ]),
      clock,
    );
    expect(laneOf(report, 'codex').local?.spend).toEqual({
      tokens: 5_000_000,
      costUsd: 42,
      range: '30d',
      observedAt: new Date(NOW - 2 * MIN).toISOString(),
      source: 'local-cli',
    });

    const metered = await runLaneUsage(
      {},
      agentFor([
        withUsage({
          kind: 'local-usage',
          label: 'Cloud usage',
          tokens: 0,
          estimatedCostUsd: 0,
          observedAt: NOW - MIN,
          source: 'provider-api',
          requests: 321,
        }),
      ]),
      clock,
    );
    expect(laneOf(metered, 'codex').local?.spend).toMatchObject({
      requests: 321,
      source: 'provider-api',
    });
    expect(laneOf(metered, 'codex').local?.spend).not.toHaveProperty('since');
  });

  it('code review F10: a padded lane name over 128 characters is rejected', async () => {
    const reply = await handleLaneUsageToolCall(
      { lanes: [' '.repeat(10_000) + 'codex'] },
      agentFor([codexRoom]),
      clock,
    );
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('lanes');
  });

  it('U12: tool definition is read-only, open-world and strict', () => {
    const tool = buildLaneUsageTool();
    expect(tool.name).toBe('ptah_lane_usage');
    expect(tool.annotations).toEqual({ readOnlyHint: true, openWorldHint: true });
    expect(tool.description.length).toBeLessThan(400);
    expect(tool.inputSchema.additionalProperties).toBe(false);
    expect(Object.keys(tool.inputSchema.properties).sort()).toEqual(
      ['includeLocalEvidence', 'lanes', 'recentWindowHours', 'refresh'],
    );
  });

  describe('PR #1680 bot review', () => {
    /** A fake agent whose evidence is derived at `evidenceNow` with the given stop records. */
    function agentWithRecords(
      lanes: readonly AgentLimit[],
      records: readonly Partial<AgentProcessInfo>[],
      evidenceNow: number,
    ): LaneUsageAgent {
      return {
        list: async () => lanes.map((entry) => entry.row),
        limits: async (_rows, options) =>
          attachLaneEvidence(
            lanes,
            {
              getOutcomeReader: () => ({ recentOutcomes: async () => [] }),
              listAgentRecords: () => records as readonly AgentProcessInfo[],
              logger: {},
            },
            { now: evidenceNow, windowMs: options?.recentWindowMs },
          ),
      };
    }

    it('an unexpected failure is rethrown for the dispatcher boundary, not a reply', async () => {
      const agent: LaneUsageAgent = {
        list: async () => {
          throw new Error('roster read failed');
        },
        limits: jest.fn(),
      };
      await expect(handleLaneUsageToolCall({}, agent, clock)).rejects.toThrow(
        'roster read failed',
      );
    });

    it('a known reset that passes during the lookup no longer blocks the report', async () => {
      const stop: Partial<AgentProcessInfo> = {
        cli: 'grok',
        status: 'failed',
        startedAt: new Date(NOW - 5 * MIN).toISOString(),
        completedAt: new Date(NOW - MIN).toISOString(),
        stopReason: 'usage-limit',
        stopResetAt: NOW + 1_000,
      };
      const atLookup = await runLaneUsage({}, agentWithRecords([grok], [stop], NOW), clock);
      expect(laneOf(atLookup, 'grok').verdict).toBe('at-limit');
      const later = await runLaneUsage(
        {},
        agentWithRecords([grok], [stop], NOW),
        () => NOW + 1_500,
      );
      const entry = laneOf(later, 'grok');
      expect(entry.verdict).toBe('unknown');
      expect(entry.why).toContain('its reset passed');
      expect(entry.suggestedAction).toBe('treat-as-risky');
    });

    it('spend.since is the cutoff the totals used, not one sampled after the reads', async () => {
      const evidenceNow = NOW - 1_000;
      const agent: LaneUsageAgent = {
        list: async () => [grok.row],
        limits: async (_rows, options) =>
          attachLaneEvidence(
            [grok],
            {
              getOutcomeReader: () => ({
                recentOutcomes: async () => [outcome('grok')],
              }),
              listAgentRecords: () => [],
              logger: {},
            },
            { now: evidenceNow, windowMs: options?.recentWindowMs },
          ),
      };
      const report = await runLaneUsage({}, agent, clock);
      expect(laneOf(report, 'grok').local?.spend?.since).toBe(
        new Date(evidenceNow - 24 * HOUR).toISOString(),
      );
    });

    it('unavailable outcome evidence keeps the source spend', async () => {
      const limit = lane(
        row('codex'),
        snapshot({
          windows: [window(20)],
          localUsage: {
            kind: 'local-usage',
            label: 'Local usage',
            tokens: 900,
            estimatedCostUsd: 3,
            observedAt: NOW - MIN,
            source: 'local-cli',
            range: '30d',
          },
        }),
      );
      const report = await runLaneUsage({}, agentFor([limit], {}, 'missing'), clock);
      const entry = laneOf(report, 'codex');
      expect(entry.localEvidence).toBe('unavailable');
      expect(entry.local).toEqual({
        spend: {
          tokens: 900,
          costUsd: 3,
          range: '30d',
          observedAt: new Date(NOW - MIN).toISOString(),
          source: 'local-cli',
        },
      });
    });

    it('never suggests a disabled lane as the alternative, and marks it', async () => {
      const disabledRoom: AgentLimit = {
        ...codexRoom,
        row: { ...codexRoom.row, disabled: true },
      };
      const report = await runLaneUsage(
        {},
        agentFor([grok, disabledRoom], { grok: [outcome('grok')] }),
        clock,
      );
      expect(laneOf(report, 'grok').suggestedAction).toBe(
        `wait-until:${new Date(NOW + 5 * MIN).toISOString()}`,
      );
      expect(laneOf(report, 'codex').disabled).toBe(true);
      expect(report.alternatives.confirmedRoom).toContain('codex');
    });

    it('a disabled or missing lane is never told to spawn', async () => {
      const disabledRoom: AgentLimit = {
        ...codexRoom,
        row: { ...codexRoom.row, disabled: true },
      };
      const missingNear: AgentLimit = {
        ...codexNear,
        row: { cli: 'copilot', installed: false, messagingMode: 'steer' },
      };
      const report = await runLaneUsage(
        { includeLocalEvidence: false },
        agentFor([disabledRoom, missingNear]),
        clock,
      );
      expect(laneOf(report, 'codex').suggestedAction).toBe('lane-disabled');
      expect(laneOf(report, 'copilot')).toMatchObject({
        installed: false,
        suggestedAction: 'lane-not-installed',
      });
    });

    it('a lanes filter says alternatives were not evaluated instead of wait', async () => {
      const report = await runLaneUsage(
        { lanes: ['grok'] },
        agentFor([grok, codexRoom], { grok: [outcome('grok')] }),
        clock,
      );
      expect(laneOf(report, 'grok').suggestedAction).toBe('check-alternatives');
      expect(report.alternativesScope).toBe('requested-lanes');
      const whole = await runLaneUsage(
        {},
        agentFor([grok, codexRoom], { grok: [outcome('grok')] }),
        clock,
      );
      expect(whole).not.toHaveProperty('alternativesScope');
    });

    it('passes the MCP request abort signal to the limit lookup', async () => {
      const controller = new AbortController();
      const agent = agentFor([grok]);
      await runWithMcpRequestContext({ signal: controller.signal }, () =>
        runLaneUsage({}, agent, clock),
      );
      expect(agent.limits).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ signal: controller.signal }),
      );
    });

    it('the last-resort fit bounds alternatives too, and counts what it cut', async () => {
      const lanes = Array.from({ length: 400 }, (_, index) =>
        lane(row('ptah-cli', `${'x'.repeat(120)}-${index}`), undefined),
      );
      const report = await runLaneUsage({ includeLocalEvidence: false }, agentFor(lanes), clock);
      const text = JSON.stringify(report);
      expect(text.length).toBeLessThanOrEqual(LANE_USAGE_RESULT_BUDGET.chars);
      expect(report.lanes).toEqual([]);
      expect(report.omittedLanes).toBe(400);
      const kept = Object.values(report.alternatives).flat().length;
      expect(kept).toBeGreaterThan(0);
      expect(kept + (report.omittedAlternatives ?? 0)).toBe(400);
    });

    it('the last-resort fit bounds escaped unmatched names', async () => {
      const lanesArg = Array.from({ length: 32 }, (_, index) =>
        `\u0001`.repeat(120) + String(index).padStart(2, '0'),
      );
      const report = await runLaneUsage({ lanes: lanesArg }, agentFor([grok]), clock);
      expect(JSON.stringify(report).length).toBeLessThanOrEqual(
        LANE_USAGE_RESULT_BUDGET.chars,
      );
      expect((report.unmatched?.length ?? 0) + (report.omittedUnmatched ?? 0)).toBe(32);
      expect(report.omittedUnmatched).toBeGreaterThan(0);
    });
  });
});
