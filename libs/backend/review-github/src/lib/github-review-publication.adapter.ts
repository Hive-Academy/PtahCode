import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import type { GitHubInlineComment, GitHubIssueComment, GitHubReview, IGitHubReviewPort } from '@ptah-extension/review-contracts';
import { RepoIdentitySchema, ShaSchema, rightAnchorKey } from '@ptah-extension/review-contracts';
import { PLATFORM_TOKENS, type ISecretStorage } from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { REVIEW_GITHUB_TOKEN_KEY, REVIEW_GITHUB_TOKENS } from '../di/tokens';
import { checkGitHubAuthorization, describeNetworkCause, GitHubReviewError, ReviewPublicationStaleHeadError } from './github-review.error';
import { boundedBody, MAX_BODY_CHARS } from './github-body-budget';

const API = 'https://api.github.com';
const MAX_BYTES = 10 * 1024 * 1024;
const walkthroughMarker = '<!-- ptah-review:walkthrough -->';
const reviewMarker = (sha: string) => `<!-- ptah-review:head:${sha} -->`;
const findingMarker = (id: string) => `<!-- ptah-review:finding:${id} -->`;
const positiveId = z.number().int().positive();
const issueResponse = z.object({
  id: positiveId, body: z.string(), user: z.object({ login: z.string().min(1) }),
  created_at: z.string().datetime(),
});
const reviewResponse = z.object({
  id: positiveId, body: z.string().nullable(), submitted_at: z.string().datetime().nullable(),
});
const replyThreadId = z.string().regex(/^[1-9][0-9]{0,18}$/);
const replyBody = z.string().trim().min(1).max(MAX_BODY_CHARS);
const targetSchema = z.object({ repo: RepoIdentitySchema, number: positiveId, headSha: ShaSchema,
  generation: z.number().int().nonnegative().optional() });

export function publicationReviewMarkers(target: PublicationTarget, attemptId?: string): string[] {
  const markers = [reviewMarker(target.headSha)];
  if (target.generation && attemptId) markers.push(`<!-- ptah-review:generation:${attemptId}:${target.generation} -->`);
  return markers;
}

/** The composition root supplies live policy; false blocks every write. */
export interface ReviewPublicationGuard {
  mayPublish(target: PublicationTarget): Promise<boolean>;
}
export type PublicationTarget = z.infer<typeof targetSchema>;
export interface PublicationInlineComment {
  findingId: string;
  path: string;
  line: number;
  body: string;
}
export interface PublicationResult {
  walkthrough: GitHubIssueComment;
  review: GitHubReview | null;
  deferred: PublicationInlineComment[];
  publishedFindingIds: string[];
}

function bodyWithFindings(base: string, findings: readonly PublicationInlineComment[], markers: readonly string[]):
  { body: string; ids: string[] } {
  let body = boundedBody(base, markers);
  const ids: string[] = [];
  for (const finding of findings) {
    const marker = findingMarker(finding.findingId);
    const addition = `\n\n- ${finding.body}\n${marker}`;
    if (body.length + addition.length <= MAX_BODY_CHARS) {
      body += addition;
    } else {
      const available = MAX_BODY_CHARS - body.length - 4;
      if (available <= marker.length) continue;
      // A single paragraph cannot be shortened without losing its finding context.
      if (!finding.body.includes('\n\n')) continue;
      try {
        body += `\n\n- ${boundedBody(finding.body, [marker], available)}`;
      } catch (error) {
        if (!(error instanceof GitHubReviewError) || error.code !== 'publication-unavailable') throw error;
        // Intentional: leave an unfit finding unmarked so a later attempt can retry it.
        continue;
      }
    }
    ids.push(finding.findingId);
  }
  return { body, ids };
}
export interface PublicationMutationContext {
  readonly attemptId: string;
  /** Synchronous check immediately before sending each mutation. */
  readonly assertCurrent: () => void;
  readonly reconcileReview?: boolean;
  readonly onWalkthrough?: (comment: GitHubIssueComment) => void;
}

export interface IGitHubReviewPublicationPort {
  updateProgress?(target: PublicationTarget, summary: string): Promise<GitHubIssueComment>;
  publish(target: PublicationTarget, walkthrough: string, overview: string,
    candidates: PublicationInlineComment[], validRightAnchors: ReadonlySet<string>,
    context?: PublicationMutationContext): Promise<PublicationResult>;
}

/** Posts an operator reply under a published finding comment. Every write passes the publication guard. */
export interface IGitHubFindingReplyPort {
  replyToFinding(target: PublicationTarget, threadId: string, body: string): Promise<GitHubIssueComment>;
}

/** Stable key supplied by the diff validator for a RIGHT-side changed line. */
export { rightAnchorKey } from '@ptah-extension/review-contracts';

