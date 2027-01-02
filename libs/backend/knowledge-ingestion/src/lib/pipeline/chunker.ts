/**
 * Heading and section chunking, plus deterministic classification (batch B5a).
 *
 * Chunks follow the document's own headings rather than a fixed window: a
 * citation has to open at something a reader recognises, and "section 3,
 * Install the client" is that, while "characters 4000 to 5200" is not. A
 * section longer than the budget is split at paragraph boundaries, keeping its
 * heading and section path on every part, so a split never costs a citation
 * its anchor.
 *
 * Classification is deterministic rules only (U8: zero model calls in
 * preparation). The rules are intentionally conservative — unmatched text
 * stays `unclassified` rather than being guessed into a capability — because
 * the review screen lets the user fix a label, and a wrong label that looks
 * confident is worse than an honest blank.
 */
import {
  type KnowledgeBinding,
  KNOWLEDGE_DECISION_AREAS,
  type KnowledgeDecisionArea,
} from '@ptah-extension/knowledge-contracts';
import { DERIVED_LIMITS, shorten, type ChargeChunk } from './derived-limits';

/** Target tokens per chunk. Mirrors the memory chunker's order of magnitude. */
export const TARGET_CHUNK_TOKENS = 320;

/** A section longer than this is split; shorter ones stay whole. */
export const MAX_CHUNK_TOKENS = 512;

export interface ChunkDraft {
  readonly ord: number;
  readonly heading: string;
  /** `/Parent/Child` of the headings above this text, shortened when long. */
  readonly sectionPath: string;
  readonly anchor: string;
  readonly text: string;
  readonly tokenCount: number;
}

/**
 * Token count without a tokenizer round-trip per chunk.
 *
 * `gpt-tokenizer` is a declared dependency and is used for the injection
 * budget, where exactness matters because a ceiling is enforced. Here the count
 * only decides where to split, so a stable approximation (one token per four
 * characters, the usual English ratio) is enough and keeps preparation fast
 * over thousands of sections. The constant is named so the choice is visible.
 */
export const CHARACTERS_PER_TOKEN = 4;

export function approximateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / CHARACTERS_PER_TOKEN));
}

/** GitHub-style anchor, so a citation can open at the heading. */
export function headingAnchor(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
}

interface Section {
  readonly heading: string;
  readonly sectionPath: string;
  readonly text: string;
}

/**
 * Splits Markdown-ish text into sections by ATX heading.
 *
 * One section at a time, so a caller that enforces a limit can stop before the
 * rest of the text is worked on.
 */
