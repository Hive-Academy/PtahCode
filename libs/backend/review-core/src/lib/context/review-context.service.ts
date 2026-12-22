import { resolve } from 'node:path';
import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import type { RepoIdentity } from '@ptah-extension/review-contracts';
import { type IReviewCommandRunner, REVIEW_CONTEXT_TOKENS, ReviewRelativePathSchema, ReviewShaSchema } from './review-context.ports';
import { insideRoot, ReviewGitBaselineMissingError, ReviewGitOutputLimitError, ReviewGitTimeoutError } from './review-worktree.service';

const SymbolSchema = z.string().regex(/^[A-Za-z_$][\w$]{0,127}$/);
const ChangedFileSchema = z.array(ReviewRelativePathSchema).max(5000);
const timeoutMs = 60_000;
/** A common identifier (e.g. `main`) can match everywhere in a large repository; the caller
 * search is best-effort context, so each symbol keeps only its first matches. */
const MAX_CALLERS_PER_SYMBOL = 50;
export interface ReviewCaller { symbol: string; path: string; line: number; outsideDiff: boolean }
export interface ReviewContext { changedPaths: readonly string[]; changedLockfiles: readonly string[]; callers: readonly ReviewCaller[];
  dependentPaths: readonly string[];
  /** Symbols whose caller search was cut short by the per-symbol cap or the command output limit. */
  truncatedSymbols: readonly string[] }

@injectable()
export class ReviewContextService {
  constructor(@inject(REVIEW_CONTEXT_TOKENS.COMMAND_RUNNER) private readonly commands: IReviewCommandRunner) {}

  async diffSince(repo: RepoIdentity, src: string, previousHeadInput: unknown, headInput: unknown,
    signal?: AbortSignal): Promise<{ patch: string; changedPaths: string[] }> {
    const previousHead = ReviewShaSchema.parse(previousHeadInput);
    const head = ReviewShaSchema.parse(headInput);
    if (signal?.aborted) throw new Error('Review context aborted');
    const result = await this.commands.run(repo, 'git', ['diff', '--no-ext-diff', '--no-renames', previousHead, head, '--'], src, timeoutMs, signal);
    if (result.timedOut) throw new ReviewGitTimeoutError();
    // The diff must be complete to review correctly: a cut diff is never used as a partial one.
    if (result.outputLimitExceeded) throw new ReviewGitOutputLimitError();
    if (result.unavailable) throw new Error('Incremental diff unavailable');
    if (result.exitCode !== 0) {
      // Only a confirmed missing baseline is permanent; any other git failure stays a plain, retryable error.
      // `rev-parse --verify --quiet` exits 1 with no output only when the object is absent; repository and
      // object-store errors exit 128 or print, and a signal-terminated probe has no exit code.
      const present = await this.commands.run(repo, 'git', ['rev-parse', '--verify', '--quiet', `${previousHead}^{commit}`], src, timeoutMs, signal);
      if (present.timedOut) throw new ReviewGitTimeoutError();
      if (present.outputLimitExceeded) throw new ReviewGitOutputLimitError();
      if (!present.unavailable && present.exitCode === 1 && !present.stdout.trim() && !present.stderr.trim())
        throw new ReviewGitBaselineMissingError();
      throw new Error('Incremental diff unavailable');
    }
    const changedPaths = ChangedFileSchema.parse([...result.stdout.matchAll(/^diff --git a\/.+? b\/(.+)$/gm)].map((match) => match[1]));
    for (const path of changedPaths) if (!insideRoot(src, resolve(src, path))) throw new Error('Changed path escapes source');
    return { patch: result.stdout, changedPaths };
  }

  /** Search the complete checked-out source, including files absent from the diff. */
  async build(repo: RepoIdentity, src: string, changedPathsInput: unknown, changedSymbolsInput: unknown, signal?: AbortSignal): Promise<ReviewContext> {
    const changedPaths = ChangedFileSchema.parse(changedPathsInput);
    const symbols = z.array(SymbolSchema).max(200).parse(changedSymbolsInput);
    for (const path of changedPaths) if (!insideRoot(src, resolve(src, path))) throw new Error('Changed path escapes source');
    const changed = new Set(changedPaths);
    const callers: ReviewCaller[] = [];
    const truncatedSymbols: string[] = [];
    for (const symbol of new Set(symbols)) {
      if (signal?.aborted) throw new Error('Review context aborted');
      const result = await this.commands.run(repo, 'git', ['grep', '-n', '-F', '-e', symbol, '--', '*.ts', '*.tsx', '*.js', '*.jsx'], src, timeoutMs, signal);
      if (result.timedOut) throw new ReviewGitTimeoutError();
      if (result.unavailable) throw new Error('Caller search unavailable');
      // A capped process is stopped with SIGTERM: its exit code is unreliable (often null), so the
      // ordinary 0/1 grep exit check only applies when the output limit was not the reason it stopped.
      if (!result.outputLimitExceeded && result.exitCode !== 0 && result.exitCode !== 1) throw new Error('Caller search unavailable');
      // Best-effort context: a common symbol (e.g. `main`) can match everywhere in a large
      // repository. A cut output ends mid-line, so that trailing partial line is dropped rather
      // than parsed, and the match list is capped per symbol so neither an output-limit cut nor
      // an ordinary very common symbol can flood the lens prompts or dependentPaths.
      const output = result.outputLimitExceeded ? result.stdout.slice(0, result.stdout.lastIndexOf('\n') + 1) : result.stdout;
      let added = 0;
      let cut = result.outputLimitExceeded === true;
      for (const row of output.split('\n').filter(Boolean)) {
        if (added >= MAX_CALLERS_PER_SYMBOL) { cut = true; break; }
        const match = /^(.+?):(\d+):(.*)$/.exec(row);
        if (!match) continue;
        const path = ReviewRelativePathSchema.parse(match[1]);
        if (!insideRoot(src, resolve(src, path))) throw new Error('Caller path escapes source');
        const line = Number(match[2]);
        if (!Number.isSafeInteger(line) || line < 1) continue;
        callers.push({ symbol, path, line, outsideDiff: !changed.has(path) });
        added++;
      }
      if (cut) truncatedSymbols.push(symbol);
    }
    const changedLockfiles = changedPaths.filter((path) => /(^|\/)(package-lock\.json|npm-shrinkwrap\.json)$/.test(path));
    return { changedPaths, changedLockfiles, callers, truncatedSymbols,
      dependentPaths: [...new Set(callers.filter((caller) => caller.outsideDiff).map((caller) => caller.path))] };
  }
}
