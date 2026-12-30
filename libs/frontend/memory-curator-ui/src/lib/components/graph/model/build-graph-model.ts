import type {
  MemoryGraphEdgeWire,
  MemoryGraphNodeWire,
} from '@ptah-extension/shared';
import { collapseGroups } from '../grouping/collapse-groups';
import { assignGroupColors } from '../grouping/group-color';
import { groupSeedPositions } from '../grouping/group-layout';
import type { GroupAssignment, GroupEdge } from '../grouping/group.types';
import type {
  GraphModel,
  GraphPalette,
  GraphViewOptions,
  RenderEdge,
  RenderGroup,
  RenderNode,
} from './graph.types';
import { colorOf, edgeDash, edgeOpacity, radiusOf } from './node-style';

export interface GraphGrouping {
  readonly assignment: GroupAssignment;
  /** Show one bubble per group. */
  readonly collapse: boolean;
  /** The group whose memories stay visible in the collapsed view. */
  readonly openGroupId: string | null;
}

/** Bubble size: grows with the square root of the memories; the cap keeps bubbles apart. */
const BUBBLE_BASE_SIZE = 4;
const BUBBLE_MAX_SIZE = 22;

function layoutKeyOf(grouping: GraphGrouping | null): string {
  if (!grouping) return 'none';
  const { assignment } = grouping;
  // Group ids only: a changed count (a forgotten or a new memory) must not move the picture.
  const groups = assignment.groups
    .map((group) => group.id)
    .sort()
    .join(',');
  const open = grouping.collapse ? `|${grouping.openGroupId ?? ''}` : '';
  return `${assignment.key}|${grouping.collapse ? 'bubbles' : 'nodes'}${open}|${groups}`;
}

export function buildGraphModel(
  nodes: readonly MemoryGraphNodeWire[],
  edges: readonly MemoryGraphEdgeWire[],
  viewOptions: Pick<GraphViewOptions, 'colorBy' | 'sizeBy'>,
  theme: GraphPalette,
  grouping: GraphGrouping | null = null,
): GraphModel {
  const orderedNodes = [...nodes].sort((a, b) => a.id.localeCompare(b.id));
  const ids = new Set(orderedNodes.map((node) => node.id));
  const assignment = grouping?.assignment ?? null;
  const slots = assignment ? assignGroupColors(assignment.groups) : null;
  const labelOf = new Map(
    assignment?.groups.map((group) => [group.id, group.label] as const) ?? [],
  );
  const seeds = assignment ? groupSeedPositions(assignment) : null;
  const slotOfNode = (id: string): number | null => {
    const groupId = assignment?.byNode.get(id);
    return groupId !== undefined && slots ? (slots.get(groupId) ?? null) : null;
  };

  const edgeFloor = theme.edgeFloor ?? 0.5;
  const layoutKey = layoutKeyOf(grouping);

  if (grouping?.collapse && assignment && slots && seeds) {
    return buildCollapsed(
      orderedNodes,
      edges,
      viewOptions,
      theme,
      grouping,
      slots,
      seeds,
      edgeFloor,
      layoutKey,
    );
  }

  const renderNodes: RenderNode[] = orderedNodes.map((node) => {
    const groupId = assignment?.byNode.get(node.id) ?? null;
    const seed = seeds?.get(node.id);
    return {
      id: node.id,
      label: node.subject ?? node.preview,
      color: colorOf(node, viewOptions.colorBy, theme, slotOfNode(node.id)),
      size: radiusOf(node, viewOptions.sizeBy),
      cluster: groupId ? (labelOf.get(groupId) ?? '') : '',
      groupId,
      ...(seed ? { seed } : {}),
      pinned: node.pinned,
      core: node.tier === 'core',
      wire: node,
    };
  });
  const renderEdges = edges
    .filter((edge) => ids.has(edge.source) && ids.has(edge.target))
    .map((edge) => toRenderEdge(edge, theme, edgeFloor))
    .sort((a, b) => a.id.localeCompare(b.id));
  const groups: RenderGroup[] =
    assignment && slots
      ? assignment.groups.map((group) => {
          const slot = slots.get(group.id) ?? 0;
          return {
            id: group.id,
            label: group.label,
            count: group.count,
            slot,
            color:
              theme.cluster[slot % Math.max(1, theme.cluster.length)] ??
              theme.fallback,
            other: group.other,
            nodeIds: group.nodeIds,
          };
        })
      : [];
  return {
    nodes: renderNodes,
    edges: renderEdges,
    clusters: [...new Set(renderNodes.map((node) => node.cluster))].sort(),
    groups,
    layoutKey,
  };
}

