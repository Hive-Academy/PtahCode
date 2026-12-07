import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import type { ExecGitFn } from '../git-task-folder-visibility.service';
import { normalizeWorkspaceRoot } from '../normalize-workspace-root';
import * as classifier from './git-evidence-classifier';
import { evidenceForTask } from './git-evidence-classifier';
import {
  EVIDENCE_LOG_MAX_OUTPUT_BYTES,
  EVIDENCE_REFRESH_MS,
  GitMergedEvidenceService,
} from './git-merged-evidence.service';

const ROOT = '/repo';

function record(sha: string, subject: string, body = '', parents = 'p'): string {
  return `\x1e${sha}\x1f2026-12-01\x1f${parents}\x1f${subject}\x1f${body}\n`;
}

interface Repo {
  originHead: string | null;
  branches: Record<string, string>;
  logs: Record<string, string>;
  ancestors: Set<string>;
  isRepo: boolean;
  /** Absolute common dir, as git prints it for a linked worktree. */
  commonDir?: string;
}

function fakeGit(repo: Repo): jest.MockedFunction<ExecGitFn> {
  return jest.fn<ReturnType<ExecGitFn>, Parameters<ExecGitFn>>(async (args) => {
    const ok = (stdout: string) => ({ stdout, stderr: '', exitCode: 0 });
    const fail = { stdout: '', stderr: 'fatal', exitCode: 128 };
    if (!repo.isRepo) return fail;
    const [cmd, ...rest] = args;
    if (cmd === 'rev-parse' && rest[0] === '--git-common-dir') return ok(`${repo.commonDir ?? '.git'}\n`);
    if (cmd === 'symbolic-ref') return repo.originHead ? ok(`${repo.originHead}\n`) : { ...fail, exitCode: 1 };
    if (cmd === 'rev-parse') {
      const ref = rest[2].replace('^{commit}', '');
      return repo.branches[ref] ? ok(`${repo.branches[ref]}\n`) : { ...fail, exitCode: 1 };
    }
    if (cmd === 'merge-base') return repo.ancestors.has(`${rest[1]}..${rest[2]}`) ? ok('') : { ...fail, exitCode: 1 };
    if (cmd === 'log') return repo.logs[rest[0]] !== undefined ? ok(repo.logs[rest[0]]) : fail;
    throw new Error(`unexpected git ${args.join(' ')}`);
  });
}

function logger(): jest.Mocked<Logger> {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } as unknown as jest.Mocked<Logger>;
}

function baseRepo(): Repo {
  return {
    originHead: 'origin/main',
    branches: { 'origin/main': 'sha1' },
    logs: {
      sha1: record('c1', 'feat: TASK_2026_1 build') + record('c2', 'docs(task-specs): mark TASK_2026_2 done'),
    },
    ancestors: new Set(),
    isRepo: true,
  };
}

