import type { PlanLimitOwnerSnapshot } from '@ptah-extension/shared';
import { accountingViews } from './plan-accounting.model';

const NOW = Date.UTC(2026, 10, 30, 12);
const BASE_OWNER: PlanLimitOwnerSnapshot = {
  owner: { key: 'provider#account:hash', providerId: 'provider', identityKind: 'account', label: 'Account' },
  status: 'available',
  windowSetEstablished: true,
  windows: [],
  ownerEvidence: [],
};

describe('accountingViews', () => {
  it('rounds a fractional allowance percentage', () => {
    const views = accountingViews({
      ...BASE_OWNER,
      allowances: [{
        bucketId: 'plan',
        label: 'Plan',
        individual: { used: '25', limit: '100', remainingPercent: 54.459999999999994 },
      }],
    }, NOW, { timeZone: 'UTC' });

    expect(views.find(view => view.key === 'plan:allowance')?.valueText)
      .toBe('25 of 100 · 45.54% of allowance used');
  });

  it('clamps a remaining percentage above 100 to zero used', () => {
    const views = accountingViews({
      ...BASE_OWNER,
      allowances: [{
        bucketId: 'plan',
        label: 'Plan',
        individual: { used: '0', limit: '100', remainingPercent: 140 },
      }],
    }, NOW, { timeZone: 'UTC' });

    expect(views.find(view => view.key === 'plan:allowance')?.valueText)
      .toBe('0 of 100 · 0% of allowance used');
  });

  it('rounds local token and cost figures', () => {
    const views = accountingViews({
      ...BASE_OWNER,
      localUsage: {
        kind: 'local-usage',
        label: 'Local usage',
        tokens: 1234,
        estimatedCostUsd: 45.540000000000006,
        observedAt: NOW,
        source: 'local-cli',
        models: [],
      },
    }, NOW, { timeZone: 'UTC' });

    expect(views.find(view => view.key === 'tokens')?.valueText).toBe('1,234 tokens');
    expect(views.find(view => view.key === 'cost')?.valueText).toBe('$45.54 USD');
  });
});
