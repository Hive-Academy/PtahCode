import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { ClaudeRpcService } from '@ptah-extension/core';
import {
  DEFAULT_MAX_RUNNING_SESSIONS,
  RUNNING_CAP_SETTING_KEY,
  normalizeRunningLimit,
} from './canvas-running-cap';

/** One read gives up after this long, so a hung host never holds a start. */
export const SETTING_READ_DEADLINE_MS = 3000;
/** The RPC call keeps its own, later timeout as a backstop for the read deadline. */
const RPC_BACKSTOP_MS = 500;
/** Waits before the first and the second retry of a failed read. */
export const SETTING_RETRY_DELAYS_MS: readonly number[] = [2000, 5000];
/**
 * A start is refused at once while the first read is open, but the passive
 * "checking" text (Rail reason, hero reason, faded button) waits this long, so
 * a normal fast reply never paints it.
 */
export const PENDING_TEXT_GRACE_MS = 250;

type ReadOutcome =
  | { readonly kind: 'value'; readonly value: unknown }
  | { readonly kind: 'failed' };

interface ActiveRead {
  readonly finish: (outcome: ReadOutcome) => void;
}

/**
 * The canvas running-session limit, read from the `canvas.maxRunningSessions`
 * setting.
 *
 * - The first read starts when the service is created. Until it ends,
 *   `settled` is false and the store refuses a start with a short "checking"
 *   message. A fixed 3 s deadline from creation ends that wait, whatever
 *   happens to the read or how often `refresh` is called; then the last known
 *   limit, or the default 15, applies.
 * - `refreshOnActivation` reads again when the canvas comes into view. It joins
 *   the first read when that one is still open. `refresh` always starts a new
 *   read. Only the newest request may set the limit: an older answer is dropped.
 * - A failed read is tried again at most twice, 2 s and 5 s later. A newer
 *   `refresh` cancels a waiting retry. Destroying the service clears every
 *   timer and stops all work.
 * - An invalid value that was read gives the default (15); 0 means no limit.
 */
@Injectable({ providedIn: 'root' })
export class CanvasRunningCapService {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly _limit = signal(DEFAULT_MAX_RUNNING_SESSIONS);
  private readonly _settled = signal(false);
  private readonly _graceElapsed = signal(false);
  private latestRequest = 0;
  private destroyed = false;
  private activeRead: ActiveRead | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private initialDeadline: ReturnType<typeof setTimeout> | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly firstRead: Promise<void>;

  readonly limit = this._limit.asReadonly();
  /** True once the first read has ended, whatever its outcome. */
  readonly settled = this._settled.asReadonly();
  /** True once the first read has been open for `PENDING_TEXT_GRACE_MS`. */
  readonly graceElapsed = this._graceElapsed.asReadonly();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.destroy());
    this.initialDeadline = setTimeout(() => {
      this.initialDeadline = null;
      this.settle();
    }, SETTING_READ_DEADLINE_MS);
    this.graceTimer = setTimeout(() => {
      this.graceTimer = null;
      this._graceElapsed.set(true);
    }, PENDING_TEXT_GRACE_MS);
    this.firstRead = this.refresh();
  }

  /** Start a new read; it replaces a read that is still open. */
  refresh(): Promise<void> {
    this.cancelRetry();
    return this.read(0);
  }

  /** Read when the canvas comes into view; join the first read if it is still open. */
  refreshOnActivation(): Promise<void> {
    return this.latestRequest === 1 && this.activeRead
      ? this.firstRead
      : this.refresh();
  }

  private async read(attempt: number): Promise<void> {
    if (this.destroyed) return;
    const request = ++this.latestRequest;
    const outcome = await this.fetch();
    // Only the newest request of a live service may change the limit or retry.
    if (this.destroyed || request !== this.latestRequest) return;
    this.settle();
    if (outcome.kind === 'value') {
      this._limit.set(normalizeRunningLimit(outcome.value));
      return;
    }
    const delay = SETTING_RETRY_DELAYS_MS[attempt];
    if (delay === undefined) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.read(attempt + 1);
    }, delay);
  }

  private fetch(): Promise<ReadOutcome> {
    // A newer read replaces the open one: its deadline timer goes with it and
    // its RPC call is aborted, so no call or timer stays pending.
    this.activeRead?.finish({ kind: 'failed' });
    return new Promise<ReadOutcome>((resolve) => {
      let done = false;
      const abort = new AbortController();
      const read: ActiveRead = {
        finish: (outcome) => {
          if (done) return;
          done = true;
          clearTimeout(deadline);
          if (this.activeRead === read) this.activeRead = null;
          resolve(outcome);
          // A call that already answered has no listener left, so this is a no-op then.
          abort.abort();
        },
      };
      const deadline = setTimeout(
        () => read.finish({ kind: 'failed' }),
        SETTING_READ_DEADLINE_MS,
      );
      this.activeRead = read;
      this.rpc
        .call(
          'settings:get',
          { key: RUNNING_CAP_SETTING_KEY },
          // The RPC timeout is a backstop only: the read deadline above fires
          // first and aborts the call, so the RPC service never logs a timeout.
          {
            timeout: SETTING_READ_DEADLINE_MS + RPC_BACKSTOP_MS,
            signal: abort.signal,
          },
        )
        .then(
          (result) =>
            read.finish(
              result.success && result.data?.success
                ? { kind: 'value', value: result.data.value }
                : { kind: 'failed' },
            ),
          () => {
            // An unreadable setting keeps the last known limit and is tried again.
            read.finish({ kind: 'failed' });
          },
        );
    });
  }

  /** The first read has ended (or its deadline passed): starts are no longer held. */
  private settle(): void {
    this._settled.set(true);
    this.clearTimer('initialDeadline');
    this.clearTimer('graceTimer');
  }

  private cancelRetry(): void {
    this.clearTimer('retryTimer');
  }

  private clearTimer(
    name: 'retryTimer' | 'initialDeadline' | 'graceTimer',
  ): void {
    const timer = this[name];
    if (timer !== null) clearTimeout(timer);
    this[name] = null;
  }

  private destroy(): void {
    this.destroyed = true;
    this.latestRequest++;
    this.cancelRetry();
    this.clearTimer('initialDeadline');
    this.clearTimer('graceTimer');
    this.activeRead?.finish({ kind: 'failed' });
  }
}
