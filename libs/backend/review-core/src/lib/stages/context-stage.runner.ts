import { inject, injectable } from 'tsyringe';
import {
  RepoIdentitySchema,
  RepoReviewConfigV1Schema,
  type GitHubDiff,
  type IGitHubReviewPort,
  type RepoIdentity,
} from '@ptah-extension/review-contracts';
import { REVIEW_CORE_TOKENS } from '../../di/tokens';
import {
  ReviewGitBaselineMissingError,
  ReviewWorktreeService,
} from '../context/review-worktree.service';
import { ReviewContextService } from '../context/review-context.service';
import { IncrementalScopeService } from '../context/incremental-scope.service';
import type { IncrementalScope } from '../context/incremental-scope.service';
import {
  filterDiffByExcludedPaths,
  createPathGlobMatcher,
  partitionWorkflowArtifactPaths,
} from '../context/workflow-artifact-filter';
import type { IReviewRepository } from '../persistence/review-repository.interface';
import { ReviewDependenciesService } from '../context/review-dependencies.service';
import { ReviewChecksService } from '../context/review-checks.service';
import type { ReviewCheckDefinition } from '../context/review-checks.service';
import type { ReviewQueueClaim } from '../review-queue.service';
import type { ReviewPromptInput } from '../lanes/prompts/prompt-fence';
import { isAbsolute } from 'node:path';
import { z } from 'zod';

const ReviewRootsSchema = z
  .object({
    repoRoot: z.string().min(1).refine(isAbsolute),
    attemptsRoot: z.string().min(1).refine(isAbsolute),
  })
  .strict();
export type ReviewRoots = z.infer<typeof ReviewRootsSchema>;

export class ReviewRepositoryUnavailableError extends Error {
  constructor(repo?: RepoIdentity) {
    super(
      repo
        ? `No local checkout of ${repo.owner}/${repo.name} is open in Ptah. Add its folder as a workspace.`
        : 'Review repository is not configured',
    );
  }
}

export interface ReviewStageEnvironment {
  resolve(repo: RepoIdentity): Promise<ReviewRoots>;
  settings(): Promise<unknown>;
  baseConfig(repo: RepoIdentity, baseSha?: string): Promise<unknown | null>;
  pullText?(prNumber: number): Promise<{ title?: string; body?: string }>;
  redactionSecrets?(): Promise<string[]>;
  /**
   * The open checkout of the repository. It does not examine the review settings, so a repository that is
   * disabled or removed from the settings still resolves. Only for read navigation: a review run uses resolve().
   */
  checkoutRoot?(repo: RepoIdentity): Promise<string>;
}
export async function resolveReviewRoots(
  environment: ReviewStageEnvironment,
  repo: RepoIdentity,
): Promise<ReviewRoots> {
  const identity = RepoIdentitySchema.safeParse(repo);
  if (!identity.success) throw new ReviewRepositoryUnavailableError();
  const roots = await environment.resolve(identity.data);
  return ReviewRootsSchema.parse(roots);
}
export interface ContextStageResult {
  attemptRoot: string;
  baseSha?: string;
  promptInput: ReviewPromptInput;
  coverage: string[];
  incrementalScope?: IncrementalScope;
  /** Set when every changed path is an excluded workflow artifact; no lens runs. */
  skipped?: 'docs-only';
}

function changedExports(patch: string): string[] {
  const names = new Set<string>();
  for (const line of patch.split('\n')) {
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    const match =
      /^\+\s*export\s+(?:(?:default|declare|async|abstract)\s+)*(?:class|function|interface|type|const|let|enum)\s+([A-Za-z_$][\w$]*)\b/.exec(
        line,
      );
    if (match) names.add(match[1]);
    if (names.size >= 20) break;
  }
  return [...names];
}

function defaultChecks(
  changedPaths: readonly string[],
  enabled: { eslint: boolean; degradationAudit: boolean },
): ReviewCheckDefinition[] {
  const source = changedPaths
    .filter((path) =>
      /^(?:apps|libs)\/[^/]+(?:\/[^/]+)*\/src\/.*\.(?:ts|tsx|js|jsx)$/.test(
        path,
      ),
    )
    .slice(0, 80);
  const checks: ReviewCheckDefinition[] = [];
  if (source.length && enabled.eslint)
    checks.push({
      name: 'eslint',
      command: 'node',
      args: ['node_modules/eslint/bin/eslint.js', ...source],
      timeoutMs: 120_000,
      needsDependencies: true,
      scope: source,
    });
  const audited = source.filter(
    (path) => path.endsWith('.ts') && !/\.(?:spec|test)\.ts$/.test(path),
  );
  if (audited.length && enabled.degradationAudit)
    checks.push({
      name: 'degradation-audit',
      command: 'node',
      args: [
        'node_modules/ts-node/dist/bin.js',
        '--transpile-only',
        'tools/degradation-audit/check-degradation.ts',
        '--changed-files',
        ...audited,
      ],
      timeoutMs: 120_000,
      needsDependencies: true,
      scope: audited,
    });
  return checks;
}

