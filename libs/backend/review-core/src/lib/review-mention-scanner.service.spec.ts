import { container } from 'tsyringe';
import {
  OperatorSettingsSchema,
  type GitHubMentionComment,
  type GitHubPage,
  type GitHubPull,
  type IGitHubMentionPort,
  type IGitHubReviewPort,
} from '@ptah-extension/review-contracts';
import {
  GithubReviewAdapter,
  GitHubReviewError,
  REVIEW_GITHUB_TOKENS,
} from '@ptah-extension/review-github';
import type { ISecretStorage } from '@ptah-extension/platform-core';
import { Logger, TOKENS } from '@ptah-extension/vscode-core';
import { registerReviewCore } from '../di/registration';
import { REVIEW_CORE_TOKENS } from '../di/tokens';
import type { IReviewSettingsStore } from './persistence/review-settings.store';
import { ReviewMentionScanner } from './review-mention-scanner.service';
import {
  ReviewQueueService,
  type ReviewMentionDecisionResult,
  type ReviewMentionScanState,
} from './review-queue.service';

const repo = { owner: 'Hive-Academy', name: 'PtahCode' };
const otherRepo = { ...repo, name: 'Other' };
const headSha = 'a'.repeat(40);
const head = { repo, prNumber: 7, headSha };
const heads = new Map([[head.prNumber, headSha]]);
const floor = Date.parse('2026-11-03T00:00:00Z');
const scanTime = floor + 5000;
const pull: GitHubPull = {
  number: head.prNumber,
  headSha,
  baseSha: 'b'.repeat(40),
  authorLogin: 'maintainer',
  state: 'open',
  draft: false,
  headIsFork: false,
  headRepoId: 1,
  baseRepoId: 1,
};
const settings = OperatorSettingsSchema.parse({
  repositories: [repo, otherRepo].map((identity) => ({
    ...identity,
    enabled: true,
    dryRun: false,
    publicationPaused: false,
  })),
  maintainerLogins: ['maintainer'],
  pollMinutes: 10,
  fallbackFamilies: [],
  globalPublicationPaused: false,
  mentionReviewsEnabled: true,
});
const accepted: ReviewMentionDecisionResult = {
  kind: 'accepted',
  commentId: 2,
  attempt: {
    ...head,
    attemptId: 'attempt',
    queuedAt: new Date(scanTime).toISOString(),
    trigger: 'mention',
    dryRun: false,
  },
};
const state: ReviewMentionScanState = {
  enabledAtMs: floor,
  watermarkMs: null,
  dryRun: false,
};
const comment = (
  id = 2,
  patch: Partial<GitHubMentionComment> = {},
): GitHubMentionComment => ({
  id,
  authorLogin: 'writer',
  body: '@bot[bot] review',
  createdAt: new Date(floor).toISOString(),
  updatedAt: new Date(floor).toISOString(),
  ...patch,
});
const page = (
  items: GitHubMentionComment[] = [],
  nextPage: number | null = null,
): GitHubPage<GitHubMentionComment> => ({
  items,
  nextPage,
  etag: null,
  notModified: false,
});

