import 'reflect-metadata';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type {
  BotCallerCap,
  BotDefinitionV2,
  BotResolvedConfig,
} from '@ptah-extension/shared';
import { createMockLogger } from '../testing/mock-logger';
import { sql as sql0084 } from '../migrations/0084_bots';
import { sql as sql0105 } from '../migrations/0105_bot_runs';
import { sql as sql0108 } from '../migrations/0108_bot_run_attachments';
import { run as run0110 } from '../migrations/0110_bot_delegation_conversations';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { SqliteBotRepository } from './sqlite-bot-repository';
import { SQL_CLAIM_RUN } from './bot-run-queries';
import type {
  BotConversationSnapshot,
  BotRunRepositoryErrorCode,
  StoredBotRun,
} from './bot-run-repository';
import { SqliteBotRunRepository } from './sqlite-bot-run-repository';

const ROOT = '/workspace';
const SCOPE = { kind: 'workspace', workspaceRoot: ROOT } as const;

function wrapDb(raw: DatabaseSync): SqliteDatabase {
  return {
    exec: (text) => raw.exec(text),
    prepare: (text) => {
      const stmt = raw.prepare(text);
      return {
        run: (...params: unknown[]) => {
          const result = stmt.run(...(params as SQLInputValue[]));
          return {
            changes: Number(result.changes),
            lastInsertRowid: result.lastInsertRowid,
          };
        },
        get: (...params: unknown[]) => stmt.get(...(params as SQLInputValue[])),
        all: (...params: unknown[]) => stmt.all(...(params as SQLInputValue[])),
        iterate: (...params: unknown[]) =>
          stmt.iterate(...(params as SQLInputValue[])),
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

function makeBot(): BotDefinitionV2 {
  return {
    schemaVersion: 2,
    id: randomUUID(),
    revision: 1,
    name: 'Bot',
    description: '',
    instructions: 'Help carefully',
    scope: SCOPE,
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

const CONFIG: BotResolvedConfig = {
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

function cap(overrides: Partial<BotCallerCap> = {}): BotCallerCap {
  return {
    callerSessionId: 'caller-1',
    level: 'auto-edit',
    deny: ['Bash'],
    attended: true,
    ...overrides,
  };
}

function failure(code: BotRunRepositoryErrorCode) {
  return expect.objectContaining({ name: 'BotRunRepositoryError', code });
}

describe('SqliteBotRunRepository delegation conversations', () => {
  let raw: DatabaseSync;
  let botRepo: SqliteBotRepository;
  let repo: SqliteBotRunRepository;
  let bot: BotDefinitionV2;
  let time: number;

  beforeEach(() => {
    raw = new DatabaseSync(':memory:');
    raw.exec('PRAGMA foreign_keys = ON');
    for (const text of [sql0084, sql0105, sql0108]) raw.exec(text);
    raw.exec(
      'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
    );
    const db = wrapDb(raw);
    run0110(db);
    time = 1000;
    botRepo = new SqliteBotRepository({ db }, createMockLogger());
    botRepo.configure({ now: () => time });
    repo = new SqliteBotRunRepository({ db }, createMockLogger());
    repo.configure({ now: () => time });
    bot = makeBot();
    botRepo.save(bot, null);
  });

  afterEach(() => raw.close());

  function delegate(
    spawnId: string,
    options: { botId?: string; callerCap?: BotCallerCap } = {},
  ): BotConversationSnapshot {
    return repo.openDelegationConversation({
      botId: options.botId ?? bot.id,
      workspaceRoot: ROOT,
      spawnId,
      tabId: `tab-${spawnId}`,
      callerCap: options.callerCap ?? cap(),
    });
  }

  function enqueue(conversationId: string): StoredBotRun {
    const result = repo.enqueue({
      conversationId,
      clientMessageId: randomUUID(),
      source: 'internal',
      channel: 'lane',
      prompt: 'Do the task',
    });
    if (result.status !== 'enqueued') throw new Error(result.reason);
    return result.run;
  }

  function tryClaim(
    conversationId: string,
    policy: BotResolvedConfig['policy'],
  ) {
    return repo.claimNext({
      conversationId,
      expectedRevision: 1,
      botRevision: 1,
      botName: 'Bot',
      config: { ...CONFIG, policy },
      hostPid: 1,
      hostStartedAt: 1,
    });
  }

  function claim(conversationId: string): StoredBotRun {
    const callerCap =
      repo.findConversationById(conversationId)?.conversation.callerCap;
    const result = tryClaim(
      conversationId,
      callerCap
        ? { ...CONFIG.policy, delegated: true, callerCap }
        : CONFIG.policy,
    );
    if (result.status !== 'claimed') throw new Error(result.status);
    return result.run;
  }

  function count(table: string): unknown {
    return raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.['n'];
  }

  it('finds and opens only the direct conversation of a bot and workspace', () => {
    const delegation = delegate('spawn-1');
    expect(repo.findConversation(bot.id, ROOT)).toBeNull();

    const direct = repo.openConversation({
      botId: bot.id,
      workspaceRoot: ROOT,
    });
    expect(direct.conversation.id).not.toBe(delegation.conversation.id);
    expect(direct.conversation).toMatchObject({
      kind: 'direct',
      spawnId: null,
      callerCap: null,
      runtimeKey: null,
    });

    const linked = repo.openConversationWithLink({
      botId: bot.id,
      workspaceRoot: ROOT,
      tabId: 'tab-direct',
    });
    expect(linked.conversation.id).toBe(direct.conversation.id);
    expect(linked.activeLink).toMatchObject({
      tabId: 'tab-direct',
      runtimeKey: null,
      runtimeSessionId: null,
    });
    delegate('spawn-2');
    expect(repo.findConversation(bot.id, ROOT)?.conversation.id).toBe(
      direct.conversation.id,
    );
  });

  it('creates one delegation conversation with its link per spawn id', () => {
    const first = delegate('spawn-1');
    expect(first.conversation).toMatchObject({
      botId: bot.id,
      workspaceRoot: ROOT,
      kind: 'delegation',
      spawnId: 'spawn-1',
      callerCap: cap(),
    });
    expect(first.activeLink).toMatchObject({
      state: 'active',
      tabId: 'tab-spawn-1',
      ordinal: 1,
    });

    const repeated = repo.openDelegationConversation({
      botId: bot.id,
      workspaceRoot: ROOT,
      spawnId: 'spawn-1',
      tabId: 'another-tab',
      callerCap: cap({ level: 'yolo' }),
    });
    expect(repeated).toEqual(first);
    expect(count('bot_conversations')).toBe(1);
    expect(count('bot_session_links')).toBe(1);

    expect(delegate('spawn-2').conversation.id).not.toBe(first.conversation.id);
    expect(repo.findConversationBySpawnId('spawn-1')).toEqual(first);
    expect(repo.findConversationBySpawnId('spawn-9')).toBeNull();
    expect(repo.findConversationById(first.conversation.id)).toEqual(first);
  });

  it('refuses a spawn id of another caller, bot or workspace', () => {
    delegate('spawn-1');
    const other = makeBot();
    botRepo.save({ ...other, name: 'Other' }, null);
    const input = {
      botId: bot.id,
      workspaceRoot: ROOT,
      spawnId: 'spawn-1',
      tabId: 'tab',
      callerCap: cap(),
    };
    for (const change of [
      { botId: other.id },
      { workspaceRoot: '/elsewhere' },
      { callerCap: cap({ callerSessionId: 'caller-2' }) },
    ]) {
      expect(() =>
        repo.openDelegationConversation({ ...input, ...change }),
      ).toThrow(failure('conflict'));
    }
  });

  it('leaves no conversation behind when the link cannot be created', () => {
    delegate('spawn-1');
    expect(() =>
      repo.openDelegationConversation({
        botId: bot.id,
        workspaceRoot: ROOT,
        spawnId: 'spawn-2',
        tabId: 'tab-spawn-1',
        callerCap: cap(),
      }),
    ).toThrow(failure('invalid'));
    expect(repo.findConversationBySpawnId('spawn-2')).toBeNull();
    expect(count('bot_conversations')).toBe(1);
  });

  it('refuses a delegation to a missing bot', () => {
    expect(() => delegate('spawn-1', { botId: randomUUID() })).toThrow(
      failure('not-found'),
    );
  });

  it('tightens the caller cap and never widens it', () => {
    const id = delegate('spawn-1').conversation.id;

    expect(
      repo.tightenCallerCap(
        id,
        cap({ level: 'ask', deny: ['Write', 'Bash'], attended: false }),
      ).callerCap,
    ).toEqual(cap({ level: 'ask', deny: ['Bash', 'Write'], attended: false }));

    expect(
      repo.tightenCallerCap(id, cap({ level: 'yolo', deny: [] })).callerCap,
    ).toEqual(cap({ level: 'ask', deny: ['Bash', 'Write'], attended: false }));

    expect(repo.tightenCallerCap(id, cap({ level: 'plan' })).callerCap).toEqual(
      cap({ level: 'plan', deny: ['Bash', 'Write'], attended: false }),
    );
    expect(repo.findConversationById(id)?.conversation.callerCap?.level).toBe(
      'plan',
    );
  });

  it('refuses to tighten for another caller session or a direct conversation', () => {
    const id = delegate('spawn-1').conversation.id;
    expect(() =>
      repo.tightenCallerCap(
        id,
        cap({ callerSessionId: 'caller-2', level: 'plan' }),
      ),
    ).toThrow(failure('invalid'));
    expect(repo.findConversationById(id)?.conversation.callerCap).toEqual(
      cap(),
    );

    const direct = repo.openConversation({
      botId: bot.id,
      workspaceRoot: ROOT,
    });
    expect(() => repo.tightenCallerCap(direct.conversation.id, cap())).toThrow(
      failure('invalid'),
    );
    expect(() => repo.tightenCallerCap(randomUUID(), cap())).toThrow(
      failure('not-found'),
    );
  });

  it('requires the delegation marker and the same caller at claim', () => {
    const id = delegate('spawn-1').conversation.id;
    const queued = enqueue(id);
    for (const policy of [
      CONFIG.policy,
      { ...CONFIG.policy, callerCap: cap() },
      { ...CONFIG.policy, delegated: true },
      {
        ...CONFIG.policy,
        delegated: true,
        callerCap: cap({ callerSessionId: 'caller-2' }),
      },
    ]) {
      expect(() => tryClaim(id, policy)).toThrow(failure('invalid'));
    }
    expect(claim(id).id).toBe(queued.id);
  });

  it('leaves the run queued for a fresh claim when the cap tightened', () => {
    const id = delegate('spawn-1').conversation.id;
    const queued = enqueue(id);
    const policy = { ...CONFIG.policy, delegated: true, callerCap: cap() };
    const updated = repo.tightenCallerCap(id, cap({ attended: false }));

    expect(tryClaim(id, policy)).toEqual({
      status: 'refused',
      reason: 'stale-revision',
    });
    expect(claim(id)).toMatchObject({
      id: queued.id,
      config: { policy: { delegated: true, callerCap: updated.callerCap } },
    });
  });

  it('rejects an active delegation whose stored policy lost its caller', () => {
    const id = delegate('spawn-1').conversation.id;
    enqueue(id);
    const run = claim(id);
    if (!run.linkId) throw new Error('Expected a link');
    const linkId = run.linkId;
    repo.tightenCallerCap(id, cap({ level: 'plan' }));
    expect(repo.activeOrLatestRun(linkId)?.id).toBe(run.id);
    repo.settleRun({ runId: run.id, state: 'completed' });

    // Simulate an older writer claiming a follow-up with a direct policy.
    const queued = enqueue(id);
    const result = raw
      .prepare(SQL_CLAIM_RUN)
      .run(linkId, 1, 'Bot', JSON.stringify(CONFIG), 1, 1, time, queued.id);
    expect(result.changes).toBe(1);
    expect(() => repo.activeOrLatestRun(linkId)).toThrow(failure('invalid'));
  });

  it('records usage and result without losing absent fields', () => {
    const id = delegate('spawn-1').conversation.id;
    const run = enqueue(id);
    expect(run).toMatchObject({
      inputTokens: null,
      outputTokens: null,
      costUsd: null,
      costSource: null,
      runtimeHandle: null,
      resultText: null,
      transcriptRef: null,
    });

    repo.recordRunUsage(run.id, {
      inputTokens: 120,
      outputTokens: 30,
      costUsd: 0.0125,
      costSource: 'reported',
    });
    repo.recordRunResult(run.id, {
      resultText: 'Done',
      transcriptRef: 'log-1',
    });
    repo.recordRunUsage(run.id, { outputTokens: 45, costUsd: undefined });
    repo.recordRunResult(run.id, { resultText: 'Done again' });

    expect(repo.findRun(id, run.id)).toMatchObject({
      state: 'queued',
      inputTokens: 120,
      outputTokens: 45,
      costUsd: 0.0125,
      costSource: 'reported',
      resultText: 'Done again',
      transcriptRef: 'log-1',
    });
    expect(
      repo.recordRunUsage(run.id, { costUsd: null, costSource: null }),
    ).toMatchObject({ inputTokens: 120, costUsd: null, costSource: null });

    expect(() => repo.recordRunUsage(run.id, { inputTokens: -1 })).toThrow(
      failure('invalid'),
    );
    expect(() => repo.recordRunUsage(randomUUID(), {})).toThrow(
      failure('not-found'),
    );
  });

  it('counts only unfinished runs of delegations, by bot and by caller', () => {
    const other = { ...makeBot(), name: 'Other' };
    botRepo.save(other, null);
    const direct = repo.openConversation({
      botId: bot.id,
      workspaceRoot: ROOT,
    });
    enqueue(direct.conversation.id);
    expect(repo.countDelegationRuns({})).toBe(0);

    const first = delegate('spawn-1').conversation.id;
    const second = delegate('spawn-2', {
      callerCap: cap({ callerSessionId: 'caller-2' }),
    }).conversation.id;
    const third = delegate('spawn-3', { botId: other.id }).conversation.id;
    enqueue(first);
    enqueue(first);
    enqueue(second);
    enqueue(third);
    // One starting, one running, two queued.
    const starting = claim(first);
    repo.markRunning(claim(second).id);

    expect(repo.countDelegationRuns({})).toBe(4);
    expect(repo.countDelegationRuns({ botId: bot.id })).toBe(3);
    expect(repo.countDelegationRuns({ callerSessionId: 'caller-1' })).toBe(3);
    expect(
      repo.countDelegationRuns({ botId: bot.id, callerSessionId: 'caller-1' }),
    ).toBe(2);
    expect(repo.countDelegationRuns({ callerSessionId: 'caller-9' })).toBe(0);

    repo.settleRun({ runId: starting.id, state: 'stopped' });
    expect(repo.countDelegationRuns({})).toBe(3);
  });

  it('runs the queue of a delegation by conversation id beside a busy direct one', () => {
    const direct = repo.openConversationWithLink({
      botId: bot.id,
      workspaceRoot: ROOT,
      tabId: 'tab-direct',
    });
    enqueue(direct.conversation.id);
    const directRun = claim(direct.conversation.id);

    const id = delegate('spawn-1').conversation.id;
    const run = enqueue(id);
    const queued = enqueue(id);
    time = 2000;
    expect(claim(id).id).toBe(run.id);

    expect(repo.listUnsettledRuns().map((entry) => entry.id)).toEqual([
      directRun.id,
      run.id,
    ]);
    expect(repo.cancelQueued(id).map((entry) => entry.id)).toEqual([queued.id]);
    repo.bindSession('tab-spawn-1', 'sdk-lane');
    expect(repo.findLinkBySession('sdk-lane')?.conversationId).toBe(id);
    expect(
      repo.settleRun({ runId: run.id, state: 'completed' }).run.state,
    ).toBe('completed');
  });

  it('lists only delegations with queued runs and no active run', () => {
    const direct = repo.openConversation({
      botId: bot.id,
      workspaceRoot: ROOT,
    }).conversation.id;
    enqueue(direct);
    delegate('spawn-empty');
    const busy = delegate('spawn-busy').conversation.id;
    enqueue(busy);
    enqueue(busy);
    const active = claim(busy);
    const orphan = delegate('spawn-orphan').conversation.id;
    enqueue(orphan);
    enqueue(orphan);

    expect(repo.listOrphanedDelegationQueues()).toEqual([orphan]);
    repo.markRunning(active.id);
    expect(repo.listOrphanedDelegationQueues()).toEqual([orphan]);

    repo.settleRun({ runId: active.id, state: 'interrupted' });
    expect(new Set(repo.listOrphanedDelegationQueues())).toEqual(
      new Set([busy, orphan]),
    );
    repo.cancelQueued(orphan);
    expect(repo.listOrphanedDelegationQueues()).toEqual([busy]);
  });

  it('never rolls a delegation conversation over', () => {
    const id = delegate('spawn-1').conversation.id;
    const owner = { pid: 1, startedAt: 1 };
    expect(() => repo.beginRollover(id, 'token', owner)).toThrow(
      failure('invalid'),
    );
    enqueue(id);
    claim(id);
    expect(() => repo.beginRollover(id, 'token', owner)).toThrow(
      failure('invalid'),
    );
    expect(repo.listActiveRollovers()).toEqual([]);
  });

  it('purges the delegation conversations of the bot and keeps those of others', () => {
    const other = { ...makeBot(), name: 'Other' };
    botRepo.save(other, null);
    repo.openConversation({ botId: bot.id, workspaceRoot: ROOT });
    const id = delegate('spawn-1').conversation.id;
    delegate('spawn-2');
    const kept = delegate('spawn-3', { botId: other.id }).conversation.id;
    enqueue(id);
    enqueue(kept);

    expect(repo.purgeInTransaction(bot.id)).toEqual({
      runsRemoved: 1,
      linksRemoved: 2,
      conversationsRemoved: 3,
    });
    expect(repo.findConversationBySpawnId('spawn-1')).toBeNull();
    expect(repo.findConversationById(kept)?.queued).toHaveLength(1);
  });
});
