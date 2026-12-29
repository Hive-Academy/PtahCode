export const sql = `
ALTER TABLE review_repositories ADD COLUMN mention_enabled_at INTEGER;

CREATE TABLE review_mention_cursors (
  repo_id TEXT NOT NULL REFERENCES review_repositories(repo_id) ON DELETE CASCADE,
  pr_number INTEGER NOT NULL CHECK (pr_number > 0),
  watermark_at INTEGER NOT NULL,
  PRIMARY KEY (repo_id, pr_number)
);

CREATE TABLE review_mention_receipts (
  repo_id TEXT NOT NULL REFERENCES review_repositories(repo_id) ON DELETE RESTRICT,
  pr_number INTEGER NOT NULL CHECK (pr_number > 0),
  comment_id INTEGER NOT NULL CHECK (comment_id > 0),
  disposition TEXT NOT NULL CHECK (disposition IN ('accepted', 'denied', 'ineligible', 'coalesced', 'busy')),
  attempt_id TEXT UNIQUE REFERENCES review_attempts(attempt_id) ON DELETE SET NULL,
  CHECK (attempt_id IS NULL OR disposition = 'accepted'),
  PRIMARY KEY (repo_id, pr_number, comment_id)
);
`;
