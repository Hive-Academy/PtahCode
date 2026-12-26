/**
 * WorkspaceContextManager — Manages per-workspace storage isolation
 * via WorkspaceAwareStateStorage proxy.
 *
 * Tsyringe child containers don't work here because RPC handler singletons
 * inject workspace-scoped services at construction time. Instead this manager
 * delegates to WorkspaceAwareStateStorage which routes get/update calls
 * to the correct workspace's storage at call-time.
 *
 * Responsibilities:
 * - Create per-workspace storage directories and register them with the proxy
 * - Track the active workspace for storage routing
 * - Validate workspace folder paths exist on disk
 * - Restore workspaces from persisted paths at startup
 * - Clean up workspace storage references on removal
 */

import * as path from 'path';
import * as fs from 'fs';
import type { WorkspaceAwareStateStorage } from './workspace-aware-state-storage';

/**
 * Check if a path exists on disk using async fs.promises.access.
 * Returns true if accessible, false otherwise.
 */
async function pathExists(filePath: string): Promise<boolean> {
  // degradation-audit: optional-capability - existence is the question being
  // asked, so an inaccessible path legitimately answers false and the caller
  // treats the workspace folder as missing.
  return fs.promises
    .access(filePath)
    .then(() => true)
    .catch(() => false);
}

/**
 * Create a filesystem-safe workspace identifier from a folder path.
 * Uses base64url encoding to avoid special characters in directory names.
 * Matches the pattern in platform-electron/src/registration.ts.
 */
function encodeWorkspacePath(folderPath: string): string {
  return Buffer.from(folderPath).toString('base64url');
}

/**
 * Result of {@link WorkspaceContextManager.createWorkspace}.
 *
 * Named tagged variants (rather than an inline anonymous union) so that
 * downstream `if (!result.success)` narrowing works under both strict and
 * non-strict TS configs (notably ts-jest spec configs that don't enable
 * `strictNullChecks`). With anonymous-union shapes, non-strict narrowing
 * on a boolean discriminant can collapse, and callers historically had to
 * fall back to `as { success: false; error: string }` — that's no longer
 * needed once the variants live behind named exports.
 */
export interface CreateWorkspaceSuccess {
  readonly success: true;
  readonly encodedPath: string;
}
export interface CreateWorkspaceFailure {
  readonly success: false;
  readonly error: string;
}
export type CreateWorkspaceResult =
  CreateWorkspaceSuccess | CreateWorkspaceFailure;

/**
 * Handle returned by {@link WorkspaceContextManager.prepareWorkspace}.
 * Named tagged variants ensure narrowing works under both strict and non-strict TS configs.
 */
export interface WorkspacePreparationSuccess {
  readonly success: true;
  readonly normalizedPath: string;
  readonly encodedPath: string;
  readonly createdHere: boolean;
  release(): void;
  /** @internal */
  markCommitted(): void;
}
export interface WorkspacePreparationFailure {
  readonly success: false;
  readonly normalizedPath: string;
  readonly error: string;
  release(): void;
  /** @internal */
  markCommitted(): void;
}
export type WorkspacePreparationHandle =
  WorkspacePreparationSuccess | WorkspacePreparationFailure;

export interface CommitPreparedWorkspaceOptions {
  readonly workspacePath: string;
  readonly expectedActivePath: string | null;
  readonly preparation: WorkspacePreparationHandle;
  readonly canCommit: () => boolean;
  readonly onActivate: (normalizedPath: string) => void;
  readonly onRollback?: () => void;
  readonly onRollbackError?: (
    step: 'lifecycle' | 'storage',
    error: unknown,
  ) => void;
}

export interface CommitPreparedWorkspaceSuccess {
  readonly ok: true;
  readonly normalizedPath: string;
  readonly encodedPath: string;
  readonly activePath: string | null;
}
export interface CommitPreparedWorkspaceFailure {
  readonly ok: false;
  readonly reason:
    | 'not-prepared'
    | 'reentrant'
    | 'cancelled-or-superseded'
    | 'active-changed'
    | 'storage-not-ready'
    | 'storage-failed'
    | 'lifecycle-failed';
  readonly error: string;
  readonly activePath: string | null;
}
export type CommitPreparedWorkspaceResult =
  CommitPreparedWorkspaceSuccess | CommitPreparedWorkspaceFailure;

type PreparationOutcome =
  | { readonly success: true; readonly encodedPath: string }
  | {
      readonly success: false;
      readonly error: string;
      readonly cause: 'create-failed' | 'ready-failed';
    };

