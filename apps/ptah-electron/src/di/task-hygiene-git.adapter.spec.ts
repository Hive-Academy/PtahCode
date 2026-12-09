import * as os from 'node:os';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import {
  HygieneError,
  hygieneCommitSubject,
  hygieneWorktreePath,
} from '@ptah-extension/task-specs';
import { GitOutputLimitError } from '@ptah-extension/vscode-core';
import {
  TaskHygieneGitAdapter,
  parseHygieneMessage,
  parseHygieneTrailer,
  splitPatch,
} from './task-hygiene-git.adapter';

const execFileAsync = promisify(execFile);

const STAMP = '20261206-120000';
const BRANCH = `chore/task-hygiene-${STAMP}`;
const BASE = 'a'.repeat(40);
const COMMIT = 'b'.repeat(40);
// Never created: the fake runner answers every git call.
const MAIN = path.join(os.tmpdir(), 'ptah-hygiene-fake-main-never-created');
const WT = hygieneWorktreePath(MAIN, STAMP);

interface Scenario {
  branchTip: string | null;
  worktreeHead: string;
  worktreeSymbolic: string;
  registered: boolean;
  parents: string[];
  subject: string;
  names: string[];
  remotesContaining: string;
  upstreamExit: number;
  branchesContaining: string[];
  ancestorExit: number;
  updateRefExit: number;
  showThrowsLimit: boolean;
  body: string;
  trailerLogStdout?: string;
}

function scenario(over: Partial<Scenario> = {}): Scenario {
  return {
    branchTip: COMMIT,
    worktreeHead: COMMIT,
    worktreeSymbolic: `refs/heads/${BRANCH}`,
    registered: true,
    parents: [BASE],
    subject: hygieneCommitSubject(STAMP),
    names: ['.ptah/specs/TASK_2026_1/task.md'],
    remotesContaining: '',
    upstreamExit: 128,
    branchesContaining: [`refs/heads/${BRANCH}`],
    ancestorExit: 1,
    updateRefExit: 0,
    showThrowsLimit: false,
    body: `${hygieneCommitSubject(STAMP)}\n\nPtah-Hygiene: TASK_2026_1 repair from=active\n`,
    ...over,
  };
}

function ok(stdout = '') {
  return { stdout, stderr: '', exitCode: 0 };
}
function fail(exitCode = 1, stderr = `fatal: ${MAIN} is broken`) {
  return { stdout: '', stderr, exitCode };
}

