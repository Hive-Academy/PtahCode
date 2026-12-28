/**
 * The rule table of a limited (unattended) session, without any prompt.
 *
 * `SdkPermissionHandler` applies it to Claude tool calls and the Pi gate to Pi
 * tool calls, so both runtimes refuse the same calls. Tool names are the
 * Claude names; a Ptah host tool has the `mcp__ptah__` prefix.
 */
import * as path from 'path';
import {
  checkLimitedChildPathArgs,
  checkPhysicalWriteTarget,
  isProtectedSettingsPath,
  PROTECTED_SETTINGS_REFUSAL,
} from './limited-child-path-args';
import {
  isLimitedChildFreePtahTool,
  isPlanChildHandoffTool,
} from './limited-child-ptah-tools';
import {
  AUTO_EDIT_TOOLS,
  SAFE_TOOLS,
  SUBAGENT_TOOLS,
} from './permission-tool-classifier';
import { isPlanLaneAllowedPtahTool } from './plan-lane-tool-policy';
import { isLimitedChildPolicy } from './sdk-permission-mode';
import { evaluateUnattendedBash } from './unattended-bash-policy';
import type { UnattendedSessionPolicy } from './unattended-session-policy.registry';

export type LimitedToolDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason: string;
      /** A free Ptah tool whose path argument leaves the child worktree. */
      readonly outsidePath: boolean;
    };

/** True for a tool that a child at level `plan` may call. */
export function isPlanChildAllowedTool(
  toolName: string,
  isGatewayTool: boolean,
): boolean {
  return (
    SAFE_TOOLS.includes(toolName) ||
    toolName === 'Task' ||
    (!isGatewayTool &&
      (isPlanLaneAllowedPtahTool(toolName) ||
        // The successor of a plan child keeps plan, so a handoff gives no more.
        isPlanChildHandoffTool(toolName)))
  );
}

/**
 * Decides one call below `yolo` and outside `plan`. A call that is not allowed
 * needs a human, for at most `policy.denyWindowMs`.
 */
export function decideLimitedToolCall(
  policy: UnattendedSessionPolicy,
  toolName: string,
  input: Record<string, unknown>,
  hostPtahTool: boolean,
): LimitedToolDecision {
  const isChild = isLimitedChildPolicy(policy);
  const refused = (reason: string, outsidePath = false) => ({
    allowed: false as const,
    reason,
    outsidePath,
  });
  if (SAFE_TOOLS.includes(toolName) || SUBAGENT_TOOLS.includes(toolName))
    return { allowed: true };
  if (hostPtahTool) {
    if (!isChild) return { allowed: true };
    // A free tool of a limited child stays free only while its path arguments
    // point inside the child worktree. An omitted path defaults to that worktree.
    if (isLimitedChildFreePtahTool(toolName)) {
      const check = checkLimitedChildPathArgs(
        toolName,
        input,
        policy.writableRoot,
      );
      return check.inside ? { allowed: true } : refused(check.reason, true);
    }
  }
  if (AUTO_EDIT_TOOLS.includes(toolName)) {
    const target = checkUnattendedWriteTarget(
      policy.writableRoot,
      toolName,
      input,
      isChild,
    );
    return target.inside ? { allowed: true } : refused(target.reason);
  }
  if (toolName === 'Bash') {
    const bash = evaluateUnattendedBash(
      input?.['command'],
      policy.bashAllowlist,
    );
    return bash.allowed
      ? { allowed: true }
      : refused(
          bash.reason ??
            'the command does not start with an allowlisted command',
        );
  }
  return refused(
    `the tool "${toolName}" is not covered by the unattended policy`,
  );
}

/**
 * Is the Write/Edit/NotebookEdit target inside `writableRoot`? The lexical
 * result and the result after symbolic links are followed must both be
 * inside. Any failure counts as "not inside".
 */
function checkUnattendedWriteTarget(
  writableRoot: string,
  toolName: string,
  input: Record<string, unknown>,
  protectSettings = false,
): { readonly inside: true } | { readonly inside: false; reason: string } {
  const key = toolName === 'NotebookEdit' ? 'notebook_path' : 'file_path';
  try {
    const target = input?.[key];
    if (typeof target !== 'string' || target.trim().length === 0) {
      return { inside: false, reason: `the ${key} argument is missing` };
    }
    if (typeof writableRoot !== 'string' || writableRoot.trim() === '') {
      return { inside: false, reason: 'no writable root is configured' };
    }
    const root = path.resolve(writableRoot);
    const relative = path.relative(root, path.resolve(root, target));
    const inside =
      relative.length > 0 &&
      relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative);
    if (!inside) {
      return {
        inside: false,
        reason: `the target ${target} is outside the writable root`,
      };
    }
    // A limited child never writes the files that hold permission rules,
    // because the SDK reads them before it asks for approval. The check
    // runs on the lexical path and on the real path after links.
    if (protectSettings && isProtectedSettingsPath(relative)) {
      return {
        inside: false,
        reason: `the target ${target} ${PROTECTED_SETTINGS_REFUSAL}`,
      };
    }
    return checkPhysicalWriteTarget(
      writableRoot,
      // The raw target: a `..` segment must reach the check before it is collapsed.
      target,
      protectSettings,
    );
  } catch (error: unknown) {
    return {
      inside: false,
      reason: `the target could not be checked (${
        error instanceof Error ? error.message : String(error)
      })`,
    };
  }
}
