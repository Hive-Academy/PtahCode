import {
  GitHubReviewError,
  ReviewPublicationStaleHeadError,
} from '@ptah-extension/review-github';
import { RepoIdentitySchema } from '@ptah-extension/review-contracts';
import { Logger } from '@ptah-extension/vscode-core';
import {
  MIGRATIONS,
  SqliteConnectionService,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import {
  CandidateFindingSchema,
  type IGitHubReviewPort,
} from '@ptah-extension/review-contracts';
import {
  ReviewOrchestratorService,
  ReviewPollDisabledError,
} from './review-orchestrator.service';
import { ReviewMentionScanner } from './review-mention-scanner.service';
import {
  ReviewQueueService,
  type ReviewQueueClaim,
} from './review-queue.service';
import { ReviewPolicyService } from './review-policy.service';
import type {
  IReviewRepository,
  ReviewStageRecord,
} from './persistence/review-repository.interface';
import type { IReviewSettingsStore } from './persistence/review-settings.store';
import { SqliteReviewRepository } from './persistence/sqlite-review.repository';
import { DiscoveryStageRunner } from './stages/discovery-stage.runner';
import {
  ContextStageRunner,
  type ContextStageResult,
} from './stages/context-stage.runner';
import { TriageStageRunner } from './stages/triage-stage.runner';
import { LensStageRunner } from './stages/lens-stage.runner';
import { VerificationStageRunner } from './stages/verification-stage.runner';
import { PublicationStageRunner } from './stages/publication-stage.runner';
import { ReviewWorktreeService } from './context/review-worktree.service';
import { ReviewStatusCoordinatorService } from './status/review-status-coordinator.service';
import { reviewStatusConclusion } from './status/review-status-conclusion';
import { ReviewLaneSelectionService } from './lanes/review-lane-selection.service';
import { ReviewLaneAdmissionService } from './lanes/review-lane-admission.service';
import { ReviewLaneAttempt } from './lanes/review-lane-attempt';
import {
  ReviewLaneRunner,
  type ReviewLaneResult,
} from './lanes/review-lane.runner';
import {
  UNKNOWN_LANE_RUN_USAGE,
  type ReviewLaneRunUsage,
} from './lanes/review-lane-usage';

const sha = 'a'.repeat(40);
const networkError = new GitHubReviewError(
  'http',
  'GitHub request failed',
  undefined,
  undefined,
  [],
  undefined,
  'network',
);
const claim: ReviewQueueClaim = {
  repo: { owner: 'Hive-Academy', name: 'PtahCode' },
  prNumber: 1,
  headSha: sha,
  attemptId: 'attempt-1',
  generation: 3,
  trigger: 'poll',
  queuedAt: '2026-11-03T00:00:00Z',
  lease: { owner: 'worker:claim-1', expiresAt: '2026-11-03T01:00:00Z' },
};
const contextValue: ContextStageResult = {
  attemptRoot: '/attempt',
  coverage: [],
  promptInput: {
    headSha: sha,
    title: '',
    body: '',
    diff: '',
    comments: '',
    fileContent: '',
    deterministicEvidence: '',
    repositoryRules: '',
  },
};
const settings = {
  repositories: [
    {
      owner: 'Hive-Academy',
      name: 'PtahCode',
      enabled: true,
      dryRun: true,
      publicationPaused: false,
    },
  ],
  maintainerLogins: ['maintainer'],
  pollMinutes: 10,
  globalPublicationPaused: false,
  fallbackFamilies: [],
  laneCapPerPr: 6,
  confidenceFloor: 0.8,
  maxNewInline: 10,
};

function fixture(
  withStatuses = false,
  queueStore?: ConstructorParameters<typeof ReviewQueueService>[0],
) {
  const stages = new Map<string, ReviewStageRecord>();
  const checkpoints = new Map<string, unknown>();
  const key = (id: string, name: string, ordinal: number) =>
    id === claim.attemptId ? `${name}:${ordinal}` : `${id}:${name}:${ordinal}`;
  const repository: IReviewRepository = {
    getLastReviewedHead: jest.fn().mockResolvedValue(null),
    getOpenFailures: jest.fn().mockResolvedValue([]),
    getLastPollAt: jest.fn().mockResolvedValue(null),
    recordPoll: jest.fn(),
    saveFailure: jest.fn(),
    enqueueDiscovered: jest.fn(),
    enqueueManual: jest.fn(),
    recordDraft: jest.fn(),
    claimNext: jest.fn().mockResolvedValueOnce(claim).mockResolvedValue(null),
    heartbeat: jest.fn(),
    release: jest.fn().mockResolvedValue(true),
    reconcileExpiredLeases: jest.fn().mockResolvedValue(0),
    getAttempt: jest.fn(),
    getCurrentAttemptId: jest.fn().mockResolvedValue(claim.attemptId),
    getStages: async (id) =>
      [...stages.values()].filter((row) => row.attemptId === id),
    saveStage: async (row) => {
      stages.set(key(row.attemptId, row.stage, row.ordinal), row);
    },
    saveCheckpoint: async (id, name, ordinal, data) => {
      checkpoints.set(key(id, name, ordinal), data);
    },
    getCheckpoint: async (id, name, ordinal) =>
      checkpoints.get(key(id, name, ordinal)) ?? null,
    beginStageLaneRun: jest.fn().mockResolvedValue(undefined),
    saveStageLane: jest.fn().mockResolvedValue(undefined),
    // Mirrors the SQLite guard: only the `running` row this owner started is closed.
    closeRunningStage: jest.fn(
      async (
        id: string,
        name: string,
        ordinal: number,
        startedAt: string,
        endedAt: string,
      ) => {
        const row = stages.get(key(id, name, ordinal));
        if (row?.state === 'running' && row.startedAt === startedAt)
          stages.set(key(id, name, ordinal), {
            ...row,
            state: 'interrupted',
            endedAt,
          });
      },
    ),
    getStatusSync: jest.fn().mockResolvedValue(null),
    saveStatusSync: jest.fn(),
    getPendingStatusSync: jest.fn().mockResolvedValue([]),
    getMachineStatusSync: jest.fn().mockResolvedValue([]),
    syncFindingResolution: jest.fn().mockResolvedValue(false),
  };
  // With a queue store, the real queue and its lease guards run; the spies only observe the calls.
  const queue = queueStore
    ? new ReviewQueueService(
        queueStore,
        { now: () => new Date() },
        { info: jest.fn() },
      )
    : (Object.create(ReviewQueueService.prototype) as ReviewQueueService);
  const claimMock = jest.spyOn(queue, 'claim');
  const heartbeat = jest.spyOn(queue, 'heartbeat');
  const requeue = jest.spyOn(queue, 'requeue');
  const release = jest.spyOn(queue, 'release');
  if (!queueStore) {
    claimMock.mockImplementation(async () =>
      repository.claimNext('worker', '', ''),
    );
    heartbeat.mockResolvedValue(true);
    requeue.mockResolvedValue('requeued');
    release.mockResolvedValue(true);
    jest.spyOn(queue, 'reconcileStartup').mockResolvedValue(0);
  }
  const discovery = Object.create(
    DiscoveryStageRunner.prototype,
  ) as DiscoveryStageRunner;
  const discover = jest.spyOn(discovery, 'run').mockResolvedValue(1);
  const context = Object.create(
    ContextStageRunner.prototype,
  ) as ContextStageRunner;
  const contextRun = jest.spyOn(context, 'run').mockResolvedValue(contextValue);
  const triage = Object.create(
    TriageStageRunner.prototype,
  ) as TriageStageRunner;
  const triageRun = jest
    .spyOn(triage, 'run')
    .mockResolvedValue({ status: 'partial', reason: 'no-confirmed-room' });
  const lenses = Object.create(LensStageRunner.prototype) as LensStageRunner;
  const lensRun = jest.spyOn(lenses, 'run').mockResolvedValue([]);
  const lensReadCheckpoints = jest
    .spyOn(lenses, 'readCheckpointedResults')
    .mockResolvedValue([]);
  const verification = Object.create(
    VerificationStageRunner.prototype,
  ) as VerificationStageRunner;
  const verificationRun = jest.spyOn(verification, 'run').mockResolvedValue([]);
  const publication = Object.create(
    PublicationStageRunner.prototype,
  ) as PublicationStageRunner;
  const publicationRun = jest.spyOn(publication, 'run').mockResolvedValue({
    artifactPath: '/attempt/out/review-preview.md',
    exportPath: '/attempt/out/review-export.json',
    acceptedCount: 0,
    suppressedCount: 0,
  });
  const github: IGitHubReviewPort = {
    getPull: jest.fn().mockResolvedValue({
      number: 1,
      headSha: sha,
      baseSha: 'b'.repeat(40),
      state: 'open',
      draft: false,
      authorLogin: 'maintainer',
      headRepoId: 1,
      baseRepoId: 1,
      headIsFork: false,
    }),
    getDiff: jest.fn(),
    listOpenPulls: jest.fn(),
    listOwnIssueComments: jest.fn(),
    listOwnReviewsAndThreads: jest.fn(),
    upsertWalkthrough: jest.fn(),
    createCommentReview: jest.fn(),
    replyToFinding: jest.fn(),
  };
  const logger = Object.create(Logger.prototype) as Logger;
  jest.spyOn(logger, 'error').mockImplementation(() => undefined);
  jest.spyOn(logger, 'info').mockImplementation(() => undefined);
  jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const worktree = Object.create(
    ReviewWorktreeService.prototype,
  ) as ReviewWorktreeService;
  const releaseSource = jest
    .spyOn(worktree, 'releaseSource')
    .mockResolvedValue(true);
  const listAttemptSources = jest
    .spyOn(worktree, 'listAttemptSources')
    .mockResolvedValue([]);
  const prune = jest.spyOn(worktree, 'prune').mockResolvedValue(undefined);
  const settingsStore = {
    getSettings: jest.fn().mockResolvedValue(settings),
    updateSettings: jest.fn(),
    listRepositories: jest.fn(),
    setPublicationPause: jest.fn(),
    getLiveGate: jest.fn(),
    setLiveGate: jest.fn(),
  } as jest.Mocked<IReviewSettingsStore>;
  const statuses = Object.create(
    ReviewStatusCoordinatorService.prototype,
  ) as ReviewStatusCoordinatorService;
  jest.spyOn(statuses, 'claimed').mockResolvedValue(undefined);
  jest.spyOn(statuses, 'lensCompleted').mockResolvedValue(undefined);
  const finished = jest
    .spyOn(statuses, 'finished')
    .mockResolvedValue(undefined);
  const skippedStatus = jest
    .spyOn(statuses, 'skipped')
    .mockResolvedValue(undefined);
  const laneSelection = Object.create(
    ReviewLaneSelectionService.prototype,
  ) as ReviewLaneSelectionService;
  const laneAttempt = new ReviewLaneAttempt({
    source: { list: jest.fn(), listModels: jest.fn(), modelBlocked: jest.fn() },
    settings: { get: jest.fn() },
    clock: { now: () => 0, setTimeout, clearTimeout },
    logger: { warn: jest.fn() },
  });
  const beginAttempt = jest
    .spyOn(laneSelection, 'beginAttempt')
    .mockReturnValue(laneAttempt);
  const mentionScanner = Object.create(
    ReviewMentionScanner.prototype,
  ) as ReviewMentionScanner;
  const scan = jest.spyOn(mentionScanner, 'scan').mockResolvedValue(undefined);
  const coordinator = new ReviewOrchestratorService(
    discovery,
    context,
    triage,
    lenses,
    verification,
    publication,
    queue,
    new ReviewPolicyService(),
    repository,
    github,
    {
      resolve: async () => ({ repoRoot: '/repo', attemptsRoot: '/attempts' }),
      settings: async () => settings,
      baseConfig: async () => null,
    },
    logger,
    settingsStore,
    worktree,
    laneSelection,
    withStatuses ? statuses : undefined,
    mentionScanner,
  );
  return {
    heartbeat,
    requeue,
    beginAttempt,
    laneAttempt,
    releaseSource,
    listAttemptSources,
    prune,
    settingsStore,
    coordinator,
    finished,
    stages,
    checkpoints,
    repository,
    logger,
    claimMock,
    release,
    discover,
    contextRun,
    triageRun,
    lensRun,
    lensReadCheckpoints,
    verificationRun,
    publicationRun,
    github,
    scan,
    statuses,
    skippedStatus,
  };
}

describe('ReviewOrchestratorService', () => {
  it('passes strict repository identities during thread sync', async () => {
    const f = fixture();
    jest.mocked(f.github.listOpenPulls).mockImplementation(async (repo) => {
      RepoIdentitySchema.parse(repo);
      return {
        items: [{ number: 1 }] as never,
        nextPage: null,
        etag: null,
        notModified: false,
      };
    });
    jest
      .mocked(f.github.listOwnReviewsAndThreads)
      .mockImplementation(async (repo) => {
        RepoIdentitySchema.parse(repo);
        return {
          items: [
            {
              threads: [
                {
                  body: '<!-- ptah-review:finding:01ARZ3NDEKTSV4RRFFQ69G5FAV -->',
                  resolved: true,
                },
              ],
            },
          ] as never,
          nextPage: null,
          etag: null,
          notModified: false,
        };
      });
    jest
      .mocked(f.repository.syncFindingResolution)
      .mockImplementation(async (repo) => {
        RepoIdentitySchema.parse(repo);
        return true;
      });
    expect(await f.coordinator.syncThreads()).toBe(1);
    expect(f.repository.syncFindingResolution).toHaveBeenCalled();
    expect(f.github.listOwnReviewsAndThreads).toHaveBeenCalled();
    expect(f.logger.error).not.toHaveBeenCalled();
  });
  describe('claim pool', () => {
    const second: ReviewQueueClaim = {
      ...claim,
      prNumber: 2,
      attemptId: 'attempt-2',
      generation: 5,
      lease: { ...claim.lease, owner: 'worker:claim-2' },
    };
    const third: ReviewQueueClaim = {
      ...second,
      prNumber: 3,
      attemptId: 'attempt-3',
      generation: 7,
      lease: { ...claim.lease, owner: 'worker:claim-3' },
    };

    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it.each([2, 1])(
      'runs up to %i PRs and refills a free slot',
      async (cap) => {
        const f = fixture(true);
        f.claimMock
          .mockReset()
          .mockResolvedValueOnce(claim)
          .mockResolvedValueOnce(second)
          .mockResolvedValueOnce(third)
          .mockResolvedValue(null);
        if (cap === 1)
          f.settingsStore.getSettings.mockResolvedValue({
            ...settings,
            maxConcurrentPrs: 1,
          });
        f.beginAttempt
          .mockReturnValueOnce(f.laneAttempt)
          .mockReturnValueOnce({} as ReviewLaneAttempt);
        const contexts = new Map<string, () => void>();
        f.contextRun.mockImplementation(
          (current) =>
            new Promise((resolve) => {
              contexts.set(current.attemptId, () =>
                resolve({
                  ...contextValue,
                  attemptRoot: '/' + current.attemptId,
                  coverage: [],
                }),
              );
            }),
        );
        f.release.mockRejectedValueOnce(new Error('attempt release failed'));

        const run = f.coordinator.drain('worker', Date.now() + 60_000);
        await jest.advanceTimersByTimeAsync(0);
        expect([...contexts.keys()]).toEqual(
          cap === 2 ? [claim.attemptId, second.attemptId] : [claim.attemptId],
        );
        expect(f.claimMock).toHaveBeenCalledWith('worker', 60_000, cap);
        await expect(
          f.coordinator.drain('other', Date.now() + 60_000),
        ).resolves.toBe(0);

        contexts.get(claim.attemptId)?.();
        await jest.advanceTimersByTimeAsync(0);
        expect(contexts.has(second.attemptId)).toBe(true);
        expect(contexts.has(third.attemptId)).toBe(cap === 2);
        contexts.get(second.attemptId)?.();
        await jest.advanceTimersByTimeAsync(0);
        expect(contexts.has(third.attemptId)).toBe(true);
        contexts.get(third.attemptId)?.();
        await expect(run).resolves.toBe(3);
        expect(f.logger.error).toHaveBeenCalledWith(
          'Review job finalization failed',
          new Error('attempt release failed'),
        );
        expect(f.finished.mock.calls.map(([current]) => current)).toEqual([
          second,
          third,
        ]);
        expect(
          f.publicationRun.mock.calls.map(([current, context]) => [
            current.attemptId,
            context.attemptRoot,
          ]),
        ).toEqual(
          [claim, second, third].map((current) => [
            current.attemptId,
            '/' + current.attemptId,
          ]),
        );
        expect(f.lensRun.mock.calls[0][3]).not.toBe(f.lensRun.mock.calls[1][3]);
        expect(f.verificationRun.mock.calls[1][4]).toBe(
          f.lensRun.mock.calls[1][3],
        );
      },
    );

    it.each([1_000, 65_000])(
      'claims work that becomes eligible after %i ms while another job owns the drain',
      async (dueIn) => {
        const f = fixture();
        const startedAt = Date.now();
        const deadline = startedAt + 60_000;
        const dueAt = startedAt + dueIn;
        let claimedSecond = false;
        f.claimMock
          .mockReset()
          .mockResolvedValueOnce(claim)
          .mockImplementation(async () => {
            if (Date.now() < dueAt || claimedSecond) return null;
            claimedSecond = true;
            return second;
          });
        let finishFirst!: () => void;
        f.contextRun.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishFirst = () => resolve(contextValue);
            }),
        );
        const run = f.coordinator.drain('worker', deadline);
        await jest.advanceTimersByTimeAsync(dueIn);
        expect(f.contextRun.mock.calls.map(([current]) => current)).toEqual([
          claim,
        ]);
        await jest.advanceTimersByTimeAsync(10_000);
        expect(f.contextRun.mock.calls.map(([current]) => current)).toEqual([
          claim,
          second,
        ]);
        expect(f.release.mock.calls.map(([id]) => id)).toEqual([
          second.attemptId,
        ]);

        if (Date.now() < deadline)
          await jest.advanceTimersByTimeAsync(deadline - Date.now());
        const claimsBeforeFinish = f.claimMock.mock.calls.length;
        finishFirst();
        await expect(run).resolves.toBe(2);
        await jest.advanceTimersByTimeAsync(20_000);
        expect(f.claimMock).toHaveBeenCalledTimes(claimsBeforeFinish);
      },
    );

    it('cancels the refill timer on abort and waits for the owned job', async () => {
      const f = fixture();
      let finish!: () => void;
      f.contextRun.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(contextValue);
          }),
      );
      const controller = new AbortController();
      const stopped = jest.fn();
      const run = f.coordinator
        .drain('worker', Date.now() + 60_000, controller.signal)
        .then(stopped);
      await jest.advanceTimersByTimeAsync(0);
      expect(f.claimMock).toHaveBeenCalledTimes(2);
      const timers = jest.getTimerCount();

      controller.abort();
      await jest.advanceTimersByTimeAsync(0);
      // The refill timer is cancelled; the attempt's abort grace timer starts in its place.
      expect(jest.getTimerCount()).toBe(timers);
      expect(stopped).not.toHaveBeenCalled();
      finish();
      await run;
      expect(stopped).toHaveBeenCalledWith(1);
      expect(f.claimMock).toHaveBeenCalledTimes(2);
      expect(f.release).not.toHaveBeenCalled();
    });

    it('logs a sanitized claim error and waits a refill interval before retrying', async () => {
      const f = fixture();
      f.claimMock
        .mockReset()
        .mockRejectedValue(
          new Error('queue failed with ghp_123456789012345678901234'),
        );
      const run = f.coordinator.drain('worker', Date.now() + 15_000);
      await jest.advanceTimersByTimeAsync(9_999);
      expect(f.claimMock).toHaveBeenCalledTimes(1);
      const [label, logged] = jest.mocked(f.logger.error).mock.calls[0];
      expect(label).toBe('Review queue claim failed');
      expect(String(logged)).not.toContain('ghp_');

      await jest.advanceTimersByTimeAsync(1);
      expect(f.claimMock).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(5_000);
      await expect(run).resolves.toBe(0);
      expect(f.claimMock).toHaveBeenCalledTimes(2);
    });

    it('waits for both owned jobs after shutdown and stops claiming', async () => {
      const f = fixture();
      f.claimMock
        .mockReset()
        .mockResolvedValueOnce(claim)
        .mockResolvedValueOnce(second)
        .mockResolvedValueOnce(third);
      const contextResolvers: Array<() => void> = [];
      f.contextRun.mockImplementation(
        () =>
          new Promise((resolve) =>
            contextResolvers.push(() => resolve(contextValue)),
          ),
      );
      const shutdown = new AbortController();
      const stopped = jest.fn();
      const run = f.coordinator
        .drain('worker', Date.now() + 60_000, shutdown.signal)
        .then(stopped);

      await jest.advanceTimersByTimeAsync(0);
      expect(contextResolvers).toHaveLength(2);
      shutdown.abort();
      expect(
        f.contextRun.mock.calls.every(([, , signal]) => signal?.aborted),
      ).toBe(true);
      contextResolvers[0]();
      await jest.advanceTimersByTimeAsync(0);
      expect(stopped).not.toHaveBeenCalled();
      contextResolvers[1]();
      await run;
      expect(stopped).toHaveBeenCalledWith(2);
      expect(f.claimMock).toHaveBeenCalledTimes(2);
      expect(f.release).not.toHaveBeenCalled();
    });

    it('aborts only the attempt whose claim token was lost', async () => {
      const f = fixture();
      f.claimMock
        .mockReset()
        .mockResolvedValueOnce(claim)
        .mockResolvedValueOnce(second)
        .mockResolvedValue(null);
      f.heartbeat.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      const contextResolvers: Array<() => void> = [];
      f.contextRun.mockImplementation(
        () =>
          new Promise((resolve) =>
            contextResolvers.push(() => resolve(contextValue)),
          ),
      );
      const run = f.coordinator.drain('worker', Date.now() + 10_000);

      await jest.advanceTimersByTimeAsync(20_000);
      expect(f.heartbeat.mock.calls).toEqual([
        [claim.attemptId, claim.lease.owner, 60_000],
        [second.attemptId, second.lease.owner, 60_000],
      ]);
      expect(
        f.contextRun.mock.calls.map(([, , signal]) => signal?.aborted),
      ).toEqual([true, false]);
      contextResolvers.forEach((resolve) => resolve());
      await expect(run).resolves.toBe(2);
      expect(f.claimMock.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(f.release.mock.calls.map(([id]) => id)).toEqual([
        second.attemptId,
      ]);
      expect(f.publicationRun.mock.calls.map(([current]) => current)).toEqual([
        second,
      ]);
    });

    it('survives one failed heartbeat write and aborts after a second consecutive one', async () => {
      const f = fixture();
      f.heartbeat
        .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
        .mockResolvedValueOnce(true)
        .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
        .mockRejectedValueOnce(new Error('SQLITE_BUSY'));
      let resolveContext: (() => void) | undefined;
      f.contextRun.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveContext = () => resolve(contextValue);
          }),
      );
      const run = f.coordinator.drain('worker', Date.now() + 10_000);

      await jest.advanceTimersByTimeAsync(60_000);
      expect(f.contextRun.mock.calls[0][2]?.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(20_000);
      expect(f.contextRun.mock.calls[0][2]?.aborted).toBe(true);
      resolveContext?.();
      await run;
      // The lease may still be held after failed writes; the owner-guarded release ends the attempt as partial.
      expect(f.release).toHaveBeenCalledWith(
        claim.attemptId,
        claim.lease.owner,
        'partial',
        { generation: claim.generation },
      );
    });
  });

  describe('final state', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('ends an attempt whose stage ignores its signal within the attempt deadline, as a labelled partial', async () => {
      const f = fixture(true);
      // A publication that never settles (e.g. a write stuck behind a GitHub deferral) and ignores its signal.
      f.publicationRun.mockImplementation(() => new Promise(() => undefined));
      let ended = false;
      const run = f.coordinator
        .drain('worker', Date.now() + 10_000)
        .then(() => {
          ended = true;
        });
      await jest.advanceTimersByTimeAsync(90 * 60_000 + 60_000 + 1);
      expect(ended).toBe(true);
      expect(f.release).toHaveBeenCalledWith(
        claim.attemptId,
        claim.lease.owner,
        'partial',
        { generation: claim.generation },
      );
      expect(f.finished).toHaveBeenCalledWith(
        claim,
        'partial',
        [],
        expect.objectContaining({
          published: false,
          interruption: { reason: 'deadline', stage: 'publication' },
        }),
      );
      await run;
    });

    it('writes a final status after consecutive heartbeat write failures while the lease is still held', async () => {
      const f = fixture(true);
      f.heartbeat
        .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
        .mockRejectedValueOnce(new Error('SQLITE_BUSY'));
      let resolveContext: (() => void) | undefined;
      f.contextRun.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveContext = () => resolve(contextValue);
          }),
      );
      const run = f.coordinator.drain('worker', Date.now() + 10_000);
      await jest.advanceTimersByTimeAsync(40_000);
      expect(f.contextRun.mock.calls[0][2]?.aborted).toBe(true);
      resolveContext?.();
      await run;
      expect(f.release).toHaveBeenCalledWith(
        claim.attemptId,
        claim.lease.owner,
        'partial',
        { generation: claim.generation },
      );
      // A repeated write failure never confirmed the lease was gone, so it is reported distinctly
      // from a server-confirmed loss even though both abort the same way.
      expect(f.finished).toHaveBeenCalledWith(
        claim,
        'partial',
        [],
        expect.objectContaining({
          interruption: { reason: 'heartbeat-failed', stage: 'context' },
        }),
      );
    });

    it('recovers checkpointed lens coverage when the attempt deadline passes while the lens stage is still resolving', async () => {
      const f = fixture(true);
      let resolveLenses: (() => void) | undefined;
      f.lensRun.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveLenses = () => resolve([]);
          }),
      );
      f.lensReadCheckpoints.mockResolvedValue([
        {
          lens: 'correctness-lifecycle',
          result: {
            status: 'completed',
            family: 'correctness',
            output: { findings: [] },
          },
        },
      ] as never);
      const run = f.coordinator.drain('worker', Date.now() + 10_000);
      // The stage's own 60-minute budget expires while `run` is still pending; it then resolves with
      // whatever lenses it finished, but the retry wrapper discards that value on the now-expired budget.
      await jest.advanceTimersByTimeAsync(60 * 60_000 + 1);
      resolveLenses?.();
      await run;
      expect(f.lensReadCheckpoints).toHaveBeenCalledWith(claim.attemptId);
      expect(f.finished).toHaveBeenCalledWith(
        claim,
        'partial',
        [],
        expect.objectContaining({
          completedLenses: 1,
          totalLenses: 1,
          published: false,
        }),
      );
    });

    it('releases an abandoned attempt on the real SQLite queue after its last lease renewal would have expired', async () => {
      const Database = require('better-sqlite3') as new (
        path: string,
      ) => SqliteDatabase;
      const db = new Database(':memory:');
      db.pragma('foreign_keys = ON');
      for (const version of [65, 66, 67, 68, 69, 74, 83, 102]) {
        const migration = MIGRATIONS.find((entry) => entry.version === version);
        if (!migration?.sql)
          throw new Error('Review migration missing: ' + version);
        db.exec(migration.sql);
      }
      const sqliteLogger = Object.create(Logger.prototype) as Logger;
      sqliteLogger.info = jest.fn();
      const connection = new SqliteConnectionService(':memory:', sqliteLogger);
      Object.defineProperty(connection, 'db', { value: db });
      const store = new SqliteReviewRepository(connection, sqliteLogger);
      const queued = await store.enqueueDiscovered(
        { repo: claim.repo, prNumber: claim.prNumber, headSha: sha },
        new Date().toISOString(),
      );
      const f = fixture(true, store);
      // Beats at 20 s and 40 s fail, so the lease from the claim (0 s) ends at 60 s and the attempt aborts at 40 s.
      f.heartbeat
        .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
        .mockRejectedValueOnce(new Error('SQLITE_BUSY'));
      // The context stage ignores its signal, so only the grace period (60 s, ending at 100 s) ends the attempt.
      f.contextRun.mockImplementation(() => new Promise(() => undefined));
      let ended = false;
      const run = f.coordinator
        .drain('worker', Date.now() + 10_000)
        .then(() => {
          ended = true;
        });
      await jest.advanceTimersByTimeAsync(100_000 + 1);
      expect(ended).toBe(true);
      await run;
      expect(f.release).toHaveBeenCalledTimes(1);
      await expect(f.release.mock.results[0].value).resolves.toBe(true);
      expect(
        db
          .prepare(
            'SELECT state, result_status AS resultStatus FROM review_attempts WHERE attempt_id = ?',
          )
          .get(queued.attemptId),
      ).toEqual({ state: 'completed', resultStatus: 'partial' });
      expect(f.finished).toHaveBeenCalledWith(
        expect.objectContaining({ attemptId: queued.attemptId }),
        'partial',
        [],
        expect.objectContaining({
          interruption: { reason: 'heartbeat-failed', stage: 'context' },
        }),
      );
    });

    it('leaves the attempt to lease reconciliation when the grace-period renewal itself throws', async () => {
      const f = fixture(true);
      // Beats at 20 s and 40 s fail; the grace-period renewal (the third call) also throws.
      f.heartbeat
        .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
        .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
        .mockRejectedValueOnce(new Error('SQLITE_BUSY'));
      f.contextRun.mockImplementation(() => new Promise(() => undefined));
      let ended = false;
      const run = f.coordinator
        .drain('worker', Date.now() + 10_000)
        .then(() => {
          ended = true;
        });
      await jest.advanceTimersByTimeAsync(100_000 + 1);
      expect(ended).toBe(true);
      await run;
      // A renewal that throws never extended the lease, so release/requeue must not be attempted
      // against a lease already known to be unextended: reconcileExpiredLeases owns it from here.
      expect(f.release).not.toHaveBeenCalled();
      expect(f.requeue).not.toHaveBeenCalled();
      expect(f.finished).not.toHaveBeenCalled();
    });

    it('replaces the last progress status when a transient failure requeues the attempt', async () => {
      const f = fixture(true);
      const requeued = jest
        .spyOn(f.statuses, 'requeued')
        .mockResolvedValue(undefined);
      const failure = new GitHubReviewError(
        'rate-limit',
        'GitHub requests are deferred',
        new Date(Date.now() + 2 * 60 * 60_000),
        403,
      );
      f.publicationRun.mockRejectedValue(failure);
      const run = f.coordinator.drain('worker', Date.now() + 10_000);
      await jest.advanceTimersByTimeAsync(5 * 60_000);
      await run;
      expect(f.requeue).toHaveBeenCalledWith(
        claim.attemptId,
        claim.lease.owner,
        expect.objectContaining({
          failure: {
            stage: 'publication',
            code: 'github-rate-limit',
            message: 'GitHub requests are deferred',
          },
        }),
      );
      expect(f.finished).not.toHaveBeenCalled();
      expect(requeued).toHaveBeenCalledWith(claim, {
        stage: 'publication',
        code: 'github-rate-limit',
        message: 'GitHub requests are deferred',
      });
    });
  });

  describe('stage retry', () => {
    it('replays discovery before marking a successful poll', async () => {
      const f = fixture();
      f.discover.mockRejectedValueOnce(networkError);
      await expect(f.coordinator.pollAndRecord(claim.repo)).resolves.toBe(1);
      expect(f.discover.mock.calls).toEqual([
        [claim.repo, expect.any(AbortSignal)],
        [claim.repo, f.discover.mock.calls[0][1]],
      ]);
      expect(f.repository.recordPoll).toHaveBeenCalledTimes(1);
      expect(f.repository.recordPoll).toHaveBeenCalledWith(claim.repo, true);
    });

    it.each([
      'contextRun',
      'lensRun',
      'verificationRun',
      'publicationRun',
    ] as const)(
      'replays a transient %s error and publishes without repeating earlier stages',
      async (stage) => {
        const f = fixture();
        f[stage].mockRejectedValueOnce(networkError);
        await f.coordinator.drain('worker', Date.now() + 60_000);
        expect(f[stage]).toHaveBeenCalledTimes(2);
        expect(f.contextRun).toHaveBeenCalledTimes(
          stage === 'contextRun' ? 2 : 1,
        );
        expect(f.triageRun).toHaveBeenCalledTimes(1);
        expect(f.publicationRun).toHaveBeenCalledTimes(
          stage === 'publicationRun' ? 2 : 1,
        );
        expect(f.requeue).not.toHaveBeenCalled();
      },
    );

    it('propagates typed infrastructure errors from the lane and reuses completed lenses on replay', async () => {
      const f = fixture();
      const clock = { now: Date.now, setTimeout, clearTimeout };
      const gateway = {
        list: async () => ({
          lanes: [
            {
              id: 'lane',
              label: 'Lane',
              family: 'codex',
              limitState: 'confirmed-room' as const,
            },
          ],
          maxConcurrentAgents: 4,
        }),
        listModels: async () => ({}),
        modelBlocked: () => false,
        spawn: jest
          .fn()
          .mockResolvedValue({ usage: UNKNOWN_LANE_RUN_USAGE(false) }),
      };
      const prepare = jest
        .fn()
        .mockResolvedValueOnce('clean')
        .mockRejectedValueOnce(networkError)
        .mockResolvedValue('clean');
      const lane = new ReviewLaneRunner(
        gateway,
        {
          prepare,
          sourceChecksum: async () => 'clean',
          clearOutput: jest.fn(),
          readOutput: async () =>
            JSON.stringify({
              schemaVersion: 1,
              headSha: sha,
              findings: [],
              coverage: [],
            }),
        },
        clock,
        new ReviewLaneAdmissionService(clock),
        f.logger,
        {
          resolve: jest.fn(),
          baseConfig: jest.fn(),
          settings: async () => settings,
        },
      );
      f.beginAttempt.mockReturnValue(
        new ReviewLaneAttempt({
          source: gateway,
          clock,
          logger: f.logger,
          settings: { get: async () => ({ pool: [], pins: {} }) },
        }),
      );
      const lenses = new LensStageRunner(lane, f.repository);
      f.lensRun.mockImplementation(lenses.run.bind(lenses));

      await f.coordinator.drain('worker', Date.now() + 60_000);
      expect(f.lensRun).toHaveBeenCalledTimes(2);
      expect(prepare).toHaveBeenCalledTimes(5);
      expect(gateway.spawn).toHaveBeenCalledTimes(4);
      expect(
        f.publicationRun.mock.calls[0][2].map(({ result }) => result.status),
      ).toEqual(Array(4).fill('completed'));
      expect(f.requeue).not.toHaveBeenCalled();
    });

    it.each(['requeued', 'terminal', 'stale'] as const)(
      'honours a server due time outside the stage window when requeue is %s',
      async (outcome) => {
        const f = fixture(true);
        const dueAt = new Date(Date.now() + 2 * 60 * 60_000);
        f.verificationRun.mockRejectedValueOnce(
          new GitHubReviewError('rate-limit', 'wait', dueAt, 429),
        );
        f.requeue.mockResolvedValueOnce(outcome);
        await f.coordinator.drain('worker', Date.now() + 60_000);
        expect(f.verificationRun).toHaveBeenCalledTimes(1);
        expect(f.stages.get('verification:3')?.state).toBe('interrupted');
        expect(f.requeue).toHaveBeenCalledWith(
          claim.attemptId,
          claim.lease.owner,
          {
            generation: claim.generation,
            rateLimitDueAt: dueAt.toISOString(),
            failure: {
              stage: 'verification',
              code: 'github-rate-limit',
              message: 'wait',
            },
          },
        );
        expect(f.release).not.toHaveBeenCalled();
        expect(f.finished).toHaveBeenCalledTimes(
          outcome === 'terminal' ? 1 : 0,
        );
        expect(f.releaseSource).toHaveBeenCalledTimes(
          outcome === 'terminal' ? 1 : 0,
        );
      },
    );

    it('supersedes a stale publication target without requeueing or recording failure', async () => {
      const f = fixture();
      f.publicationRun.mockRejectedValueOnce(
        new ReviewPublicationStaleHeadError(
          claim.headSha,
          claim.generation,
          'b'.repeat(40),
        ),
      );
      await f.coordinator.drain('worker', Date.now() + 60_000);
      expect(f.publicationRun).toHaveBeenCalledTimes(1);
      expect(f.requeue).not.toHaveBeenCalled();
      expect(f.release).toHaveBeenCalledWith(
        claim.attemptId,
        claim.lease.owner,
        'superseded',
        { generation: claim.generation },
      );
    });
  });

  describe('guard failures', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('retries a transient network error and continues on the second pull', async () => {
      const f = fixture();
      const controller = new AbortController();
      jest.mocked(f.github.getPull).mockRejectedValueOnce(networkError);
      f.contextRun.mockImplementationOnce(async () => {
        controller.abort();
        return contextValue;
      });
      const run = f.coordinator.drain(
        'worker',
        Date.now() + 60_000,
        controller.signal,
      );
      await jest.advanceTimersByTimeAsync(0);
      expect(f.github.getPull).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1000);
      await run;
      expect(f.github.getPull).toHaveBeenCalledTimes(2);
      expect(f.contextRun).toHaveBeenCalledTimes(1);
      expect(f.release.mock.calls.some((call) => call[3]?.failure)).toBe(false);
    });

    it.each([
      [
        'timeout',
        new GitHubReviewError('timeout', 'GitHub request timed out'),
        'GitHub request timed out',
      ],
      [
        'http 503',
        new GitHubReviewError('http', 'GitHub request failed', undefined, 503),
        'GitHub request failed',
      ],
    ])(
      'exhausts two transient %s errors and records the last failure',
      async (_label, error, message) => {
        const f = fixture();
        jest
          .mocked(f.github.getPull)
          .mockRejectedValueOnce(networkError)
          .mockRejectedValueOnce(error);
        const run = f.coordinator.drain('worker', Date.now() + 60_000);
        await jest.advanceTimersByTimeAsync(0);
        await jest.advanceTimersByTimeAsync(1000);
        await run;
        expect(f.github.getPull).toHaveBeenCalledTimes(2);
        expect(f.requeue).toHaveBeenCalledWith(
          claim.attemptId,
          claim.lease.owner,
          {
            generation: claim.generation,
            failure: { stage: 'other', code: 'github-http', message },
            rateLimitDueAt: expect.any(String),
          },
        );
        expect(
          Date.parse(f.requeue.mock.calls[0][2].rateLimitDueAt ?? ''),
        ).toBeGreaterThan(Date.now());
        expect(f.release).not.toHaveBeenCalled();
        expect(f.releaseSource).not.toHaveBeenCalled();
      },
    );

    it.each([
      [
        new GitHubReviewError('authentication', 'authentication failed'),
        'github-auth',
      ],
      [new GitHubReviewError('permission', 'permission denied'), 'github-auth'],
      [
        new GitHubReviewError('http', 'not found', undefined, 404),
        'github-http',
      ],
      [
        new GitHubReviewError('http', 'not acceptable', undefined, 406),
        'github-http',
      ],
    ])('does not retry non-transient %s', async (error, code) => {
      const f = fixture();
      jest.mocked(f.github.getPull).mockRejectedValueOnce(error);
      await f.coordinator.drain('worker', Date.now() + 60_000);
      expect(f.github.getPull).toHaveBeenCalledTimes(1);
      expect(f.logger.warn).not.toHaveBeenCalled();
      expect(f.release).toHaveBeenCalledWith(
        claim.attemptId,
        claim.lease.owner,
        'failed',
        {
          generation: claim.generation,
          terminalFailure: true,
          failure: { stage: 'other', code, message: error.message },
        },
      );
      expect(f.requeue).not.toHaveBeenCalled();
    });

    it('stops retrying when aborted during backoff', async () => {
      const f = fixture();
      const controller = new AbortController();
      jest.mocked(f.github.getPull).mockRejectedValue(networkError);
      const run = f.coordinator.drain(
        'worker',
        Date.now() + 60_000,
        controller.signal,
      );
      await jest.advanceTimersByTimeAsync(0);
      controller.abort();
      await run;
      await jest.advanceTimersByTimeAsync(5000);
      expect(f.github.getPull).toHaveBeenCalledTimes(1);
      expect(f.release.mock.calls.some((call) => call[3]?.failure)).toBe(false);
      // Shutdown leaves the partial attempt for resume rather than releasing it.
      expect(f.release).not.toHaveBeenCalled();
    });

    it('stops an in-flight pull on abort without saving a failure', async () => {
      const f = fixture();
      const controller = new AbortController();
      jest.mocked(f.github.getPull).mockImplementationOnce(
        (_repo, _number, signal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () =>
              reject(
                new GitHubReviewError('timeout', 'GitHub request aborted'),
              ),
            );
          }),
      );
      const run = f.coordinator.drain(
        'worker',
        Date.now() + 60_000,
        controller.signal,
      );
      await jest.advanceTimersByTimeAsync(0);
      controller.abort();
      await run;
      expect(f.github.getPull).toHaveBeenCalledTimes(1);
      expect(f.github.getPull).toHaveBeenCalledWith(
        claim.repo,
        claim.prNumber,
        expect.objectContaining({ aborted: true }),
      );
      expect(f.release.mock.calls.some((call) => call[3]?.failure)).toBe(false);
    });

    it('records a guard failure after triage as other', async () => {
      const f = fixture();
      const pull = jest.mocked(f.github.getPull);
      const normal = await pull(claim.repo, claim.prNumber);
      pull
        .mockClear()
        .mockResolvedValueOnce(normal)
        .mockResolvedValueOnce(normal)
        .mockRejectedValueOnce(
          new GitHubReviewError('http', 'not found', undefined, 404),
        );
      await f.coordinator.drain('worker', Date.now() + 60_000);
      expect(f.triageRun).toHaveBeenCalled();
      expect(f.release.mock.calls[0][3]?.failure).toEqual({
        stage: 'other',
        code: 'github-http',
        message: 'not found',
      });
    });

    it('restores the lanes stage after a successful guard', async () => {
      const f = fixture();
      f.lensRun.mockRejectedValueOnce(new Error('lane failed'));
      await f.coordinator.drain('worker', Date.now() + 60_000);
      expect(f.release.mock.calls[0][3]?.failure).toEqual({
        stage: 'lanes',
        code: 'lane-failed',
        message: 'lane failed',
      });
    });

    it.each(['UND_ERR_CONNECT_TIMEOUT', 'unsafe https://example.test/path'])(
      'logs only a safe cause code: %s',
      async (causeCode) => {
        const f = fixture();
        const error = Object.assign(
          new GitHubReviewError('http', 'not found', undefined, 404),
          {
            cause: Object.assign(new TypeError('fetch failed'), {
              cause: Object.assign(
                new Error('secret https://example.test/private'),
                { code: causeCode },
              ),
            }),
          },
        );
        jest.mocked(f.github.getPull).mockRejectedValueOnce(error);
        await f.coordinator.drain('worker', Date.now() + 60_000);
        const calls = jest.mocked(f.logger.error).mock.calls;
        const context = calls[0][1];
        if (causeCode === 'UND_ERR_CONNECT_TIMEOUT')
          expect(context).toEqual(expect.objectContaining({ causeCode }));
        else
          expect(context).toEqual(
            expect.objectContaining({ causeCode: 'TypeError' }),
          );
        expect(JSON.stringify(calls)).not.toContain('https://example.test');
        expect(JSON.stringify(calls)).not.toContain('secret');
      },
    );
  });
  it('releases the source after lease release even when status completion throws', async () => {
    const f = fixture(true);
    f.finished.mockRejectedValueOnce(new Error('status unavailable'));
    await expect(f.coordinator.drain('worker', Date.now() + 500)).resolves.toBe(
      1,
    );
    expect(f.logger.error).toHaveBeenCalledWith(
      'Review job finalization failed',
      new Error('status unavailable'),
    );
    expect(f.release).toHaveBeenCalled();
    expect(f.releaseSource).toHaveBeenCalledWith(
      claim.repo,
      '/repo',
      '/attempts',
      claim.attemptId,
    );
  });
  it('does not save a failure when shutdown aborts an in-flight attempt', async () => {
    const f = fixture();
    const controller = new AbortController();
    f.contextRun.mockImplementationOnce(async () => {
      controller.abort();
      throw new Error('shutdown');
    });
    await f.coordinator.drain('worker', Date.now() + 500, controller.signal);
    expect(f.release.mock.calls.some((call) => call[3]?.failure)).toBe(false);
    expect(f.release).not.toHaveBeenCalled();
    expect(f.releaseSource).not.toHaveBeenCalled();
  });

  it('removes the source worktree of an attempt after it is released', async () => {
    const f = fixture();
    await f.coordinator.drain('worker', Date.now() + 500);
    expect(f.release).toHaveBeenCalledWith(
      claim.attemptId,
      claim.lease.owner,
      expect.any(String),
      { generation: claim.generation },
    );
    expect(f.releaseSource).toHaveBeenCalledWith(
      claim.repo,
      '/repo',
      '/attempts',
      claim.attemptId,
    );
    expect(f.release.mock.invocationCallOrder[0]).toBeLessThan(
      f.releaseSource.mock.invocationCallOrder[0],
    );
  });

  it('keeps the source worktree when the lease was lost and release did not apply', async () => {
    const f = fixture();
    f.release.mockResolvedValueOnce(false);
    await f.coordinator.drain('worker', Date.now() + 500);
    expect(f.releaseSource).not.toHaveBeenCalled();
  });

  it('removes the source worktree of a failed attempt and contains a cleanup failure', async () => {
    const f = fixture();
    f.contextRun.mockRejectedValueOnce(new Error('No space left on device'));
    f.releaseSource.mockRejectedValueOnce(
      new Error('Review source removal failed'),
    );
    await expect(f.coordinator.drain('worker', Date.now() + 500)).resolves.toBe(
      1,
    );
    expect(f.release).toHaveBeenCalledWith(
      claim.attemptId,
      claim.lease.owner,
      'failed',
      expect.objectContaining({ terminalFailure: true }),
    );
    expect(f.releaseSource).toHaveBeenCalledTimes(1);
    expect(f.logger.error).toHaveBeenCalledWith(
      'Review attempt source cleanup failed',
      new Error('Review source removal failed'),
    );
  });

  it('startup sweep removes sources of ended attempts only', async () => {
    const f = fixture();
    f.listAttemptSources.mockResolvedValueOnce([
      'done',
      'failed',
      'cancelled',
      'running',
      'queued',
      'unknown',
    ]);
    const states: Record<string, string> = {
      done: 'completed',
      failed: 'failed',
      cancelled: 'cancelled',
      running: 'running',
      queued: 'queued',
    };
    jest
      .mocked(f.repository.getAttempt)
      .mockImplementation(async (id) =>
        states[id]
          ? ({ attemptId: id, state: states[id] } as Awaited<
              ReturnType<IReviewRepository['getAttempt']>
            >)
          : null,
      );
    await expect(f.coordinator.releaseEndedSources()).resolves.toBe(3);
    expect(f.listAttemptSources).toHaveBeenCalledWith(
      claim.repo,
      '/repo',
      '/attempts',
    );
    expect(f.releaseSource.mock.calls.map((call) => call[3])).toEqual([
      'done',
      'failed',
      'cancelled',
    ]);
    expect(f.prune).toHaveBeenCalledWith(claim.repo, '/repo');
  });

  it('startup sweep continues after one attempt fails and never throws', async () => {
    const f = fixture();
    f.listAttemptSources.mockResolvedValueOnce(['a', 'b']);
    jest
      .mocked(f.repository.getAttempt)
      .mockImplementation(
        async (id) =>
          ({ attemptId: id, state: 'completed' }) as Awaited<
            ReturnType<IReviewRepository['getAttempt']>
          >,
      );
    f.releaseSource.mockRejectedValueOnce(new Error('busy'));
    await expect(f.coordinator.releaseEndedSources()).resolves.toBe(1);
    expect(f.releaseSource.mock.calls.map((call) => call[3])).toEqual([
      'a',
      'b',
    ]);
    f.listAttemptSources.mockRejectedValueOnce(
      new Error('Git worktree list failed'),
    );
    await expect(f.coordinator.releaseEndedSources()).resolves.toBe(0);
    f.settingsStore.getSettings.mockRejectedValueOnce(
      new Error('settings unavailable'),
    );
    await expect(f.coordinator.releaseEndedSources()).resolves.toBe(0);
    expect(f.logger.error).toHaveBeenCalledWith(
      'Review attempt source sweep failed',
      new Error('Git worktree list failed'),
    );
  });

  it('persists and logs redacted failure details', async () => {
    const f = fixture();
    f.contextRun.mockRejectedValueOnce(
      new Error(
        'failed at C:\\private\\repo with ghp_123456789012345678901234',
      ),
    );
    await f.coordinator.drain('worker', Date.now() + 500);
    const saved = f.release.mock.calls[0][3]?.failure;
    expect(saved).toEqual({
      stage: 'context',
      code: 'unknown',
      message: expect.not.stringContaining('ghp_'),
    });
    expect(saved?.message).not.toContain('C:\\private');
    expect(f.stages.get('context:0')?.errorSummary).toBe(saved?.message);
    expect(jest.mocked(f.logger.error).mock.calls[0][0]).toBeInstanceOf(Error);
    expect(jest.mocked(f.logger.error).mock.calls[0][1]).toEqual(
      expect.objectContaining({ attemptId: 'attempt-1', code: 'unknown' }),
    );
  });
  it('records failed discovery and successful retry through the repository', async () => {
    const f = fixture();
    const repo = claim.repo;
    f.discover
      .mockRejectedValueOnce(new Error('remote failure'))
      .mockResolvedValueOnce(1);
    await expect(f.coordinator.pollAndRecord(repo)).rejects.toThrow(
      'remote failure',
    );
    expect(f.repository.recordPoll).toHaveBeenCalledWith(repo, false);
    await expect(f.coordinator.pollAndRecord(repo)).resolves.toBe(1);
    expect(f.repository.recordPoll).toHaveBeenLastCalledWith(repo, true);
  });
  it('passes only the successful discovery snapshot to the scanner after accounting for the poll', async () => {
    jest.useFakeTimers();
    try {
      const f = fixture();
      const signal = new AbortController().signal;
      f.settingsStore.getSettings.mockResolvedValue({
        ...settings,
        mentionReviewsEnabled: true,
      });
      f.discover
        .mockImplementationOnce(async (_repo, _signal, heads) => {
          heads?.set(99, sha);
          throw networkError;
        })
        .mockImplementationOnce(async (_repo, _signal, heads) => {
          heads?.set(7, sha);
          return 1;
        });
      f.scan.mockRejectedValueOnce(new Error('@bot review secret'));
      const result = f.coordinator.pollAndRecord(claim.repo, signal);
      await jest.advanceTimersByTimeAsync(10_000);
      await expect(result).resolves.toBe(1);
      expect(f.scan).toHaveBeenCalledWith(
        claim.repo,
        new Map([[7, sha]]),
        signal,
      );
      expect(f.scan).toHaveBeenCalledTimes(1);
      expect(f.discover).toHaveBeenCalledTimes(2);
      expect(f.repository.recordPoll).toHaveBeenCalledTimes(1);
      expect(f.repository.recordPoll).toHaveBeenCalledWith(claim.repo, true);
      expect(
        jest.mocked(f.repository.recordPoll).mock.invocationCallOrder[0],
      ).toBeLessThan(f.scan.mock.invocationCallOrder[0]);
      expect(f.logger.warn).toHaveBeenCalledWith('Review mention scan failed');
    } finally {
      jest.useRealTimers();
    }
  });

  it('only scans after successful discovery with an opted-in, live signal', async () => {
    const f = fixture();
    f.settingsStore.getSettings.mockResolvedValue({
      ...settings,
      mentionReviewsEnabled: true,
    });
    f.discover.mockRejectedValueOnce(new Error('discovery failed'));
    await expect(
      f.coordinator.pollAndRecord(claim.repo, new AbortController().signal),
    ).rejects.toThrow('discovery failed');
    await f.coordinator.pollAndRecord(claim.repo);
    await f.coordinator.startupPoll(null, claim.repo);
    await f.coordinator.discoveryHandler();
    const controller = new AbortController();
    controller.abort();
    await f.coordinator.pollAndRecord(claim.repo, controller.signal);
    f.settingsStore.getSettings.mockResolvedValue(settings);
    await f.coordinator.pollAndRecord(claim.repo, new AbortController().signal);
    expect(f.discover).toHaveBeenCalledTimes(6);
    expect(
      f.discover.mock.calls.slice(1).every((call) => call.length === 2),
    ).toBe(true);
    expect(f.scan).not.toHaveBeenCalled();
  });

  it('rejects a disabled repository without discovery or a poll write', async () => {
    const f = fixture();
    f.settingsStore.getSettings.mockResolvedValueOnce(null);
    await expect(
      f.coordinator.pollAndRecord({ owner: 'Hive-Academy', name: 'PtahCode' }),
    ).rejects.toBeInstanceOf(ReviewPollDisabledError);
    expect(f.discover).not.toHaveBeenCalled();
    expect(f.repository.recordPoll).not.toHaveBeenCalled();
  });
  it('gives a claimed attempt its own deadline beyond the drain window', async () => {
    const f = fixture();
    const drainDeadline = Date.now() + 1000;
    await f.coordinator.drain('worker', drainDeadline);
    expect(f.contextRun).toHaveBeenCalledWith(
      claim,
      expect.any(Number),
      expect.any(AbortSignal),
    );
    const contextDeadline = f.contextRun.mock.calls[0][1];
    expect(contextDeadline).toBeGreaterThan(drainDeadline + 20 * 60_000);
    expect(f.triageRun.mock.calls[0][2]).toBe(contextDeadline);
  });

  it('gives triage, lenses and the verifier one lane attempt and reports the triage family to publication', async () => {
    const f = fixture();
    const controller = new AbortController();
    f.triageRun.mockResolvedValue({
      status: 'completed',
      family: 'claude',
      output: { schemaVersion: 1, headSha: sha, findings: [], coverage: [] },
    });
    await f.coordinator.drain('worker', Date.now() + 10_000, controller.signal);
    expect(f.beginAttempt).toHaveBeenCalledTimes(1);
    expect(f.beginAttempt).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(f.triageRun.mock.calls[0][3]).toBe(f.laneAttempt);
    expect(f.lensRun.mock.calls[0][3]).toBe(f.laneAttempt);
    expect(f.verificationRun.mock.calls[0][4]).toBe(f.laneAttempt);
    expect(f.publicationRun.mock.calls[0][5]).toBe(true);
    expect(f.publicationRun.mock.calls[0][6]).toBe('claude');
  });

  it('reports no triage family to publication when triage was partial', async () => {
    const f = fixture();
    await f.coordinator.drain('worker', Date.now() + 10_000);
    expect(f.publicationRun.mock.calls[0][5]).toBe(false);
    expect(f.publicationRun.mock.calls[0][6]).toBeNull();
  });

  it('does not publish when all lens lanes skipped for deadline', async () => {
    const f = fixture();
    f.lensRun.mockResolvedValue([
      {
        lens: 'correctness-lifecycle',
        result: { status: 'partial', reason: 'deadline' },
      },
    ]);
    await f.coordinator.drain('worker', Date.now() + 1000);
    expect(f.publicationRun).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledWith(
      claim.attemptId,
      claim.lease.owner,
      'partial',
      { generation: claim.generation },
    );
  });
  it('marks a run partial and does not count a salvaged deadline lens as completed', async () => {
    const f = fixture(true);
    f.triageRun.mockResolvedValue({
      status: 'completed',
      family: 'codex',
      output: { schemaVersion: 1, headSha: sha, findings: [], coverage: [] },
    });
    f.lensRun.mockResolvedValue([
      {
        lens: 'correctness-lifecycle',
        result: {
          status: 'partial',
          reason: 'deadline',
          deadlinePublished: true,
          family: 'codex',
          output: {
            schemaVersion: 1,
            headSha: sha,
            findings: [],
            coverage: [],
          },
        },
      },
      {
        lens: 'contracts-callers',
        result: {
          status: 'completed',
          family: 'claude',
          output: {
            schemaVersion: 1,
            headSha: sha,
            findings: [],
            coverage: [],
          },
        },
      },
    ]);
    await f.coordinator.drain('worker', Date.now() + 10_000);
    expect(f.verificationRun).toHaveBeenCalled();
    expect(f.publicationRun).toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledWith(
      claim.attemptId,
      claim.lease.owner,
      'partial',
      { generation: claim.generation },
    );
    expect(f.finished).toHaveBeenCalledWith(claim, 'partial', [], {
      completedLenses: 1,
      totalLenses: 2,
      salvagedLenses: 1,
      published: false,
    });
  });

  it('marks a run partial even when a checkpointed salvaged lens has completed status', async () => {
    const f = fixture(true);
    f.triageRun.mockResolvedValue({
      status: 'completed',
      family: 'codex',
      output: { schemaVersion: 1, headSha: sha, findings: [], coverage: [] },
    });
    f.lensRun.mockResolvedValue([
      {
        lens: 'correctness-lifecycle',
        result: {
          status: 'completed',
          deadlinePublished: true,
          family: 'codex',
          output: {
            schemaVersion: 1,
            headSha: sha,
            findings: [],
            coverage: [],
          },
        },
      },
    ]);
    await f.coordinator.drain('worker', Date.now() + 10_000);
    expect(f.release).toHaveBeenCalledWith(
      claim.attemptId,
      claim.lease.owner,
      'partial',
      { generation: claim.generation },
    );
    expect(f.finished).toHaveBeenCalledWith(claim, 'partial', [], {
      completedLenses: 0,
      totalLenses: 1,
      salvagedLenses: 1,
      published: false,
    });
  });
  it('reports no salvaged lens when every lens ended without output, even if publication returned', async () => {
    const publish = jest
      .spyOn(ReviewPolicyService.prototype, 'publication')
      .mockReturnValue({ allowed: true, reason: 'allowed' });
    const f = fixture(true);
    f.triageRun.mockResolvedValue({
      status: 'completed',
      family: 'codex',
      output: { schemaVersion: 1, headSha: sha, findings: [], coverage: [] },
    });
    f.lensRun.mockResolvedValue([
      {
        lens: 'correctness-lifecycle',
        result: { status: 'partial', reason: 'no-confirmed-room' },
      },
      {
        lens: 'contracts-callers',
        result: { status: 'partial', reason: 'no-confirmed-room' },
      },
    ]);
    try {
      await f.coordinator.drain('worker', Date.now() + 10_000);
    } finally {
      publish.mockRestore();
    }
    expect(f.publicationRun).toHaveBeenCalled();
    expect(f.finished).toHaveBeenCalledWith(claim, 'partial', [], {
      completedLenses: 0,
      totalLenses: 2,
      salvagedLenses: 0,
      published: true,
    });
    const coverage = f.finished.mock.calls[0]?.[3];
    expect(reviewStatusConclusion('partial', [], coverage).description).toBe(
      'Review incomplete: no lens ran',
    );
  });
  it('flags a salvaged verifier batch in the coverage', async () => {
    const publish = jest
      .spyOn(ReviewPolicyService.prototype, 'publication')
      .mockReturnValue({ allowed: true, reason: 'allowed' });
    const f = fixture(true);
    const finding = CandidateFindingSchema.parse({
      schemaVersion: 1,
      lens: 'security-privacy',
      title: 'Unsafe output',
      failureMode: 'Leaks a token',
      affectedBehavior: 'Preview contains token',
      scenario: 'Open preview',
      path: 'src/a.ts',
      line: 1,
      evidence: [{ path: 'src/a.ts', line: 1, excerpt: 'token' }],
      affectedCaller: null,
      severity: 'Major',
      category: 'security',
      confidence: 0.9,
      suggestedDiff: null,
      fixPrompt: 'Remove token',
    });
    f.triageRun.mockResolvedValue({
      status: 'completed',
      family: 'codex',
      output: { schemaVersion: 1, headSha: sha, findings: [], coverage: [] },
    });
    f.lensRun.mockResolvedValue([
      {
        lens: 'security-privacy',
        result: {
          status: 'completed',
          family: 'claude',
          output: {
            schemaVersion: 1,
            headSha: sha,
            findings: [],
            coverage: [],
          },
        },
      },
    ]);
    f.verificationRun.mockResolvedValue([
      {
        lens: 'security-privacy',
        finding,
        verification: 'verified',
        result: {
          status: 'completed',
          deadlinePublished: true,
          family: 'codex',
          output: { verdict: 'accepted', reason: 'confirmed' },
        },
      },
    ] as never);
    try {
      await f.coordinator.drain('worker', Date.now() + 10_000);
    } finally {
      publish.mockRestore();
    }
    expect(f.finished).toHaveBeenCalledWith(
      claim,
      'partial',
      ['Major'],
      expect.objectContaining({
        completedLenses: 1,
        verifierSalvaged: true,
        published: true,
      }),
    );
  });
  it('names withheld and unverified findings of a partial verification in the coverage and status', async () => {
    const publish = jest
      .spyOn(ReviewPolicyService.prototype, 'publication')
      .mockReturnValue({ allowed: true, reason: 'allowed' });
    const f = fixture(true);
    const make = (severity: 'Critical' | 'Major' | 'Minor') =>
      CandidateFindingSchema.parse({
        schemaVersion: 1,
        lens: 'security-privacy',
        title: `Unsafe output ${severity}`,
        failureMode: 'Leaks a token',
        affectedBehavior: 'Preview contains token',
        scenario: 'Open preview',
        path: 'src/a.ts',
        line: 1,
        evidence: [{ path: 'src/a.ts', line: 1, excerpt: 'token' }],
        affectedCaller: null,
        severity,
        category: 'security',
        confidence: 0.9,
        suggestedDiff: null,
        fixPrompt: 'Remove token',
      });
    f.triageRun.mockResolvedValue({
      status: 'completed',
      family: 'codex',
      output: { schemaVersion: 1, headSha: sha, findings: [], coverage: [] },
    });
    f.lensRun.mockResolvedValue([
      {
        lens: 'security-privacy',
        result: {
          status: 'completed',
          family: 'claude',
          output: {
            schemaVersion: 1,
            headSha: sha,
            findings: [],
            coverage: [],
          },
        },
      },
    ]);
    f.verificationRun.mockResolvedValue([
      {
        lens: 'security-privacy',
        finding: make('Major'),
        verification: 'cross-family',
        result: {
          status: 'completed',
          family: 'codex',
          output: { verdict: 'accepted', reason: 'confirmed' },
        },
      },
      {
        lens: 'security-privacy',
        finding: make('Critical'),
        verification: 'unavailable',
        result: { status: 'partial', reason: 'budget' },
      },
      {
        lens: 'security-privacy',
        finding: make('Minor'),
        verification: 'unavailable',
        result: { status: 'partial', reason: 'lane-failed' },
      },
    ] as never);
    try {
      await f.coordinator.drain('worker', Date.now() + 10_000);
    } finally {
      publish.mockRestore();
    }
    expect(f.finished).toHaveBeenCalledWith(
      claim,
      'partial',
      ['Major'],
      expect.objectContaining({
        withheldFindings: 1,
        unverifiedSeverities: ['Critical'],
      }),
    );
    const coverage = f.finished.mock.calls[0]?.[3];
    expect(reviewStatusConclusion('partial', ['Major'], coverage)).toEqual({
      state: 'failure',
      description: expect.stringMatching(
        /^Major finding; review partial: 1 of 1 lenses ran; their findings are posted; 1 withheld; unverified: Critical/,
      ),
    });
  });
  it('skips the lens stages for a docs-only diff and reports the skip', async () => {
    const f = fixture(true);
    f.contextRun.mockResolvedValue({
      ...contextValue,
      skipped: 'docs-only',
      coverage: [
        'diff-complete',
        'excluded:workflow-artifacts (2 files)',
        'skipped:docs-only',
      ],
    });
    await f.coordinator.drain('worker', Date.now() + 10_000);
    expect(f.triageRun).not.toHaveBeenCalled();
    expect(f.lensRun).not.toHaveBeenCalled();
    expect(f.verificationRun).not.toHaveBeenCalled();
    expect(f.publicationRun).not.toHaveBeenCalled();
    expect(f.skippedStatus).toHaveBeenCalledWith(claim, 'docs-only');
    expect(f.releaseSource).toHaveBeenCalled();
    expect(f.finished).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledWith(
      claim.attemptId,
      claim.lease.owner,
      'succeeded',
      { generation: claim.generation },
    );
  });
  it.each([
    ['diff-truncated', 'partial'],
    ['diff-complete', 'succeeded'],
  ] as const)(
    'releases a run with %s coverage as %s',
    async (coverage, status) => {
      const f = fixture();
      f.contextRun.mockResolvedValue({ ...contextValue, coverage: [coverage] });
      f.triageRun.mockResolvedValue({
        status: 'completed',
        family: 'codex',
        output: { schemaVersion: 1, headSha: sha, findings: [], coverage: [] },
      });
      await f.coordinator.drain('worker', Date.now() + 1000);
      expect(f.publicationRun).toHaveBeenCalled();
      expect(f.release).toHaveBeenCalledWith(
        claim.attemptId,
        claim.lease.owner,
        status,
        { generation: claim.generation },
      );
    },
  );
  it('polls on startup only when discovery is at least 48 hours old', async () => {
    const f = fixture();
    expect(
      await f.coordinator.startupPoll(Date.now() - 47 * 60 * 60 * 1000),
    ).toBe(0);
    expect(f.discover).not.toHaveBeenCalled();
    expect(
      await f.coordinator.startupPoll(Date.now() - 49 * 60 * 60 * 1000),
    ).toBe(1);
    expect(f.discover).toHaveBeenCalledTimes(1);
  });

  it('reconciles the queue independently of startup discovery', async () => {
    const f = fixture();
    await f.coordinator.reconcileStartup();
    expect(f.discover).not.toHaveBeenCalled();
  });

  it('reuses a completed context checkpoint without rerunning context', async () => {
    const f = fixture();
    f.stages.set('context:0', {
      attemptId: claim.attemptId,
      stage: 'context',
      ordinal: 0,
      state: 'completed',
      startedAt: null,
      endedAt: null,
      outcome: 'completed',
      errorSummary: null,
      artifactHash: null,
      artifactPath: null,
    });
    f.checkpoints.set('context:0', contextValue);
    await f.coordinator.drain('worker', Date.now() + 10_000);
    expect(f.contextRun).not.toHaveBeenCalled();
    expect(f.triageRun).toHaveBeenCalledTimes(1);
  });

  it('restarts an interrupted context stage after lease recovery', async () => {
    const f = fixture();
    f.stages.set('context:0', {
      attemptId: claim.attemptId,
      stage: 'context',
      ordinal: 0,
      state: 'interrupted',
      startedAt: null,
      endedAt: null,
      outcome: 'interrupted',
      errorSummary: 'Lease expired',
      artifactHash: null,
      artifactPath: null,
    });
    await f.coordinator.drain('worker', Date.now() + 10_000);
    expect(f.contextRun).toHaveBeenCalledTimes(1);
    expect(f.stages.get('context:0')?.state).toBe('completed');
  });

  it('keeps triage retryable when the lane settings were unreadable, and runs it again on resume (M2)', async () => {
    const f = fixture();
    f.triageRun.mockResolvedValue({
      status: 'partial',
      reason: 'lane-settings-unavailable',
    });
    await f.coordinator.drain('worker', Date.now() + 10_000);
    expect(f.stages.get('triage:1')).toEqual(
      expect.objectContaining({
        state: 'interrupted',
        outcome: 'partial',
        errorSummary: 'lane-settings-unavailable',
      }),
    );
    expect(f.checkpoints.has('triage:1')).toBe(false);
    expect(f.release).toHaveBeenCalledWith(
      claim.attemptId,
      claim.lease.owner,
      'partial',
      { generation: claim.generation },
    );
    f.triageRun.mockResolvedValue({
      status: 'completed',
      family: 'claude',
      output: { schemaVersion: 1, headSha: sha, findings: [], coverage: [] },
    });
    (f.repository.claimNext as jest.Mock).mockResolvedValueOnce(claim);
    await f.coordinator.drain('worker', Date.now() + 10_000);
    expect(f.triageRun).toHaveBeenCalledTimes(2);
    expect(f.stages.get('triage:1')?.state).toBe('completed');
  });

  it('checkpoints a no-room triage as a completed stage', async () => {
    const f = fixture();
    await f.coordinator.drain('worker', Date.now() + 10_000);
    expect(f.stages.get('triage:1')?.state).toBe('completed');
    expect(f.checkpoints.get('triage:1')).toEqual({
      status: 'partial',
      reason: 'no-confirmed-room',
    });
  });

  it('keeps verification retryable when the lane settings were unreadable (M2)', async () => {
    const f = fixture();
    const finding = CandidateFindingSchema.parse({
      schemaVersion: 1,
      lens: 'security-privacy',
      title: 'Unsafe output',
      failureMode: 'Leaks a token',
      affectedBehavior: 'Preview contains token',
      scenario: 'Open preview',
      path: 'src/a.ts',
      line: 1,
      evidence: [{ path: 'src/a.ts', line: 1, excerpt: 'token' }],
      affectedCaller: null,
      severity: 'Major',
      category: 'security',
      confidence: 0.9,
      suggestedDiff: null,
      fixPrompt: 'Remove token',
    });
    f.verificationRun.mockResolvedValue([
      {
        lens: 'security-privacy',
        finding,
        verification: 'unavailable',
        result: { status: 'partial', reason: 'lane-settings-unavailable' },
      },
    ]);
    await f.coordinator.drain('worker', Date.now() + 10_000);
    expect(f.stages.get('verification:3')).toEqual(
      expect.objectContaining({
        state: 'interrupted',
        outcome: 'partial',
        errorSummary: 'lane-settings-unavailable',
      }),
    );
    expect(f.checkpoints.has('verification:3')).toBe(false);
    expect(f.release).toHaveBeenCalledWith(
      claim.attemptId,
      claim.lease.owner,
      'partial',
      { generation: claim.generation },
    );
  });

  it('posts the verdicts of a salvaged verifier batch and keeps the run partial', async () => {
    const f = fixture();
    const finding = CandidateFindingSchema.parse({
      schemaVersion: 1,
      lens: 'security-privacy',
      title: 'Unsafe output',
      failureMode: 'Leaks a token',
      affectedBehavior: 'Preview contains token',
      scenario: 'Open preview',
      path: 'src/a.ts',
      line: 1,
      evidence: [{ path: 'src/a.ts', line: 1, excerpt: 'token' }],
      affectedCaller: null,
      severity: 'Major',
      category: 'security',
      confidence: 0.9,
      suggestedDiff: null,
      fixPrompt: 'Remove token',
    });
    f.verificationRun.mockResolvedValue([
      {
        lens: 'security-privacy',
        finding,
        verification: 'cross-family',
        result: {
          status: 'completed',
          family: 'claude',
          evidenceStrength: 'strong',
          deadlinePublished: true,
          output: {
            schemaVersion: 1,
            candidateId: 'security-privacy-0',
            headSha: sha,
            verdict: 'accepted',
            checkedEvidence: [
              { path: 'src/a.ts', line: 1, observation: 'Confirmed' },
            ],
            reason: 'Confirmed',
            confidence: 0.9,
            verifierFamily: 'claude',
          },
        },
      },
    ]);
    await f.coordinator.drain('worker', Date.now() + 10_000);
    expect(f.publicationRun).toHaveBeenCalled();
    expect(f.checkpoints.get('verification:3')).toEqual([
      expect.objectContaining({
        verification: 'cross-family',
        result: expect.objectContaining({ deadlinePublished: true }),
      }),
    ]);
    expect(f.release).toHaveBeenCalledWith(
      claim.attemptId,
      claim.lease.owner,
      'partial',
      { generation: claim.generation },
    );
  });

  it.each([
    ['no room', 'no-confirmed-room'],
    ['deadline', 'deadline'],
  ])('marks %s partial', async (_case, reason) => {
    const f = fixture();
    f.triageRun.mockResolvedValue({ status: 'partial', reason });
    await f.coordinator.drain('worker', Date.now() + 10_000);
    expect(f.release).toHaveBeenCalledWith(
      claim.attemptId,
      claim.lease.owner,
      'partial',
      { generation: claim.generation },
    );
  });

  describe('stage() abort paths leave no running row (M6, req 7.3)', () => {
    const running = (f: ReturnType<typeof fixture>) =>
      [...f.stages.values()].filter((row) => row.state === 'running');

    it('closes a stage interrupted, with no checkpoint, when the abort lands while it runs', async () => {
      const f = fixture();
      const controller = new AbortController();
      f.triageRun.mockImplementationOnce(async () => {
        controller.abort();
        return { status: 'partial', reason: 'aborted' };
      });
      await f.coordinator.drain(
        'worker',
        Date.now() + 10_000,
        controller.signal,
      );
      expect(f.stages.get('triage:1')).toEqual(
        expect.objectContaining({
          state: 'interrupted',
          outcome: null,
          errorSummary: null,
          endedAt: expect.any(String),
        }),
      );
      expect(f.checkpoints.has('triage:1')).toBe(false);
      expect(running(f)).toEqual([]);
      expect(f.release).not.toHaveBeenCalled();
    });

    it('closes a stage interrupted when it throws after the abort, and saves no failure', async () => {
      const f = fixture();
      const controller = new AbortController();
      f.contextRun.mockImplementationOnce(async () => {
        controller.abort();
        throw new Error('shutdown');
      });
      await f.coordinator.drain(
        'worker',
        Date.now() + 10_000,
        controller.signal,
      );
      expect(f.stages.get('context:0')).toEqual(
        expect.objectContaining({ state: 'interrupted', errorSummary: null }),
      );
      expect(running(f)).toEqual([]);
      expect(f.release.mock.calls.some((call) => call[3]?.failure)).toBe(false);
    });

    it('closes a stage interrupted when the abort lands right after the running row is saved', async () => {
      const f = fixture();
      const controller = new AbortController();
      const saveStage = f.repository.saveStage.bind(f.repository);
      f.repository.saveStage = async (row) => {
        await saveStage(row);
        if (row.stage === 'triage' && row.state === 'running')
          controller.abort();
      };
      await f.coordinator.drain(
        'worker',
        Date.now() + 10_000,
        controller.signal,
      );
      expect(f.triageRun).not.toHaveBeenCalled();
      expect(f.stages.get('triage:1')?.state).toBe('interrupted');
      expect(running(f)).toEqual([]);
    });

    it('closes a stage interrupted when the abort lands after its checkpoint, so it reruns on resume', async () => {
      const f = fixture();
      const controller = new AbortController();
      const saveCheckpoint = f.repository.saveCheckpoint.bind(f.repository);
      f.repository.saveCheckpoint = async (id, name, ordinal, data) => {
        await saveCheckpoint(id, name, ordinal, data);
        if (name === 'triage') controller.abort();
      };
      await f.coordinator.drain(
        'worker',
        Date.now() + 10_000,
        controller.signal,
      );
      expect(f.stages.get('triage:1')?.state).toBe('interrupted');
      expect(running(f)).toEqual([]);
      (f.repository.claimNext as jest.Mock).mockResolvedValueOnce(claim);
      await f.coordinator.drain('worker', Date.now() + 10_000);
      expect(f.triageRun).toHaveBeenCalledTimes(2);
      expect(f.stages.get('triage:1')?.state).toBe('completed');
    });

    it('keeps the failed state when a stage throws without an abort', async () => {
      const f = fixture();
      f.triageRun.mockRejectedValueOnce(new Error('lane exploded'));
      await f.coordinator.drain('worker', Date.now() + 10_000);
      expect(f.stages.get('triage:1')).toEqual(
        expect.objectContaining({
          state: 'failed',
          errorSummary: 'lane exploded',
        }),
      );
      expect(f.repository.closeRunningStage).not.toHaveBeenCalled();
    });
  });

  it('supersedes when the head changes at a stage boundary', async () => {
    const f = fixture();
    let reads = 0;
    jest.spyOn(f.github, 'getPull').mockImplementation(async () => ({
      number: 1,
      headSha: ++reads === 1 ? sha : 'c'.repeat(40),
      baseSha: 'b'.repeat(40),
      state: 'open',
      draft: false,
      authorLogin: 'maintainer',
      headRepoId: 1,
      baseRepoId: 1,
      headIsFork: false,
    }));
    await f.coordinator.drain('worker', Date.now() + 10_000);
    expect(f.contextRun).toHaveBeenCalledTimes(1);
    expect(f.triageRun).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledWith(
      claim.attemptId,
      claim.lease.owner,
      'superseded',
      { generation: claim.generation },
    );
  });

  it('stops when trust is revoked on recheck', async () => {
    const f = fixture();
    let reads = 0;
    jest.spyOn(f.github, 'getPull').mockImplementation(async () => ({
      number: 1,
      headSha: sha,
      baseSha: 'b'.repeat(40),
      state: 'open',
      draft: ++reads > 1,
      authorLogin: 'maintainer',
      headRepoId: 1,
      baseRepoId: 1,
      headIsFork: false,
    }));
    await f.coordinator.drain('worker', Date.now() + 10_000);
    expect(f.triageRun).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledWith(
      claim.attemptId,
      claim.lease.owner,
      'superseded',
      { generation: claim.generation },
    );
  });
});

