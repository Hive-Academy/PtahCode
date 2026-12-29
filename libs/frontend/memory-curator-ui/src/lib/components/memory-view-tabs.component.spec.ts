import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Activity, Code2, List, Network } from 'lucide-angular';

import {
  MemoryViewTabsComponent,
  type MemoryViewTab,
} from './memory-view-tabs.component';

@Component({
  standalone: true,
  imports: [MemoryViewTabsComponent],
  template: `
    <ptah-memory-view-tabs
      [tabs]="tabs()"
      [(activeId)]="activeId"
      [routed]="routed()"
      [syncRevision]="syncRevision()"
      ariaLabel="Memory views"
      [fill]="fill()"
      [progressPercent]="progress()"
    >
      @if (showInnerButton()) {
        <div class="panel-body">
          <button type="button">Inner action</button>
        </div>
      } @else {
        <p class="empty-state">No actions yet.</p>
      }
    </ptah-memory-view-tabs>
  `,
})
class HostComponent {
  public readonly tabs = signal<readonly MemoryViewTab[]>([
    {
      id: 'graph',
      label: 'Graph',
      icon: Network,
      meta: { text: '2,798' },
    },
    {
      id: 'list',
      label: 'List',
      icon: List,
      meta: { text: '2,798' },
    },
    {
      id: 'code',
      label: 'Code index',
      icon: Code2,
      separatorBefore: true,
      meta: {
        prefix: '12,408 symbols · ',
        text: 'Indexed',
        shortText: 'Indexed',
        state: 'ok',
        dot: true,
        testId: 'memory-stat-code-index',
      },
    },
    {
      id: 'health',
      label: 'Health',
      icon: Activity,
      meta: {
        text: 'OK',
        shortText: 'OK',
        state: 'ok',
        dot: true,
      },
    },
  ]);
  public readonly activeId = signal<string | null>('graph');
  public readonly routed = signal(false);
  public readonly syncRevision = signal(0);
  public readonly showInnerButton = signal(true);
  public readonly fill = signal(true);
  public readonly progress = signal<number | null>(null);
}

