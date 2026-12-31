import {
  scanSpokenDirectives,
  type SpokenDirectiveMatch,
} from '@ptah-extension/shared';

export type SpokenTextKind = 'reply' | 'status';

/** Text before a marker on its line that still lets it start the line. */
const LINE_START_INDENT = /^[ ]{0,3}$/;
const BACKTICK_RUN = /`+/g;
/** A line that ends the paragraph before it: blank, or an HTML comment. */
const PARAGRAPH_BREAK = /^(?:[ \t]*\r?$|[ ]{0,3}<!--)/;
// Same container prefix and fence line as `fenceSpans` in
// libs/shared/src/lib/utils/markdown-fence.ts, which the shared package does
// not export (only `isInsideFence`, which scans the whole text per call).
const CONTAINER_PREFIX = /^(?:[ ]{0,3}>[ \t]?)*/;
const FENCE_LINE = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*(.*)$/;

type Span = readonly [number, number];

/**
 * One pass over the lines of `text`: its fenced code blocks (start,
 * end-exclusive), by the same rules as the shared `fenceSpans`, and the start
 * of every line that ends a paragraph, fence edges included.
 */
function blockStructure(text: string): {
  fences: Span[];
  breaks: number[];
} {
  const fences: Span[] = [];
  const breaks: number[] = [];
  let open: {
    char: string;
    length: number;
    start: number;
    prefix: string;
  } | null = null;
  let offset = 0;
  for (const line of text.split('\n')) {
    const lineEnd = offset + line.length;
    const raw = line.endsWith('\r') ? line.slice(0, -1) : line;
    const prefix = CONTAINER_PREFIX.exec(raw)?.[0] ?? '';
    const match = FENCE_LINE.exec(raw.slice(prefix.length));
    if (open) {
      if (
        match &&
        prefix === open.prefix &&
        match[1][0] === open.char &&
        match[1].length >= open.length &&
        match[2] === ''
      ) {
        fences.push([open.start, lineEnd]);
        breaks.push(lineEnd);
        open = null;
      }
    } else if (match && !(match[1][0] === '`' && match[2].includes('`'))) {
      open = {
        char: match[1][0],
        length: match[1].length,
        start: offset,
        prefix,
      };
      breaks.push(offset);
    } else if (PARAGRAPH_BREAK.test(raw)) {
      breaks.push(offset);
    }
    offset = lineEnd + 1;
  }
  if (open) fences.push([open.start, text.length]);
  return { fences, breaks };
}

/** True when `at` falls in one of the sorted, disjoint `spans`. */
function inSpans(spans: readonly Span[], at: number): boolean {
  let low = 0;
  let high = spans.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const [start, end] = spans[mid];
    if (at < start) high = mid - 1;
    else if (at >= end) low = mid + 1;
    else return true;
  }
  return false;
}

/**
 * Inline code spans (start, end-exclusive) of `text` outside its fenced code
 * blocks, in order. A run of N backticks opens a span that the next run of
 * exactly N closes within one paragraph; a run with no partner is a literal.
 * A paragraph ends at a blank line, a fence edge and a line that starts with
 * `<!--`, so a stray backtick never pairs with one inside a spoken block on a
 * later line. Linear in the length of `text`.
 */
function inlineCodeSpans(text: string): Span[] {
  if (!text.includes('`')) return [];
  const { fences, breaks } = blockStructure(text);
  // Runs of one paragraph, grouped by run length so each open finds its
  // partner without rescanning the runs between them.
  const spans: Span[] = [];
  let paragraph: Array<{ start: number; end: number }> = [];
  const closeParagraph = (): void => {
    const byLength = new Map<number, number[]>();
    paragraph.forEach((run, index) => {
      const length = run.end - run.start;
      const list = byLength.get(length);
      if (list) list.push(index);
      else byLength.set(length, [index]);
    });
    const cursor = new Map<number, number>();
    for (let i = 0; i < paragraph.length; i++) {
      const length = paragraph[i].end - paragraph[i].start;
      const list = byLength.get(length) ?? [];
      let next = cursor.get(length) ?? 0;
      while (next < list.length && list[next] <= i) next++;
      cursor.set(length, next);
      if (next >= list.length) continue;
      const close = list[next];
      spans.push([paragraph[i].start, paragraph[close].end]);
      i = close;
    }
    paragraph = [];
  };
  let nextBreak = 0;
  for (const run of text.matchAll(BACKTICK_RUN)) {
    const start = run.index;
    if (inSpans(fences, start)) continue;
    let crossed = false;
    while (nextBreak < breaks.length && breaks[nextBreak] <= start) {
      nextBreak++;
      crossed = true;
    }
    if (crossed) closeParagraph();
    paragraph.push({ start, end: start + run[0].length });
  }
  closeParagraph();
  return spans;
}

