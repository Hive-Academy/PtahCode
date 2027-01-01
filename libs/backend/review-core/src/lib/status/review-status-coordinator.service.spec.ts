import {
  ReviewStatusUpdateSchema,
  type IReviewStatusPort,
} from '@ptah-extension/review-contracts';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  IReviewRepository,
  ReviewStatusSyncRecord,
} from '../persistence/review-repository.interface';
import type { ReviewQueueAttempt } from '../review-queue.service';
import { ReviewStatusCoordinatorService } from './review-status-coordinator.service';
import { reviewStatusConclusion } from './review-status-conclusion';

const attempt: ReviewQueueAttempt = {
  repo: { owner: 'acme', name: 'repo' },
  prNumber: 4,
  headSha: 'a'.repeat(40),
  attemptId: 'new',
  trigger: 'manual',
  queuedAt: '2026-01-01T00:00:00Z',
};

function fixture() {
  const records = new Map<string, ReviewStatusSyncRecord>();
  const key = (id: string, generation: number, sha: string) =>
    generation === 0 ? id : `${id}/${generation}/${sha}`;
  const repository = Object.assign(Object.create(null) as IReviewRepository, {
    getCurrentAttemptId: jest.fn().mockResolvedValue('new'),
    getStatusSync: jest.fn(
      async (id: string, generation: number, sha: string) =>
        records.get(key(id, generation, sha)) ?? null,
    ),
    getMachineStatusSync: jest.fn(async (machineId: string) =>
      [...records.values()].filter(
        (row) => row.machineId === machineId && row.state === 'pending',
      ),
    ),
    getPendingStatusSync: jest.fn(async () =>
      [...records.values()].filter((row) => row.syncPending),
    ),
    saveStatusSync: jest.fn(async (row: ReviewStatusSyncRecord) => {
      records.set(key(row.attemptId, row.generation, row.targetHeadSha), row);
    }),
    getAttempt: jest.fn(async (id: string) => ({
      attemptId: id,
      repoId: 'acme/repo',
      prNumber: id === 'two' ? 5 : 4,
      headSha: id === 'two' ? 'b'.repeat(40) : attempt.headSha,
      attemptNumber: id === 'new' ? 2 : 1,
      generation: 0,
      state: 'queued',
    })),
  });
  const port = Object.assign(Object.create(null) as IReviewStatusPort, {
    upsertStatus: jest.fn(async (update: { target: object }) => ({
      target: update.target,
      provider: 'commit_status' as const,
      externalId: 'remote',
    })),
    findOwnStatus: jest.fn().mockResolvedValue(null),
    updateProgressComment: jest.fn().mockResolvedValue(undefined),
  });
  const logger = { error: jest.fn() };
  const service = new ReviewStatusCoordinatorService(
    repository,
    port,
    logger as Pick<Logger, 'error'> as Logger,
  );
  return { records, repository, port, logger, service };
}

