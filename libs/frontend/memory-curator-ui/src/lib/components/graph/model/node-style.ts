import type {
  MemoryGraphEdgeKind,
  MemoryGraphNodeWire,
} from '@ptah-extension/shared';
import type { RenderEdgeKind } from '../grouping/group.types';
import type { GraphPalette, GraphViewOptions } from './graph.types';

function paletteIndex(value: string, length: number): number {
  let hash = 0;
  for (const char of value) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return length ? hash % length : 0;
}

/**
 * Fill of a memory. Without a group the `cluster` color falls back to the neutral color; with a
 * group it is the color slot of the group.
 */
export function colorOf(
  node: MemoryGraphNodeWire,
  colorBy: GraphViewOptions['colorBy'],
  palette: GraphPalette,
  groupSlot: number | null = null,
): string {
  if (colorBy === 'kind') return palette.kind[node.kind];
  if (colorBy === 'tier') return palette.tier[node.tier];
  if (colorBy === 'cluster') {
    return groupSlot !== null && palette.cluster.length
      ? palette.cluster[groupSlot % palette.cluster.length]
      : palette.fallback;
  }
  const key = node.sessionId || null;
  const colors = palette.session;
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

export function edgeDash(kind: RenderEdgeKind): 'solid' | 'dashed' | 'dotted' {
  return kind === 'subject' || kind === 'mixed'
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
