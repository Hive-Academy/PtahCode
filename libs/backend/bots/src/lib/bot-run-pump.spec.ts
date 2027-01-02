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
import { runBotReconcile } from './bot-reconcile';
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

describe('BotRunPump', () => {
  let stores: ReturnType<typeof createSqliteStores>;

  beforeEach(() => {
    stores = createSqliteStores();
  });

  afterEach(() => {
    stores.raw.close();
  });

  it('claims queued runs in FIFO order, enforces one active run, and retires on revision change', async () => {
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

    const { host, started, sent, retired } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    const r1 = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'First',
    });
    const r2 = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Second',
    });

    await pump.dispatchNext(target);
    // Second dispatch while first is active does not claim r2.
    await pump.dispatchNext(target);

    expect(started).toHaveLength(1);
    expect(started[0].runId).toBe(r1.id);
    expect(started[0].botRevision).toBe(1);
    expect(stores.runRepo.findConversation(bot.id, ROOT)?.activeRun?.id).toBe(
      r1.id,
    );

    // Edit bot to revision 2 before r2 is claimed.
    stores.botRepo.save(
      {
        ...bot,
        revision: 2,
        instructions: 'Revision 2 instructions',
        updatedAt: 2000,
      },
      1,
    );
    stores.runRepo.settleRun({ runId: r1.id, state: 'completed' });
    await pump.dispatchNext(target);

    expect(retired).toEqual([
      {
        tabId: started[0].tabId,
        sessionId: `sdk-${started[0].tabId}`,
        retirementId: expect.any(String),
      },
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0].runId).toBe(r2.id);
    expect(sent[0].botRevision).toBe(2);
    expect(sent[0].systemPrompt).toContain('Revision 2 instructions');
    // Retirement ran BEFORE claimNext, and its fence consumes matching session-ended events.
    expect(
      pump.consumeExpectedRetirement(
        retired[0].retirementId,
        `sdk-${started[0].tabId}`,
        'config-reinit',
      ),
    ).toBe(true);
    expect(
      pump.consumeExpectedRetirement(
        retired[0].retirementId,
        `sdk-${started[0].tabId}`,
        'config-reinit',
      ),
    ).toBe(false);
  });

  it('steers active run ahead of queued messages and refuses when interrupt fails', async () => {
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

    const { host, sent } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    const first = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Long task',
    });
    const queuedLater = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Normal queued',
    });

    await pump.dispatchNext(target);

    // Failed interrupt keeps first active and refuses steer.
    (host.interruptTurn as jest.Mock).mockResolvedValueOnce(false);
    await expect(
      pump.steer({
        target,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'Steer fail',
      }),
    ).rejects.toMatchObject({ code: 'BOT_ACTIVE_WORK' });
    expect(stores.runRepo.findConversation(bot.id, ROOT)?.activeRun?.id).toBe(
      first.id,
    );

    // Successful interrupt settles first as steered and runs steering message before queuedLater.
    const steerRun = await pump.steer({
      target,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Steer now',
    });
    expect(steerRun.steersRunId).toBe(first.id);
    expect(steerRun.state).toBe('running');
    expect(sent[0].runId).toBe(steerRun.id);

    const history = stores.runRepo.listRuns({ conversationId: conv.id }).runs;
    expect(history.find((r) => r.id === first.id)?.state).toBe('steered');
    expect(
      stores.runRepo.findConversation(bot.id, ROOT)?.queued.map((r) => r.id),
    ).toEqual([queuedLater.id]);
  });

  it('stops active run, cancels queued runs, and leaves rest queued on missing resource failure', async () => {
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

    const { host } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    const first = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Running',
    });
    const q1 = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Queued 1',
    });
    await pump.dispatchNext(target);

    const stopped = await pump.stop(target);
    expect(stopped.stoppedRunId).toBe(first.id);
    expect(stopped.cancelled.map((r) => r.id)).toEqual([q1.id]);
    expect(stores.runRepo.findConversation(bot.id, ROOT)?.activeRun).toBeNull();

    // Missing resource on send settles that run failed while leaving next queued.
    (host.send as jest.Mock).mockResolvedValueOnce({
      sent: false,
      code: 'BOT_RESOURCE_MISSING',
      reason: 'Model gone',
    });
    const failRun = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Will fail',
    });
    const stillQueued = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Stays queued',
    });
    await pump.dispatchNext(target);

    const snap = stores.runRepo.findConversation(bot.id, ROOT);
    expect(snap?.activeRun).toBeNull();
    expect(snap?.queued.map((r) => r.id)).toEqual([stillQueued.id]);
    const latest = stores.runRepo
      .listRuns({ conversationId: conv.id })
      .runs.find((r) => r.id === failRun.id);
    expect(latest?.state).toBe('failed');
    expect(latest?.error).toBe('BOT_RESOURCE_MISSING');
  });

  it('re-resolves and retries claimNext once when bot is edited while resolveForClaim is pending', async () => {
    const bot = makeBot({
      instructions: 'Rev 1',
      approvalRules: { mode: 'auto' },
    });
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

    const { host, started } = createFakeHost();
    let resolveCount = 0;
    const origResolve = host.resolve.bind(host);
    host.resolve = jest.fn(async (input) => {
      resolveCount++;
      if (resolveCount === 1) {
        // Edit bot to revision 2 (denying Bash & switching to ask) mid-resolve.
        stores.botRepo.save(
          {
            ...bot,
            revision: 2,
            instructions: 'Rev 2',
            approvalRules: { mode: 'ask' },
            toolRequirements: { allow: [], deny: ['Bash'] },
            updatedAt: 2000,
          },
          1,
        );
      }
      return origResolve(input);
    });

    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    const run = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'After edit race',
    });

    await pump.dispatchNext(target);

    expect(resolveCount).toBe(2);
    expect(started).toHaveLength(1);
    expect(started[0].runId).toBe(run.id);
    expect(started[0].botRevision).toBe(2);
    expect(started[0].config.policy.mode).toBe('ask');
    expect(started[0].config.policy.deny).toEqual(['Bash']);
  });

  it('refuses foreign-host stop with BOT_SESSION_OWNED before mutating queue and requires confirmed interruption', async () => {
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

    const { host, interrupted, retiredUnbound } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pumpHostA = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 111, startedAt: 1000 }),
    });
    const pumpHostB = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 222, startedAt: 2000 }),
    });

    // Case 1: Active run owned by Host A (unbound sessionId = null initially).
    (host.start as jest.Mock).mockResolvedValueOnce({ started: true });
    const activeRun = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Owned by A',
    });
    const queuedRun = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Stay queued on foreign stop',
    });
    await pumpHostA.dispatchNext(target);

    // Host B attempts stop -> BOT_SESSION_OWNED, queue untouched, no interrupt.
    await expect(pumpHostB.stop(target)).rejects.toMatchObject({
      code: 'BOT_SESSION_OWNED',
    });
    expect(interrupted).toHaveLength(0);
    expect(retiredUnbound).toHaveLength(0);
    const afterForeign = stores.runRepo.findConversation(bot.id, ROOT);
    expect(afterForeign?.activeRun?.id).toBe(activeRun.id);
    expect(afterForeign?.queued.map((r) => r.id)).toEqual([queuedRun.id]);

    // Case 2: Host A attempts stop before binding, retireUnboundSession returns false -> refused, slot held.
    (host.retireUnboundSession as jest.Mock).mockResolvedValueOnce(false);
    await expect(pumpHostA.stop(target)).rejects.toMatchObject({
      code: 'BOT_ACTIVE_WORK',
    });
    expect(stores.runRepo.findConversation(bot.id, ROOT)?.activeRun?.id).toBe(
      activeRun.id,
    );
    expect(
      stores.runRepo.findConversation(bot.id, ROOT)?.queued.map((r) => r.id),
    ).toEqual([queuedRun.id]);

    // Case 3: Host A retires unbound session and confirms true -> active settled stopped, queue cancelled.
    const stoppedUnbound = await pumpHostA.stop(target);
    expect(stoppedUnbound.stoppedRunId).toBe(activeRun.id);
    expect(stoppedUnbound.cancelled.map((r) => r.id)).toEqual([queuedRun.id]);
    expect(retiredUnbound.length).toBeGreaterThanOrEqual(1);
    expect(stores.runRepo.findConversation(bot.id, ROOT)?.activeRun).toBeNull();
  });

  it('deduplicates steer retries beyond latest 100 rows and concurrent identical steer calls before interrupting', async () => {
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

    const { host, interrupted } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    const oldClientId = randomUUID();
    const oldRun = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: oldClientId,
      source: 'ui',
      prompt: 'Very old run',
    });
    await pump.dispatchNext(target);
    stores.runRepo.settleRun({ runId: oldRun.id, state: 'completed' });

    // Push 102 newer runs so oldRun falls outside listRuns({ limit: 100 }).
    for (let i = 0; i < 102; i++) {
      const r = enqueueOrThrow(stores.runRepo, {
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: `Filler ${i}`,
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
        hostPid: 123,
        hostStartedAt: 1000,
      });
      stores.runRepo.settleRun({ runId: r.id, state: 'completed' });
    }

    // Start a live active run today.
    const todayRun = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Active today',
    });
    await pump.dispatchNext(target);
    expect(interrupted).toHaveLength(0);

    // Retry oldClientId as steer -> must return oldRun WITHOUT interrupting todayRun.
    const retriedOld = await pump.steer({
      target,
      clientMessageId: oldClientId,
      source: 'ui',
      prompt: 'Very old run',
    });
    expect(retriedOld.id).toBe(oldRun.id);
    expect(interrupted).toHaveLength(0);
    expect(stores.runRepo.findConversation(bot.id, ROOT)?.activeRun?.id).toBe(
      todayRun.id,
    );

    // Concurrent identical steer attempts must interrupt only ONCE.
    const steerClientId = randomUUID();
    const [s1, s2] = await Promise.all([
      pump.steer({
        target,
        clientMessageId: steerClientId,
        source: 'ui',
        prompt: 'Concurrent steer',
      }),
      pump.steer({
        target,
        clientMessageId: steerClientId,
        source: 'ui',
        prompt: 'Concurrent steer',
      }),
    ]);
    expect(s1.id).toBe(s2.id);
    expect(s1.steersRunId).toBe(todayRun.id);
    expect(interrupted).toHaveLength(1);
  });

  it('records visible refusal on queued head run for missing resource, unsupported main provider, and bot-disabled while leaving later input queued', async () => {
    const bot = makeBot({ skills: [{ id: 'code-review' }] });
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

    const { host } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    const headMissingSkill = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Head missing skill',
    });
    const headUnsupportedMain = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Head unsupported main',
    });
    const headDisabled = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Head disabled',
    });
    const tailQueued = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Tail stays queued',
    });

    // 1. Missing resource during background pump marks only head failed with BOT_RESOURCE_MISSING.
    (host.resolve as jest.Mock).mockResolvedValueOnce({
      ok: false,
      code: 'BOT_RESOURCE_MISSING',
      reason: 'Skill code-review missing',
    });
    await pump.dispatchNext(target);
    let snap = stores.runRepo.findConversation(bot.id, ROOT);
    expect(snap?.queued.map((r) => r.id)).toEqual([
      headUnsupportedMain.id,
      headDisabled.id,
      tailQueued.id,
    ]);
    expect(
      stores.runRepo
        .listRuns({ conversationId: conv.id })
        .runs.find((r) => r.id === headMissingSkill.id),
    ).toMatchObject({ state: 'failed', error: 'BOT_RESOURCE_MISSING' });

    // 2. Unsupported main provider marks only new head failed with BOT_RUNTIME_UNSUPPORTED.
    stores.botRepo.save(
      {
        ...bot,
        revision: 2,
        runtime: {
          kind: 'main',
          providerId: 'openrouter',
          model: 'anthropic/claude-sonnet-4',
        },
        updatedAt: 2000,
      },
      1,
    );
    await pump.dispatchNext(target);
    snap = stores.runRepo.findConversation(bot.id, ROOT);
    expect(snap?.queued.map((r) => r.id)).toEqual([
      headDisabled.id,
      tailQueued.id,
    ]);
    expect(
      stores.runRepo
        .listRuns({ conversationId: conv.id })
        .runs.find((r) => r.id === headUnsupportedMain.id),
    ).toMatchObject({ state: 'failed', error: 'BOT_RUNTIME_UNSUPPORTED' });

    // 3. Disabling the bot mid-resolve triggers claimNext 'bot-disabled' and marks head failed with BOT_DISABLED.
    stores.botRepo.save(
      {
        ...bot,
        revision: 3,
        runtime: { kind: 'default' },
        skills: [],
        updatedAt: 3000,
      },
      2,
    );
    const origResolve = host.resolve.bind(host);
    host.resolve = jest.fn(async (input) => {
      stores.botRepo.save(
        {
          ...bot,
          revision: 4,
          runtime: { kind: 'default' },
          skills: [],
          enabled: false,
          updatedAt: 4000,
        },
        3,
      );
      return origResolve(input);
    });
    await pump.dispatchNext(target);
    snap = stores.runRepo.findConversation(bot.id, ROOT);
    expect(snap?.queued.map((r) => r.id)).toEqual([tailQueued.id]);
    expect(
      stores.runRepo
        .listRuns({ conversationId: conv.id })
        .runs.find((r) => r.id === headDisabled.id),
    ).toMatchObject({ state: 'failed', error: 'BOT_DISABLED' });
  });

  it('M4: returns benign lost-claim without throwing when a second host claims or begins rollover during paused resolution', async () => {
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

    const queuedRun = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Contended run',
    });

    const { host, started } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    let releaseResolve!: () => void;
    let resolvePaused!: () => void;
    const pausedPromise = new Promise<void>((resolve) => {
      resolvePaused = resolve;
    });
    const origResolve = host.resolve.bind(host);
    host.resolve = jest.fn(async (input) => {
      resolvePaused();
      await new Promise<void>((resolve) => {
        releaseResolve = resolve;
      });
      return origResolve(input);
    });

    const pumpA = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 111, startedAt: 1000 }),
    });

    const dispatchPromise = pumpA.dispatchNext(target, {
      propagateConfigError: true,
    });
    await pausedPromise;

    // Second host claims the queued run while host A is paused in resolveForClaim.
    const hostBClaim = stores.runRepo.claimNext({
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
      hostPid: 222,
      hostStartedAt: 2000,
      initialTabId: 'tab-host-b',
    });
    expect(hostBClaim.status).toBe('claimed');

    releaseResolve();
    await expect(dispatchPromise).resolves.toBeUndefined();
    expect(started).toHaveLength(0);
    const storedRun = stores.runRepo
      .listRuns({ conversationId: conv.id })
      .runs.find((r) => r.id === queuedRun.id);
    expect(storedRun?.state).toBe('starting');
    expect(storedRun?.hostPid).toBe(222);
  });

  it('M3: reserves steering run durably before interrupt and fails reservation on interrupt failure without leaving an orphan queued row', async () => {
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

    const { host } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    const first = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Active run',
    });
    const ordinary = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Ordinary queued before steer',
    });
    await pump.dispatchNext(target);

    const failSteerClientId = randomUUID();
    let queuedDuringInterrupt: string[] = [];
    (host.interruptTurn as jest.Mock).mockImplementationOnce(async () => {
      const mid = stores.runRepo.findConversation(bot.id, ROOT);
      queuedDuringInterrupt = mid?.queued.map((r) => r.id) ?? [];
      return false;
    });

    await expect(
      pump.steer({
        target,
        clientMessageId: failSteerClientId,
        source: 'ui',
        prompt: 'Reserved then cancelled on interrupt fail',
      }),
    ).rejects.toMatchObject({ code: 'BOT_ACTIVE_WORK' });

    // Steering run was durably reserved ahead of ordinary BEFORE interruptTurn ran.
    const reservedRow = stores.runRepo.findRunByClientMessageId(
      conv.id,
      failSteerClientId,
    );
    expect(reservedRow).not.toBeNull();
    expect(queuedDuringInterrupt).toEqual([reservedRow?.id, ordinary.id]);

    // Interrupt failure transitioned reservation out of queued with no orphan queued row.
    expect(reservedRow?.state).toBe('failed');
    expect(reservedRow?.error).toBe('BOT_ACTIVE_WORK');
    const afterFail = stores.runRepo.findConversation(bot.id, ROOT);
    expect(afterFail?.activeRun?.id).toBe(first.id);
    expect(afterFail?.queued.map((r) => r.id)).toEqual([ordinary.id]);
  });

  it('M3: recovers reserved steer after crash before interrupt via reconcile, dispatches once ahead of ordinary follow-ups, and deduplicates retry', async () => {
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

    const { host, sent, interrupted } = createFakeHost();
    host.isProcessAlive = jest.fn(async (pid) => pid !== 999_999);
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 555, startedAt: 2000 }),
    });

    // Dead host started first run, ordinary follow-up was queued, then steer was reserved before crash.
    const deadRun = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Dead host turn',
    });
    const claimedDead = stores.runRepo.claimNext({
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
      initialTabId: 'tab-dead-host',
    });
    if (claimedDead.status !== 'claimed') throw new Error('Expected claim');
    stores.runRepo.bindSession(claimedDead.link.tabId, 'sdk-dead-host');
    stores.runRepo.markRunning(deadRun.id);

    const ordinary = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Ordinary queued before steer',
    });
    const steerClientId = randomUUID();
    const reservedSteer = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: steerClientId,
      mode: 'queue',
      source: 'ui',
      prompt: 'Crash-reserved steer',
      steersRunId: deadRun.id,
    });

    // Reconcile settles deadRun as interrupted while keeping reservedSteer as queue head.
    const rec = await runBotReconcile({
      runRepository: stores.runRepo,
      sessionHost: host,
      hostIdentity: { pid: 555, startedAt: 2000 },
      isDispatching: () => false,
      hasInFlightRollover: () => false,
    });
    expect(rec.interruptedRuns).toBe(1);

    // Duplicate clientMessageId retry dispatches reservedSteer exactly once ahead of ordinary without interrupting.
    const retried = await pump.steer({
      target,
      clientMessageId: steerClientId,
      source: 'ui',
      prompt: 'Crash-reserved steer',
    });
    expect(retried.id).toBe(reservedSteer.id);
    expect(retried.state).toBe('running');
    expect(interrupted).toHaveLength(0);
    expect(sent.map((s) => s.runId)).toEqual([reservedSteer.id]);
    expect(
      stores.runRepo.findConversation(bot.id, ROOT)?.queued.map((r) => r.id),
    ).toEqual([ordinary.id]);

    // Second duplicate retry returns same run without double-enqueue or double-dispatch.
    const secondRetry = await pump.steer({
      target,
      clientMessageId: steerClientId,
      source: 'ui',
      prompt: 'Crash-reserved steer',
    });
    expect(secondRetry.id).toBe(reservedSteer.id);
    expect(sent).toHaveLength(1);
    expect(interrupted).toHaveLength(0);
  });

  it('M3: dispatches reserved steer as an ordinary follow-up when target run ended completed', async () => {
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

    const { host, sent } = createFakeHost();
    host.isProcessAlive = jest.fn(async (pid) => pid !== 999_999);
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    const first = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'First run',
    });
    const claimedFirst = stores.runRepo.claimNext({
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
      hostStartedAt: 500,
      initialTabId: 'tab-completed-dead',
    });
    if (claimedFirst.status !== 'claimed') throw new Error('Expected claim');
    stores.runRepo.bindSession(claimedFirst.link.tabId, 'sdk-completed-dead');
    stores.runRepo.markRunning(first.id);

    const ordinary = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Ordinary queued earlier',
    });
    const steerReservation = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Steer reservation on naturally completed run',
      steersRunId: first.id,
    });

    stores.runRepo.settleRun({ runId: first.id, state: 'completed' });
    await runBotReconcile({
      runRepository: stores.runRepo,
      sessionHost: host,
      hostIdentity: { pid: 123, startedAt: 1000 },
      isDispatching: () => false,
      hasInFlightRollover: () => false,
    });

    await pump.dispatchNext(target);
    expect(sent.map((s) => s.runId)).toEqual([ordinary.id]);
    stores.runRepo.settleRun({ runId: ordinary.id, state: 'completed' });

    await pump.dispatchNext(target);
    expect(sent.map((s) => s.runId)).toEqual([
      ordinary.id,
      steerReservation.id,
    ]);
  });

  it('Major 1: retries one-shot failQueuedRun failure immediately and commits steer rejection', async () => {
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

    const { host, sent } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    const first = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'First active run',
    });
    await pump.dispatchNext(target);

    (host.interruptTurn as jest.Mock).mockResolvedValueOnce(false);
    const origFailQueued = stores.runRepo.failQueuedRun.bind(stores.runRepo);
    const failSpy = jest
      .spyOn(stores.runRepo, 'failQueuedRun')
      .mockImplementationOnce(() => {
        throw new Error('SQLITE_BUSY');
      });

    const steerClientId = randomUUID();
    try {
      await expect(
        pump.steer({
          target,
          clientMessageId: steerClientId,
          source: 'ui',
          prompt: 'Should reject on immediate retry',
        }),
      ).rejects.toMatchObject({ code: 'BOT_ACTIVE_WORK' });

      expect(failSpy).toHaveBeenCalledTimes(2);
      const rejected = stores.runRepo.findRunByClientMessageId(
        conv.id,
        steerClientId,
      );
      expect(rejected?.state).toBe('failed');
      expect(rejected?.error).toBe('BOT_ACTIVE_WORK');

      // Target completes normally and duplicate retry arrives -> rejected prompt never runs.
      stores.runRepo.settleRun({ runId: first.id, state: 'completed' });
      await pump.dispatchNext(target);
      const retried = await pump.steer({
        target,
        clientMessageId: steerClientId,
        source: 'ui',
        prompt: 'Should reject on immediate retry',
      });
      expect(retried.state).toBe('failed');
      expect(sent).toHaveLength(0);
    } finally {
      failSpy.mockImplementation(origFailQueued);
      failSpy.mockRestore();
    }
  });

  it('Major 1: keeps steer reservation ineligible when immediate failQueuedRun retries fail, commits on dispatchNext, and blocks duplicate retry', async () => {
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

    const { host, sent } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    const first = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Active run',
    });
    const ordinary = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Ordinary follow-up',
    });
    await pump.dispatchNext(target);

    (host.interruptTurn as jest.Mock).mockResolvedValueOnce(false);
    let failWrites = true;
    const origFailQueued = stores.runRepo.failQueuedRun.bind(stores.runRepo);
    const failSpy = jest
      .spyOn(stores.runRepo, 'failQueuedRun')
      .mockImplementation((runId, errorCode) => {
        if (failWrites) {
          throw new Error('SQLITE_BUSY');
        }
        return origFailQueued(runId, errorCode);
      });

    const steerClientId = randomUUID();
    try {
      await expect(
        pump.steer({
          target,
          clientMessageId: steerClientId,
          source: 'ui',
          prompt: 'Rejected steer whose write failed',
        }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });

      const reserved = stores.runRepo.findRunByClientMessageId(
        conv.id,
        steerClientId,
      );
      if (!reserved) throw new Error('Expected reserved steer row');
      // Still queued on disk until retry succeeds, but ineligible in pump memory.
      expect(reserved.state).toBe('queued');
      expect(pump.isPendingSteerRejection(reserved.id)).toBe(true);

      // SQLite recovers before target completes normally.
      failWrites = false;
      stores.runRepo.settleRun({ runId: first.id, state: 'completed' });
      await pump.dispatchNext(target);

      const committed = stores.runRepo.findRunByClientMessageId(
        conv.id,
        steerClientId,
      );
      expect(committed?.state).toBe('failed');
      expect(committed?.error).toBe('BOT_ACTIVE_WORK');
      expect(pump.isPendingSteerRejection(reserved.id)).toBe(false);
      // Only the ordinary follow-up was sent; rejected steer prompt was never sent.
      expect(sent.map((s) => s.runId)).toEqual([ordinary.id]);

      // Duplicate clientMessageId retry must not re-enqueue or send the rejected steer.
      const duplicate = await pump.steer({
        target,
        clientMessageId: steerClientId,
        source: 'ui',
        prompt: 'Rejected steer whose write failed',
      });
      expect(duplicate.id).toBe(reserved.id);
      expect(duplicate.state).toBe('failed');
      expect(sent.map((s) => s.runId)).toEqual([ordinary.id]);
    } finally {
      failSpy.mockImplementation(origFailQueued);
      failSpy.mockRestore();
    }
  });

  it('Major 1: skips pending-rejection steer and dispatches later eligible work even if failQueuedRun keeps failing', async () => {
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

    const { host, sent } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    const first = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Active run',
    });
    await pump.dispatchNext(target);

    (host.interruptTurn as jest.Mock).mockResolvedValueOnce(false);
    const origFailQueued = stores.runRepo.failQueuedRun.bind(stores.runRepo);
    const failSpy = jest
      .spyOn(stores.runRepo, 'failQueuedRun')
      .mockImplementation(() => {
        throw new Error('SQLITE_BUSY');
      });

    const steerClientId = randomUUID();
    try {
      await expect(
        pump.steer({
          target,
          clientMessageId: steerClientId,
          source: 'ui',
          prompt: 'Unpersisted rejected steer',
        }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });

      const ordinaryAfter = enqueueOrThrow(stores.runRepo, {
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'Ordinary run queued after rejected steer',
      });

      // Even if target settles as interrupted (which would rank steer ahead of ordinary),
      // pending-rejection steer must be skipped and ordinaryAfter claimed via expectedRunId.
      stores.runRepo.settleRun({ runId: first.id, state: 'interrupted' });
      await pump.dispatchNext(target);

      expect(sent.map((s) => s.runId)).toEqual([ordinaryAfter.id]);

      // Duplicate steer retry while failQueuedRun still fails surfaces persistence uncertainty.
      await expect(
        pump.steer({
          target,
          clientMessageId: steerClientId,
          source: 'ui',
          prompt: 'Unpersisted rejected steer',
        }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });
      expect(sent.map((s) => s.runId)).toEqual([ordinaryAfter.id]);
    } finally {
      failSpy.mockImplementation(origFailQueued);
      failSpy.mockRestore();
    }
  });

  it('CR-5076076221: rejects steer reservation when post-interrupt read throws', async () => {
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

    const { host, sent } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    const first = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Active run',
    });
    await pump.dispatchNext(target);

    (host.interruptTurn as jest.Mock).mockResolvedValueOnce(false);
    const origFind = stores.runRepo.findConversationById.bind(stores.runRepo);
    let findCall = 0;
    const findSpy = jest
      .spyOn(stores.runRepo, 'findConversationById')
      .mockImplementation((conversationId) => {
        findCall += 1;
        // Call 1: pre-interrupt check; call 2: post-interrupt read -> throw.
        if (findCall === 2) {
          throw new Error('SQLITE_BUSY on post-interrupt read');
        }
        return origFind(conversationId);
      });

    const steerClientId = randomUUID();
    try {
      await expect(
        pump.steer({
          target,
          clientMessageId: steerClientId,
          source: 'ui',
          prompt: 'Steer during read failure',
        }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });

      const failedSteer = stores.runRepo.findRunByClientMessageId(
        conv.id,
        steerClientId,
      );
      expect(failedSteer?.state).toBe('failed');

      // Settling active run and dispatching must NOT run the rejected steer.
      stores.runRepo.settleRun({ runId: first.id, state: 'completed' });
      await pump.dispatchNext(target);
      expect(sent).toHaveLength(0);
    } finally {
      findSpy.mockImplementation(origFind);
      findSpy.mockRestore();
    }
  });

  it('CR-5076076230: stop aborts host start/send preparation as stopped, and interrupts if launch won race', async () => {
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

    const { host, started, sent, retiredUnbound, interrupted } =
      createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    // 1. Start preparation aborted before SDK launch -> settled as stopped.
    let startSignalAborted = false;
    (host.start as jest.Mock).mockImplementationOnce(
      (input: Parameters<BotSessionHostPort['start']>[0]) =>
        new Promise((resolve) => {
          input.signal?.addEventListener('abort', () => {
            startSignalAborted = true;
            resolve({
              started: false,
              code: 'SESSION_ENDED',
              reason: 'Cancelled',
              confirmedNotDelivered: true,
            });
          });
        }),
    );

    const r1 = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'First start',
    });
    const r2Queued = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Queued behind start',
    });
    const dispatchStart = pump.dispatchNext(target);
    await new Promise((r) => setTimeout(r, 10));

    const stopStart = await pump.stop(target);
    await dispatchStart;
    expect(startSignalAborted).toBe(true);
    expect(stopStart.stoppedRunId).toBe(r1.id);
    expect(stopStart.cancelled.map((c) => c.id)).toEqual([r2Queued.id]);
    const stoppedR1 = stores.runRepo.findRunByClientMessageId(
      conv.id,
      r1.clientMessageId,
    );
    expect(stoppedR1?.state).toBe('stopped');
    expect(stoppedR1?.startedAt).toBeNull();
    expect(retiredUnbound).toHaveLength(0);
    expect(started).toHaveLength(0);

    // 2. Launch wins race before abort settles -> stop still interrupts unbound launch.
    let resolveWinner!: (
      res: Awaited<ReturnType<BotSessionHostPort['start']>>,
    ) => void;
    (host.start as jest.Mock).mockImplementationOnce(
      (input) =>
        new Promise((resolve) => {
          resolveWinner = (res) => {
            started.push(input);
            resolve(res);
          };
        }),
    );
    const r3Win = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Winning start',
    });
    const dispatchWin = pump.dispatchNext(target);
    await new Promise((r) => setTimeout(r, 10));
    const stopWinPromise = pump.stop(target);
    resolveWinner({ started: true, sessionId: 'sdk-winner' });
    const stopWin = await stopWinPromise;
    await dispatchWin;
    expect(stopWin.stoppedRunId).toBe(r3Win.id);
    expect(interrupted).toEqual(['sdk-winner']);
    interrupted.length = 0;
    const stoppedWin = stores.runRepo.findRunByClientMessageId(
      conv.id,
      r3Win.clientMessageId,
    );
    expect(stoppedWin?.state).toBe('stopped');
    expect(stoppedWin?.startedAt).not.toBeNull();

    // 3. Send preparation aborted before delivery -> settled as stopped without interrupting idle session.
    let sendSignalAborted = false;
    (host.send as jest.Mock).mockImplementationOnce(
      (input: Parameters<BotSessionHostPort['send']>[0]) =>
        new Promise((resolve) => {
          input.signal?.addEventListener('abort', () => {
            sendSignalAborted = true;
            resolve({
              sent: false,
              code: 'SESSION_ENDED',
              reason: 'Cancelled',
              confirmedNotDelivered: true,
            });
          });
        }),
    );
    const r4Send = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Follow-up send',
    });
    const dispatchSend = pump.dispatchNext(target);
    await new Promise((r) => setTimeout(r, 10));
    const stopSend = await pump.stop(target);
    await dispatchSend;
    expect(sendSignalAborted).toBe(true);
    expect(stopSend.stoppedRunId).toBe(r4Send.id);
    expect(interrupted).toHaveLength(0);
    expect(sent).toHaveLength(0);
    const stoppedSend = stores.runRepo.findRunByClientMessageId(
      conv.id,
      r4Send.clientMessageId,
    );
    expect(stoppedSend?.state).toBe('stopped');
    expect(stoppedSend?.startedAt).toBeNull();
  });

  it('Major 1: retains confirmed pre-launch cancellation when stopped write fails, retries before interruption, and unblocks dispatch', async () => {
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

    const { host, started, retiredUnbound } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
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
    let settleCalls = 0;
    const settleSpy = jest
      .spyOn(stores.runRepo, 'settleRun')
      .mockImplementation((input) => {
        settleCalls += 1;
        // Fail both the dispatch-side write and the first stop's retry write.
        if (settleCalls <= 2) {
          throw new Error('SQLITE_BUSY during stopped settlement');
        }
        return origSettle(input);
      });

    try {
      const r1 = enqueueOrThrow(stores.runRepo, {
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'Aborted before launch',
      });
      const dispatchStart = pump.dispatchNext(target);
      await new Promise((r) => setTimeout(r, 10));

      // First stop: dispatch write failed, first stop retry write also failed -> rejects PERSISTENCE_UNAVAILABLE
      // without attempting retireUnboundSession, keeping r1 pending for retry.
      await expect(pump.stop(target)).rejects.toMatchObject({
        code: 'PERSISTENCE_UNAVAILABLE',
      });
      await dispatchStart;
      expect(retiredUnbound).toHaveLength(0);
      expect(
        stores.runRepo.findRunByClientMessageId(conv.id, r1.clientMessageId)
          ?.state,
      ).toBe('starting');

      // Second stop: retries the pending pre-launch settlement under the lock before interruption and succeeds.
      const stopRetry = await pump.stop(target);
      expect(stopRetry.stoppedRunId).toBe(r1.id);
      expect(retiredUnbound).toHaveLength(0);
      const settledR1 = stores.runRepo.findRunByClientMessageId(
        conv.id,
        r1.clientMessageId,
      );
      expect(settledR1?.state).toBe('stopped');
      expect(settledR1?.startedAt).toBeNull();

      // Subsequent dispatch proceeds normally.
      const r2 = enqueueOrThrow(stores.runRepo, {
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'Next turn after retry',
      });
      await pump.dispatchNext(target);
      expect(started.map((s) => s.runId)).toEqual([r2.id]);
    } finally {
      settleSpy.mockImplementation(origSettle);
      settleSpy.mockRestore();
    }
  });

  it('Minor 1: exception during aborted start or send keeps startedAt rather than clearing it', async () => {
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
    const { host, started, interrupted } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    // 1. Start host throws after abort -> stopped without clearing startedAt.
    (host.start as jest.Mock).mockImplementationOnce(
      (input: Parameters<BotSessionHostPort['start']>[0]) =>
        new Promise((_resolve, reject) => {
          input.signal?.addEventListener('abort', () => {
            reject(new Error('IPC error after possible launch'));
          });
        }),
    );
    const rStartErr = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Throws during start',
    });
    const d1 = pump.dispatchNext(target);
    await new Promise((r) => setTimeout(r, 10));
    const s1 = await pump.stop(target);
    await d1;
    expect(s1.stoppedRunId).toBe(rStartErr.id);
    const settledStartErr = stores.runRepo.findRunByClientMessageId(
      conv.id,
      rStartErr.clientMessageId,
    );
    expect(settledStartErr?.state).toBe('stopped');
    expect(settledStartErr?.startedAt).not.toBeNull();

    // 2. Bind an active session, then send throws after abort -> interrupts session and keeps startedAt.
    const rOk = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Normal start',
    });
    await pump.dispatchNext(target);
    stores.runRepo.settleRun({ runId: rOk.id, state: 'completed' });

    (host.send as jest.Mock).mockImplementationOnce(
      (input: Parameters<BotSessionHostPort['send']>[0]) =>
        new Promise((_resolve, reject) => {
          input.signal?.addEventListener('abort', () => {
            reject(new Error('IPC error after possible send'));
          });
        }),
    );
    const rSendErr = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Throws during send',
    });
    const d2 = pump.dispatchNext(target);
    await new Promise((r) => setTimeout(r, 10));
    const s2 = await pump.stop(target);
    await d2;
    expect(s2.stoppedRunId).toBe(rSendErr.id);
    expect(interrupted).toEqual([`sdk-${started[0].tabId}`]);
    const settledSendErr = stores.runRepo.findRunByClientMessageId(
      conv.id,
      rSendErr.clientMessageId,
    );
    expect(settledSendErr?.state).toBe('stopped');
    expect(settledSendErr?.startedAt).not.toBeNull();
  });

  it('Major 2: live peer pump sharing SQLite must not claim locally rejected steer while host A is alive, and reconcile releases after owner death', async () => {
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

    let hostAAlive = true;
    const { host, sent } = createFakeHost();
    host.isProcessAlive = jest.fn(async (pid) =>
      pid === 111 ? hostAAlive : true,
    );
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const resolver = new BotRunConfigResolver(stores.botRepo, auth, host);

    const pumpA = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: resolver,
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 111, startedAt: 1000 }),
    });
    const pumpB = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: resolver,
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 222, startedAt: 2000 }),
    });

    const first = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Active on host A',
    });
    await pumpA.dispatchNext(target);

    (host.interruptTurn as jest.Mock).mockResolvedValueOnce(false);
    let failWrites = true;
    const origFailQueued = stores.runRepo.failQueuedRun.bind(stores.runRepo);
    const failSpy = jest
      .spyOn(stores.runRepo, 'failQueuedRun')
      .mockImplementation((runId, errorCode) => {
        if (failWrites) {
          throw new Error('SQLITE_BUSY');
        }
        return origFailQueued(runId, errorCode);
      });

    const steerClientId = randomUUID();
    try {
      await expect(
        pumpA.steer({
          target,
          clientMessageId: steerClientId,
          source: 'ui',
          prompt: 'Rejected on A while SQLite busy',
        }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });

      // Storage recovers and the original turn fails on host A, while host A stays alive.
      failWrites = false;
      stores.runRepo.settleRun({
        runId: first.id,
        state: 'failed',
        error: 'PROVIDER_SESSION_RUNTIME_FAILED',
      });

      const heldRow = stores.runRepo.findRunByClientMessageId(
        conv.id,
        steerClientId,
      );
      expect(heldRow?.state).toBe('queued');
      expect(heldRow?.steerPending).toBe(true);

      // Host B has an empty in-memory pendingSteerRejections set; reconcile & dispatch must NOT touch the held row while A is alive.
      await runBotReconcile({
        runRepository: stores.runRepo,
        sessionHost: host,
        hostIdentity: { pid: 222, startedAt: 2000 },
        isDispatching: (id) => pumpB.isDispatching(id),
        hasInFlightRollover: () => false,
      });
      await pumpB.dispatchNext(target);
      expect(sent).toHaveLength(0);

      // Even a duplicate retry on B must not send the held row while A is alive.
      const retriedOnB = await pumpB.steer({
        target,
        clientMessageId: steerClientId,
        source: 'ui',
        prompt: 'Rejected on A while SQLite busy',
      });
      expect(retriedOnB.state).toBe('queued');
      expect(retriedOnB.steerPending).toBe(true);
      expect(sent).toHaveLength(0);

      // Once host A actually dies, reconcile releases steer_pending (documented at-least-once after owner death).
      hostAAlive = false;
      await runBotReconcile({
        runRepository: stores.runRepo,
        sessionHost: host,
        hostIdentity: { pid: 222, startedAt: 2000 },
        isDispatching: (id) => pumpB.isDispatching(id),
        hasInFlightRollover: () => false,
      });
      const releasedRow = stores.runRepo.findRunByClientMessageId(
        conv.id,
        steerClientId,
      );
      expect(releasedRow?.steerPending).toBe(false);
    } finally {
      failSpy.mockImplementation(origFailQueued);
      failSpy.mockRestore();
      pumpA.dispose();
      pumpB.dispose();
    }
  });

  it('Major 2: concurrent-settlement branch releases steer_pending before ordinary FIFO dispatch, and confirmSteer releases atomically on confirmed interrupt', async () => {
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

    const { host, sent } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    const first = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'First active turn',
    });
    const ordinary = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Older ordinary follow-up',
    });
    await pump.dispatchNext(target);

    // 1. Concurrent settlement during unconfirmed interrupt releases steer_pending and preserves FIFO.
    (host.interruptTurn as jest.Mock).mockImplementationOnce(async () => {
      stores.runRepo.settleRun({ runId: first.id, state: 'completed' });
      return false;
    });
    const concurrentSteer = await pump.steer({
      target,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Steer hitting concurrent completion',
    });
    expect(sent.map((s) => s.runId)).toEqual([ordinary.id]);
    const concurrentRow = stores.runRepo.findRunByClientMessageId(
      conv.id,
      concurrentSteer.clientMessageId,
    );
    expect(concurrentRow?.steerPending).toBe(false);
    expect(concurrentRow?.state).toBe('queued');

    stores.runRepo.settleRun({ runId: ordinary.id, state: 'completed' });
    await pump.dispatchNext(target);
    expect(sent.map((s) => s.runId)).toEqual([ordinary.id, concurrentSteer.id]);

    // 2. Confirmed interrupt calls confirmSteer atomically (settles target steered and clears steer_pending).
    const laterOrdinary = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Later ordinary',
    });
    (host.interruptTurn as jest.Mock).mockResolvedValueOnce(true);
    const confirmedSteer = await pump.steer({
      target,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Confirmed steer',
    });
    expect(confirmedSteer.steerPending).toBe(false);
    expect(confirmedSteer.state).toBe('running');
    expect(sent.map((s) => s.runId)).toEqual([
      ordinary.id,
      concurrentSteer.id,
      confirmedSteer.id,
    ]);
    expect(stores.runRepo.findRun(conv.id, concurrentSteer.id)?.state).toBe(
      'steered',
    );
    expect(
      stores.runRepo.findConversation(bot.id, ROOT)?.queued.map((r) => r.id),
    ).toEqual([laterOrdinary.id]);
    pump.dispose();
  });

  it('Major 2: reconcile releases steer_pending only after dead owner settles, not while owner is alive', async () => {
    const bot = makeBot();
    stores.botRepo.save(bot, null);
    const conv = stores.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: ROOT,
    }).conversation;

    const ownerRun = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Run on foreign host',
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
      hostPid: 888_888,
      hostStartedAt: 1000,
      initialTabId: 'tab-foreign',
    });
    const steerRow = enqueueOrThrow(stores.runRepo, {
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Pending steer on foreign run',
      steersRunId: ownerRun.id,
    });

    let foreignAlive = true;
    const { host } = createFakeHost();
    host.isProcessAlive = jest.fn(async (pid) =>
      pid === 888_888 ? foreignAlive : true,
    );

    await runBotReconcile({
      runRepository: stores.runRepo,
      sessionHost: host,
      hostIdentity: { pid: 555, startedAt: 2000 },
      isDispatching: () => false,
      hasInFlightRollover: () => false,
    });
    expect(stores.runRepo.findRun(conv.id, ownerRun.id)?.state).toBe(
      'starting',
    );
    expect(stores.runRepo.findRun(conv.id, steerRow.id)?.steerPending).toBe(
      true,
    );

    foreignAlive = false;
    const rec = await runBotReconcile({
      runRepository: stores.runRepo,
      sessionHost: host,
      hostIdentity: { pid: 555, startedAt: 2000 },
      isDispatching: () => false,
      hasInFlightRollover: () => false,
    });
    expect(rec.interruptedRuns).toBe(1);
    expect(stores.runRepo.findRun(conv.id, ownerRun.id)?.state).toBe(
      'interrupted',
    );
    expect(stores.runRepo.findRun(conv.id, steerRow.id)?.steerPending).toBe(
      false,
    );
  });

  it('M3 Finding 1: peer pump B with deferred config resolution across A confirmation claims the steer instead of older work', async () => {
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

    const { host, sent } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const resolverA = new BotRunConfigResolver(stores.botRepo, auth, host);
    const resolverB = new BotRunConfigResolver(stores.botRepo, auth, host);

    let releaseResolveB: (() => void) | undefined;
    const origResolveB = resolverB.resolveForClaim.bind(resolverB);
    jest
      .spyOn(resolverB, 'resolveForClaim')
      .mockImplementationOnce(async (botId, workspaceRoot) => {
        await new Promise<void>((resolve) => {
          releaseResolveB = resolve;
        });
        return origResolveB(botId, workspaceRoot);
      });

    const pumpA = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: resolverA,
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 111, startedAt: 1000 }),
    });
    const pumpB = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: resolverB,
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 222, startedAt: 2000 }),
    });

    try {
      const first = enqueueOrThrow(stores.runRepo, {
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'Active on A',
      });
      await pumpA.dispatchNext(target);

      const older = enqueueOrThrow(stores.runRepo, {
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'Older follow-up',
      });
      const steer = enqueueOrThrow(stores.runRepo, {
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'Pending steer',
        steersRunId: first.id,
      });

      // Simulate target settled as steered while steer still has steer_pending=1 before A confirms.
      stores.runRepo.settleRun({ runId: first.id, state: 'steered' });

      // Start B's dispatch; B sees older as first eligible run and pauses in resolveForClaim.
      const dispatchBPromise = pumpB.dispatchNext(target);
      for (let i = 0; i < 20 && !releaseResolveB; i++) {
        await new Promise((r) => setTimeout(r, 1));
      }

      // While B is resolving config, A confirms the steer.
      stores.runRepo.confirmSteer({
        targetRunId: first.id,
        steerRunId: steer.id,
      });

      releaseResolveB?.();
      await dispatchBPromise;

      expect(sent.map((s) => s.runId)).toEqual([steer.id]);
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.queued.map((r) => r.id),
      ).toEqual([older.id]);
    } finally {
      pumpA.dispose();
      pumpB.dispose();
    }
  });

  it('M3 Finding 2: self-heals a stranded steer in the same process when releaseSteerPending fails once after target completion (dispatchNext and same-ID steer recovery)', async () => {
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

    const { host, sent } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    const origRelease = stores.runRepo.releaseSteerPending.bind(stores.runRepo);
    const releaseSpy = jest.spyOn(stores.runRepo, 'releaseSteerPending');

    try {
      // Case 1: recovery via dispatchNext
      const first = enqueueOrThrow(stores.runRepo, {
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'Active run 1',
      });
      await pump.dispatchNext(target);

      (host.interruptTurn as jest.Mock).mockImplementationOnce(async () => {
        stores.runRepo.settleRun({ runId: first.id, state: 'completed' });
        return false;
      });
      releaseSpy.mockImplementationOnce(() => {
        throw new Error('SQLITE_BUSY');
      });

      const steer1ClientId = randomUUID();
      await expect(
        pump.steer({
          target,
          clientMessageId: steer1ClientId,
          source: 'ui',
          prompt: 'Steer 1 hitting release failure',
        }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });

      const stranded1 = stores.runRepo.findRunByClientMessageId(
        conv.id,
        steer1ClientId,
      );
      expect(stranded1?.state).toBe('queued');
      expect(stranded1?.steerPending).toBe(true);

      // Storage recovers; dispatchNext in the same process self-heals and sends steer1 without repeating interruptTurn.
      releaseSpy.mockImplementation(origRelease);
      await pump.dispatchNext(target);
      expect(sent.map((s) => s.runId)).toEqual([stranded1?.id]);
      expect(
        stores.runRepo.findRunByClientMessageId(conv.id, steer1ClientId),
      ).toMatchObject({ state: 'running', steerPending: false });
      expect(host.interruptTurn).toHaveBeenCalledTimes(1);

      // Case 2: recovery via same-ID steer retry
      const steer1Id = stranded1?.id;
      if (!steer1Id) throw new Error('Expected steer1Id');
      (host.interruptTurn as jest.Mock).mockImplementationOnce(async () => {
        stores.runRepo.settleRun({ runId: steer1Id, state: 'completed' });
        return false;
      });
      releaseSpy.mockImplementationOnce(() => {
        throw new Error('SQLITE_BUSY');
      });

      const steer2ClientId = randomUUID();
      await expect(
        pump.steer({
          target,
          clientMessageId: steer2ClientId,
          source: 'ui',
          prompt: 'Steer 2 hitting release failure',
        }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });

      releaseSpy.mockImplementation(origRelease);
      const recovered2 = await pump.steer({
        target,
        clientMessageId: steer2ClientId,
        source: 'ui',
        prompt: 'Steer 2 hitting release failure',
      });
      expect(recovered2.state).toBe('running');
      expect(recovered2.steerPending).toBe(false);
      expect(sent.map((s) => s.runId)).toEqual([steer1Id, recovered2.id]);
      expect(host.interruptTurn).toHaveBeenCalledTimes(2);
    } finally {
      releaseSpy.mockImplementation(origRelease);
      releaseSpy.mockRestore();
      pump.dispose();
    }
  });

  it('M3 Finding 2: recovers in-process when confirmSteer fails once after successful interrupt (dispatchNext, same-ID steer, and Stop)', async () => {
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

    const { host, sent } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    const origConfirm = stores.runRepo.confirmSteer.bind(stores.runRepo);
    const confirmSpy = jest.spyOn(stores.runRepo, 'confirmSteer');

    try {
      // Case 1: confirmSteer fails once after interruptTurn(true); dispatchNext recovers ahead of older work.
      const first = enqueueOrThrow(stores.runRepo, {
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'Active run 1',
      });
      await pump.dispatchNext(target);
      const older = enqueueOrThrow(stores.runRepo, {
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'Older follow-up',
      });

      (host.interruptTurn as jest.Mock).mockResolvedValueOnce(true);
      confirmSpy.mockImplementationOnce(() => {
        throw new Error('SQLITE_BUSY');
      });

      const steer1ClientId = randomUUID();
      await expect(
        pump.steer({
          target,
          clientMessageId: steer1ClientId,
          source: 'ui',
          prompt: 'Steer 1 hitting confirm failure',
        }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });

      confirmSpy.mockImplementation(origConfirm);
      await pump.dispatchNext(target);

      const steer1Row = stores.runRepo.findRunByClientMessageId(
        conv.id,
        steer1ClientId,
      );
      expect(stores.runRepo.findRun(conv.id, first.id)?.state).toBe('steered');
      expect(steer1Row?.steerPending).toBe(false);
      expect(steer1Row?.state).toBe('running');
      expect(sent.map((s) => s.runId)).toEqual([steer1Row?.id]);
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.queued.map((r) => r.id),
      ).toEqual([older.id]);
      expect(host.interruptTurn).toHaveBeenCalledTimes(1);

      // Case 2: confirmSteer fails once after interruptTurn(true); same-ID steer retry recovers without repeating interruptTurn.
      const steer1Id = steer1Row?.id;
      if (!steer1Id) throw new Error('Expected steer1Id');
      (host.interruptTurn as jest.Mock).mockResolvedValueOnce(true);
      confirmSpy.mockImplementationOnce(() => {
        throw new Error('SQLITE_BUSY');
      });

      const steer2ClientId = randomUUID();
      await expect(
        pump.steer({
          target,
          clientMessageId: steer2ClientId,
          source: 'ui',
          prompt: 'Steer 2 hitting confirm failure',
        }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });

      confirmSpy.mockImplementation(origConfirm);
      const recovered2 = await pump.steer({
        target,
        clientMessageId: steer2ClientId,
        source: 'ui',
        prompt: 'Steer 2 hitting confirm failure',
      });
      expect(stores.runRepo.findRun(conv.id, steer1Id)?.state).toBe('steered');
      expect(recovered2.state).toBe('running');
      expect(recovered2.steerPending).toBe(false);
      expect(sent.map((s) => s.runId)).toEqual([steer1Id, recovered2.id]);
      expect(host.interruptTurn).toHaveBeenCalledTimes(2);

      // Case 3: Stop cancels superseded pending confirmation cleanly.
      (host.interruptTurn as jest.Mock).mockResolvedValueOnce(true);
      confirmSpy.mockImplementationOnce(() => {
        throw new Error('SQLITE_BUSY');
      });
      const steer3ClientId = randomUUID();
      await expect(
        pump.steer({
          target,
          clientMessageId: steer3ClientId,
          source: 'ui',
          prompt: 'Steer 3 superseded by Stop',
        }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });

      confirmSpy.mockImplementation(origConfirm);
      (host.interruptTurn as jest.Mock).mockResolvedValueOnce(true);
      const stopResult = await pump.stop(target);
      expect(stopResult.stoppedRunId).toBe(recovered2.id);
      expect(
        stores.runRepo.findRunByClientMessageId(conv.id, steer3ClientId)?.state,
      ).toBe('cancelled');
      expect(pump.hasPendingSteerConfirmation(conv.id)).toBe(false);
    } finally {
      confirmSpy.mockImplementation(origConfirm);
      confirmSpy.mockRestore();
      pump.dispose();
    }
  });

  it('M3 Finding 2: does not release a held steer whose target is still active or owned by another host', async () => {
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

    const { host, sent } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    try {
      // 1. Active target owned by this host: held steer stays held.
      const active = enqueueOrThrow(stores.runRepo, {
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'Active run',
      });
      await pump.dispatchNext(target);

      const heldClientId = randomUUID();
      const heldSteer = enqueueOrThrow(stores.runRepo, {
        conversationId: conv.id,
        clientMessageId: heldClientId,
        source: 'ui',
        prompt: 'Held steer while target active',
        steersRunId: active.id,
      });
      await pump.dispatchNext(target);
      expect(stores.runRepo.findRun(conv.id, heldSteer.id)?.steerPending).toBe(
        true,
      );
      const retryHeld = await pump.steer({
        target,
        clientMessageId: heldClientId,
        source: 'ui',
        prompt: 'Held steer while target active',
      });
      expect(retryHeld.steerPending).toBe(true);
      expect(sent).toHaveLength(0);

      // 2. Terminal target owned by a different host: pump self-heal must NOT release it.
      stores.runRepo.settleRun({ runId: active.id, state: 'completed' });
      stores.runRepo.releaseSteerPending(heldSteer.id);
      await pump.dispatchNext(target);
      stores.runRepo.settleRun({ runId: heldSteer.id, state: 'completed' });

      const foreignPump = new BotRunPump({
        runRepository: stores.runRepo,
        configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
        sessionHost: host,
        newId: stores.newId,
        hostIdentity: () => ({ pid: 999, startedAt: 9999 }),
      });
      const foreignSteerClientId = randomUUID();
      const foreignHeld = enqueueOrThrow(stores.runRepo, {
        conversationId: conv.id,
        clientMessageId: foreignSteerClientId,
        source: 'ui',
        prompt: 'Held steer for target owned by pid 123',
        steersRunId: heldSteer.id,
      });
      await foreignPump.dispatchNext(target);
      expect(
        stores.runRepo.findRun(conv.id, foreignHeld.id)?.steerPending,
      ).toBe(true);
      const retryForeign = await foreignPump.steer({
        target,
        clientMessageId: foreignSteerClientId,
        source: 'ui',
        prompt: 'Held steer for target owned by pid 123',
      });
      expect(retryForeign.steerPending).toBe(true);
      foreignPump.dispose();
    } finally {
      pump.dispose();
    }
  });

  it('S3: tracks per-conversation stopGeneration, refuses steer when Stop completes while waiting for lock, and keeps existing-id lookup working', async () => {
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

    const { host, started, sent, interrupted } = createFakeHost();
    const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
    const pump = new BotRunPump({
      runRepository: stores.runRepo,
      configResolver: new BotRunConfigResolver(stores.botRepo, auth, host),
      sessionHost: host,
      newId: stores.newId,
      hostIdentity: () => ({ pid: 123, startedAt: 1000 }),
    });

    try {
      expect(pump.stopGeneration(conv.id)).toBe(0);

      const activeClientId = randomUUID();
      const active = enqueueOrThrow(stores.runRepo, {
        conversationId: conv.id,
        clientMessageId: activeClientId,
        source: 'ui',
        prompt: 'Active run',
      });
      await pump.dispatchNext(target);
      expect(started).toHaveLength(1);

      // Hold the conversation lock inside stop() via a deferred interruptTurn.
      let resolveInterrupt: ((confirmed: boolean) => void) | null = null;
      (host.interruptTurn as jest.Mock).mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveInterrupt = resolve;
          }),
      );

      const capturedGen = pump.stopGeneration(conv.id);
      const stopPromise = pump.stop(target);
      while (resolveInterrupt === null) {
        await new Promise((r) => setTimeout(r, 5));
      }
      expect(pump.stopGeneration(conv.id)).toBe(capturedGen + 1);

      // Queue steer while stop() holds the conversation lock.
      const refusedSteerClientId = randomUUID();
      const steerPromise = pump.steer({
        target,
        clientMessageId: refusedSteerClientId,
        source: 'ui',
        prompt: 'Steer queued behind stop lock',
        expectedStopGeneration: capturedGen,
      });

      const finishInterrupt = resolveInterrupt as (confirmed: boolean) => void;
      finishInterrupt(true);

      const stopResult = await stopPromise;
      expect(stopResult.stoppedRunId).toBe(active.id);

      await expect(steerPromise).rejects.toMatchObject({
        code: 'SESSION_ENDED',
        message: 'Stopped by the user before the message started.',
      });
      expect(
        stores.runRepo.findRunByClientMessageId(conv.id, refusedSteerClientId),
      ).toBeNull();
      expect(interrupted).toEqual([]);
      expect(sent).toHaveLength(0);

      // Existing-id lookup still returns the stopped run even with stale expectedStopGeneration.
      const existing = await pump.steer({
        target,
        clientMessageId: activeClientId,
        source: 'ui',
        prompt: 'Active run',
        expectedStopGeneration: capturedGen,
      });
      expect(existing.id).toBe(active.id);
      expect(existing.state).toBe('stopped');

      // A subsequent steer with the current generation succeeds.
      const nextClientId = randomUUID();
      const nextSteer = await pump.steer({
        target,
        clientMessageId: nextClientId,
        source: 'ui',
        prompt: 'Subsequent steer',
        expectedStopGeneration: pump.stopGeneration(conv.id),
      });
      expect(nextSteer.state).toBe('running');
      expect(sent).toHaveLength(1);
    } finally {
      pump.dispose();
    }

    expect(pump.stopGeneration(conv.id)).toBe(0);
  });
});
