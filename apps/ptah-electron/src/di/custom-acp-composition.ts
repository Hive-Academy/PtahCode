/**
 * Electron side of the custom ACP agents: the `CustomAcpAgentsPort` that the
 * provider-session host reads, over the settings store and a PATH lookup.
 */
import { isAbsolute } from 'node:path';
import which from 'which';
import type { CustomAcpAgentStore } from '@ptah-extension/settings-core';
import type { CustomAcpAgentsPort } from '@ptah-extension/rpc-handlers';

/**
 * The absolute path of an agent command, or undefined when this computer has
 * no such executable. `which` checks an absolute path itself and looks up a
 * bare name on PATH; it starts no process and no shell. A path relative to the
 * current directory is refused, because the agent starts in a workspace.
 */
export async function resolveCustomAcpCommand(
  command: string,
): Promise<string | undefined> {
  const path = await which(command, { nothrow: true });
  return path && isAbsolute(path) ? path : undefined;
}

export function createElectronCustomAcpAgentsPort(
  store: Pick<
    CustomAcpAgentStore,
    'get' | 'list' | 'getSecretEnv' | 'secretEnvState'
  >,
): CustomAcpAgentsPort {
  return {
    get: (id) => store.get(id),
    list: () => store.list(),
    getSecretEnv: (id) => store.getSecretEnv(id),
    secretEnvState: (id) => store.secretEnvState(id),
    resolveCommand: resolveCustomAcpCommand,
  };
}
