/**
 * The Electron usage import worker client: its DI token and its factory.
 *
 * Lives beside the worker (not in `activation/`) so the DI phases can bind it
 * without importing an activation module; `startUsageImportAfterMigrations`
 * only resolves the token.
 */
import type { DependencyContainer } from 'tsyringe';
import {
  RepositoryIdentityBackfillService,
  UsageImportWorkerClient,
  type IUsageImportWorkerProcessFactory,
  type UsageImportWorkerLogger,
  type UsageLedgerChangedSink,
} from '@ptah-extension/usage-analytics';
import { repositoryBackfillAvailable } from '../di/repository-backfill-availability';

/** The Electron `UsageImportWorkerClient` singleton (bound in phase 2). */
export const USAGE_IMPORT_WORKER_CLIENT = Symbol.for(
  'ElectronUsageImportWorkerClient',
);

const LOG_PREFIX = '[Ptah Electron]';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Build the client. Its `onPassChanged` (debounced by the client: 60 s quiet,
 * at most once per 5 min) runs the repository identity backfill on main, so
 * imported rows get their repository like live rows do. Every changed pass
 * also tells `ledgerChanged` at once (its own short debounce pushes
 * `usage:ledgerChanged`), so the dashboard does not wait for that throttle.
 */
export function createUsageImportWorkerClient(
  container: DependencyContainer,
  factory: IUsageImportWorkerProcessFactory,
  logger: UsageImportWorkerLogger,
  ledgerChanged?: UsageLedgerChangedSink,
): UsageImportWorkerClient {
  return new UsageImportWorkerClient(factory, logger, {
    onPassChanged: () =>
      runRepositoryIdentityBackfill(container, logger, ledgerChanged ? () => ledgerChanged.notifyLedgerChanged('import') : undefined),
    ...(ledgerChanged ? { onPassDataChanged: () => ledgerChanged.notifyLedgerChanged('import') } : {}),
  });
}

/** One backfill pass when the backfill is registered; never throws. */
export function runRepositoryIdentityBackfill(
  container: DependencyContainer,
  logger: Pick<UsageImportWorkerLogger, 'warn'>,
  onRowsUpdated?: () => void,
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
      .then((result) => {
        // Backfilled rows join repository and worktree totals: tell the views.
        if (result.updated > 0) onRowsUpdated?.();
      })
      .catch((error: unknown) => {
        // Earlier pages may have committed before the failure: tell the views.
        onRowsUpdated?.();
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
