/**
 * The knowledge base exchange file, format version 1.
 *
 * One JSON document that a user sends to another user. The receiver treats it
 * as untrusted input, so everything about its shape is decided here: strict
 * objects, closed enums, and a cap on every string and list.
 *
 * `memories` is an optional section that another library owns and validates.
 * This library only carries it, and never reads or imports it.
 *
 * `integrity.digest` is the SHA-256 of the canonical (sorted-key) JSON of
 * `{ base, memories }` when `memories` is present, and of `{ base }` when it is
 * absent. It detects a damaged file. It is NOT a signature and proves nothing
 * about who wrote the file, which is why an import always stops at review.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  KNOWLEDGE_AGREEMENTS,
  KNOWLEDGE_BINDINGS,
  KNOWLEDGE_ORIGINS,
  KNOWLEDGE_SOURCE_KINDS,
} from '@ptah-extension/knowledge-contracts';
import { stripControlCharacters } from '../pipeline/extractors';

export const KNOWLEDGE_EXCHANGE_FORMAT = 'ptah-knowledge-base';
export const KNOWLEDGE_EXCHANGE_VERSION = 1;
export const MAX_EXCHANGE_FILE_BYTES = 64 * 1024 * 1024;

/**
 * The virtual root of an imported source. No folder exists behind it, so a
 * caller must not walk it: a restart would find no file and delete every
 * document.
 */
export const IMPORTED_SOURCE_ROOT_PREFIX = 'ptah-import:';

export function isImportedSourceRoot(rootPath: string): boolean {
  return rootPath.startsWith(IMPORTED_SOURCE_ROOT_PREFIX);
}

/** The caps of one file. */
export const EXCHANGE_LIMITS = {
  documentTextBytes: 5 * 1024 * 1024,
  sources: 200,
  documents: 20_000,
  concepts: 20_000,
  links: 100_000,
  /** Values of the `memories` section, whatever their shape. */
  memoryValues: 1_000_000,
  /**
   * Lists and objects of the whole file. The other caps allow about 1 281 000:
   * one for each memory value, two for each source, document, concept and link.
   */
  containers: 2_000_000,
  /** A name, a title, a slug, an anchor. */
  label: 1_000,
  /** A description, a reason, a note. */
  prose: 20_000,
  /** A path or a URL. */
  location: 4_096,
} as const;

export type KnowledgeExchangeErrorCode =
  | 'too-large'
  | 'not-a-knowledge-file'
  | 'unsupported-version'
  | 'invalid'
  | 'integrity'
  | 'nothing-to-export';

const DEFAULT_MESSAGES: Readonly<Record<KnowledgeExchangeErrorCode, string>> = {
  'too-large': 'The knowledge base file is larger than the limit of 64 MiB.',
  'not-a-knowledge-file': 'This is not a Ptah knowledge base file.',
  'unsupported-version':
    'This file uses a format version that this Ptah cannot read.',
  invalid: 'This knowledge base file is not valid, so it cannot be imported.',
  integrity:
    'This knowledge base file is damaged or was changed after the export.',
  'nothing-to-export':
    'This knowledge base has no stored source with a kept document, so there is nothing to export.',
};

/**
 * A failure the user can read. The message is always a fixed sentence of this
 * library: it never holds file content or a path, so a host may show it as is.
 */
export class KnowledgeExchangeError extends Error {
  constructor(
    readonly code: KnowledgeExchangeErrorCode,
    message: string = DEFAULT_MESSAGES[code],
  ) {
    super(message);
    this.name = 'KnowledgeExchangeError';
  }
}

/** A repository-relative path that cannot point outside its repository. */
export function isSafeRelativePath(path: string): boolean {
  const normalized = path.trim().replaceAll('\\', '/');
  return (
    normalized.length > 0 &&
    !/^(?:\/|~|[a-z][a-z0-9+.-]*:)/i.test(normalized) &&
    !normalized.split('/').includes('..')
  );
}

const calendarDate = z.iso.date();

/** The date when it exists in the calendar, else `null`. Year 0 does not. */
export function calendarDateOrNull(value: string | null): string | null {
  if (value === null || value.startsWith('0000')) return null;
  return calendarDate.safeParse(value).success ? value : null;
}

