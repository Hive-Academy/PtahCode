import type { Migration } from '../migrations';
import { rewriteLedgerWorkspaceKeys } from './ledger-workspace-key-rewrite';

// Migrations for sessions.sqlite only. Its ledger is separate from
// ptah.sqlite's, so versions start at 1 again.
//
// sessions: one row per session for every project and host. workspace_key is
// normalizeWorkspaceRoot(workspace_path), NULL for a projectless session; the
// session list matches on it exactly. ledger_workspace_key (S0009) is
// ledgerWorkspaceKey(workspace_path), the key the usage tables store and join on.
// summary_json is the lean listing entry, detail_json the full record without
// bulk agent output (that lives in per-session files).
//
// session_migration_sources: one row per legacy workspace store copied in, so
// the copy-forward migration can be run again safely and leaves a receipt.
//
// SECURITY: SQL MUST stay static. No template interpolation.
const S0001_SESSIONS = `
CREATE TABLE IF NOT EXISTS sessions (
  session_id     TEXT    PRIMARY KEY,
  workspace_key  TEXT,
  workspace_path TEXT,
  host           TEXT    NOT NULL,
  name           TEXT    NOT NULL,
  created_at     INTEGER NOT NULL,
  last_active_at INTEGER NOT NULL,
  is_child       INTEGER NOT NULL DEFAULT 0,
  summary_json   TEXT    NOT NULL,
  detail_json    TEXT    NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_host_workspace
  ON sessions (host, workspace_key, last_active_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_host_recent
  ON sessions (host, last_active_at DESC);

CREATE TABLE IF NOT EXISTS session_migration_sources (
  host               TEXT    NOT NULL,
  source_path        TEXT    NOT NULL,
  source_fingerprint TEXT    NOT NULL,
  sessions_copied    INTEGER NOT NULL,
  migrated_at        INTEGER NOT NULL,
  PRIMARY KEY (host, source_path, source_fingerprint)
);
`;

const S0002_SESSION_STATS = `
CREATE TABLE session_usage_turns (
  session_id TEXT NOT NULL,
  producer TEXT NOT NULL,
  run_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  event_key TEXT NOT NULL,
  occurred_at_ms INTEGER NOT NULL,
  provider_id TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  known_cost_micro_usd INTEGER,
  cost_authority TEXT NOT NULL,
  source TEXT NOT NULL,
  pricing_version TEXT,
  revision INTEGER NOT NULL,
  workspace_key TEXT,
  host TEXT,
  PRIMARY KEY (session_id, producer, event_key, model_id)
);
CREATE INDEX idx_session_usage_turns_time ON session_usage_turns (occurred_at_ms, provider_id, model_id);
CREATE INDEX idx_session_usage_turns_session_time ON session_usage_turns (session_id, occurred_at_ms);
CREATE INDEX idx_session_usage_workspace_time ON session_usage_turns (workspace_key, occurred_at_ms);
CREATE INDEX idx_sessions_workspace_key ON sessions (workspace_key, session_id);
CREATE TABLE session_stats (
  session_id TEXT PRIMARY KEY,
  host TEXT NOT NULL,
  workspace_key TEXT,
  provider_id TEXT NOT NULL,
  started_at_ms INTEGER NOT NULL,
  last_usage_at_ms INTEGER NOT NULL,
  finalized_at_ms INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  known_cost_micro_usd INTEGER,
  has_unpriced INTEGER NOT NULL,
  source TEXT NOT NULL,
  pricing_version TEXT,
  revision INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE INDEX idx_session_stats_workspace_time ON session_stats (workspace_key, last_usage_at_ms);
CREATE TABLE session_usage_coverage (
  workspace_key TEXT PRIMARY KEY,
  first_captured_at_ms INTEGER NOT NULL,
  last_captured_at_ms INTEGER NOT NULL
);
`;

const S0003_SESSION_FINALIZATION = `
ALTER TABLE session_stats ADD COLUMN finalize_revision INTEGER;
ALTER TABLE session_stats ADD COLUMN finalize_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE session_stats ADD COLUMN finalize_retry_at_ms INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_session_stats_finalization ON session_stats (status, finalize_retry_at_ms, last_usage_at_ms);
`;

