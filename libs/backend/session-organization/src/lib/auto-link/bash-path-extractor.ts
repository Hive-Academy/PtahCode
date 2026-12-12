// These Git queries inspect a checkout without establishing session ownership.
const gitQueries = new Set([
  'log', 'show', 'diff', 'status', 'grep', 'rev-parse', 'ls-files', 'cat-file', 'blame',
]);

// Branch can also create, rename or delete refs. Only recognize listing forms.
const branchListFlags = new Set([
  '--list', '-l', '--show-current', '--all', '--remotes', '--verbose', '--no-color',
]);

// Plain inspection utilities after cd are also weak evidence.
const shellQueries = new Set([
  'ls', 'cat', 'head', 'tail', 'pwd', 'echo', 'grep', 'rg', 'wc', 'stat', 'which',
]);

function parseCommand(args: string[], redirects: ReadonlySet<number>) {
  let index = 0;
  while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(args[index] ?? '')) index++;
  const command = args[index++];
  let directory: string | undefined;
  if (command === 'git') {
    while (index < args.length) {
      const option = args[index];
      if (option === '-C' || option === '-c') {
        if (option === '-C') directory ??= args[index + 1];
        index += 2;
      } else if (option === '--no-pager' || option === '-P' || option === '--paginate') {
        index++;
      } else break;
    }
  }
  return { args, command, directory, index, redirects };
}

// A redirect to another descriptor (`2>&1`) or to /dev/null writes no file.
const harmlessRedirect = /^\d*>>?(?:&\d+|\/dev\/null)$/;

// Any other unquoted redirect can write a file, so the command counts as work.
// A `>` inside quotes (a format string or a `=>` pattern) is plain text.
function writesFile(args: string[], redirects: ReadonlySet<number>): boolean {
  return [...redirects].some((i) => {
    const arg = args[i] ?? '';
    if (harmlessRedirect.test(arg)) return false;
    return !(/^\d*>>?$/.test(arg) && args[i + 1] === '/dev/null');
  });
}

function isReadOnly({ args, command, index, redirects }: ReturnType<typeof parseCommand>): boolean {
  if (writesFile(args, redirects)) return false;
  if (command !== 'git') return shellQueries.has(command ?? '');
  if (args[index] !== 'branch') return gitQueries.has(args[index] ?? '');
  const flags = args.slice(index + 1);
  const listing = flags.includes('--list') || flags.includes('-l');
  return flags.every((flag) =>
    branchListFlags.has(flag) || /^-[arv]+$/.test(flag) || (listing && !flag.startsWith('-')),
  );
}

/** Paths named by shell commands that can move or create a worktree. */
export function extractBashPaths(command: string): string[] {
  const segments: string[][] = [[]];
  const operators: string[] = [];
  // Per segment: indexes of the arguments that hold an unquoted `>`.
  const redirectArgs: Set<number>[] = [new Set()];
  let redirect = false;
  let word = '';
  let quote: "'" | '"' | null = null;
  let active = false;
  const pushWord = () => {
    if (active) {
      const segment = segments[segments.length - 1];
      if (redirect) redirectArgs[redirectArgs.length - 1]?.add(segment?.length ?? 0);
      segment?.push(word);
    }
    redirect = false;
    word = '';
    active = false;
  };
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (char === '\\' && quote !== "'" && /[\s'"\\;&|]/.test(command[i + 1] ?? '')) {
      word += command[++i];
      active = true;
    } else if (char === quote) {
      quote = null;
    } else if (quote !== null) {
      word += char;
      active = true;
    } else if (char === "'" || char === '"') {
      quote = char;
      active = true;
    } else if (/\s/.test(char) && char !== '\n') {
      pushWord();
    } else if (char === '&' && word.endsWith('>')) {
      // Keep descriptor redirects such as 2>&1 in the argument.
      word += char;
    } else if (char === '\n' || char === ';' || char === '|' || char === '&') {
      if ((char === '|' || char === '&') && command[i + 1] !== char && char === '&') return [];
      const operator = (char === '|' || char === '&') && command[i + 1] === char ? `${char}${char}` : char;
      if (operator.length === 2) i++;
      pushWord();
      operators.push(operator);
      segments.push([]);
      redirectArgs.push(new Set());
    } else {
      if (char === '>') redirect = true;
      word += char;
      active = true;
    }
  }
  if (quote !== null) return [];
  pushWord();
  // Scan backwards once so nested cd commands share the same lookahead.
  const commands = segments.map((args, i) => parseCommand(args, redirectArgs[i] ?? new Set()));
  const claims = new Set<number>();
  let hasWork = false;
  for (let i = commands.length - 1; i >= 0; i--) {
    if (operators[i] === '||' || operators[i] === '|') hasWork = false;
    const segment = commands[i];
    if (!segment?.args.length) continue;
    const { args } = segment;
    if (args[0] === 'cd' && args.length <= 2 && segment.redirects.size === 0) {
      if (hasWork) claims.add(i);
      // An absolute cd starts a new directory: later work does not belong to earlier ones.
      if (!args[1] || /^(?:[A-Za-z]:[\\/]|[\\/~])/.test(args[1])) hasWork = false;
    } else if (!isReadOnly(segment)) {
      hasWork = true;
      if (segment.directory) claims.add(i);
    }
  }
  const paths: string[] = [];
  let cwd = '';
  const resolve = (value: string) => {
    if (/^(?:[A-Za-z]:[\\/]|[\\/~])/.test(value)) return value;
    return cwd ? `${cwd}/${value}` : value;
  };
  for (const [index, { args, directory }] of commands.entries()) {
    // Relative path resolution still carries cwd only across &&.
    if (index > 0 && operators[index - 1] !== '&&') cwd = '';
    if (args[0] === 'cd' && args.length === 2 && args[1]) {
      cwd = resolve(args[1]);
      if (claims.has(index)) paths.push(cwd);
    } else if (directory && claims.has(index)) {
      paths.push(resolve(directory));
    } else if (args[0] === 'git' && args[1] === 'worktree' && args[2] === 'add') {
      let index = 3;
      while (args[index]?.startsWith('-')) {
        const option = args[index] ?? '';
        if (/^(?:-b|-B|--reason|--orphan)$/.test(option)) index += 2;
        else if (/^(?:-b|-B|--reason|--orphan)=/.test(option) || /^(?:--detach|-d|-f|--force|--lock|--no-checkout|--checkout|--quiet|-q|--track|--no-track|--guess-remote|--no-guess-remote)$/.test(option)) index++;
        else { index = args.length; break; }
      }
      if (args[index]) paths.push(resolve(args[index]));
    }
  }
  return paths;
}
