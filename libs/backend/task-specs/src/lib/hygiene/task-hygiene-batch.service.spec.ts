import 'reflect-metadata';
import * as path from 'path';
import { createMockFileSystemProvider } from '@ptah-extension/platform-core/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import { normalizeWorkspaceRoot } from '../normalize-workspace-root';
import { NoOpTaskIndexNotifier } from '../task-index.port';
import { NoOpTaskFolderVisibility } from '../task-folder-visibility.port';
import { TaskWriterService } from '../task-writer.service';
import { TaskDoctorService } from '../task-doctor.service';
import { parseTaskFile } from '../task-frontmatter';
import {
  HygieneError,
  UnavailableTaskHygieneGitPort,
  hygieneCommitSubject,
  hygieneWorktreePath,
  type HygieneBatchDescription,
  type HygieneBatchTarget,
  type PreparedHygieneWorktree,
  type TaskHygieneGitPort,
} from './task-hygiene-git.port';
import { TaskHygieneBatchService } from './task-hygiene-batch.service';

function makeLogger(): Logger {
  return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } as unknown as Logger;
}

const OPEN = normalizeWorkspaceRoot('d:/tmp/ws-hygiene');
const STAMP_AT = Date.UTC(2026, 11, 6, 10, 11, 12);
const STAMP = '20261206-101112';
const WORKTREE = hygieneWorktreePath(OPEN, STAMP);

const CARRIERS: Record<string, string> = {
  TASK_2026_001: '# One\n\n**Status:** in_progress\n',
  TASK_2026_002: '# Two\n\n**Status:** done\n',
  TASK_2026_003: '---\nid: TASK_2026_003\nstatus: completed\ntitle: Three\n---\nBody\n',
  TASK_2026_004: '# Four\n\n- status: done\n',
  TASK_2026_005: '---\nid: TASK_2026_005\nstatus: backlog\ntitle: Canonical\n---\n',
};

function carrierPath(root: string, folder: string): string {
  return path.join(root, '.ptah', 'specs', folder, 'task.md');
}

type FakePort = jest.Mocked<TaskHygieneGitPort>;

function makeHarness(policy = { queueCap: 10, hookEnabled: true }) {
  const fs = createMockFileSystemProvider();
  const logger = makeLogger();
  const writer = new TaskWriterService(fs, logger, new NoOpTaskIndexNotifier(), new NoOpTaskFolderVisibility());
  const doctor = new TaskDoctorService(fs, logger, writer);
  const prepared: PreparedHygieneWorktree = {
    mainRoot: OPEN,
    base: 'main',
    baseSha: 'b'.repeat(40),
    branch: `chore/task-hygiene-${STAMP}`,
    worktreePath: WORKTREE,
    stamp: STAMP,
    token: Symbol('prepared'),
  };
  const port: FakePort = {
    resolveBase: jest.fn(async (_openRoot: string) => ({ mainRoot: OPEN, base: 'main', baseSha: 'b'.repeat(40) })),
    // The worktree is a checkout of base: the carriers exist there already.
    prepare: jest.fn(async (_openRoot: string, _stamp: string) => {
      for (const [folder, raw] of Object.entries(CARRIERS)) {
        await fs.writeFile(carrierPath(WORKTREE, folder), raw);
      }
      await fs.createDirectory(path.join(WORKTREE, '.ptah', 'specs', 'TASK_2026_010'));
      return prepared;
    }),
    commit: jest.fn(async (_p: PreparedHygieneWorktree, _paths: readonly string[], _message: string) => ({ commitSha: 'c'.repeat(40) })),
    abortPrepared: jest.fn(async (_p: PreparedHygieneWorktree) => undefined),
    discardCommitted: jest.fn(async (_t: HygieneBatchTarget) => undefined),
    showCommit: jest.fn(async (_t: HygieneBatchTarget) => ({ files: [{ path: '.ptah/specs/x/task.md', patch: '+x' }], truncated: false })),
    describeBatch: jest.fn(async (_mainRoot: string, _stamp: string): Promise<HygieneBatchDescription | null> => ({
      commitSha: 'c'.repeat(40),
      baseSha: 'b'.repeat(40),
      worktreePath: WORKTREE,
      published: false,
      subject: hygieneCommitSubject(STAMP),
      trailers: ['TASK_2026_001 repair from=in_progress'],
    })),
    closeOutPolicy: jest.fn(() => policy),
  };
  const service = new TaskHygieneBatchService(fs, logger, doctor, writer, port);
  return { fs, port, service, logger, doctor, writer };
}

