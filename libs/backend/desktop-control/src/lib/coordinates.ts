import type {
  CaptureResult,
  LogicalPoint,
  LogicalRect,
  MonitorInfo,
  PhysicalRect,
} from '@ptah-extension/desktop-control-contracts';

/** Physical pixels relative to a monitor's top-left corner. */
export interface PhysicalPoint {
  readonly x: number;
  readonly y: number;
}

const SNAP_EPSILON_MULTIPLIER = 32;
const MAX_SNAP_TOLERANCE = 0.25;
const RECT_EDGE_EPSILON_MULTIPLIER = 32;
const MAX_RECT_EDGE_TOLERANCE = 1e-6;

/** The end-edge allowance never exceeds this share of one physical pixel. */
const MAX_PIXEL_FRACTION_TOLERANCE = 0.25;

function rectEndEdgeTolerance(
  outerOrigin: number,
  outerSize: number,
  innerOrigin: number,
  innerSize: number,
  scaleFactor: number | undefined,
): number {
  const pixelCap =
    scaleFactor !== undefined && Number.isFinite(scaleFactor) && scaleFactor > 0
      ? MAX_PIXEL_FRACTION_TOLERANCE / scaleFactor
      : MAX_RECT_EDGE_TOLERANCE;
  const magnitude = Math.max(
    1,
    Math.abs(outerOrigin),
    Math.abs(outerSize),
    Math.abs(innerOrigin),
    Math.abs(innerSize),
  );
  return Math.min(
    MAX_RECT_EDGE_TOLERANCE,
    pixelCap,
    RECT_EDGE_EPSILON_MULTIPLIER * Number.EPSILON * magnitude,
  );
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function snapNearInteger(
  value: number,
  scaleFactor: number,
  magnitude: number,
): number {
  const nearest = Math.round(value);
  const tolerance = Math.min(
    MAX_SNAP_TOLERANCE,
    SNAP_EPSILON_MULTIPLIER *
      Number.EPSILON *
      Math.max(1, magnitude) *
      Math.max(1, scaleFactor),
  );
  return Math.abs(value - nearest) <= tolerance
    ? normalizeZero(nearest)
    : value;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return normalizeZero(min);
  if (value > max) return normalizeZero(max);
  return normalizeZero(value);
}

/**
 * Finds the monitor containing `point` using half-open bounds:
 * `[x, x + width)` and `[y, y + height)`.
 */
export function monitorAt<T extends { readonly bounds: LogicalRect }>(
  monitors: readonly T[],
  point: LogicalPoint,
): T | undefined {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return undefined;
  }
  return monitors.find((monitor) => {
    const { x, y, width, height } = monitor.bounds;
    if (width <= 0 || height <= 0) {
      return false;
    }
    return (
      point.x >= x &&
      point.x < x + width &&
      point.y >= y &&
      point.y < y + height
    );
  });
}

/**
 * Returns `true` when `inner` is non-empty and lies completely inside `outer`
 * under half-open bounds. The end edges allow a small floating-point error that
 * stays below a quarter of one physical pixel when `scaleFactor` is given.
 */
export function isRectInside(
  outer: LogicalRect,
  inner: LogicalRect,
  scaleFactor?: number,
): boolean {
  if (
    !Number.isFinite(outer.x) ||
    !Number.isFinite(outer.y) ||
    !Number.isFinite(outer.width) ||
    !Number.isFinite(outer.height) ||
    !Number.isFinite(inner.x) ||
    !Number.isFinite(inner.y) ||
    !Number.isFinite(inner.width) ||
    !Number.isFinite(inner.height)
  ) {
    return false;
  }
  if (outer.width <= 0 || outer.height <= 0) {
    return false;
  }
  if (inner.width <= 0 || inner.height <= 0) {
    return false;
  }
  if (inner.x < outer.x || inner.y < outer.y) {
    return false;
  }
  if (inner.x >= outer.x + outer.width || inner.y >= outer.y + outer.height) {
    return false;
  }

  const relStartX = inner.x - outer.x;
  const relStartY = inner.y - outer.y;
  if (relStartX >= outer.width || relStartY >= outer.height) {
    return false;
  }

  const relEndX = relStartX + inner.width;
  const relEndY = relStartY + inner.height;
  const tolX = rectEndEdgeTolerance(
    outer.x,
    outer.width,
    inner.x,
    inner.width,
    scaleFactor,
  );
  const tolY = rectEndEdgeTolerance(
    outer.y,
    outer.height,
    inner.y,
    inner.height,
    scaleFactor,
  );

  return relEndX <= outer.width + tolX && relEndY <= outer.height + tolY;
}