function toRenderEdge(
  edge: GroupEdge,
  theme: GraphPalette,
  edgeFloor: number,
): RenderEdge {
  return {
    id: `${edge.kind}:${edge.source}:${edge.target}`,
    source: edge.source,
    target: edge.target,
    kind: edge.kind,
    weight: edge.weight,
    dash: edgeDash(edge.kind),
    opacity: edgeOpacity(edge.kind, edge.weight, edgeFloor),
    ...(theme.edges ? { color: theme.edges[edge.kind] } : {}),
  };
}

/** The wire shape a bubble needs so that the rest of the page can treat it as a node. */
function bubbleWire(
  bubbleId: string,
  label: string,
  count: number,
): MemoryGraphNodeWire {
  return {
    id: bubbleId,
    subject: label,
    preview: `${count} memories`,
    tier: 'recall',
    kind: 'fact',
    salience: 0,
    hits: 0,
    pinned: false,
    sessionId: null,
    workspaceRoot: null,
    createdAt: 0,
    lastUsedAt: 0,
  };
}

function buildCollapsed(
  orderedNodes: readonly MemoryGraphNodeWire[],
  edges: readonly MemoryGraphEdgeWire[],
  viewOptions: Pick<GraphViewOptions, 'colorBy' | 'sizeBy'>,
  theme: GraphPalette,
  grouping: GraphGrouping,
  slots: ReadonlyMap<string, number>,
  seeds: ReadonlyMap<string, { x: number; y: number }>,
  edgeFloor: number,
  layoutKey: string,
): GraphModel {
  const { assignment, openGroupId } = grouping;
  const view = collapseGroups(assignment, edges, openGroupId);
  const byId = new Map(orderedNodes.map((node) => [node.id, node] as const));
  const groupColor = (slot: number): string =>
    theme.cluster[slot % Math.max(1, theme.cluster.length)] ?? theme.fallback;

  const nodes: RenderNode[] = [];
  for (const bubble of view.bubbles) {
    const group = assignment.groups.find((item) => item.id === bubble.groupId);
    const members = (group?.nodeIds ?? []).flatMap((id) => {
      const seed = seeds.get(id);
      return seed ? [seed] : [];
    });
    const seed = members.length
      ? {
          x: members.reduce((sum, point) => sum + point.x, 0) / members.length,
          y: members.reduce((sum, point) => sum + point.y, 0) / members.length,
        }
      : undefined;
    nodes.push({
      id: bubble.id,
      label: `${bubble.label} (${bubble.count})`,
      color: groupColor(slots.get(bubble.groupId) ?? 0),
      size: Math.min(BUBBLE_MAX_SIZE, BUBBLE_BASE_SIZE * bubble.radius),
      cluster: bubble.label,
      groupId: bubble.groupId,
      ...(seed ? { seed } : {}),
      bubble: {
        groupId: bubble.groupId,
        count: bubble.count,
        nodeIds: group?.nodeIds ?? [],
      },
      pinned: false,
      core: false,
      wire: bubbleWire(bubble.id, bubble.label, bubble.count),
    });
  }
  for (const id of view.visibleNodeIds) {
    const node = byId.get(id);
    if (!node) continue;
    const groupId = assignment.byNode.get(id) ?? null;
    const slot = groupId ? (slots.get(groupId) ?? null) : null;
    const seed = seeds.get(id);
    nodes.push({
      id,
      label: node.subject ?? node.preview,
      color: colorOf(node, viewOptions.colorBy, theme, slot),
      size: radiusOf(node, viewOptions.sizeBy),
      cluster:
        assignment.groups.find((group) => group.id === groupId)?.label ?? '',
      groupId,
      ...(seed ? { seed } : {}),
      pinned: node.pinned,
      core: node.tier === 'core',
      wire: node,
    });
  }
  nodes.sort((a, b) => a.id.localeCompare(b.id));

  const renderEdges: RenderEdge[] = view.memberEdges.map((edge) =>
    toRenderEdge(edge, theme, edgeFloor),
  );
  for (const edge of view.edges) {
    const weight = Math.min(1, 0.3 + edge.count / 20);
    renderEdges.push({
      id: `bubble-edge:${edge.id}`,
      source: edge.source,
      target: edge.target,
      kind: edge.kind,
      weight,
      dash: edgeDash(edge.kind),
      opacity: Math.max(edgeFloor, 0.6),
      count: edge.count,
      ...(theme.edges ? { color: theme.edges[edge.kind] } : {}),
    });
  }
  renderEdges.sort((a, b) => a.id.localeCompare(b.id));
  return {
    nodes,
    edges: renderEdges,
    clusters: [...new Set(nodes.map((node) => node.cluster))].sort(),
    groups: [],
    layoutKey,
  };
}
