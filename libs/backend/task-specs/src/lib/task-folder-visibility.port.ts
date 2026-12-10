import { injectable } from 'tsyringe';

/**
 * Cross-checkout visibility seam (TASK_2026_403).
 *
 * `TaskWriterService.create` allocates against the folder names it can SEE.
 * Before this port that was one directory listing of this checkout's own
 * `.ptah/specs`, so two worktrees of the same repository — and a branch already
 * pushed to `origin/main` — each allocated from a private view and minted the
 * same `TASK_YYYY_NNN`. This port lets the writer ask "what exists ELSEWHERE?"
 * without knowing that the answer comes from git.
 */
export interface ITaskFolderVisibility {
  /**
   * Folder names visible from anywhere BUT this workspace's own
   * `.ptah/specs` directory. The caller unions this with its own local scan.
   *
   * NEVER THROWS: an unreachable source contributes nothing. Every caller is on
   * the create path, where a failed remote lookup must degrade to "allocate
   * from what is local" rather than fail the create outright — the exclusive
   * `mkdir` claim is still the correctness guarantee, and this is only the
   * hint that keeps it from being contended.
   */
  listBeyondWorkspace(workspaceRoot: string): Promise<readonly string[]>;

  /**
   * The repository's OTHER registered worktrees and the task folder names each
   * one holds on disk (TASK_2026_2412 Comp 15A).
   *
   * Local only: it reads `git worktree list` and each worktree's `.ptah/specs`
   * directory, and never touches the network. `workspaceRoot`'s own worktree
   * is left out; the main worktree stays in the list with `isMain: true` when
   * `workspaceRoot` is a linked worktree.
   *
   * NEVER THROWS: when git cannot list the worktrees the result is
   * `{ listed: false, worktrees: [] }`, so a caller can tell "no other
   * worktree" apart from "could not check". `refresh: true` skips the cache
   * once, for a worktree created after the cache filled. A refresh generation
   * also skips the cache and can share a scan already started for that notice.
   */
  describeWorktrees(
    workspaceRoot: string,
    options?: DescribeWorktreesOptions,
  ): Promise<WorktreeTaskFolders>;

  /** Verify Git registration for a task read, using the repositories open in the host. */
  verifyTaskRootRegistration?(
    candidate: string,
    openRoots: readonly string[],
  ): Promise<'registered' | 'removed' | 'ordinary'>;

  /** Find a canonical checkout. `refresh: true` rechecks Git registration alone. */
  findWorktreeRegistration?(
    workspaceRoot: string,
    canonicalTarget: string,
    options?: DescribeWorktreesOptions,
  ): Promise<Pick<WorktreeTaskFolderEntry, 'path' | 'branch'> | null>;
}

/** Freshness options for worktree discovery. */
export interface DescribeWorktreesOptions {
  /** Bypass the cached answer even when it is still fresh. */
  readonly refresh?: boolean;
  /** Bypass the cache and share an in-flight scan with requests from the same notice. */
  readonly refreshGeneration?: string;
}

/** One registered worktree and the task folders on its disk. */
export interface WorktreeTaskFolderEntry {
  /** The path git registered for the worktree, as `git worktree list` prints it. */
  readonly path: string;
  /** Checked-out branch; `null` for a detached or unknown HEAD. */
  readonly branch: string | null;
  /** `true` for the repository's main worktree (the first entry git lists). */
  readonly isMain: boolean;
  /** Directory names under the worktree's `.ptah/specs`; empty when absent or unreadable. */
  readonly folderNames: readonly string[];
  /**
   * `true` when the worktree's `.ptah/specs` could not be read, so an empty
   * `folderNames` proves nothing about it. Absent when the read succeeded or
   * the directory does not exist.
   */
  readonly unreadable?: true;
}

/** Result of {@link ITaskFolderVisibility.describeWorktrees}. */
export interface WorktreeTaskFolders {
  /** `false` when `git worktree list` failed, so `worktrees` says nothing. */
  readonly listed: boolean;
  readonly worktrees: readonly WorktreeTaskFolderEntry[];
  /** True when this inventory was reused from a previous call. */
  readonly fromCache?: boolean;
}

/** DI token — defined beside the port (the `TASK_INDEX_NOTIFIER_TOKEN` pattern). */
export const TASK_FOLDER_VISIBILITY_TOKEN = Symbol.for(
  'TaskSpecsFolderVisibility',
);

/**
 * Null object: this checkout can see nothing beyond itself.
 *
 * The fixture for every spec that does not exercise allocation, and the honest
 * answer for a host that binds no git-backed reader.
 */
@injectable()
export class NoOpTaskFolderVisibility implements ITaskFolderVisibility {
  async listBeyondWorkspace(): Promise<readonly string[]> {
    return [];
  }

  async describeWorktrees(): Promise<WorktreeTaskFolders> {
    return { listed: false, worktrees: [] };
  }
}
