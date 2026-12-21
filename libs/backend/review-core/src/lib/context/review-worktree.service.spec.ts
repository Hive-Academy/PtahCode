import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import type { RepoIdentity } from '@ptah-extension/review-contracts';
import { inspectWorktreeNodeModules, Logger, unlinkWorktreeNodeModules, withWorktreeMutationLease } from '@ptah-extension/vscode-core';
import type { ReviewAttemptRecord } from '../persistence/review-repository.interface';
import { classifyReviewFailure, classifyReviewFailureRetry, NON_RETRYABLE_REVIEW_FAILURE_CODES } from '../review-failure';
import type { IReviewCommandRunner, IReviewContextFiles, ReviewCommandResult } from './review-context.ports';
import { ReviewGitOutputLimitError, ReviewWorktreeService } from './review-worktree.service';

jest.mock('@ptah-extension/vscode-core', () => ({
  ...jest.requireActual('@ptah-extension/vscode-core'),
  inspectWorktreeNodeModules: jest.fn(),
  unlinkWorktreeNodeModules: jest.fn(),
  withWorktreeMutationLease: jest.fn(),
}));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(withWorktreeMutationLease).mockImplementation(async (_root, operation) => operation('/repo/.git'));
  const linkPath = resolve('/attempts', 'attempt-1', 'src', 'node_modules');
  jest.mocked(inspectWorktreeNodeModules).mockResolvedValue({ status: 'absent', linkPath });
  jest.mocked(unlinkWorktreeNodeModules).mockResolvedValue({ status: 'absent', linkPath });
});

const repo: RepoIdentity = { owner: 'Hive-Academy', name: 'PtahCode' };
const sha = 'a'.repeat(40);
const ok = (stdout = ''): ReviewCommandResult => ({ exitCode: 0, stdout, stderr: '', timedOut: false });

function setup(response: (args: readonly string[]) => ReviewCommandResult) {
  const run = jest.fn(async (_repo: RepoIdentity, _command: string, args: readonly string[]) => response(args));
  const commands: IReviewCommandRunner = { run };
  const remove = jest.fn(async () => undefined);
  const files: IReviewContextFiles = { mkdir: jest.fn(async () => undefined), read: jest.fn(async () => new Uint8Array()),
    exists: jest.fn(async () => false), remove };
  const logger = Object.create(Logger.prototype) as Logger;
  logger.error = jest.fn();
  return { service: new ReviewWorktreeService(commands, files, logger), run, remove, files };
}

