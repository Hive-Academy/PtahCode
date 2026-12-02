import { ReviewPublicationStaleHeadError } from './github-review.error';
import type { ISecretStorage } from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  GitHubIssueComment,
  GitHubReview,
  IGitHubReviewPort,
  RepoIdentity,
} from '@ptah-extension/review-contracts';
import {
  GithubReviewPublicationAdapter,
  rightAnchorKey,
} from './github-review-publication.adapter';

const repo: RepoIdentity = { owner: 'Hive-Academy', name: 'PtahCode' };
const headSha = 'a'.repeat(40);
const target = { repo, number: 4, headSha };
const stamp = '2026-01-01T00:00:00Z';
const reply = (
  value: object,
  status = 200,
  headers: Record<string, string> = {},
) => new Response(JSON.stringify(value), { status, headers });
const issue = (id: number, body: string): GitHubIssueComment => ({
  id,
  body,
  authorLogin: 'ptah-bot',
  createdAt: stamp,
});

function setup() {
  const writes: { method: string; body: Record<string, unknown> }[] = [];
  const comments: GitHubIssueComment[] = [];
  const reviews: GitHubReview[] = [];
  const secrets = { get: jest.fn().mockResolvedValue('secret-canary') } as Pick<
    ISecretStorage,
    'get'
  >;
  const guard = { mayPublish: jest.fn().mockResolvedValue(true) };
  const logger = { warn: jest.fn() } as Pick<Logger, 'warn'>;
  const reader: IGitHubReviewPort = {
    listOpenPulls: jest.fn(),
    getDiff: jest.fn(),
    replyToFinding: jest.fn(),
    upsertWalkthrough: jest.fn(),
    createCommentReview: jest.fn(),
    getPull: jest
      .fn()
      .mockImplementation(async () => ({ state: 'open', headSha })),
    listOwnIssueComments: jest
      .fn()
      .mockImplementation(async () => ({
        items: comments,
        nextPage: null,
        etag: null,
        notModified: false,
      })),
    listOwnReviewsAndThreads: jest
      .fn()
      .mockImplementation(async () => ({
        items: reviews,
        nextPage: null,
        etag: null,
        notModified: false,
      })),
  };
  const fetcher = jest
    .fn()
    .mockImplementation(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      writes.push({ method: String(init.method), body });
      if (
        String(init.method) === 'PATCH' ||
        String(_url).includes('/issues/4/comments')
      ) {
        const id = 7;
        const posted = issue(id, String(body['body']));
        comments.splice(0, comments.length, posted);
        return reply({
          id,
          body: posted.body,
          user: { login: 'ptah-bot' },
          created_at: stamp,
        });
      }
      const review: GitHubReview = {
        id: 9,
        body: String(body['body']),
        submittedAt: stamp,
        threads: ((body['comments'] ?? []) as { body: string; path: string; line: number }[])
          .map((comment, index) => ({ id: String(index), path: comment.path, line: comment.line,
            body: comment.body, resolved: false })),
      };
      reviews.push(review);
      return reply({ id: 9, body: review.body, submitted_at: stamp });
    });
  const adapter = new GithubReviewPublicationAdapter(
    secrets as ISecretStorage,
    fetcher,
    reader,
    guard,
    logger as Logger,
  );
  return { adapter, writes, comments, reviews, guard, reader, fetcher, secrets, logger };
}

