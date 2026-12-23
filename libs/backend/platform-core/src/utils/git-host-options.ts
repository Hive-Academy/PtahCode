/**
 * Options that the host puts before the subcommand of every git child.
 *
 * - `core.fsmonitor=false` never starts a file monitor program named in the
 *   repository configuration. Every subcommand gets it. A git through 2.35.1
 *   reads the value as the name of a hook program. When that program fails,
 *   git does a full scan.
 * - `safe.bareRepository=explicit` stops git from using a directory that has
 *   no `.git` entry as a repository, unless `--git-dir` or `GIT_DIR` names it.
 *   Linked worktrees and submodules have a `.git` file, so they are not
 *   affected. A git older than 2.38 ignores the unknown key. Only read
 *   subcommands get it (see {@link gitHostOptionArgs}).
 *
 * Git hands `-c` options to every program it starts, hooks included. A hook
 * that runs git in a bare repository would be refused. So the bare option is
 * kept off every subcommand that can start a hook. A filter, a text
 * conversion program or an external diff program that a read subcommand
 * starts also receives the option, and its own git call in a bare repository
 * is refused. A bare repository used as a workspace root, with `cwd` set to
 * it, is refused for the read subcommands unless the caller passes
 * `--git-dir` or `GIT_DIR`. A `status` that has to write the index can start
 * a `post-index-change` hook, unless the caller disables optional locks with
 * `--no-optional-locks` or `GIT_OPTIONAL_LOCKS=0`.
 *
 * A `-c` option in the caller's own arguments comes later, so it still wins.
 * User hooks and filters are not changed.
 *
 * This module imports nothing, so a spec that mocks other modules cannot
 * remove it.
 */
export const GIT_HOST_BASE_OPTION_ARGS: readonly string[] = [
  '-c',
  'core.fsmonitor=false',
];

export const GIT_HOST_OPTION_ARGS: readonly string[] = [
  ...GIT_HOST_BASE_OPTION_ARGS,
  '-c',
  'safe.bareRepository=explicit',
];

/** A git argument list split at the subcommand. */
export interface ParsedGitCommand {
  /** The subcommand, or `undefined` when the list has none that can be read. */
  readonly subcommand: string | undefined;
  /** The arguments after the subcommand. */
  readonly rest: readonly string[];
}

/** Global options that take the next argument as their value. */
const GLOBAL_OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--super-prefix',
  '--config-env',
  '--attr-source',
]);

/** Global options that carry their value after `=`, or take none. */
const GLOBAL_OPTIONS_WITHOUT_VALUE: ReadonlySet<string> = new Set([
  '-p',
  '-P',
  '--paginate',
  '--no-pager',
  '--no-optional-locks',
  '--bare',
  '--no-replace-objects',
  '--literal-pathspecs',
  '--glob-pathspecs',
  '--noglob-pathspecs',
  '--icase-pathspecs',
  '--no-lazy-fetch',
  '--no-advice',
]);

const GLOBAL_OPTION_PREFIXES_WITH_VALUE: readonly string[] = [
  '--git-dir=',
  '--work-tree=',
  '--namespace=',
  '--super-prefix=',
  '--config-env=',
  '--attr-source=',
  '--exec-path=',
];

/**
 * Splits a git argument list at its subcommand. The leading global options of
 * git (`-C <path>`, `-c <key=value>`, `--git-dir=<path>` and the flags without
 * a value) are skipped. A leading option that this function does not know
 * gives no subcommand, because it cannot tell where the subcommand starts.
 */
export function parseGitCommand(args: readonly string[]): ParsedGitCommand {
  let index = 0;
  while (index < args.length) {
    const arg = args[index];
    if (GLOBAL_OPTIONS_WITH_VALUE.has(arg)) {
      index += 2;
    } else if (
      GLOBAL_OPTIONS_WITHOUT_VALUE.has(arg) ||
      GLOBAL_OPTION_PREFIXES_WITH_VALUE.some((prefix) => arg.startsWith(prefix))
    ) {
      index += 1;
    } else if (arg.startsWith('-')) {
      return { subcommand: undefined, rest: [] };
    } else {
      return { subcommand: arg, rest: args.slice(index + 1) };
    }
  }
  return { subcommand: undefined, rest: [] };
}

/**
 * Subcommands that only read, and start no hook. `status` is one of them
 * when optional locks are off (see the comment on the options above).
 */
const GIT_READ_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'blame',
  'cat-file',
  'check-ignore',
  'describe',
  'diff',
  'diff-files',
  'diff-index',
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
  'status',
]);

/** The arguments that are not options. */
const positionals = (rest: readonly string[]): string[] =>
  rest.filter((arg) => !arg.startsWith('-'));

