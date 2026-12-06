import type { PlanLimitWindow } from '../../types/plan-limit.types';
import {
  computePace,
  formatInstantTitle,
  formatResetAbsolute,
  formatResetRelative,
  formatUpdatedAgo,
  isProviderInstant,
} from './limits-format';
import {
  buildLimitPools,
  limitRowId,
  limitsHeadline,
  newestObservedAt,
  scopedLimitRowId,
  type BuildLimitPoolsInput,
} from './limits-view';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// Sat 5 Dec 2026 15:00 UTC.
const NOW = Date.UTC(2026, 11, 5, 15, 0);
const UTC = { timeZone: 'UTC', zoneNameLocale: 'en-GB' };

function win(overrides: Partial<PlanLimitWindow> & Pick<PlanLimitWindow, 'key' | 'kind'>): PlanLimitWindow {
  return {
    label: overrides.kind === 'five_hour' ? '5 Hour' : 'Weekly',
    used: { kind: 'percent', percent: 32 },
    usedSource: 'provider-api',
    resetSource: 'provider-api',
    resetsAt: NOW + 3 * HOUR,
    observedAt: NOW - MIN,
    ...overrides,
  };
}

function pools(windows: PlanLimitWindow[], extra: Partial<BuildLimitPoolsInput> = {}) {
  return buildLimitPools({
    providerId: 'claude',
    windows,
    status: 'available',
    now: NOW,
    time: UTC,
    density: 'comfortable',
    ...extra,
  });
}

const agyWindow = (
  group: string,
  kind: 'five_hour' | 'weekly',
  percent: number,
): PlanLimitWindow =>
  win({
    key: kind,
    kind,
    group,
    label: kind === 'five_hour' ? '5 Hour' : 'Weekly',
    used: { kind: 'percent', percent },
    usedSource: 'provider-unofficial',
    resetSource: 'provider-unofficial',
  });

describe('buildLimitPools — pools', () => {
  const all = [
    agyWindow('Claude and GPT models', 'weekly', 100),
    agyWindow('Gemini Models', 'weekly', 36),
    agyWindow('Claude and GPT models', 'five_hour', 0),
    agyWindow('Gemini Models', 'five_hour', 4),
  ];

  it('returns both Antigravity pools in order with every window', () => {
    const result = pools(all, { providerId: 'antigravity' });
    expect(result.map((pool) => pool.heading)).toEqual([
      'Gemini Models',
      'Claude and GPT models',
    ]);
    expect(result.map((pool) => pool.rows.map((row) => row.label))).toEqual([
      ['5 hours', 'Weekly'],
      ['5 hours', 'Weekly'],
    ]);
    expect(result.every((pool) => !pool.missing)).toBe(true);
  });

  it('keeps a pool with no window as a placeholder', () => {
    const result = pools(all.filter((w) => w.group === 'Gemini Models'), {
      providerId: 'antigravity',
    });
    const claude = result[1];
    expect(claude.missing).toBe(true);
    expect(claude.rows.map((row) => [row.label, row.percent, row.valueText])).toEqual([
      ['5 hours', null, 'No reading'],
      ['Weekly', null, 'No reading'],
    ]);
    expect(claude.rows[0].ariaLabel).toBe('Claude and GPT models, 5 hours: no reading');
  });

  it('marks the active pool without moving it', () => {
    const result = pools(all, {
      providerId: 'antigravity',
      activePoolKey: 'antigravity/claude-gpt',
    });
    expect(result.map((pool) => pool.key)).toEqual([
      'antigravity/gemini',
      'antigravity/claude-gpt',
    ]);
    expect(result[1].active).toBe(true);
    expect(result[1].badges.map((badge) => badge.id)).toContain('in-use');
    expect(result[0].active).toBe(false);
  });

  it('keys rows by scope and key, so equal keys in two scopes stay distinct', () => {
    const a = win({ key: 'weekly', kind: 'weekly', modelScope: 'opus', label: 'Weekly · Opus' });
    const b = win({ key: 'weekly', kind: 'weekly', modelScope: 'sonnet', label: 'Weekly · Sonnet' });
    const rows = pools([a, b])[0].rows;
    expect(rows.map((row) => row.id)).toEqual(['opus|weekly', 'sonnet|weekly']);
    expect(limitRowId(a)).toBe('opus|weekly');
  });

  it('orders an unpooled provider in one pool without a heading', () => {
    const result = pools([
      win({ key: 'monthly', kind: 'monthly', label: 'Monthly' }),
      win({ key: 'weekly_model:opus', kind: 'weekly_model', label: 'Weekly · Opus' }),
      win({ key: 'weekly', kind: 'weekly' }),
      win({ key: 'five_hour', kind: 'five_hour' }),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].heading).toBeNull();
    expect(result[0].rows.map((row) => row.label)).toEqual([
      '5 hours',
      'Weekly',
      'Weekly · Opus',
      'Monthly',
    ]);
  });

  it('drops identical duplicate rows within a pool', () => {
    const monthly = win({ key: 'monthly', kind: 'monthly', label: 'Monthly' });
    const copy = { ...monthly, key: 'other:monthly' as const, kind: 'other' as const };
    expect(pools([monthly, copy])[0].rows).toHaveLength(1);
  });

  it('renders a disabled window as Disabled with no fill', () => {
    const disabled = { ...win({ key: 'five_hour', kind: 'five_hour' }), disabled: true } as PlanLimitWindow;
    const row = pools([disabled])[0].rows[0];
    expect(row.valueText).toBe('Disabled');
    expect(row.percent).toBeNull();
    expect(row.tone).toBe('neutral');
    expect(row.state).toBe('disabled');
  });
});

