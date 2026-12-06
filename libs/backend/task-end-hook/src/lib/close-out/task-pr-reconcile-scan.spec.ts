import { normalizeWorkspaceRoot } from '@ptah-extension/platform-core';
import type { CloseOutRunRecord } from '../persistence/task-end-store.interface';
import { reconcileScanPass, type ReconcileScanDeps } from './task-pr-reconcile-scan';

const taskId = 'TASK_2026_2385_27d7';
const run: CloseOutRunRecord = {
  runId: 'run', repoId: 'repo', taskId, mainRoot: '/main', linked: true,
  worktreePath: '/original', branch: 'original', prNumber: 1,
  prUrl: 'https://github.com/a/b/pull/1', identityConflict: null,
  steps: [{ step: 'learning', state: 'pending', reason: 'awaiting-main-update', attempts: 0, waits: 1, detail: null }],
};
const root = '/seen';

function setup(tasks: Awaited<ReturnType<ReconcileScanDeps['listTasks']>>['tasks'] = []) {
  return {
    listTasks: jest.fn().mockResolvedValue({ tasks }),
    listTaskLinks: jest.fn<ReturnType<ReconcileScanDeps['listTaskLinks']>, [string, string]>()
      .mockReturnValue([{ sessionId: 'session', worktreePath: '/other', branch: 'other' }]),
    resolveRepoId: jest.fn().mockResolvedValue('repo'),
    resolveMainRoot: jest.fn().mockResolvedValue('/main'),
    getCloseOutForTask: jest.fn().mockReturnValue(null),
    listIncompleteRuns: jest.fn().mockReturnValue([]),
    isOptedIn: jest.fn().mockReturnValue(true),
    scheduleContinuation: jest.fn(),
    reconcile: jest.fn().mockResolvedValue({ kind: 'merged', number: 1 }),
    resumeStored: jest.fn().mockResolvedValue(run),
    warnLearningWait: jest.fn(),
    logger: { warn: jest.fn() },
  } satisfies ReconcileScanDeps;
}

