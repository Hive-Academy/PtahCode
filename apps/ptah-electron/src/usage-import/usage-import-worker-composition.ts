/**
 * Builds the usage import worker's object graph without the app container.
 *
 * Runs inside the `usage-import-worker` utility process: it opens the worker's
 * OWN connection to `sessions.sqlite`, wires the session-store repositories,
 * the Claude and Codex collectors, the import collectors and the sources, and
 * returns `UsageReconciliationService` for `UsageImportWorkerRuntime` to drive.
 *
 * - Migrations: the host forks this process only after the main connection's
 *   `SessionStoreDatabase.ready()` (open and migrate) has resolved, so the
 *   worker's `ready()` applies nothing. Its migration runner still refuses a
 *   newer or mismatched schema, which the runtime posts as `init-failed`.
 * - Checkpoints: this connection runs with `wal_autocheckpoint = 0`, so no
 *   checkpoint runs inside a ledger COMMIT while the write lock is held; the
 *   runtime runs a PASSIVE checkpoint between passes instead.
 * - The roots come from the host (`init` and `roots` messages) through the
 *   holder, read afresh on each pass.
 * - Bundle graph: the collectors and the file system provider come through
 *   the `agent-sdk`, `cli-agent-runtime` and `platform-electron` barrels,
 *   because Nx forbids deep imports and the collectors need the provider's
 *   guarded no-follow range read. So the bundle loads those whole barrels: the
 *   Claude and Cursor SDKs stay external, `vscode` is aliased to the CLI shim
 *   for `vscode-core`, and `electron` is external for the barrel's lazy
 *   `import('electron')` in dialog and key-storage code this worker never
 *   calls. Nothing this graph runs at load or in a pass imports `electron`.
 */
import {
  applyWalAutoCheckpointPragma,
  SessionStatsRepository,
  SessionStoreDatabase,
  SqliteUsageCursorRepository,
  type SqliteDatabase,
  type SqliteDatabaseFactory,
} from '@ptah-extension/persistence-sqlite';
import { ClaudeJsonlUsageCollector } from '@ptah-extension/agent-sdk';
import {
  CodexRolloutUsageCollector,
  listCodexFiles,
} from '@ptah-extension/cli-agent-runtime';
import { ElectronFileSystemProvider } from '@ptah-extension/platform-electron';
import {
  claudeRootCoverage,
  codexRootListing,
  codexRootsEpoch,
  createImportCollectors,
  UsageReconciliationService,
  type ReconciliationSources,
  type UsageImportCompose,
  type UsageImportRootsHolder,
} from '@ptah-extension/usage-analytics';
import { listClaudeProjectFiles } from '../di/claude-project-discovery';

export interface UsageImportComposeOptions {
  /** Opens the connection; defaults to the bundled better-sqlite3 (Electron ABI). */
  readonly openDatabase?: SqliteDatabaseFactory;
}

/**
 * The worker connection never auto-checkpoints, so a checkpoint never runs
 * inside a ledger COMMIT while the write lock is held.
 */
const WORKER_WAL_AUTOCHECKPOINT_PAGES = 0;

/** Set `wal_autocheckpoint` and read it back; a mismatch fails the compose. */
function disableAutoCheckpoint(db: SqliteDatabase): void {
  const outcome = applyWalAutoCheckpointPragma(db, WORKER_WAL_AUTOCHECKPOINT_PAGES);
  if (outcome.status === 'failed') throw outcome.error;
}

function createSources(
  roots: UsageImportRootsHolder,
  fileSystem: ElectronFileSystemProvider,
): ReconciliationSources {
  return {
    listClaudeRoots: async () => roots.current().claudeRoots,
    // Pass the host's coverage through, so a pass over an incomplete listing is never caught up.
    listCodexRoots: async () => codexRootListing(roots.current()),
    // A pass compares this before it commits, so a root the host replaced after the pass listed it
    // commits nothing: an account removal leaves the home itself unchanged.
    codexRootsEpoch: () => codexRootsEpoch(roots.current()),
    claudeRootCoverage: async () => claudeRootCoverage(roots.current()),
    listClaudeFiles: listClaudeProjectFiles,
    listCodexFiles,
    realpath: (file) => fileSystem.realpath(file),
  };
}

export function createUsageImportCompose(
  options: UsageImportComposeOptions = {},
): UsageImportCompose {
  return async (dbPath, roots, logger, hooks) => {
    const database = new SessionStoreDatabase(dbPath, logger, options.openDatabase);
    let db: SqliteDatabase;
    try {
      db = await database.ready();
      disableAutoCheckpoint(db);
    } catch (error: unknown) {
      // Not swallowed: closed here so no handle leaks, then rethrown for the
      // runtime to post as `init-failed`.
      database.close();
      throw error;
    }
    const stats = new SessionStatsRepository(database, logger);
    const cursors = hooks.instrumentCursorStore(
      new SqliteUsageCursorRepository(database, stats),
    );
    const fileSystem = new ElectronFileSystemProvider();
    const service = new UsageReconciliationService(
      new ClaudeJsonlUsageCollector(fileSystem),
      new CodexRolloutUsageCollector(fileSystem),
      createSources(roots, fileSystem),
      cursors,
      logger,
      createImportCollectors(),
    );
    return {
      service,
      database: { pragma: (source) => db.pragma(source) },
      close: () => database.close(),
    };
  };
}

/** The production compose: better-sqlite3 resolved from the app's own node_modules. */
export const composeUsageImport: UsageImportCompose = createUsageImportCompose();
