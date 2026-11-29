import { z } from 'zod';
import type { Logger } from '@ptah-extension/vscode-core';

export const requiredOutputsSchema = z
  .array(
    z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('file'), path: z.string().min(1).max(500) }),
      z.object({
        kind: z.literal('verdict'),
        marker: z.string().min(1).max(200),
      }),
    ]),
  )
  .max(20);

export const missingOutputsSchema = z.array(z.string());

export function readOutputJson<T>(
  raw: string | null,
  schema: z.ZodType<T>,
  logger: Logger,
  column: string,
): T | null {
  if (raw === null || raw === undefined) return null;
  try {
    return schema.parse(JSON.parse(raw));
  } catch {
    // degradation-audit: reported - malformed historical data is logged on read.
    logger.warn('[cron-scheduler] invalid stored output JSON', { column });
    return null;
  }
}
