import type { RemoteLog } from '../log';
import type { Clock } from '../ports';

/** Names the refusal path for the host log only; never sent to the client. */
export type RefusalStage =
  | 'unsupported-media-type'
  | 'too-large'
  | 'store-failed'
  | 'forbidden-host'
  | 'paused'
  | 'code'
  | 'scope'
  | 'admission-closed'
  | 'device-limit'
  | 'admission-generation'
  | 'unavailable'
  | 'code-generation'
  | 'epoch'
  | 'response-destroyed';

/** One window per stage, the same minute HostObservation throttles itself to. */
export const REFUSAL_WINDOW_MS = 60_000;

interface StageWindow {
  /** No event for this stage is emitted before this timestamp. */
  openAt: number;
  /** Records of this stage dropped inside the current window. */
  suppressed: number;
}

/**
 * Diagnostic only. One instance per listener; no write access to any host state.
 *
 * The unauthenticated pairing route refuses several ways that never reach
 * `PairingCodeManager.attempt`, so the pairing attempt budget and the global
 * pause bound none of them. One caller could otherwise turn a stream of
 * unsupported-media-type requests into an unbounded stream of host-log writes
 * and bury the rare post-exchange refusals this diagnostic exists to capture.
 */
export class RefusalLog {
  /**
   * Keyed by stage, so a burst of one stage can never suppress a different one.
   * `RefusalStage` is a closed union of fourteen literals and the key is always
   * one of them, so this map holds at most fourteen entries and cannot grow
   * without bound.
   */
  private readonly windows = new Map<RefusalStage, StageWindow>();
  constructor(
    private readonly clock: Pick<Clock, 'now'>,
    private readonly log: Pick<RemoteLog, 'event'>,
  ) {}
  /**
   * Synchronous bookkeeping only: it never awaits, delays or alters the
   * response the caller is about to send.
   */
  record(stage: RefusalStage): void {
    const now = this.clock.now();
    const window = this.windows.get(stage);
    if (window && now < window.openAt) {
      window.suppressed++;
      return;
    }
    // This event stands for itself plus every record suppressed since the last one.
    const count = (window?.suppressed ?? 0) + 1;
    this.windows.set(stage, { openAt: now + REFUSAL_WINDOW_MS, suppressed: 0 });
    // `count` is omitted when it would be 1, so an isolated refusal keeps the
    // exact one-field line shape: `[remote-access] pair-refused reason=<stage>`.
    this.log.event(
      'pair-refused',
      count > 1 ? { reason: stage, count } : { reason: stage },
    );
  }
}