function makeAdapter(s: Scenario) {
  const calls: Array<{ args: string[]; cwd: string }> = [];
  const run = jest.fn(async (args: string[], cwd: string) => {
    calls.push({ args, cwd });
    const cmd = args.join(' ');
    const inWorktree = path.resolve(cwd) === path.resolve(WT);
    if (cmd === 'worktree list --porcelain -z') {
      const main = `worktree ${MAIN}\0HEAD ${BASE}\0branch refs/heads/main\0\0`;
      const wt = s.registered ? `worktree ${WT}\0HEAD ${s.worktreeHead}\0branch ${s.worktreeSymbolic}\0\0` : '';
      return ok(main + wt);
    }
    if (cmd === 'symbolic-ref --quiet --short refs/remotes/origin/HEAD') return fail(1, '');
    if (cmd === 'rev-parse --verify --quiet refs/heads/main^{commit}') return ok(`${BASE}\n`);
    if (cmd === `rev-parse --verify --quiet refs/heads/${BRANCH}`) {
      return s.branchTip ? ok(`${s.branchTip}\n`) : fail(1, '');
    }
    if (cmd === 'rev-parse --symbolic-full-name HEAD' && inWorktree) return ok(`${s.worktreeSymbolic}\n`);
    if (cmd === 'rev-parse HEAD' && inWorktree) return ok(`${s.worktreeHead}\n`);
    if (cmd === `rev-list --parents -n 1 ${COMMIT}`) return ok(`${[COMMIT, ...s.parents].join(' ')}\n`);
    if (cmd === `log -1 --format=%s ${COMMIT}`) return ok(`${s.subject}\n`);
    if (cmd === `log -1 --format=%B ${COMMIT}`) return ok(s.body);
    if (args[0] === 'log' && args.includes('--fixed-strings')) {
      return ok(s.trailerLogStdout ?? '');
    }
    if (cmd === `diff-tree --no-commit-id --name-only -r -z ${COMMIT}`) return ok(s.names.map((n) => `${n}\0`).join(''));
    if (cmd === `for-each-ref --format=%(refname) --contains ${COMMIT} refs/remotes/`) return ok(s.remotesContaining);
    if (cmd === `rev-parse --abbrev-ref ${BRANCH}@{upstream}`) {
      return s.upstreamExit === 0 ? ok('origin/x\n') : fail(s.upstreamExit, 'fatal: no upstream');
    }
    if (cmd === `branch --format=%(refname) --contains ${COMMIT}`) return ok(s.branchesContaining.join('\n'));
    if (cmd === `merge-base --is-ancestor ${COMMIT} main`) return { stdout: '', stderr: '', exitCode: s.ancestorExit };
    if (args[0] === 'update-ref') return s.updateRefExit === 0 ? ok() : fail(1, 'cannot lock ref');
    if (args[0] === 'show') {
      if (s.showThrowsLimit) throw new GitOutputLimitError('show', 1);
      return ok(`diff --git a/${s.names[0]} b/${s.names[0]}\n--- a/${s.names[0]}\n+++ b/${s.names[0]}\n@@ -1 +1 @@\n-x\n+y\n`);
    }
    if (args[0] === 'add' || args[0] === 'commit') return ok();
    return fail(128, `unexpected ${cmd}`);
  });
  const addWorktree = jest.fn(async () => ({ status: 'source-absent' as const, linkPath: '' }));
  const removeWorktree = jest.fn(async () => ({ status: 'absent' as const, linkPath: '' }));
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const adapter = new TaskHygieneGitAdapter({
    run,
    readSettings: () => ({ enabled: true, queueCap: 7 }),
    logger,
    addWorktree,
    removeWorktree,
  });
  const updateRefs = () => calls.filter((c) => c.args[0] === 'update-ref').map((c) => c.args);
  return { adapter, run, calls, addWorktree, removeWorktree, logger, updateRefs };
}

const TARGET = { mainRoot: MAIN, stamp: STAMP, commitSha: COMMIT };

async function refusal(promise: Promise<unknown>): Promise<HygieneError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HygieneError);
  return error as HygieneError;
}

