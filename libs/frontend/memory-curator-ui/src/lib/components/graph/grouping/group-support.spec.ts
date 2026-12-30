import { collapseGroups, bubbleIdOf } from './collapse-groups';
import { assignGroupColors, hashId } from './group-color';
import { groupSeedPositions } from './group-layout';
import { groupNodesByField } from './group-by-field';
import {
  MAX_GROUPS,
  type GroupAssignment,
  type NodeGroup,
  type GroupEdge,
} from './group.types';
import { makeEdge, makeNode } from './grouping.fixtures';
import { detectMarkers, NEAR_DUPLICATE_MIN_WEIGHT } from './insight-markers';

function group(id: string, nodeIds: string[], other = false): NodeGroup {
  return { id, label: id, count: nodeIds.length, nodeIds, other };
}

function assignment(groups: NodeGroup[]): GroupAssignment {
  const byNode = new Map<string, string>();
  for (const g of groups) for (const id of g.nodeIds) byNode.set(id, g.id);
  return { key: 'subject', groups, byNode, loaded: byNode.size };
}

describe('assignGroupColors', () => {
  it('gives each named group its own slot and Other the last slot', () => {
    const groups = [
      ...Array.from({ length: 7 }, (_, i) => group(`g${i}`, [`n${i}`])),
      group('other', ['o'], true),
    ];
    const slots = assignGroupColors(groups);
    const named = groups.filter((g) => !g.other).map((g) => slots.get(g.id));
    expect(new Set(named).size).toBe(7);
    expect(Math.max(...(named as number[]))).toBeLessThan(MAX_GROUPS - 1);
    expect(slots.get('other')).toBe(MAX_GROUPS - 1);
  });

  it('does not repaint a group when an unrelated group is added or removed', () => {
    const base = [group('topic:a', ['a']), group('topic:b', ['b'])];
    const before = assignGroupColors(base);
    const after = assignGroupColors([...base, group('topic:c', ['c'])]);
    const aHash = hashId('topic:a') % 7;
    const bHash = hashId('topic:b') % 7;
    if (aHash !== bHash) {
      expect(after.get('topic:a')).toBe(before.get('topic:a'));
      expect(after.get('topic:b')).toBe(before.get('topic:b'));
    }
    expect(before.get('topic:a')).not.toBe(before.get('topic:b'));
  });

  it('is independent of the order of the groups', () => {
    const groups = Array.from({ length: 5 }, (_, i) =>
      group(`g${i}`, [`n${i}`]),
    );
    const forward = assignGroupColors(groups);
    const backward = assignGroupColors([...groups].reverse());
    expect([...forward].sort()).toEqual([...backward].sort());
  });
});

describe('groupSeedPositions', () => {
  const assigned = groupNodesByField(
    [
      ...Array.from({ length: 9 }, (_, i) =>
        makeNode(`a${i}`, { subject: 'alpha' }),
      ),
      ...Array.from({ length: 4 }, (_, i) =>
        makeNode(`b${i}`, { subject: 'beta' }),
      ),
      makeNode('c0', { subject: 'gamma' }),
    ],
    'subject',
  );

  it('places every node and repeats exactly', () => {
    const first = groupSeedPositions(assigned);
    expect(first.size).toBe(14);
    expect([...groupSeedPositions(assigned)]).toEqual([...first]);
    expect(
      [...first.values()].every(
        (p) => Number.isFinite(p.x) && Number.isFinite(p.y),
      ),
    ).toBe(true);
  });

  it('keeps the groups apart: the centre of one group is outside the others', () => {
    const seeds = groupSeedPositions(assigned);
    const centre = (ids: readonly string[]) => {
      const points = ids.map(
        (id) => seeds.get(id) ?? { x: Number.NaN, y: Number.NaN },
      );
      return {
        x: points.reduce((s, p) => s + p.x, 0) / points.length,
        y: points.reduce((s, p) => s + p.y, 0) / points.length,
      };
    };
    const [a, b] = assigned.groups;
    const ca = centre(a.nodeIds);
    const cb = centre(b.nodeIds);
    const distance = Math.hypot(ca.x - cb.x, ca.y - cb.y);
    expect(distance).toBeGreaterThan(Math.sqrt(a.count) + Math.sqrt(b.count));
  });

  it('handles a single group and no groups', () => {
    expect(groupSeedPositions(assignment([])).size).toBe(0);
    const one = groupSeedPositions(assignment([group('only', ['a', 'b'])]));
    expect(one.size).toBe(2);
  });
});

