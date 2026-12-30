/**
 * Path names in `git diff` / `git show` patch text.
 *
 * Git quotes a name that holds a control character, a quote or a backslash
 * (and, without `core.quotePath=false`, any non-ASCII byte).
 */

/** Decode one C-quoted name at the start of `input`. */
export function parseGitQuotedPath(
  input: string,
): { value: string; nextIndex: number } | null {
  if (!input.startsWith('"')) return null;
  const bytes: number[] = [];
  let i = 1;
  while (i < input.length) {
    const ch = input[i];
    if (ch === '"') {
      return {
        value: Buffer.from(bytes).toString('utf8'),
        nextIndex: i + 1,
      };
    }
    if (ch === '\\') {
      i++;
      if (i >= input.length) return null;
      const esc = input[i];
      const simpleEscapes: Record<string, number> = {
        a: 0x07,
        b: 0x08,
        t: 0x09,
        n: 0x0a,
        v: 0x0b,
        f: 0x0c,
        r: 0x0d,
        '"': 0x22,
        '\\': 0x5c,
      };
      if (esc in simpleEscapes) {
        bytes.push(simpleEscapes[esc]);
        i++;
      } else if (/^[0-7]{3}/.test(input.slice(i, i + 3))) {
        const octal = parseInt(input.slice(i, i + 3), 8);
        if (octal > 0xff) return null;
        bytes.push(octal);
        i += 3;
      } else {
        return null;
      }
      continue;
    }
    const codePoint = input.codePointAt(i);
    if (codePoint === undefined) return null;
    const char = String.fromCodePoint(codePoint);
    for (const byte of Buffer.from(char, 'utf8')) {
      bytes.push(byte);
    }
    i += char.length;
  }
  return null;
}

/** A whole name token, quoted or not. Null when it is not a valid name. */
export function parsePatchPathToken(token: string): string | null {
  if (!token) return null;
  if (token.startsWith('"')) {
    const parsed = parseGitQuotedPath(token);
    if (!parsed || parsed.nextIndex !== token.length) return null;
    return parsed.value;
  }
  if (/["\\]/.test(token)) return null;
  return token;
}

/** The names in the header of one file section of a patch. */
export interface PatchSectionPaths {
  /** The new name, or the old name of a deleted file. */
  path: string;
  /** Every name in the header, including a rename or copy source. */
  names: string[];
}

const SECTION_START = 'diff --git ';
const NAMELESS_HEADER_RE =
  /^(?:old mode|new mode|deleted file mode|new file mode|similarity index|dissimilarity index|index) /;
const BODY_START_RE = /^(?:@@ |Binary files |GIT binary patch$)/;

/**
 * Split patch text into one section per file. Only a newline ends a line here:
 * file text can hold a carriage return or a Unicode line separator.
 */
export function splitPatchSections(patch: string): string[] {
  return patch
    .split(/(?<=\n)(?=diff --git )/)
    .filter((section) => section.startsWith(SECTION_START));
}

/** `a/N b/N` with the same name on both sides, which has only one split. */
function parseSameNamePair(rest: string): string | null {
  let left: string | null;
  let right: string | null;
  if (rest.startsWith('"')) {
    const quoted = parseGitQuotedPath(rest);
    if (!quoted || rest[quoted.nextIndex] !== ' ') return null;
    left = quoted.value;
    right = parsePatchPathToken(rest.slice(quoted.nextIndex + 1));
  } else {
    const middle = (rest.length - 1) / 2;
    if (rest[middle] !== ' ') return null;
    left = parsePatchPathToken(rest.slice(0, middle));
    right = parsePatchPathToken(rest.slice(middle + 1));
  }
  if (!left?.startsWith('a/') || !right?.startsWith('b/')) return null;
  const name = left.slice(2);
  return name && name === right.slice(2) ? name : null;
}

/**
 * Read the names in the header of one section made with the prefixes `a/` and
 * `b/`. The body is never read for names. Null when any header line is not
 * understood or the names do not agree, so a caller can refuse the section.
 */
export function readPatchSectionPaths(
  section: string,
): PatchSectionPaths | null {
  const [first, ...lines] = section.split('\n');
  if (!first.startsWith(SECTION_START)) return null;
  if (lines.some((line) => line.startsWith(SECTION_START))) return null;

  const moved: { from?: string; to?: string } = {};
  const sides: { from?: string; to?: string } = {};
  for (const [index, line] of lines.entries()) {
    if (BODY_START_RE.test(line)) break;
    if (line === '' && index === lines.length - 1) break;
    if (NAMELESS_HEADER_RE.test(line)) continue;

    const move = /^(?:rename|copy) (from|to) /.exec(line);
    const side = /^(---|\+\+\+) /.exec(line);
    if (move) {
      const name = parsePatchPathToken(line.slice(move[0].length));
      const key = move[1] === 'from' ? 'from' : 'to';
      if (name === null || moved[key] !== undefined) return null;
      moved[key] = name;
    } else if (side) {
      // Git ends an unquoted name that holds a space with one tab.
      const raw = line.slice(side[0].length).replace(/\t$/, '');
      if (raw === '/dev/null') continue;
      const name = parsePatchPathToken(raw);
      const [key, prefix] =
        side[1] === '---' ? (['from', 'a/'] as const) : (['to', 'b/'] as const);
      if (!name?.startsWith(prefix) || sides[key] !== undefined) return null;
      sides[key] = name.slice(prefix.length);
    } else {
      return null;
    }
  }

  let { from, to } = moved;
  if (from === undefined && to === undefined) {
    const name = parseSameNamePair(first.slice(SECTION_START.length));
    if (name === null) return null;
    from = name;
    to = name;
  }
  if (from === undefined || to === undefined) return null;
  if (sides.from !== undefined && sides.from !== from) return null;
  if (sides.to !== undefined && sides.to !== to) return null;
  return { path: to, names: [...new Set([from, to])] };
}
