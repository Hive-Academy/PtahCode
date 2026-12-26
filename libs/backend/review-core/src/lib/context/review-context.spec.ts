import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { ReviewGitBaselineMissingError, ReviewGitOutputLimitError, ReviewWorktreeService } from './review-worktree.service';
import { ReviewContextService } from './review-context.service';
import { ReviewChecksService } from './review-checks.service';
import { ReviewDependenciesService } from './review-dependencies.service';
import type { IReviewCommandRunner, IReviewContextFiles, ReviewCommandResult } from './review-context.ports';
import type { Logger } from '@ptah-extension/vscode-core';
import { classifyReviewFailureRetry } from '../review-failure';
import { resolve } from 'node:path';
const repo = { owner: 'Hive-Academy', name: 'PtahCode' } as const;

const ok = (stdout = ''): ReviewCommandResult => ({ exitCode: 0, stdout, stderr: '', timedOut: false });
const logger = { error: jest.fn() } as Pick<Logger, 'error'> as Logger;

describe('review exact SHA context', () => {
  it('diffs only commits after the prior reviewed head', async () => {
    const runner: IReviewCommandRunner = { run: jest.fn(async () => ok('diff --git a/src/new.ts b/src/new.ts\n+export const changed = true;')) };
    const context = new ReviewContextService(runner);
    const result = await context.diffSince(repo, '/repo', 'b'.repeat(40), 'a'.repeat(40));
    expect(result.changedPaths).toEqual(['src/new.ts']);
    expect(runner.run).toHaveBeenCalledWith(repo, 'git',
      ['diff', '--no-ext-diff', '--no-renames', 'b'.repeat(40), 'a'.repeat(40), '--'], '/repo', 60_000, undefined);
  });
  it('reports a missing baseline only when the prior head commit is absent', async () => {
    const failed: ReviewCommandResult = { exitCode: 128, stdout: '', stderr: 'bad object', timedOut: false };
    const probe = (result: ReviewCommandResult): IReviewCommandRunner =>
      ({ run: jest.fn(async (_repo, _cmd, args) => args[0] === 'rev-parse' ? result : failed) });
    const diff = (runner: IReviewCommandRunner) =>
      new ReviewContextService(runner).diffSince(repo, '/repo', 'b'.repeat(40), 'a'.repeat(40)).catch((e: unknown) => e);
    const gone = probe({ exitCode: 1, stdout: '', stderr: '', timedOut: false });
    expect(await diff(gone)).toBeInstanceOf(ReviewGitBaselineMissingError);
    expect(gone.run).toHaveBeenCalledWith(repo, 'git', ['rev-parse', '--verify', '--quiet', `${'b'.repeat(40)}^{commit}`], '/repo', 60_000, undefined);
    // The baseline exists, the repository fails to answer, or the probe is killed: all stay retryable.
    for (const result of [ok('b'.repeat(40)), { exitCode: 128, stdout: '', stderr: 'fatal: bad object store', timedOut: false },
      { exitCode: 1, stdout: '', stderr: 'error: unable to read', timedOut: false }, { exitCode: null, stdout: '', stderr: '', timedOut: false }]) {
      const error = await diff(probe(result));
      expect(error).not.toBeInstanceOf(ReviewGitBaselineMissingError);
      expect(error).toMatchObject({ message: 'Incremental diff unavailable' });
    }
  });
  it('fails instead of using a partial diff when the diff output hits its limit', async () => {
    const runner: IReviewCommandRunner = { run: jest.fn(async () =>
      ({ ...ok('diff --git a/src/new.ts b/src/new.ts\n+export const changed = true;'), outputLimitExceeded: true })) };
    const error = await new ReviewContextService(runner).diffSince(repo, '/repo', 'b'.repeat(40), 'a'.repeat(40))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReviewGitOutputLimitError);
    expect(classifyReviewFailureRetry(error)).toEqual({ kind: 'permanent' });
  });

  const files: IReviewContextFiles = {
    mkdir: jest.fn(async () => undefined),
    read: jest.fn(async () => Buffer.from('contents')),
    remove: jest.fn(async () => undefined),
    exists: jest.fn(async () => false),
  };

  it('rejects a detached worktree whose HEAD differs from the requested SHA', async () => {
    const commonDir = await mkdtemp(resolve(tmpdir(), 'ptah-review-common-'));
    try {
      const runner: IReviewCommandRunner = { run: jest.fn(async (_repo, _cmd, args) =>
        args[1] === '--git-common-dir' ? ok(commonDir) : args[0] === 'rev-parse' ? ok('b'.repeat(40)) : ok()) };
      const service = new ReviewWorktreeService(runner, files, logger);
      await expect(service.create(repo, '/repo', '/attempts', 'attempt-1', 'a'.repeat(40), 1)).rejects.toThrow('HEAD differs');
      expect(runner.run).toHaveBeenCalledWith(repo, 'git', ['worktree', 'add', '--detach', resolve('/attempts', 'attempt-1', 'src'), 'a'.repeat(40)], '/repo', 180_000, undefined);
    } finally {
      await rmdir(resolve(commonDir, 'ptah-worktree.lock'));
      await rmdir(commonDir);
    }
  });

  it('finds unchanged callers outside the diff and flags a changed lockfile', async () => {
    const runner: IReviewCommandRunner = { run: jest.fn(async () => ok('src/caller.ts:12:target()\n')) };
    const context = await new ReviewContextService(runner).build(repo, '/repo', ['src/export.ts', 'package-lock.json'], ['target']);
    expect(context.callers).toEqual([{ symbol: 'target', path: 'src/caller.ts', line: 12, outsideDiff: true }]);
    expect(context.dependentPaths).toEqual(['src/caller.ts']);
    expect(context.changedLockfiles).toEqual(['package-lock.json']);
    expect(context.truncatedSymbols).toEqual([]);
  });

  it('drops an incomplete trailing line left by a capped, signal-killed grep', async () => {
    // Well under the 50-per-symbol cap: only the incomplete-line drop can explain the count below.
    // A capped process is stopped with SIGTERM, so its exit code is null, not 0 or 1.
    const stdout = 'src/a.ts:1:main()\nsrc/b.ts:2:main()\nsrc/c.ts:3:main()\n' +
      'src/trailing.ts:999:main(this line was cut mid-stream';
    const runner: IReviewCommandRunner = { run: jest.fn(async () => ({ ...ok(stdout), exitCode: null, outputLimitExceeded: true })) };
    const context = await new ReviewContextService(runner).build(repo, '/repo', [], ['main']);
    expect(context.callers).toEqual([
      { symbol: 'main', path: 'src/a.ts', line: 1, outsideDiff: true },
      { symbol: 'main', path: 'src/b.ts', line: 2, outsideDiff: true },
      { symbol: 'main', path: 'src/c.ts', line: 3, outsideDiff: true },
    ]);
    expect(context.dependentPaths).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    expect(context.truncatedSymbols).toEqual(['main']);
  });

  it('caps callers per symbol when the output limit is hit mid-list', async () => {
    const complete = Array.from({ length: 60 }, (_, i) => `src/file${i}.ts:${i + 1}:main()`).join('\n');
    const stdout = `${complete}\nsrc/trailing.ts:999:main(this line was cut mid-stream`;
    const runner: IReviewCommandRunner = { run: jest.fn(async () => ({ ...ok(stdout), exitCode: null, outputLimitExceeded: true })) };
    const context = await new ReviewContextService(runner).build(repo, '/repo', [], ['main']);
    expect(context.callers).toHaveLength(50);
    expect(context.callers.some((caller) => caller.path === 'src/trailing.ts')).toBe(false);
    expect(context.truncatedSymbols).toEqual(['main']);
  });

  it('caps callers per symbol even when the full match list stayed under the output limit', async () => {
    const stdout = `${Array.from({ length: 80 }, (_, i) => `src/file${i}.ts:${i + 1}:main()`).join('\n')}\n`;
    const runner: IReviewCommandRunner = { run: jest.fn(async () => ok(stdout)) };
    const context = await new ReviewContextService(runner).build(repo, '/repo', [], ['main']);
    expect(context.callers).toHaveLength(50);
    expect(context.truncatedSymbols).toEqual(['main']);
  });

  it('runs checks through verify lock and records unavailable checks', async () => {
    const runner: IReviewCommandRunner = { run: jest.fn(async () => ({ ...ok(), timedOut: true })) };
    const checks = await new ReviewChecksService(runner).run(repo, '/repo', [
      { name: 'audit', command: 'node', args: ['audit.mjs'], timeoutMs: 1000, needsDependencies: false },
      { name: 'lint', command: 'npm', args: ['run', 'lint'], timeoutMs: 1000, needsDependencies: true },
    ], false);
    expect(runner.run).toHaveBeenCalledWith(repo, 'node', ['scripts/verify.mjs', '--exec', '--task', 'review-audit', '--', 'node', 'audit.mjs'], '/repo', 1000, undefined);
    expect(checks.map((check) => check.status)).toEqual(['unavailable', 'unavailable']);
    expect(checks[1].reason).toBe('Dependencies unavailable');
  });

  it('reports a capped check as unavailable, not failed, with its own reason', async () => {
    // A SIGTERM-stopped process reports no exit code, same as a real timeout.
    const runner: IReviewCommandRunner = { run: jest.fn(async () => ({ ...ok('partial output'), exitCode: null, outputLimitExceeded: true })) };
    const checks = await new ReviewChecksService(runner).run(repo, '/repo', [
      { name: 'audit', command: 'node', args: ['audit.mjs'], timeoutMs: 1000, needsDependencies: false },
    ], false);
    expect(checks[0]).toMatchObject({ status: 'unavailable', reason: 'Output limit reached', truncated: true });
  });

  it('returns bounded, redacted diagnostics with the check scope', async () => {
    // Fake token, built at runtime so secret scanners do not flag a literal.
    const fakeToken = ['ghp', 'abcdefghijklmnopqrstuvwxyz'].join('_');
    const runner: IReviewCommandRunner = { run: jest.fn(async () => ({
      ...ok(`authorization: Bearer ${fakeToken}\n` + 'x'.repeat(5000)),
      exitCode: 1,
    })) };
    const [result] = await new ReviewChecksService(runner).run(repo, '/repo', [
      { name: 'audit', command: 'node', args: ['audit.mjs'], timeoutMs: 1000,
        needsDependencies: false, scope: ['libs/backend/sample/src/a.ts'] },
    ], true);
    expect(result.status).toBe('failed');
    expect(result.scope).toEqual(['libs/backend/sample/src/a.ts']);
    expect(result.diagnostics).toHaveLength(4000);
    expect(result.diagnostics).toContain('[REDACTED]');
    expect(result.diagnostics).not.toContain(fakeToken);
    expect(result.truncated).toBe(true);
  });

  it('blocks changed lockfiles without policy and disables lifecycle scripts when allowed', async () => {
    const runner: IReviewCommandRunner = { run: jest.fn(async () => ok()) };
    const present = { ...files, exists: jest.fn(async () => true) };
    const service = new ReviewDependenciesService(runner, present);
    expect((await service.prepare(repo, '/repo', ['package-lock.json'], false)).status).toBe('unavailable');
    const result = await service.prepare(repo, '/repo', ['package-lock.json'], true);
    expect(result.status).toBe('available');
    expect(result.lockfileSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(runner.run).toHaveBeenCalledWith(repo, 'node', ['scripts/verify.mjs', '--exec', '--task', 'review-npm-ci', '--', 'npm', 'ci', '--ignore-scripts'], '/repo', 600_000, undefined);
  });

  it('reports a capped dependency install as unavailable, not failed', async () => {
    const runner: IReviewCommandRunner = { run: jest.fn(async () => ({ ...ok(), exitCode: null, outputLimitExceeded: true })) };
    const present = { ...files, exists: jest.fn(async () => true) };
    const result = await new ReviewDependenciesService(runner, present).prepare(repo, '/repo', [], false);
    expect(result).toMatchObject({ status: 'unavailable', reason: 'Output limit reached' });
  });

  it('detects source checksum drift after lanes', async () => {
    let blob = 'b'.repeat(40);
    const runner: IReviewCommandRunner = { run: jest.fn(async (_repo, _cmd, args) => args[0] === 'rev-parse' ? ok('a'.repeat(40)) :
      args[0] === 'ls-files' ? ok(`100644 ${blob} 0\tsrc/main.ts\0`) : ok()) };
    const service = new ReviewWorktreeService(runner, files, logger);
    const snapshot = await service.snapshot(repo, '/repo', 'a'.repeat(40));
    expect(snapshot.files).toEqual(['src/main.ts']);
    blob = 'c'.repeat(40);
    await expect(service.assertIntegrity(repo, '/repo', snapshot)).rejects.toThrow('checksum changed');
  });
});
