import os from 'node:os';
import path from 'node:path';
import { UNKNOWN_CONTENT_LINES } from './delegate-first.types';
import {
  analyzeInterpreterScript,
  extractHeredocScripts,
  isNodeLikeCommand,
  isNullDevice,
  isPythonCommand,
  stripExe,
} from './interpreter-write-scan';
import {
  chargeWork,
  createWorkBudget,
  makeWord,
  MAX_COMMAND_BYTES,
  parseShell,
  SHELL_FLOW_KEYWORDS,
  type HeredocSpec,
  type SegmentNode,
  type ShellFlavor,
  type ShellWord,
  type WorkBudget,
} from './shell-parser';
import { MAX_PATH_LENGTH, normalizeGitBashPath } from './write-target';

export type { ShellFlavor } from './shell-parser';

export interface ParsedShellWrite {
  readonly target: string;
  readonly cwd: string;
  readonly lines: number | { readonly linesOfFile: string };
}

export interface ShellClassification {
  readonly writes: readonly ParsedShellWrite[];
  readonly uncounted: 'unparsed' | 'formatter' | null;
  readonly finishesConflict: boolean;
  readonly commit: 'none' | 'plain' | 'masked';
}

const MAX_SHELL_DEPTH = 5;
const wordsSet = (s: string): ReadonlySet<string> => new Set(s.split(' '));

interface ClassifyContext {
  cwd: string;
  cwdUnparsed: boolean;
  readonly depth: number;
  readonly budget: WorkBudget;
  readonly writes: ParsedShellWrite[];
  hasUncounted: boolean;
  hasFormatter: boolean;
  finishesConflict: boolean;
  sawCommit: boolean;
  commit: 'none' | 'plain' | 'masked';
}

const SHELL_COMMANDS = wordsSet('bash sh zsh dash');
const GIT_FLAGS_WITH_ARG = wordsSet(
  '-C -c --git-dir --work-tree --namespace --super-prefix --config-env --exec-path',
);
const GIT_COMMIT_FLAGS_WITH_ARG = wordsSet(
  '-m --message -F --file -c --reuse-message -C --reedit-message -t --template --fixup --squash --author --date --cleanup -S --gpg-sign -u --untracked-files --pathspec-from-file',
);
const GIT_COMMIT_PREVIEW_FLAGS = wordsSet(
  '--dry-run --short --porcelain --long',
);
const CONFLICT_SUBCOMMANDS = wordsSet('merge rebase cherry-pick revert');
const PS_ARG_FLAGS = wordsSet(
  '-value -encoding -stream -delimiter -inputobject -width -credential -filter -include -exclude',
);
const XARGS_FLAGS_WITH_ARG = wordsSet(
  '-a --arg-file -d --delimiter -E -I -L -n -P -s --eof --max-lines --max-args --max-procs --max-chars --process-slot-var',
);
const FIND_EXEC_FLAGS = wordsSet('-exec -execdir -ok -okdir');
const SED_ARG_FLAGS = wordsSet('-e -f --expression --file');
const TOUCH_ARG_FLAGS = wordsSet('-d -r -t');
const TRUNCATE_ARG_FLAGS = wordsSet('-s --size -r --reference');
const CP_ARG_FLAGS = wordsSet('-t --target-directory -S --suffix');
const INSTALL_ARG_FLAGS = wordsSet(
  '-t --target-directory -g --group -m --mode -o --owner -S --suffix',
);
const FORMATTER_RUNNERS = wordsSet('npx pnpx bunx pnpm yarn');
const FORMATTER_RUNNER_ARG_FLAGS = wordsSet('-p --package -c --call');
const PERL_ARG_FLAGS = wordsSet('-I -M -m -x -e -E');
const AWK_COMMANDS = wordsSet('awk gawk mawk nawk');

interface PrefixSpec {
  readonly flagsWithArg: ReadonlySet<string>;
  readonly allowEnvAssignments?: boolean;
  readonly positionalArgsToSkip?: number;
  readonly queryFlags?: ReadonlySet<string>;
}

const EMPTY_SET: ReadonlySet<string> = new Set();
const UNPARSED_INDIRECT_ARG = makeWord('$xargs', [], { hasExpansion: true });

