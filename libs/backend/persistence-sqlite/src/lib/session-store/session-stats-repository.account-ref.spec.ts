import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { SqliteMigrationRunner } from '../migration-runner';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { SessionStatsRepository, type SessionUsageContribution } from './session-stats-repository';
import { SESSION_STORE_MIGRATIONS } from './session-store-migrations';

const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
const namedAccount = 'profile-a';
const scopedAmbient = 'ambient:' + 'a'.repeat(64);
const contribution: SessionUsageContribution = {
  sessionId: 'session-a',
  producer: 'sdk',
  runId: 'run-a',
  turnId: 'turn-a',
  eventKey: 'event-a',
  modelId: 'model-a',
  providerId: 'anthropic',
  occurredAtMs: 100,
  inputTokens: 20,
  outputTokens: 10,
  cacheReadTokens: 3,
  cacheWriteTokens: 2,
  knownCostMicroUsd: null,
  costAuthority: 'unpriced',
  source: 'live',
  pricingVersion: null,
  revision: 1,
};

describe('SessionStatsRepository account references', () => {
  let raw: DatabaseSync;
  let db: SqliteDatabase;
  let repository: SessionStatsRepository;

  function accountRows() {
    return raw.prepare(`SELECT session_id, producer, event_key, account_ref
      FROM session_usage_turn_accounts ORDER BY session_id, producer, event_key`).all();
  }

  function modelRows() {
    return raw.prepare(`SELECT model_id, revision, input_tokens
      FROM session_usage_turns ORDER BY model_id`).all();
  }

  beforeEach(async () => {
    raw = new DatabaseSync(':memory:');
    db = raw as unknown as SqliteDatabase;
    await new SqliteMigrationRunner(db, logger).applyAll(SESSION_STORE_MIGRATIONS, { vecExtensionLoaded: false });
    repository = new SessionStatsRepository({ ready: async () => db });
  });

  afterEach(() => raw.close());

  it('stores named and scoped ambient references by the complete event key', async () => {
    await repository.recordUsage({ ...contribution, accountRef: namedAccount });
    await repository.recordUsage({ ...contribution, eventKey: 'event-b', accountRef: scopedAmbient });
    await repository.recordUsage({ ...contribution, sessionId: 'session-b', producer: 'cli-lane', accountRef: 'profile-b' });

    expect(accountRows()).toEqual([
      { session_id: 'session-a', producer: 'sdk', event_key: 'event-a', account_ref: namedAccount },
      { session_id: 'session-a', producer: 'sdk', event_key: 'event-b', account_ref: scopedAmbient },
      { session_id: 'session-b', producer: 'cli-lane', event_key: 'event-a', account_ref: 'profile-b' },
    ]);
  });

  it.each([
    ['explicit ambient', { accountRef: 'ambient' }],
    ['omitted reference', {}],
  ])('stores no account row for %s and never adds one on a later revision', async (_label, account) => {
    await repository.recordUsage({ ...contribution, ...account });
    expect(accountRows()).toEqual([]);

    await repository.recordUsage({ ...contribution, accountRef: namedAccount, revision: 2, inputTokens: 25 });
    expect(modelRows()).toEqual([{ model_id: 'model-a', revision: 2, input_tokens: 25 }]);
    expect(accountRows()).toEqual([]);
  });

  it.each([
    ['both models carry the same reference', { accountRef: namedAccount }],
    ['only the later model carries a reference', {}],
  ])('stores one account row when %s', async (_label, firstAccount) => {
    await repository.recordEvent([
      { ...contribution, ...firstAccount },
      { ...contribution, modelId: 'model-b', accountRef: namedAccount },
    ]);
    expect(modelRows()).toHaveLength(2);
    expect(accountRows()).toEqual([
      { session_id: 'session-a', producer: 'sdk', event_key: 'event-a', account_ref: namedAccount },
    ]);
  });

  it('rejects differing explicit references within a multi-model event', async () => {
    await expect(repository.recordEvent([
      { ...contribution, accountRef: namedAccount },
      { ...contribution, modelId: 'model-b', accountRef: scopedAmbient },
    ])).rejects.toThrow('Usage event rows must share one account reference');
    expect(modelRows()).toEqual([]);
    expect(accountRows()).toEqual([]);
  });

  it('keeps the first account through duplicate, stale and accepted revisions', async () => {
    await repository.recordUsage({ ...contribution, accountRef: namedAccount, revision: 2 });
    const originalAccount = accountRows();
    expect(originalAccount).toEqual([
      { session_id: 'session-a', producer: 'sdk', event_key: 'event-a', account_ref: namedAccount },
    ]);

    await repository.recordUsage({ ...contribution, accountRef: scopedAmbient, revision: 2, inputTokens: 21 });
    await repository.recordUsage({ ...contribution, accountRef: scopedAmbient, revision: 1, inputTokens: 22 });
    expect(modelRows()).toEqual([{ model_id: 'model-a', revision: 2, input_tokens: 20 }]);
    expect(accountRows()).toEqual(originalAccount);

    await repository.recordUsage({ ...contribution, accountRef: scopedAmbient, revision: 3, inputTokens: 23 });
    expect(modelRows()).toEqual([{ model_id: 'model-a', revision: 3, input_tokens: 23 }]);
    expect(accountRows()).toEqual(originalAccount);

    await repository.recordUsage({ ...contribution, accountRef: 'ambient', revision: 4, inputTokens: 24 });
    expect(modelRows()).toEqual([{ model_id: 'model-a', revision: 4, input_tokens: 24 }]);
    expect(accountRows()).toEqual(originalAccount);

    await repository.recordUsage({ ...contribution, revision: 5, inputTokens: 25 });
    expect(modelRows()).toEqual([{ model_id: 'model-a', revision: 5, input_tokens: 25 }]);
    expect(accountRows()).toEqual(originalAccount);
  });

  it.each([0, 129])('rejects an account reference of length %i', async (length) => {
    await expect(repository.recordUsage({ ...contribution, accountRef: 'a'.repeat(length) })).rejects.toThrow();
    expect(modelRows()).toEqual([]);
    expect(accountRows()).toEqual([]);
  });

  it.each([1, 128])('persists an account reference of length %i', async (length) => {
    const accountRef = 'a'.repeat(length);
    await repository.recordUsage({ ...contribution, accountRef });
    expect(accountRows()).toEqual([
      { session_id: 'session-a', producer: 'sdk', event_key: 'event-a', account_ref: accountRef },
    ]);
  });

  it('rolls back the first event account and models when a later event fails in the same transaction', () => {
    raw.exec(`CREATE TRIGGER reject_second_event BEFORE INSERT ON session_usage_turns
      WHEN NEW.event_key = 'event-b' BEGIN
        SELECT RAISE(ABORT, 'second event failed');
      END`);
    db.exec('BEGIN IMMEDIATE');
    try {
      expect(() => repository.writeEventsInTransaction(db, [
        [
          { ...contribution, accountRef: namedAccount },
          { ...contribution, modelId: 'model-b', accountRef: namedAccount },
        ],
        [{ ...contribution, eventKey: 'event-b', accountRef: scopedAmbient }],
      ])).toThrow('second event failed');
      expect(modelRows()).toHaveLength(2);
      expect(accountRows()).toHaveLength(1);
    } finally {
      repository.rollbackTransaction(db);
    }
    expect(modelRows()).toEqual([]);
    expect(accountRows()).toEqual([]);
  });

  it('finds persisted legacy ambient, scoped ambient, and named Codex turns through the corresponding call signatures', async () => {
    const workspace = '/work/a';
    const codexTurn = {
      ...contribution,
      producer: 'codex-checkpoint',
      providerId: 'openai-codex',
      modelId: 'gpt-5',
      workspaceKey: workspace,
    };
    await repository.recordUsage({ ...codexTurn, runId: 'ambient-thread' });
    await repository.recordUsage({
      ...codexTurn, eventKey: 'event-b', runId: 'named-thread', accountRef: namedAccount,
    });
    await repository.recordUsage({
      ...codexTurn, eventKey: 'event-c', runId: 'scoped-ambient-thread', accountRef: scopedAmbient,
    });

    expect(await repository.hasWorkspaceCodexRun(workspace, 'ambient-thread', 0, 200)).toBe(true);
    expect(await repository.hasWorkspaceCodexRun(workspace, 'named-thread', 0, 200)).toBe(false);
    expect(await repository.hasWorkspaceCodexRun(workspace, 'named-thread', namedAccount, 0, 200)).toBe(true);
    expect(await repository.hasWorkspaceCodexRun(workspace, 'named-thread', scopedAmbient, 0, 200)).toBe(false);
    expect(await repository.hasWorkspaceCodexRun(workspace, 'ambient-thread', namedAccount, 0, 200)).toBe(false);
    expect(await repository.hasWorkspaceCodexRun(workspace, 'scoped-ambient-thread', scopedAmbient, 0, 200)).toBe(true);
    expect(await repository.hasWorkspaceCodexRun(workspace, 'scoped-ambient-thread', 0, 200)).toBe(false);
  });
});
