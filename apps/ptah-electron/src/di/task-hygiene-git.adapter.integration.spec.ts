/**
 * Temp-repo integration spec for the hygiene git adapter (plan Comp 7).
 *
 * Every repository here is created under `os.tmpdir()` and removed after the
 * test. Nothing runs git against this checkout or any of its worktrees. The
 * temp main repo has no `node_modules`, so no dependency link is ever made and
 * the recursive cleanup cannot reach through a junction.
 */
import { existsSync } from 'node:fs';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HygieneError,
  hygieneBranchName,
  hygieneCommitSubject,
} from '@ptah-extension/task-specs';
import { execGit } from '@ptah-extension/vscode-core';
import { TaskHygieneGitAdapter } from './task-hygiene-git.adapter';

// Parallel Electron suites can delay even a small Git process on Windows.
const FIXTURE_GIT_TIMEOUT_MS = 60_000;
jest.setTimeout(240_000);

const CARRIER = '.ptah/specs/TASK_2026_1/task.md';
let stampSeq = 0;
function nextStamp(): string {
  stampSeq += 1;
  return `20261206-1200${String(stampSeq).padStart(2, '0')}`;
}

// Keep every subprocess (including Git hooks and adapter plumbing) inside the
// fixture's configuration without changing the worker environment.
const runFixtureGit: typeof execGit = (args, cwd, options) =>
  execGit(args, cwd, {
    ...options,
    timeoutMs: Math.max(FIXTURE_GIT_TIMEOUT_MS, options?.timeoutMs ?? 0),
    env: {
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: join(sandbox, 'empty.gitconfig'),
      GIT_TEMPLATE_DIR: join(sandbox, 'templates'),
      ...options?.env,
    },
  });

async function git(args: string[], cwd: string): Promise<string> {
  const result = await runFixtureGit(args, cwd);
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
  return result.stdout;
}

async function exitOf(args: string[], cwd: string): Promise<number> {
  return (await runFixtureGit(args, cwd)).exitCode;
}

let sandbox: string;
let main: string;

beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'ptah-hygiene-it-')));
  await mkdir(join(sandbox, 'templates'));
  await writeFile(join(sandbox, 'empty.gitconfig'), '');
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

function makeAdapter(run: typeof execGit = runFixtureGit) {
  return new TaskHygieneGitAdapter({
    run,
    readSettings: () => ({ enabled: true, queueCap: 50 }),
    logger: {
      info: jest.fn(),
      warn: jest.fn(),
      error: (message, error) => {
        if (message === '[task-hygiene-git] worktree add failed')
          console.error(message, error);
      },
    },
  });
}

async function prepareAndCommit(adapter: TaskHygieneGitAdapter, stamp: string) {
  const prepared = await adapter.prepare(main, stamp);
  await writeFile(
    join(prepared.worktreePath, CARRIER),
    '---\nstatus: done\n---\n',
  );
  const message = `${hygieneCommitSubject(stamp)}\n\nPtah-Hygiene: TASK_2026_1 repair from=active\n`;
  const { commitSha } = await adapter.commit(
    prepared,
    new Map([[CARRIER, '---\nstatus: done\n---\n']]),
    message,
  );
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
  const shown = await adapter.showCommit({
    mainRoot: prepared.mainRoot,
    stamp,
    commitSha,
  });
  expect(shown.files.map((f) => f.path)).toEqual([CARRIER]);

  await adapter.discardCommitted({
    mainRoot: prepared.mainRoot,
    stamp,
    commitSha,
  });

  expect(existsSync(prepared.worktreePath)).toBe(false);
  expect(
    await exitOf(
      [
        'rev-parse',
        '--verify',
        '--quiet',
        `refs/heads/${hygieneBranchName(stamp)}`,
      ],
      main,
    ),
  ).toBe(1);
  expect(await status(main)).toBe(before);
  expect(await git(['rev-parse', 'HEAD'], main)).toBe(mainHead);
  // The discarded commit stays reachable by sha until gc.
  expect(await exitOf(['cat-file', '-e', `${commitSha}^{commit}`], main)).toBe(
    0,
  );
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
    .then(
      () => undefined,
      (e: unknown) => e,
    );
  expect(error).toBeInstanceOf(HygieneError);
  expect(error).toMatchObject({
    code: 'DISCARD_REFUSED',
    guard: 'unpublished',
  });
  expect((error as Error).message).not.toContain(sandbox);
  expect(existsSync(prepared.worktreePath)).toBe(true);
  expect(
    (await git(['rev-parse', `refs/heads/${prepared.branch}`], main)).trim(),
  ).toBe(commitSha);
});

