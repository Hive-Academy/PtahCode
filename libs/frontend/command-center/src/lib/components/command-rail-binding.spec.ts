import type {
  MonitoredAgent,
  SubagentRecord,
} from '@ptah-extension/chat-streaming';
import type { CommandWorkNode } from '../model/command-center.store';
import {
  isDisplayWorkerBinding,
  railPanelTabindex,
  resolveRailBinding,
  resolveWindowDockTabId,
  type RailBindingSources,
} from './command-rail-binding';

const root: CommandWorkNode = {
  id: 'root:session',
  kind: 'root',
  parentId: null,
  label: 'Orchestrator',
  providerId: null,
  state: 'running',
};
const child: CommandWorkNode = {
  id: 'child:one',
  kind: 'child',
  parentId: root.id,
  label: 'Child',
  providerId: null,
  state: 'running',
  tabId: 'child-tab',
  task: 'Write the report.',
};
const sdk: CommandWorkNode = {
  id: 'sdk:sess-1:a1',
  kind: 'agent',
  agentKind: 'sdk',
  parentId: root.id,
  label: 'Explore',
  providerId: null,
  state: 'running',
  agentId: 'a1',
  parentSessionId: 'sess-1',
  task: 'Map the repo.',
};
const cli: CommandWorkNode = {
  id: 'cli:lane-1',
  kind: 'agent',
  agentKind: 'cli',
  parentId: root.id,
  label: 'Codex',
  providerId: null,
  state: 'running',
  agentId: 'lane-1',
};

const sources = (
  overrides: Partial<RailBindingSources> = {},
): RailBindingSources => ({
  openTabIds: new Set(['root-tab', 'child-tab']),
  rootTabId: 'root-tab',
  agents: [],
  subagents: new Map(),
  ...overrides,
});
const record = (fields: Partial<SubagentRecord>): SubagentRecord =>
  fields as unknown as SubagentRecord;

describe('resolveRailBinding', () => {
  it('is no-session without a node', () => {
    expect(resolveRailBinding(null, sources())).toEqual({
      kind: 'none',
      nodeId: null,
      reason: 'no-session',
      summary: null,
    });
  });

  it("binds the root to the orchestrator's open tab", () => {
    expect(resolveRailBinding(root, sources())).toEqual({
      kind: 'tab',
      nodeId: root.id,
      tabId: 'root-tab',
    });
  });

  it('is no-session for the root when its tab is not open', () => {
    expect(
      resolveRailBinding(root, sources({ openTabIds: new Set() })),
    ).toMatchObject({ kind: 'none', reason: 'no-session', summary: null });
    expect(
      resolveRailBinding(root, sources({ rootTabId: null })),
    ).toMatchObject({ kind: 'none', reason: 'no-session' });
  });

  it('binds an open child to its own tab, and an unopened one to ended', () => {
    expect(resolveRailBinding(child, sources())).toEqual({
      kind: 'tab',
      nodeId: child.id,
      tabId: 'child-tab',
    });
    expect(
      resolveRailBinding(child, sources({ openTabIds: new Set(['root-tab']) })),
    ).toEqual({
      kind: 'none',
      nodeId: child.id,
      reason: 'ended',
      summary: 'Write the report.',
      label: 'Child',
    });
  });

  it('is not-started for an agent node with no agent id yet', () => {
    expect(
      resolveRailBinding({ ...sdk, agentId: undefined }, sources()),
    ).toMatchObject({ kind: 'none', reason: 'not-started', label: 'Explore' });
  });

  it('matches an SDK subagent by session and agent id', () => {
    const own = record({
      parentToolUseId: 'tool-1',
      agentId: 'a1',
      parentSessionId: 'sess-1',
    });
    const other = record({
      parentToolUseId: 'tool-2',
      agentId: 'a1',
      parentSessionId: 'sess-2',
    });
    const subagents = new Map([
      ['tool-2', other],
      ['tool-1', own],
    ]);
    expect(resolveRailBinding(sdk, sources({ subagents }))).toEqual({
      kind: 'subagent',
      nodeId: sdk.id,
      record: own,
    });
  });

  it('falls back to parentToolUseId when the record has no agent id', () => {
    const own = record({ parentToolUseId: 'a1', parentSessionId: 'sess-1' });
    expect(
      resolveRailBinding(sdk, sources({ subagents: new Map([['a1', own]]) })),
    ).toMatchObject({ kind: 'subagent', record: own });
  });

  it('never binds an SDK node to a record from another session', () => {
    const other = record({ agentId: 'a1', parentSessionId: 'sess-2' });
    expect(
      resolveRailBinding(sdk, sources({ subagents: new Map([['x', other]]) })),
    ).toMatchObject({ kind: 'none', reason: 'not-started' });
  });

  it('binds a CLI lane to its monitored agent, else not-started', () => {
    const agent = { agentId: 'lane-1' } as unknown as MonitoredAgent;
    expect(resolveRailBinding(cli, sources({ agents: [agent] }))).toEqual({
      kind: 'lane',
      nodeId: cli.id,
      agent,
    });
    expect(resolveRailBinding(cli, sources())).toMatchObject({
      kind: 'none',
      reason: 'not-started',
    });
  });
});

