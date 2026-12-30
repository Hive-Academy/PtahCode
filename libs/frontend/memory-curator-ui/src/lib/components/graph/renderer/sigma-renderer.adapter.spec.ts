const sigmaMockInstances: Array<{
  resize: jest.Mock;
  refresh: jest.Mock;
  scheduleRender: jest.Mock;
  setSettings: jest.Mock;
  on: jest.Mock;
  off: jest.Mock;
  kill: jest.Mock;
  getCamera: jest.Mock;
  getDimensions: jest.Mock;
  graphToViewport: jest.Mock;
  scaleSize: jest.Mock;
  setCustomBBox: jest.Mock;
}> = [];

const fa2LayoutStart = jest.fn();
const fa2LayoutStop = jest.fn();
const fa2LayoutKill = jest.fn();
const fa2LayoutIsRunning = jest.fn(() => false);
const fa2Assign = jest.fn();

jest.mock('sigma', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => {
    const camera = {
      on: jest.fn(),
      off: jest.fn(),
      getState: jest.fn(() => ({ x: 0.5, y: 0.5, ratio: 1 })),
      setState: jest.fn(),
      animate: jest.fn(),
      cancelAnimation: jest.fn(),
    };
    let customBBox: unknown = null;
    const instance = {
      getCustomBBox: jest.fn(() => customBBox),
      setCustomBBox: jest.fn((box: unknown) => {
        customBBox = box;
      }),
      resize: jest.fn(),
      refresh: jest.fn(),
      scheduleRender: jest.fn(),
      setSettings: jest.fn(),
      on: jest.fn(),
      off: jest.fn(),
      kill: jest.fn(),
      getCamera: jest.fn(() => camera),
      getDimensions: jest.fn(() => ({ width: 800, height: 600 })),
      graphToViewport: jest.fn(() => ({ x: 100, y: 100 })),
      scaleSize: jest.fn((size: number) => size),
      graphToFramedGraph: jest.fn((p: { x: number; y: number }) => p),
      viewportToGraph: jest.fn((p: { x: number; y: number }) => p),
      // 800 x 600 viewport onto the framed unit square.
      viewportToFramedGraph: jest.fn((p: { x: number; y: number }) => ({
        x: p.x / 800,
        y: p.y / 600,
      })),
    };
    sigmaMockInstances.push(instance);
    return instance;
  }),
}));

// The layer reads WebGL constants, which jsdom does not have.
jest.mock('sigma/rendering', () => ({
  __esModule: true,
  layerDashed: jest.fn(() => ({ name: 'dashed' })),
}));

jest.mock('graphology-layout-forceatlas2', () => ({
  __esModule: true,
  default: {
    assign: fa2Assign,
    inferSettings: jest.fn(() => ({})),
  },
}));

jest.mock('graphology-layout-forceatlas2/worker', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    start: fa2LayoutStart,
    stop: fa2LayoutStop,
    kill: fa2LayoutKill,
    isRunning: fa2LayoutIsRunning,
  })),
}));

import type Graph from 'graphology';
import Sigma from 'sigma';
import { FALLBACK_GRAPH_PALETTE } from '../graph-palette';
import { buildGraphModel } from '../model/build-graph-model';
import type { GraphModel } from '../model/graph.types';
import { MARKER_RING_COLOR, SELECTED_NODE_SCALE } from './graph-appearance';
import { createSigmaRenderer } from './sigma-renderer.adapter';

type Reducers = {
  nodeReducer: (
    key: string,
    data: { label: string | null; size: number; color: string },
    attributes: unknown,
    state: { isHovered: boolean },
  ) => Record<string, unknown>;
  edgeReducer: (
    key: string,
    data: { color: string },
  ) => { color: string; gapColor: string };
};
/** Options of the Sigma instance created last. */
const reducersOf = (): Reducers =>
  (Sigma as unknown as jest.Mock).mock.calls.at(-1)?.[2] as Reducers;
const sigmaHandler = (
  instance: { on: jest.Mock },
  event: string,
): ((...args: unknown[]) => void) =>
  instance.on.mock.calls.find(([name]) => name === event)?.[1];

