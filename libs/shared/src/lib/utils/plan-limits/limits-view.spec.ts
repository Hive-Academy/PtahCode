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
  buildLimitPrimary,
  limitRowId,
  limitsHeadline,
  newestObservedAt,
  pickPrimaryRow,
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

  // The row carries one badge at most ("At limit"); every other state keeps
  // its word in `detail`, which the row shows as a tooltip and in Details.
  it('marks an aged reading stale and dimmed', () => {
    const row = rowAt(40, { observedAt: NOW - 20 * MIN });
    expect(row.dimmed).toBe(true);
    expect(row.badges).toEqual([]);
    expect(row.detail).toContain('Stale');
  });

  it('stripes an estimated value', () => {
    expect(rowAt(40, { usedSource: 'estimated' }).stripes).toBe(true);
  });

  it('never renders unknown usage as 0%', () => {
    const row = rowAt(0, { used: undefined });
    expect(row.valueText).toBe('No reading');
    expect(row.percent).toBeNull();
    expect(row.badges).toEqual([]);
    expect(row.detail).toContain('No reading');
  });

  it('shows Reset passed after the reset', () => {
    const row = rowAt(40, { resetsAt: NOW - MIN, observedAt: NOW - 5 * MIN });
    expect(row.resetRelative).toBe('Reset passed');
    expect(row.resetSpan).toBeNull();
    expect(row.badges).toEqual([]);
    expect(row.detail).toContain('Reset passed');
  });
});

describe('buildLimitPools — one-line rows', () => {
  it('writes a compact reset span for the row status column', () => {
    const span = (resetsAt: number) =>
      pools([win({ key: 'weekly', kind: 'weekly', resetsAt })])[0].rows[0].resetSpan;
    expect(span(NOW + 3 * HOUR + 14 * MIN)).toBe('3h');
    expect(span(NOW + 2 * DAY)).toBe('2d');
    expect(span(NOW + 14 * MIN)).toBe('14m');
    expect(span(NOW + 20_000)).toBe('<1m');
  });

  it('keeps a sub-minute, sub-hour or sub-day span below its unit, never rounded up', () => {
    const span = (resetsAt: number) =>
      pools([win({ key: 'weekly', kind: 'weekly', resetsAt })])[0].rows[0].resetSpan;
    expect(span(NOW + 40_000)).toBe('<1m');
    expect(span(NOW + MIN - 1)).toBe('<1m');
    expect(span(NOW + MIN)).toBe('1m');
    expect(span(NOW + HOUR - 20_000)).toBe('59m');
    expect(span(NOW + HOUR)).toBe('1h');
    expect(span(NOW + DAY - 20_000)).toBe('23h');
    expect(span(NOW + DAY)).toBe('1d');
  });

  it('never prints a zero span for a positive reset under one minute', () => {
    const span = (resetsAt: number) =>
      pools([win({ key: 'weekly', kind: 'weekly', resetsAt })])[0].rows[0].resetSpan;
    for (const ms of [1, 1_000, 30_000, 59_999]) {
      expect(span(NOW + ms)).toBe('<1m');
      expect(span(NOW + ms)).not.toBe('0m');
    }
  });

  it('keeps the amount, the share left and the pace in the detail', () => {
    const row = pools([
      win({
        key: 'monthly',
        kind: 'monthly',
        label: 'Monthly',
        used: { kind: 'amount', amount: 12.4, limit: 50, unit: 'USD' },
        lastResetAt: NOW - 2 * HOUR,
      }),
    ])[0].rows[0];
    expect(row.valueText).toBe('25%');
    expect(row.detail).toContain('$12.40 / $50');
    expect(row.detail).toContain('$37.60 left');
    expect(row.detail).toContain('Resets in 3h 0m');
  });

  // The amount a passed reset left behind is not this window's usage. The
  // detail names it once, as "Previous reading", and never bare.
  it('never prints a stale amount bare after a passed reset', () => {
    const row = pools([
      win({
        key: 'monthly',
        kind: 'monthly',
        label: 'Monthly',
        used: { kind: 'amount', amount: 12.4, limit: 50, unit: 'USD' },
        resetsAt: NOW - MIN,
        observedAt: NOW - 5 * MIN,
      }),
    ])[0].rows[0];
    expect(row.state).toBe('reset-usage-unknown');
    expect(row.detail).toContain('Previous reading $12.40 / $50');
    expect(row.detail).not.toMatch(/(^|· )\$12\.40 \/ \$50/);
  });

  // A measured window can report utilization and no reset instant at all.
  // The status column stays empty there, so the reason has to reach the
  // detail, as the row line stated it before the window moved onto one line.
  it('names an unknown reset in the detail of a measured row', () => {
    const row = pools([win({ key: 'weekly', kind: 'weekly', resetsAt: undefined })])[0].rows[0];
    expect(row.resetSpan).toBeNull();
    expect(row.resetRelative).toBeNull();
    expect(row.detail).toContain('Reset time unknown');
  });

  it('leaves the unknown reset out of a row with no reading', () => {
    const row = pools([
      win({ key: 'weekly', kind: 'weekly', resetsAt: undefined, used: undefined }),
    ])[0].rows[0];
    expect(row.detail).toContain('No reading');
    expect(row.detail).not.toContain('Reset time unknown');
  });

  it('leaves the unknown reset out of a row whose reset passed', () => {
    const row = pools([
      win({ key: 'weekly', kind: 'weekly', resetsAt: NOW - MIN, observedAt: NOW - 5 * MIN }),
    ])[0].rows[0];
    expect(row.detail).toContain('Reset passed');
    expect(row.detail).not.toContain('Reset time unknown');
  });

  it('folds the windows with no bar into one line and names them', () => {
    const pool = pools([
      win({ key: 'five_hour', kind: 'five_hour', used: { kind: 'percent', percent: 62 } }),
      win({ key: 'weekly', kind: 'weekly', used: undefined }),
      win({ key: 'monthly', kind: 'monthly', label: 'Monthly', used: undefined }),
    ])[0];
    expect(pool.rows).toHaveLength(3);
    expect(pool.readableRows.map((row) => row.label)).toEqual(['5 hours']);
    expect(pool.unreadable?.count).toBe(2);
    expect(pool.unreadable?.text).toBe('2 windows with no reading');
    // The fold is the only place these windows are named, so each one keeps
    // what it does know: the reason first, then its reset.
    const title = pool.unreadable?.title ?? '';
    const [weekly, monthly] = title.split(' | ');
    expect(weekly).toBe(
      'Weekly: No reading · Resets in 3h 0m · Sat, Dec 5, 2026, 18:00 UTC (2026-12-05T18:00:00Z)',
    );
    expect(monthly).toMatch(/^Monthly: No reading · Resets in 3h 0m/);
  });

  it('leaves a pool whose windows all read without a folded line', () => {
    const pool = pools([
      win({ key: 'five_hour', kind: 'five_hour' }),
      win({ key: 'weekly', kind: 'weekly' }),
    ])[0];
    expect(pool.unreadable).toBeNull();
    expect(pool.readableRows).toHaveLength(2);
  });
});

