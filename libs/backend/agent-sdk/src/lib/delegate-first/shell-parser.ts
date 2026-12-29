export type ShellFlavor = 'posix' | 'powershell';
export type Connector = '&&' | '||' | ';' | '|' | '|&' | '&' | '\n' | null;

export const MAX_PARSE_DEPTH = 50;
export const MAX_COMMAND_BYTES = 1024 * 1024;
export const MAX_SCAN_WORK = 4 * MAX_COMMAND_BYTES;

export interface WorkBudget {
  remaining: number;
  exhausted: boolean;
}

export function createWorkBudget(limit = MAX_SCAN_WORK): WorkBudget {
  return { remaining: limit, exhausted: false };
}

export function chargeWork(budget: WorkBudget, units = 1): boolean {
  if (budget.exhausted) return false;
  budget.remaining -= units;
  if (budget.remaining <= 0) {
    budget.exhausted = true;
    return false;
  }
  return true;
}

export interface ShellWord {
  readonly value: string;
  readonly hasExpansion: boolean;
  readonly hasUnquotedGlob: boolean;
  readonly wasQuoted: boolean;
  readonly startsWithUnquotedTilde: boolean;
  readonly isProcessSub: boolean;
  readonly subCommands: readonly SegmentNode[];
}

export interface RedirectOp {
  readonly isOutputWrite: boolean;
  readonly target: ShellWord | null;
}

export interface HeredocSpec {
  readonly delimiter: string;
  readonly stripTabs: boolean;
  bodyLines: string[] | null;
}

export interface SegmentNode {
  readonly words: readonly ShellWord[];
  readonly redirects: readonly RedirectOp[];
  readonly heredocs: readonly HeredocSpec[];
  readonly subshells: readonly (readonly SegmentNode[])[];
  readonly connectorAfter: Connector;
  readonly negated: boolean;
}

export interface ParseResult {
  readonly ok: boolean;
  readonly segments: readonly SegmentNode[];
  readonly endIndex: number;
}

interface ScannerState {
  readonly input: string;
  readonly shell: ShellFlavor;
  depth: number;
  pos: number;
  readonly pendingHeredocs: HeredocSpec[];
  readonly budget: WorkBudget;
}

export const SHELL_FLOW_KEYWORDS: ReadonlySet<string> = new Set([
  'if',
  'elif',
  'while',
  'until',
  'then',
  'else',
  'do',
  '{',
]);

const isWordBoundary = (ch: string | undefined): boolean =>
  ch === undefined || ' \t\r&|;<>()\n'.includes(ch);

