import 'reflect-metadata';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { container } from 'tsyringe';
import type {
  BotDefinitionV2,
  BotResolvedConfig,
  BotScope,
} from '@ptah-extension/shared';
import { TOKENS } from '@ptah-extension/vscode-core';
import { createMockLogger } from '../testing/mock-logger';
import { sql as sql0084 } from '../migrations/0084_bots';
import { sql as sql0105 } from '../migrations/0105_bot_runs';
import { sql as sql0108 } from '../migrations/0108_bot_run_attachments';
import { run as run0110 } from '../migrations/0110_bot_delegation_conversations';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { registerPersistenceSqliteServices } from '../di/register';
import { PERSISTENCE_TOKENS } from '../di/tokens';
import { SqliteBotRepository } from './sqlite-bot-repository';
import {
  BOT_RUN_REPOSITORY,
  BotRunRepositoryError,
  type ClaimNextBotRunResult,
  type EnqueueBotRunResult,
  type StoredBotRun,
  type StoredBotSessionLink,
} from './bot-run-repository';
import { SqliteBotRunRepository } from './sqlite-bot-run-repository';

const workspace: BotScope = { kind: 'workspace', workspaceRoot: '/workspace' };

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

function openStore(path = ':memory:', initializeSchema = true) {
  const raw = new DatabaseSync(path);
  raw.exec(
    'PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 20;',
  );
  if (initializeSchema) {
    raw.exec(sql0084);
    raw.exec(sql0105);
    raw.exec(sql0108);
    raw.exec(
      'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
    );
    run0110(wrapDb(raw));
  }
  const db = wrapDb(raw);
  let time = 1000;
  const logger = createMockLogger();
  const botRepo = new SqliteBotRepository({ db }, logger);
  botRepo.configure({ now: () => time });
  const runRepo = new SqliteBotRunRepository({ db }, logger);
  runRepo.configure({ now: () => time });
  return {
    raw,
    db,
    botRepo,
    runRepo,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

function makeBot(overrides: Partial<BotDefinitionV2> = {}): BotDefinitionV2 {
  return {
    schemaVersion: 2,
    id: randomUUID(),
    revision: 1,
    name: 'Bot',
    description: '',
    instructions: 'Help carefully',
    scope: workspace,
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

function makeConfig(
  overrides: Partial<BotResolvedConfig> = {},
): BotResolvedConfig {
  return {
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
      deny: ['Bash'],
      hostDeny: [],
    },
    ...overrides,
  };
}

function assertDefined<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('Expected value to be defined');
  }
  return value;
}

function expectEnqueued(result: EnqueueBotRunResult): {
  created: boolean;
  run: StoredBotRun;
} {
  expect(result.status).toBe('enqueued');
  if (result.status !== 'enqueued') {
    throw new Error(`Expected enqueued result, got ${result.status}`);
  }
  return { created: result.created, run: result.run };
}

function expectClaimed(result: ClaimNextBotRunResult): {
  run: StoredBotRun;
  link: StoredBotSessionLink;
} {
  expect(result.status).toBe('claimed');
  if (result.status !== 'claimed') {
    throw new Error(`Expected claimed result, got ${result.status}`);
  }
  return { run: result.run, link: result.link };
}

describe('SqliteBotRunRepository', () => {
  let store: ReturnType<typeof openStore>;
  let bot: BotDefinitionV2;

  beforeEach(() => {
    store = openStore();
    bot = makeBot();
    store.botRepo.save(bot, null);
  });

  afterEach(() => {
    store.raw.close();
  });

  it('registers BOT_RUN_REPOSITORY singleton through the shared DI helper', () => {
    expect(BOT_RUN_REPOSITORY).toBe(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY);

    const child = container.createChildContainer();
    const logger = createMockLogger();
    child.register(TOKENS.LOGGER, { useValue: logger });
    child.register(PERSISTENCE_TOKENS.SQLITE_DB_PATH, { useValue: ':memory:' });
    registerPersistenceSqliteServices(child, logger);
    child.register(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
      useValue: { db: store.db },
    });

    const first = child.resolve(BOT_RUN_REPOSITORY);
    const second = child.resolve(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY);
    expect(first).toBeInstanceOf(SqliteBotRunRepository);
    expect(first).toBe(second);
  });

  it('opens and finds conversations idempotently and refuses missing or deleted bots', () => {
    const opened = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    });
    expect(opened.conversation.botId).toBe(bot.id);
    expect(opened.activeLink).toBeNull();
    expect(opened.activeRun).toBeNull();
    expect(opened.queued).toEqual([]);

    const reopened = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    });
    expect(reopened.conversation.id).toBe(opened.conversation.id);

    expect(
      store.runRepo.findConversation(bot.id, '/workspace')?.conversation.id,
    ).toBe(opened.conversation.id);
    expect(store.runRepo.findConversation(bot.id, '/other')).toBeNull();

    expect(() =>
      store.runRepo.openConversation({
        botId: randomUUID(),
        workspaceRoot: '/workspace',
      }),
    ).toThrow(BotRunRepositoryError);

    const deletedBot = makeBot();
    store.botRepo.save(deletedBot, null);
    store.botRepo.delete(deletedBot.id, workspace, 1, {
      memory: 'keep',
      history: 'keep',
    });
    expect(() =>
      store.runRepo.openConversation({
        botId: deletedBot.id,
        workspaceRoot: '/workspace',
      }),
    ).toThrow('not-found');
  });

  it('enqueues idempotently on clientMessageId with monotonic sequence', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    const msgId = randomUUID();

    const first = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: msgId,
        source: 'ui',
        prompt: 'First prompt',
      }),
    );
    expect(first.created).toBe(true);
    expect(first.run.sequence).toBe(1);
    expect(first.run.state).toBe('queued');
    expect(first.run.botName).toBe('Bot');
    expect(first.run.revision).toBeNull();
    expect(first.run.config).toBeNull();

    const replay = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: msgId,
        source: 'ui',
        prompt: 'First prompt',
      }),
    );
    expect(replay.created).toBe(false);
    expect(replay.run).toEqual(first.run);

    const second = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'cli',
        prompt: 'Second prompt',
      }),
    );
    expect(second.created).toBe(true);
    expect(second.run.sequence).toBe(2);
  });

  it('claimNext performs CAS, refuses double-claim or active run, and prioritizes steering runs', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;

    // Empty queue returns status: 'empty'
    expect(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: process.pid,
        hostStartedAt: 1000,
        initialTabId: 'tab-1',
      }),
    ).toEqual({ status: 'empty' });

    const r1 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'msg 1',
      }),
    ).run;
    const r2 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'msg 2',
      }),
    ).run;

    store.advance(50);
    const claimed1 = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 1234,
        hostStartedAt: 1000,
        initialTabId: 'tab-1',
        expectedRunId: r1.id,
      }),
    );
    expect(claimed1.run.id).toBe(r1.id);
    expect(claimed1.run.state).toBe('starting');
    expect(claimed1.run.botName).toBe(bot.name);
    expect(claimed1.run.revision).toBe(1);
    expect(claimed1.run.config).toEqual(makeConfig());
    expect(claimed1.run.hostPid).toBe(1234);
    expect(claimed1.link.tabId).toBe('tab-1');
    expect(claimed1.link.state).toBe('active');

    // Double-claim of r1 or claiming r2 while r1 is starting/running returns benign lost-claim
    expect(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 1234,
        hostStartedAt: 1000,
        expectedRunId: r1.id,
      }),
    ).toEqual({ status: 'lost-claim', reason: 'active-work' });

    const running1 = store.runRepo.markRunning(r1.id);
    expect(running1.state).toBe('running');

    expect(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 1234,
        hostStartedAt: 1000,
      }),
    ).toEqual({ status: 'lost-claim', reason: 'active-work' });

    // Enqueue a steering run while r1 is running, then confirm steer atomically
    const r3Steer = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        mode: 'steer',
        source: 'ui',
        prompt: 'steer now',
        steersRunId: r1.id,
      }),
    ).run;
    expect(r3Steer.steerPending).toBe(true);

    const confirmed = store.runRepo.confirmSteer({
      targetRunId: r1.id,
      steerRunId: r3Steer.id,
    });
    expect(confirmed.settled).toBe(true);
    expect(confirmed.targetRun.state).toBe('steered');
    expect(confirmed.steerRun.steerPending).toBe(false);

    // Double-claim of already settled r1 refuses with conflict
    expect(() =>
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 1234,
        hostStartedAt: 1000,
        expectedRunId: r1.id,
      }),
    ).toThrow('conflict');

    // Steering run r3 is claimed ahead of earlier queued r2
    const claimedNext = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 1234,
        hostStartedAt: 1000,
      }),
    );
    expect(claimedNext.run.id).toBe(r3Steer.id);
    expect(claimedNext.run.steersRunId).toBe(r1.id);
    expect(claimedNext.link.id).toBe(claimed1.link.id);

    store.runRepo.settleRun({ runId: r3Steer.id, state: 'completed' });
    const claimedR2 = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 1234,
        hostStartedAt: 1000,
      }),
    );
    expect(claimedR2.run.id).toBe(r2.id);
  });

  it('settles terminal states only once and cancels queued runs cleanly', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;

    const r1 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'run 1',
      }),
    ).run;
    const r2 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'queued 2',
      }),
    ).run;
    const r3 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'queued 3',
      }),
    ).run;

    // Cannot settle a queued run directly
    expect(() =>
      store.runRepo.settleRun({ runId: r1.id, state: 'completed' }),
    ).toThrow('conflict');

    store.runRepo.claimNext({
      conversationId: conv.id,
      expectedRevision: 1,
      botRevision: 1,
      botName: bot.name,
      config: makeConfig(),
      hostPid: 10,
      hostStartedAt: 1000,
      initialTabId: 'tab-1',
    });
    store.runRepo.markRunning(r1.id);

    store.advance(100);
    const firstSettle = store.runRepo.settleRun({
      runId: r1.id,
      state: 'stopped',
      error: 'user-stop',
    });
    expect(firstSettle.settled).toBe(true);
    expect(firstSettle.run.state).toBe('stopped');
    expect(firstSettle.run.startedAt).toBe(1000);
    expect(firstSettle.run.endedAt).toBe(1100);
    expect(firstSettle.run.error).toBe('user-stop');

    // Second settle is a no-op and preserves the first terminal state
    store.advance(500);
    const secondSettle = store.runRepo.settleRun({
      runId: r1.id,
      state: 'completed',
    });
    expect(secondSettle.settled).toBe(false);
    expect(secondSettle.run.state).toBe('stopped');
    expect(secondSettle.run.endedAt).toBe(1100);
    expect(secondSettle.run.error).toBe('user-stop');

    const cancelled = store.runRepo.cancelQueued(conv.id);
    expect(cancelled.map((r) => r.id)).toEqual([r2.id, r3.id]);
    expect(cancelled.every((r) => r.state === 'cancelled')).toBe(true);
    expect(store.runRepo.cancelQueued(conv.id)).toEqual([]);

    // clearStartedAt clears startedAt for confirmed non-delivery stops
    const r4 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'cancelled before delivery',
      }),
    ).run;
    store.runRepo.claimNext({
      conversationId: conv.id,
      expectedRevision: 1,
      botRevision: 1,
      botName: bot.name,
      config: makeConfig(),
      hostPid: 10,
      hostStartedAt: 1000,
      linkId: firstSettle.run.linkId ?? undefined,
    });
    const undelivered = store.runRepo.settleRun({
      runId: r4.id,
      state: 'stopped',
      error: null,
      clearStartedAt: true,
    });
    expect(undelivered.settled).toBe(true);
    expect(undelivered.run.state).toBe('stopped');
    expect(undelivered.run.startedAt).toBeNull();

    // Minor 1: clearStartedAt must NEVER clear startedAt on a running row or non-stopped terminal state
    const r5Running = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'already running when stopped',
      }),
    ).run;
    store.runRepo.claimNext({
      conversationId: conv.id,
      expectedRevision: 1,
      botRevision: 1,
      botName: bot.name,
      config: makeConfig(),
      hostPid: 10,
      hostStartedAt: 1000,
      linkId: firstSettle.run.linkId ?? undefined,
    });
    const markedRunning = store.runRepo.markRunning(r5Running.id);
    expect(markedRunning.startedAt).not.toBeNull();
    const stoppedRunning = store.runRepo.settleRun({
      runId: r5Running.id,
      state: 'stopped',
      error: null,
      clearStartedAt: true,
    });
    expect(stoppedRunning.settled).toBe(true);
    expect(stoppedRunning.run.state).toBe('stopped');
    expect(stoppedRunning.run.startedAt).toBe(markedRunning.startedAt);

    const r6Failed = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'failed while starting',
      }),
    ).run;
    const claimedFailed = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 10,
        hostStartedAt: 1000,
        linkId: firstSettle.run.linkId ?? undefined,
      }),
    ).run;
    expect(claimedFailed.startedAt).not.toBeNull();
    const settledFailed = store.runRepo.settleRun({
      runId: r6Failed.id,
      state: 'failed',
      error: 'PROVIDER_SESSION_RUNTIME_FAILED',
      clearStartedAt: true,
    });
    expect(settledFailed.settled).toBe(true);
    expect(settledFailed.run.state).toBe('failed');
    expect(settledFailed.run.startedAt).toBe(claimedFailed.startedAt);
  });

  it('binds SDK sessions and resolves links and activeOrLatestRun', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;

    const r1 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'hello',
      }),
    ).run;
    const claimed = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 10,
        hostStartedAt: 1000,
        initialTabId: 'tab-alpha',
      }),
    );
    const linkId = claimed.link.id;

    expect(store.runRepo.findLinkBySession('tab-alpha')?.id).toBe(linkId);
    const bound = store.runRepo.bindSession('tab-alpha', 'sdk-sess-1');
    expect(bound.sessionId).toBe('sdk-sess-1');
    // Idempotent re-bind with same session id
    expect(store.runRepo.bindSession('tab-alpha', 'sdk-sess-1').sessionId).toBe(
      'sdk-sess-1',
    );
    // Re-bind with a different session id refuses
    expect(() => store.runRepo.bindSession('tab-alpha', 'sdk-sess-2')).toThrow(
      'conflict',
    );

    expect(store.runRepo.findLinkBySession('sdk-sess-1')?.id).toBe(linkId);
    expect(store.runRepo.activeOrLatestRun(linkId)?.id).toBe(r1.id);
    expect(store.runRepo.activeOrLatestRun(linkId)?.sessionId).toBe(
      'sdk-sess-1',
    );
  });

  it('commits rollover atomically while keeping queued runs and handles rollover failure', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;

    const r1 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'initial turn',
      }),
    ).run;
    const claimed = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 10,
        hostStartedAt: 1000,
        initialTabId: 'tab-old',
      }),
    );
    const oldLinkId = claimed.link.id;
    store.runRepo.bindSession('tab-old', 'sdk-old');

    // beginRollover refuses while a run is active
    expect(() =>
      store.runRepo.beginRollover(conv.id, 'tok-1', {
        pid: 10,
        startedAt: 1000,
      }),
    ).toThrow('active-work');

    store.runRepo.settleRun({ runId: r1.id, state: 'completed' });

    // Start rollover #1 and fail it
    const begun1 = store.runRepo.beginRollover(conv.id, 'tok-1', {
      pid: 4321,
      startedAt: 9876,
    });
    expect(begun1.rolloverOwnerPid).toBe(4321);
    expect(begun1.rolloverOwnerStartedAt).toBe(9876);
    // Second beginRollover refuses
    expect(() =>
      store.runRepo.beginRollover(conv.id, 'tok-2', {
        pid: 10,
        startedAt: 1000,
      }),
    ).toThrow('rollover-in-progress');

    // Queue a message while rolling over; claimNext returns benign lost-claim
    const queuedDuringRollover = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'queued during rollover',
      }),
    ).run;
    expect(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 10,
        hostStartedAt: 1000,
      }),
    ).toEqual({ status: 'lost-claim', reason: 'rollover-in-progress' });

    const badCandidate = store.runRepo.addCandidate({
      conversationId: conv.id,
      token: 'tok-1',
      tabId: 'tab-fail',
      predecessorLinkId: oldLinkId,
      handoffSummary: 'summary 1',
    });
    expect(badCandidate.state).toBe('candidate');

    const failed = store.runRepo.failRollover(
      conv.id,
      'tok-1',
      'candidate timed out',
    );
    expect(failed.failedCandidate?.state).toBe('failed');
    expect(failed.failedCandidate?.failure).toBe('candidate timed out');
    expect(failed.activeLink?.id).toBe(oldLinkId);
    expect(failed.activeLink?.state).toBe('active');
    expect(failed.conversation.rolloverToken).toBeNull();
    expect(failed.conversation.rolloverOwnerPid).toBeNull();
    expect(failed.conversation.rolloverOwnerStartedAt).toBeNull();
    expect(failed.conversation.lastRolloverFailure).toBe('candidate timed out');

    // Rollover #2 succeeds and commits atomically
    store.runRepo.beginRollover(conv.id, 'tok-2', {
      pid: 5555,
      startedAt: 2222,
    });
    const goodCandidate = store.runRepo.addCandidate({
      conversationId: conv.id,
      token: 'tok-2',
      tabId: 'tab-new',
      predecessorLinkId: oldLinkId,
      handoffSummary: 'summary 2',
    });
    store.runRepo.bindSession('tab-new', 'sdk-new');

    const committed = store.runRepo.commitRollover(
      conv.id,
      'tok-2',
      goodCandidate.id,
    );
    expect(committed.supersededLink.id).toBe(oldLinkId);
    expect(committed.supersededLink.state).toBe('superseded');
    expect(committed.supersededLink.successorId).toBe(goodCandidate.id);
    expect(committed.activeLink.id).toBe(goodCandidate.id);
    expect(committed.activeLink.state).toBe('active');
    expect(committed.activeLink.predecessorId).toBe(oldLinkId);
    expect(committed.conversation.rolloverToken).toBeNull();
    expect(committed.conversation.rolloverOwnerPid).toBeNull();
    expect(committed.conversation.rolloverOwnerStartedAt).toBeNull();
    expect(committed.conversation.lastRolloverFailure).toBeNull();

    // Queued run remained queued and is now claimed on the new active link
    const claimedAfterCommit = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 10,
        hostStartedAt: 1000,
      }),
    );
    expect(claimedAfterCommit.run.id).toBe(queuedDuringRollover.id);
    expect(claimedAfterCommit.link.id).toBe(goodCandidate.id);
    expect(claimedAfterCommit.run.sessionId).toBe('sdk-new');
  });

  it('paginates run history and persists across close/reopen of an on-disk database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ptah-bot-run-restart-'));
    const dbPath = join(dir, 'bots.db');
    let first: ReturnType<typeof openStore> | undefined;
    let second: ReturnType<typeof openStore> | undefined;
    try {
      first = openStore(dbPath, true);
      const diskBot = makeBot();
      first.botRepo.save(diskBot, null);
      const conv = first.runRepo.openConversation({
        botId: diskBot.id,
        workspaceRoot: '/workspace',
      }).conversation;

      const diskStore = first;
      const runs = [1, 2, 3].map(
        (n) =>
          expectEnqueued(
            diskStore.runRepo.enqueue({
              conversationId: conv.id,
              clientMessageId: randomUUID(),
              source: 'cli',
              prompt: `prompt-${n}`,
            }),
          ).run,
      );
      const claimed = expectClaimed(
        first.runRepo.claimNext({
          conversationId: conv.id,
          expectedRevision: 1,
          botRevision: 1,
          botName: diskBot.name,
          config: makeConfig({ effort: 'high' }),
          hostPid: 999,
          hostStartedAt: 5000,
          initialTabId: 'tab-disk',
        }),
      );
      first.runRepo.bindSession('tab-disk', 'sdk-disk');
      first.runRepo.markRunning(runs[0].id);

      first.raw.close();
      first = undefined;

      // Reopen on disk without running migrations again
      second = openStore(dbPath, false);
      const snapshot = second.runRepo.findConversation(
        diskBot.id,
        '/workspace',
      );
      expect(snapshot?.conversation.id).toBe(conv.id);
      expect(snapshot?.activeLink?.id).toBe(claimed.link.id);
      expect(snapshot?.activeLink?.sessionId).toBe('sdk-disk');
      expect(snapshot?.activeRun?.id).toBe(runs[0].id);
      expect(snapshot?.activeRun?.state).toBe('running');
      expect(snapshot?.activeRun?.config?.effort).toBe('high');
      expect(snapshot?.queued.map((r) => r.id)).toEqual([
        runs[1].id,
        runs[2].id,
      ]);

      expect(second.runRepo.listUnsettledRuns().map((r) => r.id)).toEqual([
        runs[0].id,
      ]);

      const page1 = second.runRepo.listRuns({
        conversationId: conv.id,
        limit: 2,
      });
      expect(page1.runs.map((r) => r.sequence)).toEqual([3, 2]);
      expect(page1.nextCursor).toBe('2');
      expect(page1.links).toHaveLength(1);

      const page2 = second.runRepo.listRuns({
        conversationId: conv.id,
        cursor: assertDefined(page1.nextCursor),
        limit: 2,
      });
      expect(page2.runs.map((r) => r.sequence)).toEqual([1]);
      expect(page2.nextCursor).toBeNull();
    } finally {
      first?.raw.close();
      second?.raw.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports countRuns and transactional purge/keep inside BotRepository.delete', () => {
    const otherBot = makeBot();
    store.botRepo.save(otherBot, null);
    const otherConv = store.runRepo.openConversation({
      botId: otherBot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    store.runRepo.enqueue({
      conversationId: otherConv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'other',
    });

    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;

    const r1 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'first',
      }),
    ).run;
    const claimed = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 10,
        hostStartedAt: 1000,
        initialTabId: 'tab-1',
      }),
    );
    expect(store.runRepo.countRuns(bot.id)).toEqual({
      total: 1,
      active: 1,
      rollingOver: 0,
    });

    // Delete with active run refuses inside transaction without tombstoning bot
    expect(() =>
      store.botRepo.delete(
        bot.id,
        workspace,
        1,
        { memory: 'purge', history: 'purge' },
        [(id, retention) => store.runRepo.purgeInTransaction(id, retention)],
      ),
    ).toThrow('active-work');
    expect(store.botRepo.get(bot.id, workspace)?.definition?.id).toBe(bot.id);

    // Create a steered run + successor link chain to verify FK-safe purge
    const r2 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'steer',
        steersRunId: r1.id,
      }),
    ).run;
    store.runRepo.confirmSteer({ targetRunId: r1.id, steerRunId: r2.id });
    store.runRepo.claimNext({
      conversationId: conv.id,
      expectedRevision: 1,
      botRevision: 1,
      botName: bot.name,
      config: makeConfig(),
      hostPid: 10,
      hostStartedAt: 1000,
    });
    store.runRepo.settleRun({ runId: r2.id, state: 'completed' });

    store.runRepo.beginRollover(conv.id, 'tok-purge', {
      pid: 10,
      startedAt: 1000,
    });
    const cand = store.runRepo.addCandidate({
      conversationId: conv.id,
      token: 'tok-purge',
      tabId: 'tab-2',
      predecessorLinkId: claimed.link.id,
      handoffSummary: 'done',
    });
    // Active rollover also blocks purge inside delete transaction
    expect(() =>
      store.botRepo.delete(
        bot.id,
        workspace,
        1,
        { memory: 'purge', history: 'purge' },
        [(id, retention) => store.runRepo.purgeInTransaction(id, retention)],
      ),
    ).toThrow('active-work');

    store.runRepo.commitRollover(conv.id, 'tok-purge', cand.id);

    // Keep retains history with tombstone
    const keepBot = makeBot();
    store.botRepo.save(keepBot, null);
    const keepConv = store.runRepo.openConversation({
      botId: keepBot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    store.runRepo.enqueue({
      conversationId: keepConv.id,
      clientMessageId: randomUUID(),
      source: 'ui',
      prompt: 'keep me',
    });
    store.botRepo.delete(
      keepBot.id,
      workspace,
      1,
      { memory: 'keep', history: 'keep' },
      [(id, retention) => store.runRepo.purgeInTransaction(id, retention)],
    );
    expect(store.runRepo.countRuns(keepBot.id).total).toBe(1);

    // Purge removes runs, links, and conversations atomically before revisions are removed
    let purgeResult:
      ReturnType<typeof store.runRepo.purgeInTransaction> | undefined;
    store.botRepo.delete(
      bot.id,
      workspace,
      1,
      { memory: 'purge', history: 'purge' },
      [
        (id, retention) => {
          purgeResult = store.runRepo.purgeInTransaction(id, retention);
        },
      ],
    );
    expect(purgeResult).toEqual({
      runsRemoved: 2,
      linksRemoved: 2,
      conversationsRemoved: 1,
    });
    expect(store.runRepo.countRuns(bot.id)).toEqual({
      total: 0,
      active: 0,
      rollingOver: 0,
    });
    expect(store.runRepo.findConversation(bot.id, '/workspace')).toBeNull();
    // Other bot's runs remain untouched
    expect(store.runRepo.countRuns(otherBot.id).total).toBe(1);
  });

  it('refuses claimNext on stale revision without mutating the run or creating a link', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;

    const queued = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'stale check',
      }),
    ).run;

    // Bot is edited to revision 2 while the caller still holds revision 1
    store.botRepo.save(
      {
        ...bot,
        revision: 2,
        instructions: 'Updated instructions',
        updatedAt: 2000,
      },
      1,
    );

    const refused = store.runRepo.claimNext({
      conversationId: conv.id,
      expectedRevision: 1,
      botRevision: 1,
      botName: bot.name,
      config: makeConfig(),
      hostPid: 10,
      hostStartedAt: 1000,
      initialTabId: 'tab-never-created',
    });
    expect(refused).toEqual({ status: 'refused', reason: 'stale-revision' });

    const snapAfterRefusal = assertDefined(
      store.runRepo.findConversation(bot.id, '/workspace'),
    );
    expect(snapAfterRefusal.activeRun).toBeNull();
    expect(snapAfterRefusal.activeLink).toBeNull();
    expect(snapAfterRefusal.queued).toEqual([queued]);

    // Re-resolved claim at revision 2 succeeds
    const claimed = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 2,
        botRevision: 2,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 10,
        hostStartedAt: 1000,
        initialTabId: 'tab-rev2',
      }),
    );
    expect(claimed.run.revision).toBe(2);
    expect(claimed.run.state).toBe('starting');
  });

  it('refuses claimNext when bot is disabled, archived, or deleted without mutating the run', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    const queued = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'disabled check',
      }),
    ).run;

    // Disabled (even with revision increment) reports 'bot-disabled'
    store.botRepo.save(
      { ...bot, revision: 2, enabled: false, updatedAt: 2000 },
      1,
    );
    expect(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 10,
        hostStartedAt: 1000,
        initialTabId: 'tab-1',
      }),
    ).toEqual({ status: 'refused', reason: 'bot-disabled' });
    expect(
      store.runRepo.findConversation(bot.id, '/workspace')?.queued,
    ).toEqual([queued]);

    // Archived bot refuses with 'bot-disabled'
    store.botRepo.save(
      {
        ...bot,
        revision: 3,
        enabled: false,
        archivedAt: 3000,
        updatedAt: 3000,
      },
      2,
    );
    expect(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 3,
        botRevision: 3,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 10,
        hostStartedAt: 1000,
        initialTabId: 'tab-1',
      }),
    ).toEqual({ status: 'refused', reason: 'bot-disabled' });

    // Deleted (tombstoned) bot with kept history refuses with 'bot-disabled'
    const deletedBot = makeBot();
    store.botRepo.save(deletedBot, null);
    const delConv = store.runRepo.openConversation({
      botId: deletedBot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    const delRun = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: delConv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'deleted check',
      }),
    ).run;
    store.botRepo.delete(deletedBot.id, workspace, 1, {
      memory: 'keep',
      history: 'keep',
    });
    expect(
      store.runRepo.claimNext({
        conversationId: delConv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: deletedBot.name,
        config: makeConfig(),
        hostPid: 10,
        hostStartedAt: 1000,
        initialTabId: 'tab-del',
      }),
    ).toEqual({ status: 'refused', reason: 'bot-disabled' });
    expect(
      store.runRepo.findConversation(deletedBot.id, '/workspace')?.queued,
    ).toEqual([delRun]);
  });

  it('refuses if-idle enqueue atomically on busy conversation and deduplicates before busy check', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ptah-bot-if-idle-'));
    const dbPath = join(dir, 'bots.db');
    let hostA: ReturnType<typeof openStore> | undefined;
    let hostB: ReturnType<typeof openStore> | undefined;
    try {
      hostA = openStore(dbPath, true);
      hostB = openStore(dbPath, false);
      const sharedBot = makeBot();
      hostA.botRepo.save(sharedBot, null);
      const conv = hostA.runRepo.openConversation({
        botId: sharedBot.id,
        workspaceRoot: '/workspace',
      }).conversation;

      // Two competing if-idle requests after seeing the same idle snapshot
      const msgA = randomUUID();
      const first = expectEnqueued(
        hostA.runRepo.enqueue({
          conversationId: conv.id,
          clientMessageId: msgA,
          mode: 'if-idle',
          source: 'ui',
          prompt: 'first idle request',
        }),
      );
      expect(first.created).toBe(true);

      const second = hostB.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        mode: 'if-idle',
        source: 'cli',
        prompt: 'competing idle request',
      });
      expect(second).toEqual({ status: 'busy', reason: 'queued-runs' });

      // Claiming makes it active: another if-idle fails with 'active-run',
      // while replaying msgA still deduplicates before the busy check.
      const claimed = expectClaimed(
        hostA.runRepo.claimNext({
          conversationId: conv.id,
          expectedRevision: 1,
          botRevision: 1,
          botName: sharedBot.name,
          config: makeConfig(),
          hostPid: 100,
          hostStartedAt: 1000,
          initialTabId: 'tab-idle',
        }),
      );
      expect(
        hostB.runRepo.enqueue({
          conversationId: conv.id,
          clientMessageId: randomUUID(),
          mode: 'if-idle',
          source: 'ui',
          prompt: 'while active',
        }),
      ).toEqual({ status: 'busy', reason: 'active-run' });

      const replayA = expectEnqueued(
        hostA.runRepo.enqueue({
          conversationId: conv.id,
          clientMessageId: msgA,
          mode: 'if-idle',
          source: 'ui',
          prompt: 'first idle request',
        }),
      );
      expect(replayA.created).toBe(false);
      expect(replayA.run.id).toBe(claimed.run.id);

      // Settling then beginning rollover makes if-idle refuse with 'rollover-in-progress'
      hostA.runRepo.settleRun({ runId: claimed.run.id, state: 'completed' });
      hostA.runRepo.beginRollover(conv.id, 'tok-idle', {
        pid: 100,
        startedAt: 1000,
      });
      expect(
        hostB.runRepo.enqueue({
          conversationId: conv.id,
          clientMessageId: randomUUID(),
          mode: 'if-idle',
          source: 'ui',
          prompt: 'during rollover',
        }),
      ).toEqual({ status: 'busy', reason: 'rollover-in-progress' });
    } finally {
      hostA?.raw.close();
      hostB?.raw.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('finds a run by exact clientMessageId even beyond the latest 100 paged rows', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;

    const firstClientId = randomUUID();
    const firstRun = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: firstClientId,
        source: 'ui',
        prompt: 'oldest run',
      }),
    ).run;

    for (let i = 2; i <= 105; i++) {
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: `run-${i}`,
      });
    }

    const latestPage = store.runRepo.listRuns({
      conversationId: conv.id,
      limit: 100,
    });
    expect(latestPage.runs).toHaveLength(100);
    expect(latestPage.runs.some((r) => r.id === firstRun.id)).toBe(false);

    const found = store.runRepo.findRunByClientMessageId(
      conv.id,
      firstClientId,
    );
    expect(found).toEqual(firstRun);
    expect(
      store.runRepo.findRunByClientMessageId(conv.id, randomUUID()),
    ).toBeNull();
  });

  it('round-trips rollover owner identity through snapshot and listActiveRollovers', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;

    const r1 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'start',
      }),
    ).run;
    expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 700,
        hostStartedAt: 2000,
        initialTabId: 'tab-owner',
      }),
    );
    store.runRepo.settleRun({ runId: r1.id, state: 'completed' });

    expect(store.runRepo.listActiveRollovers()).toEqual([]);

    store.runRepo.beginRollover(conv.id, 'tok-owner', {
      pid: 7777,
      startedAt: 1234567,
    });

    const snapshot = assertDefined(
      store.runRepo.findConversation(bot.id, '/workspace'),
    );
    expect(snapshot.conversation.rolloverToken).toBe('tok-owner');
    expect(snapshot.conversation.rolloverOwnerPid).toBe(7777);
    expect(snapshot.conversation.rolloverOwnerStartedAt).toBe(1234567);

    const activeRollovers = store.runRepo.listActiveRollovers();
    expect(activeRollovers).toHaveLength(1);
    expect(activeRollovers[0]).toMatchObject({
      id: conv.id,
      rolloverToken: 'tok-owner',
      rolloverOwnerPid: 7777,
      rolloverOwnerStartedAt: 1234567,
    });

    store.runRepo.failRollover(conv.id, 'tok-owner', 'aborted');
    expect(store.runRepo.listActiveRollovers()).toEqual([]);
    const cleared = assertDefined(
      store.runRepo.findConversation(bot.id, '/workspace'),
    );
    expect(cleared.conversation.rolloverOwnerPid).toBeNull();
    expect(cleared.conversation.rolloverOwnerStartedAt).toBeNull();
  });

  it('persists historical botName at claim time and keeps it immutable across subsequent renames', () => {
    const namedBot = makeBot({ name: 'Alpha' });
    store.botRepo.save(namedBot, null);
    const conv = store.runRepo.openConversation({
      botId: namedBot.id,
      workspaceRoot: '/workspace',
    }).conversation;

    const r1 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'first',
      }),
    ).run;
    const claimed1 = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: 'Alpha',
        config: makeConfig(),
        hostPid: 10,
        hostStartedAt: 1000,
        initialTabId: 'tab-name',
      }),
    );
    expect(claimed1.run.botName).toBe('Alpha');
    store.runRepo.settleRun({ runId: r1.id, state: 'completed' });

    // Rename bot to Beta (rev 2), enqueue & claim run 2, then rename again to Gamma (rev 3)
    const rev2 = { ...namedBot, revision: 2, name: 'Beta', updatedAt: 2000 };
    store.botRepo.save(rev2, 1);
    const r2 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'second',
      }),
    ).run;
    const claimed2 = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 2,
        botRevision: 2,
        botName: 'Beta',
        config: makeConfig(),
        hostPid: 10,
        hostStartedAt: 1000,
      }),
    );
    expect(claimed2.run.botName).toBe('Beta');
    store.runRepo.settleRun({ runId: r2.id, state: 'completed' });

    store.botRepo.save(
      { ...rev2, revision: 3, name: 'Gamma', updatedAt: 3000 },
      2,
    );

    const history = store.runRepo.listRuns({ conversationId: conv.id });
    expect(history.runs.map((r) => ({ id: r.id, botName: r.botName }))).toEqual(
      [
        { id: r2.id, botName: 'Beta' },
        { id: r1.id, botName: 'Alpha' },
      ],
    );

    // Trigger rejects tampering with historical bot_name
    expect(() =>
      store.raw
        .prepare('UPDATE bot_runs SET bot_name = ? WHERE id = ?')
        .run('Tampered', r1.id),
    ).toThrow(/immutable/);
  });

  it('claims rollover runs on active and candidate links, enforces token/link/active guards, and resolves promoted link runs', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;

    const r1 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'initial turn',
      }),
    ).run;
    const claimed1 = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 10,
        hostStartedAt: 1000,
        initialTabId: 'tab-old',
      }),
    );
    store.runRepo.bindSession('tab-old', 'sdk-old');
    store.runRepo.settleRun({ runId: r1.id, state: 'completed' });

    // Create another conversation with its own link (foreign link) and a failed candidate link
    const otherBot = makeBot();
    store.botRepo.save(otherBot, null);
    const otherConv = store.runRepo.openConversation({
      botId: otherBot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    const foreignRun = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: otherConv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'other',
      }),
    ).run;
    const foreignLink = expectClaimed(
      store.runRepo.claimNext({
        conversationId: otherConv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: otherBot.name,
        config: makeConfig(),
        hostPid: 10,
        hostStartedAt: 1000,
        initialTabId: 'tab-foreign',
      }),
    ).link;
    store.runRepo.settleRun({ runId: foreignRun.id, state: 'completed' });

    // Update bot to revision 2 so rollover uses the current revision and policy
    const rev2Config = makeConfig({
      policy: {
        mode: 'ask',
        initialLevel: 'ask',
        allow: [],
        deny: ['Bash', 'Edit'],
        hostDeny: ['execute_code'],
      },
    });
    store.botRepo.save(
      { ...bot, revision: 2, name: 'BotV2', updatedAt: 2000 },
      1,
    );

    // Refuses when no rollover token is set
    expect(() =>
      store.runRepo.claimRolloverRun({
        conversationId: conv.id,
        token: 'tok-none',
        linkId: claimed1.link.id,
        prompt: 'summarize',
        botRevision: 2,
        botName: 'BotV2',
        config: rev2Config,
        hostPid: 10,
        hostStartedAt: 1000,
      }),
    ).toThrow('conflict');

    // Create and fail one candidate link so we also have a link in 'failed' state
    store.runRepo.beginRollover(conv.id, 'tok-fail', {
      pid: 10,
      startedAt: 1000,
    });
    const failedCandidate = store.runRepo.addCandidate({
      conversationId: conv.id,
      token: 'tok-fail',
      tabId: 'tab-failed-cand',
      predecessorLinkId: claimed1.link.id,
      handoffSummary: null,
    });
    store.runRepo.failRollover(conv.id, 'tok-fail', 'aborted');

    // Start real rollover
    store.runRepo.beginRollover(conv.id, 'tok-live', {
      pid: 22,
      startedAt: 3000,
    });

    // Refusal for wrong token
    expect(() =>
      store.runRepo.claimRolloverRun({
        conversationId: conv.id,
        token: 'tok-wrong',
        linkId: claimed1.link.id,
        prompt: 'summarize',
        botRevision: 2,
        botName: 'BotV2',
        config: rev2Config,
        hostPid: 22,
        hostStartedAt: 3000,
      }),
    ).toThrow('conflict');

    // Refusal for foreign link
    expect(() =>
      store.runRepo.claimRolloverRun({
        conversationId: conv.id,
        token: 'tok-live',
        linkId: foreignLink.id,
        prompt: 'summarize',
        botRevision: 2,
        botName: 'BotV2',
        config: rev2Config,
        hostPid: 22,
        hostStartedAt: 3000,
      }),
    ).toThrow('conflict');

    // Refusal for failed link
    expect(() =>
      store.runRepo.claimRolloverRun({
        conversationId: conv.id,
        token: 'tok-live',
        linkId: failedCandidate.id,
        prompt: 'summarize',
        botRevision: 2,
        botName: 'BotV2',
        config: rev2Config,
        hostPid: 22,
        hostStartedAt: 3000,
      }),
    ).toThrow('conflict');

    // Happy path: summary turn on the old active link
    store.advance(50);
    const summaryRun = store.runRepo.claimRolloverRun({
      conversationId: conv.id,
      token: 'tok-live',
      linkId: claimed1.link.id,
      prompt: 'Summarize conversation',
      botRevision: 2,
      botName: 'BotV2',
      config: rev2Config,
      hostPid: 22,
      hostStartedAt: 3000,
    });
    expect(summaryRun).toMatchObject({
      conversationId: conv.id,
      linkId: claimed1.link.id,
      botId: bot.id,
      botName: 'BotV2',
      sequence: 2,
      kind: 'rollover',
      trigger: 'manual',
      source: 'internal',
      state: 'starting',
      prompt: 'Summarize conversation',
      revision: 2,
      config: rev2Config,
      sessionId: 'sdk-old',
      hostPid: 22,
      hostStartedAt: 3000,
      error: null,
      queuedAt: 1050,
      startedAt: 1050,
      endedAt: null,
    });
    expect(summaryRun.clientMessageId).toBeTruthy();
    expect(store.runRepo.activeOrLatestRun(claimed1.link.id)?.id).toBe(
      summaryRun.id,
    );

    // Refusal for a second concurrent starting run
    expect(() =>
      store.runRepo.claimRolloverRun({
        conversationId: conv.id,
        token: 'tok-live',
        linkId: claimed1.link.id,
        prompt: 'concurrent',
        botRevision: 2,
        botName: 'BotV2',
        config: rev2Config,
        hostPid: 22,
        hostStartedAt: 3000,
      }),
    ).toThrow('active-work');

    // Settle summary run via existing markRunning + settleRun
    store.runRepo.markRunning(summaryRun.id);
    store.advance(50);
    const settledSummary = store.runRepo.settleRun({
      runId: summaryRun.id,
      state: 'completed',
    });
    expect(settledSummary.settled).toBe(true);
    expect(settledSummary.run.state).toBe('completed');

    // Happy path: candidate kickoff turn on candidate link
    const candidate = store.runRepo.addCandidate({
      conversationId: conv.id,
      token: 'tok-live',
      tabId: 'tab-cand-2',
      predecessorLinkId: claimed1.link.id,
      handoffSummary: 'summary text',
    });
    const kickoffConfig = makeConfig({
      policy: {
        mode: 'ask',
        initialLevel: 'ask',
        allow: [],
        deny: ['Bash'],
        hostDeny: ['execute_code'],
      },
    });
    store.advance(50);
    const kickoffRun = store.runRepo.claimRolloverRun({
      conversationId: conv.id,
      token: 'tok-live',
      linkId: candidate.id,
      prompt: 'Kickoff',
      botRevision: 2,
      botName: 'BotV2',
      config: kickoffConfig,
      hostPid: 22,
      hostStartedAt: 3000,
    });
    expect(kickoffRun.linkId).toBe(candidate.id);
    expect(kickoffRun.kind).toBe('rollover');
    expect(kickoffRun.sequence).toBe(3);
    expect(kickoffRun.config).toEqual(kickoffConfig);

    store.runRepo.bindSession('tab-cand-2', 'sdk-cand-2');
    store.runRepo.settleRun({ runId: kickoffRun.id, state: 'completed' });

    const committed = store.runRepo.commitRollover(
      conv.id,
      'tok-live',
      candidate.id,
    );
    expect(committed.supersededLink.id).toBe(claimed1.link.id);
    expect(committed.activeLink.id).toBe(candidate.id);

    // Promoted link finds its direct rollover run via existing lookups
    const foundBySession = assertDefined(
      store.runRepo.findLinkBySession('sdk-cand-2'),
    );
    expect(foundBySession.id).toBe(candidate.id);
    expect(foundBySession.state).toBe('active');
    const directRun = assertDefined(
      store.runRepo.activeOrLatestRun(foundBySession.id),
    );
    expect(directRun.id).toBe(kickoffRun.id);
    expect(directRun.revision).toBe(2);
    expect(directRun.config).toEqual(kickoffConfig);

    // Superseded link is rejected by claimRolloverRun on subsequent rollover
    store.runRepo.beginRollover(conv.id, 'tok-next', {
      pid: 22,
      startedAt: 3000,
    });
    expect(() =>
      store.runRepo.claimRolloverRun({
        conversationId: conv.id,
        token: 'tok-next',
        linkId: claimed1.link.id,
        prompt: 'stale',
        botRevision: 2,
        botName: 'BotV2',
        config: kickoffConfig,
        hostPid: 22,
        hostStartedAt: 3000,
      }),
    ).toThrow('conflict');

    // B2: claimRolloverRun checks live bot revision, enabled, and archived state for summary & kickoff claims
    expect(() =>
      store.runRepo.claimRolloverRun({
        conversationId: conv.id,
        token: 'tok-next',
        linkId: candidate.id,
        prompt: 'stale revision summary',
        botRevision: 1,
        botName: 'BotV2',
        config: kickoffConfig,
        hostPid: 22,
        hostStartedAt: 3000,
      }),
    ).toThrow('conflict');

    store.botRepo.save(
      {
        ...bot,
        revision: 3,
        name: 'BotV2',
        enabled: false,
        updatedAt: 3000,
      },
      2,
    );
    expect(() =>
      store.runRepo.claimRolloverRun({
        conversationId: conv.id,
        token: 'tok-next',
        linkId: candidate.id,
        prompt: 'disabled bot summary',
        botRevision: 3,
        botName: 'BotV2',
        config: kickoffConfig,
        hostPid: 22,
        hostStartedAt: 3000,
      }),
    ).toThrow('conflict');

    store.botRepo.save(
      {
        ...bot,
        revision: 4,
        name: 'BotV2',
        enabled: false,
        archivedAt: 3500,
        updatedAt: 3500,
      },
      3,
    );
    expect(() =>
      store.runRepo.claimRolloverRun({
        conversationId: conv.id,
        token: 'tok-next',
        linkId: candidate.id,
        prompt: 'archived bot kickoff',
        botRevision: 4,
        botName: 'BotV2',
        config: kickoffConfig,
        hostPid: 22,
        hostStartedAt: 3000,
      }),
    ).toThrow('conflict');
    store.runRepo.failRollover(conv.id, 'tok-next', 'cancelled');
  });

  it('fails a queued head run with failQueuedRun, refuses non-queued runs, and decodes null snapshot rows', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;

    const head = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'unclaimable head',
      }),
    ).run;
    const second = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'cli',
        prompt: 'second queued',
      }),
    ).run;

    store.advance(250);
    const failed = store.runRepo.failQueuedRun(
      head.id,
      'BOT_RUNTIME_UNSUPPORTED',
    );
    expect(failed).toMatchObject({
      id: head.id,
      state: 'failed',
      error: 'BOT_RUNTIME_UNSUPPORTED',
      revision: null,
      config: null,
      linkId: null,
      sessionId: null,
      startedAt: null,
      endedAt: 1250,
    });

    // Refuses on a non-queued run (already failed)
    expect(() =>
      store.runRepo.failQueuedRun(head.id, 'BOT_RUNTIME_UNSUPPORTED'),
    ).toThrow('conflict');

    // Listing & snapshot codecs accept the failed queued row and leave the next queued run claimable
    const listed = store.runRepo.listRuns({ conversationId: conv.id });
    expect(
      listed.runs.map((r) => ({ id: r.id, state: r.state, error: r.error })),
    ).toEqual([
      { id: second.id, state: 'queued', error: null },
      { id: head.id, state: 'failed', error: 'BOT_RUNTIME_UNSUPPORTED' },
    ]);
    const snapshot = assertDefined(
      store.runRepo.findConversation(bot.id, '/workspace'),
    );
    expect(snapshot.activeRun).toBeNull();
    expect(snapshot.queued.map((r) => r.id)).toEqual([second.id]);

    // Claiming second succeeds; failQueuedRun refuses on starting/running/completed runs
    const claimed = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 10,
        hostStartedAt: 1000,
        initialTabId: 'tab-after-fail',
      }),
    );
    expect(claimed.run.id).toBe(second.id);
    expect(() => store.runRepo.failQueuedRun(second.id, 'ERR')).toThrow(
      'conflict',
    );

    store.runRepo.markRunning(second.id);
    expect(() => store.runRepo.failQueuedRun(second.id, 'ERR')).toThrow(
      'conflict',
    );

    store.runRepo.settleRun({ runId: second.id, state: 'completed' });
    expect(() => store.runRepo.failQueuedRun(second.id, 'ERR')).toThrow(
      'conflict',
    );

    // Immutability trigger still holds on the failed queued row
    expect(() =>
      store.raw
        .prepare('UPDATE bot_runs SET bot_revision = 1 WHERE id = ?')
        .run(head.id),
    ).toThrow(/immutable/);
  });

  it('orders reserved steering run ahead of earlier ordinary follow-ups before settle and after interrupted/steered, and as FIFO when target ended normally', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;

    const r1 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'active run',
      }),
    ).run;
    const claimed1 = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 100,
        hostStartedAt: 1000,
        initialTabId: 'tab-steer-order',
      }),
    );

    const ordinary = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'ordinary queued before steer',
      }),
    ).run;

    // Reserve steering run BEFORE settling r1.
    const reservedSteer = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'reserved steer',
        steersRunId: r1.id,
      }),
    ).run;

    // Queue ordering already places reservedSteer ahead of ordinary while r1 is active.
    const whileActiveSnap = assertDefined(
      store.runRepo.findConversation(bot.id, '/workspace'),
    );
    expect(whileActiveSnap.queued.map((r) => r.id)).toEqual([
      reservedSteer.id,
      ordinary.id,
    ]);

    // Competing host cannot claim anything while r1 is active.
    expect(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 200,
        hostStartedAt: 2000,
        linkId: claimed1.link.id,
      }),
    ).toEqual({ status: 'lost-claim', reason: 'active-work' });

    // Recovery settles r1 as interrupted with releasePendingSteers -> reservedSteer still wins over ordinary.
    store.runRepo.settleRun({
      runId: r1.id,
      state: 'interrupted',
      error: 'HOST_RESTARTED',
      releasePendingSteers: true,
    });
    const claimedAfterReconcile = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 200,
        hostStartedAt: 2000,
        linkId: claimed1.link.id,
      }),
    );
    expect(claimedAfterReconcile.run.id).toBe(reservedSteer.id);
    store.runRepo.settleRun({
      runId: reservedSteer.id,
      state: 'completed',
    });

    // When target run settled for a reason other than steered/interrupted (completed/failed/stopped),
    // the steering run is demoted to ordinary FIFO order without being lost.
    const claimedOrdinary = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 200,
        hostStartedAt: 2000,
        linkId: claimed1.link.id,
      }),
    );
    expect(claimedOrdinary.run.id).toBe(ordinary.id);

    const followBefore = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'follow-up before completed target',
      }),
    ).run;
    const staleSteer = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'steer targeting naturally completed run',
        steersRunId: claimedOrdinary.run.id,
      }),
    ).run;
    store.runRepo.settleRun({
      runId: claimedOrdinary.run.id,
      state: 'completed',
    });
    store.runRepo.releaseSteerPending(staleSteer.id);

    const afterCompletedSnap = assertDefined(
      store.runRepo.findConversation(bot.id, '/workspace'),
    );
    expect(afterCompletedSnap.queued.map((r) => r.id)).toEqual([
      followBefore.id,
      staleSteer.id,
    ]);
    const claimedFollow = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 200,
        hostStartedAt: 2000,
        linkId: claimed1.link.id,
      }),
    );
    expect(claimedFollow.run.id).toBe(followBefore.id);
    store.runRepo.settleRun({ runId: followBefore.id, state: 'completed' });

    const claimedStaleSteer = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 200,
        hostStartedAt: 2000,
        linkId: claimed1.link.id,
      }),
    );
    expect(claimedStaleSteer.run.id).toBe(staleSteer.id);
  });

  it('supports conversation-scoped findRun and linkId-filtered listRuns', () => {
    const otherBot = makeBot();
    store.botRepo.save(otherBot, null);
    const otherConv = store.runRepo.openConversation({
      botId: otherBot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    const otherRun = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: otherConv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'other',
      }),
    ).run;

    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;

    const r1 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'first',
      }),
    ).run;
    const claimed1 = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 10,
        hostStartedAt: 1000,
        initialTabId: 'tab-1',
      }),
    );
    store.runRepo.bindSession('tab-1', 'sdk-link-1');
    store.runRepo.settleRun({ runId: r1.id, state: 'completed' });

    const r2 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'second',
      }),
    ).run;
    store.runRepo.claimNext({
      conversationId: conv.id,
      expectedRevision: 1,
      botRevision: 1,
      botName: bot.name,
      config: makeConfig(),
      hostPid: 10,
      hostStartedAt: 1000,
      linkId: claimed1.link.id,
    });
    store.runRepo.settleRun({ runId: r2.id, state: 'completed' });

    // Rollover to a second link for r3
    store.runRepo.beginRollover(conv.id, 'tok-1', { pid: 10, startedAt: 1000 });
    const cand = store.runRepo.addCandidate({
      conversationId: conv.id,
      token: 'tok-1',
      tabId: 'tab-2',
      predecessorLinkId: claimed1.link.id,
      handoffSummary: null,
    });
    store.runRepo.bindSession('tab-2', 'sdk-link-2');
    store.runRepo.commitRollover(conv.id, 'tok-1', cand.id);

    const r3 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'third',
      }),
    ).run;
    store.runRepo.claimNext({
      conversationId: conv.id,
      expectedRevision: 1,
      botRevision: 1,
      botName: bot.name,
      config: makeConfig(),
      hostPid: 10,
      hostStartedAt: 1000,
      linkId: cand.id,
    });
    store.runRepo.settleRun({ runId: r3.id, state: 'completed' });

    // findRun scopes by conversationId
    expect(store.runRepo.findRun(conv.id, r1.id)?.id).toBe(r1.id);
    expect(store.runRepo.findRun(conv.id, r1.id)?.sessionId).toBe('sdk-link-1');
    expect(store.runRepo.findRun(conv.id, otherRun.id)).toBeNull();
    expect(store.runRepo.findRun(otherConv.id, r1.id)).toBeNull();

    // listRuns filters by linkId + cursor before limiting
    const link1Page1 = store.runRepo.listRuns({
      conversationId: conv.id,
      linkId: claimed1.link.id,
      limit: 1,
    });
    expect(link1Page1.runs.map((r) => r.id)).toEqual([r2.id]);
    expect(link1Page1.nextCursor).toBe('2');

    const link1Page2 = store.runRepo.listRuns({
      conversationId: conv.id,
      linkId: claimed1.link.id,
      cursor: assertDefined(link1Page1.nextCursor),
      limit: 1,
    });
    expect(link1Page2.runs.map((r) => r.id)).toEqual([r1.id]);
    expect(link1Page2.nextCursor).toBeNull();

    const link2Page = store.runRepo.listRuns({
      conversationId: conv.id,
      linkId: cand.id,
      limit: 10,
    });
    expect(link2Page.runs.map((r) => r.id)).toEqual([r3.id]);
    expect(link2Page.nextCursor).toBeNull();
  });

  it('excludes steer_pending = 1 rows from both claimNext and explicit-id claim until released', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;

    const r1 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'active run',
      }),
    ).run;
    const claimed1 = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 100,
        hostStartedAt: 1000,
        initialTabId: 'tab-pending-gate',
      }),
    );

    const pendingSteer = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'pending steer',
        steersRunId: r1.id,
      }),
    ).run;
    expect(pendingSteer.steerPending).toBe(true);

    // Ordinary settle does NOT release steer_pending (peer must not claim locally rejected steers).
    store.runRepo.settleRun({ runId: r1.id, state: 'failed', error: 'ERR' });

    // 1. Default claimNext skips steer_pending = 1 when it is the only queued row.
    expect(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 200,
        hostStartedAt: 2000,
        linkId: claimed1.link.id,
      }),
    ).toEqual({ status: 'empty' });

    // 2. Explicit-id claim refuses steer_pending = 1 with conflict.
    expect(() =>
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 200,
        hostStartedAt: 2000,
        linkId: claimed1.link.id,
        expectedRunId: pendingSteer.id,
      }),
    ).toThrow('conflict');

    // 3. With an ordinary queued row present, default claimNext skips pendingSteer and claims ordinary.
    const ordinary = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'ordinary after pending steer',
      }),
    ).run;
    expect(ordinary.steerPending).toBe(false);

    const claimedOrdinary = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 200,
        hostStartedAt: 2000,
        linkId: claimed1.link.id,
      }),
    );
    expect(claimedOrdinary.run.id).toBe(ordinary.id);
    store.runRepo.settleRun({ runId: ordinary.id, state: 'completed' });

    // 4. listPendingSteerRuns surfaces the held row + its target until released.
    const pendingEntries = store.runRepo.listPendingSteerRuns();
    expect(pendingEntries).toHaveLength(1);
    expect(pendingEntries[0]?.steerRun.id).toBe(pendingSteer.id);
    expect(pendingEntries[0]?.targetRun?.id).toBe(r1.id);

    // 5. Releasing steer_pending makes the row claimable by both paths.
    const released = store.runRepo.releaseSteerPending(pendingSteer.id);
    expect(released.steerPending).toBe(false);
    expect(store.runRepo.listPendingSteerRuns()).toHaveLength(0);

    const claimedAfterRelease = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 200,
        hostStartedAt: 2000,
        linkId: claimed1.link.id,
        expectedRunId: pendingSteer.id,
      }),
    );
    expect(claimedAfterRelease.run.id).toBe(pendingSteer.id);
    expect(claimedAfterRelease.run.steerPending).toBe(false);
  });

  it('confirmSteer atomically settles active target as steered and clears steer_pending, and is idempotent if target already terminal', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;

    const r1 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'first',
      }),
    ).run;
    const claimed1 = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 100,
        hostStartedAt: 1000,
        initialTabId: 'tab-confirm-steer',
      }),
    );
    const s1 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'steer 1',
        steersRunId: r1.id,
      }),
    ).run;

    const res1 = store.runRepo.confirmSteer({
      targetRunId: r1.id,
      steerRunId: s1.id,
    });
    expect(res1.settled).toBe(true);
    expect(res1.targetRun.state).toBe('steered');
    expect(res1.steerRun.steerPending).toBe(false);

    // Idempotent repeat does not fail or alter states.
    const res1Again = store.runRepo.confirmSteer({
      targetRunId: r1.id,
      steerRunId: s1.id,
    });
    expect(res1Again.settled).toBe(false);
    expect(res1Again.targetRun.state).toBe('steered');
    expect(res1Again.steerRun.steerPending).toBe(false);

    // When target already ended completed/stopped, confirmSteer preserves target state while still releasing steer_pending.
    const claimedS1 = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 100,
        hostStartedAt: 1000,
        linkId: claimed1.link.id,
      }),
    );
    const s2 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'steer 2',
        steersRunId: claimedS1.run.id,
      }),
    ).run;
    store.runRepo.settleRun({ runId: claimedS1.run.id, state: 'stopped' });

    const res2 = store.runRepo.confirmSteer({
      targetRunId: claimedS1.run.id,
      steerRunId: s2.id,
    });
    expect(res2.settled).toBe(false);
    expect(res2.targetRun.state).toBe('stopped');
    expect(res2.steerRun.steerPending).toBe(false);
  });

  it('refuses explicit expectedRunId claim with conflict when a higher-priority eligible steer exists', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;

    const r1 = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'active run',
      }),
    ).run;
    const claimed1 = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 100,
        hostStartedAt: 1000,
        initialTabId: 'tab-priority-check',
      }),
    );

    const older = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'older queued work',
      }),
    ).run;

    const steer = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'steering run',
        steersRunId: r1.id,
      }),
    ).run;

    store.runRepo.confirmSteer({
      targetRunId: r1.id,
      steerRunId: steer.id,
    });

    expect(() =>
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 200,
        hostStartedAt: 2000,
        linkId: claimed1.link.id,
        expectedRunId: older.id,
      }),
    ).toThrow('conflict');

    const claimed = expectClaimed(
      store.runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: 1,
        botRevision: 1,
        botName: bot.name,
        config: makeConfig(),
        hostPid: 200,
        hostStartedAt: 2000,
        linkId: claimed1.link.id,
      }),
    );
    expect(claimed.run.id).toBe(steer.id);
  });
});

