import { AgentBudgetCoordinator } from './agent-budget-coordinator';
import { bindLaneSessionId } from './lane-session-binding';
import type { TrackedAgent } from './tracked-agent';

it.each(['codex', 'codex-api'] as const)('merges a late native ID and preserves the replaced %s thread', (cli) => {
  const now = Date.now();
  const previous = Object.assign(Object.create(null) as TrackedAgent, { info: { cli, cliSessionId: 'native',
    startedAt: new Date(now - 1000).toISOString(),
    agentBudget: { weightedTokens: 90, rawTokens: 90, turnIds: ['old'],
      startedAtMs: now - 1000 } } });
  const tracked = { info: { cli, cliSessionId: 'fallback',
    startedAt: new Date(now).toISOString(), status: 'running' },
    budget: new AgentBudgetCoordinator({ warnRatio: 0.8, stopWeightedTokens: 100,
      handoffContextTokens: 50, maxDurationMin: 2 }, now) } as TrackedAgent;
  const decision = bindLaneSessionId(tracked, 'native', [previous, tracked]);
  expect(decision).toMatchObject({ phase: 'asked-handoff', reason: 'weighted-budget', measured: 90 });
  expect(tracked.info.replacesCliSessionIds).toEqual(['fallback']);
  expect(tracked.info.agentBudget?.rawTokens).toBe(90);
});
