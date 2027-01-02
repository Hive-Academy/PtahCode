import { Duplex } from 'node:stream';
import WebSocket from 'ws';
import {
  Profile2CallError,
  SUPPORTED_PROTOCOL_RANGE,
  WorkerClient,
  WorkerClientError,
  type Attach,
  type Command,
  type ControlFrame,
  type Cursor,
  type EventFrame,
  type HistoryAssemblyFailure,
  type HistoryError,
  type Id,
  type Negotiate,
  type Profile,
  type ProtocolRange,
  type Push2,
  type Receipt,
  type Ref,
  type V2,
  type WebSocketLike,
  type WorkerGrant,
  type WorkerMethod,
  type WorkerMethodParams,
  type WorkerMethodResult,
} from '@ptah-extension/worker-protocol';
import type {
  MachineConnectionState,
  MachineStateReason,
  MachinesStatePayload,
  MachineVersions,
} from '@ptah-extension/shared';
import {
  ControllerLedgerError,
  ControllerReceiptsLedger,
  type ControllerLedger,
  type ControllerLocation,
  type DraftRef,
} from './controller-receipts';
import {
  createGuardedWorkerSocket,
  isOversizeWebSocketError,
  type MachineConnectionRequirements,
  type MachineHistoryError,
  type PreAuthBoundedDuplex,
  type VerifiedMachineTransport,
} from './machine-connection';
import { SshHostTrustError } from './ssh-host-trust';
import { createSshStdioTransport } from './ssh-stdio-transport';

const BACKOFF = [1000, 2000, 5000, 10000, 30000] as const;
const WS_CLOSE_MESSAGE_TOO_BIG = 1009;
const MAX_HELD_FRAMES = 512;
const MAX_BUFFERED_ATTACH_FRAMES = 1024;

type Timer = ReturnType<typeof setTimeout>;

export interface ViewProgress {
  readonly generation: number;
  readonly attached: boolean;
  readonly gapped?: boolean;
  readonly failed?: boolean;
  readonly applied: Cursor | null;
  readonly received: Cursor | null;
}

export type ViewGapReason =
  'attach-buffer-overflow' | 'held-frames-overflow' | 'shared-attach-failed';

export interface ViewGapEvent {
  readonly reason: ViewGapReason;
  readonly sessionId: Id;
  readonly workspaceId: Id;
  readonly applied: Cursor | null;
  readonly received: Cursor | null;
}

export type ChatCommandMethod =
  | 'session.start'
  | 'session.continue'
  | 'session.mode.set'
  | 'work.policy.set'
  | 'work.stop'
  | 'permission.respond'
  | 'question.respond'
  | 'capacity.set';

export type ChatCommandParams<K extends ChatCommandMethod> = Omit<
  V2[K][0],
  'controllerId'
>;

export type ChatQueryV2Method =
  'models.list' | 'work.list' | 'work.watch' | 'work.get' | 'capacity.get';

export type ChatAttachResult =
  | {
      readonly profile: 1;
      readonly result: WorkerMethodResult<'session.attach'>;
    }
  | { readonly profile: 2; readonly result: Attach };

export interface ChatViewCallbacks {
  onEvent?(event: EventFrame, progress: ViewProgress): void;
  onSnapshot?(attach: ChatAttachResult, progress: ViewProgress): void;
  onHistoryError?(error: MachineHistoryError, progress: ViewProgress): void;
  onGap?(gap: ViewGapEvent, progress: ViewProgress): void;
  onError?(error: unknown, progress: ViewProgress): void;
}

export interface ChatViewTarget {
  readonly ownerId: Id;
  readonly workspaceId: Id;
  readonly sessionId: Id;
  readonly expectedWorkerId?: Id;
  readonly autoAttach?: boolean;
}

export interface ChatAttachOptions {
  /**
   * Explicit cursor to start replay from. Omit to replay from the owner's
   * contiguous view-applied cursor (or zero when nothing has been applied).
   * Pass `null` to explicitly restart from zero.
   */
  readonly fromCursor?: Cursor | null;
  readonly auto?: boolean;
}

export interface ChatViewHandle {
  readonly ownerId: Id;
  readonly workspaceId: Id;
  readonly sessionId: Id;
  readonly generation: number;
  getProgress(): ViewProgress;
  attach(options?: ChatAttachOptions): Promise<ChatAttachResult>;
  /** Releases the session. The handle can attach again. */
  detach(): Promise<void>;
  /** Releases the session for good and forgets this view and its callbacks. */
  close(): Promise<void>;
}

export interface ChatConnectionOptions {
  readonly machineId: Id;
  readonly alias: string;
  readonly ledger: ControllerLedger;
  readonly token?: string;
  readonly workerMachineId?: Id;
  readonly ptahVersion: string;
  readonly port?: number;
  /**
   * Opt-in protocol range. Defaults to {@link SUPPORTED_PROTOCOL_RANGE} (1..1)
   * so profile 2 stays dormant until explicitly composed.
   */
  readonly protocolRange?: ProtocolRange;
  readonly negotiate?: Negotiate;
  readonly requirements?: MachineConnectionRequirements;
  readonly onTokenRejected?: () => Promise<void>;
  readonly createTransport?: (
    alias: string,
    verified?: VerifiedMachineTransport,
  ) => Duplex;
  readonly createWebSocket?: (
    url: string,
    options: WebSocket.ClientOptions,
  ) => WebSocket;
  readonly createClient?: (callbacks: {
    onEvent(frame: EventFrame): void;
    onControl(frame: ControlFrame): void;
    onPush(frame: Push2): void;
    onHistoryError(frame: HistoryError): void;
    onHistoryFailure(failure: HistoryAssemblyFailure): void;
    onClose(code: number): void;
  }) => WorkerClient;
  readonly onState?: (state: MachinesStatePayload) => void;
  readonly onPush?: (frame: Push2) => void;
  readonly onControl?: (frame: ControlFrame) => void;
  readonly onHistoryError?: (error: MachineHistoryError) => void;
  readonly logger?: { error(message: string): void };
  readonly random?: () => number;
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, delay: number) => Timer;
  readonly clearTimer?: (timer: Timer) => void;
}

interface ChatAttempt {
  readonly generation: number;
  readonly requirements?: MachineConnectionRequirements;
  readonly controller: AbortController;
  client?: WorkerClient;
  transport?: Duplex;
  preAuthGuard?: PreAuthBoundedDuplex;
  destroySocket?: () => void;
  profile: Profile;
  workerId?: Id;
  grant: WorkerGrant | null;
  verified: boolean;
  controllerBound: boolean;
  authStarted: boolean;
  peerClosed: boolean;
  oversize: boolean;
  preAuthViolated: boolean;
}

interface ViewOwnerState {
  readonly key: string;
  readonly openGeneration: number;
  readonly ownerId: Id;
  readonly workspaceId: Id;
  readonly sessionId: Id;
  readonly expectedWorkerId?: Id;
  readonly callbacks: ChatViewCallbacks;
  generation: number;
  attached: boolean;
  gapped: boolean;
  failed: boolean;
  wantAutoAttach: boolean;
  mode: 'none' | 'log' | 'snapshot';
  activeEpoch: string | null;
  contiguousFloor: number;
  applied: Cursor | null;
  received: Cursor | null;
  heldFrames: Map<number, EventFrame>;
  inFlightBuffer: EventFrame[] | null;
  inFlightBufferOverflowed: boolean;
  inFlightAttemptGeneration: number | null;
  gapReattachFrom: Cursor | null | undefined;
  historyBlocked: boolean;
  attachChain: Promise<void>;
  disposed: boolean;
}

