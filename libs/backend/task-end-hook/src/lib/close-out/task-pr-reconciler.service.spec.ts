import 'reflect-metadata';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  CloseOutPrStatusPort,
  TaskCloseOutPrStatus,
} from '../ports/pr-status.port';
import type { CloseOutRunRecord } from '../persistence/task-end-store.interface';
import type {
  TaskCloseOutRequest,
  TaskCloseOutService,
} from './task-close-out.service';
import {
  TaskPrReconcilerService,
  type TaskPrReconcileTask,
} from './task-pr-reconciler.service';
import type { Logger } from '@ptah-extension/vscode-core';
import type { TaskEndHookSettings } from '../config/task-end-hook-config';

const task: TaskPrReconcileTask = {
  repoId: 'repo',
  taskId: 'TASK_2026_898_c1a5',
  mainRoot: '/seen',
  worktreePath: '/observed',
  branch: 'observed',
  status: 'in_progress',
  sessionIds: ['session'],
  autoRemoveMergedWorktreeAndBranch: false,
};
const merged = {
  kind: 'merged',
  number: 7,
  url: 'https://github.com/a/b/pull/7',
} as const;
const waiting: CloseOutRunRecord = {
  runId: 'run',
  repoId: task.repoId,
  taskId: task.taskId,
  mainRoot: '/main',
  worktreePath: '/stored',
  branch: 'stored',
  prNumber: 8,
  linked: true,
  prUrl: 'https://github.com/a/b/pull/8',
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
const storedRequest: TaskCloseOutRequest = {
  repoId: waiting.repoId,
  taskId: waiting.taskId,
  mainRoot: waiting.mainRoot,
  worktreePath: waiting.worktreePath,
  branch: waiting.branch,
  linked: true,
  prNumber: waiting.prNumber,
  prUrl: waiting.prUrl,
  merged: true,
  sessionIds: task.sessionIds,
  autoRemoveMergedWorktreeAndBranch: false,
};

function setup(result: TaskCloseOutPrStatus) {
  const prs: CloseOutPrStatusPort = {
    prStatus: jest.fn().mockResolvedValue(result),
  };
  const run = jest.fn<Promise<CloseOutRunRecord>, [TaskCloseOutRequest]>();
  const recordMerge = jest.fn();
  const closeOut = { run, recordMerge } as unknown as TaskCloseOutService;
  const logger = { error: jest.fn(), warn: jest.fn() } as unknown as Logger;
  const settings = {
    read: jest
      .fn<TaskEndHookSettings, []>()
      .mockReturnValue({} as TaskEndHookSettings),
  };
  const reconciler = new TaskPrReconcilerService(
    prs,
    closeOut,
    logger,
    settings,
  );
  return { reconciler, run, prs, recordMerge, settings };
}

describe('TaskPrReconcilerService', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it.each([
    { kind: 'open', number: 7, url: merged.url },
    { kind: 'closed-unmerged', number: 7, url: merged.url },
    { kind: 'unknown' },
  ] as TaskCloseOutPrStatus[])(
    'never starts close-out for $kind',
    async (state) => {
      const { reconciler, run } = setup(state);
      await reconciler.reconcile(task);
      expect(run).not.toHaveBeenCalled();
      reconciler.dispose();
    },
  );

  it('records carrier identity without restarting a same-PR run and closes out a later PR', async () => {
    const { reconciler, prs, run, recordMerge } = setup(merged);
    run.mockResolvedValue({ ...waiting, steps: [] });
    const hasCloseOut = jest.fn((number: number) => number === merged.number);
    const carrier = { ...task, taskId: 'TASK_2026_AGENT_BUDGET' };
    await expect(reconciler.reconcile(carrier, hasCloseOut)).resolves.toEqual({
      kind: 'already-recorded',
      number: merged.number,
    });
    expect(recordMerge).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: carrier.taskId,
        prNumber: merged.number,
        worktreePath: carrier.worktreePath,
        branch: carrier.branch,
        sessionIds: carrier.sessionIds,
        linked: true,
        prUrl: merged.url,
      }),
    );
    expect(run).not.toHaveBeenCalled();
    jest.mocked(prs.prStatus).mockResolvedValueOnce({
      ...merged,
      number: 8,
      url: 'https://github.com/a/b/pull/8',
    });
    await expect(reconciler.reconcile(carrier, hasCloseOut)).resolves.toEqual({
      kind: 'merged',
      number: 8,
    });
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ prNumber: 8, taskId: carrier.taskId }),
    );
    reconciler.dispose();
  });

  it.each([false, true])(
    'reads session close opt-in at merge time (%s)',
    async (enabled) => {
      const { reconciler, prs, run, settings } = setup({
        ...merged,
        kind: 'open',
      });
      run.mockResolvedValue({ ...waiting, steps: [] });
      const changeSetting = (autoClearFinishedSessions: boolean) =>
        settings.read.mockReturnValue({
          ...settings.read(),
          taskCloseOut: {
            autoRemoveMergedWorktreeAndBranch: false,
            autoClearFinishedSessions,
          },
        });
      changeSetting(!enabled);
      await reconciler.reconcile(task);
      expect(run).not.toHaveBeenCalled();
      changeSetting(enabled);
      jest.mocked(prs.prStatus).mockResolvedValue(merged);
      await jest.advanceTimersByTimeAsync(5 * 60_000);
      expect(run).toHaveBeenCalledTimes(1);
      expect(run.mock.calls[0][0].autoCloseSessions).toBe(
        enabled ? true : undefined,
      );
      reconciler.dispose();
    },
  );

  it('reads the current cleanup opt-in on every learning retry', async () => {
    const { reconciler, run, settings } = setup(merged);
    run
      .mockResolvedValueOnce(waiting)
      .mockResolvedValueOnce({ ...waiting, steps: [] });
    const setOptIn = (autoRemoveMergedWorktreeAndBranch: boolean) => {
      settings.read.mockReturnValue({
        ...settings.read(),
        taskCloseOut: { autoRemoveMergedWorktreeAndBranch },
      });
    };
    setOptIn(true);
    const originalRequest = {
      ...storedRequest,
      autoRemoveMergedWorktreeAndBranch: true,
    };
    reconciler.watchLearningWait(waiting, originalRequest);

    setOptIn(false);
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(run).toHaveBeenNthCalledWith(1, storedRequest);

    setOptIn(true);
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    expect(run).toHaveBeenNthCalledWith(2, originalRequest);
    reconciler.dispose();
  });

  it('never auto-removes an unlinked learning-wait retry regardless of the cleanup opt-in (M1/M4)', async () => {
    const { reconciler, run, settings } = setup(merged);
    const unlinkedWaiting = { ...waiting, linked: false };
    settings.read.mockReturnValue({
      taskCloseOut: { autoRemoveMergedWorktreeAndBranch: true },
    } as TaskEndHookSettings);
    run.mockResolvedValueOnce({ ...unlinkedWaiting, steps: [] });
    reconciler.watchLearningWait(unlinkedWaiting, {
      sessionIds: task.sessionIds,
    });

    await jest.advanceTimersByTimeAsync(5 * 60_000);

    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        linked: false,
        autoRemoveMergedWorktreeAndBranch: false,
      }),
    );
    reconciler.dispose();
  });

  it('passes the verified merge to the close-out service', async () => {
    const { reconciler, run } = setup(merged);
    run.mockResolvedValue({ ...waiting, steps: [] });
    await reconciler.reconcile(task);
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        repoId: task.repoId,
        taskId: task.taskId,
        mainRoot: task.mainRoot,
        prNumber: merged.number,
        prUrl: merged.url,
        merged: true,
      }),
    );
    expect(jest.getTimerCount()).toBe(0);
    reconciler.dispose();
  });

  it('retries a waiting merge with the stored identity and no further PR lookup', async () => {
    const { reconciler, prs, run } = setup({
      kind: 'open',
      number: 7,
      url: merged.url,
    });
    jest
      .mocked(prs.prStatus)
      .mockResolvedValueOnce({ kind: 'open', number: 7, url: merged.url })
      .mockResolvedValueOnce(merged);
    const fixtureRoot = mkdtempSync(join(tmpdir(), 'task-pr-learning-'));
    const taskFolder = join(fixtureRoot, '.ptah', 'specs', task.taskId);
    const waitingOnDisk = { ...waiting, mainRoot: fixtureRoot };
    const diskRequest = { ...storedRequest, mainRoot: fixtureRoot };
    const conflicted = {
      ...waitingOnDisk,
      identityConflict: {
        observedAt: 1,
        fields: [
          {
            field: 'prUrl' as const,
            stored: waiting.prUrl,
            incoming: merged.url,
          },
        ],
      },
    };
    const completed: CloseOutRunRecord = {
      ...waitingOnDisk,
      steps: [
        {
          step: 'learning',
          state: 'ok',
          reason: null,
          attempts: 1,
          waits: 2,
          detail: null,
        },
      ],
    };
    run
      .mockResolvedValueOnce(conflicted)
      .mockImplementation(async (request) =>
        existsSync(join(request.mainRoot, '.ptah', 'specs', request.taskId))
          ? completed
          : { ...waitingOnDisk, steps: [{ ...waiting.steps[0], waits: 2 }] },
      );
    try {
      await reconciler.reconcile(task);

      await jest.advanceTimersByTimeAsync(5 * 60_000);
      expect(prs.prStatus).toHaveBeenCalledTimes(2);
      expect(run).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(1);

      await jest.advanceTimersByTimeAsync(5 * 60_000);
      expect(run).toHaveBeenNthCalledWith(2, diskRequest);
      expect(await run.mock.results[1].value).toMatchObject({
        steps: [
          {
            step: 'learning',
            state: 'pending',
            reason: 'awaiting-main-update',
            attempts: 0,
          },
        ],
      });

      mkdirSync(taskFolder, { recursive: true });
      await jest.advanceTimersByTimeAsync(9 * 60_000);
      expect(run).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(60_000);
      expect(run).toHaveBeenNthCalledWith(3, diskRequest);
      expect(await run.mock.results[2].value).toEqual(completed);
      expect(prs.prStatus).toHaveBeenCalledTimes(2);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      reconciler.dispose();
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  it('disposes both startup learning waits and open PR watches', async () => {
    const { reconciler, prs, run } = setup({
      kind: 'open',
      number: 7,
      url: merged.url,
    });
    await reconciler.reconcile(task);
    reconciler.watchLearningWait(waiting, storedRequest);
    expect(jest.getTimerCount()).toBe(1);

    reconciler.dispose();
    await jest.advanceTimersByTimeAsync(60 * 60_000);
    expect(prs.prStatus).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('polls a learning wait registered by a startup resume without looking up the PR', async () => {
    const { reconciler, prs, run } = setup(merged);
    run.mockResolvedValue({ ...waiting, steps: [] });
    reconciler.watchLearningWait(waiting, storedRequest);
    reconciler.watchLearningWait(waiting, storedRequest);

    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(storedRequest);
    expect(prs.prStatus).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
    reconciler.dispose();
  });

  it('keeps an in-progress watch and doubles the lookup backoff after failures', async () => {
    const { reconciler, prs } = setup({ kind: 'unknown', lookupFailed: true });
    await reconciler.reconcile(task);
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    expect(prs.prStatus).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(19 * 60_000);
    expect(prs.prStatus).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(prs.prStatus).toHaveBeenCalledTimes(3);
    reconciler.dispose();
  });

  it('rechecks a watched task within 30 minutes even after repeated phase holds', async () => {
    const { reconciler, prs, run, recordMerge } = setup({
      kind: 'open',
      number: 7,
      url: merged.url,
    });
    run.mockResolvedValue({ ...waiting, steps: [] });
    const isHeld = jest.fn().mockResolvedValue(true);
    await reconciler.reconcile(task, undefined, isHeld);
    jest.mocked(prs.prStatus).mockResolvedValue(merged);

    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(isHeld).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    await jest.advanceTimersByTimeAsync(20 * 60_000);
    expect(isHeld).toHaveBeenCalledTimes(3);
    expect(run).not.toHaveBeenCalled();
    expect(recordMerge).not.toHaveBeenCalled();

    isHeld.mockResolvedValue(false);
    await jest.advanceTimersByTimeAsync(30 * 60_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
    reconciler.dispose();
  });
});
