import { TestBed } from '@angular/core/testing';
import { FakeGraphRenderer } from './renderer/fake-graph-renderer';
import { GRAPH_RENDERER_FACTORY } from './renderer/graph-renderer.token';
import { MemoryGraphCanvasComponent } from './memory-graph-canvas.component';
import { GRAPH_CANVAS_HOST_STYLE } from './memory-graph-view.helpers';
import type { GraphModel } from './model/graph.types';

const model: GraphModel = {
  nodes: [
    {
      id: 'a',
      label: 'A',
      color: '#fff',
      size: 5,
      cluster: '',
      pinned: false,
      core: false,
      wire: {
        id: 'a',
        subject: 'Alpha',
        preview: '',
        tier: 'core',
        kind: 'fact',
        salience: 1,
        hits: 0,
        pinned: false,
        sessionId: null,
        workspaceRoot: null,
        createdAt: 0,
        lastUsedAt: 0,
      },
    },
    {
      id: 'b',
      label: 'B',
      color: '#fff',
      size: 5,
      cluster: '',
      pinned: false,
      core: false,
      wire: {
        id: 'b',
        subject: null,
        preview: '',
        tier: 'recall',
        kind: 'event',
        salience: 1,
        hits: 0,
        pinned: false,
        sessionId: null,
        workspaceRoot: null,
        createdAt: 0,
        lastUsedAt: 0,
      },
    },
  ],
  edges: [],
  clusters: [],
  groups: [],
  layoutKey: 'none',
};

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe('MemoryGraphCanvasComponent', () => {
  let fake: FakeGraphRenderer;
  beforeEach(() => {
    fake = new FakeGraphRenderer();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: jest.fn().mockReturnValue({ matches: true }),
    });
    TestBed.configureTestingModule({
      providers: [
        {
          provide: GRAPH_RENDERER_FACTORY,
          useValue: () => Promise.resolve(fake),
        },
      ],
    });
  });
  async function create() {
    const fixture = TestBed.createComponent(MemoryGraphCanvasComponent);
    fixture.componentRef.setInput('model', model);
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    return fixture;
  }
  it('pans to a node beside the docked inspector', async () => {
    const fixture = await create();
    const host = fixture.nativeElement as HTMLElement;
    Object.defineProperty(host, 'clientWidth', {
      configurable: true,
      value: 1000,
    });
    const lastFocus = () =>
      fake.calls.filter((call) => call.method === 'focus').at(-1)?.args;

    // Inspector closed: a plain pan, no inset.
    fixture.componentInstance.panToNode('a');
    expect(lastFocus()).toEqual(['a', {}]);

    // The view pans right after a selection, before the input updates.
    fixture.componentInstance.panToNode('b', true);
    // 20rem at 16 px, below 85% of the 1000 px canvas.
    expect(lastFocus()).toEqual(['b', { rightInset: 320 }]);

    fixture.componentRef.setInput('inspectorOpen', true);
    fixture.detectChanges();
    fixture.componentInstance.panToNode('a');
    expect(lastFocus()).toEqual(['a', { rightInset: 320 }]);

    // A narrow canvas: the inspector takes 85% of it.
    Object.defineProperty(host, 'clientWidth', {
      configurable: true,
      value: 300,
    });
    fixture.componentInstance.panToNode('a');
    expect(lastFocus()).toEqual(['a', { rightInset: 255 }]);
  });

  it('mounts with reduced motion, propagates inputs and announces load', async () => {
    const fixture = await create();
    expect(fake.calls.find((call) => call.method === 'mount')?.args[1]).toEqual(
      { reducedMotion: true },
    );
    expect(fixture.nativeElement.textContent).toContain(
      'Graph loaded, 2 memories',
    );
    fixture.componentRef.setInput('selectedIds', ['a']);
    fixture.componentRef.setInput('highlightIds', new Set(['b']));
    fixture.componentRef.setInput('frozen', true);
    fixture.componentRef.setInput('showLabels', true);
    fixture.componentRef.setInput('model', { ...model, edges: [] });
    fixture.detectChanges();
    for (const method of [
      'setModel',
      'setSelection',
      'setHighlight',
      'setFrozen',
      'setLabelsVisible',
    ])
      expect(fake.calls.some((call) => call.method === method)).toBe(true);
    expect(
      fake.calls.findLast((call) => call.method === 'setFrozen')?.args[0],
    ).toBe(true);
  });
  it('freezes a new renderer before it gets the model, so it does not start a layout to stop it', async () => {
    const fixture = TestBed.createComponent(MemoryGraphCanvasComponent);
    fixture.componentRef.setInput('model', model);
    fixture.componentRef.setInput('frozen', true);
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    const methods = fake.calls.map((call) => call.method);
    expect(methods).toContain('setModel');
    expect(methods.indexOf('setFrozen')).toBeLessThan(
      methods.indexOf('setModel'),
    );
  });
  it('forwards renderer events and handles navigation without moving DOM focus', async () => {
    const fixture = await create();
    const component = fixture.componentInstance;
    const selects: { id: string; additive: boolean }[] = [];
    let clears = 0;
    component.nodeSelect.subscribe((value) => selects.push(value));
    component.selectionClear.subscribe(() => clears++);
    fixture.componentRef.setInput('model', {
      ...model,
      edges: [
        {
          id: 'ab',
          source: 'a',
          target: 'b',
          kind: 'subject',
          weight: 1,
          dash: 'solid',
          opacity: 1,
        },
      ],
    });
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    host.focus();
    fake.emit('nodeClick', { id: 'a', additive: false });
    fake.emit('stageClick', undefined);
    fixture.componentRef.setInput('selectedIds', ['a']);
    fixture.detectChanges();
    for (const key of [
      'ArrowRight',
      'ArrowLeft',
      'ArrowUp',
      'ArrowDown',
      ']',
      '[',
      'Enter',
      'Escape',
      '+',
      '-',
      '0',
    ])
      host.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    host.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        shiftKey: true,
        bubbles: true,
      }),
    );
    expect(document.activeElement).toBe(host);
    expect(selects).toContainEqual({ id: 'a', additive: false });
    expect(selects.some((value) => value.additive)).toBe(true);
    expect(clears).toBe(2);
    expect(fake.calls.some((call) => call.method === 'focus')).toBe(true);
    expect(fake.calls.some((call) => call.method === 'zoom')).toBe(true);
    expect(fake.calls.some((call) => call.method === 'fit')).toBe(true);
    fixture.detectChanges();
    expect(
      host.querySelector('[data-testid="memory-graph-live"]')?.textContent,
    ).toContain('links');
  });
  it('leaves Enter on zoom buttons and modified shortcuts to their controls', async () => {
    const fixture = await create();
    const host = fixture.nativeElement as HTMLElement;
    const selects: string[] = [];
    fixture.componentInstance.nodeSelect.subscribe(({ id }) =>
      selects.push(id),
    );
    const button = host.querySelector(
      'button[aria-label="Zoom in"]',
    ) as HTMLButtonElement;
    const buttonEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    button.dispatchEvent(buttonEvent);
    expect(buttonEvent.defaultPrevented).toBe(false);
    const zoomBefore = fake.calls.filter(
      (call) => call.method === 'zoom',
    ).length;
    for (const modifier of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
    ]) {
      const event = new KeyboardEvent('keydown', {
        key: '+',
        bubbles: true,
        cancelable: true,
        ...modifier,
      });
      host.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(fake.calls.filter((call) => call.method === 'zoom')).toHaveLength(
      zoomBefore,
    );
    expect(selects).toEqual([]);
  });
  it('focuses and announces the first node on an arrow, but does not select on unfocused Enter', async () => {
    const fixture = await create();
    const host = fixture.nativeElement as HTMLElement;
    const selects: string[] = [];
    fixture.componentInstance.nodeSelect.subscribe(({ id }) =>
      selects.push(id),
    );
    host.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    expect(selects).toEqual([]);
    host.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    expect(
      fake.calls.findLast((call) => call.method === 'focus')?.args[0],
    ).toBe('a');
    fixture.detectChanges();
    expect(
      host.querySelector('[data-testid="memory-graph-live"]')?.textContent,
    ).toContain('Alpha');
    fixture.componentRef.setInput('model', {
      ...model,
      nodes: [model.nodes[1]],
      edges: [],
    });
    fixture.detectChanges();
    host.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    expect(selects).toEqual([]);
    host.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    expect(
      fake.calls.findLast((call) => call.method === 'focus')?.args[0],
    ).toBe('b');
  });
  it('uses model edges for link navigation and resets the link index when focus changes', async () => {
    const fixture = await create();
    const host = fixture.nativeElement as HTMLElement;
    const c = {
      ...model.nodes[1],
      id: 'c',
      wire: { ...model.nodes[1].wire, id: 'c', subject: 'Gamma' },
    };
    fixture.componentRef.setInput('model', {
      ...model,
      nodes: [...model.nodes, c],
      edges: [
        {
          id: 'ab',
          source: 'a',
          target: 'b',
          kind: 'subject',
          weight: 1,
          dash: 'solid',
          opacity: 1,
        },
        {
          id: 'ac',
          source: 'a',
          target: 'c',
          kind: 'subject',
          weight: 1,
          dash: 'solid',
          opacity: 1,
        },
      ],
    });
    fixture.componentRef.setInput('edges', [
      { source: 'a', target: 'missing', kind: 'subject', weight: 1 },
    ]);
    fixture.detectChanges();
    host.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    fixture.detectChanges();
    expect(
      host.querySelector('[data-testid="memory-graph-live"]')?.textContent,
    ).toContain('2 links');
    host.dispatchEvent(
      new KeyboardEvent('keydown', { key: ']', bubbles: true }),
    );
    expect(
      fake.calls.findLast((call) => call.method === 'focus')?.args[0],
    ).toBe('b');
    host.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
    );
    host.dispatchEvent(
      new KeyboardEvent('keydown', { key: ']', bubbles: true }),
    );
    expect(
      fake.calls.findLast((call) => call.method === 'focus')?.args[0],
    ).toBe('b');
  });
  it('destroys the renderer', async () => {
    const fixture = await create();
    fixture.destroy();
    expect(fake.calls.some((call) => call.method === 'destroy')).toBe(true);
  });
  it('destroys a renderer resolved after component destruction', async () => {
    let resolve!: (value: FakeGraphRenderer) => void;
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: GRAPH_RENDERER_FACTORY,
          useValue: () =>
            new Promise<FakeGraphRenderer>((done) => {
              resolve = done;
            }),
        },
      ],
    });
    const fixture = TestBed.createComponent(MemoryGraphCanvasComponent);
    fixture.componentRef.setInput('model', model);
    fixture.detectChanges();
    fixture.destroy();
    resolve(fake);
    await settle();
    expect(fake.calls.some((call) => call.method === 'destroy')).toBe(true);
  });
  it('shows and emits a safe error when the factory rejects', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: GRAPH_RENDERER_FACTORY,
          useValue: () => Promise.reject(new Error('secret')),
        },
      ],
    });
    const fixture = TestBed.createComponent(MemoryGraphCanvasComponent);
    const errors: string[] = [];
    fixture.componentInstance.rendererError.subscribe((value) =>
      errors.push(value),
    );
    fixture.componentRef.setInput('model', model);
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    expect(errors).toEqual(['Memory graph could not be displayed. secret']);
    expect(
      fixture.nativeElement.querySelector('[role="alert"]'),
    ).not.toBeNull();
  });
  it('emits the original renderer mount error detail', async () => {
    fake.mount = () => {
      throw new Error('WebGL unavailable');
    };
    const fixture = TestBed.createComponent(MemoryGraphCanvasComponent);
    const errors: string[] = [];
    fixture.componentInstance.rendererError.subscribe((value) =>
      errors.push(value),
    );
    fixture.componentRef.setInput('model', model);
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    expect(errors).toEqual([
      'Memory graph could not be displayed. WebGL unavailable',
    ]);
    expect(
      fixture.nativeElement.querySelector('[role="alert"]'),
    ).not.toBeNull();
  });
  it('emits nodeEnter on Enter, falls back to subject order for coincident nodes, and shows hover tooltip', async () => {
    const fixture = await create();
    const host = fixture.nativeElement as HTMLElement;
    const enters: string[] = [];
    fixture.componentInstance.nodeEnter.subscribe((id) => enters.push(id));
    fake.positions = () =>
      new Map([
        ['a', { x: 0, y: 0 }],
        ['b', { x: 0, y: 0 }],
      ]);
    host.focus();
    // First arrow focuses first in subject order ('a' Alpha) and announces it
    host.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    fixture.detectChanges();
    expect(
      fake.calls.filter((call) => call.method === 'focus').pop()?.args[0],
    ).toBe('a');
    expect(
      host.querySelector('[data-testid="memory-graph-live"]')?.textContent,
    ).toContain('Alpha, fact, core, 0 links');
    // Coincident node: ArrowRight falls back to next in subject order ('b')
    host.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    expect(
      fake.calls.filter((call) => call.method === 'focus').pop()?.args[0],
    ).toBe('b');
    host.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    expect(enters).toEqual(['b']);

    // Hover tooltip shows subject, kind and tier as words
    fake.emit('nodeHover', { id: 'a', x: 20, y: 30 });
    fixture.detectChanges();
    expect(
      host.querySelector('[data-testid="memory-graph-tooltip"]')?.textContent,
    ).toContain('Alpha — Fact · Core');
    fake.emit('nodeHover', { id: null });
    fixture.detectChanges();
    expect(
      host.querySelector('[data-testid="memory-graph-tooltip"]'),
    ).toBeNull();
  });
  it('stops Escape propagation only when a selection is active and shifts controls when inspector is open', async () => {
    const fixture = await create();
    const host = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('inspectorOpen', true);
    fixture.detectChanges();
    const zoom = host.querySelector(
      '[role="group"][aria-label="Zoom"]',
    ) as HTMLElement;
    expect(zoom.style.right).toMatch(/20(\.75)?rem/);

    const escapeWithoutSelection = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    const stopSpy1 = jest.spyOn(escapeWithoutSelection, 'stopPropagation');
    let clearsWithoutSelection = 0;
    const sub = fixture.componentInstance.selectionClear.subscribe(
      () => clearsWithoutSelection++,
    );
    host.dispatchEvent(escapeWithoutSelection);
    sub.unsubscribe();
    expect(stopSpy1).not.toHaveBeenCalled();
    expect(escapeWithoutSelection.defaultPrevented).toBe(false);
    expect(clearsWithoutSelection).toBe(0);

    fixture.componentRef.setInput('selectedIds', ['a']);
    fixture.detectChanges();
    const escapeWithSelection = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    const stopSpy2 = jest.spyOn(escapeWithSelection, 'stopPropagation');
    host.dispatchEvent(escapeWithSelection);
    expect(stopSpy2).toHaveBeenCalled();
    expect(escapeWithSelection.defaultPrevented).toBe(true);
  });

  it('hides legend when showLegend is false and avoids copying positions on viewportChange or when minimap is hidden', async () => {
    const fixture = await create();
    const host = fixture.nativeElement as HTMLElement;
    expect(
      host.querySelector('[data-testid="memory-graph-legend"]'),
    ).toBeTruthy();

    fixture.componentRef.setInput('showLegend', false);
    fixture.detectChanges();
    expect(
      host.querySelector('[data-testid="memory-graph-legend"]'),
    ).toBeNull();

    // With minimap visible, viewportChange only calls viewport(), not positions()
    const posBefore = fake.calls.filter((c) => c.method === 'positions').length;
    const vpBefore = fake.calls.filter((c) => c.method === 'viewport').length;
    fake.emit('viewportChange', undefined);
    expect(fake.calls.filter((c) => c.method === 'positions').length).toBe(
      posBefore,
    );
    expect(fake.calls.filter((c) => c.method === 'viewport').length).toBe(
      vpBefore + 1,
    );

    // With minimap hidden, neither positions() nor viewport() is called
    fixture.componentRef.setInput('showMinimap', false);
    fixture.detectChanges();
    const posHiddenBefore = fake.calls.filter(
      (c) => c.method === 'positions',
    ).length;
    const vpHiddenBefore = fake.calls.filter(
      (c) => c.method === 'viewport',
    ).length;
    fake.emit('viewportChange', undefined);
    fake.emit('layoutState', { running: false });
    expect(fake.calls.filter((c) => c.method === 'positions').length).toBe(
      posHiddenBefore,
    );
    expect(fake.calls.filter((c) => c.method === 'viewport').length).toBe(
      vpHiddenBefore,
    );
  });

  it('uses opaque surface-2 overlays, reserves right clearance for legend, and keeps 12px zoom inset', async () => {
    const fixture = await create();
    const host = fixture.nativeElement as HTMLElement;

    const rendererHost = host.querySelector('.z-0') as HTMLElement;
    expect(rendererHost).toBeTruthy();

    const legend = host.querySelector(
      '[data-testid="memory-graph-legend"]',
    ) as HTMLElement;
    expect(legend.className).toContain('bg-surface-2');
    expect(legend.className).not.toContain('bg-surface-2/90');
    expect(fixture.componentInstance['legendMaxWidth']()).toBe(
      'calc(100% - 15.75rem)',
    );

    const minimapSvg = host.querySelector(
      'ptah-graph-minimap svg',
    ) as SVGElement;
    expect(minimapSvg.getAttribute('class')).toContain('bg-surface-2');
    expect(minimapSvg.getAttribute('class')).not.toContain('bg-surface-2/90');

    const zoomGroup = host.querySelector(
      '[role="group"][aria-label="Zoom"]',
    ) as HTMLElement;
    expect(zoomGroup.className).toContain('bg-surface-2');
    expect(zoomGroup.className).toContain('bottom-3');
    expect(zoomGroup.style.right).toBe('0.75rem');

    fixture.componentRef.setInput('showMinimap', false);
    fixture.componentRef.setInput('inspectorOpen', true);
    fixture.detectChanges();
    expect(fixture.componentInstance['legendMaxWidth']()).toBe(
      'calc(100% - 25.25rem)',
    );
  });

  it('does not re-run setModel when toggling showMinimap or inspectorOpen', async () => {
    const fixture = await create();
    const setModelCount = () =>
      fake.calls.filter((call) => call.method === 'setModel').length;
    const before = setModelCount();

    fixture.componentRef.setInput('showMinimap', false);
    fixture.detectChanges();
    fixture.componentRef.setInput('inspectorOpen', true);
    fixture.detectChanges();
    fixture.componentRef.setInput('showMinimap', true);
    fixture.detectChanges();
    fixture.componentRef.setInput('inspectorOpen', false);
    fixture.detectChanges();
    fixture.componentRef.setInput('frozen', true);
    fixture.detectChanges();
    fixture.componentRef.setInput('showLabels', true);
    fixture.detectChanges();

    expect(setModelCount()).toBe(before);
    expect(
      fake.calls.filter((call) => call.method === 'setFrozen').pop()?.args[0],
    ).toBe(true);
    expect(
      fake.calls.filter((call) => call.method === 'setLabelsVisible').pop()
        ?.args[0],
    ).toBe(true);
  });

  it('visits all 5 isolated nodes via N and Shift+N and documents the shortcut in help text', async () => {
    const makeNode = (id: string) => ({
      id,
      label: id,
      color: '#fff',
      size: 5,
      cluster: id,
      pinned: false,
      core: false,
      wire: {
        id,
        subject: id,
        preview: '',
        tier: 'core' as const,
        kind: 'fact' as const,
        salience: 1,
        hits: 0,
        pinned: false,
        sessionId: null,
        workspaceRoot: null,
        createdAt: 0,
        lastUsedAt: 0,
      },
    });
    const fiveModel: GraphModel = {
      nodes: ['A', 'B', 'C', 'D', 'E'].map(makeNode),
      edges: [],
      clusters: ['A', 'B', 'C', 'D', 'E'],
      groups: [],
      layoutKey: 'none',
    };
    fake.positions = () =>
      new Map([
        ['A', { x: 1, y: 0 }],
        ['B', { x: 9, y: 7 }],
        ['C', { x: 1, y: 9 }],
        ['D', { x: 7, y: 3 }],
        ['E', { x: 10, y: 9 }],
      ]);
    const fixture = await create();
    fixture.componentRef.setInput('model', fiveModel);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    expect(
      host.querySelector('#memory-graph-keyboard-help')?.textContent,
    ).toContain('N or Shift N');

    host.focus();
    const visitedForward: unknown[] = [];
    for (let i = 0; i < 5; i++) {
      host.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'n', bubbles: true }),
      );
      visitedForward.push(
        fake.calls.filter((call) => call.method === 'focus').pop()?.args[0],
      );
    }
    expect(visitedForward).toEqual(['A', 'B', 'C', 'D', 'E']);

    const visitedBackward: unknown[] = [];
    for (let i = 0; i < 5; i++) {
      host.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'N',
          shiftKey: true,
          bubbles: true,
        }),
      );
      visitedBackward.push(
        fake.calls.filter((call) => call.method === 'focus').pop()?.args[0],
      );
    }
    expect(visitedBackward).toEqual(['D', 'C', 'B', 'A', 'E']);
  });

  it('names the color of nodes without a group in the legend', async () => {
    const fixture = await create();
    fixture.componentRef.setInput('model', {
      ...model,
      nodes: model.nodes.map((node) => ({
        ...node,
        cluster: '',
        color: '#112233',
      })),
    });
    fixture.componentRef.setInput('colorBy', 'cluster');
    fixture.detectChanges();

    expect(fixture.componentInstance['legendColors']()).toEqual([
      { label: 'No group', color: '#112233' },
    ]);
  });

  it('shows the mixed links row only while the model has a mixed link', async () => {
    const fixture = await create();
    const host = fixture.nativeElement as HTMLElement;
    const row = () =>
      host.querySelector('[data-testid="memory-graph-legend-mixed"]');
    const show = (kind: 'session' | 'mixed') => {
      fixture.componentRef.setInput('model', {
        ...model,
        edges: [
          {
            id: 'ab',
            source: 'a',
            target: 'b',
            kind,
            weight: 1,
            dash: 'solid',
            opacity: 1,
            count: 2,
          },
        ],
      });
      fixture.detectChanges();
    };
    show('session');
    expect(row()).toBeNull();
    show('mixed');
    expect(row()).not.toBeNull();
    show('session');
    expect(row()).toBeNull();
  });

  it('exposes the active group or session as text in the tooltip and live region', async () => {
    const groupedModel: GraphModel = {
      nodes: [
        {
          ...model.nodes[0],
          cluster: 's1',
          color: '#112233',
          wire: { ...model.nodes[0].wire, sessionId: 's1' },
        },
        {
          ...model.nodes[1],
          cluster: 's1',
          color: '#112233',
          wire: { ...model.nodes[1].wire, subject: 'Beta', sessionId: 's1' },
        },
      ],
      edges: [],
      clusters: ['s1'],
      groups: [],
      layoutKey: 'none',
    };
    const fixture = await create();
    fixture.componentRef.setInput('model', groupedModel);
    fixture.componentRef.setInput('colorBy', 'cluster');
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;

    expect(fixture.componentInstance['legendColors']()).toEqual([
      { label: 's1', color: '#112233' },
    ]);

    fake.emit('nodeHover', { id: 'a', x: 20, y: 30 });
    fixture.detectChanges();
    expect(
      host.querySelector('[data-testid="memory-graph-tooltip"]')?.textContent,
    ).toContain('Group: s1');

    host.focus();
    host.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'n', bubbles: true }),
    );
    fixture.detectChanges();
    expect(
      host.querySelector('[data-testid="memory-graph-live"]')?.textContent,
    ).toContain('Group: s1');

    fixture.componentRef.setInput('colorBy', 'session');
    fixture.detectChanges();
    expect(
      host.querySelector('[data-testid="memory-graph-tooltip"]')?.textContent,
    ).toContain('Session: s1');
    host.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'n', bubbles: true }),
    );
    fixture.detectChanges();
    expect(
      host.querySelector('[data-testid="memory-graph-live"]')?.textContent,
    ).toContain('Session: s1');
  });

  it('calls setModel once on first draw, updates minimap positions during running layout viewportChange, and uses focus token ring', async () => {
    await create();
    expect(fake.calls.filter((c) => c.method === 'setModel')).toHaveLength(1);

    // While layout is running, viewportChange (e.g. fullscreen resize) refreshes positions too
    fake.emit('layoutState', { running: true });
    const posRunningBefore = fake.calls.filter(
      (c) => c.method === 'positions',
    ).length;
    const vpRunningBefore = fake.calls.filter(
      (c) => c.method === 'viewport',
    ).length;
    fake.emit('viewportChange', undefined);
    expect(
      fake.calls.filter((c) => c.method === 'positions').length,
    ).toBeGreaterThan(posRunningBefore);
    expect(
      fake.calls.filter((c) => c.method === 'viewport').length,
    ).toBeGreaterThan(vpRunningBefore);

    // Once layout stops, viewportChange no longer copies positions
    fake.emit('layoutState', { running: false });
    const posIdleBefore = fake.calls.filter(
      (c) => c.method === 'positions',
    ).length;
    fake.emit('viewportChange', undefined);
    expect(fake.calls.filter((c) => c.method === 'positions').length).toBe(
      posIdleBefore,
    );

    // Host component styles define :host:focus-visible with --ptah-focus-ring-color
    expect(GRAPH_CANVAS_HOST_STYLE).toMatch(
      /:host:focus-visible[\s\S]*--ptah-focus-ring-width[\s\S]*--ptah-focus-ring-color[\s\S]*outline-offset:\s*-3px/,
    );
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: GRAPH_RENDERER_FACTORY,
          useValue: () => Promise.resolve(fake),
        },
      ],
    });
    TestBed.overrideComponent(MemoryGraphCanvasComponent, {
      set: { styles: [GRAPH_CANVAS_HOST_STYLE] },
    });
    const styledFixture = await create();
    const styledHost = styledFixture.nativeElement as HTMLElement;
    expect(getComputedStyle(styledHost).outlineOffset).toBe('-3px');
  });

  it('passes focus and marker ids to the renderer', async () => {
    const fixture = await create();
    const distances = new Map([
      ['a', 0],
      ['b', 1],
    ]);
    const markers = new Set(['b']);
    fixture.componentRef.setInput('focusDistances', distances);
    fixture.componentRef.setInput('markerIds', markers);
    fixture.detectChanges();
    const last = (method: string) =>
      fake.calls.filter((call) => call.method === method).at(-1)?.args[0];
    expect(last('setFocus')).toBe(distances);
    expect(last('setMarkers')).toBe(markers);
    fixture.componentRef.setInput('focusDistances', null);
    fixture.detectChanges();
    expect(last('setFocus')).toBeNull();
  });

  it('reads the focus count once, after a pause', async () => {
    jest.useFakeTimers();
    try {
      const fixture = await create();
      fixture.componentRef.setInput(
        'focusDistances',
        new Map([
          ['a', 0],
          ['b', 2],
        ]),
      );
      fixture.detectChanges();
      const live = (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="memory-graph-live"]',
      );
      expect(live?.textContent).not.toContain('within');
      jest.advanceTimersByTime(600);
      fixture.detectChanges();
      expect(live?.textContent).toContain('1 memory within 2 steps');
    } finally {
      jest.useRealTimers();
    }
  });

  it('closes the open group with Escape when nothing is selected', async () => {
    const fixture = await create();
    const closed = jest.fn();
    fixture.componentInstance.groupClose.subscribe(closed);
    const host = fixture.nativeElement as HTMLElement;
    const press = () =>
      host.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    press();
    expect(closed).not.toHaveBeenCalled();
    fixture.componentRef.setInput('openGroupId', 'g1');
    fixture.detectChanges();
    press();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('describes a bubble as a group that Enter opens', async () => {
    const bubble = {
      ...model.nodes[0],
      id: 'bubble:g1',
      cluster: 'Billing',
      bubble: { groupId: 'g1', count: 5, nodeIds: [] },
    };
    const fixture = TestBed.createComponent(MemoryGraphCanvasComponent);
    fixture.componentRef.setInput('model', { ...model, nodes: [bubble] });
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    host.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    fixture.detectChanges();
    expect(
      host.querySelector('[data-testid="memory-graph-live"]')?.textContent,
    ).toContain('Billing, group of 5 memories. Press Enter to open it.');
  });

  it('announces every memory link that an edge to a bubble stands for', async () => {
    const fixture = await create();
    const edge = {
      source: 'a',
      kind: 'semantic',
      weight: 1,
      dash: 'solid',
      opacity: 1,
    } as const;
    fixture.componentRef.setInput('model', {
      ...model,
      edges: [
        { ...edge, id: 'semantic:a:b', target: 'b' },
        {
          ...edge,
          id: 'bubble-edge:a|bubble:g1',
          target: 'bubble:g1',
          count: 3,
        },
      ],
    } satisfies GraphModel);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    host.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'n', bubbles: true }),
    );
    fixture.detectChanges();
    expect(
      host.querySelector('[data-testid="memory-graph-live"]')?.textContent,
    ).toContain('Alpha, fact, core, 4 links');
  });

  describe('with groups', () => {
    const memory = (id: string, subject: string, groupId: string) => ({
      ...model.nodes[0],
      id,
      groupId,
      cluster: groupId,
      wire: { ...model.nodes[0].wire, id, subject },
    });
    const bubble = (groupId: string, subject: string, count: number) => ({
      ...memory(`bubble:${groupId}`, subject, groupId),
      bubble: { groupId, count, nodeIds: [] },
    });
    const link = (source: string, target: string) =>
      ({ source, target, kind: 'subject', weight: 1 }) as const;
    const group = (id: string, count: number) => ({
      id,
      label: id,
      count,
      nodeIds: [],
      other: false,
    });
    const collapsed: GraphModel = {
      ...model,
      nodes: [bubble('g1', 'Alpha', 1), bubble('g2', 'Beta', 3)],
    };
    const opened: GraphModel = {
      ...model,
      nodes: [
        bubble('g1', 'Alpha', 1),
        memory('m1', 'Kiwi', 'g2'),
        memory('m2', 'Lemon', 'g2'),
        memory('m3', 'Mango', 'g2'),
      ],
    };
    const live = (host: HTMLElement) =>
      host
        .querySelector('[data-testid="memory-graph-live"]')
        ?.textContent?.trim();
    const createGrouped = async () => {
      const fixture = TestBed.createComponent(MemoryGraphCanvasComponent);
      fixture.componentRef.setInput('model', collapsed);
      fixture.componentRef.setInput('groups', [group('g1', 1), group('g2', 3)]);
      fixture.componentRef.setInput('edges', [
        link('m1', 'm2'),
        link('m2', 'm3'),
        link('m1', 'x'),
      ]);
      fixture.detectChanges();
      await settle();
      fixture.detectChanges();
      return fixture;
    };

    it('counts the memories and links behind the bubbles and names the groups', async () => {
      const fixture = await createGrouped();
      const host = fixture.nativeElement as HTMLElement;
      const label = 'Memory graph, 4 memories in 2 groups, 3 links';
      expect(host.getAttribute('aria-label')).toBe(label);
      expect(live(host)).toBe('Graph loaded, 4 memories in 2 groups');

      fixture.componentRef.setInput('model', opened);
      fixture.detectChanges();
      expect(host.getAttribute('aria-label')).toBe(label);

      fixture.componentRef.setInput('groups', [group('g1', 4)]);
      fixture.detectChanges();
      expect(host.getAttribute('aria-label')).toBe(
        'Memory graph, 4 memories in 1 group, 3 links',
      );
    });

    it('moves the keyboard position from an opened bubble to its first memory', async () => {
      const fixture = await createGrouped();
      const host = fixture.nativeElement as HTMLElement;
      const press = (key: string) => {
        host.dispatchEvent(new KeyboardEvent('keydown', { key }));
        fixture.detectChanges();
      };
      fixture.componentInstance.nodeSelect.subscribe(() => {
        fixture.componentRef.setInput('model', opened);
        fixture.componentRef.setInput('openGroupId', 'g2');
      });
      host.focus();
      press('n');
      press('n');
      expect(live(host)).toContain('g2, group of 3 memories');
      press('Enter');
      expect(live(host)).toBe('Opened group g2. Now at Kiwi');
      press('n');
      expect(live(host)).toContain('Lemon');
    });
  });

  it('keeps the wording of the canvas name without groups', async () => {
    const fixture = await create();
    const link = {
      source: 'a',
      target: 'b',
      kind: 'subject',
      weight: 1,
    } as const;
    fixture.componentRef.setInput('edges', [link]);
    fixture.componentRef.setInput('model', {
      ...model,
      edges: [{ ...link, id: 'subject:a:b', dash: 'dashed', opacity: 1 }],
    } satisfies GraphModel);
    fixture.detectChanges();
    expect(
      (fixture.nativeElement as HTMLElement).getAttribute('aria-label'),
    ).toBe('Memory graph, 2 memories, 1 links');
  });

  describe('pan to a memory that is not in the model yet', () => {
    const withC: GraphModel = {
      ...model,
      nodes: [...model.nodes, { ...model.nodes[0], id: 'c', label: 'C' }],
    };
    const focused = () =>
      fake.calls
        .filter((call) => call.method === 'focus')
        .map((call) => call.args[0]);

    it('pans once, after the model with the memory reached the renderer', async () => {
      const fixture = await create();
      fixture.componentInstance.panToNode('c');
      expect(focused()).toEqual([]);

      fixture.componentRef.setInput('model', withC);
      fixture.detectChanges();
      fake.emit('layoutState', { running: false });
      expect(focused()).toEqual(['c']);
      const methods = fake.calls.map((call) => call.method);
      expect(methods.lastIndexOf('setModel')).toBeLessThan(
        methods.indexOf('focus'),
      );
    });

    it('waits for the end of a running layout', async () => {
      const fixture = await create();
      fake.emit('layoutState', { running: true });
      fixture.componentInstance.panToNode('c');
      fixture.componentRef.setInput('model', withC);
      fixture.detectChanges();
      expect(focused()).toEqual([]);

      fake.emit('layoutState', { running: false });
      fake.emit('layoutState', { running: false });
      expect(focused()).toEqual(['c']);
    });

    it('drops the pending pan when the user takes the camera', async () => {
      const fixture = await create();
      fixture.componentInstance.panToNode('c');
      (fixture.nativeElement as HTMLElement).dispatchEvent(
        new WheelEvent('wheel', { bubbles: true }),
      );
      fixture.componentRef.setInput('model', withC);
      fixture.detectChanges();
      expect(focused()).toEqual([]);
    });

    it('drops a pending pan for a memory that never arrives', async () => {
      const fixture = await create();
      fake.emit('layoutState', { running: true });
      fixture.componentInstance.panToNode('zzz');
      fixture.componentRef.setInput('model', withC);
      fixture.detectChanges();
      fake.emit('layoutState', { running: false });
      expect(focused()).toEqual([]);
      // The memory shows up much later: the old pan must not fire.
      fake.emit('layoutState', { running: true });
      fixture.componentRef.setInput('model', {
        ...withC,
        nodes: [...withC.nodes, { ...model.nodes[0], id: 'zzz', label: 'Z' }],
      });
      fixture.detectChanges();
      fake.emit('layoutState', { running: false });
      expect(focused()).toEqual([]);
    });

    it('drops the pending pan on a press on the canvas', async () => {
      const fixture = await create();
      fixture.componentInstance.panToNode('c');
      (fixture.nativeElement as HTMLElement).dispatchEvent(
        new Event('pointerdown', { bubbles: true }),
      );
      fixture.componentRef.setInput('model', withC);
      fixture.detectChanges();
      expect(focused()).toEqual([]);
    });

    it('drops the pending pan when another memory is panned to', async () => {
      const fixture = await create();
      fixture.componentInstance.panToNode('c');
      fixture.componentInstance.panToNode('a');
      fixture.componentRef.setInput('model', withC);
      fixture.detectChanges();
      expect(focused()).toEqual(['a']);
    });
  });

  it('announces a group that opens and closes', async () => {
    const fixture = await create();
    const live = () =>
      (fixture.nativeElement as HTMLElement)
        .querySelector('[data-testid="memory-graph-live"]')
        ?.textContent?.trim();
    expect(live()).toBe('Graph loaded, 2 memories');

    fixture.componentRef.setInput('model', {
      ...model,
      nodes: model.nodes.map((node) => ({
        ...node,
        cluster: 'Billing',
        groupId: 'g1',
      })),
    });
    fixture.componentRef.setInput('openGroupId', 'g1');
    fixture.detectChanges();
    expect(live()).toBe('Opened group Billing');

    fixture.componentRef.setInput('openGroupId', null);
    fixture.detectChanges();
    expect(live()).toBe('Group closed');
  });

  it('waits for the group name before it announces an open group', async () => {
    const fixture = await create();
    const live = () =>
      (fixture.nativeElement as HTMLElement)
        .querySelector('[data-testid="memory-graph-live"]')
        ?.textContent?.trim();
    const group = (groupId: string, cluster: string): GraphModel => ({
      ...model,
      nodes: model.nodes.map((node) => ({ ...node, cluster, groupId })),
    });

    fixture.componentRef.setInput('openGroupId', 'g1');
    fixture.detectChanges();
    expect(live()).toBe('Graph loaded, 2 memories');

    fixture.componentRef.setInput('model', group('g1', 'Billing'));
    fixture.detectChanges();
    expect(live()).toBe('Opened group Billing');

    fixture.componentRef.setInput('model', group('g2', 'Search'));
    fixture.componentRef.setInput('openGroupId', 'g2');
    fixture.detectChanges();
    expect(live()).toBe('Opened group Search');
  });

  it('keeps the hover tooltip inside the pane near the right and bottom edges', async () => {
    const width = jest
      .spyOn(HTMLElement.prototype, 'offsetWidth', 'get')
      .mockReturnValue(200);
    const height = jest
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockReturnValue(30);
    try {
      const fixture = await create();
      const host = fixture.nativeElement as HTMLElement;
      Object.defineProperty(host, 'clientWidth', { value: 800 });
      Object.defineProperty(host, 'clientHeight', { value: 500 });
      const place = (x: number, y: number): [string, string] => {
        fake.emit('nodeHover', { id: 'a', x, y });
        fixture.detectChanges();
        fixture.detectChanges();
        const tooltip = host.querySelector(
          '[data-testid="memory-graph-tooltip"]',
        ) as HTMLElement;
        return [tooltip.style.left, tooltip.style.top];
      };

      expect(place(790, 490)).toEqual(['588px', '458px']);
      expect(place(100, 100)).toEqual(['112px', '118px']);
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });
});
