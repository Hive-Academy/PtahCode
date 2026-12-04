// Migration 0082 — per-job turn budget and provider (TASK_2026_2272, issue #1531
// Phase A). A scheduled job used a fixed 25-turn one-shot run on whichever
// provider happened to be the workspace's active one. These columns let a job
// set its own turn cap and provider/model; all three are nullable and mean
// "inherit the existing behavior" when unset, so every pre-0082 row keeps
// running exactly as it did before.
// SECURITY: SQL MUST stay static. No template interpolation
// (ESLint no-template-curly-in-migration / Semgrep sql-injection-in-migration).
export const sql = `
ALTER TABLE scheduled_jobs ADD COLUMN max_turns INTEGER;
ALTER TABLE scheduled_jobs ADD COLUMN provider_id TEXT;
ALTER TABLE scheduled_jobs ADD COLUMN model TEXT;
`;
