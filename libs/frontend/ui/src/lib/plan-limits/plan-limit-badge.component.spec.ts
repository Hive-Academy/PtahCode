import { buildLimitPools, healthyBadge } from '@ptah-extension/shared';
import { statusBadgeFor } from './plan-limit-badge.component';

function reading(usedSource: 'estimated' | 'provider-api', percent: number) {
  const now = Date.UTC(2026, 11, 5);
  return buildLimitPools({
    now,
    time: { timeZone: 'UTC', zoneNameLocale: 'en-GB' },
    providerId: 'claude',
    status: 'available',
    density: 'dense',
    windows: [{
      key: 'weekly',
      label: 'Weekly',
      kind: 'weekly',
      used: { kind: 'percent', percent },
      usedSource,
      observedAt: now,
    }],
  })[0].readableRows[0];
}

describe('statusBadgeFor', () => {
  it('withholds OK for an estimated reading below the warning threshold', () => {
    const row = reading('estimated', 32);
    expect(row).toMatchObject({ tone: 'ok', stripes: true });
    expect(statusBadgeFor(row)).toBeNull();
  });

  it('keeps OK for a confirmed healthy reading', () => {
    expect(statusBadgeFor(reading('provider-api', 32))).toEqual(healthyBadge());
  });

  it('keeps the estimated at-limit warning at 100%', () => {
    const row = reading('estimated', 100);
    expect(row).toMatchObject({ tone: 'err', stripes: true });
    expect(statusBadgeFor(row)).toMatchObject({
      text: 'At limit',
      title: expect.stringContaining('(estimated)'),
    });
  });
});
