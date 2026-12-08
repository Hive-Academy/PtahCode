/**
 * Which ambient variable, if any, a removed credential belongs to.
 *
 * Shared by the two credential-removal RPC methods (`auth:deleteStoredKey`
 * and `llm:removeApiKey`) so they cannot drift apart.
 */

import {
  ANTHROPIC_DIRECT_PROVIDER_ID,
  getAnthropicProvider,
  getProviderAuthEnvVar,
  type ProviderAuthEnvVar,
} from '@ptah-extension/shared';

/**
 * The ambient variable the removed credential of `providerId` was stored
 * under, or `null` when the credential has no ambient variable at all.
 *
 * `getProviderAuthEnvVar` answers `ANTHROPIC_AUTH_TOKEN` for *any* id without
 * a registry entry, which is the right default when configuring a provider
 * but wrong when forgetting one: both `auth:deleteStoredKey` and
 * `llm:removeApiKey` accept ids that are secret-storage slots rather than
 * registry providers (the Codex App Server key and the Antigravity Gemini
 * key — see `auth-rpc.schema.ts`), and neither is reached through
 * `ANTHROPIC_AUTH_TOKEN`. Mapping them onto it would drop a shell bearer
 * token that belongs to an unrelated provider, for the life of the process
 * (CodeRabbit review on #1719).
 *
 * So this resolves only what it can attribute:
 * - direct Anthropic -> `ANTHROPIC_API_KEY`
 * - a provider with a registry entry -> whatever configured it, via
 *   `getProviderAuthEnvVar`, so the removal and the configure agree even for
 *   an entry that declares no `authEnvVar` of its own
 * - anything else -> `null`, and the caller forgets nothing
 */
export function resolveRemovedAmbientVar(
  providerId: string,
): ProviderAuthEnvVar | null {
  if (providerId === ANTHROPIC_DIRECT_PROVIDER_ID) {
    return 'ANTHROPIC_API_KEY';
  }
  // Presence in the registry is the test; `getProviderAuthEnvVar` would
  // otherwise default a non-provider id onto the shared bearer variable.
  if (!getAnthropicProvider(providerId)) {
    return null;
  }
  return getProviderAuthEnvVar(providerId);
}
