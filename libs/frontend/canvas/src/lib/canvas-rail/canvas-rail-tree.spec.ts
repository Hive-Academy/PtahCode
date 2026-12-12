import type { CompactRailState } from '@ptah-extension/chat-ui';
import { railGroupFor } from './canvas-rail-grouping.util';
import {
  resolveRailParents,
  type RailParentResolution,
  type RailTabFacts,
} from './canvas-rail-parent-resolver';
import {
  buildRailTree,
  nextRailStatusMatch,
  RAIL_GROUPS,
  RAIL_STATE_RANK,
  railMoveBounds,
  railNeighbourAfterRemoval,
  railRelationshipTotal,
  railStateCounts,
  railTreeMove,
  railVisibleOrder,
  sameRailTree,
  summarizeRailRoot,
  type RailTreeInput,
} from './canvas-rail-tree';

function tilesFor(ids: readonly string[]) {
  return ids.map((tabId, order) => ({ tabId, order }));
}

function parentMap(links: Readonly<Record<string, string>>): ReadonlyMap<string, RailParentResolution> {
  return new Map(Object.entries(links).map(([id, rootTabId]) => [id, {
    kind: 'child', rootTabId, step: 'tab-id',
    ids: { parentTabId: rootTabId, parentSessionId: null, organizationParentId: null },
  }]));
}

function statesFor(states: Readonly<Record<string, CompactRailState>>) {
  return new Map(Object.entries(states));
}

function treeFor(
  ids: readonly string[],
  links: Readonly<Record<string, string>>,
  states: Readonly<Record<string, CompactRailState>> = {},
) {
  return buildRailTree({
    tiles: tilesFor(ids), parents: parentMap(links), states: statesFor(states), sort: 'manual', activity: () => undefined,
  });
}

