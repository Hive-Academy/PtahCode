import 'reflect-metadata';
import * as path from 'path';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import {
  RPC_METHOD_NAMES,
  type ExcludedTaskFolder,
  type TaskSpecSummary,
  type TaskStatus,
} from '@ptah-extension/shared';
import {
  normalizeWorkspaceRoot,
  type GitEvidenceReadResult,
  type GitTaskEvidence,
} from '@ptah-extension/task-specs';
import { Logger, RpcHandler, RpcUserError } from '@ptah-extension/vscode-core';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import { runWithRpcSource } from '../remote-access/rpc-caller-context';
import { REMOTE_FILE_REFUSAL_MESSAGE } from '../remote-access/remote-file-access-policy';
import { TasksEvidenceRpcHandlers } from './tasks-evidence-rpc.handlers';

const METHOD = 'tasks:gitReconcileReport';
const ROOT = path.resolve('/projects/ws');

function row(
  id: string,
  status: TaskStatus,
  carrierStatus?: TaskStatus,
): TaskSpecSummary {
  return {
    id,
    folderName: id,
    status,
    carrierStatus,
    type: 'FEATURE',
    title: `Title ${id}`,
    dependsOn: [],
    labels: [],
    duplicates: [],
    relatesTo: [],
    created: null,
    updated: null,
    frontmatterValid: true,
    validationIssues: [],
  };
}

const commit = {
  shortSha: 'abc1234',
  date: '2026-12-01',
  subject: 'feat: x',
  prNumber: 3,
  kind: 'implementation' as const,
};

function snapshot(
  entries: Record<string, Partial<GitTaskEvidence>>,
): GitEvidenceReadResult {
  const byTask = new Map<string, GitTaskEvidence>();
  for (const [id, partial] of Object.entries(entries)) {
    byTask.set(id.toUpperCase(), {
      taskId: id,
      verdict: 'merged',
      strength: 'strong',
      commits: [commit],
      mergedBy: commit,
      ...partial,
    });
  }
  return {
    ok: true,
    snapshot: { base: 'origin/main', baseSha: 'sha1', commitsRead: 42, byTask },
  };
}

interface SetupOptions {
  read?: GitEvidenceReadResult;
  rows?: TaskSpecSummary[];
  excluded?: ExcludedTaskFolder[];
  specsDirExists?: boolean;
  specsDirUnreadable?: true;
  root?: string;
}

function setup(options: SetupOptions = {}) {
  const registered = new Map<string, (params: unknown) => Promise<unknown>>();
  const rpcHandler = Object.assign(
    Object.create(RpcHandler.prototype) as RpcHandler,
    {
      registerMethod: jest.fn(
        (method: string, handler: (params: unknown) => Promise<unknown>) => {
          registered.set(method, handler);
        },
      ),
    },
  );
  const logger = Object.assign(Object.create(Logger.prototype) as Logger, {
    debug: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
  });
  const workspace = {
    getWorkspaceRoot: () => options.root ?? ROOT,
    getWorkspaceFolders: () => [options.root ?? ROOT],
  } as unknown as IWorkspaceProvider;
  const rows = options.rows ?? [];
  const scanner = {
    scan: jest.fn(async () => ({
      tasks: rows.map((r) => ({ ...r, body: '' })),
      excluded: options.excluded ?? [],
      specsDirExists: options.specsDirExists ?? true,
      ...(options.specsDirUnreadable
        ? { specsDirUnreadable: options.specsDirUnreadable }
        : {}),
    })),
  };
  const evidence = { read: jest.fn(async () => options.read ?? snapshot({})) };
  new TasksEvidenceRpcHandlers(
    logger,
    rpcHandler,
    workspace,
    scanner,
    evidence,
  ).register();
  const call = (params: unknown) => {
    const handler = registered.get(METHOD);
    if (!handler) throw new Error(`${METHOD} was not registered`);
    return handler(params);
  };
  return { call, scanner, evidence, logger };
}

