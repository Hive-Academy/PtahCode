import type { CompactRailState } from '@ptah-extension/chat-ui';
import type { CanvasRailSort } from '../canvas-board-mode';
import {
  neighbouringVisibleId,
  railGroupFor,
  sameTileOrder,
  type RailGroupKey,
} from './canvas-rail-grouping.util';
import type { RailParentResolution, RailTreeTile } from './canvas-rail-parent-resolver';

export const RAIL_GROUPS: readonly { readonly key: RailGroupKey; readonly label: string }[] = [
  { key: 'running', label: 'Running' },
  { key: 'background', label: 'Background work' },
  { key: 'waiting', label: 'Waiting / Needs input / Error / Idle' },
  { key: 'finished', label: 'Finished' },
];

export const RAIL_STATE_RANK: Readonly<Record<CompactRailState, number>> = {
  needs: 1,
  error: 1,
  running: 2,
  background: 3,
  idle: 4,
  done: 5,
};

const ROLLUP_STATES: readonly CompactRailState[] = ['needs', 'error', 'running', 'background', 'idle', 'done'];

export interface RailTreeRoot<T extends RailTreeTile> {
  readonly tile: T;
  readonly children: readonly T[];
}

export interface RailTreeGroup<T extends RailTreeTile> {
  readonly key: RailGroupKey;
  readonly label: string;
  readonly roots: readonly RailTreeRoot<T>[];
  readonly size: number;
}

/** Render order and placement. States and resolutions are read separately by callers. */
export interface RailTree<T extends RailTreeTile> {
  readonly groups: readonly RailTreeGroup<T>[];
  readonly completeOrder: readonly string[];
  readonly rootOf: ReadonlyMap<string, string>;
  readonly groupOf: ReadonlyMap<string, RailGroupKey>;
  readonly shapeKey: string;
}

export interface RailTreeInput<T extends RailTreeTile> {
  readonly tiles: readonly T[];
  readonly parents: ReadonlyMap<string, RailParentResolution>;
  readonly states: ReadonlyMap<string, CompactRailState>;
  readonly sort: CanvasRailSort;
  readonly activity: (tabId: string) => number | undefined;
}

interface RankedTile<T extends RailTreeTile> {
  readonly tile: T;
  readonly activity: number;
}

function compareTiles<T extends RailTreeTile>(a: RankedTile<T>, b: RankedTile<T>): number {
  return b.activity - a.activity || a.tile.order - b.tile.order;
}

export function buildRailTree<T extends RailTreeTile>(input: RailTreeInput<T>): RailTree<T> {
  const rootOf = new Map<string, string>();
  const groupOf = new Map<string, RailGroupKey>();
  const roots: RankedTile<T>[] = [];
  const childrenOf = new Map<string, RankedTile<T>[]>();
  const tileIds = new Set(input.tiles.map(tile => tile.tabId));
  const stateOf = (tabId: string) => input.states.get(tabId) ?? 'idle';
  for (const tile of input.tiles) {
    const { tabId } = tile;
    const activity = input.sort === 'manual' ? 0
      : stateOf(tabId) === 'running' ? Number.POSITIVE_INFINITY : input.activity(tabId) ?? 0;
    const ranked = { tile, activity };
    const parent = input.parents.get(tabId);
    if (parent?.kind !== 'child' || parent.rootTabId === tabId || !tileIds.has(parent.rootTabId)) {
      roots.push(ranked);
      continue;
    }
    rootOf.set(tabId, parent.rootTabId);
    const children = childrenOf.get(parent.rootTabId);
    if (children) children.push(ranked);
    else childrenOf.set(parent.rootTabId, [ranked]);
  }

  const buckets: Record<RailGroupKey, (RankedTile<T> & { children: readonly T[] })[]> = {
    running: [], background: [], waiting: [], finished: [],
  };
  for (const { tile, activity } of roots) {
    const children = childrenOf.get(tile.tabId) ?? [];
    let topState = stateOf(tile.tabId);
    let newest = activity;
    for (const child of children) {
      const state = stateOf(child.tile.tabId);
      if (RAIL_STATE_RANK[state] < RAIL_STATE_RANK[topState]) topState = state;
      newest = Math.max(newest, child.activity);
    }
    buckets[railGroupFor(topState)].push({
      tile,
      children: children.sort(compareTiles).map(child => child.tile),
      activity: newest,
    });
  }

  const groups: RailTreeGroup<T>[] = [];
  const completeOrder: string[] = [];
  for (const { key, label } of RAIL_GROUPS) {
    const bucket = buckets[key];
    if (bucket.length === 0) continue;
    const start = completeOrder.length;
    const groupRoots = bucket.sort(compareTiles).map(({ tile, children }) => {
      for (const member of [tile, ...children]) {
        completeOrder.push(member.tabId);
        groupOf.set(member.tabId, key);
      }
      return { tile, children };
    });
    groups.push({ key, label, roots: groupRoots, size: completeOrder.length - start });
  }

  const shapeKey = JSON.stringify(groups.map(group => [
    group.key,
    group.roots.map(({ tile, children }) => [tile.tabId, children.map(child => child.tabId)]),
  ]));
  return { groups, completeOrder, rootOf, groupOf, shapeKey };
}