describe('ReviewWorktreeService.create', () => {
  it('removes and prunes a stale attempt before recreating the same ID', async () => {
    const { service, run, remove, files } = setup((args) => args[0] === 'rev-parse' ? ok(sha) : ok());
    jest.mocked(files.exists).mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    await service.create(repo, '/repo', '/attempts', 'attempt-1', sha, 7);
    const src = resolve('/attempts', 'attempt-1', 'src');
    expect(run).toHaveBeenCalledWith(repo, 'git', ['worktree', 'remove', '--force', src], '/repo', 60_000);
    expect(run).toHaveBeenCalledWith(repo, 'git', ['worktree', 'prune'], '/repo', 60_000);
    expect(remove).toHaveBeenCalledWith(resolve('/attempts', 'attempt-1'));
    expect(run.mock.calls.findIndex((call) => call[2][1] === 'remove')).toBeLessThan(
      run.mock.calls.findIndex((call) => call[2][1] === 'add'));
  });

  it('uses a present SHA when the fetch fails offline', async () => {
    const { service, run } = setup((args) => {
      if (args[0] === 'fetch') return { ...ok(), exitCode: 1 };
      return args[0] === 'rev-parse' ? ok(sha) : ok();
    });
    const src = resolve('/attempts', 'attempt-1', 'src');
    await expect(service.create(repo, '/repo', '/attempts', 'attempt-1', sha, 7)).resolves.toMatchObject({ src });
    expect(run).toHaveBeenNthCalledWith(2, repo, 'git', ['cat-file', '-e', `${sha}^{commit}`], '/repo', 10_000, undefined);
  });

  it('fetches and verifies a missing PR head before acquiring the worktree lease', async () => {
    const signal = new AbortController().signal;
    const { service, run } = setup((args) => {
      if (args[0] === 'cat-file' || args[0] === 'fetch') {
        expect(withWorktreeMutationLease).not.toHaveBeenCalled();
      }
      if (args[0] === 'worktree' && args[1] === 'add') {
        expect(withWorktreeMutationLease).toHaveBeenCalledTimes(1);
      }
      return args[0] === 'rev-parse' ? ok(sha) : ok();
    });
    await service.create(repo, '/repo', '/attempts', 'attempt-1', sha, 7, signal);
    const commandOrder = run.mock.calls.map((call) => call[2][0]);
    expect(commandOrder.slice(0, 2)).toEqual(['fetch', 'cat-file']);
    expect(commandOrder.filter((command) => command === 'cat-file')).toHaveLength(1);
    expect(run).toHaveBeenNthCalledWith(1, repo, 'git', ['fetch', '--no-tags', 'origin', '+refs/pull/7/head'], '/repo', 180_000, signal);
    expect(run).toHaveBeenNthCalledWith(2, repo, 'git', ['cat-file', '-e', `${sha}^{commit}`], '/repo', 10_000, signal);
  });

  it('reports head-missing when fetch cannot provide the commit', async () => {
    const { service } = setup((args) => args[0] === 'cat-file' ? { ...ok(), exitCode: 1 } : ok());
    const failure = await service.create(repo, '/repo', '/attempts', 'attempt-1', sha, 7).catch((error: unknown) => error);
    expect(classifyReviewFailure(failure, 'context')).toMatchObject({ code: 'head-missing', message: 'PR head commit is unavailable after fetch' });
  });

  it('reports git-timeout when fetch times out before probing or adding a worktree', async () => {
    const { service, run } = setup((args) => args[0] === 'fetch' ? { ...ok(), timedOut: true } : ok());
    const failure = await service.create(repo, '/repo', '/attempts', 'attempt-1', sha, 7).catch((error: unknown) => error);
    expect(classifyReviewFailure(failure, 'context').code).toBe('git-timeout');
    expect(run.mock.calls.map((call) => call[2][0])).toEqual(['fetch']);
    expect(withWorktreeMutationLease).not.toHaveBeenCalled();
  });

  it('reports git-output-limit, not git-timeout, when fetch output hits its cap, and never retries it', async () => {
    const { service, run } = setup((args) => args[0] === 'fetch' ? { ...ok(), outputLimitExceeded: true } : ok());
    const failure = await service.create(repo, '/repo', '/attempts', 'attempt-1', sha, 7).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ReviewGitOutputLimitError);
    expect(classifyReviewFailure(failure, 'context').code).toBe('git-output-limit');
    expect(classifyReviewFailureRetry(failure)).toEqual({ kind: 'permanent' });
    expect(NON_RETRYABLE_REVIEW_FAILURE_CODES).toContain('git-output-limit');
    expect(run.mock.calls.map((call) => call[2][0])).toEqual(['fetch']);
    expect(withWorktreeMutationLease).not.toHaveBeenCalled();
  });

  it('reports head-missing when the probe times out after a successful fetch', async () => {
    const { service, run } = setup((args) => args[0] === 'cat-file' ? { ...ok(), timedOut: true } : ok());
    const failure = await service.create(repo, '/repo', '/attempts', 'attempt-1', sha, 7).catch((error: unknown) => error);
    expect(classifyReviewFailure(failure, 'context').code).toBe('head-missing');
    expect(run).toHaveBeenNthCalledWith(2, repo, 'git', ['cat-file', '-e', `${sha}^{commit}`], '/repo', 10_000, undefined);
    expect(withWorktreeMutationLease).not.toHaveBeenCalled();
  });

  it('classifies worktree add timeout and leaves the checkout for reconciliation', async () => {
    const { service, run, remove } = setup((args) => args[0] === 'worktree' && args[1] === 'add' ? { ...ok(), timedOut: true } : ok());
    const failure = await service.create(repo, '/repo', '/attempts', 'attempt-1', sha, 7).catch((error: unknown) => error);
    expect(classifyReviewFailure(failure, 'context').code).toBe('git-timeout');
    expect(remove).not.toHaveBeenCalled();
    expect(run.mock.calls.some((call) => ['remove', 'prune'].includes(call[2][1]))).toBe(false);
  });

  it('classifies non-zero checkout and redacts stderr', async () => {
    const token = ['ghp', 'abcdefghijklmnopqrstuvwxyz'].join('_');
    const { service, remove } = setup((args) => args[0] === 'worktree' && args[1] === 'add'
      ? { ...ok(), exitCode: 1, stderr: `fatal: auth Bearer ${token} failed at /private/repo` } : ok());
    const failure = await service.create(repo, '/repo', '/attempts', 'attempt-1', sha, 7).catch((error: unknown) => error);
    const classified = classifyReviewFailure(failure, 'context');
    expect(classified.code).toBe('git-failed');
    expect(classified.message).toContain('fatal: auth');
    expect(classified.message).not.toContain(token);
    expect(classified.message.length).toBeLessThanOrEqual(300);
    expect(remove).toHaveBeenCalled();
  });
});