describe('TaskHygieneGitAdapter.discardCommitted', () => {
  it('removes the clean worktree, then compare-and-deletes the branch with the commit sha', async () => {
    const t = makeAdapter(scenario());
    await t.adapter.discardCommitted(TARGET);
    expect(t.removeWorktree).toHaveBeenCalledWith(MAIN, path.resolve(WT), false, t.run);
    expect(t.updateRefs()).toEqual([['update-ref', '-d', `refs/heads/${BRANCH}`, COMMIT]]);
    expect(t.calls.some((c) => c.args[0] === 'branch' && c.args.includes('-D'))).toBe(false);
  });

  const cases: Array<[string, string, Partial<Scenario> | 'bad-stamp' | 'not-clean']> = [
    ['invalid stamp', 'identity', 'bad-stamp'],
    ['worktree not registered', 'identity', { registered: false }],
    ['worktree on another branch', 'identity', { worktreeSymbolic: 'refs/heads/other' }],
    ['branch moved', 'tip', { branchTip: 'c'.repeat(40) }],
    ['worktree HEAD moved', 'tip', { worktreeHead: 'c'.repeat(40) }],
    ['merge commit', 'host-commit', { parents: [BASE, 'd'.repeat(40)] }],
    ['foreign subject', 'host-commit', { subject: 'feat: something else' }],
    ['path outside .ptah/specs', 'host-commit', { names: ['.ptah/specs/T/task.md', 'src/app.ts'] }],
    ['pushed without -u (remote ref contains it)', 'unpublished', { remotesContaining: 'refs/remotes/origin/x\n' }],
    ['upstream configured', 'unpublished', { upstreamExit: 0 }],
    ['another branch contains it', 'unpublished', { branchesContaining: [`refs/heads/${BRANCH}`, 'refs/heads/main'] }],
    ['already on base', 'unpublished', { ancestorExit: 0 }],
    ['worktree dirty or locked', 'clean-worktree', 'not-clean'],
  ];

  it.each(cases)('refuses when %s (guard %s), changes nothing, names no path', async (_label, guard, over) => {
    const t = makeAdapter(scenario(typeof over === 'object' ? over : {}));
    if (over === 'not-clean') {
      t.removeWorktree.mockRejectedValueOnce(new Error(`Worktree contains modified or untracked files: ${WT}`));
    }
    const target = over === 'bad-stamp' ? { ...TARGET, stamp: '2026-12-06' } : TARGET;
    const error = await refusal(t.adapter.discardCommitted(target));
    expect(error.code).toBe('DISCARD_REFUSED');
    expect(error.guard).toBe(guard);
    expect(error.message).not.toContain(MAIN);
    expect(error.message).not.toMatch(/[A-Za-z]:\\|\/tmp\//);
    expect(t.updateRefs()).toEqual([]);
    if (over !== 'not-clean') expect(t.removeWorktree).not.toHaveBeenCalled();
  });

  it('reports branch-moved when compare-and-delete refuses', async () => {
    const t = makeAdapter(scenario({ updateRefExit: 1 }));
    const error = await refusal(t.adapter.discardCommitted(TARGET));
    expect(error.guard).toBe('branch-moved');
    expect(t.updateRefs()).toEqual([['update-ref', '-d', `refs/heads/${BRANCH}`, COMMIT]]);
  });
});

describe('TaskHygieneGitAdapter prepare / commit / abortPrepared', () => {
  it('creates the worktree from the base sha and rolls back with compare-and-delete on the base sha', async () => {
    const t = makeAdapter(scenario({ branchTip: null }));
    const prepared = await t.adapter.prepare(MAIN, STAMP);
    expect(prepared).toMatchObject({ mainRoot: path.resolve(MAIN), base: 'main', baseSha: BASE, branch: BRANCH });
    expect(t.addWorktree).toHaveBeenCalledWith(path.resolve(MAIN), WT, BRANCH, true, t.run, { startPoint: BASE });

    const tipAtBase = makeAdapter(scenario({ branchTip: BASE }));
    // Same adapter instance must have issued the token: reuse `t`, switch the tip.
    t.run.mockImplementation(tipAtBase.run.getMockImplementation() as never);
    await t.adapter.abortPrepared(prepared);
    expect(t.removeWorktree).toHaveBeenCalledWith(path.resolve(MAIN), WT, true, t.run);
    expect(t.updateRefs()).toEqual([]); // calls array of `t` is no longer written to
    expect(tipAtBase.updateRefs()).toEqual([['update-ref', '-d', `refs/heads/${BRANCH}`, BASE]]);

    // The token was released: a second rollback is refused.
    expect((await refusal(t.adapter.abortPrepared(prepared))).guard).toBe('token');
  });

  it('refuses abortPrepared for a token it did not issue', async () => {
    const t = makeAdapter(scenario({ branchTip: BASE }));
    const forged = {
      mainRoot: MAIN, base: 'main', baseSha: BASE, branch: BRANCH, worktreePath: WT, stamp: STAMP, token: Symbol('x'),
    };
    const error = await refusal(t.adapter.abortPrepared(forged));
    expect(error.guard).toBe('token');
    expect(t.removeWorktree).not.toHaveBeenCalled();
    expect(t.updateRefs()).toEqual([]);
  });

  it('refuses abortPrepared when the branch already has a commit', async () => {
    const t = makeAdapter(scenario({ branchTip: null }));
    const prepared = await t.adapter.prepare(MAIN, STAMP);
    const moved = makeAdapter(scenario({ branchTip: COMMIT }));
    t.run.mockImplementation(moved.run.getMockImplementation() as never);
    expect((await refusal(t.adapter.abortPrepared(prepared))).guard).toBe('tip');
    expect(t.removeWorktree).not.toHaveBeenCalled();
    expect(moved.updateRefs()).toEqual([]);
  });

  it('commits only .ptah/specs paths, from a token it issued', async () => {
    const t = makeAdapter(scenario({ branchTip: null, worktreeHead: COMMIT }));
    const prepared = await t.adapter.prepare(MAIN, STAMP);
    await expect(t.adapter.commit(prepared, ['src/x.ts'], 'm')).rejects.toMatchObject({ code: 'COMMIT_FAILED' });
    await expect(t.adapter.commit(prepared, ['.ptah/specs/../x'], 'm')).rejects.toMatchObject({ code: 'COMMIT_FAILED' });
    const result = await t.adapter.commit(prepared, ['.ptah/specs/TASK_2026_1/task.md'], 'msg');
    expect(result).toEqual({ commitSha: COMMIT });
    const add = t.calls.find((c) => c.args[0] === 'add');
    expect(add).toEqual({ args: ['add', '--', '.ptah/specs/TASK_2026_1/task.md'], cwd: WT });
    const commit = t.calls.find((c) => c.args[0] === 'commit');
    expect(commit?.args).toEqual(['commit', '-m', 'msg']);
    await expect(
      t.adapter.commit({ ...prepared, token: Symbol('other') }, ['.ptah/specs/a/task.md'], 'm'),
    ).rejects.toMatchObject({ code: 'COMMIT_FAILED' });
  });
});

describe('TaskHygieneGitAdapter read paths', () => {
  it('describeBatch returns null when the branch is gone', async () => {
    const t = makeAdapter(scenario({ branchTip: null }));
    await expect(t.adapter.describeBatch(MAIN, STAMP)).resolves.toBeNull();
  });

  it('describeBatch reads subject, trailers, parent, worktree and publication', async () => {
    const t = makeAdapter(scenario());
    await expect(t.adapter.describeBatch(MAIN, STAMP)).resolves.toEqual({
      commitSha: COMMIT,
      baseSha: BASE,
      worktreePath: path.resolve(WT),
      published: false,
      subject: hygieneCommitSubject(STAMP),
      trailers: ['TASK_2026_1 repair from=active'],
    });
    const pushed = makeAdapter(scenario({ remotesContaining: 'refs/remotes/origin/x' }));
    await expect(pushed.adapter.describeBatch(MAIN, STAMP)).resolves.toMatchObject({ published: true });
  });

  it('showCommit splits the patch per file, and lists files only when over the cap', async () => {
    const t = makeAdapter(scenario());
    const shown = await t.adapter.showCommit(TARGET);
    expect(shown.truncated).toBe(false);
    expect(shown.files.map((f) => f.path)).toEqual(['.ptah/specs/TASK_2026_1/task.md']);
    const show = t.calls.find((c) => c.args[0] === 'show');
    expect(show?.args).toEqual(['show', '--no-color', '--format=', '--patch', COMMIT]);

    const big = makeAdapter(scenario({ showThrowsLimit: true }));
    await expect(big.adapter.showCommit(TARGET)).resolves.toEqual({
      files: [{ path: '.ptah/specs/TASK_2026_1/task.md', patch: '' }],
      truncated: true,
    });
  });

  it('closeOutPolicy reads the hook settings', () => {
    expect(makeAdapter(scenario()).adapter.closeOutPolicy()).toEqual({ queueCap: 7, hookEnabled: true });
  });

  it('parses helpers', () => {
    expect(parseHygieneMessage('s\r\n\r\nbody Ptah-Hygiene: no\r\n\r\nPtah-Hygiene: A b from=c\r\nOther: x\r\n')).toEqual({
      subject: 's',
      trailers: ['A b from=c'],
    });
    expect(parseHygieneTrailer('TASK_2026_1 merged from=in_progress')).toEqual({
      taskId: 'TASK_2026_1',
      kind: 'merged',
      fromStatus: 'in_progress',
    });
    expect(parseHygieneTrailer('malformed line')).toBeNull();
    expect(splitPatch('diff --git a/x b/x\n--- /dev/null\n+++ b/x\n+1\ndiff --git a/y b/y\n--- a/y\n+++ /dev/null\n-1\n').map((f) => f.path)).toEqual(['x', 'y']);
  });
});

describe('TaskHygieneGitAdapter.latestHygieneTrailer (0e.9)', () => {
  it('parses the matching task trailer from git log output', async () => {
    const stdout = [
      COMMIT,
      hygieneCommitSubject(STAMP),
      '',
      'Ptah-Hygiene: TASK_2026_2 repair from=active',
      'Ptah-Hygiene: TASK_2026_1 merged from=in_progress',
      '',
    ].join('\n');
    const t = makeAdapter(scenario({ trailerLogStdout: stdout }));

    await expect(t.adapter.latestHygieneTrailer(MAIN, 'TASK_2026_1')).resolves.toEqual({
      commitSha: COMMIT,
      kind: 'merged',
      fromStatus: 'in_progress',
    });
    const logCall = t.calls.find((c) => c.args[0] === 'log');
    expect(logCall?.args).toEqual([
      'log',
      '-1',
      '--fixed-strings',
      '--grep=Ptah-Hygiene: TASK_2026_1 ',
      '--format=%H%n%B',
      BASE,
    ]);
  });

  it('returns null when no commit matches or the matched text is not a trailer', async () => {
    const empty = makeAdapter(scenario({ trailerLogStdout: '' }));
    await expect(empty.adapter.latestHygieneTrailer(MAIN, 'TASK_2026_1')).resolves.toBeNull();

    const proseOnly = makeAdapter(
      scenario({
        trailerLogStdout: `${COMMIT}\nchore: mention Ptah-Hygiene: TASK_2026_1 in subject\n`,
      }),
    );
    await expect(proseOnly.adapter.latestHygieneTrailer(MAIN, 'TASK_2026_1')).resolves.toBeNull();
  });

  it('returns null without running git for an invalid taskId', async () => {
    const t = makeAdapter(scenario());
    await expect(t.adapter.latestHygieneTrailer(MAIN, '../TASK_2026_1')).resolves.toBeNull();
    expect(t.calls).toEqual([]);
  });

  it('reads the newest matching trailer from a real temp git repository', async () => {
    const repoDir = await mkdtemp(path.join(os.tmpdir(), 'ptah-hygiene-trailer-'));
    const git = async (args: string[], cwd: string) => {
      try {
        const { stdout, stderr } = await execFileAsync('git', args, { cwd });
        return { stdout, stderr, exitCode: 0 };
      } catch (err: unknown) {
        const e = err as { stdout?: string; stderr?: string; code?: number };
        return { stdout: e.stdout ?? '', stderr: e.stderr ?? '', exitCode: typeof e.code === 'number' ? e.code : 1 };
      }
    };
    const commitFile = async (name: string, content: string, message: string) => {
      await writeFile(path.join(repoDir, name), content, 'utf8');
      await git(['add', name], repoDir);
      const res = await git(
        ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', message],
        repoDir,
      );
      if (res.exitCode !== 0) throw new Error(`commit failed: ${res.stderr}`);
      const sha = await git(['rev-parse', 'HEAD'], repoDir);
      return sha.stdout.trim();
    };
    try {
      await git(['init', '-b', 'main'], repoDir);
      await commitFile(
        'a.txt',
        '1',
        'chore(task-specs): apply task hygiene batch 20261201-000000\n\nPtah-Hygiene: TASK_2026_1 superseded from=backlog\n',
      );
      const newestSha = await commitFile(
        'b.txt',
        '2',
        'chore(task-specs): apply task hygiene batch 20261202-000000\n\nPtah-Hygiene: TASK_2026_1 merged from=in_progress\n',
      );
      await commitFile(
        'c.txt',
        '3',
        'chore(task-specs): apply task hygiene batch 20261203-000000\n\nPtah-Hygiene: TASK_2026_10 artifacts from=blocked\n',
      );

      const adapter = new TaskHygieneGitAdapter({
        run: git,
        readSettings: () => ({ enabled: true, queueCap: 5 }),
        logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
      });

      await expect(adapter.latestHygieneTrailer(repoDir, 'TASK_2026_1')).resolves.toEqual({
        commitSha: newestSha,
        kind: 'merged',
        fromStatus: 'in_progress',
      });
      await expect(adapter.latestHygieneTrailer(repoDir, 'TASK_2026_999')).resolves.toBeNull();
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });
});