describe('MemoryViewTabsComponent', () => {
  function setup() {
    TestBed.configureTestingModule({ imports: [HostComponent] });
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const tabs = () =>
      Array.from(root.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    return { fixture, root, tabs };
  }

  it('renders tabs with 48 px height, aria-label combining label and meta, and surface-3 + 3px primary active indicator', () => {
    const { root, tabs } = setup();
    const list = tabs();
    expect(list).toHaveLength(4);
    expect(list[0].className).toContain('h-12');
    expect(list[0].className).toContain('surface-3');
    expect(list[0].className).toContain('border-b-primary');
    expect(list[0].className).toContain('font-semibold');
    expect(list[0].getAttribute('aria-selected')).toBe('true');
    expect(list[0].getAttribute('aria-label')).toBe('Graph, 2,798');
    expect(list[2].getAttribute('aria-label')).toBe(
      'Code index, 12,408 symbols · Indexed',
    );
    expect(list[2].className).toContain('ml-3');
    expect(
      list[2].querySelector('[data-testid="memory-view-tab-separator"]'),
    ).not.toBeNull();
    expect(
      list[0].querySelector('[data-testid="memory-view-tab-separator"]'),
    ).toBeNull();
    expect(
      root.querySelector('[data-testid="memory-stat-code-index"]')?.textContent,
    ).toContain('12,408 symbols ·');
  });

  it('supports APG keyboard navigation (ArrowRight, ArrowLeft, Home, End) and scrolls focused tab into view', () => {
    const { fixture, tabs } = setup();
    const scrollCalls: ScrollIntoViewOptions[] = [];
    for (const btn of tabs()) {
      btn.scrollIntoView = jest.fn((opts?: boolean | ScrollIntoViewOptions) => {
        if (typeof opts === 'object' && opts) scrollCalls.push(opts);
      });
    }

    tabs()[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    fixture.detectChanges();
    expect(fixture.componentInstance.activeId()).toBe('list');
    expect(tabs()[1].getAttribute('tabindex')).toBe('0');
    expect(tabs()[0].getAttribute('tabindex')).toBe('-1');
    expect(scrollCalls).toContainEqual({ inline: 'nearest', block: 'nearest' });

    tabs()[1].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'End', bubbles: true }),
    );
    fixture.detectChanges();
    expect(fixture.componentInstance.activeId()).toBe('health');

    tabs()[3].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Home', bubbles: true }),
    );
    fixture.detectChanges();
    expect(fixture.componentInstance.activeId()).toBe('graph');

    tabs()[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
    );
    fixture.detectChanges();
    expect(fixture.componentInstance.activeId()).toBe('health');
  });

  it('applies flex fill when fill=true and overflow-y-auto when fill=false', () => {
    const { fixture, root } = setup();
    const panel = () =>
      root.querySelector('[data-testid="memory-view-tabpanel"]') as HTMLElement;

    expect(panel().classList).toContain('flex');
    expect(panel().classList).toContain('flex-col');
    expect(panel().classList).not.toContain('overflow-y-auto');

    fixture.componentInstance.fill.set(false);
    fixture.detectChanges();
    expect(panel().classList).toContain('overflow-y-auto');
    expect(panel().classList).not.toContain('flex');
  });

  it('renders the 2 px progress line under the tab bar when progressPercent is set', () => {
    const { fixture, root } = setup();
    expect(
      root.querySelector('[data-testid="memory-tab-progress-line"]'),
    ).toBeNull();

    fixture.componentInstance.progress.set(42);
    fixture.detectChanges();
    const bar = root.querySelector(
      '[data-testid="memory-tab-progress-line"]',
    ) as HTMLElement;
    expect(bar).not.toBeNull();
    expect(bar.getAttribute('aria-valuenow')).toBe('42');
    expect((bar.firstElementChild as HTMLElement).style.width).toBe('42%');
  });

  it('uses the high-contrast ptah-focus outline token on view tabs instead of outline-primary', () => {
    const { tabs } = setup();
    for (const btn of tabs()) {
      expect(btn.classList).toContain('focus-visible:outline');
      expect(btn.classList).toContain('focus-visible:outline-2');
      expect(btn.classList).toContain('focus-visible:outline-offset-[-2px]');
      expect(btn.classList).toContain('focus-visible:outline-ptah-focus');
      expect(btn.classList).not.toContain('focus-visible:outline-primary');
    }
  });

  it('gives the fallback tabpanel a visible focus outline and updates tabindex when projected content changes', async () => {
    const { fixture, root } = setup();
    const panel = root.querySelector<HTMLElement>(
      '[data-testid="memory-view-tabpanel"]',
    );
    expect(panel).not.toBeNull();
    expect(panel?.classList).not.toContain('outline-none');
    expect(panel?.classList).toContain('focus-visible:outline');
    expect(panel?.classList).toContain('focus-visible:outline-2');
    expect(panel?.classList).toContain('focus-visible:outline-offset-[-2px]');
    expect(panel?.classList).toContain('focus-visible:outline-ptah-focus');
    expect(panel?.getAttribute('tabindex')).toBe('-1');

    // Removing the inner button asynchronously makes the panel itself focusable.
    fixture.componentInstance.showInnerButton.set(false);
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
    expect(panel?.getAttribute('tabindex')).toBe('0');

    // Re-adding a focusable control asynchronously drops panel tabindex back to -1.
    fixture.componentInstance.showInnerButton.set(true);
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
    expect(panel?.getAttribute('tabindex')).toBe('-1');
  });

  it('gives the overflow chevron button an accessible name without aria-hidden', () => {
    const { fixture, root } = setup();
    const tabsComp = fixture.debugElement.children[0]
      .componentInstance as unknown as {
      canScrollRight: { set(v: boolean): void };
    };
    tabsComp.canScrollRight.set(true);
    fixture.detectChanges();

    const chevron = root.querySelector<HTMLButtonElement>(
      '[data-testid="memory-view-tabs-chevron"]',
    );
    expect(chevron).not.toBeNull();
    expect(chevron?.getAttribute('aria-hidden')).toBeNull();
    expect(chevron?.getAttribute('aria-label')).toBe('Scroll views right');
    expect(
      chevron?.querySelector('lucide-angular')?.getAttribute('aria-hidden'),
    ).toBe('true');
  });

  it('keeps activeId unchanged in routed mode and restores focus on canceled navigation', () => {
    const { fixture, tabs } = setup();
    fixture.componentInstance.routed.set(true);
    fixture.detectChanges();

    tabs()[1].focus();
    tabs()[1].click();
    fixture.detectChanges();

    expect(fixture.componentInstance.activeId()).toBe('graph');
    expect(tabs()[0].getAttribute('aria-selected')).toBe('true');

    fixture.componentInstance.syncRevision.update((n) => n + 1);
    fixture.detectChanges();
    expect(document.activeElement).toBe(tabs()[0]);
  });

  it('sets overflow-y-hidden on the tab list while keeping horizontal scroll hidden-scrollbar classes', () => {
    const { root } = setup();
    const tablist = root.querySelector<HTMLElement>(
      '[data-testid="memory-view-tablist"]',
    );
    expect(tablist).not.toBeNull();
    expect(tablist?.classList).toContain('overflow-x-auto');
    expect(tablist?.classList).toContain('overflow-y-hidden');
    expect(tablist?.classList).toContain('[scrollbar-width:none]');
    expect(tablist?.classList).toContain('[&::-webkit-scrollbar]:hidden');
  });

  it('steps down tab meta density below needed width (full -> short -> compact) before showing chevron fallback', () => {
    const { fixture, root } = setup();
    const tablist = root.querySelector<HTMLElement>(
      '[data-testid="memory-view-tablist"]',
    );
    expect(tablist).not.toBeNull();
    if (!tablist) return;
    const tabsComp = fixture.debugElement.children[0]
      .componentInstance as unknown as {
      tabDensity: () => 'full' | 'short' | 'compact';
      updateOverflow: () => void;
    };

    let availableWidth = 1200;
    Object.defineProperty(tablist, 'clientWidth', {
      configurable: true,
      get: () => availableWidth,
    });
    Object.defineProperty(tablist, 'scrollWidth', {
      configurable: true,
      get: () => {
        const d = tabsComp.tabDensity();
        if (d === 'full') return 1049;
        if (d === 'short') return 860;
        return 560;
      },
    });

    // Wide desktop: full meta fits.
    tabsComp.updateOverflow();
    fixture.detectChanges();
    expect(tabsComp.tabDensity()).toBe('full');
    expect(
      root.querySelector('[data-testid="memory-stat-code-index"]')?.textContent,
    ).toContain('12,408 symbols ·');
    expect(
      root.querySelector('[data-testid="memory-view-tabs-chevron"]'),
    ).toBeNull();

    // 1280x800 pane (911 px < 1,049 px): steps down to short meta (no prefix), all tabs visible, no chevron.
    availableWidth = 911;
    tabsComp.updateOverflow();
    fixture.detectChanges();
    expect(tabsComp.tabDensity()).toBe('short');
    const codeMeta = root.querySelector<HTMLElement>(
      '[data-testid="memory-stat-code-index"]',
    );
    expect(codeMeta?.classList).not.toContain('hidden');
    expect(codeMeta?.textContent?.trim()).toBe('Indexed');
    expect(
      root.querySelector('[data-testid="memory-view-tabs-chevron"]'),
    ).toBeNull();

    // Narrower pane (700 px < 860 px): steps down to compact (icon + label only, meta hidden), no chevron.
    availableWidth = 700;
    tabsComp.updateOverflow();
    fixture.detectChanges();
    expect(tabsComp.tabDensity()).toBe('compact');
    expect(codeMeta?.classList).toContain('hidden');
    expect(
      root.querySelector('[data-testid="memory-view-tabs-chevron"]'),
    ).toBeNull();

    // Phone (374 px < 560 px): chevron appears only as the last fallback.
    availableWidth = 374;
    tabsComp.updateOverflow();
    fixture.detectChanges();
    expect(tabsComp.tabDensity()).toBe('compact');
    expect(
      root.querySelector('[data-testid="memory-view-tabs-chevron"]'),
    ).not.toBeNull();

    // Widening back to 1200 px restores full density.
    availableWidth = 1200;
    tabsComp.updateOverflow();
    fixture.detectChanges();
    tabsComp.updateOverflow();
    fixture.detectChanges();
    expect(tabsComp.tabDensity()).toBe('full');
  });

  it('honors prefers-reduced-motion when clicking the overflow chevron button', () => {
    const { fixture, root } = setup();
    const tablist = root.querySelector<HTMLElement>(
      '[data-testid="memory-view-tablist"]',
    );
    expect(tablist).not.toBeNull();
    if (!tablist) return;

    const scrollBySpy = jest.fn();
    tablist.scrollBy = scrollBySpy;

    const tabsComp = fixture.debugElement.children[0]
      .componentInstance as unknown as {
      canScrollRight: { set(v: boolean): void };
    };
    tabsComp.canScrollRight.set(true);
    fixture.detectChanges();

    const chevron = root.querySelector<HTMLButtonElement>(
      '[data-testid="memory-view-tabs-chevron"]',
    );
    expect(chevron).not.toBeNull();

    const origMatchMedia = window.matchMedia;
    let reduced = false;
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)' ? reduced : false,
      media: query,
      onchange: null,
      addListener: jest.fn(),
      removeListener: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));

    try {
      chevron?.click();
      expect(scrollBySpy).toHaveBeenLastCalledWith({
        left: 160,
        behavior: 'smooth',
      });

      // jsdom has no layout, so the click's overflow update clears the flag.
      tabsComp.canScrollRight.set(true);
      fixture.detectChanges();
      reduced = true;
      root
        .querySelector<HTMLButtonElement>(
          '[data-testid="memory-view-tabs-chevron"]',
        )
        ?.click();
      expect(scrollBySpy).toHaveBeenLastCalledWith({
        left: 160,
        behavior: 'instant',
      });
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it('puts the scroll button in its own column so it never covers a tab', () => {
    const { fixture, root } = setup();
    const tablist = root.querySelector<HTMLElement>(
      '[data-testid="memory-view-tablist"]',
    );
    expect(tablist).not.toBeNull();
    if (!tablist) return;
    const scrollBySpy = jest.fn();
    tablist.scrollBy = scrollBySpy;
    const tabsComp = fixture.debugElement.children[0]
      .componentInstance as unknown as {
      canScrollLeft: { set(v: boolean): void };
      canScrollRight: { set(v: boolean): void };
    };

    // No overflow: no reserved column.
    expect(
      root.querySelector('[data-testid="memory-view-tabs-scroll-slot"]'),
    ).toBeNull();

    tabsComp.canScrollRight.set(true);
    fixture.detectChanges();
    const slot = root.querySelector<HTMLElement>(
      '[data-testid="memory-view-tabs-scroll-slot"]',
    );
    const chevron = root.querySelector<HTMLButtonElement>(
      '[data-testid="memory-view-tabs-chevron"]',
    );
    expect(slot).not.toBeNull();
    expect(chevron).not.toBeNull();
    // The column is a flex sibling of the tab list, not an overlay on it.
    expect(slot?.parentElement).toBe(tablist.parentElement);
    expect(slot?.classList).toContain('shrink-0');
    expect(slot?.classList).not.toContain('absolute');
    expect(tablist.contains(chevron)).toBe(false);
    expect(tablist.classList).toContain('min-w-0');
    expect(tablist.classList).toContain('flex-1');
    expect(tablist.classList).not.toContain('pr-9');

    // At the end of the list the column stays (no layout jump) and scrolls back.
    tabsComp.canScrollRight.set(false);
    tabsComp.canScrollLeft.set(true);
    fixture.detectChanges();
    const back = root.querySelector<HTMLButtonElement>(
      '[data-testid="memory-view-tabs-chevron"]',
    );
    expect(back?.getAttribute('aria-label')).toBe('Scroll views left');
    expect(
      root.querySelector('[data-testid="memory-view-tabs-fade-right"]'),
    ).toBeNull();
    back?.click();
    expect(scrollBySpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ left: -160 }),
    );
  });

  it('gives phone tabs and the scroll button a touch height of at least 44 px', () => {
    const { fixture, root, tabs } = setup();
    const tablist = root.querySelector<HTMLElement>(
      '[data-testid="memory-view-tablist"]',
    );
    expect(tablist?.classList).toContain('max-sm:h-11');
    expect(tablist?.classList).not.toContain('max-sm:h-10');
    for (const tab of tabs()) {
      expect(tab.classList).toContain('max-sm:h-11');
      expect(tab.classList).not.toContain('max-sm:h-10');
    }

    const tabsComp = fixture.debugElement.children[0]
      .componentInstance as unknown as {
      canScrollRight: { set(v: boolean): void };
    };
    tabsComp.canScrollRight.set(true);
    fixture.detectChanges();
    const chevron = root.querySelector<HTMLButtonElement>(
      '[data-testid="memory-view-tabs-chevron"]',
    );
    // h-11 / w-11 = 2.75rem = 44 px; desktop keeps the 48 px bar height.
    expect(chevron?.classList).toContain('max-sm:h-11');
    expect(chevron?.classList).toContain('h-12');
    expect(chevron?.classList).toContain('w-11');
    expect(chevron?.classList).not.toContain('size-7');
  });
});
