import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  StateStorageNotReadyError,
  type IStateStorageReadiness,
  type StateStorageReadinessState,
} from '@ptah-extension/platform-core';
import { WorkspaceAwareStateStorage } from './workspace-aware-state-storage';
import { WorkspaceContextManager } from './workspace-context-manager';

class ControlledStorage implements IStateStorageReadiness {
  private readonly data = new Map<string, unknown>();
  private state: StateStorageReadinessState;
  private resolveReady: (() => void) | null = null;
  private rejectReady: ((error: Error) => void) | null = null;
  private readonly ready: Promise<void>;
  public disposed = false;

  constructor(isReady: boolean) {
    this.state = isReady ? { status: 'ready' } : { status: 'not-ready' };
    this.ready = isReady
      ? Promise.resolve()
      : new Promise<void>((resolve, reject) => {
          this.resolveReady = resolve;
          this.rejectReady = reject;
        });
  }

  markReady(): void {
    this.state = { status: 'ready' };
    this.resolveReady?.();
  }

  failReady(message: string): void {
    this.state = { status: 'not-ready' };
    this.rejectReady?.(new Error(message));
  }

  markNotReady(): void {
    this.state = { status: 'not-ready' };
  }

  get<T>(key: string, defaultValue?: T): T | undefined {
    if (this.state.status !== 'ready') throw new StateStorageNotReadyError();
    return this.data.has(key) ? (this.data.get(key) as T) : defaultValue;
  }

  async update(key: string, value: unknown): Promise<void> {
    if (this.state.status !== 'ready') throw new StateStorageNotReadyError();
    if (value === undefined) this.data.delete(key);
    else this.data.set(key, value);
  }

  keys(): readonly string[] {
    if (this.state.status !== 'ready') throw new StateStorageNotReadyError();
    return [...this.data.keys()];
  }

  getReadinessState(): StateStorageReadinessState {
    return this.state;
  }

  async whenReady(): Promise<void> {
    await this.ready;
  }

  dispose(): void {
    this.disposed = true;
  }
}

const WAIT_FOR_TIMEOUT_MS = 10_000;

// Longer than the wait bound, so that a stalled wait fails with its label.
jest.setTimeout(WAIT_FOR_TIMEOUT_MS + 5_000);

