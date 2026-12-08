/**
 * Authentication environment variables as a value object.
 * Instead of mutating process.env, auth configuration produces this object.
 * Consumers merge it with process.env when needed: { ...process.env, ...authEnv }
 */
export interface AuthEnv {
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_BASE_URL?: string;
  ANTHROPIC_AUTH_TOKEN?: string;
  ANTHROPIC_DEFAULT_SONNET_MODEL?: string;
  ANTHROPIC_DEFAULT_OPUS_MODEL?: string;
  ANTHROPIC_DEFAULT_HAIKU_MODEL?: string;
  /**
   * Per-tier display metadata. The SDK reads these alongside the `_MODEL` var
   * so a remapped tier renders with the provider model's own label instead of
   * Claude's — without them the picker shows a bare model id and the wrong
   * description.
   */
  ANTHROPIC_DEFAULT_SONNET_MODEL_NAME?: string;
  ANTHROPIC_DEFAULT_OPUS_MODEL_NAME?: string;
  ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME?: string;
  ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION?: string;
  ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION?: string;
  ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION?: string;
  /**
   * Comma-separated capability allowlist for a remapped tier.
   *
   * The SDK parses this as `value.toLowerCase().split(',').map(trim)` and asks
   * `.includes(capability)`. It is an ALLOWLIST, not a hint: once set, any
   * capability absent from the list is reported unsupported, overriding the
   * SDK's built-in per-model detection. Only set it from data a provider
   * actually declares — a guess silently disables working features.
   */
  ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES?: string;
  ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES?: string;
  ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES?: string;
}

/**
 * Every {@link AuthEnv} key, as a runtime value.
 *
 * The type and this tuple are kept inseparable by
 * {@link AUTH_ENV_KEYS_ARE_EXHAUSTIVE} below: adding a field to `AuthEnv`
 * without adding it here is a compile error, and vice versa. Before this
 * existed the same key space was re-listed by hand in four places
 * (`auth-manager.ts`, `sdk-model-service.ts`, `provider-auth-resolver.ts`,
 * `sdk-query-runner.service.ts`) and one of those copies had already fallen
 * nine keys behind the type — see the `CHAT_AUTH_KEYS` comment in
 * `provider-auth-resolver.ts`.
 *
 * Order is not significant; nothing may depend on it.
 */
export const AUTH_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL_NAME',
  'ANTHROPIC_DEFAULT_OPUS_MODEL_NAME',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME',
  'ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION',
  'ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION',
  'ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES',
] as const satisfies readonly (keyof AuthEnv)[];

/** One {@link AuthEnv} key. Derived from {@link AUTH_ENV_KEYS}, never restated. */
export type AuthEnvKey = (typeof AUTH_ENV_KEYS)[number];

/**
 * `true` only when `A` and `B` are the same union in both directions.
 *
 * A plain `extends` check in one direction would accept a tuple that is
 * missing a key (or that names one `AuthEnv` does not have, though
 * `satisfies` above already rejects that).
 */
type MutuallyExhaustive<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : never
  : never;

/**
 * Compile-time proof that {@link AUTH_ENV_KEYS} covers `keyof AuthEnv`
 * exactly. A missing key makes this `never` and fails the build.
 *
 * Deliberately `export`ed: as an unused local it would trip `noUnusedLocals`
 * and break the very build it exists to protect.
 *
 * NOT sufficient on its own — a union collapses duplicates, so listing one
 * key twice and omitting another passes both this check and a length check.
 * `auth-env.types.spec.ts` asserts distinctness for that case.
 */
export const AUTH_ENV_KEYS_ARE_EXHAUSTIVE: MutuallyExhaustive<
  AuthEnvKey,
  keyof AuthEnv
> = true;

/**
 * Capability names the SDK queries against
 * `ANTHROPIC_DEFAULT_<TIER>_MODEL_SUPPORTED_CAPABILITIES`.
 */
export type ModelCapability =
  | 'adaptive_thinking'
  | 'effort'
  | 'interleaved_thinking'
  | 'max_effort'
  | 'temperature'
  | 'thinking'
  | 'xhigh_effort';

/** Create an empty AuthEnv (all keys undefined) */
export function createEmptyAuthEnv(): AuthEnv {
  return {};
}
