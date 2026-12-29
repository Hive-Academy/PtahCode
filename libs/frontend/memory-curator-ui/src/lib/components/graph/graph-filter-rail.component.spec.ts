import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DEFAULT_GRAPH_FILTERS,
  DEFAULT_GRAPH_VIEW,
  MemoryGraphStateService,
} from '../../services/memory-graph-state.service';
import { GraphFilterRailComponent } from './graph-filter-rail.component';
import {
  GRAPH_BUTTON_TEXT_SM_STYLE,
  GRAPH_HEADING_FOCUS_STYLE,
  GRAPH_MODE_PILL_STYLE,
} from './memory-graph-view.helpers';

class MockGraphState {
  public readonly filters = signal(DEFAULT_GRAPH_FILTERS);
  public readonly view = signal(DEFAULT_GRAPH_VIEW);
  public readonly semanticAvailable = signal(false);
  public readonly edges = signal([]);
  public readonly edgeCounts = signal({ semantic: 3, subject: 4, session: 5 });
  public readonly sessions = signal(['s1']);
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

    // Cluster by only appears in Clusters mode
    expect(
      root.querySelector('ptah-select[labelledBy="graph-cluster-by-label"]'),
    ).toBeNull();
    const modeButtons = root.querySelectorAll(
      '[data-testid="memory-graph-mode"] [role="radio"]',
    );
    expect(modeButtons[0].getAttribute('aria-checked')).toBe('true');
    expect(modeButtons[0].textContent).toContain('✓');
    (modeButtons[1] as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(state.patchView).toHaveBeenCalledWith({ mode: 'clusters' });
    expect(
      root.querySelector('ptah-select[labelledBy="graph-cluster-by-label"]'),
    ).toBeTruthy();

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

  it('keeps the Clusters label rendered and non-wrapping when Clusters mode is selected', () => {
    const state = new MockGraphState();
    TestBed.configureTestingModule({
      providers: [{ provide: MemoryGraphStateService, useValue: state }],
    });
    TestBed.overrideComponent(GraphFilterRailComponent, {
      set: {
        styles: [
          GRAPH_BUTTON_TEXT_SM_STYLE,
          GRAPH_HEADING_FOCUS_STYLE,
          GRAPH_MODE_PILL_STYLE,
        ],
      },
    });
    const fixture = TestBed.createComponent(GraphFilterRailComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const modeButtons = root.querySelectorAll<HTMLButtonElement>(
      '[data-testid="memory-graph-mode"] [role="radio"]',
    );
    const clustersBtn = modeButtons[1];
    clustersBtn.click();
    fixture.detectChanges();

    expect(clustersBtn.getAttribute('aria-checked')).toBe('true');
    expect(clustersBtn.textContent).toContain('✓');
    expect(clustersBtn.textContent).toContain('Clusters');
    const labelSpan = [...clustersBtn.querySelectorAll('span')].find(
      (s) => s.textContent?.trim() === 'Clusters',
    );
    expect(labelSpan).toBeTruthy();
    expect(getComputedStyle(labelSpan as HTMLElement).display).not.toBe('none');
    expect(getComputedStyle(clustersBtn).flexWrap).toBe('nowrap');
    expect(getComputedStyle(clustersBtn).paddingLeft).toBe('0.75rem');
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