// host_run_leases: one heartbeat per running host process (Electron or CLI),
// beside the session records it vouches for, so every host sharing this file
// can tell a live writer of a `running` CLI reference from a dead one.
const S0004_HOST_RUN_LEASES = `
CREATE TABLE IF NOT EXISTS host_run_leases (
  host_run_id  TEXT    PRIMARY KEY,
  pid          INTEGER NOT NULL,
  heartbeat_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_host_run_leases_heartbeat
  ON host_run_leases (heartbeat_at);
`;

const S0005_USAGE_DIMENSIONS = `
ALTER TABLE session_usage_turns ADD COLUMN phase_kind TEXT;
ALTER TABLE session_usage_turns ADD COLUMN executor_type TEXT;
`;

const S0006_USAGE_COVERAGE = `
CREATE TABLE session_usage_turns_new (
  session_id TEXT NOT NULL, producer TEXT NOT NULL, run_id TEXT NOT NULL,
  native_thread_id TEXT, turn_id TEXT NOT NULL, model_id TEXT NOT NULL,
  event_key TEXT NOT NULL, occurred_at_ms INTEGER NOT NULL, provider_id TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER,
  cache_write_tokens INTEGER, known_cost_micro_usd INTEGER,
  cost_authority TEXT NOT NULL, source TEXT NOT NULL, pricing_version TEXT,
  revision INTEGER NOT NULL, workspace_key TEXT, host TEXT,
  phase_kind TEXT, executor_type TEXT, repository_id TEXT, worktree_path TEXT, missing_reason TEXT,
  billable INTEGER NOT NULL DEFAULT 1 CHECK (billable IN (0,1)),
  coverage_start_ms INTEGER, coverage_end_ms INTEGER,
  PRIMARY KEY (session_id,event_key,model_id)
);
INSERT OR IGNORE INTO session_usage_turns_new
 (session_id,producer,run_id,turn_id,model_id,event_key,occurred_at_ms,provider_id,
  input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,known_cost_micro_usd,
  cost_authority,source,pricing_version,revision,workspace_key,host,phase_kind,executor_type)
 SELECT t.session_id,t.producer,t.run_id,t.turn_id,t.model_id,t.event_key,t.occurred_at_ms,t.provider_id,
   t.input_tokens,t.output_tokens,t.cache_read_tokens,t.cache_write_tokens,t.known_cost_micro_usd,
   t.cost_authority,t.source,t.pricing_version,t.revision,t.workspace_key,t.host,t.phase_kind,t.executor_type
 FROM session_usage_turns AS t
 WHERE t.producer = (SELECT owner.producer FROM session_usage_turns AS owner
   WHERE owner.session_id = t.session_id AND owner.event_key = t.event_key
   ORDER BY CASE owner.producer WHEN 'sdk-owner' THEN 0 WHEN 'codex-checkpoint' THEN 1
     WHEN 'cli-lane' THEN 2 ELSE 3 END, owner.revision DESC, owner.rowid DESC LIMIT 1)
 ORDER BY CASE t.producer WHEN 'sdk-owner' THEN 0 WHEN 'codex-checkpoint' THEN 1
   WHEN 'cli-lane' THEN 2 ELSE 3 END, t.revision DESC, t.rowid DESC;
DROP TABLE session_usage_turns;
ALTER TABLE session_usage_turns_new RENAME TO session_usage_turns;
CREATE INDEX idx_session_usage_turns_time ON session_usage_turns (occurred_at_ms,provider_id,model_id);
CREATE INDEX idx_session_usage_turns_session_time ON session_usage_turns (session_id,occurred_at_ms);
CREATE INDEX idx_session_usage_workspace_time ON session_usage_turns (workspace_key,occurred_at_ms);
CREATE INDEX idx_session_usage_repository_time ON session_usage_turns (repository_id,occurred_at_ms);
CREATE INDEX idx_session_usage_billable_session ON session_usage_turns (session_id,billable,occurred_at_ms);
CREATE INDEX idx_session_usage_native_thread ON session_usage_turns (native_thread_id,occurred_at_ms);
ALTER TABLE session_stats ADD COLUMN repository_id TEXT;
ALTER TABLE session_stats ADD COLUMN worktree_path TEXT;
ALTER TABLE session_stats ADD COLUMN missing_reason TEXT;
-- The old key included producer. Recompute aggregates after selecting one owner
-- for each event so completed sessions cannot retain totals from discarded rows.
UPDATE session_stats SET
  input_tokens = COALESCE((SELECT SUM(input_tokens) FROM session_usage_turns WHERE session_id = session_stats.session_id AND billable = 1), 0),
  output_tokens = COALESCE((SELECT SUM(output_tokens) FROM session_usage_turns WHERE session_id = session_stats.session_id AND billable = 1), 0),
  cache_read_tokens = COALESCE((SELECT SUM(cache_read_tokens) FROM session_usage_turns WHERE session_id = session_stats.session_id AND billable = 1), 0),
  cache_write_tokens = COALESCE((SELECT SUM(cache_write_tokens) FROM session_usage_turns WHERE session_id = session_stats.session_id AND billable = 1), 0),
  known_cost_micro_usd = (SELECT SUM(known_cost_micro_usd) FROM session_usage_turns WHERE session_id = session_stats.session_id AND billable = 1),
  has_unpriced = COALESCE((SELECT MAX(known_cost_micro_usd IS NULL OR input_tokens IS NULL OR output_tokens IS NULL OR cache_read_tokens IS NULL OR cache_write_tokens IS NULL)
    FROM session_usage_turns WHERE session_id = session_stats.session_id AND billable = 1), 0);
CREATE INDEX idx_session_stats_repository_time ON session_stats (repository_id,last_usage_at_ms);
`;

