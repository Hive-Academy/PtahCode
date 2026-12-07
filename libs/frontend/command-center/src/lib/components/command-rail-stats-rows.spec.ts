import { formatCost, formatDuration, formatTokens } from '@ptah-extension/chat-ui';
import type {
  MonitoredAgent,
  SubagentRecord,
} from '@ptah-extension/chat-streaming';
import type { SessionStatsEntry } from '@ptah-extension/shared';
import type { CommandWorkNode } from '../model/command-center.store';
import {
  childStatsOf,
  childStatsRows,
  headerMetrics,
  laneStatsRows,
  nodeElapsed,
  railHeaderMetrics,
  railNodeUsage,
  subagentStatsRows,
} from './command-rail-stats-rows';

const labels = (rows: readonly { label: string }[]): string[] =>
  rows.map((row) => row.label);

describe('childStatsRows', () => {
  it('is empty without stats', () => {
    expect(childStatsRows(null)).toEqual([]);
  });

  it('lists every reported figure and marks tokens and cost provisional', () => {
    expect(
      childStatsRows({
        messages: 4,
        tokens: 1200,
        costUsd: 0.25,
        active: 2,
        provisional: true,
      }),
    ).toEqual([
      { label: 'Messages', value: '4' },
      { label: 'Tokens', value: formatTokens(1200), provisional: true },
      { label: 'Cost', value: formatCost(0.25), provisional: true },
      { label: 'Active', value: '2' },
    ]);
  });

  it('omits missing figures, never showing 0 for them', () => {
    const rows = childStatsRows({ tokens: 0 });
    expect(labels(rows)).toEqual(['Tokens']);
    expect(rows[0]).toMatchObject({ provisional: false });
  });
});

describe('childStatsOf', () => {
  const entry = (patch: Record<string, unknown>) =>
    ({
      messageCount: 3,
      provisional: false,
      tokenCount: 900,
      totalCost: 0.1,
      ...patch,
    }) as unknown as SessionStatsEntry;

  it('maps every finite figure of a child session', () => {
    expect(childStatsOf(entry({}))).toEqual({
      messages: 3,
      provisional: false,
      tokens: 900,
      costUsd: 0.1,
    });
  });

  it('leaves out a provisional zero message count and non-finite figures', () => {
    expect(
      childStatsOf(
        entry({
          provisional: true,
          messageCount: 0,
          tokenCount: Number.NaN,
          totalCost: null,
        }),
      ),
    ).toEqual({ provisional: true });
  });
});

describe('subagentStatsRows', () => {
  const record = (fields: Partial<SubagentRecord>): SubagentRecord =>
    fields as unknown as SubagentRecord;

  it('lists tokens, tool uses, duration and the last tool', () => {
    expect(
      subagentStatsRows(
        record({
          totalTokens: 5000,
          toolUses: 3,
          durationMs: 65_000,
          lastToolName: 'Read',
        }),
      ),
    ).toEqual([
      { label: 'Tokens', value: formatTokens(5000) },
      { label: 'Tool uses', value: '3' },
      { label: 'Duration', value: formatDuration(65_000) },
      { label: 'Last tool', value: 'Read' },
    ]);
  });

  it('omits zero tokens and non-finite figures', () => {
    expect(
      labels(
        subagentStatsRows(
          record({ totalTokens: 0, toolUses: Number.NaN, durationMs: Infinity }),
        ),
      ),
    ).toEqual([]);
    expect(
      labels(subagentStatsRows(record({ totalTokens: Number.NaN, toolUses: 0 }))),
    ).toEqual(['Tool uses']);
  });
});

