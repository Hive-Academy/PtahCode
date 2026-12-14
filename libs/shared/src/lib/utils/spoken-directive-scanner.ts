import { fenceSpans } from './markdown-fence';

const SPOKEN_OPENER = /<!--\s*spoken\b\s*:?\s*/gi;

export interface SpokenDirectiveMatch {
  readonly start: number;
  readonly end: number;
  readonly content: string;
  readonly fenced: boolean;
}

/**
 * Finds every `<!-- spoken` directive in `text`, one opener at a time. An
 * opener that starts inside a fenced code block is always bounded to that
 * fence's own end: it can never reach past the fence and consume the
 * closing delimiter of a separate, later directive. An opener outside
 * every fence is left to match normally, including through a fence nested
 * inside its own content (an authored directive may itself quote a code
 * example). With `allowUnboundedTail`, an opener outside every fence with
 * no closer anywhere falls back to the end of `text` — the unfinished tail
 * of a reply still being streamed in; without it, such an opener yields no
 * match at all.
 */
export function scanSpokenDirectives(
  text: string,
  { allowUnboundedTail }: { allowUnboundedTail: boolean },
): SpokenDirectiveMatch[] {
  const spans = fenceSpans(text);
  const matches: SpokenDirectiveMatch[] = [];
  let searchFrom = 0;
  while (searchFrom <= text.length) {
    SPOKEN_OPENER.lastIndex = searchFrom;
    const opener = SPOKEN_OPENER.exec(text);
    if (!opener) break;
    const start = opener.index;
    const contentStart = start + opener[0].length;
    const span = spans.find(([s, e]) => start >= s && start < e);
    const closerIndex = text.indexOf('-->', contentStart);
    const regionEnd = span ? span[1] : text.length;
    if (closerIndex !== -1 && closerIndex + 3 <= regionEnd) {
      matches.push({
        start,
        end: closerIndex + 3,
        content: text.slice(contentStart, closerIndex),
        fenced: !!span,
      });
      searchFrom = closerIndex + 3;
    } else if (span) {
      matches.push({
        start,
        end: span[1],
        content: text.slice(contentStart, span[1]),
        fenced: true,
      });
      searchFrom = span[1];
    } else if (allowUnboundedTail) {
      matches.push({
        start,
        end: text.length,
        content: text.slice(contentStart),
        fenced: false,
      });
      break;
    } else {
      searchFrom = contentStart;
    }
  }
  return matches;
}
