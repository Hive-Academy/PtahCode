import { TestBed } from '@angular/core/testing';
import { buildLimitPools } from '@ptah-extension/shared';
import { PlanLimitRowComponent } from './plan-limit-row.component';

async function renderDenseRow(usedSource: 'estimated' | 'provider-api') {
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
  fixture.componentRef.setInput('density', 'dense');
  fixture.componentRef.setInput('adjacentStatus', true);
  fixture.autoDetectChanges();
  await fixture.whenStable();
  const el: HTMLElement = fixture.nativeElement;
  return el.querySelector('.plan-limit-status');
}

describe('PlanLimitRowComponent dense status', () => {
  it('labels an estimate without showing OK', async () => {
    const status = await renderDenseRow('estimated');
    expect(status?.textContent).toContain('Estimated usage');
    expect(status?.querySelector('ptah-plan-limit-badge')).toBeNull();
  });

  it('keeps OK for a confirmed healthy reading', async () => {
    const status = await renderDenseRow('provider-api');
    expect(status?.querySelector('ptah-plan-limit-badge')?.textContent).toContain('OK');
    expect(status?.textContent).not.toContain('Estimated usage');
  });
});