function ownerKey(ownerId: Id, sessionId: Id): string {
  return `${ownerId}\u0000${sessionId}`;
}

function connectionError(
  error: unknown,
): WorkerClientError | SshHostTrustError | Profile2CallError {
  if (error instanceof SshHostTrustError) {
    return new SshHostTrustError(error.reason);
  }
  if (error instanceof Profile2CallError) {
    return error;
  }
  if (error instanceof WorkerClientError) {
    return new WorkerClientError(error.code, {
      ref: error.ref,
      detail: error.detail,
    });
  }
  return new WorkerClientError('CONNECTION_CLOSED');
}

function isHistoryFailureError(error: unknown): error is Profile2CallError {
  return (
    error instanceof Profile2CallError &&
    (error.code === 'HISTORY_TOO_LARGE' || error.code === 'HISTORY_FAILED')
  );
}

const RETRYABLE_WORKER_ATTACH_ERRORS: ReadonlySet<WorkerClientError['code']> =
  new Set([
    'CALL_TIMEOUT',
    'TOO_MANY_IN_FLIGHT',
    'WORKER_BUSY',
    'DRIVER_LOCK_UNAVAILABLE',
    'NO_PROVIDER_READY',
    'SESSION_DRIVEN_ELSEWHERE',
  ]);

const RETRYABLE_PROFILE2_ATTACH_ERRORS: ReadonlySet<Profile2CallError['code']> =
  new Set([
    'FULL',
    'PRESSURE',
    'CLOSING',
    'TURN_IN_FLIGHT',
    'HELD',
    'LOCK_UNKNOWN',
    'STALE',
  ]);

function isRetryableAutoAttachError(error: unknown): boolean {
  if (error instanceof WorkerClientError) {
    return RETRYABLE_WORKER_ATTACH_ERRORS.has(error.code);
  }
  if (error instanceof Profile2CallError) {
    return RETRYABLE_PROFILE2_ATTACH_ERRORS.has(error.code);
  }
  return false;
}

/**
 * App-side remote chat connection for profiles 1 and 2.
 *
 * Pins verified worker identity and grant per connection attempt, binds the
 * controller installation UUID at profile 2 authentication (never caller-chosen),
 * persists every command to the durable ledger before transport send,
 * reference-counts session attaches across owners, serializes automatic and
 * explicit attach per owner generation, separates transport high-water from
 * contiguous view-applied progress, and bounds oversize / history failures
 * without replay loops.
 */
export class ChatConnection {
  readonly machineId: Id;
  readonly alias: string;
  private readonly ledger: ControllerLedger;
  private readonly protocolRange: ProtocolRange;
  private token?: string;
  private workerMachineId?: Id;
  private requirements?: MachineConnectionRequirements;
  private active?: ChatAttempt;
  private nextAttemptGeneration = 0;
  private nextOpenGeneration = 0;
  private timer?: Timer;
  private attempts = 0;
  private disposed = false;
  private connecting?: Promise<void>;
  private readonly inFlightOperations = new Set<string>();
  private readonly owners = new Map<string, ViewOwnerState>();
  private readonly wireRefs = new Map<string, Set<string>>();

  state: MachineConnectionState;
  reason?: MachineStateReason;
  historyError?: MachineHistoryError;
  nextRetryAt?: number;
  lastSeenAt?: number;
  versions?: MachineVersions;

  constructor(private readonly options: ChatConnectionOptions) {
    this.machineId = options.machineId;
    this.alias = options.alias;
    this.ledger = options.ledger;
    this.protocolRange = options.protocolRange ?? SUPPORTED_PROTOCOL_RANGE;
    this.token = options.token;
    this.workerMachineId = options.workerMachineId;
    this.requirements = options.requirements;
    this.state =
      this.token &&
      (this.workerMachineId || this.requirements?.persistWorkerIdentity)
        ? 'offline'
        : 'unpaired';
    if (this.token && this.state === 'unpaired') {
      this.reason = 're-pair-required';
    }
  }

  get installation(): Id {
    return this.ledger.installation;
  }

  get connectionGeneration(): number {
    return this.active?.generation ?? this.nextAttemptGeneration;
  }

  get profile(): Profile {
    return this.active?.verified ? this.active.profile : 1;
  }

  get verifiedWorkerId(): Id | undefined {
    return this.active?.verified ? this.active.workerId : undefined;
  }

  get controllerBound(): boolean {
    return this.active?.verified === true && this.active.controllerBound;
  }

  get activeGrant(): WorkerGrant | null {
    return this.active?.verified ? this.active.grant : null;
  }

  /** Number of currently attached views holding an active wire reference. */
  getAttachRefCount(sessionId: Id): number {
    return this.wireRefs.get(sessionId)?.size ?? 0;
  }

  getViewProgress(ownerId: Id, sessionId: Id): ViewProgress | undefined {
    const owner = this.owners.get(ownerKey(ownerId, sessionId));
    return owner ? this.snapshotProgress(owner) : undefined;
  }

  private snapshotProgress(owner: ViewOwnerState): ViewProgress {
    return Object.freeze({
      generation: owner.generation,
      attached: owner.attached,
      ...(owner.gapped ? { gapped: true } : {}),
      ...(owner.failed ? { failed: true } : {}),
      applied: owner.applied ? { ...owner.applied } : null,
      received: owner.received ? { ...owner.received } : null,
    });
  }

  private beginAttempt(): ChatAttempt {
    const attempt: ChatAttempt = {
      generation: ++this.nextAttemptGeneration,
      requirements: this.requirements,
      controller: new AbortController(),
      profile: 1,
      grant: null,
      verified: false,
      controllerBound: false,
      authStarted: false,
      peerClosed: false,
      oversize: false,
      preAuthViolated: false,
    };
    this.active = attempt;
    return attempt;
  }

  private requireCurrent(attempt: ChatAttempt): void {
    if (this.active !== attempt || this.disposed) {
      throw new WorkerClientError('NOT_CONNECTED');
    }
  }

  private closeAttempt(attempt: ChatAttempt): void {
    if (this.active === attempt) this.active = undefined;
    attempt.controller.abort();
    const { client, transport, destroySocket } = attempt;
    attempt.client = undefined;
    attempt.transport = undefined;
    attempt.preAuthGuard = undefined;
    attempt.destroySocket = undefined;
    attempt.verified = false;
    attempt.controllerBound = false;
    try {
      client?.close();
    } finally {
      destroySocket?.();
      transport?.destroy();
    }
  }

  private detachAllOwnersForDisconnect(
    historyError?: MachineHistoryError,
  ): void {
    this.wireRefs.clear();
    for (const owner of this.owners.values()) {
      const wasAttached = owner.attached;
      owner.generation += 1;
      owner.attached = false;
      owner.gapped = false;
      owner.mode = 'none';
      owner.activeEpoch = null;
      owner.heldFrames.clear();
      owner.inFlightBuffer = null;
      owner.inFlightBufferOverflowed = false;
      owner.inFlightAttemptGeneration = null;
      owner.gapReattachFrom = undefined;
      if (historyError) {
        owner.historyBlocked = true;
        owner.wantAutoAttach = false;
        if (wasAttached) {
          owner.callbacks.onHistoryError?.(
            historyError,
            this.snapshotProgress(owner),
          );
        }
      }
    }
  }

