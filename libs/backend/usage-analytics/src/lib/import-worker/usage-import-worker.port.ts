/**
 * Host-implemented port for spawning the background usage import process.
 *
 * `usage-analytics` is an electron-free lib, so it never calls
 * `utilityProcess.fork` itself; the host implements this factory, as it does
 * for the WAL checkpoint worker (`wal-checkpoint-worker.port.ts`). Only the
 * Electron composition binds one. A host without a factory runs no import.
 */
export interface IUsageImportWorkerProcess {
  postMessage(msg: unknown): void;
  on(event: 'message', cb: (msg: unknown) => void): void;
  on(event: 'exit', cb: (code: number | null) => void): void;
  /** Terminate the process. Safe to call more than once. */
  kill(): void;
}

export interface IUsageImportWorkerProcessFactory {
  /** Spawn a fresh, long-lived worker. It receives its database path in `init`. */
  spawn(): IUsageImportWorkerProcess;
}

/**
 * The logger slice both sides of the import worker use. It is shaped like the
 * host `Logger`, so the host logger and the worker's forwarding logger both fit,
 * without a runtime dependency on `vscode-core`.
 */
export interface UsageImportWorkerLogger {
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string | Error, errorOrContext?: Error | Record<string, unknown>): void;
}