describe('buildLimitPools — tone and state', () => {
  const rowAt = (percent: number, extra: Partial<PlanLimitWindow> = {}) =>
    pools([win({ key: 'five_hour', kind: 'five_hour', used: { kind: 'percent', percent }, ...extra })])[0].rows[0];

  it.each([
    [0, 'ok', '0%'],
    [89.9, 'ok', '90%'],
    [90, 'warn', '90%'],
    [99, 'warn', '99%'],
    [100, 'err', '100%'],
    [0.3, 'ok', '<1%'],
  ])('%s%% is %s', (percent, tone, text) => {
    const row = rowAt(percent);
    expect(row.tone).toBe(tone);
    expect(row.valueText).toBe(text);
  });

  it('shows At limit on active exhaustion', () => {
    const row = rowAt(40, {
      exhaustion: { observedAt: NOW - MIN, source: 'stream-event', resetsAt: NOW + HOUR },
    });
    expect(row.state).toBe('limit-reached');
    expect(row.percent).toBe(100);
    expect(row.badges[0].id).toBe('at-limit');
  });

  it('marks an aged reading stale and dimmed', () => {
    const row = rowAt(40, { observedAt: NOW - 20 * MIN });
    expect(row.dimmed).toBe(true);
    expect(row.badges.map((badge) => badge.id)).toContain('stale');
  });

  it('stripes an estimated value', () => {
    expect(rowAt(40, { usedSource: 'estimated' }).stripes).toBe(true);
  });

  it('never renders unknown usage as 0%', () => {
    const row = rowAt(0, { used: undefined });
    expect(row.valueText).toBe('No reading');
    expect(row.percent).toBeNull();
    expect(row.badges[0].id).toBe('usage-unknown');
  });

  it('shows Reset passed after the reset', () => {
    const row = rowAt(40, { resetsAt: NOW - MIN, observedAt: NOW - 5 * MIN });
    expect(row.resetRelative).toBe('Reset passed');
    expect(row.badges[0].id).toBe('reset-passed');
  });
});

