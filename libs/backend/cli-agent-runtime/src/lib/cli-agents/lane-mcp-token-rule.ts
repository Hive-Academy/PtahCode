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
  limitedByChild?: boolean,
): 'privileged' | 'lane-report' | null {
  if (LANE_MCP_TOKEN_RULE[cli] !== 'privileged') return null;
  // A lane that a limited child starts never has more Ptah tools than its child.
  return permission === 'plan' || limitedByChild === true
    ? 'lane-report'
    : 'privileged';
}

export function laneMcpUsesSdkAssembly(cli: CliType): boolean {
  return LANE_MCP_TOKEN_RULE[cli] === 'sdk-assembly';
}

/**
 * Lane types that cannot enforce the permission level of a limited child:
 * Pi has no permission gate, and a Ptah CLI lane has no table for the
 * Ptah tools of a child. A limited child never starts one, and never
 * resumes one, so no lane gets more rights than its child.
 */
const LANE_TYPE_NAMES: Partial<Record<CliType, string>> = {
  pi: 'Pi',
  'ptah-cli': 'Ptah CLI',
};

export function limitedChildLaneRefusal(
  cli: CliType | undefined,
  limitedByChild: boolean | undefined,
): string | undefined {
  const name = cli ? LANE_TYPE_NAMES[cli] : undefined;
  if (limitedByChild !== true || !name) return undefined;
  return (
    `A limited child session cannot start or resume a ${name} lane, because this lane type ` +
    'cannot enforce the permission level of the child. Use a Claude lane or another system ' +
    'CLI lane, or run the parent session in yolo.'
  );
}
