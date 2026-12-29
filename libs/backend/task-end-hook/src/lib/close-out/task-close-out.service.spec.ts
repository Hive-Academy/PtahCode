import 'reflect-metadata';
import { container } from 'tsyringe';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';
import {
  LANE_OUTCOME_PIPELINE,
  LANE_OUTCOME_TOKENS,
} from '@ptah-extension/lane-outcomes';
import { TASK_END_TOKENS } from '../di/tokens';
import { statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Logger, TOKENS } from '@ptah-extension/vscode-core';
import type {
  ITaskCloseOutStore,
  CloseOutIdentity,
  CloseOutLookup,
  CloseOutRunRecord,
  CloseOutStep,
  CloseOutStepState,
} from '../persistence/task-end-store.interface';
import type { CurationPort } from '../ports/curation.port';
import type { HarvestPort } from '../ports/harvest.port';
import type { GitCleanupPort } from '../ports/git-cleanup.port';
import type { SessionClosePort } from '../ports/session-close.port';
import { sessionRef } from './memory-step-outcome';
import {
  TaskCloseOutService,
  type TaskCloseOutRequest,
} from './task-close-out.service';

jest.mock('node:fs/promises', () => ({ stat: jest.fn() }));

const statTask = jest.mocked(stat);

const input = {
  repoId: 'repo',
  taskId: 'TASK_2026_001',
  prNumber: 12,
  prUrl: 'https://github.com/example/repo/pull/12',
  mainRoot: '/repo',
  worktreePath: '/repo/task',
  branch: 'task',
  merged: true,
  linked: true,
  sessionIds: [],
  autoRemoveMergedWorktreeAndBranch: false,
} satisfies TaskCloseOutRequest;
const taskFolder = join(input.mainRoot, '.ptah', 'specs', input.taskId);
const logger = (): Logger => {
  const value = Object.create(Logger.prototype) as Logger;
  value.error = jest.fn();
  value.warn = jest.fn();
  return value;
};

class Store implements ITaskCloseOutStore {
  private record: CloseOutRunRecord | null = null;
  private sessionSnapshot?: readonly string[];
  mergedTaskIds(): ReadonlySet<string> {
    return new Set(this.record ? [this.record.taskId] : []);
  }
  getOrCreateCloseOut(identity: CloseOutIdentity): CloseOutLookup {
    this.record ??= {
      ...identity,
      runId: 'run-1',
      identityConflict: null,
      steps: (['memory', 'learning', 'worktree', 'branch'] as const).map(
        (step) => ({
          step,
          state: 'pending',
          reason: null,
          attempts: 0,
          waits: 0,
          detail: null,
        }),
      ),
    };
    const fields = (['prUrl', 'mainRoot'] as const).filter(
      (field) => this.record?.[field] !== identity[field],
    );
    if (fields.length > 0) {
      const record = this.record;
      this.record = {
        ...record,
        identityConflict: {
          observedAt: 1,
          fields: fields.map((field) => ({
            field,
            stored: record[field],
            incoming: identity[field],
          })),
        },
      };
      return { kind: 'conflict', record: this.record, fields };
    }
    this.clearIdentityConflict();
    return { kind: 'run', record: this.record };
  }
  clearIdentityConflict(): boolean {
    if (!this.record?.identityConflict) return false;
    this.record = { ...this.record, identityConflict: null };
    return true;
  }
  listIncompleteRuns(repoId: string): readonly CloseOutRunRecord[] {
    return this.record?.repoId === repoId &&
      this.record.steps.some(
        ({ state }) => state !== 'ok' && state !== 'skipped',
      )
      ? [this.record]
      : [];
  }
  getCloseOut(): CloseOutRunRecord | null {
    return this.record;
  }
  getOrCreateCloseOutSessionSnapshot(
    _runId: string,
    match: () => readonly string[],
  ): readonly string[] {
    return (this.sessionSnapshot ??= match());
  }
  getCloseOutForTask(): CloseOutRunRecord | null {
    return this.record;
  }
  startCloseOutStep(_runId: string, step: CloseOutStep): void {
    this.change(step, 'running', null, true);
  }
  recordCloseOutStepProgress(
    _runId: string,
    step: CloseOutStep,
    detail: string,
  ): void {
    const entry = this.record?.steps.find((item) => item.step === step);
    if (entry?.state !== 'running')
      throw new Error('close-out step unavailable');
    this.change(step, 'running', entry.reason, false, detail);
  }
  finishCloseOutStep(
    _runId: string,
    step: CloseOutStep,
    state: Exclude<CloseOutStepState, 'pending' | 'running'>,
    reason: string | null,
    detail: string | null = null,
  ): void {
    this.change(step, state, reason, false, detail);
  }
  deferCloseOutStep(
    _runId: string,
    step: CloseOutStep,
    reason: string,
    detail: string | null = null,
  ): void {
    const entry = this.record?.steps.find((item) => item.step === step);
    if (!entry || !['pending', 'failed', 'refused'].includes(entry.state)) {
      throw new Error('close-out step unavailable');
    }
    this.change(step, 'pending', reason, false, detail, 1);
  }
  private change(
    step: CloseOutStep,
    state: CloseOutStepState,
    reason: string | null,
    increment: boolean,
    detail?: string | null,
    waits = 0,
  ): void {
    if (!this.record) throw new Error('no run');
    this.record = {
      ...this.record,
      steps: this.record.steps.map((entry) =>
        entry.step === step
          ? {
              ...entry,
              state,
              reason,
              attempts: entry.attempts + Number(increment),
              waits: entry.waits + waits,
              detail: detail === undefined ? entry.detail : detail,
            }
          : entry,
      ),
    };
  }
}