  private invalidate(historyError?: MachineHistoryError): void {
    this.cancelTimer();
    this.connecting = undefined;
    this.detachAllOwnersForDisconnect(historyError);
    const attempt = this.active;
    this.active = undefined;
    if (attempt) {
      this.closeAttempt(attempt);
    }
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
    if (this.timer !== undefined) {
      (this.options.clearTimer ?? clearTimeout)(this.timer);
    }
    this.timer = undefined;
    this.nextRetryAt = undefined;
  }

  private socket(
    attempt: ChatAttempt,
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
      mode: 'paired',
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

  private makeClient(
    attempt: ChatAttempt,
    verified: VerifiedMachineTransport | undefined,
  ): WorkerClient {
    this.requireCurrent(attempt);
    if (
      attempt.requirements &&
      verified?.invocation.route.alias !== this.alias
    ) {
      throw new WorkerClientError('NOT_CONNECTED');
    }
    const callbacks = {
      onEvent: (frame: EventFrame) => {
        if (this.active !== attempt || !attempt.verified || this.disposed) {
          return;
        }
        this.handleInboundEvent(attempt, frame);
      },
      onControl: (frame: ControlFrame) => {
        if (this.active !== attempt || !attempt.verified || this.disposed) {
          return;
        }
        this.options.onControl?.(frame);
      },
      onPush: (frame: Push2) => {
        if (
          this.active !== attempt ||
          !attempt.verified ||
          attempt.profile !== 2 ||
          this.disposed
        ) {
          return;
        }
        this.options.onPush?.(frame);
      },
      onHistoryError: (frame: HistoryError) => {
        if (this.active !== attempt || this.disposed) return;
        this.handleSessionHistoryError(frame.sessionId, {
          source: 'history-error',
          code:
            frame.code === 'TOO_LARGE' ? 'HISTORY_TOO_LARGE' : 'HISTORY_FAILED',
          message:
            frame.code === 'TOO_LARGE'
              ? 'Session history exceeded the maximum size limit.'
              : 'Session history could not be delivered.',
          sessionId: frame.sessionId,
          watermark: frame.watermark,
        });
      },
      onHistoryFailure: (failure: HistoryAssemblyFailure) => {
        if (this.active !== attempt || this.disposed) return;
        if (failure.reason === 'history-error') return;
        const error: MachineHistoryError = {
          source: 'history-assembly',
          code:
            failure.reason === 'budget-overflow'
              ? 'HISTORY_TOO_LARGE'
              : 'HISTORY_FAILED',
          message: `Session history assembly failed (${failure.reason}).`,
          sessionId: failure.sessionId,
          watermark: failure.watermark,
        };
        if (failure.sessionId) {
          this.handleSessionHistoryError(failure.sessionId, error);
        } else {
          this.recordHistoryError(error);
        }
      },
      onClose: (code: number) => {
        if (this.active === attempt) {
          this.closed(attempt, code);
        }
      },
    };
    const client =
      this.options.createClient?.(callbacks) ??
      new WorkerClient({
        createSocket: () => this.socket(attempt, verified),
        protocolRange: this.protocolRange,
        negotiate: this.options.negotiate,
        callbacks: {
          onEvent: callbacks.onEvent,
          onControl: callbacks.onControl,
          onPush: callbacks.onPush,
          onHistoryError: callbacks.onHistoryError,
          onHistoryFailure: callbacks.onHistoryFailure,
          onClose: (close) => callbacks.onClose(close.code),
        },
      });
    attempt.client = client;
    return client;
  }

  private handleSessionHistoryError(
    sessionId: string,
    error: MachineHistoryError,
  ): void {
    this.wireRefs.delete(sessionId);
    for (const owner of this.owners.values()) {
      if (owner.sessionId !== sessionId) continue;
      owner.generation += 1;
      owner.attached = false;
      owner.gapped = false;
      owner.wantAutoAttach = false;
      owner.historyBlocked = true;
      owner.mode = 'none';
      owner.activeEpoch = null;
      owner.heldFrames.clear();
      owner.inFlightBuffer = null;
      owner.inFlightBufferOverflowed = false;
      owner.inFlightAttemptGeneration = null;
      owner.gapReattachFrom = undefined;
      owner.callbacks.onHistoryError?.(error, this.snapshotProgress(owner));
    }
    this.recordHistoryError(error);
  }

  private closed(attempt: ChatAttempt, code: number): void {
    attempt.peerClosed = true;
    const wasOversize = code === WS_CLOSE_MESSAGE_TOO_BIG || attempt.oversize;
    const wasPreAuth = attempt.preAuthViolated;
    if (wasOversize) {
      const error: MachineHistoryError = {
        source: 'oversize',
        code: wasPreAuth ? 'PRE_AUTH_PAYLOAD_EXCEEDED' : 'HISTORY_TOO_LARGE',
        message: wasPreAuth
          ? 'Remote machine sent more than 1 MiB before authentication.'
          : 'Remote machine sent a payload exceeding the maximum inbound limit.',
        closeCode: code,
      };
      this.invalidate(error);
      this.reason = undefined;
      this.state = 'offline';
      this.recordHistoryError(error);
      this.emit();
      return;
    }
    this.invalidate();
    if (code === 4409) {
      this.reason = undefined;
      this.state = 'version-mismatch';
      this.emit();
      return;
    }
    if (code === 4401 || code === 4410) {
      if (attempt.authStarted && this.workerMachineId) {
        this.rejectToken();
      } else {
        this.schedule();
      }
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
    // degradation-audit: reported - logs a fixed message and error code, and
    // transitions state to 'unpaired' before pushing onState; a failed keyring
    // delete leaves only a token the worker rejected.
    void this.options.onTokenRejected?.().catch((error: unknown) => {
      this.logError('Failed to delete rejected machine token', error);
    });
  }

  private schedule(): void {
    if (
      this.disposed ||
      this.state === 'version-mismatch' ||
      this.state === 'unpaired'
    ) {
      return;
    }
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
      // degradation-audit: reported - open() transitions state (offline, unpaired, or
      // version-mismatch), emits onState, and schedules the next retry before rejecting.
      void this.connect().catch(() => undefined);
    }, delay);
    this.timer = timer;
    this.emit();
  }

  connect(): Promise<void> {
    if (this.connecting) return this.connecting;
    if (this.disposed || this.state === 'connected') return Promise.resolve();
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
    const attempt = this.beginAttempt();
    const tracked = Promise.resolve()
      .then(() => this.open(attempt, token))
      .finally(() => {
        if (this.connecting === tracked) this.connecting = undefined;
      });
    this.connecting = tracked;
    this.emit();
    return tracked;
  }