export function sameRailTree<T extends RailTreeTile>(a: RailTree<T>, b: RailTree<T>): boolean {
  return a.shapeKey === b.shapeKey && a.groups.every((group, groupIndex) =>
    group.roots.every((root, rootIndex) => {
      const other = b.groups[groupIndex].roots[rootIndex];
      return root.tile === other.tile && sameTileOrder(root.children, other.children);
    }),
  );
}

export function railStateCounts(
  tiles: readonly RailTreeTile[],
  states: ReadonlyMap<string, CompactRailState>,
): Readonly<Record<CompactRailState, number>> {
  const counts = { needs: 0, error: 0, running: 0, background: 0, idle: 0, done: 0 };
  for (const { tabId } of tiles) counts[states.get(tabId) ?? 'idle']++;
  return counts;
}

export function railNeighbourAfterRemoval(
  previousVisible: readonly string[],
  nextVisible: readonly string[],
  removedId: string,
): string | null {
  return neighbouringVisibleId(previousVisible, nextVisible, removedId) ?? nextVisible[0] ?? null;
}

export interface RailBoardChild {
  readonly tabId: string;
  readonly sessionId: string | null;
  readonly running: boolean;
}

export interface RailRootSummary {
  readonly boardCount: number;
  readonly rollup: readonly { readonly state: CompactRailState; readonly count: number }[];
  readonly attentionChildren: number;
}

export function summarizeRailRoot<T extends RailTreeTile>(
  root: RailTreeRoot<T>,
  states: ReadonlyMap<string, CompactRailState>,
  hasNeedsYou: (tabId: string) => boolean,
): RailRootSummary | null {
  if (root.children.length === 0) return null;
  const counts = railStateCounts(root.children, states);
  const rollup = ROLLUP_STATES.filter(state => counts[state] > 0)
    .map(state => ({ state, count: counts[state] }));
  let attentionChildren = 0;
  for (const { tabId } of root.children) {
    const state = states.get(tabId);
    if (state === 'needs' || state === 'error' || hasNeedsYou(tabId)) attentionChildren++;
  }
  return { boardCount: root.children.length, rollup, attentionChildren };
}

export interface RailKnownChild {
  readonly sessionId: string;
  readonly running: boolean;
}

export interface RailRelationshipTotal {
  readonly total: number;
  readonly running: number;
  readonly offBoard: number;
}

