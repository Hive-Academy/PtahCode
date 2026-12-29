import { ReviewRepositoryUnavailableError } from './context-stage.runner';
import { ContextStageRunner } from './context-stage.runner';
import {
  ReviewGitBaselineMissingError,
  ReviewGitTimeoutError,
  ReviewWorktreeService,
} from '../context/review-worktree.service';
import { ReviewContextService } from '../context/review-context.service';
import { ReviewDependenciesService } from '../context/review-dependencies.service';
import { ReviewChecksService } from '../context/review-checks.service';
import { IncrementalScopeService } from '../context/incremental-scope.service';
import type { IReviewRepository } from '../persistence/review-repository.interface';
import type { IGitHubReviewPort } from '@ptah-extension/review-contracts';
import type { ReviewQueueClaim } from '../review-queue.service';

const claim: ReviewQueueClaim = {
  repo: { owner: 'Hive-Academy', name: 'PtahCode' },
  prNumber: 1,
  headSha: 'a'.repeat(40),
  attemptId: 'attempt-1',
  trigger: 'poll',
  queuedAt: '2026-11-03T00:00:00Z',
  lease: { owner: 'worker', expiresAt: '2026-11-03T01:00:00Z' },
};
const readRepository = Object.create(null) as IReviewRepository;
readRepository.getLastReviewedHead = jest.fn().mockResolvedValue(null);
readRepository.getOpenFailures = jest.fn().mockResolvedValue([]);

