import { TestBed } from '@angular/core/testing';
import {
  GRAPH_SEARCH_INPUT_STYLE,
  GraphToolbarComponent,
  SEARCH_ICON_INSET_REM,
  SEARCH_ICON_PX,
  SEARCH_TEXT_GAP_PX,
} from './graph-toolbar.component';
import { GRAPH_BUTTON_TEXT_SM_STYLE } from './memory-graph-view.helpers';

describe('GraphToolbarComponent', () => {
  it('renders tool strip controls, hides match text when search is empty, and formats counts', () => {
    const fixture = TestBed.createComponent(GraphToolbarComponent);
    fixture.componentRef.setInput('shownCount', 150);
    fixture.componentRef.setInput('totalMatching', 2798);
    fixture.componentRef.setInput('linkCount', 216);
    fixture.componentRef.setInput('capped', true);
    fixture.componentRef.setInput('canShowMax', true);
    fixture.componentRef.setInput('activeFilterCount', 2);
    fixture.componentRef.setInput('rangeLabel', 'Last 91 days');
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;

    expect(
      host.querySelector('[data-testid="memory-graph-match-line"]'),
    ).toBeNull();
    expect(
      host
        .querySelector('[data-testid="memory-graph-count"]')
        ?.textContent?.trim(),
    ).toBe('150 of 2,798 memories · 216 links shown');
    expect(
      host.querySelector('[data-testid="memory-graph-capped"]'),
    ).toBeTruthy();
    expect(
      host.querySelector('[data-testid="memory-graph-range-chip"]')
        ?.textContent,
    ).toContain('Last 91 days');
    expect(
      host.querySelector('[data-testid="memory-graph-filters"]')?.textContent,
    ).toContain('2');
    expect(
      host
        .querySelector('[data-testid="memory-graph-filters"]')
        ?.getAttribute('aria-expanded'),
    ).toBe('false');
    expect(
      host
        .querySelector('[data-testid="memory-graph-summary-btn"]')
        ?.getAttribute('aria-expanded'),
    ).toBe('false');
    expect(
      host
        .querySelector('[data-testid="memory-graph-fullscreen"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('false');

    const events: string[] = [];
    fixture.componentInstance.filtersToggle.subscribe(() =>
      events.push('filters'),
    );
    fixture.componentInstance.searchQueryChange.subscribe((q) =>
      events.push(`search:${q}`),
    );
    fixture.componentInstance.clearRange.subscribe(() =>
      events.push('clearRange'),
    );
    fixture.componentInstance.showMax.subscribe(() => events.push('showMax'));
    fixture.componentInstance.summaryToggle.subscribe(() =>
      events.push('summary'),
    );
    fixture.componentInstance.fullscreenToggle.subscribe(() =>
      events.push('fullscreen'),
    );

    (
      host.querySelector(
        '[data-testid="memory-graph-filters"]',
      ) as HTMLButtonElement
    ).click();
    const search = host.querySelector(
      '[data-testid="memory-graph-search"]',
    ) as HTMLInputElement;
    search.value = 'alpha';
    search.dispatchEvent(new Event('input'));
    (
      host.querySelector(
        '[data-testid="memory-graph-range-chip"] button',
      ) as HTMLButtonElement
    ).click();
    (
      host.querySelector(
        '[data-testid="memory-graph-capped"]',
      ) as HTMLButtonElement
    ).click();
    (
      host.querySelector(
        '[data-testid="memory-graph-summary-btn"]',
      ) as HTMLButtonElement
    ).click();
    (
      host.querySelector(
        '[data-testid="memory-graph-fullscreen"]',
      ) as HTMLButtonElement
    ).click();

    expect(events).toEqual([
      'filters',
      'search:alpha',
      'clearRange',
      'showMax',
      'summary',
      'fullscreen',
    ]);
  });

  it('shows match text with Prev/Next only while query is active, and handles uncapped/narrow states', () => {
    const fixture = TestBed.createComponent(GraphToolbarComponent);
    fixture.componentRef.setInput('searchQuery', 'cache');
    fixture.componentRef.setInput('matchCount', 12);
    fixture.componentRef.setInput('shownCount', 300);
    fixture.componentRef.setInput('totalMatching', 300);
    fixture.componentRef.setInput('linkCount', 216);
    fixture.componentRef.setInput('capped', false);
    fixture.componentRef.setInput('canShowMax', false);
    fixture.componentRef.setInput('fullscreen', true);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;

    const matchLine = host.querySelector(
      '[data-testid="memory-graph-match-line"]',
    );
    expect(matchLine?.textContent).toContain('12 matches');
    expect(
      host
        .querySelector('[data-testid="memory-graph-count"]')
        ?.textContent?.trim(),
    ).toBe('300 memories · 216 links shown');
    expect(
      host.querySelector('[data-testid="memory-graph-capped"]'),
    ).toBeNull();
    expect(
      host.querySelector('[data-testid="memory-graph-fullscreen"]')
        ?.textContent,
    ).toContain('Exit full screen');

    const steps: string[] = [];
    fixture.componentInstance.matchPrev.subscribe(() => steps.push('prev'));
    fixture.componentInstance.matchNext.subscribe(() => steps.push('next'));
    const matchButtons = matchLine?.querySelectorAll('button') ?? [];
    (matchButtons[0] as HTMLButtonElement).click();
    (matchButtons[1] as HTMLButtonElement).click();
    expect(steps).toEqual(['prev', 'next']);

    fixture.componentRef.setInput('narrow', true);
    fixture.componentRef.setInput('rangeLabel', 'Last 7 days');
    fixture.detectChanges();
    expect(
      host.querySelector('[data-testid="memory-graph-range-chip"]'),
    ).toBeNull();
    expect(
      host
        .querySelector('[data-testid="memory-graph-count"]')
        ?.textContent?.trim(),
    ).toBe('300 · 216 links');
  });

  it('leaves at least 8 px between the search icon and the text at 13 px and 16 px root sizes', () => {
    for (const rootPx of [13, 16]) {
      const iconRight = SEARCH_ICON_INSET_REM * rootPx + SEARCH_ICON_PX;
      const textLeft =
        SEARCH_ICON_INSET_REM * rootPx + SEARCH_ICON_PX + SEARCH_TEXT_GAP_PX;
      expect(textLeft - iconRight).toBeGreaterThanOrEqual(8);
    }
    expect(GRAPH_SEARCH_INPUT_STYLE).toContain(
      'padding-left: calc(0.625rem + 28px) !important',
    );
  });

  it('uses single-row icon controls and an expandable search overlay in phone mode, with 14px buttons and search left padding', () => {
    TestBed.overrideComponent(GraphToolbarComponent, {
      set: {
        styles: [GRAPH_BUTTON_TEXT_SM_STYLE, GRAPH_SEARCH_INPUT_STYLE],
      },
    });
    const fixture = TestBed.createComponent(GraphToolbarComponent);
    fixture.componentRef.setInput('shownCount', 150);
    fixture.componentRef.setInput('totalMatching', 2798);
    fixture.componentRef.setInput('linkCount', 222);
    fixture.componentRef.setInput('capped', true);
    fixture.componentRef.setInput('canShowMax', true);
    fixture.componentRef.setInput('activeFilterCount', 2);
    fixture.componentRef.setInput('narrow', true);
    fixture.componentRef.setInput('phone', true);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;

    const bar = host.querySelector('[role="toolbar"]') as HTMLElement;
    expect(bar.className).toContain('h-11');
    expect(bar.className).toContain('flex-nowrap');
    expect(
      host
        .querySelector('[data-testid="memory-graph-count"]')
        ?.textContent?.trim(),
    ).toBe('150 · 222 links');
    expect(
      host.querySelector('[data-testid="memory-graph-capped"]'),
    ).toBeNull();
    expect(
      host
        .querySelector('[data-testid="memory-graph-filters"]')
        ?.getAttribute('aria-label'),
    ).toBe('Filters');
    expect(
      host
        .querySelector('[data-testid="memory-graph-summary-btn"]')
        ?.getAttribute('aria-label'),
    ).toBe('Graph summary');
    expect(
      host
        .querySelector('[data-testid="memory-graph-fullscreen"]')
        ?.getAttribute('aria-label'),
    ).toBe('Full screen');

    // Search starts collapsed as an icon button
    expect(
      host.querySelector('[data-testid="memory-graph-search-overlay"]'),
    ).toBeNull();
    const searchToggle = host.querySelector(
      '[data-testid="memory-graph-search-toggle"]',
    ) as HTMLButtonElement;
    expect(searchToggle.getAttribute('aria-label')).toBe('Search memories');
    expect(searchToggle.getAttribute('aria-expanded')).toBe('false');

    searchToggle.click();
    fixture.detectChanges();
    const overlay = host.querySelector(
      '[data-testid="memory-graph-search-overlay"]',
    ) as HTMLElement;
    expect(overlay).toBeTruthy();
    // Normal toolbar controls are replaced while phone search is open (no covered Tab stops)
    expect(
      host.querySelector('[data-testid="memory-graph-filters"]'),
    ).toBeNull();
    expect(
      host.querySelector('[data-testid="memory-graph-search-toggle"]'),
    ).toBeNull();
    expect(
      host.querySelector('[data-testid="memory-graph-summary-btn"]'),
    ).toBeNull();
    expect(
      host.querySelector('[data-testid="memory-graph-fullscreen"]'),
    ).toBeNull();

    const input = overlay.querySelector(
      '[data-testid="memory-graph-search"]',
    ) as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    const paddingLeft = getComputedStyle(input).paddingLeft;
    expect(paddingLeft).toMatch(/^calc\(/);
    expect(paddingLeft).toContain('0.625rem');
    expect(paddingLeft).toContain('28px');
    const searchIconSvg = overlay.querySelector('svg');
    expect(searchIconSvg?.getAttribute('width')).toBe('16');

    // Escape closes strip and restores focus to the re-rendered toggle button
    const esc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(esc);
    fixture.detectChanges();
    expect(esc.defaultPrevented).toBe(true);
    expect(
      host.querySelector('[data-testid="memory-graph-search-overlay"]'),
    ).toBeNull();
    const restoredToggle = host.querySelector(
      '[data-testid="memory-graph-search-toggle"]',
    ) as HTMLButtonElement;
    expect(document.activeElement).toBe(restoredToggle);

    // Active query when collapsed shows a visible count badge and includes query + count in aria-label
    fixture.componentRef.setInput('searchQuery', 'cache');
    fixture.componentRef.setInput('matchCount', 12);
    fixture.detectChanges();
    expect(
      restoredToggle
        .querySelector('[data-testid="memory-graph-search-badge"]')
        ?.textContent?.trim(),
    ).toBe('12');
    expect(restoredToggle.getAttribute('aria-label')).toBe(
      'Search memories, query cache, 12 matches',
    );

    // With query active, Tab order inside toolbar has only [input, Prev, Next, Close search]
    restoredToggle.click();
    fixture.detectChanges();
    const openToolbarFocusables = [
      ...bar.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled])',
      ),
    ];
    expect(openToolbarFocusables.map((el) => el.tagName)).toEqual([
      'INPUT',
      'BUTTON',
      'BUTTON',
      'BUTTON',
    ]);
    expect(openToolbarFocusables[1].textContent?.trim()).toBe('Prev');
    expect(openToolbarFocusables[2].textContent?.trim()).toBe('Next');
    expect(openToolbarFocusables[3].getAttribute('aria-label')).toBe(
      'Close search',
    );

    // Escape on each child (Prev, Next, Close search) stops propagation and restores toggle focus
    for (const index of [1, 2, 3]) {
      const stripButtons = [
        ...bar.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled])',
        ),
      ];
      const child = stripButtons[index];
      child.focus();
      const childEsc = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      const stopSpy = jest.spyOn(childEsc, 'stopPropagation');
      child.dispatchEvent(childEsc);
      fixture.detectChanges();
      expect(childEsc.defaultPrevented).toBe(true);
      expect(stopSpy).toHaveBeenCalled();
      expect(
        host.querySelector('[data-testid="memory-graph-search-overlay"]'),
      ).toBeNull();
      const toggle = host.querySelector(
        '[data-testid="memory-graph-search-toggle"]',
      ) as HTMLButtonElement;
      expect(document.activeElement).toBe(toggle);
      toggle.click();
      fixture.detectChanges();
    }

    // Close via Close button
    (
      host.querySelector(
        'button[aria-label="Close search"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    const finalToggle = host.querySelector(
      '[data-testid="memory-graph-search-toggle"]',
    ) as HTMLButtonElement;
    expect(document.activeElement).toBe(finalToggle);

    const filtersBtn = host.querySelector(
      '[data-testid="memory-graph-filters"]',
    ) as HTMLButtonElement;
    expect(getComputedStyle(filtersBtn).fontSize).toBe('0.875rem');
  });
});
