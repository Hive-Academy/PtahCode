/**
 * The server maps of a Claude Code state file, without building the rest (#1503).
 *
 * `.claude.json` holds a few KB of MCP servers next to the CLI's own state:
 * prompt history, project data, caches. The import scan needs none of that, so
 * this walks the text once and gives `JSON.parse` only the slices it needs:
 *
 * - `mcpServers`
 * - `projects.<folder>.mcpServers`
 * - `projects.<folder>.disabledMcpServers`
 *
 * Every other value is passed over by matching quotes and brackets. It is not
 * checked further, so a mistake inside an unrelated value goes unnoticed; a
 * text whose structure does not close is an error, never an empty result.
 *
 * The walk is linear in the text length. It nests three fixed levels and skips
 * containers with an explicit stack of at most {@link MAX_DEPTH} brackets.
 */

/** Deepest nesting of one value. Real files stay far below it. */
export const MAX_DEPTH = 1000;

/**
 * The needed keys in the shape of the original document. A key the file does
 * not have is absent; `projects`, or one of its folders, that is no object is
 * `null`.
 */
export type ClaudeStateServerMaps =
  | { readonly status: 'ok'; readonly root: Record<string, unknown> }
  | { readonly status: 'error' };

const PROJECT_KEYS: ReadonlySet<string> = new Set([
  'mcpServers',
  'disabledMcpServers',
]);

/** `true`, `false`, `null` or a number, at the current position. */
const SCALAR =
  /(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)(?![\w.+-])/y;

/** Read the needed server maps out of `text`. Never throws. */
export function extractClaudeServerMaps(text: string): ClaudeStateServerMaps {
  try {
    const walker = new JsonWalker(text);
    const root = readMembers(walker, (key) => {
      if (key === 'mcpServers') return walker.parseValue();
      if (key === 'projects') return readProjects(walker);
      return walker.skipValue();
    });
    walker.expectEnd();
    return { status: 'ok', root };
  } catch {
    // degradation-audit: reported - the caller gets `error`, not an empty list,
    // and the scan shows that on the row of this file.
    return { status: 'error' };
  }
}

function readProjects(walker: JsonWalker): unknown {
  if (!walker.atObject()) return skipAsNull(walker);
  return readMembers(walker, () =>
    walker.atObject()
      ? readMembers(walker, (key) =>
          PROJECT_KEYS.has(key) ? walker.parseValue() : walker.skipValue(),
        )
      : skipAsNull(walker),
  );
}

function skipAsNull(walker: JsonWalker): null {
  walker.skipValue();
  return null;
}

/**
 * The object at the walker, one value per key. `readValue` must consume the
 * value; a key it answers `undefined` for is left out. A repeated key takes its
 * last value and keeps its first place, as with `JSON.parse`.
 */
function readMembers(
  walker: JsonWalker,
  readValue: (key: string) => unknown,
): Record<string, unknown> {
  const members = new Map<string, unknown>();
  walker.eachMember((key) => {
    const value = readValue(key);
    if (value !== undefined) members.set(key, value);
  });
  // `fromEntries` defines own properties, so a `__proto__` key stays data.
  return Object.fromEntries(members);
}

/** A position in a JSON text that moves over one whole value at a time. */
class JsonWalker {
  private pos: number;

  constructor(private readonly text: string) {
    this.pos = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  }

  atObject(): boolean {
    this.skipSpace();
    return this.text[this.pos] === '{';
  }

  /** Visit each member of the object here; `visit` must consume its value. */
  eachMember(visit: (key: string) => void): void {
    this.expect('{');
    if (this.accept('}')) return;
    do {
      const key = this.parseKey();
      this.expect(':');
      visit(key);
    } while (this.accept(','));
    this.expect('}');
  }

  /** Move past the value here without building it. */
  skipValue(): undefined {
    this.skipSpace();
    const char = this.text[this.pos];
    if (char === '"') this.skipString();
    else if (char === '{' || char === '[') this.skipContainer();
    else this.skipScalar();
    return undefined;
  }

  /** Move past the value here and build only that slice. */
  parseValue(): unknown {
    this.skipSpace();
    const start = this.pos;
    this.skipValue();
    return JSON.parse(this.text.slice(start, this.pos));
  }

  expectEnd(): void {
    this.skipSpace();
    if (this.pos !== this.text.length) this.fail();
  }

  private parseKey(): string {
    this.skipSpace();
    const start = this.pos;
    if (this.text[start] !== '"') this.fail();
    this.skipString();
    return String(JSON.parse(this.text.slice(start, this.pos)));
  }

  /** From an opening quote to just past the closing one. */
  private skipString(): void {
    for (let i = this.pos + 1; i < this.text.length; i++) {
      const code = this.text.charCodeAt(i);
      if (code === 0x22) {
        this.pos = i + 1;
        return;
      }
      if (code === 0x5c) i++;
      else if (code < 0x20) break;
    }
    this.fail();
  }

  /** From an opening bracket to just past the one that closes it. */
  private skipContainer(): void {
    const closers: string[] = [];
    while (this.pos < this.text.length) {
      const char = this.text[this.pos];
      if (char === '"') {
        this.skipString();
        continue;
      }
      this.pos++;
      if (char === '{' || char === '[') {
        if (closers.length === MAX_DEPTH) this.fail();
        closers.push(char === '{' ? '}' : ']');
      } else if (char === '}' || char === ']') {
        if (closers.pop() !== char) this.fail();
        if (closers.length === 0) return;
      }
    }
    this.fail();
  }

  private skipScalar(): void {
    SCALAR.lastIndex = this.pos;
    if (!SCALAR.test(this.text)) this.fail();
    this.pos = SCALAR.lastIndex;
  }

  private skipSpace(): void {
    for (; this.pos < this.text.length; this.pos++) {
      const code = this.text.charCodeAt(this.pos);
      if (code !== 0x20 && code !== 0x0a && code !== 0x0d && code !== 0x09) {
        return;
      }
    }
  }

  private accept(char: string): boolean {
    this.skipSpace();
    if (this.text[this.pos] !== char) return false;
    this.pos++;
    return true;
  }

  private expect(char: string): void {
    if (!this.accept(char)) this.fail();
  }

  /** The message carries no text of the file: it can hold secrets. */
  private fail(): never {
    throw new SyntaxError('Malformed JSON');
  }
}
