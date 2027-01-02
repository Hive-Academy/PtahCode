import type { BotHostEvent } from '@ptah-extension/bots';
import type { SessionStatsEntry } from '@ptah-extension/shared';

/** The running totals of a session, as its stats owner publishes them. */
export type BotHostSessionStats = Pick<
  SessionStatsEntry,
  'tokens' | 'totalCost' | 'costBasis' | 'revision'
>;

export interface BotHostSessionStatsReader {
  snapshot(sessionId: string): BotHostSessionStats | null;
}

type BotTurnUsage = NonNullable<
  Extract<BotHostEvent, { type: 'turn-settled' }>['usage']
>;

const MICRO_USD = 1_000_000;

/**
 * Usage of one turn: the totals after it minus the totals before it, subagents
 * included. `before` is null for a session with no earlier turn. Undefined when
 * the turn added nothing or the totals went down. The cost is left out unless
 * the provider reported it.
 */
export function turnUsageBetween(
  before: BotHostSessionStats | null,
  after: BotHostSessionStats,
  costReported: boolean,
): BotTurnUsage | undefined {
  const inputTokens = after.tokens.input - (before?.tokens.input ?? 0);
  const outputTokens = after.tokens.output - (before?.tokens.output ?? 0);
  if (inputTokens < 0 || outputTokens < 0) return undefined;
  const costBefore = before === null ? 0 : before.totalCost;
  const cost =
    costReported && costBefore !== null && after.totalCost !== null
      ? Math.round((after.totalCost - costBefore) * MICRO_USD) / MICRO_USD
      : undefined;
  if (inputTokens === 0 && outputTokens === 0 && !cost) return undefined;
  return {
    inputTokens,
    outputTokens,
    ...(cost !== undefined && cost >= 0 ? { costUsd: cost } : {}),
  };
}
