const LINK_SELECT =
  "SELECT l.*, (SELECT s.id FROM bot_session_links s WHERE s.predecessor_link_id = l.id AND s.state <> 'failed') AS successor_id FROM bot_session_links l";

const RUN_SELECT =
  'SELECT r.*, l.sdk_session_id AS sdk_session_id FROM bot_runs r LEFT JOIN bot_session_links l ON l.id = r.link_id';

export const SQL_CONVERSATION_BY_ID =
  'SELECT * FROM bot_conversations WHERE id = ?';
export const SQL_DIRECT_CONVERSATION_BY_BOT_KEY =
  "SELECT * FROM bot_conversations WHERE bot_id = ? AND workspace_key = ? AND kind = 'direct'";
export const SQL_CONVERSATION_BY_SPAWN =
  'SELECT * FROM bot_conversations WHERE spawn_id = ?';
export const SQL_ACTIVE_ROLLOVERS =
  'SELECT * FROM bot_conversations WHERE rollover_token IS NOT NULL ORDER BY rollover_started_at ASC';
export const SQL_INSERT_CONVERSATION = `INSERT INTO bot_conversations (
  id, bot_id, workspace_root, workspace_key,
  rollover_token, rollover_started_at, rollover_owner_pid, rollover_owner_started_at,
  last_rollover_failure, created_at, updated_at
) VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?)`;
export const SQL_INSERT_DELEGATION_CONVERSATION = `INSERT INTO bot_conversations (
  id, bot_id, workspace_root, workspace_key, kind, spawn_id, caller_cap_json, created_at, updated_at
) VALUES (?, ?, ?, ?, 'delegation', ?, ?, ?, ?)`;
export const SQL_SET_CALLER_CAP =
  "UPDATE bot_conversations SET caller_cap_json = ?, updated_at = ? WHERE id = ? AND kind = 'delegation'";
export const SQL_TOUCH_CONVERSATION =
  'UPDATE bot_conversations SET updated_at = ? WHERE id = ?';

export const SQL_LINK_BY_STATE = `${LINK_SELECT} WHERE l.conversation_id = ? AND l.state = ?`;
export const SQL_LINK_BY_ID = `${LINK_SELECT} WHERE l.id = ?`;
export const SQL_LINK_BY_TAB = `${LINK_SELECT} WHERE l.tab_id = ?`;
export const SQL_LINK_BY_SESSION_OR_TAB = `${LINK_SELECT} WHERE l.sdk_session_id = ? OR l.tab_id = ? ORDER BY (l.sdk_session_id = ?) DESC LIMIT 1`;
export const SQL_LINKS_BY_CONVERSATION = `${LINK_SELECT} WHERE l.conversation_id = ? ORDER BY l.ordinal ASC`;
export const SQL_NEXT_LINK_ORDINAL =
  'SELECT COALESCE(MAX(ordinal), 0) + 1 AS next_ordinal FROM bot_session_links WHERE conversation_id = ?';
export const SQL_INSERT_ACTIVE_LINK = `INSERT INTO bot_session_links (
  id, conversation_id, ordinal, tab_id, sdk_session_id, state, predecessor_link_id, handoff_summary, failure, created_at, ended_at
) VALUES (?, ?, ?, ?, NULL, 'active', NULL, NULL, NULL, ?, NULL)`;
export const SQL_INSERT_CANDIDATE_LINK = `INSERT INTO bot_session_links (
  id, conversation_id, ordinal, tab_id, sdk_session_id, state, predecessor_link_id, handoff_summary, failure, created_at, ended_at
) VALUES (?, ?, ?, ?, NULL, 'candidate', ?, ?, NULL, ?, NULL)`;
export const SQL_DUPLICATE_SDK_SESSION =
  'SELECT id FROM bot_session_links WHERE sdk_session_id = ? AND id <> ?';
export const SQL_BIND_LINK_SESSION =
  'UPDATE bot_session_links SET sdk_session_id = ? WHERE id = ? AND sdk_session_id IS NULL';

