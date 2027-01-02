import type { CustomAcpAgentEntry } from '@ptah-extension/shared';
import { toAcpMcpServer } from '../acp-mcp-servers';
import { toolTitleOf } from '../acp-permission-policy';
import type { AcpVendorProfile } from '../acp-vendor-profile';

/**
 * The profile of an ACP agent the user defined. Ptah knows nothing about the
 * agent beyond what it advertises, so the profile adds no instructions, no
 * mode and no sign-in method, and the user answers every permission request.
 *
 * The program itself comes from the open request (`binaryPath`), as for every
 * profile. `secretEnv` holds the values read from protected storage at launch;
 * they go only to the child environment, and the runtime redacts them.
 */
export function createCustomAcpProfile(
  entry: CustomAcpAgentEntry,
  options: { readonly secretEnv?: Readonly<Record<string, string>> } = {},
): AcpVendorProfile {
  const secretEnv = options.secretEnv ?? {};
  return {
    vendor: 'custom-acp',
    displayName: entry.name,
    signInHint: "Sign in with the agent's own program, then try again.",
    strictAdvertisedControls: true,
    alwaysAsk: true,
    secretValues: Object.values(secretEnv),
    // ACP has no capability that says an agent keeps running after
    // `session/cancel`, so a custom agent is never trusted to survive one.
    cancelBehavior: 'kill',
    buildSpawn: () => ({
      args: [...entry.args],
      env: { mode: 'merge', set: { ...entry.env, ...secretEnv } },
    }),
    buildMcpServers: ({ mcp }, capabilities) =>
      entry.ptahTools === 'on'
        ? mcp
            .filter((attachment) => {
              const transport = attachment.type ?? 'http';
              // Every ACP agent supports stdio; remote transports are advertised.
              return (
                transport === 'stdio' ||
                capabilities?.mcpCapabilities?.[transport] === true
              );
            })
            .map((attachment) => toAcpMcpServer(attachment))
        : [],
    sessionConfig: ({ model }) =>
      model ? [{ configId: 'model', value: model, binding: true }] : [],
    approvalTitle: (request) =>
      `Custom agent "${entry.name}": ${toolTitleOf(request) ?? 'a tool call'}`,
  };
}
