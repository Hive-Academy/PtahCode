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
 * - a registry provider keyed by `ANTHROPIC_AUTH_TOKEN` -> that variable,
 *   resolved through `getProviderAuthEnvVar` so the removal and the configure
 *   agree even for an entry that declares no `authEnvVar` of its own
 * - a registry provider keyed by `ANTHROPIC_API_KEY` -> `null`; the configure
 *   path refuses the ambient fallback for those, so none of them can hold an
 *   ambient credential to forget
 * - anything else -> `null`, and the caller forgets nothing
 *
 * The rule throughout: forget a variable only if this provider could actually
 * have been configured from it.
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
  const authEnvVar = getProviderAuthEnvVar(providerId);
  // A third-party provider keyed by `ANTHROPIC_API_KEY` (the `claude-cli`
  // entry, and any custom entry the user keys that way)
  // could never have been configured from the ambient value in the first
  // place: `configureProviderApiKey` refuses the env fallback for exactly
  // that case (`api-key.strategy.ts:577-591`), because the variable is
  // direct Anthropic's credential and a value in it cannot be attributed to
  // another provider. There is nothing legitimate to forget, and forgetting
  // it anyway would strip direct Anthropic's shell key — which the user did
  // not remove — for the life of the process.
  return authEnvVar === 'ANTHROPIC_API_KEY' ? null : authEnvVar;
}
