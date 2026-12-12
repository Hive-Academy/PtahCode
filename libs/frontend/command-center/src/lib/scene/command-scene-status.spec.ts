import { NODE_THEMES } from './node-look';
import type { CommandWorkNode } from '../model/command-center.store';
import type { SceneRenderSnapshot } from './command-scene-renderer';
import {
  BREATHING_NODE_LIMIT,
  BREATHING_NODE_STILL,
  breathScale,
  RUNNING_RING_RAD_PER_MS,
  drawStatus,
  drawVoiceRing,
} from './command-scene-status';
import type { SceneNode } from './scene-layout';

const sceneNode = (
  state: CommandWorkNode['state'],
  kind: SceneNode['kind'] = 'delegate',
): SceneNode => ({
  node: {
    id: 'cli:a',
    kind: kind === 'root' ? 'root' : 'agent',
    parentId: kind === 'root' ? null : 'root:r',
    label: 'a',
    providerId: null,
    state,
  },
  x: 0,
  y: 0,
  radius: 29,
  scale: 1,
  kind,
  label: 'a',
  labelRect: null,
});
const snapshot = (reducedMotion: boolean): SceneRenderSnapshot =>
  ({ reducedMotion, inks: NODE_THEMES.dark.ink }) as SceneRenderSnapshot;

describe('scene liveness motion', () => {
  it('breathes a running delegate between 1.00 and 1.04 every 2.4s', () => {
    const running = sceneNode('running');
    expect(breathScale(running, 0, snapshot(false), 1)).toBeCloseTo(1);
    expect(breathScale(running, 1200, snapshot(false), 1)).toBeCloseTo(1.04);
    expect(breathScale(running, 2400, snapshot(false), 1)).toBeCloseTo(1);
  });

  it('holds still under reduced motion, for the root, idle nodes and crowded stages', () => {
    expect(breathScale(sceneNode('running'), 1200, snapshot(true), 1)).toBe(1);
    expect(
      breathScale(sceneNode('running', 'root'), 1200, snapshot(false), 1),
    ).toBe(1);
    expect(breathScale(sceneNode('completed'), 1200, snapshot(false), 1)).toBe(
      1,
    );
    expect(
      breathScale(
        sceneNode('running'),
        1200,
        snapshot(false),
        BREATHING_NODE_STILL,
      ),
    ).toBe(1);
  });

  it('ramps the breathing depth down progressively past eight running nodes', () => {
    const peak = (count: number) =>
      breathScale(sceneNode('running'), 1200, snapshot(false), count);
    expect(peak(BREATHING_NODE_LIMIT)).toBeCloseTo(1.04);
    expect(peak(BREATHING_NODE_LIMIT + 1)).toBeCloseTo(1.035);
    expect(peak(12)).toBeCloseTo(1.02);
    expect(peak(BREATHING_NODE_STILL - 1)).toBeCloseTo(1.005);
    expect(peak(BREATHING_NODE_STILL + 4)).toBe(1);
    for (let n = BREATHING_NODE_LIMIT; n < BREATHING_NODE_STILL; n++)
      expect(peak(n + 1)).toBeLessThan(peak(n));
  });

  it('turns the running ring 0.15 turn per second', () => {
    expect((RUNNING_RING_RAD_PER_MS * 1000) / (Math.PI * 2)).toBeCloseTo(0.15);
  });
});

