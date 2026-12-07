/**
 * Start the background usage import (Claude, Codex and the import providers)
 * in its own utility process once the session store is migrated.
 *
 * TASK_2026_2254_b94b took transcript scans off the main thread; the in-process
 * reconciliation service is never started in Electron. This step only
 * hands `UsageImportWorkerClient` its init payload; the client forks the
 * worker, owns respawn and backoff, and bounds the shutdown.
 *
 * - It waits for the session store gate (legacy copy-forward) and the store's
 *   own open and migration, then for `USAGE_IMPORT_START_DELAY_MS` on an
 *   unref'd timer, so the fork and the first scan never compete with boot I/O.
 * - The init payload is resolved on main, again on every respawn: the store
 *   path plus the Claude and Codex roots from the reconciliation sources.
 * - Returns a handle whose `dispose()` cancels a pending start and disposes the
 *   client, or `null` when this host has no session store or no client.
 */
import type { DependencyContainer } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  type ISessionStoreGate,
} from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { SessionStoreDatabase } from '@ptah-extension/persistence-sqlite';
import {
  RepositoryIdentityBackfillService,
  USAGE_RECONCILIATION_TOKENS,
  UsageImportWorkerClient,
  type IUsageImportWorkerProcessFactory,
  type ReconciliationSources,
  type UsageImportInitPayload,
  type UsageImportWorkerLogger,
} from '@ptah-extension/usage-analytics';
import { repositoryBackfillAvailable } from '../di/repository-backfill-availability';

/** The Electron `UsageImportWorkerClient` singleton (bound in phase 2). */
export const USAGE_IMPORT_WORKER_CLIENT = Symbol.for(
  'ElectronUsageImportWorkerClient',
);

/** How long after the session store is ready the worker is forked. */
export const USAGE_IMPORT_START_DELAY_MS = 20_000;

const LOG_PREFIX = '[Ptah Electron]';

export interface UsageImportHandle {
  dispose(): Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Build the client. Its `onPassChanged` (debounced by the client: 60 s quiet,
 * at most once per 5 min) runs the repository identity backfill on main, so
 * imported rows get their repository like live rows do.
 */
export function createUsageImportWorkerClient(
  container: DependencyContainer,
  factory: IUsageImportWorkerProcessFactory,
  logger: UsageImportWorkerLogger,
): UsageImportWorkerClient {
  return new UsageImportWorkerClient(factory, logger, {
    onPassChanged: () => runRepositoryIdentityBackfill(container, logger),
  });
}

/** One backfill pass when the backfill is registered; never throws. */
export function runRepositoryIdentityBackfill(
  container: DependencyContainer,
  logger: Pick<UsageImportWorkerLogger, 'warn'>,
): void {
  if (
    !repositoryBackfillAvailable(container) ||
    !container.isRegistered(RepositoryIdentityBackfillService, true)
  ) {
    return;
  }
  try {
    // degradation-audit: reported - logged at warn; the hourly backfill
    // schedule retries the unresolved rows.
    void container
      .resolve(RepositoryIdentityBackfillService)
      .runOnce()
      .catch((error: unknown) => {
        logger.warn(`${LOG_PREFIX} Repository identity backfill after import failed (non-fatal)`, {
          error: errorMessage(error),
        });
      });
  } catch (error: unknown) {
    // degradation-audit: reported - logged at warn; the hourly schedule runs it.
    logger.warn(`${LOG_PREFIX} Repository identity backfill could not run (non-fatal)`, {
      error: errorMessage(error),
    });
  }
}

export function startUsageImportAfterMigrations(
  container: DependencyContainer,
  signal: AbortSignal,
  delayMs: number = USAGE_IMPORT_START_DELAY_MS,
): UsageImportHandle | null {
  if (
    signal.aborted ||
    !container.isRegistered(USAGE_IMPORT_WORKER_CLIENT, true) ||
    !container.isRegistered(SessionStoreDatabase, true) ||
    !container.isRegistered(USAGE_RECONCILIATION_TOKENS.SOURCES, true)
  ) {
    return null;
  }
  const logger = container.resolve<Logger>(TOKENS.LOGGER);
  let client: UsageImportWorkerClient;
  let database: SessionStoreDatabase;
  let sources: ReconciliationSources;
  let gate: ISessionStoreGate | null;
  try {
    client = container.resolve<UsageImportWorkerClient>(USAGE_IMPORT_WORKER_CLIENT);
    database = container.resolve(SessionStoreDatabase);
    sources = container.resolve<ReconciliationSources>(USAGE_RECONCILIATION_TOKENS.SOURCES);
    gate = container.isRegistered(PLATFORM_TOKENS.SESSION_STORE_GATE, true)
      ? container.resolve<ISessionStoreGate>(PLATFORM_TOKENS.SESSION_STORE_GATE)
      : null;
  } catch (error: unknown) {
    // degradation-audit: reported - logged at warn; without the import, the
    // summary keeps reading the live sources for providers never caught up.
    logger.warn(`${LOG_PREFIX} Usage import could not start (non-fatal)`, {
      error: errorMessage(error),
    });
    return null;
  }

  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const init = async (): Promise<UsageImportInitPayload> => ({
    dbPath: database.path,
    claudeRoots: [...(await sources.listClaudeRoots())],
    codexRoots: [...(await sources.listCodexRoots())],
  });

  const arm = async (): Promise<void> => {
    await gate?.whenReady();
    await database.ready();
    if (disposed || signal.aborted) return;
    timer = setTimeout(() => {
      timer = null;
      if (disposed || signal.aborted) return;
      client.start(init);
    }, delayMs);
    timer.unref?.();
  };
  // degradation-audit: reported - logged at warn; a session store that cannot
  // open leaves every provider on its live reader.
  void arm().catch((error: unknown) => {
    logger.warn(`${LOG_PREFIX} Usage import start failed (non-fatal)`, {
      error: errorMessage(error),
    });
  });

  return {
    dispose: async (): Promise<void> => {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      await client.dispose();
    },
  };
}
