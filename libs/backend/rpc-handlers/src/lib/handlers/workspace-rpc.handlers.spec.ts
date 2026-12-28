/**
 * WorkspaceRpcHandlers — `workspace:switch` session-import deferral specs.
 *
 * Locks the TASK_2026_154 behaviour: the switch RPC must respond WITHOUT
 * blocking on `SessionImporterService.scanAndImport`, and the deferred import
 * is throttled by a per-path recency guard + an in-flight guard so rapid
 * A↔B↔A switching does not rescan every time. Import failures must stay
 * non-fatal to the switch response.
 *
 * These assert observable outcomes (what the RPC returns, whether/when the
 * importer is invoked), not spy wiring.
 */

import 'reflect-metadata';

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  WorkspaceAwareStateStorage,
  WorkspaceContextManager,
  type Logger,
  type RpcHandler,
} from '@ptah-extension/vscode-core';
import {
  createMockRpcHandler,
  type MockRpcHandler,
} from '@ptah-extension/vscode-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  createEvent,
  type IStateStorageReadiness,
  type IUserInteraction,
  type IWorkspaceLifecycleProvider,
  type IWorkspaceProvider,
  type StateStorageReadinessState,
} from '@ptah-extension/platform-core';
import type { SessionImporterService } from '@ptah-extension/agent-sdk';
import type { DependencyContainer } from 'tsyringe';

import type { ActivationResult, RecentWorkspace } from '@ptah-extension/shared';
import { runWithRpcSource, type RpcSource } from '../remote-access';
import {
  WORKSPACE_ACTIVATION_WINDOW_HOST,
  type WorkspaceActivationWindowHost,
} from './workspace-activation';
import { WorkspaceRpcHandlers } from './workspace-rpc.handlers';
import type { RecentWorkspacesService } from '../services/recent-workspaces.service';

type Mocked<T> = jest.Mocked<T>;

interface SwitchResult {
  success: boolean;
  path?: string;
  name?: string;
  encodedPath?: string;
  error?: string;
}

type SwitchHandler = (
  params: { path: string; origin?: string } | undefined,
) => Promise<SwitchResult>;

interface FileIndexDouble {
  ensureReadyFor: jest.Mock<Promise<void>, [string]>;
  /** TASK_2026_344 — "was this folder already built?", read for the log line. */
  hasIndexFor: jest.Mock<boolean, [string]>;
  fileCount: number;
}

interface Suite {
  handlers: WorkspaceRpcHandlers;
  rpc: MockRpcHandler;
  logger: ReturnType<typeof createMockLogger>;
  lifecycle: Mocked<IWorkspaceLifecycleProvider>;
  contextManager: Mocked<WorkspaceContextManager>;
  sessionImporter: Mocked<SessionImporterService>;
  fileIndex: FileIndexDouble;
  recentWorkspaces: Mocked<Pick<RecentWorkspacesService, 'record' | 'list'>>;
  userInteraction: Mocked<IUserInteraction>;
  switchHandler: SwitchHandler;
}

interface SuiteOptions {
  /** When false, the DI container reports the file index as unregistered. */
  registerFileIndex?: boolean;
}

const WS_A = 'D:\\projects\\alpha';
const WS_B = 'D:\\projects\\beta';

/** Flush pending microtasks so a fire-and-forget `.then/.finally` chain runs. */
async function flushMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function buildSuite(opts: SuiteOptions = {}): Suite {
  const logger = createMockLogger();
  const rpc = createMockRpcHandler();

  const workspaceProvider = {
    getWorkspaceFolders: jest.fn().mockReturnValue([]),
    getWorkspaceRoot: jest.fn().mockReturnValue(undefined),
  } as unknown as Mocked<IWorkspaceProvider>;

  const lifecycle = {
    setPendingOrigin: jest.fn(),
    setActiveFolder: jest.fn(),
    getActiveFolder: jest.fn().mockReturnValue(undefined),
    addFolder: jest.fn(),
    removeFolder: jest.fn(),
  } as unknown as Mocked<IWorkspaceLifecycleProvider>;

  const userInteraction = {
    showOpenDialog: jest.fn().mockResolvedValue([]),
  } as unknown as Mocked<IUserInteraction>;

  const contextManager = {
    switchWorkspace: jest.fn().mockResolvedValue('encoded-path'),
    createWorkspace: jest.fn(),
    removeWorkspace: jest.fn(),
  } as unknown as Mocked<WorkspaceContextManager>;

  const sessionImporter = {
    scanAndImport: jest.fn().mockResolvedValue(0),
  } as unknown as Mocked<SessionImporterService>;

  const providerProxyPool = {
    disposeForScope: jest.fn().mockResolvedValue(undefined),
    disposeAll: jest.fn().mockResolvedValue(undefined),
  } as unknown as import('@ptah-extension/auth-providers').ProviderProxyPool;

  // Minimal file-index double. `registerFileIndex: false` models a host that
  // does not register the service at all (CLI has no picker surface).
  const fileIndex = {
    ensureReadyFor: jest.fn().mockResolvedValue(undefined),
    hasIndexFor: jest.fn((_root: string) => false),
    fileCount: 0,
  };
  const container = {
    isRegistered: jest.fn(() => opts.registerFileIndex !== false),
    resolve: jest.fn(() => fileIndex),
  } as unknown as DependencyContainer & {
    isRegistered: jest.Mock;
    resolve: jest.Mock;
  };

  const recentWorkspaces = {
    record: jest.fn().mockResolvedValue(undefined),
    list: jest.fn().mockResolvedValue([]),
  } as Mocked<Pick<RecentWorkspacesService, 'record' | 'list'>>;

  const handlers = new WorkspaceRpcHandlers(
    logger as unknown as Logger,
    rpc as unknown as RpcHandler,
    workspaceProvider,
    lifecycle,
    userInteraction,
    contextManager,
    sessionImporter,
    providerProxyPool,
    container,
    recentWorkspaces as unknown as RecentWorkspacesService,
  );
  handlers.register();

  const switchHandler = rpc.__handlers().get('workspace:switch') as unknown as
    SwitchHandler | undefined;
  if (!switchHandler) {
    throw new Error('workspace:switch handler was not registered');
  }

  return {
    handlers,
    rpc,
    logger,
    lifecycle,
    contextManager,
    sessionImporter,
    fileIndex,
    recentWorkspaces,
    userInteraction,
    switchHandler,
  };
}