describe('ReviewStatusCoordinatorService', () => {
  it('replaces the last progress row of a requeued attempt with a paused pending status', async () => {
    const f = fixture();
    await f.service.lensCompleted(attempt, 4, 4);
    await f.service.requeued(attempt, {
      stage: 'publication',
      code: 'github-rate-limit',
      message: 'GitHub requests are deferred',
    });
    expect(f.records.get('new')).toMatchObject({
      state: 'pending',
      description: 'Review paused (GitHub rate limit); automatic retry queued',
    });
    expect(f.port.upsertStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({
        state: 'queued',
        description:
          'Review paused (GitHub rate limit); automatic retry queued',
      }),
      expect.anything(),
    );
    await f.service.requeued(attempt, {
      stage: 'context',
      code: 'git-timeout',
      message: 'reset',
    });
    expect(f.records.get('new')?.description).toBe(
      'Review paused (transient context failure); automatic retry queued',
    );
  });

  it('skips a superseded attempt without publishing', async () => {
    const f = fixture();
    const pending: ReviewStatusSyncRecord = {
      attemptId: 'old',
      generation: 0,
      targetHeadSha: attempt.headSha,
      machineId: f.service.machineId,
      state: 'pending',
      description: 'Review queued',
      externalId: 'remote',
      syncPending: false,
      retryAt: null,
      errorSummary: null,
      syncedState: 'pending',
      syncedDescription: 'Review queued',
    };
    f.records.set('old', pending);
    Object.assign(f.repository, {
      getMachineStatusSync: jest.fn().mockResolvedValue([pending]),
      getAttempt: jest.fn().mockResolvedValue({
        attemptId: 'old',
        repoId: 'acme/repo',
        prNumber: 4,
        headSha: attempt.headSha,
        state: 'cancelled',
        queuedAt: attempt.queuedAt,
      }),
    });
    await f.service.recoverOwnPending();
    expect(f.port.upsertStatus).not.toHaveBeenCalled();
    expect(f.records.get('old')).toMatchObject({
      syncPending: false,
      errorSummary: 'Superseded attempt',
    });
  });

  it.each([
    [
      'interrupted',
      'success',
      'success',
      'No review result after restart or head change; not blocking',
    ],
    [
      'cancelled',
      'success',
      'success',
      'No review result after restart or head change; not blocking',
    ],
    // A finished attempt may hold blocking findings that were never reported, so it stays non-success.
    [
      'completed',
      'error',
      'cancelled',
      'Review result unavailable after restart or head change',
    ],
    [
      'failed',
      'error',
      'cancelled',
      'Review result unavailable after restart or head change',
    ],
  ] as const)(
    'closes a pending row of a %s attempt as %s',
    async (attemptState, rowState, conclusion, description) => {
      const f = fixture();
      const pending: ReviewStatusSyncRecord = {
        attemptId: 'new',
        generation: 0,
        targetHeadSha: attempt.headSha,
        machineId: f.service.machineId,
        state: 'pending',
        description: 'Reviewing… 1/3 lenses',
        externalId: 'remote',
        syncPending: false,
        retryAt: null,
        errorSummary: null,
        syncedState: 'pending',
        syncedDescription: 'Reviewing… 1/3 lenses',
      };
      f.records.set('new', pending);
      Object.assign(f.repository, {
        getMachineStatusSync: jest.fn().mockResolvedValue([pending]),
        getAttempt: jest.fn().mockResolvedValue({
          attemptId: 'new',
          repoId: 'acme/repo',
          prNumber: 4,
          headSha: attempt.headSha,
          state: attemptState,
          queuedAt: attempt.queuedAt,
        }),
      });
      await f.service.recoverOwnPending();
      expect(f.port.upsertStatus).toHaveBeenCalledWith(
        expect.objectContaining({
          state: 'completed',
          conclusion,
          description,
        }),
        expect.anything(),
      );
      expect(f.records.get('new')).toMatchObject({
        state: rowState,
        syncPending: false,
      });
    },
  );

  it('publishes a skipped run as a non-blocking success with its reason', async () => {
    const f = fixture();
    await f.service.skipped(attempt, 'docs-only');
    expect(f.port.upsertStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        state: 'completed',
        conclusion: 'success',
        description: 'Review skipped: docs-only',
      }),
      null,
    );
    expect(f.records.get('new')).toMatchObject({
      state: 'success',
      description: 'Review skipped: docs-only',
      syncPending: false,
    });
    expect(f.port.updateProgressComment).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: attempt.repo,
        prNumber: attempt.prNumber,
        headSha: attempt.headSha,
      }),
      'Review skipped: docs-only',
    );
  });

  it("does not let a superseded skipped attempt overwrite a newer attempt's progress comment", async () => {
    const f = fixture();
    f.repository.getCurrentAttemptId
      .mockResolvedValueOnce('new')
      .mockResolvedValueOnce('newer');
    await f.service.skipped(attempt, 'docs-only');
    expect(f.port.updateProgressComment).not.toHaveBeenCalled();
  });

  it('drops a failed older retry after a newer result was published', async () => {
    const f = fixture();
    f.records.set('old', {
      attemptId: 'old',
      generation: 0,
      targetHeadSha: attempt.headSha,
      machineId: f.service.machineId,
      state: 'pending',
      description: 'Review queued',
      externalId: null,
      syncPending: true,
      retryAt: null,
      errorSummary: 'prior failure',
      syncedState: null,
      syncedDescription: null,
    });
    await f.service.finished(attempt, 'complete', []);
    await f.service.retryDue();
    expect(f.port.upsertStatus).toHaveBeenCalledTimes(1);
    expect(f.records.get('old')?.syncPending).toBe(false);
  });

  it('publishes the latest row when a retry holds a stale snapshot of the same attempt', async () => {
    const f = fixture();
    const stale: ReviewStatusSyncRecord = {
      attemptId: 'new',
      generation: 0,
      targetHeadSha: attempt.headSha,
      machineId: f.service.machineId,
      state: 'pending',
      description: 'Reviewing… 1/3 lenses',
      externalId: 'remote',
      syncPending: true,
      retryAt: null,
      errorSummary: 'prior failure',
      syncedState: null,
      syncedDescription: null,
    };
    f.records.set('new', {
      ...stale,
      state: 'success',
      description: 'No blocking findings',
    });
    f.repository.getPendingStatusSync.mockResolvedValueOnce([stale]);
    await f.service.retryDue();
    expect(f.port.upsertStatus).toHaveBeenCalledTimes(1);
    expect(f.port.upsertStatus).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'completed', conclusion: 'success' }),
      expect.anything(),
    );
    expect(f.records.get('new')).toMatchObject({
      state: 'success',
      syncPending: false,
      syncedState: 'success',
    });
  });

  it('drops a retry whose row a newer write already synced', async () => {
    const f = fixture();
    await f.service.finished(attempt, 'complete', []);
    const synced = f.records.get('new');
    f.repository.getPendingStatusSync.mockResolvedValueOnce([
      {
        ...synced,
        state: 'pending',
        description: 'Review queued',
        syncPending: true,
      } as ReviewStatusSyncRecord,
    ]);
    await f.service.retryDue();
    expect(f.port.upsertStatus).toHaveBeenCalledTimes(1);
    expect(f.records.get('new')).toEqual(synced);
  });

  it('keeps a newer state when an older write of the same attempt is still in flight', async () => {
    const f = fixture();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.port.upsertStatus.mockImplementationOnce(
      async (update: { target: object }) => {
        await held;
        return {
          target: update.target,
          provider: 'commit_status' as const,
          externalId: 'remote',
        };
      },
    );
    const older = f.service.lensCompleted(attempt, 2, 3);
    const newer = f.service.finished(attempt, 'complete', []);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    expect(f.port.upsertStatus).toHaveBeenCalledTimes(1);
    expect(f.records.get('new')?.state).toBe('pending');
    release();
    await Promise.all([older, newer]);
    expect(f.port.upsertStatus).toHaveBeenCalledTimes(2);
    expect(f.port.upsertStatus.mock.calls[0]?.[0]).toMatchObject({
      state: 'in_progress',
      progress: { completedLenses: 2, totalLenses: 3 },
    });
    expect(f.port.upsertStatus.mock.calls[1]?.[0]).toMatchObject({
      state: 'completed',
    });
    expect(f.records.get('new')).toMatchObject({
      state: 'success',
      syncPending: false,
      externalId: 'remote',
    });
  });

  it('publishes a new SHA with its own receipt and closes the retired pending status on its original SHA', async () => {
    const f = fixture();
    await f.service.enqueued(attempt);
    const newer = { ...attempt, headSha: 'b'.repeat(40), generation: 1 };
    f.repository.getAttempt.mockResolvedValue({
      attemptId: attempt.attemptId,
      repoId: 'acme/repo',
      prNumber: 4,
      headSha: newer.headSha,
      attemptNumber: 1,
      generation: 1,
      state: 'queued',
    });
    f.repository.getCurrentAttemptId.mockImplementation(
      async (_repo: unknown, _pr: number, sha: string) =>
        sha === newer.headSha ? newer.attemptId : null,
    );
    await f.service.enqueued(newer);
    await f.service.lensCompleted(attempt, 1, 3);
    await f.service.recoverOwnPending();
    expect(f.port.upsertStatus).toHaveBeenCalledTimes(3);
    expect(f.port.upsertStatus).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        target: expect.objectContaining({ headSha: newer.headSha }),
        state: 'queued',
      }),
      null,
    );
    expect(f.port.upsertStatus).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        target: expect.objectContaining({ headSha: attempt.headSha }),
        state: 'completed',
        conclusion: 'cancelled',
      }),
      expect.objectContaining({ externalId: 'remote' }),
    );
    expect(f.records.get('new')).toMatchObject({
      state: 'error',
      syncPending: false,
    });
    expect(f.records.get(`new/1/${newer.headSha}`)).toMatchObject({
      state: 'pending',
      syncPending: false,
    });
  });

  it('uses the stored target for a due receipt and suppresses a stale generation on a repeated SHA', async () => {
    const f = fixture();
    await f.service.enqueued(attempt);
    const newer = { ...attempt, generation: 2 };
    f.repository.getAttempt.mockResolvedValue({
      attemptId: attempt.attemptId,
      repoId: 'acme/repo',
      prNumber: 4,
      headSha: newer.headSha,
      attemptNumber: 1,
      generation: 2,
      state: 'queued',
    });
    const old = f.records.get('new');
    if (!old) throw new Error('Expected status receipt');
    f.records.set('new', { ...old, syncPending: true });
    await f.service.enqueued(newer);
    await f.service.retryDue();
    expect(f.port.upsertStatus).toHaveBeenCalledTimes(2);
    expect(f.port.upsertStatus).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ state: 'queued' }),
      null,
    );
    expect(f.records.get('new')).toMatchObject({ syncPending: false });
  });

  it('does not touch the progress comment when a complete review already published its own walkthrough', async () => {
    const f = fixture();
    await f.service.finished(attempt, 'complete', []);
    expect(f.port.updateProgressComment).not.toHaveBeenCalled();
  });

  it('does not touch the progress comment when a partial review published its accepted findings', async () => {
    const f = fixture();
    await f.service.finished(attempt, 'partial', [], {
      completedLenses: 2,
      totalLenses: 3,
      published: true,
    });
    expect(f.port.updateProgressComment).not.toHaveBeenCalled();
  });

  it('clears the stale progress comment when a partial review never published', async () => {
    const f = fixture();
    await f.service.finished(attempt, 'partial', [], {
      completedLenses: 1,
      totalLenses: 3,
      published: false,
      interruption: { reason: 'deadline', stage: 'lanes' },
    });
    expect(f.port.updateProgressComment).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: attempt.repo,
        prNumber: attempt.prNumber,
        headSha: attempt.headSha,
      }),
      'Review stopped at lanes (time limit reached): 1 of 3 lenses ran; public result unavailable',
    );
  });

  it('clears the stale progress comment when a review fails before any publication can run', async () => {
    const f = fixture();
    await f.service.finished(attempt, 'failed', []);
    expect(f.port.updateProgressComment).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: attempt.repo,
        prNumber: attempt.prNumber,
        headSha: attempt.headSha,
      }),
      'Review failed before completion',
    );
  });

  it('clears the stale progress comment when a newer head supersedes the attempt', async () => {
    const f = fixture();
    await f.service.finished(attempt, 'cancelled', []);
    expect(f.port.updateProgressComment).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: attempt.repo,
        prNumber: attempt.prNumber,
        headSha: attempt.headSha,
      }),
      'Review cancelled; public result unavailable',
    );
  });

  it('logs and continues when clearing the stale progress comment fails', async () => {
    const f = fixture();
    f.port.updateProgressComment.mockRejectedValueOnce(
      new Error('GitHub comment write failed'),
    );
    await expect(
      f.service.finished(attempt, 'failed', []),
    ).resolves.toBeUndefined();
    expect(f.logger.error).toHaveBeenCalledWith(
      'Review progress comment failed',
      expect.any(Error),
    );
  });

  it("does not let a superseded attempt overwrite a newer attempt's progress comment", async () => {
    const f = fixture();
    f.repository.getCurrentAttemptId
      .mockResolvedValueOnce('new')
      .mockResolvedValueOnce('newer');
    await f.service.finished(attempt, 'failed', []);
    expect(f.port.updateProgressComment).not.toHaveBeenCalled();
  });

  it('cancels a lease-reconciled attempt as a non-blocking success and clears its progress comment', async () => {
    const f = fixture();
    await f.service.cancelled(attempt);
    expect(f.port.upsertStatus).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'completed', conclusion: 'success' }),
      null,
    );
    expect(f.port.updateProgressComment).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: attempt.repo,
        prNumber: attempt.prNumber,
        headSha: attempt.headSha,
      }),
      'Review cancelled; a newer attempt replaced it, or none is eligible; not blocking',
    );
  });

  it("does not let a superseded attempt overwrite a newer attempt's progress comment when cancelling it", async () => {
    const f = fixture();
    f.repository.getCurrentAttemptId
      .mockResolvedValueOnce('new')
      .mockResolvedValueOnce('newer');
    await f.service.cancelled(attempt);
    expect(f.port.updateProgressComment).not.toHaveBeenCalled();
  });

  it('marks a lease-reclaimed attempt pending and replaces its stale progress text', async () => {
    const f = fixture();
    await f.service.leaseReclaimed(attempt);
    expect(f.port.upsertStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        state: 'queued',
        description:
          'Review paused (lease expired after an interrupted run); automatic retry queued',
      }),
      null,
    );
    expect(f.port.updateProgressComment).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: attempt.repo,
        prNumber: attempt.prNumber,
        headSha: attempt.headSha,
      }),
      'Review paused (lease expired after an interrupted run); automatic retry queued',
    );
  });

  it('skips a dry run for both reconciliation notifications', async () => {
    const f = fixture();
    await f.service.cancelled({ ...attempt, dryRun: true });
    await f.service.leaseReclaimed({ ...attempt, dryRun: true });
    expect(f.port.upsertStatus).not.toHaveBeenCalled();
  });

  describe('GitHub refuses the status write', () => {
    const refusal = (code: string, retryAt?: Date) =>
      Object.assign(new Error(`GitHub refused: ${code}`), {
        code,
        ...(retryAt ? { retryAt } : {}),
      });
    const pending = (f: ReturnType<typeof fixture>, id: string): void => {
      f.records.set(id, {
        attemptId: id,
        generation: 0,
        targetHeadSha: `sha-${id}`,
        machineId: f.service.machineId,
        state: 'pending',
        description: 'Review queued',
        externalId: null,
        syncPending: true,
        retryAt: null,
        errorSummary: 'prior failure',
        syncedState: null,
        syncedDescription: null,
      });
    };

    afterEach(() => {
      jest.useRealTimers();
    });

    it('backs a permission failure off for 30 minutes instead of 60 seconds', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const f = fixture();
      f.port.upsertStatus.mockRejectedValueOnce(refusal('permission'));
      await f.service.enqueued(attempt);
      expect(f.records.get('new')).toMatchObject({
        syncPending: true,
        retryAt: '2026-01-01T00:30:00.000Z',
      });
    });

    it('makes one GitHub request for many pending rows while the block lasts', async () => {
      const f = fixture();
      // Each old attempt owns its own head, so none of them counts as superseded.
      f.repository.getAttempt.mockImplementation(async (id: string) => ({
        attemptId: id,
        repoId: 'acme/repo',
        prNumber: 4,
        headSha: id === 'new' ? attempt.headSha : `sha-${id}`,
        attemptNumber: 1,
        generation: 0,
        state: 'queued',
      }));
      f.repository.getCurrentAttemptId.mockImplementation(
        async (_repo: unknown, _pr: number, sha: string) =>
          sha === attempt.headSha ? 'new' : sha.replace('sha-', ''),
      );
      f.port.upsertStatus.mockRejectedValue(refusal('permission'));
      await f.service.enqueued(attempt);
      pending(f, 'old-1');
      pending(f, 'old-2');
      await f.service.retryDue();
      expect(f.port.upsertStatus).toHaveBeenCalledTimes(1);
      expect(f.records.get('old-1')).toMatchObject({ syncPending: true });
      expect(f.records.get('old-1')?.retryAt).toBe(
        f.records.get('new')?.retryAt,
      );
    });

    it('logs the same refusal once per quiet window, even when the block ends sooner', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const f = fixture();
      // A rate-limit block is only 60 s, so the request is repeated well inside the quiet window.
      f.port.upsertStatus.mockRejectedValue(
        refusal('rate-limit', new Date('2026-01-01T00:01:00Z')),
      );
      await f.service.enqueued(attempt);
      jest.setSystemTime(new Date('2026-01-01T00:02:00Z'));
      await f.service.lensCompleted(attempt, 1, 3);
      expect(f.port.upsertStatus).toHaveBeenCalledTimes(2);
      expect(f.logger.error).toHaveBeenCalledTimes(1);
      expect(f.logger.error).toHaveBeenCalledWith(
        'Review status sync failed',
        expect.any(Error),
      );
      jest.setSystemTime(new Date('2026-01-01T00:11:00Z'));
      await f.service.finished(attempt, 'complete', []);
      expect(f.port.upsertStatus).toHaveBeenCalledTimes(3);
      expect(f.logger.error).toHaveBeenCalledTimes(2);
    });

    it('does not shorten a held block when a later refusal from a concurrent head is shorter', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const f = fixture();
      const other = {
        ...attempt,
        attemptId: 'two',
        prNumber: 5,
        headSha: 'b'.repeat(40),
      };
      f.repository.getCurrentAttemptId.mockImplementation(
        async (_repo: unknown, _pr: number, sha: string) =>
          sha === attempt.headSha ? 'new' : 'two',
      );
      const settle: Array<(error: Error) => void> = [];
      f.port.upsertStatus.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            settle.push(reject);
          }),
      );
      const first = f.service.enqueued(attempt);
      const second = f.service.enqueued(other);
      await jest.advanceTimersByTimeAsync(0);
      expect(settle).toHaveLength(2);
      settle[0]?.(refusal('permission'));
      await first;
      settle[1]?.(refusal('rate-limit', new Date('2026-01-01T00:01:00Z')));
      await second;
      expect(f.records.get('two')?.retryAt).toBe('2026-01-01T00:30:00.000Z');
      f.port.upsertStatus.mockClear();
      jest.setSystemTime(new Date('2026-01-01T00:05:00Z'));
      await f.service.lensCompleted(attempt, 1, 3);
      expect(f.port.upsertStatus).not.toHaveBeenCalled();
    });

    it('keeps the in-memory throttle maps bounded', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const f = fixture();
      f.port.upsertStatus.mockRejectedValue(
        refusal('rate-limit', new Date('2026-01-01T00:01:00Z')),
      );
      await f.service.enqueued(attempt);
      jest.setSystemTime(new Date('2026-01-01T01:00:00Z'));
      f.port.upsertStatus.mockRejectedValue(refusal('timeout'));
      await f.service.lensCompleted(attempt, 1, 3);
      const internals = f.service as unknown as {
        blocked: Map<string, unknown>;
        lastLogged: Map<string, number>;
      };
      expect(internals.blocked.size).toBe(0);
      expect(internals.lastLogged.size).toBe(1);
    });

    it('tries again after the block ends and clears it on success', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const f = fixture();
      f.port.upsertStatus.mockRejectedValueOnce(refusal('permission'));
      await f.service.enqueued(attempt);
      jest.setSystemTime(new Date('2026-01-01T00:31:00Z'));
      await f.service.finished(attempt, 'complete', []);
      expect(f.port.upsertStatus).toHaveBeenCalledTimes(2);
      expect(f.records.get('new')).toMatchObject({
        syncPending: false,
        syncedState: 'success',
      });
    });

    it('waits until the rate-limit reset GitHub reports, capped at one hour', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const f = fixture();
      f.port.upsertStatus.mockRejectedValueOnce(
        refusal('rate-limit', new Date('2026-01-01T00:10:00Z')),
      );
      await f.service.enqueued(attempt);
      expect(f.records.get('new')?.retryAt).toBe('2026-01-01T00:10:00.000Z');
      const g = fixture();
      g.port.upsertStatus.mockRejectedValueOnce(
        refusal('rate-limit', new Date('2026-01-02T00:00:00Z')),
      );
      await g.service.enqueued(attempt);
      expect(g.records.get('new')?.retryAt).toBe('2026-01-01T01:00:00.000Z');
    });

    it('keeps the 60 second retry for failures that are not a refusal', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const f = fixture();
      f.port.upsertStatus.mockRejectedValueOnce(refusal('timeout'));
      await f.service.enqueued(attempt);
      expect(f.records.get('new')?.retryAt).toBe('2026-01-01T00:01:00.000Z');
      await f.service.finished(attempt, 'complete', []);
      expect(f.port.upsertStatus).toHaveBeenCalledTimes(2);
    });
  });

  describe('a status text over the 140 character limit', () => {
    const longest = {
      completedLenses: 0,
      totalLenses: 12,
      salvagedLenses: 12,
      published: true,
      withheldFindings: 12,
      unverifiedSeverities: ['Critical', 'Major', 'Minor', 'Nitpick'],
      interruption: { reason: 'heartbeat-failed', stage: 'verification' },
    } as const;

    /** The real adapter parses with this schema before it writes; a long text fails it. */
    function strictPort(f: ReturnType<typeof fixture>) {
      f.port.upsertStatus.mockImplementation(async (update) => {
        ReviewStatusUpdateSchema.parse(update);
        return {
          target: update.target,
          provider: 'commit_status' as const,
          externalId: 'remote',
        };
      });
    }

    it('sends the longest partial conclusion, severity first, and stores the same text', async () => {
      const f = fixture();
      strictPort(f);
      // Without the fix this text goes to the schema as it is, and the schema refuses it.
      expect(
        reviewStatusConclusion('partial', ['Critical'], longest).description
          .length,
      ).toBeGreaterThan(140);
      await f.service.finished(attempt, 'partial', ['Critical'], longest);
      const stored = f.records.get('new');
      expect(stored?.description.length).toBeLessThanOrEqual(140);
      expect(
        stored?.description.startsWith(
          'Critical finding; review stopped at verification',
        ),
      ).toBe(true);
      expect(stored?.syncPending).toBe(false);
      const sent = f.port.upsertStatus.mock.calls[0][0] as unknown as {
        description: string;
      };
      expect(sent.description).toBe(stored?.description);
      expect(stored?.syncedDescription).toBe(sent.description);
    });

    it('writes no second status when the same text is sent again', async () => {
      const f = fixture();
      strictPort(f);
      await f.service.finished(attempt, 'partial', ['Critical'], longest);
      await f.service.finished(attempt, 'partial', ['Critical'], longest);
      expect(f.port.upsertStatus).toHaveBeenCalledTimes(1);
    });

    it('sends an old stored record that is over the limit, shortened, and does not fail at every retry', async () => {
      const f = fixture();
      strictPort(f);
      const long = `Critical finding; review stopped at verification (lease heartbeat write failed): no lens finished; partial output of 12 lenses was reviewed; accepted findings are posted; 12 withheld; unverified: Critical, Major, Minor, Nitpick`;
      expect(long.length).toBeGreaterThan(140);
      f.records.set('new', {
        attemptId: 'new',
        generation: 0,
        targetHeadSha: attempt.headSha,
        machineId: f.service.machineId,
        state: 'failure',
        description: long,
        externalId: null,
        syncPending: true,
        retryAt: null,
        errorSummary: 'Invalid status update',
        syncedState: null,
        syncedDescription: null,
      });
      await f.service.retryDue();
      expect(f.port.upsertStatus).toHaveBeenCalledTimes(1);
      const stored = f.records.get('new');
      expect(stored?.syncPending).toBe(false);
      expect(stored?.description.length).toBeLessThanOrEqual(140);
      expect(
        stored?.description.startsWith('Critical finding; review stopped'),
      ).toBe(true);
      expect(
        (
          f.port.upsertStatus.mock.calls[0][0] as unknown as {
            description: string;
          }
        ).description,
      ).toBe(stored?.description);
      expect(stored?.syncedDescription).toBe(stored?.description);
    });
  });

  it('logs retry persistence failure at the coordinator boundary', async () => {
    const f = fixture();
    f.port.upsertStatus.mockRejectedValueOnce(new Error('remote unavailable'));
    f.repository.saveStatusSync
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('sqlite unavailable'));
    await expect(f.service.enqueued(attempt)).resolves.toBeUndefined();
    expect(f.logger.error).toHaveBeenCalledWith(
      'Review status retry persistence failed',
      expect.any(Error),
    );
  });
});