const isNameStart = (ch: string): boolean =>
  (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';

const isSpecialVarChar = (ch: string): boolean =>
  '@*#?-$!'.includes(ch) || (ch >= '0' && ch <= '9');

const escapeCharForShell = (shell: ShellFlavor): string =>
  shell === 'powershell' ? '`' : '\\';

function stripLeadingTabs(line: string): string {
  let idx = 0;
  while (idx < line.length && line[idx] === '\t') idx++;
  return line.slice(idx);
}

function consumeLineContinuation(
  input: string,
  pos: number,
  shell: ShellFlavor,
): number {
  if (input[pos] !== escapeCharForShell(shell)) return 0;
  if (input[pos + 1] === '\n') return 2;
  if (input[pos + 1] === '\r' && input[pos + 2] === '\n') return 3;
  return 0;
}

export function skipQuotedSegment(
  text: string,
  quotePos: number,
  singleQuoteEscapes: boolean,
  escapeChar = '\\',
  budget?: WorkBudget,
): number {
  const quote = text[quotePos];
  if (quote === "'" && !singleQuoteEscapes) {
    const end = text.indexOf("'", quotePos + 1);
    const scanned = (end === -1 ? text.length : end + 1) - quotePos;
    if (budget && !chargeWork(budget, scanned)) return -1;
    return end === -1 ? -1 : end + 1;
  }
  let i = quotePos + 1;
  while (i < text.length && text[i] !== quote) {
    if (budget && !chargeWork(budget)) return -1;
    i += text[i] === escapeChar ? 2 : 1;
  }
  return i >= text.length ? -1 : i + 1;
}

function skipBalanced(
  state: ScannerState,
  openCh: string,
  closeCh: string,
  initialDepth: number,
  subCommands: SegmentNode[],
): boolean {
  if (state.depth + 1 > MAX_PARSE_DEPTH) return false;
  state.depth++;
  try {
    const { input } = state;
    let depth = initialDepth;

    while (state.pos < input.length && depth > 0) {
      if (!chargeWork(state.budget)) return false;
      const status = consumeQuotedOrExpansion(state, null, subCommands);
      if (status === 'error') return false;
      if (status !== 'none') continue;

      const ch = input[state.pos];
      if (ch === openCh) {
        depth++;
      } else if (ch === closeCh) {
        if (
          initialDepth === 2 &&
          depth === 2 &&
          input[state.pos + 1] !== closeCh
        ) {
          return false;
        }
        depth--;
      }
      state.pos++;
    }
    return depth === 0;
  } finally {
    state.depth--;
  }
}

function consumePendingHeredocs(
  state: ScannerState,
  stopOnCloseParen: boolean,
): boolean {
  const { input, pendingHeredocs } = state;
  for (let idx = 0; idx < pendingHeredocs.length; idx++) {
    const spec = pendingHeredocs[idx];
    const lines: string[] = [];
    let closed = false;

    while (state.pos < input.length) {
      const lineStart = state.pos;
      const nlIdx = input.indexOf('\n', lineStart);
      const rawEnd = nlIdx === -1 ? input.length : nlIdx;
      const nextPos = nlIdx === -1 ? input.length : nlIdx + 1;
      if (!chargeWork(state.budget, Math.max(1, nextPos - lineStart))) {
        pendingHeredocs.length = 0;
        return false;
      }
      const rawLine =
        rawEnd > lineStart && input[rawEnd - 1] === '\r'
          ? input.slice(lineStart, rawEnd - 1)
          : input.slice(lineStart, rawEnd);
      const checkLine = spec.stripTabs ? stripLeadingTabs(rawLine) : rawLine;

      if (checkLine === spec.delimiter) {
        state.pos = nextPos;
        spec.bodyLines = lines;
        closed = true;
        break;
      }
      // Support `EOF)` closing a heredoc inside `$(...)` without a trailing newline before `)`.
      if (
        stopOnCloseParen &&
        checkLine.startsWith(spec.delimiter) &&
        checkLine[spec.delimiter.length] === ')'
      ) {
        const leadingTabs = rawLine.length - checkLine.length;
        state.pos = lineStart + leadingTabs + spec.delimiter.length;
        spec.bodyLines = lines;
        closed = true;
        break;
      }
      lines.push(rawLine);
      state.pos = nextPos;
    }
    if (!closed) {
      pendingHeredocs.length = 0;
      return false;
    }
  }
  pendingHeredocs.length = 0;
  return true;
}

function skipHorizontalSpaces(state: ScannerState): boolean {
  const { input, shell } = state;
  while (state.pos < input.length) {
    const ch = input[state.pos];
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      if (!chargeWork(state.budget)) return false;
      state.pos++;
    } else {
      const cont = consumeLineContinuation(input, state.pos, shell);
      if (cont === 0) break;
      if (!chargeWork(state.budget, cont)) return false;
      state.pos += cont;
    }
  }
  return true;
}

function readBacktickSub(
  input: string,
  startAfterTick: number,
  subCommands: SegmentNode[],
  depth: number,
  budget: WorkBudget,
): number {
  if (depth + 1 > MAX_PARSE_DEPTH) return -1;
  const parts: string[] = [];
  let i = startAfterTick;
  while (i < input.length) {
    if (!chargeWork(budget)) return -1;
    const ch = input[i];
    if (ch === '`') {
      const parsed = parseShellFrom(
        parts.join(''),
        0,
        false,
        'posix',
        depth + 1,
        budget,
      );
      if (!parsed.ok) return -1;
      for (const seg of parsed.segments) subCommands.push(seg);
      return i + 1;
    }
    const cont = consumeLineContinuation(input, i, 'posix');
    if (cont > 0) {
      i += cont;
      continue;
    }
    if (ch === '\\' && i + 1 < input.length && '$`\\'.includes(input[i + 1])) {
      parts.push(input[i + 1]);
      i += 2;
      continue;
    }
    parts.push(ch);
    i++;
  }
  return -1;
}

