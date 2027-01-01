import { hostname } from 'node:os';
import { inject, injectable } from 'tsyringe';
import type {
  IReviewStatusPort,
  ReviewStatusTarget,
  ReviewStatusUpdate,
} from '@ptah-extension/review-contracts';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { REVIEW_CORE_TOKENS } from '../../di/tokens';
import type {
  IReviewRepository,
  ReviewStatusSyncRecord,
} from '../persistence/review-repository.interface';
import type { ReviewQueueAttempt } from '../review-queue.service';
import { sanitizeReviewFailureMessage } from '../review-failure-sanitizer';
import type { ReviewFailure } from '../review-failure';
import {
  reviewStatusConclusion,
  type ReviewOutcome,
  type ReviewSeverity,
  type ReviewStatusCoverage,
} from './review-status-conclusion';
import { fitStatusDescription } from './review-status-description';

const HEAD_MOVED = 'Review superseded by a newer head';
/** A requeued attempt waits in the queue again; its status says so instead of keeping the last progress row. */
const PAUSED_PREFIX = 'Review paused';
const RETRY_MS = 60_000;
/** A token that lacks permission stays that way until the operator changes it, so retry rarely. */
const BLOCKED_RETRY_MS = 30 * 60_000;
const MAX_RATE_LIMIT_MS = 60 * 60_000;
/** The same failure for the same repository is logged at most once in this window. */
const LOG_QUIET_MS = 10 * 60_000;
const BLOCKING_CODES: ReadonlySet<string> = new Set([
  'permission',
  'authentication',
  'missing-token',
  'rate-limit',
]);

interface StatusWriteFailure {
  code: string | null;
  retryAt: number | null;
}

function describeFailure(error: unknown): StatusWriteFailure {
  if (error === null || typeof error !== 'object')
    return { code: null, retryAt: null };
  const code =
    'code' in error && typeof error.code === 'string' ? error.code : null;
  const at =
    'retryAt' in error && error.retryAt instanceof Date
      ? error.retryAt.getTime()
      : NaN;
  return { code, retryAt: Number.isFinite(at) ? at : null };
}

@injectable()
export class ReviewStatusCoordinatorService {
  readonly machineId = hostname();
  private readonly writes = new Map<string, Promise<void>>();
  /** Per repository: GitHub refused the status write, so later rows wait instead of repeating the call. */
  private readonly blocked = new Map<
    string,
    { until: number; summary: string }
  >();
  private readonly lastLogged = new Map<string, number>();
  constructor(
    @inject(REVIEW_CORE_TOKENS.REVIEW_REPOSITORY)
    private readonly repository: IReviewRepository,
    @inject(REVIEW_CORE_TOKENS.STATUS_PORT)
    private readonly port: IReviewStatusPort,
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
  ) {}

  async enqueued(attempt: ReviewQueueAttempt): Promise<void> {
    if (attempt.skipped || attempt.dryRun) return;
    await this.update(attempt, 'pending', 'Review queued');
  }

  async claimed(
    attempt: ReviewQueueAttempt,
    totalLenses: number,
  ): Promise<void> {
    if (attempt.dryRun) return;
    await this.update(attempt, 'pending', `Reviewing… 0/${totalLenses} lenses`);
  }

  async lensCompleted(
    attempt: ReviewQueueAttempt,
    completed: number,
    total: number,
  ): Promise<void> {
    if (attempt.dryRun) return;
    await this.update(
      attempt,
      'pending',
      `Reviewing… ${completed}/${total} lenses`,
    );
  }

  /**
   * The attempt was put back in the queue after a transient failure and runs again later. Its last
   * progress row ("Reviewing… n/m lenses") would otherwise stay on the commit until that run starts.
   */
  async requeued(
    attempt: ReviewQueueAttempt,
    failure: ReviewFailure,
  ): Promise<void> {
    if (attempt.dryRun) return;
    const cause =
      failure.code === 'github-rate-limit'
        ? 'GitHub rate limit'
        : `transient ${failure.stage} failure`;
    await this.update(
      attempt,
      'pending',
      `${PAUSED_PREFIX} (${cause}); automatic retry queued`,
    );
  }

  async finished(
    attempt: ReviewQueueAttempt,
    outcome: ReviewOutcome,
    severities: readonly ReviewSeverity[],
    coverage?: ReviewStatusCoverage,
  ): Promise<void> {
    if (attempt.dryRun) return;
    const conclusion = reviewStatusConclusion(outcome, severities, coverage);
    await this.update(attempt, conclusion.state, conclusion.description);
    // A 'complete' outcome, or a 'partial' one whose accepted findings were published, already
    // replaced the "Reviewing…" comment with the real walkthrough. Every other outcome ended
    // the attempt before publication ran, so that comment is left stale unless cleared here.
    const published =
      outcome === 'complete' ||
      (outcome === 'partial' && coverage?.published === true);
    if (!published)
      await this.clearStaleProgress(attempt, conclusion.description);
  }