describe('buildLimitPools — amounts', () => {
  const amountRow = (amount: number, limit: number, unit: string) =>
    pools([win({ key: 'monthly', kind: 'monthly', label: 'Monthly', used: { kind: 'amount', amount, limit, unit } })])[0].rows[0];

  it('formats counts with separators', () => {
    const row = amountRow(1200, 5000, 'req');
    expect(row.valueText).toBe('1,200 / 5,000 req');
    expect(row.remainingText).toBe('3,800 req left');
    expect(row.percent).toBe(24);
  });

  it('formats currency', () => {
    expect(amountRow(12.4, 50, 'USD').valueText).toBe('$12.40 / $50');
  });

  it('guards a non-positive limit', () => {
    const row = amountRow(5, 0, 'req');
    expect(row.percent).toBeNull();
    expect(row.valueText).toBe('5 / 0 req');
  });

  it('clamps over 100', () => {
    expect(amountRow(600, 500, 'req').percent).toBe(100);
  });
});

describe('formatResetAbsolute', () => {
  it.each([
    [NOW + 2 * HOUR, 'Today 17:00'],
    [NOW + DAY, 'Tomorrow 15:00'],
    [NOW - DAY, 'Yesterday 15:00'],
    [NOW + 6 * DAY, 'Fri 15:00'],
    [NOW + 7 * DAY, 'Dec 12, 15:00'],
    [Date.UTC(2027, 0, 3, 9, 0), 'Jan 3, 2027, 09:00'],
  ])('%s -> %s', (instant, text) => {
    expect(formatResetAbsolute(instant, NOW, UTC)).toBe(text);
  });

  it('compares calendar days in the zone', () => {
    const late = Date.UTC(2026, 11, 5, 23, 30);
    // 23:30 UTC is already 00:30 the next day in Berlin.
    expect(formatResetAbsolute(late, NOW, { timeZone: 'Europe/Berlin' })).toBe('Tomorrow 00:30');
    expect(formatResetAbsolute(Date.UTC(2026, 11, 5, 23, 59), NOW, UTC)).toBe('Today 23:59');
    expect(formatResetAbsolute(Date.UTC(2026, 11, 6, 0, 0), NOW, UTC)).toBe('Tomorrow 00:00');
  });

  it('handles a DST boundary day', () => {
    const now = Date.UTC(2027, 2, 27, 12, 0);
    const reset = Date.UTC(2027, 2, 28, 9, 0); // 11:00 CEST after the switch
    expect(formatResetAbsolute(reset, now, { timeZone: 'Europe/Berlin' })).toBe('Tomorrow 11:00');
  });

  it('returns null for invalid input', () => {
    expect(formatResetAbsolute(Number.NaN, NOW, UTC)).toBeNull();
    expect(formatResetAbsolute(undefined, NOW, UTC)).toBeNull();
  });

  it('writes the full tooltip form', () => {
    expect(formatInstantTitle(Date.UTC(2026, 11, 5, 16, 40), { timeZone: 'UTC', zoneNameLocale: 'en-GB' })).toBe(
      'Sat, Dec 5, 2026, 16:40 UTC (2026-12-05T16:40:00Z)',
    );
  });
});

describe('formatUpdatedAgo', () => {
  it.each([
    [0, 'Updated just now'],
    [59_000, 'Updated just now'],
    [3 * MIN, 'Updated 3m ago'],
    [59 * MIN, 'Updated 59m ago'],
    [61 * MIN, 'Updated 1h ago'],
    [25 * HOUR, 'Updated 1d ago'],
    [-5 * MIN, 'Updated just now'],
  ])('%s ms ago -> %s', (age, text) => {
    expect(formatUpdatedAgo(NOW - age, NOW)).toBe(text);
  });

  it('hides a missing instant', () => {
    expect(formatUpdatedAgo(undefined, NOW)).toBeNull();
  });
});

