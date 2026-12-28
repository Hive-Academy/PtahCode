/**
 * Defense-in-depth `PreToolUse` gate for desktop control tools (TASK_2026_2506 P1).
 *
 * Runs on the SDK side before dispatch and denies `mcp__ptah__ptah_desktop_.*`
 * calls that carry a non-empty `agent_id` (a subagent call).
 *
 * **Defense in depth only**: it cannot hide a listed tool, and a call with a
 * missing or empty `agent_id` passes this hook. The MCP caller credential flag
 * (`desktopControl`) is the enforcement control; P1 grants that flag nowhere.
 */
import type {
  HookCallback,
  HookCallbackMatcher,
  HookJSONOutput,
} from '../types/sdk-types/claude-sdk.types';

/** Matches the desktop MCP tools; the hook checks the prefix itself too. */
export const DESKTOP_SUBAGENT_HOOK_MATCHER = 'mcp__ptah__ptah_desktop_.*';
const DESKTOP_TOOL_PREFIX = 'mcp__ptah__ptah_desktop_';

export const DESKTOP_SUBAGENT_DENY_MESSAGE =
  'Desktop control tools are not available to subagents.';

export interface DesktopSubagentGate {
  /** `PreToolUse` matcher; compose ahead of the gateway gate. */
  readonly hookMatcher: HookCallbackMatcher;
}

function deny(reason: string): HookJSONOutput {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  };
}

/** Creates the `PreToolUse` matcher that denies desktop calls from subagents. */
export function createDesktopSubagentGate(): DesktopSubagentGate {
  const hook: HookCallback = async (hookInput) => {
    if (
      hookInput.hook_event_name !== 'PreToolUse' ||
      !hookInput.tool_name.startsWith(DESKTOP_TOOL_PREFIX)
    ) {
      return {};
    }
    const agentId = (hookInput as { agent_id?: unknown }).agent_id;
    if (typeof agentId !== 'string' || agentId.trim().length === 0) {
      return {};
    }
    return deny(DESKTOP_SUBAGENT_DENY_MESSAGE);
  };

  return {
    hookMatcher: {
      matcher: DESKTOP_SUBAGENT_HOOK_MATCHER,
      hooks: [hook],
    },
  };
}