describe('TasksEvidenceRpcHandlers', () => {
  it('declares a method that is in the shared runtime allowlist', () => {
    expect(TasksEvidenceRpcHandlers.METHODS).toEqual([METHOD]);
    expect(RPC_METHOD_NAMES).toContain(METHOD);
  });

  it('reports non-terminal carriers only, with verdicts, evidence and counts (0b.1, 0b.3)', async () => {
    const h = setup({
      rows: [
        row('TASK_2026_001_ab', 'in_review'),
        row('TASK_2026_002', 'backlog'),
        row('TASK_2026_003', 'blocked'),
        row('TASK_2026_004', 'done'),
        row('TASK_2026_005', 'cancelled'),
      ],
      read: snapshot({
        TASK_2026_001_AB: {},
        TASK_2026_002: {
          verdict: 'indeterminate',
          strength: null,
          mergedBy: null,
          commits: [{ ...commit, kind: 'status-sync' }],
        },
        TASK_2026_004: {},
      }),
    });
    const result = await h.call({});
    expect(result).toEqual({
      ok: true,
      base: 'origin/main',
      baseSha: 'sha1',
      commitsRead: 42,
      counts: { merged: 1, indeterminate: 1, 'no-evidence': 1 },
      entries: [
        {
          taskId: 'TASK_2026_001_ab',
          title: 'Title TASK_2026_001_ab',
          carrierStatus: 'in_review',
          verdict: 'merged',
          strength: 'strong',
          commits: [commit],
        },
        {
          taskId: 'TASK_2026_002',
          title: 'Title TASK_2026_002',
          carrierStatus: 'backlog',
          verdict: 'indeterminate',
          strength: null,
          commits: [{ ...commit, kind: 'status-sync' }],
        },
        {
          taskId: 'TASK_2026_003',
          title: 'Title TASK_2026_003',
          carrierStatus: 'blocked',
          verdict: 'no-evidence',
          strength: null,
          commits: [],
        },
      ],
    });
  });

  it('always scans the carriers read-only and uses the raw carrier status', async () => {
    const h = setup({ rows: [row('TASK_2026_001', 'done', 'in_review')] });
    const result = (await h.call({})) as {
      ok: true;
      entries: Array<{ carrierStatus: string }>;
    };
    expect(h.scanner.scan).toHaveBeenCalledWith(normalizeWorkspaceRoot(ROOT));
    expect(result.entries).toEqual([
      expect.objectContaining({
        carrierStatus: 'in_review',
        verdict: 'no-evidence',
      }),
    ]);
  });

  it('returns CARRIERS_UNREADABLE, not a partial report, when a carrier cannot be read', async () => {
    const h = setup({
      rows: [row('TASK_2026_001', 'in_review')],
      excluded: [
        { folderName: 'TASK_2026_002', reason: 'unreadable' },
        { folderName: 'TASK_2026_003', reason: 'missing_title' },
      ],
    });
    await expect(h.call({})).resolves.toEqual({
      ok: false,
      error: {
        code: 'CARRIERS_UNREADABLE',
        message: '1 task carrier(s) could not be read.',
      },
    });
  });

  it('returns CARRIERS_UNREADABLE when the specs folder cannot be enumerated', async () => {
    const h = setup({ specsDirUnreadable: true });
    await expect(h.call({})).resolves.toEqual({
      ok: false,
      error: {
        code: 'CARRIERS_UNREADABLE',
        message: 'The task folder could not be read.',
      },
    });
  });

  it('keeps a successful empty report for an absent specs folder', async () => {
    const h = setup({ specsDirExists: false });
    await expect(h.call({})).resolves.toMatchObject({
      ok: true,
      entries: [],
      counts: { merged: 0, indeterminate: 0, 'no-evidence': 0 },
    });
  });

  it('reports a malformed (not unreadable) carrier folder without failing', async () => {
    const h = setup({
      excluded: [{ folderName: 'TASK_2026_003', reason: 'missing_title' }],
    });
    await expect(h.call({})).resolves.toMatchObject({ ok: true, entries: [] });
  });

  it('returns the typed evidence error with no partial entries and no raw path (0b.6)', async () => {
    const raw = `Not a git repository: ${ROOT}`;
    const h = setup({
      rows: [row('TASK_2026_001', 'in_review')],
      read: { ok: false, error: { code: 'NOT_A_REPOSITORY', message: raw } },
    });
    await expect(h.call({})).resolves.toEqual({
      ok: false,
      error: {
        code: 'NOT_A_REPOSITORY',
        message: 'The workspace folder is not a git repository.',
      },
    });
    expect(h.scanner.scan).not.toHaveBeenCalled();
    expect(h.logger.warn).toHaveBeenCalledWith(expect.any(String), {
      code: 'NOT_A_REPOSITORY',
      message: raw,
    });
  });

  it('rejects invalid params and a root that is not an open folder', async () => {
    const h = setup();
    await expect(h.call({ workspaceRoot: 7 })).rejects.toThrow(
      'Invalid task request parameters.',
    );
    await expect(
      h.call({ workspaceRoot: path.resolve('/elsewhere') }),
    ).rejects.toBeInstanceOf(RpcUserError);
    expect(h.evidence.read).not.toHaveBeenCalled();
  });

  // PR #1703 review: on POSIX `\` is a file-name character for path.resolve but a
  // separator for the containment check, so the raw input must not be authorized.
  (process.platform === 'win32' ? it.skip : it)(
    'refuses a backslash path that only lexically resolves inside the open folder',
    async () => {
      const h = setup();
      await expect(
        h.call({ workspaceRoot: `${ROOT}/a\\b/../../private` }),
      ).rejects.toBeInstanceOf(RpcUserError);
      expect(h.evidence.read).not.toHaveBeenCalled();
    },
  );

  it('sanitizes an unexpected failure', async () => {
    const h = setup();
    h.evidence.read.mockRejectedValueOnce(new Error(`boom at ${ROOT}`));
    await expect(h.call({})).rejects.toThrow('Git reconcile report failed.');
    expect(h.logger.error).toHaveBeenCalled();
  });
});

