import { Duplex } from 'node:stream';
import WebSocket from 'ws';
import {
  ClientInbound,
  Profile2CallError,
  SUPPORTED_PROTOCOL_RANGE,
  WorkerClient,
  WorkerClientError,
  type Cursor,
  type EventFrame,
  type HistoryAssemblyFailure,
  type HistoryError,
  type WebSocketLike,
  type WorkerMethod,
  type WorkerMethodParams,
  type WorkerMethodResult,
} from '@ptah-extension/worker-protocol';
import type {
  MachineConnectionState,
  MachineStateReason,
  MachinesEventPayload,
  MachinesStatePayload,
  MachineVersions,
} from '@ptah-extension/shared';
import { SshHostTrustError, type PinnedSshInvocation } from './ssh-host-trust';
import { createSshStdioTransport } from './ssh-stdio-transport';

const BACKOFF = [1000, 2000, 5000, 10000, 30000] as const;
const WS_CLOSE_MESSAGE_TOO_BIG = 1009;
type SessionCursor = { epoch?: string; seq: number };
type Timer = ReturnType<typeof setTimeout>;
type ExchangeResult = WorkerMethodResult<'pair.exchange'> & {
  workerMachineId: string;
};

/**
 * Thrown when an incoming SSH transport delivers more than the pre-auth 1 MiB
 * budget before authentication, grant, and worker identity checks complete.
 */
export class PreAuthPayloadExceededError extends Error {
  readonly code = 'PRE_AUTH_PAYLOAD_EXCEEDED';

  constructor(readonly maxBytes: number) {
    super(
      `Pre-auth incoming transport exceeded ${maxBytes} bytes before authentication.`,
    );
    this.name = 'PreAuthPayloadExceededError';
  }
}

export function isOversizeWebSocketError(error: unknown): boolean {
  if (error instanceof PreAuthPayloadExceededError) return true;
  if (typeof error !== 'object' || error === null) return false;
  return (
    (error as { code?: unknown }).code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH'
  );
}

/**
 * Duplex wrapper that bounds incoming SSH stream bytes before `ws` buffers any
 * payload during pre-auth handshake steps. Fails closed without forwarding the
 * overflowing chunk.
 */
export class PreAuthBoundedDuplex extends Duplex {
  private guarded = true;
  private preAuthBytes = 0;
  private violated = false;
  private readonly onUpstreamData: (chunk: Buffer | string) => void;
  private readonly onUpstreamEnd: () => void;
  private readonly onUpstreamError: (error: Error) => void;
  private readonly onUpstreamClose: () => void;

  constructor(
    private readonly upstream: Duplex,
    readonly maxPreAuthBytes: number = ClientInbound.normalBytes,
    private readonly onViolation?: () => void,
  ) {
    super();
    this.onUpstreamData = (chunk: Buffer | string) => {
      if (this.violated || this.destroyed) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (this.guarded) {
        if (this.preAuthBytes + buf.byteLength > this.maxPreAuthBytes) {
          this.violated = true;
          this.upstream.pause();
          const error = new PreAuthPayloadExceededError(this.maxPreAuthBytes);
          this.onViolation?.();
          if (!this.upstream.destroyed) {
            this.upstream.on('error', noopErrorHandler);
            this.upstream.destroy(error);
          }
          if (!this.destroyed) {
            this.destroy(error);
          }
          return;
        }
        this.preAuthBytes += buf.byteLength;
      }
      if (!this.push(buf)) {
        this.upstream.pause();
      }
    };
    this.onUpstreamEnd = () => {
      if (!this.destroyed && !this.violated) {
        this.push(null);
      }
    };
    this.onUpstreamError = (error: Error) => {
      if (!this.destroyed) {
        this.destroy(error);
      }
    };
    this.onUpstreamClose = () => {
      if (!this.destroyed) {
        this.destroy();
      }
    };
    this.upstream.on('data', this.onUpstreamData);
    this.upstream.on('end', this.onUpstreamEnd);
    this.upstream.on('error', this.onUpstreamError);
    this.upstream.on('close', this.onUpstreamClose);
  }

  get isGuarded(): boolean {
    return this.guarded;
  }

  get isViolated(): boolean {
    return this.violated;
  }

  get preAuthBytesRead(): number {
    return this.preAuthBytes;
  }

  /**
   * Release the pre-auth stream byte cap only after auth, grant, and pinned
   * worker identity verification succeed.
   */
  release(): void {
    if (!this.violated) {
      this.guarded = false;
    }
  }

  override _read(): void {
    if (!this.violated && !this.upstream.destroyed) {
      this.upstream.resume();
    }
  }

  override _write(
    chunk: Buffer | string,
    encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    if (this.violated || this.upstream.destroyed) {
      callback(new Error('Transport closed'));
      return;
    }
    this.upstream.write(chunk, encoding, callback);
  }

  override _final(callback: (error?: Error | null) => void): void {
    if (this.upstream.destroyed) {
      callback();
      return;
    }
    this.upstream.end(callback);
  }

  override _destroy(
    error: Error | null,
    callback: (error?: Error | null) => void,
  ): void {
    this.upstream.off('data', this.onUpstreamData);
    this.upstream.off('end', this.onUpstreamEnd);
    this.upstream.off('close', this.onUpstreamClose);
    // Keep a no-op error listener on upstream even if already destroyed, since
    // Node emits 'error' on nextTick after upstream.destroy(error).
    this.upstream.on('error', noopErrorHandler);
    this.upstream.off('error', this.onUpstreamError);
    if (!this.upstream.destroyed) {
      this.upstream.destroy(error ?? undefined);
    }
    callback(error);
  }
}

