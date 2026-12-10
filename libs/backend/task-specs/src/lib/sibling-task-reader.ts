import * as path from 'node:path';
import { inject, injectable } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  FileType,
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

interface FolderIdentity {
  readonly folderName: string;
  readonly aliases: readonly string[];
}

/** One worktree holding this folder, in Git listing order. */
interface FolderHolder extends FolderIdentity {
  readonly ref: TaskWorktreeRef;
  readonly folderNames: readonly string[];
  readonly order: number;
}

function compatibleSpellings(left: FolderHolder[], right: FolderHolder[]): boolean {
  const acceptsRight = (holder: FolderHolder) => holder.aliases.includes(right[0].folderName);
  const acceptsLeft = (holder: FolderHolder) => holder.aliases.includes(left[0].folderName);
  // Each spelling needs a witness for the other. An exact-only copy on one
  // side can join that pair. Exact-only holders on both sides distinguish
  // the IDs, including when a sensitive checkout contains both spellings.
  return (left.every(acceptsRight) && right.some(acceptsLeft)) ||
    (right.every(acceptsLeft) && left.some(acceptsRight));
}

function groupSiblingHolders(holders: FolderHolder[]): FolderHolder[][] {
  const bySpelling = new Map<string, FolderHolder[]>();
  for (const holder of holders) {
    const copies = bySpelling.get(holder.folderName) ?? [];
    copies.push(holder);
    bySpelling.set(holder.folderName, copies);
  }

  const spellings = [...bySpelling.values()];
  const compatible = new Map(spellings.map((copies) => [
    copies,
    new Set(spellings.filter((other) => other !== copies && compatibleSpellings(copies, other))),
  ]));
  // A spelling that could join two distinct tasks stays in its own group.
  const unambiguous = new Set(spellings.filter((copies) => {
    const matches = [...(compatible.get(copies) ?? [])];
    return matches.every((left) =>
      matches.every((right) => left === right || compatible.get(left)?.has(right)),
    );
  }));

  const groups: FolderHolder[][] = [];
  const grouped = new Set<FolderHolder[]>();
  for (const copies of spellings) {
    if (grouped.has(copies)) continue;
    const aliases = unambiguous.has(copies)
      ? [...(compatible.get(copies) ?? [])].filter((other) => unambiguous.has(other))
      : [];
    for (const alias of aliases) grouped.add(alias);
    groups.push([copies, ...aliases].flat().sort((left, right) => left.order - right.order));
  }
  return groups;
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

    const worktrees = described.worktrees.filter(
      (worktree) => !(worktree.branch ?? '').startsWith(HYGIENE_BRANCH_PREFIX),
    );
    // Only probe the filesystem for names whose spelling actually differs.
    const spellings = new Map<string, Set<string>>();
    const openNames = [...openTasks.map((task) => task.folderName), ...openExcludedFolders];
    const directories = [{ path: openRoot, folderNames: openNames }, ...worktrees];
    for (const { folderNames } of directories) {
      for (const name of folderNames) {
        const folded = name.toLowerCase();
        const names = spellings.get(folded) ?? new Set<string>();
        names.add(name);
        spellings.set(folded, names);
      }
    }
    const [openFolders, ...siblingFolders] = await mapBounded(
      directories,
      SIBLING_READ_CONCURRENCY,
      (directory) => this.identifyFolders(directory.path, directory.folderNames, spellings),
    );
    const openBySpelling = new Map(openFolders.map((folder) => [folder.folderName, folder]));
    const openExact = new Set(openNames);
    const held = new Map<string, FolderHolder[]>();
    const openCopies = new Map<string, TaskWorktreeRef[]>();
    let order = 0;
    for (const [index, worktree] of worktrees.entries()) {
      const ref = { path: normalizeWorkspaceRoot(worktree.path), branch: worktree.branch };
      for (const folder of siblingFolders[index]) {
        const openMatch = openExact.has(folder.folderName)
          ? folder.folderName
          : folder.aliases.find((alias) =>
            openBySpelling.get(alias)?.aliases.includes(folder.folderName),
          );
        if (openMatch !== undefined) {
          const copies = openCopies.get(openMatch) ?? [];
          copies.push(ref);
          openCopies.set(openMatch, copies);
          continue;
        }
        const key = folder.folderName.toLowerCase();
        const holders = held.get(key) ?? [];
        holders.push({ ...folder, ref, folderNames: worktree.folderNames, order: order++ });
        held.set(key, holders);
      }
    }

    const tasks = openTasks.map((task) => {
      const copies = openCopies.get(task.folderName);
      return copies ? { ...task, siblingCopies: copies.map((ref) => ({ ...ref })) } : task;
    });

    const onlyInSiblings = [...held.values()]
      .flatMap(groupSiblingHolders)
      .sort(([left], [right]) => left.order - right.order);
    const rows = await mapBounded(onlyInSiblings, SIBLING_READ_CONCURRENCY, (entry) =>
      this.readRow(entry),
    );
    return {
      tasks,
      siblings: rows.filter((row): row is TaskSpecSummary => row !== null),
    };
  }

  private async identifyFolders(
    root: string,
    folderNames: readonly string[],
    spellings: ReadonlyMap<string, ReadonlySet<string>>,
  ): Promise<FolderIdentity[]> {
    const names = [...new Set(folderNames)];
    const hasVariants = (name: string): boolean => (spellings.get(name.toLowerCase())?.size ?? 0) > 1;
    if (!names.some(hasVariants)) return names.map((folderName) => ({ folderName, aliases: [] }));

    const specs = path.join(root, '.ptah', 'specs');
    let entries: Map<string, FileType>;
    try {
      entries = new Map((await this.fs.readDirectory(specs)).map((entry) => [entry.name, entry.type]));
    } catch (error: unknown) {
      // degradation-audit: reported - this directory supplies no case evidence.
      this.logger.debug('[task-specs] cannot confirm sibling folder spellings', {
        root,
        error: error instanceof Error ? error.message : String(error),
      });
      entries = new Map();
    }

    const folders: FolderIdentity[] = [];
    for (const folderName of names) {
      const variants = spellings.get(folderName.toLowerCase());
      const aliases: string[] = [];
      if (variants && variants.size > 1) {
        // The cached listing may outlive the folder. A fresh directory entry
        // verifies the original spelling and rules out a distinct alternate.
        if (entries.get(folderName) !== FileType.Directory) continue;
        for (const variant of variants) {
          if (entries.has(variant)) continue;
          try {
            if ((await this.fs.stat(path.join(specs, variant))).type === FileType.Directory) {
              aliases.push(variant);
            }
          } catch {
            // An alternate spelling can legitimately be absent on sensitive storage.
          }
        }
      }
      folders.push({ folderName, aliases });
    }
    return folders;
  }

  /** The row for a sibling-only folder: the first holder whose carrier parses. */
  private async readRow(holders: FolderHolder[]): Promise<TaskSpecSummary | null> {
    for (const [index, holder] of holders.entries()) {
      const task = await this.parseCarrier(holder, holder.folderName);
      if (task === null) continue;
      const copies = holders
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
        // A sibling carrier that resolves outside
        // the sibling checkout's canonical `.ptah/specs` root is rejected so an
        // external file's fields are never surfaced on the board.
        this.logger.warn('[task-specs] sibling carrier path escapes checkout; row skipped', {
          folderName,
        });
      } else {
        // A sibling carrier that is missing or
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
