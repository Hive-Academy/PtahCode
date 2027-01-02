import 'reflect-metadata';
import { BotDomainError } from '@ptah-extension/bots';
import type {
  BotConversationSnapshot,
  StoredBotConversation,
  StoredBotRun,
  StoredBotSessionLink,
} from '@ptah-extension/persistence-sqlite';
import {
  BOT_TRANSCRIPT_TEXT_MAX_LENGTH,
  type FlatStreamEventUnion,
} from '@ptah-extension/shared';
import { BotTranscriptReader } from './bot-transcript-reader';

const BOT_ID = 'b4a8bb4a-67e9-4b59-a943-4f5873c40d16';
const CONV_ID = '3e401c31-93f8-4f25-88c5-6721f56de7b1';
const LINK_1 = '11111111-1111-4111-8111-111111111111';
const LINK_2 = '22222222-2222-4222-8222-222222222222';
const RUN_1 = '01955b3c-8f8a-7f2a-9a3b-000000000001';
const RUN_2 = '01955b3c-8f8a-7f2a-9a3b-000000000002';
const RUN_3 = '01955b3c-8f8a-7f2a-9a3b-000000000003';
const WORKSPACE = '/workspace/project';

function makeLink(
  overrides: Partial<StoredBotSessionLink> = {},
): StoredBotSessionLink {
  return {
    id: LINK_1,
    conversationId: CONV_ID,
    ordinal: 1,
    tabId: 'tab-1',
    sessionId: 'sdk-session-1',
    state: 'active',
    predecessorId: null,
    successorId: null,
    handoffSummary: null,
    runtimeKey: null,
    runtimeSessionId: null,
    failure: null,
    createdAt: 1000,
    endedAt: null,
    ...overrides,
  };
}

function makeRun(overrides: Partial<StoredBotRun> = {}): StoredBotRun {
  return {
    id: RUN_1,
    conversationId: CONV_ID,
    linkId: LINK_1,
    botId: BOT_ID,
    clientMessageId: RUN_1,
    trigger: 'manual',
    hostPid: 123,
    hostStartedAt: 1000,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    costSource: null,
    runtimeHandle: null,
    resultText: null,
    transcriptRef: null,
    sequence: 1,
    kind: 'message',
    source: 'ui',
    state: 'completed',
    prompt: 'First prompt',
    botName: 'Helper',
    revision: 1,
    config: null,
    steersRunId: null,
    sessionId: 'sdk-session-1',
    error: null,
    queuedAt: 1000,
    startedAt: 1001,
    endedAt: 1005,
    ...overrides,
  };
}

function makeSnapshot(): BotConversationSnapshot {
  const conversation: StoredBotConversation = {
    id: CONV_ID,
    botId: BOT_ID,
    workspaceRoot: WORKSPACE,
    kind: 'direct',
    spawnId: null,
    callerCap: null,
    runtimeKey: null,
    rolloverToken: null,
    rolloverStartedAt: null,
    rolloverOwnerPid: null,
    rolloverOwnerStartedAt: null,
    lastRolloverFailure: null,
    createdAt: 1000,
    updatedAt: 2000,
  };
  return {
    conversation,
    activeLink: makeLink({
      id: LINK_2,
      ordinal: 2,
      sessionId: 'sdk-session-2',
    }),
    candidateLink: null,
    activeRun: null,
    queued: [],
  };
}

function setup(
  options: {
    runs?: StoredBotRun[];
    links?: StoredBotSessionLink[];
    eventsBySession?: Record<string, FlatStreamEventUnion[]>;
    botExists?: boolean;
    snapshot?: BotConversationSnapshot | null;
    delegation?: BotConversationSnapshot;
    withHistoryRead?: boolean;
  } = {},
) {
  const runs = options.runs ?? [];
  const links = options.links ?? [];
  const eventsBySession = options.eventsBySession ?? {};

  const workspaceAuthorization = {
    authorize: jest.fn(async (root: string) => root),
  };
  const botRepository = {
    get: jest.fn((_id: string, scope: { kind: string }) =>
      options.botExists !== false && scope.kind === 'workspace'
        ? ({ raw: {}, definition: null, diagnostics: [] } as never)
        : null,
    ),
  };
  const runRepository = {
    findConversation: jest.fn(() =>
      options.snapshot === undefined ? makeSnapshot() : options.snapshot,
    ),
    findConversationById: jest.fn((id: string) =>
      options.delegation?.conversation.id === id ? options.delegation : null,
    ),
    listRuns: jest.fn(
      ({
        linkId,
        cursor,
        limit = 100,
      }: {
        conversationId: string;
        linkId?: string;
        cursor?: string;
        limit?: number;
      }) => {
        const desc = [...runs]
          .filter((r) => linkId === undefined || r.linkId === linkId)
          .sort((a, b) => b.sequence - a.sequence);
        const filtered =
          cursor === undefined
            ? desc
            : desc.filter((r) => r.sequence < Number(cursor));
        const slice = filtered.slice(0, limit);
        const hasMore = filtered.length > limit;
        return {
          runs: slice,
          links,
          nextCursor:
            hasMore && slice.length > 0
              ? String(slice[slice.length - 1].sequence)
              : null,
        };
      },
    ),
    findRun: jest.fn(
      (conversationId: string, runId: string) =>
        runs.find(
          (r) => r.conversationId === conversationId && r.id === runId,
        ) ?? null,
    ),
  };
  const readForResume = jest.fn(async (sessionId: string) => ({
    events: eventsBySession[sessionId] ?? [],
    stats: null,
    resolvedWorkspacePath: WORKSPACE,
  }));
  const logger = { warn: jest.fn() };

  const reader = new BotTranscriptReader({
    workspaceAuthorization,
    botRepository,
    runRepository,
    historyRead: options.withHistoryRead === false ? null : { readForResume },
    logger,
  });

  return {
    reader,
    workspaceAuthorization,
    botRepository,
    runRepository,
    readForResume,
    logger,
  };
}