@injectable()
export class GithubReviewPublicationAdapter implements IGitHubReviewPublicationPort, IGitHubFindingReplyPort {
  constructor(
    @inject(PLATFORM_TOKENS.SECRET_STORAGE) private readonly secrets: ISecretStorage,
    @inject(REVIEW_GITHUB_TOKENS.FETCH) private readonly fetcher: typeof fetch,
    @inject(REVIEW_GITHUB_TOKENS.REVIEW_PORT) private readonly reader: IGitHubReviewPort,
    @inject(REVIEW_GITHUB_TOKENS.PUBLICATION_GUARD) private readonly guard: ReviewPublicationGuard,
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
  ) {}

  private async check(target: PublicationTarget): Promise<void> {
    if (!await this.guard.mayPublish(target)) {
      throw new GitHubReviewError('publication-unavailable', 'Review publication is paused');
    }
    const pull = await this.reader.getPull(target.repo, target.number);
    if (pull.headSha !== target.headSha)
      throw new ReviewPublicationStaleHeadError(target.headSha, target.generation, pull.headSha);
    if (pull.state !== 'open')
      throw new GitHubReviewError('publication-unavailable', 'Pull request is no longer open');
    if (!await this.guard.mayPublish(target)) {
      throw new GitHubReviewError('publication-unavailable', 'Review publication is paused');
    }
  }

