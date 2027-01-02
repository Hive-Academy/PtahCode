/**
 * Pure helpers of the ACP session runtime: the usage schemas the prompt
 * response and `usage_update` carry, and defensive readers for agent
 * responses (which the runtime does not validate as a whole).
 */
import type { SessionNotification } from '@agentclientprotocol/sdk';
import { z } from 'zod';
import type { ProviderUsage } from '@ptah-extension/provider-session-contracts';
import type { AcpProcessExit } from './acp-process-transport';

/** Validated fields carried by ACP usage extensions. */
// degradation-audit: optional-capability — zod .catch(undefined) drops one
// malformed optional usage field and keeps the rest of the usage record.
const acpUsageFieldsSchema = z
  .object({
    inputTokens: z.number().int().nonnegative().optional().catch(undefined),
    outputTokens: z.number().int().nonnegative().optional().catch(undefined),
    model: z.string().optional().catch(undefined),
    cacheReadTokens: z.number().int().nonnegative().optional().catch(undefined),
    cacheWriteTokens: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .catch(undefined),
    contextTokens: z.number().int().nonnegative().optional().catch(undefined),
    contextWindow: z.number().int().positive().optional().catch(undefined),
    costUsd: z.number().finite().nonnegative().optional().catch(undefined),
  })
  .strip();

const grokUsageSchema = acpUsageFieldsSchema
  .extend({
    cachedReadTokens: acpUsageFieldsSchema.shape.cacheReadTokens,
    cacheCreationTokens: acpUsageFieldsSchema.shape.cacheWriteTokens,
    costUsdTicks: acpUsageFieldsSchema.shape.cacheReadTokens,
  })
  .transform(
    ({ cachedReadTokens, cacheCreationTokens, costUsdTicks, ...fields }) => ({
      ...fields,
      inputTokens:
        fields.inputTokens === undefined
          ? undefined
          : Math.max(
              0,
              fields.inputTokens -
                (cachedReadTokens ?? 0) -
                (cacheCreationTokens ?? 0),
            ),
      cacheReadTokens: cachedReadTokens ?? fields.cacheReadTokens,
      cacheWriteTokens: cacheCreationTokens ?? fields.cacheWriteTokens,
      costUsd:
        fields.costUsd ??
        (costUsdTicks === undefined ? undefined : costUsdTicks / 1e10),
    }),
  );

export function readAcpUsageFields(
  value: unknown,
  vendor?: string,
): Partial<ProviderUsage> {
  const parsed = (
    vendor === 'grok' ? grokUsageSchema : acpUsageFieldsSchema
  ).safeParse(value);
  if (!parsed.success) return {};
  // Merge only observed fields. An invalid field must leave prior evidence intact.
  for (const [field, observed] of Object.entries(parsed.data)) {
    if (observed === undefined) Reflect.deleteProperty(parsed.data, field);
  }
  return parsed.data;
}

export const acpPromptUsageSchema = acpUsageFieldsSchema.extend({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});

/**
 * The protocol's own `PromptResponse.usage` (ACP `Usage`), which agy 1.5
 * sends instead of the `_meta.usage` extension: per-turn counters, the cache
 * counters named `cached*Tokens`. Mapped onto the extension's shape.
 */
const acpStandardUsageSchema = z
  .object({
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    cachedReadTokens: z.number().int().nonnegative().nullish().catch(null),
    cachedWriteTokens: z.number().int().nonnegative().nullish().catch(null),
  })
  .passthrough();

export function readAcpStandardUsage(
  usage: unknown,
): z.infer<typeof acpPromptUsageSchema> | undefined {
  const parsed = acpStandardUsageSchema.safeParse(usage);
  if (!parsed.success) return undefined;
  const { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens } =
    parsed.data;
  return {
    inputTokens,
    outputTokens,
    ...(typeof cachedReadTokens === 'number'
      ? { cacheReadTokens: cachedReadTokens }
      : {}),
    ...(typeof cachedWriteTokens === 'number'
      ? { cacheWriteTokens: cachedWriteTokens }
      : {}),
  };
}

export const acpUsageUpdateSchema = z
  .object({
    sessionUpdate: z.literal('usage_update'),
    used: z.number().int().nonnegative(),
    /** The context window size (ACP `usage_update.size`). */
    size: z.number().int().positive().nullish().catch(null),
    cost: z
      .object({
        amount: z.number().finite().nonnegative(),
        currency: z.string().regex(/^[A-Z]{3}$/),
      })
      .nullish()
      .catch(null),
    _meta: z
      .object({ usage: z.unknown().optional() })
      .passthrough()
      .nullish()
      .catch(null),
  })
  .passthrough();

