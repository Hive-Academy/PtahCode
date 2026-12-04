import type { AnthropicProvider } from './provider-registry';
import { KIMI_CLI_PROVIDER_ENTRY } from './entries/provider-session-provider-entries';

/**
 * Retired provider ids mapped to the live entry that replaced them. A retired
 * id stays unknown to the registry (so the backend keeps reporting stored
 * settings as `provider-unknown`); this map only lets the UI name the way out.
 */
const RETIRED_PROVIDER_SUCCESSORS: Readonly<Record<string, AnthropicProvider>> = {
  // The Anthropic-compatible `kimi-code` route was replaced by the Kimi Code CLI session.
  'kimi-code': KIMI_CLI_PROVIDER_ENTRY,
};

/** The live provider that replaced a retired id, or `null` when the id is not a retired one. */
export function retiredProviderSuccessor(
  providerId: string | null | undefined,
): AnthropicProvider | null {
  if (!providerId) return null;
  return Object.prototype.hasOwnProperty.call(RETIRED_PROVIDER_SUCCESSORS, providerId)
    ? RETIRED_PROVIDER_SUCCESSORS[providerId]
    : null;
}

/**
 * The predicate of a Setup-model message whose stored provider is unknown
 * (`provider-unknown`), without the subject or the final period, e.g.
 * "uses kimi-code, a retired provider id. …". A retired id names its
 * replacement; a provider-session replacement cannot run Setup, so the user is
 * sent to another provider. Any other unknown id keeps the generic wording.
 */
export function unknownSetupProviderDetail(
  providerId: string | null | undefined,
  providerName: string,
): string {
  const successor = retiredProviderSuccessor(providerId);
  if (!successor) return `uses ${providerName}, a provider that is no longer offered`;
  const retired = `uses ${providerName}, a retired provider id`;
  return successor.providerSession
    ? `${retired}. Its replacement, ${successor.name}, runs only as a chat provider, which Setup cannot use. Choose another provider`
    : `${retired}. Choose ${successor.name} or another provider`;
}
