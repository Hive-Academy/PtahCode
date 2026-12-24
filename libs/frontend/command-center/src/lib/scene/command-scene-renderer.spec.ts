import type { CommandWorkNode } from '../model/command-center.store';
import {
  CommandSceneRenderer,
  type SceneRenderSnapshot,
} from './command-scene-renderer';
import { VoiceRippleEmitter } from './command-scene-ripples';
import { SCENE_DOTS } from './command-scene-decoration';
import { STATE_LOOK } from './node-look';
import { layoutScene } from './scene-layout';

const root: CommandWorkNode = {
  id: 'root:r',
  kind: 'root',
  parentId: null,
  label: 'Ptah',
  providerId: null,
  state: 'completed',
};
const child: CommandWorkNode = {
  id: 'cli:a',
  kind: 'agent',
  parentId: root.id,
  label: 'A',
  providerId: null,
  state: 'completed',
};
const layout: SceneRenderSnapshot['layout'] = {
  orbitCount: 1,
  nodes: [
    {
      node: root,
      x: 100,
      y: 80,
      radius: 30,
      scale: 1,
      kind: 'root',
      label: 'Ptah',
      labelRect: { x: 80, y: 120, width: 40, height: 20 },
    },
    {
      node: child,
      x: 210,
      y: 120,
      radius: 20,
      scale: 1,
      kind: 'delegate',
      label: 'A',
      labelRect: null,
    },
  ],
  overflowCompleted: 0,
  overflowOther: 0,
  overflowChip: null,
};