function noopErrorHandler(): void {
  // Handled by the owning PreAuthBoundedDuplex.
}

export interface MachineHistoryError {
  readonly source: 'oversize' | 'history-error' | 'history-assembly';
  readonly code:
    'HISTORY_TOO_LARGE' | 'HISTORY_FAILED' | 'PRE_AUTH_PAYLOAD_EXCEEDED';
  readonly message: string;
  readonly sessionId?: string;
  readonly closeCode?: number;
  readonly watermark?: Cursor;
}

export interface GuardedWorkerSocketResult {
  readonly socket: WebSocketLike;
  readonly preAuthGuard: PreAuthBoundedDuplex;
  readonly destroy: () => void;
}

export interface CreateGuardedWorkerSocketOptions {
  readonly url: string;
  readonly transport: Duplex;
  readonly mode: 'paired' | 'pairing';
  readonly createWebSocket?: (
    url: string,
    options: WebSocket.ClientOptions,
  ) => WebSocket;
  readonly onOversize?: (preAuthViolated: boolean) => void;
}

/**
 * Construct a WebSocket over an SSH Duplex with compression disabled, a 1 MiB
 * pre-auth incoming stream guard, and an 8 MiB ws ceiling strictly limited to
 * the paired SSH data path (pairing stays at 1 MiB). No private `ws` mutation.
 */
export function createGuardedWorkerSocket(
  options: CreateGuardedWorkerSocketOptions,
): GuardedWorkerSocketResult {
  let oversizeReported = false;
  const reportOversize = (preAuthViolated: boolean) => {
    if (oversizeReported) return;
    oversizeReported = true;
    options.onOversize?.(preAuthViolated);
  };
  const preAuthGuard = new PreAuthBoundedDuplex(
    options.transport,
    ClientInbound.normalBytes,
    () => reportOversize(true),
  );
  const maxPayload =
    options.mode === 'paired'
      ? ClientInbound.authenticatedV1HistoryBytes
      : ClientInbound.normalBytes;
  // ws accepts a Duplex at runtime; its declaration restricts this hook to net.Socket.
  const socketOptions = {
    createConnection: () => preAuthGuard,
    maxPayload,
    perMessageDeflate: false,
  } as unknown as WebSocket.ClientOptions;
  const ws = options.createWebSocket
    ? options.createWebSocket(options.url, socketOptions)
    : new WebSocket(options.url, socketOptions);
  const socket: WebSocketLike = {
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    onpong: null,
    send: (data) => ws.send(data),
    close: (code, reason) => ws.close(code, reason),
    ping: () => ws.ping(),
  };
  const destroyStreams = () => {
    if (!preAuthGuard.destroyed) preAuthGuard.destroy();
    if (!options.transport.destroyed) options.transport.destroy();
  };
  ws.on('open', () => socket.onopen?.());
  ws.on('message', (data) => socket.onmessage?.({ data: data.toString() }));
  ws.on('close', (code) => {
    destroyStreams();
    socket.onclose?.({ code, reason: '' });
  });
  ws.on('error', (error) => {
    if (isOversizeWebSocketError(error) || preAuthGuard.isViolated) {
      reportOversize(preAuthGuard.isViolated);
      destroyStreams();
      try {
        if (typeof ws.terminate === 'function') ws.terminate();
      } catch {
        // Socket is already closing or mocked without terminate().
      }
      socket.onclose?.({ code: WS_CLOSE_MESSAGE_TOO_BIG, reason: '' });
      return;
    }
    socket.onerror?.(error);
  });
  ws.on('pong', () => socket.onpong?.());
  return {
    socket,
    preAuthGuard,
    destroy: destroyStreams,
  };
}

export interface VerifiedMachineTransport {
  readonly invocation: PinnedSshInvocation;
  readonly identityFile: string;
}

/** Replace this snapshot whenever effective connection requirements change. */
export interface MachineConnectionRequirements {
  prepareTransport(signal: AbortSignal): Promise<VerifiedMachineTransport>;
  persistWorkerIdentity?(id: string, signal: AbortSignal): Promise<void>;
}

interface SessionTrack {
  attached: boolean;
  generation: number;
  applied?: SessionCursor;
  received?: SessionCursor;
  /** Tracks which attach generation last mutated `applied` in flight. */
  appliedGeneration: number;
  /** First sequence seen in flight for the current attach generation. */
  inFlightFirstSeq?: { epoch: string; seq: number };
  /** Epoch whose next forwarded frame starts a restarted replay (flagged). */
  restartEpoch?: string;
}

/** Identity of an attempt is its generation. Its resources never move to another attempt. */
interface ConnectionAttempt {
  readonly requirements?: MachineConnectionRequirements;
  readonly controller: AbortController;
  readonly exchange: boolean;
  readonly attachChains: Map<string, Promise<unknown>>;
  client?: WorkerClient;
  transport?: Duplex;
  preAuthGuard?: PreAuthBoundedDuplex;
  destroySocket?: () => void;
  authStarted?: boolean;
  finalizing?: boolean;
  peerClosed?: boolean;
  oversize?: boolean;
  preAuthViolated?: boolean;
}

