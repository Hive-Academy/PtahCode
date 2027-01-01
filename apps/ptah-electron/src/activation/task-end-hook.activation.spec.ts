import 'reflect-metadata';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers';
import { container } from 'tsyringe';
import {
  PrReconcileScanStatusHolder,
  TASK_END_TOKENS,
  type CloseOutRunRecord,
} from '@ptah-extension/task-end-hook';
import {
  TASK_SPECS_TOKENS,
  readTaskPhaseReading,
} from '@ptah-extension/task-specs';
import {
  PLATFORM_TOKENS,
  normalizeWorkspaceRoot,
} from '@ptah-extension/platform-core';
import { SESSION_ORGANIZATION_TOKENS } from '@ptah-extension/session-organization';
import { startTaskEndHook } from './task-end-hook.activation';

/** Detector and worker doubles that record every lifecycle call in order. */
function scopeWithHook(
  order: string[],
  options: { reconcile?: () => Promise<void> } = {},
) {
  const scope = container.createChildContainer();
  const listeners: Array<() => void> = [];
  const detector = {
    onDidChangeRuns: jest.fn((listener: () => void) => {
      order.push('connect');
      listeners.push(listener);
      return {
        dispose: () => {
          order.push('unsubscribe-wake');
          listeners.splice(listeners.indexOf(listener), 1);
        },
      };
    }),
    reconcileStartup: jest.fn(
      options.reconcile ??
        (async () => {
          order.push('reconcileStartup');
        }),
    ),
    subscribe: jest.fn(() => order.push('subscribe')),
    cachedRepoId: jest.fn(() => 'repo-1'),
    resolveRepoId: jest.fn(async (): Promise<string | null> => 'repo-1'),
    resolveMainRoot: jest.fn(async (): Promise<string | null> => null),
    dispose: jest.fn(() => order.push('detector.dispose')),
    whenIdle: jest.fn(async () => {
      order.push('detector.whenIdle');
    }),
  };
  const worker = {
    start: jest.fn(() => order.push('worker.start')),
    wake: jest.fn(() => order.push('worker.wake')),
    dispose: jest.fn(() => order.push('worker.dispose')),
    awaitStopped: jest.fn(async () => {
      order.push('worker.awaitStopped');
    }),
  };
  scope.register(TASK_END_TOKENS.DETECTOR, { useValue: detector });
  scope.register(TASK_END_TOKENS.WORKER, { useValue: worker });
  return { scope, detector, worker, listeners };
}

// The scans below are flushed by one macrotask, so the file read is a stub. The
// open-phase case uses the real reader.
jest.mock('@ptah-extension/task-specs', () => ({
  ...jest.requireActual<typeof import('@ptah-extension/task-specs')>(
    '@ptah-extension/task-specs',
  ),
  readTaskPhaseReading: jest.fn(async () => ({
    state: 'none',
    unprotected: false,
  })),
}));

const taskId = 'TASK_2026_898_c1a5';
const flushScans = () => new Promise<void>((resolve) => setImmediate(resolve));

