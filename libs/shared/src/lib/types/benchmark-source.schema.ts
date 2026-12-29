import { z } from 'zod';
import { OUTCOME_TASK_KINDS } from './lane-outcome.types';
import {
  BENCHMARK_EFFORTS,
  STRENGTH_TAGS,
  type Observation,
  type SourceDocument,
  type SourceEntry,
  type SourceRegistry,
} from './benchmark-source.types';

export const MAX_SOURCE_DOCUMENT_BYTES = 256 * 1024;
export const MAX_SOURCE_REGISTRY_BYTES = 1024 * 1024;
export const MAX_SOURCE_ROWS = 1000;
export const MAX_LOCAL_SOURCES = 8;

function fits(text: string, limit: number): boolean {
  return text.length <= limit && new TextEncoder().encode(text).length <= limit;
}

// Settings and RPC supply decoded objects. Bound work before traversing rows.
function boundedJson(limit: number) {
  return z.unknown().refine(
    (value) => {
      try {
        return fits(JSON.stringify(value), limit);
      } catch {
        // degradation-audit: reported - unserializable input is a validation refusal with a field path
        return false;
      }
    },
    { message: 'Invalid or oversized JSON', abort: true },
  );
}

function boundedArray<T extends z.ZodType>(item: T, limit: number) {
  return z
    .unknown()
    .refine((value) => Array.isArray(value) && value.length <= limit, {
      message: 'Invalid or oversized array',
      abort: true,
    })
    .pipe(z.array(item));
}

const identifier = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => value === value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value));
const date = z
  .string()
  .max(40)
  .pipe(z.union([z.iso.date(), z.iso.datetime({ offset: true })]));
const reference = z
  .string()
  .max(500)
  .regex(/^https:\/\/[^\s\\/\p{Cc}\p{Cf}][^\s\\\p{Cc}\p{Cf}]*$/iu)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      // degradation-audit: reported - an unparseable URL is a validation refusal with a field path
      return false;
    }
  });

export const ObservationSchema = z
  .strictObject({
    board: identifier,
    revision: identifier,
    reference,
    row: identifier,
    licenseId: identifier.max(64),
    asOf: date,
    fetchedAt: date,
    modelId: identifier,
    effort: z.enum([...BENCHMARK_EFFORTS, 'unspecified']),
    taskKind: z.enum(OUTCOME_TASK_KINDS),
    rank: z.number().finite().min(1),
    population: z.int().min(2),
    tags: boundedArray(z.enum(STRENGTH_TAGS), STRENGTH_TAGS.length).refine(
      (tags) => new Set(tags).size === tags.length,
      'Duplicate tags',
    ),
  })
  .refine((row) => row.rank <= row.population, {
    path: ['rank'],
    message: 'Rank exceeds population',
  })
  .refine((row) => Date.parse(row.asOf) <= Date.parse(row.fetchedAt), {
    path: ['asOf'],
    message: 'Publication follows retrieval',
  })
  .refine((row) => Date.parse(row.fetchedAt) <= Date.now(), {
    path: ['fetchedAt'],
    message: 'Future retrieval',
  }) satisfies z.ZodType<Observation>;

// Retrieval times and tag order may differ across mirrors of the same result.
function conflictingRow(
  rows: readonly Observation[],
  seen: Map<string, string>,
) {
  return rows.findIndex((row) => {
    const key = JSON.stringify([row.board, row.revision, row.row]);
    const signature = JSON.stringify({
      ...row,
      fetchedAt: undefined,
      tags: [...row.tags].sort(),
    });
    if (seen.has(key)) return seen.get(key) !== signature;
    seen.set(key, signature);
    return false;
  });
}

export const SourceDocumentSchema = boundedJson(MAX_SOURCE_DOCUMENT_BYTES)
  .pipe(
    z.strictObject({
      schemaVersion: z.literal(1),
      name: identifier,
      rows: boundedArray(ObservationSchema, MAX_SOURCE_ROWS),
    }),
  )
  .superRefine(({ rows }, ctx) => {
    const index = conflictingRow(rows, new Map());
    if (index >= 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['rows', index],
        message: 'Conflicting evidence',
      });
    }
  }) satisfies z.ZodType<SourceDocument>;

const controls = {
  enabled: z.boolean(),
  weight: z.number().finite().min(0.1).max(10),
};
const reservedIds = new Set(['ptah', '__proto__', 'constructor', 'prototype']);
export const SourceEntrySchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...controls,
    id: z.literal('ptah'),
    kind: z.literal('packaged'),
  }),
  z.strictObject({
    ...controls,
    kind: z.literal('local'),
    id: identifier
      .max(64)
      .regex(/^[a-z0-9._-]+$/)
      .refine((id) => !reservedIds.has(id.toLowerCase()), 'Reserved source id'),
    document: SourceDocumentSchema,
  }),
]) satisfies z.ZodType<SourceEntry>;

export const SourceRegistrySchema = boundedJson(MAX_SOURCE_REGISTRY_BYTES)
  .pipe(
    z.strictObject({
      version: z.literal(1),
      sources: boundedArray(SourceEntrySchema, 1 + MAX_LOCAL_SOURCES),
    }),
  )
  .superRefine(({ sources }, ctx) => {
    if (sources[0]?.kind !== 'packaged') {
      ctx.addIssue({
        code: 'custom',
        path: ['sources', 0],
        message: 'Packaged source must be first',
      });
    }
    const ids = new Set<string>();
    const rows = new Map<string, string>();
    sources.forEach((source, i) => {
      if (ids.has(source.id))
        ctx.addIssue({
          code: 'custom',
          path: ['sources', i, 'id'],
          message: 'Duplicate source',
        });
      ids.add(source.id);
      if (source.kind !== 'local') return;
      const j = conflictingRow(source.document.rows, rows);
      if (j >= 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['sources', i, 'document', 'rows', j],
          message: 'Conflicting evidence',
        });
      }
    });
  }) satisfies z.ZodType<SourceRegistry>;

/** Preview boundary. Check raw UTF-8 (including whitespace) before JSON.parse.
 * Return only schema paths, never parser excerpts, unknown keys or input values.
 */
export function parseSourceDocument(text: string): SourceDocument {
  if (!fits(text, MAX_SOURCE_DOCUMENT_BYTES))
    throw new Error('Source file exceeds 256 KiB');
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw new Error('Invalid source JSON');
  }
  const result = SourceDocumentSchema.safeParse(input);
  if (result.success) return result.data;
  const field = result.error.issues[0].path
    .map((key) => (typeof key === 'number' ? 'row ' + (key + 1) : String(key)))
    .join('.');
  throw new Error('Invalid source ' + (field || 'document'));
}
