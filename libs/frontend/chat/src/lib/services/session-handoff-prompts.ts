import { v4 as uuidv4 } from 'uuid';
import type { QueuedFollowUpSnapshot, SessionBudgetStage, SessionBudgetState } from '@ptah-extension/shared';
import {
  formatPercent,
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

export function reachesAutoHandoffStage(stage: SessionBudgetStage): boolean {
  return stage === 'handoff' || stage === 'limit';
}

export const HANDOFF_ADVISORY_PREFIX = 'Ptah budget monitor requested a handoff';

export const AUTOMATIC_ADVISORY_ID_PREFIX = '0b0d9e7a';

export function mintAutomaticAdvisoryId(): string {
  return AUTOMATIC_ADVISORY_ID_PREFIX + uuidv4().slice(8);
}

export function isAutomaticAdvisorySnapshot(item: QueuedFollowUpSnapshot): boolean {
  return item.clientMessageId.startsWith(AUTOMATIC_ADVISORY_ID_PREFIX) &&
    item.content.startsWith(HANDOFF_ADVISORY_PREFIX);
}

export function buildHandoffAdvisory(budget: SessionBudgetState | null): string {
  return `${HANDOFF_ADVISORY_PREFIX} ${handoffTiming(budget)}.

The session budget is advisory. Finish your current task or milestone and save its results before handing off. Let foreground and background subagents and shell tasks finish and collect their results before opening or closing a session. Record any scheduled wakeup that needs to be recreated. Record running CLI lanes and child sessions with their IDs and how to read their results. Then run the session-handoff skill in this session. Leave this session open if the transfer of running work cannot be verified.`;
}

function handoffTiming(budget: SessionBudgetState | null): string {
  if (!budget || typeof budget.used !== 'number') return 'based on this session’s budget';

  const cost = isCostMeasure(budget);
  const used = cost ? formatUsd(budget.used) : `${formatTokens(budget.used)} tokens`;
  const amount = budget.lowerBound ? `at least ${used}` : used;
  const reached = `when this session reached ${amount}`;
  if (typeof budget.percent !== 'number' || !Number.isFinite(budget.limit)) return reached;

  const limit = cost ? formatUsd(budget.limit) : `${formatTokens(budget.limit)}-token`;
  return `${reached} (${formatPercent(budget.percent)} of its ${limit} budget)`;
}
