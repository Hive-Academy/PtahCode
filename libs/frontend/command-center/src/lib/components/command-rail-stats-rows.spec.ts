import { formatCost, formatDuration, formatTokens } from '@ptah-extension/chat-ui';
import type {
  MonitoredAgent,
  SubagentRecord,
} from '@ptah-extension/chat-streaming';
import {
  childStatsRows,
  laneStatsRows,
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
});
