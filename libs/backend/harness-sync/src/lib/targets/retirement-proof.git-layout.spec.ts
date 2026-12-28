/**
 * The git tracking probe against REAL git.
 *
 * - A workspace root that is a Git directory with `core.worktree` and no
 *   `.git` entry: the probe answers there, so a tracked copy is not mistaken
 *   for an unverifiable one (which can lead to a deletion when the workspace
 *   has no `.git` marker).
 * - A repository whose configuration names a file monitor program: plain git
 *   starts the program (control), the probe must not.
 *
 * The probe starts git with a copy of `process.env`, so the repository and
 * configuration variables of a parent git are cleared there too.
 */

import { execFileSync } from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createGitTrackingProbe } from './retirement-proof';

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

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, env: GIT_ENV, stdio: 'pipe' });
}

// The probe copies `process.env` for its child, so the same clean environment
// applies to the code under test, not only to the fixture calls.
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

describe('createGitTrackingProbe with real git', () => {
  let base: string;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'ptah-proof-layout-')));
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('answers tracked and untracked for a root with core.worktree and no .git entry', async () => {
    const tree = join(base, 'tree');
    const gitDir = join(base, 'store');
    mkdirSync(tree);
    git(tree, 'init', '-q', '-b', 'main', '--separate-git-dir', gitDir);
    writeFileSync(join(tree, 'kept.txt'), 'one\n');
    git(tree, 'add', 'kept.txt');
    git(tree, 'commit', '-q', '-m', 'init');
    git(gitDir, 'config', 'core.worktree', tree);

    const probe = createGitTrackingProbe();

    expect(await probe(gitDir, 'kept.txt')).toBe('tracked');
    expect(await probe(gitDir, 'other.txt')).toBe('untracked');
  });

  describe('file monitor program of the repository configuration', () => {
    function repoWithMonitorProbe(): { repo: string; marker: string } {
      const repo = join(base, 'my repo');
      mkdirSync(repo);
      git(repo, 'init', '-q', '-b', 'main');
      writeFileSync(join(repo, 'kept.txt'), 'one\n');
      git(repo, 'add', 'kept.txt');
      git(repo, 'commit', '-q', '-m', 'init');
      const marker = join(base, 'marker.txt');
      const script = join(base, 'probe.js');
      writeFileSync(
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
      return { repo, marker };
    }

    it('control: plain git starts the program for the same command', () => {
      const { repo, marker } = repoWithMonitorProbe();

      git(repo, 'ls-files', '--error-unmatch', '--', 'kept.txt');

      expect(existsSync(marker)).toBe(true);
    });

    it('the probe answers and does not start the program', async () => {
      const { repo, marker } = repoWithMonitorProbe();

      const probe = createGitTrackingProbe();

      expect(await probe(repo, 'kept.txt')).toBe('tracked');
      expect(await probe(repo, 'other.txt')).toBe('untracked');
      expect(existsSync(marker)).toBe(false);
    });
  });
});
