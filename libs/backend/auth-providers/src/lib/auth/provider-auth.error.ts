import { getAnthropicProvider } from '@ptah-extension/shared';
import type { IAuthSecretsService } from '@ptah-extension/vscode-core';

/**
 * The requested provider is configured but cannot be used right now — no API
 * key, an unauthenticated OAuth provider, or a proxy that would not start.
 *
 * Callers discriminate on `name === 'ProviderAuthError'` rather than
 * `instanceof`, because the two consuming libs never import this class: the
 * port they inject lives in `agent-sdk` and this implementation lives here.
 * Renaming the class without renaming the `name` string therefore breaks the
 * check silently, which is why both are stated in the same place.
 */
export class ProviderAuthError extends Error {
  readonly providerId: string;

  constructor(providerId: string, message: string) {
    super(message);
    this.name = 'ProviderAuthError';
    this.providerId = providerId;
    Object.setPrototypeOf(this, ProviderAuthError.prototype);
  }
}

/**
 * Why a provider has no usable key: `fallback`, or a request to enter the key
 * again when the saved one belongs to another address.
 */
export async function missingProviderKeyMessage(
  secrets: Pick<IAuthSecretsService, 'providerKeyNeedsReentry'>,
  providerId: string,
  fallback: string,
): Promise<string> {
  if (!(await secrets.providerKeyNeedsReentry?.(providerId))) return fallback;
  const name = getAnthropicProvider(providerId)?.name ?? providerId;
  return `The address of ${name} changed, so its saved API key is not used. Enter the ${name} API key again for the new address in Settings.`;
}

/** Why a custom connection has no key: a key of the shell is never used for it. */
export function missingCustomKeyMessage(providerName: string): string {
  return `No API key configured for ${providerName}. Ptah does not send a key from your shell to a custom endpoint. Save the key in Settings. If the server ignores the key, save "local" as the key.`;
}

/** Fail-closed message for a provider id the registry does not know. */
export function unavailableProviderMessage(providerId: string): string {
  return `Provider '${providerId}' is not available in this version of Ptah. Choose a provider in Settings.`;
}