describe('computePace', () => {
  const base = { now: NOW, resetsAt: NOW + 5 * HOUR, lastResetAt: NOW - 5 * HOUR };

  it.each([
    [60, 'on', 'On pace'],
    [61, 'ahead', '11 pts ahead of pace'],
    [39, 'under', '11 pts under pace'],
  ])('%s%% at half time is %s', (used, state, text) => {
    const pace = computePace({ ...base, usedPercent: used });
    expect(pace?.state).toBe(state);
    expect(pace?.text).toBe(text);
    expect(pace?.elapsedPercent).toBe(50);
  });

  it('derives the start from the duration and marks it estimated', () => {
    const pace = computePace({ usedPercent: 50, now: NOW, resetsAt: NOW + 5 * HOUR, durationMins: 600 });
    expect(pace?.estimated).toBe(true);
    expect(pace?.text).toBe('~On pace');
  });

  it('is null without a start or after the reset', () => {
    expect(computePace({ usedPercent: 50, now: NOW, resetsAt: NOW + HOUR })).toBeNull();
    expect(computePace({ ...base, resetsAt: NOW - 1, usedPercent: 50 })).toBeNull();
  });

  it('projects only after 10% elapsed and only before the reset', () => {
    const early = computePace({ usedPercent: 5, now: NOW, resetsAt: NOW + 95 * MIN, lastResetAt: NOW - 5 * MIN });
    expect(early?.projectedLimitText).toBeNull();
    const fast = computePace({ ...base, usedPercent: 80 });
    expect(fast?.projectedLimitText).toBe('limit in ~1h 15m');
    expect(computePace({ ...base, usedPercent: 40 })?.projectedLimitText).toBeNull();
  });
});

describe('row deviation, badges and accessible text', () => {
  it('shows a row age only when it is more than 5 min older than the card', () => {
    const result = pools([
      win({ key: 'five_hour', kind: 'five_hour', observedAt: NOW - MIN }),
      win({ key: 'weekly', kind: 'weekly', observedAt: NOW - 4 * MIN }),
      win({ key: 'monthly', kind: 'monthly', label: 'Monthly', observedAt: NOW - 10 * MIN }),
    ])[0].rows;
    expect(result.map((row) => row.updatedText)).toEqual([null, null, 'Updated 10m ago']);
  });

  it.each([
    ['provider-api', 'official'],
    ['provider-unofficial', 'unofficial'],
    ['estimated', 'estimated'],
    ['stream-event', 'live'],
    ['error-derived', 'from-error'],
  ] as const)('maps a deviating %s source to %s', (source, id) => {
    const row = pools([win({ key: 'weekly', kind: 'weekly', usedSource: source })], {
      cardSource: source === 'provider-api' ? 'estimated' : 'provider-api',
    })[0].rows[0];
    expect(row.badges.map((badge) => badge.id)).toContain(id);
  });

  it('shows no source badge when the row matches the card', () => {
    const row = pools([win({ key: 'weekly', kind: 'weekly' })])[0].rows[0];
    expect(row.badges).toEqual([]);
  });

  it('caps a row at two badges, state first', () => {
    const row = pools(
      [win({ key: 'weekly', kind: 'weekly', used: { kind: 'percent', percent: 95 }, observedAt: NOW - 20 * MIN, usedSource: 'stream-event' })],
      { cardSource: 'provider-api' },
    )[0].rows[0];
    expect(row.badges).toHaveLength(2);
  });

  it('writes the row sentence', () => {
    const row = pools(
      [win({ key: 'five_hour', kind: 'five_hour', group: 'Gemini Models', lastResetAt: NOW - 2 * HOUR })],
      { providerId: 'antigravity' },
    )[0].rows[0];
    expect(row.ariaLabel).toBe(
      'Gemini Models, 5 hours: 32% used, 68% left. Resets in 3h 0m, Today 18:00. Updated 1m ago. On pace.',
    );
    expect(row.ariaValueText).toBe('32% used, 68% left');
  });

  it('speaks the projected time to limit, which the visible pace line hides from readers', () => {
    const row = pools([
      win({ key: 'five_hour', kind: 'five_hour', used: { kind: 'percent', percent: 80 }, lastResetAt: NOW - 2 * HOUR }),
    ])[0].rows[0];
    expect(row.pace?.projectedLimitText).toBe('limit in ~30m');
    expect(row.ariaLabel).toContain('limit in ~30m');
  });

  it('writes the at-limit sentence', () => {
    const row = pools([win({ key: 'five_hour', kind: 'five_hour', used: { kind: 'percent', percent: 100 } })])[0].rows[0];
    expect(row.ariaLabel).toBe(
      '5 hours: 100% used, 0% left. At limit. Resets in 3h 0m, Today 18:00. Updated 1m ago.',
    );
  });

  it('returns history only with three points or more, never in dense', () => {
    const w = win({ key: 'weekly', kind: 'weekly' });
    const id = limitRowId(w);
    expect(pools([w], { history: new Map([[id, [1, 2]]]) })[0].rows[0].history).toBeNull();
    expect(pools([w], { history: new Map([[id, [1, 2, 3]]]) })[0].rows[0].history).toEqual([1, 2, 3]);
    expect(pools([w], { density: 'dense', history: new Map([[id, [1, 2, 3]]]) })[0].rows[0].history).toBeNull();
  });
});

