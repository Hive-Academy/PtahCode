import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import {
  canonicalUsageProviderId,
  SESSION_RESIDUAL_MODEL_ID,
  UNATTRIBUTED_MODEL_ID,
} from '@ptah-extension/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStoreDatabase } from './session-store-database';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { SESSION_STORE_MIGRATIONS } from './session-store-migrations';
import { SqliteSessionUsageSink } from './sqlite-session-usage-sink';
import type { SessionUsageContribution as LiveContribution } from '@ptah-extension/platform-core';
import {
  ANALYTICS_VALUATION_LIMIT,
  REPOSITORY_WORKTREE_LIMIT,
  SessionStatsRepository,
  type SessionUsageContribution,
} from './session-stats-repository';
import { SqliteUsageCursorRepository } from './usage-cursor-repository';
import { worktreePathKey, worktreePathKeySql } from './worktree-path-key';

function sqlValue(value: unknown): string | number | null {
  if (typeof value === 'string' || typeof value === 'number' || value === null)
    return value;
  throw new Error('Unexpected SQL parameter');
}

function openTestStore(
  file = ':memory:',
  maxMigration = Number.POSITIVE_INFINITY,
): {
  ready(): Promise<Pick<SqliteDatabase, 'exec' | 'prepare'>>;
  close(): void;
  raw: DatabaseSync;
} {
  const raw = new DatabaseSync(file);
  for (const migration of SESSION_STORE_MIGRATIONS.filter(
    (entry) => entry.version <= maxMigration,
  )) {
    if (migration.sql) raw.exec(migration.sql);
  }
  const db = adaptTestDatabase(raw);
  return { ready: async () => db, close: () => raw.close(), raw };
}

/** A second store on an already migrated database (another connection to the same file). */
function openTestStoreOn(raw: DatabaseSync): {
  ready(): Promise<Pick<SqliteDatabase, 'exec' | 'prepare'>>;
} {
  const db = adaptTestDatabase(raw);
  return { ready: async () => db };
}

function adaptTestDatabase(
  raw: DatabaseSync,
): Pick<SqliteDatabase, 'exec' | 'prepare'> {
  return {
    exec: (sql) => raw.exec(sql),
    prepare: (sql) => {
      const statement = raw.prepare(sql);
      return {
        run: (...params: unknown[]) => {
          const result = statement.run(...params.map(sqlValue));
          return {
            changes: Number(result.changes),
            lastInsertRowid: result.lastInsertRowid,
          };
        },
        get: (...params: unknown[]) => statement.get(...params.map(sqlValue)),
        all: (...params: unknown[]) => statement.all(...params.map(sqlValue)),
        iterate: function* (...params: unknown[]): IterableIterator<unknown> {
          for (const row of statement.iterate(...params.map(sqlValue)))
            yield row;
        },
      };
    },
  };
}

const contribution: SessionUsageContribution = {
  sessionId: 'session-a',
  producer: 'sdk',
  runId: 'run-a',
  turnId: 'turn-a',
  eventKey: 'result-a',
  modelId: 'model-a',
  providerId: 'anthropic',
  occurredAtMs: 86_400_000,
  inputTokens: 20,
  outputTokens: 10,
  cacheReadTokens: 3,
  cacheWriteTokens: 2,
  knownCostMicroUsd: 150,
  costAuthority: 'provider-reported',
  source: 'live',
  pricingVersion: null,
  revision: 1,
};

