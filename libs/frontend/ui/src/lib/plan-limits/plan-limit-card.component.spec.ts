import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  buildLimitPools,
  buildLimitPrimary,
  type LimitPoolVm,
  type LimitRowVm,
  type PlanLimitWindow,
} from '@ptah-extension/shared';
import { PtahTooltipDirective } from '../button/tooltip.directive';
import { PlanLimitCardComponent } from './plan-limit-card.component';
import type { PlanLimitCardVm, PlanLimitSpendRow } from './plan-limit-card.types';
import { PlanLimitPoolComponent } from './plan-limit-pool.component';
import { PlanLimitRowComponent } from './plan-limit-row.component';

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 11, 5, 15, 0);
const TIME = { timeZone: 'UTC', zoneNameLocale: 'en-GB' };

function win(overrides: Partial<PlanLimitWindow> & Pick<PlanLimitWindow, 'key' | 'kind'>): PlanLimitWindow {
  return {
    label: overrides.kind === 'five_hour' ? '5 Hour' : 'Weekly',
    used: { kind: 'percent', percent: 32 },
    usedSource: 'provider-api',
    resetSource: 'provider-api',
    resetsAt: NOW + 3 * HOUR,
    lastResetAt: NOW - 2 * HOUR,
    observedAt: NOW - MIN,
    ...overrides,
  };
}

function pools(windows: PlanLimitWindow[], providerId = 'claude', density: 'comfortable' | 'dense' = 'comfortable', history?: Map<string, number[]>): readonly LimitPoolVm[] {
  return buildLimitPools({ providerId, windows, status: 'available', now: NOW, time: TIME, density, history });
}

let lastFixture: { detectChanges(): void } | null = null;

function render<T>(type: new (...args: never[]) => T, inputs: Record<string, unknown>): HTMLElement {
  const fixture = TestBed.createComponent(type);
  for (const [key, value] of Object.entries(inputs)) fixture.componentRef.setInput(key, value);
  fixture.detectChanges();
  lastFixture = fixture;
  return fixture.nativeElement as HTMLElement;
}

const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

/** The row's disclosure control: the percent cell (design-spec §5.1). */
const trigger = (el: HTMLElement) =>
  el.querySelector<HTMLButtonElement>('button[data-testid="plan-limit-row-value"]');

/**
 * Open the row's disclosure and read the detail it prints. The detail is the
 * control's description, not its name, so a test reads it from the disclosure.
 */
function openDetail(el: HTMLElement): string {
  trigger(el)?.click();
  lastFixture?.detectChanges();
  return text(el.querySelector('[data-testid="plan-limit-reset-details"]'));
}

function cardVm(overrides: Partial<PlanLimitCardVm> = {}): PlanLimitCardVm {
  const cardPools = pools([win({ key: 'five_hour', kind: 'five_hour' }), win({ key: 'weekly', kind: 'weekly' })]);
  return {
    id: 'card',
    providerId: 'claude',
    title: 'Claude',
    accountLine: 'Max 20x · a6b0',
    accountChip: '#a6b0',
    selected: true,
    primary: buildLimitPrimary(cardPools),
    status: { id: 'near-limit', text: 'Near limit', tone: 'warn', icon: 'triangle-alert', title: '95% used.' },
    sourceBadge: { id: 'official', text: 'Official', tone: 'ok', icon: 'shield-check', title: 'Documented API.' },
    pools: cardPools,
    usageOnly: null,
    notice: null,
    updatedText: 'Updated 3m ago',
    updatedTitle: 'Provider API',
    details: [{ key: 'reset', term: 'Resets', value: 'Sat, Dec 5, 2026, 18:00 UTC (2026-12-05T18:00:00Z)' }],
    action: null,
    ...overrides,
  };
}

