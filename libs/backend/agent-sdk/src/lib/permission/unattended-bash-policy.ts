/**
 * Unattended Bash policy — the pure matcher that decides whether an unattended
 * agent session (a child session nobody is watching) may run a Bash command
 * without a human prompt (TASK_2026_584).
 *
 * Stateless and dependency-free, like `permission-tool-classifier.ts`. The
 * matcher only ever says "allowed" for a single plain command whose leading
 * tokens equal an allowlist entry; anything it cannot prove safe is "not
 * allowed", and the caller falls back to a bounded human prompt.
 */

export interface UnattendedBashDecision {
  readonly allowed: boolean;
  /** Why the command was not allowed. Absent when `allowed` is true. */
  readonly reason?: string;
}

interface RefusedSequence {
  readonly text: string;
  readonly label: string;
}

/**
 * Character sequences that let one command line run more than one command, or
 * redirect its input/output. A command containing any of them is refused
 * outright: a prefix match on `git status; rm -rf ~` would otherwise allow the
 * whole line. `\r` is refused alongside `\n` because both end a line for some
 * shell.
 */
const REFUSED_SEQUENCES: readonly RefusedSequence[] = [
  { text: '\n', label: 'a newline' },
  { text: '\r', label: 'a carriage return' },
  { text: ';', label: '";"' },
  { text: '&', label: '"&"' },
  { text: '|', label: '"|"' },
  { text: '`', label: 'a backtick' },
  { text: '$(', label: '"$("' },
  { text: '<', label: '"<"' },
  { text: '>', label: '">"' },
];

/** A git brace form with no list and no range inside. */
const GIT_BRACE_FORM = /[@^]\{(?:(?!\.\.)[^{},])+\}/g;

