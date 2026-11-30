export const sql = `
ALTER TABLE job_runs ADD COLUMN terminal_subtype TEXT;
ALTER TABLE job_runs ADD COLUMN num_turns INTEGER;
ALTER TABLE job_runs ADD COLUMN stop_reason TEXT;
ALTER TABLE job_runs ADD COLUMN cancel_source TEXT;
ALTER TABLE job_runs ADD COLUMN missing_outputs TEXT;
ALTER TABLE scheduled_jobs ADD COLUMN required_outputs TEXT;
`;
