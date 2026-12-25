import { execFile, spawn } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';
import { RepoIdentitySchema, type RepoIdentity } from '@ptah-extension/review-contracts';
import {
  killProcessTree,
  queryWindowsProcesses,
  withGitHostOptions,
  WindowsOrphanDescendants,
  type ProcessQuery,
} from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import type { IReviewCommandRunner, ReviewCommandResult, ReviewRoots } from '@ptah-extension/review-core';

const MAX_OUTPUT_BYTES = 1_000_000;
const MAX_INDEX_OUTPUT_BYTES = 16_000_000;
const execFileAsync = promisify(execFile);
const invocationSchema = z.object({
  command: z.string().min(1).max(260),
  args: z.array(z.string().max(4096)).max(200),
  cwd: z.string().min(1),
  timeoutMs: z.number().int().min(1).max(600_000),
}).strict();

/**
 * Read-only or self-limiting git commands the worktree service runs from the
 * repository root before it creates an attempt tree: probe the PR head, fetch
 * the PR ref when the head is missing, and prune a failed worktree record.
 * `worktree list --porcelain` is read-only: the startup sweep finds ended attempts with it.
 */
function isRepositoryRootGitCommand(command: string, args: readonly string[]): boolean {
  if (command !== 'git') return false;
  if (args.length === 3 && args[0] === 'cat-file' && args[1] === '-e')
    return /^[a-f0-9]{40}\^\{commit\}$/i.test(args[2]);
  if (args.length === 4 && args[0] === 'fetch' && args[1] === '--no-tags' && args[2] === 'origin')
    return /^\+refs\/pull\/[1-9][0-9]{0,9}\/head$/.test(args[3]);
  if (args.length === 2 && args[0] === 'rev-parse' && args[1] === '--git-common-dir') return true;
  if (args.length === 4 && args[0] === 'worktree' && args[1] === 'list')
    return args[2] === '--porcelain' && args[3] === '-z';
  if (args.length === 3 && args[0] === 'worktree' && args[1] === 'list') return args[2] === '--porcelain';
  return args.length === 2 && args[0] === 'worktree' && args[1] === 'prune';
}

function inside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

/** Runs review commands only from the repository checkout or an attempt's src tree. */
export class ReviewCommandScopeError extends Error {
  readonly code = 'review-command-cwd-outside-roots';
  constructor() { super('Review command cwd is outside claim roots'); }
}

export class ReviewCommandRunner implements IReviewCommandRunner {
  constructor(
    private readonly roots: (repo: RepoIdentity) => Promise<ReviewRoots>,
    private readonly logger: Pick<Logger, 'error'>,
    private readonly killTree: typeof killProcessTree = killProcessTree,
    private readonly processQuery: ProcessQuery = () => queryWindowsProcesses(
      async (file, queryArgs, queryTimeout) =>
        (await execFileAsync(file, queryArgs, {
          timeout: queryTimeout,
          windowsHide: true,
          maxBuffer: 8_000_000,
        })).stdout),
    private readonly now: () => number = Date.now,
  ) {}

  /** Bootstrap probe: the resolver supplies the active workspace root before claim roots are trusted. */
  static async inspectCheckout(cwd: string): Promise<{ topLevel: string; origin: string }> {
    const directory = await realpath(cwd);
    const [{ stdout: topLevel }, { stdout: origin }] = await Promise.all([
      execFileAsync('git', withGitHostOptions(['rev-parse', '--show-toplevel']),
        { cwd: directory, timeout: 15_000, maxBuffer: 16_384, windowsHide: true, shell: false }),
      execFileAsync('git', withGitHostOptions(['remote', 'get-url', 'origin']),
        { cwd: directory, timeout: 15_000, maxBuffer: 16_384, windowsHide: true, shell: false }),
    ]);
    return { topLevel, origin };
  }

  async run(repo: RepoIdentity, command: string, args: readonly string[], cwd: string, timeoutMs: number, signal?: AbortSignal): Promise<ReviewCommandResult> {
    if (signal?.aborted) throw new Error('Review command aborted');
    const identity = RepoIdentitySchema.safeParse(repo);
    if (!identity.success) throw new ReviewCommandScopeError();
    const input = invocationSchema.parse({ command, args: [...args], cwd, timeoutMs });
    const roots = await this.roots(identity.data);
    let repository: string;
    let attempts: string;
    let directory: string;
    try {
      [repository, attempts, directory] = await Promise.all([
        realpath(roots.repoRoot), realpath(roots.attemptsRoot), realpath(input.cwd),
      ]);
    } catch { throw new ReviewCommandScopeError(); }
    const worktreeCommand = command === 'git' && args[0] === 'worktree' &&
      (args[1] === 'add' || args[1] === 'remove');
    if (worktreeCommand) {
      const add = args[1] === 'add';
      const target = add && args.length === 5 && args[2] === '--detach' && /^[a-f0-9]{40}$/i.test(args[4])
        ? args[3] : !add && args.length === 4 && args[2] === '--force' ? args[3] : null;
      if (!target || !isAbsolute(target) || basename(target) !== 'src' || resolve(target) !== target)
        throw new ReviewCommandScopeError();
      let parent: string;
      try { parent = await realpath(dirname(target)); } catch { throw new ReviewCommandScopeError(); }
      const attemptId = relative(attempts, parent);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(attemptId) || !inside(attempts, parent)) throw new ReviewCommandScopeError();
      if (!add) {
        try { if (await realpath(target) !== target) throw new ReviewCommandScopeError(); }
        catch { throw new ReviewCommandScopeError(); }
      }
    }
    const attemptRelative = relative(attempts, directory).split(sep);
    const attemptSrc = inside(attempts, directory) && attemptRelative.length >= 2 &&
      /^[A-Za-z0-9_-]{1,64}$/.test(attemptRelative[0]) && attemptRelative[1] === 'src';
    const repositoryRootCommand = directory === repository &&
      (worktreeCommand || isRepositoryRootGitCommand(input.command, input.args));
    if (!repositoryRootCommand && !attemptSrc)
      throw new ReviewCommandScopeError();
    if (resolve(input.cwd) !== directory) throw new ReviewCommandScopeError();