export function railRelationshipTotal(input: {
  readonly boardChildren: readonly RailBoardChild[];
  readonly known: readonly RailKnownChild[];
  readonly reassigned: ReadonlySet<string>;
}): RailRelationshipTotal {
  const board = new Set<string>();
  const running = new Set<string>();
  for (const child of input.boardChildren) {
    const id = child.sessionId ?? `tab:${child.tabId}`;
    board.add(id);
    if (child.running) running.add(id);
  }
  const offBoard = new Set<string>();
  for (const child of input.known) {
    const id = child.sessionId;
    if (!board.has(id)) {
      if (input.reassigned.has(id)) continue;
      offBoard.add(id);
    }
    if (child.running) running.add(id);
  }
  return { total: board.size + offBoard.size, running: running.size, offBoard: offBoard.size };
}

export function railVisibleOrder<T extends RailTreeTile>(
  tree: RailTree<T>,
  isGroupOpen: (key: RailGroupKey) => boolean,
  isParentOpen: (rootTabId: string) => boolean,
  collapsedRail: boolean,
): readonly string[] {
  if (collapsedRail) return tree.completeOrder;
  const visible: string[] = [];
  for (const group of tree.groups) {
    if (!isGroupOpen(group.key)) continue;
    for (const { tile, children } of group.roots) {
      visible.push(tile.tabId);
      if (children.length && isParentOpen(tile.tabId)) {
        for (const child of children) visible.push(child.tabId);
      }
    }
  }
  return visible;
}

export interface RailMoveBounds {
  readonly scope: 'group' | 'parent';
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
}

function railSiblings<T extends RailTreeTile>(
  tree: RailTree<T>,
  tabId: string,
): { readonly scope: RailMoveBounds['scope']; readonly siblings: readonly T[] } | null {
  const group = tree.groups.find(candidate => candidate.key === tree.groupOf.get(tabId));
  if (!group) return null;
  const rootId = tree.rootOf.get(tabId);
  if (rootId === undefined) return { scope: 'group', siblings: group.roots.map(root => root.tile) };
  const root = group.roots.find(candidate => candidate.tile.tabId === rootId);
  return root ? { scope: 'parent', siblings: root.children } : null;
}

export function railMoveBounds<T extends RailTreeTile>(tree: RailTree<T>, tabId: string): RailMoveBounds | null {
  const context = railSiblings(tree, tabId);
  if (!context) return null;
  const index = context.siblings.findIndex(tile => tile.tabId === tabId);
  if (index < 0) return null;
  return { scope: context.scope, canMoveUp: index > 0, canMoveDown: index + 1 < context.siblings.length };
}

export interface RailTreeMove {
  readonly ids: readonly string[];
  readonly position: number;
  readonly siblingCount: number;
}

export function railTreeMove<T extends RailTreeTile>(
  storedIds: readonly string[],
  tree: RailTree<T>,
  tabId: string,
  direction: -1 | 1,
): RailTreeMove | null {
  const context = railSiblings(tree, tabId);
  if (!context) return null;
  const index = context.siblings.findIndex(tile => tile.tabId === tabId);
  const neighbour = context.siblings[index + direction];
  if (index < 0 || !neighbour) return null;

  const from = storedIds.indexOf(tabId);
  const to = storedIds.indexOf(neighbour.tabId);
  if (from < 0 || to < 0) return null;
  const ids = [...storedIds];
  [ids[from], ids[to]] = [ids[to], ids[from]];
  return { ids, position: index + direction + 1, siblingCount: context.siblings.length };
}

export function nextRailStatusMatch<T extends RailTreeTile>(
  tree: RailTree<T>,
  states: ReadonlyMap<string, CompactRailState>,
  currentId: string | null,
  state: CompactRailState,
): string | null {
  const order = tree.completeOrder;
  const start = currentId === null ? -1 : order.indexOf(currentId);
  for (let offset = 1; offset <= order.length; offset++) {
    const tabId = order[(start + offset) % order.length];
    if ((states.get(tabId) ?? 'idle') === state) return tabId;
  }
  return null;
}
