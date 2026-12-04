import { inject, injectable } from 'tsyringe';
import {
  PERSISTENCE_TOKENS,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import type {
  IGitHubReviewPublicationPort,
  PublicationInlineComment,
  PublicationTarget,
} from '@ptah-extension/review-github';
import { publicationReviewMarkers, REVIEW_GITHUB_TOKENS } from '@ptah-extension/review-github';
import { assertPublicationCurrent, publicationIntentKey, PublicationOutboxRepository } from './publication-outbox.repository';

export interface PublicationRequest {
  attemptId: string;
  leaseOwner?: string;
  target: PublicationTarget;
  walkthrough: string;
  overview: string;
  candidates: PublicationInlineComment[];
  followUps?: { findingId: string; body: string }[];
  validRightAnchors: ReadonlySet<string>;
}

/** A PR remains serialized through the whole async mutation, including reconciliation. */
@injectable()
export class PublicationOutboxService {
  private readonly active = new Set<string>();
  constructor(
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    private readonly sqlite: { readonly db: SqliteDatabase },
    @inject(REVIEW_GITHUB_TOKENS.PUBLICATION_PORT)
    private readonly publisher: IGitHubReviewPublicationPort,
  ) {}

  async publish(
    input: PublicationRequest,
    signal?: AbortSignal,
  ): Promise<void> {
    const key = `${input.target.repo.owner.toLowerCase()}/${input.target.repo.name.toLowerCase()}#${input.target.number}`;
    if (this.active.has(key))
      throw new Error('Publication already in flight for this PR');
    this.active.add(key);
    try {
      const { attemptId, leaseOwner, target } = input;
      const fence = { attemptId, leaseOwner, headSha: target.headSha, generation: target.generation };
      const assertCurrent = (): void => {
        signal?.throwIfAborted();
        assertPublicationCurrent(this.sqlite.db, fence);
      };
      assertCurrent();
      const intentKey = (key: string): string => publicationIntentKey(attemptId, target.generation, key);
      const outbox = new PublicationOutboxRepository(this.sqlite.db);
      const walkthrough = outbox.plan({
        attemptId: input.attemptId,
        kind: 'walkthrough',
        key: intentKey('walkthrough'),
        marker: '<!-- ptah-review:walkthrough -->',
        body: input.walkthrough,
      }, fence);
      const review = outbox.plan({
        attemptId: input.attemptId,
        kind: 'review',
        key: intentKey(target.headSha),
        marker: publicationReviewMarkers(target, attemptId).join('\n'),
        body: input.overview,
      }, fence);
      const followUps = (input.followUps ?? []).map((item) =>
        outbox.plan({
          attemptId: input.attemptId,
          kind: 'follow_up',
          key: intentKey(item.findingId),
          findingId: item.findingId,
          marker: `<!-- ptah-review:${item.body.includes(`ptah-review:reopened:${item.findingId}`) ? 'reopened' : 'addressed'}:${item.findingId} -->`,
          body: item.body,
        }, fence),
      );
      // Inflight or unknown records are reconciled by the adapter's bot-owned marker reads.
      if (
        walkthrough.state === 'confirmed' &&
        review.state === 'confirmed' &&
        input.candidates.length === 0 &&
        followUps.every((item) => item.state === 'confirmed')
      )
        return;
      assertCurrent();
      outbox.state(walkthrough.id, 'inflight');
      outbox.state(review.id, 'inflight');
      for (const item of followUps) outbox.state(item.id, 'inflight');
      try {
        const result = await this.publisher.publish(
          input.target,
          input.walkthrough,
          input.overview,
          input.candidates,
          input.validRightAnchors,
          {
            attemptId,
            assertCurrent,
            // A confirmed review re-entered after requeue or lease expiry must be matched by marker, not re-posted.
            reconcileReview: review.state !== 'planned',
            onWalkthrough: (comment) => outbox.state(walkthrough.id, 'confirmed', String(comment.id)),
          },
        );
        outbox.state(
          walkthrough.id,
          'confirmed',
          String(result.walkthrough.id),
        );
        if (result.review) {
          outbox.state(review.id, 'confirmed', String(result.review.id));
          outbox.confirmFindingMarkers(
            review.id,
            result.publishedFindingIds,
          );
        } else outbox.state(review.id, 'confirmed');
        for (const item of followUps)
          outbox.state(
            item.id,
            'confirmed',
            result.review ? String(result.review.id) : undefined,
          );
      } catch (error: unknown) {
        outbox.state(walkthrough.id, 'unknown');
        outbox.state(review.id, 'unknown');
        for (const item of followUps) outbox.state(item.id, 'unknown');
        throw error;
      }
      assertCurrent();
    } finally {
      this.active.delete(key);
    }
  }
}
