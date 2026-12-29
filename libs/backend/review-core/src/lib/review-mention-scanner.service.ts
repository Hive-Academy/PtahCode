import { inject, injectable } from 'tsyringe';
import {
  type GitHubMentionComment,
  type IGitHubMentionPort,
  type IGitHubReviewPort,
  type RepoIdentity,
} from '@ptah-extension/review-contracts';
import {
  GitHubReviewError,
  REVIEW_GITHUB_TOKENS,
  type ReviewPublicationGuard,
} from '@ptah-extension/review-github';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { REVIEW_CORE_TOKENS } from '../di/tokens';
import type { IReviewSettingsStore } from './persistence/review-settings.store';
import { ReviewPolicyService } from './review-policy.service';
import {
  ReviewQueueService,
  type IReviewClock,
  type ReviewMentionCandidate,
  type ReviewMentionScanState,
  type ReviewQueueHead,
} from './review-queue.service';
import type { ReviewStageEnvironment } from './stages/context-stage.runner';

const SCAN_WINDOW_MS = 30_000;
const RATE_LIMIT_FALLBACK_MS = 60_000;

type DeniedCandidate = ReviewMentionCandidate & { disposition: 'denied' };

type MentionOperation = keyof IGitHubMentionPort | 'getPull';

class MentionPermissionUnavailable extends Error {
  constructor(readonly operation: MentionOperation) {
    super();
  }
}

async function mentionRequest<T>(
  operation: MentionOperation,
  request: () => Promise<T>,
): Promise<T> {
  try {
    return await request();
  } catch (error: unknown) {
    if (
      error instanceof GitHubReviewError &&
      error.status === 403 &&
      error.code !== 'rate-limit'
    )
      throw new MentionPermissionUnavailable(operation);
    throw error;
  }
}

function stopsRepository(error: unknown): boolean {
  return (
    error instanceof MentionPermissionUnavailable ||
    (error instanceof GitHubReviewError && error.code === 'rate-limit')
  );
}

function matchesCommand(
  comment: GitHubMentionComment,
  botLogin: string,
): comment is GitHubMentionComment & { authorLogin: string } {
  if (!comment.authorLogin || comment.authorLogin.toLowerCase() === botLogin)
    return false;
  const [handle, command, ...extra] = comment.body
    .trim()
    .toLowerCase()
    .split(/[ \t]+/);
  return (
    handle === `@${botLogin}` &&
    extra.length === 0 &&
    (command === undefined || command === 'review')
  );
}

@injectable()
export class ReviewMentionScanner {
  private warnedUnavailable = false;
  private readonly retryAtByRepo = new Map<string, number>();

  constructor(
    @inject(REVIEW_CORE_TOKENS.GITHUB)
    private readonly github: IGitHubReviewPort,
    @inject(REVIEW_CORE_TOKENS.ENVIRONMENT)
    private readonly environment: ReviewStageEnvironment,
    @inject(REVIEW_CORE_TOKENS.SETTINGS_STORE)
    private readonly settings: IReviewSettingsStore,
    @inject(REVIEW_CORE_TOKENS.CLOCK) private readonly clock: IReviewClock,
    @inject(ReviewQueueService) private readonly queue: ReviewQueueService,
    @inject(ReviewPolicyService) private readonly policy: ReviewPolicyService,
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(REVIEW_GITHUB_TOKENS.PUBLICATION_GUARD, { isOptional: true })
    private readonly publicationGuard?: ReviewPublicationGuard,
  ) {}

