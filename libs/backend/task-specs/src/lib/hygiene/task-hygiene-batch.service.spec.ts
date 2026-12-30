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
import type { GitEvidenceReadResult } from '../git-evidence/git-merged-evidence.service';
import type { GitTaskEvidence } from '../git-evidence/git-evidence-classifier';

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

const OPEN = normalizeWorkspaceRoot('d:/tmp/ws-hygiene');
const STAMP_AT = Date.UTC(2026, 11, 6, 10, 11, 12);
const STAMP = '20261206-101112';
const WORKTREE = hygieneWorktreePath(OPEN, STAMP);

const CARRIERS: Record<string, string> = {
  TASK_2026_001: '# One\n\n**Status:** in_progress\n',
  TASK_2026_002: '# Two\n\n**Status:** done\n',
  TASK_2026_003:
    '---\nid: TASK_2026_003\nstatus: completed\ntitle: Three\n---\nBody\n',
  TASK_2026_004: '# Four\n\n- status: done\n',
  TASK_2026_005:
    '---\nid: TASK_2026_005\nstatus: backlog\ntitle: Canonical\n---\n',
};

function carrierPath(root: string, folder: string): string {
  return path.join(root, '.ptah', 'specs', folder, 'task.md');
}

type FakePort = jest.Mocked<TaskHygieneGitPort>;

function makeHarness(
  policy = { queueCap: 10, hookEnabled: true },
  mergedEvidence?: {
    read: jest.Mock<Promise<GitEvidenceReadResult>, [string]>;
  },
) {
  const fs = createMockFileSystemProvider();
  const logger = makeLogger();
  const writer = new TaskWriterService(
    fs,
    logger,
    new NoOpTaskIndexNotifier(),
    new NoOpTaskFolderVisibility(),
  );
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
    readBaseCarrier: jest.fn(
      async (_prepared: PreparedHygieneWorktree, folder: string) =>
        fs.readFile(carrierPath(WORKTREE, folder)),
    ),
    resolveBase: jest.fn(async (_openRoot: string) => ({
      mainRoot: OPEN,
      base: 'main',
      baseSha: 'b'.repeat(40),
    })),
    // The worktree is a checkout of base: the carriers exist there already.
    prepare: jest.fn(async (_openRoot: string, _stamp: string) => {
      for (const [folder, raw] of Object.entries(CARRIERS)) {
        await fs.writeFile(carrierPath(WORKTREE, folder), raw);
      }
      await fs.createDirectory(
        path.join(WORKTREE, '.ptah', 'specs', 'TASK_2026_010'),
      );
      return prepared;
    }),
    commit: jest.fn(
      async (
        _p: PreparedHygieneWorktree,
        _carriers: ReadonlyMap<string, string>,
        _message: string,
      ) => ({ commitSha: 'c'.repeat(40) }),
    ),
    abortPrepared: jest.fn(async (_p: PreparedHygieneWorktree) => undefined),
    discardCommitted: jest.fn(async (_t: HygieneBatchTarget) => undefined),
    showCommit: jest.fn(async (_t: HygieneBatchTarget) => ({
      files: [{ path: '.ptah/specs/x/task.md', patch: '+x' }],
      truncated: false,
    })),
    describeBatch: jest.fn(
      async (
        _mainRoot: string,
        _stamp: string,
      ): Promise<HygieneBatchDescription | null> => ({
        commitSha: 'c'.repeat(40),
        baseSha: 'b'.repeat(40),
        worktreePath: WORKTREE,
        published: false,
        subject: hygieneCommitSubject(STAMP),
        trailers: ['TASK_2026_001 repair from=in_progress'],
      }),
    ),
    latestHygieneTrailer: jest.fn(
      async (_mainRoot: string, _taskId: string, _baseSha: string) =>
        null as { commitSha: string; kind: string; fromStatus: string } | null,
    ),
    findExistingRestoreBranch: jest.fn(
      async (_mainRoot: string, _taskId: string, _baseSha: string) => null,
    ),
    closeOutPolicy: jest.fn(() => policy),
  };
  const service = new TaskHygieneBatchService(
    fs,
    logger,
    doctor,
    writer,
    port,
    mergedEvidence ?? null,
  );
  return { fs, port, service, logger, doctor, writer };
}

async function seedOpenRoot(
  fs: ReturnType<typeof createMockFileSystemProvider>,
) {
  for (const [folder, raw] of Object.entries(CARRIERS)) {
    await fs.writeFile(carrierPath(OPEN, folder), raw);
  }
  // Carrier-less folder with a completion artifact → adoption as `done`.
  await fs.writeFile(
    path.join(OPEN, '.ptah', 'specs', 'TASK_2026_010', 'test-report.md'),
    '# report\n',
  );
}

