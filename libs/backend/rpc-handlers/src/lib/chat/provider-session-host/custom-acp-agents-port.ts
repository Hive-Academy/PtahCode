import type { CustomAcpAgentEntry } from '@ptah-extension/shared';

/** What one process of a user-defined ACP agent is launched from. */
export interface CustomAcpLaunch {
  readonly entry: CustomAcpAgentEntry;
  /** Read from protected storage for this open only; never logged or kept. */
  readonly secretEnv: Readonly<Record<string, string>>;
}

/** A checked launch with the program it starts. */
export interface CustomAcpOpen {
  readonly launch: CustomAcpLaunch;
  /** Absolute path. */
  readonly binaryPath: string;
}

/**
 * The user-defined ACP agents of a host, by agent id (not by provider id). A
 * host that does not bind it offers no custom agents.
 */
export interface CustomAcpAgentsPort {
  get(id: string): CustomAcpAgentEntry | undefined;
  list(): readonly CustomAcpAgentEntry[];
  /** Secret values; call it only to launch the agent. */
  getSecretEnv(id: string): Promise<Record<string, string>>;
  secretEnvState(id: string): Record<string, 'set' | 'missing'>;
  /** Rises when the agent's secrets or the process it starts with change. */
  revision(id: string): number;
  /** The absolute path of `command`, or undefined when it cannot be found. */
  resolveCommand(command: string): Promise<string | undefined>;
}
