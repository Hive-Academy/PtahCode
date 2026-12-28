import { StringDecoder } from 'node:string_decoder';
import { stripVTControlCharacters } from 'node:util';
import { REDACTED, redactSecrets } from '@ptah-extension/shared';

const MAX_LINE_CHARS = 4096;
const REMOVED = '[removed]';

function credentialValueEnd(
  line: string,
  start: number,
  separator: string,
): number {
  const first = line[start];
  // Headers and malformed assignments have no reliable word boundary.
  if (
    (separator === ':' && first !== '"' && first !== "'") ||
    first === '=' ||
    first === '>' ||
    /^(?:Basic|Bearer)\b/i.test(line.slice(start))
  )
    return line.length;

  let quote: string | undefined;
  for (let i = start; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && quote !== "'") {
      if (++i === line.length) return line.length;
    } else if (quote) {
      if (ch === quote) {
        if (separator === ':')
          return i + 1 === line.length || /\s/.test(line[i + 1])
            ? i + 1
            : line.length;
        quote = undefined;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      return i;
    }
  }
  return line.length;
}

function redactCredentialAssignments(line: string): string {
  const names =
    /\b(?!gh_(?:enterprise_)?token\b)(?:[a-z\d_]*_)?(?:github_pat_|gh[a-z]*_|sk-)[a-z\d_-]+["']?\s*([:=]|[+?]=)\s*/gi;
  let result = '';
  let offset = 0;
  for (let match = names.exec(line); match; match = names.exec(line)) {
    const end = credentialValueEnd(line, names.lastIndex, match[1]);
    result += line.slice(offset, match.index) + REMOVED;
    offset = names.lastIndex = end;
  }
  return result + line.slice(offset);
}

/**
 * The shared redactor knows only `=` and `:`. Give it shell append and make forms as `=`.
 * The `?` of a URL stays, because the URL rule needs it to remove the query.
 */
function normalizeSecretAssignments(line: string): string {
  return line.replace(
    /(\b[a-z][a-z\d+.-]*:\/\/[^\s?#]*\?)|((?:token|secret|password|passwd|pwd|key|authorization)[a-z\d_-]{0,64}["']?\s*)[+?]=/gi,
    (_match, url?: string, name?: string) => url ?? `${name}=`,
  );
}

function sanitize(line: string): string {
  const plain = stripVTControlCharacters(line);
  // An incomplete or unsupported escape can hide a credential's prefix.
  if (
    Array.from(plain).some(
      (ch) => ch !== '\t' && (ch < ' ' || (ch >= '\x7f' && ch <= '\x9f')),
    )
  )
    return '';
  // First, because the shared redactor can remove only the word `Bearer`.
  const bearer = plain.replace(/\b(bearer\s+)[^\s,;"']+/gi, '$1' + REMOVED);
  const cleaned = redactCredentialAssignments(
    redactSecrets(normalizeSecretAssignments(bearer)),
  )
    .replace(/(\b[a-z][a-z\d+.-]*:\/\/[^\s?#]*)\?[^\s]*/gi, '$1?' + REMOVED)
    .replace(
      /\b(?!gh_(?:enterprise_)?token\b)(?:github_pat_|gh[a-z]*_|sk-)[a-z\d_-]+/gi,
      REMOVED,
    );
  return cleaned.split(REDACTED).join(REMOVED).trimEnd();
}

/** One instance per pipe. Only complete, sanitized lines leave the filter. */
export class InstallLogFilter {
  private readonly decoder = new StringDecoder('utf8');
  private pending = '';
  private dropping = false;

  write(chunk: Buffer | string): string[] {
    const text =
      typeof chunk === 'string'
        ? this.decoder.end() + chunk
        : this.decoder.write(chunk);
    const lines: string[] = [];
    let start = 0;
    for (const end of text.matchAll(/[\r\n]/g)) {
      this.consume(text, start, end.index);
      this.finishLine(lines);
      start = end.index + 1;
    }
    this.consume(text, start, text.length);
    return lines;
  }

  end(): string[] {
    const tail = this.decoder.end();
    this.consume(tail, 0, tail.length);
    const lines: string[] = [];
    this.finishLine(lines);
    return lines;
  }

  private consume(text: string, start: number, end: number): void {
    if (this.dropping) return;
    if (this.pending.length + (end - start) > MAX_LINE_CHARS) {
      this.pending = '';
      this.dropping = true;
    } else {
      this.pending += text.slice(start, end);
    }
  }

  private finishLine(lines: string[]): void {
    if (this.dropping) {
      lines.push('[long line removed]');
    } else if (this.pending) {
      try {
        const line = sanitize(this.pending);
        if (line) lines.push(line);
      } catch {
        // Fail closed. Exception messages can contain the original input.
      }
    }
    this.pending = '';
    this.dropping = false;
  }
}