const S0007_USAGE_SOURCE_CURSOR = `
CREATE TABLE usage_source_cursor (
  source_id TEXT NOT NULL, source_path TEXT NOT NULL, fingerprint TEXT NOT NULL,
  mtime_ms INTEGER NOT NULL, byte_offset INTEGER NOT NULL CHECK (byte_offset >= 0),
  last_event_key TEXT, updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (source_id,source_path)
);
CREATE INDEX idx_usage_source_cursor_updated ON usage_source_cursor (updated_at_ms);
`;

const S0008_USAGE_BACKFILL_LOOKUP = `
ALTER TABLE session_usage_turns ADD COLUMN repository_backfill_attempted_at_ms INTEGER;
CREATE INDEX idx_session_usage_backfill_rowid ON session_usage_turns (repository_id);
CREATE INDEX idx_session_usage_codex_run ON session_usage_turns (run_id, occurred_at_ms)
  WHERE producer = 'codex-checkpoint';
`;

// The usage ledger's join key for a session, beside the session list's exact
// workspace_key. S0010 fills it for existing rows.
const S0009_SESSIONS_LEDGER_WORKSPACE_KEY = `
ALTER TABLE sessions ADD COLUMN ledger_workspace_key TEXT;
CREATE INDEX idx_sessions_ledger_workspace_key ON sessions (ledger_workspace_key, session_id);
`;

// Recover the billing basis for earlier priced provider rows, only where the
// row itself proves it. Codex checkpoints priced both API-key and
// subscription sessions as 'model-priced', and their billing mode lived only
// in session metadata, never in this table, so those rows become 'unknown'.
const S0011_USAGE_COST_BASIS = `
ALTER TABLE session_usage_turns ADD COLUMN cost_basis TEXT
  CHECK (cost_basis IN ('reported', 'estimated', 'covered-by-subscription', 'unknown'));
UPDATE session_usage_turns SET cost_basis = CASE
  WHEN cost_authority = 'provider-reported' THEN 'reported'
  WHEN cost_authority = 'model-priced'
    AND provider_id IN ('antigravity', 'antigravity-cli', 'grok', 'kimi-cli', 'kimi') THEN 'covered-by-subscription'
  WHEN cost_authority = 'model-priced' AND producer = 'codex-checkpoint' THEN 'unknown'
  WHEN cost_authority = 'model-priced' THEN 'estimated'
  ELSE 'unknown'
END WHERE known_cost_micro_usd IS NOT NULL;
`;