/**
 * The authored `<!-- spoken: ... -->` blocks of a reply, in order: the one
 * rule for what counts as a spoken block (TASK_2026_2687_edc7 follow-up). A
 * marker is authored when its `<!--` starts a line at top level, after at most
 * three spaces, or directly follows the closer of another authored block on
 * that line with only spaces between. A marker inside a fenced code block, an
 * inline code span or a blockquote (`> ` before it), or written after prose on
 * its line, is a quote of the format, never a block. A quoted opener is
 * masked and the text scanned again, so a quote with no closer of its own
 * cannot swallow the authored block after it. With `allowUnboundedTail`, an
 * authored opener still open at the end of a streamed reply is returned as an
 * incomplete match; callers that speak a block keep only complete ones.
 */
export function authoredSpokenDirectives(
  text: string,
  { allowUnboundedTail }: { allowUnboundedTail: boolean },
): SpokenDirectiveMatch[] {
  if (!text.includes('<!--')) return [];
  const spans = inlineCodeSpans(text);
  let scanned = text;
  for (;;) {
    const matches = scanSpokenDirectives(scanned, { allowUnboundedTail });
    const authored: SpokenDirectiveMatch[] = [];
    let lastEnd = -1;
    let quoted: SpokenDirectiveMatch | undefined;
    for (const match of matches) {
      if (match.fenced) continue;
      const lineStart = text.lastIndexOf('\n', match.start - 1) + 1;
      const atLineStart = LINE_START_INDENT.test(
        text.slice(lineStart, match.start),
      );
      const chained =
        lastEnd >= 0 && /^[ \t]*$/.test(text.slice(lastEnd, match.start));
      const inCode = inSpans(spans, match.start);
      if ((atLineStart || chained) && !inCode) {
        authored.push(match);
        lastEnd = match.complete ? match.end : -1;
      } else {
        quoted = match;
        break;
      }
    }
    if (!quoted) return authored;
    // Same length, so every offset still points into `text`.
    scanned = `${scanned.slice(0, quoted.start)} ${scanned.slice(quoted.start + 1)}`;
  }
}

/**
 * The complete authored blocks of `text`, or, only when every spoken marker in
 * it sits inside a fenced code block, its first complete fenced one when
 * `fencedFallback` is set (the same blocks `stripSpokenBlock` hides).
 */
function selectSpokenDirectives(
  text: string,
  fencedFallback: boolean,
): SpokenDirectiveMatch[] {
  const authored = authoredSpokenDirectives(text, {
    allowUnboundedTail: false,
  }).filter((match) => match.complete);
  if (authored.length || !fencedFallback) return authored;
  const all = scanSpokenDirectives(text, { allowUnboundedTail: false });
  if (all.some((match) => !match.fenced)) return [];
  return all.filter((match) => match.complete).slice(0, 1);
}

/**
 * First authored `<!-- spoken -->` block (see {@link authoredSpokenDirectives}),
 * or — only when every directive in the text is fenced — the first fenced one. A decoy
 * directive inside a fence never wins over a real one outside it, but a
 * directive that is the only occurrence is still found even if fenced. An
 * opener inside a fence can never reach past the fence and consume the
 * closing delimiter of a separate directive outside it, so a quoted code
 * example can never override or expose a real directive. A dangling,
 * unterminated opener (not an authored directive, just a stray `<!--` with
 * no real closer anywhere) is never a candidate for speech: it is skipped
 * entirely rather than used as a fallback, so literal broken-looking
 * example text in a fence can never reach TTS.
 */
function firstSpokenComment(text: string): string | null {
  return selectSpokenDirectives(text, true)[0]?.content.trim() ?? null;
}
const SENTENCE_END = /[.!?؟۔…](?=\s|$)/gu;
const HEADING = /^\s*#{1,6}\s+(.+?)\s*#*\s*$/u;

const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const HORIZONTAL_RULE = /^\s{0,3}(?:[-*_]\s*){3,}$/;
const LIST_ITEM =
  /^\s*(?:>\s*)*(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/u;
const LINK_DEFINITION = /^\s{0,3}\[[^\]\n]+\]:\s*\S+.*$/;

