import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  buildLimitPrimary,
  buildLimitPools,
  type LimitBadgeVm,
  type PlanLimitPrimaryVm,
  type PlanLimitWindow,
} from '@ptah-extension/shared';
import { PlanLimitMetricComponent } from './plan-limit-metric.component';

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 11, 5, 15, 0);
const TIME = { timeZone: 'UTC', zoneNameLocale: 'en-GB' };

const STATUS: LimitBadgeVm = {
  id: 'near-limit',
  text: 'Near limit',
  tone: 'warn',
  icon: 'triangle-alert',
  title: '96% used.',
};

function render<T>(type: Type<T>, inputs: Record<string, unknown>): HTMLElement {
  const fixture = TestBed.createComponent(type);
  for (const [key, value] of Object.entries(inputs)) fixture.componentRef.setInput(key, value);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

const value = (el: HTMLElement) => el.querySelector('[data-testid="plan-limit-primary-value"]');
const caption = (el: HTMLElement) => el.querySelector('[data-testid="plan-limit-primary-caption"]');

function primaryVm(overrides: Partial<PlanLimitPrimaryVm> = {}): PlanLimitPrimaryVm {
  return {
    value: '96%',
    caption: 'used · 5 hours',
    muted: false,
    title: 'used · 5 hours',
    ariaText: '96% used, 5 hours',
    ...overrides,
  };
}

describe('PlanLimitMetricComponent', () => {
  it('renders the number, the caption and the status badge', () => {
    const el = render(PlanLimitMetricComponent, { primary: primaryVm(), status: STATUS });
    expect(text(value(el))).toBe('96%');
    expect(text(caption(el))).toBe('used · 5 hours');
    const badge = el.querySelector('[data-testid="plan-limit-status"]');
    expect(text(badge)).toContain('Near limit');
    expect(badge?.querySelector('[data-badge="near-limit"]')).not.toBeNull();
  });

  // design-spec §2.2: the number is the only text-2xl of the family and the
  // caption wraps (never mid-word truncated) with its full text in `title`.
  it('uses the §2.2 classes and keeps the full caption in the title', () => {
    const el = render(PlanLimitMetricComponent, {
      primary: primaryVm({
        caption: 'used · 5 hours · Claude and GPT',
        title: 'used · 5 hours · Claude and GPT',
      }),
      status: STATUS,
    });
    for (const cls of ['text-2xl', 'font-semibold', 'leading-8', 'tabular-nums', 'text-base-content']) {
      expect(value(el)?.classList).toContain(cls);
    }
    for (const cls of ['break-words', 'text-xs', 'font-normal', 'text-base-content-muted']) {
      expect(caption(el)?.classList).toContain(cls);
    }
    expect(caption(el)?.getAttribute('title')).toBe('used · 5 hours · Claude and GPT');
    expect(el.querySelectorAll('.text-2xl')).toHaveLength(1);
    const zone = el.querySelector('[data-testid="plan-limit-primary"]');
    for (const cls of ['flex', 'min-w-0', 'items-baseline', 'justify-between', 'gap-ptah-inline']) {
      expect(zone?.classList).toContain(cls);
    }
  });

  it('mutes the number of an aged or unreadable figure', () => {
    const el = render(PlanLimitMetricComponent, {
      primary: primaryVm({ value: '—', caption: 'No reading', muted: true, title: 'No reading' }),
      status: null,
    });
    expect(value(el)?.classList).toContain('text-base-content-muted');
    expect(value(el)?.classList).not.toContain('text-base-content');
    expect(text(caption(el))).toBe('No reading');
  });

  // §5.3: siblings of one Analytics row keep their first bar on the same line,
  // so the zone survives an empty view model at its full height.
  it('keeps the zone with neither a figure nor a badge', () => {
    const el = render(PlanLimitMetricComponent, { primary: null, status: null });
    const zone = el.querySelector('[data-testid="plan-limit-primary"]');
    expect(zone).not.toBeNull();
    expect(zone?.classList).toContain('plan-limit-metric');
    expect(value(el)).toBeNull();
    expect(caption(el)).toBeNull();
    expect(el.querySelector('[data-testid="plan-limit-status"]')).toBeNull();
  });

  it('renders the badge alone when there is no figure', () => {
    const el = render(PlanLimitMetricComponent, { primary: null, status: STATUS });
    expect(value(el)).toBeNull();
    expect(text(el.querySelector('[data-testid="plan-limit-status"]'))).toContain('Near limit');
  });

  // §6.3 rule 1: the pair is plain text, so a screen reader reaches it in DOM
  // order before the rows; nothing here is hidden and nothing claims a role.
  it('leaves the number and the caption as plain, unhidden text', () => {
    const el = render(PlanLimitMetricComponent, { primary: primaryVm(), status: STATUS });
    for (const node of [el.querySelector('[data-testid="plan-limit-primary"]'), value(el), caption(el)]) {
      expect(node?.getAttribute('aria-hidden')).toBeNull();
      expect(node?.getAttribute('role')).toBeNull();
    }
  });

  it.each(['comfortable', 'dense'] as const)('publishes its density (%s)', (density) => {
    const el = render(PlanLimitMetricComponent, { primary: primaryVm(), density });
    expect(el.querySelector('[data-testid="plan-limit-primary"]')?.getAttribute('data-density')).toBe(density);
  });

  // The shared builder and this component are one contract: whatever
  // `buildLimitPrimary` writes is what the zone shows.
  it('renders what buildLimitPrimary produced for a real card', () => {
    const windows: PlanLimitWindow[] = [
      {
        key: 'five_hour',
        kind: 'five_hour',
        label: '5 Hour',
        used: { kind: 'percent', percent: 96 },
        usedSource: 'provider-api',
        resetSource: 'provider-api',
        resetsAt: NOW + HOUR,
        observedAt: NOW - MIN,
      },
    ];
    const primary = buildLimitPrimary(
      buildLimitPools({
        providerId: 'claude',
        windows,
        status: 'available',
        now: NOW,
        time: TIME,
        density: 'comfortable',
      }),
    );
    const el = render(PlanLimitMetricComponent, { primary, status: STATUS });
    expect(text(value(el))).toBe('96%');
    expect(text(caption(el))).toBe('used · 5 hours');
  });
});
