// Migration 0085 is retained when spawn-routing behavior is rolled back.
export const sql = `
ALTER TABLE lane_outcome_records ADD COLUMN route_id TEXT;
ALTER TABLE lane_outcome_records ADD COLUMN phase_id TEXT;
`;