/** Budget-pause and pause-record plumbing that never belongs in speech. */
const BUDGET_BOOKKEEPING = [
  /\bbudget[- ]?(?:monitor|watcher|guard)s?\b/i,
  /\bbudget[- ]paus(?:e|es|ed|ing)\b/i,
  /\bpaus(?:e|es|ed|ing)\b[^.!?]*\b(?:by|due to|because of) (?:the |a |its |their )?budget\b/i,
];
const PAUSE_RECORD = /\bpause[- ]?(?:record|entry|entries|marker|log)s?\b/i;
/** A budget clause that tells the user what to do is a blocker, not bookkeeping. */
const ACTIONABLE =
  /\b(?:you (?:need|must|should|can|may)|please|raise|increase|approve|confirm|to continue)\b/i;
const LEADING_CONJUNCTION = /^(?:and|but|so|then|which|while)\s+/i;

function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

/** Ends a list item or table row so it reads as its own phrase. */
function asSpokenItem(text: string): string {
  const item = text.trim();
  if (!item) return '';
  return /[.!?؟۔…]$/u.test(item) ? item : `${item.replace(/[:;,،]+$/u, '')}.`;
}

/**
 * Keep list items and link labels in reading order. Raw captions can describe
 * table cells, while speech skips tables and pauses after headings.
 */
export function normalizeMarkdownStructure(
  text: string,
  mode: 'caption' | 'speech' = 'caption',
): string {
  const lines = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/^\s*(?:>\s*)+\[![\w-]+\]\s*/, '');
    if (line.includes('|') && TABLE_SEPARATOR.test(lines[i + 1] ?? '')) {
      const headers = tableCells(line);
      i++;
      while (i + 1 < lines.length && lines[i + 1].includes('|')) {
        i++;
        if (mode === 'speech') continue;
        const parts = tableCells(lines[i])
          .map((cell, column) => {
            const header = headers[column];
            if (!cell) return '';
            return header && header !== cell ? `${header}: ${cell}` : cell;
          })
          .filter(Boolean);
        out.push(asSpokenItem(parts.join(', ')));
      }
      continue;
    }
    if (
      (line.includes('|') && TABLE_SEPARATOR.test(line)) ||
      HORIZONTAL_RULE.test(line) ||
      LINK_DEFINITION.test(line)
    )
      continue;
    const heading = mode === 'speech' && HEADING.exec(line);
    if (heading) {
      out.push(asSpokenItem(heading[1]));
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      out.push(asSpokenItem(item[1]));
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      if (mode === 'speech') continue;
      out.push(asSpokenItem(tableCells(line).filter(Boolean).join(', ')));
      continue;
    }
    out.push(line.replace(/^\s*(?:>\s?)+/, ''));
  }
  return out
    .join('\n')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/\[([^\]\n]+)\]\[[^\]\n]*\]/g, '$1')
    .replace(/<(?:https?:\/\/|www\.)[^>\s]*>/gi, ' ');
}

function isBookkeeping(clause: string): boolean {
  if (PAUSE_RECORD.test(clause)) return true;
  return (
    BUDGET_BOOKKEEPING.some((pattern) => pattern.test(clause)) &&
    !ACTIONABLE.test(clause)
  );
}

/** Keeps the parts of a bookkeeping clause joined by a conjunction that are not bookkeeping. */
function splitConjoined(clause: string): string[] {
  if (!isBookkeeping(clause)) return [clause];
  return clause
    .split(/\s+(?:and|but|so|while|then)\s+/i)
    .filter(
      (part) => !isBookkeeping(part) && part.trim().split(/\s+/).length >= 3,
    );
}

function dropBookkeepingClauses(sentence: string): string {
  if (!isBookkeeping(sentence)) return sentence;
  const end = /[.!?؟۔]$/u.exec(sentence)?.[0] ?? '';
  const body = end ? sentence.slice(0, -1) : sentence;
  const kept = body
    .split(/\s*[,;:]\s+|\s+[—–-]\s+/)
    .flatMap(splitConjoined)
    .map((clause) => clause.trim())
    .filter(Boolean);
  if (kept.length === 0) return '';
  kept[0] = kept[0].replace(LEADING_CONJUNCTION, '');
  if (/^\p{Lu}/u.test(sentence))
    kept[0] = kept[0].charAt(0).toUpperCase() + kept[0].slice(1);
  return `${kept.join(', ')}${end || '.'}`;
}