/** Plain word characters: no quote, backslash, `$`, `(`, `)`, `{`, `}`, `!`, `~` or `^`. */
const PLAIN_WORD = /^[A-Za-z0-9_\-./:=@,+%#*?[\]]+(?:[~^]\d*)*$/;
/** A control character, which can end or change a line for some shell. */
// eslint-disable-next-line no-control-regex -- the point is to match control characters
const CONTROL_CHARACTER = /[\x00-\x08\x0a-\x1f\x7f]/;
/** What a double-quoted text must not hold: an expansion, an escape or a history mark. */
// eslint-disable-next-line no-control-regex -- the point is to match control characters
const DOUBLE_QUOTE_TRIGGER = /[$`\\!\x00-\x08\x0a-\x1f\x7f]/;

/** One run of unquoted characters inside a word, between quotes or blanks. */
function isPlainSegment(segment: string, atWordStart: boolean, atWordEnd: boolean): boolean {
  // Only the git forms `@{upstream}`, `HEAD@{1}` and `rev^{commit}` may hold braces.
  const word = segment.replace(GIT_BRACE_FORM, '');
  if (word.length === 0) return true;
  // `=word` expands to a path and `#` at a word start begins a comment.
  if (atWordStart && /^[=#]/.test(word)) return false;
  if (/[~^]/.test(word) && !atWordEnd) return false;
  // A word start `~` is a home directory, `^` at a word start is a glob.
  if (atWordStart && word.startsWith('~')) return /^~(?:\/[A-Za-z0-9_\-./:=@,+%*?[\]]*)?$/.test(word) || word === '~';
  return PLAIN_WORD.test(word);
}

/**
 * The strict accepted form. A command is trusted only when every word is made
 * of plain characters and of quoted text with no expansion in it. A shell can
 * run code or expand a word from many other characters (zsh glob qualifiers,
 * bash extended globs, braces, `$`, backslash escapes, ANSI-C quotes), so
 * this matcher names what it accepts and refuses all the rest.
 *
 * - Plain word characters: letters, digits and `_ - . / : = @ , + %` and `#` inside a word, plus the
 *   glob characters `* ? [ ]` (git refuses those separately), a trailing `~N`
 *   or `^N`, and the git brace forms `@{1}` and `^{tree}`.
 * - Single quotes: any text without a control character.
 * - Double quotes: text without `$`, a backtick, a backslash, `!` or a control character.
 * - A quote that is not closed is not accepted.
 */
function isStrictForm(command: string): boolean {
  const length = command.length;
  let index = 0;
  let atWordStart = true;
  while (index < length) {
    const char = command[index];
    if (char === ' ' || char === '\t') {
      atWordStart = true;
      index += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      const close = command.indexOf(char, index + 1);
      if (close < 0) return false;
      const text = command.slice(index + 1, close);
      if (char === "'" ? CONTROL_CHARACTER.test(text) : DOUBLE_QUOTE_TRIGGER.test(text)) return false;
      index = close + 1;
      atWordStart = false;
      continue;
    }
    let end = index;
    while (end < length && !/[\s'"]/.test(command[end])) end += 1;
    // A blank other than a space or a tab (form feed, vertical tab, a no-break
    // space) ends the word scan with no word. The shell may split on it, and
    // the loop would not advance, so the command is refused.
    if (end === index) return false;
    const atWordEnd = end >= length || /\s/.test(command[end]);
    if (!isPlainSegment(command.slice(index, end), atWordStart, atWordEnd)) return false;
    index = end;
    atWordStart = false;
  }
  return true;
}

/**
 * The git option that makes an otherwise read-only command write to a file the
 * caller names. Git takes a short form of a long option only when it is not
 * the start of another option, and `--output` has other options with the same
 * start, so only the full name is a risk. Options such as `--ours` stay free.
 */
function writesNamedFile(token: string): boolean {
  // The shell removes quotes and backslashes before git sees the word.
  const word = token.replace(/['"\\]/g, '');
  return word === '--output' || word.startsWith('--output=');
}

/**
 * A word that the shell expands in a way this matcher cannot follow: a
 * variable, a brace list or range, or a glob. A glob can match a file that
 * the child made, for example a file named like an option. Git revision
 * words such as `HEAD@{1}` have no list and no range, so they stay free.
 */
function hasUnresolvedExpansion(token: string, afterPathMark: boolean): boolean {
  if (/[$]/.test(token)) return true;
  // Braces expand in lists and ranges at any depth. Only the git forms
  // `@{upstream}`, `HEAD@{1}` and `rev^{commit}` stay free.
  if (/[{}]/.test(token.replace(GIT_BRACE_FORM, ''))) return true;
  return !afterPathMark && /[*?[]/.test(token);
}

/** Printable ASCII only: no quote, backslash, `$`, backtick or control character. */
function isPlainAsciiCommand(command: string): boolean {
  return /^[\t\x20-\x7e]*$/.test(command) && !/['"\\$`]/.test(command);
}

function tokenize(text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

/**
 * Decide one Bash command against an allowlist of command prefixes.
 *
 * - A command containing a newline, `;`, `&`, `|`, a backtick, `$(`, `<` or `>`
 *   is refused.
 * - Otherwise it is allowed when its leading whitespace-separated tokens equal
 *   every token of some allowlist entry: token boundary, case-sensitive.
 *   `git status` allows `git status --short` and refuses `git statusx`.
 * - Any exception while deciding counts as "not allowed", never "allowed".
 */
export function evaluateUnattendedBash(
  command: unknown,
  allowlist: readonly string[],
): UnattendedBashDecision {
  try {
    if (typeof command !== 'string' || command.trim().length === 0) {
      return { allowed: false, reason: 'the command is empty or not text' };
    }

    for (const refused of REFUSED_SEQUENCES) {
      if (command.includes(refused.text)) {
        return {
          allowed: false,
          reason: `the command contains ${refused.label}, which can chain or redirect commands`,
        };
      }
    }

    if (!isStrictForm(command)) {
      return {
        allowed: false,
        reason: 'the command has a character or expansion that the shell can use to run other code',
      };
    }

    const commandTokens = tokenize(command);
    // Only git takes this option; other tools use the same start for other options.
    // A bare `--` can be the value of an option, so every word is checked.
    if (commandTokens[0] === 'git') {
      // After a bare `--` that follows a plain word, a word is a path, not an option.
      // Only a plain command is trusted to place the `--` the way git reads it: a
      // quote, escape or second `--` can hide the real mark from this matcher.
      const mark = commandTokens.indexOf('--');
      const plain = isPlainAsciiCommand(command) && commandTokens.filter((word) => word === '--').length === 1;
      const pathStart = plain && mark > 0 && !commandTokens[mark - 1].startsWith('-') ? mark : -1;
      if (commandTokens.some((word, index) => hasUnresolvedExpansion(word, pathStart >= 0 && index > pathStart))) {
        return {
          allowed: false,
          reason: 'the command has a word that the shell expands before git runs',
        };
      }
      if (commandTokens.some(writesNamedFile)) {
        return {
          allowed: false,
          reason: 'the command has an option that writes to a named file',
        };
      }
    }
    for (const entry of allowlist) {
      if (typeof entry !== 'string') {
        continue;
      }
      const entryTokens = tokenize(entry);
      if (
        entryTokens.length === 0 ||
        entryTokens.length > commandTokens.length
      ) {
        continue;
      }
      if (entryTokens.every((token, index) => token === commandTokens[index])) {
        return { allowed: true };
      }
    }

    return {
      allowed: false,
      reason: 'the command does not start with an allowlisted command',
    };
  } catch (error: unknown) {
    return {
      allowed: false,
      reason: `the command could not be checked (${
        error instanceof Error ? error.message : String(error)
      })`,
    };
  }
}
