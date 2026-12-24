import 'reflect-metadata';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  createEvent,
  StateStorageNotReadyError,
  type IStateStorageReadiness,
  type IWorkspaceLifecycleProvider,
  type IWorkspaceProvider,
  type StateStorageReadinessState,
} from '@ptah-extension/platform-core';
import {
  WorkspaceAwareStateStorage,
  WorkspaceContextManager,
} from '@ptah-extension/vscode-core';
import {
  INTERNAL_SOURCE,
  runWithRpcSource,
  type RpcSource,
} from '../remote-access/rpc-caller-context';
import {
  WorkspaceActivationCoordinator,
  type WorkspaceActivationWindowHost,
} from './workspace-activation';

class ControlledStorage implements IStateStorageReadiness {
  private readonly data = new Map<string, unknown>();
  private state: StateStorageReadinessState;
  private resolveReady: (() => void) | null = null;
  private rejectReady: ((err: Error) => void) | null = null;
  private readonly ready: Promise<void>;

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
}

class FakeDesktopWorkspaceProvider
  implements IWorkspaceProvider, IWorkspaceLifecycleProvider
{
  private folders: string[] = [];
  private activeFolder: string | undefined;
  private readonly fireFoldersChange: (data: void) => void;
  readonly onDidChangeWorkspaceFolders: IWorkspaceProvider['onDidChangeWorkspaceFolders'];
  readonly onDidChangeConfiguration: IWorkspaceProvider['onDidChangeConfiguration'];
  readonly addFolderCalls: string[] = [];
  readonly setActiveFolderCalls: string[] = [];
  public pendingOrigin: string | null = null;
  throwOnActivate: Error | null = null;

  constructor() {
    const [folderEvent, fireFolders] = createEvent<void>();
    this.onDidChangeWorkspaceFolders = folderEvent;
    this.fireFoldersChange = fireFolders;
    const [configEvent] = createEvent<{
      affectsConfiguration(s: string): boolean;
    }>();
    this.onDidChangeConfiguration = configEvent;
  }

  getWorkspaceFolders(): string[] {
    return [...this.folders];
  }

  getWorkspaceRoot(): string | undefined {
    return this.activeFolder ?? this.folders[0];
  }

  getConfiguration<T>(
    _section: string,
    _key: string,
    defaultValue?: T,
  ): T | undefined {
    return defaultValue;
  }

  async setConfiguration(): Promise<void> {
    return undefined;
  }

  addFolder(folderPath: string): void {
    this.addFolderCalls.push(folderPath);
    const resolved = path.resolve(folderPath);
    if (this.folders.some((f) => path.resolve(f) === resolved)) {
      return;
    }
    this.folders.push(resolved);
    if (this.folders.length === 1) {
      this.activeFolder = resolved;
    }
    this.fireFoldersChange(undefined as unknown as void);
  }

  removeFolder(folderPath: string): void {
    const resolved = path.resolve(folderPath);
    const idx = this.folders.findIndex((f) => path.resolve(f) === resolved);
    if (idx === -1) return;
    this.folders.splice(idx, 1);
    if (this.activeFolder && path.resolve(this.activeFolder) === resolved) {
      this.activeFolder = this.folders[0] ?? undefined;
    }
    this.fireFoldersChange(undefined as unknown as void);
  }

  setActiveFolder(folderPath: string): void {
    this.setActiveFolderCalls.push(folderPath);
    if (this.throwOnActivate) {
      throw this.throwOnActivate;
    }
    const resolved = path.resolve(folderPath);
    if (!this.folders.some((f) => path.resolve(f) === resolved)) {
      return;
    }
    if (this.activeFolder === resolved) {
      this.pendingOrigin = null;
      return;
    }
    this.activeFolder = resolved;
    this.fireFoldersChange(undefined as unknown as void);
  }

  getActiveFolder(): string | undefined {
    return this.activeFolder;
  }

  setPendingOrigin(origin: string | null): void {
    this.pendingOrigin = origin;
  }
}

