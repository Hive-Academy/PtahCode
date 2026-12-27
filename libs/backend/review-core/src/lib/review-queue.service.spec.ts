import { ReviewQueueService, type IReviewQueueRepository, type IReviewMentionQueueRepository, type ReviewMentionDecision, type ReviewMentionDecisionResult, type ReviewQueueAttempt, type ReviewQueueClaim, type ReviewQueueHead, type ReviewReconciledAttempt, type ReviewRequeueResult } from './review-queue.service';
import type { ReviewStatusCoordinatorService } from './status/review-status-coordinator.service';

const head = (sha: string): ReviewQueueHead => ({ repo: { owner: 'Hive-Academy', name: 'PtahCode' }, prNumber: 42, headSha: sha });
const first = head('a'.repeat(40));
const second = head('b'.repeat(40));
const logger = { info: jest.fn() };

class FakeRepository implements IReviewQueueRepository {
  attempts: Array<ReviewQueueAttempt & { status: 'queued' | 'running' | 'superseded' | 'done'; leaseOwner?: string }> = [];
  expired = 0;
  reconciledAttempts: ReviewReconciledAttempt[] = [];
  async recordDraft(): Promise<void> { return; }
  async enqueueDiscovered(value: ReviewQueueHead, queuedAt: string, dryRun: boolean): Promise<ReviewQueueAttempt> {
    const existing = this.attempts.find((attempt) => attempt.prNumber === value.prNumber && attempt.status === 'queued');
    if (existing) { existing.headSha = value.headSha; return existing; }
    const attempt = { ...value, attemptId: `poll-${this.attempts.length}`, trigger: 'poll' as const, queuedAt, dryRun, status: 'queued' as const };
    this.attempts.push(attempt);
    return attempt;
  }
  async enqueueManual(value: ReviewQueueHead, attemptId: string, queuedAt: string, dryRun?: boolean): Promise<ReviewQueueAttempt> {
    if (this.attempts.some((a) => a.attemptId === attemptId)) throw new Error('Duplicate attempt');
    const attempt = { ...value, attemptId, trigger: 'manual' as const, queuedAt, dryRun, status: 'queued' as const };
    this.attempts.push(attempt);
    return attempt;
  }
  async claimNext(owner: string, _now: string, expiresAt: string, _maxConcurrentPrs?: number): Promise<ReviewQueueClaim | null> {
    const attempt = this.attempts.find((a) => a.status === 'queued');
    if (!attempt) return null;
    attempt.status = 'running'; attempt.leaseOwner = owner;
    return { ...attempt, lease: { owner, expiresAt } };
  }
  async heartbeat(attemptId: string, owner: string): Promise<boolean> {
    return this.attempts.some((a) => a.attemptId === attemptId && a.leaseOwner === owner && a.status === 'running');
  }
  async release(attemptId: string, owner: string): Promise<boolean> {
    const attempt = this.attempts.find((a) => a.attemptId === attemptId && a.leaseOwner === owner && a.status === 'running');
    if (!attempt) return false;
    attempt.status = 'done'; return true;
  }
  requeue = jest.fn<Promise<ReviewRequeueResult>, Parameters<NonNullable<IReviewQueueRepository['requeue']>>>().mockResolvedValue('requeued');
  async reconcileExpiredLeases(): Promise<ReviewReconciledAttempt[]> { this.expired++; return this.reconciledAttempts; }
}