describe('SessionStatsRepository', () => {
  it('stores local Pi zero and API-key cost under the migrated cost-basis constraint', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      for (const [eventKey, costBasis, costAuthority, knownCostMicroUsd] of [
        ['local', 'reported', 'provider-reported', 0],
        ['paid', 'estimated', 'model-priced', 1200],
      ] as const) {
        await repository.recordUsage({
          ...contribution,
          producer: 'provider-session',
          eventKey,
          turnId: eventKey,
          providerId: 'ptah-pi',
          costBasis,
          costAuthority,
          knownCostMicroUsd,
        });
      }
      expect(
        store.raw
          .prepare(
            'SELECT event_key, cost_basis, known_cost_micro_usd FROM session_usage_turns ORDER BY event_key',
          )
          .all(),
      ).toEqual([
        { event_key: 'local', cost_basis: 'reported', known_cost_micro_usd: 0 },
        {
          event_key: 'paid',
          cost_basis: 'estimated',
          known_cost_micro_usd: 1200,
        },
      ]);
    } finally {
      store.close();
    }
  });

  it.each([
    ['claude-code', 'claude-sonnet-4'],
    ['claude-subscription', 'claude-sonnet-4'],
    [' CLAUDE-CLI ', 'claude-sonnet-4'],
    ['unknown', 'anthropic/claude-sonnet-4'],
    ['unknown', 'Opus 5.5 (medium)'],
    ['unknown', 'Haiku 4.5'],
    ['unknown', 'Sonnet 4.5'],
    ['codex', 'gpt-5'],
    ['codex-cli', 'gpt-5'],
  ])(
    'merges historical %s rows for %s and counts distinct sessions',
    async (alias, modelId) => {
      const store = openTestStore();
      try {
        const repository = new SessionStatsRepository(store);
        const base = { ...contribution, modelId, workspaceKey: '/work/a' };
        const providerId = canonicalUsageProviderId(alias, modelId);
        await repository.recordUsage({ ...base, providerId: alias });
        await repository.recordUsage({
          ...base,
          providerId,
          eventKey: 'second',
        });
        expect(
          await repository.getWorkspaceUsageGroups('/work/a', 0, 172_800_000),
        ).toMatchObject([
          {
            provider_id: providerId,
            model_id: modelId,
            input_tokens: 40,
            known_cost_micro_usd: 300,
            session_count: 1,
          },
        ]);
      } finally {
        store.close();
      }
    },
  );

  it('stores the applied model rate with a new row and leaves a row without one valid', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const rate = {
        inputMicroUsdPerMtok: 3_000_000,
        outputMicroUsdPerMtok: 15_000_000,
        cacheReadMicroUsdPerMtok: 300_000,
        cacheCreationMicroUsdPerMtok: 3_750_000,
        source: 'bundled' as const,
        version: 'v1',
      };
      await repository.recordUsage({
        ...contribution,
        modelId: 'model-rated',
        eventKey: 'rated',
        rate,
      });
      // A producer without rate evidence (an import, an old row) writes NULLs.
      await repository.recordUsage({
        ...contribution,
        modelId: 'model-legacy',
        eventKey: 'legacy',
      });
      expect(
        store.raw
          .prepare(
            `SELECT model_id, input_rate_micro_usd_per_mtok, output_rate_micro_usd_per_mtok,
        cache_read_rate_micro_usd_per_mtok, cache_creation_rate_micro_usd_per_mtok, pricing_source
        FROM session_usage_turns ORDER BY model_id`,
          )
          .all(),
      ).toEqual([
        {
          model_id: 'model-legacy',
          input_rate_micro_usd_per_mtok: null,
          output_rate_micro_usd_per_mtok: null,
          cache_read_rate_micro_usd_per_mtok: null,
          cache_creation_rate_micro_usd_per_mtok: null,
          pricing_source: null,
        },
        {
          model_id: 'model-rated',
          input_rate_micro_usd_per_mtok: 3_000_000,
          output_rate_micro_usd_per_mtok: 15_000_000,
          cache_read_rate_micro_usd_per_mtok: 300_000,
          cache_creation_rate_micro_usd_per_mtok: 3_750_000,
          pricing_source: 'bundled',
        },
      ]);
    } finally {
      store.close();
    }
  });

  it('updates rate columns, pricing_source, and pricing_version as one unit on conflict', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const readRow = () =>
        store.raw
          .prepare(
            `SELECT input_rate_micro_usd_per_mtok, output_rate_micro_usd_per_mtok,
              cache_read_rate_micro_usd_per_mtok, cache_creation_rate_micro_usd_per_mtok,
              pricing_source, pricing_version
             FROM session_usage_turns WHERE event_key = 'upsert-unit'`,
          )
          .get();

      await repository.recordUsage({
        ...contribution,
        modelId: 'model-a',
        eventKey: 'upsert-unit',
        pricingVersion: 'v1',
        rate: {
          inputMicroUsdPerMtok: 3_000_000,
          outputMicroUsdPerMtok: 15_000_000,
          cacheReadMicroUsdPerMtok: 300_000,
          cacheCreationMicroUsdPerMtok: 3_750_000,
          source: 'bundled',
          version: 'v1',
        },
      });

      // A later revision with no rate preserves the earlier rate and its version.
      await repository.recordUsage({
        ...contribution,
        modelId: 'model-a',
        eventKey: 'upsert-unit',
        revision: 2,
        pricingVersion: null,
        rate: null,
      });
      expect(readRow()).toEqual({
        input_rate_micro_usd_per_mtok: 3_000_000,
        output_rate_micro_usd_per_mtok: 15_000_000,
        cache_read_rate_micro_usd_per_mtok: 300_000,
        cache_creation_rate_micro_usd_per_mtok: 3_750_000,
        pricing_source: 'bundled',
        pricing_version: 'v1',
      });

      // A later revision with a new rate replaces all rate columns as one unit
      // instead of keeping old nullable buckets from the prior card.
      await repository.recordUsage({
        ...contribution,
        modelId: 'model-a',
        eventKey: 'upsert-unit',
        revision: 3,
        pricingVersion: 'v2',
        rate: {
          inputMicroUsdPerMtok: 2_000_000,
          outputMicroUsdPerMtok: 10_000_000,
          cacheReadMicroUsdPerMtok: null,
          cacheCreationMicroUsdPerMtok: null,
          source: 'openrouter',
          version: 'v2',
        },
      });
      expect(readRow()).toEqual({
        input_rate_micro_usd_per_mtok: 2_000_000,
        output_rate_micro_usd_per_mtok: 10_000_000,
        cache_read_rate_micro_usd_per_mtok: null,
        cache_creation_rate_micro_usd_per_mtok: null,
        pricing_source: 'openrouter',
        pricing_version: 'v2',
      });
    } finally {
      store.close();
    }
  });

  it('stores the version of each model rate, not the shared event version', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const rate = (version: string | null) => ({
        inputMicroUsdPerMtok: 3_000_000,
        outputMicroUsdPerMtok: 15_000_000,
        cacheReadMicroUsdPerMtok: null,
        cacheCreationMicroUsdPerMtok: null,
        source: 'openrouter' as const,
        version,
      });
      const turn = (revision: number, first: string | null) =>
        [
          { modelId: 'model-a', rate: rate(first) },
          { modelId: 'model-b', rate: rate('v2') },
          { modelId: 'model-c', rate: null },
        ].map((row) => ({
          ...contribution,
          ...row,
          eventKey: 'versions',
          revision,
          pricingVersion: 'event',
        }));
      const versions = () =>
        store.raw
          .prepare(
            `SELECT model_id, pricing_version FROM session_usage_turns
             WHERE event_key = 'versions' ORDER BY model_id`,
          )
          .all();

      await repository.recordEvent(turn(1, 'v1'));
      expect(versions()).toEqual([
        { model_id: 'model-a', pricing_version: 'v1' },
        { model_id: 'model-b', pricing_version: 'v2' },
        { model_id: 'model-c', pricing_version: 'event' },
      ]);

      // The conflict path replaces the version with the new rate's own null.
      await repository.recordEvent(turn(2, null));
      expect(versions()).toEqual([
        { model_id: 'model-a', pricing_version: null },
        { model_id: 'model-b', pricing_version: 'v2' },
        { model_id: 'model-c', pricing_version: 'event' },
      ]);
    } finally {
      store.close();
    }
  });

  it('exposes a stored rate to the analytics valuation and keeps old rows rate-less', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const rate = {
        inputMicroUsdPerMtok: 3_000_000,
        outputMicroUsdPerMtok: 15_000_000,
        cacheReadMicroUsdPerMtok: 300_000,
        cacheCreationMicroUsdPerMtok: 3_750_000,
        source: 'openrouter' as const,
        version: 'or-1',
      };
      const unpriced = {
        ...contribution,
        workspaceKey: '/work/a',
        knownCostMicroUsd: null,
        costAuthority: 'unpriced' as const,
      };
      await repository.recordUsage({
        ...unpriced,
        modelId: 'model-rated',
        eventKey: 'rated',
        rate,
      });
      await repository.recordUsage({
        ...unpriced,
        modelId: 'model-legacy',
        eventKey: 'legacy',
      });
      const rows = await repository.getAnalyticsValuationRows(
        '/work/a',
        0,
        172_800_000,
      );
      expect(
        rows.map(({ modelId, inputRateMicroUsdPerMtok, pricingSource }) => ({
          modelId,
          inputRateMicroUsdPerMtok,
          pricingSource,
        })),
      ).toEqual([
        {
          modelId: 'model-legacy',
          inputRateMicroUsdPerMtok: null,
          pricingSource: null,
        },
        {
          modelId: 'model-rated',
          inputRateMicroUsdPerMtok: 3_000_000,
          pricingSource: 'openrouter',
        },
      ]);
    } finally {
      store.close();
    }
  });

  it('values a Codex replay row that carries a model and a zero cache-write count', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const codexReplay = {
        ...contribution,
        sessionId: 'codex-thread',
        producer: 'transcript-replay',
        providerId: 'codex',
        source: 'replay' as const,
        workspaceKey: '/work/a',
        knownCostMicroUsd: null,
        costAuthority: 'unpriced' as const,
        cacheWriteTokens: 0,
      };
      await repository.recordUsage({
        ...codexReplay,
        eventKey: 'with-model',
        modelId: 'gpt-5',
      });
      // The rollout collector stored this shape before the fix: no cache-write count.
      await repository.recordUsage({
        ...codexReplay,
        eventKey: 'null-cache-write',
        modelId: 'gpt-5-null-write',
        cacheWriteTokens: null,
      });
      const rows = await repository.getAnalyticsValuationRows(
        '/work/a',
        0,
        172_800_000,
      );
      expect(
        rows.map((row) => ({
          modelId: row.modelId,
          needsPrice: row.needsPrice,
          producer: row.producer,
        })),
      ).toEqual([
        { modelId: 'gpt-5', needsPrice: 1, producer: 'transcript-replay' },
      ]);
    } finally {
      store.close();
    }
  });

  it.each(['workspace', 'other worktree'])(
    'leaves Codex replay rows with a withdrawn model out of the %s valuation',
    async (read) => {
      const store = openTestStore();
      try {
        const repository = new SessionStatsRepository(store);
        for (const [eventKey, producer, modelId, cacheWriteTokens] of [
          ['withdrawn-zero', 'transcript-replay', UNATTRIBUTED_MODEL_ID, 0],
          ['withdrawn-writes', 'transcript-replay', UNATTRIBUTED_MODEL_ID, 40],
          ['legacy', 'transcript-replay', UNATTRIBUTED_MODEL_ID, null],
          ['checkpoint', 'codex-checkpoint', UNATTRIBUTED_MODEL_ID, 0],
          ['attributed', 'transcript-replay', 'gpt-5', 0],
        ] as const)
          await repository.recordUsage({
            ...contribution,
            // Separate sessions, so no live row owns a replay row.
            sessionId: eventKey,
            runId: eventKey,
            eventKey,
            producer,
            modelId,
            cacheWriteTokens,
            providerId: 'codex',
            source: producer === 'transcript-replay' ? 'replay' : 'live',
            workspaceKey: '/work/a',
            repositoryId: 'repo-a',
            knownCostMicroUsd: null,
            costAuthority: 'unpriced',
          });
        const rows =
          read === 'workspace'
            ? await repository.getAnalyticsValuationRows(
                '/work/a',
                0,
                172_800_000,
              )
            : await repository.getOtherWorktreeValuationRows(
                '/work/b',
                'repo-a',
                0,
                172_800_000,
              );
        expect(rows.map((row) => row.nativeSessionId).sort()).toEqual([
          'attributed',
          'checkpoint',
          'legacy',
        ]);
      } finally {
        store.close();
      }
    },
  );

  it.each(['replay first', 'live first'])(
    'deduplicates mismatched provider ids with %s',
    async (arrivalOrder) => {
      const store = openTestStore();
      try {
        const repository = new SessionStatsRepository(store);
        const base = {
          ...contribution,
          modelId: 'claude-sonnet-4',
          workspaceKey: '/work/a',
        };
        const replay = {
          ...base,
          providerId: 'claude',
          producer: 'transcript-replay',
          eventKey: 'replay',
          source: 'replay' as const,
        };
        const live = { ...base, providerId: 'unknown' };
        const otherProvider = {
          ...replay,
          providerId: 'openrouter',
          eventKey: 'other-provider',
        };
        for (const row of arrivalOrder === 'replay first'
          ? [replay, otherProvider, live]
          : [live, replay, otherProvider]) {
          await repository.recordUsage(row);
        }
        expect(
          store.raw
            .prepare(
              'SELECT event_key, billable FROM session_usage_turns ORDER BY event_key',
            )
            .all(),
        ).toEqual([
          { event_key: 'other-provider', billable: 1 },
          { event_key: 'replay', billable: 0 },
          { event_key: 'result-a', billable: 1 },
        ]);
      } finally {
        store.close();
      }
    },
  );

  it('retries unresolved repository rows after seven days and clears the marker on a path change', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...contribution,
        workspaceKey: '/work/a',
        worktreePath: '/work/a',
      });
      const first = await repository.getUnresolvedRepositoryUsagePage(0);
      expect(first).toHaveLength(1);
      await repository.markRepositoryUsageUnresolved([first[0].rowId]);
      expect(await repository.getUnresolvedRepositoryUsagePage(0)).toHaveLength(
        0,
      );
      store.raw
        .prepare(
          'UPDATE session_usage_turns SET repository_backfill_attempted_at_ms = ?',
        )
        .run(Date.now() - 8 * 86_400_000);
      expect(await repository.getUnresolvedRepositoryUsagePage(0)).toHaveLength(
        1,
      );
      await repository.markRepositoryUsageUnresolved([first[0].rowId]);
      await repository.recordUsage({
        ...contribution,
        workspaceKey: '/work/a',
        worktreePath: '/work/b',
        revision: 2,
      });
      expect(await repository.getUnresolvedRepositoryUsagePage(0)).toEqual([
        expect.objectContaining({
          rowId: first[0].rowId,
          workspacePath: '/work/b',
        }),
      ]);
    } finally {
      store.close();
    }
  });

  it('demotes replay-first Codex usage and updates its separate session aggregate', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...contribution,
        sessionId: 'native-thread',
        producer: 'transcript-replay',
        providerId: 'codex',
        runId: 'native-thread',
        nativeThreadId: 'native-thread',
        source: 'replay',
        eventKey: 'replay',
        workspaceKey: '/work',
      });
      await repository.recordUsage({
        ...contribution,
        sessionId: 'ptah-session',
        producer: 'codex-checkpoint',
        providerId: 'codex',
        runId: 'native-thread',
        nativeThreadId: 'native-thread',
        eventKey: 'live',
        workspaceKey: '/work',
        coverageStartMs: 86_399_000,
        coverageEndMs: 86_401_000,
      });
      expect(
        store.raw
          .prepare(
            'SELECT billable FROM session_usage_turns WHERE event_key = ?',
          )
          .get('replay'),
      ).toMatchObject({ billable: 0 });
      expect(
        (await repository.getSessionStats('native-thread', '/work'))
          ?.input_tokens ?? 0,
      ).toBe(0);
      expect(
        (await repository.getSessionStats('native-thread', '/work'))
          ?.known_cost_micro_usd ?? 0,
      ).toBe(0);
      expect(
        (await repository.getSessionStats('ptah-session', '/work'))
          ?.input_tokens,
      ).toBe(20);
      expect(
        (await repository.getSessionStats('ptah-session', '/work'))
          ?.known_cost_micro_usd,
      ).toBe(150);
    } finally {
      store.close();
    }
  });
  it.each(['checkpoint-first', 'lane-first'])(
    'keeps one Codex owner across Ptah sessions (%s)',
    async (order) => {
      const store = openTestStore();
      try {
        const repository = new SessionStatsRepository(store);
        const lane = {
          ...contribution,
          sessionId: 'lane-session',
          producer: 'cli-lane',
          providerId: 'codex',
          runId: 'lane-run',
          nativeThreadId: 'native-thread',
          eventKey: 'lane',
          workspaceKey: '/work',
          coverageStartMs: 10,
          coverageEndMs: 30,
        };
        const checkpoint = {
          ...contribution,
          sessionId: 'checkpoint-session',
          producer: 'codex-checkpoint',
          providerId: 'codex',
          runId: 'native-thread',
          nativeThreadId: 'native-thread',
          eventKey: 'checkpoint',
          workspaceKey: '/work',
          coverageStartMs: 20,
          coverageEndMs: 40,
        };
        for (const row of order === 'lane-first'
          ? [lane, checkpoint]
          : [checkpoint, lane])
          await repository.recordUsage(row);
        expect(
          store.raw
            .prepare(
              'SELECT billable FROM session_usage_turns WHERE event_key = ?',
            )
            .get('lane'),
        ).toMatchObject({ billable: 0 });
        expect(
          store.raw
            .prepare(
              'SELECT billable FROM session_usage_turns WHERE event_key = ?',
            )
            .get('checkpoint'),
        ).toMatchObject({ billable: 1 });
        expect(
          (await repository.getSessionStats('lane-session', '/work'))
            ?.input_tokens ?? 0,
        ).toBe(0);
        expect(
          (await repository.getSessionStats('lane-session', '/work'))
            ?.known_cost_micro_usd ?? 0,
        ).toBe(0);
        expect(
          (await repository.getSessionStats('checkpoint-session', '/work'))
            ?.input_tokens,
        ).toBe(20);
        expect(
          (await repository.getSessionStats('checkpoint-session', '/work'))
            ?.known_cost_micro_usd,
        ).toBe(150);
        await repository.recordUsage({
          ...checkpoint,
          revision: 2,
          inputTokens: null,
          outputTokens: null,
          cacheReadTokens: null,
          cacheWriteTokens: null,
          billable: false,
        });
        expect(
          store.raw
            .prepare(
              'SELECT billable FROM session_usage_turns WHERE event_key = ?',
            )
            .get('lane'),
        ).toMatchObject({ billable: 1 });
        expect(
          (await repository.getSessionStats('lane-session', '/work'))
            ?.input_tokens,
        ).toBe(20);
        expect(
          (await repository.getSessionStats('lane-session', '/work'))
            ?.known_cost_micro_usd,
        ).toBe(150);
      } finally {
        store.close();
      }
    },
  );

  it.each(['codex', 'openai-codex'])(
    'repairs both threads when a %s checkpoint moves',
    async (providerId) => {
      const store = openTestStore();
      try {
        const repository = new SessionStatsRepository(store);
        const base = {
          ...contribution,
          providerId,
          workspaceKey: '/work',
          occurredAtMs: 20,
          coverageStartMs: 10,
          coverageEndMs: 30,
        };
        for (const thread of ['thread-a', 'thread-b']) {
          await repository.recordUsage({
            ...base,
            sessionId: `lane-${thread}`,
            producer: 'cli-lane',
            runId: `lane-${thread}`,
            nativeThreadId: thread,
            eventKey: `lane-${thread}`,
          });
          await repository.recordUsage({
            ...base,
            sessionId: `replay-${thread}`,
            producer: 'transcript-replay',
            runId: thread,
            nativeThreadId: thread,
            source: 'replay',
            eventKey: `replay-${thread}`,
          });
        }
        const checkpoint = {
          ...base,
          sessionId: 'checkpoint-session',
          producer: 'codex-checkpoint',
          runId: 'checkpoint-run',
          nativeThreadId: 'thread-a',
          eventKey: 'checkpoint',
        };
        await repository.recordUsage(checkpoint);
        await repository.recordUsage({
          ...checkpoint,
          nativeThreadId: 'thread-b',
          revision: 2,
        });
        const billable = (key: string) =>
          store.raw
            .prepare(
              'SELECT billable FROM session_usage_turns WHERE event_key = ?',
            )
            .get(key);
        expect(billable('lane-thread-a')).toMatchObject({ billable: 1 });
        expect(billable('replay-thread-a')).toMatchObject({ billable: 0 });
        expect(billable('lane-thread-b')).toMatchObject({ billable: 0 });
        expect(billable('replay-thread-b')).toMatchObject({ billable: 0 });
        expect(
          (await repository.getSessionStats('lane-thread-a', '/work'))
            ?.input_tokens,
        ).toBe(20);
        expect(
          (await repository.getSessionStats('lane-thread-a', '/work'))
            ?.known_cost_micro_usd,
        ).toBe(150);
        expect(
          (await repository.getSessionStats('lane-thread-b', '/work'))
            ?.input_tokens ?? 0,
        ).toBe(0);
        expect(
          (await repository.getSessionStats('lane-thread-b', '/work'))
            ?.known_cost_micro_usd ?? 0,
        ).toBe(0);
        for (const thread of ['thread-a', 'thread-b']) {
          expect(
            (await repository.getSessionStats(`replay-${thread}`, '/work'))
              ?.input_tokens ?? 0,
          ).toBe(0);
          expect(
            (await repository.getSessionStats(`replay-${thread}`, '/work'))
              ?.known_cost_micro_usd ?? 0,
          ).toBe(0);
        }
        expect(
          (await repository.getSessionStats('checkpoint-session', '/work'))
            ?.input_tokens,
        ).toBe(20);
        expect(
          (await repository.getSessionStats('checkpoint-session', '/work'))
            ?.known_cost_micro_usd,
        ).toBe(150);
      } finally {
        store.close();
      }
    },
  );

  it('keeps nonoverlapping Codex intervals and Claude lanes billable', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const lane = {
        ...contribution,
        sessionId: 'lane-session',
        producer: 'cli-lane',
        providerId: 'codex',
        runId: 'lane',
        nativeThreadId: 'native-thread',
        eventKey: 'lane',
        coverageStartMs: 10,
        coverageEndMs: 19,
      };
      await repository.recordUsage(lane);
      await repository.recordUsage({
        ...lane,
        sessionId: 'checkpoint-session',
        producer: 'codex-checkpoint',
        runId: 'native-thread',
        eventKey: 'checkpoint',
        coverageStartMs: 20,
        coverageEndMs: 30,
      });
      await repository.recordUsage({
        ...lane,
        sessionId: 'claude-session',
        providerId: 'anthropic',
        eventKey: 'claude',
        coverageStartMs: 20,
        coverageEndMs: 30,
      });
      expect(
        store.raw
          .prepare(
            `SELECT COUNT(*) AS n FROM session_usage_turns WHERE billable = 1`,
          )
          .get(),
      ).toMatchObject({ n: 3 });
    } finally {
      store.close();
    }
  });

  it('keeps replay outside a live coverage window billable when replay bounds are absent', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const replay = {
        ...contribution,
        sessionId: 'native-thread',
        producer: 'transcript-replay',
        runId: 'native-thread',
        nativeThreadId: 'native-thread',
        providerId: 'codex',
        source: 'replay' as const,
        coverageStartMs: null,
        coverageEndMs: null,
      };
      await repository.recordUsage({
        ...replay,
        eventKey: 'before',
        occurredAtMs: 50,
      });
      await repository.recordUsage({
        ...replay,
        eventKey: 'inside',
        occurredAtMs: 150,
      });
      await repository.recordUsage({
        ...replay,
        eventKey: 'after',
        occurredAtMs: 250,
      });
      await repository.recordUsage({
        ...contribution,
        sessionId: 'live',
        producer: 'cli-lane',
        runId: 'lane',
        nativeThreadId: 'native-thread',
        providerId: 'codex',
        eventKey: 'live',
        occurredAtMs: 150,
        coverageStartMs: 100,
        coverageEndMs: 200,
      });
      const rows = store.raw
        .prepare(
          'SELECT event_key, billable FROM session_usage_turns WHERE source = ? ORDER BY occurred_at_ms',
        )
        .all('replay');
      expect(rows).toMatchObject([
        { event_key: 'before', billable: 1 },
        { event_key: 'inside', billable: 0 },
        { event_key: 'after', billable: 1 },
      ]);
    } finally {
      store.close();
    }
  });

  it.each([
    ['checkpoint', 'codex-checkpoint', 'native-thread', null, 0],
    ['observed lane', 'cli-lane', 'lane-id', 'native-thread', 0],
    ['unobserved lane', 'cli-lane', 'lane-id', null, 1],
  ])(
    '%s ownership demotes replay only for a verified native thread',
    async (_label, producer, runId, nativeThreadId, expectedBillable) => {
      const store = openTestStore();
      try {
        const repository = new SessionStatsRepository(store);
        await repository.recordUsage({
          ...contribution,
          sessionId: 'ptah-session',
          producer,
          runId,
          nativeThreadId,
          providerId: 'codex',
          eventKey: 'live',
          coverageStartMs: 86_399_000,
          coverageEndMs: 86_401_000,
        });
        await repository.recordUsage({
          ...contribution,
          sessionId: 'native-thread',
          producer: 'transcript-replay',
          runId: 'native-thread',
          nativeThreadId: 'native-thread',
          providerId: 'codex',
          eventKey: 'replay',
          source: 'replay',
        });
        expect(
          store.raw
            .prepare(
              'SELECT billable FROM session_usage_turns WHERE event_key = ?',
            )
            .get('replay'),
        ).toMatchObject({ billable: expectedBillable });
      } finally {
        store.close();
      }
    },
  );
  it('persists lane and SDK owner contributions through the strict live sink', async () => {
    const store = openTestStore();
    try {
      const sink = new SqliteSessionUsageSink(
        new SessionStatsRepository(store),
        { error: jest.fn() },
      );
      const event: LiveContribution = {
        sessionId: 'ptah-session',
        producer: 'cli-lane',
        runId: 'lane-id',
        nativeThreadId: 'native-thread',
        turnId: null,
        eventKey: 'lane-result',
        parentSessionId: null,
        subagentId: null,
        providerId: 'codex',
        occurredAtMs: 100,
        revision: 1,
        models: [
          {
            modelId: null,
            inputTokens: 2,
            outputTokens: 0,
            cacheReadTokens: null,
            cacheCreationTokens: null,
            knownCostMicroUsd: null,
            costAuthority: 'unpriced',
          },
        ],
        totalCostMicroUsd: null,
        totalCostAuthority: 'unpriced',
        pricingVersion: null,
        workspaceKey: '/work/a',
        repositoryId: 'repo-a',
        worktreePath: '/work/a',
        host: 'cli',
        source: 'live',
        missingReason: 'partial-usage',
        billable: true,
        coverageStartMs: 90,
        coverageEndMs: 110,
      };
      await sink.recordUsage(event);
      await sink.recordUsage({
        ...event,
        sessionId: 'sdk-session',
        producer: 'sdk-owner',
        runId: 'sdk-run',
        nativeThreadId: null,
        eventKey: 'sdk-result',
        providerId: null,
        models: [{ ...event.models[0], modelId: 'claude-sonnet-4' }],
        missingReason: null,
      });
      expect(
        store.raw
          .prepare('SELECT COUNT(*) AS count FROM session_usage_turns')
          .get(),
      ).toMatchObject({ count: 2 });
      expect(
        store.raw
          .prepare(
            'SELECT provider_id, model_id, input_tokens, cache_read_tokens, native_thread_id FROM session_usage_turns WHERE session_id = ?',
          )
          .get('ptah-session'),
      ).toMatchObject({
        provider_id: 'openai-codex',
        model_id: UNATTRIBUTED_MODEL_ID,
        input_tokens: 2,
        cache_read_tokens: null,
        native_thread_id: 'native-thread',
      });
      expect(
        store.raw
          .prepare(
            'SELECT provider_id FROM session_usage_turns WHERE session_id = ?',
          )
          .get('sdk-session'),
      ).toMatchObject({ provider_id: 'anthropic' });
    } finally {
      store.close();
    }
  });

  it('keeps absent model counters null and nonbillable while measured zeros stay zero', async () => {
    const store = openTestStore();
    try {
      const sink = new SqliteSessionUsageSink(
        new SessionStatsRepository(store),
        { error: jest.fn() },
      );
      const event: LiveContribution = {
        sessionId: 'empty',
        producer: 'sdk-owner',
        runId: 'run',
        turnId: null,
        eventKey: 'empty',
        parentSessionId: null,
        subagentId: null,
        providerId: 'anthropic',
        occurredAtMs: 100,
        revision: 1,
        models: [],
        totalCostMicroUsd: null,
        totalCostAuthority: 'unpriced',
        pricingVersion: null,
      };
      await sink.recordUsage(event);
      await sink.recordUsage({
        ...event,
        sessionId: 'zero',
        eventKey: 'zero',
        models: [
          {
            modelId: null,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            knownCostMicroUsd: 0,
            costAuthority: 'provider-reported',
          },
        ],
      });
      expect(
        store.raw
          .prepare(
            'SELECT input_tokens, billable FROM session_usage_turns WHERE session_id = ?',
          )
          .get('empty'),
      ).toMatchObject({ input_tokens: null, billable: 0 });
      expect(
        store.raw
          .prepare(
            'SELECT input_tokens, billable FROM session_usage_turns WHERE session_id = ?',
          )
          .get('zero'),
      ).toMatchObject({ input_tokens: 0, billable: 1 });
    } finally {
      store.close();
    }
  });
  it('retains a measured checkpoint when no result arrives and replaces it on result', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const checkpoint = {
        ...contribution,
        producer: 'sdk-owner',
        workspaceKey: '/work/a',
        eventKey: 'run-a#1',
        missingReason: 'aborted-before-result',
        coverageStartMs: 10,
        coverageEndMs: 20,
      };
      await repository.recordUsage(checkpoint);
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))
          ?.input_tokens,
      ).toBe(20);
      await repository.recordUsage({
        ...checkpoint,
        revision: 2,
        inputTokens: 25,
        missingReason: null,
      });
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))
          ?.input_tokens,
      ).toBe(25);
      expect(
        store.raw
          .prepare('SELECT COUNT(*) AS n FROM session_usage_turns')
          .get(),
      ).toMatchObject({ n: 1 });
    } finally {
      store.close();
    }
  });
  it('persists live contribution dimensions and leaves absent dimensions NULL', async () => {
    const store = openTestStore();
    try {
      const sink = new SqliteSessionUsageSink(
        new SessionStatsRepository(store),
        { error: jest.fn() },
      );
      const event = {
        sessionId: 'session-a',
        producer: 'sdk-owner' as const,
        runId: 'run-a',
        turnId: '1',
        eventKey: 'with-dimensions',
        parentSessionId: null,
        subagentId: null,
        providerId: 'anthropic',
        occurredAtMs: 1,
        revision: 1,
        models: [
          {
            modelId: 'model-a',
            inputTokens: 2,
            outputTokens: 1,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            knownCostMicroUsd: 3,
            costAuthority: 'provider-reported' as const,
          },
        ],
        totalCostMicroUsd: 3,
        totalCostAuthority: 'provider-reported' as const,
        pricingVersion: null,
      };
      await sink.recordUsage({
        ...event,
        phaseKind: 'implement' as const,
        executorType: 'sdk-subagent' as const,
      });
      await sink.recordUsage({ ...event, eventKey: 'without-dimensions' });
      expect(
        store.raw
          .prepare(
            `SELECT event_key, phase_kind, executor_type
        FROM session_usage_turns ORDER BY event_key`,
          )
          .all(),
      ).toMatchObject([
        {
          event_key: '["run-a","with-dimensions"]',
          phase_kind: 'implement',
          executor_type: 'sdk-subagent',
        },
        {
          event_key: '["run-a","without-dimensions"]',
          phase_kind: null,
          executor_type: null,
        },
      ]);
    } finally {
      store.close();
    }
  });
  it('upgrades a populated version-4 ledger without changing live keys', () => {
    const raw = new DatabaseSync(':memory:');
    try {
      for (const migration of SESSION_STORE_MIGRATIONS.filter(
        (item) => item.version <= 4,
      )) {
        if (migration.sql) raw.exec(migration.sql);
      }
      raw
        .prepare(
          `INSERT INTO session_usage_turns
        (session_id,producer,run_id,turn_id,model_id,event_key,occurred_at_ms,provider_id,
         input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cost_authority,source,revision)
        VALUES ('s','sdk-owner','r','t','m','legacy-key',1,'anthropic',1,0,0,0,'unpriced','live',1)`,
        )
        .run();
      for (const migration of SESSION_STORE_MIGRATIONS.filter(
        (item) => item.version > 4,
      )) {
        if (migration.sql) raw.exec(migration.sql);
      }
      expect(
        raw.prepare('SELECT event_key FROM session_usage_turns').get(),
      ).toMatchObject({ event_key: 'legacy-key' });
      expect(
        raw.prepare('SELECT COUNT(*) AS n FROM session_usage_turns').get(),
      ).toMatchObject({ n: 1 });
    } finally {
      raw.close();
    }
  });

  it('chooses the highest-priority producer when version-4 keys collide', () => {
    const raw = new DatabaseSync(':memory:');
    try {
      for (const migration of SESSION_STORE_MIGRATIONS.filter(
        (item) => item.version <= 4,
      )) {
        if (migration.sql) raw.exec(migration.sql);
      }
      const insert = raw.prepare(`INSERT INTO session_usage_turns
        (session_id,producer,run_id,turn_id,model_id,event_key,occurred_at_ms,provider_id,
         input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cost_authority,source,revision)
         VALUES ('s',?,'r','t',?,'same-key',1,'anthropic',?,0,0,0,'unpriced','live',?)`);
      insert.run('cli-lane', 'm', 10, 9);
      insert.run('cli-lane', 'other-model', 11, 9);
      insert.run('codex-checkpoint', 'm', 20, 8);
      insert.run('sdk-owner', 'm', 30, 1);
      raw.exec(`INSERT INTO session_stats
        (session_id,host,provider_id,started_at_ms,last_usage_at_ms,input_tokens,output_tokens,
         cache_read_tokens,cache_write_tokens,has_unpriced,source,revision,updated_at_ms)
        VALUES ('s','cli','anthropic',1,1,71,0,0,0,1,'live',1,1)`);
      for (const migration of SESSION_STORE_MIGRATIONS.filter(
        (item) => item.version > 4,
      )) {
        if (migration.sql) raw.exec(migration.sql);
      }
      expect(
        raw
          .prepare('SELECT producer,input_tokens FROM session_usage_turns')
          .all(),
      ).toMatchObject([{ producer: 'sdk-owner', input_tokens: 30 }]);
      expect(
        raw
          .prepare(
            'SELECT input_tokens FROM session_stats WHERE session_id = ?',
          )
          .get('s'),
      ).toMatchObject({ input_tokens: 30 });
    } finally {
      raw.close();
    }
  });

  it('keeps unknown token fields distinct from measured zero and excludes nonbillable rows', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...contribution,
        producer: 'sdk-owner',
        workspaceKey: '/work/a',
        eventKey: 'unknown',
        inputTokens: null,
        outputTokens: 0,
        cacheReadTokens: null,
        cacheWriteTokens: 0,
        knownCostMicroUsd: null,
        source: 'replay',
        billable: true,
      });
      await repository.recordUsage({
        ...contribution,
        producer: 'sdk-owner',
        workspaceKey: '/work/a',
        eventKey: 'excluded',
        inputTokens: 50,
        billable: false,
      });
      const raw = store.raw
        .prepare(
          'SELECT input_tokens,output_tokens FROM session_usage_turns WHERE event_key = ?',
        )
        .get('unknown');
      expect(raw).toMatchObject({ input_tokens: null, output_tokens: 0 });
      const stats = await repository.getSessionStats('session-a', '/work/a');
      expect(stats?.input_tokens).toBe(0);
      expect(stats?.has_unpriced).toBe(1);
    } finally {
      store.close();
    }
  });
  it('keeps S0002 rows unknown after migration and groups new dimensions', async () => {
    const store = openTestStore(':memory:', 2);
    try {
      store.raw
        .prepare(
          `INSERT INTO session_usage_turns
        (session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms,
         provider_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
         cost_authority, source, revision)
        VALUES ('session-a', 'sdk', 'old-run', 'old-turn', 'model-a', 'old-event', 1,
          'anthropic', 7, 3, 0, 0, 'unpriced', 'live', 1)`,
        )
        .run();
      for (const migration of SESSION_STORE_MIGRATIONS.filter(
        (entry) => entry.version > 2,
      )) {
        if (migration.sql) store.raw.exec(migration.sql);
      }
      expect(
        store.raw
          .prepare(
            `SELECT phase_kind, executor_type FROM session_usage_turns
        WHERE event_key = 'old-event'`,
          )
          .get(),
      ).toMatchObject({ phase_kind: null, executor_type: null });
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...contribution,
        eventKey: 'new-event',
        phaseKind: 'implement',
        executorType: 'lane',
      });
      await repository.recordUsage({
        ...contribution,
        eventKey: 'other-event',
        phaseKind: 'implement',
        executorType: 'session',
      });
      await repository.recordUsage({
        ...contribution,
        eventKey: 'undimensioned-event',
      });
      const totals = await repository.getUsageDimensionTotals('session-a');
      expect(totals.byPhaseKind).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            dimension: 'implement',
            input_tokens: 40,
            known_cost_micro_usd: 300,
          }),
          expect.objectContaining({
            dimension: 'unknown',
            input_tokens: 27,
            has_unpriced: 1,
          }),
        ]),
      );
      expect(totals.byExecutorType).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ dimension: 'lane', input_tokens: 20 }),
          expect.objectContaining({ dimension: 'session', input_tokens: 20 }),
          expect.objectContaining({ dimension: 'unknown', input_tokens: 27 }),
        ]),
      );
    } finally {
      store.close();
    }
  });
  it.each([
    ['claude', 'anthropic', 'anthropic', 'sdk', 'session-a'],
    [
      'codex',
      'openai-codex',
      'openai-codex',
      'codex-checkpoint',
      'codex-replay',
    ],
  ])(
    'excludes stored billable overlap across %s and %s',
    async (
      liveProvider,
      replayProvider,
      canonical,
      producer,
      replaySession,
    ) => {
      const store = openTestStore();
      try {
        const insert = store.raw.prepare(`INSERT INTO session_usage_turns
        (session_id, producer, run_id, turn_id, event_key, revision, occurred_at_ms, workspace_key,
         provider_id, model_id, source, cost_authority, input_tokens, output_tokens,
         cache_read_tokens, cache_write_tokens, known_cost_micro_usd, native_thread_id,
         coverage_start_ms, coverage_end_ms, billable, repository_id)
        VALUES (?, ?, 'thread-a', ?, ?, 1, ?, '/work/a', ?, 'model-a', ?,
                'provider-reported', 20, 10, 3, 2, ?, ?, ?, ?, 1, 'repo-a')`);
        insert.run(
          'session-a',
          producer,
          'live',
          'live',
          100,
          liveProvider,
          'live',
          150,
          null,
          80,
          100,
        );
        insert.run(
          replaySession,
          'history',
          'replay',
          'replay',
          90,
          replayProvider,
          'replay',
          150,
          'thread-a',
          null,
          null,
        );

        const repository = new SessionStatsRepository(store);
        const groups = await repository.getWorkspaceUsageGroups(
          '/work/a',
          0,
          200,
        );
        expect(groups).toHaveLength(1);
        expect(groups[0]).toMatchObject({
          provider_id: canonical,
          source: 'live',
          known_cost_micro_usd: 150,
        });
        const top = await repository.getWorkspaceTopSessions('/work/a', 0, 200);
        expect(top).toHaveLength(1);
        expect(top[0]).toMatchObject({
          session_id: 'session-a',
          known_cost_micro_usd: 150,
          message_count: 1,
        });
        expect(
          await repository.getWorkspaceMessageCount('/work/a', 0, 200),
        ).toBe(1);
        expect(
          await repository.getRepositoryUsageTotals('repo-a', 0, 200),
        ).toMatchObject({ knownCostMicroUsd: 150, inputTokens: 20 });

        insert.run(
          replaySession,
          'history',
          'later',
          'later',
          101,
          replayProvider,
          'replay',
          25,
          'thread-a',
          null,
          null,
        );
        expect(
          await repository.getWorkspaceUsageGroups('/work/a', 0, 200),
        ).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              source: 'replay',
              known_cost_micro_usd: 25,
            }),
          ]),
        );
        expect(
          store.raw
            .prepare(
              'SELECT COUNT(*) AS count FROM session_usage_turns WHERE billable = 1',
            )
            .get(),
        ).toMatchObject({ count: 3 });
      } finally {
        store.close();
      }
    },
  );

  it('keeps replay outside an Anthropic CLI lane thread or coverage window billable in analytics', async () => {
    const store = openTestStore();
    try {
      const insert = store.raw.prepare(`INSERT INTO session_usage_turns
        (session_id, producer, run_id, turn_id, event_key, revision, occurred_at_ms, workspace_key,
         provider_id, model_id, source, cost_authority, input_tokens, known_cost_micro_usd,
         native_thread_id, coverage_start_ms, coverage_end_ms, billable, repository_id)
        VALUES ('session-a', ?, 'run-a', ?, ?, 1, ?, '/work/a', ?, 'model-a', ?,
                'provider-reported', 20, ?, ?, ?, ?, 1, 'repo-a')`);
      insert.run(
        'cli-lane',
        'live',
        'live',
        100,
        'anthropic',
        'live',
        150,
        'thread-a',
        80,
        100,
      );
      insert.run(
        'history',
        'overlap',
        'overlap',
        90,
        'claude',
        'replay',
        1000,
        'thread-a',
        null,
        null,
      );
      insert.run(
        'history',
        'other-thread',
        'other-thread',
        90,
        'claude',
        'replay',
        25,
        'thread-b',
        null,
        null,
      );
      insert.run(
        'history',
        'outside-window',
        'outside-window',
        101,
        'claude',
        'replay',
        40,
        'thread-a',
        null,
        null,
      );
      insert.run(
        'sdk',
        'other-provider',
        'other-provider',
        100,
        'antigravity',
        'live',
        75,
        'thread-a',
        80,
        100,
      );

      const repository = new SessionStatsRepository(store);
      const groups = await repository.getWorkspaceUsageGroups(
        '/work/a',
        0,
        200,
      );
      expect(groups).toHaveLength(3);
      expect(groups).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            provider_id: 'anthropic',
            source: 'live',
            known_cost_micro_usd: 150,
          }),
          expect.objectContaining({
            provider_id: 'anthropic',
            source: 'replay',
            known_cost_micro_usd: 65,
          }),
          expect.objectContaining({
            provider_id: 'antigravity',
            source: 'live',
            known_cost_micro_usd: 75,
          }),
        ]),
      );
      expect(
        await repository.getRepositoryUsageTotals('repo-a', 0, 200),
      ).toMatchObject({ knownCostMicroUsd: 290, inputTokens: 80 });
      expect(await repository.getWorkspaceMessageCount('/work/a', 0, 200)).toBe(
        4,
      );
    } finally {
      store.close();
    }
  });

  it.each([SESSION_RESIDUAL_MODEL_ID, UNATTRIBUTED_MODEL_ID])(
    'keeps %s usage in session totals without ranking it as the model',
    async (modelId) => {
      const store = openTestStore();
      try {
        const repository = new SessionStatsRepository(store);
        await repository.recordUsage({
          ...contribution,
          workspaceKey: '/work/a',
        });
        await repository.recordUsage({
          ...contribution,
          workspaceKey: '/work/a',
          eventKey: 'sentinel',
          modelId,
          knownCostMicroUsd: 900,
        });
        await repository.recordUsage({
          ...contribution,
          workspaceKey: '/work/a',
          sessionId: 'sentinel-only',
          modelId,
          knownCostMicroUsd: 800,
        });

        const top = await repository.getWorkspaceTopSessions(
          '/work/a',
          0,
          172_800_000,
        );
        expect(top).toMatchObject([
          {
            session_id: 'session-a',
            model_id: contribution.modelId,
            known_cost_micro_usd: 1050,
          },
          {
            session_id: 'sentinel-only',
            model_id: 'unknown',
            known_cost_micro_usd: 800,
          },
        ]);
      } finally {
        store.close();
      }
    },
  );

  it('uses the time index for a workspace aggregate on a large temp database', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ptah-usage-plan-'));
    const store = openTestStore(join(dir, 'synthetic.sqlite'));
    try {
      const insert = store.raw.prepare(`INSERT INTO session_usage_turns
        (session_id, producer, run_id, turn_id, event_key, revision, occurred_at_ms, workspace_key,
         provider_id, model_id, source, cost_authority, input_tokens, output_tokens,
         cache_read_tokens, cache_write_tokens)
        VALUES (?, 'sdk', 'run', 'turn', ?, 1, ?, '/work/a', 'anthropic', 'model', 'live',
                'unpriced', 1, 1, 0, 0)`);
      store.raw.exec('BEGIN');
      for (let i = 0; i < 20_000; i++) {
        insert.run(`session-${i}`, `event-${i}`, i * 3_600_000);
      }
      store.raw.exec('COMMIT');
      const database = await store.ready();
      let aggregateSql = '';
      const tracked = {
        ready: async () => ({
          ...database,
          prepare: (sql: string) => {
            if (sql.includes(' AS day,') && sql.includes('GROUP BY'))
              aggregateSql = sql;
            return database.prepare(sql);
          },
        }),
      };
      const overrides = [{ rowId: 1, revision: 1, costMicroUsd: 40 }];
      await new SessionStatsRepository(tracked).getWorkspaceUsageGroups(
        '/work/a',
        0,
        86_400_000,
        overrides,
      );
      expect(aggregateSql).toContain('FROM session_usage_turns');
      const plan = store.raw
        .prepare(`EXPLAIN QUERY PLAN ${aggregateSql}`)
        .all(
          JSON.stringify(overrides),
          '/work/a',
          0,
          86_400_000,
          '/work/a',
          0,
          86_400_000,
          '[]',
        );
      // Workspace-scoped indexed CTE: uses existing v16 workspace + session indexes instead of scanning all workspaces.
      expect(
        plan.some((row) =>
          String(row['detail']).includes(
            'USING INDEX idx_session_usage_workspace_time',
          ),
        ),
      ).toBe(true);
      expect(
        plan.some((row) =>
          /USING (?:COVERING )?INDEX idx_sessions_ledger_workspace_key/.test(
            String(row['detail']),
          ),
        ),
      ).toBe(true);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('pages through more than 32 idle startup rows while preserving a live id', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const ids = Array.from({ length: 70 }, (_, index) => `idle-${index}`);
      for (const sessionId of [...ids, 'live']) {
        await repository.recordUsage({
          ...contribution,
          sessionId,
          workspaceKey: '/work/a',
        });
      }
      (await store.ready())
        .prepare('UPDATE session_stats SET updated_at_ms = ?')
        .run(86_400_000);
      const sink = new SqliteSessionUsageSink(repository, { error: jest.fn() });
      sink.setLiveSessionIdsProvider(() => ['live']);
      sink.startFinalizer();
      await sink.flush();
      for (const sessionId of ids) {
        expect(
          (await repository.getSessionStats(sessionId, '/work/a'))?.status,
        ).toBe('finalized');
      }
      expect(
        (await repository.getSessionStats('live', '/work/a'))?.status,
      ).toBe('active');
    } finally {
      store.close();
    }
  });

  it.each(['provider-first', 'timer-first'])(
    'runs one guarded startup scan: %s',
    async (order) => {
      jest.useFakeTimers();
      const store = openTestStore();
      try {
        const repository = new SessionStatsRepository(store);
        for (const sessionId of ['idle', 'live']) {
          await repository.recordUsage({
            ...contribution,
            sessionId,
            workspaceKey: '/work/a',
          });
        }
        (await store.ready())
          .prepare('UPDATE session_stats SET updated_at_ms = ?')
          .run(86_400_000);
        const sink = new SqliteSessionUsageSink(repository, {
          error: jest.fn(),
        });
        sink.startFinalizer();
        if (order === 'provider-first')
          sink.setLiveSessionIdsProvider(() => ['live']);
        jest.advanceTimersByTime(0);
        if (order === 'timer-first')
          sink.setLiveSessionIdsProvider(() => ['live']);
        await sink.flush();
        expect(
          (await repository.getSessionStats('idle', '/work/a'))?.status,
        ).toBe('finalized');
        expect(
          (await repository.getSessionStats('live', '/work/a'))?.status,
        ).toBe('active');
      } finally {
        store.close();
        jest.useRealTimers();
      }
    },
  );

  it('re-seals a higher late revision without resuming and ignores older revisions', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...contribution,
        workspaceKey: '/work/a',
      });
      await repository.requestFinalization('session-a', 90_000_000);
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))?.status,
      ).toBe('finalize_pending');
      await repository.reconcileFinalizations(90_000_001);
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))
          ?.finalized_at_ms,
      ).toBe(90_000_001);
      await repository.recordUsage({
        ...contribution,
        workspaceKey: '/work/a',
        eventKey: 'resumed',
        revision: 2,
      });
      const late = await repository.getSessionStats('session-a', '/work/a');
      expect(late?.status).toBe('finalize_pending');
      expect(late?.finalized_at_ms).toBeNull();
      expect(late?.revision).toBe(2);
      expect(late?.finalize_revision).toBe(2);
      expect(await repository.reconcileFinalizations(Date.now() + 1)).toBe(1);
      const resealed = await repository.getSessionStats('session-a', '/work/a');
      expect(resealed?.status).toBe('finalized');
      expect(resealed?.finalize_revision).toBe(2);
      await repository.recordUsage({
        ...contribution,
        workspaceKey: '/work/a',
        eventKey: 'older',
        revision: 1,
      });
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))?.status,
      ).toBe('finalized');
      await repository.recordUsage({
        ...contribution,
        workspaceKey: '/work/a',
        eventKey: 'equal',
        revision: 2,
      });
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))?.status,
      ).toBe('finalized');
      await repository.resumeSession('session-a');
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))?.status,
      ).toBe('active');
      await repository.requestFinalization('session-a', 90_000_002);
      expect(await repository.reconcileFinalizations(90_000_003)).toBe(1);
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))?.status,
      ).toBe('finalized');
    } finally {
      store.close();
    }
  });

  it('seals queued finalization during flush and isolates reconcile failure', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const logger = { error: jest.fn() };
      const sink = new SqliteSessionUsageSink(repository, logger);
      await repository.recordUsage({
        ...contribution,
        workspaceKey: '/work/a',
      });
      await sink.requestFinalization('session-a');
      await sink.flush();
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))?.status,
      ).toBe('finalized');
      const failed = new SqliteSessionUsageSink(
        new SessionStatsRepository({
          ready: async () => {
            throw new Error('SQLITE_BUSY');
          },
        }),
        logger,
      );
      await expect(failed.flush()).resolves.toBeUndefined();
      expect(logger.error).toHaveBeenCalledWith(
        '[persistence-sqlite] shutdown finalization pass failed',
        expect.any(Error),
      );
    } finally {
      store.close();
    }
  });

  it('reconciles a pending row after repository restart and an idle row', async () => {
    const store = openTestStore();
    try {
      const first = new SessionStatsRepository(store);
      await first.recordUsage({ ...contribution, workspaceKey: '/work/a' });
      await first.requestFinalization('session-a', 90_000_000);
      const restarted = new SessionStatsRepository(store);
      expect(await restarted.reconcileFinalizations(90_000_001)).toBe(1);
      expect(await restarted.reconcileFinalizations(90_000_002)).toBe(0);
      await restarted.recordUsage({
        ...contribution,
        sessionId: 'idle',
        workspaceKey: '/work/a',
      });
      expect(await restarted.reconcileFinalizations(90_000_000)).toBe(0);
      expect(
        await restarted.reconcileFinalizations(
          Date.now() + 31 * 60_000,
          30 * 60_000,
          true,
          ['idle'],
        ),
      ).toBe(0);
      expect(
        await restarted.reconcileFinalizations(
          Date.now() + 31 * 60_000,
          30 * 60_000,
          true,
        ),
      ).toBe(1);
      expect((await restarted.getSessionStats('idle', '/work/a'))?.status).toBe(
        'finalized',
      );
    } finally {
      store.close();
    }
  });

  it('keeps a true end pending for a late write below the captured revision', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...contribution,
        workspaceKey: '/work/a',
        revision: 3,
      });
      await repository.requestFinalization('session-a', 90_000_000);
      await repository.recordUsage({
        ...contribution,
        eventKey: 'late',
        workspaceKey: '/work/a',
        revision: 2,
      });
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))?.status,
      ).toBe('finalize_pending');
      await repository.reconcileFinalizations(90_000_001);
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))?.status,
      ).toBe('finalized');
    } finally {
      store.close();
    }
  });
  it('clears pending finalization when a transcript resumes before new usage', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...contribution,
        workspaceKey: '/work/a',
      });
      await repository.requestFinalization('session-a', 90_000_000);
      await repository.resumeSession('session-a');
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))?.status,
      ).toBe('active');
      expect(await repository.reconcileFinalizations(90_000_001)).toBe(0);
    } finally {
      store.close();
    }
  });

  it('keeps a pending row when SQLite is busy so a later pass can seal it', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...contribution,
        workspaceKey: '/work/a',
      });
      await repository.requestFinalization('session-a', 90_000_000);
      const busy = new SessionStatsRepository({
        ready: async () => {
          throw new Error('SQLITE_BUSY');
        },
      });
      await expect(busy.reconcileFinalizations(90_000_001)).rejects.toThrow(
        'SQLITE_BUSY',
      );
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))?.status,
      ).toBe('finalize_pending');
      await repository.reconcileFinalizations(90_000_002);
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))?.status,
      ).toBe('finalized');
    } finally {
      store.close();
    }
  });
  it('continues after one row fails and counts only sealed rows', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      for (const sessionId of ['a-bad', 'z-good']) {
        await repository.recordUsage({
          ...contribution,
          sessionId,
          workspaceKey: '/work/a',
        });
        await repository.requestFinalization(sessionId, 90_000_000);
      }
      (await store.ready()).exec(`CREATE TRIGGER fail_bad_seal
        BEFORE UPDATE ON session_stats
        WHEN NEW.session_id = 'a-bad' AND NEW.status = 'finalized'
        BEGIN SELECT RAISE(FAIL, 'SQLITE_BUSY'); END`);
      expect(await repository.reconcileFinalizations(90_000_001)).toBe(1);
      expect(
        (await repository.getSessionStats('a-bad', '/work/a'))?.status,
      ).toBe('finalize_pending');
      expect(
        (await repository.getSessionStats('z-good', '/work/a'))?.status,
      ).toBe('finalized');
    } finally {
      store.close();
    }
  });
  it('matches native Codex thread identities only within their workspace and time range', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...contribution,
        sessionId: 'ptah-session',
        producer: 'codex-checkpoint',
        runId: 'native-thread',
        workspaceKey: '/work/a',
        host: 'electron',
      });
      expect(
        await repository.hasWorkspaceCodexRun(
          '/work/a',
          'native-thread',
          0,
          172_800_000,
        ),
      ).toBe(true);
      expect(
        await repository.hasWorkspaceCodexRun(
          '/work/b',
          'native-thread',
          0,
          172_800_000,
        ),
      ).toBe(false);
      expect(
        await repository.hasWorkspaceCodexRun(
          '/work/a',
          'ptah-session',
          0,
          172_800_000,
        ),
      ).toBe(false);
      expect(
        await repository.hasWorkspaceCodexRun(
          '/work/a',
          'native-thread',
          172_800_000,
          259_200_000,
        ),
      ).toBe(false);
    } finally {
      store.close();
    }
  });
  it('matches Grok disk turns by either session identity and token-bearing coverage', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const coveredAt = contribution.occurredAtMs - 10;
      const ledgerTurn = {
        ...contribution,
        sessionId: 'cli-session',
        nativeThreadId: 'native-thread',
        producer: 'cli-lane' as const,
        runId: 'lane-id',
        providerId: 'grok',
        modelId: 'grok-4.5-build',
        cacheWriteTokens: null,
        knownCostMicroUsd: 39169,
        workspaceKey: '/work/a',
        host: 'electron',
        coverageStartMs: coveredAt - 20,
        coverageEndMs: contribution.occurredAtMs,
      };
      await repository.recordUsage(ledgerTurn);
      await repository.recordUsage({
        ...ledgerTurn,
        modelId: 'grok-4.5',
        revision: contribution.revision + 1,
        costAuthority: 'unpriced',
        knownCostMicroUsd: null,
      });
      expect(
        await repository.findWorkspaceGrokTurn(
          '/work/a',
          'native-thread',
          coveredAt,
          0,
          172_800_000,
          'live',
        ),
      ).toMatchObject({ priced: true });
      expect(
        await repository.findWorkspaceGrokTurn(
          '/work/a',
          'cli-session',
          coveredAt + 0.5,
          0,
          172_800_000,
          'live',
        ),
      ).toMatchObject({ priced: true });
      expect(
        await repository.findWorkspaceGrokTurn(
          '/work/b',
          'cli-session',
          coveredAt,
          0,
          172_800_000,
          'live',
        ),
      ).toBeUndefined();
      expect(
        await repository.findWorkspaceGrokTurn(
          '/work/a',
          'lane-id',
          coveredAt,
          0,
          172_800_000,
          'live',
        ),
      ).toBeUndefined();
      expect(
        await repository.findWorkspaceGrokTurn(
          '/work/a',
          'cli-session',
          coveredAt,
          0,
          contribution.occurredAtMs,
          'live',
        ),
      ).toBeUndefined();
      expect(
        await repository.findWorkspaceGrokTurn(
          '/work/a',
          'cli-session',
          contribution.occurredAtMs + 1,
          0,
          172_800_000,
          'live',
        ),
      ).toBeUndefined();
      expect(
        await repository.getWorkspaceUsageGroups('/work/a', 0, 172_800_000),
      ).toEqual([
        expect.objectContaining({
          cost_authority: 'provider-reported',
          known_cost_micro_usd: 39169,
          has_unpriced: 0,
        }),
      ]);
      expect(
        await repository.getSessionModelUsage(
          'cli-session',
          '/work/a',
          0,
          172_800_000,
        ),
      ).toEqual([expect.objectContaining({ model_id: 'grok-4.5' })]);
      const tokenlessAt = contribution.occurredAtMs + 100;
      await repository.recordUsage({
        ...ledgerTurn,
        eventKey: 'tokenless',
        turnId: 'tokenless',
        occurredAtMs: tokenlessAt,
        coverageStartMs: tokenlessAt,
        coverageEndMs: tokenlessAt,
        inputTokens: null,
        outputTokens: null,
        cacheReadTokens: null,
      });
      expect(
        await repository.findWorkspaceGrokTurn(
          '/work/a',
          'cli-session',
          tokenlessAt,
          0,
          172_800_000,
          'live',
        ),
      ).toBeUndefined();
      // A legacy turn ledgered without a price is reported as unpriced, with
      // the row identity an analytics valuation override would use.
      const legacyAt = contribution.occurredAtMs + 200;
      await repository.recordUsage({
        ...ledgerTurn,
        eventKey: 'legacy',
        turnId: 'legacy',
        modelId: 'grok-4.5',
        occurredAtMs: legacyAt,
        coverageStartMs: legacyAt,
        coverageEndMs: legacyAt,
        costAuthority: 'unpriced',
        knownCostMicroUsd: null,
      });
      const legacy = await repository.findWorkspaceGrokTurn(
        '/work/a',
        'cli-session',
        legacyAt,
        0,
        172_800_000,
        'live',
      );
      // The row's own token buckets come back, so a caller can prove coverage.
      expect(legacy).toEqual({
        rowId: expect.any(Number),
        revision: contribution.revision,
        occurredAtMs: legacyAt,
        priced: false,
        inputTokens: 20,
        outputTokens: 10,
        cacheReadTokens: 3,
        cacheWriteTokens: null,
      });
      // Grok's own reported cost prices that row as provider-reported, even
      // with an unknown cache-write bucket, in every ledger view.
      const reported = [
        {
          rowId: legacy?.rowId ?? -1,
          revision: contribution.revision,
          costMicroUsd: 39169,
          costBasis: 'reported' as const,
          costAuthority: 'provider-reported' as const,
        },
      ];
      const legacyGroups = await repository.getWorkspaceUsageGroups(
        '/work/a',
        legacyAt,
        legacyAt + 1,
        reported,
      );
      expect(legacyGroups).toEqual([
        expect.objectContaining({
          model_id: 'grok-4.5',
          cost_authority: 'provider-reported',
          cost_basis: 'reported',
          known_cost_micro_usd: 39169,
          has_unpriced: 0,
        }),
      ]);
      const sessions = await repository.getWorkspaceTopSessions(
        '/work/a',
        legacyAt,
        legacyAt + 1,
        reported,
      );
      expect(sessions).toEqual([
        expect.objectContaining({
          session_id: 'cli-session',
          known_cost_micro_usd: 39169,
          has_unpriced: 0,
        }),
      ]);
    } finally {
      store.close();
    }
  });

  // An imported row carries the native session id as session, run and thread id.
  const importedTurn = (
    providerId: string,
    nativeId: string,
  ): SessionUsageContribution => ({
    ...contribution,
    sessionId: nativeId,
    runId: nativeId,
    nativeThreadId: nativeId,
    producer: 'usage-import',
    eventKey: `${nativeId}:turn`,
    providerId,
    source: 'replay',
    workspaceKey: '/work/a',
  });

  it.each([
    ['Grok', 'grok'],
    ['Kimi', 'kimi'],
  ])(
    'matches an imported %s turn only with match any',
    async (_label, providerId) => {
      const store = openTestStore();
      try {
        const repository = new SessionStatsRepository(store);
        await repository.recordUsage(importedTurn(providerId, 'native-1'));
        const at = contribution.occurredAtMs;
        const check = (match: 'live' | 'any') =>
          providerId === 'grok'
            ? repository
                .findWorkspaceGrokTurn(
                  '/work/a',
                  'native-1',
                  at,
                  0,
                  172_800_000,
                  match,
                )
                .then((turn) => turn !== undefined)
            : repository.hasWorkspaceKimiTurn(
                '/work/a',
                'native-1',
                at,
                0,
                172_800_000,
                match,
              );
        expect(await check('any')).toBe(true);
        expect(await check('live')).toBe(false);
      } finally {
        store.close();
      }
    },
  );

  it('matches an imported Kimi replay row by completion time when the last usage record is earlier', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      // The wire collector stamps the row at turn completion, with no coverage bounds.
      const completedAt = contribution.occurredAtMs;
      const recordedAt = completedAt - 100;
      await repository.recordUsage({
        ...importedTurn('kimi', 'native-1'),
        coverageStartMs: null,
        coverageEndMs: null,
      });
      expect(
        await repository.hasWorkspaceKimiTurn(
          '/work/a',
          'native-1',
          completedAt,
          0,
          172_800_000,
          'any',
          recordedAt,
        ),
      ).toBe(true);
      expect(
        await repository.hasWorkspaceKimiTurn(
          '/work/a',
          'native-1',
          completedAt + 1,
          0,
          172_800_000,
          'any',
          recordedAt,
        ),
      ).toBe(false);
      // A live ACP row keeps coverage matching on the usage-record instant.
      const liveAt = completedAt + 1_000;
      await repository.recordUsage({
        ...contribution,
        sessionId: 'native-2',
        providerId: 'kimi',
        workspaceKey: '/work/a',
        eventKey: 'kimi-live',
        occurredAtMs: liveAt,
        coverageStartMs: liveAt - 50,
        coverageEndMs: liveAt,
      });
      expect(
        await repository.hasWorkspaceKimiTurn(
          '/work/a',
          'native-2',
          liveAt,
          0,
          172_800_000,
          'live',
          liveAt - 20,
        ),
      ).toBe(true);
      expect(
        await repository.hasWorkspaceKimiTurn(
          '/work/a',
          'native-2',
          liveAt,
          0,
          172_800_000,
          'live',
          liveAt - 80,
        ),
      ).toBe(false);
    } finally {
      store.close();
    }
  });

  it('matches an OpenCode turn by native session id and exact turn time', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage(importedTurn('opencode', 'oc-session'));
      const at = contribution.occurredAtMs;
      expect(
        await repository.hasWorkspaceOpenCodeTurn(
          '/work/a',
          'oc-session',
          at,
          0,
          172_800_000,
        ),
      ).toBe(true);
      expect(
        await repository.hasWorkspaceOpenCodeTurn(
          '/work/a',
          'oc-session',
          at + 1,
          0,
          172_800_000,
        ),
      ).toBe(false);
      expect(
        await repository.hasWorkspaceOpenCodeTurn(
          '/work/a',
          'other-session',
          at,
          0,
          172_800_000,
        ),
      ).toBe(false);
      expect(
        await repository.hasWorkspaceOpenCodeTurn(
          '/work/b',
          'oc-session',
          at,
          0,
          172_800_000,
        ),
      ).toBe(false);
      expect(
        await repository.hasWorkspaceOpenCodeTurn(
          '/work/a',
          'oc-session',
          at,
          0,
          at,
        ),
      ).toBe(false);
      await repository.recordUsage({
        ...importedTurn('grok', 'grok-session'),
        occurredAtMs: at + 5,
      });
      expect(
        await repository.hasWorkspaceOpenCodeTurn(
          '/work/a',
          'grok-session',
          at + 5,
          0,
          172_800_000,
        ),
      ).toBe(false);
    } finally {
      store.close();
    }
  });

  it('matches a Codex CLI lane by its native session identity', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...contribution,
        sessionId: 'native-thread',
        producer: 'cli-lane',
        runId: 'lane-id',
        providerId: 'codex',
        workspaceKey: '/work/a',
        host: 'electron',
      });
      expect(
        await repository.hasWorkspaceCodexRun(
          '/work/a',
          'native-thread',
          0,
          172_800_000,
        ),
      ).toBe(true);
      expect(
        await repository.hasWorkspaceCodexRun(
          '/work/b',
          'native-thread',
          0,
          172_800_000,
        ),
      ).toBe(false);
    } finally {
      store.close();
    }
  });
  it('replaces a run cost with a lower accepted snapshot while retaining token events', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const first = {
        ...contribution,
        producer: 'sdk-owner',
        eventKey: 'turn-1',
        knownCostMicroUsd: 100,
        revision: 1,
      };
      await repository.recordUsage(first);
      await repository.recordUsage({
        ...first,
        eventKey: 'turn-2',
        knownCostMicroUsd: 100,
        revision: 2,
      });
      const correction = {
        ...first,
        eventKey: 'turn-3',
        knownCostMicroUsd: 120,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        revision: 3,
        runCostSnapshot: true,
      };
      await repository.recordUsage(correction);
      await repository.recordUsage(correction);
      const db = await store.ready();
      expect(
        db
          .prepare(
            'SELECT SUM(known_cost_micro_usd) AS cost, SUM(input_tokens) AS input FROM session_usage_turns WHERE session_id = ?',
          )
          .get('session-a'),
      ).toMatchObject({ cost: 120, input: 40 });
    } finally {
      store.close();
    }
  });
  it('applies S0002 to an existing session database without losing sessions', () => {
    const db = new DatabaseSync(':memory:');
    try {
      const first = SESSION_STORE_MIGRATIONS[0];
      const second = SESSION_STORE_MIGRATIONS[1];
      if (!first?.sql || !second?.sql)
        throw new Error('Missing session store migrations');
      db.exec(first.sql);
      db.prepare(
        `INSERT INTO sessions (session_id, workspace_key, workspace_path, host,
        name, created_at, last_active_at, summary_json, detail_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'old-session',
        '/old',
        '/old',
        'electron',
        'Old',
        0,
        0,
        '{}',
        '{}',
        0,
      );
      db.exec(second.sql);
      expect(
        db
          .prepare('SELECT name FROM sessions WHERE session_id = ?')
          .get('old-session'),
      ).toMatchObject({ name: 'Old' });
      expect(
        db.prepare('SELECT count(*) AS count FROM session_stats').get(),
      ).toMatchObject({ count: 0 });
    } finally {
      db.close();
    }
  });

  it('upserts newer revisions and returns SQL grouped usage without double counting', async () => {
    const store = openTestStore();
    try {
      const db = await store.ready();
      db.prepare(
        `INSERT INTO sessions (session_id, workspace_key, ledger_workspace_key, workspace_path, host,
        name, created_at, last_active_at, summary_json, detail_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'session-a',
        '/work/a',
        '/work/a',
        '/work/a',
        'electron',
        'Test',
        0,
        0,
        '{}',
        '{}',
        0,
      );
      const repository = new SessionStatsRepository(store);
      expect(await repository.hasSessionStats('session-a')).toBe(false);
      await repository.recordUsage(contribution);
      expect(await repository.hasSessionStats('session-a')).toBe(true);
      await repository.recordUsage(contribution);
      await repository.recordUsage({
        ...contribution,
        revision: 0,
        inputTokens: 999,
      });
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))
          ?.input_tokens,
      ).toBe(20);
      await repository.recordUsage({
        ...contribution,
        revision: 2,
        inputTokens: 25,
      });
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))
          ?.input_tokens,
      ).toBe(25);
      const groups = await repository.getWorkspaceUsageGroups(
        '/work/a',
        0,
        172_800_000,
      );
      expect(groups).toHaveLength(1);
      expect(groups[0]).toMatchObject({
        day: '1970-01-02',
        input_tokens: 25,
        known_cost_micro_usd: 150,
        session_count: 1,
      });
      expect(
        await repository.getWorkspaceUsageGroups('/work/b', 0, 172_800_000),
      ).toEqual([]);
      expect(
        (await repository.getWorkspaceTopSessions('/work/a', 0, 172_800_000))[0]
          ?.session_id,
      ).toBe('session-a');
      expect(
        await repository.getWorkspaceSessionCount('/work/a', 0, 172_800_000),
      ).toBe(1);
      expect(
        await repository.getWorkspaceMessageCount('/work/a', 0, 172_800_000),
      ).toBe(1);
      expect(
        await repository.getSessionUsageEventCount(
          'session-a',
          '/work/a',
          0,
          172_800_000,
        ),
      ).toBe(1);
      expect(
        await repository.getSessionModelUsage(
          'session-a',
          '/work/a',
          0,
          172_800_000,
        ),
      ).toMatchObject([
        { model_id: 'model-a', input_tokens: 25, known_cost_micro_usd: 150 },
      ]);
      expect(
        await repository.getSessionStats('session-a', '/work/b'),
      ).toBeNull();
      expect(await repository.hasSessionStats('session-a')).toBe(true);
      expect(
        await repository.getSessionModelUsage(
          'session-a',
          '/work/b',
          0,
          172_800_000,
        ),
      ).toEqual([]);
      expect(
        await repository.getSessionUsageEventCount(
          'session-a',
          '/work/b',
          0,
          172_800_000,
        ),
      ).toBe(0);
    } finally {
      store.close();
    }
  });

  it('keeps unknown price null and rejects unsafe counters before writing', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...contribution,
        knownCostMicroUsd: null,
        costAuthority: 'unpriced',
        workspaceKey: '/work/a',
      });
      expect(
        await repository.getSessionStats('session-a', '/work/a'),
      ).toMatchObject({
        known_cost_micro_usd: null,
        has_unpriced: 1,
      });
      await expect(
        repository.recordUsage({
          ...contribution,
          eventKey: 'bad',
          inputTokens: Number.MAX_SAFE_INTEGER + 1,
        }),
      ).rejects.toThrow();
      expect(
        (await repository.getSessionStats('session-a', '/work/a'))
          ?.input_tokens,
      ).toBe(20);
    } finally {
      store.close();
    }
  });

  it('replaces the complete model set at a newer event revision', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordEvent([
        contribution,
        {
          ...contribution,
          modelId: '__session_residual__',
          inputTokens: 0,
          knownCostMicroUsd: 30,
        },
      ]);
      await repository.recordEvent([
        { ...contribution, revision: 2, inputTokens: 25 },
      ]);
      const db = await store.ready();
      expect(
        db.prepare('SELECT model_id FROM session_usage_turns').all(),
      ).toMatchObject([{ model_id: 'model-a' }]);
      expect(
        db
          .prepare(
            'SELECT known_cost_micro_usd FROM session_stats WHERE session_id = ?',
          )
          .get('session-a'),
      ).toMatchObject({ known_cost_micro_usd: 150 });
      await repository.recordEvent([
        { ...contribution, revision: 1, modelId: 'old-model' },
      ]);
      expect(
        db.prepare('SELECT model_id FROM session_usage_turns').all(),
      ).toMatchObject([{ model_id: 'model-a' }]);
      await repository.recordEvent([
        { ...contribution, revision: 3, modelId: 'model-b', inputTokens: 7 },
      ]);
      expect(
        db.prepare('SELECT model_id FROM session_usage_turns').all(),
      ).toMatchObject([{ model_id: 'model-b' }]);
      expect(
        db
          .prepare(
            'SELECT input_tokens FROM session_stats WHERE session_id = ?',
          )
          .get('session-a'),
      ).toMatchObject({ input_tokens: 7 });
    } finally {
      store.close();
    }
  });

  it('retains workspace and host identity for a lane without a session row', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...contribution,
        producer: 'cli-lane',
        sessionId: 'lane-a',
        workspaceKey: '/work/a',
        host: 'electron',
      });
      expect(
        await repository.getSessionStats('lane-a', '/work/a'),
      ).toMatchObject({ workspace_key: '/work/a', host: 'electron' });
      expect(await repository.getSessionStats('lane-a', '/work/b')).toBeNull();
      expect(
        await repository.getWorkspaceSessionCount('/work/a', 0, 172_800_000),
      ).toBe(1);
      expect(
        (await repository.getWorkspaceCoverage('/work/a'))
          ?.first_captured_at_ms,
      ).toBe(86_400_000);
      expect(await repository.getWorkspaceCoverage('/work/b')).toBeNull();
    } finally {
      store.close();
    }
  });

  it('reports a failed queue write and still persists later accepted events', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const original = repository.recordEvent.bind(repository);
      let calls = 0;
      jest.spyOn(repository, 'recordEvent').mockImplementation(async (rows) => {
        calls += 1;
        if (calls === 1) throw new Error('write failed');
        await original(rows);
      });
      const logger = { error: jest.fn() };
      const sink = new SqliteSessionUsageSink(repository, logger);
      const makeEvent = (index: number) => ({
        sessionId: 'lane-a',
        producer: 'cli-lane' as const,
        runId: `run-${index}`,
        turnId: null,
        eventKey: `event-${index}`,
        parentSessionId: null,
        subagentId: null,
        providerId: 'anthropic',
        occurredAtMs: 86_400_000,
        revision: 1,
        models: [
          {
            modelId: 'model-a',
            inputTokens: 1,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            knownCostMicroUsd: 1,
            costAuthority: 'provider-reported' as const,
          },
        ],
        totalCostMicroUsd: 1,
        totalCostAuthority: 'provider-reported' as const,
        pricingVersion: null,
        workspaceKey: '/work/a',
        host: 'electron',
      });
      const writes = Array.from({ length: 70 }, (_, index) =>
        sink.recordUsage(makeEvent(index)),
      );
      const results = await Promise.allSettled(writes);
      expect(
        results.filter((result) => result.status === 'rejected'),
      ).toHaveLength(1);
      await expect(sink.flush()).rejects.toThrow(
        '1 session usage writes failed',
      );
      expect(
        await repository.getWorkspaceMessageCount('/work/a', 0, 172_800_000),
      ).toBe(69);
    } finally {
      store.close();
    }
  });

  it('rejects and logs queue overflow while draining every accepted write', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const logger = { error: jest.fn() };
      const sink = new SqliteSessionUsageSink(repository, logger);
      const writes = Array.from({ length: 257 }, (_, index) =>
        sink.recordUsage({
          sessionId: 'lane-a',
          producer: 'cli-lane',
          runId: `run-${index}`,
          turnId: null,
          eventKey: `event-${index}`,
          parentSessionId: null,
          subagentId: null,
          providerId: 'codex',
          occurredAtMs: 86_400_000,
          revision: 1,
          models: [
            {
              modelId: 'gpt',
              inputTokens: 1,
              outputTokens: 0,
              cacheReadTokens: 0,
              cacheCreationTokens: 0,
              knownCostMicroUsd: null,
              costAuthority: 'unpriced',
            },
          ],
          totalCostMicroUsd: null,
          totalCostAuthority: 'unpriced',
          pricingVersion: null,
          workspaceKey: '/work/a',
          host: 'cli',
        }),
      );
      const results = await Promise.allSettled(writes);
      expect(
        results.filter((result) => result.status === 'rejected'),
      ).toHaveLength(1);
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('overflow'),
        expect.any(Error),
      );
      await expect(sink.flush()).rejects.toThrow(
        '1 session usage writes failed',
      );
      expect(
        await repository.getWorkspaceMessageCount('/work/a', 0, 172_800_000),
      ).toBe(256);
    } finally {
      store.close();
    }
  });

  it('rolls back all rows when a recomputed total exceeds safe integer range', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await expect(
        repository.recordEvent([
          { ...contribution, inputTokens: Number.MAX_SAFE_INTEGER },
          {
            ...contribution,
            eventKey: 'result-b',
            modelId: 'model-b',
            inputTokens: 1,
          },
        ]),
      ).rejects.toThrow();
      expect(
        await repository.getSessionStats('session-a', '/work/a'),
      ).toBeNull();
      const db = await store.ready();
      expect(
        db.prepare('SELECT count(*) AS count FROM session_usage_turns').get(),
      ).toMatchObject({ count: 0 });
    } finally {
      store.close();
    }
  });

  it('lists repository identities only for the requested workspace and window', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...contribution,
        repositoryId: 'repo-a',
        worktreePath: '/work/a',
        workspaceKey: '/work/a',
      });
      await repository.recordUsage({
        ...contribution,
        sessionId: 'other',
        eventKey: 'other',
        repositoryId: 'repo-b',
        worktreePath: '/work/b',
        workspaceKey: '/work/b',
      });
      expect(
        await repository.getWorkspaceRepositoryIds('/work/a', 0, 172_800_000),
      ).toEqual(['repo-a']);
      expect(
        await repository.getWorkspaceRepositoryIds(
          '/work/a',
          172_800_000,
          259_200_000,
        ),
      ).toEqual([]);
      expect(
        await repository.getRepositoryUsageTotals('repo-a', 0, 172_800_000),
      ).toMatchObject({
        repositoryId: 'repo-a',
        worktreePaths: ['/work/a'],
        knownCostMicroUsd: 150,
      });
    } finally {
      store.close();
    }
  });

  it('discovers a replay repository through its matching session workspace', async () => {
    const store = openTestStore();
    try {
      store.raw.exec(`INSERT INTO sessions
        (session_id,workspace_key,ledger_workspace_key,host,name,created_at,last_active_at,summary_json,detail_json,updated_at)
        VALUES ('replayed','/work/a','/work/a','cli','Replay',1,1,'{}','{}',1)`);
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...contribution,
        sessionId: 'replayed',
        eventKey: 'replay-only',
        source: 'replay',
        producer: 'transcript-replay',
        workspaceKey: null,
        repositoryId: 'repo-a',
      });
      expect(
        await repository.getWorkspaceRepositoryIds('/work/a', 0, 172_800_000),
      ).toEqual(['repo-a']);
    } finally {
      store.close();
    }
  });
});

