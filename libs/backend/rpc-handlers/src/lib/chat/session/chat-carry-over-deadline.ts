/**
 * Runs one step of a provider carry-over for at most `ms`: past it the signal
 * aborts and the call rejects, also when the step ignores the signal. A step
 * that settles later is ignored.
 */
export async function withCarryOverDeadline<T>(
  ms: number,
  step: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new DOMException('Carry-over step timed out', 'TimeoutError');
      controller.abort(error);
      reject(error);
    }, ms);
  });
  try {
    return await Promise.race([step(controller.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}