describe('TriageStageRunner lane usage (M6)', () => {
  const run: ReviewLaneRunUsage = {
    inputTokens: 10,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    costUsd: null,
    model: null,
    partial: true,
  };
  const lane = { lane: 'codex', model: null, family: 'codex', fallback: [] };

  function triage(result: () => Promise<ReviewLaneResult>) {
    const { repository, laneAttempt } = fixture();
    const order: string[] = [];
    (repository.beginStageLaneRun as jest.Mock).mockImplementation(async () => {
      order.push('begin');
    });
    (repository.saveStageLane as jest.Mock).mockImplementation(async () => {
      order.push('save');
    });
    const lanes = Object.create(ReviewLaneRunner.prototype) as ReviewLaneRunner;
    const laneRun = jest.spyOn(lanes, 'run').mockImplementation(async () => {
      order.push('run');
      return result();
    });
    const runner = new TriageStageRunner(lanes, repository);
    return {
      repository,
      order,
      laneRun,
      run: (signal?: AbortSignal) =>
        runner.run(claim, contextValue, 10_000_000, laneAttempt, signal),
    };
  }

  it('records the lane and usage of a lane that returned after the abort (req 7.1, 7.6)', async () => {
    const controller = new AbortController();
    const t = triage(async () => {
      controller.abort();
      return { status: 'partial', reason: 'aborted', lane, run };
    });
    await expect(t.run(controller.signal)).resolves.toEqual({
      status: 'partial',
      reason: 'aborted',
      lane,
      run,
    });
    expect(t.order).toEqual(['begin', 'run', 'save']);
    expect(t.repository.beginStageLaneRun).toHaveBeenCalledWith(
      claim.attemptId,
      'triage',
      1,
    );
    expect(t.repository.saveStageLane).toHaveBeenCalledWith(
      claim.attemptId,
      'triage',
      1,
      lane,
      run,
    );
  });

  it('ends the pending run with no lane when the result has none', async () => {
    const t = triage(async () => ({
      status: 'partial',
      reason: 'lane-settings-unavailable',
    }));
    await t.run();
    expect(t.repository.saveStageLane).toHaveBeenCalledWith(
      claim.attemptId,
      'triage',
      1,
      null,
      undefined,
    );
  });

  it('removes the pending run and rethrows when the lane runner throws before selection (req 7.2)', async () => {
    const t = triage(async () => {
      throw new Error('Invalid run deadline');
    });
    await expect(t.run()).rejects.toThrow('Invalid run deadline');
    expect(t.order).toEqual(['begin', 'run', 'save']);
    expect(t.repository.saveStageLane).toHaveBeenCalledWith(
      claim.attemptId,
      'triage',
      1,
      null,
      undefined,
    );
  });

  it('rethrows the lane error when removing the pending run also fails', async () => {
    const t = triage(async () => {
      throw new Error('lane exploded');
    });
    (t.repository.saveStageLane as jest.Mock).mockRejectedValue(
      new Error('disk full'),
    );
    await expect(t.run()).rejects.toThrow('lane exploded');
  });

  it('writes no lane document when begin throws, so an older marker stays (P2 m3)', async () => {
    const t = triage(async () => ({ status: 'partial', reason: 'unused' }));
    (t.repository.beginStageLaneRun as jest.Mock).mockRejectedValue(
      new Error('begin failed'),
    );
    await expect(t.run()).rejects.toThrow('begin failed');
    expect(t.laneRun).not.toHaveBeenCalled();
    expect(t.repository.saveStageLane).not.toHaveBeenCalled();
  });

  it('removes no marker when the lane save itself throws after the run (P2 m3)', async () => {
    const t = triage(async () => ({
      status: 'partial',
      reason: 'aborted',
      lane,
      run,
    }));
    (t.repository.saveStageLane as jest.Mock).mockRejectedValue(
      new Error('disk full'),
    );
    await expect(t.run()).rejects.toThrow('disk full');
    expect(t.repository.saveStageLane).toHaveBeenCalledTimes(1);
    expect(t.repository.saveStageLane).toHaveBeenCalledWith(
      claim.attemptId,
      'triage',
      1,
      lane,
      run,
    );
  });
});
