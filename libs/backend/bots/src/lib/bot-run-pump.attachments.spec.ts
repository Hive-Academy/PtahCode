import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import {
  MIGRATIONS,
  SqliteBotRepository,
  SqliteBotRunRepository,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import type { BotDefinitionV2, BotScope } from '@ptah-extension/shared';
import type {
  BotHostEvent,
  BotSessionHostPort,
  BotWorkspaceAuthorizationPort,
} from './bot-ports';
import { BotRunConfigResolver } from './bot-run-config';
import { BotRunPump, type BotPumpTarget } from './bot-run-pump';
import { applyDelegationMigration } from './bot-run-schema.test-support';

const ROOT = '/workspace/project';
const scope: BotScope = { kind: 'workspace', workspaceRoot: ROOT };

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
  throw new Error('Unexpected SQLite parameter');
}

function createSqliteStores() {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON');
  for (const version of [84, 105, 108]) {
    const migration = MIGRATIONS.find((entry) => entry.version === version);
    if (!migration?.sql) throw new Error(`Migration ${version} missing`);
    raw.exec(migration.sql);
  }
  const db: SqliteDatabase = {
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
    pragma: (text) => raw.exec(`PRAGMA ${text}`),
    close: () => raw.close(),
    get open() {
      return raw.isOpen;
    },
    get inTransaction() {
      return raw.isTransaction;
    },
    transaction: (fn) => fn,
  };
  applyDelegationMigration(db);
  let nowMs = 10_000;
  let seq = 0;
  const botRepo = new SqliteBotRepository({ db }, { debug: jest.fn() });
  botRepo.configure({ now: () => nowMs });
  const runRepo = new SqliteBotRunRepository({ db }, { debug: jest.fn() });
  runRepo.configure({
    now: () => nowMs,
    newId: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
  });
  return {
    raw,
    botRepo,
    runRepo,
    tick: (ms = 10) => {
      nowMs += ms;
    },
    newId: () => `10000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
  };
}

function makeBot(overrides: Partial<BotDefinitionV2> = {}): BotDefinitionV2 {
  return {
    schemaVersion: 2,
    id: randomUUID(),
    revision: 1,
    name: 'PumpBot',
    description: '',
    instructions: 'Revision 1 instructions',
    scope,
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
    ...overrides,
  };
}

function enqueueOrThrow(
  runRepo: SqliteBotRunRepository,
  input: Parameters<SqliteBotRunRepository['enqueue']>[0],
) {
  const res = runRepo.enqueue(input);
  if (res.status !== 'enqueued') {
    throw new Error(`Expected enqueued, got ${res.status}`);
  }
  return res.run;
}

function createFakeHost() {
  const listeners = new Set<(event: BotHostEvent) => void>();
  const started: Parameters<BotSessionHostPort['start']>[0][] = [];
  const sent: Parameters<BotSessionHostPort['send']>[0][] = [];
  const retired: Array<{
    tabId: string;
    sessionId: string;
    retirementId?: string;
  }> = [];
  const retiredUnbound: string[] = [];
  const interrupted: string[] = [];

  const host: BotSessionHostPort = {
    resolve: jest.fn(async () => ({
      ok: true as const,
      runtime: 'claude-sdk' as const,
      providerId: 'claude-cli',
      model: 'claude-sonnet-4-6',
      hostDeny: ['execute_code'],
    })),
    start: jest.fn(async (input) => {
      started.push(input);
      return { started: true as const, sessionId: `sdk-${input.tabId}` };
    }),
    send: jest.fn(async (input) => {
      sent.push(input);
      return { sent: true as const };
    }),
    retireForRevision: jest.fn(async (tabId, sessionId, retirementId) => {
      retired.push({ tabId, sessionId, retirementId });
    }),
    retireUnboundSession: jest.fn(async (tabId) => {
      retiredUnbound.push(tabId);
      return true;
    }),
    interruptTurn: jest.fn(async (sessionId) => {
      interrupted.push(sessionId);
      return true;
    }),
    end: jest.fn(async () => undefined),
    contextUsage: () => null,
    summarize: async () => ({ ok: true, text: 'summary' }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { host, started, sent, retired, retiredUnbound, interrupted };
}

const IMAGE = { data: 'aGVsbG8=', mediaType: 'image/png' };

function attachmentCount(raw: DatabaseSync, runId: string): number {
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

describe('BotRunPump attachments', () => {
  let stores: ReturnType<typeof createSqliteStores>;

  beforeEach(() => {
    stores = createSqliteStores();
  });

  afterEach(() => {
    stores.raw.close();
  });

  function setup() {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const conv = stores.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: ROOT,
    }).conversation;
    const target: BotPumpTarget = {
      conversationId: conv.id,
      botId: bot.id,
      workspaceRoot: ROOT,
    };
    const fake = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, fake.host),
      sessionHost: fake.host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });
    const enqueue = (prompt: string, withAttachments = true) =>
      enqueueOrThrow(stores.runRepo, {
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        channel: 'tab',
        prompt,
        ...(withAttachments
          ? { attachments: { files: [`/w/${prompt}.ts`], images: [IMAGE] } }
          : {}),
      });
    return { bot, conv, target, pump, enqueue, ...fake };
  }

  it('passes the attachments to host.start and deletes them once it accepted', async () => {
    const { target, pump, enqueue, started } = setup();
    const run = enqueue('first');
    await pump.dispatchNext(target);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      runId: run.id,
      files: ['/w/first.ts'],
      images: [IMAGE],
    });
    expect(attachmentCount(stores.raw, run.id)).toBe(0);
  });

  it('passes the attachments to host.send on a bound session and omits empty lists', async () => {
    const { target, pump, enqueue, started, sent } = setup();
    const first = enqueue('first', false);
    await pump.dispatchNext(target);
    // A run without attachments carries no empty lists to the host.
    expect(started[0]).not.toHaveProperty('files');
    expect(started[0]).not.toHaveProperty('images');
    stores.runRepo.settleRun({ runId: first.id, state: 'completed' });
    const second = enqueue('second');
    await pump.dispatchNext(target);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      runId: second.id,
      files: ['/w/second.ts'],
      images: [IMAGE],
    });
    expect(attachmentCount(stores.raw, second.id)).toBe(0);
  });

  it('keeps the run id and its attachments when a queued run is promoted to steer', async () => {
    const { target, pump, enqueue, sent, interrupted } = setup();
    const active = enqueue('active', false);
    await pump.dispatchNext(target);
    const queued = enqueue('queued');
    expect(attachmentCount(stores.raw, queued.id)).toBe(2);

    const promoted = await pump.promoteToSteer({ target, runId: queued.id });
    expect(promoted).toBe(true);
    expect(interrupted).toHaveLength(1);
    expect(
      stores.runRepo.findRun(target.conversationId, active.id)?.state,
    ).toBe('steered');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      runId: queued.id,
      files: ['/w/queued.ts'],
      images: [IMAGE],
    });
    expect(attachmentCount(stores.raw, queued.id)).toBe(0);
  });

  it('deletes the attachments when the host refuses the start', async () => {
    const { target, pump, enqueue, host } = setup();
    (host.start as jest.Mock).mockResolvedValueOnce({
      started: false,
      code: 'PROVIDER_SESSION_RUNTIME_FAILED',
      reason: 'refused',
      confirmedNotDelivered: true,
    });
    const run = enqueue('refused');
    await pump.dispatchNext(target);
    expect(
      stores.runRepo.findRun(target.conversationId, run.id)?.state,
    ).not.toBe('queued');
    expect(attachmentCount(stores.raw, run.id)).toBe(0);
  });
});
