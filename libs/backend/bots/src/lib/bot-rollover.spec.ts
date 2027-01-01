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
import { BotRolloverCoordinator } from './bot-rollover';
import { BotRunConfigResolver, toBotConversation } from './bot-run-config';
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

function createStores() {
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
  let seq = 0;
  const now = 10_000;
  const botRepo = new SqliteBotRepository({ db }, { debug: jest.fn() });
  botRepo.configure({ now: () => now });
  const runRepo = new SqliteBotRunRepository({ db }, { debug: jest.fn() });
  runRepo.configure({
    now: () => now,
    newId: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
  });
  return {
    raw,
    botRepo,
    runRepo,
    newId: () => `20000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
  };
}

function makeBot(): BotDefinitionV2 {
  return {
    schemaVersion: 2,
    id: randomUUID(),
    revision: 1,
    name: 'RolloverBot',
    description: '',
    instructions: 'Continue across sessions.',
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
  };
}

function setupActiveConversation(stores: ReturnType<typeof createStores>) {
  const bot = makeBot();
  stores.botRepo.save(bot, null);
  const conv = stores.runRepo.openConversation({
    botId: bot.id,
    workspaceRoot: ROOT,
  }).conversation;
  const enqueued = stores.runRepo.enqueue({
    conversationId: conv.id,
    clientMessageId: randomUUID(),
    source: 'ui',
    prompt: 'Initial message',
  });
  if (enqueued.status !== 'enqueued') throw new Error('Expected enqueued');
  const r1 = enqueued.run;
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
    hostPid: 100,
    hostStartedAt: 1000,
    initialTabId: 'tab-old',
  });
  if (claimed.status !== 'claimed') throw new Error('Expected claim');
  stores.runRepo.bindSession('tab-old', 'sdk-old');
  stores.runRepo.settleRun({ runId: r1.id, state: 'completed' });
  return { bot, conv, oldLink: claimed.link };
}

function createHarness(
  stores: ReturnType<typeof createStores>,
  overrides: {
    summarize?: BotSessionHostPort['summarize'];
    start?: BotSessionHostPort['start'];
    rolloverTimeoutMs?: number;
    summarizeTimeoutMs?: number;
  } = {},
) {
  const endedSessions: string[] = [];
  const startedInputs: Parameters<BotSessionHostPort['start']>[0][] = [];
  const summarizeInputs: Parameters<BotSessionHostPort['summarize']>[0][] = [];
  const listeners = new Set<(event: BotHostEvent) => void>();
  const onQueueReady = jest.fn(async () => undefined);
  const logger = { debug: jest.fn() };

  const host: BotSessionHostPort = {
    resolve: jest.fn(async () => ({
      ok: true as const,
      runtime: 'claude-sdk' as const,
      providerId: 'claude-cli',
      model: 'claude-sonnet-4-6',
      hostDeny: ['execute_code'],
    })),
    start: jest.fn(async (input) => {
      startedInputs.push(input);
      if (overrides.start) return overrides.start(input);
      const sessionId = `sdk-${input.tabId}`;
      emit({ type: 'session-bound', tabId: input.tabId, sessionId });
      emit({
        type: 'turn-settled',
        tabId: input.tabId,
        sessionId,
        outcome: 'completed',
      });
      return { started: true as const, sessionId };
    }),
    send: jest.fn(async () => ({ sent: true as const })),
    retireForRevision: jest.fn(async () => undefined),
    interruptTurn: jest.fn(async () => true),
    end: jest.fn(async (sessionId) => {
      endedSessions.push(sessionId);
    }),
    contextUsage: () => null,
    summarize: jest.fn(async (input) => {
      summarizeInputs.push(input);
      if (overrides.summarize) return overrides.summarize(input);
      return { ok: true as const, text: 'Short summary' };
    }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  const auth: BotWorkspaceAuthorizationPort = { authorize: async () => ROOT };
  const coordinator = new BotRolloverCoordinator({
    runRepository: stores.runRepo,
    configResolver: new BotRunConfigResolver(
      stores.botRepo,
      auth,
      host,
      logger,
    ),
    sessionHost: host,
    newId: stores.newId,
    hostIdentity: () => ({ pid: 555, startedAt: 2000 }),
    summarizeTimeoutMs: overrides.summarizeTimeoutMs,
    rolloverTimeoutMs: overrides.rolloverTimeoutMs,
    onQueueReady,
    toConversation: (snap, bot) => toBotConversation(snap, bot, null),
    logger,
  });
  const unsub = host.subscribe((event) => coordinator.onHostEvent(event));

  function emit(event: BotHostEvent) {
    for (const listener of [...listeners]) listener(event);
  }

  return {
    coordinator,
    host,
    endedSessions,
    startedInputs,
    summarizeInputs,
    onQueueReady,
    logger,
    emit,
    cleanup: () => {
      unsub();
      coordinator.dispose();
    },
  };
}

describe('BotRolloverCoordinator', () => {
  let stores: ReturnType<typeof createStores>;

  beforeEach(() => {
    stores = createStores();
  });

  afterEach(() => {
    stores.raw.close();
  });

  it('commits rollover atomically after candidate binds and settles, truncating summary to 8000 chars', async () => {
    const { bot, conv, oldLink } = setupActiveConversation(stores);
    const longSummary = 'x'.repeat(9_000);
    const h = createHarness(stores, {
      summarize: async () => ({ ok: true, text: longSummary }),
    });
    try {
      const result = await h.coordinator.rollover(bot.id, ROOT);
      expect(result.outcome).toBe('rolled-over');
      expect(result.conversation.phase).toBe('idle');
      expect(result.conversation.lastRolloverFailure).toBeNull();
      expect(result.conversation.activeLink?.id).not.toBe(oldLink.id);
      expect(result.conversation.activeLink?.predecessorId).toBe(oldLink.id);

      const newLinkId = result.conversation.activeLink?.id;
      const { links } = stores.runRepo.listRuns({ conversationId: conv.id });
      const storedOld = links.find((l) => l.id === oldLink.id);
      const storedNew = links.find((l) => l.id === newLinkId);
      expect(storedOld?.state).toBe('superseded');
      expect(storedOld?.successorId).toBe(newLinkId);
      expect(storedNew?.state).toBe('active');
      expect(storedNew?.handoffSummary).toHaveLength(8_000);
      expect(h.startedInputs[0].systemPrompt).toContain(
        `[Rollover Handoff Summary]\n${'x'.repeat(8_000)}`,
      );
      expect(h.endedSessions).toEqual(['sdk-old']);
      expect(h.onQueueReady).toHaveBeenCalledWith(conv.id, bot.id, ROOT);
    } finally {
      h.cleanup();
    }
  });

  it('keeps old link active on summary failure and sanitizes leaked local paths', async () => {
    const { bot, conv, oldLink } = setupActiveConversation(stores);
    const h = createHarness(stores, {
      summarize: async () => ({
        ok: false,
        code: 'PROVIDER_SESSION_RUNTIME_FAILED',
        reason: 'ENOENT reading /Users/alice/.ssh/id_rsa',
      }),
    });
    try {
      const result = await h.coordinator.rollover(bot.id, ROOT);
      expect(result.outcome).toBe('kept');
      expect(result.reason).toContain('PROVIDER_SESSION_RUNTIME_FAILED');
      expect(result.reason).not.toContain('/Users/alice');
      expect(result.conversation.activeLink?.id).toBe(oldLink.id);
      expect(result.conversation.lastRolloverFailure).toBe(result.reason);
      expect(h.logger.debug).toHaveBeenCalled();
      expect(h.onQueueReady).toHaveBeenCalledWith(conv.id, bot.id, ROOT);
    } finally {
      h.cleanup();
    }
  });

  it('keeps old link active on candidate start failure', async () => {
    const { bot, oldLink } = setupActiveConversation(stores);
    const h = createHarness(stores, {
      start: async () => ({
        started: false,
        code: 'PROVIDER_SESSION_UNAVAILABLE',
        reason: 'Spawn failed at C:\\secret\\bin',
      }),
    });
    try {
      const result = await h.coordinator.rollover(bot.id, ROOT);
      expect(result.outcome).toBe('kept');
      expect(result.reason).toContain('PROVIDER_SESSION_UNAVAILABLE');
      expect(result.reason).not.toContain('C:\\secret');
      expect(result.conversation.activeLink?.id).toBe(oldLink.id);
      expect(result.conversation.lastRolloverFailure).toBe(result.reason);
      const { links } = stores.runRepo.listRuns({
        conversationId: result.conversation.id,
      });
      expect(links.some((l) => l.state === 'failed')).toBe(true);
    } finally {
      h.cleanup();
    }
  });

  it('keeps old link active and ends candidate on bind/rollover timeout', async () => {
    const { bot, oldLink } = setupActiveConversation(stores);
    const h = createHarness(stores, {
      rolloverTimeoutMs: 25,
      start: async (input) => ({
        started: true,
        sessionId: `sdk-${input.tabId}`,
      }),
    });
    try {
      const result = await h.coordinator.rollover(bot.id, ROOT);
      expect(result).toMatchObject({
        outcome: 'kept',
        reason: 'Rollover timed out.',
      });
      expect(result.conversation.activeLink?.id).toBe(oldLink.id);
      expect(h.endedSessions).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });

  it('keeps old link active on kickoff turn failure and commit failure', async () => {
    const { bot, conv, oldLink } = setupActiveConversation(stores);
    const h1 = createHarness(stores, {
      start: async (input) => {
        setTimeout(() => {
          h1.emit({
            type: 'turn-settled',
            tabId: input.tabId,
            sessionId: `sdk-${input.tabId}`,
            outcome: 'failed',
            error: 'Kickoff crashed',
          });
        }, 0);
        return { started: true, sessionId: `sdk-${input.tabId}` };
      },
    });
    try {
      const failTurn = await h1.coordinator.rollover(bot.id, ROOT);
      expect(failTurn.outcome).toBe('kept');
      expect(failTurn.reason).toContain('PROVIDER_SESSION_RUNTIME_FAILED');
      expect(failTurn.reason).not.toContain('Kickoff crashed');
      expect(failTurn.conversation.activeLink?.id).toBe(oldLink.id);
    } finally {
      h1.cleanup();
    }

    const h2 = createHarness(stores);
    jest.spyOn(stores.runRepo, 'commitRollover').mockImplementationOnce(() => {
      throw new Error('Disk full at /var/sqlite/db.sqlite');
    });
    try {
      const failCommit = await h2.coordinator.rollover(bot.id, ROOT);
      expect(failCommit.outcome).toBe('kept');
      expect(failCommit.reason).not.toContain('/var/sqlite');
      expect(failCommit.reason).not.toContain('Disk full');
      expect(h2.logger.debug).toHaveBeenCalled();
      expect(failCommit.conversation.activeLink?.id).toBe(oldLink.id);
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).toBeNull();
      expect(h2.onQueueReady).toHaveBeenCalledWith(conv.id, bot.id, ROOT);
    } finally {
      h2.cleanup();
    }
  });

  it('ignores late events after candidate failure and supports cancel during rollover', async () => {
    const { bot, conv, oldLink } = setupActiveConversation(stores);
    let capturedTabId = '';
    const h = createHarness(stores, {
      start: async (input) => {
        capturedTabId = input.tabId;
        return { started: true };
      },
    });
    try {
      const pending = h.coordinator.rollover(bot.id, ROOT);
      // Wait a tick for start() to run and capture tabId
      await new Promise((r) => setTimeout(r, 10));
      await h.coordinator.cancel(conv.id, 'Stopped by user.');
      const res = await pending;
      expect(res).toMatchObject({
        outcome: 'kept',
        reason: 'Stopped by user.',
      });
      expect(res.conversation.activeLink?.id).toBe(oldLink.id);
      expect(h.onQueueReady).not.toHaveBeenCalled();

      // Late session-bound and turn-settled for failed candidate must be ignored.
      expect(() =>
        h.emit({
          type: 'session-bound',
          tabId: capturedTabId,
          sessionId: 'late-sdk',
        }),
      ).not.toThrow();
      expect(() =>
        h.emit({
          type: 'turn-settled',
          tabId: capturedTabId,
          sessionId: 'late-sdk',
          outcome: 'completed',
        }),
      ).not.toThrow();
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.activeLink?.id,
      ).toBe(oldLink.id);
    } finally {
      h.cleanup();
    }
  });

  it('persists tool-free summary and kickoff rollover runs with current revision/policy and supports immediate second rollover', async () => {
    const { bot, conv, oldLink } = setupActiveConversation(stores);
    stores.botRepo.save(
      {
        ...bot,
        revision: 2,
        approvalRules: { mode: 'ask' },
        toolRequirements: { allow: [], deny: ['Bash'] },
        updatedAt: 2000,
      },
      1,
    );
    const beginSpy = jest.spyOn(stores.runRepo, 'beginRollover');
    const h = createHarness(stores);
    try {
      const res = await h.coordinator.rollover(bot.id, ROOT);
      expect(res.outcome).toBe('rolled-over');
      expect(beginSpy).toHaveBeenCalledWith(conv.id, expect.any(String), {
        pid: 555,
        startedAt: 2000,
      });
      expect(h.summarizeInputs[0].config.policy).toEqual({
        mode: 'deny',
        initialLevel: 'ask',
        allow: [],
        deny: ['Bash'],
        hostDeny: ['execute_code'],
        noTools: true,
      });
      expect(h.summarizeInputs[0].runId).toEqual(expect.any(String));

      const summaryRun = stores.runRepo.activeOrLatestRun(oldLink.id);
      expect(summaryRun?.kind).toBe('rollover');
      expect(summaryRun?.revision).toBe(2);
      expect(summaryRun?.config?.policy.mode).toBe('deny');
      expect(summaryRun?.config?.policy.noTools).toBe(true);
      expect(summaryRun?.state).toBe('completed');

      const promotedLinkId = res.conversation.activeLink?.id;
      if (!promotedLinkId) throw new Error('Expected promoted link');
      const directKickoff = stores.runRepo.activeOrLatestRun(promotedLinkId);
      expect(directKickoff?.kind).toBe('rollover');
      expect(directKickoff?.revision).toBe(2);
      expect(directKickoff?.config?.policy.deny).toEqual(['Bash']);
      expect(directKickoff?.state).toBe('completed');
      expect(h.startedInputs[0].runId).toBe(directKickoff?.id);

      // Immediate second rollover succeeds and binds its own rollover runs on the new chain.
      const second = await h.coordinator.rollover(bot.id, ROOT);
      expect(second.outcome).toBe('rolled-over');
      expect(second.conversation.activeLink?.predecessorId).toBe(
        promotedLinkId,
      );
      const secondPromotedId = second.conversation.activeLink?.id;
      if (!secondPromotedId) throw new Error('Expected second promoted link');
      const secondDirect = stores.runRepo.activeOrLatestRun(secondPromotedId);
      expect(secondDirect?.kind).toBe('rollover');
      expect(secondDirect?.state).toBe('completed');
    } finally {
      h.cleanup();
    }
  });

  it('interrupts and awaits summary turn on stop before releasing token, and retires late start without unhandled rejection', async () => {
    const { bot, conv, oldLink } = setupActiveConversation(stores);
    let resolveSummary!: (v: { ok: false; reason: string }) => void;
    let tokenDuringSummarize: string | null = null;

    const h1 = createHarness(stores, {
      summarize: () =>
        new Promise((resolve) => {
          resolveSummary = resolve;
        }),
    });
    (h1.host.interruptTurn as jest.Mock).mockImplementationOnce(async () => {
      tokenDuringSummarize =
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken ?? null;
      return true;
    });

    try {
      const pendingRollover = h1.coordinator.rollover(bot.id, ROOT);
      await new Promise((r) => setTimeout(r, 10));

      let cancelResolved = false;
      const cancelPromise = h1.coordinator
        .cancel(conv.id, 'Stopped by user.')
        .then(() => {
          cancelResolved = true;
        });
      await new Promise((r) => setTimeout(r, 15));

      // Cancel must interrupt old session and wait for summary turn before clearing token.
      expect(h1.host.interruptTurn).toHaveBeenCalledWith('sdk-old');
      expect(tokenDuringSummarize).not.toBeNull();
      expect(cancelResolved).toBe(false);
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).not.toBeNull();

      resolveSummary({ ok: false, reason: 'interrupted' });
      await cancelPromise;
      const res = await pendingRollover;
      expect(res).toMatchObject({
        outcome: 'kept',
        reason: 'Stopped by user.',
      });
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).toBeNull();
    } finally {
      h1.cleanup();
    }

    // Delayed start cancelled mid-flight must not produce unhandledRejection and must retire late session.
    const rejections: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    let resolveDelayedStart!: (v: { started: true; sessionId: string }) => void;
    const h2 = createHarness(stores, {
      start: () =>
        new Promise((resolve) => {
          resolveDelayedStart = resolve;
        }),
    });
    try {
      const pending = h2.coordinator.rollover(bot.id, ROOT);
      await new Promise((r) => setTimeout(r, 10));
      await h2.coordinator.cancel(conv.id, 'Stopped by user.');
      const res = await pending;
      expect(res.outcome).toBe('kept');
      expect(res.conversation.activeLink?.id).toBe(oldLink.id);

      resolveDelayedStart({ started: true, sessionId: 'late-cand-session' });
      await new Promise((r) => setTimeout(r, 15));
      expect(h2.endedSessions).toContain('late-cand-session');
      expect(rejections).toHaveLength(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      h2.cleanup();
    }
  });

  it('treats commitRollover as final when post-commit queue callback throws without ending promoted session', async () => {
    const { bot, conv, oldLink } = setupActiveConversation(stores);
    const h = createHarness(stores);
    h.onQueueReady.mockRejectedValueOnce(
      new Error('SQLITE_BUSY on queue pump'),
    );

    try {
      await expect(h.coordinator.rollover(bot.id, ROOT)).rejects.toMatchObject({
        code: 'PERSISTENCE_UNAVAILABLE',
      });
      const snap = stores.runRepo.findConversation(bot.id, ROOT);
      expect(snap?.conversation.rolloverToken).toBeNull();
      expect(snap?.activeLink?.id).not.toBe(oldLink.id);
      expect(snap?.activeLink?.predecessorId).toBe(oldLink.id);
      expect(h.endedSessions).toEqual(['sdk-old']);
      expect(h.logger.debug).toHaveBeenCalled();
      expect(h.onQueueReady).toHaveBeenCalledWith(conv.id, bot.id, ROOT);
    } finally {
      h.cleanup();
    }
  });

  it('B2: aborts rollover and keeps old link if bot is edited to deny Bash or disabled while summary is pending', async () => {
    const { bot, oldLink } = setupActiveConversation(stores);
    const h1 = createHarness(stores, {
      summarize: async () => {
        stores.botRepo.save(
          {
            ...bot,
            revision: 2,
            toolRequirements: { allow: [], deny: ['Bash'] },
            updatedAt: 2000,
          },
          1,
        );
        return { ok: true, text: 'Summary before edit took effect' };
      },
    });
    try {
      const editedRes = await h1.coordinator.rollover(bot.id, ROOT);
      expect(editedRes.outcome).toBe('kept');
      expect(editedRes.reason).toContain('BOT_REVISION_CONFLICT');
      expect(editedRes.conversation.activeLink?.id).toBe(oldLink.id);
      expect(h1.startedInputs).toHaveLength(0);
    } finally {
      h1.cleanup();
    }

    const h2 = createHarness(stores, {
      summarize: async () => {
        stores.botRepo.save(
          {
            ...bot,
            revision: 3,
            enabled: false,
            updatedAt: 3000,
          },
          2,
        );
        return { ok: true, text: 'Summary before disable' };
      },
    });
    try {
      const disabledRes = await h2.coordinator.rollover(bot.id, ROOT);
      expect(disabledRes.outcome).toBe('kept');
      expect(disabledRes.reason).toContain('BOT_DISABLED');
      expect(disabledRes.conversation.activeLink?.id).toBe(oldLink.id);
      expect(h2.startedInputs).toHaveLength(0);
    } finally {
      h2.cleanup();
    }
  });

  it('M1: retires old session before releasing rollover token on false interrupt and summary timeout', async () => {
    const { bot, conv, oldLink } = setupActiveConversation(stores);
    const h1 = createHarness(stores, {
      summarize: () => new Promise(() => undefined),
    });
    (h1.host.interruptTurn as jest.Mock).mockResolvedValueOnce(false);
    try {
      const pending = h1.coordinator.rollover(bot.id, ROOT);
      await new Promise((r) => setTimeout(r, 10));
      await h1.coordinator.cancel(conv.id, 'Stopped by user.');
      const res = await pending;
      expect(res.outcome).toBe('kept');
      expect(res.conversation.activeLink?.id).toBe(oldLink.id);
      expect(h1.endedSessions).toContain('sdk-old');
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).toBeNull();
    } finally {
      h1.cleanup();
    }

    // Timeout during summary does not treat timeout as completion: retires query before releasing token.
    const h2 = createHarness(stores, {
      summarizeTimeoutMs: 15,
      summarize: () => new Promise(() => undefined),
    });
    try {
      const res2 = await h2.coordinator.rollover(bot.id, ROOT);
      expect(res2.outcome).toBe('kept');
      expect(h2.endedSessions).toContain('sdk-old');
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).toBeNull();
    } finally {
      h2.cleanup();
    }

    // If both summary settlement and retirement fail, token is NOT released.
    const h3 = createHarness(stores, {
      summarizeTimeoutMs: 15,
      summarize: () => new Promise(() => undefined),
    });
    (h3.host.end as jest.Mock).mockRejectedValueOnce(
      new Error('Retire failed'),
    );
    try {
      await h3.coordinator.rollover(bot.id, ROOT);
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).not.toBeNull();
    } finally {
      h3.cleanup();
    }
  });

  it('M2: retires stale live query before summarizing across revisions', async () => {
    const { bot, oldLink } = setupActiveConversation(stores);
    stores.botRepo.save(
      {
        ...bot,
        revision: 2,
        instructions: 'Updated rev 2 instructions.',
        updatedAt: 2000,
      },
      1,
    );
    const callOrder: string[] = [];
    const h = createHarness(stores, {
      start: async () => ({
        started: false,
        code: 'PROVIDER_SESSION_UNAVAILABLE',
        reason: 'Kickoff failed',
      }),
    });
    (h.host.retireForRevision as jest.Mock).mockImplementationOnce(async () => {
      callOrder.push('retireForRevision');
    });
    const origSummarize = h.host.summarize;
    h.host.summarize = jest.fn(async (input) => {
      callOrder.push('summarize');
      return origSummarize(input);
    });
    try {
      const res = await h.coordinator.rollover(bot.id, ROOT);
      expect(res.outcome).toBe('kept');
      expect(res.conversation.activeLink?.id).toBe(oldLink.id);
      expect(h.host.retireForRevision).toHaveBeenCalledWith(
        'tab-old',
        'sdk-old',
      );
      expect(callOrder).toEqual(['retireForRevision', 'summarize']);
    } finally {
      h.cleanup();
    }
  });

  it('N1: retains token-scoped cleanup on transient end failure until late terminal event settles and resumes queued work', async () => {
    const { bot, conv } = setupActiveConversation(stores);
    const h = createHarness(stores, {
      summarizeTimeoutMs: 15,
      summarize: () => new Promise(() => undefined),
    });
    (h.host.interruptTurn as jest.Mock).mockResolvedValueOnce(false);
    (h.host.end as jest.Mock).mockRejectedValueOnce(
      new Error('Transient end failure'),
    );

    try {
      const res = await h.coordinator.rollover(bot.id, ROOT);
      expect(res.outcome).toBe('kept');
      const midSnap = stores.runRepo.findConversation(bot.id, ROOT);
      expect(midSnap?.conversation.rolloverToken).not.toBeNull();
      expect(midSnap?.activeRun?.state).toMatch(/starting|running/);
      const summaryRunId = midSnap?.activeRun?.id;
      if (!summaryRunId) throw new Error('Expected unsettled summary run');
      expect(h.onQueueReady).not.toHaveBeenCalled();
      expect(h.coordinator.hasInFlight(conv.id)).toBe(true);

      // Late terminal event matching old session settles the summary run, releases token, and resumes queue.
      h.emit({
        type: 'turn-settled',
        sessionId: 'sdk-old',
        runId: summaryRunId,
        outcome: 'interrupted',
        errorCode: 'SESSION_ENDED',
      });
      await new Promise((r) => setTimeout(r, 15));

      const afterSnap = stores.runRepo.findConversation(bot.id, ROOT);
      expect(afterSnap?.conversation.rolloverToken).toBeNull();
      expect(afterSnap?.activeRun).toBeNull();
      const settledRun = stores.runRepo
        .listRuns({ conversationId: conv.id })
        .runs.find((r) => r.id === summaryRunId);
      expect(settledRun?.state).toBe('failed');
      expect(h.onQueueReady).toHaveBeenCalledWith(conv.id, bot.id, ROOT);
      expect(h.coordinator.hasInFlight(conv.id)).toBe(false);
    } finally {
      h.cleanup();
    }
  });

  it('N1: second Stop retries failed cleanup, rejects while unconfirmed, and settles when confirmed', async () => {
    const { bot, conv } = setupActiveConversation(stores);
    const queued = stores.runRepo.enqueue({
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Queued during rollover',
    });
    if (queued.status !== 'enqueued') throw new Error('Expected queued run');

    const h = createHarness(stores, {
      summarize: () => new Promise(() => undefined),
    });
    (h.host.interruptTurn as jest.Mock).mockResolvedValueOnce(false);
    (h.host.end as jest.Mock)
      .mockRejectedValueOnce(new Error('First end failure'))
      .mockRejectedValueOnce(new Error('Second end failure'));

    try {
      const pendingRollover = h.coordinator.rollover(bot.id, ROOT);
      await new Promise((r) => setTimeout(r, 10));

      // First Stop fails termination and throws BOT_ACTIVE_WORK while keeping token.
      await expect(
        h.coordinator.cancel(conv.id, 'Stopped by user.'),
      ).rejects.toMatchObject({ code: 'BOT_ACTIVE_WORK' });
      const res = await pendingRollover;
      expect(res.outcome).toBe('kept');
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).not.toBeNull();
      expect(h.coordinator.hasInFlight(conv.id)).toBe(true);

      // Second Stop retries cleanup; still throws while end fails.
      await expect(
        h.coordinator.cancel(conv.id, 'Stopped by user.'),
      ).rejects.toMatchObject({ code: 'BOT_ACTIVE_WORK' });
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).not.toBeNull();

      // Third Stop (end now succeeds) settles summary run, clears token, and completes.
      await h.coordinator.cancel(conv.id, 'Stopped by user.');
      const finalSnap = stores.runRepo.findConversation(bot.id, ROOT);
      expect(finalSnap?.conversation.rolloverToken).toBeNull();
      expect(finalSnap?.activeRun).toBeNull();
      expect(h.onQueueReady).not.toHaveBeenCalled();
      expect(h.coordinator.hasInFlight(conv.id)).toBe(false);
    } finally {
      h.cleanup();
    }
  });

  it('N2: does not treat adapter SEND_TIMEOUT as terminal acknowledgement when interrupt returns true with both timers', async () => {
    const { bot } = setupActiveConversation(stores);

    // Adapter timer fires SEND_TIMEOUT first (interruptTurn=true, no terminal event) while coordinator timer is active.
    const h1 = createHarness(stores, {
      summarizeTimeoutMs: 40,
      summarize: (input) =>
        new Promise((resolve) => {
          setTimeout(() => {
            void h1.host.interruptTurn(input.sessionId).then(() => {
              resolve({
                ok: false,
                code: 'SEND_TIMEOUT',
                reason: 'Rollover summary timed out.',
              });
            });
          }, 10);
        }),
    });
    (h1.host.interruptTurn as jest.Mock).mockResolvedValue(true);
    try {
      const res1 = await h1.coordinator.rollover(bot.id, ROOT);
      expect(res1.outcome).toBe('kept');
      expect(h1.endedSessions).toContain('sdk-old');
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).toBeNull();
    } finally {
      h1.cleanup();
    }

    // Coordinator timer fires first, adapter timer resolves SEND_TIMEOUT without terminal event, and end throws -> token NOT released.
    const h2 = createHarness(stores, {
      summarizeTimeoutMs: 10,
      summarize: (input) =>
        new Promise((resolve) => {
          setTimeout(() => {
            void h2.host.interruptTurn(input.sessionId).then(() => {
              resolve({
                ok: false,
                code: 'SEND_TIMEOUT',
                reason: 'Rollover summary timed out.',
              });
            });
          }, 20);
        }),
    });
    (h2.host.interruptTurn as jest.Mock).mockResolvedValue(true);
    (h2.host.end as jest.Mock).mockRejectedValueOnce(new Error('End failed'));
    try {
      await h2.coordinator.rollover(bot.id, ROOT);
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).not.toBeNull();
    } finally {
      h2.cleanup();
    }
  });

  it('N3: Stop aborts stalled initial and second resolutions without later candidate launch', async () => {
    const { bot, conv, oldLink } = setupActiveConversation(stores);

    // 1. Initial resolution held pending
    let resolveFirst!: (
      res: Awaited<ReturnType<BotSessionHostPort['resolve']>>,
    ) => void;
    const h1 = createHarness(stores);
    (h1.host.resolve as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );
    try {
      const pending = h1.coordinator.rollover(bot.id, ROOT);
      await new Promise((r) => setTimeout(r, 10));
      expect(
        h1.coordinator.hasInFlight(conv.id, {
          botId: bot.id,
          workspaceRoot: ROOT,
        }),
      ).toBe(true);

      await h1.coordinator.cancel(conv.id, 'Stopped by user.', {
        botId: bot.id,
        workspaceRoot: ROOT,
      });
      const res = await pending;
      expect(res.outcome).toBe('kept');
      expect(res.reason).toBe('Stopped by user.');
      expect(res.conversation.activeLink?.id).toBe(oldLink.id);

      // Even after stalled resolve completes, no summary or candidate launch happens.
      resolveFirst({
        ok: true,
        runtime: 'claude-sdk',
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
        hostDeny: ['execute_code'],
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(h1.summarizeInputs).toHaveLength(0);
      expect(h1.startedInputs).toHaveLength(0);
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).toBeNull();
    } finally {
      h1.cleanup();
    }

    // 2. Second resolution held pending after summary completes
    let resolveSecond!: (
      res: Awaited<ReturnType<BotSessionHostPort['resolve']>>,
    ) => void;
    const h2 = createHarness(stores);
    (h2.host.resolve as jest.Mock)
      .mockResolvedValueOnce({
        ok: true,
        runtime: 'claude-sdk',
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
        hostDeny: ['execute_code'],
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );
    try {
      const pending = h2.coordinator.rollover(bot.id, ROOT);
      await new Promise((r) => setTimeout(r, 15));

      await h2.coordinator.cancel(conv.id, 'Stopped by user.');
      const res = await pending;
      expect(res.outcome).toBe('kept');
      expect(res.reason).toBe('Stopped by user.');
      expect(res.conversation.activeLink?.id).toBe(oldLink.id);

      resolveSecond({
        ok: true,
        runtime: 'claude-sdk',
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
        hostDeny: ['execute_code'],
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(h2.startedInputs).toHaveLength(0);
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).toBeNull();
    } finally {
      h2.cleanup();
    }
  });

  it('N1 residue: keeps terminally acknowledged cleanup when release write throws once and retries release on Stop without repeating retirement', async () => {
    const { bot, conv } = setupActiveConversation(stores);
    const queued = stores.runRepo.enqueue({
      conversationId: conv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'Queued during rollover release failure',
    });
    if (queued.status !== 'enqueued') throw new Error('Expected queued run');

    // 1. Late terminal acknowledgement hits failRollover error -> Stop retries release without calling end again.
    const h1 = createHarness(stores, {
      summarizeTimeoutMs: 15,
      summarize: () => new Promise(() => undefined),
    });
    (h1.host.interruptTurn as jest.Mock).mockResolvedValueOnce(false);
    (h1.host.end as jest.Mock).mockRejectedValueOnce(
      new Error('Transient end failure'),
    );
    const origFailRollover = stores.runRepo.failRollover.bind(stores.runRepo);
    const failRolloverSpy = jest
      .spyOn(stores.runRepo, 'failRollover')
      .mockImplementationOnce(() => {
        throw new Error('SQLITE_BUSY');
      });

    try {
      const res = await h1.coordinator.rollover(bot.id, ROOT);
      expect(res.outcome).toBe('kept');
      const midSnap = stores.runRepo.findConversation(bot.id, ROOT);
      const summaryRunId = midSnap?.activeRun?.id;
      if (!summaryRunId) throw new Error('Expected unsettled summary run');

      h1.emit({
        type: 'turn-settled',
        sessionId: 'sdk-old',
        runId: summaryRunId,
        outcome: 'interrupted',
        errorCode: 'SESSION_ENDED',
      });
      await new Promise((r) => setTimeout(r, 15));

      // Token must still be held, cleanup must stay in-flight, and queue must NOT resume yet.
      expect(failRolloverSpy).toHaveBeenCalledTimes(1);
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).not.toBeNull();
      expect(h1.coordinator.hasInFlight(conv.id)).toBe(true);
      expect(h1.onQueueReady).not.toHaveBeenCalled();

      (h1.host.end as jest.Mock).mockClear();
      await h1.coordinator.cancel(conv.id, 'Stopped by user.');

      // Stop retried release without repeating retirement and cleared token/in-flight tracking.
      expect(h1.host.end).not.toHaveBeenCalled();
      expect(failRolloverSpy).toHaveBeenCalledTimes(2);
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).toBeNull();
      expect(h1.coordinator.hasInFlight(conv.id)).toBe(false);
      expect(h1.onQueueReady).not.toHaveBeenCalled();
    } finally {
      failRolloverSpy.mockImplementation(origFailRollover);
      failRolloverSpy.mockRestore();
      h1.cleanup();
    }

    // 2. Immediate failFlight after terminally acknowledged summary fails failRollover once -> Stop retries release without end.
    const h2 = createHarness(stores, {
      start: async () => ({
        started: false,
        code: 'PROVIDER_SESSION_UNAVAILABLE',
        reason: 'Kickoff failed',
      }),
    });
    const origFail2 = stores.runRepo.failRollover.bind(stores.runRepo);
    const failRolloverSpy2 = jest
      .spyOn(stores.runRepo, 'failRollover')
      .mockImplementationOnce(() => {
        throw new Error('SQLITE_BUSY');
      });

    try {
      const res = await h2.coordinator.rollover(bot.id, ROOT);
      expect(res.outcome).toBe('kept');
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).not.toBeNull();
      expect(h2.coordinator.hasInFlight(conv.id)).toBe(true);
      expect(h2.onQueueReady).not.toHaveBeenCalled();

      (h2.host.end as jest.Mock).mockClear();
      await h2.coordinator.cancel(conv.id, 'Stopped by user.');

      expect(h2.host.end).not.toHaveBeenCalled();
      expect(failRolloverSpy2).toHaveBeenCalledTimes(2);
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).toBeNull();
      expect(h2.coordinator.hasInFlight(conv.id)).toBe(false);
      expect(h2.onQueueReady).not.toHaveBeenCalled();
    } finally {
      failRolloverSpy2.mockImplementation(origFail2);
      failRolloverSpy2.mockRestore();
      h2.cleanup();
    }
  });

  it('CR-5076076213: confirms kickoff settlement before commitRollover and retains cleanup if cleanup settlement fails', async () => {
    const { bot, conv, oldLink } = setupActiveConversation(stores);
    const origSettle = stores.runRepo.settleRun.bind(stores.runRepo);

    // 1. Transient kickoff settlement failure before commitRollover:
    //    do not promote candidate; failFlight settles kickoff as failed and releases token.
    const h1 = createHarness(stores);
    let settleCallCount = 0;
    const settleSpy1 = jest
      .spyOn(stores.runRepo, 'settleRun')
      .mockImplementation((input) => {
        settleCallCount += 1;
        // Call 1 settles summaryRun ('completed'); call 2 settles kickoffRun ('completed') -> fail once.
        if (settleCallCount === 2) {
          throw new Error('SQLITE_BUSY on kickoff settle');
        }
        return origSettle(input);
      });
    const commitSpy1 = jest.spyOn(stores.runRepo, 'commitRollover');
    try {
      const res1 = await h1.coordinator.rollover(bot.id, ROOT);
      expect(res1.outcome).toBe('kept');
      expect(commitSpy1).not.toHaveBeenCalled();
      expect(res1.conversation.activeLink?.id).toBe(oldLink.id);
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.activeRun,
      ).toBeNull();
    } finally {
      settleSpy1.mockImplementation(origSettle);
      settleSpy1.mockRestore();
      commitSpy1.mockRestore();
      h1.cleanup();
    }

    // 2. Persistent kickoff settlement failure (both pre-commit and in failFlight):
    //    do not promote, keep rollover token + cleanup record until Stop retries and succeeds.
    const h2 = createHarness(stores);
    let kickoffFailRemaining = 2;
    const settleSpy2 = jest
      .spyOn(stores.runRepo, 'settleRun')
      .mockImplementation((input) => {
        const current = stores.runRepo
          .listRuns({ conversationId: conv.id })
          .runs.find((r) => r.id === input.runId);
        // Only fail settlements on the kickoff run (linkId !== oldLink.id).
        if (
          current &&
          current.linkId !== oldLink.id &&
          kickoffFailRemaining > 0
        ) {
          kickoffFailRemaining -= 1;
          throw new Error('SQLITE_BUSY on kickoff settle');
        }
        return origSettle(input);
      });
    const commitSpy2 = jest.spyOn(stores.runRepo, 'commitRollover');
    try {
      const res2 = await h2.coordinator.rollover(bot.id, ROOT);
      expect(res2.outcome).toBe('kept');
      expect(commitSpy2).not.toHaveBeenCalled();
      const midSnap = stores.runRepo.findConversation(bot.id, ROOT);
      expect(midSnap?.activeLink?.id).toBe(oldLink.id);
      expect(midSnap?.conversation.rolloverToken).not.toBeNull();
      expect(midSnap?.activeRun?.state).toMatch(/starting|running/);
      expect(h2.coordinator.hasInFlight(conv.id)).toBe(true);
      expect(h2.onQueueReady).not.toHaveBeenCalled();

      // Stop retries settlement and clears the rollover token.
      await h2.coordinator.cancel(conv.id, 'Stopped by user.');
      const afterSnap = stores.runRepo.findConversation(bot.id, ROOT);
      expect(afterSnap?.conversation.rolloverToken).toBeNull();
      expect(afterSnap?.activeRun).toBeNull();
      expect(h2.coordinator.hasInFlight(conv.id)).toBe(false);
    } finally {
      settleSpy2.mockImplementation(origSettle);
      settleSpy2.mockRestore();
      commitSpy2.mockRestore();
      h2.cleanup();
    }

    // 3. Idempotent non-completed kickoff settlement result must not promote candidate.
    const h3 = createHarness(stores);
    let settleCount3 = 0;
    const settleSpy3 = jest
      .spyOn(stores.runRepo, 'settleRun')
      .mockImplementation((input) => {
        settleCount3 += 1;
        if (settleCount3 === 2) {
          const settled = origSettle({
            runId: input.runId,
            state: 'failed',
            error: 'PROVIDER_SESSION_RUNTIME_FAILED',
          });
          return { settled: false, run: settled.run };
        }
        return origSettle(input);
      });
    const commitSpy3 = jest.spyOn(stores.runRepo, 'commitRollover');
    try {
      const res3 = await h3.coordinator.rollover(bot.id, ROOT);
      expect(res3.outcome).toBe('kept');
      expect(commitSpy3).not.toHaveBeenCalled();
      expect(res3.conversation.activeLink?.id).toBe(oldLink.id);
    } finally {
      settleSpy3.mockImplementation(origSettle);
      settleSpy3.mockRestore();
      commitSpy3.mockRestore();
      h3.cleanup();
    }
  });

  it('Q2: passes flight AbortSignal to kickoff start and aborts it on cancel, timeout, or pre-aborted start without leaking token, run, or session', async () => {
    const { bot, conv, oldLink } = setupActiveConversation(stores);

    // 1. Kickoff start receives a live AbortSignal; cancel() while pending aborts it and still retires a late session.
    let resolveCancelledStart!: (v: {
      started: true;
      sessionId: string;
    }) => void;
    let signalAbortEvents = 0;
    const hCancel = createHarness(stores, {
      start: (input) => {
        input.signal?.addEventListener('abort', () => {
          signalAbortEvents += 1;
        });
        return new Promise((resolve) => {
          resolveCancelledStart = resolve;
        });
      },
    });
    try {
      const pending = hCancel.coordinator.rollover(bot.id, ROOT);
      await new Promise((r) => setTimeout(r, 10));

      expect(hCancel.startedInputs).toHaveLength(1);
      const startSignal = hCancel.startedInputs[0].signal;
      expect(startSignal).toBeInstanceOf(AbortSignal);
      expect(startSignal?.aborted).toBe(false);

      await hCancel.coordinator.cancel(conv.id, 'Stopped by user.');
      expect(startSignal?.aborted).toBe(true);
      expect(signalAbortEvents).toBe(1);

      const res = await pending;
      expect(res.outcome).toBe('kept');
      expect(res.conversation.activeLink?.id).toBe(oldLink.id);
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).toBeNull();

      resolveCancelledStart({
        started: true,
        sessionId: 'late-cancel-cand-session',
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(hCancel.endedSessions).toContain('late-cancel-cand-session');
    } finally {
      hCancel.cleanup();
    }

    // 2. Flight timeout (abortFlight with timeout) while start is pending also aborts signal and retires late session.
    let resolveTimeoutStart!: (v: { started: true; sessionId: string }) => void;
    const hTimeout = createHarness(stores, {
      rolloverTimeoutMs: 25,
      start: () =>
        new Promise((resolve) => {
          resolveTimeoutStart = resolve;
        }),
    });
    try {
      const resTimeout = await hTimeout.coordinator.rollover(bot.id, ROOT);
      expect(resTimeout.outcome).toBe('kept');
      expect(resTimeout.reason).toBe('Rollover timed out.');
      expect(hTimeout.startedInputs).toHaveLength(1);
      expect(hTimeout.startedInputs[0].signal?.aborted).toBe(true);
      expect(
        stores.runRepo.findConversation(bot.id, ROOT)?.conversation
          .rolloverToken,
      ).toBeNull();

      resolveTimeoutStart({
        started: true,
        sessionId: 'late-timeout-cand-session',
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(hTimeout.endedSessions).toContain('late-timeout-cand-session');
    } finally {
      hTimeout.cleanup();
    }

    // 3. Signal already aborted when start inspects it (returning started:false) leaves no token, unsettled run, or candidate session.
    const hPreAborted = createHarness(stores, {
      start: async (input) => {
        // Trigger cancel right as start begins so input.signal.aborted is true before host launch.
        void hPreAborted.coordinator.cancel(conv.id, 'Stopped by user.');
        expect(input.signal?.aborted).toBe(true);
        return {
          started: false,
          code: 'SESSION_ENDED',
          reason: 'Bot session start was cancelled.',
          confirmedNotDelivered: true,
        };
      },
    });
    try {
      const resPre = await hPreAborted.coordinator.rollover(bot.id, ROOT);
      expect(resPre.outcome).toBe('kept');
      expect(resPre.conversation.activeLink?.id).toBe(oldLink.id);
      const snap = stores.runRepo.findConversation(bot.id, ROOT);
      expect(snap?.conversation.rolloverToken).toBeNull();
      expect(snap?.activeRun).toBeNull();
      expect(hPreAborted.coordinator.hasInFlight(conv.id)).toBe(false);
      expect(hPreAborted.endedSessions).toEqual([]);
      const kickoffRun = stores.runRepo
        .listRuns({ conversationId: conv.id })
        .runs.find((r) => r.id === hPreAborted.startedInputs[0].runId);
      expect(kickoffRun?.state).toBe('stopped');
    } finally {
      hPreAborted.cleanup();
    }
  });
});
