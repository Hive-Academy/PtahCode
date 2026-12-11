/**
 * Read-only merged evidence from the default branch's commit history
 * (TASK_2026_2412 Comp 4, 0b/0d). Runs `git rev-parse`, `git symbolic-ref`,
 * `git merge-base --is-ancestor` and `git log` only: no fetch, no `gh`, no
 * write of any kind, so `git status` is identical before and after (0b.7).
 *
 * Cached in memory per git common dir + base branch, so every worktree of one
 * repository shares one history read. A moved base re-reads only `old..new`
 * when the old tip is an ancestor of the new one.
 */
import * as path from 'path';
import { inject, injectable } from 'tsyringe';
import type { IProcessSpawner } from '@ptah-extension/platform-core';
import { TOKENS, execGit, type ExecGitOptions, type Logger } from '@ptah-extension/vscode-core';
import { normalizeWorkspaceRoot } from '../normalize-workspace-root';
import {
  SDK_PROCESS_SPAWNER_TOKEN,
  VISIBILITY_EXEC_GIT_TOKEN,
  type ExecGitFn,
} from '../git-task-folder-visibility.service';
import { TASK_SPECS_TOKENS } from '../di/tokens';
import type { TaskIndexService } from '../task-index.service';
import {
  EVIDENCE_LOG_FORMAT,
  classifyEvidence,
  parseEvidenceLog,
  strongEvidence,
  type GitEvidenceCommit,
  type GitEvidenceError,
  type GitEvidenceErrorCode,
  type GitEvidenceSnapshot,
  type GitTaskEvidence,
  type RawEvidenceCommit,
} from './git-evidence-classifier';

/** A peeked snapshot older than this triggers a background refresh. */
export const EVIDENCE_REFRESH_MS = 60_000;
/** History read timeout: a full log of a large repository takes about 1 s. */
export const EVIDENCE_LOG_TIMEOUT_MS = 30_000;
/**
 * Output budget for the history read. `ExecGitOptions.maxOutputBytes` exists
 * (default 64 MiB); this repository's full read is about 3 MB.
 */
export const EVIDENCE_LOG_MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
const SHORT_GIT_TIMEOUT_MS = 10_000;

export type GitEvidenceReadResult =
  | { readonly ok: true; readonly snapshot: GitEvidenceSnapshot }
  | { readonly ok: false; readonly error: GitEvidenceError };

class EvidenceFailure extends Error {
  constructor(readonly code: GitEvidenceErrorCode, message: string) {
    super(message);
    this.name = 'EvidenceFailure';
  }
}

interface HistoryEntry {
  readonly baseSha: string;
  readonly commits: readonly RawEvidenceCommit[];
  readonly snapshot: GitEvidenceSnapshot;
}

interface RootPeek {
  readonly at: number;
  readonly strong: ReadonlyMap<string, GitTaskEvidence>;
}