describe('CommandSceneRenderer', () => {
  const frame = jest.fn<number, [FrameRequestCallback]>();
  const cancel = jest.fn();
  const context = Object.assign({} as CanvasRenderingContext2D, {
    setTransform: jest.fn(),
    clearRect: jest.fn(),
    fillRect: jest.fn(),
    save: jest.fn(),
    restore: jest.fn(),
    beginPath: jest.fn(),
    rect: jest.fn(),
    clip: jest.fn(),
    moveTo: jest.fn(),
    lineTo: jest.fn(),
    bezierCurveTo: jest.fn(),
    ellipse: jest.fn(),
    arc: jest.fn(),
    stroke: jest.fn(),
    fill: jest.fn(),
    closePath: jest.fn(),
    setLineDash: jest.fn(),
    drawImage: jest.fn(),
    createRadialGradient: jest.fn((..._args: number[]) => ({
      addColorStop: jest.fn(),
    })),
    createLinearGradient: jest.fn(() => ({ addColorStop: jest.fn() })),
    fillText: jest.fn(),
  });
  const canvas = document.createElement('canvas');
  Object.defineProperty(canvas, 'clientWidth', {
    configurable: true,
    value: 320,
  });
  Object.defineProperty(canvas, 'clientHeight', {
    configurable: true,
    value: 240,
  });
  canvas.width = 320;
  canvas.height = 240;
  const createBackdrop = jest.fn(() => {
    const backdrop = document.createElement('canvas');
    jest.spyOn(backdrop, 'getContext').mockReturnValue(context);
    return backdrop;
  });
  const canvasStates: Array<{
    alpha: number;
    fill: string | CanvasGradient | CanvasPattern;
    stroke: string | CanvasGradient | CanvasPattern;
    width: number;
  }> = [];
  let callback: FrameRequestCallback;
  let renderer: CommandSceneRenderer;

  beforeEach(() => {
    jest.clearAllMocks();
    canvasStates.length = 0;
    context.save.mockImplementation(() =>
      canvasStates.push({
        alpha: context.globalAlpha,
        fill: context.fillStyle,
        stroke: context.strokeStyle,
        width: context.lineWidth,
      }),
    );
    context.restore.mockImplementation(() => {
      const state = canvasStates.pop();
      if (!state) return;
      context.globalAlpha = state.alpha;
      context.fillStyle = state.fill;
      context.strokeStyle = state.stroke;
      context.lineWidth = state.width;
    });
    context.drawImage.mockReset();
    frame.mockImplementation((next) => {
      callback = next;
      return 1;
    });
    renderer = new CommandSceneRenderer(
      canvas,
      context,
      frame,
      cancel,
      createBackdrop,
    );
  });

  const snapshot = (
    state: CommandWorkNode['state'] = 'completed',
  ): SceneRenderSnapshot => ({
    layout: {
      ...layout,
      nodes: layout.nodes.map((node) => ({
        ...node,
        node: { ...node.node, state },
      })),
    },
    sprites: [
      { id: root.id, image: canvas },
      { id: child.id, image: canvas },
    ],
    labels: [
      {
        id: root.id,
        element: document.createElement('div'),
        width: 40,
        height: 20,
      },
    ],
    selectedId: child.id,
    hoveredId: null,
    inks: {
      run: '#3b82f6',
      need: '#f97316',
      err: '#ef4444',
      done: '#16a34a',
      idle: '#9ca3af',
    },
    voiceState: 'idle',
    inputLevel: 0,
    outputLevel: 0,
    reducedMotion: false,
    theme: 'dark',
  });

  const frameQueue = () => {
    const pending = new Map<number, FrameRequestCallback>();
    let id = 0;
    let time = 1000;
    frame.mockImplementation((next) => {
      pending.set(++id, next);
      return id;
    });
    cancel.mockImplementation((key: number) => pending.delete(key));
    const step = (elapsed = 30) => {
      expect(pending.size).toBe(1);
      const [key, next] = [...pending][0];
      pending.delete(key);
      time += elapsed;
      next(time);
    };
    const drain = () => {
      let frames = 0;
      while (pending.size && frames < 50) {
        step();
        frames++;
      }
      expect(pending.size).toBe(0);
      return frames;
    };
    return { step, drain };
  };

  const populated = (
    ...states: CommandWorkNode['state'][]
  ): SceneRenderSnapshot => {
    const data = snapshot('idle');
    const children = Array.from({ length: 12 }, (_, i) => ({
      ...layout.nodes[1],
      x: 200 + i * 10,
      node: { ...child, id: 'c' + i, state: states[i % states.length] },
    }));
    return {
      ...data,
      layout: { ...layout, nodes: [data.layout.nodes[0], ...children] },
      sprites: children.map(({ node }) => ({ id: node.id, image: canvas })),
    };
  };

  it('settles twelve idle children and mixed inactive states after one paint', () => {
    const queue = frameQueue();
    for (const data of [
      populated('idle'),
      populated('idle', 'completed', 'cancelled', 'queued', 'unknown'),
    ]) {
      renderer.setSnapshot(data);
      expect(queue.drain()).toBe(1);
      expect(hasTwinkle()).toBe(false);
    }
  });

  it.each(['listening', 'thinking', 'speaking'] as const)(
    'wakes for %s voice and writes FPS idle on the final paint',
    (voiceState) => {
      const queue = frameQueue();
      const meter = document.createElement('div');
      renderer.setMeter(meter);
      renderer.setSnapshot(populated('idle'));
      expect(queue.drain()).toBe(1);
      renderer.setVoice({ voiceState, inputLevel: 0, outputLevel: 0 });
      queue.step(600);
      queue.step();
      expect(meter.textContent).toContain(' FPS');
      context.fillRect.mockClear();
      renderer.setVoice({ voiceState: 'idle', inputLevel: 0, outputLevel: 0 });
      expect(queue.drain()).toBe(1);
      expect(hasTwinkle()).toBe(false);
      expect(meter.textContent).toBe('FPS idle');
    },
  );

  it.each(['muted', 'stopped', 'error'] as const)(
    'paints %s voice once on an idle scene and settles with FPS idle',
    (voiceState) => {
      const queue = frameQueue();
      const meter = document.createElement('div');
      renderer.setMeter(meter);
      renderer.setSnapshot(populated('idle'));
      expect(queue.drain()).toBe(1);
      context.fillRect.mockClear();
      context.clearRect.mockClear();
      renderer.setVoice({ voiceState, inputLevel: 0, outputLevel: 0 });
      expect(queue.drain()).toBe(1);
      expect(context.clearRect).toHaveBeenCalledTimes(1);
      expect(hasTwinkle()).toBe(false);
      expect(meter.textContent).toBe('FPS idle');
    },
  );

  it.each(['starting', 'running', 'awaiting input', 'failed'] as const)(
    'wakes while one child is %s and settles after completion',
    (state) => {
      const queue = frameQueue();
      const data = populated('idle');
      renderer.setSnapshot(data);
      expect(queue.drain()).toBe(1);
      renderer.setSnapshot({
        ...data,
        layout: {
          ...data.layout,
          nodes: data.layout.nodes.map((entry, i) =>
            i === 1 ? { ...entry, node: { ...entry.node, state } } : entry,
          ),
        },
      });
      queue.step();
      queue.step();
      expect(hasTwinkle()).toBe(true);
      renderer.setSnapshot(populated('completed'));
      expect(queue.drain()).toBeGreaterThan(0);
    },
  );

  const failureScene = () => {
    const data = populated('idle');
    const halos = new Map(
      data.sprites.map(({ id }) => [document.createElement('canvas'), id]),
    );
    const alpha = new Map<string, number>();
    context.drawImage.mockImplementation((image: CanvasImageSource) => {
      if (image instanceof HTMLCanvasElement) {
        const id = halos.get(image);
        if (id) alpha.set(id, context.globalAlpha);
      }
    });
    const sprites = [...halos].map(([halo, id]) => ({
      halo,
      id,
      image: canvas,
    }));
    const show = (
      states: Record<string, CommandWorkNode['state']>,
      theme: SceneRenderSnapshot['theme'] = 'dark',
      reducedMotion = false,
    ) =>
      renderer.setSnapshot({
        ...data,
        theme,
        reducedMotion,
        sprites,
        layout: {
          ...data.layout,
          nodes: data.layout.nodes.map((entry) => ({
            ...entry,
            node: { ...entry.node, state: states[entry.node.id] ?? 'idle' },
          })),
        },
      });
    return { show, alpha };
  };

  it('settles a failed child on its deadline across snapshots, theme and hover paints', () => {
    const queue = frameQueue();
    const { show, alpha } = failureScene();
    show({ c0: 'failed' });
    queue.step();
    queue.step(8000);
    show({ c0: 'failed' }, 'light');
    renderer.setHoveredId('c1');
    queue.step(1500);
    for (let i = 0; i < 10; i++) queue.step();
    queue.step(170);
    alpha.clear();
    context.fillRect.mockClear();
    expect(queue.drain()).toBe(1);
    expect(hasTwinkle()).toBe(false);
    expect(alpha.get('c0')).toBe(
      STATE_LOOK.failed.lift * STATE_LOOK.failed.reduced,
    );
  });

  it.each(['recovers', 'leaves the scene'])(
    'starts a fresh window when a failed node %s and returns failed',
    (reason) => {
      const queue = frameQueue();
      const { show, alpha } = failureScene();
      const steady = STATE_LOOK.failed.glow * STATE_LOOK.failed.reduced;
      show({ c0: 'failed' });
      queue.step();
      queue.step(10000);
      expect(queue.drain()).toBe(0);
      if (reason === 'recovers') show({});
      else renderer.setSnapshot(snapshot());
      // Both snapshots arrive before another paint.
      show({ c0: 'failed' });
      queue.step();
      expect(alpha.get('c0')).not.toBeCloseTo(steady, 6);
      queue.step(9970);
      expect(queue.drain()).toBe(1);
      expect(alpha.get('c0')).toBe(steady);
    },
  );

  it('starts the failure window on the first visible paint after a hidden failure', () => {
    const queue = frameQueue();
    const { show, alpha } = failureScene();
    show({});
    queue.step();
    renderer.setHidden(true);
    show({ c0: 'failed' });
    expect(queue.drain()).toBe(0);
    renderer.setHidden(false);
    queue.step(60000);
    const steady = STATE_LOOK.failed.glow * STATE_LOOK.failed.reduced;
    expect(alpha.get('c0')).not.toBeCloseTo(steady, 6);
    queue.step(9970);
    expect(queue.drain()).toBe(1);
    expect(alpha.get('c0')).toBe(steady);
  });

  it.each(['resize', 'cap'] as const)(
    'retains the first visible failure paint across %s exclusion',
    (reason) => {
      const queue = frameQueue();
      const failed: CommandWorkNode = { ...child, state: 'failed' };
      const others = Array.from({ length: 23 }, (_, i) => ({
        ...failed,
        id: 'other' + i,
      }));
      const show = (nodes: CommandWorkNode[], width: number) => {
        const placement = layoutScene(
          { nodes, edges: [] },
          { width, height: width },
          () => ({ width: 40, height: 20 }),
        );
        const data = {
          ...snapshot(),
          layout: placement,
          projectedFailedIds: new Set(
            nodes.filter((n) => n.state === 'failed').map((n) => n.id),
          ),
        };
        renderer.setSnapshot(data);
        return placement;
      };
      const visible = [root, failed];
      expect(
        show(visible, 3000).nodes.some((n) => n.node.id === failed.id),
      ).toBe(true);
      queue.step();
      const excluded =
        reason === 'resize'
          ? show(visible, 1)
          : show([root, ...others, failed], 3000);
      expect(excluded.nodes.some((n) => n.node.id === failed.id)).toBe(false);
      expect(excluded.unplaced?.includes(failed.id)).toBe(reason === 'resize');
      queue.step();
      if (reason === 'cap') queue.step(10_000);
      expect(queue.drain()).toBe(0);
      show(visible, 3000);
      queue.step(10_000);
      expect(queue.drain()).toBe(0);
    },
  );

  it.each(['resize', 'cap'] as const)(
    'starts the failure window when a node that failed while excluded by %s becomes visible',
    (reason) => {
      const queue = frameQueue();
      const failed: CommandWorkNode = { ...child, state: 'failed' };
      const others = Array.from({ length: 23 }, (_, i) => ({
        ...failed,
        id: 'other' + i,
      }));
      const halo = document.createElement('canvas');
      let failedAlpha: number | undefined;
      context.drawImage.mockImplementation((image: CanvasImageSource) => {
        if (image === halo) failedAlpha = context.globalAlpha;
      });
      const show = (nodes: CommandWorkNode[], width: number) => {
        const placement = layoutScene(
          { nodes, edges: [] },
          { width, height: width },
          () => ({ width: 40, height: 20 }),
        );
        renderer.setSnapshot({
          ...snapshot(),
          selectedId: null,
          layout: placement,
          sprites: placement.nodes.map(({ node }) => ({
            id: node.id,
            image: canvas,
            halo: node.id === failed.id ? halo : undefined,
          })),
          projectedFailedIds: new Set(
            nodes.filter((n) => n.state === 'failed').map((n) => n.id),
          ),
        });
        return placement;
      };
      const excluded =
        reason === 'resize'
          ? show([root, failed], 1)
          : show([root, ...others, failed], 3000);
      expect(excluded.nodes.some((n) => n.node.id === failed.id)).toBe(false);
      queue.step();
      if (reason === 'cap') {
        context.fillRect.mockClear();
        queue.step(10_000);
      }
      expect(queue.drain()).toBe(0);
      expect(hasTwinkle()).toBe(false);
      const visible = show([root, failed], 3000);
      expect(visible.nodes.some((n) => n.node.id === failed.id)).toBe(true);
      queue.step(60_000);
      const steady = STATE_LOOK.failed.glow * STATE_LOOK.failed.reduced;
      expect(failedAlpha).not.toBeCloseTo(steady, 6);
      queue.step(9970);
      expect(queue.drain()).toBe(1);
      expect(failedAlpha).toBe(steady);
    },
  );

  it('resumes the remaining failure window when reduced motion turns off and stays settled past the deadline', () => {
    const queue = frameQueue();
    const { show, alpha } = failureScene();
    const steady = STATE_LOOK.failed.glow * STATE_LOOK.failed.reduced;
    show({ c0: 'failed' }, 'dark', true);
    expect(queue.drain()).toBe(1);
    expect(alpha.get('c0')).toBe(steady);
    show({ c0: 'failed' }, 'dark', false);
    queue.step(4000);
    expect(hasTwinkle()).toBe(true);
    expect(alpha.get('c0')).not.toBeCloseTo(steady, 6);
    queue.step(5970);
    alpha.clear();
    context.fillRect.mockClear();
    expect(queue.drain()).toBe(1);
    expect(hasTwinkle()).toBe(false);
    expect(alpha.get('c0')).toBe(steady);
    show({ c1: 'failed' }, 'dark', true);
    expect(queue.drain()).toBe(1);
    show({ c1: 'failed' }, 'dark', false);
    alpha.clear();
    context.fillRect.mockClear();
    queue.step(15_000);
    expect(queue.drain()).toBe(0);
    expect(hasTwinkle()).toBe(false);
    expect(alpha.get('c1')).toBe(steady);
  });

  it('shifts the clock base when frame time moves backward without losing paint or extending failure age', () => {
    const queue = frameQueue();
    const { show, alpha } = failureScene();
    const meter = document.createElement('div');
    renderer.setMeter(meter);
    const steady = STATE_LOOK.failed.glow * STATE_LOOK.failed.reduced;
    show({ c0: 'failed', c1: 'running' });
    queue.step();
    queue.step(6000);
    renderer.setHoveredId('c1');
    queue.step(30);
    context.clearRect.mockClear();
    context.arc.mockClear();
    context.drawImage.mockClear();
    meter.textContent = '';
    // Backward ambient frame (!needsPaint): must paint now with dt = 0 and preserve failure age.
    queue.step(-5000);
    expect(context.clearRect).toHaveBeenCalledTimes(1);
    expect(context.arc.mock.calls.every(([, , r]) => r >= 0)).toBe(true);
    expect(
      context.drawImage.mock.calls.every(
        ([, , , w, h]) =>
          typeof w === 'number' &&
          typeof h === 'number' &&
          w > 0 &&
          h > 0 &&
          w < 500,
      ),
    ).toBe(true);
    expect(meter.textContent).toBe('');
    // Backward invalidated frame (needsPaint) during hover easing: dt must stay non-negative.
    renderer.setHoveredId('c2');
    context.arc.mockClear();
    context.drawImage.mockClear();
    queue.step(-1000);
    expect(context.arc.mock.calls.every(([, , r]) => r >= 0)).toBe(true);
    expect(
      context.drawImage.mock.calls.every(
        ([, , , w, h]) =>
          typeof w === 'number' &&
          typeof h === 'number' &&
          w > 0 &&
          h > 0 &&
          w < 500,
      ),
    ).toBe(true);
    // Meter must recover within 500 ms of the shifted clock base while hover eases out.
    show({ c0: 'failed' });
    for (let i = 0; i < 17; i++) queue.step(30);
    expect(meter.textContent).toContain('33 FPS');
    // Total elapsed failure age is 6030 + 510 = 6540 ms; 3460 ms remain.
    queue.step(3430);
    alpha.clear();
    context.fillRect.mockClear();
    expect(queue.drain()).toBe(1);
    expect(hasTwinkle()).toBe(false);
    expect(alpha.get('c0')).toBe(steady);
    expect(meter.textContent).toBe('FPS idle');
  });

  it('settles staggered failures independently while another child runs', () => {
    const queue = frameQueue();
    const { show, alpha } = failureScene();
    const steady = STATE_LOOK.failed.glow * STATE_LOOK.failed.reduced;
    show({ c0: 'failed', c2: 'running' });
    queue.step();
    show({ c0: 'failed', c1: 'failed', c2: 'running' });
    queue.step(5000);
    queue.step(5000);
    expect(alpha.get('c0')).toBe(steady);
    expect(alpha.get('c1')).not.toBeCloseTo(steady, 6);
    queue.step(5000);
    queue.step();
    expect(alpha.get('c0')).toBe(steady);
    expect(alpha.get('c1')).toBe(steady);
    show({ c0: 'failed', c1: 'failed' });
    expect(queue.drain()).toBe(1);
  });

  it('paints each interaction, layout, theme, data and visibility change from idle', () => {
    const queue = frameQueue();
    const data = populated('idle');
    renderer.setSnapshot(data);
    expect(queue.drain()).toBe(1);
    const repaint = (change: () => void) => {
      context.clearRect.mockClear();
      change();
      const frames = queue.drain();
      expect(frames).toBeGreaterThan(0);
      expect(context.clearRect).toHaveBeenCalledTimes(frames);
      return frames;
    };
    expect(repaint(() => renderer.setHoveredId('c1'))).toBeGreaterThan(1);
    repaint(() => renderer.setHoveredId(null));
    expect(repaint(() => renderer.setPlateHoverId('c2'))).toBeGreaterThan(1);
    repaint(() => renderer.setFocusedId('c3'));
    repaint(() => renderer.setPinnedId('c4'));
    const width = canvas.width;
    try {
      canvas.width += 20;
      repaint(() =>
        renderer.setSnapshot({
          ...data,
          layout: {
            ...data.layout,
            nodes: data.layout.nodes.map((node) => ({
              ...node,
              x: node.x + 20,
            })),
          },
        }),
      );
    } finally {
      canvas.width = width;
    }
    repaint(() => renderer.setSnapshot({ ...data, theme: 'light' }));
    repaint(() => renderer.setSnapshot(populated('completed')));
    renderer.setHidden(true);
    repaint(() => renderer.setHidden(false));
  });

  it('finishes an in-flight pulse and a queued pulse after both children complete', () => {
    const queue = frameQueue();
    renderer.setSnapshot(populated('idle'));
    queue.step();
    const data = populated('idle');
    renderer.setSnapshot({
      ...data,
      layout: {
        ...data.layout,
        nodes: data.layout.nodes.map((entry, i) =>
          i === 1 || i === 2
            ? { ...entry, node: { ...entry.node, state: 'running' } }
            : entry,
        ),
      },
    });
    queue.step();
    renderer.setSnapshot(populated('completed'));
    context.arc.mockClear();
    queue.step();
    expect(
      context.arc.mock.calls.filter(([, , radius]) => radius === 2.6),
    ).toHaveLength(2);
    context.arc.mockClear();
    queue.step(1239);
    expect(
      context.arc.mock.calls.some(
        ([x, , radius]) => x === 210 && radius > 48 && radius < 49,
      ),
    ).toBe(true);
    context.arc.mockClear();
    expect(queue.drain()).toBe(1);
    expect(
      context.arc.mock.calls.some(([, , radius]) => radius > 48 && radius < 49),
    ).toBe(false);
  });

  it('drops a queued delegation when its link disappears before paint', () => {
    const queue = frameQueue();
    renderer.setSnapshot(snapshot());
    queue.step();
    renderer.setSnapshot(snapshot('starting'));
    renderer.setSnapshot({
      ...snapshot(),
      layout: { ...layout, nodes: [layout.nodes[0]] },
    });
    expect(queue.drain()).toBe(1);
  });

  it('settles immediately with reduced motion during delegation and hover', () => {
    const queue = frameQueue();
    renderer.setSnapshot(populated('idle'));
    queue.step();
    renderer.setSnapshot(populated('running'));
    queue.step();
    renderer.setHoveredId('c1');
    renderer.setSnapshot({
      ...populated('running'),
      hoveredId: 'c1',
      voiceState: 'speaking',
      reducedMotion: true,
    });
    expect(queue.drain()).toBe(1);
  });

  it.each(['completed', 'running'] as const)(
    'AC-P1/P2 bounds warm paints with 25 %s delegates',
    (state) => {
      const nodes = Array.from({ length: 25 }, (_, i) => ({
        ...layout.nodes[1],
        x: 200 + i * 110,
        node: {
          ...child,
          id: 'd' + i,
          state,
          startedAt: performance.timeOrigin - 10000,
        },
      }));
      const halo = document.createElement('canvas');
      const shadow = jest.fn();
      const filter = jest.fn();
      Object.defineProperties(context, {
        shadowBlur: { set: shadow, configurable: true },
        filter: { set: filter, configurable: true },
      });
      renderer.setSnapshot({
        ...snapshot(),
        selectedId: null,
        layout: {
          ...layout,
          nodes: [layout.nodes[0], ...nodes],
          tethers: [80, 80, 90, undefined, 80].map((orbitRadius, i) => ({
            fromId: nodes[i + 2].node.id,
            toId: i === 4 ? 'd1' : 'd0',
            fromX: nodes[i + 2].x,
            fromY: 120,
            toX: i === 4 ? 310 : 200,
            toY: 120,
            orbitRadius,
          })),
        },
        sprites: [
          { id: root.id, image: canvas },
          ...nodes.map(({ node }) => ({ id: node.id, image: canvas, halo })),
        ],
      });
      callback(1000);
      jest.clearAllMocks();
      renderer.invalidate();
      callback(1100);
      expect(context.createRadialGradient).toHaveBeenCalledTimes(1);
      expect(context.createLinearGradient).not.toHaveBeenCalled();
      expect(shadow.mock.calls.every(([v]) => v === 0)).toBe(true);
      expect(filter).not.toHaveBeenCalled();
      expect(context.drawImage).toHaveBeenCalledTimes(52);
      expect(
        context.drawImage.mock.calls
          .slice(1, 26)
          .every(([img]) => img === halo),
      ).toBe(true);
      const arcs = context.arc.mock.calls;
      expect(
        arcs
          .filter(([, , r]) => r === 80 || r === 90)
          .map(([x, , r]) => [x, r]),
      ).toEqual([
        [200, 80],
        [200, 90],
        [310, 80],
      ]);
      for (const { x, y } of nodes) {
        expect(
          arcs.filter(([cx, cy, r]) => cx === x && cy === y && r < 80),
        ).toHaveLength(state === 'running' ? 2 : 0);
      }
      expect(context.clip).toHaveBeenCalledTimes(state === 'running' ? 25 : 0);
      renderer.destroy();
    },
  );

  it('AC-M1 freezes recent elapsed progress across reduced paints and hover changes', () => {
    const data = snapshot('running');
    renderer.setSnapshot({
      ...data,
      reducedMotion: true,
      layout: {
        ...layout,
        nodes: data.layout.nodes.map((n) => ({
          ...n,
          node: { ...n.node, startedAt: performance.timeOrigin - 10000 },
        })),
      },
    });
    const paint = (time: number) => {
      jest.clearAllMocks();
      callback(time);
      expect(frame).not.toHaveBeenCalled();
      expect(context.arc.mock.calls.some(([, , r]) => r === 30)).toBe(true);
      return Object.entries(context)
        .flatMap(([name, fn]) =>
          jest.isMockFunction(fn)
            ? fn.mock.calls.map((args, i) => ({
                name,
                args,
                order: fn.mock.invocationCallOrder[i],
              }))
            : [],
        )
        .sort((a, b) => a.order - b.order)
        .map(({ name, args }) => [name, args]);
    };
    const first = paint(1000);
    renderer.setHoveredId(child.id);
    renderer.setHoveredId(null);
    expect(paint(60000)).toEqual(first);
    renderer.destroy();
  });

  it('AC-I1 distinguishes hover, selection, pin and keyboard focus', () => {
    const data = { ...snapshot(), reducedMotion: true };
    renderer.setSnapshot({ ...data, selectedId: null });
    const paint = () => {
      jest.clearAllMocks();
      callback(1000);
      return context.arc.mock.calls
        .filter(([x]) => x === 210)
        .map(([, , r]) => r);
    };
    renderer.setPlateHoverId(child.id);
    expect(paint()).toEqual([36]);
    renderer.setHoveredId(root.id);
    expect(paint()).toEqual([]);
    renderer.setHoveredId(null);
    expect(paint()).toEqual([36]);
    renderer.setPlateHoverId(null);
    renderer.setSnapshot(data);
    expect(paint()).toEqual([37]);
    expect(context.setLineDash).toHaveBeenCalledWith([2, 6]);
    renderer.setPinnedId(child.id);
    expect(paint()).toEqual([37]);
    expect(context.setLineDash).not.toHaveBeenCalledWith([2, 6]);
    expect(context.lineTo).toHaveBeenCalledWith(250, 120);
    renderer.setFocusedId(child.id);
    expect(paint()).toEqual([37, 40.5, 40.5]);
    renderer.destroy();
  });

  it.each([-1, 1])(
    'AC-I3 masks adjacent peak artwork in direction %i',
    (direction) => {
      const neighbour = {
        ...layout.nodes[1],
        radius: 29,
        x: 150,
        node: {
          ...child,
          kind: 'child' as const,
          state: 'awaiting input' as const,
        },
      };
      const focused = {
        ...neighbour,
        x: 150 + 96 * direction,
        node: { ...neighbour.node, id: 'focus' },
      };
      renderer.setSnapshot({
        ...snapshot(),
        selectedId: null,
        hoveredId: child.id,
        layout: { ...layout, nodes: [neighbour, focused] },
      });
      renderer.setFocusedId('focus');
      for (let t = 100; t <= 600; t += 100) callback(t);
      expect(context.arc).toHaveBeenCalledWith(
        150,
        120,
        42.5 * 1.06 * 1.04 + 2,
        0,
        Math.PI * 2,
      );
      expect(context.clip).toHaveBeenCalledWith('evenodd');
      renderer.destroy();
    },
  );

  it.each(['failed', 'running'] as const)(
    'paints every second jittered 60 Hz frame with %s nodes',
    (state) => {
      renderer.setSnapshot(snapshot(state));
      const times = [1000, 1016.7, 1031, 1050, 1065.6, 1083.3, 1099.1];
      times.forEach((time, index) => {
        callback(time);
        expect(context.clearRect).toHaveBeenCalledTimes(
          1 + Math.floor(index / 2),
        );
      });
      expect(frame).toHaveBeenCalledTimes(times.length + 1);
      renderer.destroy();
    },
  );

  it('samples frequent level updates on the next capped paint', () => {
    renderer.setSnapshot({ ...snapshot(), voiceState: 'speaking' });
    callback(1000);
    for (const time of [1008, 1016, 1024, 1033]) {
      for (const outputLevel of [0.1, 0.3, 1]) {
        renderer.setVoice({
          voiceState: 'speaking',
          inputLevel: 0,
          outputLevel,
        });
      }
      callback(time);
      expect(context.clearRect).toHaveBeenCalledTimes(time === 1033 ? 2 : 1);
    }
    expect(context.arc).toHaveBeenCalledWith(100, 80, 48, 0, Math.PI * 2);
    renderer.destroy();
  });

  it('paints hover on the next frame during live work', () => {
    renderer.setSnapshot(snapshot('running'));
    callback(1000);
    renderer.setHoveredId(child.id);
    callback(1008);
    expect(context.clearRect).toHaveBeenCalledTimes(2);
    renderer.destroy();
  });

  it('paints the voice state change that stops the loop on the next frame', () => {
    const data = snapshot();
    renderer.setSnapshot({
      ...data,
      voiceState: 'speaking',
      layout: {
        ...data.layout,
        nodes: data.layout.nodes.filter((n) => n.kind === 'root'),
      },
    });
    callback(1000);
    renderer.setVoice({ voiceState: 'idle', inputLevel: 0, outputLevel: 0 });
    callback(1008);
    expect(context.clearRect).toHaveBeenCalledTimes(2);
    expect(frame).toHaveBeenCalledTimes(2);
    renderer.destroy();
  });

  it('skips repaints for level-only voice updates under reduced motion while repainting state changes', () => {
    renderer.setSnapshot({
      ...snapshot(),
      voiceState: 'speaking',
      reducedMotion: true,
    });
    callback(1000);
    expect(frame).toHaveBeenCalledTimes(1);
    expect(context.clearRect).toHaveBeenCalledTimes(1);
    renderer.setVoice({
      voiceState: 'speaking',
      inputLevel: 0,
      outputLevel: 1,
    });
    expect(frame).toHaveBeenCalledTimes(1);
    renderer.setVoice({
      voiceState: 'listening',
      inputLevel: 0.8,
      outputLevel: 0,
    });
    expect(frame).toHaveBeenCalledTimes(2);
    callback(1008);
    expect(context.clearRect).toHaveBeenCalledTimes(2);
    expect(frame).toHaveBeenCalledTimes(2);
    renderer.setVoice({
      voiceState: 'listening',
      inputLevel: 0.2,
      outputLevel: 0,
    });
    expect(frame).toHaveBeenCalledTimes(2);
    renderer.destroy();
  });

  it.each(['stopped', 'muted', 'error'] as const)(
    'keeps the ambient frame cap while voice is %s',
    (voiceState) => {
      renderer.setSnapshot(snapshot('running'));
      renderer.setVoice({ voiceState, inputLevel: 0, outputLevel: 0 });
      for (const time of [1000, 1016, 1032, 1048, 1064, 1080]) callback(time);
      expect(context.clearRect).toHaveBeenCalledTimes(3);
      renderer.destroy();
    },
  );

  it('stops ambient scheduling under reduced motion', () => {
    renderer.setSnapshot({ ...snapshot(), reducedMotion: true });
    callback(1000);
    expect(frame).toHaveBeenCalledTimes(1);
    expect(context.clearRect).toHaveBeenCalledTimes(1);
    renderer.destroy();
  });

  it('draws a voice ripple when speaking above threshold', () => {
    renderer.setSnapshot({
      ...snapshot(),
      voiceState: 'speaking',
      outputLevel: 1,
    });
    context.arc.mockClear();
    callback(1000);
    expect(context.arc).toHaveBeenCalledWith(100, 80, 48, 0, Math.PI * 2);
    renderer.destroy();
  });

  it('draws no voice ripple under reduced motion', () => {
    renderer.setSnapshot({
      ...snapshot(),
      voiceState: 'speaking',
      outputLevel: 1,
      reducedMotion: true,
    });
    context.arc.mockClear();
    callback(1000);
    expect(context.arc.mock.calls.some((call) => call[2] === 48)).toBe(false);
    renderer.destroy();
  });

  it('clears ripples synchronously when voice state changes', () => {
    const clear = jest.spyOn(VoiceRippleEmitter.prototype, 'clear');
    try {
      renderer.setSnapshot({
        ...snapshot(),
        voiceState: 'speaking',
        outputLevel: 1,
      });
      callback(1000);
      clear.mockClear();
      renderer.setVoice({
        voiceState: 'listening',
        inputLevel: 0,
        outputLevel: 0,
      });
      expect(clear).toHaveBeenCalledTimes(1);
      context.arc.mockClear();
      callback(1000);
      expect(context.arc.mock.calls.some((call) => call[2] === 48)).toBe(false);
    } finally {
      renderer.destroy();
      clear.mockRestore();
    }
  });

  it('clears ripples when a snapshot voice differs from the last setVoice', () => {
    renderer.setSnapshot(snapshot());
    renderer.setVoice({
      voiceState: 'speaking',
      inputLevel: 0,
      outputLevel: 1,
    });
    callback(1000);
    expect(context.arc).toHaveBeenCalledWith(100, 80, 48, 0, Math.PI * 2);
    renderer.setSnapshot({ ...snapshot(), voiceState: 'listening' });
    context.arc.mockClear();
    callback(1000);
    expect(context.arc.mock.calls.some((call) => call[2] === 48)).toBe(false);
    renderer.destroy();
  });

  it('clears ripples synchronously when reduced motion becomes true', () => {
    const clear = jest.spyOn(VoiceRippleEmitter.prototype, 'clear');
    try {
      renderer.setSnapshot({
        ...snapshot(),
        voiceState: 'speaking',
        outputLevel: 1,
      });
      callback(1000);
      clear.mockClear();
      renderer.setSnapshot({
        ...snapshot(),
        voiceState: 'speaking',
        outputLevel: 0,
        reducedMotion: true,
      });
      expect(clear).toHaveBeenCalledTimes(1);
      context.arc.mockClear();
      callback(1000);
      expect(context.arc.mock.calls.some((call) => call[2] === 48)).toBe(false);
    } finally {
      renderer.destroy();
      clear.mockRestore();
    }
  });

  it('clears ripples when the theme changes', () => {
    renderer.setSnapshot({
      ...snapshot(),
      voiceState: 'speaking',
      outputLevel: 1,
    });
    callback(1000);
    renderer.setSnapshot({
      ...snapshot(),
      voiceState: 'speaking',
      outputLevel: 0,
      theme: 'light',
    });
    context.arc.mockClear();
    callback(1000);
    expect(context.arc.mock.calls.some((call) => call[2] === 48)).toBe(false);
    renderer.destroy();
  });

  it('clears ripples through a hidden speaking-listening-speaking transition', () => {
    renderer.setSnapshot({
      ...snapshot(),
      voiceState: 'speaking',
      outputLevel: 1,
    });
    callback(1000);
    renderer.setHidden(true);
    renderer.setVoice({
      voiceState: 'listening',
      inputLevel: 0,
      outputLevel: 0,
    });
    renderer.setVoice({
      voiceState: 'speaking',
      inputLevel: 0,
      outputLevel: 0,
    });
    renderer.setHidden(false);
    context.arc.mockClear();
    callback(1000);
    expect(context.arc.mock.calls.some((call) => call[2] === 48)).toBe(false);
    renderer.destroy();
  });

  it('draws orbit tracks from the layout decision', () => {
    renderer.setSnapshot({
      ...snapshot(),
      layout: { ...layout, orbitCount: 9 },
    });
    expect(context.ellipse).toHaveBeenCalledTimes(2);
    renderer.destroy();
  });

  it('draws the voice glow before the root sprite and freezes its size for reduced motion', () => {
    renderer.setSnapshot({ ...snapshot(), inputLevel: 1 });
    callback(1000);
    const glowArc = context.arc.mock.calls.find(
      (call) => call[2] === 30 * 1.9 * 1.25,
    );
    expect(glowArc).toBeDefined();
    const glowGradient = context.createRadialGradient.mock.calls.at(-1);
    expect(glowGradient?.[5]).toBe(30 * 1.9 * 1.25);
    expect(
      context.createRadialGradient.mock.invocationCallOrder.at(-1),
    ).toBeLessThan(context.drawImage.mock.invocationCallOrder[1]);
    renderer.setSnapshot({ ...snapshot(), reducedMotion: true, inputLevel: 1 });
    callback(1016);
    expect(context.createRadialGradient.mock.calls.at(-1)?.[5]).toBe(30 * 1.9);
    renderer.destroy();
  });

  it('moves link dashes toward work and keeps them static for reduced motion', () => {
    const queue = frameQueue();
    const offsets: number[] = [];
    Object.defineProperty(context, 'lineDashOffset', {
      configurable: true,
      set(value: number) {
        const dash = context.setLineDash.mock.lastCall?.[0];
        if (dash?.[0] === 3 && dash[1] === 7) offsets.push(value);
      },
    });
    renderer.setSnapshot(snapshot('failed'));
    queue.step();
    offsets.length = 0;
    queue.step(30);
    expect(offsets[0]).toBeCloseTo(-0.36);
    expect(context.setLineDash).toHaveBeenCalledWith([3, 7]);
    const tethered = snapshot('failed');
    renderer.setSnapshot({
      ...tethered,
      layout: {
        ...tethered.layout,
        tethers: [
          {
            fromId: child.id,
            toId: root.id,
            fromX: 210,
            fromY: 120,
            toX: 100,
            toY: 80,
          },
        ],
      },
    });
    queue.step(30);
    expect(offsets).toContain(-0.72);
    expect(context.moveTo).toHaveBeenCalledWith(100, 80);
    expect(context.lineTo).toHaveBeenCalledWith(210, 120);
    renderer.setSnapshot(snapshot());
    offsets.length = 0;
    queue.step();
    expect(offsets[0]).toBe(-0.72);
    renderer.setFocusedId(child.id);
    queue.step(5000);
    renderer.setHoveredId(child.id);
    const hoverFrames = queue.drain();
    expect(hoverFrames).toBeGreaterThan(1);
    expect(offsets).toEqual(Array(2 + hoverFrames).fill(-0.72));
    renderer.setSnapshot(snapshot('failed'));
    offsets.length = 0;
    queue.step(5000);
    expect(offsets[0]).toBe(-0.72);
    queue.step();
    expect(offsets).toContain(-1.08);
    offsets.length = 0;
    renderer.setSnapshot({ ...snapshot(), reducedMotion: true });
    expect(queue.drain()).toBe(1);
    expect(offsets.every((offset) => offset === 0)).toBe(true);
    renderer.destroy();
    Reflect.deleteProperty(context, 'lineDashOffset');
  });

  it('advances selected ring dashes only during active paints', () => {
    const queue = frameQueue();
    const offsets: number[] = [];
    Object.defineProperty(context, 'lineDashOffset', {
      configurable: true,
      set(value: number) {
        const dash = context.setLineDash.mock.lastCall?.[0];
        if (dash?.[0] === 2 && dash[1] === 6) offsets.push(value);
      },
    });
    try {
      renderer.setSnapshot(snapshot('running'));
      queue.step();
      queue.step();
      expect(offsets[1] - offsets[0]).toBeCloseTo(-30 * 0.004);
      const phase = offsets[1];
      offsets.length = 0;
      renderer.setSnapshot(snapshot());
      queue.step();
      renderer.setFocusedId(child.id);
      queue.step(5000);
      renderer.setHoveredId(child.id);
      const frames = queue.drain();
      expect(frames).toBeGreaterThan(1);
      expect(offsets).toEqual(Array(2 + frames).fill(phase));
    } finally {
      Reflect.deleteProperty(context, 'lineDashOffset');
    }
  });

  it('starts hover easing with 16 ms after a long idle gap, then uses elapsed paint time', () => {
    const queue = frameQueue();
    renderer.setSnapshot(snapshot());
    queue.step();
    const samples: number[] = [];
    context.arc.mockImplementation((x: number, y: number, r: number) => {
      if (x === 210 && y === 120 && r === 36) samples.push(context.globalAlpha);
    });
    try {
      renderer.setHoveredId(child.id);
      queue.step(60000);
      queue.step(45);
      expect(samples[0]).toBeCloseTo(1 - Math.exp(-16 / 70));
      expect(samples[1]).toBeCloseTo(1 - Math.exp(-61 / 70));
      expect(queue.drain()).toBeGreaterThan(0);
    } finally {
      context.arc.mockReset();
    }
  });

  it('draws a leader when a crowded root plate clears the sphere by more than 24px', () => {
    const data = snapshot();
    renderer.setSnapshot({
      ...data,
      layout: {
        ...data.layout,
        nodes: data.layout.nodes.map((node, index) =>
          index === 0
            ? { ...node, labelRect: { x: 80, y: 145, width: 40, height: 20 } }
            : node,
        ),
      },
    });
    callback(1000);
    expect(context.moveTo).toHaveBeenCalledWith(100, 80);
    expect(context.lineTo).toHaveBeenCalledWith(100, 145);
    renderer.destroy();
  });

  it('uses the theme line ink for the root leader after a running child link', () => {
    const strokes: Array<{ ink: string; width: number }> = [];
    let leader = false;
    context.lineTo.mockImplementation((x: number, y: number) => {
      if (x === 100 && y === 145) leader = true;
    });
    context.stroke.mockImplementation(() => {
      if (leader)
        strokes.push({
          ink: String(context.strokeStyle),
          width: context.lineWidth,
        });
      leader = false;
    });
    const data = snapshot('running');
    renderer.setSnapshot({
      ...data,
      layout: {
        ...data.layout,
        nodes: data.layout.nodes.map((node, index) =>
          index === 0
            ? { ...node, labelRect: { x: 80, y: 145, width: 40, height: 20 } }
            : node,
        ),
      },
    });
    callback(1000);
    expect(strokes).toEqual([{ ink: '#6b6388', width: 1 }]);
    renderer.destroy();
  });

  it('skips zero-size backdrops and releases the previous backing store', () => {
    const data = snapshot();
    renderer.setSnapshot(data);
    const previous = createBackdrop.mock.results[0].value;
    Object.defineProperty(canvas, 'clientWidth', {
      configurable: true,
      value: 0,
    });
    renderer.setSnapshot(data);
    expect(previous.width).toBe(0);
    expect(previous.height).toBe(0);
    expect(createBackdrop).toHaveBeenCalledTimes(1);
    callback(1000);
    expect(
      context.drawImage.mock.calls.every(([source]) => source !== previous),
    ).toBe(true);
    Object.defineProperty(canvas, 'clientWidth', {
      configurable: true,
      value: 320,
    });
    renderer.setSnapshot(data);
    expect(createBackdrop).toHaveBeenCalledTimes(2);
    callback(1016);
    const replacement = createBackdrop.mock.results[1].value;
    expect(
      context.drawImage.mock.calls.filter(([source]) => source === replacement),
    ).toHaveLength(1);
    renderer.destroy();
  });

  it('draws every sprite once and positions labels and the card anchor', () => {
    const anchor = document.createElement('div');
    const data = snapshot();
    renderer.setSnapshot(data);
    expect(createBackdrop).toHaveBeenCalledTimes(1);
    renderer.setCardAnchor(anchor, child.id);
    expect(frame).toHaveBeenCalledTimes(1);
    callback(1000);
    expect(context.drawImage).toHaveBeenCalledTimes(3);
    expect(context.createRadialGradient).toHaveBeenCalledTimes(2);
    expect(data.labels[0].element.style.transform).toBe(
      'translate3d(80px,120px,0)',
    );
    expect(anchor.style.transform).toBe('translate3d(210px,120px,0)');
    expect(frame).toHaveBeenCalledTimes(1);
    renderer.setCardAnchor(anchor, null);
    expect(anchor.style.transform).toBe('');
    renderer.destroy();
  });

  it('hits the last drawn badge where two badges overlap outside both circles', () => {
    const lower = layout.nodes[1];
    const upper = { ...lower, x: lower.x + 4, node: { ...child, id: 'upper' } };
    renderer.setSnapshot({
      ...snapshot(),
      layout: { ...layout, nodes: [...layout.nodes, upper] },
    });
    expect(renderer.hitTest(210 + 27, 120 - 27)).toBe('upper');
    renderer.destroy();
  });

  it('hits the outer badge without expanding the main circle', () => {
    renderer.setSnapshot(snapshot());
    expect(renderer.hitTest(210 + 27, 120 - 27)).toBe(child.id);
    expect(renderer.hitTest(210 + 28, 120 - 28)).toBeNull();
    expect(renderer.hitTest(210 + 29, 120)).toBeNull();
    renderer.destroy();
  });

  it('draws the padded sprite around the sphere without changing its hit radius', () => {
    renderer.setSnapshot(snapshot());
    callback(1000);
    expect(context.drawImage).toHaveBeenNthCalledWith(
      3,
      canvas,
      100 - 30 * 2.2,
      80 - 30 * 2.2,
      60 * 2.2,
      60 * 2.2,
    );
    expect(context.drawImage).toHaveBeenNthCalledWith(
      2,
      canvas,
      210 - 20 * 2.2,
      120 - 20 * 2.2,
      40 * 2.2,
      40 * 2.2,
    );
    expect(renderer.hitTest(100 + 39, 80)).toBeNull();
    renderer.destroy();
  });

  it('pauses a live loop while hidden and resumes on visibility', () => {
    renderer.setSnapshot(snapshot('running'));
    renderer.setHidden(true);
    expect(cancel).toHaveBeenCalledWith(1);
    callback(1000);
    expect(context.drawImage).not.toHaveBeenCalled();
    renderer.setHidden(false);
    expect(frame).toHaveBeenCalledTimes(2);
    callback(1016);
    expect(frame).toHaveBeenCalledTimes(3);
    renderer.destroy();
  });

  it('writes unchanged label and anchor styles only on the first active frame', () => {
    const data = snapshot('running');
    const label = data.labels[0].element;
    const anchor = document.createElement('div');
    let labelTransform = '';
    let anchorTransform = '';
    const labelWrite = jest.fn((value: string) => {
      labelTransform = value;
    });
    const anchorWrite = jest.fn((value: string) => {
      anchorTransform = value;
    });
    const displayWrite = jest.fn();
    Object.defineProperty(label.style, 'transform', {
      configurable: true,
      get: () => labelTransform,
      set: labelWrite,
    });
    Object.defineProperty(label.style, 'display', {
      configurable: true,
      get: () => '',
      set: displayWrite,
    });
    Object.defineProperty(anchor.style, 'transform', {
      configurable: true,
      get: () => anchorTransform,
      set: anchorWrite,
    });
    renderer.setSnapshot(data);
    renderer.setCardAnchor(anchor, child.id);
    callback(1000);
    callback(1016);
    expect(labelWrite).toHaveBeenCalledTimes(1);
    expect(displayWrite).toHaveBeenCalledTimes(1);
    expect(anchorWrite).toHaveBeenCalledTimes(1);
    renderer.destroy();
  });

  it('recomputes activity and invalidates on voice changes without a new layout snapshot', () => {
    renderer.setSnapshot(snapshot());
    callback(1000);
    renderer.setVoice({
      voiceState: 'listening',
      inputLevel: 0.5,
      outputLevel: 0,
    });
    expect(frame).toHaveBeenCalledTimes(2);
    callback(1016);
    expect(frame).toHaveBeenCalledTimes(3);
    renderer.destroy();
  });

  it('hit tests the last projected spheres', () => {
    renderer.setSnapshot(snapshot());
    expect(renderer.hitTest(210, 120)).toBe(child.id);
    expect(renderer.hitTest(5, 5)).toBeNull();
    renderer.destroy();
  });

  it('draws a tether without repainting the baked ownership ring', () => {
    const data = snapshot();
    const childSession: CommandWorkNode = {
      id: 'child:one',
      kind: 'child',
      parentId: root.id,
      label: 'Release review',
      providerId: 'codex',
      tabId: 'tab:one',
      state: 'running',
    };
    renderer.setSnapshot({
      ...data,
      layout: {
        ...data.layout,
        nodes: [
          data.layout.nodes[0],
          { ...data.layout.nodes[1], node: childSession, radius: 29 },
          {
            ...data.layout.nodes[1],
            node: { ...child, parentId: childSession.id },
            x: 255,
            y: 145,
          },
        ],
        tethers: [
          {
            fromId: child.id,
            toId: childSession.id,
            fromX: 255,
            fromY: 145,
            toX: 210,
            toY: 120,
          },
        ],
      },
    });
    callback(1000);
    expect(context.moveTo).toHaveBeenCalledWith(210, 120);
    expect(context.lineTo).toHaveBeenCalledWith(255, 145);
    expect(context.arc).not.toHaveBeenCalledWith(210, 120, 42, 0, Math.PI * 2);
    expect(context.setLineDash).not.toHaveBeenCalledWith([3, 5]);
    expect(renderer.hitTest(210, 120)).toBe(childSession.id);
    renderer.destroy();
  });

  it('blits a persisted child at full opacity without duplicating the ring or monogram', () => {
    const data = snapshot();
    context.globalAlpha = 1;
    let childOpacity = 0;
    context.drawImage.mockImplementation(
      (_image: CanvasImageSource, x: number) => {
        if (x === 210 - 29 * 2.2) childOpacity = context.globalAlpha;
      },
    );
    renderer.setSnapshot({
      ...data,
      layout: {
        ...data.layout,
        nodes: data.layout.nodes.map((node, index) =>
          index === 1
            ? {
                ...node,
                radius: 29,
                node: {
                  ...node.node,
                  kind: 'child' as const,
                  tabId: undefined,
                  state: 'unknown' as const,
                },
              }
            : node,
        ),
      },
    });
    callback(1000);
    expect(context.arc).not.toHaveBeenCalledWith(210, 120, 42, 0, Math.PI * 2);
    expect(context.setLineDash).not.toHaveBeenCalledWith([3, 5]);
    expect(context.fillText).not.toHaveBeenCalledWith('CS', 210, 120);
    expect(childOpacity).toBe(1);
    expect(renderer.hitTest(210, 120)).toBe(child.id);
    renderer.destroy();
  });

  it('draws one solid hover halo and invalidates once per hover change', () => {
    renderer.setSnapshot(snapshot());
    callback(1000);
    renderer.setHoveredId(child.id);
    renderer.setHoveredId(child.id);
    expect(frame).toHaveBeenCalledTimes(2);
    callback(1016);
    expect(context.arc).toHaveBeenCalledWith(210, 120, 36, 0, Math.PI * 2);

    expect(frame).toHaveBeenCalledTimes(3);
    renderer.setHoveredId(null);
    expect(frame).toHaveBeenCalledTimes(3);
    renderer.destroy();
  });

  it('keeps state and voice arcs visible without scheduling motion', () => {
    renderer.setSnapshot({
      ...snapshot('running'),
      reducedMotion: true,
      voiceState: 'speaking',
    });
    callback(1000);
    expect(context.arc).toHaveBeenCalledWith(
      210,
      120,
      26,
      -Math.PI / 2,
      -Math.PI / 2 + 2.25,
    );
    expect(context.arc).toHaveBeenCalledWith(
      100,
      80,
      46,
      -Math.PI / 2,
      -Math.PI / 2 + Math.PI * 2,
    );
    expect(frame).toHaveBeenCalledTimes(1);
    renderer.destroy();
  });

  it('draws a static elapsed arc for a timed running lane and clamps it at five minutes', () => {
    const frameTime = 1_000;
    const epochTime = performance.timeOrigin + frameTime;
    const timed = (state: CommandWorkNode['state'], startedAt?: number) => {
      const data = snapshot(state);
      return {
        ...data,
        reducedMotion: true,
        layout: {
          ...data.layout,
          nodes: data.layout.nodes.map((node, index) =>
            index === 1
              ? {
                  ...node,
                  node: { ...node.node, kind: 'agent' as const, startedAt },
                }
              : node,
          ),
        },
      };
    };
    renderer.setSnapshot(timed('running', epochTime - 150_000));
    callback(frameTime);
    expect(context.arc).toHaveBeenCalledWith(
      210,
      120,
      30,
      -Math.PI / 2,
      Math.PI / 2,
    );
    expect(frame).toHaveBeenCalledTimes(1);

    context.arc.mockClear();
    renderer.setSnapshot(timed('running', epochTime - 600_000));
    callback(frameTime);
    expect(context.arc).toHaveBeenCalledWith(
      210,
      120,
      30,
      -Math.PI / 2,
      -Math.PI / 2 + Math.PI * 2,
    );
    expect(frame).toHaveBeenCalledTimes(2);

    context.arc.mockClear();
    renderer.setSnapshot(timed('running', epochTime + 10_000));
    callback(frameTime);
    expect(context.arc.mock.calls.some((call) => call[2] === 30)).toBe(false);
    context.arc.mockClear();
    renderer.setSnapshot(timed('completed', epochTime - 150_000));
    callback(frameTime);
    expect(context.arc.mock.calls.some((call) => call[2] === 30)).toBe(false);
    context.arc.mockClear();
    renderer.setSnapshot(timed('running'));
    callback(frameTime);
    expect(context.arc.mock.calls.some((call) => call[2] === 30)).toBe(false);
    expect(frame).toHaveBeenCalledTimes(5);
    renderer.destroy();
  });

  it('uses resolved inks for dynamic status arcs and the voice ring', () => {
    const strokes: string[] = [];
    const fills: string[] = [];
    context.stroke.mockImplementation(() =>
      strokes.push(String(context.strokeStyle)),
    );
    context.fill.mockImplementation(() =>
      fills.push(String(context.fillStyle)),
    );
    renderer.setSnapshot({
      ...snapshot('running'),
      voiceState: 'error',
      inks: {
        run: '#2a56c6',
        need: '#8f5200',
        err: '#b4232a',
        done: '#13713a',
        idle: '#6b6570',
      },
      theme: 'light',
    });
    callback(1000);
    expect(strokes).toContain('#2a56c6');
    expect(strokes).toContain('#b4232a');
    expect(fills).not.toContain('#8f5200');
    renderer.destroy();
  });

  it('leaves the overflow chip background to its DOM pill', () => {
    renderer.setSnapshot({
      ...snapshot(),
      layout: {
        ...layout,
        overflowChip: { text: '+2 more', x: 220, y: 190 },
      },
    });
    callback(1000);
    expect(context.fillRect).not.toHaveBeenCalledWith(212, 178, 120, 26);
    renderer.destroy();
  });

  it('prepares link paint and backdrop only when geometry, theme, or size changes', () => {
    const data = snapshot();
    renderer.setSnapshot(data);
    expect(context.createLinearGradient).toHaveBeenCalledTimes(1);
    callback(1000);
    expect(context.createLinearGradient).toHaveBeenCalledTimes(1);
    renderer.setSnapshot({ ...data, outputLevel: 0.7 });
    expect(createBackdrop).toHaveBeenCalledTimes(1);
    expect(context.createLinearGradient).toHaveBeenCalledTimes(1);
    renderer.setVoice({
      voiceState: 'speaking',
      inputLevel: 0,
      outputLevel: 0.8,
    });
    callback(1016);
    expect(context.createLinearGradient).toHaveBeenCalledTimes(1);
    expect(frame).toHaveBeenCalledTimes(3);
    renderer.setSnapshot({ ...data, theme: 'light' });
    expect(createBackdrop).toHaveBeenCalledTimes(2);
    expect(context.createLinearGradient).toHaveBeenCalledTimes(2);
    canvas.width = 640;
    renderer.setSnapshot({ ...data, theme: 'light' });
    expect(createBackdrop).toHaveBeenCalledTimes(3);
    expect(context.createLinearGradient).toHaveBeenCalledTimes(3);
    expect(context.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);
    canvas.width = 960;
    renderer.setSnapshot({ ...data, theme: 'light' });
    expect(createBackdrop).toHaveBeenCalledTimes(3);
    expect(context.createLinearGradient).toHaveBeenCalledTimes(3);
    canvas.width = 320;
    renderer.destroy();
  });

  it('rebuilds the cached orbital field when the reserved scene rectangle changes', () => {
    const data = snapshot();
    renderer.setSnapshot({
      ...data,
      sceneRect: { x: 0, y: 82, width: 320, height: 96 },
    });
    expect(createBackdrop).toHaveBeenCalledTimes(1);
    renderer.setSnapshot({
      ...data,
      sceneRect: { x: 0, y: 154, width: 320, height: 24 },
    });
    expect(createBackdrop).toHaveBeenCalledTimes(2);
    expect(context.ellipse).toHaveBeenCalledWith(
      160,
      166,
      expect.any(Number),
      expect.any(Number),
      0,
      0,
      Math.PI * 2,
    );
    renderer.destroy();
  });

  it('draws the delegation chevron with opaque idle ink and an active state stroke', () => {
    const fills: Array<{ ink: string; alpha: number }> = [];
    const strokes: Array<{ ink: string; width: number }> = [];
    context.fill.mockImplementation(() =>
      fills.push({
        ink: String(context.fillStyle),
        alpha: context.globalAlpha,
      }),
    );
    context.stroke.mockImplementation(() =>
      strokes.push({
        ink: String(context.strokeStyle),
        width: context.lineWidth,
      }),
    );
    renderer.setSnapshot(snapshot('running'));
    callback(1000);
    expect(fills).toContainEqual({ ink: '#9ca3af', alpha: 1 });
    expect(strokes).toContainEqual({ ink: '#3b82f6', width: 2 });
    renderer.destroy();
  });

  it('keeps speaking ripples out of reduced motion while blitting a static halo', () => {
    const data = snapshot();
    renderer.setSnapshot({
      ...data,
      reducedMotion: true,
      voiceState: 'speaking',
      outputLevel: 0.8,
      voiceHalo: canvas,
    });
    callback(1000);
    expect(context.drawImage).toHaveBeenCalledTimes(4);
    expect(context.arc).toHaveBeenCalledWith(100, 80, 54, 0, Math.PI * 2);
    expect(frame).toHaveBeenCalledTimes(1);
    renderer.destroy();
  });

  const hasTwinkle = (): boolean => {
    const positions = SCENE_DOTS.filter((_, index) => index % 4 === 1);
    return context.fillRect.mock.calls.some(([x, y]) =>
      positions.some(
        (dot) => x === dot.x * 320 - 0.4 && y === dot.y * 240 - 0.4,
      ),
    );
  };

  it('paints an idle single root once without twinkle or a continuing frame', () => {
    const data = snapshot();
    renderer.setSnapshot({
      ...data,
      layout: {
        ...data.layout,
        nodes: data.layout.nodes.filter((node) => node.kind === 'root'),
      },
    });
    callback(1000);
    expect(context.clearRect).toHaveBeenCalledTimes(1);
    expect(frame).toHaveBeenCalledTimes(1);
    expect(hasTwinkle()).toBe(false);
    renderer.destroy();
  });

  it('reuses the backdrop and paints twinkle only after the ambient cap', () => {
    renderer.setSnapshot(snapshot('running'));
    callback(1000);
    expect(hasTwinkle()).toBe(true);
    context.fillRect.mockClear();
    callback(1016);
    expect(context.clearRect).toHaveBeenCalledTimes(1);
    expect(context.fillRect).not.toHaveBeenCalled();
    callback(1033);
    expect(context.clearRect).toHaveBeenCalledTimes(2);
    expect(hasTwinkle()).toBe(true);
    expect(createBackdrop).toHaveBeenCalledTimes(1);
    renderer.destroy();
  });

  it('suppresses both overlays with reduced motion', () => {
    renderer.setSnapshot(snapshot());
    callback(1000);
    renderer.setSnapshot({ ...snapshot('starting'), reducedMotion: true });
    context.arc.mockClear();
    context.fillRect.mockClear();
    callback(1016);
    expect(hasTwinkle()).toBe(false);
    expect(
      context.arc.mock.calls.some((call) => call[2] === 2.6 || call[2] === 7),
    ).toBe(false);
    renderer.destroy();
  });

  it('draws a pulse for a child entering live state in a later snapshot', () => {
    renderer.setSnapshot(snapshot());
    callback(1000);
    renderer.setSnapshot(snapshot('starting'));
    callback(1016);
    expect(context.arc).toHaveBeenCalledWith(100, 80, 2.6, 0, Math.PI * 2);
    renderer.destroy();
  });

  it('keeps a delegation observed between two paints', () => {
    renderer.setSnapshot(snapshot());
    callback(1000);
    renderer.setSnapshot(snapshot('starting'));
    renderer.setSnapshot(snapshot());
    callback(1016);
    expect(context.arc).toHaveBeenCalledWith(100, 80, 2.6, 0, Math.PI * 2);
    renderer.destroy();
  });

  it.each([false, true])(
    'clears pulses when reduced motion changes from %s',
    (initial) => {
      renderer.setSnapshot({ ...snapshot(), reducedMotion: initial });
      callback(1000);
      if (!initial) {
        renderer.setSnapshot(snapshot('starting'));
        callback(1016);
      }
      renderer.setSnapshot({
        ...snapshot('starting'),
        reducedMotion: !initial,
      });
      context.arc.mockClear();
      callback(1032);
      expect(
        context.arc.mock.calls.some((call) => call[2] === 2.6 || call[2] === 7),
      ).toBe(false);
      if (!initial) {
        renderer.setSnapshot({ ...snapshot('starting'), reducedMotion: false });
        context.arc.mockClear();
        callback(1048);
        expect(
          context.arc.mock.calls.some(
            (call) => call[2] === 2.6 || call[2] === 7,
          ),
        ).toBe(false);
      }
      renderer.destroy();
    },
  );

  it('does not replay a hidden delegation on resume', () => {
    renderer.setSnapshot(snapshot());
    callback(1000);
    renderer.setHidden(true);
    renderer.setSnapshot(snapshot('starting'));
    renderer.setHidden(false);
    context.arc.mockClear();
    callback(1016);
    expect(context.arc.mock.calls.some((call) => call[2] === 2.6)).toBe(false);
    renderer.destroy();
  });

  it('clears an in-flight pulse when hidden', () => {
    renderer.setSnapshot(snapshot());
    callback(1000);
    renderer.setSnapshot(snapshot('starting'));
    callback(1016);
    expect(context.arc.mock.calls.some((call) => call[2] === 2.6)).toBe(true);
    renderer.setHidden(true);
    renderer.setHidden(false);
    context.arc.mockClear();
    callback(1100);
    expect(context.arc.mock.calls.some((call) => call[2] === 2.6)).toBe(false);
    renderer.destroy();
  });

  it('clears a live pulse when the theme changes', () => {
    renderer.setSnapshot(snapshot());
    callback(1000);
    renderer.setSnapshot(snapshot('starting'));
    callback(1016);
    renderer.setSnapshot({ ...snapshot('starting'), theme: 'light' });
    context.arc.mockClear();
    callback(1032);
    expect(context.arc.mock.calls.some((call) => call[2] === 2.6)).toBe(false);
    renderer.destroy();
  });

  it('calls the default frame functions with the window as receiver (zoneless Chromium)', () => {
    const originalRequest = window.requestAnimationFrame;
    const originalCancel = window.cancelAnimationFrame;
    // Chromium throws "Illegal invocation" when these run with another receiver.
    const request = jest.fn(function (this: unknown) {
      if (this !== undefined && this !== window)
        throw new TypeError('Illegal invocation');
      return 7;
    });
    const cancelFrame = jest.fn(function (this: unknown) {
      if (this !== undefined && this !== window)
        throw new TypeError('Illegal invocation');
    });
    window.requestAnimationFrame = request;
    window.cancelAnimationFrame = cancelFrame;
    try {
      const defaults = new CommandSceneRenderer(
        canvas,
        context,
        undefined,
        undefined,
        createBackdrop,
      );
      expect(() => defaults.setSnapshot(snapshot())).not.toThrow();
      expect(request).toHaveBeenCalledTimes(1);
      expect(() => defaults.destroy()).not.toThrow();
      expect(cancelFrame).toHaveBeenCalledWith(7);
    } finally {
      window.requestAnimationFrame = originalRequest;
      window.cancelAnimationFrame = originalCancel;
    }
  });
});
