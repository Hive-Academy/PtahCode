import type { RepoIdentity } from './review-run.schema';

/** Stable identity for a RIGHT-side diff line. */
export function rightAnchorKey(path: string, line: number): string {
  return JSON.stringify([path, line]);
}

export interface GitHubPull {
  number: number;
  title?: string;
  bodyExcerpt?: string | null;
  headSha: string;
  baseSha: string;
  state: 'open' | 'closed';
  draft: boolean;
  authorLogin: string;
  headRepoId: number | null;
  baseRepoId: number;
  headIsFork: boolean;
}
export interface GitHubPage<T> {
  items: T[];
  nextPage: number | null;
  etag: string | null;
  notModified: boolean;
}
export interface GitHubIssueComment {
  id: number;
  body: string;
  authorLogin: string;
  createdAt: string;
}
export interface GitHubReviewThread {
  id: string;
  path: string;
  line: number | null;
  body: string;
  resolved: boolean;
}
export interface GitHubReview {
  id: number;
  body: string;
  submittedAt: string;
  threads: GitHubReviewThread[];
}
export interface GitHubDiff {
  headSha: string;
  baseSha: string;
  patch: string;
  truncated: boolean;
}
export interface GitHubInlineComment {
  path: string;
  line: number;
  body: string;
}
export interface GitHubMentionComment {
  id: number;
  body: string;
  authorLogin: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IGitHubMentionPort {
  getBotLogin(signal: AbortSignal): Promise<string>;
  listIssueCommentsSince(
    repo: RepoIdentity,
    number: number,
    since: string,
    page: number,
    signal: AbortSignal,
  ): Promise<GitHubPage<GitHubMentionComment>>;
  /** A definitive decision only. Unresolved lookups reject with a typed error. */
  getCollaboratorPermission(
    repo: RepoIdentity,
    login: string,
    signal: AbortSignal,
  ): Promise<'allowed' | 'denied'>;
  addEyesReaction(repo: RepoIdentity, commentId: number, signal: AbortSignal): Promise<void>;
}

export interface IGitHubReviewPort {
  readonly mentions?: IGitHubMentionPort;
  listOpenPulls(
    repo: RepoIdentity,
    etag?: string,
    page?: number,
  ): Promise<GitHubPage<GitHubPull>>;
  getPull(repo: RepoIdentity, number: number, signal?: AbortSignal): Promise<GitHubPull>;
  /** An aborted `signal` stops the requests and rejects promptly. */
  getDiff(repo: RepoIdentity, number: number, sha: string, signal?: AbortSignal): Promise<GitHubDiff>;
  listOwnIssueComments(
    repo: RepoIdentity,
    number: number,
    page?: number,
  ): Promise<GitHubPage<GitHubIssueComment>>;
  listOwnReviewsAndThreads(
    repo: RepoIdentity,
    number: number,
    page?: number,
  ): Promise<GitHubPage<GitHubReview>>;
  upsertWalkthrough(
    repo: RepoIdentity,
    number: number,
    body: string,
    existingCommentId?: number,
  ): Promise<GitHubIssueComment>;
  createCommentReview(
    repo: RepoIdentity,
    number: number,
    headSha: string,
    body: string,
    comments: GitHubInlineComment[],
  ): Promise<GitHubReview>;
  replyToFinding(
    repo: RepoIdentity,
    number: number,
    threadId: string,
    body: string,
  ): Promise<GitHubIssueComment>;
}
