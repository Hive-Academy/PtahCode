import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

/** OS process identity. Undefined means the identity could not be established. */
export async function readProcessStartTime(pid: number): Promise<string | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  try {
    if (process.platform === 'linux') {
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
      const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      const boot = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
      return /^\d+$/.test(ticks) && boot ? `linux:${boot}:${ticks}` : undefined;
    }
    const run = promisify(execFile);
    if (process.platform === 'win32') {
      const { stdout } = await run('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks`,
      ], { timeout: 5000, windowsHide: true });
      const ticks = stdout.trim();
      return /^\d+$/.test(ticks) ? `win32:${ticks}` : undefined;
    }
    const { stdout } = await run('ps', ['-o', 'lstart=', '-p', String(pid)], {
      timeout: 5000,
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
    });
    return stdout.trim() ? `posix:${stdout.trim()}` : undefined;
  } catch {
    // degradation-audit: optional-capability — undefined means the identity is
    // unknown; callers treat that as liveness-unknown, never as a dead owner.
    return undefined;
  }
}
