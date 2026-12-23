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
 * `--git-dir` or `GIT_DIR`. `status` can refresh the index and start a
 * `post-index-change` hook, so it gets the bare option only when optional
 * locks are off: `--no-optional-locks` in the list, or `GIT_OPTIONAL_LOCKS=0`
 * in the environment of the child. `diff`, `diff-files`, `diff-index` and
 * `describe` can write the index even then, so they get the base options.
 * A text conversion program with a cache (`diff.<driver>.cachetextconv`)
 * writes `refs/notes/textconv/<driver>`, which can start a
 * `reference-transaction` hook: this is the same limit as for the program
 * itself.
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
  /** True when a leading `--no-optional-locks` is present. */
  readonly optionalLocksOff: boolean;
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
  let optionalLocksOff = false;
  while (index < args.length) {
    const arg = args[index];
    if (GLOBAL_OPTIONS_WITH_VALUE.has(arg)) {
      index += 2;
    } else if (
      GLOBAL_OPTIONS_WITHOUT_VALUE.has(arg) ||
      GLOBAL_OPTION_PREFIXES_WITH_VALUE.some((prefix) => arg.startsWith(prefix))
    ) {
      if (arg === '--no-optional-locks') optionalLocksOff = true;
      index += 1;
    } else if (arg.startsWith('-')) {
      return { subcommand: undefined, rest: [], optionalLocksOff };
    } else {
      return {
        subcommand: arg,
        rest: args.slice(index + 1),
        optionalLocksOff,
      };
    }
  }
  return { subcommand: undefined, rest: [], optionalLocksOff };
}

/** Subcommands that only read, and start no hook. */
const GIT_READ_SUBCOMMANDS: ReadonlySet<string> = new Set([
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
]);

/**
 * `status` only reads. It can refresh the index and so start a
 * `post-index-change` hook, which would receive the bare option. It gets the
 * bare option only when optional locks are off, because the index is then not
 * written. `diff`, `diff-files`, `diff-index` and `describe` can write the
 * index even then, so they are not in any read list.
 */
const GIT_INDEX_REFRESH_SUBCOMMANDS: ReadonlySet<string> = new Set(['status']);

/**
 * Git accepts an unambiguous prefix of a long option (`--del` for
 * `--delete`) and a value attached to a short option (`-uorigin/main`). So a
 * list of the options that write cannot be complete. A read form is decided
 * the other way round: the arguments are read in order, every option must be
 * on a list of options that only read or only change the output, and the form
 * must show that it reads. Anything else gets only the file monitor option.
 *
 * The arguments are read in order because an option can take the next
 * argument as its value (`--format --list`), and because every argument after
 * `--` is an operand, even when it looks like an option.
 */
interface ReadForm {
  /** Long options that only read or change the output. */
  readonly long: readonly string[];
  /** Long options that need a value: `--name=value`, or the next argument. */
  readonly longWithValue: readonly string[];
  /** Long options that show that the form lists or reads. */
  readonly listing: readonly string[];
  /** Letters of the short options that only read or change the output. */
  readonly short: string;
  /** Letters of the short options that need a value (attached or next argument). */
  readonly shortWithValue: string;
  /** Letters of the short options that show that the form lists or reads. */
  readonly shortListing: string;
  /** True when a form without operands is a listing. */
  readonly bareIsListing: boolean;
  /**
   * Long options that take the next argument as the value, but use HEAD when
   * they are the last argument (`branch --merged`).
   */
  readonly lastArgDefault?: readonly string[];
  /**
   * True when option parsing ends at the first operand and every later
   * argument is an operand (the legacy form of `git config`).
   */
  readonly stopAtOperand?: boolean;
}

interface ParsedForm {
  readonly listing: boolean;
  readonly operands: number;
}

/**
 * Reads `rest` in order against `form`. Returns `undefined` when an option is
 * not on the lists of the form, or when an option has no value.
 */
function parseForm(
  rest: readonly string[],
  form: ReadForm,
  stopAtOperand = form.stopAtOperand === true,
): ParsedForm | undefined {
  let listing = false;
  let operands = 0;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === '--') {
      operands += rest.length - index - 1;
      break;
    }
    if (arg === '-' || !arg.startsWith('-')) {
      operands += 1;
      if (stopAtOperand) {
        operands += rest.length - index - 1;
        break;
      }
      continue;
    }
    if (arg.startsWith('--')) {
      const equals = arg.indexOf('=');
      const name = equals === -1 ? arg : arg.slice(0, equals);
      const needsValue = form.longWithValue.includes(name);
      const isListing = form.listing.includes(name);
      if (!needsValue && !isListing && !form.long.includes(name)) {
        return undefined;
      }
      if (needsValue && equals === -1) {
        if (index + 1 >= rest.length) {
          if (!form.lastArgDefault?.includes(name)) return undefined;
        } else {
          index += 1;
        }
      }
      listing ||= isListing;
      continue;
    }
    const letters = [...arg.slice(1)];
    for (let position = 0; position < letters.length; position += 1) {
      const letter = letters[position];
      if (form.shortWithValue.includes(letter)) {
        // The rest of the cluster is the value, or the next argument is.
        if (position === letters.length - 1) {
          if (index + 1 >= rest.length) return undefined;
          index += 1;
        }
        break;
      }
      if (!form.short.includes(letter) && !form.shortListing.includes(letter)) {
        return undefined;
      }
      listing ||= form.shortListing.includes(letter);
    }
  }
  return { listing, operands };
}