describe('laneStatsRows', () => {
  const agent = (fields: Partial<MonitoredAgent>): MonitoredAgent =>
    fields as unknown as MonitoredAgent;

  it('shows the exact provider total and live elapsed time', () => {
    expect(
      laneStatsRows(
        agent({ usageTotals: { totalTokens: 900 }, startedAt: 1_000 }),
        61_000,
      ),
    ).toEqual([
      { label: 'Tokens', value: formatTokens(900), provisional: false },
      { label: 'Elapsed', value: formatDuration(60_000) },
    ]);
  });

  it('marks a split input/output sum provisional and uses Ran once completed', () => {
    expect(
      laneStatsRows(
        agent({
          usageTotals: { inputTokens: 100, outputTokens: 50 },
          startedAt: 1_000,
          completedAt: 11_000,
        }),
        99_000,
      ),
    ).toEqual([
      { label: 'Tokens', value: formatTokens(150), provisional: true },
      { label: 'Ran', value: formatDuration(10_000) },
    ]);
  });

  it('omits unreported tokens and a non-finite start, and never goes negative', () => {
    expect(laneStatsRows(agent({ startedAt: Number.NaN }), 5_000)).toEqual([]);
    expect(laneStatsRows(agent({ startedAt: 9_000 }), 5_000)).toEqual([
      { label: 'Elapsed', value: formatDuration(0) },
    ]);
  });

  it('adds a Cost row for a lane that reports cost without tokens, as the header does (VR-11)', () => {
    expect(
      laneStatsRows(agent({ usageTotals: { costUsd: 0.42 }, startedAt: 1_000 }), 61_000),
    ).toEqual([
      { label: 'Cost', value: formatCost(0.42) },
      { label: 'Elapsed', value: formatDuration(60_000) },
    ]);
    expect(
      labels(laneStatsRows(agent({ usageTotals: { costUsd: Number.NaN } }), 0)),
    ).not.toContain('Cost');
  });
});

describe('headerMetrics', () => {
  const NOW = 10_000_000;
  const root: CommandWorkNode = {
    id: 'root:tab',
    kind: 'root',
    parentId: null,
    label: 'Ptah',
    providerId: 'anthropic',
    state: 'running',
    startedAt: NOW - 724_000,
    tabId: 'tab',
  };
  const child: CommandWorkNode = {
    ...root,
    id: 'child:1',
    kind: 'child',
    parentId: 'root:tab',
    state: 'completed',
    startedAt: NOW - 400_000,
    updatedAt: NOW - 32_000,
  };
  const keys = (list: readonly { key: string }[]) => list.map((m) => m.key);

  it('is empty without a node', () => {
    expect(headerMetrics(null, null, NOW, { running: 0, total: 0 })).toEqual([]);
  });

  it('shows Agents, Elapsed and Tokens for working root, tinted while agents run', () => {
    const list = headerMetrics(
      root,
      { tokens: 48_200, costUsd: 0.31 },
      NOW,
      { running: 3, total: 5 },
    );
    expect(keys(list)).toEqual(['agents', 'elapsed', 'tokens']);
    expect(list[0]).toMatchObject({
      value: '3',
      unit: '/5',
      tone: 'info',
      accessibleLabel: 'Agents: 3 of 5 running',
    });
    expect(list[1]).toMatchObject({
      label: 'Elapsed',
      value: formatDuration(724_000),
    });
    expect(list[2]).toMatchObject({
      value: formatTokens(48_200),
      detail: `Cost ${formatCost(0.31)}`,
    });
  });

  it('shows a muted 0 for an idle root and leaves out unknown figures', () => {
    const list = headerMetrics(
      { ...root, state: 'idle' },
      null,
      NOW,
      { running: 0, total: 0 },
    );
    expect(keys(list)).toEqual(['agents']);
    expect(list[0]).toMatchObject({ value: '0', tone: 'neutral' });
    expect(list[0].unit).toBeUndefined();
    expect(list.some((m) => m.value.includes('—'))).toBe(false);
  });

  it('drops Agents for a child and reads Ran once finished', () => {
    const list = headerMetrics(child, { tokens: 92_400 }, NOW, {
      running: 2,
      total: 4,
    });
    expect(keys(list)).toEqual(['elapsed', 'tokens']);
    expect(list[0]).toMatchObject({
      label: 'Ran',
      value: formatDuration(368_000),
    });
  });

  it('replaces Tokens with Cost only when the node reports cost alone', () => {
    const list = headerMetrics(
      child,
      { costUsd: 0.31, provisional: true },
      NOW,
      { running: 0, total: 0 },
    );
    expect(keys(list)).toEqual(['elapsed', 'cost']);
    expect(list[1]).toMatchObject({
      value: `~${formatCost(0.31)}`,
      accessibleLabel: `Cost: ${formatCost(0.31)}, estimated`,
    });
  });

  it('marks provisional tokens with ~ and says estimated', () => {
    const [tokens] = headerMetrics(
      { ...child, startedAt: undefined },
      { tokens: 1200, provisional: true },
      NOW,
      { running: 0, total: 0 },
    );
    expect(tokens.value).toBe(`~${formatTokens(1200)}`);
    expect(tokens.accessibleLabel).toBe(
      `Tokens: ${formatTokens(1200)}, estimated`,
    );
  });

  it('has no elapsed time for a node that never started', () => {
    expect(nodeElapsed({ ...root, state: 'queued' }, NOW)).toBeNull();
  });
});

