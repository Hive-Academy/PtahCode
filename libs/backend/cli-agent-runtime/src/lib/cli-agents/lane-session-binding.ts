import type { AgentAdmissionAssessment } from '@ptah-extension/shared';
import type { TrackedAgent } from './tracked-agent';
import { previousResumeRecord } from './lane-restore';
import { seedResumedBudgetNotices } from './lane-budget-telemetry';

/**
 * Bind a transport's native ID and merge any resumed budget ledger. Returns the admission
 * assessment of the merged ledger, or undefined when no ledger was merged.
 */
export function bindLaneSessionId(
  tracked: TrackedAgent,
  sessionId: string | undefined,
  agents: Iterable<TrackedAgent>,
): AgentAdmissionAssessment | undefined {
  if (!sessionId || sessionId === tracked.info.cliSessionId) return undefined;
  const prior = previousResumeRecord(agents, tracked.info.cli, sessionId)?.agentBudget;
  const nowMs = Date.now();
  if (prior) seedResumedBudgetNotices(tracked, prior);
  const decision = prior && tracked.budget ? tracked.budget.rebindRecord(prior, nowMs) : undefined;
  const previous = tracked.info.cliSessionId;
  // Only a Codex bundled fallback abandons its first thread.
  const replaced = previous && (tracked.info.cli === 'codex' || tracked.info.cli === 'codex-api')
    ? [...new Set([...(tracked.info.replacesCliSessionIds ?? []), previous])]
    : tracked.info.replacesCliSessionIds;
  tracked.info = { ...tracked.info, cliSessionId: sessionId,
    ...(decision && tracked.budget ? { agentBudget: tracked.budget.record() } : {}),
    ...(replaced ? { replacesCliSessionIds: replaced } : {}) };
  return decision;
}
