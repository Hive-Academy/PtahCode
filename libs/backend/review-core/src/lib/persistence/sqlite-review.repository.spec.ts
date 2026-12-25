import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIGRATIONS, SqliteConnectionService, type SqliteDatabase } from '@ptah-extension/persistence-sqlite';
import { Logger } from '@ptah-extension/vscode-core';
import { REVIEW_STAGE_USAGE_RUNS_MAX } from '@ptah-extension/review-contracts';
import type { ReviewMentionCandidate, ReviewMentionScanState, ReviewQueueClaim, ReviewQueueHead } from '../review-queue.service';
import type { ReviewLaneRunUsage } from '../lanes/review-lane-usage';
import { SqliteReviewRepository } from './sqlite-review.repository';

const at = (offset: number): string => new Date(Date.UTC(2026, 0, 1) + offset).toISOString();
const head = (prNumber: number, letter: string): ReviewQueueHead => ({
  repo: { owner: 'Hive-Academy', name: 'PtahCode' }, prNumber, headSha: letter.repeat(40),
});

function setup(path = ':memory:', migrate = true) {
  const Database = require('better-sqlite3') as new (path: string) => SqliteDatabase;
  const db = new Database(path);
  db.pragma('foreign_keys = ON');
  for (const version of migrate ? [65, 66, 67, 68, 69, 74, 83, 102] : []) {
    const next = MIGRATIONS.find((entry) => entry.version === version);
    if (!next?.sql) throw new Error(`Review migration ${version} missing`);
    db.exec(next.sql);
  }
  const logger = Object.create(Logger.prototype) as Logger;
  logger.info = jest.fn();
  const connection = new SqliteConnectionService(':memory:', logger);
  Object.defineProperty(connection, 'db', { value: db });
  return { db, repository: new SqliteReviewRepository(connection, logger) };
}

