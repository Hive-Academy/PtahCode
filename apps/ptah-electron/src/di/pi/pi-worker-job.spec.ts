import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UtilityProcess } from 'electron';
import { defaultOrphanCleanupDependencies } from '@ptah-extension/platform-core';
import {
  piProcessFactory,
  type PiPreservedWindowsWorker,
  type PiSpawnOptions,
} from './pi-isolation';
import { createPiWorkerJobs } from './pi-worker-job';

describe('Pi worker job', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  let bundle: string;
  const setPlatform = (value: NodeJS.Platform) =>
    Object.defineProperty(process, 'platform', { ...platform, value });

  beforeEach(() => {
    bundle = mkdtempSync(join(tmpdir(), 'pi-job-spec-'));
    writeFileSync(join(bundle, 'pi-worker.mjs'), '');
    setPlatform('win32');
    jest.replaceProperty(process, 'env', {
      ...process.env,
      SystemRoot: bundle,
    });
    jest.spyOn(defaultOrphanCleanupDependencies, 'query').mockResolvedValue([]);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (platform) Object.defineProperty(process, 'platform', platform);
    rmSync(bundle, { recursive: true, force: true });
  });

  function setup(assignError?: Error, closeError?: Error) {
    const assigned: number[] = [];
    const closed: number[] = [];
    const warn = jest.fn();
    const jobs = createPiWorkerJobs(
      {
        assignToNewJob: (pid) => {
          assigned.push(pid);
          if (assignError) throw assignError;
          return {
            close: () => {
              closed.push(pid);
              if (closeError) throw closeError;
            },
          };
        },
      },
      warn,
    );
    let nextPid = 500;
    /** As in Electron, the PID exists only from the `spawn` event. */
    const start = (options?: PiSpawnOptions) => {
      const child = Object.assign(new EventEmitter(), {
        pid: undefined as number | undefined,
        kill: jest.fn(),
        postMessage: jest.fn(),
      });
      const worker = piProcessFactory(
        bundle,
        { fork: () => child as unknown as UtilityProcess },
        jobs,
      )(options);
      expect(assigned).not.toContain(nextPid + 1);
      child.pid = ++nextPid;
      child.emit('spawn');
      return { child, worker, pid: child.pid };
    };
    return { assigned, closed, warn, start };
  }

  it('gives each worker its own job and closes it only when that worker exits', async () => {
    const h = setup();
    const first = h.start();
    const second = h.start();
    expect(h.assigned).toEqual([first.pid, second.pid]);

    // A turn end and a cancel are messages. The worker and its job stay.
    first.worker.listen(() => undefined);
    first.worker.post({ type: 'cancel' });
    first.child.emit('message', { type: 'settled' });
    expect(h.closed).toEqual([]);

    first.child.emit('exit', 1);
    await first.worker.exited;
    expect(h.closed).toEqual([first.pid]);

    second.worker.kill();
    expect(h.closed).toEqual([first.pid]);
    second.child.emit('exit', 0);
    await second.worker.exited;
    expect(h.closed).toEqual([first.pid, second.pid]);
    expect(h.warn).not.toHaveBeenCalled();
    // The snapshot cleanup still runs beside the job.
    expect(defaultOrphanCleanupDependencies.query).toHaveBeenCalled();
  });

  it('hands the job of an idle worker to its chat with the background shells', async () => {
    const h = setup();
    const kept: PiPreservedWindowsWorker[] = [];
    const idle = h.start({
      preserveOnCleanExit: () => true,
      onPreserveWindowsWorker: (worker) => kept.push(worker),
    });
    idle.child.emit('exit', 0);
    await idle.worker.exited;
    expect(h.closed).toEqual([]);
    kept[0].job?.close();
    kept[0].job?.close();
    expect(h.closed).toEqual([idle.pid]);
  });

  it('logs a failed assignment one time and keeps the workers and their cleanup', async () => {
    const h = setup(new Error('binary is unavailable'));
    const workers = [h.start(), h.start()];
    expect(h.assigned).toHaveLength(2);
    expect(h.warn.mock.calls).toEqual([['PI_WORKER_JOB_UNAVAILABLE Error']]);
    for (const { child, worker } of workers) {
      child.emit('exit', 1);
      await expect(worker.exited).resolves.toBeUndefined();
    }
    expect(defaultOrphanCleanupDependencies.query).toHaveBeenCalledTimes(2);
  });

  it('completes the exit when the job cannot be closed', async () => {
    const h = setup(undefined, new Error('CloseHandle failed'));
    const { child, worker } = h.start();
    child.emit('exit', 1);
    await expect(worker.exited).resolves.toBeUndefined();
    expect(h.warn.mock.calls).toEqual([['PI_WORKER_JOB_CLOSE_FAILED Error']]);
  });

  it('assigns no job on other hosts', () => {
    setPlatform('linux');
    const h = setup();
    h.start();
    expect(h.assigned).toEqual([]);
    expect(h.warn).not.toHaveBeenCalled();
  });
});
