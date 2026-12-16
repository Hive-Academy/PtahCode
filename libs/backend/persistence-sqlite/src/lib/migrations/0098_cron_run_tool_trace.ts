// Migration 0098 — persisted tool trace of a scheduled run (issue #1687).
// A cron prompt run kept only its SDK session id, and a one-shot internal
// query does not persist its session, so a run that stopped early left nothing
// to investigate. The runner now writes its last N tool calls (redacted,
// length-capped JSON) here; `ptah_cron_runs` reads it back.
// Nullable: every existing row has no trace, and a run that made no tool call
// writes none.
// SECURITY: SQL MUST stay static. No template interpolation.
export const sql = `
ALTER TABLE job_runs ADD COLUMN tool_trace TEXT;
`;