describe('provider-session usage', () => {
  const turn = (
    n: number,
    overrides: Partial<LiveContribution> = {},
  ): LiveContribution => ({
    sessionId: 'agy-session',
    producer: 'provider-session',
    executorType: 'session',
    runId: 'run-1',
    turnId: `turn-${n}`,
    eventKey: `run-1#${n}`,
    parentSessionId: null,
    subagentId: null,
    providerId: 'antigravity-cli',
    occurredAtMs: 1_000 + n * 100,
    revision: n,
    models: [
      {
        modelId: 'gemini-4-hydrogen-low',
        inputTokens: 100,
        outputTokens: 10,
        cacheReadTokens: 50,
        cacheCreationTokens: 0,
        knownCostMicroUsd: 300,
        costAuthority: 'model-priced',
        costBasis: 'covered-by-subscription',
      },
    ],
    totalCostMicroUsd: 300,
    totalCostAuthority: 'model-priced',
    pricingVersion: 'or-1',
    workspaceKey: 'c:/repo',
    source: 'live',
    coverageStartMs: 1_000 + n * 100 - 40,
    coverageEndMs: 1_000 + n * 100,
    ...overrides,
  });

  it('backfills subscription, reported, and model-estimated cost bases from version 10, leaving legacy Codex checkpoints unknown', () => {
    const store = openTestStore(':memory:', 10);
    try {
      const insert = store.raw.prepare(`INSERT INTO session_usage_turns
        (session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms,
         provider_id, known_cost_micro_usd, cost_authority, source, revision)
        VALUES ('session', ?, 'run', 'turn', 'model', ?, 100, ?, ?, ?, 'live', 1)`);
      insert.run('provider-session', 'agy', 'antigravity', 300, 'model-priced');
      insert.run('cli-lane', 'ambiguous', 'antigravity', 200, 'model-priced');
      insert.run('sdk', 'claude', 'anthropic', 400, 'model-priced');
      insert.run('cli-lane', 'codex', 'openai-codex', 500, 'model-priced');
      // Pre-S0011 Codex checkpoints wrote the same row for a ChatGPT
      // subscription session and an API-key session; nothing here tells them apart.
      insert.run(
        'codex-checkpoint',
        'codex-checkpoint-api-key',
        'openai-codex',
        600,
        'model-priced',
      );
      insert.run(
        'codex-checkpoint',
        'codex-checkpoint-subscription',
        'openai-codex',
        700,
        'model-priced',
      );
      insert.run('provider-session', 'grok', 'grok', 0, 'provider-reported');
      insert.run('provider-session', 'missing', 'kimi-cli', null, 'unpriced');
      const sql = SESSION_STORE_MIGRATIONS.find(
        ({ version }) => version === 11,
      )?.sql;
      if (!sql) throw new Error('Missing S0011 migration');
      store.raw.exec(sql);
      expect(
        store.raw
          .prepare(
            'SELECT event_key, cost_basis FROM session_usage_turns ORDER BY event_key',
          )
          .all(),
      ).toEqual([
        { event_key: 'agy', cost_basis: 'covered-by-subscription' },
        { event_key: 'ambiguous', cost_basis: 'covered-by-subscription' },
        { event_key: 'claude', cost_basis: 'estimated' },
        { event_key: 'codex', cost_basis: 'estimated' },
        { event_key: 'codex-checkpoint-api-key', cost_basis: 'unknown' },
        { event_key: 'codex-checkpoint-subscription', cost_basis: 'unknown' },
        { event_key: 'grok', cost_basis: 'reported' },
        { event_key: 'missing', cost_basis: null },
      ]);
    } finally {
      store.close();
    }
  });

  it('preserves estimated Gemini API spend when the sink stores the Antigravity family', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const error = jest.fn();
      const sink = new SqliteSessionUsageSink(repository, { error });
      const live = turn(1);
      const api = turn(1, {
        providerId: 'gemini-api',
        billingMode: 'api-key',
        totalCostBasis: 'estimated',
        models: live.models.map((model) => ({
          ...model,
          costBasis: 'estimated',
        })),
      });
      await sink.recordUsage(api);
      await sink.recordUsage(api);
      expect(error).not.toHaveBeenCalled();
      expect(
        store.raw
          .prepare('SELECT provider_id, cost_basis FROM session_usage_turns')
          .all(),
      ).toEqual([{ provider_id: 'antigravity', cost_basis: 'estimated' }]);
      expect(
        await sink.readSessionUsage(api.sessionId, api.producer),
      ).toMatchObject({
        events: 1,
        models: [
          {
            knownCostMicroUsd: 300,
            cacheReadTokens: 50,
            costBases: ['estimated'],
          },
        ],
      });
    } finally {
      store.close();
    }
  });

  it('persists provider-session turns and reads their totals back', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const sink = new SqliteSessionUsageSink(repository, { error: jest.fn() });
      await sink.recordUsage(turn(1));
      await sink.recordUsage(turn(2));
      // A replay of the same turn converges instead of double counting.
      await sink.recordUsage(turn(2));
      await sink.recordUsage(
        turn(3, {
          models: [
            {
              modelId: 'gemini-pro-orchestrator',
              inputTokens: 7,
              outputTokens: 3,
              cacheReadTokens: 0,
              cacheCreationTokens: 0,
              knownCostMicroUsd: null,
              costAuthority: 'unpriced',
            },
          ],
          totalCostMicroUsd: null,
          totalCostAuthority: 'unpriced',
          pricingVersion: null,
        }),
      );
      const totals = await sink.readSessionUsage(
        'agy-session',
        'provider-session',
      );
      expect(totals).toEqual({
        events: 3,
        maxRevision: 3,
        durationMs: 120,
        models: [
          {
            modelId: 'gemini-4-hydrogen-low',
            inputTokens: 200,
            outputTokens: 20,
            cacheReadTokens: 100,
            cacheCreationTokens: 0,
            knownCostMicroUsd: 600,
            events: 2,
            unpricedEvents: 0,
            costAuthorities: ['model-priced'],
            costBases: ['covered-by-subscription'],
          },
          {
            modelId: 'gemini-pro-orchestrator',
            inputTokens: 7,
            outputTokens: 3,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            knownCostMicroUsd: null,
            events: 1,
            unpricedEvents: 1,
            costAuthorities: ['unpriced'],
          },
        ],
      });
      const stats = await repository.getSessionStats('agy-session', 'c:/repo');
      expect(stats).toMatchObject({
        provider_id: 'antigravity',
        input_tokens: 207,
        known_cost_micro_usd: 600,
        has_unpriced: 1,
      });
      const groups = await repository.getWorkspaceUsageGroups(
        'c:/repo',
        0,
        10_000,
      );
      expect(groups.map((row) => [row.provider_id, row.model_id])).toEqual([
        ['antigravity', 'gemini-4-hydrogen-low'],
        ['antigravity', 'gemini-pro-orchestrator'],
      ]);
    } finally {
      store.close();
    }
  });

  it('reads nothing for a session the producer never wrote', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      const sink = new SqliteSessionUsageSink(repository, { error: jest.fn() });
      await sink.recordUsage(turn(1, { producer: 'cli-lane' }));
      expect(
        await sink.readSessionUsage('agy-session', 'provider-session'),
      ).toBeNull();
      expect(
        await sink.readSessionUsage('other', 'provider-session'),
      ).toBeNull();
    } finally {
      store.close();
    }
  });
});