function readDollarInWord(
  state: ScannerState,
  parts: string[] | null,
  subCommands: SegmentNode[],
): { ok: boolean; expanded: boolean } {
  const { input } = state;
  const next = input[state.pos + 1];
  if (next === '(' && input[state.pos + 2] === '(') {
    const startPos = state.pos;
    state.pos += 3;
    if (!skipBalanced(state, '(', ')', 2, subCommands)) {
      return { ok: false, expanded: false };
    }
    parts?.push(input.slice(startPos, state.pos));
    return { ok: true, expanded: true };
  }
  if (next === '(') {
    const inner = parseShellFrom(
      input,
      state.pos + 2,
      true,
      state.shell,
      state.depth + 1,
      state.budget,
    );
    if (!inner.ok) return { ok: false, expanded: false };
    for (const seg of inner.segments) subCommands.push(seg);
    parts?.push(input.slice(state.pos, inner.endIndex));
    state.pos = inner.endIndex;
    return { ok: true, expanded: true };
  }
  if (next === '{') {
    const startPos = state.pos;
    state.pos += 2;
    if (!skipBalanced(state, '{', '}', 1, subCommands)) {
      return { ok: false, expanded: false };
    }
    parts?.push(input.slice(startPos, state.pos));
    return { ok: true, expanded: true };
  }
  if (next !== undefined && (isNameStart(next) || isSpecialVarChar(next))) {
    let end = state.pos + 2;
    if (isNameStart(next)) {
      while (
        end < input.length &&
        (isNameStart(input[end]) || (input[end] >= '0' && input[end] <= '9'))
      )
        end++;
    }
    if (!chargeWork(state.budget, end - state.pos)) {
      return { ok: false, expanded: false };
    }
    parts?.push(input.slice(state.pos, end));
    state.pos = end;
    return { ok: true, expanded: true };
  }
  parts?.push('$');
  state.pos++;
  return { ok: true, expanded: false };
}

function readDoubleQuotedPart(
  state: ScannerState,
  parts: string[] | null,
  subCommands: SegmentNode[],
): { ok: boolean; expanded: boolean } {
  const { input, shell } = state;
  const esc = escapeCharForShell(shell);
  let expanded = false;
  state.pos++;
  while (state.pos < input.length) {
    if (!chargeWork(state.budget)) return { ok: false, expanded };
    const ch = input[state.pos];
    if (ch === '"') {
      state.pos++;
      return { ok: true, expanded };
    }
    const cont = consumeLineContinuation(input, state.pos, shell);
    if (cont > 0) {
      state.pos += cont;
      continue;
    }
    if (ch === esc && state.pos + 1 < input.length) {
      const next = input[state.pos + 1];
      if (`"${esc}$`.includes(next) || (shell === 'posix' && next === '`')) {
        parts?.push(next);
      } else {
        parts?.push(ch, next);
      }
      state.pos += 2;
      continue;
    }
    if (ch === '$') {
      const res = readDollarInWord(state, parts, subCommands);
      if (!res.ok) return { ok: false, expanded };
      if (res.expanded) expanded = true;
      continue;
    }
    if (shell === 'posix' && ch === '`') {
      expanded = true;
      const nextPos = readBacktickSub(
        input,
        state.pos + 1,
        subCommands,
        state.depth,
        state.budget,
      );
      if (nextPos === -1) return { ok: false, expanded };
      parts?.push('`...`');
      state.pos = nextPos;
      continue;
    }
    parts?.push(ch);
    state.pos++;
  }
  return { ok: false, expanded };
}

