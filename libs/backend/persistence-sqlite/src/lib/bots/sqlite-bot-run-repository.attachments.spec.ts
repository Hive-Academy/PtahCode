import 'reflect-metadata';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CHAT_TURN_ATTACHMENT_LIMITS,
  type BotDefinitionV2,
  type BotResolvedConfig,
} from '@ptah-extension/shared';
import { createMockLogger } from '../testing/mock-logger';
import { MIGRATIONS } from '../migrations';
import { run as run0110 } from '../migrations/0110_bot_delegation_conversations';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { SqliteBotRepository } from './sqlite-bot-repository';
import {
  BotRunRepositoryError,
  type ClaimNextBotRunResult,
  type EnqueueBotRunInput,
  type StoredBotRun,
} from './bot-run-repository';
import { SqliteBotRunRepository } from './sqlite-bot-run-repository';

const ROOT = '/workspace';
const IMAGE = { data: 'aGVsbG8=', mediaType: 'image/png' };

function sqlValue(input: unknown): SQLInputValue {
  if (
    input === null ||
    typeof input === 'string' ||
    typeof input === 'number' ||
    typeof input === 'bigint' ||
    input instanceof Uint8Array
  ) {
    return input;
  }
  throw new Error('Unexpected SQL parameter');
}

function wrapDb(raw: DatabaseSync): SqliteDatabase {
  return {
    exec: (text) => raw.exec(text),
    prepare: (text) => {
      const stmt = raw.prepare(text);
      return {
        run: (...params: unknown[]) => {
          const result = stmt.run(...params.map(sqlValue));
          return {
            changes: Number(result.changes),
            lastInsertRowid: result.lastInsertRowid,
          };
        },
        get: (...params: unknown[]) => stmt.get(...params.map(sqlValue)),
        all: (...params: unknown[]) => stmt.all(...params.map(sqlValue)),
        iterate: function* (...params: unknown[]) {
          yield* stmt.iterate(...params.map(sqlValue));
        },
      };
    },
    pragma: (pragma) => raw.exec(`PRAGMA ${pragma}`),
    close: () => raw.close(),
    get open() {
      return raw.isOpen;
    },
    get inTransaction() {
      return raw.isTransaction;
    },
    transaction: (fn) => fn,
  };
}

function openStore(path: string, migrate: boolean) {
  const raw = new DatabaseSync(path);
  raw.exec('PRAGMA foreign_keys = ON;');
  if (migrate) {
    for (const version of [84, 105, 108]) {
      const migration = MIGRATIONS.find((m) => m.version === version);
      if (!migration?.sql) throw new Error(`Migration ${version} missing`);
      raw.exec(migration.sql);
    }
    raw.exec(
      'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
    );
    run0110(wrapDb(raw));
  }
  const db = wrapDb(raw);
  const logger = createMockLogger();
  const botRepo = new SqliteBotRepository({ db }, logger);
  botRepo.configure({ now: () => 1000 });
  const runRepo = new SqliteBotRunRepository({ db }, logger);
  runRepo.configure({ now: () => 1000 });
  return { raw, botRepo, runRepo };
}

function makeBot(): BotDefinitionV2 {
  return {
    schemaVersion: 2,
    id: randomUUID(),
    revision: 1,
    name: 'Bot',
    description: '',
    instructions: 'Help carefully',
    scope: { kind: 'workspace', workspaceRoot: ROOT },
    runtime: { kind: 'default' },
    memoryScope: { kind: 'private' },
    skills: [],
    toolRequirements: { allow: [], deny: [] },
    triggers: [],
    approvalRules: { mode: 'ask' },
    enabled: true,
    createdAt: 1000,
    updatedAt: 1000,
    archivedAt: null,
    origin: { kind: 'manual' },
  };
}

const config: BotResolvedConfig = {
  schemaVersion: 1,
  runtime: 'claude-sdk',
  providerId: 'anthropic',
  model: 'claude-sonnet-4-5',
  skills: [],
  memoryScope: { kind: 'private' },
  policy: {
    mode: 'ask',
    initialLevel: 'ask',
    allow: [],
    deny: [],
    hostDeny: [],
  },
};

function attachmentRows(raw: DatabaseSync, runId: string): number {
  return Number(
    (
      raw
        .prepare(
          'SELECT COUNT(*) AS n FROM bot_run_attachments WHERE run_id = ?',
        )
        .get(runId) as { n: number }
    ).n,
  );
}

function runRows(raw: DatabaseSync): number {
  return Number(
    (raw.prepare('SELECT COUNT(*) AS n FROM bot_runs').get() as { n: number })
      .n,
  );
}

