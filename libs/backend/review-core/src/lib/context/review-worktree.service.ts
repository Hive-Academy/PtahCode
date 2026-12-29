import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import type { RepoIdentity } from '@ptah-extension/review-contracts';
import {
  inspectWorktreeNodeModules,
  readManagedWorktrees,
  TOKENS,
  unlinkWorktreeNodeModules,
  withWorktreeMutationLease,
  worktreePathKey,
  type ExecGitResult,
  type Logger,
} from '@ptah-extension/vscode-core';
import {
  type IReviewCommandRunner, type IReviewContextFiles, REVIEW_CONTEXT_TOKENS,
  ReviewRelativePathSchema, ReviewShaSchema,
} from './review-context.ports';
import { REVIEW_CORE_TOKENS } from '../../di/tokens';
import type { IReviewRepository } from '../persistence/review-repository.interface';
import { sanitizeReviewFailureMessage } from '../review-failure-sanitizer';

const AttemptIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const GitTimeoutMs = 60_000;
const WorktreeTimeoutMs = 180_000;
const HeadProbeTimeoutMs = 10_000;
export class ReviewGitTimeoutError extends Error {
  readonly code = 'git-timeout';
  constructor() { super('Git operation timed out'); }
}
/** A command's combined output hit its byte cap. Deterministic for a given head: never retryable. */
export class ReviewGitOutputLimitError extends Error {
  readonly code = 'git-output-limit';
  constructor() { super('Git command output exceeded the size limit'); }
}
export class ReviewGitHeadMissingError extends Error {
  constructor() { super('PR head commit is unavailable after fetch'); }
}
/** The baseline commit of an incremental diff is gone from the repository, for example after a force-push. */
export class ReviewGitBaselineMissingError extends Error {
  constructor() { super('Incremental diff baseline commit is unavailable'); }
}
export class ReviewGitWorktreeError extends Error {
  constructor(stderr: string) { super(`Detached worktree creation failed: ${sanitizeReviewFailureMessage(stderr).slice(0, 180)}`); }
}

export interface ReviewSourceSnapshot { headSha: string; checksum: string; files: readonly string[] }
export interface ReviewAttemptPaths { root: string; src: string; out: string; meta: string }