  private async request(target: PublicationTarget, method: 'POST' | 'PATCH', suffix: string, payload: object,
    context?: PublicationMutationContext): Promise<Response> {
    const token = await this.secrets.get(REVIEW_GITHUB_TOKEN_KEY);
    if (!token) throw new GitHubReviewError('missing-token', 'GitHub bot token is unavailable');
    context?.assertCurrent();
    await this.check(target);
    context?.assertCurrent();
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    let status: number | undefined;
    try {
      const received = await this.fetcher(`${API}/repos/${target.repo.owner}/${target.repo.name}${suffix}`, {
        method, signal: controller.signal, body: JSON.stringify(payload),
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'PtahReview/1.0' },
      });
      status = received.status;
      checkGitHubAuthorization(received);
      if (!received.ok) {
        // Release the body without delaying rejection or replaying the mutation. A failed
        // cancel cannot change the error response that is returned to the caller.
        // degradation-audit: optional-capability - releasing an error body is best effort
        void received.body?.cancel().catch(() => undefined);
        return received;
      }
      const body = [204, 205].includes(received.status) ? null : await received.text();
      if (body !== null && body.length > MAX_BYTES)
        throw new GitHubReviewError('malformed-response', 'GitHub response is too large', undefined, received.status);
      return new Response(body, { status, headers: received.headers });
    } catch (error: unknown) {
      if (error instanceof GitHubReviewError) throw error;
      this.logger.warn(`[review-github] attempt=1 path=/repos/${target.repo.owner}/${target.repo.name}${suffix.split('?')[0]} elapsedMs=${Date.now() - started} timedOut=${controller.signal.aborted} cause=${describeNetworkCause(error)}`);
      if (controller.signal.aborted) throw new GitHubReviewError('timeout', 'GitHub mutation timed out', undefined, status, [], error);
      throw new GitHubReviewError('http', 'GitHub mutation failed', undefined, status, [], error, 'network');
    } finally { clearTimeout(timer); }
  }

  private async json<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
    const body = await response.text();
    try {
      const parsed = schema.safeParse(JSON.parse(body));
      if (parsed.success) return parsed.data;
    } catch { // Invalid JSON becomes a typed malformed-response error below.
    }
    throw new GitHubReviewError('malformed-response', 'GitHub returned an invalid mutation response', undefined, response.status);
  }

  private async ownWalkthrough(target: PublicationTarget): Promise<GitHubIssueComment | undefined> {
    let page: number | null = 1;
    const seen = new Set<number>();
    while (page !== null) {
      if (seen.has(page) || seen.size >= 100) throw new GitHubReviewError('malformed-response', 'GitHub pagination cycle');
      seen.add(page);
      const result = await this.reader.listOwnIssueComments(target.repo, target.number, page);
      const found = result.items.find(comment => comment.body.includes(walkthroughMarker));
      if (found) return found;
      page = result.nextPage;
    }
    return undefined;
  }

  private async ownReviews(target: PublicationTarget): Promise<GitHubReview[]> {
    const reviews: GitHubReview[] = [];
    let page: number | null = 1;
    const seen = new Set<number>();
    while (page !== null) {
      if (seen.has(page) || seen.size >= 100) throw new GitHubReviewError('malformed-response', 'GitHub pagination cycle');
      seen.add(page);
      const result = await this.reader.listOwnReviewsAndThreads(target.repo, target.number, page);
      reviews.push(...result.items);
      page = result.nextPage;
    }
    return reviews;
  }

  /** Upsert the same walkthrough comment used by final publication. */
  async updateProgress(targetInput: PublicationTarget, summary: string): Promise<GitHubIssueComment> {
    const target = targetSchema.parse(targetInput);
    const existing = await this.ownWalkthrough(target);
    const progressMarker = '<!-- ptah-review:progress -->';
    const prior = existing?.body.replace(/^<!-- ptah-review:progress -->[^\n]*\n\n/, '') ?? '';
    const progress = `${progressMarker}${summary.replace(/[\r\n]/g, ' ')}`;
    const body = prior
      ? prior.length + progress.length + 2 <= MAX_BODY_CHARS ? `${progress}\n\n${prior}` : prior
      : boundedBody(progress, [walkthroughMarker]);
    const suffix = existing ? `/issues/comments/${existing.id}` : `/issues/${target.number}/comments`;
    const response = await this.request(target, existing ? 'PATCH' : 'POST', suffix, { body });
    if (!response.ok) throw new GitHubReviewError('http', `GitHub returned HTTP ${response.status}`, undefined, response.status);
    const raw = await this.json(response, issueResponse);
    return { id: raw.id, body: raw.body, authorLogin: raw.user.login, createdAt: raw.created_at };
  }

  async publish(targetInput: PublicationTarget, walkthrough: string, overview: string,
    candidates: PublicationInlineComment[], validRightAnchors: ReadonlySet<string>,
    context?: PublicationMutationContext): Promise<PublicationResult> {
    const target = targetSchema.parse(targetInput);
    const token = await this.secrets.get(REVIEW_GITHUB_TOKEN_KEY);
    if (!token) throw new GitHubReviewError('missing-token', 'GitHub bot token is unavailable');
    context?.assertCurrent();
    const content = [walkthrough, overview, ...candidates.map(x => x.body)].join('\n');
    if (content.replace(/\\(?=[_-])/g, '').includes(token))
      throw new GitHubReviewError('publication-unavailable', 'Publication contains a secret');
    const existing = await this.ownWalkthrough(target);
    const markers = publicationReviewMarkers(target, context?.attemptId);
    const walkthroughMarkers = [walkthroughMarker, markers[0]];
    let walkthroughBody: string;
    try {
      walkthroughBody = boundedBody(walkthrough, walkthroughMarkers);
    } catch (error) {
      if (!(error instanceof GitHubReviewError) || error.code !== 'publication-unavailable') throw error;
      // Intentional: publish a minimal walkthrough when its body cannot fit the marker.
      this.logger.warn('Review walkthrough exceeded GitHub body limit; publishing minimal walkthrough');
      walkthroughBody = boundedBody('Walkthrough omitted because of GitHub comment limit.', walkthroughMarkers);
    }
    let publishedWalkthrough: GitHubIssueComment;
    if (existing?.body === walkthroughBody) {
      publishedWalkthrough = existing;
    } else {
      const response = await this.request(target, existing ? 'PATCH' : 'POST',
        existing ? `/issues/comments/${existing.id}` : `/issues/${target.number}/comments`, { body: walkthroughBody }, context);
      if (!response.ok) throw new GitHubReviewError('http', `GitHub returned HTTP ${response.status}`, undefined, response.status);
      const raw = await this.json(response, issueResponse);
      publishedWalkthrough = { id: raw.id, body: raw.body, authorLogin: raw.user.login, createdAt: raw.created_at };
    }
    context?.onWalkthrough?.(publishedWalkthrough);
    context?.assertCurrent();
    const reviews = await this.ownReviews(target);
    const findingIds = (review: GitHubReview): string[] =>
      [review.body, ...review.threads.map(thread => thread.body)].flatMap(body =>
        [...body.matchAll(/<!-- ptah-review:finding:([^>]+) -->/g)].map(match => match[1]));
    const alreadyPosted = new Set(reviews.flatMap(findingIds));
    const matching = reviews.filter(review => markers.every(marker => review.body.includes(marker)));
    const requested = new Set(candidates.map(candidate => candidate.findingId));
    const reconciled = context?.reconcileReview
      ? [...new Set(matching.flatMap(findingIds).filter(id => requested.has(id)))] : [];
    const unique = new Set<string>();
    const fresh = candidates.filter(candidate => {
      if (!candidate.findingId || unique.has(candidate.findingId) || alreadyPosted.has(candidate.findingId)) return false;
      unique.add(candidate.findingId);
      return true;
    });
    const inline = fresh.filter(candidate => Number.isInteger(candidate.line) && candidate.line > 0
      && validRightAnchors.has(rightAnchorKey(candidate.path, candidate.line))).slice(0, 10);
    const selected = new Set(inline.map(x => x.findingId));
    const deferred = fresh.filter(x => !selected.has(x.findingId));
    const followUpMarkers = [...overview.matchAll(/<!-- ptah-review:(?:addressed|reopened):([^>]+) -->/g)]
      .map(match => match[0]);
    const complete = matching.find(review =>
      followUpMarkers.every(followUp => review.body.includes(followUp)));
    if (fresh.length === 0 && complete) return { walkthrough: publishedWalkthrough, review: complete, deferred, publishedFindingIds: reconciled };
    const comments: (GitHubInlineComment & { side: 'RIGHT' })[] = [];
    const inlineReady: PublicationInlineComment[] = [];
    for (const candidate of inline) {
      try {
        comments.push({ path: candidate.path, line: candidate.line, side: 'RIGHT',
          body: boundedBody(candidate.body, [findingMarker(candidate.findingId)]) });
        inlineReady.push(candidate);
      } catch (error) {
        if (!(error instanceof GitHubReviewError) || error.code !== 'publication-unavailable') throw error;
        // Intentional: omit an unfit inline comment and its marker so a later attempt can retry it.
        this.logger.warn('Review inline comment exceeded GitHub body limit; deferring finding');
        deferred.push(candidate);
      }
    }
    const bodyCandidates = deferred;
    let normal: { body: string; ids: string[] };
    try {
      normal = bodyWithFindings(overview, bodyCandidates, [...followUpMarkers, ...markers]);
    } catch (error) {
      if (!(error instanceof GitHubReviewError) || error.code !== 'publication-unavailable') throw error;
      // Intentional: preserve the head marker when an overview cannot fit in the review body.
      this.logger.warn('Review overview exceeded GitHub body limit; publishing minimal overview');
      normal = bodyWithFindings('Review overview omitted because of GitHub comment limit.', bodyCandidates, markers);
    }
    const suffix = `/pulls/${target.number}/reviews`;
    let response = await this.request(target, 'POST', suffix,
      { commit_id: target.headSha, event: 'COMMENT', body: normal.body, comments }, context);
    let publishedIds = [...normal.ids, ...inlineReady.map(x => x.findingId)];
    if (response.status === 422 && comments.length) {
      // GitHub rejected an anchor. Recheck head and policy before the body-only fallback.
      let moved: { body: string; ids: string[] };
      try {
        moved = bodyWithFindings(`${overview}\n\nInline anchors rejected by GitHub:`, fresh,
          [...followUpMarkers, ...markers]);
      } catch (error) {
        if (!(error instanceof GitHubReviewError) || error.code !== 'publication-unavailable') throw error;
        // Intentional: keep the head marker and retry a minimal review after an oversized overview.
        this.logger.warn('Review fallback overview exceeded GitHub body limit; publishing minimal overview');
        moved = bodyWithFindings('Inline anchors rejected by GitHub.', fresh, markers);
      }
      response = await this.request(target, 'POST', suffix, { commit_id: target.headSha,
        event: 'COMMENT', body: moved.body, comments: [] }, context);
      publishedIds = moved.ids;
    }
    if (!response.ok) throw new GitHubReviewError('http', `GitHub returned HTTP ${response.status}`, undefined, response.status);
    const raw = await this.json(response, reviewResponse);
    return { walkthrough: publishedWalkthrough,
      review: { id: raw.id, body: raw.body ?? '', submittedAt: raw.submitted_at ?? '', threads: [] }, deferred,
      publishedFindingIds: [...reconciled, ...publishedIds] };
  }

  /** Replies to the top-level review comment `threadId`. The guard and the current-head check apply. */
  async replyToFinding(targetInput: PublicationTarget, threadId: string, body: string): Promise<GitHubIssueComment> {
    const target = targetSchema.parse(targetInput);
    const commentId = replyThreadId.safeParse(threadId);
    const text = replyBody.safeParse(body);
    if (!commentId.success || !text.success)
      throw new GitHubReviewError('malformed-response', 'Finding reply is invalid');
    const token = await this.secrets.get(REVIEW_GITHUB_TOKEN_KEY);
    if (!token) throw new GitHubReviewError('missing-token', 'GitHub bot token is unavailable');
    if (text.data.includes(token))
      throw new GitHubReviewError('publication-unavailable', 'Publication contains a secret');
    const response = await this.request(target, 'POST',
      `/pulls/${target.number}/comments/${commentId.data}/replies`, { body: text.data });
    if (!response.ok) throw new GitHubReviewError('http', `GitHub returned HTTP ${response.status}`, undefined, response.status);
    const raw = await this.json(response, issueResponse);
    return { id: raw.id, body: raw.body, authorLogin: raw.user.login, createdAt: raw.created_at };
  }
}
