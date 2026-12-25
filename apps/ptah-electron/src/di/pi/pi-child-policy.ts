/**
 * The limits of a Pi child session. The rules come from the shared policy
 * registry, tool table and level resolver of `agent-sdk`; this file only maps
 * Pi names to them.
 */
import {
  decideLimitedToolCall,
  isPlanChildAllowedTool,
  resolveChildResume,
  type ChildLimitMetadataReader,
  type UnattendedSessionPolicy,
  type UnattendedSessionPolicyRegistry,
} from '@ptah-extension/agent-sdk';
import type { ProviderSessionPermission } from '@ptah-extension/provider-session-contracts';
import type { PermissionChangeSource, SessionId } from '@ptah-extension/shared';
import { PiGateRefusal, type PiCallLimit } from './pi-gate';

/** Pi tools that the shared table knows under a Claude name. */
const SHARED_NAMES: ReadonlyMap<string, string> = new Map([
  ['read', 'Read'],
  ['bash', 'Bash'],
  ['edit', 'Edit'],
  ['write', 'Write'],
  // Each tool call of the sub-agent passes the same gate.
  ['Agent', 'Task'],
  ['TodoWrite', 'TodoWrite'],
  ['tool_search', 'ToolSearch'],
  ['ptah_skill_read', 'Skill'],
]);

/** A tool of Ptah's own bridge, by its catalog name. */
export function isPiHostTool(tool: string): boolean {
  return /^(?:ptah_|execute_code$)/.test(tool);
}

export interface PiLimitedCall {
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly card: Readonly<Record<string, unknown>>;
  /** The tool comes from an MCP server of the user. */
  readonly userMcp: boolean;
}

/** The reason why a call needs a human, or `undefined` for a call in policy. */
export function piCallLimit(
  policy: UnattendedSessionPolicy | undefined,
  mode: ProviderSessionPermission,
  { tool, input, card, userMcp }: PiLimitedCall,
): PiCallLimit | undefined {
  // A question gives no right, so the policy does not decide it.
  if (!policy || mode === 'yolo' || (tool === 'AskUserQuestion' && !userMcp))
    return undefined;
  const host = !userMcp && isPiHostTool(tool);
  const name = userMcp
    ? `mcp__user__${tool}`
    : (SHARED_NAMES.get(tool) ?? (host ? `mcp__ptah__${tool}` : tool));
  if (mode === 'plan')
    return isPlanChildAllowedTool(name, !host)
      ? undefined
      : {
          windowMs: 0,
          reason: limitText(policy, 'this child session is in plan mode'),
        };
  // Check the path as written and the real target that the host resolved.
  const inputs =
    name === 'Write' || name === 'Edit'
      ? [{ file_path: input['path'] }, { file_path: card['target'] }]
      : [input];
  for (const args of inputs) {
    const decision = decideLimitedToolCall(policy, name, args, host);
    if (!decision.allowed)
      return {
        windowMs: policy.denyWindowMs,
        reason: limitText(policy, decision.reason),
      };
  }
  return undefined;
}

function limitText(policy: UnattendedSessionPolicy, reason: string): string {
  return `This session, started by ${policy.ownerLabel}, needs approval for this call: ${reason}. Do not repeat the call. Continue with other work and report the blocker.`;
}

export interface PiChatModePorts {
  readonly adapter: {
    getPermissionLevel(id: string): ProviderSessionPermission | undefined;
    findLiveChatSessions(id: string): readonly { readonly tabId?: string }[];
    setSessionPermissionLevel(
      id: SessionId,
      level: ProviderSessionPermission,
      source: PermissionChangeSource,
    ): Promise<void>;
  };
  readonly store: ChildLimitMetadataReader;
  readonly registry: UnattendedSessionPolicyRegistry | undefined;
}

/**
 * Leaves plan mode after the user approved a plan. This is not a level choice
 * of the user, so it is never stored as one (`live-only`). A child gets at
 * most the level that the shared rule gives now, and stays in plan mode when
 * the rule gives `plan`.
 */
export async function leavePiPlanMode(
  { adapter, store, registry }: PiChatModePorts,
  id: SessionId,
  requested: ProviderSessionPermission,
): Promise<void> {
  const allowed = async () => {
    const stored = await store.get(id);
    const tab = adapter.findLiveChatSessions(id)[0]?.tabId;
    return (
      resolveChildResume({
        stored,
        registry,
        routingId: registry?.get(id) ? id : (tab ?? id),
        callerLevel: requested,
      })?.level ?? requested
    );
  };
  const refuse = (): never => {
    throw new PiGateRefusal(
      'failed',
      'This child session must stay in plan mode, because its parent or the user set that level. The user can change the mode in this tab.',
    );
  };
  let level = await allowed();
  if (level === 'plan') refuse();
  // The mode can change while the record is read. That change wins.
  if (adapter.getPermissionLevel(id) !== 'plan')
    throw new PiGateRefusal('failed', 'The permission mode changed.');
  await adapter.setSessionPermissionLevel(id, level, 'live-only');
  // A parent that moved during the change can be lower now.
  for (;;) {
    const now = await allowed();
    if (now === level) return;
    level = now;
    await adapter.setSessionPermissionLevel(id, level, 'live-only');
    if (level === 'plan') refuse();
  }
}