const COMMAND_PREFIX_SPECS: Readonly<Record<string, PrefixSpec>> = {
  sudo: {
    flagsWithArg: wordsSet(
      '-u --user -g --group -C --close-from -D --chdir -h --host -p --prompt -r --role -t --type -T --command-timeout -U --other-user',
    ),
  },
  env: {
    flagsWithArg: wordsSet('-u --unset -C --chdir -a --argv0'),
    allowEnvAssignments: true,
  },
  command: { flagsWithArg: EMPTY_SET, queryFlags: wordsSet('-v -V') },
  builtin: { flagsWithArg: EMPTY_SET },
  nohup: { flagsWithArg: EMPTY_SET },
  time: { flagsWithArg: wordsSet('-f --format -o --output') },
  nice: { flagsWithArg: wordsSet('-n --adjustment') },
  timeout: {
    flagsWithArg: wordsSet('-k --kill-after -s --signal'),
    positionalArgsToSkip: 1,
  },
};

function baseCommandName(cmd: string): string {
  const slashIdx = Math.max(cmd.lastIndexOf('/'), cmd.lastIndexOf('\\'));
  return slashIdx === -1 ? cmd : cmd.slice(slashIdx + 1);
}

const isEnvAssignment = (word: ShellWord): boolean =>
  !word.wasQuoted && /^[A-Za-z_][A-Za-z0-9_]*\+?=/u.test(word.value);

function expandTargetPath(
  rawValue: string,
  startsWithUnquotedTilde: boolean,
): { readonly ok: boolean; readonly value: string } {
  // Checked before any path function: node normalizes a long path in square time.
  if (rawValue.length > MAX_PATH_LENGTH) return { ok: false, value: rawValue };
  let value = rawValue;
  if (startsWithUnquotedTilde && value.startsWith('~')) {
    if (value === '~') {
      value = os.homedir();
    } else if (value[1] === '/' || value[1] === '\\') {
      const rest = value.slice(2);
      value = rest.length === 0 ? os.homedir() : path.join(os.homedir(), rest);
    } else {
      return { ok: false, value: rawValue };
    }
  }
  return { ok: true, value: normalizeGitBashPath(value) };
}

function addTargetWord(
  word: ShellWord | null,
  lines: number | { readonly linesOfFile: string },
  ctx: ClassifyContext,
): void {
  if (!word) {
    ctx.hasUncounted = true;
    return;
  }
  if (word.isProcessSub) return;
  if (!word.hasUnquotedGlob && isNullDevice(word.value)) return;
  if (word.hasExpansion || word.hasUnquotedGlob || word.value.length === 0) {
    ctx.hasUncounted = true;
    return;
  }
  const expanded = expandTargetPath(word.value, word.startsWithUnquotedTilde);
  if (!expanded.ok || (!path.isAbsolute(expanded.value) && ctx.cwdUnparsed)) {
    ctx.hasUncounted = true;
    return;
  }
  ctx.writes.push({ target: expanded.value, cwd: ctx.cwd, lines });
}

function skipLeadingOptions(
  args: readonly ShellWord[],
  flagsWithArg: ReadonlySet<string>,
  start = 0,
): number {
  let i = start;
  while (i < args.length) {
    const v = args[i].value;
    if (v === '--') return i + 1;
    if (flagsWithArg.has(v)) {
      i += 2;
      continue;
    }
    if (v.startsWith('-') && v.length > 1) {
      i++;
      continue;
    }
    break;
  }
  return i;
}

function collectPositional(
  args: readonly ShellWord[],
  flagsWithArg: ReadonlySet<string>,
  onFlag?: (flag: string, idx: number) => boolean | void,
  stopAtPositional?: () => boolean,
): ShellWord[] {
  const positional: ShellWord[] = [];
  let afterDash = false;
  for (let i = 0; i < args.length; i++) {
    const v = args[i].value;
    if (!afterDash && v === '--') {
      afterDash = true;
      continue;
    }
    if (!afterDash && v.startsWith('-') && v.length > 1) {
      const skipNext = onFlag?.(v, i) === true;
      if (skipNext || flagsWithArg.has(v)) i++;
      continue;
    }
    positional.push(args[i]);
    if (stopAtPositional?.()) afterDash = true;
  }
  return positional;
}

function stripCommandPrefixes(words: readonly ShellWord[]): number {
  let i = 0;
  while (i < words.length) {
    const word = words[i];
    if (
      isEnvAssignment(word) ||
      (!word.wasQuoted && SHELL_FLOW_KEYWORDS.has(word.value))
    ) {
      i++;
      continue;
    }
    const spec =
      COMMAND_PREFIX_SPECS[stripExe(baseCommandName(word.value).toLowerCase())];
    if (!spec) break;
    i++;
    while (i < words.length) {
      const arg = words[i].value;
      if (arg === '--') {
        i++;
        break;
      }
      if (spec.queryFlags?.has(arg)) return words.length;
      if (spec.flagsWithArg.has(arg)) {
        i += 2;
        continue;
      }
      if (
        (arg.startsWith('-') && arg.length > 1) ||
        (spec.allowEnvAssignments && isEnvAssignment(words[i]))
      ) {
        i++;
        continue;
      }
      break;
    }
    if (spec.positionalArgsToSkip && i < words.length) {
      i += spec.positionalArgsToSkip;
    }
  }
  return i;
}