async function seedOpenRoot(fs: ReturnType<typeof createMockFileSystemProvider>) {
  for (const [folder, raw] of Object.entries(CARRIERS)) {
    await fs.writeFile(carrierPath(OPEN, folder), raw);
  }
  // Carrier-less folder with a completion artifact → adoption as `done`.
  await fs.writeFile(path.join(OPEN, '.ptah', 'specs', 'TASK_2026_010', 'test-report.md'), '# report\n');
}

function snapshotOpen(fs: ReturnType<typeof createMockFileSystemProvider>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, bytes] of fs.__state.files) {
    if (!key.toLowerCase().includes('.claude-worktrees')) out.set(key, Buffer.from(bytes).toString('base64'));
  }
  return out;
}

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(STAMP_AT);
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('TaskHygieneBatchService.plan', () => {
  it('proposes repair and adoption rows and writes nothing (0c.1, 0c.2, 0c.3)', async () => {
    const { fs, service, port } = makeHarness();
    await seedOpenRoot(fs);
    fs.writeFile.mockClear();

    const planned = await service.plan(OPEN);

    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    const plan = planned.value;
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(port.prepare).not.toHaveBeenCalled();
    expect(plan.rows.map((r) => r.id).sort()).toEqual([
      'adopt:TASK_2026_010',
      'repair:TASK_2026_001',
      'repair:TASK_2026_002',
      'repair:TASK_2026_003',
      'repair:TASK_2026_004',
    ]);
    expect(plan.rows.every((r) => r.defaultSelected)).toBe(true);
    expect(plan.targetBranch).toBe(`chore/task-hygiene-${STAMP}`);
    expect(plan.targetWorktree).toBe(WORKTREE);
    expect(plan.base).toBe('main');
    const adopt = plan.rows.find((r) => r.kind === 'adopt');
    expect(adopt?.evidence).toEqual({
      kind: 'adoption',
      inferredStatus: 'done',
      inferredFrom: ['test-report.md'],
    });
    const three = plan.rows.find((r) => r.taskId === 'TASK_2026_003');
    expect(three?.changes).toContain('status: completed → done');
    // X1.1: 002, 003, 004 and the adoption become done.
    expect(plan.plannedCloseOutRuns).toBe(4);
  });

  it('lists a title-missing repair with its defect and counts its terminal status (0c.1, X1)', async () => {
    const { fs, service } = makeHarness();
    await seedOpenRoot(fs);
    await fs.writeFile(
      carrierPath(OPEN, 'TASK_2026_020'),
      '---\nid: TASK_2026_020\nstatus: done\n---\n# Untitled but done\n',
    );

    const planned = await service.plan(OPEN);

    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    const row = planned.value.rows.find((r) => r.id === 'repair:TASK_2026_020');
    expect(row?.title).toBe('Untitled but done');
    expect(row?.evidence).toEqual({
      kind: 'carrier-defects',
      defects: ['title-missing'],
      declaredStatus: 'done',
    });
    expect(row?.changes).toEqual(['+ title: Untitled but done']);
    expect(row?.becomesTerminal).toBe(true);
    // The four runs of the base seed, plus this one.
    expect(planned.value.plannedCloseOutRuns).toBe(5);
  });

  it('reports plannedCloseOutRuns 0 when the close-out hook is disabled (X1)', async () => {
    const { fs, service } = makeHarness({ queueCap: 2, hookEnabled: false });
    await seedOpenRoot(fs);

    const planned = await service.plan(OPEN);

    expect(planned.ok && planned.value.plannedCloseOutRuns).toBe(0);
  });

  it('caps plannedCloseOutRuns at queueCap', async () => {
    const { fs, service } = makeHarness({ queueCap: 2, hookEnabled: true });
    await seedOpenRoot(fs);

    const planned = await service.plan(OPEN);

    expect(planned.ok && planned.value.plannedCloseOutRuns).toBe(2);
  });

  it('returns GIT_HISTORY_UNREADABLE when the base cannot be read', async () => {
    const { fs, service, port } = makeHarness();
    await seedOpenRoot(fs);
    port.resolveBase.mockRejectedValueOnce(new HygieneError('PREPARE_FAILED', 'no git'));

    const planned = await service.plan(OPEN);

    expect(planned).toEqual({
      ok: false,
      error: { code: 'GIT_HISTORY_UNREADABLE', message: 'Could not read git history.' },
    });
  });

  it('returns HYGIENE_UNAVAILABLE with the null port', async () => {
    const fs = createMockFileSystemProvider();
    const logger = makeLogger();
    const writer = new TaskWriterService(fs, logger, new NoOpTaskIndexNotifier(), new NoOpTaskFolderVisibility());
    const service = new TaskHygieneBatchService(
      fs,
      logger,
      new TaskDoctorService(fs, logger, writer),
      writer,
      new UnavailableTaskHygieneGitPort(),
    );

    const planned = await service.plan(OPEN);

    expect(!planned.ok && planned.error.code).toBe('HYGIENE_UNAVAILABLE');
  });
});