describe('buildRailTree', () => {
  it('includes every tile once and filters visible order by both fold levels', () => {
    const tree = treeFor(['P', 'C', 'Q', 'X'], { C: 'P', X: 'Q' }, { Q: 'done', X: 'done' });
    expect(tree.completeOrder).toEqual(['P', 'C', 'Q', 'X']);
    expect([...tree.rootOf]).toEqual([['C', 'P'], ['X', 'Q']]);
    expect([...tree.groupOf]).toEqual([['P', 'waiting'], ['C', 'waiting'], ['Q', 'finished'], ['X', 'finished']]);
    expect(tree.groups.map(group => group.size)).toEqual([2, 2]);
    expect(railVisibleOrder(tree, key => key === 'waiting', () => false, false)).toEqual(['P']);
    expect(railVisibleOrder(tree, () => true, id => id === 'Q', false)).toEqual(['P', 'Q', 'X']);
    expect(railVisibleOrder(tree, () => false, () => false, false)).toEqual([]);
    expect(railVisibleOrder(tree, () => false, () => false, true)).toBe(tree.completeOrder);
  });

  it('keeps fixed group order, labels and legacy placement for leaves', () => {
    const states = statesFor({ n: 'needs', e: 'error', r: 'running', b: 'background', d: 'done' });
    const tiles = tilesFor(['d', 'i', 'n', 'b', 'e', 'r']);
    const tree = buildRailTree({ tiles, parents: new Map(), states, sort: 'manual', activity: () => undefined });
    expect(RAIL_STATE_RANK).toEqual({ needs: 1, error: 1, running: 2, background: 3, idle: 4, done: 5 });
    expect(tree.groups.map(({ key, label }) => ({ key, label }))).toEqual(RAIL_GROUPS);
    expect(tree.groups.map(group => group.label))
      .toEqual(['Running', 'Background work', 'Waiting / Needs input / Error / Idle', 'Finished']);
    expect(tree.completeOrder).toEqual(['r', 'b', 'i', 'n', 'e', 'd']);
    for (const tile of tiles) expect(tree.groupOf.get(tile.tabId)).toBe(railGroupFor(states.get(tile.tabId)));
    for (const group of tree.groups) {
      for (const root of group.roots) {
        expect(root.children).toEqual([]);
        expect(summarizeRailRoot(root, states, () => false)).toBeNull();
      }
    }
  });

  it('places a tree by its highest-ranked member and counts all tiles by their own states', () => {
    const ids = ['done-parent', 'live-child', 'live-parent', 'needs-child', 'idle'];
    const states = { 'done-parent': 'done', 'live-child': 'running', 'live-parent': 'running', 'needs-child': 'needs' } as const;
    const tree = treeFor(ids, { 'live-child': 'done-parent', 'needs-child': 'live-parent' }, states);
    expect(tree.groups.map(({ key, size }) => [key, size])).toEqual([['running', 2], ['waiting', 3]]);
    expect(tree.groupOf.get('done-parent')).toBe('running');
    expect(tree.groupOf.get('live-parent')).toBe('waiting');
    expect(tree.groupOf.get('live-child')).toBe('running');
    expect(railStateCounts(tilesFor(ids), statesFor(states)))
      .toEqual({ done: 1, running: 2, needs: 1, idle: 1, error: 0, background: 0 });
    expect(railVisibleOrder(tree, () => true, () => false, false)).toEqual(['done-parent', 'live-parent', 'idle']);
  });

  it('sorts by newest member in Recent, ties live activity by stored order and preserves Manual slots', () => {
    const tiles = tilesFor(['P', 'Q', 'R', 'p1', 'p2', 'p3', 'p4', 'p5', 'q1', 'r1', 'A', 'B', 'b1']);
    const times = new Map([
      ['P', 1], ['Q', 90], ['R', 999], ['p1', 2], ['p2', 3], ['p3', 8], ['p4', 8], ['p5', 12],
      ['q1', 9999], ['A', 80], ['B', 1], ['b1', 100],
    ]);
    const activity = jest.fn((id: string) => times.get(id));
    const input: RailTreeInput<(typeof tiles)[number]> = {
      tiles: [...tiles].reverse(),
      parents: parentMap({ p1: 'P', p2: 'P', p3: 'P', p4: 'P', p5: 'P', q1: 'Q', r1: 'R', b1: 'B' }),
      states: statesFor({ p1: 'running', p2: 'running', q1: 'running', r1: 'running', R: 'error', A: 'error', B: 'error' }),
      activity,
      sort: 'recent',
    };
    expect(buildRailTree(input).completeOrder)
      .toEqual(['P', 'p1', 'p2', 'p5', 'p3', 'p4', 'Q', 'q1', 'R', 'r1', 'B', 'b1', 'A']);
    expect(activity).toHaveBeenCalledTimes(tiles.length - 4);
    activity.mockClear();
    expect(buildRailTree({ ...input, sort: 'manual' }).completeOrder)
      .toEqual(['P', 'p1', 'p2', 'p3', 'p4', 'p5', 'Q', 'q1', 'R', 'r1', 'A', 'B', 'b1']);
    expect(activity).not.toHaveBeenCalled();
  });

  it('builds 50 tiles with orphans and two handoff chains and compares structure and tile references', () => {
    const rootIds = Array.from({ length: 10 }, (_, i) => `r${i}`);
    const childIds = (id: string) => Array.from({ length: 4 }, (_, i) => `${id}/${i}`);
    const tiles = tilesFor([...rootIds, ...rootIds.flatMap(childIds)]);
    const tabFacts = new Map<string, RailTabFacts>();
    const baseFacts: RailTabFacts = {
      sessionId: null, lastActivityAt: undefined, parentTabId: null, parentSessionId: null,
      handoffFrom: [], status: 'loaded', hasQueuedInput: false, hasBackgroundWork: false,
    };
    for (const [i, id] of rootIds.entries()) {
      tabFacts.set(id, {
        ...baseFacts, sessionId: `sdk-${id}`,
        parentTabId: i === 8 || i === 9 ? `missing-${id}` : null,
        handoffFrom: i < 2 ? [
          { tabId: `previous-${id}`, aliasId: null, sessionId: null },
          { tabId: `old-${id}`, aliasId: null, sessionId: null },
        ] : [],
      });
      for (const childId of childIds(id)) {
        tabFacts.set(childId, { ...baseFacts, parentTabId: i < 2 ? `old-${id}` : id });
      }
    }
    const parents = resolveRailParents({ tiles, facts: tabFacts, organizationParent: () => null });
    expect(parents.get('r8')).toMatchObject({ kind: 'orphan' });
    expect(parents.get('r9')).toMatchObject({ kind: 'orphan' });
    expect(parents.get('r0/0')).toMatchObject({ kind: 'child', step: 'handoff', rootTabId: 'r0' });
    expect(parents.get('r1/0')).toMatchObject({ kind: 'child', step: 'handoff', rootTabId: 'r1' });
    const states = statesFor({ 'r0/0': 'needs', 'r1/0': 'running', 'r2/0': 'background' });
    const input = { tiles, parents, states, sort: 'manual', activity: () => undefined } as const;
    const before = buildRailTree(input);
    const expectedRoots = ['r1', 'r2', 'r0', ...rootIds.slice(3)];
    expect(before.completeOrder).toEqual(expectedRoots.flatMap(id => [id, ...childIds(id)]));
    expect(new Set(before.completeOrder).size).toBe(50);
    expect(before.groups.map(group => [group.key, group.size]))
      .toEqual([['running', 5], ['background', 5], ['waiting', 40]]);

    const stateUpdate = new Map(states).set('r0/0', 'error');
    expect(sameRailTree(before, buildRailTree({ ...input, states: stateUpdate }))).toBe(true);
    expect(railStateCounts(tiles, stateUpdate)).toMatchObject({ needs: 0, error: 1, idle: 47 });
    expect(sameRailTree(before, buildRailTree({ ...input, states: new Map(states).set('r0/0', 'running') }))).toBe(false);
    const replacement = tiles.map(tile => tile.tabId === 'r0/0' ? { ...tile } : tile);
    const replaced = buildRailTree({ ...input, tiles: replacement });
    expect(replaced.shapeKey).toBe(before.shapeKey);
    expect(sameRailTree(before, replaced)).toBe(false);
  });

  it('changes the shape key when a tile nests without changing the linear order', () => {
    const flat = treeFor(['P', 'C'], {});
    const nested = treeFor(['P', 'C'], { C: 'P' });
    expect(flat.completeOrder).toEqual(nested.completeOrder);
    expect(flat.shapeKey).not.toBe(nested.shapeKey);
  });
});

