import { TestBed } from '@angular/core/testing';
import type { InspectorLimitProvider } from './inspector-limit-presentation';
import { InspectorLimitsDetailsComponent } from './inspector-limits-details.component';
import type { OwnerLimitDetailRow } from './stats-limit-view-model.types';

// Two accounts report the same window. The row prints the short reset and the
// first source only; `full` holds the whole reading.
const FIRST_FULL = 'Weekly, 40% used, resets in 2h on Monday at 09:00, Official API, Local log';
const SECOND_FULL = 'Weekly, 12% used, resets in 5h on Monday at 12:00, Official API, Unofficial';

const ownerRow = (owner: string, full?: string): OwnerLimitDetailRow => ({
  owner, group: '', label: 'Weekly', value: '40% used', reset: '2h', source: 'Official API', note: '', full,
});

function provider(ownerDetails: readonly OwnerLimitDetailRow[]): InspectorLimitProvider {
  return {
    id: 'claude', label: 'Claude', providerId: 'claude', account: null, reason: null,
    hasFamilies: false, cells: [], families: [], extraTiles: [], usage: null, ownerDetails,
  } as unknown as InspectorLimitProvider;
}

function render(ownerDetails: readonly OwnerLimitDetailRow[]): HTMLElement {
  const fixture = TestBed.createComponent(InspectorLimitsDetailsComponent);
  fixture.componentRef.setInput('provider', provider(ownerDetails));
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('InspectorLimitsDetailsComponent account rows', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'showPopover', { configurable: true, value: jest.fn() });
    Object.defineProperty(HTMLElement.prototype, 'hidePopover', { configurable: true, value: jest.fn() });
  });
  afterEach(() => {
    jest.useRealTimers();
    document.querySelectorAll('.cdk-overlay-container').forEach((element) => element.remove());
    Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
    Reflect.deleteProperty(HTMLElement.prototype, 'hidePopover');
    TestBed.resetTestingModule();
  });

  it('keeps the short row and the screen reader text, and makes the full text focusable', () => {
    const root = render([ownerRow('work', FIRST_FULL), ownerRow('home', SECOND_FULL)]);
    const rows = [...root.querySelectorAll<HTMLElement>('[data-testid="limit-detail-owner"]')];
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.querySelector('.sr-only')?.textContent)).toEqual([FIRST_FULL, SECOND_FULL]);
    expect(rows.map((row) => row.querySelector('.reset')?.textContent)).toEqual(['2h', '2h']);
    expect(rows.map((row) => row.querySelector('.source')?.textContent)).toEqual(['Official API', 'Official API']);
    expect(rows.every((row) => row.getAttribute('tabindex') === '0')).toBe(true);
    expect(rows.every((row) => row.hasAttribute('data-ptah-tooltip'))).toBe(true);
  });

  it('shows the full text of the row on keyboard focus and closes it on blur', () => {
    const root = render([ownerRow('work', FIRST_FULL), ownerRow('home', SECOND_FULL)]);
    document.body.appendChild(root);
    const second = root.querySelectorAll<HTMLElement>('[data-testid="limit-detail-owner"]')[1];
    second.focus();
    const panel = document.querySelector('[role="tooltip"]');
    expect(panel?.textContent).toBe(SECOND_FULL);
    expect(second.getAttribute('aria-describedby')).toBe(panel?.id);
    second.blur();
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    root.remove();
  });

  it('shows the full text of the row on hover', () => {
    jest.useFakeTimers();
    const root = render([ownerRow('work', FIRST_FULL)]);
    const row = root.querySelector<HTMLElement>('[data-testid="limit-detail-owner"]');
    row?.dispatchEvent(new Event('pointerenter'));
    jest.advanceTimersByTime(250);
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(FIRST_FULL);
  });

  it('adds no focus target and no tooltip to a row without the full text', () => {
    const root = render([ownerRow('work')]);
    const row = root.querySelector('[data-testid="limit-detail-owner"]');
    expect(row?.hasAttribute('tabindex')).toBe(false);
    expect(row?.hasAttribute('data-ptah-tooltip')).toBe(false);
    expect(row?.querySelector('.sr-only')).toBeNull();
  });
});
