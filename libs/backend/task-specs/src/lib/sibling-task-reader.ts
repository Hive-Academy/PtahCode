import { inject, injectable } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  type IFileSystemProvider,
} from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  type TaskSpecSummary,
  type TaskWorktreeRef,
} from '@ptah-extension/shared';
import { resolveContainedCarrierPath } from './canonical-path';
import { normalizeWorkspaceRoot } from './normalize-workspace-root';
import { parseTaskFile } from './task-frontmatter';
import {
  TASK_FOLDER_VISIBILITY_TOKEN,
  type ITaskFolderVisibility,
} from './task-folder-visibility.port';
import { HYGIENE_BRANCH_PREFIX } from './hygiene/task-hygiene-git.port';

/** Most sibling carriers read at once (same bound as the folder scan). */
const SIBLING_READ_CONCURRENCY = 8;

/** What {@link SiblingTaskReader.read} hands back to the board. */
export interface SiblingBoardView {
  /** The open root's rows, with `siblingCopies` set where another worktree holds the same id. */
  readonly tasks: TaskSpecSummary[];
  /** Rows for task folders that exist only in another worktree; each carries `worktree`. */
  readonly siblings: TaskSpecSummary[];
}

/** One worktree that holds a given folder, and every folder name it holds. */
interface FolderHolder {
  readonly ref: TaskWorktreeRef;
  readonly folderNames: readonly string[];
}

/** Every worktree that holds one folder id, in git's worktree order. */
interface HeldFolder {
  readonly folderName: string;
  readonly holders: FolderHolder[];
}

/**
 * Folder identity across worktrees. Folder names are compared case-folded:
 * the primary platform's file system is case-insensitive, and the same rule
 * already dedupes bulk task ids (`tasks-rpc.handlers.ts` `dedupeTaskIds`).
 */
function folderKey(folderName: string): string {
  return folderName.toLowerCase();
}

/** `items` mapped through `fn` with at most `limit` calls in flight; order kept. */
async function mapBounded<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  return results;
}

/**
 * Sibling-worktree rows for the Tasks board (TASK_2026_2412 Comp 15B, 0f).
 *
 * A task lives only in its worktree until it merges, so the open root's index
 * cannot show it. This reader asks the visibility port which other worktrees
 * of the repository hold which task folders, then:
 *
 *  - for a folder the open root does not have, reads and parses that
 *    worktree's `task.md` into a row carrying `worktree: { path, branch }`
 *    (0f.1). When several worktrees hold it, the first in git's order that
 *    parses owns the row and the rest become its `siblingCopies`;
 *  - for a folder the open root also has, attaches `siblingCopies` to the
 *    open-root row (0f.2).
 *
 * Read-only and index-free: nothing here touches the derived index, so the
 * reconciler, sweep, detector and hygiene batches never see a sibling row
 * (0f.6). Worktrees on a `chore/task-hygiene-` branch are batch deliveries,
 * not tasks, and are skipped (PI-5). A worktree that is gone, unreadable or
 * holds an unparseable carrier contributes nothing and raises nothing (0f.5).
 * Freshness follows the port's cache TTL (0f.4).
 */
@injectable()
export class SiblingTaskReader {
  constructor(
    @inject(TASK_FOLDER_VISIBILITY_TOKEN)
    private readonly visibility: ITaskFolderVisibility,
    @inject(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER)
    private readonly fs: IFileSystemProvider,
    @inject(TOKENS.LOGGER)
    private readonly logger: Logger,
  ) {}