function connectionError(
  error: unknown,
): WorkerClientError | SshHostTrustError {
  if (error instanceof SshHostTrustError)
    return new SshHostTrustError(error.reason);
  return error instanceof WorkerClientError
    ? new WorkerClientError(error.code, {
        ref: error.ref,
        detail: error.detail,
      })
    : new WorkerClientError('CONNECTION_CLOSED');
}

function isHistoryFailureError(error: unknown): error is Profile2CallError {
  return (
    error instanceof Profile2CallError &&
    (error.code === 'HISTORY_TOO_LARGE' || error.code === 'HISTORY_FAILED')
  );
}

export interface MachineConnectionOptions {
  machineId: string;
  alias: string;
  token?: string;
  workerMachineId?: string;
  onTokenRejected?: () => Promise<void>;
  ptahVersion: string;
  port?: number;
  requirements?: MachineConnectionRequirements;
  createTransport?: (
    alias: string,
    verified?: VerifiedMachineTransport,
  ) => Duplex;
  createWebSocket?: (
    url: string,
    options: WebSocket.ClientOptions,
  ) => WebSocket;
  createClient?: (callbacks: {
    onEvent(frame: EventFrame): void;
    onClose(code: number): void;
    onHistoryError?(frame: HistoryError): void;
    onHistoryFailure?(failure: HistoryAssemblyFailure): void;
  }) => WorkerClient;
  onState?: (state: MachinesStatePayload) => void;
  onEvent?: (event: MachinesEventPayload) => void;
  onHistoryError?: (error: MachineHistoryError) => void;
  random?: () => number;
  now?: () => number;
  setTimer?: (callback: () => void, delay: number) => Timer;
  clearTimer?: (timer: Timer) => void;
}

export class MachineConnection {
  readonly machineId: string;
  readonly alias: string;
  private token?: string;
  private requirements?: MachineConnectionRequirements;
  private active?: ConnectionAttempt;
  private workerMachineId?: string;
  /** Closed-set cause of the current state, pushed with `machines:state`. */
  reason?: MachineStateReason;
  /** Most recent bounded oversize or history failure; cleared on manual retry. */
  historyError?: MachineHistoryError;
  private timer?: Timer;
  private attempts = 0;
  private disposed = false;
  private connecting?: Promise<void>;
  private exchanging?: Promise<ExchangeResult>;
  private readonly sessions = new Map<string, SessionTrack>();
  private readonly detachGenerations = new Map<string, number>();
  private readonly pendingCursors = new WeakMap<
    SessionCursor,
    SessionCursor | undefined
  >();
  state: MachineConnectionState;
  nextRetryAt?: number;
  lastSeenAt?: number;
  versions?: MachineVersions;

  constructor(private readonly options: MachineConnectionOptions) {
    this.machineId = options.machineId;
    this.alias = options.alias;
    this.token = options.token;
    this.workerMachineId = options.workerMachineId;
    this.requirements = options.requirements;
    this.state =
      this.token &&
      (this.workerMachineId || this.requirements?.persistWorkerIdentity)
        ? 'offline'
        : 'unpaired';
    if (this.token && this.state === 'unpaired')
      this.reason = 're-pair-required';
  }

  private beginAttempt(exchange: boolean): ConnectionAttempt {
    const attempt: ConnectionAttempt = {
      requirements: this.requirements,
      controller: new AbortController(),
      exchange,
      attachChains: new Map(),
    };
    this.active = attempt;
    return attempt;
  }

  private requireCurrent(attempt: ConnectionAttempt): void {
    if (this.active !== attempt) throw new WorkerClientError('NOT_CONNECTED');
  }

  private closeAttempt(attempt: ConnectionAttempt): void {
    if (this.active === attempt) this.active = undefined;
    attempt.controller.abort();
    const { client, transport, destroySocket } = attempt;
    attempt.client = undefined;
    attempt.transport = undefined;
    attempt.preAuthGuard = undefined;
    attempt.destroySocket = undefined;
    try {
      client?.close();
    } finally {
      destroySocket?.();
      transport?.destroy();
    }
  }

  private invalidate(preserveFinalization = false): void {
    this.cancelTimer();
    this.connecting = undefined;
    for (const [id, track] of this.sessions) {
      let saved: SessionCursor | undefined = track.applied;
      while (saved && this.pendingCursors.has(saved))
        saved = this.pendingCursors.get(saved);
      if (saved === track.applied) continue;
      if (saved) {
        track.applied = saved;
      } else {
        this.sessions.delete(id);
      }
    }
    const attempt = this.active;
    this.active = undefined;
    if (attempt?.finalizing && preserveFinalization) {
      // Keep only the exchange client's compensation path alive until finally.
      attempt.controller.abort();
    } else if (attempt) {
      this.closeAttempt(attempt);
    }
  }

  private socket(
    attempt: ConnectionAttempt,
    verified: VerifiedMachineTransport | undefined,
  ): WebSocketLike {
    this.requireCurrent(attempt);
    const port = this.options.port ?? 41873;
    const transport = this.options.createTransport
      ? this.options.createTransport(this.alias, verified)
      : verified
        ? createSshStdioTransport(
            verified.invocation,
            verified.identityFile,
            port,
          )
        : createSshStdioTransport(this.alias, port);
    attempt.transport = transport;
    const url = `ws://127.0.0.1:${port}/rpc`;
    const guarded = createGuardedWorkerSocket({
      url,
      transport,
      mode: attempt.exchange ? 'pairing' : 'paired',
      createWebSocket: this.options.createWebSocket,
      onOversize: (preAuthViolated) => {
        attempt.oversize = true;
        if (preAuthViolated) attempt.preAuthViolated = true;
      },
    });
    attempt.preAuthGuard = guarded.preAuthGuard;
    attempt.destroySocket = guarded.destroy;
    return guarded.socket;
  }