/** Charged, because each resolve reads the whole folder again. Null when the budget is exhausted. */
function resolveInCwd(value: string, ctx: ClassifyContext): string | null {
  const length = path.isAbsolute(value)
    ? value.length
    : ctx.cwd.length + value.length;
  return chargeWork(ctx.budget, length) ? path.resolve(ctx.cwd, value) : null;
}

function handleCd(args: readonly ShellWord[], ctx: ClassifyContext): void {
  const targetArg = collectPositional(args, EMPTY_SET)[0] ?? null;
  if (
    !targetArg ||
    targetArg.hasExpansion ||
    targetArg.hasUnquotedGlob ||
    targetArg.value === '-' ||
    targetArg.value.length === 0
  ) {
    ctx.cwdUnparsed = true;
    return;
  }
  const expanded = expandTargetPath(
    targetArg.value,
    targetArg.startsWithUnquotedTilde,
  );
  if (!expanded.ok) {
    ctx.cwdUnparsed = true;
    return;
  }
  const isAbsolute = path.isAbsolute(expanded.value);
  if (!isAbsolute && ctx.cwdUnparsed) return;
  const next = isAbsolute
    ? path.normalize(expanded.value)
    : resolveInCwd(expanded.value, ctx);
  if (next === null) return;
  ctx.cwdUnparsed = next.length > MAX_PATH_LENGTH;
  if (!ctx.cwdUnparsed) ctx.cwd = next;
}

function inspectGit(
  args: readonly ShellWord[],
  ctx: ClassifyContext,
): { readonly isCommit: boolean } {
  const idx = skipLeadingOptions(args, GIT_FLAGS_WITH_ARG);
  const sub = args[idx]?.value;
  if (!sub) return { isCommit: false };
  if (sub === 'commit') {
    let isDryRun = false;
    collectPositional(
      args.slice(idx + 1),
      GIT_COMMIT_FLAGS_WITH_ARG,
      (flag) => {
        // `--short`, `--porcelain` and `--long` imply `--dry-run`.
        if (GIT_COMMIT_PREVIEW_FLAGS.has(flag.split('=')[0])) isDryRun = true;
      },
    );
    return { isCommit: !isDryRun };
  }
  if (sub === 'apply' || sub === 'am') {
    ctx.hasUncounted = true;
    return { isCommit: false };
  }
  if (
    CONFLICT_SUBCOMMANDS.has(sub) &&
    args
      .slice(idx + 1)
      .some((a) => a.value === '--continue' || a.value === '--abort')
  ) {
    ctx.finishesConflict = true;
  }
  return { isCommit: false };
}

function handleFormatter(
  cmdLower: string,
  args: readonly ShellWord[],
  ctx: ClassifyContext,
): boolean {
  let tool = cmdLower;
  let toolArgs = args;
  if (FORMATTER_RUNNERS.has(cmdLower)) {
    const start =
      (cmdLower === 'pnpm' || cmdLower === 'yarn') &&
      (args[0]?.value === 'exec' || args[0]?.value === 'dlx')
        ? 1
        : 0;
    const i = skipLeadingOptions(args, FORMATTER_RUNNER_ARG_FLAGS, start);
    if (i >= args.length) return false;
    tool = baseCommandName(args[i].value).toLowerCase();
    toolArgs = args.slice(i + 1);
  }
  if (
    (tool === 'prettier' &&
      toolArgs.some((a) => a.value === '--write' || a.value === '-w')) ||
    (tool === 'eslint' && toolArgs.some((a) => a.value === '--fix'))
  ) {
    ctx.hasFormatter = true;
    return true;
  }
  return false;
}

function parseSedInvocation(args: readonly ShellWord[]): {
  readonly inPlace: boolean;
  readonly files: readonly ShellWord[];
} {
  let inPlace = false;
  let bareShortI = false;
  let hasExplicitScript = false;
  const positional = collectPositional(args, SED_ARG_FLAGS, (v) => {
    if (
      SED_ARG_FLAGS.has(v) ||
      v.startsWith('--expression=') ||
      v.startsWith('--file=') ||
      v.startsWith('-e') ||
      v.startsWith('-f')
    ) {
      hasExplicitScript = true;
    } else if (v === '--in-place' || v.startsWith('--in-place=')) {
      inPlace = true;
    } else if (!v.startsWith('--') && v.includes('i')) {
      inPlace = true;
      if (v === '-i') bareShortI = true;
    }
  });
  if (!inPlace) return { inPlace: false, files: [] };
  // BSD `sed -i '' 's/a/b/' file` places an empty backup suffix before the script.
  const fileStart = hasExplicitScript
    ? 0
    : bareShortI && positional[0]?.wasQuoted && positional[0].value === ''
      ? 2
      : 1;
  return { inPlace: true, files: positional.slice(fileStart) };
}

