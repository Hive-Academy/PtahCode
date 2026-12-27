import { inject, injectable } from 'tsyringe';
import { DEFAULT_MAX_CONCURRENT_PRS, MaxConcurrentPrsSchema, RepoIdentitySchema, ShaSchema, type RepoIdentity, type ReviewRun } from '@ptah-extension/review-contracts';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { REVIEW_CORE_TOKENS } from '../di/tokens';
import type { ReviewFailure } from './review-failure';
import { ReviewStatusCoordinatorService } from './status/review-status-coordinator.service';

export interface IReviewClock { now(): Date }
export interface ReviewQueueHead {
  repo: RepoIdentity;
  prNumber: number;
  headSha: string;
}
export interface ReviewQueueAttempt extends ReviewQueueHead {
  attemptId: string;
  trigger: ReviewRun['trigger'];
  queuedAt: string;
  firstQueuedAt?: string;
  generation?: number;
  skipped?: boolean;
  dryRun?: boolean;
}
export interface ReviewQueueLease {
  /** Unique claim token. Pass this value back to heartbeat, release, and requeue. */
  owner: string;
  expiresAt: string;
}
export interface ReviewQueueClaim extends ReviewQueueAttempt {
  lease: ReviewQueueLease;
}

export type ReviewReleaseStatus = 'succeeded' | 'partial' | 'failed' | 'superseded';

export interface ReviewReleaseOptions {
  generation?: number;
  terminalFailure?: boolean;
  failure?: ReviewFailure;
}

export interface ReviewRequeueOptions {
  generation: number;
  failure: ReviewFailure;
  rateLimitDueAt?: string;
  maxAutomaticRequeues?: number;
}

export type ReviewRequeueResult = 'requeued' | 'terminal' | 'stale';

/**
 * One attempt that a lease-reconciliation pass (not a live orchestrator) decided the fate of:
 * 'cancelled' when its head is no longer eligible, 'requeued' when it goes back in the queue.
 */
export interface ReviewReconciledAttempt extends ReviewQueueAttempt {
  disposition: 'cancelled' | 'requeued';
}

export interface ReviewMentionScanState {
  /** Inclusive lower bound for comment creation, in UTC milliseconds. */
  enabledAtMs: number;
  watermarkMs: number | null;
  dryRun: boolean;
}

export interface ReviewMentionCandidate {
  commentId: number;
  createdAtMs: number;
  disposition: 'authorized' | 'denied' | 'ineligible';
}

export type ReviewMentionDecision = {
  head: ReviewQueueHead;
  expected: ReviewMentionScanState;
} & (
  | { kind: 'complete'; scanStartedAtMs: number; candidates: readonly ReviewMentionCandidate[] }
  | { kind: 'receipt-only'; candidates: readonly (ReviewMentionCandidate & { disposition: 'denied' })[] }
);

export type ReviewMentionDecisionResult =
  | { kind: 'accepted'; attempt: ReviewQueueAttempt; commentId: number }
  | { kind: 'consumed' }
  | { kind: 'stale' };

/** Optional capability for hosts that persist scheduled mention scans. */
export interface IReviewMentionQueueRepository {
  getMentionScanState(head: ReviewQueueHead): Promise<ReviewMentionScanState | null>;
  getMentionReceiptIds(head: ReviewQueueHead, commentIds: readonly number[]): Promise<ReadonlySet<number>>;
  decideMention(decision: ReviewMentionDecision, queuedAt: string): Promise<ReviewMentionDecisionResult>;
}

/** Claims use FIFO slots, due times, and a database-wide cap with one running attempt per PR. */
export interface IReviewQueueRepository {
  enqueueDiscovered(head: ReviewQueueHead, queuedAt: string, dryRun: boolean): Promise<ReviewQueueAttempt>;
  recordDraft(head: ReviewQueueHead, queuedAt: string): Promise<void>;
  enqueueManual(head: ReviewQueueHead, attemptId: string, queuedAt: string, dryRun?: boolean): Promise<ReviewQueueAttempt>;
  claimNext(owner: string, now: string, expiresAt: string, maxConcurrentPrs?: number): Promise<ReviewQueueClaim | null>;
  heartbeat(attemptId: string, owner: string, now: string, expiresAt: string): Promise<boolean>;
  release(attemptId: string, owner: string, status: ReviewReleaseStatus, now: string, options?: ReviewReleaseOptions): Promise<boolean>;
  requeue?(attemptId: string, owner: string, now: string, options: ReviewRequeueOptions): Promise<ReviewRequeueResult>;
  reconcileExpiredLeases(now: string): Promise<ReviewReconciledAttempt[]>;
}

@injectable()
export class ReviewQueueService {
  constructor(
    @inject(REVIEW_CORE_TOKENS.QUEUE_REPOSITORY)
    private readonly repository: IReviewQueueRepository & Partial<IReviewMentionQueueRepository>,
    @inject(REVIEW_CORE_TOKENS.CLOCK) private readonly clock: IReviewClock,
    @inject(TOKENS.LOGGER) private readonly logger: Pick<Logger, 'info'>,
    @inject(ReviewStatusCoordinatorService) private readonly statuses?: ReviewStatusCoordinatorService,
  ) {}

