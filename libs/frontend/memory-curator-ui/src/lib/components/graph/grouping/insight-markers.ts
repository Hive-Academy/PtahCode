import type { MemoryGraphNodeWire } from '@ptah-extension/shared';
import type { GroupEdge } from './group.types';

export type MarkerKind = 'near-duplicate' | 'isolated' | 'old';

export type MarkerNode = Pick<
  MemoryGraphNodeWire,
  'id' | 'hits' | 'lastUsedAt'
>;

export const NEAR_DUPLICATE_MIN_WEIGHT = 0.95;
export const OLD_AFTER_DAYS = 90;
const DAY_MS = 86_400_000;

/** Words for the inspector and the filter chips. The ring on the canvas never stands alone. */
export const MARKER_LABEL: Readonly<Record<MarkerKind, string>> = {
  'near-duplicate': 'Near duplicate',
  isolated: 'No links',
  old: 'Not used for 90 days',
};

/** Caveat shown next to the chips: a marker only knows the memories that are loaded. */
export const MARKER_SCOPE_NOTE = 'Among the loaded memories only.';

export interface MarkerResult {
  readonly byNode: ReadonlyMap<string, readonly MarkerKind[]>;
  readonly counts: Readonly<Record<MarkerKind, number>>;
}

export interface MarkerOptions {
  /** False when the similarity step did not run: no near-duplicate can be known. */
  readonly semanticAvailable: boolean;
  /** Epoch milliseconds. A parameter, so the result is testable. */
  readonly now: number;
}

/**
 * Finds three kinds of notable memories among the loaded ones. No marker says that two memories
 * contradict each other: nothing here reads meaning, only links, hits and dates.
 *
 * Pass the edges of the whole result, not the filtered view, so that a filter does not make a
 * marker appear or disappear.
 */
export function detectMarkers(
  nodes: readonly MarkerNode[],
  edges: readonly GroupEdge[],
  options: MarkerOptions,
): MarkerResult {
  const linked = new Set<string>();
  const duplicate = new Set<string>();
  for (const edge of edges) {
    if (edge.source === edge.target) continue;
    linked.add(edge.source);
    linked.add(edge.target);
    if (
      options.semanticAvailable &&
      edge.kind === 'semantic' &&
      edge.weight >= NEAR_DUPLICATE_MIN_WEIGHT
    ) {
      duplicate.add(edge.source);
      duplicate.add(edge.target);
    }
  }
  const oldBefore = options.now - OLD_AFTER_DAYS * DAY_MS;
  const byNode = new Map<string, MarkerKind[]>();
  const counts: Record<MarkerKind, number> = {
    'near-duplicate': 0,
    isolated: 0,
    old: 0,
  };
  for (const node of nodes) {
    const kinds: MarkerKind[] = [];
    if (duplicate.has(node.id)) kinds.push('near-duplicate');
    if (!linked.has(node.id)) kinds.push('isolated');
    if (node.hits === 0 && node.lastUsedAt < oldBefore) kinds.push('old');
    if (kinds.length === 0) continue;
    byNode.set(node.id, kinds);
    for (const kind of kinds) counts[kind] += 1;
  }
  return { byNode, counts };
}
