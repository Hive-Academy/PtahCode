import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { inspect } from 'node:util';
import type { SessionUsageContribution } from '@ptah-extension/platform-core';
import {
  SESSION_RESIDUAL_MODEL_ID,
  UNATTRIBUTED_MODEL_ID,
} from '@ptah-extension/shared';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { SessionStatsRepository } from './session-stats-repository';
import { SESSION_STORE_MIGRATIONS } from './session-store-migrations';
import { SqliteSessionUsageSink } from './sqlite-session-usage-sink';

const namedRef = 'profile-a';
const event: SessionUsageContribution = {
  sessionId: 'session-a',
  producer: 'codex-checkpoint',
  runId: 'run-a',
  turnId: 'turn-a',
  eventKey: 'event-a',
  parentSessionId: null,
  subagentId: null,
  providerId: 'codex',
  occurredAtMs: 100,
  revision: 1,
  models: [
    {
      modelId: 'model-a',
      inputTokens: 10,
      outputTokens: 2,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      knownCostMicroUsd: 5,
      costAuthority: 'provider-reported',
    },
  ],
  totalCostMicroUsd: 5,
  totalCostAuthority: 'provider-reported',
  pricingVersion: null,
};

describe('SqliteSessionUsageSink account references', () => {
  let raw: DatabaseSync;
  let repository: SessionStatsRepository;
  let sink: SqliteSessionUsageSink;
  const logger = { error: jest.fn() };

  function accountRows() {
    return raw
      .prepare(
        'SELECT session_id, producer, event_key, account_ref FROM session_usage_turn_accounts',
      )
      .all();
  }

  function expectedAccountRow(accountRef: string) {
    return {
      session_id: event.sessionId,
      producer: event.producer,
      event_key: JSON.stringify([event.runId, event.eventKey]),
      account_ref: accountRef,
    };
  }

  beforeEach(() => {
    raw = new DatabaseSync(':memory:');
    for (const migration of SESSION_STORE_MIGRATIONS) {
      if (migration.sql) raw.exec(migration.sql);
    }
    repository = new SessionStatsRepository({
      ready: async () => raw as unknown as SqliteDatabase,
    });
    logger.error.mockClear();
    sink = new SqliteSessionUsageSink(repository, logger);
  });

  afterEach(() => raw.close());

  describe.each([
    ['named', namedRef],
    ['scoped ambient', 'ambient:' + 'a'.repeat(64)],
  ])('%s account', (_label, accountRef) => {
    it.each([
      { kind: 'model', overrides: {}, modelIds: ['model-a'] },
      {
        kind: 'unattributed',
        overrides: { models: [] },
        modelIds: [UNATTRIBUTED_MODEL_ID],
      },
      {
        kind: 'residual',
        overrides: { totalCostMicroUsd: 8 },
        modelIds: ['model-a', SESSION_RESIDUAL_MODEL_ID],
      },
    ])(
      'forwards the reference on every $kind event row',
      async ({ overrides, modelIds }) => {
        const write = jest.spyOn(repository, 'recordEvent');

        await sink.recordUsage({ ...event, ...overrides, accountRef });

        expect(write).toHaveBeenCalledTimes(1);
        expect(write).toHaveBeenCalledWith(
          modelIds.map((modelId) =>
            expect.objectContaining({ modelId, accountRef }),
          ),
        );
        expect(
          raw.prepare('SELECT model_id FROM session_usage_turns').all(),
        ).toEqual(
          expect.arrayContaining(modelIds.map((model_id) => ({ model_id }))),
        );
        expect(accountRows()).toEqual([expectedAccountRow(accountRef)]);
      },
    );
  });

  it.each([
    ['explicit ambient', { accountRef: 'ambient' }],
    ['absent reference', {}],
  ])(
    'records usage without an account row for an %s',
    async (_label, account) => {
      await sink.recordUsage({ ...event, ...account });

      expect(
        raw.prepare('SELECT model_id FROM session_usage_turns').all(),
      ).toEqual([{ model_id: 'model-a' }]);
      expect(accountRows()).toEqual([]);
    },
  );

  it.each(['aborted-before-result', 'sink-unavailable'] as const)(
    'carries the reference on an unattributed %s placeholder',
    async (missingReason) => {
      await sink.recordUsage({
        ...event,
        accountRef: namedRef,
        models: [],
        totalCostMicroUsd: null,
        totalCostAuthority: 'unpriced',
        source: 'estimated',
        missingReason,
      });

      expect(
        raw.prepare('SELECT missing_reason FROM session_usage_turns').all(),
      ).toEqual([{ missing_reason: missingReason }]);
      expect(accountRows()).toEqual([expectedAccountRow(namedRef)]);
    },
  );

  it('keeps the first account when a later revision changes the reference', async () => {
    await sink.recordUsage({ ...event, accountRef: namedRef });
    await sink.recordUsage({ ...event, revision: 2, accountRef: 'profile-b' });

    expect(
      raw.prepare('SELECT revision FROM session_usage_turns').all(),
    ).toEqual([{ revision: 2 }]);
    expect(accountRows()).toEqual([expectedAccountRow(namedRef)]);
  });

  it('keeps an SDK placeholder without an account row when a later revision supplies a reference', async () => {
    const sdkEvent = { ...event, producer: 'sdk-owner' } as const;
    const storedTurn = raw.prepare(
      'SELECT producer, revision, missing_reason FROM session_usage_turns',
    );

    await sink.recordUsage({
      ...sdkEvent,
      source: 'estimated',
      billable: false,
      missingReason: 'aborted-before-result',
    });

    expect(storedTurn.all()).toEqual([
      {
        producer: 'sdk-owner',
        revision: 1,
        missing_reason: 'aborted-before-result',
      },
    ]);
    expect(accountRows()).toEqual([]);

    await sink.recordUsage({ ...sdkEvent, revision: 2, accountRef: namedRef });

    expect(storedTurn.all()).toEqual([
      { producer: 'sdk-owner', revision: 2, missing_reason: null },
    ]);
    expect(accountRows()).toEqual([]);
  });

  it.each([1, 128])('accepts a reference of length %i', async (length) => {
    const accountRef = 'a'.repeat(length);
    await sink.recordUsage({ ...event, accountRef });

    expect(accountRows()).toEqual([expectedAccountRow(accountRef)]);
  });

  it.each([0, 129])(
    'rejects a reference of length %i and logs only the validation error',
    async (length) => {
      const accountRef = 'x'.repeat(length);

      await expect(
        sink.recordUsage({ ...event, accountRef }),
      ).rejects.toMatchObject({
        issues: [expect.objectContaining({ path: ['accountRef'] })],
      });

      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith(
        '[persistence-sqlite] rejected invalid session usage',
        expect.objectContaining({
          issues: [expect.objectContaining({ path: ['accountRef'] })],
        }),
      );
      const [, error] = logger.error.mock.calls[0];
      expect(error.issues[0]).not.toHaveProperty('input');
      const logged = inspect(logger.error.mock.calls[0], {
        depth: null,
        showHidden: true,
      });
      expect(logged).not.toContain(event.sessionId);
      if (length > 0) expect(logged).not.toContain(accountRef);
      expect(
        raw.prepare('SELECT model_id FROM session_usage_turns').all(),
      ).toEqual([]);
      expect(accountRows()).toEqual([]);
    },
  );

  it('writes one account row for a multi-model event', async () => {
    await sink.recordUsage({
      ...event,
      accountRef: namedRef,
      models: [event.models[0], { ...event.models[0], modelId: 'model-b' }],
      totalCostMicroUsd: 10,
    });

    expect(
      raw
        .prepare('SELECT model_id FROM session_usage_turns ORDER BY model_id')
        .all(),
    ).toEqual([{ model_id: 'model-a' }, { model_id: 'model-b' }]);
    expect(accountRows()).toEqual([expectedAccountRow(namedRef)]);
  });
});
