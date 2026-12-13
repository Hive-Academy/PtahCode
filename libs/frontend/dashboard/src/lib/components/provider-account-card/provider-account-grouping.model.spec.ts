import { groupProviderAccounts } from './provider-account-grouping.model';
import { buildPlanTile } from './plan-tile-view.model';
import {
  ownerFixture,
  windowFixture,
  NOW,
  TIME,
} from './provider-account-test.fixtures';
describe('provider hierarchy', () => {
  it.each([
    ['antigravity-cli', 'antigravity', 'gemini-api'],
    ['openai-codex', 'openai-codex', 'codex-api'],
  ])('keeps %s and its API sibling separate even with a shared owner key', (chat, profile, api) => {
    const cli = ownerFixture({
      owner: { key: 'shared', providerId: profile, identityKind: 'cli-store', label: 'CLI' },
      windows: [windowFixture()],
    });
    const key = ownerFixture({
      owner: { key: 'shared', providerId: api, identityKind: 'credential', label: 'API' },
      windows: [],
    });
    const stale = { ...key, status: 'stale' as const, staleSince: NOW - 1000 };
    const fromChat = groupProviderAccounts([cli, stale, cli], chat, NOW, TIME);
    expect(fromChat.selected.map(row => row.owner)).toEqual([cli]);
    expect(fromChat.other.map(row => row.owner)).toEqual([stale]);
    expect(fromChat.other[0]?.view).toMatchObject({
      statusPill: { text: 'Recorded by Ptah' },
      action: { label: 'Settings', providerId: api },
    });
    const fromApi = groupProviderAccounts([cli, stale, key], api, NOW, TIME);
    expect(fromApi.selected.map(row => row.owner)).toEqual([key]);
    expect(fromApi.other.map(row => row.owner)).toEqual([cli]);
  });

  it('keeps a selected unavailable owner featured when it is the only account', () => {
    const a = ownerFixture({
      owner: {
        key: 'a',
        providerId: 'selected',
        identityKind: 'unknown',
        label: 'Unknown',
      },
      status: 'service-unavailable',
      windows: [],
    });
    const groups = groupProviderAccounts([a, ownerFixture()], 'selected', NOW, TIME);
    expect(groups.selected.map((record) => record.owner.owner.key)).toEqual(['a']);
    expect(groups.selected[0]?.view.identity).toContain('unavailable');
    expect(groups.other).toHaveLength(1);
  });
  it('marks only the account in use as Selected when a provider lists several', () => {
    const stale = ownerFixture({
      owner: { key: 'old', providerId: 'anthropic', identityKind: 'account', label: 'Claude account' },
      status: 'stale',
      staleSince: NOW - 3_600_000,
      unavailableReason: 'no-open-session',
    });
    const current = ownerFixture({
      owner: { ...stale.owner, key: 'current' },
      readAt: NOW - 60_000,
    });
    const groups = groupProviderAccounts([stale, current], 'anthropic', NOW, TIME);
    expect(groups.selected.map((record) => record.owner.owner.key)).toEqual(['current']);
    expect([...groups.other, ...groups.withoutReadings].map((record) => record.owner.owner.key)).toEqual(['old']);
    expect(groups.other.concat(groups.withoutReadings).every((record) => !record.isSelectedProvider)).toBe(true);
  });
  it('prefers the newest reading, then snapshot order, among current accounts', () => {
    const owner = (key: string, readAt?: number) =>
      ownerFixture({ owner: { key, providerId: 'anthropic', identityKind: 'account', label: 'Account' }, readAt });
    expect(
      groupProviderAccounts([owner('a', NOW - 9000), owner('b', NOW - 1000)], 'anthropic', NOW, TIME)
        .selected.map((record) => record.owner.owner.key),
    ).toEqual(['b']);
    expect(
      groupProviderAccounts([owner('a'), owner('b')], 'anthropic', NOW, TIME)
        .selected.map((record) => record.owner.owner.key),
    ).toEqual(['a']);
  });
  // grok-cli and opencode-cli are reserved provider-session ids with no
  // registry entry yet, so only antigravity-cli is a live chat provider here.
  it.each([
    ['antigravity-cli', 'antigravity'],
  ])('selects the %s chat provider by its plan owner id %s', (chatProviderId, ownerProviderId) => {
    const owner = ownerFixture({
      owner: { key: `${ownerProviderId}#cli-store:x`, providerId: ownerProviderId,
        identityKind: 'cli-store', label: 'Account' },
      status: 'service-unavailable',
      windows: [],
    });
    const groups = groupProviderAccounts([owner, ownerFixture()], chatProviderId, NOW, TIME);
    expect(groups.selected.map((record) => record.owner.owner.key)).toEqual([owner.owner.key]);
    expect(groups.selected[0]?.groupingReason).toBe('Selected for chat');
  });
  it.each(['anthropic', 'claude-cli'])(
    'selects the anthropic quota owner for the %s chat connection',
    (chatProviderId) => {
      const groups = groupProviderAccounts([ownerFixture()], chatProviderId, NOW, TIME);
      expect(groups.selected.map((record) => record.owner.owner.key)).toEqual(['account-one']);
    },
  );
  it('does not fabricate an owner for an unmatched selection', () => {
    expect(
      groupProviderAccounts([ownerFixture()], 'missing', NOW, TIME).selected,
    ).toEqual([]);
  });
  it('keeps accounting and active evidence without windows visible', () => {
    const activity = ownerFixture({
      windows: [],
      localUsage: {
        kind: 'local-usage',
        label: 'Activity',
        tokens: 40,
        estimatedCostUsd: 2,
        source: 'local-cli',
        observedAt: NOW,
      },
    });
    const hit = ownerFixture({
      owner: { ...activity.owner, key: 'hit' },
      windows: [],
      ownerEvidence: [
        { observedAt: NOW, source: 'error-derived', resetsAt: NOW + 60000 },
      ],
    });
    const groups = groupProviderAccounts([activity, hit], 'missing', NOW, TIME);
    expect(groups.other).toHaveLength(2);
    expect(groups.other[0]?.view.accounting.map((item) => item.kind)).toEqual([
      'tokens',
      'cost',
    ]);
  });
  it('keeps daily activity with no lifetime figure visible', () => {
    const reading = ownerFixture({
      windows: [],
      activity: { dailyUsage: [{ startDate: '2026-11-18', tokens: '1200' }] },
    });
    const groups = groupProviderAccounts([reading], 'missing', NOW, TIME);
    expect(groups.other[0]?.view.accounting[0]?.kind).toBe('activity');
  });
  it('retains missing source and observation age explicitly and partial data', () => {
    const view = buildPlanTile(
      ownerFixture({
        status: 'service-unavailable',
        statusReason: 'cli-backoff',
      }),
      NOW,
      TIME,
    );
    expect(view.provenance).toEqual([
      'Source unknown',
      'Observation time unknown',
    ]);
    expect(view.primaryWindow).not.toBeNull();
    expect(view.statusNotice).toContain('paused');
  });
  it('never falls back to a window without a comparable future reset', () => {
    const view = buildPlanTile(
      ownerFixture({ windows: [windowFixture({ resetsAt: undefined })] }),
      NOW,
      TIME,
    );
    expect(view.primaryWindow).toBeNull();
    expect(view.primaryWindow).toBeNull();
    expect(view.secondaryWindows).toHaveLength(1);
  });
  it('selects by normalized allowance saturation, then reset, then stable key', () => {
    const windows = [
      windowFixture({
        key: 'other:z',
        label: 'Amount',
        used: { kind: 'amount', amount: 120, limit: 500, unit: 'requests' },
      }),
      windowFixture({ key: 'other:b', used: { kind: 'percent', percent: 24 } }),
      windowFixture({ key: 'other:a', used: { kind: 'percent', percent: 24 } }),
    ];
    const view = buildPlanTile(ownerFixture({ windows }), NOW, TIME);
    expect(view.primaryWindow?.key).toBe('other:a');
    expect(
      view.secondaryWindows.find((window) => window.key === 'other:z')
        ?.valueText,
    ).toContain('120 of 500 requests');
  });
  it('keeps balance units separate from timed windows and activity', () => {
    const view = buildPlanTile(
      ownerFixture({
        credits: { hasCredits: true, unlimited: false, balance: '12 widgets' },
        localUsage: {
          kind: 'local-usage',
          label: 'Requests',
          tokens: 0,
          estimatedCostUsd: 0,
          requests: 185,
          source: 'provider-api',
          observedAt: NOW,
          range: 'reported week',
        },
      }),
      NOW,
      TIME,
    );
    expect(view.accounting[0]?.valueText).toBe('12 widgets');
    expect(view.accounting.map((item) => item.kind)).toEqual([
      'balance',
      'requests',
    ]);
    expect(view.accounting[1]?.provenance).toContain('reported week');
  });
  it('keeps all per-model request counts for the detail disclosure', () => {
    const models = Array.from({ length: 8 }, (_, index) => ({
      model: `model-${index}`,
      requests: index + 1,
    }));
    const view = buildPlanTile(
      ownerFixture({
        localUsage: {
          kind: 'local-usage',
          label: 'Requests',
          source: 'provider-api',
          requests: 36,
          tokens: 0,
          estimatedCostUsd: 0,
          observedAt: NOW,
          models,
        },
      }),
      NOW,
      TIME,
    );
    expect(view.modelUsage).toEqual(models);
  });
  it('preserves expired reset unknown state and over-100 source readings', () => {
    const expired = buildPlanTile(
      ownerFixture({
        windows: [
          windowFixture({ resetsAt: NOW - 1000, observedAt: NOW - 60000 }),
        ],
      }),
      NOW,
      TIME,
    );
    expect(expired.primaryWindow).toBeNull();
    expect(expired.secondaryWindows[0]?.percent).toBeNull();
    expect(expired.secondaryWindows[0]?.valueText).toBe('Usage unknown');
    const exceeded = buildPlanTile(
      ownerFixture({
        windows: [windowFixture({ used: { kind: 'percent', percent: 120 } })],
      }),
      NOW,
      TIME,
    );
    expect(exceeded.primaryWindow?.percent).toBe(120);
    expect(exceeded.primaryWindow?.valueText).toContain('120%');
  });
});

it.each([0, -1, Number.NaN])('retains finite source amounts with denominator %s in other accounts', (limit) => {
  const owner = ownerFixture({ windows: [windowFixture({ used: { kind: 'amount', amount: 120, limit, unit: 'requests' } })] });
  const view = buildPlanTile(owner, NOW, TIME);
  expect(view.primaryWindow).toBeNull();
  expect(view.secondaryWindows[0]).toMatchObject({ valueText: '120 requests used', allowanceText: 'Allowance unknown', percent: null });
  const groups = groupProviderAccounts([owner], 'unmatched', NOW, TIME);
  expect(groups.other).toHaveLength(1);
  const reset = buildPlanTile({ ...owner, windows: [windowFixture({ used: { kind: 'amount', amount: 120, limit, unit: 'requests' }, resetsAt: NOW - 1000, observedAt: NOW - 60000 })] }, NOW, TIME);
  expect(reset.secondaryWindows[0]).toMatchObject({ valueText: 'Usage unknown', allowanceText: null, percent: null });
});