describe('BotTranscriptReader', () => {
  it('reads user and assistant entries across current and superseded links without tool payloads', async () => {
    const link1 = makeLink({
      id: LINK_1,
      ordinal: 1,
      sessionId: 'sdk-session-1',
      state: 'superseded',
    });
    const link2 = makeLink({
      id: LINK_2,
      ordinal: 2,
      sessionId: 'sdk-session-2',
      state: 'active',
      predecessorId: LINK_1,
    });
    const run1 = makeRun({
      id: RUN_1,
      sequence: 1,
      linkId: LINK_1,
      sessionId: 'sdk-session-1',
      prompt: 'Check repo',
    });
    const run2 = makeRun({
      id: RUN_2,
      sequence: 2,
      linkId: LINK_2,
      sessionId: 'sdk-session-2',
      prompt: 'Summarize changes',
    });

    const events1: FlatStreamEventUnion[] = [
      {
        eventType: 'message_start',
        id: 'e1',
        messageId: 'm1',
        role: 'user',
        timestamp: 1001.001,
      },
      {
        eventType: 'text_delta',
        id: 'e2',
        messageId: 'm1',
        blockIndex: 0,
        delta: 'Check repo',
        timestamp: 1001.002,
      },
      {
        eventType: 'message_start',
        id: 'e3',
        messageId: 'm2',
        role: 'assistant',
        timestamp: 1002.001,
      },
      {
        eventType: 'tool_start',
        id: 'e4',
        messageId: 'm2',
        toolCallId: 'tool-1',
        toolName: 'Read',
        toolInput: { filePath: '/secret' },
        isTaskTool: false,
        timestamp: 1002.002,
      },
      {
        eventType: 'tool_result',
        id: 'e5',
        messageId: 'm2',
        toolCallId: 'tool-1',
        output: 'raw file content',
        isError: false,
        timestamp: 1002.003,
      },
      {
        eventType: 'message_start',
        id: 'e6',
        messageId: 'sub-1',
        role: 'assistant',
        parentToolUseId: 'tool-1',
        timestamp: 1002.004,
      },
      {
        eventType: 'text_delta',
        id: 'e7',
        messageId: 'sub-1',
        parentToolUseId: 'tool-1',
        blockIndex: 0,
        delta: 'Subagent hidden text',
        timestamp: 1002.005,
      },
      {
        eventType: 'text_delta',
        id: 'e8',
        messageId: 'm2',
        blockIndex: 0,
        delta: 'Repo looks clean.',
        timestamp: 1002.006,
      },
    ];
    const events2: FlatStreamEventUnion[] = [
      {
        eventType: 'message_start',
        id: 'e9',
        messageId: 'm3',
        role: 'user',
        timestamp: 2001,
      },
      {
        eventType: 'text_delta',
        id: 'e10',
        messageId: 'm3',
        blockIndex: 0,
        delta: 'Summarize changes',
        timestamp: 2002,
      },
      {
        eventType: 'message_start',
        id: 'e11',
        messageId: 'm4',
        role: 'assistant',
        timestamp: 2003,
      },
      {
        eventType: 'text_delta',
        id: 'e12',
        messageId: 'm4',
        blockIndex: 0,
        delta: 'Here is the summary.',
        timestamp: 2004,
      },
    ];

    const { reader, readForResume } = setup({
      runs: [run1, run2],
      links: [link1, link2],
      eventsBySession: {
        'sdk-session-1': events1,
        'sdk-session-2': events2,
      },
    });

    const result = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });

    expect(readForResume).toHaveBeenCalledTimes(2);
    expect(readForResume).toHaveBeenCalledWith('sdk-session-1', {
      includeCompactedEvents: true,
    });
    expect(readForResume).toHaveBeenCalledWith('sdk-session-2', {
      includeCompactedEvents: true,
    });
    expect(result).toEqual({
      entries: [
        {
          runId: RUN_1,
          role: 'user',
          text: 'Check repo',
          timestamp: 1001,
        },
        {
          runId: RUN_1,
          role: 'assistant',
          text: 'Repo looks clean.',
          timestamp: 1002,
        },
        {
          runId: RUN_2,
          role: 'user',
          text: 'Summarize changes',
          timestamp: 2001,
        },
        {
          runId: RUN_2,
          role: 'assistant',
          text: 'Here is the summary.',
          timestamp: 2003,
        },
      ],
      nextCursor: null,
    });
  });

  it('caps overly long assistant text and aligns around early-failed runs', async () => {
    const link1 = makeLink({ id: LINK_1, sessionId: 'sdk-session-1' });
    const failedRun = makeRun({
      id: RUN_1,
      sequence: 1,
      state: 'failed',
      prompt: 'Hello',
      error: 'PROVIDER_SESSION_LIMIT',
    });
    const okRun = makeRun({
      id: RUN_2,
      sequence: 2,
      state: 'completed',
      prompt: 'Hello',
    });
    const longReply = 'a'.repeat(BOT_TRANSCRIPT_TEXT_MAX_LENGTH + 50);

    const { reader } = setup({
      runs: [failedRun, okRun],
      links: [link1],
      eventsBySession: {
        'sdk-session-1': [
          {
            eventType: 'message_start',
            id: '1',
            messageId: 'u1',
            role: 'user',
            timestamp: 3000,
          },
          {
            eventType: 'text_delta',
            id: '2',
            messageId: 'u1',
            blockIndex: 0,
            delta: 'Hello',
            timestamp: 3001,
          },
          {
            eventType: 'message_start',
            id: '3',
            messageId: 'a1',
            role: 'assistant',
            timestamp: 3002,
          },
          {
            eventType: 'text_delta',
            id: '4',
            messageId: 'a1',
            blockIndex: 0,
            delta: longReply,
            timestamp: 3003,
          },
        ],
      },
    });

    const result = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });
    expect(result.entries).toHaveLength(2);
    expect(result.entries[0].runId).toBe(RUN_2);
    expect(result.entries[1]).toEqual({
      runId: RUN_2,
      role: 'assistant',
      text: 'a'.repeat(BOT_TRANSCRIPT_TEXT_MAX_LENGTH),
      timestamp: 3002,
      truncated: true,
    });
  });

  it('supports runId, linkId, cursor/limit paging, and skips unreadable sessions safely', async () => {
    const link1 = makeLink({ id: LINK_1, sessionId: 'sdk-session-1' });
    const link2 = makeLink({ id: LINK_2, sessionId: 'sdk-session-2' });
    const run1 = makeRun({
      id: RUN_1,
      sequence: 1,
      linkId: LINK_1,
      sessionId: 'sdk-session-1',
      prompt: 'One',
    });
    const run2 = makeRun({
      id: RUN_2,
      sequence: 2,
      linkId: LINK_1,
      sessionId: 'sdk-session-1',
      prompt: 'Two',
    });
    const run3 = makeRun({
      id: RUN_3,
      sequence: 3,
      linkId: LINK_2,
      sessionId: 'sdk-session-2',
      prompt: 'Three',
    });

    const { reader, readForResume, logger } = setup({
      runs: [run1, run2, run3],
      links: [link1, link2],
      eventsBySession: {
        'sdk-session-1': [
          {
            eventType: 'message_start',
            id: '1',
            messageId: 'u1',
            role: 'user',
            timestamp: 10,
          },
          {
            eventType: 'text_delta',
            id: '2',
            messageId: 'u1',
            blockIndex: 0,
            delta: 'One',
            timestamp: 11,
          },
          {
            eventType: 'message_start',
            id: '3',
            messageId: 'a1',
            role: 'assistant',
            timestamp: 12,
          },
          {
            eventType: 'text_delta',
            id: '4',
            messageId: 'a1',
            blockIndex: 0,
            delta: 'Reply 1',
            timestamp: 13,
          },
          {
            eventType: 'message_start',
            id: '5',
            messageId: 'u2',
            role: 'user',
            timestamp: 20,
          },
          {
            eventType: 'text_delta',
            id: '6',
            messageId: 'u2',
            blockIndex: 0,
            delta: 'Two',
            timestamp: 21,
          },
          {
            eventType: 'message_start',
            id: '7',
            messageId: 'a2',
            role: 'assistant',
            timestamp: 22,
          },
          {
            eventType: 'text_delta',
            id: '8',
            messageId: 'a2',
            blockIndex: 0,
            delta: 'Reply 2',
            timestamp: 23,
          },
        ],
      },
    });
    readForResume.mockImplementation(async (sessionId: string) => {
      if (sessionId === 'sdk-session-2') {
        throw new Error('history file missing');
      }
      return {
        events: [
          {
            eventType: 'message_start',
            id: '1',
            messageId: 'u1',
            role: 'user',
            timestamp: 10,
          },
          {
            eventType: 'text_delta',
            id: '2',
            messageId: 'u1',
            blockIndex: 0,
            delta: 'One',
            timestamp: 11,
          },
          {
            eventType: 'message_start',
            id: '3',
            messageId: 'a1',
            role: 'assistant',
            timestamp: 12,
          },
          {
            eventType: 'text_delta',
            id: '4',
            messageId: 'a1',
            blockIndex: 0,
            delta: 'Reply 1',
            timestamp: 13,
          },
          {
            eventType: 'message_start',
            id: '5',
            messageId: 'u2',
            role: 'user',
            timestamp: 20,
          },
          {
            eventType: 'text_delta',
            id: '6',
            messageId: 'u2',
            blockIndex: 0,
            delta: 'Two',
            timestamp: 21,
          },
          {
            eventType: 'message_start',
            id: '7',
            messageId: 'a2',
            role: 'assistant',
            timestamp: 22,
          },
          {
            eventType: 'text_delta',
            id: '8',
            messageId: 'a2',
            blockIndex: 0,
            delta: 'Reply 2',
            timestamp: 23,
          },
        ],
        stats: null,
        resolvedWorkspacePath: WORKSPACE,
      };
    });

    const page1 = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      limit: 2,
    });
    expect(page1.nextCursor).toBe('2');
    expect(page1.incomplete).toBe(true);
    expect(page1.entries.map((e) => `${e.runId}:${e.role}:${e.text}`)).toEqual([
      `${RUN_2}:user:Two`,
      `${RUN_2}:assistant:Reply 2`,
    ]);
    expect(logger.warn).toHaveBeenCalledTimes(1);

    const byRun = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      runId: RUN_1,
    });
    expect(byRun).toEqual({
      entries: [
        { runId: RUN_1, role: 'user', text: 'One', timestamp: 10 },
        { runId: RUN_1, role: 'assistant', text: 'Reply 1', timestamp: 12 },
      ],
      nextCursor: null,
    });
    expect(byRun.incomplete).toBeUndefined();

    // Foreign linkId never exposes other sessions
    const foreign = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      linkId: '99999999-9999-4999-8999-999999999999',
    });
    expect(foreign).toEqual({ entries: [], nextCursor: null });
  });

  it('marks the transcript incomplete when the history service is missing for linked sessions', async () => {
    const { reader, logger } = setup({
      runs: [makeRun()],
      withHistoryRead: false,
    });

    const result = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });

    expect(result.entries).toEqual([]);
    expect(result.incomplete).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('History service unavailable'),
      expect.objectContaining({ botId: BOT_ID, sessionCount: 1 }),
    );
  });

  it('keeps a transcript complete without a history service when no run has a linked session', async () => {
    const { reader, logger } = setup({
      runs: [makeRun({ startedAt: null, state: 'queued' })],
      withHistoryRead: false,
    });

    const result = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });

    expect(result.incomplete).toBeUndefined();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('marks the transcript incomplete when the link scan reaches its page cap', async () => {
    const { reader, runRepository } = setup({ runs: [makeRun()] });
    let linkPages = 0;
    runRepository.listRuns.mockImplementation(({ linkId }) => {
      if (linkId === undefined) {
        return { runs: [makeRun()], links: [makeLink()], nextCursor: null };
      }
      // Every page reports one more page: the scan can only stop at its cap.
      linkPages += 1;
      return {
        runs: [
          makeRun({
            id: RUN_2,
            sequence: 0,
            startedAt: null,
            sessionId: null,
          }),
        ],
        links: [makeLink()],
        nextCursor: String(linkPages),
      };
    });

    const result = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });

    expect(linkPages).toBe(1000);
    expect(result.incomplete).toBe(true);
  });

  it('throws BOT_NOT_FOUND when bot is absent and never reads arbitrary sessions', async () => {
    const { reader, readForResume } = setup({ botExists: false });
    await expect(
      reader.readTranscript({ botId: BOT_ID, workspaceRoot: WORKSPACE }),
    ).rejects.toMatchObject({
      code: 'BOT_NOT_FOUND',
    } satisfies Partial<BotDomainError>);
    expect(readForResume).not.toHaveBeenCalled();
  });

  it('aligns steered turns 1, 3, 2 by startedAt without omitting or swapping replies and keeps sequence paging', async () => {
    const link1 = makeLink({ id: LINK_1, sessionId: 'sdk-session-1' });
    const run1 = makeRun({
      id: RUN_1,
      sequence: 1,
      prompt: 'First',
      startedAt: 1000,
    });
    // Run 2 was queued before Run 3, but Run 3 steered ahead and started earlier.
    const run2 = makeRun({
      id: RUN_2,
      sequence: 2,
      prompt: 'Second',
      startedAt: 3000,
    });
    const run3 = makeRun({
      id: RUN_3,
      sequence: 3,
      prompt: 'Steer',
      steersRunId: RUN_1,
      startedAt: 2000,
    });

    // Claude history starts omit clientMessageId; turns are recorded in execution order 1, 3, 2.
    const events: FlatStreamEventUnion[] = [
      {
        eventType: 'message_start',
        id: 'e1',
        messageId: 'u1',
        role: 'user',
        timestamp: 1000,
      },
      {
        eventType: 'text_delta',
        id: 'e2',
        messageId: 'u1',
        blockIndex: 0,
        delta: 'First',
        timestamp: 1001,
      },
      {
        eventType: 'message_start',
        id: 'e3',
        messageId: 'a1',
        role: 'assistant',
        timestamp: 1002,
      },
      {
        eventType: 'text_delta',
        id: 'e4',
        messageId: 'a1',
        blockIndex: 0,
        delta: 'Reply 1',
        timestamp: 1003,
      },
      {
        eventType: 'message_start',
        id: 'e5',
        messageId: 'u3',
        role: 'user',
        timestamp: 2000,
      },
      {
        eventType: 'text_delta',
        id: 'e6',
        messageId: 'u3',
        blockIndex: 0,
        delta: 'Steer',
        timestamp: 2001,
      },
      {
        eventType: 'message_start',
        id: 'e7',
        messageId: 'a3',
        role: 'assistant',
        timestamp: 2002,
      },
      {
        eventType: 'text_delta',
        id: 'e8',
        messageId: 'a3',
        blockIndex: 0,
        delta: 'Reply 3',
        timestamp: 2003,
      },
      {
        eventType: 'message_start',
        id: 'e9',
        messageId: 'u2',
        role: 'user',
        timestamp: 3000,
      },
      {
        eventType: 'text_delta',
        id: 'e10',
        messageId: 'u2',
        blockIndex: 0,
        delta: 'Second',
        timestamp: 3001,
      },
      {
        eventType: 'message_start',
        id: 'e11',
        messageId: 'a2',
        role: 'assistant',
        timestamp: 3002,
      },
      {
        eventType: 'text_delta',
        id: 'e12',
        messageId: 'a2',
        blockIndex: 0,
        delta: 'Reply 2',
        timestamp: 3003,
      },
    ];

    const { reader } = setup({
      runs: [run1, run2, run3],
      links: [link1],
      eventsBySession: { 'sdk-session-1': events },
    });

    const full = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });
    expect(full.entries.map((e) => `${e.runId}:${e.role}:${e.text}`)).toEqual([
      `${RUN_1}:user:First`,
      `${RUN_1}:assistant:Reply 1`,
      `${RUN_2}:user:Second`,
      `${RUN_2}:assistant:Reply 2`,
      `${RUN_3}:user:Steer`,
      `${RUN_3}:assistant:Reply 3`,
    ]);

    // Paging stays in sequence order
    const page1 = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      limit: 2,
    });
    expect(page1.nextCursor).toBe('2');
    expect(page1.entries.map((e) => `${e.runId}:${e.role}:${e.text}`)).toEqual([
      `${RUN_2}:user:Second`,
      `${RUN_2}:assistant:Reply 2`,
      `${RUN_3}:user:Steer`,
      `${RUN_3}:assistant:Reply 3`,
    ]);

    const page2 = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      cursor: page1.nextCursor ?? undefined,
      limit: 2,
    });
    expect(page2.nextCursor).toBeNull();
    expect(page2.entries.map((e) => `${e.runId}:${e.role}:${e.text}`)).toEqual([
      `${RUN_1}:user:First`,
      `${RUN_1}:assistant:Reply 1`,
    ]);
  });

  it('reaches older runs beyond 2000 runs via cursor, runId, and linkId filters', async () => {
    const link1 = makeLink({
      id: LINK_1,
      ordinal: 1,
      sessionId: 'sdk-session-1',
      state: 'superseded',
    });
    const link2 = makeLink({
      id: LINK_2,
      ordinal: 2,
      sessionId: 'sdk-session-2',
      state: 'active',
      predecessorId: LINK_1,
    });

    const runs: StoredBotRun[] = [];
    const events1: FlatStreamEventUnion[] = [];
    for (let seq = 1; seq <= 2005; seq++) {
      const isOldLink = seq <= 3;
      const runId =
        seq === 1
          ? RUN_1
          : `01955b3c-8f8a-7f2a-9a3b-${String(seq).padStart(12, '0')}`;
      const prompt = `Prompt ${seq}`;
      runs.push(
        makeRun({
          id: runId,
          sequence: seq,
          linkId: isOldLink ? LINK_1 : LINK_2,
          sessionId: isOldLink ? 'sdk-session-1' : 'sdk-session-2',
          prompt,
          startedAt: seq * 10,
          endedAt: seq * 10 + 5,
        }),
      );
      if (isOldLink) {
        events1.push(
          {
            eventType: 'message_start',
            id: `eu-${seq}`,
            messageId: `u-${seq}`,
            role: 'user',
            timestamp: seq * 10,
          },
          {
            eventType: 'text_delta',
            id: `eu-d-${seq}`,
            messageId: `u-${seq}`,
            blockIndex: 0,
            delta: prompt,
            timestamp: seq * 10 + 1,
          },
          {
            eventType: 'message_start',
            id: `ea-${seq}`,
            messageId: `a-${seq}`,
            role: 'assistant',
            timestamp: seq * 10 + 2,
          },
          {
            eventType: 'text_delta',
            id: `ea-d-${seq}`,
            messageId: `a-${seq}`,
            blockIndex: 0,
            delta: `Reply ${seq}`,
            timestamp: seq * 10 + 3,
          },
        );
      }
    }

    const { reader } = setup({
      runs,
      links: [link1, link2],
      eventsBySession: {
        'sdk-session-1': events1,
        'sdk-session-2': [],
      },
    });

    const byCursor = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      cursor: '2',
      limit: 10,
    });
    expect(byCursor).toEqual({
      entries: [
        { runId: RUN_1, role: 'user', text: 'Prompt 1', timestamp: 10 },
        { runId: RUN_1, role: 'assistant', text: 'Reply 1', timestamp: 12 },
      ],
      nextCursor: null,
    });

    const byRunId = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      runId: RUN_1,
    });
    expect(byRunId).toEqual({
      entries: [
        { runId: RUN_1, role: 'user', text: 'Prompt 1', timestamp: 10 },
        { runId: RUN_1, role: 'assistant', text: 'Reply 1', timestamp: 12 },
      ],
      nextCursor: null,
    });

    const byLinkId = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      linkId: LINK_1,
      limit: 2,
    });
    expect(byLinkId.nextCursor).toBe('2');
    expect(
      byLinkId.entries.map((e) => `${e.runId}:${e.role}:${e.text}`),
    ).toEqual([
      '01955b3c-8f8a-7f2a-9a3b-000000000002:user:Prompt 2',
      '01955b3c-8f8a-7f2a-9a3b-000000000002:assistant:Reply 2',
      '01955b3c-8f8a-7f2a-9a3b-000000000003:user:Prompt 3',
      '01955b3c-8f8a-7f2a-9a3b-000000000003:assistant:Reply 3',
    ]);
  });

  it('keeps exact clientMessageId priority and avoids swapping repeated-prompt replies for turns 1, 3, 2', async () => {
    const link1 = makeLink({ id: LINK_1, sessionId: 'sdk-session-1' });
    const run1 = makeRun({
      id: RUN_1,
      sequence: 1,
      prompt: 'Same',
      startedAt: 1000,
    });
    const run2 = makeRun({
      id: RUN_2,
      sequence: 2,
      prompt: 'Same',
      startedAt: 3000,
    });
    const run3 = makeRun({
      id: RUN_3,
      sequence: 3,
      prompt: 'Same',
      steersRunId: RUN_1,
      startedAt: 2000,
    });

    const events: FlatStreamEventUnion[] = [
      {
        eventType: 'message_start',
        id: 'e1',
        messageId: 'u1',
        role: 'user',
        clientMessageId: RUN_1,
        timestamp: 1000,
      },
      {
        eventType: 'text_delta',
        id: 'e2',
        messageId: 'u1',
        blockIndex: 0,
        delta: 'Same',
        timestamp: 1001,
      },
      {
        eventType: 'message_start',
        id: 'e3',
        messageId: 'a1',
        role: 'assistant',
        timestamp: 1002,
      },
      {
        eventType: 'text_delta',
        id: 'e4',
        messageId: 'a1',
        blockIndex: 0,
        delta: 'Reply 1',
        timestamp: 1003,
      },
      {
        eventType: 'message_start',
        id: 'e5',
        messageId: 'u3',
        role: 'user',
        timestamp: 2000,
      },
      {
        eventType: 'text_delta',
        id: 'e6',
        messageId: 'u3',
        blockIndex: 0,
        delta: 'Same',
        timestamp: 2001,
      },
      {
        eventType: 'message_start',
        id: 'e7',
        messageId: 'a3',
        role: 'assistant',
        timestamp: 2002,
      },
      {
        eventType: 'text_delta',
        id: 'e8',
        messageId: 'a3',
        blockIndex: 0,
        delta: 'Reply 3',
        timestamp: 2003,
      },
      {
        eventType: 'message_start',
        id: 'e9',
        messageId: 'u2',
        role: 'user',
        timestamp: 3000,
      },
      {
        eventType: 'text_delta',
        id: 'e10',
        messageId: 'u2',
        blockIndex: 0,
        delta: 'Same',
        timestamp: 3001,
      },
      {
        eventType: 'message_start',
        id: 'e11',
        messageId: 'a2',
        role: 'assistant',
        timestamp: 3002,
      },
      {
        eventType: 'text_delta',
        id: 'e12',
        messageId: 'a2',
        blockIndex: 0,
        delta: 'Reply 2',
        timestamp: 3003,
      },
    ];

    const { reader } = setup({
      runs: [run1, run2, run3],
      links: [link1],
      eventsBySession: { 'sdk-session-1': events },
    });

    const result = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });
    expect(result.entries.map((e) => `${e.runId}:${e.role}:${e.text}`)).toEqual(
      [
        `${RUN_1}:user:Same`,
        `${RUN_1}:assistant:Reply 1`,
        `${RUN_2}:user:Same`,
        `${RUN_2}:assistant:Reply 2`,
        `${RUN_3}:user:Same`,
        `${RUN_3}:assistant:Reply 3`,
      ],
    );
  });

  it('Major 5: excludes undelivered stopped runs (startedAt null) from fallback matching while keeping interrupted turns that reached history', async () => {
    const link1 = makeLink({ id: LINK_1, sessionId: 'sdk-session-1' });
    const undeliveredStop = makeRun({
      id: RUN_1,
      sequence: 1,
      linkId: LINK_1,
      sessionId: 'sdk-session-1',
      state: 'stopped',
      prompt: 'Retry me',
      startedAt: null,
      endedAt: 1005,
    });
    const interruptedDelivered = makeRun({
      id: RUN_2,
      sequence: 2,
      linkId: LINK_1,
      sessionId: 'sdk-session-1',
      state: 'interrupted',
      prompt: 'Interrupted turn',
      startedAt: 2000,
      endedAt: 2005,
    });
    const retriedSuccess = makeRun({
      id: RUN_3,
      sequence: 3,
      linkId: LINK_1,
      sessionId: 'sdk-session-1',
      state: 'completed',
      prompt: 'Retry me',
      startedAt: 3000,
      endedAt: 3010,
    });

    // History has no clientMessageId replay markers; only the interrupted turn and the retry's sole answer exist.
    const events: FlatStreamEventUnion[] = [
      {
        eventType: 'message_start',
        id: 'e1',
        messageId: 'u-int',
        role: 'user',
        timestamp: 2000,
      },
      {
        eventType: 'text_delta',
        id: 'e2',
        messageId: 'u-int',
        blockIndex: 0,
        delta: 'Interrupted turn',
        timestamp: 2001,
      },
      {
        eventType: 'message_start',
        id: 'e3',
        messageId: 'a-int',
        role: 'assistant',
        timestamp: 2002,
      },
      {
        eventType: 'text_delta',
        id: 'e4',
        messageId: 'a-int',
        blockIndex: 0,
        delta: 'Partial before interrupt',
        timestamp: 2003,
      },
      {
        eventType: 'message_start',
        id: 'e5',
        messageId: 'u-retry',
        role: 'user',
        timestamp: 3000,
      },
      {
        eventType: 'text_delta',
        id: 'e6',
        messageId: 'u-retry',
        blockIndex: 0,
        delta: 'Retry me',
        timestamp: 3001,
      },
      {
        eventType: 'message_start',
        id: 'e7',
        messageId: 'a-retry',
        role: 'assistant',
        timestamp: 3002,
      },
      {
        eventType: 'text_delta',
        id: 'e8',
        messageId: 'a-retry',
        blockIndex: 0,
        delta: 'Sole answer',
        timestamp: 3003,
      },
    ];

    const { reader } = setup({
      runs: [undeliveredStop, interruptedDelivered, retriedSuccess],
      links: [link1],
      eventsBySession: { 'sdk-session-1': events },
    });

    const result = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });
    expect(result.entries.map((e) => `${e.runId}:${e.role}:${e.text}`)).toEqual(
      [
        `${RUN_2}:user:Interrupted turn`,
        `${RUN_2}:assistant:Partial before interrupt`,
        `${RUN_3}:user:Retry me`,
        `${RUN_3}:assistant:Sole answer`,
      ],
    );
  });

  function buildMultiAssistantConversation(
    runCount: number,
    assistantCountPerRun: number,
  ): {
    runs: StoredBotRun[];
    links: StoredBotSessionLink[];
    eventsBySession: Record<string, FlatStreamEventUnion[]>;
  } {
    const link1 = makeLink({ id: LINK_1, sessionId: 'sdk-session-1' });
    const runs: StoredBotRun[] = [];
    const events: FlatStreamEventUnion[] = [];

    for (let seq = 1; seq <= runCount; seq++) {
      const runId = `01955b3c-8f8a-7f2a-9a3b-${String(seq).padStart(12, '0')}`;
      const prompt = `Prompt ${seq}`;
      const baseTs = seq * 1000;
      runs.push(
        makeRun({
          id: runId,
          sequence: seq,
          linkId: LINK_1,
          sessionId: 'sdk-session-1',
          prompt,
          startedAt: baseTs,
          endedAt: baseTs + 900,
        }),
      );
      events.push(
        {
          eventType: 'message_start',
          id: `eu-${seq}`,
          messageId: `u-${seq}`,
          role: 'user',
          clientMessageId: runId,
          timestamp: baseTs,
        },
        {
          eventType: 'text_delta',
          id: `eu-d-${seq}`,
          messageId: `u-${seq}`,
          blockIndex: 0,
          delta: prompt,
          timestamp: baseTs + 1,
        },
      );
      for (let msgIdx = 1; msgIdx <= assistantCountPerRun; msgIdx++) {
        const msgId = `a-${seq}-${msgIdx}`;
        const ts = baseTs + msgIdx * 10;
        events.push(
          {
            eventType: 'message_start',
            id: `ea-${seq}-${msgIdx}`,
            messageId: msgId,
            role: 'assistant',
            timestamp: ts,
          },
          {
            eventType: 'text_delta',
            id: `ea-d-${seq}-${msgIdx}`,
            messageId: msgId,
            blockIndex: 0,
            delta: `Reply ${seq}.${msgIdx}`,
            timestamp: ts + 1,
          },
        );
      }
    }

    return {
      runs,
      links: [link1],
      eventsBySession: { 'sdk-session-1': events },
    };
  }

  it('pages at a run boundary across 25 runs with 9 assistant messages without dropping older runs', async () => {
    const { runs, links, eventsBySession } = buildMultiAssistantConversation(
      25,
      9,
    );
    const { reader } = setup({ runs, links, eventsBySession });

    const page1 = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });
    expect(page1.entries.length).toBeLessThanOrEqual(200);
    expect(page1.entries).toHaveLength(200);
    expect(page1.incomplete).toBeUndefined();
    expect(page1.nextCursor).toBe('6');

    const page2 = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.entries.length).toBeLessThanOrEqual(200);
    expect(page2.entries).toHaveLength(50);
    expect(page2.incomplete).toBeUndefined();
    expect(page2.nextCursor).toBeNull();

    const combined = [...page2.entries, ...page1.entries];
    expect(combined).toHaveLength(250);
    const expectedLabels: string[] = [];
    for (let seq = 1; seq <= 25; seq++) {
      const runId = `01955b3c-8f8a-7f2a-9a3b-${String(seq).padStart(12, '0')}`;
      expectedLabels.push(`${runId}:user:Prompt ${seq}`);
      for (let msgIdx = 1; msgIdx <= 9; msgIdx++) {
        expectedLabels.push(`${runId}:assistant:Reply ${seq}.${msgIdx}`);
      }
    }
    expect(combined.map((e) => `${e.runId}:${e.role}:${e.text}`)).toEqual(
      expectedLabels,
    );
  });

  it('cuts cleanly at a run boundary when entries per run do not divide MAX_TRANSCRIPT_ENTRIES evenly', async () => {
    const { runs, links, eventsBySession } = buildMultiAssistantConversation(
      25,
      8,
    );
    const { reader } = setup({ runs, links, eventsBySession });

    const page1 = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });
    // 22 whole runs * 9 entries = 198 <= 200; adding run 3 would make 207 > 200.
    expect(page1.entries).toHaveLength(198);
    expect(page1.nextCursor).toBe('4');
    expect(page1.incomplete).toBeUndefined();

    const page2 = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.entries).toHaveLength(27);
    expect(page2.nextCursor).toBeNull();
    expect(page2.incomplete).toBeUndefined();

    const combined = [...page2.entries, ...page1.entries];
    expect(combined).toHaveLength(225);
    expect(new Set(page1.entries.map((e) => e.runId)).size).toBe(22);
    expect(new Set(page2.entries.map((e) => e.runId)).size).toBe(3);
  });

  it('returns newest 200 entries with incomplete=true and advances cursor past a single run with 250 entries', async () => {
    const link1 = makeLink({ id: LINK_1, sessionId: 'sdk-session-1' });
    const olderRun = makeRun({
      id: RUN_1,
      sequence: 1,
      linkId: LINK_1,
      sessionId: 'sdk-session-1',
      prompt: 'Older prompt',
      startedAt: 1000,
      endedAt: 1005,
    });
    const oversizedRun = makeRun({
      id: RUN_2,
      sequence: 2,
      linkId: LINK_1,
      sessionId: 'sdk-session-1',
      prompt: 'Oversized prompt',
      startedAt: 2000,
      endedAt: 2999,
    });

    const events: FlatStreamEventUnion[] = [
      {
        eventType: 'message_start',
        id: 'eu-1',
        messageId: 'u-1',
        role: 'user',
        clientMessageId: RUN_1,
        timestamp: 1000,
      },
      {
        eventType: 'text_delta',
        id: 'eu-1-d',
        messageId: 'u-1',
        blockIndex: 0,
        delta: 'Older prompt',
        timestamp: 1001,
      },
      {
        eventType: 'message_start',
        id: 'ea-1',
        messageId: 'a-1',
        role: 'assistant',
        timestamp: 1002,
      },
      {
        eventType: 'text_delta',
        id: 'ea-1-d',
        messageId: 'a-1',
        blockIndex: 0,
        delta: 'Older reply',
        timestamp: 1003,
      },
      {
        eventType: 'message_start',
        id: 'eu-2',
        messageId: 'u-2',
        role: 'user',
        clientMessageId: RUN_2,
        timestamp: 2000,
      },
      {
        eventType: 'text_delta',
        id: 'eu-2-d',
        messageId: 'u-2',
        blockIndex: 0,
        delta: 'Oversized prompt',
        timestamp: 2001,
      },
    ];
    for (let msgIdx = 1; msgIdx <= 249; msgIdx++) {
      const ts = 2000 + msgIdx * 2;
      events.push(
        {
          eventType: 'message_start',
          id: `ea-2-${msgIdx}`,
          messageId: `a-2-${msgIdx}`,
          role: 'assistant',
          timestamp: ts,
        },
        {
          eventType: 'text_delta',
          id: `ea-2-d-${msgIdx}`,
          messageId: `a-2-${msgIdx}`,
          blockIndex: 0,
          delta: `Reply ${msgIdx}`,
          timestamp: ts + 1,
        },
      );
    }

    const { reader } = setup({
      runs: [olderRun, oversizedRun],
      links: [link1],
      eventsBySession: { 'sdk-session-1': events },
    });

    const page1 = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });
    expect(page1.entries).toHaveLength(200);
    expect(page1.entries.every((e) => e.runId === RUN_2)).toBe(true);
    expect(page1.entries[0].text).toBe('Reply 50');
    expect(page1.entries[199].text).toBe('Reply 249');
    expect(page1.incomplete).toBe(true);
    expect(page1.nextCursor).toBe('2');

    const page2 = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2).toEqual({
      entries: [
        { runId: RUN_1, role: 'user', text: 'Older prompt', timestamp: 1000 },
        {
          runId: RUN_1,
          role: 'assistant',
          text: 'Older reply',
          timestamp: 1002,
        },
      ],
      nextCursor: null,
    });
    expect(page2.incomplete).toBeUndefined();

    const byRun = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      runId: RUN_2,
    });
    expect(byRun.entries).toHaveLength(200);
    expect(byRun.entries[0].text).toBe('Reply 50');
    expect(byRun.entries[199].text).toBe('Reply 249');
    expect(byRun.incomplete).toBe(true);
    expect(byRun.nextCursor).toBeNull();
  });

  it('keeps 20 runs with 9 assistant messages in a single page with nextCursor null', async () => {
    const { runs, links, eventsBySession } = buildMultiAssistantConversation(
      20,
      9,
    );
    const { reader } = setup({ runs, links, eventsBySession });

    const result = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });
    expect(result.entries).toHaveLength(200);
    expect(result.nextCursor).toBeNull();
    expect(result.incomplete).toBeUndefined();
    expect(result.entries[0].runId).toBe(
      '01955b3c-8f8a-7f2a-9a3b-000000000001',
    );
    expect(result.entries[199].runId).toBe(
      '01955b3c-8f8a-7f2a-9a3b-000000000020',
    );
  });

  describe('delegated conversations', () => {
    const CALLER = 'caller-tab';

    function delegationSnapshot(): BotConversationSnapshot {
      const snapshot = makeSnapshot();
      return {
        ...snapshot,
        conversation: {
          ...snapshot.conversation,
          kind: 'delegation',
          spawnId: 'spawn-1',
          callerCap: {
            callerSessionId: CALLER,
            level: 'ask',
            deny: [],
            attended: true,
          },
        },
      };
    }

    function delegationSetup() {
      return setup({
        // The direct lookup of the repository never returns a delegation.
        snapshot: null,
        delegation: delegationSnapshot(),
        ...buildMultiAssistantConversation(1, 1),
      });
    }

    it('is readable by id for its caller and never through the direct path', async () => {
      const { reader } = delegationSetup();

      const byId = await reader.readDelegationTranscript({
        conversationId: CONV_ID,
        callerSessionId: CALLER,
      });
      expect(byId.entries.map((entry) => entry.role)).toEqual([
        'user',
        'assistant',
      ]);

      await expect(
        reader.readTranscript({ botId: BOT_ID, workspaceRoot: WORKSPACE }),
      ).resolves.toEqual({ entries: [], nextCursor: null });
    });

    it('refuses another session, an unknown id and a direct conversation', async () => {
      const { reader } = delegationSetup();
      await expect(
        reader.readDelegationTranscript({
          conversationId: CONV_ID,
          callerSessionId: 'other-tab',
        }),
      ).rejects.toMatchObject({ code: 'BOT_SESSION_OWNED' });
      await expect(
        reader.readDelegationTranscript({
          conversationId: 'missing',
          callerSessionId: CALLER,
        }),
      ).rejects.toMatchObject({ code: 'BOT_NOT_FOUND' });

      const direct = setup({ delegation: makeSnapshot() });
      await expect(
        direct.reader.readDelegationTranscript({
          conversationId: CONV_ID,
          callerSessionId: CALLER,
        }),
      ).rejects.toMatchObject({ code: 'BOT_NOT_FOUND' });
    });
  });
});
