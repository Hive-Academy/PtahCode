import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import {
  MIGRATIONS,
  SqliteBotRepository,
  SqliteBotRunRepository,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import {
  type BotConversation,
  type BotDefinitionV2,
  type BotRolloverPrompt,
  type BotScope,
} from '@ptah-extension/shared';
import {
  BotConversationService,
  type BotConversationDependencies,
} from './bot-conversation.service';
import type {
  BotHostEvent,
  BotSessionHostPort,
  BotWorkspaceAuthorizationPort,
} from './bot-ports';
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

function openSqlite(dbPath = ':memory:', initialize = true) {
  const raw = new DatabaseSync(dbPath);
  raw.exec('PRAGMA foreign_keys = ON');
  if (initialize) {
    for (const version of [84, 105, 108]) {
      const migration = MIGRATIONS.find((entry) => entry.version === version);
      if (!migration?.sql) throw new Error(`Migration ${version} missing`);
      raw.exec(migration.sql);
    }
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
  if (initialize) applyDelegationMigration(db);
  let now = 10_000;
  let seq = 0;
  const botRepo = new SqliteBotRepository({ db }, { debug: jest.fn() });
  botRepo.configure({ now: () => now });
  const runRepo = new SqliteBotRunRepository({ db }, { debug: jest.fn() });
  runRepo.configure({
    now: () => now,
    newId: () => `30000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
  });
  return {
    raw,
    botRepo,
    runRepo,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
    newId: () => `40000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
  };
}

function makeBot(overrides: Partial<BotDefinitionV2> = {}): BotDefinitionV2 {
  return {
    schemaVersion: 2,
    id: randomUUID(),
    revision: 1,
    name: 'Assistant',
    description: '',
    instructions: 'Follow instructions.',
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

function createFakeHost(
  options: {
    usage?: BotRolloverPrompt | null;
    turnActive?: boolean;
    processAlive?: (
      pid: number,
      startedAt: number | null,
    ) => Promise<boolean> | boolean;
    rolloverOwnerAlive?: (conversationId: string, token: string) => boolean;
  } = {},
) {
  const listeners = new Set<(event: BotHostEvent) => void>();
  const started: Parameters<BotSessionHostPort['start']>[0][] = [];
  const sent: Parameters<BotSessionHostPort['send']>[0][] = [];
  const ended: string[] = [];
  let turnActive = options.turnActive ?? true;
  let usage: BotRolloverPrompt | null = options.usage ?? null;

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
      const sessionId = `sdk-${input.tabId}`;
      if (input.isRolloverKickoff) {
        emit({ type: 'session-bound', tabId: input.tabId, sessionId });
        emit({
          type: 'turn-settled',
          tabId: input.tabId,
          sessionId,
          outcome: 'completed',
        });
      }
      return { started: true as const, sessionId };
    }),
    send: jest.fn(async (input) => {
      sent.push(input);
      return { sent: true as const };
    }),
    retireForRevision: jest.fn(async () => undefined),
    retireUnboundSession: jest.fn(async () => true),
    interruptTurn: jest.fn(async () => true),
    end: jest.fn(async (sessionId) => {
      ended.push(sessionId);
    }),
    contextUsage: () => usage,
    summarize: jest.fn(async () => ({
      ok: true as const,
      text: 'Handoff summary',
    })),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isTurnActive: () => turnActive,
    isProcessAlive: options.processAlive,
    isRolloverOwnerAlive: options.rolloverOwnerAlive,
  };

  function emit(event: BotHostEvent) {
    for (const listener of [...listeners]) listener(event);
  }

  return {
    host,
    started,
    sent,
    ended,
    emit,
    setTurnActive: (val: boolean) => {
      turnActive = val;
    },
    setUsage: (val: BotRolloverPrompt | null) => {
      usage = val;
    },
  };
}

function createService(
  stores: ReturnType<typeof openSqlite>,
  host: BotSessionHostPort,
  overrides: Partial<BotConversationDependencies> = {},
) {
  const auth: BotWorkspaceAuthorizationPort = {
    authorize: async (root) => {
      if (root !== ROOT) throw new Error('Closed');
      return ROOT;
    },
  };
  return new BotConversationService({
    botRepository: stores.botRepo,
    runRepository: stores.runRepo,
    workspaceAuthorization: auth,
    sessionHost: host,
    now: stores.now,
    newId: stores.newId,
    hostPid: 4242,
    hostStartedAt: 10_000,
    ...overrides,
  });
}

const IMAGE = { data: 'aGVsbG8=', mediaType: 'image/png' };
const FILES = ['/workspace/project/a.ts'];

describe('BotConversationService attachments and channel', () => {
  let stores: ReturnType<typeof openSqlite>;

  beforeEach(() => {
    stores = openSqlite();
  });

  afterEach(() => {
    stores.raw.close();
  });

  function attachmentRows(): number {
    return Number(
      (
        stores.raw
          .prepare('SELECT COUNT(*) AS n FROM bot_run_attachments')
          .get() as { n: number }
      ).n,
    );
  }

  function setup() {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const fake = createFakeHost();
    const service = createService(stores, fake.host);
    const scope = { botId: bot.id, workspaceRoot: ROOT };
    return { bot, service, scope, ...fake };
  }

  it('records the caller channel and hands the attachments to the host start', async () => {
    const { service, scope, started } = setup();
    const result = await service.message(
      {
        ...scope,
        prompt: 'look',
        clientMessageId: randomUUID(),
        mode: 'queue',
        files: FILES,
        images: [IMAGE],
      },
      'ui',
      'tab',
    );
    expect(result.run.channel).toBe('tab');
    expect(started[0]).toMatchObject({ files: FILES, images: [IMAGE] });
    expect(attachmentRows()).toBe(0);
    const runs = await service.runs(scope);
    expect(runs.runs[0]?.channel).toBe('tab');
  });

  it('stores no channel when the caller sets none', async () => {
    const { service, scope } = setup();
    const result = await service.message({
      ...scope,
      prompt: 'plain',
      clientMessageId: randomUUID(),
      mode: 'queue',
    });
    expect(result.run.channel).toBeNull();
  });

  it('keeps queued attachments until dispatch and removes them on withdraw and stop', async () => {
    const { service, scope, setTurnActive } = setup();
    setTurnActive(true);
    await service.message(
      {
        ...scope,
        prompt: 'first',
        clientMessageId: randomUUID(),
        mode: 'queue',
      },
      'ui',
      'tab',
    );
    const queued = await service.message(
      {
        ...scope,
        prompt: 'second',
        clientMessageId: randomUUID(),
        mode: 'queue',
        files: FILES,
        images: [IMAGE],
      },
      'ui',
      'tab',
    );
    expect(queued.run.state).toBe('queued');
    expect(attachmentRows()).toBe(2);
    const withdrawn = await service.withdraw({
      ...scope,
      runId: queued.run.id,
    });
    expect(withdrawn.withdrawn).toBe(true);
    expect(attachmentRows()).toBe(0);

    await service.message(
      {
        ...scope,
        prompt: 'third',
        clientMessageId: randomUUID(),
        mode: 'queue',
        files: FILES,
      },
      'ui',
      'voice',
    );
    expect(attachmentRows()).toBe(1);
    await service.stop(scope);
    expect(attachmentRows()).toBe(0);
  });

  it('passes attachments of a steer message to the host send', async () => {
    const { service, scope, sent } = setup();
    await service.message(
      {
        ...scope,
        prompt: 'first',
        clientMessageId: randomUUID(),
        mode: 'queue',
      },
      'ui',
      'tab',
    );
    await service.message(
      {
        ...scope,
        prompt: 'steer now',
        clientMessageId: randomUUID(),
        mode: 'steer',
        files: FILES,
        images: [IMAGE],
      },
      'ui',
      'tab',
    );
    expect(sent.at(-1)).toMatchObject({
      prompt: 'steer now',
      files: FILES,
      images: [IMAGE],
    });
    expect(attachmentRows()).toBe(0);
  });

  it('never exposes attachment contents in run records, snapshots, history, the change feed or logs', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, setTurnActive } = createFakeHost();
    const published: BotConversation[] = [];
    const debug = jest.fn();
    const service = createService(stores, host, {
      onConversationChanged: (conversation) => published.push(conversation),
      logger: { debug },
    });
    const scope = { botId: bot.id, workspaceRoot: ROOT };
    setTurnActive(true);
    await service.message(
      {
        ...scope,
        prompt: 'first',
        clientMessageId: randomUUID(),
        mode: 'queue',
      },
      'ui',
      'tab',
    );
    const queued = await service.message(
      {
        ...scope,
        prompt: 'second',
        clientMessageId: randomUUID(),
        mode: 'queue',
        files: FILES,
        images: [IMAGE],
      },
      'ui',
      'tab',
    );
    // The files are stored at this moment: the assertions below would pass
    // trivially if the service had accepted and then discarded them.
    expect(queued.run.state).toBe('queued');
    expect(attachmentRows()).toBe(2);
    const status = await service.status(scope);
    const runs = await service.runs(scope);
    // Change-feed publications are coalesced to the next tick.
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(published.length).toBeGreaterThan(0);
    for (const value of [queued, status, runs, published, debug.mock.calls]) {
      const text = JSON.stringify(value);
      expect(text).not.toContain(IMAGE.data);
      expect(text).not.toContain(FILES[0]);
    }
  });
});