it('refuses Undo when the worktree has an untracked file; worktree and branch stay', async () => {
  const adapter = makeAdapter();
  const stamp = nextStamp();
  const { prepared, commitSha } = await prepareAndCommit(adapter, stamp);
  await writeFile(join(prepared.worktreePath, 'notes.txt'), 'user work\n');

  const error = await adapter
    .discardCommitted({ mainRoot: prepared.mainRoot, stamp, commitSha })
    .then(
      () => undefined,
      (e: unknown) => e,
    );
  expect(error).toMatchObject({
    code: 'DISCARD_REFUSED',
    guard: 'clean-worktree',
  });
  expect((error as Error).message).not.toContain(sandbox);
  expect(existsSync(join(prepared.worktreePath, 'notes.txt'))).toBe(true);
  expect(
    (await git(['rev-parse', `refs/heads/${prepared.branch}`], main)).trim(),
  ).toBe(commitSha);
});

it('abortPrepared removes an uncommitted hygiene worktree and its branch', async () => {
  const adapter = makeAdapter();
  const before = await status(main);
  const stamp = nextStamp();
  const prepared = await adapter.prepare(main, stamp);
  await adapter.abortPrepared(prepared);

  expect(existsSync(prepared.worktreePath)).toBe(false);
  expect(
    await exitOf(
      ['rev-parse', '--verify', '--quiet', `refs/heads/${prepared.branch}`],
      main,
    ),
  ).toBe(1);
  expect(await status(main)).toBe(before);
});

it('preserves a late edit made between the clean snapshot and Git removal', async () => {
  const adapter = makeAdapter(async (args, cwd, options) => {
    if (args[0] === 'worktree' && args[1] === 'remove') {
      expect(args).not.toContain('--force');
      await writeFile(join(args[args.length - 1], CARRIER), 'late edit');
    }
    return runFixtureGit(args, cwd, options);
  });
  const prepared = await adapter.prepare(main, nextStamp());
  await expect(adapter.abortPrepared(prepared)).rejects.toMatchObject({
    guard: 'clean-worktree',
  });
  expect(await readFile(join(prepared.worktreePath, CARRIER), 'utf8')).toBe(
    'late edit',
  );
  expect((await git(['rev-parse', prepared.branch], main)).trim()).toBe(
    prepared.baseSha,
  );
});

it('preserves an ignored file created after the initial rollback status snapshot', async () => {
  const ignoredFile = 'local-settings.json';
  await writeFile(
    join(main, '.gitignore'),
    `.claude-worktrees/\n${ignoredFile}\n`,
  );
  await git(['commit', '-qam', 'Ignore local settings'], main);
  const adapter = makeAdapter(async (args, cwd, options) => {
    const result = await runFixtureGit(args, cwd, options);
    if (args[0] === 'status' && args.includes('--ignored=matching')) {
      expect(result.stdout).toBe('');
      await writeFile(join(cwd, ignoredFile), 'late local settings');
      expect(await status(cwd)).toBe('');
    }
    return result;
  });
  const prepared = await adapter.prepare(main, nextStamp());
  await expect(adapter.abortPrepared(prepared)).rejects.toMatchObject({
    guard: 'clean-worktree',
  });
  expect(await readFile(join(prepared.worktreePath, ignoredFile), 'utf8')).toBe(
    'late local settings',
  );
  expect((await git(['rev-parse', prepared.branch], main)).trim()).toBe(
    prepared.baseSha,
  );
});

