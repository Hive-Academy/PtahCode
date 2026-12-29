import { buildLaneFacts } from '@ptah-extension/shared';
import type { ConfidenceBrief } from '../contracts/decision-brief.schema';
import { type LaneCandidate, type RecentUsageLimit, defaultLaneFacts } from '../ranking/candidate.types';
import type { BriefPhaseFacts } from './brief.types';
import { chosenWhy } from './why';
import { chosenCardWarnings } from './warnings';
import { referenceRouteBriefInput } from './__fixtures__/reference-route';

const confidence: ConfidenceBrief = { band: 'high', n: 6, margin: 8, limit: 'near', decidedBy: 'evidence' };

function planWithSupported(supported: readonly string[] | null): BriefPhaseFacts {
  const plan = referenceRouteBriefInput().phases.find((facts) => facts.phaseId === 'plan');
  if (plan === undefined || plan.row.status !== 'chosen') throw new Error('no chosen plan phase');
  return {
    ...plan,
    row: {
      ...plan.row,
      effortCheck: {
        requested: 'xhigh',
        provenance: 'native',
        supported: supported === null ? null : [...supported],
        inList: supported === null ? null : supported.includes('xhigh'),
        expected: supported?.length === 0 ? 'lane-takes-no-effort' : 'native-match',
      },
    },
  };
}

function belowPolicy(facts: BriefPhaseFacts): string | undefined {
  if (facts.chosen === null) throw new Error('no chosen option');
  const input = { modelListFailures: [], passes: { asked: [], notAsked: [] }, nowMs: 0 };
  return chosenCardWarnings(facts, facts.chosen, confidence, [], input)
    .find((entry) => entry.code === 'effort-below-policy')?.detail;
}

describe('recent-usage-limit detail (R6.9, R21.1)', () => {
  const nowMs = 1_000 * 60_000;

  function recentDetail(recentLimit: RecentUsageLimit): string | undefined {
    const facts = planWithSupported(null);
    if (facts.chosen === null) throw new Error('no chosen option');
    const candidate: LaneCandidate = {
      kind: 'lane', id: 'grok', cli: 'grok', family: 'xai', installed: true, facts: defaultLaneFacts(), disabled: false,
      limitState: 'near-limit', recentLimit,
    };
    const input = { modelListFailures: [], passes: { asked: [], notAsked: [] }, nowMs };
    return chosenCardWarnings(facts, { ...facts.chosen, candidate }, confidence, [], input)
      .find((entry) => entry.code === 'recent-usage-limit' && entry.lane === 'grok')?.detail;
  }

  it('names the window kind when the parsed evidence named one', () => {
    expect(recentDetail({
      usageLimitFailures: 1, lastUsageLimitAt: nowMs - 10 * 60_000, resetsAt: nowMs + 60 * 60_000, windowKind: 'weekly',
    })).toBe('usage-limit failure 10 min ago, weekly window');
  });

  it('leaves the window out when it is unknown', () => {
    expect(recentDetail({
      usageLimitFailures: 1, lastUsageLimitAt: nowMs - 10 * 60_000, resetsAt: nowMs + 5 * 60_000, resetEstimated: true,
    })).toBe('usage-limit failure 10 min ago, reset estimated');
  });
});

describe('effort-below-policy (R14.4, PR #1684 review)', () => {
  it('uses the chosen model floor for warnings and explanations', () => {
    const facts = planWithSupported(['medium']);
    if (!facts.chosen) throw new Error('no chosen option');
    const chosen = { ...facts.chosen, model: 'opus', effort: 'medium' as const };
    const adjusted = { ...facts, policyEffort: 'high' as const, chosen };
    expect(belowPolicy(adjusted)).toBeUndefined();
    expect(chosenWhy(adjusted, chosen, confidence)).toContain('effort held at policy medium');
    expect(belowPolicy({ ...adjusted, chosen: { ...chosen, effort: 'low' } })).toBe('policy medium, chosen low');
  });

  it('reports a known empty effort list under a floor as highest supported none', () => {
    expect(belowPolicy(planWithSupported([]))).toBe('policy xhigh, highest supported none');
  });

  it('stays silent for an unknown list or one that reaches the floor', () => {
    expect(belowPolicy(planWithSupported(null))).toBeUndefined();
    expect(belowPolicy(planWithSupported(['high', 'xhigh']))).toBeUndefined();
  });
});

describe('burn-rate warning (TASK_2026_2430)', () => {
  const nowMs = 1_000_000_000_000;
  const WEEK = 7 * 24 * 60 * 60_000;
  function warningsFor(billing: 'subscription' | 'api-key', usedPct: number): string[] {
    const facts = planWithSupported(null);
    if (facts.chosen === null) throw new Error('no chosen option');
    const candidate: LaneCandidate = {
      kind: 'lane', id: 'grok', cli: 'grok', family: 'xai', installed: true, disabled: false,
      limitState: 'confirmed-room',
      facts: buildLaneFacts({
        limitState: 'confirmed-room', billing, outcomes: [], now: nowMs,
        window: { name: 'weekly', usedPct, resetsAt: nowMs + WEEK * 0.5, kind: 'weekly' },
      }),
    };
    const input = { modelListFailures: [], passes: { asked: [], notAsked: [] }, nowMs };
    return chosenCardWarnings(facts, { ...facts.chosen, candidate }, confidence, [], input)
      .filter((entry) => entry.code === 'burn-rate')
      .map((entry) => entry.detail ?? '');
  }

  it('warns for a subscription lane burning fast, with the compact fact text', () => {
    const [detail] = warningsFor('subscription', 80);
    expect(detail).toContain('weekly 80%');
    expect(detail).toContain('burn high');
  });

  it('stays silent for api-key lanes and for no pressure', () => {
    expect(warningsFor('api-key', 80)).toEqual([]);
    expect(warningsFor('subscription', 10)).toEqual([]);
  });
});