describe('ReviewWorktreeService.snapshot', () => {
  const entry = `100644 ${'b'.repeat(40)} 0\tsrc/file.ts\0`;
  it('hashes HEAD and index entries without reading tracked files', async () => {
    const { service, run, files } = setup((args) => args[0] === 'rev-parse' ? ok(sha) :
      args[0] === 'ls-files' ? ok(entry) : ok());
    const expected = createHash('sha256').update(sha).update('\0').update(entry).digest('hex');
    expect(await service.snapshot(repo, '/attempt/src', sha)).toEqual({ headSha: sha, checksum: expected, files: ['src/file.ts'] });
    expect(files.read).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledWith(repo, 'git', ['ls-files', '-s', '-z'], '/attempt/src', 60_000, undefined);
  });

  it('rejects dirty sources and malformed index paths', async () => {
    const dirty = setup((args) => args[0] === 'rev-parse' ? ok(sha) :
      args[0] === 'ls-files' ? ok(entry) : ok(' M src/file.ts'));
    await expect(dirty.service.snapshot(repo, '/attempt/src', sha)).rejects.toThrow('Review source is dirty');
    const bad = setup((args) => args[0] === 'rev-parse' ? ok(sha) :
      args[0] === 'ls-files' ? ok(`100644 ${'b'.repeat(40)} 0\t../outside\0`) : ok());
    await expect(bad.service.snapshot(repo, '/attempt/src', sha)).rejects.toThrow();
  });

  it('detects an index change during integrity assertion', async () => {
    let index = entry;
    const { service } = setup((args) => args[0] === 'rev-parse' ? ok(sha) : args[0] === 'ls-files' ? ok(index) : ok());
    const original = await service.snapshot(repo, '/attempt/src', sha);
    await service.assertIntegrity(repo, '/attempt/src', original);
    index = `100644 ${'c'.repeat(40)} 0\tsrc/file.ts\0`;
    await expect(service.assertIntegrity(repo, '/attempt/src', original)).rejects.toThrow('Review source checksum changed');
  });
});

