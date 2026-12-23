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
 * A read form is decided from a list of options that only read, never from a
 * list of options that write: git accepts a prefix of a long option and a
 * value attached to a short option. A read subcommand can still write a file
 * that the caller names (`diff --output=<file>`), but it changes no ref and no
 * index.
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

/**
 * Git accepts an unambiguous prefix of a long option (`--del` for
 * `--delete`) and a value attached to a short option (`-uorigin/main`). So a
 * list of the options that write cannot be complete. A read form is decided
 * the other way round: every option of the form must be on a list of options
 * that only read or only change the output, and the form must show that it
 * reads. Anything else gets only the file monitor option.
 */
interface ReadForm {
  /** Long options (`--name` or `--name=value`) that only read. */
  readonly long: readonly string[];
  /** Letters of the short options that only read. */
  readonly short: string;
  /** Options that show that the form lists or reads. */
  readonly listing: readonly string[];
  /** Letters of the short options that show that the form lists or reads. */
  readonly listingShort: string;
  /** True when no positional argument is allowed unless a listing option is present. */
  readonly bareIsListing: boolean;
}

const isLongOption = (arg: string): boolean => arg.startsWith('--');

const matchesLong = (arg: string, names: readonly string[]): boolean =>
  names.some((name) => arg === name || arg.startsWith(`${name}=`));

/** `-vv`, `-av`: a cluster of letters, each of them in `letters`. */
const isShortCluster = (arg: string, letters: string): boolean =>
  /^-[A-Za-z]+$/.test(arg) &&
  [...arg.slice(1)].every((letter) => letters.includes(letter));

/** True when every option of `rest` is on the lists of `form`. */
function onlyReadOptions(rest: readonly string[], form: ReadForm): boolean {
  return rest.every((arg) => {
    if (arg === '--' || !arg.startsWith('-') || arg === '-') return true;
    if (isLongOption(arg)) {
      return matchesLong(arg, form.long) || matchesLong(arg, form.listing);
    }
    return isShortCluster(arg, form.short + form.listingShort);
  });
}

function showsListing(rest: readonly string[], form: ReadForm): boolean {
  return rest.some((arg) =>
    isLongOption(arg)
      ? matchesLong(arg, form.listing)
      : isShortCluster(arg, form.listingShort),
  );
}

/** The arguments that are not options. */
const positionals = (rest: readonly string[]): string[] =>
  rest.filter((arg) => !arg.startsWith('-'));

function isReadForm(rest: readonly string[], form: ReadForm): boolean {
  if (!onlyReadOptions(rest, form)) return false;
  return (
    showsListing(rest, form) ||
    (form.bareIsListing && positionals(rest).length === 0)
  );
}

const BRANCH_READ: ReadForm = {
  long: [
    '--verbose',
    '--abbrev',
    '--no-abbrev',
    '--color',
    '--no-color',
    '--column',
    '--no-column',
    '--sort',
    '--format',
    '--ignore-case',
    '--omit-empty',
  ],
  short: 'vi',
  listing: [
    '--list',
    '--show-current',
    '--all',
    '--remotes',
    '--contains',
    '--no-contains',
    '--merged',
    '--no-merged',
    '--points-at',
  ],
  listingShort: 'lar',
  bareIsListing: true,
};

const CONFIG_READ: ReadForm = {
  long: [
    '--local',
    '--global',
    '--system',
    '--worktree',
    '--file',
    '--blob',
    '--show-origin',
    '--show-scope',
    '--null',
    '--name-only',
    '--type',
    '--bool',
    '--int',
    '--bool-or-int',
    '--bool-or-str',
    '--path',
    '--expiry-date',
    '--default',
    '--includes',
    '--no-includes',
    '--fixed-value',
  ],
  short: 'zf',
  listing: ['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--list'],
  listingShort: 'l',
  bareIsListing: false,
};

const SYMBOLIC_REF_READ: ReadForm = {
  long: ['--quiet', '--short', '--no-short', '--recurse', '--no-recurse'],
  short: 'q',
  listing: [],
  listingShort: '',
  bareIsListing: false,
};

const TAG_READ: ReadForm = {
  long: [
    '--sort',
    '--format',
    '--color',
    '--no-color',
    '--column',
    '--no-column',
    '--ignore-case',
    '--omit-empty',
  ],
  short: 'i',
  listing: [
    '--list',
    '--contains',
    '--no-contains',
    '--points-at',
    '--merged',
    '--no-merged',
  ],
  listingShort: 'l',
  bareIsListing: true,
};

/**
 * Subcommands that read in some forms and write in others. Each function
 * returns true only for a form that reads.
 */
const GIT_CONDITIONAL_READ_SUBCOMMANDS: Readonly<
  Record<string, (rest: readonly string[]) => boolean>
> = {
  // `git branch`, `git branch --list [<pattern>]`, `--show-current`, ...
  branch: (rest) => isReadForm(rest, BRANCH_READ),
  // `git config --get <key>`, `--list`, `get <key>`, `list`.
  config: (rest) =>
    isReadForm(rest, CONFIG_READ) ||
    ((rest[0] === 'get' || rest[0] === 'list') &&
      onlyReadOptions(rest.slice(1), CONFIG_READ)),
  // `git symbolic-ref [-q] [--short] HEAD`, without a target.
  'symbolic-ref': (rest) =>
    onlyReadOptions(rest, SYMBOLIC_REF_READ) && positionals(rest).length === 1,
  // `git remote`, `git remote -v`, `git remote get-url <name>`. A leading
  // `-v` or `--verbose` comes before the operation, so it is removed first.
  remote: (rest) => {
    const operation = rest.filter((arg) => arg !== '-v' && arg !== '--verbose');
    return (
      operation.length === 0 ||
      (operation[0] === 'get-url' &&
        operation
          .slice(1)
          .every(
            (arg) =>
              !arg.startsWith('-') || arg === '--push' || arg === '--all',
          ))
    );
  },
  // `git worktree list`.
  worktree: (rest) => rest[0] === 'list',
  // `git stash list`, `git stash show`.
  stash: (rest) => rest[0] === 'list' || rest[0] === 'show',
  // `git tag`, `git tag --list`, `git tag --contains <commit>`.
  tag: (rest) => isReadForm(rest, TAG_READ),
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
