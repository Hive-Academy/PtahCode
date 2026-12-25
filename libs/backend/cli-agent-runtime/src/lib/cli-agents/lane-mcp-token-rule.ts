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
 * What each lane type can enforce for a limited child session (ask or
 * auto-edit). An entry exists for every lane type, so a new lane type cannot
 * pass by omission: the type of this record fails to compile until the entry
 * is written.
 *
 * - `childBashRules`: the lane applies the Bash and path rules of the child.
 *   Only the Claude lane does: its tool gate is the same gate as the child.
 * - `readOnlyNoNetwork`: the lane has a plan mode that a test proves to deny
 *   file writes and network. No lane type has this proof yet, so a limited
 *   child starts no lane of another type, not even a plan lane.
 */
interface LimitedChildLaneCapability {
  readonly name: string;
  readonly childBashRules: boolean;
  readonly readOnlyNoNetwork: boolean;
}

const refused = (name: string): LimitedChildLaneCapability => ({
  name,
  childBashRules: false,
  readOnlyNoNetwork: false,
});

const LIMITED_CHILD_LANE_CAPABILITY: Record<CliType, LimitedChildLaneCapability> = {
  claude: { name: 'Claude', childBashRules: true, readOnlyNoNetwork: true },
  codex: refused('Codex'),
  'codex-api': refused('Codex API'),
  copilot: refused('Copilot'),
  cursor: refused('Cursor'),
  antigravity: refused('Antigravity'),
  opencode: refused('OpenCode'),
  pi: refused('Pi'),
  grok: refused('Grok'),
  kimi: refused('Kimi'),
  'ptah-cli': refused('Ptah CLI'),
};

export const LIMITED_CHILD_LANE_REFUSED_CODE = 'limited-child-lane-refused';

/**
 * A limited child never starts or resumes a lane that cannot enforce its
 * limits. Returns the refusal text, or undefined when the lane is allowed.
 * `permission` is the requested level of the lane: a plan lane passes only on
 * a lane type with a proved read-only mode without network. An unknown lane
 * type is refused. A parent without limits passes always.
 */
export function limitedChildLaneRefusal(
  cli: CliType | undefined,
  limitedByChild: boolean | undefined,
  permission?: LanePermissionMode,
): string | undefined {
  if (limitedByChild !== true || cli === undefined) return undefined;
  const capability = LIMITED_CHILD_LANE_CAPABILITY[cli] as
    | LimitedChildLaneCapability
    | undefined;
  if (capability?.childBashRules) return undefined;
  if (capability?.readOnlyNoNetwork && permission === 'plan') return undefined;
  return (
    `[${LIMITED_CHILD_LANE_REFUSED_CODE}] A limited child session cannot start or resume a ` +
    `${capability?.name ?? String(cli)} lane, because this lane type cannot enforce the ` +
    'permission level of the child. Use a Claude lane, or run the parent session in yolo.'
  );
}
