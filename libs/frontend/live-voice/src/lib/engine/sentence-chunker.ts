import { normalizeMarkdownStructure } from './spoken-text';

const ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'prof',
  'e.g',
  'i.e',
  'vs',
  'etc',
  'u.s',
]);

/** Markdown-free caption and speech text; list, table and link structure reads as prose. */
export function stripMarkdown(text: string): string {
  return normalizeMarkdownStructure(text.replace(/```[\s\S]*?```/g, ' '))
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(
      /\*\*(.*?)\*\*|\*(.*?)\*|~~(.*?)~~/g,
      (_match, bold: string, italic: string, strike: string) =>
        bold || italic || strike,
    )
    .replace(/\s+/g, ' ')
    .trim();
}

export interface SentenceChunkerOptions {
  minChars?: number;
  maxChars?: number;
  /** Hold the trailing sentence until a non-space character starts the next sentence. */
  requireNextSentence?: boolean;
}

export class SentenceChunker {
  private buffer = '';
  private readonly minChars: number;
  private readonly maxChars: number;
  private readonly requireNextSentence: boolean;

  public constructor(options: SentenceChunkerOptions = {}) {
    this.maxChars = Math.max(1, options.maxChars ?? 250);
    this.minChars = Math.min(
      this.maxChars,
      Math.max(1, options.minChars ?? 12),
    );
    this.requireNextSentence = options.requireNextSentence ?? false;
  }

  public get isEmpty(): boolean {
    return this.buffer.trim().length === 0;
  }

  public get bufferedLength(): number {
    return this.buffer.length;
  }

  public push(
    token: string,
    options?: { requireNextSentence?: boolean },
  ): string[] {
    this.buffer += token;
    return this.drain(
      false,
      options?.requireNextSentence ?? this.requireNextSentence,
    );
  }

  public flush(): string[] {
    const chunks = this.drain(true, false);
    if (this.buffer.trim()) chunks.push(stripMarkdown(this.buffer));
    this.buffer = '';
    return chunks.filter(Boolean);
  }

  private drain(final: boolean, requireNextSentence: boolean): string[] {
    const chunks: string[] = [];
    while (this.buffer.length > 0) {
      const boundary = this.findBoundary(final, requireNextSentence);
      let cut = boundary;
      if (cut === 0 && this.buffer.length >= this.maxChars) {
        const space = this.buffer.lastIndexOf(' ', this.maxChars);
        cut = space > this.minChars ? space : this.maxChars;
      }
      if (cut === 0) break;
      const piece = stripMarkdown(this.buffer.slice(0, cut));
      this.buffer = this.buffer.slice(cut).trimStart();
      if (piece) chunks.push(piece);
    }
    return chunks;
  }

  private findBoundary(final: boolean, requireNextSentence: boolean): number {
    const limit = Math.min(this.buffer.length, this.maxChars);
    for (let i = 0; i < limit; i++) {
      const char = this.buffer[i];
      if (!/[.!?؟۔…\n]/u.test(char)) continue;
      const next = this.buffer[i + 1];
      if (!next && !final) continue;
      if (
        char === '.' &&
        /\d/.test(this.buffer[i - 1] ?? '') &&
        /\d/.test(next ?? '')
      )
        continue;
      if (char === '.') {
        const word = this.buffer
          .slice(0, i)
          .match(/([\p{L}.]+)$/u)?.[1]
          ?.toLowerCase();
        if (word && ABBREVIATIONS.has(word)) continue;
        // "No. 5" is a number label; while more text can come, wait for what follows.
        if (word === 'no') {
          const rest = this.buffer.slice(i + 1).trimStart();
          if (/^\p{N}/u.test(rest) || (!rest && !final)) continue;
        }
      }
      if (next && !/\s|["')\]]/.test(next)) continue;
      if (!final && requireNextSentence && !this.hasNextSentenceStart(i + 1)) {
        continue;
      }
      if (i + 1 >= this.minChars) return i + 1;
    }
    return 0;
  }

  private hasNextSentenceStart(afterPunctuation: number): boolean {
    let j = afterPunctuation;
    while (j < this.buffer.length && /["')\]]/.test(this.buffer[j])) j++;
    for (; j < this.buffer.length; j++) {
      if (/\S/.test(this.buffer[j])) return true;
    }
    return false;
  }
}