describe('native-id replay dedupe', () => {
  const NATIVE_ID = 'native-session';
  const WINDOW = 172_800_000;
  type Identity =
    'cli-lane' | 'cli-lane without native id' | 'provider-session';
  type Order = 'replay first' | 'live first';
  const identities: Identity[] = [
    'cli-lane',
    'cli-lane without native id',
    'provider-session',
  ];
  const orders: Order[] = ['replay first', 'live first'];
  // [stored provider id, canonical provider, model]
  const providers: [string, string, string][] = [
    ['grok', 'grok', 'grok-4.5'],
    ['kimi', 'kimi-cli', 'kimi-k2'],
    ['opencode', 'opencode', 'opencode-model'],
    ['antigravity-cli', 'antigravity', 'gemini-4'],
    ['gemini-api', 'antigravity', 'gemini-4'],
  ];

  const replayRow = (
    providerId: string,
    modelId: string,
    overrides: Partial<SessionUsageContribution> = {},
  ): SessionUsageContribution => ({
    ...contribution,
    providerId,
    modelId,
    sessionId: NATIVE_ID,
    runId: NATIVE_ID,
    nativeThreadId: NATIVE_ID,
    producer: 'transcript-replay',
    source: 'replay',
    eventKey: 'replay',
    turnId: 'replay',
    workspaceKey: '/work/a',
    repositoryId: 'repo-a',
    worktreePath: '/work/a',
    ...overrides,
  });
  const liveRow = (
    identity: Identity,
    providerId: string,
    modelId: string,
  ): SessionUsageContribution => ({
    ...contribution,
    providerId,
    modelId,
    runId: 'lane-run',
    eventKey: 'live',
    turnId: 'live',
    workspaceKey: '/work/a',
    repositoryId: 'repo-a',
    worktreePath: '/work/a',
    coverageStartMs: contribution.occurredAtMs - 1_000,
    coverageEndMs: contribution.occurredAtMs + 1_000,
    ...(identity === 'cli-lane'
      ? {
          producer: 'cli-lane',
          sessionId: 'ptah-session',
          nativeThreadId: NATIVE_ID,
        }
      : identity === 'provider-session'
        ? {
            producer: 'provider-session',
            sessionId: 'ptah-session',
            nativeThreadId: NATIVE_ID,
          }
        : // A lane that never observed a native id keys its session by the CLI session id.
          { producer: 'cli-lane', sessionId: NATIVE_ID, nativeThreadId: null }),
  });
  const write = async (
    repository: SessionStatsRepository,
    order: Order,
    replay: SessionUsageContribution,
    live: SessionUsageContribution,
  ) => {
    for (const row of order === 'replay first'
      ? [replay, live]
      : [live, replay])
      await repository.recordUsage(row);
  };

  it('resolves the stored aliases to exactly the four native-id canonical ids in SQL and in code', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      for (const [providerId, , modelId] of providers) {
        await repository.recordUsage({
          ...contribution,
          providerId,
          modelId,
          sessionId: `s-${providerId}`,
          workspaceKey: '/work/a',
        });
        expect(canonicalUsageProviderId(providerId, modelId)).toBe(
          providers.find(([id]) => id === providerId)?.[1],
        );
      }
      // The analytics read canonicalises through the same SQL as the dedupe clause.
      const groups = await repository.getWorkspaceUsageGroups(
        '/work/a',
        0,
        WINDOW,
      );
      expect(groups.map((group) => group.provider_id).sort()).toEqual([
        'antigravity',
        'grok',
        'kimi-cli',
        'opencode',
      ]);
    } finally {
      store.close();
    }
  });

  describe.each(providers)('%s', (providerId, canonical, modelId) => {
    describe.each(orders)('%s', (order) => {
      it.each(identities)(
        'counts the turn once for a %s owner',
        async (identity) => {
          const store = openTestStore();
          try {
            const repository = new SessionStatsRepository(store);
            const live = liveRow(identity, providerId, modelId);
            await write(repository, order, replayRow(canonical, modelId), live);

            expect(
              store.raw
                .prepare(
                  'SELECT source, billable FROM session_usage_turns ORDER BY source',
                )
                .all(),
            ).toEqual([
              { source: 'live', billable: 1 },
              { source: 'replay', billable: 0 },
            ]);
            const groups = await repository.getWorkspaceUsageGroups(
              '/work/a',
              0,
              WINDOW,
            );
            expect(groups).toEqual([
              expect.objectContaining({
                provider_id: canonical,
                source: 'live',
                input_tokens: 20,
                known_cost_micro_usd: 150,
                session_count: 1,
              }),
            ]);
            const top = await repository.getWorkspaceTopSessions(
              '/work/a',
              0,
              WINDOW,
            );
            expect(top).toEqual([
              expect.objectContaining({
                session_id: live.sessionId,
                input_tokens: 20,
                message_count: 1,
              }),
            ]);
            expect(
              await repository.getWorkspaceSessionCount('/work/a', 0, WINDOW),
            ).toBe(1);
            expect(
              await repository.getWorkspaceMessageCount('/work/a', 0, WINDOW),
            ).toBe(1);
            expect(
              await repository.getRepositoryUsageTotals('repo-a', 0, WINDOW),
            ).toMatchObject({ inputTokens: 20, knownCostMicroUsd: 150 });
            expect(
              await repository.getRepositoryWorktreeTotals(
                'repo-a',
                0,
                WINDOW,
                [],
              ),
            ).toEqual({
              total: 1,
              rows: [
                expect.objectContaining({
                  path: '/work/a',
                  inputTokens: 20,
                  knownCostMicroUsd: 150,
                }),
              ],
            });
            expect(
              (await repository.getSessionStats(live.sessionId, '/work/a'))
                ?.input_tokens,
            ).toBe(20);
            if (live.sessionId !== NATIVE_ID) {
              expect(
                (await repository.getSessionStats(NATIVE_ID, '/work/a'))
                  ?.input_tokens ?? 0,
              ).toBe(0);
            }
          } finally {
            store.close();
          }
        },
      );
    });

    it.each(orders)(
      'keeps replay for another native id or outside the live window billable (%s)',
      async (order) => {
        const store = openTestStore();
        try {
          const repository = new SessionStatsRepository(store);
          const live = liveRow('provider-session', providerId, modelId);
          await write(
            repository,
            order,
            replayRow(providerId, modelId, {
              sessionId: 'other-native',
              runId: 'other-native',
              nativeThreadId: 'other-native',
            }),
            live,
          );
          await repository.recordUsage(
            replayRow(providerId, modelId, {
              eventKey: 'late',
              turnId: 'late',
              occurredAtMs: contribution.occurredAtMs + 5_000,
            }),
          );
          expect(
            store.raw
              .prepare(
                `SELECT event_key, billable FROM session_usage_turns
          WHERE source = 'replay' ORDER BY event_key`,
              )
              .all(),
          ).toEqual([
            { event_key: 'late', billable: 1 },
            { event_key: 'replay', billable: 1 },
          ]);
          expect(
            await repository.getWorkspaceMessageCount('/work/a', 0, WINDOW),
          ).toBe(3);
        } finally {
          store.close();
        }
      },
    );
  });

  describe.each(orders)('Codex family replay (%s)', (order) => {
    it.each(['estimated', 'covered-by-subscription'] as const)(
      'keeps only the %s checkpoint by run id',
      async (costBasis) => {
        const store = openTestStore();
        try {
          const repository = new SessionStatsRepository(store);
          const live: SessionUsageContribution = {
            ...liveRow('provider-session', 'openai-codex', 'gpt-5'),
            producer: 'codex-checkpoint',
            runId: NATIVE_ID,
            nativeThreadId: null,
            costAuthority: 'model-priced',
            costBasis,
          };
          const replay = replayRow('codex', 'gpt-5');
          await write(repository, order, replay, live);
          await repository.recordUsage({ ...replay, revision: 2 });
          expect(
            store.raw
              .prepare(
                'SELECT source, cost_basis FROM session_usage_turns WHERE billable = 1',
              )
              .all(),
          ).toEqual([{ source: 'live', cost_basis: costBasis }]);
          expect(
            await repository.getWorkspaceUsageGroups('/work/a', 0, WINDOW),
          ).toMatchObject([
            {
              provider_id: 'openai-codex',
              source: 'live',
              known_cost_micro_usd: 150,
              input_tokens: 20,
            },
          ]);
        } finally {
          store.close();
        }
      },
    );
  });

  it('does not demote Antigravity replay by workspace and time window alone', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...liveRow('provider-session', 'antigravity-cli', 'gemini-4'),
        nativeThreadId: null,
      });
      await repository.recordUsage(replayRow('antigravity-cli', 'gemini-4'));
      expect(
        store.raw
          .prepare(
            "SELECT billable FROM session_usage_turns WHERE source = 'replay'",
          )
          .get(),
      ).toEqual({ billable: 1 });
    } finally {
      store.close();
    }
  });

  it('excludes stored billable native-id overlap at read time', async () => {
    const store = openTestStore();
    try {
      const insert = store.raw.prepare(`INSERT INTO session_usage_turns
        (session_id, producer, run_id, turn_id, event_key, revision, occurred_at_ms, workspace_key,
         provider_id, model_id, source, cost_authority, input_tokens, output_tokens,
         cache_read_tokens, cache_write_tokens, known_cost_micro_usd, native_thread_id,
         coverage_start_ms, coverage_end_ms, billable, repository_id)
        VALUES (?, ?, ?, ?, ?, 1, ?, '/work/a', 'kimi', 'kimi-k2', ?,
                'provider-reported', 20, 10, 3, 2, 150, ?, ?, ?, 1, 'repo-a')`);
      insert.run(
        'ptah-session',
        'cli-lane',
        'lane-run',
        'live',
        'live',
        100,
        'live',
        NATIVE_ID,
        80,
        120,
      );
      insert.run(
        NATIVE_ID,
        'transcript-replay',
        NATIVE_ID,
        'replay',
        'replay',
        90,
        'replay',
        NATIVE_ID,
        null,
        null,
      );
      const repository = new SessionStatsRepository(store);
      expect(await repository.getWorkspaceMessageCount('/work/a', 0, 200)).toBe(
        1,
      );
      expect(
        await repository.getRepositoryUsageTotals('repo-a', 0, 200),
      ).toMatchObject({ inputTokens: 20 });
    } finally {
      store.close();
    }
  });
});

