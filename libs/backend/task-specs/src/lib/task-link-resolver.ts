/**
 * Where does a session's linked task folder live? (TASK_2026_2412 Comp 18, S1)
 *
 * A task lives only in its worktree until its branch merges, because
 * `.ptah/**` is gitignored. Asking only the open folder's index therefore
 * reported "Task folder not found" for every task still in flight. This
 * resolver searches, per link: the session's own worktree, the repository's
 * other registered worktrees, then the open (main) root. Two exceptions put
 * the open root first: when git no longer lists the session's worktree
 * (removed after merge, S1.5), because it is the authority for a merged task;
 * and when the session's worktree IS the open root, because that is the
 * session's own copy.
 *
 * Both `session:list` and `session:getOrganization` use it, so the sidebar and
 * the inspector agree (D16).
 *
 * Cost per call, whatever the number of links: one `index.list(workspaceRoot)`
 * (as before), one `describeWorktrees(workspaceRoot)` (local, 60 s cache), a
 * second, refreshed listing when a link resolves to a worktree, is missing or
 * answered from main because its session worktree is not listed, and
 * at most one `realpath` per distinct path.
 * A worktree "has" a task when its `.ptah/specs` folder names, from that same
 * scan, contain the id. No worktree root is ever indexed or started.
 */
import { inject, injectable } from 'tsyringe';
import { TOKENS, worktreeRemovalEpoch, type Logger } from '@ptah-extension/vscode-core';
import type {
  SessionTaskLinkMissing,
  SessionTaskLinkResolution,
  TaskLinkLookup,
} from '@ptah-extension/shared';
import { canonicalPath, pathIdentity } from './canonical-path';
import {
  TASK_FOLDER_VISIBILITY_TOKEN,
  type DescribeWorktreesOptions,
  type ITaskFolderVisibility,
  type WorktreeTaskFolderEntry,
  type WorktreeTaskFolders,
} from './task-folder-visibility.port';
import type { TaskIndexService } from './task-index.service';
import { TASK_SPECS_TOKENS } from './di/tokens';

/** One link to resolve: the task id and the linking session's worktree. */
export interface TaskLinkRequest {
  readonly taskId: string;
  readonly sessionWorktreePath: string | null;
}

/**
 * Branch prefix of task-hygiene batch worktrees. They deliver doctor batches;
 * they are not where a task is worked on, so they never answer a link.
 */
const HYGIENE_BRANCH_PREFIX = 'chore/task-hygiene-';

function linkKey(taskId: string, sessionWorktreePath: string | null): string {
  return `${sessionWorktreePath ?? ''}\0${taskId}`;
}

@injectable()
export class TaskLinkResolver {
  constructor(
    @inject(TASK_SPECS_TOKENS.TASK_INDEX_SERVICE)
    private readonly index: Pick<TaskIndexService, 'list'>,
    @inject(TASK_FOLDER_VISIBILITY_TOKEN)
    private readonly visibility: ITaskFolderVisibility,
    @inject(TOKENS.LOGGER)
    private readonly logger: Logger,
  ) {}

