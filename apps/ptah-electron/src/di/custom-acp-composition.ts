/**
 * Electron side of the custom ACP agents: the `CustomAcpAgentsPort` that the
 * provider-session host reads, over the settings store and a PATH lookup, and
 * the rule that no agent starts through the Windows command interpreter.
 */
import { posix, win32 } from 'node:path';
import which from 'which';
import type { AcpCommandPreparer } from '@ptah-extension/acp-runtime';
import type { DependencyContainer } from 'tsyringe';
import {
  SETTINGS_TOKENS,
  type CustomAcpAgentStore,
} from '@ptah-extension/settings-core';
import type { CustomAcpAgentsPort } from '@ptah-extension/rpc-handlers';
import {
  SDK_TOKENS,
  type CustomAcpBackgroundUse,
} from '@ptah-extension/agent-sdk';
import { parseCustomAcpProviderId } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';

/** What a command lookup reads from the host. Specs replace it. */
export interface CustomAcpCommandHost {
  readonly platform: NodeJS.Platform;
  readonly path: string;
  readonly cwd: string;
  /** Every executable match, in order; on Windows it also looks in `cwd`. */
  find(command: string, path: string): Promise<readonly string[]>;
}

const currentHost = (): CustomAcpCommandHost => ({
  platform: process.platform,
  path: process.env['PATH'] ?? '',
  cwd: process.cwd(),
  find: async (command, path) =>
    (await which(command, { all: true, nothrow: true, path })) ?? [],
});

/**
 * The absolute path of an agent command, or undefined when this computer has
 * no such executable. `which` checks an absolute path itself and looks up a
 * bare name on PATH; it starts no process and no shell. A path relative to the
 * current directory is refused, because the agent starts in a workspace. On
 * Windows `which` also looks in the current directory, so a match from there
 * is left out unless the user has that directory on PATH.
 */
export async function resolveCustomAcpCommand(
  command: string,
  host: CustomAcpCommandHost = currentHost(),
): Promise<string | undefined> {
  const windows = host.platform === 'win32';
  const { isAbsolute, dirname, resolve } = windows ? win32 : posix;
  const found = (await host.find(command, host.path)).filter((path) =>
    isAbsolute(path),
  );
  if (!windows || isAbsolute(command)) return found[0];
  const key = (path: string): string => resolve(path).toLowerCase();
  const cwd = key(host.cwd);
  const cwdOnPath = host.path
    .split(win32.delimiter)
    .map((part) => part.replace(/^"(.*)"$/, '$1'))
    .some((part) => isAbsolute(part) && key(part) === cwd);
  return found.find((path) => cwdOnPath || key(dirname(path)) !== cwd);
}

/** The refusal names no path, argument or other value of the entry. */
export const CUSTOM_ACP_SHELL_COMMAND_MESSAGE =
  'A custom agent must start from an .exe or .com program. Ptah does not start one through a .cmd, .bat or other script file.';

/**
 * `prepare`, then a check of what it answers. On Windows the process spawner
 * runs every file that is not `.exe` or `.com` through `cmd.exe`, which reads
 * `%NAME%` in the arguments. So only such a program, by its absolute path, may
 * start. `prepare` already turns the `.cmd` file of an npm package into
 * `node.exe` and its script, which is a direct start and passes.
 */
export function customAcpCommandPreparer(
  prepare: AcpCommandPreparer,
  platform: NodeJS.Platform = process.platform,
): AcpCommandPreparer {
  return async (command, args) => {
    const prepared = await prepare(command, args);
    if (
      platform === 'win32' &&
      !(
        win32.isAbsolute(prepared.command) &&
        /\.(?:exe|com)$/i.test(prepared.command)
      )
    )
      throw new Error(CUSTOM_ACP_SHELL_COMMAND_MESSAGE);
    return prepared;
  };
}

/**
 * The current switch of an agent, `off` for a deleted or unknown one. The store
 * is looked up on each call, because the settings are registered after the SDK
 * services. Without it nothing is known, so the read throws and marks nothing.
 */
export function createCustomAcpBackgroundUse(
  getStore: () => Pick<CustomAcpAgentStore, 'get'> | undefined,
): CustomAcpBackgroundUse {
  return (providerId) => {
    const store = getStore();
    if (!store) throw new Error('The custom agent settings are not available.');
    const id = parseCustomAcpProviderId(providerId);
    return id !== undefined && store.get(id)?.backgroundUse === 'on'
      ? 'on'
      : 'off';
  };
}

/**
 * Binds the live switch of a custom agent for the SDK services. It MUST run
 * before the SDK services are registered: the session metadata store injects
 * it. The settings store behind it is registered later, so it is looked up on
 * each call.
 */
export function registerCustomAcpBackgroundUse(
  container: DependencyContainer,
): void {
  container.register(SDK_TOKENS.CUSTOM_ACP_BACKGROUND_USE, {
    useValue: createCustomAcpBackgroundUse(() =>
      container.isRegistered(SETTINGS_TOKENS.CUSTOM_ACP_AGENT_STORE, true)
        ? container.resolve<CustomAcpAgentStore>(
            SETTINGS_TOKENS.CUSTOM_ACP_AGENT_STORE,
          )
        : undefined,
    ),
  });
}

export function createElectronCustomAcpAgentsPort(
  store: Pick<
    CustomAcpAgentStore,
    'get' | 'list' | 'getSecretEnv' | 'secretEnvState' | 'revision'
  >,
  deps: {
    readonly logger: Pick<Logger, 'warn'>;
    readonly prepareCommand: AcpCommandPreparer;
    readonly host?: CustomAcpCommandHost;
  },
): CustomAcpAgentsPort {
  return {
    get: (id) => store.get(id),
    list: () => store.list(),
    getSecretEnv: (id) => store.getSecretEnv(id),
    secretEnvState: (id) => store.secretEnvState(id),
    revision: (id) => store.revision(id),
    async resolveCommand(command) {
      const host = deps.host ?? currentHost();
      const path = await resolveCustomAcpCommand(command, host);
      if (!path || host.platform !== 'win32') return path;
      // Checked before a live process is closed; the spawn checks it again.
      try {
        await customAcpCommandPreparer(deps.prepareCommand, host.platform)(
          path,
          [],
        );
        return path;
      } catch {
        // degradation-audit: reported - undefined refuses the open, and the
        // log names the problem. The error is dropped: it may hold the path.
        deps.logger.warn(CUSTOM_ACP_SHELL_COMMAND_MESSAGE);
        return undefined;
      }
    },
  };
}
