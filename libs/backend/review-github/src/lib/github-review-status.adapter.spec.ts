import type { ISecretStorage } from '@ptah-extension/platform-core';
import type { ReviewStatusTarget } from '@ptah-extension/review-contracts';
import { GithubReviewStatusAdapter } from './github-review-status.adapter';

const target: ReviewStatusTarget = { repo: { owner: 'owner', name: 'repo' }, prNumber: 4,
  headSha: 'a'.repeat(40), attemptId: 'attempt-1', machineId: 'machine-1' };
const context = 'PtahCode Review';

describe('GithubReviewStatusAdapter', () => {
  const secrets = { get: jest.fn().mockResolvedValue('private-token') } as Pick<ISecretStorage, 'get'>;

  it('finds its own attempt among commit statuses', async () => {
    const fetcher = jest.fn().mockResolvedValue(new Response(JSON.stringify([
      { id: 1, context: 'foreign', state: 'pending', description: 'other' },
      { id: 2, context, state: 'success', description: 'done' },
    ])));
    const adapter = new GithubReviewStatusAdapter(secrets as ISecretStorage, fetcher);
    expect(await adapter.findOwnStatus(target)).toEqual({ target, provider: 'commit_status', externalId: '2' });
    expect(String(fetcher.mock.calls[0][0])).toContain(`/statuses/${target.headSha}`);
  });

  it('posts live progress with a stable context and no summary body', async () => {
    const fetcher = jest.fn().mockResolvedValueOnce(new Response('[]')).mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 3, context, state: 'pending', description: 'Reviewing (2/4 lenses)' })));
    const adapter = new GithubReviewStatusAdapter(secrets as ISecretStorage, fetcher);
    const receipt = await adapter.upsertStatus({ target, state: 'in_progress', description: 'Reviewing', summary: 'private summary',
      progress: { completedLenses: 2, totalLenses: 4, stage: 'lenses' } });
    expect(receipt.externalId).toBe('3');
    const payload = JSON.parse(String(fetcher.mock.calls[1][1].body));
    expect(payload).toEqual({ state: 'pending', context, description: 'Reviewing' });
  });

  it('maps completed failure and rejects an unrelated receipt', async () => {
    const fetcher = jest.fn().mockResolvedValueOnce(new Response(JSON.stringify([
      { id: 2, context, state: 'pending', description: 'Reviewing' },
    ]))).mockResolvedValueOnce(new Response(JSON.stringify({ id: 4, context, state: 'failure', description: 'Major finding' })));
    const adapter = new GithubReviewStatusAdapter(secrets as ISecretStorage, fetcher);
    const receipt = { target, provider: 'commit_status' as const, externalId: '2' };
    await adapter.upsertStatus({ target, state: 'completed', conclusion: 'failure', description: 'Major finding', summary: '' }, receipt);
    expect(JSON.parse(String(fetcher.mock.calls[1][1].body)).state).toBe('failure');
    await expect(adapter.upsertStatus({ target, state: 'queued', description: 'Queued', summary: '' },
      { ...receipt, externalId: '2', target: { ...target, attemptId: 'other' } })).rejects.toMatchObject({ code: 'malformed-response' });
  });

  it('reuses a remotely completed status after an uncertain POST', async () => {
    const fetcher = jest.fn().mockResolvedValue(new Response(JSON.stringify([
      { id: 9, context, state: 'success', description: 'Review complete' },
    ])));
    const adapter = new GithubReviewStatusAdapter(secrets as ISecretStorage, fetcher);
    const receipt = await adapter.upsertStatus({ target, state: 'completed', conclusion: 'success',
      description: 'Review complete', summary: '' });
    expect(receipt.externalId).toBe('9');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1].method).toBe('GET');
  });

  it.each([
    [401, {}, 'authentication'],
    [403, {}, 'permission'],
    [403, { 'x-ratelimit-remaining': '0' }, 'rate-limit'],
    [429, {}, 'rate-limit'],
    [503, {}, 'http'],
  ])('classifies HTTP %i with headers %p as %s', async (status, headers, code) => {
    const fetcher = jest.fn().mockResolvedValue(new Response('', { status, headers }));
    const adapter = new GithubReviewStatusAdapter(secrets as ISecretStorage, fetcher);
    await expect(adapter.findOwnStatus(target)).rejects.toMatchObject({ code });
  });

  it('names the missing commit statuses permission on a 403', async () => {
    const fetcher = jest.fn().mockResolvedValue(new Response('', { status: 403 }));
    const adapter = new GithubReviewStatusAdapter(secrets as ISecretStorage, fetcher);
    await expect(adapter.findOwnStatus(target)).rejects.toMatchObject({
      code: 'permission', message: expect.stringContaining('Commit statuses: Read and write') });
  });

  it('carries the reset time as a Date, which the review-core coordinator reads by name', async () => {
    const fetcher = jest.fn().mockResolvedValue(new Response('', { status: 429, headers: { 'retry-after': '120' } }));
    const adapter = new GithubReviewStatusAdapter(secrets as ISecretStorage, fetcher);
    const before = Date.now();
    const error: unknown = await adapter.findOwnStatus(target).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'rate-limit', retryAt: expect.any(Date) });
    const at = (error as { retryAt: Date }).retryAt.getTime();
    expect(at).toBeGreaterThanOrEqual(before + 120_000);
    expect(at).toBeLessThanOrEqual(Date.now() + 120_000);
  });

  it('rejects malformed JSON and bounds the posted description', async () => {
    const malformed = new GithubReviewStatusAdapter(secrets as ISecretStorage,
      jest.fn().mockResolvedValue(new Response('{invalid')));
    await expect(malformed.findOwnStatus(target)).rejects.toMatchObject({ code: 'malformed-response' });
    const fetcher = jest.fn().mockResolvedValueOnce(new Response('[]')).mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 5, context, state: 'success', description: 'ok' })));
    const adapter = new GithubReviewStatusAdapter(secrets as ISecretStorage, fetcher);
    await adapter.upsertStatus({ target, state: 'completed', conclusion: 'success', description: 'a'.repeat(140), summary: '' });
    expect(JSON.parse(String(fetcher.mock.calls[1][1].body)).description).toHaveLength(140);
  });

  it('preserves a status network cause without retrying', async () => {
    const cause = new Error('private-token');
    const fetcher = jest.fn().mockRejectedValue(cause);
    const adapter = new GithubReviewStatusAdapter(secrets as ISecretStorage, fetcher);
    await expect(adapter.findOwnStatus(target)).rejects.toMatchObject({
      code: 'http', message: 'GitHub status request failed', cause });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('times out an unresponsive GitHub request', async () => {
    jest.useFakeTimers();
    try {
      const cause = new Error('aborted');
      const fetcher = jest.fn((_input: URL | RequestInfo, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(cause));
      }));
      const adapter = new GithubReviewStatusAdapter(secrets as ISecretStorage, fetcher);
      const result = expect(adapter.findOwnStatus(target)).rejects.toMatchObject({ code: 'timeout', message: 'GitHub status request timed out', cause });
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(15_000);
      await result;
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally { jest.useRealTimers(); }
  });
});