describe('live workspace coverage', () => {
  const DAY = 86_400_000;
  const grokLane: SessionUsageContribution = {
    ...contribution,
    producer: 'cli-lane',
    sessionId: 'ptah-session',
    runId: 'lane-run',
    nativeThreadId: 'native-new',
    providerId: 'grok',
    modelId: 'grok-4.5',
    workspaceKey: '/work/a',
    occurredAtMs: 10 * DAY,
    eventKey: 'live',
    coverageStartMs: 10 * DAY - 1_000,
    coverageEndMs: 10 * DAY,
  };
  const grokReplay: SessionUsageContribution = {
    ...contribution,
    producer: 'transcript-replay',
    source: 'replay',
    sessionId: 'native-old',
    runId: 'native-old',
    nativeThreadId: 'native-old',
    providerId: 'grok',
    modelId: 'grok-4.5',
    workspaceKey: '/work/a',
    occurredAtMs: 2 * DAY,
    eventKey: 'old-replay',
  };
  const coverageRow = (store: ReturnType<typeof openTestStore>) =>
    store.raw
      .prepare(
        `SELECT first_captured_at_ms AS first,
    last_captured_at_ms AS last, live_first_captured_at_ms AS liveFirst, live_last_captured_at_ms AS liveLast
    FROM session_usage_coverage WHERE workspace_key = '/work/a'`,
      )
      .get();

  it('leaves live coverage unchanged when an old Grok replay arrives', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage(grokLane);
      await repository.recordUsage({
        ...grokLane,
        eventKey: 'live-2',
        turnId: 'live-2',
        occurredAtMs: 11 * DAY,
      });
      expect(await repository.getWorkspaceCoverage('/work/a')).toEqual({
        first_captured_at_ms: 10 * DAY,
        last_captured_at_ms: 11 * DAY,
      });
      await repository.recordUsage(grokReplay);
      expect(await repository.getWorkspaceCoverage('/work/a')).toEqual({
        first_captured_at_ms: 10 * DAY,
        last_captured_at_ms: 11 * DAY,
      });
      // The existing all-source bounds still widen.
      expect(coverageRow(store)).toEqual({
        first: 2 * DAY,
        last: 11 * DAY,
        liveFirst: 10 * DAY,
        liveLast: 11 * DAY,
      });
    } finally {
      store.close();
    }
  });

  it('reads a replay-only workspace as null without throwing, then starts at the first live row', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage(grokReplay);
      expect(coverageRow(store)).toEqual({
        first: 2 * DAY,
        last: 2 * DAY,
        liveFirst: null,
        liveLast: null,
      });
      await expect(
        repository.getWorkspaceCoverage('/work/a'),
      ).resolves.toBeNull();
      await repository.recordUsage(grokLane);
      expect(await repository.getWorkspaceCoverage('/work/a')).toEqual({
        first_captured_at_ms: 10 * DAY,
        last_captured_at_ms: 10 * DAY,
      });
    } finally {
      store.close();
    }
  });

  it('reads null when only one live bound is stored', async () => {
    const store = openTestStore();
    try {
      store.raw
        .prepare(
          `INSERT INTO session_usage_coverage (workspace_key, first_captured_at_ms, last_captured_at_ms,
        live_first_captured_at_ms, live_last_captured_at_ms) VALUES ('/work/a', 1, 2, 1, NULL)`,
        )
        .run();
      await expect(
        new SessionStatsRepository(store).getWorkspaceCoverage('/work/a'),
      ).resolves.toBeNull();
    } finally {
      store.close();
    }
  });

  it('ignores a nonbillable live row for the live bounds', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage(grokLane);
      await repository.recordUsage({
        ...grokLane,
        sessionId: 'other',
        eventKey: 'dropped',
        occurredAtMs: 20 * DAY,
        billable: false,
      });
      expect(await repository.getWorkspaceCoverage('/work/a')).toEqual({
        first_captured_at_ms: 10 * DAY,
        last_captured_at_ms: 10 * DAY,
      });
    } finally {
      store.close();
    }
  });
});