it('retains a carrier with a changed executable bit and unchanged contents', async () => {
  const adapter = makeAdapter();
  const prepared = await adapter.prepare(main, nextStamp());
  const cwd = prepared.worktreePath;
  const intended = await readFile(join(cwd, CARRIER), 'utf8');
  if (process.platform === 'win32') {
    // Windows represents the executable bit in the Git index.
    await git(['update-index', '--chmod=+x', CARRIER], cwd);
  } else {
    await git(['config', 'core.filemode', 'true'], cwd);
    await chmod(join(cwd, CARRIER), 0o755);
  }
  const modeDiff = () => git(['diff', 'HEAD', '--summary', '--', CARRIER], cwd);
  expect(await modeDiff()).toContain('100644 => 100755');
  await expect(adapter.abortPrepared(prepared)).rejects.toThrow(
    /local changes/,
  );
  expect(await modeDiff()).toContain('100644 => 100755');
  expect(await readFile(join(cwd, CARRIER), 'utf8')).toBe(intended);
});

it('returns the published receipt and settles the token when HEAD lock cleanup fails', async () => {
  let lock = '';
  const adapter = makeAdapter(async (args, cwd, options) => {
    const result = await runFixtureGit(args, cwd, options);
    if (args[0] === 'update-ref' && result.exitCode === 0) {
      await rm(lock);
      await mkdir(lock); // Non-recursive lock removal now fails on all hosts.
    }
    return result;
  });
  const prepared = await adapter.prepare(main, nextStamp());
  lock = join(
    (
      await git(['rev-parse', '--absolute-git-dir'], prepared.worktreePath)
    ).trim(),
    'HEAD.lock',
  );
  await writeFile(join(prepared.worktreePath, CARRIER), 'intended');
  const { commitSha } = await adapter.commit(
    prepared,
    new Map([[CARRIER, 'intended']]),
    'recorded',
  );
  expect((await git(['rev-parse', prepared.branch], main)).trim()).toBe(
    commitSha,
  );
  expect(await status(prepared.worktreePath)).toBe('');
  await expect(adapter.abortPrepared(prepared)).rejects.toMatchObject({
    guard: 'token',
  });
});

it('commits the writer snapshot and keeps an intervening carrier edit unstaged', async () => {
  const adapter = makeAdapter();
  const stamp = nextStamp();
  const prepared = await adapter.prepare(main, stamp);
  const intended = '---\nstatus: cancelled\n---\n';
  await writeFile(join(prepared.worktreePath, CARRIER), intended);
  await writeFile(join(prepared.worktreePath, CARRIER), 'intervening edit\n');
  const { commitSha } = await adapter.commit(
    prepared,
    new Map([[CARRIER, intended]]),
    hygieneCommitSubject(stamp),
  );
  expect(await git(['show', `${commitSha}:${CARRIER}`], main)).toBe(intended);
  expect(await git(['diff', '--', CARRIER], prepared.worktreePath)).toContain(
    '+intervening edit',
  );
});

it('prepares independently of a shared Git configuration that rejects new checkouts', async () => {
  const hooks = join(sandbox, 'shared-hooks');
  const config = join(sandbox, 'shared.gitconfig');
  await mkdir(hooks);
  await writeFile(
    join(hooks, 'post-checkout'),
    '#!/bin/sh\necho shared-hook >&2\nexit 1\n',
    { mode: 0o755 },
  );
  await git(['config', '--file', config, 'core.hooksPath', hooks], main);
  const ambient = jest.replaceProperty(process, 'env', {
    ...process.env,
    GIT_CONFIG_GLOBAL: config,
  });
  try {
    const control = await execGit(
      ['worktree', 'add', '-b', 'control', join(sandbox, 'control')],
      main,
    );
    expect(control.exitCode).not.toBe(0);
    expect(control.stderr).toContain('shared-hook');
    const prepared = await makeAdapter().prepare(main, nextStamp());
    expect(
      (await git(['rev-parse', 'HEAD'], prepared.worktreePath)).trim(),
    ).toBe(prepared.baseSha);
  } finally {
    ambient.restore();
  }
});

it.each(['advance', 'switch'])(
  'refuses publication after a concurrent %s',
  async (movement) => {
    const adapter = makeAdapter();
    const prepared = await adapter.prepare(main, nextStamp());
    const cwd = prepared.worktreePath;
    if (movement === 'switch') await git(['switch', '-c', 'other'], cwd);
    await writeFile(join(cwd, 'unrelated'), 'foreign\n');
    await git(['add', 'unrelated'], cwd);
    await git(['commit', '-m', 'foreign'], cwd);
    const tip = await git(['rev-parse', 'HEAD'], cwd);
    await expect(
      adapter.commit(prepared, new Map([[CARRIER, 'ours\n']]), 'ours'),
    ).rejects.toMatchObject({ code: 'COMMIT_FAILED' });
    expect(await git(['rev-parse', 'HEAD'], cwd)).toBe(tip);
    expect(await git(['show', 'HEAD:unrelated'], cwd)).toBe('foreign\n');
    expect((await git(['rev-parse', prepared.branch], main)).trim()).toBe(
      movement === 'switch' ? prepared.baseSha : tip.trim(),
    );
  },
);

