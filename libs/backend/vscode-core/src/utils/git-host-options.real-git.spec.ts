/**
 * Host git options against REAL git, for a caller that starts git itself.
 *
 * The libraries that run `git` without `execGit` build their argument list
 * with `withGitHostOptions`. These tests start the real git binary the same
 * way and check that:
 *
 * - a file monitor program that the repository configuration names is not
 *   started (a control run with plain git proves the probe works);
 * - a repository in a directory whose path has spaces, and the `-C` form,
 *   still work (Windows profile paths have spaces and backslashes);
 * - a linked worktree (`.git` is a file) works for the read forms of
 *   `status`, `worktree list`, `branch`, `symbolic-ref`, `remote`, `config`;
 * - a directory without `.git` is refused by a read subcommand, and is used
 *   when `--git-dir` names it (needs git 2.38 or newer);
 * - a repository with hooks keeps working: a hook that runs git inside a bare
 *   repository still succeeds for the subcommands that start hooks.
 *
 * Every directory lives under the OS temp directory and is deleted after.
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { withGitHostOptions } from '@ptah-extension/platform-core';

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
];
const CLEAN_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !REPOSITORY_KEYS.includes(key)),
);
const GIT_ENV = {
  ...CLEAN_ENV,
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_OPTIONAL_LOCKS: '0',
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

/** Plain git, the way a test fixture needs it. */
function plainGit(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: GIT_ENV,
  }).trim();
}

