import { inject, injectable } from 'tsyringe';
import {
  ReviewPublicationStaleHeadError,
  describeNetworkCause,
} from '@ptah-extension/review-github';
import {
  DEFAULT_MAX_CONCURRENT_PRS,
  CandidateFindingSchema,
  VerifierVerdictSchema,
  type IGitHubReviewPort,
  type RepoIdentity,
} from '@ptah-extension/review-contracts';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { z } from 'zod';
import { REVIEW_CORE_TOKENS } from '../di/tokens';
import {
  ReviewQueueService,
  type ReviewQueueClaim,
  type ReviewReleaseStatus,
} from './review-queue.service';
import { ReviewMentionScanner } from './review-mention-scanner.service';
import { ReviewPolicyService } from './review-policy.service';
import type {
  IReviewRepository,
  ReviewAttemptRecord,
  ReviewStageRecord,
} from './persistence/review-repository.interface';
import { ReviewWorktreeService } from './context/review-worktree.service';
import type { IReviewSettingsStore } from './persistence/review-settings.store';
import { DiscoveryStageRunner } from './stages/discovery-stage.runner';
import {
  ContextStageRunner,
  resolveReviewRoots,
  type ReviewStageEnvironment,
} from './stages/context-stage.runner';
import { TriageStageRunner } from './stages/triage-stage.runner';
import {
  LensStageRunner,
  type LensStageResult,
} from './stages/lens-stage.runner';
import { VerificationStageRunner } from './stages/verification-stage.runner';
import { PublicationStageRunner } from './stages/publication-stage.runner';
import { TRIAGE_STAGE, VERIFICATION_STAGE } from './stages/review-stage-keys';
import type { ReviewLaneSelectionService } from './lanes/review-lane-selection.service';
import { LANE_SETTINGS_UNAVAILABLE } from './lanes/review-lane-attempt';
import {
  classifyReviewFailure,
  sanitizeReviewFailureMessage,
  type ReviewFailure,
  type ReviewFailureStage,
} from './review-failure';
import {
  ReviewStageDeadlineError,
  runReviewStageWithRetry,
  type ReviewStageRetryResult,
} from './review-stage-retry';
import { ReviewStatusCoordinatorService } from './status/review-status-coordinator.service';
import type {
  ReviewSeverity,
  ReviewStatusCoverage,
  ReviewStatusInterruption,
} from './status/review-status-conclusion';

const ContextSchema = z
  .object({
    attemptRoot: z.string().min(1),
    baseSha: z
      .string()
      .regex(/^[a-f0-9]{40}$/)
      .optional(),
    skipped: z.literal('docs-only').optional(),
    incrementalScope: z
      .object({
        headSha: z.string(),
        previousReviewedHeadSha: z.string().nullable(),
        changedPaths: z.array(z.string()),
        dependentPaths: z.array(z.string()),
        recheckFailureIds: z.array(z.string()),
        reviewPaths: z.array(z.string()),
        publishNewVerifiedRootsOnly: z.boolean(),
      })
      .optional(),
    coverage: z.array(z.string()),
    promptInput: z.object({
      headSha: z.string(),
      title: z.string(),
      body: z.string(),
      diff: z.string(),
      comments: z.string(),
      fileContent: z.string(),
      deterministicEvidence: z.string(),
      repositoryRules: z.string(),
    }),
  })
  .strict();
const VerificationSchema = z.array(
  z.object({
    lens: z.string(),
    finding: CandidateFindingSchema,
    verification: z.enum(['cross-family', 'same-family-weaker', 'unavailable']),
    result: z.discriminatedUnion('status', [
      z.object({ status: z.literal('partial'), reason: z.string() }),
      z.object({
        status: z.literal('completed'),
        family: z.string(),
        evidenceStrength: z.enum(['strong', 'weaker']).optional(),
        output: VerifierVerdictSchema,
        deadlinePublished: z.literal(true).optional(),
      }),
    ]),
  }),
);
/**
 * What the verifier did not judge: findings it could not judge (publication posts none of them; its walkthrough counts them as dismissed) and findings
 * its lane budget never reached (publication posts them as unverified). Only non-empty gaps are returned.
 */
function verificationGapCoverage(
  verdicts: readonly z.infer<typeof VerificationSchema>[number][],
): Pick<ReviewStatusCoverage, 'withheldFindings' | 'unverifiedSeverities'> {
  let withheld = 0;
  const unverified: ReviewSeverity[] = [];
  for (const entry of verdicts) {
    if (entry.result.status === 'partial') {
      // The reason the lane admission gives when the lane cap is reached; publication posts such findings unverified.
      if (entry.result.reason === 'budget')
        unverified.push(entry.finding.severity);
      else withheld += 1;
    } else if (entry.verification === 'unavailable') withheld += 1;
  }
  return {
    ...(withheld > 0 && { withheldFindings: withheld }),
    ...(unverified.length > 0 && { unverifiedSeverities: unverified }),
  };
}
const CompletedTriageSchema = z.object({
  status: z.enum(['completed', 'partial']),
  family: z.string().min(1).max(64),
  deadlinePublished: z.literal(true).optional(),
});
/** The family of the lane that completed triage, from a fresh or a reused checkpoint; `null` otherwise. */
function completedTriageFamily(value: unknown): string | null {
  const parsed = CompletedTriageSchema.safeParse(value);
  if (!parsed.success) return null;
  return parsed.data.status === 'completed' || parsed.data.deadlinePublished
    ? parsed.data.family
    : null;
}
const LaneSettingsUnavailableSchema = z.object({
  status: z.literal('partial'),
  reason: z.literal(LANE_SETTINGS_UNAVAILABLE),
});
/** A role result that ended because the lane settings could not be read. */
function laneSettingsUnavailable(value: unknown): boolean {
  return LaneSettingsUnavailableSchema.safeParse(value).success;
}
/**
 * Triage or verification that could not read the lane settings is not a finished stage: it is saved
 * `interrupted` without a checkpoint, so a resumed attempt selects a lane again (M2), as lens rows do.
 */
