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

export type DesktopOperationClass = 'capture' | 'input';

export interface DesktopActiveWindow {
  readonly title: string;
  readonly application: string;
}

export type DesktopGrantSourceKind = 'desktop' | 'remote' | 'internal';

export type DesktopGrantRefusalReason =
  | 'consent-required'
  | 'lease-held'
  | 'revoked'
  | 'expired'
  | 'paused-for-user'
  | 'input-not-consented'
  | 'stale-capture'
  | 'challenge-invalid'
  | 'grant-active'
  | 'guard-missing'
  | 'not-user'
  | 'backend-failure';

export type DesktopGateRefusalReason =
  | 'consent-required'
  | 'lease-held'
  | 'revoked'
  | 'expired'
  | 'paused-for-user'
  | 'input-not-consented'
  | 'stale-capture'
  | 'guard-missing'
  | 'backend-failure';

export type DesktopHandoffRefusalReason =
  DesktopGrantRefusalReason | 'unsupported';

export type DesktopErrorCode =
  | 'unsupported'
  | 'invalid-argument'
  | 'monitor-not-found'
  | 'out-of-bounds'
  | 'consent-required'
  | 'session-invalid'
  | 'lease-held'
  | 'revoked'
  | 'expired'
  | 'paused-for-user'
  | 'input-not-consented'
  | 'stale-capture'
  | 'guard-missing'
  | 'backend-failure';

export type BackendErrorCode =
  | 'unsupported'
  | 'monitor-not-found'
  | 'consent-required'
  | 'session-invalid'
  | 'backend-failure';

