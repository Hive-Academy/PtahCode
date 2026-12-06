import type {
  MonitoredAgent,
  SubagentRecord,
} from '@ptah-extension/chat-streaming';
import type { CommandWorkNode } from '../model/command-center.store';
import type {
  CommandRailBinding,
  CommandRailBindingNone,
} from './command-live-panel.component';

export interface RailBindingSources {
  /** Chat tabs open in the active workspace. */
  readonly openTabIds: ReadonlySet<string>;
  /** The orchestrator's chat tab. */
  readonly rootTabId: string | null;
  readonly agents: readonly MonitoredAgent[];
  readonly subagents: ReadonlyMap<string, SubagentRecord>;
}

/**
 * What the rail is bound to for the selected node (rail spec §3): its own
 * view, never a parent's transcript. Root and open child tabs stream their
 * tab; SDK subagents and CLI lanes their own monitor record, matched by the
 * node's stable keys (not by parsing `node.id`); anything else is an explicit
 * empty state.
 */
export function resolveRailBinding(
  node: CommandWorkNode | null,
  sources: RailBindingSources,
): CommandRailBinding {
  if (!node)
    return { kind: 'none', nodeId: null, reason: 'no-session', summary: null };
  const openTab = (id: string | null | undefined): string | null =>
    id && sources.openTabIds.has(id) ? id : null;
  const none = (
    reason: CommandRailBindingNone['reason'],
  ): CommandRailBindingNone => ({
    kind: 'none',
    nodeId: node.id,
    reason,
    summary: node.task ?? null,
    label: node.label,
  });
  if (node.kind === 'root') {
    const tabId = openTab(sources.rootTabId);
    return tabId
      ? { kind: 'tab', nodeId: node.id, tabId }
      : { ...none('no-session'), summary: null };
  }
  if (node.kind === 'child') {
    const tabId = openTab(node.tabId);
    return tabId ? { kind: 'tab', nodeId: node.id, tabId } : none('ended');
  }
  if (!node.agentId) return none('not-started');
  if (node.agentKind === 'cli') {
    const agent = sources.agents.find((item) => item.agentId === node.agentId);
    return agent ? { kind: 'lane', nodeId: node.id, agent } : none('not-started');
  }
  for (const record of sources.subagents.values()) {
    if (
      record.parentSessionId === node.parentSessionId &&
      (record.agentId ?? record.parentToolUseId) === node.agentId
    )
      return { kind: 'subagent', nodeId: node.id, record };
  }
  return none('not-started');
}

/**
 * True when the Display tab shows the worker empty state, which holds the
 * focusable "Show orchestrator" action (same rule as `CommandRailDisplayComponent.isWorker`).
 */
export function isDisplayWorkerBinding(binding: CommandRailBinding): boolean {
  return (
    binding.kind === 'subagent' ||
    binding.kind === 'lane' ||
    (binding.kind === 'none' && binding.reason === 'not-started')
  );
}

/**
 * Each rail panel's `tabindex` (rail spec §6): `0` only when the panel holds
 * no focusable content; a transcript, rows, cards or a "Show orchestrator"
 * action are their own tab stops.
 */
export function railPanelTabindex(
  binding: CommandRailBinding,
  hasWork: boolean,
  hasDisplays: boolean,
) {
  return {
    live: binding.kind === 'none' && binding.reason === 'no-session' ? 0 : null,
    work: hasWork ? null : 0,
    stats: 0,
    display: hasDisplays || isDisplayWorkerBinding(binding) ? null : 0,
  } as const;
}

export interface WindowDockSources {
  /** The tab the rail is bound to; null while a worker or empty state is bound. */
  readonly dockTabId: string | null;
  readonly openTabIds: ReadonlySet<string>;
  readonly rootTabId: string | null;
}

/**
 * The detached Display window's tab. It follows the rail's bound tab; while a
 * worker or empty state is bound it keeps the last tab, but only while that
 * tab is still open. Otherwise it falls back to the open root tab, else null.
 */
export function resolveWindowDockTabId(
  { dockTabId, openTabIds, rootTabId }: WindowDockSources,
  previous: string | null,
): string | null {
  if (dockTabId) return dockTabId;
  if (previous && openTabIds.has(previous)) return previous;
  return rootTabId && openTabIds.has(rootTabId) ? rootTabId : null;
}
