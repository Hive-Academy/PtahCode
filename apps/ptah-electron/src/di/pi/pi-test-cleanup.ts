/** Test support: delete a test directory that a just-killed process may still hold. Not for product code. */
import { rmSync } from 'node:fs';

/**
 * Errors that mean "not yet". Windows refuses to delete a directory while a
 * process that was just killed still has it as its working directory. The
 * process object can outlive the kill call by a moment, and the directory is
 * released when it is gone. The only way to see that event is to try again.
 */
const TRANSIENT = new Set(['EPERM', 'EBUSY', 'ENOTEMPTY']);

export interface RemoveWhenReleasedOptions {
  /** Longest time to keep trying. The last error is thrown after it. */
  readonly deadlineMs?: number;
  readonly intervalMs?: number;
  /** The delete call. Tests replace it. */
  readonly remove?: (path: string) => void;
}

/**
 * Deletes `path` with everything in it. A transient refusal is retried until
 * the directory is released. Any other error, and a refusal that lasts past
 * the deadline, is thrown, so a process that really stays alive still fails
 * the test.
 */
export async function removeWhenReleased(
  path: string,
  options: RemoveWhenReleasedOptions = {},
): Promise<void> {
  const deadline = Date.now() + (options.deadlineMs ?? 10_000);
  const intervalMs = options.intervalMs ?? 50;
  const remove =
    options.remove ??
    ((target: string) => rmSync(target, { recursive: true, force: true }));
  for (;;) {
    try {
      remove(path);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === undefined || !TRANSIENT.has(code) || Date.now() >= deadline)
        throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
