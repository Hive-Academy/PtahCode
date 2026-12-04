import { setTimeout as wait } from 'node:timers/promises';
import { classifyReviewFailure, classifyReviewFailureRetry, type ReviewFailure, type ReviewFailureStage } from './review-failure';

export interface ReviewStageRetryOptions {
  stage: ReviewFailureStage;
  deadline: Date;
  signal?: AbortSignal;
}

export type ReviewStageRetryResult<T> =
  | { kind: 'completed'; value: T }
  | { kind: 'requeue'; dueAt: Date; failure: ReviewFailure; error: unknown };

export class ReviewStageDeadlineError extends Error {
  constructor() {
    super('Review stage deadline exceeded');
    this.name = 'ReviewStageDeadlineError';
  }
}

/** Both calls share one deadline. The stage must observe its signal and settle before a replay can start. */
export async function runReviewStageWithRetry<T>(
  run: (signal: AbortSignal) => Promise<T>,
  { stage, deadline, signal }: ReviewStageRetryOptions,
): Promise<ReviewStageRetryResult<T>> {
  signal?.throwIfAborted();
  const budget = deadline.getTime() - Date.now();
  if (!Number.isFinite(budget) || budget <= 0) throw new ReviewStageDeadlineError();
  const timeout = new AbortController();
  const deadlineError = new ReviewStageDeadlineError();
  const timer = setTimeout(() => timeout.abort(deadlineError), budget);
  const stageSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  const requeue = (error: unknown, dueAt: Date): ReviewStageRetryResult<T> =>
    ({ kind: 'requeue', dueAt, failure: classifyReviewFailure(error, stage), error });
  let pendingRequeue: ReviewStageRetryResult<T> | undefined;
  try {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      if (Date.now() >= deadline.getTime() || timeout.signal.aborted) {
        if (pendingRequeue) return pendingRequeue;
        throw deadlineError;
      }
      try {
        const value = await run(stageSignal);
        signal?.throwIfAborted();
        if (Date.now() >= deadline.getTime() || timeout.signal.aborted) throw deadlineError;
        return { kind: 'completed', value };
      } catch (error) {
        signal?.throwIfAborted();
        const retry = classifyReviewFailureRetry(error);
        if (retry.kind === 'permanent') {
          if (timeout.signal.aborted || error === deadlineError) {
            if (pendingRequeue) return pendingRequeue;
            throw deadlineError;
          }
          throw error;
        }
        const retryAt = retry.retryAt?.getTime();
        const due = Math.max(Date.now() + 500 + Math.floor(Math.random() * 500),
          retryAt !== undefined && Number.isFinite(retryAt) ? retryAt : 0);
        pendingRequeue = requeue(error, new Date(due));
        if (attempt === 1 || due >= deadline.getTime() || timeout.signal.aborted) return pendingRequeue;
        try {
          await wait(Math.max(0, due - Date.now()), undefined, { signal: stageSignal });
        } catch {
          signal?.throwIfAborted();
          return pendingRequeue;
        }
      }
    }
  } finally {
    clearTimeout(timer);
  }
}
