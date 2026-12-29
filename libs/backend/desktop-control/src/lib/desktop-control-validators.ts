import type {
  BackendCapability,
  BackendCapture,
  BackendErrorCode,
  BackendMonitor,
  CaptureRegionParams,
  CaptureResult,
  CaptureScreenParams,
  ClickParams,
  DesktopErrorCode,
  DesktopOperation,
  DragParams,
  LogicalPoint,
  LogicalRect,
  MovePointerParams,
  PointerButton,
  PressKeysParams,
  Result,
  ScrollParams,
  SessionHandle,
  TypeTextParams,
} from '@ptah-extension/desktop-control-contracts';
import { createDesktopError } from './messages';
import {
  MAX_MONITORS,
  MAX_MONITOR_SIZE,
  MONITOR_ID_PATTERN,
} from './operations';

export const MAX_SCROLL_DELTA = 10_000;
export const MIN_DRAG_POINTS = 2;
export const MAX_DRAG_POINTS = 256;
export const MIN_KEYS = 1;
export const MAX_KEYS = 8;
export const MAX_KEY_LENGTH = 32;
export const MAX_TEXT_LENGTH = 10_000;

export const VALID_BACKEND_CAPABILITIES: ReadonlySet<BackendCapability> =
  Object.freeze(
    new Set<BackendCapability>([
      true,
      'no-backend',
      'not-implemented',
      'backend-unavailable',
    ]),
  );

export const VALID_BACKEND_ERROR_CODES: ReadonlySet<BackendErrorCode> =
  Object.freeze(
    new Set<BackendErrorCode>([
      'unsupported',
      'monitor-not-found',
      'consent-required',
      'session-invalid',
      'backend-failure',
    ]),
  );

export const VALID_POINTER_BUTTONS: ReadonlySet<PointerButton> = Object.freeze(
  new Set<PointerButton>(['left', 'middle', 'right']),
);

const VALID_MIME_TYPES: ReadonlySet<CaptureResult['mimeType']> = Object.freeze(
  new Set<CaptureResult['mimeType']>(['image/png', 'image/jpeg']),
);

export interface ValidatedCapture {
  readonly capture: BackendCapture;
  readonly isFullMonitor: boolean;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isValidSize(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0 && value <= MAX_MONITOR_SIZE;
}

export function isValidPhysicalSize(value: unknown): value is number {
  return isValidSize(value) && Number.isInteger(value);
}

export function isBackendCapability(
  value: unknown,
): value is BackendCapability {
  return VALID_BACKEND_CAPABILITIES.has(value as BackendCapability);
}

export function isBackendErrorCode(value: unknown): value is BackendErrorCode {
  return VALID_BACKEND_ERROR_CODES.has(value as BackendErrorCode);
}

export function copyLogicalPoint(raw: unknown): LogicalPoint | undefined {
  if (!isRecord(raw)) return undefined;
  const { x, y } = raw;
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return undefined;
  return { x, y };
}

export function copyLogicalRect(raw: unknown): LogicalRect | undefined {
  if (!isRecord(raw)) return undefined;
  const { x, y, width, height } = raw;
  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isFiniteNumber(width) ||
    !isFiniteNumber(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return undefined;
  }
  return { x, y, width, height };
}

export function validateAndCopyMonitor(
  raw: unknown,
): BackendMonitor | undefined {
  if (!isRecord(raw)) return undefined;
  const nativeId = raw['nativeId'];
  const isPrimary = raw['isPrimary'];
  const scaleFactor = raw['scaleFactor'];
  const rawBounds = raw['bounds'];
  const rawPhysicalSize = raw['physicalSize'];

  if (typeof nativeId !== 'string' || nativeId.trim().length === 0) {
    return undefined;
  }
  if (typeof isPrimary !== 'boolean') return undefined;
  if (!isFiniteNumber(scaleFactor) || scaleFactor <= 0) {
    return undefined;
  }

  if (!isRecord(rawBounds)) return undefined;
  const bx = rawBounds['x'];
  const by = rawBounds['y'];
  const bw = rawBounds['width'];
  const bh = rawBounds['height'];
  if (
    !isFiniteNumber(bx) ||
    !isFiniteNumber(by) ||
    !isValidSize(bw) ||
    !isValidSize(bh)
  ) {
    return undefined;
  }

  if (!isRecord(rawPhysicalSize)) return undefined;
  const pw = rawPhysicalSize['width'];
  const ph = rawPhysicalSize['height'];
  if (!isValidPhysicalSize(pw) || !isValidPhysicalSize(ph)) {
    return undefined;
  }

  return Object.freeze({
    nativeId,
    isPrimary,
    bounds: Object.freeze({
      x: bx,
      y: by,
      width: bw,
      height: bh,
    }),
    physicalSize: Object.freeze({
      width: pw,
      height: ph,
    }),
    scaleFactor,
  });
}

export function validateAndCopyCapture(
  raw: unknown,
  monitor: BackendMonitor,
): ValidatedCapture | undefined {
  if (!isRecord(raw)) return undefined;
  const mimeType = raw['mimeType'];
  if (!VALID_MIME_TYPES.has(mimeType as CaptureResult['mimeType'])) {
    return undefined;
  }
  const rawData = raw['data'];
  if (!(rawData instanceof Uint8Array)) {
    return undefined;
  }
  const dataCopy = new Uint8Array(rawData);
  if (dataCopy.byteLength === 0) {
    return undefined;
  }

  const raster = raw['raster'];
  if (!isRecord(raster)) return undefined;
  const x = raster['x'];
  const y = raster['y'];
  const width = raster['width'];
  const height = raster['height'];
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    !Number.isInteger(width) ||
    !Number.isInteger(height)
  ) {
    return undefined;
  }
  if (
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > monitor.physicalSize.width ||
    y + height > monitor.physicalSize.height
  ) {
    return undefined;
  }

