import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { sql } from './0101_review_mentions';
import { MIGRATIONS } from './index';

function populatedReviewDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const version of [65, 66, 67, 68, 69, 74, 83]) {
    const migration = MIGRATIONS.find((entry) => entry.version === version);
    if (!migration?.sql) throw new Error(`Review migration ${version} missing`);
    db.exec(migration.sql);
  }
  db.exec(`
    INSERT INTO review_repositories (repo_id, owner, name, created_at, updated_at)
    VALUES ('acme/repo', 'Acme', 'Repo', 0, 0);
    INSERT INTO review_heads (repo_id, pr_number, head_sha, state, discovered_at)
    VALUES ('acme/repo', 1, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'active', 0);
    INSERT INTO review_attempts (attempt_id, repo_id, pr_number, head_sha, attempt_number, trigger, state, queued_at, first_queued_at)
    SELECT 'poll', repo_id, pr_number, head_sha, 0, 'automatic', 'completed', 10, 10 FROM review_heads
    UNION ALL
    SELECT 'manual', repo_id, pr_number, head_sha, 1, 'manual', 'completed', 20, 20 FROM review_heads;
  `);
  return db;
}

describe('migration 0101_review_mentions', () => {
  it('appends after version 100 and upgrades populated review tables in place', () => {
    const db = populatedReviewDb();
    try {
      const prior = MIGRATIONS.findIndex((entry) => entry.version === 100);
      expect(MIGRATIONS[prior + 1]).toEqual({ version: 101, name: '0101_review_mentions', sql });
      expect(MIGRATIONS.filter((entry) => entry.version === 101)).toHaveLength(1);
      const readAttempts = db.prepare('SELECT * FROM review_attempts ORDER BY attempt_id');
      const before = readAttempts.all();
      db.exec(sql);
      expect(readAttempts.all()).toEqual(before);
      expect(db.prepare('SELECT mention_enabled_at FROM review_repositories').get())
        .toEqual({ mention_enabled_at: null });
      expect(() => db.exec("UPDATE review_attempts SET trigger = 'mention'")).toThrow(/CHECK constraint/);

      db.exec("INSERT INTO review_mention_cursors VALUES ('acme/repo', 1, 2000)");
      expect(() => db.exec("INSERT INTO review_mention_cursors VALUES ('acme/repo', 1, 3000)")).toThrow(/UNIQUE constraint/);
      expect(() => db.exec("INSERT INTO review_mention_cursors VALUES ('missing/repo', 1, 2000)")).toThrow(/FOREIGN KEY constraint/);

      const insert = db.prepare("INSERT INTO review_mention_receipts VALUES ('acme/repo', 1, ?, 'accepted', ?)");
      expect(() => insert.run(1, 'missing')).toThrow(/FOREIGN KEY constraint/);
      insert.run(1, 'manual');
      expect(() => insert.run(1, null)).toThrow(/UNIQUE constraint/);
      expect(() => insert.run(2, 'manual')).toThrow(/UNIQUE constraint/);
      db.exec("DELETE FROM review_attempts WHERE attempt_id = 'manual'");
      expect(db.prepare('SELECT comment_id, disposition, attempt_id FROM review_mention_receipts').all())
        .toEqual([{ comment_id: 1, disposition: 'accepted', attempt_id: null }]);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('rolls back the activation column and cursor table if a later statement fails', () => {
    const db = populatedReviewDb();
    try {
      db.exec('CREATE TABLE review_mention_receipts (placeholder TEXT); BEGIN IMMEDIATE');
      expect(() => db.exec(sql)).toThrow(/already exists/);
      db.exec('ROLLBACK');
      expect(db.prepare("SELECT name FROM pragma_table_info('review_repositories') WHERE name = 'mention_enabled_at'").get())
        .toBeUndefined();
      expect(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'review_mention_cursors'").get())
        .toBeUndefined();
      db.exec('DROP TABLE review_mention_receipts');
      expect(() => db.exec(sql)).not.toThrow();
      expect(db.prepare('SELECT count(*) AS count FROM review_attempts').get()).toEqual({ count: 2 });
    } finally {
      db.close();
    }
  });
});
