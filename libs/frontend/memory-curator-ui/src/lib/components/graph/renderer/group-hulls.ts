/**
 * Geometry of the group hulls and their name chips. Pure: no canvas, no Sigma.
 * It runs once per rendered frame, so the functions write into buffers that
 * the caller owns and allocate nothing.
 *
 * Points are interleaved viewport pixels: `[x0, y0, x1, y1, ...]`.
 */

/** Part of a canvas path that a hull outline needs. */
export interface HullPath {
  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
  ): void;
}

export interface HullBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export type ChipPlacement = 'full' | 'short' | 'hidden';

/** A name chip. `x` is its centre and `y` its top edge, in viewport pixels. */
export interface HullChip {
  /** Width with the full name, and with the shortened name. */
  readonly fullWidth: number;
  readonly shortWidth: number;
  x: number;
  y: number;
  placement: ChipPlacement;
}

export const CHIP_HEIGHT = 20;
/** Empty space (px) between two chips, and between a chip and the canvas edge. */
export const CHIP_GAP = 4;

/**
 * Convex hull by gift wrapping, in order of increasing angle. Writes point
 * indices to `out` (which must hold `count` entries) and returns how many.
 * Points on an edge and duplicates are left out, so one distinct point gives
 * 1 and points on one line give their 2 ends.
 */
export function convexHull(
  points: Float64Array,
  count: number,
  out: Uint32Array,
): number {
  if (count === 0) return 0;
  let start = 0;
  for (let i = 1; i < count; i++) {
    const dx = points[i * 2] - points[start * 2];
    if (dx < 0 || (dx === 0 && points[i * 2 + 1] < points[start * 2 + 1]))
      start = i;
  }
  let size = 0;
  let current = start;
  while (size < count) {
    out[size++] = current;
    const x = points[current * 2];
    const y = points[current * 2 + 1];
    let next = -1;
    let nextDx = 0;
    let nextDy = 0;
    for (let i = 0; i < count; i++) {
      const dx = points[i * 2] - x;
      const dy = points[i * 2 + 1] - y;
      if (dx === 0 && dy === 0) continue;
      const cross = nextDx * dy - nextDy * dx;
      if (
        next < 0 ||
        cross < 0 ||
        (cross === 0 && dx * dx + dy * dy > nextDx * nextDx + nextDy * nextDy)
      ) {
        next = i;
        nextDx = dx;
        nextDy = dy;
      }
    }
    if (
      next < 0 ||
      (points[next * 2] === points[start * 2] &&
        points[next * 2 + 1] === points[start * 2 + 1])
    )
      break;
    current = next;
  }
  return size;
}

/**
 * Traces the hull grown by `padding` on every side: one arc per corner, which
 * a canvas path joins with straight lines. One point gives a circle and two
 * points give a capsule. The caller begins and closes the path.
 */
export function tracePaddedHull(
  path: HullPath,
  points: Float64Array,
  hull: Uint32Array,
  size: number,
  padding: number,
): void {
  if (size === 1) {
    path.arc(
      points[hull[0] * 2],
      points[hull[0] * 2 + 1],
      padding,
      0,
      Math.PI * 2,
    );
    return;
  }
  for (let i = 0; i < size; i++) {
    const previous = hull[(i + size - 1) % size];
    const corner = hull[i];
    const next = hull[(i + 1) % size];
    path.arc(
      points[corner * 2],
      points[corner * 2 + 1],
      padding,
      outwardAngle(points, previous, corner),
      outwardAngle(points, corner, next),
    );
  }
}

/** Direction that points out of the hull from the edge `from` to `to`. */
function outwardAngle(points: Float64Array, from: number, to: number): number {
  return Math.atan2(
    points[from * 2] - points[to * 2],
    points[to * 2 + 1] - points[from * 2 + 1],
  );
}

/** Writes the bounds of the padded hull to `out`. */
export function paddedBounds(
  points: Float64Array,
  hull: Uint32Array,
  size: number,
  padding: number,
  out: HullBounds,
): void {
  out.minX = out.minY = Infinity;
  out.maxX = out.maxY = -Infinity;
  for (let i = 0; i < size; i++) {
    const x = points[hull[i] * 2];
    const y = points[hull[i] * 2 + 1];
    if (x - padding < out.minX) out.minX = x - padding;
    if (x + padding > out.maxX) out.maxX = x + padding;
    if (y - padding < out.minY) out.minY = y - padding;
    if (y + padding > out.maxY) out.maxY = y + padding;
  }
}

/**
 * Puts the chip on the top edge of its hull and keeps it inside the canvas. A
 * hull outside the canvas hides its chip.
 */
export function anchorChip(
  chip: HullChip,
  bounds: HullBounds,
  width: number,
  height: number,
): void {
  if (
    !(bounds.maxX > 0 && bounds.minX < width) ||
    !(bounds.maxY > 0 && bounds.minY < height)
  ) {
    chip.placement = 'hidden';
    return;
  }
  const half = chip.fullWidth / 2 + CHIP_GAP;
  chip.x = clamp((bounds.minX + bounds.maxX) / 2, half, width - half);
  chip.y = clamp(
    bounds.minY - CHIP_HEIGHT / 2,
    CHIP_GAP,
    height - CHIP_HEIGHT - CHIP_GAP,
  );
  chip.placement = 'full';
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Resolves chips that collide. `chips` is in order of priority (largest group
 * first): a chip that hits an earlier one gets its short name, or hides when
 * the short name does not fit either.
 */
export function resolveChipCollisions(chips: readonly HullChip[]): void {
  for (let i = 0; i < chips.length; i++) {
    const chip = chips[i];
    if (chip.placement === 'hidden') continue;
    if (!hitsEarlierChip(chips, i, chip.fullWidth)) continue;
    chip.placement =
      chip.shortWidth < chip.fullWidth &&
      !hitsEarlierChip(chips, i, chip.shortWidth)
        ? 'short'
        : 'hidden';
  }
}

export function chipWidth(chip: HullChip): number {
  return chip.placement === 'short' ? chip.shortWidth : chip.fullWidth;
}

function hitsEarlierChip(
  chips: readonly HullChip[],
  index: number,
  width: number,
): boolean {
  const { x, y } = chips[index];
  for (let i = 0; i < index; i++) {
    const other = chips[i];
    if (
      other.placement !== 'hidden' &&
      Math.abs(other.x - x) < (chipWidth(other) + width) / 2 + CHIP_GAP &&
      Math.abs(other.y - y) < CHIP_HEIGHT + CHIP_GAP
    )
      return true;
  }
  return false;
}