function snapshotOpen(
  fs: ReturnType<typeof createMockFileSystemProvider>,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, bytes] of fs.__state.files) {
    if (!key.toLowerCase().includes('.claude-worktrees'))
      out.set(key, Buffer.from(bytes).toString('base64'));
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
    port.resolveBase.mockRejectedValueOnce(
      new HygieneError('PREPARE_FAILED', 'no git'),
    );

    const planned = await service.plan(OPEN);

    expect(planned).toEqual({
      ok: false,
      error: {
        code: 'GIT_HISTORY_UNREADABLE',
        message: 'Could not read git history.',
      },
    });
  });

  it('returns HYGIENE_UNAVAILABLE with the null port', async () => {
    const fs = createMockFileSystemProvider();
    const logger = makeLogger();
    const writer = new TaskWriterService(
      fs,
      logger,
      new NoOpTaskIndexNotifier(),
      new NoOpTaskFolderVisibility(),
    );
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
    const progress: Array<{ batchId: string; done: number; total: number }> =
      [];

    const applied = await harness.service.apply(
      OPEN,
      plan.planId,
      ['repair:TASK_2026_001', 'repair:TASK_2026_003'],
      (p) => progress.push(p),
    );

    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const result = applied.value;
    expect(result.applied.map((i) => i.taskId).sort()).toEqual([
      'TASK_2026_001',
      'TASK_2026_003',
    ]);
    expect(result.applied).toHaveLength(2);
    expect(result.commitSha).toBe('c'.repeat(40));
    expect(result.batchId).toBe(STAMP);
    expect(result.closeOutRunsStarted).toBe(0);
    expect(snapshotOpen(harness.fs)).toEqual(before);
    const written = await harness.fs.readFile(
      carrierPath(WORKTREE, 'TASK_2026_001'),
    );
    expect(parseTaskFile('TASK_2026_001', written).kind).toBe('task');
    expect(
      await harness.fs.readFile(carrierPath(WORKTREE, 'TASK_2026_002')),
    ).toBe(CARRIERS.TASK_2026_002);
    expect(progress).toEqual([
      { batchId: STAMP, done: 1, total: 2 },
      { batchId: STAMP, done: 2, total: 2 },
    ]);

    expect(harness.port.commit).toHaveBeenCalledTimes(1);
    const [, paths, message] = harness.port.commit.mock.calls[0];
    expect([...paths.keys()].sort()).toEqual([
      '.ptah/specs/TASK_2026_001/task.md',
      '.ptah/specs/TASK_2026_003/task.md',
    ]);
    expect(message.split('\n')[0]).toBe(hygieneCommitSubject(STAMP));
    expect(message).toContain(
      'Ptah-Hygiene: TASK_2026_001 repair from=in_progress',
    );
    expect(message).toContain(
      'Ptah-Hygiene: TASK_2026_003 repair from=completed',
    );
    expect(harness.port.abortPrepared).not.toHaveBeenCalled();
  });

  it('adopts a carrier-less folder in the worktree with status_inferred', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);

    const applied = await harness.service.apply(OPEN, plan.planId, [
      'adopt:TASK_2026_010',
    ]);

    expect(applied.ok && applied.value.applied).toHaveLength(1);
    const raw = await harness.fs.readFile(
      carrierPath(WORKTREE, 'TASK_2026_010'),
    );
    expect(raw).toContain('status_inferred: true');
    expect(await harness.fs.exists(carrierPath(OPEN, 'TASK_2026_010'))).toBe(
      false,
    );
  });

  it('skips a row whose base carrier differs from the preview and continues the batch', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);
    harness.port.prepare.mockImplementationOnce(async () => {
      for (const [folder, raw] of Object.entries(CARRIERS)) {
        await harness.fs.writeFile(
          carrierPath(WORKTREE, folder),
          folder === 'TASK_2026_001' ? raw + 'x\n' : raw,
        );
      }
      return {
        mainRoot: OPEN,
        base: 'main',
        baseSha: 'b'.repeat(40),
        branch: `chore/task-hygiene-${STAMP}`,
        worktreePath: WORKTREE,
        stamp: STAMP,
        token: Symbol('p'),
      };
    });

    const applied = await harness.service.apply(OPEN, plan.planId, [
      'repair:TASK_2026_001',
      'repair:TASK_2026_003',
    ]);

    if (!applied.ok) throw new Error('apply failed');
    expect(applied.value.skipped).toEqual([
      expect.objectContaining({
        taskId: 'TASK_2026_001',
        reason: 'changed-since-preview',
      }),
    ]);
    expect(applied.value.applied.map((i) => i.taskId)).toEqual([
      'TASK_2026_003',
    ]);
  });

  it('reports a failing item and still commits the rest (X1.4)', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);
    const write = harness.fs.writeFile.getMockImplementation();
    harness.fs.writeFile.mockImplementation(
      async (p: string, content: string) => {
        if (
          p === carrierPath(WORKTREE, 'TASK_2026_001') &&
          content.startsWith('---')
        )
          throw new Error('disk full');
        return write ? write(p, content) : undefined;
      },
    );

    const applied = await harness.service.apply(OPEN, plan.planId, [
      'repair:TASK_2026_001',
      'repair:TASK_2026_003',
    ]);

    if (!applied.ok) throw new Error('apply failed');
    expect(applied.value.failed).toEqual([
      expect.objectContaining({
        taskId: 'TASK_2026_001',
        reason: 'write-failed',
      }),
    ]);
    expect(applied.value.applied.map((i) => i.taskId)).toEqual([
      'TASK_2026_003',
    ]);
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
    const capped = applied.value.skipped.filter(
      (s) => s.reason === 'queue-cap',
    );
    expect(capped).toHaveLength(1);
    const terminalApplied = applied.value.applied.filter(
      (a) => a.taskId !== 'TASK_2026_001',
    );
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
      mainRoot: OPEN,
      base: 'main',
      baseSha: 'b'.repeat(40),
      branch: `chore/task-hygiene-${STAMP}`,
      worktreePath: WORKTREE,
      stamp: STAMP,
      token: Symbol('p'),
    }));

    const applied = await harness.service.apply(OPEN, plan.planId, [
      'repair:TASK_2026_001',
    ]);

    expect(applied.ok && applied.value.commitSha).toBeNull();
    expect(harness.port.commit).not.toHaveBeenCalled();
    expect(harness.port.abortPrepared).toHaveBeenCalledTimes(1);
    expect(harness.port.discardCommitted).not.toHaveBeenCalled();
  });

  it('does not even prepare when no known row is selected', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);

    const applied = await harness.service.apply(OPEN, plan.planId, [
      'repair:nope',
    ]);

    expect(applied.ok && applied.value.skipped).toEqual([
      expect.objectContaining({ rowId: 'repair:nope', reason: 'unknown-row' }),
    ]);
    expect(harness.port.prepare).not.toHaveBeenCalled();
  });

  it('on commit failure moves applied rows to failed and calls abortPrepared only', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);
    harness.port.commit.mockRejectedValueOnce(
      new HygieneError('COMMIT_FAILED', 'hook rejected'),
    );

    const applied = await harness.service.apply(OPEN, plan.planId, [
      'repair:TASK_2026_001',
    ]);

    if (!applied.ok) throw new Error('apply failed');
    expect(applied.value.commitSha).toBeNull();
    expect(applied.value.applied).toEqual([]);
    expect(applied.value.failed).toEqual([
      expect.objectContaining({
        taskId: 'TASK_2026_001',
        reason: 'commit-failed',
      }),
    ]);
    expect(harness.port.abortPrepared).toHaveBeenCalledTimes(1);
    expect(harness.port.discardCommitted).not.toHaveBeenCalled();
  });

  it('reports a refused rollback as a failed item naming the worktree without claiming which part is left', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);
    harness.port.commit.mockRejectedValueOnce(
      new HygieneError('COMMIT_FAILED', 'x'),
    );
    harness.port.abortPrepared.mockRejectedValueOnce(
      new HygieneError('DISCARD_REFUSED', 'moved', 'branch-at-base'),
    );

    const applied = await harness.service.apply(OPEN, plan.planId, [
      'repair:TASK_2026_001',
    ]);

    if (!applied.ok) throw new Error('apply failed');
    expect(applied.value.failed).toContainEqual(
      expect.objectContaining({
        reason: 'rollback-refused',
        message: expect.stringContaining(WORKTREE),
      }),
    );
    const item = applied.value.failed.find(
      (f) => f.reason === 'rollback-refused',
    );
    // The guard can refuse after the worktree is gone, so the item names
    // both the worktree and the branch instead of asserting the worktree stays.
    expect(item?.message).toContain(
      'or its branch could not be fully removed; finish by hand.',
    );
  });

  it('refuses an unknown or already used plan', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);
    await harness.service.apply(OPEN, plan.planId, ['repair:TASK_2026_001']);

    const again = await harness.service.apply(OPEN, plan.planId, [
      'repair:TASK_2026_001',
    ]);

    expect(!again.ok && again.error.code).toBe('PLAN_NOT_FOUND');
  });

  it('refuses an expired plan', async () => {
    const harness = makeHarness();
    const plan = await planned(harness);
    (Date.now as jest.Mock).mockReturnValue(STAMP_AT + 16 * 60_000);

    const applied = await harness.service.apply(OPEN, plan.planId, [
      'repair:TASK_2026_001',
    ]);

    expect(!applied.ok && applied.error.code).toBe('PLAN_NOT_FOUND');
  });
});

