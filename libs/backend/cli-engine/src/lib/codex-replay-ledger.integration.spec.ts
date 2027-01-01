/**
 * Ledger totals after a Codex rollout is replaced between two imports. The real collector reads a
 * real file and the real cursor repository commits its events to a temporary database.
 */
import 'reflect-metadata';
import {
  appendFile,
  mkdtemp,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexRolloutUsageCollector } from '@ptah-extension/cli-agent-runtime';
import {
  SessionStatsRepository,
  SessionStoreDatabase,
  SqliteUsageCursorRepository,
} from '@ptah-extension/persistence-sqlite';
import { CliFileSystemProvider } from '@ptah-extension/platform-cli';
import { UNATTRIBUTED_MODEL_ID } from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';

const thread = '11111111-1111-4111-8111-111111111111';
const meta = JSON.stringify({ type: 'session_meta', payload: { id: thread } });
const context = JSON.stringify({
  type: 'turn_context',
  payload: { model: 'gpt-5' },
});
const count = (input: number, extra: object = {}): string =>
  JSON.stringify({
    type: 'event_msg',
    timestamp: '2026-01-01T00:00:00Z',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: { input_tokens: input, output_tokens: 0, ...extra },
      },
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
  async function importOnce(): Promise<void> {
    const cursor = await cursors.load(collector.sourceId, file);
    const chunk = await collector.collect(file, cursor, 256 * 1024);
    await cursors.commit(chunk.next, chunk.events);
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

  /** A new collector remembers nothing, as after a restart. */
  function restart(): void {
    collector = new CodexRolloutUsageCollector(new CliFileSystemProvider());
  }

  async function billedModels(): Promise<unknown[]> {
    const db = await database.ready();
    return db
      .prepare(
        `SELECT model_id AS model FROM session_usage_turns
         WHERE billable = 1 ORDER BY revision`,
      )
      .all()
      .map((row) => (row as { model: string }).model);
  }

  const unrelated = JSON.stringify({ type: 'response_item', payload: {} });

  it('does not count moved history again', async () => {
    await writeFile(file, text([meta, context, unrelated, count(10)]));
    await importOnce();
    // The same bytes up to the cursor in another order, so the count has another offset.
    await replace([meta, context, count(10), unrelated, count(20)]);
    await importOnce();
    expect(await billedInputs()).toEqual([10, 10]);
  });

  it('does not count a moved record again when the cursor cuts it', async () => {
    await writeFile(file, text([meta, context, count(10)]));
    await importOnce();
    await replace([meta, context, unrelated, count(10)]);
    await importOnce();
    expect(await billedInputs()).toEqual([10]);

    await appendFile(file, text([count(20)]));
    await importOnce();
    expect(await billedInputs()).toEqual([10, 10]);
  });

  it('bills only the growth after rewritten history of equal length', async () => {
    await writeFile(file, text([meta, context, count(100)]));
    await importOnce();
    await replace([meta, context, count(500), count(510)]);
    await importOnce();
    expect(await billedInputs()).toEqual([100, 10]);
  });

  it.each([false, true])(
    'bills 20 after a swap of records before the cursor (restarted: %p)',
    async (restarted) => {
      await writeFile(file, text([meta, unrelated, count(10)]));
      await importOnce();
      if (restarted) restart();
      await writeFile(file, text([meta, count(10), unrelated, count(20)]));
      await importOnce();
      expect(await billedInputs()).toEqual([10, 10]);
    },
  );

  it.each([false, true])(
    'bills the growth over a count that was rewritten far before the cursor (restarted: %p)',
    async (restarted) => {
      const long = JSON.stringify({
        type: 'response_item',
        payload: { text: 'x'.repeat(8192) },
      });
      await writeFile(file, text([meta, context, count(500), long]));
      const { ino } = await stat(file);
      await importOnce();
      if (restarted) restart();
      await writeFile(file, text([meta, context, count(100), long]));
      await appendFile(file, text([count(110)]));
      expect((await stat(file)).ino).toBe(ino);
      await importOnce();
      expect(await billedInputs()).toEqual([500, 10]);
    },
  );

  it.each([false, true])(
    'saves a count at once when its model is beyond the search bound (restarted: %p)',
    async (restarted) => {
      const long = JSON.stringify({
        type: 'response_item',
        payload: { text: 'x'.repeat(300_000) },
      });
      const history = [meta, context, ...Array<string>(5).fill(long)];
      await writeFile(file, text([...history, count(10)]));
      // The budget of one call is smaller than this history.
      for (let call = 0; call < 10; call++) await importOnce();
      if (restarted) restart();
      await appendFile(file, text([count(20)]));
      await importOnce();
      expect(await billedInputs()).toEqual([10, 10]);
      expect(await billedModels()).toEqual([
        'gpt-5',
        restarted ? UNATTRIBUTED_MODEL_ID : 'gpt-5',
      ]);
    },
  );

  it('commits a count whose model is not a string', async () => {
    const numeric = JSON.parse(count(20));
    numeric.payload.model = 5;
    await writeFile(
      file,
      text([meta, context, count(10), JSON.stringify(numeric)]),
    );
    await importOnce();
    expect(await billedInputs()).toEqual([10, 10]);
    expect(await billedModels()).toEqual(['gpt-5', 'gpt-5']);
  });

  it.each([[null], [0.5]])(
    'commits a count whose cache writes are %p',
    async (writes) => {
      const extra = { output_tokens: 2, cache_write_input_tokens: writes };
      await writeFile(file, text([meta, context, count(10, extra)]));
      await importOnce();
      const db = await database.ready();
      expect(
        db
          .prepare(
            `SELECT input_tokens AS input, output_tokens AS output,
               cache_write_tokens AS writes FROM session_usage_turns`,
          )
          .all()
          .map((row) => ({ ...(row as object) })),
      ).toEqual([{ input: 10, output: 2, writes: 0 }]);
    },
  );
});
