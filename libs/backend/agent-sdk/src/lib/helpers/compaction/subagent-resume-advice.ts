/**
 * Whether a subagent should be resumed or replaced by a fresh one, from what
 * the subagent budget monitor knows about it, and the refusal text for a
 * SendMessage that must not reach it.
 */
import type { AgentBudgetState } from './subagent-budget-monitor';

export type SubagentResumeAdvice = 'fresh' | 'resume';

/**
 * A refusal for a SendMessage target, or null to permit forwarding.
 *
 * Refuse only for an SDK outcome, an explicit stop, or handoff finalization in flight.
 * A completed advisory handoff also sets `state.stopped`, so use the explicit
 * stop state to distinguish those cases.
 */
export function buildBudgetResumeRefusal(state: AgentBudgetState, id = 'this agent'): string | null {
  const guidance = state.recordPath
    ? `Start a new agent with a short brief from the handoff record.`
    : `Start a new agent with a short brief from the available context.`;
  const record = state.recordPath ? ` (handoff record: ${state.recordPath})` : '';
  if (state.sdkOutcome) return `The SDK reports that ${id} ${state.sdkOutcome}. ${guidance}`;
  if (state.stopState === 'stopped' || state.lifecycle === 'stopped') {
    return `Ptah stopped this agent${record}. ${guidance}`;
  }
  if (state.lifecycle === 'finalizing' || state.stopState === 'pending') {
    return `${id} is returning its handoff to Ptah. Wait for the handoff before delegating more work.`;
  }
  return null;
}

export interface SubagentResumeAdviceInput {
  /** The agent was explicitly stopped. */
  readonly stopped: boolean;
  readonly cacheState: 'warm' | 'cold';
  /** Last known context size; `undefined` when the monitor saw no usage. */
  readonly contextTokens: number | undefined;
  /** `compaction.subagentHandoffTokens`. */
  readonly handoffTokens: number;
  /** Fraction of the handoff size at which to give budget advice. */
  readonly warningRatio?: number;
  readonly budgetReached: boolean;
}

/**
 * Recommend a fresh subagent for an explicit stop or a cold prompt cache.
 * Budget measurements are available to callers for advisory copy.
 */
export function adviseSubagentResume(
  input: SubagentResumeAdviceInput,
): SubagentResumeAdvice {
  return input.stopped || input.cacheState === 'cold' ? 'fresh' : 'resume';
}
