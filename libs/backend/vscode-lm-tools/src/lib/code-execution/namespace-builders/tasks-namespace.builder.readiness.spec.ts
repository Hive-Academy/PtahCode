import 'reflect-metadata';
/**
 * `ptah.tasks.create` readiness with a `worktreePath` (TASK_2026_2397_c4d1).
 *
 * Every create with a worktree path timed out after the 10 s pre-claim budget
 * because readiness awaited the first (30-40 s) index start of the new
 * worktree root. Pinned here:
 *  - a registered worktree with a never-starting index still creates;
 *  - an unregistered path is still refused;
 *  - a slow `git worktree list` times out with the sub-step named.
 */
import { realpath } from 'node:fs/promises';
import { execGit } from '@ptah-extension/vscode-core';

import {
  buildTasksNamespace,
  type TaskSpecIndexLike,
  type TaskSpecWriterLike,
} from './tasks-namespace.builder';

jest.mock('node:fs/promises', () => ({
  ...jest.requireActual('node:fs/promises'),
  realpath: jest.fn(),
}));

jest.mock('@ptah-extension/vscode-core', () => ({
  ...jest.requireActual('@ptah-extension/vscode-core'),
  execGit: jest.fn(),
}));

// `worktreePath` must be absolute on the host that runs the spec.
const ROOT = process.platform === 'win32' ? 'd:/repo' : '/repo';
const WORKTREE = `${ROOT}/.claude-worktrees/fix-a`;

const realpathMock = realpath as unknown as jest.Mock;
const execGitMock = execGit as unknown as jest.Mock;

function porcelain(paths: readonly string[]): string {
  return paths
    .map((p) => `worktree ${p}\0HEAD abc\0branch refs/heads/x\0\0`)
    .join('');
}

function build() {
  const info = jest.fn();
  const writer = {
    create: jest.fn().mockResolvedValue({
      success: true,
      task: { id: 'TASK_2026_400', folderName: 'TASK_2026_400' },
    }),
    updateMetadata: jest.fn(),
  };
  const index = {
    ensureStarted: jest.fn(() => new Promise<void>(() => undefined)),
    list: jest.fn(),
    getDetail: jest.fn(),
  };
  const tasks = buildTasksNamespace({
    getWriter: () => writer as unknown as TaskSpecWriterLike,
    getIndex: () => index as unknown as TaskSpecIndexLike,
    getWorkspaceRoot: () => ROOT,
    readPhaseState: async () => 'none',
    logger: {
      info,
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    } as never,
  });
  return { tasks, writer, index, info };
}

function readinessEnd(info: jest.Mock): Record<string, unknown> | undefined {
  return info.mock.calls.find(
    ([message, meta]) =>
      message === '[tasks] task create phase' && meta?.event === 'end',
  )?.[1];
}

