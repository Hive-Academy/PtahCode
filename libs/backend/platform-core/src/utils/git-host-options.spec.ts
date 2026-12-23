import {
  GIT_HOST_BASE_OPTION_ARGS,
  GIT_HOST_OPTION_ARGS,
  gitHostOptionArgs,
  parseGitCommand,
  withGitHostOptions,
} from './git-host-options';

const FULL = GIT_HOST_OPTION_ARGS;
const BASE = GIT_HOST_BASE_OPTION_ARGS;

describe('git host option constants', () => {
  it('names the file monitor option, then the bare repository option', () => {
    expect(BASE).toEqual(['-c', 'core.fsmonitor=false']);
    expect(FULL).toEqual([
      '-c',
      'core.fsmonitor=false',
      '-c',
      'safe.bareRepository=explicit',
    ]);
  });
});

describe('parseGitCommand', () => {
  it.each([
    [['status', '--short'], 'status', ['--short']],
    [['--no-optional-locks', 'diff', '--stat'], 'diff', ['--stat']],
    [['-c', 'a.b=c', 'log', '-1'], 'log', ['-1']],
    [['-C', '/tmp/my repo', 'rev-parse', 'HEAD'], 'rev-parse', ['HEAD']],
    // A Windows path with a drive letter, spaces and backslashes is one value.
    [['-C', 'C:\\Users\\Some One\\my repo', 'status'], 'status', []],
    [['--git-dir=C:\\repo\\.git', 'show', 'HEAD'], 'show', ['HEAD']],
    [['--git-dir', '/r/.git', '--work-tree', '/r', 'status'], 'status', []],
    [['--no-pager', '-c', 'x=y', '-C', '.', 'branch'], 'branch', []],
    [['--exec-path=/x', 'version'], 'version', []],
  ])('splits %j at %s', (args, subcommand, rest) => {
    expect(parseGitCommand(args)).toMatchObject({ subcommand, rest });
  });

  it.each([[[]], [['--version']], [['--unknown-option', 'status']], [['-c']]])(
    'finds no subcommand in %j',
    (args) => {
      expect(parseGitCommand(args).subcommand).toBeUndefined();
    },
  );
});

