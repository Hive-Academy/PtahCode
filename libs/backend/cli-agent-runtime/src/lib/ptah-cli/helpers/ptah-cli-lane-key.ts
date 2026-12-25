import {
  OLLAMA_AUTH_TOKEN_PLACEHOLDER,
  type PtahCliConfig,
} from '@ptah-extension/shared';
import type { IAuthSecretsService } from '@ptah-extension/vscode-core';
import { parsePtahCliCredentialSource } from './ptah-cli-credential-source';
import { PTAH_CLI_KEY_PREFIX } from './ptah-cli-registry.utils';

/**
 * The real key a Ptah CLI lane runs with, or `null` when none is stored. The
 * run, the connection test and both model listings read it here. Ollama Cloud
 * discovery still lists with the main key: its registered fetcher takes none.
 *
 * - A shared-connection Claude API lane: the host's API key credential.
 * - Any other lane: its own `ptahCli.<id>` slot.
 * - An Ollama Cloud lane with no key of its own (an empty slot or the sign-in
 *   placeholder): the main `ollama-cloud` provider key. The plan-usage side
 *   (`usesOllamaSignInFallback` in auth-providers) applies the same rule, so
 *   the account that is metered is the account that pays. With a custom Ollama
 *   Cloud URL the main key stays out of the run, as in the main chat: the lane
 *   follows that URL with the placeholder, so nothing goes to ollama.com. The
 *   run passes `ownKeyOnly` for that, and for a launch approved on a Pi card.
 *   The listings do not, because discovery applies its own rule.
 *
 * The key is returned only, never logged.
 */
export async function readPtahCliLaneKey(
  secrets: Pick<IAuthSecretsService, 'getCredential' | 'getProviderKey'>,
  lane: Pick<PtahCliConfig, 'id' | 'providerId' | 'credentialSource'>,
  options: { readonly ownKeyOnly?: boolean } = {},
): Promise<string | null> {
  if (
    parsePtahCliCredentialSource(lane.providerId, lane.credentialSource) ===
    'shared-connection'
  ) {
    return realKey(await secrets.getCredential('apiKey'));
  }
  const own = realKey(
    await secrets.getProviderKey(`${PTAH_CLI_KEY_PREFIX}.${lane.id}`),
  );
  if (lane.providerId !== 'ollama-cloud') return own;
  if (own !== null && own.trim() !== OLLAMA_AUTH_TOKEN_PLACEHOLDER) return own;
  if (options.ownKeyOnly) return null;
  const shared = realKey(await secrets.getProviderKey('ollama-cloud'));
  return shared?.trim() === OLLAMA_AUTH_TOKEN_PLACEHOLDER ? null : shared;
}

function realKey(raw: string | undefined): string | null {
  return raw?.trim() ? raw : null;
}