async function waitFor<T>(
  read: () => T | undefined,
  label: string,
): Promise<T> {
  // File-system work on a busy computer can need more than some event-loop turns.
  const deadline = Date.now() + 4_000;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) {
      return value;
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function requireActivation(outcome: {
  activation?: {
    activationId: string;
    generation: number;
    state: string;
    activePath: string | null;
  };
}): {
  activationId: string;
  generation: number;
  state: string;
  activePath: string | null;
} {
  if (!outcome.activation) {
    throw new Error('Expected activation result');
  }
  return outcome.activation;
}

const tmpDirs: string[] = [];

async function buildHarness(options?: {
  autoReady?: boolean;
  initialMainWindowId?: number | null;
  bindHost?: boolean;
  resolveHostImpl?: () => WorkspaceActivationWindowHost | undefined;
  onWindowDestroyedImpl?: (windowId: number, cb: () => void) => boolean;
}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ptah-act-spec-'));
  tmpDirs.push(root);
  const alpha = path.join(root, 'alpha');
  const beta = path.join(root, 'beta');
  const gamma = path.join(root, 'gamma');
  await fs.mkdir(alpha, { recursive: true });
  await fs.mkdir(beta, { recursive: true });
  await fs.mkdir(gamma, { recursive: true });

  const storages = new Map<string, ControlledStorage>();
  const proxy = new WorkspaceAwareStateStorage(
    path.join(root, 'default-storage'),
    (storagePath) => {
      const ready =
        storagePath.endsWith('default-storage') || (options?.autoReady ?? true);
      const storage = new ControlledStorage(ready);
      storages.set(storagePath, storage);
      return storage;
    },
  );
  const contextManager = new WorkspaceContextManager(root, proxy);
  const workspace = new FakeDesktopWorkspaceProvider();

  let currentMainWindowId: number | null =
    options?.initialMainWindowId === undefined
      ? 10
      : options.initialMainWindowId;
  let mainWindowIdOverride: (() => number | null) | null = null;
  const destroyCallbacks = new Map<number, Array<() => void>>();

  const windowHost: WorkspaceActivationWindowHost = {
    mainWindowId: () =>
      mainWindowIdOverride ? mainWindowIdOverride() : currentMainWindowId,
    onWindowDestroyed: (windowId, cb) => {
      if (options?.onWindowDestroyedImpl) {
        return options.onWindowDestroyedImpl(windowId, cb);
      }
      const list = destroyCallbacks.get(windowId) ?? [];
      list.push(cb);
      destroyCallbacks.set(windowId, list);
      return true;
    },
  };

  let resolveHostOverride:
    (() => WorkspaceActivationWindowHost | undefined) | null = null;

  const committedPaths: string[] = [];
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const coordinator = new WorkspaceActivationCoordinator({
    workspaceProvider: workspace,
    workspaceLifecycle: workspace,
    workspaceContextManager: contextManager,
    logger,
    resolveWindowHost:
      options?.bindHost === false
        ? undefined
        : () => {
            if (resolveHostOverride) {
              return resolveHostOverride();
            }
            if (options?.resolveHostImpl) {
              return options.resolveHostImpl();
            }
            return windowHost;
          },
    onCommitted: (p) => committedPaths.push(p),
  });

  workspace.onDidChangeWorkspaceFolders(() => {
    coordinator.supersedeExternal();
  });
  contextManager.onDidChangeState(() => {
    coordinator.supersedeExternal();
  });

  return {
    root,
    alpha,
    beta,
    gamma,
    storages,
    proxy,
    contextManager,
    workspace,
    coordinator,
    committedPaths,
    logger,
    windowHost,
    setMainWindowId: (id: number | null) => {
      currentMainWindowId = id;
    },
    setMainWindowIdFn: (fn: (() => number | null) | null) => {
      mainWindowIdOverride = fn;
    },
    setResolveHostFn: (
      fn: (() => WorkspaceActivationWindowHost | undefined) | null,
    ) => {
      resolveHostOverride = fn;
    },
    triggerWindowDestroyed: (windowId: number) => {
      const list = destroyCallbacks.get(windowId) ?? [];
      destroyCallbacks.delete(windowId);
      for (const cb of list) cb();
    },
    storageFor: (folderPath: string) =>
      storages.get(
        path.join(
          root,
          'workspace-storage',
          contextManager.getEncodedPath(folderPath),
        ),
      ),
  };
}

afterEach(async () => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('WorkspaceActivationCoordinator', () => {
  it('activates the first folder from no earlier active folder and deduplicates begin and commit', async () => {
    const h = await buildHarness();
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };

    const begin1 = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'act-1' }, {}),
    );
    const beginDup = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'act-1' }, {}),
    );
    expect(begin1).toEqual(beginDup);
    expect(begin1.activation).toEqual({
      activationId: 'act-1',
      generation: 1,
      state: 'pending',
      activePath: null,
    });

    const commit1 = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'act-1',
          generation: 1,
          expectedActive: null,
          register: true,
        },
        { path: h.alpha },
      ),
    );
    expect(commit1.success).toBe(true);
    expect(commit1.activation).toEqual({
      activationId: 'act-1',
      generation: 1,
      state: 'active',
      activePath: path.resolve(h.alpha),
    });
    expect(h.workspace.getActiveFolder()).toBe(path.resolve(h.alpha));
    expect(h.contextManager.getActiveWorkspacePath()).toBe(
      path.resolve(h.alpha),
    );
    expect(h.committedPaths).toEqual([h.alpha]);

    // Late/retried commit never commits a second time or re-runs callbacks.
    const commitRetry = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'act-1',
          generation: 1,
          expectedActive: null,
          register: true,
        },
        { path: h.alpha },
      ),
    );
    expect(commitRetry).toEqual(commit1);
    expect(h.committedPaths).toHaveLength(1);
    expect(h.workspace.addFolderCalls).toHaveLength(1);
  });

  it('refuses remote, internal, missing-windowId, and other-window callers before any effect', async () => {
    const h = await buildHarness();
    const remote: RpcSource = {
      kind: 'remote',
      deviceId: 'dev-1',
      clientId: 'cli-1',
    };
    const otherWindow: RpcSource = { kind: 'desktop', windowId: 99 };
    const missingWindowId: RpcSource = { kind: 'desktop' };

    await expect(
      runWithRpcSource(remote, () =>
        h.coordinator.handle({ action: 'begin', activationId: 'r-1' }, {}),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });

    await expect(
      h.coordinator.handle({ action: 'begin', activationId: 'i-1' }, {}),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
    expect(INTERNAL_SOURCE.kind).toBe('internal');

    await expect(
      runWithRpcSource(missingWindowId, () =>
        h.coordinator.handle({ action: 'begin', activationId: 'd-0' }, {}),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });

    await expect(
      runWithRpcSource(otherWindow, () =>
        h.coordinator.handle({ action: 'begin', activationId: 'w-99' }, {}),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });

    expect(h.workspace.getWorkspaceFolders()).toEqual([]);
    expect(h.contextManager.getAllWorkspacePaths()).toEqual([]);
  });

  it('bypasses slow readiness for status and invalidate, preventing late registration or activation', async () => {
    const h = await buildHarness({ autoReady: false });
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };

    const began = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'slow-1' }, {}),
    );
    const generation = requireActivation(began).generation;

    const commitPromise = runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'slow-1',
          generation,
          expectedActive: null,
          register: true,
        },
        { path: h.alpha },
      ),
    );
    const alphaStorage = await waitFor(
      () => h.storageFor(h.alpha),
      'alpha storage',
    );

    // Status responds immediately while prepare awaits readiness.
    const statusPending = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        { action: 'status', activationId: 'slow-1', generation },
        {},
      ),
    );
    expect(statusPending).toEqual({
      success: true,
      activation: {
        activationId: 'slow-1',
        generation,
        state: 'pending',
        activePath: null,
      },
    });

    // Invalidate fences immediately before readiness finishes.
    const invalidated = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        { action: 'invalidate', activationId: 'slow-1', generation },
        {},
      ),
    );
    expect(invalidated).toEqual({
      success: true,
      activation: {
        activationId: 'slow-1',
        generation,
        state: 'invalidated',
        activePath: null,
      },
    });

    // Now readiness finishes late — nothing is registered or activated.
    alphaStorage.markReady();
    const commitOutcome = await commitPromise;
    expect(commitOutcome.success).toBe(false);
    expect(commitOutcome.activation?.state).toBe('invalidated');
    expect(h.workspace.getWorkspaceFolders()).toEqual([]);
    expect(h.contextManager.getAllWorkspacePaths()).toEqual([]);
    expect(h.contextManager.getActiveWorkspacePath()).toBeNull();
    expect(h.committedPaths).toEqual([]);

    // Repeated status and late commit stay invalidated and never reopen the fenced key.
    const statusAfter = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        { action: 'status', activationId: 'slow-1', generation },
        {},
      ),
    );
    expect(statusAfter.activation?.state).toBe('invalidated');

    const reopenAttempt = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'slow-1' }, {}),
    );
    expect(reopenAttempt.success).toBe(false);
    expect(reopenAttempt.activation?.state).toBe('invalidated');
  });

  it('returns existing active outcome when commit wins before invalidate', async () => {
    const h = await buildHarness();
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };

    const began = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'win-1' }, {}),
    );
    const generation = requireActivation(began).generation;

    const committed = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'win-1',
          generation,
          expectedActive: null,
          register: true,
        },
        { path: h.alpha },
      ),
    );
    expect(committed.success).toBe(true);

    const lateInvalidate = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        { action: 'invalidate', activationId: 'win-1', generation },
        {},
      ),
    );
    expect(lateInvalidate).toEqual({
      success: true,
      activation: {
        activationId: 'win-1',
        generation,
        state: 'active',
        activePath: path.resolve(h.alpha),
      },
    });
  });

  it('supersedes an activation across competing A -> B -> A switches during preparation', async () => {
    const h = await buildHarness({ autoReady: false });
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };

    await h.contextManager.createWorkspace(h.alpha);
    h.storageFor(h.alpha)?.markReady();
    await h.contextManager.switchWorkspace(h.alpha);
    h.workspace.addFolder(h.alpha);
    h.workspace.setActiveFolder(h.alpha);

    const began = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'aba-1' }, {}),
    );
    const generation = requireActivation(began).generation;

    const commitPromise = runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'aba-1',
          generation,
          expectedActive: h.alpha,
          register: true,
        },
        { path: h.beta },
      ),
    );
    await waitFor(() => h.storageFor(h.beta), 'beta storage');

    // External switch A -> B -> A while beta preparation is pending.
    await h.contextManager.createWorkspace(h.beta);
    h.storageFor(h.beta)?.markReady();
    await h.contextManager.switchWorkspace(h.beta);
    h.workspace.addFolder(h.beta);
    h.workspace.setActiveFolder(h.beta);
    await h.contextManager.switchWorkspace(h.alpha);
    h.workspace.setActiveFolder(h.alpha);

    const outcome = await commitPromise;
    expect(outcome.success).toBe(false);
    expect(outcome.activation?.state).toBe('superseded');
    expect(h.contextManager.getActiveWorkspacePath()).toBe(
      path.resolve(h.alpha),
    );
    expect(h.workspace.getActiveFolder()).toBe(path.resolve(h.alpha));
  });

  it('deduplicates concurrent identical commits and rejects conflicting parameters', async () => {
    const h = await buildHarness({ autoReady: false });
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };

    const began = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'dup-1' }, {}),
    );
    const generation = requireActivation(began).generation;

    const p1 = runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'dup-1',
          generation,
          expectedActive: null,
          register: true,
        },
        { path: h.alpha },
      ),
    );
    const p2 = runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'dup-1',
          generation,
          expectedActive: null,
          register: true,
        },
        { path: h.alpha },
      ),
    );
    const conflict = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'dup-1',
          generation,
          expectedActive: null,
          register: true,
        },
        { path: h.beta },
      ),
    );
    expect(conflict.success).toBe(false);

    const alphaStorage = await waitFor(
      () => h.storageFor(h.alpha),
      'alpha storage',
    );
    alphaStorage.markReady();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.success).toBe(true);
    expect(r2).toEqual(r1);
    expect(h.committedPaths).toEqual([h.alpha]);
  });

  it('rolls back storage and newly added folder on synchronous lifecycle failure, preserving pre-existing registration', async () => {
    const h = await buildHarness();
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };

    await h.contextManager.switchWorkspace(h.alpha);
    h.workspace.addFolder(h.alpha);
    h.workspace.setActiveFolder(h.alpha);

    const began = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'fail-1' }, {}),
    );
    const gen = requireActivation(began).generation;
    h.workspace.throwOnActivate = new Error('router failure');

    const outcome = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'fail-1',
          generation: gen,
          expectedActive: h.alpha,
          register: true,
        },
        { path: h.beta },
      ),
    );

    expect(outcome.success).toBe(false);
    expect(outcome.activation).toEqual({
      activationId: 'fail-1',
      generation: gen,
      state: 'failed',
      activePath: path.resolve(h.alpha),
    });
    expect(h.contextManager.getActiveWorkspacePath()).toBe(
      path.resolve(h.alpha),
    );
    expect(h.workspace.getActiveFolder()).toBe(path.resolve(h.alpha));
    expect(h.workspace.getWorkspaceFolders()).toEqual([path.resolve(h.alpha)]);
    expect(h.contextManager.getAllWorkspacePaths()).toEqual([
      path.resolve(h.alpha),
    ]);
  });

  it('invalidates and purges keys on window destruction so a successor window cannot read or reuse them', async () => {
    const h = await buildHarness({ autoReady: false });
    const win10: RpcSource = { kind: 'desktop', windowId: 10 };
    const win20: RpcSource = { kind: 'desktop', windowId: 20 };

    const began = await runWithRpcSource(win10, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'win-life-1' }, {}),
    );
    const winLifeGen = requireActivation(began).generation;
    const commitPromise = runWithRpcSource(win10, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'win-life-1',
          generation: winLifeGen,
          expectedActive: null,
          register: true,
        },
        { path: h.alpha },
      ),
    );
    const alphaStorage = await waitFor(
      () => h.storageFor(h.alpha),
      'alpha storage',
    );

    // Window 10 closes and window 20 becomes main window.
    h.setMainWindowId(20);
    h.triggerWindowDestroyed(10);

    alphaStorage.markReady();
    const outcome = await commitPromise;
    expect(outcome.success).toBe(false);
    expect(h.workspace.getWorkspaceFolders()).toEqual([]);

    // Window 20 querying win10's activationId gets unknown (proves nothing, leaks nothing).
    const statusFromNewWindow = await runWithRpcSource(win20, () =>
      h.coordinator.handle(
        {
          action: 'status',
          activationId: 'win-life-1',
          generation: winLifeGen,
        },
        {},
      ),
    );
    expect(statusFromNewWindow).toEqual({
      success: false,
      error: 'Unknown activation key',
    });
  });

  it('returns unknown-key failure for unrecorded keys and bounds retained terminal records', async () => {
    const h = await buildHarness();
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };

    const unknownStatus = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        { action: 'status', activationId: 'never-seen', generation: 1 },
        {},
      ),
    );
    expect(unknownStatus).toEqual({
      success: false,
      error: 'Unknown activation key',
    });

    for (let i = 0; i < 80; i += 1) {
      const id = `bound-${i}`;
      const began = await runWithRpcSource(desktop, () =>
        h.coordinator.handle({ action: 'begin', activationId: id }, {}),
      );
      await runWithRpcSource(desktop, () =>
        h.coordinator.handle(
          {
            action: 'invalidate',
            activationId: id,
            generation: requireActivation(began).generation,
          },
          {},
        ),
      );
    }

    // Oldest entries were evicted, newest entry is still retained.
    const oldest = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        { action: 'status', activationId: 'bound-0', generation: 1 },
        {},
      ),
    );
    expect(oldest).toEqual({
      success: false,
      error: 'Unknown activation key',
    });

    const newest = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        { action: 'status', activationId: 'bound-79', generation: 159 },
        {},
      ),
    );
    expect(newest.success).toBe(true);
    expect(newest.activation?.state).toBe('invalidated');
  });

  it('fails closed with REMOTE_FORBIDDEN when window host is unbound, throws, or returns null mainWindowId', async () => {
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };

    // 1. Unbound window host (resolveWindowHost omitted or returning undefined)
    const unbound = await buildHarness({ bindHost: false });
    for (const req of [
      { action: 'begin', activationId: 'unbound-1' },
      { action: 'status', activationId: 'unbound-1', generation: 1 },
      { action: 'invalidate', activationId: 'unbound-1', generation: 1 },
      {
        action: 'commit',
        activationId: 'unbound-1',
        generation: 1,
        expectedActive: null,
        register: true,
      },
    ] as const) {
      await expect(
        runWithRpcSource(desktop, () =>
          unbound.coordinator.handle(req, { path: unbound.alpha }),
        ),
      ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
    }
    await expect(
      runWithRpcSource(desktop, async () =>
        unbound.coordinator.verifyPendingForPicker({
          activationId: 'unbound-1',
          generation: 1,
        }),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });

    // 2. resolveWindowHost returns undefined
    const returnsUndefined = await buildHarness({
      resolveHostImpl: () => undefined,
    });
    await expect(
      runWithRpcSource(desktop, () =>
        returnsUndefined.coordinator.handle(
          { action: 'begin', activationId: 'undef-1' },
          {},
        ),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });

    // 3. resolveWindowHost throws
    const hostResolverThrows = await buildHarness({
      resolveHostImpl: () => {
        throw new Error('container failure');
      },
    });
    await expect(
      runWithRpcSource(desktop, () =>
        hostResolverThrows.coordinator.handle(
          { action: 'begin', activationId: 'throw-resolve-1' },
          {},
        ),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });

    // 4. windowHost.mainWindowId() throws
    const mainIdThrows = await buildHarness();
    mainIdThrows.setMainWindowIdFn(() => {
      throw new Error('destroyed webContents');
    });
    await expect(
      runWithRpcSource(desktop, () =>
        mainIdThrows.coordinator.handle(
          { action: 'begin', activationId: 'throw-main-1' },
          {},
        ),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });

    // 5. windowHost.mainWindowId() returns null
    const nullMain = await buildHarness({ initialMainWindowId: null });
    await expect(
      runWithRpcSource(desktop, () =>
        nullMain.coordinator.handle(
          { action: 'begin', activationId: 'null-main-1' },
          {},
        ),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });

    expect(unbound.workspace.getWorkspaceFolders()).toEqual([]);
    expect(nullMain.contextManager.getAllWorkspacePaths()).toEqual([]);
  });

  it('treats pending records as non-current when window host disappears, throws, or becomes null mid-prepare', async () => {
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };

    for (const mode of ['unbound', 'throws', 'null'] as const) {
      const h = await buildHarness({ autoReady: false });
      const began = await runWithRpcSource(desktop, () =>
        h.coordinator.handle(
          { action: 'begin', activationId: `mid-${mode}` },
          {},
        ),
      );
      const generation = requireActivation(began).generation;

      const commitPromise = runWithRpcSource(desktop, () =>
        h.coordinator.handle(
          {
            action: 'commit',
            activationId: `mid-${mode}`,
            generation,
            expectedActive: null,
            register: true,
          },
          { path: h.alpha },
        ),
      );
      const alphaStorage = await waitFor(
        () => h.storageFor(h.alpha),
        `alpha storage (${mode})`,
      );

      if (mode === 'unbound') {
        h.setResolveHostFn(() => undefined);
      } else if (mode === 'throws') {
        h.setMainWindowIdFn(() => {
          throw new Error('host lost');
        });
      } else {
        h.setMainWindowId(null);
      }

      alphaStorage.markReady();
      const outcome = await commitPromise;
      expect(outcome.success).toBe(false);
      expect(outcome.activation?.state).toBe('superseded');
      expect(h.workspace.getWorkspaceFolders()).toEqual([]);
      expect(h.contextManager.getAllWorkspacePaths()).toEqual([]);
      expect(h.contextManager.getActiveWorkspacePath()).toBeNull();
      expect(h.committedPaths).toEqual([]);
    }
  });

  it('refuses begin when host cannot watch window destruction (returns false, missing, or throws) without leaving state', async () => {
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };

    // 1. onWindowDestroyed returns false
    const returnsFalse = await buildHarness({
      onWindowDestroyedImpl: () => false,
    });
    const refusedFalse = await runWithRpcSource(desktop, () =>
      returnsFalse.coordinator.handle(
        { action: 'begin', activationId: 'watch-false' },
        {},
      ),
    );
    expect(refusedFalse.success).toBe(false);
    expect(refusedFalse.activation).toBeUndefined();
    const statusAfterFalse = await runWithRpcSource(desktop, () =>
      returnsFalse.coordinator.handle(
        { action: 'status', activationId: 'watch-false', generation: 1 },
        {},
      ),
    );
    expect(statusAfterFalse).toEqual({
      success: false,
      error: 'Unknown activation key',
    });

    // 2. onWindowDestroyed missing at runtime (untyped JS host)
    const missingWatch = await buildHarness();
    missingWatch.setResolveHostFn(
      () =>
        ({
          mainWindowId: () => 10,
        }) as unknown as WorkspaceActivationWindowHost,
    );
    const refusedMissing = await runWithRpcSource(desktop, () =>
      missingWatch.coordinator.handle(
        { action: 'begin', activationId: 'watch-missing' },
        {},
      ),
    );
    expect(refusedMissing.success).toBe(false);
    expect(refusedMissing.activation).toBeUndefined();

    // 3. onWindowDestroyed throws
    const throwsWatch = await buildHarness({
      onWindowDestroyedImpl: () => {
        throw new Error('cannot subscribe');
      },
    });
    const refusedThrows = await runWithRpcSource(desktop, () =>
      throwsWatch.coordinator.handle(
        { action: 'begin', activationId: 'watch-throw' },
        {},
      ),
    );
    expect(refusedThrows.success).toBe(false);
    expect(refusedThrows.activation).toBeUndefined();
  });

  it('S1: succeeds after removing the active folder of two for the remaining folder and a third folder, while still catching storage changes during preparation', async () => {
    const h = await buildHarness();
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };

    await h.contextManager.switchWorkspace(h.alpha);
    await h.contextManager.createWorkspace(h.beta);
    h.workspace.addFolder(h.alpha);
    h.workspace.addFolder(h.beta);
    h.workspace.setActiveFolder(h.alpha);

    // Remove the active folder (alpha): storage active -> null, lifecycle active -> beta.
    h.contextManager.removeWorkspace(h.alpha);
    h.workspace.removeFolder(h.alpha);
    expect(h.contextManager.getActiveWorkspacePath()).toBeNull();
    expect(h.workspace.getActiveFolder()).toBe(path.resolve(h.beta));

    // Commit to remaining folder beta (register: false).
    const beginBeta = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 's1-beta' }, {}),
    );
    const betaAct = requireActivation(beginBeta);
    expect(betaAct.activePath).toBe(path.resolve(h.beta));

    const commitBeta = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 's1-beta',
          generation: betaAct.generation,
          expectedActive: betaAct.activePath,
          register: false,
        },
        { path: h.beta },
      ),
    );
    expect(commitBeta.success).toBe(true);
    expect(commitBeta.activation?.state).toBe('active');
    expect(commitBeta.activation?.activePath).toBe(path.resolve(h.beta));
    expect(h.contextManager.getActiveWorkspacePath()).toBe(
      path.resolve(h.beta),
    );

    // Repeat removal of active folder (now beta of [beta, gamma]) and commit third folder.
    await h.contextManager.createWorkspace(h.gamma);
    h.workspace.addFolder(h.gamma);
    h.contextManager.removeWorkspace(h.beta);
    h.workspace.removeFolder(h.beta);
    expect(h.contextManager.getActiveWorkspacePath()).toBeNull();
    expect(h.workspace.getActiveFolder()).toBe(path.resolve(h.gamma));

    const tempThird = path.join(h.root, 'delta');
    await fs.mkdir(tempThird, { recursive: true });
    const beginThird = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 's1-delta' }, {}),
    );
    const thirdAct = requireActivation(beginThird);
    expect(thirdAct.activePath).toBe(path.resolve(h.gamma));

    const commitThird = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 's1-delta',
          generation: thirdAct.generation,
          expectedActive: thirdAct.activePath,
          register: true,
        },
        { path: tempThird },
      ),
    );
    expect(commitThird.success).toBe(true);
    expect(commitThird.activation?.state).toBe('active');
    expect(commitThird.activation?.activePath).toBe(path.resolve(tempThird));

    // Storage change during preparation is still caught even when lifecycle did not fire.
    const slowH = await buildHarness({ autoReady: false });
    await slowH.contextManager.createWorkspace(slowH.alpha);
    slowH.storageFor(slowH.alpha)?.markReady();
    await slowH.contextManager.switchWorkspace(slowH.alpha);
    await slowH.contextManager.createWorkspace(slowH.beta);
    slowH.storageFor(slowH.beta)?.markReady();
    slowH.workspace.addFolder(slowH.alpha);
    slowH.workspace.addFolder(slowH.beta);
    slowH.workspace.setActiveFolder(slowH.alpha);
    slowH.contextManager.removeWorkspace(slowH.alpha);
    slowH.workspace.removeFolder(slowH.alpha);

    const beginSlow = await runWithRpcSource(desktop, () =>
      slowH.coordinator.handle(
        { action: 'begin', activationId: 's1-prep' },
        {},
      ),
    );
    const slowAct = requireActivation(beginSlow);
    const commitSlowPromise = runWithRpcSource(desktop, () =>
      slowH.coordinator.handle(
        {
          action: 'commit',
          activationId: 's1-prep',
          generation: slowAct.generation,
          expectedActive: slowAct.activePath,
          register: true,
        },
        { path: slowH.gamma },
      ),
    );
    const gammaStorage = await waitFor(
      () => slowH.storageFor(slowH.gamma),
      'gamma storage',
    );
    // Mutate storage active directly mid-prepare without lifecycle change.
    slowH.proxy.setActiveWorkspace(path.resolve(slowH.beta));
    gammaStorage.markReady();

    const slowOutcome = await commitSlowPromise;
    expect(slowOutcome.success).toBe(false);
    expect(slowOutcome.activation?.state).toBe('superseded');
  });

  it('S2: rolls back added folder, storage, active folder, and origin token when a folder listener throws during addFolder and removeFolder', async () => {
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };

    // 1. No earlier folder: addFolder mutates state then listener throws.
    const emptyH = await buildHarness();
    let throwOnAdd = true;
    emptyH.workspace.onDidChangeWorkspaceFolders(() => {
      if (throwOnAdd) {
        throwOnAdd = false;
        throw new Error('destroyed webContents');
      }
    });

    const beginEmpty = await runWithRpcSource(desktop, () =>
      emptyH.coordinator.handle(
        { action: 'begin', activationId: 's2-empty' },
        {},
      ),
    );
    const emptyGen = requireActivation(beginEmpty).generation;
    const failEmpty = await runWithRpcSource(desktop, () =>
      emptyH.coordinator.handle(
        {
          action: 'commit',
          activationId: 's2-empty',
          generation: emptyGen,
          expectedActive: null,
          register: true,
        },
        { path: emptyH.alpha, origin: 'origin-empty' },
      ),
    );
    expect(failEmpty.success).toBe(false);
    expect(failEmpty.activation).toEqual({
      activationId: 's2-empty',
      generation: emptyGen,
      state: 'failed',
      activePath: null,
    });
    expect(emptyH.workspace.getWorkspaceFolders()).toEqual([]);
    expect(emptyH.workspace.getActiveFolder()).toBeUndefined();
    expect(emptyH.workspace.pendingOrigin).toBeNull();
    expect(emptyH.contextManager.getAllWorkspacePaths()).toEqual([]);
    expect(emptyH.contextManager.getActiveWorkspacePath()).toBeNull();

    // Subsequent activation still succeeds cleanly.
    const retryBegin = await runWithRpcSource(desktop, () =>
      emptyH.coordinator.handle(
        { action: 'begin', activationId: 's2-after' },
        {},
      ),
    );
    const retryCommit = await runWithRpcSource(desktop, () =>
      emptyH.coordinator.handle(
        {
          action: 'commit',
          activationId: 's2-after',
          generation: requireActivation(retryBegin).generation,
          expectedActive: null,
          register: true,
        },
        { path: emptyH.alpha },
      ),
    );
    expect(retryCommit.success).toBe(true);

    // 2. With earlier folder alpha: listener throws on addFolder AND on rollback's removeFolder;
    // setActiveFolder(previous) still runs because each undo step has its own try.
    const prevH = await buildHarness();
    await prevH.contextManager.switchWorkspace(prevH.alpha);
    prevH.workspace.addFolder(prevH.alpha);
    prevH.workspace.setActiveFolder(prevH.alpha);

    let throwDuringAddOrRemove = false;
    prevH.workspace.onDidChangeWorkspaceFolders(() => {
      if (throwDuringAddOrRemove) {
        throw new Error('listener crashed');
      }
    });

    const beginPrev = await runWithRpcSource(desktop, () =>
      prevH.coordinator.handle(
        { action: 'begin', activationId: 's2-prev' },
        {},
      ),
    );
    const prevGen = requireActivation(beginPrev).generation;
    throwDuringAddOrRemove = true;
    const failPrev = await runWithRpcSource(desktop, () =>
      prevH.coordinator.handle(
        {
          action: 'commit',
          activationId: 's2-prev',
          generation: prevGen,
          expectedActive: prevH.alpha,
          register: true,
        },
        { path: prevH.beta, origin: 'origin-prev' },
      ),
    );
    throwDuringAddOrRemove = false;

    expect(failPrev.success).toBe(false);
    expect(failPrev.activation).toEqual({
      activationId: 's2-prev',
      generation: prevGen,
      state: 'failed',
      activePath: path.resolve(prevH.alpha),
    });
    expect(prevH.workspace.getWorkspaceFolders()).toEqual([
      path.resolve(prevH.alpha),
    ]);
    expect(prevH.workspace.getActiveFolder()).toBe(path.resolve(prevH.alpha));
    expect(prevH.workspace.pendingOrigin).toBeNull();
    expect(prevH.contextManager.getActiveWorkspacePath()).toBe(
      path.resolve(prevH.alpha),
    );
    expect(prevH.contextManager.getAllWorkspacePaths()).toEqual([
      path.resolve(prevH.alpha),
    ]);
  });

  it('S2: restores the previous folder when a listener throws after activation and again during each undo step', async () => {
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };
    const h = await buildHarness();
    await h.contextManager.switchWorkspace(h.beta);
    h.workspace.addFolder(h.alpha);
    h.workspace.addFolder(h.beta);
    h.workspace.setActiveFolder(h.beta);
    const target = path.resolve(h.gamma);
    let failing = false;
    h.workspace.onDidChangeWorkspaceFolders(() => {
      if (h.workspace.getActiveFolder() === target) failing = true;
      if (failing) throw new Error('listener crashed');
    });

    const begin = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 's2-late' }, {}),
    );
    const outcome = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 's2-late',
          generation: requireActivation(begin).generation,
          expectedActive: h.beta,
          register: true,
        },
        { path: h.gamma },
      ),
    );

    expect(failing).toBe(true);
    expect(outcome.activation).toMatchObject({
      state: 'failed',
      activePath: path.resolve(h.beta),
    });
    expect(h.workspace.getActiveFolder()).toBe(path.resolve(h.beta));
    expect(h.contextManager.getActiveWorkspacePath()).toBe(
      path.resolve(h.beta),
    );
    expect(h.workspace.getWorkspaceFolders()).toEqual([
      path.resolve(h.alpha),
      path.resolve(h.beta),
    ]);
  });

  it('M1: fails and rolls back when setActiveFolder has no effect (register: false for unregistered folder), and matches paths via resolution', async () => {
    const h = await buildHarness();
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };

    await h.contextManager.switchWorkspace(h.alpha);
    h.workspace.addFolder(h.alpha);
    h.workspace.setActiveFolder(h.alpha);

    const began = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'm1-1' }, {}),
    );
    const gen = requireActivation(began).generation;

    const outcome = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'm1-1',
          generation: gen,
          expectedActive: h.alpha,
          register: false,
        },
        { path: h.beta, origin: 'm1-origin' },
      ),
    );
    expect(outcome.success).toBe(false);
    expect(outcome.activation).toEqual({
      activationId: 'm1-1',
      generation: gen,
      state: 'failed',
      activePath: path.resolve(h.alpha),
    });
    expect(h.workspace.getWorkspaceFolders()).toEqual([path.resolve(h.alpha)]);
    expect(h.workspace.getActiveFolder()).toBe(path.resolve(h.alpha));
    expect(h.workspace.pendingOrigin).toBeNull();
    expect(h.contextManager.getActiveWorkspacePath()).toBe(
      path.resolve(h.alpha),
    );

    // Non-canonical path that resolves to registered alpha succeeds.
    const uncanonicalAlpha = path.join(h.alpha, '.', '..', 'alpha');
    const beganNorm = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'm1-norm' }, {}),
    );
    const normGen = requireActivation(beganNorm).generation;
    const normOutcome = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'm1-norm',
          generation: normGen,
          expectedActive: h.alpha,
          register: false,
        },
        { path: uncanonicalAlpha },
      ),
    );
    expect(normOutcome.success).toBe(true);
    expect(normOutcome.activation?.state).toBe('active');
  });

  it('M2: clears active storage without disposing pre-existing context when rollback runs from null active storage', async () => {
    const h = await buildHarness();
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };

    await h.contextManager.switchWorkspace(h.alpha);
    await h.contextManager.createWorkspace(h.beta);
    await h.contextManager.createWorkspace(h.gamma);
    h.workspace.addFolder(h.alpha);
    h.workspace.addFolder(h.beta);
    h.workspace.setActiveFolder(h.alpha);

    // Enter S1 state: storage active === null, lifecycle active === beta, gamma context exists.
    h.contextManager.removeWorkspace(h.alpha);
    h.workspace.removeFolder(h.alpha);
    expect(h.contextManager.getActiveWorkspacePath()).toBeNull();
    expect(h.workspace.getActiveFolder()).toBe(path.resolve(h.beta));

    const began = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'm2-1' }, {}),
    );
    const act = requireActivation(began);

    // Attempt to activate unregistered gamma with register: false -> M1 throws -> rollback runs.
    const outcome = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'm2-1',
          generation: act.generation,
          expectedActive: act.activePath,
          register: false,
        },
        { path: h.gamma },
      ),
    );
    expect(outcome.success).toBe(false);
    expect(outcome.activation).toEqual({
      activationId: 'm2-1',
      generation: act.generation,
      state: 'failed',
      activePath: path.resolve(h.beta),
    });
    expect(h.contextManager.getActiveWorkspacePath()).toBeNull();
    expect(h.contextManager.getAllWorkspacePaths()).toContain(
      path.resolve(h.gamma),
    );
    expect(h.workspace.getActiveFolder()).toBe(path.resolve(h.beta));
  });

  it('Minor 1: refuses begin when all 64 records are pending or in flight and accepts again once one settles', async () => {
    const h = await buildHarness({ autoReady: false });
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };
    const pendingCommits: Array<Promise<unknown>> = [];

    for (let i = 0; i < 64; i += 1) {
      const id = `inflight-${i}`;
      const began = await runWithRpcSource(desktop, () =>
        h.coordinator.handle({ action: 'begin', activationId: id }, {}),
      );
      expect(began.success).toBe(true);
      const gen = requireActivation(began).generation;
      const folderPath = path.join(h.root, `dir-${i}`);
      await fs.mkdir(folderPath, { recursive: true });
      pendingCommits.push(
        runWithRpcSource(desktop, () =>
          h.coordinator.handle(
            {
              action: 'commit',
              activationId: id,
              generation: gen,
              expectedActive: null,
              register: true,
            },
            { path: folderPath },
          ),
        ),
      );
      await waitFor(() => h.storageFor(folderPath), `storage-${i}`);
    }

    // All 64 records are in flight: 65th begin is refused without touching record 63.
    const refused = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        { action: 'begin', activationId: 'overflow-65' },
        {},
      ),
    );
    expect(refused.success).toBe(false);
    expect(refused.activation).toBeUndefined();

    // The 64th record is still pending (not superseded by the refused begin).
    const status63 = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        { action: 'status', activationId: 'inflight-63', generation: 64 },
        {},
      ),
    );
    expect(status63.activation?.state).toBe('pending');

    // Settle the first record's storage so it becomes evictable.
    h.storageFor(path.join(h.root, 'dir-0'))?.markReady();
    await pendingCommits[0];

    const accepted = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        { action: 'begin', activationId: 'after-settle' },
        {},
      ),
    );
    expect(accepted.success).toBe(true);

    // Clean up remaining hung preparations.
    for (let i = 1; i < 64; i += 1) {
      h.storageFor(path.join(h.root, `dir-${i}`))?.markReady();
    }
    await Promise.all(pendingCommits);
  });

  it('Minor 2: preserves the failed terminal outcome and error text on repeated commit', async () => {
    const h = await buildHarness();
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };
    const missing = path.join(h.root, 'missing-dir');

    const began = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'm2-fail' }, {}),
    );
    const gen = requireActivation(began).generation;

    const firstFail = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'm2-fail',
          generation: gen,
          expectedActive: null,
          register: true,
        },
        { path: missing },
      ),
    );
    expect(firstFail.success).toBe(false);
    expect(firstFail.error).toContain('does not exist');
    expect(firstFail.activation?.state).toBe('failed');

    const retryFail = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'm2-fail',
          generation: gen,
          expectedActive: null,
          register: true,
        },
        { path: missing },
      ),
    );
    expect(retryFail).toEqual(firstFail);

    const conflictFail = await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'm2-fail',
          generation: gen,
          expectedActive: null,
          register: true,
        },
        { path: h.alpha },
      ),
    );
    expect(conflictFail.success).toBe(false);
    expect(conflictFail.error).toContain('Conflicting');
  });

  it('Minor 4: logs commit, failure, rollback, and rollback errors with activationId, state, and reason only (no paths)', async () => {
    const h = await buildHarness();
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };

    // 1. Successful commit log
    const beginOk = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'log-ok' }, {}),
    );
    await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'log-ok',
          generation: requireActivation(beginOk).generation,
          expectedActive: null,
          register: true,
        },
        { path: h.alpha },
      ),
    );
    expect(h.logger.info).toHaveBeenCalledWith(expect.any(String), {
      activationId: 'log-ok',
      state: 'active',
    });

    // 2. Failure log (missing path) contains no path in message or metadata
    const missing = path.join(h.root, 'no-such-folder');
    const beginFail = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'log-fail' }, {}),
    );
    await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'log-fail',
          generation: requireActivation(beginFail).generation,
          expectedActive: path.resolve(h.alpha),
          register: true,
        },
        { path: missing },
      ),
    );
    expect(h.logger.error).toHaveBeenCalledWith(expect.any(String), {
      activationId: 'log-fail',
      state: 'failed',
      reason: 'prepare-failed',
    });

    // 3. Rollback and rollback-error logs
    const beginRb = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'log-rb' }, {}),
    );
    h.workspace.onDidChangeWorkspaceFolders(() => {
      throw new Error('listener error');
    });
    await runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'log-rb',
          generation: requireActivation(beginRb).generation,
          expectedActive: path.resolve(h.alpha),
          register: true,
        },
        { path: h.beta },
      ),
    );
    expect(h.logger.warn).toHaveBeenCalledWith(expect.any(String), {
      activationId: 'log-rb',
      state: 'failed',
      reason: 'lifecycle-failed',
    });
    expect(h.logger.error).toHaveBeenCalledWith(expect.any(String), {
      activationId: 'log-rb',
      state: 'failed',
      reason: 'rollback-remove-folder-failed',
    });

    // Ensure no log call leaked any workspace path.
    const serializedLogs = JSON.stringify([
      ...h.logger.info.mock.calls,
      ...h.logger.warn.mock.calls,
      ...h.logger.error.mock.calls,
    ]);
    expect(serializedLogs).not.toContain(h.root);
    expect(serializedLogs).not.toContain(h.alpha);
    expect(serializedLogs).not.toContain(h.beta);
    expect(serializedLogs).not.toContain(missing);
  });

  /** Reads and clears the origin at each event, as the desktop broadcast does. */
  function recordPushes(h: Awaited<ReturnType<typeof buildHarness>>) {
    const pushes: Array<{ active: string | null; origin: string | null }> = [];
    h.workspace.onDidChangeWorkspaceFolders(() => {
      pushes.push({
        active: h.workspace.getActiveFolder() ?? null,
        origin: h.workspace.pendingOrigin,
      });
      h.workspace.pendingOrigin = null;
    });
    return pushes;
  }

  async function commitWithOrigin(
    h: Awaited<ReturnType<typeof buildHarness>>,
    expectedActive: string | null,
    target: string,
  ) {
    const desktop: RpcSource = { kind: 'desktop', windowId: 10 };
    const begin = await runWithRpcSource(desktop, () =>
      h.coordinator.handle({ action: 'begin', activationId: 'origin' }, {}),
    );
    return runWithRpcSource(desktop, () =>
      h.coordinator.handle(
        {
          action: 'commit',
          activationId: 'origin',
          generation: requireActivation(begin).generation,
          expectedActive,
          register: true,
        },
        { path: target, origin: 'commit-origin' },
      ),
    );
  }

  it('sends the commit origin with both pushes of a new folder beside an open one', async () => {
    const h = await buildHarness();
    await h.contextManager.switchWorkspace(h.alpha);
    h.workspace.addFolder(h.alpha);
    const pushes = recordPushes(h);

    const outcome = await commitWithOrigin(h, h.alpha, h.beta);

    expect(outcome.success).toBe(true);
    expect(pushes).toEqual([
      { active: path.resolve(h.alpha), origin: 'commit-origin' },
      { active: path.resolve(h.beta), origin: 'commit-origin' },
    ]);
    expect(h.workspace.pendingOrigin).toBeNull();
  });

  it('sends the commit origin with the only push of a first folder and keeps none', async () => {
    const h = await buildHarness();
    const pushes = recordPushes(h);

    const outcome = await commitWithOrigin(h, null, h.alpha);

    expect(outcome.success).toBe(true);
    expect(pushes).toEqual([
      { active: path.resolve(h.alpha), origin: 'commit-origin' },
    ]);
    expect(h.workspace.pendingOrigin).toBeNull();
  });

  it('sends the commit origin with each undo step of a rollback', async () => {
    const h = await buildHarness();
    await h.contextManager.switchWorkspace(h.beta);
    h.workspace.addFolder(h.alpha);
    h.workspace.addFolder(h.beta);
    h.workspace.setActiveFolder(h.beta);
    const pushes = recordPushes(h);
    let failed = false;
    h.workspace.onDidChangeWorkspaceFolders(() => {
      if (failed || h.workspace.getActiveFolder() !== path.resolve(h.gamma))
        return;
      failed = true;
      throw new Error('listener crashed');
    });

    const outcome = await commitWithOrigin(h, h.beta, h.gamma);

    expect(outcome.activation?.state).toBe('failed');
    expect(pushes).toEqual(
      [h.beta, h.gamma, h.alpha, h.beta].map((active) => ({
        active: path.resolve(active),
        origin: 'commit-origin',
      })),
    );
    expect(h.workspace.pendingOrigin).toBeNull();
  });

  it('keeps undoing the commit when the origin cannot be set', async () => {
    const h = await buildHarness();
    await h.contextManager.switchWorkspace(h.alpha);
    h.workspace.addFolder(h.alpha);
    let failing = false;
    const setPendingOrigin = h.workspace.setPendingOrigin.bind(h.workspace);
    jest.spyOn(h.workspace, 'setPendingOrigin').mockImplementation((origin) => {
      if (failing) throw new Error('origin unavailable');
      setPendingOrigin(origin);
    });
    h.workspace.onDidChangeWorkspaceFolders(() => {
      failing = true;
    });

    const outcome = await commitWithOrigin(h, h.alpha, h.beta);

    expect(outcome.activation?.state).toBe('failed');
    expect(h.workspace.getWorkspaceFolders()).toEqual([path.resolve(h.alpha)]);
    expect(h.workspace.getActiveFolder()).toBe(path.resolve(h.alpha));
  });
});
