import {
  PERSISTENCE_TOKENS,
  type SqliteConnectionService,
} from '@ptah-extension/persistence-sqlite';
import type { DependencyContainer } from 'tsyringe';

/**
 * Closes the account database when this run left it open. Teardown of a host
 * whose Thoth tier is `'off'`, where `disposeThoth` never runs and therefore
 * never closes the connection a Codex lane opened.
 */
export function closeAccountDatabase(container: DependencyContainer): void {
  try {
    if (!container.isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION, true))
      return;
    const connection = container.resolve<SqliteConnectionService>(
      PERSISTENCE_TOKENS.SQLITE_CONNECTION,
    );
    if (connection.isOpen) connection.close();
  } catch (error: unknown) {
    // degradation-audit: optional-capability - teardown only. A connection
    // that cannot be read or closed is released when the process ends.
    process.stderr.write(
      `[ptah] withEngine: account database close failed (non-fatal): ${
        error instanceof Error ? error.message : String(error)
      }\n`,
    );
  }
}

/**
 * Opens the main account database the first time a CLI caller needs it.
 *
 * `withEngine` opens that database only on a Thoth tier above `'off'`
 * (`with-engine.ts`), so a plain command pays nothing for it. A Codex lane
 * still has to read the account ownership of its home, which only that
 * database holds, so the first caller opens and migrates it here instead of
 * refusing the lane.
 *
 * The returned function holds no verdict of its own. It reads the current state
 * on every call, so a connection that registers later still opens, and one that
 * closes later opens again. Only an open in flight is remembered, so two
 * launches at once share one `openAndMigrate` and a failed open is retried by
 * the next caller. It never reports ownership: when the open fails, or when the
 * host registers no connection, the ownership read that follows it refuses
 * exactly as it did before.
 */
export function createCliAccountDatabaseOpener(
  container: DependencyContainer,
): () => Promise<void> {
  let opening: Promise<void> | undefined;
  return async (): Promise<void> => {
    try {
      if (!container.isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION, true))
        return;
      const connection = container.resolve<SqliteConnectionService>(
        PERSISTENCE_TOKENS.SQLITE_CONNECTION,
      );
      if (connection.isOpen) return;
      opening ??= connection.openAndMigrate().finally(() => {
        opening = undefined;
      });
      await opening;
    } catch {
      // degradation-audit: optional-capability - the caller's own ownership
      // read fails closed without this database, and the next call retries.
    }
  };
}