  private emit(): void {
    this.options.onState?.({
      machineId: this.machineId,
      state: this.state,
      nextRetryAt: this.nextRetryAt,
      lastSeenAt: this.lastSeenAt,
      versions: this.versions,
      ...(this.reason ? { reason: this.reason } : {}),
    });
  }

  private recordHistoryError(error: MachineHistoryError): void {
    this.historyError = error;
    this.options.onHistoryError?.(error);
  }

  private cancelTimer(): void {
    if (this.timer !== undefined)
      (this.options.clearTimer ?? clearTimeout)(this.timer);
    this.timer = undefined;
    this.nextRetryAt = undefined;
  }

  private makeClient(
    attempt: ConnectionAttempt,
    verified: VerifiedMachineTransport | undefined,
  ): WorkerClient {
    this.requireCurrent(attempt);
    if (attempt.requirements && verified?.invocation.route.alias !== this.alias)
      throw new WorkerClientError('NOT_CONNECTED');
    const callbacks = {
      onEvent: (frame: EventFrame) => {
        if (this.active === attempt && !attempt.exchange) this.event(frame);
      },
      onClose: (code: number) => {
        if (this.active === attempt && !attempt.exchange)
          this.closed(attempt, code);
      },
      onHistoryError: (frame: HistoryError) => {
        if (this.active === attempt && !attempt.exchange) {
          this.handleHistoryErrorFrame(frame);
        }
      },
      onHistoryFailure: (failure: HistoryAssemblyFailure) => {
        if (this.active === attempt && !attempt.exchange) {
          this.handleHistoryAssemblyFailure(failure);
        }
      },
    };
    const client =
      this.options.createClient?.(callbacks) ??
      new WorkerClient({
        createSocket: () => this.socket(attempt, verified),
        callbacks: {
          onEvent: callbacks.onEvent,
          onClose: (close) => callbacks.onClose(close.code),
          onHistoryError: callbacks.onHistoryError,
          onHistoryFailure: callbacks.onHistoryFailure,
        },
      });
    attempt.client = client;
    return client;
  }

  private handleHistoryErrorFrame(frame: HistoryError): void {
    // Do not auto-retry or loop replays after worker reports a history error.
    this.sessions.delete(frame.sessionId);
    this.recordHistoryError({
      source: 'history-error',
      code: frame.code === 'TOO_LARGE' ? 'HISTORY_TOO_LARGE' : 'HISTORY_FAILED',
      message:
        frame.code === 'TOO_LARGE'
          ? 'Session history exceeded the maximum size limit.'
          : 'Session history could not be delivered.',
      sessionId: frame.sessionId,
      watermark: frame.watermark,
    });
  }

  private handleHistoryAssemblyFailure(failure: HistoryAssemblyFailure): void {
    if (failure.reason === 'history-error') {
      // Already reported through handleHistoryErrorFrame.
      return;
    }
    if (failure.sessionId) {
      this.sessions.delete(failure.sessionId);
    }
    this.recordHistoryError({
      source: 'history-assembly',
      code:
        failure.reason === 'budget-overflow'
          ? 'HISTORY_TOO_LARGE'
          : 'HISTORY_FAILED',
      message: `Session history assembly failed (${failure.reason}).`,
      sessionId: failure.sessionId,
      watermark: failure.watermark,
    });
  }

  private async hello(client: WorkerClient, attempt: ConnectionAttempt) {
    await client.connect();
    this.requireCurrent(attempt);
    const hello = await client.call('hello', {
      protocol: SUPPORTED_PROTOCOL_RANGE,
      client: { name: 'Ptah Electron', version: this.options.ptahVersion },
    });
    this.requireCurrent(attempt);
    return hello;
  }

  private closed(attempt: ConnectionAttempt, code: number): void {
    attempt.peerClosed = true;
    const wasOversize = attempt.oversize === true;
    const wasPreAuth = attempt.preAuthViolated === true;
    this.invalidate();
    if (wasOversize) {
      // Bound locally detected oversize failures: report an error, surface a
      // state reason, and suppress automatic reconnect / replay loops.
      if (!wasPreAuth) {
        this.sessions.clear();
      }
      this.reason = 'session-reattach-failed';
      this.state = 'offline';
      this.recordHistoryError({
        source: 'oversize',
        code: wasPreAuth ? 'PRE_AUTH_PAYLOAD_EXCEEDED' : 'HISTORY_TOO_LARGE',
        message: wasPreAuth
          ? 'Remote machine sent more than 1 MiB before authentication.'
          : 'Remote machine sent a payload exceeding the maximum inbound limit.',
        closeCode: code,
      });
      this.emit();
      return;
    }
    if (code === 4409) {
      this.reason = undefined;
      this.state = 'version-mismatch';
      this.emit();
      return;
    }
    if (code === 4401 || code === 4410) {
      if (attempt.authStarted && this.workerMachineId) this.rejectToken();
      else this.schedule();
      return;
    }
    this.schedule();
  }

