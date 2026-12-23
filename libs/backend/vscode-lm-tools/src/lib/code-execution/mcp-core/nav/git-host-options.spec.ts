/**
 * `inspect` and the `grep` git engine against REAL git.
 *
 * Both start git themselves, with the host options from platform-core. A
 * repository whose configuration names a file monitor program is the probe:
 * plain git starts the program (control), the two callers must not.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { canGitGrepSearchRoot, isGitWorkTree, runGitGrep } from './grep-engine';
import { handleInspect } from './inspect';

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
});
