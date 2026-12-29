import 'reflect-metadata';
import * as probeFs from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { REMOTE_FILE_REFUSAL_MESSAGE } from '../remote-access/remote-file-access-policy';
import { runWithRpcSource } from '../remote-access/rpc-caller-context';
import { RpcUserError } from '@ptah-extension/vscode-core';
import type {
  Logger,
  RpcHandler,
  WebviewManager,
} from '@ptah-extension/vscode-core';
import {
  FileType,
  type FileStat,
  type IFileSystemProvider,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  NoOpTaskFolderVisibility,
  NoOpTaskIndexNotifier,
  TaskDoctorService,
  TaskHygieneBatchService,
  TaskWriterService,
  type TaskHygieneGitPort,
} from '@ptah-extension/task-specs';
import { TasksHygieneRpcHandlers } from './tasks-hygiene-rpc.handlers';

const ROOT = 'D:/work/repo';

type Method = (params: unknown) => Promise<unknown>;

function makeHarness(root: string = ROOT) {
  const methods = new Map<string, Method>();
  const rpcHandler = {
    registerMethod: jest.fn((name: string, fn: Method) => {
      methods.set(name, fn);
    }),
  } as unknown as RpcHandler;
  const broadcastMessage = jest.fn(async () => undefined);
  const webviewManager = { broadcastMessage } as unknown as WebviewManager;
  const workspace = {
    getWorkspaceRoot: jest.fn(() => root),
    getWorkspaceFolders: jest.fn(() => [root]),
  } as unknown as IWorkspaceProvider;
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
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
    expect([...methods.keys()].sort()).toEqual(
      [...TasksHygieneRpcHandlers.METHODS].sort(),
    );
  });

  it('tasks:hygienePlan returns the plan from the open root', async () => {
    const { call, hygiene } = makeHarness();
    const plan = { planId: 'p1', rows: [] };
    hygiene.plan.mockResolvedValue({ ok: true, value: plan });

    await expect(call('tasks:hygienePlan', {})).resolves.toEqual({
      ok: true,
      plan,
    });
    expect(hygiene.plan).toHaveBeenCalledWith(expect.stringMatching(/repo$/i));
  });

  it('passes a typed failure through as { ok: false, error }', async () => {
    const { call, hygiene } = makeHarness();
    const error = { code: 'HYGIENE_UNAVAILABLE', message: 'desktop only' };
    hygiene.plan.mockResolvedValue({ ok: false, error });

    await expect(call('tasks:hygienePlan', {})).resolves.toEqual({
      ok: false,
      error,
    });
  });

  it('refuses a workspace root that is not an open folder', async () => {
    const { call, hygiene } = makeHarness();

    await expect(
      call('tasks:hygienePlan', { workspaceRoot: 'C:/elsewhere' }),
    ).rejects.toBeInstanceOf(RpcUserError);
    expect(hygiene.plan).not.toHaveBeenCalled();
  });

  it('rejects malformed params with INVALID_PARAMS', async () => {
    const { call, hygiene } = makeHarness();

    await expect(
      call('tasks:hygieneApply', { planId: 'p', rowIds: 'all' }),
    ).rejects.toThrow('Invalid task hygiene request parameters.');
    await expect(
      call('tasks:hygieneUndo', { batchId: '../x' }),
    ).rejects.toThrow('Invalid task hygiene request parameters.');
    expect(hygiene.apply).not.toHaveBeenCalled();
    expect(hygiene.undo).not.toHaveBeenCalled();
  });

  it('tasks:hygieneApply forwards the selection and pushes progress', async () => {
    const { call, hygiene, broadcastMessage } = makeHarness();
    const result = {
      batchId: '20261206-101112',
      applied: [],
      skipped: [],
      failed: [],
    };
    hygiene.apply.mockImplementation(
      async (
        _root: string,
        _planId: string,
        _rows: string[],
        onProgress: (p: unknown) => void,
      ) => {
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
    hygiene.undo.mockResolvedValue({
      ok: true,
      value: { batchId: '20261206-101112', commitSha: 'abc' },
    });
    hygiene.diff.mockResolvedValue({
      ok: true,
      value: { files: [{ path: 'a', patch: '+' }], truncated: true },
    });

    await expect(
      call('tasks:hygieneUndo', { batchId: '20261206-101112' }),
    ).resolves.toEqual({
      ok: true,
      batchId: '20261206-101112',
      commitSha: 'abc',
    });
    await expect(
      call('tasks:hygieneDiff', { batchId: '20261206-101112' }),
    ).resolves.toEqual({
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
      targetWorktree:
        'D:/work/repo/.claude-worktrees/task-hygiene-20261206-101112',
      commitSha: 'c'.repeat(40),
    };
    hygiene.restore.mockResolvedValueOnce({ ok: true, value: receipt });

    await expect(
      call('tasks:hygieneRestore', { taskId: 'TASK_2026_050' }),
    ).resolves.toEqual({
      ok: true,
      ...receipt,
    });
    expect(hygiene.restore).toHaveBeenCalledWith(
      expect.stringMatching(/repo$/i),
      'TASK_2026_050',
    );

    const error = { code: 'HYGIENE_UNAVAILABLE', message: 'desktop only' };
    hygiene.restore.mockResolvedValueOnce({ ok: false, error });
    await expect(
      call('tasks:hygieneRestore', { taskId: 'TASK_2026_050' }),
    ).resolves.toEqual({
      ok: false,
      error,
    });

    await expect(call('tasks:hygieneRestore', { taskId: '' })).rejects.toThrow(
      'Invalid task hygiene request parameters.',
    );
    await expect(
      call('tasks:hygieneRestore', {
        workspaceRoot: 'C:/elsewhere',
        taskId: 'TASK_2026_050',
      }),
    ).rejects.toBeInstanceOf(RpcUserError);
  });

  it('tasks:hygieneRestore refuses a sibling worktree path inside the open folder with UNAUTHORIZED_WORKSPACE (Finding 1)', async () => {
    const { call, hygiene } = makeHarness();

    const siblingErr = await call('tasks:hygieneRestore', {
      workspaceRoot: `${ROOT}/.claude-worktrees/feature-x`,
      taskId: 'TASK_2026_050',
    }).catch((e: unknown) => e);
    expect(siblingErr).toBeInstanceOf(RpcUserError);
    expect((siblingErr as RpcUserError).errorCode).toBe(
      'UNAUTHORIZED_WORKSPACE',
    );
    expect(hygiene.restore).not.toHaveBeenCalled();

    const externalErr = await call('tasks:hygieneRestore', {
      workspaceRoot: 'C:/other-worktree',
      taskId: 'TASK_2026_050',
    }).catch((e: unknown) => e);
    expect(externalErr).toBeInstanceOf(RpcUserError);
    expect((externalErr as RpcUserError).errorCode).toBe(
      'UNAUTHORIZED_WORKSPACE',
    );
    expect(hygiene.restore).not.toHaveBeenCalled();

    // The exact open workspace root is accepted.
    hygiene.restore.mockResolvedValueOnce({
      ok: true,
      value: {
        taskId: 'TASK_2026_050',
        status: 'backlog',
        statusInferred: true,
        targetBranch: 'chore/task-hygiene-20261206-101112',
        targetWorktree:
          'D:/work/repo/.claude-worktrees/task-hygiene-20261206-101112',
        commitSha: 'a'.repeat(40),
      },
    });
    await expect(
      call('tasks:hygieneRestore', {
        workspaceRoot: ROOT,
        taskId: 'TASK_2026_050',
      }),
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
      targetWorktree:
        'D:/work/repo/.claude-worktrees/task-hygiene-20261206-101112',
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

    const thrown = await call('tasks:hygieneDiff', {
      batchId: '20261206-101112',
    }).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe(
      'The task hygiene batch failed unexpectedly.',
    );
    // The cause chain is kept for server-side diagnostics; the message stays sanitized.
    expect((thrown as Error).cause).toBe(original);
    expect(logger.error).toHaveBeenCalled();
  });
});

it('returns remote content copies while preserving the hygiene service result', async () => {
  const { call, hygiene } = makeHarness();
  const value = {
    files: [
      { path: '.env', patch: 'example-token-value' },
      {
        path: 'notes.md',
        patch:
          'diff --git a/notes.md b/notes.md\n--- a/notes.md\n+++ b/notes.md\n@@ -0,0 +1 @@\n+example text\n',
      },
    ],
    truncated: false,
  };
  hygiene.diff.mockResolvedValue({ ok: true, value });
  const invoke = () =>
    call('tasks:hygieneDiff', { batchId: '20261206-101112' });
  const before = await runWithRpcSource({ kind: 'desktop' }, invoke);
  const remote = await runWithRpcSource(
    { kind: 'remote', deviceId: 'device-a', clientId: 'client-a' },
    invoke,
  );
  const after = await runWithRpcSource({ kind: 'desktop' }, invoke);
  expect(remote).toEqual({
    ok: true,
    files: [{ path: '.env', patch: '', contentHidden: true }, value.files[1]],
    truncated: false,
  });
  expect(before).toEqual(after);
  expect(value.files[0].patch).toBe('example-token-value');
  expect(hygiene.diff).toHaveBeenCalledTimes(3);
});

it('hides the remote patch of a section whose rename source is a listed path', async () => {
  const { call, hygiene } = makeHarness();
  const renamed = {
    path: 'notes.md',
    patch:
      'diff --git a/.env b/notes.md\nrename from .env\nrename to notes.md\n@@ -1 +1 @@\n+example text',
  };
  const plain = {
    path: 'docs/readme.md',
    patch:
      'diff --git a/docs/readme.md b/docs/readme.md\n--- a/docs/readme.md\n+++ b/docs/readme.md\n@@ -0,0 +1 @@\n+example text',
  };
  hygiene.diff.mockResolvedValue({
    ok: true,
    value: { files: [renamed, plain], truncated: false },
  });
  const remote = await runWithRpcSource(
    { kind: 'remote', deviceId: 'device-a', clientId: 'client-a' },
    () => call('tasks:hygieneDiff', { batchId: '20261206-101112' }),
  );
  expect(remote).toEqual({
    ok: true,
    files: [{ path: 'notes.md', patch: '', contentHidden: true }, plain],
    truncated: false,
  });
  const desktop = await runWithRpcSource({ kind: 'desktop' }, () =>
    call('tasks:hygieneDiff', { batchId: '20261206-101112' }),
  );
  expect(desktop).toEqual({
    ok: true,
    files: [renamed, plain],
    truncated: false,
  });
});

describe('remote tasks:hygieneDiff section names', () => {
  async function remoteFile(file: { path: string; patch: string }) {
    const { call, hygiene } = makeHarness();
    hygiene.diff.mockResolvedValue({
      ok: true,
      value: { files: [file], truncated: false },
    });
    const invoke = () =>
      call('tasks:hygieneDiff', { batchId: '20261206-101112' });
    const desktop = await runWithRpcSource({ kind: 'desktop' }, invoke);
    expect(desktop).toMatchObject({ files: [file] });
    const remote = (await runWithRpcSource(
      { kind: 'remote', deviceId: 'device-a', clientId: 'client-a' },
      invoke,
    )) as { files: unknown[] };
    return remote.files[0];
  }
  const hidden = { path: 'notes.md', patch: '', contentHidden: true };
  const renamed = (from: string) => ({
    path: 'notes.md',
    patch: `diff --git "a/x" b/notes.md\nsimilarity index 90%\nrename from ${from}\nrename to notes.md\nindex 1111111..2222222 100644\n--- ${from.replace('"', '"a/')}\n+++ b/notes.md\n@@ -1 +1 @@\n-old\n+example text\n`,
  });

  it.each([
    ['non-ASCII bytes', '".env.caf\\303\\251"'],
    ['a tab', '".env.a\\tb"'],
    ['a quote', '".env.say \\"hi\\""'],
    ['a backslash', '".ssh/a\\\\b"'],
    ['a backslash in a restricted name', '".env.a\\\\b"'],
  ])(
    'hides a section whose quoted source is a restricted file: %s',
    async (_, from) => {
      expect(await remoteFile(renamed(from))).toEqual(hidden);
    },
  );

  it('keeps a section whose quoted source is an ordinary file', async () => {
    const file = renamed('"docs/caf\\303\\251 \\"1\\".md"');
    expect(await remoteFile(file)).toEqual(file);
  });

  it.each([
    ['no header', '+example text\n'],
    ['an open quote', renamed('"docs/readme.md').patch],
    ['an unknown escape', renamed('"docs/\\q.md"').patch],
    [
      'a missing rename target',
      'diff --git a/a.md b/notes.md\nrename from a.md\n@@ -1 +1 @@\n+example text\n',
    ],
    [
      'an unknown header line',
      'diff --git a/notes.md b/notes.md\nexample header\n@@ -1 +1 @@\n+example text\n',
    ],
    [
      'two different names without a rename',
      'diff --git a/a.md b/notes.md\nindex 1..2 100644\n@@ -1 +1 @@\n+example text\n',
    ],
    [
      'a second section',
      'diff --git a/notes.md b/notes.md\nold mode 100644\nnew mode 100755\ndiff --git a/.env b/.env\n@@ -1 +1 @@\n+example text\n',
    ],
  ])('hides a section with %s', async (_, patch) => {
    expect(await remoteFile({ path: 'notes.md', patch })).toEqual(hidden);
  });

  it.each([
    ['deleted line', '--- a/.env'],
    ['added line', '+++ b/.env'],
    ['line after a carriage return', '+text\rrename from .env'],
    ['line after a line separator', '+text\u2028--- a/.env'],
  ])('does not read a name from the body: %s', async (_, line) => {
    const file = {
      path: 'my b/notes.md',
      patch: `diff --git a/my b/notes.md b/my b/notes.md\nindex 1111111..2222222 100644\n--- a/my b/notes.md\t\n+++ b/my b/notes.md\t\n@@ -1 +1 @@\n${line}\n`,
    };
    expect(await remoteFile(file)).toEqual(file);
  });
});

function supportsPolicyFileLinks(): boolean {
  const directory = probeFs.mkdtempSync(
    path.join(os.tmpdir(), 'hygiene-link-probe-'),
  );
  try {
    probeFs.writeFileSync(path.join(directory, 'target.txt'), 'probe');
    probeFs.symlinkSync(
      path.join(directory, 'target.txt'),
      path.join(directory, 'link.md'),
      'file',
    );
    return true;
  } catch {
    return false;
  } finally {
    probeFs.rmSync(directory, { recursive: true, force: true });
  }
}

const policyLinkTest = supportsPolicyFileLinks() ? it : it.skip;

describe('remote tasks:hygienePlan response copies', () => {
  policyLinkTest(
    'hides linked carrier proposedText remotely across desktop -> remote -> desktop on one service result',
    async () => {
      const root = await fs.realpath(
        await fs.mkdtemp(path.join(os.tmpdir(), 'hygiene-plan-policy-')),
      );
      try {
        await fs.writeFile(path.join(root, '.env'), 'example-token-value');
        const linkedTaskDir = path.join(root, '.ptah/specs/TASK_2026_001');
        const plainTaskDir = path.join(root, '.ptah/specs/TASK_2026_002');
        await fs.mkdir(linkedTaskDir, { recursive: true });
        await fs.mkdir(plainTaskDir, { recursive: true });
        await fs.symlink(
          path.join(root, '.env'),
          path.join(linkedTaskDir, 'task.md'),
          'file',
        );
        await fs.writeFile(
          path.join(plainTaskDir, 'task.md'),
          '---\nstatus: backlog\n---\n',
        );

        const { call, hygiene } = makeHarness(root);
        const linkedRow = {
          id: 'repair:TASK_2026_001',
          kind: 'repair' as const,
          taskId: 'TASK_2026_001',
          title: 'Linked carrier',
          evidence: {
            kind: 'carrier-defects' as const,
            defects: ['status-missing' as const],
            declaredStatus: null,
          },
          changes: ['status: missing -> backlog'],
          becomesTerminal: false,
          defaultSelected: true,
          proposedText: 'example-token-value',
          ageDays: 1,
        };
        const plainRow = {
          id: 'repair:TASK_2026_002',
          kind: 'repair' as const,
          taskId: 'TASK_2026_002',
          title: 'Ordinary carrier',
          evidence: {
            kind: 'carrier-defects' as const,
            defects: ['title-missing' as const],
            declaredStatus: 'backlog',
          },
          changes: ['title'],
          becomesTerminal: false,
          defaultSelected: true,
          proposedText: '---\nstatus: backlog\ntitle: Ordinary carrier\n---\n',
          ageDays: 2,
        };
        const retiredRow = {
          id: 'merged:TASK_2026_003',
          kind: 'merged' as const,
          taskId: 'TASK_2026_003',
          title: 'Merged task',
          evidence: {
            kind: 'merged' as const,
            strength: 'strong' as const,
            shortSha: 'abcdef1',
            date: '2026-12-01',
            subject: 'feat: merged',
            prNumber: 42,
          },
          changes: ['status: in_progress -> done'],
          becomesTerminal: true,
          defaultSelected: false,
          proposedText: null,
          ageDays: 3,
        };
        const plan = {
          planId: 'plan-1',
          base: 'main',
          baseSha: 'a'.repeat(40),
          historyCommitsScanned: 0,
          rows: [linkedRow, plainRow, retiredRow],
          blockedCount: 0,
          warnings: [],
        };
        hygiene.plan.mockResolvedValue({ ok: true, value: plan });

        const invoke = () => call('tasks:hygienePlan', { workspaceRoot: root });
        const before = await runWithRpcSource({ kind: 'desktop' }, invoke);
        const remote = (await runWithRpcSource(
          { kind: 'remote', deviceId: 'device-a', clientId: 'client-a' },
          invoke,
        )) as { ok: true; plan: typeof plan };
        const after = await runWithRpcSource({ kind: 'desktop' }, invoke);

        expect(remote).toEqual({
          ok: true,
          plan: {
            ...plan,
            rows: [
              {
                ...linkedRow,
                title: linkedRow.taskId,
                changes: [],
                proposedText: '',
                contentHidden: true,
              },
              plainRow,
              retiredRow,
            ],
          },
        });
        expect(remote.plan).not.toBe(plan);
        expect(remote.plan.rows[0]).not.toBe(linkedRow);
        expect(linkedRow.proposedText).toBe('example-token-value');
        expect(linkedRow.title).toBe('Linked carrier');
        expect(linkedRow.changes).toEqual(['status: missing -> backlog']);
        expect(before).toEqual(after);
        expect(hygiene.plan).toHaveBeenCalledTimes(3);
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
  );

  policyLinkTest(
    'replaces inferred adopt row titles with taskId remotely when folder markdown documents are restricted across desktop -> remote -> desktop',
    async () => {
      const root = await fs.realpath(
        await fs.mkdtemp(path.join(os.tmpdir(), 'hygiene-adopt-policy-')),
      );
      try {
        await fs.writeFile(path.join(root, '.env'), 'example-token-value');
        const linkedAdoptDir = path.join(root, '.ptah/specs/TASK_2026_010');
        const credentialAdoptDir = path.join(root, '.ptah/specs/TASK_2026_011');
        const plainAdoptDir = path.join(root, '.ptah/specs/TASK_2026_012');
        await fs.mkdir(linkedAdoptDir, { recursive: true });
        await fs.mkdir(credentialAdoptDir, { recursive: true });
        await fs.mkdir(plainAdoptDir, { recursive: true });
        await fs.symlink(
          path.join(root, '.env'),
          path.join(linkedAdoptDir, 'context.md'),
          'file',
        );
        await fs.writeFile(
          path.join(credentialAdoptDir, 'credentials.md'),
          '# Example private heading\n',
        );
        await fs.writeFile(
          path.join(plainAdoptDir, 'context.md'),
          '# Ordinary adopt task\n',
        );

        const { call, hygiene } = makeHarness(root);
        const linkedAdoptRow = {
          id: 'adopt:TASK_2026_010',
          kind: 'adopt' as const,
          taskId: 'TASK_2026_010',
          title: 'Example secret heading',
          evidence: {
            kind: 'adoption' as const,
            inferredStatus: 'backlog' as const,
            inferredFrom: [],
          },
          changes: ['+ task.md', 'status: backlog (inferred)'],
          becomesTerminal: false,
          defaultSelected: true,
          proposedText: null,
          ageDays: 1,
        };
        const credentialAdoptRow = {
          ...linkedAdoptRow,
          id: 'adopt:TASK_2026_011',
          taskId: 'TASK_2026_011',
          title: 'Example private heading',
        };
        const plainAdoptRow = {
          ...linkedAdoptRow,
          id: 'adopt:TASK_2026_012',
          taskId: 'TASK_2026_012',
          title: 'Ordinary adopt task',
        };
        const plan = {
          planId: 'plan-adopt-1',
          base: 'main',
          baseSha: 'a'.repeat(40),
          historyCommitsScanned: 0,
          rows: [linkedAdoptRow, credentialAdoptRow, plainAdoptRow],
          blockedCount: 0,
          warnings: [],
        };
        hygiene.plan.mockResolvedValue({ ok: true, value: plan });

        const invoke = () => call('tasks:hygienePlan', { workspaceRoot: root });
        const before = await runWithRpcSource({ kind: 'desktop' }, invoke);
        const remote = (await runWithRpcSource(
          { kind: 'remote', deviceId: 'device-a', clientId: 'client-a' },
          invoke,
        )) as { ok: true; plan: typeof plan };
        const after = await runWithRpcSource({ kind: 'desktop' }, invoke);

        expect(remote).toEqual({
          ok: true,
          plan: {
            ...plan,
            rows: [
              {
                ...linkedAdoptRow,
                title: 'TASK_2026_010',
                changes: ['+ task.md'],
              },
              {
                ...credentialAdoptRow,
                title: 'TASK_2026_011',
                changes: ['+ task.md'],
              },
              plainAdoptRow,
            ],
          },
        });
        expect(linkedAdoptRow.title).toBe('Example secret heading');
        expect(credentialAdoptRow.title).toBe('Example private heading');
        expect(linkedAdoptRow.changes).toEqual([
          '+ task.md',
          'status: backlog (inferred)',
        ]);
        expect(before).toEqual(after);
        expect(hygiene.plan).toHaveBeenCalledTimes(3);
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
  );

  policyLinkTest(
    'refuses a restricted root on tasks:hygienePlan before calling the service',
    async () => {
      const root = await fs.realpath(
        await fs.mkdtemp(path.join(os.tmpdir(), 'hygiene-plan-root-')),
      );
      try {
        const target = path.join(root, '.aws');
        const linked = path.join(root, 'linked');
        await fs.mkdir(target);
        await fs.symlink(target, linked);

        const { call, hygiene } = makeHarness(root);
        await expect(
          runWithRpcSource(
            { kind: 'remote', deviceId: 'device-a', clientId: 'client-a' },
            () => call('tasks:hygienePlan', { workspaceRoot: linked }),
          ),
        ).rejects.toThrow(REMOTE_FILE_REFUSAL_MESSAGE);
        expect(hygiene.plan).not.toHaveBeenCalled();

        hygiene.plan.mockResolvedValue({
          ok: true,
          value: { planId: 'p1', rows: [] },
        });
        await expect(
          runWithRpcSource({ kind: 'desktop' }, () =>
            call('tasks:hygienePlan', { workspaceRoot: linked }),
          ),
        ).resolves.toEqual({ ok: true, plan: { planId: 'p1', rows: [] } });
        expect(hygiene.plan).toHaveBeenCalledTimes(1);
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
  );

  policyLinkTest(
    'sanitizes content-derived changes, declaredStatus, and supersededByTitle with real doctor and batch services across desktop -> remote -> desktop',
    async () => {
      const root = await fs.realpath(
        await fs.mkdtemp(path.join(os.tmpdir(), 'hygiene-doctor-policy-')),
      );
      try {
        await fs.writeFile(
          path.join(root, '.env'),
          '# Example secret heading\n\n**Status:** completed\n',
        );
        const linkedRepairDir = path.join(root, '.ptah/specs/TASK_2026_001');
        const plainDir = path.join(root, '.ptah/specs/TASK_2026_002');
        const linkedSuccessorDir = path.join(root, '.ptah/specs/TASK_2026_003');
        await fs.mkdir(linkedRepairDir, { recursive: true });
        await fs.mkdir(plainDir, { recursive: true });
        await fs.mkdir(linkedSuccessorDir, { recursive: true });

        await fs.symlink(
          path.join(root, '.env'),
          path.join(linkedRepairDir, 'task.md'),
          'file',
        );
        await fs.writeFile(
          path.join(plainDir, 'task.md'),
          '---\nid: TASK_2026_002\nstatus: backlog\ntitle: Ordinary earlier task\n---\n',
        );
        await fs.writeFile(
          path.join(root, '.env.notes'),
          '---\nid: TASK_2026_003\nstatus: in_progress\ntitle: Example linked successor\nduplicates:\n  - TASK_2026_002\n---\n',
        );
        await fs.symlink(
          path.join(root, '.env.notes'),
          path.join(linkedSuccessorDir, 'task.md'),
          'file',
        );

        const toType = (s: {
          isSymbolicLink: () => boolean;
          isFile: () => boolean;
          isDirectory: () => boolean;
        }) =>
          s.isSymbolicLink()
            ? FileType.SymbolicLink
            : s.isFile()
              ? FileType.File
              : s.isDirectory()
                ? FileType.Directory
                : FileType.Unknown;
        const diskFs: IFileSystemProvider = {
          readFile: (p) => fs.readFile(p, 'utf8'),
          readFileBytes: async (p) => new Uint8Array(await fs.readFile(p)),
          writeFile: (p, c) => fs.writeFile(p, c, 'utf8'),
          writeFileExclusive: (p, c) => fs.writeFile(p, c, { flag: 'wx' }),
          writeFileBytes: (p, c) => fs.writeFile(p, c),
          readDirectory: async (dir) =>
            (await fs.readdir(dir, { withFileTypes: true })).map((e) => ({
              name: e.name,
              type: toType(e),
            })),
          stat: async (p): Promise<FileStat> => {
            const s = await fs.stat(p);
            return {
              type: toType(s),
              ctime: s.ctimeMs,
              mtime: s.mtimeMs,
              size: s.size,
              nlink: s.nlink,
            };
          },
          lstat: async (p): Promise<FileStat> => {
            const s = await fs.lstat(p);
            return {
              type: toType(s),
              ctime: s.ctimeMs,
              mtime: s.mtimeMs,
              size: s.size,
              nlink: s.nlink,
            };
          },
          realpath: (p) => fs.realpath(p),
          readFileBoundedNoFollow: async () => ({
            bytes: new Uint8Array(),
            truncated: false,
          }),
          readFileRangeNoFollow: async () => ({
            bytes: new Uint8Array(),
            truncated: false,
          }),
          exists: async (p) => {
            try {
              await fs.access(p);
              return true;
            } catch {
              return false;
            }
          },
          rename: (a, b) => fs.rename(a, b),
          delete: (p) => fs.rm(p, { recursive: true, force: true }),
          createDirectory: async (p) => {
            await fs.mkdir(p, { recursive: true });
          },
          createDirectoryExclusive: async (p) => {
            await fs.mkdir(p);
          },
          copy: (src, dest) => fs.cp(src, dest, { recursive: true }),
          findFiles: async () => [],
          createFileWatcher: () => ({
            onDidChange: () => ({ dispose: () => undefined }),
            onDidCreate: () => ({ dispose: () => undefined }),
            onDidDelete: () => ({ dispose: () => undefined }),
            dispose: () => undefined,
          }),
        };

        const logger = {
          debug: jest.fn(),
          info: jest.fn(),
          warn: jest.fn(),
          error: jest.fn(),
        } as unknown as Logger;
        const writer = new TaskWriterService(
          diskFs,
          logger,
          new NoOpTaskIndexNotifier(),
          new NoOpTaskFolderVisibility(),
        );
        const doctor = new TaskDoctorService(diskFs, logger, writer);
        const gitPort: TaskHygieneGitPort = {
          resolveBase: jest.fn(async () => ({
            mainRoot: root,
            base: 'main',
            baseSha: 'a'.repeat(40),
          })),
          prepare: jest.fn(),
          readBaseCarrier: jest.fn(),
          commit: jest.fn(),
          abortPrepared: jest.fn(),
          discardCommitted: jest.fn(),
          showCommit: jest.fn(),
          describeBatch: jest.fn(),
          latestHygieneTrailer: jest.fn(),
          findExistingRestoreBranch: jest.fn(),
          closeOutPolicy: jest.fn(() => ({ hookEnabled: false, queueCap: 10 })),
        };
        const batch = new TaskHygieneBatchService(
          diskFs,
          logger,
          doctor,
          writer,
          gitPort,
          null,
        );
        const servicePlan = await batch.plan(root);
        expect(servicePlan.ok).toBe(true);
        if (!servicePlan.ok) return;

        // Also include a carrier with frontmatter title-missing and declaredStatus.
        await fs.writeFile(
          path.join(root, '.env.frontmatter'),
          '---\nid: TASK_2026_004\nstatus: completed\n---\n# Example frontmatter heading\n',
        );
        const linkedMissingTitleDir = path.join(
          root,
          '.ptah/specs/TASK_2026_004',
        );
        await fs.mkdir(linkedMissingTitleDir, { recursive: true });
        await fs.symlink(
          path.join(root, '.env.frontmatter'),
          path.join(linkedMissingTitleDir, 'task.md'),
          'file',
        );
        const fullServicePlan = await batch.plan(root);
        expect(fullServicePlan.ok).toBe(true);
        if (!fullServicePlan.ok) return;

        const { call, hygiene } = makeHarness(root);
        hygiene.plan.mockResolvedValue(fullServicePlan);

        const invoke = () => call('tasks:hygienePlan', { workspaceRoot: root });
        const before = (await runWithRpcSource(
          { kind: 'desktop' },
          invoke,
        )) as {
          ok: true;
          plan: typeof fullServicePlan.value;
        };
        const remote = (await runWithRpcSource(
          { kind: 'remote', deviceId: 'device-a', clientId: 'client-a' },
          invoke,
        )) as { ok: true; plan: typeof fullServicePlan.value };
        const after = (await runWithRpcSource({ kind: 'desktop' }, invoke)) as {
          ok: true;
          plan: typeof fullServicePlan.value;
        };

        const beforeMissingTitle = before.plan.rows.find(
          (r) => r.taskId === 'TASK_2026_004',
        );
        expect(beforeMissingTitle).toMatchObject({
          title: 'Example frontmatter heading',
          evidence: {
            kind: 'carrier-defects',
            declaredStatus: 'completed',
          },
        });
        expect(beforeMissingTitle?.changes).toContain(
          '+ title: Example frontmatter heading',
        );

        const remoteMissingTitle = remote.plan.rows.find(
          (r) => r.taskId === 'TASK_2026_004',
        );
        expect(remoteMissingTitle).toEqual({
          ...beforeMissingTitle,
          title: 'TASK_2026_004',
          evidence: {
            kind: 'carrier-defects',
            defects:
              beforeMissingTitle?.evidence.kind === 'carrier-defects'
                ? beforeMissingTitle.evidence.defects
                : [],
            declaredStatus: null,
          },
          changes: [],
          proposedText: '',
          contentHidden: true,
        });

        const remoteSuperseded = remote.plan.rows.find(
          (r) => r.taskId === 'TASK_2026_002',
        );
        expect(remoteSuperseded?.evidence).toEqual({
          kind: 'superseded',
          supersededBy: 'TASK_2026_003',
          supersededByTitle: 'TASK_2026_003',
          relation: 'duplicates',
        });

        const remoteSerialized = JSON.stringify(remote);
        expect(remoteSerialized).not.toContain('Example secret heading');
        expect(remoteSerialized).not.toContain('Example frontmatter heading');
        expect(remoteSerialized).not.toContain('Example linked successor');
        expect(remoteSerialized).not.toContain('completed');
        expect(after).toEqual(before);
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
  );
});
