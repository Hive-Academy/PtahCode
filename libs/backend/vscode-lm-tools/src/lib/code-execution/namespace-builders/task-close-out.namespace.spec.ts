import 'reflect-metadata';
import { join } from 'node:path';
import { createMockFileSystemProvider } from '@ptah-extension/platform-core/testing';
import {
  TaskDoctorService,
  type TaskWriterService,
} from '@ptah-extension/task-specs';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  buildTaskCloseOutNamespace,
  type CloseOutRunLike,
  type TaskCloseOutServiceLike,
  type TaskCloseOutDeps,
} from './task-close-out.namespace';

describe('task close-out namespace', () => {
  const input = {
    taskId: 'TASK_2026_2385_27d7',
    workspaceRoot: process.cwd(),
  };
  const run: CloseOutRunLike = {
    runId: 'stored-run',
    taskId: input.taskId,
    mainRoot: input.workspaceRoot,
    steps: [],
  };
  const identityConflict = {
    fields: [
      {
        field: 'prUrl',
        stored: 'https://example.org/1',
        incoming: 'https://example.org/2',
      },
      { field: 'mainRoot', stored: run.mainRoot, incoming: 'other-root' },
    ],
    observedAt: 123,
  };
  const conflictedRun = { ...run, identityConflict };

  function setup(
    taskStatus: 'done' | 'in_progress' | 'in_review' = 'done',
    overrides: Partial<TaskCloseOutDeps> = {},
  ) {
    const start = jest.fn<
      ReturnType<TaskCloseOutServiceLike['start']>,
      Parameters<TaskCloseOutServiceLike['start']>
    >();
    const status = jest.fn<CloseOutRunLike | null, [string]>();
    const namespace = buildTaskCloseOutNamespace({
      getCloseOutService: () => ({
        start,
        status,
        cleanupCompleted: jest.fn(),
      }),
      getWorkspaceRoot: () => input.workspaceRoot,
      readPhaseState: async () => 'none',
      getIndex: () => ({
        ensureStarted: jest.fn().mockResolvedValue(undefined),
        list: jest.fn(),
        getDetail: async () => ({
          id: input.taskId,
          folderName: input.taskId,
          title: 'Finished task',
          type: null,
          status: taskStatus,
          dependsOn: [],
          labels: [],
          duplicates: [],
          relatesTo: [],
          created: null,
          updated: null,
          frontmatterValid: true,
          validationIssues: [],
          body: '',
          artifacts: [],
        }),
      }),
      getRepoId: () => 'repo',
      getLinks: () => [
        {
          sessionId: 'session',
          worktreePath: 'worktree',
          branch: 'task-branch',
        },
      ],
      getPrStatus: async () => ({
        kind: 'merged',
        number: 2,
        url: 'https://example.org/2',
      }),
      ...overrides,
    });
    return { namespace, start, status };
  }

  it('accepts the stored run and starts with manual semantics', async () => {
    const { namespace, start } = setup();
    start.mockReturnValue({ kind: 'run', record: run });

    await expect(namespace.closeOut(input)).resolves.toEqual({
      status: 'accepted',
      runId: run.runId,
    });
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        repoId: 'repo',
        taskId: input.taskId,
        merged: true,
      }),
      true,
    );
  });

  it.each(['none', 'closed'] as const)(
    'starts close-out when the phase state is %s',
    async (state) => {
      const readPhaseState = jest.fn().mockResolvedValue(state);
      const { namespace, start } = setup('in_progress', { readPhaseState });
      start.mockReturnValue({ kind: 'run', record: run });

      await expect(namespace.closeOut(input)).resolves.toEqual({
        status: 'accepted',
        runId: run.runId,
      });
      expect(readPhaseState).toHaveBeenCalledWith(
        input.workspaceRoot,
        input.taskId,
      );
    },
  );

  it('reads the phase state again before the run starts and refuses a row opened meanwhile', async () => {
    const readPhaseState = jest
      .fn()
      .mockResolvedValueOnce('closed')
      .mockResolvedValueOnce('open');
    const { namespace, start } = setup('in_progress', { readPhaseState });
    start.mockReturnValue({ kind: 'run', record: run });

    await expect(namespace.closeOut(input)).resolves.toMatchObject({
      status: 'refused',
      reason: 'open-phases',
    });
    expect(readPhaseState).toHaveBeenCalledTimes(2);
    expect(start).not.toHaveBeenCalled();
  });

  it.each([
    ['open', 'open-phases', 'not merged, cancelled or dropped'],
    ['unreadable', 'phases-unreadable', '| Phase | PR | State | Batches |'],
  ] as const)(
    'refuses a merged PR when the phase state is %s',
    async (state, reason, text) => {
      const getPrStatus = jest.fn();
      const { namespace, start } = setup('in_progress', {
        readPhaseState: async () => state,
        getPrStatus,
      });

      await expect(namespace.closeOut(input)).resolves.toEqual({
        status: 'refused',
        reason,
        message: expect.stringContaining(text),
      });
      expect(getPrStatus).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
    },
  );

  it('refuses as unreadable and logs when the phase state read throws', async () => {
    const error = new Error('denied');
    const logger = { error: jest.fn() };
    const { namespace, start } = setup('done', {
      readPhaseState: () => Promise.reject(error),
      logger,
    });

    await expect(namespace.closeOut(input)).resolves.toMatchObject({
      status: 'refused',
      reason: 'phases-unreadable',
    });
    expect(logger.error).toHaveBeenCalledWith(
      '[task-close-out] could not read the phase table',
      error,
    );
    expect(start).not.toHaveBeenCalled();
  });

  it('prefers the live link branch over an explicit branch argument when both are present (M4)', async () => {
    const { namespace, start } = setup('done', { allowRemoval: () => true });
    start.mockReturnValue({ kind: 'run', record: run });

    await expect(
      namespace.closeOut({ ...input, branch: 'ignored-branch', prNumber: 2 }),
    ).resolves.toEqual({ status: 'accepted', runId: run.runId });

    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        branch: 'task-branch',
        worktreePath: 'worktree',
        linked: true,
        autoRemoveMergedWorktreeAndBranch: true,
      }),
      true,
    );
  });

  it('tries the newest live link when multiple links have worktrees', async () => {
    const getPrStatus = jest.fn().mockResolvedValue({
      kind: 'merged',
      number: 2,
      url: 'https://example.org/2',
    });
    const { namespace, start } = setup('in_progress', {
      getLinks: () => [
        {
          sessionId: 'old-session',
          worktreePath: 'old-worktree',
          branch: 'old-branch',
        },
        {
          sessionId: 'session',
          worktreePath: 'worktree',
          branch: 'task-branch',
        },
      ],
      getPrStatus,
    });
    start.mockReturnValue({ kind: 'run', record: run });

    await expect(namespace.closeOut(input)).resolves.toEqual({
      status: 'accepted',
      runId: run.runId,
    });
    expect(getPrStatus.mock.calls).toEqual([
      [input.workspaceRoot, 'task-branch'],
    ]);
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        branch: 'task-branch',
        worktreePath: 'worktree',
        linked: true,
      }),
      true,
    );
  });

  it('records the newest worktree when two links share the chosen branch', async () => {
    const { namespace, start } = setup('in_review', {
      getLinks: () => [
        {
          sessionId: 'old-session',
          worktreePath: 'worktree-a',
          branch: 'task-branch',
        },
        {
          sessionId: 'session',
          worktreePath: 'worktree-b',
          branch: 'task-branch',
        },
      ],
      allowRemoval: () => true,
    });
    start.mockReturnValue({ kind: 'run', record: run });

    await expect(namespace.closeOut(input)).resolves.toEqual({
      status: 'accepted',
      runId: run.runId,
    });
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreePath: 'worktree-b',
        linked: true,
        branch: 'task-branch',
        sessionIds: ['old-session', 'session'],
      }),
      true,
    );
  });

  it("uses an older link's worktree when the caller branch matches it", async () => {
    const getPrStatus = jest
      .fn()
      .mockResolvedValueOnce({ kind: 'open' })
      .mockResolvedValueOnce({
        kind: 'merged',
        number: 4,
        url: 'https://example.org/4',
      });
    const { namespace, start } = setup('in_review', {
      getLinks: () => [
        {
          sessionId: 'old-session',
          worktreePath: 'old-worktree',
          branch: 'old-branch',
        },
        {
          sessionId: 'session',
          worktreePath: 'worktree',
          branch: 'task-branch',
        },
      ],
      getPrStatus,
      allowRemoval: () => true,
    });
    start.mockReturnValue({ kind: 'run', record: run });

    await expect(
      namespace.closeOut({ ...input, branch: 'old-branch' }),
    ).resolves.toEqual({
      status: 'accepted',
      runId: run.runId,
    });
    expect(getPrStatus.mock.calls).toEqual([
      [input.workspaceRoot, 'task-branch'],
      [input.workspaceRoot, 'old-branch'],
    ]);
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        branch: 'old-branch',
        worktreePath: 'old-worktree',
        linked: true,
        autoRemoveMergedWorktreeAndBranch: true,
      }),
      true,
    );
  });

  it('accepts an in_review task from caller branch evidence with no session link', async () => {
    const { namespace, start } = setup('in_review', {
      getLinks: () => [],
      getPrStatus: async () => ({
        kind: 'merged',
        number: 1769,
        url: 'https://example.org/1769',
      }),
      allowRemoval: () => true,
    });
    start.mockReturnValue({ kind: 'run', record: run });

    await expect(
      namespace.closeOut({
        ...input,
        branch: 'evidence-branch',
        prNumber: 1769,
      }),
    ).resolves.toEqual({ status: 'accepted', runId: run.runId });
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        branch: 'evidence-branch',
        linked: false,
        worktreePath: '(no linked worktree)',
        autoRemoveMergedWorktreeAndBranch: false,
        sessionIds: [],
      }),
      true,
    );
  });

  it('uses the live link worktree for an in_review task when the linked PR is merged', async () => {
    const { namespace, start } = setup('in_review');
    start.mockReturnValue({ kind: 'run', record: run });

    await expect(
      namespace.closeOut({ ...input, branch: 'evidence-branch', prNumber: 2 }),
    ).resolves.toEqual({ status: 'accepted', runId: run.runId });
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        branch: 'task-branch',
        worktreePath: 'worktree',
        linked: true,
      }),
      true,
    );
  });

  it('uses caller evidence for a linked in_review task when the live branch PR is open', async () => {
    const getPrStatus = jest
      .fn()
      .mockResolvedValueOnce({ kind: 'open' })
      .mockResolvedValueOnce({
        kind: 'merged',
        number: 9,
        url: 'https://example.org/9',
      });
    const { namespace, start } = setup('in_review', {
      getLinks: () => [
        {
          sessionId: 'session',
          worktreePath: 'worktree',
          branch: 'stale-branch',
        },
      ],
      getPrStatus,
      allowRemoval: () => true,
    });
    start.mockReturnValue({ kind: 'run', record: run });

    await expect(
      namespace.closeOut({
        ...input,
        branch: ' evidence-branch ',
        prNumber: 9,
      }),
    ).resolves.toEqual({ status: 'accepted', runId: run.runId });
    expect(getPrStatus.mock.calls).toEqual([
      [input.workspaceRoot, 'stale-branch'],
      [input.workspaceRoot, 'evidence-branch'],
    ]);
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        branch: 'evidence-branch',
        worktreePath: '(no linked worktree)',
        linked: false,
        autoRemoveMergedWorktreeAndBranch: false,
        sessionIds: ['session'],
        prNumber: 9,
        prUrl: 'https://example.org/9',
      }),
      true,
    );
  });

  it('refuses caller evidence for a linked in_progress task whose live branch PR is open', async () => {
    const getPrStatus = jest
      .fn()
      .mockResolvedValueOnce({ kind: 'open' })
      .mockResolvedValueOnce({
        kind: 'merged',
        number: 9,
        url: 'https://example.org/9',
      });
    const { namespace, start } = setup('in_progress', { getPrStatus });

    await expect(
      namespace.closeOut({ ...input, branch: 'evidence-branch', prNumber: 9 }),
    ).resolves.toEqual({
      status: 'refused',
      reason: 'A merged PR could not be confirmed.',
    });
    expect(start).not.toHaveBeenCalled();
    expect(getPrStatus.mock.calls).toEqual([
      [input.workspaceRoot, 'task-branch'],
    ]);
  });

  it('refuses after checking both distinct branches when neither PR is merged', async () => {
    const getPrStatus = jest.fn().mockResolvedValue({ kind: 'open' });
    const { namespace, start } = setup('done', { getPrStatus });

    await expect(
      namespace.closeOut({ ...input, branch: 'evidence-branch' }),
    ).resolves.toEqual({
      status: 'refused',
      reason: 'A merged PR could not be confirmed.',
    });
    expect(getPrStatus.mock.calls).toEqual([
      [input.workspaceRoot, 'task-branch'],
      [input.workspaceRoot, 'evidence-branch'],
    ]);
    expect(start).not.toHaveBeenCalled();
  });

  it('returns a retryable failure without trying the caller branch when the live lookup fails', async () => {
    const getPrStatus = jest
      .fn()
      .mockResolvedValueOnce({ kind: 'unknown', lookupFailed: true })
      .mockResolvedValueOnce({
        kind: 'merged',
        number: 9,
        url: 'https://example.org/9',
      });
    const { namespace, start } = setup('in_review', { getPrStatus });
    start.mockReturnValue({ kind: 'run', record: run });

    await expect(
      namespace.closeOut({ ...input, branch: 'evidence-branch' }),
    ).resolves.toEqual({
      status: 'retryable-failure',
      reason: 'Task close-out is temporarily unavailable.',
    });
    expect(start).not.toHaveBeenCalled();
    expect(getPrStatus.mock.calls).toEqual([
      [input.workspaceRoot, 'task-branch'],
    ]);
  });

  it('returns a retryable failure when the caller lookup fails after an open live PR', async () => {
    const getPrStatus = jest
      .fn()
      .mockResolvedValueOnce({ kind: 'open' })
      .mockResolvedValueOnce({ kind: 'unknown', lookupFailed: true });
    const { namespace, start } = setup('in_review', { getPrStatus });

    await expect(
      namespace.closeOut({ ...input, branch: 'evidence-branch' }),
    ).resolves.toEqual({
      status: 'retryable-failure',
      reason: 'Task close-out is temporarily unavailable.',
    });
    expect(start).not.toHaveBeenCalled();
    expect(getPrStatus.mock.calls).toEqual([
      [input.workspaceRoot, 'task-branch'],
      [input.workspaceRoot, 'evidence-branch'],
    ]);
  });

  it('checks both branches and refuses when both lookups return plain unknown', async () => {
    const getPrStatus = jest.fn().mockResolvedValue({ kind: 'unknown' });
    const { namespace, start } = setup('in_review', { getPrStatus });

    await expect(
      namespace.closeOut({ ...input, branch: 'evidence-branch' }),
    ).resolves.toEqual({
      status: 'refused',
      reason: 'A merged PR could not be confirmed.',
    });
    expect(start).not.toHaveBeenCalled();
    expect(getPrStatus.mock.calls).toEqual([
      [input.workspaceRoot, 'task-branch'],
      [input.workspaceRoot, 'evidence-branch'],
    ]);
  });

  it('checks the live branch only once when both branches match after trimming', async () => {
    const getPrStatus = jest.fn().mockResolvedValue({ kind: 'open' });
    const { namespace } = setup('done', {
      getLinks: () => [
        {
          sessionId: 'session',
          worktreePath: 'worktree',
          branch: ' task-branch ',
        },
      ],
      getPrStatus,
    });

    await expect(
      namespace.closeOut({ ...input, branch: ' task-branch ' }),
    ).resolves.toEqual({
      status: 'refused',
      reason: 'A merged PR could not be confirmed.',
    });
    expect(getPrStatus.mock.calls).toEqual([
      [input.workspaceRoot, ' task-branch '],
    ]);
  });

  it('refuses an identity conflict with the stored run ID and field names only', async () => {
    const { namespace, start } = setup();
    start.mockReturnValue({
      kind: 'conflict',
      record: conflictedRun,
      fields: ['prUrl', 'mainRoot'],
    });

    await expect(namespace.closeOut(input)).resolves.toEqual({
      status: 'refused',
      reason: 'identity-conflict',
      runId: run.runId,
      fields: ['prUrl', 'mainRoot'],
    });
  });

  const doneTaskDetail = {
    id: input.taskId,
    folderName: input.taskId,
    title: 'Finished task',
    type: null,
    status: 'done' as const,
    dependsOn: [],
    labels: [],
    duplicates: [],
    relatesTo: [],
    created: null,
    updated: null,
    frontmatterValid: true,
    validationIssues: [],
    body: '',
    artifacts: [],
  };
  const unlinkedIndex = (
    status: 'done' | 'in_review' | 'in_progress' | 'backlog' = 'done',
  ) => ({
    ensureStarted: jest.fn().mockResolvedValue(undefined),
    list: jest.fn(),
    getDetail: async () => ({ ...doneTaskDetail, status }),
  });

  it.each([
    {
      file: 'context.md',
      text: '# Restore checkout',
      status: 'done',
      detail: null,
    },
    {
      file: 'task.md',
      text: '# Restore checkout\nStatus: in_review',
      status: 'in_review',
      detail: null,
    },
    {
      file: 'task.md',
      text: '# Restore checkout\nStatus: in_progress',
      status: 'in_progress',
      detail: { ...doneTaskDetail, frontmatterValid: false },
    },
  ])(
    'proposes $status from $file without starting or writing',
    async ({ file, text, status, detail }) => {
      const fs = createMockFileSystemProvider();
      const folder = join(input.workspaceRoot, '.ptah', 'specs', input.taskId);
      await fs.writeFile(join(folder, file), text);
      await fs.writeFile(join(folder, 'batch2-logic-review.md'), 'Reviewed');
      fs.writeFile.mockClear();
      const { namespace, start } = setup('done', {
        taskDoctor: new TaskDoctorService(
          fs,
          { warn: jest.fn() } as unknown as Logger,
          {} as TaskWriterService,
        ),
        getIndex: () => ({
          ...unlinkedIndex(),
          getDetail: async () => detail,
        }),
      });
      await expect(namespace.closeOut(input)).resolves.toEqual({
        status: 'refused',
        reason: 'Task must be valid and in progress, in review or done.',
        repairProposal: { status, title: 'Restore checkout' },
      });
      expect(start).not.toHaveBeenCalled();
      expect(fs.writeFile).not.toHaveBeenCalled();
    },
  );

  it('keeps the refusal when the Doctor cannot read the folder', async () => {
    const failure = new Error('unreadable');
    const proposeTaskRepair = jest.fn().mockRejectedValue(failure);
    const logger = { error: jest.fn() };
    const { namespace, start } = setup('done', {
      taskDoctor: { proposeTaskRepair },
      logger,
      getIndex: () => ({ ...unlinkedIndex(), getDetail: async () => null }),
    });
    await expect(namespace.closeOut(input)).resolves.toEqual({
      status: 'refused',
      reason: 'Task must be valid and in progress, in review or done.',
    });
    expect(proposeTaskRepair).toHaveBeenCalledWith(
      input.workspaceRoot,
      input.taskId,
    );
    expect(logger.error).toHaveBeenCalledWith(expect.any(String), failure);
    expect(start).not.toHaveBeenCalled();
  });

  it('skips Doctor outside the open workspace', async () => {
    const proposeTaskRepair = jest.fn();
    const { namespace, start } = setup('done', {
      taskDoctor: { proposeTaskRepair },
      getIndex: () => ({ ...unlinkedIndex(), getDetail: async () => null }),
    });
    await expect(
      namespace.closeOut({
        ...input,
        workspaceRoot: join(input.workspaceRoot, '..'),
      }),
    ).resolves.toEqual({
      status: 'refused',
      reason: 'workspaceRoot must be the open workspace root.',
    });
    expect(proposeTaskRepair).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('refuses an unlinked in_progress task before checking the explicit branch', async () => {
    const start = jest.fn();
    const getPrStatus = jest.fn().mockResolvedValue({
      kind: 'merged',
      number: 9,
      url: 'https://example.org/9',
    });
    const namespace = buildTaskCloseOutNamespace({
      getCloseOutService: () => ({
        start,
        status: jest.fn(),
        cleanupCompleted: jest.fn(),
      }),
      getWorkspaceRoot: () => input.workspaceRoot,
      readPhaseState: async () => 'none',
      getIndex: () => unlinkedIndex('in_progress'),
      getRepoId: () => 'repo',
      getLinks: () => [],
      getPrStatus,
    });

    await expect(
      namespace.closeOut({ ...input, branch: 'evidence-branch', prNumber: 9 }),
    ).resolves.toEqual({
      status: 'refused',
      reason: 'Without a session link, the task must be in review or done.',
    });
    expect(getPrStatus).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('accepts a merged PR for a linked in_progress task', async () => {
    const { namespace, start } = setup('in_progress');
    start.mockReturnValue({ kind: 'run', record: run });

    await expect(namespace.closeOut(input)).resolves.toEqual({
      status: 'accepted',
      runId: run.runId,
    });
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        linked: true,
        branch: 'task-branch',
        merged: true,
      }),
      true,
    );
  });

  it.each(['done', 'in_review'] as const)(
    'accepts a merged PR for an unlinked %s task',
    async (status) => {
      const start = jest.fn<
        ReturnType<TaskCloseOutServiceLike['start']>,
        Parameters<TaskCloseOutServiceLike['start']>
      >();
      start.mockReturnValue({ kind: 'run', record: run });
      const getPrStatus = jest.fn().mockResolvedValue({
        kind: 'merged',
        number: 9,
        url: 'https://example.org/9',
      });
      const namespace = buildTaskCloseOutNamespace({
        getCloseOutService: () => ({
          start,
          status: jest.fn(),
          cleanupCompleted: jest.fn(),
        }),
        getWorkspaceRoot: () => input.workspaceRoot,
        readPhaseState: async () => 'none',
        getIndex: () => unlinkedIndex(status),
        getRepoId: () => 'repo',
        getLinks: () => [],
        getPrStatus,
        allowRemoval: () => true,
      });

      await expect(
        namespace.closeOut({
          ...input,
          branch: 'evidence-branch',
          prNumber: 9,
        }),
      ).resolves.toEqual({ status: 'accepted', runId: run.runId });
      expect(getPrStatus).toHaveBeenCalledWith(
        input.workspaceRoot,
        'evidence-branch',
      );
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({
          repoId: 'repo',
          taskId: input.taskId,
          branch: 'evidence-branch',
          merged: true,
          linked: false,
          prNumber: 9,
          worktreePath: '(no linked worktree)',
          sessionIds: [],
          // Never honor the user's auto-remove setting on the evidence-only path.
          autoRemoveMergedWorktreeAndBranch: false,
        }),
        true,
      );
    },
  );

  it.each(['done', 'in_review'] as const)(
    'refuses an open PR for an unlinked %s task',
    async (status) => {
      const namespace = buildTaskCloseOutNamespace({
        getCloseOutService: () => ({
          start: jest.fn(),
          status: jest.fn(),
          cleanupCompleted: jest.fn(),
        }),
        getWorkspaceRoot: () => input.workspaceRoot,
        readPhaseState: async () => 'none',
        getIndex: () => unlinkedIndex(status),
        getRepoId: () => 'repo',
        getLinks: () => [],
        getPrStatus: async () => ({
          kind: 'open',
          number: 9,
          url: 'https://example.org/9',
        }),
      });

      await expect(
        namespace.closeOut({ ...input, branch: 'evidence-branch' }),
      ).resolves.toEqual({
        status: 'refused',
        reason: 'A merged PR could not be confirmed.',
      });
    },
  );

  it('refuses a backlog task even with a merged PR', async () => {
    const start = jest.fn();
    const proposeTaskRepair = jest.fn();
    const namespace = buildTaskCloseOutNamespace({
      taskDoctor: { proposeTaskRepair },
      getCloseOutService: () => ({
        start,
        status: jest.fn(),
        cleanupCompleted: jest.fn(),
      }),
      getWorkspaceRoot: () => input.workspaceRoot,
      readPhaseState: async () => 'none',
      getIndex: () => unlinkedIndex('backlog'),
      getRepoId: () => 'repo',
      getLinks: () => [],
      getPrStatus: async () => ({
        kind: 'merged',
        number: 9,
        url: 'https://example.org/9',
      }),
    });

    await expect(
      namespace.closeOut({ ...input, branch: 'evidence-branch' }),
    ).resolves.toEqual({
      status: 'refused',
      reason: 'Task must be valid and in progress, in review or done.',
    });
    expect(proposeTaskRepair).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('refuses pr-number-mismatch when the explicit prNumber disagrees with the resolved PR', async () => {
    const namespace = buildTaskCloseOutNamespace({
      getCloseOutService: () => ({
        start: jest.fn(),
        status: jest.fn(),
        cleanupCompleted: jest.fn(),
      }),
      getWorkspaceRoot: () => input.workspaceRoot,
      readPhaseState: async () => 'none',
      getIndex: unlinkedIndex,
      getRepoId: () => 'repo',
      getLinks: () => [],
      getPrStatus: async () => ({
        kind: 'merged',
        number: 9,
        url: 'https://example.org/9',
      }),
    });

    await expect(
      namespace.closeOut({
        ...input,
        branch: 'evidence-branch',
        prNumber: 999,
      }),
    ).resolves.toEqual({
      status: 'refused',
      reason: 'pr-number-mismatch',
    });
  });

  it('treats a whitespace-only explicit branch as absent (M2)', async () => {
    const getPrStatus = jest.fn();
    const namespace = buildTaskCloseOutNamespace({
      getCloseOutService: () => ({
        start: jest.fn(),
        status: jest.fn(),
        cleanupCompleted: jest.fn(),
      }),
      getWorkspaceRoot: () => input.workspaceRoot,
      readPhaseState: async () => 'none',
      getIndex: unlinkedIndex,
      getRepoId: () => 'repo',
      getLinks: () => [],
      getPrStatus,
    });

    await expect(
      namespace.closeOut({ ...input, branch: '   ' }),
    ).resolves.toEqual({
      status: 'refused',
      reason: 'No linked task worktree and branch.',
    });
    expect(getPrStatus).not.toHaveBeenCalled();
  });

  it('keeps the unchanged refusal when neither a live link nor an explicit branch exists', async () => {
    const getPrStatus = jest.fn();
    const namespace = buildTaskCloseOutNamespace({
      getCloseOutService: () => ({
        start: jest.fn(),
        status: jest.fn(),
        cleanupCompleted: jest.fn(),
      }),
      getWorkspaceRoot: () => input.workspaceRoot,
      readPhaseState: async () => 'none',
      getIndex: unlinkedIndex,
      getRepoId: () => 'repo',
      getLinks: () => [],
      getPrStatus,
    });

    await expect(namespace.closeOut(input)).resolves.toEqual({
      status: 'refused',
      reason: 'No linked task worktree and branch.',
    });
    expect(getPrStatus).not.toHaveBeenCalled();
  });

  it('returns a retryable failure when storage throws', async () => {
    const { namespace, start } = setup();
    start.mockImplementation(() => {
      throw new Error('Storage unavailable');
    });

    await expect(namespace.closeOut(input)).resolves.toEqual({
      status: 'retryable-failure',
      reason: 'Task close-out is temporarily unavailable.',
    });
  });

  it('returns the conflict and nullable step details in status', async () => {
    const { namespace, status } = setup();
    const detail = '{"feeds":2}';
    status.mockReturnValue({
      ...conflictedRun,
      steps: [
        {
          step: 'memory',
          state: 'ok',
          reason: null,
          attempts: 1,
          waits: 0,
          detail: null,
        },
        {
          step: 'learning',
          state: 'pending',
          reason: 'waiting',
          attempts: 0,
          waits: 1,
          detail,
        },
      ],
    });

    await expect(
      namespace.closeOutStatus({ runId: run.runId }),
    ).resolves.toMatchObject({
      status: 'found',
      runId: run.runId,
      identityConflict,
      outcomes: {
        memory: { state: 'succeeded', detail: null },
        learning: { state: 'pending', reason: 'waiting', detail },
        worktree: { detail: null },
        branch: { detail: null },
      },
    });
    expect(status).toHaveBeenCalledWith(run.runId);
  });

  it('returns an explicit null for a run without an identity conflict', async () => {
    const { namespace, status } = setup();
    status.mockReturnValue(run);

    await expect(
      namespace.closeOutStatus({ runId: run.runId }),
    ).resolves.toMatchObject({
      status: 'found',
      identityConflict: null,
    });
  });

  it('returns not-found for an unknown run', async () => {
    const { namespace, status } = setup();
    status.mockReturnValue(null);

    await expect(
      namespace.closeOutStatus({ runId: 'unknown' }),
    ).resolves.toEqual({
      status: 'not-found',
    });
  });

  it('returns unavailable when the host supplies no close-out service', async () => {
    const namespace = buildTaskCloseOutNamespace({
      getIndex: () => undefined,
      getWorkspaceRoot: () => input.workspaceRoot,
      readPhaseState: async () => 'none',
    });

    await expect(namespace.closeOut(input)).resolves.toMatchObject({
      status: 'unavailable',
    });
    await expect(
      namespace.closeOutStatus({ runId: run.runId }),
    ).resolves.toMatchObject({
      status: 'unavailable',
    });
  });

  it('forwards autoCloseSessions and surfaces sessions outcome in closeOutStatus', async () => {
    const start = jest.fn().mockReturnValue({ kind: 'run', record: run });
    const status = jest.fn().mockReturnValue({
      ...run,
      sessions: {
        state: 'succeeded',
        reason: null,
        closed: ['c-1'],
        deferred: [],
        skipped: [{ sessionId: 'c-2', reason: 'live-turn' }],
      },
    });
    const namespace = buildTaskCloseOutNamespace({
      getCloseOutService: () => ({
        start,
        status,
        cleanupCompleted: jest.fn(),
      }),
      getIndex: () =>
        ({
          ensureStarted: jest.fn().mockResolvedValue(undefined),
          getDetail: jest
            .fn()
            .mockResolvedValue({ status: 'done', frontmatterValid: true }),
        }) as never,
      getWorkspaceRoot: () => input.workspaceRoot,
      readPhaseState: async () => 'none',
      getRepoId: () => 'repo-1',
      getLinks: () => [
        { sessionId: 'c-1', worktreePath: '/wt/task', branch: 'feat/task' },
      ],
      getPrStatus: jest.fn().mockResolvedValue({
        kind: 'merged',
        number: 42,
        url: 'https://github.com/org/repo/pull/42',
      }),
      allowRemoval: () => false,
      autoCloseSessions: () => true,
    });

    await expect(namespace.closeOut(input)).resolves.toEqual({
      status: 'accepted',
      runId: run.runId,
    });
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ autoCloseSessions: true }),
      true,
    );
    await expect(
      namespace.closeOutStatus({ runId: run.runId }),
    ).resolves.toMatchObject({
      status: 'found',
      sessions: {
        state: 'succeeded',
        reason: null,
        closed: ['c-1'],
        deferred: [],
        skipped: [{ sessionId: 'c-2', reason: 'live-turn' }],
      },
    });
  });
});
