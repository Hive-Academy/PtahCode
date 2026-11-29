import type { SpawnedProcessHandle } from '../interfaces/process-spawner.interface';
import type { killProcessTree } from './process-tree-reaper';

export class ProcessTerminationError extends Error {
  constructor(readonly exited: Promise<void>, cause: unknown) {
    super('Process exit was not confirmed after termination', { cause });
    this.name = 'ProcessTerminationError';
  }
}

async function waitForExit(exited: Promise<void>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      exited.then(() => true),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The exit promise remains owned by the caller if both termination attempts fail. */
export async function terminateProcessHandle(
  child: SpawnedProcessHandle,
  exited: Promise<void>,
  hasExited: () => boolean,
  reap: typeof killProcessTree,
  log: (error: unknown) => void,
  reapExitedGroup = false,
): Promise<void> {
  let failure: unknown;
  const report = (error: unknown): void => {
    failure ??= error;
    log(error);
  };
  const pid = await child.whenSpawned;
  if (pid != null) {
    if (hasExited()) {
      if (reapExitedGroup && process.platform !== 'win32') {
        await reap(pid, 'SIGTERM', report, { groupOnly: true });
      }
      return;
    }
    try {
      if (!child.killed) await reap(pid, 'SIGTERM', report);
    } catch (error: unknown) {
      report(error);
    }
  }
  if (await waitForExit(exited, 500) || hasExited()) return;
  try {
    if (!child.kill('SIGKILL')) report(new Error('Process handle refused the fallback kill'));
  } catch (error: unknown) {
    report(error);
  }
  if (!await waitForExit(exited, 3500)) {
    const error = new ProcessTerminationError(exited, failure);
    log(error);
    throw error;
  }
}
