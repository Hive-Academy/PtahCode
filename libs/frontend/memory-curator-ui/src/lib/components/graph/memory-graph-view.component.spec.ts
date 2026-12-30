import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { AppStateManager } from '@ptah-extension/core';
import type {
  MemoryGraphNodeWire,
  MemoryGraphResult,
  MemoryWire,
} from '@ptah-extension/shared';
import {
  MemoryGraphStateService,
  DEFAULT_GRAPH_FILTERS,
  DEFAULT_GRAPH_VIEW,
} from '../../services/memory-graph-state.service';
import { MemoryRpcService } from '../../services/memory-rpc.service';
import { MemoryStateService } from '../../services/memory-state.service';
import type { GroupAssignment } from './grouping/group.types';
import { FakeGraphRenderer } from './renderer/fake-graph-renderer';
import { GRAPH_RENDERER_FACTORY } from './renderer/graph-renderer.token';
import { MemoryGraphViewComponent } from './memory-graph-view.component';
import { MemoryGraphCanvasComponent } from './memory-graph-canvas.component';

const node = (id: string, pinned = false): MemoryGraphNodeWire => ({
  id,
  subject: id,
  preview: `Preview ${id}`,
  tier: 'core',
  kind: 'fact',
  salience: 0.7,
  hits: 2,
  pinned,
  sessionId: 's1',
  workspaceRoot: '/ws',
  createdAt: 1,
  lastUsedAt: 1,
});
const result: MemoryGraphResult = {
  nodes: [node('a'), node('b')],
  edges: [{ source: 'a', target: 'b', kind: 'subject', weight: 1 }],
  totalMatching: 2,
  capped: false,
  semanticAvailable: true,
  edgeCap: 900,
};
class MockGraphState {
  public readonly filters = signal(DEFAULT_GRAPH_FILTERS);
  public readonly result = signal<MemoryGraphResult | null>(result);
  public readonly loading = signal(false);
  public readonly error = signal<string | null>(null);
  public readonly selectedIds = signal<readonly string[]>([]);
  public readonly searchQuery = signal('');
  public readonly view = signal(DEFAULT_GRAPH_VIEW);
  public readonly filtersOpen = signal<boolean | null>(null);
  public readonly nodes = computed(() => this.result()?.nodes ?? []);
  public readonly edges = computed(() => this.result()?.edges ?? []);
  public readonly capped = computed(() => this.result()?.capped ?? false);
  public readonly totalMatching = computed(
    () => this.result()?.totalMatching ?? 0,
  );
  public readonly semanticAvailable = computed(
    () => this.result()?.semanticAvailable ?? true,
  );
  // prettier-ignore
  public readonly selectedNodes = computed(() => this.selectedIds().flatMap(id => this.nodes().filter(item => item.id === id)));
  // prettier-ignore
  public readonly matchIds = computed(() => new Set(this.nodes().filter(item => item.subject?.includes(this.searchQuery())).map(item => item.id)));
  public readonly sessions = computed(() => ['s1']);
  public readonly groupAssignment = signal<GroupAssignment | null>(null);
  public readonly groupsPending = signal(false);
  public readonly groupsFailed = signal(false);
  public readonly openGroupId = signal<string | null>(null);
  public readonly focusSteps = signal<0 | 1 | 2 | 3>(0);
  public readonly focusDistances = signal<ReadonlyMap<string, number> | null>(
    null,
  );
  public readonly markers = signal({
    byNode: new Map<string, readonly string[]>(),
    counts: { 'near-duplicate': 0, isolated: 0, old: 0 },
  });
  public readonly activeMarkers = signal<ReadonlySet<string>>(new Set());
  public readonly markerRingIds = signal<ReadonlySet<string> | null>(null);
  public readonly openGroup = jest.fn((id: string | null) =>
    this.openGroupId.set(id),
  );
  public readonly setFocusSteps = jest.fn((steps: 0 | 1 | 2 | 3) =>
    this.focusSteps.set(steps),
  );
  public readonly toggleMarker = jest.fn();
  public readonly revealMemory = jest.fn();
  public readonly edgeCounts = computed(() => ({
    semantic: 0,
    subject: this.edges().length,
    session: 0,
  }));
  public readonly activeFilterCount = computed(() =>
    this.isDefaultFilters() ? 0 : 1,
  );
  public readonly isDefaultFilters = computed(
    () => this.filters().tiers.length === 0,
  );
  public readonly refresh = jest.fn().mockResolvedValue(undefined);
  public readonly showUpToMax = jest.fn().mockResolvedValue(undefined);
  public readonly setFiltersOpen = jest.fn((open: boolean) =>
    this.filtersOpen.set(open),
  );
  public readonly patchFilters = jest.fn(
    (patch: Partial<typeof DEFAULT_GRAPH_FILTERS>) =>
      this.filters.update((old) => ({ ...old, ...patch })),
  );
  public readonly resetFilters = jest.fn(() =>
    this.filters.set(DEFAULT_GRAPH_FILTERS),
  );
  public readonly patchView = jest.fn(
    (patch: Partial<typeof DEFAULT_GRAPH_VIEW>) =>
      this.view.update((old) => ({ ...old, ...patch })),
  );
  public readonly setSearchQuery = jest.fn((value: string) =>
    this.searchQuery.set(value),
  );
  public readonly select = jest.fn((id: string, additive = false) =>
    this.selectedIds.set(additive ? [...this.selectedIds(), id] : [id]),
  );
  public readonly clearSelection = jest.fn(() => this.selectedIds.set([]));
  public readonly patchNode = jest.fn(
    (id: string, patch: Partial<MemoryGraphNodeWire>) =>
      this.result.update((old) =>
        old
          ? {
              ...old,
              nodes: old.nodes.map((item) =>
                item.id === id ? { ...item, ...patch } : item,
              ),
            }
          : old,
      ),
  );
  public readonly removeNodes = jest.fn((ids: readonly string[]) => {
    this.result.update((old) =>
      old
        ? { ...old, nodes: old.nodes.filter((item) => !ids.includes(item.id)) }
        : old,
    );
    this.selectedIds.set(this.selectedIds().filter((id) => !ids.includes(id)));
  });
}
describe('MemoryGraphViewComponent', () => {
  let state: MockGraphState;
  let memory: {
    error: ReturnType<typeof signal<string | null>>;
    pin: jest.Mock;
    unpin: jest.Mock;
    forget: jest.Mock;
  };
  let rpc: { get: jest.Mock };
  let renderer: FakeGraphRenderer;
  let fixture: ReturnType<
    typeof TestBed.createComponent<MemoryGraphViewComponent>
  >;
  let root: HTMLElement;
  const find = (id: string): HTMLElement | null =>
    root.querySelector(`[data-testid="${id}"]`);
  const button = (label: string): HTMLButtonElement | undefined =>
    [...root.querySelectorAll('button')].find(
      (item) => item.textContent?.trim() === label,
    );
  const flush = async (): Promise<void> => {
    await Promise.resolve();
    fixture.detectChanges();
    await Promise.resolve();
    fixture.detectChanges();
  };
  beforeEach(() => {
    window.matchMedia = jest.fn().mockReturnValue({
      matches: false,
      addListener: jest.fn(),
      removeListener: jest.fn(),
    });
    state = new MockGraphState();
    memory = {
      error: signal<string | null>(null),
      pin: jest.fn().mockResolvedValue(true),
      unpin: jest.fn().mockResolvedValue(true),
      forget: jest.fn().mockResolvedValue(true),
    };
    rpc = { get: jest.fn().mockResolvedValue({ memory: null, chunks: [] }) };
    renderer = new FakeGraphRenderer();
    TestBed.configureTestingModule({
      providers: [
        { provide: MemoryGraphStateService, useValue: state },
        { provide: MemoryStateService, useValue: memory },
        { provide: MemoryRpcService, useValue: rpc },
        {
          provide: AppStateManager,
          useValue: { workspaceInfo: signal({ path: '/ws' }) },
        },
        { provide: GRAPH_RENDERER_FACTORY, useValue: async () => renderer },
      ],
    });
    fixture = TestBed.createComponent(MemoryGraphViewComponent);
    root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  });
  afterEach(() => fixture.destroy());

  it('renders the root and graph count', () => {
    expect(find('memory-graph-view')).toBeTruthy();
    expect(find('memory-graph-count')?.textContent).toContain(
      '2 memories · 1 links',
    );
  });
  it('refreshes after render', async () => {
    await flush();
    expect(state.refresh).toHaveBeenCalled();
  });
  it('shows loading', () => {
    state.result.set(null);
    state.loading.set(true);
    fixture.detectChanges();
    expect(find('memory-graph-loading')?.textContent).toContain(
      'Loading memory graph',
    );
  });
  it('shows empty', () => {
    state.result.set({ ...result, nodes: [], edges: [] });
    fixture.detectChanges();
    expect(find('memory-graph-empty')).toBeTruthy();
  });
  it('resets filtered empty', () => {
    state.result.set({ ...result, nodes: [] });
    state.filters.set({ ...DEFAULT_GRAPH_FILTERS, tiers: ['core'] });
    fixture.detectChanges();
    expect(find('memory-graph-filtered-empty')?.textContent).toContain(
      'No memories match these filters.',
    );
    button('Reset filters')?.click();
    expect(state.resetFilters).toHaveBeenCalled();
  });
  it('raises cap and hides Show up to 1,500 at maximum', () => {
    fixture.componentInstance['frameWidth'].set(1280);
    state.result.set({ ...result, capped: true, totalMatching: 2798 });
    fixture.detectChanges();
    expect(find('memory-graph-count')?.textContent?.trim()).toBe(
      '2 of 2,798 memories · 1 links shown',
    );
    expect(find('memory-graph-capped')?.textContent?.trim()).toBe(
      'Show up to 1,500',
    );
    button('Show up to 1,500')?.click();
    expect(state.showUpToMax).toHaveBeenCalled();

    state.filters.set({ ...DEFAULT_GRAPH_FILTERS, maxNodes: 1500 });
    fixture.detectChanges();
    expect(find('memory-graph-capped')).toBeNull();
  });
  it('emits openHealth', () => {
    const emit = jest.fn();
    fixture.componentInstance.openHealth.subscribe(emit);
    state.result.set({ ...result, semanticAvailable: false });
    fixture.detectChanges();
    expect(find('memory-graph-vec-off')?.textContent).toContain(
      'Semantic links are unavailable.',
    );
    button('Open Health')?.click();
    expect(emit).toHaveBeenCalled();
  });
  it('retries RPC error', () => {
    state.error.set('Error');
    fixture.detectChanges();
    expect(find('memory-graph-error')).toBeTruthy();
    expect(find('memory-graph-canvas')).toBeTruthy();
    button('Retry')?.click();
    expect(state.refresh).toHaveBeenCalled();
  });
  it('shows renderer error', () => {
    fixture.debugElement
      .query(By.directive(MemoryGraphCanvasComponent))
      .componentInstance.rendererError.emit('Renderer unavailable');
    fixture.detectChanges();
    expect(find('memory-graph-renderer-error')?.textContent).toContain(
      'Renderer unavailable',
    );
  });
  it('sends search input to state', () => {
    const input = find('memory-graph-search') as HTMLInputElement;
    input.value = 'a';
    input.dispatchEvent(new Event('input'));
    expect(state.setSearchQuery).toHaveBeenCalledWith('a');
  });
  it('highlights search matches', async () => {
    state.searchQuery.set('a');
    await flush();
    expect(
      renderer.calls.some(
        (call) =>
          call.method === 'setHighlight' &&
          (call.args[0] as Set<string>)?.has('a'),
      ),
    ).toBe(true);
  });
  it('selects a node from the canvas', async () => {
    await flush();
    renderer.emit('nodeClick', { id: 'a', additive: false });
    expect(state.select).toHaveBeenCalledWith('a', false);
  });
  it('opens the group of a bubble instead of selecting it', async () => {
    state.groupAssignment.set({
      key: 'kind',
      loaded: 2,
      groups: [
        {
          id: 'fact',
          label: 'Fact',
          count: 2,
          nodeIds: ['a', 'b'],
          other: false,
        },
      ],
      byNode: new Map([
        ['a', 'fact'],
        ['b', 'fact'],
      ]),
    });
    state.view.update((view) => ({
      ...view,
      groupBy: 'kind',
      collapse: true,
    }));
    fixture.detectChanges();
    await flush();
    const bubbleId = fixture.debugElement
      .query(By.directive(MemoryGraphCanvasComponent))
      .componentInstance.model()
      .nodes.find((item: { bubble?: unknown }) => item.bubble)?.id;
    expect(bubbleId).toBeDefined();
    renderer.emit('nodeClick', { id: bubbleId, additive: false });
    expect(state.openGroup).toHaveBeenCalledWith('fact');
    expect(state.select).not.toHaveBeenCalled();
  });
  describe('Enter on a group bubble', () => {
    const memoryGroup = (id: string, label: string, nodeId: string) => ({
      id,
      label,
      count: 1,
      nodeIds: [nodeId],
      other: false,
    });
    const press = (key: string): void => {
      find('memory-graph-canvas')?.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      );
    };
    /** Steps through the canvas with the keyboard until a bubble has the focus. */
    const focusBubble = (): void => {
      const live = (): string =>
        find('memory-graph-live')?.textContent?.trim() ?? '';
      for (let i = 0; i < 2 && !live().includes('Press Enter'); i++) {
        press('n');
        fixture.detectChanges();
      }
      expect(live()).toContain('Press Enter to open it.');
    };
    beforeEach(async () => {
      state.groupAssignment.set({
        key: 'kind',
        loaded: 2,
        groups: [
          memoryGroup('fact', 'Fact', 'a'),
          memoryGroup('event', 'Event', 'b'),
        ],
        byNode: new Map([
          ['a', 'fact'],
          ['b', 'event'],
        ]),
      });
      state.view.update((view) => ({
        ...view,
        groupBy: 'kind',
        collapse: true,
      }));
      state.openGroupId.set('fact');
      await flush();
      find('memory-graph-canvas')?.focus();
    });

    it('opens the group and leaves no focus request for a later click', async () => {
      focusBubble();
      press('Enter');
      await flush();
      expect(state.openGroup).toHaveBeenCalledWith('event');
      expect(state.select).not.toHaveBeenCalled();

      renderer.emit('nodeClick', { id: 'b', additive: false });
      await flush();
      expect(find('memory-inspector')).toBeTruthy();
      expect(document.activeElement).toBe(find('memory-graph-canvas'));
    });

    it('keeps the focus on the canvas and the inspector history', async () => {
      renderer.emit('nodeClick', { id: 'a', additive: false });
      await flush();
      root
        .querySelector<HTMLButtonElement>(
          '[data-testid="memory-inspector"] button[data-node-id="b"]',
        )
        ?.click();
      state.openGroupId.set('event');
      await flush();
      expect(state.selectedIds()).toEqual(['b']);

      find('memory-graph-canvas')?.focus();
      focusBubble();
      press('Enter');
      await flush();
      expect(state.openGroup).toHaveBeenCalledWith('fact');
      expect(document.activeElement).toBe(find('memory-graph-canvas'));

      find('memory-inspector')?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
      await flush();
      expect(state.selectedIds()).toEqual(['a']);
    });
  });
  it('clears selection from canvas', () => {
    state.select('a');
    fixture.detectChanges();
    fixture.debugElement
      .query(By.directive(MemoryGraphCanvasComponent))
      .componentInstance.selectionClear.emit();
    expect(state.clearSelection).toHaveBeenCalled();
  });
  it('loads selected detail', async () => {
    const detail = { id: 'a', content: 'Full content' } as MemoryWire;
    rpc.get.mockResolvedValue({ memory: detail, chunks: [] });
    state.selectedIds.set(['a']);
    await flush();
    expect(find('memory-inspector')?.textContent).toContain('Full content');
  });
  it('keeps selected detail when the node is patched', async () => {
    rpc.get.mockResolvedValue({
      memory: { id: 'a', content: 'Full content' } as MemoryWire,
      chunks: [],
    });
    state.selectedIds.set(['a']);
    await flush();
    const calls = rpc.get.mock.calls.length;
    state.patchNode('a', { pinned: true });
    await flush();
    expect(rpc.get).toHaveBeenCalledTimes(calls);
    expect(find('memory-inspector')?.textContent).toContain('Full content');
  });
  it('drops a late detail response', async () => {
    let resolve!: (value: { memory: MemoryWire | null; chunks: [] }) => void;
    rpc.get.mockImplementationOnce(
      () =>
        new Promise((res) => {
          resolve = res;
        }),
    );
    state.selectedIds.set(['a']);
    fixture.detectChanges();
    state.selectedIds.set(['b']);
    await flush();
    resolve({
      memory: { id: 'a', content: 'Stale' } as MemoryWire,
      chunks: [],
    });
    await flush();
    expect(find('memory-inspector')?.textContent).not.toContain('Stale');
  });
  it('keeps preview when detail fails', async () => {
    rpc.get.mockRejectedValue(new Error('private'));
    state.selectedIds.set(['a']);
    await flush();
    expect(find('memory-inspector')?.textContent).toContain('Preview a');
    expect(root.textContent).not.toContain('private');
  });
  it.each(['pin', 'unpin', 'forget'] as const)(
    'runs single %s',
    async (action) => {
      state.selectedIds.set(['a']);
      fixture.detectChanges();
      await fixture.componentInstance['runAction'](action, ['a']);
      expect(memory[action]).toHaveBeenCalledWith('a');
      expect(
        action === 'forget' ? state.removeNodes : state.patchNode,
      ).toHaveBeenCalled();
    },
  );
  it.each(['pin', 'unpin', 'forget'] as const)(
    'runs bulk %s in order',
    async (action) => {
      await fixture.componentInstance['runAction'](action, ['a', 'b']);
      expect(memory[action].mock.calls.map((call) => call[0])).toEqual([
        'a',
        'b',
      ]);
    },
  );
  it('stops bulk actions on exposed error', async () => {
    memory.pin.mockImplementationOnce(() => {
      memory.error.set('Pin failed');
      return Promise.resolve(false);
    });
    await fixture.componentInstance['runAction']('pin', ['a', 'b']);
    fixture.detectChanges();
    expect(memory.pin).toHaveBeenCalledTimes(1);
    expect(find('memory-graph-action-error')?.textContent).toContain(
      'Pin failed',
    );
  });
  it.each(['pin', 'unpin', 'forget'] as const)(
    'does not patch nodes after failed %s',
    async (action) => {
      memory[action].mockResolvedValueOnce(false);
      await fixture.componentInstance['runAction'](action, ['a', 'b']);
      fixture.detectChanges();
      expect(memory[action]).toHaveBeenCalledTimes(1);
      expect(state.patchNode).not.toHaveBeenCalled();
      expect(state.removeNodes).not.toHaveBeenCalled();
      expect(find('memory-graph-action-error')?.textContent).toContain(
        'Memory action failed.',
      );
    },
  );
  it('shows narrow layout flags', () => {
    fixture.componentInstance['frameWidth'].set(800);
    fixture.detectChanges();
    expect(find('memory-graph-filters')).toBeTruthy();
    expect(find('memory-graph-rail')).toBeNull();
  });
  it('opens inspector on Enter with focus on heading, keeps canvas focus on click, and restores opener on close', async () => {
    await flush();
    const canvasHost = find('memory-graph-canvas') as HTMLElement;
    canvasHost.focus();
    renderer.emit('nodeClick', { id: 'a', additive: false });
    await flush();
    expect(find('memory-inspector')).toBeTruthy();
    expect(document.activeElement).toBe(canvasHost);

    // Close inspector and reopen via keyboard Enter
    state.clearSelection();
    fixture.detectChanges();
    canvasHost.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    canvasHost.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    await flush();
    expect(document.activeElement?.id).toBe('memory-inspector-heading');

    // Close inspector returns focus to canvas
    (
      root.querySelector(
        '[data-testid="memory-inspector"] button[aria-label="Close inspector"]',
      ) as HTMLButtonElement
    ).click();
    await flush();
    expect(find('memory-inspector')).toBeNull();
    expect(document.activeElement).toBe(canvasHost);
  });
  it('opens graph summary, selects Most connected node, and returns focus to that item on close', async () => {
    await flush();
    (find('memory-graph-summary-btn') as HTMLButtonElement).click();
    await flush();
    expect(find('memory-graph-summary')).toBeTruthy();
    const summaryBtn = root.querySelector(
      '[data-testid="memory-graph-summary"] ol button[data-node-id="a"]',
    ) as HTMLButtonElement;
    expect(summaryBtn).toBeTruthy();
    summaryBtn.click();
    await flush();
    expect(document.activeElement?.id).toBe('memory-inspector-heading');

    (
      root.querySelector(
        '[data-testid="memory-inspector"] button[aria-label="Close inspector"]',
      ) as HTMLButtonElement
    ).click();
    await flush();
    expect(document.activeElement).toBe(summaryBtn);
  });
  it('handles fullscreen modal layer, inert siblings, and layered Escape', async () => {
    const sibling = document.createElement('div');
    sibling.id = 'outside-sibling';
    document.body.appendChild(sibling);
    try {
      await flush();
      fixture.componentInstance['frameWidth'].set(1000);
      fixture.detectChanges();

      const fsBtn = find('memory-graph-fullscreen') as HTMLButtonElement;
      fsBtn.click();
      await flush();
      const viewEl = find('memory-graph-view');
      expect(viewEl?.classList.contains('is-fullscreen')).toBe(true);
      expect(viewEl?.getAttribute('role')).toBe('dialog');
      expect(viewEl?.getAttribute('aria-modal')).toBe('true');
      expect(viewEl?.getAttribute('aria-label')).toBe('Memory graph');
      expect(sibling.hasAttribute('inert')).toBe(true);
      expect(document.activeElement).toBe(find('memory-graph-canvas'));

      // Open overlay filters, summary, and inspector; repeated cancelable Escapes
      // on the focused element close ONE layer per press.
      (find('memory-graph-filters') as HTMLButtonElement).click();
      (find('memory-graph-summary-btn') as HTMLButtonElement).click();
      renderer.emit('nodeClick', { id: 'a', additive: false });
      await flush();

      const canvasHost = find('memory-graph-canvas') as HTMLElement;
      canvasHost.focus();
      // 1. Escape on focused canvas with active selection clears inspector ONLY
      canvasHost.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
      await flush();
      expect(find('memory-inspector')).toBeNull();
      expect(find('memory-graph-summary')).toBeTruthy();
      expect(viewEl?.classList.contains('is-fullscreen')).toBe(true);
      expect(document.activeElement).toBe(canvasHost);

      // 2. Second Escape directly on focused canvas (now with no selection) closes summary
      canvasHost.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
      await flush();
      expect(find('memory-graph-summary')).toBeNull();
      expect(find('memory-graph-rail')).toBeTruthy();
      expect(viewEl?.classList.contains('is-fullscreen')).toBe(true);

      // 3. Third Escape on focused element closes overlay filter panel and restores Filters button
      (document.activeElement as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
      await flush();
      expect(find('memory-graph-rail')).toBeNull();
      expect(document.activeElement).toBe(find('memory-graph-filters'));
      expect(viewEl?.classList.contains('is-fullscreen')).toBe(true);

      // 4. Fourth Escape on focused element exits fullscreen, restores inert, focuses Full screen button
      (document.activeElement as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
      await flush();
      expect(viewEl?.classList.contains('is-fullscreen')).toBe(false);
      expect(viewEl?.getAttribute('role')).toBeNull();
      expect(sibling.hasAttribute('inert')).toBe(false);
      expect(document.activeElement).toBe(fsBtn);
    } finally {
      sibling.remove();
    }
  });
  it('defaults filter panel open at >= 1600px and closed below', () => {
    fixture.componentInstance['frameWidth'].set(1600);
    fixture.detectChanges();
    expect(find('memory-graph-rail')).toBeTruthy();
    fixture.componentInstance['frameWidth'].set(1200);
    fixture.detectChanges();
    expect(find('memory-graph-rail')).toBeNull();
  });

  it('hides legend below 640px and handles phone filter and inspector sheets with focus, Tab trap, app-boundary inert isolation, overlay preservation, and opener restore', async () => {
    const outside = document.createElement('div');
    const outsideBtn = document.createElement('button');
    outsideBtn.type = 'button';
    outsideBtn.textContent = 'Memory tabs';
    const outsideClicks = jest.fn();
    outsideBtn.addEventListener('click', outsideClicks);
    outside.appendChild(outsideBtn);

    const alreadyInert = document.createElement('div');
    alreadyInert.setAttribute('inert', '');
    const overlayContainer = document.createElement('div');
    overlayContainer.className = 'cdk-overlay-container';

    document.body.append(outside, alreadyInert, overlayContainer);
    try {
      await flush();
      expect(find('memory-graph-legend')).toBeTruthy();

      fixture.componentInstance['frameWidth'].set(390);
      await flush();
      expect(find('memory-graph-legend')).toBeNull();

      // Open phone filter sheet (ordinary sheet, not fullscreen)
      const filtersBtn = find('memory-graph-filters') as HTMLButtonElement;
      filtersBtn.focus();
      filtersBtn.click();
      await flush();

      const rail = find('memory-graph-rail') as HTMLElement;
      expect(rail).toBeTruthy();
      expect(rail.getAttribute('role')).toBe('dialog');
      expect(rail.getAttribute('aria-modal')).toBe('true');
      expect(rail.contains(document.activeElement)).toBe(true);

      // Both pane background and external siblings are inert up to app boundary; CDK overlay stays interactive
      const toolbarHost = root.querySelector(
        'ptah-memory-graph-toolbar',
      ) as HTMLElement;
      const toolbarEl = root.querySelector('[role="toolbar"]') as HTMLElement;
      const mainEl = root.querySelector('.graph-main') as HTMLElement;
      expect(toolbarHost.hasAttribute('inert')).toBe(true);
      expect(toolbarEl.closest('[inert]')).toBe(toolbarHost);
      expect(mainEl.hasAttribute('inert')).toBe(true);
      expect(outside.hasAttribute('inert')).toBe(true);
      expect(overlayContainer.hasAttribute('inert')).toBe(false);
      expect(alreadyInert.hasAttribute('inert')).toBe(true);

      // Tab traps inside the phone filter sheet
      const railFocusables = [
        ...rail.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled])',
        ),
      ];
      const lastRailBtn = railFocusables[railFocusables.length - 1];
      lastRailBtn.focus();
      const tabOnLast = new KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true,
      });
      lastRailBtn.dispatchEvent(tabOnLast);
      expect(tabOnLast.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(railFocusables[0]);

      // Close filter sheet restores opener, removes inert from outside, and preserves prior inert state
      (
        rail.querySelector(
          'button[aria-label="Close filter panel"]',
        ) as HTMLButtonElement
      ).click();
      await flush();
      expect(find('memory-graph-rail')).toBeNull();
      expect(toolbarHost.hasAttribute('inert')).toBe(false);
      expect(mainEl.hasAttribute('inert')).toBe(false);
      expect(outside.hasAttribute('inert')).toBe(false);
      expect(alreadyInert.hasAttribute('inert')).toBe(true);
      expect(document.activeElement).toBe(filtersBtn);

      outsideBtn.focus();
      expect(document.activeElement).toBe(outsideBtn);
      outsideBtn.click();
      expect(outsideClicks).toHaveBeenCalledTimes(1);

      // Open phone inspector sheet by pointer click -> moves focus into sheet, traps Tab, inerts app background
      const canvasHost = find('memory-graph-canvas') as HTMLElement;
      canvasHost.focus();
      renderer.emit('nodeClick', { id: 'a', additive: false });
      await flush();

      const inspectorEl = find('memory-inspector') as HTMLElement;
      expect(inspectorEl.getAttribute('role')).toBe('dialog');
      expect(inspectorEl.getAttribute('aria-modal')).toBe('true');
      expect(inspectorEl.contains(document.activeElement)).toBe(true);
      expect(toolbarHost.hasAttribute('inert')).toBe(true);
      expect(canvasHost.closest('[inert]')).toBeTruthy();
      expect(outside.hasAttribute('inert')).toBe(true);
      expect(overlayContainer.hasAttribute('inert')).toBe(false);

      // Close phone inspector restores canvas opener, removes inert, and restores external interaction
      (
        inspectorEl.querySelector(
          'button[aria-label="Close inspector"]',
        ) as HTMLButtonElement
      ).click();
      await flush();
      expect(find('memory-inspector')).toBeNull();
      expect(toolbarHost.hasAttribute('inert')).toBe(false);
      expect(outside.hasAttribute('inert')).toBe(false);
      expect(alreadyInert.hasAttribute('inert')).toBe(true);
      expect(document.activeElement).toBe(canvasHost);
      outsideBtn.focus();
      expect(document.activeElement).toBe(outsideBtn);
    } finally {
      outside.remove();
      alreadyInert.remove();
      overlayContainer.remove();
    }
  });

  it('pans only once per selection on Enter', async () => {
    await flush();
    const canvasHost = find('memory-graph-canvas') as HTMLElement;
    canvasHost.focus();
    canvasHost.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    const focusCallsBeforeEnter = renderer.calls.filter(
      (call) => call.method === 'focus',
    ).length;

    canvasHost.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    await flush();

    const focusCallsAfterEnter = renderer.calls.filter(
      (call) => call.method === 'focus',
    ).length;
    expect(focusCallsAfterEnter - focusCallsBeforeEnter).toBe(1);
    // The selection pan runs before change detection, yet it already knows
    // that the docked inspector covers the right edge of the canvas.
    expect(
      renderer.calls.filter((call) => call.method === 'focus').at(-1)?.args[1],
    ).toEqual({ rightInset: expect.any(Number) });
  });

  const pressEscapeInInspector = (): void => {
    find('memory-inspector')?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
  };

  it.each([
    {
      control: 'the X button',
      phone: false,
      multi: false,
      selector:
        '[data-testid="memory-inspector"] button[aria-label="Close inspector"]',
    },
    {
      control: 'the phone scrim',
      phone: true,
      multi: false,
      selector: '.graph-scrim',
    },
    {
      control: 'Clear selection',
      phone: false,
      multi: true,
      selector: 'ptah-memory-graph-selection-bar button:last-of-type',
    },
  ])(
    'dismisses the inspector at once with $control after a followed link',
    async ({ phone, multi, selector }) => {
      if (phone) fixture.componentInstance['frameWidth'].set(390);
      state.select('a');
      await flush();
      (
        root.querySelector(
          '[data-testid="memory-inspector"] button[data-node-id="b"]',
        ) as HTMLButtonElement
      ).click();
      await flush();
      expect(state.selectedIds()).toEqual(['b']);
      if (multi) state.selectedIds.set(['a', 'b']);
      await flush();

      (root.querySelector(selector) as HTMLElement).click();
      await flush();
      expect(state.selectedIds()).toEqual([]);
      expect(find('memory-inspector')).toBeNull();
    },
  );

  it('maintains a Connected link back-stack (max depth 20) and restores the previous inspector page and link focus on Escape', async () => {
    state.result.set({
      ...result,
      nodes: [node('a'), node('b'), node('c')],
      edges: [
        { source: 'a', target: 'b', kind: 'subject', weight: 1 },
        { source: 'b', target: 'c', kind: 'semantic', weight: 0.9 },
      ],
    });
    await flush();
    const canvasHost = find('memory-graph-canvas') as HTMLElement;
    canvasHost.focus();
    canvasHost.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    canvasHost.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    await flush();

    // Follow Connected link a -> b
    const linkToB = root.querySelector(
      '[data-testid="memory-inspector"] button[data-node-id="b"][data-link-kind="subject"]',
    ) as HTMLButtonElement;
    expect(linkToB).toBeTruthy();
    linkToB.click();
    await flush();
    expect(state.selectedIds()).toEqual(['b']);
    expect(document.activeElement?.id).toBe('memory-inspector-heading');

    // Follow Connected link b -> c
    const linkToC = root.querySelector(
      '[data-testid="memory-inspector"] button[data-node-id="c"][data-link-kind="semantic"]',
    ) as HTMLButtonElement;
    expect(linkToC).toBeTruthy();
    linkToC.click();
    await flush();
    expect(state.selectedIds()).toEqual(['c']);

    // Escape from c -> restores b and focuses the link to c
    pressEscapeInInspector();
    await flush();
    expect(state.selectedIds()).toEqual(['b']);
    expect(document.activeElement).toBe(
      root.querySelector(
        '[data-testid="memory-inspector"] button[data-node-id="c"][data-link-kind="semantic"]',
      ),
    );

    // Escape from b -> restores a and focuses the link to b
    pressEscapeInInspector();
    await flush();
    expect(state.selectedIds()).toEqual(['a']);
    expect(document.activeElement).toBe(
      root.querySelector(
        '[data-testid="memory-inspector"] button[data-node-id="b"][data-link-kind="subject"]',
      ),
    );

    // Escape from a -> clears selection and returns focus to canvas
    pressEscapeInInspector();
    await flush();
    expect(find('memory-inspector')).toBeNull();
    expect(document.activeElement).toBe(canvasHost);
  });

  it('caps the Connected link back-stack at depth 20', async () => {
    const chain = Array.from({ length: 23 }, (_, i) => node(`n${i}`));
    const edges = Array.from({ length: 22 }, (_, i) => ({
      source: `n${i}`,
      target: `n${i + 1}`,
      kind: 'subject' as const,
      weight: 1,
    }));
    state.result.set({ ...result, nodes: chain, edges });
    await flush();

    const canvasHost = find('memory-graph-canvas') as HTMLElement;
    canvasHost.focus();
    canvasHost.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    canvasHost.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    await flush();

    for (let i = 0; i < 22; i++) {
      const btn = root.querySelector(
        `[data-testid="memory-inspector"] button[data-node-id="n${i + 1}"]`,
      ) as HTMLButtonElement;
      btn.click();
      await flush();
    }
    expect(state.selectedIds()).toEqual(['n22']);

    for (let i = 0; i < 20; i++) {
      pressEscapeInInspector();
      await flush();
    }
    expect(state.selectedIds()).toEqual(['n2']);

    // 21st Escape exits inspector since oldest 2 entries were evicted
    pressEscapeInInspector();
    await flush();
    expect(find('memory-inspector')).toBeNull();
  });

  it('hides minimap while inspector is open and hides legend on phone widths', async () => {
    await flush();
    fixture.componentInstance['frameWidth'].set(1280);
    await flush();
    expect(root.querySelector('ptah-graph-minimap')).toBeTruthy();
    expect(find('memory-graph-legend')).toBeTruthy();

    state.selectedIds.set(['a']);
    await flush();
    expect(find('memory-inspector')).toBeTruthy();
    expect(root.querySelector('ptah-graph-minimap')).toBeNull();

    state.selectedIds.set([]);
    await flush();
    expect(root.querySelector('ptah-graph-minimap')).toBeTruthy();

    fixture.componentInstance['frameWidth'].set(390);
    await flush();
    expect(find('memory-graph-legend')).toBeNull();
    expect(
      root.querySelector('[data-testid="memory-graph-search-toggle"]'),
    ).toBeTruthy();
  });

  it('does not re-submit the model to the renderer when toggling the inspector or crossing 1168px', async () => {
    await flush();
    fixture.componentInstance['frameWidth'].set(1200);
    await flush();
    const setModelCount = () =>
      renderer.calls.filter((call) => call.method === 'setModel').length;
    const before = setModelCount();

    state.selectedIds.set(['a']);
    await flush();
    state.selectedIds.set([]);
    await flush();
    fixture.componentInstance['frameWidth'].set(1100);
    await flush();
    fixture.componentInstance['frameWidth'].set(1200);
    await flush();
    state.view.update((view) => ({ ...view, frozen: true, showLabels: true }));
    await flush();

    expect(setModelCount()).toBe(before);
    expect(
      renderer.calls.filter((call) => call.method === 'setFrozen').pop()
        ?.args[0],
    ).toBe(true);
    expect(
      renderer.calls.filter((call) => call.method === 'setLabelsVisible').pop()
        ?.args[0],
    ).toBe(true);
  });

  it('exposes Show up to 1,500 inside phone Summary under the same guard, fires once, and hides at maximum', async () => {
    await flush();
    fixture.componentInstance['frameWidth'].set(390);
    state.result.set({ ...result, capped: true, totalMatching: 2798 });
    await flush();

    // Compact toolbar row omits Show up to 1,500
    expect(
      root.querySelector(
        'ptah-memory-graph-toolbar [data-testid="memory-graph-capped"]',
      ),
    ).toBeNull();

    (find('memory-graph-summary-btn') as HTMLButtonElement).click();
    await flush();
    const summaryCapBtn = root.querySelector(
      '[data-testid="memory-graph-summary"] [data-testid="memory-graph-capped"]',
    ) as HTMLButtonElement;
    expect(summaryCapBtn).toBeTruthy();
    expect(summaryCapBtn.textContent?.trim()).toBe('Show up to 1,500');

    summaryCapBtn.click();
    await flush();
    expect(state.showUpToMax).toHaveBeenCalledTimes(1);

    state.filters.set({ ...DEFAULT_GRAPH_FILTERS, maxNodes: 1500 });
    await flush();
    expect(find('memory-graph-capped')).toBeNull();
  });

  it('focuses the newly exposed Filter sheet when closing a stacked inspector and remembers Shift+Enter opener', async () => {
    await flush();
    // Open Filters and an inspector on desktop
    fixture.componentInstance['frameWidth'].set(1280);
    await flush();
    (find('memory-graph-filters') as HTMLButtonElement).click();
    await flush();
    expect(find('memory-graph-rail')).toBeTruthy();

    const canvasHost = find('memory-graph-canvas') as HTMLElement;
    canvasHost.focus();
    canvasHost.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    canvasHost.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    await flush();
    expect(find('memory-inspector')).toBeTruthy();

    // Narrow to phone width -> both are sheets, inspector is on top
    fixture.componentInstance['frameWidth'].set(390);
    await flush();
    const inspectorEl = find('memory-inspector') as HTMLElement;
    const railEl = find('memory-graph-rail') as HTMLElement;
    expect(inspectorEl.contains(document.activeElement)).toBe(true);
    expect(railEl.closest('[inert]')).toBeTruthy();

    // Close inspector -> remaining Filter sheet becomes top modal and receives focus
    (
      inspectorEl.querySelector(
        'button[aria-label="Close inspector"]',
      ) as HTMLButtonElement
    ).click();
    await flush();
    expect(find('memory-inspector')).toBeNull();
    expect(railEl.closest('[inert]')).toBeNull();
    expect(railEl.contains(document.activeElement)).toBe(true);

    // Close Filter sheet -> focus returns to Filters button
    (
      railEl.querySelector(
        'button[aria-label="Close filter panel"]',
      ) as HTMLButtonElement
    ).click();
    await flush();
    expect(find('memory-graph-rail')).toBeNull();
    expect(document.activeElement).toBe(find('memory-graph-filters'));

    // Initial Shift+Enter selection on canvas remembers canvas opener and restores focus on close
    fixture.componentInstance['frameWidth'].set(1280);
    await flush();
    canvasHost.focus();
    canvasHost.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    canvasHost.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        shiftKey: true,
        bubbles: true,
      }),
    );
    await flush();
    expect(find('memory-inspector')).toBeTruthy();
    (
      root.querySelector(
        '[data-testid="memory-inspector"] button[aria-label="Close inspector"]',
      ) as HTMLButtonElement
    ).click();
    await flush();
    expect(find('memory-inspector')).toBeNull();
    expect(document.activeElement).toBe(canvasHost);
  });

  it('keeps phone search in the Tab order without covered controls and keeps underlying layers open on child Escape', async () => {
    await flush();
    fixture.componentInstance['frameWidth'].set(390);
    await flush();
    (find('memory-graph-fullscreen') as HTMLButtonElement).click();
    await flush();
    (find('memory-graph-summary-btn') as HTMLButtonElement).click();
    await flush();

    state.searchQuery.set('a');
    await flush();
    (find('memory-graph-search-toggle') as HTMLButtonElement).click();
    await flush();

    const strip = find('memory-graph-search-overlay') as HTMLElement;
    expect(strip).toBeTruthy();
    expect(find('memory-graph-filters')).toBeNull();
    expect(find('memory-graph-summary-btn')).toBeNull();
    expect(find('memory-graph-fullscreen')).toBeNull();

    const input = find('memory-graph-search') as HTMLInputElement;
    expect(document.activeElement).toBe(input);

    // Shift+Tab from input wraps to the last modal focusable (Summary), not a covered toolbar button
    const shiftTab = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(shiftTab);
    expect(shiftTab.defaultPrevented).toBe(true);
    expect(find('memory-graph-summary')?.contains(document.activeElement)).toBe(
      true,
    );
    expect(
      (document.activeElement as HTMLElement)?.closest(
        'ptah-memory-graph-toolbar',
      ),
    ).toBeNull();

    // Escape on Next closes phone search without dismissing Summary or Fullscreen
    const nextBtn = [...strip.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Next',
    ) as HTMLButtonElement;
    nextBtn.focus();
    nextBtn.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    await flush();
    expect(find('memory-graph-search-overlay')).toBeNull();
    expect(find('memory-graph-summary')).toBeTruthy();
    expect(find('memory-graph-view')?.classList.contains('is-fullscreen')).toBe(
      true,
    );
    expect(document.activeElement).toBe(find('memory-graph-search-toggle'));
  });
});