  async scan(
    repo: RepoIdentity,
    heads: ReadonlyMap<number, string>,
    parentSignal: AbortSignal,
  ): Promise<void> {
    if (parentSignal.aborted) return;
    const repoKey = `${repo.owner}/${repo.name}`.toLowerCase();
    const now = this.clock.now().getTime();
    for (const [key, retryAt] of this.retryAtByRepo) {
      if (retryAt <= now) this.retryAtByRepo.delete(key);
    }
    if (this.retryAtByRepo.has(repoKey)) return;

    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), SCAN_WINDOW_MS);
    const signal = AbortSignal.any([parentSignal, deadline.signal]);
    try {
      await this.scanRepository(repo, heads, signal);
    } catch (error: unknown) {
      // degradation-audit: reported - an aborted scan is a requested stop. The
      // parent tick or the scan deadline owns that outcome, and the PR keeps
      // its watermark, so the next due tick scans the same comments again.
      if (signal.aborted) return;
      if (error instanceof MentionPermissionUnavailable) {
        this.logger.warn('Bot token lacks permission for mention reviews', {
          repo: repoKey,
          operation: error.operation,
          status: 403,
        });
      } else if (
        error instanceof GitHubReviewError &&
        error.code === 'rate-limit'
      ) {
        const retryAt = error.retryAt?.getTime();
        this.retryAtByRepo.set(
          repoKey,
          retryAt !== undefined && Number.isFinite(retryAt)
            ? retryAt
            : this.clock.now().getTime() + RATE_LIMIT_FALLBACK_MS,
        );
      } else {
        this.logger.warn('Review mention scan failed');
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private async scanRepository(
    repo: RepoIdentity,
    heads: ReadonlyMap<number, string>,
    signal: AbortSignal,
  ): Promise<void> {
    if (!(await this.enabledSettings(repo, signal))) return;
    const mentions = this.github.mentions;
    if (!mentions || !this.queue.supportsMentionReviews()) {
      if (!this.warnedUnavailable) {
        this.warnedUnavailable = true;
        this.logger.warn('Review mention scanning is unavailable on this host');
      }
      return;
    }
    if (heads.size === 0) return;
    const botLogin = (
      await mentionRequest('getBotLogin', () => mentions.getBotLogin(signal))
    ).toLowerCase();
    signal.throwIfAborted();
    if (!botLogin.trim()) return;
    for (const [prNumber, headSha] of [...heads].sort(
      ([left], [right]) => left - right,
    )) {
      signal.throwIfAborted();
      try {
        await this.scanPull(
          { repo, prNumber, headSha },
          mentions,
          botLogin,
          signal,
        );
      } catch (error: unknown) {
        if (signal.aborted || stopsRepository(error)) throw error;
        this.logger.warn('Review mention scan failed for a pull request', {
          prNumber,
        });
      }
    }
  }

  private async scanPull(
    head: ReviewQueueHead,
    mentions: IGitHubMentionPort,
    botLogin: string,
    signal: AbortSignal,
  ): Promise<void> {
    const expected = await this.queue.getMentionScanState(head);
    signal.throwIfAborted();
    const scanStartedAtMs = this.clock.now().getTime();
    if (
      !expected ||
      scanStartedAtMs < (expected.watermarkMs ?? expected.enabledAtMs)
    )
      return;

    const since = new Date(
      (expected.watermarkMs ?? expected.enabledAtMs) - 1000,
    ).toISOString();
    const comments = await this.readCommands(
      head,
      mentions,
      botLogin,
      since,
      expected.enabledAtMs,
      signal,
    );
    signal.throwIfAborted();
    const received = await this.queue.getMentionReceiptIds(
      head,
      comments.map(({ id }) => id),
    );
    signal.throwIfAborted();
    const permissions = new Map<string, 'allowed' | 'denied'>();
    const denied: DeniedCandidate[] = [];
    const authorized: ReviewMentionCandidate[] = [];
    let baseConfig: unknown = null;
    try {
      for (const { id: commentId, createdAtMs, authorLogin } of comments) {
        signal.throwIfAborted();
        if (received.has(commentId)) continue;
        const login = authorLogin.toLowerCase();
        let permission = permissions.get(login);
        if (!permission) {
          permission = await mentionRequest('getCollaboratorPermission', () =>
            mentions.getCollaboratorPermission(head.repo, authorLogin, signal),
          );
          signal.throwIfAborted();
          permissions.set(login, permission);
        }
        if (permission === 'denied')
          denied.push({ commentId, createdAtMs, disposition: 'denied' });
        else
          authorized.push({
            commentId,
            createdAtMs,
            disposition: 'authorized',
          });
      }

      if (authorized.length > 0) {
        signal.throwIfAborted();
        const pull = await mentionRequest('getPull', () =>
          this.github.getPull(head.repo, head.prNumber, signal),
        );
        signal.throwIfAborted();
        if (pull.headSha !== head.headSha) {
          await this.recordDenials(head, expected, denied, signal);
          return;
        }
        baseConfig = await this.environment.baseConfig(head.repo, pull.baseSha);
        signal.throwIfAborted();
        const settings = await this.enabledSettings(head.repo, signal);
        if (!settings) return;
        const { eligible } = this.policy.eligibility({
          owner: head.repo.owner,
          name: head.repo.name,
          authorLogin: pull.authorLogin,
          state: pull.state,
          draft: pull.draft,
          headIsFork: pull.headIsFork,
          headRepoId: pull.headRepoId,
          baseRepoId: pull.baseRepoId,
          settings,
          baseConfig,
        });
        if (!eligible)
          for (const candidate of authorized)
            candidate.disposition = 'ineligible';
      }
    } catch (error: unknown) {
      await this.recordDenials(head, expected, denied, signal);
      throw error;
    }

    signal.throwIfAborted();
    const result = await this.queue.decideMention({
      kind: 'complete',
      head,
      expected,
      scanStartedAtMs,
      candidates: [...denied, ...authorized],
    });
    if (
      result.kind !== 'accepted' ||
      result.attempt.dryRun ||
      signal.aborted ||
      !this.publicationGuard
    )
      return;
    try {
      if (
        !(await this.publicationGuard.mayPublish({
          repo: head.repo,
          number: head.prNumber,
          headSha: head.headSha,
        }))
      )
        return;
      signal.throwIfAborted();
      const settings = await this.settings.getSettings();
      signal.throwIfAborted();
      if (
        settings?.mentionReviewsEnabled === true &&
        this.policy.publication(settings, baseConfig, head.repo).allowed
      )
        await mentionRequest('addEyesReaction', () =>
          mentions.addEyesReaction(head.repo, result.commentId, signal),
        );
    } catch (error: unknown) {
      // The receipt and attempt are committed even when the reaction fails.
      if (stopsRepository(error)) throw error;
      if (!signal.aborted) this.logger.warn('Review mention reaction failed');
    }
  }

  private async readCommands(
    head: ReviewQueueHead,
    mentions: IGitHubMentionPort,
    botLogin: string,
    since: string,
    enabledAtMs: number,
    signal: AbortSignal,
  ): Promise<Array<{ id: number; authorLogin: string; createdAtMs: number }>> {
    const comments = new Map<
      number,
      {
        id: number;
        authorLogin: string | null;
        createdAtMs: number;
        updatedAtMs: number;
      }
    >();
    let page: number | null = 1;
    while (page !== null) {
      signal.throwIfAborted();
      const currentPage: number = page;
      const result = await mentionRequest('listIssueCommentsSince', () =>
        mentions.listIssueCommentsSince(
          head.repo,
          head.prNumber,
          since,
          currentPage,
          signal,
        ),
      );
      signal.throwIfAborted();
      if (
        result.notModified ||
        (result.nextPage !== null && result.nextPage <= page)
      )
        throw new Error('Incomplete review mention comments');
      for (const comment of result.items) {
        const createdAtMs = Date.parse(comment.createdAt);
        if (createdAtMs < enabledAtMs) continue;
        const updatedAtMs = Date.parse(comment.updatedAt);
        const previous = comments.get(comment.id);
        if (!previous || updatedAtMs >= previous.updatedAtMs) {
          comments.set(comment.id, {
            id: comment.id,
            createdAtMs,
            updatedAtMs,
            authorLogin: matchesCommand(comment, botLogin)
              ? comment.authorLogin
              : null,
          });
        }
      }
      page = result.nextPage;
    }
    return [...comments.values()]
      .flatMap(({ id, authorLogin, createdAtMs }) =>
        authorLogin === null ? [] : [{ id, authorLogin, createdAtMs }],
      )
      .sort(
        (left, right) =>
          left.createdAtMs - right.createdAtMs || left.id - right.id,
      );
  }

  private async enabledSettings(repo: RepoIdentity, signal: AbortSignal) {
    const settings = await this.settings.getSettings();
    signal.throwIfAborted();
    if (
      settings?.mentionReviewsEnabled !== true ||
      !settings.repositories.some(
        (entry) =>
          entry.enabled &&
          entry.owner.toLowerCase() === repo.owner.toLowerCase() &&
          entry.name.toLowerCase() === repo.name.toLowerCase(),
      )
    )
      return null;
    return settings;
  }

  private async recordDenials(
    head: ReviewQueueHead,
    expected: ReviewMentionScanState,
    candidates: DeniedCandidate[],
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted || candidates.length === 0) return;
    try {
      await this.queue.decideMention({
        kind: 'receipt-only',
        head,
        expected,
        candidates,
      });
    } catch {
      if (!signal.aborted)
        this.logger.warn(
          'Review mention denial receipts could not be recorded',
        );
    }
  }
}
