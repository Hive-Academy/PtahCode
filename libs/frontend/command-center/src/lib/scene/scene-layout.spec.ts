import type { CommandWorkNode } from '../model/command-center.store';
import {
  layoutScene,
  admit,
  rootReserve,
  footprintOf,
  minDistance,
  interactionExtentOf,
  type SceneLayout,
  rootRadiusFor,
  SCENE_LABEL_CANDIDATE_LIMIT,
  type SceneRect,
} from './scene-layout';

const root: CommandWorkNode = {
  id: 'root:r',
  kind: 'root',
  parentId: null,
  label: 'Ptah',
  providerId: null,
  state: 'running',
};
const node = (
  id: string,
  state: CommandWorkNode['state'] = 'running',
  parentId = root.id,
  providerId: string | null = 'codex',
): CommandWorkNode => ({
  id,
  kind: id.startsWith('child:') ? 'child' : 'agent',
  parentId,
  label: id.split(':')[1] ?? id,
  providerId,
  state,
});
const measure = jest.fn((_nodeId: string, text: string) => ({
  width: Math.max(40, text.length * 6),
  height: 20,
}));

describe('layoutScene', () => {
  beforeEach(() => measure.mockClear());

  it.each([
    [1440, 48],
    [600, 48],
    [599, 40],
    [360, 40],
  ])(
    'draws the root medallion at the compact size for %ipx',
    (width, radius) => {
      expect(rootRadiusFor(width)).toBe(radius);
      const result = layoutScene(
        { nodes: [root, node('cli:a')], edges: [] },
        { width, height: 600 },
        measure,
      );
      expect(result.nodes[0]).toMatchObject({ kind: 'root', radius });
    },
  );

  it.each([
    [1440, 900, 82],
    [900, 570, 154],
    [720, 570, 154],
    [480, 500, 164],
  ])('uses the measured scene rectangle at %ipx', (width, height, sceneTop) => {
    const sceneRect = {
      x: 0,
      y: sceneTop,
      width,
      height: height - sceneTop - 62,
    };
    const result = layoutScene(
      { nodes: [root, node('cli:a'), node('cli:b')], edges: [] },
      { width, height, sceneRect },
      () => ({ width: 100, height: 32 }),
    );
    expect(result.nodes[0]).toMatchObject({
      x: sceneRect.width / 2,
      y: sceneRect.y + sceneRect.height / 2,
    });
    for (const entry of result.nodes) {
      expect(entry.x - entry.radius).toBeGreaterThanOrEqual(0);
      expect(entry.x + entry.radius).toBeLessThanOrEqual(width);
      expect(entry.y - entry.radius).toBeGreaterThanOrEqual(sceneRect.y);
      expect(entry.y + entry.radius).toBeLessThanOrEqual(
        sceneRect.y + sceneRect.height,
      );
      const plate = entry.labelRect;
      if (plate) {
        expect(plate.y).toBeGreaterThanOrEqual(sceneRect.y + 6);
        expect(plate.y + plate.height).toBeLessThanOrEqual(
          sceneRect.y + sceneRect.height - 6,
        );
        expect(plate.x).toBeGreaterThanOrEqual(8);
        expect(plate.x + plate.width).toBeLessThanOrEqual(width - 8);
      }
    }
  });

  it('centres sparse plates below their spheres in a 1440px scene', () => {
    const result = layoutScene(
      { nodes: [root, node('cli:a')], edges: [] },
      {
        width: 1440,
        height: 900,
        sceneRect: { x: 0, y: 82, width: 1440, height: 756 },
      },
      () => ({ width: 100, height: 24 }),
    );
    for (const entry of result.nodes) {
      expect(entry.labelRect).not.toBeNull();
      const plate = entry.labelRect;
      if (!plate) continue;
      expect(Math.abs(plate.x + plate.width / 2 - entry.x)).toBeLessThan(1);
      expect(plate.y).toBeGreaterThanOrEqual(entry.y + entry.radius + 8);
    }
  });

  it('orbits a grandchild around its immediate child and tethers owned work to that child', () => {
    const child = node('child:parent', 'running', root.id, 'codex');
    const grandchild = node('child:grandchild', 'running', child.id, null);
    const lane = node('cli:owned', 'running', child.id, 'codex');
    const result = layoutScene(
      { nodes: [root, child, grandchild, lane], edges: [] },
      {
        width: 1440,
        height: 900,
        sceneRect: { x: 0, y: 82, width: 1440, height: 756 },
      },
      () => ({ width: 106, height: 24 }),
    );
    const parentSphere = result.nodes.find(
      (entry) => entry.node.id === child.id,
    );
    const grandchildSphere = result.nodes.find(
      (entry) => entry.node.id === grandchild.id,
    );
    const laneSphere = result.nodes.find((entry) => entry.node.id === lane.id);
    expect(result.orbitCount).toBe(1);
    expect(
      Math.hypot(
        (grandchildSphere?.x ?? 0) - (parentSphere?.x ?? 0),
        (grandchildSphere?.y ?? 0) - (parentSphere?.y ?? 0),
      ),
    ).toBeCloseTo(91, 0);
    expect(result.tethers).toEqual(
      expect.arrayContaining([
        {
          fromId: lane.id,
          toId: child.id,
          fromX: laneSphere?.x,
          fromY: laneSphere?.y,
          toX: parentSphere?.x,
          toY: parentSphere?.y,
        },
        {
          orbitRadius: 91,
          fromId: grandchild.id,
          toId: child.id,
          fromX: grandchildSphere?.x,
          fromY: grandchildSphere?.y,
          toX: parentSphere?.x,
          toY: parentSphere?.y,
        },
      ]),
    );
    const plate = laneSphere?.labelRect;
    expect(plate).not.toBeNull();
    expect(
      Math.abs(
        (plate?.x ?? 0) + (plate?.width ?? 0) / 2 - (laneSphere?.x ?? 0),
      ),
    ).toBe((laneSphere?.radius ?? 0) + 26 + (plate?.width ?? 0) / 2);
  });

  it('always gives the root a plate in a crowded rect scene', () => {
    const result = layoutScene(
      {
        nodes: [
          root,
          ...Array.from({ length: 23 }, (_, i) => node(`cli:${i}`)),
        ],
        edges: [],
      },
      {
        width: 600,
        height: 600,
        sceneRect: { x: 0, y: 154, width: 600, height: 384 },
      },
      () => ({ width: 160, height: 44 }),
    );
    expect(result.nodes).toHaveLength(24);
    expect(result.nodes[0].labelRect).not.toBeNull();
  });

  it('keeps an unknown child display-only and preserves priority overflow in a bounded 24-node scene', () => {
    const child = node('child:unknown', 'unknown', root.id, null);
    const nodes = [
      root,
      child,
      ...Array.from({ length: 28 }, (_, i) =>
        node(`cli:${i}`, i < 24 ? 'completed' : 'failed'),
      ),
    ];
    const result = layoutScene(
      { nodes, edges: [] },
      {
        width: 900,
        height: 570,
        sceneRect: { x: 0, y: 154, width: 900, height: 354 },
      },
      () => ({ width: 90, height: 22 }),
      child.id,
    );
    expect(result.nodes).toHaveLength(24);
    expect(
      result.nodes.find((entry) => entry.node.id === child.id)?.label,
    ).toBe('unknown');
    expect(
      result.nodes.find((entry) => entry.node.id === root.id)?.labelRect,
    ).not.toBeNull();
    expect(
      result.nodes.find((entry) => entry.node.id === child.id)?.labelRect,
    ).not.toBeNull();
    expect(
      result.nodes.filter((entry) => entry.node.state === 'failed'),
    ).toHaveLength(4);
    expect(result.overflowCompleted).toBe(6);
    expect(result.overflowOther).toBe(0);
  });

  it('caps each label search independently of viewport area', () => {
    expect(SCENE_LABEL_CANDIDATE_LIMIT).toBe(292);
  });

  it.each([900, 1440, 1600])(
    'keeps dense root labels nearby with bounded search at %ipx',
    (width) => {
      const nodes = [
        root,
        ...Array.from({ length: 23 }, (_, i) => node(`cli:${i}`)),
      ];
      let calls = 0;
      const measured = (_id: string, _text: string) => {
        calls++;
        return { width: 72, height: 24 };
      };
      const result = layoutScene(
        { nodes, edges: [] },
        { width, height: 800 },
        measured,
      );
      const hero = result.nodes[0];
      expect(result.nodes).toHaveLength(24);
      expect(calls).toBe(24);
      expect(hero.labelRect).not.toBeNull();
      const plate = hero.labelRect;
      if (!plate) throw new Error('Missing root plate');
      expect(
        Math.hypot(
          plate.x + plate.width / 2 - hero.x,
          plate.y + plate.height / 2 - hero.y,
        ),
      ).toBeLessThan(300);
      for (const orb of result.nodes) {
        const dx = Math.max(plate.x - orb.x, 0, orb.x - plate.x - plate.width);
        const dy = Math.max(plate.y - orb.y, 0, orb.y - plate.y - plate.height);
        expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(
          orb.radius + (orb.kind === 'root' ? 32 : 12),
        );
      }
    },
  );

  it('caps visual nodes at 24 and counts hidden completed work', () => {
    const nodes = [
      root,
      ...Array.from({ length: 30 }, (_, i) =>
        node(`cli:${i}`, i < 26 ? 'completed' : 'failed'),
      ),
    ];
    const result = layoutScene(
      { nodes, edges: [] },
      { width: 1400, height: 900 },
      measure,
    );
    expect(result.nodes).toHaveLength(24);
    expect(
      result.nodes.filter((entry) => entry.node.state === 'failed'),
    ).toHaveLength(4);
    expect(result.overflowCompleted).toBe(7);
    expect(result.overflowOther).toBe(0);
    expect(result.overflowChip?.text).toBe('+7 completed');
  });

  it.each([460, 320])('keeps 24 sphere bodies clear at 600x%i', (height) => {
    const nodes = [
      root,
      ...Array.from({ length: 23 }, (_, i) => node(`cli:${i}`)),
    ];
    const result = layoutScene(
      { nodes, edges: [] },
      { width: 600, height },
      measure,
    );
    expect(result.nodes).toHaveLength(24);
    const hero = result.nodes[0];
    for (let i = 1; i < result.nodes.length; i++) {
      const current = result.nodes[i];
      expect(current.radius).toBeGreaterThanOrEqual(12);
      expect(
        Math.hypot(current.x - hero.x, current.y - hero.y),
      ).toBeGreaterThanOrEqual(hero.radius + 16 + 12 + current.radius);
      for (let j = i + 1; j < result.nodes.length; j++) {
        const other = result.nodes[j];
        expect(
          Math.hypot(current.x - other.x, current.y - other.y),
        ).toBeGreaterThanOrEqual(current.radius + other.radius);
      }
    }
  });

  it('names a child from its parent provider and limits ordinary plates in a dense scene', () => {
    const nodes = [
      root,
      node('cli:parent'),
      node('child:builder', 'running', 'cli:parent', null),
      ...Array.from({ length: 13 }, (_, i) => node(`cli:${i}`)),
      node('cli:need', 'awaiting input'),
      node('cli:fail', 'failed'),
    ];
    const result = layoutScene(
      { nodes, edges: [] },
      { width: 2200, height: 1400 },
      measure,
      'cli:12',
    );
    expect(
      result.nodes.find((entry) => entry.node.id === 'child:builder')?.label,
    ).toBe('Codex · builder');
    const ordinary = result.nodes.filter(
      (entry) =>
        entry.kind !== 'root' &&
        entry.node.id !== 'cli:12' &&
        entry.node.state !== 'awaiting input' &&
        entry.node.state !== 'failed',
    );
    expect(ordinary.filter((entry) => entry.labelRect)).toHaveLength(12);
    expect(
      result.nodes.find((entry) => entry.node.id === 'cli:need')?.labelRect,
    ).not.toBeNull();
  });

  it('keeps root, selected, awaiting and failed plates ahead of ordinary plates in a crowded scene', () => {
    const nodes = [
      root,
      ...Array.from({ length: 15 }, (_, i) => node(`cli:${i}`)),
      node('cli:failed', 'failed'),
      node('cli:awaiting', 'awaiting input'),
      node('cli:selected'),
    ];
    const result = layoutScene(
      { nodes, edges: [] },
      { width: 2200, height: 1400 },
      measure,
      'cli:selected',
    );
    for (const id of [root.id, 'cli:selected', 'cli:awaiting', 'cli:failed']) {
      expect(
        result.nodes.find((entry) => entry.node.id === id)?.labelRect,
      ).not.toBeNull();
    }
    expect(
      result.nodes.find((entry) => entry.node.id === 'cli:14')?.labelRect,
    ).toBeNull();
  });

  it('keeps every placed plate outside all sphere halos by at least 12 pixels', () => {
    const nodes = [
      root,
      ...Array.from({ length: 11 }, (_, i) => node(`cli:${i}`)),
    ];
    const result = layoutScene(
      { nodes, edges: [] },
      { width: 1500, height: 1000 },
      measure,
    );
    for (const { labelRect } of result.nodes) {
      if (!labelRect) continue;
      const rect: SceneRect = labelRect;
      for (const orb of result.nodes) {
        const dx = Math.max(rect.x - orb.x, 0, orb.x - rect.x - rect.width);
        const dy = Math.max(rect.y - orb.y, 0, orb.y - rect.y - rect.height);
        expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(
          orb.radius + (orb.kind === 'root' ? 32 : 12),
        );
      }
    }
    expect(measure).toHaveBeenCalledTimes(nodes.length);
  });

  it.each([1440, 600])(
    'keeps the root plate visible and all plates separate at %ipx with 24 nodes',
    (width) => {
      const nodes = [
        root,
        ...Array.from({ length: 23 }, (_, i) => node(`cli:${i}`)),
      ];
      const measured = jest.fn((id: string) => ({
        width: id === root.id ? 160 : 132,
        height: 44,
      }));
      const result = layoutScene(
        { nodes, edges: [] },
        { width, height: 600 },
        measured,
      );
      expect(result.nodes).toHaveLength(24);
      expect(
        result.nodes.find((entry) => entry.kind === 'root')?.labelRect,
      ).not.toBeNull();
      expect(measured.mock.calls.map(([id]) => id)).toEqual(
        expect.arrayContaining(nodes.map((entry) => entry.id)),
      );
      const plates = result.nodes.flatMap((entry) =>
        entry.labelRect ? [entry.labelRect] : [],
      );
      for (let i = 0; i < plates.length; i++) {
        for (let j = i + 1; j < plates.length; j++) {
          const a = plates[i];
          const b = plates[j];
          expect(
            a.x + a.width <= b.x ||
              b.x + b.width <= a.x ||
              a.y + a.height <= b.y ||
              b.y + b.height <= a.y,
          ).toBe(true);
        }
      }
    },
  );
});
const states: CommandWorkNode['state'][] = [
  'idle',
  'unknown',
  'queued',
  'starting',
  'running',
  'awaiting input',
  'completed',
  'failed',
  'cancelled',
];
function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function projected(total: number) {
  const list = [root];
  const tops = Math.round((total - 1) * 0.6),
    owners = Math.min(3, Math.floor(tops / 3));
  const seed: CommandWorkNode['state'][] = [
    'completed',
    'running',
    'awaiting input',
    'failed',
    'running',
    'queued',
    'completed',
    'running',
    'unknown',
    'idle',
    'starting',
    'cancelled',
  ];
  for (let i = 0; i < tops; i++) {
    const child = i < owners;
    list.push({
      ...node(
        'n' + (1000 + (hash('t' + i) % 9000)) + '-' + i,
        child && i < 2 ? 'unknown' : seed[i % seed.length],
      ),
      kind: child ? 'child' : 'agent',
    });
  }
  for (let i = 0; list.length < total; i++)
    list.push(
      node(
        'n' + (2000 + (hash('o' + i) % 9000)) + '-' + (tops + i),
        seed[(i + 3) % seed.length],
        list[1 + (i % (owners || 1))].id,
      ),
    );
  return list;
}
function tree(parent: (i: number) => number, count = 23) {
  return [
    root,
    ...Array.from({ length: count }, (_, i) =>
      node('x' + i, 'running', i ? 'x' + parent(i) : root.id),
    ),
  ];
}
function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function randomTree(rnd: () => number, n: number, t: number) {
  const list = [root];
  for (let i = 1; i < n; i++) {
    const sh = t % 5;
    const pi =
      i === 1 || sh === 0
        ? 0
        : sh === 1
          ? i - 1
          : sh === 2
            ? Math.floor((i - 1) / 2)
            : sh === 3
              ? Math.floor(rnd() * i)
              : Math.max(0, i - 1 - Math.floor(rnd() * 3));
    list.push(
      node(
        'r' + t + '-' + i,
        states[Math.floor(rnd() * states.length)],
        list[pi].id,
      ),
    );
  }
  return list;
}
function gap(x: number, y: number, r: SceneRect) {
  return Math.hypot(
    Math.max(r.x - x, 0, x - r.x - r.width),
    Math.max(r.y - y, 0, y - r.y - r.height),
  );
}
const separated = (a: SceneRect, b: SceneRect) =>
  a.x + a.width + 12 <= b.x ||
  b.x + b.width + 12 <= a.x ||
  a.y + a.height + 12 <= b.y ||
  b.y + b.height + 12 <= a.y;
