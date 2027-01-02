/**
 * Allowed shape of a custom provider id.
 *
 * Deliberately the same character class as `PROVIDER_BASE_URL_PATTERN` /
 * `PROVIDER_SCOPED_TIER_PATTERN` in
 * `libs/backend/platform-core/src/file-settings-keys.ts` — an id outside this
 * class would produce settings keys those regexes reject, and the writes would
 * be silently dropped.
 */
export const CUSTOM_PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
