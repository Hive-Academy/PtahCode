import { COMPACT_RAIL_CARD_HEIGHT, type CompactRailDensity } from '@ptah-extension/chat-ui';

export const RAIL_CARD_GAP = 8;
export const RAIL_COLLAPSED_CARD_HEIGHT = 56;

export function railCardHeight(density: CompactRailDensity, collapsed: boolean): number {
  return collapsed ? RAIL_COLLAPSED_CARD_HEIGHT : COMPACT_RAIL_CARD_HEIGHT[density];
}

export function railAnchorScrollTop(index: number, height: number, viewportHeight: number, scrollTop: number): number {
  const top = index * (height + RAIL_CARD_GAP);
  if (top < scrollTop) return top;
  if (top + height > scrollTop + viewportHeight) return Math.max(0, top + height - viewportHeight);
  return scrollTop;
}

export interface RailGeometryBaseline {
  readonly key: string;
  readonly order: readonly string[];
}

export interface RailGeometrySample extends RailGeometryBaseline {
  readonly heights: readonly number[];
}

/** Sample rendered cards in DOM order, using their base card heights. */
export function sampleRailGeometry(cards: readonly HTMLElement[], key: string): RailGeometrySample {
  const order: string[] = [];
  const heights: number[] = [];
  for (const card of cards) {
    if (card.closest('[hidden]') || !card.getClientRects().length) continue;
    order.push(card.dataset['tabId'] ?? '');
    heights.push(card.getBoundingClientRect().height -
      Number(card.dataset['attentionExtra'] ?? 0) -
      Number(card.dataset['workflowExtra'] ?? 0));
  }
  return { key, order, heights };
}

export function railGeometryOrderMatches(sampledIds: readonly string[], expectedIds: readonly string[]): boolean {
  return sampledIds.length === expectedIds.length && sampledIds.every((id, index) => id === expectedIds[index]);
}

interface RailGeometryCheck {
  readonly baseline: RailGeometryBaseline | null;
  readonly shifts: number;
  readonly orderMismatches: number;
}

export function checkRailGeometry(
  baseline: RailGeometryBaseline | null,
  sample: RailGeometrySample,
  expectedHeight: number,
  expectedIds?: undefined,
): { baseline: RailGeometryBaseline; shifts: number };
export function checkRailGeometry(
  baseline: RailGeometryBaseline | null,
  sample: RailGeometrySample,
  expectedHeight: number,
  expectedIds: readonly string[] | undefined,
): RailGeometryCheck;
export function checkRailGeometry(
  baseline: RailGeometryBaseline | null,
  sample: RailGeometrySample,
  expectedHeight: number,
  expectedIds?: readonly string[],
): RailGeometryCheck | { baseline: RailGeometryBaseline; shifts: number } {
  const current = baseline?.key === sample.key ? baseline : null;
  if (expectedIds && !railGeometryOrderMatches(sample.order, expectedIds)) {
    return { baseline: current, shifts: 0, orderMismatches: 1 };
  }

  const result = current ? {
    baseline: current,
    shifts: sample.heights.filter((height) => height !== expectedHeight).length +
      Number(!railGeometryOrderMatches(sample.order, current.order)),
  } : { baseline: { key: sample.key, order: [...sample.order] }, shifts: 0 };
  return expectedIds ? { ...result, orderMismatches: 0 } : result;
}
