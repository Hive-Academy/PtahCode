/**
 * Host git options against REAL git (explicit options on every call).
 *
 * - A file monitor program that the repository configuration names is not
 *   started by `execGit`. A control run with plain git proves the marker
 *   file is a valid probe.
 * - A directory without a `.git` entry is not used as a repository unless
 *   `--git-dir` or `GIT_DIR` names it (needs git 2.38 or newer).
 * - Normal repositories, linked worktrees (`.git` is a file), `init` and
 *   `clone` keep working, and a commit still runs the user's hooks.
 *
 * Every directory lives under the OS temp directory and is deleted after.
 *
 * Source-under-test:
 *   libs/backend/vscode-core/src/utils/exec-git.ts
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { execGit } from './exec-git';

// Repository selection and command configuration that a parent git (a hook
// runner) can export. The fixtures must not inherit them.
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
  'GIT_TEMPLATE_DIR',
] as const;
const CLEAN_ENV = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !(REPOSITORY_KEYS as readonly string[]).includes(key),
  ),
);

const GIT_ENV = {
  ...CLEAN_ENV,
  // Ignore the developer's own Git configuration, so a global setting cannot
  // change the control runs or the commits made by the fixtures.
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  LC_ALL: 'C',
  LANG: 'C',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
const NODE = process.execPath.replace(/\\/g, '/');
const posix = (p: string): string => p.replace(/\\/g, '/');
/** Single quotes keep a `$` or a space in a path literal for the shell. */
const shellQuote = (value: string): string =>
  `'${value.replace(/'/g, `'\\''`)}'`;

function plainGit(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: GIT_ENV,
  }).trim();
}

/** `[major, minor]` of the installed git. */
function gitVersion(): [number, number] {
  const match = /(\d+)\.(\d+)/.exec(plainGit(os.tmpdir(), '--version'));
  return [Number(match?.[1] ?? 0), Number(match?.[2] ?? 0)];
}

const [GIT_MAJOR, GIT_MINOR] = gitVersion();
const KNOWS_BARE_OPTION = GIT_MAJOR > 2 || (GIT_MAJOR === 2 && GIT_MINOR >= 38);
const itBareOption = KNOWS_BARE_OPTION ? it : it.skip;

const created: string[] = [];

function tempDir(label: string): string {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), `ptah-exec-git-${label}-`)),
  );
  created.push(dir);
  return dir;
}

function makeRepo(label: string): string {
  const repo = tempDir(label);
  plainGit(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  plainGit(repo, 'add', 'a.txt');
  plainGit(repo, 'commit', '-q', '-m', 'init');
  return repo;
}

/** A small program that writes `marker` when git starts it. */
function writeProbe(dir: string, marker: string): string {
  const script = path.join(dir, 'probe.js');
  fs.writeFileSync(
    script,
    `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\n`,
  );
  return `${shellQuote(NODE)} ${shellQuote(posix(script))}`;
}

const ISOLATED_KEYS = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'] as const;
const savedEnv = ISOLATED_KEYS.map((key) => process.env[key]);
const savedRepositoryEnv = REPOSITORY_KEYS.map((key) => process.env[key]);

// `execGit` reads `process.env`, so the isolation must hold there too.
beforeAll(() => {
  for (const key of ISOLATED_KEYS) process.env[key] = GIT_ENV[key];
  for (const key of REPOSITORY_KEYS) delete process.env[key];
});

afterAll(() => {
  ISOLATED_KEYS.forEach((key, index) => {
    const value = savedEnv[index];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  });
  REPOSITORY_KEYS.forEach((key, index) => {
    const value = savedRepositoryEnv[index];
    if (value !== undefined) process.env[key] = value;
  });
  for (const dir of created) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('execGit file monitor option', () => {
  function repoWithMonitorProbe(): { repo: string; marker: string } {
    const repo = makeRepo('monitor');
    const marker = path.join(tempDir('marker'), 'marker.txt');
    plainGit(
      repo,
      'config',
      '--local',
      'core.fsmonitor',
      writeProbe(repo, marker),
    );
    return { repo, marker };
  }

  it('control: plain git starts the configured file monitor program', () => {
    const { repo, marker } = repoWithMonitorProbe();

    plainGit(repo, 'status', '--porcelain');

    expect(fs.existsSync(marker)).toBe(true);
  });

  it('does not start the configured file monitor program', async () => {
    const { repo, marker } = repoWithMonitorProbe();
    fs.writeFileSync(path.join(repo, 'a.txt'), 'changed\n');

    const result = await execGit(['status', '--porcelain'], repo);

    expect(result.exitCode).toBe(0);
    // The change is still reported, so the status read stays complete.
    expect(result.stdout).toContain('a.txt');
    expect(fs.existsSync(marker)).toBe(false);
  });
});

describe('execGit bare repository option', () => {
  function makeBareRepo(): string {
    const source = makeRepo('source');
    const bare = path.join(tempDir('bare'), 'store.git');
    plainGit(os.tmpdir(), 'clone', '-q', '--bare', source, bare);
    return bare;
  }

  itBareOption('control: plain git uses a directory without .git', () => {
    const bare = makeBareRepo();

    expect(
      plainGit(
        bare,
        '-c',
        'safe.bareRepository=all',
        'rev-parse',
        '--is-bare-repository',
      ),
    ).toBe('true');
  });

  itBareOption(
    'does not use a directory without .git by discovery',
    async () => {
      const bare = makeBareRepo();

      const result = await execGit(['rev-parse', '--is-bare-repository'], bare);

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain('bare repository');
    },
  );

  itBareOption('uses that directory when --git-dir names it', async () => {
    const bare = makeBareRepo();

    const result = await execGit(
      [`--git-dir=${bare}`, 'rev-parse', '--is-bare-repository'],
      os.tmpdir(),
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('true');
  });

  itBareOption('uses that directory when GIT_DIR names it', async () => {
    const bare = makeBareRepo();

    const result = await execGit(
      ['rev-parse', '--is-bare-repository'],
      os.tmpdir(),
      {
        env: { GIT_DIR: bare },
      },
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('true');
  });

  itBareOption(
    'lets a hook run git in a bare repository during a commit',
    async () => {
      const bare = makeBareRepo();
      const repo = makeRepo('bare-hook');
      const out = path.join(tempDir('bare-hook-out'), 'result.txt');
      const hooks = path.join(repo, '.git', 'ptah-hooks');
      fs.mkdirSync(hooks);
      fs.writeFileSync(
        path.join(hooks, 'pre-commit'),
        [
          '#!/bin/sh',
          'unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE',
          `cd ${shellQuote(posix(bare))} || exit 1`,
          `git rev-parse --is-bare-repository > ${shellQuote(posix(out))}`,
          '',
        ].join('\n'),
        { mode: 0o755 },
      );
      plainGit(repo, 'config', '--local', 'core.hooksPath', posix(hooks));
      fs.writeFileSync(path.join(repo, 'a.txt'), 'changed\n');

      const result = await execGit(
        ['commit', '-q', '-a', '-m', 'change'],
        repo,
        { env: GIT_ENV },
      );

      expect(result.exitCode).toBe(0);
      expect(fs.readFileSync(out, 'utf8').trim()).toBe('true');
    },
  );
});

describe('execGit with normal repository layouts', () => {
  it('reads status in a normal repository', async () => {
    const repo = makeRepo('normal');
    fs.writeFileSync(path.join(repo, 'b.txt'), 'two\n');

    const result = await execGit(['status', '--porcelain'], repo);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('?? b.txt');
  });

  it('reads status in a linked worktree (.git is a file)', async () => {
    const repo = makeRepo('main-checkout');
    const linked = path.join(tempDir('linked'), 'wt');
    const added = await execGit(
      ['worktree', 'add', '-q', '-b', 'topic', linked],
      repo,
    );
    expect(added.exitCode).toBe(0);
    expect(fs.statSync(path.join(linked, '.git')).isFile()).toBe(true);
    fs.writeFileSync(path.join(linked, 'c.txt'), 'three\n');

    const result = await execGit(['status', '--porcelain'], linked);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('?? c.txt');
  });

  it('runs init, then clone from a bare source, then status', async () => {
    const parent = tempDir('flow');
    const fresh = path.join(parent, 'fresh');
    fs.mkdirSync(fresh);
    expect((await execGit(['init', '-q', '-b', 'main'], fresh)).exitCode).toBe(
      0,
    );

    const source = makeRepo('flow-source');
    const bare = path.join(parent, 'store.git');
    const bareClone = await execGit(
      ['clone', '-q', '--bare', source, bare],
      parent,
    );
    expect(bareClone.exitCode).toBe(0);

    const copy = path.join(parent, 'copy');
    const cloned = await execGit(['clone', '-q', bare, copy], parent);
    expect(cloned.exitCode).toBe(0);

    const status = await execGit(['status', '--porcelain'], copy);
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toBe('');
  });

  it('keeps the user hooks for a commit', async () => {
    const repo = makeRepo('hooks');
    const marker = path.join(tempDir('hook-marker'), 'hook.txt');
    const hooks = path.join(repo, '.git', 'ptah-hooks');
    fs.mkdirSync(hooks);
    const probe = writeProbe(repo, marker);
    fs.writeFileSync(path.join(hooks, 'pre-commit'), `#!/bin/sh\n${probe}\n`, {
      mode: 0o755,
    });
    plainGit(repo, 'config', '--local', 'core.hooksPath', posix(hooks));
    fs.writeFileSync(path.join(repo, 'a.txt'), 'changed\n');

    const result = await execGit(['commit', '-q', '-a', '-m', 'change'], repo, {
      env: GIT_ENV,
    });

    expect(result.exitCode).toBe(0);
    expect(fs.existsSync(marker)).toBe(true);
  });
});