  private rejectToken(): void {
    this.token = undefined;
    this.cancelTimer();
    this.reason = 're-pair-required';
    this.state = 'unpaired';
    this.emit();
    // degradation-audit: reported - the machine is already 'unpaired' and the state
    // push reports it; a failed keyring delete leaves only a token the worker rejected.
    void this.options.onTokenRejected?.().catch(() => undefined);
  }

  private schedule(): void {
    if (
      this.disposed ||
      this.state === 'version-mismatch' ||
      this.state === 'unpaired'
    )
      return;
    this.cancelTimer();
    this.reason = undefined;
    this.state = 'offline';
    const base = BACKOFF[Math.min(this.attempts++, BACKOFF.length - 1)];
    const delay = Math.round(
      base * (0.8 + 0.4 * (this.options.random ?? Math.random)()),
    );
    this.nextRetryAt = (this.options.now ?? Date.now)() + delay;
    const timer = (this.options.setTimer ?? setTimeout)(() => {
      if (this.timer !== timer) return;
      this.timer = undefined;
      // degradation-audit: reported - connect() moves the state to offline and schedules
      // the next retry itself; the machines:state push reports the failure.
      void this.connect().catch(() => undefined);
    }, delay);
    this.timer = timer;
    this.emit();
  }

  /**
   * Mark a tracked session detached without removing its last applied cursor so
   * transport frames received while detached cannot promote or deduplicate
   * view progress before an explicit replay attaches.
   */
  markSessionDetached(sessionId: string): void {
    this.detachGenerations.set(
      sessionId,
      (this.detachGenerations.get(sessionId) ?? 0) + 1,
    );
    const track = this.sessions.get(sessionId);
    if (!track) return;
    track.attached = false;
    track.generation += 1;
  }

  private event(frame: EventFrame): void {
    if (this.disposed) return;
    this.lastSeenAt = (this.options.now ?? Date.now)();
    const track = this.sessions.get(frame.sessionId);
    if (!track) {
      this.options.onEvent?.({
        machineId: this.machineId,
        sessionId: frame.sessionId,
        epoch: frame.epoch,
        seq: frame.seq,
        type: frame.type,
        payload: frame.payload,
      });
      return;
    }
    if (
      !track.received ||
      track.received.epoch !== frame.epoch ||
      frame.seq > track.received.seq
    ) {
      track.received = { epoch: frame.epoch, seq: frame.seq };
    }
    // While detached, never promote applied progress or deduplicate against
    // received-only transport progress.
    if (!track.attached) {
      return;
    }
    // A restart attach is pending: only the start of its replay may come
    // first. The worker puts every row that it appended before it handled the
    // attach into the replay, and sends later rows after the replay. So a
    // frame that comes first and is not a baseline is a live row of the
    // earlier subscription, and the replay sends it again. Drop it: if it took
    // the flag, the replay rows below it would be dropped as duplicates.
    if (
      track.restartEpoch === frame.epoch &&
      frame.type !== 'worker:baseline'
    ) {
      return;
    }
    const previous = track.applied;
    if (previous && previous.epoch === frame.epoch && frame.seq <= previous.seq)
      return;
    if (
      !track.inFlightFirstSeq ||
      track.inFlightFirstSeq.epoch !== frame.epoch ||
      track.appliedGeneration !== track.generation
    ) {
      track.inFlightFirstSeq = { epoch: frame.epoch, seq: frame.seq };
    }
    track.applied = { epoch: frame.epoch, seq: frame.seq };
    track.appliedGeneration = track.generation;
    const restart = track.restartEpoch === frame.epoch;
    track.restartEpoch = undefined;
    this.options.onEvent?.({
      machineId: this.machineId,
      sessionId: frame.sessionId,
      epoch: frame.epoch,
      seq: frame.seq,
      type: frame.type,
      payload: frame.payload,
      ...(restart ? { restart: true as const } : {}),
    });
  }

  /**
   * Invalidate before revalidating, including when a changed policy blocks the
   * connection. A replacement snapshot always opens a fresh transport.
   */
  async setRequirements(
    requirements: MachineConnectionRequirements,
  ): Promise<void> {
    if (this.disposed || this.requirements === requirements) return;
    this.requirements = requirements;
    this.state = this.token ? 'offline' : 'unpaired';
    this.reason = undefined;
    this.versions = undefined;
    this.attempts = 0;
    this.invalidate(true);
    if (this.exchanging) {
      this.emit();
      // degradation-audit: reported - The exchange caller receives the rejection. This wait only drains the invalidated attempt.
      await this.exchanging.catch(() => undefined);
      if (this.disposed || this.requirements !== requirements) return;
    }
    if (this.token) await this.connect();
    else this.emit();
  }

  connect(): Promise<void> {
    if (this.connecting) return this.connecting;
    if (this.disposed || this.exchanging || this.state === 'connected')
      return Promise.resolve();
    const token = this.token;
    if (!token) return Promise.resolve();
    if (!this.workerMachineId && !this.requirements?.persistWorkerIdentity) {
      this.cancelTimer();
      this.reason = 're-pair-required';
      this.state = 'unpaired';
      this.emit();
      return Promise.resolve();
    }
    this.cancelTimer();
    this.reason = undefined;
    this.historyError = undefined;
    this.state = 'reconnecting';
    const attempt = this.beginAttempt(false);
    const tracked = Promise.resolve()
      .then(() => this.open(attempt, token))
      .finally(() => {
        if (this.connecting === tracked) this.connecting = undefined;
      });
    this.connecting = tracked;
    this.emit();
    return tracked;
  }

