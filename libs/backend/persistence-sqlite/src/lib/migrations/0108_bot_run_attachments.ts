// Migration 0108 — channel and attachments of bot runs (bots in the main chat).
//
// `bot_runs.channel` records where a bot message came from: a bot tab, the
// voice stage, the CLI, and later the phone (`remote`) and delegated lanes
// (`lane`). The caller sets it. Rows written before this migration keep NULL.
// BARE `ALTER`, as in 0062: the runner applies each version exactly once and
// owns BEGIN/COMMIT/ROLLBACK.
//
// `bot_run_attachments` keeps the files and inline images of a queued bot
// message until the host accepts the turn. The bounds are those of a queued
// chat turn (`CHAT_TURN_ATTACHMENT_LIMITS` in the shared chat RPC types):
// at most 64 file paths of 1-4096 characters, at most 16 images whose base64
// text (`bytes`, kept as given) is 1-20971520 characters and whose media type
// is 1-128 characters. `ordinal` orders the rows of one kind.
//
// Life of a row:
// - written with its run while the run is `queued` (the insert trigger
//   refuses any other state);
// - kept while the run is `queued` (also as a steer reservation) or
//   `starting` (claimed, being handed to the host);
// - deleted by `bot_run_attachments_release` in the same statement that moves
//   the run to `running` (the host accepted the turn) or to any end state
//   (withdrawn, cancelled, failed, stopped, steered, interrupted, completed);
// - deleted before its run on purge: the RESTRICT foreign key enforces it.
//
// SECURITY: SQL MUST stay static. No template interpolation
// (ESLint no-template-curly-in-migration / Semgrep sql-injection-in-migration).
export const sql = `
ALTER TABLE bot_runs ADD COLUMN channel TEXT CHECK (channel IS NULL OR channel IN ('tab', 'voice', 'remote', 'cli', 'lane'));

CREATE TABLE IF NOT EXISTS bot_run_attachments (
  run_id TEXT NOT NULL REFERENCES bot_runs(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('file', 'image')),
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  path TEXT NULL,
  mime TEXT NULL,
  bytes TEXT NULL,
  PRIMARY KEY (run_id, kind, ordinal),
  CHECK (
    (
      kind = 'file'
      AND ordinal < 64
      AND typeof(path) = 'text'
      AND length(path) BETWEEN 1 AND 4096
      AND mime IS NULL
      AND bytes IS NULL
    )
    OR (
      kind = 'image'
      AND ordinal < 16
      AND path IS NULL
      AND typeof(mime) = 'text'
      AND length(mime) BETWEEN 1 AND 128
      AND typeof(bytes) = 'text'
      AND length(bytes) BETWEEN 1 AND 20971520
    )
  )
);

CREATE TRIGGER IF NOT EXISTS bot_run_attachments_queued_only
BEFORE INSERT ON bot_run_attachments
WHEN (SELECT state FROM bot_runs WHERE id = NEW.run_id) IS NOT 'queued'
BEGIN
  SELECT RAISE(ABORT, 'bot run attachments need a queued run');
END;

CREATE TRIGGER IF NOT EXISTS bot_run_attachments_release
AFTER UPDATE OF state ON bot_runs
WHEN NEW.state NOT IN ('queued', 'starting')
BEGIN
  DELETE FROM bot_run_attachments WHERE run_id = NEW.id;
END;
`;