describe('collapseGroups', () => {
  const groups = [
    group('g1', ['a', 'b']),
    group('g2', ['c', 'd', 'e']),
    group('g3', ['f']),
  ];
  const view = assignment(groups);
  const edges = [
    makeEdge('a', 'b'),
    makeEdge('a', 'c'),
    makeEdge('b', 'd'),
    makeEdge('c', 'd'),
    makeEdge('e', 'f'),
  ];

  it('makes one bubble per group with the area proportional to the count', () => {
    const result = collapseGroups(view, edges, null);
    expect(result.bubbles.map((b) => [b.id, b.count])).toEqual([
      [bubbleIdOf('g1'), 2],
      [bubbleIdOf('g2'), 3],
      [bubbleIdOf('g3'), 1],
    ]);
    const [b1, b2] = result.bubbles;
    expect(b2.radius ** 2 / b1.radius ** 2).toBeCloseTo(3 / 2);
    expect(result.visibleNodeIds).toEqual([]);
  });

  it('counts links between bubbles and drops links inside one bubble', () => {
    const result = collapseGroups(view, edges, null);
    expect(result.edges.map((e) => [e.source, e.target, e.count])).toEqual([
      [bubbleIdOf('g1'), bubbleIdOf('g2'), 2],
      [bubbleIdOf('g2'), bubbleIdOf('g3'), 1],
    ]);
  });

  it('keeps the kind of merged links when it is one kind, in any order', () => {
    const between = (...kinds: GroupEdge['kind'][]) =>
      collapseGroups(
        view,
        kinds.map((kind) => makeEdge('a', 'c', kind)),
        null,
      ).edges.map((edge) => edge.kind);
    expect(between('session', 'session')).toEqual(['session']);
    expect(between('semantic', 'semantic')).toEqual(['semantic']);
    expect(between('semantic', 'session', 'session')).toEqual(['mixed']);
    expect(between('session', 'session', 'semantic')).toEqual(['mixed']);
  });

  it('opens one group: its memories are visible and link to the other bubbles', () => {
    const result = collapseGroups(view, edges, 'g1');
    expect(result.visibleNodeIds).toEqual(['a', 'b']);
    expect(result.bubbles.map((b) => b.groupId)).toEqual(['g2', 'g3']);
    const keys = result.edges.map((e) => `${e.source}>${e.target}:${e.count}`);
    expect(keys).toContain(`a>${bubbleIdOf('g2')}:1`);
    expect(keys).toContain(`b>${bubbleIdOf('g2')}:1`);
    expect(keys).toContain(`${bubbleIdOf('g2')}>${bubbleIdOf('g3')}:1`);
    expect(result.edges).toHaveLength(3);
    expect(result.memberEdges).toEqual([edges[0]]);
  });

  it('skips edges whose ends are not grouped', () => {
    const result = collapseGroups(view, [makeEdge('a', 'unknown')], null);
    expect(result.edges).toEqual([]);
  });
});

describe('detectMarkers', () => {
  const now = Date.UTC(2026, 5, 1);
  const day = 86_400_000;
  const nodes = [
    { id: 'a', hits: 3, lastUsedAt: now },
    { id: 'b', hits: 0, lastUsedAt: now - 10 * day },
    { id: 'c', hits: 0, lastUsedAt: now - 200 * day },
    { id: 'd', hits: 2, lastUsedAt: now - 200 * day },
    { id: 'e', hits: 0, lastUsedAt: now - 95 * day },
  ];
  const edges = [
    makeEdge('a', 'b', 'semantic', NEAR_DUPLICATE_MIN_WEIGHT),
    makeEdge('b', 'c', 'semantic', 0.9),
  ];

  it('marks near duplicates, memories without links and old unused memories', () => {
    const result = detectMarkers(nodes, edges, {
      semanticAvailable: true,
      now,
    });
    expect(result.byNode.get('a')).toEqual(['near-duplicate']);
    expect(result.byNode.get('b')).toEqual(['near-duplicate']);
    expect(result.byNode.get('c')).toEqual(['old']);
    expect(result.byNode.get('d')).toEqual(['isolated']);
    expect(result.byNode.get('e')).toEqual(['isolated', 'old']);
    expect(result.counts).toEqual({ 'near-duplicate': 2, isolated: 2, old: 2 });
  });

  it('knows no near duplicate without similarity data, and no 0.9 link counts', () => {
    const result = detectMarkers(nodes, edges, {
      semanticAvailable: false,
      now,
    });
    expect(result.counts['near-duplicate']).toBe(0);
    expect(
      detectMarkers(nodes, [makeEdge('a', 'b', 'semantic', 0.94)], {
        semanticAvailable: true,
        now,
      }).counts['near-duplicate'],
    ).toBe(0);
  });

  it('ignores the weight of subject and session links for duplicates', () => {
    const result = detectMarkers(nodes, [makeEdge('a', 'b', 'subject', 1)], {
      semanticAvailable: true,
      now,
    });
    expect(result.counts['near-duplicate']).toBe(0);
    expect(result.byNode.has('a')).toBe(false);
  });

  it('does not use any marker named contradiction', () => {
    const kinds = new Set(
      [
        ...detectMarkers(nodes, edges, {
          semanticAvailable: true,
          now,
        }).byNode.values(),
      ].flat(),
    );
    expect(
      [...kinds].every((kind) =>
        ['near-duplicate', 'isolated', 'old'].includes(kind),
      ),
    ).toBe(true);
  });
});
