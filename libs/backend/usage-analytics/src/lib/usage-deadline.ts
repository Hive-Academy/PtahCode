export const ABORTED: unique symbol = Symbol('aborted');

/** Bound this caller's wait without cancelling work shared with other callers. */
export function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T | typeof ABORTED> {
  if (!signal) return work;
  if (signal.aborted) {
    // degradation-audit: reported - the caller receives ABORTED and reports a time-budget status;
    // this only stops the abandoned shared work from raising an unhandled rejection.
    void work.catch(() => undefined);
    return Promise.resolve(ABORTED);
  }
  return new Promise<T | typeof ABORTED>((resolve, reject) => {
    const onAbort = (): void => resolve(ABORTED);
    signal.addEventListener('abort', onAbort, { once: true });
    const cleanup = (): void => signal.removeEventListener('abort', onAbort);
    void work.then(resolve, reject).finally(cleanup);
  });
}
