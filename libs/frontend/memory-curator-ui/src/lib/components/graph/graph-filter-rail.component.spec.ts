import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DEFAULT_GRAPH_FILTERS,
  DEFAULT_GRAPH_VIEW,
  MemoryGraphStateService,
} from '../../services/memory-graph-state.service';
import type { GroupAssignment } from './grouping/group.types';
import { GraphFilterRailComponent } from './graph-filter-rail.component';
import {
  GRAPH_BUTTON_TEXT_SM_STYLE,
  GRAPH_HEADING_FOCUS_STYLE,
} from './memory-graph-view.helpers';

class MockGraphState {
  public readonly filters = signal(DEFAULT_GRAPH_FILTERS);
  public readonly view = signal(DEFAULT_GRAPH_VIEW);
  public readonly semanticAvailable = signal(false);
  public readonly edges = signal([]);
  public readonly edgeCounts = signal({ semantic: 3, subject: 4, session: 5 });
  public readonly sessions = signal(['s1']);
  public readonly groupAssignment = signal<GroupAssignment | null>(null);
  public readonly groupsPending = signal(false);
  public readonly groupsFailed = signal(false);
  public readonly patchFilters = jest.fn(
    (patch: Partial<typeof DEFAULT_GRAPH_FILTERS>) =>
      this.filters.update((value) => ({ ...value, ...patch })),
  );
  public readonly patchView = jest.fn(
    (patch: Partial<typeof DEFAULT_GRAPH_VIEW>) =>
      this.view.update((value) => ({ ...value, ...patch })),
  );
  public readonly resetFilters = jest.fn(() =>
    this.filters.set(DEFAULT_GRAPH_FILTERS),
  );
}

