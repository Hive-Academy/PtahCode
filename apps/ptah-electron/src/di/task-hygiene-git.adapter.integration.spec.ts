/**
 * Temp-repo integration spec for the hygiene git adapter (plan Comp 7).
 *
 * Every repository here is created under `os.tmpdir()` and removed after the
 * test. Nothing runs git against this checkout or any of its worktrees. The
 * temp main repo has no `node_modules`, so no dependency link is ever made and
 * the recursive cleanup cannot reach through a junction.
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HygieneError,
  hygieneBranchName,
  hygieneCommitSubject,
} from '@ptah-extension/task-specs';
import { execGit } from '@ptah-extension/vscode-core';
import { TaskHygieneGitAdapter } from './task-hygiene-git.adapter';

jest.setTimeout(120_000);

const CARRIER = '.ptah/specs/TASK_2026_1/task.md';
let stampSeq = 0;
function nextStamp(): string {
  stampSeq += 1;
  return `20261206-1200${String(stampSeq).padStart(2, '0')}`;
}

async function git(args: string[], cwd: string): Promise<string> {
  const result = await execGit(args, cwd);
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
  return result.stdout;
}

async function exitOf(args: string[], cwd: string): Promise<number> {
  return (await execGit(args, cwd)).exitCode;
}

let sandbox: string;
let main: string;

beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'ptah-hygiene-it-')));
  main = join(sandbox, 'main');
  await mkdir(join(main, '.ptah', 'specs', 'TASK_2026_1'), { recursive: true });
  await git(['init', '-q', '-b', 'main'], main);
  for (const [key, value] of [
    ['user.name', 'Hygiene Spec'],
    ['user.email', 'hygiene-spec@example.invalid'],
    ['commit.gpgsign', 'false'],
    ['core.autocrlf', 'false'],
  ]) {
    await git(['config', key, value], main);
  }
  // Mirrors this repository's convention: `.claude-worktrees/` is ignored.
  await writeFile(join(main, '.gitignore'), '.claude-worktrees/\n');
  await writeFile(join(main, CARRIER), '---\nstatus: active\n---\n');
  await git(['add', '-A'], main);
  await git(['commit', '-q', '-m', 'init'], main);
});

afterEach(async () => {
  await rm(sandbox, { recursive: true, force: true });
});

function makeAdapter() {
  return new TaskHygieneGitAdapter({
    run: execGit,
    readSettings: () => ({ enabled: true, queueCap: 50 }),
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  });
}

async function prepareAndCommit(adapter: TaskHygieneGitAdapter, stamp: string) {
  const prepared = await adapter.prepare(main, stamp);
  await writeFile(join(prepared.worktreePath, CARRIER), '---\nstatus: done\n---\n');
  const message = `${hygieneCommitSubject(stamp)}\n\nPtah-Hygiene: TASK_2026_1 repair from=active\n`;
  const { commitSha } = await adapter.commit(prepared, [CARRIER], message);
  return { prepared, commitSha };
}

const status = (cwd: string) =>
  git(['status', '--porcelain=v1', '--untracked-files=all'], cwd);

it('prepare + commit + Undo leave the main checkout status unchanged and delete branch and worktree', async () => {
  const adapter = makeAdapter();
  const before = await status(main);
  const mainHead = await git(['rev-parse', 'HEAD'], main);
  const stamp = nextStamp();
  const { prepared, commitSha } = await prepareAndCommit(adapter, stamp);

  expect(prepared.baseSha).toBe(mainHead.trim());
  expect(await status(main)).toBe(before);
  const described = await adapter.describeBatch(prepared.mainRoot, stamp);
  expect(described).toMatchObject({
    commitSha,
    baseSha: mainHead.trim(),
    published: false,
    subject: hygieneCommitSubject(stamp),
    trailers: ['TASK_2026_1 repair from=active'],
  });
  const shown = await adapter.showCommit({ mainRoot: prepared.mainRoot, stamp, commitSha });
  expect(shown.files.map((f) => f.path)).toEqual([CARRIER]);

  await adapter.discardCommitted({ mainRoot: prepared.mainRoot, stamp, commitSha });

  expect(existsSync(prepared.worktreePath)).toBe(false);
  expect(await exitOf(['rev-parse', '--verify', '--quiet', `refs/heads/${hygieneBranchName(stamp)}`], main)).toBe(1);
  expect(await status(main)).toBe(before);
  expect(await git(['rev-parse', 'HEAD'], main)).toBe(mainHead);
  // The discarded commit stays reachable by sha until gc.
  expect(await exitOf(['cat-file', '-e', `${commitSha}^{commit}`], main)).toBe(0);
});

it('refuses Undo after a push without -u; worktree and branch stay', async () => {
  const remote = join(sandbox, 'remote.git');
  await mkdir(remote);
  await git(['init', '-q', '--bare'], remote);
  await git(['remote', 'add', 'origin', remote], main);
  const adapter = makeAdapter();
  const stamp = nextStamp();
  const { prepared, commitSha } = await prepareAndCommit(adapter, stamp);
  await git(['push', '-q', 'origin', prepared.branch], prepared.worktreePath);

  const error = await adapter
    .discardCommitted({ mainRoot: prepared.mainRoot, stamp, commitSha })
    .then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(HygieneError);
  expect(error).toMatchObject({ code: 'DISCARD_REFUSED', guard: 'unpublished' });
  expect((error as Error).message).not.toContain(sandbox);
  expect(existsSync(prepared.worktreePath)).toBe(true);
  expect((await git(['rev-parse', `refs/heads/${prepared.branch}`], main)).trim()).toBe(commitSha);
});

it('refuses Undo when the worktree has an untracked file; worktree and branch stay', async () => {
  const adapter = makeAdapter();
  const stamp = nextStamp();
  const { prepared, commitSha } = await prepareAndCommit(adapter, stamp);
  await writeFile(join(prepared.worktreePath, 'notes.txt'), 'user work\n');

  const error = await adapter
    .discardCommitted({ mainRoot: prepared.mainRoot, stamp, commitSha })
    .then(() => undefined, (e: unknown) => e);
  expect(error).toMatchObject({ code: 'DISCARD_REFUSED', guard: 'clean-worktree' });
  expect((error as Error).message).not.toContain(sandbox);
  expect(existsSync(join(prepared.worktreePath, 'notes.txt'))).toBe(true);
  expect((await git(['rev-parse', `refs/heads/${prepared.branch}`], main)).trim()).toBe(commitSha);
});

it('abortPrepared removes an uncommitted hygiene worktree and its branch', async () => {
  const adapter = makeAdapter();
  const before = await status(main);
  const stamp = nextStamp();
  const prepared = await adapter.prepare(main, stamp);
  await writeFile(join(prepared.worktreePath, CARRIER), 'partial write\n');

  await adapter.abortPrepared(prepared);

  expect(existsSync(prepared.worktreePath)).toBe(false);
  expect(await exitOf(['rev-parse', '--verify', '--quiet', `refs/heads/${prepared.branch}`], main)).toBe(1);
  expect(await status(main)).toBe(before);
});

it('commits only the requested carrier paths even when an unrelated file is staged in the worktree (Finding 7)', async () => {
  const adapter = makeAdapter();
  const stamp = nextStamp();
  const prepared = await adapter.prepare(main, stamp);

  // Stage an unrelated file concurrently in the prepared worktree.
  await writeFile(join(prepared.worktreePath, 'unrelated.txt'), 'do not commit me\n');
  await git(['add', 'unrelated.txt'], prepared.worktreePath);

  // Modify an existing carrier AND create a new adopted carrier.
  const adoptedCarrier = '.ptah/specs/TASK_2026_2/task.md';
  await writeFile(join(prepared.worktreePath, CARRIER), '---\nstatus: cancelled\nlabels: [archived]\n---\n');
  await mkdir(join(prepared.worktreePath, '.ptah', 'specs', 'TASK_2026_2'), { recursive: true });
  await writeFile(join(prepared.worktreePath, adoptedCarrier), '---\nstatus: done\ntitle: Adopted\n---\n');

  const message = `${hygieneCommitSubject(stamp)}\n\nPtah-Hygiene: TASK_2026_1 merged from=active\nPtah-Hygiene: TASK_2026_2 adopt from=none\n`;
  const { commitSha } = await adapter.commit(prepared, [CARRIER, adoptedCarrier], message);

  const committedNames = (
    await git(['diff-tree', '--no-commit-id', '--name-only', '-r', commitSha], main)
  )
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .sort();
  expect(committedNames).toEqual([CARRIER, adoptedCarrier].sort());

  // The unrelated file stayed staged in the worktree index and was never swept into the commit.
  expect(await status(prepared.worktreePath)).toContain('A  unrelated.txt');
});