describe('remote tasks:gitReconcileReport', () => {
  const remote = {
    kind: 'remote',
    deviceId: 'device-example',
    clientId: 'client-example',
  } as const;
  let root: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'task-evidence-')));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('hides the title and status of a task with a restricted task.md, also when it is finished', async () => {
    const ids = ['TASK_2026_611', 'TASK_2026_612', 'TASK_2026_613'];
    for (const id of ids) {
      const file = path.join(root, '.ptah', 'specs', id, 'task.md');
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, 'text');
      if (id !== ids[2]) linkSync(file, `${file}.second-name`);
    }
    const { call } = setup({
      root,
      rows: [
        row(ids[0], 'blocked'),
        row(ids[1], 'done'),
        row(ids[2], 'blocked'),
      ],
    });
    const plain = { verdict: 'no-evidence', strength: null, commits: [] };

    const visible = await runWithRpcSource(remote, () => call({}));
    expect(visible).toMatchObject({
      ok: true,
      entries: [
        {
          ...plain,
          taskId: ids[0],
          title: ids[0],
          carrierStatus: 'backlog',
          contentHidden: true,
        },
        {
          ...plain,
          taskId: ids[1],
          title: ids[1],
          carrierStatus: 'backlog',
          contentHidden: true,
        },
        {
          ...plain,
          taskId: ids[2],
          title: `Title ${ids[2]}`,
          carrierStatus: 'blocked',
        },
      ],
      counts: { merged: 0, indeterminate: 0, 'no-evidence': 3 },
    });

    const desktop = await runWithRpcSource({ kind: 'desktop' }, () => call({}));
    expect(desktop).toMatchObject({
      entries: [
        { taskId: ids[0], title: `Title ${ids[0]}`, carrierStatus: 'blocked' },
        { taskId: ids[2] },
      ],
    });
    expect(JSON.stringify(desktop)).not.toContain('contentHidden');
  });

  it('refuses a restricted folder inside an open workspace', async () => {
    mkdirSync(path.join(root, '.ssh'));
    const { call, scanner } = setup({ root });
    await expect(
      runWithRpcSource(remote, () =>
        call({ workspaceRoot: path.join(root, '.ssh') }),
      ),
    ).rejects.toThrow(REMOTE_FILE_REFUSAL_MESSAGE);
    expect(scanner.scan).not.toHaveBeenCalled();
  });
});