describe('repository worktree totals', () => {
  const WINDOW = 172_800_000;
  const row = (
    worktreePath: string,
    overrides: Partial<SessionUsageContribution> = {},
  ): SessionUsageContribution => ({
    ...contribution,
    sessionId: `s-${worktreePath}`,
    eventKey: `e-${worktreePath}`,
    repositoryId: 'repo-a',
    workspaceKey: '/work/a',
    worktreePath,
    ...overrides,
  });

  it.each([
    ['C:/a', 'c:/a'],
    ['C:\\A\\', 'c:/a'],
    ['c:\\a//', 'c:/a'],
    ['\\\\Host\\Share\\', '//host/share'],
    ['/a/Repo/', '/a/Repo'],
    ['/a/repo', '/a/repo'],
    ['/', '/'],
    ['relative\\Path\\', 'relative\\Path\\'],
  ])('keys %s as %s in TS and SQL alike', (path, key) => {
    const raw = new DatabaseSync(':memory:');
    try {
      expect(worktreePathKey(path)).toBe(key);
      expect(
        raw
          .prepare(
            `SELECT ${worktreePathKeySql('p.value')} AS key FROM (SELECT ? AS value) p`,
          )
          .get(path),
      ).toEqual({ key });
    } finally {
      raw.close();
    }
  });

  it('merges Windows spellings, keeps POSIX case apart and sorts unpriced worktrees last', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage(row('C:/a', { knownCostMicroUsd: 100 }));
      await repository.recordUsage(row('C:\\A\\', { knownCostMicroUsd: 50 }));
      await repository.recordUsage(
        row('/p/Repo', {
          knownCostMicroUsd: null,
          costAuthority: 'unpriced',
          inputTokens: 900,
        }),
      );
      await repository.recordUsage(row('/p/repo', { knownCostMicroUsd: 20 }));
      await repository.recordUsage(
        row('/p/big', { knownCostMicroUsd: 20, inputTokens: 500 }),
      );
      await repository.recordUsage(
        row('/p/gone', { billable: false, knownCostMicroUsd: 999 }),
      );
      const totals = await repository.getRepositoryWorktreeTotals(
        'repo-a',
        0,
        WINDOW,
        [],
      );
      expect(totals.total).toBe(4);
      expect(
        totals.rows.map(({ path, knownCostMicroUsd, inputTokens }) => ({
          path,
          knownCostMicroUsd,
          inputTokens,
        })),
      ).toEqual([
        { path: 'C:/a', knownCostMicroUsd: 150, inputTokens: 40 },
        { path: '/p/big', knownCostMicroUsd: 20, inputTokens: 500 },
        { path: '/p/repo', knownCostMicroUsd: 20, inputTokens: 20 },
        { path: '/p/Repo', knownCostMicroUsd: null, inputTokens: 900 },
      ]);
      expect(
        (await repository.getRepositoryUsageTotals('repo-a', 0, WINDOW))
          .worktreePaths,
      ).toEqual(['/p/Repo', '/p/big', '/p/repo', 'C:/a']);
    } finally {
      store.close();
    }
  });

  it('prices an unpriced worktree through an analytics override', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage(
        row('/p/a', { knownCostMicroUsd: null, costAuthority: 'unpriced' }),
      );
      const { rowid } = store.raw
        .prepare('SELECT rowid FROM session_usage_turns')
        .get() as { rowid: number };
      const totals = await repository.getRepositoryWorktreeTotals(
        'repo-a',
        0,
        WINDOW,
        [{ rowId: rowid, revision: contribution.revision, costMicroUsd: 77 }],
      );
      expect(totals.rows).toEqual([
        expect.objectContaining({
          path: '/p/a',
          knownCostMicroUsd: 77,
          hasUnknownTokens: false,
        }),
      ]);
    } finally {
      store.close();
    }
  });

  it('reports the true worktree count beyond the row limit', async () => {
    const store = openTestStore();
    try {
      const insert = store.raw.prepare(`INSERT INTO session_usage_turns
        (session_id, producer, run_id, turn_id, event_key, revision, occurred_at_ms, workspace_key,
         provider_id, model_id, source, cost_authority, input_tokens, output_tokens,
         cache_read_tokens, cache_write_tokens, known_cost_micro_usd, billable, repository_id, worktree_path)
        VALUES (?, 'sdk', 'run', 'turn', 'event', 1, 100, '/work/a', 'anthropic', 'model-a', 'live',
                'provider-reported', 1, 1, 0, 0, ?, 1, 'repo-a', ?)`);
      store.raw.exec('BEGIN');
      for (let index = 0; index <= REPOSITORY_WORKTREE_LIMIT; index += 1) {
        insert.run(`s-${index}`, index + 1, `/wt/${index}`);
      }
      store.raw.exec('COMMIT');
      const totals = await new SessionStatsRepository(
        store,
      ).getRepositoryWorktreeTotals('repo-a', 0, WINDOW, []);
      expect(totals.total).toBe(REPOSITORY_WORKTREE_LIMIT + 1);
      expect(totals.rows).toHaveLength(REPOSITORY_WORKTREE_LIMIT);
      expect(totals.rows[0]?.path).toBe(`/wt/${REPOSITORY_WORKTREE_LIMIT}`);
    } finally {
      store.close();
    }
  });

  it('throws before querying when the signal is already aborted', async () => {
    const store = openTestStore();
    try {
      const ready = jest.spyOn(store, 'ready');
      const controller = new AbortController();
      controller.abort();
      await expect(
        new SessionStatsRepository(store).getRepositoryWorktreeTotals(
          'repo-a',
          0,
          WINDOW,
          [],
          controller.signal,
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(ready).not.toHaveBeenCalled();
    } finally {
      store.close();
    }
  });

  it('throws between slices when the signal aborts', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage(row('/p/a'));
      const controller = new AbortController();
      const db = await store.ready();
      const prepare = db.prepare.bind(db);
      jest.spyOn(db, 'prepare').mockImplementation((sql: string) => {
        if (sql.includes('GROUP BY pathKey')) controller.abort();
        return prepare(sql);
      });
      await expect(
        repository.getRepositoryWorktreeTotals(
          'repo-a',
          0,
          WINDOW * 5,
          [],
          controller.signal,
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(db.prepare).toHaveBeenCalledTimes(1);
    } finally {
      store.close();
    }
  });
});