const triageRetry = (value: unknown): string | null =>
  laneSettingsUnavailable(value) ? LANE_SETTINGS_UNAVAILABLE : null;
const verificationRetry = (
  verdicts: readonly { result: unknown }[],
): string | null =>
  verdicts.some((entry) => laneSettingsUnavailable(entry.result))
    ? LANE_SETTINGS_UNAVAILABLE
    : null;
/** Attempt states that never run again; a retry makes a new attempt ID. */
const ENDED_ATTEMPT_STATES: ReadonlySet<ReviewAttemptRecord['state']> = new Set(
  ['completed', 'failed', 'cancelled'],
);
/** An attempt gets its own review window, independent of the drain's idle deadline. */
const REVIEW_ATTEMPT_WINDOW_MS = 60 * 60_000;
/**
 * Hard limit for one claim of an attempt. Heartbeats extend each stage's window, never this one, so an
 * attempt always ends (complete, failed, or a labelled partial) instead of holding its status at pending.
 * Sized from 64 completed attempts: median about 10.6 min, longest about 37.3 min. 90 min leaves about
 * 2.4x headroom over the longest one observed.
 */
const REVIEW_ATTEMPT_MAX_MS = 90 * 60_000;
/** Time an aborted stage gets to settle before the attempt ends without it. */
const REVIEW_ABORT_GRACE_MS = 60_000;
const REVIEW_POLL_WINDOW_MS = 60_000;
const REVIEW_LEASE_MS = 60_000;
const REVIEW_HEARTBEAT_MS = 20_000;
/**
 * Lease renewed once when an abort arms the grace timer. Heartbeats stop at the abort, so without it the lease
 * (40-60 s left) expires before the grace period (60 s) ends and the owner-guarded release no longer matches the
 * row. One heartbeat interval of margin covers the awaits and SQLite busy waits between the timer and the release.
 */
const REVIEW_ABORT_LEASE_MS = REVIEW_ABORT_GRACE_MS + REVIEW_HEARTBEAT_MS;
/** Two missed beats (40 s) stay inside the 60 s lease. */
const REVIEW_HEARTBEAT_MAX_ERRORS = 2;
const REVIEW_REFILL_MS = 10_000;

async function waitForReviewRefill(
  jobs: ReadonlySet<Promise<void>>,
  delay: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wake: (() => void) | undefined;
  const refill = new Promise<void>((resolve) => {
    wake = () => resolve();
    timer = setTimeout(wake, delay);
    signal?.addEventListener('abort', wake, { once: true });
  });
  try {
    await Promise.race([...jobs, refill]);
  } finally {
    clearTimeout(timer);
    if (wake) signal?.removeEventListener('abort', wake);
  }
}

class ReviewStageRequeue extends Error {
  constructor(
    readonly result: Extract<
      ReviewStageRetryResult<unknown>,
      { kind: 'requeue' }
    >,
  ) {
    super(result.failure.message, { cause: result.error });
  }
}

export class ReviewPollDisabledError extends Error {
  constructor() {
    super('Review repository is disabled');
  }
}

@injectable()
export class ReviewOrchestratorService {
  private workerActive = false;
  constructor(
    @inject(DiscoveryStageRunner)
    private readonly discovery: DiscoveryStageRunner,
    @inject(ContextStageRunner) private readonly context: ContextStageRunner,
    @inject(TriageStageRunner) private readonly triage: TriageStageRunner,
    @inject(LensStageRunner) private readonly lenses: LensStageRunner,
    @inject(VerificationStageRunner)
    private readonly verification: VerificationStageRunner,
    @inject(PublicationStageRunner)
    private readonly publication: PublicationStageRunner,
    @inject(ReviewQueueService) private readonly queue: ReviewQueueService,
    @inject(ReviewPolicyService) private readonly policy: ReviewPolicyService,
    @inject(REVIEW_CORE_TOKENS.REVIEW_REPOSITORY)
    private readonly repository: IReviewRepository,
    @inject(REVIEW_CORE_TOKENS.GITHUB)
    private readonly github: IGitHubReviewPort,
    @inject(REVIEW_CORE_TOKENS.ENVIRONMENT)
    private readonly environment: ReviewStageEnvironment,
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(REVIEW_CORE_TOKENS.SETTINGS_STORE)
    private readonly settingsStore: IReviewSettingsStore,
    @inject(ReviewWorktreeService)
    private readonly worktree: ReviewWorktreeService,
    @inject(REVIEW_CORE_TOKENS.LANE_SELECTION)
    private readonly laneSelection: ReviewLaneSelectionService,
    @inject(ReviewStatusCoordinatorService)
    private readonly statuses?: ReviewStatusCoordinatorService,
    @inject(ReviewMentionScanner)
    private readonly mentionScanner?: ReviewMentionScanner,
  ) {}

