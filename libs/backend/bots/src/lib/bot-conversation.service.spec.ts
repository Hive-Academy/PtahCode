import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MIGRATIONS,
  SqliteBotRepository,
  SqliteBotRunRepository,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import {
  BotsMessageResultSchema,
  BotsOpenResultSchema,
  BotsPromoteToSteerResultSchema,
  BotsRolloverResultSchema,
  BotsRunsResultSchema,
  BotsStartResultSchema,
  BotsStatusResultSchema,
  BotsStopResultSchema,
  BotsWithdrawResultSchema,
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

describe('BotConversationService', () => {
  let stores: ReturnType<typeof openSqlite>;

  beforeEach(() => {
    stores = openSqlite();
  });

  afterEach(() => {
    stores.raw.close();
  });

  it('start is get-or-create without starting a model turn, and status returns null before start', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, started } = createFakeHost();
    const service = createService(stores, host);
    try {
      const before = BotsStatusResultSchema.parse(
        await service.status({ botId: bot.id, workspaceRoot: ROOT }),
      );
      expect(before.conversation).toBeNull();

      const first = BotsStartResultSchema.parse(
        await service.start({ botId: bot.id, workspaceRoot: ROOT }),
      );
      const second = BotsStartResultSchema.parse(
        await service.start({ botId: bot.id, workspaceRoot: ROOT }),
      );
      expect(first.conversation.id).toBe(second.conversation.id);
      expect(first.conversation.phase).toBe('idle');
      expect(started).toHaveLength(0);
    } finally {
      service.dispose();
    }
  });

  it('enforces idempotency by clientMessageId, queue order, one active run, and slash command refusal', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, started, sent, emit } = createFakeHost();
    const service = createService(stores, host);
    try {
      await expect(
        service.message({
          botId: bot.id,
          workspaceRoot: ROOT,
          prompt: '/compact',
          clientMessageId: randomUUID(),
          mode: 'queue',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });

      const msg1Id = randomUUID();
      const first = BotsMessageResultSchema.parse(
        await service.message(
          {
            botId: bot.id,
            workspaceRoot: ROOT,
            prompt: 'Turn 1',
            clientMessageId: msg1Id,
            mode: 'queue',
          },
          'cli',
        ),
      );
      expect(first.run.state).toBe('running');
      expect(first.run.source).toBe('cli');
      expect(first.conversation.phase).toBe('working');

      // Duplicate clientMessageId while running returns same run without queueing.
      const dup = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Turn 1',
        clientMessageId: msg1Id,
        mode: 'if-idle',
      });
      expect(dup.run.id).toBe(first.run.id);

      // if-idle refuses when a turn is active.
      await expect(
        service.message({
          botId: bot.id,
          workspaceRoot: ROOT,
          prompt: 'Blocked idle',
          clientMessageId: randomUUID(),
          mode: 'if-idle',
        }),
      ).rejects.toMatchObject({ code: 'TURN_IN_FLIGHT' });

      const msg2 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Turn 2',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const msg3 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Turn 3',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      expect(msg3.conversation.activeRun?.id).toBe(first.run.id);
      expect(msg3.conversation.queued.map((r) => r.id)).toEqual([
        msg2.run.id,
        msg3.run.id,
      ]);

      // Settle turn 1 -> turn 2 runs next, then turn 3.
      const sessionId = started[0].tabId ? `sdk-${started[0].tabId}` : '';
      emit({
        type: 'turn-settled',
        sessionId,
        runId: first.run.id,
        outcome: 'completed',
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(sent.map((s) => s.prompt)).toEqual(['Turn 2']);

      emit({
        type: 'turn-settled',
        sessionId,
        runId: msg2.run.id,
        outcome: 'completed',
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(sent.map((s) => s.prompt)).toEqual(['Turn 2', 'Turn 3']);

      emit({
        type: 'turn-settled',
        sessionId,
        runId: msg3.run.id,
        outcome: 'completed',
      });
      const status = await service.status({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(status.conversation?.phase).toBe('idle');
    } finally {
      service.dispose();
    }
  });

  it('supports steer and stop end-to-end', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, sent } = createFakeHost();
    const service = createService(stores, host);
    try {
      // Steer when idle behaves as an ordinary message.
      const idleSteer = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'First',
        clientMessageId: randomUUID(),
        mode: 'steer',
      });
      expect(idleSteer.run.steersRunId).toBeNull();
      expect(idleSteer.run.state).toBe('running');

      const queued = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Queued behind',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });

      const steered = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Urgent steer',
        clientMessageId: randomUUID(),
        mode: 'steer',
      });
      expect(steered.run.steersRunId).toBe(idleSteer.run.id);
      expect(steered.run.state).toBe('running');
      expect(sent.map((s) => s.prompt)).toEqual(['Urgent steer']);

      const stopped = BotsStopResultSchema.parse(
        await service.stop({ botId: bot.id, workspaceRoot: ROOT }),
      );
      expect(stopped.stoppedRunId).toBe(steered.run.id);
      expect(stopped.cancelled.map((r) => r.id)).toEqual([queued.run.id]);
      expect(stopped.conversation.phase).toBe('idle');
    } finally {
      service.dispose();
    }
  });

  it('preserves queued messages in order through rollover success and failure, and surfaces rolloverPrompt at limit', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, sent, emit, setUsage } = createFakeHost();
    const service = createService(stores, host);
    try {
      const m1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Turn 1',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const oldSession = m1.conversation.activeLink?.sessionId;
      if (!oldSession) throw new Error('Expected session');
      emit({
        type: 'turn-settled',
        sessionId: oldSession,
        runId: m1.run.id,
        outcome: 'completed',
      });

      setUsage({ usedTokens: 200_000, limitTokens: 200_000 });
      const statusAtLimit = await service.status({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(statusAtLimit.conversation?.rolloverPrompt).toEqual({
        usedTokens: 200_000,
        limitTokens: 200_000,
      });

      // Defer summarize so we can queue 3 messages while rollover is in progress.
      let resolveSummary:
        ((value: { ok: true; text: string }) => void) | undefined;
      (host.summarize as jest.Mock).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSummary = resolve;
          }),
      );

      const rolloverPromise = service.rollover({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      await new Promise((r) => setTimeout(r, 5));

      const q1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Queued A',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const q2 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Queued B',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const q3 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Queued C',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      expect(q1.run.state).toBe('queued');
      expect(q3.conversation.phase).toBe('rolling-over');

      resolveSummary?.({ ok: true, text: 'Rolled over context' });
      const rolled = BotsRolloverResultSchema.parse(await rolloverPromise);
      expect(rolled.outcome).toBe('rolled-over');
      const newSession = rolled.conversation.activeLink?.sessionId;
      if (!newSession) throw new Error('Expected new session');
      expect(newSession).not.toBe(oldSession);

      // Drain queued messages one by one on the successor session.
      expect(sent.map((s) => [s.sessionId, s.prompt])).toEqual([
        [newSession, 'Queued A'],
      ]);
      emit({
        type: 'turn-settled',
        sessionId: newSession,
        runId: q1.run.id,
        outcome: 'completed',
      });
      await new Promise((r) => setTimeout(r, 10));
      emit({
        type: 'turn-settled',
        sessionId: newSession,
        runId: q2.run.id,
        outcome: 'completed',
      });
      await new Promise((r) => setTimeout(r, 10));
      emit({
        type: 'turn-settled',
        sessionId: newSession,
        runId: q3.run.id,
        outcome: 'completed',
      });

      expect(sent.map((s) => [s.sessionId, s.prompt])).toEqual([
        [newSession, 'Queued A'],
        [newSession, 'Queued B'],
        [newSession, 'Queued C'],
      ]);
    } finally {
      service.dispose();
    }
  });

  it('reconciles unsettled runs and stale rollovers on restart while leaving live-process runs and queued runs alone', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const conv = stores.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: ROOT,
    }).conversation;

    const deadRun = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Dead host run',
    });
    const claimed = stores.runRepo.claimNext({
      conversationId: conv.id,
      expectedRevision: 1,
      botRevision: 1,
      botName: bot.name,
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'ask',
          initialLevel: 'ask',
          allow: [],
          deny: [],
          hostDeny: ['execute_code'],
        },
      },
      hostPid: 999_999,
      hostStartedAt: 500,
      initialTabId: 'tab-dead',
    });
    if (claimed.status !== 'claimed') throw new Error('Expected claim');
    stores.runRepo.bindSession('tab-dead', 'sdk-dead');

    const queuedRun = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Queued stays queued',
    });

    // Seed a second bot with a live external host run and a third bot with a crashed rollover.
    const liveBot = makeBot({ id: randomUUID(), name: 'LiveOtherHost' });
    stores.botRepo.save(liveBot, null);
    const liveConv = stores.runRepo.openConversation({
      botId: liveBot.id,
      workspaceRoot: ROOT,
    }).conversation;
    enqueueOrThrow(stores.runRepo, {
      conversationId: liveConv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Live elsewhere',
    });
    stores.runRepo.claimNext({
      conversationId: liveConv.id,
      expectedRevision: 1,
      botRevision: 1,
      botName: liveBot.name,
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'ask',
          initialLevel: 'ask',
          allow: [],
          deny: [],
          hostDeny: [],
        },
      },
      hostPid: 888_888,
      hostStartedAt: 500,
      initialTabId: 'tab-live-elsewhere',
    });

    const crashBot = makeBot({ id: randomUUID(), name: 'CrashRollover' });
    stores.botRepo.save(crashBot, null);
    const crashConv = stores.runRepo.openConversation({
      botId: crashBot.id,
      workspaceRoot: ROOT,
    }).conversation;
    const crashRun = enqueueOrThrow(stores.runRepo, {
      conversationId: crashConv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Before crash',
    });
    const crashClaim = stores.runRepo.claimNext({
      conversationId: crashConv.id,
      expectedRevision: 1,
      botRevision: 1,
      botName: crashBot.name,
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'ask',
          initialLevel: 'ask',
          allow: [],
          deny: [],
          hostDeny: [],
        },
      },
      hostPid: 999_999,
      hostStartedAt: 500,
      initialTabId: 'tab-crash-old',
    });
    if (crashClaim.status !== 'claimed')
      throw new Error('Expected crash claim');
    stores.runRepo.settleRun({ runId: crashRun.id, state: 'completed' });
    stores.runRepo.beginRollover(crashConv.id, 'stale-tok', {
      pid: 999_999,
      startedAt: 500,
    });
    stores.runRepo.addCandidate({
      conversationId: crashConv.id,
      token: 'stale-tok',
      tabId: 'tab-crash-cand',
      predecessorLinkId: crashClaim.link.id,
      handoffSummary: 'partial',
    });
    stores.runRepo.bindSession('tab-crash-cand', 'sdk-crash-cand');

    const { host, started, ended } = createFakeHost({
      processAlive: (pid) => pid === 888_888,
    });
    const service = createService(stores, host);
    try {
      const reconciled = await service.reconcile();
      expect(reconciled).toEqual({
        interruptedRuns: 1,
        activeOtherHostRuns: 1,
        failedRollovers: 1,
      });
      // Queued run was NOT auto-started.
      expect(started).toHaveLength(0);
      const convSnap = stores.runRepo.findConversation(bot.id, ROOT);
      expect(convSnap?.activeRun).toBeNull();
      expect(convSnap?.queued.map((r) => r.id)).toEqual([queuedRun.id]);
      const deadHistory = stores.runRepo.listRuns({
        conversationId: conv.id,
      }).runs;
      expect(deadHistory.find((r) => r.id === deadRun.id)?.state).toBe(
        'interrupted',
      );
      expect(
        stores.runRepo.findConversation(liveBot.id, ROOT)?.activeRun,
      ).not.toBeNull();
      const crashSnap = stores.runRepo.findConversation(crashBot.id, ROOT);
      expect(crashSnap?.conversation.rolloverToken).toBeNull();
      expect(crashSnap?.activeLink?.id).toBe(crashClaim.link.id);
      expect(ended).toEqual(['sdk-crash-cand']);
    } finally {
      service.dispose();
    }
  });

  it('refuses second-provider and lane runtime bots with BOT_RUNTIME_UNSUPPORTED', async () => {
    const laneBot = makeBot({
      id: randomUUID(),
      runtime: {
        kind: 'lane',
        target: { kind: 'system', cli: 'codex' },
      },
    });
    const secondProviderBot = makeBot({
      id: randomUUID(),
      runtime: {
        kind: 'main',
        providerId: 'openrouter',
        model: 'anthropic/claude-sonnet-4',
      },
    });
    stores.botRepo.save(laneBot, null);
    stores.botRepo.save(secondProviderBot, null);
    const { host } = createFakeHost();
    const service = createService(stores, host);
    try {
      await expect(
        service.start({ botId: laneBot.id, workspaceRoot: ROOT }),
      ).rejects.toMatchObject({ code: 'BOT_RUNTIME_UNSUPPORTED' });
      await expect(
        service.message({
          botId: secondProviderBot.id,
          workspaceRoot: ROOT,
          prompt: 'Hi',
          clientMessageId: randomUUID(),
          mode: 'queue',
        }),
      ).rejects.toMatchObject({ code: 'BOT_RUNTIME_UNSUPPORTED' });
    } finally {
      service.dispose();
    }
  });

  it('preserves run history across rename, revision edits, and on-disk database reopen', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ptah-bot-conv-restart-'));
    const dbPath = join(dir, 'bots.db');
    let firstStores: ReturnType<typeof openSqlite> | undefined;
    let secondStores: ReturnType<typeof openSqlite> | undefined;
    try {
      firstStores = openSqlite(dbPath, true);
      const bot = makeBot({ name: 'OriginalName' });
      firstStores.botRepo.save(bot, null);
      const { host: h1, emit: emit1 } = createFakeHost();
      const s1 = createService(firstStores, h1);
      const r1 = await s1.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Before rename',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const r1SessionId = r1.conversation.activeLink?.sessionId;
      if (!r1SessionId) throw new Error('Expected session id');
      emit1({
        type: 'turn-settled',
        sessionId: r1SessionId,
        runId: r1.run.id,
        outcome: 'completed',
      });
      firstStores.botRepo.save(
        { ...bot, name: 'RenamedBot', revision: 2, updatedAt: 20_000 },
        1,
      );
      s1.dispose();
      firstStores.raw.close();

      secondStores = openSqlite(dbPath, false);
      const { host: h2 } = createFakeHost();
      const s2 = createService(secondStores, h2);
      const status = await s2.status({ botId: bot.id, workspaceRoot: ROOT });
      expect(status.conversation?.botName).toBe('RenamedBot');
      expect(status.conversation?.currentRevision).toBe(2);

      const page = BotsRunsResultSchema.parse(
        await s2.runs({ botId: bot.id, workspaceRoot: ROOT }),
      );
      expect(page.runs).toHaveLength(1);
      expect(page.runs[0].id).toBe(r1.run.id);
      expect(page.runs[0].revision).toBe(1);
      expect(page.runs[0].botName).toBe('OriginalName');
      s2.dispose();
    } finally {
      secondStores?.raw.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recovers missed turn-settled on status() via isTurnActive', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, setTurnActive } = createFakeHost({ turnActive: true });
    const service = createService(stores, host);
    try {
      const m1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Run',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      expect(m1.run.state).toBe('running');
      setTurnActive(false);

      const status = await service.status({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(status.conversation?.phase).toBe('idle');
      expect(status.conversation?.activeRun).toBeNull();
      const runs = await service.runs({ botId: bot.id, workspaceRoot: ROOT });
      expect(runs.runs[0].state).toBe('interrupted');
    } finally {
      service.dispose();
    }
  });

  it('fences config-reinit session-ended callbacks so newly claimed run N+1 is never settled interrupted', async () => {
    const bot = makeBot({ instructions: 'Rev 1' });
    stores.botRepo.save(bot, null);
    const { host, started, sent, emit } = createFakeHost();
    (host.retireForRevision as jest.Mock).mockImplementationOnce(
      async (tabId, sessionId, retirementId) => {
        // Simulate real config-reinit end callback firing during retirement.
        emit({
          type: 'session-ended',
          tabId,
          sessionId,
          reason: 'config-reinit',
          retirementId,
        });
      },
    );
    const service = createService(stores, host);
    try {
      const r1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Turn 1',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const sessionId = `sdk-${started[0].tabId}`;
      emit({
        type: 'turn-settled',
        sessionId,
        runId: r1.run.id,
        outcome: 'completed',
      });

      stores.botRepo.save(
        {
          ...bot,
          revision: 2,
          instructions: 'Rev 2 updated',
          updatedAt: 20_000,
        },
        1,
      );

      // Queue second message; also test delayed async config-reinit event right after send.
      const r2 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Turn 2',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      expect(r2.run.state).toBe('running');
      expect(r2.run.revision).toBe(2);
      expect(sent).toHaveLength(1);
      expect(sent[0].runId).toBe(r2.run.id);
    } finally {
      service.dispose();
    }
  });

  it('runs lazy once-per-host reconcile before serving CLI operations and preserves live foreign rollover tokens', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const conv = stores.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: ROOT,
    }).conversation;
    const crashedRun = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'cli',
      prompt: 'Crashed CLI run',
    });
    stores.runRepo.claimNext({
      conversationId: conv.id,
      expectedRevision: 1,
      botRevision: 1,
      botName: bot.name,
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'ask',
          initialLevel: 'ask',
          allow: [],
          deny: [],
          hostDeny: [],
        },
      },
      hostPid: 999_999,
      hostStartedAt: 100,
      initialTabId: 'tab-cli-crash',
    });
    const queuedRun = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'cli',
      prompt: 'Queued after crash',
    });

    // Seed a second conversation with an active rollover owned by a live process (even without isRolloverOwnerAlive).
    const liveRolloverBot = makeBot({ id: randomUUID(), name: 'LiveRollover' });
    stores.botRepo.save(liveRolloverBot, null);
    const liveConv = stores.runRepo.openConversation({
      botId: liveRolloverBot.id,
      workspaceRoot: ROOT,
    }).conversation;
    const liveBaseRun = enqueueOrThrow(stores.runRepo, {
      conversationId: liveConv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Base run',
    });
    stores.runRepo.claimNext({
      conversationId: liveConv.id,
      expectedRevision: 1,
      botRevision: 1,
      botName: liveRolloverBot.name,
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'ask',
          initialLevel: 'ask',
          allow: [],
          deny: [],
          hostDeny: [],
        },
      },
      hostPid: 777_777,
      hostStartedAt: 100,
      initialTabId: 'tab-live-roll',
    });
    stores.runRepo.settleRun({ runId: liveBaseRun.id, state: 'completed' });
    stores.runRepo.beginRollover(liveConv.id, 'live-owner-tok', {
      pid: 777_777,
      startedAt: 100,
    });

    const { host, started } = createFakeHost({
      processAlive: (pid) => pid === 777_777,
      // Explicitly omit isRolloverOwnerAlive to prove process liveness alone protects the live rollover.
    });
    const listUnsettledSpy = jest.spyOn(stores.runRepo, 'listUnsettledRuns');
    const cliService = createService(stores, host);
    try {
      // First operation is status() without an explicit reconcile() call.
      const st = await cliService.status({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(st.conversation?.phase).toBe('idle');
      expect(st.conversation?.activeRun).toBeNull();
      expect(st.conversation?.queued.map((r) => r.id)).toEqual([queuedRun.id]);
      expect(started).toHaveLength(0);

      const history = await cliService.runs({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(history.runs.find((r) => r.id === crashedRun.id)?.state).toBe(
        'interrupted',
      );

      // Live foreign rollover token must NOT be cleared.
      expect(
        stores.runRepo.findConversation(liveRolloverBot.id, ROOT)?.conversation
          .rolloverToken,
      ).toBe('live-owner-tok');

      // Subsequent lazy operation within the throttle window reuses the recent scan (still 1 scan total).
      expect(listUnsettledSpy).toHaveBeenCalledTimes(1);

      // Explicit reconcile() forces a fresh scan and still preserves live foreign rollover tokens.
      await cliService.reconcile();
      expect(listUnsettledSpy).toHaveBeenCalledTimes(2);
      expect(
        stores.runRepo.findConversation(liveRolloverBot.id, ROOT)?.conversation
          .rolloverToken,
      ).toBe('live-owner-tok');
    } finally {
      cliService.dispose();
    }
  });

  it('repairs a foreign owner that was alive in the first pass after it dies, and coalesces concurrent reconciles', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const conv = stores.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: ROOT,
    }).conversation;
    const foreignRun = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Foreign run',
    });
    stores.runRepo.claimNext({
      conversationId: conv.id,
      expectedRevision: 1,
      botRevision: 1,
      botName: bot.name,
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'ask',
          initialLevel: 'ask',
          allow: [],
          deny: [],
          hostDeny: [],
        },
      },
      hostPid: 555_555,
      hostStartedAt: 100,
      initialTabId: 'tab-foreign',
    });

    let foreignAlive = true;
    let releaseProbe: (() => void) | undefined;
    let blockFirstProbe = true;
    const processAlive = jest.fn(async (pid: number) => {
      if (pid === 555_555 && blockFirstProbe) {
        blockFirstProbe = false;
        await new Promise<void>((resolve) => {
          releaseProbe = resolve;
        });
      }
      return pid === 555_555 && foreignAlive;
    });
    const { host } = createFakeHost({ processAlive });
    const listUnsettledSpy = jest.spyOn(stores.runRepo, 'listUnsettledRuns');
    const service = createService(stores, host, { now: stores.now });
    try {
      // Concurrent status + runs + reconcile coalesce onto a single in-flight scan.
      const p1 = service.status({ botId: bot.id, workspaceRoot: ROOT });
      const p2 = service.runs({ botId: bot.id, workspaceRoot: ROOT });
      const p3 = service.reconcile();
      await new Promise((r) => setTimeout(r, 5));
      releaseProbe?.();
      const [s1, r1, rec1] = await Promise.all([p1, p2, p3]);
      expect(listUnsettledSpy).toHaveBeenCalledTimes(1);
      expect(rec1.activeOtherHostRuns).toBe(1);
      expect(s1.conversation?.activeRun?.id).toBe(foreignRun.id);
      expect(r1.runs.find((r) => r.id === foreignRun.id)?.state).toBe(
        'starting',
      );

      // Foreign owner crashes later. Within 5s, lazy status() is throttled; after 5s, status() repairs it.
      foreignAlive = false;
      const throttled = await service.status({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(listUnsettledSpy).toHaveBeenCalledTimes(1);
      expect(throttled.conversation?.activeRun?.id).toBe(foreignRun.id);

      stores.advance(5_000);
      const afterThrottle = await service.status({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(listUnsettledSpy).toHaveBeenCalledTimes(2);
      expect(afterThrottle.conversation?.activeRun).toBeNull();
      expect(afterThrottle.conversation?.phase).toBe('idle');

      // Message path also repairs an expired foreign run on a later pass.
      const secondRun = enqueueOrThrow(stores.runRepo, {
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'Second foreign run',
      });
      stores.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: {
          schemaVersion: 1,
          runtime: 'claude-sdk',
          providerId: 'claude-cli',
          model: 'claude-sonnet-4-6',
          skills: [],
          memoryScope: { kind: 'private' },
          policy: {
            mode: 'ask',
            initialLevel: 'ask',
            allow: [],
            deny: [],
            hostDeny: [],
          },
        },
        hostPid: 555_555,
        hostStartedAt: 100,
        initialTabId: 'tab-foreign-2',
      });
      foreignAlive = true;
      await service.reconcile();
      expect(listUnsettledSpy).toHaveBeenCalledTimes(3);
      expect(stores.runRepo.findConversation(bot.id, ROOT)?.activeRun?.id).toBe(
        secondRun.id,
      );

      foreignAlive = false;
      stores.advance(5_000);
      const msgResult = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Take over after foreign crash',
        clientMessageId: randomUUID(),
        mode: 'if-idle',
      });
      expect(listUnsettledSpy).toHaveBeenCalledTimes(4);
      expect(msgResult.run.prompt).toBe('Take over after foreign crash');
    } finally {
      service.dispose();
    }
  });

  it('rejects concurrent if-idle atomically, checks main provider on busy submission, retires late failed candidate bind, and sanitizes run errors', async () => {
    const bot = makeBot({
      runtime: {
        kind: 'main',
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
      },
    });
    stores.botRepo.save(bot, null);
    const { host, started, ended, emit } = createFakeHost();
    const logger = { debug: jest.fn() };
    const service = createService(stores, host, { logger });
    try {
      // Concurrent if-idle requests: one succeeds, the other gets TURN_IN_FLIGHT.
      let releaseFirstResolve!: () => void;
      (host.resolve as jest.Mock).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseFirstResolve = () =>
              resolve({
                ok: true as const,
                runtime: 'claude-sdk' as const,
                providerId: 'claude-cli',
                model: 'claude-sonnet-4-6',
                hostDeny: ['execute_code'],
              });
          }),
      );
      const p1 = service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'First idle',
        clientMessageId: randomUUID(),
        mode: 'if-idle',
      });
      await new Promise((r) => setTimeout(r, 5));
      const p2 = service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Second idle',
        clientMessageId: randomUUID(),
        mode: 'if-idle',
      });
      releaseFirstResolve();
      const results = await Promise.allSettled([p1, p2]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find((r) => r.status === 'rejected') as
        PromiseRejectedResult | undefined;
      expect(rejected?.reason).toMatchObject({ code: 'TURN_IN_FLIGHT' });

      // While busy, switching bot to a mismatched main provider rejects busy submission.
      stores.botRepo.save(
        {
          ...bot,
          revision: 2,
          runtime: {
            kind: 'main',
            providerId: 'openrouter',
            model: 'anthropic/claude-sonnet-4',
          },
          updatedAt: 20_000,
        },
        1,
      );
      await expect(
        service.message({
          botId: bot.id,
          workspaceRoot: ROOT,
          prompt: 'Queued onto unsupported provider',
          clientMessageId: randomUUID(),
          mode: 'queue',
        }),
      ).rejects.toMatchObject({ code: 'BOT_RUNTIME_UNSUPPORTED' });

      // Run error containing a local path must be logged and sanitized to public code.
      const sessionId = `sdk-${started[0].tabId}`;
      emit({
        type: 'turn-settled',
        sessionId,
        runId: started[0].runId,
        outcome: 'failed',
        error: 'EACCES: permission denied /home/alice/secret/key',
      });
      const runs = await service.runs({ botId: bot.id, workspaceRoot: ROOT });
      expect(runs.runs[0].state).toBe('failed');
      expect(runs.runs[0].error).toBe('PROVIDER_SESSION_RUNTIME_FAILED');
      expect(runs.runs[0].error).not.toContain('/home/alice');
      expect(logger.debug).toHaveBeenCalled();

      // Late session-bound for a failed candidate link retires the leaked session.
      const latestSnap = stores.runRepo.findConversation(bot.id, ROOT);
      if (!latestSnap?.activeLink) {
        throw new Error('Expected activeLink for late session-bound test');
      }
      const conv = latestSnap.conversation;
      const activeLink = latestSnap.activeLink;
      stores.botRepo.save(
        {
          ...bot,
          revision: 3,
          runtime: { kind: 'default' },
          updatedAt: 30_000,
        },
        2,
      );
      stores.runRepo.beginRollover(conv.id, 'tok-late', {
        pid: 4242,
        startedAt: 10_000,
      });
      stores.runRepo.addCandidate({
        conversationId: conv.id,
        token: 'tok-late',
        tabId: 'tab-failed-late',
        predecessorLinkId: activeLink.id,
        handoffSummary: 'summary',
      });
      stores.runRepo.failRollover(conv.id, 'tok-late', 'Timed out.');
      emit({
        type: 'session-bound',
        tabId: 'tab-failed-late',
        sessionId: 'sdk-leaked-late',
      });
      await new Promise((r) => setTimeout(r, 5));
      expect(ended).toContain('sdk-leaked-late');
    } finally {
      service.dispose();
    }
  });

  it('M2: failed rollover after instruction edit uses new instructions on next ordinary message', async () => {
    const bot = makeBot({ instructions: 'Revision 1 instructions.' });
    stores.botRepo.save(bot, null);
    const { host, started, sent, emit } = createFakeHost();
    const service = createService(stores, host);
    (host.start as jest.Mock)
      .mockImplementationOnce(async (input) => {
        started.push(input);
        return { started: true as const, sessionId: `sdk-${input.tabId}` };
      })
      .mockResolvedValueOnce({
        started: false,
        code: 'PROVIDER_SESSION_UNAVAILABLE',
        reason: 'Kickoff failed',
      });
    try {
      const m1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'First message',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      expect(started[0].systemPrompt).toContain('Revision 1 instructions.');
      const sessionId = `sdk-${started[0].tabId}`;
      emit({
        type: 'turn-settled',
        sessionId,
        runId: m1.run.id,
        outcome: 'completed',
      });

      // Edit instructions to rev 2 and roll over (kickoff fails, keeping old link)
      stores.botRepo.save(
        {
          ...bot,
          revision: 2,
          instructions: 'Revision 2 instructions.',
          updatedAt: 20_000,
        },
        1,
      );
      const rolled = await service.rollover({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(rolled.outcome).toBe('kept');
      expect(host.retireForRevision).toHaveBeenCalledWith(
        expect.any(String),
        sessionId,
      );

      // Next normal message after failed kickoff must carry Revision 2 instructions.
      await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Normal message after failed kickoff',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      expect(sent.at(-1)?.systemPrompt).toContain('Revision 2 instructions.');
    } finally {
      service.dispose();
    }
  });

  it('M4: logs background dispatchNext failures without unhandledRejection and handles paused contention benignly', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const rejections: unknown[] = [];
    const onUnhandled = (reason: unknown) => rejections.push(reason);
    process.on('unhandledRejection', onUnhandled);

    const { host, emit } = createFakeHost();
    const logger = { debug: jest.fn() };
    const service = createService(stores, host, { logger });
    try {
      const first = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Run 1',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const second = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Run 2',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const sessionId = first.conversation.activeLink?.sessionId;
      if (!sessionId) throw new Error('Expected sessionId');

      let releaseResolve!: () => void;
      let resolvePaused!: () => void;
      const paused = new Promise<void>((r) => {
        resolvePaused = r;
      });
      const origResolve = host.resolve;
      (host.resolve as jest.Mock).mockImplementationOnce(async (input) => {
        resolvePaused();
        await new Promise<void>((r) => {
          releaseResolve = r;
        });
        return origResolve(input);
      });

      // Settle Run 1 so handleHostEvent triggers background void dispatchNext for Run 2
      emit({
        type: 'turn-settled',
        sessionId,
        runId: first.run.id,
        outcome: 'completed',
      });
      await paused;

      // Second host claims Run 2 while background resolution is paused
      const convId = first.conversation.id;
      const claim2 = stores.runRepo.claimNext({
        conversationId: convId,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: {
          schemaVersion: 1,
          runtime: 'claude-sdk',
          providerId: 'claude-cli',
          model: 'claude-sonnet-4-6',
          skills: [],
          memoryScope: { kind: 'private' },
          policy: {
            mode: 'ask',
            initialLevel: 'ask',
            allow: [],
            deny: [],
            hostDeny: [],
          },
        },
        hostPid: 9876,
        hostStartedAt: 5555,
      });
      expect(claim2.status).toBe('claimed');
      expect(claim2.status === 'claimed' && claim2.run.id).toBe(second.run.id);

      releaseResolve();
      await new Promise((r) => setTimeout(r, 20));
      expect(rejections).toHaveLength(0);

      // Also verify an unexpected error in background dispatchNext is caught and logged
      stores.runRepo.settleRun({ runId: second.run.id, state: 'completed' });
      const third = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Run 3',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const fourth = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Run 4',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const findSpy = jest
        .spyOn(stores.runRepo, 'findConversationById')
        .mockImplementationOnce(() => {
          throw new Error('Synthetic DB read failure');
        });
      emit({
        type: 'turn-settled',
        sessionId,
        runId: third.run.id,
        outcome: 'completed',
      });
      await new Promise((r) => setTimeout(r, 20));
      findSpy.mockRestore();
      expect(rejections).toHaveLength(0);
      expect(logger.debug).toHaveBeenCalledWith(
        expect.stringContaining('Background bot dispatch failed'),
      );
      expect(fourth.run.state).toBe('queued');
    } finally {
      process.off('unhandledRejection', onUnhandled);
      service.dispose();
    }
  });

  it('N1: second Stop retries failed rollover retirement and cancels queued work on confirmation or late settlement', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, emit } = createFakeHost();
    const service = createService(stores, host);
    try {
      const m1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Turn 1',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const sessionId = m1.conversation.activeLink?.sessionId;
      if (!sessionId) throw new Error('Expected session');
      emit({
        type: 'turn-settled',
        sessionId,
        runId: m1.run.id,
        outcome: 'completed',
      });

      (host.summarize as jest.Mock).mockImplementationOnce(
        () => new Promise(() => undefined),
      );
      (host.interruptTurn as jest.Mock).mockResolvedValueOnce(false);
      (host.end as jest.Mock).mockRejectedValueOnce(
        new Error('Retire failed once'),
      );

      const rolloverPromise = service.rollover({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      await new Promise((r) => setTimeout(r, 10));

      const queued = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Queued while rolling over',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      expect(queued.run.state).toBe('queued');

      // First Stop rejects because retirement failed; token and queued work stay intact.
      await expect(
        service.stop({ botId: bot.id, workspaceRoot: ROOT }),
      ).rejects.toMatchObject({ code: 'BOT_ACTIVE_WORK' });
      const rollRes = await rolloverPromise;
      expect(rollRes.outcome).toBe('kept');
      expect(rollRes.conversation.phase).toBe('rolling-over');
      expect(rollRes.conversation.queued.map((r) => r.id)).toEqual([
        queued.run.id,
      ]);

      // Second Stop retries retirement, succeeds, clears rolloverToken, and cancels queued work.
      const secondStop = await service.stop({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(secondStop.conversation.phase).toBe('idle');
      expect(secondStop.cancelled.map((r) => r.id)).toEqual([queued.run.id]);
    } finally {
      service.dispose();
    }
  });

  it('N1: late terminal settlement after Stop with failed retirement cancels queued work per Stop intent', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, sent, emit } = createFakeHost();
    const service = createService(stores, host);
    try {
      const m1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Turn 1',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const sessionId = m1.conversation.activeLink?.sessionId;
      if (!sessionId) throw new Error('Expected session');
      emit({
        type: 'turn-settled',
        sessionId,
        runId: m1.run.id,
        outcome: 'completed',
      });

      (host.summarize as jest.Mock).mockImplementationOnce(
        () => new Promise(() => undefined),
      );
      (host.interruptTurn as jest.Mock).mockResolvedValueOnce(false);
      (host.end as jest.Mock).mockRejectedValueOnce(new Error('Retire failed'));

      const rolloverPromise = service.rollover({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      await new Promise((r) => setTimeout(r, 10));

      const queued = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Queued should be cancelled on late ack',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      await expect(
        service.stop({ botId: bot.id, workspaceRoot: ROOT }),
      ).rejects.toMatchObject({ code: 'BOT_ACTIVE_WORK' });
      await rolloverPromise;

      const sentBefore = sent.length;
      emit({
        type: 'session-ended',
        sessionId,
        reason: 'parent-stop',
      });
      await new Promise((r) => setTimeout(r, 15));

      const statusAfter = await service.status({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(statusAfter.conversation?.phase).toBe('idle');
      expect(statusAfter.conversation?.queued).toEqual([]);
      expect(sent).toHaveLength(sentBefore);
      const history = await service.runs({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(history.runs.find((r) => r.id === queued.run.id)?.state).toBe(
        'cancelled',
      );
    } finally {
      service.dispose();
    }
  });

  it('N3: Stop cancels rollover still in initial provider resolution without launching later', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, started, emit } = createFakeHost();
    const service = createService(stores, host);
    try {
      const m1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Turn 1',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const sessionId = m1.conversation.activeLink?.sessionId;
      if (!sessionId) throw new Error('Expected session');
      emit({
        type: 'turn-settled',
        sessionId,
        runId: m1.run.id,
        outcome: 'completed',
      });

      let resolveProvider!: (
        res: Awaited<ReturnType<BotSessionHostPort['resolve']>>,
      ) => void;
      (host.resolve as jest.Mock).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveProvider = resolve;
          }),
      );
      const rolloverPromise = service.rollover({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      await new Promise((r) => setTimeout(r, 10));

      const stopped = await service.stop({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(stopped.conversation.phase).toBe('idle');
      const rolled = await rolloverPromise;
      expect(rolled.outcome).toBe('kept');
      expect(rolled.reason).toBe('Stopped by user.');

      resolveProvider({
        ok: true,
        runtime: 'claude-sdk',
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
        hostDeny: ['execute_code'],
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(host.summarize).not.toHaveBeenCalled();
      expect(started).toHaveLength(1);
    } finally {
      service.dispose();
    }
  });

  it('N4: retires summary-only query before next same-revision ordinary message after failed kickoff', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, sent, emit } = createFakeHost();
    const service = createService(stores, host);
    (host.start as jest.Mock)
      .mockImplementationOnce(async (input) => ({
        started: true as const,
        sessionId: `sdk-${input.tabId}`,
      }))
      .mockResolvedValueOnce({
        started: false,
        code: 'PROVIDER_SESSION_UNAVAILABLE',
        reason: 'Kickoff failed',
      });
    try {
      const m1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Turn 1',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const sessionId = m1.conversation.activeLink?.sessionId;
      if (!sessionId) throw new Error('Expected session');
      emit({
        type: 'turn-settled',
        sessionId,
        runId: m1.run.id,
        outcome: 'completed',
      });

      const rolled = await service.rollover({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(rolled.outcome).toBe('kept');

      await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Ordinary same-revision message after failed kickoff',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      expect(host.retireForRevision).toHaveBeenCalledWith(
        expect.any(String),
        sessionId,
        expect.any(String),
      );
      expect(sent.at(-1)?.config.policy.noTools).toBeUndefined();
    } finally {
      service.dispose();
    }
  });

  it('M3: crash after steering reservation recovers on duplicate clientMessageId retry via service.message without double-enqueue or double-interrupt', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const conv = stores.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: ROOT,
    }).conversation;

    const deadRun = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Dead host active turn',
    });
    const claimed = stores.runRepo.claimNext({
      conversationId: conv.id,
      expectedRevision: 1,
      botRevision: 1,
      botName: bot.name,
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'ask',
          initialLevel: 'ask',
          allow: [],
          deny: [],
          hostDeny: [],
        },
      },
      hostPid: 999_999,
      hostStartedAt: 1000,
      initialTabId: 'tab-dead-steer',
    });
    if (claimed.status !== 'claimed') throw new Error('Expected claim');
    stores.runRepo.bindSession(claimed.link.tabId, 'sdk-dead-steer');
    stores.runRepo.markRunning(deadRun.id);

    const ordinary = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Ordinary follow-up before steer',
    });
    const steerClientId = randomUUID();
    const reservedSteer = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: steerClientId,
      mode: 'queue',
      source: 'ui',
      prompt: 'Reserved steer before crash',
      steersRunId: deadRun.id,
    });

    const { host, sent } = createFakeHost({
      processAlive: (pid) => pid !== 999_999,
    });
    const service = createService(stores, host);
    try {
      const retried = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Reserved steer before crash',
        clientMessageId: steerClientId,
        mode: 'steer',
      });
      expect(retried.run.id).toBe(reservedSteer.id);
      expect(retried.run.state).toBe('running');
      expect(host.interruptTurn).not.toHaveBeenCalled();
      expect(sent.map((s) => s.runId)).toEqual([reservedSteer.id]);
      expect(retried.conversation.queued.map((r) => r.id)).toEqual([
        ordinary.id,
      ]);
      expect(
        stores.runRepo
          .listRuns({ conversationId: conv.id })
          .runs.filter((r) => r.clientMessageId === steerClientId),
      ).toHaveLength(1);
    } finally {
      service.dispose();
    }
  });

  it('N1 residue: service.stop retries failed rollover release without repeating retirement and cancels queued runs only after release succeeds', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, emit } = createFakeHost();
    (host.start as jest.Mock)
      .mockImplementationOnce(async (input) => ({
        started: true as const,
        sessionId: `sdk-${input.tabId}`,
      }))
      .mockResolvedValueOnce({
        started: false,
        code: 'PROVIDER_SESSION_UNAVAILABLE',
        reason: 'Kickoff failed',
      });

    const service = createService(stores, host);
    const origFailRollover = stores.runRepo.failRollover.bind(stores.runRepo);
    const failRolloverSpy = jest
      .spyOn(stores.runRepo, 'failRollover')
      .mockImplementationOnce(() => {
        throw new Error('SQLITE_BUSY');
      });

    try {
      const m1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Initial turn',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const sessionId = m1.conversation.activeLink?.sessionId;
      if (!sessionId) throw new Error('Expected session');
      emit({
        type: 'turn-settled',
        sessionId,
        runId: m1.run.id,
        outcome: 'completed',
      });

      const queued = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Queued before rollover',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      // Complete m1 first? Actually queued ran because m1 already settled; start a new active run?
      // Wait: queued became active when m1 settled, so settle queued first to make conversation idle,
      // then enqueue a queued run during rollover.
      emit({
        type: 'turn-settled',
        sessionId,
        runId: queued.run.id,
        outcome: 'completed',
      });

      const rolloverPromise = service.rollover({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      const duringRollover = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Queued during rollover',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });

      const rolled = await rolloverPromise;
      expect(rolled.outcome).toBe('kept');
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).not.toBeNull();
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.queued.map((r) => r.id),
      ).toEqual([duringRollover.run.id]);

      (host.end as jest.Mock).mockClear();
      const stopped = await service.stop({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(host.end).not.toHaveBeenCalled();
      expect(failRolloverSpy).toHaveBeenCalledTimes(2);
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).toBeNull();
      expect(stopped.cancelled.map((r) => r.id)).toEqual([
        duringRollover.run.id,
      ]);
      expect(stopped.conversation.phase).toBe('idle');
    } finally {
      failRolloverSpy.mockImplementation(origFailRollover);
      failRolloverSpy.mockRestore();
      service.dispose();
    }
  });

  it('Major 1: service.message does not dispatch a failed steer after failQueuedRun write failure, commits rejection on completion, and handles duplicate retry', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, emit, started, sent } = createFakeHost();
    const service = createService(stores, host);
    const origFailQueued = stores.runRepo.failQueuedRun.bind(stores.runRepo);
    let failWrites = true;
    const failSpy = jest
      .spyOn(stores.runRepo, 'failQueuedRun')
      .mockImplementation((runId, errorCode) => {
        if (failWrites) {
          throw new Error('SQLITE_BUSY');
        }
        return origFailQueued(runId, errorCode);
      });

    try {
      const m1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Active turn',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const sessionId = m1.conversation.activeLink?.sessionId;
      if (!sessionId) throw new Error('Expected session');

      (host.interruptTurn as jest.Mock).mockResolvedValueOnce(false);
      const steerClientId = randomUUID();
      await expect(
        service.message({
          botId: bot.id,
          workspaceRoot: ROOT,
          prompt: 'Rejected steer prompt',
          clientMessageId: steerClientId,
          mode: 'steer',
        }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });

      failWrites = false;
      emit({
        type: 'turn-settled',
        sessionId,
        runId: m1.run.id,
        outcome: 'completed',
      });
      await new Promise((resolve) => setTimeout(resolve, 20));

      const retry = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Rejected steer prompt',
        clientMessageId: steerClientId,
        mode: 'steer',
      });
      expect(retry.run.state).toBe('failed');
      expect(retry.run.error).toBe('BOT_ACTIVE_WORK');
      expect(started.map((s) => s.prompt)).toEqual(['Active turn']);
      expect(sent).toHaveLength(0);
    } finally {
      failSpy.mockImplementation(origFailQueued);
      failSpy.mockRestore();
      service.dispose();
    }
  });

  it('Major 2: preserves natural completed outcome when completion arrives before deferred interrupt resolves false and runs older follow-up first', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, emit, started, sent } = createFakeHost();
    const service = createService(stores, host);

    try {
      const m1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'First active turn',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const sessionId = m1.conversation.activeLink?.sessionId;
      if (!sessionId) throw new Error('Expected session');

      const olderFollowUp = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Older ordinary follow-up',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });

      let resolveInterrupt: ((value: boolean) => void) | undefined;
      (host.interruptTurn as jest.Mock).mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveInterrupt = resolve;
          }),
      );

      const steerPromise = service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Steering message',
        clientMessageId: randomUUID(),
        mode: 'steer',
      });

      // Wait until interruptTurn has been invoked and is pending.
      for (let i = 0; i < 20 && !resolveInterrupt; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      expect(resolveInterrupt).toBeDefined();

      // Natural completion arrives while interruptTurn is still pending.
      emit({
        type: 'turn-settled',
        sessionId,
        runId: m1.run.id,
        outcome: 'completed',
      });

      resolveInterrupt?.(false);
      const steerResult = await steerPromise;

      const history = stores.runRepo.listRuns({
        conversationId: m1.conversation.id,
      }).runs;
      const targetRow = history.find((r) => r.id === m1.run.id);
      expect(targetRow?.state).toBe('completed');
      expect(targetRow?.error).toBeNull();

      // Older ordinary follow-up runs BEFORE the steering run.
      expect(started.map((s) => s.runId)).toEqual([m1.run.id]);
      expect(sent.map((s) => s.runId)).toEqual([olderFollowUp.run.id]);
      expect(steerResult.conversation.activeRun?.id).toBe(olderFollowUp.run.id);
      expect(steerResult.conversation.queued.map((r) => r.id)).toEqual([
        steerResult.run.id,
      ]);

      // Once older follow-up completes, steering run executes next.
      emit({
        type: 'turn-settled',
        sessionId,
        runId: olderFollowUp.run.id,
        outcome: 'completed',
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sent.map((s) => s.runId)).toEqual([
        olderFollowUp.run.id,
        steerResult.run.id,
      ]);
    } finally {
      service.dispose();
    }
  });

  it('Major 2: preserves natural failed outcome during deferred interrupt and runs older follow-up first, while recording steered when interrupted arrives', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, emit, started, sent } = createFakeHost();
    const service = createService(stores, host);

    try {
      const m1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Turn that fails naturally',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const sessionId = m1.conversation.activeLink?.sessionId;
      if (!sessionId) throw new Error('Expected session');

      const olderFollowUp = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Older follow-up after failure',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });

      let resolveInterrupt: ((value: boolean) => void) | undefined;
      (host.interruptTurn as jest.Mock).mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveInterrupt = resolve;
          }),
      );

      const steerPromise = service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Steer during failing turn',
        clientMessageId: randomUUID(),
        mode: 'steer',
      });
      for (let i = 0; i < 20 && !resolveInterrupt; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }

      emit({
        type: 'turn-settled',
        sessionId,
        runId: m1.run.id,
        outcome: 'failed',
        errorCode: 'PROVIDER_SESSION_RUNTIME_FAILED',
      });
      resolveInterrupt?.(false);
      const steerResult = await steerPromise;

      const afterFailure = stores.runRepo
        .listRuns({ conversationId: m1.conversation.id })
        .runs.find((r) => r.id === m1.run.id);
      expect(afterFailure?.state).toBe('failed');
      expect(afterFailure?.error).toBe('PROVIDER_SESSION_RUNTIME_FAILED');
      expect(started.map((s) => s.runId)).toEqual([m1.run.id]);
      expect(sent.map((s) => s.runId)).toEqual([olderFollowUp.run.id]);

      // Complete olderFollowUp so steerResult becomes active, then verify real interrupt ack sets steered.
      emit({
        type: 'turn-settled',
        sessionId,
        runId: olderFollowUp.run.id,
        outcome: 'completed',
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sent.map((s) => s.runId)).toEqual([
        olderFollowUp.run.id,
        steerResult.run.id,
      ]);

      const queuedBeforeAck = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Ordinary while steerResult active',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });

      let resolveAckInterrupt: ((value: boolean) => void) | undefined;
      (host.interruptTurn as jest.Mock).mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveAckInterrupt = resolve;
          }),
      );
      const winningSteerPromise = service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Winning steer',
        clientMessageId: randomUUID(),
        mode: 'steer',
      });
      for (let i = 0; i < 20 && !resolveAckInterrupt; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }

      emit({
        type: 'turn-settled',
        sessionId,
        runId: steerResult.run.id,
        outcome: 'interrupted',
        errorCode: 'SESSION_ENDED',
      });
      resolveAckInterrupt?.(true);
      const winningSteer = await winningSteerPromise;

      const steeredRow = stores.runRepo
        .listRuns({ conversationId: m1.conversation.id })
        .runs.find((r) => r.id === steerResult.run.id);
      expect(steeredRow?.state).toBe('steered');
      expect(steeredRow?.error).toBeNull();
      expect(winningSteer.conversation.activeRun?.id).toBe(winningSteer.run.id);
      expect(winningSteer.conversation.queued.map((r) => r.id)).toEqual([
        queuedBeforeAck.run.id,
      ]);
    } finally {
      service.dispose();
    }
  });

  it('Major 1: status retries pending pre-launch cancelled preparation and unblocks subsequent message dispatch', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, started } = createFakeHost();
    const service = new BotConversationService({
      botRepository: stores.botRepo,
      runRepository: stores.runRepo,
      workspaceAuthorization: { authorize: async () => ROOT },
      sessionHost: host,
      hostPid: 123,
      hostStartedAt: 1000,
    });

    (host.start as jest.Mock).mockImplementationOnce(
      (input: Parameters<BotSessionHostPort['start']>[0]) =>
        new Promise((resolve) => {
          input.signal?.addEventListener('abort', () => {
            resolve({
              started: false,
              code: 'SESSION_ENDED',
              reason: 'Cancelled before launch',
              confirmedNotDelivered: true,
            });
          });
        }),
    );

    const origSettle = stores.runRepo.settleRun.bind(stores.runRepo);
    let settleAttempt = 0;
    const settleSpy = jest
      .spyOn(stores.runRepo, 'settleRun')
      .mockImplementation((input) => {
        settleAttempt += 1;
        // Fail both dispatch write and stop retry write.
        if (settleAttempt <= 2) {
          throw new Error('SQLITE_BUSY');
        }
        return origSettle(input);
      });

    try {
      const msgPromise = service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Cancelled during prep',
        clientMessageId: randomUUID(),
        mode: 'if-idle',
      });
      await new Promise((resolve) => setTimeout(resolve, 10));

      await expect(
        service.stop({ botId: bot.id, workspaceRoot: ROOT }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });
      const firstResult = await msgPromise;
      expect(firstResult.run.state).toBe('starting');

      const repaired = await service.status({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(repaired.conversation?.phase).toBe('idle');
      expect(repaired.conversation?.activeRun).toBeNull();

      const next = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Follow-up after status repair',
        clientMessageId: randomUUID(),
        mode: 'if-idle',
      });
      expect(next.run.state).toBe('running');
      expect(started.map((s) => s.runId)).toEqual([next.run.id]);
    } finally {
      settleSpy.mockImplementation(origSettle);
      settleSpy.mockRestore();
      service.dispose();
    }
  });

  it('Minor 2: retried Stop after failed pending cancellation write settles under pump lock and returns stoppedRunId', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, started } = createFakeHost();
    const service = new BotConversationService({
      botRepository: stores.botRepo,
      runRepository: stores.runRepo,
      workspaceAuthorization: { authorize: async () => ROOT },
      sessionHost: host,
      hostPid: 123,
      hostStartedAt: 1000,
    });

    (host.start as jest.Mock).mockImplementationOnce(
      (input: Parameters<BotSessionHostPort['start']>[0]) =>
        new Promise((resolve) => {
          input.signal?.addEventListener('abort', () => {
            resolve({
              started: false,
              code: 'SESSION_ENDED',
              reason: 'Cancelled before launch',
              confirmedNotDelivered: true,
            });
          });
        }),
    );

    const origSettle = stores.runRepo.settleRun.bind(stores.runRepo);
    let settleAttempt = 0;
    const settleSpy = jest
      .spyOn(stores.runRepo, 'settleRun')
      .mockImplementation((input) => {
        settleAttempt += 1;
        // Fail both dispatch write and first service.stop retry write.
        if (settleAttempt <= 2) {
          throw new Error('SQLITE_BUSY');
        }
        return origSettle(input);
      });

    try {
      const msgPromise = service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Cancelled before launch',
        clientMessageId: randomUUID(),
        mode: 'if-idle',
      });
      await new Promise((resolve) => setTimeout(resolve, 10));

      await expect(
        service.stop({ botId: bot.id, workspaceRoot: ROOT }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });
      const firstResult = await msgPromise;
      expect(firstResult.run.state).toBe('starting');

      const retriedStop = await service.stop({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(retriedStop.stoppedRunId).toBe(firstResult.run.id);
      expect(retriedStop.conversation.phase).toBe('idle');
      expect(retriedStop.conversation.activeRun).toBeNull();
      expect(host.retireUnboundSession).not.toHaveBeenCalled();

      const runs = await service.runs({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      const settledRow = runs.runs.find((r) => r.id === firstResult.run.id);
      expect(settledRow?.state).toBe('stopped');
      expect(settledRow?.startedAt).toBeNull();

      const next = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Next message after retried stop',
        clientMessageId: randomUUID(),
        mode: 'if-idle',
      });
      expect(next.run.state).toBe('running');
      expect(started.map((s) => s.runId)).toEqual([next.run.id]);
    } finally {
      settleSpy.mockImplementation(origSettle);
      settleSpy.mockRestore();
      service.dispose();
    }
  });

  it('Major 1 (Defect A): maps both host interrupted and stopped outcomes during steering to steered ahead of older queued work', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, emit, sent } = createFakeHost();
    const service = createService(stores, host);

    try {
      // Case 1: production user-stop interrupt reports outcome 'stopped' while steering.
      const m1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Active turn 1',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const sessionId = m1.conversation.activeLink?.sessionId;
      if (!sessionId) throw new Error('Expected session');

      const older1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Older follow-up 1',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });

      let resolveStopInterrupt: ((value: boolean) => void) | undefined;
      (host.interruptTurn as jest.Mock).mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveStopInterrupt = resolve;
          }),
      );
      const steer1Promise = service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Steer with stopped outcome',
        clientMessageId: randomUUID(),
        mode: 'steer',
      });
      for (let i = 0; i < 20 && !resolveStopInterrupt; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }

      emit({
        type: 'turn-settled',
        sessionId,
        runId: m1.run.id,
        outcome: 'stopped',
      });
      resolveStopInterrupt?.(true);
      const steer1 = await steer1Promise;

      const m1Row = stores.runRepo.findRun(m1.conversation.id, m1.run.id);
      expect(m1Row?.state).toBe('steered');
      expect(steer1.conversation.activeRun?.id).toBe(steer1.run.id);
      expect(sent.map((s) => s.runId)).toEqual([steer1.run.id]);
      expect(steer1.conversation.queued.map((r) => r.id)).toEqual([
        older1.run.id,
      ]);

      // Case 2: outcome 'interrupted' during steering also maps to 'steered' ahead of older1.
      let resolveIntInterrupt: ((value: boolean) => void) | undefined;
      (host.interruptTurn as jest.Mock).mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveIntInterrupt = resolve;
          }),
      );
      const steer2Promise = service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Steer with interrupted outcome',
        clientMessageId: randomUUID(),
        mode: 'steer',
      });
      for (let i = 0; i < 20 && !resolveIntInterrupt; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }

      emit({
        type: 'turn-settled',
        sessionId,
        runId: steer1.run.id,
        outcome: 'interrupted',
        errorCode: 'SESSION_ENDED',
      });
      resolveIntInterrupt?.(true);
      const steer2 = await steer2Promise;

      const steer1Row = stores.runRepo.findRun(
        m1.conversation.id,
        steer1.run.id,
      );
      expect(steer1Row?.state).toBe('steered');
      expect(steer1Row?.error).toBeNull();
      expect(steer2.conversation.activeRun?.id).toBe(steer2.run.id);
      expect(sent.map((s) => s.runId)).toEqual([steer1.run.id, steer2.run.id]);
      expect(steer2.conversation.queued.map((r) => r.id)).toEqual([
        older1.run.id,
      ]);
    } finally {
      service.dispose();
    }
  });

  it('Major 1 (Defect A): explicit Stop during steering settles target as stopped and cancels reserved steer without dispatching', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, emit, sent } = createFakeHost();
    const service = createService(stores, host);

    try {
      const m1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Active turn',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const sessionId = m1.conversation.activeLink?.sessionId;
      if (!sessionId) throw new Error('Expected session');

      let resolveInterrupt: ((value: boolean) => void) | undefined;
      (host.interruptTurn as jest.Mock).mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveInterrupt = resolve;
          }),
      );
      const steerPromise = service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Steer interrupted by explicit Stop',
        clientMessageId: randomUUID(),
        mode: 'steer',
      });
      for (let i = 0; i < 20 && !resolveInterrupt; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }

      // User explicitly clicks Stop while steer interrupt is pending.
      const stopPromise = service.stop({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      emit({
        type: 'turn-settled',
        sessionId,
        runId: m1.run.id,
        outcome: 'stopped',
      });
      resolveInterrupt?.(true);

      const [steerResult, stopResult] = await Promise.all([
        steerPromise,
        stopPromise,
      ]);

      const m1Row = stores.runRepo.findRun(m1.conversation.id, m1.run.id);
      const steerRow = stores.runRepo.findRun(
        m1.conversation.id,
        steerResult.run.id,
      );
      expect(m1Row?.state).toBe('stopped');
      expect(steerRow?.state).toBe('cancelled');
      expect(stopResult.cancelled.map((r) => r.id)).toEqual([
        steerResult.run.id,
      ]);
      expect(stopResult.conversation.phase).toBe('idle');
      expect(sent).toHaveLength(0);
    } finally {
      service.dispose();
    }
  });

  it('Major 2 (Defect B): live peer service sharing SQLite does not claim or send a locally rejected steer while host A stays alive', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, emit, sent } = createFakeHost({
      processAlive: (pid) => pid === 1001 || pid === 2002,
    });
    const serviceA = new BotConversationService({
      botRepository: stores.botRepo,
      runRepository: stores.runRepo,
      workspaceAuthorization: { authorize: async () => ROOT },
      sessionHost: host,
      hostPid: 1001,
      hostStartedAt: 1000,
    });
    const serviceB = new BotConversationService({
      botRepository: stores.botRepo,
      runRepository: stores.runRepo,
      workspaceAuthorization: { authorize: async () => ROOT },
      sessionHost: host,
      hostPid: 2002,
      hostStartedAt: 2000,
    });

    const origFailQueued = stores.runRepo.failQueuedRun.bind(stores.runRepo);
    let failWrites = true;
    const failSpy = jest
      .spyOn(stores.runRepo, 'failQueuedRun')
      .mockImplementation((runId, errorCode) => {
        if (failWrites) {
          throw new Error('SQLITE_BUSY');
        }
        return origFailQueued(runId, errorCode);
      });

    try {
      const m1 = await serviceA.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Active on A',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const sessionId = m1.conversation.activeLink?.sessionId;
      if (!sessionId) throw new Error('Expected session');

      (host.interruptTurn as jest.Mock).mockResolvedValueOnce(false);
      const steerClientId = randomUUID();
      await expect(
        serviceA.message({
          botId: bot.id,
          workspaceRoot: ROOT,
          prompt: 'Locally rejected steer',
          clientMessageId: steerClientId,
          mode: 'steer',
        }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });

      failWrites = false;
      emit({
        type: 'turn-settled',
        sessionId,
        runId: m1.run.id,
        outcome: 'failed',
        errorCode: 'PROVIDER_SESSION_RUNTIME_FAILED',
      });
      await new Promise((resolve) => setTimeout(resolve, 20));

      // Live peer B opens/starts the conversation with an empty local pending set.
      const startedB = await serviceB.start({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(startedB.conversation.activeRun).toBeNull();
      expect(sent).toHaveLength(0);
    } finally {
      failSpy.mockImplementation(origFailQueued);
      failSpy.mockRestore();
      serviceA.dispose();
      serviceB.dispose();
    }
  });

  it('M3 Finding 1: host turn-settled event during steer atomically confirms the tracked steer reservation so peer B cannot run older work or fail explicit claim', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const {
      host: hostA,
      emit: emitA,
      sent: sentA,
    } = createFakeHost({
      processAlive: (pid) => pid === 1001 || pid === 2002,
    });
    const {
      host: hostB,
      emit: emitB,
      sent: sentB,
    } = createFakeHost({
      processAlive: (pid) => pid === 1001 || pid === 2002,
    });
    const serviceA = new BotConversationService({
      botRepository: stores.botRepo,
      runRepository: stores.runRepo,
      workspaceAuthorization: { authorize: async () => ROOT },
      sessionHost: hostA,
      hostPid: 1001,
      hostStartedAt: 1000,
    });
    const serviceB = new BotConversationService({
      botRepository: stores.botRepo,
      runRepository: stores.runRepo,
      workspaceAuthorization: { authorize: async () => ROOT },
      sessionHost: hostB,
      hostPid: 2002,
      hostStartedAt: 2000,
    });

    let failRejectWrites = true;
    const origFailQueued = stores.runRepo.failQueuedRun.bind(stores.runRepo);
    const failSpy = jest
      .spyOn(stores.runRepo, 'failQueuedRun')
      .mockImplementation((runId, errorCode) => {
        if (failRejectWrites) {
          throw new Error('SQLITE_BUSY');
        }
        return origFailQueued(runId, errorCode);
      });

    try {
      const m1 = await serviceA.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Active turn on A',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });
      const sessionId = m1.conversation.activeLink?.sessionId;
      if (!sessionId) throw new Error('Expected session');

      // Also verify an earlier rejected steer on the same target remains held when the later steer confirms.
      (hostA.interruptTurn as jest.Mock).mockResolvedValueOnce(false);
      const rejectedClientId = randomUUID();
      await expect(
        serviceA.message({
          botId: bot.id,
          workspaceRoot: ROOT,
          prompt: 'Earlier rejected steer',
          clientMessageId: rejectedClientId,
          mode: 'steer',
        }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });

      const rejectedRowBefore = stores.runRepo.findRunByClientMessageId(
        m1.conversation.id,
        rejectedClientId,
      );
      expect(rejectedRowBefore?.steerPending).toBe(true);

      const older = await serviceA.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Older follow-up',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });

      let resolveInterrupt: ((value: boolean) => void) | undefined;
      (hostA.interruptTurn as jest.Mock).mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveInterrupt = resolve;
          }),
      );
      const steerClientId = randomUUID();
      const steerPromise = serviceA.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Live steer',
        clientMessageId: steerClientId,
        mode: 'steer',
      });
      for (let i = 0; i < 20 && !resolveInterrupt; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }

      emitA({
        type: 'turn-settled',
        sessionId,
        runId: m1.run.id,
        outcome: 'stopped',
      });

      // Immediately after the host event (BEFORE interruptTurn resolves):
      // m1 must be 'steered', the active steer reservation must already have steerPending=false,
      // and the earlier rejected steer must STILL have steerPending=true.
      const m1AfterEvent = stores.runRepo.findRun(
        m1.conversation.id,
        m1.run.id,
      );
      const steerAfterEvent = stores.runRepo.findRunByClientMessageId(
        m1.conversation.id,
        steerClientId,
      );
      const rejectedAfterEvent = stores.runRepo.findRunByClientMessageId(
        m1.conversation.id,
        rejectedClientId,
      );
      expect(m1AfterEvent?.state).toBe('steered');
      expect(steerAfterEvent?.steerPending).toBe(false);
      expect(rejectedAfterEvent?.steerPending).toBe(true);

      // Host B opens/starts BEFORE A's interrupt resolves: B must claim the steer, NOT the older follow-up!
      const startedB = await serviceB.start({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(startedB.conversation.activeRun?.id).toBe(steerAfterEvent?.id);
      expect(sentA).toHaveLength(0);
      expect(sentB.map((s) => s.runId)).toEqual([steerAfterEvent?.id]);
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.queued.map((r) => r.id),
      ).toEqual([rejectedRowBefore?.id, older.run.id]);

      resolveInterrupt?.(true);
      await steerPromise;

      // Case 2: outcome 'interrupted' on B's active run + peer A claim attempt by explicit id right after turn-settled event.
      const steerRowId = steerAfterEvent?.id;
      if (!steerRowId) throw new Error('Expected steer row id');
      let resolveInterrupt2: ((value: boolean) => void) | undefined;
      (hostB.interruptTurn as jest.Mock).mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveInterrupt2 = resolve;
          }),
      );
      const steer2ClientId = randomUUID();
      const steer2Promise = serviceB.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Second steer for explicit claim',
        clientMessageId: steer2ClientId,
        mode: 'steer',
      });
      for (let i = 0; i < 20 && !resolveInterrupt2; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }

      emitB({
        type: 'turn-settled',
        sessionId,
        runId: steerRowId,
        outcome: 'interrupted',
        errorCode: 'SESSION_ENDED',
      });

      const steer2AfterEvent = stores.runRepo.findRunByClientMessageId(
        m1.conversation.id,
        steer2ClientId,
      );
      if (!steer2AfterEvent) throw new Error('Expected steer2 row');
      expect(steer2AfterEvent.steerPending).toBe(false);

      // Explicit-id claim attempt on steer2 by peer A immediately after the event succeeds.
      const explicitClaim = stores.runRepo.claimNext({
        conversationId: m1.conversation.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: {
          schemaVersion: 1,
          runtime: 'claude-sdk',
          providerId: 'claude-cli',
          model: 'claude-sonnet-4-6',
          skills: [],
          memoryScope: { kind: 'private' },
          policy: {
            mode: 'ask',
            initialLevel: 'ask',
            allow: [],
            deny: [],
            hostDeny: [],
          },
        },
        hostPid: 1001,
        hostStartedAt: 1000,
        linkId: m1.conversation.activeLink?.id,
        expectedRunId: steer2AfterEvent.id,
      });
      expect(explicitClaim.status).toBe('claimed');
      if (explicitClaim.status === 'claimed') {
        expect(explicitClaim.run.id).toBe(steer2AfterEvent.id);
      }

      resolveInterrupt2?.(true);
      await steer2Promise;
    } finally {
      failRejectWrites = false;
      failSpy.mockImplementation(origFailQueued);
      failSpy.mockRestore();
      serviceA.dispose();
      serviceB.dispose();
    }
  });

  it('M3 Finding 2: recovers in-process when confirmSteer throws once during steer on BotConversationService', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, sent } = createFakeHost();
    const service = createService(stores, host);

    const origConfirm = stores.runRepo.confirmSteer.bind(stores.runRepo);
    const confirmSpy = jest
      .spyOn(stores.runRepo, 'confirmSteer')
      .mockImplementationOnce(() => {
        throw new Error('SQLITE_BUSY');
      });

    try {
      const m1 = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Active turn',
        clientMessageId: randomUUID(),
        mode: 'queue',
      });

      (host.interruptTurn as jest.Mock).mockResolvedValueOnce(true);
      const steerClientId = randomUUID();
      await expect(
        service.message({
          botId: bot.id,
          workspaceRoot: ROOT,
          prompt: 'Steer hitting transient confirm failure',
          clientMessageId: steerClientId,
          mode: 'steer',
        }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });

      confirmSpy.mockImplementation(origConfirm);

      // Recovery via start() in the same process without repeating interruptTurn.
      const recovered = await service.start({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      const m1After = stores.runRepo.findRun(m1.conversation.id, m1.run.id);
      const steerAfter = stores.runRepo.findRunByClientMessageId(
        m1.conversation.id,
        steerClientId,
      );
      expect(m1After?.state).toBe('steered');
      expect(steerAfter?.steerPending).toBe(false);
      expect(recovered.conversation.activeRun?.id).toBe(steerAfter?.id);
      expect(sent.map((s) => s.runId)).toEqual([steerAfter?.id]);
      expect(host.interruptTurn).toHaveBeenCalledTimes(1);
    } finally {
      confirmSpy.mockImplementation(origConfirm);
      confirmSpy.mockRestore();
      service.dispose();
    }
  });

  it('S3: refuses queued message when Stop completes while resolveForClaim is deferred, while non-overlapping and subsequent messages still work', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, started, sent, emit } = createFakeHost();

    let resolveClaim:
      ((val: Awaited<ReturnType<typeof host.resolve>>) => void) | null = null;
    (host.resolve as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveClaim = resolve;
        }),
    );

    const service = createService(stores, host);
    try {
      const refusedClientId = randomUUID();
      const messagePromise = service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Delayed queued message',
        clientMessageId: refusedClientId,
        mode: 'queue',
      });

      while (resolveClaim === null) {
        await new Promise((r) => setTimeout(r, 5));
      }

      // Stop starts and completes while resolveForClaim is still pending.
      const stopResult = await service.stop({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(stopResult.stoppedRunId).toBeNull();
      expect(stopResult.cancelled).toEqual([]);

      // Now resolve the deferred host resolution.
      const finishClaim = resolveClaim as (
        val: Awaited<ReturnType<typeof host.resolve>>,
      ) => void;
      finishClaim({
        ok: true as const,
        runtime: 'claude-sdk' as const,
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
        hostDeny: ['execute_code'],
      });

      await expect(messagePromise).rejects.toMatchObject({
        code: 'SESSION_ENDED',
        message: 'Stopped by the user before the message started.',
      });

      const conv = stores.runRepo.findConversation(bot.id, ROOT);
      expect(conv).not.toBeNull();
      if (!conv) throw new Error('Expected conversation');
      expect(
        stores.runRepo.findRunByClientMessageId(
          conv.conversation.id,
          refusedClientId,
        ),
      ).toBeNull();
      expect(started).toHaveLength(0);
      expect(sent).toHaveLength(0);

      // A second message after Stop works normally.
      const afterStopClientId = randomUUID();
      const second = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Message after Stop',
        clientMessageId: afterStopClientId,
        mode: 'queue',
      });
      expect(
        stores.runRepo.findRunByClientMessageId(
          conv.conversation.id,
          afterStopClientId,
        )?.id,
      ).toBe(second.run.id);
      expect(second.run.state).toBe('running');
      expect(started).toHaveLength(1);

      // A message not overlapping a Stop also works normally.
      emit({
        type: 'session-bound',
        tabId: started[0].tabId,
        sessionId: `sdk-${started[0].tabId}`,
      });
      emit({
        type: 'turn-settled',
        tabId: started[0].tabId,
        sessionId: `sdk-${started[0].tabId}`,
        runId: second.run.id,
        outcome: 'completed',
      });
      const thirdClientId = randomUUID();
      const third = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Non-overlapping message',
        clientMessageId: thirdClientId,
        mode: 'queue',
      });
      expect(
        stores.runRepo.findRunByClientMessageId(
          conv.conversation.id,
          thirdClientId,
        )?.id,
      ).toBe(third.run.id);
      expect(third.run.state).toBe('running');
      expect(sent).toHaveLength(1);
    } finally {
      service.dispose();
    }
  });

  it('S3: refuses steer message when Stop completes while resolveForClaim is deferred, while subsequent steer works', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, started, sent, emit } = createFakeHost();
    const service = createService(stores, host);

    try {
      // Start an active turn first.
      const initialClientId = randomUUID();
      const active = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Initial active turn',
        clientMessageId: initialClientId,
        mode: 'queue',
      });
      expect(active.run.state).toBe('running');
      expect(started).toHaveLength(1);
      emit({
        type: 'session-bound',
        tabId: started[0].tabId,
        sessionId: `sdk-${started[0].tabId}`,
      });

      // Defer resolveForClaim for the incoming steer.
      let resolveClaim:
        ((val: Awaited<ReturnType<typeof host.resolve>>) => void) | null = null;
      (host.resolve as jest.Mock).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveClaim = resolve;
          }),
      );

      const refusedSteerClientId = randomUUID();
      const steerPromise = service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Delayed steer message',
        clientMessageId: refusedSteerClientId,
        mode: 'steer',
      });

      while (resolveClaim === null) {
        await new Promise((r) => setTimeout(r, 5));
      }

      // Stop starts and completes while resolveForClaim is still pending.
      const stopResult = await service.stop({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(stopResult.stoppedRunId).toBe(active.run.id);
      expect(host.interruptTurn).toHaveBeenCalledTimes(1);

      const finishClaim = resolveClaim as (
        val: Awaited<ReturnType<typeof host.resolve>>,
      ) => void;
      finishClaim({
        ok: true as const,
        runtime: 'claude-sdk' as const,
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
        hostDeny: ['execute_code'],
      });

      await expect(steerPromise).rejects.toMatchObject({
        code: 'SESSION_ENDED',
        message: 'Stopped by the user before the message started.',
      });

      expect(
        stores.runRepo.findRunByClientMessageId(
          active.conversation.id,
          refusedSteerClientId,
        ),
      ).toBeNull();
      expect(host.interruptTurn).toHaveBeenCalledTimes(1);
      expect(started).toHaveLength(1);
      expect(sent).toHaveLength(0);

      // Existing-id lookup on the stopped initial run still works.
      const existingLookup = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Initial active turn',
        clientMessageId: initialClientId,
        mode: 'queue',
      });
      expect(existingLookup.run.id).toBe(active.run.id);
      expect(existingLookup.run.state).toBe('stopped');

      // A second message (steer mode when idle) after Stop works normally.
      const postStopClientId = randomUUID();
      const postStop = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Post-stop steer',
        clientMessageId: postStopClientId,
        mode: 'steer',
      });
      expect(
        stores.runRepo.findRunByClientMessageId(
          active.conversation.id,
          postStopClientId,
        )?.id,
      ).toBe(postStop.run.id);
      expect(postStop.run.state).toBe('running');
      expect(sent).toHaveLength(1);
    } finally {
      service.dispose();
    }
  });
});

