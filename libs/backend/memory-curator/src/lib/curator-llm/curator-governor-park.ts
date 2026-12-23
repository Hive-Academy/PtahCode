/**
 * The governor wait of a pass that is already running — TASK_2026_2584.
 *
 * Before each model call a governed pass asks the background-work governor
 * again, because the governor can turn busy while the pass runs. A busy
 * governor can hold a wait for its 600 s ceiling, so the pass must not wait
 * inside the queue slot: it gives the slot back (`CuratorTurn.parkWhile`) and
 * waits here, and the next pass takes the slot.
 *
 * The wait belongs to the pass. It is not registered with the coalescing
 * entries of {@link CuratorPassAdmission}, so it can never stand in for the
 * wait of another pass under the same key. Three things end it:
 *
 * - the governor clears, or reaches its own ceiling (the pass goes on),
 * - the caller's signal fires, or a user joins the pass (`governorWait` is
 *   aborted by the service), and the pass goes on as the caller sees fit,
 * - the queue is cancelled (`stop()`): `parkWhile` rejects and the `finally`
 *   below aborts the governor wait, so none outlives the stop.
 *
 * One wait per call: a pass that gets the slot back after the wait does not
 * ask again, because a governor that hit its ceiling looks like a clear one
 * and a second wait could only add another ceiling.
 */
import type { CuratorPassAdmission } from './curator-pass-admission';
import { CuratorQueueClosedError, type CuratorTurn } from './curator-job-queue';

export interface ParkForGovernorArgs {
  readonly turn: CuratorTurn;
  readonly admission: CuratorPassAdmission;
  /**
   * The pass's shared state. `governorWait` is set for the duration of the
   * park so a user join can end it; `userInitiated` is read after the park.
   */
  readonly state: {
    userInitiated: boolean;
    governorWait: AbortController | null;
  };
  /** The caller's signal; its abort ends the wait. */
  readonly signal: AbortSignal | undefined;
}

/**
 * Give the slot back, wait once for the governor, take the slot again.
 *
 * @throws CuratorQueueClosedError when the governor was disposed while the pass
 *   waited (host shutdown) and neither a user join nor the caller ended the
 *   wait, and when `stop()` cancels the queue during the park.
 */
export async function parkForGovernor(
  args: ParkForGovernorArgs,
): Promise<void> {
  const { turn, admission, state, signal } = args;
  const wait = new AbortController();
  state.governorWait = wait;
  const onCallerAbort = (): void => wait.abort();
  signal?.addEventListener('abort', onCallerAbort, { once: true });
  if (signal?.aborted) wait.abort();
  let outcome: 'clear' | 'aborted';
  try {
    outcome = await turn.parkWhile(admission.awaitClear(wait.signal));
  } finally {
    state.governorWait = null;
    signal?.removeEventListener('abort', onCallerAbort);
    // Ends the governor wait when `cancelAll` rejected the park; a no-op once
    // the wait has settled.
    wait.abort();
  }
  // Only a disposed governor ends the wait without a promote or a caller
  // abort: the host is shutting down.
  if (outcome === 'aborted' && !state.userInitiated && !signal?.aborted) {
    throw new CuratorQueueClosedError();
  }
}