describe('rail summaries and totals', () => {
  it('rolls up only child tiles in rank order and counts each child needing attention once', () => {
    const tiles = tilesFor(['parent', 'done', 'err', 'needs', 'live', 'other-needs']);
    const [tile, ...children] = tiles;
    const states = statesFor({ parent: 'background', done: 'done', err: 'error', needs: 'needs', live: 'running', 'other-needs': 'needs' });
    expect(summarizeRailRoot({ tile, children }, states, id => id === 'err' || id === 'live')).toEqual({
      boardCount: 5,
      rollup: [
        { state: 'needs', count: 2 }, { state: 'error', count: 1 },
        { state: 'running', count: 1 }, { state: 'done', count: 1 },
      ],
      attentionChildren: 4,
    });
  });

  it('counts duplicate SDK children by identity for totals and by tile for the board summary', () => {
    const boardChildren = [
      { tabId: 'c1', sessionId: 'shared', running: false },
      { tabId: 'c2', sessionId: 'shared', running: true },
      { tabId: 'draft', sessionId: null, running: false },
      { tabId: 'bound', sessionId: 'bound-sdk', running: false },
    ];
    const known = [
      { sessionId: 'shared', running: false },
      { sessionId: 'bound-sdk', running: true },
      { sessionId: 'off', running: false },
      { sessionId: 'off', running: true },
      { sessionId: 'adopted', running: true },
    ];
    const reassigned = new Set(['adopted']);
    expect(railRelationshipTotal({ boardChildren, known, reassigned })).toEqual({ total: 4, running: 3, offBoard: 1 });
    const [tile, ...children] = tilesFor(['parent', ...boardChildren.map(child => child.tabId)]);
    expect(summarizeRailRoot({ tile, children }, new Map(), () => false)?.boardCount).toBe(4);
    expect(railRelationshipTotal({ boardChildren, known: known.slice(0, 2), reassigned }))
      .toEqual({ total: 3, running: 2, offBoard: 0 });
    expect(railRelationshipTotal({ boardChildren: [], known, reassigned })).toEqual({ total: 3, running: 2, offBoard: 3 });
    expect(railRelationshipTotal({ boardChildren: [], known: [], reassigned })).toEqual({ total: 0, running: 0, offBoard: 0 });
  });
});