/** `message` is fixed host text. It never holds input, capture data or platform text. */
export interface DesktopControlError {
  readonly code: DesktopErrorCode;
  readonly operation: DesktopOperation;
  readonly message: string;
  /** Opaque host-issued label of the current lease holder when `code === 'lease-held'`. */
  readonly holderLabel?: string;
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
      readonly code: BackendErrorCode;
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
 *
 * Cancellation contract: every effectful or query method receives `signal?: AbortSignal` and MUST
 * check `signal?.aborted` immediately before executing any native/OS effect (and between
 * multi-step effects), returning `{ ok: false, code: 'consent-required' }` without applying the
 * effect when aborted.
 */
export interface DesktopBackend {
  getCapabilities(
    signal?: AbortSignal,
  ): Promise<Readonly<Record<DesktopOperation, BackendCapability>>>;
  listMonitors(
    session: SessionHandle,
    signal?: AbortSignal,
  ): Promise<BackendResult<readonly BackendMonitor[]>>;
  captureScreen(
    session: SessionHandle,
    monitor: BackendMonitor,
    signal?: AbortSignal,
  ): Promise<BackendResult<BackendCapture>>;
  captureRegion(
    session: SessionHandle,
    monitor: BackendMonitor,
    region: LogicalRect,
    signal?: AbortSignal,
  ): Promise<BackendResult<BackendCapture>>;
  movePointer(
    session: SessionHandle,
    params: MovePointerParams,
    monitors: readonly BackendMonitor[],
    signal?: AbortSignal,
  ): Promise<BackendResult<void>>;
  click(
    session: SessionHandle,
    params: ClickParams,
    signal?: AbortSignal,
  ): Promise<BackendResult<void>>;
  scroll(
    session: SessionHandle,
    params: ScrollParams,
    signal?: AbortSignal,
  ): Promise<BackendResult<void>>;
  drag(
    session: SessionHandle,
    params: DragParams,
    monitors: readonly BackendMonitor[],
    signal?: AbortSignal,
  ): Promise<BackendResult<void>>;
  pressKeys(
    session: SessionHandle,
    params: PressKeysParams,
    signal?: AbortSignal,
  ): Promise<BackendResult<void>>;
  typeText(
    session: SessionHandle,
    params: TypeTextParams,
    signal?: AbortSignal,
  ): Promise<BackendResult<void>>;
  /** Read-only query returning the currently active window title and application. */
  readActiveWindow(
    signal?: AbortSignal,
  ): Promise<BackendResult<DesktopActiveWindow>>;
  /** Closes any backend session state for the given session handle. */
  closeSession(session: SessionHandle): Promise<BackendResult<void>>;
  /**
   * Drains pending input during user handoff without closing the backend session.
   * Required by handoff; must check `signal?.aborted` before performing native drain work.
   */
  drainInput(
    session: SessionHandle,
    signal?: AbortSignal,
  ): Promise<BackendResult<void>>;
  /**
   * Optional supervised termination fallback invoked by the revocation barrier
   * after `closeSession` fails, rejects or times out (or pending work fails to
   * settle).
   * P3 platform backends MUST implement this method so the host can isolate
   * or kill the backend helper before resetting grant state.
   */
  terminate?(session: SessionHandle): Promise<BackendResult<void>>;
}

export interface DesktopGrantSource {
  readonly kind: DesktopGrantSourceKind;
}

export interface DesktopLeaseHolder {
  /** Opaque short host-assigned label, never a raw session id. */
  readonly label: string;
  readonly agentName?: string;
}

export interface DesktopChallengeRequest {
  readonly session: SessionHandle;
  readonly sessionGeneration: number;
  readonly classes: readonly DesktopOperationClass[];
  readonly agentName?: string;
  readonly agentId?: string;
}

export interface DesktopChallenge {
  readonly challengeId: string;
  readonly sessionLabel: string;
  readonly classes: readonly DesktopOperationClass[];
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly epoch: number;
  readonly agentName?: string;
  readonly agentId?: string;
}

export interface DesktopChallengeAnswer {
  readonly challengeId: string;
  readonly session: SessionHandle;
  readonly sessionGeneration: number;
  readonly classes: readonly DesktopOperationClass[];
  readonly epoch: number;
}

export interface DesktopConsentRecord {
  readonly sessionLabel: string;
  readonly agentId: string;
  readonly classes: readonly DesktopOperationClass[];
  readonly grantedAt: number;
  readonly epoch: number;
  readonly sessionGeneration: number;
  readonly agentName?: string;
}

export type DesktopGrantStatus =
  'idle' | 'challenge' | 'granted' | 'handoff' | 'revoking';

export type DesktopHandoffHintId = 'submit-or-hide-secret-before-continue';

export type DesktopRecoveryHint = 'restart-required';

export type DesktopWaitingApprovalKind =
  | 'permission'
  | 'question'
  | 'settings'
  | 'skill-draft'
  | 'bot-draft'
  | 'approval';

export interface DesktopCaptureProof {
  readonly monitorId: string;
  readonly raster: PhysicalRect;
  readonly physicalSize: PhysicalSize;
  readonly mimeType: 'image/png' | 'image/jpeg';
  readonly byteLength: number;
}

export interface DesktopGrantState {
  readonly status: DesktopGrantStatus;
  readonly epoch: number;
  readonly captureEpoch: number;
  readonly classes: readonly DesktopOperationClass[];
  readonly since?: number;
  readonly idleExpiresAt?: number;
  readonly holder?: DesktopLeaseHolder;
  readonly challengeId?: string;
  readonly challengeExpiresAt?: number;
  readonly handoffId?: string;
  readonly handoffGeneration?: number;
  readonly handoffExpiresAt?: number;
  readonly handoffHint?: DesktopHandoffHintId;
  readonly waitingApprovalName?: DesktopWaitingApprovalKind;
  readonly recoveryHint?: DesktopRecoveryHint;
}

export type DesktopRevokeReason =
  | 'user-stop'
  | 'user-takeover'
  | 'session-ended'
  | 'turn-ended'
  | 'idle-expired'
  | 'handoff-timeout'
  | 'gateway-attach'
  | 'remote-continue'
  | 'session-replaced'
  | 'control-surface-lost'
  | 'backend-failure';

export interface DesktopGrantRefusal {
  readonly reason: DesktopGrantRefusalReason;
  readonly message: string;
  readonly holderLabel?: string;
}

export type DesktopGrantResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly refusal: DesktopGrantRefusal };

export type DesktopHandoffOutcome = 'entered' | 'refused';

export interface DesktopHandoffSession {
  readonly handoffId: string;
  readonly generation: number;
  readonly since: number;
  readonly waitForOutcome: () => Promise<DesktopHandoffOutcome>;
}