function handleCopyOrMove(
  cmdLower: string,
  args: readonly ShellWord[],
  ctx: ClassifyContext,
): void {
  const isInstall = cmdLower === 'install';
  const isMv = cmdLower === 'mv';
  let targetDir: ShellWord | null = null;
  let isDirOnly = false;
  const positional = collectPositional(
    args,
    isInstall ? INSTALL_ARG_FLAGS : CP_ARG_FLAGS,
    (v, i) => {
      if (isInstall && (v === '-d' || v === '--directory')) isDirOnly = true;
      else if (v === '-t' || v === '--target-directory')
        targetDir = args[i + 1] ?? null;
      else if (v.startsWith('--target-directory='))
        targetDir = makeWord(v.slice('--target-directory='.length));
    },
  );
  if (isInstall && isDirOnly) return;

  const linesForSource = (
    src: ShellWord,
  ): number | { readonly linesOfFile: string } => {
    if (isMv) return 1;
    if (
      !src.hasExpansion &&
      !src.hasUnquotedGlob &&
      !src.isProcessSub &&
      src.value.length > 0
    ) {
      const expanded = expandTargetPath(src.value, src.startsWithUnquotedTilde);
      if (
        expanded.ok &&
        (path.isAbsolute(expanded.value) || !ctx.cwdUnparsed)
      ) {
        const linesOfFile = resolveInCwd(expanded.value, ctx);
        if (linesOfFile !== null) return { linesOfFile };
      }
    }
    return UNKNOWN_CONTENT_LINES;
  };

  const addJoinedDest = (dir: ShellWord, src: ShellWord): void => {
    if (
      dir.hasExpansion ||
      dir.hasUnquotedGlob ||
      src.hasExpansion ||
      src.hasUnquotedGlob
    ) {
      ctx.hasUncounted = true;
      return;
    }
    // Charged, because each source joins the whole folder again.
    if (!chargeWork(ctx.budget, dir.value.length + src.value.length)) return;
    const expandedDir = expandTargetPath(
      dir.value,
      dir.startsWithUnquotedTilde,
    );
    if (!expandedDir.ok) {
      ctx.hasUncounted = true;
      return;
    }
    addTargetWord(
      makeWord(path.join(expandedDir.value, path.basename(src.value))),
      linesForSource(src),
      ctx,
    );
  };

  if (targetDir) {
    for (const src of positional) addJoinedDest(targetDir, src);
    return;
  }
  if (positional.length < 2) return;
  const dest = positional[positional.length - 1];
  if (positional.length === 2) {
    addTargetWord(dest, linesForSource(positional[0]), ctx);
    return;
  }
  for (let j = 0; j < positional.length - 1; j++)
    addJoinedDest(dest, positional[j]);
}

function handlePowerShellWrite(
  args: readonly ShellWord[],
  lines: number,
  ctx: ClassifyContext,
): void {
  let targetWord: ShellWord | null = null;
  let firstPositional: ShellWord | null = null;
  for (let i = 0; i < args.length; i++) {
    const lower = args[i].value.toLowerCase();
    if (
      lower === '-path' ||
      lower === '-literalpath' ||
      lower === '-filepath'
    ) {
      targetWord = args[i + 1] ?? null;
      break;
    }
    if (PS_ARG_FLAGS.has(lower)) {
      i++;
      continue;
    }
    if (!lower.startsWith('-') && !firstPositional) firstPositional = args[i];
  }
  addTargetWord(targetWord ?? firstPositional, lines, ctx);
}

function handlePerl(
  args: readonly ShellWord[],
  heredocs: readonly HeredocSpec[],
  ctx: ClassifyContext,
): void {
  let inPlace = false;
  const scripts = extractHeredocScripts(heredocs);
  const positional = collectPositional(
    args,
    PERL_ARG_FLAGS,
    (v, i) => {
      if (
        v.startsWith('--') ||
        v.startsWith('-M') ||
        v.startsWith('-m') ||
        v.startsWith('-I')
      ) {
        return false;
      }
      if (v.includes('i')) inPlace = true;
      if (
        !v.startsWith('-i.') &&
        (v === '-e' || v === '-E' || v.endsWith('e') || v.endsWith('E')) &&
        args[i + 1]
      ) {
        scripts.push({ code: args[i + 1].value, lines: UNKNOWN_CONTENT_LINES });
        return true;
      }
      return false;
    },
    () => scripts.length === 0,
  );
  if (inPlace) {
    const start = scripts.length > 0 ? 0 : 1;
    for (let j = start; j < positional.length; j++) {
      addTargetWord(positional[j], UNKNOWN_CONTENT_LINES, ctx);
    }
  }
  for (const s of scripts) analyzeInterpreterScript(s.code, s.lines, ctx);
}

