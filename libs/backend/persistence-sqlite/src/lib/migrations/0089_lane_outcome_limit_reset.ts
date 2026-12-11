export const sql = `
ALTER TABLE lane_outcome_records ADD COLUMN limit_window_kind TEXT;
ALTER TABLE lane_outcome_records ADD COLUMN limit_reset_at INTEGER;
`;