function checkGeometry(layout: SceneLayout, rect: SceneRect) {
  const reserve = rootReserve(rect);
  const plates: SceneRect[] = [];
  const violations: string[] = [];
  for (const [i, p] of layout.nodes.entries()) {
    const f = footprintOf(p);
    if (
      !Number.isInteger(p.x) ||
      !Number.isInteger(p.y) ||
      p.x - f < rect.x ||
      p.x + f > rect.x + rect.width ||
      p.y - f < rect.y ||
      p.y + f > rect.y + rect.height
    )
      violations.push('bounds ' + p.node.id);
    if (reserve && gap(p.x, p.y, reserve) < interactionExtentOf(p) + 2)
      violations.push('reserve ' + p.node.id);
    for (const q of layout.nodes.slice(0, i))
      if (Math.hypot(p.x - q.x, p.y - q.y) < minDistance(p, q) - 0.5)
        violations.push(p.node.id + ' vs ' + q.node.id);
    const r = p.labelRect;
    if (!r) continue;
    if (
      !Object.values(r).every(Number.isInteger) ||
      r.x < rect.x ||
      r.y < rect.y ||
      r.x + r.width > rect.x + rect.width ||
      r.y + r.height > rect.y + rect.height ||
      plates.some((b) => !separated(r, b)) ||
      layout.nodes.some(
        (q) =>
          gap(q.x, q.y, r) <
          Math.max(footprintOf(q) + 4, interactionExtentOf(q) + 2),
      )
    )
      violations.push('plate ' + p.node.id);
    plates.push(r);
  }
  expect(violations).toEqual([]);
}
const small = { x: 0, y: 0, width: 640, height: 400 };
const sizes = [
  small,
  { ...small, width: 1280, height: 610 },
  { ...small, width: 480, height: 300 },
];
const fullPlate = () => ({ width: 195.6, height: 59.8 });
// Independent reference for valid trees. Add each full path as a set in rank order.
function expectedIds(nodes: CommandWorkNode[], selected: string | null) {
  const ids = new Set([root.id]);
  const ranked = [
    ...nodes.filter((n) => n.id === selected),
    ...nodes.filter(
      (n) => n.state === 'awaiting input' || n.state === 'failed',
    ),
    ...nodes.filter((n) => n.state !== 'completed'),
    ...nodes.filter((n) => n.state === 'completed'),
  ];
  for (const n of ranked) {
    if (ids.has(n.id)) continue;
    const path = new Set(ids);
    let current: CommandWorkNode | undefined = n;
    while (current && !path.has(current.id)) {
      path.add(current.id);
      const parent: string | null = current.parentId;
      current = nodes.find((item) => item.id === parent);
    }
    if (path.size <= 24) path.forEach((id) => ids.add(id));
  }
  return nodes.filter((n) => ids.has(n.id)).map((n) => n.id);
}
function accounting(
  nodes: CommandWorkNode[],
  sceneRect: SceneRect,
  selected: string | null = null,
) {
  const { admitted, excluded } = admit(nodes, selected);
  const result = layoutScene(
    { nodes, edges: [] },
    { ...sceneRect, sceneRect },
    fullPlate,
    selected,
  );
  const unplaced = result.unplaced ?? [];
  if (sceneRect.width >= 640) {
    expect(unplaced).toEqual([]);
    expect(result.nodes[0].labelRect).toMatchObject({ width: 196, height: 60 });
  }
  expect(admitted).toHaveLength(Math.min(24, nodes.length));
  expect(admitted.map((n) => n.id)).toEqual(expectedIds(nodes, selected));
  expect([...result.nodes.map((p) => p.node.id), ...unplaced].sort()).toEqual(
    admitted.map((n) => n.id).sort(),
  );
  expect(result.overflowCompleted + result.overflowOther).toBe(
    excluded.length + unplaced.length,
  );
  checkGeometry(result, sceneRect);
  return result;
}
describe('admission and footprint packing', () => {
  it('requires ancestors, skips cycles and orphans, and ranks selected, urgent, ordinary and completed in stable order', () => {
    const list = [
      root,
      node('done', 'completed'),
      node('owner', 'completed'),
      node('first'),
      node('second'),
      node('failed', 'failed'),
      node('waiting', 'awaiting input'),
      node('selected', 'completed', 'owner'),
      node('orphan', 'failed', 'absent'),
      node('cyclic', 'failed', 'cyclic'),
    ];
    expect(admit(list, 'selected', 6).admitted.map((n) => n.id)).toEqual([
      root.id,
      'owner',
      'first',
      'failed',
      'waiting',
      'selected',
    ]);
    expect(admit(list, 'selected', 2).admitted.map((n) => n.id)).toEqual([
      root.id,
      'failed',
    ]);
  });
  const fixtures: [string, CommandWorkNode[]][] = [
    ...[1, 8, 13, 17, 25].map((n): [string, CommandWorkNode[]] => [
      n + ' projected',
      projected(n),
    ]),
    [
      '7 owned siblings + 6 peers',
      [
        root,
        node('child:own'),
        ...Array.from({ length: 7 }, (_, i) =>
          node('o' + i, 'running', 'child:own'),
        ),
        ...Array.from({ length: 6 }, (_, i) => node('s' + i)),
      ],
    ],
    [
      'nested owner',
      [
        root,
        node('child:a'),
        node('child:b', 'running', 'child:a'),
        node('c', 'running', 'child:b'),
        node('d', 'running', 'child:b'),
        node('e', 'running', 'child:a'),
        node('f'),
      ],
    ],
    ['23-node chain', tree((i) => i - 1, 22)],
    ['23 delegates in a chain', tree((i) => i - 1)],
    ['x0 owns x1..x22', tree(() => 0)],
    ['binary tree', tree((i) => Math.floor((i - 1) / 2))],
  ];
  it.each(fixtures)('%s has no missing ids or collisions', (_, list) => {
    for (const rect of sizes) accounting(list, rect);
  });
  it('reports the small-scene overflow and keeps packed tethers straight', () => {
    const result = accounting(
      tree(() => 0),
      sizes[2],
    );
    expect(result.unplaced?.length).toBeGreaterThan(0);
    expect(result.tethers?.every((t) => t.orbitRadius === undefined)).toBe(
      true,
    );
  });
  const rnd = mulberry32(20261212);
  // Preserve the prototype's RNG sequence for both supported sizes before adding 480x300.
  for (const group of [sizes.slice(0, 2), sizes.slice(2)])
    for (const over of [false, true])
      for (const rect of group) {
        const trees = Array.from({ length: over ? 60 : 200 }, (_, i) => {
          const nodes = randomTree(
            rnd,
            over ? 25 + Math.floor(rnd() * 16) : 3 + Math.floor(rnd() * 22),
            i,
          );
          const selected = over
            ? nodes[1 + Math.floor(rnd() * (nodes.length - 1))]
            : null;
          return { nodes, selected };
        });
        it(
          trees.length + ' seeded trees at ' + rect.width + 'x' + rect.height,
          () => {
            for (const { nodes, selected } of trees) {
              accounting(nodes, rect, selected?.id);
              if (selected) {
                let depth = 0,
                  parent: CommandWorkNode | undefined = selected;
                while (parent?.parentId) {
                  depth++;
                  const id: string = parent.parentId;
                  parent = nodes.find((n) => n.id === id);
                }
                expect(
                  admit(nodes, selected.id).admitted.includes(selected),
                ).toBe(depth <= 23);
              }
            }
          },
          60000,
        );
      }
});

