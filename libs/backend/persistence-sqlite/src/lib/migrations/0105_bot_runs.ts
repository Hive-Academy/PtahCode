// Migration 0105 — bots phase 2b (TASK_2026_2642_0d0c): bot conversations,
// linked session chains, and immutable run history.
// bot_conversations scopes one resumable conversation per (bot_id, workspace_key),
// holding the active rollover token when a manual rollover is in flight.
// bot_session_links tracks the ordered chain of session tabs/SDK sessions per
// conversation, with partial unique indexes enforcing at most one active link,
// one candidate link, and one non-failed successor per predecessor.
// bot_runs records every manual message/rollover run, requiring an immutable
// (bot_id, bot_revision, resolved_config_json) reference once claimed and
// permitting at most one starting/running run per conversation.
// SECURITY: SQL MUST stay static. No template interpolation.
export const sql = `
CREATE TABLE IF NOT EXISTS bot_conversations (
  id TEXT NOT NULL PRIMARY KEY CHECK (length(id) = 36),
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  workspace_root TEXT NOT NULL CHECK (length(trim(workspace_root)) > 0),
  workspace_key TEXT NOT NULL CHECK (length(trim(workspace_key)) > 0),
  rollover_token TEXT NULL CHECK (rollover_token IS NULL OR length(trim(rollover_token)) > 0),
  rollover_started_at INTEGER NULL CHECK (rollover_started_at IS NULL OR rollover_started_at >= 0),
  rollover_owner_pid INTEGER NULL CHECK (rollover_owner_pid IS NULL OR rollover_owner_pid > 0),
  rollover_owner_started_at INTEGER NULL CHECK (rollover_owner_started_at IS NULL OR rollover_owner_started_at >= 0),
  last_rollover_failure TEXT NULL CHECK (last_rollover_failure IS NULL OR length(trim(last_rollover_failure)) > 0),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
  UNIQUE (bot_id, workspace_key),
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

CREATE TABLE IF NOT EXISTS bot_session_links (
  id TEXT NOT NULL PRIMARY KEY CHECK (length(id) = 36),
  conversation_id TEXT NOT NULL REFERENCES bot_conversations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  tab_id TEXT NOT NULL UNIQUE CHECK (length(trim(tab_id)) > 0),
  sdk_session_id TEXT NULL UNIQUE CHECK (sdk_session_id IS NULL OR length(trim(sdk_session_id)) > 0),
  state TEXT NOT NULL CHECK (state IN ('candidate', 'active', 'superseded', 'failed')),
  predecessor_link_id TEXT NULL REFERENCES bot_session_links(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  handoff_summary TEXT NULL,
  failure TEXT NULL CHECK (failure IS NULL OR length(trim(failure)) > 0),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  ended_at INTEGER NULL CHECK (ended_at IS NULL OR ended_at >= 0),
  UNIQUE (conversation_id, ordinal),
  CHECK (predecessor_link_id IS NULL OR predecessor_link_id <> id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_session_links_one_active
  ON bot_session_links (conversation_id)
  WHERE state = 'active';

CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_session_links_one_candidate
  ON bot_session_links (conversation_id)
  WHERE state = 'candidate';

CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_session_links_one_successor
  ON bot_session_links (predecessor_link_id)
  WHERE predecessor_link_id IS NOT NULL AND state <> 'failed';

CREATE TABLE IF NOT EXISTS bot_runs (
  id TEXT NOT NULL PRIMARY KEY CHECK (length(id) = 36),
  conversation_id TEXT NOT NULL REFERENCES bot_conversations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  link_id TEXT NULL REFERENCES bot_session_links(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  bot_revision INTEGER NULL CHECK (bot_revision IS NULL OR bot_revision > 0),
  bot_name TEXT NOT NULL CHECK (length(trim(bot_name)) > 0),
  sequence INTEGER NOT NULL CHECK (sequence >= 0),
  kind TEXT NOT NULL CHECK (kind IN ('message', 'rollover')),
  trigger TEXT NOT NULL DEFAULT 'manual' CHECK (trigger = 'manual'),
  source TEXT NOT NULL CHECK (source IN ('ui', 'cli', 'internal')),
  state TEXT NOT NULL CHECK (
    state IN (
      'queued',
      'starting',
      'running',
      'completed',
      'failed',
      'stopped',
      'steered',
      'interrupted',
      'cancelled'
    )
  ),
  prompt TEXT NOT NULL CHECK (length(prompt) <= 100000),
  client_message_id TEXT NOT NULL CHECK (length(trim(client_message_id)) > 0),
  steers_run_id TEXT NULL REFERENCES bot_runs(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  steer_pending INTEGER NOT NULL DEFAULT 0 CHECK (steer_pending IN (0, 1)),
  resolved_config_json TEXT NULL,
  host_pid INTEGER NULL CHECK (host_pid IS NULL OR host_pid > 0),
  host_started_at INTEGER NULL CHECK (host_started_at IS NULL OR host_started_at >= 0),
  error_code TEXT NULL CHECK (error_code IS NULL OR length(trim(error_code)) > 0),
  queued_at INTEGER NOT NULL CHECK (queued_at >= 0),
  started_at INTEGER NULL CHECK (started_at IS NULL OR started_at >= 0),
  ended_at INTEGER NULL CHECK (ended_at IS NULL OR ended_at >= 0),
  FOREIGN KEY (bot_id, bot_revision) REFERENCES bot_revisions(bot_id, revision) ON DELETE RESTRICT ON UPDATE RESTRICT,
  UNIQUE (conversation_id, sequence),
  UNIQUE (conversation_id, client_message_id),
  CHECK (steers_run_id IS NULL OR steers_run_id <> id),
  CHECK (
    state IN ('queued', 'cancelled')
    OR (bot_revision IS NOT NULL AND resolved_config_json IS NOT NULL)
    OR (
      state = 'failed'
      AND bot_revision IS NULL
      AND resolved_config_json IS NULL
      AND error_code IS NOT NULL
      AND started_at IS NULL
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_runs_one_active
  ON bot_runs (conversation_id)
  WHERE state IN ('starting', 'running');

CREATE INDEX IF NOT EXISTS idx_bot_runs_bot_id
  ON bot_runs (bot_id);

CREATE INDEX IF NOT EXISTS idx_bot_runs_unsettled
  ON bot_runs (state)
  WHERE state IN ('starting', 'running');

CREATE INDEX IF NOT EXISTS idx_bot_runs_link
  ON bot_runs (link_id, sequence)
  WHERE link_id IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS bot_runs_reference_immutable
BEFORE UPDATE OF bot_id, bot_revision, bot_name, resolved_config_json ON bot_runs
WHEN NEW.bot_id IS NOT OLD.bot_id
  OR ((OLD.bot_revision IS NOT NULL OR OLD.state <> 'queued' OR NEW.state <> 'starting') AND NEW.bot_revision IS NOT OLD.bot_revision)
  OR ((OLD.bot_revision IS NOT NULL OR OLD.state <> 'queued' OR NEW.state <> 'starting') AND NEW.bot_name IS NOT OLD.bot_name)
  OR ((OLD.resolved_config_json IS NOT NULL OR OLD.state <> 'queued' OR NEW.state <> 'starting') AND NEW.resolved_config_json IS NOT OLD.resolved_config_json)
BEGIN
  SELECT RAISE(ABORT, 'bot_runs reference is immutable once set');
END;
`;
