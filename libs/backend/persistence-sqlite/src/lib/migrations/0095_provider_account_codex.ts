// Migration 0095 — Codex ambient routes, remembered picks and run evidence.
// Canonical paths identify home directories. Identity hashes are digests.
// The credential revision in run evidence is a snapshot from run start.
// The coordination database owns live revisions, reservations and leases.
// Text enums and opaque IDs are validated at the write boundary, as in 0058.
// The runner owns transactions. Every statement is idempotent.
// SECURITY: SQL MUST stay static. No template interpolation.
export const sql = `
CREATE TABLE IF NOT EXISTS provider_account_ambient_routes (
  route_fingerprint TEXT NOT NULL PRIMARY KEY,
  canonical_path TEXT NOT NULL,
  registered_provider TEXT NOT NULL,
  label TEXT NOT NULL,
  label_revision INTEGER NOT NULL DEFAULT 0 CHECK (label_revision >= 0),
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_account_last_picks (
  workspace_root TEXT NOT NULL,
  provider TEXT NOT NULL,
  scope TEXT NOT NULL,
  account_ref TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_root, provider, scope)
);

CREATE TABLE IF NOT EXISTS provider_account_codex_run_evidence (
  run_id TEXT NOT NULL PRIMARY KEY,
  canonical_path TEXT NOT NULL,
  route_fingerprint TEXT NOT NULL,
  provider TEXT NOT NULL,
  profile_id TEXT,
  credential_kind TEXT NOT NULL,
  identity_hash TEXT,
  credential_revision INTEGER NOT NULL CHECK (credential_revision >= 0),
  label_at_start TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_provider_account_codex_run_evidence_profile
  ON provider_account_codex_run_evidence (profile_id);
`;
