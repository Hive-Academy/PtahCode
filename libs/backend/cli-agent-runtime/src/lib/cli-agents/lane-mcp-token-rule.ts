import type { CliType, LanePermissionMode } from '@ptah-extension/shared';

/**
 * Capability issued to a CLI lane when the host has an MCP port.
 *
 * Antigravity is `privileged` like the other lanes (TASK_2026_979 decision
 * row 36): the adapter runs over ACP only and carries the credential only in
 * `session/new`; it never writes the shared home `mcp_config.json` (row 13),
 * so no lane credential sits in a file.
 */
const LANE_MCP_TOKEN_RULE: Record<CliType, 'privileged' | 'sdk-assembly' | null> = {
  codex: 'privileged',
  'codex-api': 'privileged',
  copilot: 'privileged',
  cursor: 'privileged',
  antigravity: 'privileged',
  opencode: 'privileged',
  pi: null,
  grok: 'privileged',
  kimi: 'privileged',
  claude: 'sdk-assembly',
  'ptah-cli': 'sdk-assembly',
};

export function laneMcpTokenCapability(
  cli: CliType,
  permission?: LanePermissionMode,
): 'privileged' | 'lane-report' | null {
  if (LANE_MCP_TOKEN_RULE[cli] !== 'privileged') return null;
  return permission === 'plan' ? 'lane-report' : 'privileged';
}

export function laneMcpUsesSdkAssembly(cli: CliType): boolean {
  return LANE_MCP_TOKEN_RULE[cli] === 'sdk-assembly';
}