/** True when a short-option cluster such as `-vv` or `-dr` has one of `letters`. */
function hasShortFlag(rest: readonly string[], letters: string): boolean {
  return rest.some(
    (arg) =>
      /^-[A-Za-z]+$/.test(arg) &&
      [...arg.slice(1)].some((letter) => letters.includes(letter)),
  );
}

const hasLongFlag = (
  rest: readonly string[],
  names: readonly string[],
): boolean =>
  rest.some((arg) =>
    names.some((name) => arg === name || arg.startsWith(`${name}=`)),
  );

/**
 * Subcommands that read in some forms and write in others. Each function
 * returns true only for a form that reads.
 */
const GIT_CONDITIONAL_READ_SUBCOMMANDS: Readonly<
  Record<string, (rest: readonly string[]) => boolean>
> = {
  // `git branch`, `git branch --list [<pattern>]`, `--show-current`, ...
  branch: (rest) => {
    const writes =
      hasShortFlag(rest, 'dDmMcCuftT') ||
      hasLongFlag(rest, [
        '--delete',
        '--move',
        '--copy',
        '--set-upstream-to',
        '--unset-upstream',
        '--edit-description',
        '--force',
        '--track',
        '--no-track',
        '--recurse-submodules',
      ]);
    if (writes) return false;
    const lists =
      hasShortFlag(rest, 'lar') ||
      hasLongFlag(rest, [
        '--list',
        '--show-current',
        '--contains',
        '--no-contains',
        '--merged',
        '--no-merged',
        '--points-at',
        '--all',
        '--remotes',
      ]);
    return lists || positionals(rest).length === 0;
  },
  // `git config --get <key>`, `--list`, `get <key>`, `list`.
  config: (rest) => {
    if (
      hasLongFlag(rest, [
        '--add',
        '--unset',
        '--unset-all',
        '--replace-all',
        '--rename-section',
        '--remove-section',
        '--edit',
      ]) ||
      hasShortFlag(rest, 'e')
    ) {
      return false;
    }
    return (
      hasLongFlag(rest, [
        '--get',
        '--get-all',
        '--get-regexp',
        '--get-urlmatch',
        '--list',
      ]) ||
      hasShortFlag(rest, 'l') ||
      rest[0] === 'get' ||
      rest[0] === 'list'
    );
  },
  // `git symbolic-ref [-q] [--short] HEAD`, without a target.
  'symbolic-ref': (rest) =>
    !hasLongFlag(rest, ['--delete']) &&
    !hasShortFlag(rest, 'dm') &&
    positionals(rest).length === 1,
  // `git remote`, `git remote -v`, `git remote get-url <name>`.
  remote: (rest) =>
    rest.length === 0 ||
    rest[0] === 'get-url' ||
    rest[0] === '-v' ||
    rest[0] === '--verbose',
  // `git worktree list`.
  worktree: (rest) => rest[0] === 'list',
  // `git stash list`, `git stash show`.
  stash: (rest) => rest[0] === 'list' || rest[0] === 'show',
  // `git tag`, `git tag --list`, `git tag --contains <commit>`.
  tag: (rest) => {
    if (
      hasShortFlag(rest, 'dasfmuFeG') ||
      hasLongFlag(rest, [
        '--delete',
        '--annotate',
        '--sign',
        '--local-user',
        '--force',
        '--message',
        '--file',
      ])
    ) {
      return false;
    }
    return (
      hasShortFlag(rest, 'l') ||
      hasLongFlag(rest, [
        '--list',
        '--contains',
        '--no-contains',
        '--points-at',
        '--merged',
        '--no-merged',
      ]) ||
      positionals(rest).length === 0
    );
  },
};

/**
 * The host options for one git argument list. `GIT_HOST_OPTION_ARGS` when the
 * parsed subcommand only reads, else `GIT_HOST_BASE_OPTION_ARGS`. A list with
 * no subcommand that can be read, and a subcommand that is not known, get the
 * base options.
 */
export function gitHostOptionArgs(args: readonly string[]): readonly string[] {
  const { subcommand, rest } = parseGitCommand(args);
  if (subcommand === undefined) return GIT_HOST_BASE_OPTION_ARGS;
  if (GIT_READ_SUBCOMMANDS.has(subcommand)) return GIT_HOST_OPTION_ARGS;
  const reads = Object.prototype.hasOwnProperty.call(
    GIT_CONDITIONAL_READ_SUBCOMMANDS,
    subcommand,
  )
    ? GIT_CONDITIONAL_READ_SUBCOMMANDS[subcommand]
    : undefined;
  return reads?.(rest) === true
    ? GIT_HOST_OPTION_ARGS
    : GIT_HOST_BASE_OPTION_ARGS;
}

/** The argument list for a git child: the host options, then `args`. */
export function withGitHostOptions(args: readonly string[]): string[] {
  return [...gitHostOptionArgs(args), ...args];
}