function recorder() {
  const calls: unknown[][] = [];
  const record =
    (name: string) =>
    (...args: unknown[]) =>
      calls.push([name, ...args]);
  const context = {
    save: record('save'),
    restore: record('restore'),
    beginPath: record('beginPath'),
    rect: record('rect'),
    moveTo: record('moveTo'),
    clip: record('clip'),
    arc: record('arc'),
    stroke: record('stroke'),
    setLineDash: record('dash'),
    set lineCap(value: string) {
      calls.push(['cap', value]);
    },
    set shadowBlur(value: number) {
      calls.push(['blur', value]);
    },
    set filter(value: string) {
      calls.push(['filter', value]);
    },
    createRadialGradient: record('radial'),
    createLinearGradient: record('linear'),
  } as unknown as CanvasRenderingContext2D;
  return { calls, context };
}
const recent = {
  ...sceneNode('running'),
  node: {
    ...sceneNode('running').node,
    startedAt: performance.timeOrigin - 60000,
  },
};
describe('dynamic status arcs', () => {
  it('AC-M1 freezes the five-minute fraction until the next snapshot', () => {
    const first = snapshot(true);
    const paint = (snap: SceneRenderSnapshot, time: number) => {
      const { context, calls } = recorder();
      drawStatus(context, recent, time, snap);
      return calls;
    };
    const calls = paint(first, 0);
    expect(calls).toEqual(paint(first, 700));
    expect(calls).toContainEqual([
      'arc',
      0,
      0,
      39,
      -Math.PI / 2,
      -Math.PI / 2 + Math.PI * 2 * 0.2,
    ]);
    expect(paint(snapshot(true), 700)).not.toEqual(calls);
  });
  it('scales the badge exclusion and both tracks together at peak', () => {
    const { context, calls } = recorder();
    drawStatus(context, recent, 1200, snapshot(false), 1.04);
    const offset = 37 * 1.04 * Math.SQRT1_2;
    expect(calls).toContainEqual([
      'arc',
      offset,
      -offset,
      11 * 1.04,
      0,
      2 * Math.PI,
    ]);
    expect(calls).toContainEqual(['clip', 'evenodd']);
    expect(calls.filter((c) => c[0] === 'arc').map((c) => c[3])).toEqual([
      11 * 1.04,
      35 * 1.04,
      39 * 1.04,
    ]);
    expect(calls.findIndex((c) => c[0] === 'clip')).toBeLessThan(
      calls.findIndex((c) => c[0] === 'stroke'),
    );
    expect(calls.at(-1)).toEqual(['restore']);
  });
  it('AC-P1 does no frame work for 25 completed nodes', () => {
    const { context, calls } = recorder();
    for (let i = 0; i < 25; i++)
      drawStatus(context, sceneNode('completed'), i, snapshot(false));
    expect(calls).toEqual([]);
  });
  it('AC-P2 strokes two arcs per runner and one per starter', () => {
    const { context, calls } = recorder();
    for (let i = 0; i < 25; i++)
      drawStatus(context, recent, i, snapshot(false));
    expect(calls.filter((c) => c[0] === 'stroke')).toHaveLength(50);
    drawStatus(context, sceneNode('starting'), 0, snapshot(false));
    expect(calls.filter((c) => c[0] === 'stroke')).toHaveLength(51);
  });
});
describe('voice patterns', () => {
  it.each([
    ['listening', [], 'butt'],
    ['stopped', [1, 7], 'round'],
    ['error', [17, 3, 3, 3], 'butt'],
    ['speaking', [17, 7], 'butt'],
    ['muted', [6, 8], 'butt'],
    ['thinking', [], 'butt'],
  ] as const)('freezes %s with distinct geometry', (voiceState, dash, cap) => {
    const paint = (time: number) => {
      const { context, calls } = recorder();
      drawVoiceRing(
        context,
        { voiceState, inputLevel: 1, outputLevel: 1 },
        sceneNode('idle', 'root'),
        time,
        snapshot(true),
      );
      return calls;
    };
    const calls = paint(0);
    expect(calls).toEqual(paint(700));
    expect(calls.slice(0, 2)).toEqual([
      ['cap', cap],
      ['dash', dash],
    ]);
    expect(calls).toContainEqual([
      'arc',
      0,
      0,
      45,
      -Math.PI / 2,
      -Math.PI / 2 + (voiceState === 'thinking' ? 2.25 : 2 * Math.PI),
    ]);
  });
});
