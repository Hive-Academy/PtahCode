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
    // Every requested row is in the plan and names no successor.
    successorsFor: jest.fn(
      (
        _planId: string,
        rowIds: readonly string[],
      ): Map<string, string[]> | null =>
        new Map(rowIds.map((rowId) => [rowId, []])),
    ),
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

const tempRoots: string[] = [];
afterEach(async () => {
  for (const root of tempRoots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

/** A workspace on disk that holds these ordinary files. */
async function makeRoot(...files: string[]): Promise<string> {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), 'hygiene-root-')),
  );
  tempRoots.push(root);
  for (const file of files) await writeText(path.join(root, file), 'text');
  return root;
}

async function writeText(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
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
  const { call, hygiene } = makeHarness(await makeRoot('.env', 'notes.md'));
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
    files: [value.files[1]],
    truncated: false,
    someFilesHidden: true,
  });
  expect(before).toEqual(after);
  expect(value.files[0].patch).toBe('example-token-value');
  expect(hygiene.diff).toHaveBeenCalledTimes(3);
});

it('hides the remote patch of a section whose rename source is a listed path', async () => {
  const { call, hygiene } = makeHarness(
    await makeRoot('notes.md', 'docs/readme.md'),
  );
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
    files: [plain],
    truncated: false,
    someFilesHidden: true,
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
    const { call, hygiene } = makeHarness(
      await makeRoot('notes.md', 'my b/notes.md'),
    );
    hygiene.diff.mockResolvedValue({
      ok: true,
      value: { files: [file], truncated: false },
    });
    const invoke = () =>
      call('tasks:hygieneDiff', { batchId: '20261206-101112' });
    const desktop = await runWithRpcSource({ kind: 'desktop' }, invoke);
    expect(desktop).toMatchObject({ files: [file] });
    return runWithRpcSource(
      { kind: 'remote', deviceId: 'device-a', clientId: 'client-a' },
      invoke,
    );
  }
  const hidden = {
    ok: true,
    files: [],
    truncated: false,
    someFilesHidden: true,
  };
  const shown = (file: object) => ({
    ok: true,
    files: [file],
    truncated: false,
  });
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
    expect(await remoteFile(file)).toEqual(shown(file));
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
    expect(await remoteFile(file)).toEqual(shown(file));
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
    'leaves out a row with a linked carrier remotely across desktop -> remote -> desktop on one service result',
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
        await writeText(
          path.join(root, '.ptah/specs/TASK_2026_003/task.md'),
          '---\nstatus: in_progress\n---\n',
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
          plannedCloseOutRuns: 0,
          queueCap: 10,
          closeOutHookEnabled: false,
          rows: [retiredRow, plainRow, linkedRow],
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
            rows: [retiredRow, plainRow],
          },
        });
        expect(remote.plan).not.toBe(plan);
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
    'leaves out adopt rows remotely when folder markdown documents are restricted across desktop -> remote -> desktop',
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
          plannedCloseOutRuns: 0,
          queueCap: 10,
          closeOutHookEnabled: false,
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
            rows: [plainAdoptRow],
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
    'leaves out rows with text of a restricted file with real doctor and batch services across desktop -> remote -> desktop',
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

        expect(remote.plan.rows).toEqual([]);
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

