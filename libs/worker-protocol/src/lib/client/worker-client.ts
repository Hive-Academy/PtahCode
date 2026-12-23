/**
 * Isomorphic worker protocol client (plan C1, W1, W2).
 *
 * One `WorkerClient` drives one WebSocket connection at a time. The host
 * supplies the socket through a {@link WebSocketFactory}: Electron main wraps a
 * `ws` socket over the SSH transport, a browser wraps its own `WebSocket`. This
 * file imports neither, so it runs unchanged in both.
 *
 * Responsibilities:
 *
 * - **Request/response correlation.** Every `call` gets a client-generated
 *   id; the matching `res` frame settles exactly that call. Params are checked
 *   against the method table before sending, results after receiving.
 * - **In-flight cap.** At most {@link WORKER_LIMITS.maxInFlightRequests} calls
 *   wait at once. A call over the cap fails at once with
 *   `TOO_MANY_IN_FLIGHT`; nothing is queued.
 * - **Per-call timeout.** A call with no answer after
 *   {@link WORKER_LIMITS.callTimeoutMs} fails with `CALL_TIMEOUT`. The same
 *   limit bounds the time to open the socket.
 * - **Liveness.** When the socket can send transport pings, the client pings
 *   every {@link WORKER_LIMITS.pingIntervalMs} and drops the connection when no
 *   pong arrives within {@link WORKER_LIMITS.pongTimeoutMs}. One timer serves
 *   both phases.
 * - **Malformed inbound frames** (not text, over 1 MiB in UTF-8 bytes, not
 *   JSON, wrong shape) close the connection with 4400 `protocol-error`.
 * - **Transport failures.** A socket whose `send` or `ping` throws has lost
 *   the connection: every pending call fails and the close is reported once.
 *   A throwing `close` is ignored, since the client has already detached.
 * - **Callbacks.** `evt` and `ctl` frames go to {@link WorkerClientCallbacks};
 *   the end of an opened connection is reported once through `onClose`, with
 *   a fixed reason for its code (never the text a peer sent).
 *
 * Reconnection, backoff and re-attach belong to the host: after `onClose` it
 * may call {@link WorkerClient.connect} again on the same instance, which
 * opens a new socket from the factory.
 */

import { z } from 'zod';
import {
  WORKER_CLOSE_CODES,
  WORKER_CLOSE_REASONS,
  WORKER_ERROR_MESSAGES,
  isWorkerCloseCode,
  sanitizeErrorDetail,
  type WorkerErrorCode,
} from '../errors';
import {
  CONTROL_PAYLOAD_SCHEMAS,
  ControlFrameSchema,
  ErrorFrameSchema,
  FRAME_VERSION,
  ResultFrameSchema,
  WORKER_LIMITS,
  encodeFrame,
  parseWorkerFrame,
  type ControlFrame,
  type ErrorFrame,
  type EventFrame,
  type ResultFrame,
  type WorkerFrame,
} from '../frames';
import {
  parseParams,
  parseResult,
  type WorkerGrant,
  type WorkerMethod,
  type WorkerMethodParams,
  type WorkerMethodResult,
} from '../methods';
import {
  AttachSchema,
  FailureSchema,
  IdSchema,
  V2_METHOD_SCHEMAS,
  type Attach,
  type Capacity,
  type Cursor,
  type Failure,
  type Id,
  type Profile,
  type Session,
  type V2,
} from '../chat-profile';
import {
  ClientInbound,
  EventFrame2Schema,
  HistoryErrorSchema,
  HistoryLimits,
  HistoryPageSchema,
  HistoryPagesSchema,
  Push2Schema,
  WireAttachSchema,
  matchesHistoryHead,
  reply2Schema,
  request2Schema,
  type HistoryError,
  type HistoryHead,
  type HistoryPage,
  type Push2,
} from '../chat-frames';
import {
  SUPPORTED_PROTOCOL_RANGE,
  createProfileNegotiator,
  type Negotiate,
  type ProtocolRange,
} from '../version';

// ---------------------------------------------------------------------------
// Socket seam.
// ---------------------------------------------------------------------------

export interface WebSocketMessageEventLike {
  readonly data: unknown;
}

export interface WebSocketCloseEventLike {
  readonly code: number;
  readonly reason: string;
}

/**
 * The part of a WebSocket the client uses. The host adapts its socket to this
 * shape. `ping` and `onpong` are optional: a transport that cannot send pings
 * (the browser `WebSocket`) leaves them out and the client runs no liveness
 * timer for that connection.
 */
export interface WebSocketLike {
  onopen: (() => void) | null;
  onmessage: ((event: WebSocketMessageEventLike) => void) | null;
  onclose: ((event: WebSocketCloseEventLike) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  ping?(): void;
  onpong?: (() => void) | null;
}

/** Opens a new socket for one connection attempt. */
export type WebSocketFactory = () => WebSocketLike;

// ---------------------------------------------------------------------------
// Errors and callbacks.
// ---------------------------------------------------------------------------

/** Failures the client produces itself, beside the worker's wire codes. */
export const WORKER_CLIENT_LOCAL_ERROR_CODES = [
  'NOT_CONNECTED',
  'CONNECTION_CLOSED',
  'CALL_TIMEOUT',
  'TOO_MANY_IN_FLIGHT',
] as const;

export type WorkerClientLocalErrorCode =
  (typeof WORKER_CLIENT_LOCAL_ERROR_CODES)[number];

export type WorkerClientErrorCode =
  WorkerErrorCode | WorkerClientLocalErrorCode;

const LOCAL_ERROR_MESSAGES: Readonly<
  Record<WorkerClientLocalErrorCode, string>
> = {
  NOT_CONNECTED: 'Not connected to the machine.',
  CONNECTION_CLOSED: 'The connection to the machine closed.',
  CALL_TIMEOUT: 'The machine did not answer in time.',
  TOO_MANY_IN_FLIGHT: 'Too many requests are waiting for the machine.',
};

/**
 * Error a `call` or `connect` rejects with. For a worker code the message is
 * this build's fixed copy for the code (W12), not the text the peer sent, and
 * `detail` is filtered through the same allow list the worker uses.
 */
export class WorkerClientError extends Error {
  readonly code: WorkerClientErrorCode;
  readonly ref?: string;
  readonly detail?: unknown;