  /**
   * @param openRoot the open workspace folder the board is for.
   * @param openTasks the open root's index rows.
   * @param openExcludedFolders folder names the open root holds but could not
   *   parse; they still count as present, so no sibling row duplicates them.
   */
  async read(
    openRoot: string,
    openTasks: readonly TaskSpecSummary[],
    openExcludedFolders: readonly string[] = [],
  ): Promise<SiblingBoardView> {
    const described = await this.visibility.describeWorktrees(openRoot);
    if (!described.listed) return { tasks: [...openTasks], siblings: [] };

    const held = new Map<string, HeldFolder>();
    for (const worktree of described.worktrees) {
      if ((worktree.branch ?? '').startsWith(HYGIENE_BRANCH_PREFIX)) continue;
      const holder: FolderHolder = {
        ref: { path: normalizeWorkspaceRoot(worktree.path), branch: worktree.branch },
        folderNames: worktree.folderNames,
      };
      const seen = new Set<string>();
      for (const folderName of worktree.folderNames) {
        const key = folderKey(folderName);
        if (seen.has(key)) continue;
        seen.add(key);
        const entry = held.get(key);
        if (entry) entry.holders.push(holder);
        else held.set(key, { folderName, holders: [holder] });
      }
    }
    if (held.size === 0) return { tasks: [...openTasks], siblings: [] };

    const present = new Set<string>();
    const tasks = openTasks.map((task) => {
      const key = folderKey(task.id);
      present.add(key);
      const entry = held.get(key);
      return entry
        ? { ...task, siblingCopies: entry.holders.map((h) => ({ ...h.ref })) }
        : task;
    });
    for (const folderName of openExcludedFolders) present.add(folderKey(folderName));

    const onlyInSiblings = [...held]
      .filter(([key]) => !present.has(key))
      .map(([, entry]) => entry);
    const rows = await mapBounded(onlyInSiblings, SIBLING_READ_CONCURRENCY, (entry) =>
      this.readRow(entry),
    );
    return {
      tasks,
      siblings: rows.filter((row): row is TaskSpecSummary => row !== null),
    };
  }

  /** The row for a sibling-only folder: the first holder whose carrier parses. */
  private async readRow(entry: HeldFolder): Promise<TaskSpecSummary | null> {
    for (const [index, holder] of entry.holders.entries()) {
      const task = await this.parseCarrier(holder, entry.folderName);
      if (task === null) continue;
      const copies = entry.holders
        .filter((_, other) => other !== index)
        .map((h) => ({ ...h.ref }));
      return {
        ...task,
        worktree: { ...holder.ref },
        ...(copies.length > 0 ? { siblingCopies: copies } : {}),
      };
    }
    return null;
  }

  private async parseCarrier(
    holder: FolderHolder,
    folderName: string,
  ): Promise<TaskSpecSummary | null> {
    const resolved = await resolveContainedCarrierPath(
      this.fs,
      holder.ref.path,
      folderName,
    );
    if (!resolved.ok) {
      if (resolved.reason === 'escaped') {
        // degradation-audit: reported - a sibling carrier that resolves outside
        // the sibling checkout's canonical `.ptah/specs` root is rejected so an
        // external file's fields are never surfaced on the board.
        this.logger.warn('[task-specs] sibling carrier path escapes checkout; row skipped', {
          folderName,
        });
      } else {
        // degradation-audit: reported - a sibling carrier that is missing or
        // unreadable (worktree removed, folder mid-write) contributes no row by
        // design (0f.5); logged at debug so the board load never fails on it.
        this.logger.debug('[task-specs] sibling carrier unreadable; row skipped', {
          folderName,
          error:
            resolved.error instanceof Error
              ? resolved.error.message
              : String(resolved.error ?? resolved.reason),
        });
      }
      return null;
    }

    let raw: string;
    try {
      raw = await this.fs.readFile(resolved.carrier);
    } catch (error: unknown) {
      // degradation-audit: reported - a sibling carrier that is missing or
      // unreadable (worktree removed, folder mid-write) contributes no row by
      // design (0f.5); logged at debug so the board load never fails on it.
      this.logger.debug('[task-specs] sibling carrier unreadable; row skipped', {
        folderName,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
    const parsed = parseTaskFile(folderName, raw, { knownFolders: holder.folderNames });
    return parsed.kind === 'task' ? parsed.task : null;
  }
}
