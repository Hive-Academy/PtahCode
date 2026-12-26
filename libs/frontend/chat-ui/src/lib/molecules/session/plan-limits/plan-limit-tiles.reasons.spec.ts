import {
  NO_OPEN_SESSION_LABEL,
  PLAN_LIMIT_REASON_LABELS,
  type PlanLimitOwnerSnapshot,
} from '@ptah-extension/shared';
import { buildStatsLimitViewModel } from './stats-limit-view-model';
import { inspectorLimitProvider } from './inspector-limit-presentation';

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

describe('API session Dials', () => {
  function sessionProvider(overrides: Partial<PlanLimitOwnerSnapshot>) {
    const snapshot: PlanLimitOwnerSnapshot = {
      ...account('api', false),
      owner: { key: 'api', providerId: 'codex-api', identityKind: 'credential', label: 'API' },
      windows: [],
      ...overrides,
    };
    const vm = buildStatsLimitViewModel({
      sessionId: 'test', sessionOwnerKey: snapshot.owner.key, sessionModelScope: null,
      owners: [snapshot], now: NOW, time: { timeZone: 'UTC', zoneNameLocale: 'en-GB' },
      laneRuns: [],
    });
    if (!vm.sessionProviderCard) throw new Error('Expected session card');
    return {
      id: 'session-provider', label: 'API', ownerState: 'single' as const, message: '',
      windows: vm.planTiles, ownerDetails: [], card: vm.sessionProviderCard,
    };
  }

  function dial(overrides: Partial<PlanLimitOwnerSnapshot>) {
    return inspectorLimitProvider(sessionProvider(overrides));
  }

  function spend(pricedEvents: number, unpricedEvents = 0): NonNullable<PlanLimitOwnerSnapshot['apiKeyUsage']> {
    const period = {
      startAt: NOW - MIN, endAt: NOW, pricedEvents, unpricedEvents,
      knownCostMicroUsd: pricedEvents * 1_234_000, inputTokens: 1, outputTokens: 1,
      cacheReadTokens: 0, cacheCreationTokens: 0,
    };
    return {
      kind: 'api-spend', availability: 'available', revision: 1, asOf: NOW,
      periods: { today: period, '7d': period, '30d': period }, cumulative: period,
      coverage: 'complete', budget: null, creditEvidence: [],
    };
  }

  it.each([[1, 0, '$1.23'], [1, 1, '≥ $1.23'], [0, 1, 'Not priced']] as const)(
    'shows recorded spend for %i priced and %i unpriced requests', (priced, unpriced, value) => {
      const model = dial({ apiKeyUsage: spend(priced, unpriced) });
      expect(model.extraTiles).toMatchObject([{ label: 'Spend', value }]);
      expect(model.extraTiles[0].detailLines).toHaveLength(3);
      expect(model.cells).toEqual([]);
      expect(model.reason).toBeNull();
    },
  );

  it('keeps spend out of the notice between an active hit and cooldown', () => {
    const provider = sessionProvider({
      apiKeyUsage: spend(1),
      ownerEvidence: [{ source: 'stream-event', observedAt: NOW - MIN, resetsAt: NOW + 5 * MIN }],
      cooldown: { observedAt: NOW - MIN, until: NOW + 14 * MIN },
    });
    const model = inspectorLimitProvider(provider);
    expect(model.extraTiles).toMatchObject([{ label: 'Spend', value: '$1.23' }]);
    expect(provider.card.notice).toContain('Limit hit');
    expect(provider.card.notice).toContain('Cooldown: until today 12:14 UTC');
    expect(provider.card.notice).not.toMatch(/spend|\$1\.23/i);
    expect(model.reason).toBe(provider.card.notice);
    expect(model.reason).not.toContain('. .');
  });

  it('requires real spend evidence and no plan windows', () => {
    expect(dial({ apiKeyUsage: spend(0) }).extraTiles).toEqual([]);
    expect(dial({ apiKeyUsage: spend(1), windows: account('api', true).windows }).extraTiles).toEqual([]);
    expect(dial({ apiKeyUsage: spend(1), status: 'stale' }).extraTiles).toEqual([]);
  });

  it('uses the missing key reason alone, ahead of the route failure', () => {
    const failure = { status: 'service-unavailable', unavailableReason: 'no-open-session' } as const;
    expect(dial({ ...failure, unknownReason: 'missing-api-key' }).reason)
      .toBe('API key missing. Add it in Settings.');
    expect(dial(failure).reason).toBe(NO_OPEN_SESSION_LABEL);
  });
});

describe('historical Claude readings', () => {
  it.each(['cli-timeout', 'account-unverified', 'usage-budget-exhausted'] as const)(
    'shows %s with the previous observation after reset', statusReason => {
      const status = statusReason === 'usage-budget-exhausted' ? 'service-unavailable' : 'stale';
      const row = model({ status, statusReason }).providerLimits[0];
      const card = row.card;
      const label = PLAN_LIMIT_REASON_LABELS[statusReason];
      if (status === 'stale') {
        // The dense card keeps both the stale timing and its cause.
        expect(card?.notice).toBe(`Stale: cached data · refresh failed. ${label}`);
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

describe('paid overage on the window detail', () => {
  function overageOwner(overageAllowed: boolean): PlanLimitOwnerSnapshot {
    return {
      owner: { key: 'grok:cli', providerId: 'grok', identityKind: 'account', label: 'Grok CLI' },
      status: 'available',
      windowSetEstablished: true,
      ownerEvidence: [],
      windows: [{
        key: 'weekly', kind: 'weekly', label: 'Weekly', durationMins: 10_080,
        used: { kind: 'percent', percent: 130 }, usedSource: 'provider-api',
        usedObservedAt: NOW - MIN, observedAt: NOW - MIN,
        resetsAt: NOW + 1440 * MIN, resetSource: 'provider-api',
        ...(overageAllowed && { overageAllowed: true }),
      }],
    };
  }

  function weeklyDetail(overageAllowed: boolean) {
    const vm = buildStatsLimitViewModel({
      sessionId: 'test', sessionOwnerKey: 'grok:cli', sessionModelScope: null,
      owners: [overageOwner(overageAllowed)], now: NOW,
      time: { timeZone: 'UTC', zoneNameLocale: 'en-GB' }, laneRuns: [],
    });
    return vm.planTiles.find((tile) => tile.kind === 'window')?.window;
  }

  it('carries the real percent and the overage flag through to the window detail', () => {
    expect(weeklyDetail(true)).toMatchObject({ percent: 130, overageAllowed: true });
  });

  it('leaves the overage flag unset when the window does not allow overage', () => {
    const detail = weeklyDetail(false);
    expect(detail?.percent).toBe(130);
    expect(detail?.overageAllowed).toBeUndefined();
  });
});
