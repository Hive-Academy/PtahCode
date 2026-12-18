import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type {
  PlanLimitSpendRow,
  PlanLimitUsageOnlyVm,
} from './plan-limit-card.types';
import { PlanLimitUsageRowsComponent } from './plan-limit-usage-rows.component';

function render<T>(type: Type<T>, inputs: Record<string, unknown>): HTMLElement {
  const fixture = TestBed.createComponent(type);
  for (const [key, value] of Object.entries(inputs)) fixture.componentRef.setInput(key, value);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const all = (el: HTMLElement, selector: string) => Array.from(el.querySelectorAll(selector));

const REASON = 'Grok does not report plan limits. Showing usage from this machine.';

function usageVm(overrides: Partial<PlanLimitUsageOnlyVm> = {}): PlanLimitUsageOnlyVm {
  return {
    reason: REASON,
    cells: [
      { key: 'tokens', label: 'Tokens', value: '14.2k', caption: 'last 24 hours', muted: false },
      { key: 'cache-read', label: 'Cache read', value: '8.1k', caption: null, muted: false },
    ],
    summary: 'Usage only · 14.2k tok',
    ...overrides,
  };
}

function spendRow(
  key: string,
  label: string,
  overrides: Partial<PlanLimitSpendRow> = {},
): PlanLimitSpendRow {
  return {
    key,
    label,
    cost: '$1.23',
    lowerBound: false,
    costMuted: false,
    costTitle: null,
    inputTokens: '5.9k',
    outputTokens: '8.3k',
    cacheReadTokens: '1.2k',
    cacheWriteTokens: '0.4k',
    ...overrides,
  };
}

function renderUsage(usage: PlanLimitUsageOnlyVm, density: 'comfortable' | 'dense' = 'comfortable'): HTMLElement {
  return render(PlanLimitUsageRowsComponent, { usage, cardTitle: 'Grok', density });
}

describe('PlanLimitUsageRowsComponent', () => {
  // design-spec §1.2 rule 2: the sentence is clamped visually but complete in
  // the DOM, so a screen reader reads all of it.
  it('renders the reason sentence in full, clamped by density', () => {
    const comfortable = renderUsage(usageVm());
    const reason = comfortable.querySelector('[data-testid="plan-limit-usage-reason"]');
    expect(text(reason)).toBe(REASON);
    expect(reason?.getAttribute('title')).toBe(REASON);
    expect(reason?.classList).toContain('line-clamp-2');

    const dense = renderUsage(usageVm(), 'dense');
    const denseReason = dense.querySelector('[data-testid="plan-limit-usage-reason"]');
    expect(text(denseReason)).toBe(REASON);
    expect(denseReason?.classList).toContain('line-clamp-3');
    expect(denseReason?.classList).not.toContain('line-clamp-2');
  });

  // code-logic-review.md finding 2: when the card hides its own notice
  // because it repeats this reason, the reason is the only copy left and
  // must not be clamped behind a `title` tooltip a touch or keyboard user
  // cannot reach.
  it('drops the clamp when the card notice is hidden in favour of this reason', () => {
    const fixture = TestBed.createComponent(PlanLimitUsageRowsComponent);
    fixture.componentRef.setInput('usage', usageVm());
    fixture.componentRef.setInput('cardTitle', 'Grok');
    fixture.componentRef.setInput('reasonClamped', false);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const reason = el.querySelector('[data-testid="plan-limit-usage-reason"]');
    expect(reason?.classList).not.toContain('line-clamp-2');
    expect(reason?.classList).not.toContain('line-clamp-3');
    expect(text(reason)).toBe(REASON);
  });

  // §1.2 rule 1: the remaining figures are rows in the limit-row geometry.
  it('renders each usage cell as a row with its caption', () => {
    const el = renderUsage(usageVm());
    expect(all(el, '.plan-limit-usage-row').length).toBe(2);
    const tokens = el.querySelector('[data-cell="tokens"]');
    expect(text(tokens?.querySelector('dt'))).toBe('Tokens');
    const values = all(el, '[data-testid="plan-limit-usage-value"]');
    expect(values.map(text)).toEqual(['14.2k', '8.1k']);
    expect(values[0].classList).toContain('font-semibold');
    expect(values[0].classList).toContain('tabular-nums');
    expect(text(tokens?.querySelector('.plan-limit-usage-caption'))).toBe('last 24 hours');
    expect(el.querySelector('[data-cell="cache-read"] .plan-limit-usage-caption')).toBeNull();
  });

  it('mutes an unavailable value and drops cell captions when dense', () => {
    const el = renderUsage(
      usageVm({
        cells: [{ key: 'cost', label: 'Cost', value: 'Cost unavailable', caption: 'est. API rates', muted: true }],
      }),
      'dense',
    );
    const cost = el.querySelector('[data-testid="plan-limit-usage-value"]');
    expect(text(cost)).toBe('Cost unavailable');
    expect(cost?.classList).toContain('text-base-content-muted');
    expect(el.querySelector('.plan-limit-usage-caption')).toBeNull();
  });

  // §1.3: the 6-column table becomes one row per period inside a named group.
  it('renders the spend periods as a named description list', () => {
    const el = renderUsage(
      usageVm({
        cells: [],
        reason: 'API key · pay-as-you-go.',
        spendRows: [spendRow('today', 'Today'), spendRow('7d', '7 days'), spendRow('30d', '30 days')],
      }),
    );
    const group = el.querySelector('[data-testid="plan-limit-spend"]');
    expect(group?.getAttribute('role')).toBe('group');
    expect(group?.getAttribute('aria-label')).toBe('Grok API-key spend by period');
    expect(group?.querySelector('dl')).not.toBeNull();
    expect(el.querySelector('table')).toBeNull();
    expect(all(el, '[data-period]').map((row) => row.getAttribute('data-period'))).toEqual([
      'today',
      '7d',
      '30d',
    ]);
    expect(all(el, '[data-period]').every((row) => row.getAttribute('role') === 'group')).toBe(true);
    const today = el.querySelector('[data-period="today"]');
    expect(text(today?.querySelector('dt'))).toBe('Today');
    expect(text(today?.querySelector('[data-testid="plan-limit-spend-cost"]'))).toBe('$1.23');
  });

  // The column headers of the removed table become the words of the meta line.
  it('spells every token figure in the meta line, each part unbroken', () => {
    const el = renderUsage(usageVm({ cells: [], spendRows: [spendRow('today', 'Today')] }));
    const meta = el.querySelector('[data-testid="plan-limit-spend-meta"]');
    expect(text(meta)).toBe('In 5.9k · Out 8.3k · Cache read 1.2k · Cache write 0.4k');
    expect(all(el, '[data-testid="plan-limit-spend-meta"] .plan-limit-part').map(text)).toEqual([
      'In 5.9k',
      'Out 8.3k',
      'Cache read 1.2k',
      'Cache write 0.4k',
    ]);
  });

  it('keeps the lower-bound mark and the muted cost of an unpriced period', () => {
    const el = renderUsage(
      usageVm({
        cells: [],
        spendRows: [
          spendRow('today', 'Today', { cost: '—', costMuted: true, costTitle: 'No API-key usage recorded in this period.' }),
          spendRow('30d', '30 days', { cost: '$2.00', lowerBound: true, costTitle: 'At least this much: 2 requests of 5 had no known price.' }),
        ],
        spendNote: '≥ marks a lower bound: some usage in that period could not be priced.',
      }),
    );
    const costs = all(el, '[data-testid="plan-limit-spend-cost"]');
    expect(costs[0].classList).toContain('text-base-content-muted');
    expect(costs[0].getAttribute('title')).toContain('No API-key usage recorded');
    expect(text(costs[1])).toBe('≥ at least $2.00');
    expect(costs[1].querySelector('[aria-hidden="true"]')?.textContent).toBe('≥ ');
    expect(text(costs[1].querySelector('.sr-only'))).toBe('at least');
    expect(text(el.querySelector('[data-testid="plan-limit-spend-note"]'))).toContain('lower bound');
  });

  // §8: dense keeps line 1 of every row and moves the meta line and the note
  // out of the body.
  it('dense: one line per period, meta in the row tooltip, no note', () => {
    const el = renderUsage(
      usageVm({
        cells: [],
        spendRows: [spendRow('today', 'Today')],
        spendNote: '≥ marks a lower bound.',
      }),
      'dense',
    );
    expect(el.querySelector('[data-testid="plan-limit-spend-meta"]')).toBeNull();
    expect(el.querySelector('[data-testid="plan-limit-spend-note"]')).toBeNull();
    expect(el.querySelector('[data-period="today"]')?.getAttribute('title')).toBe(
      'In 5.9k · Out 8.3k · Cache read 1.2k · Cache write 0.4k',
    );
    expect(text(el.querySelector('[data-testid="plan-limit-spend-cost"]'))).toBe('$1.23');
  });

  // §1.2 rule 3: with no figure at all the body is the sentence, nothing else
  // and nothing invented.
  it('renders the sentence alone when there is no figure', () => {
    const el = renderUsage(usageVm({ cells: [], summary: '' }));
    expect(text(el.querySelector('[data-testid="plan-limit-usage-only"]'))).toBe(REASON);
    expect(el.querySelector('dl')).toBeNull();
    expect(el.querySelector('[data-testid="plan-limit-spend"]')).toBeNull();
    expect(el.querySelector('[data-testid="plan-limit-spend-note"]')).toBeNull();
  });

  it('carries the density on the body for the captures', () => {
    for (const density of ['comfortable', 'dense'] as const) {
      const el = renderUsage(usageVm(), density);
      expect(
        el.querySelector('[data-testid="plan-limit-usage-only"]')?.getAttribute('data-density'),
      ).toBe(density);
    }
  });
});
