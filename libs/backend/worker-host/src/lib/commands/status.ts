import { lstat, readFile } from 'node:fs/promises';
import { connect } from 'node:net';
import type {
  AdminAddress,
  WorkerEndpointRecord,
  WorkerPaths,
} from '@ptah-extension/worker-runtime';

/**
 * No worker service runs: `endpoint.json` is missing or invalid, its owner
 * process is dead, or nothing accepts on its port. A local command may then
 * fall back to editing the worker files itself.
 */
export class WorkerNotRunningError extends Error {
  readonly code = 'WORKER_NOT_RUNNING';
  constructor() {
    super('worker service is not running');
    this.name = 'WorkerNotRunningError';
  }
}

function parseAdminAddress(value: unknown): AdminAddress | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (
    keys.length !== 2 ||
    !keys.includes('transport') ||
    !keys.includes('path')
  )
    return null;
  if (
    !('transport' in value) ||
    !('path' in value) ||
    value.transport !== 'local' ||
    typeof value.path !== 'string'
  )
    return null;
  return { transport: 'local', path: value.path };
}

/**
 * On POSIX, verifies that the worker directory and local admin socket are
 * owned by this user, are not symlinks, and grant no group or world access.
 */
export async function assertPrivateAdminSocket(
  paths: WorkerPaths,
  admin: AdminAddress,
): Promise<void> {
  if (process.platform === 'win32') return;
  const uid = process.getuid?.();
  let dirStat;
  try {
    dirStat = await lstat(paths.directory);
  } catch {
    throw new Error('worker directory is unavailable; no admin proof was sent');
  }
  if (
    !dirStat.isDirectory() ||
    (uid !== undefined && dirStat.uid !== uid) ||
    (dirStat.mode & 0o077) !== 0
  )
    throw new Error(
      'worker directory has invalid ownership or permissions; no admin proof was sent',
    );
  let sockStat;
  try {
    sockStat = await lstat(admin.path);
  } catch {
    throw new Error(
      'worker endpoint.json admin socket is unavailable; no admin proof was sent',
    );
  }
  if (
    !sockStat.isSocket() ||
    (uid !== undefined && sockStat.uid !== uid) ||
    (sockStat.mode & 0o077) !== 0
  )
    throw new Error(
      'worker admin socket has invalid ownership or permissions; no admin proof was sent',
    );
}

/**
 * The running worker's endpoint. Throws {@link WorkerNotRunningError} when no
 * worker runs, and a plain error when the record cannot prove its owner (an
 * older worker, a live process of another user, or a forged admin address).
 */
export async function runningEndpoint(
  paths: WorkerPaths,
): Promise<WorkerEndpointRecord> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(paths.endpoint, 'utf8'));
  } catch {
    throw new WorkerNotRunningError();
  }
  if (
    !value ||
    typeof value !== 'object' ||
    !('host' in value) ||
    !('port' in value) ||
    (value.host !== '127.0.0.1' && value.host !== '::1') ||
    typeof value.port !== 'number' ||
    !Number.isInteger(value.port) ||
    value.port < 1 ||
    value.port > 65535
  )
    throw new WorkerNotRunningError();
  if (
    !('pid' in value) ||
    !('machineId' in value) ||
    typeof value.pid !== 'number' ||
    !Number.isInteger(value.pid) ||
    value.pid < 1 ||
    typeof value.machineId !== 'string' ||
    value.machineId.length === 0
  )
    throw new Error(
      'worker endpoint.json does not name its owner; restart the worker service',
    );
  const { isAdminAddress, processState } =
    await import('@ptah-extension/worker-runtime');
  const owner = processState(value.pid);
  if (owner === 'dead') throw new WorkerNotRunningError();
  if (owner === 'foreign')
    throw new Error(
      'worker endpoint.json names a process of another user; the admin key was not sent',
    );
  let admin: AdminAddress | undefined;
  if ('admin' in value && value.admin !== undefined) {
    const parsed = parseAdminAddress(value.admin);
    if (!parsed || !isAdminAddress(paths, parsed))
      throw new Error(
        'worker endpoint.json has an invalid admin address; no admin proof was sent',
      );
    admin = parsed;
  }
  const endpoint: WorkerEndpointRecord = {
    host: value.host,
    port: value.port,
    pid: value.pid,
    machineId: value.machineId,
    ...(admin ? { admin } : {}),
  };
  await new Promise<void>((resolve, reject) => {
    const socket = connect(endpoint.port, endpoint.host);
    socket.setTimeout(1000);
    socket.once('connect', () => {
      socket.destroy();
      resolve();
    });
    socket.once('error', () => {
      socket.destroy();
      reject(new WorkerNotRunningError());
    });
    socket.once('timeout', () => {
      socket.destroy();
      reject(new WorkerNotRunningError());
    });
  });
  return endpoint;
}