  /**
   * Resolve every link of one page. Never throws.
   *
   * The returned lookup answers `{ missing: true, searchedWorktrees }` only
   * when every candidate was read and none holds the folder; a resolution
   * (with `otherWorktreeCount` / `otherWorktrees` when other readable,
   * eligible worktrees also hold the id on a complete scan) when it was found;
   * and `undefined` for a pair not passed here, or when a failed read leaves
   * the answer unknown (the open root's index could not be read and no
   * worktree has the folder, or the worktrees could not be listed and the open
   * root does not have it — S1.6; or a listed worktree's `.ptah/specs` could
   * not be read).
   *
   * A forced refresh or removal generation bypasses the cached listing and
   * resolves every link from one fresh scan.
   */
  async resolve(
    workspaceRoot: string,
    links: ReadonlyArray<TaskLinkRequest>,
    options?: DescribeWorktreesOptions,
  ): Promise<TaskLinkLookup> {
    if (links.length === 0) return () => undefined;

    const epoch = worktreeRemovalEpoch();
    const registration = await this.visibility.verifyTaskRootRegistration?.(
      workspaceRoot, [workspaceRoot],
    );
    if (registration === 'removed' || worktreeRemovalEpoch() !== epoch) return () => undefined;

    const forceRefresh = options?.refresh === true || options?.refreshGeneration !== undefined;
    const keyOf = pathKeyer();
    const [mainIds, inventory] = await Promise.all([
      this.readMainIds(workspaceRoot),
      forceRefresh
        ? this.visibility.describeWorktrees(workspaceRoot, options)
        : this.visibility.describeWorktrees(workspaceRoot),
    ]);
    const results = await this.decide(workspaceRoot, links, mainIds, inventory, keyOf);

    // The worktree list is cached (60 s), so a folder or a worktree created
    // inside that window is invisible to it: the link reads as missing, or
    // its session worktree reads as removed and main answers in its place
    // (PR #1703 review). A cached positive may point at a removed checkout. Ask git once more — once per
    // call, not per link, so a page costs at most two listings. A fresh list
    // that fails cannot confirm a cached worktree target; a fresh list that
    // still omits the worktree confirms the removal and keeps main first.
    // Skip this pass when the caller already requested a forced refresh.
    if (!forceRefresh && inventory.fromCache === true) {
      const unsettled = links.filter((link) => {
        const result = results.get(linkKey(link.taskId, link.sessionWorktreePath));
        if (result === undefined) return false;
        return isMissingResult(result) || result.resolvedFrom === 'main-worktree-removed' ||
          result.resolvedFrom === 'worktree';
      });
      if (unsettled.length > 0) {
        const fresh = await this.visibility.describeWorktrees(workspaceRoot, { refresh: true });
        // A cached positive is unsafe when git cannot confirm registration.
        const retryLinks = fresh.listed ? unsettled : unsettled.filter(link => {
          const result = results.get(linkKey(link.taskId, link.sessionWorktreePath));
          return result && !isMissingResult(result) && result.resolvedFrom === 'worktree';
        });
        if (retryLinks.length > 0) {
          const retried = await this.decide(workspaceRoot, retryLinks, mainIds, fresh, keyOf);
          for (const link of retryLinks) {
            const key = linkKey(link.taskId, link.sessionWorktreePath);
            const updated = retried.get(key);
            if (updated !== undefined) results.set(key, updated);
            else results.delete(key);
          }
        }
      }
    }

    const verified = new Map<string, Promise<string | null>>();
    await Promise.all([...results].map(async ([key, result]) => {
      if (isMissingResult(result)) return;
      const verify = this.visibility.verifyTaskRootRegistration;
      if (!verify) return;
      let root = verified.get(result.root);
      if (!root) {
        root = (async () => {
          const canonical = await canonicalPath(result.root);
          if (result.resolvedFrom === 'worktree' || registration === 'registered') {
            if (await verify.call(this.visibility, result.root, [workspaceRoot]) !== 'registered' ||
                await canonicalPath(result.root) !== canonical) return null;
          }
          return canonical;
        })();
        verified.set(result.root, root);
      }
      const canonical = await root;
      if (canonical) results.set(key, { ...result, root: canonical });
      else results.delete(key);
    }));

    return (taskId, sessionWorktreePath) =>
      worktreeRemovalEpoch() === epoch ? results.get(linkKey(taskId, sessionWorktreePath)) : undefined;
  }

  /** Decide every link against one worktree listing. */
  private async decide(
    workspaceRoot: string,
    links: ReadonlyArray<TaskLinkRequest>,
    mainIds: ReadonlySet<string> | null,
    described: WorktreeTaskFolders,
    keyOf: (p: string) => Promise<string>,
  ): Promise<Map<string, SessionTaskLinkResolution | SessionTaskLinkMissing>> {
    const results = new Map<string, SessionTaskLinkResolution | SessionTaskLinkMissing>();
    const listed = await Promise.all(
      described.worktrees.map(async (entry) => ({ entry, key: await keyOf(entry.path) })),
    );
    const listedKeys = new Set(listed.map((w) => w.key));
    const candidates = listed.filter(
      (w) => !(w.entry.branch ?? '').startsWith(HYGIENE_BRANCH_PREFIX),
    );
    const searchedWorktrees = candidates.length;
    const anyUnreadable = candidates.some((w) => w.entry.unreadable === true);
    const openKey = await keyOf(workspaceRoot);

    for (const link of links) {
      const key = linkKey(link.taskId, link.sessionWorktreePath);
      if (results.has(key)) continue;

      const sessionKey =
        link.sessionWorktreePath === null ? null : await keyOf(link.sessionWorktreePath);
      const sessionRemoved =
        described.listed &&
        sessionKey !== null &&
        sessionKey !== openKey &&
        !listedKeys.has(sessionKey);

      // A session whose worktree git no longer lists was most likely merged
      // and cleaned up (S1.5): the main checkout is the authority for it, so
      // main answers before another worktree's possibly stale copy.
      if (sessionRemoved && mainIds?.has(link.taskId)) {
        results.set(key, {
          resolvedFrom: 'main-worktree-removed',
          root: workspaceRoot,
          branch: null,
          searchedWorktrees,
          ...extraCopies(candidates, described.listed, anyUnreadable, openKey, link.taskId),
        });
        continue;
      }

      // A session that ran in the open folder itself owns the open root's
      // copy: another worktree's copy of the same id must not shadow it.
      if (sessionKey === openKey && mainIds?.has(link.taskId)) {
        results.set(key, {
          resolvedFrom: described.listed ? 'main' : 'main-worktrees-unchecked',
          root: workspaceRoot,
          branch: null,
          searchedWorktrees,
          ...extraCopies(candidates, described.listed, anyUnreadable, openKey, link.taskId),
        });
        continue;
      }

      const ordered = orderCandidates(candidates, sessionKey);
      const holder = ordered.find((w) => w.entry.folderNames.includes(link.taskId));
      if (holder) {
        results.set(key, {
          resolvedFrom: 'worktree',
          root: holder.entry.path,
          branch: holder.entry.branch,
          searchedWorktrees,
          ...extraCopies(candidates, described.listed, anyUnreadable, holder.key, link.taskId),
        });
        continue;
      }

      if (mainIds?.has(link.taskId)) {
        results.set(key, {
          resolvedFrom: described.listed ? 'main' : 'main-worktrees-unchecked',
          root: workspaceRoot,
          branch: null,
          searchedWorktrees,
          ...extraCopies(candidates, described.listed, anyUnreadable, openKey, link.taskId),
        });
        continue;
      }

      // Every candidate was searched and none has the folder. A worktree whose
      // `.ptah/specs` could not be read was not searched, so the answer stays
      // unknown rather than `missing`.
      if (mainIds !== null && described.listed && !anyUnreadable) {
        results.set(key, { missing: true, searchedWorktrees });
      }
    }
    return results;
  }