function consumeQuotedOrExpansion(
  state: ScannerState,
  parts: string[] | null,
  subCommands: SegmentNode[],
): 'none' | 'error' | 'quoted' | 'expanded' | 'literal' {
  const { input, shell } = state;
  const ch = input[state.pos];
  if (ch === "'") {
    const closeIdx = input.indexOf("'", state.pos + 1);
    const scanned = (closeIdx === -1 ? input.length : closeIdx + 1) - state.pos;
    if (!chargeWork(state.budget, scanned) || closeIdx === -1) return 'error';
    parts?.push(input.slice(state.pos + 1, closeIdx));
    state.pos = closeIdx + 1;
    return 'quoted';
  }
  if (ch === '"') {
    const res = readDoubleQuotedPart(state, parts, subCommands);
    return !res.ok ? 'error' : res.expanded ? 'expanded' : 'quoted';
  }
  const cont = consumeLineContinuation(input, state.pos, shell);
  if (cont > 0) {
    state.pos += cont;
    return 'literal';
  }
  if (ch === escapeCharForShell(shell)) {
    if (state.pos + 1 >= input.length) return 'error';
    parts?.push(input[state.pos + 1]);
    state.pos += 2;
    return 'literal';
  }
  if (ch === '$') {
    const res = readDollarInWord(state, parts, subCommands);
    return !res.ok ? 'error' : res.expanded ? 'expanded' : 'literal';
  }
  if (shell === 'posix' && ch === '`') {
    const nextPos = readBacktickSub(
      input,
      state.pos + 1,
      subCommands,
      state.depth,
      state.budget,
    );
    if (nextPos === -1) return 'error';
    parts?.push('`...`');
    state.pos = nextPos;
    return 'expanded';
  }
  return 'none';
}

function readProcessSub(
  state: ScannerState,
  parts: string[] | null,
  subCommands: SegmentNode[],
): boolean {
  const startPos = state.pos;
  const inner = parseShellFrom(
    state.input,
    startPos + 2,
    true,
    state.shell,
    state.depth + 1,
    state.budget,
  );
  if (!inner.ok) return false;
  for (const seg of inner.segments) subCommands.push(seg);
  parts?.push(state.input.slice(startPos, inner.endIndex));
  state.pos = inner.endIndex;
  return true;
}

export function makeWord(
  value: string,
  subCommands: readonly SegmentNode[] = [],
  flags: {
    hasExpansion?: boolean;
    hasUnquotedGlob?: boolean;
    wasQuoted?: boolean;
    startsWithUnquotedTilde?: boolean;
    isProcessSub?: boolean;
  } = {},
): ShellWord {
  return {
    value,
    hasExpansion: flags.hasExpansion ?? false,
    hasUnquotedGlob: flags.hasUnquotedGlob ?? false,
    wasQuoted: flags.wasQuoted ?? false,
    startsWithUnquotedTilde: flags.startsWithUnquotedTilde ?? false,
    isProcessSub: flags.isProcessSub ?? false,
    subCommands,
  };
}

function readPowerShellHereString(
  state: ScannerState,
  parts: string[],
): {
  readonly matched: boolean;
  readonly ok: boolean;
  readonly hasExpansion: boolean;
} {
  const { input } = state;
  const quote = input[state.pos + 1];
  if (quote !== "'" && quote !== '"') {
    return { matched: false, ok: true, hasExpansion: false };
  }
  let bodyStart: number;
  if (input[state.pos + 2] === '\n') {
    bodyStart = state.pos + 3;
  } else if (input[state.pos + 2] === '\r' && input[state.pos + 3] === '\n') {
    bodyStart = state.pos + 4;
  } else {
    return { matched: false, ok: true, hasExpansion: false };
  }

  const closeMarker = `${quote}@`;
  let lineStart = bodyStart;
  while (lineStart <= input.length) {
    if (input.startsWith(closeMarker, lineStart)) {
      const textEnd =
        lineStart === bodyStart
          ? lineStart
          : input[lineStart - 2] === '\r'
            ? lineStart - 2
            : lineStart - 1;
      const body = input.slice(bodyStart, textEnd);
      if (!chargeWork(state.budget, lineStart + 2 - state.pos)) {
        return { matched: true, ok: false, hasExpansion: false };
      }
      parts.push(body);
      state.pos = lineStart + 2;
      return {
        matched: true,
        ok: true,
        hasExpansion: quote === '"' && body.includes('$'),
      };
    }
    if (lineStart >= input.length) break;
    const nlIdx = input.indexOf('\n', lineStart);
    if (nlIdx === -1) {
      chargeWork(state.budget, input.length - state.pos);
      return { matched: true, ok: false, hasExpansion: false };
    }
    lineStart = nlIdx + 1;
  }
  chargeWork(state.budget, input.length - state.pos);
  return { matched: true, ok: false, hasExpansion: false };
}

