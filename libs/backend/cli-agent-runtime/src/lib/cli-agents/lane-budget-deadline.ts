import type { AgentBudgetRecord, AgentBudgetSettings } from '@ptah-extension/shared';
import { AgentBudgetCoordinator, turnCountOf } from './agent-budget-coordinator';
import type { TrackedAgent } from './tracked-agent';

export function createLaneBudget(settings: AgentBudgetSettings, startedAt: string, previous?: AgentBudgetRecord): AgentBudgetCoordinator {
  return new AgentBudgetCoordinator(
    settings,
    Date.parse(startedAt),
    previous ? {
      weightedTokens: previous.weightedTokens,
      rawTokens: previous.rawTokens,
      ...(previous.largestTurnTokens === undefined ? {} : { largestTurnTokens: previous.largestTurnTokens }),
      ...(previous.unavailableTurns === undefined ? {} : { unavailableTurns: previous.unavailableTurns }),
      turnIds: previous.turnIds,
      elapsedMs: 0, warned: false, stopped: false,
    } : undefined,
    previous ? turnCountOf(previous) : undefined,
    previous?.startedAtMs,
  );
}

/**
 * Arm one timer at the lane's duration advisory threshold, measured from the start of
 * its current run. Re-arming clears the prior timer. The callback re-assesses the current running
 * lane and the timer only re-arms if the threshold is still in the future.
 */
export function armLaneBudgetDeadline(tracked: TrackedAgent, isCurrent: () => boolean, onDeadline: () => void): void {
  if (!tracked.budget) return;
  clearTimeout(tracked.budgetTimer);
  tracked.budgetTimer = undefined;
  const delay = tracked.budget.nextAdmissionDeadlineMs();
  if (delay === undefined) return;
  const timer = setTimeout(() => {
    tracked.budgetTimer = undefined;
    if (!isCurrent() || tracked.info.status !== 'running') return;
    onDeadline();
    armLaneBudgetDeadline(tracked, isCurrent, onDeadline);
  }, delay);
  timer.unref();
  tracked.budgetTimer = timer;
}
