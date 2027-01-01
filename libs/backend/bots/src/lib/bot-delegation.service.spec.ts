import { randomUUID } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import {
  MIGRATIONS,
  SqliteBotRepository,
  SqliteBotRunRepository,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import {
  BotConversationSchema,
  BotRunSchema,
  type BotCallerCap,
  type BotCallerLevel,
  type BotConversation,
  type BotDefinitionV2,
} from '@ptah-extension/shared';
import { BotConversationService } from './bot-conversation.service';
import {
  BotDelegationService,
  type BotDelegationDependencies,
} from './bot-delegation.service';
import type {
  BotDelegationCallerResolution,
  BotHostEvent,
  BotSessionHostPort,
} from './bot-ports';
import { BOT_RUN_RESULT_MAX_LENGTH } from './bot-run-outcome';
import { applyDelegationMigration } from './bot-run-schema.test-support';

const ROOT = '/workspace/project';
const CALLER = 'caller-session-1';
const OTHER_CALLER = 'caller-session-2';
const HOST = { hostPid: 4242, hostStartedAt: 10_000 };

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

function openStores() {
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
  let now = 10_000;
  const botRepo = new SqliteBotRepository({ db }, { debug: jest.fn() });
  botRepo.configure({ now: () => now });
  const runRepo = new SqliteBotRunRepository({ db }, { debug: jest.fn() });
  runRepo.configure({ now: () => ++now });
  return { raw, botRepo, runRepo, now: () => ++now };
}

function makeBot(overrides: Partial<BotDefinitionV2> = {}): BotDefinitionV2 {
  return {
    schemaVersion: 2,
    id: randomUUID(),
    revision: 1,
    name: 'Reviewer',
    description: '',
    instructions: 'Review changes.',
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
    ...overrides,
  };
}

function capOf(
  level: BotCallerLevel,
  overrides: Partial<BotCallerCap> = {},
): BotCallerCap {
  return {
    callerSessionId: CALLER,
    level,
    deny: [],
    attended: true,
    ...overrides,
  };
}

function accept(
  cap: BotCallerCap,
  workspaceRoot: string | null = ROOT,
): BotDelegationCallerResolution {
  return { ok: true, cap, workspaceRoot };
}

function createHost() {
  const listeners = new Set<(event: BotHostEvent) => void>();
  const started: Parameters<BotSessionHostPort['start']>[0][] = [];
  const sent: Parameters<BotSessionHostPort['send']>[0][] = [];
  const host = {
    resolve: jest.fn(async () => ({
      ok: true as const,
      runtime: 'claude-sdk' as const,
      providerId: 'claude-cli',
      model: 'claude-sonnet-4-6',
      hostDeny: ['Agent'],
    })),
    start: jest.fn<
      ReturnType<BotSessionHostPort['start']>,
      Parameters<BotSessionHostPort['start']>
    >(async (input) => {
      started.push(input);
      return { started: true as const, sessionId: `sdk-${input.tabId}` };
    }),
    send: jest.fn<
      ReturnType<BotSessionHostPort['send']>,
      Parameters<BotSessionHostPort['send']>
    >(async (input) => {
      sent.push(input);
      return { sent: true };
    }),
    retireForRevision: jest.fn<
      Promise<void>,
      Parameters<BotSessionHostPort['retireForRevision']>
    >(async () => undefined),
    retireUnboundSession: jest.fn<Promise<boolean>, [string]>(async () => true),
    interruptTurn: jest.fn(async (): Promise<boolean> => true),
    end: jest.fn(async () => undefined),
    contextUsage: jest.fn<
      ReturnType<BotSessionHostPort['contextUsage']>,
      [string]
    >(() => null),
    summarize: jest.fn(async () => ({ ok: true as const, text: 'Summary' })),
    subscribe: (listener: (event: BotHostEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isTurnActive: jest.fn(() => true),
    isProcessAlive: () => false,
  } satisfies BotSessionHostPort;
  const emit = (event: BotHostEvent) => {
    for (const listener of [...listeners]) listener(event);
  };
  return { host, started, sent, emit };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

describe('BotDelegationService', () => {
  let stores: ReturnType<typeof openStores>;
  let fake: ReturnType<typeof createHost>;
  let conversations: BotConversationService;
  let resolveCaller: jest.Mock<BotDelegationCallerResolution, [string]>;
  let service: BotDelegationService;
  let changed: BotConversation[];
  let openRoots: string[];

  function createDelegation(
    limits?: BotDelegationDependencies['limits'],
  ): BotDelegationService {
    return new BotDelegationService({
      conversations,
      caller: { resolveCaller },
      ...(limits === undefined ? {} : { limits }),
    });
  }

  function saveBot(overrides: Partial<BotDefinitionV2> = {}): BotDefinitionV2 {
    const bot = makeBot(overrides);
    stores.botRepo.save(bot, null);
    return bot;
  }

  const delegate = (
    botId: string,
    overrides: Partial<Parameters<BotDelegationService['delegate']>[0]> = {},
  ) =>
    service.delegate({
      botId,
      workspaceRoot: ROOT,
      task: 'Review the change',
      callerSessionId: CALLER,
      ...overrides,
    });

  function settle(
    conversationId: string,
    runId: string,
    extra: Partial<Extract<BotHostEvent, { type: 'turn-settled' }>> = {},
  ): void {
    const link =
      stores.runRepo.findConversationById(conversationId)?.activeLink;
    fake.emit({
      type: 'turn-settled',
      sessionId: `sdk-${link?.tabId}`,
      runId,
      outcome: 'completed',
      ...extra,
    });
  }

  const followUp = (
    conversationId: string,
    mode: 'queue' | 'steer' = 'queue',
  ) =>
    service.messageById({
      conversationId,
      callerSessionId: CALLER,
      currentCap: capOf('ask'),
      prompt: 'Follow-up',
      clientMessageId: randomUUID(),
      mode,
    });

  const runState = (conversationId: string, runId: string) =>
    stores.runRepo.findRun(conversationId, runId)?.state;

  /** The configuration as written to `resolved_config_json` at claim time. */
  function storedPolicy(runId: string) {
    const row = stores.raw
      .prepare(
        'SELECT resolved_config_json AS config FROM bot_runs WHERE id = ?',
      )
      .get(runId);
    return JSON.parse(String(row?.['config'])).policy;
  }

  beforeEach(() => {
    stores = openStores();
    fake = createHost();
    changed = [];
    openRoots = [ROOT];
    conversations = new BotConversationService({
      botRepository: stores.botRepo,
      runRepository: stores.runRepo,
      workspaceAuthorization: {
        authorize: async (root) => {
          if (!openRoots.includes(root)) throw new Error('Closed');
          return root;
        },
      },
      sessionHost: fake.host,
      now: stores.now,
      onConversationChanged: (conversation) => changed.push(conversation),
      ...HOST,
    });
    resolveCaller = jest.fn((callerSessionId: string) =>
      accept(capOf('ask', { callerSessionId, deny: ['WebFetch'] })),
    );
    service = createDelegation();
  });

  afterEach(() => {
    conversations.dispose();
    stores.raw.close();
  });

  it('runs a task as a lane run in its own conversation and leaves the direct one alone', async () => {
    const bot = saveBot();
    const direct = stores.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: ROOT,
    }).conversation;

    const result = await delegate(bot.id);
    await flush();

    expect(result.conversationId).not.toBe(direct.id);
    expect(stores.runRepo.findConversation(bot.id, ROOT)?.conversation.id).toBe(
      direct.id,
    );
    expect(stores.runRepo.listRuns({ conversationId: direct.id }).runs).toEqual(
      [],
    );
    const run = stores.runRepo.findRun(result.conversationId, result.runId);
    expect(run).toMatchObject({
      prompt: 'Review the change',
      state: 'running',
      source: 'internal',
      channel: 'lane',
    });
    expect(fake.started).toHaveLength(1);
    expect(fake.started[0].conversationId).toBe(result.conversationId);
  });

  it('reports the changes of a direct conversation, not of a delegated task', async () => {
    const bot = saveBot();
    const task = await delegate(bot.id);
    await followUp(task.conversationId);
    settle(task.conversationId, task.runId);
    await flush();
    expect(changed).toEqual([]);

    const { conversation } = await conversations.message({
      botId: bot.id,
      workspaceRoot: ROOT,
      prompt: 'Hello',
      clientMessageId: randomUUID(),
      mode: 'queue',
    });
    await flush();
    expect(new Set(changed.map((c) => c.id))).toEqual(
      new Set([conversation.id]),
    );
  });

  it.each([
    ['another open workspace', '/workspace/other', ROOT],
    ['a sibling with the same prefix', `${ROOT}-2`, ROOT],
    [
      'the main checkout for a caller in a worktree',
      ROOT,
      `${ROOT}/.worktrees/a`,
    ],
    ['a folder in the workspace of the caller', `${ROOT}/packages/a`, ROOT],
    ['a worktree in the workspace of the caller', `${ROOT}/.worktrees/a`, ROOT],
    ['any workspace of a caller without a known root', ROOT, null],
    ['any workspace of a caller with an empty root', ROOT, ''],
  ])('refuses %s', async (_name, workspaceRoot, callerRoot) => {
    openRoots = [ROOT, workspaceRoot];
    const bot = saveBot({ scope: { kind: 'workspace', workspaceRoot } });
    resolveCaller.mockReturnValue(accept(capOf('ask'), callerRoot));
    await expect(delegate(bot.id, { workspaceRoot })).rejects.toMatchObject({
      code: 'BOT_DELEGATION_CALLER_UNSUPPORTED',
      message: 'The bot task must run in the workspace of the calling session.',
    });
    expect(stores.runRepo.countRuns(bot.id).total).toBe(0);
  });

  it.each([ROOT, `${ROOT}/`, `${ROOT}/packages/..`])(
    'runs a task in the root of a caller that runs in %s',
    async (callerRoot) => {
      const bot = saveBot();
      resolveCaller.mockReturnValue(accept(capOf('ask'), callerRoot));
      await expect(delegate(bot.id)).resolves.toBeDefined();
    },
  );

  it('refuses a follow-up when the caller left the workspace of the task or ended', async () => {
    const bot = saveBot();
    const task = await delegate(bot.id);
    for (const resolution of [
      accept(capOf('ask'), '/workspace/other'),
      accept(capOf('ask'), '/workspace'),
      accept(capOf('ask'), `${ROOT}/packages/a`),
      accept(capOf('ask'), null),
      {
        ok: false as const,
        code: 'BOT_DELEGATION_CALLER_UNSUPPORTED' as const,
        reason: 'Not running.',
      },
    ]) {
      resolveCaller.mockReturnValueOnce(resolution);
      await expect(followUp(task.conversationId)).rejects.toMatchObject({
        code: 'BOT_DELEGATION_CALLER_UNSUPPORTED',
      });
    }
    expect(stores.runRepo.countRuns(bot.id).total).toBe(1);
  });

  it.each([
    ['fails', { outcome: 'failed' as const }],
    ['fills its context', { promptTooLong: true }],
    ['is interrupted', { outcome: 'interrupted' as const }],
    ['is stopped by the host', { outcome: 'stopped' as const }],
  ])(
    'cancels the follow-ups of a task whose run %s, and frees its slot',
    async (_name, extra) => {
      const task = await delegate(saveBot().id);
      const { run } = await followUp(task.conversationId);
      expect(run.state).toBe('queued');

      settle(task.conversationId, task.runId, extra);

      expect(runState(task.conversationId, run.id)).toBe('cancelled');
      expect(stores.runRepo.countDelegationRuns({})).toBe(0);
    },
  );

  it('cancels the follow-ups of a task whose session ended', async () => {
    const task = await delegate(saveBot().id);
    const { run } = await followUp(task.conversationId);
    fake.emit({
      type: 'session-ended',
      sessionId: `sdk-${fake.started[0].tabId}`,
    });
    expect(runState(task.conversationId, task.runId)).toBe('interrupted');
    expect(runState(task.conversationId, run.id)).toBe('cancelled');
  });

  it('cancels the follow-ups of a task whose settle was missed', async () => {
    const task = await delegate(saveBot().id);
    const { run } = await followUp(task.conversationId);
    fake.host.isTurnActive.mockReturnValue(false);
    const { conversation } = await service.statusById(
      task.conversationId,
      CALLER,
    );
    expect(conversation.phase).toBe('idle');
    expect(runState(task.conversationId, task.runId)).toBe('interrupted');
    expect(runState(task.conversationId, run.id)).toBe('cancelled');
  });

  it.each([
    [
      'cannot be sent',
      () =>
        fake.host.send.mockResolvedValueOnce({
          sent: false,
          code: 'SESSION_ENDED',
          reason: 'Gone.',
        }),
    ],
    [
      'cannot be configured',
      () => fake.host.resolve.mockRejectedValueOnce(new Error('No runtime')),
    ],
  ])(
    'cancels the rest of the queue when a follow-up %s',
    async (_name, breakNext) => {
      const task = await delegate(saveBot().id);
      const next = await followUp(task.conversationId);
      const last = await followUp(task.conversationId);
      breakNext();
      settle(task.conversationId, task.runId);
      await flush();
      expect(runState(task.conversationId, next.run.id)).toBe('failed');
      expect(runState(task.conversationId, last.run.id)).toBe('cancelled');
      expect(stores.runRepo.countDelegationRuns({})).toBe(0);
    },
  );

  it('still runs a steer whose target failed during the interrupt', async () => {
    const task = await delegate(saveBot().id);
    fake.host.interruptTurn.mockImplementationOnce(async () => {
      settle(task.conversationId, task.runId, { outcome: 'failed' });
      return true;
    });
    const { run } = await followUp(task.conversationId, 'steer');
    expect(runState(task.conversationId, task.runId)).toBe('failed');
    expect(runState(task.conversationId, run.id)).toBe('running');
  });

  it('keeps the queue of a direct conversation whose run failed', async () => {
    const bot = saveBot();
    const send = () =>
      conversations.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Hello',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
    const first = await send();
    const second = await send();
    settle(first.conversation.id, first.run.id, { outcome: 'failed' });
    await flush();
    expect(runState(first.conversation.id, second.run.id)).toBe('queued');
  });

  it('cancels at the first reconcile the queued runs of tasks that no process runs', async () => {
    const bot = saveBot();
    const queue = (conversationId: string) => {
      const result = stores.runRepo.enqueue({
        conversationId,
        clientMessageId: randomUUID(),
        source: 'internal',
        channel: 'lane',
        prompt: 'Left behind',
      });
      if (result.status !== 'enqueued') throw new Error(result.reason);
      return result.run.id;
    };
    const open = (spawnId: string) =>
      stores.runRepo.openDelegationConversation({
        botId: bot.id,
        workspaceRoot: ROOT,
        spawnId,
        tabId: randomUUID(),
        callerCap: capOf('ask'),
      }).conversation.id;
    const direct = stores.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: ROOT,
    }).conversation.id;
    const directRun = queue(direct);
    const orphan = open('spawn-1');
    const orphanRun = queue(orphan);

    await conversations.reconcile();

    expect(runState(orphan, orphanRun)).toBe('cancelled');
    expect(runState(direct, directRun)).toBe('queued');

    // Later the queue can belong to a dispatch that is being prepared.
    const live = open('spawn-2');
    const liveRun = queue(live);
    await conversations.reconcile();
    expect(runState(live, liveRun)).toBe('queued');
  });

  it('keeps live peer runs and runs enqueued during the startup owner check', async () => {
    const { id } = stores.runRepo.openDelegationConversation({
      botId: saveBot().id,
      workspaceRoot: ROOT,
      spawnId: 'peer',
      tabId: randomUUID(),
      callerCap: capOf('ask'),
    }).conversation;
    const queue = (pid: number) => {
      const result = stores.runRepo.enqueue({
        conversationId: id,
        clientMessageId: randomUUID(),
        source: 'internal',
        channel: 'lane',
        prompt: 'Preparing',
        queueOwner: { pid, startedAt: 123 },
      });
      if (result.status !== 'enqueued') throw new Error(result.reason);
      return result.run.id;
    };
    const live = queue(101);
    const dead = queue(102);
    let added = '';
    const host: BotSessionHostPort = fake.host;
    host.isProcessAlive = (pid, startedAt) => {
      if (pid === 102) added = queue(101);
      return pid === 101 && startedAt === 123;
    };

    await conversations.reconcile();

    expect(runState(id, live)).toBe('queued');
    expect(runState(id, dead)).toBe('cancelled');
    expect(runState(id, added)).toBe('queued');

    // The peer dies after this host has already finished its first reconcile.
    host.isProcessAlive = () => false;
    await conversations.reconcile();
    expect(runState(id, live)).toBe('cancelled');
    expect(runState(id, added)).toBe('cancelled');
  });

  it('honours a lower permission of a repeated spawn id whose first run was not stored', async () => {
    const bot = saveBot({ approvalRules: { mode: 'auto' } });
    resolveCaller.mockReturnValue(accept(capOf('yolo')));
    jest.spyOn(stores.runRepo, 'enqueue').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    await expect(delegate(bot.id, { spawnId: 'spawn-1' })).rejects.toThrow();

    const task = await delegate(bot.id, {
      spawnId: 'spawn-1',
      permission: 'plan',
    });
    expect(storedPolicy(task.runId).callerCap.level).toBe('plan');
  });

  it('never creates the direct conversation of a bot', async () => {
    const bot = saveBot();
    await delegate(bot.id);
    expect(stores.runRepo.findConversation(bot.id, ROOT)).toBeNull();
    await expect(
      conversations.status({ botId: bot.id, workspaceRoot: ROOT }),
    ).resolves.toEqual({ conversation: null });
  });

  it('gives two tasks of one bot two conversations that run side by side', async () => {
    const bot = saveBot();
    const [first, second] = await Promise.all([
      delegate(bot.id, { task: 'One' }),
      delegate(bot.id, { task: 'Two' }),
    ]);
    expect(first.conversationId).not.toBe(second.conversationId);
    expect(fake.started.map((s) => s.prompt).sort()).toEqual(['One', 'Two']);
  });

  it('returns the started task for a repeated spawn id, even at the limit or with follow-ups', async () => {
    const bot = saveBot();
    service = createDelegation({ maxParallel: 2, maxParallelTotal: 2 });
    const first = await delegate(bot.id, { spawnId: 'spawn-1' });
    await service.messageById({
      conversationId: first.conversationId,
      callerSessionId: CALLER,
      currentCap: capOf('ask'),
      prompt: 'Follow-up',
      clientMessageId: randomUUID(),
    });

    await expect(delegate(bot.id, { spawnId: 'spawn-1' })).resolves.toEqual(
      first,
    );
    expect(fake.started).toHaveLength(1);
    await expect(
      delegate(bot.id, { spawnId: 'spawn-1', callerSessionId: OTHER_CALLER }),
    ).rejects.toMatchObject({ code: 'BOT_SESSION_OWNED' });
    await expect(
      delegate(saveBot().id, { spawnId: 'spawn-1' }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  });

  it('refuses an unsupported caller, also when it ends while the task is prepared', async () => {
    const bot = saveBot();
    const refusal: BotDelegationCallerResolution = {
      ok: false,
      code: 'BOT_DELEGATION_CALLER_UNSUPPORTED',
      reason: 'Unattended sessions cannot delegate.',
    };
    resolveCaller.mockReturnValueOnce(refusal);
    await expect(delegate(bot.id)).rejects.toMatchObject({
      code: 'BOT_DELEGATION_CALLER_UNSUPPORTED',
      message: 'Unattended sessions cannot delegate.',
    });

    resolveCaller
      .mockReturnValueOnce(accept(capOf('ask')))
      .mockReturnValueOnce(refusal);
    await expect(delegate(bot.id)).rejects.toMatchObject({
      code: 'BOT_DELEGATION_CALLER_UNSUPPORTED',
    });

    resolveCaller.mockReturnValueOnce(
      accept(capOf('ask', { callerSessionId: OTHER_CALLER })),
    );
    await expect(delegate(bot.id)).rejects.toMatchObject({
      code: 'BOT_DELEGATION_CALLER_UNSUPPORTED',
    });
    expect(stores.runRepo.countRuns(bot.id).total).toBe(0);
  });

  it('enforces the default limits per bot and per host, and frees a slot at settle', async () => {
    const [a, b, c] = [saveBot(), saveBot(), saveBot()];
    const first = await delegate(a.id);
    await delegate(a.id);
    await expect(delegate(a.id)).rejects.toMatchObject({
      code: 'BOT_DELEGATION_LIMIT',
    });
    await delegate(b.id);
    await delegate(b.id);
    await expect(delegate(c.id)).rejects.toMatchObject({
      code: 'BOT_DELEGATION_LIMIT',
    });

    settle(first.conversationId, first.runId);
    await expect(delegate(c.id)).resolves.toBeDefined();
  });

  it('does not let concurrent spawns or a follow-up to an idle task pass the limit', async () => {
    const bot = saveBot();
    service = createDelegation({ maxParallel: 1, maxParallelTotal: 4 });
    const results = await Promise.allSettled([
      delegate(bot.id),
      delegate(bot.id),
    ]);
    const done = results.flatMap((r) =>
      r.status === 'fulfilled' ? [r.value] : [],
    );
    expect(done).toHaveLength(1);
    const [first] = done;
    const followUp = () =>
      service.messageById({
        conversationId: first.conversationId,
        callerSessionId: CALLER,
        currentCap: capOf('ask'),
        prompt: 'More',
        clientMessageId: randomUUID(),
      });
    settle(first.conversationId, first.runId);
    const second = await delegate(bot.id);
    await expect(followUp()).rejects.toMatchObject({
      code: 'BOT_DELEGATION_LIMIT',
    });
    settle(second.conversationId, second.runId);
    await expect(followUp()).resolves.toBeDefined();
  });

  it('admits only one concurrent steer to idle tasks with one slot left', async () => {
    const bot = saveBot();
    service = createDelegation({ maxParallel: 1, maxParallelTotal: 4 });
    const first = await delegate(bot.id);
    settle(first.conversationId, first.runId);
    const second = await delegate(bot.id);
    settle(second.conversationId, second.runId);

    const results = await Promise.allSettled([
      followUp(first.conversationId, 'steer'),
      followUp(second.conversationId, 'steer'),
    ]);
    expect(results.filter((r) => r.status === 'rejected')).toMatchObject([
      { reason: { code: 'BOT_DELEGATION_LIMIT' } },
    ]);
    expect(stores.runRepo.countDelegationRuns({ botId: bot.id })).toBe(1);
  });

  it.each(['queue', 'steer'] as const)(
    'refuses a %s when the caller changes workspace during preflight',
    async (mode) => {
      const bot = saveBot();
      const task = await delegate(bot.id);
      settle(task.conversationId, task.runId);
      const resolution = await fake.host.resolve();
      fake.host.resolve.mockImplementationOnce(async () => {
        resolveCaller.mockReturnValue(accept(capOf('ask'), '/workspace/other'));
        return resolution;
      });

      await expect(followUp(task.conversationId, mode)).rejects.toMatchObject({
        code: 'BOT_DELEGATION_CALLER_UNSUPPORTED',
      });
      expect(stores.runRepo.countRuns(bot.id).total).toBe(1);
    },
  );

  it('refuses archived and disabled bots, closed workspaces and slash commands', async () => {
    const cases: [Partial<BotDefinitionV2>, object, string][] = [
      [{ archivedAt: 2000, enabled: false }, {}, 'BOT_ARCHIVED'],
      [{ enabled: false }, {}, 'BOT_DISABLED'],
      [{}, { workspaceRoot: '/closed' }, 'UNAUTHORIZED_WORKSPACE'],
      [{}, { task: '/clear' }, 'INVALID_PARAMS'],
      [{}, { task: '  ' }, 'INVALID_PARAMS'],
    ];
    for (const [bot, input, code] of cases) {
      await expect(delegate(saveBot(bot).id, input)).rejects.toMatchObject({
        code,
      });
    }
    expect(stores.runRepo.countDelegationRuns({})).toBe(0);
  });

  it('stores the lower of the caller level and the requested permission', async () => {
    const cases: [BotCallerLevel, BotCallerLevel, BotCallerLevel][] = [
      ['ask', 'yolo', 'ask'],
      ['yolo', 'plan', 'plan'],
      ['auto-edit', 'ask', 'ask'],
    ];
    for (const [callerLevel, permission, expected] of cases) {
      const bot = saveBot();
      resolveCaller.mockReturnValue(accept(capOf(callerLevel)));
      const task = await delegate(bot.id, { permission });
      expect(
        stores.runRepo.findConversationById(task.conversationId)?.conversation
          .callerCap?.level,
      ).toBe(expected);
      settle(task.conversationId, task.runId);
    }
  });

  it('writes the caller cap into the claimed configuration of the task, a follow-up and a steer', async () => {
    const bot = saveBot({ approvalRules: { mode: 'auto' } });
    const task = await delegate(bot.id);
    const base = { mode: 'auto', initialLevel: 'ask', delegated: true };
    expect(storedPolicy(task.runId)).toMatchObject({
      ...base,
      callerCap: capOf('ask', { deny: ['WebFetch'] }),
    });
    expect(fake.started[0].config.policy.callerCap).toBeDefined();

    settle(task.conversationId, task.runId);
    const message = {
      conversationId: task.conversationId,
      callerSessionId: CALLER,
      currentCap: capOf('ask', { deny: ['Bash'] }),
    };
    const followUp = await service.messageById({
      ...message,
      prompt: 'Follow-up',
      clientMessageId: randomUUID(),
    });
    const merged = capOf('ask', { deny: ['WebFetch', 'Bash'] });
    expect(followUp.run).toMatchObject({ channel: 'lane', state: 'running' });
    expect(storedPolicy(followUp.run.id)).toMatchObject({
      ...base,
      callerCap: merged,
    });

    const steer = await service.messageById({
      ...message,
      currentCap: capOf('plan'),
      prompt: 'Look here first',
      clientMessageId: randomUUID(),
      mode: 'steer',
    });
    expect(
      stores.runRepo.findRun(task.conversationId, followUp.run.id)?.state,
    ).toBe('steered');
    expect(storedPolicy(steer.run.id)).toMatchObject({
      ...base,
      callerCap: { ...merged, level: 'plan' },
    });
  });

  it('starts in bypass only when the caller does too', async () => {
    const bot = saveBot({ approvalRules: { mode: 'auto' } });
    resolveCaller.mockReturnValue(accept(capOf('yolo')));
    const wide = await delegate(bot.id);
    expect(storedPolicy(wide.runId).initialLevel).toBe('yolo');
    const narrow = await delegate(bot.id, { permission: 'auto-edit' });
    expect(storedPolicy(narrow.runId).initialLevel).toBe('ask');
  });

  it('keeps the snapshot of a direct conversation free of caller limits', async () => {
    const bot = saveBot({ approvalRules: { mode: 'auto' } });
    await delegate(bot.id);
    const { run } = await conversations.message({
      botId: bot.id,
      workspaceRoot: ROOT,
      prompt: 'Hello',
      clientMessageId: randomUUID(),
      mode: 'queue',
    });
    expect(storedPolicy(run.id)).toEqual({
      mode: 'auto',
      initialLevel: 'yolo',
      allow: [],
      deny: [],
      hostDeny: ['Agent'],
    });
  });

  it('stores the stricter cap before the follow-up is queued', async () => {
    const bot = saveBot();
    const task = await delegate(bot.id);
    const tighten = jest.spyOn(stores.runRepo, 'tightenCallerCap');
    const enqueue = jest.spyOn(stores.runRepo, 'enqueue');
    const result = await service.messageById({
      conversationId: task.conversationId,
      callerSessionId: CALLER,
      currentCap: capOf('plan', { attended: false }),
      prompt: 'Follow-up',
      clientMessageId: randomUUID(),
    });
    expect(result.run.state).toBe('queued');
    expect(tighten.mock.invocationCallOrder[0]).toBeLessThan(
      enqueue.mock.invocationCallOrder[0],
    );
    expect(
      stores.runRepo.findConversationById(task.conversationId)?.conversation
        .callerCap,
    ).toEqual(capOf('plan', { deny: ['WebFetch'], attended: false }));
  });

  it('keeps stored and supplied denials when the live caller narrows its limits', async () => {
    const task = await delegate(saveBot().id);
    resolveCaller.mockReturnValue(
      accept(capOf('plan', { deny: ['Bash'], attended: false })),
    );
    await service.messageById({
      conversationId: task.conversationId,
      callerSessionId: CALLER,
      currentCap: capOf('yolo', { deny: ['Edit'] }),
      prompt: 'Follow-up',
      clientMessageId: randomUUID(),
    });
    expect(
      stores.runRepo.findConversationById(task.conversationId)?.conversation
        .callerCap,
    ).toEqual(
      capOf('plan', { deny: ['WebFetch', 'Edit', 'Bash'], attended: false }),
    );
  });

  it('applies caller limits tightened during steer preflight', async () => {
    const task = await delegate(saveBot().id);
    const resolution = await fake.host.resolve();
    fake.host.resolve.mockImplementationOnce(async () => {
      resolveCaller.mockReturnValue(accept(capOf('plan', { deny: ['Bash'] })));
      return resolution;
    });
    const { run } = await followUp(task.conversationId, 'steer');
    expect(storedPolicy(run.id).callerCap).toEqual(
      capOf('plan', { deny: ['WebFetch', 'Bash'] }),
    );
  });

  it('claims with the cap that is stored at the claim, not at the start of the dispatch', async () => {
    const bot = saveBot();
    const resolution = await fake.host.resolve();
    fake.host.resolve
      .mockResolvedValueOnce(resolution)
      .mockImplementationOnce(async () => {
        const [conversation] = stores.raw
          .prepare('SELECT id FROM bot_conversations')
          .all();
        stores.runRepo.tightenCallerCap(
          String(conversation['id']),
          capOf('plan'),
        );
        return resolution;
      });
    const task = await delegate(bot.id);
    expect(storedPolicy(task.runId).callerCap.level).toBe('plan');
  });

  it('lets only the delegating session read, stop or continue a task', async () => {
    const bot = saveBot();
    const task = await delegate(bot.id);
    const direct = stores.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: ROOT,
    }).conversation.id;
    for (const [conversationId, callerSessionId] of [
      [task.conversationId, OTHER_CALLER],
      [direct, CALLER],
    ]) {
      const attempts = [
        service.statusById(conversationId, callerSessionId),
        service.transcriptById(conversationId, callerSessionId),
        service.stopById(conversationId, callerSessionId),
        service.messageById({
          conversationId,
          callerSessionId,
          currentCap: capOf('yolo', { callerSessionId }),
          prompt: 'Mine now',
          clientMessageId: randomUUID(),
        }),
      ];
      for (const attempt of attempts) {
        await expect(attempt).rejects.toMatchObject({
          code: 'BOT_SESSION_OWNED',
        });
      }
    }
    await expect(
      service.messageById({
        conversationId: task.conversationId,
        callerSessionId: CALLER,
        currentCap: capOf('ask', { callerSessionId: OTHER_CALLER }),
        prompt: 'Foreign cap',
        clientMessageId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'BOT_SESSION_OWNED' });
    await expect(
      service.statusById(randomUUID(), CALLER),
    ).rejects.toMatchObject({ code: 'BOT_NOT_FOUND' });
    expect(stores.runRepo.findRun(task.conversationId, task.runId)?.state).toBe(
      'running',
    );
  });

  it('records usage and the bounded result at settle and shows them to the caller', async () => {
    const bot = saveBot();
    const task = await delegate(bot.id);
    expect(
      (await service.statusById(task.conversationId, CALLER)).latestRun?.usage,
    ).toBeNull();

    settle(task.conversationId, task.runId, {
      usage: { inputTokens: 120, outputTokens: 30, costUsd: 0.05 },
      resultText: 'x'.repeat(BOT_RUN_RESULT_MAX_LENGTH + 5),
    });

    const status = await service.statusById(task.conversationId, CALLER);
    expect(BotConversationSchema.parse(status.conversation).phase).toBe('idle');
    expect(BotRunSchema.parse(status.latestRun)).toMatchObject({
      id: task.runId,
      state: 'completed',
      usage: {
        inputTokens: 120,
        outputTokens: 30,
        costUsd: 0.05,
        costSource: 'reported',
      },
    });
    expect(status.resultText).toHaveLength(BOT_RUN_RESULT_MAX_LENGTH);
    expect(status.failure).toBeNull();

    const transcript = await service.transcriptById(
      task.conversationId,
      CALLER,
      { limit: 1 },
    );
    expect(transcript).toMatchObject({
      conversationId: task.conversationId,
      botId: bot.id,
      workspaceRoot: ROOT,
      runs: [{ id: task.runId }],
      nextCursor: null,
    });
    expect(transcript.links).toHaveLength(1);
  });

  it('stores no usage and no result of a direct run', async () => {
    const bot = saveBot();
    const { conversation, run } = await conversations.message({
      botId: bot.id,
      workspaceRoot: ROOT,
      prompt: 'Hello',
      clientMessageId: randomUUID(),
      mode: 'queue',
    });
    settle(conversation.id, run.id, {
      usage: { inputTokens: 120, outputTokens: 30, costUsd: 0.05 },
      resultText: 'Direct answer',
    });
    expect(stores.runRepo.findRun(conversation.id, run.id)).toMatchObject({
      state: 'completed',
      resultText: null,
      inputTokens: null,
      outputTokens: null,
      costUsd: null,
      costSource: null,
    });
  });

  it('settles a run whose usage cannot be stored, and leaves the cost open when it is unknown', async () => {
    const bot = saveBot();
    const task = await delegate(bot.id);
    settle(task.conversationId, task.runId, { usage: { inputTokens: -1 } });
    const run = () => stores.runRepo.findRun(task.conversationId, task.runId);
    expect(run()).toMatchObject({ state: 'completed', inputTokens: null });

    settle(task.conversationId, task.runId, { usage: { inputTokens: 7 } });
    expect(run()).toMatchObject({
      inputTokens: 7,
      costUsd: null,
      costSource: null,
    });
  });

  it('fails a delegated run with a clear reason instead of offering a rollover', async () => {
    const bot = saveBot();
    fake.host.contextUsage.mockReturnValue({ usedTokens: 9, limitTokens: 9 });
    const task = await delegate(bot.id);
    settle(task.conversationId, task.runId, { promptTooLong: true });
    await flush();

    const status = await service.statusById(task.conversationId, CALLER);
    expect(status.latestRun).toMatchObject({
      state: 'failed',
      error: 'BOT_CONTEXT_FULL',
    });
    expect(status.failure).toContain('no longer fits');
    expect(status.conversation.rolloverPrompt).toBeNull();
    expect(fake.host.summarize).not.toHaveBeenCalled();
  });

  it('stops one task by id and cancels its follow-ups', async () => {
    const bot = saveBot();
    const task = await delegate(bot.id);
    const other = await delegate(bot.id);
    const followUp = await service.messageById({
      conversationId: task.conversationId,
      callerSessionId: CALLER,
      currentCap: capOf('ask'),
      prompt: 'Follow-up',
      clientMessageId: randomUUID(),
    });

    const stopped = await service.stopById(task.conversationId, CALLER);

    expect(stopped.stoppedRunId).toBe(task.runId);
    expect(stopped.cancelled.map((run) => run.id)).toEqual([followUp.run.id]);
    expect(stopped.conversation.phase).toBe('idle');
    const { tabId } = fake.started[0];
    expect(fake.host.retireForRevision.mock.calls).toEqual([
      [tabId, `sdk-${tabId}`, expect.any(String)],
    ]);
    expect(
      stores.runRepo.findRun(other.conversationId, other.runId)?.state,
    ).toBe('running');
  });

  it('retires the session when the turn settles while stop waits for the lock', async () => {
    const task = await delegate(saveBot().id);
    const stopRuns = conversations.stopRuns.bind(conversations);
    jest.spyOn(conversations, 'stopRuns').mockImplementationOnce((...args) => {
      const pending = stopRuns(...args);
      settle(task.conversationId, task.runId);
      return pending;
    });

    const result = await service.stopById(task.conversationId, CALLER);
    expect(result.stoppedRunId).toBeNull();
    expect(runState(task.conversationId, task.runId)).toBe('stopped');
    expect(fake.host.interruptTurn).not.toHaveBeenCalled();
    expect(fake.host.retireForRevision).toHaveBeenCalledTimes(1);
  });

  it('retries a failed session retirement on a repeated manual stop', async () => {
    const task = await delegate(saveBot().id);
    fake.host.retireForRevision.mockRejectedValueOnce(new Error('busy'));
    const stop = () => service.stopById(task.conversationId, CALLER);
    await expect(stop()).rejects.toThrow('busy');
    await expect(stop()).resolves.toMatchObject({ stoppedRunId: null });
    await stop();
    expect(fake.host.interruptTurn).toHaveBeenCalledTimes(1);
    expect(fake.host.retireForRevision).toHaveBeenCalledTimes(2);
  });

  it('stops a task whose workspace was closed', async () => {
    const task = await delegate(saveBot().id);
    openRoots = [];
    await expect(
      service.stopById(task.conversationId, CALLER),
    ).resolves.toMatchObject({ stoppedRunId: task.runId });
  });

  it('stops every run of an ended caller, retries what failed, and leaves other callers alone', async () => {
    const [a, b] = [saveBot(), saveBot()];
    const first = await delegate(a.id);
    const second = await delegate(b.id);
    const foreign = await delegate(b.id, { callerSessionId: OTHER_CALLER });
    await service.messageById({
      conversationId: first.conversationId,
      callerSessionId: CALLER,
      currentCap: capOf('ask'),
      prompt: 'Follow-up',
      clientMessageId: randomUUID(),
    });
    const state = (task: typeof first) =>
      stores.runRepo.findRun(task.conversationId, task.runId)?.state;

    fake.host.interruptTurn.mockResolvedValueOnce(false);
    await expect(service.stopDelegationsOfCaller(CALLER)).resolves.toEqual({
      stoppedRuns: 1,
      failedConversationIds: [first.conversationId],
    });
    expect([state(first), state(second)]).toEqual(['running', 'stopped']);
    await expect(service.stopDelegationsOfCaller(CALLER)).resolves.toEqual({
      stoppedRuns: 2,
      failedConversationIds: [],
    });
    expect(
      stores.runRepo.countDelegationRuns({ callerSessionId: CALLER }),
    ).toBe(0);
    expect(state(foreign)).toBe('running');
    await expect(service.stopDelegationsOfCaller(CALLER)).resolves.toEqual({
      stoppedRuns: 0,
      failedConversationIds: [],
    });
  });

  it('retries ending the session of an interrupted turn without stopping it again', async () => {
    const task = await delegate(saveBot().id);
    const { tabId } = fake.started[0];
    fake.host.retireForRevision.mockRejectedValueOnce(new Error('busy'));

    await expect(service.stopDelegationsOfCaller(CALLER)).resolves.toEqual({
      stoppedRuns: 1,
      failedConversationIds: [task.conversationId],
    });
    expect(runState(task.conversationId, task.runId)).toBe('stopped');
    await expect(service.stopDelegationsOfCaller(CALLER)).resolves.toEqual({
      stoppedRuns: 0,
      failedConversationIds: [],
    });
    await service.stopDelegationsOfCaller(CALLER);
    expect(fake.host.interruptTurn).toHaveBeenCalledTimes(1);
    expect(fake.host.retireForRevision.mock.calls).toEqual([
      [tabId, `sdk-${tabId}`, expect.any(String)],
      [tabId, `sdk-${tabId}`, expect.any(String)],
    ]);
  });

  it('ends the stopped session on retry when cancelling the queue failed', async () => {
    const task = await delegate(saveBot().id);
    const next = await followUp(task.conversationId);
    jest.spyOn(stores.runRepo, 'cancelQueued').mockImplementationOnce(() => {
      throw new Error('store closed');
    });

    await expect(
      service.stopDelegationsOfCaller(CALLER),
    ).resolves.toMatchObject({ failedConversationIds: [task.conversationId] });
    expect(runState(task.conversationId, task.runId)).toBe('stopped');
    expect(fake.host.retireForRevision).not.toHaveBeenCalled();

    await expect(service.stopDelegationsOfCaller(CALLER)).resolves.toEqual({
      stoppedRuns: 1,
      failedConversationIds: [],
    });
    expect(runState(task.conversationId, next.run.id)).toBe('cancelled');
    expect(fake.host.interruptTurn).toHaveBeenCalledTimes(1);
    expect(fake.host.retireForRevision).toHaveBeenCalledTimes(1);
  });

  it('retires an unbound session only once when its caller ends', async () => {
    fake.host.start.mockResolvedValueOnce({ started: true });
    await delegate(saveBot().id);
    await expect(service.stopDelegationsOfCaller(CALLER)).resolves.toEqual({
      stoppedRuns: 1,
      failedConversationIds: [],
    });
    expect(fake.host.retireUnboundSession).toHaveBeenCalledTimes(1);
    expect(fake.host.retireForRevision).not.toHaveBeenCalled();
  });

  it('shows a visible failure on a task that cannot be stopped, cancels its queue, and ends its session', async () => {
    const bot = saveBot();
    const task = await delegate(bot.id);
    const next = await followUp(task.conversationId);
    const foreign = await delegate(saveBot().id, {
      callerSessionId: OTHER_CALLER,
    });
    fake.host.interruptTurn.mockResolvedValue(false);
    await expect(
      service.stopDelegationsOfCaller(CALLER),
    ).resolves.toMatchObject({ failedConversationIds: [task.conversationId] });

    await expect(service.failDelegationsOfCaller(CALLER)).resolves.toEqual([
      task.conversationId,
    ]);
    await flush();

    expect(
      stores.runRepo.findRun(task.conversationId, task.runId),
    ).toMatchObject({ state: 'failed', error: 'BOT_DELEGATION_STOP_FAILED' });
    expect(runState(task.conversationId, next.run.id)).toBe('cancelled');
    expect(
      stores.runRepo.countDelegationRuns({ callerSessionId: CALLER }),
    ).toBe(0);
    expect(fake.host.retireForRevision).toHaveBeenCalledTimes(1);
    expect(runState(foreign.conversationId, foreign.runId)).toBe('running');
    await expect(
      service.statusById(task.conversationId, CALLER),
    ).resolves.toMatchObject({
      conversation: { phase: 'idle' },
      failure: 'The task could not be stopped after its calling session ended.',
    });

    // The turn that went on ends later; the failed state stays.
    settle(task.conversationId, task.runId);
    await flush();
    expect(runState(task.conversationId, task.runId)).toBe('failed');
    await expect(service.failDelegationsOfCaller(CALLER)).resolves.toEqual([]);
  });

  describe('when the session of a failed task does not end', () => {
    const failedState = {
      state: 'failed',
      error: 'BOT_DELEGATION_STOP_FAILED',
    };
    const notEnded = {
      message: '1 bot tasks could not be failed and their sessions ended.',
    };

    it('reports a session end that throws, and ends the session in the next attempt', async () => {
      const task = await delegate(saveBot().id);
      fake.host.retireForRevision.mockRejectedValueOnce(new Error('busy'));

      await expect(
        service.failDelegationsOfCaller(CALLER),
      ).rejects.toMatchObject(notEnded);
      expect(
        stores.runRepo.findRun(task.conversationId, task.runId),
      ).toMatchObject(failedState);

      await expect(service.failDelegationsOfCaller(CALLER)).resolves.toEqual([
        task.conversationId,
      ]);
      expect(fake.host.retireForRevision).toHaveBeenCalledTimes(2);
      await expect(service.failDelegationsOfCaller(CALLER)).resolves.toEqual(
        [],
      );
      expect(fake.host.retireForRevision).toHaveBeenCalledTimes(2);
    });

    it('reports a session end that returns false, and ends the session in the next attempt', async () => {
      fake.host.start.mockResolvedValueOnce({ started: true });
      const task = await delegate(saveBot().id);
      fake.host.retireUnboundSession.mockResolvedValueOnce(false);

      await expect(
        service.failDelegationsOfCaller(CALLER),
      ).rejects.toMatchObject(notEnded);
      await expect(service.failDelegationsOfCaller(CALLER)).resolves.toEqual([
        task.conversationId,
      ]);
      expect(fake.host.retireUnboundSession).toHaveBeenCalledTimes(2);
    });

    it('ends the session in the next attempt when the store failed after the run was settled', async () => {
      const task = await delegate(saveBot().id);
      const next = await followUp(task.conversationId);
      jest.spyOn(stores.runRepo, 'cancelQueued').mockImplementationOnce(() => {
        throw new Error('store closed');
      });

      await expect(service.failDelegationsOfCaller(CALLER)).rejects.toThrow();
      expect(
        stores.runRepo.findRun(task.conversationId, task.runId),
      ).toMatchObject(failedState);
      expect(fake.host.retireForRevision).not.toHaveBeenCalled();

      await expect(service.stopDelegationsOfCaller(CALLER)).resolves.toEqual({
        stoppedRuns: 1,
        failedConversationIds: [],
      });
      expect(runState(task.conversationId, next.run.id)).toBe('cancelled');
      expect(fake.host.retireForRevision).toHaveBeenCalledTimes(1);
    });

    it('keeps no session end pending when the run could not be failed', async () => {
      const task = await delegate(saveBot().id);
      jest.spyOn(stores.runRepo, 'settleRun').mockImplementationOnce(() => {
        throw new Error('store closed');
      });

      await expect(service.failDelegationsOfCaller(CALLER)).rejects.toThrow();
      expect(runState(task.conversationId, task.runId)).toBe('running');

      // The turn ends on its own; a later stop must not end its session.
      settle(task.conversationId, task.runId);
      await flush();
      const endedByTurn = fake.host.retireForRevision.mock.calls.length;
      await service.stopDelegationsOfCaller(CALLER);
      expect(fake.host.retireForRevision).toHaveBeenCalledTimes(endedByTurn);
    });

    it('finds the task again when another service instance opened it', async () => {
      const task = await delegate(saveBot().id);
      service = createDelegation();
      fake.host.retireForRevision.mockRejectedValueOnce(new Error('busy'));

      await expect(service.failDelegationsOfCaller(CALLER)).rejects.toThrow();
      await expect(service.failDelegationsOfCaller(CALLER)).resolves.toEqual([
        task.conversationId,
      ]);
      expect(fake.host.retireForRevision).toHaveBeenCalledTimes(2);
    });

    it('ends the session in the stop of a caller that ended again', async () => {
      const task = await delegate(saveBot().id);
      fake.host.retireForRevision
        .mockRejectedValueOnce(new Error('busy'))
        .mockRejectedValueOnce(new Error('busy'));
      await expect(service.failDelegationsOfCaller(CALLER)).rejects.toThrow();

      await expect(service.stopDelegationsOfCaller(CALLER)).resolves.toEqual({
        stoppedRuns: 0,
        failedConversationIds: [task.conversationId],
      });
      await expect(service.stopDelegationsOfCaller(CALLER)).resolves.toEqual({
        stoppedRuns: 0,
        failedConversationIds: [],
      });
      expect(fake.host.retireForRevision).toHaveBeenCalledTimes(3);
    });
  });

  describe('a failed task whose session has no id yet', () => {
    async function delegateUnbound() {
      fake.host.start.mockResolvedValueOnce({ started: true });
      const task = await delegate(saveBot().id);
      const link = stores.runRepo.findConversationById(
        task.conversationId,
      )?.activeLink;
      if (!link) throw new Error('The task has no session link.');
      expect(link.sessionId).toBeNull();
      return { task, tabId: link.tabId };
    }

    it('retires the session by its tab after the failed state is stored', async () => {
      const { task, tabId } = await delegateUnbound();
      const states: (string | undefined)[] = [];
      fake.host.retireUnboundSession.mockImplementation(async () => {
        states.push(runState(task.conversationId, task.runId));
        return true;
      });

      await service.failDelegationsOfCaller(CALLER);
      await flush();

      expect(fake.host.retireUnboundSession.mock.calls).toEqual([
        [tabId, 'idle'],
      ]);
      expect(states).toEqual(['failed']);
      expect(fake.host.retireForRevision).not.toHaveBeenCalled();
    });

    it('also ends the session when its id arrives during the retirement', async () => {
      const { tabId } = await delegateUnbound();
      fake.host.retireUnboundSession.mockImplementation(async () => {
        fake.emit({ type: 'session-bound', tabId, sessionId: 'sdk-late' });
        return false;
      });

      await service.failDelegationsOfCaller(CALLER);
      await flush();

      expect(fake.host.retireForRevision.mock.calls).toEqual([
        [tabId, 'sdk-late', expect.any(String)],
      ]);
    });
  });

  it.each([
    [
      'archived',
      (bot: BotDefinitionV2) =>
        void stores.botRepo.save(
          {
            ...bot,
            revision: 2,
            enabled: false,
            updatedAt: 2000,
            archivedAt: 2000,
          },
          1,
        ),
      'archived',
    ],
    [
      'deleted',
      (bot: BotDefinitionV2) =>
        void stores.botRepo.delete(bot.id, bot.scope, 1, {
          memory: 'keep',
          history: 'keep',
        }),
      'disabled',
    ],
  ])(
    'reports the stopped run when the bot is %s during the stop',
    async (_name, change, botState) => {
      const bot = saveBot();
      const task = await delegate(bot.id);
      const next = await followUp(task.conversationId);
      fake.host.interruptTurn.mockImplementationOnce(async () => {
        change(bot);
        return true;
      });

      const stopped = await service.stopById(task.conversationId, CALLER);

      expect(stopped.stoppedRunId).toBe(task.runId);
      expect(stopped.cancelled.map((run) => run.id)).toEqual([next.run.id]);
      expect(BotConversationSchema.parse(stopped.conversation)).toMatchObject({
        id: task.conversationId,
        botName: 'Reviewer',
        phase: 'idle',
        queued: [],
        botState,
      });
    },
  );

  it('keeps a task of another workspace out of reach of a caller', async () => {
    const otherRoot = '/workspace/other';
    openRoots = [ROOT, otherRoot];
    resolveCaller.mockImplementation((callerSessionId: string) =>
      accept(
        capOf('ask', { callerSessionId }),
        callerSessionId === CALLER ? ROOT : otherRoot,
      ),
    );
    const bot = saveBot({ scope: { kind: 'user' } });
    const task = await delegate(bot.id, {
      workspaceRoot: otherRoot,
      callerSessionId: OTHER_CALLER,
    });
    const { conversationId } = task;
    const total = stores.runRepo.countRuns(bot.id).total;

    await expect(
      delegate(bot.id, { workspaceRoot: otherRoot }),
    ).rejects.toMatchObject({ code: 'BOT_DELEGATION_CALLER_UNSUPPORTED' });
    const refused = { code: 'BOT_SESSION_OWNED' };
    await expect(
      service.statusById(conversationId, CALLER),
    ).rejects.toMatchObject(refused);
    await expect(
      service.transcriptById(conversationId, CALLER),
    ).rejects.toMatchObject(refused);
    await expect(
      service.stopById(conversationId, CALLER),
    ).rejects.toMatchObject(refused);
    for (const mode of ['queue', 'steer'] as const) {
      await expect(followUp(conversationId, mode)).rejects.toMatchObject(
        refused,
      );
    }
    await service.stopDelegationsOfCaller(CALLER);

    expect(fake.host.interruptTurn).not.toHaveBeenCalled();
    expect(fake.sent).toEqual([]);
    expect(stores.runRepo.countRuns(bot.id).total).toBe(total);
    expect(runState(conversationId, task.runId)).toBe('running');
  });

  it('interrupts an unsettled delegated run of a dead host and frees its slots', async () => {
    const bot = saveBot();
    const task = await delegate(bot.id);
    await service.messageById({
      conversationId: task.conversationId,
      callerSessionId: CALLER,
      currentCap: capOf('ask'),
      prompt: 'Follow-up',
      clientMessageId: randomUUID(),
    });
    stores.raw.exec('UPDATE bot_runs SET host_pid = 1 WHERE host_pid = 4242');

    await expect(conversations.reconcile()).resolves.toMatchObject({
      interruptedRuns: 1,
    });

    expect(
      stores.runRepo.findRun(task.conversationId, task.runId),
    ).toMatchObject({ state: 'interrupted', error: 'HOST_RESTARTED' });
    expect(stores.runRepo.countDelegationRuns({})).toBe(0);
  });
});