describe('ReviewQueueService', () => {
  it('forwards the scan snapshot and clock and notifies status once for an accepted mention', async () => {
    const queuedAt = '2026-01-01T00:00:03.000Z';
    const expected = { enabledAtMs: Date.parse(queuedAt) - 2000, watermarkMs: null, dryRun: true };
    const decision: ReviewMentionDecision = {
      head: first, expected, kind: 'complete', scanStartedAtMs: Date.parse(queuedAt) - 1000,
      candidates: [{ commentId: 1, createdAtMs: expected.enabledAtMs, disposition: 'authorized' }],
    };
    const attempt: ReviewQueueAttempt = { ...first, attemptId: 'mention-1', trigger: 'mention', queuedAt, dryRun: true };
    const decideMention = jest.fn<Promise<ReviewMentionDecisionResult>, Parameters<IReviewMentionQueueRepository['decideMention']>>()
      .mockResolvedValueOnce({ kind: 'accepted', commentId: 1, attempt })
      .mockResolvedValueOnce({ kind: 'consumed' })
      .mockResolvedValueOnce({ kind: 'stale' });
    const repository = Object.assign(new FakeRepository(), {
      decideMention,
      getMentionScanState: jest.fn().mockResolvedValue(expected),
      getMentionReceiptIds: jest.fn().mockResolvedValue(new Set([1])),
    } satisfies IReviewMentionQueueRepository);
    const enqueued = jest.fn().mockRejectedValue(new Error('status unavailable'));
    const status = { enqueued } as unknown as ReviewStatusCoordinatorService;
    const clock = { now: () => new Date(queuedAt) };
    const queue = new ReviewQueueService(repository, clock, logger, status);

    expect(new ReviewQueueService(new FakeRepository(), clock, logger).supportsMentionReviews()).toBe(false);
    expect(queue.supportsMentionReviews()).toBe(true);
    expect(await queue.getMentionScanState(first)).toEqual(expected);
    expect(await queue.getMentionReceiptIds(first, [1, 2])).toEqual(new Set([1]));
    await expect(queue.decideMention({ ...decision, head: { ...first, headSha: 'bad' } })).rejects.toThrow('Invalid review queue head');
    expect(await queue.decideMention(decision)).toEqual({ kind: 'accepted', commentId: 1, attempt });
    expect(await queue.decideMention(decision)).toEqual({ kind: 'consumed' });
    expect(await queue.decideMention(decision)).toEqual({ kind: 'stale' });
    expect(decideMention.mock.calls).toEqual([[decision, queuedAt], [decision, queuedAt], [decision, queuedAt]]);
    expect(enqueued).toHaveBeenCalledTimes(1);
    expect(enqueued).toHaveBeenCalledWith(attempt);
  });

  it('returns the same queued intent after discovery retargets it', async () => {
    const repo = new FakeRepository();
    const queue = new ReviewQueueService(repo, { now: () => new Date('2026-01-01T00:00:00Z') }, logger);
    expect(await queue.discover(first)).toEqual(await queue.discover(first));
    expect(repo.attempts).toHaveLength(1);
    await queue.discover(second);
    expect(repo.attempts[0]).toMatchObject({ attemptId: 'poll-0', status: 'queued' });
    expect((await queue.claim('worker', 1000))?.headSha).toBe(second.headSha);
  });
  it('keeps manual attempts distinct and protects lease ownership', async () => {
    const repo = new FakeRepository();
    const queue = new ReviewQueueService(repo, { now: () => new Date('2026-01-01T00:00:00Z') }, logger);
    await queue.retry(first, 'manual-1');
    await queue.retry(first, 'manual-2');
    expect(repo.attempts.map((a) => a.attemptId)).toEqual(['manual-1', 'manual-2']);
    const claim = await queue.claim('worker', 1000);
    expect(claim?.lease.expiresAt).toBe('2026-01-01T00:00:01.000Z');
    expect(await queue.heartbeat('manual-2', 'other', 1000)).toBe(false);
    expect(await queue.release('manual-2', 'other', 'succeeded')).toBe(false);
  });
  it('passes the cap and requeue timing to persistence', async () => {
    const repo = new FakeRepository();
    const claim = jest.spyOn(repo, 'claimNext');
    const now = '2026-01-01T00:00:00.000Z';
    const queue = new ReviewQueueService(repo, { now: () => new Date(now) }, logger);
    await queue.claim('worker', 1000);
    expect(claim).toHaveBeenLastCalledWith('worker', now, '2026-01-01T00:00:01.000Z', 2);
    await queue.claim('worker', 1000, 1);
    expect(claim).toHaveBeenLastCalledWith('worker', now, '2026-01-01T00:00:01.000Z', 1);
    expect(() => queue.claim('worker', 1000, 9)).toThrow();
    const options = { generation: 1, failure: { stage: 'context', code: 'git-timeout', message: 'Git timed out' } } as const;
    await expect(queue.requeue('attempt', 'lease', options)).resolves.toBe('requeued');
    expect(repo.requeue).toHaveBeenCalledWith('attempt', 'lease', now, options);
  });

  it('reconciles startup heads regardless of cron window', async () => {
    const repo = new FakeRepository();
    const queue = new ReviewQueueService(repo, { now: () => new Date('2026-01-01T00:00:00Z') }, logger);
    expect(await queue.reconcileStartup([first])).toBe(1);
    expect(repo.expired).toBe(1);
    expect(repo.attempts).toHaveLength(1);
  });
  it('queues only the latest supplied head for each PR after an outage', async () => {
    const repo = new FakeRepository();
    const queue = new ReviewQueueService(repo, { now: () => new Date('2026-01-01T00:00:00Z') }, logger);
    expect(await queue.reconcileStartup([first, second])).toBe(1);
    expect(repo.attempts.map((attempt) => attempt.headSha)).toEqual([second.headSha]);
  });

  it('notifies status for each lease-reconciled attempt, by disposition, and survives a failed notification', async () => {
    const repo = new FakeRepository();
    const cancelledAttempt: ReviewReconciledAttempt = { ...first, attemptId: 'a1', trigger: 'poll', queuedAt: '2026-01-01T00:00:00Z', disposition: 'cancelled' };
    const requeuedAttempt: ReviewReconciledAttempt = { ...second, attemptId: 'a2', trigger: 'poll', queuedAt: '2026-01-01T00:00:00Z', disposition: 'requeued' };
    repo.reconciledAttempts = [cancelledAttempt, requeuedAttempt];
    const cancelled = jest.fn().mockRejectedValueOnce(new Error('status unavailable'));
    const leaseReclaimed = jest.fn().mockResolvedValue(undefined);
    const status = { cancelled, leaseReclaimed } as unknown as ReviewStatusCoordinatorService;
    const queue = new ReviewQueueService(repo, { now: () => new Date('2026-01-01T00:00:00Z') }, logger, status);

    await expect(queue.reconcileStartup([])).resolves.toBe(0);

    expect(cancelled).toHaveBeenCalledWith(cancelledAttempt);
    expect(leaseReclaimed).toHaveBeenCalledWith(requeuedAttempt);
    expect(logger.info).toHaveBeenCalledWith('Review lease reconciliation succeeded, but its status notification failed');
  });
});