interface ActivePreparation {
  readonly normalizedPath: string;
  refCount: number;
  createdByPrep: boolean;
  committed: boolean;
  promise: Promise<PreparationOutcome>;
}

export class WorkspaceContextManager {
  private readonly activePreparations = new Map<string, ActivePreparation>();
  private readonly stateChangeListeners = new Set<() => void>();
  private isCommittingSync = false;

  constructor(
    private readonly userDataPath: string,
    private readonly workspaceAwareStorage: WorkspaceAwareStateStorage,
  ) {}

  /**
   * Subscribe to external/compatibility state transitions (switch, remove, restore, disposeAll).
   */
  onDidChangeState(listener: () => void): () => void {
    this.stateChangeListeners.add(listener);
    return () => {
      this.stateChangeListeners.delete(listener);
    };
  }

  private notifyStateChanged(): void {
    for (const listener of this.stateChangeListeners) {
      try {
        listener();
      } catch {
        // Listener failures must not break workspace state management.
      }
    }
  }

  /**
   * Create a new workspace: registers an ElectronStateStorage instance
   * in the proxy for the given workspace path.
   *
   * Returns the encoded path (base64url) for the workspace, or null if
   * the folder does not exist on disk.
   */
  async createWorkspace(workspacePath: string): Promise<CreateWorkspaceResult> {
    const normalizedPath = path.resolve(workspacePath);
    if (
      this.workspaceAwareStorage.getAllWorkspacePaths().includes(normalizedPath)
    ) {
      const activePrep = this.activePreparations.get(normalizedPath);
      if (activePrep) {
        activePrep.committed = true;
      }
      return {
        success: true,
        encodedPath: encodeWorkspacePath(normalizedPath),
      };
    }
    if (!(await pathExists(normalizedPath))) {
      return {
        success: false,
        error: `Workspace folder does not exist: ${normalizedPath}`,
      };
    }

    const encodedPath = encodeWorkspacePath(normalizedPath);
    const storageDirPath = path.join(
      this.userDataPath,
      'workspace-storage',
      encodedPath,
    );

    const activePrep = this.activePreparations.get(normalizedPath);
    if (activePrep) {
      activePrep.committed = true;
    }
    this.workspaceAwareStorage.addWorkspace(normalizedPath, storageDirPath);

    return { success: true, encodedPath };
  }

  /**
   * Prepare workspace storage and await readiness without switching active storage.
   * Concurrent preparations for the same path share one in-flight entry; an
   * abandoned preparation removes only storage that it newly created.
   */
  async prepareWorkspace(
    workspacePath: string,
  ): Promise<WorkspacePreparationHandle> {
    const normalizedPath = path.resolve(workspacePath);
    let entry = this.activePreparations.get(normalizedPath);

    if (entry) {
      entry.refCount += 1;
    } else {
      const createdEntry: ActivePreparation = {
        normalizedPath,
        refCount: 1,
        createdByPrep: false,
        committed: false,
        promise: Promise.resolve({
          success: false,
          error: 'uninitialized',
          cause: 'create-failed',
        }),
      };
      createdEntry.promise = this.runPreparation(normalizedPath, createdEntry);
      this.activePreparations.set(normalizedPath, createdEntry);
      entry = createdEntry;
    }

    const outcome = await entry.promise;
    const boundEntry = entry;
    let released = false;

    const release = (): void => {
      if (released) {
        return;
      }
      released = true;
      boundEntry.refCount = Math.max(0, boundEntry.refCount - 1);
      if (boundEntry.refCount === 0) {
        if (this.activePreparations.get(normalizedPath) === boundEntry) {
          this.activePreparations.delete(normalizedPath);
        }
        if (
          boundEntry.createdByPrep &&
          !boundEntry.committed &&
          this.workspaceAwareStorage.getActiveWorkspacePath() !==
            normalizedPath &&
          this.workspaceAwareStorage
            .getAllWorkspacePaths()
            .includes(normalizedPath)
        ) {
          this.workspaceAwareStorage.removeWorkspace(normalizedPath);
        }
      }
    };

    const markCommitted = (): void => {
      boundEntry.committed = true;
    };

    if (!outcome.success) {
      return {
        success: false,
        normalizedPath,
        error: outcome.error,
        release,
        markCommitted,
      };
    }

    return {
      success: true,
      normalizedPath,
      encodedPath: outcome.encodedPath,
      createdHere: boundEntry.createdByPrep,
      release,
      markCommitted,
    };
  }

