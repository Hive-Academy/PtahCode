export const sql = `
ALTER TABLE lane_outcome_records ADD COLUMN calibration_task_type TEXT;
ALTER TABLE lane_outcome_records ADD COLUMN calibration_depth TEXT;
ALTER TABLE lane_outcome_records ADD COLUMN proposal_task_type TEXT;
ALTER TABLE lane_outcome_records ADD COLUMN proposal_depth TEXT;
ALTER TABLE lane_outcome_records ADD COLUMN calibration_proposal_confidence REAL;
`;
