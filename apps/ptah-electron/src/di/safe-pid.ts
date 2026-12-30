/**
 * Guards for every place that parses a pid or sends a signal to one.
 *
 * Why: `process.kill` gives special meaning to some numbers. Pid 0 addresses the
 * caller's whole process group, and a negative value addresses the process group
 * with that id (`-1` means every process the caller may signal). Pid 1 is init.
 * A pid read from a file that is still empty parses to 0 (`Number('')`), and
 * `process.kill(0, 'SIGKILL')` then kills the whole group, including the test
 * runner or the host app. Only integers above 1, other than our own pid, may be
 * signalled.
 */

/** True when `value` is a pid that may be sent a signal. */
export function isSignalablePid(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 1 &&
    value !== process.pid
  );
}

/**
 * Parses text that holds only a pid (such as the content of a pid file).
 * Returns undefined for empty, partial or non-numeric text and for the
 * special values 0 and 1. Our own pid is accepted: parsing is not signalling.
 */
export function parsePidText(text: string): number | undefined {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const pid = Number(trimmed);
  return Number.isSafeInteger(pid) && pid > 1 ? pid : undefined;
}

/** Throws unless `pid` may be sent a signal. */
export function assertSignalablePid(pid: number): void {
  if (!isSignalablePid(pid)) {
    throw new Error('Refusing to signal pid ' + String(pid));
  }
}

/** Sends `signal` to one process, after the guard. Signal 0 only probes. */
export function signalPid(pid: number, signal: NodeJS.Signals | 0): void {
  assertSignalablePid(pid);
  process.kill(pid, signal);
}

/** Sends `signal` to every process of the group `pgid` (`kill(-pgid)`), after the guard. */
export function signalProcessGroup(
  pgid: number,
  signal: NodeJS.Signals | 0,
): void {
  assertSignalablePid(pgid);
  process.kill(-pgid, signal);
}