describe('buildLimitPools — amounts', () => {
  const amountRow = (amount: number, limit: number, unit: string) =>
    pools([win({ key: 'monthly', kind: 'monthly', label: 'Monthly', used: { kind: 'amount', amount, limit, unit } })])[0].rows[0];

  // §6.2: the value column shows the percent so it can stay a fixed 3rem;
  // the amount moves to `amountText` and opens line 3 of the row.
  it('formats counts with separators', () => {
    const row = amountRow(1200, 5000, 'req');
    expect(row.valueText).toBe('24%');
    expect(row.amountText).toBe('1,200 / 5,000 req');
    expect(row.remainingText).toBe('3,800 req left');
    expect(row.percent).toBe(24);
  });

  it('formats currency', () => {
    const row = amountRow(12.4, 50, 'USD');
    expect(row.valueText).toBe('25%');
    expect(row.amountText).toBe('$12.40 / $50');
  });

  it('keeps naming the amount in the spoken sentences', () => {
    const row = amountRow(12.4, 50, 'USD');
    expect(row.ariaValueText).toBe('$12.40 / $50 used, $37.60 left');
    expect(row.ariaLabel).toContain('Monthly: $12.40 / $50 used, $37.60 left');
  });

  it('guards a non-positive limit', () => {
    const row = amountRow(5, 0, 'req');
    expect(row.percent).toBeNull();
    expect(row.valueText).toBe('No reading');
    expect(row.amountText).toBe('5 / 0 req');
    expect(row.ariaValueText).toBe('No reading');
  });

  it('clamps over 100', () => {
    expect(amountRow(600, 500, 'req').percent).toBe(100);
  });

  it('leaves amountText null for a percent window and an empty row', () => {
    const percentRow = pools([win({ key: 'five_hour', kind: 'five_hour' })])[0].rows[0];
    expect(percentRow.amountText).toBeNull();
    const missing = pools([], { providerId: 'antigravity' })[0].rows[0];
    expect(missing.state).toBe('placeholder');
    expect(missing.amountText).toBeNull();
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
    ['provider-api', 'Official'],
    ['provider-unofficial', 'Unofficial'],
    ['estimated', 'Estimated'],
    ['stream-event', 'Live'],
    ['error-derived', 'From error'],
  ] as const)('names a deviating %s source in the detail as %s', (source, text) => {
    const row = pools([win({ key: 'weekly', kind: 'weekly', usedSource: source })], {
      cardSource: source === 'provider-api' ? 'estimated' : 'provider-api',
    })[0].rows[0];
    expect(row.badges).toEqual([]);
    expect(row.detail).toContain(text);
  });

  it('names no source in the detail when the row matches the card', () => {
    const row = pools([win({ key: 'weekly', kind: 'weekly' })])[0].rows[0];
    expect(row.badges).toEqual([]);
    expect(row.detail).not.toMatch(/Official|Estimated|Live|Unofficial|From error/);
  });

  // The row prints one badge at most. A stale window with a deviating source
  // used to carry two; its words are in the detail now, so the number beside
  // them stays the loudest thing in the row.
  it('keeps a stale, deviating row badgeless and detailed', () => {
    const row = pools(
      [win({ key: 'weekly', kind: 'weekly', used: { kind: 'percent', percent: 95 }, observedAt: NOW - 20 * MIN, usedSource: 'stream-event' })],
      { cardSource: 'provider-api' },
    )[0].rows[0];
    expect(row.badges).toEqual([]);
    expect(row.detail).toContain('Stale');
    expect(row.detail).toContain('Live');
  });

  it('names a near limit in the detail and leaves the row badgeless', () => {
    const row = pools([
      win({ key: 'weekly', kind: 'weekly', used: { kind: 'percent', percent: 95 } }),
    ])[0].rows[0];
    expect(row.state).toBe('near-limit');
    expect(row.badges).toEqual([]);
    expect(row.detail).toContain('Near limit');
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

// design-spec §2.2: Zone 2 repeats the worst readable row, it never sums,
// averages or invents a figure.
describe('pickPrimaryRow / buildLimitPrimary', () => {
  const pct = (
    kind: 'five_hour' | 'weekly',
    percent: number,
    extra: Partial<PlanLimitWindow> = {},
  ): PlanLimitWindow =>
    win({ key: kind, kind, used: { kind: 'percent', percent }, ...extra });

  // An Antigravity pool window the engine can confirm: without `lastResetAt`
  // an unofficial reading classifies as `not-confirmed` and is never picked.
  const agyPrimaryWindow = (
    group: string,
    kind: 'five_hour' | 'weekly',
    percent: number,
  ): PlanLimitWindow => ({
    ...agyWindow(group, kind, percent),
    lastResetAt: NOW - HOUR,
  });

  const NO_READING = {
    value: '—',
    caption: 'No reading',
    muted: true,
    title: 'No reading',
    ariaText: 'No reading',
  };

  it('repeats the highest readable percent and names its row', () => {
    const result = pools([pct('five_hour', 62), pct('weekly', 41)]);
    expect(pickPrimaryRow(result)?.label).toBe('5 hours');
    expect(buildLimitPrimary(result)).toEqual({
      value: '62%',
      caption: 'used · 5 hours',
      muted: false,
      title: 'used · 5 hours',
      ariaText: '62% used, 5 hours',
    });
  });

  // Review fix: the badge beside the metric describes the pool in use, so
  // the metric has to come from that pool too. A card could otherwise read
  // "100%" beside a badge about a pool the lane is not using.
  it('reads the pool in use, not the worst pool of the card', () => {
    const result = pools(
      [
        agyPrimaryWindow('Claude and GPT models', 'weekly', 100),
        agyPrimaryWindow('Gemini Models', 'weekly', 36),
      ],
      { providerId: 'antigravity', activePoolKey: 'antigravity/gemini' },
    );
    expect(result.find((pool) => pool.active)?.heading).toBe('Gemini Models');
    expect(pickPrimaryRow(result)?.percent).toBe(36);
    expect(buildLimitPrimary(result)?.value).toBe('36%');
    // No pool in use: the worst pool of the card leads, and `limitsHeadline`
    // names that pool in the badge.
    const none = pools(
      [
        agyPrimaryWindow('Claude and GPT models', 'weekly', 100),
        agyPrimaryWindow('Gemini Models', 'weekly', 36),
      ],
      { providerId: 'antigravity' },
    );
    expect(buildLimitPrimary(none)?.value).toBe('100%');
  });

  it('falls back to every pool when the pool in use reads nothing', () => {
    const result = pools(
      [
        agyPrimaryWindow('Claude and GPT models', 'weekly', 100),
        // No `lastResetAt`: an unofficial reading the engine cannot confirm,
        // which the metric never repeats.
        agyWindow('Gemini Models', 'weekly', 36),
      ],
      { providerId: 'antigravity', activePoolKey: 'antigravity/gemini' },
    );
    expect(buildLimitPrimary(result)?.value).toBe('100%');
    // The pool in use states nothing, so the card shows no state badge and
    // the figure cannot contradict one.
    expect(limitsHeadline(result)).toBeNull();
  });

  // Review fix: an exhausted window carries a synthetic 100% fill and no
  // reading. It stands in for the whole card, never for one pool, so it must
  // not hide a measured percentage that another pool reports.
  it('prefers a measured percent of another pool over an exhausted active window', () => {
    const exhausted: PlanLimitWindow = {
      ...agyPrimaryWindow('Claude and GPT models', 'weekly', 100),
      used: undefined,
      exhaustion: { observedAt: NOW - MIN, source: 'stream-event', resetsAt: NOW + HOUR },
    };
    const result = pools(
      [exhausted, agyPrimaryWindow('Gemini Models', 'weekly', 36)],
      { providerId: 'antigravity', activePoolKey: 'antigravity/claude-gpt' },
    );
    expect(result.find((pool) => pool.active)?.heading).toBe('Claude and GPT models');
    expect(pickPrimaryRow(result)?.percent).toBe(36);
    expect(buildLimitPrimary(result)?.value).toBe('36%');
    // The figure comes from Gemini and the badge from the pool in use, so the
    // badge has to name its pool: "36% used · Weekly · Gemini" beside a bare
    // "At limit" leaves the reader with no way to tell which pool is out.
    expect(buildLimitPrimary(result)?.caption).toBe('used · Weekly · Gemini');
    expect(limitsHeadline(result)).toEqual({
      id: 'at-limit',
      text: 'Claude and GPT at limit',
      tone: 'err',
      icon: 'octagon-alert',
      title: 'The Claude and GPT pool reached its limit; other pools are still available.',
    });
  });

  it('leaves the pool out when every pool holds the same state', () => {
    const atLimit = (group: string): PlanLimitWindow => ({
      ...agyPrimaryWindow(group, 'weekly', 100),
      exhaustion: { observedAt: NOW - MIN, source: 'stream-event', resetsAt: NOW + HOUR },
    });
    const result = pools(
      [atLimit('Claude and GPT models'), atLimit('Gemini Models')],
      { providerId: 'antigravity', activePoolKey: 'antigravity/claude-gpt' },
    );
    expect(limitsHeadline(result)?.text).toBe('At limit');
  });

  it('names the pool in use when another pool has no reading', () => {
    const result = pools(
      [
        {
          ...agyPrimaryWindow('Claude and GPT models', 'weekly', 100),
          exhaustion: { observedAt: NOW - MIN, source: 'stream-event', resetsAt: NOW + HOUR },
        },
      ],
      { providerId: 'antigravity', activePoolKey: 'antigravity/claude-gpt' },
    );
    expect(result.find((pool) => pool.heading === 'Gemini Models')?.missing).toBe(true);
    expect(limitsHeadline(result)?.text).toBe('Claude and GPT at limit');
    expect(limitsHeadline(result)?.title).toBe(
      'The Claude and GPT pool reached its limit; other pools have no reading.',
    );
  });

  it('names the pool of an exhausted window when nothing is measured', () => {
    const exhaustedOnly = (group: string): PlanLimitWindow => ({
      ...agyPrimaryWindow(group, 'weekly', 100),
      used: undefined,
      exhaustion: { observedAt: NOW - MIN, source: 'stream-event', resetsAt: NOW + HOUR },
    });
    const result = pools(
      [exhaustedOnly('Claude and GPT models'), exhaustedOnly('Gemini Models')],
      { providerId: 'antigravity', activePoolKey: 'antigravity/gemini' },
    );
    const primary = buildLimitPrimary(result);
    expect(primary?.value).toBe('—');
    // Both pools hold a Weekly window, so the caption has to say which one.
    expect(primary?.caption).toContain('At limit');
    expect(primary?.caption).toContain('Weekly');
    expect(primary?.caption).toMatch(/Gemini/);
  });

  it('returns null only when the card has no window row at all', () => {
    expect(pickPrimaryRow([])).toBeNull();
    expect(buildLimitPrimary([])).toBeNull();
    const empty = pools([]);
    expect(empty.flatMap((pool) => pool.rows)).toEqual([]);
    expect(buildLimitPrimary(empty)).toBeNull();
  });

  describe('excluded states', () => {
    const cases: readonly (readonly [string, Partial<PlanLimitWindow>])[] = [
      ['disabled', { disabled: true }],
      ['usage-unknown', { used: undefined }],
      ['reset-usage-unknown', { resetsAt: NOW - MIN, observedAt: NOW - 5 * MIN }],
      [
        'not-confirmed',
        { usedSource: 'provider-unofficial', resetSource: 'provider-unofficial' },
      ],
    ];

    it.each(cases)('never picks a %s row', (state, overrides) => {
      const result = pools([pct('five_hour', 95, overrides)]);
      expect(result[0].rows[0].state).toBe(state);
      expect(pickPrimaryRow(result)).toBeNull();
      expect(buildLimitPrimary(result)).toEqual(NO_READING);
    });

    it.each(cases)('prefers a readable row over a %s one', (state, overrides) => {
      const result = pools([pct('five_hour', 95, overrides), pct('weekly', 12)]);
      expect(result[0].rows[0].state).toBe(state);
      expect(pickPrimaryRow(result)?.label).toBe('Weekly');
      expect(buildLimitPrimary(result)?.value).toBe('12%');
    });

    it('never picks a placeholder row of a missing pool', () => {
      const result = pools([], { providerId: 'antigravity' });
      expect(result.flatMap((pool) => pool.rows.map((row) => row.state))).toEqual([
        'placeholder',
        'placeholder',
        'placeholder',
        'placeholder',
      ]);
      expect(pickPrimaryRow(result)).toBeNull();
      // The zone stays, with the state instead of a figure.
      expect(buildLimitPrimary(result)).toEqual(NO_READING);
    });
  });

  // An estimated reading is the only state the engine leaves at 100% without
  // calling it a reached limit, so it is what an equal-percent tie needs.
  it('breaks an equal percent by state: at limit first', () => {
    const tied = pools([
      pct('five_hour', 100, { usedSource: 'estimated' }),
      pct('weekly', 60, {
        exhaustion: { observedAt: NOW - MIN, source: 'stream-event', resetsAt: NOW + HOUR },
      }),
    ]);
    expect(tied[0].rows.map((row) => [row.state, row.percent])).toEqual([
      ['estimate-only', 100],
      ['limit-reached', 100],
    ]);
    const picked = pickPrimaryRow(tied);
    expect(picked?.label).toBe('Weekly');
    expect(picked?.state).toBe('limit-reached');
    // The reading of that row stops at 60%, below the limit its provider
    // reports, so the state is the figure. Printing "60%" would head a card
    // that also holds a 100% reading with the lower of the two.
    expect(buildLimitPrimary(tied)?.value).toBe('—');
    expect(buildLimitPrimary(tied)?.caption).toBe('At limit · Weekly');
    // The row itself keeps its own percent, in its value column.
    expect(picked?.valueText).toBe('60%');
    expect(picked?.measuredPercent).toBe(60);
  });

  // The bar of a reached window is full whatever it measured, so the reading
  // lives in `measuredPercent`. Only the reading judges what a window read.
  it('keeps the reading of a reached window apart from its bar', () => {
    const reached = pools([
      pct('weekly', 60, {
        exhaustion: { observedAt: NOW - MIN, source: 'stream-event', resetsAt: NOW + HOUR },
      }),
    ])[0].rows[0];
    expect(reached.state).toBe('limit-reached');
    expect(reached.percent).toBe(100);
    expect(reached.measuredPercent).toBe(60);
  });

  it('prints the figure of a reached window that read the limit itself', () => {
    const reached = pools([
      pct('weekly', 100, {
        exhaustion: { observedAt: NOW - MIN, source: 'stream-event', resetsAt: NOW + HOUR },
      }),
    ]);
    expect(pickPrimaryRow(reached)?.state).toBe('limit-reached');
    expect(buildLimitPrimary(reached)?.value).toBe('100%');
    expect(buildLimitPrimary(reached)?.caption).toBe('used · Weekly');
  });

  it('breaks an equal percent by state: near limit before the rest', () => {
    const tied = pools([
      pct('five_hour', 95, { usedSource: 'estimated' }),
      pct('weekly', 95),
    ]);
    expect(tied[0].rows.map((row) => row.state)).toEqual([
      'estimate-only',
      'near-limit',
    ]);
    expect(pickPrimaryRow(tied)?.label).toBe('Weekly');
  });

  it('breaks a remaining tie by pool order, then row order', () => {
    const sameRow = pools([pct('five_hour', 70), pct('weekly', 70)]);
    expect(pickPrimaryRow(sameRow)?.label).toBe('5 hours');

    const twoPools = pools(
      [
        agyPrimaryWindow('Gemini Models', 'weekly', 70),
        agyPrimaryWindow('Claude and GPT models', 'weekly', 70),
      ],
      { providerId: 'antigravity' },
    );
    expect(twoPools.map((pool) => pool.heading)).toEqual([
      'Gemini Models',
      'Claude and GPT models',
    ]);
    expect(buildLimitPrimary(twoPools)?.caption).toBe('used · Weekly · Gemini');
  });

  it('adds the pool name only when the card shows more than one pool', () => {
    const single = pools([pct('five_hour', 62)]);
    expect(buildLimitPrimary(single)?.caption).toBe('used · 5 hours');

    const twoPools = pools(
      [
        agyPrimaryWindow('Gemini Models', 'five_hour', 32),
        agyPrimaryWindow('Claude and GPT models', 'five_hour', 88),
      ],
      { providerId: 'antigravity' },
    );
    expect(buildLimitPrimary(twoPools)).toEqual({
      value: '88%',
      caption: 'used · 5 hours · Claude and GPT',
      muted: false,
      title: 'used · 5 hours · Claude and GPT',
      ariaText: '88% used, 5 hours, Claude and GPT',
    });
  });

  it('shows the derived percent of an amount window, not its amount', () => {
    const result = pools([
      win({
        key: 'monthly',
        kind: 'monthly',
        label: 'Monthly',
        used: { kind: 'amount', amount: 12.4, limit: 50, unit: 'USD' },
      }),
    ]);
    expect(result[0].rows[0].amountText).toBe('$12.40 / $50');
    expect(buildLimitPrimary(result)).toEqual({
      value: '25%',
      caption: 'used · Monthly',
      muted: false,
      title: 'used · Monthly',
      ariaText: '25% used, Monthly',
    });
  });

  it('mutes an aged reading without changing its figure', () => {
    const result = pools([pct('five_hour', 40, { observedAt: NOW - 20 * MIN })]);
    expect(result[0].rows[0].state).toBe('aged');
    const primary = buildLimitPrimary(result);
    expect(primary?.value).toBe('40%');
    expect(primary?.muted).toBe(true);
  });

  it('names the state when a reached limit has no reading', () => {
    const result = pools([
      pct('five_hour', 0, {
        used: undefined,
        exhaustion: { observedAt: NOW - MIN, source: 'stream-event', resetsAt: NOW + HOUR },
      }),
    ]);
    const row = result[0].rows[0];
    expect(row.state).toBe('limit-reached');
    expect(row.percent).toBe(100);
    expect(row.valueText).toBe('No reading');
    expect(buildLimitPrimary(result)).toEqual({
      value: '—',
      caption: 'At limit · 5 hours',
      muted: true,
      title: 'At limit · 5 hours',
      ariaText: 'At limit, 5 hours',
    });
  });
});
