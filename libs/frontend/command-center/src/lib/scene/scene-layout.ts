import type { CommandWorkNode } from '../model/command-center.store';
import type { ProjectionResult } from '../model/work-projection';

export interface SceneViewport {
  readonly width: number;
  readonly height: number;
  readonly sceneRect?: SceneRect;
}

export interface SceneRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SceneNode {
  readonly node: CommandWorkNode;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly scale: number;
  readonly kind: 'root' | 'delegate';
  readonly label: string;
  readonly compact?: boolean;
  readonly labelRect: SceneRect | null;
}

export interface SceneLayout {
  readonly nodes: readonly SceneNode[];
  /** Admitted IDs that could not fit below the supported scene size. */
  readonly unplaced?: readonly string[];
  readonly orbitCount: number;
  /** Ownership links terminate at the owning child sphere. */
  readonly tethers?: readonly SceneTether[];
  readonly overflowCompleted: number;
  readonly overflowOther: number;
  readonly overflowChip: {
    readonly text: string;
    readonly x: number;
    readonly y: number;
  } | null;
}

export interface SceneTether {
  /** Only the first tether on each distinct owner orbit carries its radius. */
  readonly orbitRadius?: number;
  readonly fromId: string;
  readonly toId: string;
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
}

export type MeasureSceneLabel = (
  nodeId: string,
  text: string,
) => Pick<SceneRect, 'width' | 'height'>;

const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));
export const SCENE_LABEL_CANDIDATE_LIMIT = 4 + 6 * 12 * 4;

/** Root medallion radius: 96px across on wide stages, 80px below 600px. */
export function rootRadiusFor(width: number): number {
  return (width < 600 ? 80 : 96) / 2;
}

export function orbitRadii(
  rect: SceneRect,
  many: boolean,
  inner: boolean,
): { rx: number; ry: number } {
  return {
    rx: Math.max(
      0,
      Math.min(
        rect.width * (many ? (inner ? 0.235 : 0.425) : 0.405),
        rect.width / 2 - 60,
      ),
    ),
    ry: Math.max(
      0,
      Math.min(
        rect.height * (many ? (inner ? 0.225 : 0.385) : 0.365),
        rect.height / 2 - 50,
      ),
    ),
  };
}