export const SQL_RUN_BY_ID = `${RUN_SELECT} WHERE r.id = ?`;
export const SQL_RUN_BY_CLIENT_MSG = `${RUN_SELECT} WHERE r.conversation_id = ? AND r.client_message_id = ?`;
export const SQL_RUN_BY_ID_AND_CONV = `${RUN_SELECT} WHERE r.id = ? AND r.conversation_id = ?`;
const STEER_PRIORITY_ORDER =
  "CASE WHEN r.steers_run_id IS NOT NULL AND EXISTS (SELECT 1 FROM bot_runs target WHERE target.id = r.steers_run_id AND target.state IN ('starting', 'running', 'steered', 'interrupted')) THEN 0 ELSE 1 END, r.sequence ASC";

export const SQL_NEXT_QUEUED_RUN = `${RUN_SELECT} WHERE r.conversation_id = ? AND r.state = 'queued' AND r.steer_pending = 0 ORDER BY ${STEER_PRIORITY_ORDER} LIMIT 1`;
export const SQL_QUEUED_RUNS = `${RUN_SELECT} WHERE r.conversation_id = ? AND r.state = 'queued' ORDER BY ${STEER_PRIORITY_ORDER}`;
export const SQL_QUEUED_RUNS_FIFO = `${RUN_SELECT} WHERE r.conversation_id = ? AND r.state = 'queued' ORDER BY r.sequence ASC`;
export const SQL_PENDING_STEER_RUNS = `${RUN_SELECT} WHERE r.state = 'queued' AND r.steer_pending = 1 ORDER BY r.sequence ASC`;
export const SQL_ACTIVE_RUN_FOR_CONV = `${RUN_SELECT} WHERE r.conversation_id = ? AND r.state IN ('starting', 'running') LIMIT 1`;
export const SQL_LIST_RUNS = `${RUN_SELECT} WHERE r.conversation_id = ? ORDER BY r.sequence DESC LIMIT ?`;
export const SQL_LIST_RUNS_CURSOR = `${RUN_SELECT} WHERE r.conversation_id = ? AND r.sequence < ? ORDER BY r.sequence DESC LIMIT ?`;
export const SQL_LIST_RUNS_BY_LINK = `${RUN_SELECT} WHERE r.conversation_id = ? AND r.link_id = ? ORDER BY r.sequence DESC LIMIT ?`;
export const SQL_LIST_RUNS_BY_LINK_CURSOR = `${RUN_SELECT} WHERE r.conversation_id = ? AND r.link_id = ? AND r.sequence < ? ORDER BY r.sequence DESC LIMIT ?`;
export const SQL_ACTIVE_OR_LATEST_BY_LINK = `${RUN_SELECT} WHERE r.link_id = ? ORDER BY CASE WHEN r.state IN ('starting', 'running') THEN 0 ELSE 1 END, r.sequence DESC LIMIT 1`;
export const SQL_UNSETTLED_RUNS = `${RUN_SELECT} WHERE r.state IN ('starting', 'running') ORDER BY r.queued_at ASC, r.sequence ASC`;

export const SQL_NEXT_RUN_SEQ =
  'SELECT COALESCE(MAX(sequence), 0) + 1 AS next_seq FROM bot_runs WHERE conversation_id = ?';
export const SQL_INSERT_RUN = `INSERT INTO bot_runs (
  id, conversation_id, link_id, bot_id, bot_revision, bot_name, sequence, kind, trigger, source, channel, state, prompt, client_message_id, steers_run_id, steer_pending, resolved_config_json, host_pid, host_started_at, error_code, queued_at, started_at, ended_at
) VALUES (?, ?, NULL, ?, NULL, ?, ?, ?, 'manual', ?, ?, 'queued', ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, NULL, NULL)`;
export const SQL_INSERT_RUN_ATTACHMENT =
  'INSERT INTO bot_run_attachments (run_id, kind, ordinal, path, mime, bytes) VALUES (?, ?, ?, ?, ?, ?)';
export const SQL_RUN_ATTACHMENTS =
  'SELECT kind, ordinal, path, mime, bytes FROM bot_run_attachments WHERE run_id = ? ORDER BY kind ASC, ordinal ASC';