describe('usage import statuses', () => {
  it('projects independent coverage for each root listing', async () => {
    const store = openTestStore();
    try {
      const stats = new SessionStatsRepository(store);
      const cursors = new SqliteUsageCursorRepository(store, stats);
      await cursors.saveImportStatus('claude-jsonl', {
        state: 'importing',
        cycleIncomplete: true,
      });
      await cursors.saveImportStatus('codex-rollout', { state: 'importing' });
      expect(await stats.getUsageImportStatuses()).toMatchObject([
        { sourceId: 'claude-jsonl', cycleIncomplete: true },
        { sourceId: 'codex-rollout', cycleIncomplete: false },
      ]);
    } finally {
      store.close();
    }
  });

  it('reads every stored collector status back in collector order', async () => {
    const store = openTestStore();
    try {
      const stats = new SessionStatsRepository(store);
      expect(await stats.getUsageImportStatuses()).toEqual([]);
      const cursors = new SqliteUsageCursorRepository(store, stats);
      await cursors.saveImportStatus('kimi-wire', {
        state: 'importing',
        firstPassStartedAtMs: 5,
      });
      await cursors.saveImportStatus('grok-updates', {
        state: 'caught-up',
        windowStartMs: 10,
        caughtUpAtMs: 20,
        lastPassAtMs: 20,
        malformedRecords: 2,
      });
      expect(await stats.getUsageImportStatuses()).toEqual([
        expect.objectContaining({
          sourceId: 'grok-updates',
          state: 'caught-up',
          windowStartMs: 10,
          caughtUpAtMs: 20,
          malformedRecords: 2,
          skippedRecords: 0,
          lastError: null,
        }),
        expect.objectContaining({
          sourceId: 'kimi-wire',
          state: 'importing',
          firstPassStartedAtMs: 5,
          windowStartMs: null,
        }),
      ]);
    } finally {
      store.close();
    }
  });
});

describe('Grok replay cost evidence', () => {
  /** Time limit for the tests that insert more rows than the valuation limit. */
  const VALUATION_LIMIT_TIMEOUT_MS = 60_000;
  const NATIVE_ID = 'grok-native';
  const WINDOW = 172_800_000;
  const live: SessionUsageContribution = {
    ...contribution,
    producer: 'cli-lane',
    sessionId: 'ptah-session',
    runId: 'lane-run',
    nativeThreadId: NATIVE_ID,
    providerId: 'grok',
    modelId: 'grok-4.5',
    workspaceKey: '/work/a',
    eventKey: 'live',
    turnId: 'live',
    knownCostMicroUsd: null,
    costAuthority: 'unpriced',
    coverageStartMs: contribution.occurredAtMs - 1_000,
    coverageEndMs: contribution.occurredAtMs + 1_000,
  };
  const replay = (
    eventKey: string,
    overrides: Partial<SessionUsageContribution> = {},
  ): SessionUsageContribution => ({
    ...contribution,
    producer: 'transcript-replay',
    source: 'replay',
    sessionId: NATIVE_ID,
    runId: NATIVE_ID,
    nativeThreadId: NATIVE_ID,
    providerId: 'grok',
    modelId: 'grok-4.5',
    workspaceKey: '/work/a',
    eventKey,
    turnId: eventKey,
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 3,
    cacheWriteTokens: 0,
    knownCostMicroUsd: 40,
    costAuthority: 'provider-reported',
    ...overrides,
  });

  it.each(['live first', 'replay first'])(
    'returns provider-reported replay cost for an unpriced live turn (%s)',
    async (order) => {
      const store = openTestStore();
      try {
        const repository = new SessionStatsRepository(store);
        const replays = [
          replay('r1'),
          replay('r2', {
            occurredAtMs: contribution.occurredAtMs + 500,
            knownCostMicroUsd: 60,
          }),
          replay('outside', {
            occurredAtMs: contribution.occurredAtMs + 5_000,
          }),
          replay('other', {
            sessionId: 'other',
            runId: 'other',
            nativeThreadId: 'other',
          }),
        ];
        for (const value of order === 'live first'
          ? [live, ...replays]
          : [...replays, live])
          await repository.recordUsage(value);
        const evidence = await repository.getGrokReplayCostEvidence(
          '/work/a',
          0,
          WINDOW,
        );
        expect(evidence).toEqual([
          {
            liveTurn: expect.objectContaining({
              priced: false,
              revision: 1,
              occurredAtMs: contribution.occurredAtMs,
              inputTokens: 20,
              outputTokens: 10,
              cacheReadTokens: 3,
              cacheWriteTokens: 2,
            }),
            replays: [
              expect.objectContaining({
                occurredAtMs: contribution.occurredAtMs,
                knownCostMicroUsd: 40,
                costAuthority: 'provider-reported',
                inputTokens: 10,
                outputTokens: 5,
              }),
              expect.objectContaining({
                occurredAtMs: contribution.occurredAtMs + 500,
                knownCostMicroUsd: 60,
              }),
            ],
          },
        ]);
      } finally {
        store.close();
      }
    },
  );

  it('skips priced live turns, other workspaces and windows outside the range', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...live,
        knownCostMicroUsd: 90,
        costAuthority: 'provider-reported',
      });
      await repository.recordUsage(replay('r1'));
      expect(
        await repository.getGrokReplayCostEvidence('/work/a', 0, WINDOW),
      ).toEqual([]);
      await repository.recordUsage({
        ...live,
        sessionId: 'second',
        eventKey: 'second',
        workspaceKey: '/work/b',
      });
      expect(
        await repository.getGrokReplayCostEvidence('/work/a', 0, WINDOW),
      ).toEqual([]);
      expect(
        await repository.getGrokReplayCostEvidence(
          '/work/b',
          0,
          contribution.occurredAtMs,
        ),
      ).toEqual([]);
      expect(
        await repository.getGrokReplayCostEvidence('/work/b', 0, WINDOW),
      ).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it(
    'drops the live turn whose replay set would cross the valuation limit',
    async () => {
      const store = openTestStore();
      try {
        const repository = new SessionStatsRepository(store);
        await repository.recordUsage(live);
        await repository.recordUsage({
          ...live,
          sessionId: 'second',
          eventKey: 'second',
          nativeThreadId: 'grok-second',
        });
        const insert = store.raw.prepare(`INSERT INTO session_usage_turns
        (session_id, producer, run_id, turn_id, event_key, revision, occurred_at_ms, workspace_key,
         provider_id, model_id, source, cost_authority, input_tokens, output_tokens,
         cache_read_tokens, cache_write_tokens, known_cost_micro_usd, native_thread_id, billable)
        VALUES (?, 'transcript-replay', ?, ?, ?, 1, ?, '/work/a', 'grok', 'grok-4.5', 'replay',
                'provider-reported', 1, 1, 0, 0, 1, ?, 0)`);
        store.raw.exec('BEGIN');
        insert.run(
          NATIVE_ID,
          NATIVE_ID,
          'first',
          'first',
          contribution.occurredAtMs,
          NATIVE_ID,
        );
        for (let index = 0; index < ANALYTICS_VALUATION_LIMIT; index += 1) {
          insert.run(
            'grok-second',
            'grok-second',
            `t${index}`,
            `e${index}`,
            contribution.occurredAtMs,
            'grok-second',
          );
        }
        store.raw.exec('COMMIT');
        const evidence = await repository.getGrokReplayCostEvidence(
          '/work/a',
          0,
          WINDOW,
        );
        expect(evidence).toHaveLength(1);
        expect(evidence[0]?.replays).toHaveLength(1);
      } finally {
        store.close();
      }
    },
    VALUATION_LIMIT_TIMEOUT_MS,
  );

  it(
    'drops the turn that the limit cut, not the turn with the highest row id',
    async () => {
      const DAY = 86_400_000;
      const later = contribution.occurredAtMs + 5 * DAY;
      const store = openTestStore();
      try {
        const repository = new SessionStatsRepository(store);
        // The later turn is recorded first, so it has the lower row id.
        await repository.recordUsage({
          ...live,
          sessionId: 'later',
          eventKey: 'later',
          nativeThreadId: 'grok-later',
          occurredAtMs: later,
          coverageStartMs: later - 1_000,
          coverageEndMs: later + 1_000,
        });
        await repository.recordUsage(live);
        const insert = store.raw.prepare(`INSERT INTO session_usage_turns
        (session_id, producer, run_id, turn_id, event_key, revision, occurred_at_ms, workspace_key,
         provider_id, model_id, source, cost_authority, input_tokens, output_tokens,
         cache_read_tokens, cache_write_tokens, known_cost_micro_usd, native_thread_id, billable)
        VALUES (?1, 'transcript-replay', ?1, ?2, ?2, 1, ?3, '/work/a', 'grok', 'grok-4.5', 'replay',
                'provider-reported', 1, 1, 0, 0, 1, ?1, 0)`);
        store.raw.exec('BEGIN');
        insert.run(NATIVE_ID, 'first', contribution.occurredAtMs);
        for (let index = 0; index <= ANALYTICS_VALUATION_LIMIT; index += 1) {
          insert.run('grok-later', `e${index}`, later);
        }
        store.raw.exec('COMMIT');
        const evidence = await repository.getGrokReplayCostEvidence(
          '/work/a',
          0,
          contribution.occurredAtMs + 10 * DAY,
        );
        expect(evidence).toHaveLength(1);
        expect(evidence[0]?.liveTurn.occurredAtMs).toBe(
          contribution.occurredAtMs,
        );
        expect(evidence[0]?.replays).toHaveLength(1);
      } finally {
        store.close();
      }
    },
    VALUATION_LIMIT_TIMEOUT_MS,
  );
});

