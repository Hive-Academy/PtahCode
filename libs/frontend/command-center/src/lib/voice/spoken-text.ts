export type SpokenTextKind = 'reply' | 'status';

const CUE = ' See text for the rest';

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
  return /[.!?؟۔…:;,]$/u.test(item) ? item : `${item}.`;
}

/**
 * Rewrites Markdown structure for listening: list and quote markers, table
 * separators, horizontal rules and link destinations go; item text, table
 * cells (paired with their headers) and link labels stay in reading order.
 */
export function normalizeMarkdownStructure(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes('|') && TABLE_SEPARATOR.test(lines[i + 1] ?? '')) {
      const headers = tableCells(line);
      i++;
      while (i + 1 < lines.length && lines[i + 1].includes('|')) {
        i++;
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
    const item = LIST_ITEM.exec(line);
    if (item) {
      out.push(asSpokenItem(item[1]));
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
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

/** Returns only safe, short assistant prose for speech. The original text is untouched. */
export function toSpokenText(
  text: string,
  kind: SpokenTextKind = 'reply',
): string {
  const limit = kind === 'status' ? 180 : 600;
  const prose = stripUnifiedDiff(text)
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/<tool_(?:call|result)>[\s\S]*?<\/tool_(?:call|result)>/gi, ' ')
    .replace(
      /^\s*(?:Tool (?:call|result):|(?:Calling|Called) tool:).*$/gim,
      ' ',
    );
  const clean = dropBookkeeping(
    normalizeMarkdownStructure(prose)
      .replace(/https?:\/\/\S+|www\.\S+/gi, ' ')
      .replace(/\b(?:sk|pk|rk)[_-](?:live|test)[_-][A-Za-z0-9_-]{12,}\b/g, ' ')
      .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, ' ')
      .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, ' ')
      .replace(/\b[A-Za-z0-9_-]{32,}\b/g, ' ')
      .replace(/`[^`]*`/g, ' ')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/\*\*|~~|(?<!\w)\*(?!\s)/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
  );

  if (!clean) return '';
  let count = 0;
  let sentenceEnd = clean.length;
  for (let i = 0; i < clean.length; i++) {
    if (
      /[.!?؟۔]/u.test(clean[i]) &&
      (i === clean.length - 1 || /\s/.test(clean[i + 1]))
    ) {
      count++;
      if (count === 4) {
        sentenceEnd = i + 1;
        break;
      }
    }
  }
  const cut = Math.min(limit, sentenceEnd);
  if (clean.length <= cut) return clean;
  const prefix = clean.slice(0, Math.max(0, limit - CUE.length));
  const bounded = prefix
    .slice(0, Math.min(prefix.length, sentenceEnd))
    .trimEnd();
  return `${bounded}${CUE}`;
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
  const prose = toSpokenText(text, 'reply');
  if (!prose) return '';
  const end = prose.search(/[.!?؟۔](?:\s|$)/u);
  const sentence = (end < 0 ? prose : prose.slice(0, end + 1)).trim();
  if (sentence.length <= max) return sentence;
  return `${sentence.slice(0, max - 1).trimEnd()}…`;
}
