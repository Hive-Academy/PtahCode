import type {
  BackendCapability,
  BackendCapture,
  BackendMonitor,
  BackendResult,
  CaptureRegionParams,
  CaptureResult,
  CaptureScreenParams,
  ClickParams,
  DesktopBackend,
  DesktopCapabilities,
  DesktopControlError,
  DesktopControlPort,
  DesktopErrorCode,
  DesktopOperation,
  DesktopPlatform,
  DragParams,
  LogicalPoint,
  LogicalRect,
  MonitorInfo,
  MovePointerParams,
  OperationCapability,
  PointerButton,
  PressKeysParams,
  Result,
  ScrollParams,
  SessionHandle,
  TypeTextParams,
} from '@ptah-extension/desktop-control-contracts';
import { isRectInside, monitorAt } from './coordinates';
import {
  buildUnavailableCapabilities,
  createDesktopError,
  formatUnsupportedReason,
  normalizePlatform,
} from './messages';
import { deriveMonitorId } from './monitor-id';
import {
  DESKTOP_OPERATIONS,
  MAX_MONITORS,
  MAX_MONITOR_SIZE,
  MONITOR_ID_PATTERN,
} from './operations';

type BackendErrorCode = Exclude<
  DesktopErrorCode,
  'invalid-argument' | 'out-of-bounds'
>;

const PREREQUISITE_MONITOR_OPS: ReadonlySet<DesktopOperation> = new Set([
  'captureScreen',
  'captureRegion',
  'movePointer',
  'drag',
]);

const VALID_BACKEND_CAPABILITIES: ReadonlySet<BackendCapability> = new Set([
  true,
  'no-backend',
  'not-implemented',
  'backend-unavailable',
]);

const VALID_BACKEND_ERROR_CODES: ReadonlySet<BackendErrorCode> = new Set([
  'unsupported',
  'monitor-not-found',
  'consent-required',
  'session-invalid',
  'backend-failure',
]);

const VALID_POINTER_BUTTONS: ReadonlySet<PointerButton> = new Set([
  'left',
  'middle',
  'right',
]);

const VALID_MIME_TYPES: ReadonlySet<CaptureResult['mimeType']> = new Set([
  'image/png',
  'image/jpeg',
]);

const MAX_SCROLL_DELTA = 10_000;
const MIN_DRAG_POINTS = 2;
const MAX_DRAG_POINTS = 256;
const MIN_KEYS = 1;
const MAX_KEYS = 8;
const MAX_KEY_LENGTH = 32;
const MAX_TEXT_LENGTH = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidSize(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0 && value <= MAX_MONITOR_SIZE;
}

function isValidPhysicalSize(value: unknown): value is number {
  return isValidSize(value) && Number.isInteger(value);
}

function isBackendCapability(value: unknown): value is BackendCapability {
  return VALID_BACKEND_CAPABILITIES.has(value as BackendCapability);
}

function isBackendErrorCode(value: unknown): value is BackendErrorCode {
  return VALID_BACKEND_ERROR_CODES.has(value as BackendErrorCode);
}

function copyLogicalPoint(raw: unknown): LogicalPoint | undefined {
  if (!isRecord(raw)) return undefined;
  const { x, y } = raw;
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return undefined;
  return { x, y };
}