async function preCommit(script: string) {
  const hooks = join(main, '.git', 'hooks');
  await mkdir(hooks, { recursive: true });
  await git(['config', 'core.hooksPath', hooks], main);
  await writeFile(join(hooks, 'pre-commit'), '#!/bin/sh\n' + script + '\n', {
    mode: 0o755,
  });
}

it('excludes a hook-mutated restore candidate from discovery on retry', async () => {
  const adapter = makeAdapter();
  const prepared = await adapter.prepare(main, nextStamp());
  const text = 'restored\n';
  const message =
    hygieneCommitSubject(prepared.stamp) +
    '\n\nPtah-Hygiene: TASK_2026_1 restore from=cancelled\n';
  await writeFile(join(prepared.worktreePath, CARRIER), text);
  await preCommit('echo mutated > ' + CARRIER + '\ngit add -- ' + CARRIER);
  await expect(
    adapter.commit(prepared, new Map([[CARRIER, text]]), message),
  ).rejects.toThrow(/hook changed/i);
  expect((await git(['rev-parse', prepared.branch], main)).trim()).toBe(
    prepared.baseSha,
  );
  const retry = makeAdapter();
  expect(
    await retry.findExistingRestoreBranch(
      main,
      'TASK_2026_1',
      prepared.baseSha,
    ),
  ).toBeNull();
  await preCommit('exit 0');
  const next = await retry.prepare(main, nextStamp());
  await writeFile(join(next.worktreePath, CARRIER), text);
  const { commitSha } = await retry.commit(
    next,
    new Map([[CARRIER, text]]),
    message.replace(prepared.stamp, next.stamp),
  );
  expect(
    await retry.findExistingRestoreBranch(main, 'TASK_2026_1', next.baseSha),
  ).toMatchObject({
    branch: next.branch,
    commitSha,
    carrierText: text,
  });
});

it.each([true, false])(
  'applies carrier clean rules with autocrlf and intervening edit=%s',
  async (drift) => {
    await git(['config', 'core.autocrlf', 'true'], main);
    const adapter = makeAdapter();
    const prepared = await adapter.prepare(main, nextStamp());
    const text = 'intended\r\ncarrier\r\n';
    await writeFile(
      join(prepared.worktreePath, CARRIER),
      drift ? text + 'later\r\n' : text,
    );
    const { commitSha } = await adapter.commit(
      prepared,
      new Map([[CARRIER, text]]),
      'write',
    );
    expect(
      await git(['cat-file', 'blob', commitSha + ':' + CARRIER], main),
    ).toBe('intended\ncarrier\n');
    expect((await status(prepared.worktreePath)).trimEnd()).toBe(
      drift ? ' M ' + CARRIER : '',
    );
  },
);

it('reads the prepared base blob despite a dirty successor checkout', async () => {
  const adapter = makeAdapter();
  const prepared = await adapter.prepare(main, nextStamp());
  await writeFile(join(prepared.worktreePath, CARRIER), 'dirty successor');
  expect(await adapter.readBaseCarrier(prepared, 'TASK_2026_1')).toBe(
    await git(['show', 'main:' + CARRIER], main),
  );
});

it('preserves staged and unstaged edits after hook rejection and rollback', async () => {
  const adapter = makeAdapter();
  const prepared = await adapter.prepare(main, nextStamp());
  const cwd = prepared.worktreePath;
  await writeFile(join(cwd, 'foreign'), 'staged\n');
  await git(['add', 'foreign'], cwd);
  await writeFile(join(cwd, 'foreign'), 'unstaged\n');
  await writeFile(join(cwd, CARRIER), 'ours\n');
  const writes = new Map([[CARRIER, 'ours\n']]);
  await preCommit('exit 1');
  await expect(adapter.commit(prepared, writes, 'ours')).rejects.toThrow(
    /hook/,
  );
  await expect(adapter.abortPrepared(prepared)).rejects.toThrow(
    /local changes/,
  );
  expect(await git(['show', ':foreign'], cwd)).toBe('staged\n');
  expect(await readFile(join(cwd, 'foreign'), 'utf8')).toBe('unstaged\n');
});