  /**
   * A lease-reconciliation pass, not a live orchestrator, decided this attempt is no longer
   * eligible to run (its head moved on, or the PR closed). No ReviewOutcome applies here.
   */
  async cancelled(attempt: ReviewQueueAttempt): Promise<void> {
    if (attempt.dryRun) return;
    const description =
      'Review cancelled; a newer attempt replaced it, or none is eligible; not blocking';
    await this.update(attempt, 'success', description);
    await this.clearStaleProgress(attempt, description);
  }

  /**
   * A lease-reconciliation pass put the attempt back in the queue after its owner stopped
   * renewing the lease (crash, restart, or a host that will not come back). The commit status
   * stays 'pending', so publish() already replaces the stale "Reviewing…" comment.
   */
  async leaseReclaimed(attempt: ReviewQueueAttempt): Promise<void> {
    if (attempt.dryRun) return;
    await this.update(
      attempt,
      'pending',
      `${PAUSED_PREFIX} (lease expired after an interrupted run); automatic retry queued`,
    );
  }

  /** A run that stopped before the lens stages because it had nothing reviewable. */
  async skipped(attempt: ReviewQueueAttempt, reason: string): Promise<void> {
    if (attempt.dryRun) return;
    const description = `Review skipped: ${sanitizeReviewFailureMessage(reason)}`;
    await this.update(attempt, 'success', description);
    await this.clearStaleProgress(attempt, description);
  }

  async retryDue(): Promise<void> {
    for (const due of await this.repository.getPendingStatusSync(
      new Date().toISOString(),
    )) {
      if (due.machineId !== this.machineId) continue;
      const attempt = await this.repository.getAttempt(due.attemptId);
      if (!attempt) continue;
      const [owner, name] = attempt.repoId.split('/');
      if (!owner || !name) continue;
      const repo = { owner, name };
      // The due row is a snapshot. Read the row again in the serialized section, so that a
      // stale snapshot cannot publish an older state after a newer state of the same attempt.
      await this.serialize(repo, attempt.prNumber, async () => {
        const latest = await this.repository.getStatusSync(
          due.attemptId,
          due.generation,
          due.targetHeadSha,
        );
        if (
          !latest?.syncPending ||
          (latest.retryAt !== null && Date.parse(latest.retryAt) > Date.now())
        )
          return;
        await this.publish(latest, {
          repo,
          prNumber: attempt.prNumber,
          headSha: latest.targetHeadSha,
          attemptId: attempt.attemptId,
          machineId: latest.machineId,
        });
      });
    }
  }

  /**
   * Closes the status rows that this machine left pending after the attempt ended.
   * An interrupted or cancelled (superseded) attempt produced no result, so it closes as a
   * non-blocking success. A completed or failed attempt ended before its own status write: its
   * result may hold blocking findings that were not reported, so it closes as error.
   */
  async recoverOwnPending(): Promise<void> {
    for (const record of await this.repository.getMachineStatusSync(
      this.machineId,
    )) {
      const attempt = await this.repository.getAttempt(record.attemptId);
      if (!attempt) continue;
      const [owner, name] = attempt.repoId.split('/');
      if (!owner || !name) continue;
      const repo = { owner, name };
      if (
        record.targetHeadSha !== attempt.headSha ||
        record.generation !== (attempt.generation ?? 0)
      ) {
        await this.serialize(repo, attempt.prNumber, async () => {
          const latest = await this.repository.getStatusSync(
            record.attemptId,
            record.generation,
            record.targetHeadSha,
          );
          if (latest?.state !== 'pending') return;
          await this.publish(latest, {
            repo,
            prNumber: attempt.prNumber,
            headSha: latest.targetHeadSha,
            attemptId: attempt.attemptId,
            machineId: latest.machineId,
          });
        });
      } else if (attempt.state !== 'queued' && attempt.state !== 'running') {
        const noResult =
          attempt.state === 'interrupted' || attempt.state === 'cancelled';
        await this.update(
          {
            repo,
            prNumber: attempt.prNumber,
            headSha: attempt.headSha,
            attemptId: attempt.attemptId,
            trigger: 'poll',
            queuedAt: attempt.queuedAt,
            generation: attempt.generation,
          },
          noResult ? 'success' : 'error',
          noResult
            ? 'No review result after restart or head change; not blocking'
            : 'Review result unavailable after restart or head change',
        );
      }
    }
  }