// usage_import_status: one row per usage import collector (source_id is the
// collector id). window_start_ms is written once, on the first completed full
// pass, and never moves (the repository upsert keeps the first value).
//
// session_usage_coverage gains live-only capture bounds. The existing columns
// keep widening on every billable write, replay included; the live columns are
// filled only from source = 'live' rows, so a replay-only workspace keeps both
// NULL. The backfill updates existing coverage rows from one GROUP BY over live
// billable turns, keyed like every ledger read.
//
// Legacy provider-session turns kept the provider's native session id only in
// sessions.detail_json. Copy it into native_thread_id so dedupe can match on
// the indexed column. CASE guards json_extract from invalid JSON, and only a
// non-empty text id is written.
const S0012_USAGE_IMPORT_STATUS = `
CREATE TABLE usage_import_status (
  source_id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('importing', 'caught-up', 'missing', 'error')),
  window_start_ms INTEGER,
  first_pass_started_at_ms INTEGER,
  caught_up_at_ms INTEGER,
  last_pass_at_ms INTEGER,
  last_error TEXT,
  malformed_records INTEGER NOT NULL DEFAULT 0,
  skipped_records INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL
);
ALTER TABLE session_usage_coverage ADD COLUMN live_first_captured_at_ms INTEGER;
ALTER TABLE session_usage_coverage ADD COLUMN live_last_captured_at_ms INTEGER;
UPDATE session_usage_coverage SET
  live_first_captured_at_ms = live.first_at,
  live_last_captured_at_ms = live.last_at
FROM (
  SELECT COALESCE(s.ledger_workspace_key, t.workspace_key) AS workspace_key,
    MIN(t.occurred_at_ms) AS first_at, MAX(t.occurred_at_ms) AS last_at
  FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
  WHERE t.source = 'live' AND t.billable = 1
  GROUP BY COALESCE(s.ledger_workspace_key, t.workspace_key)
) AS live
WHERE session_usage_coverage.workspace_key = live.workspace_key;
UPDATE session_usage_turns SET native_thread_id = ids.native_id
FROM (
  SELECT session_id, CASE WHEN json_valid(detail_json)
    THEN json_extract(detail_json, '$.providerSessionThread.nativeSessionId') END AS native_id
  FROM sessions
) AS ids
WHERE session_usage_turns.session_id = ids.session_id
  AND session_usage_turns.producer = 'provider-session'
  AND session_usage_turns.native_thread_id IS NULL
  AND typeof(ids.native_id) = 'text' AND ids.native_id <> '';
`;

// Live-owner lookups for the replay demotion (overlappingLiveUsageSql). Each
// index holds only billable live rows and carries the coverage window, so an
// ownership probe tests the window from the index entry and never visits the
// replay rows that share the session or native thread id.
const S0013_USAGE_LIVE_OWNER_LOOKUP = `
CREATE INDEX idx_session_usage_live_session ON session_usage_turns
  (session_id, native_thread_id, coverage_start_ms, coverage_end_ms)
  WHERE source = 'live' AND billable = 1;
CREATE INDEX idx_session_usage_live_thread ON session_usage_turns
  (native_thread_id, coverage_start_ms, coverage_end_ms)
  WHERE source = 'live' AND billable = 1;
CREATE INDEX idx_session_usage_live_codex_run ON session_usage_turns
  (run_id, native_thread_id, coverage_start_ms, coverage_end_ms)
  WHERE producer = 'codex-checkpoint' AND source = 'live' AND billable = 1;
`;

const S0014_USAGE_TURN_ACCOUNTS = `
CREATE TABLE IF NOT EXISTS session_usage_turn_accounts (
  session_id TEXT NOT NULL,
  producer TEXT NOT NULL,
  event_key TEXT NOT NULL,
  account_ref TEXT NOT NULL,
  PRIMARY KEY (session_id, producer, event_key)
);
CREATE TABLE IF NOT EXISTS codex_import_key_scope (
  route_fingerprint TEXT NOT NULL PRIMARY KEY,
  legacy_keys INTEGER NOT NULL,
  claimed_at INTEGER NOT NULL
);
`;

const S0015_USAGE_IMPORT_COVERAGE = `
ALTER TABLE usage_import_status ADD COLUMN cycle_incomplete INTEGER NOT NULL DEFAULT 0;
`;