describe('SqliteBotRunRepository attachments and channel', () => {
  let dir: string;
  let store: ReturnType<typeof openStore>;
  let bot: BotDefinitionV2;
  let conversationId: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bot-run-attachments-'));
    store = openStore(join(dir, 'db.sqlite'), true);
    bot = makeBot();
    store.botRepo.save(bot, null);
    conversationId = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: ROOT,
    }).conversation.id;
  });

  afterEach(() => {
    if (store.raw.isOpen) store.raw.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function enqueue(overrides: Partial<EnqueueBotRunInput> = {}): StoredBotRun {
    const result = store.runRepo.enqueue({
      conversationId,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'hello',
      channel: 'tab',
      attachments: {
        files: ['/workspace/a.ts', '/workspace/b.ts'],
        images: [IMAGE],
      },
      ...overrides,
    });
    if (result.status !== 'enqueued') throw new Error(result.status);
    return result.run;
  }

  function claim(): Extract<ClaimNextBotRunResult, { status: 'claimed' }> {
    const result = store.runRepo.claimNext({
      conversationId,
      expectedRevision: 1,
      botRevision: 1,
      botName: 'Bot',
      config,
      hostPid: 4242,
      hostStartedAt: 1,
      initialTabId: randomUUID(),
    });
    if (result.status !== 'claimed') throw new Error(result.status);
    return result;
  }

  it('records the channel and returns it in run history; old rows read null', () => {
    const run = enqueue({ channel: 'voice' });
    expect(run.channel).toBe('voice');
    const legacy = enqueue({ channel: undefined, attachments: undefined });
    expect(legacy.channel).toBeNull();
    const listed = store.runRepo.listRuns({ conversationId }).runs;
    expect(listed.map((r) => r.channel).sort()).toEqual([null, 'voice'].sort());
  });

  it('writes the run and its attachments in one transaction', () => {
    const tooMany = Array(CHAT_TURN_ATTACHMENT_LIMITS.maxImages + 1).fill(
      IMAGE,
    );
    expect(() => enqueue({ attachments: { images: tooMany } })).toThrow(
      BotRunRepositoryError,
    );
    expect(runRows(store.raw)).toBe(0);

    // A row the table refuses rolls the run back too.
    store.raw.exec(
      "CREATE TRIGGER test_refuse_image BEFORE INSERT ON bot_run_attachments WHEN NEW.kind = 'image' BEGIN SELECT RAISE(ABORT, 'refused'); END;",
    );
    expect(() => enqueue()).toThrow();
    expect(runRows(store.raw)).toBe(0);
    expect(
      Number(
        (
          store.raw
            .prepare('SELECT COUNT(*) AS n FROM bot_run_attachments')
            .get() as { n: number }
        ).n,
      ),
    ).toBe(0);
  });

  it('does not add attachments again for a repeated client message id', () => {
    const clientMessageId = randomUUID();
    const first = enqueue({ clientMessageId });
    const again = store.runRepo.enqueue({
      conversationId,
      clientMessageId,
      source: 'ui',
      prompt: 'hello',
      attachments: { files: ['/workspace/c.ts'] },
    });
    expect(again).toMatchObject({ status: 'enqueued', created: false });
    expect(attachmentRows(store.raw, first.id)).toBe(3);
  });

  it('keeps queued attachments across a restart and hands them over on claim', () => {
    const run = enqueue();
    store.raw.close();
    store = openStore(join(dir, 'db.sqlite'), false);

    const claimed = claim();
    expect(claimed.run.id).toBe(run.id);
    expect(claimed.attachments).toEqual({
      files: ['/workspace/a.ts', '/workspace/b.ts'],
      images: [IMAGE],
    });
    // Still held while the run is starting.
    expect(attachmentRows(store.raw, run.id)).toBe(3);

    store.runRepo.markRunning(run.id);
    expect(attachmentRows(store.raw, run.id)).toBe(0);
  });

  it('claims a run without attachments as empty lists', () => {
    enqueue({ attachments: undefined });
    expect(claim().attachments).toEqual({ files: [], images: [] });
  });

  it('removes the attachments when a claimed run ends without acceptance', () => {
    const run = enqueue();
    claim();
    store.runRepo.settleRun({
      runId: run.id,
      state: 'stopped',
      clearStartedAt: true,
    });
    expect(attachmentRows(store.raw, run.id)).toBe(0);
  });

  it('removes the attachments on withdraw, stop and a failed queued run', () => {
    const withdrawn = enqueue();
    expect(
      store.runRepo.withdrawQueuedRun(conversationId, withdrawn.id).withdrawn,
    ).toBe(true);
    expect(attachmentRows(store.raw, withdrawn.id)).toBe(0);

    const failed = enqueue();
    store.runRepo.failQueuedRun(failed.id, 'BOT_DISABLED');
    expect(attachmentRows(store.raw, failed.id)).toBe(0);

    const stopped = enqueue();
    store.runRepo.cancelQueued(conversationId);
    expect(attachmentRows(store.raw, stopped.id)).toBe(0);
  });

  it('keeps the same run id and its attachments through promote-to-steer', () => {
    const active = enqueue({ attachments: undefined });
    claim();
    store.runRepo.markRunning(active.id);
    const queued = enqueue();

    const reserved = store.runRepo.reserveQueuedSteer({
      conversationId,
      runId: queued.id,
      targetRunId: active.id,
    });
    expect(reserved.reserved).toBe(true);
    expect(reserved.run?.id).toBe(queued.id);
    expect(attachmentRows(store.raw, queued.id)).toBe(3);

    store.runRepo.confirmSteer({
      targetRunId: active.id,
      steerRunId: queued.id,
    });
    expect(attachmentRows(store.raw, queued.id)).toBe(3);
    const claimed = claim();
    expect(claimed.run.id).toBe(queued.id);
    expect(claimed.attachments.files).toHaveLength(2);
  });

  it('deletes attachments before the runs on purge', () => {
    const run = enqueue();
    const purged = store.runRepo.purgeInTransaction(bot.id);
    expect(purged.runsRemoved).toBe(1);
    expect(attachmentRows(store.raw, run.id)).toBe(0);
  });
});
