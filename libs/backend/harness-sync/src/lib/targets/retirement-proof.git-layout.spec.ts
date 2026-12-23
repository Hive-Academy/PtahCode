/**
 * The git tracking probe against REAL git, for a workspace root that is a Git
 * directory with `core.worktree` and no `.git` entry. The probe answers there,
 * so a tracked copy is not mistaken for an unverifiable one (which can lead
 * to a deletion when the workspace has no `.git` marker).
 */

import { execFileSync } from 'child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createGitTrackingProbe } from './retirement-proof';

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

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, env: GIT_ENV, stdio: 'pipe' });
}

describe('createGitTrackingProbe: Git directory as the workspace root', () => {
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
});