describe('WorkspaceRpcHandlers — folder picker', () => {
  it('preserves the legacy picker when mode is absent', async () => {
    const suite = buildSuite();
    const handler = suite.rpc.__handlers().get('workspace:addFolder');
    expect(handler).toBeDefined();
    await handler?.({});
    expect(suite.userInteraction.showOpenDialog).toHaveBeenCalledWith({
      properties: ['openDirectory', 'createDirectory'],
      title: 'Add Workspace Folder',
    });
    await handler?.(undefined);
    expect(suite.userInteraction.showOpenDialog).toHaveBeenLastCalledWith({
      properties: ['openDirectory', 'createDirectory'],
      title: 'Add Workspace Folder',
    });
  });

  it('uses a plain open dialog for open mode', async () => {
    const suite = buildSuite();
    const handler = suite.rpc.__handlers().get('workspace:addFolder');
    await handler?.({ mode: 'open' });
    expect(suite.userInteraction.showOpenDialog).toHaveBeenCalledWith({
      properties: ['openDirectory'],
      title: 'Open Folder',
    });
  });

  it('enables directory creation with a clear title for create mode', async () => {
    const suite = buildSuite();
    const handler = suite.rpc.__handlers().get('workspace:addFolder');
    await handler?.({ mode: 'create' });
    expect(suite.userInteraction.showOpenDialog).toHaveBeenCalledWith({
      properties: ['openDirectory', 'createDirectory'],
      title: 'Create or choose an empty folder',
    });
  });

  it('rejects an unknown picker mode before opening a dialog', async () => {
    const suite = buildSuite();
    const handler = suite.rpc.__handlers().get('workspace:addFolder');

    await expect(handler?.({ mode: 'invalid' })).resolves.toEqual({
      path: null,
      name: null,
      error: 'Invalid folder picker mode.',
    });
    expect(suite.userInteraction.showOpenDialog).not.toHaveBeenCalled();
  });
});