describe('PlanLimitRowComponent', () => {
  const row = (windows: PlanLimitWindow[], density: 'comfortable' | 'dense' = 'comfortable', history?: Map<string, number[]>): LimitRowVm =>
    pools(windows, 'claude', density, history)[0].rows[0];

  it('renders a meter with value text, label and a pace marker', () => {
    const el = render(PlanLimitRowComponent, { row: row([win({ key: 'five_hour', kind: 'five_hour' })]) });
    const meter = el.querySelector('[role="meter"]');
    expect(meter?.getAttribute('aria-valuenow')).toBe('32');
    expect(meter?.getAttribute('aria-valuetext')).toBe('32% used, 68% left');
    expect(meter?.getAttribute('aria-label')).toContain('5 hours: 32% used');
    expect(el.querySelector('[data-meter-marker]')).not.toBeNull();
  });

  it('omits the marker without pace and uses the 3-column grid classes', () => {
    const el = render(PlanLimitRowComponent, { row: row([win({ key: 'weekly', kind: 'weekly', lastResetAt: undefined })]) });
    expect(el.querySelector('[data-meter-marker]')).toBeNull();
    expect(el.querySelector('.plan-limit-row')).not.toBeNull();
    const label = el.querySelector('[data-testid="plan-limit-row-label"]');
    expect(label?.classList).toContain('truncate');
    expect(label?.getAttribute('title')).toBe('Weekly');
    expect(el.querySelector('[data-testid="plan-limit-row-value"]')?.classList).toContain('tabular-nums');
  });

  it('draws an empty track and no meter for a disabled window', () => {
    const disabled = { ...win({ key: 'five_hour', kind: 'five_hour' }), disabled: true } as PlanLimitWindow;
    const el = render(PlanLimitRowComponent, { row: row([disabled]) });
    expect(el.querySelector('[role="meter"]')).toBeNull();
    expect(el.querySelector('[data-testid="plan-limit-empty-track"]')).not.toBeNull();
    // §6.2: column 3 is a fixed 3rem and shows only the glyph when there is
    // no percent; the word moves to the row detail and is not lost.
    expect(text(el.querySelector('[data-testid="plan-limit-row-value"]'))).toBe('—');
    expect(openDetail(el)).toContain('Not applied right now');
  });

  // §6.2: a window with no reading still says so, in the row detail.
  it('keeps "No reading" in the detail when the percent column has only a glyph', () => {
    const unread = { ...win({ key: 'weekly', kind: 'weekly' }), used: undefined } as PlanLimitWindow;
    const el = render(PlanLimitRowComponent, { row: row([unread]) });
    expect(text(el.querySelector('[data-testid="plan-limit-row-value"]'))).toBe('—');
    expect(openDetail(el)).toContain('No reading');
  });

  // Second pass: the row is ONE line. The status column carries a short
  // reset; the pace, the share left and the exact instant are in the detail.
  it('shows a short reset on one line and keeps the rest in the detail', () => {
    const el = render(PlanLimitRowComponent, { row: row([win({ key: 'five_hour', kind: 'five_hour' })]) });
    expect(text(el.querySelector('[data-testid="plan-limit-reset"]'))).toBe('resets in 3h');
    expect(el.querySelector('[data-testid="plan-limit-pace"]')).toBeNull();
    const detail = openDetail(el);
    expect(detail).toContain('68% left');
    expect(detail).toContain('On pace');
    expect(detail).toContain('Resets in 3h 0m');
  });

  it('rounds the reset span down to one unit', () => {
    const w = win({ key: 'weekly', kind: 'weekly', used: { kind: 'percent', percent: 94 }, resetsAt: NOW + 4 * 24 * HOUR, lastResetAt: NOW - 2 * 24 * HOUR });
    const el = render(PlanLimitRowComponent, { row: row([w]) });
    expect(text(el.querySelector('[data-testid="plan-limit-reset"]'))).toBe('resets in 4d');
    const detail = openDetail(el);
    expect(detail).toContain('6% left');
    expect(detail).toMatch(/limit in/);
  });

  it('dense: the span alone, no pace glyph, no sparkline', () => {
    const w = win({ key: 'five_hour', kind: 'five_hour', used: { kind: 'percent', percent: 80 } });
    const el = render(PlanLimitRowComponent, { row: row([w], 'dense', new Map([['|five_hour', [1, 2, 3]]])), density: 'dense' });
    // §8: the rail runs the same rules, more compact. Its status column is
    // 3.25rem, so it prints "3h" where the card prints "resets in 3h".
    expect(text(el.querySelector('[data-testid="plan-limit-reset"]'))).toBe('3h');
    // The remaining share is dropped from the LINE, never from the record: a
    // screen reader still hears it from the bar.
    expect(el.querySelector('[role="meter"]')?.getAttribute('aria-valuetext')).toContain('20% left');
    expect(el.querySelector('[data-testid="plan-limit-pace"]')).toBeNull();
    expect(el.querySelector('ptah-sparkline')).toBeNull();
    expect(text(el.querySelector('[data-testid="plan-limit-row-value"]'))).toBe('80%');
  });

  // Review fix: the focusable disclosure trigger is never aria-hidden and has
  // a name. It is the percent cell, so every row has one, badge or not.
  it('exposes a named, unhidden detail trigger', () => {
    const w = win({ key: 'five_hour', kind: 'five_hour' });
    const el = render(PlanLimitRowComponent, { row: row([w]) });
    expect(trigger(el)?.tagName).toBe('BUTTON');
    expect(trigger(el)?.getAttribute('aria-hidden')).toBeNull();
    // Review fix: the name leads with the figure the cell prints, so a
    // voice-control user can say it; the detail is the description instead.
    expect(trigger(el)?.getAttribute('aria-label')).toBe('32%, 5 hours');
    expect(openDetail(el)).toMatch(/resets? in 3h 0m/i);
    expect(el.querySelectorAll('[aria-hidden="true"][tabindex], [aria-hidden="true"] button')).toHaveLength(0);
  });

  // Review fix: an at-limit row shows a badge where the reset text goes, and
  // a badge cannot hold a control, so the row would have lost its only
  // disclosure. The percent cell keeps it.
  it('keeps the detail reachable on an at-limit row', () => {
    const w = win({ key: 'weekly', kind: 'weekly', used: { kind: 'amount', amount: 50, limit: 50, unit: 'USD' } });
    const fixture = TestBed.createComponent(PlanLimitRowComponent);
    fixture.componentRef.setInput('row', row([w]));
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-badge="at-limit"]')).not.toBeNull();
    const button = trigger(el);
    expect(button?.tagName).toBe('BUTTON');
    button?.click();
    fixture.detectChanges();
    expect(text(el.querySelector('[data-testid="plan-limit-reset-details"]'))).toContain('$50 / $50');
  });

  // F8: at the rail the detail sentence was the third print of the percent
  // (card metric, this column, the sentence). The rail drops the disclosure
  // and its tooltip; the bar's accessible name keeps every fact.
  it('dense: no detail disclosure or tooltip, the meter keeps the facts', () => {
    const w = win({ key: 'five_hour', kind: 'five_hour' });
    const el = render(PlanLimitRowComponent, { row: row([w], 'dense'), density: 'dense' });
    expect(trigger(el)).toBeNull();
    expect((lastFixture as ComponentFixture<PlanLimitRowComponent>).debugElement.queryAll(By.directive(PtahTooltipDirective))).toHaveLength(0);
    const value = el.querySelector('[data-testid="plan-limit-row-value"]');
    expect(value?.tagName).toBe('SPAN');
    expect(text(value)).toBe('32%');
    expect(value?.getAttribute('aria-hidden')).toBe('true');
    expect(el.querySelector('[data-testid="plan-limit-reset-details"]')).toBeNull();
    expect(el.querySelector('[role="meter"]')?.getAttribute('aria-valuetext')).toBe('32% used, 68% left');
    expect(el.querySelector('[role="meter"]')?.getAttribute('aria-label')).toContain('5 hours: 32% used');
  });

  // Review fix: a tap (no hover, no focus-visible) reveals the reset details.
  it('discloses the reset details on activation', () => {
    const w = win({ key: 'five_hour', kind: 'five_hour' });
    const fixture = TestBed.createComponent(PlanLimitRowComponent);
    fixture.componentRef.setInput('row', row([w]));
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const control = trigger(el);
    expect(control?.getAttribute('aria-expanded')).toBe('false');
    expect(el.querySelector('[data-testid="plan-limit-reset-details"]')).toBeNull();

    control?.click();
    fixture.detectChanges();
    const details = el.querySelector('[data-testid="plan-limit-reset-details"]');
    expect(control?.getAttribute('aria-expanded')).toBe('true');
    expect(details?.id).toBe(control?.getAttribute('aria-controls'));
    expect(text(details)).toContain('(2026-12-05T18:00:00Z)');

    control?.click();
    fixture.detectChanges();
    expect(control?.getAttribute('aria-expanded')).toBe('false');
    expect(el.querySelector('[data-testid="plan-limit-reset-details"]')).toBeNull();
  });

  // A one-line row has no slot for a chart, so the history shows in the
  // Details disclosure, where it has room. It is still only drawn with three
  // or more points.
  it('renders a sparkline in the details only with three or more history points', () => {
    const w = win({ key: 'weekly', kind: 'weekly' });
    const open = (history: Map<string, number[]>): HTMLElement => {
      const fixture = TestBed.createComponent(PlanLimitRowComponent);
      fixture.componentRef.setInput('row', row([w], 'comfortable', history));
      fixture.detectChanges();
      const el = fixture.nativeElement as HTMLElement;
      trigger(el)?.click();
      fixture.detectChanges();
      return el;
    };
    expect(open(new Map([['|weekly', [1, 2]]])).querySelector('ptah-sparkline')).toBeNull();
    const three = open(new Map([['|weekly', [1, 2, 3]]]));
    expect(three.querySelector('ptah-sparkline svg')?.getAttribute('aria-label')).toContain('Weekly usage trend, latest 3%');
  });
});

