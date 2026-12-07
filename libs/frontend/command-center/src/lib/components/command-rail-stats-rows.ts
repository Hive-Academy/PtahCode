import {
  formatCost,
  formatDuration,
  formatTokens,
} from '@ptah-extension/chat-ui';
import type {
  MonitoredAgent,
  SubagentRecord,
} from '@ptah-extension/chat-streaming';
import { cliUsageTokenTotal } from '@ptah-extension/shared';
import type { SessionStatsEntry } from '@ptah-extension/shared';
import { Clock, Coins, Hash, Users } from 'lucide-angular';
import type { LucideIconData } from 'lucide-angular';
import type {
  CommandWorkNode,
  CommandWorkState,
} from '../model/command-center.store';
import type { CommandRailBinding } from './command-live-panel.component';
import type { CommandChildStats } from './command-node-detail.component';
import type { CommandNodeStatsRow } from './command-node-stats.component';

/** A child session's stats for the rail: a figure that is missing or not finite is left out, never 0. */
export function childStatsOf(snapshot: SessionStatsEntry): CommandChildStats {
  const { messageCount, provisional, tokenCount, totalCost } = snapshot;
  return {
    ...(!provisional || messageCount > 0 ? { messages: messageCount } : {}),
    provisional,
    ...(typeof tokenCount === 'number' && Number.isFinite(tokenCount)
      ? { tokens: tokenCount }
      : {}),
    ...(typeof totalCost === 'number' && Number.isFinite(totalCost)
      ? { costUsd: totalCost }
      : {}),
  };
}

/** One stat badge of the rail header (dock/header spec §2.2): at most three, never a dash. */
export interface CommandHeaderMetric {
  readonly key: 'agents' | 'elapsed' | 'tokens' | 'cost';
  /** Visible label under the value ("Agents", "Elapsed", "Ran", "Tokens", "Cost"). */
  readonly label: string;
  /** Visible value, with "~" in front when provisional. */
  readonly value: string;
  /** Smaller text after the value ("/5"). */
  readonly unit?: string;
  readonly icon: LucideIconData;
  /** `info` tints the badge with the run ink (Agents while any run). */
  readonly tone: 'neutral' | 'info';
  /** Group name read once by assistive tech ("Agents: 3 of 5 running"). */
  readonly accessibleLabel: string;
  /** Tooltip text, for example the cost behind a Tokens badge. */
  readonly detail?: string;
}

/** Token and cost figures of the bound node; a missing figure is undefined, never 0. */
export interface CommandNodeUsage {
  readonly tokens?: number;
  readonly costUsd?: number;
  readonly provisional?: boolean;
}