function copyLogicalRect(raw: unknown): LogicalRect | undefined {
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

function validateAndCopyMonitor(raw: unknown): BackendMonitor | undefined {
  if (!isRecord(raw)) return undefined;
  if (
    typeof raw['nativeId'] !== 'string' ||
    raw['nativeId'].trim().length === 0
  ) {
    return undefined;
  }
  if (typeof raw['isPrimary'] !== 'boolean') return undefined;
  if (!isFiniteNumber(raw['scaleFactor']) || raw['scaleFactor'] <= 0) {
    return undefined;
  }

  const bounds = raw['bounds'];
  if (!isRecord(bounds)) return undefined;
  if (
    !isFiniteNumber(bounds['x']) ||
    !isFiniteNumber(bounds['y']) ||
    !isValidSize(bounds['width']) ||
    !isValidSize(bounds['height'])
  ) {
    return undefined;
  }

  const physicalSize = raw['physicalSize'];
  if (!isRecord(physicalSize)) return undefined;
  if (
    !isValidPhysicalSize(physicalSize['width']) ||
    !isValidPhysicalSize(physicalSize['height'])
  ) {
    return undefined;
  }

  return {
    nativeId: raw['nativeId'],
    isPrimary: raw['isPrimary'],
    bounds: {
      x: bounds['x'],
      y: bounds['y'],
      width: bounds['width'],
      height: bounds['height'],
    },
    physicalSize: {
      width: physicalSize['width'],
      height: physicalSize['height'],
    },
    scaleFactor: raw['scaleFactor'],
  };
}

function validateAndCopyCapture(
  raw: unknown,
  monitor: BackendMonitor,
): BackendCapture | undefined {
  if (!isRecord(raw)) return undefined;
  const mimeType = raw['mimeType'];
  if (!VALID_MIME_TYPES.has(mimeType as CaptureResult['mimeType'])) {
    return undefined;
  }
  const data = raw['data'];
  if (!(data instanceof Uint8Array)) return undefined;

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

  return {
    raster: { x, y, width, height },
    mimeType: mimeType as CaptureResult['mimeType'],
    data: new Uint8Array(data),
  };
}

function fail<T>(
  code: DesktopErrorCode,
  operation: DesktopOperation,
): Result<T> {
  return {
    ok: false,
    error: createDesktopError(code, operation),
  };
}

function parseArgs<T>(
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

function capMonitorsKeepingPrimary(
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

function isValidSession(session: SessionHandle): boolean {
  return typeof session === 'string' && session.trim().length > 0;
}

/**
 * Host-neutral capability-checked facade over a `DesktopBackend`.
 * Validates sessions, arguments, monitor lists, bounds, and backend responses,
 * issues stable hashed monitor IDs (`m` + 8 hex digits), and never throws or exposes backend text.
 */
export class DesktopControlService implements DesktopControlPort {
  private readonly platform: DesktopPlatform;

  constructor(
    private readonly backend: DesktopBackend,
    platform: DesktopPlatform,
    private readonly onBackendFailure?: (
      operation: DesktopOperation,
    ) => unknown,
  ) {
    this.platform = normalizePlatform(platform);
  }

  async getCapabilities(): Promise<DesktopCapabilities> {
    try {
      const rawCaps: unknown = await this.backend.getCapabilities();
      if (!isRecord(rawCaps)) {
        return buildUnavailableCapabilities(this.platform);
      }

      const parsed: Partial<Record<DesktopOperation, BackendCapability>> = {};
      for (const op of DESKTOP_OPERATIONS) {
        const value = rawCaps[op];
        if (!isBackendCapability(value)) {
          return buildUnavailableCapabilities(this.platform);
        }
        parsed[op] = value;
      }

      const listSupported = parsed.listMonitors === true;
      const operations: Partial<Record<DesktopOperation, OperationCapability>> =
        {};

      for (const op of DESKTOP_OPERATIONS) {
        const cap = parsed[op] as BackendCapability;
        if (cap === true) {
          if (PREREQUISITE_MONITOR_OPS.has(op) && !listSupported) {
            operations[op] = {
              supported: false,
              category: 'prerequisite-missing',
              reason: formatUnsupportedReason(
                'prerequisite-missing',
                this.platform,
              ),
            };
          } else {
            operations[op] = { supported: true };
          }
        } else {
          operations[op] = {
            supported: false,
            category: cap,
            reason: formatUnsupportedReason(cap, this.platform),
          };
        }
      }

      return {
        platform: this.platform,
        operations: operations as Readonly<
          Record<DesktopOperation, OperationCapability>
        >,
      };
    } catch {
      return buildUnavailableCapabilities(this.platform);
    }
  }

  async listMonitors(
    session: SessionHandle,
  ): Promise<Result<readonly MonitorInfo[]>> {
    const preflightError = await this.checkPreflight('listMonitors', session);
    if (preflightError) return { ok: false, error: preflightError };

    const monitorsResult = await this.readValidatedMonitors(
      session,
      'listMonitors',
    );
    if (!monitorsResult.ok) return monitorsResult;

    const infos: MonitorInfo[] = monitorsResult.value.map((monitor) => ({
      id: deriveMonitorId(monitor.nativeId),
      isPrimary: monitor.isPrimary,
      bounds: { ...monitor.bounds },
      physicalSize: { ...monitor.physicalSize },
      scaleFactor: monitor.scaleFactor,
    }));
    return { ok: true, value: infos };
  }

  async captureScreen(
    session: SessionHandle,
    params: CaptureScreenParams,
  ): Promise<Result<CaptureResult>> {
    const preflightError = await this.checkPreflight('captureScreen', session);
    if (preflightError) return { ok: false, error: preflightError };

    const parsed = parseArgs('captureScreen', () => {
      if (!isRecord(params)) return undefined;
      const monitorId = params['monitorId'];
      return this.isValidMonitorId(monitorId) ? monitorId : undefined;
    });
    if (!parsed.ok) return parsed;
    const monitorId = parsed.value;

    const monitorsResult = await this.readValidatedMonitors(
      session,
      'captureScreen',
    );
    if (!monitorsResult.ok) return monitorsResult;

    const monitor = this.resolveMonitorById(monitorsResult.value, monitorId);
    if (!monitor) {
      return fail('monitor-not-found', 'captureScreen');
    }

    return this.executeCapture('captureScreen', monitorId, monitor, () =>
      this.backend.captureScreen(session, monitor),
    );
  }

  async captureRegion(
    session: SessionHandle,
    params: CaptureRegionParams,
  ): Promise<Result<CaptureResult>> {
    const preflightError = await this.checkPreflight('captureRegion', session);
    if (preflightError) return { ok: false, error: preflightError };

    const parsed = parseArgs('captureRegion', () => {
      if (!isRecord(params)) return undefined;
      const monitorId = params['monitorId'];
      if (!this.isValidMonitorId(monitorId)) return undefined;
      const region = copyLogicalRect(params['region']);
      if (!region) return undefined;
      return { monitorId, region };
    });
    if (!parsed.ok) return parsed;
    const { monitorId, region } = parsed.value;

    const monitorsResult = await this.readValidatedMonitors(
      session,
      'captureRegion',
    );
    if (!monitorsResult.ok) return monitorsResult;

    const monitor = this.resolveMonitorById(monitorsResult.value, monitorId);
    if (!monitor) {
      return fail('monitor-not-found', 'captureRegion');
    }
    if (!isRectInside(monitor.bounds, region, monitor.scaleFactor)) {
      return fail('out-of-bounds', 'captureRegion');
    }

    return this.executeCapture('captureRegion', monitorId, monitor, () =>
      this.backend.captureRegion(session, monitor, region),
    );
  }

  async movePointer(
    session: SessionHandle,
    params: MovePointerParams,
  ): Promise<Result<void>> {
    const preflightError = await this.checkPreflight('movePointer', session);
    if (preflightError) return { ok: false, error: preflightError };

    const parsed = parseArgs('movePointer', () => {
      if (!isRecord(params)) return undefined;
      return copyLogicalPoint(params['point']);
    });
    if (!parsed.ok) return parsed;
    const point = parsed.value;

    const monitorsResult = await this.readValidatedMonitors(
      session,
      'movePointer',
    );
    if (!monitorsResult.ok) return monitorsResult;

    if (!monitorAt(monitorsResult.value, point)) {
      return fail('out-of-bounds', 'movePointer');
    }

    return this.executeVoid('movePointer', () =>
      this.backend.movePointer(session, { point }, monitorsResult.value),
    );
  }

  async click(
    session: SessionHandle,
    params: ClickParams,
  ): Promise<Result<void>> {
    const preflightError = await this.checkPreflight('click', session);
    if (preflightError) return { ok: false, error: preflightError };

    const parsed = parseArgs('click', () => {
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
    if (!parsed.ok) return parsed;

    return this.executeVoid('click', () =>
      this.backend.click(session, parsed.value),
    );
  }

  async scroll(
    session: SessionHandle,
    params: ScrollParams,
  ): Promise<Result<void>> {
    const preflightError = await this.checkPreflight('scroll', session);
    if (preflightError) return { ok: false, error: preflightError };

    const parsed = parseArgs('scroll', () => {
      if (!isRecord(params)) return undefined;
      const deltaX = params['deltaX'];
      const deltaY = params['deltaY'];
      if (
        !isFiniteNumber(deltaX) ||
        !isFiniteNumber(deltaY) ||
        Math.abs(deltaX) > MAX_SCROLL_DELTA ||
        Math.abs(deltaY) > MAX_SCROLL_DELTA ||
        (deltaX === 0 && deltaY === 0)
      ) {
        return undefined;
      }
      return { deltaX, deltaY };
    });
    if (!parsed.ok) return parsed;

    return this.executeVoid('scroll', () =>
      this.backend.scroll(session, parsed.value),
    );
  }

  async drag(
    session: SessionHandle,
    params: DragParams,
  ): Promise<Result<void>> {
    const preflightError = await this.checkPreflight('drag', session);
    if (preflightError) return { ok: false, error: preflightError };

    const parsed = parseArgs('drag', () => {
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
        if (!point) {
          return undefined;
        }
        path.push(point);
      }
      return { button: button as PointerButton, path };
    });
    if (!parsed.ok) return parsed;

    const monitorsResult = await this.readValidatedMonitors(session, 'drag');
    if (!monitorsResult.ok) return monitorsResult;

    for (const point of parsed.value.path) {
      if (!monitorAt(monitorsResult.value, point)) {
        return fail('out-of-bounds', 'drag');
      }
    }

    return this.executeVoid('drag', () =>
      this.backend.drag(session, parsed.value, monitorsResult.value),
    );
  }

  async pressKeys(
    session: SessionHandle,
    params: PressKeysParams,
  ): Promise<Result<void>> {
    const preflightError = await this.checkPreflight('pressKeys', session);
    if (preflightError) return { ok: false, error: preflightError };

    const parsed = parseArgs('pressKeys', () => {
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
    if (!parsed.ok) return parsed;

    return this.executeVoid('pressKeys', () =>
      this.backend.pressKeys(session, parsed.value),
    );
  }

  async typeText(
    session: SessionHandle,
    params: TypeTextParams,
  ): Promise<Result<void>> {
    const preflightError = await this.checkPreflight('typeText', session);
    if (preflightError) return { ok: false, error: preflightError };

    const parsed = parseArgs('typeText', () => {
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
    if (!parsed.ok) return parsed;

    return this.executeVoid('typeText', () =>
      this.backend.typeText(session, parsed.value),
    );
  }

  private async checkPreflight(
    operation: DesktopOperation,
    session: SessionHandle,
  ): Promise<DesktopControlError | undefined> {
    const capabilities = await this.getCapabilities();
    const capability = capabilities.operations[operation];
    if (!capability.supported) {
      return createDesktopError(
        'unsupported',
        operation,
        capability.category,
        capabilities.platform,
      );
    }
    if (!isValidSession(session)) {
      return createDesktopError('session-invalid', operation);
    }
    return undefined;
  }

  private isValidMonitorId(value: unknown): value is string {
    return typeof value === 'string' && MONITOR_ID_PATTERN.test(value);
  }

  private resolveMonitorById(
    monitors: readonly BackendMonitor[],
    monitorId: string,
  ): BackendMonitor | undefined {
    for (const monitor of monitors) {
      if (deriveMonitorId(monitor.nativeId) === monitorId) {
        return monitor;
      }
    }
    return undefined;
  }

  private async readValidatedMonitors(
    session: SessionHandle,
    operation: DesktopOperation,
  ): Promise<Result<readonly BackendMonitor[]>> {
    try {
      const raw: unknown = await this.backend.listMonitors(session);
      const normalized = this.unwrapBackendResult(raw, operation);
      if (!normalized.ok) {
        return normalized;
      }

      if (!Array.isArray(normalized.value)) {
        this.notifyFailure(operation);
        return fail('backend-failure', operation);
      }

      const copied: BackendMonitor[] = [];
      const seenNativeIds = new Set<string>();
      const seenPublicIds = new Set<string>();
      let primaryCount = 0;

      for (const rawMonitor of normalized.value) {
        const monitor = validateAndCopyMonitor(rawMonitor);
        if (!monitor || seenNativeIds.has(monitor.nativeId)) {
          this.notifyFailure(operation);
          return fail('backend-failure', operation);
        }
        const publicId = deriveMonitorId(monitor.nativeId);
        if (seenPublicIds.has(publicId)) {
          this.notifyFailure(operation);
          return fail('backend-failure', operation);
        }
        seenNativeIds.add(monitor.nativeId);
        seenPublicIds.add(publicId);
        if (monitor.isPrimary) {
          primaryCount += 1;
        }
        copied.push(monitor);
      }

      if (primaryCount !== 1) {
        this.notifyFailure(operation);
        return fail('backend-failure', operation);
      }

      return { ok: true, value: capMonitorsKeepingPrimary(copied) };
    } catch {
      this.notifyFailure(operation);
      return fail('backend-failure', operation);
    }
  }

  private async executeCapture(
    operation: 'captureScreen' | 'captureRegion',
    monitorId: string,
    monitor: BackendMonitor,
    call: () => Promise<BackendResult<BackendCapture>>,
  ): Promise<Result<CaptureResult>> {
    try {
      const raw: unknown = await call();
      const normalized = this.unwrapBackendResult(raw, operation);
      if (!normalized.ok) {
        return normalized;
      }

      const capture = validateAndCopyCapture(normalized.value, monitor);
      if (!capture) {
        this.notifyFailure(operation);
        return fail('backend-failure', operation);
      }

      return {
        ok: true,
        value: {
          monitorId,
          monitorOrigin: {
            x: monitor.bounds.x,
            y: monitor.bounds.y,
          },
          raster: capture.raster,
          scaleFactor: monitor.scaleFactor,
          mimeType: capture.mimeType,
          data: capture.data,
        },
      };
    } catch {
      this.notifyFailure(operation);
      return fail('backend-failure', operation);
    }
  }

  private async executeVoid(
    operation: DesktopOperation,
    call: () => Promise<BackendResult<void>>,
  ): Promise<Result<void>> {
    try {
      const raw: unknown = await call();
      const normalized = this.unwrapBackendResult(raw, operation);
      if (!normalized.ok) {
        return normalized;
      }

      return { ok: true, value: undefined };
    } catch {
      this.notifyFailure(operation);
      return fail('backend-failure', operation);
    }
  }

  private unwrapBackendResult<T>(
    raw: unknown,
    operation: DesktopOperation,
  ): Result<T> {
    if (!isRecord(raw) || typeof raw['ok'] !== 'boolean') {
      this.notifyFailure(operation);
      return fail('backend-failure', operation);
    }

    if (raw['ok']) {
      return { ok: true, value: raw['value'] as T };
    }

    const rawCode = raw['code'];
    const code: BackendErrorCode = isBackendErrorCode(rawCode)
      ? rawCode
      : 'backend-failure';
    if (code === 'backend-failure') {
      this.notifyFailure(operation);
    }
    return fail(code, operation);
  }

  private notifyFailure(operation: DesktopOperation): void {
    const observe = this.onBackendFailure;
    if (!observe) return;
    try {
      // degradation-audit: optional-capability - the failure observer is best
      // effort and its own failure must never change the port answer.
      void Promise.resolve(observe(operation)).catch(() => undefined);
    } catch {
      // Never let an observer/logger failure escape the port.
    }
  }
}