const label = z.string().max(EXCHANGE_LIMITS.label);
const requiredLabel = label.refine(
  (value) => stripControlCharacters(value).text.trim().length > 0,
);
const prose = z.string().max(EXCHANGE_LIMITS.prose);
const location = z.string().min(1).max(EXCHANGE_LIMITS.location);
const sourceRef = z.string().regex(/^s\d{1,6}$/);
const documentRef = z.string().regex(/^d\d{1,6}$/);
/**
 * An array that is checked entry by entry and stops at the first bad one. A
 * plain `z.array` keeps issues for every entry, so a small file of empty
 * objects would use a thousand times its size in memory.
 */
function listOf<T extends z.ZodType>(entry: T, max: number, min = 0) {
  return z
    .array(z.unknown())
    .min(min)
    .max(max)
    .transform((values, context) => {
      const entries: z.output<T>[] = [];
      for (const value of values) {
        const parsed = entry.safeParse(value);
        if (!parsed.success) {
          context.addIssue({ code: 'custom' });
          return z.NEVER;
        }
        entries.push(parsed.data);
      }
      return entries;
    });
}

const line = z.number().int().positive();

const documentSchema = z.strictObject({
  ref: documentRef,
  relativePath: location,
  title: label,
  sourceUrl: location.nullable(),
  origin: z.enum(KNOWLEDGE_ORIGINS),
  docDate: calendarDate.nullable(),
  docVersion: label.nullable(),
  text: z
    .string()
    .refine(
      (text) => Buffer.byteLength(text) <= EXCHANGE_LIMITS.documentTextBytes,
    ),
  // Only kept documents are exported, so no other verdict is legal here.
  review: z.strictObject({
    decision: z.literal('keep'),
    reason: prose.nullable(),
  }),
});

const sourceSchema = z.strictObject({
  ref: sourceRef,
  kind: z.enum(KNOWLEDGE_SOURCE_KINDS),
  title: label,
  sourceUrl: location.nullable(),
  capturedDate: calendarDate,
  revision: label.nullable(),
  documents: listOf(documentSchema, EXCHANGE_LIMITS.documents, 1),
});

const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

const explainsLinkSchema = z.strictObject({
  role: z.literal('explains'),
  sourceRef,
  documentRef,
  anchor: label,
  /**
   * Which passage under the anchor. Two sections can have one heading, and a
   * long section is several passages. Without it only a unique anchor resolves.
   */
  passage: z
    .strictObject({
      /** Position among all passages of the document, from 0. */
      ordinal: z.number().int().nonnegative(),
      /** SHA-256 of the redacted passage text. */
      digest: sha256Hex,
    })
    .optional(),
  conditions: prose.nullable(),
});

const implementsLinkSchema = z
  .strictObject({
    role: z.literal('implements'),
    sourceRef,
    filePath: location.refine(isSafeRelativePath),
    lineStart: line,
    lineEnd: line,
    commitSha: requiredLabel,
    codeLanguage: label.nullable(),
    conditions: prose.nullable(),
  })
  .refine((link) => link.lineEnd >= link.lineStart);

export const exchangeLinkSchema = z.union([
  explainsLinkSchema,
  implementsLinkSchema,
]);

const conceptSchema = z.strictObject({
  slug: requiredLabel,
  concept: requiredLabel,
  capability: requiredLabel,
  binding: z.enum(KNOWLEDGE_BINDINGS),
  whenNotToUse: prose.nullable(),
  agreement: z.enum(KNOWLEDGE_AGREEMENTS),
  agreementNote: prose.nullable(),
  links: listOf(exchangeLinkSchema, EXCHANGE_LIMITS.links),
});

function allUnique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

