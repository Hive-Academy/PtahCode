import type {
  MemoryGraphEdgeWire,
  MemoryGraphNodeWire,
} from '@ptah-extension/shared';
import type { GraphModel, GraphPalette, GraphViewOptions } from './graph.types';
import {
  clusterLabelOf,
  colorOf,
  edgeDash,
  edgeOpacity,
  radiusOf,
} from './node-style';

export function buildGraphModel(
  nodes: readonly MemoryGraphNodeWire[],
  edges: readonly MemoryGraphEdgeWire[],
  viewOptions: Pick<GraphViewOptions, 'colorBy' | 'sizeBy' | 'clusterBy'>,
  theme: GraphPalette,
): GraphModel {
  const orderedNodes = [...nodes].sort((a, b) => a.id.localeCompare(b.id));
  const ids = new Set(orderedNodes.map((node) => node.id));
  const renderNodes = orderedNodes.map((node) => ({
    id: node.id,
    label: node.subject ?? node.preview,
    color: colorOf(node, viewOptions.colorBy, theme, viewOptions.clusterBy),
    size: radiusOf(node, viewOptions.sizeBy),
    cluster: clusterLabelOf(node, viewOptions.clusterBy),
    pinned: node.pinned,
    core: node.tier === 'core',
    wire: node,
  }));
  const edgeFloor = theme.edgeFloor ?? 0.5;
  const renderEdges = edges
    .filter((edge) => ids.has(edge.source) && ids.has(edge.target))
    .map((edge) => ({
      id: `${edge.kind}:${edge.source}:${edge.target}`,
      source: edge.source,
      target: edge.target,
      kind: edge.kind,
      weight: edge.weight,
      dash: edgeDash(edge.kind),
      opacity: edgeOpacity(edge.kind, edge.weight, edgeFloor),
      ...(theme.edges ? { color: theme.edges[edge.kind] } : {}),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return {
    nodes: renderNodes,
    edges: renderEdges,
    clusters: [...new Set(renderNodes.map((node) => node.cluster))].sort(),
  };
}
