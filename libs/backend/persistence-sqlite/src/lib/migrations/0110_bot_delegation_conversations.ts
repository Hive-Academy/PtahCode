/**
 * 0110_bot_delegation_conversations (TASK_2026_2722, bots as lane targets).
 *
 * `bot_conversations` gets a `kind`: `direct` (one per bot and workspace, the
 * chat tab) or `delegation` (one per spawn, any number per bot and workspace).
 * A delegation row must carry its spawn (`spawn_id`) and the limits of its
 * caller (`caller_cap_json`); a direct row has neither.
 * `runtime_key` is null for the Claude SDK on the workspace provider.
 *
 * Why a table rebuild (run() path, not static sql): the 0105 table has
 * `UNIQUE (bot_id, workspace_key)`, which SQLite cannot drop. It becomes a
 * partial unique index over the direct rows. `bot_session_links` and `bot_runs`
 * reference the table with RESTRICT foreign keys, and `PRAGMA foreign_keys` is
 * ignored inside a transaction, so this migration owns its own transaction
 * (precedent: 0094). The references name `bot_conversations`, so they point at
 * the rebuilt table after the rename. The new link and run columns are nullable
 * and use ADD COLUMN.
 *
 * Peer-safety: after BEGIN IMMEDIATE the ledger is read again; a peer that
 * already applied version 110 makes this a no-op. A failure rolls everything
 * back before `foreign_keys` is switched on again. `CREATE INDEX` has no
 * `IF NOT EXISTS`: a conflicting object must fail the migration, not be kept.
 *
 * The foreign key check covers only the two tables that reference the rebuilt
 * one; the whole-file check stays out of the boot path
 * (sqlite-connection.service.spec D3). It runs before and after the rebuild,
 * and only a higher count rolls back: links or runs that had already lost their
 * conversation stay as they are and must not lock the user out of the app.
 *
 * SECURITY: SQL MUST stay static. No template interpolation.
 */
import type { SqliteDatabase } from '../sqlite-connection.service';

const VERSION = 110;

/** Links and runs that name a conversation which does not exist. */
function countOrphans(db: SqliteDatabase): number {
  const row = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM pragma_foreign_key_check('bot_session_links') WHERE parent = 'bot_conversations')
         + (SELECT COUNT(*) FROM pragma_foreign_key_check('bot_runs') WHERE parent = 'bot_conversations')
         AS orphans`,
    )
    .get() as { orphans: number } | undefined;
  return row?.orphans ?? 0;
}

export function run(db: SqliteDatabase): void {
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

      const orphansBefore = countOrphans(db);

      // 0105 columns and checks verbatim, plus the four new columns.
      db.exec(`
CREATE TABLE bot_conversations_new (
  id TEXT NOT NULL PRIMARY KEY CHECK (length(id) = 36),
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  workspace_root TEXT NOT NULL CHECK (length(trim(workspace_root)) > 0),
  workspace_key TEXT NOT NULL CHECK (length(trim(workspace_key)) > 0),
  kind TEXT NOT NULL DEFAULT 'direct' CHECK (kind IN ('direct', 'delegation')),
  spawn_id TEXT NULL UNIQUE CHECK (spawn_id IS NULL OR length(trim(spawn_id)) > 0),
  caller_cap_json TEXT NULL CHECK (caller_cap_json IS NULL OR json_valid(caller_cap_json)),
  runtime_key TEXT NULL CHECK (runtime_key IS NULL OR length(trim(runtime_key)) > 0),
  rollover_token TEXT NULL CHECK (rollover_token IS NULL OR length(trim(rollover_token)) > 0),
  rollover_started_at INTEGER NULL CHECK (rollover_started_at IS NULL OR rollover_started_at >= 0),
  rollover_owner_pid INTEGER NULL CHECK (rollover_owner_pid IS NULL OR rollover_owner_pid > 0),
  rollover_owner_started_at INTEGER NULL CHECK (rollover_owner_started_at IS NULL OR rollover_owner_started_at >= 0),
  last_rollover_failure TEXT NULL CHECK (last_rollover_failure IS NULL OR length(trim(last_rollover_failure)) > 0),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
  CHECK (
    (kind = 'direct' AND spawn_id IS NULL AND caller_cap_json IS NULL)
    OR (kind = 'delegation' AND spawn_id IS NOT NULL AND caller_cap_json IS NOT NULL)
  ),
  CHECK (
    (
      rollover_token IS NULL
      AND rollover_started_at IS NULL
      AND rollover_owner_pid IS NULL
      AND rollover_owner_started_at IS NULL
    )
    OR (
      rollover_token IS NOT NULL
      AND rollover_started_at IS NOT NULL
      AND rollover_owner_pid IS NOT NULL
      AND rollover_owner_started_at IS NOT NULL
    )
  )
);
`);

      db.exec(`