function readWord(
  state: ScannerState,
  stopOnCloseParen: boolean,
): { ok: boolean; word: ShellWord } {
  const { input } = state;
  const parts: string[] = [];
  const subCommands: SegmentNode[] = [];
  const startsWithUnquotedTilde =
    state.pos < input.length && input[state.pos] === '~';
  let hasExpansion = false;
  let hasUnquotedGlob = false;
  let wasQuoted = false;
  let isProcessSub = false;
  let sawOpenBracket = false;

  while (state.pos < input.length) {
    if (!chargeWork(state.budget)) return { ok: false, word: makeWord('') };
    const ch = input[state.pos];
    if (state.shell === 'powershell' && ch === '@') {
      const hs = readPowerShellHereString(state, parts);
      if (hs.matched) {
        if (!hs.ok) return { ok: false, word: makeWord('') };
        wasQuoted = true;
        if (hs.hasExpansion) hasExpansion = true;
        continue;
      }
    }
    if ((ch === '<' || ch === '>') && input[state.pos + 1] === '(') {
      if (!readProcessSub(state, parts, subCommands))
        return { ok: false, word: makeWord('') };
      isProcessSub = true;
      hasExpansion = true;
      continue;
    }
    if (
      state.shell === 'posix' &&
      !wasQuoted &&
      !hasExpansion &&
      !hasUnquotedGlob &&
      ch === '(' &&
      parts.length > 0 &&
      parts[parts.length - 1] === '=' &&
      /^[A-Za-z_][A-Za-z0-9_]*\+?=$/.test(parts.join(''))
    ) {
      const startParen = state.pos;
      state.pos++;
      if (!skipBalanced(state, '(', ')', 1, subCommands)) {
        return { ok: false, word: makeWord('') };
      }
      if (subCommands.length > 0) hasExpansion = true;
      parts.push(input.slice(startParen, state.pos));
      continue;
    }
    if ((stopOnCloseParen && ch === ')') || isWordBoundary(ch)) break;

    const status = consumeQuotedOrExpansion(state, parts, subCommands);
    if (status === 'error') return { ok: false, word: makeWord('') };
    if (status !== 'none') {
      if (ch === '"' || ch === "'") wasQuoted = true;
      if (status === 'expanded') hasExpansion = true;
      continue;
    }
    if (ch === '*' || ch === '?') hasUnquotedGlob = true;
    else if (ch === '[') sawOpenBracket = true;
    else if (ch === ']' && sawOpenBracket) hasUnquotedGlob = true;
    parts.push(ch);
    state.pos++;
  }

  return {
    ok: true,
    word: makeWord(parts.join(''), subCommands, {
      hasExpansion,
      hasUnquotedGlob,
      wasQuoted,
      startsWithUnquotedTilde,
      isProcessSub,
    }),
  };
}

function readNextWordChecked(
  state: ScannerState,
  stopOnCloseParen: boolean,
): ShellWord | null {
  if (!skipHorizontalSpaces(state)) return null;
  const ch = state.input[state.pos];
  const isProcSub =
    (ch === '<' || ch === '>') && state.input[state.pos + 1] === '(';
  if (!isProcSub && isWordBoundary(ch)) return null;
  const res = readWord(state, stopOnCloseParen);
  return res.ok ? res.word : null;
}