/**
 * Converts a global logical point into monitor-relative physical pixel coordinates
 * (floored and clamped to `[0, physicalSize - 1]`).
 */
export function toMonitorPhysical(
  monitor: Pick<MonitorInfo, 'bounds' | 'physicalSize' | 'scaleFactor'>,
  point: LogicalPoint,
): PhysicalPoint {
  const maxX = Math.max(0, monitor.physicalSize.width - 1);
  const maxY = Math.max(0, monitor.physicalSize.height - 1);
  const relX = snapNearInteger(
    (point.x - monitor.bounds.x) * monitor.scaleFactor,
    monitor.scaleFactor,
    Math.max(Math.abs(point.x), Math.abs(monitor.bounds.x)),
  );
  const relY = snapNearInteger(
    (point.y - monitor.bounds.y) * monitor.scaleFactor,
    monitor.scaleFactor,
    Math.max(Math.abs(point.y), Math.abs(monitor.bounds.y)),
  );
  return {
    x: clamp(Math.floor(relX), 0, maxX),
    y: clamp(Math.floor(relY), 0, maxY),
  };
}

/**
 * Converts a global logical rectangle into a monitor-relative physical pixel
 * rectangle (flooring the start, ceiling the end, clamped to `[0, physicalSize]`).
 */
export function rectToMonitorPhysical(
  monitor: Pick<MonitorInfo, 'bounds' | 'physicalSize' | 'scaleFactor'>,
  region: LogicalRect,
): PhysicalRect {
  const rightLogical = region.x + region.width;
  const bottomLogical = region.y + region.height;
  const relLeft = snapNearInteger(
    (region.x - monitor.bounds.x) * monitor.scaleFactor,
    monitor.scaleFactor,
    Math.max(Math.abs(region.x), Math.abs(monitor.bounds.x)),
  );
  const relTop = snapNearInteger(
    (region.y - monitor.bounds.y) * monitor.scaleFactor,
    monitor.scaleFactor,
    Math.max(Math.abs(region.y), Math.abs(monitor.bounds.y)),
  );
  const relRight = snapNearInteger(
    (rightLogical - monitor.bounds.x) * monitor.scaleFactor,
    monitor.scaleFactor,
    Math.max(
      Math.abs(region.x),
      Math.abs(region.width),
      Math.abs(rightLogical),
      Math.abs(monitor.bounds.x),
    ),
  );
  const relBottom = snapNearInteger(
    (bottomLogical - monitor.bounds.y) * monitor.scaleFactor,
    monitor.scaleFactor,
    Math.max(
      Math.abs(region.y),
      Math.abs(region.height),
      Math.abs(bottomLogical),
      Math.abs(monitor.bounds.y),
    ),
  );

  const left = clamp(Math.floor(relLeft), 0, monitor.physicalSize.width);
  const top = clamp(Math.floor(relTop), 0, monitor.physicalSize.height);
  const right = clamp(Math.ceil(relRight), left, monitor.physicalSize.width);
  const bottom = clamp(Math.ceil(relBottom), top, monitor.physicalSize.height);

  return {
    x: left,
    y: top,
    width: normalizeZero(right - left),
    height: normalizeZero(bottom - top),
  };
}

/**
 * Converts a pixel coordinate inside `capture` back into global logical contract space:
 * `logical = monitorOrigin + (raster.xy + pixel) / scaleFactor`.
 */
export function capturePixelToLogical(
  capture: Pick<CaptureResult, 'monitorOrigin' | 'raster' | 'scaleFactor'>,
  pixel: PhysicalPoint,
): LogicalPoint {
  const x =
    capture.monitorOrigin.x +
    (capture.raster.x + pixel.x) / capture.scaleFactor;
  const y =
    capture.monitorOrigin.y +
    (capture.raster.y + pixel.y) / capture.scaleFactor;
  return {
    x: normalizeZero(x),
    y: normalizeZero(y),
  };
}

/**
 * Translates all monitor bounds so the primary monitor's top-left corner sits at `(0, 0)`.
 * Preserves relative positions; returns a fresh array when rebasing or normalizing.
 */
export function rebaseToPrimary<
  T extends { readonly isPrimary: boolean; readonly bounds: LogicalRect },
>(monitors: readonly T[]): readonly T[] {
  const primary = monitors.find((monitor) => monitor.isPrimary);
  const offsetX = primary ? primary.bounds.x : 0;
  const offsetY = primary ? primary.bounds.y : 0;

  return monitors.map((monitor) => ({
    ...monitor,
    bounds: {
      x: normalizeZero(monitor.bounds.x - offsetX),
      y: normalizeZero(monitor.bounds.y - offsetY),
      width: monitor.bounds.width,
      height: monitor.bounds.height,
    },
  }));
}