describe('GraphFilterRailComponent', () => {
  it('shows link counts with hidden label, disables semantic links, patches view & filters, and resets', () => {
    const state = new MockGraphState();
    TestBed.configureTestingModule({
      providers: [{ provide: MemoryGraphStateService, useValue: state }],
    });
    const fixture = TestBed.createComponent(GraphFilterRailComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    expect(root.textContent).toContain('Similar meaning');
    expect(root.textContent).toContain('3');
    expect(
      (
        root.querySelector(
          '[data-testid="memory-graph-edge-semantic"]',
        ) as HTMLInputElement
      ).disabled,
    ).toBe(true);

    // Turning off a non-zero edge kind shows "(hidden)" while keeping its count
    (
      root.querySelector(
        '[data-testid="memory-graph-edge-subject"]',
      ) as HTMLInputElement
    ).click();
    fixture.detectChanges();
    expect(state.patchFilters).toHaveBeenCalled();
    expect(root.textContent).toContain('4 (hidden)');

    // Session select shows "All sessions" when sessionId is null
    const sessionSelect = root.querySelector(
      'ptah-select[labelledBy="graph-session-label"]',
    );
    expect(sessionSelect?.textContent).toContain('All sessions');

    // Group by starts at None, with no collapse switch; choosing a way to group shows it.
    expect(
      root.querySelector('ptah-select[labelledBy="graph-group-by-label"]')
        ?.textContent,
    ).toContain('None');
    expect(
      root.querySelector('[data-testid="memory-graph-collapse"]'),
    ).toBeNull();
    state.view.update((value) => ({ ...value, groupBy: 'subject' }));
    fixture.detectChanges();
    const collapse = root.querySelector(
      '[data-testid="memory-graph-collapse"]',
    ) as HTMLInputElement;
    collapse.click();
    expect(state.patchView).toHaveBeenCalledWith({ collapse: true });

    // Freeze & Re-run layout
    let relayouts = 0;
    fixture.componentInstance.relayout.subscribe(() => relayouts++);
    (
      root.querySelector(
        '[data-testid="memory-graph-relayout"]',
      ) as HTMLButtonElement
    ).click();
    expect(relayouts).toBe(1);
    const freeze = root.querySelector(
      '[data-testid="memory-graph-freeze"]',
    ) as HTMLButtonElement;
    freeze.click();
    fixture.detectChanges();
    expect(state.patchView).toHaveBeenCalledWith({ frozen: true });
    expect(freeze.getAttribute('aria-pressed')).toBe('true');

    // Show labels & Pinned only
    const labels = [...root.querySelectorAll('label')].find((item) =>
      item.textContent?.includes('Show labels'),
    );
    (labels?.querySelector('input') as HTMLInputElement).click();
    expect(state.patchView).toHaveBeenCalledWith({ showLabels: true });
    const pinned = [...root.querySelectorAll('label')].find((item) =>
      item.textContent?.includes('Pinned only'),
    );
    (pinned?.querySelector('input') as HTMLInputElement).click();
    expect(state.filters().pinnedOnly).toBe(true);

    [...root.querySelectorAll('button')]
      .find((item) => item.textContent?.trim() === 'Reset filters')
      ?.click();
    expect(state.resetFilters).toHaveBeenCalled();
  });

  it('keeps the final tier selected with capitalized chip labels', () => {
    const state = new MockGraphState();
    state.filters.set({ ...DEFAULT_GRAPH_FILTERS, tiers: ['core'] });
    TestBed.configureTestingModule({
      providers: [{ provide: MemoryGraphStateService, useValue: state }],
    });
    const fixture = TestBed.createComponent(GraphFilterRailComponent);
    fixture.detectChanges();
    const button = [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll('button'),
    ].find((item) => item.textContent?.includes('Core'));
    expect(button?.textContent).toContain('✓');
    button?.click();
    expect(state.filters().tiers).toEqual(['core']);
  });

  it('renders dialog role and Done button in sheet mode', () => {
    const state = new MockGraphState();
    TestBed.configureTestingModule({
      providers: [{ provide: MemoryGraphStateService, useValue: state }],
    });
    TestBed.overrideComponent(GraphFilterRailComponent, {
      set: { styles: [GRAPH_BUTTON_TEXT_SM_STYLE, GRAPH_HEADING_FOCUS_STYLE] },
    });
    const fixture = TestBed.createComponent(GraphFilterRailComponent);
    fixture.componentRef.setInput('panelMode', 'sheet');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const aside = root.querySelector('[data-testid="memory-graph-rail"]');
    expect(aside?.getAttribute('role')).toBe('dialog');
    let closed = 0;
    fixture.componentInstance.closed.subscribe(() => closed++);
    const done = [...root.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Done',
    );
    expect(getComputedStyle(done as HTMLElement).fontSize).toBe('0.875rem');
    const relayoutBtn = root.querySelector(
      '[data-testid="memory-graph-relayout"]',
    ) as HTMLElement;
    expect(getComputedStyle(relayoutBtn).fontSize).toBe('0.875rem');
    done?.click();
    expect(closed).toBe(1);
  });

  it('tells how many groups there are among the loaded memories, or that topics are pending or failed', () => {
    const state = new MockGraphState();
    state.view.set({ ...DEFAULT_GRAPH_VIEW, groupBy: 'topic' });
    TestBed.configureTestingModule({
      providers: [{ provide: MemoryGraphStateService, useValue: state }],
    });
    const fixture = TestBed.createComponent(GraphFilterRailComponent);
    state.groupsPending.set(true);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain('Finding topics');

    state.groupsPending.set(false);
    state.groupAssignment.set({
      key: 'topic',
      groups: [],
      byNode: new Map(),
      loaded: 1500,
    });
    fixture.detectChanges();
    expect(root.textContent).toContain(
      '0 groups among the 1,500 loaded memories',
    );

    state.groupAssignment.set(null);
    state.groupsFailed.set(true);
    fixture.detectChanges();
    expect(root.textContent).toContain('Topics could not be found');
  });

  describe('Created control', () => {
    function setup() {
      const state = new MockGraphState();
      TestBed.configureTestingModule({
        providers: [{ provide: MemoryGraphStateService, useValue: state }],
      });
      const mount = () => {
        const fixture = TestBed.createComponent(GraphFilterRailComponent);
        fixture.detectChanges();
        return fixture;
      };
      return { state, mount };
    }
    type Rail = ReturnType<ReturnType<typeof setup>['mount']>;
    const created = (fixture: Rail): string | undefined =>
      (fixture.nativeElement as HTMLElement)
        .querySelector('ptah-select[labelledBy="graph-created-label"] button')
        ?.textContent?.trim();
    const popover = (fixture: Rail): Element | null =>
      (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="memory-graph-created-popover"]',
      );

    it('keeps the picked preset when the rail is closed and opened again', () => {
      const { mount } = setup();
      const first = mount();
      first.componentInstance['onCreatedPreset']('7d');
      first.detectChanges();
      expect(created(first)).toContain('Last 7 days');
      first.destroy();

      expect(created(mount())).toContain('Last 7 days');
    });

    it('returns to All time when the range is cleared or reset from outside the rail', () => {
      const { state, mount } = setup();
      const fixture = mount();
      const pickRange = (): void => {
        fixture.componentInstance['onCreatedPreset']('custom');
        fixture.componentInstance['onCustomRange']({ from: 10, to: 20 });
        fixture.componentInstance.closeCreatedPopover();
        fixture.detectChanges();
        expect(created(fixture)).toContain('Custom');
        expect(fixture.nativeElement.textContent).toContain('Adjust range');
      };

      pickRange();
      state.patchFilters({ createdFrom: null, createdTo: null });
      fixture.detectChanges();
      expect(created(fixture)).toContain('All time');
      expect(fixture.nativeElement.textContent).not.toContain('Adjust range');

      pickRange();
      state.resetFilters();
      fixture.detectChanges();
      expect(created(fixture)).toContain('All time');
    });

    it('keeps Custom while its popover is open and has no range yet', () => {
      const { mount } = setup();
      const fixture = mount();
      fixture.componentInstance['onCreatedPreset']('custom');
      fixture.detectChanges();
      expect(created(fixture)).toContain('Custom');
      expect(popover(fixture)).not.toBeNull();

      fixture.componentInstance.closeCreatedPopover();
      fixture.detectChanges();
      expect(popover(fixture)).toBeNull();
      expect(created(fixture)).toContain('All time');
    });
  });
});
