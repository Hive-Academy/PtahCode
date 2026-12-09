/**
 * 0094_task_end_retired_reason (TASK_2026_2412 P4, 0e retirement queue).
 *
 * Widens `task_end_transitions.no_run_reason` to accept `'retired'` so the
 * detector can record a terminal no-run entry for a retired (superseded or
 * archived) cancelled carrier without tripping the 0072 CHECK.
 *
 * Why a table rebuild (run() path, not static sql): SQLite cannot ALTER a
 * CHECK constraint and `task_end_runs.transition_id` REFERENCES
 * `task_end_transitions(transition_id)`. The table is rebuilt with the 0072
 * columns verbatim and the widened CHECK. `PRAGMA foreign_keys` is ignored
 * inside a transaction, so this migration owns its own transaction and uses
 * the runner's run() path (precedent: 0035). The runner writes the ledger row
 * after run() returns; we also insert it inside our own transaction (carry-in
 * note 2) so a peer that observes the ledger sees it atomically.
 *
 * Peer-safety (N3): on entry we take BEGIN IMMEDIATE then re-check the ledger
 * for version 94. If a peer already applied it, we COMMIT and return without
 * rebuilding. A stale `task_end_transitions_new` table from a crashed earlier
 * attempt is dropped before CREATE. On any mid-body failure we ROLLBACK before
 * the finally block restores `PRAGMA foreign_keys = ON` (SQLite ignores the
 * pragma inside an open transaction).
 *
 * Not re-runnable by design (the runner applies each version once).
 *
 * Number 0094 (not 0091): 0090 is task_close_out_linked and 0091 is
 * task_specs_excluded on this branch; 0092 is reserved for the close-out
 * task and 0093 is task_specs_superseded_by (decisions.md row 47).
 * Re-check migrations/index.ts before renumbering.
 */
import type { SqliteDatabase } from '../sqlite-connection.service';

const VERSION = 94;

export function run(db: SqliteDatabase): void {
  // `db.pragma(...)`, not `exec('PRAGMA ...')`: the same call 0009 uses, which
  // the in-memory FakeSqliteDatabase used by the runner specs also supports.
  db.pragma('foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      const applied = db
        .prepare('SELECT 1 FROM schema_migrations WHERE version = ?')
        .get(VERSION);
      if (applied !== undefined) {
        db.exec('COMMIT');
        return;
      }

      // Leftover of a crashed earlier attempt (before the rename).
      db.exec('DROP TABLE IF EXISTS task_end_transitions_new');

      // 0072 columns verbatim, CHECK widened to include 'retired'.
      db.exec(`
CREATE TABLE task_end_transitions_new (
  transition_id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  episode INTEGER NOT NULL,
  from_status TEXT NULL,
  to_status TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('write', 'watcher', 'reindex', 'startup-reconcile', 'baseline')),
  seen_root TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  no_run_reason TEXT NULL CHECK (no_run_reason IS NULL OR no_run_reason IN ('baseline', 'hook-disabled', 'retired'))
);
`);

      db.exec(`
INSERT INTO task_end_transitions_new (
  transition_id, repo_id, task_id, episode, from_status, to_status,
  source, seen_root, observed_at, no_run_reason
)
SELECT
  transition_id, repo_id, task_id, episode, from_status, to_status,
  source, seen_root, observed_at, no_run_reason
FROM task_end_transitions;
`);

      db.exec('DROP TABLE task_end_transitions');
      db.exec('ALTER TABLE task_end_transitions_new RENAME TO task_end_transitions');
      db.exec(`
CREATE INDEX IF NOT EXISTS idx_task_end_transitions_task_episode
  ON task_end_transitions (repo_id, task_id, episode);
`);

      // No `foreign_key_check` here: open-time migrations must not run it
      // (sqlite-connection.service.spec D3). Every row is copied with its own
      // `transition_id`, so `task_end_runs` references stay valid; the spec
      // asserts an empty foreign_key_check after the rebuild.

      // Carry-in note 2: record the version and user_version atomically inside
      // the same transaction so a crash before runner bookkeeping cannot leave
      // the header behind the ledger. `db.exec(...)` matches FakeSqliteDatabase.
      db.prepare(
        // Same statement the runner's bookkeeping uses (migration-runner.ts);
        // the version was checked absent above inside this transaction.
        'INSERT OR REPLACE INTO schema_migrations(version, applied_at) VALUES (?, ?)',
      ).run(VERSION, Date.now());
      db.exec('PRAGMA user_version = 94');

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
}
