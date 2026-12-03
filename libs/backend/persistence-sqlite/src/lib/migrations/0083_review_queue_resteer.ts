// Static SQL only. Never interpolate values into this migration.
export const sql = `
ALTER TABLE review_attempts ADD COLUMN first_queued_at INTEGER;
ALTER TABLE review_attempts ADD COLUMN due_at INTEGER;
ALTER TABLE review_attempts ADD COLUMN auto_requeue_count INTEGER NOT NULL DEFAULT 0 CHECK (auto_requeue_count >= 0);
ALTER TABLE review_attempts ADD COLUMN generation INTEGER NOT NULL DEFAULT 0 CHECK (generation >= 0);
ALTER TABLE review_attempts ADD COLUMN target_generation INTEGER NOT NULL DEFAULT 0 CHECK (target_generation >= generation);
ALTER TABLE review_attempts ADD COLUMN target_head_sha TEXT CHECK (length(target_head_sha) = 40);
ALTER TABLE review_attempts ADD COLUMN retry_disposition TEXT CHECK (retry_disposition = 'terminal');

WITH slots AS MATERIALIZED (
  SELECT repo_id, pr_number, MIN(queued_at) AS first_queued_at
  FROM review_attempts WHERE state IN ('queued', 'running') GROUP BY repo_id, pr_number
)
UPDATE review_attempts AS a SET first_queued_at = COALESCE((
  SELECT s.first_queued_at FROM slots s WHERE a.state IN ('queued', 'running')
    AND s.repo_id = a.repo_id AND s.pr_number = a.pr_number
), a.queued_at);

UPDATE review_attempts AS a
SET due_at = CASE WHEN a.state = 'queued' AND h.failure_count < 3 THEN h.next_eligible_at END,
    retry_disposition = CASE WHEN h.failure_count >= 3 THEN 'terminal' END
FROM review_heads h
WHERE a.repo_id = h.repo_id AND a.pr_number = h.pr_number AND a.head_sha = h.head_sha
  AND a.trigger = 'automatic' AND a.state IN ('queued', 'failed');

-- Keep inserts from legacy callers and fixtures valid.
CREATE TRIGGER review_attempts_init_queue_slot AFTER INSERT ON review_attempts WHEN NEW.first_queued_at IS NULL BEGIN
  UPDATE review_attempts SET first_queued_at = NEW.queued_at WHERE attempt_id = NEW.attempt_id;
END;
CREATE INDEX idx_review_attempts_queue_fifo ON review_attempts(first_queued_at, attempt_id) WHERE state = 'queued';

CREATE TABLE review_resteer_events (
  attempt_id TEXT NOT NULL REFERENCES review_attempts(attempt_id),
  generation INTEGER NOT NULL CHECK (generation > 0),
  from_head_sha TEXT NOT NULL CHECK (length(from_head_sha) = 40),
  to_head_sha TEXT NOT NULL CHECK (length(to_head_sha) = 40),
  requested_at INTEGER NOT NULL,
  applied_at INTEGER,
  phase TEXT NOT NULL CHECK (phase IN ('queued', 'discovery', 'context', 'lanes', 'verification', 'publication')),
  outcome TEXT NOT NULL CHECK (outcome IN ('requested', 'applied', 'restart', 'superseded')),
  mode TEXT CHECK (length(mode) <= 32),
  receipt_ref TEXT CHECK (length(receipt_ref) <= 128),
  PRIMARY KEY (attempt_id, generation)
);

ALTER TABLE review_status_sync RENAME TO review_status_sync_legacy;
CREATE TABLE review_status_sync (
  attempt_id TEXT NOT NULL REFERENCES review_attempts(attempt_id),
  generation INTEGER NOT NULL CHECK (generation >= 0),
  target_head_sha TEXT NOT NULL CHECK (length(target_head_sha) = 40),
  machine_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'success', 'failure', 'error')),
  description TEXT NOT NULL,
  external_id TEXT,
  sync_pending INTEGER NOT NULL DEFAULT 1 CHECK (sync_pending IN (0, 1)),
  retry_at INTEGER,
  error_summary TEXT,
  synced_state TEXT,
  synced_description TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (attempt_id, generation, target_head_sha)
);
INSERT INTO review_status_sync (
  attempt_id, generation, target_head_sha, machine_id, state, description, external_id,
  sync_pending, retry_at, error_summary, synced_state, synced_description, updated_at
)
SELECT s.attempt_id, 0, a.head_sha, s.machine_id, s.state, s.description, s.external_id,
  s.sync_pending, s.retry_at, s.error_summary, s.synced_state, s.synced_description, s.updated_at
FROM review_status_sync_legacy s JOIN review_attempts a ON a.attempt_id = s.attempt_id;
DROP TABLE review_status_sync_legacy;
CREATE INDEX review_status_sync_retry ON review_status_sync(sync_pending, retry_at);
`;