  private async open(attempt: ConnectionAttempt, token: string): Promise<void> {
    if (this.active !== attempt) return;
    const local = {
      ptahVersion: this.options.ptahVersion,
      protocol: SUPPORTED_PROTOCOL_RANGE,
    };
    this.versions = { local };
    try {
      const signal = attempt.controller.signal;
      const verified = attempt.requirements
        ? await attempt.requirements.prepareTransport(signal)
        : undefined;
      const client = this.makeClient(attempt, verified);
      const hello = await this.hello(client, attempt);
      this.requireCurrent(attempt);
      this.versions = {
        local,
        remote: {
          ptahVersion: hello.worker.ptahVersion,
          protocol: { min: hello.protocol, max: hello.protocol },
        },
      };
      const workerId = hello.worker.machineId;
      if (this.workerMachineId && workerId !== this.workerMachineId)
        this.failWorkerIdentity();
      attempt.authStarted = true;
      const auth = await client.call('auth', { token });
      this.requireCurrent(attempt);
      if (auth.role !== 'client' || auth.grant.machineId !== workerId)
        this.failWorkerIdentity();
      if (!this.workerMachineId) {
        await attempt.requirements?.persistWorkerIdentity?.(workerId, signal);
        this.requireCurrent(attempt);
        this.workerMachineId = workerId;
      }

      // Release the 1 MiB pre-auth stream guard and opt into P2's bounded 8 MiB
      // v1 history acceptance ONLY after auth, grant, and worker identity pass.
      attempt.preAuthGuard?.release();
      if (
        client.profile === 1 &&
        typeof client.enableAuthenticatedV1History === 'function'
      ) {
        client.enableAuthenticatedV1History(client.inboundScope.generation);
      }

      let reattachFailed = false;
      for (const [sessionId, track] of [...this.sessions.entries()]) {
        if (!track.attached) continue;
        const startCursor: SessionCursor = track.applied ?? { seq: 0 };
        const attachGen = ++track.generation;
        const detachGen = this.detachGenerations.get(sessionId) ?? 0;
        track.inFlightFirstSeq = undefined;
        try {
          await this.serializeAttach(attempt, sessionId, async () => {
            this.requireCurrent(attempt);
            if ((this.detachGenerations.get(sessionId) ?? 0) !== detachGen)
              return;
            await this.attachLog(
              attempt,
              sessionId,
              startCursor,
              track,
              attachGen,
              true,
            );
          });
        } catch (error) {
          // degradation-audit: reported - The active attempt emits session-reattach-failed so the renderer can retry log attachment.
          if (this.active !== attempt) return;
          this.sessions.delete(sessionId);
          if (isHistoryFailureError(error)) {
            this.recordHistoryError({
              source: 'history-error',
              code:
                error.code === 'HISTORY_TOO_LARGE'
                  ? 'HISTORY_TOO_LARGE'
                  : 'HISTORY_FAILED',
              message: error.reason,
              sessionId,
            });
          } else {
            reattachFailed = true;
          }
        }
        if (this.active !== attempt) return;
      }
      this.reason = reattachFailed ? 'session-reattach-failed' : undefined;
      this.state = 'connected';
      this.attempts = 0;
      this.lastSeenAt = (this.options.now ?? Date.now)();
      this.emit();
    } catch (error) {
      if (this.active !== attempt) {
        if (attempt.peerClosed) throw connectionError(error);
        return;
      }
      const wasOversize =
        attempt.oversize === true || isOversizeWebSocketError(error);
      const wasPreAuth =
        attempt.preAuthViolated === true ||
        error instanceof PreAuthPayloadExceededError;
      this.closeAttempt(attempt);
      const failure = connectionError(error);
      if (wasOversize) {
        if (!wasPreAuth) {
          this.sessions.clear();
        }
        this.reason = 'session-reattach-failed';
        this.state = 'offline';
        this.recordHistoryError({
          source: 'oversize',
          code: wasPreAuth ? 'PRE_AUTH_PAYLOAD_EXCEEDED' : 'HISTORY_TOO_LARGE',
          message: wasPreAuth
            ? 'Remote machine sent more than 1 MiB before authentication.'
            : 'Remote machine sent a payload exceeding the maximum inbound limit.',
          closeCode: WS_CLOSE_MESSAGE_TOO_BIG,
        });
        this.emit();
      } else if (
        failure instanceof WorkerClientError &&
        failure.code === 'VERSION_MISMATCH'
      ) {
        this.state = 'version-mismatch';
        this.emit();
      } else if (
        failure instanceof WorkerClientError &&
        failure.code === 'PAIRING_REJECTED'
      ) {
        this.reason ??= 're-pair-required';
        this.state = 'unpaired';
        this.emit();
      } else if (
        failure instanceof SshHostTrustError &&
        (failure.reason === 'confirmation-required' ||
          failure.reason === 'host-key-changed')
      ) {
        this.state = 'offline';
        this.emit();
      } else {
        this.schedule();
      }
      throw failure;
    }
  }

  private failWorkerIdentity(): never {
    this.reason = 'worker-identity-changed';
    throw new WorkerClientError('PAIRING_REJECTED');
  }

