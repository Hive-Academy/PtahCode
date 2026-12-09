/**
 * ElectronUsageImportWorkerFactory — host implementation of
 * `IUsageImportWorkerProcessFactory`. Forks the bundled
 * `usage-import-worker.mjs` in an Electron `utilityProcess`, so the background
 * usage import (transcript reads and ledger writes to `sessions.sqlite`) runs
 * in its own OS process instead of on the main thread. The worker is
 * long-lived; `UsageImportWorkerClient` posts its `init` (database path and
 * roots) and owns respawn, backoff and the bounded shutdown.
 */
import type {
  IUsageImportWorkerProcess,
  IUsageImportWorkerProcessFactory,
} from '@ptah-extension/usage-analytics';
import { ElectronUtilityWorkerProcess } from './electron-utility-worker-process';

export const USAGE_IMPORT_WORKER_FILE = 'usage-import-worker.mjs';

export class ElectronUsageImportWorkerFactory implements IUsageImportWorkerProcessFactory {
  /** @param workerPath absolute path of `usage-import-worker.mjs` (beside `main.mjs`). */
  constructor(private readonly workerPath: string) {}

  spawn(): IUsageImportWorkerProcess {
    return ElectronUtilityWorkerProcess.fork(this.workerPath, 'ptah-usage-import-worker');
  }
}
