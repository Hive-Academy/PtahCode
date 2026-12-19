export const sql = `
ALTER TABLE task_close_out_runs ADD COLUMN session_snapshot_json TEXT;
`;