describe('WorkspaceRpcHandlers — workspace:switch import deferral', () => {
  it('responds successfully WITHOUT awaiting scanAndImport', async () => {
    const s = buildSuite();
    // Import never resolves: if the switch awaited it, this would hang.
    s.sessionImporter.scanAndImport.mockReturnValue(
      new Promise<number>(() => {
        /* never resolves */
      }),
    );

    const result = await s.switchHandler({ path: WS_A });

    expect(result).toEqual({
      success: true,
      path: WS_A,
      name: 'alpha',
      encodedPath: 'encoded-path',
    });
    // The import was still kicked off (fire-and-forget).
    expect(s.sessionImporter.scanAndImport).toHaveBeenCalledWith(WS_A, 50);
    expect(s.lifecycle.setActiveFolder).toHaveBeenCalledWith(WS_A);
  });

  it('runs the deferred import fire-and-forget after responding', async () => {
    const s = buildSuite();
    s.sessionImporter.scanAndImport.mockResolvedValue(2);

    await s.switchHandler({ path: WS_A });
    await flushMicrotasks();

    expect(s.sessionImporter.scanAndImport).toHaveBeenCalledTimes(1);
  });

  it('recency guard skips a second import for the same path within the window', async () => {
    const s = buildSuite();
    s.sessionImporter.scanAndImport.mockResolvedValue(1);

    await s.switchHandler({ path: WS_A });
    await flushMicrotasks(); // first import completes → records timestamp

    await s.switchHandler({ path: WS_A });
    await flushMicrotasks();

    expect(s.sessionImporter.scanAndImport).toHaveBeenCalledTimes(1);
  });

  it('in-flight guard skips a concurrent import for the same path', async () => {
    const s = buildSuite();
    // Never resolves → stays in-flight across both switches.
    s.sessionImporter.scanAndImport.mockReturnValue(
      new Promise<number>(() => {
        /* pending */
      }),
    );

    await s.switchHandler({ path: WS_A });
    await s.switchHandler({ path: WS_A });

    expect(s.sessionImporter.scanAndImport).toHaveBeenCalledTimes(1);
  });

  it('failure-backoff guard skips a re-import for a recently-failed path', async () => {
    const s = buildSuite();
    // The import fails on every attempt (e.g. corrupt JSONL / permissions).
    s.sessionImporter.scanAndImport.mockRejectedValue(new Error('boom'));

    await s.switchHandler({ path: WS_A });
    await flushMicrotasks(); // first import fails → records failure timestamp

    await s.switchHandler({ path: WS_A });
    await flushMicrotasks();

    // The second switch to the just-failed path is NOT rescanned (backoff).
    expect(s.sessionImporter.scanAndImport).toHaveBeenCalledTimes(1);
  });

  it('imports distinct workspace paths independently', async () => {
    const s = buildSuite();
    s.sessionImporter.scanAndImport.mockResolvedValue(0);

    await s.switchHandler({ path: WS_A });
    await flushMicrotasks();
    await s.switchHandler({ path: WS_B });
    await flushMicrotasks();

    expect(s.sessionImporter.scanAndImport).toHaveBeenCalledTimes(2);
    expect(s.sessionImporter.scanAndImport).toHaveBeenCalledWith(WS_A, 50);
    expect(s.sessionImporter.scanAndImport).toHaveBeenCalledWith(WS_B, 50);
  });

  it('a failing deferred import does not fail the switch', async () => {
    const s = buildSuite();
    s.sessionImporter.scanAndImport.mockRejectedValue(new Error('boom'));

    const result = await s.switchHandler({ path: WS_A });
    await flushMicrotasks();

    expect(result.success).toBe(true);
    expect(s.logger.warn).toHaveBeenCalledWith(
      '[RPC] workspace:switch session import failed (non-fatal)',
      expect.objectContaining({ error: 'boom' }),
    );
  });

  it('does not import when the workspace context fails to switch', async () => {
    const s = buildSuite();
    s.contextManager.switchWorkspace.mockResolvedValue('');

    const result = await s.switchHandler({ path: WS_A });

    expect(result.success).toBe(false);
    expect(s.sessionImporter.scanAndImport).not.toHaveBeenCalled();
  });

  it('rejects a switch with no path', async () => {
    const s = buildSuite();

    const result = await s.switchHandler({ path: '' });

    expect(result).toEqual({ success: false, error: 'path is required' });
    expect(s.sessionImporter.scanAndImport).not.toHaveBeenCalled();
  });

  // TASK_2026_331 B7 — the guards above are a POLICY about how often a switch is
  // worth paying for. The guarantee that one root is never scanned twice AT ONCE
  // moved into `SessionImporterService`, which is the object this handler and the
  // Electron boot both resolve. These two pin that the move left the handler's
  // own contract intact.

  it('still hands the RAW path to the importer, not its normalized guard key', async () => {
    const s = buildSuite();
    s.sessionImporter.scanAndImport.mockResolvedValue(0);

    await s.switchHandler({ path: WS_A });
    await flushMicrotasks();

    // The guard key is lowercased and slash-folded; the importer escapes the
    // path it is given into a `~/.claude/projects` directory name, so handing it
    // the key would send it looking in the wrong place. Normalization is the
    // service's business, and it does its own.
    expect(s.sessionImporter.scanAndImport).toHaveBeenCalledWith(WS_A, 50);
  });

  it('recency guard still spans separator and case variants of one root', async () => {
    const s = buildSuite();
    s.sessionImporter.scanAndImport.mockResolvedValue(1);

    await s.switchHandler({ path: WS_A });
    await flushMicrotasks();
    await s.switchHandler({ path: 'd:/Projects/Alpha' });
    await flushMicrotasks();

    expect(s.sessionImporter.scanAndImport).toHaveBeenCalledTimes(1);
  });
});

/**
 * TASK_2026_200 task 1.3 — the file index must be rebuilt for the new root on
 * every switch, off the critical path. Pre-fix, nothing on this path referenced
 * the index at all, so the `@` picker served the boot workspace's files for the
 * rest of the process lifetime.
 */