describe('reconcileScanPass', () => {
  it('resumes both incomplete runs and deduplicates the carrier by PR number', async () => {
    const second = { ...run, runId: 'second', prNumber: 2, prUrl: 'https://github.com/a/b/pull/2' };
    const deps = setup([{ id: taskId, frontmatterValid: true, status: 'in_review' }]);
    deps.listIncompleteRuns.mockReturnValue([run, second]);
    deps.resumeStored.mockResolvedValueOnce(run).mockResolvedValueOnce(second);
    deps.getCloseOutForTask.mockImplementation((_repo, _task, number) =>
      number === 1 ? run : number === 2 ? second : null);
    deps.reconcile.mockImplementation(async (_input, hasCloseOut: (prNumber: number) => boolean) => {
      expect(hasCloseOut(1)).toBe(true);
      expect(hasCloseOut(2)).toBe(true);
      expect(hasCloseOut(3)).toBe(false);
      return { kind: 'already-recorded', number: 2 };
    });

    await expect(reconcileScanPass(deps, root)).resolves.toMatchObject({ scanned: 1, resumed: 2, skipped: { 'close-out-recorded': 1 } });
    expect(deps.resumeStored).toHaveBeenNthCalledWith(1, run, expect.objectContaining({ prNumber: 1 }));
    expect(deps.resumeStored).toHaveBeenNthCalledWith(2, second, expect.objectContaining({ prNumber: 2 }));
    expect(deps.warnLearningWait).toHaveBeenCalledTimes(2);
    expect(deps.reconcile).toHaveBeenCalledTimes(1);
  });

  it('reconciles a later PR even when a previous PR has completed', async () => {
    const deps = setup([{ id: taskId, frontmatterValid: true, status: 'done' }]);
    const completed = { ...run, steps: [] };
    deps.getCloseOutForTask.mockImplementation((_repo, _task, number) => number === 1 ? completed : null);
    deps.listTaskLinks.mockReturnValue([
      { sessionId: 'old', branch: run.branch, worktreePath: run.worktreePath },
      { sessionId: 'new', branch: 'new-branch', worktreePath: '/new-tree' },
    ]);
    deps.reconcile.mockImplementation(async (input, hasCloseOut: (prNumber: number) => boolean) => {
      expect(input).toMatchObject({ branch: 'new-branch', worktreePath: '/new-tree' });
      expect(hasCloseOut(1)).toBe(true);
      expect(hasCloseOut(2)).toBe(false);
      return { kind: 'merged', number: 2 };
    });
    await expect(reconcileScanPass(deps, root)).resolves.toMatchObject({ merged: 1 });
    expect(deps.getCloseOutForTask).toHaveBeenCalledWith('repo', taskId, 2);
  });

  it('resumes an invalid or missing carrier with the stored identity and bypasses backoff', async () => {
    const absent = { ...run, taskId: 'TASK_2026_2386', runId: 'absent' };
    const deps = setup([{ id: taskId, frontmatterValid: false, status: '' }]);
    deps.listIncompleteRuns.mockReturnValue([run, absent]);
    deps.resumeStored.mockResolvedValueOnce(run).mockResolvedValueOnce(absent);
    deps.listTaskLinks.mockReturnValue([
      { sessionId: 'session-b', worktreePath: '/other', branch: 'other' },
      { sessionId: 'session-a', worktreePath: '/original', branch: 'original' },
    ]);

    expect(await reconcileScanPass(deps, root)).toEqual({
      scanned: 2, resumed: 2, merged: 0, skipped: { 'invalid-frontmatter': 1 }, failed: {},
    });
    expect(deps.listIncompleteRuns).toHaveBeenCalledWith(run.repoId);
    const request = expect.objectContaining({
      mainRoot: run.mainRoot, worktreePath: run.worktreePath, branch: run.branch,
      prNumber: run.prNumber, prUrl: run.prUrl, bypassBackoff: true,
      sessionIds: ['session-b', 'session-a'], autoRemoveMergedWorktreeAndBranch: true,
    });
    expect(deps.resumeStored).toHaveBeenCalledWith(run, request);
    expect(deps.warnLearningWait).toHaveBeenCalledWith(run, request);
    expect(deps.warnLearningWait).toHaveBeenCalledWith(absent, request);
    expect(deps.reconcile).not.toHaveBeenCalled();
  });

  it('uses the main checkout and falls back to the normalized seen root', async () => {
    const deps = setup([{ id: taskId, frontmatterValid: true, status: 'in_review' }]);
    deps.resolveMainRoot.mockResolvedValueOnce('/main').mockResolvedValueOnce(null);

    await reconcileScanPass(deps, root);
    await reconcileScanPass(deps, root + '/');
    expect(deps.reconcile).toHaveBeenNthCalledWith(1, expect.objectContaining({
      repoId: 'repo', mainRoot: normalizeWorkspaceRoot('/main'), branch: 'other',
    }), expect.any(Function));
    expect(deps.reconcile).toHaveBeenNthCalledWith(2, expect.objectContaining({
      mainRoot: normalizeWorkspaceRoot(root),
    }), expect.any(Function));
  });

  const windowsIt = process.platform === 'win32' ? it : it.skip;
  windowsIt('normalizes Windows drive case, slash variants, and trailing separators', async () => {
    const deps = setup([{ id: taskId, frontmatterValid: true, status: 'done' }]);
    deps.resolveMainRoot.mockResolvedValue(null);
    await reconcileScanPass(deps, 'C:\\Project\\');
    await reconcileScanPass(deps, 'c:/Project');
    expect(deps.reconcile.mock.calls[0][0]).toEqual(deps.reconcile.mock.calls[1][0]);
  });

  it('counts skip reasons and resumes only runs from the resolved repository', async () => {
    const deps = setup([
      { id: 'invalid', frontmatterValid: false, status: 'done' },
      { id: 'cancelled', frontmatterValid: true, status: 'cancelled' },
      { id: 'unlinked', frontmatterValid: true, status: 'in_progress' },
      { id: taskId, frontmatterValid: true, status: 'in_review' },
    ]);
    deps.resolveRepoId.mockResolvedValue('another-repo');
    deps.listTaskLinks.mockReturnValue([]);
    const result = await reconcileScanPass(deps, root);

    expect(result.skipped).toEqual({ 'invalid-frontmatter': 1, 'ineligible-status': 1, 'no-session-link': 2 });
    expect(deps.listIncompleteRuns).toHaveBeenCalledWith('another-repo');
    expect(deps.getCloseOutForTask).not.toHaveBeenCalled();
    expect(deps.reconcile).not.toHaveBeenCalled();
    expect(deps.resumeStored).not.toHaveBeenCalled();
    expect(deps.logger.warn).not.toHaveBeenCalled();
  });

  it('carries an unlinked resumed run forward as linked:false and never auto-removes it (M1/M4)', async () => {
    const unlinked = {
      ...run, linked: false, taskId: 'TASK_2026_2386', runId: 'unlinked-run',
      worktreePath: '(no linked worktree)',
    };
    const deps = setup([{ id: taskId, frontmatterValid: true, status: 'in_review' }]);
    deps.listIncompleteRuns.mockReturnValue([unlinked]);
    deps.resumeStored.mockResolvedValueOnce(unlinked);

    await reconcileScanPass(deps, root);

    expect(deps.resumeStored).toHaveBeenCalledWith(
      unlinked,
      expect.objectContaining({ linked: false, autoRemoveMergedWorktreeAndBranch: false }),
    );
  });

  it('skips a done, otherwise-eligible task with no session link under no-session-link, never reconciling it', async () => {
    // TASK_2026_2415: the manual ptah_task_close_out tool can now close out
    // an unlinked done task from explicit branch evidence, but this
    // background scan must keep refusing to touch it automatically — the
    // ~90 pre-existing git-only merged tasks must not get mass-graded.
    const deps = setup([{ id: taskId, frontmatterValid: true, status: 'done' }]);
    deps.listTaskLinks.mockReturnValue([]);

    const result = await reconcileScanPass(deps, root);

    expect(result.skipped).toEqual({ 'no-session-link': 1 });
    expect(deps.reconcile).not.toHaveBeenCalled();
    expect(deps.resumeStored).not.toHaveBeenCalled();
  });

  it('isolates task errors, retains twenty failure pairs, and schedules one lookup continuation', async () => {
    const deps = setup([
      { id: 'lookup', frontmatterValid: true, status: 'done' },
      ...Array.from({ length: 21 }, (_, index) => ({
        id: `bad-${index}`, frontmatterValid: true, status: 'in_review',
      })),
      { id: taskId, frontmatterValid: true, status: 'done' },
    ]);
    deps.reconcile.mockImplementation(async ({ taskId: id }) => {
      if (id === 'lookup') return { kind: 'unknown', lookupFailed: true };
      if (id !== taskId) throw new TypeError('fixture');
      return { kind: 'merged', number: 1 };
    });
    const summary = await reconcileScanPass(deps, root);
    expect(summary).toMatchObject({
      scanned: 23, merged: 1, failed: { 'lookup:pr-lookup-failed': 1, 'bad-0:TypeError': 1, overflow: 2 },
    });
    expect(Object.keys(summary.failed)).toHaveLength(21);
    expect(deps.scheduleContinuation).toHaveBeenCalledTimes(1);
    expect(deps.logger.warn).toHaveBeenCalledTimes(1);
  });
});
