import {
  NO_OPEN_SESSION_LABEL,
  PLAN_LIMIT_REASON_LABELS,
  type PlanLimitOwnerSnapshot,
} from '@ptah-extension/shared';
import { buildStatsLimitViewModel } from './stats-limit-view-model';

const NOW = Date.UTC(2026, 9, 5, 12);
const MIN = 60_000;

function account(key: string, weekly: boolean): PlanLimitOwnerSnapshot {
  const kind = weekly ? 'weekly' : 'five_hour';
  return {
    owner: { key, providerId: 'anthropic', identityKind: 'account', label: 'Claude account' },
    status: 'available',
    windowSetEstablished: true,
    ownerEvidence: [],
    windows: [{
      key: kind, kind, label: weekly ? 'Weekly' : '5-hour',
      used: { kind: 'percent', percent: 36 }, usedSource: 'provider-api',
      observedAt: NOW - (weekly ? 1 : 49) * MIN,
      resetsAt: NOW + (weekly ? 1440 : -10) * MIN, resetSource: 'provider-api',
    }],
  };
}

function model(failure: Partial<PlanLimitOwnerSnapshot>) {
  const a = account('owner-a', true);
  const b = { ...account('owner-b', false), ...failure };
  return buildStatsLimitViewModel({
    sessionId: 'test', sessionOwnerKey: a.owner.key, sessionModelScope: null,
    owners: [a, b], now: NOW, time: { timeZone: 'UTC', zoneNameLocale: 'en-GB' },
    laneRuns: [{
      runId: 'run-b', cli: 'ptah-cli', cliLabel: 'Claude', quotaOwner: b.owner,
      status: 'completed', restored: false, startedAt: NOW - MIN,
      model: 'sonnet', modelScope: null, usageTotals: null,
    }],
  });
}

describe('historical Claude readings', () => {
  it.each(['cli-timeout', 'account-unverified', 'usage-budget-exhausted'] as const)(
    'shows %s with the previous observation after reset', statusReason => {
      const status = statusReason === 'usage-budget-exhausted' ? 'service-unavailable' : 'stale';
      const row = model({ status, statusReason }).providerLimits[0];
      const card = row.card;
      const label = PLAN_LIMIT_REASON_LABELS[statusReason];
      if (status === 'stale') {
        // Cached data keeps its own stale notice, which carries the status and
        // the refresh-failure time. The cause stays on the tile beside it.
        expect(card?.notice).toBe('Stale: cached data · refresh failed');
        expect(row.windows.flatMap(tile => tile.detailLines)).toContain(`Cause: ${label}.`);
      } else {
        expect(card?.notice).toBe(label);
      }
      expect(card?.updatedText).toBe('Previous reading 49m ago');
      expect(card?.pools[0].rows[0]).toMatchObject({ valueText: 'No reading', percent: null });
    },
  );

  it('explains historical evidence without an open session', () => {
    const vm = model({ status: 'service-unavailable', unavailableReason: 'no-open-session' });
    expect(vm.providerLimits[0].card?.notice).toBe(NO_OPEN_SESSION_LABEL);
    expect(vm.providerLimits[0].card?.updatedText).toBe('Previous reading 49m ago');
  });

  it('shows last-known windows without an unavailable tile in the session summary', () => {
    const previous = {
      ...account('owner-a', true),
      status: 'service-unavailable' as const,
      unavailableReason: 'no-open-session' as const,
    };
    const vm = buildStatsLimitViewModel({
      sessionId: 'test', sessionOwnerKey: previous.owner.key, sessionModelScope: null,
      owners: [previous], laneRuns: [], now: NOW, time: { timeZone: 'UTC', zoneNameLocale: 'en-GB' },
    });
    expect(vm.planTiles.map(tile => tile.kind)).toEqual(['window']);
    expect(vm.sessionProviderCard?.notice).toBe(NO_OPEN_SESSION_LABEL);
  });

  it('keeps the healthy weekly reading independent', () => {
    const card = model({ status: 'stale', statusReason: 'cli-timeout' }).sessionProviderCard;
    expect(card?.pools[0].rows[0].valueText).toBe('36%');
    expect(card?.updatedText).toBe('Updated 1m ago');
    expect(card?.notice).toBeNull();
  });
});
