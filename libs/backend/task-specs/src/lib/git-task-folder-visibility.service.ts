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
import { lstat, readFile, stat } from 'node:fs/promises';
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
  isWorktreeBeingRemoved,
  knownWorktreeOwner,
  rememberWorktreeListing,
  worktreeRemovalEpoch,
  type DegradationReporter,
  type ExecGitOptions,
  type ExecGitResult,
  type Logger,
} from '@ptah-extension/vscode-core';
import { parseWorktreeList, type GitWorktreeInfo } from '@ptah-extension/shared';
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

async function fileIdentity(file: string): Promise<string> {
  const value = await stat(file, { bigint: true });
  return `${value.dev}:${value.ino}:${value.birthtimeNs}`;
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
  return specDirsFromWorktrees(parseWorktreeList(stdout));
}

function specDirsFromWorktrees(worktrees: readonly GitWorktreeInfo[]): string[] {
  const dirs = new Set<string>();
  for (const worktree of worktrees) {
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
  private readonly worktreeRefreshInFlight = new Map<
    string,
    Promise<WorktreeTaskFolders>
  >();
  private readonly boardRegistrationInFlight = new Map<
    string,
    ReturnType<GitTaskFolderVisibility['readWorktreeRegistrations']>
  >();
  /** Per root: how many worktree scans have started (the scan's generation). */
  private readonly worktreeScanCount = new Map<string, number>();
  /** Per root: the generation whose result {@link worktreeCache} holds. */
  private readonly worktreePublished = new Map<string, number>();
  private readonly registrationInFlight = new Map<string, Promise<ReadonlySet<string>>>();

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

  async verifyTaskRootRegistration(
    candidate: string,
    openRoots: readonly string[],
  ): Promise<'registered' | 'removed' | 'ordinary'> {
    const epoch = worktreeRemovalEpoch();
    const spelling = pathIdentity(candidate);
    const canonical = await canonicalPath(candidate);
    if (!canonical) return 'removed';
    try {
      const before = await fileIdentity(canonical);
      const result = await this.checkRegistration(canonical, spelling, openRoots, epoch);
      if (await canonicalPath(candidate) !== canonical || await fileIdentity(canonical) !== before
          || worktreeRemovalEpoch() !== epoch) return 'removed';
      return result;
    } catch {
      // degradation-audit: optional-capability — inaccessible roots cannot be admitted.
      return 'removed';
    }
  }

  private async checkRegistration(
    candidate: string,
    spelling: string,
    openRoots: readonly string[],
    epoch: number,
  ): Promise<'registered' | 'removed' | 'ordinary'> {
    try {
      const spelledOwner = knownWorktreeOwner(spelling);
      if (isWorktreeBeingRemoved(spelling) ||
          (spelledOwner !== undefined && knownWorktreeOwner(candidate) !== spelledOwner)) return 'removed';

      let checkout = candidate;
      let owner = knownWorktreeOwner(checkout);
      while (!owner && !await this.hasGitMarker(checkout)) {
        const parent = path.dirname(checkout);
        if (parent === checkout) return 'ordinary';
        checkout = parent;
        owner = knownWorktreeOwner(checkout);
      }
      if (isWorktreeBeingRemoved(checkout) || worktreeRemovalEpoch() !== epoch) return 'removed';

      const marker = path.join(checkout, '.git');
      const roots = await Promise.all(openRoots.map(canonicalPath));
      if (!owner &&
          (checkout !== candidate || roots.includes(checkout)) && (await lstat(marker)).isDirectory()) {
        return 'ordinary';
      }
      const before = await Promise.all([fileIdentity(checkout), fileIdentity(marker)]);
      const gitFile = (await lstat(marker)).isFile() ? await readFile(marker, 'utf8') : undefined;
      const git = await this.checkoutGitDirs(checkout);
      if (!git) return 'removed';
      const linked = git.admin !== git.repository;
      if (owner && (!linked || (await this.checkoutGitDirs(owner))?.repository !== git.repository)) {
        return 'removed';
      }

      // An ordinary open main checkout uses the normal workspace admission path.
      if (!linked &&
          (checkout !== candidate || roots.includes(checkout))) return 'ordinary';

      if (!roots.includes(checkout)) {
        const repositories = await Promise.all(
          roots.filter((root): root is string => root !== null).map(root => this.checkoutGitDirs(root)),
        );
        if (!repositories.some(repo => repo?.repository === git.repository)) {
          return linked ? 'removed' : 'ordinary';
        }
      }

      const adminIdentity = await fileIdentity(git.admin);
      const listing = await this.readRegistration(checkout, git.repository, epoch);
      if (!listing.has(checkout)) return 'removed';

      // A list can still contain an entry for a vanished or replaced directory.
      // The linked admin record must still exist and point back to this checkout.
      if (linked) {
        const backlink = (await readFile(path.join(git.admin, 'gitdir'), 'utf8')).trimEnd();
        const markerPath = await canonicalPath(marker);
        if (!markerPath || await canonicalPath(path.resolve(git.admin, backlink)) !== markerPath ||
            gitFile !== await readFile(marker, 'utf8')) {
          return 'removed';
        }
      }
      const after = await Promise.all([fileIdentity(checkout), fileIdentity(marker), fileIdentity(git.admin)]);
      if (before[0] !== after[0] || before[1] !== after[1] || adminIdentity !== after[2]
          || isWorktreeBeingRemoved(checkout) || worktreeRemovalEpoch() !== epoch) return 'removed';
      return checkout === candidate ? 'registered' : 'ordinary';
    } catch {
      // degradation-audit: optional-capability — failed checkout verification
      // leaves the caller without permission to access the candidate.
      return 'removed';
    }
  }

  private async hasGitMarker(checkout: string): Promise<boolean> {
    try {
      await lstat(path.join(checkout, '.git'));
      return true;
    } catch (error) {
      if (isMissingDirectoryError(error)) return false;
      throw error;
    }
  }

  private async checkoutGitDirs(root: string): Promise<{ admin: string; repository: string } | null> {
    const result = await this.exec(
      ['rev-parse', '--path-format=absolute', '--absolute-git-dir', '--git-common-dir'],
      root,
      this.gitOptions(DEFAULT_GIT_TIMEOUT_MS),
    );
    if (result.exitCode !== 0) return null;
    const [adminPath, commonPath] = result.stdout.trimEnd().split(/\r?\n/);
    if (!adminPath || !commonPath) return null;
    const [admin, repository] = await Promise.all([
      canonicalPath(path.resolve(root, adminPath)),
      canonicalPath(path.resolve(root, commonPath)),
    ]);
    return admin && repository ? { admin, repository } : null;
  }

  private async readRegistration(
    root: string,
    repository: string,
    epoch: number,
  ): Promise<ReadonlySet<string>> {
    const key = `${repository}\0${epoch}`;
    const running = this.registrationInFlight.get(key);
    if (running) return running;
    const scan = this.readWorktreeRegistrations(root, true).then(listing => {
      const eligible = (listing?.checkouts ?? []).filter(({ row }) =>
        !row.prunable && !row.branch.startsWith('chore/task-hygiene-'),
      );
      return new Set(eligible.map(({ key }) => key));
    });
    this.registrationInFlight.set(key, scan);
    try {
      return await scan;
    } finally {
      this.registrationInFlight.delete(key);
    }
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
    const refreshKey = options?.refreshGeneration !== undefined || options?.refresh
      ? JSON.stringify([root, worktreeRemovalEpoch(), options.refreshGeneration])
      : undefined;

    if (refreshKey !== undefined) {
      const running = this.worktreeRefreshInFlight.get(refreshKey);
      if (running) return running;
    } else if (!options?.refresh) {
      const cached = this.worktreeCache.get(root);
      if (cached && Date.now() - cached.at < VISIBILITY_CACHE_TTL_MS) {
        return { ...cached.value, fromCache: true };
      }
      const running = this.worktreeInFlight.get(root);
      if (running) return running;
    }

    const generation = (this.worktreeScanCount.get(root) ?? 0) + 1;
    this.worktreeScanCount.set(root, generation);
    const scan = this.scanWorktrees(root, generation);
    this.worktreeInFlight.set(root, scan);
    if (refreshKey !== undefined) this.worktreeRefreshInFlight.set(refreshKey, scan);
    try {
      return await scan;
    } finally {
      if (refreshKey !== undefined) this.worktreeRefreshInFlight.delete(refreshKey);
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

    const key = JSON.stringify([root, worktreeRemovalEpoch()]);
    let running = this.boardRegistrationInFlight.get(key);
    if (!running) {
      running = this.readWorktreeRegistrations(root).finally(() => {
        this.boardRegistrationInFlight.delete(key);
      });
      this.boardRegistrationInFlight.set(key, running);
    }
    const listing = await running;
    for (const { row } of listing?.checkouts ?? []) {
      if ((await canonicalPath(row.path)) === canonicalTarget) {
        return { path: row.path, branch: branchOrNull(row.branch), isMain: row.isMain };
      }
    }
    return null;
  }

  private async readWorktreeRegistrations(
    root: string,
    nulDelimited = false,
  ): Promise<{
    rows: readonly GitWorktreeInfo[];
    checkouts: readonly { row: GitWorktreeInfo; key: string }[];
  } | null> {
    const stdout = await this.worktreeListOutput(root, undefined, nulDelimited);
    if (stdout === null) return null;
    const rows = parseWorktreeList(stdout);
    const listed = rows.filter((row) => row.path !== '' && !row.isBare);
    const keys = await Promise.all(listed.map((row) => pathKey(row.path)));
    await rememberWorktreeListing(listed, keys);
    return { rows, checkouts: listed.map((row, index) => ({ row, key: keys[index] })) };
  }

  /**
   * The worktree half of the scan only: `git worktree list` plus one
   * `.ptah/specs` read per other worktree. No `fetch`, no `ls-tree`.
   */
  private async scanWorktrees(
    root: string,
    generation: number,
  ): Promise<WorktreeTaskFolders> {
    const epoch = worktreeRemovalEpoch();
    const listing = await this.readWorktreeRegistrations(root);
    if (listing === null) {
      const value: WorktreeTaskFolders = { listed: false, worktrees: [] };
      this.publishWorktrees(root, generation, value);
      return value;
    }

    // The open checkout is excluded by canonical identity (realpath), not by
    // spelling: opened through a symlink or junction, git still lists its
    // real path, which must not be reported as another worktree (PR #1703).
    const ownKey = await pathKey(root);
    const main = listing.rows.find((row) => row.isMain);
    const others = listing.checkouts.filter(({ key }) => key !== ownKey);
    const worktrees = await mapWithConcurrency(
      others,
      SCAN_CONCURRENCY,
      async ({ row: worktree }): Promise<WorktreeTaskFolderEntry> => {
        const live = !worktree.prunable && (worktree.isMain ||
          (main && await this.matchesLinkedCheckout(worktree.path, main.path)));
        const folderNames = live && epoch === worktreeRemovalEpoch() && !isWorktreeBeingRemoved(worktree.path)
          ? await this.readSpecsDir(path.join(worktree.path, '.ptah', 'specs'))
          : null;
        const entry = {
          path: worktree.path,
          branch: branchOrNull(worktree.branch),
          isMain: worktree.isMain,
        };
        // A failed read is not "no folders": the link resolver must not call
        // a task missing on the strength of a worktree it could not read.
        return folderNames === null
          ? { ...entry, folderNames: [], unreadable: true }
          : { ...entry, folderNames };
      },
    );
    const value: WorktreeTaskFolders = { listed: true, worktrees };
    this.publishWorktrees(root, generation, value);
    return value;
  }

  /** A delayed inventory must not inspect a replacement directory at a listed path. */
  private async matchesLinkedCheckout(root: string, main: string): Promise<boolean> {
    const marker = path.join(root, '.git');
    try {
      const pointer = (await this.fs.readFile(marker)).trimEnd();
      if (!pointer.startsWith('gitdir: ')) return false;
      const admin = path.resolve(root, pointer.slice(8));
      const parent = path.dirname(admin);
      if (path.basename(parent) !== 'worktrees') return false;
      const common = await pathKey(path.dirname(parent));
      if (common !== await pathKey(path.join(main, '.git')) && common !== await pathKey(main)) {
        // The primary checkout may itself have a separate Git directory.
        const mainPointer = (await this.fs.readFile(path.join(main, '.git'))).trimEnd();
        if (!mainPointer.startsWith('gitdir: ') ||
            common !== await pathKey(path.resolve(main, mainPointer.slice(8)))) return false;
      }
      const backlink = (await this.fs.readFile(path.join(admin, 'gitdir'))).trimEnd();
      return await pathKey(path.resolve(admin, backlink)) === await pathKey(marker);
    } catch {
      // degradation-audit: optional-capability - fail closed: an unreadable checkout contributes no trusted task folders.
      return false;
    }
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
    if (stdout === null) return null;
    const rows = parseWorktreeList(stdout);
    const checkouts = rows.filter((row) => row.path !== '' && !row.isBare);
    // degradation-audit: reported — provenance is independent of allocation's deadline-bound scan.
    void rememberWorktreeListing(checkouts).catch((error: unknown) => {
      this.logger.warn('[task-specs] could not record worktree provenance', {
        error: describe(error),
      });
    });
    return specDirsFromWorktrees(rows);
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
    nulDelimited = false,
  ): Promise<string | null> {
    return this.tracePhase(options, 'gitDiscovery', async () => {
      try {
        const result = await withinVisibilityDeadline(
          options,
          'gitDiscovery',
          () =>
            this.exec(
              nulDelimited ? ['worktree', 'list', '--porcelain', '-z'] : ['worktree', 'list', '--porcelain'],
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