// The bound is elapsed time: a number of event loop turns can end before real
// file system work ends on a loaded machine.
async function waitFor<T>(
  read: () => T | undefined,
  label: string,
): Promise<T> {
  const deadline = performance.now() + WAIT_FOR_TIMEOUT_MS;
  for (;;) {
    const value = read();
    if (value !== undefined) {
      return value;
    }
    if (performance.now() >= deadline) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

const tmpDirs: string[] = [];

async function makeDirs(
  names: readonly string[],
): Promise<{ root: string; paths: Record<string, string> }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ptah-wcm-spec-'));
  tmpDirs.push(root);
  const paths: Record<string, string> = {};
  for (const name of names) {
    const dir = path.join(root, name);
    await fs.mkdir(dir, { recursive: true });
    paths[name] = dir;
  }
  return { root, paths };
}

afterEach(async () => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('WorkspaceContextManager — prepare and synchronous commit', () => {
  it('prepares inactive storage without switching and commits synchronously when no earlier active folder exists', async () => {
    const { root, paths } = await makeDirs(['alpha']);
    const storages = new Map<string, ControlledStorage>();
    const proxy = new WorkspaceAwareStateStorage(
      path.join(root, 'default-storage'),
      (storagePath) => {
        const storage = new ControlledStorage(
          storagePath.endsWith('default-storage'),
        );
        storages.set(storagePath, storage);
        return storage;
      },
    );
    const manager = new WorkspaceContextManager(root, proxy);
    const encodedAlpha = manager.getEncodedPath(paths['alpha']);
    const storagePath = path.join(root, 'workspace-storage', encodedAlpha);

    const prepPromise = manager.prepareWorkspace(paths['alpha']);
    const storage = await waitFor(
      () => storages.get(storagePath),
      'alpha storage',
    );

    expect(manager.getActiveWorkspacePath()).toBeNull();
    expect(manager.getAllWorkspacePaths()).toEqual([
      path.resolve(paths['alpha']),
    ]);

    storage.markReady();
    const prep = await prepPromise;
    expect(prep.success).toBe(true);
    expect(manager.getActiveWorkspacePath()).toBeNull();

    const stateChanges = jest.fn();
    manager.onDidChangeState(stateChanges);
    const activated: string[] = [];

    const commit = manager.commitPreparedWorkspace({
      workspacePath: paths['alpha'],
      expectedActivePath: null,
      preparation: prep,
      canCommit: () => true,
      onActivate: (normalized) => {
        expect(manager.getActiveWorkspacePath()).toBe(normalized);
        activated.push(normalized);
      },
    });

    expect(commit).toEqual({
      ok: true,
      normalizedPath: path.resolve(paths['alpha']),
      encodedPath: encodedAlpha,
      activePath: path.resolve(paths['alpha']),
    });
    expect(activated).toEqual([path.resolve(paths['alpha'])]);
    expect(stateChanges).not.toHaveBeenCalled();
  });

  it('returns failure without registering storage when the folder does not exist', async () => {
    const { root } = await makeDirs([]);
    const missing = path.join(root, 'does-not-exist');
    const proxy = new WorkspaceAwareStateStorage(
      path.join(root, 'default-storage'),
      () => new ControlledStorage(true),
    );
    const manager = new WorkspaceContextManager(root, proxy);

    const prep = await manager.prepareWorkspace(missing);
    expect(prep.success).toBe(false);
    prep.release();

    expect(manager.getAllWorkspacePaths()).toEqual([]);
    expect(manager.getActiveWorkspacePath()).toBeNull();
  });

  it('cleans up newly created unused storage when readiness fails or preparation is abandoned', async () => {
    const { root, paths } = await makeDirs(['alpha', 'beta']);
    const storages = new Map<string, ControlledStorage>();
    const proxy = new WorkspaceAwareStateStorage(
      path.join(root, 'default-storage'),
      (storagePath) => {
        const storage = new ControlledStorage(
          storagePath.endsWith('default-storage'),
        );
        storages.set(storagePath, storage);
        return storage;
      },
    );
    const manager = new WorkspaceContextManager(root, proxy);

    const alphaStoragePath = path.join(
      root,
      'workspace-storage',
      manager.getEncodedPath(paths['alpha']),
    );
    const alphaPrep = manager.prepareWorkspace(paths['alpha']);
    const alphaStorage = await waitFor(
      () => storages.get(alphaStoragePath),
      'alpha storage',
    );
    alphaStorage.failReady('worker crashed');
    const failedPrep = await alphaPrep;
    expect(failedPrep.success).toBe(false);
    failedPrep.release();
    expect(manager.getAllWorkspacePaths()).toEqual([]);
    expect(storages.get(alphaStoragePath)?.disposed).toBe(true);

    const betaStoragePath = path.join(
      root,
      'workspace-storage',
      manager.getEncodedPath(paths['beta']),
    );
    const betaPrepPromise = manager.prepareWorkspace(paths['beta']);
    const betaStorage = await waitFor(
      () => storages.get(betaStoragePath),
      'beta storage',
    );
    betaStorage.markReady();
    const betaPrep = await betaPrepPromise;
    expect(betaPrep.success).toBe(true);

    const abortedCommit = manager.commitPreparedWorkspace({
      workspacePath: paths['beta'],
      expectedActivePath: null,
      preparation: betaPrep,
      canCommit: () => false,
      onActivate: jest.fn(),
    });
    expect(abortedCommit.ok).toBe(false);
    if (!abortedCommit.ok) {
      expect(abortedCommit.reason).toBe('cancelled-or-superseded');
    }
    expect(manager.getAllWorkspacePaths()).toEqual([]);
    expect(storages.get(betaStoragePath)?.disposed).toBe(true);
  });

  it('tracks shared preparations and removes unused context only when the last reference releases without commit', async () => {
    const { root, paths } = await makeDirs(['shared']);
    const storages = new Map<string, ControlledStorage>();
    const proxy = new WorkspaceAwareStateStorage(
      path.join(root, 'default-storage'),
      (storagePath) => {
        const storage = new ControlledStorage(
          storagePath.endsWith('default-storage'),
        );
        storages.set(storagePath, storage);
        return storage;
      },
    );
    const manager = new WorkspaceContextManager(root, proxy);
    const sharedStoragePath = path.join(
      root,
      'workspace-storage',
      manager.getEncodedPath(paths['shared']),
    );

    const p1 = manager.prepareWorkspace(paths['shared']);
    const p2 = manager.prepareWorkspace(paths['shared']);
    const sharedStorage = await waitFor(
      () => storages.get(sharedStoragePath),
      'shared storage',
    );

    sharedStorage.markReady();
    const [h1, h2] = await Promise.all([p1, p2]);
    expect(h1.success).toBe(true);
    expect(h2.success).toBe(true);

    h1.release();
    expect(manager.getAllWorkspacePaths()).toEqual([
      path.resolve(paths['shared']),
    ]);

    const committed = manager.commitPreparedWorkspace({
      workspacePath: paths['shared'],
      expectedActivePath: null,
      preparation: h2,
      canCommit: () => true,
      onActivate: jest.fn(),
    });
    expect(committed.ok).toBe(true);
    expect(manager.getActiveWorkspacePath()).toBe(
      path.resolve(paths['shared']),
    );
    expect(storages.get(sharedStoragePath)?.disposed).toBe(false);
  });

  it('does not remove pre-existing storage on abandonment', async () => {
    const { root, paths } = await makeDirs(['existing']);
    const proxy = new WorkspaceAwareStateStorage(
      path.join(root, 'default-storage'),
      () => new ControlledStorage(true),
    );
    const manager = new WorkspaceContextManager(root, proxy);
    await manager.createWorkspace(paths['existing']);

    const prep = await manager.prepareWorkspace(paths['existing']);
    expect(prep.success).toBe(true);
    prep.release();

    expect(manager.getAllWorkspacePaths()).toEqual([
      path.resolve(paths['existing']),
    ]);
  });

  it('rolls back storage and invokes onRollback when onActivate throws synchronously', async () => {
    const { root, paths } = await makeDirs(['alpha', 'beta']);
    const proxy = new WorkspaceAwareStateStorage(
      path.join(root, 'default-storage'),
      () => new ControlledStorage(true),
    );
    const manager = new WorkspaceContextManager(root, proxy);
    await manager.switchWorkspace(paths['alpha']);

    const prep = await manager.prepareWorkspace(paths['beta']);
    const rollback = jest.fn();

    const result = manager.commitPreparedWorkspace({
      workspacePath: paths['beta'],
      expectedActivePath: paths['alpha'],
      preparation: prep,
      canCommit: () => true,
      onActivate: () => {
        throw new Error('router boom');
      },
      onRollback: rollback,
    });

    expect(result).toEqual({
      ok: false,
      reason: 'lifecycle-failed',
      error: 'router boom',
      activePath: path.resolve(paths['alpha']),
    });
    expect(rollback).toHaveBeenCalledTimes(1);
    expect(manager.getActiveWorkspacePath()).toBe(path.resolve(paths['alpha']));
    expect(manager.getAllWorkspacePaths()).toEqual([
      path.resolve(paths['alpha']),
    ]);
  });

  it('leaves previous folder active and skips onActivate when storage becomes not ready before commit', async () => {
    const { root, paths } = await makeDirs(['alpha', 'beta']);
    const storages = new Map<string, ControlledStorage>();
    const proxy = new WorkspaceAwareStateStorage(
      path.join(root, 'default-storage'),
      (storagePath) => {
        const storage = new ControlledStorage(true);
        storages.set(storagePath, storage);
        return storage;
      },
    );
    const manager = new WorkspaceContextManager(root, proxy);
    await manager.switchWorkspace(paths['alpha']);

    const prep = await manager.prepareWorkspace(paths['beta']);
    const betaStoragePath = path.join(
      root,
      'workspace-storage',
      manager.getEncodedPath(paths['beta']),
    );
    storages.get(betaStoragePath)?.markNotReady();

    const onActivate = jest.fn();
    const result = manager.commitPreparedWorkspace({
      workspacePath: paths['beta'],
      expectedActivePath: paths['alpha'],
      preparation: prep,
      canCommit: () => true,
      onActivate,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('storage-not-ready');
      expect(result.activePath).toBe(path.resolve(paths['alpha']));
    }
    expect(onActivate).not.toHaveBeenCalled();
    expect(manager.getActiveWorkspacePath()).toBe(path.resolve(paths['alpha']));
    expect(manager.getAllWorkspacePaths()).toEqual([
      path.resolve(paths['alpha']),
    ]);
  });

  it('blocks reentrant switchWorkspace and commitPreparedWorkspace during synchronous commit', async () => {
    const { root, paths } = await makeDirs(['alpha', 'beta']);
    const proxy = new WorkspaceAwareStateStorage(
      path.join(root, 'default-storage'),
      () => new ControlledStorage(true),
    );
    const manager = new WorkspaceContextManager(root, proxy);

    const prepAlpha = await manager.prepareWorkspace(paths['alpha']);
    const prepBeta = await manager.prepareWorkspace(paths['beta']);
    let reentrantCommitOk: boolean | null = null;
    let reentrantSwitchError: unknown = null;

    const commit = manager.commitPreparedWorkspace({
      workspacePath: paths['alpha'],
      expectedActivePath: null,
      preparation: prepAlpha,
      canCommit: () => true,
      onActivate: () => {
        const nested = manager.commitPreparedWorkspace({
          workspacePath: paths['beta'],
          expectedActivePath: path.resolve(paths['alpha']),
          preparation: prepBeta,
          canCommit: () => true,
          onActivate: jest.fn(),
        });
        reentrantCommitOk = nested.ok;
        void manager.switchWorkspace(paths['beta']).catch((err: unknown) => {
          reentrantSwitchError = err;
        });
      },
    });

    await Promise.resolve();
    expect(commit.ok).toBe(true);
    expect(reentrantCommitOk).toBe(false);
    expect(reentrantSwitchError).toBeInstanceOf(Error);
    expect(manager.getActiveWorkspacePath()).toBe(path.resolve(paths['alpha']));
    prepBeta.release();
  });

  it('notifies state listeners on compatibility switch, remove and disposeAll', async () => {
    const { root, paths } = await makeDirs(['alpha']);
    const proxy = new WorkspaceAwareStateStorage(
      path.join(root, 'default-storage'),
      () => new ControlledStorage(true),
    );
    const manager = new WorkspaceContextManager(root, proxy);
    const listener = jest.fn();
    const dispose = manager.onDidChangeState(listener);

    await manager.switchWorkspace(paths['alpha']);
    manager.removeWorkspace(paths['alpha']);
    manager.disposeAll();
    expect(listener).toHaveBeenCalledTimes(3);

    dispose();
    await manager.switchWorkspace(paths['alpha']);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('keeps storage that an ordinary registration uses when a commit of the same folder rolls back from null active storage', async () => {
    const { root, paths } = await makeDirs(['alpha']);
    const manager = new WorkspaceContextManager(
      root,
      new WorkspaceAwareStateStorage(
        path.join(root, 'default-storage'),
        () => new ControlledStorage(true),
      ),
    );
    const commit = async (registerDuringPreparation: boolean) => {
      const prep = await manager.prepareWorkspace(paths['alpha']);
      expect(prep.success && prep.createdHere).toBe(true);
      if (registerDuringPreparation) {
        await manager.createWorkspace(paths['alpha']);
      }
      return manager.commitPreparedWorkspace({
        workspacePath: paths['alpha'],
        expectedActivePath: null,
        preparation: prep,
        canCommit: () => true,
        onActivate: () => {
          throw new Error('lifecycle boom');
        },
      });
    };

    expect(await commit(false)).toMatchObject({ ok: false, activePath: null });
    expect(manager.getAllWorkspacePaths()).toEqual([]);

    expect(await commit(true)).toMatchObject({ ok: false, activePath: null });
    expect(manager.getActiveWorkspacePath()).toBeNull();
    expect(manager.getAllWorkspacePaths()).toEqual([
      path.resolve(paths['alpha']),
    ]);
  });

  it('clears active storage without disposing pre-existing context when rollback runs from null active storage', async () => {
    const { root, paths } = await makeDirs(['alpha']);
    const storages = new Map<string, ControlledStorage>();
    const proxy = new WorkspaceAwareStateStorage(
      path.join(root, 'default-storage'),
      (storagePath) => {
        const storage = new ControlledStorage(true);
        storages.set(storagePath, storage);
        return storage;
      },
    );
    const manager = new WorkspaceContextManager(root, proxy);
    await manager.createWorkspace(paths['alpha']);
    const alphaStoragePath = path.join(
      root,
      'workspace-storage',
      manager.getEncodedPath(paths['alpha']),
    );
    expect(manager.getActiveWorkspacePath()).toBeNull();

    const prep = await manager.prepareWorkspace(paths['alpha']);
    expect(prep.success && !prep.createdHere).toBe(true);

    const rollbackErrors: Array<{ step: string; error: unknown }> = [];
    const result = manager.commitPreparedWorkspace({
      workspacePath: paths['alpha'],
      expectedActivePath: null,
      preparation: prep,
      canCommit: () => true,
      onActivate: () => {
        throw new Error('lifecycle boom');
      },
      onRollback: () => {
        throw new Error('rollback boom');
      },
      onRollbackError: (step, error) => {
        rollbackErrors.push({ step, error });
      },
    });

    expect(result).toEqual({
      ok: false,
      reason: 'lifecycle-failed',
      error: 'lifecycle boom',
      activePath: null,
    });
    expect(manager.getActiveWorkspacePath()).toBeNull();
    expect(manager.getAllWorkspacePaths()).toEqual([
      path.resolve(paths['alpha']),
    ]);
    expect(storages.get(alphaStoragePath)?.disposed).toBe(false);
    expect(rollbackErrors).toHaveLength(1);
    expect(rollbackErrors[0]?.step).toBe('lifecycle');
  });

  it('marks a shared preparation committed when createWorkspace starts while pathExists is still pending', async () => {
    const { root, paths } = await makeDirs(['alpha']);
    const storages = new Map<string, ControlledStorage>();
    const proxy = new WorkspaceAwareStateStorage(
      path.join(root, 'default-storage'),
      (storagePath) => {
        const storage = new ControlledStorage(
          storagePath.endsWith('default-storage'),
        );
        storages.set(storagePath, storage);
        return storage;
      },
    );
    const manager = new WorkspaceContextManager(root, proxy);
    const alphaResolved = path.resolve(paths['alpha']);
    const alphaStoragePath = path.join(
      root,
      'workspace-storage',
      manager.getEncodedPath(paths['alpha']),
    );

    let releaseAccess!: () => void;
    let accessCount = 0;
    const accessGate = new Promise<void>((resolve) => {
      releaseAccess = resolve;
    });
    const originalAccess = fsSync.promises.access.bind(fsSync.promises);
    const accessSpy = jest
      .spyOn(fsSync.promises, 'access')
      .mockImplementation(async (targetPath, mode) => {
        if (path.resolve(String(targetPath)) === alphaResolved) {
          accessCount += 1;
          await accessGate;
          return undefined;
        }
        return originalAccess(targetPath, mode);
      });

    try {
      const prepPromise = manager.prepareWorkspace(paths['alpha']);
      const createPromise = manager.createWorkspace(paths['alpha']);
      await waitFor(
        () => (accessCount >= 2 ? true : undefined),
        'both pathExists calls',
      );
      expect(manager.getAllWorkspacePaths()).toEqual([]);

      releaseAccess();
      const createResult = await createPromise;
      expect(createResult.success).toBe(true);

      const alphaStorage = await waitFor(
        () => storages.get(alphaStoragePath),
        'alpha storage',
      );
      alphaStorage.markReady();
      const prep = await prepPromise;

      // Simulating a superseded activation releasing its preparation handle.
      prep.release();
      expect(manager.getAllWorkspacePaths()).toEqual([alphaResolved]);
      expect(alphaStorage.disposed).toBe(false);
    } finally {
      accessSpy.mockRestore();
    }
  });
});
