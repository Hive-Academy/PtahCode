import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import type {
  GitHubDiff, GitHubInlineComment, GitHubIssueComment, GitHubPage, IGitHubMentionPort,
  GitHubPull, GitHubReview, GitHubReviewThread, IGitHubReviewPort, RepoIdentity,
} from '@ptah-extension/review-contracts';
import { RepoIdentitySchema, ShaSchema } from '@ptah-extension/review-contracts';
import { PLATFORM_TOKENS, type ISecretStorage } from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { REVIEW_GITHUB_TOKEN_KEY, REVIEW_GITHUB_TOKENS } from '../di/tokens';
import { checkGitHubAuthorization, describeNetworkCause, gitHubRateLimitError, GitHubReviewError } from './github-review.error';
import type { GitHubFindingThreads, IGitHubFindingThreadPort } from './github-finding-thread.port';

const identity = z.object({ id: z.number().int().positive() });
const pullSchema = z.object({
  number: z.number().int().positive(),
  title: z.string().max(256).optional(),
  body: z.string().nullable().optional(),
  head: z.object({ sha: ShaSchema, repo: identity.nullable() }),
  base: z.object({ sha: ShaSchema, repo: identity }),
  state: z.enum(['open', 'closed']),
  draft: z.boolean(),
  user: z.object({ login: z.string().min(1) }),
});
const issueCommentSchema = z.object({
  id: z.number().int().positive(), body: z.string(),
  user: z.object({ login: z.string().min(1) }), created_at: z.string().datetime(),
});
const loginSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*(?:\[bot\])?$/);
const mentionCommentSchema = issueCommentSchema.extend({
  id: z.number().int().positive().safe(),
  user: z.object({ login: loginSchema }).nullable(),
  updated_at: z.string().datetime(),
});
const permissionSchema = z.object({
  permission: z.string().refine((value) => value.trim().length > 0),
});
const reviewSchema = z.object({
  id: z.number().int().positive(), body: z.string().nullable(),
  submitted_at: z.string().datetime().nullable(),
  user: z.object({ login: z.string().min(1) }),
});
const reviewCommentSchema = z.object({
  id: z.number().int().positive(), pull_request_review_id: z.number().int().positive().nullable(),
  path: z.string(), line: z.number().int().positive().nullable(),
  original_line: z.number().int().positive().nullable(), body: z.string(),
  // GitHub sets this field only on a reply. It is the id of the top-level comment of the thread.
  in_reply_to_id: z.number().int().positive().nullish(),
  user: z.object({ login: z.string().min(1) }),
});
const filesSchema = z.array(z.object({
  filename: z.string(), previous_filename: z.string().optional(), patch: z.string().optional(),
  status: z.string(), additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(), changes: z.number().int().nonnegative(),
}));
const threadPageSchema = z.object({
  data: z.object({ repository: z.object({ pullRequest: z.object({ reviewThreads: z.object({
    nodes: z.array(z.object({ id: z.string(), isResolved: z.boolean(), comments: z.object({
      nodes: z.array(z.object({ databaseId: z.number().int().positive().nullable() })),
      pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
    }) })),
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
  }) }).nullable() }).nullable() }),
  errors: z.array(z.object({ message: z.string() })).optional(),
});
const commentPageSchema = z.object({
  data: z.object({ node: z.object({ comments: z.object({
    nodes: z.array(z.object({ databaseId: z.number().int().positive().nullable() })),
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
  }) }).nullable() }),
  errors: z.array(z.object({ message: z.string() })).optional(),
});
const graphQLErrorEnvelope = z.object({
  errors: z.array(z.object({
    type: z.string().optional(),
    extensions: z.object({ code: z.string().optional() }).optional(),
  })),
});
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PAGES = 100;
/** GitHub lists at most 3000 files (30 pages of 100) for one pull request. */
const FILE_PAGES = 30;
const githubErrorSchema = z.object({
  message: z.string().optional(),
  errors: z.array(z.object({ code: z.string().optional() }).passthrough()).optional(),
}).passthrough();
/** Comment pages (100 comments each) that one finding thread lookup reads. */
const FINDING_THREAD_PAGES = 10;
const API = 'https://api.github.com';

