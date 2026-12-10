/**
 * The git-backed implementation of {@link ITaskFolderVisibility} — one of the
 * two places in the task-spec subsystem that talk to git (TASK_2026_403); the
 * other is the read-only `GitMergedEvidenceService` (TASK_2026_2412 0b/0d).
 *
 * It answers "which `TASK_*` folder names exist outside this checkout?" from
 * two independent sources:
 *
 *  1. **Sibling worktrees** — `git worktree list --porcelain`, then one
 *     `readDirectory` on each worktree's `.ptah/specs`. `.ptah/**` is
 *     gitignored, so a sibling worktree's folders exist only on disk and the
 *     remote half below cannot see them.
 *  2. **`origin/main`** — a best-effort `git fetch` followed by `git ls-tree`.
 *     A task filed on a branch that was pushed but never merged into this
 *     checkout is invisible any other way.
 *
 * The two sources run concurrently, and the worktree reads run with a bounded
 * concurrency, because a sequential scan of many worktrees took tens of
 * seconds on the `create` path (TASK_2026_2181). Concurrent callers for one
 * root share one scan.
 *
 * ## Nothing here throws
 *
 * This runs on the `create` path. Every step is independently guarded and
 * contributes NOTHING on failure, because a degraded view costs a contended id
 * (which the exclusive-`mkdir` claim then resolves) while a thrown error costs
 * the user their task. The five branches, each pinned by a spec:
 *
 *  - `worktree list` fails → no worktree contribution AND the remote steps are
 *    skipped, since a directory that is not a repository cannot have
 *    `origin/main` either.
 *  - `fetch` fails or times out (offline, no `origin`, a credential prompt) →
 *    CONTINUE to `ls-tree` against whatever `origin/main` already points at. A
 *    stale remote view is strictly better than none.
 *  - `ls-tree` fails (no `origin/main` ref) → no remote contribution.
 *  - One worktree's `readDirectory` fails (a deleted worktree still listed, a
 *    permission error) → that worktree alone contributes nothing.
 */
import * as path from 'path';
import { inject, injectable } from 'tsyringe';
import {
  FileType,
  PLATFORM_TOKENS,
  type IFileSystemProvider,
  type IProcessSpawner,
} from '@ptah-extension/platform-core';
import {
  DEFAULT_GIT_TIMEOUT_MS,
  TOKENS,
  execGit,
  type DegradationReporter,
  type ExecGitOptions,
  type ExecGitResult,
  type Logger,
} from '@ptah-extension/vscode-core';
import { parseWorktreeList } from '@ptah-extension/shared';
import { normalizeWorkspaceRoot } from './normalize-workspace-root';
import { canonicalPath, pathIdentity } from './canonical-path';
import type {
  DescribeWorktreesOptions,
  ITaskFolderVisibility,
  WorktreeTaskFolderEntry,
  WorktreeTaskFolders,
} from './task-folder-visibility.port';

type WorktreeRegistration = Pick<WorktreeTaskFolderEntry, 'path' | 'branch' | 'isMain'>;

/** How long one workspace's union is reused before git is consulted again. */
export const VISIBILITY_CACHE_TTL_MS = 60_000;
const SCAN_CONCURRENCY = 8;

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  visit: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await visit(items[index]);
    }
  }));
  return results;
}

/**
 * The fetch gets its own, shorter budget than the other two steps.
 *
 * It is the only step that touches the network and the only one that can hang
 * on a credential prompt, and its result is optional by construction — the
 * `ls-tree` that follows reads whatever `origin/main` already points at.
 */
export const FETCH_TIMEOUT_MS = 5_000;

/**
 * Mirror of `SDK_TOKENS.SDK_PROCESS_SPAWNER`
 * (`libs/backend/agent-sdk/src/lib/di/tokens.ts`), referenced by symbol
 * description so `task-specs` gains no `agent-sdk` dependency edge.
 *
 * Injected `{isOptional: true}`: only the Electron host binds a spawner
 * (`apps/ptah-electron/src/di/phase-4-handlers.ts`), and VS Code and the CLI
 * take `execGit`'s documented inline path unchanged.
 *
 * **A typo here does NOT fail loudly** — the optional injection resolves `null`
 * and every git call silently runs `CreateProcessW` inline on the Electron main
 * thread, which is exactly the freeze the off-thread spawner exists to prevent.
 * `git-task-folder-visibility.service.spec.ts` pins this description as a
 * string literal for that reason.
 */
