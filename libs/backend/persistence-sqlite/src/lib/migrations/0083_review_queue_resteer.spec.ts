import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './index';
import { sql } from './0083_review_queue_resteer';

it('backfills review slots, dispositions and generation-zero status receipts', () => {
  const db = new DatabaseSync(':memory:');
  const sha = 'a'.repeat(40);
  try {
    const migration = MIGRATIONS.find(entry => entry.version === 83);
    expect(migration).toEqual({ version: 83, name: '0083_review_queue_resteer', sql });
    for (const version of [65, 66, 67, 68, 69, 74]) {
      const prior = MIGRATIONS.find(entry => entry.version === version);
      if (!prior?.sql) throw new Error(`Review migration ${version} missing`);
      db.exec(prior.sql);
    }
    db.exec(`INSERT INTO review_repositories (repo_id, owner, name, created_at, updated_at) VALUES ('o/r', 'o', 'r', 0, 0)`);
    const insertHead = db.prepare(`INSERT INTO review_heads
      (repo_id, pr_number, head_sha, state, discovered_at, failure_count, next_eligible_at)
      VALUES ('o/r', ?, ?, 'active', 0, ?, ?)`);
    insertHead.run(1, sha, 1, 800);
    insertHead.run(2, sha, 3, null);
    const insertAttempt = db.prepare(`INSERT INTO review_attempts
      (attempt_id, repo_id, pr_number, head_sha, attempt_number, state, trigger, queued_at, dry_run)
      VALUES (?, 'o/r', ?, ?, ?, ?, 'automatic', ?, ?)`);
    insertAttempt.run('history', 1, sha, 0, 'completed', 100, 0);
    insertAttempt.run('waiting', 1, sha, 1, 'queued', 400, 1);
    insertAttempt.run('running', 1, sha, 2, 'running', 200, 0);
    insertAttempt.run('terminal', 2, sha, 0, 'failed', 300, 1);
    db.exec(`INSERT INTO review_status_sync
      (attempt_id, machine_id, state, description, external_id, sync_pending, retry_at, synced_state, synced_description, updated_at)
      VALUES ('waiting', 'host', 'pending', 'retry', 'receipt', 1, 700, 'pending', 'queued', 500)`);

    db.exec(sql);

    expect(db.prepare(`SELECT attempt_id, first_queued_at, due_at, retry_disposition, generation, target_generation,
      auto_requeue_count, dry_run FROM review_attempts ORDER BY attempt_id`).all()).toEqual([
      { attempt_id: 'history', first_queued_at: 100, due_at: null, retry_disposition: null,
        generation: 0, target_generation: 0, auto_requeue_count: 0, dry_run: 0 },
      { attempt_id: 'running', first_queued_at: 200, due_at: null, retry_disposition: null,
        generation: 0, target_generation: 0, auto_requeue_count: 0, dry_run: 0 },
      { attempt_id: 'terminal', first_queued_at: 300, due_at: null, retry_disposition: 'terminal',
        generation: 0, target_generation: 0, auto_requeue_count: 0, dry_run: 1 },
      { attempt_id: 'waiting', first_queued_at: 200, due_at: 800, retry_disposition: null,
        generation: 0, target_generation: 0, auto_requeue_count: 0, dry_run: 1 },
    ]);
    expect(db.prepare('SELECT * FROM review_status_sync').get()).toMatchObject({
      attempt_id: 'waiting', generation: 0, target_head_sha: sha, external_id: 'receipt',
      sync_pending: 1, retry_at: 700, synced_state: 'pending', synced_description: 'queued',
    });
    expect(db.prepare(`SELECT name FROM sqlite_schema WHERE name IN
      ('idx_review_attempts_lease', 'idx_review_attempts_one_running_pr', 'idx_review_attempts_queue_fifo')
      ORDER BY name`).all()).toEqual([
      { name: 'idx_review_attempts_lease' }, { name: 'idx_review_attempts_one_running_pr' }, { name: 'idx_review_attempts_queue_fifo' },
    ]);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    db.close();
  }
});