  private async open(attempt: ChatAttempt, token: string): Promise<void> {
    if (this.active !== attempt) return;
    const local = {
      ptahVersion: this.options.ptahVersion,
      protocol: this.protocolRange,
    };
    this.versions = { local };
    try {
      const signal = attempt.controller.signal;
      const verified = attempt.requirements
        ? await attempt.requirements.prepareTransport(signal)
        : undefined;
      const client = this.makeClient(attempt, verified);
      await client.connect();
      this.requireCurrent(attempt);
      const hello = await client.call('hello', {
        protocol: this.protocolRange,
        client: { name: 'Ptah Electron', version: this.options.ptahVersion },
      });
      this.requireCurrent(attempt);
      this.versions = {
        local,
        remote: {
          ptahVersion: hello.worker.ptahVersion,
          protocol: { min: hello.protocol, max: hello.protocol },
        },
      };
      const workerId = hello.worker.machineId as Id;
      if (this.workerMachineId && workerId !== this.workerMachineId) {
        this.failWorkerIdentity();
      }
      attempt.authStarted = true;
      const auth = await client.call('auth', { token });
      this.requireCurrent(attempt);
      if (auth.role !== 'client' || auth.grant.machineId !== workerId) {
        this.failWorkerIdentity();
      }
      if (!this.workerMachineId) {
        await attempt.requirements?.persistWorkerIdentity?.(workerId, signal);
        this.requireCurrent(attempt);
        this.workerMachineId = workerId;
      }

      attempt.workerId = workerId;
      attempt.grant = auth.grant;
      attempt.profile = client.profile;

      // Release the 1 MiB pre-auth stream guard after auth, grant, and pinned
      // worker identity pass. Enable P2's 8 MiB v1 history opt-in strictly for v1.
      attempt.preAuthGuard?.release();
      if (
        attempt.profile === 1 &&
        typeof client.enableAuthenticatedV1History === 'function'
      ) {
        client.enableAuthenticatedV1History(client.inboundScope.generation);
      }

      if (attempt.profile === 2) {
        // Bind this installation's immutable UUID before any snapshots or work watches.
        await client.callV2('controller.bind', {
          controllerId: this.ledger.installation,
        });
        this.requireCurrent(attempt);
        attempt.controllerBound = true;
      }

      attempt.verified = true;
      this.state = 'connected';
      this.attempts = 0;
      this.lastSeenAt = (this.options.now ?? Date.now)();
      // Capture auto-attach targets and their owner generations before emit()
      // so an explicit attach started inside onState('connected') fences auto-attach.
      const autoTargets = [...this.owners.values()]
        .filter(
          (owner) =>
            !owner.disposed && owner.wantAutoAttach && !owner.historyBlocked,
        )
        .map((owner) => ({ owner, gen: owner.generation }));
      this.emit();

      // Run serialized auto-attach for owners that want automatic attachment,
      // fenced by owner generation so an explicit attach supersedes cleanly.
      for (const { owner, gen } of autoTargets) {
        if (this.active !== attempt || !attempt.verified) break;
        await this.attachOwnerInternal(owner, { auto: true }, gen).catch(
          (error: unknown) => {
            this.handleAutoAttachFailure(attempt, owner, gen, error);
          },
        );
      }
    } catch (error) {
      if (this.active !== attempt) {
        if (attempt.peerClosed) throw connectionError(error);
        return;
      }
      const wasOversize = attempt.oversize || isOversizeWebSocketError(error);
      const wasPreAuth = attempt.preAuthViolated;
      this.closeAttempt(attempt);
      const failure = connectionError(error);
      if (wasOversize) {
        const oversizeError: MachineHistoryError = {
          source: 'oversize',
          code: wasPreAuth ? 'PRE_AUTH_PAYLOAD_EXCEEDED' : 'HISTORY_TOO_LARGE',
          message: wasPreAuth
            ? 'Remote machine sent more than 1 MiB before authentication.'
            : 'Remote machine sent a payload exceeding the maximum inbound limit.',
          closeCode: WS_CLOSE_MESSAGE_TOO_BIG,
        };
        this.detachAllOwnersForDisconnect(oversizeError);
        this.reason = undefined;
        this.state = 'offline';
        this.recordHistoryError(oversizeError);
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

  retry(): Promise<void> {
    if (this.connecting) return this.connecting;
    if (this.disposed || this.state === 'connected') return Promise.resolve();
    this.state = this.token ? 'offline' : 'unpaired';
    this.historyError = undefined;
    this.attempts = 0;
    for (const owner of this.owners.values()) {
      owner.historyBlocked = false;
      owner.gapped = false;
      owner.failed = false;
      owner.gapReattachFrom = undefined;
    }
    return this.connect();
  }

  setWorkerMachineId(id: Id): void {
    if (this.disposed || this.workerMachineId === id) return;
    this.workerMachineId = id;
    if (this.active) {
      this.invalidate();
      this.state = this.token ? 'offline' : 'unpaired';
      this.reason = undefined;
      this.emit();
    }
  }

  /**
   * Persist a profile 2 command to the durable controller ledger BEFORE sending
   * it over the wire. Always stamps `controllerId` from the ledger's immutable
   * installation UUID, rejects caller-supplied installation IDs, rejects
   * changed workers, delayed/superseded sockets, and duplicate operation IDs.
   */
  async sendCommand<K extends ChatCommandMethod>(
    method: K,
    location: ControllerLocation,
    params: ChatCommandParams<K>,
    draft: DraftRef,
  ): Promise<V2[K][1]> {
    if (
      'controllerId' in (params as Record<string, unknown>) &&
      (params as Record<string, unknown>)['controllerId'] !== undefined
    ) {
      throw new ControllerLedgerError(
        'INSTALLATION_MISMATCH',
        'Caller cannot choose or override the controller installation ID.',
      );
    }
    if (location.machineId !== this.machineId) {
      throw new WorkerClientError('INVALID_PARAMS');
    }
    assertCommandWorkspaceMatches(method, location.workspaceId, params);
    const attempt = this.requireVerifiedAttempt(location.workerId);
    if (attempt.profile !== 2 || !attempt.controllerBound) {
      throw new Profile2CallError({
        code: 'UNSUPPORTED',
        reason:
          'Profile 2 controller binding is required before sending commands.',
      });
    }
    if (
      attempt.grant !== null &&
      !attempt.grant.workspaceIds.includes(location.workspaceId)
    ) {
      throw new Profile2CallError({
        code: 'NOT_PERMITTED',
        reason: 'Workspace is outside the active grant.',
      });
    }

    const operationId = params.operationId;
    if (this.inFlightOperations.has(operationId)) {
      throw new ControllerLedgerError(
        'DUPLICATE_OPERATION',
        `Operation ${operationId} is already in flight.`,
      );
    }
    this.inFlightOperations.add(operationId);
    try {
      const command: Command = {
        operationId,
        controllerId: this.ledger.installation,
      };
      if (this.ledger instanceof ControllerReceiptsLedger) {
        await this.ledger.record(location, command, draft, method);
      } else {
        await this.ledger.record(location, command, draft);
      }

      // Re-verify active attempt and worker identity after async ledger sync.
      let stillCurrent: ChatAttempt;
      try {
        stillCurrent = this.requireVerifiedAttempt(location.workerId);
      } catch (error) {
        await this.markNeverSentRefused(operationId);
        throw error;
      }
      if (stillCurrent !== attempt || !attempt.client) {
        await this.markNeverSentRefused(operationId);
        throw new WorkerClientError('NOT_CONNECTED');
      }

      const wireParams = {
        ...params,
        controllerId: this.ledger.installation,
      } as V2[K][0];
      let result: V2[K][1];
      try {
        result = await attempt.client.callV2(method, wireParams);
      } catch (error) {
        if (
          error instanceof WorkerClientError &&
          error.code === 'NOT_CONNECTED'
        ) {
          await this.markNeverSentRefused(operationId);
        }
        throw error;
      }
      // The pending entry stays as it is, so operation.get can settle it.
      if (isForeignReceipt(result, operationId))
        return unknownReceipt(operationId) as V2[K][1];
      if (
        this.ledger instanceof ControllerReceiptsLedger &&
        isReceiptValue(result)
      ) {
        // degradation-audit: reported - logs a fixed message and error code;
        // the worker already executed the command and the caller receives result,
        // while the durable pending record stays in the ledger for reconciliation.
        await this.ledger
          .updateReceipt(operationId, result)
          .catch((error: unknown) => {
            this.logError('Failed to persist command receipt', error);
            return null;
          });
      }
      if (this.active !== attempt || this.disposed) {
        return {
          operationId,
          state: 'unknown',
          work: extractReceiptWork(result),
        } as V2[K][1];
      }
      return result;
    } finally {
      this.inFlightOperations.delete(operationId);
    }
  }

  private async markNeverSentRefused(operationId: Id): Promise<void> {
    if (!(this.ledger instanceof ControllerReceiptsLedger)) return;
    // degradation-audit: reported - logs a fixed message and error code;
    // the caller receives the original NOT_CONNECTED error and the durable
    // pending record remains in the ledger.
    await this.ledger
      .updateReceipt(operationId, {
        operationId,
        state: 'refused',
        error: {
          code: 'CLOSING',
          reason: 'Connection changed before command was sent.',
        },
      })
      .catch((error: unknown) => {
        this.logError('Failed to persist refused receipt', error);
        return null;
      });
  }

  /** Query a worker receipt using this controller's immutable installation ID. */
  async queryOperation(
    target: {
      readonly machineId: Id;
      readonly workerId: Id;
      readonly workspaceId: Id | null;
    },
    operationId: Id,
  ): Promise<Receipt> {
    if (target.machineId !== this.machineId) {
      throw new WorkerClientError('INVALID_PARAMS');
    }
    const attempt = this.requireVerifiedAttempt(target.workerId);
    if (attempt.profile !== 2 || !attempt.controllerBound || !attempt.client) {
      throw new Profile2CallError({
        code: 'UNSUPPORTED',
        reason: 'Profile 2 controller binding is required.',
      });
    }
    const receipt = await attempt.client.callV2('operation.get', {
      operationId,
      controllerId: this.ledger.installation,
      workspaceId: target.workspaceId,
    });
    if (isForeignReceipt(receipt, operationId)) {
      this.requireCurrent(attempt);
      return unknownReceipt(operationId);
    }
    if (
      this.ledger instanceof ControllerReceiptsLedger &&
      isReceiptValue(receipt)
    ) {
      const existing = this.ledger.get(operationId);
      const locationMatches =
        !existing ||
        (existing.location.machineId === target.machineId &&
          existing.location.workerId === target.workerId);
      const isDowngradeToUnknown =
        existing !== undefined &&
        receipt.state === 'unknown' &&
        (existing.state === 'ended' ||
          existing.state === 'refused' ||
          existing.state === 'applied');
      if (locationMatches && !isDowngradeToUnknown) {
        // degradation-audit: reported - logs a fixed message and error code;
        // the caller receives the authoritative receipt from operation.get and
        // any prior ledger entry remains intact on disk.
        await this.ledger
          .updateReceipt(operationId, receipt)
          .catch((error: unknown) => {
            this.logError('Failed to persist queried receipt', error);
            return null;
          });
      }
    }
    this.requireCurrent(attempt);
    return receipt;
  }

  async callV2<K extends ChatQueryV2Method>(
    method: K,
    params: V2[K][0],
    expectedWorkerId?: Id,
  ): Promise<V2[K][1]> {
    const attempt = this.requireVerifiedAttempt(expectedWorkerId);
    if (attempt.profile !== 2 || !attempt.client) {
      throw new Profile2CallError({
        code: 'UNSUPPORTED',
        reason: 'Profile 2 is not active on this connection.',
      });
    }
    const result = await attempt.client.callV2(method, params);
    this.requireCurrent(attempt);
    return result;
  }

  async callV1<M extends WorkerMethod>(
    method: M,
    params: WorkerMethodParams<M>,
    expectedWorkerId?: Id,
  ): Promise<WorkerMethodResult<M>> {
    const attempt = this.requireVerifiedAttempt(expectedWorkerId);
    if (!attempt.client) throw new WorkerClientError('NOT_CONNECTED');
    const result = await attempt.client.call(method, params);
    this.requireCurrent(attempt);
    return result;
  }

  /**
   * Register a session view owner (safe to call while offline).
   * Starts detached (`attached: false`) so received-only transport frames never
   * promote or deduplicate `applied` progress until an attach completes.
   */
  openView(
    target: ChatViewTarget,
    callbacks: ChatViewCallbacks = {},
  ): ChatViewHandle {
    const key = ownerKey(target.ownerId, target.sessionId);
    const previous = this.owners.get(key);
    if (previous) {
      previous.generation += 1;
      previous.disposed = true;
      previous.attached = false;
      previous.gapped = false;
      previous.failed = false;
      previous.heldFrames.clear();
      previous.inFlightBuffer = null;
      previous.inFlightBufferOverflowed = false;
      previous.inFlightAttemptGeneration = null;
      previous.gapReattachFrom = undefined;
      // The new owner keeps the wire reference of the old one. The worker is
      // still subscribed, so the last detach must reach it.
    }

    const owner: ViewOwnerState = {
      key,
      openGeneration: ++this.nextOpenGeneration,
      ownerId: target.ownerId,
      workspaceId: target.workspaceId,
      sessionId: target.sessionId,
      expectedWorkerId: target.expectedWorkerId,
      callbacks,
      generation: (previous?.generation ?? 0) + 1,
      attached: false,
      gapped: false,
      failed: false,
      wantAutoAttach: target.autoAttach ?? false,
      mode: 'none',
      activeEpoch: null,
      contiguousFloor: 0,
      applied: null,
      received: null,
      heldFrames: new Map(),
      inFlightBuffer: null,
      inFlightBufferOverflowed: false,
      inFlightAttemptGeneration: null,
      gapReattachFrom: undefined,
      historyBlocked: false,
      attachChain: Promise.resolve(),
      disposed: false,
    };
    this.owners.set(key, owner);

    const openGen = owner.openGeneration;
    return {
      ownerId: owner.ownerId,
      workspaceId: owner.workspaceId,
      sessionId: owner.sessionId,
      generation: owner.generation,
      getProgress: () => this.snapshotProgress(owner),
      attach: (options) => {
        if (owner.disposed || this.owners.get(key) !== owner) {
          return Promise.reject(new WorkerClientError('NOT_CONNECTED'));
        }
        return this.attachView(owner.ownerId, owner.sessionId, options);
      },
      detach: () => this.detachView(owner.ownerId, owner.sessionId, openGen),
      close: () => this.closeView(owner),
    };
  }

  /**
   * Serialize an automatic or explicit attach for a registered owner.
   * An explicit attach bumps the owner's generation immediately to fence any
   * overlapping automatic or earlier attach attempt.
   */
  attachView(
    ownerId: Id,
    sessionId: Id,
    options: ChatAttachOptions = {},
  ): Promise<ChatAttachResult> {
    const owner = this.owners.get(ownerKey(ownerId, sessionId));
    if (!owner || owner.disposed) {
      return Promise.reject(new WorkerClientError('NOT_CONNECTED'));
    }
    const isAuto = options.auto === true;
    if (!isAuto) {
      owner.generation += 1;
      owner.historyBlocked = false;
      owner.gapped = false;
      owner.failed = false;
      owner.gapReattachFrom = undefined;
      owner.wantAutoAttach = true;
    }
    const targetGen = owner.generation;
    return this.attachOwnerInternal(owner, options, targetGen);
  }

  private attachOwnerInternal(
    owner: ViewOwnerState,
    options: ChatAttachOptions,
    targetGen: number,
  ): Promise<ChatAttachResult> {
    const isAuto = options.auto === true;
    const run = owner.attachChain.then(
      () => this.performOwnerAttach(owner, options, targetGen, isAuto),
      () => this.performOwnerAttach(owner, options, targetGen, isAuto),
    );
    owner.attachChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async performOwnerAttach(
    owner: ViewOwnerState,
    options: ChatAttachOptions,
    targetGen: number,
    isAuto: boolean,
  ): Promise<ChatAttachResult> {
    if (owner.disposed || owner.generation !== targetGen) {
      throw new WorkerClientError('NOT_CONNECTED');
    }
    if (isAuto && owner.historyBlocked) {
      throw new Profile2CallError({
        code: 'HISTORY_FAILED',
        reason: 'Automatic history replay is suppressed after a history error.',
      });
    }
    const attempt = this.requireVerifiedAttempt(owner.expectedWorkerId);
    const client = attempt.client;
    if (!client) {
      throw new WorkerClientError('NOT_CONNECTED');
    }
    if (
      attempt.profile === 2 &&
      attempt.grant !== null &&
      !attempt.grant.workspaceIds.includes(owner.workspaceId)
    ) {
      throw new Profile2CallError({
        code: 'NOT_PERMITTED',
        reason: 'Workspace is outside the active grant.',
      });
    }

    // Start explicit replay at the contiguous view-applied cursor (or zero).
    // Never use received-only transport progress.
    const startCursor: Cursor | null =
      options.fromCursor !== undefined ? options.fromCursor : owner.applied;

    // Buffer inbound frames while the attach/snapshot round-trip is in flight.
    const buffer: EventFrame[] = [];
    owner.inFlightBuffer = buffer;
    owner.inFlightBufferOverflowed = false;
    owner.inFlightAttemptGeneration = attempt.generation;

    const sessionRefs = this.getOrCreateWireRefs(owner.sessionId);
    const hadRef = sessionRefs.has(owner.key);
    sessionRefs.add(owner.key);
    let subscribed = false;

    try {
      let attachResult: ChatAttachResult;
      let restartedPastHead = false;
      if (attempt.profile === 2) {
        const result = await client.callV2('session.attach', {
          workspaceId: owner.workspaceId,
          sessionId: owner.sessionId,
          ...(startCursor !== null ? { cursorPosition: startCursor } : {}),
        });
        attachResult = { profile: 2, result };
      } else {
        let result = await client.call('session.attach', {
          sessionId: owner.sessionId,
          afterSeq: startCursor?.afterSeq ?? 0,
          ...(startCursor !== null ? { epoch: startCursor.epoch } : {}),
        });
        this.requireCurrent(attempt);
        if (result.mode === 'log' && result.fromSeq > result.headSeq) {
          // The cursor is past the head: the log lost its tail. Its old
          // cursor must not survive the restart, also when fromSeq is 0.
          restartedPastHead = true;
          if (owner.disposed || owner.generation !== targetGen) {
            throw new WorkerClientError('NOT_CONNECTED');
          }
          result = await client.call('session.attach', {
            sessionId: owner.sessionId,
            afterSeq: 0,
            epoch: result.epoch,
          });
        }
        attachResult = { profile: 1, result };
      }
      subscribed = true;

      // Fence stale sockets and superseded owner generations before committing.
      if (
        this.active !== attempt ||
        !attempt.verified ||
        owner.disposed ||
        owner.generation !== targetGen
      ) {
        throw new WorkerClientError('NOT_CONNECTED');
      }

      const buffered = owner.inFlightBuffer ?? [];
      const overflowed = owner.inFlightBufferOverflowed;
      owner.inFlightBuffer = null;
      owner.inFlightBufferOverflowed = false;
      owner.inFlightAttemptGeneration = null;

      if (attachResult.result.mode === 'snapshot') {
        // Snapshot-only sessions never fabricate a log cursor.
        owner.attached = true;
        owner.gapped = false;
        owner.failed = false;
        owner.gapReattachFrom = undefined;
        owner.mode = 'snapshot';
        owner.activeEpoch = null;
        owner.heldFrames.clear();
        try {
          owner.callbacks.onSnapshot?.(
            attachResult,
            this.snapshotProgress(owner),
          );
        } catch (error) {
          this.failViewOwner(owner, error);
        }
        return attachResult;
      }

      const { epoch, fromSeq } = attachResult.result;
      owner.attached = true;
      owner.gapped = false;
      owner.failed = false;
      owner.mode = 'log';
      owner.activeEpoch = epoch;
      owner.heldFrames.clear();
      // Never use Math.max with a detached or received-only cursor.
      if (fromSeq === 0) {
        owner.contiguousFloor = 0;
        if (
          owner.applied === null ||
          owner.applied.epoch !== epoch ||
          startCursor === null ||
          startCursor.afterSeq === 0 ||
          restartedPastHead
        ) {
          owner.applied = null;
        }
      } else {
        owner.contiguousFloor = fromSeq;
        owner.applied = { epoch, afterSeq: fromSeq };
      }

      for (const frame of buffered) {
        if (
          this.active !== attempt ||
          owner.disposed ||
          owner.generation !== targetGen ||
          !owner.attached
        ) {
          break;
        }
        this.processAttachedFrame(owner, frame, !overflowed);
      }

      if (
        overflowed &&
        this.active === attempt &&
        !owner.disposed &&
        owner.generation === targetGen &&
        owner.attached
      ) {
        this.handleViewGap(owner, 'attach-buffer-overflow');
      } else if (!overflowed && owner.attached) {
        this.clearGapGuardIfAdvanced(owner);
      }

      return attachResult;
    } catch (error) {
      if (owner.inFlightBuffer === buffer) {
        owner.inFlightBuffer = null;
        owner.inFlightBufferOverflowed = false;
        owner.inFlightAttemptGeneration = null;
      }
      // A fenced attach that the worker accepted keeps its reference for the
      // next attach or detach. A replaced owner has passed its reference on.
      if (
        !hadRef &&
        !subscribed &&
        !owner.attached &&
        this.owners.get(owner.key) === owner
      ) {
        sessionRefs.delete(owner.key);
        if (
          sessionRefs.size === 0 &&
          this.wireRefs.get(owner.sessionId) === sessionRefs
        )
          this.wireRefs.delete(owner.sessionId);
      }
      // The worker holds one subscription per session. A failed attach may
      // have replaced the subscription of the other views and then dropped
      // it, so they reattach on the same connection. A local fence (this
      // owner detached, superseded or disposed) leaves the worker
      // subscription in place, so the other views keep it.
      const ownerFenced =
        error instanceof WorkerClientError &&
        error.code === 'NOT_CONNECTED' &&
        (owner.disposed || owner.generation !== targetGen);
      if (this.active === attempt && !ownerFenced) this.gapSessionPeers(owner);
      if (isHistoryFailureError(error)) {
        owner.attached = false;
        owner.wantAutoAttach = false;
        owner.historyBlocked = true;
        const historyErr: MachineHistoryError = {
          source: 'history-error',
          code:
            error.code === 'HISTORY_TOO_LARGE'
              ? 'HISTORY_TOO_LARGE'
              : 'HISTORY_FAILED',
          message: error.reason,
          sessionId: owner.sessionId,
        };
        owner.callbacks.onHistoryError?.(
          historyErr,
          this.snapshotProgress(owner),
        );
        this.recordHistoryError(historyErr);
      }
      throw connectionError(error);
    }
  }

  /**
   * Release one owner's session view. Only sends `session.detach` on the wire
   * when the last active owner reference for that session is released.
   * Ignores stale handle releases whose generation no longer matches.
   */
  async detachView(
    ownerId: Id,
    sessionId: Id,
    expectedOpenGeneration?: number,
  ): Promise<void> {
    const key = ownerKey(ownerId, sessionId);
    const owner = this.owners.get(key);
    if (!owner || owner.disposed) return;
    if (
      expectedOpenGeneration !== undefined &&
      owner.openGeneration !== expectedOpenGeneration
    ) {
      return;
    }

    owner.generation += 1;
    owner.attached = false;
    owner.gapped = false;
    owner.failed = false;
    owner.wantAutoAttach = false;
    owner.mode = 'none';
    owner.activeEpoch = null;
    owner.heldFrames.clear();
    owner.inFlightBuffer = null;
    owner.inFlightBufferOverflowed = false;
    owner.inFlightAttemptGeneration = null;
    owner.gapReattachFrom = undefined;

    const sessionRefs = this.wireRefs.get(sessionId);
    const wasTracked = sessionRefs?.delete(key) ?? false;
    if (!wasTracked) return;
    if (sessionRefs && sessionRefs.size > 0) {
      // Another view still holds a reference; keep the wire subscription alive.
      return;
    }
    this.wireRefs.delete(sessionId);

    const attempt = this.active;
    if (this.state !== 'connected' || !attempt?.verified || !attempt.client) {
      return;
    }
    try {
      if (attempt.profile === 2) {
        await attempt.client.callV2('session.detach', {
          workspaceId: owner.workspaceId,
          sessionId: owner.sessionId,
        });
      } else {
        await attempt.client.call('session.detach', {
          sessionId: owner.sessionId,
        });
      }
    } catch {
      // Detach best-effort when connection closes concurrently.
    }
  }

  /**
   * Detach a view and forget it. A view that replaced it under the same key
   * stays. The owner goes at once, so a slow detach cannot remove a later one.
   */
  private async closeView(owner: ViewOwnerState): Promise<void> {
    const { key, openGeneration } = owner;
    if (this.owners.get(key)?.openGeneration !== openGeneration) return;
    const detached = this.detachView(
      owner.ownerId,
      owner.sessionId,
      openGeneration,
    );
    owner.disposed = true;
    this.owners.delete(key);
    await detached;
  }

  private getOrCreateWireRefs(sessionId: Id): Set<string> {
    let refs = this.wireRefs.get(sessionId);
    if (!refs) {
      refs = new Set<string>();
      this.wireRefs.set(sessionId, refs);
    }
    return refs;
  }

  private handleInboundEvent(attempt: ChatAttempt, frame: EventFrame): void {
    this.lastSeenAt = (this.options.now ?? Date.now)();
    for (const owner of this.owners.values()) {
      if (owner.disposed || owner.sessionId !== frame.sessionId) continue;

      if (
        owner.received === null ||
        owner.received.epoch !== frame.epoch ||
        frame.seq > owner.received.afterSeq
      ) {
        owner.received = { epoch: frame.epoch, afterSeq: frame.seq };
      }

      if (
        owner.inFlightBuffer !== null &&
        owner.inFlightAttemptGeneration === attempt.generation
      ) {
        if (owner.inFlightBuffer.length < MAX_BUFFERED_ATTACH_FRAMES) {
          owner.inFlightBuffer.push(frame);
        } else {
          owner.inFlightBufferOverflowed = true;
        }
        continue;
      }

      // While detached, never promote applied progress or deduplicate against
      // received-only progress.
      if (!owner.attached) {
        continue;
      }

      this.processAttachedFrame(owner, frame);
    }
  }

  private processAttachedFrame(
    owner: ViewOwnerState,
    frame: EventFrame,
    allowClearGapGuard = true,
  ): void {
    if (owner.mode !== 'log' || owner.activeEpoch !== frame.epoch) {
      return;
    }
    const appliedSeq =
      owner.applied !== null && owner.applied.epoch === frame.epoch
        ? owner.applied.afterSeq
        : owner.contiguousFloor;

    if (frame.type === 'worker:baseline') {
      if (frame.seq <= appliedSeq) return;
      if (!this.deliverEventFrame(owner, frame, allowClearGapGuard)) return;
      for (const seq of [...owner.heldFrames.keys()]) {
        if (seq <= frame.seq) owner.heldFrames.delete(seq);
      }
      this.drainHeldFrames(owner, allowClearGapGuard);
      return;
    }

    if (frame.seq <= appliedSeq) {
      // Deduplicate only against contiguous view-applied progress.
      return;
    }

    if (frame.seq === appliedSeq + 1) {
      if (!this.deliverEventFrame(owner, frame, allowClearGapGuard)) return;
      this.drainHeldFrames(owner, allowClearGapGuard);
      return;
    }

    // Out-of-order frame past a gap: hold without advancing applied progress.
    if (owner.heldFrames.has(frame.seq)) {
      return;
    }
    if (owner.heldFrames.size < MAX_HELD_FRAMES) {
      owner.heldFrames.set(frame.seq, frame);
      return;
    }
    this.handleViewGap(owner, 'held-frames-overflow');
  }

  private deliverEventFrame(
    owner: ViewOwnerState,
    frame: EventFrame,
    allowClearGapGuard: boolean,
  ): boolean {
    const nextApplied: Cursor = { epoch: frame.epoch, afterSeq: frame.seq };
    const pendingProgress: ViewProgress = Object.freeze({
      generation: owner.generation,
      attached: owner.attached,
      ...(owner.gapped ? { gapped: true } : {}),
      ...(owner.failed ? { failed: true } : {}),
      applied: { ...nextApplied },
      received: owner.received ? { ...owner.received } : null,
    });
    const genBefore = owner.generation;
    try {
      owner.callbacks.onEvent?.(frame, pendingProgress);
    } catch (error) {
      // degradation-audit: reported - failViewOwner() marks the view failed, notifies
      // owner.callbacks.onError, and returns false to halt frame drain before advancing applied.
      this.failViewOwner(owner, error);
      return false;
    }
    if (owner.disposed || owner.generation !== genBefore || !owner.attached) {
      return false;
    }
    owner.applied = nextApplied;
    owner.contiguousFloor = frame.seq;
    if (allowClearGapGuard) {
      this.clearGapGuardIfAdvanced(owner);
    }
    return true;
  }

  private drainHeldFrames(
    owner: ViewOwnerState,
    allowClearGapGuard = true,
  ): void {
    if (!owner.attached || owner.mode !== 'log' || owner.activeEpoch === null) {
      return;
    }
    while (owner.attached) {
      const nextSeq =
        (owner.applied !== null && owner.applied.epoch === owner.activeEpoch
          ? owner.applied.afterSeq
          : owner.contiguousFloor) + 1;
      const held = owner.heldFrames.get(nextSeq);
      if (!held) break;
      owner.heldFrames.delete(nextSeq);
      if (!this.deliverEventFrame(owner, held, allowClearGapGuard)) {
        break;
      }
    }
  }

  private clearGapGuardIfAdvanced(owner: ViewOwnerState): void {
    if (
      owner.gapReattachFrom !== undefined &&
      isCursorStrictlyAfter(owner.applied, owner.gapReattachFrom)
    ) {
      owner.gapReattachFrom = undefined;
    }
  }

  private gapSessionPeers(owner: ViewOwnerState): void {
    for (const peer of [...this.owners.values()]) {
      if (
        peer !== owner &&
        peer.sessionId === owner.sessionId &&
        peer.attached &&
        !peer.disposed
      ) {
        // This gap does not come from the peer's own stream, so an earlier
        // gap guard must not suppress its reattach.
        peer.gapReattachFrom = undefined;
        this.handleViewGap(peer, 'shared-attach-failed');
      }
    }
  }

  private handleViewGap(owner: ViewOwnerState, reason: ViewGapReason): void {
    owner.gapped = true;
    owner.attached = false;
    owner.mode = 'none';
    owner.activeEpoch = null;
    owner.heldFrames.clear();
    owner.inFlightBuffer = null;
    owner.inFlightBufferOverflowed = false;
    owner.inFlightAttemptGeneration = null;
    owner.generation += 1;

    const gapGen = owner.generation;
    const progress = this.snapshotProgress(owner);
    try {
      owner.callbacks.onGap?.(
        {
          reason,
          sessionId: owner.sessionId,
          workspaceId: owner.workspaceId,
          applied: owner.applied ? { ...owner.applied } : null,
          received: owner.received ? { ...owner.received } : null,
        },
        progress,
      );
    } catch {
      // Isolate gap listener errors from frame dispatch.
    }

    const attempt = this.active;
    if (
      owner.gapReattachFrom === undefined &&
      !owner.disposed &&
      !owner.historyBlocked &&
      owner.generation === gapGen &&
      this.state === 'connected' &&
      attempt?.verified
    ) {
      owner.gapReattachFrom = owner.applied ? { ...owner.applied } : null;
      void this.attachOwnerInternal(owner, { auto: true }, gapGen).catch(
        (error: unknown) => {
          this.handleAutoAttachFailure(attempt, owner, gapGen, error);
        },
      );
    }
  }

  private logError(fixedMessage: string, error: unknown): void {
    const code =
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      typeof error.code === 'string'
        ? error.code
        : error instanceof Error
          ? error.name
          : 'unknown';
    const message = `${fixedMessage} (${code}).`;
    if (this.options.logger) {
      this.options.logger.error(message);
    } else {
      console.error(message);
    }
  }

  private handleAutoAttachFailure(
    attempt: ChatAttempt,
    owner: ViewOwnerState,
    targetGen: number,
    error: unknown,
  ): void {
    if (
      this.active !== attempt ||
      !attempt.verified ||
      owner.disposed ||
      owner.generation !== targetGen ||
      isHistoryFailureError(error) ||
      (error instanceof WorkerClientError &&
        (error.code === 'NOT_CONNECTED' || error.code === 'CONNECTION_CLOSED'))
    ) {
      return;
    }
    if (isRetryableAutoAttachError(error)) {
      this.notifyViewError(owner, error);
      return;
    }
    this.failViewOwner(owner, error);
  }

  private notifyViewError(owner: ViewOwnerState, error: unknown): void {
    try {
      owner.callbacks.onError?.(error, this.snapshotProgress(owner));
    } catch {
      // Isolate error listener failures from connection dispatch.
    }
  }

  private failViewOwner(owner: ViewOwnerState, error: unknown): void {
    owner.failed = true;
    owner.attached = false;
    owner.wantAutoAttach = false;
    owner.mode = 'none';
    owner.activeEpoch = null;
    owner.heldFrames.clear();
    owner.inFlightBuffer = null;
    owner.inFlightBufferOverflowed = false;
    owner.inFlightAttemptGeneration = null;
    owner.generation += 1;

    this.notifyViewError(owner, error);
  }

  private requireVerifiedAttempt(expectedWorkerId?: Id): ChatAttempt {
    const attempt = this.active;
    if (
      this.disposed ||
      this.state !== 'connected' ||
      !attempt ||
      !attempt.verified ||
      !attempt.client
    ) {
      throw new WorkerClientError('NOT_CONNECTED');
    }
    if (
      expectedWorkerId !== undefined &&
      attempt.workerId !== expectedWorkerId
    ) {
      throw new WorkerClientError('PAIRING_REJECTED');
    }
    return attempt;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const owner of this.owners.values()) {
      owner.disposed = true;
      owner.generation += 1;
      owner.attached = false;
      owner.gapped = false;
      owner.failed = false;
      owner.heldFrames.clear();
      owner.inFlightBuffer = null;
      owner.inFlightBufferOverflowed = false;
      owner.gapReattachFrom = undefined;
    }
    this.owners.clear();
    this.invalidate();
  }
}

function assertCommandWorkspaceMatches<K extends ChatCommandMethod>(
  method: K,
  expectedWorkspaceId: Id,
  params: ChatCommandParams<K>,
): void {
  const record = params as Record<string, unknown>;
  if ('workspaceId' in record && record['workspaceId'] !== undefined) {
    if (record['workspaceId'] !== expectedWorkspaceId) {
      throw new WorkerClientError('INVALID_PARAMS');
    }
  } else if (method !== 'session.mode.set' && method !== 'capacity.set') {
    throw new WorkerClientError('INVALID_PARAMS');
  }
  if ('target' in record && record['target'] !== undefined) {
    const target = record['target'];
    if (
      typeof target !== 'object' ||
      target === null ||
      !('workspaceId' in target) ||
      (target as Record<string, unknown>)['workspaceId'] !== expectedWorkspaceId
    ) {
      throw new WorkerClientError('INVALID_PARAMS');
    }
  } else if (method === 'session.mode.set') {
    throw new WorkerClientError('INVALID_PARAMS');
  }
}

function isCursorStrictlyAfter(
  current: Cursor | null,
  baseline: Cursor | null,
): boolean {
  if (current === null) return false;
  if (baseline === null) return true;
  if (current.epoch !== baseline.epoch) return true;
  return current.afterSeq > baseline.afterSeq;
}

function extractReceiptWork(value: unknown): Ref | null {
  if (!isReceiptValue(value)) return null;
  if (
    value.state === 'accepted' ||
    value.state === 'submitted' ||
    value.state === 'ended' ||
    value.state === 'unknown'
  ) {
    return value.work;
  }
  return null;
}

/** A receipt that answers for another operation proves nothing about this one. */
function isForeignReceipt(value: unknown, operationId: Id): boolean {
  return isReceiptValue(value) && value.operationId !== operationId;
}

function unknownReceipt(operationId: Id): Receipt {
  return { operationId, state: 'unknown', work: null };
}

function isReceiptValue(value: unknown): value is Receipt {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record['operationId'] === 'string' &&
    typeof record['state'] === 'string'
  );
}
