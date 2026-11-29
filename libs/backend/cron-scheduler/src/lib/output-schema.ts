import { z } from 'zod';
import { CronJobValidationError } from './errors';

export const requiredOutputsSchema = z
  .array(
    z.discriminatedUnion('kind', [
      z.object({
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
          ),
      }),
      z.object({
        kind: z.literal('verdict'),
        // Result lines are trimmed before the whole-line match, so a marker
        // with outer whitespace or a line break could never match.
        marker: z
          .string()
          .min(1)
          .max(200)
          .refine(
            (marker) => marker === marker.trim() && !/[\r\n]/.test(marker),
            'verdict marker must be one line with no leading or trailing whitespace',
          ),
      }),
    ]),
  )
  .max(20);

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
