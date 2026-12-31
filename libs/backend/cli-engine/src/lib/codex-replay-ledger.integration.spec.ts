/**
 * Ledger totals after a Codex rollout is replaced between two imports. The real collector reads a
 * real file and the real cursor repository commits its events to a temporary database.
 */
import 'reflect-metadata';
import { appendFile, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexRolloutUsageCollector } from '@ptah-extension/cli-agent-runtime';
import {
  SessionStatsRepository,
  SessionStoreDatabase,
  SqliteUsageCursorRepository,
} from '@ptah-extension/persistence-sqlite';
import { CliFileSystemProvider } from '@ptah-extension/platform-cli';
import { createMockLogger } from '@ptah-extension/shared/testing';

const thread = '11111111-1111-4111-8111-111111111111';
const meta = JSON.stringify({ type: 'session_meta', payload: { id: thread } });
const context = JSON.stringify({
  type: 'turn_context',
  payload: { model: 'gpt-5' },
});
const count = (input: number): string =>
  JSON.stringify({
    type: 'event_msg',
    timestamp: '2026-01-01T00:00:00Z',
    payload: {
      type: 'token_count',
      info: { total_token_usage: { input_tokens: input, output_tokens: 0 } },
    },
  });
const text = (lines: string[]): string => `${lines.join('\n')}\n`;

describe('Codex replay ledger totals', () => {
  let root: string;
  let file: string;
  let database: SessionStoreDatabase;
  let cursors: SqliteUsageCursorRepository;
  let collector: CodexRolloutUsageCollector;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'codex-replay-ledger-'));
    file = join(root, `rollout-2026-01-01T00-00-00-${thread}.jsonl`);
    const logger = createMockLogger();
    database = new SessionStoreDatabase(join(root, 'sessions.sqlite'), logger);
    cursors = new SqliteUsageCursorRepository(
      database,
      new SessionStatsRepository(database, logger),
    );
    collector = new CodexRolloutUsageCollector(new CliFileSystemProvider());
  });

  afterEach(async () => {
    database.close();
    await rm(root, { recursive: true, force: true });
  });

  /** One import and its commit, as the reconciliation service does it. */
  async function importOnce(): Promise<boolean> {
    const cursor = await cursors.load(collector.sourceId, file);
    const chunk = await collector.collect(file, cursor, 256 * 1024);
    await cursors.commit(chunk.next, chunk.events);
    return chunk.incomplete ?? false;
  }

  async function replace(lines: string[]): Promise<void> {
    const next = join(root, 'next.jsonl');
    await writeFile(next, text(lines));
    await rename(next, file);
  }

  async function billedInputs(): Promise<unknown[]> {
    const db = await database.ready();
    return db
      .prepare(
        `SELECT input_tokens AS input FROM session_usage_turns
         WHERE billable = 1 ORDER BY revision`,
      )
      .all()
      .map((row) => (row as { input: number }).input);
  }

  it('does not count moved history again', async () => {
    await writeFile(file, text([meta, context, count(10)]));
    expect(await importOnce()).toBe(false);
    expect(await billedInputs()).toEqual([10]);

    const unrelated = JSON.stringify({ type: 'response_item', payload: {} });
    await replace([meta, context, unrelated, count(10), count(20)]);
    expect(await importOnce()).toBe(true);
    // The request behind the new total is reported as not imported, never as 10 + 10 + 10.
    expect(await billedInputs()).toEqual([10]);

    await appendFile(file, text([count(27)]));
    expect(await importOnce()).toBe(false);
    expect(await billedInputs()).toEqual([10, 7]);
  });

  it('writes no row from rewritten history and bills later requests in full', async () => {
    await writeFile(file, text([meta, context, count(100)]));
    await importOnce();
    await replace([meta, context, count(500), count(510)]);
    expect(await importOnce()).toBe(true);
    expect(await billedInputs()).toEqual([100]);

    await appendFile(file, text([count(530)]));
    expect(await importOnce()).toBe(false);
    expect(await billedInputs()).toEqual([100, 20]);
  });
});