function scopeWithPrScan(roots = ['/repo']) {
  const { scope, detector } = scopeWithHook([]);
  const logger = { error: jest.fn(), info: jest.fn(), warn: jest.fn() };
  const reconcile = jest.fn(
    async (): Promise<{ kind: string; lookupFailed?: boolean }> => ({
      kind: 'open',
    }),
  );
  const disposeReconciler = jest.fn();
  const watchLearningWait = jest.fn();
  const listIncompleteRuns = jest.fn((): readonly CloseOutRunRecord[] => []);
  const run = jest.fn();
  const unsubscribe = jest.fn();
  const list = jest.fn(async (_root: string) => ({
    tasks: [{ id: taskId, status: 'in_progress', frontmatterValid: true }],
  }));
  const listTaskLinks = jest.fn(() => [{ sessionId: 's1' }]);
  const getConfiguration = jest.fn(() => false);
  const onDidChangeIndex = jest.fn(
    (
      _listener: (event: { workspaceRoot: string; reason: string }) => void,
    ) => ({
      dispose: unsubscribe,
    }),
  );
  scope.register(TASK_END_TOKENS.STORE, {
    useValue: {
      getCloseOutForTask: () => null,
      listIncompleteRuns,
      mergedTaskIds: () => new Set(),
    },
  });
  scope.register(TASK_END_TOKENS.CLOSE_OUT_SERVICE, { useValue: { run } });
  scope.register(TASK_END_TOKENS.PR_RECONCILER, {
    useValue: { reconcile, watchLearningWait, dispose: disposeReconciler },
  });
  scope.register(TASK_SPECS_TOKENS.TASK_INDEX_SERVICE, {
    useValue: { list, onDidChangeIndex },
  });
  scope.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
    useValue: { getWorkspaceFolders: () => roots, getConfiguration },
  });
  scope.register(SESSION_ORGANIZATION_TOKENS.STORE, {
    useValue: {
      listTaskLinks,
      getOrganization: () => ({ worktreePath: '/tree', branch: 'feat/task' }),
    },
  });
  return {
    scope,
    detector,
    logger,
    reconcile,
    disposeReconciler,
    unsubscribe,
    list,
    listTaskLinks,
    getConfiguration,
    listIncompleteRuns,
    run,
    watchLearningWait,
    notify: (workspaceRoot: string, reason = 'write') =>
      onDidChangeIndex.mock.calls[0][0]({ workspaceRoot, reason }),
  };
}

