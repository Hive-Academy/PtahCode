import {
  RemoteCallerRefusal,
  type IAuthSecretsService,
} from '@ptah-extension/vscode-core';
import {
  DestinationWriteLock,
  NON_AUTH_PROVIDER_KEY_SLOT_PREFIXES,
} from '@ptah-extension/platform-core';
import {
  getAnthropicProvider,
  OLLAMA_AUTH_TOKEN_PLACEHOLDER,
  type CustomProviderEntry,
  type CustomProviderEntryChanges,
} from '@ptah-extension/shared';
import { currentRpcSource } from './rpc-caller-context';

export const NEW_ADDRESS_NEEDS_KEY =
  'Enter the API key again to change this address. The saved key is not sent to a new address.';
export const AGENT_KEY_USES_ADDRESS =
  'A CLI agent has its own key for this provider. Change this address on the desktop.';
export const ADDRESS_DESKTOP_ONLY =
  'The address of this provider can be changed only on the desktop.';

interface AddressChange {
  readonly providerId: string;
  readonly apiKey: string | undefined;
  readonly secrets: Pick<IAuthSecretsService, 'getProviderKey'>;
  readonly config: { get<T>(key: string): T | undefined };
  /** The address goes back to the one that ships with the provider. */
  readonly reset?: boolean;
}

/** The key goes to both addresses, so a change of either one counts. */
export function customEntryAddressChanged(
  current: Pick<CustomProviderEntry, 'baseUrl' | 'modelsEndpoint'>,
  changes: CustomProviderEntryChanges,
): boolean {
  return (
    (changes.baseUrl !== undefined && changes.baseUrl !== current.baseUrl) ||
    (!!changes.modelsEndpoint &&
      changes.modelsEndpoint !== current.modelsEndpoint)
  );
}

/** A provider with a sign-in would send that sign-in, not a key, to the address. */
export function assertRemoteAddressProvider(providerId: string): void {
  if (currentRpcSource().kind !== 'remote') return;
  const provider = getAnthropicProvider(providerId);
  if (!provider || provider.nativeAuth || provider.authType === 'oauth')
    throw new RemoteCallerRefusal(ADDRESS_DESKTOP_ONLY);
}

/**
 * Refuses a new provider address from a paired device when a saved key could
 * go to it. The device must send a new key in the same save. A local provider
 * that has no saved key needs none, and neither does a reset without one. Returns true when the caller must drop the
 * saved key before it writes the address; false for a desktop caller.
 */
export async function checkRemoteAddressChange({
  providerId,
  apiKey,
  secrets,
  config,
  reset,
}: AddressChange): Promise<boolean> {
  if (currentRpcSource().kind !== 'remote') return false;
  const agents = config.get<unknown>('ptahCliAgents');
  for (const agent of (Array.isArray(agents) ? agents : []) as ({
    id?: unknown;
    providerId?: unknown;
  } | null)[]) {
    if (agent?.providerId !== providerId || typeof agent.id !== 'string')
      continue;
    const own = await secrets.getProviderKey(
      `${NON_AUTH_PROVIDER_KEY_SLOT_PREFIXES.ptahCliAgentKey}${agent.id}`,
    );
    if (own?.trim() && own.trim() !== OLLAMA_AUTH_TOKEN_PLACEHOLDER)
      throw new RemoteCallerRefusal(AGENT_KEY_USES_ADDRESS);
  }
  if (apiKey?.trim()) return true;
  if (
    (reset || getAnthropicProvider(providerId)?.authType === 'none') &&
    !(await secrets.getProviderKey(providerId))?.trim()
  )
    return true;
  throw new RemoteCallerRefusal(NEW_ADDRESS_NEEDS_KEY);
}

// One queue for every handler that writes a provider's address or key.
const providerWrites = new DestinationWriteLock();

export function withProviderWriteLock<T>(
  providerId: string,
  write: () => Promise<T>,
): Promise<T> {
  return providerWrites.run(providerId, write);
}