describe('ptah_task_create readiness with a worktreePath', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    realpathMock.mockReset().mockImplementation(async (value: string) => value);
    execGitMock.mockReset();
  });
  afterEach(() => jest.useRealTimers());

  it('creates in a registered worktree while its index start never resolves', async () => {
    execGitMock.mockResolvedValue({
      stdout: porcelain([ROOT, WORKTREE]),
      stderr: '',
      exitCode: 0,
    });
    const { tasks, writer, index, info } = build();

    const pending = tasks.create({
      title: 'In worktree',
      type: 'FEATURE',
      worktreePath: WORKTREE,
    });
    await jest.advanceTimersByTimeAsync(1_000);

    await expect(
      Promise.race([pending, Promise.resolve('unsettled')]),
    ).resolves.toMatchObject({
      ok: true,
      task: { id: 'TASK_2026_400' },
    });
    expect(index.ensureStarted).toHaveBeenCalledWith(WORKTREE);
    expect(writer.create).toHaveBeenCalledWith(
      WORKTREE,
      { title: 'In worktree', type: 'FEATURE' },
      expect.objectContaining({ preClaimDeadlineMs: expect.any(Number) }),
    );
    expect(readinessEnd(info)).toMatchObject({
      outcome: 'ok',
      indexStart: 'pending',
      stepsMs: {
        realpath: expect.any(Number),
        gitWorktreeList: expect.any(Number),
        worktreeRealpath: expect.any(Number),
      },
    });
  });

  it.each([
    { validationMs: 8_500 },
    { validationMs: 9_500 },
    { validationMs: 9_999 },
  ])(
    'hands the writer the whole remaining budget after $validationMs ms of validation with a stalled index',
    async ({ validationMs }) => {
      realpathMock.mockImplementationOnce(
        (value: string) =>
          new Promise((resolve) =>
            setTimeout(() => resolve(value), validationMs),
          ),
      );
      execGitMock.mockResolvedValue({
        stdout: porcelain([ROOT, WORKTREE]),
        stderr: '',
        exitCode: 0,
      });
      const { tasks, writer, index, info } = build();
      const started = Date.now();
      let writerCalledAt: number | undefined;
      writer.create.mockImplementationOnce(async () => {
        writerCalledAt = Date.now();
        return {
          success: true,
          task: { id: 'TASK_2026_400', folderName: 'TASK_2026_400' },
        };
      });

      const pending = tasks.create({
        title: 'Slow validation',
        type: 'FEATURE',
        worktreePath: WORKTREE,
      });
      // Not one millisecond past validation: the stalled index start must not
      // spend any of the writer's pre-claim budget.
      await jest.advanceTimersByTimeAsync(validationMs);

      await expect(
        Promise.race([pending, Promise.resolve('unsettled')]),
      ).resolves.toMatchObject({
        ok: true,
        task: { id: 'TASK_2026_400' },
      });
      expect(writer.create).toHaveBeenCalledWith(
        WORKTREE,
        { title: 'Slow validation', type: 'FEATURE' },
        expect.objectContaining({ preClaimDeadlineMs: started + 10_000 }),
      );
      expect(writerCalledAt).toBe(started + validationMs);
      expect(index.ensureStarted).toHaveBeenCalledWith(WORKTREE);
      const end = readinessEnd(info);
      expect(end).toMatchObject({ outcome: 'ok', indexStart: 'pending' });
      expect(end?.['stepsMs']).not.toHaveProperty('indexStart');
    },
  );

  it('creates and logs the failure when the background index start rejects', async () => {
    execGitMock.mockResolvedValue({
      stdout: porcelain([ROOT, WORKTREE]),
      stderr: '',
      exitCode: 0,
    });
    const { tasks, index, info } = build();
    index.ensureStarted.mockRejectedValueOnce(new Error('index offline'));

    await expect(
      tasks.create({
        title: 'Failed index',
        type: 'FEATURE',
        worktreePath: WORKTREE,
        requestId: 'idx-1',
      }),
    ).resolves.toMatchObject({ ok: true, requestId: 'idx-1' });
    await jest.advanceTimersByTimeAsync(0);
    expect(info).toHaveBeenCalledWith(
      '[tasks] task create index start failed',
      {
        requestId: 'idx-1',
        error: 'index offline',
      },
    );
  });

  it('still refuses a path that is not a registered worktree', async () => {
    execGitMock.mockResolvedValue({
      stdout: porcelain([ROOT]),
      stderr: '',
      exitCode: 0,
    });
    const { tasks, writer } = build();

    await expect(
      tasks.create({ title: 'Stray', type: 'FEATURE', worktreePath: WORKTREE }),
    ).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('registered git worktree'),
    });
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('names gitWorktreeList when git worktree list outlasts the readiness deadline', async () => {
    execGitMock.mockImplementation(() => new Promise(() => undefined));
    const { tasks, writer, info } = build();

    const pending = tasks.create({
      title: 'Slow git',
      type: 'FEATURE',
      worktreePath: WORKTREE,
    });
    await jest.advanceTimersByTimeAsync(10_000);

    await expect(pending).resolves.toMatchObject({
      ok: false,
      code: 'TASK_CREATE_TIMEOUT',
      phase: 'readiness:gitWorktreeList',
      outcome: 'no-claim',
      error: expect.stringContaining('gitWorktreeList'),
    });
    expect(writer.create).not.toHaveBeenCalled();
    expect(readinessEnd(info)).toMatchObject({
      outcome: 'timeout',
      slowStep: 'gitWorktreeList',
      stepsMs: { realpath: expect.any(Number) },
    });
  });

  it('names gitWorktreeList when the git queue deadline expires', async () => {
    execGitMock.mockRejectedValue(
      Object.assign(new Error('queued past deadline'), {
        code: 'GIT_QUEUE_DEADLINE',
      }),
    );
    const { tasks } = build();

    await expect(
      tasks.create({
        title: 'Saturated queue',
        type: 'FEATURE',
        worktreePath: WORKTREE,
        requestId: 'q-1',
      }),
    ).resolves.toMatchObject({
      ok: false,
      code: 'TASK_CREATE_TIMEOUT',
      phase: 'readiness:gitWorktreeList',
      outcome: 'unknown',
      requestId: 'q-1',
    });
  });
});