const S0016_FIRST_CALL_METRICS = `
CREATE TABLE IF NOT EXISTS session_first_call_metrics (
  id INTEGER PRIMARY KEY,
  identity_chars INTEGER CHECK (identity_chars BETWEEN 0 AND 9007199254740991),
  core_chars INTEGER CHECK (core_chars BETWEEN 0 AND 9007199254740991),
  full_preamble_chars INTEGER CHECK (full_preamble_chars BETWEEN 0 AND 9007199254740991),
  ui_chars INTEGER CHECK (ui_chars BETWEEN 0 AND 9007199254740991),
  user_system_chars INTEGER CHECK (user_system_chars BETWEEN 0 AND 9007199254740991),
  style_chars INTEGER CHECK (style_chars BETWEEN 0 AND 9007199254740991),
  guidance_chars INTEGER CHECK (guidance_chars BETWEEN 0 AND 9007199254740991),
  memory_snapshot_chars INTEGER CHECK (memory_snapshot_chars BETWEEN 0 AND 9007199254740991),
  named_corpus_chars INTEGER CHECK (named_corpus_chars BETWEEN 0 AND 9007199254740991),
  phase_chars INTEGER CHECK (phase_chars BETWEEN 0 AND 9007199254740991),
  skills_chars INTEGER CHECK (skills_chars BETWEEN 0 AND 9007199254740991),
  recall_chars INTEGER CHECK (recall_chars BETWEEN 0 AND 9007199254740991),
  symbols_chars INTEGER CHECK (symbols_chars BETWEEN 0 AND 9007199254740991),
  host_system_chars INTEGER CHECK (host_system_chars BETWEEN 0 AND 9007199254740991),
  sdk_preset_chars INTEGER CHECK (sdk_preset_chars BETWEEN 0 AND 9007199254740991),
  input_tokens INTEGER CHECK (input_tokens BETWEEN 0 AND 9007199254740991),
  cache_creation_input_tokens INTEGER CHECK (cache_creation_input_tokens BETWEEN 0 AND 9007199254740991),
  cache_read_input_tokens INTEGER CHECK (cache_read_input_tokens BETWEEN 0 AND 9007199254740991)
) STRICT;
`;

// Issue #1782: the per-model rates that priced a usage row, kept with the row
// so history shows the rate that applied at the time of use and cost can be
// recomputed after a price change. Integer micro-USD per million tokens; a
// NULL column is an unknown rate, so every row written before this migration
// stays valid and unpriced-by-rate. pricing_source names the rate supplier
// ('openrouter' | 'bundled' | 'unavailable'); pricing_version already exists.
const S0017_USAGE_MODEL_RATES = `
ALTER TABLE session_usage_turns ADD COLUMN input_rate_micro_usd_per_mtok INTEGER;
ALTER TABLE session_usage_turns ADD COLUMN output_rate_micro_usd_per_mtok INTEGER;
ALTER TABLE session_usage_turns ADD COLUMN cache_read_rate_micro_usd_per_mtok INTEGER;
ALTER TABLE session_usage_turns ADD COLUMN cache_creation_rate_micro_usd_per_mtok INTEGER;
ALTER TABLE session_usage_turns ADD COLUMN pricing_source TEXT;
`;

export const SESSION_STORE_MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'S0001_sessions', sql: S0001_SESSIONS },
  { version: 2, name: 'S0002_session_stats', sql: S0002_SESSION_STATS },
  {
    version: 3,
    name: 'S0003_session_finalization',
    sql: S0003_SESSION_FINALIZATION,
  },
  { version: 4, name: 'S0004_host_run_leases', sql: S0004_HOST_RUN_LEASES },
  { version: 5, name: 'S0005_usage_dimensions', sql: S0005_USAGE_DIMENSIONS },
  { version: 6, name: 'S0006_usage_coverage', sql: S0006_USAGE_COVERAGE },
  {
    version: 7,
    name: 'S0007_usage_source_cursor',
    sql: S0007_USAGE_SOURCE_CURSOR,
  },
  {
    version: 8,
    name: 'S0008_usage_backfill_lookup',
    sql: S0008_USAGE_BACKFILL_LOOKUP,
  },
  {
    version: 9,
    name: 'S0009_sessions_ledger_workspace_key',
    sql: S0009_SESSIONS_LEDGER_WORKSPACE_KEY,
  },
  {
    version: 10,
    name: 'S0010_ledger_workspace_key_rewrite',
    run: (db) => rewriteLedgerWorkspaceKeys(db),
  },
  { version: 11, name: 'S0011_usage_cost_basis', sql: S0011_USAGE_COST_BASIS },
  {
    version: 12,
    name: 'S0012_usage_import_status',
    sql: S0012_USAGE_IMPORT_STATUS,
  },
  {
    version: 13,
    name: 'S0013_usage_live_owner_lookup',
    sql: S0013_USAGE_LIVE_OWNER_LOOKUP,
  },
  {
    version: 14,
    name: 'S0014_usage_turn_accounts',
    sql: S0014_USAGE_TURN_ACCOUNTS,
  },
  {
    version: 15,
    name: 'S0015_usage_import_coverage',
    sql: S0015_USAGE_IMPORT_COVERAGE,
  },
  {
    version: 16,
    name: 'S0016_first_call_metrics',
    sql: S0016_FIRST_CALL_METRICS,
  },
  {
    version: 17,
    name: 'S0017_usage_model_rates',
    sql: S0017_USAGE_MODEL_RATES,
  },
];
