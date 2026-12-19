import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { FIRST_CALL_FIELDS, type FirstCallMetrics } from '@ptah-extension/platform-core';
import { SqliteMigrationRunner } from '../migration-runner';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { SESSION_STORE_MIGRATIONS } from './session-store-migrations';
import { SessionStatsRepository } from './session-stats-repository';
import { SqliteSessionUsageSink } from './sqlite-session-usage-sink';

it('binds only integers or null and silently drops invalid samples and closed database writes', async () => {
  const raw = new DatabaseSync(':memory:');
  const db = raw as unknown as SqliteDatabase;
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  await new SqliteMigrationRunner(db, logger).applyAll(SESSION_STORE_MIGRATIONS, { vecExtensionLoaded: false });
  jest.clearAllMocks();
  const repository = new SessionStatsRepository({ ready: async () => db }, logger);
  const sink = new SqliteSessionUsageSink(repository, logger);
  const sample = Object.fromEntries(FIRST_CALL_FIELDS.map((key, i) => [key, i || null])) as FirstCallMetrics;
  const prepare = jest.spyOn(db, 'prepare');
  await sink.recordFirstCall({ ...sample, input_tokens: 'secret' } as unknown as FirstCallMetrics);
  const extra = { ...sample, secret: 'path' };
  await sink.recordFirstCall(extra);
  expect(prepare).not.toHaveBeenCalled();
  await sink.recordFirstCall(sample);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(prepare.mock.calls[0][0]).toContain(FIRST_CALL_FIELDS.join(', '));
  expect(raw.prepare('SELECT * FROM session_first_call_metrics').all()).toEqual([{ id: 1, ...sample }]);
  expect(raw.prepare('SELECT typeof(input_tokens) AS kind FROM session_first_call_metrics').get()).toEqual({ kind: 'integer' });
  expect(raw.prepare('SELECT * FROM session_usage_turns').all()).toEqual([]);
  raw.close();
  await sink.recordFirstCall(sample);
  // Flush still runs unrelated ledger maintenance. Isolate that from the closed handle.
  jest.spyOn(repository, 'reconcileFinalizations').mockResolvedValue(0);
  await sink.flush();
  for (const spy of Object.values(logger)) expect(spy).not.toHaveBeenCalled();
});