@injectable()
export class ContextStageRunner {
  constructor(
    @inject(REVIEW_CORE_TOKENS.GITHUB)
    private readonly github: IGitHubReviewPort,
    @inject(REVIEW_CORE_TOKENS.ENVIRONMENT)
    private readonly environment: ReviewStageEnvironment,
    @inject(ReviewWorktreeService)
    private readonly worktree: ReviewWorktreeService,
    @inject(ReviewContextService)
    private readonly context: ReviewContextService,
    @inject(ReviewDependenciesService)
    private readonly dependencies: ReviewDependenciesService,
    @inject(ReviewChecksService) private readonly checks: ReviewChecksService,
    @inject(REVIEW_CORE_TOKENS.REVIEW_REPOSITORY)
    private readonly repository: IReviewRepository,
    @inject(IncrementalScopeService)
    private readonly incremental: IncrementalScopeService,
  ) {}

  async run(
    claim: ReviewQueueClaim,
    deadlineMs = Date.now() + 30 * 60_000,
    signal?: AbortSignal,
  ): Promise<ContextStageResult> {
    const remainingMs = Math.max(1, deadlineMs - Date.now());
    const workSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(remainingMs)])
      : AbortSignal.timeout(remainingMs);
    const check = (): void => {
      if (workSignal.aborted) throw new Error('Review context aborted');
      if (Date.now() >= deadlineMs)
        throw new Error('Review context deadline reached');
    };
    check();
    const roots = await resolveReviewRoots(this.environment, claim.repo);
    check();
    const paths = await this.worktree.create(
      claim.repo,
      roots.repoRoot,
      roots.attemptsRoot,
      claim.attemptId,
      claim.headSha,
      claim.prNumber,
      workSignal,
    );
    check();
    const previousHead = await this.repository.getLastReviewedHead(
      claim.repo,
      claim.prNumber,
    );
    check();
    const { diff, tooLarge } = await this.fullDiff(
      claim,
      previousHead,
      workSignal,
    );
    check();
    const baseSha = diff
      ? diff.baseSha
      : await this.pullBase(claim, workSignal);
    check();
    const config = RepoReviewConfigV1Schema.parse(
      (await this.environment.baseConfig(claim.repo, baseSha)) ?? {
        version: 1,
      },
    );
    check();
    const source = await this.worktree.snapshot(
      claim.repo,
      paths.src,
      claim.headSha,
      workSignal,
    );
    check();
    const openFailures = await this.repository.getOpenFailures(
      claim.repo,
      claim.prNumber,
    );
    check();
    const incrementalDiff = previousHead
      ? previousHead === claim.headSha
        ? { patch: '', changedPaths: [] }
        : await this.context
            .diffSince(
              claim.repo,
              paths.src,
              previousHead,
              claim.headSha,
              workSignal,
            )
            .catch((error: unknown) => {
              // Without the full diff, a lost baseline (for example after a force-push) leaves nothing to review:
              // keep the non-retryable diff-too-large failure. Any other git failure stays retryable.
              throw tooLarge !== undefined &&
                !workSignal.aborted &&
                error instanceof ReviewGitBaselineMissingError
                ? tooLarge
                : error;
            })
      : null;
    check();
    const fullPatch = diff?.patch ?? '';
    const rawPatch = incrementalDiff?.patch ?? fullPatch;
    const rawChangedPaths = [
      ...new Set(
        incrementalDiff?.changedPaths ??
          [...fullPatch.matchAll(/^diff --git a\/.+? b\/(.+)$/gm)].map(
            (match) => match[1],
          ),
      ),
    ];
    const { keptPaths: changedPaths, excludedPaths } =
      partitionWorkflowArtifactPaths(
        rawChangedPaths,
        config.workflowArtifactExcludes,
      );
    const reviewPatch = filterDiffByExcludedPaths(
      rawPatch,
      new Set(excludedPaths),
    );
    // A truncated GitHub diff lists only some paths, so an all-excluded visible list does not prove docs-only.
    const truncated = !incrementalDiff && diff?.truncated === true;
    // Unknown (for example quoted) headers must not turn a mixed diff into a skip.
    const headers = rawPatch
      .split('\n')
      .filter((line) => line.startsWith('diff --git '));
    const allHeadersExcluded =
      headers.length > 0 &&
      headers.every((line) => {
        const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
        return (
          header !== null &&
          excludedPaths.includes(header[1]) &&
          excludedPaths.includes(header[2])
        );
      });
    const docsOnly =
      rawChangedPaths.length > 0 &&
      changedPaths.length === 0 &&
      openFailures.length === 0 &&
      !truncated &&
      allHeadersExcluded;
    const coverage = [
      !incrementalDiff && diff?.truncated ? 'diff-truncated' : 'diff-complete',
      ...(diff ? [] : ['diff-full-unavailable']),
      ...(excludedPaths.length
        ? [
            `excluded:workflow-artifacts (${excludedPaths.length} file${excludedPaths.length === 1 ? '' : 's'})`,
          ]
        : []),
      ...(docsOnly ? ['skipped:docs-only'] : []),
    ];
    if (docsOnly) {
      check();
      return {
        attemptRoot: paths.root,
        baseSha,
        skipped: 'docs-only',
        coverage,
        promptInput: {
          headSha: claim.headSha,
          title: '',
          body: '',
          diff: '',
          comments: '',
          fileContent: '[]',
          deterministicEvidence: JSON.stringify({
            excludedPaths,
            docsOnly: true,
          }),
          repositoryRules: '{}',
        },
      };
    }
    check();
    const builtContext = await this.context.build(
      claim.repo,
      paths.src,
      changedPaths,
      changedExports(reviewPatch),
      workSignal,
    );
    // A workflow artifact may reference a changed symbol; it is still not review input.
    const isExcludedPath = createPathGlobMatcher(
      config.workflowArtifactExcludes,
    );
    const callers = builtContext.callers.filter(
      (caller) => !isExcludedPath(caller.path),
    );
    const context =
      callers.length === builtContext.callers.length
        ? builtContext
        : {
            ...builtContext,
            callers,
            dependentPaths: [
              ...new Set(
                callers
                  .filter((caller) => caller.outsideDiff)
                  .map((caller) => caller.path),
              ),
            ],
          };
    check();
    const scope = this.incremental.plan({
      headSha: claim.headSha,
      previousReviewedHeadSha: previousHead,
      newCommitPaths: [...context.changedPaths],
      touchedCallers: context.callers.map(({ path, outsideDiff }) => ({
        path,
        outsideDiff,
      })),
      openFailures,
    });
    check();
    const dependency = await this.dependencies.prepare(
      claim.repo,
      paths.src,
      context.changedLockfiles,
      false,
      workSignal,
    );
    check();
    const checks = await this.checks.run(
      claim.repo,
      paths.src,
      defaultChecks(context.changedPaths, config.checks),
      dependency.status === 'available',
      workSignal,
    );
    check();
    const text = await this.environment.pullText?.(claim.prNumber);
    check();
    return {
      attemptRoot: paths.root,
      baseSha,
      incrementalScope: scope,
      coverage: [
        ...coverage,
        ...(context.truncatedSymbols.length ? ['callers-truncated'] : []),
        `dependencies:${dependency.status}`,
        ...checks.map((check) => `${check.name}:${check.status}`),
      ],
      promptInput: {
        headSha: claim.headSha,
        title: text?.title ?? '',
        body: text?.body ?? '',
        diff: reviewPatch,
        comments: '',
        fileContent: JSON.stringify(context.callers),
        deterministicEvidence: JSON.stringify({
          context,
          checks,
          incrementalScope: scope,
          sourceChecksum: source.checksum,
        }),
        repositoryRules: JSON.stringify({
          include: config.include,
          exclude: config.exclude,
          pathInstructions: config.pathInstructions,
        }),
      },
    };
  }

  /**
   * The full pull request diff, or null when GitHub cannot provide it (`diff-too-large`) and an incremental
   * baseline exists: the review then runs on the local diff since that head, and `tooLarge` keeps the GitHub
   * error for when that local diff fails too. Without a baseline the error stands.
   */
  private async fullDiff(
    claim: ReviewQueueClaim,
    previousHead: string | null,
    signal: AbortSignal,
  ): Promise<{ diff: GitHubDiff | null; tooLarge?: unknown }> {
    try {
      return {
        diff: await this.github.getDiff(
          claim.repo as RepoIdentity,
          claim.prNumber,
          claim.headSha,
          signal,
        ),
      };
    } catch (error: unknown) {
      if (signal.aborted)
        throw new Error('Review context aborted', { cause: error });
      const tooLarge =
        error !== null &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'diff-too-large';
      if (!tooLarge || !previousHead) throw error;
      return { diff: null, tooLarge: error };
    }
  }

  /** The base of the pull request when the full diff, which carries it, is unavailable. */
  private async pullBase(
    claim: ReviewQueueClaim,
    signal: AbortSignal,
  ): Promise<string> {
    const pull = await this.github.getPull(
      claim.repo as RepoIdentity,
      claim.prNumber,
      signal,
    );
    if (pull.headSha !== claim.headSha)
      throw new Error('Pull request head changed');
    return pull.baseSha;
  }
}
