import { randomUUID } from 'node:crypto';
import {
  BackgroundRunError,
  type BackgroundRunErrorCause,
  type BackgroundRunErrorCode,
  type BackgroundRunStage,
} from './background-run.errors';
import type { BackgroundRunRequest, BackgroundRunTarget } from './background-run.types';

type Closer = () => void | Promise<void>;
/**
 * Time a finished job has to release its resources before its result is discarded as
 * `settlement-timeout`. It must exceed a runtime's own close sequence: Codex waits 1 s for
 * the app server to exit after stdin closes, then stops the process tree. On Windows that
 * stop is bounded by a 3 s taskkill, a liveness poll of up to 5 s and a 3 s orphan sweep.
 * Host shutdown does not wait for this; it uses its own budget and `forceAbort`.
 */
export const BACKGROUND_SETTLEMENT_GRACE_MS = 15_000;

export interface BackgroundRunTerminalEvent {
  readonly cause: BackgroundRunErrorCause;
  readonly stage?: BackgroundRunStage;
  readonly code?: BackgroundRunErrorCode;
  readonly retryAfterMs?: number;
}

/** Owns a single launch, including work that is still acquiring resources when it aborts. */
export class BackgroundRunOwner {
  readonly jobId = randomUUID();
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  readonly settled: Promise<void>;

  private readonly closers: Closer[] = [];
  private readonly pending = new Set<Promise<void>>();
  private deadline?: ReturnType<typeof setTimeout>;
  private settlementTimer?: ReturnType<typeof setTimeout>;
  private readonly onRequestAbort = () => this.abort('cancelled');
  private readonly onShutdown = () => this.abort('cancelled', 'host-shutting-down');
  private resolveSettled!: () => void;
  private rejectSettled!: (failure: BackgroundRunError) => void;
  private settling = false;
  private finished = false;
  private terminal?: BackgroundRunTerminalEvent;
  private abortFailure?: BackgroundRunError;
  private settlementFailure?: BackgroundRunError;
  private stage: BackgroundRunStage = 'acquire';
  private currentProviderId: string;
  private currentPid?: number;

  constructor(
    private readonly request: Pick<BackgroundRunRequest, 'providerId' | 'signal' | 'timeoutMs' | 'maxToolEvents'>,
    private readonly shutdownSignal?: AbortSignal,
  ) {
    this.currentProviderId = request.providerId;
    if (!Number.isFinite(request.timeoutMs) || request.timeoutMs <= 0 || request.timeoutMs > 2_147_483_647 ||
        !Number.isSafeInteger(request.maxToolEvents) || request.maxToolEvents < 0) {
      throw this.error('unreachable');
    }
    this.settled = new Promise<void>((resolve, reject) => {
      this.resolveSettled = resolve;
      this.rejectSettled = reject;
    });
    // Shutdown may observe settled after a runner has already discovered a failed stop.
    // degradation-audit: reported - the rejection reaches the awaiter of `settled`;
    // this handler only prevents an unhandled rejection when nothing awaits it.
    void this.settled.catch(() => undefined);

    request.signal.addEventListener('abort', this.onRequestAbort, { once: true });
    shutdownSignal?.addEventListener('abort', this.onShutdown, { once: true });
    this.restartDeadline();
    if (shutdownSignal?.aborted) this.onShutdown();
    if (request.signal.aborted) this.onRequestAbort();
  }

  get providerId(): string {
    return this.currentProviderId;
  }

  get pid(): number | undefined {
    return this.currentPid;
  }

  setTarget(target: Pick<BackgroundRunTarget, 'providerId'>): void {
    this.currentProviderId = target.providerId;
  }

  setPid(pid: number | undefined): void {
    this.currentPid = pid;
  }

  setStage(stage: BackgroundRunStage): void {
    this.stage = stage;
  }

  disarmDeadline(): void {
    clearTimeout(this.deadline);
    this.deadline = undefined;
  }

  restartDeadline(): void {
    this.disarmDeadline();
    if (this.settling || this.signal.aborted) return;
    this.deadline = setTimeout(() => this.abort('timeout'), this.request.timeoutMs);
    this.deadline.unref?.();
  }

  /** The runner calls this when the job's reported tool-event count hits the ceiling. */
  toolEventLimitReached(): void {
    this.abort('cancelled', 'tool-event-limit');
  }

  addCloser(close: Closer): void {
    if (this.settling) {
      this.startCloser(close);
    } else {
      this.closers.push(close);
    }
  }