describe('SqliteReviewRepository mention decisions', () => {
  const target = head(1, 'a');
  const floor = Date.parse(at(1000));
  const comment = (commentId: number, offset = 0): ReviewMentionCandidate =>
    ({ commentId, createdAtMs: floor + offset, disposition: 'authorized' });
  const complete = (expected: ReviewMentionScanState, candidates: ReviewMentionCandidate[] = [], offset = 2000) =>
    ({ head: target, expected, candidates, kind: 'complete' as const, scanStartedAtMs: Date.parse(at(offset)) });

  async function optIn(db: SqliteDatabase, repository: SqliteReviewRepository, dryRun = true): Promise<ReviewMentionScanState> {
    await repository.enqueueDiscovered(target, at(0));
    db.prepare("UPDATE review_repositories SET mention_enabled_at = ?, mode = ?").run(floor, dryRun ? 'dry_run' : 'live');
    db.exec(`INSERT INTO review_operator_settings VALUES (1, '{"mentionReviewsEnabled":true}', 0)`);
    return readState(repository);
  }

  async function readState(repository: SqliteReviewRepository): Promise<ReviewMentionScanState> {
    const state = await repository.getMentionScanState(target);
    if (!state) throw new Error('Expected an active mention window');
    return state;
  }

  it('accepts the oldest fresh command on a completed head and keeps poll and claim behavior', async () => {
    const { db, repository } = setup();
    try {
      const state = await optIn(db, repository, false);
      const poll = requireClaim(await repository.claimNext('host', at(1), at(5000)));
      await repository.release(poll.attemptId, poll.lease.owner, 'succeeded', at(2));
      const result = await repository.decideMention(
        complete(state, [comment(3, 50), comment(2), comment(1), comment(99, -1), comment(1)]), at(2100),
      );
      expect(result).toMatchObject({ kind: 'accepted', commentId: 1, attempt: { trigger: 'mention', dryRun: false } });
      if (result.kind !== 'accepted') throw new Error('Expected an accepted mention');
      expect(await repository.getAttempt(result.attempt.attemptId)).toMatchObject({ trigger: 'manual', attemptNumber: 1 });
      expect((await readState(repository)).watermarkMs).toBe(Date.parse(at(2000)));
      expect(db.prepare('SELECT comment_id, disposition, attempt_id FROM review_mention_receipts ORDER BY comment_id').all())
        .toEqual([
          { comment_id: 1, disposition: 'accepted', attempt_id: result.attempt.attemptId },
          { comment_id: 2, disposition: 'coalesced', attempt_id: null },
          { comment_id: 3, disposition: 'coalesced', attempt_id: null },
        ]);
      expect(await repository.enqueueDiscovered(target, at(2200))).toMatchObject({ trigger: 'mention', skipped: true });
      const mention = requireClaim(await repository.claimNext('host', at(2300), at(5000)));
      expect(mention).toMatchObject({ attemptId: result.attempt.attemptId, trigger: 'mention' });
      await repository.release(mention.attemptId, mention.lease.owner, 'succeeded', at(2400));
      expect(await repository.enqueueDiscovered(target, at(2500))).toMatchObject({ attemptId: poll.attemptId, skipped: true });
    } finally { db.close(); }
  });

  it.each(['queued', 'running', 'delayed'] as const)('consumes commands while a PR is %s', async (stateName) => {
    const { db, repository } = setup();
    try {
      const state = await optIn(db, repository);
      if (stateName === 'running') requireClaim(await repository.claimNext('host', at(1), at(5000)));
      if (stateName === 'delayed') db.prepare("UPDATE review_attempts SET due_at = ?").run(Date.parse(at(30_000)));
      expect(await repository.decideMention(complete(state, [comment(1), comment(2)]), at(2100))).toEqual({ kind: 'consumed' });
      expect(db.prepare('SELECT disposition FROM review_mention_receipts').all()).toEqual([
        { disposition: 'busy' }, { disposition: 'busy' },
      ]);
      expect(db.prepare('SELECT count(*) AS count FROM review_attempts').get()).toEqual({ count: 1 });
    } finally { db.close(); }
  });

  it('commits receipt-only denials without changing the previous watermark', async () => {
    const { db, repository } = setup();
    try {
      const initial = await optIn(db, repository);
      await repository.decideMention(complete(initial), at(2100));
      const state = await readState(repository);
      expect(await repository.decideMention({
        head: target, expected: state, kind: 'receipt-only',
        candidates: [{ ...comment(1), disposition: 'denied' }],
      }, at(3000))).toEqual({ kind: 'consumed' });
      expect(await readState(repository)).toEqual(state);
      expect(await repository.getMentionReceiptIds(target, [1, 2])).toEqual(new Set([1]));
      expect(await repository.getMentionReceiptIds({ ...target, prNumber: 2 }, [1])).toEqual(new Set());
    } finally { db.close(); }
  });

  it.each([
    "UPDATE review_repositories SET mention_enabled_at = mention_enabled_at + 1000",
    "UPDATE review_repositories SET enabled = 0",
    "UPDATE review_repositories SET mode = 'live'",
    "UPDATE review_heads SET draft = 1",
    "UPDATE review_heads SET head_sha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'",
    `UPDATE review_operator_settings SET settings_json = '{"mentionReviewsEnabled":false}'`,
  ])('rejects a stale snapshot after %s', async (change) => {
    const { db, repository } = setup();
    try {
      const state = await optIn(db, repository);
      db.exec('DELETE FROM review_attempts');
      db.exec(change);
      expect(await repository.decideMention(complete(state, [comment(1)]), at(2100))).toEqual({ kind: 'stale' });
      expect(await repository.getMentionReceiptIds(target, [1])).toEqual(new Set());
      expect(db.prepare('SELECT * FROM review_mention_cursors').all()).toEqual([]);
    } finally { db.close(); }
  });

  it('rolls back attempt and receipt writes if checkpointing fails', async () => {
    const { db, repository } = setup();
    try {
      const state = await optIn(db, repository);
      db.exec(`DELETE FROM review_attempts;
        CREATE TRIGGER reject_mention_checkpoint BEFORE INSERT ON review_mention_cursors
        BEGIN SELECT RAISE(ABORT, 'checkpoint failed'); END`);
      const decision = complete(state, [comment(1)]);
      await expect(repository.decideMention(decision, at(2100))).rejects.toThrow('checkpoint failed');
      expect(await repository.getMentionReceiptIds(target, [1])).toEqual(new Set());
      expect(await readState(repository)).toEqual(state);
      expect(db.prepare('SELECT * FROM review_attempts').all()).toEqual([]);
      db.exec('DROP TRIGGER reject_mention_checkpoint');
      expect(await repository.decideMention(decision, at(2100))).toMatchObject({ kind: 'accepted', attempt: { dryRun: true } });
    } finally { db.close(); }
  });

  it('reserves the writer before reading and deduplicates across connections and restart', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'review-mentions-'));
    const path = join(directory, 'reviews.sqlite');
    const first = setup(path);
    const peer = setup(path, false);
    try {
      const state = await optIn(first.db, first.repository);
      first.db.exec('DELETE FROM review_attempts');
      const decision = complete(state, [comment(1)]);
      peer.db.pragma('busy_timeout = 0');
      first.db.exec('BEGIN IMMEDIATE');
      try {
        const stale = complete({ ...state, dryRun: !state.dryRun });
        await expect(peer.repository.decideMention(stale, at(2100))).rejects.toMatchObject({ code: 'SQLITE_BUSY' });
      } finally {
        first.db.exec('ROLLBACK');
      }
      const results = await Promise.all([
        first.repository.decideMention(decision, at(2100)),
        peer.repository.decideMention(decision, at(2100)),
      ]);
      expect(results.map(({ kind }) => kind)).toEqual(['accepted', 'stale']);
      first.db.exec('DELETE FROM review_attempts');
      first.db.close();
      peer.db.close();

      const restarted = setup(path, false);
      try {
        const updated = await readState(restarted.repository);
        expect(updated.watermarkMs).toBe(Date.parse(at(2000)));
        expect(await restarted.repository.decideMention(complete(updated, [comment(1, 1500)], 3000), at(3100)))
          .toEqual({ kind: 'consumed' });
        expect(restarted.db.prepare('SELECT * FROM review_attempts').all()).toEqual([]);
      } finally { restarted.db.close(); }
    } finally {
      if (first.db.open) first.db.close();
      if (peer.db.open) peer.db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

function requireClaim(claim: ReviewQueueClaim | null): ReviewQueueClaim {
  if (!claim) throw new Error('Expected a review claim');
  return claim;
}

describe('SqliteReviewRepository', () => {
  it('syncs only changed GitHub thread resolution into supported finding states', async () => {
    const { db, repository } = setup();
    const target = head(1, 'a');
    const findingId = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
    try {
      await repository.enqueueDiscovered(target, at(0));
      const now = Date.UTC(2026, 0, 1);
      db.prepare(`INSERT INTO review_findings (finding_id, repo_id, pr_number, path, category, status, severity,
        confidence, payload_json, first_head_sha, last_head_sha, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(findingId,
        'hive-academy/ptahcode', 1, 'src/a.ts', 'functional', 'open', 'Major', 0.9, '{}',
        target.headSha, target.headSha, now, now);
      expect(await repository.syncFindingResolution(target.repo, 1, findingId, false)).toBe(false);
      expect(await repository.syncFindingResolution(target.repo, 1, findingId, true)).toBe(true);
      expect(await repository.syncFindingResolution(target.repo, 1, findingId, true)).toBe(false);
      expect(db.prepare('SELECT status FROM review_findings WHERE finding_id = ?').get(findingId)).toEqual({ status: 'addressed' });
      expect(await repository.syncFindingResolution(target.repo, 1, findingId, false)).toBe(true);
      expect(await repository.syncFindingResolution(target.repo, 1, findingId, false)).toBe(false);
      expect(db.prepare('SELECT status FROM review_findings WHERE finding_id = ?').get(findingId)).toEqual({ status: 'reopened' });
    } finally { db.close(); }
  });
  it.each([[true, 1], [false, 0]])('persists automatic dry-run mode %s as %i', async (dryRun, stored) => {
    const { db, repository } = setup();
    try {
      const queued = await repository.enqueueDiscovered(head(9, 'e'), at(0), dryRun);
      expect(queued.dryRun).toBe(dryRun);
      expect(db.prepare('SELECT dry_run FROM review_attempts WHERE attempt_id = ?').get(queued.attemptId))
        .toEqual({ dry_run: stored });
    } finally { db.close(); }
  });
  it('persists dry-run intent through a queue claim', async () => {
    const { db, repository } = setup();
    try {
      const target = head(4, 'd');
      const queued = await repository.enqueueManual(target, 'dry-run-4', at(0), true);
      expect(queued.dryRun).toBe(true);
      const claim = await repository.claimNext('worker', at(1), at(100));
      expect(claim?.dryRun).toBe(true);
      expect(db.prepare('SELECT dry_run FROM review_attempts WHERE attempt_id = ?').get('dry-run-4'))
        .toEqual({ dry_run: 1 });
    } finally { db.close(); }
  });
  it('reads the last successful head and open failures from shipped review tables', async () => {
    const { db, repository } = setup();
    try {
      const old = head(1, 'a');
      const attempt = await repository.enqueueDiscovered(old, at(0));
      const claim = requireClaim(await repository.claimNext('worker', at(1), at(10000)));
      expect(claim?.attemptId).toBe(attempt.attemptId);
      await repository.release(attempt.attemptId, claim.lease.owner, 'succeeded', at(2));
      await repository.enqueueDiscovered(head(1, 'b'), at(3));
      const now = Date.UTC(2026, 0, 1);
      db.prepare(`INSERT INTO review_findings (finding_id, repo_id, pr_number, path, category, status, severity,
        confidence, payload_json, first_head_sha, last_head_sha, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('01ARZ3NDEKTSV4RRFFQ69G5FAV',
        'hive-academy/ptahcode', 1, 'src/old.ts', 'functional', 'open', 'Major', 0.9, '{}', old.headSha, old.headSha, now, now);
      expect(await repository.getLastReviewedHead(old.repo, 1)).toBe(old.headSha);
      expect(await repository.getOpenFailures(old.repo, 1)).toEqual([{ id: '01ARZ3NDEKTSV4RRFFQ69G5FAV', path: 'src/old.ts' }]);
      db.prepare(`UPDATE review_findings SET status = 'reopened' WHERE finding_id = ?`).run('01ARZ3NDEKTSV4RRFFQ69G5FAV');
      expect(await repository.getOpenFailures(old.repo, 1)).toEqual([{ id: '01ARZ3NDEKTSV4RRFFQ69G5FAV', path: 'src/old.ts' }]);
    } finally { db.close(); }
  });
  it('records failed and recovered polls without advancing the success cursor on failure', async () => {
    const { db, repository } = setup();
    const repo = head(1, 'a').repo;
    try {
      await repository.recordPoll(repo, true);
      const lastSuccess = await repository.getLastPollAt(repo);
      await repository.recordPoll(repo, false);
      expect(await repository.getLastPollAt(repo)).toBe(lastSuccess);
      expect(db.prepare('SELECT poll_status, poll_error FROM review_repositories').get())
        .toEqual({ poll_status: 'failed', poll_error: 'github-poll-failed' });
      await repository.recordPoll(repo, true);
      expect(db.prepare('SELECT poll_status, poll_error FROM review_repositories').get())
        .toEqual({ poll_status: 'succeeded', poll_error: null });
      expect(db.prepare('SELECT last_error FROM review_poll_state').get()).toEqual({ last_error: null });
    } finally { db.close(); }
  });
  it('dedupes concurrent discovery to one automatic attempt', async () => {
    const { db, repository } = setup();
    try {
      const [one, two] = await Promise.all([repository.enqueueDiscovered(head(1, 'a'), at(0)), repository.enqueueDiscovered(head(1, 'a'), at(1))]);
      expect(one.attemptId).toBe(two.attemptId);
      expect(db.prepare('SELECT count(*) AS count FROM review_attempts').get()).toEqual({ count: 1 });
    } finally { db.close(); }
  });

  it('supersedes an active head and interrupts its running stage', async () => {
    const { db, repository } = setup();
    try {
      const old = await repository.enqueueDiscovered(head(1, 'a'), at(0));
      const claim = requireClaim(await repository.claimNext('worker', at(1), at(100)));
      await repository.saveStage({ attemptId: old.attemptId, stage: 'checks', ordinal: 0, state: 'running', startedAt: at(1), endedAt: null,
        outcome: null, errorSummary: null, artifactHash: null, artifactPath: null });
      const next = await repository.enqueueDiscovered(head(1, 'b'), at(2));
      expect(next.headSha).toBe('b'.repeat(40));
      expect(await repository.getAttempt(old.attemptId)).toMatchObject({
        state: 'cancelled', generation: 0, targetGeneration: 1, targetHeadSha: next.headSha,
      });
      expect(db.prepare('SELECT result_status FROM review_attempts WHERE attempt_id = ?').get(old.attemptId))
        .toEqual({ result_status: 'superseded' });
      expect((await repository.getStages(old.attemptId))[0].state).toBe('interrupted');
      expect(await repository.heartbeat(old.attemptId, claim.lease.owner, at(3), at(100))).toBe(false);
    } finally { db.close(); }
  });

  it('claims FIFO with a database-wide cap and one running attempt per PR', async () => {
    const { db, repository } = setup();
    try {
      const second = await repository.enqueueManual(head(2, 'b'), 'b', at(0));
      const first = await repository.enqueueManual(head(1, 'a'), 'a', at(0));
      await repository.enqueueManual(head(1, 'a'), 'a-later', at(1));
      const third = await repository.enqueueManual(head(3, 'c'), 'c', at(2));
      const claims = await Promise.all([
        repository.claimNext('one', at(3), at(100), 1),
        repository.claimNext('two', at(3), at(100), 1),
      ]);
      const one = requireClaim(claims[0]);
      expect(one.attemptId).toBe(first.attemptId);
      expect(claims[1]).toBeNull();
      const two = requireClaim(await repository.claimNext('one', at(4), at(100)));
      expect(two.attemptId).toBe(second.attemptId);
      expect(two.lease.owner).not.toBe(one.lease.owner);
      expect(await repository.claimNext('three', at(5), at(100))).toBeNull();
      expect(await repository.release(first.attemptId, two.lease.owner, 'succeeded', at(6))).toBe(false);
      expect(await repository.heartbeat(first.attemptId, two.lease.owner, at(6), at(100))).toBe(false);
      expect(await repository.release(second.attemptId, two.lease.owner, 'succeeded', at(6))).toBe(true);
      expect((await repository.claimNext('three', at(7), at(100)))?.attemptId).toBe(third.attemptId);
    } finally { db.close(); }
  });

  it('closes a running stage row when releasing an abandoned attempt', async () => {
    const { db, repository } = setup();
    try {
      const attempt = await repository.enqueueDiscovered(head(1, 'a'), at(0));
      const claim = requireClaim(await repository.claimNext('owner', at(1), at(100)));
      await repository.saveStage({ attemptId: attempt.attemptId, stage: 'checks', ordinal: 0, state: 'running', startedAt: at(1), endedAt: null,
        outcome: null, errorSummary: null, artifactHash: null, artifactPath: null });
      expect(await repository.release(attempt.attemptId, claim.lease.owner, 'succeeded', at(2))).toBe(true);
      expect((await repository.getStages(attempt.attemptId))[0]).toMatchObject({ state: 'interrupted', endedAt: at(2) });
    } finally { db.close(); }
  });

  it('requeues an expired lease and allows its interrupted stage to restart', async () => {
    const { db, repository } = setup();
    try {
      const attempt = await repository.enqueueDiscovered(head(1, 'a'), at(0));
      await repository.claimNext('owner', at(1), at(5));
      await repository.saveStage({ attemptId: attempt.attemptId, stage: 'checks', ordinal: 0, state: 'running', startedAt: at(1), endedAt: null,
        outcome: null, errorSummary: null, artifactHash: null, artifactPath: null });
      expect(await repository.reconcileExpiredLeases(at(6))).toMatchObject([{ attemptId: attempt.attemptId, disposition: 'requeued' }]);
      expect((await repository.getStages(attempt.attemptId))[0].state).toBe('interrupted');
      expect(await repository.enqueueDiscovered(head(1, 'a'), at(7))).toEqual(attempt);
      expect((await repository.getAttempt(attempt.attemptId))?.state).toBe('queued');
      expect((await repository.claimNext('new-owner', at(8), at(100)))?.attemptId).toBe(attempt.attemptId);
      expect(await repository.reconcileExpiredLeases(at(9))).toEqual([]);
    } finally { db.close(); }
  });

  it('cancels an expired lease whose head is no longer eligible', async () => {
    const { db, repository } = setup();
    try {
      const attempt = await repository.enqueueDiscovered(head(1, 'a'), at(0));
      requireClaim(await repository.claimNext('owner', at(1), at(5)));
      db.prepare("UPDATE review_heads SET state = 'superseded'").run();
      expect(await repository.reconcileExpiredLeases(at(6))).toMatchObject([{ attemptId: attempt.attemptId, disposition: 'cancelled' }]);
      expect((await repository.getAttempt(attempt.attemptId))?.state).toBe('cancelled');
    } finally { db.close(); }
  });

  it('retargets all queued intents in place and allocates unused numbers on a repeated SHA', async () => {
    const { db, repository } = setup();
    try {
      const original = head(1, 'a');
      const historical = await repository.enqueueDiscovered(original, at(0));
      const claim = requireClaim(await repository.claimNext('owner', at(1), at(100)));
      await repository.release(historical.attemptId, claim.lease.owner, 'succeeded', at(2));
      const first = await repository.enqueueDiscovered(head(1, 'b'), at(3));
      const manual = await repository.enqueueManual(head(1, 'b'), 'manual', at(4), false);
      const returned = await repository.enqueueDiscovered(original, at(5));
      expect(returned).toMatchObject({ attemptId: first.attemptId, headSha: original.headSha, generation: 1, firstQueuedAt: at(3) });
      expect(await repository.getAttempt(first.attemptId)).toMatchObject({ attemptNumber: 1 });
      expect(await repository.getAttempt(manual.attemptId)).toMatchObject({
        attemptNumber: 2, headSha: original.headSha, generation: 1, firstQueuedAt: at(3),
      });
      expect(await repository.enqueueDiscovered(original, at(6))).toEqual(returned);
      expect(db.prepare('SELECT COUNT(*) AS count FROM review_attempts').get()).toEqual({ count: 3 });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { db.close(); }
  });

  it('coalesces polling into a manual intent while preserving the requested mode', async () => {
    const { db, repository } = setup();
    try {
      const target = head(1, 'a');
      const manual = await repository.enqueueManual(target, 'manual', at(0), false);
      expect(await repository.enqueueDiscovered(target, at(1))).toEqual({ ...manual, skipped: true });
      expect(await repository.enqueueDiscovered(head(1, 'b'), at(2))).toMatchObject({
        attemptId: 'manual', firstQueuedAt: at(0), generation: 1, dryRun: false,
      });
      expect(db.prepare('SELECT COUNT(*) AS count FROM review_attempts').get()).toEqual({ count: 1 });
    } finally { db.close(); }
  });

  it('recovers an expired lease onto a pending target and fences a prior lease and generation', async () => {
    const { db, repository } = setup();
    try {
      const original = await repository.enqueueDiscovered(head(1, 'a'), at(0));
      const old = requireClaim(await repository.claimNext('same-host', at(1), at(10)));
      await repository.saveCheckpoint(original.attemptId, 'checks', 0, { version: 1 });
      // Phase B can leave a requested target on a running row. Model an interrupted worker with that state.
      db.prepare("UPDATE review_heads SET state = 'superseded'").run();
      db.prepare(`INSERT INTO review_heads (repo_id, pr_number, head_sha, state, discovered_at)
        VALUES ('hive-academy/ptahcode', 1, ?, 'active', 2)`).run(head(1, 'b').headSha);
      db.prepare('UPDATE review_attempts SET target_head_sha = ?, target_generation = 1').run(head(1, 'b').headSha);
      expect(await repository.release(original.attemptId, old.lease.owner, 'succeeded', at(3), { generation: 0 })).toBe(false);
      expect(await repository.reconcileExpiredLeases(at(10))).toMatchObject([{ attemptId: original.attemptId, disposition: 'requeued' }]);
      const current = requireClaim(await repository.claimNext('same-host', at(11), at(100)));
      expect(current).toMatchObject({ attemptId: original.attemptId, firstQueuedAt: at(0), generation: 1, headSha: head(1, 'b').headSha });
      expect(current.lease.owner).not.toBe(old.lease.owner);
      expect(await repository.getCheckpoint(original.attemptId, 'checks', 0)).toBeNull();
      expect(await repository.heartbeat(original.attemptId, old.lease.owner, at(12), at(100))).toBe(false);
      expect(await repository.release(original.attemptId, old.lease.owner, 'succeeded', at(12))).toBe(false);
      expect(await repository.release(original.attemptId, current.lease.owner, 'succeeded', at(12), { generation: 0 })).toBe(false);
      expect(await repository.release(original.attemptId, current.lease.owner, 'succeeded', at(12), { generation: 1 })).toBe(true);
    } finally { db.close(); }
  });

  it.each([
    { rateLimitDueAt: undefined, secondDue: 2_400_003 },
    { rateLimitDueAt: at(3_000_000), secondDue: 3_000_000 },
  ])('reclaims a delayed retry at $secondDue and stops at the retry limit', async ({ rateLimitDueAt, secondDue }) => {
    const { db, repository } = setup();
    try {
      const target = head(1, 'a');
      const original = await repository.enqueueDiscovered(target, at(0));
      const options = { generation: 0, failure: { stage: 'context', code: 'github-rate-limit', message: 'Retry later' } } as const;
      const first = requireClaim(await repository.claimNext('host', at(1), at(1_000)));
      await repository.saveCheckpoint(original.attemptId, 'checks', 0, { version: 1 });
      expect(await repository.requeue(original.attemptId, first.lease.owner, at(2), options)).toBe('requeued');
      expect(await repository.claimNext('host', at(600_001), at(800_000))).toBeNull();
      const second = requireClaim(await repository.claimNext('host', at(600_002), at(800_000)));
      expect(second).toMatchObject({ attemptId: original.attemptId, firstQueuedAt: at(0) });
      expect(await repository.getCheckpoint(original.attemptId, 'checks', 0)).toEqual({ version: 1 });
      expect(await repository.requeue(original.attemptId, second.lease.owner, at(600_003), { ...options, rateLimitDueAt })).toBe('requeued');
      const moved = await repository.enqueueDiscovered(head(1, 'b'), at(600_004));
      expect(moved).toMatchObject({ attemptId: original.attemptId, generation: 1, firstQueuedAt: at(0) });
      expect(await repository.claimNext('host', at(secondDue - 1), at(4_000_000))).toBeNull();
      const third = requireClaim(await repository.claimNext('host', at(secondDue), at(4_000_000)));
      expect(await repository.requeue(third.attemptId, third.lease.owner, at(3_000_001), options)).toBe('stale');
      expect(await repository.requeue(third.attemptId, third.lease.owner, at(3_000_001), { ...options, generation: 1 })).toBe('terminal');
      expect(await repository.enqueueDiscovered(head(1, 'b'), at(9_000_000))).toMatchObject({ skipped: true });
      expect(await repository.claimNext('host', at(9_000_001), at(10_000_000))).toBeNull();
      expect(await repository.enqueueManual(head(1, 'b'), 'retry', at(9_000_002))).toMatchObject({ firstQueuedAt: at(9_000_002) });
    } finally { db.close(); }
  });

  it('retargets a requeued attempt whose old head already wrote a publication artifact', async () => {
    const { db, repository } = setup();
    try {
      const original = await repository.enqueueDiscovered(head(1, 'a'), at(0));
      const claim = requireClaim(await repository.claimNext('host', at(1), at(1_000)));
      db.prepare(`INSERT OR IGNORE INTO review_stages (attempt_id, stage, ordinal, state)
        VALUES (?, 'publication', 4, 'completed')`).run(original.attemptId);
      db.prepare(`INSERT INTO review_artifacts
        (artifact_id, attempt_id, stage, ordinal, path, content_hash, size_bytes, validated_at)
        VALUES ('artifact', ?, 'publication', 4, '/tmp/review-export.json', 'hash', 1, 1)`).run(original.attemptId);
      expect(await repository.requeue(original.attemptId, claim.lease.owner, at(2), {
        generation: 0, failure: { stage: 'publication', code: 'github-http', message: 'Retry later' },
      } as const)).toBe('requeued');
      const moved = await repository.enqueueDiscovered(head(1, 'b'), at(3));
      expect(moved).toMatchObject({ attemptId: original.attemptId, generation: 1, headSha: head(1, 'b').headSha });
      expect(db.prepare('SELECT COUNT(*) AS count FROM review_artifacts WHERE attempt_id = ?').get(original.attemptId))
        .toEqual({ count: 0 });
    } finally { db.close(); }
  });

  it('stores retired status receipts independently from the applied head', async () => {
    const { db, repository } = setup();
    try {
      const old = await repository.enqueueDiscovered(head(1, 'a'), at(0), false);
      const record = { attemptId: old.attemptId, generation: 0, targetHeadSha: old.headSha, machineId: 'host',
        state: 'pending', description: 'Review queued', externalId: 'old-receipt', syncPending: false, retryAt: null,
        errorSummary: null, syncedState: 'pending', syncedDescription: 'Review queued' } as const;
      await repository.saveStatusSync(record);
      const moved = await repository.enqueueDiscovered(head(1, 'b'), at(1), false);
      expect(await repository.getStatusSync(old.attemptId)).toBeNull();
      await repository.saveStatusSync({ ...record, generation: 1, targetHeadSha: moved.headSha, externalId: 'new-receipt' });
      expect(await repository.getStatusSync(old.attemptId)).toMatchObject({
        generation: 1, targetHeadSha: moved.headSha, externalId: 'new-receipt',
      });
      expect(await repository.getPendingStatusSync(at(2))).toEqual([{ ...record, syncPending: true }]);
      expect(await repository.getStatusSync(old.attemptId, 0, old.headSha)).toEqual({ ...record, syncPending: true });
    } finally { db.close(); }
  });

  it('persists an explicit terminal release and allows a new head to start a cycle', async () => {
    const { db, repository } = setup();
    try {
      const original = await repository.enqueueDiscovered(head(1, 'a'), at(0));
      const claim = requireClaim(await repository.claimNext('host', at(1), at(100)));
      expect(await repository.release(claim.attemptId, claim.lease.owner, 'failed', at(2), {
        generation: 0, terminalFailure: true,
        failure: { stage: 'context', code: 'github-auth', message: 'GitHub denied the request' },
      })).toBe(true);
      expect(await repository.enqueueDiscovered(head(1, 'a'), at(3))).toMatchObject({ attemptId: original.attemptId, skipped: true });
      const newer = await repository.enqueueDiscovered(head(1, 'b'), at(4));
      expect(newer.attemptId).not.toBe(original.attemptId);
      expect(newer.firstQueuedAt).toBe(at(4));
    } finally { db.close(); }
  });

  it('backs off a failed head and permits a manual retry', async () => {
    const { db, repository } = setup();
    try {
      const first = await repository.enqueueDiscovered(head(1, 'a'), at(0));
      const claim = requireClaim(await repository.claimNext('owner', at(1), at(100)));
      expect(await repository.release(first.attemptId, claim.lease.owner, 'failed', at(2))).toBe(true);
      const retried = await repository.enqueueDiscovered(head(1, 'a'), at(3));
      expect(retried.attemptId).toBe(first.attemptId);
      expect(await repository.claimNext('owner', at(4), at(100))).toBeNull();
      expect(db.prepare('SELECT failure_count, next_eligible_at FROM review_heads').get()).toEqual({ failure_count: 1, next_eligible_at: Date.parse(at(2)) + 600_000 });
      const manual = await repository.enqueueManual(head(1, 'a'), 'manual-retry', at(5));
      expect(manual.trigger).toBe('manual');
      expect((await repository.claimNext('owner', at(6), at(100)))?.attemptId).toBe(manual.attemptId);
    } finally { db.close(); }
  });

  it('stops automatic retries of a head whose failure every attempt repeats', async () => {
    const { db, repository } = setup();
    try {
      const first = await repository.enqueueDiscovered(head(1, 'a'), at(0));
      const claim = requireClaim(await repository.claimNext('owner', at(1), at(100)));
      await repository.saveFailure(first.attemptId, { stage: 'context', code: 'diff-too-large', message: "Diff exceeds GitHub's 20,000-line limit" });
      expect(await repository.release(first.attemptId, claim.lease.owner, 'failed', at(2))).toBe(true);
      expect(db.prepare('SELECT failure_count, next_eligible_at FROM review_heads').get()).toEqual({ failure_count: 3, next_eligible_at: null });
      expect(await repository.enqueueDiscovered(head(1, 'a'), at(10_000_000))).toMatchObject({ skipped: true });
      const manual = await repository.enqueueManual(head(1, 'a'), 'manual-retry', at(10_000_001));
      expect((await repository.claimNext('owner', at(10_000_002), at(20_000_000)))?.attemptId).toBe(manual.attemptId);
    } finally { db.close(); }
  });

  it('records a draft head without an attempt and enqueues it when it becomes eligible', async () => {
    const { db, repository } = setup();
    try {
      await repository.recordDraft(head(1, 'a'), at(0));
      expect(db.prepare('SELECT draft, trust_reason FROM review_heads').get()).toEqual({ draft: 1, trust_reason: 'draft' });
      expect(db.prepare('SELECT count(*) AS count FROM review_attempts').get()).toEqual({ count: 0 });
      const attempt = await repository.enqueueDiscovered(head(1, 'a'), at(1));
      expect(db.prepare('SELECT draft, trust_reason FROM review_heads').get()).toEqual({ draft: 0, trust_reason: null });
      expect((await repository.claimNext('owner', at(2), at(100)))?.attemptId).toBe(attempt.attemptId);
    } finally { db.close(); }
  });

  it('round trips a checkpoint and gives manual attempts distinct identities', async () => {
    const { db, repository } = setup();
    try {
      await repository.enqueueDiscovered(head(1, 'a'), at(0));
      const manual = await repository.enqueueManual(head(1, 'a'), 'manual-1', at(1));
      expect(manual.trigger).toBe('manual');
      await expect(repository.enqueueManual(head(1, 'a'), 'manual-1', at(2))).rejects.toThrow();
      await repository.saveCheckpoint(manual.attemptId, 'checks', 0, { done: ['lint'], version: 1 });
      expect(await repository.getCheckpoint(manual.attemptId, 'checks', 0)).toEqual({ done: ['lint'], version: 1 });
    } finally { db.close(); }
  });

  it('writes the stage family and a lane record that a later stage save keeps (Req 4.7)', async () => {
    const { db, repository } = setup();
    try {
      const attempt = await repository.enqueueDiscovered(head(1, 'a'), at(0));
      const row = { attemptId: attempt.attemptId, stage: 'lens:security-privacy', ordinal: 0, state: 'running' as const,
        startedAt: at(1), endedAt: null, outcome: null, errorSummary: null, artifactHash: null, artifactPath: null };
      await repository.saveStage(row);
      const use = { lane: 'ptah-cli:pc-1', model: 'model-a', family: 'anthropic',
        fallback: [{ source: 'pin' as const, lane: 'codex', model: null, reason: 'at-limit' as const }] };
      await repository.saveStageLane(attempt.attemptId, row.stage, 0, use);
      await repository.saveStage({ ...row, state: 'completed', endedAt: at(2), outcome: 'completed' });
      expect(db.prepare(`SELECT family FROM review_stages WHERE attempt_id = ? AND stage = ? AND ordinal = 0`)
        .get(attempt.attemptId, row.stage)).toEqual({ family: 'anthropic' });
      expect(await repository.getCheckpoint(attempt.attemptId, `lane:${row.stage}`, 0)).toEqual({ version: 1, ...use });
      // A lane record never shadows the stage's own checkpoint.
      expect(await repository.getCheckpoint(attempt.attemptId, row.stage, 0)).toBeNull();
    } finally { db.close(); }
  });

  describe('lane run usage', () => {
    const run = (inputTokens: number, costUsd: number | null = 0.25): ReviewLaneRunUsage => ({ inputTokens, outputTokens: 5,
      cacheReadTokens: null, cacheWriteTokens: null, costUsd, model: 'model-a', partial: false });
    const use = (lane: string, family: string | null) => ({ lane, model: 'model-a', family, fallback: [] });
    const stageRow = (attemptId: string, startedAt: string) => ({ attemptId, stage: 'lens:security-privacy', ordinal: 0,
      state: 'running' as const, startedAt, endedAt: null, outcome: null, errorSummary: null, artifactHash: null, artifactPath: null });
    const family = (db: SqliteDatabase, attemptId: string) => db.prepare(`SELECT family FROM review_stages
      WHERE attempt_id = ? AND stage = 'lens:security-privacy' AND ordinal = 0`).get(attemptId);

    it('begins a pending run on a fresh document without touching the family column, then ends it (req 1.1)', async () => {
      const { db, repository } = setup();
      try {
        const attempt = await repository.enqueueDiscovered(head(1, 'a'), at(0));
        await repository.saveStage(stageRow(attempt.attemptId, at(1)));
        await repository.beginStageLaneRun(attempt.attemptId, 'lens:security-privacy', 0);
        expect(await repository.getCheckpoint(attempt.attemptId, 'lane:lens:security-privacy', 0)).toEqual({ version: 1, lane: null,
          model: null, family: null, fallback: [], usage: { runs: [{ inputTokens: null, outputTokens: null, cacheReadTokens: null,
            cacheWriteTokens: null, costUsd: null, model: null, partial: true, ended: false }] } });
        expect(family(db, attempt.attemptId)).toEqual({ family: null });
        await repository.saveStageLane(attempt.attemptId, 'lens:security-privacy', 0, use('codex', 'codex'), run(10));
        expect(await repository.getCheckpoint(attempt.attemptId, 'lane:lens:security-privacy', 0)).toEqual({ version: 1,
          ...use('codex', 'codex'), usage: { runs: [{ ...run(10), ended: true }] } });
        expect(family(db, attempt.attemptId)).toEqual({ family: 'codex' });
      } finally { db.close(); }
    });

    it('ends a begun run with no lane and no usage as no runs and keeps the stored lane (req 1.5)', async () => {
      const { db, repository } = setup();
      try {
        const attempt = await repository.enqueueDiscovered(head(1, 'a'), at(0));
        await repository.saveStage(stageRow(attempt.attemptId, at(1)));
        await repository.saveStageLane(attempt.attemptId, 'lens:security-privacy', 0, use('codex', 'codex'));
        await repository.beginStageLaneRun(attempt.attemptId, 'lens:security-privacy', 0);
        await repository.saveStageLane(attempt.attemptId, 'lens:security-privacy', 0, null);
        expect(await repository.getCheckpoint(attempt.attemptId, 'lane:lens:security-privacy', 0)).toEqual({ version: 1,
          ...use('codex', 'codex'), usage: { runs: [] } });
        expect(family(db, attempt.attemptId)).toEqual({ family: 'codex' });
      } finally { db.close(); }
    });

    it('resets the stored family to null when the new lane has none (req 7.5)', async () => {
      const { db, repository } = setup();
      try {
        const attempt = await repository.enqueueDiscovered(head(1, 'a'), at(0));
        await repository.saveStage(stageRow(attempt.attemptId, at(1)));
        await repository.saveStageLane(attempt.attemptId, 'lens:security-privacy', 0, use('codex', 'codex'), run(1));
        expect(family(db, attempt.attemptId)).toEqual({ family: 'codex' });
        await repository.beginStageLaneRun(attempt.attemptId, 'lens:security-privacy', 0);
        await repository.saveStageLane(attempt.attemptId, 'lens:security-privacy', 0, use('claude', null), run(2));
        expect(family(db, attempt.attemptId)).toEqual({ family: null });
        expect(await repository.getCheckpoint(attempt.attemptId, 'lane:lens:security-privacy', 0))
          .toMatchObject({ lane: 'claude', family: null });
      } finally { db.close(); }
    });

    it('closes only the running row its caller started (F5, A7)', async () => {
      const { db, repository } = setup();
      try {
        const attempt = await repository.enqueueDiscovered(head(1, 'a'), at(0));
        await repository.saveStage(stageRow(attempt.attemptId, at(1)));
        // A new lease owner restarts the same row.
        await repository.saveStage(stageRow(attempt.attemptId, at(2)));
        await repository.closeRunningStage(attempt.attemptId, 'lens:security-privacy', 0, at(1), at(3));
        expect(await repository.getStages(attempt.attemptId)).toEqual([expect.objectContaining({ state: 'running', startedAt: at(2), endedAt: null })]);
        await repository.closeRunningStage(attempt.attemptId, 'lens:security-privacy', 0, at(2), at(4));
        expect(await repository.getStages(attempt.attemptId)).toEqual([expect.objectContaining({ state: 'interrupted', startedAt: at(2),
          endedAt: at(4), errorSummary: null })]);
        // A row that is no longer running stays as it is.
        await repository.saveStage({ ...stageRow(attempt.attemptId, at(5)), state: 'completed', endedAt: at(6), outcome: 'completed' });
        await repository.closeRunningStage(attempt.attemptId, 'lens:security-privacy', 0, at(5), at(7));
        expect((await repository.getStages(attempt.attemptId))[0]).toMatchObject({ state: 'completed', endedAt: at(6) });
      } finally { db.close(); }
    });

    it('marks a full run list overflowed instead of growing it, on begin and on save (F9)', async () => {
      const { db, repository } = setup();
      try {
        const attempt = await repository.enqueueDiscovered(head(1, 'a'), at(0));
        await repository.saveStage(stageRow(attempt.attemptId, at(1)));
        for (let index = 0; index < REVIEW_STAGE_USAGE_RUNS_MAX; index += 1) {
          await repository.beginStageLaneRun(attempt.attemptId, 'lens:security-privacy', 0);
          await repository.saveStageLane(attempt.attemptId, 'lens:security-privacy', 0, use('codex', 'codex'), run(1));
        }
        const stored = async () => (await repository.getCheckpoint(attempt.attemptId, 'lane:lens:security-privacy', 0)) as
          { usage: { runs: unknown[]; overflow?: true } };
        expect((await stored()).usage).toEqual({ runs: Array(REVIEW_STAGE_USAGE_RUNS_MAX).fill({ ...run(1), ended: true }) });
        await repository.beginStageLaneRun(attempt.attemptId, 'lens:security-privacy', 0);
        expect((await stored()).usage.runs).toHaveLength(REVIEW_STAGE_USAGE_RUNS_MAX);
        expect((await stored()).usage.overflow).toBe(true);
        await repository.saveStageLane(attempt.attemptId, 'lens:security-privacy', 0, use('codex', 'codex'), run(1));
        expect((await stored()).usage.runs).toHaveLength(REVIEW_STAGE_USAGE_RUNS_MAX);
        expect((await stored()).usage.overflow).toBe(true);
      } finally { db.close(); }
    });
  });
});