function skipBracketExpr(
  state: ScannerState,
  stopOnCloseParen: boolean,
  words: ShellWord[],
): boolean {
  const { input } = state;
  state.pos += 2;
  const subCommands: SegmentNode[] = [];
  let parenDepth = 0;
  let prevIsBoundary = true;

  while (state.pos < input.length) {
    if (!chargeWork(state.budget)) return false;
    const ch = input[state.pos];
    const status = consumeQuotedOrExpansion(state, null, subCommands);
    if (status === 'error') return false;
    if (status !== 'none') {
      prevIsBoundary = status === 'quoted' || status === 'expanded';
      continue;
    }
    if ((ch === '<' || ch === '>') && input[state.pos + 1] === '(') {
      if (!readProcessSub(state, null, subCommands)) return false;
      prevIsBoundary = true;
      continue;
    }
    if (ch === '(') {
      parenDepth++;
      state.pos++;
      prevIsBoundary = true;
      continue;
    }
    if (ch === ')') {
      if (parenDepth === 0) return false;
      parenDepth--;
      state.pos++;
      prevIsBoundary = true;
      continue;
    }
    if (
      parenDepth === 0 &&
      prevIsBoundary &&
      ch === ']' &&
      input[state.pos + 1] === ']' &&
      (isWordBoundary(input[state.pos + 2]) ||
        (stopOnCloseParen && input[state.pos + 2] === ')'))
    ) {
      state.pos += 2;
      words.push(makeWord('[[...]]', subCommands));
      return true;
    }
    prevIsBoundary = isWordBoundary(ch);
    state.pos++;
  }
  return false;
}

function readRedirectOrHeredoc(
  state: ScannerState,
  stopOnCloseParen: boolean,
  redirects: RedirectOp[],
  heredocs: HeredocSpec[],
): 'ok' | 'not-redirect' | 'error' {
  const { input } = state;
  const startPos = state.pos;

  if (input[startPos] === '&' && input[startPos + 1] === '>') {
    state.pos = input[startPos + 2] === '>' ? startPos + 3 : startPos + 2;
    const target = readNextWordChecked(state, stopOnCloseParen);
    if (!target) return 'error';
    redirects.push({ isOutputWrite: true, target });
    return 'ok';
  }

  let fdEnd = startPos;
  while (fdEnd < input.length && input[fdEnd] >= '0' && input[fdEnd] <= '9')
    fdEnd++;
  const hasFd =
    fdEnd > startPos &&
    fdEnd < input.length &&
    (input[fdEnd] === '>' || input[fdEnd] === '<');
  const fd = hasFd ? Number(input.slice(startPos, fdEnd)) : null;
  const opPos = hasFd ? fdEnd : startPos;
  const opChar = input[opPos];
  if (opChar !== '>' && opChar !== '<') return 'not-redirect';
  if (!hasFd && input[opPos + 1] === '(') return 'not-redirect';

  const next = input[opPos + 1];
  if (opChar === '<') {
    if (next === '<' && input[opPos + 2] === '<') {
      state.pos = opPos + 3;
      return readNextWordChecked(state, stopOnCloseParen) ? 'ok' : 'error';
    }
    if (next === '<') {
      const stripTabs = input[opPos + 2] === '-';
      state.pos = stripTabs ? opPos + 3 : opPos + 2;
      const delim = readNextWordChecked(state, stopOnCloseParen);
      if (!delim) return 'error';
      const spec: HeredocSpec = {
        delimiter: delim.value,
        stripTabs,
        bodyLines: null,
      };
      heredocs.push(spec);
      state.pendingHeredocs.push(spec);
      return 'ok';
    }
    state.pos = next === '>' || next === '&' ? opPos + 2 : opPos + 1;
    const target = readNextWordChecked(state, stopOnCloseParen);
    if (!target) return 'error';
    if (next === '>') redirects.push({ isOutputWrite: true, target });
    return 'ok';
  }

  if (next === '&') {
    state.pos = opPos + 2;
    const target = readNextWordChecked(state, stopOnCloseParen);
    if (!target) return 'error';
    const isFdDup = target.value === '-' || /^\d+$/.test(target.value);
    redirects.push({ isOutputWrite: !(isFdDup || fd !== null), target });
    return 'ok';
  }

  state.pos = next === '>' || next === '|' ? opPos + 2 : opPos + 1;
  const target = readNextWordChecked(state, stopOnCloseParen);
  if (!target) return 'error';
  redirects.push({ isOutputWrite: true, target });
  return 'ok';
}

