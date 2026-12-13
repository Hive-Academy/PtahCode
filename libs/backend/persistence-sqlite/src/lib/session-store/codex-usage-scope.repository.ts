import { preparedStatement } from './prepared-statement-cache';
import type { SessionStatsRepository } from './session-stats-repository';
import type { UsageStore } from './usage-analytics-sql';

/** Records the permanent owner of legacy Codex import keys in the session ledger. */
export class CodexUsageScopeRepository {
  constructor(
    private readonly store: UsageStore,
    private readonly stats: Pick<SessionStatsRepository, 'rollbackTransaction'>,
  ) {}

  async claimLegacyScope(
    routeFingerprint: string,
    options?: { eligible?: boolean },
  ): Promise<{ legacyOwner: boolean; ownerExists: boolean }> {
    if (typeof routeFingerprint !== 'string' || routeFingerprint.length !== 64 || /[^0-9a-f]/.test(routeFingerprint)) {
      throw new Error('Invalid Codex route fingerprint');
    }

    const db = await this.store.ready();
    db.exec('BEGIN IMMEDIATE');
    try {
      const claimedAt = Date.now();
      if (options?.eligible) {
        preparedStatement(db, `INSERT INTO codex_import_key_scope (route_fingerprint, legacy_keys, claimed_at)
          SELECT ?, 1, ?
          WHERE NOT EXISTS (SELECT 1 FROM codex_import_key_scope WHERE legacy_keys = 1)
          ON CONFLICT(route_fingerprint) DO UPDATE SET legacy_keys = 1, claimed_at = excluded.claimed_at`)
          .run(routeFingerprint, claimedAt);
      }
      preparedStatement(db, `INSERT OR IGNORE INTO codex_import_key_scope (route_fingerprint, legacy_keys, claimed_at)
        VALUES (?, 0, ?)`).run(routeFingerprint, claimedAt);
      const owner = preparedStatement(db, `SELECT route_fingerprint FROM codex_import_key_scope
        WHERE legacy_keys = 1`).get() as { route_fingerprint: string } | undefined;
      db.exec('COMMIT');
      return { legacyOwner: owner?.route_fingerprint === routeFingerprint, ownerExists: !!owner };
    } catch (error: unknown) {
      this.stats.rollbackTransaction(db);
      throw error;
    }
  }
}