export type DesktopHandoffStartResult =
  | { readonly ok: true; readonly value: DesktopHandoffSession }
  | {
      readonly ok: false;
      readonly refusal: {
        readonly reason: DesktopHandoffRefusalReason;
        readonly message: string;
        readonly holderLabel?: string;
      };
    };

export interface DesktopApprovalGuardProbe {
  isReady(): boolean;
}

/** Host-facing grant, challenge, handoff, and revocation arbiter contract. */
export interface DesktopGrantPort {
  requestChallenge(
    request: DesktopChallengeRequest,
    source: DesktopGrantSource,
  ): DesktopGrantResult<DesktopChallenge>;
  answerChallenge(
    answer: DesktopChallengeAnswer,
    source: DesktopGrantSource,
  ): DesktopGrantResult<DesktopConsentRecord>;
  revoke(reason: DesktopRevokeReason): Promise<DesktopGrantResult<void>>;
  getState(): DesktopGrantState;
  onStateChange(listener: (state: DesktopGrantState) => void): () => void;
  beginHandoff(
    session: SessionHandle,
    sessionGeneration: number,
    source: DesktopGrantSource,
  ): Promise<DesktopHandoffStartResult>;
  getLocalHandoffTarget(
    source: DesktopGrantSource,
  ): DesktopGrantResult<DesktopActiveWindow>;
  resumeFromHandoff(
    handoffId: string,
    generation: number,
    source: DesktopGrantSource,
  ): DesktopGrantResult<DesktopHandoffOutcome>;
  cancelHandoff(
    handoffId: string,
    generation: number,
    source: DesktopGrantSource,
  ): DesktopGrantResult<DesktopHandoffOutcome>;
  endSession(session: SessionHandle, sessionGeneration: number): Promise<void>;
  noteWaitingApproval(
    approvalName: DesktopWaitingApprovalKind | undefined,
  ): void;
}

export interface DesktopGateGrant {
  readonly ok: true;
  readonly epoch: number;
  readonly captureEpoch?: number;
  readonly sessionGeneration?: number;
  readonly grantId?: string;
  readonly agentId?: string;
  readonly idleExpiresAt?: number;
  readonly sessionLabel: string;
  readonly holderLabel: string;
  readonly signal: AbortSignal;
  readonly release: () => void;
  readonly trackWork?: (work: Promise<unknown>) => void;
  readonly revalidate?: () => DesktopGateRefusalReason | undefined;
  readonly completeCapture?: (proof: DesktopCaptureProof) => string | undefined;
  readonly confirmPointerTarget?: (monitorId: string) => void;
  readonly verifyTargetMonitors?: (
    monitorIds: readonly string[],
  ) => DesktopGateRefusalReason | undefined;
}

export interface DesktopGateDenial {
  readonly ok: false;
  readonly reason: DesktopGateRefusalReason;
  readonly message: string;
  readonly sessionLabel?: string;
  readonly agentId?: string;
  readonly holderLabel?: string;
}

export type DesktopGateDecision = DesktopGateGrant | DesktopGateDenial;

/**
 * Restricted sealed operation-facing authorization gate.
 * Exposes `authorize` only; never satisfied structurally by `DesktopGrantPort`
 * or by plain object literals.
 */
export interface DesktopGrantGate {
  readonly __desktopGrantGateBrand: 'DesktopGrantGate' & {
    readonly __sealedGateBrand: never;
  };
  authorize(
    session: SessionHandle,
    operationClass: DesktopOperationClass,
    signal?: AbortSignal,
    operation?: DesktopOperation,
    targetMonitorIds?: readonly string[],
    sessionGeneration?: number,
  ): Promise<DesktopGateDecision>;
}

/**
 * Closed audit outcome enum. `'allowed'` records admission durably synced before
 * backend dispatch; `'refused'`, `'revoked'`, and `'failed'` record pre-dispatch
 * denials.
 */
export type DesktopAuditOutcome = 'allowed' | 'refused' | 'revoked' | 'failed';

export interface DesktopAuditEntry {
  readonly sessionLabel: string;
  readonly agentId: string;
  readonly operation: DesktopOperation;
  readonly outcome: DesktopAuditOutcome;
}

export interface DesktopAuditRecord extends DesktopAuditEntry {
  readonly time: string;
}

export interface DesktopAuditWriter {
  append(entry: DesktopAuditEntry): Promise<void>;
}