  constructor(
    code: WorkerClientErrorCode,
    options: {
      readonly ref?: string;
      readonly detail?: unknown;
      readonly cause?: unknown;
    } = {},
  ) {
    super(
      isLocalCode(code)
        ? LOCAL_ERROR_MESSAGES[code]
        : WORKER_ERROR_MESSAGES[code],
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = 'WorkerClientError';
    this.code = code;
    if (options.ref !== undefined) {
      this.ref = options.ref;
    }
    if (options.detail !== undefined) {
      this.detail = options.detail;
    }
  }
}

function isLocalCode(
  code: WorkerClientErrorCode,
): code is WorkerClientLocalErrorCode {
  return (WORKER_CLIENT_LOCAL_ERROR_CODES as readonly string[]).includes(code);
}

/** How an opened connection ended. */
export interface WorkerClientClose {
  readonly code: number;
  /**
   * Fixed text for `code` ({@link peerCloseReason} for a peer close). A peer's
   * own close reason is never passed on.
   */
  readonly reason: string;
  /** `true` when this client ended it (local close, 4400, pong timeout, socket error). */
  readonly local: boolean;
}

export interface WorkerClientCallbacks {
  onEvent?(frame: EventFrame): void;
  onControl?(frame: ControlFrame): void;
  /** Called once per opened connection, after every pending call has failed. */
  onClose?(close: WorkerClientClose): void;
  /** Profile 2 control push (`work.changed`, `capacity.changed`). */
  onPush?(frame: Push2): void;
  /** Profile 2 worker-emitted baseline history failure (`history-error`). */
  onHistoryError?(frame: HistoryError): void;
  /** Profile 2 bounded history assembly failure (any discard reason). */
  onHistoryFailure?(failure: HistoryAssemblyFailure): void;
}

export interface InboundScope {
  readonly generation: number;
  readonly authenticated: boolean;
  readonly profile: Profile;
}

export type ReadPage = (session: Session, cursor: Cursor) => Promise<Attach>;

export type HistoryAssemblyFailureReason =
  | 'invalid-page'
  | 'unsolicited'
  | 'missing-page'
  | 'duplicate-page'
  | 'duplicate-snapshot'
  | 'header-mismatch'
  | 'budget-overflow'
  | 'active-limit'
  | 'timeout'
  | 'stale-grant'
  | 'detached'
  | 'replaced'
  | 'disconnect'
  | 'history-error';

export interface HistoryAssemblyFailure {
  readonly reason: HistoryAssemblyFailureReason;
  readonly source: 'baseline' | 'snapshot' | 'unknown';
  readonly generation: number;
  readonly requestId?: string;
  readonly sessionId?: string;
  readonly workspaceId?: string;
  readonly snapshotId?: string;
  readonly watermark?: Cursor;
  readonly code?: HistoryError['code'];
}

export class Profile2CallError extends Error {
  readonly code: Failure['code'];
  readonly reason: string;
  readonly capacity?: Capacity;
  readonly workerNow?: number;

  constructor(failure: Failure, meta?: { readonly now: number }) {
    super(failure.reason);
    this.name = 'Profile2CallError';
    this.code = failure.code;
    this.reason = failure.reason;
    if (failure.capacity !== undefined) {
      this.capacity = failure.capacity;
    }
    if (meta !== undefined) {
      this.workerNow = meta.now;
    }
  }
}

export interface WorkerClientOptions {
  readonly createSocket: WebSocketFactory;
  readonly callbacks?: WorkerClientCallbacks;
  /**
   * Opt-in protocol range for negotiation. Defaults to
   * {@link SUPPORTED_PROTOCOL_RANGE} (1..1).
   */
  readonly protocolRange?: ProtocolRange;
  /**
   * Optional custom profile negotiator. Defaults to intersecting
   * `protocolRange` (or 1..1) with the peer's offered or selected range.
   */
  readonly negotiate?: Negotiate;
}

export type WorkerClientState = 'idle' | 'connecting' | 'open' | 'closed';

/** Close code reported when the client drops a connection that stopped answering pings. */
export const PONG_TIMEOUT_CLOSE: WorkerClientClose = Object.freeze({
  code: 1006,
  reason: 'pong-timeout',
  local: true,
});

const SOCKET_ERROR_CLOSE: WorkerClientClose = Object.freeze({
  code: 1006,
  reason: 'socket-error',
  local: true,
});

const PROTOCOL_ERROR_CLOSE: WorkerClientClose = Object.freeze({
  code: WORKER_CLOSE_CODES.PROTOCOL_ERROR,
  reason: WORKER_CLOSE_REASONS[WORKER_CLOSE_CODES.PROTOCOL_ERROR],
  local: true,
});

/** Reasons for the standard close codes a peer or transport reports (RFC 6455). */
const STANDARD_CLOSE_REASONS: Readonly<Record<number, string>> = {
  1000: 'normal-closure',
  1001: 'going-away',
  1006: 'abnormal-closure',
  1009: 'message-too-big',
  1011: 'internal-error',
};

/**
 * The reason reported for a close the peer or transport made: the worker's
 * fixed reason for a 44xx code, a fixed name for a standard code, otherwise
 * `connection-closed`. The peer's own reason text is untrusted and dropped.
 */
export function peerCloseReason(code: number): string {
  if (isWorkerCloseCode(code)) {
    return WORKER_CLOSE_REASONS[code];
  }
  return STANDARD_CLOSE_REASONS[code] ?? 'connection-closed';
}

/**
 * Ask the transport to close a socket the client already detached from. A
 * transport that throws here has nothing left for the client to clean up.
 */
function closeSocket(
  socket: WebSocketLike,
  close?: { readonly code: number; readonly reason: string },
): void {
  try {
    if (close === undefined) {
      socket.close();
    } else {
      socket.close(close.code, close.reason);
    }
  } catch {
    // The client detached and failed every pending call before this call;
    // a close that throws leaves no client state to repair or report.
  }
}

// ---------------------------------------------------------------------------
// Client.
// ---------------------------------------------------------------------------

type Timer = ReturnType<typeof setTimeout>;

const UTF8_ENCODER = new TextEncoder();

function utf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).length;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const Profile2ErrorReplyEnvelopeSchema = ErrorFrameSchema.strict().extend({
  error: FailureSchema,
  meta: z.strictObject({ now: z.number() }),
});

const SessionTargetSchema = z.object({
  workspaceId: IdSchema,
  sessionId: IdSchema,
});

type ParsedV2Reply =
  | { readonly ok: false }
  | {
      readonly ok: true;
      readonly frame:
        | {
            readonly ok: true;
            readonly result: unknown;
            readonly meta: { readonly now: number };
          }
        | {
            readonly ok: false;
            readonly error: Failure;
            readonly meta: { readonly now: number };
          };
    };

interface PendingV1Call {
  readonly kind: 'v1';
  readonly method: WorkerMethod;
  readonly generation: number;
  readonly helloRange?: ProtocolRange;
  readonly attachSessionId?: string;
  readonly detachSessionId?: string;
  readonly timer: Timer;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

interface PendingV2Call {
  readonly kind: 'v2';
  readonly method: keyof V2;
  readonly generation: number;
  readonly workspaceId?: Id;
  readonly sessionId?: Id;
  readonly parseReply: (raw: unknown) => ParsedV2Reply;
  readonly timer: Timer;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

type PendingCall = PendingV1Call | PendingV2Call;

interface PendingOpen {
  readonly timer: Timer;
  readonly resolve: () => void;
  readonly reject: (error: WorkerClientError) => void;
}

interface V2Subscription {
  readonly requestId: string;
  readonly workspaceId: Id;
  readonly sessionId: Id;
  readonly epoch: string;
  readonly generation: number;
  readonly grantVersion: number;
}

interface HistoryAssembly {
  readonly head: HistoryHead;
  readonly pages: HistoryPage[];
  readonly bufferedEvents: EventFrame[];
  totalBytes: number;
  readonly generation: number;
  readonly grantVersion: number;
  readonly timer: Timer;
}

function extractHistoryHead(page: HistoryPage): HistoryHead {
  if (page.source === 'baseline') {
    return {
      source: 'baseline',
      requestId: page.requestId,
      snapshotId: page.snapshotId,
      workspaceId: page.workspaceId,
      sessionId: page.sessionId,
      watermark: page.watermark,
      pages: page.pages,
      eventCount: page.eventCount,
      seq: page.seq,
      ts: page.ts,
      historyMark: page.historyMark,
    };
  }
  return {
    source: 'snapshot',
    requestId: page.requestId,
    snapshotId: page.snapshotId,
    workspaceId: page.workspaceId,
    sessionId: page.sessionId,
    watermark: page.watermark,
    pages: page.pages,
    eventCount: page.eventCount,
    live: false,
    ...(page.drivenBy !== undefined ? { drivenBy: page.drivenBy } : {}),
  };
}

export class WorkerClient {
  private readonly createSocket: WebSocketFactory;
  private readonly callbacks: WorkerClientCallbacks;
  private readonly negotiate: Negotiate;