describe('rail navigation and moves', () => {
  const stored = ['P', 'X', 'p1', 'Q', 'q1', 'p2'];
  const tree = treeFor(stored, { p1: 'P', p2: 'P', q1: 'Q' }, { X: 'done' });

  it('moves roots and children by swapping only their stored slots and returns the sibling position', () => {
    expect(railTreeMove(stored, tree, 'P', 1))
      .toEqual({ ids: ['Q', 'X', 'p1', 'P', 'q1', 'p2'], position: 2, siblingCount: 2 });
    expect(railTreeMove(stored, tree, 'p2', -1))
      .toEqual({ ids: ['P', 'X', 'p2', 'Q', 'q1', 'p1'], position: 1, siblingCount: 2 });
    expect(stored).toEqual(['P', 'X', 'p1', 'Q', 'q1', 'p2']);
  });

  it('reports boundaries in the correct scope and rejects unknown or missing stored siblings', () => {
    expect(railMoveBounds(tree, 'P')).toEqual({ scope: 'group', canMoveUp: false, canMoveDown: true });
    expect(railMoveBounds(tree, 'p2')).toEqual({ scope: 'parent', canMoveUp: true, canMoveDown: false });
    expect(railMoveBounds(tree, 'q1')).toEqual({ scope: 'parent', canMoveUp: false, canMoveDown: false });
    expect(railMoveBounds(tree, 'missing')).toBeNull();
    expect(railTreeMove(stored, tree, 'missing', 1)).toBeNull();
    expect(railTreeMove(stored, tree, 'Q', 1)).toBeNull();
    expect(railTreeMove(stored, tree, 'p1', -1)).toBeNull();
    expect(railTreeMove(['P'], tree, 'P', 1)).toBeNull();
  });

  it('jumps through the complete order, finds folded children, and wraps', () => {
    const states = statesFor({ p2: 'needs', q1: 'needs', X: 'done' });
    expect(railVisibleOrder(tree, () => true, () => false, false)).not.toContain('p2');
    expect(nextRailStatusMatch(tree, states, null, 'needs')).toBe('p2');
    expect(nextRailStatusMatch(tree, states, 'p2', 'needs')).toBe('q1');
    expect(nextRailStatusMatch(tree, states, 'q1', 'needs')).toBe('p2');
    expect(nextRailStatusMatch(tree, states, 'X', 'done')).toBe('X');
    expect(nextRailStatusMatch(tree, states, 'missing', 'idle')).toBe('P');
    expect(nextRailStatusMatch(tree, states, 'P', 'error')).toBeNull();
    expect(nextRailStatusMatch(treeFor([], {}), states, null, 'idle')).toBeNull();
  });

  it('picks the next surviving visible row, then previous, then a newly visible row', () => {
    const before = ['a', 'removed', 'hidden', 'z'];
    expect(railNeighbourAfterRemoval(before, ['new', 'z', 'a'], 'removed')).toBe('z');
    expect(railNeighbourAfterRemoval(before, ['new', 'a'], 'removed')).toBe('a');
    expect(railNeighbourAfterRemoval(['parent'], ['unfolded-child'], 'parent')).toBe('unfolded-child');
    expect(railNeighbourAfterRemoval(before, [], 'removed')).toBeNull();
  });
});
