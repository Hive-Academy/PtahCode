import { RECENT_FAILURE_BLOCK_MS } from '@ptah-extension/shared';
import type { LaneCandidate } from '../ranking/candidate.types';
import { antigravityLimits } from './model-pool.test-support';
import { laneForModel } from './phase-pool';
import { applyRecentLimits, recentLimitOf } from './recent-limit';

const NOW = 100 * 60 * 60_000;
const MIN = 60_000;
const failure = (ago: number) => ({ verdict: 'failed' as const, failureClass: 'usage-limit' as const, endedAt: NOW - ago, model: 'm' });
const success = (ago: number) => ({ verdict: 'delivered' as const, failureClass: null, endedAt: NOW - ago, model: 'm' });

function lane(id: string, limitState: LaneCandidate['limitState']): LaneCandidate {
  return { kind: 'lane', id, cli: 'grok', family: 'xai', installed: true, disabled: false, limitState };
}

describe('recentLimitOf (R21)', () => {
  it('reports an active recent-failure block for an unknown lane (R21.1)', () => {
    expect(recentLimitOf(lane('grok', 'unknown'), { outcomes: [failure(10 * MIN)], stops: [] }, NOW)).toEqual({
      usageLimitFailures: 1,
      lastUsageLimitAt: NOW - 10 * MIN,
      resetsAt: NOW + 5 * MIN,
      resetEstimated: true,
    });
  });

  it('leaves a lane with a newer success, a known engine state or no signal unchanged', () => {
    expect(recentLimitOf(lane('grok', 'unknown'), { outcomes: [failure(20 * MIN), success(5 * MIN)], stops: [] }, NOW)).toBeUndefined();
    expect(recentLimitOf(lane('grok', 'confirmed-room'), { outcomes: [failure(10 * MIN)], stops: [] }, NOW)).toBeUndefined();
    expect(recentLimitOf(lane('grok', 'unknown'), { outcomes: [], stops: [] }, NOW)).toBeUndefined();
  });

  it('follows the shared block cap for a failure with no known reset', () => {
    const aged = failure(RECENT_FAILURE_BLOCK_MS + MIN);
    expect(recentLimitOf(lane('grok', 'unknown'), { outcomes: [aged], stops: [] }, NOW)).toBeUndefined();
  });

  it('honours a usage-limit stop with a known future reset', () => {
    const result = recentLimitOf(lane('grok', 'unknown'), {
      outcomes: [],
      stops: [{ stopReason: 'usage-limit', at: NOW - 2 * MIN, stopResetAt: NOW + 90 * MIN }],
    }, NOW);
    expect(result).toMatchObject({ resetsAt: NOW + 90 * MIN });
    expect(result?.resetEstimated).toBeUndefined();
  });

  it('carries the window kind of the parsed evidence that supplied the reset', () => {
    const result = recentLimitOf(lane('grok', 'unknown'), {
      outcomes: [],
      stops: [{
        stopReason: 'usage-limit', at: NOW - 2 * MIN, stopResetAt: NOW + 90 * MIN,
        stopResetSource: 'error-derived', stopWindowKind: 'five_hour',
      }],
    }, NOW);
    expect(result).toMatchObject({ resetsAt: NOW + 90 * MIN, windowKind: 'five_hour' });
  });

  it('omits the window kind when the evidence named none', () => {
    const result = recentLimitOf(lane('grok', 'unknown'), { outcomes: [failure(10 * MIN)], stops: [] }, NOW);
    expect(result).toBeDefined();
    expect(result).not.toHaveProperty('windowKind');
  });
});

describe('applyRecentLimits with a known engine state (Requirement 3)', () => {
  const weeklyReset = NOW + 3 * 24 * 60 * MIN;

  it('blocks a confirmed-room lane on a parsed reset stop, near-limit and not excluded', () => {
    const roomy = lane('grok', 'confirmed-room');
    const [blocked] = applyRecentLimits([roomy], new Map([
      ['grok', {
        outcomes: [],
        stops: [{
          stopReason: 'usage-limit' as const, at: NOW - 2 * MIN, stopResetAt: weeklyReset,
          stopResetSource: 'error-derived' as const, stopWindowKind: 'weekly' as const,
        }],
      }],
    ]), NOW);
    expect(blocked.limitState).toBe('near-limit');
    expect(blocked.recentLimit).toMatchObject({ usageLimitFailures: 1, resetsAt: weeklyReset, windowKind: 'weekly' });
    expect(blocked.recentLimit?.resetEstimated).toBeUndefined();
  });

  it('never overrides a known engine state on a ledger-sourced reset (PR #1680 regression)', () => {
    const roomy = lane('grok', 'confirmed-room');
    const ledgerStop = {
      stopReason: 'usage-limit' as const, at: NOW - 2 * MIN, stopResetAt: weeklyReset,
      stopResetSource: 'ledger' as const, stopWindowKind: 'weekly' as const,
    };
    expect(recentLimitOf(roomy, { outcomes: [], stops: [ledgerStop] }, NOW)).toBeUndefined();
    const [unchanged] = applyRecentLimits([roomy], new Map([['grok', { outcomes: [], stops: [ledgerStop] }]]), NOW);
    expect(unchanged).toBe(roomy);
    expect(unchanged.recentLimit).toBeUndefined();
  });
});

describe('applyRecentLimits (R21.1, R21.3)', () => {
  it('marks only the blocked lane near-limit and never excludes it', () => {
    const grok = lane('grok', 'unknown');
    const codex = lane('codex', 'unknown');
    const [blocked, untouched] = applyRecentLimits([grok, codex], new Map([
      ['grok', { outcomes: [failure(10 * MIN)], stops: [] }],
    ]), NOW);
    expect(blocked.limitState).toBe('near-limit');
    expect(blocked.recentLimit?.usageLimitFailures).toBe(1);
    expect(untouched).toBe(codex);
  });

  it('returns lanes unchanged when the inputs are unavailable', () => {
    const grok = lane('grok', 'unknown');
    expect(applyRecentLimits([grok], null, NOW)).toEqual([grok]);
  });
});

describe('laneForModel keeps the recent usage-limit failure (PR #1684 review)', () => {
  const pooled: LaneCandidate = {
    ...lane('antigravity', 'unknown'),
    cli: 'antigravity',
    modelLimits: antigravityLimits(10).modelLimits,
  };

  it('reads an open pool near-limit when the lane has a recent failure', () => {
    const recent = { ...pooled, limitState: 'near-limit' as const, recentLimit: { usageLimitFailures: 1 } };
    expect(laneForModel(pooled, 'gemini-3-pro').limitState).toBe('confirmed-room');
    expect(laneForModel(recent, 'gemini-3-pro').limitState).toBe('near-limit');
  });

  it('keeps a full pool at-limit', () => {
    const recent = { ...pooled, recentLimit: { usageLimitFailures: 1 } };
    expect(laneForModel(recent, 'claude-sonnet-4-6').limitState).toBe('at-limit');
  });
});
