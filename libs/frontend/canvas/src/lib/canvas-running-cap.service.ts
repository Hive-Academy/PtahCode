import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { ClaudeRpcService } from '@ptah-extension/core';
import {
  DEFAULT_MAX_RUNNING_SESSIONS,
  RUNNING_CAP_SETTING_KEY,
  normalizeRunningLimit,
} from './canvas-running-cap';

/** One read gives up after this long, so a hung host never holds a start. */
export const SETTING_READ_DEADLINE_MS = 3000;
/** Waits before the first and the second retry of a failed read. */
export const SETTING_RETRY_DELAYS_MS: readonly number[] = [2000, 5000];

type ReadOutcome =
  | { readonly kind: 'value'; readonly value: unknown }
  | { readonly kind: 'failed' };

/**
 * The canvas running-session limit, read from the `canvas.maxRunningSessions`
 * setting.
 *
 * - The first read starts when the service is created. Until it ends, `settled`
 *   is false and the store refuses a start with a short "checking" message. A
 *   read ends by a value, a failure or the deadline, so a start is never held
 *   for long; after a failure the last known limit, or the default 15, applies.
 * - `refresh` reads again (the canvas calls it each time it comes into view).
 *   Only the newest request may set the limit: an older answer is dropped.
 * - A failed read is tried again at most twice, 2 s and 5 s later, and a newer
 *   `refresh` cancels a waiting retry.
 * - An invalid value that was read gives the default (15); 0 means no limit.
 */
@Injectable({ providedIn: 'root' })
export class CanvasRunningCapService {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly _limit = signal(DEFAULT_MAX_RUNNING_SESSIONS);
  private readonly _settled = signal(false);
  private latestRequest = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  readonly limit = this._limit.asReadonly();
  /** True once the first read has ended, whatever its outcome. */
  readonly settled = this._settled.asReadonly();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.cancelRetry());
    void this.refresh();
  }

  refresh(): Promise<void> {
    this.cancelRetry();
    return this.read(0);
  }

  private async read(attempt: number): Promise<void> {
    const request = ++this.latestRequest;
    const outcome = await this.fetch();
    // Only the newest request may change the limit or schedule a retry.
    if (request !== this.latestRequest) return;
    this._settled.set(true);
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
    return new Promise<ReadOutcome>((resolve) => {
      const deadline = setTimeout(
        () => resolve({ kind: 'failed' }),
        SETTING_READ_DEADLINE_MS,
      );
      this.rpc
        .call(
          'settings:get',
          { key: RUNNING_CAP_SETTING_KEY },
          { timeout: SETTING_READ_DEADLINE_MS },
        )
        .then(
          (result) => {
            clearTimeout(deadline);
            resolve(
              result.success && result.data?.success
                ? { kind: 'value', value: result.data.value }
                : { kind: 'failed' },
            );
          },
          () => {
            // degradation-audit: optional-capability - an unreadable setting keeps the last known limit and is tried again.
            clearTimeout(deadline);
            resolve({ kind: 'failed' });
          },
        );
    });
  }

  private cancelRetry(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }
}
