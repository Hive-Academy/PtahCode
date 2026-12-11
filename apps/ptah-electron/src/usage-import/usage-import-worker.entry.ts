/**
 * Usage import utility process entry, bundled by ptah-electron's
 * `build-usage-import-worker` target as `usage-import-worker.mjs` and forked
 * by `ElectronUsageImportWorkerFactory`.
 *
 * It owns its own better-sqlite3 connection to `sessions.sqlite` and runs
 * `UsageReconciliationService` (Claude/Codex transcripts and the import
 * collectors) off the Electron main thread. All message handling lives in
 * `UsageImportWorkerRuntime`; this file only wires it to `process.parentPort`
 * and supplies the composition. Logs are forwarded to the host as `log`
 * messages.
 */
// Must stay the first import: the transport guard runs before anything heavy.
import { usageImportParentPort as port } from './usage-import-worker.parent-port';
// Second: tsyringe throws at load without the polyfill, and the composition
// graph holds `@injectable` classes.
import 'reflect-metadata';
import { UsageImportWorkerRuntime } from '@ptah-extension/usage-analytics';
import { composeUsageImport } from './usage-import-worker-composition';

const runtime = new UsageImportWorkerRuntime({
  post: (message) => {
    port.postMessage(message);
    // `stopped` follows service.stop() and the connection close: nothing is
    // left to do, so exit on the next turn (after the message is flushed)
    // instead of waiting for the host's bounded kill.
    if (message.type === 'stopped') setImmediate(() => process.exit(0));
  },
  compose: composeUsageImport,
});

port.on('message', (event) => runtime.handle(event.data));
