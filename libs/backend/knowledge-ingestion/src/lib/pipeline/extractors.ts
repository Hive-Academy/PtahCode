/**
 * Local extraction for Markdown, HTML and repository files (batch B5a).
 *
 * Everything here is deterministic, pure and offline: U8 puts preparation
 * entirely on the user's machine in version 1, and the honest way to guarantee
 * that is to have no client to call in the first place.
 *
 * **Why a hand-written HTML extractor.** The workspace declares no HTML
 * parser, and the corpus deliberately includes a page with unclosed `title`,
 * `head`, `h1`, `p`, `span` and `tr` elements. A strict parser either throws on
 * that page or silently swallows the body; a tolerant scanner returns the
 * visible text, which is what the pipeline needs. Adding a parser dependency
 * for a local-only path also widens the supply-chain surface of a privacy
 * feature, so the trade is deliberate, not an oversight.
 */
import { createHash } from 'node:crypto';
import type { KnowledgeOrigin } from '@ptah-extension/knowledge-contracts';

export interface ExtractedDocument {
  /** The visible text, normalised. Empty when the file carried none. */
  readonly text: string;
  readonly title: string;
  /** SHA-256 of the RAW bytes, so a re-sync compares files, not extractions. */
  readonly contentHash: string;
  readonly sourceUrl: string | null;
  readonly docDate: string | null;
  readonly docVersion: string | null;
  readonly origin: KnowledgeOrigin;
  /** `true` when the raw bytes were not valid UTF-8. */
  readonly hadInvalidBytes: boolean;
  /** `true` when a Markdown code fence never closed. */
  readonly hadUnterminatedFence: boolean;
  /** Control characters removed from the text. */
  readonly removedControlCharacters: number;
}

const ORIGINS: readonly KnowledgeOrigin[] = [
  'user-authored',
  'third-party',
  'ai-generated',
  'unknown',
];

export function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Decodes bytes, reporting whether they were valid UTF-8 rather than hiding it. */
export function decodeUtf8(bytes: Uint8Array): {
  readonly text: string;
  readonly valid: boolean;
} {
  try {
    return {
      text: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      valid: true,
    };
  } catch {
    // Lossy decode keeps whatever was readable. Degrading beats throwing: the
    // quality gate decides what to do with a damaged capture, and it can only
    // do that if extraction returns something.
    return { text: new TextDecoder('utf-8').decode(bytes), valid: false };
  }
}

// The rule exists to catch a control character written into a pattern by
// accident. Here they are the subject: this is the pattern that removes them,
// and the damaged-capture fixture contains them on purpose.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** Strips C0/C1 control characters except tab, newline and carriage return. */
export function stripControlCharacters(text: string): {
  readonly text: string;
  readonly removed: number;
} {
  let removed = 0;
  const cleaned = text.replace(CONTROL_CHARACTERS, () => {
    removed += 1;
    return '';
  });
  return { text: cleaned, removed };
}

function normaliseWhitespace(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function coerceOrigin(value: unknown): KnowledgeOrigin {
  return typeof value === 'string' && ORIGINS.includes(value as KnowledgeOrigin)
    ? (value as KnowledgeOrigin)
    : 'unknown';
}

/** `YYYY-MM-DD` only. An unparseable date is recorded as absent, never guessed. */
function coerceDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? value.trim() : null;
}

/**
 * Front matter, parsed without a dependency.
 *
 * Only the flat `key: value` subset the corpus uses, because that is all the
 * pipeline reads. A nested or malformed block yields no keys rather than an
 * error: front matter is metadata, and losing it must not lose the document.
 */