describe('TaskHygieneBatchService.apply', () => {
  async function planned(harness: ReturnType<typeof makeHarness>) {
    await seedOpenRoot(harness.fs);
    const result = await harness.service.plan(OPEN);
    if (!result.ok) throw new Error('plan failed');
    return result.value;
  }

  it('writes only the selected subset, in the worktree, and leaves the open root byte-identical (0c.4)', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);
    const before = snapshotOpen(harness.fs);
    const progress: Array<{ batchId: string; done: number; total: number }> = [];

    const applied = await harness.service.apply(
      OPEN,
      plan.planId,
      ['repair:TASK_2026_001', 'repair:TASK_2026_003'],
      (p) => progress.push(p),
    );

    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const result = applied.value;
    expect(result.applied.map((i) => i.taskId).sort()).toEqual(['TASK_2026_001', 'TASK_2026_003']);
    expect(result.applied).toHaveLength(2);
    expect(result.commitSha).toBe('c'.repeat(40));
    expect(result.batchId).toBe(STAMP);
    expect(result.closeOutRunsStarted).toBe(0);
    expect(snapshotOpen(harness.fs)).toEqual(before);
    const written = await harness.fs.readFile(carrierPath(WORKTREE, 'TASK_2026_001'));
    expect(parseTaskFile('TASK_2026_001', written).kind).toBe('task');
    expect(await harness.fs.readFile(carrierPath(WORKTREE, 'TASK_2026_002'))).toBe(CARRIERS.TASK_2026_002);
    expect(progress).toEqual([
      { batchId: STAMP, done: 1, total: 2 },
      { batchId: STAMP, done: 2, total: 2 },
    ]);

    expect(harness.port.commit).toHaveBeenCalledTimes(1);
    const [, paths, message] = harness.port.commit.mock.calls[0];
    expect([...paths].sort()).toEqual([
      '.ptah/specs/TASK_2026_001/task.md',
      '.ptah/specs/TASK_2026_003/task.md',
    ]);
    expect(message.split('\n')[0]).toBe(hygieneCommitSubject(STAMP));
    expect(message).toContain('Ptah-Hygiene: TASK_2026_001 repair from=in_progress');
    expect(message).toContain('Ptah-Hygiene: TASK_2026_003 repair from=completed');
    expect(harness.port.abortPrepared).not.toHaveBeenCalled();
  });

  it('adopts a carrier-less folder in the worktree with status_inferred', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);

    const applied = await harness.service.apply(OPEN, plan.planId, ['adopt:TASK_2026_010']);

    expect(applied.ok && applied.value.applied).toHaveLength(1);
    const raw = await harness.fs.readFile(carrierPath(WORKTREE, 'TASK_2026_010'));
    expect(raw).toContain('status_inferred: true');
    expect(await harness.fs.exists(carrierPath(OPEN, 'TASK_2026_010'))).toBe(false);
  });

  it('skips a row whose base carrier differs from the preview and continues the batch', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);
    harness.port.prepare.mockImplementationOnce(async () => {
      for (const [folder, raw] of Object.entries(CARRIERS)) {
        await harness.fs.writeFile(carrierPath(WORKTREE, folder), folder === 'TASK_2026_001' ? raw + 'x\n' : raw);
      }
      return {
        mainRoot: OPEN, base: 'main', baseSha: 'b'.repeat(40), branch: `chore/task-hygiene-${STAMP}`,
        worktreePath: WORKTREE, stamp: STAMP, token: Symbol('p'),
      };
    });

    const applied = await harness.service.apply(OPEN, plan.planId, ['repair:TASK_2026_001', 'repair:TASK_2026_003']);

    if (!applied.ok) throw new Error('apply failed');
    expect(applied.value.skipped).toEqual([
      expect.objectContaining({ taskId: 'TASK_2026_001', reason: 'changed-since-preview' }),
    ]);
    expect(applied.value.applied.map((i) => i.taskId)).toEqual(['TASK_2026_003']);
  });

  it('reports a failing item and still commits the rest (X1.4)', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);
    const write = harness.fs.writeFile.getMockImplementation();
    harness.fs.writeFile.mockImplementation(async (p: string, content: string) => {
      if (p === carrierPath(WORKTREE, 'TASK_2026_001') && content.startsWith('---')) throw new Error('disk full');
      return write ? write(p, content) : undefined;
    });

    const applied = await harness.service.apply(OPEN, plan.planId, ['repair:TASK_2026_001', 'repair:TASK_2026_003']);

    if (!applied.ok) throw new Error('apply failed');
    expect(applied.value.failed).toEqual([
      expect.objectContaining({ taskId: 'TASK_2026_001', reason: 'write-failed' }),
    ]);
    expect(applied.value.applied.map((i) => i.taskId)).toEqual(['TASK_2026_003']);
    expect(harness.port.commit).toHaveBeenCalledTimes(1);
  });

  it('applies at most queueCap terminal rows and skips the rest as queue-cap (X1.2, 3 terminal rows)', async () => {
    const harness = makeHarness({ queueCap: 2, hookEnabled: true });
    const plan = await planned(harness);

    const applied = await harness.service.apply(OPEN, plan.planId, [
      'repair:TASK_2026_002',
      'repair:TASK_2026_003',
      'repair:TASK_2026_004',
      'repair:TASK_2026_001',
    ]);

    if (!applied.ok) throw new Error('apply failed');
    expect(applied.value.applied).toHaveLength(3);
    const capped = applied.value.skipped.filter((s) => s.reason === 'queue-cap');
    expect(capped).toHaveLength(1);
    const terminalApplied = applied.value.applied.filter((a) => a.taskId !== 'TASK_2026_001');
    expect(terminalApplied).toHaveLength(2);
  });

  it('does not chunk when the hook is disabled (no runs can start)', async () => {
    const harness = makeHarness({ queueCap: 2, hookEnabled: false });
    const plan = await planned(harness);

    const applied = await harness.service.apply(OPEN, plan.planId, [
      'repair:TASK_2026_002',
      'repair:TASK_2026_003',
      'repair:TASK_2026_004',
    ]);

    expect(applied.ok && applied.value.applied).toHaveLength(3);
  });

  it('calls abortPrepared, never discardCommitted, when nothing was applied', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);
    harness.port.prepare.mockImplementationOnce(async () => ({
      mainRoot: OPEN, base: 'main', baseSha: 'b'.repeat(40), branch: `chore/task-hygiene-${STAMP}`,
      worktreePath: WORKTREE, stamp: STAMP, token: Symbol('p'),
    }));

    const applied = await harness.service.apply(OPEN, plan.planId, ['repair:TASK_2026_001']);

    expect(applied.ok && applied.value.commitSha).toBeNull();
    expect(harness.port.commit).not.toHaveBeenCalled();
    expect(harness.port.abortPrepared).toHaveBeenCalledTimes(1);
    expect(harness.port.discardCommitted).not.toHaveBeenCalled();
  });

  it('does not even prepare when no known row is selected', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);

    const applied = await harness.service.apply(OPEN, plan.planId, ['repair:nope']);

    expect(applied.ok && applied.value.skipped).toEqual([
      expect.objectContaining({ rowId: 'repair:nope', reason: 'unknown-row' }),
    ]);
    expect(harness.port.prepare).not.toHaveBeenCalled();
  });

  it('on commit failure moves applied rows to failed and calls abortPrepared only', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);
    harness.port.commit.mockRejectedValueOnce(new HygieneError('COMMIT_FAILED', 'hook rejected'));

    const applied = await harness.service.apply(OPEN, plan.planId, ['repair:TASK_2026_001']);

    if (!applied.ok) throw new Error('apply failed');
    expect(applied.value.commitSha).toBeNull();
    expect(applied.value.applied).toEqual([]);
    expect(applied.value.failed).toEqual([
      expect.objectContaining({ taskId: 'TASK_2026_001', reason: 'commit-failed' }),
    ]);
    expect(harness.port.abortPrepared).toHaveBeenCalledTimes(1);
    expect(harness.port.discardCommitted).not.toHaveBeenCalled();
  });

  it('reports a refused rollback as a failed item naming the worktree without claiming which part is left', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);
    harness.port.commit.mockRejectedValueOnce(new HygieneError('COMMIT_FAILED', 'x'));
    harness.port.abortPrepared.mockRejectedValueOnce(new HygieneError('DISCARD_REFUSED', 'moved', 'branch-at-base'));

    const applied = await harness.service.apply(OPEN, plan.planId, ['repair:TASK_2026_001']);

    if (!applied.ok) throw new Error('apply failed');
    expect(applied.value.failed).toContainEqual(
      expect.objectContaining({ reason: 'rollback-refused', message: expect.stringContaining(WORKTREE) }),
    );
    const item = applied.value.failed.find((f) => f.reason === 'rollback-refused');
    // The guard can refuse after the worktree is gone, so the item names
    // both the worktree and the branch instead of asserting the worktree stays.
    expect(item?.message).toContain('or its branch could not be fully removed; finish by hand.');
  });

  it('refuses an unknown or already used plan', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);
    await harness.service.apply(OPEN, plan.planId, ['repair:TASK_2026_001']);

    const again = await harness.service.apply(OPEN, plan.planId, ['repair:TASK_2026_001']);

    expect(!again.ok && again.error.code).toBe('PLAN_NOT_FOUND');
  });

  it('refuses an expired plan', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);
    (Date.now as jest.Mock).mockReturnValue(STAMP_AT + 16 * 60_000);

    const applied = await harness.service.apply(OPEN, plan.planId, ['repair:TASK_2026_001']);

    expect(!applied.ok && applied.error.code).toBe('PLAN_NOT_FOUND');
  });
});

