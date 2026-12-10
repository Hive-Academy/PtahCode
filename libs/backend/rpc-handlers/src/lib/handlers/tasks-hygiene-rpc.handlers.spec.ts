import 'reflect-metadata';
import { RpcUserError } from '@ptah-extension/vscode-core';
import type { Logger, RpcHandler, WebviewManager } from '@ptah-extension/vscode-core';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type { TaskHygieneBatchService } from '@ptah-extension/task-specs';
import { TasksHygieneRpcHandlers } from './tasks-hygiene-rpc.handlers';

const ROOT = 'D:/work/repo';

type Method = (params: unknown) => Promise<unknown>;

function makeHarness() {
  const methods = new Map<string, Method>();
  const rpcHandler = {
    registerMethod: jest.fn((name: string, fn: Method) => {
      methods.set(name, fn);
    }),
  } as unknown as RpcHandler;
  const broadcastMessage = jest.fn(async () => undefined);
  const webviewManager = { broadcastMessage } as unknown as WebviewManager;
  const workspace = {
    getWorkspaceRoot: jest.fn(() => ROOT),
    getWorkspaceFolders: jest.fn(() => [ROOT]),
  } as unknown as IWorkspaceProvider;
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } as unknown as Logger;
  const hygiene = {
    plan: jest.fn(),
    apply: jest.fn(),
    undo: jest.fn(),
    diff: jest.fn(),
    restore: jest.fn(),
  };
  const handlers = new TasksHygieneRpcHandlers(
    logger,
    rpcHandler,
    webviewManager,
    workspace,
    hygiene as unknown as TaskHygieneBatchService,
  );
  handlers.register();
  const call = (name: string, params: unknown) => {
    const fn = methods.get(name);
    if (!fn) throw new Error(`not registered: ${name}`);
    return fn(params);
  };
  return { call, hygiene, broadcastMessage, logger, methods };
}