describe('PlanLimitPoolComponent', () => {
  it('renders a missing pool with placeholder rows and an In use badge', () => {
    const [, claude] = buildLimitPools({
      providerId: 'antigravity',
      windows: [win({ key: 'weekly', kind: 'weekly', group: 'Gemini Models' })],
      now: NOW,
      time: TIME,
      density: 'comfortable',
      activePoolKey: 'antigravity/claude-gpt',
    });
    const fixture = TestBed.createComponent(PlanLimitPoolComponent);
    fixture.componentRef.setInput('pool', claude);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const heading = el.querySelector('[role="heading"]');
    expect(heading?.getAttribute('aria-level')).toBe('4');
    expect(text(heading)).toBe('Claude and GPT models');
    // Second pass: the two unread windows are one muted line, not two rows of
    // empty track, dash and sentence. The line names them for a reader.
    expect(el.querySelectorAll('[data-testid="plan-limit-empty-track"]')).toHaveLength(0);
    const folded = el.querySelector<HTMLButtonElement>('[data-testid="plan-limit-unreadable"]');
    expect(text(folded)).toBe('2 windows with no reading');
    expect(folded?.getAttribute('aria-label')).toContain('5 hours: No reading | Weekly: No reading');
    // Review fix: a tap, with no hover and no keyboard, reveals the names.
    expect(el.querySelector('[data-testid="plan-limit-unreadable-names"]')).toBeNull();
    folded?.click();
    fixture.detectChanges();
    const names = el.querySelector('[data-testid="plan-limit-unreadable-names"]');
    expect(text(names)).toBe('5 hours: No reading | Weekly: No reading');
    expect(names?.id).toBe(folded?.getAttribute('aria-controls'));
    expect(el.querySelector('[data-badge="in-use"]')).not.toBeNull();
    expect(el.querySelector('[data-badge="usage-unknown"]')).not.toBeNull();
  });
});

