import { z } from 'zod';

/**
 * The single contract for one `usage_import_status` row (migration S0012):
 * the progress of one import collector. Every reader and writer of that table
 * parses through these schemas, and the types are derived from them.
 */

const safeInteger = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const importStateSchema = z.enum(['importing', 'caught-up', 'missing', 'error']);

export const importStatusRowSchema = z
  .object({
    sourceId: z.string().min(1),
    state: importStateSchema,
    /** Start of the covered import window; set once, never moved. */
    windowStartMs: safeInteger.nullable(),
    firstPassStartedAtMs: safeInteger.nullable(),
    /** Set when the collector first completes a discovery cycle; kept through later errors. */
    caughtUpAtMs: safeInteger.nullable(),
    /** Every source file was visited at least once after this time. */
    lastPassAtMs: safeInteger.nullable(),
    lastError: z.string().nullable(),
    malformedRecords: safeInteger,
    skippedRecords: safeInteger,
    updatedAtMs: safeInteger,
  })
  .strict();

/**
 * A status write. `state` is required; an omitted field keeps its stored value
 * (or its default on first insert), while an explicit `null` clears it.
 * Counts are absolute values, not increments.
 */
export const importStatusPatchSchema = z
  .object({
    state: importStateSchema,
    windowStartMs: safeInteger.nullable().optional(),
    firstPassStartedAtMs: safeInteger.nullable().optional(),
    caughtUpAtMs: safeInteger.nullable().optional(),
    lastPassAtMs: safeInteger.nullable().optional(),
    lastError: z.string().nullable().optional(),
    malformedRecords: safeInteger.optional(),
    skippedRecords: safeInteger.optional(),
  })
  .strict();

export type UsageImportState = z.infer<typeof importStateSchema>;
export type UsageImportStatus = z.infer<typeof importStatusRowSchema>;
export type UsageImportStatusPatch = z.infer<typeof importStatusPatchSchema>;
