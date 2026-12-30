/** Test support: read a pid that a child process writes to a file. Not for product code. */
import { existsSync, readFileSync } from 'node:fs';
import { parsePidText } from '../safe-pid';

/**
 * Waits until `file` holds a complete pid. A child that runs
 * `writeFileSync(file, String(process.pid))` creates the file before it writes
 * the pid, so a test must not read the file as soon as it exists: the empty
 * text would parse to pid 0.
 */
export async function waitForPidFile(
  file: string,
  options: { attempts?: number; intervalMs?: number } = {},
): Promise<number> {
  const attempts = options.attempts ?? 500;
  const intervalMs = options.intervalMs ?? 4;
  for (let i = 0; i < attempts; i++) {
    if (existsSync(file)) {
      try {
        const pid = parsePidText(readFileSync(file, 'utf8'));
        if (pid !== undefined) return pid;
      } catch {
        // degradation-audit: optional-capability — the file vanished or is partial; the next poll retries.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error('Timed out waiting for a pid in ' + file);
}