describe('TasksHygieneRpcHandlers', () => {
  it('registers exactly its five methods', () => {
    const { methods } = makeHarness();
    expect([...methods.keys()].sort()).toEqual([...TasksHygieneRpcHandlers.METHODS].sort());
  });

  it('tasks:hygienePlan returns the plan from the open root', async () => {
    const { call, hygiene } = makeHarness();
    const plan = { planId: 'p1', rows: [] };
    hygiene.plan.mockResolvedValue({ ok: true, value: plan });

    await expect(call('tasks:hygienePlan', {})).resolves.toEqual({ ok: true, plan });
    expect(hygiene.plan).toHaveBeenCalledWith(expect.stringMatching(/repo$/i));
  });

  it('passes a typed failure through as { ok: false, error }', async () => {
    const { call, hygiene } = makeHarness();
    const error = { code: 'HYGIENE_UNAVAILABLE', message: 'desktop only' };
    hygiene.plan.mockResolvedValue({ ok: false, error });

    await expect(call('tasks:hygienePlan', {})).resolves.toEqual({ ok: false, error });
  });

  it('refuses a workspace root that is not an open folder', async () => {
    const { call, hygiene } = makeHarness();

    await expect(call('tasks:hygienePlan', { workspaceRoot: 'C:/elsewhere' })).rejects.toBeInstanceOf(
      RpcUserError,
    );
    expect(hygiene.plan).not.toHaveBeenCalled();
  });

  it('rejects malformed params with INVALID_PARAMS', async () => {
    const { call, hygiene } = makeHarness();

    await expect(call('tasks:hygieneApply', { planId: 'p', rowIds: 'all' })).rejects.toThrow(
      'Invalid task hygiene request parameters.',
    );
    await expect(call('tasks:hygieneUndo', { batchId: '../x' })).rejects.toThrow(
      'Invalid task hygiene request parameters.',
    );
    expect(hygiene.apply).not.toHaveBeenCalled();
    expect(hygiene.undo).not.toHaveBeenCalled();
  });

  it('tasks:hygieneApply forwards the selection and pushes progress', async () => {
    const { call, hygiene, broadcastMessage } = makeHarness();
    const result = { batchId: '20261206-101112', applied: [], skipped: [], failed: [] };
    hygiene.apply.mockImplementation(
      async (_root: string, _planId: string, _rows: string[], onProgress: (p: unknown) => void) => {
        onProgress({ batchId: '20261206-101112', done: 1, total: 1 });
        return { ok: true, value: result };
      },
    );

    await expect(
      call('tasks:hygieneApply', { planId: 'p1', rowIds: ['repair:TASK_1'] }),
    ).resolves.toEqual({ ok: true, result });
    expect(hygiene.apply).toHaveBeenCalledWith(
      expect.any(String),
      'p1',
      ['repair:TASK_1'],
      expect.any(Function),
    );
    expect(broadcastMessage).toHaveBeenCalledWith('tasks:hygieneProgress', {
      batchId: '20261206-101112',
      done: 1,
      total: 1,
    });
  });

  it('tasks:hygieneUndo and tasks:hygieneDiff map the service results', async () => {
    const { call, hygiene } = makeHarness();
    hygiene.undo.mockResolvedValue({ ok: true, value: { batchId: '20261206-101112', commitSha: 'abc' } });
    hygiene.diff.mockResolvedValue({ ok: true, value: { files: [{ path: 'a', patch: '+' }], truncated: true } });

    await expect(call('tasks:hygieneUndo', { batchId: '20261206-101112' })).resolves.toEqual({
      ok: true,
      batchId: '20261206-101112',
      commitSha: 'abc',
    });
    await expect(call('tasks:hygieneDiff', { batchId: '20261206-101112' })).resolves.toEqual({
      ok: true,
      files: [{ path: 'a', patch: '+' }],
      truncated: true,
    });
  });

  it('tasks:hygieneRestore forwards taskId and maps delivery receipt and typed failure (0e.9, Finding 2)', async () => {
    const { call, hygiene } = makeHarness();
    const receipt = {
      taskId: 'TASK_2026_050',
      status: 'in_progress',
      statusInferred: false,
      targetBranch: 'chore/task-hygiene-20261206-101112',
      targetWorktree: 'D:/work/repo/.claude-worktrees/task-hygiene-20261206-101112',
      commitSha: 'c'.repeat(40),
    };
    hygiene.restore.mockResolvedValueOnce({ ok: true, value: receipt });

    await expect(call('tasks:hygieneRestore', { taskId: 'TASK_2026_050' })).resolves.toEqual({
      ok: true,
      ...receipt,
    });
    expect(hygiene.restore).toHaveBeenCalledWith(expect.stringMatching(/repo$/i), 'TASK_2026_050');

    const error = { code: 'HYGIENE_UNAVAILABLE', message: 'desktop only' };
    hygiene.restore.mockResolvedValueOnce({ ok: false, error });
    await expect(call('tasks:hygieneRestore', { taskId: 'TASK_2026_050' })).resolves.toEqual({
      ok: false,
      error,
    });

    await expect(call('tasks:hygieneRestore', { taskId: '' })).rejects.toThrow(
      'Invalid task hygiene request parameters.',
    );
    await expect(
      call('tasks:hygieneRestore', { workspaceRoot: 'C:/elsewhere', taskId: 'TASK_2026_050' }),
    ).rejects.toBeInstanceOf(RpcUserError);
  });

  it('tasks:hygieneRestore refuses a sibling worktree path inside the open folder with UNAUTHORIZED_WORKSPACE (Finding 1)', async () => {
    const { call, hygiene } = makeHarness();

    const siblingErr = await call('tasks:hygieneRestore', {
      workspaceRoot: `${ROOT}/.claude-worktrees/feature-x`,
      taskId: 'TASK_2026_050',
    }).catch((e: unknown) => e);
    expect(siblingErr).toBeInstanceOf(RpcUserError);
    expect((siblingErr as RpcUserError).errorCode).toBe('UNAUTHORIZED_WORKSPACE');
    expect(hygiene.restore).not.toHaveBeenCalled();

    const externalErr = await call('tasks:hygieneRestore', {
      workspaceRoot: 'C:/other-worktree',
      taskId: 'TASK_2026_050',
    }).catch((e: unknown) => e);
    expect(externalErr).toBeInstanceOf(RpcUserError);
    expect((externalErr as RpcUserError).errorCode).toBe('UNAUTHORIZED_WORKSPACE');
    expect(hygiene.restore).not.toHaveBeenCalled();

    // The exact open workspace root is accepted.
    hygiene.restore.mockResolvedValueOnce({
      ok: true,
      value: {
        taskId: 'TASK_2026_050',
        status: 'backlog',
        statusInferred: true,
        targetBranch: 'chore/task-hygiene-20261206-101112',
        targetWorktree: 'D:/work/repo/.claude-worktrees/task-hygiene-20261206-101112',
        commitSha: 'a'.repeat(40),
      },
    });
    await expect(
      call('tasks:hygieneRestore', { workspaceRoot: ROOT, taskId: 'TASK_2026_050' }),
    ).resolves.toMatchObject({ ok: true, taskId: 'TASK_2026_050' });
    expect(hygiene.restore).toHaveBeenCalledTimes(1);
  });

  it('tasks:hygieneRestore passes optional requestId through and rejects empty requestId (r3 C)', async () => {
    const { call, hygiene } = makeHarness();
    const receipt = {
      taskId: 'TASK_2026_050',
      status: 'in_progress',
      statusInferred: false,
      targetBranch: 'chore/task-hygiene-20261206-101112',
      targetWorktree: 'D:/work/repo/.claude-worktrees/task-hygiene-20261206-101112',
      commitSha: 'c'.repeat(40),
    };
    hygiene.restore.mockResolvedValueOnce({ ok: true, value: receipt });

    await expect(
      call('tasks:hygieneRestore', {
        taskId: 'TASK_2026_050',
        requestId: 'restore-op-123',
      }),
    ).resolves.toEqual({ ok: true, ...receipt });
    expect(hygiene.restore).toHaveBeenCalledWith(
      expect.stringMatching(/repo$/i),
      'TASK_2026_050',
      'restore-op-123',
    );

    await expect(
      call('tasks:hygieneRestore', { taskId: 'TASK_2026_050', requestId: '' }),
    ).rejects.toThrow('Invalid task hygiene request parameters.');
  });

  it('sanitizes an unexpected failure and logs it server-side', async () => {
    const { call, hygiene, logger } = makeHarness();
    const original = new Error('ENOENT D:/secret/path');
    hygiene.diff.mockRejectedValue(original);

    const thrown = await call('tasks:hygieneDiff', { batchId: '20261206-101112' }).catch(
      (error: unknown) => error,
    );
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe('The task hygiene batch failed unexpectedly.');
    // The cause chain is kept for server-side diagnostics; the message stays sanitized.
    expect((thrown as Error).cause).toBe(original);
    expect(logger.error).toHaveBeenCalled();
  });
});
