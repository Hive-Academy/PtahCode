import { marked } from 'marked';
import { removeSpokenMatches } from '@ptah-extension/shared';
import { authoredSpokenDirectives } from './spoken-text';

// Only prefixes of the opener. The full word already matches the scanner.
const PARTIAL_OPENER = /<(?:!(?:-(?:-\s*(?:s(?:p(?:o(?:k(?:e)?)?)?)?)?)?)?)?$/i;

/**
 * Complete a possible opener for the parser alone. This lets the same parser
 * decide placement, chaining and code boundaries even for a single '<'.
 */
function probeTail(raw: string): string {
  const prefix = PARTIAL_OPENER.exec(raw)?.[0];
  if (!prefix) return raw;
  const length = prefix.replace(/\s+/g, '').length;
  return raw + '<!--spoken'.slice(length);
}

/** Markdown treats an unfinished HTML comment as invisible through EOF. */
function releaseLiteralTail(raw: string): string {
  const prefix = PARTIAL_OPENER.exec(raw);
  if (!prefix?.[0].startsWith('<!--')) return raw;
  // A list or quote can start an HTML block too. Only escape when the
  // final opener actually becomes HTML, preserving code and inline prose.
  let hidden = false;
  marked.walkTokens(marked.lexer(raw), (token) => {
    if (token.raw.includes('<!--')) hidden = token.type === 'html';
  });
  return hidden
    ? raw.slice(0, prefix.index) + '&lt;' + prefix[0].slice(1)
    : raw;
}

/** Filter the growing reply before Markdown splits it at paragraph breaks. */
export class SpokenBlockStreamFilter {
  private raw = '';
  private visible = '';
  private canAppend = false;

  public filter(raw: string): string {
    if (raw === this.raw) return this.visible;
    const offset = this.raw.length;
    // Ordinary text cannot introduce an opener or close an inline code span.
    // Reparse replacements, possible markers, and unfinished joins.
    if (
      this.canAppend &&
      raw.startsWith(this.raw) &&
      !raw.includes('<', offset) &&
      !raw.includes('`', offset)
    ) {
      this.visible += raw.slice(offset);
    } else {
      const matches = authoredSpokenDirectives(probeTail(raw), {
        allowUnboundedTail: true,
      });
      // An incomplete probe ends beyond raw.length. Slicing the original
      // text at its offsets only removes the existing prefix.
      this.visible = removeSpokenMatches(raw, matches);
      const last = matches[matches.length - 1];
      this.canAppend =
        !last || (last.complete && /\S/.test(raw.slice(last.end)));
    }
    this.raw = raw;
    return this.visible;
  }

  /** Release the held prefix and hand the final reply to Markdown. */
  public finish(raw: string): string {
    this.raw = '';
    this.visible = '';
    this.canAppend = false;
    const matches = authoredSpokenDirectives(raw, {
      allowUnboundedTail: true,
    });
    return releaseLiteralTail(removeSpokenMatches(raw, matches));
  }
}