export function insideRoot(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

@injectable()
export class ReviewWorktreeService {
  constructor(
    @inject(REVIEW_CONTEXT_TOKENS.COMMAND_RUNNER) private readonly commands: IReviewCommandRunner,
    @inject(REVIEW_CONTEXT_TOKENS.FILES) private readonly files: IReviewContextFiles,
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(REVIEW_CORE_TOKENS.REVIEW_REPOSITORY)
    private readonly attempts?: Pick<IReviewRepository, 'getAttempt'>,
  ) {}

  async create(repo: RepoIdentity, repoRoot: string, attemptsRoot: string, attemptId: string, headInput: unknown, prNumber: number, signal?: AbortSignal): Promise<ReviewAttemptPaths> {
    if (signal?.aborted) throw new Error('Review worktree aborted');
    if (!Number.isSafeInteger(prNumber) || prNumber < 1) throw new Error('Invalid PR number');
    const headSha = ReviewShaSchema.parse(headInput).toLowerCase();
    const id = AttemptIdSchema.parse(attemptId);
    const root = resolve(attemptsRoot, id);
    const paths = { root, src: resolve(root, 'src'), out: resolve(root, 'out'), meta: resolve(root, 'meta') };
    if (!insideRoot(attemptsRoot, root) || !insideRoot(root, paths.src)) throw new Error('Attempt path escapes root');
    // In a partial clone, probing a missing commit can lazily fetch the entire history.
    // Fetch the PR head first and treat a hanging probe as a missing head.
    const fetched = await this.commands.run(repo, 'git', ['fetch', '--no-tags', 'origin', `+refs/pull/${prNumber}/head`], repoRoot, WorktreeTimeoutMs, signal);
    if (fetched.timedOut) throw new ReviewGitTimeoutError();
    if (fetched.outputLimitExceeded) throw new ReviewGitOutputLimitError();
    const headRef = `${headSha}^{commit}`;
    const present = await this.commands.run(repo, 'git', ['cat-file', '-e', headRef], repoRoot, HeadProbeTimeoutMs, signal);
    if (present.outputLimitExceeded) throw new ReviewGitOutputLimitError();
    if (present.timedOut || present.exitCode !== 0 || present.unavailable) throw new ReviewGitHeadMissingError();
    return withWorktreeMutationLease(repoRoot, async () => {
      if (await this.files.exists(root)) {
        if (await this.files.exists(paths.src)) {
          await this.removeSource(repo, repoRoot, paths.src, GitTimeoutMs);
        }
        await this.pruneWorktrees(repo, repoRoot);
        await this.files.remove(root);
      }
      await this.files.mkdir(root);
      try {
        const added = await this.commands.run(repo, 'git', ['worktree', 'add', '--detach', paths.src, headSha], repoRoot, WorktreeTimeoutMs, signal);
        if (added.timedOut) throw new ReviewGitTimeoutError();
        if (added.outputLimitExceeded) throw new ReviewGitOutputLimitError();
        if (added.exitCode !== 0 || added.unavailable) throw new ReviewGitWorktreeError(added.stderr);
        const actual = await this.git(repo, paths.src, ['rev-parse', 'HEAD'], false, signal);
        if (actual.trim().toLowerCase() !== headSha) throw new Error('Detached worktree HEAD differs from PR head');
        const detached = await this.git(repo, paths.src, ['symbolic-ref', '-q', 'HEAD'], true, signal);
        if (detached.trim()) throw new Error('Review worktree is attached to a branch');
        await this.files.mkdir(paths.out);
        await this.files.mkdir(paths.meta);
        return paths;
      } catch (error: unknown) {
        // A killed process (real timeout or an output-limit stop) can still be exiting: skip cleanup, same as a timeout.
        if (error instanceof ReviewGitTimeoutError || error instanceof ReviewGitOutputLimitError) throw error;
        await this.cleanupAttempt(repo, repoRoot, paths).catch((cleanupError: unknown) => {
          // degradation-audit: reported — preserve the original Git failure and log cleanup failure.
          this.logger.error('Review worktree cleanup failed', cleanupError instanceof Error ? cleanupError : new Error(String(cleanupError)));
        });
        throw error;
      }
    }, this.managedGit(repo), signal);
  }

  private managedGit(repo: RepoIdentity) {
    return async (args: string[], cwd: string): Promise<ExecGitResult> => {
      const result = await this.commands.run(repo, 'git', args, cwd, GitTimeoutMs);
      if (result.timedOut) throw new ReviewGitTimeoutError();
      if (result.outputLimitExceeded) throw new ReviewGitOutputLimitError();
      if (result.unavailable || result.exitCode === null) throw new Error('Git unavailable for review worktree operation');
      return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
    };
  }

  /** Called under the repository lease. */
  private async removeSource(repo: RepoIdentity, repoRoot: string, src: string, timeout: number): Promise<void> {
    const run = this.managedGit(repo);
    const dependencyPath = resolve(src, 'node_modules');
    const leaf = await lstat(dependencyPath).catch((error: unknown) => {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    });
    let unlinked = false;
    try {
      if (leaf?.isDirectory() && !leaf.isSymbolicLink()) {
        await this.verifyOwnedDependencies(repo, repoRoot, src, dependencyPath, run);
        const current = await lstat(dependencyPath);
        if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== leaf.dev || current.ino !== leaf.ino) {
          throw new Error('Review dependency directory changed before Git removal');
        }
      } else {
        const link = await unlinkWorktreeNodeModules(repoRoot, src, run);
        unlinked = link.status === 'removed';
        const checked = await inspectWorktreeNodeModules(repoRoot, src, run);
        if (checked.status !== 'absent') throw new Error('Review dependency link reappeared before Git removal');
      }
      const result = await this.commands.run(repo, 'git', ['worktree', 'remove', '--force', src], repoRoot, timeout);
      if (result.timedOut) throw new ReviewGitTimeoutError();
      if (result.outputLimitExceeded) throw new ReviewGitOutputLimitError();
      if (result.unavailable || result.exitCode !== 0 || await this.files.exists(src)) {
        throw new Error('Review source removal failed');
      }
    } catch (error) {
      if (unlinked) this.logger.error(
        'Review dependency link removed before worktree removal failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      throw error;
    }
  }

  private async verifyOwnedDependencies(
    repo: RepoIdentity, repoRoot: string, src: string, dependencies: string,
    run: ReturnType<ReviewWorktreeService['managedGit']>,
  ): Promise<void> {
    const attemptId = AttemptIdSchema.parse(basename(dirname(src)));
    const attempt = await this.attempts?.getAttempt(attemptId);
    const repoId = `${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}`;
    const registered = await readManagedWorktrees(repoRoot, run);
    const sourceKey = worktreePathKey(src);
    const entry = registered.find(candidate => worktreePathKey(candidate.path) === sourceKey);
    if (!attempt || attempt.attemptId !== attemptId || attempt.repoId !== repoId ||
        !entry || entry.isMain || entry.isBare || entry.locked || entry.prunable ||
        entry.branch !== 'HEAD (detached)' ||
        registered.some(candidate => worktreePathKey(candidate.path) !== sourceKey &&
          insideRoot(sourceKey, worktreePathKey(candidate.path)))) {
      throw new Error('Cannot verify ownership of review dependency directory');
    }
    const head = await this.git(repo, src, ['rev-parse', 'HEAD']);
    if (head.trim().toLowerCase() !== attempt.headSha.toLowerCase())
      throw new Error('Review worktree HEAD differs from the registered attempt');

    for (let current = dependencies; ; current = dirname(current)) {
      const entry = await lstat(current);
      if (!entry.isDirectory() || entry.isSymbolicLink())
        throw new Error('Review dependency directory has a linked or non-directory path component');
      if (dirname(current) === current) break;
    }
    const [realSource, realDependencies] = await Promise.all([realpath(src), realpath(dependencies)]);
    if (worktreePathKey(realSource) !== sourceKey ||
        worktreePathKey(realDependencies) !== worktreePathKey(dependencies) ||
        !insideRoot(realSource, realDependencies) || realSource === realDependencies) {
      throw new Error('Review dependency directory escapes the canonical scratch worktree');
    }
  }

  private async cleanupAttempt(repo: RepoIdentity, repoRoot: string, paths: ReviewAttemptPaths): Promise<void> {
    if (await this.files.exists(paths.src)) await this.removeSource(repo, repoRoot, paths.src, GitTimeoutMs);
    await this.pruneWorktrees(repo, repoRoot);
    await this.files.remove(paths.root);
  }

  async snapshot(repo: RepoIdentity, src: string, expectedSha: string, signal?: AbortSignal): Promise<ReviewSourceSnapshot> {
    if (signal?.aborted) throw new Error('Review snapshot aborted');
    const headSha = ReviewShaSchema.parse(expectedSha).toLowerCase();
    const actual = await this.git(repo, src, ['rev-parse', 'HEAD'], false, signal);
    if (actual.trim().toLowerCase() !== headSha) throw new Error('Review source HEAD changed');
    const index = await this.git(repo, src, ['ls-files', '-s', '-z'], false, signal);
    const entries = index.split('\0');
    if (entries.at(-1) !== '') throw new Error('Invalid review index output');
    const names: string[] = [];
    for (const entry of entries.slice(0, -1)) {
      if (signal?.aborted) throw new Error('Review snapshot aborted');
      const match = /^(?:[0-7]{6}) [a-f0-9]{40} 0\t(.+)$/i.exec(entry);
      if (!match) throw new Error('Invalid review index entry');
      const name = match[1];
      ReviewRelativePathSchema.parse(name);
      const path = resolve(src, name);
      if (!insideRoot(src, path)) throw new Error('Tracked path escapes source root');
      names.push(name);
    }
    const status = await this.git(repo, src, ['status', '--porcelain', '--untracked-files=all'], false, signal);
    if (status.trim()) throw new Error('Review source is dirty');
    if (signal?.aborted) throw new Error('Review snapshot aborted');
    const checksum = createHash('sha256').update(headSha).update('\0').update(index).digest('hex');
    return { headSha, checksum, files: names };
  }

  async assertIntegrity(repo: RepoIdentity, src: string, expected: ReviewSourceSnapshot): Promise<void> {
    const actual = await this.snapshot(repo, src, expected.headSha);
    if (actual.checksum !== expected.checksum) throw new Error('Review source checksum changed');
  }

  async cleanup(repo: RepoIdentity, repoRoot: string, paths: ReviewAttemptPaths): Promise<void> {
    if (resolve(paths.src) !== resolve(paths.root, 'src')) throw new Error('Invalid cleanup path');
    await withWorktreeMutationLease(repoRoot, () => this.cleanupAttempt(repo, repoRoot, paths), this.managedGit(repo));
  }

  /**
   * Removes the `src/` worktree of an ended attempt, which holds the checkout and its installed
   * dependencies (several GB). `out/` and `meta/` stay because the artifact reader serves them.
   * Returns false when there was no source to remove.
   */
  async releaseSource(repo: RepoIdentity, repoRoot: string, attemptsRoot: string, attemptId: string): Promise<boolean> {
    const root = resolve(attemptsRoot, AttemptIdSchema.parse(attemptId));
    const src = resolve(root, 'src');
    if (!insideRoot(attemptsRoot, root) || !insideRoot(root, src)) throw new Error('Attempt path escapes root');
    return withWorktreeMutationLease(repoRoot, async () => {
      if (!await this.files.exists(src)) return false;
      await this.removeSource(repo, repoRoot, src, WorktreeTimeoutMs);
      return true;
    }, this.managedGit(repo));
  }

  /** Attempt IDs that still have a `src/` worktree registered under `attemptsRoot`. */
  async listAttemptSources(repo: RepoIdentity, repoRoot: string, attemptsRoot: string): Promise<string[]> {
    // No `-z`: it needs Git 2.36, and attempt paths are generated, so they hold no newline.
    const listed = await this.commands.run(repo, 'git', ['worktree', 'list', '--porcelain'], repoRoot, GitTimeoutMs);
    if (listed.timedOut) throw new ReviewGitTimeoutError();
    if (listed.outputLimitExceeded) throw new ReviewGitOutputLimitError();
    if (listed.exitCode !== 0 || listed.unavailable) throw new Error('Git worktree list failed');
    const ids = new Set<string>();
    for (const line of listed.stdout.split(/\r?\n/)) {
      if (!line.startsWith('worktree ')) continue;
      const parts = relative(resolve(attemptsRoot), resolve(line.slice('worktree '.length))).split(sep);
      if (parts.length === 2 && parts[1] === 'src' && AttemptIdSchema.safeParse(parts[0]).success) ids.add(parts[0]);
    }
    return [...ids];
  }

  /** Drops worktree records whose directory is gone. */
  async prune(repo: RepoIdentity, repoRoot: string): Promise<void> {
    await withWorktreeMutationLease(repoRoot, () => this.pruneWorktrees(repo, repoRoot), this.managedGit(repo));
  }

  private async pruneWorktrees(repo: RepoIdentity, repoRoot: string): Promise<void> {
    const pruned = await this.commands.run(repo, 'git', ['worktree', 'prune'], repoRoot, GitTimeoutMs);
    if (pruned.timedOut) throw new ReviewGitTimeoutError();
    if (pruned.outputLimitExceeded) throw new ReviewGitOutputLimitError();
    if (pruned.exitCode !== 0 || pruned.unavailable) throw new Error('Git worktree prune failed');
  }

  private async git(repo: RepoIdentity, cwd: string, args: readonly string[], allowExitOne = false, signal?: AbortSignal): Promise<string> {
    const result = await this.commands.run(repo, 'git', args, cwd, GitTimeoutMs, signal);
    if (result.timedOut) throw new ReviewGitTimeoutError();
    if (result.outputLimitExceeded) throw new ReviewGitOutputLimitError();
    if (result.unavailable || (result.exitCode !== 0 && !(allowExitOne && result.exitCode === 1))) {
      throw new Error(`Git ${args[0]} failed`);
    }
    return result.stdout;
  }
}