describe('isDisplayWorkerBinding', () => {
  it('is true for subagents, lanes and agents that have not started', () => {
    expect(
      isDisplayWorkerBinding({ kind: 'subagent', nodeId: 'n', record: record({}) }),
    ).toBe(true);
    expect(
      isDisplayWorkerBinding({
        kind: 'lane',
        nodeId: 'n',
        agent: {} as MonitoredAgent,
      }),
    ).toBe(true);
    expect(
      isDisplayWorkerBinding({
        kind: 'none',
        nodeId: 'n',
        reason: 'not-started',
        summary: null,
      }),
    ).toBe(true);
  });

  it('is false for tabs, ended children and no session', () => {
    expect(
      isDisplayWorkerBinding({ kind: 'tab', nodeId: 'n', tabId: 't' }),
    ).toBe(false);
    for (const reason of ['ended', 'no-session'] as const)
      expect(
        isDisplayWorkerBinding({
          kind: 'none',
          nodeId: 'n',
          reason,
          summary: null,
        }),
      ).toBe(false);
  });
});

describe('railPanelTabindex', () => {
  const tab = { kind: 'tab', nodeId: 'n', tabId: 't' } as const;
  const notStarted = {
    kind: 'none',
    nodeId: 'n',
    reason: 'not-started',
    summary: null,
  } as const;

  it('gives Live a tab stop only before there is a session', () => {
    expect(railPanelTabindex(tab, false, false).live).toBeNull();
    expect(railPanelTabindex(notStarted, false, false).live).toBeNull();
    expect(
      railPanelTabindex(
        { kind: 'none', nodeId: null, reason: 'no-session', summary: null },
        false,
        false,
      ).live,
    ).toBe(0);
  });

  it('drops the Display tab stop for cards or the worker state (RR-03)', () => {
    expect(railPanelTabindex(tab, false, false).display).toBe(0);
    expect(railPanelTabindex(tab, false, true).display).toBeNull();
    expect(railPanelTabindex(notStarted, false, false).display).toBeNull();
  });

  it('gives Work a tab stop only without rows; Stats always', () => {
    expect(railPanelTabindex(tab, true, false)).toMatchObject({
      work: null,
      stats: 0,
    });
    expect(railPanelTabindex(tab, false, false).work).toBe(0);
  });
});

describe('resolveWindowDockTabId', () => {
  const open = new Set(['root-tab', 'child-tab']);
  const at = (
    dockTabId: string | null,
    openTabIds: ReadonlySet<string> = open,
    rootTabId: string | null = 'root-tab',
  ) => ({ dockTabId, openTabIds, rootTabId });

  it('follows the bound tab', () => {
    expect(resolveWindowDockTabId(at('child-tab'), 'root-tab')).toBe('child-tab');
  });

  it('keeps the last tab while a worker is bound and that tab is open', () => {
    expect(resolveWindowDockTabId(at(null), 'child-tab')).toBe('child-tab');
  });

  it('falls back to the open root tab when the last tab closed (RR-02)', () => {
    expect(
      resolveWindowDockTabId(at(null, new Set(['root-tab'])), 'child-tab'),
    ).toBe('root-tab');
    expect(resolveWindowDockTabId(at(null), null)).toBe('root-tab');
  });

  it('is null when neither the last tab nor the root tab is open', () => {
    expect(resolveWindowDockTabId(at(null, new Set()), 'child-tab')).toBeNull();
    expect(resolveWindowDockTabId(at(null, open, null), null)).toBeNull();
  });
});
