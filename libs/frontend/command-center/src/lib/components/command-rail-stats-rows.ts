import { formatCost, formatDuration, formatTokens } from '@ptah-extension/chat-ui';
import type {
  MonitoredAgent,
  SubagentRecord,
} from '@ptah-extension/chat-streaming';
import { cliUsageTokenTotal } from '@ptah-extension/shared';
import type { CommandChildStats } from './command-node-detail.component';
import type { CommandNodeStatsRow } from './command-node-stats.component';

/**
 * Rows of the Stats tab "This node" grid (rail spec §4 Stats), one builder per
 * bound node kind. A figure the source did not report is omitted, never 0.
 */
const finite = (value: number | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** "This node" figures of a child session (rail spec §4 Stats); missing ones are omitted. */
export function childStatsRows(
  stats: CommandChildStats | null,
): CommandNodeStatsRow[] {
  if (!stats) return [];
  const provisional = stats.provisional === true;
  return [
    ...(stats.messages !== undefined
      ? [{ label: 'Messages', value: String(stats.messages) }]
      : []),
    ...(stats.tokens !== undefined
      ? [{ label: 'Tokens', value: formatTokens(stats.tokens), provisional }]
      : []),
    ...(stats.costUsd !== undefined
      ? [{ label: 'Cost', value: formatCost(stats.costUsd), provisional }]
      : []),
    ...(stats.active !== undefined
      ? [{ label: 'Active', value: String(stats.active) }]
      : []),
  ];
}

/** An SDK subagent's own record: tokens, tool uses, duration, last tool. */
export function subagentStatsRows(record: SubagentRecord): CommandNodeStatsRow[] {
  return [
    ...(finite(record.totalTokens) && record.totalTokens > 0
      ? [{ label: 'Tokens', value: formatTokens(record.totalTokens) }]
      : []),
    ...(finite(record.toolUses)
      ? [{ label: 'Tool uses', value: String(record.toolUses) }]
      : []),
    ...(finite(record.durationMs)
      ? [{ label: 'Duration', value: formatDuration(record.durationMs) }]
      : []),
    ...(record.lastToolName
      ? [{ label: 'Last tool', value: record.lastToolName }]
      : []),
  ];
}

/** A CLI lane's reported tokens and its run time. */
export function laneStatsRows(
  agent: MonitoredAgent,
  now: number,
): CommandNodeStatsRow[] {
  const tokens = cliUsageTokenTotal(agent.usageTotals ?? null);
  const end = agent.completedAt ?? now;
  return [
    ...(tokens
      ? [
          {
            label: 'Tokens',
            value: formatTokens(tokens.value),
            provisional: !tokens.exact,
          },
        ]
      : []),
    ...(finite(agent.startedAt)
      ? [
          {
            label: agent.completedAt ? 'Ran' : 'Elapsed',
            value: formatDuration(Math.max(0, end - agent.startedAt)),
          },
        ]
      : []),
  ];
}
