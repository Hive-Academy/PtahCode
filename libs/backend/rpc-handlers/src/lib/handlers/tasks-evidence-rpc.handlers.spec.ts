import 'reflect-metadata';
import * as path from 'path';
import { RPC_METHOD_NAMES, type TaskSpecSummary, type TaskStatus } from '@ptah-extension/shared';
import {
  normalizeWorkspaceRoot,
  type GitEvidenceReadResult,
  type GitTaskEvidence,
} from '@ptah-extension/task-specs';
import { Logger, RpcHandler, RpcUserError } from '@ptah-extension/vscode-core';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import { TasksEvidenceRpcHandlers } from './tasks-evidence-rpc.handlers';

const METHOD = 'tasks:gitReconcileReport';
const ROOT = path.resolve('/projects/ws');

function row(id: string, status: TaskStatus, carrierStatus?: TaskStatus): TaskSpecSummary {
  return {
    id, folderName: id, status, carrierStatus, type: 'FEATURE', title: `Title ${id}`,
    dependsOn: [], labels: [], duplicates: [], relatesTo: [], created: null, updated: null,
    frontmatterValid: true, validationIssues: [],
  };
}

const commit = { shortSha: 'abc1234', date: '2026-12-01', subject: 'feat: x', prNumber: 3, kind: 'implementation' as const };

function snapshot(entries: Record<string, Partial<GitTaskEvidence>>): GitEvidenceReadResult {
  const byTask = new Map<string, GitTaskEvidence>();
  for (const [id, partial] of Object.entries(entries)) {
    byTask.set(id.toUpperCase(), {
      taskId: id, verdict: 'merged', strength: 'strong', commits: [commit], mergedBy: commit, ...partial,
    });
  }
  return { ok: true, snapshot: { base: 'origin/main', baseSha: 'sha1', commitsRead: 42, byTask } };
}

function setup(options: { started?: boolean; read?: GitEvidenceReadResult; rows?: TaskSpecSummary[] } = {}) {
  const registered = new Map<string, (params: unknown) => Promise<unknown>>();
  const rpcHandler = Object.assign(Object.create(RpcHandler.prototype) as RpcHandler, {
    registerMethod: jest.fn((method: string, handler: (params: unknown) => Promise<unknown>) => {
      registered.set(method, handler);
    }),
  });
  const logger = Object.assign(Object.create(Logger.prototype) as Logger, {
    debug: jest.fn(), error: jest.fn(), warn: jest.fn(), info: jest.fn(),
  });
  const workspace = {
    getWorkspaceRoot: () => ROOT,
    getWorkspaceFolders: () => [ROOT],
  } as unknown as IWorkspaceProvider;
  const rows = options.rows ?? [];
  const index = {
    isStarted: jest.fn(() => options.started ?? false),
    list: jest.fn(async () => ({ tasks: rows, excluded: [], excludedCount: 0, specsDirExists: true })),
    ensureStarted: jest.fn(),
  };
  const scanner = { scan: jest.fn(async () => ({ tasks: rows.map((r) => ({ ...r, body: '' })), excluded: [], specsDirExists: true })) };
  const evidence = { read: jest.fn(async () => options.read ?? snapshot({})) };
  new TasksEvidenceRpcHandlers(logger, rpcHandler, workspace, index, scanner, evidence).register();
  const call = (params: unknown) => {
    const handler = registered.get(METHOD);
    if (!handler) throw new Error(`${METHOD} was not registered`);
    return handler(params);
  };
  return { call, index, scanner, evidence, logger };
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
        TASK_2026_002: { verdict: 'indeterminate', strength: null, mergedBy: null, commits: [{ ...commit, kind: 'status-sync' }] },
        TASK_2026_004: {},
      }),
    });
    const result = await h.call({});
    expect(result).toEqual({
      ok: true, base: 'origin/main', baseSha: 'sha1', commitsRead: 42,
      counts: { merged: 1, indeterminate: 1, 'no-evidence': 1 },
      entries: [
        { taskId: 'TASK_2026_001_ab', title: 'Title TASK_2026_001_ab', carrierStatus: 'in_review', verdict: 'merged', strength: 'strong', commits: [commit] },
        { taskId: 'TASK_2026_002', title: 'Title TASK_2026_002', carrierStatus: 'backlog', verdict: 'indeterminate', strength: null, commits: [{ ...commit, kind: 'status-sync' }] },
        { taskId: 'TASK_2026_003', title: 'Title TASK_2026_003', carrierStatus: 'blocked', verdict: 'no-evidence', strength: null, commits: [] },
      ],
    });
  });

  it('scans read-only when the index is not started and never starts it', async () => {
    const h = setup({ started: false, rows: [row('TASK_2026_001', 'in_review')] });
    await h.call({});
    expect(h.scanner.scan).toHaveBeenCalledWith(normalizeWorkspaceRoot(ROOT));
    expect(h.index.list).not.toHaveBeenCalled();
    expect(h.index.ensureStarted).not.toHaveBeenCalled();
  });

  it('reads the started index and uses the raw carrier, not the overlay status', async () => {
    const h = setup({ started: true, rows: [row('TASK_2026_001', 'done', 'in_review')] });
    const result = await h.call({}) as { ok: true; entries: Array<{ carrierStatus: string }> };
    expect(h.index.list).toHaveBeenCalledWith(normalizeWorkspaceRoot(ROOT));
    expect(h.scanner.scan).not.toHaveBeenCalled();
    expect(result.entries).toEqual([expect.objectContaining({ carrierStatus: 'in_review', verdict: 'no-evidence' })]);
  });

  it('returns the typed evidence error with no partial entries (0b.6)', async () => {
    const h = setup({
      rows: [row('TASK_2026_001', 'in_review')],
      read: { ok: false, error: { code: 'NOT_A_REPOSITORY', message: 'Not a git repository' } },
    });
    await expect(h.call({})).resolves.toEqual({
      ok: false, error: { code: 'NOT_A_REPOSITORY', message: 'Not a git repository' },
    });
    expect(h.scanner.scan).not.toHaveBeenCalled();
  });

  it('rejects invalid params and a root that is not an open folder', async () => {
    const h = setup();
    await expect(h.call({ workspaceRoot: 7 })).rejects.toThrow('Invalid task request parameters.');
    await expect(h.call({ workspaceRoot: path.resolve('/elsewhere') })).rejects.toBeInstanceOf(RpcUserError);
    expect(h.evidence.read).not.toHaveBeenCalled();
  });

  it('sanitizes an unexpected failure', async () => {
    const h = setup();
    h.evidence.read.mockRejectedValueOnce(new Error(`boom at ${ROOT}`));
    await expect(h.call({})).rejects.toThrow('Git reconcile report failed.');
    expect(h.logger.error).toHaveBeenCalled();
  });
});
