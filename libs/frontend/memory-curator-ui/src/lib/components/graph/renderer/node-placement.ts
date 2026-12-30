import type Graph from 'graphology';
import type { RenderNode } from '../model/graph.types';

export interface PlacedPoint {
  readonly x: number;
  readonly y: number;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/**
 * Distance to keep between two nodes, as a factor of the sum of their sizes. Sigma shrinks a
 * node by the square root of the zoom, so two nodes that just touch at ratio 1 overlap at the
 * ratio of the fit. This leaves room for that.
 */
const CLEARANCE = 1.5;

/** Start position of a node without a seed: a place on a ring that comes from its id. */
export function startPosition(id: string): PlacedPoint {
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  const angle = ((hash >>> 0) / 4294967296) * Math.PI * 2;
  const radius = 0.4 + ((hash >>> 8) % 1000) / 2500;
  return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
}

/** A size that is not finite would make every distance check fail, and the search never end. */
function finiteSize(size: number): number {
  return Number.isFinite(size) ? size : 1;
}

/** Half the side of the area that frames a single node, as a factor of its size. */
const LONE_NODE_EXTENT = 8;

/**
 * Sigma scales node sizes with the extent of the graph, and one node has none: it would fill the
 * canvas at every zoom level. This area around the node gives it an extent. Null for any other
 * number of nodes.
 */
export function loneNodeBox(
  graph: Graph,
): { x: [number, number]; y: [number, number] } | null {
  if (graph.order !== 1) return null;
  const { x, y, size } = graph.getNodeAttributes(graph.nodes()[0]) as {
    x: number;
    y: number;
    size: number;
  };
  const half = Math.max(1, finiteSize(size)) * LONE_NODE_EXTENT;
  return { x: [x - half, x + half], y: [y - half, y + half] };
}

/** Camera state that shows all points. A lone node needs ratio 1: `loneNodeBox` frames it. */
export function cameraFrame(
  points: readonly PlacedPoint[],
  padding: number,
): PlacedPoint & { readonly ratio: number } {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const [minX, maxX] = [Math.min(...xs), Math.max(...xs)];
  const [minY, maxY] = [Math.min(...ys), Math.max(...ys)];
  return {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    ratio:
      points.length === 1
        ? 1
        : Math.max(0.15, maxX - minX, maxY - minY) * padding,
  };
}

/** The memories a node stands for: a bubble stands for all its members. */
function memoriesOf(node: RenderNode): readonly string[] {
  return node.bubble?.nodeIds ?? [node.id];
}

function meanOf(points: readonly PlacedPoint[]): PlacedPoint | null {
  if (points.length === 0) return null;
  return {
    x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
    y: points.reduce((sum, point) => sum + point.y, 0) / points.length,
  };
}

/**
 * Positions for the nodes that a frozen picture does not hold yet. No layout runs on it, and
 * Sigma draws node sizes in graph units, so the seeds of the model (about one unit apart) would
 * put nodes of 4 to 22 units on top of each other.
 *
 * A new node goes to the nearest free place around the spot where its memories were, or around
 * the rest of its group, or around the centre. `current` has the positions of the `previous`
 * nodes. Returns null when no memory of the previous picture is left: there is nothing to keep.
 */
export function placeInFrozenPicture(
  next: readonly RenderNode[],
  previous: readonly RenderNode[],
  current: ReadonlyMap<string, PlacedPoint>,
): ReadonlyMap<string, PlacedPoint> | null {
  // A broken position is no position: the node gets a new place.
  const held = (id: string): PlacedPoint | null => {
    const point = current.get(id);
    return point && Number.isFinite(point.x) && Number.isFinite(point.y)
      ? point
      : null;
  };
  const memoryPlaces = new Map<string, PlacedPoint>();
  for (const node of previous) {
    const point = held(node.id);
    if (!point) continue;
    for (const id of memoriesOf(node)) memoryPlaces.set(id, point);
  }
  const placesOf = (nodes: readonly RenderNode[]): PlacedPoint[] =>
    nodes.flatMap((node) =>
      memoriesOf(node).flatMap((id) => memoryPlaces.get(id) ?? []),
    );
  const known = placesOf(next);
  if (known.length === 0) return null;
  const centre = meanOf(known) as PlacedPoint;

  const groupMembers = new Map<string, RenderNode[]>();
  for (const node of next) {
    if (!node.groupId) continue;
    const members = groupMembers.get(node.groupId);
    if (members) members.push(node);
    else groupMembers.set(node.groupId, [node]);
  }
  const groupPlaces = new Map<string, PlacedPoint | null>();
  const groupPlace = (groupId: string): PlacedPoint | null => {
    let place = groupPlaces.get(groupId);
    if (place === undefined) {
      place = meanOf(placesOf(groupMembers.get(groupId) ?? []));
      groupPlaces.set(groupId, place);
    }
    return place;
  };

  const taken: { x: number; y: number; size: number }[] = [];
  for (const node of next) {
    const point = held(node.id);
    if (point)
      taken.push({ x: point.x, y: point.y, size: finiteSize(node.size) });
  }
  const isFree = (x: number, y: number, size: number): boolean =>
    taken.every(
      (other) =>
        Math.hypot(other.x - x, other.y - y) >= (other.size + size) * CLEARANCE,
    );

  const placed = new Map<string, PlacedPoint>();
  // Nodes with the same anchor continue one spiral, so a large group does not try the taken
  // places again for each member.
  const nextStep = new Map<string, number>();
  for (const node of next) {
    if (held(node.id)) continue;
    const anchor =
      meanOf(placesOf([node])) ??
      (node.groupId ? groupPlace(node.groupId) : null) ??
      centre;
    const spiral = `${anchor.x},${anchor.y}`;
    const size = finiteSize(node.size);
    const spacing = Math.max(1, size) * CLEARANCE;
    let step = nextStep.get(spiral) ?? 0;
    let point: PlacedPoint;
    // Ends: the spiral leaves the area of the taken places.
    do {
      const radius = spacing * Math.sqrt(step);
      point = {
        x: anchor.x + radius * Math.cos(step * GOLDEN_ANGLE),
        y: anchor.y + radius * Math.sin(step * GOLDEN_ANGLE),
      };
      step++;
    } while (!isFree(point.x, point.y, size));
    nextStep.set(spiral, step);
    taken.push({ x: point.x, y: point.y, size });
    placed.set(node.id, point);
  }
  return placed;
}
