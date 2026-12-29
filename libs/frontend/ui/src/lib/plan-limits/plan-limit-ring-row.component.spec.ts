import { TestBed } from '@angular/core/testing';
import { buildLimitPools, type LimitRowVm, type PlanLimitWindow } from '@ptah-extension/shared';
import { PlanLimitRingRowComponent } from './plan-limit-ring-row.component';

const now = Date.UTC(2026, 11, 5, 15);
const hour = 3_600_000;

function reading(overrides: Partial<PlanLimitWindow> = {}): LimitRowVm {
  return buildLimitPools({
    now,
    time: { timeZone: 'UTC', zoneNameLocale: 'en-GB' },
    providerId: 'claude',
    status: 'available',
    density: 'comfortable',
    history: new Map([['|weekly', [8, 17, 32]]]),
    windows: [{
      label: 'Weekly',
      key: 'weekly',
      kind: 'weekly',
      used: { kind: 'percent', percent: 32 },
      usedSource: 'provider-api',
      observedAt: now - 60_000,
      ...overrides,
    }],
  })[0].readableRows[0];
}

function render(row: LimitRowVm) {
  const fixture = TestBed.createComponent(PlanLimitRingRowComponent);
  fixture.componentRef.setInput('row', row);
  fixture.detectChanges();
  const el: HTMLElement = fixture.nativeElement;
  return { fixture, el, meter: el.querySelector('[role="meter"]') };
}

describe('PlanLimitRingRowComponent', () => {
  it('names the reset control even without either reset field and discloses this window’s history', () => {
    const row = reading();
    expect(row.resetRelative).toBeNull();
    expect(row.resetSpan).toBeNull();
    const { fixture, el, meter } = render(row);
    expect(meter?.getAttribute('aria-label')).toBe(row.ariaLabel);
    expect(meter?.textContent?.trim()).toBe('32%');
    expect(el.textContent).not.toContain('Estimated usage');
    const button = el.querySelector('button');
    if (!button) throw new Error('Missing ring disclosure button');
    expect(button.type).toBe('button');
    expect(button.getAttribute('aria-label')).toBe('Reset time unknown, Weekly');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(el.querySelector('ptah-sparkline')).toBeNull();
    button.click();
    fixture.detectChanges();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const details = document.getElementById(button.getAttribute('aria-controls') ?? '');
    expect(details?.textContent).toContain(row.detail);
    expect(details?.querySelector('ptah-sparkline svg')?.getAttribute('aria-label')).toContain('Weekly usage trend');
    button.click();
    fixture.detectChanges();
    expect(button.hasAttribute('aria-controls')).toBe(false);
    expect(el.contains(details)).toBe(false);
  });

  it.each([true, false])('fills a confirmed hit like the bar (measured = %s)', measured => {
    const row = reading({
      used: measured ? { kind: 'percent', percent: 60 } : undefined,
      usedSource: measured ? 'estimated' : 'provider-api',
      exhaustion: { source: 'stream-event', observedAt: now, resetsAt: now + hour },
    });
    const { meter, el } = render(row);
    expect(row.measuredPercent).toBe(measured ? 60 : null);
    expect(row.percent).toBe(100);
    expect(meter?.getAttribute('aria-valuenow')).toBe('100');
    expect(meter?.textContent?.trim()).toBe('100%');
    expect(meter?.getAttribute('aria-valuetext')).toBe('100% · At limit');
    expect(meter?.getAttribute('aria-label')).not.toContain('60%');
    expect(el.textContent).not.toContain('Estimated usage');
    expect(el.querySelector('[data-badge="at-limit"]')?.textContent).toContain('At limit');
  });

  // code-logic-review.md finding 4: `stale` is checked before tone, so the
  // stale cue survives even on a row that is also near its limit.
  it('never labels a stale but undimmed reading OK, and keeps the stale cue over a warn tone', () => {
    const row = reading();
    expect(row.stale).toBe(false);
    expect(render(row).el.textContent).toContain('OK');
    const stale = { ...row, stale: true, dimmed: false };
    const { el } = render(stale);
    expect(el.textContent).toContain('Stale');
    expect(el.textContent).not.toContain('OK');
    const staleWarn = render({ ...stale, tone: 'warn' }).el.textContent;
    expect(staleWarn).toContain('Stale');
    expect(staleWarn).not.toContain('Near limit');
  });

  // code-logic-review.md finding 4: an `err` tone with no row badge (for
  // example an estimate at 100%) still gets a word, never a bare red ring.
  it('labels an err tone with no row badge instead of leaving the ring wordless', () => {
    const row = reading();
    const el = render({ ...row, tone: 'err', badges: [], stale: false }).el;
    expect(el.textContent).toContain('At limit');
  });

  it("shows the estimated cue and names it in the ring's accessible name while collapsed", () => {
    const row = reading({ usedSource: 'estimated' });
    expect(row.stripes).toBe(true);
    const { fixture, el, meter } = render(row);
    const button = el.querySelector('button');
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    expect(el.textContent).toContain('Estimated usage');
    expect(meter?.getAttribute('aria-label')).toContain('Estimated reading.');
    if (button) {
      button.click();
      fixture.detectChanges();
      expect(el.textContent?.match(/Estimated usage/g)).toHaveLength(1);
    }
  });

  // PtahCode review: a confirmed exhaustion with no usage value can still
  // carry a stale `usedSource: 'estimated'` on the window (`row.stripes`
  // true), but there is nothing to call an estimate of — the ring must not
  // show "Estimated usage" next to the confirmed 100% fill.
  it('never calls a confirmed exhaustion without a reading an estimate', () => {
    const row = reading({
      used: undefined,
      usedSource: 'estimated',
      exhaustion: { source: 'stream-event', observedAt: now, resetsAt: now + hour },
    });
    expect(row.stripes).toBe(true);
    expect(row.measuredPercent).toBeNull();
    const { el, meter } = render(row);
    expect(meter?.textContent?.trim()).toBe('100%');
    expect(el.textContent).not.toContain('Estimated usage');
    expect(meter?.getAttribute('aria-label')).not.toContain('Estimated reading.');
  });
});
