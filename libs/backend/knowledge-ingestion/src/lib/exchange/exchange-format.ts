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
  documents: z.array(documentSchema).min(1).max(EXCHANGE_LIMITS.documents),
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
  links: z.array(exchangeLinkSchema).max(EXCHANGE_LIMITS.links),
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
    sources: z.array(sourceSchema).min(1).max(EXCHANGE_LIMITS.sources),
    concepts: z.array(conceptSchema).max(EXCHANGE_LIMITS.concepts),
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

/** The digest of the content: `{ base, memories }`, or `{ base }` alone. */
export function digestOfContent(
  content: Pick<KnowledgeExportFile, 'base' | 'memories'>,
): string {
  const { base, memories } = content;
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

/**
 * Reads an untrusted exchange file.
 *
 * The order of the checks is part of the contract: size, JSON, format marker,
 * version, schema, digest. A newer file must report its version, not a schema
 * failure that the newer format explains.
 */
export function parseKnowledgeExport(
  raw: string | Uint8Array,
): KnowledgeExportFile {
  const size =
    typeof raw === 'string' ? Buffer.byteLength(raw) : raw.byteLength;
  if (size > MAX_EXCHANGE_FILE_BYTES) {
    throw new KnowledgeExchangeError('too-large');
  }
  const value = parseJsonObject(raw);
  if (value['format'] !== KNOWLEDGE_EXCHANGE_FORMAT) {
    throw new KnowledgeExchangeError('not-a-knowledge-file');
  }
  assertSupportedVersion(value['formatVersion']);
  const file = validateExchangeFile(value);
  if (digestOfContent(file) !== file.integrity.digest) {
    throw new KnowledgeExchangeError('integrity');
  }
  return file;
}