function fixture(options: { missingPort?: boolean } = {}) {
  let now = scanTime;
  const mentions: jest.Mocked<IGitHubMentionPort> = {
    getBotLogin: jest.fn().mockResolvedValue('Bot[bot]'),
    listIssueCommentsSince: jest.fn().mockResolvedValue(page([comment()])),
    getCollaboratorPermission: jest.fn().mockResolvedValue('allowed'),
    addEyesReaction: jest.fn().mockResolvedValue(undefined),
  };
  const github: IGitHubReviewPort = {
    mentions: options.missingPort ? undefined : mentions,
    getPull: jest.fn().mockResolvedValue(pull),
    listOpenPulls: jest.fn(),
    getDiff: jest.fn(),
    listOwnIssueComments: jest.fn(),
    listOwnReviewsAndThreads: jest.fn(),
    upsertWalkthrough: jest.fn(),
    createCommentReview: jest.fn(),
    replyToFinding: jest.fn(),
  };
  const queue = Object.create(
    ReviewQueueService.prototype,
  ) as ReviewQueueService;
  const supports = jest
    .spyOn(queue, 'supportsMentionReviews')
    .mockReturnValue(true);
  const scanState = jest
    .spyOn(queue, 'getMentionScanState')
    .mockResolvedValue(state);
  const received = jest
    .spyOn(queue, 'getMentionReceiptIds')
    .mockResolvedValue(new Set<number>());
  const decide = jest
    .spyOn(queue, 'decideMention')
    .mockResolvedValue({ kind: 'consumed' });
  const logger = Object.create(Logger.prototype) as Logger;
  const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const baseConfig = jest.fn().mockResolvedValue(null);
  const getSettings = jest.fn().mockResolvedValue(settings);
  const mayPublish = jest.fn().mockResolvedValue(true);
  const scope = container.createChildContainer();
  registerReviewCore(scope);
  scope.registerInstance(REVIEW_CORE_TOKENS.GITHUB, github);
  scope.registerInstance(REVIEW_CORE_TOKENS.ENVIRONMENT, { baseConfig });
  scope.registerInstance(REVIEW_CORE_TOKENS.SETTINGS_STORE, {
    getSettings,
  } satisfies Pick<IReviewSettingsStore, 'getSettings'>);
  scope.registerInstance(REVIEW_CORE_TOKENS.CLOCK, {
    now: () => new Date(now),
  });
  scope.registerInstance(TOKENS.LOGGER, logger);
  scope.registerInstance(REVIEW_GITHUB_TOKENS.PUBLICATION_GUARD, {
    mayPublish,
  });
  scope.registerInstance(ReviewQueueService, queue);
  const scanner = scope.resolve(ReviewMentionScanner);
  return {
    scanner,
    mentions,
    github,
    supports,
    scanState,
    received,
    decide,
    logger,
    warn,
    getSettings,
    baseConfig,
    mayPublish,
    scan: (signal = new AbortController().signal) =>
      scanner.scan(repo, heads, signal),
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
  };
}

function permissionAdapter(
  logger: Logger,
  fetcher: typeof fetch,
): IGitHubMentionPort {
  const secrets: ISecretStorage = {
    get: jest.fn().mockResolvedValue('mock-token'),
    store: jest.fn(),
    delete: jest.fn(),
    onDidChange: jest.fn(),
  };
  return new GithubReviewAdapter(secrets, logger, fetcher).mentions;
}