describe('readWorkspaceUsageSnapshot', () => {
  const T = 86_400_000;
  const RANGE: [number, number] = [0, 2 * T];
  /** A billable Codex row written through the real write path (demotions included). */
  const codex = (
    fields: Partial<SessionUsageContribution>,
  ): SessionUsageContribution => ({
    ...contribution,
    providerId: 'codex',
    modelId: 'gpt-5',
    workspaceKey: '/work/a',
    ...fields,
  });
  const replay = (
    thread: string,
    eventKey: string,
    occurredAtMs: number,
    fields: Partial<SessionUsageContribution> = {},
  ) =>
    codex({
      sessionId: thread,
      producer: 'transcript-replay',
      runId: thread,
      nativeThreadId: thread,
      source: 'replay',
      eventKey,
      occurredAtMs,
      ...fields,
    });
  const checkpoint = (
    thread: string,
    eventKey: string,
    fields: Partial<SessionUsageContribution> = {},
  ) =>
    codex({
      sessionId: `ptah-${eventKey}`,
      producer: 'codex-checkpoint',
      runId: thread,
      nativeThreadId: thread,
      eventKey,
      occurredAtMs: T,
      ...fields,
    });
  const lane = (
    thread: string,
    eventKey: string,
    fields: Partial<SessionUsageContribution> = {},
  ) =>
    codex({
      sessionId: `lane-${eventKey}`,
      producer: 'cli-lane',
      runId: `lane-${eventKey}`,
      nativeThreadId: thread,
      eventKey,
      occurredAtMs: T,
      coverageStartMs: T - 100,
      coverageEndMs: T + 100,
      ...fields,
    });

  it('returns the workspace groups and per-thread evidence equal to the separate reads', async () => {
    const store = openTestStore();
    try {
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage(
        checkpoint('cp-thread', 'cp', { accountRef: 'profile-a' }),
      );
      await repository.recordUsage(lane('lane-thread', 'lane'));
      await repository.recordUsage(
        replay('replay-thread', 'r1', T + 300, { accountRef: 'profile-a' }),
      );
      await repository.recordUsage(
        replay('replay-thread', 'r2', T + 300, { accountRef: 'profile-a' }),
      );
      await repository.recordUsage(
        replay('replay-thread', 'r3', T + 301, { accountRef: 'profile-a' }),
      );
      // Left out: another workspace, another account's thread, a nonbillable row and a row out of range.
      await repository.recordUsage(
        replay('replay-thread', 'other-ws', T + 300, {
          accountRef: 'profile-a',
          workspaceKey: '/work/b',
        }),
      );
      await repository.recordUsage(
        replay('replay-thread', 'marker', T + 302, {
          accountRef: 'profile-a',
          billable: false,
        }),
      );
      await repository.recordUsage(
        replay('replay-thread', 'late', 3 * T, { accountRef: 'profile-a' }),
      );
      await repository.recordUsage({
        ...contribution,
        workspaceKey: '/work/a',
        eventKey: 'claude',
      });

      const snapshot = await repository.readWorkspaceUsageSnapshot(
        '/work/a',
        ...RANGE,
      );

      expect(snapshot.groups).toEqual(
        await repository.getWorkspaceUsageGroups('/work/a', ...RANGE),
      );
      expect(snapshot.groups.length).toBeGreaterThan(0);
      expect(snapshot.codexThreads).toEqual(
        new Map([
          [
            'profile-a',
            new Map([
              [
                'cp-thread',
                { checkpoint: true, laneWindows: [], replayCounts: new Map() },
              ],
              [
                'replay-thread',
                {
                  checkpoint: false,
                  laneWindows: [],
                  replayCounts: new Map([
                    [T + 300, 2],
                    [T + 301, 1],
                  ]),
                },
              ],
            ]),
          ],
          [
            'ambient',
            new Map([
              [
                'lane-thread',
                {
                  checkpoint: false,
                  laneWindows: [{ startMs: T - 100, endMs: T + 100 }],
                  replayCounts: new Map(),
                },
              ],
            ]),
          ],
        ]),
      );
      // Parity with the per-thread reads, including a key the snapshot does not hold.
      for (const [account, thread] of [
        ['profile-a', 'cp-thread'],
        ['profile-a', 'replay-thread'],
        ['ambient', 'lane-thread'],
        ['ambient', 'replay-thread'],
        ['profile-b', 'cp-thread'],
      ]) {
        const evidence = snapshot.codexThreads.get(account)?.get(thread);
        expect(evidence?.checkpoint ?? false).toBe(
          await repository.hasWorkspaceCodexRun(
            '/work/a',
            thread,
            account,
            ...RANGE,
            false,
          ),
        );
        expect(evidence?.laneWindows ?? []).toEqual(
          await repository.codexLaneWindows(
            '/work/a',
            thread,
            account,
            ...RANGE,
          ),
        );
        expect(evidence?.replayCounts ?? new Map()).toEqual(
          await repository.codexReplayCounts(
            '/work/a',
            thread,
            account,
            ...RANGE,
          ),
        );
      }
    } finally {
      store.close();
    }
  });

  it('awaits the connection once and reads inside one deferred transaction', async () => {
    const opened = openTestStore();
    try {
      const base = await opened.ready();
      const executed: string[] = [];
      let readyCalls = 0;
      let failReplayRead = false;
      const db: Pick<SqliteDatabase, 'exec' | 'prepare'> = {
        exec: (sql) => {
          executed.push(sql);
          return base.exec(sql);
        },
        prepare: (sql) => {
          if (failReplayRead && sql.includes("'transcript-replay'"))
            throw new Error('fixture read failure');
          return base.prepare(sql);
        },
      };
      const logger = { error: jest.fn() };
      const repository = new SessionStatsRepository(
        {
          ready: async () => {
            readyCalls += 1;
            return db;
          },
        },
        logger,
      );
      await new SessionStatsRepository(opened).recordUsage(
        replay('thread', 'r1', T),
      );

      await repository.readWorkspaceUsageSnapshot('/work/a', ...RANGE);
      expect(readyCalls).toBe(1);
      expect(executed).toEqual(['BEGIN DEFERRED', 'COMMIT']);

      failReplayRead = true;
      executed.length = 0;
      await expect(
        repository.readWorkspaceUsageSnapshot('/work/a', ...RANGE),
      ).rejects.toThrow('fixture read failure');
      expect(executed).toEqual(['BEGIN DEFERRED', 'ROLLBACK']);
      expect(logger.error).not.toHaveBeenCalled();
      // The rollback closed the transaction: the next snapshot starts its own.
      failReplayRead = false;
      await expect(
        repository.readWorkspaceUsageSnapshot('/work/a', ...RANGE),
      ).resolves.toMatchObject({
        codexThreads: new Map([
          [
            'ambient',
            new Map([
              [
                'thread',
                expect.objectContaining({ replayCounts: new Map([[T, 1]]) }),
              ],
            ]),
          ],
        ]),
      });
    } finally {
      opened.close();
    }
  });

  it('keeps the totals and every suppression input on one state while another connection writes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ptah-usage-snapshot-'));
    const file = join(dir, 'sessions.sqlite');
    const opened = openTestStore(file);
    const writerRaw = new DatabaseSync(file);
    try {
      opened.raw.exec('PRAGMA journal_mode = WAL');
      const writer = openTestStoreOn(writerRaw);
      const writerDb = await writer.ready();
      const writerRepository = new SessionStatsRepository(writer);
      const reader = new SessionStatsRepository(opened);
      // An existing billable replay row, and the thread's live checkpoint not yet written.
      await reader.recordUsage(
        replay('thread', 'existing', T, { accountRef: 'profile-a' }),
      );
      const before = await reader.getWorkspaceUsageGroups('/work/a', ...RANGE);
      const base = await opened.ready();
      let concurrentWrite: (() => void) | undefined = () => {
        writerDb.exec('BEGIN IMMEDIATE');
        // A later live checkpoint demotes the existing replay row in place.
        writerRepository.writeEventsInTransaction(writerDb, [
          [
            checkpoint('thread', 'late-cp', {
              accountRef: 'profile-a',
              coverageStartMs: T - 10,
              coverageEndMs: T + 10,
            }),
          ],
        ]);
        // A replay row inserted after the totals were read.
        writerRepository.writeEventsInTransaction(writerDb, [
          [replay('thread', 'after', T + 50, { accountRef: 'profile-a' })],
        ]);
        writerDb.exec('COMMIT');
      };
      const db: Pick<SqliteDatabase, 'exec' | 'prepare'> = {
        exec: (sql) => base.exec(sql),
        prepare: (sql) => {
          const statement = base.prepare(sql);
          if (!sql.includes('GROUP BY 1, 2, 3, 4, 5, 6')) return statement;
          // Write from the other connection right after the totals are read.
          const all = (...params: unknown[]) => {
            const rows = statement.all(...params);
            concurrentWrite?.();
            concurrentWrite = undefined;
            return rows;
          };
          return { ...statement, all } as typeof statement;
        },
      };
      const repository = new SessionStatsRepository({ ready: async () => db });

      const snapshot = await repository.readWorkspaceUsageSnapshot(
        '/work/a',
        ...RANGE,
      );

      expect(concurrentWrite).toBeUndefined();
      // The totals hold the existing replay row only.
      expect(before).toEqual([expect.objectContaining({ source: 'replay' })]);
      expect(snapshot.groups).toEqual(before);
      // So the evidence holds that row and nothing written after the totals.
      expect(snapshot.codexThreads).toEqual(
        new Map([
          [
            'profile-a',
            new Map([
              [
                'thread',
                {
                  checkpoint: false,
                  laneWindows: [],
                  replayCounts: new Map([[T, 1]]),
                },
              ],
            ]),
          ],
        ]),
      );
      // The writes did land: the next state has the checkpoint and no billable replay at T.
      const after = await reader.readWorkspaceUsageSnapshot(
        '/work/a',
        ...RANGE,
      );
      expect(after.codexThreads.get('profile-a')?.get('thread')).toEqual({
        checkpoint: true,
        laneWindows: [],
        replayCounts: new Map([[T + 50, 1]]),
      });
      expect(after.groups.map((group) => group.source).sort()).toEqual([
        'live',
        'replay',
      ]);
      expect(
        after.groups.find((group) => group.source === 'replay')?.input_tokens,
      ).toBe(before[0]?.input_tokens);
    } finally {
      writerRaw.close();
      opened.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads multi-slice WAL snapshots in one read-only connection across yields without discarding passes on concurrent writes (S5)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ptah-usage-wal-ro-'));
    const file = join(dir, 'sessions.sqlite');
    const logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    } as unknown as import('@ptah-extension/vscode-core').Logger;
    let activeConnections = 0;
    let openedConnections = 0;
    let groupQueries = 0;
    let maxRangeQueriedMs = 0;
    let onSliceRead: (() => void) | undefined;

    const store = new SessionStoreDatabase(file, logger, (dbFile) => {
      const raw = new DatabaseSync(dbFile);
      openedConnections++;
      activeConnections++;
      const adapted = adaptTestDatabase(raw);
      return {
        open: true,
        inTransaction: false,
        exec: (sql: string) => adapted.exec(sql),
        prepare: (sql: string) => {
          const stmt = adapted.prepare(sql);
          if (!sql.includes('GROUP BY 1, 2, 3, 4, 5, 6')) return stmt;
          return {
            ...stmt,
            all: (...params: unknown[]) => {
              groupQueries++;
              // workspaceTurnsArgs: [scope, from, until, scope, from, until, excluded]
              const from = typeof params[1] === 'number' ? params[1] : 0;
              const until = typeof params[2] === 'number' ? params[2] : 0;
              if (until - from > maxRangeQueriedMs) {
                maxRangeQueriedMs = until - from;
              }
              const rows = stmt.all(...params);
              onSliceRead?.();
              return rows;
            },
          };
        },
        pragma: () => undefined,
        transaction: <F extends (...args: unknown[]) => unknown>(fn: F) => fn,
        close: () => {
          activeConnections--;
          raw.close();
        },
      };
    });

    const writerRaw = new DatabaseSync(file);
    try {
      await store.ready();
      writerRaw.exec('PRAGMA busy_timeout = 5000');
      const writerDb = adaptTestDatabase(writerRaw);
      const writerRepo = new SessionStatsRepository({
        ready: async () => writerDb,
      });
      const reader = new SessionStatsRepository(store, logger);

      // Seed 4 slices across 10 days: [0, 10*T)
      await reader.recordUsage({
        ...contribution,
        workspaceKey: '/work/a',
        occurredAtMs: T,
        eventKey: 'initial-1',
        inputTokens: 100,
      });
      await reader.recordUsage({
        ...contribution,
        workspaceKey: '/work/a',
        occurredAtMs: 5 * T,
        eventKey: 'initial-2',
        inputTokens: 200,
      });

      const multiRange: [number, number] = [0, 10 * T];
      let writeSeq = 0;
      onSliceRead = () => {
        writeSeq++;
        writerDb.exec('BEGIN IMMEDIATE');
        writerRepo.writeEventsInTransaction(writerDb, [
          [
            {
              ...contribution,
              workspaceKey: '/work/a',
              occurredAtMs: 7 * T + writeSeq,
              eventKey: `mid-flight-${writeSeq}`,
              inputTokens: 9_000,
            },
          ],
        ]);
        writerDb.exec('COMMIT');
      };

      const snapshot = await reader.readWorkspaceUsageSnapshot(
        '/work/a',
        ...multiRange,
      );
      onSliceRead = undefined;

      // Expect 4 slices (0-3d, 3-6d, 6-9d, 9-10d) read in ONE pass with 0 discarded passes.
      expect(groupQueries).toBe(4);
      expect(maxRangeQueriedMs).toBeLessThanOrEqual(3 * T);
      expect(openedConnections).toBe(2); // primary + 1 read-only connection
      expect(activeConnections).toBe(1); // read-only connection was closed
      const totalInput = snapshot.groups.reduce(
        (sum, row) => sum + row.input_tokens,
        0,
      );
      expect(totalInput).toBe(300);

      // Next read sees all mid-flight writes.
      const after = await reader.readWorkspaceUsageSnapshot(
        '/work/a',
        ...multiRange,
      );
      expect(after.groups.reduce((sum, row) => sum + row.input_tokens, 0)).toBe(
        300 + writeSeq * 9_000,
      );
      expect(activeConnections).toBe(1);
    } finally {
      writerRaw.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('releases the read-only snapshot connection on abort, slice error, and store dispose (S5)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ptah-usage-ro-release-'));
    const file = join(dir, 'sessions.sqlite');
    const logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    } as unknown as import('@ptah-extension/vscode-core').Logger;
    let activeConnections = 0;
    let sliceIndex = 0;
    let failOnSlice: number | null = null;
    let abortOnSlice: AbortController | null = null;
    let closeStoreOnSlice: SessionStoreDatabase | null = null;

    const store = new SessionStoreDatabase(file, logger, (dbFile) => {
      const raw = new DatabaseSync(dbFile);
      activeConnections++;
      const adapted = adaptTestDatabase(raw);
      return {
        open: true,
        inTransaction: false,
        exec: (sql: string) => adapted.exec(sql),
        prepare: (sql: string) => {
          const stmt = adapted.prepare(sql);
          if (!sql.includes('GROUP BY 1, 2, 3, 4, 5, 6')) return stmt;
          return {
            ...stmt,
            all: (...params: unknown[]) => {
              sliceIndex++;
              if (failOnSlice === sliceIndex) {
                throw new Error('injected slice read failure');
              }
              if (abortOnSlice && sliceIndex === 1) {
                abortOnSlice.abort();
              }
              if (closeStoreOnSlice && sliceIndex === 1) {
                closeStoreOnSlice.close();
              }
              return stmt.all(...params);
            },
          };
        },
        pragma: () => undefined,
        transaction: <F extends (...args: unknown[]) => unknown>(fn: F) => fn,
        close: () => {
          activeConnections--;
          raw.close();
        },
      };
    });

    try {
      const reader = new SessionStatsRepository(store, logger);
      await reader.recordUsage({
        ...contribution,
        workspaceKey: '/work/a',
        occurredAtMs: T,
      });

      // 1. Abort between slices
      sliceIndex = 0;
      abortOnSlice = new AbortController();
      await expect(
        reader.readWorkspaceUsageSnapshot(
          '/work/a',
          0,
          10 * T,
          undefined,
          undefined,
          abortOnSlice.signal,
        ),
      ).rejects.toThrow();
      abortOnSlice = null;
      expect(activeConnections).toBe(1);

      // 2. Error on slice 2
      sliceIndex = 0;
      failOnSlice = 2;
      await expect(
        reader.readWorkspaceUsageSnapshot('/work/a', 0, 10 * T),
      ).rejects.toThrow('injected slice read failure');
      failOnSlice = null;
      expect(activeConnections).toBe(1);

      // 3. Dispose store mid-yield
      sliceIndex = 0;
      closeStoreOnSlice = store;
      await expect(
        reader.readWorkspaceUsageSnapshot('/work/a', 0, 10 * T),
      ).rejects.toThrow();
      closeStoreOnSlice = null;
      expect(activeConnections).toBe(0);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('closes the read-only connection when the caller aborts while it opens', async () => {
    const opened = openTestStore();
    try {
      const controller = new AbortController();
      let isOpen = true;
      const connection = {
        get isOpen() {
          return isOpen;
        },
        exec: jest.fn(),
        prepare: jest.fn(),
        close: jest.fn(() => {
          isOpen = false;
        }),
      };
      const store = Object.assign(Object.create(opened), {
        openReadOnlyConnection: async () => {
          controller.abort();
          return connection;
        },
      }) as typeof opened;
      await expect(
        new SessionStatsRepository(store).readWorkspaceUsageSnapshot(
          '/work/a',
          0,
          10 * T,
          undefined,
          undefined,
          controller.signal,
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(connection.close).toHaveBeenCalledTimes(1);
      expect(connection.exec).not.toHaveBeenCalled();
    } finally {
      opened.close();
    }
  });

  it('reads on the primary connection when the read-only connection cannot open', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ptah-usage-ro-open-'));
    const opened = openTestStore(join(dir, 'sessions.sqlite'));
    try {
      const store = Object.assign(Object.create(opened), {
        openReadOnlyConnection: () =>
          Promise.reject(new Error('unable to open database file')),
      }) as typeof opened;
      const repository = new SessionStatsRepository(store);
      await repository.recordUsage({
        ...contribution,
        workspaceKey: '/work/a',
        occurredAtMs: T,
      });
      const day = 86_400_000;
      const snapshot = await repository.readWorkspaceUsageSnapshot(
        '/work/a',
        T,
        T + 20 * day,
      );
      expect(snapshot.groups).toHaveLength(1);
    } finally {
      opened.raw.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never falls back to a full-range synchronous transaction when a fallback store has concurrent writes between slices (S5)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ptah-usage-fallback-s5-'));
    const file = join(dir, 'sessions.sqlite');
    const opened = openTestStore(file);
    const writerRaw = new DatabaseSync(file);
    try {
      opened.raw.exec('PRAGMA journal_mode = WAL');
      const writer = openTestStoreOn(writerRaw);
      const writerDb = await writer.ready();
      const writerRepository = new SessionStatsRepository(writer);
      const reader = new SessionStatsRepository(opened);
      await reader.recordUsage({
        ...contribution,
        workspaceKey: '/work/a',
        occurredAtMs: T,
      });

      const base = await opened.ready();
      let maxRangeQueriedMs = 0;
      let writeSeq = 0;
      const db: Pick<SqliteDatabase, 'exec' | 'prepare'> = {
        exec: (sql) => base.exec(sql),
        prepare: (sql) => {
          const stmt = base.prepare(sql);
          if (!sql.includes('GROUP BY 1, 2, 3, 4, 5, 6')) return stmt;
          return {
            ...stmt,
            all: (...params: unknown[]) => {
              const from = typeof params[1] === 'number' ? params[1] : 0;
              const until = typeof params[2] === 'number' ? params[2] : 0;
              if (until - from > maxRangeQueriedMs) {
                maxRangeQueriedMs = until - from;
              }
              const rows = stmt.all(...params);
              writeSeq++;
              writerDb.exec('BEGIN IMMEDIATE');
              writerRepository.writeEventsInTransaction(writerDb, [
                [
                  {
                    ...contribution,
                    workspaceKey: '/work/a',
                    occurredAtMs: T + writeSeq,
                    eventKey: `contend-${writeSeq}`,
                  },
                ],
              ]);
              writerDb.exec('COMMIT');
              return rows;
            },
          };
        },
      };
      const contendedRepo = new SessionStatsRepository({
        ready: async () => db,
      });
      await expect(
        contendedRepo.readWorkspaceUsageSnapshot('/work/a', 0, 10 * T),
      ).rejects.toMatchObject({ code: 'USAGE_SNAPSHOT_CONTENTION' });
      expect(maxRangeQueriedMs).toBeLessThanOrEqual(3 * T);
    } finally {
      writerRaw.close();
      opened.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