  private async runPreparation(
    normalizedPath: string,
    entry: ActivePreparation,
  ): Promise<PreparationOutcome> {
    try {
      const existedBefore = this.workspaceAwareStorage
        .getAllWorkspacePaths()
        .includes(normalizedPath);
      if (!existedBefore) {
        if (!(await pathExists(normalizedPath))) {
          if (this.activePreparations.get(normalizedPath) === entry) {
            this.activePreparations.delete(normalizedPath);
          }
          return {
            success: false,
            error: `Workspace folder does not exist: ${normalizedPath}`,
            cause: 'create-failed',
          };
        }
        const registeredWhileChecking = this.workspaceAwareStorage
          .getAllWorkspacePaths()
          .includes(normalizedPath);
        if (!registeredWhileChecking) {
          const storageDirPath = path.join(
            this.userDataPath,
            'workspace-storage',
            encodeWorkspacePath(normalizedPath),
          );
          this.workspaceAwareStorage.addWorkspace(
            normalizedPath,
            storageDirPath,
          );
          entry.createdByPrep = true;
        }
      }

      await this.workspaceAwareStorage.whenWorkspaceReady(normalizedPath);
      return {
        success: true,
        encodedPath: encodeWorkspacePath(normalizedPath),
      };
    } catch (error: unknown) {
      if (this.activePreparations.get(normalizedPath) === entry) {
        this.activePreparations.delete(normalizedPath);
      }
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        cause: 'ready-failed',
      };
    }
  }

  /**
   * Synchronously recheck invariants, activate prepared storage, and invoke the
   * lifecycle callback in one turn. Rolls back storage and invokes `onRollback`
   * if the lifecycle callback throws.
   */
  commitPreparedWorkspace(
    options: CommitPreparedWorkspaceOptions,
  ): CommitPreparedWorkspaceResult {
    if (this.isCommittingSync) {
      return {
        ok: false,
        reason: 'reentrant',
        error: 'Workspace activation commit already in progress',
        activePath: this.getActiveWorkspacePath(),
      };
    }

    if (!options.preparation.success) {
      options.preparation.release();
      return {
        ok: false,
        reason: 'not-prepared',
        error: options.preparation.error,
        activePath: this.getActiveWorkspacePath(),
      };
    }

    const normalizedPath = path.resolve(options.workspacePath);
    if (!options.canCommit()) {
      options.preparation.release();
      return {
        ok: false,
        reason: 'cancelled-or-superseded',
        error: 'Workspace activation is no longer pending',
        activePath: this.getActiveWorkspacePath(),
      };
    }

    const previousStorageActive =
      this.workspaceAwareStorage.getActiveWorkspacePath();
    const normalizedPreviousStorage =
      previousStorageActive !== null
        ? path.resolve(previousStorageActive)
        : null;
    const normalizedExpected =
      options.expectedActivePath !== null
        ? path.resolve(options.expectedActivePath)
        : null;
    if (normalizedPreviousStorage !== normalizedExpected) {
      options.preparation.release();
      return {
        ok: false,
        reason: 'active-changed',
        error: 'Active workspace changed before commit',
        activePath: previousStorageActive,
      };
    }

    if (
      !this.workspaceAwareStorage
        .getAllWorkspacePaths()
        .includes(normalizedPath)
    ) {
      options.preparation.release();
      return {
        ok: false,
        reason: 'storage-not-ready',
        error: `No state storage is registered for "${normalizedPath}"`,
        activePath: previousStorageActive,
      };
    }

    this.isCommittingSync = true;
    try {
      try {
        this.workspaceAwareStorage.setActiveWorkspace(normalizedPath);
      } catch (error: unknown) {
        const isNotReady =
          error instanceof Error && error.name === 'StateStorageNotReadyError';
        options.preparation.release();
        return {
          ok: false,
          reason: isNotReady ? 'storage-not-ready' : 'storage-failed',
          error: error instanceof Error ? error.message : String(error),
          activePath: this.getActiveWorkspacePath(),
        };
      }

      try {
        options.onActivate(normalizedPath);
      } catch (error: unknown) {
        try {
          options.onRollback?.();
        } catch (rollbackError: unknown) {
          options.onRollbackError?.('lifecycle', rollbackError);
        }
        if (previousStorageActive !== null) {
          try {
            this.workspaceAwareStorage.setActiveWorkspace(
              previousStorageActive,
            );
          } catch (rollbackError: unknown) {
            options.onRollbackError?.('storage', rollbackError);
          }
        } else {
          // `release()` below removes storage that only this preparation uses.
          try {
            this.workspaceAwareStorage.clearActiveWorkspace();
          } catch (rollbackError: unknown) {
            options.onRollbackError?.('storage', rollbackError);
          }
        }
        options.preparation.release();
        return {
          ok: false,
          reason: 'lifecycle-failed',
          error: error instanceof Error ? error.message : String(error),
          activePath: this.getActiveWorkspacePath(),
        };
      }

      options.preparation.markCommitted();
      options.preparation.release();
      return {
        ok: true,
        normalizedPath,
        encodedPath: encodeWorkspacePath(normalizedPath),
        activePath: this.getActiveWorkspacePath(),
      };
    } finally {
      this.isCommittingSync = false;
    }
  }

  /**
   * Remove a workspace's storage registration.
   * If the removed workspace was active, the proxy falls back to default storage.
   */
  removeWorkspace(workspacePath: string): void {
    const normalizedPath = path.resolve(workspacePath);
    const activePrep = this.activePreparations.get(normalizedPath);
    if (activePrep) {
      activePrep.createdByPrep = false;
      this.activePreparations.delete(normalizedPath);
    }
    this.workspaceAwareStorage.removeWorkspace(normalizedPath);
    this.notifyStateChanged();
  }

  /**
   * Switch the active workspace. All WORKSPACE_STATE_STORAGE reads/writes
   * will now route to this workspace's storage.
   *
   * Creates the workspace lazily if not yet registered.
   * Returns the encoded path on success, or undefined on failure.
   */
  async switchWorkspace(workspacePath: string): Promise<string | undefined> {
    if (this.isCommittingSync) {
      throw new Error(
        'Cannot switch workspace while an activation commit is in progress',
      );
    }
    const normalizedPath = path.resolve(workspacePath);
    if (
      !this.workspaceAwareStorage
        .getAllWorkspacePaths()
        .includes(normalizedPath)
    ) {
      const result = await this.createWorkspace(normalizedPath);
      if (!result.success) {
        return undefined;
      }
    }

    await this.workspaceAwareStorage.whenWorkspaceReady(normalizedPath);
    if (this.isCommittingSync) {
      throw new Error(
        'Cannot switch workspace while an activation commit is in progress',
      );
    }
    this.workspaceAwareStorage.setActiveWorkspace(normalizedPath);
    const activePrep = this.activePreparations.get(normalizedPath);
    if (activePrep) {
      activePrep.committed = true;
    }
    this.notifyStateChanged();
    return encodeWorkspacePath(normalizedPath);
  }

  /**
   * Get the currently active workspace path, or null if none is set.
   */
  getActiveWorkspacePath(): string | null {
    return this.workspaceAwareStorage.getActiveWorkspacePath();
  }

  /**
   * Get all registered workspace paths.
   */
  getAllWorkspacePaths(): string[] {
    return this.workspaceAwareStorage.getAllWorkspacePaths();
  }

  /**
   * Get the encoded path for a workspace folder.
   */
  getEncodedPath(workspacePath: string): string {
    return encodeWorkspacePath(path.resolve(workspacePath));
  }

  /**
   * Restore workspaces from persisted state at startup.
   * Creates storage for all valid paths, then sets the active workspace.
   *
   * @param paths - Array of workspace folder paths to restore
   * @param activePath - The path that should be set as active (optional)
   */
  async restoreWorkspaces(paths: string[], activePath?: string): Promise<void> {
    for (const folderPath of paths) {
      const normalizedPath = path.resolve(folderPath);

      if (!(await pathExists(normalizedPath))) {
        continue;
      }

      await this.createWorkspace(normalizedPath);
    }
    if (activePath) {
      const normalizedActive = path.resolve(activePath);
      if (
        this.workspaceAwareStorage
          .getAllWorkspacePaths()
          .includes(normalizedActive)
      ) {
        await this.workspaceAwareStorage.whenWorkspaceReady(normalizedActive);
        this.workspaceAwareStorage.setActiveWorkspace(normalizedActive);
        this.notifyStateChanged();
      }
    } else if (paths.length > 0) {
      const allPaths = this.workspaceAwareStorage.getAllWorkspacePaths();
      if (allPaths.length > 0) {
        await this.workspaceAwareStorage.whenWorkspaceReady(allPaths[0]);
        this.workspaceAwareStorage.setActiveWorkspace(allPaths[0]);
        this.notifyStateChanged();
      }
    }
  }

  /**
   * Dispose all workspace storage references. Called on app shutdown.
   */
  disposeAll(): void {
    for (const prep of this.activePreparations.values()) {
      prep.createdByPrep = false;
    }
    this.activePreparations.clear();
    const allPaths = this.workspaceAwareStorage.getAllWorkspacePaths();
    for (const workspacePath of allPaths) {
      this.workspaceAwareStorage.removeWorkspace(workspacePath);
    }
    this.notifyStateChanged();
  }
}
