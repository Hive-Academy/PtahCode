/**
 * Runs the default Git runner of the task cleanup adapter against real
 * repositories: a linked worktree in a path with a space, and a repository
 * whose hook starts Git inside a bare repository.
 */
import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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

/** Keys that the whole file changes, and the values to restore. */
const ISOLATED_KEYS = [
  ...REPOSITORY_ENV_KEYS,
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_NOSYSTEM',
  'GIT_TERMINAL_PROMPT',
];
const savedEnv = new Map<string, string | undefined>();
let isolation: string;

// The adapter starts git with the environment of this process. Isolate it from
// the repository selection and the global configuration of the machine that
// runs the test, and restore it afterwards.
beforeAll(() => {
  for (const key of ISOLATED_KEYS) savedEnv.set(key, process.env[key]);
  for (const key of REPOSITORY_ENV_KEYS) delete process.env[key];
  isolation = realpathSync(
    mkdtempSync(path.join(tmpdir(), 'ptah-cleanup-env-')),
  );
  const globalConfig = path.join(isolation, 'gitconfig');
  writeFileSync(globalConfig, '');
  process.env['GIT_CONFIG_GLOBAL'] = globalConfig;
  process.env['GIT_CONFIG_NOSYSTEM'] = '1';
  process.env['GIT_TERMINAL_PROMPT'] = '0';
});

afterAll(() => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(isolation, { recursive: true, force: true });
});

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
      env: process.env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
}

const posix = (value: string): string => value.replace(/\\/g, '/');
const shellQuote = (value: string): string =>
  `'${posix(value).replace(/'/g, `'\\''`)}'`;

// The hook and the monitor program are shell scripts.
const itPosix = process.platform === 'win32' ? it.skip : it;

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

  it('reads the branch of a linked worktree and lists it', async () => {
    const read = await runCleanupGit(
      ['symbolic-ref', '--quiet', '--short', 'HEAD'],
      tree,
    );
    expect(read).toEqual({ stdout: `${branch}\n`, exitCode: 0 });
    const list = await runCleanupGit(['worktree', 'list', '--porcelain'], main);
    // Git writes forward slashes on every platform.
    expect(posix(list.stdout)).toContain(`worktree ${posix(tree)}`);
  });

  itPosix(
    'does not start the file monitor program of the repository',
    async () => {
      const marker = path.join(base, 'monitor-ran');
      const script = path.join(base, 'monitor.sh');
      writeFileSync(script, `#!/bin/sh\necho ran > ${shellQuote(marker)}\n`);
      chmodSync(script, 0o755);
      git(main, 'config', '--local', 'core.fsmonitor', shellQuote(script));

      // Control: plain git starts the program.
      git(tree, 'status', '--porcelain');
      expect(existsSync(marker)).toBe(true);
      rmSync(marker);

      await runCleanupGit(['status', '--porcelain=v1', '-z'], tree);
      await runCleanupGit(['ls-files', '-z'], tree);
      expect(existsSync(marker)).toBe(false);
    },
  );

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

  itPosix(
    'removes a worktree and deletes its branch while a hook starts git in a bare repository',
    async () => {
      const hooks = path.join(base, 'hooks');
      const marker = path.join(base, 'hook-answers');
      mkdirSync(hooks);
      const script = [
        '#!/bin/sh',
        'unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX',
        `if git -C ${shellQuote(bare)} rev-parse --git-dir >/dev/null 2>&1; then`,
        `  echo ok >> ${shellQuote(marker)}`,
        'else',
        `  echo refused >> ${shellQuote(marker)}`,
        'fi',
        'exit 0',
        '',
      ].join('\n');
      writeFileSync(path.join(hooks, 'reference-transaction'), script);
      chmodSync(path.join(hooks, 'reference-transaction'), 0o755);
      git(main, 'config', '--local', 'core.hooksPath', posix(hooks));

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

      // The branch deletion runs the hook. It answers `ok` for every state
      // only when the hook did not receive the bare repository option.
      const answers = readFileSync(marker, 'utf8').trim().split('\n');
      expect(answers.length).toBeGreaterThan(0);
      expect(new Set(answers)).toEqual(new Set(['ok']));
    },
  );
});