function handleInterpreter(
  cmdLower: string,
  args: readonly ShellWord[],
  heredocs: readonly HeredocSpec[],
  ctx: ClassifyContext,
): void {
  const flag = isPythonCommand(cmdLower) ? '-c' : '-e';
  const scripts = extractHeredocScripts(heredocs);
  for (let i = 0; i < args.length; i++) {
    const v = args[i].value;
    if (v === '--') break;
    if ((v === flag || (flag === '-e' && v === '--eval')) && args[i + 1]) {
      scripts.push({ code: args[i + 1].value, lines: UNKNOWN_CONTENT_LINES });
      i++;
    }
  }
  for (const s of scripts) analyzeInterpreterScript(s.code, s.lines, ctx);
}

function createSubContext(
  ctx: ClassifyContext,
  depth: number,
): ClassifyContext {
  return {
    cwd: ctx.cwd,
    cwdUnparsed: ctx.cwdUnparsed,
    depth,
    budget: ctx.budget,
    writes: ctx.writes,
    hasUncounted: false,
    hasFormatter: false,
    finishesConflict: false,
    sawCommit: false,
    commit: 'none',
  };
}

function mergeSubContext(subCtx: ClassifyContext, ctx: ClassifyContext): void {
  if (subCtx.hasUncounted) ctx.hasUncounted = true;
  if (subCtx.hasFormatter) ctx.hasFormatter = true;
  if (subCtx.finishesConflict) ctx.finishesConflict = true;
  if (subCtx.sawCommit) ctx.sawCommit = true;
  if (subCtx.commit !== 'none' && ctx.commit === 'none') ctx.commit = 'masked';
}

function processSubSegments(
  subSegs: readonly SegmentNode[],
  ctx: ClassifyContext,
): void {
  if (subSegs.length === 0 || ctx.budget.exhausted) return;
  const subCtx = createSubContext(ctx, ctx.depth);
  classifySegments(subSegs, subCtx, false);
  mergeSubContext(subCtx, ctx);
}

function runNestedPosixScript(
  code: string,
  hasExpansion: boolean,
  ctx: ClassifyContext,
): void {
  if (ctx.depth >= MAX_SHELL_DEPTH || hasExpansion || ctx.budget.exhausted) {
    ctx.hasUncounted = true;
    return;
  }
  const parsed = parseShell(code, 'posix', ctx.budget);
  if (!parsed.ok) {
    ctx.hasUncounted = true;
    if (ctx.budget.exhausted && segmentTreeHasCommit(parsed.segments)) {
      ctx.sawCommit = true;
    }
    return;
  }
  const subCtx = createSubContext(ctx, ctx.depth + 1);
  classifySegments(parsed.segments, subCtx, false);
  mergeSubContext(subCtx, ctx);
}

function handleShellInvocation(
  args: readonly ShellWord[],
  heredocs: readonly HeredocSpec[],
  pipedHeredocs: readonly HeredocSpec[],
  ctx: ClassifyContext,
): void {
  let hasC = false;
  let hasS = false;
  let afterDash = false;
  let scriptWord: ShellWord | null = null;
  for (let i = 0; i < args.length; i++) {
    const v = args[i].value;
    if (!afterDash && v === '--') {
      afterDash = true;
      continue;
    }
    if (
      !afterDash &&
      (v.startsWith('-') || v.startsWith('+')) &&
      v.length > 1
    ) {
      if (v === '-o' || v === '+o' || v === '--rcfile' || v === '--init-file') {
        i++;
        continue;
      }
      if (v.startsWith('-') && !v.startsWith('--')) {
        if (v.includes('c')) hasC = true;
        if (v.includes('s')) hasS = true;
      }
      continue;
    }
    scriptWord = args[i];
    break;
  }
  if (hasC) {
    if (scriptWord) {
      runNestedPosixScript(scriptWord.value, scriptWord.hasExpansion, ctx);
    }
    return;
  }
  if (!scriptWord || hasS) {
    const stdinHeredocs = heredocs.length > 0 ? heredocs : pipedHeredocs;
    for (const s of extractHeredocScripts(stdinHeredocs)) {
      runNestedPosixScript(s.code, false, ctx);
    }
  }
}