@injectable()
export class GitMergedEvidenceService {
  private readonly exec: ExecGitFn;
  /** Keyed by `<git common dir>\0<base>`. */
  private readonly history = new Map<string, HistoryEntry>();
  private readonly inFlight = new Map<string, Promise<GitEvidenceReadResult>>();
  /** A running history read per `history` key, shared by every worktree root. */
  private readonly historyInFlight = new Map<
    string,
    { readonly baseSha: string; readonly read: Promise<GitEvidenceSnapshot> }
  >();
  /** Last good strong set per workspace root (0d.8 fallback). */
  private readonly peeks = new Map<string, RootPeek>();
  private readonly refreshing = new Set<string>();
  /**
   * Earliest next background attempt per root after a failed refresh. Kept
   * apart from `peeks`, so a failure throttles retries without dropping the
   * last good strong set (0d.8).
   */
  private readonly retryAfter = new Map<string, number>();
  /** One warning per root per base sha (or per error code when no sha). */
  private readonly warned = new Map<string, string>();

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TASK_SPECS_TOKENS.TASK_INDEX_SERVICE, { isOptional: true })
    private readonly index: Pick<TaskIndexService, 'notifyStatusOverlayChanged'> | null = null,
    @inject(SDK_PROCESS_SPAWNER_TOKEN, { isOptional: true })
    private readonly spawner: IProcessSpawner | null = null,
    @inject(VISIBILITY_EXEC_GIT_TOKEN)
    exec: ExecGitFn = execGit,
  ) {
    this.exec = exec;
  }

  /** A fresh snapshot for `workspaceRoot`, or a typed error (0b.6, 0d.8). */
  async read(workspaceRoot: string): Promise<GitEvidenceReadResult> {
    const root = normalizeWorkspaceRoot(workspaceRoot);
    const running = this.inFlight.get(root);
    if (running) return running;
    const read = (async () => {
      const result = await this.readFresh(root);
      if (result.ok) this.recordPeek(root, result.snapshot);
      else this.warnOnce(root, result.error.code, result.error.message);
      return result;
    })();
    this.inFlight.set(root, read);
    try {
      return await read;
    } finally {
      this.inFlight.delete(root);
    }
  }

  /**
   * The last good strong set for `workspaceRoot`, synchronously. Schedules a
   * background refresh when it is older than {@link EVIDENCE_REFRESH_MS} or
   * was never read. Returns `null` until a first read succeeds.
   */
  peekStrong(workspaceRoot: string): ReadonlyMap<string, GitTaskEvidence> | null {
    const root = normalizeWorkspaceRoot(workspaceRoot);
    const peek = this.peeks.get(root);
    const now = Date.now();
    const due = !peek || now - peek.at >= EVIDENCE_REFRESH_MS;
    if (due && now >= (this.retryAfter.get(root) ?? 0)) this.refreshInBackground(root);
    return peek?.strong ?? null;
  }

  private refreshInBackground(root: string): void {
    if (this.refreshing.has(root)) return;
    this.refreshing.add(root);
    void this.read(root)
      .then((result) => {
        // `read` already warned once for this failure; throttle the next attempt.
        // A success clears the throttle in `recordPeek`.
        if (!result.ok) this.retryAfter.set(root, Date.now() + EVIDENCE_REFRESH_MS);
      })
      .catch((error: unknown) => {
        // degradation-audit: reported — logged at warn; `read` maps every git
        // failure to a typed result, so this catches only an unexpected throw.
        // The last good strong set stays in place (0d.8).
        this.retryAfter.set(root, Date.now() + EVIDENCE_REFRESH_MS);
        this.logger.warn('[task-specs] git evidence refresh failed', {
          error: error instanceof Error ? error : new Error(String(error)),
        });
      })
      .finally(() => this.refreshing.delete(root));
  }

  private recordPeek(root: string, snapshot: GitEvidenceSnapshot): void {
    const previous = this.peeks.get(root);
    const strong = strongEvidence(snapshot.byTask);
    this.peeks.set(root, { at: Date.now(), strong });
    this.retryAfter.delete(root);
    const changed = changedTaskIds(previous?.strong, strong);
    if (changed.length > 0) this.index?.notifyStatusOverlayChanged(root, changed);
  }

  private async readFresh(root: string): Promise<GitEvidenceReadResult> {
    try {
      const commonDir = await this.commonDir(root);
      const { base, baseSha } = await this.baseBranch(root);
      const key = `${commonDir}\0${base}`;
      const cached = this.history.get(key);
      if (cached?.baseSha === baseSha) return { ok: true, snapshot: cached.snapshot };

      // Worktrees of one repository share the history read, also while it runs:
      // `inFlight` is per root, so two first reads would otherwise both log.
      const pending = this.historyInFlight.get(key);
      if (pending?.baseSha === baseSha) return { ok: true, snapshot: await pending.read };
      const read = this.readHistory(root, key, base, baseSha, cached);
      this.historyInFlight.set(key, { baseSha, read });
      try {
        return { ok: true, snapshot: await read };
      } finally {
        if (this.historyInFlight.get(key)?.read === read) this.historyInFlight.delete(key);
      }
    } catch (error: unknown) {
      if (error instanceof EvidenceFailure) {
        return { ok: false, error: { code: error.code, message: error.message } };
      }
      // `run()` already maps a missing git binary to GIT_UNAVAILABLE; anything else
      // reaching here is an unexpected failure, not a missing git.
      return { ok: false, error: { code: 'GIT_FAILED', message: describe(error) } };
    }
  }

  private async readHistory(
    root: string,
    key: string,
    base: string,
    baseSha: string,
    cached: HistoryEntry | undefined,
  ): Promise<GitEvidenceSnapshot> {
    let commits: RawEvidenceCommit[] | null = null;
    if (cached && (await this.isAncestor(root, cached.baseSha, baseSha))) {
      const added = await this.log(root, `${cached.baseSha}..${baseSha}`);
      // Only a linear range keeps a full log's order when prepended. A merge can
      // bring side-branch commits older than the cached tip, and the classifier
      // keeps the first strong commit, so `mergedBy` would depend on the path.
      if (!added.some((commit) => commit.parents.length > 1)) commits = [...added, ...cached.commits];
    }
    commits ??= await this.log(root, baseSha);
    const snapshot: GitEvidenceSnapshot = {
      base,
      baseSha,
      commitsRead: commits.length,
      byTask: classifyEvidence(commits),
    };
    this.history.set(key, { baseSha, commits, snapshot });
    return snapshot;
  }

  private async commonDir(root: string): Promise<string> {
    const result = await this.run(['rev-parse', '--git-common-dir'], root, SHORT_GIT_TIMEOUT_MS);
    if (result.exitCode !== 0) {
      throw new EvidenceFailure('NOT_A_REPOSITORY', `Not a git repository: ${root}`);
    }
    return path.resolve(root, result.stdout.trim());
  }

  /**
   * Configured default branch (0b.4), else `main`, else `master`: the first
   * that resolves to a commit. `origin/HEAD` can name a deleted remote branch
   * and still resolve as a symbolic ref, so each candidate is verified.
   */
  private async baseBranch(root: string): Promise<{ base: string; baseSha: string }> {
    const head = await this.run(
      ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'],
      root,
      SHORT_GIT_TIMEOUT_MS,
    );
    const configured = head.exitCode === 0 ? head.stdout.trim() : '';
    const candidates = configured === '' ? ['main', 'master'] : [configured, 'main', 'master'];
    for (const candidate of candidates) {
      const probe = await this.run(
        ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`],
        root,
        SHORT_GIT_TIMEOUT_MS,
      );
      const sha = probe.stdout.trim();
      if (probe.exitCode === 0 && sha !== '') return { base: candidate, baseSha: sha };
    }
    throw new EvidenceFailure('NO_BASE_BRANCH', 'No default branch found (origin/HEAD, main or master).');
  }

  private async isAncestor(root: string, older: string, newer: string): Promise<boolean> {
    const result = await this.run(['merge-base', '--is-ancestor', older, newer], root, SHORT_GIT_TIMEOUT_MS);
    return result.exitCode === 0;
  }

  private async log(root: string, range: string): Promise<RawEvidenceCommit[]> {
    const result = await this.run(
      ['log', range, '--no-color', '-i', '--grep=TASK_', '--date=short', EVIDENCE_LOG_FORMAT],
      root,
      EVIDENCE_LOG_TIMEOUT_MS,
      EVIDENCE_LOG_MAX_OUTPUT_BYTES,
    );
    if (result.exitCode !== 0) {
      throw new EvidenceFailure('GIT_FAILED', `git log failed (exit ${result.exitCode}): ${result.stderr.trim()}`);
    }
    return parseEvidenceLog(result.stdout);
  }

  /** A spawn failure (git missing) is `GIT_UNAVAILABLE`; a git timeout is `GIT_FAILED`. */
  private async run(
    args: string[],
    root: string,
    timeoutMs: number,
    maxOutputBytes?: number,
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    const options: ExecGitOptions = {
      timeoutMs,
      priority: 'background',
      spawner: this.spawner ?? undefined,
      ...(maxOutputBytes ? { maxOutputBytes } : {}),
    };
    try {
      return await this.exec(args, root, options);
    } catch (error: unknown) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : '';
      if (code === 'ENOENT') throw new EvidenceFailure('GIT_UNAVAILABLE', 'git is not installed or not on PATH.');
      throw new EvidenceFailure('GIT_FAILED', `git ${args[0]} failed: ${describe(error)}`);
    }
  }

  private warnOnce(root: string, code: GitEvidenceErrorCode, message: string): void {
    if (this.warned.get(root) === code) return;
    this.warned.set(root, code);
    this.logger.warn('[task-specs] git merged evidence unavailable', { root, code, message });
  }
}

/**
 * Task IDs whose strong evidence was added, removed, or kept with a different
 * deciding commit (a view shows `mergedBy`'s SHA and subject, so it must hear
 * when that commit changes).
 */
function changedTaskIds(
  before: ReadonlyMap<string, GitTaskEvidence> | undefined,
  after: ReadonlyMap<string, GitTaskEvidence>,
): string[] {
  const changed: string[] = [];
  for (const [key, evidence] of after) {
    const prior = before?.get(key);
    if (!prior || !sameCommit(prior.mergedBy, evidence.mergedBy)) changed.push(evidence.taskId);
  }
  if (before) {
    for (const [key, evidence] of before) {
      if (!after.has(key)) changed.push(evidence.taskId);
    }
  }
  return changed;
}

function sameCommit(a: GitEvidenceCommit | null, b: GitEvidenceCommit | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.shortSha === b.shortSha && a.subject === b.subject && a.prNumber === b.prNumber;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