describe('WorkspaceRpcHandlers — workspace:switch file re-index', () => {
  it('re-indexes the file index for the NEW root after a successful switch', async () => {
    const s = buildSuite();

    const result = await s.switchHandler({ path: WS_B });
    await flushMicrotasks();

    expect(result.success).toBe(true);
    expect(s.fileIndex.ensureReadyFor).toHaveBeenCalledWith(WS_B);
  });

  it('responds successfully WITHOUT awaiting the re-index', async () => {
    const s = buildSuite();
    // Re-index never resolves: if the switch awaited it, this would hang.
    s.fileIndex.ensureReadyFor.mockReturnValue(
      new Promise<void>(() => {
        /* never resolves */
      }),
    );

    const result = await s.switchHandler({ path: WS_B });

    expect(result.success).toBe(true);
    expect(s.fileIndex.ensureReadyFor).toHaveBeenCalledWith(WS_B);
  });

  it('a failing re-index does not fail the switch', async () => {
    const s = buildSuite();
    s.fileIndex.ensureReadyFor.mockRejectedValue(new Error('index boom'));

    const result = await s.switchHandler({ path: WS_B });
    await flushMicrotasks();

    expect(result.success).toBe(true);
    expect(s.logger.warn).toHaveBeenCalledWith(
      '[RPC] workspace:switch file re-index failed (non-fatal)',
      expect.objectContaining({ error: 'index boom' }),
    );
  });

  it('degrades silently on a host that does not register the file index', async () => {
    const s = buildSuite({ registerFileIndex: false });

    const result = await s.switchHandler({ path: WS_B });
    await flushMicrotasks();

    expect(result.success).toBe(true);
    expect(s.fileIndex.ensureReadyFor).not.toHaveBeenCalled();
  });

  it('does not re-index when the workspace context fails to switch', async () => {
    const s = buildSuite();
    s.contextManager.switchWorkspace.mockResolvedValue('');

    const result = await s.switchHandler({ path: WS_B });
    await flushMicrotasks();

    expect(result.success).toBe(false);
    expect(s.fileIndex.ensureReadyFor).not.toHaveBeenCalled();
  });

  /**
   * TASK_2026_344 — the index caches one snapshot per OPEN folder, so a switch
   * back to a folder that is still open costs nothing. Without this flag the
   * log cannot tell a 9-second first walk from a 2 ms reuse, which is how three
   * full re-walks of the same folder went unnoticed in the captured session.
   */
  it('reports whether the folder was already indexed, sampled BEFORE activation', async () => {
    const s = buildSuite();
    s.fileIndex.hasIndexFor.mockReturnValue(true);

    await s.switchHandler({ path: WS_B });
    await flushMicrotasks();

    expect(s.fileIndex.hasIndexFor).toHaveBeenCalledWith(WS_B);
    expect(s.logger.info).toHaveBeenCalledWith(
      '[RPC] workspace:switch re-indexing files for workspace',
      expect.objectContaining({ path: WS_B, cached: true }),
    );
    expect(s.logger.info).toHaveBeenCalledWith(
      '[RPC] workspace:switch file re-index complete',
      expect.objectContaining({ path: WS_B, cached: true }),
    );
  });

  it('reports a cold folder as not cached', async () => {
    const s = buildSuite();

    await s.switchHandler({ path: WS_B });
    await flushMicrotasks();

    expect(s.logger.info).toHaveBeenCalledWith(
      '[RPC] workspace:switch file re-index complete',
      expect.objectContaining({ cached: false }),
    );
  });
});

describe('WorkspaceRpcHandlers — recent workspaces', () => {
  type ListRecentHandler = (
    params: unknown,
  ) => Promise<{ workspaces: RecentWorkspace[] }>;
  type RegisterFolderHandler = (
    params: { path: string } | undefined,
  ) => Promise<{ success: boolean; path: string; name: string }>;

  function handlerFor<T>(s: Suite, method: string): T {
    const handler = s.rpc.__handlers().get(method);
    if (!handler) throw new Error(`${method} handler was not registered`);
    return handler as unknown as T;
  }

  it('workspace:listRecent returns the service list', async () => {
    const s = buildSuite();
    const recent: RecentWorkspace[] = [
      { path: WS_B, name: 'beta', lastOpenedAt: 2 },
      { path: WS_A, name: 'alpha', lastOpenedAt: 1 },
    ];
    s.recentWorkspaces.list.mockResolvedValue(recent);

    const listRecent = handlerFor<ListRecentHandler>(s, 'workspace:listRecent');

    await expect(listRecent({})).resolves.toEqual({ workspaces: recent });
    await expect(listRecent(undefined)).resolves.toEqual({
      workspaces: recent,
    });
  });

  it.each([[{ limit: 3 }], ['nope'], [[]]])(
    'workspace:listRecent rejects invalid params %p with INVALID_PARAMS',
    async (params) => {
      const s = buildSuite();
      const listRecent = handlerFor<ListRecentHandler>(
        s,
        'workspace:listRecent',
      );

      await expect(listRecent(params)).rejects.toMatchObject({
        name: 'RpcUserError',
        errorCode: 'INVALID_PARAMS',
        message: 'workspace:listRecent: invalid params',
      });
      expect(s.recentWorkspaces.list).not.toHaveBeenCalled();
    },
  );

  it('records the path after a successful switch', async () => {
    const s = buildSuite();

    await s.switchHandler({ path: WS_A });

    expect(s.recentWorkspaces.record).toHaveBeenCalledWith(WS_A);
  });

  it('does not record when the switch fails', async () => {
    const s = buildSuite();
    s.contextManager.switchWorkspace.mockResolvedValue('');

    const result = await s.switchHandler({ path: WS_A });

    expect(result.success).toBe(false);
    expect(s.recentWorkspaces.record).not.toHaveBeenCalled();
  });

  it('keeps the switch result when recording rejects', async () => {
    const s = buildSuite();
    s.recentWorkspaces.record.mockRejectedValue(new Error('disk full'));

    const result = await s.switchHandler({ path: WS_A });
    await flushMicrotasks();

    expect(result).toEqual({
      success: true,
      path: WS_A,
      name: 'alpha',
      encodedPath: 'encoded-path',
    });
    expect(s.logger.warn).toHaveBeenCalledWith(
      '[RPC] workspace:switch could not record a recent workspace',
      { error: 'disk full' },
    );
  });

  it('does not record a registered folder (only a switch records)', async () => {
    const s = buildSuite();
    s.contextManager.createWorkspace.mockResolvedValue({
      success: true,
    } as Awaited<ReturnType<WorkspaceContextManager['createWorkspace']>>);
    const registerFolder = handlerFor<RegisterFolderHandler>(
      s,
      'workspace:registerFolder',
    );

    const result = await registerFolder({ path: WS_B });

    expect(result.success).toBe(true);
    expect(s.recentWorkspaces.record).not.toHaveBeenCalled();
  });
});