function isNullCurlTarget(word: ShellWord | undefined): boolean {
  return (
    word !== undefined &&
    !word.hasExpansion &&
    !word.hasUnquotedGlob &&
    isNullDevice(word.value)
  );
}

function handleCurlOrWgetOrRsyncOrAwk(
  cmdLower: string,
  args: readonly ShellWord[],
  ctx: ClassifyContext,
): void {
  if (cmdLower === 'curl') {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a.value === '--') break;
      if (a.value === '-o' || a.value === '--output') {
        if (isNullCurlTarget(args[i + 1])) {
          i++;
          continue;
        }
        ctx.hasUncounted = true;
        return;
      }
      if (a.value.startsWith('--output=')) {
        const val = a.value.slice('--output='.length);
        if (!a.hasExpansion && !a.hasUnquotedGlob && isNullDevice(val)) {
          continue;
        }
        ctx.hasUncounted = true;
        return;
      }
      if (
        a.value === '-O' ||
        a.value === '--remote-name' ||
        a.value === '--remote-name-all' ||
        (a.value.startsWith('-') &&
          !a.value.startsWith('--') &&
          (a.value.includes('o') || a.value.includes('O')))
      ) {
        ctx.hasUncounted = true;
        return;
      }
    }
    return;
  }
  if (cmdLower === 'wget') {
    let toStdout = false;
    for (let i = 0; i < args.length; i++) {
      const v = args[i].value;
      if (
        v === '--spider' ||
        v === '--output-document=-' ||
        (v.startsWith('-') && !v.startsWith('--') && v.endsWith('O-'))
      ) {
        return;
      }
      if (
        (v === '-O' ||
          v === '--output-document' ||
          (v.startsWith('-') && !v.startsWith('--') && v.endsWith('O'))) &&
        args[i + 1]?.value === '-'
      ) {
        toStdout = true;
      }
    }
    if (!toStdout) ctx.hasUncounted = true;
    return;
  }
  if (cmdLower === 'rsync') {
    const isDry = args.some(
      (a) =>
        a.value === '-n' ||
        a.value === '--dry-run' ||
        a.value === '--list-only',
    );
    if (!isDry) ctx.hasUncounted = true;
    return;
  }
  if (AWK_COMMANDS.has(cmdLower)) {
    for (const a of args) {
      if (a.value === '--') break;
      if (
        a.value === '-i' ||
        a.value.startsWith('-i') ||
        a.value === '--in-place'
      ) {
        ctx.hasUncounted = true;
        return;
      }
    }
  }
}

function classifyIndirectCommand(
  subWords: readonly ShellWord[],
  ctx: ClassifyContext,
  appendUnparsedArg: boolean,
): void {
  if (ctx.depth >= MAX_SHELL_DEPTH || ctx.budget.exhausted) {
    ctx.hasUncounted = true;
    return;
  }
  const words = appendUnparsedArg
    ? [...subWords, UNPARSED_INDIRECT_ARG]
    : subWords;
  const tempCtx: ClassifyContext = {
    ...createSubContext(ctx, ctx.depth + 1),
    writes: [],
  };
  const isCommit = classifyCommand(
    words,
    [],
    [],
    UNKNOWN_CONTENT_LINES,
    tempCtx,
  );
  if (isCommit) {
    ctx.sawCommit = true;
    if (ctx.commit === 'none') ctx.commit = 'masked';
  }
  if (tempCtx.sawCommit) ctx.sawCommit = true;
  if (tempCtx.hasFormatter) ctx.hasFormatter = true;
  if (tempCtx.finishesConflict) ctx.finishesConflict = true;
  if (tempCtx.writes.length > 0 || tempCtx.hasUncounted) {
    ctx.hasUncounted = true;
  }
}

function handleFind(args: readonly ShellWord[], ctx: ClassifyContext): void {
  for (let i = 0; i < args.length; i++) {
    if (!chargeWork(ctx.budget)) return;
    if (!FIND_EXEC_FLAGS.has(args[i].value)) continue;
    let j = i + 1;
    while (j < args.length && args[j].value !== ';' && args[j].value !== '+')
      j++;
    const subWords = args.slice(i + 1, j);
    if (subWords.length > 0) classifyIndirectCommand(subWords, ctx, false);
    if (ctx.budget.exhausted) return;
    i = j;
  }
}