describe('limitsHeadline', () => {
  const windows = [
    agyWindow('Claude and GPT models', 'weekly', 100),
    agyWindow('Gemini Models', 'weekly', 36),
    agyWindow('Gemini Models', 'five_hour', 4),
  ];

  it('reflects the pool in use, not the worst pool', () => {
    const result = pools(windows, { providerId: 'antigravity', activePoolKey: 'antigravity/gemini' });
    expect(limitsHeadline(result)).toBeNull();
  });

  it('scopes the headline to the pool at its limit when no pool is active', () => {
    const result = pools(windows, { providerId: 'antigravity' });
    expect(limitsHeadline(result)?.text).toBe('Claude and GPT at limit');
  });

  it('uses the plain text for an unpooled provider', () => {
    const result = pools([win({ key: 'weekly', kind: 'weekly', used: { kind: 'percent', percent: 95 } })]);
    expect(limitsHeadline(result)?.text).toBe('Near limit');
  });

  // Review fix: one exhausted pool and one unread pool is not provider-wide.
  it('names the exhausted pool when the other pool has no reading', () => {
    const result = pools([agyWindow('Claude and GPT models', 'weekly', 100)], {
      providerId: 'antigravity',
    });
    expect(result[0].missing).toBe(true);
    const badge = limitsHeadline(result);
    expect(badge?.text).toBe('Claude and GPT at limit');
    expect(badge?.title).toContain('other pools have no reading');
    expect(badge?.title).not.toContain('still available');
  });
});