INSERT INTO bot_conversations_new (
  id, bot_id, workspace_root, workspace_key, kind,
  rollover_token, rollover_started_at, rollover_owner_pid, rollover_owner_started_at,
  last_rollover_failure, created_at, updated_at
)
SELECT
  id, bot_id, workspace_root, workspace_key, 'direct',
  rollover_token, rollover_started_at, rollover_owner_pid, rollover_owner_started_at,
  last_rollover_failure, created_at, updated_at
FROM bot_conversations;
`);

      db.exec('DROP TABLE bot_conversations');
      db.exec('ALTER TABLE bot_conversations_new RENAME TO bot_conversations');

      // The second index serves lookups and purges by bot over both kinds; the
      // old unique key did that before.
      db.exec(`
CREATE UNIQUE INDEX idx_bot_conversations_one_direct
  ON bot_conversations (bot_id, workspace_key)
  WHERE kind = 'direct';

CREATE INDEX idx_bot_conversations_bot_id
  ON bot_conversations (bot_id);

ALTER TABLE bot_session_links ADD COLUMN runtime_key TEXT NULL CHECK (runtime_key IS NULL OR length(trim(runtime_key)) > 0);
ALTER TABLE bot_session_links ADD COLUMN runtime_session_id TEXT NULL CHECK (runtime_session_id IS NULL OR length(trim(runtime_session_id)) > 0);

CREATE UNIQUE INDEX idx_bot_session_links_runtime_session
  ON bot_session_links (runtime_session_id)
  WHERE runtime_session_id IS NOT NULL;

ALTER TABLE bot_runs ADD COLUMN input_tokens INTEGER NULL CHECK (input_tokens IS NULL OR input_tokens >= 0);
ALTER TABLE bot_runs ADD COLUMN output_tokens INTEGER NULL CHECK (output_tokens IS NULL OR output_tokens >= 0);
ALTER TABLE bot_runs ADD COLUMN cost_usd REAL NULL CHECK (cost_usd IS NULL OR cost_usd >= 0);
ALTER TABLE bot_runs ADD COLUMN cost_source TEXT NULL CHECK (cost_source IS NULL OR cost_source IN ('reported', 'estimated'));
ALTER TABLE bot_runs ADD COLUMN runtime_handle TEXT NULL CHECK (runtime_handle IS NULL OR length(trim(runtime_handle)) > 0);
ALTER TABLE bot_runs ADD COLUMN result_text TEXT NULL;
ALTER TABLE bot_runs ADD COLUMN transcript_ref TEXT NULL CHECK (transcript_ref IS NULL OR length(trim(transcript_ref)) > 0);
`);

      if (countOrphans(db) > orphansBefore) {
        throw new Error(
          'bot_conversations rebuild left a link or run without its conversation',
        );
      }

      // Ledger and header in the same transaction, as in 0094. The header never
      // moves down when a higher version was applied first.
      db.prepare(
        'INSERT OR REPLACE INTO schema_migrations(version, applied_at) VALUES (?, ?)',
      ).run(VERSION, Date.now());
      const header = db.prepare('PRAGMA user_version').get() as
        { user_version: number } | undefined;
      if ((header?.user_version ?? 0) < VERSION) {
        db.exec('PRAGMA user_version = 110');
      }

      db.exec('COMMIT');
    } catch (err) {
      if (db.inTransaction) db.exec('ROLLBACK');
      throw err;
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
}
