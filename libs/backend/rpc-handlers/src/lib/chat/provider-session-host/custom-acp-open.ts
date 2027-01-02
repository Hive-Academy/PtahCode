/**
 * The custom-agent side of one provider-session open: the entry the provider
 * id names, the checks that refuse an open before anything spawns, and the
 * environment the agent process may see. Nothing here logs, and no error
 * carries a cause, because a storage error can quote a secret value.
 */
import { ProviderSessionChatAdapterError } from '@ptah-extension/agent-sdk';
import {
  parseCustomAcpProviderId,
  type CustomAcpAgentEntry,
} from '@ptah-extension/shared';
import type {
  CustomAcpAgentsPort,
  CustomAcpOpen,
} from './custom-acp-agents-port';

const unavailable = () =>
  new ProviderSessionChatAdapterError('unavailable', 'acquire');

/** The entry `providerId` names; refuses an unknown agent. */
export function requireCustomAcpEntry(
  port: CustomAcpAgentsPort,
  providerId: string,
): CustomAcpAgentEntry {
  const id = parseCustomAcpProviderId(providerId);
  const entry = id === undefined ? undefined : port.get(id);
  if (!entry) throw unavailable();
  return entry;
}

/**
 * What a running process was started with: the entry fields, the agent's
 * revision and which secrets are set (never their values). A change to one of
 * them reopens the process; a new icon or privacy switch does not.
 */
export function customAcpProcessFields(
  port: CustomAcpAgentsPort,
  entry: CustomAcpAgentEntry,
): object {
  const { id, name, command, args, env, secretEnvNames, ptahTools } = entry;
  return {
    id,
    name,
    command,
    args,
    env,
    secretEnvNames,
    ptahTools,
    revision: port.revision(id),
    secrets: secretState(port, id),
  };
}

function secretState(
  port: CustomAcpAgentsPort,
  id: string,
): Record<string, 'set' | 'missing'> {
  try {
    return port.secretEnvState(id);
  } catch {
    // degradation-audit: reported - the request is refused here. The original
    // error is dropped because it may contain a secret value.
    throw unavailable();
  }
}

/** Finds the program and reads the secrets, or refuses the open. */
export async function resolveCustomAcpOpen(
  port: CustomAcpAgentsPort,
  entry: CustomAcpAgentEntry,
): Promise<CustomAcpOpen> {
  const { binaryPath, stored } = await readLaunch(port, entry);
  const secretEnv: Record<string, string> = {};
  for (const name of entry.secretEnvNames) {
    const value = stored[name];
    if (!value) throw unavailable();
    secretEnv[name] = value;
  }
  return { launch: { entry, secretEnv }, binaryPath };
}

async function readLaunch(
  port: CustomAcpAgentsPort,
  entry: CustomAcpAgentEntry,
): Promise<{ binaryPath: string; stored: Record<string, string> }> {
  let binaryPath: string | undefined;
  let stored: Record<string, string> | undefined;
  try {
    const state = port.secretEnvState(entry.id);
    if (entry.secretEnvNames.every((name) => state[name] === 'set')) {
      binaryPath = await port.resolveCommand(entry.command);
      if (binaryPath)
        stored =
          entry.secretEnvNames.length > 0
            ? await port.getSecretEnv(entry.id)
            : {};
    }
  } catch {
    // degradation-audit: reported - the open is refused below. The original
    // error is dropped because it may contain a secret value.
  }
  if (!binaryPath || !stored) throw unavailable();
  return { binaryPath, stored };
}

/**
 * All a custom agent inherits from the host. The agent is a program Ptah
 * knows nothing about, so this is an allow-list: every key, token, proxy URL
 * or Ptah variable the host runs with stays out. The user adds the others in
 * the agent's own entry.
 */
const BASE_ENV_NAMES: ReadonlySet<string> = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LANGUAGE',
  'TZ',
  'TERM',
  'TMPDIR',
  'TMP',
  'TEMP',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_STATE_HOME',
  'XDG_RUNTIME_DIR',
  // Windows: a process without these cannot find its system files or profile.
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'OS',
  'USERNAME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
]);
const LOCALE_NAME = /^LC_[A-Z]+$/;

/** Names are compared without case, because Windows spells it `Path`. */
export function customAcpBaseEnv(
  hostEnv: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(hostEnv).filter(([name]) => {
      const upper = name.toUpperCase();
      return BASE_ENV_NAMES.has(upper) || LOCALE_NAME.test(upper);
    }),
  );
}
