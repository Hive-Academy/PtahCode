import type {
  IWindowsJobAssigner,
  WindowsJobHandle,
} from '@ptah-extension/platform-core';
import { safeShellErrorTag } from './pi-worker-shells';

/** Puts one worker in its own job. No result: the snapshot cleanup works alone. */
export type PiWorkerJobs = (pid: number) => WindowsJobHandle | undefined;

/**
 * A Windows job ends the full process tree of a worker, also when the worker
 * crashes and its shells lose their parent. Other hosts use process groups.
 */
export function createPiWorkerJobs(
  assigner: IWindowsJobAssigner,
  warn: (message: string) => void,
): PiWorkerJobs {
  // The native handle closes its job when it is collected, so keep each one.
  const open = new Set<WindowsJobHandle>();
  let warned = false;
  return (pid) => {
    if (process.platform !== 'win32') return undefined;
    let job: WindowsJobHandle;
    try {
      job = assigner.assignToNewJob(pid);
    } catch (error) {
      // degradation-audit: reported — one line; the snapshot cleanup still runs.
      if (!warned)
        warn(`PI_WORKER_JOB_UNAVAILABLE ${safeShellErrorTag(error)}`);
      warned = true;
      return undefined;
    }
    const handle: WindowsJobHandle = {
      close() {
        if (!open.delete(handle)) return;
        try {
          job.close();
        } catch (error) {
          // degradation-audit: reported — the snapshot cleanup still runs.
          warn(`PI_WORKER_JOB_CLOSE_FAILED ${safeShellErrorTag(error)}`);
        }
      },
    };
    open.add(handle);
    return handle;
  };
}
