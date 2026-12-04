import type { SessionBudgetState } from '@ptah-extension/shared';
import {
  formatTokens,
  formatUsd,
  isCostMeasure,
} from '../components/molecules/notifications/session-budget-format';

/**
 * Budget advisories and the separate command name used for skill discovery.
 */

const SESSION_WRAP_UP_FALLBACK = `If the session-handoff skill is unavailable, prepare the handoff in this session:

1. Write a handoff document named \`HANDOFF.md\` in the folder of the task you are working on (for example its task-tracking folder). If there is no task folder, write it in the root of the current worktree. Include the goal, what is done (commits, branches, PRs), what is in progress, open problems and decisions, the key files, and the exact next steps with the verification commands.
2. Finish your reply with one fenced code block that contains a self-contained prompt I can paste into a new session to continue. The prompt must give the absolute path of the handoff document and tell the new session to read it first.`;

/** The wrap-up prompt with the session's usage filled in. */
export function buildWrapUpPrompt(budget: SessionBudgetState | null): string {
  return `${buildHandoffAdvisory(budget)}\n\n${SESSION_WRAP_UP_FALLBACK}`;
}

/**
 * The `session-handoff` skill's slash command (TASK_2026_655). Un-namespaced:
 * the SDK resolves `/session-handoff`, not `/ptah-core:session-handoff`.
 */
export const SESSION_HANDOFF_COMMAND = '/session-handoff';

export function buildHandoffAdvisory(budget: SessionBudgetState | null): string {
  return `Ptah budget monitor requested a handoff because this session used ${usedFigure(budget)} tokens.

The session budget is advisory. Finish your current task or milestone and save its results before handing off. Let foreground and background subagents and shell tasks finish and collect their results before opening or closing a session. Record any scheduled wakeup that needs to be recreated. Record running CLI lanes and child sessions with their IDs and how to read their results. Then run the session-handoff skill in this session. Leave this session open if the transfer of running work cannot be verified.`;
}


/** `41.2M`, or `$8.96 worth of` for a cost budget, so "… {used} tokens" reads. */
function usedFigure(budget: SessionBudgetState | null): string {
  if (!budget || budget.used === null) return 'a large number of';
  if (isCostMeasure(budget)) return `${formatUsd(budget.used)} worth of`;
  return formatTokens(budget.used);
}
