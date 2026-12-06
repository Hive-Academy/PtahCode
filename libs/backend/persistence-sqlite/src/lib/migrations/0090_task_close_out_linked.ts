// Migration 0090 (TASK_2026_2415) adds `linked` so a close-out run created
// without a live session link — the evidence-only manual `ptah_task_close_out`
// path, confirmed only via a merged-PR branch lookup — can skip its
// worktree/branch dispose steps as a clean no-op instead of probing a path
// that was never a real worktree. Every pre-0090 row (and every row the
// existing automatic status-hook and PR-reconcile scan create) defaults to
// `linked = 1`, so their dispose behavior is unchanged.
// SECURITY: SQL MUST stay static. No template interpolation
// (ESLint no-template-curly-in-migration / Semgrep sql-injection-in-migration).
export const sql = `
ALTER TABLE task_close_out_runs ADD COLUMN linked INTEGER NOT NULL DEFAULT 1;
`;