describe('TaskHygieneBatchService.undo and diff', () => {
  async function committed(harness: ReturnType<typeof makeHarness>) {
    await seedOpenRoot(harness.fs);
    const plan = await harness.service.plan(OPEN);
    if (!plan.ok) throw new Error('plan failed');
    const applied = await harness.service.apply(OPEN, plan.value.planId, ['repair:TASK_2026_001']);
    if (!applied.ok) throw new Error('apply failed');
    return applied.value;
  }

  it('undo calls discardCommitted with the recorded sha', async () => {
    const harness = makeHarness();
    const result = await committed(harness);

    const undone = await harness.service.undo(OPEN, result.batchId);

    expect(undone).toEqual({ ok: true, value: { batchId: STAMP, commitSha: 'c'.repeat(40) } });
    expect(harness.port.discardCommitted).toHaveBeenCalledWith({
      mainRoot: OPEN,
      stamp: STAMP,
      commitSha: 'c'.repeat(40),
    });
  });

  it('after a restart, re-derives the batch with describeBatch', async () => {
    const harness = makeHarness();
    const fresh = new TaskHygieneBatchService(
      harness.fs, makeLogger(), harness.doctor, harness.writer, harness.port,
    );

    const undone = await fresh.undo(OPEN, STAMP);

    expect(undone.ok).toBe(true);
    expect(harness.port.describeBatch).toHaveBeenCalledWith(OPEN, STAMP);
    expect(harness.port.discardCommitted).toHaveBeenCalledTimes(1);
  });

  it('hides Undo for a published batch', async () => {
    const harness = makeHarness();
    harness.port.describeBatch.mockResolvedValueOnce({
      commitSha: 'c'.repeat(40), baseSha: 'b'.repeat(40), worktreePath: WORKTREE, published: true,
      subject: hygieneCommitSubject(STAMP), trailers: ['TASK_2026_001 repair from=in_progress'],
    });

    const undone = await harness.service.undo(OPEN, STAMP);

    expect(!undone.ok && undone.error.code).toBe('UNDO_UNAVAILABLE');
    expect(harness.port.discardCommitted).not.toHaveBeenCalled();
  });

  it('refuses a branch whose commit is not host-shaped (subject or trailers)', async () => {
    const harness = makeHarness();
    harness.port.describeBatch.mockResolvedValueOnce({
      commitSha: 'c'.repeat(40), baseSha: 'b'.repeat(40), worktreePath: WORKTREE, published: false,
      subject: 'feat: something else', trailers: ['TASK_2026_001 repair from=in_progress'],
    });
    harness.port.describeBatch.mockResolvedValueOnce({
      commitSha: 'c'.repeat(40), baseSha: 'b'.repeat(40), worktreePath: WORKTREE, published: false,
      subject: hygieneCommitSubject(STAMP), trailers: [],
    });

    const first = await harness.service.undo(OPEN, STAMP);
    const second = await harness.service.undo(OPEN, STAMP);

    expect(!first.ok && first.error.code).toBe('UNDO_UNAVAILABLE');
    expect(!second.ok && second.error.code).toBe('UNDO_UNAVAILABLE');
    expect(harness.port.discardCommitted).not.toHaveBeenCalled();
  });

  it('passes a guard refusal through as DISCARD_REFUSED with the guard name', async () => {
    const harness = makeHarness();
    harness.port.discardCommitted.mockRejectedValueOnce(
      new HygieneError('DISCARD_REFUSED', 'The worktree has changes.', 'clean-worktree'),
    );

    const undone = await harness.service.undo(OPEN, STAMP);

    expect(undone).toEqual({
      ok: false,
      error: { code: 'DISCARD_REFUSED', message: 'The worktree has changes.', guard: 'clean-worktree' },
    });
  });

  it('refuses a malformed batch id and a vanished branch', async () => {
    const harness = makeHarness();
    harness.port.describeBatch.mockResolvedValueOnce(null);

    const bad = await harness.service.undo(OPEN, '../etc');
    const gone = await harness.service.undo(OPEN, STAMP);

    expect(!bad.ok && bad.error.code).toBe('BATCH_NOT_FOUND');
    expect(!gone.ok && gone.error.code).toBe('BATCH_NOT_FOUND');
  });

  it('diff returns the commit patch even for a published batch', async () => {
    const harness = makeHarness();
    harness.port.describeBatch.mockResolvedValueOnce({
      commitSha: 'c'.repeat(40), baseSha: 'b'.repeat(40), worktreePath: null, published: true,
      subject: hygieneCommitSubject(STAMP), trailers: ['TASK_2026_001 repair from=in_progress'],
    });

    const diff = await harness.service.diff(OPEN, STAMP);

    expect(diff).toEqual({
      ok: true,
      value: { files: [{ path: '.ptah/specs/x/task.md', patch: '+x' }], truncated: false },
    });
  });
});