  private socket: WebSocketLike | null = null;
  private currentState: WorkerClientState = 'idle';
  private pendingOpen: PendingOpen | null = null;
  private readonly pending = new Map<string, PendingCall>();
  private nextId = 0;

  private generation = 0;
  private activeProfile: Profile = 1;
  private authenticated = false;
  private isControllerBound = false;
  private boundGrant: WorkerGrant | null = null;
  private grantRevoked = false;
  private grantVersion = 0;
  private v1LargeHistoryEnabled = false;
  private readonly attachedV1Sessions = new Set<string>();
  private readonly subscriptions = new Map<string, V2Subscription>();
  private readonly detachedV2Sessions = new Set<string>();
  private readonly activeAssemblies = new Map<string, HistoryAssembly>();
  private readonly seenSnapshotIds = new Set<string>();

  /** The single liveness timer: waits for the next ping, or for its pong. */
  private livenessTimer: Timer | null = null;
  private awaitingPong = false;

  constructor(options: WorkerClientOptions) {
    this.createSocket = options.createSocket;
    this.callbacks = options.callbacks ?? {};
    this.negotiate =
      options.negotiate ??
      createProfileNegotiator(
        options.protocolRange ?? SUPPORTED_PROTOCOL_RANGE,
      );
  }

  get state(): WorkerClientState {
    return this.currentState;
  }

  /** Number of calls waiting for an answer. */
  get inFlight(): number {
    return this.pending.size;
  }

  get profile(): Profile {
    return this.activeProfile;
  }

  get controllerBound(): boolean {
    return this.isControllerBound;
  }

  get authenticatedV1HistoryEnabled(): boolean {
    return this.v1LargeHistoryEnabled;
  }

  get inboundScope(): InboundScope {
    return {
      generation: this.generation,
      authenticated: this.authenticated,
      profile: this.activeProfile,
    };
  }

  /**
   * Opt in to the bounded 8 MiB inbound ceiling for authenticated v1
   * `worker:baseline` events and pending `session.attach` snapshots on the
   * current socket generation. Automatically cleared on close.
   */
  enableAuthenticatedV1History(generation = this.generation): boolean {
    if (
      this.currentState !== 'open' ||
      !this.authenticated ||
      this.activeProfile !== 1 ||
      generation !== this.generation
    ) {
      return false;
    }
    this.v1LargeHistoryEnabled = true;
    return true;
  }

  disableAuthenticatedV1History(): void {
    this.v1LargeHistoryEnabled = false;
  }

  /**
   * Update or revoke the active grant on this socket. Any in-flight profile 2
   * history assembly bound to the previous grant is discarded immediately.
   */
  updateGrant(grant: WorkerGrant | null): void {
    this.grantVersion += 1;
    this.boundGrant = grant;
    this.grantRevoked = grant === null;
    for (const requestId of [...this.activeAssemblies.keys()]) {
      this.failAssembly(requestId, 'stale-grant');
    }
    for (const [requestId, call] of [...this.pending.entries()]) {
      if (
        call.kind === 'v2' &&
        call.method === 'session.attach' &&
        (grant === null ||
          call.workspaceId === undefined ||
          !grant.workspaceIds.includes(call.workspaceId))
      ) {
        this.rejectPendingSnapshotAttach(
          requestId,
          'HISTORY_FAILED',
          'Session attach grant is no longer valid.',
        );
      }
    }
    for (const [sessionId, sub] of [...this.subscriptions.entries()]) {
      if (grant === null || !grant.workspaceIds.includes(sub.workspaceId)) {
        this.subscriptions.delete(sessionId);
        this.detachedV2Sessions.add(sessionId);
      } else {
        this.subscriptions.set(sessionId, {
          ...sub,
          grantVersion: this.grantVersion,
        });
      }
    }
  }

  /**
   * Open a new socket from the factory. Resolves when it opens; rejects with
   * `CONNECTION_CLOSED` if it closes or errors first, or `CALL_TIMEOUT` if it
   * does not open within the call timeout. Allowed from `idle` and `closed`.
   */
  connect(): Promise<void> {
    if (this.currentState === 'connecting' || this.currentState === 'open') {
      return Promise.reject(new WorkerClientError('CONNECTION_CLOSED'));
    }
    this.generation += 1;
    this.resetConnectionScope();

    let socket: WebSocketLike;
    try {
      socket = this.createSocket();
    } catch (cause) {
      // The host factory failed before any socket existed (bad endpoint,
      // transport not ready). The caller sees a closed connection; the cause
      // stays attached for the host's own log.
      this.currentState = 'closed';
      return Promise.reject(
        new WorkerClientError('CONNECTION_CLOSED', { cause }),
      );
    }

    this.socket = socket;
    this.currentState = 'connecting';
    this.awaitingPong = false;

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingOpen = null;
        this.teardown(socket);
        reject(new WorkerClientError('CALL_TIMEOUT'));
        closeSocket(socket);
      }, WORKER_LIMITS.callTimeoutMs);
      this.pendingOpen = { timer, resolve, reject };