export function* splitSections(text: string): Generator<Section> {
  const stack: { level: number; heading: string }[] = [];
  let heading = '';
  let buffer: string[] = [];

  // A heading without text of its own is only a parent of what follows.
  const flush = (): readonly Section[] => {
    const body = buffer.join('\n').trim();
    buffer = [];
    if (body.length === 0) return [];
    return [
      {
        heading: heading || '(no heading)',
        sectionPath: shorten(
          '/' + stack.map((entry) => entry.heading).join('/'),
          DERIVED_LIMITS.sectionPathChars,
        ),
        text: body,
      },
    ];
  };

  for (const line of text.split('\n')) {
    const match = /^(#{1,6})\s+(.*)$/.exec(line);
    if (match) {
      yield* flush();
      const level = match[1].length;
      heading = shorten(match[2].trim(), DERIVED_LIMITS.headingChars);
      while (stack.length > 0 && stack[stack.length - 1].level >= level) {
        stack.pop();
      }
      stack.push({ level, heading });
      continue;
    }
    buffer.push(line);
  }
  yield* flush();
}

/** One piece of a section and the text that joins it to the piece before. */
interface Unit {
  readonly text: string;
  readonly joiner: string;
}

/**
 * Breaks a paragraph that is itself over the ceiling.
 *
 * A reference list or a pasted table has no blank line in it, so splitting at
 * paragraphs alone left one chunk of thousands of tokens. The embedding model
 * pads a batch to its longest text, so one such chunk made a whole batch large
 * enough to abort the local worker. Lines come first, and a single line that is
 * still too long is cut at whitespace.
 */
function splitOversized(paragraph: string): readonly Unit[] {
  if (approximateTokens(paragraph) <= MAX_CHUNK_TOKENS) {
    return [{ text: paragraph, joiner: '\n\n' }];
  }
  const limit = TARGET_CHUNK_TOKENS * CHARACTERS_PER_TOKEN;
  const units: Unit[] = [];
  for (const line of paragraph.split('\n')) {
    let rest = line;
    while (approximateTokens(rest) > MAX_CHUNK_TOKENS) {
      const space = rest.lastIndexOf(' ', limit);
      const cut = space > 0 ? space : limit;
      units.push({ text: rest.slice(0, cut), joiner: '\n' });
      rest = rest.slice(cut).trimStart();
    }
    if (rest.length > 0) units.push({ text: rest, joiner: '\n' });
  }
  // The first piece starts a new paragraph.
  return units.map((unit, index) =>
    index === 0 ? { ...unit, joiner: '\n\n' } : unit,
  );
}

/** Splits one over-long section at paragraph boundaries. */
function splitLongText(text: string): readonly string[] {
  if (approximateTokens(text) <= MAX_CHUNK_TOKENS) return [text];
  const units = text.split(/\n{2,}/).flatMap(splitOversized);
  const parts: string[] = [];
  let current = '';
  let tokens = 0;
  for (const unit of units) {
    const cost = approximateTokens(unit.text);
    if (tokens > 0 && tokens + cost > TARGET_CHUNK_TOKENS) {
      parts.push(current);
      current = '';
      tokens = 0;
    }
    current = tokens === 0 ? unit.text : current + unit.joiner + unit.text;
    tokens += cost;
  }
  if (current.length > 0) parts.push(current);
  return parts;
}

/** `charge` is called for each chunk before it is kept, and stops by throwing. */
export function chunkDocument(
  text: string,
  charge?: ChargeChunk,
): readonly ChunkDraft[] {
  const drafts: ChunkDraft[] = [];
  let ord = 0;
  for (const section of splitSections(text)) {
    const anchor = headingAnchor(section.heading);
    const labelBytes = Buffer.byteLength(
      section.heading + section.sectionPath + anchor,
    );
    for (const part of splitLongText(section.text)) {
      charge?.(labelBytes, Buffer.byteLength(part));
      drafts.push({
        ord,
        heading: section.heading,
        sectionPath: section.sectionPath,
        anchor,
        text: part,
        tokenCount: approximateTokens(part),
      });
      ord += 1;
    }
  }
  return drafts;
}

// ---------------------------------------------------------------------------
// Deterministic classification
// ---------------------------------------------------------------------------

/**
 * Vendor names that make a passage vendor-specific.
 *
 * A short, explicit list, because a guessed vendor label releases material the
 * decision gate should have withheld. Unmatched text keeps `neutral`.
 */
const VENDOR_TERMS: Readonly<Record<string, readonly string[]>> = {
  auth0: ['auth0'],
  clerk: ['clerk.dev', 'clerk.com', 'clerkjs'],
  cognito: ['cognito'],
  firebase: ['firebase auth', 'firebase authentication'],
  keycloak: ['keycloak'],
  okta: ['okta'],
  stripe: ['stripe'],
  paddle: ['paddle.com', 'paddlejs'],
  chargebee: ['chargebee'],
};

/**
 * Class-level terms: they name a CLASS of solution, not a product. A passage
 * that discusses "row-level security" applies to every database that has it.
 */
const CLASS_TERMS: readonly string[] = [
  'row-level security',
  'schema per tenant',
  'database per tenant',
  'shared schema',
  'oidc',
  'oauth2',
  'saml',
  'jwt',
  'usage-based pricing',
  'seat-based pricing',
];

/**
 * Keywords that map a passage to one Stage A decision area.
 *
 * Exported because the decision gate matches a QUESTION to an area with the
 * same table (batch B8). One vocabulary for both sides is the point: a question
 * matched by words the corpus was never classified by would look up a decision
 * for material that cannot answer it.
 */
export const CAPABILITY_TERMS: Readonly<
  Record<KnowledgeDecisionArea, readonly string[]>
> = {
  'tenancy-model': [
    'tenant',
    'tenancy',
    'multi-tenant',
    'single-tenant',
    'row-level security',
  ],
  authentication: [
    'authentication',
    'auth',
    'login',
    'sign-in',
    'oidc',
    'oauth',
    'saml',
    'jwt',
    'session token',
  ],
  'billing-model': [
    'billing',
    'pricing',
    'subscription',
    'invoice',
    'metering',
    'usage-based',
    'seat-based',
  ],
};

export interface Classification {
  /** A decision area, or `unclassified` when no rule matched. */
  readonly capability: string;
  readonly binding: KnowledgeBinding;
  readonly vendors: readonly string[];
  readonly classes: Readonly<Record<string, string>>;
  /** `mixed` passages are stored but withheld from search. */
  readonly isSearchable: boolean;
}

/**
 * Classifies one passage by explicit metadata first, then by keywords.
 *
 * `frontMatter` wins: a document that declares its capability is stating a
 * fact, while a keyword match is a guess.
 */
export function classifyPassage(
  text: string,
  frontMatter: Readonly<Record<string, string>> = {},
): Classification {
  const haystack = text.toLowerCase();

  const vendors = Object.entries(VENDOR_TERMS)
    .filter(([, terms]) => terms.some((term) => haystack.includes(term)))
    .map(([vendor]) => vendor);
  const classTerms = CLASS_TERMS.filter((term) => haystack.includes(term));

  const declared = frontMatter['capability'];
  const matchedAreas = (
    Object.entries(CAPABILITY_TERMS) as [
      KnowledgeDecisionArea,
      readonly string[],
    ][]
  ).filter(([, terms]) => terms.some((term) => haystack.includes(term)));

  const capability =
    declared &&
    KNOWLEDGE_DECISION_AREAS.includes(declared as KnowledgeDecisionArea)
      ? declared
      : matchedAreas.length === 1
        ? matchedAreas[0][0]
        : 'unclassified';

  // A passage naming two or more vendors in the same breath is tagged `mixed`
  // and stays SEARCHABLE. An earlier draft withheld it, which had the rule
  // exactly backwards: a passage comparing a payment processor with a merchant
  // of record, or two auth products, is the single most useful thing a base can
  // say while that choice is still open. It is labelled "compares X and Y" so
  // the reader knows it weighs options rather than stating a settled one.
  const binding: KnowledgeBinding =
    vendors.length > 1
      ? 'mixed'
      : vendors.length === 1
        ? 'vendor-specific'
        : classTerms.length > 0
          ? 'class-bound'
          : 'neutral';

  return {
    capability,
    binding,
    vendors,
    classes: Object.fromEntries(classTerms.map((term) => [term, 'mentioned'])),
    // Classification never withholds. Only a document the USER excluded in
    // review, or one the quality gate dropped, stays out of search.
    isSearchable: true,
  };
}