/** Drops budget-pause and pause-record bookkeeping, keeping neighbouring outcomes. */
function dropBookkeeping(text: string): string {
  return text
    .split(/(?<=[.!?؟۔])\s+/u)
    .map(dropBookkeepingClauses)
    .filter(Boolean)
    .join(' ');
}

function stripUnifiedDiff(text: string): string {
  let inDiff = false;
  return text
    .split('\n')
    .map((line) => {
      if (/^(?:diff --git |--- a\/|\+\+\+ b\/|@@ .*@@)/.test(line)) {
        inDiff = true;
        return '';
      }
      if (inDiff) {
        if (!line.trim()) {
          inDiff = false;
          return '';
        }
        if (/^(?:index [0-9a-f]+|[ +\\-])/.test(line)) return '';
        inDiff = false;
      }
      return line;
    })
    .join('\n');
}

// Strip multiline content before looking for blank lines inside the reply.
function removeNonProse(text: string): string {
  return stripUnifiedDiff(text.replace(/\r\n?/g, '\n'))
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/g, ' ')
    .replace(/<tool_(?:call|result)>[\s\S]*?<\/tool_(?:call|result)>/gi, ' ')
    .replace(
      /^[ \t]*(?:Tool (?:call|result):|(?:Calling|Called) tool:).*$/gim,
      ' ',
    )
    .replace(/(`+)[^`]*?\1/g, ' ')
    .replace(/^[ \t]*(?:const|let|var)\s+\w+\s*=[^\n]*/gm, ' ');
}

// Drop the whole location, keeping sentence punctuation for chunking.
const QUOTED_PATH = /(["'])(?:[a-z]:[\\/]|[~/\\]|\.{1,2}[/\\])[^"'\n]+\1/gi;
const LOCATION =
  /(?:\b[a-z][\w+.-]*:\/\/|\bwww\.|[a-z]:[\\/]|(?<![\p{L}\p{M}\p{N}_.-])[~.\p{L}\p{M}\p{N}_-]*[\\/])\S+/giu;
const PATH_PREFIX = /^(?:[a-z][\w+.-]*:\/\/|www\.|[a-z]:\/|(?:~|\.{1,2})?\/)/i;
const DIRECTORY =
  /(?:^|\/)(?:\.ptah|apps|libs|src|specs|node_modules|dist|packages|scripts|tests)\//i;

function dropLocation(token: string): string {
  // Bare slash pairs can be ordinary prose in any language.
  if (
    !token.includes('\\') &&
    !PATH_PREFIX.test(token) &&
    !DIRECTORY.test(token) &&
    !/\.[a-z0-9]+\b/i.test(token)
  )
    return token;
  return token.match(/[.!?؟۔…،,;:]+$/u)?.[0] ?? ' ';
}

function sanitize(text: string): string {
  const clean = dropBookkeeping(
    normalizeMarkdownStructure(text, 'speech')
      .replace(QUOTED_PATH, ' ')
      .replace(LOCATION, dropLocation)
      .replace(
        /\b[\w.-]+\.(?:tsx?|jsx?|json|md|txt|py|pdf|html|css|ya?ml|csv|log)\b/gi,
        ' ',
      )
      .replace(/\bTASK_\d+_\d+_[\w-]+\b/gi, ' ')
      .replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi, ' ')
      .replace(/\b(?=[\da-f]*\d)(?=[\da-f]*[a-f])[\da-f]{7,40}\b/gi, ' ')
      .replace(/\b(?:sk|pk|rk)[_-](?:live|test)[_-][A-Za-z0-9_-]{12,}\b/g, ' ')
      .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, ' ')
      .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, ' ')
      .replace(/\b[A-Za-z0-9_-]{32,}\b/g, ' ')
      .replace(/\b(?=[\w-]*\d)[\w-]{16,}\b/g, ' ')
      .replace(/\*+|~~|(?<!\w)_+|_+(?!\w)/g, '')
      .replace(/\s+/g, ' ')
      .replace(/([.!?؟۔…])\s+[.!?؟۔…]+(?=\s|$)/gu, '$1')
      .replace(/\s+([.!?؟۔…،,;:])/gu, '$1')
      .replace(/^[.!?؟۔…،,;:\s]+/u, '')
      .trim(),
  );
  return /[\p{L}\p{N}]/u.test(clean) ? clean : '';
}

