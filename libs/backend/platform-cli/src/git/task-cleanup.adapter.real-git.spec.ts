/**
 * Runs the default Git runner of the task cleanup adapter against real
 * repositories: a linked worktree in a path with a space, and a repository
 * whose hook starts Git inside a bare repository.
 */
import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { TaskCleanupAdapter, runCleanupGit } from './task-cleanup.adapter';

jest.mock(
  'vscode',
  () => jest.requireActual('../../../../../__mocks__/vscode'),
  { virtual: true },
);

const REPOSITORY_ENV_KEYS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_PREFIX',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_TEMPLATE_DIR',
];

function plainEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  for (const key of REPOSITORY_ENV_KEYS) delete env[key];
  return env;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    {
      cwd,
      env: plainEnv(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
}

const logger = { error: jest.fn() };

describe('TaskCleanupAdapter with real Git', () => {
  let base: string;
  let main: string;
  let tree: string;
  let bare: string;
  const branch = 'feat/task';

  beforeEach(() => {
    base = realpathSync(mkdtempSync(path.join(tmpdir(), 'ptah cleanup real ')));
    main = path.join(base, 'main repo');
    bare = path.join(base, 'bare.git');
    mkdirSync(main);
    git(main, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(main, 'a.txt'), 'a\n');
    git(main, 'add', 'a.txt');
    git(main, 'commit', '-q', '-m', 'first');
    git(base, 'init', '-q', '--bare', bare);
    tree = path.join(main, '.claude-worktrees', 'task one');
    git(main, 'worktree', 'add', '-q', '-b', branch, tree, 'main');
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('starts git with the host options for a read and a write verb', async () => {
    const read = await runCleanupGit(
      ['symbolic-ref', '--quiet', '--short', 'HEAD'],
      tree,
    );
    expect(read).toEqual({ stdout: `${branch}\n`, exitCode: 0 });
    const list = await runCleanupGit(['worktree', 'list', '--porcelain'], main);
    expect(list.stdout).toContain(`worktree ${tree}`);
  });

  it('inspects a clean merged worktree in a path with a space', async () => {
    const adapter = new TaskCleanupAdapter(logger);
    await expect(
      adapter.inspectTaskWorktree(main, tree, branch),
    ).resolves.toEqual({
      kind: 'ok',
      value: {
        canonicalPath: tree,
        branch,
        clean: true,
        branchMergedIntoMain: true,
      },
    });
  });

  it('reports a dirty worktree and an unmerged branch', async () => {
    writeFileSync(path.join(tree, 'new.txt'), 'x\n');
    git(tree, 'add', 'new.txt');
    git(tree, 'commit', '-q', '-m', 'work');
    writeFileSync(path.join(tree, 'dirty.txt'), 'y\n');
    const adapter = new TaskCleanupAdapter(logger);
    const result = await adapter.inspectTaskWorktree(main, tree, branch);
    expect(result).toEqual({
      kind: 'ok',
      value: {
        canonicalPath: tree,
        branch,
        clean: false,
        branchMergedIntoMain: false,
      },
    });
  });

  it('removes a worktree and its branch when a hook starts git in a bare repository', async () => {
    const hooks = path.join(main, '.git', 'hooks');
    const script = `#!/bin/sh\ngit -C "${bare.replace(/\\/g, '/')}" rev-parse --git-dir >/dev/null || exit 1\n`;
    for (const name of ['reference-transaction', 'post-checkout']) {
      writeFileSync(path.join(hooks, name), script);
      chmodSync(path.join(hooks, name), 0o755);
    }
    const adapter = new TaskCleanupAdapter(logger);
    await expect(adapter.removeWorktree(main, tree)).resolves.toEqual({
      kind: 'ok',
      value: undefined,
    });
    await expect(adapter.deleteBranch(main, branch)).resolves.toEqual({
      kind: 'ok',
      value: undefined,
    });
    expect(git(main, 'branch', '--list', branch).trim()).toBe('');
  });
});
