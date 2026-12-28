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
    listRuns: jest.fn(
      ({
        cursor,
        limit = 100,
      }: {
        conversationId: string;
        cursor?: string;
        limit?: number;
      }) => {
        const desc = [...runs].sort((a, b) => b.sequence - a.sequence);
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
    historyRead: { readForResume },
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

    // Foreign linkId never exposes other sessions
    const foreign = await reader.readTranscript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      linkId: '99999999-9999-4999-8999-999999999999',
    });
    expect(foreign).toEqual({ entries: [], nextCursor: null });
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
});
