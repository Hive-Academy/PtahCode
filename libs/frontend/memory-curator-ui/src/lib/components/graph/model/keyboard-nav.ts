import type { MemoryGraphEdgeWire } from '@ptah-extension/shared';

export interface GraphPosition {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}
export type GraphDirection = 'up' | 'down' | 'left' | 'right';

export function nearestInDirection(
  positions: readonly GraphPosition[],
  fromId: string,
  direction: GraphDirection,
): string | null {
  const origin = positions.find((position) => position.id === fromId);
  if (!origin) return null;
  const candidates = positions.filter((position) => {
    const dx = position.x - origin.x;
    const dy = position.y - origin.y;
    return direction === 'up'
      ? dy < 0
      : direction === 'down'
        ? dy > 0
        : direction === 'left'
          ? dx < 0
          : dx > 0;
  });
  candidates.sort((a, b) => {
    const distance = (p: GraphPosition) =>
      (p.x - origin.x) ** 2 + (p.y - origin.y) ** 2;
    return distance(a) - distance(b) || a.id.localeCompare(b.id);
  });
  return candidates[0]?.id ?? null;
}

export function orderNodesBySubject(
  nodes: readonly { readonly id: string; readonly subject: string | null }[],
): readonly string[] {
  return [...nodes]
    .sort((a, b) => {
      const aSub = a.subject?.trim() || '\uffff';
      const bSub = b.subject?.trim() || '\uffff';
      return aSub.localeCompare(bSub) || a.id.localeCompare(b.id);
    })
    .map((node) => node.id);
}

export function nextInSubjectOrder(
  orderedIds: readonly string[],
  fromId: string | null,
  step: 1 | -1,
): string | null {
  if (orderedIds.length === 0) return null;
  if (!fromId) {
    return step === 1 ? orderedIds[0] : orderedIds[orderedIds.length - 1];
  }
  const index = orderedIds.indexOf(fromId);
  if (index === -1) {
    return step === 1 ? orderedIds[0] : orderedIds[orderedIds.length - 1];
  }
  return orderedIds[(index + step + orderedIds.length) % orderedIds.length];
}

/**
 * Spatial navigation with coincident-node traversal and a deterministic
 * subject-order fallback so coincident or boundary nodes stay reachable.
 */
export function nextInDirectionOrSubject(
  positions: readonly GraphPosition[],
  orderedIds: readonly string[],
  fromId: string,
  direction: GraphDirection,
): string | null {
  const step = direction === 'right' || direction === 'down' ? 1 : -1;
  const orderMap = new Map(orderedIds.map((id, idx) => [id, idx]));
  const compareSubjectOrder = (a: string, b: string): number => {
    const aIdx = orderMap.get(a) ?? Number.MAX_SAFE_INTEGER;
    const bIdx = orderMap.get(b) ?? Number.MAX_SAFE_INTEGER;
    return aIdx - bIdx || a.localeCompare(b);
  };

  const origin = positions.find((position) => position.id === fromId);
  if (origin) {
    const coincident = positions
      .filter((position) => position.x === origin.x && position.y === origin.y)
      .sort((a, b) => compareSubjectOrder(a.id, b.id));
    if (coincident.length > 1) {
      const posIdx = coincident.findIndex((position) => position.id === fromId);
      const nextCoincident = coincident[posIdx + step];
      if (nextCoincident) return nextCoincident.id;
    }

    const candidates = positions.filter((position) => {
      const dx = position.x - origin.x;
      const dy = position.y - origin.y;
      return direction === 'up'
        ? dy < 0
        : direction === 'down'
          ? dy > 0
          : direction === 'left'
            ? dx < 0
            : dx > 0;
    });
    if (candidates.length > 0) {
      const distance = (p: GraphPosition) =>
        (p.x - origin.x) ** 2 + (p.y - origin.y) ** 2;
      candidates.sort((a, b) => {
        const diff = distance(a) - distance(b);
        if (diff !== 0) return diff;
        const subjectDiff = compareSubjectOrder(a.id, b.id);
        return step === 1 ? subjectDiff : -subjectDiff;
      });
      return candidates[0].id;
    }
  }

  return nextInSubjectOrder(orderedIds, fromId, step);
}

export function nextLinked(
  edges: readonly Pick<MemoryGraphEdgeWire, 'source' | 'target'>[],
  fromId: string,
  index: number,
): string | null {
  const ids = [
    ...new Set(
      edges.flatMap((edge) =>
        edge.source === fromId
          ? [edge.target]
          : edge.target === fromId
            ? [edge.source]
            : [],
      ),
    ),
  ].sort();
  return ids.length
    ? ids[((index % ids.length) + ids.length) % ids.length]
    : null;
}