const baseSchema = z
  .strictObject({
    name: requiredLabel,
    description: prose.nullable(),
    sources: listOf(sourceSchema, EXCHANGE_LIMITS.sources, 1),
    concepts: listOf(conceptSchema, EXCHANGE_LIMITS.concepts),
  })
  .refine(
    ({ sources }) =>
      sum(sources.map((source) => source.documents.length)) <=
      EXCHANGE_LIMITS.documents,
  )
  .refine(
    ({ concepts }) =>
      sum(concepts.map((concept) => concept.links.length)) <=
      EXCHANGE_LIMITS.links,
  )
  // A repeated ref or slug would make one entry silently replace another.
  .refine(
    ({ sources, concepts }) =>
      allUnique(sources.map((source) => source.ref)) &&
      allUnique(concepts.map((concept) => concept.slug)) &&
      sources.every((source) =>
        allUnique(source.documents.map((document) => document.ref)),
      ),
  );

const fileSchema = z.strictObject({
  format: z.literal(KNOWLEDGE_EXCHANGE_FORMAT),
  formatVersion: z.literal(KNOWLEDGE_EXCHANGE_VERSION),
  exportedAt: calendarDate,
  integrity: z.strictObject({
    algorithm: z.literal('sha256'),
    digest: sha256Hex,
  }),
  embedding: z.strictObject({ policy: z.literal('reembed-locally') }),
  base: baseSchema,
  memories: z.unknown().optional(),
});

export type KnowledgeExportFile = Omit<
  z.infer<typeof fileSchema>,
  'memories'
> & {
  /** Not validated here. Its owner must parse it as untrusted input. */
  readonly memories?: unknown;
};
export type ExportedBase = KnowledgeExportFile['base'];
export type ExportedSource = ExportedBase['sources'][number];
export type ExportedDocument = ExportedSource['documents'][number];
export type ExportedConcept = ExportedBase['concepts'][number];
export type ExportedLink = ExportedConcept['links'][number];

/** Deeper JSON than any real section has. It would overflow the stack. */
const MAX_JSON_DEPTH = 64;

/** JSON with sorted keys, so the digest does not depend on key order. */
function canonicalJson(value: unknown, depth = 0): string {
  // Only the unvalidated `memories` section can reach this limit.
  if (depth > MAX_JSON_DEPTH) throw new KnowledgeExchangeError('invalid');
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item, depth + 1)).join(',')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const members = Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(
        ([key, member]) =>
          `${JSON.stringify(key)}:${canonicalJson(member, depth + 1)}`,
      );
    return `{${members.join(',')}}`;
  }
  return JSON.stringify(value);
}

/** The section is opaque here, so only its size can be judged. */
function assertMemoriesSize(memories: unknown): void {
  const waiting: unknown[] = [memories];
  let count = 0;
  while (waiting.length > 0) {
    const value = waiting.pop();
    if (typeof value !== 'object' || value === null) continue;
    const members: readonly unknown[] = Array.isArray(value)
      ? value
      : Object.values(value);
    count += members.length;
    if (count > EXCHANGE_LIMITS.memoryValues) {
      throw new KnowledgeExchangeError(
        'too-large',
        'The memories of this knowledge base file are larger than the limit.',
      );
    }
    for (const member of members) waiting.push(member);
  }
}

/** The digest of the content: `{ base, memories }`, or `{ base }` alone. */
export function digestOfContent(
  content: Pick<KnowledgeExportFile, 'base' | 'memories'>,
): string {
  const { base, memories } = content;
  assertMemoriesSize(memories);
  const covered = memories === undefined ? { base } : { base, memories };
  return createHash('sha256').update(canonicalJson(covered)).digest('hex');
}

/**
 * Checks a file against the full schema. Reports no detail, by design. The
 * exporter passes its own fixed `message`; the default one is about an import.
 */
export function validateExchangeFile(
  value: unknown,
  message?: string,
): KnowledgeExportFile {
  const parsed = fileSchema.safeParse(value);
  // The zod issues can quote file content, so they are dropped here.
  if (!parsed.success) throw new KnowledgeExchangeError('invalid', message);
  return parsed.data;
}

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const OPEN_LIST = 0x5b;
const OPEN_OBJECT = 0x7b;

/**
 * Counts the lists and objects without parsing. `JSON.parse` turns each `[]`
 * of three bytes into an object of many more, so a file below the size cap
 * could use gigabytes before the other counts run. Brackets inside a string are
 * text and are not counted: a base of code samples may hold any number of them.
 */