      socket.onopen = () => this.handleOpen(socket);
      socket.onmessage = (event) => this.handleMessage(socket, event.data);
      socket.onclose = (event) =>
        this.handleSocketGone(socket, {
          code: event.code,
          reason: peerCloseReason(event.code),
          local: false,
        });
      socket.onerror = () => this.dropConnection(socket, SOCKET_ERROR_CLOSE);
      if (socket.ping) {
        socket.onpong = () => this.handlePong(socket);
      }
    });
  }

  /**
   * Send one request and wait for its answer. Rejects with the worker's code
   * for an error frame, `INVALID_PARAMS` for params the method table refuses
   * (nothing is sent), `INTERNAL` for a result that does not match the table,
   * or one of the local codes.
   */
  call<M extends WorkerMethod>(
    method: M,
    params: WorkerMethodParams<M>,
  ): Promise<WorkerMethodResult<M>> {
    const socket = this.socket;
    if (this.currentState !== 'open' || socket === null) {
      return Promise.reject(new WorkerClientError('NOT_CONNECTED'));
    }
    if (this.pending.size >= WORKER_LIMITS.maxInFlightRequests) {
      return Promise.reject(new WorkerClientError('TOO_MANY_IN_FLIGHT'));
    }
    const checked = parseParams(method, params);
    if (!checked.ok) {
      return Promise.reject(new WorkerClientError('INVALID_PARAMS'));
    }

    let helloRange: ProtocolRange | undefined;
    let attachSessionId: string | undefined;
    let detachSessionId: string | undefined;
    if (method === 'hello') {
      const helloParams = checked.value as WorkerMethodParams<'hello'>;
      if (this.negotiate(helloParams.protocol) === null) {
        return Promise.reject(new WorkerClientError('VERSION_MISMATCH'));
      }
      helloRange = helloParams.protocol;
    } else if (method === 'session.attach') {
      const attachParams =
        checked.value as WorkerMethodParams<'session.attach'>;
      attachSessionId = attachParams.sessionId;
    } else if (method === 'session.detach') {
      const detachParams =
        checked.value as WorkerMethodParams<'session.detach'>;
      detachSessionId = detachParams.sessionId;
    }

    this.nextId += 1;
    const id = String(this.nextId);
    const generation = this.generation;
    return new Promise<WorkerMethodResult<M>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new WorkerClientError('CALL_TIMEOUT'));
      }, WORKER_LIMITS.callTimeoutMs);
      this.pending.set(id, {
        kind: 'v1',
        method,
        generation,
        helloRange,
        attachSessionId,
        detachSessionId,
        timer,
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      try {
        socket.send(
          encodeFrame({
            v: FRAME_VERSION,
            kind: 'req',
            id,
            method,
            params: checked.value,
          }),
        );
      } catch (cause) {
        // A socket that throws on send has lost the connection, and may
        // never emit a close event. This call fails with the cause attached;
        // the connection-loss path fails the rest and reports the close once.
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new WorkerClientError('CONNECTION_CLOSED', { cause }));
        this.dropConnection(socket, SOCKET_ERROR_CLOSE);
      }
    });
  }

  /**
   * Send a profile 2 request after profile 2 negotiation and authentication.
   * Never sends to v1 connections; requires `controller.bind` before `work.watch`.
   */
  callV2<K extends keyof V2>(method: K, params: V2[K][0]): Promise<V2[K][1]> {
    const socket = this.socket;
    if (this.currentState !== 'open' || socket === null) {
      return Promise.reject(new WorkerClientError('NOT_CONNECTED'));
    }
    if (this.activeProfile !== 2) {
      return Promise.reject(
        new Profile2CallError({
          code: 'UNSUPPORTED',
          reason: 'Profile 2 is not active on this connection.',
        }),
      );
    }
    if (!this.authenticated) {
      return Promise.reject(
        new Profile2CallError({
          code: 'NOT_PERMITTED',
          reason: 'Connection must authenticate before profile 2 requests.',
        }),
      );
    }
    if (method === 'work.watch' && !this.isControllerBound) {
      return Promise.reject(
        new Profile2CallError({
          code: 'NOT_PERMITTED',
          reason: 'controller.bind must succeed before work.watch.',
        }),
      );
    }
    if (this.pending.size >= WORKER_LIMITS.maxInFlightRequests) {
      return Promise.reject(new WorkerClientError('TOO_MANY_IN_FLIGHT'));
    }
    const checkedParams = V2_METHOD_SCHEMAS[method].params.safeParse(params);
    if (!checkedParams.success) {
      return Promise.reject(new WorkerClientError('INVALID_PARAMS'));
    }

    let workspaceId: Id | undefined;
    let sessionId: Id | undefined;
    if (method === 'session.attach' || method === 'session.detach') {
      const target = SessionTargetSchema.safeParse(checkedParams.data);
      if (!target.success) {
        return Promise.reject(new WorkerClientError('INVALID_PARAMS'));
      }
      workspaceId = target.data.workspaceId;
      sessionId = target.data.sessionId;
    }

    if (
      method === 'session.attach' &&
      workspaceId !== undefined &&
      (this.grantRevoked ||
        (this.boundGrant !== null && !this.isWorkspaceGranted(workspaceId)))
    ) {
      return Promise.reject(
        new Profile2CallError({
          code: 'NOT_PERMITTED',
          reason: 'Workspace is outside the active grant.',
        }),
      );
    }

    this.nextId += 1;
    const id = String(this.nextId);
    const frame = {
      v: FRAME_VERSION,
      kind: 'req' as const,
      id,
      method,
      params: checkedParams.data,
    };
    const checkedFrame = request2Schema(method).safeParse(frame);
    if (!checkedFrame.success) {
      return Promise.reject(new WorkerClientError('INVALID_PARAMS'));
    }

    if (method === 'session.attach' && sessionId !== undefined) {
      this.replaceSessionSubscription(sessionId);
      this.detachedV2Sessions.delete(sessionId);
    } else if (method === 'session.detach' && sessionId !== undefined) {
      this.detachSessionSubscription(sessionId);
    }

    const schema = reply2Schema(method);
    const parseReply = (raw: unknown): ParsedV2Reply => {
      const parsed = schema.safeParse(raw);
      return parsed.success ? { ok: true, frame: parsed.data } : { ok: false };
    };

    const generation = this.generation;
    return new Promise<V2[K][1]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (method === 'session.attach' && this.activeAssemblies.has(id)) {
          this.discardAssembly(id, 'timeout', false);
        }
        reject(new WorkerClientError('CALL_TIMEOUT'));
      }, WORKER_LIMITS.callTimeoutMs);
      this.pending.set(id, {
        kind: 'v2',
        method,
        generation,
        workspaceId,
        sessionId,
        parseReply,
        timer,
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      try {
        socket.send(JSON.stringify(checkedFrame.data));
      } catch (cause) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new WorkerClientError('CONNECTION_CLOSED', { cause }));
        this.dropConnection(socket, SOCKET_ERROR_CLOSE);
      }
    });
  }

  /** Profile 2 attach/replay helper matching {@link ReadPage}. */
  readPage(session: Session, cursor: Cursor, pageCursor?: Id): Promise<Attach> {
    return this.callV2('session.attach', {
      workspaceId: session.workspaceId,
      sessionId: session.sessionId,
      cursorPosition: cursor,
      ...(pageCursor !== undefined ? { cursor: pageCursor } : {}),
    });
  }

  /** Close the connection. Pending calls fail with `CONNECTION_CLOSED`. */
  close(code = 1000, reason = 'client-close'): void {
    const socket = this.socket;
    if (socket === null) {
      return;
    }
    this.handleSocketGone(socket, { code, reason, local: true });
    closeSocket(socket, { code, reason });
  }

  // -------------------------------------------------------------------------
  // Socket events.
  // -------------------------------------------------------------------------

  private handleOpen(socket: WebSocketLike): void {
    if (socket !== this.socket || this.currentState !== 'connecting') {
      return;
    }
    this.currentState = 'open';
    const open = this.pendingOpen;
    this.pendingOpen = null;
    if (open) {
      clearTimeout(open.timer);
      open.resolve();
    }
    this.scheduleNextPing(socket);
  }

  private handleMessage(socket: WebSocketLike, data: unknown): void {
    if (socket !== this.socket || this.currentState !== 'open') {
      return;
    }
    if (typeof data !== 'string') {
      this.protocolError(socket);
      return;
    }
    if (this.activeProfile === 2) {
      this.handleProfile2Message(socket, data);
      return;
    }
    this.handleV1Message(socket, data);
  }

  private handleV1Message(socket: WebSocketLike, data: string): void {
    const allowLargeV1 =
      this.v1LargeHistoryEnabled &&
      this.authenticated &&
      this.activeProfile === 1;
    const maxBytes = allowLargeV1
      ? ClientInbound.authenticatedV1HistoryBytes
      : ClientInbound.normalBytes;
    if (data.length > maxBytes) {
      this.protocolError(socket);
      return;
    }
    const byteLength = utf8ByteLength(data);
    if (byteLength > maxBytes) {
      this.protocolError(socket);
      return;
    }
    const parsed = parseWorkerFrame(data, maxBytes);
    if (!parsed.ok) {
      this.protocolError(socket);
      return;
    }
    const frame = parsed.frame;
    if (
      byteLength > ClientInbound.normalBytes &&
      !this.isAllowedLargeV1Frame(frame)
    ) {
      this.protocolError(socket);
      return;
    }
    switch (frame.kind) {
      case 'res':
        this.settle(frame);
        return;
      case 'evt':
        this.callbacks.onEvent?.(frame);
        return;
      case 'ctl':
        this.callbacks.onControl?.(frame);
        return;
    }
  }

  private isAllowedLargeV1Frame(frame: WorkerFrame): boolean {
    if (frame.kind === 'evt') {
      return (
        frame.type === 'worker:baseline' &&
        this.attachedV1Sessions.has(frame.sessionId)
      );
    }
    if (frame.kind === 'res' && frame.ok) {
      const pending = this.pending.get(frame.id);
      if (
        pending === undefined ||
        pending.kind !== 'v1' ||
        pending.method !== 'session.attach'
      ) {
        return false;
      }
      const checked = parseResult('session.attach', frame.result);
      return checked.ok && checked.value.mode === 'snapshot';
    }
    return false;
  }

  private handleProfile2Message(socket: WebSocketLike, data: string): void {
    if (data.length > HistoryLimits.frameBytes) {
      this.protocolError(socket);
      return;
    }
    const byteLength = utf8ByteLength(data);
    if (byteLength > HistoryLimits.frameBytes) {
      this.protocolError(socket);
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch {
      // degradation-audit: reported - invalid JSON triggers protocolError(),
      // closing the socket with PROTOCOL_ERROR_CLOSE and failing pending calls.
      this.protocolError(socket);
      return;
    }
    if (
      !isPlainRecord(raw) ||
      raw['v'] !== FRAME_VERSION ||
      typeof raw['kind'] !== 'string'
    ) {
      this.protocolError(socket);
      return;
    }
    switch (raw['kind']) {
      case 'res':
        this.handleProfile2Response(socket, raw);
        return;
      case 'evt':
        this.handleProfile2Event(socket, byteLength, raw);
        return;
      case 'ctl':
        this.handleProfile2Control(socket, raw);
        return;
      case 'history':
        this.handleProfile2HistoryPage(socket, byteLength, raw);
        return;
      case 'history-error':
        this.handleProfile2HistoryError(socket, raw);
        return;
      default:
        this.protocolError(socket);
    }
  }

  private handleProfile2Response(
    socket: WebSocketLike,
    raw: Record<string, unknown>,
  ): void {
    const id = raw['id'];
    const ok = raw['ok'];
    if (
      typeof id !== 'string' ||
      id.length < 1 ||
      id.length > WORKER_LIMITS.maxRequestIdLength ||
      typeof ok !== 'boolean'
    ) {
      this.protocolError(socket);
      return;
    }
    const call = this.pending.get(id);
    if (call === undefined) {
      const validLate = ok
        ? ResultFrameSchema.safeParse(raw).success
        : ErrorFrameSchema.safeParse(raw).success ||
          Profile2ErrorReplyEnvelopeSchema.safeParse(raw).success;
      if (!validLate) {
        this.protocolError(socket);
      }
      return;
    }
    if (call.kind === 'v1') {
      const parsed = ok
        ? ResultFrameSchema.safeParse(raw)
        : ErrorFrameSchema.safeParse(raw);
      if (!parsed.success) {
        this.protocolError(socket);
        return;
      }
      this.settle(parsed.data);
      return;
    }

    this.pending.delete(id);
    clearTimeout(call.timer);
    const parsed = call.parseReply(raw);
    if (!parsed.ok) {
      if (call.method === 'session.attach' && this.activeAssemblies.has(id)) {
        this.discardAssembly(id, 'header-mismatch', false);
      }
      call.reject(new WorkerClientError('INTERNAL'));
      return;
    }
    if (!parsed.frame.ok) {
      if (call.method === 'session.attach' && this.activeAssemblies.has(id)) {
        this.discardAssembly(id, 'history-error', false);
      }
      call.reject(new Profile2CallError(parsed.frame.error, parsed.frame.meta));
      return;
    }
    if (call.method === 'controller.bind') {
      this.isControllerBound = true;
      call.resolve(parsed.frame.result);
      return;
    }
    if (call.method === 'session.attach') {
      this.settleProfile2Attach(
        id,
        call,
        parsed.frame.result,
        parsed.frame.meta,
      );
      return;
    }
    call.resolve(parsed.frame.result);
  }

  private settleProfile2Attach(
    requestId: string,
    call: PendingV2Call,
    rawResult: unknown,
    meta: { readonly now: number },
  ): void {
    const parsedWire = WireAttachSchema.safeParse(rawResult);
    if (!parsedWire.success) {
      if (this.activeAssemblies.has(requestId)) {
        this.discardAssembly(requestId, 'header-mismatch', false);
      }
      call.reject(new WorkerClientError('INTERNAL'));
      return;
    }
    const wire = parsedWire.data;
    if (wire.mode === 'log') {
      if (call.workspaceId !== undefined && call.sessionId !== undefined) {
        this.subscriptions.set(call.sessionId, {
          requestId,
          workspaceId: call.workspaceId,
          sessionId: call.sessionId,
          epoch: wire.epoch,
          generation: this.generation,
          grantVersion: this.grantVersion,
        });
      }
      call.resolve(wire);
      return;
    }

    const assembly = this.activeAssemblies.get(requestId);
    if (
      assembly === undefined ||
      assembly.head.source !== 'snapshot' ||
      assembly.pages.length !== assembly.head.pages
    ) {
      if (assembly !== undefined) {
        this.discardAssembly(requestId, 'missing-page', false);
      } else {
        this.reportHistoryFailure({
          reason: 'missing-page',
          source: 'snapshot',
          generation: this.generation,
          requestId,
          sessionId: call.sessionId,
          workspaceId: call.workspaceId,
        });
      }
      call.reject(
        new Profile2CallError(
          {
            code: 'HISTORY_FAILED',
            reason: 'Snapshot response arrived without complete history pages.',
          },
          meta,
        ),
      );
      return;
    }

    if (
      assembly.generation !== this.generation ||
      assembly.grantVersion !== this.grantVersion ||
      this.grantRevoked ||
      (this.boundGrant !== null &&
        !this.isWorkspaceGranted(assembly.head.workspaceId))
    ) {
      this.discardAssembly(requestId, 'stale-grant', false);
      call.reject(
        new Profile2CallError(
          {
            code: 'HISTORY_FAILED',
            reason: 'Snapshot history grant is no longer valid.',
          },
          meta,
        ),
      );
      return;
    }

    if (
      call.workspaceId !== assembly.head.workspaceId ||
      call.sessionId !== assembly.head.sessionId ||
      !matchesHistoryHead(assembly.head, wire.history)
    ) {
      this.discardAssembly(requestId, 'header-mismatch', false);
      call.reject(
        new Profile2CallError(
          {
            code: 'HISTORY_FAILED',
            reason: 'Snapshot attach header did not match received pages.',
          },
          meta,
        ),
      );
      return;
    }

    if (assembly.totalBytes > HistoryLimits.totalBytes) {
      this.discardAssembly(requestId, 'budget-overflow', false);
      call.reject(
        new Profile2CallError(
          {
            code: 'HISTORY_TOO_LARGE',
            reason: 'Snapshot history exceeded byte budget.',
          },
          meta,
        ),
      );
      return;
    }

    if (!HistoryPagesSchema.safeParse(assembly.pages).success) {
      this.discardAssembly(requestId, 'invalid-page', false);
      call.reject(
        new Profile2CallError(
          {
            code: 'HISTORY_FAILED',
            reason: 'Snapshot history pages failed final validation.',
          },
          meta,
        ),
      );
      return;
    }

    clearTimeout(assembly.timer);
    this.activeAssemblies.delete(requestId);
    const { history: _history, ...rest } = wire;
    const assembled = AttachSchema.safeParse({
      ...rest,
      events: assembly.pages.flatMap((page) => page.events),
    });
    if (!assembled.success) {
      this.reportHistoryFailure({
        reason: 'invalid-page',
        source: 'snapshot',
        generation: this.generation,
        requestId,
        sessionId: assembly.head.sessionId,
        workspaceId: assembly.head.workspaceId,
        snapshotId: assembly.head.snapshotId,
        watermark: assembly.head.watermark,
      });
      call.reject(
        new Profile2CallError(
          {
            code: 'HISTORY_FAILED',
            reason: 'Assembled snapshot attach failed validation.',
          },
          meta,
        ),
      );
      return;
    }
    call.resolve(assembled.data);
  }

  private handleProfile2Control(
    socket: WebSocketLike,
    raw: Record<string, unknown>,
  ): void {
    const push = Push2Schema.safeParse(raw);
    if (push.success) {
      if (!this.authenticated) {
        this.protocolError(socket);
        return;
      }
      this.callbacks.onPush?.(push.data);
      return;
    }
    const ctl = ControlFrameSchema.safeParse(raw);
    if (!ctl.success) {
      this.protocolError(socket);
      return;
    }
    const payload = CONTROL_PAYLOAD_SCHEMAS[ctl.data.type].safeParse(
      ctl.data.payload,
    );
    if (!payload.success) {
      this.protocolError(socket);
      return;
    }
    if (ctl.data.type === 'resync-required') {
      const resync = CONTROL_PAYLOAD_SCHEMAS['resync-required'].safeParse(
        payload.data,
      );
      if (resync.success) {
        this.replaceSessionSubscription(resync.data.sessionId);
      }
    }
    this.callbacks.onControl?.({ ...ctl.data, payload: payload.data });
  }

  private handleProfile2Event(
    socket: WebSocketLike,
    byteLength: number,
    raw: Record<string, unknown>,
  ): void {
    if (!this.authenticated) {
      this.protocolError(socket);
      return;
    }
    const parsed = EventFrame2Schema.safeParse(raw);
    if (!parsed.success) {
      this.protocolError(socket);
      return;
    }
    const frame: EventFrame = parsed.data;
    if (this.detachedV2Sessions.has(frame.sessionId)) {
      return;
    }
    const sub = this.subscriptions.get(frame.sessionId);
    if (sub !== undefined && sub.epoch !== frame.epoch) {
      return;
    }
    const activeBaseline = this.findBaselineAssembly(frame.sessionId);
    if (activeBaseline !== undefined) {
      if (frame.epoch !== activeBaseline.head.watermark.epoch) {
        return;
      }
      if (activeBaseline.totalBytes + byteLength > HistoryLimits.totalBytes) {
        this.failAssembly(activeBaseline.head.requestId, 'budget-overflow');
        return;
      }
      activeBaseline.totalBytes += byteLength;
      activeBaseline.bufferedEvents.push(frame);
      return;
    }
    this.callbacks.onEvent?.(frame);
  }

  private handleProfile2HistoryPage(
    socket: WebSocketLike,
    byteLength: number,
    raw: Record<string, unknown>,
  ): void {
    if (!this.authenticated) {
      this.protocolError(socket);
      return;
    }
    const parsed = HistoryPageSchema.safeParse(raw);
    if (!parsed.success) {
      const requestId =
        typeof raw['requestId'] === 'string' ? raw['requestId'] : undefined;
      const sessionId =
        typeof raw['sessionId'] === 'string' ? raw['sessionId'] : undefined;
      const source =
        raw['source'] === 'baseline' || raw['source'] === 'snapshot'
          ? raw['source']
          : 'unknown';
      if (requestId !== undefined && this.activeAssemblies.has(requestId)) {
        this.failAssembly(requestId, 'invalid-page');
        return;
      }
      if (requestId !== undefined) {
        this.rejectPendingSnapshotAttach(
          requestId,
          'HISTORY_FAILED',
          'History page failed validation.',
        );
      }
      this.reportHistoryFailure({
        reason: 'invalid-page',
        source,
        generation: this.generation,
        requestId,
        sessionId,
      });
      return;
    }

    const page = parsed.data;
    if (
      this.grantRevoked ||
      (this.boundGrant !== null && !this.isWorkspaceGranted(page.workspaceId))
    ) {
      if (this.activeAssemblies.has(page.requestId)) {
        this.failAssembly(page.requestId, 'stale-grant');
      } else {
        this.failUnstartedHistory(page, 'stale-grant');
      }
      return;
    }

    if (page.source === 'snapshot') {
      const pending = this.pending.get(page.requestId);
      if (
        pending === undefined ||
        pending.kind !== 'v2' ||
        pending.method !== 'session.attach' ||
        pending.generation !== this.generation ||
        pending.workspaceId !== page.workspaceId ||
        pending.sessionId !== page.sessionId
      ) {
        if (this.activeAssemblies.has(page.requestId)) {
          this.failAssembly(page.requestId, 'unsolicited');
        } else {
          this.reportHistoryFailure({
            reason: 'unsolicited',
            source: 'snapshot',
            generation: this.generation,
            requestId: page.requestId,
            sessionId: page.sessionId,
            workspaceId: page.workspaceId,
            snapshotId: page.snapshotId,
            watermark: page.watermark,
          });
        }
        return;
      }
    } else {
      const sub = this.subscriptions.get(page.sessionId);
      if (
        sub === undefined ||
        sub.requestId !== page.requestId ||
        sub.workspaceId !== page.workspaceId ||
        sub.generation !== this.generation ||
        sub.grantVersion !== this.grantVersion ||
        sub.epoch !== page.watermark.epoch
      ) {
        if (this.activeAssemblies.has(page.requestId)) {
          this.failAssembly(page.requestId, 'unsolicited');
        } else {
          this.reportHistoryFailure({
            reason: 'unsolicited',
            source: 'baseline',
            generation: this.generation,
            requestId: page.requestId,
            sessionId: page.sessionId,
            workspaceId: page.workspaceId,
            snapshotId: page.snapshotId,
            watermark: page.watermark,
          });
        }
        return;
      }
    }

    let assembly = this.activeAssemblies.get(page.requestId);
    if (assembly === undefined) {
      if (page.index !== 0) {
        this.failUnstartedHistory(page, 'missing-page');
        return;
      }
      if (this.seenSnapshotIds.has(page.snapshotId)) {
        this.failUnstartedHistory(page, 'duplicate-snapshot');
        return;
      }
      if (this.activeAssemblies.size >= HistoryLimits.activePerSocket) {
        this.failUnstartedHistory(page, 'active-limit');
        return;
      }
      if (byteLength > HistoryLimits.totalBytes) {
        this.failUnstartedHistory(page, 'budget-overflow');
        return;
      }
      this.seenSnapshotIds.add(page.snapshotId);
      const timer = setTimeout(() => {
        if (socket !== this.socket || this.currentState !== 'open') {
          return;
        }
        this.failAssembly(page.requestId, 'timeout');
      }, HistoryLimits.timeoutMs);
      assembly = {
        head: extractHistoryHead(page),
        pages: [page],
        bufferedEvents: [],
        totalBytes: byteLength,
        generation: this.generation,
        grantVersion: this.grantVersion,
        timer,
      };
      this.activeAssemblies.set(page.requestId, assembly);
    } else {
      if (
        assembly.generation !== this.generation ||
        assembly.grantVersion !== this.grantVersion
      ) {
        this.failAssembly(page.requestId, 'stale-grant');
        return;
      }
      if (!matchesHistoryHead(assembly.head, page)) {
        this.failAssembly(page.requestId, 'header-mismatch');
        return;
      }
      if (page.index < assembly.pages.length) {
        this.failAssembly(page.requestId, 'duplicate-page');
        return;
      }
      if (page.index > assembly.pages.length) {
        this.failAssembly(page.requestId, 'missing-page');
        return;
      }
      if (assembly.totalBytes + byteLength > HistoryLimits.totalBytes) {
        this.failAssembly(page.requestId, 'budget-overflow');
        return;
      }
      assembly.pages.push(page);
      assembly.totalBytes += byteLength;
      const seenEvents = assembly.pages.reduce(
        (sum, item) => sum + item.events.length,
        0,
      );
      if (seenEvents > assembly.head.eventCount) {
        this.failAssembly(page.requestId, 'header-mismatch');
        return;
      }
    }

    if (assembly.pages.length < assembly.head.pages) {
      return;
    }

    if (!HistoryPagesSchema.safeParse(assembly.pages).success) {
      this.failAssembly(page.requestId, 'header-mismatch');
      return;
    }

    if (assembly.head.source === 'snapshot') {
      return;
    }

    const head = assembly.head;
    const queued = assembly.bufferedEvents;
    clearTimeout(assembly.timer);
    this.activeAssemblies.delete(page.requestId);
    const baselineFrame: EventFrame = {
      v: FRAME_VERSION,
      kind: 'evt',
      sessionId: head.sessionId,
      epoch: head.watermark.epoch,
      seq: head.seq,
      type: 'worker:baseline',
      ts: head.ts,
      payload: {
        events: assembly.pages.flatMap((item) => item.events),
        historyMark: head.historyMark,
      },
    };
    this.callbacks.onEvent?.(baselineFrame);
    for (const queuedFrame of queued) {
      if (
        socket !== this.socket ||
        this.currentState !== 'open' ||
        this.subscriptions.get(head.sessionId)?.requestId !== head.requestId
      ) {
        break;
      }
      this.callbacks.onEvent?.(queuedFrame);
    }
  }

  private handleProfile2HistoryError(
    socket: WebSocketLike,
    raw: Record<string, unknown>,
  ): void {
    if (!this.authenticated) {
      this.protocolError(socket);
      return;
    }
    const parsed = HistoryErrorSchema.safeParse(raw);
    if (!parsed.success) {
      this.protocolError(socket);
      return;
    }
    const frame = parsed.data;
    const sub = this.subscriptions.get(frame.sessionId);
    if (
      sub === undefined ||
      sub.requestId !== frame.requestId ||
      sub.generation !== this.generation ||
      sub.epoch !== frame.watermark.epoch
    ) {
      return;
    }
    const assembly = this.activeAssemblies.get(frame.requestId);
    if (assembly !== undefined) {
      clearTimeout(assembly.timer);
      this.activeAssemblies.delete(frame.requestId);
    }
    this.subscriptions.delete(frame.sessionId);
    this.detachedV2Sessions.add(frame.sessionId);
    this.callbacks.onHistoryError?.(frame);
    this.reportHistoryFailure({
      reason: 'history-error',
      source: 'baseline',
      generation: this.generation,
      requestId: frame.requestId,
      sessionId: frame.sessionId,
      workspaceId: sub.workspaceId,
      watermark: frame.watermark,
      code: frame.code,
    });
  }

  private settle(frame: ResultFrame | ErrorFrame): void {
    const call = this.pending.get(frame.id);
    if (call === undefined || call.kind !== 'v1') {
      // No waiting call with this id: the call already timed out and the
      // answer arrived late. Its caller has its CALL_TIMEOUT already.
      return;
    }
    this.pending.delete(frame.id);
    clearTimeout(call.timer);
    if (frame.ok) {
      const result = parseResult(call.method, frame.result);
      if (!result.ok) {
        call.reject(new WorkerClientError('INTERNAL'));
        return;
      }
      if (call.method === 'hello') {
        const hello = result.value as WorkerMethodResult<'hello'>;
        const selected = this.negotiate({
          min: hello.protocol,
          max: hello.protocol,
        });
        const inOffered =
          call.helloRange === undefined ||
          (hello.protocol >= call.helloRange.min &&
            hello.protocol <= call.helloRange.max);
        if (selected === null || !inOffered) {
          call.reject(new WorkerClientError('VERSION_MISMATCH'));
          return;
        }
        this.activeProfile = selected;
      } else if (call.method === 'auth') {
        const auth = result.value as WorkerMethodResult<'auth'>;
        this.authenticated = true;
        this.grantVersion += 1;
        this.boundGrant = auth.role === 'client' ? auth.grant : null;
        this.grantRevoked = false;
      } else if (
        call.method === 'session.attach' &&
        call.attachSessionId !== undefined
      ) {
        const attach = result.value as WorkerMethodResult<'session.attach'>;
        if (attach.mode === 'log') {
          this.attachedV1Sessions.add(call.attachSessionId);
        } else {
          this.attachedV1Sessions.delete(call.attachSessionId);
        }
      } else if (
        call.method === 'session.detach' &&
        call.detachSessionId !== undefined
      ) {
        this.attachedV1Sessions.delete(call.detachSessionId);
      }
      call.resolve(result.value);
      return;
    }
    const { code, ref, detail } = frame.error;
    call.reject(
      new WorkerClientError(code, {
        ref: code === 'PAIRING_REJECTED' ? undefined : ref,
        detail: sanitizeErrorDetail(code, detail),
      }),
    );
  }

  private isWorkspaceGranted(workspaceId: string): boolean {
    return (
      this.boundGrant !== null &&
      this.boundGrant.workspaceIds.includes(workspaceId)
    );
  }

  private findBaselineAssembly(sessionId: string): HistoryAssembly | undefined {
    for (const assembly of this.activeAssemblies.values()) {
      if (
        assembly.head.source === 'baseline' &&
        assembly.head.sessionId === sessionId
      ) {
        return assembly;
      }
    }
    return undefined;
  }

  private replaceSessionSubscription(sessionId: string): void {
    const existing = this.subscriptions.get(sessionId);
    if (existing !== undefined) {
      this.subscriptions.delete(sessionId);
      if (this.activeAssemblies.has(existing.requestId)) {
        this.discardAssembly(existing.requestId, 'replaced', false);
      }
    }
  }

  private detachSessionSubscription(sessionId: string): void {
    this.detachedV2Sessions.add(sessionId);
    this.subscriptions.delete(sessionId);
    for (const [requestId, assembly] of [...this.activeAssemblies.entries()]) {
      if (assembly.head.sessionId === sessionId) {
        this.failAssembly(requestId, 'detached');
      }
    }
    for (const [requestId, call] of [...this.pending.entries()]) {
      if (call.kind === 'v2' && call.sessionId === sessionId) {
        this.rejectPendingSnapshotAttach(
          requestId,
          'HISTORY_FAILED',
          'Session was detached before attach completed.',
        );
      }
    }
  }

  private failUnstartedHistory(
    page: HistoryPage,
    reason: HistoryAssemblyFailureReason,
  ): void {
    if (page.source === 'snapshot') {
      this.rejectPendingSnapshotAttach(
        page.requestId,
        reason === 'budget-overflow' ? 'HISTORY_TOO_LARGE' : 'HISTORY_FAILED',
        `Snapshot history failed (${reason}).`,
      );
    } else if (
      this.subscriptions.get(page.sessionId)?.requestId === page.requestId
    ) {
      this.subscriptions.delete(page.sessionId);
      this.detachedV2Sessions.add(page.sessionId);
    }
    this.reportHistoryFailure({
      reason,
      source: page.source,
      generation: this.generation,
      requestId: page.requestId,
      sessionId: page.sessionId,
      workspaceId: page.workspaceId,
      snapshotId: page.snapshotId,
      watermark: page.watermark,
    });
  }

  private failAssembly(
    requestId: string,
    reason: HistoryAssemblyFailureReason,
  ): void {
    this.discardAssembly(requestId, reason, true);
  }

  private discardAssembly(
    requestId: string,
    reason: HistoryAssemblyFailureReason,
    rejectSnapshotCall: boolean,
  ): void {
    const assembly = this.activeAssemblies.get(requestId);
    if (assembly === undefined) {
      return;
    }
    clearTimeout(assembly.timer);
    this.activeAssemblies.delete(requestId);
    if (assembly.head.source === 'baseline') {
      if (
        this.subscriptions.get(assembly.head.sessionId)?.requestId === requestId
      ) {
        this.subscriptions.delete(assembly.head.sessionId);
      }
      this.detachedV2Sessions.add(assembly.head.sessionId);
    } else if (rejectSnapshotCall) {
      this.rejectPendingSnapshotAttach(
        requestId,
        reason === 'budget-overflow' ? 'HISTORY_TOO_LARGE' : 'HISTORY_FAILED',
        `Snapshot history failed (${reason}).`,
      );
    }
    this.reportHistoryFailure({
      reason,
      source: assembly.head.source,
      generation: assembly.generation,
      requestId: assembly.head.requestId,
      sessionId: assembly.head.sessionId,
      workspaceId: assembly.head.workspaceId,
      snapshotId: assembly.head.snapshotId,
      watermark: assembly.head.watermark,
    });
  }

  private rejectPendingSnapshotAttach(
    requestId: string,
    code: 'HISTORY_TOO_LARGE' | 'HISTORY_FAILED',
    reason: string,
  ): void {
    const pending = this.pending.get(requestId);
    if (
      pending === undefined ||
      pending.kind !== 'v2' ||
      pending.method !== 'session.attach'
    ) {
      return;
    }
    this.pending.delete(requestId);
    clearTimeout(pending.timer);
    pending.reject(new Profile2CallError({ code, reason }));
  }

  private reportHistoryFailure(failure: HistoryAssemblyFailure): void {
    this.callbacks.onHistoryFailure?.(failure);
  }

  private resetConnectionScope(): void {
    this.activeProfile = 1;
    this.authenticated = false;
    this.isControllerBound = false;
    this.boundGrant = null;
    this.grantRevoked = false;
    this.grantVersion += 1;
    this.v1LargeHistoryEnabled = false;
    this.attachedV1Sessions.clear();
    this.subscriptions.clear();
    this.detachedV2Sessions.clear();
    this.seenSnapshotIds.clear();
    for (const assembly of this.activeAssemblies.values()) {
      clearTimeout(assembly.timer);
    }
    this.activeAssemblies.clear();
  }

  private protocolError(socket: WebSocketLike): void {
    this.handleSocketGone(socket, PROTOCOL_ERROR_CLOSE);
    closeSocket(socket, PROTOCOL_ERROR_CLOSE);
  }

  /** The client ends the connection itself: fail everything, then close the socket. */
  private dropConnection(
    socket: WebSocketLike,
    close: WorkerClientClose,
  ): void {
    this.handleSocketGone(socket, close);
    closeSocket(socket);
  }

  /** The connection ended (any cause). Idempotent per socket. */
  private handleSocketGone(
    socket: WebSocketLike,
    close: WorkerClientClose,
  ): void {
    if (socket !== this.socket) {
      return;
    }
    const wasOpen = this.currentState === 'open';
    const open = this.pendingOpen;
    this.pendingOpen = null;
    this.teardown(socket);
    if (open) {
      clearTimeout(open.timer);
      open.reject(new WorkerClientError('CONNECTION_CLOSED'));
    }
    if (wasOpen) {
      this.callbacks.onClose?.(close);
    }
  }

  /** Detach from the socket, stop the liveness timer and fail every pending call. */
  private teardown(socket: WebSocketLike): void {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    if (socket.ping) {
      socket.onpong = null;
    }
    this.socket = null;
    this.currentState = 'closed';
    this.stopLiveness();
    const discarded = [...this.activeAssemblies.values()];
    this.resetConnectionScope();
    const calls = [...this.pending.values()];
    this.pending.clear();
    for (const call of calls) {
      clearTimeout(call.timer);
      call.reject(new WorkerClientError('CONNECTION_CLOSED'));
    }
    for (const assembly of discarded) {
      this.reportHistoryFailure({
        reason: 'disconnect',
        source: assembly.head.source,
        generation: assembly.generation,
        requestId: assembly.head.requestId,
        sessionId: assembly.head.sessionId,
        workspaceId: assembly.head.workspaceId,
        snapshotId: assembly.head.snapshotId,
        watermark: assembly.head.watermark,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Liveness (W1): ping every 20 s, pong within 10 s, one timer.
  // -------------------------------------------------------------------------

  private scheduleNextPing(socket: WebSocketLike): void {
    if (!socket.ping) {
      return;
    }
    this.stopLiveness();
    this.livenessTimer = setTimeout(
      () => this.sendPing(socket),
      WORKER_LIMITS.pingIntervalMs,
    );
  }

  private sendPing(socket: WebSocketLike): void {
    this.livenessTimer = null;
    if (socket !== this.socket || this.currentState !== 'open') {
      return;
    }
    this.awaitingPong = true;
    this.livenessTimer = setTimeout(() => {
      this.livenessTimer = null;
      this.dropConnection(socket, PONG_TIMEOUT_CLOSE);
    }, WORKER_LIMITS.pongTimeoutMs);
    try {
      socket.ping?.();
    } catch {
      // A transport that cannot send a ping has lost the connection. This
      // runs in a timer callback, so nothing may escape it.
      this.dropConnection(socket, SOCKET_ERROR_CLOSE);
    }
  }

  private handlePong(socket: WebSocketLike): void {
    if (socket !== this.socket || !this.awaitingPong) {
      return;
    }
    this.awaitingPong = false;
    this.scheduleNextPing(socket);
  }

  private stopLiveness(): void {
    if (this.livenessTimer !== null) {
      clearTimeout(this.livenessTimer);
      this.livenessTimer = null;
    }
  }
}