export const SDK_PROCESS_SPAWNER_TOKEN = Symbol.for('SdkProcessSpawner');

/**
 * Injectable seam for the git invocation.
 *
 * `registerTaskSpecsServices` binds this token to the imported {@link execGit};
 * tests may replace it with a fake. It exists as a token rather than a bare
 * defaulted parameter because tsyringe reads `design:paramtypes` for EVERY
 * constructor parameter and would try to resolve an undecorated function-typed
 * one as a class.
 */
export const VISIBILITY_EXEC_GIT_TOKEN = Symbol.for(
  'TaskSpecsVisibilityExecGit',
);

/** The one shape this service needs from {@link execGit}. */
export type ExecGitFn = (
  args: string[],
  cwd: string,
  options?: ExecGitOptions,
) => Promise<ExecGitResult>;

/** Create-only deadline and correlation data. Ordinary scans are unchanged. */
export interface TaskVisibilityCreateOptions {
  readonly requestId: string;
  readonly preClaimDeadlineMs: number;
}

const TASK_VISIBILITY_TIMEOUT = 'TASK_CREATE_TIMEOUT';

function visibilityTimeout(
  options: TaskVisibilityCreateOptions,
  phase: string,
): Error {
  const error = new Error(
    `Task create timed out during ${phase}; no task folder was claimed.`,
  );
  error.name = TASK_VISIBILITY_TIMEOUT;
  Object.assign(error, {
    code: TASK_VISIBILITY_TIMEOUT,
    phase,
    deadlineMs: options.preClaimDeadlineMs,
    outcome: 'no-claim',
  });
  return error;
}

function isVisibilityTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.name === TASK_VISIBILITY_TIMEOUT &&
    (error as Error & { code?: string }).code === TASK_VISIBILITY_TIMEOUT
  );
}

