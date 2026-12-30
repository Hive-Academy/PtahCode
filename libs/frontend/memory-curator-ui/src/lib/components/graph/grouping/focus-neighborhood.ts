import type { GroupEdge } from './group.types';

export type Adjacency = ReadonlyMap<string, readonly string[]>;

export const MIN_FOCUS_STEPS = 1;
export const MAX_FOCUS_STEPS = 3;

const cache = new WeakMap<readonly GroupEdge[], Adjacency>();

/**
 * Neighbours per node, built once per edge array (the cache key is the array identity, so a new
 * load builds a new index). Each list is sorted, so the search order is stable.
 */
export function buildAdjacency(edges: readonly GroupEdge[]): Adjacency {
  const cached = cache.get(edges);
  if (cached) return cached;
  const sets = new Map<string, Set<string>>();
  const link = (from: string, to: string): void => {
    let set = sets.get(from);
    if (!set) {
      set = new Set();
      sets.set(from, set);
    }
    set.add(to);
  };
  for (const edge of edges) {
    if (edge.source === edge.target) continue;
    link(edge.source, edge.target);
    link(edge.target, edge.source);
  }
  const adjacency = new Map<string, readonly string[]>();
  for (const [id, set] of sets) adjacency.set(id, [...set].sort());
  cache.set(edges, adjacency);
  return adjacency;
}

export function clampFocusSteps(steps: number): number {
  if (!Number.isFinite(steps)) return MIN_FOCUS_STEPS;
  return Math.min(
    MAX_FOCUS_STEPS,
    Math.max(MIN_FOCUS_STEPS, Math.trunc(steps)),
  );
}

/**
 * Breadth-first search from `id` up to `steps` links away (1 to 3). Returns node id to distance;
 * the start node has distance 0. An unknown start node still returns itself.
 */
export function neighborhood(
  adjacency: Adjacency,
  id: string,
  steps: number,
): ReadonlyMap<string, number> {
  const limit = clampFocusSteps(steps);
  const distance = new Map<string, number>([[id, 0]]);
  let frontier: string[] = [id];
  for (let depth = 1; depth <= limit && frontier.length > 0; depth += 1) {
    const next: string[] = [];
    for (const current of frontier) {
      for (const neighbour of adjacency.get(current) ?? []) {
        if (distance.has(neighbour)) continue;
        distance.set(neighbour, depth);
        next.push(neighbour);
      }
    }
    frontier = next;
  }
  return distance;
}