  async exchange(
    code: string,
    validate?: (
      result: ExchangeResult,
      revoke: () => Promise<void>,
    ) => Promise<void>,
  ): Promise<ExchangeResult> {
    if (
      this.disposed ||
      this.exchanging ||
      this.connecting ||
      this.state === 'reconnecting' ||
      this.state === 'connected'
    )
      throw new Error(
        'Pairing cannot start while a connection is in progress or disposed.',
      );

    this.cancelTimer();
    const attempt = this.beginAttempt(true);
    const operation = Promise.resolve()
      .then(async () => {
        try {
          const verified = attempt.requirements
            ? await attempt.requirements.prepareTransport(
                attempt.controller.signal,
              )
            : undefined;
          const client = this.makeClient(attempt, verified);
          const hello = await this.hello(client, attempt);
          this.requireCurrent(attempt);
          const result = await client.call('pair.exchange', {
            code,
            clientName: 'Ptah Electron',
          });
          this.requireCurrent(attempt);
          const paired = { ...result, workerMachineId: hello.worker.machineId };
          if (validate) {
            attempt.finalizing = true;
            try {
              await validate(paired, async () => {
                try {
                  await client.call('auth', { token: result.token });
                  await client.call('token.revokeSelf', {});
                } catch (error) {
                  throw connectionError(error);
                }
              });
            } catch {
              throw new WorkerClientError('PAIRING_REJECTED');
            }
          }
          this.requireCurrent(attempt);
          return paired;
        } catch (error) {
          if (this.active === attempt && this.token) this.schedule();
          throw connectionError(error);
        } finally {
          this.closeAttempt(attempt);
        }
      })
      .finally(() => {
        if (this.exchanging === operation) this.exchanging = undefined;
      });
    this.exchanging = operation;
    return operation;
  }

  setWorkerMachineId(id: string): void {
    if (this.disposed || this.workerMachineId === id) return;
    this.workerMachineId = id;
    if (this.active) {
      this.invalidate(true);
      this.state = this.token ? 'offline' : 'unpaired';
      this.reason = undefined;
      this.emit();
    }
  }

  clearToken(): void {
    if (this.disposed) return;
    this.token = undefined;
    this.invalidate();
    this.reason = undefined;
    this.state = 'unpaired';
    this.emit();
  }

  setToken(token: string): void {
    if (this.disposed || (this.token === token && this.state === 'connected'))
      return;
    this.invalidate();
    this.token = token;
    this.reason = undefined;
    this.historyError = undefined;
    this.state = 'offline';
    this.attempts = 0;
    this.emit();
  }

  hasToken(): boolean {
    return this.token !== undefined;
  }

  retry(): Promise<void> {
    if (this.connecting) return this.connecting;
    if (this.disposed || this.exchanging || this.state === 'connected')
      return Promise.resolve();
    this.state = this.token ? 'offline' : 'unpaired';
    this.historyError = undefined;
    this.attempts = 0;
    return this.connect();
  }

  async call<M extends WorkerMethod>(
    method: M,
    params: WorkerMethodParams<M>,
  ): Promise<WorkerMethodResult<M>> {
    const attempt = this.active;
    if (this.state !== 'connected' || !attempt)
      throw new WorkerClientError('NOT_CONNECTED');
    return this.callCurrent(attempt, method, params);
  }

  private async callCurrent<M extends WorkerMethod>(
    attempt: ConnectionAttempt,
    method: M,
    params: WorkerMethodParams<M>,
  ): Promise<WorkerMethodResult<M>> {
    const client = attempt.client;
    if (this.active !== attempt || !client)
      throw new WorkerClientError('NOT_CONNECTED');
    try {
      const result = await client.call(method, params);
      this.requireCurrent(attempt);
      return result;
    } catch (error) {
      this.requireCurrent(attempt);
      throw connectionError(error);
    }
  }

  private serializeAttach<T>(
    attempt: ConnectionAttempt,
    sessionId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const previous = attempt.attachChains.get(sessionId) ?? Promise.resolve();
    const run = previous.then(
      () => work(),
      () => work(),
    );
    const tracked = run.then(
      () => undefined,
      () => undefined,
    );
    attempt.attachChains.set(sessionId, tracked);
    void tracked.finally(() => {
      if (attempt.attachChains.get(sessionId) === tracked) {
        attempt.attachChains.delete(sessionId);
      }
    });
    return run;
  }

  async attach(sessionId: string, afterSeq = 0) {
    const connection = this.active;
    if (this.state !== 'connected' || !connection)
      throw new WorkerClientError('NOT_CONNECTED');
    const detachGen = this.detachGenerations.get(sessionId) ?? 0;
    return this.serializeAttach(connection, sessionId, async () => {
      this.requireCurrent(connection);
      if ((this.detachGenerations.get(sessionId) ?? 0) !== detachGen) {
        throw new WorkerClientError('NOT_CONNECTED');
      }
      const existing = this.sessions.get(sessionId);
      const previous = existing?.applied;
      const previousAttached = existing?.attached ?? false;
      const cursor: SessionCursor = { epoch: previous?.epoch, seq: afterSeq };
      const track: SessionTrack = existing ?? {
        attached: true,
        generation: 0,
        appliedGeneration: 0,
      };
      const attachGen = ++track.generation;
      track.attached = true;
      track.applied = cursor;
      track.inFlightFirstSeq = undefined;
      this.sessions.set(sessionId, track);
      this.pendingCursors.set(cursor, previous);
      try {
        return await this.attachLog(
          connection,
          sessionId,
          cursor,
          track,
          attachGen,
        );
      } catch (error) {
        // A failed re-attach keeps the cursor the app already tracked, so the
        // next reconnect re-attaches from it, unless events delivered while the
        // attach was in flight advanced it: that newer cursor stays. A first
        // attach that fails leaves nothing tracked, again unless events
        // advanced it: those events were delivered, so the session is live.
        if (
          this.sessions.get(sessionId) === track &&
          track.applied === cursor
        ) {
          if (previous) {
            track.applied = previous;
            track.attached = previousAttached;
          } else {
            this.sessions.delete(sessionId);
          }
        }
        throw error;
      } finally {
        this.pendingCursors.delete(cursor);
      }
    });
  }

