import { Duplex } from 'node:stream';
import WebSocket from 'ws';
import {
  WorkerClient,
  WorkerClientError,
  SUPPORTED_PROTOCOL_RANGE,
  WORKER_LIMITS,
  type WorkerMethod,
  type WorkerMethodParams,
  type WorkerMethodResult,
  type EventFrame,
  type WebSocketLike,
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
type SessionCursor = { epoch?: string; seq: number };
type Timer = ReturnType<typeof setTimeout>;
type ExchangeResult = WorkerMethodResult<'pair.exchange'> & {
  workerMachineId: string;
};

export interface VerifiedMachineTransport {
  readonly invocation: PinnedSshInvocation;
  readonly identityFile: string;
}

/** Replace this snapshot whenever effective connection requirements change. */
export interface MachineConnectionRequirements {
  prepareTransport(signal: AbortSignal): Promise<VerifiedMachineTransport>;
  persistWorkerIdentity?(id: string, signal: AbortSignal): Promise<void>;
}

/** Identity of an attempt is its generation. Its resources never move to another attempt. */
interface ConnectionAttempt {
  readonly requirements?: MachineConnectionRequirements;
  readonly controller: AbortController;
  readonly exchange: boolean;
  client?: WorkerClient;
  transport?: Duplex;
  authStarted?: boolean;
  finalizing?: boolean;
  peerClosed?: boolean;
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
  }) => WorkerClient;
  onState?: (state: MachinesStatePayload) => void;
  onEvent?: (event: MachinesEventPayload) => void;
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
  private timer?: Timer;
  private attempts = 0;
  private disposed = false;
  private connecting?: Promise<void>;
  private exchanging?: Promise<ExchangeResult>;
  private readonly sessions = new Map<string, SessionCursor>();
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
    const attempt = {
      requirements: this.requirements,
      controller: new AbortController(),
      exchange,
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
    const { client, transport } = attempt;
    attempt.client = undefined;
    attempt.transport = undefined;
    try {
      client?.close();
    } finally {
      transport?.destroy();
    }
  }

  private invalidate(preserveFinalization = false): void {
    this.cancelTimer();
    this.connecting = undefined;
    for (const [id, cursor] of this.sessions) {
      let saved: SessionCursor | undefined = cursor;
      while (saved && this.pendingCursors.has(saved))
        saved = this.pendingCursors.get(saved);
      if (saved === cursor) continue;
      if (saved) this.sessions.set(id, saved);
      else this.sessions.delete(id);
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
    // ws accepts the SSH Duplex at runtime; its declaration restricts this hook to net.Socket.
    const socketOptions = {
      createConnection: () => transport,
      maxPayload: WORKER_LIMITS.maxPayloadBytes,
    } as unknown as WebSocket.ClientOptions;
    const ws = this.options.createWebSocket
      ? this.options.createWebSocket(url, socketOptions)
      : new WebSocket(url, socketOptions);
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
    ws.on('open', () => socket.onopen?.());
    ws.on('message', (data) => socket.onmessage?.({ data: data.toString() }));
    ws.on('close', (code) => {
      transport.destroy();
      socket.onclose?.({ code, reason: '' });
    });
    ws.on('error', (error) => socket.onerror?.(error));
    ws.on('pong', () => socket.onpong?.());
    return socket;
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
    };
    const client =
      this.options.createClient?.(callbacks) ??
      new WorkerClient({
        createSocket: () => this.socket(attempt, verified),
        callbacks: {
          onEvent: callbacks.onEvent,
          onClose: (close) => callbacks.onClose(close.code),
        },
      });
    attempt.client = client;
    return client;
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
    this.invalidate();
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
  private event(frame: EventFrame): void {
    if (this.disposed) return;
    this.lastSeenAt = (this.options.now ?? Date.now)();
    const previous = this.sessions.get(frame.sessionId);
    if (previous && previous.epoch === frame.epoch && frame.seq <= previous.seq)
      return;
    if (previous) {
      const cursor = { epoch: frame.epoch, seq: frame.seq };
      this.sessions.set(frame.sessionId, cursor);
    }
    this.options.onEvent?.({
      machineId: this.machineId,
      sessionId: frame.sessionId,
      epoch: frame.epoch,
      seq: frame.seq,
      type: frame.type,
      payload: frame.payload,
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

      let reattachFailed = false;
      for (const [sessionId, cursor] of this.sessions) {
        try {
          await this.attachLog(attempt, sessionId, cursor);
        } catch {
          // degradation-audit: reported - The active attempt emits session-reattach-failed so the renderer can retry log attachment.
          if (this.active !== attempt) return;
          this.sessions.delete(sessionId);
          reattachFailed = true;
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
      this.closeAttempt(attempt);
      const failure = connectionError(error);
      if (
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
  async attach(sessionId: string, afterSeq = 0) {
    const connection = this.active;
    if (this.state !== 'connected' || !connection)
      throw new WorkerClientError('NOT_CONNECTED');
    const previous = this.sessions.get(sessionId);
    const attempt = { epoch: previous?.epoch, seq: afterSeq };
    this.sessions.set(sessionId, attempt);
    this.pendingCursors.set(attempt, previous);
    try {
      return await this.attachLog(connection, sessionId, attempt);
    } catch (error) {
      // A failed re-attach keeps the cursor the app already tracked, so the
      // next reconnect re-attaches from it, unless events delivered while the
      // attach was in flight advanced it: that newer cursor stays. A first
      // attach that fails leaves nothing tracked, again unless events
      // advanced it: those events were delivered, so the session is live.
      // The caller gets the error and pushes no state: the renderer answers a
      // 'session-reattach-failed' push by replaying every log view of the
      // machine, so a replay failure that pushed it would replay again on
      // each refusal. Only a reconnect's re-attach pass reports that reason.
      if (this.sessions.get(sessionId) === attempt) {
        if (previous) this.sessions.set(sessionId, previous);
        else this.sessions.delete(sessionId);
      }
      throw error;
    } finally {
      this.pendingCursors.delete(attempt);
    }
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
  ): Promise<WorkerMethodResult<'session.attach'>> {
    const result = await this.callCurrent(attempt, 'session.attach', {
      sessionId,
      afterSeq: cursor.seq,
      ...(cursor.epoch ? { epoch: cursor.epoch } : {}),
    });
    this.requireCurrent(attempt);
    if (result.mode !== 'log') return result;
    if (result.fromSeq > result.headSeq) {
      const restart = await this.callCurrent(attempt, 'session.attach', {
        sessionId,
        afterSeq: 0,
        epoch: result.epoch,
      });
      this.requireCurrent(attempt);
      // The replay follows the result, so the cursor starts at its origin
      // even if frames of the first attach arrived meanwhile.
      if (restart.mode === 'log')
        this.sessions.set(sessionId, {
          epoch: restart.epoch,
          seq: restart.fromSeq,
        });
      return restart;
    }
    // Frames of the same epoch seen during the call keep their cursor; a new
    // epoch starts at the replay origin, below any old epoch's sequence.
    const current = this.sessions.get(sessionId);
    this.sessions.set(sessionId, {
      epoch: result.epoch,
      seq:
        current?.epoch === result.epoch
          ? Math.max(result.fromSeq, current.seq)
          : result.fromSeq,
    });
    return result;
  }
  detach(sessionId: string): Promise<unknown> {
    this.sessions.delete(sessionId);
    return this.call('session.detach', { sessionId });
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.invalidate();
  }
}