describe('ContextStageRunner repository resolution', () => {
  it('feeds new-commit paths and old open failures into incremental evidence', async () => {
    const github = Object.create(null) as IGitHubReviewPort;
    github.getDiff = jest.fn().mockResolvedValue({
      baseSha: 'b'.repeat(40),
      patch: 'full PR patch',
      truncated: false,
    });
    const worktree = Object.create(
      ReviewWorktreeService.prototype,
    ) as ReviewWorktreeService;
    jest.spyOn(worktree, 'create').mockResolvedValue({
      root: '/attempt',
      src: '/attempt/src',
      out: '/attempt/out',
      meta: '/attempt/meta',
    });
    jest.spyOn(worktree, 'snapshot').mockResolvedValue({
      headSha: claim.headSha,
      checksum: 'checksum',
      files: [],
    });
    const context = Object.create(
      ReviewContextService.prototype,
    ) as ReviewContextService;
    jest.spyOn(context, 'diffSince').mockResolvedValue({
      patch: 'incremental patch',
      changedPaths: ['src/new.ts'],
    });
    jest.spyOn(context, 'build').mockResolvedValue({
      changedPaths: ['src/new.ts'],
      changedLockfiles: [],
      dependentPaths: ['src/caller.ts'],
      callers: [
        {
          symbol: 'changedApi',
          path: 'src/caller.ts',
          line: 4,
          outsideDiff: true,
        },
      ],
      truncatedSymbols: [],
    });
    const dependencies = Object.create(
      ReviewDependenciesService.prototype,
    ) as ReviewDependenciesService;
    jest.spyOn(dependencies, 'prepare').mockResolvedValue({
      status: 'available',
      reason: null,
      source: 'test',
      lockfileSha256: null,
      scriptsDisabled: true,
      invocation: null,
    });
    const checks = Object.create(
      ReviewChecksService.prototype,
    ) as ReviewChecksService;
    jest.spyOn(checks, 'run').mockResolvedValue([]);
    const repository = Object.create(null) as IReviewRepository;
    repository.getLastReviewedHead = jest
      .fn()
      .mockResolvedValue('c'.repeat(40));
    repository.getOpenFailures = jest
      .fn()
      .mockResolvedValue([{ id: 'root-1', path: 'src/old.ts' }]);
    const runner = new ContextStageRunner(
      github,
      {
        resolve: async () => ({ repoRoot: '/repo', attemptsRoot: '/attempts' }),
        settings: async () => null,
        baseConfig: async () => ({ version: 1 }),
      },
      worktree,
      context,
      dependencies,
      checks,
      repository,
      new IncrementalScopeService(),
    );
    const result = await runner.run(claim);
    expect(context.diffSince).toHaveBeenCalledWith(
      claim.repo,
      '/attempt/src',
      'c'.repeat(40),
      claim.headSha,
      expect.any(AbortSignal),
    );
    expect(result.promptInput.diff).toBe('incremental patch');
    expect(
      JSON.parse(result.promptInput.deterministicEvidence).incrementalScope,
    ).toMatchObject({
      changedPaths: ['src/new.ts'],
      dependentPaths: ['src/caller.ts'],
      recheckFailureIds: ['root-1'],
      reviewPaths: ['src/new.ts', 'src/caller.ts', 'src/old.ts'],
      publishNewVerifiedRootsOnly: true,
    });
  });
  it('passes exported symbols and bounded changed-file checks into deterministic context', async () => {
    const github = Object.create(null) as IGitHubReviewPort;
    github.getDiff = jest.fn().mockResolvedValue({
      baseSha: 'b'.repeat(40),
      patch:
        'diff --git a/libs/backend/sample/src/a.ts b/libs/backend/sample/src/a.ts\n+export function changedApi() {}',
      truncated: false,
    });
    const worktree = Object.create(
      ReviewWorktreeService.prototype,
    ) as ReviewWorktreeService;
    jest.spyOn(worktree, 'create').mockResolvedValue({
      root: '/attempt',
      src: '/attempt/src',
      out: '/attempt/out',
      meta: '/attempt/meta',
    });
    jest.spyOn(worktree, 'snapshot').mockResolvedValue({
      headSha: claim.headSha,
      checksum: 'checksum',
      files: [],
    });
    const context = Object.create(
      ReviewContextService.prototype,
    ) as ReviewContextService;
    const build = jest.spyOn(context, 'build').mockResolvedValue({
      changedPaths: ['libs/backend/sample/src/a.ts'],
      changedLockfiles: [],
      dependentPaths: ['libs/backend/other/src/b.ts'],
      callers: [
        {
          symbol: 'changedApi',
          path: 'libs/backend/other/src/b.ts',
          line: 4,
          outsideDiff: true,
        },
      ],
      truncatedSymbols: [],
    });
    const dependencies = Object.create(
      ReviewDependenciesService.prototype,
    ) as ReviewDependenciesService;
    jest.spyOn(dependencies, 'prepare').mockResolvedValue({
      status: 'available',
      reason: null,
      source: 'test',
      lockfileSha256: null,
      scriptsDisabled: true,
      invocation: null,
    });
    const checks = Object.create(
      ReviewChecksService.prototype,
    ) as ReviewChecksService;
    const runChecks = jest.spyOn(checks, 'run').mockResolvedValue([]);
    const baseConfig = jest.fn().mockResolvedValue({
      version: 1,
      pathInstructions: [{ glob: 'src/**', instruction: 'Check callers' }],
    });
    const runner = new ContextStageRunner(
      github,
      {
        resolve: async () => ({ repoRoot: '/repo', attemptsRoot: '/attempts' }),
        settings: async () => null,
        baseConfig,
      },
      worktree,
      context,
      dependencies,
      checks,
      readRepository,
      new IncrementalScopeService(),
    );
    const result = await runner.run(claim);
    expect(build).toHaveBeenCalledWith(
      claim.repo,
      '/attempt/src',
      ['libs/backend/sample/src/a.ts'],
      ['changedApi'],
      expect.any(AbortSignal),
    );
    expect(runChecks.mock.calls[0]?.[2]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'eslint',
          args: expect.arrayContaining(['libs/backend/sample/src/a.ts']),
        }),
        expect.objectContaining({
          name: 'degradation-audit',
          args: expect.arrayContaining([
            '--changed-files',
            'libs/backend/sample/src/a.ts',
          ]),
        }),
      ]),
    );
    expect(result.promptInput.fileContent).toContain(
      'libs/backend/other/src/b.ts',
    );
    expect(result.promptInput.repositoryRules).toContain('Check callers');
    expect(baseConfig).toHaveBeenCalledWith(claim.repo, 'b'.repeat(40));
    baseConfig.mockResolvedValue({
      version: 1,
      checks: { eslint: false, degradationAudit: true },
    });
    await runner.run(claim);
    expect(runChecks.mock.calls[1]?.[2]).toEqual([
      expect.objectContaining({ name: 'degradation-audit' }),
    ]);
  });
  it('excludes workflow artifacts from the diff, the changed paths and the prompt input', async () => {
    const patch = [
      'diff --git a/.ptah/specs/TASK_1/task.md b/.ptah/specs/TASK_1/task.md',
      'index 111..222 100644',
      '--- a/.ptah/specs/TASK_1/task.md',
      '+++ b/.ptah/specs/TASK_1/task.md',
      '@@ -1 +1 @@',
      '+workflow notes',
      'diff --git a/libs/backend/sample/src/a.ts b/libs/backend/sample/src/a.ts',
      'index 333..444 100644',
      '--- a/libs/backend/sample/src/a.ts',
      '+++ b/libs/backend/sample/src/a.ts',
      '@@ -1 +1 @@',
      '+export function changedApi() {}',
    ].join('\n');
    const { runner, build } = setup(patch);
    build.mockResolvedValue({
      changedPaths: ['libs/backend/sample/src/a.ts'],
      changedLockfiles: [],
      dependentPaths: [
        '.ptah/specs/TASK_1/helper.ts',
        'libs/backend/other/src/b.ts',
      ],
      callers: [
        {
          symbol: 'changedApi',
          path: '.ptah/specs/TASK_1/helper.ts',
          line: 2,
          outsideDiff: true,
        },
        {
          symbol: 'changedApi',
          path: 'libs/backend/other/src/b.ts',
          line: 4,
          outsideDiff: true,
        },
      ],
      truncatedSymbols: [],
    });
    const result = await runner.run(claim);
    expect(build).toHaveBeenCalledWith(
      claim.repo,
      '/attempt/src',
      ['libs/backend/sample/src/a.ts'],
      ['changedApi'],
      expect.any(AbortSignal),
    );
    expect(result.promptInput.diff).not.toContain('.ptah/specs');
    expect(result.promptInput.diff).toContain(
      'diff --git a/libs/backend/sample/src/a.ts b/libs/backend/sample/src/a.ts',
    );
    expect(result.promptInput.fileContent).not.toContain('.ptah/specs');
    expect(result.promptInput.fileContent).toContain(
      'libs/backend/other/src/b.ts',
    );
    expect(
      JSON.parse(result.promptInput.deterministicEvidence).incrementalScope
        .dependentPaths,
    ).toEqual(['libs/backend/other/src/b.ts']);
    expect(result.coverage).toContain('excluded:workflow-artifacts (1 file)');
    expect(result.skipped).toBeUndefined();
  });

  it('skips a diff that is only excluded workflow artifacts before context, dependencies and checks', async () => {
    const patch =
      'diff --git a/.ptah/specs/TASK_1/task.md b/.ptah/specs/TASK_1/task.md\n+notes';
    const { runner, build, prepare, runChecks } = setup(patch);
    const result = await runner.run(claim);
    expect(result.skipped).toBe('docs-only');
    expect(result.coverage).toEqual(
      expect.arrayContaining([
        'diff-complete',
        'excluded:workflow-artifacts (1 file)',
        'skipped:docs-only',
      ]),
    );
    expect(build).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    expect(runChecks).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'handles an all-excluded incremental diff with open findings: %s',
    async (hasOpenFinding) => {
      const { runner, context, build, prepare, runChecks } = setup(
        'diff --git a/src/old.ts b/src/old.ts\n+code',
      );
      jest
        .spyOn(readRepository, 'getLastReviewedHead')
        .mockResolvedValueOnce('c'.repeat(40));
      jest
        .mocked(readRepository.getOpenFailures)
        .mockResolvedValueOnce(
          hasOpenFinding ? [{ id: 'root-1', path: 'src/old.ts' }] : [],
        );
      jest.spyOn(context, 'diffSince').mockResolvedValue({
        patch:
          'diff --git a/.ptah/specs/TASK_1/task.md b/.ptah/specs/TASK_1/task.md\n+notes',
        changedPaths: ['.ptah/specs/TASK_1/task.md'],
      });

      const result = await runner.run(claim);
      expect(result.promptInput.diff).toBe('');
      expect(result.coverage).toContain('excluded:workflow-artifacts (1 file)');
      if (hasOpenFinding) {
        expect(result.skipped).toBeUndefined();
        expect(result.coverage).not.toContain('skipped:docs-only');
        expect(build).toHaveBeenCalledWith(
          claim.repo,
          '/attempt/src',
          [],
          [],
          expect.any(AbortSignal),
        );
        expect(
          JSON.parse(result.promptInput.deterministicEvidence).incrementalScope,
        ).toMatchObject({ recheckFailureIds: ['root-1'] });
        expect(prepare).toHaveBeenCalled();
        expect(runChecks).toHaveBeenCalled();
      } else {
        expect(result.skipped).toBe('docs-only');
        expect(result.coverage).toContain('skipped:docs-only');
        expect(build).not.toHaveBeenCalled();
        expect(prepare).not.toHaveBeenCalled();
        expect(runChecks).not.toHaveBeenCalled();
      }
    },
  );

  it('reviews workflow artifacts when the exclusion list is configured empty', async () => {
    const patch =
      'diff --git a/.ptah/specs/TASK_1/task.md b/.ptah/specs/TASK_1/task.md\n+notes';
    const { runner, build } = setup(patch, {
      version: 1,
      workflowArtifactExcludes: [],
    });
    const result = await runner.run(claim);
    expect(result.skipped).toBeUndefined();
    expect(build).toHaveBeenCalledWith(
      claim.repo,
      '/attempt/src',
      ['.ptah/specs/TASK_1/task.md'],
      [],
      expect.any(AbortSignal),
    );
    expect(result.promptInput.diff).toContain('.ptah/specs');
    expect(
      result.coverage.some((entry) =>
        entry.startsWith('excluded:workflow-artifacts'),
      ),
    ).toBe(false);
  });

  it('does not skip a truncated diff whose visible paths are all excluded', async () => {
    const patch =
      'diff --git a/.ptah/specs/TASK_1/task.md b/.ptah/specs/TASK_1/task.md\n+notes';
    const { runner } = setup(patch, { version: 1 }, true);
    const result = await runner.run(claim);
    expect(result.skipped).toBeUndefined();
    expect(result.coverage).toContain('diff-truncated');
    expect(result.coverage).not.toContain('skipped:docs-only');
  });

  it('keeps source changes with an overbroad configured glob', async () => {
    const patch = 'diff --git a/src/a.ts b/src/a.ts\n+code';
    const { runner, build } = setup(patch, {
      version: 1,
      workflowArtifactExcludes: ['**'],
    });
    const result = await runner.run(claim);
    expect(result.skipped).toBeUndefined();
    expect(result.promptInput.diff).toBe(patch);
    expect(build).toHaveBeenCalledWith(
      claim.repo,
      '/attempt/src',
      ['src/a.ts'],
      [],
      expect.any(AbortSignal),
    );
  });

  it('does not skip source renamed into a workflow directory', async () => {
    const patch =
      'diff --git a/src/a.ts b/.ptah/specs/a.ts\nrename from src/a.ts';
    const { runner } = setup(patch);
    const result = await runner.run(claim);
    expect(result.skipped).toBeUndefined();
    expect(result.promptInput.diff).toBe(patch);
  });

  it('does not skip when an unrecognized header follows workflow artifacts', async () => {
    const patch =
      'diff --git a/.ptah/specs/task.md b/.ptah/specs/task.md\n+notes\n' +
      'diff --git "a/src/quoted.ts" "b/src/quoted.ts"\n+code';
    const { runner } = setup(patch);
    expect((await runner.run(claim)).skipped).toBeUndefined();
  });

  it('filters the complete incremental diff when the full diff is truncated', async () => {
    const { runner, context, build } = setup(
      'full patch',
      { version: 1 },
      true,
    );
    const repository = jest
      .spyOn(readRepository, 'getLastReviewedHead')
      .mockResolvedValue('c'.repeat(40));
    jest.spyOn(context, 'diffSince').mockResolvedValue({
      patch:
        'diff --git a/.ptah/analysis/a.md b/.ptah/analysis/a.md\n+notes\n' +
        'diff --git a/src/a.ts b/src/a.ts\n+code',
      changedPaths: ['.ptah/analysis/a.md', 'src/a.ts'],
    });
    try {
      const result = await runner.run(claim);
      expect(result.promptInput.diff).not.toContain('.ptah/analysis');
      expect(result.promptInput.diff).toContain('+code');
      expect(result.coverage).toContain('diff-complete');
      expect(result.skipped).toBeUndefined();
      expect(build).toHaveBeenCalledWith(
        claim.repo,
        '/attempt/src',
        ['src/a.ts'],
        [],
        expect.any(AbortSignal),
      );
    } finally {
      repository.mockResolvedValue(null);
    }
  });

  function setup(
    patch: string,
    config: unknown = { version: 1 },
    truncated = false,
  ) {
    const github = Object.create(null) as IGitHubReviewPort;
    github.getDiff = jest
      .fn()
      .mockResolvedValue({ baseSha: 'b'.repeat(40), patch, truncated });
    const worktree = Object.create(
      ReviewWorktreeService.prototype,
    ) as ReviewWorktreeService;
    jest.spyOn(worktree, 'create').mockResolvedValue({
      root: '/attempt',
      src: '/attempt/src',
      out: '/attempt/out',
      meta: '/attempt/meta',
    });
    jest.spyOn(worktree, 'snapshot').mockResolvedValue({
      headSha: claim.headSha,
      checksum: 'checksum',
      files: [],
    });
    const context = Object.create(
      ReviewContextService.prototype,
    ) as ReviewContextService;
    const build = jest.spyOn(context, 'build').mockResolvedValue({
      changedPaths: [],
      changedLockfiles: [],
      dependentPaths: [],
      callers: [],
      truncatedSymbols: [],
    });
    const dependencies = Object.create(
      ReviewDependenciesService.prototype,
    ) as ReviewDependenciesService;
    const prepare = jest.spyOn(dependencies, 'prepare').mockResolvedValue({
      status: 'available',
      reason: null,
      source: 'test',
      lockfileSha256: null,
      scriptsDisabled: true,
      invocation: null,
    });
    const checks = Object.create(
      ReviewChecksService.prototype,
    ) as ReviewChecksService;
    const runChecks = jest.spyOn(checks, 'run').mockResolvedValue([]);
    const runner = new ContextStageRunner(
      github,
      {
        resolve: async () => ({ repoRoot: '/repo', attemptsRoot: '/attempts' }),
        settings: async () => null,
        baseConfig: async () => config,
      },
      worktree,
      context,
      dependencies,
      checks,
      readRepository,
      new IncrementalScopeService(),
    );
    return { runner, build, prepare, runChecks, context };
  }

  describe('full diff unavailable', () => {
    const tooLarge = Object.assign(
      new Error("Diff exceeds GitHub's 20,000-line limit"),
      { code: 'diff-too-large' },
    );
    function setup(previousHead: string | null) {
      const github = Object.create(null) as IGitHubReviewPort;
      github.getDiff = jest.fn().mockRejectedValue(tooLarge);
      github.getPull = jest.fn().mockResolvedValue({
        number: 1,
        headSha: claim.headSha,
        baseSha: 'b'.repeat(40),
      });
      const worktree = Object.create(
        ReviewWorktreeService.prototype,
      ) as ReviewWorktreeService;
      jest.spyOn(worktree, 'create').mockResolvedValue({
        root: '/attempt',
        src: '/attempt/src',
        out: '/attempt/out',
        meta: '/attempt/meta',
      });
      jest.spyOn(worktree, 'snapshot').mockResolvedValue({
        headSha: claim.headSha,
        checksum: 'checksum',
        files: [],
      });
      const context = Object.create(
        ReviewContextService.prototype,
      ) as ReviewContextService;
      jest.spyOn(context, 'diffSince').mockResolvedValue({
        patch: 'incremental patch',
        changedPaths: ['src/new.ts'],
      });
      jest.spyOn(context, 'build').mockResolvedValue({
        changedPaths: ['src/new.ts'],
        changedLockfiles: [],
        dependentPaths: [],
        callers: [],
        truncatedSymbols: [],
      });
      const dependencies = Object.create(
        ReviewDependenciesService.prototype,
      ) as ReviewDependenciesService;
      jest.spyOn(dependencies, 'prepare').mockResolvedValue({
        status: 'available',
        reason: null,
        source: 'test',
        lockfileSha256: null,
        scriptsDisabled: true,
        invocation: null,
      });
      const checks = Object.create(
        ReviewChecksService.prototype,
      ) as ReviewChecksService;
      jest.spyOn(checks, 'run').mockResolvedValue([]);
      const repository = Object.create(null) as IReviewRepository;
      repository.getLastReviewedHead = jest
        .fn()
        .mockResolvedValue(previousHead);
      repository.getOpenFailures = jest.fn().mockResolvedValue([]);
      const baseConfig = jest.fn().mockResolvedValue({ version: 1 });
      const runner = new ContextStageRunner(
        github,
        {
          resolve: async () => ({
            repoRoot: '/repo',
            attemptsRoot: '/attempts',
          }),
          settings: async () => null,
          baseConfig,
        },
        worktree,
        context,
        dependencies,
        checks,
        repository,
        new IncrementalScopeService(),
      );
      return { runner, github, baseConfig, context };
    }

    it('reviews the incremental diff with the pull request base when a prior head exists', async () => {
      const { runner, github, baseConfig } = setup('c'.repeat(40));
      const result = await runner.run(claim);
      expect(github.getDiff).toHaveBeenCalledWith(
        claim.repo,
        claim.prNumber,
        claim.headSha,
        expect.any(AbortSignal),
      );
      expect(github.getPull).toHaveBeenCalledWith(
        claim.repo,
        claim.prNumber,
        expect.any(AbortSignal),
      );
      expect(baseConfig).toHaveBeenCalledWith(claim.repo, 'b'.repeat(40));
      expect(result).toMatchObject({
        baseSha: 'b'.repeat(40),
        promptInput: { diff: 'incremental patch' },
      });
      expect(result.coverage.slice(0, 2)).toEqual([
        'diff-complete',
        'diff-full-unavailable',
      ]);
    });

    it('keeps the diff-too-large failure without a prior head', async () => {
      const { runner, github } = setup(null);
      await expect(runner.run(claim)).rejects.toMatchObject({
        code: 'diff-too-large',
      });
      expect(github.getPull).not.toHaveBeenCalled();
    });

    it('keeps the diff-too-large failure when the prior head is gone', async () => {
      const { runner, context } = setup('c'.repeat(40));
      jest
        .spyOn(context, 'diffSince')
        .mockRejectedValue(new ReviewGitBaselineMissingError());
      await expect(runner.run(claim)).rejects.toBe(tooLarge);
    });

    it('keeps a transient git failure retryable when the full diff is unavailable', async () => {
      const { runner, context } = setup('c'.repeat(40));
      const transient = new Error('Incremental diff unavailable');
      jest.spyOn(context, 'diffSince').mockRejectedValue(transient);
      await expect(runner.run(claim)).rejects.toBe(transient);
    });

    it('keeps a git timeout retryable when the full diff is unavailable', async () => {
      const { runner, context } = setup('c'.repeat(40));
      jest
        .spyOn(context, 'diffSince')
        .mockRejectedValue(new ReviewGitTimeoutError());
      await expect(runner.run(claim)).rejects.toBeInstanceOf(
        ReviewGitTimeoutError,
      );
    });
  });
  it('rejects an expired attempt before repository work starts', async () => {
    const resolve = jest.fn();
    const worktree = Object.create(
      ReviewWorktreeService.prototype,
    ) as ReviewWorktreeService;
    const create = jest.spyOn(worktree, 'create');
    const runner = new ContextStageRunner(
      Object.create(null) as IGitHubReviewPort,
      { resolve, settings: async () => null, baseConfig: async () => null },
      worktree,
      Object.create(ReviewContextService.prototype) as ReviewContextService,
      Object.create(
        ReviewDependenciesService.prototype,
      ) as ReviewDependenciesService,
      Object.create(ReviewChecksService.prototype) as ReviewChecksService,
      readRepository,
      new IncrementalScopeService(),
    );
    await expect(runner.run(claim, Date.now() - 1)).rejects.toThrow('deadline');
    expect(resolve).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
  it('rejects an unconfigured repository before touching a worktree or GitHub', async () => {
    const github = Object.create(null) as IGitHubReviewPort;
    github.getDiff = jest.fn();
    const worktree = Object.create(
      ReviewWorktreeService.prototype,
    ) as ReviewWorktreeService;
    const create = jest.spyOn(worktree, 'create');
    const runner = new ContextStageRunner(
      github,
      {
        resolve: async () => {
          throw new ReviewRepositoryUnavailableError();
        },
        settings: async () => null,
        baseConfig: async () => null,
      },
      worktree,
      Object.create(ReviewContextService.prototype) as ReviewContextService,
      Object.create(
        ReviewDependenciesService.prototype,
      ) as ReviewDependenciesService,
      Object.create(ReviewChecksService.prototype) as ReviewChecksService,
      readRepository,
      new IncrementalScopeService(),
    );

    await expect(runner.run(claim)).rejects.toBeInstanceOf(
      ReviewRepositoryUnavailableError,
    );
    expect(create).not.toHaveBeenCalled();
    expect(github.getDiff).not.toHaveBeenCalled();
  });
});