it('commits only the requested carrier paths even when an unrelated file is staged in the worktree (Finding 7)', async () => {
  const adapter = makeAdapter();
  const stamp = nextStamp();
  const prepared = await adapter.prepare(main, stamp);

  // Stage an unrelated file concurrently in the prepared worktree.
  await writeFile(
    join(prepared.worktreePath, 'unrelated.txt'),
    'do not commit me\n',
  );
  await git(['add', 'unrelated.txt'], prepared.worktreePath);

  // Modify an existing carrier AND create a new adopted carrier.
  const adoptedCarrier = '.ptah/specs/TASK_2026_2/task.md';
  await writeFile(
    join(prepared.worktreePath, CARRIER),
    '---\nstatus: cancelled\nlabels: [archived]\n---\n',
  );
  await mkdir(join(prepared.worktreePath, '.ptah', 'specs', 'TASK_2026_2'), {
    recursive: true,
  });
  await writeFile(
    join(prepared.worktreePath, adoptedCarrier),
    '---\nstatus: done\ntitle: Adopted\n---\n',
  );

  const message = `${hygieneCommitSubject(stamp)}\n\nPtah-Hygiene: TASK_2026_1 merged from=active\nPtah-Hygiene: TASK_2026_2 adopt from=none\n`;
  const intended = new Map([
    [CARRIER, '---\nstatus: cancelled\nlabels: [archived]\n---\n'],
    [adoptedCarrier, '---\nstatus: done\ntitle: Adopted\n---\n'],
  ]);
  const { commitSha } = await adapter.commit(prepared, intended, message);
  expect(await git(['show', `${commitSha}:${CARRIER}`], main)).toBe(
    intended.get(CARRIER),
  );

  const committedNames = (
    await git(
      ['diff-tree', '--no-commit-id', '--name-only', '-r', commitSha],
      main,
    )
  )
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .sort();
  expect(committedNames).toEqual([CARRIER, adoptedCarrier].sort());

  // The unrelated file stayed staged in the worktree index and was never swept into the commit.
  expect(await status(prepared.worktreePath)).toContain('A  unrelated.txt');
});

(process.platform === 'win32' ? it.skip : it)(
  'showCommit reports exact names and one section per file for unusual names and file text',
  async () => {
    const folder = '.ptah/specs/TASK_2026_1';
    const source = `${folder}/café "a"\tb\\c.md`;
    const target = `${folder}/été "z"\ty.md`;
    const plain = `${folder}/my b/naïve.md`;
    const text = Array.from({ length: 20 }, (_, i) => `line ${i}\n`).join('');
    await writeFile(join(main, source), text);
    await git(['add', '-A'], main);
    await git(['commit', '-q', '-m', 'add source'], main);
    // The section names must not depend on the user's prefix setting.
    await git(['config', 'diff.noprefix', 'true'], main);

    const adapter = makeAdapter();
    const stamp = nextStamp();
    const prepared = await adapter.prepare(main, stamp);
    const cwd = prepared.worktreePath;
    await git(['mv', source, target], cwd);
    await writeFile(
      join(cwd, target),
      `${text}one\rdiff --git a/x b/x\r+++ b/x\n++ b/x\n`,
    );
    await mkdir(join(cwd, folder, 'my b'));
    await writeFile(join(cwd, plain), 'text\n');
    await git(['add', '-A'], cwd);
    await git(['commit', '-q', '-m', hygieneCommitSubject(stamp)], cwd);
    const commitSha = (await git(['rev-parse', 'HEAD'], cwd)).trim();

    const shown = await adapter.showCommit({
      mainRoot: prepared.mainRoot,
      stamp,
      commitSha,
    });

    expect(shown.files.map((file) => file.path).sort()).toEqual(
      [plain, target].sort(),
    );
    const renamed = shown.files.find((file) => file.path === target);
    expect(renamed?.patch).toContain(
      `rename from "${folder}/café \\"a\\"\\tb\\\\c.md"\n`,
    );
  },
);
