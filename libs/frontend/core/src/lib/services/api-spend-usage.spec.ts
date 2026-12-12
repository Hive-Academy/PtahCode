import type { ApiLaneSpend, LaneSpendPeriod } from '@ptah-extension/shared';
import { readApiSpend } from './api-spend-usage';

const NOW = Date.UTC(2026, 9, 29, 12);
const TIME = { timeZone: 'UTC', zoneNameLocale: 'en-GB' };

const period = (patch: Partial<LaneSpendPeriod> = {}): LaneSpendPeriod => ({
  startAt: 0,
  endAt: NOW,
  knownCostMicroUsd: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  pricedEvents: 0,
  unpricedEvents: 0,
  ...patch,
});
const used = period({ pricedEvents: 2, knownCostMicroUsd: 1_500_000 });
const empty = { today: period(), '7d': period(), '30d': period() };

const spend = (patch: Partial<ApiLaneSpend> = {}): ApiLaneSpend => ({
  kind: 'api-spend',
  availability: 'available',
  revision: 1,
  asOf: NOW,
  periods: empty,
  cumulative: period(),
  coverage: 'complete',
  budget: null,
  creditEvidence: [],
  ...patch,
});

describe('readApiSpend', () => {
  it('counts cumulative events as recorded when the periods are empty', () => {
    const view = readApiSpend(spend({ cumulative: used }), NOW, TIME, true);
    expect(view.state).toBe('spend');
    if (view.state !== 'spend') return;
    expect(view.rows.map((row) => row.cost)).toEqual(['—', '—', '—']);
  });

  it('reads cumulative events with null periods as unavailable for a connection', () => {
    const record = spend({ periods: null, cumulative: used });
    expect(readApiSpend(record, NOW, TIME, true).state).toBe('unavailable');
    expect(readApiSpend(record, NOW, TIME, false).state).toBe('no-spend');
  });

  it('anchors "no spend" to a reset start, otherwise "yet"', () => {
    expect(readApiSpend(spend(), NOW, TIME, true)).toEqual({
      state: 'no-spend',
      since: ' yet',
    });
    const reset = spend({ cumulative: period({ startAt: NOW }) });
    const view = readApiSpend(reset, NOW, TIME, true);
    expect(view.state === 'no-spend' && view.since).toContain('since today');
  });

  it('keeps a missing record distinct from a confirmed zero', () => {
    expect(readApiSpend(undefined, NOW, TIME, true).state).toBe('unavailable');
    expect(
      readApiSpend(spend({ availability: 'unavailable' }), NOW, TIME, true)
        .state,
    ).toBe('unavailable');
  });
});
