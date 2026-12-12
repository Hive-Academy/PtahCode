import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { SqliteMigrationRunner } from '../migration-runner';
import type { SqliteDatabase } from '../sqlite-connection.service';
import {
  SessionStatsRepository,
  type SessionUsageContribution,
} from './session-stats-repository';
import { SESSION_STORE_MIGRATIONS } from './session-store-migrations';

const logger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
};
const workspace = '/work/a';
const checkpoint: SessionUsageContribution = {
  sessionId: 'checkpoint-session',
  producer: 'codex-checkpoint',
  eventKey: 'turn',
  runId: 'shared-thread',
  nativeThreadId: 'shared-thread',
  turnId: 'checkpoint-turn',
  workspaceKey: workspace,
  modelId: 'gpt-5',
  providerId: 'openai-codex',
  occurredAtMs: 100,
  coverageStartMs: 90,
  coverageEndMs: 110,
  inputTokens: 20,
  outputTokens: 10,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  knownCostMicroUsd: null,
  costAuthority: 'unpriced',
  source: 'live',
  pricingVersion: null,
  revision: 1,
};
const replay: SessionUsageContribution = {
  ...checkpoint,
  sessionId: 'replay-session',
  producer: 'usage-import',
  turnId: 'replay-turn',
  source: 'replay',
  inputTokens: 7,
};
const lane: SessionUsageContribution = {
  ...checkpoint,
  sessionId: 'lane-session',
  producer: 'cli-lane',
  runId: 'lane-run',
  turnId: 'lane-turn',
  inputTokens: 7,
};

describe('SessionStatsRepository Codex account deduplication', () => {
  let raw: DatabaseSync;
  let repository: SessionStatsRepository;

  beforeEach(async () => {
    raw = new DatabaseSync(':memory:');
    const db = raw as unknown as SqliteDatabase;
    await new SqliteMigrationRunner(db, logger).applyAll(
      SESSION_STORE_MIGRATIONS,
      { vecExtensionLoaded: false },
    );
    repository = new SessionStatsRepository({ ready: async () => db });
  });

  afterEach(() => raw.close());

  async function expectAnalyticsTotals(totals: [string, number][]) {
    const groups = await repository.getWorkspaceUsageGroups(workspace, 0, 200);
    expect(
      groups.map(({ source, input_tokens }) => [source, input_tokens]),
    ).toEqual(totals);
  }

  async function expectBillable(
    other: SessionUsageContribution,
    kept: boolean,
  ) {
    const billable = raw.prepare(
      'SELECT billable FROM session_usage_turns WHERE session_id = ?',
    );
    expect(billable.get(checkpoint.sessionId)).toEqual({ billable: 1 });
    expect(billable.get(other.sessionId)).toEqual({ billable: kept ? 1 : 0 });
    await expectAnalyticsTotals(
      kept && other.source === 'replay'
        ? [
            ['live', 20],
            ['replay', 7],
          ]
        : [['live', kept ? 27 : 20]],
    );
  }

  describe.each([
    ['replay', replay],
    ['lane', lane],
  ] as const)('checkpoint and %s', (_producer, other) => {
    describe.each(['checkpoint first', 'checkpoint last'])('%s', (order) => {
      it.each([
        ['same named account', 'profile-a', 'profile-a', false],
        ['different named accounts', 'profile-a', 'profile-b', true],
        ['legacy ambient on both sides', undefined, undefined, false],
        ['named and legacy ambient accounts', 'profile-a', undefined, true],
        ['legacy and scoped ambient accounts', undefined, 'ambient:abcd', true],
      ] as const)('%s', async (_label, checkpointRef, otherRef, kept) => {
        const liveEvent = { ...checkpoint, accountRef: checkpointRef };
        const otherEvent = { ...other, accountRef: otherRef };
        const events =
          order === 'checkpoint first'
            ? [liveEvent, otherEvent]
            : [otherEvent, liveEvent];
        for (const event of events) await repository.recordUsage(event);

        expect(
          raw
            .prepare(
              'SELECT COUNT(*) AS count FROM session_usage_turn_accounts',
            )
            .get(),
        ).toEqual({
          count:
            Number(checkpointRef !== undefined) +
            Number(otherRef !== undefined),
        });
        await expectBillable(other, kept);
      });
    });
  });

  describe.each(['checkpoint first', 'replay first'])(
    'checkpoint run-id fallback, %s',
    (order) => {
      it.each([
        ['same account', 'profile-a', false],
        ['different accounts', 'profile-b', true],
      ] as const)('%s', async (_label, replayRef, kept) => {
        const liveEvent = {
          ...checkpoint,
          nativeThreadId: null,
          accountRef: 'profile-a',
        };
        const replayEvent = { ...replay, accountRef: replayRef };
        const events =
          order === 'checkpoint first'
            ? [liveEvent, replayEvent]
            : [replayEvent, liveEvent];
        for (const event of events) await repository.recordUsage(event);

        await expectBillable(replayEvent, kept);
      });
    },
  );

  it('restores only the covered account replay when checkpoint coverage shrinks', async () => {
    const replayA = {
      ...replay,
      eventKey: 'replay-a',
      accountRef: 'profile-a',
      occurredAtMs: 105,
    };
    const replayB = {
      ...replayA,
      eventKey: 'replay-b',
      accountRef: 'profile-b',
      inputTokens: 11,
    };
    const liveEvent = { ...checkpoint, accountRef: 'profile-a' };
    const replayBillable = raw.prepare(
      "SELECT event_key, billable FROM session_usage_turns WHERE source = 'replay' ORDER BY event_key",
    );

    await repository.recordUsage(replayA);
    await repository.recordUsage(replayB);
    expect(replayBillable.all()).toEqual([
      { event_key: 'replay-a', billable: 1 },
      { event_key: 'replay-b', billable: 1 },
    ]);
    await expectAnalyticsTotals([['replay', 18]]);

    await repository.recordUsage(liveEvent);
    expect(replayBillable.all()).toEqual([
      { event_key: 'replay-a', billable: 0 },
      { event_key: 'replay-b', billable: 1 },
    ]);
    await expectAnalyticsTotals([
      ['live', 20],
      ['replay', 11],
    ]);

    await repository.recordUsage({
      ...liveEvent,
      coverageEndMs: 104,
      revision: 2,
    });
    expect(replayBillable.all()).toEqual([
      { event_key: 'replay-a', billable: 1 },
      { event_key: 'replay-b', billable: 1 },
    ]);
    await expectAnalyticsTotals([
      ['live', 20],
      ['replay', 18],
    ]);
  });

  it.each([
    ['named', 'profile-a'],
    ['legacy ambient', undefined],
  ] as const)(
    'uses the first %s checkpoint account when a revision extends coverage',
    async (_label, accountRef) => {
      await repository.recordUsage({
        ...checkpoint,
        accountRef,
        coverageEndMs: 99,
      });
      await repository.recordUsage({ ...replay, accountRef });
      await expectBillable(replay, true);

      await repository.recordUsage({
        ...checkpoint,
        accountRef: 'profile-b',
        revision: 2,
      });
      await expectBillable(replay, false);
    },
  );

  it('uses the first replay account when a revision supplies a different account', async () => {
    await repository.recordUsage({ ...checkpoint, accountRef: 'profile-a' });
    await repository.recordUsage({ ...replay, accountRef: 'profile-b' });
    await repository.recordUsage({
      ...replay,
      accountRef: 'profile-a',
      revision: 2,
    });
    await expectBillable(replay, true);
  });
});
