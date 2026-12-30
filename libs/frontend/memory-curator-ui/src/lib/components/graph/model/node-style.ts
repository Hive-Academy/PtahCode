import type {
  MemoryGraphEdgeKind,
  MemoryGraphNodeWire,
} from '@ptah-extension/shared';
import type { GraphPalette, GraphViewOptions } from './graph.types';

function paletteIndex(value: string, length: number): number {
  let hash = 0;
  for (const char of value) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return length ? hash % length : 0;
}

export function clusterKeyOf(
  node: MemoryGraphNodeWire,
  clusterBy: GraphViewOptions['clusterBy'],
): string | null {
  if (clusterBy === 'kind') return node.kind;
  if (clusterBy === 'session') return node.sessionId || null;
  return node.subject || null;
}

export function clusterLabelOf(
  node: MemoryGraphNodeWire,
  clusterBy: GraphViewOptions['clusterBy'],
): string {
  if (clusterBy === 'kind') return node.kind;
  if (clusterBy === 'session')
    return clusterKeyOf(node, 'session') ?? 'No session';
  return clusterKeyOf(node, 'subject') ?? 'No subject';
}

export function colorOf(
  node: MemoryGraphNodeWire,
  colorBy: GraphViewOptions['colorBy'],
  palette: GraphPalette,
  clusterBy: GraphViewOptions['clusterBy'] = 'subject',
): string {
  if (colorBy === 'kind') return palette.kind[node.kind];
  if (colorBy === 'tier') return palette.tier[node.tier];
  const key =
    colorBy === 'session'
      ? node.sessionId || null
      : clusterKeyOf(node, clusterBy);
  const colors = colorBy === 'session' ? palette.session : palette.cluster;
  return key && colors.length
    ? colors[paletteIndex(key, colors.length)]
    : palette.fallback;
}

/** Core memories are drawn this many times larger than the same memory would be otherwise. */
export const CORE_RADIUS_SCALE = 1.5;

export function radiusOf(
  node: MemoryGraphNodeWire,
  sizeBy: GraphViewOptions['sizeBy'],
): number {
  const base =
    sizeBy === 'uniform'
      ? 6
      : sizeBy === 'hits'
        ? 4 + Math.min(12, Math.log2(Math.max(0, node.hits) + 1) * 2)
        : 4 + Math.min(12, Math.max(0, node.salience) * 12);
  return node.tier === 'core' ? base * CORE_RADIUS_SCALE : base;
}

export function edgeDash(
  kind: MemoryGraphEdgeKind,
): 'solid' | 'dashed' | 'dotted' {
  return kind === 'subject'
    ? 'dashed'
    : kind === 'session'
      ? 'dotted'
      : 'solid';
}

export function edgeOpacity(
  kind: MemoryGraphEdgeKind,
  weight: number,
  floor = 0.5,
): number {
  const raw = kind === 'semantic' ? Math.max(0, Math.min(1, weight)) : 0.7;
  return Math.max(floor, Math.min(1, raw));
}
