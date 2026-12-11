import type { LaneFacts } from '../types/lane-facts.types';
import { buildLaneFacts, formatLaneFactsCompact } from './lane-facts';

const NOW = 1_000_000_000_000;
const H = 3_600_000;

describe('buildLaneFacts', () => {
  it('builds healthy facts without a window', () => {
    const f = buildLaneFacts({
      limitState: 'confirmed-room',
      billing: 'unknown',
      outcomes: [],
      now: NOW,
    });
    expect(f.health).toEqual({ state: 'healthy', failures: 0 });
    expect(f.burn).toBeUndefined();
    expect(f.window).toBeUndefined();
  });
  it('derives burn from the window', () => {
    const f = buildLaneFacts({
      limitState: 'confirmed-room',
      billing: 'subscription',
      outcomes: [],
      now: NOW,
      window: {
        name: 'five_hour',
        usedPct: 75,
        resetsAt: NOW + 2.5 * H,
        kind: 'five_hour',
      },
    });
    expect(f.burn?.pressure).toBe('high');
    expect(f.window).toEqual({
      name: 'five_hour',
      usedPct: 75,
      resetsAt: NOW + 2.5 * H,
    });
  });
  it('has no burn when reset data is missing', () => {
    const f = buildLaneFacts({
      limitState: 'confirmed-room',
      billing: 'subscription',
      outcomes: [],
      now: NOW,
      window: { name: 'weekly', usedPct: 90, resetsAt: null, kind: 'weekly' },
      recentSpendUsd: 1.5,
    });
    expect(f.burn).toBeUndefined();
    expect(f.recentSpendUsd).toBe(1.5);
  });
  it('derives health from outcomes', () => {
    const f = buildLaneFacts({
      limitState: 'confirmed-room',
      billing: 'api-key',
      now: NOW,
      outcomes: [1, 2, 3].map((m) => ({
        verdict: 'failed' as const,
        failureClass: 'crash' as const,
        endedAt: NOW - m * 60_000,
      })),
    });
    expect(f.health.state).toBe('unhealthy');
  });
});

describe('formatLaneFactsCompact', () => {
  const base: LaneFacts = {
    limitState: 'confirmed-room',
    billing: 'unknown',
    health: { state: 'healthy', failures: 0 },
  };
  it('is empty for default facts', () => {
    expect(formatLaneFactsCompact(base)).toBe('');
  });
  it('formats window, burn, billing and health', () => {
    const f: LaneFacts = {
      ...base,
      billing: 'api-key',
      window: { name: 'weekly', usedPct: 82, resetsAt: NOW + 3 * H },
      burn: { usedPct: 82, elapsedFraction: 0.3, ratio: 2.7, pressure: 'high' },
      health: { state: 'unhealthy', cause: 'crash', failures: 3 },
    };
    expect(formatLaneFactsCompact(f, NOW)).toBe(
      'weekly 82% resets 3h burn high | api-key | health unhealthy(crash x3)',
    );
  });
  it('omits reset text when now is missing or the reset passed', () => {
    const f: LaneFacts = {
      ...base,
      window: { name: 'weekly', usedPct: 10, resetsAt: NOW - 1 },
    };
    expect(formatLaneFactsCompact(f, NOW)).toBe('weekly 10%');
    expect(formatLaneFactsCompact(f)).toBe('weekly 10%');
  });
  it('omits burn when pressure is none', () => {
    const f: LaneFacts = {
      ...base,
      burn: { usedPct: 10, elapsedFraction: 0.5, ratio: 0.2, pressure: 'none' },
    };
    expect(formatLaneFactsCompact(f)).toBe('');
  });
});
