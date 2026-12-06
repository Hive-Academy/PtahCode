/**
 * Where does a session's linked task folder live? (TASK_2026_2412 Comp 18, S1)
 *
 * A task lives only in its worktree until its branch merges, because
 * `.ptah/**` is gitignored. Asking only the open folder's index therefore
 * reported "Task folder not found" for every task still in flight. This
 * resolver searches, per link: the session's own worktree, the repository's
 * other registered worktrees, then the open (main) root. One exception: when
 * git no longer lists the session's worktree (removed after merge, S1.5), the
 * open root answers first, because it is the authority for a merged task.
 *
 * Both `session:list` and `session:getOrganization` use it, so the sidebar and
 * the inspector agree (D16).
 *
 * Cost per call, whatever the number of links: one `index.list(workspaceRoot)`
 * (as before) and one `describeWorktrees(workspaceRoot)` (local, 60 s cache).
 * A worktree "has" a task when its `.ptah/specs` folder names, from that same
 * scan, contain the id. No worktree root is ever indexed or started.
 */
import { inject, injectable } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import type {
  SessionTaskLinkResolution,
  TaskLinkLookup,
} from '@ptah-extension/shared';
import { normalizeWorkspaceRoot } from './normalize-workspace-root';
import {
  TASK_FOLDER_VISIBILITY_TOKEN,
  type ITaskFolderVisibility,
  type WorktreeTaskFolderEntry,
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

/** Path identity: normalised, and case-insensitive on Windows. */
function pathKey(p: string): string {
  const normalized = normalizeWorkspaceRoot(p);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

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
   * The returned lookup answers `'missing'` only when the folder exists in no
   * candidate; a resolution when it was found; and `undefined` for a pair not
   * passed here, or when a failed read leaves the answer unknown (the open
   * root's index could not be read and no worktree has the folder, or the
   * worktrees could not be listed and the open root does not have it — S1.6).
   */
  async resolve(
    workspaceRoot: string,
    links: ReadonlyArray<TaskLinkRequest>,
  ): Promise<TaskLinkLookup> {
    const results = new Map<string, SessionTaskLinkResolution | 'missing'>();
    if (links.length === 0) return () => undefined;

    const [mainIds, described] = await Promise.all([
      this.readMainIds(workspaceRoot),
      this.visibility.describeWorktrees(workspaceRoot),
    ]);

    const listedKeys = new Set(described.worktrees.map((w) => pathKey(w.path)));
    const candidates = described.worktrees.filter(
      (w) => !(w.branch ?? '').startsWith(HYGIENE_BRANCH_PREFIX),
    );
    const searchedWorktrees = candidates.length;
    const openKey = pathKey(workspaceRoot);

    for (const link of links) {
      const key = linkKey(link.taskId, link.sessionWorktreePath);
      if (results.has(key)) continue;

      const sessionKey =
        link.sessionWorktreePath === null ? null : pathKey(link.sessionWorktreePath);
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
        });
        continue;
      }

      const ordered = orderCandidates(candidates, sessionKey);
      const holder = ordered.find((w) => w.folderNames.includes(link.taskId));
      if (holder) {
        results.set(key, {
          resolvedFrom: 'worktree',
          root: holder.path,
          branch: holder.branch,
          searchedWorktrees,
        });
        continue;
      }

      if (mainIds?.has(link.taskId)) {
        results.set(key, {
          resolvedFrom: described.listed ? 'main' : 'main-worktrees-unchecked',
          root: workspaceRoot,
          branch: null,
          searchedWorktrees,
        });
        continue;
      }

      // Every candidate was searched and none has the folder.
      if (mainIds !== null && described.listed) results.set(key, 'missing');
    }

    return (taskId, sessionWorktreePath) =>
      results.get(linkKey(taskId, sessionWorktreePath));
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

/** The session's own worktree first, then the others in `git worktree list` order. */
function orderCandidates(
  candidates: readonly WorktreeTaskFolderEntry[],
  sessionKey: string | null,
): readonly WorktreeTaskFolderEntry[] {
  if (sessionKey === null) return candidates;
  const own = candidates.find((w) => pathKey(w.path) === sessionKey);
  return own ? [own, ...candidates.filter((w) => w !== own)] : candidates;
}