describe('ReviewWorktreeService.releaseSource', () => {
  const src = resolve('/attempts', 'attempt-1', 'src');

  it('stops before Git or attempt-directory removal if the dependency guard refuses', async () => {
    const { service, files, remove, run } = setup(() => ok());
    jest.mocked(files.exists).mockResolvedValue(true);
    jest.mocked(unlinkWorktreeNodeModules).mockRejectedValueOnce(new Error('Unexpected dependency target'));
    const root = resolve('/attempts', 'attempt-1');
    await expect(service.cleanup(repo, '/repo', { root, src, out: resolve(root, 'out'), meta: resolve(root, 'meta') }))
      .rejects.toThrow('Unexpected dependency target');
    expect(withWorktreeMutationLease).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('removes only the src worktree and keeps out/ and meta/', async () => {
    const { service, run, remove, files } = setup(() => ok());
    jest.mocked(files.exists).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(service.releaseSource(repo, '/repo', '/attempts', 'attempt-1')).resolves.toBe(true);
    expect(run).toHaveBeenCalledWith(repo, 'git', ['worktree', 'remove', '--force', src], '/repo', 180_000);
    expect(unlinkWorktreeNodeModules).toHaveBeenCalledWith('/repo', src, expect.any(Function));
    expect(jest.mocked(unlinkWorktreeNodeModules).mock.invocationCallOrder[0])
      .toBeLessThan(run.mock.invocationCallOrder[0]);
    expect(remove).not.toHaveBeenCalled();
  });

  it('does nothing when the attempt has no source', async () => {
    const { service, run } = setup(() => ok());
    await expect(service.releaseSource(repo, '/repo', '/attempts', 'attempt-1')).resolves.toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('fails when the source is still there after git removal', async () => {
    const { service, files } = setup(() => ({ ...ok(), exitCode: 128 }));
    jest.mocked(files.exists).mockResolvedValue(true);
    await expect(service.releaseSource(repo, '/repo', '/attempts', 'attempt-1')).rejects.toThrow('Review source removal failed');
  });

  it('rejects an attempt ID that could escape the attempts root', async () => {
    const { service, run } = setup(() => ok());
    await expect(service.releaseSource(repo, '/repo', '/attempts', '../repo')).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  });
});

describe('ReviewWorktreeService.listAttemptSources', () => {
  it('returns attempt IDs of src worktrees under the attempts root only', async () => {
    const porcelain = [
      'worktree /repo', 'HEAD ' + sha, 'branch refs/heads/main', '',
      `worktree ${resolve('/attempts', 'a1', 'src')}`, 'HEAD ' + sha, 'detached', '',
      `worktree ${resolve('/attempts', 'a2', 'src')}`, 'HEAD ' + sha, 'detached', 'prunable gitdir file points to non-existent location', '',
      `worktree ${resolve('/attempts', 'a3', 'src', 'nested')}`, '',
      `worktree ${resolve('/elsewhere', 'a4', 'src')}`, '',
      `worktree ${resolve('/attempts', 'bad.id', 'src')}`, '',
    ].join('\n');
    const { service, run } = setup((args) => args[1] === 'list' ? ok(porcelain) : ok());
    await expect(service.listAttemptSources(repo, '/repo', '/attempts')).resolves.toEqual(['a1', 'a2']);
    expect(run).toHaveBeenCalledWith(repo, 'git', ['worktree', 'list', '--porcelain'], '/repo', 60_000);
  });

  it('throws when git cannot list worktrees', async () => {
    const { service } = setup(() => ({ ...ok(), exitCode: 1 }));
    await expect(service.listAttemptSources(repo, '/repo', '/attempts')).rejects.toThrow('Git worktree list failed');
  });

  it('fails instead of parsing a partial worktree list when its output hits the cap', async () => {
    const { service } = setup(() => ({ ...ok('worktree /attempts/attempt-1/src'), outputLimitExceeded: true }));
    await expect(service.listAttemptSources(repo, '/repo', '/attempts')).rejects.toBeInstanceOf(ReviewGitOutputLimitError);
  });
});


describe('ReviewWorktreeService dependency removal', () => {
  const attempt: ReviewAttemptRecord = {
    attemptId: 'attempt-1', repoId: 'hive-academy/ptahcode', prNumber: 7, headSha: sha,
    attemptNumber: 1, trigger: 'manual', state: 'completed',
    queuedAt: '', startedAt: null, endedAt: null,
  };

  it.each(['owned directory', 'managed link', 'escaped directory'] as const)(
    'guards a review scratch worktree with an %s',
    async (kind) => {
      const temporary = await fs.realpath(await fs.mkdtemp(resolve(tmpdir(), 'ptah-review-deps-')));
      const checkout = resolve(temporary, 'repo');
      const attempts = resolve(temporary, 'attempts');
      const root = resolve(attempts, attempt.attemptId);
      const source = resolve(root, 'src');
      const primaryDeps = resolve(checkout, 'node_modules');
      const outside = resolve(temporary, 'outside');
      const leaf = resolve(source, 'node_modules');
      const leafOnDisk = kind === 'escaped directory' ? resolve(outside, 'node_modules') : leaf;
      const sentinel = resolve(primaryDeps, '.bin', 'sentinel');
      const type = process.platform === 'win32' ? 'junction' : 'dir';
      const actual = jest.requireActual<typeof import('@ptah-extension/vscode-core')>('@ptah-extension/vscode-core');
      jest.mocked(unlinkWorktreeNodeModules).mockImplementation(actual.unlinkWorktreeNodeModules);
      jest.mocked(inspectWorktreeNodeModules).mockImplementation(actual.inspectWorktreeNodeModules);

      async function removeIfPresent(entry: string): Promise<void> {
        const info = await fs.lstat(entry).catch((error: unknown) => {
          if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return undefined;
          throw error;
        });
        if (info?.isSymbolicLink() && type !== 'junction') await fs.unlink(entry);
        else if (info) await fs.rmdir(entry);
      }

      try {
        await fs.mkdir(resolve(primaryDeps, '.bin'), { recursive: true });
        await fs.writeFile(sentinel, 'preserve me');
        await fs.mkdir(root, { recursive: true });
        if (kind === 'escaped directory') {
          await fs.mkdir(outside);
          await fs.symlink(outside, source, type);
        } else {
          await fs.mkdir(source);
        }
        if (kind === 'managed link') await fs.symlink(primaryDeps, leaf, type);
        else await fs.mkdir(leafOnDisk);

        const run: IReviewCommandRunner['run'] = async (_repo, _command, args) => {
          if (args[0] === 'rev-parse') return ok(sha);
          if (args[1] === 'list') {
            return ok([
              `worktree ${checkout}`, `HEAD ${sha}`, 'branch refs/heads/main', '',
              `worktree ${source}`, `HEAD ${sha}`, 'detached', '', '',
            ].join(' '));
          }
          if (args[1] === 'remove') {
            if (kind === 'managed link') {
              await expect(fs.lstat(leaf)).rejects.toMatchObject({ code: 'ENOENT' });
            } else {
              await fs.rmdir(leaf);
            }
            await fs.rmdir(source);
          }
          return ok();
        };
        const commands = { run: jest.fn(run) };
        const files: IReviewContextFiles = {
          mkdir: jest.fn(), read: jest.fn(), remove: jest.fn(),
          exists: async (entry) => Boolean(await fs.lstat(entry).catch(() => undefined)),
        };
        const logger = Object.create(Logger.prototype) as Logger;
        logger.error = jest.fn();
        const service = new ReviewWorktreeService(commands, files, logger, { getAttempt: async () => attempt });
        const removal = service.releaseSource(repo, checkout, attempts, attempt.attemptId);
        if (kind === 'escaped directory') {
          await expect(removal).rejects.toThrow('linked or non-directory path component');
          expect((await fs.lstat(leafOnDisk)).isDirectory()).toBe(true);
          expect(commands.run.mock.calls.some(call => call[2][1] === 'remove')).toBe(false);
        } else {
          await expect(removal).resolves.toBe(true);
          await expect(fs.lstat(source)).rejects.toMatchObject({ code: 'ENOENT' });
        }
        expect(await fs.readdir(resolve(primaryDeps, '.bin'))).toEqual(['sentinel']);
        expect(await fs.readFile(sentinel, 'utf8')).toBe('preserve me');
      } finally {
        await removeIfPresent(leafOnDisk);
        for (const entry of [source, outside, root, attempts]) await removeIfPresent(entry);
        await fs.rm(sentinel, { force: true });
        for (const entry of [dirname(sentinel), primaryDeps, checkout, temporary]) await removeIfPresent(entry);
      }
    },
  );
});
