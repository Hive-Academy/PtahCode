import {
  MIGRATIONS,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';

/** Applies migration 0110, which has a run() step and reads the ledger. */
export function applyDelegationMigration(db: SqliteDatabase): void {
  const migration = MIGRATIONS.find((entry) => entry.version === 110);
  if (!migration?.run) throw new Error('Migration 110 missing');
  db.exec(
    'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
  );
  migration.run(db);
}
