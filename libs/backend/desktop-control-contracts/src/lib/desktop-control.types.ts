/**
 * Coordinate space: global logical (DIP) pixels. Origin = top-left of the primary monitor,
 * x grows right, y grows down. A monitor left of or above the primary has negative
 * coordinates. Bounds are half-open: [x, x + width) and [y, y + height).
 */
export interface LogicalPoint {
  readonly x: number;
  readonly y: number;
}

export interface LogicalRect extends LogicalPoint {
  readonly width: number;
  readonly height: number;
}

export interface PhysicalSize {
  readonly width: number;
  readonly height: number;
}

/** Physical pixels, relative to the top-left of one monitor. */
export interface PhysicalRect extends PhysicalSize {
  readonly x: number;
  readonly y: number;
}

export interface MonitorInfo {
  /** Issued by the host: `'m'` followed by 8 lowercase hex digits of a 32-bit FNV-1a hash of the backend monitor id, stable while the list changes. Never a platform id. */
  readonly id: string;
  readonly isPrimary: boolean;
  readonly bounds: LogicalRect;
  readonly physicalSize: PhysicalSize;
  /** Physical pixels per logical pixel; greater than 0. */
  readonly scaleFactor: number;
}

export type DesktopOperation =
  | 'listMonitors'
  | 'captureScreen'
  | 'captureRegion'
  | 'movePointer'
  | 'click'
  | 'scroll'
  | 'drag'
  | 'pressKeys'
  | 'typeText';

export type UnsupportedCategory =
  | 'no-backend'
  | 'not-implemented'
  | 'prerequisite-missing'
  | 'backend-unavailable'
  | 'delivery-not-verified';

export type DesktopPlatform = 'linux' | 'win32' | 'darwin' | 'other';

/** `reason` is fixed host text for the category, never text from a backend. */
export type OperationCapability =
  | { readonly supported: true }
  | {
      readonly supported: false;
      readonly category: UnsupportedCategory;
      readonly reason: string;
    };

export interface DesktopCapabilities {
  readonly platform: DesktopPlatform;
  readonly operations: Readonly<Record<DesktopOperation, OperationCapability>>;
}

/** Opaque identifier, never proof of consent. P2 binds it to consent and ownership. */
export type SessionHandle = string & {
  readonly __desktopSession: 'DesktopSessionHandle';
};

export type DesktopErrorCode =
  | 'unsupported'
  | 'invalid-argument'
  | 'monitor-not-found'
  | 'out-of-bounds'
  | 'consent-required'
  | 'session-invalid'
  | 'backend-failure';

/** `message` is fixed host text. It never holds input, capture data or platform text. */
export interface DesktopControlError {
  readonly code: DesktopErrorCode;
  readonly operation: DesktopOperation;
  readonly message: string;
}

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DesktopControlError };

/**
 * RETENTION RULE: a capture goes to the caller only. The host never logs it, never puts it in
 * an error or a transcript, never caches it, and never writes it to disk.
 * Pixel to contract space: logical = monitorOrigin + (raster.xy + pixel) / scaleFactor.
 */
export interface CaptureResult {
  readonly monitorId: string;
  readonly monitorOrigin: LogicalPoint;
  /** The pixels really captured. Rounding can start before the requested region. */
  readonly raster: PhysicalRect;
  readonly scaleFactor: number;
  readonly mimeType: 'image/png' | 'image/jpeg';
  readonly data: Uint8Array;
}

export type PointerButton = 'left' | 'middle' | 'right';

export interface CaptureScreenParams {
  readonly monitorId: string;
}

export interface CaptureRegionParams {
  readonly monitorId: string;
  readonly region: LogicalRect;
}

export interface MovePointerParams {
  readonly point: LogicalPoint;
}

/** Acts at the current pointer position. */
export interface ClickParams {
  readonly button: PointerButton;
  readonly clickCount: number;
}

