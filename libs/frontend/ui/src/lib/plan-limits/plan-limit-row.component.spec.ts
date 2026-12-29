import { TestBed } from '@angular/core/testing';
import { buildLimitPools } from '@ptah-extension/shared';
import { PlanLimitRowComponent } from './plan-limit-row.component';

async function renderRow(usedSource: 'estimated' | 'provider-api', density: 'dense' | 'comfortable') {
  const now = Date.UTC(2026, 11, 5);
  const row = buildLimitPools({
    now,
    time: { timeZone: 'UTC', zoneNameLocale: 'en-GB' },
    providerId: 'claude',
    status: 'available',
    density: 'dense',
    windows: [{
      key: 'weekly',
      label: 'Weekly',
      kind: 'weekly',
      used: { kind: 'percent', percent: 32 },
      usedSource,
      observedAt: now,
    }],
  })[0].readableRows[0];
  const fixture = TestBed.createComponent(PlanLimitRowComponent);
  fixture.componentRef.setInput('row', row);
  fixture.componentRef.setInput('density', density);
  fixture.componentRef.setInput('adjacentStatus', true);
  fixture.autoDetectChanges();
  await fixture.whenStable();
  const el: HTMLElement = fixture.nativeElement;
  return el.querySelector('.plan-limit-status');
}

describe('PlanLimitRowComponent adjacent status', () => {
  it.each(['dense', 'comfortable'] as const)('labels an estimate without showing OK at %s density', async density => {
    const status = await renderRow('estimated', density);
    expect(status?.textContent).toContain('Estimated usage');
    expect(status?.querySelector('ptah-plan-limit-badge')).toBeNull();
  });

  it('keeps OK for a confirmed healthy reading', async () => {
    const status = await renderRow('provider-api', 'dense');
    expect(status?.querySelector('ptah-plan-limit-badge')?.textContent).toContain('OK');
    expect(status?.textContent).not.toContain('Estimated usage');
  });
});