describe('GithubReviewPublicationAdapter', () => {
  it('preserves a mutation network cause without retrying', async () => {
    const env = setup();
    const cause = new Error('private-token');
    env.fetcher.mockRejectedValue(cause);
    await expect(env.adapter.updateProgress(target, 'progress')).rejects.toMatchObject({
      code: 'http', message: 'GitHub mutation failed', cause });
    expect(env.fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([[401, 'authentication'], [403, 'permission'], [406, 'http'], [503, 'http'], [429, 'rate-limit']] as const)(
    'preserves mutation HTTP %s and sends exactly once', async (status, code) => {
      const env = setup();
      env.fetcher.mockResolvedValue(reply({}, status, status === 429 ? { 'Retry-After': '60' } : {}));
      await expect(env.adapter.updateProgress(target, 'progress')).rejects.toMatchObject({ code, status });
      expect(env.fetcher).toHaveBeenCalledTimes(1);
    });

  it('fences a generation change during the last remote preflight', async () => {
    const env = setup();
    const fenced = { ...target, generation: 2 };
    const stale = new ReviewPublicationStaleHeadError(headSha, 2);
    let moved = false;
    env.guard.mayPublish.mockImplementationOnce(async () => true).mockImplementationOnce(async () => {
      moved = true;
      return true;
    });
    await expect(env.adapter.publish(fenced, 'Walkthrough', 'Overview', [], new Set(), {
      attemptId: 'attempt', assertCurrent: () => { if (moved) throw stale; },
    })).rejects.toBe(stale);
    expect(env.fetcher).not.toHaveBeenCalled();
  });

  it('reconciles a lost review response on the same generation and patches one walkthrough on a new head', async () => {
    const env = setup();
    const fenced = { ...target, generation: 2 };
    const context = { attemptId: 'attempt', assertCurrent: jest.fn(), reconcileReview: true };
    const finding = { findingId: 'one', path: 'src/a.ts', line: 1, body: 'Finding' };
    const anchors = new Set([rightAnchorKey(finding.path, finding.line)]);
    const write = env.fetcher.getMockImplementation();
    if (!write) throw new Error('Missing fixture fetcher');
    env.fetcher.mockImplementationOnce(write).mockImplementationOnce(async (...args: unknown[]) => {
      await write(...args);
      throw new Error('connection closed after commit');
    });
    await expect(env.adapter.publish(fenced, 'Walkthrough', 'Overview', [finding], anchors, context))
      .rejects.toMatchObject({ transport: 'network' });
    const reconciled = await env.adapter.publish(fenced, 'Walkthrough', 'Overview', [finding], anchors, context);
    expect(reconciled.review?.id).toBe(9);
    expect(reconciled.publishedFindingIds).toEqual(['one']);
    expect(env.writes.map(write => write.method)).toEqual(['POST', 'POST']);

    const next = 'b'.repeat(40);
    jest.mocked(env.reader.getPull).mockImplementation(async () => ({ state: 'open', headSha: next }) as Awaited<ReturnType<IGitHubReviewPort['getPull']>>);
    await env.adapter.publish({ ...fenced, headSha: next, generation: 3 }, `Updated for ${next}`, 'New overview', [], anchors, context);
    expect(env.writes.map(write => write.method)).toEqual(['POST', 'POST', 'PATCH', 'POST']);
    expect(env.comments).toHaveLength(1);
    expect(env.comments[0].body.match(/ptah-review:walkthrough/g)).toHaveLength(1);
    expect(env.comments[0].body).toContain(`ptah-review:head:${next}`);
    expect(env.comments[0].body).not.toContain(headSha);
    expect(env.writes[3].body).toMatchObject({
      commit_id: next, body: expect.stringContaining('ptah-review:generation:attempt:3'),
    });
  });

  it('preserves a mutation timeout cause without retrying', async () => {
    jest.useFakeTimers();
    try {
      const env = setup();
      const cause = new Error('aborted');
      env.fetcher.mockImplementation((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(cause));
      }));
      const pending = env.adapter.updateProgress(target, 'progress');
      const assertion = expect(pending).rejects.toMatchObject({ code: 'timeout', message: 'GitHub mutation timed out', cause });
      await jest.advanceTimersByTimeAsync(15_000);
      await assertion;
      expect(env.fetcher).toHaveBeenCalledTimes(1);
    } finally { jest.useRealTimers(); }
  });

  it('updates the live progress in the same walkthrough comment', async () => {
    const env = setup();
    const first = await env.adapter.updateProgress(target, 'Reviewing... 1/4 lenses');
    const second = await env.adapter.updateProgress(target, 'Reviewing... 2/4 lenses');
    expect(first.id).toBe(second.id);
    expect(env.writes.map(write => write.method)).toEqual(['POST', 'PATCH']);
    expect(second.body).toContain('2/4 lenses');
    expect(second.body).toContain('<!-- ptah-review:walkthrough -->');
  });
  it('preserves a published walkthrough and markers when a later attempt reports progress', async () => {
    const env = setup();
    const markers = `<!-- ptah-review:finding:prior -->\n<!-- ptah-review:head:${headSha} -->`;
    env.comments.push(issue(7, `Final walkthrough\n\n${markers}\n<!-- ptah-review:walkthrough -->`));
    const updated = await env.adapter.updateProgress(target, 'Reviewing... 1/4 lenses');
    expect(updated.body).toContain('Final walkthrough');
    expect(updated.body).toContain(markers);
    expect(updated.body).toContain('<!-- ptah-review:walkthrough -->');
    expect(updated.body.length).toBeLessThanOrEqual(65_536);
  });
  it('defers an inline comment whose marker cannot fit and publishes later findings', async () => {
    const env = setup();
    const hugeId = 'x'.repeat(65_600);
    const result = await env.adapter.publish(target, 'Walkthrough', 'Overview', [
      { findingId: hugeId, path: 'src/a.ts', line: 2, body: 'Too large' },
      { findingId: 'later', path: 'src/a.ts', line: 3, body: 'Fits' },
    ], new Set([rightAnchorKey('src/a.ts', 2), rightAnchorKey('src/a.ts', 3)]));
    expect(result.publishedFindingIds).toEqual(['later']);
    expect(result.deferred.map(item => item.findingId)).toContain(hugeId);
    expect(JSON.stringify(env.writes)).not.toContain(hugeId);
    expect(env.logger.warn).toHaveBeenCalled();
  });

  it('publishes a minimal walkthrough when its content cannot fit', async () => {
    const env = setup();
    const result = await env.adapter.publish(target, 'x'.repeat(100_000), 'Overview', [], new Set());
    expect(result.walkthrough.body).toContain('ptah-review:walkthrough');
    expect(result.walkthrough.body.length).toBeLessThanOrEqual(65_536);
  });
  it('publishes a minimal overview when a follow-up marker exceeds the body limit', async () => {
    const env = setup();
    const oversizedMarker = `<!-- ptah-review:addressed:${'x'.repeat(65_600)} -->`;
    const result = await env.adapter.publish(target, 'Walkthrough', `Overview\n\n${oversizedMarker}`, [], new Set());
    expect(result.review?.body).toContain(`<!-- ptah-review:head:${headSha} -->`);
    expect(result.review?.body).not.toContain(oversizedMarker);
    expect(env.logger.warn).toHaveBeenCalled();
  });
  it('rejects an escaped bot token before publishing', async () => {
    const env = setup();
    await expect(env.adapter.publish(target, 'secret\\-canary', 'Overview', [], new Set()))
      .rejects.toMatchObject({ code: 'publication-unavailable' });
    jest.mocked(env.secrets.get).mockResolvedValue('secret_name-canary');
    await expect(env.adapter.publish(target, 'secret\\_name\\-canary', 'Overview', [], new Set()))
      .rejects.toMatchObject({ code: 'publication-unavailable' });
    expect(env.writes).toHaveLength(0);
  });

  it('truncates a schema-sized inline finding and confirms its marker', async () => {
    const env = setup();
    const result = await env.adapter.publish(target, 'Walkthrough', 'Overview',
      [{ findingId: 'large', path: 'src/a.ts', line: 2,
        body: `### Major · Large finding\n\n**Impact:** broken\n\n${'x'.repeat(70_000)}` }],
      new Set([rightAnchorKey('src/a.ts', 2)]));
    const posted = (env.writes[1].body['comments'] as { body: string }[])[0].body;
    expect(posted).toContain('### Major · Large finding');
    expect(posted).toContain('**Impact:** broken');
    expect(posted).toContain('sections omitted');
    expect(posted).toContain('<!-- ptah-review:finding:large -->');
    expect(posted.length).toBeLessThanOrEqual(65_536);
    expect(result.publishedFindingIds).toContain('large');
  });
  it('bounds every outbound body and retains exact dedupe markers', async () => {
    const env = setup();
    await env.adapter.publish(target, `Walkthrough\n\n${'🐛'.repeat(20_000)}`,
      `Overview\n\n${'🐛'.repeat(20_000)}`,
      [{ findingId: 'root', path: 'src/a.ts', line: 2, body: `### Major\n\n**Impact:** broken\n\n${'🐛'.repeat(20_000)}` }],
      new Set([rightAnchorKey('src/a.ts', 2)]));
    const bodies = [String(env.writes[0].body['body']), String(env.writes[1].body['body']),
      ...((env.writes[1].body['comments'] as { body: string }[]).map(comment => comment.body))];
    expect(bodies.every(body => body.length <= 65_536)).toBe(true);
    expect(bodies[0]).toContain('<!-- ptah-review:walkthrough -->');
    expect(bodies[1]).toContain(`<!-- ptah-review:head:${headSha} -->`);
    expect(bodies[2]).toContain('<!-- ptah-review:finding:root -->');
  });
  it('posts an unposted finding even when a head review already exists', async () => {
    const env = setup();
    env.reviews.push({ id: 1, body: `Old overview\n<!-- ptah-review:head:${headSha} -->`, submittedAt: stamp, threads: [] });
    await env.adapter.publish(target, 'Walkthrough', 'Updated overview',
      [{ findingId: 'new-root', path: 'src/a.ts', line: 2, body: 'New verified finding' }],
      new Set([rightAnchorKey('src/a.ts', 2)]));
    expect(env.writes.filter(x => x.body['event'] === 'COMMENT')).toHaveLength(1);
    expect(JSON.stringify(env.writes[1].body)).toContain('ptah-review:finding:new-root');
  });
  it('upserts the walkthrough and creates one COMMENT review per head with ten RIGHT anchors', async () => {
    const env = setup();
    const candidates = Array.from({ length: 15 }, (_, i) => ({
      findingId: `root-${i}`,
      path: 'src/a.ts',
      line: i + 1,
      body: `Finding ${i}`,
    }));
    const anchors = new Set(
      candidates.map((x) => rightAnchorKey(x.path, x.line)),
    );
    const first = await env.adapter.publish(
      target,
      'Walkthrough',
      'Overview',
      candidates,
      anchors,
    );
    expect(first.deferred).toHaveLength(5);
    const reviewWrite = env.writes[1].body;
    expect(reviewWrite['event']).toBe('COMMENT');
    expect(reviewWrite['commit_id']).toBe(headSha);
    expect(reviewWrite['comments']).toHaveLength(10);
    expect(
      (reviewWrite['comments'] as { side: string }[]).every(
        (x) => x.side === 'RIGHT',
      ),
    ).toBe(true);
    expect(String(reviewWrite['body'])).toContain('Finding 14');
    expect(JSON.stringify(env.writes)).not.toContain('secret-canary');
    await env.adapter.publish(
      target,
      'Updated walkthrough',
      'Overview',
      candidates,
      anchors,
    );
    expect(env.writes.map((x) => x.method)).toEqual(['POST', 'POST', 'PATCH']);
    expect(env.guard.mayPublish).toHaveBeenCalledTimes(6);
    expect(env.reader.getPull).toHaveBeenCalledTimes(3);
  });

  it('moves invalid anchors to the review body and retries 422 with a fresh guard', async () => {
    const env = setup();
    const original = env.fetcher.getMockImplementation();
    let reviewCalls = 0;
    env.fetcher.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.includes('/reviews') && reviewCalls++ === 0)
        return reply({}, 422);
      return original?.(url, init);
    });
    await env.adapter.publish(
      target,
      'Walkthrough',
      'Overview',
      [
        {
          findingId: 'root',
          path: 'src/a.ts',
          line: 2,
          body: 'Verified finding',
        },
      ],
      new Set([rightAnchorKey('src/a.ts', 2)]),
    );
    expect(reviewCalls).toBe(2);
    expect(env.guard.mayPublish).toHaveBeenCalledTimes(6);
  });

  it('keeps fallback markers only with whole findings and retries omitted ids', async () => {
    const env = setup();
    const original = env.fetcher.getMockImplementation();
    let reviewCalls = 0;
    env.fetcher.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.includes('/reviews') && reviewCalls++ === 0) return reply({}, 422);
      return original?.(url, init);
    });
    const candidates = [
      { findingId: 'kept', path: 'src/a.ts', line: 2, body: 'Short finding' },
      { findingId: 'omitted', path: 'src/a.ts', line: 3, body: 'Huge finding ' + 'x'.repeat(65_480) },
    ];
    const anchors = new Set(candidates.map(x => rightAnchorKey(x.path, x.line)));
    const first = await env.adapter.publish(target, 'Walkthrough', 'Overview', candidates, anchors);
    const fallback = String(env.writes[1].body['body']);
    expect(fallback).toContain('Short finding\n<!-- ptah-review:finding:kept -->');
    expect(fallback).not.toContain('ptah-review:finding:omitted');
    expect(first.publishedFindingIds).toEqual(['kept']);
    const second = await env.adapter.publish(target, 'Walkthrough', 'Overview', candidates, anchors);
    expect(second.publishedFindingIds).toContain('omitted');
    expect(second.publishedFindingIds).not.toContain('kept');
  });

  it('truncates an oversized finding in a 422 body fallback', async () => {
    const env = setup();
    const original = env.fetcher.getMockImplementation();
    let reviewCalls = 0;
    env.fetcher.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.includes('/reviews') && reviewCalls++ === 0) return reply({}, 422);
      return original?.(url, init);
    });
    const result = await env.adapter.publish(target, 'Walkthrough', 'Overview',
      [{ findingId: 'large-fallback', path: 'src/a.ts', line: 2,
        body: `### Finding\n\n**Impact:** broken\n\n${'x'.repeat(70_000)}` }],
      new Set([rightAnchorKey('src/a.ts', 2)]));
    const body = String(env.writes[1].body['body']);
    expect(body).toContain('**Impact:** broken');
    expect(body).toContain('sections omitted');
    expect(body).toContain('<!-- ptah-review:finding:large-fallback -->');
    expect(result.publishedFindingIds).toContain('large-fallback');
    expect(body.length).toBeLessThanOrEqual(65_536);
  });

  it('blocks a mutation when the head or pause switch changes', async () => {
    const env = setup();
    env.guard.mayPublish.mockResolvedValue(false);
    await expect(
      env.adapter.publish(target, 'Walkthrough', 'Overview', [], new Set()),
    ).rejects.toMatchObject({ code: 'publication-unavailable' });
    expect(env.fetcher).not.toHaveBeenCalled();
    env.guard.mayPublish.mockResolvedValue(true);
    (env.reader.getPull as jest.Mock).mockResolvedValue({
      state: 'open',
      headSha: 'b'.repeat(40),
    });
    await expect(
      env.adapter.publish(target, 'Walkthrough', 'Overview', [], new Set()),
    ).rejects.toMatchObject({ code: 'publication-unavailable' });
    expect(env.fetcher).not.toHaveBeenCalled();
  });

  it('posts a finding reply to the review comment after the guard check', async () => {
    const env = setup();
    env.fetcher.mockResolvedValueOnce(reply({ id: 11, body: 'Accepted', user: { login: 'ptah-bot' }, created_at: stamp }));
    expect(await env.adapter.replyToFinding(target, '123', ' Accepted ')).toEqual({
      id: 11, body: 'Accepted', authorLogin: 'ptah-bot', createdAt: stamp,
    });
    expect(env.guard.mayPublish).toHaveBeenCalled();
    const [url, init] = env.fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/repos/Hive-Academy/PtahCode/pulls/4/comments/123/replies');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ body: 'Accepted' });
  });

  it('does not post a finding reply when publication is paused or the head changed', async () => {
    const env = setup();
    env.guard.mayPublish.mockResolvedValue(false);
    await expect(env.adapter.replyToFinding(target, '123', 'Accepted')).rejects.toMatchObject({ code: 'publication-unavailable' });
    env.guard.mayPublish.mockResolvedValue(true);
    (env.reader.getPull as jest.Mock).mockResolvedValue({ state: 'open', headSha: 'b'.repeat(40) });
    await expect(env.adapter.replyToFinding(target, '123', 'Accepted')).rejects.toMatchObject({ code: 'publication-unavailable' });
    expect(env.fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ['thread-1', 'Accepted'],
    ['12/../../issues/1', 'Accepted'],
    ['123', '   '],
    ['123', 'has secret-canary inside'],
  ])('rejects the finding reply %p / %p before a request', async (threadId, body) => {
    const env = setup();
    await expect(env.adapter.replyToFinding(target, threadId, body)).rejects.toBeInstanceOf(Error);
    expect(env.fetcher).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'authentication'],
    [403, 'permission'],
    [429, 'rate-limit'],
  ])('types write failures for HTTP %i', async (status, code) => {
    const env = setup();
    env.fetcher.mockResolvedValue(reply({}, status));
    await expect(
      env.adapter.publish(target, 'Walkthrough', 'Overview', [], new Set()),
    ).rejects.toMatchObject({ code });
  });
});