  async lastPollAt(repo: RepoIdentity): Promise<number | null> {
    return this.repository.getLastPollAt(repo);
  }

  async pollAndRecord(
    input: RepoIdentity,
    mentionSignal?: AbortSignal,
  ): Promise<number> {
    // Callers may pass a full RepositorySettings entry; downstream schemas are strict identities.
    const repo: RepoIdentity = { owner: input.owner, name: input.name };
    const settings = await this.settingsStore.getSettings();
    if (
      !settings?.repositories.some(
        (entry) =>
          entry.enabled &&
          entry.owner === repo.owner &&
          entry.name === repo.name,
      )
    )
      throw new ReviewPollDisabledError();
    const scanSignal =
      settings.mentionReviewsEnabled === true && this.mentionScanner
        ? mentionSignal
        : undefined;
    let heads: Map<number, string> | undefined;
    let count: number;
    try {
      await this.environment.resolve(repo);
      const result = await runReviewStageWithRetry(
        async (signal) => {
          const eligibleHeads =
            scanSignal && !scanSignal.aborted
              ? new Map<number, string>()
              : undefined;
          const enqueued = await (eligibleHeads
            ? this.discovery.run(repo, signal, eligibleHeads)
            : this.discovery.run(repo, signal));
          return { enqueued, eligibleHeads };
        },
        {
          stage: 'discovery',
          deadline: new Date(Date.now() + REVIEW_POLL_WINDOW_MS),
        },
      );
      if (result.kind === 'requeue') throw result.error; // Discovery has no attempt lease; the next poll can retry.
      ({ enqueued: count, eligibleHeads: heads } = result.value);
      await this.repository.recordPoll(repo, true);
    } catch (error: unknown) {
      await this.repository.recordPoll(repo, false);
      throw error;
    }
    if (heads && scanSignal && !scanSignal.aborted) {
      try {
        await this.mentionScanner?.scan(repo, heads, scanSignal);
      } catch {
        this.logger.warn('Review mention scan failed');
      }
    }
    return count;
  }

  /** Bind this to cron's named handler job. It only discovers and enqueues. */
  async discoveryHandler(): Promise<{ summary: string }> {
    const count = await this.pollEnabledRepositories();
    return { summary: `Enqueued ${count} review heads` };
  }

  /** Reconcile only findings identified by Ptah's own inline marker. */
  async syncThreads(
    selectedRepo?: RepoIdentity,
    signal?: AbortSignal,
  ): Promise<number> {
    let changed = 0;
    const settings = await this.settingsStore.getSettings();
    for (const entry of settings?.repositories.filter(
      (entry) =>
        entry.enabled &&
        (!selectedRepo ||
          (entry.owner === selectedRepo.owner &&
            entry.name === selectedRepo.name)),
    ) ?? []) {
      const repo: RepoIdentity = { owner: entry.owner, name: entry.name };
      if (signal?.aborted) break;
      try {
        let pullPage = 1;
        while (pullPage <= 100) {
          const pulls = await this.github.listOpenPulls(
            repo,
            undefined,
            pullPage,
          );
          for (const pull of pulls.items) {
            if (signal?.aborted) break;
            let reviewPage = 1;
            while (reviewPage <= 100) {
              const reviews = await this.github.listOwnReviewsAndThreads(
                repo,
                pull.number,
                reviewPage,
              );
              for (const review of reviews.items)
                for (const thread of review.threads) {
                  const match =
                    /<!-- ptah-review:finding:([0-9A-HJKMNP-TV-Z]{26}) -->/.exec(
                      thread.body,
                    );
                  if (
                    match &&
                    (await this.repository.syncFindingResolution(
                      repo,
                      pull.number,
                      match[1],
                      thread.resolved,
                    ))
                  )
                    changed++;
                }
              if (reviews.nextPage === null) break;
              reviewPage = reviews.nextPage;
            }
          }
          if (pulls.nextPage === null) break;
          pullPage = pulls.nextPage;
        }
      } catch (error: unknown) {
        this.logger.error(
          'Review thread sync failed',
          error instanceof Error
            ? error
            : new Error('Review thread sync failed'),
        );
      }
    }
    return changed;
  }

  async startupPoll(
    lastDiscoveryAt: number | null,
    repo?: RepoIdentity,
  ): Promise<number> {
    if (
      lastDiscoveryAt !== null &&
      Date.now() - lastDiscoveryAt < 48 * 60 * 60 * 1000
    )
      return 0;
    return repo ? this.pollAndRecord(repo) : this.pollEnabledRepositories();
  }

  async reconcileStartup(): Promise<number> {
    const count = await this.queue.reconcileStartup([]);
    await this.statuses?.recoverOwnPending();
    await this.statuses?.retryDue();
    return count;
  }