function parse<T>(schema: z.ZodType<T>, value: unknown, status?: number): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new GitHubReviewError('malformed-response', 'GitHub returned an invalid response', undefined, status);
  return result.data;
}

function nextPage(link: string | null): number | null {
  if (!link) return null;
  const match = link.match(/<([^>]+)>;\s*rel="next"/);
  if (!match) return null;
  try {
    const page = Number(new URL(match[1]).searchParams.get('page'));
    if (Number.isInteger(page) && page > 0 && page <= MAX_PAGES) return page;
  } catch { // Invalid Link is rejected below.
  }
  throw new GitHubReviewError('malformed-response', 'GitHub returned an invalid pagination link');
}

/** The bounded, credential-free reason of a GitHub error body. GitHub may echo URLs, so they are removed. */
function githubErrorDetail(body: string): { message: string | null; reasons: string[] } {
  let raw: unknown;
  try { raw = JSON.parse(body); }
  catch { return { message: null, reasons: [] }; } // A non-JSON error body has no reason to show.
  const parsed = githubErrorSchema.safeParse(raw);
  if (!parsed.success) return { message: null, reasons: [] };
  const message = parsed.data.message?.replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/\s+/g, ' ').trim().slice(0, 200) || null;
  const reasons = (parsed.data.errors ?? []).map(error => error.code)
    .filter((code): code is string => typeof code === 'string' && /^[a-z_]{1,40}$/.test(code)).slice(0, 5);
  return { message, reasons };
}

/** GitHub sends no patch for binary files and pure renames (0 changes); only a changed file without one lost content. */
function omitsPatch(file: z.infer<typeof filesSchema>[number]): boolean {
  return file.patch === undefined && file.changes > 0;
}

/** One file of the files endpoint as a `git diff` section, so path and hunk parsers read it unchanged. */
function fileSection(file: z.infer<typeof filesSchema>[number]): string {
  const from = file.previous_filename ?? file.filename;
  const header = [`diff --git a/${from} b/${file.filename}`];
  if (file.status === 'renamed' && file.previous_filename) header.push(`rename from ${from}`, `rename to ${file.filename}`);
  header.push(file.status === 'added' ? '--- /dev/null' : `--- a/${from}`,
    file.status === 'removed' ? '+++ /dev/null' : `+++ b/${file.filename}`);
  return `${header.join('\n')}\n${file.patch === undefined ? '' : file.patch.replace(/\n?$/, '\n')}`;
}

function aborted(): GitHubReviewError {
  return new GitHubReviewError('timeout', 'GitHub request aborted', undefined, undefined, [], undefined, 'aborted');
}

