/**
 * The per-session PreCompact throttle of `MemoryCuratorService`: the pending
 * reservation of an auto pass and the watermark of the last auto pass that
 * dispatched. Moved out of the service unchanged so the service stays within
 * its size limit.
 */
import type { Logger } from '@ptah-extension/vscode-core';
import { blankToUndefined } from '@ptah-extension/shared';

/**
 * The shortest gap between two PreCompact-triggered curations of one session
 * (TASK_2026_597 A7, R5.5).
 *
 * A session close to its context limit can compact several times in a few
 * minutes, and every PreCompact queued a full curation pass on the same
 * provider account the user's turns run on. The transcript between two such
 * compactions is mostly the same text, so the second pass re-extracts what the
 * first just stored. A PreCompact inside this interval is skipped and logged;
 * the reactor stays registered, so the next one after the interval runs.
 */
export const CURATOR_PRECOMPACT_MIN_INTERVAL_MS = 900_000;

export class PreCompactThrottle {
  /**
   * Per-session watermark of the last PreCompact that started a curation.
   * Keyed by session id; the entry is removed by {@link forget} when the
   * session ends, and moved by {@link rekey}.
   */
  private readonly watermarks = new Map<string, { lastFiredAt: number }>();
  /**
   * Per-session reservation of an AUTO PreCompact pass that has started and
   * not settled. Taken synchronously before the handler's first `await`, so a
   * second auto PreCompact arriving meanwhile is skipped instead of reading the
   * transcript again. The token is the pass's identity: {@link rekey} moves
   * it, {@link forget} drops it, and the pass stamps the watermark only for the
   * key that still holds its token — so a completion can neither stamp a stale
   * id nor revive an ended session.
   */
  private readonly pending = new Map<string, symbol>();

  constructor(private readonly logger: Logger) {}

  /**
   * `true` when this PreCompact must be skipped: an auto pass for the same
   * session is still pending, or it arrives within
   * {@link CURATOR_PRECOMPACT_MIN_INTERVAL_MS} of the last auto PreCompact that
   * started a SUCCESSFUL curation. Read-only: the reservation is taken by
   * {@link reserve} and the watermark stamped by {@link settle}. A manual
   * compaction and a blank session id (no identity to throttle on) are never
   * skipped.
   */
  shouldSkip(sessionId: string, trigger: 'manual' | 'auto'): boolean {
    // A manual `/compact` is the user asking; it is never coalesced.
    if (trigger === 'manual') return false;
    const key = blankToUndefined(sessionId);
    if (key === undefined) return false;
    if (this.pending.has(key)) {
      this.logger.info(
        '[memory-curator] skipping a PreCompact curation; a PreCompact curation for this session is already in flight',
        { sessionId: key, trigger },
      );
      return true;
    }
    const now = Date.now();
    const watermark = this.watermarks.get(key);
    if (
      watermark !== undefined &&
      now - watermark.lastFiredAt < CURATOR_PRECOMPACT_MIN_INTERVAL_MS
    ) {
      this.logger.info(
        '[memory-curator] skipping a PreCompact curation; this session was curated on PreCompact within the minimum interval',
        {
          sessionId: key,
          trigger,
          sinceLastMs: now - watermark.lastFiredAt,
          minIntervalMs: CURATOR_PRECOMPACT_MIN_INTERVAL_MS,
        },
      );
      return true;
    }
    return false;
  }

  /**
   * Reserve the pending slot of an AUTO PreCompact pass, synchronously, before
   * the handler's first `await`. `null` for a manual compaction or a blank
   * session id: neither is coalesced, so neither reserves nor stamps.
   */
  reserve(sessionId: string, trigger: 'manual' | 'auto'): symbol | null {
    if (trigger !== 'auto') return null;
    const key = blankToUndefined(sessionId);
    if (key === undefined) return null;
    const token = Symbol(key);
    this.pending.set(key, token);
    return token;
  }

  /**
   * Release a reservation and, when its pass ran, convert it into the
   * completed watermark. The key is found by token, so it is the session's
   * CURRENT id after any {@link rekey}; a reservation dropped by
   * {@link forget} (or by a refused rekey) is found nowhere and stamps
   * nothing.
   */
  settle(token: symbol | null, ran: boolean): void {
    if (token === null) return;
    for (const [key, pending] of this.pending) {
      if (pending !== token) continue;
      this.pending.delete(key);
      if (ran) this.watermarks.set(key, { lastFiredAt: Date.now() });
      return;
    }
  }

  /** Drop the watermark and any pending reservation of an ended session. */
  forget(sessionId: string): void {
    const key = blankToUndefined(sessionId);
    if (key === undefined) return;
    this.watermarks.delete(key);
    this.pending.delete(key);
  }

  /**
   * Move a session's throttle state from `from` to `to` (both non-blank and
   * distinct). The watermark merges onto `to`, keeping the later one: the
   * more recent pass is what the interval is measured from. A pending
   * reservation moves under the refuse-overwrite rule; a refused one is
   * dropped, so its pass settles without stamping a stale id.
   */
  rekey(from: string, to: string): void {
    const watermark = this.watermarks.get(from);
    this.watermarks.delete(from);
    const existing = this.watermarks.get(to);
    if (
      watermark !== undefined &&
      (existing === undefined || watermark.lastFiredAt > existing.lastFiredAt)
    ) {
      this.watermarks.set(to, watermark);
    }
    const pending = this.pending.get(from);
    this.pending.delete(from);
    if (pending !== undefined && !this.pending.has(to)) {
      this.pending.set(to, pending);
    }
  }
}