function readConnector(
  input: string,
  pos: number,
): { connector: Connector; nextPos: number } | null {
  const ch = input[pos];
  if (ch === '\n' || ch === ';') return { connector: ch, nextPos: pos + 1 };
  if (ch === '&')
    return input[pos + 1] === '&'
      ? { connector: '&&', nextPos: pos + 2 }
      : { connector: '&', nextPos: pos + 1 };
  if (ch === '|') {
    if (input[pos + 1] === '|') return { connector: '||', nextPos: pos + 2 };
    if (input[pos + 1] === '&') return { connector: '|&', nextPos: pos + 2 };
    return { connector: '|', nextPos: pos + 1 };
  }
  return null;
}

function parseShellFrom(
  input: string,
  startPos: number,
  stopOnCloseParen: boolean,
  shell: ShellFlavor,
  depth: number,
  budget: WorkBudget,
): ParseResult {
  if (depth > MAX_PARSE_DEPTH || budget.exhausted) {
    return { ok: false, segments: [], endIndex: startPos };
  }
  const state: ScannerState = {
    input,
    shell,
    depth,
    pos: startPos,
    pendingHeredocs: [],
    budget,
  };
  const segments: SegmentNode[] = [];
  let words: ShellWord[] = [];
  let redirects: RedirectOp[] = [];
  let heredocs: HeredocSpec[] = [];
  let subshells: SegmentNode[][] = [];
  let negated = false;
  let onlyFlowWords = true;
  let caseDepth = 0;
  let inCasePattern = false;

  const pushWord = (w: ShellWord): void => {
    if (onlyFlowWords && (w.wasQuoted || !SHELL_FLOW_KEYWORDS.has(w.value))) {
      onlyFlowWords = false;
    }
    words.push(w);
  };

  const flushSegment = (connectorAfter: Connector): void => {
    if (
      words.length > 0 ||
      redirects.length > 0 ||
      heredocs.length > 0 ||
      subshells.length > 0
    ) {
      segments.push({
        words,
        redirects,
        heredocs,
        subshells,
        connectorAfter,
        negated,
      });
    }
    words = [];
    redirects = [];
    heredocs = [];
    subshells = [];
    negated = false;
    onlyFlowWords = true;
  };

  while (state.pos < input.length) {
    if (!skipHorizontalSpaces(state)) {
      return { ok: false, segments, endIndex: state.pos };
    }
    if (state.pos >= input.length) break;
    if (!chargeWork(state.budget)) {
      return { ok: false, segments, endIndex: state.pos };
    }

    const ch = input[state.pos];
    if (caseDepth > 0 && inCasePattern && ch === '(') {
      state.pos++;
      continue;
    }
    if (
      caseDepth > 0 &&
      ch === ')' &&
      words.length > 0 &&
      redirects.length === 0 &&
      heredocs.length === 0
    ) {
      state.pos++;
      flushSegment(';');
      inCasePattern = false;
      continue;
    }
    if (caseDepth > 0 && ch === ';' && input[state.pos + 1] === ';') {
      state.pos += 2;
      flushSegment(';');
      inCasePattern = true;
      continue;
    }
    if (stopOnCloseParen && ch === ')') {
      if (state.pendingHeredocs.length > 0)
        return { ok: false, segments, endIndex: state.pos };
      flushSegment(null);
      state.pos++;
      return { ok: true, segments, endIndex: state.pos };
    }
    if (ch === '#') {
      const nlIdx = input.indexOf('\n', state.pos);
      const nextPos = nlIdx === -1 ? input.length : nlIdx;
      if (!chargeWork(state.budget, Math.max(1, nextPos - state.pos))) {
        return { ok: false, segments, endIndex: state.pos };
      }
      state.pos = nextPos;
      continue;
    }
    const conn = readConnector(input, state.pos);
    if (conn) {
      state.pos = conn.nextPos;
      flushSegment(conn.connector);
      if (
        conn.connector === '\n' &&
        state.pendingHeredocs.length > 0 &&
        !consumePendingHeredocs(state, stopOnCloseParen)
      ) {
        return { ok: false, segments, endIndex: state.pos };
      }
      continue;
    }

    const atCmdStart =
      redirects.length === 0 &&
      heredocs.length === 0 &&
      subshells.length === 0 &&
      onlyFlowWords;
    if (
      atCmdStart &&
      input.startsWith('[[', state.pos) &&
      isWordBoundary(input[state.pos + 2])
    ) {
      if (!skipBracketExpr(state, stopOnCloseParen, words))
        return { ok: false, segments, endIndex: state.pos };
      onlyFlowWords = false;
      continue;
    }
    if (
      (atCmdStart ||
        (words.length === 1 &&
          words[0].value === 'for' &&
          !words[0].wasQuoted)) &&
      input.startsWith('((', state.pos)
    ) {
      state.pos += 2;
      const subCommands: SegmentNode[] = [];
      if (!skipBalanced(state, '(', ')', 2, subCommands))
        return { ok: false, segments, endIndex: state.pos };
      pushWord(makeWord('((...))', subCommands));
      continue;
    }
    if (
      ch === '(' &&
      words.length === 0 &&
      redirects.length === 0 &&
      heredocs.length === 0
    ) {
      const inner = parseShellFrom(
        input,
        state.pos + 1,
        true,
        shell,
        depth + 1,
        state.budget,
      );
      if (!inner.ok) return { ok: false, segments, endIndex: inner.endIndex };
      subshells.push(inner.segments.slice());
      state.pos = inner.endIndex;
      continue;
    }
    if (ch === '(' && words.length === 1 && input[state.pos + 1] === ')') {
      state.pos += 2;
      continue;
    }
    if (ch === ')') return { ok: false, segments, endIndex: state.pos };

    const redirStatus = readRedirectOrHeredoc(
      state,
      stopOnCloseParen,
      redirects,
      heredocs,
    );
    if (redirStatus === 'error')
      return { ok: false, segments, endIndex: state.pos };
    if (redirStatus === 'ok') continue;

    const prevPos = state.pos;
    const wordRes = readWord(state, stopOnCloseParen);
    if (!wordRes.ok || state.pos === prevPos)
      return { ok: false, segments, endIndex: state.pos };
    if (
      words.length === 0 &&
      redirects.length === 0 &&
      subshells.length === 0 &&
      !negated &&
      wordRes.word.value === '!' &&
      !wordRes.word.wasQuoted
    ) {
      negated = true;
      continue;
    }
    if (
      shell === 'posix' &&
      !wordRes.word.wasQuoted &&
      redirects.length === 0 &&
      subshells.length === 0
    ) {
      if (words.length === 0 && wordRes.word.value === 'case') {
        caseDepth++;
      } else if (
        caseDepth > 0 &&
        words.length === 2 &&
        words[0].value === 'case' &&
        !words[0].wasQuoted &&
        wordRes.word.value === 'in'
      ) {
        inCasePattern = true;
      } else if (
        caseDepth > 0 &&
        wordRes.word.value === 'esac' &&
        (words.length === 0 ||
          (words.length >= 2 &&
            words[0].value === 'case' &&
            !words[0].wasQuoted))
      ) {
        caseDepth--;
        inCasePattern = false;
      }
    }
    pushWord(wordRes.word);
  }

  if (stopOnCloseParen || state.pendingHeredocs.length > 0) {
    return { ok: false, segments, endIndex: state.pos };
  }
  flushSegment(null);
  return { ok: true, segments, endIndex: state.pos };
}

export function parseShell(
  input: string,
  shell: ShellFlavor = 'posix',
  budget: WorkBudget = createWorkBudget(),
): ParseResult {
  if (input.length > MAX_COMMAND_BYTES) {
    return { ok: false, segments: [], endIndex: 0 };
  }
  return parseShellFrom(input, 0, false, shell, 0, budget);
}
