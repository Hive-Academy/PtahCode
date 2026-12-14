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
 *   path, the Claude and Codex roots from the reconciliation sources, and the
 *   coverage of each provider's listing (partial after an omission, a dropped
 *   root or truncation at `MAX_IMPORT_ROOTS`).
 * - After the start it subscribes to account removals, so the worker re-resolves
 *   its roots at once instead of keeping the removed owner for up to 10 minutes.
 * - Returns a handle whose `dispose()` cancels a pending start, drops that
 *   subscription and disposes the client, or `null` when this host has no
 *   session store or no client.
 */
import type { DependencyContainer } from 'tsyringe';
import { ProviderAccountService } from '@ptah-extension/auth-providers';
import {
  PLATFORM_TOKENS,
  type ISessionStoreGate,
} from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { SessionStoreDatabase } from '@ptah-extension/persistence-sqlite';
import {
  MAX_IMPORT_ROOTS,
  USAGE_RECONCILIATION_TOKENS,
  toUsageImportRoots,
  type ReconciliationSources,
  type UsageImportInitPayload,
  type UsageImportWorkerClient,
} from '@ptah-extension/usage-analytics';
import { USAGE_IMPORT_WORKER_CLIENT } from '../usage-import/usage-import-worker-client';

/** How long after the session store is ready the worker is forked. */
export const USAGE_IMPORT_START_DELAY_MS = 20_000;

const LOG_PREFIX = '[Ptah Electron]';

export interface UsageImportHandle {
  dispose(): Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
  let removals: (() => void) | null = null;
  /**
   * An account removal leaves the home path and its identity unchanged, so the
   * worker cannot see it: only a new roots listing names the current owner.
   */
  const watchRemovals = (): (() => void) | null => {
    try {
      if (!container.isRegistered(ProviderAccountService, true)) return null;
      return container
        .resolve(ProviderAccountService)
        .onProfileRemoved(() => client.invalidateRoots());
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; without the subscription
      // the worker still re-checks its roots on its own interval.
      logger.warn(`${LOG_PREFIX} Account removals will not refresh the usage roots`, {
        error: errorMessage(error),
      });
      return null;
    }
  };
  const init = async (): Promise<UsageImportInitPayload> => {
    const claudeRoots = await sources.listClaudeRoots();
    const claudeCoverage = (await sources.claudeRootCoverage?.()) ?? 'complete';
    const codex = await sources.listCodexRoots();
    // The worker protocol caps each list and refuses a malformed root. The shared helper keeps the
    // first valid roots and marks only the affected provider partial, so the worker never records a
    // truncated or filtered pass as complete coverage.
    const roots = toUsageImportRoots({ roots: claudeRoots, coverage: claudeCoverage }, codex);
    for (const [name, found, coverage] of [
      ['Claude', claudeRoots.length, roots.coverage.claude],
      ['Codex', codex.roots.length, roots.coverage.codex],
    ] as const) {
      if (coverage === 'partial') {
        logger.warn(`${LOG_PREFIX} ${name} usage roots are incomplete; the import reports partial coverage`, {
          found, limit: MAX_IMPORT_ROOTS,
        });
      }
    }
    return { dbPath: database.path, ...roots };
  };

  const arm = async (): Promise<void> => {
    await gate?.whenReady();
    await database.ready();
    if (disposed || signal.aborted) return;
    timer = setTimeout(() => {
      timer = null;
      if (disposed || signal.aborted) return;
      client.start(init);
      removals = watchRemovals();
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
      removals?.();
      removals = null;
      await client.dispose();
    },
  };
}