  /** Keeps both throttle maps bounded by dropping entries that can no longer change a decision. */
  private prune(now: number): void {
    for (const [key, entry] of this.blocked)
      if (entry.until <= now) this.blocked.delete(key);
    for (const [key, at] of this.lastLogged)
      if (now - at >= LOG_QUIET_MS) this.lastLogged.delete(key);
  }

  /** Reads, saves and publishes in one serialized section, so that writes of one attempt cannot interleave. */
  private async update(
    attempt: ReviewQueueAttempt,
    state: ReviewStatusSyncRecord['state'],
    fullDescription: string,
  ): Promise<void> {
    // The one place that shortens the text: the stored record holds the text that is sent.
    const description = fitStatusDescription(fullDescription);
    await this.serialize(attempt.repo, attempt.prNumber, async () => {
      const generation = attempt.generation ?? 0;
      if (
        !(await this.matchesGeneration(
          attempt.attemptId,
          generation,
          attempt.headSha,
        ))
      )
        return;
      const previous = await this.repository.getStatusSync(
        attempt.attemptId,
        generation,
        attempt.headSha,
      );
      if (
        previous?.state === state &&
        previous.description === description &&
        !previous.syncPending
      )
        return;
      const record: ReviewStatusSyncRecord = {
        attemptId: attempt.attemptId,
        generation,
        targetHeadSha: attempt.headSha,
        machineId: previous?.machineId ?? this.machineId,
        state,
        description,
        externalId: previous?.externalId ?? null,
        syncPending: true,
        retryAt: null,
        errorSummary: null,
        syncedState: previous?.syncedState ?? null,
        syncedDescription: previous?.syncedDescription ?? null,
      };
      await this.repository.saveStatusSync(record);
      await this.publish(record, {
        repo: attempt.repo,
        prNumber: attempt.prNumber,
        headSha: attempt.headSha,
        attemptId: attempt.attemptId,
        machineId: record.machineId,
      });
    });
  }

  private async serialize(
    repo: ReviewStatusTarget['repo'],
    prNumber: number,
    work: () => Promise<void>,
  ): Promise<void> {
    const key = `${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}/${prNumber}`;
    const prior = this.writes.get(key) ?? Promise.resolve();
    // The work starts after the prior write settles. The caller of the prior write owns its error.
    const current = prior.then(work, work);
    this.writes.set(key, current);
    try {
      await current;
    } finally {
      if (this.writes.get(key) === current) this.writes.delete(key);
    }
  }

  private async matchesGeneration(
    attemptId: string,
    generation: number,
    headSha: string,
  ): Promise<boolean> {
    const current = await this.repository.getAttempt(attemptId);
    return (
      current !== null &&
      (current.generation ?? 0) === generation &&
      current.headSha === headSha
    );
  }

  /** True while the PR still tracks this exact attempt; false once a newer one has taken over. */
  private async isCurrentAttempt(
    attempt: ReviewQueueAttempt,
  ): Promise<boolean> {
    const generation = attempt.generation ?? 0;
    if (
      !(await this.matchesGeneration(
        attempt.attemptId,
        generation,
        attempt.headSha,
      ))
    )
      return false;
    return (
      (await this.repository.getCurrentAttemptId(
        attempt.repo,
        attempt.prNumber,
        attempt.headSha,
      )) === attempt.attemptId
    );
  }

  /**
   * Writes the final progress-comment text, guarded against a superseded attempt: a generation
   * or head change already means a newer attempt owns the comment, so an older one must not
   * overwrite it.
   */
  private async clearStaleProgress(
    attempt: ReviewQueueAttempt,
    description: string,
  ): Promise<void> {
    await this.serialize(attempt.repo, attempt.prNumber, async () => {
      if (!(await this.isCurrentAttempt(attempt))) return;
      try {
        await this.port.updateProgressComment?.(
          {
            repo: attempt.repo,
            prNumber: attempt.prNumber,
            headSha: attempt.headSha,
            attemptId: attempt.attemptId,
            machineId: this.machineId,
          },
          description,
        );
      } catch {
        this.logger.error(
          'Review progress comment failed',
          new Error('Review progress comment failed'),
        );
      }
    });
  }