describe('TaskHygieneBatchService.undo and diff', () => {
  async function committed(harness: ReturnType<typeof makeHarness>) {
    await seedOpenRoot(harness.fs);
    const plan = await harness.service.plan(OPEN);
    if (!plan.ok) throw new Error('plan failed');
    const applied = await harness.service.apply(OPEN, plan.value.planId, [
      'repair:TASK_2026_001',
    ]);
    if (!applied.ok) throw new Error('apply failed');
    return applied.value;
  }

  it('undo calls discardCommitted with the recorded sha', async () => {
    const harness = makeHarness();
    const result = await committed(harness);

    const undone = await harness.service.undo(OPEN, result.batchId);

    expect(undone).toEqual({
      ok: true,
      value: { batchId: STAMP, commitSha: 'c'.repeat(40) },
    });
    expect(harness.port.discardCommitted).toHaveBeenCalledWith({
      mainRoot: OPEN,
      stamp: STAMP,
      commitSha: 'c'.repeat(40),
    });
  });

  it('after a restart, re-derives the batch with describeBatch', async () => {
    const harness = makeHarness();
    const fresh = new TaskHygieneBatchService(
      harness.fs,
      makeLogger(),
      harness.doctor,
      harness.writer,
      harness.port,
    );

    const undone = await fresh.undo(OPEN, STAMP);

    expect(undone.ok).toBe(true);
    expect(harness.port.describeBatch).toHaveBeenCalledWith(OPEN, STAMP);
    expect(harness.port.discardCommitted).toHaveBeenCalledTimes(1);
  });

  it('hides Undo for a published batch', async () => {
    const harness = makeHarness();
    harness.port.describeBatch.mockResolvedValueOnce({
      commitSha: 'c'.repeat(40),
      baseSha: 'b'.repeat(40),
      worktreePath: WORKTREE,
      published: true,
      subject: hygieneCommitSubject(STAMP),
      trailers: ['TASK_2026_001 repair from=in_progress'],
    });

    const undone = await harness.service.undo(OPEN, STAMP);

    expect(!undone.ok && undone.error.code).toBe('UNDO_UNAVAILABLE');
    expect(harness.port.discardCommitted).not.toHaveBeenCalled();
  });

  it('refuses a branch whose commit is not host-shaped (subject or trailers)', async () => {
    const harness = makeHarness();
    harness.port.describeBatch.mockResolvedValueOnce({
      commitSha: 'c'.repeat(40),
      baseSha: 'b'.repeat(40),
      worktreePath: WORKTREE,
      published: false,
      subject: 'feat: something else',
      trailers: ['TASK_2026_001 repair from=in_progress'],
    });
    harness.port.describeBatch.mockResolvedValueOnce({
      commitSha: 'c'.repeat(40),
      baseSha: 'b'.repeat(40),
      worktreePath: WORKTREE,
      published: false,
      subject: hygieneCommitSubject(STAMP),
      trailers: [],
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
      new HygieneError(
        'DISCARD_REFUSED',
        'The worktree has changes.',
        'clean-worktree',
      ),
    );

    const undone = await harness.service.undo(OPEN, STAMP);

    expect(undone).toEqual({
      ok: false,
      error: {
        code: 'DISCARD_REFUSED',
        message: 'The worktree has changes.',
        guard: 'clean-worktree',
      },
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
      commitSha: 'c'.repeat(40),
      baseSha: 'b'.repeat(40),
      worktreePath: null,
      published: true,
      subject: hygieneCommitSubject(STAMP),
      trailers: ['TASK_2026_001 repair from=in_progress'],
    });

    const diff = await harness.service.diff(OPEN, STAMP);

    expect(diff).toEqual({
      ok: true,
      value: {
        files: [{ path: '.ptah/specs/x/task.md', patch: '+x' }],
        truncated: false,
      },
    });
  });
});

describe('TaskHygieneBatchService.restore (0e.9, F9.2)', () => {
  it('cancelled + valid trailer restores prior status, removes archived and clears superseded_by', async () => {
    const { fs, port, service } = makeHarness();
    const retiredRaw = [
      '---',
      'id: TASK_2026_050',
      'status: cancelled',
      'title: Retired task',
      'labels:',
      '  - backend',
      '  - archived',
      'superseded_by: TASK_2026_060',
      '---',
      'Body stays intact.',
      '',
    ].join('\n');
    port.prepare.mockImplementationOnce(async () => {
      await fs.writeFile(carrierPath(WORKTREE, 'TASK_2026_050'), retiredRaw);
      return {
        mainRoot: OPEN,
        base: 'main',
        baseSha: 'b'.repeat(40),
        branch: `chore/task-hygiene-${STAMP}`,
        worktreePath: WORKTREE,
        stamp: STAMP,
        token: Symbol('r'),
      };
    });
    port.latestHygieneTrailer.mockResolvedValueOnce({
      commitSha: 'd'.repeat(40),
      kind: 'superseded',
      fromStatus: 'in_progress',
    });

    const res = await service.restore(OPEN, 'TASK_2026_050');

    expect(res).toEqual({
      ok: true,
      value: {
        taskId: 'TASK_2026_050',
        status: 'in_progress',
        statusInferred: false,
        targetBranch: `chore/task-hygiene-${STAMP}`,
        targetWorktree: WORKTREE,
        commitSha: 'c'.repeat(40),
      },
    });
    expect(port.latestHygieneTrailer).toHaveBeenCalledWith(
      OPEN,
      'TASK_2026_050',
      'b'.repeat(40),
    );
    const updated = await fs.readFile(carrierPath(WORKTREE, 'TASK_2026_050'));
    const parsed = parseTaskFile('TASK_2026_050', updated);
    expect(parsed.kind).toBe('task');
    if (parsed.kind !== 'task') return;
    expect(parsed.task.status).toBe('in_progress');
    expect(parsed.task.labels).toEqual(['backend']);
    expect(parsed.task).not.toHaveProperty('supersededBy');
    expect(parsed.task).not.toHaveProperty('archived');
    expect(updated.endsWith('Body stays intact.\n')).toBe(true);
    expect(port.commit).toHaveBeenCalledWith(
      expect.anything(),
      new Map([['.ptah/specs/TASK_2026_050/task.md', updated]]),
      expect.stringContaining(
        'Ptah-Hygiene: TASK_2026_050 restore from=cancelled',
      ),
    );
  });

  it('cancelled without trailer (or with invalid fromStatus) restores to backlog with statusInferred: true', async () => {
    const { fs, port, service } = makeHarness();
    const retiredRaw = [
      '---',
      'id: TASK_2026_051',
      'status: cancelled',
      'title: Retired without trailer',
      'labels:',
      '  - archived',
      '---',
      'Body.',
      '',
    ].join('\n');
    port.prepare.mockImplementationOnce(async () => {
      await fs.writeFile(carrierPath(WORKTREE, 'TASK_2026_051'), retiredRaw);
      return {
        mainRoot: OPEN,
        base: 'main',
        baseSha: 'b'.repeat(40),
        branch: `chore/task-hygiene-${STAMP}`,
        worktreePath: WORKTREE,
        stamp: STAMP,
        token: Symbol('r1'),
      };
    });
    port.latestHygieneTrailer.mockResolvedValueOnce(null);

    const first = await service.restore(OPEN, 'TASK_2026_051');

    expect(first).toEqual({
      ok: true,
      value: {
        taskId: 'TASK_2026_051',
        status: 'backlog',
        statusInferred: true,
        targetBranch: `chore/task-hygiene-${STAMP}`,
        targetWorktree: WORKTREE,
        commitSha: 'c'.repeat(40),
      },
    });
    const updated = await fs.readFile(carrierPath(WORKTREE, 'TASK_2026_051'));
    const parsed = parseTaskFile('TASK_2026_051', updated);
    expect(parsed.kind === 'task' && parsed.task.status).toBe('backlog');
    expect(parsed.kind === 'task' && parsed.task.labels).toEqual([]);
    expect(updated).not.toContain('labels:');
    expect(updated).toContain('status_inferred: true');

    // Invalid fromStatus in trailer is also treated as null.
    port.prepare.mockImplementationOnce(async () => {
      await fs.writeFile(carrierPath(WORKTREE, 'TASK_2026_051'), retiredRaw);
      return {
        mainRoot: OPEN,
        base: 'main',
        baseSha: 'b'.repeat(40),
        branch: `chore/task-hygiene-20261206-101113`,
        worktreePath: WORKTREE,
        stamp: '20261206-101113',
        token: Symbol('r2'),
      };
    });
    port.latestHygieneTrailer.mockResolvedValueOnce({
      commitSha: 'e'.repeat(40),
      kind: 'merged',
      fromStatus: 'bogus_status',
    });

    const second = await service.restore(OPEN, 'TASK_2026_051');
    expect(second).toEqual({
      ok: true,
      value: {
        taskId: 'TASK_2026_051',
        status: 'backlog',
        statusInferred: true,
        targetBranch: 'chore/task-hygiene-20261206-101113',
        targetWorktree: WORKTREE,
        commitSha: 'c'.repeat(40),
      },
    });
  });

  it('non-cancelled archived carrier (e.g. in_review) removes archived label and leaves status unchanged', async () => {
    const { fs, port, service } = makeHarness();
    const archiveOnlyRaw = [
      '---',
      'id: TASK_2026_052',
      'status: in_review',
      'title: Manually archived in_review',
      'labels:',
      '  - archived',
      '---',
      'Body.',
      '',
    ].join('\n');
    port.prepare.mockImplementationOnce(async () => {
      await fs.writeFile(
        carrierPath(WORKTREE, 'TASK_2026_052'),
        archiveOnlyRaw,
      );
      return {
        mainRoot: OPEN,
        base: 'main',
        baseSha: 'b'.repeat(40),
        branch: `chore/task-hygiene-${STAMP}`,
        worktreePath: WORKTREE,
        stamp: STAMP,
        token: Symbol('r3'),
      };
    });

    const res = await service.restore(OPEN, 'TASK_2026_052');

    expect(res).toEqual({
      ok: true,
      value: {
        taskId: 'TASK_2026_052',
        status: 'in_review',
        statusInferred: false,
        targetBranch: `chore/task-hygiene-${STAMP}`,
        targetWorktree: WORKTREE,
        commitSha: 'c'.repeat(40),
      },
    });
    expect(port.latestHygieneTrailer).not.toHaveBeenCalled();
    const updated = await fs.readFile(carrierPath(WORKTREE, 'TASK_2026_052'));
    const parsed = parseTaskFile('TASK_2026_052', updated);
    expect(parsed.kind).toBe('task');
    if (parsed.kind !== 'task') return;
    expect(parsed.task.status).toBe('in_review');
    expect(parsed.task).not.toHaveProperty('archived');
  });

  it('aborts the prepared worktree when task is missing or not retired', async () => {
    const { port, service } = makeHarness();

    const missing = await service.restore(OPEN, 'TASK_2026_404');
    expect(!missing.ok && missing.error.code).toBe('SCAN_FAILED');
    expect(port.abortPrepared).toHaveBeenCalledTimes(1);
    expect(port.commit).not.toHaveBeenCalled();

    // TASK_2026_005 is canonical backlog, neither archived nor superseded.
    const notRetired = await service.restore(OPEN, 'TASK_2026_005');
    expect(!notRetired.ok && notRetired.error.code).toBe('SCAN_FAILED');
    expect(port.abortPrepared).toHaveBeenCalledTimes(2);
  });

  it('recognizes and strips trimmed/upper-case archived labels ("archived ", "ARCHIVED") while keeping other labels', async () => {
    for (const [idx, variant] of ['archived ', 'ARCHIVED'].entries()) {
      const { fs, port, service } = makeHarness();
      const taskId = `TASK_2026_05${idx + 5}`;
      const stamp = `20261206-10111${idx + 2}`;
      const raw = [
        '---',
        `id: ${taskId}`,
        'status: cancelled',
        'title: Trimmed or upper archived',
        'labels:',
        '  - ops',
        `  - "${variant}"`,
        '---',
        'Body.',
        '',
      ].join('\n');
      port.prepare.mockImplementationOnce(async () => {
        await fs.writeFile(carrierPath(WORKTREE, taskId), raw);
        return {
          mainRoot: OPEN,
          base: 'main',
          baseSha: 'e'.repeat(40),
          branch: `chore/task-hygiene-${stamp}`,
          worktreePath: WORKTREE,
          stamp,
          token: Symbol(`r-var-${idx}`),
        };
      });
      port.latestHygieneTrailer.mockResolvedValueOnce({
        commitSha: 'f'.repeat(40),
        kind: 'merged',
        fromStatus: 'in_review',
      });

      const res = await service.restore(OPEN, taskId);
      expect(res).toEqual({
        ok: true,
        value: {
          taskId,
          status: 'in_review',
          statusInferred: false,
          targetBranch: `chore/task-hygiene-${stamp}`,
          targetWorktree: WORKTREE,
          commitSha: 'c'.repeat(40),
        },
      });
      expect(port.latestHygieneTrailer).toHaveBeenCalledWith(
        OPEN,
        taskId,
        'e'.repeat(40),
      );
      const updated = await fs.readFile(carrierPath(WORKTREE, taskId));
      const parsed = parseTaskFile(taskId, updated);
      expect(parsed.kind).toBe('task');
      if (parsed.kind !== 'task') return;
      expect(parsed.task.labels).toEqual(['ops']);
      expect(parsed.task).not.toHaveProperty('archived');
      expect(updated).toContain('labels:');
    }
  });

  it('preserves unrelated labels on restore when only superseded_by was set', async () => {
    const { fs, port, service } = makeHarness();
    const raw = [
      '---',
      'id: TASK_2026_058',
      'status: cancelled',
      'title: Superseded only with unrelated labels',
      'labels:',
      '  - ops',
      '  - backend',
      'superseded_by: TASK_2026_060',
      '---',
      'Body.',
      '',
    ].join('\n');
    port.prepare.mockImplementationOnce(async () => {
      await fs.writeFile(carrierPath(WORKTREE, 'TASK_2026_058'), raw);
      return {
        mainRoot: OPEN,
        base: 'main',
        baseSha: 'b'.repeat(40),
        branch: `chore/task-hygiene-${STAMP}`,
        worktreePath: WORKTREE,
        stamp: STAMP,
        token: Symbol('r-sup-only'),
      };
    });
    port.latestHygieneTrailer.mockResolvedValueOnce(null);

    const res = await service.restore(OPEN, 'TASK_2026_058');
    expect(res).toEqual({
      ok: true,
      value: {
        taskId: 'TASK_2026_058',
        status: 'backlog',
        statusInferred: true,
        targetBranch: `chore/task-hygiene-${STAMP}`,
        targetWorktree: WORKTREE,
        commitSha: 'c'.repeat(40),
      },
    });
    const updated = await fs.readFile(carrierPath(WORKTREE, 'TASK_2026_058'));
    const parsed = parseTaskFile('TASK_2026_058', updated);
    expect(parsed.kind).toBe('task');
    if (parsed.kind !== 'task') return;
    expect(parsed.task.labels).toEqual(['ops', 'backend']);
    expect(parsed.task).not.toHaveProperty('supersededBy');
    expect(updated).toContain('labels:');
  });

  it('refuses to rewrite a carrier with malformed labels during restore and aborts the worktree', async () => {
    const { fs, port, service } = makeHarness();
    const malformedRaw = [
      '---',
      'id: TASK_2026_059',
      'status: cancelled',
      'title: Malformed labels',
      'labels: [ops, 42]',
      'superseded_by: TASK_2026_060',
      '---',
      'Body.',
      '',
    ].join('\n');
    port.prepare.mockImplementationOnce(async () => {
      await fs.writeFile(carrierPath(WORKTREE, 'TASK_2026_059'), malformedRaw);
      return {
        mainRoot: OPEN,
        base: 'main',
        baseSha: 'b'.repeat(40),
        branch: `chore/task-hygiene-${STAMP}`,
        worktreePath: WORKTREE,
        stamp: STAMP,
        token: Symbol('r-malformed'),
      };
    });

    const res = await service.restore(OPEN, 'TASK_2026_059');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('SCAN_FAILED');
      expect(res.error.message).toContain('non-string');
    }
    expect(port.abortPrepared).toHaveBeenCalledTimes(1);
    expect(port.commit).not.toHaveBeenCalled();
    expect(await fs.readFile(carrierPath(WORKTREE, 'TASK_2026_059'))).toBe(
      malformedRaw,
    );
  });

  it('returns an existing restore branch receipt for (task, base) without creating a new branch, and creates a new branch once deleted (r3 B)', async () => {
    const { fs, port, service } = makeHarness();
    const retiredRaw = [
      '---',
      'id: TASK_2026_060',
      'status: cancelled',
      'title: Retired task for re-restore',
      'labels:',
      '  - archived',
      '---',
      'Body.',
      '',
    ].join('\n');
    const restoredCarrier = [
      '---',
      'id: TASK_2026_060',
      'status: in_review',
      'title: Retired task for re-restore',
      '---',
      'Body.',
      '',
    ].join('\n');
    const existingBranch = {
      stamp: STAMP,
      branch: `chore/task-hygiene-${STAMP}`,
      commitSha: 'c'.repeat(40),
      baseSha: 'b'.repeat(40),
      worktreePath: WORKTREE,
      carrierText: restoredCarrier,
    };

    // Case 1: restore branch already exists in git (e.g. re-restore or after restart) -> reuse it.
    port.findExistingRestoreBranch.mockResolvedValueOnce(existingBranch);
    const reused = await service.restore(
      OPEN,
      'TASK_2026_060',
      'op-re-restore-1',
    );

    expect(reused).toEqual({
      ok: true,
      value: {
        taskId: 'TASK_2026_060',
        status: 'in_review',
        statusInferred: false,
        targetBranch: existingBranch.branch,
        targetWorktree: WORKTREE,
        commitSha: existingBranch.commitSha,
      },
    });
    expect(port.prepare).not.toHaveBeenCalled();
    expect(port.commit).not.toHaveBeenCalled();

    // Case 2: the user deleted the unmerged hygiene branch -> git reports null -> create a new branch.
    port.findExistingRestoreBranch.mockResolvedValueOnce(null);
    const stamp2 = '20261206-101113';
    const wt2 = hygieneWorktreePath(OPEN, stamp2);
    port.prepare.mockImplementationOnce(async () => {
      await fs.writeFile(carrierPath(wt2, 'TASK_2026_060'), retiredRaw);
      return {
        mainRoot: OPEN,
        base: 'main',
        baseSha: 'b'.repeat(40),
        branch: `chore/task-hygiene-${stamp2}`,
        worktreePath: wt2,
        stamp: stamp2,
        token: Symbol('r-replacement'),
      };
    });
    port.latestHygieneTrailer.mockResolvedValueOnce({
      commitSha: 'd'.repeat(40),
      kind: 'merged',
      fromStatus: 'in_review',
    });
    port.commit.mockResolvedValueOnce({ commitSha: 'e'.repeat(40) });

    const replaced = await service.restore(
      OPEN,
      'TASK_2026_060',
      'op-re-restore-2',
    );

    expect(replaced).toEqual({
      ok: true,
      value: {
        taskId: 'TASK_2026_060',
        status: 'in_review',
        statusInferred: false,
        targetBranch: `chore/task-hygiene-${stamp2}`,
        targetWorktree: wt2,
        commitSha: 'e'.repeat(40),
      },
    });
    expect(port.prepare).toHaveBeenCalledTimes(1);
    expect(port.commit).toHaveBeenCalledTimes(1);
  });

  it('deduplicates a timeout-then-retry with the same requestId so only one branch is created (r3 C)', async () => {
    const { fs, port, service } = makeHarness();
    const retiredRaw = [
      '---',
      'id: TASK_2026_061',
      'status: cancelled',
      'title: Timeout retry task',
      'labels:',
      '  - archived',
      '---',
      'Body.',
      '',
    ].join('\n');
    port.prepare.mockImplementationOnce(async () => {
      await fs.writeFile(carrierPath(WORKTREE, 'TASK_2026_061'), retiredRaw);
      return {
        mainRoot: OPEN,
        base: 'main',
        baseSha: 'b'.repeat(40),
        branch: `chore/task-hygiene-${STAMP}`,
        worktreePath: WORKTREE,
        stamp: STAMP,
        token: Symbol('r-timeout'),
      };
    });
    port.latestHygieneTrailer.mockResolvedValueOnce({
      commitSha: 'd'.repeat(40),
      kind: 'merged',
      fromStatus: 'in_review',
    });

    // First call commits on the host (imagine transport timed out before the reply reached the renderer).
    const first = await service.restore(OPEN, 'TASK_2026_061', 'req-timeout-1');
    expect(first.ok).toBe(true);
    expect(port.prepare).toHaveBeenCalledTimes(1);
    expect(port.commit).toHaveBeenCalledTimes(1);

    // Retry arrives with the same requestId (even if baseSha moved forward on main meanwhile).
    port.resolveBase.mockResolvedValueOnce({
      mainRoot: OPEN,
      base: 'main',
      baseSha: '9'.repeat(40),
    });
    port.describeBatch.mockResolvedValueOnce({
      commitSha: 'c'.repeat(40),
      baseSha: 'b'.repeat(40),
      worktreePath: WORKTREE,
      published: false,
      subject: hygieneCommitSubject(STAMP),
      trailers: ['TASK_2026_061 restore from=cancelled'],
    });

    const retried = await service.restore(
      OPEN,
      'TASK_2026_061',
      'req-timeout-1',
    );

    expect(retried).toEqual(first);
    expect(port.prepare).toHaveBeenCalledTimes(1);
    expect(port.commit).toHaveBeenCalledTimes(1);

    // If the branch was actually deleted before retry, describeBatch returns null and a fresh branch is created.
    port.describeBatch.mockResolvedValueOnce(null);
    port.findExistingRestoreBranch.mockResolvedValueOnce(null);
    const stamp2 = '20261206-101114';
    const wt2 = hygieneWorktreePath(OPEN, stamp2);
    port.prepare.mockImplementationOnce(async () => {
      await fs.writeFile(carrierPath(wt2, 'TASK_2026_061'), retiredRaw);
      return {
        mainRoot: OPEN,
        base: 'main',
        baseSha: 'b'.repeat(40),
        branch: `chore/task-hygiene-${stamp2}`,
        worktreePath: wt2,
        stamp: stamp2,
        token: Symbol('r-after-delete'),
      };
    });
    port.commit.mockResolvedValueOnce({ commitSha: 'f'.repeat(40) });

    const recreated = await service.restore(
      OPEN,
      'TASK_2026_061',
      'req-timeout-1',
    );
    expect(recreated.ok).toBe(true);
    if (recreated.ok) {
      expect(recreated.value.targetBranch).toBe(`chore/task-hygiene-${stamp2}`);
      expect(recreated.value.commitSha).toBe('f'.repeat(40));
    }
    expect(port.prepare).toHaveBeenCalledTimes(2);
    expect(port.commit).toHaveBeenCalledTimes(2);
  });
});

