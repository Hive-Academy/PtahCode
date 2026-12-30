import { McpImportSecretUnavailableError } from '@ptah-extension/cli-agent-runtime';
import type { McpImportSecretSlots } from '@ptah-extension/cli-agent-runtime';
import { PROVIDER_KEY_SECRET_PREFIX } from '@ptah-extension/platform-core';
import type { ISecretStorage } from '@ptah-extension/platform-core';
import type { IAuthSecretsService } from '@ptah-extension/vscode-core';

/**
 * The encrypted slots of imported MCP servers (issue #1503), for the import
 * and for the uninstall and make-global that follow it.
 *
 * SECURITY: a write goes through `storeProtected` only. It rechecks the
 * backend at write time and refuses when the OS encryption is unavailable. A
 * host that does not offer it cannot keep an imported secret, so the write
 * fails; there is no other write path. Reads and deletes stay on the auth
 * service: both address the same underlying key.
 */
export function createMcpImportSecretSlots(
  authSecrets: IAuthSecretsService,
  storage: ISecretStorage,
): McpImportSecretSlots {
  return {
    getProviderKey: (id) => authSecrets.getProviderKey(id),
    setProviderKey: async (id, value) => {
      const storeProtected = storage.storeProtected?.bind(storage);
      if (storeProtected === undefined) {
        throw new McpImportSecretUnavailableError();
      }
      // AuthSecretsService prefixes every provider key; writing the same
      // slot directly keeps its reader working.
      await storeProtected(`${PROVIDER_KEY_SECRET_PREFIX}${id}`, value);
    },
    deleteProviderKey: (id) => authSecrets.deleteProviderKey(id),
  };
}