describe('BotConversationService — run-scoped settle and idle end', () => {
  let stores: ReturnType<typeof openSqlite>;

  beforeEach(() => {
    stores = openSqlite();
  });

  afterEach(() => {
    stores.raw.close();
  });

  async function startRun(
    service: BotConversationService,
    botId: string,
    prompt: string,
  ) {
    return service.message({
      botId,
      workspaceRoot: ROOT,
      prompt,
      clientMessageId: randomUUID(),
      mode: 'queue',
    });
  }

  const settle = () => new Promise((r) => setTimeout(r, 15));

  it('settles nothing for a turn-settled event without a run id or with another run id', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, started, emit } = createFakeHost();
    const service = createService(stores, host);
    try {
      const first = await startRun(service, bot.id, 'Turn 1');
      const queued = await startRun(service, bot.id, 'Turn 2');
      const sessionId = `sdk-${started[0].tabId}`;

      emit({ type: 'turn-settled', sessionId, outcome: 'completed' });
      emit({
        type: 'turn-settled',
        sessionId,
        runId: queued.run.id,
        outcome: 'completed',
      });
      await settle();

      const status = await service.status({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(status.conversation?.activeRun?.id).toBe(first.run.id);
      expect(status.conversation?.activeRun?.state).toBe('running');
      expect(status.conversation?.queued.map((r) => r.id)).toEqual([
        queued.run.id,
      ]);
      expect(host.send).not.toHaveBeenCalled();
      expect(host.retireForRevision).not.toHaveBeenCalled();
    } finally {
      service.dispose();
    }
  });

  it('ends the live query when the settled run leaves nothing queued', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, started, emit } = createFakeHost();
    const service = createService(stores, host);
    try {
      const first = await startRun(service, bot.id, 'Only turn');
      const tabId = started[0].tabId;
      const sessionId = `sdk-${tabId}`;

      emit({
        type: 'turn-settled',
        sessionId,
        runId: first.run.id,
        outcome: 'completed',
      });
      await settle();

      expect(host.retireForRevision).toHaveBeenCalledTimes(1);
      expect(host.retireForRevision).toHaveBeenCalledWith(
        tabId,
        sessionId,
        expect.any(String),
      );

      // The fenced end never settles the next run, which resumes by id.
      const retirementId = (host.retireForRevision as jest.Mock).mock
        .calls[0][2] as string;
      const next = await startRun(service, bot.id, 'Next turn');
      expect(next.run.state).toBe('running');
      emit({
        type: 'session-ended',
        sessionId,
        reason: 'config-reinit',
        retirementId,
      });
      const status = await service.status({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(status.conversation?.activeRun?.id).toBe(next.run.id);
      expect(host.send).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId, runId: next.run.id }),
      );
    } finally {
      service.dispose();
    }
  });

  it('sends a steer as its own claimed run and passes that run id', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, emit, started } = createFakeHost();
    const service = createService(stores, host);
    try {
      const first = await startRun(service, bot.id, 'Long turn');
      emit({
        type: 'session-bound',
        tabId: started[0].tabId,
        sessionId: `sdk-${started[0].tabId}`,
      });
      const steer = await service.message({
        botId: bot.id,
        workspaceRoot: ROOT,
        prompt: 'Change course',
        clientMessageId: randomUUID(),
        mode: 'steer',
      });

      expect(host.interruptTurn).toHaveBeenCalledTimes(1);
      expect(steer.run.id).not.toBe(first.run.id);
      expect(steer.run.state).toBe('running');
      expect(host.send).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: 'Change course',
          runId: steer.run.id,
        }),
      );
      const runs = await service.runs({ botId: bot.id, workspaceRoot: ROOT });
      expect(runs.runs.find((r) => r.id === first.run.id)?.state).toBe(
        'steered',
      );
    } finally {
      service.dispose();
    }
  });

  it('keeps the live query when another run is queued', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, started, emit } = createFakeHost();
    const service = createService(stores, host);
    try {
      const first = await startRun(service, bot.id, 'Turn 1');
      const second = await startRun(service, bot.id, 'Turn 2');
      const sessionId = `sdk-${started[0].tabId}`;

      emit({
        type: 'turn-settled',
        sessionId,
        runId: first.run.id,
        outcome: 'completed',
      });
      await settle();

      expect(host.send).toHaveBeenCalledWith(
        expect.objectContaining({ runId: second.run.id }),
      );
      expect(host.retireForRevision).not.toHaveBeenCalled();
    } finally {
      service.dispose();
    }
  });
});