describe('TaskHygieneBatchService retirement rows (0e.1-0e.4, 0e.10, 0e.11, F9.1)', () => {
  function evidenceOf(
    entries: Array<[string, GitTaskEvidence]>,
    commitsRead = 42,
  ): { read: jest.Mock<Promise<GitEvidenceReadResult>, [string]> } {
    return {
      read: jest.fn(async (_root: string): Promise<GitEvidenceReadResult> => ({
        ok: true as const,
        snapshot: {
          base: 'main',
          baseSha: 'b'.repeat(40),
          commitsRead,
          byTask: new Map(entries.map(([id, ev]) => [id.toUpperCase(), ev])),
        },
      })),
    };
  }

  it.each([false, true])(
    'plans and applies cancelled + archived retirement with an optional strong-merged successor (known=%s)',
    async (known) => {
      const strongInReview = [
        '---',
        'id: TASK_2026_100',
        'status: in_review',
        'title: Strong merged review',
        'created: 2026-10-01T00:00:00.000Z',
        'labels:',
        '  - backend',
        '---',
        'Review body stays verbatim.',
        '',
      ].join('\n');
      const weakBacklog = [
        '---',
        'id: TASK_2026_101',
        'status: backlog',
        'title: Weak merged backlog',
        'created: 2026-09-01T00:00:00.000Z',
        '---',
        'Weak body.',
        '',
      ].join('\n');
      const supersededOld = [
        '---',
        'id: TASK_2026_102',
        'status: backlog',
        'title: Superseded backlog',
        'created: 2026-08-01T00:00:00.000Z',
        '---',
        'Old body.',
        '',
      ].join('\n');
      const successor = [
        '---',
        'id: TASK_2026_105',
        'status: in_progress',
        'title: Newer successor',
        'created: 2026-11-01T00:00:00.000Z',
        'duplicates:',
        '  - TASK_2026_102',
        ...(known ? ['  - TASK_2026_100'] : []),
        '---',
        'Successor body.',
        '',
      ].join('\n');
      const artifactContradicted = [
        '---',
        'id: TASK_2026_103',
        'status: backlog',
        'title: Artifacts contradict backlog',
        'created: 2026-07-01T00:00:00.000Z',
        '---',
        'Artifacts body.',
        '',
      ].join('\n');
      const oldNoEvidence = [
        '---',
        'id: TASK_2026_104',
        'status: backlog',
        'title: Very old but no evidence',
        'created: 2025-01-01T00:00:00.000Z',
        '---',
        'Age alone never retires.',
        '',
      ].join('\n');
      const alreadyArchived = [
        '---',
        'id: TASK_2026_106',
        'status: in_review',
        'title: Already archived',
        'labels:',
        '  - archived',
        '---',
        '',
      ].join('\n');

      const commitStrong = {
        shortSha: '1234567',
        date: '2026-11-10',
        subject: 'feat: land TASK_2026_100',
        prNumber: 1700,
        kind: 'implementation' as const,
      };
      const commitWeak = {
        shortSha: '7654321',
        date: '2026-11-05',
        subject: 'chore: mention TASK_2026_101 in body',
        prNumber: null,
        kind: 'implementation' as const,
      };

      const mergedEvidence = evidenceOf([
        [
          'TASK_2026_100',
          {
            taskId: 'TASK_2026_100',
            verdict: 'merged',
            strength: 'strong',
            commits: [commitStrong],
            mergedBy: commitStrong,
          },
        ],
        [
          'TASK_2026_101',
          {
            taskId: 'TASK_2026_101',
            verdict: 'merged',
            strength: 'weak',
            commits: [commitWeak],
            mergedBy: commitWeak,
          },
        ],
        [
          'TASK_2026_106',
          {
            taskId: 'TASK_2026_106',
            verdict: 'merged',
            strength: 'strong',
            commits: [commitStrong],
            mergedBy: commitStrong,
          },
        ],
      ]);

      const { fs, port, service } = makeHarness(
        { queueCap: 10, hookEnabled: true },
        mergedEvidence,
      );
      const seedFiles: Record<string, string> = {
        TASK_2026_100: strongInReview,
        TASK_2026_101: weakBacklog,
        TASK_2026_102: supersededOld,
        TASK_2026_103: artifactContradicted,
        TASK_2026_104: oldNoEvidence,
        TASK_2026_105: successor,
        TASK_2026_106: alreadyArchived,
      };
      for (const [id, raw] of Object.entries(seedFiles)) {
        await fs.writeFile(carrierPath(OPEN, id), raw);
      }
      await fs.writeFile(
        path.join(OPEN, '.ptah', 'specs', 'TASK_2026_103', 'test-report.md'),
        '# passed\n',
      );
      fs.writeFile.mockClear();

      const planned = await service.plan(OPEN);
      expect(planned.ok).toBe(true);
      if (!planned.ok) return;

      // 0e.3: preview never mutates anything.
      expect(fs.writeFile).not.toHaveBeenCalled();
      expect(port.prepare).not.toHaveBeenCalled();
      expect(planned.value.commitsRead).toBe(42);
      // All retirement rows defaultSelected: false -> 0 default close-out runs.
      expect(planned.value.plannedCloseOutRuns).toBe(0);

      // Age-only task (104), successor (105) and already-archived (106) are not candidates.
      // Remaining candidates ordered oldest-first by ageDays: 103 (Jul), 102 (Aug), 101 (Sep), 100 (Oct).
      expect(planned.value.rows.map((r) => r.id)).toEqual([
        'artifacts:TASK_2026_103',
        'superseded:TASK_2026_102',
        'merged:TASK_2026_101',
        'merged:TASK_2026_100',
      ]);
      expect(
        planned.value.rows.every(
          (r) => r.defaultSelected === false && r.proposedText === null,
        ),
      ).toBe(true);

      const strongRow = planned.value.rows.find(
        (r) => r.id === 'merged:TASK_2026_100',
      );
      expect(strongRow).toMatchObject({
        kind: 'merged',
        changes: [
          'status: in_review → cancelled',
          ...(known ? ['+ superseded_by: TASK_2026_105'] : []),
          '+ archive tag',
        ],
        becomesTerminal: true,
        defaultSelected: false,
        proposedText: null,
        evidence: {
          kind: 'merged',
          strength: 'strong',
          shortSha: '1234567',
          prNumber: 1700,
        },
      });

      const weakRow = planned.value.rows.find(
        (r) => r.id === 'merged:TASK_2026_101',
      );
      expect(weakRow).toMatchObject({
        kind: 'merged',
        changes: ['status: backlog → cancelled', '+ archive tag'],
        becomesTerminal: true,
        evidence: {
          kind: 'merged',
          strength: 'weak',
          shortSha: '7654321',
          prNumber: null,
        },
      });

      const supRow = planned.value.rows.find(
        (r) => r.id === 'superseded:TASK_2026_102',
      );
      expect(supRow).toMatchObject({
        kind: 'superseded',
        changes: [
          'status: backlog → cancelled',
          '+ superseded_by: TASK_2026_105',
          '+ archive tag',
        ],
        becomesTerminal: true,
        evidence: {
          kind: 'superseded',
          supersededBy: 'TASK_2026_105',
          supersededByTitle: 'Newer successor',
          relation: 'duplicates',
        },
      });

      const artRow = planned.value.rows.find(
        (r) => r.id === 'artifacts:TASK_2026_103',
      );
      expect(artRow).toMatchObject({
        kind: 'artifacts',
        changes: ['status: backlog → cancelled', '+ archive tag'],
        becomesTerminal: true,
        evidence: { kind: 'artifacts', artifacts: ['test-report.md'] },
      });

      // Apply only a deselected subset: strong-merged (100) + superseded (102); skip 101 and 103.
      port.prepare.mockImplementationOnce(async () => {
        for (const [id, raw] of Object.entries(seedFiles)) {
          await fs.writeFile(carrierPath(WORKTREE, id), raw);
        }
        return {
          mainRoot: OPEN,
          base: 'main',
          baseSha: 'b'.repeat(40),
          branch: `chore/task-hygiene-${STAMP}`,
          worktreePath: WORKTREE,
          stamp: STAMP,
          token: Symbol('ret'),
        };
      });
      const beforeOpen = snapshotOpen(fs);

      const applied = await service.apply(OPEN, planned.value.planId, [
        'merged:TASK_2026_100',
        'superseded:TASK_2026_102',
      ]);

      expect(applied.ok).toBe(true);
      if (!applied.ok) return;
      expect(applied.value.applied.map((a) => a.rowId)).toEqual([
        'merged:TASK_2026_100',
        'superseded:TASK_2026_102',
      ]);
      // Open checkout untouched; no folder deleted or moved (0e.10).
      expect(snapshotOpen(fs)).toEqual(beforeOpen);
      expect(fs.delete).not.toHaveBeenCalled();
      expect(fs.rename).not.toHaveBeenCalled();

      // Strong-merged in_review: status cancelled, archive label added, body preserved (U-P4-1, 0e.4).
      const strongWritten = await fs.readFile(
        carrierPath(WORKTREE, 'TASK_2026_100'),
      );
      const strongParsed = parseTaskFile('TASK_2026_100', strongWritten);
      expect(strongParsed.kind).toBe('task');
      if (strongParsed.kind === 'task') {
        expect(strongParsed.task.status).toBe('cancelled');
        expect(strongParsed.task.labels).toEqual(['backend', 'archived']);
        expect(strongParsed.task.archived).toBe(true);
        expect(strongParsed.task.supersededBy).toBe(
          known ? 'TASK_2026_105' : undefined,
        );
      }
      expect(strongWritten.endsWith('Review body stays verbatim.\n')).toBe(
        true,
      );

      // Superseded: status cancelled, superseded_by set, archive label added, body preserved (0e.4).
      const supWritten = await fs.readFile(
        carrierPath(WORKTREE, 'TASK_2026_102'),
      );
      const supParsed = parseTaskFile('TASK_2026_102', supWritten);
      expect(supParsed.kind).toBe('task');
      if (supParsed.kind === 'task') {
        expect(supParsed.task.status).toBe('cancelled');
        expect(supParsed.task.supersededBy).toBe('TASK_2026_105');
        expect(supParsed.task.labels).toEqual(['archived']);
        expect(supParsed.task.archived).toBe(true);
      }
      expect(supWritten.endsWith('Old body.\n')).toBe(true);

      // Deselected rows stay untouched in the worktree too.
      expect(await fs.readFile(carrierPath(WORKTREE, 'TASK_2026_101'))).toBe(
        weakBacklog,
      );

      // Trailers record prior status for every retirement row so restore returns it.
      expect(port.commit).toHaveBeenCalledWith(
        expect.anything(),
        new Map([
          ['.ptah/specs/TASK_2026_100/task.md', strongWritten],
          ['.ptah/specs/TASK_2026_102/task.md', supWritten],
        ]),
        expect.stringContaining(
          'Ptah-Hygiene: TASK_2026_100 merged from=in_review',
        ),
      );
      expect(port.commit).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.stringContaining(
          'Ptah-Hygiene: TASK_2026_102 superseded from=backlog',
        ),
      );
    },
  );

  it('excludes retired rows from queueCap while capping non-retired terminal rows in a mixed batch (Finding 3)', async () => {
    const commitStrong = {
      shortSha: 'aaaa111',
      date: '2026-11-10',
      subject: 'feat: TASK_2026_200',
      prNumber: 1,
      kind: 'implementation' as const,
    };
    const commitWeak = {
      shortSha: 'bbbb222',
      date: '2026-11-10',
      subject: 'fix: mention',
      prNumber: null,
      kind: 'implementation' as const,
    };
    const mergedEvidence = evidenceOf([
      [
        'TASK_2026_200',
        {
          taskId: 'TASK_2026_200',
          verdict: 'merged',
          strength: 'strong',
          commits: [commitStrong],
          mergedBy: commitStrong,
        },
      ],
      [
        'TASK_2026_201',
        {
          taskId: 'TASK_2026_201',
          verdict: 'merged',
          strength: 'weak',
          commits: [commitWeak],
          mergedBy: commitWeak,
        },
      ],
      [
        'TASK_2026_202',
        {
          taskId: 'TASK_2026_202',
          verdict: 'merged',
          strength: 'weak',
          commits: [commitWeak],
          mergedBy: commitWeak,
        },
      ],
    ]);
    const { fs, port, service } = makeHarness(
      { queueCap: 1, hookEnabled: true },
      mergedEvidence,
    );
    const files: Record<string, string> = {
      TASK_2026_200:
        '---\nid: TASK_2026_200\nstatus: in_review\ntitle: Strong\ncreated: 2026-10-01T00:00:00.000Z\n---\n',
      TASK_2026_201:
        '---\nid: TASK_2026_201\nstatus: backlog\ntitle: Weak older\ncreated: 2026-08-01T00:00:00.000Z\n---\n',
      TASK_2026_202:
        '---\nid: TASK_2026_202\nstatus: backlog\ntitle: Weak newer\ncreated: 2026-11-01T00:00:00.000Z\n---\n',
      // Two non-retired terminal repair rows (`status: completed` -> `done`), where queueCap = 1 must defer one.
      TASK_2026_203:
        '---\nid: TASK_2026_203\nstatus: completed\ntitle: Repair A\n---\n',
      TASK_2026_204:
        '---\nid: TASK_2026_204\nstatus: completed\ntitle: Repair B\n---\n',
    };
    for (const [id, raw] of Object.entries(files)) {
      await fs.writeFile(carrierPath(OPEN, id), raw);
    }
    const planned = await service.plan(OPEN);
    if (!planned.ok) throw new Error('plan failed');
    // Default selection has the two terminal repairs; queueCap = 1 admits 1 close-out run.
    expect(planned.value.plannedCloseOutRuns).toBe(1);

    port.prepare.mockImplementationOnce(async () => {
      for (const [id, raw] of Object.entries(files)) {
        await fs.writeFile(carrierPath(WORKTREE, id), raw);
      }
      return {
        mainRoot: OPEN,
        base: 'main',
        baseSha: 'b'.repeat(40),
        branch: `chore/task-hygiene-${STAMP}`,
        worktreePath: WORKTREE,
        stamp: STAMP,
        token: Symbol('cap'),
      };
    });

    const applied = await service.apply(OPEN, planned.value.planId, [
      'merged:TASK_2026_200',
      'merged:TASK_2026_201',
      'merged:TASK_2026_202',
      'repair:TASK_2026_203',
      'repair:TASK_2026_204',
    ]);

    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    // All three retirement rows apply (journal `retired`, 0 runs) plus one non-retired repair; the second repair is deferred by queueCap.
    expect(applied.value.applied.map((a) => a.rowId)).toEqual([
      'merged:TASK_2026_200',
      'merged:TASK_2026_201',
      'merged:TASK_2026_202',
      'repair:TASK_2026_203',
    ]);
    expect(applied.value.skipped).toEqual([
      expect.objectContaining({
        rowId: 'repair:TASK_2026_204',
        reason: 'queue-cap',
        message: expect.stringContaining('non-retired'),
      }),
    ]);
  });

  it.each([false, true])(
    'retires the whole chain to the surviving successor and replans after merge (reverse=%s)',
    async (reverse) => {
      const { fs, service } = makeHarness();
      const ids = ['TASK_2026_301', 'TASK_2026_302', 'TASK_2026_303'];
      for (const [i, id] of ids.entries()) {
        const raw = [
          '---',
          `id: ${id}`,
          'status: backlog',
          `title: Task ${i}`,
          `created: 2026-08-0${i + 1}T00:00:00.000Z`,
          ...(i ? ['duplicates:', `  - ${ids[i - 1]}`] : []),
          '---',
          '',
        ].join('\n');
        for (const root of [OPEN, WORKTREE])
          await fs.writeFile(carrierPath(root, id), raw);
      }
      const planned = await service.plan(OPEN);
      if (!planned.ok) throw new Error('plan failed');
      const selection = ids.slice(0, 2).map((id) => `superseded:${id}`);
      const applied = await service.apply(
        OPEN,
        planned.value.planId,
        reverse ? selection.reverse() : selection,
      );
      if (!applied.ok) throw new Error('apply failed');
      expect(applied.value.applied.map((row) => row.taskId).sort()).toEqual(
        ids.slice(0, 2),
      );
      expect(applied.value.skipped).toEqual([]);
      for (const id of ids.slice(0, 2)) {
        const raw = await fs.readFile(carrierPath(WORKTREE, id));
        expect(parseTaskFile(id, raw)).toMatchObject({
          task: { status: 'cancelled', archived: true, supersededBy: ids[2] },
        });
        await fs.writeFile(carrierPath(OPEN, id), raw);
      }
      const replanned = await service.plan(OPEN);
      expect(replanned).toMatchObject({ ok: true, value: { rows: [] } });
    },
  );

  it('gives the successors of the requested rows and keeps the plan', async () => {
    const { fs, port, service } = makeHarness();
    const ids = ['TASK_2026_301', 'TASK_2026_302', 'TASK_2026_303'];
    for (const [i, id] of ids.entries()) {
      const raw = [
        '---',
        `id: ${id}`,
        'status: backlog',
        `title: Task ${i}`,
        ...(i ? ['duplicates:', `  - ${ids[i - 1]}`] : []),
        '---',
        '',
      ].join('\n');
      for (const root of [OPEN, WORKTREE])
        await fs.writeFile(carrierPath(root, id), raw);
    }
    const planned = await service.plan(OPEN);
    if (!planned.ok) throw new Error('plan failed');
    const { planId } = planned.value;
    const [first, second] = ids.slice(0, 2).map((id) => `superseded:${id}`);

    // The first task gets the last one as its successor when both rows apply.
    expect(
      service.successorsFor(planId, [first, second, 'repair:unknown']),
    ).toEqual(
      new Map([
        [first, [ids[1], ids[2]]],
        [second, [ids[2]]],
      ]),
    );
    // Only the direct successor is written for this selection.
    expect(service.successorsFor(planId, [first])).toEqual(
      new Map([[first, [ids[1]]]]),
    );
    expect(service.successorsFor('unknown', [first])).toBeNull();
    expect(port.prepare).not.toHaveBeenCalled();
    expect(await service.apply(OPEN, planId, [first, second])).toMatchObject({
      ok: true,
    });
  });

  it.each([false, true])(
    'retires a predecessor to its sole strong-merged successor and replans (reverse=%s)',
    async (reverse) => {
      const predecessor = 'TASK_2026_301';
      const successor = 'TASK_2026_302';
      const commit = {
        shortSha: '1234567',
        date: '2026-11-10',
        subject: 'land ' + successor,
        prNumber: 1700,
        kind: 'implementation' as const,
      };
      const evidence = evidenceOf([
        [
          successor,
          {
            taskId: successor,
            verdict: 'merged',
            strength: 'strong',
            commits: [commit],
            mergedBy: commit,
          },
        ],
      ]);
      const { fs, service } = makeHarness(
        { queueCap: 10, hookEnabled: true },
        evidence,
      );
      for (const id of [predecessor, successor]) {
        const raw = [
          '---',
          'id: ' + id,
          'status: backlog',
          'title: ' + id,
          ...(id === successor ? ['duplicates:', '  - ' + predecessor] : []),
          '---',
          '',
        ].join('\n');
        for (const root of [OPEN, WORKTREE])
          await fs.writeFile(carrierPath(root, id), raw);
      }
      const planned = await service.plan(OPEN);
      if (!planned.ok) throw new Error('plan failed');
      const selection = ['superseded:' + predecessor, 'merged:' + successor];
      const result = await service.apply(
        OPEN,
        planned.value.planId,
        reverse ? selection.reverse() : selection,
      );
      expect(result).toMatchObject({
        ok: true,
        value: { skipped: [], failed: [], applied: expect.any(Array) },
      });
      for (const id of [predecessor, successor]) {
        const raw = await fs.readFile(carrierPath(WORKTREE, id));
        expect(parseTaskFile(id, raw)).toMatchObject({
          task: {
            status: 'cancelled',
            archived: true,
            ...(id === predecessor ? { supersededBy: successor } : {}),
          },
        });
        await fs.writeFile(carrierPath(OPEN, id), raw);
      }
      expect(await service.plan(OPEN)).toMatchObject({
        ok: true,
        value: { rows: [] },
      });
    },
  );

  it.each([false, true])(
    'defers a sole successor when the predecessor carrier is stale (reverse=%s)',
    async (reverse) => {
      const predecessor = 'TASK_2026_301';
      const successor = 'TASK_2026_302';
      const commit = {
        shortSha: '1234567',
        date: '2026-11-10',
        subject: 'land ' + successor,
        prNumber: 1700,
        kind: 'implementation' as const,
      };
      const evidence = evidenceOf([
        [
          successor,
          {
            taskId: successor,
            verdict: 'merged',
            strength: 'strong',
            commits: [commit],
            mergedBy: commit,
          },
        ],
      ]);
      const { fs, port, service } = makeHarness(undefined, evidence);
      const predecessorRaw = `---\nid: ${predecessor}\nstatus: backlog\ntitle: Predecessor\n---\nOriginal body.\n`;
      const successorRaw = `---\nid: ${successor}\nstatus: backlog\ntitle: Successor\nduplicates:\n  - ${predecessor}\n---\n`;
      await fs.writeFile(carrierPath(OPEN, predecessor), predecessorRaw);
      await fs.writeFile(carrierPath(OPEN, successor), successorRaw);
      const planned = await service.plan(OPEN);
      if (!planned.ok) throw new Error('plan failed');

      const editedPredecessor = predecessorRaw.replace(
        'Original body.',
        'Edited on base.',
      );
      await fs.writeFile(carrierPath(WORKTREE, predecessor), editedPredecessor);
      await fs.writeFile(carrierPath(WORKTREE, successor), successorRaw);
      const selection = ['superseded:' + predecessor, 'merged:' + successor];
      const result = await service.apply(
        OPEN,
        planned.value.planId,
        reverse ? selection.reverse() : selection,
      );
      expect(result).toMatchObject({
        ok: true,
        value: {
          applied: [],
          failed: [],
          commitSha: null,
          skipped: [
            {
              taskId: predecessor,
              reason: 'changed-since-preview',
              message: expect.stringContaining('differs from the preview'),
            },
            {
              taskId: successor,
              reason: 'changed-since-preview',
              message: expect.stringContaining(
                `${predecessor} could not be updated`,
              ),
            },
          ],
        },
      });
      expect(port.commit).not.toHaveBeenCalled();
      expect(port.abortPrepared).toHaveBeenCalledTimes(1);

      await fs.writeFile(carrierPath(OPEN, predecessor), editedPredecessor);
      expect(await service.plan(OPEN)).toMatchObject({
        ok: true,
        value: {
          rows: expect.arrayContaining([
            expect.objectContaining({
              id: 'superseded:' + predecessor,
              evidence: expect.objectContaining({ supersededBy: successor }),
            }),
          ]),
        },
      });
    },
  );

  it('re-verifies successor and qualifying relation on the prepared base before cancelling (Finding 2)', async () => {
    const candidate = [
      '---',
      'id: TASK_2026_301',
      'status: backlog',
      'title: Candidate',
      'created: 2026-08-01T00:00:00.000Z',
      '---',
      'Candidate body.',
      '',
    ].join('\n');
    const successorInOpen = [
      '---',
      'id: TASK_2026_305',
      'status: in_progress',
      'title: Successor only on feature branch',
      'created: 2026-11-01T00:00:00.000Z',
      'duplicates:',
      '  - TASK_2026_301',
      '---',
      '',
    ].join('\n');
    const successorWithoutRelation = [
      '---',
      'id: TASK_2026_305',
      'status: in_progress',
      'title: Successor without relation on base',
      'created: 2026-11-01T00:00:00.000Z',
      '---',
      '',
    ].join('\n');

    // Case 1: successor exists in open checkout (feature worktree) but is absent on prepared base.
    {
      const { fs, port, service } = makeHarness();
      await fs.writeFile(carrierPath(OPEN, 'TASK_2026_301'), candidate);
      await fs.writeFile(carrierPath(OPEN, 'TASK_2026_305'), successorInOpen);

      const planned = await service.plan(OPEN);
      if (!planned.ok) throw new Error('plan failed');
      expect(planned.value.rows.map((r) => r.id)).toEqual([
        'superseded:TASK_2026_301',
      ]);

      port.prepare.mockImplementationOnce(async () => {
        // Candidate matches on base, but successor is missing on base.
        await fs.writeFile(carrierPath(WORKTREE, 'TASK_2026_301'), candidate);
        return {
          mainRoot: OPEN,
          base: 'main',
          baseSha: 'b'.repeat(40),
          branch: `chore/task-hygiene-${STAMP}`,
          worktreePath: WORKTREE,
          stamp: STAMP,
          token: Symbol('sup-missing'),
        };
      });

      const applied = await service.apply(OPEN, planned.value.planId, [
        'superseded:TASK_2026_301',
      ]);
      expect(applied.ok).toBe(true);
      if (!applied.ok) return;
      expect(applied.value.applied).toEqual([]);
      expect(applied.value.commitSha).toBeNull();
      expect(applied.value.skipped).toEqual([
        expect.objectContaining({
          rowId: 'superseded:TASK_2026_301',
          reason: 'changed-since-preview',
          message: expect.stringMatching(
            /evidence changed.*refresh the preview/i,
          ),
        }),
      ]);
      expect(await fs.readFile(carrierPath(WORKTREE, 'TASK_2026_301'))).toBe(
        candidate,
      );
      expect(port.commit).not.toHaveBeenCalled();
      expect(port.abortPrepared).toHaveBeenCalledTimes(1);
    }

    // Case 2: successor exists on prepared base, but its qualifying relation was removed.
    {
      const { fs, port, service } = makeHarness();
      await fs.writeFile(carrierPath(OPEN, 'TASK_2026_301'), candidate);
      await fs.writeFile(carrierPath(OPEN, 'TASK_2026_305'), successorInOpen);

      const planned = await service.plan(OPEN);
      if (!planned.ok) throw new Error('plan failed');

      port.prepare.mockImplementationOnce(async () => {
        await fs.writeFile(carrierPath(WORKTREE, 'TASK_2026_301'), candidate);
        await fs.writeFile(
          carrierPath(WORKTREE, 'TASK_2026_305'),
          successorInOpen,
        );
        port.readBaseCarrier.mockImplementation(async (_prepared, folder) =>
          folder === 'TASK_2026_305' ? successorWithoutRelation : candidate,
        );
        return {
          mainRoot: OPEN,
          base: 'main',
          baseSha: 'b'.repeat(40),
          branch: `chore/task-hygiene-${STAMP}`,
          worktreePath: WORKTREE,
          stamp: STAMP,
          token: Symbol('sup-rel-removed'),
        };
      });

      const applied = await service.apply(OPEN, planned.value.planId, [
        'superseded:TASK_2026_301',
      ]);
      expect(applied.ok).toBe(true);
      if (!applied.ok) return;
      expect(applied.value.applied).toEqual([]);
      expect(applied.value.skipped).toEqual([
        expect.objectContaining({
          rowId: 'superseded:TASK_2026_301',
          reason: 'changed-since-preview',
          message: expect.stringMatching(
            /evidence changed.*refresh the preview/i,
          ),
        }),
      ]);
      expect(await fs.readFile(carrierPath(WORKTREE, 'TASK_2026_301'))).toBe(
        candidate,
      );
      expect(port.commit).not.toHaveBeenCalled();
    }
  });

  it('skips carriers with "archived " or "ARCHIVED" during planning and never duplicates the archive label (Finding 5)', async () => {
    const commitStrong = {
      shortSha: '1234567',
      date: '2026-11-10',
      subject: 'feat: land',
      prNumber: 1,
      kind: 'implementation' as const,
    };
    const mergedEvidence = evidenceOf([
      [
        'TASK_2026_310',
        {
          taskId: 'TASK_2026_310',
          verdict: 'merged',
          strength: 'strong',
          commits: [commitStrong],
          mergedBy: commitStrong,
        },
      ],
      [
        'TASK_2026_311',
        {
          taskId: 'TASK_2026_311',
          verdict: 'merged',
          strength: 'strong',
          commits: [commitStrong],
          mergedBy: commitStrong,
        },
      ],
    ]);
    const { fs, service } = makeHarness(
      { queueCap: 10, hookEnabled: true },
      mergedEvidence,
    );
    await fs.writeFile(
      carrierPath(OPEN, 'TASK_2026_310'),
      '---\nid: TASK_2026_310\nstatus: in_review\ntitle: Trailing space archived\nlabels:\n  - "archived "\n---\n',
    );
    await fs.writeFile(
      carrierPath(OPEN, 'TASK_2026_311'),
      '---\nid: TASK_2026_311\nstatus: in_review\ntitle: Uppercase archived\nlabels:\n  - ARCHIVED\n---\n',
    );

    const planned = await service.plan(OPEN);
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(planned.value.rows).toEqual([]);
  });

  it('skips retirement with a visible reason when raw labels contain non-string entries instead of erasing them (Finding 6)', async () => {
    const commitWeak = {
      shortSha: '7654321',
      date: '2026-11-05',
      subject: 'chore: mention TASK_2026_320',
      prNumber: null,
      kind: 'implementation' as const,
    };
    const mergedEvidence = evidenceOf([
      [
        'TASK_2026_320',
        {
          taskId: 'TASK_2026_320',
          verdict: 'merged',
          strength: 'weak',
          commits: [commitWeak],
          mergedBy: commitWeak,
        },
      ],
    ]);
    const { fs, port, service } = makeHarness(
      { queueCap: 10, hookEnabled: true },
      mergedEvidence,
    );
    const malformed = [
      '---',
      'id: TASK_2026_320',
      'status: backlog',
      'title: Has malformed labels',
      'labels: [ops, 42]',
      '---',
      'Body stays.',
      '',
    ].join('\n');
    await fs.writeFile(carrierPath(OPEN, 'TASK_2026_320'), malformed);

    const planned = await service.plan(OPEN);
    if (!planned.ok) throw new Error('plan failed');
    expect(planned.value.rows.map((r) => r.id)).toEqual([
      'merged:TASK_2026_320',
    ]);

    port.prepare.mockImplementationOnce(async () => {
      await fs.writeFile(carrierPath(WORKTREE, 'TASK_2026_320'), malformed);
      return {
        mainRoot: OPEN,
        base: 'main',
        baseSha: 'b'.repeat(40),
        branch: `chore/task-hygiene-${STAMP}`,
        worktreePath: WORKTREE,
        stamp: STAMP,
        token: Symbol('malformed-retire'),
      };
    });

    const applied = await service.apply(OPEN, planned.value.planId, [
      'merged:TASK_2026_320',
    ]);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.value.applied).toEqual([]);
    expect(applied.value.commitSha).toBeNull();
    expect(applied.value.skipped).toEqual([
      expect.objectContaining({
        rowId: 'merged:TASK_2026_320',
        reason: 'invalid-labels',
        message: expect.stringContaining('non-string'),
      }),
    ]);
    expect(await fs.readFile(carrierPath(WORKTREE, 'TASK_2026_320'))).toBe(
      malformed,
    );
    expect(port.commit).not.toHaveBeenCalled();
  });
});