export function parseFrontMatter(text: string): {
  readonly data: Readonly<Record<string, string>>;
  readonly body: string;
} {
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (!match) return { data: {}, body: text };
  const data: Record<string, string> = {};
  for (const line of match[1].split('\n')) {
    const pair = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
    if (!pair) continue;
    const raw = pair[2].trim();
    // An unquoted YAML null (`null`, `~` or no value) means "no value". Keeping
    // it as the text "null" made citations show "null" as a source URL, and
    // stopped the `?? data['url']` fallbacks from running. A quoted "null" is a
    // real string and is kept.
    if (/^(?:null|~)?$/i.test(raw)) continue;
    data[pair[1].toLowerCase()] = raw.replace(/^["']|["']$/g, '');
  }
  return { data, body: text.slice(match[0].length) };
}

/** The first ATX heading, else the front-matter title, else the file name. */
function markdownTitle(
  body: string,
  data: Readonly<Record<string, string>>,
  relativePath: string,
): string {
  const heading = /^#\s+(.+)$/m.exec(body);
  if (heading) return heading[1].trim();
  if (data['title']) return data['title'];
  return relativePath.split('/').pop() ?? relativePath;
}

export function extractMarkdown(
  bytes: Uint8Array,
  relativePath: string,
): ExtractedDocument {
  const contentHash = sha256(bytes);
  const decoded = decodeUtf8(bytes);
  const stripped = stripControlCharacters(decoded.text);
  const { data, body } = parseFrontMatter(stripped.text);
  // An odd number of fences means one never closed. The text is kept either
  // way; the quality gate decides whether to trust it.
  const fenceCount = (body.match(/^```/gm) ?? []).length;
  return {
    text: normaliseWhitespace(body),
    title: markdownTitle(body, data, relativePath),
    contentHash,
    sourceUrl: data['source_url'] ?? data['url'] ?? null,
    docDate: coerceDate(data['date'] ?? data['doc_date']),
    docVersion: data['version'] ?? data['doc_version'] ?? null,
    origin: coerceOrigin(data['origin']),
    hadInvalidBytes: !decoded.valid,
    hadUnterminatedFence: fenceCount % 2 === 1,
    removedControlCharacters: stripped.removed,
  };
}

/**
 * Elements whose entire content is page chrome, not document text.
 *
 * `head` is here because `<title>` and `<meta>` are metadata: they are read
 * separately, and leaving them in the body made a page's title appear twice in
 * its own text — which, for two pages with different titles and identical
 * articles, also hid an exact-duplicate pair.
 */
const CHROME_ELEMENTS = [
  'script',
  'style',
  'noscript',
  'template',
  'head',
  'nav',
  'header',
  'footer',
  'aside',
  'form',
];

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
};

function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d{1,7});/g, (_, code: string) =>
      String.fromCodePoint(Number(code)),
    )
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    )
    .replace(/&([a-z]+);/gi, (whole, name: string) => {
      const value = ENTITIES[name.toLowerCase()];
      return value ?? whole;
    });
}

/**
 * Removes a chrome element and its content, closed or not.
 *
 * Two passes, and the order matters. The first removes well-formed
 * `<el>...</el>` pairs, requiring the closing tag. The second handles an
 * element that never closed, stopping at the next block-level opening tag so
 * it cannot swallow the rest of the page.
 *
 * A single pass with the closing tag and the block boundary as alternatives
 * does NOT work, and the synthetic corpus proves it: a non-greedy match takes
 * whichever alternative comes FIRST, so `<aside><h3>Related</h3>...</aside>`
 * ended at the `<h3>` and left the aside's text in the article. Losing a
 * little chrome text is harmless; keeping it is not.
 */
function removeChrome(html: string, element: string): string {
  const closed = new RegExp(
    `<${element}\\b[^>]*>[\\s\\S]*?</${element}\\s*>`,
    'gi',
  );
  const unclosed = new RegExp(
    `<${element}\\b[^>]*>[\\s\\S]*?(?=<(?:body|article|main|section|div|h[1-6]|p)\\b|$)`,
    'gi',
  );
  return html.replace(closed, ' ').replace(unclosed, ' ');
}

/** The `<title>` text, tolerating a missing closing tag. */
function htmlTitle(html: string, relativePath: string): string {
  const closed = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  if (closed) return decodeEntities(closed[1]).trim();
  const unclosed = /<title\b[^>]*>([^\n<]*)/i.exec(html);
  if (unclosed && unclosed[1].trim()) return decodeEntities(unclosed[1]).trim();
  const heading = /<h1\b[^>]*>([\s\S]*?)(?:<\/h1\s*>|<|$)/i.exec(html);
  if (heading && heading[1].trim()) return decodeEntities(heading[1]).trim();
  return relativePath.split('/').pop() ?? relativePath;
}

/** `<meta name="date">` / `content=` in either attribute order. */
function metaContent(html: string, name: string): string | null {
  const direct = new RegExp(
    `<meta\\b[^>]*name=["']${name}["'][^>]*content=["']([^"']*)["']`,
    'i',
  ).exec(html);
  if (direct) return direct[1];
  const reversed = new RegExp(
    `<meta\\b[^>]*content=["']([^"']*)["'][^>]*name=["']${name}["']`,
    'i',
  ).exec(html);
  return reversed ? reversed[1] : null;
}

export function extractHtml(
  bytes: Uint8Array,
  relativePath: string,
): ExtractedDocument {
  const contentHash = sha256(bytes);
  const decoded = decodeUtf8(bytes);
  const stripped = stripControlCharacters(decoded.text);
  const html = stripped.text;

  let body = html;
  for (const element of CHROME_ELEMENTS) body = removeChrome(body, element);
  body = body
    .replace(/<!--[\s\S]*?(-->|$)/g, ' ')
    // A block boundary becomes a blank line, so headings and paragraphs do not
    // run into each other once the tags are gone.
    .replace(
      /<\/(?:p|div|section|article|main|li|tr|h[1-6]|table)\s*>/gi,
      '\n\n',
    )
    .replace(
      /<(?:p|div|section|article|main|li|tr|h[1-6]|table|br)\b[^>]*>/gi,
      '\n\n',
    )
    .replace(/<[^>]*>/g, ' ')
    .replace(/<[^>]*$/g, ' ');

  return {
    text: normaliseWhitespace(decodeEntities(body).replace(/[ \t]{2,}/g, ' ')),
    title: htmlTitle(html, relativePath),
    contentHash,
    sourceUrl:
      metaContent(html, 'source_url') ?? metaContent(html, 'canonical'),
    docDate: coerceDate(metaContent(html, 'date')),
    docVersion: metaContent(html, 'version'),
    origin: coerceOrigin(metaContent(html, 'origin')),
    hadInvalidBytes: !decoded.valid,
    hadUnterminatedFence: false,
    removedControlCharacters: stripped.removed,
  };
}

/**
 * A repository file, read as text and never executed.
 *
 * Source files keep their whole text, including comments: a doc comment is
 * often the only prose explaining what the code does, and it is exactly what a
 * concept card wants to cite.
 */
export function extractRepositoryFile(
  bytes: Uint8Array,
  relativePath: string,
): ExtractedDocument {
  if (relativePath.toLowerCase().endsWith('.md')) {
    return extractMarkdown(bytes, relativePath);
  }
  const contentHash = sha256(bytes);
  const decoded = decodeUtf8(bytes);
  const stripped = stripControlCharacters(decoded.text);
  const firstDocComment = /\/\*\*\s*\n?\s*\*?\s*([^\n*]+)/.exec(stripped.text);
  return {
    text: stripped.text.replace(/\r\n?/g, '\n').trim(),
    title: firstDocComment
      ? firstDocComment[1].trim()
      : (relativePath.split('/').pop() ?? relativePath),
    contentHash,
    sourceUrl: null,
    docDate: null,
    docVersion: null,
    origin: 'user-authored',
    hadInvalidBytes: !decoded.valid,
    hadUnterminatedFence: false,
    removedControlCharacters: stripped.removed,
  };
}