export const SQL_INSERT_ROLLOVER_RUN = `INSERT INTO bot_runs (
  id, conversation_id, link_id, bot_id, bot_revision, bot_name, sequence, kind, trigger, source, state, prompt, client_message_id, steers_run_id, steer_pending, resolved_config_json, host_pid, host_started_at, error_code, queued_at, started_at, ended_at
) VALUES (?, ?, ?, ?, ?, ?, ?, 'rollover', 'manual', 'internal', 'starting', ?, ?, NULL, 0, ?, ?, ?, NULL, ?, ?, NULL)`;
export const SQL_CLAIM_RUN = `UPDATE bot_runs
  SET state = 'starting', link_id = ?, bot_revision = ?, bot_name = ?, resolved_config_json = ?, host_pid = ?, host_started_at = ?, started_at = ?
  WHERE id = ? AND state = 'queued' AND steer_pending = 0`;
export const SQL_MARK_RUNNING =
  "UPDATE bot_runs SET state = 'running' WHERE id = ? AND state = 'starting'";
export const SQL_SETTLE_RUN =
  "UPDATE bot_runs SET state = ?, error_code = ?, ended_at = ? WHERE id = ? AND state IN ('starting', 'running')";
export const SQL_SETTLE_RUN_CLEAR_STARTED =
  "UPDATE bot_runs SET state = 'stopped', error_code = ?, started_at = NULL, ended_at = ? WHERE id = ? AND state = 'starting'";
export const SQL_RECORD_RUN_USAGE =
  'UPDATE bot_runs SET input_tokens = ?, output_tokens = ?, cost_usd = ?, cost_source = ? WHERE id = ?';
export const SQL_RECORD_RUN_RESULT =
  'UPDATE bot_runs SET result_text = ?, transcript_ref = ? WHERE id = ?';
export const SQL_FAIL_QUEUED_RUN =
  "UPDATE bot_runs SET state = 'failed', steer_pending = 0, error_code = ?, ended_at = ? WHERE id = ? AND state = 'queued'";
export const SQL_CANCEL_QUEUED =
  "UPDATE bot_runs SET state = 'cancelled', steer_pending = 0, ended_at = ? WHERE conversation_id = ? AND state = 'queued'";
export const SQL_WITHDRAW_QUEUED_RUN =
  "UPDATE bot_runs SET state = 'cancelled', ended_at = ? WHERE id = ? AND conversation_id = ? AND state = 'queued' AND steer_pending = 0";
export const SQL_RESERVE_QUEUED_STEER =
  "UPDATE bot_runs SET steers_run_id = ?, steer_pending = 1 WHERE id = ? AND conversation_id = ? AND state = 'queued' AND steer_pending = 0";
export const SQL_REVERT_STEER_RESERVATION =
  "UPDATE bot_runs SET steers_run_id = NULL, steer_pending = 0 WHERE id = ? AND state = 'queued' AND steer_pending = 1";
export const SQL_RELEASE_STEER_PENDING =
  'UPDATE bot_runs SET steer_pending = 0 WHERE id = ? AND steer_pending = 1';
export const SQL_RELEASE_STEERS_FOR_TARGET =
  "UPDATE bot_runs SET steer_pending = 0 WHERE steers_run_id = ? AND state = 'queued' AND steer_pending = 1";

export const SQL_BEGIN_ROLLOVER =
  'UPDATE bot_conversations SET rollover_token = ?, rollover_started_at = ?, rollover_owner_pid = ?, rollover_owner_started_at = ?, last_rollover_failure = NULL, updated_at = ? WHERE id = ? AND rollover_token IS NULL';
export const SQL_RETIRE_ACTIVE_LINK =
  "UPDATE bot_session_links SET state = 'superseded', ended_at = ? WHERE id = ? AND state = 'active'";
export const SQL_PROMOTE_CANDIDATE_LINK =
  "UPDATE bot_session_links SET state = 'active' WHERE id = ? AND state = 'candidate'";
export const SQL_COMMIT_ROLLOVER_CONV =
  'UPDATE bot_conversations SET rollover_token = NULL, rollover_started_at = NULL, rollover_owner_pid = NULL, rollover_owner_started_at = NULL, last_rollover_failure = NULL, updated_at = ? WHERE id = ? AND rollover_token = ?';
export const SQL_FAIL_CANDIDATE_LINK =
  "UPDATE bot_session_links SET state = 'failed', failure = ?, ended_at = ? WHERE id = ? AND state = 'candidate'";
