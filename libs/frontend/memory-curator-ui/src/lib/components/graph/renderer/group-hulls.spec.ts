import {
  CHIP_HEIGHT,
  anchorChip,
  convexHull,
  paddedBounds,
  resolveChipCollisions,
  tracePaddedHull,
  type HullBounds,
  type HullChip,
} from './group-hulls';

const hullOf = (coordinates: number[]) => {
  const points = Float64Array.from(coordinates);
  const hull = new Uint32Array(points.length / 2);
  const size = convexHull(points, points.length / 2, hull);
  return { points, hull, size, indices: [...hull.subarray(0, size)] };
};

describe('convexHull', () => {
  it('keeps the corners in order and drops inner, edge and duplicate points', () => {
    const { indices } = hullOf([
      0, 0, 10, 0, 10, 10, 0, 10, 5, 5, 5, 0, 0, 0, 10, 10,
    ]);
    expect(indices).toHaveLength(4);
    const { points } = hullOf([0, 0, 10, 0, 10, 10, 0, 10, 5, 5, 5, 0, 0, 0]);
    expect(indices.map((i) => [points[i * 2], points[i * 2 + 1]])).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
  });

  it('handles no point, one point, equal points and points on one line', () => {
    expect(hullOf([]).size).toBe(0);
    expect(hullOf([3, 4]).size).toBe(1);
    expect(hullOf([3, 4, 3, 4, 3, 4]).size).toBe(1);
    expect(hullOf([0, 0, 2, 2, 1, 1]).indices).toEqual([0, 1]);
  });

  it('contains every point of a larger set', () => {
    const coordinates = Array.from(
      { length: 200 },
      (_, i) => Math.sin(i * 12.9898) * 100,
    );
    const { points, indices } = hullOf(coordinates);
    indices.forEach((a, i) => {
      const b = indices[(i + 1) % indices.length];
      const dx = points[b * 2] - points[a * 2];
      const dy = points[b * 2 + 1] - points[a * 2 + 1];
      for (let p = 0; p < 100; p++) {
        const cross =
          dx * (points[p * 2 + 1] - points[a * 2 + 1]) -
          dy * (points[p * 2] - points[a * 2]);
        expect(cross).toBeGreaterThanOrEqual(-1e-6);
      }
    });
  });
});

describe('tracePaddedHull', () => {
  const trace = (coordinates: number[]) => {
    const { points, hull, size } = hullOf(coordinates);
    const arc = jest.fn();
    tracePaddedHull({ arc }, points, hull, size, 5);
    return arc.mock.calls as number[][];
  };
  /** Angle that canvas sweeps for an arc in the clockwise direction. */
  const sweep = ([, , , start, end]: number[]): number =>
    (end - start + Math.PI * 4) % (Math.PI * 2);

  it('draws a circle for one node', () => {
    expect(trace([3, 4])).toEqual([[3, 4, 5, 0, Math.PI * 2]]);
  });

  it('draws a capsule for two nodes: a half circle around each', () => {
    const arcs = trace([0, 0, 10, 0]);
    expect(arcs).toHaveLength(2);
    arcs.forEach((arc) => expect(sweep(arc)).toBeCloseTo(Math.PI));
    // The arc around the left node passes its left side.
    const middle = arcs[0][3] + sweep(arcs[0]) / 2;
    expect(Math.cos(middle)).toBeCloseTo(-1);
  });

  it('turns once around the hull, outside of it', () => {
    const arcs = trace([0, 0, 10, 0, 10, 10, 0, 10]);
    expect(arcs.reduce((sum, arc) => sum + sweep(arc), 0)).toBeCloseTo(
      Math.PI * 2,
    );
    for (const arc of arcs) {
      const middle = arc[3] + sweep(arc) / 2;
      expect(Math.cos(middle) * (arc[0] - 5)).toBeGreaterThan(0);
      expect(Math.sin(middle) * (arc[1] - 5)).toBeGreaterThan(0);
    }
  });
});

describe('name chips', () => {
  const chip = (patch: Partial<HullChip> = {}): HullChip => ({
    fullWidth: 100,
    shortWidth: 40,
    x: 200,
    y: 100,
    placement: 'full',
    ...patch,
  });

  it('sits on the top edge of the padded hull', () => {
    const { points, hull, size } = hullOf([100, 100, 300, 100, 200, 200]);
    const bounds: HullBounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    paddedBounds(points, hull, size, 10, bounds);
    expect(bounds).toEqual({ minX: 90, minY: 90, maxX: 310, maxY: 210 });
    const target = chip({ x: 0, y: 0 });
    anchorChip(target, bounds, 800, 600);
    expect(target).toMatchObject({
      x: 200,
      y: 90 - CHIP_HEIGHT / 2,
      placement: 'full',
    });
  });

  it('stays inside the canvas and hides when its hull is outside', () => {
    const target = chip();
    anchorChip(target, { minX: -80, minY: -50, maxX: 20, maxY: 50 }, 800, 600);
    expect(target.x - target.fullWidth / 2).toBeGreaterThanOrEqual(0);
    expect(target.y).toBeGreaterThanOrEqual(0);
    anchorChip(target, { minX: -80, minY: 0, maxX: -10, maxY: 50 }, 800, 600);
    expect(target.placement).toBe('hidden');
  });

  it('lets the larger group win: shorten first, then hide', () => {
    const chips = [
      chip({ x: 200 }),
      chip({ x: 280 }), // full name overlaps, short name fits
      chip({ x: 210 }), // overlaps either way
      chip({ x: 210, y: 300 }),
    ];
    resolveChipCollisions(chips);
    expect(chips.map((item) => item.placement)).toEqual([
      'full',
      'short',
      'hidden',
      'full',
    ]);
  });
});