/** Bound a create-specific wait even when the collaborator ignores Git options. */
async function withinVisibilityDeadline<T>(
  options: TaskVisibilityCreateOptions | undefined,
  phase: string,
  wait: () => Promise<T>,
  optionalBudgetMs?: number,
): Promise<T> {
  if (!options) return wait();
  const remaining = options.preClaimDeadlineMs - Date.now();
  if (remaining <= 0) throw visibilityTimeout(options, phase);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(
        optionalBudgetMs !== undefined && optionalBudgetMs < remaining
          ? new Error(`Optional ${phase} budget expired`)
          : visibilityTimeout(options, phase),
      ),
      Math.min(remaining, optionalBudgetMs ?? remaining),
    );
    timer.unref?.();
  });
  try {
    return await Promise.race([wait(), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Every degradation this service can report.
 *
 * A closed union rather than a bare `string`, so an interpolated code — the one
 * thing `DegradationReporter`'s contract forbids, because it mints a fresh
 * bucket per failure — is a compile error rather than a convention.
 */
type VisibilityDegradationCode =
  | 'task-visibility.worktree-list-failed'
  | 'task-visibility.fetch-failed'
  | 'task-visibility.ls-tree-failed'
  | 'task-visibility.worktree-scan-failed';

interface CacheEntry {
  readonly at: number;
  readonly names: readonly string[];
}

interface WorktreeCacheEntry {
  readonly at: number;
  readonly value: WorktreeTaskFolders;
}

/**
 * `parseWorktreeList` reports a detached HEAD as `'HEAD (detached)'` and a
 * missing branch line as `'HEAD'`; neither names a branch.
 */
function branchOrNull(branch: string): string | null {
  return branch === 'HEAD' || branch === 'HEAD (detached)' ? null : branch;
}

/**
 * A checkout's identity: its realpath when it resolves, else its normalised
 * spelling (a listed worktree that was deleted from disk still compares).
 */
async function pathKey(value: string): Promise<string> {
  return (await canonicalPath(value)) ?? pathIdentity(value);
}

/**
 * Confirmed absence of a directory: Node's `ENOENT`/`ENOTDIR` and
 * `vscode.workspace.fs`'s `FileNotFound`/`FileNotADirectory`. Any other
 * failure (`EACCES`, `EPERM`, an uncoded error) is a read that did not happen.
 */
function isMissingDirectoryError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return (
    code === 'ENOENT' ||
    code === 'ENOTDIR' ||
    code === 'FileNotFound' ||
    code === 'FileNotADirectory'
  );
}

/**
 * `git ls-tree --name-only -z origin/main .ptah/specs/` → the task folder names.
 *
 * `-z` is NUL-separated, not newline-separated, so a path is safe to split on
 * regardless of what it contains. The pathspec is non-recursive, so every entry
 * is `.ptah/specs/<name>` — the segment after the last `/` is the folder name.
 * Entries that are not task folders (a `registry.md` sitting beside them) are
 * dropped by the `TASK_` prefix test.
 */
export function specFolderNamesFromLsTree(stdout: string): string[] {
  const names: string[] = [];
  for (const entry of stdout.split('\0')) {
    if (entry.length === 0) continue;
    const name = entry.slice(entry.lastIndexOf('/') + 1);
    if (name.startsWith('TASK_')) names.push(name);
  }
  return names;
}

/**
 * `git worktree list --porcelain` → each worktree's `.ptah/specs` directory.
 *
 * Parsing is delegated to `parseWorktreeList` in `@ptah-extension/shared` —
 * there must not be a second porcelain parser in this repository. Git prints
 * forward-slashed Windows paths (`worktree D:/projects/ptah-extension`);
 * `path.join` normalises them to the separator the file-system provider uses.
 */
export function specDirsFromWorktreeList(stdout: string): string[] {
  const dirs = new Set<string>();
  for (const worktree of parseWorktreeList(stdout)) {
    if (!worktree.path) continue;
    dirs.add(path.join(worktree.path, '.ptah', 'specs'));
  }
  return [...dirs];
}

@injectable()
export class GitTaskFolderVisibility implements ITaskFolderVisibility {
  private readonly exec: ExecGitFn;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<readonly string[]>>();
  private readonly worktreeCache = new Map<string, WorktreeCacheEntry>();
  private readonly worktreeInFlight = new Map<
    string,
    Promise<WorktreeTaskFolders>
  >();
  private readonly registrationInFlight = new Map<
    string,
    Promise<readonly WorktreeRegistration[] | null>
  >();
  /** Per root: how many worktree scans have started (the scan's generation). */
  private readonly worktreeScanCount = new Map<string, number>();
  /** Per root: the generation whose result {@link worktreeCache} holds. */
  private readonly worktreePublished = new Map<string, number>();

  constructor(
    @inject(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER)
    private readonly fs: IFileSystemProvider,
    @inject(TOKENS.LOGGER)
    private readonly logger: Logger,
    @inject(SDK_PROCESS_SPAWNER_TOKEN, { isOptional: true })
    private readonly spawner: IProcessSpawner | null = null,
    /**
     * Optional because `registerTaskSpecsServices` does not register it — the
     * reporter is bound by `vscode-core`'s platform-agnostic registration,
     * which a bare test container will not have run.
     */
    @inject(TOKENS.DEGRADATION_REPORTER, { isOptional: true })
    private readonly degradation: DegradationReporter | null = null,
    @inject(VISIBILITY_EXEC_GIT_TOKEN)
    exec: ExecGitFn = execGit,
  ) {
    this.exec = exec;
  }

  async listBeyondWorkspace(
    workspaceRoot: string,
    options?: TaskVisibilityCreateOptions,
  ): Promise<readonly string[]> {
    const root = normalizeWorkspaceRoot(workspaceRoot);

    const cached = this.cache.get(root);
    if (cached && Date.now() - cached.at < VISIBILITY_CACHE_TTL_MS) {
      return cached.names;
    }
    const running = this.inFlight.get(root);
    if (running) {
      return withinVisibilityDeadline(options, 'visibility', () => running);
    }

    const scan = this.scanBeyondWorkspace(root, options);
    this.inFlight.set(root, scan);
    try {
      return await scan;
    } finally {
      this.inFlight.delete(root);
    }
  }

  async describeWorktrees(
    workspaceRoot: string,
    options?: DescribeWorktreesOptions,
  ): Promise<WorktreeTaskFolders> {
    const root = normalizeWorkspaceRoot(workspaceRoot);

    if (!options?.refresh) {
      const cached = this.worktreeCache.get(root);
      if (cached && Date.now() - cached.at < VISIBILITY_CACHE_TTL_MS) {
        return cached.value;
      }
      const running = this.worktreeInFlight.get(root);
      if (running) return running;
    }

    const generation = (this.worktreeScanCount.get(root) ?? 0) + 1;
    this.worktreeScanCount.set(root, generation);
    const scan = this.scanWorktrees(root, generation);
    this.worktreeInFlight.set(root, scan);
    try {
      return await scan;
    } finally {
      // A refresh that overlapped an older scan must not drop the newer entry.
      if (this.worktreeInFlight.get(root) === scan) {
        this.worktreeInFlight.delete(root);
      }
    }
  }

  async findWorktreeRegistration(
    workspaceRoot: string,
    canonicalTarget: string,
    options?: DescribeWorktreesOptions,
  ): Promise<WorktreeRegistration | null> {
    const root = normalizeWorkspaceRoot(workspaceRoot);
    const cached = options?.refresh ? undefined : this.worktreeCache.get(root);
    if (cached && Date.now() - cached.at < VISIBILITY_CACHE_TTL_MS) {
      for (const entry of cached.value.worktrees) {
        if ((await canonicalPath(entry.path)) === canonicalTarget) return entry;
      }
    }

    let running = this.registrationInFlight.get(root);
    if (!running) {
      running = this.readWorktreeRegistrations(root).finally(() => {
        this.registrationInFlight.delete(root);
      });
      this.registrationInFlight.set(root, running);
    }
    for (const entry of (await running) ?? []) {
      if ((await canonicalPath(entry.path)) === canonicalTarget) return entry;
    }
    return null;
  }

  private async readWorktreeRegistrations(
    root: string,
  ): Promise<readonly WorktreeRegistration[] | null> {
    const stdout = await this.worktreeListOutput(root);
    if (stdout === null) return null;
    return parseWorktreeList(stdout)
      .filter((worktree) => worktree.path !== '' && !worktree.isBare)
      .map(({ path, branch, isMain }) => ({ path, branch: branchOrNull(branch), isMain }));
  }

  /**
   * The worktree half of the scan only: `git worktree list` plus one
   * `.ptah/specs` read per other worktree. No `fetch`, no `ls-tree`.
   */
  private async scanWorktrees(
    root: string,
    generation: number,
  ): Promise<WorktreeTaskFolders> {
    const listed = await this.readWorktreeRegistrations(root);
    if (listed === null) {
      const value: WorktreeTaskFolders = { listed: false, worktrees: [] };
      this.publishWorktrees(root, generation, value);
      return value;
    }

    // The open checkout is excluded by canonical identity (realpath), not by
    // spelling: opened through a symlink or junction, git still lists its
    // real path, which must not be reported as another worktree (PR #1703).
    const ownKey = await pathKey(root);
    const listedKeys = await Promise.all(
      listed.map((worktree) => pathKey(worktree.path)),
    );
    const others = listed.filter((_, i) => listedKeys[i] !== ownKey);
    const worktrees = await mapWithConcurrency(
      others,
      SCAN_CONCURRENCY,
      async (worktree): Promise<WorktreeTaskFolderEntry> => {
        const folderNames = await this.readSpecsDir(
          path.join(worktree.path, '.ptah', 'specs'),
        );
        // A failed read is not "no folders": the link resolver must not call
        // a task missing on the strength of a worktree it could not read.
        return folderNames === null
          ? { ...worktree, folderNames: [], unreadable: true }
          : { ...worktree, folderNames };
      },
    );
    const value: WorktreeTaskFolders = { listed: true, worktrees };
    this.publishWorktrees(root, generation, value);
    return value;
  }

  /**
   * Cache a finished scan unless a NEWER scan of the same root has already
   * published. Scans overlap (a refresh does not wait for a cached-path scan),
   * and an older one that finishes last would otherwise replace a fresher
   * worktree list with its stale one under a fresh timestamp.
   */
  private publishWorktrees(
    root: string,
    generation: number,
    value: WorktreeTaskFolders,
  ): void {
    if ((this.worktreePublished.get(root) ?? 0) > generation) return;
    this.worktreePublished.set(root, generation);
    this.worktreeCache.set(root, { at: Date.now(), value });
  }

  private async scanBeyondWorkspace(
    root: string,
    options?: TaskVisibilityCreateOptions,
  ): Promise<readonly string[]> {
    const started = performance.now();

    const names = new Set<string>();
    const specDirs = await this.worktreeSpecDirs(root, options);
    const discoveryMs = performance.now() - started;
    let siblingScanMs = 0;
    let fetchMs = 0;
    let lsTreeMs = 0;

    // `null` means the directory is not a git worktree at all, so both the
    // per-worktree scan and the `origin/main` read below are unreachable.
    if (specDirs !== null) {
      const ownSpecs = path.resolve(root, '.ptah', 'specs');
      // `path.relative` preserves the existing own-worktree exclusion.
      const siblings = specDirs.filter(
        (dir) => path.relative(path.resolve(dir), ownSpecs) !== '',
      );
      const siblingScan = this.tracePhase(options, 'siblingScan', async () => {
        const siblingStarted = performance.now();
        try {
          return await mapWithConcurrency(
            siblings,
            SCAN_CONCURRENCY,
            (dir) => this.scanSpecsDir(dir, options),
          );
        } finally {
          siblingScanMs = performance.now() - siblingStarted;
        }
      });
      const remoteScan = (async () => {
        // A failed fetch still leaves a usable (if stale) origin/main.
        const fetchStarted = performance.now();
        try {
          await this.fetchOriginMain(root, options);
        } finally {
          fetchMs = performance.now() - fetchStarted;
        }
        const treeStarted = performance.now();
        try {
          return await this.remoteSpecFolderNames(root, options);
        } finally {
          lsTreeMs = performance.now() - treeStarted;
        }
      })();
      const [siblingNames, remoteNames] = await Promise.all([
        siblingScan,
        remoteScan,
      ]);
      for (const group of siblingNames) {
        for (const name of group) names.add(name);
      }
      for (const name of remoteNames) names.add(name);
    }

    const result = [...names];
    this.cache.set(root, { at: Date.now(), names: result });
    const totalMs = performance.now() - started;
    const metrics = {
      gitDiscoveryMs: Math.round(discoveryMs),
      siblingScanMs: Math.round(siblingScanMs),
      fetchMs: Math.round(fetchMs),
      lsTreeMs: Math.round(lsTreeMs),
      totalMs: Math.round(totalMs),
      siblings: specDirs?.length ?? 0,
      folders: names.size,
      scanConcurrency: SCAN_CONCURRENCY,
    };
    this.logTiming(totalMs, metrics);
    return result;
  }

  private async tracePhase<T>(
    options: TaskVisibilityCreateOptions | undefined,
    phase: string,
    run: () => Promise<T>,
  ): Promise<T> {
    if (!options) return run();
    const started = Date.now();
    this.logPhase(options, phase, 'start', started);
    try {
      const result = await run();
      this.logPhase(options, phase, 'end', started, 'ok');
      return result;
    } catch (error: unknown) {
      this.logPhase(
        options,
        phase,
        'end',
        started,
        isVisibilityTimeout(error) ? 'timeout' : 'error',
      );
      throw error;
    }
  }

  private logPhase(
    options: TaskVisibilityCreateOptions,
    phase: string,
    event: 'start' | 'end',
    started: number,
    outcome?: 'ok' | 'timeout' | 'error',
  ): void {
    try {
      const now = Date.now();
      this.logger.info('[task-specs] task create phase', {
        requestId: options.requestId,
        phase,
        event,
        startedAt: new Date(started).toISOString(),
        endedAt: event === 'end' ? new Date(now).toISOString() : undefined,
        durationMs: event === 'end' ? now - started : undefined,
        deadlineMs: options.preClaimDeadlineMs,
        outcome,
      });
    } catch {
      // Phase tracing is diagnostic and must not change task creation.
    }
  }

  /** Diagnostic only: a log failure must not reject a task create. */
  private logTiming(totalMs: number, metrics: Record<string, number>): void {
    try {
      if (totalMs >= 2000) this.logger.warn('[task-specs] visibility timing', metrics);
      else if (totalMs >= 250) this.logger.info('[task-specs] visibility timing', metrics);
      else this.logger.debug('[task-specs] visibility timing', metrics);
    } catch {
      // degradation-audit: optional-capability — the timing line is diagnostic;
      // the logger itself failed, so there is no channel to report it on.
    }
  }

  /**
   * @returns the sibling `.ptah/specs` directories, or `null` when git could
   *   not answer at all — which is also the signal to skip the remote steps.
   */
  private async worktreeSpecDirs(
    root: string,
    options?: TaskVisibilityCreateOptions,
  ): Promise<string[] | null> {
    const stdout = await this.worktreeListOutput(root, options);
    return stdout === null ? null : specDirsFromWorktreeList(stdout);
  }

  /**
   * Raw `git worktree list --porcelain` output — the one worktree discovery
   * shared by {@link listBeyondWorkspace} and {@link describeWorktrees}.
   *
   * @returns `null` when git could not answer (reported as
   *   `task-visibility.worktree-list-failed`).
   */
  private async worktreeListOutput(
    root: string,
    options?: TaskVisibilityCreateOptions,
  ): Promise<string | null> {
    return this.tracePhase(options, 'gitDiscovery', async () => {
      try {
        const result = await withinVisibilityDeadline(
          options,
          'gitDiscovery',
          () =>
            this.exec(
              ['worktree', 'list', '--porcelain'],
              root,
              this.gitOptions(DEFAULT_GIT_TIMEOUT_MS, options, 'gitDiscovery'),
            ),
        );
        if (result.exitCode === 0) return result.stdout;
        this.degrade(
          'task-visibility.worktree-list-failed',
          'Could not list git worktrees; task ids see this checkout only.',
          `exit ${result.exitCode}: ${result.stderr.trim()}`,
        );
        return null;
      } catch (error: unknown) {
        // degradation-audit: reported — task-visibility.worktree-list-failed; git
        // is absent or this workspace is not a repository, so no cross-checkout
        // view exists and allocation falls back to the local folder scan.
        if (isVisibilityTimeout(error)) throw error;
        if (
          options && error instanceof Error && 'code' in error &&
          (error.code === 'GIT_QUEUE_DEADLINE' || error.code === 'GIT_TIMEOUT')
        ) {
          throw visibilityTimeout(options, 'gitDiscovery');
        }
        this.degrade(
          'task-visibility.worktree-list-failed',
          'Could not list git worktrees; task ids see this checkout only.',
          describe(error),
        );
        return null;
      }
    });
  }

  /** Best effort — the caller continues against the stale ref either way. */
  private async fetchOriginMain(
    root: string,
    options?: TaskVisibilityCreateOptions,
  ): Promise<void> {
    return this.tracePhase(options, 'gitFetch', async () => {
      try {
        const git = this.gitOptions(FETCH_TIMEOUT_MS, options, 'gitFetch');
        const signal = options ? AbortSignal.timeout(git.timeoutMs ?? FETCH_TIMEOUT_MS) : undefined;
        const result = await withinVisibilityDeadline(
          options,
          'gitFetch',
          () =>
            this.exec(
              ['fetch', '--quiet', 'origin', 'main'],
              root,
              { ...git, signal },
            ),
          FETCH_TIMEOUT_MS,
        );
        if (result.exitCode === 0) return;
        this.degrade(
          'task-visibility.fetch-failed',
          'Could not refresh origin/main; reading the task folders it last pointed at.',
          `exit ${result.exitCode}: ${result.stderr.trim()}`,
        );
      } catch (error: unknown) {
        // degradation-audit: reported — task-visibility.fetch-failed; offline, no
        // `origin`, or a credential prompt timed the fetch out. The `ls-tree`
        // that follows still reads the ref this checkout already has.
        if (isVisibilityTimeout(error)) throw error;
        if (options && Date.now() >= options.preClaimDeadlineMs) {
          throw visibilityTimeout(options, 'gitFetch');
        }
        this.degrade(
          'task-visibility.fetch-failed',
          'Could not refresh origin/main; reading the task folders it last pointed at.',
          describe(error),
        );
      }
    });
  }

  private async remoteSpecFolderNames(
    root: string,
    options?: TaskVisibilityCreateOptions,
  ): Promise<string[]> {
    return this.tracePhase(options, 'gitTree', async () => {
      try {
        const result = await withinVisibilityDeadline(
          options,
          'gitTree',
          () =>
            this.exec(
              ['ls-tree', '--name-only', '-z', 'origin/main', '.ptah/specs/'],
              root,
              this.gitOptions(DEFAULT_GIT_TIMEOUT_MS, options, 'gitTree'),
            ),
        );
        if (result.exitCode === 0) {
          return specFolderNamesFromLsTree(result.stdout);
        }
        this.degrade(
          'task-visibility.ls-tree-failed',
          'Could not read the task folders on origin/main.',
          `exit ${result.exitCode}: ${result.stderr.trim()}`,
        );
        return [];
      } catch (error: unknown) {
        // degradation-audit: reported — task-visibility.ls-tree-failed; there is
        // no `origin/main` ref in this repository, so the remote half of the
        // union contributes nothing and allocation uses the worktrees alone.
        if (isVisibilityTimeout(error)) throw error;
        if (
          options && error instanceof Error && 'code' in error &&
          (error.code === 'GIT_QUEUE_DEADLINE' || error.code === 'GIT_TIMEOUT')
        ) {
          throw visibilityTimeout(options, 'gitTree');
        }
        this.degrade(
          'task-visibility.ls-tree-failed',
          'Could not read the task folders on origin/main.',
          describe(error),
        );
        return [];
      }
    });
  }

  /**
   * One worktree's `.ptah/specs`. A failure isolates to that worktree and
   * contributes nothing: allocation only needs a best-effort hint.
   */
  private async scanSpecsDir(
    specsDir: string,
    options?: TaskVisibilityCreateOptions,
  ): Promise<string[]> {
    return (await this.readSpecsDir(specsDir, options)) ?? [];
  }

  /**
   * One worktree's `.ptah/specs` folder names; `[]` only when the read
   * confirms the directory is absent, and `null` when it could not be read
   * (reported as `task-visibility.worktree-scan-failed`).
   *
   * No `exists()` pre-check: the Electron and CLI providers answer `false`
   * for an access failure too (an ancestor that denies traversal), which
   * would turn an unreadable worktree into "no folders" (PR #1703 review).
   */
  private async readSpecsDir(
    specsDir: string,
    options?: TaskVisibilityCreateOptions,
  ): Promise<string[] | null> {
    try {
      const entries = await withinVisibilityDeadline(
        options,
        'siblingScan',
        () => this.fs.readDirectory(specsDir),
      );
      return entries
        .filter((entry) => entry.type === FileType.Directory)
        .map((entry) => entry.name);
    } catch (error: unknown) {
      // degradation-audit: reported — task-visibility.worktree-scan-failed; a
      // listed-but-deleted worktree or an unreadable directory contributes
      // nothing while every other worktree in the list is unaffected.
      if (isVisibilityTimeout(error)) throw error;
      // A worktree with no `.ptah/specs` (or a listed worktree deleted from
      // disk) has no task folders; that is an answer, not a failure.
      if (isMissingDirectoryError(error)) return [];
      this.degrade(
        'task-visibility.worktree-scan-failed',
        'Could not read a sibling worktree\u2019s task folders.',
        `${specsDir}: ${describe(error)}`,
      );
      return null;
    }
  }

  private gitOptions(
    timeoutMs: number,
    options?: TaskVisibilityCreateOptions,
    phase = 'visibility',
  ): ExecGitOptions {
    if (!options) {
      return { timeoutMs, spawner: this.spawner ?? undefined };
    }
    const remaining = options.preClaimDeadlineMs - Date.now();
    if (remaining <= 0) throw visibilityTimeout(options, phase);
    return {
      timeoutMs: Math.max(1, Math.min(timeoutMs, remaining)),
      queueDeadline: phase === 'gitFetch'
        ? Math.min(options.preClaimDeadlineMs, Date.now() + FETCH_TIMEOUT_MS)
        : options.preClaimDeadlineMs,
      spawner: this.spawner ?? undefined,
    };
  }

  /**
   * One `logger.warn` naming the step, plus ONE degradation report.
   *
   * `code` is typed as {@link VisibilityDegradationCode}, so every caller
   * passes a string literal and an interpolated code cannot compile.
   */
  private degrade(
    code: VisibilityDegradationCode,
    summary: string,
    detail: string,
  ): void {
    this.logger.warn(`[task-specs] ${code}`, { detail });
    this.degradation?.report({
      source: 'workspace',
      code,
      severity: 'degraded',
      summary,
      detail,
    });
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