  /**
   * Startup sweep: removes `src/` of attempts that ended but kept it (a crash between release
   * and cleanup, or attempts from builds without cleanup). It touches only ended attempts, which
   * never run again, so the host may run it while the queue drains. It never throws.
   */
  async releaseEndedSources(): Promise<number> {
    let released = 0;
    let repositories: ReadonlyArray<{ owner: string; name: string }> = [];
    try {
      repositories =
        (await this.settingsStore.getSettings())?.repositories ?? [];
    } catch (error: unknown) {
      // degradation-audit: reported — without settings there is no repository to sweep.
      this.logger.error(
        'Review attempt source sweep failed',
        error instanceof Error ? error : new Error(String(error)),
      );
    }
    for (const entry of repositories) {
      const repo: RepoIdentity = { owner: entry.owner, name: entry.name };
      try {
        const roots = await resolveReviewRoots(this.environment, repo);
        for (const attemptId of await this.worktree.listAttemptSources(
          repo,
          roots.repoRoot,
          roots.attemptsRoot,
        )) {
          try {
            const attempt = await this.repository.getAttempt(attemptId);
            if (!attempt || !ENDED_ATTEMPT_STATES.has(attempt.state)) continue;
            if (
              await this.worktree.releaseSource(
                repo,
                roots.repoRoot,
                roots.attemptsRoot,
                attemptId,
              )
            )
              released++;
          } catch (error: unknown) {
            // degradation-audit: reported — one attempt's cleanup failure must not stop the sweep.
            this.logger.error(
              'Review attempt source cleanup failed',
              error instanceof Error ? error : new Error(String(error)),
            );
          }
        }
        await this.worktree.prune(repo, roots.repoRoot);
      } catch (error: unknown) {
        // degradation-audit: reported — a repository without a local checkout has nothing to sweep.
        this.logger.error(
          'Review attempt source sweep failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }
    if (released > 0)
      this.logger.info(
        `Review startup removed ${released} ended attempt sources`,
      );
    return released;
  }

  /** Best-effort: frees the attempt's checkout after it ended; never fails the attempt. */
  private async releaseAttemptSource(claim: ReviewQueueClaim): Promise<void> {
    try {
      const roots = await resolveReviewRoots(this.environment, claim.repo);
      await this.worktree.releaseSource(
        claim.repo,
        roots.repoRoot,
        roots.attemptsRoot,
        claim.attemptId,
      );
    } catch (error: unknown) {
      // degradation-audit: reported — the startup sweep retries ended attempts that kept src/.
      this.logger.error(
        'Review attempt source cleanup failed',
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  /** Polls every enabled repository; one repository's failure does not stop the others. */
  private async pollEnabledRepositories(): Promise<number> {
    const settings = await this.settingsStore.getSettings();
    let count = 0;
    for (const repo of settings?.repositories.filter(
      (entry) => entry.enabled,
    ) ?? []) {
      try {
        count += await this.pollAndRecord({
          owner: repo.owner,
          name: repo.name,
        });
      } catch (error: unknown) {
        this.logger.error(
          'Review discovery failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }
    return count;
  }

  /** Host starts this detached from cron and owns its lifetime. */
  async drain(
    owner: string,
    deadlineMs: number,
    signal?: AbortSignal,
  ): Promise<number> {
    if (this.workerActive) return 0;
    this.workerActive = true;
    const jobs = new Set<Promise<void>>();
    let count = 0;
    try {
      if (signal?.aborted || Date.now() >= deadlineMs) return 0;
      const maxConcurrentPrs =
        (await this.settingsStore.getSettings())?.maxConcurrentPrs ??
        DEFAULT_MAX_CONCURRENT_PRS;
      await this.queue.reconcileStartup([]); // Reclaim expired leases, including leases left by other hosts.
      while (!signal?.aborted && (Date.now() < deadlineMs || jobs.size > 0)) {
        if (jobs.size >= maxConcurrentPrs) {
          await Promise.race(jobs);
          continue;
        }
        try {
          const claim = await this.queue.claim(
            owner,
            REVIEW_LEASE_MS,
            maxConcurrentPrs,
          );
          if (claim) {
            const job = this.process(claim, signal)
              .catch((error: unknown) => {
                this.logger.error(
                  'Review job finalization failed',
                  new Error(
                    sanitizeReviewFailureMessage(
                      error instanceof Error
                        ? error.message
                        : 'Unknown review job error',
                    ),
                  ),
                );
              })
              .finally(() => jobs.delete(job));
            jobs.add(job);
            count++;
            continue;
          }
          if (jobs.size === 0) break;
          // A sibling job can hold the drain for an hour; free PRs whose lease expired meanwhile.
          await this.queue.reconcileStartup([]);
        } catch (error: unknown) {
          this.logger.error(
            'Review queue claim failed',
            new Error(
              sanitizeReviewFailureMessage(
                error instanceof Error
                  ? error.message
                  : 'Unknown review claim error',
              ),
            ),
          );
        }
        const delay =
          jobs.size > 0
            ? REVIEW_REFILL_MS
            : Math.min(REVIEW_REFILL_MS, deadlineMs - Date.now());
        if (delay > 0) await waitForReviewRefill(jobs, delay, signal);
      }
      return count;
    } finally {
      await Promise.allSettled(jobs);
      this.workerActive = false;
    }
  }

  private async process(
    claim: ReviewQueueClaim,
    workerSignal?: AbortSignal,
  ): Promise<void> {
    if (workerSignal?.aborted) return;
    const leaseController = new AbortController();
    // The attempt's own time limit. A stage that loses its completion signal cannot hold the attempt,
    // its lease and its commit status open past it.
    const deadlineController = new AbortController();
    const signal = AbortSignal.any([
      ...(workerSignal ? [workerSignal] : []),
      leaseController.signal,
      deadlineController.signal,
    ]);
    const {
      attemptId,
      lease: { owner },
      generation,
    } = claim;
    // Widened on purpose: the stage pipeline assigns these inside a closure, which narrowing does not see.
    let status = 'succeeded' as ReviewReleaseStatus;
    let requeue = undefined as ReviewStageRequeue['result'] | undefined;
    let failure = undefined as ReviewFailure | undefined;
    let acceptedSeverities: ReviewSeverity[] = [];
    let publicationBlocked = false as boolean;
    let skipReason = undefined as 'docs-only' | undefined;
    // What a partial status can claim: zero until the lens stage reports.
    let coverage: ReviewStatusCoverage = {
      completedLenses: 0,
      totalLenses: 0,
      published: false,
    };
    let failureStage: ReviewFailureStage = 'discovery';
    let attemptDeadline = Date.now() + REVIEW_ATTEMPT_WINDOW_MS;
    const hardDeadline = Date.now() + REVIEW_ATTEMPT_MAX_MS;
    /** Why a partial attempt stopped early, so its status names the stage that did not finish. */
    let stoppedBy: ReviewStatusInterruption['reason'] | undefined;
    /** A heartbeat proved the lease gone (expired or claimed by another owner): this process must not end the attempt. */
    let leaseLost = false;
    /** Set when the attempt ends; a stage that outlived its grace period can no longer move the status. */
    let finalized = false;
    const retry = async <T>(
      run: (stageSignal: AbortSignal, deadline: number) => Promise<T>,
    ): Promise<T> => {
      const deadline = Math.min(attemptDeadline, hardDeadline);
      const result = await runReviewStageWithRetry(
        (stageSignal) => run(stageSignal, deadline),
        { stage: failureStage, deadline: new Date(deadline), signal },
      );
      if (result.kind === 'requeue') throw new ReviewStageRequeue(result);
      return result.value;
    };
    const guard = async (): Promise<boolean> => {
      const previous = failureStage;
      failureStage = 'other';
      const result = await retry((stageSignal) =>
        this.guard(claim, stageSignal),
      );
      failureStage = previous;
      return result;
    };
    let pendingHeartbeat: Promise<void> | undefined;
    let heartbeatErrors = 0;
    // Distinct from leaseLost: repeated write failures never confirmed the lease is gone, only that
    // this process could not prove it still holds it. The interruption reason must not call that a
    // confirmed loss, but the abort and the owner-guarded release below are still correct either way.
    let heartbeatFailed = false;
    const heartbeat = setInterval(() => {
      if (signal.aborted || pendingHeartbeat) return;
      pendingHeartbeat = (async () => {
        try {
          if (await this.queue.heartbeat(attemptId, owner, REVIEW_LEASE_MS)) {
            heartbeatErrors = 0;
            attemptDeadline = Date.now() + REVIEW_ATTEMPT_WINDOW_MS;
          } else {
            leaseLost = true;
            leaseController.abort();
          }
        } catch {
          // One failed write (e.g. a locked database) still leaves the lease valid until the next beat.
          heartbeatErrors++;
          this.logger.error(
            'Review lease heartbeat failed',
            new Error('Review lease heartbeat failed'),
          );
          if (heartbeatErrors >= REVIEW_HEARTBEAT_MAX_ERRORS) {
            heartbeatFailed = true;
            leaseController.abort();
          }
        }
      })().finally(() => {
        pendingHeartbeat = undefined;
      });
    }, REVIEW_HEARTBEAT_MS);
    heartbeat.unref();
    const deadlineTimer = setTimeout(
      () => deadlineController.abort(),
      REVIEW_ATTEMPT_MAX_MS,
    );
    deadlineTimer.unref();
    // After an abort the stages get a grace period to settle. A stage that ignores its signal is abandoned,
    // so the attempt still ends: its lease is released and its status gets a final state.
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    let pendingRenewal: Promise<void> | undefined;
    const abandoned = new Promise<true>((resolve) => {
      onAbort = () => {
        graceTimer = setTimeout(() => resolve(true), REVIEW_ABORT_GRACE_MS);
        graceTimer.unref();
        // Shutdown leaves the attempt to resume and a proven loss leaves it to its new owner: neither releases it.
        if (workerSignal?.aborted || leaseLost) return;
        const inFlight = pendingHeartbeat;
        pendingRenewal = (async () => {
          // A beat still in flight must not shorten the renewed lease after it lands.
          await inFlight;
          if (leaseLost) return;
          try {
            if (
              !(await this.queue.heartbeat(
                attemptId,
                owner,
                REVIEW_ABORT_LEASE_MS,
              ))
            )
              leaseLost = true;
          } catch (error: unknown) {
            // A renewal write that throws never extended the lease. Treat it the same as a
            // renewal that reported the lease gone, so release is left to reconcileExpiredLeases
            // instead of being attempted against a lease already known to be unextended.
            leaseLost = true;
            this.logger.error(
              'Review lease renewal for the abort grace period failed',
              error instanceof Error ? error : new Error(String(error)),
            );
          }
        })();
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
    const pipeline = (async (): Promise<void> => {
      try {
        await this.statuses?.claimed(claim, this.lenses.selectedLensCount);
        if (signal?.aborted) {
          status = 'partial';
          return;
        }
        if (!(await guard())) {
          status = signal?.aborted ? 'partial' : 'superseded';
          return;
        }
        failureStage = 'context';
        const context = await this.stage(
          claim,
          'context',
          0,
          ContextSchema,
          () =>
            retry((stageSignal, deadline) =>
              this.context.run(claim, deadline, stageSignal),
            ),
          signal,
        );
        if (!context) {
          status = 'partial';
          return;
        }
        if (context.skipped === 'docs-only') {
          if (signal.aborted) {
            status = 'partial';
            return;
          }
          if (!(await guard())) {
            status = signal.aborted ? 'partial' : 'superseded';
            return;
          }
          skipReason = 'docs-only';
          return;
        }
        if (signal?.aborted) {
          status = 'partial';
          return;
        }
        if (!(await guard())) {
          status = signal?.aborted ? 'partial' : 'superseded';
          return;
        }
        failureStage = 'lanes';
        // One lane-choice state per attempt: lane settings and catalogs are read once, the lane list per role.
        const lanes = this.laneSelection.beginAttempt(signal);
        const triage = await this.stage(
          claim,
          TRIAGE_STAGE.name,
          TRIAGE_STAGE.ordinal,
          z.unknown(),
          () =>
            retry((stageSignal, deadline) =>
              this.triage.run(claim, context, deadline, lanes, stageSignal),
            ),
          signal,
          triageRetry,
        );
        if (!triage) {
          status = 'partial';
          return;
        }
        if (
          typeof triage === 'object' &&
          'status' in triage &&
          triage.status === 'partial' &&
          'reason' in triage &&
          triage.reason === 'deadline' &&
          !('deadlinePublished' in triage && triage.deadlinePublished)
        ) {
          status = 'partial';
          return;
        }
        if (
          !triage ||
          (typeof triage === 'object' &&
            triage !== null &&
            'status' in triage &&
            (triage.status === 'partial' ||
              ('deadlinePublished' in triage &&
                triage.deadlinePublished === true)))
        )
          status = 'partial';
        if (signal?.aborted) {
          status = 'partial';
          return;
        }
        if (!(await guard())) {
          status = signal?.aborted ? 'partial' : 'superseded';
          return;
        }
        let lensResults: LensStageResult;
        try {
          lensResults = await retry((stageSignal, deadline) =>
            this.lenses.run(
              claim,
              context,
              deadline,
              lanes,
              stageSignal,
              (completed, total) =>
                finalized
                  ? Promise.resolve()
                  : (this.statuses?.lensCompleted(claim, completed, total) ??
                    Promise.resolve()),
            ),
          );
        } catch (error: unknown) {
          if (!(signal?.aborted || error instanceof ReviewStageDeadlineError))
            throw error;
          // The retry wrapper discards this stage's own return value once the signal is aborted, even
          // though `run` already resolved with whatever lenses it finished. Recover those from their
          // checkpoints instead of reporting zero coverage for lenses that in fact already ran.
          const recovered = await this.lenses.readCheckpointedResults(
            claim.attemptId,
          );
          coverage = {
            completedLenses: recovered.filter(
              (entry) =>
                entry.result.status === 'completed' &&
                !entry.result.deadlinePublished,
            ).length,
            totalLenses: recovered.length,
            salvagedLenses: recovered.filter(
              (entry) => entry.result.deadlinePublished,
            ).length,
            published: false,
          };
          status = 'partial';
          return;
        }
        coverage = {
          completedLenses: lensResults.filter(
            (entry) =>
              entry.result.status === 'completed' &&
              !entry.result.deadlinePublished,
          ).length,
          totalLenses: lensResults.length,
          salvagedLenses: lensResults.filter(
            (entry) => entry.result.deadlinePublished,
          ).length,
          published: false,
        };
        if (
          context.coverage.some(
            (entry) =>
              entry === 'diff-truncated' ||
              entry.startsWith('prompt:truncated:'),
          )
        )
          status = 'partial';
        if (
          lensResults.some(
            (entry) =>
              entry.result.status === 'partial' ||
              entry.result.deadlinePublished,
          )
        )
          status = 'partial';
        if (
          lensResults.length > 0 &&
          lensResults.every(
            (entry) =>
              entry.result.status === 'partial' &&
              entry.result.reason === 'deadline' &&
              !entry.result.deadlinePublished,
          )
        )
          return;
        if (signal?.aborted) {
          status = 'partial';
          return;
        }
        if (!(await guard())) {
          status = signal?.aborted ? 'partial' : 'superseded';
          return;
        }
        failureStage = 'verification';
        const verdicts = await this.stage(
          claim,
          VERIFICATION_STAGE.name,
          VERIFICATION_STAGE.ordinal,
          VerificationSchema,
          () =>
            retry((stageSignal, deadline) =>
              this.verification.run(
                claim,
                context,
                lensResults,
                deadline,
                lanes,
                stageSignal,
              ),
            ),
          signal,
          verificationRetry,
        );
        if (!verdicts) {
          status = 'partial';
          return;
        }
        // A verifier batch salvaged at its window keeps its verdicts, but the run stays partial.
        const verifierSalvaged = verdicts.some(
          (entry) =>
            entry.result.status === 'completed' &&
            entry.result.deadlinePublished,
        );
        if (
          verifierSalvaged ||
          verdicts.some((entry) => entry.verification === 'unavailable')
        )
          status = 'partial';
        if (verifierSalvaged) coverage = { ...coverage, verifierSalvaged };
        coverage = { ...coverage, ...verificationGapCoverage(verdicts) };
        acceptedSeverities = verdicts
          .filter(
            (entry) =>
              entry.result.status === 'completed' &&
              'verdict' in entry.result.output &&
              entry.result.output.verdict === 'accepted',
          )
          .map((entry) => entry.finding.severity);
        if (signal?.aborted) {
          status = 'partial';
          return;
        }
        if (!(await guard())) {
          status = signal?.aborted ? 'partial' : 'superseded';
          return;
        }
        failureStage = 'publication';
        publicationBlocked = !(await retry(
          async () =>
            this.policy.publication(
              await this.environment.settings(),
              await this.environment.baseConfig(claim.repo, context.baseSha),
              claim.repo,
            ).allowed,
        ));
        const publication = await this.stage(
          claim,
          'publication',
          4,
          z.object({
            artifactPath: z.string(),
            exportPath: z.string(),
            acceptedCount: z.number(),
            suppressedCount: z.number(),
          }),
          () =>
            retry((stageSignal) =>
              this.publication.run(
                claim,
                context,
                lensResults,
                verdicts,
                stageSignal,
                typeof triage === 'object' &&
                  triage !== null &&
                  'status' in triage &&
                  (triage.status === 'completed' ||
                    ('deadlinePublished' in triage &&
                      triage.deadlinePublished === true)),
                completedTriageFamily(triage),
              ),
            ),
          signal,
        );
        if (!publication) status = 'partial';
        // A policy-blocked publication returns without posting anything.
        else coverage = { ...coverage, published: !publicationBlocked };
      } catch (error: unknown) {
        if (signal.aborted || error instanceof ReviewStageDeadlineError) {
          status = 'partial';
          if (error instanceof ReviewStageDeadlineError) stoppedBy = 'deadline';
        } else if (error instanceof ReviewPublicationStaleHeadError) {
          status = 'superseded';
        } else {
          if (error instanceof ReviewStageRequeue) requeue = error.result;
          status = 'failed';
          failure =
            requeue?.failure ?? classifyReviewFailure(error, failureStage);
          const original = requeue ? requeue.error : error;
          const cause =
            original !== null &&
            typeof original === 'object' &&
            'cause' in original
              ? original.cause
              : undefined;
          const causeCode = describeNetworkCause(cause);
          this.logger.error(
            new Error('Review attempt failed: ' + failure.message),
            {
              attemptId,
              ...failure,
              ...(causeCode && /^[\w.-]{1,80}$/.test(causeCode)
                ? { causeCode }
                : {}),
            },
          );
        }
      }
    })();
    let abandonedRun = false;
    try {
      abandonedRun = await Promise.race([
        pipeline.then(() => false as const),
        abandoned,
      ]);
    } finally {
      finalized = true;
      clearTimeout(deadlineTimer);
      clearTimeout(graceTimer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
      if (abandonedRun) {
        // The abandoned stage keeps running detached; its signal is aborted, so it can no longer publish.
        status = 'partial';
        requeue = undefined;
        failure = undefined;
        this.logger.warn(
          'Review attempt abandoned a stage that did not stop after its signal',
          { attemptId, stage: failureStage },
        );
      }
      // Snapshot before the first await: an abandoned stage may still assign these variables.
      const end = {
        status,
        requeue,
        failure,
        publicationBlocked,
        acceptedSeverities,
        skipReason,
      };
      const reason: ReviewStatusInterruption['reason'] | undefined =
        stoppedBy ??
        (deadlineController.signal.aborted
          ? 'deadline'
          : heartbeatFailed
            ? 'heartbeat-failed'
            : leaseController.signal.aborted
              ? 'lease-lost'
              : undefined);
      const endCoverage: ReviewStatusCoverage =
        end.status === 'partial' && reason
          ? { ...coverage, interruption: { reason, stage: failureStage } }
          : coverage;
      clearInterval(heartbeat);
      await pendingHeartbeat;
      await pendingRenewal;
      // Shutdown leaves the attempt to resume after restart; a proven lease loss leaves it to its new owner or to
      // lease reconciliation. Otherwise this process still owns the lease (the release is owner-guarded) and ends it.
      if (!workerSignal?.aborted && !leaseLost) {
        let ended: boolean;
        if (end.requeue) {
          // The terminal result already commits the failure and releases the lease in the queue transaction.
          const requeued = await this.queue.requeue(attemptId, owner, {
            generation: generation ?? 0,
            failure: end.requeue.failure,
            rateLimitDueAt: end.requeue.dueAt.toISOString(),
          });
          ended = requeued === 'terminal';
          // The attempt waits for its due time: replace the last progress row, which would read as a stalled review.
          if (requeued === 'requeued')
            await this.statuses?.requeued(claim, end.requeue.failure);
        } else {
          ended = await this.queue.release(attemptId, owner, end.status, {
            generation,
            ...(end.failure && { terminalFailure: true, failure: end.failure }),
          });
        }
        if (ended) {
          try {
            if (end.skipReason && end.status === 'succeeded')
              await this.statuses?.skipped(claim, end.skipReason);
            else
              await this.statuses?.finished(
                claim,
                end.status === 'failed'
                  ? 'failed'
                  : end.status === 'partial'
                    ? 'partial'
                    : end.status === 'superseded'
                      ? 'cancelled'
                      : end.publicationBlocked
                        ? 'publication-blocked'
                        : 'complete',
                end.acceptedSeverities,
                endCoverage,
              );
          } finally {
            await this.releaseAttemptSource(claim);
          }
        }
      }
    }
  }

  private async guard(
    claim: ReviewQueueClaim,
    signal: AbortSignal,
  ): Promise<boolean> {
    signal.throwIfAborted();
    await resolveReviewRoots(this.environment, claim.repo);
    signal.throwIfAborted();
    const pull = await this.github.getPull(claim.repo, claim.prNumber, signal);
    signal.throwIfAborted();
    if (pull.headSha !== claim.headSha) return false;
    const settings = await this.environment.settings();
    if (signal?.aborted) return false;
    const baseConfig = await this.environment.baseConfig(
      claim.repo,
      pull.baseSha,
    );
    if (signal?.aborted) return false;
    const eligible = this.policy.eligibility({
      owner: claim.repo.owner,
      name: claim.repo.name,
      authorLogin: pull.authorLogin,
      state: pull.state,
      draft: pull.draft,
      headIsFork: pull.headIsFork,
      headRepoId: pull.headRepoId,
      baseRepoId: pull.baseRepoId,
      settings,
      baseConfig,
    });
    return eligible.eligible;
  }

  /**
   * Runs one checkpointed stage; a completed prior row is reused. `retry` names a result that must run
   * again on resume: that row is saved `interrupted` with the reason and no checkpoint.
   */
  private async stage<T>(
    claim: ReviewQueueClaim,
    name: string,
    ordinal: number,
    schema: z.ZodType<T>,
    run: () => Promise<T>,
    signal?: AbortSignal,
    retry?: (value: T) => string | null,
  ): Promise<T | null> {
    if (signal?.aborted) return null;
    const prior = (await this.repository.getStages(claim.attemptId)).find(
      (row) => row.stage === name && row.ordinal === ordinal,
    );
    if (signal?.aborted) return null;
    if (prior?.state === 'completed')
      return signal?.aborted
        ? null
        : schema.parse(
            await this.repository.getCheckpoint(claim.attemptId, name, ordinal),
          );
    const startedAt = new Date().toISOString();
    const row: ReviewStageRecord = {
      attemptId: claim.attemptId,
      stage: name,
      ordinal,
      state: 'running',
      startedAt,
      endedAt: null,
      outcome: null,
      errorSummary: null,
      artifactHash: null,
      artifactPath: null,
    };
    await this.repository.saveStage(row);
    // An aborted stage ends `interrupted` with no checkpoint, so it reruns on resume and no row stays `running` (req 7.3).
    const interrupt = async (): Promise<null> => {
      await this.repository.closeRunningStage(
        claim.attemptId,
        name,
        ordinal,
        startedAt,
        new Date().toISOString(),
      );
      return null;
    };
    try {
      if (signal?.aborted) return await interrupt();
      const value = await run();
      if (signal?.aborted) return await interrupt();
      const retryReason = retry?.(value) ?? null;
      if (retryReason !== null) {
        await this.repository.saveStage({
          ...row,
          state: 'interrupted',
          endedAt: new Date().toISOString(),
          outcome: 'partial',
          errorSummary: retryReason,
        });
        return value;
      }
      await this.repository.saveCheckpoint(
        claim.attemptId,
        name,
        ordinal,
        value,
      );
      if (signal?.aborted) return await interrupt();
      const artifactPath =
        typeof value === 'object' &&
        value !== null &&
        'artifactPath' in value &&
        typeof value.artifactPath === 'string'
          ? value.artifactPath
          : null;
      await this.repository.saveStage({
        ...row,
        state: 'completed',
        endedAt: new Date().toISOString(),
        outcome: 'completed',
        artifactPath,
      });
      return value;
    } catch (error: unknown) {
      if (
        signal?.aborted ||
        error instanceof ReviewStageRequeue ||
        error instanceof ReviewStageDeadlineError
      )
        await interrupt();
      else
        await this.repository.saveStage({
          ...row,
          state: 'failed',
          endedAt: new Date().toISOString(),
          errorSummary: sanitizeReviewFailureMessage(
            error instanceof Error ? error.message : 'Unknown stage error',
          ),
        });
      throw error;
    }
  }
}
