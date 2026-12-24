/**
 * `inspect` and the `grep` git engine against REAL git.
 *
 * Both start git themselves, with the host options from platform-core. Two
 * kinds of check:
 *
 * - A repository whose configuration names a file monitor program is the
 *   probe. Plain git starts the program for `status`, `diff` and
 *   `check-ignore` (control), the callers must not.
 * - Plain git does not start the program for `log`, `branch`, `rev-parse` and
 *   `grep`. For these, the test reads the argument list that the caller gave
 *   to git, so a missing option is found.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { canGitGrepSearchRoot, isGitWorkTree, runGitGrep } from './grep-engine';
import { handleInspect } from './inspect';
import { SAFE_GIT } from './safe-git';

// Every `git` launch of the code under test is recorded, then run for real.
const mockGitLaunches: string[][] = [];
jest.mock('node:child_process', () => {
  const actual =
    jest.requireActual<typeof import('node:child_process')>(
      'node:child_process',
    );
  const { promisify } =
    jest.requireActual<typeof import('node:util')>('node:util');
  const record = (command: unknown, args: unknown): void => {
    if (typeof command === 'string' && Array.isArray(args)) {
      mockGitLaunches.push([command, ...(args as string[])]);
    }
  };
  // A child gets the environment of the real process, not the copy that the
  // test changes. Give it the copy, as the options object of the call.
  const withTestEnv = (rest: unknown[]): unknown[] => {
    const [options, ...others] = rest;
    if (options !== null && typeof options === 'object') {
      return [{ env: process.env, ...(options as object) }, ...others];
    }
    return typeof options === 'function' || options === undefined
      ? [{ env: process.env }, ...rest]
      : rest;
  };
  const execFile = Object.assign(
    (command: string, args: string[], ...rest: unknown[]) => {
      record(command, args);
      return (actual.execFile as (...a: unknown[]) => unknown)(
        command,
        args,
        ...withTestEnv(rest),
      );
    },
    {
      [promisify.custom]: (
        command: string,
        args: string[],
        ...rest: unknown[]
      ) => {
        record(command, args);
        return (
          promisify(actual.execFile) as (...a: unknown[]) => Promise<unknown>
        )(command, args, ...withTestEnv(rest));
      },
    },
  );
  const spawn = (command: string, args: string[], ...rest: unknown[]) => {
    record(command, args);
    return (actual.spawn as (...a: unknown[]) => unknown)(
      command,
      args,
      ...withTestEnv(rest),
    );
  };
  return { ...actual, execFile, spawn };
});

jest.mock('../route-tool-handlers', () => ({
  describeZodIssues: (error: {
    issues: { path: unknown[]; message: string }[];
  }) =>
    error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; '),
}));

jest.mock('@ptah-extension/workspace-intelligence', () => ({
  EXTENSION_LANGUAGE_MAP: { '.ts': 'typescript' },
  isCodeIndexExcluded: () => false,
  DEFAULT_WORKSPACE_EXCLUDES: ['**/node_modules/**', '**/.git/**'],
}));

const posix = (p: string): string => p.replace(/\\/g, '/');
const shellQuote = (value: string): string =>
  `'${value.replace(/'/g, `'\\''`)}'`;
const REPOSITORY_KEYS = [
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
  'GIT_QUARANTINE_PATH',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_GRAFT_FILE',
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_REPLACE_REF_BASE',
  'GIT_SHALLOW_FILE',
];
const GIT_ENV = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !REPOSITORY_KEYS.includes(key),
    ),
  ),
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

// The code under test starts git with `process.env`, so the same clean
// environment applies to it, not only to the fixture calls.
const savedEnv: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const key of [
    ...REPOSITORY_KEYS,
    'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_NOSYSTEM',
  ]) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  process.env['GIT_CONFIG_GLOBAL'] = GIT_ENV.GIT_CONFIG_GLOBAL;
  process.env['GIT_CONFIG_NOSYSTEM'] = '1';
});
afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: GIT_ENV,
  }).trim();
}

describe('inspect and grep git engine: host options with real git', () => {
  let base: string;
  let repo: string;
  let marker: string;

  beforeEach(() => {
    mockGitLaunches.length = 0;
    base = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-nav-git-')),
    );
    repo = path.join(base, 'my repo');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'needle one\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-q', '-m', 'init');
    marker = path.join(base, 'marker.txt');
    const script = path.join(base, 'probe.js');
    fs.writeFileSync(
      script,
      `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\n`,
    );
    git(
      repo,
      'config',
      '--local',
      'core.fsmonitor',
      `${shellQuote(posix(process.execPath))} ${shellQuote(posix(script))}`,
    );
    fs.appendFileSync(path.join(repo, 'a.txt'), 'two\n');
  });

  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('control: plain git starts the configured file monitor program', () => {
    git(repo, 'status', '--porcelain');
    expect(fs.existsSync(marker)).toBe(true);
  });

  /** The `-c` options before the git subcommand. */
  function hostOptionsOf(launch: readonly string[]): string[] {
    const options: string[] = [];
    for (let i = 1; i < launch.length - 1; i += 2) {
      if (launch[i] !== '-c') break;
      options.push(launch[i + 1]);
    }
    return options;
  }

  const FILE_MONITOR = 'core.fsmonitor=false';
  const BARE = 'safe.bareRepository=explicit';

  it.each([
    ['status', [FILE_MONITOR, BARE]],
    ['diff_stat', [FILE_MONITOR]],
    ['log', [FILE_MONITOR, BARE]],
    ['branch', [FILE_MONITOR, BARE]],
  ] as const)(
    'inspect %s starts git with the host options %j first',
    async (action, expected) => {
      await handleInspect(
        { ops: [{ op: 'git', action }] },
        {
          analyze: async () => {
            throw new Error('AST analysis was not expected');
          },
          defaultWorkspaceRoot: async () => repo,
        },
      );

      // A read can probe the Git version and the repository filters first.
      for (const each of mockGitLaunches) {
        expect(each.slice(0, 3)).toEqual(['git', '-c', FILE_MONITOR]);
      }
      const launch = mockGitLaunches[mockGitLaunches.length - 1];
      expect(launch).toContain(action === 'diff_stat' ? 'diff' : action);
      expect(hostOptionsOf(launch).slice(0, expected.length)).toEqual(expected);
      // The hardening of the read tools stays on the launch.
      expect(launch.join(' ')).toContain(SAFE_GIT.join(' '));
    },
  );

  it.each(['status', 'diff_stat', 'log', 'branch'] as const)(
    'inspect %s does not start the program and returns output',
    async (action) => {
      const reply = await handleInspect(
        { ops: [{ op: 'git', action }] },
        {
          analyze: async () => {
            throw new Error('AST analysis was not expected');
          },
          defaultWorkspaceRoot: async () => repo,
        },
      );

      expect(reply.isError).toBe(false);
      expect(reply.text).toContain(`git ${action}`);
      if (action === 'status') {
        expect(reply.text).toContain('a.txt');
      }
      if (action === 'branch') {
        expect(reply.text).toContain('main');
      }
      expect(fs.existsSync(marker)).toBe(false);
    },
  );

  it('git grep and its probes work and do not start the program', async () => {
    expect(await isGitWorkTree('git', repo)).toBe(true);
    expect(await canGitGrepSearchRoot('git', repo)).toBe(true);

    const result = await runGitGrep('git', {
      pattern: 'needle',
      regex: false,
      includeIgnored: false,
      rootReal: repo,
      targetAbsolute: repo,
      targetIsDirectory: true,
    });

    expect(result.error).toBeUndefined();
    expect(result.matches.map((m) => m.file)).toEqual(['a.txt']);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('git grep, its probes and the work tree test give git both options', async () => {
    await isGitWorkTree('git', repo);
    await canGitGrepSearchRoot('git', repo);
    await runGitGrep('git', {
      pattern: 'needle',
      regex: false,
      includeIgnored: false,
      rootReal: repo,
      targetAbsolute: repo,
      targetIsDirectory: true,
    });

    const launches = mockGitLaunches.filter(([command]) => command === 'git');
    expect(launches).toHaveLength(3);
    for (const launch of launches) {
      // The host options come first, then `-C <root>` and the git subcommand.
      expect(launch.slice(1, 5)).toEqual(['-c', FILE_MONITOR, '-c', BARE]);
    }
    // The subcommand follows the host options, `-C <root>` and any `-c` pair.
    const subcommands = launches.map((launch) => {
      let i = launch.indexOf('-C') + 2;
      while (launch[i] === '-c') i += 2;
      return launch[i];
    });
    expect(subcommands.sort()).toEqual(['check-ignore', 'grep', 'rev-parse']);
  });
});