  /**
   * Attaches from `cursor` and moves the tracked cursor to the result. The
   * epoch rides along, so a worker whose log was recreated answers from the
   * new log's start (W7). A cursor past the head of the log the worker
   * answered from belongs to a log it no longer has: attach again from the
   * start of the current epoch.
   */
  private async attachLog(
    attempt: ConnectionAttempt,
    sessionId: string,
    cursor: SessionCursor,
    track: SessionTrack,
    attachGen: number,
    resume = false,
  ): Promise<WorkerMethodResult<'session.attach'>> {
    // A new attach replaces a restart that is still pending. A reconnect
    // resumes it: no frame of the restarted log reached the app, so the first
    // one must still carry the flag.
    if (!resume) track.restartEpoch = undefined;
    const result = await this.callCurrent(attempt, 'session.attach', {
      sessionId,
      afterSeq: cursor.seq,
      ...(cursor.epoch ? { epoch: cursor.epoch } : {}),
    });
    this.requireCurrent(attempt);
    if (result.mode !== 'log') {
      // A snapshot has no replay start to wait for.
      if (track.generation === attachGen) track.restartEpoch = undefined;
      return result;
    }
    if (
      this.sessions.get(sessionId) !== track ||
      track.generation !== attachGen ||
      !track.attached
    ) {
      return result;
    }
    if (result.fromSeq > result.headSeq) {
      // The replay can reach `event()` in the same read as the answer, before
      // this method continues. Take the cursor back to the origin first, so
      // those frames are forwarded, and flag the first one.
      const armed: SessionCursor = { epoch: result.epoch, seq: 0 };
      const before = track.applied;
      track.applied = armed;
      track.appliedGeneration = attachGen;
      track.inFlightFirstSeq = undefined;
      track.restartEpoch = result.epoch;
      let restart: WorkerMethodResult<'session.attach'>;
      try {
        restart = await this.callCurrent(attempt, 'session.attach', {
          sessionId,
          afterSeq: 0,
          epoch: result.epoch,
        });
        this.requireCurrent(attempt);
      } catch (error) {
        // The restart failed and no frame moved the cursor: keep the old one.
        if (track.applied === armed) {
          track.applied = before;
          track.restartEpoch = undefined;
        }
        throw error;
      }
      if (
        restart.mode === 'log' &&
        this.sessions.get(sessionId) === track &&
        track.generation === attachGen &&
        (track.applied === armed || restart.epoch !== armed.epoch)
      ) {
        // No replay frame came yet (or the worker answered another epoch):
        // the cursor starts at the origin of the answer.
        track.applied = { epoch: restart.epoch, seq: restart.fromSeq };
        track.appliedGeneration = attachGen;
        track.restartEpoch = restart.epoch;
      } else if (restart.mode !== 'log' && track.generation === attachGen) {
        // A snapshot has no replay start to wait for.
        track.restartEpoch = undefined;
      }
      return restart;
    }
    if (
      this.sessions.get(sessionId) !== track ||
      track.generation !== attachGen ||
      !track.attached
    ) {
      return result;
    }
    // Never use Math.max with a detached or received-only cursor. Preserve an
    // attached cursor only when no replay is pending below it (current === cursor,
    // fromSeq >= headSeq, or in-flight frames started contiguously at fromSeq + 1).
    const current = track.applied;
    const sameEpoch = current !== undefined && current.epoch === result.epoch;
    const contiguousReplayInFlight =
      track.inFlightFirstSeq !== undefined &&
      track.inFlightFirstSeq.epoch === result.epoch &&
      track.inFlightFirstSeq.seq === result.fromSeq + 1;
    const preserveApplied =
      sameEpoch &&
      (current === cursor ||
        result.fromSeq >= result.headSeq ||
        contiguousReplayInFlight);
    track.applied = {
      epoch: result.epoch,
      seq: preserveApplied
        ? Math.max(result.fromSeq, current.seq)
        : result.fromSeq,
    };
    track.appliedGeneration = attachGen;
    track.inFlightFirstSeq = undefined;
    return result;
  }

  detach(sessionId: string): Promise<unknown> {
    this.detachGenerations.set(
      sessionId,
      (this.detachGenerations.get(sessionId) ?? 0) + 1,
    );
    const track = this.sessions.get(sessionId);
    if (track) {
      track.attached = false;
      track.generation += 1;
      this.sessions.delete(sessionId);
    }
    return this.call('session.detach', { sessionId });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.invalidate();
  }
}
