import type { Logger } from '@ptah-extension/vscode-core';

/** Backoff of the durable re-key retries (TASK_2026_2391 review fix 4). */
export const PENDING_REKEY_RETRY_DELAYS_MS: readonly number[] = [
  1_000, 5_000, 30_000,
];

/**
 * One held re-key. `retry` runs the durable re-key again and moves the
 * capture state on success: it returns `'committed'` or `'refused'` (a typed
 * refusal the caller already handled) and throws on an operational failure.
 * `exhausted` runs once after the last failed retry and returns whether the
 * final id stays held (true) or is released (false).
 */
export interface PendingRekey {
  readonly from: string;
  retry(): 'committed' | 'refused';
  exhausted(): boolean;
}

interface Entry {
  /** `null` for an id held refused from the start (see `holdRefused`). */
  readonly rekey: PendingRekey | null;
  state: 'pending' | 'refused';
  attempt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Final session ids whose provisional→final durable re-key failed for an
 * operational reason while the provisional id has bot provenance. While an id
 * is held, capture under it defers: it never resolves as an ordinary session.
 * A pending hold retries the re-key on {@link PENDING_REKEY_RETRY_DELAYS_MS};
 * a refused hold stays for the life of the process.
 */
export class PendingRekeyHold {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly logger: Logger,
    private readonly delaysMs: readonly number[] = PENDING_REKEY_RETRY_DELAYS_MS,
  ) {}

  /** Hold `finalId` and schedule the first retry. A held id is left as it is. */
  hold(finalId: string, rekey: PendingRekey): void {
    if (this.entries.has(finalId)) return;
    const entry: Entry = { rekey, state: 'pending', attempt: 0, timer: null };
    this.entries.set(finalId, entry);
    this.schedule(finalId, entry);
  }

  /**
   * Hold `finalId` refused for the life of the process, with no retry: a
   * typed re-key refusal whose durable marker could not be written
   * (TASK_2026_2391 review fix 5). A pending hold of `finalId` is refused.
   */
  holdRefused(finalId: string): void {
    if (this.entries.has(finalId)) {
      this.refuse(finalId);
      return;
    }
    this.entries.set(finalId, {
      rekey: null,
      state: 'refused',
      attempt: 0,
      timer: null,
    });
  }

  isHeld(sessionId: string): boolean {
    return this.entries.has(sessionId);
  }

  /** The durable re-key committed: capture under `finalId` resolves again. */
  release(finalId: string): void {
    const entry = this.entries.get(finalId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    this.entries.delete(finalId);
  }

  /** Keep `finalId` held for the life of the process; no more retries. */
  refuse(finalId: string): void {
    const entry = this.entries.get(finalId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    entry.state = 'refused';
  }

  /**
   * Cancel every retry timer (trigger `stop()`). The ids stay held: without a
   * durable association a released id would resolve as ordinary, so a
   * stopped retry fails closed; {@link resume} re-arms the pending ones.
   */
  clear(): void {
    for (const entry of this.entries.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = null;
    }
  }

  /**
   * Re-arm the retry of every pending hold that has no timer (trigger
   * `start()` after a `stop()`), at the attempt it had reached. Refused holds
   * stay unscheduled.
   */
  resume(): void {
    for (const [finalId, entry] of this.entries) {
      if (
        entry.state === 'pending' &&
        entry.rekey !== null &&
        entry.timer === null
      ) {
        this.schedule(finalId, entry);
      }
    }
  }

  private schedule(finalId: string, entry: Entry): void {
    const delay = this.delaysMs[entry.attempt];
    const timer = setTimeout(() => this.runRetry(finalId, entry), delay);
    timer.unref?.();
    entry.timer = timer;
  }

  private runRetry(finalId: string, entry: Entry): void {
    entry.timer = null;
    const rekey = entry.rekey;
    if (
      this.entries.get(finalId) !== entry ||
      entry.state !== 'pending' ||
      rekey === null
    ) {
      return;
    }
    entry.attempt += 1;
    let outcome: 'committed' | 'refused';
    try {
      outcome = rekey.retry();
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; the id stays held and
      // the next retry runs, or the exhausted path refuses it.
      this.logger.warn('[memory-curator] held re-key retry failed', {
        from: rekey.from,
        to: finalId,
        attempt: entry.attempt,
        error: error instanceof Error ? error.message : String(error),
      });
      if (entry.attempt < this.delaysMs.length) {
        this.schedule(finalId, entry);
        return;
      }
      this.refuse(finalId);
      if (!rekey.exhausted()) this.release(finalId);
      return;
    }
    if (outcome === 'committed') this.release(finalId);
    else this.refuse(finalId);
  }
}
