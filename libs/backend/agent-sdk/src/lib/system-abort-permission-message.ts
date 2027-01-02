/**
 * Deny window for UNROUTABLE permission requests only — those with no valid
 * UUID session/tab surface to render the prompt (the broadcast-fallback case,
 * e.g. gateway `gw-<id>` tabs). Routable webview requests keep an infinite wait
 * so a user can legitimately take minutes to answer. See F2 in TASK_2026_155.
 */
export const UNROUTABLE_PERMISSION_TIMEOUT_MS = 60_000;

import {
  formatPermissionHostClosure,
  type PermissionDecisionOrigin,
} from '@ptah-extension/shared';

export type { PermissionDecisionOrigin } from '@ptah-extension/shared';

/**
 * Model-facing text for a denial Ptah manufactured. Callers send it with
 * `interrupt: false` so the CLI does not replace it with a canned refusal that
 * tells the model to stop and wait. Nobody decided anything (TASK_2026_247).
 */
export function buildSystemAbortPermissionMessage(
  toolName: string,
  internalReason: string,
): string {
  return `Ptah host closed the permission request for tool "${toolName}" because the session was being torn down (for example an authentication or configuration change) or the prompt could not be routed to any UI surface before its deadline. No decision was made on this request. The operation may be retried once the session is available again. Internal reason: "${internalReason}".`;
}

export function formatHostPermissionDenial(
  tool: string,
  reason: string,
  guidance: string,
): string {
  return `Ptah host denied ${tool} because ${reason}. ${guidance}`;
}

/** Model-facing text for a bot run call that needs an answer nobody can give. */
export function buildBotNoPromptDenyMessage(toolName: string): string {
  return formatHostPermissionDenial(
    toolName,
    'this bot run has no interactive surface and cannot ask for approval',
    toolName === 'AskUserQuestion' || toolName === 'ExitPlanMode'
      ? "The bot's approval rules must allow a tool before it can run without prompting; continue without interactive user input."
      : "The bot's approval rules must allow this tool before it can run in a bot run.",
  );
}

/** Model-facing text for a permission request that the host resolved by itself. */
export function buildHostPermissionDenyMessage(
  toolName: string,
  origin: PermissionDecisionOrigin,
  guidance?: string,
): string {
  return formatPermissionHostClosure(origin, toolName, guidance);
}
