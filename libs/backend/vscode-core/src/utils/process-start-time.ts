import { execFile } from 'node:child_process';
import { readFile, readlink } from 'node:fs/promises';
import { hostname } from 'node:os';
import { promisify } from 'node:util';

let knownProcessScope: Promise<string | undefined> | undefined;

/**
 * Identity of the host and PID namespace used for local process probes.
 * It cannot change during the process lifetime, so an established scope is
 * kept and the probe process runs once. An unknown scope is probed again.
 */
export function readProcessScope(): Promise<string | undefined> {
  knownProcessScope ??= probeProcessScope().then((scope) => {
    if (scope === undefined) knownProcessScope = undefined;
    return scope;
  });
  return knownProcessScope;
}

async function probeProcessScope(): Promise<string | undefined> {
  try {
    if (process.platform === 'linux') {
      const [boot, namespace, procPid] = await Promise.all([
        readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
        readlink('/proc/self/ns/pid'),
        readlink('/proc/self'),
      ]);
      if (
        procPid === String(process.pid) &&
        boot.trim() &&
        /^pid:\[\d+\]$/.test(namespace)
      ) {
        return `linux:${boot.trim()}:${namespace}`;
      }
      return undefined;
    }
    const run = promisify(execFile);
    if (process.platform === 'win32') {
      const { stdout } = await run(
        'reg.exe',
        [
          'query',
          'HKLM\\SOFTWARE\\Microsoft\\Cryptography',
          '/v',
          'MachineGuid',
          '/reg:64',
        ],
        { timeout: 5000, windowsHide: true },
      );
      const machine = /MachineGuid\s+REG_SZ\s+(\S+)/i.exec(stdout)?.[1];
      return machine
        ? `win32:${hostname()}:${machine.toLowerCase()}`
        : undefined;
    }
    if (process.platform === 'darwin') {
      const { stdout } = await run(
        'ioreg',
        ['-rd1', '-c', 'IOPlatformExpertDevice'],
        {
          timeout: 5000,
        },
      );
      const machine = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(stdout)?.[1];
      return machine ? `darwin:${hostname()}:${machine}` : undefined;
    }
  } catch {
    // degradation-audit: optional-capability — a missing scope prevents PID-based recovery.
  }
  return undefined;
}

let knownOwnStartTime: Promise<string | undefined> | undefined;

/** Test seam: forget the cached identity of this process. Only specs call it. */
export function resetOwnProcessStartTimeForTests(): void {
  knownOwnStartTime = undefined;
}

/**
 * OS process identity. Undefined means the identity could not be established.
 *
 * The identity of this process cannot change, and every worktree mutation
 * needs it, while a failed read stops the mutation. So it is read once, the
 * read is shared by calls that arrive together, and one failed read is
 * repeated at once: a cold first PowerShell start on Windows may exceed the
 * 5 s limit. A failure is not kept, so the next call reads again.
 */
export function readProcessStartTime(pid: number): Promise<string | undefined> {
  if (pid !== process.pid) return probeProcessStartTime(pid);
  knownOwnStartTime ??= probeOwnStartTime().then((startTime) => {
    if (startTime === undefined) knownOwnStartTime = undefined;
    return startTime;
  });
  return knownOwnStartTime;
}

async function probeOwnStartTime(): Promise<string | undefined> {
  return (
    (await probeProcessStartTime(process.pid)) ??
    probeProcessStartTime(process.pid)
  );
}

async function probeProcessStartTime(pid: number): Promise<string | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  try {
    if (process.platform === 'linux') {
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
      const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      const boot = (
        await readFile('/proc/sys/kernel/random/boot_id', 'utf8')
      ).trim();
      return /^\d+$/.test(ticks) && boot ? `linux:${boot}:${ticks}` : undefined;
    }
    const run = promisify(execFile);
    if (process.platform === 'win32') {
      const { stdout } = await run(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks`,
        ],
        { timeout: 5000, windowsHide: true },
      );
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
