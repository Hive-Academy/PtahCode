// Migration 0107 — bots phase 4: agent bot drafts that wait for the user's review.
// SECURITY: SQL MUST stay static. No template interpolation.
export const sql = `
CREATE TABLE IF NOT EXISTS bot_drafts (
  draft_id TEXT NOT NULL PRIMARY KEY,
  session_id TEXT NOT NULL,
  root_session_id TEXT NOT NULL,
  session_kind TEXT NOT NULL CHECK (session_kind IN ('top-level', 'child')),
  session_title TEXT NULL,
  workspace_root TEXT NULL,
  surface TEXT NOT NULL CHECK (surface IN ('chat', 'team-builder', 'designer')),
  operation TEXT NOT NULL CHECK (operation IN ('create', 'update')),
  target_bot_id TEXT NULL,
  base_revision INTEGER NULL,
  status TEXT NOT NULL CHECK (
    status IN (
      'pending-review',
      'accepting',
      'created',
      'updated',
      'rejected',
      'expired',
      'superseded'
    )
  ),
  draft_revision INTEGER NOT NULL CHECK (draft_revision > 0),
  client_key TEXT NULL,
  normalized_name TEXT NOT NULL,
  proposed_json TEXT NOT NULL,
  proposed_hash TEXT NOT NULL,
  rationale TEXT NULL,
  hints_json TEXT NOT NULL,
  suggested_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  absolute_expires_at INTEGER NOT NULL,
  superseded_by TEXT NULL,
  accept_claim TEXT NULL,
  accept_claimed_at INTEGER NULL,
  result_json TEXT NULL,
  edited_by_user INTEGER NOT NULL CHECK (edited_by_user IN (0, 1)),
  final_name TEXT NULL
);

CREATE INDEX IF NOT EXISTS idx_bot_drafts_session_status
  ON bot_drafts (session_id, status);

CREATE INDEX IF NOT EXISTS idx_bot_drafts_root_status
  ON bot_drafts (root_session_id, status);

CREATE INDEX IF NOT EXISTS idx_bot_drafts_status_expires
  ON bot_drafts (status, expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_drafts_session_client_key
  ON bot_drafts (session_id, client_key)
  WHERE client_key IS NOT NULL;
`;