  const isFullMonitor =
    x === 0 &&
    y === 0 &&
    width === monitor.physicalSize.width &&
    height === monitor.physicalSize.height;

  return {
    capture: {
      raster: { x, y, width, height },
      mimeType: mimeType as CaptureResult['mimeType'],
      data: dataCopy,
    },
    isFullMonitor,
  };
}

export function fail<T>(
  code: DesktopErrorCode,
  operation: DesktopOperation,
  holderLabel?: string,
): Result<T> {
  return {
    ok: false,
    error: createDesktopError(
      code,
      operation,
      undefined,
      undefined,
      holderLabel,
    ),
  };
}

export function parseArgs<T>(
  operation: DesktopOperation,
  reader: () => T | undefined,
): Result<T> {
  try {
    const parsed = reader();
    if (parsed === undefined) {
      return fail('invalid-argument', operation);
    }
    return { ok: true, value: parsed };
  } catch {
    return fail('invalid-argument', operation);
  }
}

export function capMonitorsKeepingPrimary(
  monitors: readonly BackendMonitor[],
): readonly BackendMonitor[] {
  if (monitors.length <= MAX_MONITORS) {
    return monitors;
  }
  const primaryIndex = monitors.findIndex((monitor) => monitor.isPrimary);
  if (primaryIndex < 0 || primaryIndex < MAX_MONITORS) {
    return monitors.slice(0, MAX_MONITORS);
  }
  return [...monitors.slice(0, MAX_MONITORS - 1), monitors[primaryIndex]];
}

export function isValidSession(session: SessionHandle): boolean {
  return typeof session === 'string' && session.trim().length > 0;
}

export function abortedErrorCode(
  signal: AbortSignal,
): 'paused-for-user' | 'revoked' {
  return signal.reason === 'paused-for-user' ? 'paused-for-user' : 'revoked';
}

export function parseCaptureScreenArgs(
  params: CaptureScreenParams,
): Result<string> {
  return parseArgs('captureScreen', () => {
    if (!isRecord(params)) return undefined;
    const monitorId = params['monitorId'];
    return typeof monitorId === 'string' && MONITOR_ID_PATTERN.test(monitorId)
      ? monitorId
      : undefined;
  });
}