/** ResizeObserver and requestAnimationFrame under test control. */
function controlFrames() {
  let observerCb: ResizeObserverCallback | null = null;
  globalThis.ResizeObserver = class {
    public constructor(cb: ResizeObserverCallback) {
      observerCb = cb;
    }
    public observe = jest.fn();
    public disconnect = jest.fn();
    public unobserve = jest.fn();
  } as unknown as typeof ResizeObserver;
  const queue = new Map<number, FrameRequestCallback>();
  let next = 0;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = jest.fn((cb: FrameRequestCallback) => {
    queue.set(++next, cb);
    return next;
  });
  globalThis.cancelAnimationFrame = jest.fn((id: number) => queue.delete(id));
  return {
    resizeTo(width: number, height: number) {
      observerCb?.(
        [{ contentRect: { width, height } } as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    },
    /** Runs every queued frame, including frames queued by those frames. */
    flushFrames() {
      for (let guard = 0; queue.size > 0 && guard < 20; guard++) {
        const frames = [...queue.values()];
        queue.clear();
        frames.forEach((cb) => cb(performance.now()));
      }
    },
    restore() {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancel;
    },
  };
}

const makeModel = (color = '#e4b94a'): GraphModel => ({
  nodes: [
    {
      id: 'a',
      label: 'Alpha',
      color,
      size: 6,
      cluster: 'c1',
      pinned: false,
      core: true,
      wire: {
        id: 'a',
        subject: 'Alpha',
        preview: 'Preview',
        tier: 'core',
        kind: 'fact',
        salience: 0.8,
        hits: 3,
        pinned: false,
        sessionId: null,
        workspaceRoot: '/ws',
        createdAt: 1,
        lastUsedAt: 1,
      },
    },
    {
      id: 'b',
      label: 'Beta',
      color,
      size: 6,
      cluster: 'c1',
      pinned: false,
      core: false,
      wire: {
        id: 'b',
        subject: 'Beta',
        preview: 'Preview',
        tier: 'recall',
        kind: 'event',
        salience: 0.5,
        hits: 1,
        pinned: false,
        sessionId: null,
        workspaceRoot: '/ws',
        createdAt: 2,
        lastUsedAt: 2,
      },
    },
  ],
  edges: [
    {
      id: 'semantic:a:b',
      source: 'a',
      target: 'b',
      kind: 'semantic',
      weight: 0.8,
      dash: 'solid',
      opacity: 0.6,
      color: '#69b3ec',
    },
  ],
  clusters: ['c1'],
  groups: [],
  layoutKey: 'none',
});

describe('SigmaRenderer', () => {
  beforeEach(() => {
    sigmaMockInstances.length = 0;
    fa2LayoutStart.mockClear();
    fa2LayoutStop.mockClear();
    fa2Assign.mockClear();
    globalThis.ResizeObserver = class {
      public observe = jest.fn();
      public disconnect = jest.fn();
      public unobserve = jest.fn();
    } as unknown as typeof ResizeObserver;
  });

  it('resizes Sigma without rebuilding graph or restarting layout', () => {
    const renderer = createSigmaRenderer();
    const container = document.createElement('div');
    renderer.mount(container, { reducedMotion: false });
    renderer.setModel(makeModel());
    expect(fa2LayoutStart).toHaveBeenCalledTimes(1);

    const sigma = sigmaMockInstances[0];
    sigma.resize.mockClear();
    sigma.refresh.mockClear();
    renderer.resize();
    expect(sigma.resize).toHaveBeenCalledTimes(1);
    expect(sigma.refresh).toHaveBeenCalledTimes(1);
    expect(sigma.resize.mock.invocationCallOrder[0]).toBeLessThan(
      sigma.refresh.mock.invocationCallOrder[0],
    );
    expect(fa2LayoutStart).toHaveBeenCalledTimes(1);
    renderer.destroy();
  });

  it('updates appearance without restarting layout when topology is unchanged and refreshes on palette or settings change', async () => {
    const renderer = createSigmaRenderer();
    const container = document.createElement('div');
    renderer.mount(container, { reducedMotion: false });
    renderer.setModel(makeModel('#e4b94a'));
    expect(fa2LayoutStart).toHaveBeenCalledTimes(1);

    const sigma = sigmaMockInstances[0];
    sigma.refresh.mockClear();
    renderer.setModel(makeModel('#7db4ff'));
    expect(fa2LayoutStart).toHaveBeenCalledTimes(1);
    // Sigma renders the new colors from the graph events of the upsert.
    expect(sigma.refresh).not.toHaveBeenCalled();

    sigma.refresh.mockClear();
    sigma.setSettings.mockClear();
    renderer.setLabelsVisible(true);
    await Promise.resolve();
    expect(sigma.setSettings).not.toHaveBeenCalled();
    expect(sigma.refresh).toHaveBeenCalledTimes(1);
    expect(sigma.refresh).toHaveBeenCalledWith({ schedule: true });

    // Adding a node changes topology and starts layout once more
    const expanded = makeModel('#7db4ff');
    renderer.setModel({
      ...expanded,
      nodes: [
        ...expanded.nodes,
        { ...expanded.nodes[0], id: 'c', label: 'Gamma' },
      ],
    });
    expect(fa2LayoutStart).toHaveBeenCalledTimes(2);
    renderer.destroy();
  });

  it('caches positions when layout is idle and invalidates on model or relayout', () => {
    const renderer = createSigmaRenderer();
    const container = document.createElement('div');
    renderer.mount(container, { reducedMotion: true });
    renderer.setModel(makeModel());

    const first = renderer.positions();
    const second = renderer.positions();
    expect(second).toBe(first);

    renderer.setModel(makeModel('#7db4ff'));
    const afterModel = renderer.positions();
    expect(afterModel).not.toBe(first);

    renderer.relayout();
    const afterRelayout = renderer.positions();
    expect(afterRelayout).not.toBe(afterModel);
    renderer.destroy();
  });

  it('skips ResizeObserver refresh when size is unchanged and coalesces resize refreshes per animation frame', () => {
    let observerCb: ResizeObserverCallback | null = null;
    globalThis.ResizeObserver = class {
      public constructor(cb: ResizeObserverCallback) {
        observerCb = cb;
      }
      public observe = jest.fn();
      public disconnect = jest.fn();
      public unobserve = jest.fn();
    } as unknown as typeof ResizeObserver;

    const rafQueue: FrameRequestCallback[] = [];
    const origRaf = globalThis.requestAnimationFrame;
    const origCancel = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = jest.fn((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    globalThis.cancelAnimationFrame = jest.fn();

    try {
      const renderer = createSigmaRenderer();
      const container = document.createElement('div');
      Object.defineProperty(container, 'clientWidth', {
        value: 390,
        configurable: true,
      });
      Object.defineProperty(container, 'clientHeight', {
        value: 600,
        configurable: true,
      });

      renderer.mount(container, { reducedMotion: true });
      const sigma = sigmaMockInstances[0];

      // Initial ResizeObserver callback with unchanged size (390x600) skips resize/refresh
      observerCb?.(
        [{ contentRect: { width: 390, height: 600 } } as ResizeObserverEntry],
        {} as ResizeObserver,
      );
      expect(sigma.resize).not.toHaveBeenCalled();
      expect(sigma.refresh).not.toHaveBeenCalled();

      // First draw: Sigma renders from the graph events; no extra full refresh
      renderer.setModel(makeModel());
      expect(sigma.refresh).not.toHaveBeenCalled();

      // Multiple size changes within one frame coalesce into a single rAF resize+refresh
      sigma.resize.mockClear();
      sigma.refresh.mockClear();
      observerCb?.(
        [{ contentRect: { width: 1200, height: 800 } } as ResizeObserverEntry],
        {} as ResizeObserver,
      );
      observerCb?.(
        [{ contentRect: { width: 1920, height: 1080 } } as ResizeObserverEntry],
        {} as ResizeObserver,
      );
      expect(rafQueue).toHaveLength(1);
      expect(sigma.resize).not.toHaveBeenCalled();

      rafQueue[0](16);
      expect(sigma.resize).toHaveBeenCalledTimes(1);
      expect(sigma.refresh).toHaveBeenCalledTimes(1);
      // One trailing frame after the last size change resizes again (forced)
      expect(rafQueue).toHaveLength(2);
      rafQueue[1](32);
      expect(sigma.resize).toHaveBeenCalledTimes(2);
      expect(sigma.resize).toHaveBeenLastCalledWith(true);
      renderer.destroy();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancel;
    }
  });

  it('re-fits camera on resize only when the user has not moved the camera', () => {
    const renderer = createSigmaRenderer();
    const container = document.createElement('div');
    renderer.mount(container, { reducedMotion: false });
    renderer.setModel(makeModel());

    const sigma = sigmaMockInstances[0];
    const camera = sigma.getCamera() as {
      setState: jest.Mock;
      animate: jest.Mock;
      on: jest.Mock;
    };

    // Unmoved camera: resize re-fits camera synchronously via setState
    camera.setState.mockClear();
    renderer.resize();
    expect(camera.setState).toHaveBeenCalledTimes(1);

    // User zooms -> camera is now user-owned, so resize does not override it
    renderer.zoom(1);
    camera.setState.mockClear();
    renderer.resize();
    expect(camera.setState).not.toHaveBeenCalled();

    // Explicit fit() resets auto-fit tracking so subsequent resize re-fits again
    renderer.fit();
    camera.setState.mockClear();
    renderer.resize();
    expect(camera.setState).toHaveBeenCalledTimes(1);
    renderer.destroy();
  });

  describe('camera fit after resize (S2)', () => {
    const mountAt = (width: number, height: number) => {
      const container = document.createElement('div');
      Object.defineProperty(container, 'clientWidth', { value: width });
      Object.defineProperty(container, 'clientHeight', { value: height });
      const renderer = createSigmaRenderer();
      renderer.mount(container, { reducedMotion: true });
      renderer.setModel(makeModel());
      const sigma = sigmaMockInstances[0];
      const camera = sigma.getCamera() as {
        setState: jest.Mock;
        on: jest.Mock;
      };
      return { renderer, container, sigma, camera };
    };

    it('forces a canvas resize, without a re-fit, when the device pixel ratio changes at the same CSS size', () => {
      const listeners: Array<() => void> = [];
      const removed: Array<() => void> = [];
      const queries: string[] = [];
      const origMatchMedia = globalThis.matchMedia;
      const origRatio = Object.getOwnPropertyDescriptor(
        window,
        'devicePixelRatio',
      );
      const setRatio = (value: number) =>
        Object.defineProperty(window, 'devicePixelRatio', {
          value,
          configurable: true,
        });
      setRatio(1);
      globalThis.matchMedia = jest.fn((query: string) => {
        queries.push(query);
        return {
          addEventListener: (_: string, cb: () => void) => listeners.push(cb),
          removeEventListener: (_: string, cb: () => void) => removed.push(cb),
        };
      }) as unknown as typeof matchMedia;
      try {
        const { renderer, sigma, camera } = mountAt(1549, 849);
        expect(queries).toEqual(['(resolution: 1dppx)']);
        sigma.resize.mockClear();
        sigma.refresh.mockClear();
        camera.setState.mockClear();

        setRatio(1.5);
        listeners[0]();

        expect(sigma.resize).toHaveBeenCalledWith(true);
        expect(sigma.refresh).toHaveBeenCalled();
        expect(camera.setState).not.toHaveBeenCalled();
        // The old query is released, one for the new ratio is armed.
        expect(removed).toContain(listeners[0]);
        expect(queries).toEqual([
          '(resolution: 1dppx)',
          '(resolution: 1.5dppx)',
        ]);
        expect(listeners).toHaveLength(2);

        renderer.destroy();
        expect(removed).toContain(listeners[1]);
        sigma.resize.mockClear();
        listeners[1]();
        expect(sigma.resize).not.toHaveBeenCalled();
      } finally {
        globalThis.matchMedia = origMatchMedia;
        if (origRatio)
          Object.defineProperty(window, 'devicePixelRatio', origRatio);
        else Reflect.deleteProperty(window, 'devicePixelRatio');
      }
    });

    it('fits the camera to the new size after a small to large resize without a gesture', () => {
      const frames = controlFrames();
      try {
        const { renderer, sigma, camera, container } = mountAt(390, 600);
        // Things that are not user gestures: a click (no travel), a pan to a
        // node, and camera updates from layout or fit animations.
        container.dispatchEvent(
          Object.assign(new Event('pointerdown'), {
            pointerId: 1,
            clientX: 10,
            clientY: 10,
          }),
        );
        container.dispatchEvent(new Event('pointerup'));
        renderer.focus('a');
        const updated = camera.on.mock.calls.find(
          ([name]) => name === 'updated',
        )?.[1] as () => void;
        updated();
        camera.setState.mockClear();
        sigma.refresh.mockClear();

        frames.resizeTo(1920, 1080);
        frames.resizeTo(1920, 1000); // a side panel docks in the next layout
        frames.flushFrames();

        // Leading and trailing frames both re-fit; the last fit follows the
        // last (forced) resize and the render that updates normalization.
        expect(sigma.resize).toHaveBeenLastCalledWith(true);
        expect(camera.setState).toHaveBeenCalledTimes(2);
        const lastFit = camera.setState.mock.invocationCallOrder.at(-1) ?? 0;
        const lastResize = sigma.resize.mock.invocationCallOrder.at(-1) ?? 0;
        const lastRefresh = sigma.refresh.mock.invocationCallOrder.at(-1) ?? 0;
        expect(lastFit).toBeGreaterThan(lastRefresh);
        expect(lastRefresh).toBeGreaterThan(lastResize);
        expect(camera.setState).toHaveBeenLastCalledWith(
          expect.objectContaining({ ratio: expect.any(Number) }),
        );
        renderer.destroy();
      } finally {
        frames.restore();
      }
    });

    it.each([
      [
        'drag',
        (container: HTMLElement) => {
          container.dispatchEvent(
            Object.assign(new Event('pointerdown'), {
              pointerId: 1,
              clientX: 10,
              clientY: 10,
            }),
          );
          container.dispatchEvent(
            Object.assign(new Event('pointermove'), {
              pointerId: 1,
              clientX: 30,
              clientY: 10,
              buttons: 1,
            }),
          );
        },
      ],
      [
        'wheel',
        (container: HTMLElement) => container.dispatchEvent(new Event('wheel')),
      ],
    ])('keeps the camera after a %s gesture', (_name, gesture) => {
      const frames = controlFrames();
      try {
        const { renderer, camera, container } = mountAt(390, 600);
        gesture(container);
        camera.setState.mockClear();
        frames.resizeTo(1920, 1080);
        frames.flushFrames();
        expect(camera.setState).not.toHaveBeenCalled();
        renderer.destroy();
      } finally {
        frames.restore();
      }
    });

    describe('layout end (S2)', () => {
      type Camera = {
        setState: jest.Mock;
        animate: jest.Mock;
        cancelAnimation: jest.Mock;
      };
      /** Mounted at phone width with the ForceAtlas2 worker running. */
      const mountRunning = () => {
        const container = document.createElement('div');
        Object.defineProperty(container, 'clientWidth', { value: 390 });
        Object.defineProperty(container, 'clientHeight', { value: 844 });
        const renderer = createSigmaRenderer();
        renderer.mount(container, { reducedMotion: false });
        fa2LayoutIsRunning.mockReturnValue(true);
        renderer.setModel(makeModel());
        const sigma =
          sigmaMockInstances[0] as (typeof sigmaMockInstances)[0] & {
            graphToFramedGraph: jest.Mock;
          };
        const camera = sigma.getCamera() as Camera;
        return { renderer, container, sigma, camera };
      };

      beforeEach(() => jest.useFakeTimers());
      afterEach(() => {
        jest.useRealTimers();
        fa2LayoutIsRunning.mockReturnValue(false);
      });

      it('fits the final extent when the layout ends after a resize mid-layout', () => {
        const frames = controlFrames();
        try {
          const { renderer, sigma, camera } = mountRunning();
          jest.advanceTimersByTime(2000);
          frames.resizeTo(1920, 1080);
          frames.flushFrames();
          // The resize fit is instant and stops any running camera animation.
          const midLayoutFit = camera.setState.mock.calls.at(-1)?.[0] as {
            x: number;
            y: number;
            ratio: number;
          };
          expect(midLayoutFit).toEqual(
            expect.objectContaining({ ratio: expect.any(Number) }),
          );
          expect(
            camera.cancelAnimation.mock.invocationCallOrder.at(-1),
          ).toBeLessThan(camera.setState.mock.invocationCallOrder.at(-1) ?? 0);

          // The layout keeps moving nodes: the normalization changes.
          sigma.graphToFramedGraph.mockImplementation(
            (p: { x: number; y: number }) => ({ x: p.x + 10, y: p.y + 10 }),
          );
          sigma.refresh.mockClear();
          camera.animate.mockClear();
          jest.advanceTimersByTime(2000);

          expect(fa2LayoutStop).toHaveBeenCalledTimes(1);
          expect(sigma.refresh).toHaveBeenCalledTimes(1);
          expect(camera.animate).toHaveBeenCalledTimes(1);
          expect(sigma.refresh.mock.invocationCallOrder[0]).toBeLessThan(
            camera.animate.mock.invocationCallOrder[0],
          );
          const finalFit = camera.animate.mock
            .calls[0][0] as typeof midLayoutFit;
          expect(finalFit.x).toBeCloseTo(midLayoutFit.x + 10);
          expect(finalFit.y).toBeCloseTo(midLayoutFit.y + 10);
          expect(finalFit.ratio).toBeCloseTo(midLayoutFit.ratio);
          renderer.destroy();
        } finally {
          frames.restore();
        }
      });

      it.each([
        [
          'a wheel gesture',
          (_renderer: unknown, el: HTMLElement) =>
            el.dispatchEvent(new Event('wheel')),
        ],
        [
          'a pan to a node',
          (renderer: ReturnType<typeof createSigmaRenderer>) =>
            renderer.focus('a'),
        ],
      ])('keeps the camera at the layout end after %s', (_name, move) => {
        const frames = controlFrames();
        try {
          const { renderer, container, sigma, camera } = mountRunning();
          jest.advanceTimersByTime(2000);
          move(renderer, container);
          camera.setState.mockClear();
          camera.animate.mockClear();
          sigma.refresh.mockClear();
          jest.advanceTimersByTime(2000);
          expect(fa2LayoutStop).toHaveBeenCalledTimes(1);
          expect(camera.setState).not.toHaveBeenCalled();
          expect(camera.animate).not.toHaveBeenCalled();
          expect(sigma.refresh).not.toHaveBeenCalled();
          renderer.destroy();
        } finally {
          frames.restore();
        }
      });

      it('fits again at the next layout end after an earlier pan to a node', () => {
        const frames = controlFrames();
        try {
          const { renderer, sigma, camera } = mountRunning();
          jest.advanceTimersByTime(4000); // first layout ends and fits
          renderer.focus('a'); // select a memory: the camera pans
          renderer.relayout(); // a filter change starts a new layout
          camera.animate.mockClear();
          sigma.refresh.mockClear();
          jest.advanceTimersByTime(4000);
          expect(camera.animate).toHaveBeenCalledTimes(1);
          renderer.destroy();
        } finally {
          frames.restore();
        }
      });

      it('fits the camera after the synchronous layout with reduced motion', () => {
        const container = document.createElement('div');
        Object.defineProperty(container, 'clientWidth', { value: 1920 });
        Object.defineProperty(container, 'clientHeight', { value: 1080 });
        const renderer = createSigmaRenderer();
        renderer.mount(container, { reducedMotion: true });
        const sigma = sigmaMockInstances.at(
          -1,
        ) as (typeof sigmaMockInstances)[0];
        const camera = sigma.getCamera() as Camera;
        renderer.setModel(makeModel());
        // The first layout needs no fit and no extra full refresh.
        expect(camera.setState).not.toHaveBeenCalled();
        expect(sigma.refresh).not.toHaveBeenCalled();
        camera.setState.mockClear();
        camera.animate.mockClear();

        renderer.relayout();

        // Instant, not animated. The first layout made no fit (see above).
        expect(camera.setState).toHaveBeenCalledTimes(1);
        expect(camera.animate).not.toHaveBeenCalled();
        renderer.destroy();
      });

      it('does not fit after destroy', () => {
        const { renderer, sigma, camera } = mountRunning();
        renderer.destroy();
        sigma.refresh.mockClear();
        jest.advanceTimersByTime(5000);
        expect(sigma.refresh).not.toHaveBeenCalled();
        expect(camera.animate).not.toHaveBeenCalled();
      });
    });

    it('cancels pending resize frames on destroy', () => {
      const frames = controlFrames();
      try {
        const { renderer, sigma } = mountAt(390, 600);
        frames.resizeTo(1920, 1080);
        renderer.destroy();
        sigma.resize.mockClear();
        frames.flushFrames();
        expect(sigma.resize).not.toHaveBeenCalled();
      } finally {
        frames.restore();
      }
    });
  });

  describe('pan to a node beside the inspector (E1)', () => {
    const mounted = () => {
      const renderer = createSigmaRenderer();
      renderer.mount(document.createElement('div'), { reducedMotion: true });
      renderer.setModel(makeModel());
      const sigma = sigmaMockInstances[0];
      const camera = sigma.getCamera() as { setState: jest.Mock };
      camera.setState.mockClear();
      return { renderer, sigma, camera };
    };

    it('centres the node without an inset', () => {
      const { renderer, camera } = mounted();
      const a = renderer.positions().get('a');
      renderer.focus('a');
      expect(camera.setState).toHaveBeenCalledWith({ x: a?.x, y: a?.y });
      renderer.destroy();
    });

    it('centres the node in the part of the canvas the inspector leaves visible', () => {
      const { renderer, camera } = mounted();
      const a = renderer.positions().get('a');
      renderer.focus('a', { rightInset: 320 });
      // Half the inset (160 px of 800) in framed units moves the camera right,
      // so the node sits at x = 240 px, the centre of the 480 px left free.
      const state = camera.setState.mock.calls.at(-1)?.[0] as {
        x: number;
        y: number;
      };
      expect(state.x).toBeCloseTo((a?.x ?? 0) + 160 / 800);
      expect(state.y).toBeCloseTo(a?.y ?? 0);
      renderer.destroy();
    });

    it('logs a camera animation that rejects instead of swallowing it', async () => {
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const renderer = createSigmaRenderer();
      renderer.mount(document.createElement('div'), { reducedMotion: false });
      renderer.setModel(makeModel());
      const sigma = sigmaMockInstances[0];
      const camera = sigma.getCamera() as { animate: jest.Mock };
      camera.animate.mockReturnValueOnce(Promise.reject(new Error('boom')));
      renderer.focus('a');
      await Promise.resolve();
      await Promise.resolve();
      expect(warn).toHaveBeenCalledWith(
        '[sigma-adapter] camera animation failed',
        expect.any(Error),
      );
      warn.mockRestore();
      renderer.destroy();
    });

    it('pans only when asked to reveal a node that the inspector covers', () => {
      const { renderer, sigma, camera } = mounted();
      sigma.graphToViewport.mockReturnValue({ x: 300, y: 200 });
      renderer.focus('a', { rightInset: 320, onlyIfHidden: true });
      expect(camera.setState).not.toHaveBeenCalled();
      sigma.graphToViewport.mockReturnValue({ x: 600, y: 200 });
      renderer.focus('a', { rightInset: 320, onlyIfHidden: true });
      expect(camera.setState).toHaveBeenCalledTimes(1);
      renderer.destroy();
    });
  });

  describe('selected and hovered node appearance (E1)', () => {
    it('labels and enlarges the selected node, labels the hovered node, and hides other labels', async () => {
      const renderer = createSigmaRenderer();
      renderer.mount(document.createElement('div'), { reducedMotion: true });
      renderer.setModel(makeModel());
      const sigma = sigmaMockInstances[0];
      const { nodeReducer } = reducersOf();
      const alpha = { label: 'Alpha', size: 6, color: '#e4b94a' };
      const beta = { label: 'Beta', size: 6, color: '#e4b94a' };

      sigma.refresh.mockClear();
      renderer.setSelection(['a']);
      renderer.setHighlight(null);
      renderer.setLabelsVisible(false);
      await Promise.resolve();
      expect(sigma.refresh).toHaveBeenCalledTimes(1);

      const selected = nodeReducer('a', alpha, {}, { isHovered: false });
      expect(selected).toMatchObject({
        label: 'Alpha',
        labelVisibility: 'visible',
        backdropVisibility: 'visible',
        backdropBorderWidth: 2,
        size: 6 * SELECTED_NODE_SCALE,
      });
      expect(nodeReducer('b', beta, {}, { isHovered: false })).toMatchObject({
        label: null,
        labelVisibility: 'auto',
        size: 6,
      });
      expect(nodeReducer('b', beta, {}, { isHovered: true })).toMatchObject({
        label: 'Beta',
        labelVisibility: 'visible',
        backdropVisibility: 'visible',
      });

      // The same selection again does not re-run the reducers
      sigma.refresh.mockClear();
      renderer.setSelection(['a']);
      await Promise.resolve();
      expect(sigma.refresh).not.toHaveBeenCalled();
      renderer.destroy();
    });

    it('dims nodes and edges outside the search highlight', () => {
      const renderer = createSigmaRenderer();
      renderer.mount(document.createElement('div'), { reducedMotion: true });
      renderer.setModel(makeModel());
      const { nodeReducer, edgeReducer } = reducersOf();
      renderer.setHighlight(new Set(['zzz']));
      expect(
        nodeReducer(
          'a',
          { label: 'Alpha', size: 6, color: '#e4b94a' },
          {},
          { isHovered: false },
        )['color'],
      ).toBe('#56616d');
      expect(edgeReducer('semantic:a:b', { color: '#69b3ec' }).color).toBe(
        'rgba(86, 97, 109, 0.12)',
      );
      renderer.setHighlight(new Set(['a']));
      expect(edgeReducer('semantic:a:b', { color: '#69b3ec' }).color).toBe(
        '#69b3ec',
      );
      renderer.destroy();
    });
  });

  it('reports layout progress at most every 250 ms while the layout runs (E2)', () => {
    const renderer = createSigmaRenderer();
    renderer.mount(document.createElement('div'), { reducedMotion: false });
    renderer.setModel(makeModel());
    const sigma = sigmaMockInstances[0];
    const afterRender = sigmaHandler(sigma, 'afterRender');
    const states: boolean[] = [];
    renderer.on('layoutState', ({ running }) => states.push(running));
    const now = jest.spyOn(performance, 'now');
    try {
      fa2LayoutIsRunning.mockReturnValue(true);
      now.mockReturnValue(1_000);
      afterRender();
      now.mockReturnValue(1_100);
      afterRender();
      now.mockReturnValue(1_300);
      afterRender();
      expect(states).toEqual([true, true]);
      fa2LayoutIsRunning.mockReturnValue(false);
      now.mockReturnValue(2_000);
      afterRender();
      expect(states).toEqual([true, true]);
    } finally {
      now.mockRestore();
      fa2LayoutIsRunning.mockReturnValue(false);
      renderer.destroy();
    }
  });

  describe('grouping', () => {
    const seeded = (layoutKey: string, offset = 0): GraphModel => {
      const model = makeModel();
      return {
        ...model,
        layoutKey,
        nodes: model.nodes.map((node, index) => ({
          ...node,
          seed: { x: offset + index, y: offset - index },
        })),
      };
    };
    const grouped = (): GraphModel => ({
      ...seeded('topic'),
      groups: [
        {
          id: 'g1',
          label: 'A topic name that is much too long for a chip',
          count: 2,
          slot: 0,
          color: '#e57373',
          other: false,
          nodeIds: ['a', 'b', 'not-loaded'],
        },
      ],
    });
    const mount = (reducedMotion = false) => {
      const container = document.createElement('div');
      const renderer = createSigmaRenderer();
      renderer.mount(container, { reducedMotion });
      return { container, renderer, sigma: sigmaMockInstances[0] };
    };

    it('starts new nodes from their seed', () => {
      const { renderer } = mount();
      renderer.setModel(seeded('topic', 5));
      expect(renderer.positions().get('b')).toEqual({ x: 6, y: 4 });
      renderer.destroy();
    });

    it('seeds again and restarts the layout with a new worker only when the layout key changes', () => {
      const { renderer } = mount();
      renderer.setModel(seeded('none'));
      fa2LayoutStart.mockClear();
      fa2LayoutKill.mockClear();

      renderer.setModel(seeded('none', 50));
      expect(renderer.positions().get('a')).toEqual({ x: 0, y: 0 });
      expect(fa2LayoutStart).not.toHaveBeenCalled();

      renderer.setModel(seeded('topic', 50));
      expect(renderer.positions().get('a')).toEqual({ x: 50, y: 50 });
      expect(fa2LayoutKill).toHaveBeenCalledTimes(1);
      expect(fa2LayoutStart).toHaveBeenCalledTimes(1);
      renderer.destroy();
    });

    it('falls back to the hashed start position, but keeps a frozen picture', () => {
      const { renderer } = mount();
      renderer.setModel(makeModel());
      const hashed = renderer.positions().get('a');
      renderer.setModel(seeded('topic', 50));
      renderer.setModel(makeModel());
      expect(renderer.positions().get('a')).toEqual(hashed);

      renderer.setModel(seeded('topic', 50));
      renderer.setFrozen(true);
      fa2LayoutStart.mockClear();
      renderer.setModel(makeModel());
      expect(renderer.positions().get('a')).toEqual({ x: 50, y: 50 });
      expect(fa2LayoutStart).not.toHaveBeenCalled();
      renderer.destroy();
    });

    it('fits the camera at the end of a layout that a new key started', () => {
      jest.useFakeTimers();
      try {
        const { renderer, sigma } = mount();
        renderer.setModel(seeded('none'));
        jest.advanceTimersByTime(5000);
        const camera = sigma.getCamera() as { animate: jest.Mock };
        camera.animate.mockClear();
        renderer.setModel(seeded('topic'));
        expect(camera.animate).not.toHaveBeenCalled();
        jest.advanceTimersByTime(5000);
        expect(camera.animate).toHaveBeenCalledTimes(1);
        renderer.destroy();
      } finally {
        jest.useRealTimers();
      }
    });

    it.each([
      [
        'a zoom',
        (renderer: ReturnType<typeof createSigmaRenderer>) => renderer.zoom(1),
      ],
      [
        'a pan to a node',
        (renderer: ReturnType<typeof createSigmaRenderer>) =>
          renderer.focus('a'),
      ],
    ])(
      'fits the camera again after %s when a new key seeds again',
      (_name, move) => {
        jest.useFakeTimers();
        try {
          const { renderer, sigma } = mount();
          renderer.setModel(seeded('none'));
          jest.advanceTimersByTime(5000);
          move(renderer);
          const camera = sigma.getCamera() as { animate: jest.Mock };
          camera.animate.mockClear();
          renderer.setModel(seeded('topic'));
          jest.advanceTimersByTime(5000);
          expect(camera.animate).toHaveBeenCalledTimes(1);
          expect(camera.animate.mock.calls[0][0]).toEqual({
            x: expect.any(Number),
            y: expect.any(Number),
            ratio: expect.any(Number),
          });
          renderer.destroy();
        } finally {
          jest.useRealTimers();
        }
      },
    );

    describe('a frozen picture and a new key', () => {
      /** Factor of the layout: seeds are 1 apart, real pictures are much larger. */
      const LAYOUT_SCALE = 40;
      const topics = {
        t1: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'],
        t2: ['b1', 'b2', 'b3', 'b4'],
        t3: ['c1', 'c2', 'c3', 'c4'],
      };
      const topicModel = (
        groups: Readonly<Record<string, readonly string[]>>,
        collapse: boolean,
        openGroupId: string | null = null,
      ): GraphModel =>
        buildGraphModel(
          Object.values(groups)
            .flat()
            .map((id) => ({ ...makeModel().nodes[0].wire, id, subject: id })),
          [],
          { colorBy: 'cluster', sizeBy: 'salience' },
          FALLBACK_GRAPH_PALETTE,
          {
            assignment: {
              key: 'topic',
              groups: Object.entries(groups).map(([id, nodeIds]) => ({
                id,
                label: id,
                count: nodeIds.length,
                nodeIds,
                other: false,
              })),
              byNode: new Map(
                Object.entries(groups).flatMap(([id, nodeIds]) =>
                  nodeIds.map((node) => [node, id] as const),
                ),
              ),
              loaded: Object.values(groups).flat().length,
            },
            collapse,
            openGroupId,
          },
        );
      /** A frozen picture at the scale that a layout gives. */
      const frozenPicture = (model: GraphModel) => {
        const { renderer, sigma } = mount();
        renderer.setModel(model);
        const graph = (Sigma as unknown as jest.Mock).mock.calls.at(
          -1,
        )?.[0] as Graph;
        graph.updateEachNodeAttributes((_id, attributes) => ({
          ...attributes,
          x: attributes['x'] * LAYOUT_SCALE,
          y: attributes['y'] * LAYOUT_SCALE,
        }));
        renderer.setFrozen(true);
        fa2LayoutStart.mockClear();
        const camera = sigma.getCamera() as {
          animate: jest.Mock;
          setState: jest.Mock;
        };
        return { renderer, sigma, graph, camera };
      };
      const positionsOf = (graph: Graph) =>
        new Map(graph.mapNodes((id, { x, y }) => [id, { x, y }] as const));
      /** Finite places, and no disc on another one, as Sigma draws them at `ratio`. */
      const expectNoOverlap = (graph: Graph, ratio: number): void => {
        const nodes = graph.mapNodes((id, { x, y, size }) => ({
          id,
          x: x as number,
          y: y as number,
          radius: (size as number) * Math.sqrt(ratio),
        }));
        for (const node of nodes) {
          expect([node.x, node.y, node.radius].every(Number.isFinite)).toBe(
            true,
          );
          for (const other of nodes)
            if (other.id < node.id)
              expect(
                Math.hypot(node.x - other.x, node.y - other.y),
              ).toBeGreaterThanOrEqual(node.radius + other.radius);
        }
      };
      /** The `0` key: the camera shows every node centre. */
      const expectFits = (
        renderer: ReturnType<typeof createSigmaRenderer>,
        camera: { animate: jest.Mock },
        graph: Graph,
      ): void => {
        camera.animate.mockClear();
        renderer.fit();
        const { x, y, ratio } = camera.animate.mock.calls[0][0] as {
          x: number;
          y: number;
          ratio: number;
        };
        graph.forEachNode((_id, node) => {
          expect(Math.abs(node['x'] - x)).toBeLessThanOrEqual(ratio / 2);
          expect(Math.abs(node['y'] - y)).toBeLessThanOrEqual(ratio / 2);
        });
      };

      const fewer = { t1: topics.t1, t3: topics.t3 };
      const split = {
        t1: topics.t1.slice(0, 4),
        t9: topics.t1.slice(4),
        t2: topics.t2,
        t3: topics.t3,
      };
      const merged = { t1: topics.t1, t8: [...topics.t2, ...topics.t3] };

      it.each([
        ['down after a forget', fewer],
        ['down after a merge', merged],
        ['up', split],
      ])(
        'keeps every memory in place with hulls when the group count goes %s',
        (_name, next) => {
          const { renderer, graph, camera } = frozenPicture(
            topicModel(topics, false),
          );
          const before = positionsOf(graph);
          renderer.setModel(topicModel(next, false));
          const after = positionsOf(graph);
          expect(after.size).toBe(Object.values(next).flat().length);
          for (const [id, point] of after)
            expect(point).toEqual(before.get(id));
          expect(fa2LayoutStart).not.toHaveBeenCalled();
          expectNoOverlap(graph, 1);
          expectFits(renderer, camera, graph);
          renderer.destroy();
        },
      );

      it.each([
        ['down after a forget', fewer, ['bubble:t1', 'bubble:t3']],
        ['down after a merge', merged, ['bubble:t1']],
        ['up', split, ['bubble:t1', 'bubble:t2', 'bubble:t3']],
      ])(
        'keeps the other bubbles in place when the group count goes %s',
        (_name, next, survivors) => {
          const { renderer, graph, camera } = frozenPicture(
            topicModel(topics, true),
          );
          const before = positionsOf(graph);
          renderer.setModel(topicModel(next, true));
          const after = positionsOf(graph);
          expect(after.size).toBe(Object.keys(next).length);
          for (const id of survivors)
            expect(after.get(id)).toEqual(before.get(id));
          expect(fa2LayoutStart).not.toHaveBeenCalled();
          expectNoOverlap(graph, 1.8);
          expectFits(renderer, camera, graph);
          renderer.destroy();
        },
      );

      it('puts a bubble that split off next to the bubble its memories came from', () => {
        const { renderer, graph } = frozenPicture(topicModel(topics, true));
        const source = positionsOf(graph).get('bubble:t1');
        renderer.setModel(topicModel(split, true));
        const part = positionsOf(graph).get('bubble:t9');
        expect(
          Math.hypot(
            (part?.x ?? NaN) - (source?.x ?? NaN),
            (part?.y ?? NaN) - (source?.y ?? NaN),
          ),
        ).toBeLessThan(80);
        renderer.destroy();
      });

      it('collapses, opens and expands groups without a disc on another one', () => {
        const { renderer, graph } = frozenPicture(topicModel(topics, false));
        for (const model of [
          topicModel(topics, true),
          topicModel(topics, true, 't1'),
          topicModel(topics, false),
        ]) {
          renderer.setModel(model);
          expect(graph.order).toBe(model.nodes.length);
          expectNoOverlap(graph, 1);
        }
        renderer.destroy();
      });

      it('gives a new memory a free place beside its group', () => {
        const { renderer, graph } = frozenPicture(topicModel(topics, false));
        const before = positionsOf(graph);
        renderer.setModel(
          topicModel({ ...topics, t2: [...topics.t2, 'b5'] }, false),
        );
        for (const [id, point] of before)
          expect(positionsOf(graph).get(id)).toEqual(point);
        expectNoOverlap(graph, 1);
        renderer.destroy();
      });

      it('gives a node with a broken position a new place', () => {
        const { renderer, graph } = frozenPicture(topicModel(topics, false));
        graph.setNodeAttribute('b1', 'x', NaN);
        renderer.setModel(topicModel(split, false));
        expectNoOverlap(graph, 1);
        renderer.destroy();
      });

      it('keeps the camera of the user, and fits when the user did not move it', () => {
        const { renderer, sigma, camera } = frozenPicture(
          topicModel(topics, true),
        );
        camera.setState.mockClear();
        sigma.refresh.mockClear();
        renderer.setModel(topicModel(split, true));
        expect(camera.setState).toHaveBeenCalledTimes(1);
        expect(sigma.refresh.mock.invocationCallOrder[0]).toBeLessThan(
          camera.setState.mock.invocationCallOrder[0],
        );
        renderer.zoom(1);
        camera.setState.mockClear();
        renderer.setModel(topicModel(topics, true));
        expect(camera.setState).not.toHaveBeenCalled();
        renderer.destroy();
      });

      it('frames one last bubble by its size, and stops when a second one comes', () => {
        const { renderer, sigma, graph } = frozenPicture(
          topicModel(topics, true),
        );
        expect(sigma.setCustomBBox).not.toHaveBeenCalled();
        renderer.setModel(topicModel({ t1: topics.t1 }, true));
        const { x, y, size } = graph.getNodeAttributes('bubble:t1');
        const box = sigma.setCustomBBox.mock.calls[0][0];
        expect((box.x[0] + box.x[1]) / 2).toBeCloseTo(x);
        expect((box.y[0] + box.y[1]) / 2).toBeCloseTo(y);
        expect(box.x[1] - box.x[0]).toBeGreaterThan(size * 8);
        renderer.setModel(topicModel(fewer, true));
        expect(sigma.setCustomBBox).toHaveBeenLastCalledWith(null);
        renderer.destroy();
      });

      it.each([
        ['a running layout', false, false],
        ['reduced motion', true, false],
        ['a frozen graph with nothing left to keep', false, true],
      ])(
        'keeps a lone node in the centre of its box: %s',
        (_name, reducedMotion, frozen) => {
          const { renderer, sigma } = mount(reducedMotion);
          renderer.setModel(topicModel(topics, true));
          renderer.setFrozen(frozen);
          fa2LayoutStart.mockClear();
          fa2Assign.mockClear();
          renderer.setModel(topicModel({ n1: ['x1', 'x2'] }, true));
          renderer.relayout();
          expect(fa2LayoutStart).not.toHaveBeenCalled();
          expect(fa2Assign).not.toHaveBeenCalled();
          const point = renderer.positions().get('bubble:n1');
          const box = sigma.setCustomBBox.mock.calls.at(-1)?.[0];
          expect((box.x[0] + box.x[1]) / 2).toBeCloseTo(point?.x ?? NaN);
          expect((box.y[0] + box.y[1]) / 2).toBeCloseTo(point?.y ?? NaN);
          renderer.destroy();
        },
      );

      it('fits a lone node with camera ratio 1', () => {
        const { renderer, camera } = frozenPicture(topicModel(topics, true));
        camera.setState.mockClear();
        renderer.setModel(topicModel({ t1: topics.t1 }, true));
        expect(camera.setState).toHaveBeenCalledWith(
          expect.objectContaining({ ratio: 1 }),
        );
        camera.animate.mockClear();
        renderer.fit();
        expect(camera.animate.mock.calls[0][0].ratio).toBe(1);
        renderer.destroy();
      });

      it.each([
        ['the user moved the camera', split, true],
        ['the key did not change', { ...topics, t2: ['b1', 'b2'] }, false],
      ])(
        'refreshes before it reports the viewport, without a fit, when %s',
        (_name, next, zoom) => {
          const { renderer, sigma, camera } = frozenPicture(
            topicModel(topics, false),
          );
          if (zoom) renderer.zoom(1);
          camera.setState.mockClear();
          sigma.refresh.mockClear();
          const refreshesSeen: number[] = [];
          renderer.on('viewportChange', () =>
            refreshesSeen.push(sigma.refresh.mock.calls.length),
          );
          renderer.setModel({
            ...topicModel(next, false),
            ...(zoom ? {} : { layoutKey: topicModel(topics, false).layoutKey }),
          });
          expect(refreshesSeen).toEqual([1]);
          expect(camera.setState).not.toHaveBeenCalled();
          renderer.destroy();
        },
      );

      it.each([NaN, Infinity])(
        'gives every node a finite place when a size or a position is %s',
        (broken) => {
          const { renderer, graph } = frozenPicture(topicModel(topics, false));
          graph.setNodeAttribute('b1', 'x', broken);
          const next = topicModel(
            { ...topics, t2: [...topics.t2, 'b5'] },
            false,
          );
          renderer.setModel({
            ...next,
            nodes: next.nodes.map((node) =>
              ['a1', 'b5'].includes(node.id) ? { ...node, size: broken } : node,
            ),
          });
          expect(graph.order).toBe(next.nodes.length);
          for (const { x, y } of positionsOf(graph).values())
            expect([x, y].every(Number.isFinite)).toBe(true);
          renderer.destroy();
        },
      );

      it('fits the one-step layout that follows an animated layout', () => {
        const { renderer, camera } = frozenPicture(topicModel(topics, false));
        camera.animate.mockClear();
        renderer.setModel(topicModel({ n1: ['x1', 'x2', 'x3'] }, false));
        expect(camera.animate).toHaveBeenCalledTimes(1);
        renderer.destroy();
      });

      it('lays out once when nothing of the frozen picture is left to keep', () => {
        const { renderer, graph } = frozenPicture(topicModel(topics, false));
        fa2Assign.mockClear();
        renderer.setModel(topicModel({ n1: ['x1', 'x2', 'x3'] }, false));
        expect(graph.order).toBe(3);
        expect(fa2Assign).toHaveBeenCalledTimes(1);
        expect(fa2LayoutStart).not.toHaveBeenCalled();
        renderer.destroy();
      });
    });

    it('applies focus and markers in the reducers, and refreshes only on a change', async () => {
      const { renderer, sigma } = mount();
      renderer.setModel(makeModel());
      const { nodeReducer, edgeReducer } = reducersOf();
      const beta = { label: 'Beta', size: 6, color: '#e4b94a' };
      sigma.refresh.mockClear();
      renderer.setFocus(new Map([['a', 0]]));
      renderer.setMarkers(new Set(['b']));
      await Promise.resolve();
      expect(sigma.refresh).toHaveBeenCalledTimes(1);
      expect(nodeReducer('b', beta, {}, { isHovered: false })['color']).toBe(
        '#56616d',
      );
      expect(edgeReducer('semantic:a:b', { color: '#69b3ec' }).color).toBe(
        'rgba(86, 97, 109, 0.12)',
      );
      renderer.setFocus(new Map([['a', 0]]));
      renderer.setMarkers(new Set(['b']));
      await Promise.resolve();
      expect(sigma.refresh).toHaveBeenCalledTimes(1);
      renderer.setFocus(null);
      expect(nodeReducer('b', beta, {}, { isHovered: false })).toMatchObject({
        color: '#e4b94a',
        backdropBorderColor: MARKER_RING_COLOR,
      });
      renderer.destroy();
    });

    it('labels a bubble with labels off and grows a counted edge up to a cap', () => {
      const { renderer } = mount();
      const model = makeModel();
      const withCount = (count: number): GraphModel => ({
        ...model,
        nodes: model.nodes.map((node) => ({
          ...node,
          bubble: { groupId: 'g1', count: 4, nodeIds: [] },
        })),
        edges: [{ ...model.edges[0], count }],
      });
      const graph = (Sigma as unknown as jest.Mock).mock.calls.at(-1)?.[0] as {
        getNodeAttributes(id: string): Record<string, unknown>;
        getEdgeAttribute(id: string, name: string): number;
      };
      const sizes = [1, 8, 5000].map((count) => {
        renderer.setModel(withCount(count));
        return graph.getEdgeAttribute('semantic:a:b', 'size');
      });
      expect(sizes).toEqual([1, 4, 6]);
      expect(
        reducersOf().nodeReducer(
          'a',
          { label: 'Alpha', size: 6, color: '#e4b94a' },
          graph.getNodeAttributes('a'),
          { isHovered: false },
        ),
      ).toMatchObject({ label: 'Alpha', labelVisibility: 'visible' });
      renderer.destroy();
    });

    it('draws gaps only in a mixed link, also after the kind of a link changes', () => {
      const { renderer } = mount();
      const model = makeModel();
      const gapOf = (kind: 'session' | 'mixed') => {
        renderer.setModel({
          ...model,
          edges: [{ ...model.edges[0], kind, count: 2 }],
        });
        return reducersOf().edgeReducer(model.edges[0].id, {
          color: '#69b3ec',
        }).gapColor;
      };
      expect(gapOf('session')).toBe('#69b3ec');
      expect(gapOf('mixed')).toBe('rgba(0, 0, 0, 0)');
      expect(gapOf('session')).toBe('#69b3ec');
      renderer.destroy();
    });

    describe('hulls', () => {
      const layers = (container: HTMLElement) =>
        [...container.querySelectorAll<HTMLCanvasElement>('canvas')].map(
          (canvas) => canvas.dataset['layer'],
        );
      const contexts: Array<Record<string, jest.Mock>> = [];
      let getContext: jest.SpyInstance;
      beforeEach(() => {
        contexts.length = 0;
        getContext = jest
          .spyOn(HTMLCanvasElement.prototype, 'getContext')
          .mockImplementation(function (this: HTMLCanvasElement) {
            const methods = [
              'arc',
              'beginPath',
              'clearRect',
              'closePath',
              'fill',
              'fillText',
              'roundRect',
              'setTransform',
              'stroke',
            ];
            const context = {
              ...Object.fromEntries(methods.map((name) => [name, jest.fn()])),
              measureText: jest.fn((text: string) => ({
                width: text.length * 6,
              })),
              canvas: this,
            };
            contexts.push(context as unknown as Record<string, jest.Mock>);
            return context as never;
          });
      });
      afterEach(() => getContext.mockRestore());

      it('adds no canvas and no draw work without groups', () => {
        const { container, renderer, sigma } = mount();
        renderer.setModel(makeModel());
        sigmaHandler(sigma, 'afterRender')();
        expect(layers(container)).toEqual([]);
        expect(getContext).not.toHaveBeenCalled();
        expect(sigma.graphToViewport).not.toHaveBeenCalled();
        renderer.destroy();
      });

      it('draws a padded hull and a short name after each render, at the pixel ratio', () => {
        const { container, renderer, sigma } = mount();
        renderer.setModel(grouped());
        expect(layers(container)).toEqual(['group-hulls', 'group-chips']);
        sigma.graphToViewport.mockImplementation(
          ({ x, y }: { x: number; y: number }) => ({
            x: 400 + x * 100,
            y: 300 - y * 100,
          }),
        );
        const ratio = Object.getOwnPropertyDescriptor(
          window,
          'devicePixelRatio',
        );
        Object.defineProperty(window, 'devicePixelRatio', {
          value: 2,
          configurable: true,
        });
        try {
          sigmaHandler(sigma, 'afterRender')();
        } finally {
          if (ratio) Object.defineProperty(window, 'devicePixelRatio', ratio);
          else Reflect.deleteProperty(window, 'devicePixelRatio');
        }
        const [hull, chip] = contexts;
        // Nodes a (0, 0) and b (1, -1): a capsule, 14 px plus the node size.
        expect(hull['arc'].mock.calls.map((call) => call.slice(0, 3))).toEqual([
          [400, 300, 20],
          [500, 400, 20],
        ]);
        expect(hull['setTransform']).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);
        const canvas = container.querySelector('canvas');
        expect([canvas?.width, canvas?.height]).toEqual([1600, 1200]);
        expect(canvas?.style.pointerEvents).toBe('none');
        const name = chip['fillText'].mock.calls[0][0] as string;
        expect([...name].length).toBeLessThanOrEqual(24);
        expect(name.startsWith('A topic name')).toBe(true);
        renderer.destroy();
        expect(layers(container)).toEqual([]);
      });

      it('removes the hulls when the next model has no groups', () => {
        const { container, renderer } = mount();
        renderer.setModel(grouped());
        renderer.setModel({ ...grouped(), groups: [] });
        expect(layers(container)).toEqual([]);
        renderer.destroy();
      });
    });
  });
});
