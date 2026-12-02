export const sql = `
CREATE TABLE routing_bypass_events (
  event_id TEXT NOT NULL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('pinned', 'routed', 'refusal', 'subagent')),
  session_id TEXT NOT NULL,
  workspace_root TEXT NOT NULL,
  lane_id TEXT,
  policy TEXT CHECK (policy IN ('off', 'advise', 'enforce')),
  has_pin_reason INTEGER CHECK (has_pin_reason IN (0, 1)),
  occurred_at INTEGER NOT NULL
);
CREATE INDEX idx_routing_bypass_events_time ON routing_bypass_events(occurred_at);
CREATE INDEX idx_routing_bypass_events_session ON routing_bypass_events(session_id, occurred_at);
`;