  /** Register the observed exit/stop receipt synchronously when acquiring its handle. */
  addSettlement(receipt: Promise<unknown>): void {
    this.track(receipt, () => { this.rememberSettlementFailure(); });
  }

  /**
   * Register before starting acquisition. The callback must adopt the handle or register
   * its receipts at acquisition, including when the consumer has stopped waiting on it.
   */
  trackAcquisition<T>(acquire: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const acquisition = Promise.resolve().then(() => {
      if (this.signal.aborted || this.settling) throw this.classify({ cause: 'cancelled' });
      return acquire(this.signal);
    });
    this.track(acquisition);
    return acquisition;
  }

  adopt<T>(handle: T, close: (handle: T) => void | Promise<void>, receipt?: Promise<unknown>): T {
    if (receipt) this.addSettlement(receipt);
    if (this.signal.aborted) {
      this.startCloser(() => close(handle));
    } else {
      this.addCloser(() => close(handle));
    }
    return handle;
  }

  recordTerminal(event: BackgroundRunTerminalEvent): void {
    this.terminal ??= event;
  }

  classify(fallback: BackgroundRunTerminalEvent = { cause: 'unreachable' }): BackgroundRunError {
    if (this.settlementFailure) return this.settlementFailure;
    if (this.abortFailure) return this.abortFailure;
    const event = this.terminal ?? fallback;
    return new BackgroundRunError(event.cause, {
      jobId: this.jobId,
      providerId: this.providerId,
      stage: event.stage ?? this.stage,
      code: event.code,
      retryAfterMs: event.retryAfterMs,
    });
  }

  settle(): Promise<void> {
    if (!this.settling) {
      this.settling = true;
      this.settlementTimer = setTimeout(() => this.failSettlement(), BACKGROUND_SETTLEMENT_GRACE_MS);
      this.settlementTimer.unref?.();
      void this.drain();
    }
    return this.settled;
  }

  /** Stop waiting at host shutdown and start any cleanup the caller has not reached. */
  forceAbort(): BackgroundRunError {
    this.abort('cancelled', 'host-shutting-down');
    return this.failSettlement();
  }

  private failSettlement(): BackgroundRunError {
    const failure = this.rememberSettlementFailure();
    this.settling = true;
    for (const close of this.closers.splice(0).reverse()) {
      this.startCloser(close);
    }
    this.finishSettlement();
    return failure;
  }

  private abort(cause: BackgroundRunErrorCause, code?: BackgroundRunErrorCode): void {
    if (this.signal.aborted) return;
    this.disarmDeadline();
    this.abortFailure = this.error(cause, code);
    this.controller.abort(this.abortFailure);
  }

  private error(cause: BackgroundRunErrorCause, code?: BackgroundRunErrorCode): BackgroundRunError {
    return new BackgroundRunError(cause, {
      jobId: this.jobId,
      providerId: this.providerId,
      stage: this.stage,
      code,
    });
  }

  private rememberSettlementFailure(): BackgroundRunError {
    return this.settlementFailure ??= this.error('unreachable', 'settlement-timeout');
  }

  private track(work: Promise<unknown>, onRejected?: () => void): Promise<void> {
    const tracked = work.then(() => undefined, onRejected).then(
      () => { this.pending.delete(tracked); },
      () => { this.pending.delete(tracked); },
    );
    if (!this.finished) this.pending.add(tracked);
    return tracked;
  }

  private startCloser(close: Closer): Promise<void> {
    return this.track(Promise.resolve().then(close), () => { this.rememberSettlementFailure(); });
  }

  private async drain(): Promise<void> {
    // A forced settlement releases these waits even if a resource never acknowledges close.
    // degradation-audit: reported - the settlement failure is thrown by settle();
    // here the promise is only a release signal for the waits below.
    const stopWaiting = this.settled.catch(() => undefined);
    while (this.closers.length > 0) {
      const close = this.closers.pop();
      if (close) await Promise.race([this.startCloser(close), stopWaiting]);
    }
    while (this.pending.size > 0) {
      await Promise.race([Promise.all(this.pending), stopWaiting]);
    }
    this.finishSettlement();
  }

  private finishSettlement(): void {
    if (this.finished) return;
    this.finished = true;
    this.pending.clear();
    clearTimeout(this.settlementTimer);
    this.disarmDeadline();
    this.request.signal.removeEventListener('abort', this.onRequestAbort);
    this.shutdownSignal?.removeEventListener('abort', this.onShutdown);
    if (this.settlementFailure) {
      this.rejectSettled(this.settlementFailure);
    } else {
      this.resolveSettled();
    }
  }
}