const LIVE_STATES: ReadonlySet<CommandWorkState> = new Set([
  'running',
  'starting',
]);
const TERMINAL_STATES: ReadonlySet<CommandWorkState> = new Set([
  'completed',
  'failed',
  'cancelled',
]);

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
export function subagentStatsRows(
  record: SubagentRecord,
): CommandNodeStatsRow[] {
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

/** A CLI lane's reported tokens, cost (as the header shows it, VR-11) and run time. */
export function laneStatsRows(
  agent: MonitoredAgent,
  now: number,
): CommandNodeStatsRow[] {
  const tokens = cliUsageTokenTotal(agent.usageTotals ?? null);
  const cost = agent.usageTotals?.costUsd;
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
    ...(usable(cost) ? [{ label: 'Cost', value: formatCost(cost) }] : []),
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

const usable = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * Tokens and cost of the node the rail is bound to, from the same sources as
 * the Stats tab: the root session, a child session, an SDK subagent record or
 * a CLI lane's folded usage.
 */
export function railNodeUsage(
  binding: CommandRailBinding,
  node: CommandWorkNode | null,
  rootStats: SessionStatsEntry | null,
  childStats: Readonly<Record<string, CommandChildStats>>,
): CommandNodeUsage | null {
  switch (binding.kind) {
    case 'subagent': {
      const tokens = binding.record.totalTokens;
      return usable(tokens) && tokens > 0 ? { tokens } : null;
    }
    case 'lane': {
      const usage = binding.agent.usageTotals ?? null;
      const tokens = cliUsageTokenTotal(usage);
      const cost = usage?.costUsd;
      return tokens || usable(cost)
        ? {
            ...(tokens
              ? { tokens: tokens.value, provisional: !tokens.exact }
              : {}),
            ...(usable(cost) ? { costUsd: cost } : {}),
          }
        : null;
    }
    default: {
      if (!node) return null;
      if (node.kind === 'root') {
        if (!rootStats) return null;
        return {
          ...(usable(rootStats.tokenCount)
            ? { tokens: rootStats.tokenCount }
            : {}),
          ...(usable(rootStats.totalCost)
            ? { costUsd: rootStats.totalCost }
            : {}),
          provisional: rootStats.provisional === true,
        };
      }
      const child = childStats[node.id];
      return child
        ? {
            tokens: child.tokens,
            costUsd: child.costUsd,
            provisional: child.provisional,
          }
        : null;
    }
  }
}

/** "Elapsed" while the node runs, "Ran" once it ended; null when unknown. */
export function nodeElapsed(
  node: CommandWorkNode | null,
  now: number,
): { label: 'Elapsed' | 'Ran'; value: string } | null {
  if (!node || node.startedAt === undefined) return null;
  if (LIVE_STATES.has(node.state))
    return {
      label: 'Elapsed',
      value: formatDuration(Math.max(0, now - node.startedAt)),
    };
  if (TERMINAL_STATES.has(node.state) && node.updatedAt !== undefined)
    return {
      label: 'Ran',
      value: formatDuration(Math.max(0, node.updatedAt - node.startedAt)),
    };
  return null;
}

/**
 * The rail header's stat badges (dock/header spec §2.2, D37): Agents (root
 * only), Elapsed or Ran, then Tokens, or Cost when the node reports cost and
 * no tokens. A figure the source did not report is left out, so the hero
 * takes its width; there is never a dash.
 */
export function headerMetrics(
  node: CommandWorkNode | null,
  usage: CommandNodeUsage | null,
  now: number,
  agents: { readonly running: number; readonly total: number },
): CommandHeaderMetric[] {
  if (!node) return [];
  const metrics: CommandHeaderMetric[] = [];
  if (node.kind === 'root') {
    const { running, total } = agents;
    metrics.push({
      key: 'agents',
      label: 'Agents',
      value: String(total > 0 ? running : 0),
      ...(total > 0 ? { unit: `/${total}` } : {}),
      icon: Users,
      tone: running > 0 ? 'info' : 'neutral',
      accessibleLabel:
        total > 0
          ? `Agents: ${running} of ${total} running`
          : 'Agents: none delegated',
    });
  }
  const elapsed = nodeElapsed(node, now);
  if (elapsed)
    metrics.push({
      key: 'elapsed',
      label: elapsed.label,
      value: elapsed.value,
      icon: Clock,
      tone: 'neutral',
      accessibleLabel: `${elapsed.label}: ${elapsed.value}`,
    });
  const estimated = usage?.provisional === true;
  const prefix = estimated ? '~' : '';
  const spoken = estimated ? ', estimated' : '';
  const cost = usable(usage?.costUsd) ? formatCost(usage.costUsd) : null;
  if (usable(usage?.tokens)) {
    const tokens = formatTokens(usage.tokens);
    metrics.push({
      key: 'tokens',
      label: 'Tokens',
      value: `${prefix}${tokens}`,
      icon: Hash,
      tone: 'neutral',
      accessibleLabel: `Tokens: ${tokens}${spoken}${cost ? `, cost ${cost}` : ''}`,
      ...(cost ? { detail: `Cost ${prefix}${cost}` } : {}),
    });
  } else if (cost) {
    metrics.push({
      key: 'cost',
      label: 'Cost',
      value: `${prefix}${cost}`,
      icon: Coins,
      tone: 'neutral',
      accessibleLabel: `Cost: ${cost}${spoken}`,
    });
  }
  return metrics;
}

/** The page signals the rail header's badges read; the page itself satisfies it. */
export interface RailHeaderMetricSources {
  readonly selectedNode: () => CommandWorkNode | null;
  readonly railBinding: () => CommandRailBinding;
  readonly rootStats: () => SessionStatsEntry | null;
  readonly childStats: () => Readonly<Record<string, CommandChildStats>>;
  readonly stageCounts: () => { readonly running: number };
  readonly delegatedNodes: () => readonly unknown[];
  readonly page: { readonly now: () => number };
}

/** `headerMetrics` for the selected node, read from the page's own signals. */
export function railHeaderMetrics(
  sources: RailHeaderMetricSources,
): CommandHeaderMetric[] {
  const node = sources.selectedNode();
  const usage = railNodeUsage(
    sources.railBinding(),
    node,
    sources.rootStats(),
    sources.childStats(),
  );
  return headerMetrics(node, usage, sources.page.now(), {
    running: sources.stageCounts().running,
    total: sources.delegatedNodes().length,
  });
}