describe('GitMergedEvidenceService', () => {
  it('reads and classifies the configured default branch with an output budget (0b.4)', async () => {
    const exec = fakeGit(baseRepo());
    const service = new GitMergedEvidenceService(logger(), null, null, exec);
    const result = await service.read(ROOT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot).toMatchObject({ base: 'origin/main', baseSha: 'sha1', commitsRead: 2 });
    expect(evidenceForTask(result.snapshot, 'TASK_2026_1')?.verdict).toBe('merged');
    expect(evidenceForTask(result.snapshot, 'TASK_2026_2')?.verdict).toBe('indeterminate');
    const logCall = exec.mock.calls.find(([args]) => args[0] === 'log');
    expect(logCall?.[2]).toMatchObject({ maxOutputBytes: EVIDENCE_LOG_MAX_OUTPUT_BYTES });
    // Read-only: no fetch, no write subcommand.
    const subcommands = new Set(exec.mock.calls.map(([args]) => args[0]));
    expect([...subcommands].sort()).toEqual(['log', 'rev-parse', 'symbolic-ref']);
  });

  it('falls back to main, then master, when origin/HEAD is unset', async () => {
    const repo = baseRepo();
    repo.originHead = null;
    repo.branches = { master: 'sha1' };
    const result = await new GitMergedEvidenceService(logger(), null, null, fakeGit(repo)).read(ROOT);
    expect(result.ok && result.snapshot.base).toBe('master');
  });

  it('skips an origin/HEAD that names a deleted remote branch and uses local main', async () => {
    const repo = baseRepo();
    repo.originHead = 'origin/gone';
    repo.branches = { main: 'sha1' };
    const result = await new GitMergedEvidenceService(logger(), null, null, fakeGit(repo)).read(ROOT);
    expect(result).toMatchObject({ ok: true, snapshot: { base: 'main', baseSha: 'sha1' } });
  });

  it.each([
    ['NOT_A_REPOSITORY', (r: Repo) => { r.isRepo = false; }],
    ['NO_BASE_BRANCH', (r: Repo) => { r.originHead = null; r.branches = {}; }],
    ['GIT_FAILED', (r: Repo) => { r.logs = {}; }],
  ] as const)('returns typed error %s (0b.6, 0d.8)', async (code, mutate) => {
    const repo = baseRepo();
    mutate(repo);
    const result = await new GitMergedEvidenceService(logger(), null, null, fakeGit(repo)).read(ROOT);
    expect(result).toEqual({ ok: false, error: expect.objectContaining({ code }) });
  });

  it('maps a missing git binary to GIT_UNAVAILABLE', async () => {
    const exec: ExecGitFn = jest.fn(async () => {
      throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' });
    });
    const result = await new GitMergedEvidenceService(logger(), null, null, exec).read(ROOT);
    expect(result).toEqual({ ok: false, error: expect.objectContaining({ code: 'GIT_UNAVAILABLE' }) });
  });

  it('maps an unexpected internal failure to GIT_FAILED, not GIT_UNAVAILABLE', async () => {
    const spy = jest.spyOn(classifier, 'classifyEvidence').mockImplementation(() => {
      throw new Error('parse bug');
    });
    try {
      const result = await new GitMergedEvidenceService(logger(), null, null, fakeGit(baseRepo())).read(ROOT);
      expect(result).toEqual({ ok: false, error: expect.objectContaining({ code: 'GIT_FAILED' }) });
    } finally {
      spy.mockRestore();
    }
  });

  it('reuses the snapshot for an unchanged base sha and reads only old..new when it advances', async () => {
    const repo = baseRepo();
    const exec = fakeGit(repo);
    const service = new GitMergedEvidenceService(logger(), null, null, exec);
    await service.read(ROOT);
    await service.read(ROOT);
    expect(exec.mock.calls.filter(([args]) => args[0] === 'log')).toHaveLength(1);

    repo.branches['origin/main'] = 'sha2';
    repo.ancestors.add('sha1..sha2');
    repo.logs['sha1..sha2'] = record('c3', 'fix: TASK_2026_2 implement');
    const result = await service.read(ROOT);
    const logs = exec.mock.calls.filter(([args]) => args[0] === 'log').map(([args]) => args[1]);
    expect(logs).toEqual(['sha1', 'sha1..sha2']);
    expect(result.ok && result.snapshot.commitsRead).toBe(3);
    expect(result.ok && evidenceForTask(result.snapshot, 'TASK_2026_2')?.verdict).toBe('merged');
  });

  it('does a full read when the old base is not an ancestor (force push)', async () => {
    const repo = baseRepo();
    const exec = fakeGit(repo);
    const service = new GitMergedEvidenceService(logger(), null, null, exec);
    await service.read(ROOT);
    repo.branches['origin/main'] = 'sha9';
    repo.logs.sha9 = record('c9', 'feat: TASK_2026_7');
    const result = await service.read(ROOT);
    expect(result.ok && result.snapshot.commitsRead).toBe(1);
  });

  it('does a full read when the new range contains a merge, so order matches a cold read', async () => {
    const repo = baseRepo();
    const exec = fakeGit(repo);
    const service = new GitMergedEvidenceService(logger(), null, null, exec);
    await service.read(ROOT);
    repo.branches['origin/main'] = 'sha2';
    repo.ancestors.add('sha1..sha2');
    repo.logs['sha1..sha2'] = record('m1', 'Merge pull request #9', '', 'sha1 side1') + record('s1', 'feat: TASK_2026_1 side');
    repo.logs.sha2 = repo.logs['sha1..sha2'] + repo.logs.sha1;
    const result = await service.read(ROOT);
    const logs = exec.mock.calls.filter(([args]) => args[0] === 'log').map(([args]) => args[1]);
    expect(logs).toEqual(['sha1', 'sha1..sha2', 'sha2']);
    expect(result.ok && result.snapshot.commitsRead).toBe(4);
  });

  it('shares one in-flight read between concurrent callers', async () => {
    const exec = fakeGit(baseRepo());
    const service = new GitMergedEvidenceService(logger(), null, null, exec);
    await Promise.all([service.read(ROOT), service.read(ROOT)]);
    expect(exec.mock.calls.filter(([args]) => args[0] === 'log')).toHaveLength(1);
  });

  it('shares one history read between worktree roots of one repository', async () => {
    const repo = { ...baseRepo(), commonDir: '/repo/.git' };
    const exec = fakeGit(repo);
    const service = new GitMergedEvidenceService(logger(), null, null, exec);
    const [a, b] = await Promise.all([service.read(ROOT), service.read('/repo/.claude-worktrees/wt')]);
    expect(a.ok && b.ok).toBe(true);
    expect(exec.mock.calls.filter(([args]) => args[0] === 'log')).toHaveLength(1);
  });

  describe('peekStrong', () => {
    afterEach(() => jest.useRealTimers());

    it('returns null first, refreshes in the background, then notifies once per change', async () => {
      const repo = baseRepo();
      const index = { notifyStatusOverlayChanged: jest.fn() };
      const service = new GitMergedEvidenceService(logger(), index, null, fakeGit(repo));
      expect(service.peekStrong(ROOT)).toBeNull();
      await service.read(ROOT); // joins the in-flight background read
      await Promise.resolve();
      expect(index.notifyStatusOverlayChanged).toHaveBeenCalledTimes(1);
      expect(index.notifyStatusOverlayChanged).toHaveBeenCalledWith(normalizeWorkspaceRoot(ROOT), ['TASK_2026_1']);
      expect([...(service.peekStrong(ROOT)?.keys() ?? [])]).toEqual(['TASK_2026_1']);

      // Same strong set on a later read: no notify.
      await service.read(ROOT);
      expect(index.notifyStatusOverlayChanged).toHaveBeenCalledTimes(1);

      // A newly strong task: only that task is reported.
      repo.branches['origin/main'] = 'sha2';
      repo.ancestors.add('sha1..sha2');
      repo.logs['sha1..sha2'] = record('c3', 'fix: TASK_2026_2 implement');
      await service.read(ROOT);
      expect(index.notifyStatusOverlayChanged).toHaveBeenLastCalledWith(normalizeWorkspaceRoot(ROOT), ['TASK_2026_2']);

      // Still strong, but a newer commit now decides it: views must re-read mergedBy.
      repo.branches['origin/main'] = 'sha3';
      repo.ancestors.add('sha2..sha3');
      repo.logs['sha2..sha3'] = record('c4', 'feat: TASK_2026_1 follow-up');
      await service.read(ROOT);
      expect(index.notifyStatusOverlayChanged).toHaveBeenCalledTimes(3);
      expect(index.notifyStatusOverlayChanged).toHaveBeenLastCalledWith(normalizeWorkspaceRoot(ROOT), ['TASK_2026_1']);
    });

    it('keeps the last good snapshot when git later fails, warning once (0d.8)', async () => {
      const repo = baseRepo();
      const log = logger();
      const service = new GitMergedEvidenceService(log, null, null, fakeGit(repo));
      await service.read(ROOT);
      repo.isRepo = false;
      await service.read(ROOT);
      await service.read(ROOT);
      expect(service.peekStrong(ROOT)?.size).toBe(1);
      expect(log.warn).toHaveBeenCalledTimes(1);
    });

    it('throttles background retries after a failure and keeps the last good snapshot', async () => {
      jest.useFakeTimers({ now: 1_000_000, doNotFake: ['setImmediate'] });
      const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
      const repo = baseRepo();
      const exec = fakeGit(repo);
      const service = new GitMergedEvidenceService(logger(), null, null, exec);
      await service.read(ROOT);
      repo.isRepo = false;
      jest.setSystemTime(1_000_000 + EVIDENCE_REFRESH_MS);
      const attempts = () => exec.mock.calls.filter(([args]) => args[1] === '--git-common-dir').length;
      const before = attempts();

      expect(service.peekStrong(ROOT)?.size).toBe(1);
      await flush();
      expect(attempts()).toBe(before + 1);
      // Within the retry delay: no new git process, the old strong set stays.
      for (let i = 0; i < 5; i++) expect(service.peekStrong(ROOT)?.size).toBe(1);
      await flush();
      expect(attempts()).toBe(before + 1);

      // After the delay one more attempt runs; a success clears the throttle.
      repo.isRepo = true;
      jest.setSystemTime(1_000_000 + 2 * EVIDENCE_REFRESH_MS);
      service.peekStrong(ROOT);
      await flush();
      expect(attempts()).toBe(before + 2);
    });

    it('throttles a never-read root that is not a repository', async () => {
      jest.useFakeTimers({ now: 1_000_000, doNotFake: ['setImmediate'] });
      const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
      const repo = baseRepo();
      repo.isRepo = false;
      const exec = fakeGit(repo);
      const service = new GitMergedEvidenceService(logger(), null, null, exec);
      for (let i = 0; i < 4; i++) {
        expect(service.peekStrong(ROOT)).toBeNull();
        await flush();
      }
      expect(exec).toHaveBeenCalledTimes(1);
    });

    it('refreshes only when the snapshot is older than the refresh interval', async () => {
      jest.useFakeTimers({ now: 1_000_000 });
      const exec = fakeGit(baseRepo());
      const service = new GitMergedEvidenceService(logger(), null, null, exec);
      await service.read(ROOT);
      const calls = exec.mock.calls.length;
      service.peekStrong(ROOT);
      expect(exec.mock.calls.length).toBe(calls);
      jest.setSystemTime(1_000_000 + EVIDENCE_REFRESH_MS);
      service.peekStrong(ROOT);
      await Promise.resolve();
      expect(exec.mock.calls.length).toBeGreaterThan(calls);
    });
  });
});
