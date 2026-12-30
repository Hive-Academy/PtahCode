import { layerDashed } from 'sigma/rendering';
import type { RenderEdge } from '../model/graph.types';

const MAX_COUNTED_EDGE_SIZE = 6;
const MIXED_DASH_PX = 5;
const MIXED_GAP_PX = 4;
const TRANSPARENT = 'rgba(0, 0, 0, 0)';

function hexToRgb(hex: string): string | null {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return null;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `${r}, ${g}, ${b}`;
}

export function edgeColor(edge: RenderEdge): string {
  const fallbackRgb =
    edge.kind === 'semantic'
      ? '130, 196, 248'
      : edge.kind === 'subject'
        ? '244, 178, 85'
        : edge.kind === 'mixed'
          ? '244, 243, 240'
          : '183, 188, 198';
  const rgb = (edge.color ? hexToRgb(edge.color) : null) ?? fallbackRgb;
  const alpha = Math.max(0.5, Math.min(1, edge.opacity));
  return `rgba(${rgb}, ${alpha})`;
}

/**
 * Edge thickness. An edge between bubbles stands for `count` links and grows
 * by one unit each time the count doubles, up to a cap.
 */
export function edgeSize(edge: RenderEdge): number {
  return edge.count === undefined
    ? Math.max(0.5, edge.weight * 2)
    : Math.min(MAX_COUNTED_EDGE_SIZE, 1 + Math.log2(Math.max(1, edge.count)));
}

/** Color between the dashes: only a mixed link has visible gaps. */
export function gapColor(color: string, mixed: boolean): string {
  return mixed ? TRANSPARENT : color;
}

/**
 * One dash layer draws every edge: it is solid where the gaps have the color of the edge, and
 * dashed for a mixed link. A function, because the layer reads WebGL constants.
 */
export function edgePrimitives() {
  return {
    variables: { gapColor: { type: 'color', default: TRANSPARENT } },
    layers: [
      layerDashed({
        dashSize: { value: MIXED_DASH_PX, mode: 'pixels' },
        gapSize: { value: MIXED_GAP_PX, mode: 'pixels' },
        gapColor: { attribute: 'gapColor' },
        cap: 'butt',
      }),
    ],
  } as const;
}