  /** Called by polling; updates the active head and queued intents transactionally. */
  async discover(head: ReviewQueueHead, dryRun = true): Promise<ReviewQueueAttempt> {
    this.validateHead(head);
    const attempt = await this.repository.enqueueDiscovered(head, this.clock.now().toISOString(), dryRun);
    if (!attempt.skipped) await this.statuses?.enqueued(attempt);
    return attempt;
  }

  recordDraft(head: ReviewQueueHead): Promise<void> {
    this.validateHead(head);
    return this.repository.recordDraft(head, this.clock.now().toISOString());
  }

  /** Caller supplies a unique ID; repository must enforce uniqueness atomically. */
  async retry(head: ReviewQueueHead, attemptId: string, dryRun = true): Promise<ReviewQueueAttempt> {
    this.validateHead(head);
    if (!attemptId.trim() || attemptId.length > 64) throw new Error('Invalid review attempt ID');
    const attempt = await this.repository.enqueueManual(head, attemptId, this.clock.now().toISOString(), dryRun);
    await this.statuses?.enqueued(attempt);
    return attempt;
  }

  supportsMentionReviews(): boolean {
    return !!(this.repository.getMentionScanState && this.repository.getMentionReceiptIds && this.repository.decideMention);
  }

  getMentionScanState(head: ReviewQueueHead): Promise<ReviewMentionScanState | null> {
    this.validateHead(head);
    if (!this.repository.getMentionScanState) throw new Error('Review repository does not support mention scans');
    return this.repository.getMentionScanState(head);
  }

  getMentionReceiptIds(head: ReviewQueueHead, commentIds: readonly number[]): Promise<ReadonlySet<number>> {
    this.validateHead(head);
    if (!this.repository.getMentionReceiptIds) throw new Error('Review repository does not support mention receipts');
    return this.repository.getMentionReceiptIds(head, commentIds);
  }

  async decideMention(decision: ReviewMentionDecision): Promise<ReviewMentionDecisionResult> {
    this.validateHead(decision.head);
    if (!this.repository.decideMention) throw new Error('Review repository does not support mention decisions');
    const result = await this.repository.decideMention(decision, this.clock.now().toISOString());
    if (result.kind === 'accepted') {
      try {
        await this.statuses?.enqueued(result.attempt);
      } catch {
        // The receipt and attempt have already committed.
        this.logger.info('Review mention accepted, but the enqueue status notification failed');
      }
    }
    return result;
  }

  claim(owner: string, leaseMs: number, maxConcurrentPrs = DEFAULT_MAX_CONCURRENT_PRS): Promise<ReviewQueueClaim | null> {
    this.validateLease(owner, leaseMs);
    const now = this.clock.now();
    return this.repository.claimNext(owner, now.toISOString(), new Date(now.getTime() + leaseMs).toISOString(), MaxConcurrentPrsSchema.parse(maxConcurrentPrs));
  }

  heartbeat(attemptId: string, owner: string, leaseMs: number): Promise<boolean> {
    this.validateLease(owner, leaseMs);
    const now = this.clock.now();
    return this.repository.heartbeat(attemptId, owner, now.toISOString(), new Date(now.getTime() + leaseMs).toISOString());
  }

  release(attemptId: string, owner: string, status: ReviewReleaseStatus, options?: ReviewReleaseOptions): Promise<boolean> {
    if (!owner.trim()) throw new Error('Missing review lease owner');
    return this.repository.release(attemptId, owner, status, this.clock.now().toISOString(), options);
  }

  requeue(attemptId: string, owner: string, options: ReviewRequeueOptions): Promise<ReviewRequeueResult> {
    if (!owner.trim()) throw new Error('Missing review lease owner');
    if (!this.repository.requeue) throw new Error('Review repository does not support automatic requeue');
    return this.repository.requeue(attemptId, owner, this.clock.now().toISOString(), options);
  }

  /** Caller fetches current open heads; run independently of cron catch-up. */
  async reconcileStartup(heads: ReviewQueueHead[]): Promise<number> {
    const reconciled = await this.repository.reconcileExpiredLeases(this.clock.now().toISOString());
    for (const attempt of reconciled) {
      try {
        if (attempt.disposition === 'cancelled') await this.statuses?.cancelled(attempt);
        else await this.statuses?.leaseReclaimed(attempt);
      } catch {
        // The reconciliation already committed; a lost status notification is not retried here.
        this.logger.info('Review lease reconciliation succeeded, but its status notification failed');
      }
    }
    const latest = new Map<string, ReviewQueueHead>();
    for (const head of heads) {
      this.validateHead(head);
      latest.set(`${head.repo.owner}/${head.repo.name}#${head.prNumber}`, head);
    }
    for (const head of latest.values()) await this.discover(head);
    this.logger.info(`Review startup reconciled ${latest.size} heads`);
    return latest.size;
  }

  private validateHead(head: ReviewQueueHead): void {
    if (!RepoIdentitySchema.safeParse(head.repo).success ||
        !Number.isSafeInteger(head.prNumber) || head.prNumber < 1 ||
        !ShaSchema.safeParse(head.headSha).success) throw new Error('Invalid review queue head');
  }

  private validateLease(owner: string, leaseMs: number): void {
    if (!owner.trim() || !Number.isSafeInteger(leaseMs) || leaseMs < 1 || leaseMs > 86_400_000) {
      throw new Error('Invalid review lease');
    }
  }
}
