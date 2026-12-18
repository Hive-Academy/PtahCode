/** Fixed local schema. NULL means the host could not observe a measurement. */
export const FIRST_CALL_FIELDS = Object.freeze([
  'identity_chars',
  'core_chars',
  'full_preamble_chars',
  'ui_chars',
  'user_system_chars',
  'style_chars',
  'guidance_chars',
  'memory_snapshot_chars',
  'named_corpus_chars',
  'phase_chars',
  'skills_chars',
  'recall_chars',
  'symbols_chars',
  'host_system_chars',
  'sdk_preset_chars',
  'input_tokens',
  'cache_creation_input_tokens',
  'cache_read_input_tokens',
] as const);

export type FirstCallMetrics = Readonly<Record<(typeof FIRST_CALL_FIELDS)[number], number | null>>;
export type FirstCallSections = Omit<FirstCallMetrics,
  'input_tokens' | 'cache_creation_input_tokens' | 'cache_read_input_tokens'>;

/** Snapshot exactly once before any await. Never bind caller-controlled keys. */
export function firstCallBindings(sample: FirstCallMetrics): (number | null)[] | null {
  if (!sample || typeof sample !== 'object') return null;
  if (Reflect.ownKeys(sample).length !== FIRST_CALL_FIELDS.length) return null;
  const values: (number | null)[] = [];
  for (const field of FIRST_CALL_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(sample, field)) return null;
    const value = sample[field];
    if (value !== null && (!Number.isSafeInteger(value) || value < 0)) return null;
    values.push(value);
  }
  return values;
}