function isReadForm(rest: readonly string[], form: ReadForm): boolean {
  const parsed = parseForm(rest, form);
  if (parsed === undefined) return false;
  return parsed.listing || (form.bareIsListing && parsed.operands === 0);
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
    '--ignore-case',
    '--omit-empty',
  ],
  longWithValue: [
    '--sort',
    '--format',
    '--merged',
    '--no-merged',
    '--points-at',
  ],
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
  short: 'vi',
  shortWithValue: '',
  shortListing: 'lar',
  bareIsListing: true,
  lastArgDefault: ['--merged', '--no-merged'],
};

const CONFIG_READ: ReadForm = {
  long: [
    '--local',
    '--global',
    '--system',
    '--worktree',
    '--show-origin',
    '--show-scope',
    '--null',
    '--name-only',
    '--bool',
    '--int',
    '--bool-or-int',
    '--bool-or-str',
    '--path',
    '--expiry-date',
    '--includes',
    '--no-includes',
    '--fixed-value',
  ],
  longWithValue: ['--file', '--blob', '--type', '--default'],
  listing: ['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--list'],
  short: 'z',
  shortWithValue: 'f',
  shortListing: 'l',
  bareIsListing: false,
  stopAtOperand: true,
};

const SYMBOLIC_REF_READ: ReadForm = {
  long: ['--quiet', '--short', '--no-short', '--recurse', '--no-recurse'],
  longWithValue: [],
  listing: [],
  short: 'q',
  shortWithValue: '',
  shortListing: '',
  bareIsListing: false,
};

const TAG_READ: ReadForm = {
  long: [
    '--color',
    '--no-color',
    '--column',
    '--no-column',
    '--ignore-case',
    '--omit-empty',
  ],
  longWithValue: [
    '--sort',
    '--format',
    '--merged',
    '--no-merged',
    '--points-at',
  ],
  listing: [
    '--list',
    '--contains',
    '--no-contains',
    '--points-at',
    '--merged',
    '--no-merged',
  ],
  short: 'i',
  shortWithValue: '',
  shortListing: 'l',
  bareIsListing: true,
  lastArgDefault: ['--merged', '--no-merged'],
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
  // `git config --get <key>`, `--list`, `get <key>`, `list`. The `get` and
  // `list` operations come first, before every option.
  config: (rest) =>
    isReadForm(rest, CONFIG_READ) ||
    ((rest[0] === 'get' || rest[0] === 'list') &&
      // After `get` or `list`, every option is still checked, also after an operand.
      parseForm(rest.slice(1), CONFIG_READ, false) !== undefined),
  // `git symbolic-ref [-q] [--short] HEAD`, without a target.
  'symbolic-ref': (rest) => parseForm(rest, SYMBOLIC_REF_READ)?.operands === 1,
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
 * parsed subcommand only reads, else `GIT_HOST_BASE_OPTION_ARGS`. `status`
 * counts only when optional locks are off: the list has
 * `--no-optional-locks`, or the caller sets `optionalLocksOff` because the
 * child gets `GIT_OPTIONAL_LOCKS=0`. A list with no subcommand that can be
 * read, and a subcommand that is not known, get the base options.
 */
export function gitHostOptionArgs(
  args: readonly string[],
  optionalLocksOff = false,
): readonly string[] {
  const { subcommand, rest, optionalLocksOff: flagged } = parseGitCommand(args);
  if (subcommand === undefined) return GIT_HOST_BASE_OPTION_ARGS;
  if (GIT_READ_SUBCOMMANDS.has(subcommand)) return GIT_HOST_OPTION_ARGS;
  if (GIT_INDEX_REFRESH_SUBCOMMANDS.has(subcommand)) {
    return optionalLocksOff || flagged
      ? GIT_HOST_OPTION_ARGS
      : GIT_HOST_BASE_OPTION_ARGS;
  }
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
export function withGitHostOptions(
  args: readonly string[],
  optionalLocksOff = false,
): string[] {
  return [...gitHostOptionArgs(args, optionalLocksOff), ...args];
}