function segmentTreeHasCommit(segments: readonly SegmentNode[]): boolean {
  const stack: SegmentNode[] = [...segments];
  while (stack.length > 0) {
    const seg = stack.pop();
    if (!seg) continue;
    const cmdIdx = stripCommandPrefixes(seg.words);
    if (cmdIdx < seg.words.length) {
      const cmdLower = stripExe(
        baseCommandName(seg.words[cmdIdx].value).toLowerCase(),
      );
      if (cmdLower === 'git') {
        const args = seg.words.slice(cmdIdx + 1);
        const subIdx = skipLeadingOptions(args, GIT_FLAGS_WITH_ARG);
        if (args[subIdx]?.value === 'commit') return true;
      }
    }
    for (const sub of seg.subshells) stack.push(...sub);
    for (const w of seg.words) stack.push(...w.subCommands);
    for (const r of seg.redirects) {
      if (r.target) stack.push(...r.target.subCommands);
    }
  }
  return false;
}

function classifyCommand(
  words: readonly ShellWord[],
  heredocs: readonly HeredocSpec[],
  pipedHeredocs: readonly HeredocSpec[],
  contentLines: number,
  ctx: ClassifyContext,
): boolean {
  if (!chargeWork(ctx.budget, Math.max(1, words.length))) return false;
  const cmdIdx = stripCommandPrefixes(words);
  if (cmdIdx >= words.length) return false;

  const args = words.slice(cmdIdx + 1);
  const cmdName = baseCommandName(words[cmdIdx].value);
  const cmdLower = stripExe(cmdName.toLowerCase());

  if (cmdLower === 'cd') handleCd(args, ctx);
  else if (cmdLower === 'git') {
    const res = inspectGit(args, ctx);
    if (res.isCommit) ctx.sawCommit = true;
    return res.isCommit;
  } else if (cmdLower === 'patch') ctx.hasUncounted = true;
  else if (handleFormatter(cmdLower, args, ctx)) return false;
  else if (SHELL_COMMANDS.has(cmdLower))
    handleShellInvocation(args, heredocs, pipedHeredocs, ctx);
  else if (cmdLower === 'eval') {
    if (args.length > 0) {
      runNestedPosixScript(
        args.map((a) => a.value).join(' '),
        args.some((a) => a.hasExpansion),
        ctx,
      );
    }
  } else if (cmdLower === 'xargs') {
    const idx = skipLeadingOptions(args, XARGS_FLAGS_WITH_ARG);
    if (idx < args.length) classifyIndirectCommand(args.slice(idx), ctx, true);
  } else if (cmdLower === 'find') handleFind(args, ctx);
  else if (cmdLower === 'tee') {
    for (const target of collectPositional(args, EMPTY_SET)) {
      if (target.value !== '-') addTargetWord(target, contentLines, ctx);
    }
  } else if (cmdLower === 'sed') {
    for (const target of parseSedInvocation(args).files)
      addTargetWord(target, 1, ctx);
  } else if (cmdLower === 'perl') handlePerl(args, heredocs, ctx);
  else if (cmdLower === 'cp' || cmdLower === 'mv' || cmdLower === 'install')
    handleCopyOrMove(cmdLower, args, ctx);
  else if (cmdLower === 'touch') {
    for (const target of collectPositional(args, TOUCH_ARG_FLAGS))
      addTargetWord(target, 1, ctx);
  } else if (cmdLower === 'truncate') {
    for (const target of collectPositional(args, TRUNCATE_ARG_FLAGS))
      addTargetWord(target, UNKNOWN_CONTENT_LINES, ctx);
  } else if (cmdLower === 'dd') {
    for (const arg of args) {
      if (arg.value.startsWith('of=')) {
        addTargetWord({ ...arg, value: arg.value.slice(3) }, contentLines, ctx);
      }
    }
  } else if (
    cmdLower === 'set-content' ||
    cmdLower === 'add-content' ||
    cmdLower === 'out-file'
  ) {
    handlePowerShellWrite(args, contentLines, ctx);
  } else if (
    cmdLower === 'curl' ||
    cmdLower === 'wget' ||
    cmdLower === 'rsync' ||
    AWK_COMMANDS.has(cmdLower)
  ) {
    handleCurlOrWgetOrRsyncOrAwk(cmdLower, args, ctx);
  } else if (
    isPythonCommand(cmdLower) ||
    isNodeLikeCommand(cmdLower) ||
    cmdLower === 'ruby'
  ) {
    handleInterpreter(cmdLower, args, heredocs, ctx);
  }
  return false;
}

