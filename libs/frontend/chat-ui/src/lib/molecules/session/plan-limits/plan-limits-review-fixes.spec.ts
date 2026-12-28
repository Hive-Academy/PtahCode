/**
 * Regression tests for the plan-limits review findings (TASK_2026_2402):
 * per-pool display for an unresolved model, the applicable-window dense
 * card, owner-level evidence on the card, scoped tile ids and lower-bound
 * cost labels.
 */
import type {
  PlanLimitOwnerSnapshot,
  PlanLimitWindow,
  QuotaOwnerRef,
} from '@ptah-extension/shared';
import { planWindowId } from './plan-limit-tiles';
import { buildStatsLimitViewModel } from './stats-limit-view-model';
import type {
  StatsLimitLaneRun,
  StatsLimitViewModelInput,
} from './stats-limit-view-model.types';

const NOW = Date.UTC(2026, 9, 5, 12, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const UTC = { timeZone: 'UTC', zoneNameLocale: 'en-GB' } as const;

const CLAUDE: QuotaOwnerRef = {
  key: 'claude-cli#account:aaaaaaaaaaaaaaaa',
  providerId: 'claude-cli',
  identityKind: 'account',
  label: 'Claude account',
};
const AGY: QuotaOwnerRef = {
  key: 'antigravity#cli-store:dddddddddddddddd',
  providerId: 'antigravity',
  identityKind: 'cli-store',
  label: 'Antigravity account',
};

function window(overrides: Partial<PlanLimitWindow> = {}): PlanLimitWindow {
  return {
    key: 'weekly',
    kind: 'weekly',
    label: 'Weekly',
    used: { kind: 'percent', percent: 20 },
    usedSource: 'provider-api',
    resetSource: 'provider-api',
    resetsAt: NOW + 3 * DAY,
    lastResetAt: NOW - 4 * DAY,
    observedAt: NOW - MIN,
    ...overrides,
  };
}

const agy = (group: string, percent: number): PlanLimitWindow =>
  window({
    group,
    used: { kind: 'percent', percent },
    usedSource: 'provider-unofficial',
    resetSource: 'provider-unofficial',
  });

function snapshot(
  owner: QuotaOwnerRef,
  overrides: Partial<PlanLimitOwnerSnapshot> = {},
): PlanLimitOwnerSnapshot {
  return {
    owner,
    status: 'available',
    windowSetEstablished: true,
    windows: [window()],
    ownerEvidence: [],
    ...overrides,
  };
}

let seq = 0;
function run(overrides: Partial<StatsLimitLaneRun> = {}): StatsLimitLaneRun {
  seq += 1;
  return {
    runId: `run-${seq}`,
    cli: 'ptah-cli',
    cliLabel: 'Antigravity',
    role: 'docs',
    model: 'mystery-model',
    modelScope: null,
    status: 'completed',
    restored: false,
    startedAt: NOW - HOUR,
    quotaOwner: AGY,
    usageTotals: { inputTokens: 1000, outputTokens: 500, costUsd: 0.1 },
    ...overrides,
  } as StatsLimitLaneRun;
}

function input(overrides: Partial<StatsLimitViewModelInput> = {}): StatsLimitViewModelInput {
  return {
    sessionId: 'session-1',
    sessionOwnerKey: CLAUDE.key,
    sessionModelScope: 'sonnet',
    owners: [snapshot(CLAUDE)],
    laneRuns: [],
    now: NOW,
    time: UTC,
    ...overrides,
  };
}

const AGY_SPLIT = snapshot(AGY, {
  windows: [agy('Claude and GPT models', 100), agy('Gemini Models', 10)],
});

describe('plan-limits review fixes', () => {
  it('an unknown model on a split Antigravity owner keeps every pool and is not at limit', () => {
    const vm = buildStatsLimitViewModel(input({
      owners: [snapshot(CLAUDE), AGY_SPLIT],
      laneRuns: [run()],
    }));
    const subgroup = vm.laneTiles[0].subgroups[0];
    expect(subgroup.state).toBe('unknown');
    expect(subgroup.windows).toHaveLength(2);
  });

  it('the session summary scopes a partial pool limit instead of blocking', () => {
    const vm = buildStatsLimitViewModel(input({
      sessionOwnerKey: AGY.key,
      sessionModelScope: null,
      owners: [AGY_SPLIT],
    }));
    expect(vm.indicator?.state).toBe('near-limit');
    expect(vm.indicator?.text).toContain('at limit · model unknown');
  });

  it('a Sonnet session card never takes the Opus at-limit badge', () => {
    const opus = window({
      key: 'weekly_model:opus',
      kind: 'weekly_model',
      label: 'Weekly · Opus',
      modelScope: 'opus',
      used: { kind: 'percent', percent: 100 },
      exhaustion: { observedAt: NOW - 10 * MIN, source: 'error-derived', resetsAt: NOW + 2 * DAY },
    });
    const vm = buildStatsLimitViewModel(input({
      owners: [snapshot(CLAUDE, { windows: [window(), opus] })],
    }));
    const card = vm.sessionProviderCard;
    expect(card).toBeDefined();
    expect(card?.status?.id).not.toBe('at-limit');
    expect(card?.pools.flatMap((pool) => pool.rows.map((row) => row.id))).not.toContain('opus|weekly_model:opus');
  });

  it('an owner-level hit with no measured window stays on the card with its expiry', () => {
    const vm = buildStatsLimitViewModel(input({
      owners: [snapshot(CLAUDE, {
        ownerEvidence: [{ observedAt: NOW - MIN, source: 'stream-event', resetsAt: NOW + HOUR }],
      })],
    }));
    const card = vm.sessionProviderCard;
    expect(card?.status?.id).toBe('at-limit');
    expect(card?.notice).toContain('window unknown');
    expect(card?.notice).toContain('resets Today 13:00');
  });

  // Live run: the backend resolves no scope for a main-chat Antigravity
  // session, and the tab carries the model id or its display name (V1).
  it.each(['gemini-4-hydrogen-low', 'Gemini 4 Hydrogen (Low)'])(
    'a Gemini session (%s) marks the Gemini pool in use and its headline ignores the full Claude and GPT pool',
    (sessionModel) => {
      const vm = buildStatsLimitViewModel(input({
        sessionOwnerKey: AGY.key,
        sessionModelScope: null,
        sessionModel,
        owners: [AGY_SPLIT],
      }));
      const card = vm.sessionProviderCard;
      const gemini = card?.pools.find((pool) => pool.key === 'antigravity/gemini');
      expect(gemini?.active).toBe(true);
      expect(gemini?.badges.map((badge) => badge.id)).toContain('in-use');
      expect(card?.pools.find((pool) => pool.key === 'antigravity/claude-gpt')?.active).toBe(false);
      expect(card?.status?.id).not.toBe('at-limit');
      expect(card?.status?.text ?? '').not.toContain('Claude and GPT');
    },
  );

  it('a resolved session scope still wins over the session model', () => {
    const vm = buildStatsLimitViewModel(input({
      sessionOwnerKey: AGY.key,
      sessionModelScope: 'antigravity/claude-gpt',
      sessionModel: 'gemini-4-hydrogen-low',
      owners: [AGY_SPLIT],
    }));
    expect(vm.sessionProviderCard?.pools.find((pool) => pool.active)?.key).toBe('antigravity/claude-gpt');
  });

  it('plan tile ids keep non-pool model scopes apart', () => {
    const opus = window({ modelScope: 'opus' });
    const sonnet = window({ modelScope: 'sonnet' });
    expect(planWindowId(CLAUDE, opus)).not.toBe(planWindowId(CLAUDE, sonnet));
    expect(planWindowId(CLAUDE, window())).toBe(`plan:${CLAUDE.key}:weekly`);
    expect(planWindowId(AGY, agy('Gemini Models', 1))).toBe(`plan:${AGY.key}:antigravity/gemini:weekly`);
  });

  it('a tiny known cost plus an unknown cost reads <$0.01+ on the lane and the subtotal', () => {
    const runs = [
      run({ usageTotals: { inputTokens: 10, outputTokens: 5, costUsd: 0.003 } }),
      run({ usageTotals: { inputTokens: 10, outputTokens: 5 } }),
    ];
    const vm = buildStatsLimitViewModel(input({ owners: [snapshot(CLAUDE), AGY_SPLIT], laneRuns: runs }));
    expect(vm.laneTiles[0].costValue).toBe('<$0.01+');
    expect(vm.subtotal?.costValue).toBe('<$0.01+');
    expect(vm.subtotal?.summary).toContain('<$0.01+ known cost');
    expect(JSON.stringify(vm)).not.toContain('≥$0.00');
    expect(JSON.stringify(vm)).not.toContain('≥<');
  });
});

describe('owner rows of an account with several pools', () => {
  it.each([null, 'gemini-4-hydrogen-low'])(
    'shows every pool window once, as a chart or as a row (scope %s)',
    (modelScope) => {
      const vm = buildStatsLimitViewModel(input({
        owners: [snapshot(AGY, { windows: [agy('Gemini Models', 72), agy('Claude and GPT models', 5)] })],
        laneRuns: [run({ modelScope })],
      }));
      const provider = vm.providerLimits.find((entry) => entry.windows.some((tile) => tile.kind === 'window'));
      const shown = [
        ...(provider?.windows ?? []).filter((tile) => tile.kind === 'window').map((tile) => tile.window?.group),
        ...(provider?.ownerDetails ?? []).filter((row) => row.note === '').map((row) => row.group),
      ];
      expect(shown.sort()).toEqual(['Claude and GPT models', 'Gemini Models']);
    },
  );
});