/** Logical pixels. Positive deltaX scrolls right, positive deltaY scrolls down. */
export interface ScrollParams {
  readonly deltaX: number;
  readonly deltaY: number;
}

export interface DragParams {
  readonly button: PointerButton;
  readonly path: readonly LogicalPoint[];
}

/** W3C `KeyboardEvent.key` values, pressed in order and released in reverse. */
export interface PressKeysParams {
  readonly keys: readonly string[];
}

export interface TypeTextParams {
  readonly text: string;
}

/** What tools and hosts call. No method throws or rejects. */
export interface DesktopControlPort {
  /** Sessionless discovery: the one exception to the session-handle rule (decision 14). */
  getCapabilities(): Promise<DesktopCapabilities>;
  listMonitors(session: SessionHandle): Promise<Result<readonly MonitorInfo[]>>;
  captureScreen(
    session: SessionHandle,
    params: CaptureScreenParams,
  ): Promise<Result<CaptureResult>>;
  captureRegion(
    session: SessionHandle,
    params: CaptureRegionParams,
  ): Promise<Result<CaptureResult>>;
  movePointer(
    session: SessionHandle,
    params: MovePointerParams,
  ): Promise<Result<void>>;
  click(session: SessionHandle, params: ClickParams): Promise<Result<void>>;
  scroll(session: SessionHandle, params: ScrollParams): Promise<Result<void>>;
  drag(session: SessionHandle, params: DragParams): Promise<Result<void>>;
  pressKeys(
    session: SessionHandle,
    params: PressKeysParams,
  ): Promise<Result<void>>;
  typeText(
    session: SessionHandle,
    params: TypeTextParams,
  ): Promise<Result<void>>;
}

/** A backend reports categories only. It has no field for free text. */
export type BackendResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly code: Exclude<
        DesktopErrorCode,
        'invalid-argument' | 'out-of-bounds'
      >;
    };

export type BackendCapability =
  | true
  | Exclude<
      UnsupportedCategory,
      'prerequisite-missing' | 'delivery-not-verified'
    >;

/** `nativeId` stays between the service and the backend. It never reaches a caller, log or observer. */
export interface BackendMonitor extends Omit<MonitorInfo, 'id'> {
  readonly nativeId: string;
}

export type BackendCapture = Pick<
  CaptureResult,
  'raster' | 'mimeType' | 'data'
>;

/**
 * One platform implementation. It gets checked arguments in the contract space and converts them
 * to the native space. It owns the timeout of its native calls. It may throw; the service
 * normalizes that. It MUST NOT request window focus or window raise.
 */
export interface DesktopBackend {
  getCapabilities(): Promise<
    Readonly<Record<DesktopOperation, BackendCapability>>
  >;
  listMonitors(
    session: SessionHandle,
  ): Promise<BackendResult<readonly BackendMonitor[]>>;
  captureScreen(
    session: SessionHandle,
    monitor: BackendMonitor,
  ): Promise<BackendResult<BackendCapture>>;
  captureRegion(
    session: SessionHandle,
    monitor: BackendMonitor,
    region: LogicalRect,
  ): Promise<BackendResult<BackendCapture>>;
  movePointer(
    session: SessionHandle,
    params: MovePointerParams,
    monitors: readonly BackendMonitor[],
  ): Promise<BackendResult<void>>;
  click(
    session: SessionHandle,
    params: ClickParams,
  ): Promise<BackendResult<void>>;
  scroll(
    session: SessionHandle,
    params: ScrollParams,
  ): Promise<BackendResult<void>>;
  drag(
    session: SessionHandle,
    params: DragParams,
    monitors: readonly BackendMonitor[],
  ): Promise<BackendResult<void>>;
  pressKeys(
    session: SessionHandle,
    params: PressKeysParams,
  ): Promise<BackendResult<void>>;
  typeText(
    session: SessionHandle,
    params: TypeTextParams,
  ): Promise<BackendResult<void>>;
}
