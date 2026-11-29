import { z } from 'zod';
import { NonBlank } from './matrix.schema';
import { compileSeed, type SeedCompileResult } from './seed-source';

const GapSchema = z.strictObject({
  family: NonBlank(200),
  models: z.array(NonBlank(200)),
  reason: NonBlank(500),
  checkedSources: z.array(NonBlank(500)),
});

const EnvelopeSchema = z.strictObject({
  schemaVersion: z.literal(1),
  generatedAt: z.iso.date().optional(),
  rows: z.array(z.unknown()),
  aliases: z.array(z.unknown()),
  gaps: z.array(z.unknown()).optional(),
});

export interface SeedDocumentResult extends SeedCompileResult {
  readonly whollyInvalid: boolean;
  readonly invalidGaps: number;
  readonly gaps: readonly z.infer<typeof GapSchema>[];
}

/** Accepts serialized user data or a packaged literal. */
export function parseSeedDocument(input: unknown, file: string, nowMs: number): SeedDocumentResult {
  const invalid = (reason: string): SeedDocumentResult => ({
    ...compileSeed([], [], nowMs),
    whollyInvalid: true,
    invalidGaps: 0,
    reasons: [`seed-invalid: ${file} ${reason}`],
    gaps: [],
  });

  let value: unknown = input;
  if (typeof input === 'string') {
    try {
      value = JSON.parse(input);
    } catch {
      return invalid('unparseable JSON');
    }
  }
  const parsed = EnvelopeSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return invalid(`${issue?.path.map(String).join('.') || 'document'}: invalid document field`);
  }
  const { rows, aliases, gaps } = parsed.data;
  const result = compileSeed(rows, aliases, nowMs, file);
  const validGaps: z.infer<typeof GapSchema>[] = [];
  const reasons = [...result.reasons];
  let invalidGaps = 0;
  for (const [index, candidate] of (gaps ?? []).entries()) {
    const gap = GapSchema.safeParse(candidate);
    if (gap.success) {
      validGaps.push(gap.data);
    } else {
      invalidGaps += 1;
      if (reasons.length < 20) reasons.push(`seed-invalid: ${file} gaps[${index}]: invalid gap`);
    }
  }
  return { ...result, whollyInvalid: rows.length > 0 && result.validRows === 0, gaps: validGaps, invalidGaps, reasons };
}