export function parseCaptureRegionArgs(
  params: CaptureRegionParams,
): Result<{ readonly monitorId: string; readonly region: LogicalRect }> {
  return parseArgs('captureRegion', () => {
    if (!isRecord(params)) return undefined;
    const monitorId = params['monitorId'];
    if (typeof monitorId !== 'string' || !MONITOR_ID_PATTERN.test(monitorId)) {
      return undefined;
    }
    const region = copyLogicalRect(params['region']);
    return region ? { monitorId, region } : undefined;
  });
}

export function parseMovePointerArgs(
  params: MovePointerParams,
): Result<LogicalPoint> {
  return parseArgs('movePointer', () =>
    isRecord(params) ? copyLogicalPoint(params['point']) : undefined,
  );
}

export function parseClickArgs(params: ClickParams): Result<ClickParams> {
  return parseArgs('click', () => {
    if (!isRecord(params)) return undefined;
    const button = params['button'];
    const clickCount = params['clickCount'];
    if (
      !VALID_POINTER_BUTTONS.has(button as PointerButton) ||
      typeof clickCount !== 'number' ||
      !Number.isInteger(clickCount) ||
      clickCount < 1 ||
      clickCount > 3
    ) {
      return undefined;
    }
    return { button: button as PointerButton, clickCount };
  });
}

export function parseScrollArgs(params: ScrollParams): Result<ScrollParams> {
  return parseArgs('scroll', () => {
    if (!isRecord(params)) return undefined;
    const deltaX = params['deltaX'];
    const deltaY = params['deltaY'];
    if (
      typeof deltaX !== 'number' ||
      !Number.isFinite(deltaX) ||
      typeof deltaY !== 'number' ||
      !Number.isFinite(deltaY) ||
      Math.abs(deltaX) > MAX_SCROLL_DELTA ||
      Math.abs(deltaY) > MAX_SCROLL_DELTA ||
      (deltaX === 0 && deltaY === 0)
    ) {
      return undefined;
    }
    return { deltaX, deltaY };
  });
}

export function parseDragArgs(params: DragParams): Result<DragParams> {
  return parseArgs('drag', () => {
    if (!isRecord(params)) return undefined;
    const button = params['button'];
    const rawPath = params['path'];
    if (
      !VALID_POINTER_BUTTONS.has(button as PointerButton) ||
      !Array.isArray(rawPath) ||
      rawPath.length < MIN_DRAG_POINTS ||
      rawPath.length > MAX_DRAG_POINTS
    ) {
      return undefined;
    }
    const path: LogicalPoint[] = [];
    for (const rawPoint of rawPath) {
      const point = copyLogicalPoint(rawPoint);
      if (!point) return undefined;
      path.push(point);
    }
    return { button: button as PointerButton, path };
  });
}

export function parsePressKeysArgs(
  params: PressKeysParams,
): Result<PressKeysParams> {
  return parseArgs('pressKeys', () => {
    if (!isRecord(params)) return undefined;
    const rawKeys = params['keys'];
    if (
      !Array.isArray(rawKeys) ||
      rawKeys.length < MIN_KEYS ||
      rawKeys.length > MAX_KEYS
    ) {
      return undefined;
    }
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const rawKey of rawKeys) {
      if (
        typeof rawKey !== 'string' ||
        rawKey.length === 0 ||
        rawKey.length > MAX_KEY_LENGTH ||
        seen.has(rawKey)
      ) {
        return undefined;
      }
      seen.add(rawKey);
      keys.push(rawKey);
    }
    return { keys };
  });
}

export function parseTypeTextArgs(
  params: TypeTextParams,
): Result<TypeTextParams> {
  return parseArgs('typeText', () => {
    if (!isRecord(params)) return undefined;
    const text = params['text'];
    if (
      typeof text !== 'string' ||
      text.length === 0 ||
      text.length > MAX_TEXT_LENGTH ||
      text.includes('\0')
    ) {
      return undefined;
    }
    return { text };
  });
}