function completeSentences(text: string, kind: SpokenTextKind): string {
  const limit = kind === 'status' ? 180 : 1200;
  if (text.length <= limit) return text;
  let end = 0;
  for (const match of text.matchAll(SENTENCE_END)) {
    const next = match.index + 1;
    if (next > limit) {
      if (!end && kind === 'status') end = next;
      break;
    }
    end = next;
  }
  return end ? text.slice(0, end) : text;
}

/** An authored spoken reply is never shortened. Only inferred prose has a budget. */
export function toSpokenText(
  text: string,
  kind: SpokenTextKind = 'reply',
): string {
  const spoken = kind === 'reply' && firstSpokenComment(text);
  if (spoken) return sanitize(removeNonProse(spoken));

  const prose = removeNonProse(text);
  if (kind === 'status') return completeSentences(sanitize(prose), kind);
  for (const paragraph of prose.split(/\n[ \t]*\n/)) {
    if (HEADING.test(paragraph.trim())) continue;
    const clean = sanitize(paragraph);
    if (clean) return completeSentences(clean, kind);
  }
  return '';
}

/** Cleans a single authored spoken block or chunk (no code, paths, bookkeeping or secrets). */
export function cleanSpokenChunk(text: string): string {
  return sanitize(removeNonProse(text.trim()));
}

/**
 * Every authored `<!-- spoken -->` block of a reply, in order, each cleaned
 * like a single spoken reply (no code, paths or secrets). A reply that needs
 * tools carries an opening block before its first tool call and a closing
 * block with the result. Only authored blocks count
 * ({@link authoredSpokenDirectives}): a marker quoted in inline code, a
 * blockquote or prose is never one. A fenced example is used only when it is
 * the sole marker of the reply; `fencedFallback: false` ignores it always, so
 * a live stream never speaks a quoted example. An unclosed block is never a
 * block.
 */
export function spokenBlocks(
  text: string,
  { fencedFallback = true }: { fencedFallback?: boolean } = {},
): string[] {
  return selectSpokenDirectives(text, fencedFallback)
    .map((match) => cleanSpokenChunk(match.content))
    .filter((block) => block.length > 0);
}

/**
 * The last complete spoken block that follows prose on its own line, as in
 * `All checks passed. <!-- spoken: The build is green. -->`. It is not an
 * authored block, so it is never spoken: a quoted example must not be read
 * aloud. Callers show it as a caption, so a result that the model wrote in the
 * wrong place is not lost. Blocks in code and in blockquotes do not count, and
 * neither does one that a valid block follows. Empty when there is none.
 */
export function ignoredSpokenBlock(text: string): string {
  if (!text.includes('<!--')) return '';
  const authored = authoredSpokenDirectives(text, {
    allowUnboundedTail: false,
  }).filter((match) => match.complete);
  const starts = new Set(authored.map((match) => match.start));
  // A valid block after it is the result; a quoted example before it is not.
  const lastEnd = Math.max(-1, ...authored.map((match) => match.end));
  const spans = inlineCodeSpans(text);
  const ignored = scanSpokenDirectives(text, { allowUnboundedTail: false })
    .filter((match) => {
      if (!match.complete || match.fenced || starts.has(match.start))
        return false;
      if (match.start < lastEnd || inSpans(spans, match.start)) return false;
      const lineStart = text.lastIndexOf('\n', match.start - 1) + 1;
      const before = text.slice(lineStart, match.start);
      return /[^\s>]/.test(before) && !before.trimStart().startsWith('>');
    })
    .at(-1);
  return ignored ? cleanSpokenChunk(ignored.content) : '';
}

/** Longest reply excerpt shown as a caption when the reply is not spoken. */
export const REPLY_EXCERPT_MAX_CHARS = 160;

/**
 * First prose sentence of an assistant reply, for the stage caption when no
 * speech plays. Code, diffs, tool output and secrets are dropped as for speech.
 */
export function replyExcerpt(
  text: string,
  max = REPLY_EXCERPT_MAX_CHARS,
): string {
  // A reply with an opening and a closing block is summed up by its result.
  const blocks = spokenBlocks(text);
  const prose = blocks.length
    ? (blocks.at(-1) ?? '')
    : toSpokenText(text, 'reply');
  if (!prose) return '';
  const end = prose.search(SENTENCE_END);
  const sentence = (end < 0 ? prose : prose.slice(0, end + 1)).trim();
  if (sentence.length <= max) return sentence;
  return `${sentence.slice(0, max - 1).trimEnd()}…`;
}