function assertContainerCount(raw: string | Uint8Array): void {
  // No byte of a multi-byte UTF-8 character equals one of these four codes.
  const codeAt =
    typeof raw === 'string'
      ? (index: number) => raw.charCodeAt(index)
      : (index: number) => raw[index];
  let count = 0;
  let inString = false;
  for (let index = 0; index < raw.length; index += 1) {
    const code = codeAt(index);
    if (code === QUOTE) {
      inString = !inString;
    } else if (inString) {
      // The escaped character cannot end the string.
      if (code === BACKSLASH) index += 1;
    } else if (code === OPEN_LIST || code === OPEN_OBJECT) {
      count += 1;
      if (count > EXCHANGE_LIMITS.containers) {
        throw new KnowledgeExchangeError(
          'too-large',
          'This knowledge base file has more entries than the limit.',
        );
      }
    }
  }
}

function parseJsonObject(raw: string | Uint8Array): Record<string, unknown> {
  let value: unknown;
  try {
    const text =
      typeof raw === 'string'
        ? raw
        : new TextDecoder('utf-8', { fatal: true }).decode(raw);
    value = JSON.parse(text);
  } catch {
    // Not UTF-8 or not JSON. The parser message quotes the content, so only the
    // fixed sentence is reported.
    throw new KnowledgeExchangeError('not-a-knowledge-file');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new KnowledgeExchangeError('not-a-knowledge-file');
  }
  return value as Record<string, unknown>;
}

function assertSupportedVersion(version: unknown): void {
  if (version === KNOWLEDGE_EXCHANGE_VERSION) return;
  if (
    typeof version !== 'number' ||
    !Number.isSafeInteger(version) ||
    version < KNOWLEDGE_EXCHANGE_VERSION
  ) {
    throw new KnowledgeExchangeError('invalid');
  }
  throw new KnowledgeExchangeError(
    'unsupported-version',
    `This file uses format version ${version}. This Ptah reads version ` +
      `${KNOWLEDGE_EXCHANGE_VERSION}. Update Ptah to import it.`,
  );
}

function listIn(holder: unknown, key: string): readonly unknown[] {
  if (typeof holder !== 'object' || holder === null) return [];
  const list: unknown = Reflect.get(holder, key);
  return Array.isArray(list) ? list : [];
}

/**
 * Counts the entries of the raw file, so an oversized one is refused before
 * any entry is checked. A list with the wrong shape is left to the schema.
 */
function assertCounts(base: unknown): void {
  const sources = listIn(base, 'sources');
  const concepts = listIn(base, 'concepts');
  const countIn = (holders: readonly unknown[], key: string): number =>
    sum(holders.map((holder) => listIn(holder, key).length));
  if (
    sources.length > EXCHANGE_LIMITS.sources ||
    concepts.length > EXCHANGE_LIMITS.concepts ||
    countIn(sources, 'documents') > EXCHANGE_LIMITS.documents ||
    countIn(concepts, 'links') > EXCHANGE_LIMITS.links
  ) {
    throw new KnowledgeExchangeError(
      'too-large',
      'This knowledge base file has more sources, documents, concepts or links than the limit.',
    );
  }
}

/**
 * Reads an untrusted exchange file.
 *
 * The order of the checks is part of the contract: size, number of lists and
 * objects, JSON, format marker, version, counts, schema, digest. A newer file
 * must report its version, not a schema failure that the newer format explains.
 */
export function parseKnowledgeExport(
  raw: string | Uint8Array,
): KnowledgeExportFile {
  const size =
    typeof raw === 'string' ? Buffer.byteLength(raw) : raw.byteLength;
  if (size > MAX_EXCHANGE_FILE_BYTES) {
    throw new KnowledgeExchangeError('too-large');
  }
  assertContainerCount(raw);
  const value = parseJsonObject(raw);
  if (value['format'] !== KNOWLEDGE_EXCHANGE_FORMAT) {
    throw new KnowledgeExchangeError('not-a-knowledge-file');
  }
  assertSupportedVersion(value['formatVersion']);
  assertCounts(value['base']);
  const file = validateExchangeFile(value);
  if (digestOfContent(file) !== file.integrity.digest) {
    throw new KnowledgeExchangeError('integrity');
  }
  return file;
}