/** Git with the host options, started the way a direct caller starts it. */
function hostGit(cwd: string, ...args: string[]): string {
  return execFileSync('git', withGitHostOptions(args), {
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
    fs.mkdtempSync(path.join(os.tmpdir(), `ptah-host-opts-${label}-`)),
  );
  created.push(dir);
  return dir;
}

/** A repository inside a directory whose name has a space. */
function makeRepo(label: string): string {
  const repo = path.join(tempDir(label), 'my repo');
  fs.mkdirSync(repo);
  plainGit(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  plainGit(repo, 'add', 'a.txt');
  plainGit(repo, 'commit', '-q', '-m', 'init');
  return repo;
}

function makeBareRepo(): string {
  const source = makeRepo('source');
  const bare = path.join(tempDir('bare'), 'store.git');
  plainGit(os.tmpdir(), 'clone', '-q', '--bare', source, bare);
  return bare;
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

/**
 * Hooks under `.git/ptah-hooks` that run git inside `bare` and write the
 * answer to `out`.
 */
function installBareHooks(
  repo: string,
  bare: string,
  out: string,
  names: readonly string[] = ['pre-commit', 'post-checkout'],
): void {
  const hooks = path.join(repo, '.git', 'ptah-hooks');
  fs.mkdirSync(hooks);
  const script = [
    '#!/bin/sh',
    'unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE',
    `cd ${shellQuote(posix(bare))} || exit 1`,
    `git rev-parse --is-bare-repository >> ${shellQuote(posix(out))}`,
    '',
  ].join('\n');
  for (const name of names) {
    fs.writeFileSync(path.join(hooks, name), script, { mode: 0o755 });
  }
  plainGit(repo, 'config', '--local', 'core.hooksPath', posix(hooks));
}

afterAll(() => {
  for (const dir of created) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('a direct git call with the host options: file monitor', () => {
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

  it.each([
    ['status', ['status', '--porcelain']],
    ['diff', ['diff', '--stat']],
    ['commit', ['commit', '-q', '--allow-empty', '-m', 'x']],
  ])('does not start it for %s', (_name, args) => {
    const { repo, marker } = repoWithMonitorProbe();
    fs.appendFileSync(path.join(repo, 'a.txt'), 'two\n');

    hostGit(repo, ...args);

    expect(fs.existsSync(marker)).toBe(false);
  });

  it('still reports a changed file', () => {
    const { repo, marker } = repoWithMonitorProbe();
    fs.appendFileSync(path.join(repo, 'a.txt'), 'two\n');

    expect(hostGit(repo, 'status', '--porcelain')).toContain('a.txt');
    expect(fs.existsSync(marker)).toBe(false);
  });
});

describe('a direct git call with the host options: paths', () => {
  it('reads a repository in a path with a space, with -C', () => {
    const repo = makeRepo('path');
    fs.writeFileSync(path.join(repo, 'b.txt'), 'two\n');

    const out = hostGit(os.tmpdir(), '-C', repo, 'status', '--porcelain');

    expect(out).toContain('?? b.txt');
  });

  it('accepts the path in the form of the host operating system', () => {
    const repo = makeRepo('native-path');
    // On Windows this has a drive letter and backslashes, as in a profile path.
    expect(path.isAbsolute(repo)).toBe(true);

    const top = hostGit(repo, '-C', repo, 'rev-parse', '--show-toplevel');

    // The temporary directory can have a short (8.3) or a link name, so both
    // sides are resolved to the real name first.
    expect(fs.realpathSync.native(top)).toBe(fs.realpathSync.native(repo));
  });

  it('reads a path with a dollar sign and an apostrophe, and a probe in it', () => {
    const base = tempDir('odd-name');
    const repo = path.join(base, "it's $HOME");
    fs.mkdirSync(repo);
    plainGit(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'c.txt'), 'x\n');
    // The probe program lives in the odd directory, so its path goes through
    // the shell quoting of the configuration value.
    const marker = path.join(tempDir('odd-marker'), 'marker.txt');
    plainGit(
      repo,
      'config',
      '--local',
      'core.fsmonitor',
      writeProbe(repo, marker),
    );

    plainGit(repo, 'status', '--porcelain');
    expect(fs.existsSync(marker)).toBe(true);
    fs.rmSync(marker);

    expect(hostGit(repo, 'status', '--porcelain')).toContain('?? c.txt');
    expect(fs.existsSync(marker)).toBe(false);
  });
});

describe('a direct git call with the host options: linked worktree', () => {
  function withLinkedWorktree(): { main: string; linked: string } {
    const main = makeRepo('main-checkout');
    plainGit(main, 'remote', 'add', 'origin', 'https://example.invalid/r.git');
    const linked = path.join(tempDir('linked'), 'linked tree');
    plainGit(main, 'worktree', 'add', '-q', '-b', 'topic', linked);
    expect(fs.statSync(path.join(linked, '.git')).isFile()).toBe(true);
    return { main, linked };
  }

  it('reads status in the linked worktree (.git is a file)', () => {
    const { linked } = withLinkedWorktree();
    fs.writeFileSync(path.join(linked, 'c.txt'), 'three\n');

    expect(hostGit(linked, 'status', '--porcelain')).toContain('?? c.txt');
  });

  it('lists the worktrees from both checkouts', () => {
    const { main, linked } = withLinkedWorktree();

    for (const cwd of [main, linked]) {
      const listed = hostGit(cwd, 'worktree', 'list', '--porcelain');
      expect(listed).toContain('branch refs/heads/topic');
      expect(listed).toContain('branch refs/heads/main');
    }
  });

  it('answers the read forms of branch, symbolic-ref, remote and config', () => {
    const { linked } = withLinkedWorktree();

    expect(hostGit(linked, 'branch', '--show-current')).toBe('topic');
    expect(hostGit(linked, 'symbolic-ref', '--short', 'HEAD')).toBe('topic');
    expect(hostGit(linked, 'branch', '--list', 'main')).toContain('main');
    expect(hostGit(linked, 'remote', 'get-url', 'origin')).toBe(
      'https://example.invalid/r.git',
    );
    expect(hostGit(linked, 'config', '--get', 'remote.origin.url')).toBe(
      'https://example.invalid/r.git',
    );
    expect(hostGit(linked, 'rev-parse', '--git-common-dir')).not.toBe('');
  });

  it('adds and removes a worktree with the options of a write subcommand', () => {
    const main = makeRepo('add-remove');
    const target = path.join(tempDir('added'), 'wt dir');

    hostGit(main, 'worktree', 'add', '-q', '--detach', target);
    expect(hostGit(main, 'worktree', 'list', '--porcelain')).toContain(
      'detached',
    );
    hostGit(main, 'worktree', 'remove', '--force', target);

    expect(fs.existsSync(target)).toBe(false);
  });
});

describe('a direct git call with the host options: bare repository', () => {
  itBareOption('a read subcommand refuses a directory without .git', () => {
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
    expect(() => hostGit(bare, 'rev-parse', '--is-bare-repository')).toThrow(
      /bare repository/,
    );
  });

  itBareOption('a read subcommand uses it when --git-dir names it', () => {
    const bare = makeBareRepo();

    expect(
      hostGit(
        os.tmpdir(),
        `--git-dir=${bare}`,
        'rev-parse',
        '--is-bare-repository',
      ),
    ).toBe('true');
  });
});

describe('a direct git call with the host options: repository with hooks', () => {
  itBareOption(
    'a commit still runs a hook that runs git in a bare repository',
    () => {
      const repo = makeRepo('hooks');
      const bare = makeBareRepo();
      const out = path.join(tempDir('hook-out'), 'result.txt');
      installBareHooks(repo, bare, out);
      fs.appendFileSync(path.join(repo, 'a.txt'), 'two\n');

      hostGit(repo, 'commit', '-q', '-a', '-m', 'change');

      expect(fs.readFileSync(out, 'utf8').trim()).toBe('true');
    },
  );

  itBareOption(
    'a checkout still runs a hook that runs git in a bare repository',
    () => {
      const repo = makeRepo('checkout-hooks');
      const bare = makeBareRepo();
      const out = path.join(tempDir('hook-out2'), 'result.txt');
      installBareHooks(repo, bare, out);

      hostGit(repo, 'checkout', '-q', '-b', 'other');

      expect(fs.readFileSync(out, 'utf8').trim()).toBe('true');
    },
  );

  itBareOption(
    'a status that refreshes the index still runs the post-index-change hook',
    () => {
      const repo = makeRepo('index-hooks');
      const bare = makeBareRepo();
      const out = path.join(tempDir('hook-out3'), 'result.txt');
      installBareHooks(repo, bare, out, ['post-index-change']);
      const touch = (): void => {
        // A newer time stamp makes the next status refresh the index.
        const later = new Date(Date.now() + 5_000);
        fs.utimesSync(path.join(repo, 'a.txt'), later, later);
      };

      // The fixture environment turns optional locks off. This test needs
      // them on, as for a caller that does not set GIT_OPTIONAL_LOCKS.
      const { GIT_OPTIONAL_LOCKS: _off, ...locksOn } = GIT_ENV;
      const run = (args: string[]): void => {
        execFileSync('git', args, { cwd: repo, env: locksOn });
      };

      // Control: a plain status writes the index and starts the hook.
      touch();
      run(['status', '--porcelain']);
      expect(fs.readFileSync(out, 'utf8').trim()).toBe('true');
      fs.rmSync(out);

      // With optional locks on, the host gives the base options only.
      touch();
      run(withGitHostOptions(['status', '--porcelain']));
      expect(fs.readFileSync(out, 'utf8').trim()).toBe('true');
      fs.rmSync(out);

      // With optional locks off, the index stays as it is: no hook starts.
      touch();
      run(withGitHostOptions(['--no-optional-locks', 'status', '--porcelain']));
      expect(fs.existsSync(out)).toBe(false);
    },
  );

  it('keeps the user hook working for the commit and reads after it', () => {
    const repo = makeRepo('hooks-plain');
    const marker = path.join(tempDir('hook-marker'), 'hook.txt');
    const hooks = path.join(repo, '.git', 'ptah-hooks');
    fs.mkdirSync(hooks);
    fs.writeFileSync(
      path.join(hooks, 'pre-commit'),
      `#!/bin/sh\n${writeProbe(repo, marker)}\n`,
      { mode: 0o755 },
    );
    plainGit(repo, 'config', '--local', 'core.hooksPath', posix(hooks));
    fs.appendFileSync(path.join(repo, 'a.txt'), 'two\n');

    hostGit(repo, 'commit', '-q', '-a', '-m', 'change');

    expect(fs.existsSync(marker)).toBe(true);
    expect(hostGit(repo, 'log', '--format=%s', '-1')).toBe('change');
  });
});
