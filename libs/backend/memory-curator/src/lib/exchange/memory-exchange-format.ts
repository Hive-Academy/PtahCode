/**
 * The memory section of the knowledge base export file.
 *
 * The receiver treats the section as untrusted input, so its whole shape is
 * decided here: strict objects, closed enums, and a cap on every text and
 * list. No field can say that a memory is already reviewed.
 */
import { z } from 'zod';
import type { MemoryKind, MemoryTier, MemoryType } from '../memory.types';

export const MEMORY_TIERS = [
  'core',
  'recall',
  'archival',
] as const satisfies readonly MemoryTier[];
export const MEMORY_KINDS = [
  'fact',
  'preference',
  'event',
  'entity',
] as const satisfies readonly MemoryKind[];
export const MEMORY_TYPES = [
  'bugfix',
  'feature',
  'decision',
  'discovery',
  'refactor',
  'change',
] as const satisfies readonly MemoryType[];

export const MEMORY_EXCHANGE_LIMITS = {
  items: 5_000,
  /** UTF-8 bytes of any one text: the content, a chunk, a summary field. */
  textBytes: 64 * 1024,
  chunksPerItem: 100,
  conceptsPerItem: 5,
  filesPerItem: 1_000,
  /** The cap of the whole file, so a section alone may not pass it either. */
  sectionBytes: 64 * 1024 * 1024,
} as const;

export type MemoryExchangeErrorCode = 'invalid' | 'too-large';

const DEFAULT_MESSAGES: Readonly<Record<MemoryExchangeErrorCode, string>> = {
  invalid:
    'The memories in this file are not valid, so they cannot be imported.',
  'too-large': 'The memories are larger than the limit of the export file.',
};

/**
 * A failure the user can read. The message is always a fixed sentence of this
 * library: it never holds file content or a path, so a host may show it as is.
 */
export class MemoryExchangeError extends Error {
  constructor(
    readonly code: MemoryExchangeErrorCode,
    message: string = DEFAULT_MESSAGES[code],
  ) {
    super(message);
    this.name = 'MemoryExchangeError';
  }
}

export function isWithinTextLimit(text: string): boolean {
  return Buffer.byteLength(text) <= MEMORY_EXCHANGE_LIMITS.textBytes;
}

const TEXT_TOO_LARGE = 'text-too-large';
const text = z.string().refine(isWithinTextLimit, { error: TEXT_TOO_LARGE });

/** True when every issue is a breached cap, so nothing else is wrong. */
function hasOnlyBreachedCaps(error: z.ZodError): boolean {
  return error.issues.every(
    (issue) => issue.code === 'too_big' || issue.message === TEXT_TOO_LARGE,
  );
}

/**
 * An array that is checked entry by entry and stops at the first bad one. A
 * plain `z.array` keeps an issue for every bad entry, so a small file could
 * use hundreds of times its size in memory.
 */
function listOf<T extends z.ZodType>(entry: T, max: number) {
  return z
    .array(z.unknown())
    .max(max)
    .transform((values, context) => {
      const entries: z.output<T>[] = [];
      for (const value of values) {
        const parsed = entry.safeParse(value);
        if (!parsed.success) {
          context.addIssue({
            code: 'custom',
            message: hasOnlyBreachedCaps(parsed.error)
              ? TEXT_TOO_LARGE
              : 'invalid-entry',
          });
          return z.NEVER;
        }
        entries.push(parsed.data);
      }
      return entries;
    });
}

const chunkSchema = z.strictObject({
  ord: z.number().int().nonnegative(),
  text,
});

const itemSchema = z.strictObject({
  /** File-local id (`m1`), never a database id. */
  ref: z.string().regex(/^m\d{1,6}$/),
  tier: z.enum(MEMORY_TIERS),
  kind: z.enum(MEMORY_KINDS),
  type: z.enum(MEMORY_TYPES),
  subject: text.nullable(),
  content: text,
  chunks: listOf(chunkSchema, MEMORY_EXCHANGE_LIMITS.chunksPerItem).refine(
    (chunks) => new Set(chunks.map((c) => c.ord)).size === chunks.length,
  ),
  salience: z.number(),
  decayRate: z.number(),
  request: text.nullable(),
  investigated: text.nullable(),
  learned: text.nullable(),
  completed: text.nullable(),
  nextSteps: text.nullable(),
  concepts: listOf(text, MEMORY_EXCHANGE_LIMITS.conceptsPerItem),
  /** Repository-relative only; the redaction drops any other path. */
  files: listOf(text, MEMORY_EXCHANGE_LIMITS.filesPerItem),
});

/**
 * The shape of a section. Parse untrusted input with
 * `validateMemoryExportSection`, which stops at the first bad item.
 */
export const MemoryExportSectionSchema = z.strictObject({
  /**
   * What the sender exported. Informational: an import uses the receiving
   * workspace, not this value.
   */
  scope: z.enum(['workspace', 'unscoped']),
  items: z.array(itemSchema).max(MEMORY_EXCHANGE_LIMITS.items),
});

export type MemoryExportItem = z.infer<typeof itemSchema>;
export type MemoryExportSection = z.infer<typeof MemoryExportSectionSchema>;

/** The section with its items counted, but not checked yet. */
const uncheckedSectionSchema = MemoryExportSectionSchema.extend({
  items: z.array(z.unknown()).max(MEMORY_EXCHANGE_LIMITS.items),
});

function parseOrThrow<T extends z.ZodType>(
  schema: T,
  raw: unknown,
): z.output<T> {
  const result = schema.safeParse(raw);
  if (result.success) return result.data;
  throw new MemoryExchangeError(
    hasOnlyBreachedCaps(result.error) ? 'too-large' : 'invalid',
  );
}

/**
 * Checks the shape only. A breached cap is `too-large`, all else `invalid`.
 * The first bad item decides, and no later item is checked.
 */
export function validateMemoryExportSection(raw: unknown): MemoryExportSection {
  const { scope, items } = parseOrThrow(uncheckedSectionSchema, raw);
  return { scope, items: items.map((item) => parseOrThrow(itemSchema, item)) };
}