export const SQL_FAIL_ROLLOVER_CONV =
  'UPDATE bot_conversations SET rollover_token = NULL, rollover_started_at = NULL, rollover_owner_pid = NULL, rollover_owner_started_at = NULL, last_rollover_failure = ?, updated_at = ? WHERE id = ? AND rollover_token = ?';

export const SQL_LIVE_BOT_CLAIM_STATE =
  'SELECT revision, enabled, archived_at, deleted_at FROM bots WHERE id = ?';
export const SQL_LIVE_BOT_NAME =
  'SELECT name, deleted_at FROM bots WHERE id = ?';
export const SQL_BOT_DELETED_AT = 'SELECT deleted_at FROM bots WHERE id = ?';
export const SQL_RUN_CONVERSATION_ID =
  'SELECT conversation_id FROM bot_runs WHERE id = ?';
export const SQL_ACTIVE_RUN_ID =
  "SELECT id FROM bot_runs WHERE conversation_id = ? AND state IN ('starting', 'running') LIMIT 1";
export const SQL_QUEUED_RUN_ID =
  "SELECT id FROM bot_runs WHERE conversation_id = ? AND state = 'queued' LIMIT 1";

export const SQL_COUNT_RUNS_FOR_BOT =
  "SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN state IN ('starting', 'running') THEN 1 ELSE 0 END), 0) AS active FROM bot_runs WHERE bot_id = ?";
export const SQL_COUNT_DELEGATION_RUNS = `SELECT COUNT(*) AS delegation_runs
  FROM bot_conversations c JOIN bot_runs r ON r.conversation_id = c.id
  WHERE c.kind = 'delegation' AND r.state IN ('queued', 'starting', 'running')
    AND (? IS NULL OR c.bot_id = ?)
    AND (? IS NULL OR json_extract(c.caller_cap_json, '$.callerSessionId') = ?)`;
export const SQL_ORPHANED_DELEGATION_QUEUES = `SELECT c.id
  FROM bot_conversations c
  WHERE c.kind = 'delegation'
    AND EXISTS (SELECT 1 FROM bot_runs r WHERE r.conversation_id = c.id AND r.state = 'queued')
    AND NOT EXISTS (SELECT 1 FROM bot_runs r WHERE r.conversation_id = c.id AND r.state IN ('starting', 'running'))
  ORDER BY c.created_at ASC`;
export const SQL_COUNT_ROLLOVERS_FOR_BOT =
  'SELECT COUNT(*) AS rolling_over FROM bot_conversations WHERE bot_id = ? AND rollover_token IS NOT NULL';
export const SQL_ACTIVE_RUN_FOR_BOT =
  "SELECT id FROM bot_runs WHERE bot_id = ? AND state IN ('starting', 'running') LIMIT 1";
export const SQL_ACTIVE_ROLLOVER_FOR_BOT =
  'SELECT id FROM bot_conversations WHERE bot_id = ? AND rollover_token IS NOT NULL LIMIT 1';
export const SQL_CLEAR_STEERS_FOR_BOT =
  'UPDATE bot_runs SET steers_run_id = NULL, steer_pending = 0 WHERE bot_id = ? AND (steers_run_id IS NOT NULL OR steer_pending <> 0)';
export const SQL_DELETE_ATTACHMENTS_FOR_BOT =
  'DELETE FROM bot_run_attachments WHERE run_id IN (SELECT id FROM bot_runs WHERE bot_id = ?)';
export const SQL_DELETE_RUNS_FOR_BOT = 'DELETE FROM bot_runs WHERE bot_id = ?';
export const SQL_CLEAR_LINK_PREDECESSORS_FOR_BOT =
  'UPDATE bot_session_links SET predecessor_link_id = NULL WHERE predecessor_link_id IS NOT NULL AND conversation_id IN (SELECT id FROM bot_conversations WHERE bot_id = ?)';
export const SQL_DELETE_LINKS_FOR_BOT =
  'DELETE FROM bot_session_links WHERE conversation_id IN (SELECT id FROM bot_conversations WHERE bot_id = ?)';
export const SQL_DELETE_CONVERSATIONS_FOR_BOT =
  'DELETE FROM bot_conversations WHERE bot_id = ?';