describe('review fixes — rows', () => {
  // Review fix: each expected kind is filled independently.
  it('adds a weekly placeholder to a pool that reported only 5 hours', () => {
    const result = pools(
      [agyWindow('Gemini Models', 'five_hour', 4), agyWindow('Claude and GPT models', 'five_hour', 9)],
      { providerId: 'antigravity' },
    );
    expect(result.map((pool) => pool.rows.map((row) => [row.label, row.state]))).toEqual([
      [['5 hours', 'not-confirmed'], ['Weekly', 'placeholder']],
      [['5 hours', 'not-confirmed'], ['Weekly', 'placeholder']],
    ]);
    expect(result.every((pool) => !pool.missing)).toBe(true);
  });

  // Review fix: dedupe compares canonical identity and raw readings.
  it('keeps equal labels whose raw readings differ', () => {
    const a = win({ key: 'weekly', kind: 'weekly', label: 'Weekly', used: { kind: 'percent', percent: 20.1 } });
    const b = { ...a, key: 'other:weekly' as const, kind: 'other' as const, used: { kind: 'percent' as const, percent: 20.4 } };
    const rows = pools([a, b])[0].rows;
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.valueText)).toEqual(['20%', '20%']);
    const scoped = pools([
      win({ key: 'weekly', kind: 'weekly', modelScope: 'opus', label: 'Weekly', used: { kind: 'percent', percent: 20.1 } }),
      win({ key: 'weekly', kind: 'weekly', modelScope: 'sonnet', label: 'Weekly', used: { kind: 'percent', percent: 20.4 } }),
    ])[0].rows;
    expect(scoped.map((row) => row.id)).toEqual(['opus|weekly', 'sonnet|weekly']);
  });

  it('drops a Kimi alias only when its raw reading is identical', () => {
    const monthly = win({ key: 'monthly', kind: 'monthly', label: 'Monthly' });
    const alias = { ...monthly, key: 'other:monthly' as const, kind: 'other' as const, label: 'monthly' };
    expect(pools([monthly, alias])[0].rows.map((row) => row.id)).toEqual(['|monthly']);
    const otherScope = { ...alias, modelScope: 'code' };
    expect(pools([monthly, otherScope])[0].rows).toHaveLength(2);
  });

  it('scopes a group-only pooled window before keying it', () => {
    const gemini = agyWindow('Gemini Models', 'weekly', 10);
    const claude = agyWindow('Claude and GPT models', 'weekly', 10);
    expect(scopedLimitRowId('antigravity', gemini)).not.toBe(scopedLimitRowId('antigravity', claude));
    expect(scopedLimitRowId('antigravity', gemini)).toBe('antigravity/gemini|weekly');
  });

  // Review fix: a passed reset with a known next reset.
  it('labels the passed reset and the next reset separately', () => {
    const row = pools([
      win({
        key: 'monthly',
        kind: 'monthly',
        label: 'Monthly',
        used: { kind: 'amount', amount: 3, limit: 10, unit: 'USD' },
        observedAt: NOW - 2 * DAY,
        lastResetAt: NOW - DAY,
        resetsAt: NOW + DAY,
      }),
    ])[0].rows[0];
    expect(row.state).toBe('reset-usage-unknown');
    expect(row.resetRelative).toBe('Reset passed');
    expect(row.resetAbsolute).toBe('Next reset Tomorrow 15:00');
    expect(row.resetTitle).toMatch(/^Reset passed Fri, Dec 4, 2026, 15:00 .*\. Next reset Sun, Dec 6, 2026, 15:00/);
    expect(row.valueText).toBe('No reading');
    expect(row.remainingText).toBe('Previous reading $3 / $10');
    expect(row.ariaValueText).toBe('No reading');
    expect(row.ariaLabel).toContain('previous reading $3 / $10');
    expect(row.ariaLabel).toContain('Reset passed, next reset Tomorrow 15:00');
  });

  // Review fix: unrepresentable or nonpositive instants never reach Intl.
  it('treats out-of-range and nonpositive instants as missing', () => {
    expect(() => pools([win({ key: 'weekly', kind: 'weekly', resetsAt: 1e20, observedAt: 1e20 })])).not.toThrow();
    expect(formatInstantTitle(1e20, UTC)).toBeNull();
    expect(formatResetAbsolute(1e20, NOW, UTC)).toBeNull();
    expect(formatInstantTitle(0, UTC)).toBeNull();
    expect(formatUpdatedAgo(0, NOW)).toBeNull();
    expect(isProviderInstant(-5)).toBe(false);
    expect(newestObservedAt([win({ key: 'weekly', kind: 'weekly', observedAt: 0 })])).toBeNull();
    expect(formatResetRelative(NOW + HOUR, Number.NaN)).toBeNull();
    expect(computePace({ usedPercent: 10, now: Number.POSITIVE_INFINITY, resetsAt: NOW + HOUR, durationMins: 300 })).toBeNull();
  });
});