class ReadyTestStorage implements IStateStorageReadiness {
  private readonly data = new Map<string, unknown>();

  get<T>(key: string, defaultValue?: T): T | undefined {
    return this.data.has(key) ? (this.data.get(key) as T) : defaultValue;
  }

  async update(key: string, value: unknown): Promise<void> {
    if (value === undefined) this.data.delete(key);
    else this.data.set(key, value);
  }

  keys(): readonly string[] {
    return [...this.data.keys()];
  }

  getReadinessState(): StateStorageReadinessState {
    return { status: 'ready' };
  }

  async whenReady(): Promise<void> {
    return undefined;
  }
}

describe('WorkspaceRpcHandlers — activation protocol and pickOnly', () => {
  const tmpDirs: string[] = [];

  afterEach(async () => {
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      if (dir) await fs.rm(dir, { recursive: true, force: true });
    }
  });

  async function buildRealSuite(options?: {
    mainWindowId?: number | null;
    bindWindowHost?: boolean;
    mainWindowIdThrows?: boolean;
    onWindowDestroyedReturns?: boolean;
  }) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ptah-ws-rpc-act-'));
    tmpDirs.push(root);
    const alpha = path.join(root, 'alpha');
    const beta = path.join(root, 'beta');
    await fs.mkdir(alpha, { recursive: true });
    await fs.mkdir(beta, { recursive: true });

    const logger = createMockLogger();
    const rpc = createMockRpcHandler();
    let folders: string[] = [];
    let activeFolder: string | undefined;
    const [folderEvent, fireFolders] = createEvent<void>();
    const [configEvent] = createEvent<{
      affectsConfiguration(s: string): boolean;
    }>();

    const provider: IWorkspaceProvider & IWorkspaceLifecycleProvider = {
      getWorkspaceFolders: () => [...folders],
      getWorkspaceRoot: () => activeFolder ?? folders[0],
      getConfiguration: (_s, _k, d) => d,
      setConfiguration: async () => undefined,
      onDidChangeConfiguration: configEvent,
      onDidChangeWorkspaceFolders: folderEvent,
      addFolder: (folderPath) => {
        const resolved = path.resolve(folderPath);
        if (folders.some((f) => path.resolve(f) === resolved)) return;
        folders.push(resolved);
        if (folders.length === 1) activeFolder = resolved;
        fireFolders(undefined as unknown as void);
      },
      removeFolder: (folderPath) => {
        const resolved = path.resolve(folderPath);
        folders = folders.filter((f) => path.resolve(f) !== resolved);
        if (activeFolder && path.resolve(activeFolder) === resolved) {
          activeFolder = folders[0];
        }
        fireFolders(undefined as unknown as void);
      },
      setActiveFolder: (folderPath) => {
        const resolved = path.resolve(folderPath);
        if (!folders.some((f) => path.resolve(f) === resolved)) return;
        if (activeFolder === resolved) return;
        activeFolder = resolved;
        fireFolders(undefined as unknown as void);
      },
      getActiveFolder: () => activeFolder,
    };

    const showOpenDialog = jest.fn().mockResolvedValue([]);
    const userInteraction = {
      showOpenDialog,
    } as unknown as Mocked<IUserInteraction>;

    const proxy = new WorkspaceAwareStateStorage(
      path.join(root, 'default-storage'),
      () => new ReadyTestStorage(),
    );
    const contextManager = new WorkspaceContextManager(root, proxy);
    const sessionImporter = {
      scanAndImport: jest.fn().mockResolvedValue(0),
    } as unknown as Mocked<SessionImporterService>;
    const providerProxyPool = {
      disposeForScope: jest.fn().mockResolvedValue(undefined),
    } as unknown as import('@ptah-extension/auth-providers').ProviderProxyPool;
    const recentWorkspaces = {
      record: jest.fn().mockResolvedValue(undefined),
      list: jest.fn().mockResolvedValue([]),
    } as Mocked<Pick<RecentWorkspacesService, 'record' | 'list'>>;

    let mainWinId: number | null =
      options?.mainWindowId === undefined ? 1 : options.mainWindowId;
    const destroyCallbacks = new Map<number, Array<() => void>>();
    const windowHost: WorkspaceActivationWindowHost = {
      mainWindowId: () => {
        if (options?.mainWindowIdThrows) {
          throw new Error('window host failure');
        }
        return mainWinId;
      },
      onWindowDestroyed: (windowId, cb) => {
        if (options?.onWindowDestroyedReturns === false) {
          return false;
        }
        const list = destroyCallbacks.get(windowId) ?? [];
        list.push(cb);
        destroyCallbacks.set(windowId, list);
        return true;
      },
    };

    const container = {
      isRegistered: jest.fn(
        (token: symbol) =>
          options?.bindWindowHost !== false &&
          token === WORKSPACE_ACTIVATION_WINDOW_HOST,
      ),
      resolve: jest.fn(() => windowHost),
    } as unknown as DependencyContainer;

    const handlers = new WorkspaceRpcHandlers(
      logger as unknown as Logger,
      rpc as unknown as RpcHandler,
      provider,
      provider,
      userInteraction,
      contextManager,
      sessionImporter,
      providerProxyPool,
      container,
      recentWorkspaces as unknown as RecentWorkspacesService,
    );
    handlers.register();

    const addFolder = rpc.__handlers().get('workspace:addFolder') as (
      params: unknown,
    ) => Promise<{
      path: string | null;
      name: string | null;
      error?: string;
      activation?: ActivationResult;
    }>;
    const switchRpc = rpc.__handlers().get('workspace:switch') as (
      params: unknown,
    ) => Promise<SwitchResult & { activation?: ActivationResult }>;

    return {
      alpha,
      beta,
      provider,
      contextManager,
      showOpenDialog,
      recentWorkspaces,
      sessionImporter,
      addFolder,
      switchRpc,
      setMainWindowId: (id: number | null) => {
        mainWinId = id;
      },
      handlers,
    };
  }

  it('workspace:addFolder with pickOnly: true returns picked path or null without registering context or folder', async () => {
    const s = await buildRealSuite();
    s.showOpenDialog.mockResolvedValueOnce([]);
    await expect(
      s.addFolder({ mode: 'open', pickOnly: true }),
    ).resolves.toEqual({ path: null, name: null });

    s.showOpenDialog.mockResolvedValueOnce([s.alpha]);
    await expect(
      s.addFolder({ mode: 'create', pickOnly: true }),
    ).resolves.toEqual({
      path: s.alpha,
      name: 'alpha',
    });

    expect(s.provider.getWorkspaceFolders()).toEqual([]);
    expect(s.contextManager.getAllWorkspacePaths()).toEqual([]);
    expect(s.contextManager.getActiveWorkspacePath()).toBeNull();
  });

  it('runs begin -> pickOnly -> commit end-to-end and deduplicates already registered folders', async () => {
    const s = await buildRealSuite();
    const desktop: RpcSource = { kind: 'desktop', windowId: 1 };

    const began = await runWithRpcSource(desktop, () =>
      s.switchRpc({ activation: { action: 'begin', activationId: 'e2e-1' } }),
    );
    expect(began.success).toBe(true);
    const key = began.activation;
    if (!key) throw new Error('Expected activation key');
    expect(key.state).toBe('pending');
    expect(key.activePath).toBeNull();

    s.showOpenDialog.mockResolvedValueOnce([s.alpha]);
    const picked = await runWithRpcSource(desktop, () =>
      s.addFolder({
        mode: 'open',
        pickOnly: true,
        activation: {
          activationId: key.activationId,
          generation: key.generation,
        },
      }),
    );
    expect(picked).toEqual({ path: s.alpha, name: 'alpha' });
    expect(s.provider.getWorkspaceFolders()).toEqual([]);

    const committed = await runWithRpcSource(desktop, () =>
      s.switchRpc({
        path: s.alpha,
        activation: {
          action: 'commit',
          activationId: key.activationId,
          generation: key.generation,
          expectedActive: null,
          register: true,
        },
      }),
    );
    expect(committed.success).toBe(true);
    expect(committed.activation?.state).toBe('active');
    expect(s.provider.getWorkspaceFolders()).toEqual([path.resolve(s.alpha)]);
    expect(s.contextManager.getActiveWorkspacePath()).toBe(
      path.resolve(s.alpha),
    );
    expect(s.recentWorkspaces.record).toHaveBeenCalledWith(s.alpha);

    // Second commit to an already registered folder does not duplicate workspaceFolders.
    const began2 = await runWithRpcSource(desktop, () =>
      s.switchRpc({ activation: { action: 'begin', activationId: 'e2e-2' } }),
    );
    if (!began2.activation) throw new Error('Expected activation key');
    const began2Gen = began2.activation.generation;
    const committed2 = await runWithRpcSource(desktop, () =>
      s.switchRpc({
        path: s.alpha,
        activation: {
          action: 'commit',
          activationId: 'e2e-2',
          generation: began2Gen,
          expectedActive: path.resolve(s.alpha),
          register: true,
        },
      }),
    );
    expect(committed2.success).toBe(true);
    expect(s.provider.getWorkspaceFolders()).toEqual([path.resolve(s.alpha)]);
  });

  it('refuses activation from remote, other-window, or internal sources and rejects invalid params', async () => {
    const s = await buildRealSuite();

    await expect(
      runWithRpcSource({ kind: 'remote', deviceId: 'd1', clientId: 'c1' }, () =>
        s.switchRpc({
          activation: { action: 'begin', activationId: 'rem-1' },
        }),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });

    await expect(
      runWithRpcSource({ kind: 'desktop', windowId: 2 }, () =>
        s.addFolder({
          mode: 'open',
          pickOnly: true,
          activation: { activationId: 'w2', generation: 1 },
        }),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
    expect(s.showOpenDialog).not.toHaveBeenCalled();

    await expect(
      s.switchRpc({
        activation: { action: 'begin', activationId: 'internal-1' },
      }),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });

    await expect(
      runWithRpcSource({ kind: 'desktop', windowId: 1 }, () =>
        s.switchRpc({ activation: { action: 'begin', activationId: '' } }),
      ),
    ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });
  });

  it('supersedes pending activation when ordinary workspace:switch runs and blocks reentrant switch during commit', async () => {
    const s = await buildRealSuite();
    const desktop: RpcSource = { kind: 'desktop', windowId: 1 };

    const began = await runWithRpcSource(desktop, () =>
      s.switchRpc({ activation: { action: 'begin', activationId: 'sup-1' } }),
    );
    if (!began.activation) throw new Error('Expected activation key');
    const generation = began.activation.generation;

    // Ordinary switch supersedes pending activation.
    const ordinary = await s.switchRpc({ path: s.beta });
    expect(ordinary.success).toBe(true);

    const lateCommit = await runWithRpcSource(desktop, () =>
      s.switchRpc({
        path: s.alpha,
        activation: {
          action: 'commit',
          activationId: 'sup-1',
          generation,
          expectedActive: null,
          register: true,
        },
      }),
    );
    expect(lateCommit.success).toBe(false);
    expect(lateCommit.activation?.state).toBe('superseded');

    // Reentrant ordinary workspace:switch inside synchronous folder-change listener is refused.
    const began2 = await runWithRpcSource(desktop, () =>
      s.switchRpc({ activation: { action: 'begin', activationId: 'reent-1' } }),
    );
    if (!began2.activation) throw new Error('Expected activation key');
    const began2Gen = began2.activation.generation;
    let reentrantResult: SwitchResult | undefined;
    s.provider.onDidChangeWorkspaceFolders(() => {
      if (!reentrantResult) {
        void s.switchRpc({ path: s.beta }).then((r) => {
          reentrantResult = r;
        });
      }
    });

    const committed = await runWithRpcSource(desktop, () =>
      s.switchRpc({
        path: s.alpha,
        activation: {
          action: 'commit',
          activationId: 'reent-1',
          generation: began2Gen,
          expectedActive: path.resolve(s.beta),
          register: true,
        },
      }),
    );
    await flushMicrotasks();
    expect(committed.success).toBe(true);
    expect(reentrantResult?.success).toBe(false);
  });

  it('skips picker dialog when activation key was already invalidated', async () => {
    const s = await buildRealSuite();
    const desktop: RpcSource = { kind: 'desktop', windowId: 1 };

    const began = await runWithRpcSource(desktop, () =>
      s.switchRpc({
        activation: { action: 'begin', activationId: 'inv-pick' },
      }),
    );
    if (!began.activation) throw new Error('Expected activation key');
    const generation = began.activation.generation;

    await runWithRpcSource(desktop, () =>
      s.switchRpc({
        activation: {
          action: 'invalidate',
          activationId: 'inv-pick',
          generation,
        },
      }),
    );

    const pickRes = await runWithRpcSource(desktop, () =>
      s.addFolder({
        mode: 'open',
        pickOnly: true,
        activation: { activationId: 'inv-pick', generation },
      }),
    );
    expect(pickRes.path).toBeNull();
    expect(pickRes.activation?.state).toBe('invalidated');
    expect(s.showOpenDialog).not.toHaveBeenCalled();
  });

  it('fails closed with REMOTE_FORBIDDEN for activation when window host is unbound, throws, or mainWindowId is null, while legacy and pickOnly without activation succeed', async () => {
    const desktop: RpcSource = { kind: 'desktop', windowId: 1 };

    // 1. No WORKSPACE_ACTIVATION_WINDOW_HOST bound
    const unbound = await buildRealSuite({ bindWindowHost: false });
    await expect(
      runWithRpcSource(desktop, () =>
        unbound.switchRpc({
          activation: { action: 'begin', activationId: 'no-host-1' },
        }),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
    await expect(
      runWithRpcSource(desktop, () =>
        unbound.addFolder({
          mode: 'open',
          pickOnly: true,
          activation: { activationId: 'no-host-1', generation: 1 },
        }),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
    expect(unbound.showOpenDialog).not.toHaveBeenCalled();

    // Requests without activation (including pickOnly) still work without a bound host.
    unbound.showOpenDialog.mockResolvedValueOnce([unbound.alpha]);
    await expect(
      unbound.addFolder({ mode: 'open', pickOnly: true }),
    ).resolves.toEqual({ path: unbound.alpha, name: 'alpha' });
    await expect(
      unbound.switchRpc({ path: unbound.alpha }),
    ).resolves.toMatchObject({ success: true, path: unbound.alpha });

    // 2. Host throws
    const hostThrows = await buildRealSuite({ mainWindowIdThrows: true });
    await expect(
      runWithRpcSource(desktop, () =>
        hostThrows.switchRpc({
          activation: { action: 'begin', activationId: 'throw-host-1' },
        }),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
    await expect(
      runWithRpcSource(desktop, () =>
        hostThrows.addFolder({
          mode: 'open',
          activation: { activationId: 'throw-host-1', generation: 1 },
        }),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
    expect(hostThrows.showOpenDialog).not.toHaveBeenCalled();

    // 3. mainWindowId() is null
    const nullMain = await buildRealSuite({ mainWindowId: null });
    await expect(
      runWithRpcSource(desktop, () =>
        nullMain.switchRpc({
          activation: { action: 'begin', activationId: 'null-main-1' },
        }),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
    await expect(
      runWithRpcSource(desktop, () =>
        nullMain.addFolder({
          mode: 'open',
          pickOnly: true,
          activation: { activationId: 'null-main-1', generation: 1 },
        }),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
    expect(nullMain.showOpenDialog).not.toHaveBeenCalled();

    // Requests without activation still keep today's result when mainWindowId is null.
    nullMain.showOpenDialog.mockResolvedValueOnce([nullMain.alpha]);
    await expect(
      nullMain.addFolder({ mode: 'open', pickOnly: true }),
    ).resolves.toEqual({ path: nullMain.alpha, name: 'alpha' });

    // 4. Host cannot watch window destruction (onWindowDestroyed returns false)
    const unwatchable = await buildRealSuite({
      onWindowDestroyedReturns: false,
    });
    const refusedBegin = await runWithRpcSource(desktop, () =>
      unwatchable.switchRpc({
        activation: { action: 'begin', activationId: 'no-watch-1' },
      }),
    );
    expect(refusedBegin.success).toBe(false);
    expect(refusedBegin.activation).toBeUndefined();
    const statusAfterRefusal = await runWithRpcSource(desktop, () =>
      unwatchable.switchRpc({
        activation: {
          action: 'status',
          activationId: 'no-watch-1',
          generation: 1,
        },
      }),
    );
    expect(statusAfterRefusal).toEqual({
      success: false,
      error: 'Unknown activation key',
    });
  });

  it('M5: rejects activation on workspace:addFolder without pickOnly: true as INVALID_PARAMS before opening the dialog', async () => {
    const s = await buildRealSuite();
    const desktop: RpcSource = { kind: 'desktop', windowId: 1 };

    const began = await runWithRpcSource(desktop, () =>
      s.switchRpc({ activation: { action: 'begin', activationId: 'm5-1' } }),
    );
    const key = began.activation;
    if (!key) throw new Error('Expected activation key');

    await expect(
      runWithRpcSource(desktop, () =>
        s.addFolder({
          mode: 'open',
          activation: {
            activationId: key.activationId,
            generation: key.generation,
          },
        }),
      ),
    ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });

    await expect(
      runWithRpcSource(desktop, () =>
        s.addFolder({
          mode: 'open',
          pickOnly: false,
          activation: {
            activationId: key.activationId,
            generation: key.generation,
          },
        }),
      ),
    ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });

    expect(s.showOpenDialog).not.toHaveBeenCalled();
  });

  it('Minor 3: keeps REMOTE_FORBIDDEN as a coded error when the main window changes while the picker dialog is open', async () => {
    const s = await buildRealSuite();
    const desktop: RpcSource = { kind: 'desktop', windowId: 1 };

    const began = await runWithRpcSource(desktop, () =>
      s.switchRpc({ activation: { action: 'begin', activationId: 'm3-dlg' } }),
    );
    const key = began.activation;
    if (!key) throw new Error('Expected activation key');

    s.showOpenDialog.mockImplementationOnce(async () => {
      s.setMainWindowId(2);
      return [s.alpha];
    });

    await expect(
      runWithRpcSource(desktop, () =>
        s.addFolder({
          mode: 'open',
          pickOnly: true,
          activation: {
            activationId: key.activationId,
            generation: key.generation,
          },
        }),
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
  });

  it('Minor 6: does not expose invalidateActivationForWindow on WorkspaceRpcHandlers', async () => {
    const s = await buildRealSuite();
    expect('invalidateActivationForWindow' in s.handlers).toBe(false);
  });
});