describe('PlanLimitCardComponent', () => {
  // §1.1: the header keeps `Selected`; the worst-state badge sits in Zone 2
  // beside the number it describes, in every density.
  it('shows Selected in the header, worst-state beside the metric, footer source, updated text and Details', () => {
    const el = render(PlanLimitCardComponent, { vm: cardVm() });
    const badges = Array.from(el.querySelectorAll('[data-testid="plan-limit-header-badges"] [data-badge]')).map((b) => b.getAttribute('data-badge'));
    expect(badges).toEqual(['selected']);
    const metric = el.querySelector('[data-testid="plan-limit-primary"]');
    expect(metric?.querySelector('[data-testid="plan-limit-status"] [data-badge]')?.getAttribute('data-badge')).toBe('near-limit');
    expect(text(el.querySelector('[data-testid="plan-limit-source"]'))).toBe('Official');
    expect(text(el.querySelector('[data-testid="plan-limit-updated"]'))).toBe('Updated 3m ago');
    const details = el.querySelector<HTMLButtonElement>('[data-testid="plan-limit-details"]');
    expect(details?.getAttribute('aria-expanded')).toBe('false');
    expect(el.querySelectorAll('[role="meter"]')).toHaveLength(2);
    expect(el.querySelector('article')?.getAttribute('aria-labelledby')).toBe(el.querySelector('[data-testid="plan-limit-title"]')?.id);
  });

  it('toggles the Details popover with aria-expanded', () => {
    const fixture = TestBed.createComponent(PlanLimitCardComponent);
    fixture.componentRef.setInput('vm', cardVm());
    fixture.detectChanges();
    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="plan-limit-details"]');
    button?.click();
    fixture.detectChanges();
    expect(button?.getAttribute('aria-expanded')).toBe('true');
    expect(text(document.querySelector('[data-testid="plan-limit-details-panel"]'))).toContain('18:00 UTC');
  });

  it('renders a usage-only body without meters', () => {
    const el = render(PlanLimitCardComponent, {
      vm: cardVm({
        status: null,
        pools: [],
        usageOnly: {
          reason: 'Grok does not report plan limits.',
          cells: [
            { key: 'cost', label: 'Cost', value: 'Cost unavailable', caption: null, muted: true },
            { key: 'tokens', label: 'Tokens', value: '14.2K', caption: null, muted: false },
          ],
          summary: 'Usage only · Cost unavailable · 14.2K',
        },
      }),
    });
    expect(el.querySelector('[role="meter"]')).toBeNull();
    expect(el.querySelector('[data-badge="usage-only"]')).not.toBeNull();
    expect(text(el.querySelector('[data-testid="plan-limit-usage-only"]'))).toContain('Cost unavailable');
  });

  describe('API-key spend body', () => {
    const row = (key: string, label: string, overrides: Partial<PlanLimitSpendRow> = {}): PlanLimitSpendRow => ({
      key,
      label,
      cost: '$1.23',
      lowerBound: false,
      costMuted: false,
      costTitle: 'Priced from 4 requests at model rates.',
      inputTokens: '12K',
      outputTokens: '3.4K',
      cacheReadTokens: '250K',
      cacheWriteTokens: '8.1K',
      ...overrides,
    });
    const spendVm = (usageOnly: PlanLimitCardVm['usageOnly']) => cardVm({ status: null, pools: [], usageOnly });

    it('renders the three periods with cost and token columns', () => {
      const el = render(PlanLimitCardComponent, {
        vm: spendVm({
          reason: 'API key · pay-as-you-go. Spend Ptah recorded for this key, not your provider balance.',
          cells: [],
          summary: 'API key · Today $1.23 · 30 days $1.23',
          spendRows: [row('today', 'Today'), row('7d', '7 days'), row('30d', '30 days')],
          spendNote: null,
        }),
      });
      // §1.3: the 6-column table is one row per period now. Same figures,
      // each spelled with its word instead of a column header.
      const spend = el.querySelector('[data-testid="plan-limit-spend"]');
      expect(spend?.querySelector('table')).toBeNull();
      expect(spend?.getAttribute('aria-label')).toContain('API-key spend by period');
      expect(Array.from(spend?.querySelectorAll('dt') ?? []).map(text)).toEqual(['Today', '7 days', '30 days']);
      const today = spend?.querySelector('[data-period="today"]');
      expect(text(today)).toContain('$1.23');
      for (const figure of ['12K', '3.4K', '250K', '8.1K']) {
        expect(text(today)).toContain(figure);
      }
      for (const word of ['In', 'Out', 'Cache read', 'Cache write']) {
        expect(text(today)).toContain(word);
      }
      expect(text(el.querySelector('[data-testid="plan-limit-usage-only"]'))).toContain('API key · pay-as-you-go');
      expect(el.querySelector('[data-testid="plan-limit-spend-note"]')).toBeNull();
      expect(el.querySelector('[role="meter"]')).toBeNull();
    });

    it('marks a lower-bound cost visibly and for screen readers', () => {
      const el = render(PlanLimitCardComponent, {
        vm: spendVm({
          reason: 'API key · pay-as-you-go.',
          cells: [],
          summary: '',
          spendRows: [
            row('today', 'Today', { cost: '—', costMuted: true, costTitle: 'No API-key usage recorded in this period.' }),
            row('7d', '7 days'),
            row('30d', '30 days', { cost: '$2.00', lowerBound: true, costTitle: 'At least this much: 2 requests of 5 had no known price.' }),
          ],
          spendNote: '≥ marks a lower bound: some usage in that period could not be priced.',
        }),
      });
      const costs = el.querySelectorAll('[data-testid="plan-limit-spend-cost"]');
      expect(text(costs[2])).toBe('≥ at least $2.00');
      expect(costs[2].querySelector('[aria-hidden="true"]')?.textContent).toBe('≥ ');
      expect(costs[2].getAttribute('title')).toContain('had no known price');
      expect(text(costs[1])).toBe('$1.23');
      expect(costs[0].classList).toContain('text-base-content-muted');
      expect(text(el.querySelector('[data-testid="plan-limit-spend-note"]'))).toContain('lower bound');
    });

    it('renders the empty and unavailable notices without a table', () => {
      for (const reason of [
        'API key · pay-as-you-go. No spend recorded yet. Ptah records the requests of chats that use this API key.',
        'API key · pay-as-you-go. Usage data unavailable: Ptah could not read its spend record.',
      ]) {
        const el = render(PlanLimitCardComponent, { vm: spendVm({ reason, cells: [], summary: '' }) });
        expect(text(el.querySelector('[data-testid="plan-limit-usage-only"]'))).toBe(reason);
        expect(el.querySelector('[data-testid="plan-limit-spend"]')).toBeNull();
        expect(el.querySelector('dl')).toBeNull();
      }
    });
  });

  // §8, D13: dense has the same four zones. Its footer carries the source and
  // the observation age; the Details popover is replaced by an info tooltip.
  it('dense: a real footer with source and age, info tooltip instead of Details, account chip', () => {
    const el = render(PlanLimitCardComponent, { vm: cardVm(), density: 'dense' });
    const footer = el.querySelector('footer');
    expect(footer).not.toBeNull();
    expect(text(footer?.querySelector('[data-testid="plan-limit-source"]'))).toBe('Official');
    expect(text(footer?.querySelector('[data-testid="plan-limit-updated"]'))).toBe('Updated 3m ago');
    expect(el.querySelector('[data-testid="plan-limit-details"]')).toBeNull();
    const info = footer?.querySelector('[data-testid="plan-limit-info"]');
    expect(info?.getAttribute('tabindex')).toBe('0');
    // The tooltip leads with the headline reading, which dense has no room to repeat.
    expect(info?.getAttribute('aria-label')).toContain('used');
    expect(text(el)).toContain('#a6b0');
    expect(el.querySelector('[data-badge="selected"]')).toBeNull();
    // The worst-state badge is in Zone 2 in dense too, not the header.
    expect(el.querySelector('[data-testid="plan-limit-primary"] [data-testid="plan-limit-status"]')).not.toBeNull();
  });

  // F8: the rail stacks its cards, so a card with nothing to show is its
  // header and its one notice line: no empty metric band, no footer divider.
  it('dense: a card with no window and no usage body is the header and one notice line', () => {
    const vm = cardVm({
      status: null,
      primary: null,
      sourceBadge: null,
      pools: [],
      usageOnly: null,
      notice: 'Grok does not report plan limits.',
      updatedText: '',
      details: [],
    });
    const el = render(PlanLimitCardComponent, { vm, density: 'dense' });
    const card = el.querySelector('[data-testid="plan-limit-card"]');
    expect(text(card?.querySelector('[data-testid="plan-limit-title"]'))).toBe('Claude');
    expect(text(card?.querySelector('[data-testid="plan-limit-notice"]'))).toBe('Grok does not report plan limits.');
    expect(card?.querySelector('footer')).toBeNull();
    expect(card?.querySelector('.plan-limit-footer')).toBeNull();
    expect(card?.querySelector('[data-testid="plan-limit-primary"]')).toBeNull();
    expect(card?.querySelectorAll('.plan-limit-body')).toHaveLength(1);
    expect(card?.querySelector('.plan-limit-body')?.children).toHaveLength(1);
  });

  it('dense: an empty card keeps Zone 2 for a real badge', () => {
    const hit = { id: 'at-limit', text: 'At limit', tone: 'err', icon: 'octagon-alert', title: 'Limit hit.' } as const;
    const el = render(PlanLimitCardComponent, {
      vm: cardVm({
        status: hit, primary: null, pools: [], notice: 'Limit hit - window unknown',
        sourceBadge: null, updatedText: '',
      }),
      density: 'dense',
    });
    expect(el.querySelector('[data-testid="plan-limit-primary"] [data-badge="at-limit"]')).not.toBeNull();
    expect(el.querySelector('footer')).toBeNull();
  });

  // A card with no pools and no usage body can still carry a real source
  // badge or observation age (TASK_2026_2460 C2's shared-card provider rows
  // always set a card, even with an empty `pools` array); the rail keeps its
  // footer whenever it has something to show there.
  it('dense: a card with no pools but a source badge keeps its footer', () => {
    const el = render(PlanLimitCardComponent, {
      vm: cardVm({ status: null, primary: null, pools: [], notice: null }),
      density: 'dense',
    });
    const footer = el.querySelector('footer');
    expect(footer).not.toBeNull();
    expect(text(footer?.querySelector('[data-testid="plan-limit-source"]'))).toBe('Official');
    expect(text(footer?.querySelector('[data-testid="plan-limit-updated"]'))).toBe('Updated 3m ago');
    expect(el.querySelector('.plan-limit-body')).toBeNull();
  });

  // The Analytics grid keeps all four zones for an empty card, so sibling
  // cards of one row stay on the same baseline (§5.3).
  it('comfortable: an empty card keeps its metric zone and footer', () => {
    const el = render(PlanLimitCardComponent, {
      vm: cardVm({ status: null, primary: null, pools: [], notice: 'Grok does not report plan limits.' }),
    });
    expect(el.querySelector('[data-testid="plan-limit-primary"]')).not.toBeNull();
    expect(el.querySelector('footer.plan-limit-footer')).not.toBeNull();
    expect(text(el.querySelector('[data-testid="plan-limit-notice"]'))).toBe('Grok does not report plan limits.');
  });

  it('emits the action', () => {
    const fixture = TestBed.createComponent(PlanLimitCardComponent);
    const action = { kind: 'open-session', label: 'Go to chat', providerId: 'claude' };
    fixture.componentRef.setInput('vm', cardVm({ action }));
    const emitted: unknown[] = [];
    fixture.componentInstance.action.subscribe((value) => emitted.push(value));
    fixture.detectChanges();
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="plan-limit-action"]')?.click();
    expect(emitted).toEqual([action]);
  });
});