describe('ReviewMentionScanner', () => {
  afterEach(() => jest.useRealTimers());

  it.each([false, undefined])(
    'skips when opt-in is %s',
    async (mentionReviewsEnabled) => {
      const f = fixture();
      f.getSettings.mockResolvedValue({ ...settings, mentionReviewsEnabled });
      await f.scan();
      expect(f.mentions.getBotLogin).not.toHaveBeenCalled();
      expect(f.decide).not.toHaveBeenCalled();
    },
  );

  it.each(['adapter', 'queue'])(
    'logs a missing %s capability once',
    async (capability) => {
      const f = fixture({ missingPort: capability === 'adapter' });
      if (capability === 'queue') f.supports.mockReturnValue(false);
      await f.scan();
      await f.scan();
      expect(f.mentions.getBotLogin).not.toHaveBeenCalled();
      expect(f.warn).toHaveBeenCalledTimes(1);
    },
  );

  it('resolves identity once per repo scan and scans PRs in ascending order', async () => {
    const f = fixture();
    const signal = new AbortController().signal;
    f.mentions.listIssueCommentsSince.mockResolvedValue(page());
    await f.scanner.scan(
      repo,
      new Map([
        [9, headSha],
        [2, headSha],
        [7, headSha],
      ]),
      signal,
    );
    expect(f.mentions.getBotLogin).toHaveBeenCalledTimes(1);
    expect(
      f.mentions.listIssueCommentsSince.mock.calls.map(([, number]) => number),
    ).toEqual([2, 7, 9]);
    expect(f.decide.mock.calls.map(([decision]) => decision.kind)).toEqual([
      'complete',
      'complete',
      'complete',
    ]);
  });

  it('matches only whole commands, never passes command text to queue or logs, and uses author identities', async () => {
    const f = fixture();
    f.mentions.listIssueCommentsSince.mockResolvedValue(
      page([
        comment(1, { body: ' \t@BOT[BOT] ' }),
        comment(2, { body: '@Bot[bot]\t ReViEw', authorLogin: 'maintainer' }),
        comment(3, { authorLogin: 'BOT[bot]' }),
        comment(4, { authorLogin: null }),
        comment(5, { body: '@bot[bot]-other review' }),
        comment(6, { body: '> @bot[bot] review' }),
        comment(7, { body: '`@bot[bot] review`' }),
        comment(8, { body: '@bot[bot] review extra' }),
        comment(9, { body: '@bot[bot]\nreview' }),
        comment(10, { body: '/review @bot[bot]' }),
        comment(11, {
          body: '@bot[bot]',
          createdAt: new Date(floor - 1000).toISOString(),
        }),
      ]),
    );
    await f.scan();
    expect(
      f.mentions.getCollaboratorPermission.mock.calls.map(([, login]) => login),
    ).toEqual(['writer', 'maintainer']);
    expect(f.received).toHaveBeenCalledWith(head, [1, 2]);
    expect(f.decide).toHaveBeenCalledWith({
      kind: 'complete',
      head,
      expected: state,
      scanStartedAtMs: scanTime,
      candidates: [
        { commentId: 1, disposition: 'authorized', createdAtMs: floor },
        { commentId: 2, disposition: 'authorized', createdAtMs: floor },
      ],
    });
    expect(
      JSON.stringify([
        f.decide.mock.calls,
        f.received.mock.calls,
        f.warn.mock.calls,
      ]),
    ).not.toContain('@');
  });

  it.each(['none', 'read', 'unknown', '404'])(
    'consumes %s and still allows a later writer',
    async (permission) => {
      const f = fixture();
      const fetcher = jest.fn(async (input: Parameters<typeof fetch>[0]) =>
        String(input).includes('/reader/')
          ? new Response(JSON.stringify({ permission }), {
              status: permission === '404' ? 404 : 200,
            })
          : new Response(JSON.stringify({ permission: 'write' })),
      );
      f.mentions.getCollaboratorPermission.mockImplementation(
        permissionAdapter(f.logger, fetcher).getCollaboratorPermission,
      );
      f.mentions.listIssueCommentsSince.mockResolvedValue(
        page([comment(), comment(1, { authorLogin: 'reader' })]),
      );
      f.decide.mockResolvedValue(accepted);
      await f.scan();
      expect(f.decide).toHaveBeenCalledWith(
        expect.objectContaining({
          candidates: [
            { commentId: 1, disposition: 'denied', createdAtMs: floor },
            { commentId: 2, disposition: 'authorized', createdAtMs: floor },
          ],
        }),
      );
      expect(f.mentions.addEyesReaction).toHaveBeenCalledWith(
        repo,
        2,
        expect.any(AbortSignal),
      );
    },
  );

  it.each(['write', 'maintain', 'admin'])(
    'authorizes effective permission %s',
    async (permission) => {
      const f = fixture();
      const fetcher = jest.fn(
        async () => new Response(JSON.stringify({ permission })),
      );
      f.mentions.getCollaboratorPermission.mockImplementation(
        permissionAdapter(f.logger, fetcher).getCollaboratorPermission,
      );
      await f.scan();
      expect(f.decide).toHaveBeenCalledWith(
        expect.objectContaining({
          candidates: [
            { commentId: 2, disposition: 'authorized', createdAtMs: floor },
          ],
        }),
      );
    },
  );

  it.each([
    'getCollaboratorPermission',
    'listIssueCommentsSince',
    'getBotLogin',
    'getPull',
    'addEyesReaction',
  ] as const)(
    'stops this repo on a %s 403 with one sanitized operator log',
    async (operation) => {
      const f = fixture();
      const committed = operation === 'addEyesReaction';
      if (committed) f.decide.mockResolvedValueOnce(accepted);
      const request =
        operation === 'getPull'
          ? jest.spyOn(f.github, 'getPull')
          : f.mentions[operation];
      request.mockRejectedValueOnce(
        new GitHubReviewError(
          'permission',
          '@bot[bot] review secret',
          undefined,
          403,
        ),
      );
      await f.scanner.scan(
        repo,
        new Map([
          [7, headSha],
          [8, headSha],
        ]),
        new AbortController().signal,
      );
      expect(f.mentions.listIssueCommentsSince).toHaveBeenCalledTimes(
        operation === 'getBotLogin' ? 0 : 1,
      );
      expect(f.decide).toHaveBeenCalledTimes(committed ? 1 : 0);
      expect(f.warn.mock.calls).toEqual([
        [
          'Bot token lacks permission for mention reviews',
          {
            repo: 'hive-academy/ptahcode',
            operation,
            status: 403,
          },
        ],
      ]);
      await f.scanner.scan(otherRepo, heads, new AbortController().signal);
      expect(f.decide).toHaveBeenCalledTimes(committed ? 2 : 1);
      expect(f.warn).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['allowed', 'denied'] as const)(
    'reuses %s for a case-insensitive login only within the scan',
    async (permission) => {
      const f = fixture();
      f.mentions.listIssueCommentsSince.mockResolvedValue(
        page([comment(1), comment(2, { authorLogin: 'WRITER' })]),
      );
      f.mentions.getCollaboratorPermission.mockResolvedValueOnce(permission);
      await f.scan();
      expect(f.mentions.getCollaboratorPermission).toHaveBeenCalledTimes(1);
      const disposition = permission === 'allowed' ? 'authorized' : 'denied';
      expect(f.decide).toHaveBeenCalledWith(
        expect.objectContaining({
          candidates: [1, 2].map((commentId) => ({
            commentId,
            createdAtMs: floor,
            disposition,
          })),
        }),
      );
      await f.scan();
      expect(f.mentions.getCollaboratorPermission).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['mention opt-in', 'repository'])(
    'skips the decision when %s is disabled while loading base config',
    async (gate) => {
      const f = fixture();
      f.decide.mockResolvedValue(accepted);
      f.baseConfig.mockImplementationOnce(async () => {
        f.getSettings.mockResolvedValue({
          ...settings,
          mentionReviewsEnabled: gate !== 'mention opt-in',
          repositories: settings.repositories.map((entry) => ({
            ...entry,
            enabled: gate !== 'repository' || entry.name !== repo.name,
          })),
        });
        return null;
      });
      await f.scan();
      expect(f.baseConfig).toHaveBeenCalledTimes(1);
      expect(f.decide).not.toHaveBeenCalled();
      expect(f.mentions.addEyesReaction).not.toHaveBeenCalled();
      expect(f.warn).not.toHaveBeenCalled();
    },
  );

  it.each([
    new GitHubReviewError('missing-token', 'secret'),
    new GitHubReviewError('malformed-response', 'secret'),
    new GitHubReviewError(
      'http',
      'secret',
      undefined,
      undefined,
      [],
      undefined,
      'network',
    ),
    new GitHubReviewError('http', 'secret', undefined, 503),
  ])(
    'preserves denials when %s leaves a command unresolved and retries the PR',
    async (error) => {
      const f = fixture();
      f.mentions.listIssueCommentsSince.mockResolvedValue(
        page([
          comment(1, { authorLogin: 'reader' }),
          comment(),
          comment(3, { authorLogin: 'unresolved' }),
        ]),
      );
      f.mentions.getCollaboratorPermission
        .mockResolvedValueOnce('denied')
        .mockResolvedValueOnce('allowed')
        .mockRejectedValueOnce(error);
      await f.scan();
      expect(f.github.getPull).not.toHaveBeenCalled();
      expect(f.decide.mock.calls).toEqual([
        [
          {
            kind: 'receipt-only',
            head,
            expected: state,
            candidates: [
              { commentId: 1, disposition: 'denied', createdAtMs: floor },
            ],
          },
        ],
      ]);
      expect(JSON.stringify(f.warn.mock.calls)).not.toContain('secret');
      f.received.mockResolvedValueOnce(new Set([1]));
      await f.scan();
      expect(f.decide).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: 'complete' }),
      );
    },
  );

  it('does not scan comments when token identity lookup fails', async () => {
    const f = fixture();
    f.mentions.getBotLogin.mockRejectedValue(
      new GitHubReviewError('missing-token', 'secret'),
    );
    await f.scan();
    expect(f.mentions.listIssueCommentsSince).not.toHaveBeenCalled();
    expect(f.decide).not.toHaveBeenCalled();
  });

  it.each([403, 429])(
    'honors retryAt for a rate-limited %s without blocking other repositories',
    async (status) => {
      const f = fixture();
      f.mentions.getCollaboratorPermission.mockRejectedValueOnce(
        new GitHubReviewError(
          'rate-limit',
          'secret',
          new Date(scanTime + 45_000),
          status,
        ),
      );
      const signal = new AbortController().signal;
      await f.scanner.scan(
        repo,
        new Map([
          [7, headSha],
          [8, headSha],
        ]),
        signal,
      );
      expect(f.decide).not.toHaveBeenCalled();
      expect(f.warn).not.toHaveBeenCalled();
      f.advance(44_999);
      await f.scan();
      expect(f.mentions.listIssueCommentsSince).toHaveBeenCalledTimes(1);
      await f.scanner.scan(otherRepo, heads, signal);
      expect(f.decide).toHaveBeenCalledTimes(1);
      f.advance(1);
      await f.scan();
      expect(f.decide).toHaveBeenCalledTimes(2);
    },
  );

  it('does not decide until all pages are read and retries an incomplete page', async () => {
    const f = fixture();
    f.mentions.listIssueCommentsSince
      .mockResolvedValueOnce(page([comment()], 2))
      .mockRejectedValueOnce(
        new GitHubReviewError('malformed-response', 'secret'),
      );
    await f.scan();
    expect(f.mentions.getCollaboratorPermission).not.toHaveBeenCalled();
    expect(f.decide).not.toHaveBeenCalled();
    await f.scan();
    expect(f.decide).toHaveBeenCalledTimes(1);
  });

  it('uses one-second overlap, considers edited unmatched comments, deduplicates pages and honors receipts', async () => {
    const f = fixture();
    const updatedAt = new Date(scanTime + 1000).toISOString();
    f.mentions.listIssueCommentsSince.mockResolvedValueOnce(
      page([comment(1, { body: 'ordinary discussion' })]),
    );
    await f.scan();
    expect(f.decide).toHaveBeenLastCalledWith(
      expect.objectContaining({ scanStartedAtMs: scanTime, candidates: [] }),
    );

    f.advance(2000);
    f.scanState.mockResolvedValue({ ...state, watermarkMs: scanTime });
    f.received.mockResolvedValue(new Set([2]));
    f.mentions.listIssueCommentsSince
      .mockResolvedValueOnce(page([comment(1, { updatedAt }), comment(2)], 2))
      .mockResolvedValueOnce(page([comment(1), comment(2, { updatedAt })]));
    await f.scan();
    expect(
      f.mentions.listIssueCommentsSince.mock.calls
        .slice(1)
        .map(([, , since, index]) => [since, index]),
    ).toEqual([
      [new Date(scanTime - 1000).toISOString(), 1],
      [new Date(scanTime - 1000).toISOString(), 2],
    ]);
    expect(f.mentions.getCollaboratorPermission).toHaveBeenCalledTimes(1);
    expect(f.decide).toHaveBeenLastCalledWith(
      expect.objectContaining({
        candidates: [
          { commentId: 1, disposition: 'authorized', createdAtMs: floor },
        ],
      }),
    );
  });

  it('defers a PR before its activation floor', async () => {
    const f = fixture();
    f.scanState.mockResolvedValue({ ...state, enabledAtMs: scanTime + 1000 });
    await f.scan();
    expect(f.mentions.listIssueCommentsSince).not.toHaveBeenCalled();
    expect(f.decide).not.toHaveBeenCalled();
  });

  it.each([
    { state: 'closed' },
    { draft: true },
    { headIsFork: true },
    { authorLogin: 'untrusted' },
  ] as const)(
    'consumes newly ineligible pulls %j after rechecking them',
    async (patch) => {
      const f = fixture();
      jest.mocked(f.github.getPull).mockResolvedValue({ ...pull, ...patch });
      await f.scan();
      expect(f.github.getPull).toHaveBeenCalledWith(
        repo,
        head.prNumber,
        expect.any(AbortSignal),
      );
      expect(f.baseConfig).toHaveBeenCalledWith(repo, pull.baseSha);
      expect(f.decide).toHaveBeenCalledWith(
        expect.objectContaining({
          candidates: [
            { commentId: 2, disposition: 'ineligible', createdAtMs: floor },
          ],
        }),
      );
    },
  );

  it('defers a changed head without checkpointing', async () => {
    const f = fixture();
    jest
      .mocked(f.github.getPull)
      .mockResolvedValue({ ...pull, headSha: 'c'.repeat(40) });
    await f.scan();
    expect(f.decide).not.toHaveBeenCalled();
  });

  it('submits all authorized comments in one decision and leaves busy or coalesced reactions to the accepted result', async () => {
    const f = fixture();
    f.mentions.listIssueCommentsSince.mockResolvedValue(
      page([comment(3), comment()]),
    );
    await f.scan();
    expect(f.decide).toHaveBeenCalledTimes(1);
    expect(f.decide).toHaveBeenCalledWith(
      expect.objectContaining({
        candidates: expect.arrayContaining([
          expect.objectContaining({ commentId: 2 }),
          expect.objectContaining({ commentId: 3 }),
        ]),
      }),
    );
    expect(f.mentions.addEyesReaction).not.toHaveBeenCalled();
  });

  it.each([
    'dry-run',
    'global pause',
    'repository pause',
    'opt-out',
    'persisted dry-run',
  ])('does not react after acceptance under %s', async (gate) => {
    const f = fixture();
    f.decide.mockResolvedValue({
      ...accepted,
      attempt: { ...accepted.attempt, dryRun: gate === 'persisted dry-run' },
    });
    f.getSettings
      .mockResolvedValueOnce(settings)
      .mockResolvedValueOnce(settings)
      .mockResolvedValueOnce({
        ...settings,
        mentionReviewsEnabled: gate !== 'opt-out',
        globalPublicationPaused: gate === 'global pause',
        repositories: [
          {
            ...settings.repositories[0],
            dryRun: gate === 'dry-run',
            publicationPaused: gate === 'repository pause',
          },
        ],
      });
    await f.scan();
    expect(f.decide).toHaveBeenCalledTimes(1);
    expect(f.mentions.addEyesReaction).not.toHaveBeenCalled();
  });

  it('uses the existing host publication guard for the accepted target', async () => {
    const f = fixture();
    f.decide.mockResolvedValue(accepted);
    f.mayPublish.mockResolvedValue(false);
    await f.scan();
    expect(f.mayPublish).toHaveBeenCalledWith({
      repo,
      number: head.prNumber,
      headSha,
    });
    expect(f.mentions.addEyesReaction).not.toHaveBeenCalled();
  });

  it('attempts an eyes reaction once after commit and skips it on replay after failure', async () => {
    const f = fixture();
    f.decide.mockResolvedValueOnce(accepted);
    f.mentions.addEyesReaction.mockRejectedValueOnce(
      new Error('@bot[bot] review secret'),
    );
    await f.scan();
    expect(f.decide.mock.invocationCallOrder[0]).toBeLessThan(
      f.mentions.addEyesReaction.mock.invocationCallOrder[0],
    );
    expect(f.decide).toHaveBeenCalledTimes(1);
    f.received.mockResolvedValue(new Set([2]));
    await f.scan();
    expect(f.decide).toHaveBeenLastCalledWith(
      expect.objectContaining({ candidates: [] }),
    );
    expect(f.mentions.addEyesReaction).toHaveBeenCalledTimes(1);
    expect(f.warn.mock.calls).toEqual([['Review mention reaction failed']]);
  });

  it.each(['abort', 'deadline'])(
    'waits for the in-flight GitHub request to reject on %s',
    async (stop) => {
      jest.useFakeTimers();
      const f = fixture();
      const requestRejected = jest.fn();
      const scanFinished = jest.fn();
      const unhandledRejection = jest.fn();
      f.mentions.listIssueCommentsSince.mockImplementation(
        (_repo, _number, _since, _page, signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener(
              'abort',
              () => {
                // Simulate asynchronous cleanup before the request rejects.
                setTimeout(() => {
                  requestRejected();
                  reject(signal.reason);
                }, 1);
              },
              { once: true },
            );
          }),
      );
      const controller = new AbortController();
      process.on('unhandledRejection', unhandledRejection);
      try {
        const scanning = f.scan(controller.signal).then(scanFinished);
        await jest.advanceTimersByTimeAsync(0);
        const signal = f.mentions.listIssueCommentsSince.mock.calls[0][4];
        expect(signal.aborted).toBe(false);
        if (stop === 'deadline') await jest.advanceTimersByTimeAsync(30_000);
        else {
          controller.abort();
          await jest.advanceTimersByTimeAsync(0);
        }
        expect(signal.aborted).toBe(true);
        expect(requestRejected).not.toHaveBeenCalled();
        expect(scanFinished).not.toHaveBeenCalled();

        await jest.advanceTimersByTimeAsync(1);
        await scanning;
        jest.useRealTimers();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(requestRejected).toHaveBeenCalledTimes(1);
        expect(scanFinished).toHaveBeenCalledTimes(1);
        expect(unhandledRejection).not.toHaveBeenCalled();
        expect(f.received).not.toHaveBeenCalled();
        expect(f.decide).not.toHaveBeenCalled();
        expect(f.warn).not.toHaveBeenCalled();
      } finally {
        process.off('unhandledRejection', unhandledRejection);
      }
    },
  );
});