describe('railNodeUsage', () => {
  const node: CommandWorkNode = {
    id: 'root:tab',
    kind: 'root',
    parentId: null,
    label: 'Ptah',
    providerId: null,
    state: 'running',
  };

  it('reads the root session totals', () => {
    const stats = {
      tokenCount: 500,
      totalCost: null,
      provisional: true,
    } as unknown as SessionStatsEntry;
    expect(
      railNodeUsage(
        { kind: 'tab', nodeId: node.id, tabId: 'tab' },
        node,
        stats,
        {},
      ),
    ).toEqual({ tokens: 500, provisional: true });
  });

  it('reads a child from its own stats and nothing when unknown', () => {
    const child = { ...node, id: 'child:1', kind: 'child' as const };
    const binding = { kind: 'tab' as const, nodeId: child.id, tabId: 't2' };
    expect(
      railNodeUsage(binding, child, null, {
        'child:1': { tokens: 10, costUsd: 0.5, provisional: false },
      }),
    ).toEqual({ tokens: 10, costUsd: 0.5, provisional: false });
    expect(railNodeUsage(binding, child, null, {})).toBeNull();
  });

  it('reads a lane usage cost and a subagent record', () => {
    expect(
      railNodeUsage(
        {
          kind: 'lane',
          nodeId: 'cli:1',
          agent: { usageTotals: { costUsd: 0.2 } } as unknown as MonitoredAgent,
        },
        null,
        null,
        {},
      ),
    ).toEqual({ costUsd: 0.2 });
    expect(
      railNodeUsage(
        {
          kind: 'subagent',
          nodeId: 's:1',
          record: { totalTokens: 0 } as unknown as SubagentRecord,
        },
        null,
        null,
        {},
      ),
    ).toBeNull();
  });
});

describe('railHeaderMetrics', () => {
  it('composes the page signals into the header badges', () => {
    const node: CommandWorkNode = {
      id: 'root:tab',
      kind: 'root',
      parentId: null,
      label: 'Ptah',
      providerId: null,
      state: 'running',
    };
    const list = railHeaderMetrics({
      selectedNode: () => node,
      railBinding: () => ({ kind: 'tab', nodeId: node.id, tabId: 'tab' }),
      rootStats: () =>
        ({ tokenCount: 2000, totalCost: null }) as unknown as SessionStatsEntry,
      childStats: () => ({}),
      stageCounts: () => ({ running: 1 }),
      delegatedNodes: () => [{}, {}],
      page: { now: () => 0 },
    });
    expect(list.map((m) => m.key)).toEqual(['agents', 'tokens']);
    expect(list[0]).toMatchObject({ value: '1', unit: '/2', tone: 'info' });
  });
});