describe('TaskCloseOutService', () => {
  function outcomeHost() {
    const host = container.createChildContainer();
    const db = {};
    const log = logger();
    const drainLaneCaptures = jest.fn().mockResolvedValue(undefined);
    const flush = jest.fn().mockResolvedValue(undefined);
    const get = jest
      .fn()
      .mockReturnValueOnce({ entries: [{}] })
      .mockReturnValue({ entries: [] });
    const backfill = jest.fn(
      async (
        _db: unknown,
        _storage: string,
        _request: unknown,
        drain: () => Promise<boolean>,
      ) => {
        if (!(await drain())) throw new Error('incomplete journal');
      },
    );
    host.registerInstance(TASK_END_TOKENS.STORE, new Store());
    host.registerInstance(TASK_END_TOKENS.CURATION_PORT, {
      curateEndedSession: jest.fn(),
    });
    host.registerInstance(TASK_END_TOKENS.HARVEST_PORT, {
      harvestTask: jest.fn(),
    });
    host.registerInstance(TASK_END_TOKENS.GIT_CLEANUP_PORT, {
      inspectTaskWorktree: jest.fn(),
      removeWorktree: jest.fn(),
      deleteBranch: jest.fn(),
    });
    host.registerInstance(TOKENS.LOGGER, log);
    host.registerInstance(Symbol.for('PtahLanePrBackfill'), backfill);
    host.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
      isOpen: true,
      db,
    });
    host.registerInstance(PLATFORM_TOKENS.PLATFORM_INFO, {
      globalStoragePath: '/storage',
    });
    host.registerInstance(PLATFORM_TOKENS.STATE_STORAGE, { get });
    host.registerInstance(LANE_OUTCOME_TOKENS.RECORDER, { drainLaneCaptures });
    host.registerInstance(LANE_OUTCOME_PIPELINE, { flush });
    statTask.mockRejectedValue(Object.assign(new Error(), { code: 'ENOENT' }));
    return {
      host,
      db,
      log,
      backfill,
      drainLaneCaptures,
      flush,
      service: host.resolve(TaskCloseOutService),
    };
  }

  beforeEach(() => {
    statTask.mockReset();
    statTask.mockResolvedValue(statSync(__dirname));
  });

  it('resolves the linked PR and drains every queued batch, including on a later scan', async () => {
    const { host, db, service, backfill, drainLaneCaptures, flush } =
      outcomeHost();
    await Promise.all([service.run(input), service.run(input)]);
    expect(backfill).toHaveBeenCalledTimes(1);
    expect(backfill).toHaveBeenCalledWith(
      db,
      '/storage',
      expect.objectContaining({
        prKey: 'example/repo#12',
        repo: 'example/repo',
        worktreePath: input.worktreePath,
      }),
      expect.any(Function),
      undefined,
      expect.any(Function),
    );
    await expect(backfill.mock.results[0].value).resolves.toBeUndefined();
    expect(drainLaneCaptures).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledTimes(2);
    service.recordMerge(input);
    expect(backfill).toHaveBeenCalledTimes(2);
    await host.dispose();
  });

  it('skips unlinked, inconsistent, or conflicting merge identities', async () => {
    const { host, service, backfill } = outcomeHost();
    await service.run(input);
    service.recordMerge({ ...input, linked: false });
    service.recordMerge({ ...input, worktreePath: '/other' });
    service.recordMerge({ ...input, prNumber: 13 });
    service.recordMerge({
      ...input,
      prUrl: 'https://github.com/other/repo/pull/12',
    });
    expect(backfill).toHaveBeenCalledTimes(1);
    await host.dispose();
  });

  it('keeps the merge and cleanup result when outcome collection fails', async () => {
    const { host, service, backfill, log } = outcomeHost();
    backfill.mockRejectedValueOnce(new Error('offline'));
    await expect(service.run(input)).resolves.toMatchObject({ prNumber: 12 });
    expect(log.warn).toHaveBeenCalledWith(
      '[task-close-out] PR outcome enrichment unavailable',
      { reason: 'offline' },
    );
    await host.dispose();
  });

  it.each(['ENOENT', 'EACCES', 'file'])(
    'waits without charging a learning attempt for %s',
    async (condition) => {
      if (condition === 'file')
        statTask.mockResolvedValue(statSync(__filename));
      else
        statTask.mockRejectedValue(
          Object.assign(new Error(condition), { code: condition }),
        );
      const store = new Store();
      const defer = jest.spyOn(store, 'deferCloseOutStep');
      const start = jest.spyOn(store, 'startCloseOutStep');
      const harvestTask = jest.fn();
      const inspectTaskWorktree = jest.fn();
      const deleteBranch = jest.fn();
      const service = new TaskCloseOutService(
        store,
        { curateEndedSession: jest.fn() },
        { harvestTask },
        { inspectTaskWorktree, removeWorktree: jest.fn(), deleteBranch },
        logger(),
      );

      const run = await service.run(input);
      expect(statTask).toHaveBeenCalledWith(taskFolder);
      expect(defer).toHaveBeenCalledWith(
        run.runId,
        'learning',
        'awaiting-main-update',
      );
      expect(start).not.toHaveBeenCalledWith(run.runId, 'learning');
      expect(run.steps.find((step) => step.step === 'learning')).toMatchObject({
        state: 'pending',
        reason: 'awaiting-main-update',
        attempts: 0,
        waits: 1,
      });
      const gate = { state: 'refused', reason: 'learning-pending' };
      expect(run.steps.find((step) => step.step === 'worktree')).toMatchObject(
        gate,
      );
      const manual = await service.cleanupCompleted(run.runId, true);
      expect(
        manual?.steps.find((step) => step.step === 'worktree'),
      ).toMatchObject(gate);
      expect(
        manual?.steps.find((step) => step.step === 'branch'),
      ).toMatchObject({
        state: 'refused',
        reason: 'worktree-removal-pending',
      });
      expect(harvestTask).not.toHaveBeenCalled();
      expect(inspectTaskWorktree).not.toHaveBeenCalled();
      expect(deleteBranch).not.toHaveBeenCalled();
    },
  );

  // TASK_2026_2554: the step reported `ok` 46 times out of 46 while the store
  // held 12 grades in total. A harvest that records nothing is a skip with a
  // count, never a success.
  it.each([
    [
      'nothing recorded',
      { outcome: 'harvested', reconciled: 0, graded: 0 },
      {
        state: 'skipped',
        reason: 'no-grade-evidence',
        detail: 'graded=0 reconciled=0',
      },
    ],
    [
      'a port that reports no count',
      { outcome: 'harvested' },
      {
        state: 'skipped',
        reason: 'no-grade-evidence',
        detail: 'graded=0 reconciled=0',
      },
    ],
    [
      'a grade written',
      { outcome: 'harvested', reconciled: 0, graded: 3 },
      { state: 'ok', reason: null, detail: 'graded=3 reconciled=0' },
    ],
    [
      'only a reconcile',
      { outcome: 'harvested', reconciled: 5, graded: 0 },
      { state: 'ok', reason: null, detail: 'graded=0 reconciled=5' },
    ],
    // An earlier pass already graded this spec, so the marker matches and this
    // call writes nothing. Its zero counts mean "not written here", never "no
    // evidence": reporting a skip would be a NEW false zero, and `skipped` is
    // terminal, so the wrong row would stay.
    [
      'a spec an earlier pass already graded',
      { outcome: 'already-harvested', reconciled: 0, graded: 0 },
      {
        state: 'ok',
        reason: 'already-harvested',
        detail: 'graded=0 reconciled=0',
      },
    ],
  ])(
    'reports the learning step counts for %s',
    async (_name, harvest, expected) => {
      const store = new Store();
      const service = new TaskCloseOutService(
        store,
        { curateEndedSession: jest.fn() },
        { harvestTask: jest.fn().mockResolvedValue(harvest) },
        {
          inspectTaskWorktree: jest.fn(),
          removeWorktree: jest.fn(),
          deleteBranch: jest.fn(),
        },
        logger(),
      );

      const run = await service.run(input);

      expect(run.steps.find((step) => step.step === 'learning')).toMatchObject(
        expected,
      );
    },
  );

  it('skips worktree and branch as a clean no-op for an unlinked (evidence-only) run, never probing disk', async () => {
    const store = new Store();
    const harvestTask = jest
      .fn()
      .mockResolvedValue({ outcome: 'harvested', reconciled: 2, graded: 1 });
    const inspectTaskWorktree = jest.fn();
    const removeWorktree = jest.fn();
    const deleteBranch = jest.fn();
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      { harvestTask },
      { inspectTaskWorktree, removeWorktree, deleteBranch },
      logger(),
    );

    const run = await service.run({
      ...input,
      linked: false,
      autoRemoveMergedWorktreeAndBranch: true,
    });

    expect(run.steps.find((step) => step.step === 'worktree')).toMatchObject({
      state: 'skipped',
      reason: 'worktree-already-gone',
    });
    expect(run.steps.find((step) => step.step === 'branch')).toMatchObject({
      state: 'skipped',
      reason: 'worktree-already-gone',
    });
    expect(inspectTaskWorktree).not.toHaveBeenCalled();
    expect(removeWorktree).not.toHaveBeenCalled();
    expect(deleteBranch).not.toHaveBeenCalled();

    // A manual retry (the ptah_task_cleanup_completed path) must not re-probe either.
    const retried = await service.cleanupCompleted(run.runId, true);
    expect(retried?.steps.find((step) => step.step === 'worktree')?.state).toBe(
      'skipped',
    );
    expect(retried?.steps.find((step) => step.step === 'branch')?.state).toBe(
      'skipped',
    );
    expect(inspectTaskWorktree).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'bypasses the readiness backoff and respects cleanup opt-in %s',
    async (optedIn) => {
      const store = new Store();
      const harvestTask = jest
        .fn()
        .mockResolvedValue({ outcome: 'harvested', reconciled: 2, graded: 1 });
      const inspectTaskWorktree = jest
        .fn()
        .mockResolvedValue({ kind: 'already-removed' });
      const deleteBranch = jest.fn().mockResolvedValue({ kind: 'ok' });
      const service = new TaskCloseOutService(
        store,
        { curateEndedSession: jest.fn() },
        { harvestTask },
        { inspectTaskWorktree, removeWorktree: jest.fn(), deleteBranch },
        logger(),
      );
      statTask.mockRejectedValueOnce(new Error('ENOENT'));
      await service.run({ ...input, autoRemoveMergedWorktreeAndBranch: true });

      await service.run(input);
      expect(statTask).toHaveBeenCalledTimes(1);
      const resumed = await service.run({
        ...input,
        autoRemoveMergedWorktreeAndBranch: optedIn,
        bypassBackoff: true,
      });
      expect(harvestTask).toHaveBeenCalledWith(input.mainRoot, input.taskId);
      expect(
        resumed.steps.find((step) => step.step === 'learning')?.state,
      ).toBe('ok');
      expect(
        resumed.steps.find((step) => step.step === 'worktree')?.state,
      ).toBe(optedIn ? 'ok' : 'refused');
      if (!optedIn) {
        expect(
          resumed.steps.find((step) => step.step === 'worktree'),
        ).toMatchObject({
          reason: 'pending-user-approval',
          attempts: 2,
        });
        const next = await service.run(input);
        expect(next.steps).toEqual(resumed.steps);
      }
      expect(inspectTaskWorktree).toHaveBeenCalledTimes(Number(optedIn));
      expect(deleteBranch).toHaveBeenCalledTimes(Number(optedIn));
    },
  );

  it('leaves capped failures and opt-in refusals untouched on automatic resume', async () => {
    const store = new Store();
    const harvestTask = jest
      .fn()
      .mockResolvedValue({ outcome: 'not-completed' });
    const inspectTaskWorktree = jest.fn();
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      { harvestTask },
      {
        inspectTaskWorktree,
        removeWorktree: jest.fn(),
        deleteBranch: jest.fn(),
      },
      logger(),
    );
    for (let attempt = 0; attempt < 5; attempt++) {
      await service.run(input);
    }
    const [stored] = store.listIncompleteRuns(input.repoId);
    expect(stored.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          step: 'learning',
          state: 'failed',
          attempts: 5,
        }),
        expect.objectContaining({
          step: 'worktree',
          state: 'refused',
          reason: 'pending-user-approval',
          attempts: 2,
        }),
      ]),
    );
    const start = jest.spyOn(store, 'startCloseOutStep');

    await expect(service.run(input)).resolves.toEqual(stored);
    expect(start).not.toHaveBeenCalled();
    expect(inspectTaskWorktree).not.toHaveBeenCalled();
  });

  it('holds opted-in cleanup while failed learning can retry', async () => {
    const store = new Store();
    const harvestTask = jest
      .fn()
      .mockResolvedValueOnce({ outcome: 'harvest-failed' })
      .mockResolvedValueOnce({
        outcome: 'harvested',
        reconciled: 2,
        graded: 1,
      });
    const inspectTaskWorktree = jest
      .fn()
      .mockResolvedValue({ kind: 'already-removed' });
    const deleteBranch = jest.fn().mockResolvedValue({ kind: 'ok' });
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      { harvestTask },
      { inspectTaskWorktree, removeWorktree: jest.fn(), deleteBranch },
      logger(),
    );
    const request = { ...input, autoRemoveMergedWorktreeAndBranch: true };

    const failed = await service.run(request);
    expect(failed.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          step: 'learning',
          state: 'failed',
          reason: 'harvest-failed',
          attempts: 1,
        }),
        expect.objectContaining({
          step: 'worktree',
          state: 'refused',
          reason: 'learning-pending',
        }),
      ]),
    );
    expect(inspectTaskWorktree).not.toHaveBeenCalled();
    expect(deleteBranch).not.toHaveBeenCalled();

    const retried = await service.run(request);
    expect(retried.steps.find(({ step }) => step === 'learning')?.state).toBe(
      'ok',
    );
    expect(retried.steps.find(({ step }) => step === 'worktree')?.state).toBe(
      'ok',
    );
    expect(deleteBranch).toHaveBeenCalledTimes(1);
  });

  it.each(['pending', 'refused'] as const)(
    'holds manual cleanup when learning is %s',
    async (state) => {
      const store = new Store();
      const { record } = store.getOrCreateCloseOut(input);
      if (state === 'refused')
        store.finishCloseOutStep(record.runId, 'learning', state, 'fixture');
      const inspectTaskWorktree = jest.fn();
      const service = new TaskCloseOutService(
        store,
        { curateEndedSession: jest.fn() },
        { harvestTask: jest.fn() },
        {
          inspectTaskWorktree,
          removeWorktree: jest.fn(),
          deleteBranch: jest.fn(),
        },
        logger(),
      );

      const result = await service.cleanupCompleted(record.runId, true);
      expect(
        result?.steps.find(({ step }) => step === 'worktree'),
      ).toMatchObject({
        state: 'refused',
        reason: 'learning-pending',
      });
      expect(inspectTaskWorktree).not.toHaveBeenCalled();
    },
  );

  it('gates automatic and manual cleanup without deferring running learning', async () => {
    const store = new Store();
    const { record } = store.getOrCreateCloseOut(input);
    store.startCloseOutStep(record.runId, 'learning');
    const defer = jest.spyOn(store, 'deferCloseOutStep');
    const inspectTaskWorktree = jest.fn();
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      { harvestTask: jest.fn() },
      {
        inspectTaskWorktree,
        removeWorktree: jest.fn(),
        deleteBranch: jest.fn(),
      },
      logger(),
    );
    statTask.mockRejectedValueOnce(new Error('ENOENT'));

    const automatic = await service.run({
      ...input,
      autoRemoveMergedWorktreeAndBranch: true,
    });
    const manual = await service.cleanupCompleted(record.runId, true);
    for (const run of [automatic, manual]) {
      expect(run?.steps.find((step) => step.step === 'learning')).toMatchObject(
        {
          state: 'running',
          attempts: 1,
          waits: 0,
        },
      );
      expect(run?.steps.find((step) => step.step === 'worktree')?.reason).toBe(
        'learning-pending',
      );
    }
    expect(defer).not.toHaveBeenCalled();
    expect(inspectTaskWorktree).not.toHaveBeenCalled();
  });

  it('keeps a timer retry eligible after an early scan still finds no folder', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(0);
    try {
      const store = new Store();
      const harvestTask = jest
        .fn()
        .mockResolvedValue({ outcome: 'harvested', reconciled: 2, graded: 1 });
      const service = new TaskCloseOutService(
        store,
        { curateEndedSession: jest.fn() },
        { harvestTask },
        {
          inspectTaskWorktree: jest.fn(),
          removeWorktree: jest.fn(),
          deleteBranch: jest.fn(),
        },
        logger(),
      );
      statTask
        .mockRejectedValueOnce(new Error('ENOENT'))
        .mockRejectedValueOnce(new Error('ENOENT'));

      await service.run(input);
      now.mockReturnValue(60_000);
      const scan = await service.run({ ...input, bypassBackoff: true });
      expect(scan.steps.find((step) => step.step === 'learning')).toMatchObject(
        {
          state: 'pending',
          attempts: 0,
          waits: 2,
        },
      );
      now.mockReturnValue(300_000);
      const poll = await service.run(input);
      expect(poll.steps.find((step) => step.step === 'learning')).toMatchObject(
        {
          state: 'ok',
          attempts: 1,
          waits: 2,
        },
      );
    } finally {
      now.mockRestore();
    }
  });

  it.each(['ok', 'skipped'] as const)(
    'leaves %s learning untouched',
    async (state) => {
      const store = new Store();
      const { record } = store.getOrCreateCloseOut(input);
      store.startCloseOutStep(record.runId, 'learning');
      store.finishCloseOutStep(record.runId, 'learning', state, null);
      const harvestTask = jest.fn();
      const service = new TaskCloseOutService(
        store,
        { curateEndedSession: jest.fn() },
        { harvestTask },
        {
          inspectTaskWorktree: jest.fn(),
          removeWorktree: jest.fn(),
          deleteBranch: jest.fn(),
        },
        logger(),
      );

      service.start(input, true);
      const run = await service.run(input);
      expect(run.steps.find((step) => step.step === 'learning')).toMatchObject({
        state,
        attempts: 1,
        waits: 0,
      });
      expect(statTask).not.toHaveBeenCalled();
      expect(harvestTask).not.toHaveBeenCalled();
    },
  );

  it('waits when an older stored run has no main root', async () => {
    const store = new Store();
    store.getOrCreateCloseOut(input);
    const getCloseOut = store.getCloseOut.bind(store);
    jest.spyOn(store, 'getCloseOut').mockImplementation(() => {
      const record = getCloseOut();
      return record && Object.assign({}, record, { mainRoot: null });
    });
    const harvestTask = jest.fn();
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      { harvestTask },
      {
        inspectTaskWorktree: jest.fn(),
        removeWorktree: jest.fn(),
        deleteBranch: jest.fn(),
      },
      logger(),
    );

    const run = await service.run(input);
    expect(run.steps.find((step) => step.step === 'learning')).toMatchObject({
      state: 'pending',
      reason: 'awaiting-main-update',
      attempts: 0,
    });
    expect(statTask).not.toHaveBeenCalled();
    expect(harvestTask).not.toHaveBeenCalled();
  });

  it('refuses conflicting observations, logs their fields once and joins active stored work', async () => {
    const store = new Store();
    store.getOrCreateCloseOut(input);
    const log = logger();
    const harvestTask = jest
      .fn()
      .mockResolvedValue({ outcome: 'harvested', reconciled: 2, graded: 1 });
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      { harvestTask },
      {
        inspectTaskWorktree: jest.fn(),
        removeWorktree: jest.fn(),
        deleteBranch: jest.fn(),
      },
      log,
    );
    const conflicting = {
      ...input,
      mainRoot: '/other',
      prUrl: 'https://example.com/pull/12',
    };
    expect(service.start(conflicting)).toMatchObject({
      kind: 'conflict',
      fields: ['prUrl', 'mainRoot'],
    });
    await expect(service.run(conflicting)).resolves.toMatchObject({
      mainRoot: input.mainRoot,
    });
    expect(harvestTask).not.toHaveBeenCalled();
    expect(statTask).not.toHaveBeenCalled();
    const active = service.run(input);
    const joined = service.run(conflicting);
    expect(await joined).toEqual(await active);
    expect(harvestTask).toHaveBeenCalledTimes(1);
    expect(harvestTask).toHaveBeenCalledWith(input.mainRoot, input.taskId);
    expect(statTask).toHaveBeenCalledTimes(1);
    expect(statTask).toHaveBeenCalledWith(taskFolder);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(
      '[task-close-out] identity conflict for TASK_2026_001 PR #12 (prUrl, mainRoot)',
    );
  });

  it('validates task IDs and propagates storage errors', async () => {
    const store = new Store();
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      {
        harvestTask: jest.fn().mockResolvedValue({
          outcome: 'harvested',
          reconciled: 2,
          graded: 1,
        }),
      },
      {
        inspectTaskWorktree: jest.fn(),
        removeWorktree: jest.fn(),
        deleteBranch: jest.fn(),
      },
      logger(),
    );
    for (const taskId of [
      '',
      '.',
      '..',
      'TASK_2026_001/../../escape',
      'TASK_2026_001\\escape',
    ]) {
      expect(() => service.start({ ...input, taskId })).toThrow();
    }
    expect(statTask).not.toHaveBeenCalled();
    expect(
      service.start({ ...input, taskId: 'TASK_2026_AGENT_BUDGET' }),
    ).toMatchObject({
      kind: 'run',
      record: { taskId: 'TASK_2026_AGENT_BUDGET' },
    });
    await expect(
      service.run({ ...input, taskId: 'TASK_2026_AGENT_BUDGET' }),
    ).resolves.toMatchObject({ taskId: 'TASK_2026_AGENT_BUDGET' });
    jest.spyOn(store, 'getOrCreateCloseOut').mockImplementation(() => {
      throw new Error('storage failed');
    });
    expect(() => service.start(input)).toThrow('storage failed');
  });
  it('retries not-completed learning on a later automatic run', async () => {
    const store = new Store();
    const harvest = {
      harvestTask: jest
        .fn()
        .mockResolvedValueOnce({ outcome: 'not-completed' })
        .mockResolvedValue({ outcome: 'harvested', reconciled: 2, graded: 1 }),
    };
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      harvest,
      {
        inspectTaskWorktree: jest.fn(),
        removeWorktree: jest.fn(),
        deleteBranch: jest.fn(),
      },
      logger(),
    );
    const first = await service.run(input);
    expect(first.steps.find((step) => step.step === 'learning')).toMatchObject({
      state: 'failed',
      reason: 'task-not-completed',
    });
    const second = await service.run(input);
    expect(second.steps.find((step) => step.step === 'learning')?.state).toBe(
      'ok',
    );
    expect(harvest.harvestTask).toHaveBeenCalledTimes(2);
  });

  it('accepts a stored worktree path with a trailing separator', async () => {
    const store = new Store();
    const cleanup: GitCleanupPort = {
      inspectTaskWorktree: jest.fn().mockResolvedValue({
        kind: 'ok',
        value: {
          canonicalPath: '/repo/task',
          branch: 'task',
          clean: true,
          branchMergedIntoMain: true,
        },
      }),
      removeWorktree: jest
        .fn()
        .mockResolvedValue({ kind: 'ok', value: undefined }),
      deleteBranch: jest
        .fn()
        .mockResolvedValue({ kind: 'ok', value: undefined }),
    };
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      {
        harvestTask: jest.fn().mockResolvedValue({
          outcome: 'harvested',
          reconciled: 2,
          graded: 1,
        }),
      },
      cleanup,
      logger(),
    );
    const run = await service.run({
      ...input,
      worktreePath: '/repo/task/',
      autoRemoveMergedWorktreeAndBranch: true,
    });
    expect(run.steps.find((step) => step.step === 'worktree')?.state).toBe(
      'ok',
    );
    expect(cleanup.removeWorktree).toHaveBeenCalledTimes(1);
  });
  it('joins a run, retains completed learning, and retries only cleanup after opt-in', async () => {
    const store = new Store();
    const curation = { curateEndedSession: jest.fn() } as CurationPort;
    const harvest = {
      harvestTask: jest
        .fn()
        .mockResolvedValue({ outcome: 'harvested', reconciled: 1, graded: 1 }),
    } as HarvestPort;
    const inspection = {
      canonicalPath: '/repo/task',
      branch: 'task',
      clean: true,
      branchMergedIntoMain: true,
    };
    const cleanup: GitCleanupPort = {
      inspectTaskWorktree: jest
        .fn()
        .mockResolvedValue({ kind: 'ok', value: inspection }),
      removeWorktree: jest
        .fn()
        .mockResolvedValue({ kind: 'ok', value: undefined }),
      deleteBranch: jest
        .fn()
        .mockResolvedValue({ kind: 'ok', value: undefined }),
    };
    const service = new TaskCloseOutService(
      store,
      curation,
      harvest,
      cleanup,
      logger(),
    );
    const pending = await service.run(input);
    expect(
      pending.steps.find((step) => step.step === 'worktree'),
    ).toMatchObject({
      state: 'refused',
      reason: 'pending-user-approval',
    });
    expect(cleanup.removeWorktree).not.toHaveBeenCalled();
    const done = await service.run({
      ...input,
      worktreePath: '/drifted',
      branch: 'drifted',
      autoRemoveMergedWorktreeAndBranch: true,
    });
    expect(done.runId).toBe(pending.runId);
    expect(done.steps.map((step) => step.state)).toEqual([
      'skipped',
      'ok',
      'ok',
      'ok',
    ]);
    expect(harvest.harvestTask).toHaveBeenCalledTimes(1);
    expect(cleanup.inspectTaskWorktree).toHaveBeenCalledTimes(2);
    expect(cleanup.inspectTaskWorktree).toHaveBeenCalledWith(
      input.mainRoot,
      input.worktreePath,
      input.branch,
    );
    expect(cleanup.deleteBranch).toHaveBeenCalledWith(
      input.mainRoot,
      input.branch,
    );
  });

  it('does not delete a branch after worktree refusal', async () => {
    const store = new Store();
    const cleanup: GitCleanupPort = {
      inspectTaskWorktree: jest.fn().mockResolvedValue({
        kind: 'ok',
        value: {
          canonicalPath: '/repo/task',
          branch: 'task',
          clean: false,
          branchMergedIntoMain: true,
        },
      }),
      removeWorktree: jest.fn(),
      deleteBranch: jest.fn(),
    };
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      {
        harvestTask: jest
          .fn()
          .mockResolvedValue({ outcome: 'already-harvested', reconciled: 0 }),
      },
      cleanup,
      logger(),
    );
    const run = await service.run({
      ...input,
      autoRemoveMergedWorktreeAndBranch: true,
    });
    expect(run.steps.find((step) => step.step === 'worktree')?.state).toBe(
      'refused',
    );
    expect(cleanup.removeWorktree).not.toHaveBeenCalled();
    expect(cleanup.deleteBranch).not.toHaveBeenCalled();
  });

  it('serializes concurrent manual cleanup and start', async () => {
    const store = new Store();
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const cleanup: GitCleanupPort = {
      inspectTaskWorktree: jest.fn().mockResolvedValue({
        kind: 'ok',
        value: {
          canonicalPath: '/repo/task',
          branch: 'task',
          clean: true,
          branchMergedIntoMain: true,
        },
      }),
      removeWorktree: jest.fn().mockImplementation(async () => {
        await held;
        return { kind: 'ok', value: undefined };
      }),
      deleteBranch: jest
        .fn()
        .mockResolvedValue({ kind: 'ok', value: undefined }),
    };
    const harvest = {
      harvestTask: jest
        .fn()
        .mockResolvedValue({ outcome: 'harvested', reconciled: 1, graded: 1 }),
    } as HarvestPort;
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      harvest,
      cleanup,
      logger(),
    );
    const first = await service.run(input);
    const a = service.cleanupCompleted(first.runId, true);
    const b = service.cleanupCompleted(first.runId, true);
    service.start({ ...input, autoRemoveMergedWorktreeAndBranch: true });
    await Promise.resolve();
    expect(harvest.harvestTask).toHaveBeenCalledTimes(1);
    release?.();
    await Promise.all([a, b]);
    expect(cleanup.removeWorktree).toHaveBeenCalledTimes(1);
  });

  it('refuses removal when the second inspection finds a dirty worktree', async () => {
    const store = new Store();
    const cleanup: GitCleanupPort = {
      inspectTaskWorktree: jest
        .fn()
        .mockResolvedValueOnce({
          kind: 'ok',
          value: {
            canonicalPath: '/repo/task',
            branch: 'task',
            clean: true,
            branchMergedIntoMain: true,
          },
        })
        .mockResolvedValueOnce({
          kind: 'ok',
          value: {
            canonicalPath: '/repo/task',
            branch: 'task',
            clean: false,
            branchMergedIntoMain: true,
          },
        }),
      removeWorktree: jest.fn(),
      deleteBranch: jest.fn(),
    };
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      {
        harvestTask: jest.fn().mockResolvedValue({
          outcome: 'harvested',
          reconciled: 2,
          graded: 1,
        }),
      },
      cleanup,
      logger(),
    );
    const result = await service.run({
      ...input,
      autoRemoveMergedWorktreeAndBranch: true,
    });
    expect(result.steps.find((step) => step.step === 'worktree')?.state).toBe(
      'refused',
    );
    expect(cleanup.removeWorktree).not.toHaveBeenCalled();
  });

  it('journals a failed removal after unlink and deletes the branch only after a safe manual retry', async () => {
    const store = new Store();
    const harvest = {
      harvestTask: jest
        .fn()
        .mockResolvedValue({ outcome: 'harvested', reconciled: 2, graded: 1 }),
    };
    const reason = 'Dependency link removed, but Git worktree removal failed';
    const cleanup: GitCleanupPort = {
      inspectTaskWorktree: jest.fn().mockResolvedValue({
        kind: 'ok',
        value: {
          canonicalPath: '/repo/task',
          branch: 'task',
          clean: true,
          branchMergedIntoMain: true,
        },
      }),
      removeWorktree: jest
        .fn()
        .mockResolvedValueOnce({ kind: 'failed', reason })
        .mockResolvedValueOnce({ kind: 'ok', value: undefined }),
      deleteBranch: jest
        .fn()
        .mockResolvedValue({ kind: 'ok', value: undefined }),
    };
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      harvest,
      cleanup,
      logger(),
    );
    const first = await service.run({
      ...input,
      autoRemoveMergedWorktreeAndBranch: true,
    });
    expect(first.steps.find((step) => step.step === 'worktree')).toMatchObject({
      state: 'failed',
      reason: 'git-failed',
    });
    expect(cleanup.deleteBranch).not.toHaveBeenCalled();

    const retry = await service.cleanupCompleted(first.runId, true);
    expect(retry?.steps.find((step) => step.step === 'worktree')?.state).toBe(
      'ok',
    );
    expect(retry?.steps.find((step) => step.step === 'branch')?.state).toBe(
      'ok',
    );
    expect(cleanup.removeWorktree).toHaveBeenCalledTimes(2);
    expect(cleanup.deleteBranch).toHaveBeenCalledTimes(1);
    expect(harvest.harvestTask).toHaveBeenCalledTimes(1);
  });

  it('continues branch cleanup when the worktree was already removed', async () => {
    const store = new Store();
    const cleanup: GitCleanupPort = {
      inspectTaskWorktree: jest.fn().mockResolvedValue({
        kind: 'already-removed',
        reason: 'already-removed',
      }),
      removeWorktree: jest.fn(),
      deleteBranch: jest
        .fn()
        .mockResolvedValue({ kind: 'ok', value: undefined }),
    };
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      {
        harvestTask: jest.fn().mockResolvedValue({
          outcome: 'harvested',
          reconciled: 2,
          graded: 1,
        }),
      },
      cleanup,
      logger(),
    );
    const result = await service.run({
      ...input,
      autoRemoveMergedWorktreeAndBranch: true,
    });
    expect(result.steps.find((step) => step.step === 'worktree')?.reason).toBe(
      'already-removed',
    );
    expect(cleanup.deleteBranch).toHaveBeenCalledTimes(1);
  });

  it('does not repeat unchanged refusals and caps automatic failures', async () => {
    const store = new Store();
    const cleanup: GitCleanupPort = {
      inspectTaskWorktree: jest
        .fn()
        .mockResolvedValue({ kind: 'refused', reason: 'dirty' }),
      removeWorktree: jest.fn(),
      deleteBranch: jest.fn(),
    };
    const harvest = {
      harvestTask: jest.fn().mockResolvedValue({ outcome: 'failed' }),
    } as HarvestPort;
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      harvest,
      cleanup,
      logger(),
    );
    for (let i = 0; i < 8; i++)
      await service.run({ ...input, autoRemoveMergedWorktreeAndBranch: true });
    expect(cleanup.inspectTaskWorktree).toHaveBeenCalledTimes(1);
    expect(harvest.harvestTask).toHaveBeenCalledTimes(5);
    await service.run({ ...input, bypassBackoff: true });
    expect(statTask).toHaveBeenCalledTimes(5);
    service.start({ ...input, autoRemoveMergedWorktreeAndBranch: true }, true);
    await service.run(input);
    expect(harvest.harvestTask).toHaveBeenCalledTimes(6);
    expect(cleanup.inspectTaskWorktree).toHaveBeenCalledTimes(2);
  });

  it('curates all sessions and aggregates failures after gated results', async () => {
    const store = new Store();
    const curation = {
      curateEndedSession: jest
        .fn()
        .mockResolvedValueOnce({ kind: 'gated', gate: 'disabled' })
        .mockResolvedValueOnce({ kind: 'failed' }),
    } as CurationPort;
    const service = new TaskCloseOutService(
      store,
      curation,
      {
        harvestTask: jest.fn().mockResolvedValue({
          outcome: 'harvested',
          reconciled: 2,
          graded: 1,
        }),
      },
      {
        inspectTaskWorktree: jest.fn(),
        removeWorktree: jest.fn(),
        deleteBranch: jest.fn(),
      },
      logger(),
    );
    const result = await service.run({ ...input, sessionIds: ['s1', 's2'] });
    expect(curation.curateEndedSession).toHaveBeenCalledTimes(2);
    expect(result.steps.find((step) => step.step === 'memory')?.state).toBe(
      'failed',
    );
  });

  it('notifies the index once when a close-out identity is first stored', async () => {
    const store = new Store();
    const index = { notifyStatusOverlayChanged: jest.fn() };
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      {
        harvestTask: jest.fn().mockResolvedValue({
          outcome: 'harvested',
          reconciled: 2,
          graded: 1,
        }),
      },
      {
        inspectTaskWorktree: jest.fn(),
        removeWorktree: jest.fn(),
        deleteBranch: jest.fn(),
      },
      logger(),
      index,
    );
    service.start(input);
    service.start(input);
    expect(index.notifyStatusOverlayChanged).toHaveBeenCalledTimes(1);
    expect(index.notifyStatusOverlayChanged).toHaveBeenCalledWith('/repo', [
      'TASK_2026_001',
    ]);
    await service.run(input);
  });

  it('closes linked child sessions when autoCloseSessions is enabled and reports closed and skipped in run status', async () => {
    const store = new Store();
    const sessionCloser: SessionClosePort = {
      matchForTask: jest.fn().mockReturnValue(['child-2', 'child-3']),
      closeForTask: jest.fn().mockResolvedValue({
        closed: ['child-1', 'child-2'],
        deferred: ['child-2'],
        skipped: [{ sessionId: 'child-3', reason: 'live-turn' }],
      }),
    };
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      {
        harvestTask: jest.fn().mockResolvedValue({
          outcome: 'harvested',
          reconciled: 2,
          graded: 1,
        }),
      },
      {
        inspectTaskWorktree: jest.fn(),
        removeWorktree: jest.fn(),
        deleteBranch: jest.fn(),
      },
      logger(),
      undefined,
      sessionCloser,
    );
    const run = await service.run({
      ...input,
      sessionIds: ['child-1'],
      autoCloseSessions: true,
    });
    expect(sessionCloser.closeForTask).toHaveBeenCalledWith({
      taskId: input.taskId,
      branch: '',
      mainRoot: input.mainRoot,
      sessionIds: ['child-1', 'child-2', 'child-3'],
    });
    const expectedSessions = {
      state: 'succeeded',
      reason: null,
      closed: ['child-1', 'child-2'],
      deferred: ['child-2'],
      skipped: [{ sessionId: 'child-3', reason: 'live-turn' }],
    };
    expect(run.sessions).toEqual(expectedSessions);
    expect(service.status(run.runId)?.sessions).toEqual(expectedSessions);
    await service.run({ ...input, autoCloseSessions: false });
    expect(sessionCloser.closeForTask).toHaveBeenCalledTimes(1);
    expect(service.status(run.runId)?.sessions).toEqual(expectedSessions);
    const close = jest.mocked(sessionCloser.closeForTask);
    close.mockResolvedValueOnce({ closed: [], deferred: [], skipped: [] });
    const retry = await service.run({ ...input, autoCloseSessions: true });
    expect(close).toHaveBeenLastCalledWith(
      expect.objectContaining({
        branch: '',
        sessionIds: expect.arrayContaining(['child-3']),
      }),
    );
    expect(retry.sessions).toEqual(expectedSessions);
    close.mockResolvedValueOnce({
      closed: ['child-3'],
      deferred: [],
      skipped: [],
    });
    const finished = await service.run({ ...input, autoCloseSessions: true });
    expect(finished.sessions).toEqual({
      ...expectedSessions,
      closed: ['child-1', 'child-2', 'child-3'],
      skipped: [],
    });
  });

  it('does not auto-close child sessions when autoCloseSessions is false or omitted', async () => {
    const store = new Store();
    const sessionCloser: SessionClosePort = {
      matchForTask: jest.fn(),
      closeForTask: jest.fn(),
    };
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      {
        harvestTask: jest.fn().mockResolvedValue({
          outcome: 'harvested',
          reconciled: 2,
          graded: 1,
        }),
      },
      {
        inspectTaskWorktree: jest.fn(),
        removeWorktree: jest.fn(),
        deleteBranch: jest.fn(),
      },
      logger(),
      undefined,
      sessionCloser,
    );
    const run = await service.run(input);
    expect(sessionCloser.closeForTask).not.toHaveBeenCalled();
    expect(run.sessions).toBeUndefined();
  });

  it('records no-linked-children when autoCloseSessions is enabled and no children match', async () => {
    const store = new Store();
    const sessionCloser: SessionClosePort = {
      matchForTask: jest.fn().mockReturnValue([]),
      closeForTask: jest
        .fn()
        .mockResolvedValue({ closed: [], deferred: [], skipped: [] }),
    };
    const service = new TaskCloseOutService(
      store,
      { curateEndedSession: jest.fn() },
      {
        harvestTask: jest.fn().mockResolvedValue({
          outcome: 'harvested',
          reconciled: 2,
          graded: 1,
        }),
      },
      {
        inspectTaskWorktree: jest.fn(),
        removeWorktree: jest.fn(),
        deleteBranch: jest.fn(),
      },
      logger(),
      undefined,
      sessionCloser,
    );
    const run = await service.run({ ...input, autoCloseSessions: true });
    expect(run.sessions).toEqual({
      state: 'skipped',
      reason: 'no-linked-children',
      closed: [],
      deferred: [],
      skipped: [],
    });
  });

  it('records session-close-failed without blocking cleanup when SessionClosePort throws', async () => {
    const store = new Store();
    const sessionCloser: SessionClosePort = {
      matchForTask: jest
        .fn()
        .mockReturnValueOnce(['original-child'])
        .mockReturnValue(['reused-branch-child']),
      closeForTask: jest
        .fn()
        .mockRejectedValueOnce(new Error('closer crashed'))
        .mockResolvedValue({
          closed: ['original-child'],
          skipped: [],
          deferred: [],
        }),
    };
    const log = logger();
    const createService = () =>
      new TaskCloseOutService(
        store,
        { curateEndedSession: jest.fn() },
        {
          harvestTask: jest.fn().mockResolvedValue({
            outcome: 'harvested',
            reconciled: 2,
            graded: 1,
          }),
        },
        {
          inspectTaskWorktree: jest.fn(),
          removeWorktree: jest.fn(),
          deleteBranch: jest.fn(),
        },
        log,
        undefined,
        sessionCloser,
      );
    const run = await createService().run({
      ...input,
      autoCloseSessions: true,
    });
    expect(run.sessions).toEqual({
      state: 'failed',
      reason: 'session-close-failed',
      closed: [],
      deferred: [],
      skipped: [],
    });
    expect(log.error).toHaveBeenCalledWith(
      '[task-close-out] session close failed',
      expect.any(Error),
    );
    expect(run.steps.find((step) => step.step === 'worktree')?.state).toBe(
      'refused',
    );
    const retry = await createService().run({
      ...input,
      autoCloseSessions: true,
    });
    expect(sessionCloser.matchForTask).toHaveBeenCalledTimes(1);
    expect(sessionCloser.closeForTask).toHaveBeenLastCalledWith({
      taskId: input.taskId,
      mainRoot: input.mainRoot,
      branch: '',
      sessionIds: ['original-child'],
    });
    expect(retry.sessions?.closed).toEqual(['original-child']);
  });

  describe('memory step outcomes', () => {
    const ran = {
      kind: 'ran',
      counts: { extracted: 1, merged: 0, created: 1 },
      transcript: 'read',
    };
    const stalled = {
      kind: 'stalled',
      reason: 'curator-queue-wait-timeout',
      transcript: 'not-read',
    };

    function memoryHost(curate: jest.Mock) {
      const log = logger();
      const store = new Store();
      const service = new TaskCloseOutService(
        store,
        { curateEndedSession: curate } as CurationPort,
        {
          harvestTask: jest.fn().mockResolvedValue({
            outcome: 'harvested',
            reconciled: 2,
            graded: 1,
          }),
        },
        {
          inspectTaskWorktree: jest.fn(),
          removeWorktree: jest.fn(),
          deleteBranch: jest.fn(),
        },
        log,
      );
      return { log, store, service };
    }
    const memoryOf = (run: CloseOutRunRecord) =>
      run.steps.find((step) => step.step === 'memory');

    it('records counts and done sessions when every session succeeds', async () => {
      const { log, service } = memoryHost(jest.fn().mockResolvedValue(ran));
      const run = await service.run({ ...input, sessionIds: ['s1', 's2'] });
      expect(memoryOf(run)).toMatchObject({ state: 'ok', reason: null });
      expect(memoryOf(run)?.detail).toBe(
        `total=2 ran=2 gated=0 stalled=0 failed=0 threw=0 carried=0 done=${sessionRef('s1')},${sessionRef('s2')}`,
      );
      expect(log.warn).not.toHaveBeenCalled();
    });

    it('marks the step partial, logs the failed session and still curates the rest', async () => {
      const curate = jest
        .fn()
        .mockResolvedValueOnce(ran)
        .mockResolvedValueOnce(stalled)
        .mockResolvedValueOnce(ran);
      const { log, service } = memoryHost(curate);
      const run = await service.run({
        ...input,
        sessionIds: ['s1', 's2', 's3'],
      });
      expect(curate).toHaveBeenCalledTimes(3);
      expect(memoryOf(run)).toMatchObject({
        state: 'failed',
        reason: 'curation-partial',
      });
      expect(memoryOf(run)?.detail).toBe(
        `total=3 ran=2 gated=0 stalled=1 failed=0 threw=0 carried=0 done=${sessionRef('s1')},${sessionRef('s3')}` +
          ` todo=${sessionRef('s2')}` +
          ` | stalled:${sessionRef('s2')}:curator-queue-wait-timeout`,
      );
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledWith(
        '[task-close-out] memory curation did not succeed',
        {
          runId: run.runId,
          taskId: input.taskId,
          sessionId: 's2',
          sessionRef: sessionRef('s2'),
          kind: 'stalled',
          code: 'curator-queue-wait-timeout',
          error: null,
        },
      );
    });

    it('reports curation-failed when no session succeeds, with a code per result kind', async () => {
      const curate = jest
        .fn()
        .mockResolvedValueOnce({ ...stalled, reason: null })
        .mockResolvedValueOnce({
          kind: 'failed',
          reason: null,
          observations: 'kept',
          transcript: 'read-failed',
        })
        .mockResolvedValueOnce({ kind: 'threw', stage: 'unexpected' });
      const { log, service } = memoryHost(curate);
      const run = await service.run({
        ...input,
        sessionIds: ['s1', 's2', 's3'],
      });
      expect(memoryOf(run)).toMatchObject({
        state: 'failed',
        reason: 'curation-failed',
      });
      expect(memoryOf(run)?.detail).toBe(
        `total=3 ran=0 gated=0 stalled=1 failed=1 threw=1 carried=0 done=` +
          ` todo=${sessionRef('s1')},${sessionRef('s2')},${sessionRef('s3')}` +
          ` | stalled:${sessionRef('s1')}:no-reason` +
          ` | failed:${sessionRef('s2')}:no-reason+kept+transcript-read-failed` +
          ` | threw:${sessionRef('s3')}:unexpected`,
      );
      expect(log.warn).toHaveBeenCalledTimes(3);
    });

    it('turns an exception into a threw outcome without stopping the other sessions', async () => {
      const text = [
        'cannot read /home/someone/.ptah/db.sqlite for someone@example.com',
        ['token', 'abc123def456'].join('='),
        ['ghp', 'abcdefghijklmnopqrstuvwxyz0123'].join('_'),
      ].join(' ');
      const curate = jest
        .fn()
        .mockRejectedValueOnce(
          Object.assign(new TypeError(text, { cause: new RangeError(text) }), {
            code: 'ERR_SAMPLE',
          }),
        )
        .mockResolvedValueOnce(ran);
      const { log, service } = memoryHost(curate);
      const run = await service.run({ ...input, sessionIds: ['s1', 's2'] });
      expect(curate).toHaveBeenCalledTimes(2);
      expect(memoryOf(run)).toMatchObject({
        state: 'failed',
        reason: 'curation-partial',
      });
      const detail = memoryOf(run)?.detail ?? '';
      const [, issue] = detail.split(' | ');
      expect(issue).toBe(
        `threw:${sessionRef('s1')}:port-rejected:TypeError/ERR_SAMPLE<-RangeError`,
      );
      expect(
        JSON.stringify([detail, jest.mocked(log.warn).mock.calls]),
      ).not.toMatch(/someone|abc123|ghp_|\.ptah|cannot read/);
      expect(log.warn).toHaveBeenCalledWith(
        '[task-close-out] memory curation did not succeed',
        expect.objectContaining({
          sessionId: 's1',
          kind: 'threw',
          code: 'port-rejected',
          error: 'TypeError/ERR_SAMPLE<-RangeError',
        }),
      );
    });

    it('treats a malformed port result as threw, never as success', async () => {
      const { service } = memoryHost(jest.fn().mockResolvedValue(undefined));
      const run = await service.run({ ...input, sessionIds: ['s1'] });
      expect(memoryOf(run)).toMatchObject({
        state: 'failed',
        reason: 'curation-failed',
      });
      expect(memoryOf(run)?.detail).toContain(
        `threw:${sessionRef('s1')}:invalid-result`,
      );
    });

    it('skips the step when every session is gated and stays ok when a gated session sits beside a ran one', async () => {
      const gated = { kind: 'gated', gate: 'hourly-limit' };
      const all = memoryHost(jest.fn().mockResolvedValue(gated));
      const skipped = await all.service.run({
        ...input,
        sessionIds: ['s1', 's2'],
      });
      expect(memoryOf(skipped)).toMatchObject({
        state: 'skipped',
        reason: 'all-sessions-gated',
        detail:
          'total=2 ran=0 gated=2 stalled=0 failed=0 threw=0 carried=0 done=',
      });
      expect(all.log.warn).not.toHaveBeenCalled();

      const mixed = memoryHost(
        jest.fn().mockResolvedValueOnce(gated).mockResolvedValueOnce(ran),
      );
      const ok = await mixed.service.run({
        ...input,
        sessionIds: ['s1', 's2'],
      });
      expect(memoryOf(ok)).toMatchObject({ state: 'ok', reason: null });
      expect(memoryOf(ok)?.detail).toContain('ran=1 gated=1');
    });

    it('limits the listed issues but keeps the counts complete', async () => {
      const ids = Array.from({ length: 9 }, (_, i) => `s${i}`);
      const { service } = memoryHost(jest.fn().mockResolvedValue(stalled));
      const run = await service.run({ ...input, sessionIds: ids });
      const parts = (memoryOf(run)?.detail ?? '').split(' | ');
      expect(parts[0]).toContain('total=9 ran=0 gated=0 stalled=9');
      expect(parts).toHaveLength(1 + 6 + 1);
      expect(parts.at(-1)).toBe('+3 more');
    });

    it('retries only the sessions that did not succeed', async () => {
      const curate = jest
        .fn()
        .mockResolvedValueOnce(ran)
        .mockResolvedValueOnce(stalled)
        .mockResolvedValueOnce(ran);
      const { service } = memoryHost(curate);
      const first = await service.run({ ...input, sessionIds: ['s1', 's2'] });
      expect(memoryOf(first)).toMatchObject({
        state: 'failed',
        attempts: 1,
      });
      const retry = await service.run({ ...input, sessionIds: ['s1', 's2'] });
      expect(curate).toHaveBeenCalledTimes(3);
      expect(curate.mock.calls.map(([id]) => id)).toEqual(['s1', 's2', 's2']);
      expect(memoryOf(retry)).toMatchObject({
        state: 'ok',
        reason: null,
        attempts: 2,
      });
      expect(memoryOf(retry)?.detail).toBe(
        `total=2 ran=2 gated=0 stalled=0 failed=0 threw=0 carried=1 done=${sessionRef('s1')},${sessionRef('s2')}`,
      );
    });

    it('keeps the sessions of an earlier attempt that a later attempt leaves out', async () => {
      const curate = jest
        .fn()
        .mockResolvedValueOnce(ran)
        .mockResolvedValueOnce(stalled)
        .mockResolvedValueOnce(stalled)
        .mockResolvedValueOnce(ran);
      const { service } = memoryHost(curate);
      await service.run({ ...input, sessionIds: ['s1', 's2'] });
      await service.run({ ...input, sessionIds: ['s2'] });
      const last = await service.run({ ...input, sessionIds: ['s1', 's2'] });
      expect(curate.mock.calls.map(([id]) => id)).toEqual([
        's1',
        's2',
        's2',
        's2',
      ]);
      expect(memoryOf(last)).toMatchObject({ state: 'ok', reason: null });
    });

    it('keeps the outcomes when the warning log throws', async () => {
      const curate = jest
        .fn()
        .mockResolvedValueOnce(ran)
        .mockResolvedValueOnce(stalled)
        .mockResolvedValueOnce(ran);
      const { log, service } = memoryHost(curate);
      jest.mocked(log.warn).mockImplementation(() => {
        throw new Error('log sink failed');
      });
      const run = await service.run({
        ...input,
        sessionIds: ['s1', 's2', 's3'],
      });
      expect(curate).toHaveBeenCalledTimes(3);
      expect(memoryOf(run)).toMatchObject({
        state: 'failed',
        reason: 'curation-partial',
      });
      expect(memoryOf(run)?.detail).toContain(
        `done=${sessionRef('s1')},${sessionRef('s3')}`,
      );
    });

    it('does not leave the step running when the error log throws', async () => {
      const { log, store, service } = memoryHost(
        jest.fn().mockResolvedValue(ran),
      );
      jest.mocked(log.error).mockImplementation(() => {
        throw new Error('log sink failed');
      });
      const real = store.getCloseOut.bind(store);
      let armed = true;
      jest.spyOn(store, 'getCloseOut').mockImplementation(() => {
        if (armed && new Error().stack?.includes('storedMemoryDetail')) {
          armed = false;
          throw new Error('store read failed');
        }
        return real();
      });
      const run = await service.run({ ...input, sessionIds: ['s1'] });
      expect(memoryOf(run)).toMatchObject({
        state: 'failed',
        reason: 'dependency-failed',
      });
    });

    it('keeps the saved done list when the step itself fails', async () => {
      const curate = jest
        .fn()
        .mockResolvedValueOnce(ran)
        .mockResolvedValueOnce(stalled)
        .mockResolvedValueOnce(ran);
      const { store, service } = memoryHost(curate);
      const sessionIds = ['s1', 's2'];
      await service.run({ ...input, sessionIds });
      const real = store.getCloseOut.bind(store);
      let armed = true;
      jest.spyOn(store, 'getCloseOut').mockImplementation(() => {
        if (armed && new Error().stack?.includes('curateMemory')) {
          armed = false;
          throw new Error('store read failed');
        }
        return real();
      });
      const broken = await service.run({ ...input, sessionIds });
      expect(memoryOf(broken)).toMatchObject({
        state: 'failed',
        reason: 'dependency-failed',
      });
      expect(memoryOf(broken)?.detail).toContain(`done=${sessionRef('s1')}`);
      const last = await service.run({ ...input, sessionIds });
      expect(curate.mock.calls.map(([id]) => id)).toEqual(['s1', 's2', 's2']);
      expect(memoryOf(last)?.state).toBe('ok');
    });

    it('saves progress after each session that succeeds or fails', async () => {
      const curate = jest
        .fn()
        .mockResolvedValueOnce(ran)
        .mockResolvedValueOnce(stalled)
        .mockResolvedValueOnce(ran);
      const { store, service } = memoryHost(curate);
      const progress = jest.spyOn(store, 'recordCloseOutStepProgress');
      await service.run({ ...input, sessionIds: ['s1', 's2', 's3'] });
      const r = (id: string) => sessionRef(id);
      expect(progress.mock.calls.map(([, , detail]) => detail)).toEqual([
        `in-progress done= queued=${r('s1')},${r('s2')},${r('s3')}`,
        `in-progress done= todo=${r('s1')} queued=${r('s2')},${r('s3')}`,
        `in-progress done=${r('s1')} queued=${r('s2')},${r('s3')}`,
        `in-progress done=${r('s1')} todo=${r('s2')} queued=${r('s3')}`,
        `in-progress done=${r('s1')} todo=${r('s2')} queued=${r('s3')}`,
        `in-progress done=${r('s1')} todo=${r('s2')},${r('s3')}`,
        `in-progress done=${r('s1')},${r('s3')} todo=${r('s2')}`,
      ]);
    });

    it('saves the sessions that no pass has started yet, apart from the failed ones', async () => {
      const curate = jest.fn();
      const { store, service } = memoryHost(curate);
      const progress = jest.spyOn(store, 'recordCloseOutStepProgress');
      // What a crash during each pass would leave in the store.
      const stored: unknown[] = [];
      curate.mockImplementation(async () => {
        stored.push(progress.mock.calls.at(-1)?.[2]);
        return ran;
      });
      await service.run({ ...input, sessionIds: ['s1', 's2', 's3'] });
      const r = (id: string) => sessionRef(id);
      expect(stored).toEqual([
        `in-progress done= todo=${r('s1')} queued=${r('s2')},${r('s3')}`,
        `in-progress done=${r('s1')} todo=${r('s2')} queued=${r('s3')}`,
        `in-progress done=${r('s1')},${r('s2')} todo=${r('s3')}`,
      ]);
    });

    it('keeps a session that a crash did not reach when its link is gone at the retry', async () => {
      const curate = jest.fn().mockResolvedValue(ran);
      const { store, service } = memoryHost(curate);
      const request = { ...input, sessionIds: ['s1', 's2'] };
      const { record } = service.recordMerge(request);
      // The process stopped while s2 was curated: s3 was never reached.
      store.startCloseOutStep(record.runId, 'memory');
      store.recordCloseOutStepProgress(
        record.runId,
        'memory',
        `in-progress done=${sessionRef('s1')} todo=${sessionRef('s2')} queued=${sessionRef('s3')}`,
      );
      const run = await service.run(request);
      expect(curate.mock.calls.map(([id]) => id)).toEqual(['s2']);
      expect(memoryOf(run)).toMatchObject({
        state: 'failed',
        reason: 'curation-partial',
      });
      expect(memoryOf(run)?.detail).toContain(`todo=${sessionRef('s3')}`);
    });

    it('does not fail the step for a session that a crash did not reach and a gate stops', async () => {
      const gated = { kind: 'gated', gate: 'hourly-limit' };
      const curate = jest.fn().mockResolvedValue(gated);
      const { store, service } = memoryHost(curate);
      const request = { ...input, sessionIds: ['s1'] };
      const { record } = service.recordMerge(request);
      store.startCloseOutStep(record.runId, 'memory');
      store.recordCloseOutStepProgress(
        record.runId,
        'memory',
        `in-progress done= queued=${sessionRef('s1')}`,
      );
      const run = await service.run(request);
      expect(memoryOf(run)).toMatchObject({
        state: 'skipped',
        reason: 'all-sessions-gated',
      });
    });

    it('does not curate a saved session again after a crash in the loop', async () => {
      const curate = jest.fn().mockResolvedValue(ran);
      const { store, service } = memoryHost(curate);
      const request = { ...input, sessionIds: ['s1', 's2'] };
      const { record } = service.recordMerge(request);
      // The first attempt saved s1 and then the process stopped: the step is
      // still running and its detail is the progress line.
      store.startCloseOutStep(record.runId, 'memory');
      store.recordCloseOutStepProgress(
        record.runId,
        'memory',
        `in-progress done=${sessionRef('s1')}`,
      );
      const run = await service.run(request);
      expect(curate.mock.calls.map(([id]) => id)).toEqual(['s2']);
      expect(memoryOf(run)).toMatchObject({ state: 'ok', reason: null });
    });

    it('leaves a failed step, its attempts and its done list alone when a retry has no linked sessions', async () => {
      const curate = jest
        .fn()
        .mockResolvedValueOnce(ran)
        .mockResolvedValueOnce(stalled)
        .mockResolvedValueOnce(ran);
      const { service } = memoryHost(curate);
      const first = await service.run({ ...input, sessionIds: ['s1', 's2'] });
      for (let scan = 0; scan < 6; scan++) {
        const empty = await service.run({ ...input, sessionIds: [] });
        expect(memoryOf(empty)).toMatchObject({
          state: 'failed',
          reason: 'curation-partial',
          attempts: 1,
          detail: memoryOf(first)?.detail,
        });
      }
      // The links come back, and a manual retry reaches the failed session.
      service.start({ ...input, sessionIds: ['s1', 's2'] }, true);
      const last = await service.run({ ...input, sessionIds: ['s1', 's2'] });
      expect(curate.mock.calls.map(([id]) => id)).toEqual(['s1', 's2', 's2']);
      expect(memoryOf(last)).toMatchObject({ state: 'ok', reason: null });
    });

    it('keeps the step failed while a failed session has no link, and retries it when the link is back', async () => {
      const curate = jest
        .fn()
        .mockResolvedValueOnce(ran)
        .mockResolvedValueOnce(stalled)
        .mockResolvedValueOnce(ran);
      const { service } = memoryHost(curate);
      await service.run({ ...input, sessionIds: ['s1', 's2'] });
      // The link of the failed session s2 is gone for one attempt.
      const partial = await service.run({ ...input, sessionIds: ['s1'] });
      expect(memoryOf(partial)).toMatchObject({
        state: 'failed',
        reason: 'curation-partial',
      });
      expect(memoryOf(partial)?.detail).toContain(
        `done=${sessionRef('s1')} todo=${sessionRef('s2')}`,
      );
      expect(curate).toHaveBeenCalledTimes(2);
      // The link is back: only s2 is curated, and the step completes.
      const last = await service.run({ ...input, sessionIds: ['s1', 's2'] });
      expect(curate.mock.calls.map(([id]) => id)).toEqual(['s1', 's2', 's2']);
      expect(memoryOf(last)).toMatchObject({ state: 'ok', reason: null });
      expect(memoryOf(last)?.detail).not.toContain('todo=');
    });

    it('saves a failed session in the progress detail, also when it is not processed yet', async () => {
      const curate = jest
        .fn()
        .mockResolvedValueOnce(ran)
        .mockResolvedValueOnce(stalled)
        .mockResolvedValueOnce(stalled)
        .mockResolvedValueOnce(ran)
        .mockResolvedValueOnce(ran);
      const { store, service } = memoryHost(curate);
      // Attempt 1 leaves s1 done, and s2 and s3 failed.
      await service.run({ ...input, sessionIds: ['s1', 's2', 's3'] });
      const progress = jest.spyOn(store, 'recordCloseOutStepProgress');
      // Attempt 2 lists s2 before s3 and lets s3 succeed first: the progress
      // detail must still hold the failed s2 that is not processed yet.
      await service.run({ ...input, sessionIds: ['s3', 's2'] });
      // Call 0 is the list before the first pass; call 1 follows the pass of s3.
      expect(progress.mock.calls[1][2]).toBe(
        `in-progress done=${sessionRef('s1')},${sessionRef('s3')} todo=${sessionRef('s2')}`,
      );
    });

    it('keeps a session that failed before on the list when a retry is gated', async () => {
      const gated = { kind: 'gated', gate: 'hourly-limit' };
      const curate = jest
        .fn()
        .mockResolvedValueOnce(ran)
        .mockResolvedValueOnce(stalled)
        .mockResolvedValueOnce(gated)
        .mockResolvedValueOnce(ran);
      const { service } = memoryHost(curate);
      await service.run({ ...input, sessionIds: ['s1', 's2'] });
      const gatedRetry = await service.run({
        ...input,
        sessionIds: ['s1', 's2'],
      });
      expect(memoryOf(gatedRetry)).toMatchObject({
        state: 'failed',
        reason: 'curation-partial',
      });
      expect(memoryOf(gatedRetry)?.detail).toContain(
        `todo=${sessionRef('s2')}`,
      );
      const last = await service.run({ ...input, sessionIds: ['s1', 's2'] });
      expect(memoryOf(last)).toMatchObject({ state: 'ok', reason: null });
    });

    it('saves the removal of a session that was only gated on its first attempt', async () => {
      const gated = { kind: 'gated', gate: 'in-flight' };
      const curate = jest.fn().mockResolvedValue(gated);
      const { store, service } = memoryHost(curate);
      const progress = jest.spyOn(store, 'recordCloseOutStepProgress');
      const run = await service.run({ ...input, sessionIds: ['s1'] });
      expect(progress.mock.calls.map(([, , detail]) => detail)).toEqual([
        `in-progress done= queued=${sessionRef('s1')}`,
        `in-progress done= todo=${sessionRef('s1')}`,
        'in-progress done=',
      ]);
      expect(memoryOf(run)).toMatchObject({
        state: 'skipped',
        reason: 'all-sessions-gated',
      });
    });

    it('keeps the step failed when the session that was running at a crash has no link', async () => {
      const curate = jest.fn().mockResolvedValue(ran);
      const { store, service } = memoryHost(curate);
      const request = { ...input, sessionIds: ['s1'] };
      const { record } = service.recordMerge(request);
      // The process stopped while s2 was curated: s1 is done, s2 is on the list.
      store.startCloseOutStep(record.runId, 'memory');
      store.recordCloseOutStepProgress(
        record.runId,
        'memory',
        `in-progress done=${sessionRef('s1')} todo=${sessionRef('s2')}`,
      );
      const run = await service.run(request);
      expect(curate).not.toHaveBeenCalled();
      expect(memoryOf(run)).toMatchObject({
        state: 'failed',
        reason: 'curation-partial',
      });
      expect(memoryOf(run)?.detail).toContain(`todo=${sessionRef('s2')}`);
    });

    it('still skips a first attempt with no linked sessions', async () => {
      const { service } = memoryHost(jest.fn());
      const run = await service.run({ ...input, sessionIds: [] });
      expect(memoryOf(run)).toMatchObject({
        state: 'skipped',
        reason: 'no-linked-sessions',
        detail: null,
      });
    });

    it('keeps the earlier successes across repeated failures and a manual retry', async () => {
      const curate = jest
        .fn()
        .mockResolvedValueOnce(ran)
        .mockResolvedValueOnce(stalled)
        .mockResolvedValueOnce(stalled)
        .mockResolvedValueOnce(ran);
      const { service } = memoryHost(curate);
      const sessionIds = ['s1', 's2'];
      await service.run({ ...input, sessionIds });
      const second = await service.run({ ...input, sessionIds });
      expect(memoryOf(second)).toMatchObject({
        state: 'failed',
        reason: 'curation-partial',
      });
      expect(memoryOf(second)?.detail).toContain(`done=${sessionRef('s1')} `);
      service.start({ ...input, sessionIds }, true);
      const third = await service.run({ ...input, sessionIds });
      expect(curate.mock.calls.map(([id]) => id)).toEqual([
        's1',
        's2',
        's2',
        's2',
      ]);
      expect(memoryOf(third)?.state).toBe('ok');
    });
  });
});
