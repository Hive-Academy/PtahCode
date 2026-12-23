import { StringDecoder } from 'node:string_decoder';
import { stripVTControlCharacters } from 'node:util';
import { REDACTED, redactSecrets } from '@ptah-extension/shared';

const MAX_LINE_CHARS = 4096;
const REMOVED = '[removed]';

function sanitize(line: string): string {
  const plain = stripVTControlCharacters(line);
  // An incomplete or unsupported escape can hide a credential's prefix.
  if (
    Array.from(plain).some(
      (ch) => ch !== '\t' && (ch < ' ' || (ch >= '\x7f' && ch <= '\x9f')),
    )
  )
    return '';
  const cleaned = redactSecrets(plain)
    .replace(/(\b[a-z][a-z\d+.-]*:\/\/[^\s?#]*)\?[^\s]*/gi, '$1?' + REMOVED)
    // Remove a closed quoted value, one word after "=", and in each other case the rest of the line.
    .replace(
      /\b(?!gh_(?:enterprise_)?token\b)(?:[a-z\d]+_)*(?:github_pat_|gh[a-z]*_|sk-)[a-z\d_-]+["']?\s*(?:[:=]\s*(?:(["'])(?:(?!\1)[^\\]|\\.)*\1(?=\s|$)|["'].*)|=\s*\S*|:.*)/gi,
      REMOVED,
    )
    .replace(
      /\b(?!gh_(?:enterprise_)?token\b)(?:github_pat_|gh[a-z]*_|sk-)[a-z\d_-]+/gi,
      REMOVED,
    )
    .replace(/\b(bearer\s+)[^\s,;"']+/gi, '$1' + REMOVED);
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
