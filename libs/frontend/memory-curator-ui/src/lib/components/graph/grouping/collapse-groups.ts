import type { GroupAssignment, GroupEdge, RenderEdgeKind } from './group.types';

export const BUBBLE_PREFIX = 'bubble:';

export interface Bubble {
  readonly id: string;
  readonly groupId: string;
  readonly label: string;
  readonly count: number;
  /** Radius in relative units: the area is proportional to the member count. */
  readonly radius: number;
}

export interface CollapsedEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  /** Number of memory links between the two ends. */
  readonly count: number;
  /** The kind of these links when they all have the same one, otherwise `mixed`. */
  readonly kind: RenderEdgeKind;
}

export interface CollapsedView {
  /** One bubble for each group except the open one. */
  readonly bubbles: readonly Bubble[];
  /** Memories shown as single nodes: the members of the open group. */
  readonly visibleNodeIds: readonly string[];
  /** Links between two memories of the open group, unchanged: each keeps its kind and weight. */
  readonly memberEdges: readonly GroupEdge[];
  /** Links with a bubble at one end or at both ends, counted per pair of ends. */
  readonly edges: readonly CollapsedEdge[];
}

export function bubbleIdOf(groupId: string): string {
  return `${BUBBLE_PREFIX}${groupId}`;
}

/**
 * Collapses every group into a bubble, except `openGroupId`, whose memories stay visible.
 * Links between two memories of one bubble are dropped, links between two visible memories stay
 * as they are, and the other links are counted per pair of ends. Same input, same output.
 */
export function collapseGroups(
  assignment: GroupAssignment,
  edges: readonly GroupEdge[],
  openGroupId: string | null,
): CollapsedView {
  const bubbles: Bubble[] = [];
  const visibleNodeIds: string[] = [];
  for (const group of assignment.groups) {
    if (group.id === openGroupId) {
      visibleNodeIds.push(...group.nodeIds);
    } else {
      bubbles.push({
        id: bubbleIdOf(group.id),
        groupId: group.id,
        label: group.label,
        count: group.count,
        radius: Math.sqrt(group.count),
      });
    }
  }

  const endOf = (nodeId: string): string | null => {
    const groupId = assignment.byNode.get(nodeId);
    if (groupId === undefined) return null;
    return groupId === openGroupId ? nodeId : bubbleIdOf(groupId);
  };

  const memberEdges: GroupEdge[] = [];
  const counts = new Map<
    string,
    { source: string; target: string; count: number; kind: RenderEdgeKind }
  >();
  for (const edge of edges) {
    const from = endOf(edge.source);
    const to = endOf(edge.target);
    if (from === null || to === null || from === to) continue;
    if (from === edge.source && to === edge.target) {
      memberEdges.push(edge);
      continue;
    }
    const [source, target] = from < to ? [from, to] : [to, from];
    const key = `${source}\u0000${target}`;
    const entry = counts.get(key);
    if (entry) {
      entry.count += 1;
      if (entry.kind !== edge.kind) entry.kind = 'mixed';
    } else counts.set(key, { source, target, count: 1, kind: edge.kind });
  }
  const collapsed: CollapsedEdge[] = [...counts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, entry]) => ({ id: `${entry.source}|${entry.target}`, ...entry }));

  return { bubbles, visibleNodeIds, memberEdges, edges: collapsed };
}