const providerName = (id: string | null): string => {
  if (!id) return 'Session';
  return id
    .split(/[-_ ]+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
};

export const NODE_PAD = 14;
export const ROOT_PAD = 28;
export const GAP = 10;
const factors = [1, 0.9, 0.8, 0.7, 0.6, 0.5];
type Body = Pick<SceneNode, 'kind' | 'radius'>;
interface Point extends Body {
  node: CommandWorkNode;
  x: number;
  y: number;
  owner?: Point;
  orbitRadius?: number;
}
export const footprintOf = (p: Body) =>
  p.radius + (p.kind === 'root' ? ROOT_PAD : NODE_PAD);
export const interactionExtentOf = (p: Body) =>
  p.radius + (p.kind === 'root' ? 36 : 22);
export const haloRadiusOf = (p: Body) => 1.9 * p.radius;
export const minDistance = (a: Body, b: Body) =>
  Math.max(
    footprintOf(a) + footprintOf(b) + GAP,
    0.75 * (haloRadiusOf(a) + haloRadiusOf(b)),
  );
const exclusion = (p: Body) =>
  Math.max(footprintOf(p) + 4, interactionExtentOf(p) + 2);
const { cos, sin, round, ceil, max, hypot, atan2, PI } = Math;

export function admit(
  list: readonly CommandWorkNode[],
  selectedId: string | null = null,
  cap = 24,
) {
  const root = list.find((n) => n.parentId === null);
  if (!root) return { admitted: [], excluded: [] };
  const byId = new Map(list.map((node) => [node.id, node]));
  const rest = list.filter((node) => node.id !== root.id);
  const priority = (node: CommandWorkNode): number =>
    node.id === selectedId
      ? 0
      : node.state === 'failed' || node.state === 'awaiting input'
        ? 1
        : node.state === 'completed'
          ? 3
          : 2;
  const visibleIds = new Set<string>();
  for (const { node } of rest
    .map((node, index) => ({ node, index }))
    .sort((a, b) => priority(a.node) - priority(b.node) || a.index - b.index)) {
    const ancestors: string[] = [];
    let parentId = node.parentId;
    let valid = true;
    const visited = new Set([node.id]);
    while (parentId !== root.id) {
      if (!parentId || visited.has(parentId)) {
        valid = false;
        break;
      }
      visited.add(parentId);
      const parent = byId.get(parentId);
      if (!parent) {
        valid = false;
        break;
      }
      ancestors.push(parent.id);
      parentId = parent.parentId;
    }
    if (!valid) continue;
    const needed = [node.id, ...ancestors].filter((id) => !visibleIds.has(id));
    if (visibleIds.size + needed.length > cap - 1) continue;
    for (const id of needed) visibleIds.add(id);
  }
  const visible = rest.filter((node) => visibleIds.has(node.id));
  const excluded = rest.filter((node) => !visibleIds.has(node.id));
  return { admitted: [root, ...visible], excluded };
}

function center(rect: SceneRect) {
  return {
    x: round(rect.x + rect.width / 2),
    y: round(rect.y + rect.height / 2),
  };
}
export function rootReserve(rect: SceneRect): SceneRect | null {
  const { x, y } = center(rect);
  const gap = rootRadiusFor(rect.width) + 38;
  const below = y + gap;
  const top = below + 64 <= rect.y + rect.height - 4 ? below : y - gap - 64;
  return top >= rect.y + 4
    ? { x: x - 98, y: top, width: 196, height: 64 }
    : null;
}
function distanceSquared(x: number, y: number, r: SceneRect) {
  const dx = max(r.x - x, 0, x - r.x - r.width),
    dy = max(r.y - y, 0, y - r.y - r.height);
  return dx * dx + dy * dy;
}

function rank(n: CommandWorkNode) {
  switch (n.state) {
    case 'awaiting input':
    case 'failed':
      return 0;
    case 'starting':
    case 'running':
      return 1;
    case 'completed':
      return 3;
    default:
      return 2;
  }
}

function ringPlan(owner: Body, owned: Body, count: number) {
  const f = footprintOf(owned),
    radii: number[] = [];
  for (
    let radius = minDistance(owner, owned);
    count > 0 && radii.length < 4;
    radius += 2 * f + GAP
  ) {
    radii.push(radius);
    count -= Math.floor(PI / Math.asin((f + GAP / 2) / radius));
  }
  return radii;
}

// Search both sides of the outward ray in increasing angular distance.
function angleAt(dir: number, i: number, count: number) {
  return dir + ((i % 2 ? 1 : -1) * ceil(i / 2) * 2 * PI) / count;
}

function solve(list: CommandWorkNode[], rect: SceneRect) {
  const root: Point = {
    node: list[0],
    ...center(rect),
    radius: rootRadiusFor(rect.width),
    kind: 'root',
  };
  const left = rect.x + 8,
    right = rect.x + rect.width - 8,
    top = rect.y + 6,
    bottom = rect.y + rect.height - 6;
  const reserve = rootReserve(rect);
  const kids = new Map<string, CommandWorkNode[]>();
  for (const n of list) {
    if (n.parentId === null) continue;
    const siblings = kids.get(n.parentId) ?? [];
    siblings.push(n);
    kids.set(n.parentId, siblings);
  }
  const children = (node: CommandWorkNode) => kids.get(node.id) ?? [];
  const tops = children(root.node);
  const anchors = tops.map((node, i) => {
    const many = tops.length > 8,
      inner = many && i < 8;
    const count = inner ? 8 : many ? tops.length - 8 : tops.length;
    const angle = -PI / 2 + ((many && !inner ? i - 8 : i) * 2 * PI) / count;
    const { rx, ry } = orbitRadii(rect, many, inner);
    return { node, x: root.x + rx * cos(angle), y: root.y + ry * sin(angle) };
  });
  function inside(p: Point) {
    const f = footprintOf(p);
    return (
      p.x >= left + f && p.x <= right - f && p.y >= top + f && p.y <= bottom - f
    );
  }
  if (!inside(root)) return { placed: [], unplaced: list };
  function rings(factor: number) {
    const owned: Body = { kind: 'delegate', radius: 24 * factor };
    const placed: Point[] = [
      root,
      ...anchors.map((a) => ({
        ...a,
        kind: 'delegate' as const,
        radius: 29 * factor,
      })),
    ];
    const ext = placed.map((p, i) => {
      const count = children(p.node).length;
      return i && count
        ? (ringPlan(p, owned, count).at(-1) ?? 0) + footprintOf(owned)
        : 0;
    });
    for (let pass = 0; pass < 40; pass++) {
      let moved = false;
      for (let i = 1; i < placed.length; i++) {
        const p = placed[i];
        for (let j = 0; j < placed.length; j++) {
          if (i === j) continue;
          const q = placed[j],
            need =
              minDistance(p, q) +
              (j === 0 ? ext[i] * 0.55 : (ext[i] + ext[j]) * 0.5);
          const dx = p.x - q.x,
            dy = p.y - q.y,
            d = hypot(dx, dy);
          if (d >= need) continue;
          const push = (need - d) * (j === 0 ? 1 : 0.5);
          p.x += (d ? dx / d : cos(i)) * push;
          p.y += (d ? dy / d : sin(i)) * push;
          moved = true;
        }
        const pad = footprintOf(p) + ext[i] * 0.4;
        p.x = clamp(p.x, left + pad, right - pad);
        p.y = clamp(p.y, top + pad, bottom - pad);
      }
      if (!moved) break;
    }
    // The growing queue includes every level of ownership.
    for (let i = 1; i < placed.length; i++) {
      const owner = placed[i],
        siblings = children(owner.node);
      const radii = ringPlan(owner, owned, siblings.length);
      const dir = atan2(owner.y - root.y, owner.x - root.x);
      for (const node of siblings) {
        const p: Point = { node, ...owned, owner, x: 0, y: 0 };
        search: for (const r of radii) {
          for (let step = 0; step < 72; step++) {
            const angle = angleAt(dir, step, 72);
            p.x = owner.x + r * cos(angle);
            p.y = owner.y + r * sin(angle);
            if (
              inside(p) &&
              placed.every(
                (o) => hypot(p.x - o.x, p.y - o.y) >= minDistance(p, o),
              )
            ) {
              p.orbitRadius = r;
              break search;
            }
          }
        }
        if (!p.orbitRadius) return null;
        placed.push(p);
      }
    }
    for (let i = 0; i < placed.length; i++) {
      const p = placed[i];
      p.x = round(p.x);
      p.y = round(p.y);
      if (
        !inside(p) ||
        (i && reserve && distanceSquared(p.x, p.y, reserve) < exclusion(p) ** 2)
      )
        return null;
      for (let j = 0; j < i; j++) {
        const q = placed[j];
        if (hypot(p.x - q.x, p.y - q.y) < minDistance(p, q) - 0.5) return null;
      }
    }
    return placed;
  }
  for (const factor of factors) {
    const placed = rings(factor);
    if (placed) return { placed, unplaced: [] };
  }

  const clusters = anchors.map((a) => {
    const subtree = [a.node];
    for (const node of subtree) subtree.push(...children(node));
    return { ...a, size: subtree.length, best: Math.min(...subtree.map(rank)) };
  });
  function pack(factor: number, skip: boolean) {
    const placed = [root],
      unplaced: CommandWorkNode[] = [];
    function near(
      p: Point,
      ax: number,
      ay: number,
      dir: number,
      start: number,
    ) {
      const f = footprintOf(p),
        clearance = exclusion(p) ** 2;
      const distances = placed.map((o) => minDistance(p, o) ** 2);
      const reach = hypot(
        max(ax - left, right - ax),
        max(ay - top, bottom - ay),
      );
      for (let rho = start; rho <= reach; rho += 3) {
        const count = max(1, ceil((2 * PI * rho) / 3));
        shell: for (let s = 0; s < count; s++) {
          const angle = angleAt(dir, s, count),
            x = round(ax + rho * cos(angle)),
            y = round(ay + rho * sin(angle));
          if (x < left + f || x > right - f || y < top + f || y > bottom - f)
            continue;
          if (reserve && distanceSquared(x, y, reserve) < clearance) continue;
          for (let i = 0; i < placed.length; i++) {
            const dx = x - placed[i].x,
              dy = y - placed[i].y;
            if (dx * dx + dy * dy < distances[i]) continue shell;
          }
          p.x = x;
          p.y = y;
          placed.push(p);
          return true;
        }
      }
      return false;
    }
    function lose(node: CommandWorkNode) {
      unplaced.push(node);
      children(node).forEach(lose);
    }
    clusters.sort(
      (a, b) =>
        (skip
          ? a.best - b.best || b.size - a.size
          : b.size - a.size || a.best - b.best) ||
        (a.node.id < b.node.id ? -1 : 1),
    );
    for (const { node, x, y } of clusters) {
      const p: Point = { node, kind: 'delegate', radius: 29 * factor, x, y };
      if (!near(p, x, y, atan2(y - root.y, x - root.x), 0)) {
        if (!skip) return null;
        lose(node);
        continue;
      }
      const queue = [p];
      for (const owner of queue) {
        const parent = owner.owner ?? root;
        const dir = atan2(owner.y - parent.y, owner.x - parent.x);
        for (const child of children(owner.node)) {
          const q: Point = {
            node: child,
            kind: 'delegate',
            radius: 24 * factor,
            owner,
            x: 0,
            y: 0,
          };
          if (near(q, owner.x, owner.y, dir, minDistance(q, owner)))
            queue.push(q);
          else if (skip) lose(child);
          else return null;
        }
      }
    }
    return { placed, unplaced };
  }
  for (const factor of factors) {
    const packed = pack(factor, false);
    if (packed) return packed;
  }
  return pack(0.5, true) ?? { placed: [], unplaced: list };
}

function findPlate(
  p: Point,
  width: number,
  height: number,
  rect: SceneRect,
  placed: Point[],
  used: SceneRect[],
) {
  const gap = exclusion(p) + 2;
  const bases = [
    [p.x - width / 2, p.y + gap],
    [p.x + gap, p.y - height / 2],
    [p.x - gap - width, p.y - height / 2],
    [p.x - width / 2, p.y - gap - height],
  ];
  const reserve = p.kind === 'root' ? rootReserve(rect) : null;
  if (reserve && width <= reserve.width && height <= reserve.height) {
    bases[0] = [
      p.x - width / 2,
      reserve.y > p.y ? reserve.y : reserve.y + reserve.height - height,
    ];
  }
  for (const radius of [0, 18, 36, 54, 72, 96, 120]) {
    for (const [bx, by] of bases) {
      for (let step = 0; step < (radius ? 12 : 1); step++) {
        const angle = (step * PI) / 6;
        const x = round(bx + cos(angle) * radius),
          y = round(by + sin(angle) * radius);
        if (
          x < rect.x + 4 ||
          y < rect.y + 4 ||
          x + width > rect.x + rect.width - 4 ||
          y + height > rect.y + rect.height - 4
        )
          continue;
        if (
          used.some(
            (r) =>
              x < r.x + r.width + 12 &&
              x + width + 12 > r.x &&
              y < r.y + r.height + 12 &&
              y + height + 12 > r.y,
          )
        )
          continue;
        const candidate = { x, y, width, height };
        if (
          placed.every(
            (o) => distanceSquared(o.x, o.y, candidate) >= exclusion(o) ** 2,
          )
        )
          return candidate;
      }
    }
  }
  return null;
}

/** Stable geometry and measured labels. Call only when projection or viewport changes. */
export function layoutScene(
  projection: ProjectionResult,
  viewport: SceneViewport,
  measure: MeasureSceneLabel,
  selectedId: string | null = null,
  pinnedId: string | null = null,
): SceneLayout {
  const { admitted, excluded } = admit(projection.nodes, selectedId);
  const rect = viewport.sceneRect ?? { x: 0, y: 0, ...viewport };
  const { placed, unplaced } = admitted.length
    ? solve(admitted, rect)
    : { placed: [], unplaced: [] };
  const byId = new Map(admitted.map((n) => [n.id, n]));
  const hidden = [...excluded, ...unplaced];
  const overflowCompleted = hidden.filter(
    (n) => n.state === 'completed',
  ).length;
  const overflowOther = hidden.length - overflowCompleted;
  const priority = (p: Point) =>
    p.kind === 'root'
      ? 0
      : p.node.id === selectedId || p.node.id === pinnedId
        ? 1
        : p.node.state === 'awaiting input'
          ? 2
          : 3 + rank(p.node);
  const order = placed
    .map((point, index) => ({ point, index }))
    .sort(
      ({ point: a }, { point: b }) =>
        priority(a) - priority(b) ||
        (priority(a) >= 4
          ? (b.node.updatedAt ?? b.node.startedAt ?? 0) -
            (a.node.updatedAt ?? a.node.startedAt ?? 0)
          : 0),
    );
  const used: SceneRect[] = [];
  const nodes: SceneNode[] = [];
  let ordinary = 0;
  for (const { point, index } of order) {
    const { node, x, y, radius, kind } = point;
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    const label =
      !viewport.sceneRect && node.kind === 'child'
        ? `${providerName(parent?.providerId ?? null)} · ${node.label}`
        : node.label;
    const size = measure(node.id, label);
    const must = priority(point) < 4;
    let labelRect =
      must || ordinary < 12
        ? findPlate(
            point,
            ceil(size.width),
            ceil(size.height),
            rect,
            placed,
            used,
          )
        : null;
    let compact = false;
    if (!labelRect && must) {
      labelRect = findPlate(point, 44, 44, rect, placed, used);
      compact = !!labelRect;
    }
    if (labelRect) {
      used.push(labelRect);
      if (!must) ordinary++;
    }
    nodes[index] = {
      node,
      x,
      y,
      radius,
      kind,
      scale: kind === 'root' ? 1 : radius / 29,
      label,
      labelRect,
      compact,
    };
  }

  const tethers: SceneTether[] = [];
  const orbits = new Set<string>();
  for (const { node, x, y, owner, orbitRadius } of placed) {
    if (!owner) continue;
    const key = owner.node.id + ':' + orbitRadius;
    tethers.push({
      fromId: node.id,
      toId: owner.node.id,
      fromX: x,
      fromY: y,
      toX: owner.x,
      toY: owner.y,
      ...(orbitRadius && !orbits.has(key) ? { orbitRadius } : {}),
    });
    orbits.add(key);
  }
  return {
    nodes,
    tethers,
    orbitCount: placed.filter((p) => !p.owner && p.kind === 'delegate').length,
    unplaced: unplaced.map((n) => n.id),
    overflowCompleted,
    overflowOther,
    overflowChip:
      overflowCompleted || overflowOther
        ? {
            text: [
              overflowCompleted ? `+${overflowCompleted} completed` : '',
              overflowOther ? `+${overflowOther} more` : '',
            ]
              .filter(Boolean)
              .join(' · '),
            x: viewport.width - 100,
            y: viewport.height - 50,
          }
        : null,
  };
}