describe('gitHostOptionArgs', () => {
  it.each([
    'blame',
    'cat-file',
    'check-ignore',
    'diff-tree',
    'for-each-ref',
    'grep',
    'log',
    'ls-files',
    'ls-tree',
    'merge-base',
    'name-rev',
    'rev-list',
    'rev-parse',
    'show',
    'show-ref',
  ])('gives the full options to the read subcommand %s', (verb) => {
    expect(gitHostOptionArgs([verb, '-q'])).toBe(FULL);
  });

  describe.each(['status'])('the index refresh subcommand %s', (verb) => {
    it('gives only the file monitor option while optional locks are on', () => {
      expect(gitHostOptionArgs([verb])).toBe(BASE);
      expect(gitHostOptionArgs(['-C', '/r', verb, '-q'])).toBe(BASE);
    });

    it('gives the full options with --no-optional-locks in the list', () => {
      expect(gitHostOptionArgs(['--no-optional-locks', verb])).toBe(FULL);
      expect(gitHostOptionArgs(['-C', '/r', '--no-optional-locks', verb])).toBe(
        FULL,
      );
    });

    it('gives the full options when the child has GIT_OPTIONAL_LOCKS=0', () => {
      expect(gitHostOptionArgs([verb], true)).toBe(FULL);
      expect(gitHostOptionArgs([verb], false)).toBe(BASE);
    });
  });

  it.each(['describe', 'diff', 'diff-files', 'diff-index'])(
    'gives only the file monitor option to %s, which can write the index with optional locks off',
    (verb) => {
      expect(gitHostOptionArgs([verb])).toBe(BASE);
      expect(gitHostOptionArgs(['--no-optional-locks', verb])).toBe(BASE);
      expect(gitHostOptionArgs([verb], true)).toBe(BASE);
    },
  );

  it('reports a leading --no-optional-locks, and not a later one', () => {
    expect(parseGitCommand(['--no-optional-locks', 'status'])).toMatchObject({
      optionalLocksOff: true,
    });
    expect(parseGitCommand(['status', '--no-optional-locks'])).toMatchObject({
      optionalLocksOff: false,
    });
  });

  it.each([
    'add',
    'am',
    'apply',
    'checkout',
    'cherry-pick',
    'clean',
    'clone',
    'commit',
    'fetch',
    'init',
    'merge',
    'pull',
    'push',
    'read-tree',
    'rebase',
    'reset',
    'restore',
    'revert',
    'rm',
    'submodule',
    'switch',
    'update-index',
    'update-ref',
    'write-tree',
    'no-such-subcommand',
  ])('gives only the file monitor option to %s', (verb) => {
    expect(gitHostOptionArgs([verb])).toBe(BASE);
  });

  it('decides from the subcommand, not from the first argument', () => {
    expect(gitHostOptionArgs(['-c', 'a.b=c', 'log'])).toBe(FULL);
    expect(gitHostOptionArgs(['-C', 'C:\\a b\\c', 'rev-parse', 'HEAD'])).toBe(
      FULL,
    );
    expect(gitHostOptionArgs(['--no-optional-locks', 'log'])).toBe(FULL);
    expect(gitHostOptionArgs(['--no-optional-locks', 'commit'])).toBe(BASE);
    expect(gitHostOptionArgs(['-c', 'a.b=c', 'commit', '-m', 'status'])).toBe(
      BASE,
    );
  });

  it('gives only the file monitor option when no subcommand can be read', () => {
    expect(gitHostOptionArgs([])).toBe(BASE);
    expect(gitHostOptionArgs(['--version'])).toBe(BASE);
    expect(gitHostOptionArgs(['--unknown-option', 'status'])).toBe(BASE);
  });

  it('does not treat an inherited object property as a subcommand', () => {
    expect(gitHostOptionArgs(['constructor'])).toBe(BASE);
    expect(gitHostOptionArgs(['toString'])).toBe(BASE);
  });

  describe.each([
    // [read forms, write forms]
    [
      'branch',
      [
        ['branch'],
        ['branch', '--list'],
        ['branch', '--list', 'feat/*'],
        ['branch', '--show-current'],
        ['branch', '-vv'],
        ['branch', '-a'],
        ['branch', '-r'],
        ['branch', '--contains', 'abc123'],
        ['branch', '--merged', 'main'],
        // A filter at the end of the arguments uses HEAD.
        ['branch', '--merged'],
        ['branch', '--no-merged'],
        ['branch', '--points-at', 'HEAD'],
        ['branch', '-vl', 'topic*'],
        ['branch', '--format=%(refname)', '--contains', 'abc123'],
        ['branch', '--sort', '-committerdate', '--list'],
        ['branch', '--list', '--', 'topic'],
      ],
      [
        ['branch', 'topic'],
        ['branch', 'topic', 'main'],
        ['branch', '-d', 'topic'],
        ['branch', '-D', 'topic'],
        ['branch', '-dr', 'origin/topic'],
        ['branch', '-m', 'old', 'new'],
        ['branch', '--move', 'old', 'new'],
        ['branch', '-c', 'old', 'new'],
        ['branch', '--delete', 'topic'],
        ['branch', '--set-upstream-to=origin/main'],
        ['branch', '-u', 'origin/main'],
        ['branch', '--unset-upstream'],
        ['branch', '-f', 'topic', 'main'],
        ['branch', '--list', '--delete', 'topic'],
        // Git accepts a prefix of a long option and an attached value.
        ['branch', '-uorigin/main'],
        ['branch', '--del', 'topic'],
        ['branch', '--set-upstream', 'origin/main'],
        ['branch', '--mov', 'old', 'new'],
        ['branch', '--list', '--unset-up'],
        // An option value is not an option: `--list` is the format here.
        ['branch', '--format', '--list', 'topic'],
        ['branch', '--sort', '--list', 'topic'],
        // Every argument after `--` is an operand.
        ['branch', '--', '--list'],
        ['branch', '--', 'topic', '--show-current'],
        // An option that needs a value, with no value.
        ['branch', '--list', '--format'],
      ],
    ],
    [
      'config',
      [
        ['config', '--get', 'user.name'],
        ['config', '--local', '--get', 'remote.origin.url'],
        ['config', '--get-all', 'remote.origin.fetch'],
        ['config', '--get-regexp', '^remote\\.'],
        ['config', '--list'],
        ['config', '-l'],
        ['config', '--get', '--type=bool', 'core.bare'],
        ['config', 'get', 'user.name'],
        ['config', 'list'],
        ['config', '--file', '.git/config', '--get', 'core.bare'],
        ['config', '-f', 'a.cfg', '--list'],
        ['config', '--local', '--default', 'x', '--get', 'a.b'],
        // Legacy form: `--unset` after the key is a value pattern.
        ['config', '--get', 'a.b', '--unset'],
      ],
      [
        ['config', 'user.name', 'x'],
        ['config', '--add', 'a.b', 'c'],
        ['config', '--unset', 'a.b'],
        ['config', '--unset-all', 'a.b'],
        ['config', '--replace-all', 'a.b', 'c'],
        ['config', '--edit'],
        ['config', '-e'],
        ['config', '--remove-section', 'a'],
        ['config', 'a.b'],
        ['config', '--unset-al', 'a.b'],
        ['config', '--get', '--unset', 'a.b'],
        ['config', 'get', '--unset', 'a.b'],
        ['config', 'get', 'a.b', '--unset'],
        // The key and the value are operands after `--`.
        ['config', '--local', '--', 'review.example', '--get'],
        ['config', '--', 'a.b', '--list'],
        // The legacy form ends option parsing at the first operand: the
        // value here is the text `--list` or `--get`.
        ['config', '--local', 'review.example', '--list'],
        ['config', 'a.b', '--get'],
        // An option value is not an option: `--list` is the file name here.
        ['config', '-f', '--list', 'review.example', 'value'],
        ['config', '--file', '--list', 'review.example', 'value'],
        ['config', '-flist', 'a.b', 'c'],
        ['config', '--default', '--get', 'a.b', 'c'],
        ['config', '--type', '--list', 'a.b', 'c'],
        ['config', '--file'],
      ],
    ],
    [
      'symbolic-ref',
      [
        ['symbolic-ref', 'HEAD'],
        ['symbolic-ref', '-q', 'HEAD'],
        ['symbolic-ref', '--short', 'HEAD'],
        ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'],
      ],
      [
        ['symbolic-ref', 'HEAD', 'refs/heads/main'],
        ['symbolic-ref', '-d', 'HEAD'],
        ['symbolic-ref', '--delete', 'HEAD'],
        ['symbolic-ref', '-m', 'reason', 'HEAD', 'refs/heads/main'],
        ['symbolic-ref'],
        ['symbolic-ref', '--del', 'refs/remotes/origin/HEAD'],
        ['symbolic-ref', '--delet', 'HEAD'],
        ['symbolic-ref', '-dq', 'HEAD'],
      ],
    ],
    [
      'remote',
      [
        ['remote'],
        ['remote', '-v'],
        ['remote', '--verbose'],
        ['remote', 'get-url', 'origin'],
        ['remote', '-v', 'get-url', 'origin'],
      ],
      [
        ['remote', 'add', 'origin', 'https://example.invalid/r.git'],
        ['remote', 'remove', 'origin'],
        ['remote', 'set-url', 'origin', 'x'],
        ['remote', 'update'],
        ['remote', 'show', 'origin'],
        ['remote', 'prune', 'origin'],
        // A leading verbose flag comes before the operation.
        ['remote', '-v', 'update'],
        ['remote', '--verbose', 'prune', 'origin'],
        ['remote', '-v', 'add', 'x', 'y'],
      ],
    ],
    [
      'worktree',
      [
        ['worktree', 'list'],
        ['worktree', 'list', '--porcelain', '-z'],
      ],
      [
        ['worktree'],
        ['worktree', 'add', '../wt'],
        ['worktree', 'remove', '../wt'],
        ['worktree', 'prune'],
        ['worktree', 'move', 'a', 'b'],
        ['worktree', 'lock', 'a'],
      ],
    ],
    [
      'stash',
      [
        ['stash', 'list'],
        ['stash', 'show', '-p'],
      ],
      [
        ['stash'],
        ['stash', 'push', '-m', 'x'],
        ['stash', 'pop'],
        ['stash', 'apply'],
        ['stash', 'drop'],
      ],
    ],
    [
      'tag',
      [
        ['tag'],
        ['tag', '-l'],
        ['tag', '--list', 'v*'],
        ['tag', '--contains', 'abc123'],
        ['tag', '--points-at', 'HEAD'],
        ['tag', '--merged'],
        ['tag', '--no-merged'],
        ['tag', '-il', 'v*'],
        [
          'tag',
          '--sort=-creatordate',
          '--format=%(refname:short)%09%(objectname:short)',
        ],
        ['tag', '--sort', '-v:refname', '--list'],
      ],
      [
        ['tag', 'v1'],
        ['tag', 'v1', 'abc123'],
        ['tag', '-d', 'v1'],
        ['tag', '--delete', 'v1'],
        ['tag', '-a', 'v1', '-m', 'x'],
        ['tag', '-s', 'v1'],
        ['tag', '-f', 'v1'],
        ['tag', '--del', 'v1'],
        ['tag', '--list', '--delete', 'v1'],
        ['tag', '-lv1'],
        ['tag', '--format', '--list', 'v1'],
        ['tag', '--', '--list'],
        ['tag', '--list', '--sort'],
      ],
    ],
  ] as const)('%s', (_name, reads, writes) => {
    it.each(reads)('gives the full options to the read form %j', (...args) => {
      expect(gitHostOptionArgs(args)).toBe(FULL);
    });

    it.each(writes)(
      'gives only the file monitor option to the form %j',
      (...args) => {
        expect(gitHostOptionArgs(args)).toBe(BASE);
      },
    );
  });
});

describe('withGitHostOptions', () => {
  it('puts the options before the arguments and keeps the caller order', () => {
    expect(withGitHostOptions(['log', '--short'])).toEqual([
      ...FULL,
      'log',
      '--short',
    ]);
    expect(withGitHostOptions(['-c', 'core.fsmonitor=true', 'log'])).toEqual([
      ...FULL,
      '-c',
      'core.fsmonitor=true',
      'log',
    ]);
    expect(withGitHostOptions(['status'])).toEqual([...BASE, 'status']);
    expect(withGitHostOptions(['status'], true)).toEqual([...FULL, 'status']);
    expect(withGitHostOptions(['commit', '-m', 'x'])).toEqual([
      ...BASE,
      'commit',
      '-m',
      'x',
    ]);
  });

  it('does not change the caller array', () => {
    const args = ['status'];

    withGitHostOptions(args);

    expect(args).toEqual(['status']);
  });
});