    if (signal?.aborted) throw new Error('Review command aborted');
    return new Promise<ReviewCommandResult>((settle) => {
      const maxOutputBytes = input.command === 'git' && input.args.length === 3 &&
        input.args[0] === 'ls-files' && input.args[1] === '-s' && input.args[2] === '-z'
        ? MAX_INDEX_OUTPUT_BYTES : MAX_OUTPUT_BYTES;
      const rootStartedAtMs = this.now();
      const child = spawn(input.command, input.command === 'git' ? withGitHostOptions(input.args) : input.args, { cwd: directory, shell: false, windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'] });
      const reportKillError = (error: unknown): void => {
        this.logger.error('Review command tree termination failed',
          error instanceof Error ? error : new Error(String(error)));
      };
      let rootExitedAtMs: number | undefined;
      let stdout = '';
      let stderr = '';
      const stdoutDecoder = new StringDecoder('utf8');
      const stderrDecoder = new StringDecoder('utf8');
      let timedOut = false;
      let outputLimitExceeded = false;
      let finished = false;
      let exited = false;
      let stopRequested = false;
      const stop = (): void => {
        if (finished) return;
        if (exited && process.platform === 'win32' && !child.pid) {
          child.stdout.destroy();
          child.stderr.destroy();
          return;
        }
        if (!child.pid) return;
        if (stopRequested) return;
        stopRequested = true;
        const orphan = process.platform === 'win32' && exited && rootExitedAtMs !== undefined
          ? new WindowsOrphanDescendants(child.pid, rootStartedAtMs,
            rootExitedAtMs, this.processQuery,
            (pid) => this.killTree(pid, 'SIGTERM', reportKillError), reportKillError)
          : undefined;
        const stopChain = orphan ? orphan.stop()
          : this.killTree(child.pid, 'SIGTERM', reportKillError,
            { groupOnly: process.platform !== 'win32' });
        void stopChain.catch(reportKillError).finally(() => {
          if (process.platform === 'win32') {
            child.stdout.destroy();
            child.stderr.destroy();
          }
        });
      };
      // The first stop reason wins: once the output cap has fired, a timer or abort that is
      // still waiting on `close` must not relabel a deterministic output-limit stop as a timeout.
      const abort = (): void => { if (!outputLimitExceeded) timedOut = true; stop(); };
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      const timer = setTimeout(() => {
        if (!outputLimitExceeded) timedOut = true;
        stop();
      }, input.timeoutMs);
      child.once('exit', () => {
        exited = true;
        rootExitedAtMs = this.now();
      });
      const append = (target: 'stdout' | 'stderr', chunk: Buffer): void => {
        const value = (target === 'stdout' ? stdoutDecoder : stderrDecoder).write(chunk);
        if (target === 'stdout') stdout = (stdout + value).slice(0, maxOutputBytes);
        else stderr = (stderr + value).slice(0, maxOutputBytes);
        if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) >= maxOutputBytes || Buffer.byteLength(value) > maxOutputBytes) {
          // Hitting the byte cap is not a timeout: the process is still stopped, but the
          // caller must see a distinct, deterministic reason so it is never retried as transient.
          // A timer or abort that already fired keeps its reason: see the guards above.
          if (!timedOut) outputLimitExceeded = true;
          stop();
        }
      };
      child.stdout.on('data', (chunk: Buffer) => append('stdout', chunk));
      child.stderr.on('data', (chunk: Buffer) => append('stderr', chunk));
      child.once('error', (error: Error) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        settle({ exitCode: null, stdout, stderr, timedOut, outputLimitExceeded, unavailable: error.message });
      });
      child.once('close', (exitCode) => {
        if (finished) return;
        finished = true;
        stdout += stdoutDecoder.end();
        stderr += stderrDecoder.end();
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        settle({ exitCode, stdout, stderr, timedOut, outputLimitExceeded });
      });
    });
  }
}
