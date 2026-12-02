import { GitHubReviewError } from '@ptah-extension/review-github';
import { ReviewStageDeadlineError, runReviewStageWithRetry } from './review-stage-retry';

const network = new GitHubReviewError('http', 'GitHub request failed', undefined, undefined, [], undefined, 'network');
const options = (budget = 3_000) => ({ stage: 'context' as const, deadline: new Date(Date.now() + budget) });

describe('runReviewStageWithRetry', () => {
  it('replays a transient failure once using the same deadline signal', async () => {
    const run = jest.fn<Promise<string>, [AbortSignal]>().mockRejectedValueOnce(network).mockResolvedValueOnce('context');
    await expect(runReviewStageWithRetry(run, options())).resolves.toEqual({ kind: 'completed', value: 'context' });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[0][0]).toBe(run.mock.calls[1][0]);
  });

  it('returns the latest typed failure and server due time after a replay', async () => {
    const retryAt = new Date(Date.now() + 60_000);
    const limited = new GitHubReviewError('rate-limit', 'deferred', retryAt, 429);
    const run = jest.fn().mockRejectedValueOnce(network).mockRejectedValueOnce(limited);
    await expect(runReviewStageWithRetry(run, options())).resolves.toEqual({
      kind: 'requeue', dueAt: retryAt, error: limited,
      failure: { stage: 'context', code: 'github-rate-limit', message: 'deferred' },
    });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('returns a requeue without sleeping beyond the deadline', async () => {
    const retryAt = new Date(Date.now() + 60_000);
    const run = jest.fn().mockRejectedValue(new GitHubReviewError('rate-limit', 'deferred', retryAt, 403));
    await expect(runReviewStageWithRetry(run, options(100))).resolves.toMatchObject({ kind: 'requeue', dueAt: retryAt });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('fails a residual HTTP 406 immediately', async () => {
    const error = new GitHubReviewError('http', 'not acceptable', undefined, 406);
    const run = jest.fn().mockRejectedValue(error);
    await expect(runReviewStageWithRetry(run, options())).rejects.toBe(error);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('propagates cancellation while waiting and never replays', async () => {
    const controller = new AbortController();
    const reason = new Error('worker cancelled');
    const run = jest.fn(async () => {
      setTimeout(() => controller.abort(reason), 20);
      throw network;
    });
    await expect(runReviewStageWithRetry(run, { ...options(), signal: controller.signal })).rejects.toBe(reason);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('aborts active work at the shared deadline', async () => {
    const run = jest.fn((signal: AbortSignal) => new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await expect(runReviewStageWithRetry(run, options(20))).rejects.toBeInstanceOf(ReviewStageDeadlineError);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