/** A retry backoff that an aborted `signal` ends early with the abort error. */
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(aborted()); return; }
    const onAbort = (): void => { clearTimeout(timer); reject(aborted()); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function mapPull(raw: z.infer<typeof pullSchema>): GitHubPull {
  return {
    number: raw.number, headSha: raw.head.sha, baseSha: raw.base.sha,
    title: raw.title, bodyExcerpt: raw.body?.slice(0, 1000) ?? null,
    state: raw.state, draft: raw.draft, authorLogin: raw.user.login,
    headRepoId: raw.head.repo?.id ?? null, baseRepoId: raw.base.repo.id,
    headIsFork: raw.head.repo === null || raw.head.repo.id !== raw.base.repo.id,
  };
}

@injectable()
export class GithubReviewAdapter implements IGitHubReviewPort, IGitHubFindingThreadPort {
  constructor(
    @inject(PLATFORM_TOKENS.SECRET_STORAGE) private readonly secrets: ISecretStorage,
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(REVIEW_GITHUB_TOKENS.FETCH) private readonly fetcher: typeof fetch,
  ) {}

  private path(repo: RepoIdentity, suffix: string): string {
    const valid = RepoIdentitySchema.parse(repo);
    return `/repos/${valid.owner}/${valid.name}${suffix}`;
  }

  private number(number: number): number {
    return parse(z.number().int().positive(), number);
  }

  private async request(
    path: string,
    accept = 'application/vnd.github+json',
    etag?: string,
    signal?: AbortSignal,
    postBody?: string,
  ): Promise<Response> {
    const attempts = postBody === undefined ? 3 : 1;
    const token = await this.secrets.get(REVIEW_GITHUB_TOKEN_KEY);
    if (!token) throw new GitHubReviewError('missing-token', 'GitHub bot token is unavailable');
    let timeouts = 0;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const started = Date.now();
      if (signal?.aborted) throw aborted();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      const requestSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
      let response: Response;
      let status: number | undefined;
      try {
        const received = await this.fetcher(`${API}${path}`, {
          method: postBody === undefined ? 'GET' : 'POST',
          body: postBody,
          signal: requestSignal,
          headers: {
            Authorization: `Bearer ${token}`, Accept: accept,
            'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'PtahReview/1.0',
            ...(postBody === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...(etag ? { 'If-None-Match': etag } : {}),
          },
        });
        status = received.status;
        checkGitHubAuthorization(received);
        // Consume the body while the same 15-second deadline is active.
        const body = [204, 205, 304].includes(received.status) ? null : await received.text();
        if (received.ok && body !== null && body.length > MAX_BYTES)
          throw new GitHubReviewError('malformed-response', 'GitHub response is too large', undefined, status);
        response = new Response(body !== null && body.length > MAX_BYTES ? null : body, { status, headers: received.headers });
      } catch (error: unknown) {
        if (signal?.aborted) throw aborted();
        if (error instanceof GitHubReviewError) throw error;
        if (status !== undefined && status >= 400 && status < 500)
          throw new GitHubReviewError('http', `GitHub returned HTTP ${status}`, undefined, status);
        const timedOut = controller.signal.aborted;
        this.logger.warn(`[review-github] attempt=${attempt + 1} path=${path.split('?')[0]} elapsedMs=${Date.now() - started} timedOut=${timedOut} cause=${describeNetworkCause(error)}`);
        if (timedOut) timeouts++;
        if (attempt + 1 < attempts && (!timedOut || timeouts < 2)) {
          await delay(100 * (2 ** attempt) + Math.random() * 100, signal);
          continue;
        }
        if (timedOut) throw new GitHubReviewError('timeout', 'GitHub request timed out', undefined, status, [], error);
        throw new GitHubReviewError('http', 'GitHub request failed', undefined, status, [], error, 'network');
      } finally {
        clearTimeout(timer);
      }
      if (response.status >= 500 && attempt + 1 < attempts) {
        this.logger.warn('[review-github] retrying GitHub GET');
        await delay(100 * (2 ** attempt) + Math.random() * 100, signal);
        continue;
      }
      if (response.status !== 304 && !response.ok) {
        const detail = githubErrorDetail(await response.text());
        throw new GitHubReviewError('http', `GitHub returned HTTP ${response.status}${detail.message ? `: ${detail.message}` : ''}`,
          undefined, response.status, detail.reasons);
      }
      return response;
    }
    throw new GitHubReviewError('http', 'GitHub request failed', undefined, undefined, [], undefined, 'network');
  }

  private async json<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
    const length = Number(response.headers.get('content-length'));
    if (length > MAX_BYTES) throw new GitHubReviewError('malformed-response', 'GitHub response is too large', undefined, response.status);
    let body: string;
    try { body = await response.text(); }
    catch { throw new GitHubReviewError('malformed-response', 'GitHub response could not be read', undefined, response.status); }
    if (body.length > MAX_BYTES) throw new GitHubReviewError('malformed-response', 'GitHub response is too large', undefined, response.status);
    try { return parse(schema, JSON.parse(body), response.status); }
    catch (error: unknown) {
      if (error instanceof GitHubReviewError) throw error;
      throw new GitHubReviewError('malformed-response', 'GitHub returned invalid JSON', undefined, response.status);
    }
  }

  async listOpenPulls(repo: RepoIdentity, etag?: string, page = 1): Promise<GitHubPage<GitHubPull>> {
    const path = this.path(repo, `/pulls?state=open&per_page=100&page=${this.number(page)}`);
    const response = await this.request(path, undefined, etag);
    if (response.status === 304) {
      const previous = this.snapshots.get(path);
      if (!previous || previous.etag !== etag) throw new GitHubReviewError('malformed-response', 'GitHub returned 304 without a matching snapshot');
      return { ...previous, notModified: true };
    }
    const items = (await this.json(response, z.array(pullSchema))).map(mapPull);
    const result = { items, nextPage: nextPage(response.headers.get('link')),
      etag: response.headers.get('etag'), notModified: false };
    this.snapshots.set(path, result);
    return result;
  }
  private readonly snapshots = new Map<string, GitHubPage<GitHubPull>>();

  async getPull(repo: RepoIdentity, number: number, signal?: AbortSignal): Promise<GitHubPull> {
    const response = await this.request(this.path(repo, `/pulls/${this.number(number)}`), undefined, undefined, signal);
    return mapPull(await this.json(response, pullSchema));
  }

  async getDiff(repo: RepoIdentity, number: number, sha: string, signal?: AbortSignal): Promise<GitHubDiff> {
    const pr = await this.getPull(repo, number, signal);
    if (pr.headSha !== ShaSchema.parse(sha)) throw new GitHubReviewError('malformed-response', 'Pull request head changed');
    const base = this.path(repo, `/pulls/${this.number(number)}`);
    let response: Response;
    try { response = await this.request(base, 'application/vnd.github.v3.diff', undefined, signal); }
    catch (error: unknown) {
      // GitHub renders no diff above 20,000 lines; the files endpoint still lists each file's patch.
      if (!(error instanceof GitHubReviewError && error.status === 406 && error.reasons.includes('too_large'))) throw error;
      return { headSha: pr.headSha, baseSha: pr.baseSha, ...await this.diffFromFiles(base, signal) };
    }
    const patch = parse(z.string().min(1).max(MAX_BYTES), await response.text(), response.status);
    const filesResponse = await this.request(`${base}/files?per_page=100&page=1`, undefined, undefined, signal);
    const files = await this.json(filesResponse, filesSchema);
    return { headSha: pr.headSha, baseSha: pr.baseSha, patch,
      truncated: nextPage(filesResponse.headers.get('link')) !== null || files.some(omitsPatch) };
  }

  /**
   * Assembles the diff from the paginated files endpoint. Stops at the page cap; a section over the remaining
   * MAX_BYTES budget is skipped, so smaller later files still fit. Both report truncation.
   */
  private async diffFromFiles(base: string, signal?: AbortSignal): Promise<{ patch: string; truncated: boolean }> {
    const sections: string[] = [];
    let size = 0;
    let truncated = false;
    let usable = false;
    let page: number | null = 1;
    const seen = new Set<number>();
    for (let count = 0; page !== null; count++) {
      if (count === FILE_PAGES) { truncated = true; break; }
      if (seen.has(page)) throw new GitHubReviewError('malformed-response', 'GitHub pagination cycle');
      seen.add(page);
      const response = await this.request(`${base}/files?per_page=100&page=${page}`, undefined, undefined, signal);
      const files = await this.json(response, filesSchema);
      page = nextPage(response.headers.get('link'));
      // GitHub stops listing at 3000 files without a next link, so a full last page may hide more files.
      if (count === FILE_PAGES - 1 && files.length === 100) truncated = true;
      for (const file of files) {
        if (omitsPatch(file)) truncated = true;
        const section = fileSection(file);
        const bytes = Buffer.byteLength(section, 'utf8');
        if (size + bytes > MAX_BYTES) { truncated = true; continue; }
        sections.push(section);
        size += bytes;
        if (file.patch !== undefined) usable = true;
      }
    }
    if (!usable) throw new GitHubReviewError('diff-too-large', "Diff exceeds GitHub's 20,000-line limit");
    return { patch: sections.join(''), truncated };
  }

  async listOwnIssueComments(repo: RepoIdentity, number: number, page = 1): Promise<GitHubPage<GitHubIssueComment>> {
    const response = await this.request(this.path(repo, `/issues/${this.number(number)}/comments?per_page=100&page=${this.number(page)}`));
    const raw = await this.json(response, z.array(issueCommentSchema));
    const login = await this.ownLogin();
    return { items: raw.filter(x => x.user.login === login).map(x => ({ id: x.id, body: x.body,
      authorLogin: x.user.login, createdAt: x.created_at })),
      nextPage: nextPage(response.headers.get('link')), etag: response.headers.get('etag'), notModified: false };
  }

  private async ownLogin(signal?: AbortSignal): Promise<string> {
    const response = await this.request('/user', undefined, undefined, signal);
    return (await this.json(response, z.object({ login: loginSchema }))).login;
  }

  readonly mentions: IGitHubMentionPort = {
    getBotLogin: (signal) => this.ownLogin(signal),

    listIssueCommentsSince: async (repo, number, since, page, signal) => {
      const timestamp = encodeURIComponent(parse(z.string().datetime(), since));
      const path = this.path(repo, `/issues/${this.number(number)}/comments?since=${timestamp}&per_page=100&page=${this.number(page)}`);
      const response = await this.request(path, undefined, undefined, signal);
      const raw = await this.json(response, z.array(mentionCommentSchema));
      return {
        items: raw.map((comment) => ({
          id: comment.id,
          body: comment.body,
          authorLogin: comment.user?.login ?? null,
          createdAt: comment.created_at,
          updatedAt: comment.updated_at,
        })),
        nextPage: nextPage(response.headers.get('link')),
        etag: response.headers.get('etag'),
        notModified: false,
      };
    },

    getCollaboratorPermission: async (repo, login, signal) => {
      const username = encodeURIComponent(parse(loginSchema, login));
      const path = this.path(repo, `/collaborators/${username}/permission`);
      try {
        const response = await this.request(path, undefined, undefined, signal);
        const { permission } = await this.json(response, permissionSchema);
        return ['write', 'maintain', 'admin'].includes(permission) ? 'allowed' : 'denied';
      } catch (error: unknown) {
        if (error instanceof GitHubReviewError && error.code === 'http' && error.status === 404) {
          return 'denied';
        }
        throw error;
      }
    },

    addEyesReaction: async (repo, commentId, signal) => {
      const id = parse(z.number().int().positive().safe(), commentId);
      const path = this.path(repo, `/issues/comments/${id}/reactions`);
      const response = await this.request(path, undefined, undefined, signal, JSON.stringify({ content: 'eyes' }));
      if (response.status !== 200 && response.status !== 201) {
        throw new GitHubReviewError('http', 'Unexpected GitHub reaction status', undefined, response.status);
      }
    },
  };

  private async graphql(query: string, variables: object): Promise<unknown> {
    const token = await this.secrets.get(REVIEW_GITHUB_TOKEN_KEY);
    if (!token) throw new GitHubReviewError('missing-token', 'GitHub bot token is unavailable');
    let timeouts = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      const started = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      let response: Response;
      try {
        response = await this.fetcher(`${API}/graphql`, { method: 'POST', signal: controller.signal,
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json', 'User-Agent': 'PtahReview/1.0' },
          body: JSON.stringify({ query, variables }),
        });
        checkGitHubAuthorization(response);
        const text = response.ok ? await response.text() : null;
        if (text !== null && text.length > MAX_BYTES) throw new GitHubReviewError('malformed-response', 'GitHub response is too large');
        response = new Response(text, { status: response.status, headers: response.headers });
      } catch (error) {
        if (error instanceof GitHubReviewError) throw error;
        const timedOut = controller.signal.aborted;
        this.logger.warn(`[review-github] attempt=${attempt + 1} path=/graphql elapsedMs=${Date.now() - started} timedOut=${timedOut} cause=${describeNetworkCause(error)}`);
        if (timedOut) timeouts++;
        if (attempt < 2 && (!timedOut || timeouts < 2)) {
          await delay(100 * (2 ** attempt) + Math.random() * 100);
          continue;
        }
        if (timedOut) throw new GitHubReviewError('timeout', 'GitHub GraphQL request timed out', undefined, undefined, [], error);
        throw new GitHubReviewError('http', 'GitHub GraphQL request failed', undefined, undefined, [], error, 'network');
      } finally { clearTimeout(timer); }
      if (response.status >= 500 && attempt < 2) {
        this.logger.warn('[review-github] retrying GitHub GraphQL query');
        await delay(100 * (2 ** attempt) + Math.random() * 100);
        continue;
      }
      if (!response.ok) throw new GitHubReviewError('http', `GitHub returned HTTP ${response.status}`, undefined, response.status);
      const payload = await this.json(response, z.unknown());
      const envelope = graphQLErrorEnvelope.safeParse(payload);
      if (envelope.success && envelope.data.errors.some(error =>
        error.type === 'RATE_LIMITED' || error.extensions?.code === 'RATE_LIMITED'))
        throw gitHubRateLimitError(response);
      return payload;
    }
    throw new GitHubReviewError('http', 'GitHub GraphQL request failed', undefined, undefined, [], undefined, 'network');
  }

  private async threadResolutions(repo: RepoIdentity, number: number): Promise<Map<number, boolean>> {
    const valid = RepoIdentitySchema.parse(repo);
    const resolved = new Map<number, boolean>();
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const raw = threadPageSchema.parse(await this.graphql(
        `query($owner:String!,$name:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100,after:$cursor){nodes{id isResolved comments(first:100){nodes{databaseId} pageInfo{hasNextPage endCursor}}} pageInfo{hasNextPage endCursor}}}}}`,
        { owner: valid.owner, name: valid.name, number: this.number(number), cursor }));
      if (raw.errors?.length || !raw.data.repository?.pullRequest) throw new GitHubReviewError('malformed-response', 'GitHub returned an invalid review thread query');
      const threads = raw.data.repository.pullRequest.reviewThreads;
      for (const thread of threads.nodes) {
        let comments = thread.comments;
        const seen = new Set<string>();
        for (let commentPage = 0; commentPage < MAX_PAGES; commentPage++) {
          for (const comment of comments.nodes)
            if (comment.databaseId !== null) resolved.set(comment.databaseId, thread.isResolved);
          if (!comments.pageInfo.hasNextPage) break;
          const next = comments.pageInfo.endCursor;
          if (!next || seen.has(next) || commentPage === MAX_PAGES - 1)
            throw new GitHubReviewError('malformed-response', 'GitHub review comments exceeded pagination limit');
          seen.add(next);
          const more = commentPageSchema.parse(await this.graphql(
            `query($id:ID!,$cursor:String){node(id:$id){... on PullRequestReviewThread{comments(first:100,after:$cursor){nodes{databaseId} pageInfo{hasNextPage endCursor}}}}}`,
            { id: thread.id, cursor: next }));
          if (more.errors?.length || !more.data.node)
            throw new GitHubReviewError('malformed-response', 'GitHub returned an invalid review comment query');
          comments = more.data.node.comments;
        }
      }
      if (!threads.pageInfo.hasNextPage) return resolved;
      if (!threads.pageInfo.endCursor || threads.pageInfo.endCursor === cursor)
        throw new GitHubReviewError('malformed-response', 'GitHub returned an invalid review thread cursor');
      cursor = threads.pageInfo.endCursor;
    }
    throw new GitHubReviewError('malformed-response', 'GitHub review threads exceeded pagination limit');
  }

  async listOwnReviewsAndThreads(repo: RepoIdentity, number: number, page = 1): Promise<GitHubPage<GitHubReview>> {
    const base = this.path(repo, `/pulls/${this.number(number)}`);
    const [reviewsResponse, login] = await Promise.all([
      this.request(`${base}/reviews?per_page=100&page=${this.number(page)}`),
      this.ownLogin(),
    ]);
    const reviews = await this.json(reviewsResponse, z.array(reviewSchema));
    const comments: z.infer<typeof reviewCommentSchema>[] = [];
    let commentPage: number | null = 1;
    const seen = new Set<number>();
    while (commentPage !== null) {
      if (seen.has(commentPage)) throw new GitHubReviewError('malformed-response', 'GitHub pagination cycle');
      seen.add(commentPage);
      const response = await this.request(`${base}/comments?per_page=100&page=${commentPage}`);
      comments.push(...await this.json(response, z.array(reviewCommentSchema)));
      commentPage = nextPage(response.headers.get('link'));
    }
    const resolutions = comments.length ? await this.threadResolutions(repo, number) : new Map<number, boolean>();
    const own = reviews.filter(x => x.user.login === login).map(x => ({
      id: x.id, body: x.body ?? '', submittedAt: x.submitted_at ?? '',
      threads: comments.filter(c => c.user.login === login && c.pull_request_review_id === x.id && resolutions.has(c.id)).map(c => ({
        id: String(c.id), path: c.path, line: c.line ?? c.original_line, body: c.body, resolved: resolutions.get(c.id) === true,
      } satisfies GitHubReviewThread)),
    }));
    return { items: own, nextPage: nextPage(reviewsResponse.headers.get('link')),
      etag: reviewsResponse.headers.get('etag'), notModified: false };
  }

  /** The top-level review comments of the bot with its replies. Reads each comment page one time. */
  async listFindingThreads(repo: RepoIdentity, number: number): Promise<GitHubFindingThreads> {
    const base = this.path(repo, `/pulls/${this.number(number)}`);
    const login = await this.ownLogin();
    const own: z.infer<typeof reviewCommentSchema>[] = [];
    let page: number | null = 1;
    for (let count = 0; count < FINDING_THREAD_PAGES && page !== null; count++) {
      const response = await this.request(`${base}/comments?per_page=100&page=${page}`);
      own.push(...(await this.json(response, z.array(reviewCommentSchema))).filter(c => c.user.login === login));
      page = nextPage(response.headers.get('link'));
    }
    const threads = own.filter(c => c.in_reply_to_id == null).map(c => ({
      id: String(c.id), path: c.path, line: c.line ?? c.original_line, body: c.body, resolved: false,
      replies: own.filter(reply => reply.in_reply_to_id === c.id).map(reply => reply.body),
    }));
    return { threads, complete: page === null };
  }

  async upsertWalkthrough(_repo: RepoIdentity, _number: number, _body: string, _existingCommentId?: number): Promise<GitHubIssueComment> {
    throw new GitHubReviewError('publication-unavailable', 'GitHub publication is unavailable in P1');
  }
  async createCommentReview(_repo: RepoIdentity, _number: number, _headSha: string, _body: string, _comments: GitHubInlineComment[]): Promise<GitHubReview> {
    throw new GitHubReviewError('publication-unavailable', 'GitHub publication is unavailable in P1');
  }
  async replyToFinding(_repo: RepoIdentity, _number: number, _threadId: string, _body: string): Promise<GitHubIssueComment> {
    throw new GitHubReviewError('publication-unavailable', 'GitHub publication is unavailable in P1');
  }
}