describe('startTaskEndHook', () => {
  it('records the scan skip counts in the PR scan status holder (0a.7)', async () => {
    const { scope, logger, listTaskLinks } = scopeWithPrScan();
    const holder = new PrReconcileScanStatusHolder();
    scope.register(TASK_END_TOKENS.PR_SCAN_STATUS, { useValue: holder });
    listTaskLinks.mockReturnValue([]);
    const before = Date.now();
    const handle = await startTaskEndHook(
      scope,
      new AbortController().signal,
      logger,
    );
    await flushScans();

    const status = holder.get('/repo');
    expect(status?.skipped).toEqual({ 'no-session-link': 1 });
    expect(status?.at).toBeGreaterThanOrEqual(before);
    handle?.dispose();
  });

  it('does not reconcile a task whose context.md has an open phase row', async () => {
    const root = mkdtempSync(join(tmpdir(), 'task-end-phase-'));
    try {
      const folder = join(root, '.ptah', 'specs', taskId);
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, 'context.md'),
        '| Phase | PR | State | Batches |\n|---|---|---|---|\n| PR 1 | #1 | merged | 1 |\n| PR 2 | - | planned | 2 |\n',
      );
      jest
        .mocked(readTaskPhaseReading)
        .mockImplementationOnce(
          jest.requireActual<typeof import('@ptah-extension/task-specs')>(
            '@ptah-extension/task-specs',
          ).readTaskPhaseReading,
        );
      const { scope, logger, reconcile } = scopeWithPrScan([root]);
      const warned = new Promise<void>((resolve) =>
        logger.warn.mockImplementation(() => resolve()),
      );
      const handle = await startTaskEndHook(
        scope,
        new AbortController().signal,
        logger,
      );
      await warned;
      expect(logger.warn).toHaveBeenCalledWith(
        '[task-pr-reconciler] tasks held back by phase rows',
        {
          held: [{ taskId, state: 'open' }],
        },
      );
      expect(reconcile).not.toHaveBeenCalled();
      handle?.dispose();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('still scans when no PR scan status holder is registered', async () => {
    const { scope, logger, list } = scopeWithPrScan();
    const handle = await startTaskEndHook(
      scope,
      new AbortController().signal,
      logger,
    );
    await flushScans();
    expect(list).toHaveBeenCalledTimes(1);
    handle?.dispose();
  });

  it('logs one scan summary for skipped tasks', async () => {
    const { scope, logger, reconcile, listTaskLinks } = scopeWithPrScan();
    listTaskLinks.mockReturnValue([]);
    const handle = await startTaskEndHook(
      scope,
      new AbortController().signal,
      logger,
    );
    await flushScans();

    expect(reconcile).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith('Task PR reconcile scan', {
      scanned: 1,
      resumed: 0,
      merged: 0,
      skipped: { 'no-session-link': 1 },
      failed: {},
    });
    handle?.dispose();
  });

  it('logs one failure summary, retries after the delay, and clears the next retry on dispose', async () => {
    jest.useFakeTimers();
    try {
      const { scope, logger, list, reconcile } = scopeWithPrScan();
      reconcile.mockResolvedValue({
        kind: 'unknown',
        lookupFailed: true,
      } as const);
      const handle = await startTaskEndHook(
        scope,
        new AbortController().signal,
        logger,
      );
      await flushScans();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        '[task-pr-reconciler] scan failures',
        expect.objectContaining({
          failed: { [taskId + ':pr-lookup-failed']: 1 },
        }),
      );
      expect(logger.info).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(5 * 60_000);
      expect(list).toHaveBeenCalledTimes(2);

      handle?.dispose();
      expect(jest.getTimerCount()).toBe(0);
      await jest.advanceTimersByTimeAsync(5 * 60_000);
      expect(list).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('lets a 5-minute lookup retry replace the pending 30-minute held recheck', async () => {
    jest.useFakeTimers();
    try {
      const { scope, logger, list, reconcile, notify } = scopeWithPrScan();
      jest
        .mocked(readTaskPhaseReading)
        .mockResolvedValueOnce({ state: 'open', unprotected: false });
      const handle = await startTaskEndHook(
        scope,
        new AbortController().signal,
        logger,
      );
      await flushScans();
      expect(list).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(1);

      // The next scan cannot reach GitHub: it asks for a retry in 5 minutes.
      reconcile.mockResolvedValue({ kind: 'unknown', lookupFailed: true });
      notify('/repo');
      await flushScans();
      expect(list).toHaveBeenCalledTimes(2);
      expect(jest.getTimerCount()).toBe(1);

      await jest.advanceTimersByTimeAsync(5 * 60_000);
      expect(list).toHaveBeenCalledTimes(3);

      handle?.dispose();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the 5-minute retry when the same scan also holds a task for 30 minutes', async () => {
    jest.useFakeTimers();
    try {
      const { scope, logger, list, reconcile, listTaskLinks } =
        scopeWithPrScan();
      const heldId = 'TASK_2026_899_aaaa';
      list.mockResolvedValue({
        tasks: [
          { id: heldId, status: 'in_progress', frontmatterValid: true },
          { id: taskId, status: 'in_progress', frontmatterValid: true },
        ],
      });
      listTaskLinks.mockReturnValue([{ sessionId: 's1' }]);
      jest
        .mocked(readTaskPhaseReading)
        .mockImplementation(async (_root, id) => ({
          state: id === heldId ? 'open' : 'none',
          unprotected: false,
        }));
      reconcile.mockResolvedValue({ kind: 'unknown', lookupFailed: true });
      const handle = await startTaskEndHook(
        scope,
        new AbortController().signal,
        logger,
      );
      await flushScans();
      expect(list).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(1);
      await jest.advanceTimersByTimeAsync(5 * 60_000);
      expect(list).toHaveBeenCalledTimes(2);
      handle?.dispose();
    } finally {
      jest.useRealTimers();
      jest.mocked(readTaskPhaseReading).mockImplementation(async () => ({
        state: 'none',
        unprotected: false,
      }));
    }
  });

  it('scans each startup root once, scans the changed root, and ignores events after disposal', async () => {
    const {
      scope,
      detector,
      logger,
      reconcile,
      list,
      notify,
      getConfiguration,
      unsubscribe,
      disposeReconciler,
    } = scopeWithPrScan(['/repo', '/other']);
    const handle = await startTaskEndHook(
      scope,
      new AbortController().signal,
      logger,
    );
    expect(handle).not.toBeNull();
    await flushScans();

    expect(list.mock.calls).toEqual([['/repo'], ['/other']]);
    expect(reconcile).toHaveBeenCalledWith(
      expect.objectContaining({
        repoId: 'repo-1',
        taskId,
        mainRoot: normalizeWorkspaceRoot('/repo'),
        branch: 'feat/task',
        sessionIds: ['s1'],
        autoRemoveMergedWorktreeAndBranch: false,
      }),
      expect.any(Function),
      expect.any(Function),
    );
    expect(logger.info).toHaveBeenCalledTimes(2);

    getConfiguration.mockReturnValue(true);
    detector.resolveMainRoot.mockResolvedValue('/main');
    notify('/repo');
    await flushScans();
    expect(list.mock.calls).toEqual([['/repo'], ['/other'], ['/repo']]);
    expect(reconcile).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mainRoot: normalizeWorkspaceRoot('/main'),
        autoRemoveMergedWorktreeAndBranch: true,
      }),
      expect.any(Function),
      expect.any(Function),
    );

    handle?.dispose();
    notify('/repo');
    await flushScans();
    expect(list).toHaveBeenCalledTimes(3);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(disposeReconciler).toHaveBeenCalledTimes(1);
  });

  // PR #1703 review: git evidence can make a skipped carrier eligible, so an
  // overlay change must schedule a pass like any other index change.
  it("schedules a reconcile scan for an 'overlay' event and for a 'write' event", async () => {
    const { scope, logger, list, notify } = scopeWithPrScan();
    const handle = await startTaskEndHook(
      scope,
      new AbortController().signal,
      logger,
    );
    await flushScans();
    const before = list.mock.calls.length;

    notify('/repo', 'overlay');
    await flushScans();
    expect(list).toHaveBeenCalledTimes(before + 1);
    const afterOverlay = list.mock.calls.length;

    notify('/repo', 'write');
    await flushScans();
    expect(list).toHaveBeenCalledTimes(afterOverlay + 1);
    handle?.dispose();
  });

  it('resumes a stored merge without a carrier and registers its learning wait', async () => {
    const {
      scope,
      logger,
      list,
      listIncompleteRuns,
      run,
      reconcile,
      watchLearningWait,
    } = scopeWithPrScan();
    list.mockResolvedValue({ tasks: [] });
    const stored: CloseOutRunRecord = {
      repoId: 'repo-1',
      taskId,
      prNumber: 42,
      prUrl: 'https://example.com/repo/pull/42',
      mainRoot: '/main',
      worktreePath: '/stored-tree',
      branch: 'feat/stored',
      linked: true,
      runId: 'stored-run',
      identityConflict: null,
      steps: [
        {
          step: 'learning',
          state: 'pending',
          reason: 'awaiting-main-update',
          attempts: 0,
          waits: 1,
          detail: null,
        },
      ],
    };
    listIncompleteRuns.mockReturnValue([stored]);
    run.mockResolvedValue(stored);
    const handle = await startTaskEndHook(
      scope,
      new AbortController().signal,
      logger,
    );
    await flushScans();

    const request = {
      repoId: 'repo-1',
      taskId,
      prNumber: 42,
      prUrl: stored.prUrl,
      mainRoot: '/main',
      worktreePath: '/stored-tree',
      branch: 'feat/stored',
      linked: true,
      merged: true,
      sessionIds: ['s1'],
      autoRemoveMergedWorktreeAndBranch: false,
      bypassBackoff: true,
    };
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(request);
    expect(watchLearningWait).toHaveBeenCalledWith(stored, request);
    expect(reconcile).not.toHaveBeenCalled();
    handle?.dispose();
  });

  it('waits for repository identity without warning', async () => {
    const { scope, detector, logger, list, notify } = scopeWithPrScan();
    detector.resolveRepoId.mockResolvedValueOnce(null);
    const handle = await startTaskEndHook(
      scope,
      new AbortController().signal,
      logger,
    );
    await flushScans();

    expect(list).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    notify('/repo');
    await flushScans();
    expect(list).toHaveBeenCalledTimes(1);
    handle?.dispose();
  });

  it('returns null when the hook is not registered (no SQLite)', async () => {
    const logger = { error: jest.fn() };
    const handle = await startTaskEndHook(
      container.createChildContainer(),
      new AbortController().signal,
      logger,
    );
    expect(handle).toBeNull();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('connects, reconciles, starts the worker, then subscribes the detector', async () => {
    const order: string[] = [];
    const { scope, listeners } = scopeWithHook(order);
    const logger = { error: jest.fn() };
    const handle = await startTaskEndHook(
      scope,
      new AbortController().signal,
      logger,
    );
    expect(handle).not.toBeNull();
    expect(order).toEqual([
      'connect',
      'reconcileStartup',
      'worker.start',
      'subscribe',
    ]);
    // A detector run change wakes the worker.
    listeners[0]();
    expect(order[order.length - 1]).toBe('worker.wake');
    expect(logger.error).not.toHaveBeenCalled();

    order.length = 0;
    await handle?.awaitStopped();
    expect(order).toEqual(['detector.whenIdle', 'worker.awaitStopped']);
  });

  it('returns null and disposes when reconcile throws, logging no raw error text', async () => {
    const order: string[] = [];
    const { scope, worker } = scopeWithHook(order, {
      reconcile: async () => {
        throw new Error('token=ghp_secretvalue at /home/user/repo');
      },
    });
    const logger = { error: jest.fn() };
    const handle = await startTaskEndHook(
      scope,
      new AbortController().signal,
      logger,
    );
    expect(handle).toBeNull();
    expect(worker.start).not.toHaveBeenCalled();
    expect(order).toEqual([
      'connect',
      'unsubscribe-wake',
      'detector.dispose',
      'worker.dispose',
    ]);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('ghp_');
    const logged = logger.error.mock.calls[0][1] as Error;
    expect(logged.message).not.toContain('ghp_');
    expect(logged.message).not.toContain('/home/user');
  });

  it('returns null when resolving the hook throws', async () => {
    const scope = container.createChildContainer();
    scope.register(TASK_END_TOKENS.DETECTOR, {
      useFactory: () => {
        throw new Error('Cannot inject the dependency');
      },
    });
    scope.register(TASK_END_TOKENS.WORKER, { useValue: {} });
    const logger = { error: jest.fn() };
    await expect(
      startTaskEndHook(scope, new AbortController().signal, logger),
    ).resolves.toBeNull();
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('returns null without resolving anything when already aborted', async () => {
    const order: string[] = [];
    const { scope, detector } = scopeWithHook(order);
    const controller = new AbortController();
    controller.abort();
    const handle = await startTaskEndHook(scope, controller.signal, {
      error: jest.fn(),
    });
    expect(handle).toBeNull();
    expect(detector.onDidChangeRuns).not.toHaveBeenCalled();
    expect(order).toEqual([]);
  });

  it('returns null and never starts the worker when aborted during reconcile', async () => {
    const order: string[] = [];
    const controller = new AbortController();
    const { scope, worker, detector } = scopeWithHook(order, {
      reconcile: async () => {
        order.push('reconcileStartup');
        controller.abort();
      },
    });
    const handle = await startTaskEndHook(scope, controller.signal, {
      error: jest.fn(),
    });
    expect(handle).toBeNull();
    expect(worker.start).not.toHaveBeenCalled();
    expect(detector.subscribe).not.toHaveBeenCalled();
    expect(detector.dispose).toHaveBeenCalledTimes(1);
    expect(worker.dispose).toHaveBeenCalledTimes(1);
  });

  it('disposes once however often dispose runs, including a later abort', async () => {
    const order: string[] = [];
    const controller = new AbortController();
    const { scope, detector, worker } = scopeWithHook(order);
    const handle = await startTaskEndHook(scope, controller.signal, {
      error: jest.fn(),
    });
    handle?.dispose();
    handle?.dispose();
    controller.abort();
    expect(detector.dispose).toHaveBeenCalledTimes(1);
    expect(worker.dispose).toHaveBeenCalledTimes(1);
    expect(order.filter((entry) => entry === 'unsubscribe-wake')).toHaveLength(
      1,
    );
  });

  it('disposes on abort after a successful start', async () => {
    const order: string[] = [];
    const controller = new AbortController();
    const { scope, detector, worker } = scopeWithHook(order);
    const handle = await startTaskEndHook(scope, controller.signal, {
      error: jest.fn(),
    });
    expect(handle).not.toBeNull();
    controller.abort();
    expect(detector.dispose).toHaveBeenCalledTimes(1);
    expect(worker.dispose).toHaveBeenCalledTimes(1);
    handle?.dispose();
    expect(detector.dispose).toHaveBeenCalledTimes(1);
  });
});