function resolveCommitStatus(
  segments: readonly SegmentNode[],
  commitIndexes: readonly number[],
  allowPlainCommit: boolean,
  ctx: ClassifyContext,
): void {
  if (commitIndexes.length === 0) return;
  if (!allowPlainCommit) {
    if (ctx.commit === 'none') ctx.commit = 'masked';
    return;
  }
  const n = segments.length;
  const hasOrBefore = new Array<boolean>(n);
  let seenOr = false;
  for (let i = 0; i < n; i++) {
    hasOrBefore[i] = seenOr;
    const conn = segments[i].connectorAfter;
    if (conn === '||') seenOr = true;
    else if (conn !== '&&') seenOr = false;
  }
  const tailOk = new Array<boolean>(n);
  const lastConn = segments[n - 1].connectorAfter;
  tailOk[n - 1] = lastConn !== '&' && lastConn !== '|' && lastConn !== '|&';
  for (let i = n - 2; i >= 0; i--) {
    tailOk[i] = segments[i].connectorAfter === '&&' && tailOk[i + 1];
  }

  for (const commitIdx of commitIndexes) {
    const seg = segments[commitIdx];
    const prevConn =
      commitIdx > 0 ? segments[commitIdx - 1].connectorAfter : null;
    const unmasked =
      !seg.negated &&
      prevConn !== '|' &&
      prevConn !== '|&' &&
      !hasOrBefore[commitIdx] &&
      tailOk[commitIdx];
    if (unmasked) {
      ctx.commit = 'plain';
      break;
    }
    if (ctx.commit === 'none') ctx.commit = 'masked';
  }
}

function classifySegments(
  segments: readonly SegmentNode[],
  ctx: ClassifyContext,
  allowPlainCommit: boolean,
): void {
  const commitIndexes: number[] = [];
  let pipedHeredocLines: number | null = null;
  let pipedHeredocs: readonly HeredocSpec[] = [];

  for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    if (!chargeWork(ctx.budget)) return;
    const seg = segments[segIdx];
    for (const sub of seg.subshells) {
      processSubSegments(sub, ctx);
      if (ctx.budget.exhausted) return;
    }
    for (const w of seg.words) {
      if (w.subCommands.length > 0) {
        processSubSegments(w.subCommands, ctx);
        if (ctx.budget.exhausted) return;
      }
    }
    for (const r of seg.redirects) {
      if (r.target && r.target.subCommands.length > 0) {
        processSubSegments(r.target.subCommands, ctx);
        if (ctx.budget.exhausted) return;
      }
    }

    const ownHeredocLines =
      seg.heredocs.length > 0
        ? seg.heredocs.reduce((sum, h) => sum + (h.bodyLines?.length ?? 0), 0)
        : null;
    const effectiveHeredocLines: number | null =
      ownHeredocLines ?? pipedHeredocLines;
    const contentLines = effectiveHeredocLines ?? UNKNOWN_CONTENT_LINES;

    for (const redir of seg.redirects) {
      if (redir.isOutputWrite) addTargetWord(redir.target, contentLines, ctx);
    }

    if (
      classifyCommand(seg.words, seg.heredocs, pipedHeredocs, contentLines, ctx)
    ) {
      commitIndexes.push(segIdx);
    }
    if (ctx.budget.exhausted) return;

    const isPipe = seg.connectorAfter === '|' || seg.connectorAfter === '|&';
    pipedHeredocLines = isPipe ? effectiveHeredocLines : null;
    pipedHeredocs = isPipe
      ? seg.heredocs.length > 0
        ? seg.heredocs
        : pipedHeredocs
      : [];
  }

  resolveCommitStatus(segments, commitIndexes, allowPlainCommit, ctx);
}

export function classifyShellCommand(
  command: string,
  cwd: string,
  shell: ShellFlavor = 'posix',
): ShellClassification {
  if (command.length > MAX_COMMAND_BYTES) {
    return {
      writes: [],
      uncounted: 'unparsed',
      finishesConflict: false,
      commit: 'none',
    };
  }
  const budget = createWorkBudget();
  const parsed = parseShell(command, shell, budget);
  if (!parsed.ok) {
    const sawCommit = budget.exhausted && segmentTreeHasCommit(parsed.segments);
    return {
      writes: [],
      uncounted: 'unparsed',
      finishesConflict: false,
      commit: sawCommit ? 'masked' : 'none',
    };
  }
  const ctx: ClassifyContext = {
    cwd,
    cwdUnparsed: false,
    depth: 0,
    budget,
    writes: [],
    hasUncounted: false,
    hasFormatter: false,
    finishesConflict: false,
    sawCommit: false,
    commit: 'none',
  };
  classifySegments(parsed.segments, ctx, true);

  if (budget.exhausted) {
    return {
      writes: [],
      uncounted: 'unparsed',
      finishesConflict: false,
      commit: ctx.sawCommit ? 'masked' : 'none',
    };
  }

  return {
    writes: ctx.writes,
    uncounted: ctx.hasUncounted
      ? 'unparsed'
      : ctx.hasFormatter
        ? 'formatter'
        : null,
    finishesConflict: ctx.finishesConflict,
    commit: ctx.commit,
  };
}