describe('rounded plate slots', () => {
  it('640x400, 25 projected: every priority node without a plate slot has labelRect === null', () => {
    const list = projected(25).map((n) =>
      n === root ? n : { ...n, state: 'failed' as const },
    );
    const result = accounting(list, small);
    const hidden = result.nodes.filter((p) => !p.labelRect);
    expect(hidden.length).toBeGreaterThan(0);
    for (const p of hidden) expect(p.labelRect).toBeNull();
  });
  it('12 failed delegates at 640x400: priority plates compact (44 px) or labelRect null; zero compact ordinary plates', () => {
    const nodes = [
      root,
      ...Array.from({ length: 12 }, (_, i) => node('f' + i, 'failed')),
    ];
    const result = accounting(nodes, small);
    expect(result.nodes.some((p) => p.compact)).toBe(true);
    const mixed = accounting([...nodes, node('ordinary')], small);
    expect(mixed.nodes.find((p) => p.node.id === 'ordinary')?.compact).toBe(
      false,
    );
    for (const p of result.nodes) {
      if (p.compact) {
        expect(p.node.state).toBe('failed');
        expect(p.labelRect).toMatchObject({ width: 44, height: 44 });
      } else if (!p.labelRect) expect(p.labelRect).toBeNull();
      else expect(p.labelRect.width).toBe(196);
    }
  });
  it('17 nodes on 640x400: final rounded rectangles of n4758-9 vs n6377-8 do not overlap', () => {
    const result = layoutScene(
      { nodes: projected(17), edges: [] },
      { ...small, sceneRect: small },
      (id) => ({ width: id === root.id ? 196 : 90.4, height: 43.6 }),
      'n4758-9',
      'n6377-8',
    );
    checkGeometry(result, small);
    const [a, b] = ['n4758-9', 'n6377-8'].map(
      (id) => result.nodes.find((p) => p.node.id === id)?.labelRect,
    );
    expect(a && b && separated(a, b)).toBe(true);
  });
  it('exempts pinned and every failed plate from the ordinary cap', () => {
    const nodes = [
      root,
      ...Array.from({ length: 13 }, (_, i) => node('f' + i, 'failed')),
      node('pin', 'completed'),
      ...Array.from({ length: 9 }, (_, i) => node('other' + i)),
    ];
    const result = layoutScene(
      { nodes, edges: [] },
      { width: 3000, height: 1800 },
      fullPlate,
      null,
      'pin',
    );
    expect(result.nodes.filter((p) => p.labelRect)).toHaveLength(24);
  });
});