describe('remote access to a task.md with a second name', () => {
  const remoteSource = {
    kind: 'remote',
    deviceId: 'device-a',
    clientId: 'client-a',
  } as const;
  const HIDDEN = 'TASK_2026_021';
  const PLAIN = 'TASK_2026_022';
  let root: string;
  const spec = (id: string, file = 'task.md') => `.ptah/specs/${id}/${file}`;
  const patchOf = (name: string, created = false) => ({
    path: name,
    patch: `diff --git a/${name} b/${name}\n${created ? 'new file mode 100644\n' : ''}index 1111111..2222222 100644\n--- ${created ? '/dev/null' : `a/${name}`}\n+++ b/${name}\n@@ -1 +1 @@\n+example text\n`,
  });
  const reply = (files: object[], hidden: boolean) => ({
    ok: true,
    files,
    truncated: false,
    ...(hidden ? { someFilesHidden: true } : {}),
  });

  beforeEach(async () => {
    root = await makeRoot(spec(HIDDEN), spec(PLAIN));
    await fs.link(
      path.join(root, spec(HIDDEN)),
      path.join(root, 'second-name'),
    );
  });

  async function remoteDiff(files: { path: string; patch: string }[]) {
    const { call, hygiene } = makeHarness(root);
    hygiene.diff.mockResolvedValue({
      ok: true,
      value: { files, truncated: false },
    });
    const invoke = () =>
      call('tasks:hygieneDiff', { batchId: '20261206-101112' });
    expect(await runWithRpcSource({ kind: 'desktop' }, invoke)).toEqual(
      reply(files, false),
    );
    return runWithRpcSource(remoteSource, invoke);
  }

  it('hides the patch and the name of the file, and keeps its neighbour', async () => {
    const plain = patchOf(spec(PLAIN));
    const result = await remoteDiff([patchOf(spec(HIDDEN)), plain]);
    expect(result).toEqual(reply([plain], true));
    expect(await remoteDiff([plain])).toEqual(reply([plain], false));
  });

  it('answers the same for one and for more hidden files', async () => {
    const plain = patchOf(spec(PLAIN));
    const hidden = patchOf(spec(HIDDEN));
    expect(await remoteDiff([hidden, plain, hidden])).toEqual(
      await remoteDiff([plain, hidden]),
    );
  });

  it('hides a changed file that is absent or not a regular file', async () => {
    await fs.mkdir(path.join(root, 'folder'));
    const result = await remoteDiff([patchOf('absent.md'), patchOf('folder')]);
    expect(result).toEqual(reply([], true));
  });

  it.each([false, true])(
    'refuses a remote diff of a workspace root in a listed folder (link=%s)',
    async (linked) => {
      const listed = path.join(root, '.ssh/project');
      await writeText(path.join(listed, 'notes.txt'), 'text');
      const child = linked ? path.join(root, 'alias') : listed;
      if (linked) await fs.symlink(listed, child, 'junction');
      const { call, hygiene } = makeHarness(root);
      const files = [patchOf('notes.txt')];
      hygiene.diff.mockResolvedValue({
        ok: true,
        value: { files, truncated: false },
      });
      const invoke = () =>
        call('tasks:hygieneDiff', {
          workspaceRoot: child,
          batchId: '20261206-101112',
        });
      expect(await runWithRpcSource({ kind: 'desktop' }, invoke)).toMatchObject(
        { files },
      );
      hygiene.diff.mockClear();
      await expect(runWithRpcSource(remoteSource, invoke)).rejects.toThrow(
        new RpcUserError(REMOTE_FILE_REFUSAL_MESSAGE, 'INVALID_PARAMS'),
      );
      expect(hygiene.diff).not.toHaveBeenCalled();
    },
  );

  it('checks the folder documents of a task.md that the batch creates', async () => {
    await writeText(path.join(root, spec('TASK_2026_023', 'context.md')), 'a');
    const linked = path.join(root, spec('TASK_2026_024', 'context.md'));
    await writeText(linked, 'a');
    await fs.link(linked, path.join(root, 'other-name'));
    const allowed = patchOf(spec('TASK_2026_023'), true);
    const result = await remoteDiff([
      allowed,
      patchOf(spec('TASK_2026_024'), true),
      patchOf(spec('TASK_2026_025'), true),
    ]);
    expect(result).toEqual(reply([allowed], true));
  });

  const row = (kind: string, taskId: string, rest: object) => ({
    id: `${kind}:${taskId}`,
    kind,
    taskId,
    title: `Title ${taskId}`,
    proposedText: null,
    becomesTerminal: true,
    defaultSelected: false,
    ageDays: 9,
    ...rest,
  });
  async function remotePlan(rows: object[]) {
    const { call, hygiene } = makeHarness(root);
    const plan = {
      planId: 'plan-1',
      rows,
      plannedCloseOutRuns: 1,
      queueCap: 10,
      closeOutHookEnabled: true,
    };
    hygiene.plan.mockResolvedValue({ ok: true, value: plan });
    const result = (await runWithRpcSource(remoteSource, () =>
      call('tasks:hygienePlan', {}),
    )) as { plan: { rows: unknown[]; plannedCloseOutRuns: number } };
    return result.plan;
  }
  const merged = {
    kind: 'merged',
    strength: 'strong',
    shortSha: 'abcdef1',
    date: '2026-12-01',
    subject: 'feat: merged',
    prNumber: 42,
  };

  const superseded = (supersededBy: string) => ({
    evidence: {
      kind: 'superseded',
      supersededBy,
      supersededByTitle: `Title ${supersededBy}`,
      relation: 'duplicates',
    },
    changes: [`+ superseded_by: ${supersededBy}`, '+ archive tag'],
  });

  it('leaves out hidden rows and rows with a hidden successor', async () => {
    const NEXT = 'TASK_2026_026';
    await writeText(path.join(root, spec(NEXT)), 'text');
    const visible = [
      row('merged', PLAIN, { evidence: merged, defaultSelected: true }),
      row('superseded', NEXT, superseded(PLAIN)),
    ];
    const plan = await remotePlan([
      row('repair', HIDDEN, {
        evidence: {
          kind: 'carrier-defects',
          defects: [],
          declaredStatus: null,
        },
        defaultSelected: true,
      }),
      visible[0],
      row('adopt', HIDDEN, {
        evidence: {
          kind: 'adoption',
          inferredStatus: 'backlog',
          inferredFrom: [],
        },
        defaultSelected: true,
      }),
      row('superseded', PLAIN, superseded(HIDDEN)),
      visible[1],
      row('merged', PLAIN, { evidence: merged, supersededBy: HIDDEN }),
      row('superseded', PLAIN, superseded('TASK_2026_099')),
    ]);
    expect(plan.rows).toEqual(visible);
    expect(JSON.stringify(plan)).not.toContain(HIDDEN);
    expect(plan.plannedCloseOutRuns).toBe(0);
  });

  describe('remote tasks:hygieneApply', () => {
    const harness = () => {
      const h = makeHarness(root);
      h.hygiene.apply.mockResolvedValue({ ok: true, value: {} });
      const apply = (...rowIds: string[]) =>
        runWithRpcSource(remoteSource, () =>
          h.call('tasks:hygieneApply', { planId: 'p', rowIds }),
        );
      return { ...h, apply };
    };

    it('applies a visible row', async () => {
      const { apply, hygiene } = harness();
      await expect(apply(`repair:${PLAIN}`)).resolves.toMatchObject({
        ok: true,
      });
      expect(hygiene.successorsFor).toHaveBeenCalledWith('p', [
        `repair:${PLAIN}`,
      ]);
    });

    it.each([
      ['hidden', `repair:${HIDDEN}`],
      ['hidden folder', `adopt:${HIDDEN}`],
      ['unknown', 'repair:TASK_2026_099'],
      ['invalid', 'adopt:../../../../some/dir'],
      ['invalid Windows', 'adopt:..\\..\\some'],
      ['incomplete', 'repair'],
    ])('refuses a %s row with the same message', async (kind, rowId) => {
      const { apply, hygiene } = harness();
      if (kind === 'unknown') hygiene.successorsFor.mockReturnValue(new Map());
      await expect(apply(`repair:${PLAIN}`, rowId)).rejects.toThrow(
        new RpcUserError(REMOTE_FILE_REFUSAL_MESSAGE, 'INVALID_PARAMS'),
      );
      expect(hygiene.apply).not.toHaveBeenCalled();
    });

    it('does not look at the disk for an invalid row id', async () => {
      const { apply, hygiene } = harness();
      const disk = jest.requireActual<typeof fs>('node:fs/promises');
      const calls = (['readdir', 'lstat', 'stat', 'realpath'] as const).map(
        (name) => jest.spyOn(disk, name),
      );
      try {
        await expect(apply('adopt:../../../../some/dir')).rejects.toThrow(
          REMOTE_FILE_REFUSAL_MESSAGE,
        );
        for (const call of calls) expect(call).not.toHaveBeenCalled();
      } finally {
        for (const call of calls) call.mockRestore();
      }
      expect(hygiene.successorsFor).not.toHaveBeenCalled();
    });

    it('refuses a row whose successor is hidden', async () => {
      const { apply, hygiene } = harness();
      hygiene.successorsFor.mockReturnValue(
        new Map([[`superseded:${PLAIN}`, [PLAIN, HIDDEN]]]),
      );
      await expect(apply(`superseded:${PLAIN}`)).rejects.toThrow(
        REMOTE_FILE_REFUSAL_MESSAGE,
      );
      expect(hygiene.apply).not.toHaveBeenCalled();
    });

    it('lets the service answer for a plan that expired', async () => {
      const { apply, hygiene } = harness();
      const error = { code: 'PLAN_NOT_FOUND', message: 'expired' };
      hygiene.successorsFor.mockReturnValue(null);
      hygiene.apply.mockResolvedValue({ ok: false, error });
      await expect(apply(`repair:${PLAIN}`)).resolves.toEqual({
        ok: false,
        error,
      });
    });
  });

  it('hides a section that adds a link to a hidden successor', async () => {
    const linked = (successor: string, sign = '+') => {
      const file = patchOf(spec(PLAIN));
      return {
        ...file,
        patch: `${file.patch}${sign}superseded_by: ${successor}\n`,
      };
    };
    const visible = [linked(PLAIN), linked(HIDDEN, '-'), linked(`"${PLAIN}"`)];
    const result = await remoteDiff([
      ...visible,
      linked(HIDDEN),
      linked(`'${HIDDEN}'`),
      linked('TASK_2026_099'),
      linked('../../elsewhere'),
    ]);
    expect(result).toEqual(reply(visible, true));
  });

  it('refuses a remote restore of a hidden, unknown or invalid task', async () => {
    const { call, hygiene } = makeHarness(root);
    hygiene.restore.mockResolvedValue({ ok: true, value: { taskId: PLAIN } });
    const restore = (taskId: string) =>
      runWithRpcSource(remoteSource, () =>
        call('tasks:hygieneRestore', { taskId }),
      );
    for (const id of [HIDDEN, 'TASK_2026_099', '../specs/' + PLAIN])
      await expect(restore(id)).rejects.toThrow(REMOTE_FILE_REFUSAL_MESSAGE);
    expect(hygiene.restore).not.toHaveBeenCalled();
    await expect(restore(PLAIN)).resolves.toMatchObject({ ok: true });
  });
});