  /** Publishes one status row. Call it only from a serialized section. */
  private async publish(
    record: ReviewStatusSyncRecord,
    target: ReviewStatusTarget,
  ): Promise<void> {
    const generationMatches = await this.matchesGeneration(
      record.attemptId,
      record.generation,
      target.headSha,
    );
    const currentId = await this.repository.getCurrentAttemptId(
      target.repo,
      target.prNumber,
      target.headSha,
    );
    if (
      !generationMatches &&
      currentId === null &&
      record.syncedState === 'pending' &&
      (record.state === 'pending' || record.description === HEAD_MOVED)
    ) {
      record = { ...record, state: 'error', description: HEAD_MOVED };
    } else if (!generationMatches || currentId !== target.attemptId) {
      try {
        await this.repository.saveStatusSync({
          ...record,
          state: generationMatches ? record.state : 'error',
          syncPending: false,
          retryAt: null,
          errorSummary: 'Superseded attempt',
        });
      } catch {
        this.logger.error(
          'Review status supersession persistence failed',
          new Error('Review status supersession persistence failed'),
        );
      }
      return;
    }
    // A record stored before the text was shortened can be over the limit: the schema would
    // refuse it at every retry. Shorten it here, so the saved text equals the sent text.
    const fitted = fitStatusDescription(record.description);
    if (fitted !== record.description)
      record = { ...record, description: fitted };
    const repoKey = `${target.repo.owner.toLowerCase()}/${target.repo.name.toLowerCase()}`;
    const block = this.blocked.get(repoKey);
    if (block && block.until > Date.now()) {
      // GitHub refused a status write for this repository a moment ago. Keep the row pending
      // for the block window, without another request and without another log line.
      try {
        await this.repository.saveStatusSync({
          ...record,
          syncPending: true,
          retryAt: new Date(block.until).toISOString(),
          errorSummary: block.summary,
        });
      } catch {
        this.logger.error(
          'Review status retry persistence failed',
          new Error('Review status retry persistence failed'),
        );
      }
      return;
    }
    const progress = /^Reviewing… (\d+)\/(\d+) lenses$/.exec(
      record.description,
    );
    const update: ReviewStatusUpdate =
      record.state === 'pending'
        ? record.description === 'Review queued' ||
          record.description.startsWith(PAUSED_PREFIX)
          ? {
              target,
              state: 'queued',
              description: record.description,
              summary: record.description,
            }
          : {
              target,
              state: 'in_progress',
              description: record.description,
              summary: record.description,
              progress: {
                completedLenses: Number(progress?.[1] ?? 0),
                totalLenses: Number(progress?.[2] ?? 0),
                stage: 'lenses',
              },
            }
        : {
            target,
            state: 'completed',
            description: record.description,
            summary: record.description,
            conclusion:
              record.state === 'success'
                ? 'success'
                : record.state === 'failure'
                  ? 'failure'
                  : 'cancelled',
          };
    try {
      const receipt = await this.port.upsertStatus(
        update,
        record.externalId
          ? { target, provider: 'commit_status', externalId: record.externalId }
          : null,
      );
      this.blocked.delete(repoKey);
      const stillCurrent =
        record.state !== 'pending' ||
        (await this.matchesGeneration(
          record.attemptId,
          record.generation,
          target.headSha,
        ));
      await this.repository.saveStatusSync({
        ...record,
        externalId: receipt.externalId,
        syncPending: !stillCurrent,
        retryAt: null,
        errorSummary: null,
        syncedState: record.state,
        syncedDescription: record.description,
      });
      if (
        stillCurrent &&
        record.state === 'pending' &&
        record.description !== 'Review queued'
      ) {
        try {
          await this.port.updateProgressComment?.(target, record.description);
        } catch {
          this.logger.error(
            'Review progress comment failed',
            new Error('Review progress comment failed'),
          );
        }
      }
    } catch (error: unknown) {
      const summary = sanitizeReviewFailureMessage(
        error instanceof Error ? error.message : 'GitHub status write failed',
      );
      const failure = describeFailure(error);
      const now = Date.now();
      let retryAt = now + RETRY_MS;
      if (failure.code !== null && BLOCKING_CODES.has(failure.code)) {
        retryAt =
          failure.code === 'rate-limit'
            ? Math.min(
                now + MAX_RATE_LIMIT_MS,
                Math.max(retryAt, failure.retryAt ?? retryAt),
              )
            : now + BLOCKED_RETRY_MS;
        // A later, shorter refusal (a rate limit) must not shorten a longer block that still holds.
        const held = this.blocked.get(repoKey);
        if (held && held.until > retryAt) retryAt = held.until;
        this.blocked.set(repoKey, { until: retryAt, summary });
      }
      this.prune(now);
      try {
        await this.repository.saveStatusSync({
          ...record,
          syncPending: true,
          retryAt: new Date(retryAt).toISOString(),
          errorSummary: summary,
        });
      } catch {
        this.logger.error(
          'Review status retry persistence failed',
          new Error('Review status retry persistence failed'),
        );
      }
      const logKey = `${repoKey}|${summary}`;
      if (now - (this.lastLogged.get(logKey) ?? -Infinity) >= LOG_QUIET_MS) {
        this.lastLogged.set(logKey, now);
        this.logger.error('Review status sync failed', new Error(summary));
      }
    }
  }
}