export interface JsonRpcErrorShape {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The JSON-RPC error carried by a rejected request, if it is one (SDK `RequestError`). */
export function readJsonRpcError(
  error: unknown,
): JsonRpcErrorShape | undefined {
  if (!(error instanceof Error)) return undefined;
  const { code, data } = error as Error & { code?: unknown; data?: unknown };
  if (typeof code !== 'number') return undefined;
  return { code, message: error.message, data };
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The session's advertised config options, read defensively (agent responses are not validated). */
export function readConfigOptions(
  response: unknown,
): readonly Record<string, unknown>[] {
  if (!isRecord(response) || !Array.isArray(response['configOptions'])) {
    return [];
  }
  return response['configOptions'].filter(isRecord);
}

/**
 * The complete option list a config-write reply or a `config_option_update`
 * carries. An explicit list, even an empty one, is authoritative and replaces
 * the advertised set; `undefined` means the message carried no list (missing
 * or malformed), so the set is kept.
 */
export function readAuthoritativeConfigOptions(
  message: unknown,
): readonly Record<string, unknown>[] | undefined {
  if (!isRecord(message) || !Array.isArray(message['configOptions'])) {
    return undefined;
  }
  return message['configOptions'].filter(isRecord);
}

/** The mode ids a session advertised in `modes.availableModes`, read defensively. */
export function readModeIds(response: unknown): readonly string[] {
  if (!isRecord(response) || !isRecord(response['modes'])) return [];
  const available = response['modes']['availableModes'];
  if (!Array.isArray(available)) return [];
  return available.flatMap((mode: unknown) =>
    isRecord(mode) && typeof mode['id'] === 'string' ? [mode['id']] : [],
  );
}

/** The values a select option offers, flattening grouped options. */
export function advertisedValuesOf(option: Record<string, unknown>): string[] {
  const entries = Array.isArray(option['options']) ? option['options'] : [];
  return entries.flatMap((entry: unknown): string[] => {
    if (!isRecord(entry)) return [];
    if (typeof entry['value'] === 'string') return [entry['value']];
    if (Array.isArray(entry['options'])) {
      return entry['options'].flatMap((inner: unknown) =>
        isRecord(inner) && typeof inner['value'] === 'string'
          ? [inner['value']]
          : [],
      );
    }
    return [];
  });
}

/** Whether a `session/update` is history replayed by `session/load`. */
export function isReplayedUpdate(notification: SessionNotification): boolean {
  const meta: unknown = notification._meta;
  if (isRecord(meta) && meta['isReplay'] === true) return true;
  const update: unknown = notification.update;
  return (
    isRecord(update) &&
    isRecord(update['_meta']) &&
    update['_meta']['isReplay'] === true
  );
}

export function describeExit(exit: AcpProcessExit): string {
  if (exit.code !== null) return `code ${exit.code}`;
  if (exit.signal) return `signal ${exit.signal}`;
  return 'code unknown';
}

/** One model of a session, as `AcpSession.getModels` reports it. */
export interface AcpModelEntryShape {
  readonly id: string;
  readonly name?: string;
  readonly isDefault?: boolean;
}

/** The current model from a session reply, independent of its model list. */
export function readCurrentModelId(response: unknown): string | null {
  if (!isRecord(response) || !isRecord(response['models'])) return null;
  const current = response['models']['currentModelId'];
  return typeof current === 'string' && current ? current : null;
}

/**
 * The models a session reply advertises in `models.availableModels` (agy
 * lists the full `agy models` ids there), `currentModelId` marked default.
 */
export function readModels(response: unknown): readonly AcpModelEntryShape[] {
  if (!isRecord(response) || !isRecord(response['models'])) return [];
  const { availableModels, currentModelId } = response['models'];
  if (!Array.isArray(availableModels)) return [];
  return availableModels.flatMap((model: unknown): AcpModelEntryShape[] => {
    if (!isRecord(model) || typeof model['modelId'] !== 'string') return [];
    const id = model['modelId'];
    return [
      {
        id,
        ...(typeof model['name'] === 'string' ? { name: model['name'] } : {}),
        ...(id === currentModelId ? { isDefault: true } : {}),
      },
    ];
  });
}

/** The entries of a select config option (grouped options flattened), with names. */
export function modelEntriesOf(
  option: Record<string, unknown>,
): AcpModelEntryShape[] {
  const entries = Array.isArray(option['options']) ? option['options'] : [];
  const toEntry = (entry: unknown): AcpModelEntryShape[] =>
    isRecord(entry) && typeof entry['value'] === 'string'
      ? [
          {
            id: entry['value'],
            ...(typeof entry['name'] === 'string'
              ? { name: entry['name'] }
              : {}),
          },
        ]
      : [];
  return entries.flatMap((entry: unknown) =>
    isRecord(entry) && Array.isArray(entry['options'])
      ? entry['options'].flatMap(toEntry)
      : toEntry(entry),
  );
}

/**
 * Merge two `_meta` objects one level deep, so two contributions under the
 * same vendor key (e.g. `antigravity`) both survive. `undefined` when both
 * are absent.
 */
export function mergeAcpMeta(
  base: Record<string, unknown> | undefined,
  extra: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!base) return extra;
  if (!extra) return base;
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    const existing = merged[key];
    merged[key] =
      isRecord(existing) && isRecord(value) ? { ...existing, ...value } : value;
  }
  return merged;
}

/** A shorter line of a multi-line secret is not searched on its own. */
const MIN_SECRET_LINE_LENGTH = 8;

/**
 * The strings to remove from text so that `secrets` do not show: each value,
 * its JSON-escaped form (error data is serialized) and the lines of a
 * multi-line value (stderr arrives line by line). Longest first, so a secret
 * inside another one leaves no remainder.
 */
export function redactionNeedles(
  secrets: readonly string[],
): readonly string[] {
  const needles = new Set<string>();
  for (const secret of secrets) {
    const value = secret.trim();
    if (!value) continue;
    needles.add(value);
    needles.add(JSON.stringify(value).slice(1, -1));
    for (const line of value.split(/\r?\n/)) {
      const text = line.trim();
      if (text.length >= MIN_SECRET_LINE_LENGTH) needles.add(text);
    }
  }
  return [...needles].sort((a, b) => b.length - a.length);
}
