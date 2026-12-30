import { z } from 'zod';
import type { CronToolTraceEntry } from '@ptah-extension/shared';
import { CronJobValidationError } from './errors';

export const requiredOutputsSchema = z
  .array(
    z.discriminatedUnion('kind', [
      z
        .object({
          kind: z.literal('file'),
          path: z
            .string()
            .min(1)
            .max(500)
            .refine(
              (path) =>
                !/^(?:[a-z]:|[\\/])/i.test(path) &&
                !path.split(/[\\/]/).includes('..'),
              'file output path must be relative and cannot contain parent segments',
            )
            .describe(
              'Workspace-relative file path (no ".." segments) that must be non-empty and updated during the run.',
            ),
        })
        .describe(
          'Require a non-empty file in the workspace updated during the run.',
        ),
      z
        .object({
          kind: z.literal('verdict'),
          // Result lines are trimmed before matching: a line matches when it
          // equals the marker or starts with the marker followed by whitespace
          // or ':', so a marker with outer whitespace or a line break could
          // never match.
          marker: z
            .string()
            .min(1)
            .max(200)
            .refine(
              (marker) => marker === marker.trim() && !/[\r\n]/.test(marker),
              'verdict marker must be one line with no leading or trailing whitespace',
            )
            .describe(
              "One-line marker with no outer whitespace. Matches a trimmed line equal to marker or starting with marker plus whitespace or ':' (e.g. 'PREP-DONE: 13/13 scheduled' matches 'PREP-DONE'; 'PREP-DONEX' does not). Text after the marker is not inspected, so use a pass-only token.",
            ),
        })
        .describe(
          "Require a trimmed final-response line equal to marker or starting with marker plus whitespace or ':'.",
        ),
    ]),
  )
  .max(20)
  .describe(
    'Required outputs for a run to succeed: non-empty workspace files or verdict marker lines.',
  );

export function parseRequiredOutputs(value: unknown) {
  const parsed = requiredOutputsSchema.optional().safeParse(value);
  if (!parsed.success) {
    throw new CronJobValidationError('requiredOutputs', parsed.error.message, {
      cause: parsed.error,
    });
  }
  return parsed.data;
}

export const missingOutputsSchema = z.array(z.string());

/**
 * `job_runs.tool_trace` (issue #1687): the bounded tool-call record the
 * runner writes, as JSON. A row written by an older build has no column
 * value; a malformed one is reported on read and treated as absent.
 */
export const toolTraceSchema: z.ZodType<CronToolTraceEntry[]> = z.array(
  z.object({
    tool: z.string(),
    toolUseId: z.string().optional(),
    input: z.string().optional(),
    result: z.string().optional(),
    isError: z.boolean().optional(),
  }),
);

export function readOutputJson<T>(
  raw: string | null,
  schema: z.ZodType<T>,
  onInvalid: () => void,
): T | null {
  if (raw === null || raw === undefined) return null;
  try {
    return schema.parse(JSON.parse(raw));
  } catch {
    // degradation-audit: reported - malformed historical data is logged on read.
    onInvalid();
    return null;
  }
}