describe('BotConversationService chat router operations', () => {
  let stores: ReturnType<typeof openSqlite>;

  beforeEach(() => {
    stores = openSqlite();
  });

  afterEach(() => {
    stores.raw.close();
  });

  const flushEvents = () => new Promise((r) => setTimeout(r, 0));

  function countRuns(conversationId: string): number {
    const row = stores.raw
      .prepare('SELECT COUNT(*) AS n FROM bot_runs WHERE conversation_id = ?')
      .get(conversationId) as { n: number };
    return Number(row.n);
  }

  function countActiveLinks(conversationId: string): number {
    const row = stores.raw
      .prepare(
        "SELECT COUNT(*) AS n FROM bot_session_links WHERE conversation_id = ? AND state = 'active'",
      )
      .get(conversationId) as { n: number };
    return Number(row.n);
  }

  async function sendQueued(
    service: BotConversationService,
    botId: string,
    prompt: string,
  ) {
    return service.message({
      botId,
      workspaceRoot: ROOT,
      prompt,
      clientMessageId: randomUUID(),
      mode: 'queue',
    });
  }

  it('opens the bot tab idempotently with one active link and no turn', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host } = createFakeHost();
    const service = createService(stores, host);
    try {
      const first = BotsOpenResultSchema.parse(
        await service.open({ botId: bot.id, workspaceRoot: ROOT }),
      );
      expect(first.conversation.activeLink?.tabId).toBe(first.tabId);
      expect(first.conversation.activeLink?.sessionId).toBeNull();
      expect(first.conversation.phase).toBe('idle');
      const second = await service.open({ botId: bot.id, workspaceRoot: ROOT });
      expect(second.tabId).toBe(first.tabId);
      expect(second.conversation.id).toBe(first.conversation.id);
      expect(countActiveLinks(first.conversation.id)).toBe(1);
      expect(countRuns(first.conversation.id)).toBe(0);
      expect(host.start).not.toHaveBeenCalled();
      expect(host.send).not.toHaveBeenCalled();
    } finally {
      service.dispose();
    }
  });

  it('starts the first turn on the tab that open created', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, started } = createFakeHost();
    const service = createService(stores, host);
    try {
      const opened = await service.open({ botId: bot.id, workspaceRoot: ROOT });
      const sent = await sendQueued(service, bot.id, 'Hello');
      expect(started.map((s) => s.tabId)).toEqual([opened.tabId]);
      expect(sent.conversation.activeLink?.id).toBe(
        opened.conversation.activeLink?.id,
      );
      expect(sent.conversation.activeLink?.sessionId).toBe(
        `sdk-${opened.tabId}`,
      );
      expect(countActiveLinks(opened.conversation.id)).toBe(1);
      const reopened = await service.open({
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      expect(reopened.tabId).toBe(opened.tabId);
    } finally {
      service.dispose();
    }
  });

  it('shows the current bot state in each snapshot', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host } = createFakeHost();
    const service = createService(stores, host);
    const scope = { botId: bot.id, workspaceRoot: ROOT };
    const state = async () =>
      BotsStatusResultSchema.parse(await service.status(scope)).conversation
        ?.botState;
    try {
      const started = await service.start(scope);
      expect(started.conversation.botState).toBe('enabled');

      const disabled = { ...bot, revision: bot.revision + 1, enabled: false };
      stores.botRepo.save(disabled, bot.revision);
      expect(await state()).toBe('disabled');

      stores.botRepo.save(
        {
          ...disabled,
          revision: disabled.revision + 1,
          archivedAt: 3000,
          updatedAt: 3000,
        },
        disabled.revision,
      );
      expect(await state()).toBe('archived');
    } finally {
      service.dispose();
    }
  });

  it('refuses to open an archived bot', async () => {
    const bot = makeBot({
      archivedAt: 2000,
      updatedAt: 2000,
      enabled: false,
    });
    stores.botRepo.save(bot, null);
    const { host } = createFakeHost();
    const service = createService(stores, host);
    try {
      await expect(
        service.open({ botId: bot.id, workspaceRoot: ROOT }),
      ).rejects.toMatchObject({ code: 'BOT_ARCHIVED' });
      expect(stores.runRepo.findConversation(bot.id, ROOT)).toBeNull();
    } finally {
      service.dispose();
    }
  });

  it('withdraws only a queued run of this conversation', async () => {
    const bot = makeBot();
    const otherBot = makeBot();
    stores.botRepo.save(bot, null);
    stores.botRepo.save(otherBot, null);
    const { host } = createFakeHost();
    const service = createService(stores, host);
    try {
      const first = await sendQueued(service, bot.id, 'First');
      const second = await sendQueued(service, bot.id, 'Second');
      expect(second.run.state).toBe('queued');
      await sendQueued(service, otherBot.id, 'Other first');
      const otherQueued = await sendQueued(service, otherBot.id, 'Other next');

      const foreign = BotsWithdrawResultSchema.parse(
        await service.withdraw({
          botId: bot.id,
          workspaceRoot: ROOT,
          runId: otherQueued.run.id,
        }),
      );
      expect(foreign.withdrawn).toBe(false);
      expect(
        stores.runRepo.findRun(otherQueued.conversation.id, otherQueued.run.id)
          ?.state,
      ).toBe('queued');

      const started = await service.withdraw({
        botId: bot.id,
        workspaceRoot: ROOT,
        runId: first.run.id,
      });
      expect(started.withdrawn).toBe(false);
      expect(started.conversation.activeRun?.id).toBe(first.run.id);

      const withdrawn = await service.withdraw({
        botId: bot.id,
        workspaceRoot: ROOT,
        runId: second.run.id,
      });
      expect(withdrawn.withdrawn).toBe(true);
      expect(withdrawn.conversation.queued).toEqual([]);
      expect(
        stores.runRepo.findRun(second.conversation.id, second.run.id)?.state,
      ).toBe('cancelled');

      const again = await service.withdraw({
        botId: bot.id,
        workspaceRoot: ROOT,
        runId: second.run.id,
      });
      expect(again.withdrawn).toBe(false);
    } finally {
      service.dispose();
    }
  });

  it('promotes a queued run to the steering run with the same id', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, sent } = createFakeHost();
    const service = createService(stores, host);
    try {
      const first = await sendQueued(service, bot.id, 'First');
      const earlier = await sendQueued(service, bot.id, 'Earlier');
      const later = await sendQueued(service, bot.id, 'Later');
      const before = countRuns(first.conversation.id);

      const result = BotsPromoteToSteerResultSchema.parse(
        await service.promoteToSteer({
          botId: bot.id,
          workspaceRoot: ROOT,
          runId: later.run.id,
        }),
      );
      expect(result.promoted).toBe(true);
      expect(host.interruptTurn).toHaveBeenCalledTimes(1);
      expect(sent.map((s) => s.prompt)).toEqual(['Later']);
      expect(sent[0]?.runId).toBe(later.run.id);
      expect(result.conversation.activeRun?.id).toBe(later.run.id);
      expect(result.conversation.activeRun?.steersRunId).toBe(first.run.id);
      expect(result.conversation.queued.map((r) => r.id)).toEqual([
        earlier.run.id,
      ]);
      expect(
        stores.runRepo.findRun(first.conversation.id, first.run.id)?.state,
      ).toBe('steered');
      expect(countRuns(first.conversation.id)).toBe(before);

      const again = await service.promoteToSteer({
        botId: bot.id,
        workspaceRoot: ROOT,
        runId: later.run.id,
      });
      expect(again.promoted).toBe(false);
      const missing = await service.promoteToSteer({
        botId: bot.id,
        workspaceRoot: ROOT,
        runId: randomUUID(),
      });
      expect(missing.promoted).toBe(false);
      expect(host.interruptTurn).toHaveBeenCalledTimes(1);
    } finally {
      service.dispose();
    }
  });

  it('sends the requested run, not the queue head, when no run is active', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, sent } = createFakeHost();
    const service = createService(stores, host);
    try {
      const first = await sendQueued(service, bot.id, 'First');
      const a = await sendQueued(service, bot.id, 'A');
      const b = await sendQueued(service, bot.id, 'B');
      // The active turn ended failed: the queue [A, B] stays idle.
      stores.runRepo.settleRun({
        runId: first.run.id,
        state: 'failed',
        error: 'PROVIDER_SESSION_RUNTIME_FAILED',
      });

      const result = await service.promoteToSteer({
        botId: bot.id,
        workspaceRoot: ROOT,
        runId: b.run.id,
      });
      expect(result.promoted).toBe(true);
      expect(host.interruptTurn).not.toHaveBeenCalled();
      expect(sent.map((s) => s.runId)).toEqual([b.run.id]);
      expect(result.conversation.activeRun?.id).toBe(b.run.id);
      expect(result.conversation.queued.map((r) => r.id)).toEqual([a.run.id]);
      expect(stores.runRepo.findRun(a.conversation.id, a.run.id)?.state).toBe(
        'queued',
      );
    } finally {
      service.dispose();
    }
  });

  it('sends the promoted run first when the active turn ends during the interrupt', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, sent } = createFakeHost();
    const service = createService(stores, host);
    try {
      const first = await sendQueued(service, bot.id, 'First');
      const earlier = await sendQueued(service, bot.id, 'Earlier');
      const later = await sendQueued(service, bot.id, 'Later');
      jest.mocked(host.interruptTurn).mockImplementationOnce(async () => {
        stores.runRepo.settleRun({ runId: first.run.id, state: 'completed' });
        return false;
      });

      const result = await service.promoteToSteer({
        botId: bot.id,
        workspaceRoot: ROOT,
        runId: later.run.id,
      });
      expect(result.promoted).toBe(true);
      expect(sent.map((s) => s.runId)).toEqual([later.run.id]);
      expect(result.conversation.activeRun?.id).toBe(later.run.id);
      expect(result.conversation.queued.map((r) => r.id)).toEqual([
        earlier.run.id,
      ]);
    } finally {
      service.dispose();
    }
  });

  it.each(['completed', 'failed'] as const)(
    'sends the promoted run first when the target settles %s and the interrupt succeeds',
    async (state) => {
      const bot = makeBot();
      stores.botRepo.save(bot, null);
      const { host, sent } = createFakeHost();
      const service = createService(stores, host);
      try {
        const first = await sendQueued(service, bot.id, 'First');
        const earlier = await sendQueued(service, bot.id, 'Earlier');
        const later = await sendQueued(service, bot.id, 'Later');
        jest.mocked(host.interruptTurn).mockImplementationOnce(async () => {
          stores.runRepo.settleRun({ runId: first.run.id, state });
          return true;
        });

        const result = await service.promoteToSteer({
          botId: bot.id,
          workspaceRoot: ROOT,
          runId: later.run.id,
        });
        expect(result.promoted).toBe(true);
        expect(sent.map((s) => s.runId)).toEqual([later.run.id]);
        expect(result.conversation.activeRun?.id).toBe(later.run.id);
        expect(result.conversation.queued.map((r) => r.id)).toEqual([
          earlier.run.id,
        ]);
      } finally {
        service.dispose();
      }
    },
  );

  it('answers not promoted when the idle send of the promoted run is refused', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host } = createFakeHost();
    const service = createService(stores, host);
    try {
      const first = await sendQueued(service, bot.id, 'First');
      const a = await sendQueued(service, bot.id, 'A');
      const b = await sendQueued(service, bot.id, 'B');
      stores.runRepo.settleRun({
        runId: first.run.id,
        state: 'failed',
        error: 'PROVIDER_SESSION_RUNTIME_FAILED',
      });
      jest.mocked(host.send).mockResolvedValueOnce({
        sent: false,
        code: 'BOT_RESOURCE_MISSING',
        reason: 'Model gone',
      });

      const result = await service.promoteToSteer({
        botId: bot.id,
        workspaceRoot: ROOT,
        runId: b.run.id,
      });
      expect(result.promoted).toBe(false);
      expect(stores.runRepo.findRun(b.conversation.id, b.run.id)?.state).toBe(
        'failed',
      );
      expect(stores.runRepo.findRun(a.conversation.id, a.run.id)?.state).toBe(
        'queued',
      );
    } finally {
      service.dispose();
    }
  });

  it('answers not promoted when the send of the promoted run is refused after the interrupt', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host } = createFakeHost();
    const service = createService(stores, host);
    try {
      await sendQueued(service, bot.id, 'First');
      const earlier = await sendQueued(service, bot.id, 'Earlier');
      const later = await sendQueued(service, bot.id, 'Later');
      jest.mocked(host.send).mockResolvedValueOnce({
        sent: false,
        code: 'BOT_RESOURCE_MISSING',
        reason: 'Model gone',
      });

      const result = await service.promoteToSteer({
        botId: bot.id,
        workspaceRoot: ROOT,
        runId: later.run.id,
      });
      expect(host.interruptTurn).toHaveBeenCalledTimes(1);
      expect(result.promoted).toBe(false);
      expect(
        stores.runRepo.findRun(later.conversation.id, later.run.id)?.state,
      ).toBe('failed');
      expect(
        stores.runRepo.findRun(earlier.conversation.id, earlier.run.id)?.state,
      ).toBe('queued');
    } finally {
      service.dispose();
    }
  });

  it('answers promoted for a promoted run that was sent and then ended at once', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host } = createFakeHost();
    const service = createService(stores, host);
    try {
      const first = await sendQueued(service, bot.id, 'First');
      const a = await sendQueued(service, bot.id, 'A');
      const b = await sendQueued(service, bot.id, 'B');
      stores.runRepo.settleRun({ runId: first.run.id, state: 'failed' });
      jest.mocked(host.send).mockImplementationOnce(async (input) => {
        stores.runRepo.markRunning(input.runId);
        stores.runRepo.settleRun({ runId: input.runId, state: 'failed' });
        return { sent: true as const };
      });

      const result = await service.promoteToSteer({
        botId: bot.id,
        workspaceRoot: ROOT,
        runId: b.run.id,
      });
      expect(result.promoted).toBe(true);
      expect(stores.runRepo.findRun(b.conversation.id, b.run.id)?.state).toBe(
        'failed',
      );
      expect(stores.runRepo.findRun(a.conversation.id, a.run.id)?.state).toBe(
        'queued',
      );
    } finally {
      service.dispose();
    }
  });

  it('claims the queue head when the promoted run is withdrawn while the claim resolves', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, sent } = createFakeHost();
    const service = createService(stores, host);
    try {
      await sendQueued(service, bot.id, 'First');
      const earlier = await sendQueued(service, bot.id, 'Earlier');
      const later = await sendQueued(service, bot.id, 'Later');
      let armed = false;
      const resolve = jest.mocked(host.resolve).getMockImplementation();
      if (resolve === undefined) throw new Error('fake host has no resolve');
      jest.mocked(host.resolve).mockImplementation(async (...args) => {
        if (armed) {
          armed = false;
          expect(
            stores.runRepo.withdrawQueuedRun(
              later.conversation.id,
              later.run.id,
            ).withdrawn,
          ).toBe(true);
        }
        return resolve(...args);
      });
      jest.mocked(host.interruptTurn).mockImplementationOnce(async () => {
        armed = true;
        return true;
      });

      const result = await service.promoteToSteer({
        botId: bot.id,
        workspaceRoot: ROOT,
        runId: later.run.id,
      });
      expect(result.promoted).toBe(false);
      expect(sent.map((s) => s.runId)).toEqual([earlier.run.id]);
      expect(result.conversation.activeRun?.id).toBe(earlier.run.id);
      expect(
        stores.runRepo.findRun(later.conversation.id, later.run.id)?.state,
      ).toBe('cancelled');
    } finally {
      service.dispose();
    }
  });

  it('keeps the run queued when the interrupt fails during promotion', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host } = createFakeHost();
    const service = createService(stores, host);
    try {
      const first = await sendQueued(service, bot.id, 'First');
      const queued = await sendQueued(service, bot.id, 'Queued');
      const before = countRuns(first.conversation.id);
      jest.mocked(host.interruptTurn).mockResolvedValueOnce(false);
      await expect(
        service.promoteToSteer({
          botId: bot.id,
          workspaceRoot: ROOT,
          runId: queued.run.id,
        }),
      ).rejects.toMatchObject({ code: 'BOT_ACTIVE_WORK' });
      const run = stores.runRepo.findRun(queued.conversation.id, queued.run.id);
      expect(run?.state).toBe('queued');
      expect(run?.steersRunId).toBeNull();
      expect(run?.steerPending).toBe(false);
      expect(countRuns(first.conversation.id)).toBe(before);
    } finally {
      service.dispose();
    }
  });

  it('refuses promotion when another host owns the active run', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const ownerHost = createFakeHost({ processAlive: () => true });
    const owner = createService(stores, ownerHost.host);
    const otherHost = createFakeHost({ processAlive: () => true });
    const other = createService(stores, otherHost.host, {
      hostPid: 5151,
      hostStartedAt: 20_000,
    });
    try {
      const first = await sendQueued(owner, bot.id, 'First');
      expect(first.run.state).toBe('running');
      const queued = await sendQueued(other, bot.id, 'Queued');
      expect(queued.run.state).toBe('queued');
      await expect(
        other.promoteToSteer({
          botId: bot.id,
          workspaceRoot: ROOT,
          runId: queued.run.id,
        }),
      ).rejects.toMatchObject({ code: 'BOT_SESSION_OWNED' });
      const run = stores.runRepo.findRun(queued.conversation.id, queued.run.id);
      expect(run?.state).toBe('queued');
      expect(run?.steersRunId).toBeNull();
      expect(otherHost.host.interruptTurn).not.toHaveBeenCalled();
    } finally {
      owner.dispose();
      other.dispose();
    }
  });

  it('pushes a fresh snapshot after every conversation change', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host, emit } = createFakeHost();
    const events: BotConversation[] = [];
    const service = createService(stores, host, {
      onConversationChanged: (conversation) => events.push(conversation),
    });
    try {
      const opened = await service.open({ botId: bot.id, workspaceRoot: ROOT });
      await flushEvents();
      expect(events.at(-1)?.activeLink?.tabId).toBe(opened.tabId);

      const first = await sendQueued(service, bot.id, 'First');
      await flushEvents();
      expect(events.at(-1)?.activeRun?.id).toBe(first.run.id);

      const queued = await sendQueued(service, bot.id, 'Queued');
      await flushEvents();
      expect(events.at(-1)?.queued.map((r) => r.id)).toEqual([queued.run.id]);

      await service.withdraw({
        botId: bot.id,
        workspaceRoot: ROOT,
        runId: queued.run.id,
      });
      await flushEvents();
      expect(events.at(-1)?.queued).toEqual([]);

      const promoted = await sendQueued(service, bot.id, 'Promote me');
      await service.promoteToSteer({
        botId: bot.id,
        workspaceRoot: ROOT,
        runId: promoted.run.id,
      });
      await flushEvents();
      expect(events.at(-1)?.activeRun?.id).toBe(promoted.run.id);

      const count = events.length;
      const sessionId = `sdk-${opened.tabId}`;
      emit({
        type: 'turn-settled',
        sessionId,
        runId: promoted.run.id,
        outcome: 'completed',
      });
      await flushEvents();
      expect(events.length).toBeGreaterThan(count);
      expect(events.at(-1)?.activeRun).toBeNull();
      expect(events.at(-1)?.phase).toBe('idle');

      await sendQueued(service, bot.id, 'Then stop');
      await service.stop({ botId: bot.id, workspaceRoot: ROOT });
      await flushEvents();
      expect(events.at(-1)?.activeRun).toBeNull();
      expect(events.every((e) => e.id === opened.conversation.id)).toBe(true);
    } finally {
      service.dispose();
    }
  });

  it('logs a throwing change listener and completes the operation', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const { host } = createFakeHost();
    const debug = jest.fn();
    const listener = jest.fn(() => {
      throw new Error('listener broke');
    });
    const service = createService(stores, host, {
      onConversationChanged: listener,
      logger: { debug },
    });
    try {
      const opened = await service.open({ botId: bot.id, workspaceRoot: ROOT });
      const sent = await sendQueued(service, bot.id, 'Still works');
      expect(sent.run.state).toBe('running');
      await flushEvents();
      expect(listener).toHaveBeenCalled();
      expect(
        debug.mock.calls.some(([message]) =>
          String(message).includes('Bot conversation change listener failed'),
        ),
      ).toBe(true);
      expect(opened.tabId).toBe(sent.conversation.activeLink?.tabId);
    } finally {
      service.dispose();
    }
  });
});
