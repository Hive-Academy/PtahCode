import { TestBed } from '@angular/core/testing';
import { VSCodeService } from '@ptah-extension/core';
import type { CommandWorkNode } from '../model/command-center.store';
import { CommandSceneComponent } from './command-scene.component';
import { CommandSceneRenderer } from './command-scene-renderer';
import { SpriteCache } from './sprite-cache';

const root: CommandWorkNode = {
  id: 'root:r',
  kind: 'root',
  parentId: null,
  label: 'Ptah',
  providerId: null,
  state: 'completed',
};
const projection = { nodes: [root], edges: [] };

describe('CommandSceneComponent', () => {
  const context = Object.assign({} as CanvasRenderingContext2D, {
    setTransform: jest.fn(),
    clearRect: jest.fn(),
    fillRect: jest.fn(),
    beginPath: jest.fn(),
    moveTo: jest.fn(),
    lineTo: jest.fn(),
    bezierCurveTo: jest.fn(),
    ellipse: jest.fn(),
    arc: jest.fn(),
    stroke: jest.fn(),
    fill: jest.fn(),
    setLineDash: jest.fn(),
    drawImage: jest.fn(),
    createRadialGradient: jest.fn(() => ({ addColorStop: jest.fn() })),
    createLinearGradient: jest.fn(() => ({ addColorStop: jest.fn() })),
    closePath: jest.fn(),
    scale: jest.fn(),
    save: jest.fn(),
    restore: jest.fn(),
    clip: jest.fn(),
    fillText: jest.fn(),
  });
  const disconnect = jest.fn();
  const motionRemove = jest.fn();
  let onResize: ResizeObserverCallback;
  let getContext: jest.SpyInstance;
  let sprite: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => 800,
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: () => 600,
    });
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: class {
        public constructor(callback: ResizeObserverCallback) {
          onResize = callback;
        }
        public observe = jest.fn();
        public unobserve = jest.fn();
        public disconnect(): void {
          disconnect();
        }
      },
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: jest.fn(() => ({
        matches: false,
        addEventListener: jest.fn(),
        removeEventListener: motionRemove,
      })),
    });
    getContext = jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(() => context);
    sprite = jest
      .spyOn(SpriteCache.prototype, 'get')
      .mockImplementation(() => document.createElement('canvas'));
    jest
      .spyOn(SpriteCache.prototype, 'getHalo')
      .mockImplementation(() => document.createElement('canvas'));
    jest
      .spyOn(SpriteCache.prototype, 'getVoiceHalo')
      .mockImplementation(() => document.createElement('canvas'));
    TestBed.configureTestingModule({ imports: [CommandSceneComponent] });
  });

  afterEach(() => {
    getContext.mockRestore();
    sprite.mockRestore();
    jest.restoreAllMocks();
  });

  const create = async (reservedTop = 72) => {
    const fixture = TestBed.createComponent(CommandSceneComponent);
    fixture.componentRef.setInput('projection', projection);
    fixture.componentRef.setInput('reservedTop', reservedTop);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  };

  it('reuses the logo and retires old node canvases after a theme swap', async () => {
    TestBed.overrideProvider(VSCodeService, {
      useValue: { getPtahIconUri: () => 'ptah.svg' },
    });
    const image = document.createElement('img');
    const src = jest.spyOn(HTMLImageElement.prototype, 'src', 'set');
    const images = jest.spyOn(globalThis, 'Image').mockReturnValue(image);
    sprite.mockRestore();
    jest.mocked(SpriteCache.prototype.getHalo).mockRestore();
    const swap = jest.spyOn(CommandSceneRenderer.prototype, 'setSnapshot');
    const fixture = await create();
    fixture.componentRef.setInput('projection', {
      nodes: [root, { ...root, kind: 'agent', id: 'agent', parentId: root.id }],
      edges: [],
    });
    fixture.detectChanges();
    const currentCanvases = () => {
      const [snapshot] = swap.mock.calls[swap.mock.calls.length - 1];
      return snapshot.sprites
        .flatMap(({ image, halo }) => [image, halo])
        .filter(
          (item): item is HTMLCanvasElement =>
            item instanceof HTMLCanvasElement,
        );
    };
    const previous = currentCanvases();
    expect(previous).toHaveLength(3);
    fixture.componentRef.setInput('theme', 'light');
    fixture.detectChanges();
    expect(images).toHaveBeenCalledTimes(1);
    expect(src).toHaveBeenCalledTimes(1);
    const current = currentCanvases();
    expect(current).toHaveLength(3);
    for (const canvas of previous)
      expect([canvas.width, canvas.height]).toEqual([0, 0]);
    for (const canvas of current) {
      expect(previous).not.toContain(canvas);
      expect(canvas.width).toBeGreaterThan(0);
      expect(canvas.height).toBeGreaterThan(0);
    }
    fixture.destroy();
  });

  it('rebuilds the idle scene on context restoration and observes visibility and teardown', async () => {
    sprite.mockRestore();
    jest.mocked(SpriteCache.prototype.getHalo).mockRestore();
    jest.mocked(SpriteCache.prototype.getVoiceHalo).mockRestore();
    const pending = new Map<number, FrameRequestCallback>();
    let nextId = 0;
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((next) => {
      pending.set(++nextId, next);
      return nextId;
    });
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      pending.delete(id);
    });
    const snapshots = jest.spyOn(CommandSceneRenderer.prototype, 'setSnapshot');
    const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const fixture = await create();
    fixture.componentRef.setInput('projection', {
      nodes: [root, { ...root, id: 'a', parentId: root.id, kind: 'agent' }],
      edges: [],
    });
    fixture.detectChanges();
    const canvas: HTMLCanvasElement =
      fixture.nativeElement.querySelector('canvas');
    const resources = () => {
      const [snap] = snapshots.mock.calls[snapshots.mock.calls.length - 1];
      return [
        snap.sprites[0].image,
        snap.sprites[1].image,
        snap.sprites[1].halo,
        snap.voiceHalo,
      ];
    };
    const before = resources();
    expect(before.every((item) => item instanceof HTMLCanvasElement)).toBe(
      true,
    );
    const paint = (time: number) => {
      const callbacks = [...pending.values()];
      pending.clear();
      context.drawImage.mockClear();
      for (const callback of callbacks) callback(time);
      expect(pending.size).toBe(0);
      expect(context.drawImage).toHaveBeenCalled();
      return context.drawImage.mock.calls[0][0];
    };
    const backdrop = paint(1000);
    context.createLinearGradient.mockClear();
    canvas.dispatchEvent(new Event('contextrestored'));
    fixture.detectChanges();
    const [parent, child] = fixture.componentInstance.layout().nodes;
    expect(context.createLinearGradient).toHaveBeenCalledWith(
      parent.x,
      parent.y,
      child.x,
      child.y,
    );
    resources().forEach((item, i) => expect(item).not.toBe(before[i]));
    const restoredBackdrop = paint(1100);
    expect(restoredBackdrop).not.toBe(backdrop);
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    canvas.dispatchEvent(new Event('contextrestored'));
    fixture.detectChanges();
    expect(pending.size).toBe(0);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    fixture.detectChanges();
    expect(paint(1200)).not.toBe(restoredBackdrop);
    const remove = jest.spyOn(canvas, 'removeEventListener');
    fixture.destroy();
    expect(remove).toHaveBeenCalledWith(
      'contextrestored',
      expect.any(Function),
    );
    canvas.dispatchEvent(new Event('contextrestored'));
    expect(pending.size).toBe(0);
  });

  it('includes failed ids beyond the admission cap in renderer snapshots', async () => {
    const snapshots = jest.spyOn(CommandSceneRenderer.prototype, 'setSnapshot');
    const fixture = await create();
    const failed = Array.from({ length: 24 }, (_, i) => ({
      ...root,
      id: 'failed' + i,
      kind: 'agent',
      parentId: root.id,
      state: 'failed',
    }));
    fixture.componentRef.setInput('projection', {
      nodes: [root, ...failed],
      edges: [],
    });
    fixture.detectChanges();
    const [snap] = snapshots.mock.calls[snapshots.mock.calls.length - 1];
    expect(snap.layout.nodes.length).toBeLessThan(25);
    expect(snap.projectedFailedIds).toEqual(
      new Set(failed.map((node) => node.id)),
    );
    fixture.destroy();
  });

  it('keeps the displayed sprites intact when building a new theme throws', async () => {
    sprite.mockRestore();
    jest.mocked(SpriteCache.prototype.getVoiceHalo).mockRestore();
    const swap = jest.spyOn(CommandSceneRenderer.prototype, 'setSnapshot');
    const fixture = await create();
    const [previous] = swap.mock.calls[swap.mock.calls.length - 1];
    const canvases = [previous.sprites[0].image, previous.voiceHalo].filter(
      (image): image is HTMLCanvasElement => image instanceof HTMLCanvasElement,
    );
    expect(canvases).toHaveLength(2);
    const sizes = canvases.map(({ width, height }) => [width, height]);
    swap.mockClear();
    getContext.mockReturnValueOnce(null);
    fixture.componentRef.setInput('theme', 'light');
    expect(() => fixture.detectChanges()).toThrow(
      'Canvas 2D context unavailable',
    );
    expect(swap).not.toHaveBeenCalled();
    expect(canvases.map(({ width, height }) => [width, height])).toEqual(sizes);
    fixture.destroy();
  });

  it('destroys a hovered scene without emitting through the destroyed output', async () => {
    const fixture = await create();
    const emit = jest.spyOn(fixture.componentInstance.hoveredNodeId, 'emit');
    const canvas: HTMLCanvasElement =
      fixture.nativeElement.querySelector('canvas');
    const { x, y } = fixture.componentInstance.layout().nodes[0];
    const raf = jest.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
    canvas.dispatchEvent(
      new MouseEvent('pointermove', { clientX: x, clientY: y }),
    );
    raf.mock.calls[0][0](1000);
    expect(emit).toHaveBeenCalledWith(root.id);
    expect(() => fixture.destroy()).not.toThrow();
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('forwards plate inputs independently and clears departed IDs on relayout', async () => {
    const plate = jest.spyOn(CommandSceneRenderer.prototype, 'setPlateHoverId');
    const focus = jest.spyOn(CommandSceneRenderer.prototype, 'setFocusedId');
    const pin = jest.spyOn(CommandSceneRenderer.prototype, 'setPinnedId');
    const fixture = await create();
    const hover = jest.fn();
    fixture.componentInstance.hoveredNodeId.subscribe(hover);
    const child: CommandWorkNode = {
      ...root,
      id: 'delegate',
      kind: 'agent',
      parentId: root.id,
    };
    fixture.componentRef.setInput('projection', {
      nodes: [root, child],
      edges: [],
    });
    for (const input of ['plateHoverId', 'focusedId', 'pinnedId'])
      fixture.componentRef.setInput(input, child.id);
    fixture.detectChanges();
    await fixture.whenStable();
    for (const setter of [plate, focus, pin])
      expect(setter).toHaveBeenLastCalledWith(child.id);
    expect(hover).not.toHaveBeenCalled();
    const request = jest
      .mocked(SpriteCache.prototype.getHalo)
      .mock.calls.at(-1)?.[0];
    expect(request?.inks).toBeDefined();
    expect(sprite.mock.calls.some(([body]) => body === request)).toBe(true);
    fixture.componentRef.setInput('projection', projection);
    fixture.detectChanges();
    await fixture.whenStable();
    for (const setter of [plate, focus, pin])
      expect(setter).toHaveBeenLastCalledWith(null);
    fixture.destroy();
  });

  it('pauses off-screen painting and resumes when the canvas intersects', async () => {
    const original = globalThis.IntersectionObserver;
    let onIntersection: IntersectionObserverCallback = () => undefined;
    const intersectionDisconnect = jest.fn();
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      configurable: true,
      value: class {
        public observe = jest.fn();
        public disconnect = intersectionDisconnect;
        public constructor(callback: IntersectionObserverCallback) {
          onIntersection = callback;
        }
      },
    });
    try {
      const hidden = jest.spyOn(CommandSceneRenderer.prototype, 'setHidden');
      const fixture = await create();
      const canvas = fixture.nativeElement.querySelector(
        'canvas',
      ) as HTMLCanvasElement;
      onIntersection(
        [
          {
            target: canvas,
            isIntersecting: false,
          } as unknown as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      );
      expect(hidden).toHaveBeenLastCalledWith(true);
      onIntersection(
        [
          {
            target: canvas,
            isIntersecting: true,
          } as unknown as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      );
      expect(hidden).toHaveBeenLastCalledWith(false);
      fixture.destroy();
      expect(intersectionDisconnect).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(globalThis, 'IntersectionObserver', {
        configurable: true,
        value: original,
      });
    }
  });

  it('uses the supplied stage band height once for the bounded scene', async () => {
    const snapshots = jest.spyOn(CommandSceneRenderer.prototype, 'setSnapshot');
    const fixture = await create(144);
    expect(snapshots).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sceneRect: { x: 0, y: 154, width: 800, height: 384 },
      }),
    );
    expect(fixture.componentInstance.layout().nodes[0]).toEqual(
      expect.objectContaining({ x: 400, y: 346 }),
    );
    fixture.componentRef.setInput('reservedTop', 154);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(snapshots).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sceneRect: { x: 0, y: 164, width: 800, height: 374 },
      }),
    );
    fixture.destroy();
  });

  it('tracks compact stage heights and clears the scene when the band fills it', async () => {
    const snapshots = jest.spyOn(CommandSceneRenderer.prototype, 'setSnapshot');
    const fixture = await create();
    const stage = fixture.nativeElement.querySelector(
      '[aria-label="Command Center scene"]',
    ) as HTMLElement;
    const canvas = fixture.nativeElement.querySelector(
      'canvas',
    ) as HTMLCanvasElement;
    expect(fixture.componentInstance.layout().nodes[0].radius).toBeGreaterThan(
      0,
    );
    expect(stage.classList.contains('compact:min-h-0')).toBe(true);
    expect(getComputedStyle(fixture.nativeElement).display).toBe('block');

    let height = 210;
    Object.defineProperty(stage, 'clientHeight', {
      configurable: true,
      get: () => height,
    });
    const notifyResize = () => {
      onResize(
        [{ target: stage } as ResizeObserverEntry],
        {} as ResizeObserver,
      );
      fixture.detectChanges();
    };
    notifyResize();
    await fixture.whenStable();
    expect(canvas.height).toBe(210);
    expect(canvas.style.visibility).toBe('');
    expect(snapshots).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sceneRect: { x: 0, y: 82, width: 800, height: 66 },
      }),
    );
    expect(
      fixture.componentInstance
        .layout()
        .nodes.every((node) => Number.isFinite(node.radius) && node.radius > 0),
    ).toBe(true);

    height = 64;
    notifyResize();
    await fixture.whenStable();
    expect(canvas.height).toBe(64);
    expect(canvas.style.visibility).toBe('hidden');
    expect(snapshots).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sceneRect: { x: 0, y: 64, width: 800, height: 0 },
      }),
    );
    expect(fixture.componentInstance.layout().nodes).toEqual([]);
    fixture.destroy();
  });

  it('initializes and tears down when ResizeObserver is unavailable', async () => {
    const observer = globalThis.ResizeObserver;
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: undefined,
    });
    const themeDisconnect = jest.spyOn(
      MutationObserver.prototype,
      'disconnect',
    );
    const documentRemove = jest.spyOn(document, 'removeEventListener');
    const fixture = await create(72);
    const canvas = fixture.nativeElement.querySelector(
      'canvas',
    ) as HTMLCanvasElement;
    const remove = jest.spyOn(canvas, 'removeEventListener');
    fixture.destroy();
    expect(disconnect).not.toHaveBeenCalled();
    expect(themeDisconnect).toHaveBeenCalled();
    expect(motionRemove).toHaveBeenCalledWith('change', expect.any(Function));
    expect(documentRemove).toHaveBeenCalledWith(
      'visibilitychange',
      expect.any(Function),
    );
    expect(remove).toHaveBeenCalledWith('click', expect.any(Function));
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: observer,
    });
  });

  it('AC-I4 routes every rendered centre through canvas hover and click with overflow', async () => {
    Object.defineProperties(HTMLElement.prototype, {
      clientWidth: { configurable: true, get: () => 860 },
      clientHeight: { configurable: true, get: () => 430 },
    });
    const fixture = await create();
    const delegates = Array.from({ length: 24 }, (_, i) => ({
      ...root,
      id: 'agent' + i,
      kind: 'agent',
      parentId: root.id,
    }));
    fixture.componentRef.setInput('projection', {
      nodes: [root, ...delegates],
      edges: [],
    });
    fixture.detectChanges();
    await fixture.whenStable();
    const { nodes, overflowChip } = fixture.componentInstance.layout();
    expect(overflowChip).toBeTruthy();
    expect(nodes).toHaveLength(24);
    const canvas: HTMLCanvasElement =
      fixture.nativeElement.querySelector('canvas');
    expect(
      canvas.nextElementSibling?.classList.contains('pointer-events-none'),
    ).toBe(true);
    const hover = jest.fn(),
      select = jest.fn();
    fixture.componentInstance.hoveredNodeId.subscribe(hover);
    fixture.componentInstance.selection.subscribe(select);
    let hit: FrameRequestCallback | undefined;
    const raf = jest
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb) => {
        hit = cb;
        return 1;
      });
    for (const { node, x, y } of nodes) {
      const point = { clientX: x, clientY: y };
      canvas.dispatchEvent(new MouseEvent('pointermove', point));
      hit?.(1000);
      expect(hover).toHaveBeenLastCalledWith(node.id);
      expect(canvas.style.cursor).toBe('pointer');
      canvas.dispatchEvent(new MouseEvent('click', point));
      expect(select).toHaveBeenLastCalledWith(node.id);
    }
    raf.mockRestore();
    fixture.componentRef.setInput('projection', projection);
    fixture.detectChanges();
    expect(hover).toHaveBeenLastCalledWith(null);
    expect(canvas.style.cursor).toBe('');
    fixture.destroy();
  });

  it('positions the overflow pill below the page caption', async () => {
    const fixture = await create();
    fixture.componentInstance.layout.set({
      ...fixture.componentInstance.layout(),
      overflowChip: { text: '+2 more', x: 700, y: 550 },
    });
    fixture.detectChanges();
    const chip = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('span'),
    ).find((element) => element.textContent?.includes('+2 more'));
    expect(chip?.style.top).toBe('88px');
    expect(chip?.className).toContain('right-5');
  });

  it('refreshes inks after same-class data-theme switches and uses base content for idle', async () => {
    let onThemeChange: MutationCallback | undefined;
    const themeObserver = jest
      .spyOn(globalThis, 'MutationObserver')
      .mockImplementation((callback) => {
        onThemeChange = callback;
        return {
          observe: jest.fn(),
          disconnect: jest.fn(),
        } as unknown as MutationObserver;
      });
    const originalGetComputedStyle = window.getComputedStyle;
    const stageStyle = {
      color: 'rgb(1, 2, 3)',
      getPropertyValue: (name: string) => {
        if (name === '--state-ink-run')
          return document.documentElement.dataset['theme'] === 'forest'
            ? '#abcdef'
            : '#123456';
        if (name === '--bcm') return '50% 0 0';
        return '';
      },
    } as CSSStyleDeclaration;
    const style = jest
      .spyOn(window, 'getComputedStyle')
      .mockImplementation((element) =>
        element.getAttribute('role') === 'group'
          ? stageStyle
          : originalGetComputedStyle(element),
      );
    document.documentElement.dataset['theme'] = 'dark';
    const snapshots = jest.spyOn(CommandSceneRenderer.prototype, 'setSnapshot');
    const fixture = await create();
    fixture.detectChanges();
    expect(snapshots).toHaveBeenLastCalledWith(
      expect.objectContaining({
        inks: expect.objectContaining({
          run: '#123456',
          idle: 'oklch(50% 0 0)',
        }),
      }),
    );
    document.documentElement.dataset['theme'] = 'forest';
    onThemeChange?.([], {} as MutationObserver);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(snapshots).toHaveBeenLastCalledWith(
      expect.objectContaining({
        inks: expect.objectContaining({ run: '#abcdef' }),
      }),
    );
    fixture.destroy();
    snapshots.mockRestore();
    themeObserver.mockRestore();
    style.mockRestore();
    document.documentElement.removeAttribute('data-theme');
  });

  it('emits one hover for repeated moves, then null on leaving, without frame emissions', async () => {
    const fixture = await create();
    const hoverUpdate = jest.spyOn(
      CommandSceneRenderer.prototype,
      'setHoveredId',
    );
    const emissions: (string | null)[] = [];
    fixture.componentInstance.hoveredNodeId.subscribe((id) =>
      emissions.push(id),
    );
    const canvas = fixture.nativeElement.querySelector(
      'canvas',
    ) as HTMLCanvasElement;
    const frames: FrameRequestCallback[] = [];
    const raf = jest
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => {
        frames.push(callback);
        return frames.length;
      });
    canvas.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 400, clientY: 291 }),
    );
    canvas.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 400, clientY: 291 }),
    );
    expect(frames).toHaveLength(1);
    frames.shift()?.(1000);
    expect(emissions).toEqual([root.id]);
    canvas.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 400, clientY: 291 }),
    );
    frames.shift()?.(1016);
    expect(emissions).toEqual([root.id]);
    canvas.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 790, clientY: 590 }),
    );
    frames.shift()?.(1032);
    expect(emissions).toEqual([root.id, null]);
    expect(hoverUpdate.mock.calls).toEqual([[root.id], [null]]);
    canvas.dispatchEvent(new MouseEvent('pointerleave'));
    expect(emissions).toEqual([root.id, null]);
    raf.mockRestore();
    hoverUpdate.mockRestore();
    fixture.destroy();
  });

  it('resolves canvas inks for theme changes without rereading them for voice updates', async () => {
    const fixture = await create();
    const styles = jest.spyOn(window, 'getComputedStyle');
    const stage = (fixture.nativeElement as HTMLElement).querySelector(
      '[role="group"]',
    );
    const stageReads = () =>
      styles.mock.calls.filter(([element]) => element === stage).length;
    await fixture.whenStable();
    const initialReads = stageReads();
    fixture.componentRef.setInput('theme', 'light');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(stageReads()).toBeGreaterThan(initialReads);
    const lightReads = stageReads();
    fixture.componentRef.setInput('inputLevel', 0.5);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(stageReads()).toBe(lightReads);
    fixture.componentRef.setInput('theme', 'dark');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(stageReads()).toBeGreaterThan(lightReads);
    styles.mockRestore();
    fixture.destroy();
  });

  it('caps sprite and halo DPR, and updates voice without rebuilding their sprites', async () => {
    const originalDpr = window.devicePixelRatio;
    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      value: 3,
    });
    const halo = jest.spyOn(SpriteCache.prototype, 'getVoiceHalo');
    const fixture = await create();
    expect(sprite).toHaveBeenLastCalledWith(
      expect.objectContaining({ dpr: 2 }),
    );
    expect(halo).toHaveBeenLastCalledWith(expect.objectContaining({ dpr: 2 }));
    const spritesBefore = sprite.mock.calls.length;
    const halosBefore = halo.mock.calls.length;
    fixture.componentRef.setInput('outputLevel', 0.7);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(sprite.mock.calls).toHaveLength(spritesBefore);
    expect(halo.mock.calls).toHaveLength(halosBefore);
    fixture.destroy();
    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      value: originalDpr,
    });
  });

  it('emits selection from the canvas and releases listeners and observer on teardown', async () => {
    const fixture = await create();
    const selected: string[] = [];
    const hovered: (string | null)[] = [];
    fixture.componentInstance.selection.subscribe((id) => selected.push(id));
    fixture.componentInstance.hoveredNodeId.subscribe((id) => hovered.push(id));
    const canvas = fixture.nativeElement.querySelector(
      'canvas',
    ) as HTMLCanvasElement;
    canvas.dispatchEvent(
      new MouseEvent('click', { clientX: 400, clientY: 291 }),
    );
    expect(selected).toEqual([root.id]);
    canvas.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 400, clientY: 291 }),
    );
    canvas.dispatchEvent(new MouseEvent('pointerleave'));
    fixture.destroy();
    expect(disconnect).toHaveBeenCalledTimes(1);
    // hoveredNodeId emits only on change; no hover was resolved, so the last known value stays null.
    expect(hovered.at(-1) ?? null).toBeNull();
  });

  it('reports unavailable Canvas 2D so the page can show its list', async () => {
    getContext.mockImplementation(() => null);
    const fixture = TestBed.createComponent(CommandSceneComponent);
    const unavailable: boolean[] = [];
    fixture.componentInstance.canvasUnavailable.subscribe((value) =>
      unavailable.push(value),
    );
    fixture.componentRef.setInput('projection', projection);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(unavailable).toEqual([true]);
    fixture.destroy();
  });

  it('updates voice levels without relayout or sprite requests, but relayouts a projection change', async () => {
    const fixture = await create();
    const firstLayout = fixture.componentInstance.layout();
    const firstSpriteCount = sprite.mock.calls.length;
    const invalidate = jest.spyOn(CommandSceneRenderer.prototype, 'invalidate');
    fixture.componentRef.setInput('inputLevel', 0.5);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.layout()).toBe(firstLayout);
    expect(sprite).toHaveBeenCalledTimes(firstSpriteCount);
    expect(invalidate).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('projection', {
      nodes: [
        root,
        {
          id: 'cli:a',
          kind: 'agent',
          parentId: root.id,
          label: 'A',
          providerId: 'codex',
          state: 'completed',
        },
      ],
      edges: [],
    });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.layout()).not.toBe(firstLayout);
    expect(sprite.mock.calls.length).toBeGreaterThan(firstSpriteCount);
    invalidate.mockRestore();
    fixture.destroy();
  });

  it('AC-L2 rounds full measurements up and retains them across compact resizes', async () => {
    const fixture = await create();
    const element = document.createElement('button');
    fixture.componentInstance.setOverlayLabels([
      { id: root.id, element, width: 150, height: 40 },
    ]);
    const rect = jest.spyOn(element, 'getBoundingClientRect');
    const resize = (width: number, height: number) => {
      rect.mockReturnValue(new DOMRect(0, 0, width, height));
      onResize(
        [{ target: element } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      );
      fixture.detectChanges();
      return fixture.componentInstance.layout();
    };
    const full = resize(160.1, 44.2);
    expect(full.nodes[0].labelRect).toMatchObject({ width: 161, height: 45 });
    element.classList.add('plate-compact');
    expect(resize(44, 44)).toBe(full);
    element.classList.remove('plate-compact');
    expect(resize(0, 0)).toBe(full);
    expect(resize(172.3, 46.7).nodes[0].labelRect).toMatchObject({
      width: 173,
      height: 47,
    });
    fixture.destroy();
  });

  it('lays out root and child plates using their measured DOM sizes by node id', async () => {
    const child: CommandWorkNode = {
      id: 'child:builder',
      kind: 'child',
      parentId: root.id,
      label: 'Builder',
      providerId: 'codex',
      state: 'running',
    };
    const fixture = await create();
    fixture.componentRef.setInput('projection', {
      nodes: [root, child],
      edges: [],
    });
    fixture.detectChanges();
    const labels = [root, child].map((node, index) => {
      const element = document.createElement('button');
      element.dataset['nodeId'] = node.id;
      element.textContent = `${node.label}Provider · running`;
      Object.defineProperty(element, 'offsetWidth', {
        configurable: true,
        value: index ? 148 : 160,
      });
      Object.defineProperty(element, 'offsetHeight', {
        configurable: true,
        value: 44,
      });
      fixture.nativeElement.appendChild(element);
      return {
        id: node.id,
        element,
        width: element.offsetWidth,
        height: element.offsetHeight,
      };
    });
    fixture.componentInstance.setOverlayLabels(labels);
    fixture.detectChanges();
    await fixture.whenStable();
    const first = fixture.componentInstance.layout();
    expect(
      first.nodes.find((entry) => entry.node.id === root.id)?.labelRect,
    ).toMatchObject({ width: 160, height: 44 });
    expect(
      first.nodes.find((entry) => entry.node.id === child.id)?.labelRect,
    ).toMatchObject({ width: 148, height: 44 });
    fixture.componentInstance.setOverlayLabels([...labels]);
    fixture.detectChanges();
    expect(fixture.componentInstance.layout()).toBe(first);
    Object.defineProperty(labels[0].element, 'offsetWidth', {
      configurable: true,
      value: 172,
    });
    fixture.componentInstance.setOverlayLabels([
      { ...labels[0], width: labels[0].element.offsetWidth },
      labels[1],
    ]);
    fixture.detectChanges();
    expect(
      fixture.componentInstance
        .layout()
        .nodes.find((entry) => entry.node.id === root.id)?.labelRect?.width,
    ).toBe(172);
    fixture.destroy();
  });

  it('releases retired voice halos after setSnapshot on theme, DPR, context restore, and teardown', async () => {
    sprite.mockRestore();
    jest.mocked(SpriteCache.prototype.getHalo).mockRestore();
    jest.mocked(SpriteCache.prototype.getVoiceHalo).mockRestore();
    const originalDpr = Object.getOwnPropertyDescriptor(
      window,
      'devicePixelRatio',
    );
    let dpr = 1;
    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      get: () => dpr,
    });
    const liveAtSwap: boolean[] = [];
    const oldLiveAtSwap: boolean[] = [];
    let previousHalo: HTMLCanvasElement | undefined;
    const originalSetSnapshot = CommandSceneRenderer.prototype.setSnapshot;
    const swap = jest
      .spyOn(CommandSceneRenderer.prototype, 'setSnapshot')
      .mockImplementation(function (this: CommandSceneRenderer, snap) {
        const canvases = [
          ...snap.sprites.flatMap(({ image, halo }) => [image, halo]),
          snap.voiceHalo,
        ].filter(
          (item): item is HTMLCanvasElement =>
            item instanceof HTMLCanvasElement,
        );
        liveAtSwap.push(
          canvases.length > 0 &&
            canvases.every((item) => item.width > 0 && item.height > 0),
        );
        // The renderer still draws the old snapshot until this call returns.
        if (previousHalo) oldLiveAtSwap.push(previousHalo.width > 0);
        previousHalo = snap.voiceHalo as HTMLCanvasElement | undefined;
        return originalSetSnapshot.call(this, snap);
      });
    const destroySpy = jest.spyOn(CommandSceneRenderer.prototype, 'destroy');
    const disposeSpy = jest.spyOn(SpriteCache.prototype, 'dispose');
    try {
      const fixture = await create();
      const canvas: HTMLCanvasElement =
        fixture.nativeElement.querySelector('canvas');
      const currentVoiceHalo = () => {
        const [snap] = swap.mock.calls[swap.mock.calls.length - 1];
        expect(snap.voiceHalo).toBeInstanceOf(HTMLCanvasElement);
        return snap.voiceHalo as HTMLCanvasElement;
      };
      const first = currentVoiceHalo();
      expect([first.width, first.height]).toEqual([192, 192]);
      // Normal prune with live nodes keeps the voice halo in use.
      fixture.componentRef.setInput('projection', {
        nodes: [root, { ...root, id: 'a', kind: 'agent', parentId: root.id }],
        edges: [],
      });
      fixture.detectChanges();
      expect(currentVoiceHalo()).toBe(first);
      expect([first.width, first.height]).toEqual([192, 192]);
      // Theme change retires the old voice halo after setSnapshot hands over the new one.
      fixture.componentRef.setInput('theme', 'light');
      fixture.detectChanges();
      const themed = currentVoiceHalo();
      expect(themed).not.toBe(first);
      expect([first.width, first.height]).toEqual([0, 0]);
      expect([themed.width, themed.height]).toEqual([192, 192]);
      // DPR change retires the old voice halo.
      dpr = 2;
      fixture.componentRef.setInput('projection', {
        nodes: [root, { ...root, id: 'b', kind: 'agent', parentId: root.id }],
        edges: [],
      });
      fixture.detectChanges();
      const hiDpr = currentVoiceHalo();
      expect(hiDpr).not.toBe(themed);
      expect([themed.width, themed.height]).toEqual([0, 0]);
      expect([hiDpr.width, hiDpr.height]).toEqual([384, 384]);
      // Context restore retires the old voice halo.
      canvas.dispatchEvent(new Event('contextrestored'));
      fixture.detectChanges();
      const restored = currentVoiceHalo();
      expect(restored).not.toBe(hiDpr);
      expect([hiDpr.width, hiDpr.height]).toEqual([0, 0]);
      expect([restored.width, restored.height]).toEqual([384, 384]);
      // Teardown destroys the renderer before disposing the final cache.
      fixture.destroy();
      expect([restored.width, restored.height]).toEqual([0, 0]);
      expect(destroySpy.mock.invocationCallOrder[0]).toBeLessThan(
        disposeSpy.mock.invocationCallOrder[
          disposeSpy.mock.invocationCallOrder.length - 1
        ],
      );
      expect(liveAtSwap.every(Boolean)).toBe(true);
      expect(oldLiveAtSwap.length).toBeGreaterThan(3);
      expect(oldLiveAtSwap.every(Boolean)).toBe(true);
    } finally {
      if (originalDpr)
        Object.defineProperty(window, 'devicePixelRatio', originalDpr);
      else Reflect.deleteProperty(window, 'devicePixelRatio');
    }
  });

  it('defers context restoration while IntersectionObserver marks the canvas off-screen', async () => {
    const original = globalThis.IntersectionObserver;
    let onIntersection: IntersectionObserverCallback = () => undefined;
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      configurable: true,
      value: class {
        public observe = jest.fn();
        public disconnect = jest.fn();
        public constructor(callback: IntersectionObserverCallback) {
          onIntersection = callback;
        }
      },
    });
    sprite.mockRestore();
    jest.mocked(SpriteCache.prototype.getHalo).mockRestore();
    jest.mocked(SpriteCache.prototype.getVoiceHalo).mockRestore();
    const pending = new Map<number, FrameRequestCallback>();
    let nextId = 0;
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((next) => {
      pending.set(++nextId, next);
      return nextId;
    });
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      pending.delete(id);
    });
    jest.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    try {
      const snapshots = jest.spyOn(
        CommandSceneRenderer.prototype,
        'setSnapshot',
      );
      const fixture = await create();
      const canvas = fixture.nativeElement.querySelector(
        'canvas',
      ) as HTMLCanvasElement;
      const paint = (time: number) => {
        const callbacks = [...pending.values()];
        pending.clear();
        context.drawImage.mockClear();
        for (const callback of callbacks) callback(time);
        expect(pending.size).toBe(0);
        expect(context.drawImage).toHaveBeenCalled();
        return context.drawImage.mock.calls[0][0];
      };
      const initialVoiceHalo = snapshots.mock.calls[
        snapshots.mock.calls.length - 1
      ][0].voiceHalo as HTMLCanvasElement;
      const initialBackdrop = paint(1000);
      snapshots.mockClear();
      onIntersection(
        [
          {
            target: canvas,
            isIntersecting: false,
          } as unknown as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      );
      canvas.dispatchEvent(new Event('contextrestored'));
      fixture.detectChanges();
      expect(snapshots).not.toHaveBeenCalled();
      expect(pending.size).toBe(0);
      expect(initialVoiceHalo.width).toBeGreaterThan(0);
      onIntersection(
        [
          {
            target: canvas,
            isIntersecting: true,
          } as unknown as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      );
      fixture.detectChanges();
      expect(snapshots).toHaveBeenCalledTimes(1);
      expect([initialVoiceHalo.width, initialVoiceHalo.height]).toEqual([0, 0]);
      const restoredVoiceHalo = snapshots.mock.calls[0][0]
        .voiceHalo as HTMLCanvasElement;
      expect(restoredVoiceHalo).not.toBe(initialVoiceHalo);
      expect(restoredVoiceHalo.width).toBeGreaterThan(0);
      expect(paint(1100)).not.toBe(initialBackdrop);
      fixture.destroy();
    } finally {
      Object.defineProperty(globalThis, 'IntersectionObserver', {
        configurable: true,
        value: original,
      });
    }
  });
});