  /**
   * Folder names the open root's index knows, or `null` when it could not be
   * read. An excluded folder still exists on disk, so its link is not missing
   * (the rule both handlers applied before this resolver).
   */
  private async readMainIds(workspaceRoot: string): Promise<ReadonlySet<string> | null> {
    try {
      const index = await this.index.list(workspaceRoot);
      return new Set<string>([
        ...index.tasks.map((t) => t.id),
        ...index.excluded.map((e) => e.folderName),
      ]);
    } catch (error: unknown) {
      // degradation-audit: optional-capability - `missing` is a label on a task
      // chip; an unreadable index marks no task missing rather than failing the
      // session list or a committed organization mutation. Worktrees are still
      // searched.
      this.logger.warn('[task-specs] task link resolver could not read the task index', {
        workspaceRoot,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }
}

/** A listed worktree with its path identity. */
interface KeyedWorktree {
  readonly entry: WorktreeTaskFolderEntry;
  readonly key: string;
}

/**
 * Path identity for one `resolve()` call: the admission path's
 * {@link canonicalPath} (realpath, so a symlink or junction names the
 * directory it points at), or the normalised spelling for a path that cannot
 * be resolved — a removed worktree, for one. Memoised, so each distinct
 * spelling costs at most one `realpath` per call.
 */
function pathKeyer(): (p: string) => Promise<string> {
  const keys = new Map<string, Promise<string>>();
  return (p) => {
    let key = keys.get(p);
    if (key === undefined) {
      key = canonicalPath(p).then((canonical) => canonical ?? pathIdentity(p));
      keys.set(p, key);
    }
    return key;
  };
}

function isMissingResult(
  result: SessionTaskLinkResolution | SessionTaskLinkMissing,
): result is SessionTaskLinkMissing {
  return 'missing' in result && result.missing === true;
}

/** Trailing directory name for a detached-HEAD worktree path (POSIX or Windows). */
function basenameOf(worktreePath: string): string {
  const trimmed = worktreePath.replace(/[\\/]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  const base = idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
  return base || worktreePath;
}

/**
 * Distinct, readable, eligible worktrees (excluding `holderKey`) that also
 * hold `taskId`. Emitted only on a complete, readable worktree scan when at
 * least one extra copy exists.
 */
function extraCopies(
  candidates: readonly KeyedWorktree[],
  listed: boolean,
  anyUnreadable: boolean,
  holderKey: string,
  taskId: string,
): Pick<SessionTaskLinkResolution, 'otherWorktreeCount' | 'otherWorktrees'> | undefined {
  if (!listed || anyUnreadable) return undefined;
  const seen = new Set<string>([holderKey]);
  const labels: string[] = [];
  for (const candidate of candidates) {
    if (candidate.entry.unreadable === true) continue;
    if (seen.has(candidate.key)) continue;
    if (!candidate.entry.folderNames.includes(taskId)) continue;
    seen.add(candidate.key);
    labels.push(candidate.entry.branch || basenameOf(candidate.entry.path));
  }
  if (labels.length === 0) return undefined;
  return {
    otherWorktreeCount: labels.length,
    otherWorktrees: labels,
  };
}

/** The session's own worktree first, then the others in `git worktree list` order. */
function orderCandidates(
  candidates: readonly KeyedWorktree[],
  sessionKey: string | null,
): readonly KeyedWorktree[] {
  if (sessionKey === null) return candidates;
  const own = candidates.find((w) => w.key === sessionKey);
  return own ? [own, ...candidates.filter((w) => w !== own)] : candidates;
}