describe('SqliteBotRunRepository chat router operations', () => {
  let store: ReturnType<typeof openStore>;
  let bot: BotDefinitionV2;

  beforeEach(() => {
    store = openStore();
    bot = makeBot();
    store.botRepo.save(bot, null);
  });

  afterEach(() => {
    store.raw.close();
  });

  function claim(conversationId: string, initialTabId?: string) {
    return store.runRepo.claimNext({
      conversationId,
      expectedRevision: 1,
      botRevision: 1,
      botName: 'Bot',
      config: makeConfig(),
      hostPid: 101,
      hostStartedAt: 1000,
      ...(initialTabId !== undefined ? { initialTabId } : {}),
    });
  }

  function enqueue(conversationId: string, prompt = 'hello') {
    return expectEnqueued(
      store.runRepo.enqueue({
        conversationId,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt,
      }),
    ).run;
  }

  function countRuns(conversationId: string): number {
    const row = store.raw
      .prepare('SELECT COUNT(*) AS n FROM bot_runs WHERE conversation_id = ?')
      .get(conversationId) as { n: number };
    return Number(row.n);
  }

  function countActiveLinks(conversationId: string): number {
    const row = store.raw
      .prepare(
        "SELECT COUNT(*) AS n FROM bot_session_links WHERE conversation_id = ? AND state = 'active'",
      )
      .get(conversationId) as { n: number };
    return Number(row.n);
  }

  it('opens the conversation with one active link without a session, idempotently', () => {
    const first = store.runRepo.openConversationWithLink({
      botId: bot.id,
      workspaceRoot: '/workspace',
      tabId: 'tab-open-1',
    });
    const link = assertDefined(first.activeLink);
    expect(link.tabId).toBe('tab-open-1');
    expect(link.sessionId).toBeNull();
    expect(link.state).toBe('active');
    expect(first.activeRun).toBeNull();
    expect(first.queued).toEqual([]);

    const second = store.runRepo.openConversationWithLink({
      botId: bot.id,
      workspaceRoot: '/workspace',
      tabId: 'tab-open-2',
    });
    expect(second.conversation.id).toBe(first.conversation.id);
    expect(second.activeLink?.id).toBe(link.id);
    expect(second.activeLink?.tabId).toBe('tab-open-1');
    expect(countActiveLinks(first.conversation.id)).toBe(1);
    expect(countRuns(first.conversation.id)).toBe(0);
    expect(
      store.runRepo.findConversationById(first.conversation.id)?.activeLink?.id,
    ).toBe(link.id);
  });

  it('keeps an existing bound active link and refuses deleted bots on open', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    enqueue(conv.id);
    const claimed = expectClaimed(claim(conv.id, 'tab-claimed'));
    store.runRepo.bindSession('tab-claimed', 'sdk-1');

    const opened = store.runRepo.openConversationWithLink({
      botId: bot.id,
      workspaceRoot: '/workspace',
      tabId: 'tab-ignored',
    });
    expect(opened.activeLink?.id).toBe(claimed.link.id);
    expect(opened.activeLink?.sessionId).toBe('sdk-1');
    expect(countActiveLinks(conv.id)).toBe(1);

    const deleted = makeBot();
    store.botRepo.save(deleted, null);
    store.botRepo.delete(deleted.id, workspace, 1, {
      memory: 'keep',
      history: 'keep',
    });
    expect(() =>
      store.runRepo.openConversationWithLink({
        botId: deleted.id,
        workspaceRoot: '/workspace',
        tabId: 'tab-x',
      }),
    ).toThrow('not-found');
  });

  it('claims the first run on the link that open created', () => {
    const opened = store.runRepo.openConversationWithLink({
      botId: bot.id,
      workspaceRoot: '/workspace',
      tabId: 'tab-open',
    });
    enqueue(opened.conversation.id);
    const claimed = expectClaimed(claim(opened.conversation.id));
    expect(claimed.link.id).toBe(opened.activeLink?.id);
    expect(claimed.link.tabId).toBe('tab-open');
    expect(countActiveLinks(opened.conversation.id)).toBe(1);
  });

  it('withdraws only a plain queued run of the same conversation', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    const other = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/other',
    }).conversation;
    const active = enqueue(conv.id, 'first');
    expectClaimed(claim(conv.id, 'tab-w'));
    const queued = enqueue(conv.id, 'second');

    expect(store.runRepo.withdrawQueuedRun(other.id, queued.id)).toEqual({
      withdrawn: false,
      run: null,
    });
    expect(store.runRepo.withdrawQueuedRun(conv.id, active.id).withdrawn).toBe(
      false,
    );
    expect(store.runRepo.findRun(conv.id, active.id)?.state).toBe('starting');

    const result = store.runRepo.withdrawQueuedRun(conv.id, queued.id);
    expect(result.withdrawn).toBe(true);
    expect(result.run?.state).toBe('cancelled');
    expect(result.run?.endedAt).not.toBeNull();

    const again = store.runRepo.withdrawQueuedRun(conv.id, queued.id);
    expect(again.withdrawn).toBe(false);
    expect(again.run?.state).toBe('cancelled');
  });

  it('refuses to withdraw a steer reservation', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    const active = enqueue(conv.id);
    expectClaimed(claim(conv.id, 'tab-s'));
    const steer = expectEnqueued(
      store.runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'steer',
        steersRunId: active.id,
      }),
    ).run;
    expect(store.runRepo.withdrawQueuedRun(conv.id, steer.id).withdrawn).toBe(
      false,
    );
    expect(store.runRepo.findRun(conv.id, steer.id)?.state).toBe('queued');
  });

  it('reserves a queued run as the steer of the active run, keeping its id', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    const active = enqueue(conv.id, 'first');
    expectClaimed(claim(conv.id, 'tab-p'));
    const earlier = enqueue(conv.id, 'second');
    const promoted = enqueue(conv.id, 'third');
    const before = countRuns(conv.id);

    const result = store.runRepo.reserveQueuedSteer({
      conversationId: conv.id,
      runId: promoted.id,
      targetRunId: active.id,
    });
    expect(result.reserved).toBe(true);
    expect(result.run?.id).toBe(promoted.id);
    expect(result.run?.steersRunId).toBe(active.id);
    expect(result.run?.steerPending).toBe(true);
    expect(countRuns(conv.id)).toBe(before);

    // Second call is a no-op: the run is no longer a plain queued run.
    expect(
      store.runRepo.reserveQueuedSteer({
        conversationId: conv.id,
        runId: promoted.id,
        targetRunId: active.id,
      }).reserved,
    ).toBe(false);

    store.runRepo.confirmSteer({
      targetRunId: active.id,
      steerRunId: promoted.id,
    });
    const next = expectClaimed(claim(conv.id));
    expect(next.run.id).toBe(promoted.id);
    expect(store.runRepo.findRun(conv.id, earlier.id)?.state).toBe('queued');
    expect(countRuns(conv.id)).toBe(before);
  });

  it('refuses a steer reservation that does not target the active run', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    const queued = enqueue(conv.id);
    const other = enqueue(conv.id);
    expect(() =>
      store.runRepo.reserveQueuedSteer({
        conversationId: conv.id,
        runId: queued.id,
        targetRunId: other.id,
      }),
    ).toThrow('conflict');
    expect(store.runRepo.findRun(conv.id, queued.id)?.steerPending).toBe(false);

    expectClaimed(claim(conv.id, 'tab-r'));
    expect(store.runRepo.withdrawQueuedRun(conv.id, other.id).withdrawn).toBe(
      true,
    );
    expect(
      store.runRepo.reserveQueuedSteer({
        conversationId: conv.id,
        runId: other.id,
        targetRunId: queued.id,
      }).reserved,
    ).toBe(false);
    expect(store.runRepo.findRun(conv.id, other.id)?.state).toBe('cancelled');
  });

  it('leaves exactly one run, dispatched first, when the host dies after the reservation', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    const active = enqueue(conv.id, 'first');
    expectClaimed(claim(conv.id, 'tab-c'));
    enqueue(conv.id, 'second');
    const promoted = enqueue(conv.id, 'third');
    const before = countRuns(conv.id);
    store.runRepo.reserveQueuedSteer({
      conversationId: conv.id,
      runId: promoted.id,
      targetRunId: active.id,
    });

    // Crash before the interrupt: startup reconcile settles the dead owner's
    // run and releases its pending steer reservations.
    store.runRepo.settleRun({
      runId: active.id,
      state: 'interrupted',
      error: 'SESSION_ENDED',
      releasePendingSteers: true,
    });
    const next = expectClaimed(claim(conv.id));
    expect(next.run.id).toBe(promoted.id);
    expect(countRuns(conv.id)).toBe(before);
  });

  it('reverts a pending steer reservation to a plain queued run', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    const active = enqueue(conv.id);
    expectClaimed(claim(conv.id, 'tab-v'));
    const queued = enqueue(conv.id);
    store.runRepo.reserveQueuedSteer({
      conversationId: conv.id,
      runId: queued.id,
      targetRunId: active.id,
    });
    const reverted = store.runRepo.revertSteerReservation(queued.id);
    expect(reverted.state).toBe('queued');
    expect(reverted.steersRunId).toBeNull();
    expect(reverted.steerPending).toBe(false);
    expect(store.runRepo.revertSteerReservation(queued.id).state).toBe(
      'queued',
    );
  });

  function releasedSteer(conversationId: string) {
    const active = enqueue(conversationId, 'first');
    expectClaimed(claim(conversationId, 'tab-rel'));
    const earlier = enqueue(conversationId, 'earlier');
    const steer = enqueue(conversationId, 'send now');
    expect(
      store.runRepo.reserveQueuedSteer({
        conversationId,
        runId: steer.id,
        targetRunId: active.id,
      }).reserved,
    ).toBe(true);
    // The target ends during the interrupt; the reservation is released but
    // keeps its steers_run_id.
    store.runRepo.settleRun({ runId: active.id, state: 'completed' });
    const released = store.runRepo.releaseSteerPending(steer.id);
    expect(released.steerPending).toBe(false);
    expect(released.steersRunId).toBe(active.id);
    return { active, earlier, steer };
  }

  it('withdraws a released steer run', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    const { steer } = releasedSteer(conv.id);
    const result = store.runRepo.withdrawQueuedRun(conv.id, steer.id);
    expect(result.withdrawn).toBe(true);
    expect(result.run?.state).toBe('cancelled');
  });

  it('reserves a released steer run again as the steer of the next active run', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    const { earlier, steer } = releasedSteer(conv.id);
    // A released steer whose target ended normally waits in FIFO order.
    const next = expectClaimed(claim(conv.id));
    expect(next.run.id).toBe(earlier.id);

    const result = store.runRepo.reserveQueuedSteer({
      conversationId: conv.id,
      runId: steer.id,
      targetRunId: earlier.id,
    });
    expect(result.reserved).toBe(true);
    expect(result.run?.steersRunId).toBe(earlier.id);
    expect(result.run?.steerPending).toBe(true);
    store.runRepo.confirmSteer({
      targetRunId: earlier.id,
      steerRunId: steer.id,
    });
    expect(expectClaimed(claim(conv.id)).run.id).toBe(steer.id);
  });

  it('claims a promoted run ahead of queue order and nothing for a run that is not plain queued', () => {
    const conv = store.runRepo.openConversation({
      botId: bot.id,
      workspaceRoot: '/workspace',
    }).conversation;
    const head = enqueue(conv.id, 'head');
    const promoted = enqueue(conv.id, 'promoted');
    const input = {
      conversationId: conv.id,
      expectedRevision: 1,
      botRevision: 1,
      botName: 'Bot',
      config: makeConfig(),
      hostPid: 101,
      hostStartedAt: 1000,
    };
    expect(() =>
      store.runRepo.claimNext({
        ...input,
        initialTabId: 'tab-promoted',
        promotedRunId: promoted.id,
        expectedRunId: promoted.id,
      }),
    ).toThrow('invalid');

    const claimed = expectClaimed(
      store.runRepo.claimNext({
        ...input,
        initialTabId: 'tab-promoted',
        promotedRunId: promoted.id,
      }),
    );
    expect(claimed.run.id).toBe(promoted.id);
    expect(store.runRepo.findRun(conv.id, head.id)?.state).toBe('queued');

    store.runRepo.settleRun({ runId: promoted.id, state: 'completed' });
    expect(
      store.runRepo.claimNext({
        ...input,
        linkId: claimed.link.id,
        promotedRunId: promoted.id,
      }),
    ).toEqual({ status: 'empty' });
    expect(
      store.runRepo.claimNext({
        ...input,
        linkId: claimed.link.id,
        promotedRunId: randomUUID(),
      }),
    ).toEqual({ status: 'empty' });
    expect(store.runRepo.findRun(conv.id, head.id)?.state).toBe('queued');
  });

  it('finds a conversation by id as a fresh copy, null when absent, and throws on a store error', () => {
    const opened = store.runRepo.openConversationWithLink({
      botId: bot.id,
      workspaceRoot: '/workspace',
      tabId: 'tab-find',
    });
    const found = assertDefined(
      store.runRepo.findConversationById(opened.conversation.id),
    );
    expect(found.conversation.botId).toBe(bot.id);
    expect(found.conversation.workspaceRoot).toBe('/workspace');
    expect(found.activeLink?.tabId).toBe('tab-find');
    expect(found.activeLink?.sessionId).toBeNull();
    found.conversation.botId = 'mutated';
    expect(
      store.runRepo.findConversationById(opened.conversation.id)?.conversation
        .botId,
    ).toBe(bot.id);

    expect(store.runRepo.findConversationById(randomUUID())).toBeNull();
    expect(() => store.runRepo.findConversationById('not-a-uuid')).toThrow(
      BotRunRepositoryError,
    );

    const failing = new SqliteBotRunRepository(
      {
        db: {
          ...store.db,
          prepare: () => {
            throw new Error('disk I/O error');
          },
        },
      },
      createMockLogger(),
    );
    expect(() => failing.findConversationById(opened.conversation.id)).toThrow(
      'disk I/O error',
    );
  });
});
