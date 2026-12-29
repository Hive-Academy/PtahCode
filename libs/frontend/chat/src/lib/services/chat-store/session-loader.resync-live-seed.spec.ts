import { TestBed } from '@angular/core/testing';
import { provideSurfaceActiveTesting } from '@ptah-extension/core/testing';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import {
  ConfirmationDialogService,
  ConversationRegistry,
  MODEL_REFRESH_CONTROL,
  SessionLivenessRegistry,
  TabManagerService,
  TabSessionBinding,
  TabWorkspacePartitionService,
} from '@ptah-extension/chat-state';
import {
  AgentMonitorStore,
  BackgroundAgentStore,
  BatchedUpdateService,
  EventDeduplicationService,
  ExecutionTreeBuilderService,
  HistoryMessageBuilder,
  MessageFinalizationService,
  PermissionHandlerService,
  SessionManager,
  StreamingAccumulatorCore,
  StreamingHandlerService,
  SubagentExecutionStore,
  TurnStateApplier,
} from '@ptah-extension/chat-streaming';
import type { FlatStreamEventUnion } from '@ptah-extension/shared';
import { SessionId, TabId } from '@ptah-extension/shared';
import { HistoryPagingService } from './history-paging.service';
import { SessionHistoryReplayer } from './session-history-replayer.service';
import { SessionLivenessReconcilerService } from './session-liveness-reconciler.service';
import { SessionLoaderService } from './session-loader.service';
import { StreamViewportController } from '../stream-viewport-controller.service';
import { summarizeTodos } from '@ptah-extension/chat-ui';

describe('SessionLoaderService resync live seed (R-F4)', () => {
  const workspacePath = 'D:/repo';
  const historicalMessageId = '4b1f2d30-14c9-4d42-94c4-e0068200a100';
  const liveMessageId = 'S';
  const taskToolCallId = 'toolu_task_in_history';
  let rpcCall: jest.Mock;
  let loader: SessionLoaderService;
  let replayer: SessionHistoryReplayer;
  let streamingHandler: StreamingHandlerService;
  let tabManager: TabManagerService;
  let batchedUpdate: BatchedUpdateService;
  let treeBuilder: ExecutionTreeBuilderService;
  let subagentExecution: SubagentExecutionStore;
  let finishResume: ((reply: unknown) => void) | undefined;

  function event(
    sessionId: SessionId,
    id: string,
    eventType: FlatStreamEventUnion['eventType'],
    messageId: string,
    details: Record<string, unknown> = {},
  ): FlatStreamEventUnion {
    return {
      id,
      eventType,
      timestamp: Date.now(),
      sessionId,
      messageId,
      source: 'stream',
      ...details,
    } as FlatStreamEventUnion;
  }

  function generating(
    sessionId: SessionId,
    revision: number,
  ): FlatStreamEventUnion {
    return event(
      sessionId,
      `generating-${revision}`,
      'turn_state',
      `turn-state-${sessionId}`,
      {
        phase: 'generating',
        revision,
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: null,
      },
    );
  }

  function history(sessionId: SessionId): FlatStreamEventUnion[] {
    return [
      event(sessionId, 'history-start', 'message_start', historicalMessageId, {
        role: 'assistant',
      }),
      event(sessionId, 'history-text', 'text_delta', historicalMessageId, {
        blockIndex: 0,
        delta: 'persisted history',
      }),
      event(
        sessionId,
        'history-complete',
        'message_complete',
        historicalMessageId,
        { stopReason: 'end_turn' },
      ),
    ];
  }

  function tab(tabId: TabId) {
    return tabManager.tabs().find((candidate) => candidate.id === tabId)!;
  }

  function accumulatedText(tabId: TabId, messageId: string): string {
    return [
      ...(tab(tabId).streamingState?.textAccumulators ?? new Map()).entries(),
    ]
      .filter(([key]) => key.startsWith(`${messageId}-`))
      .map(([, value]) => value)
      .join('');
  }

  function deliverLive(
    streamEvent: FlatStreamEventUnion,
    tabId: TabId,
    sessionId: SessionId,
  ): boolean {
    const deliver = (): void => {
      streamingHandler.processStreamEvent(streamEvent, tabId, sessionId, {
        fanOut: false,
      });
    };
    const deferred = replayer.deferLiveEvent(
      streamEvent,
      tabId,
      sessionId,
      deliver,
    );
    if (!deferred) deliver();
    return deferred;
  }

  function seed(
    events: FlatStreamEventUnion[],
    tabId: TabId,
    sessionId: SessionId,
  ) {
    return {
      events,
      apply: (kept: readonly FlatStreamEventUnion[]): void => {
        for (const streamEvent of kept) {
          streamingHandler.processStreamEvent(streamEvent, tabId, sessionId, {
            fanOut: false,
          });
        }
      },
    };
  }

  async function waitForResume(): Promise<void> {
    for (
      let i = 0;
      i < 20 &&
      !rpcCall.mock.calls.some(([method]) => method === 'chat:resume');
      i++
    ) {
      await Promise.resolve();
    }
    expect(rpcCall).toHaveBeenCalledWith(
      'chat:resume',
      expect.anything(),
      expect.anything(),
    );
  }

  beforeEach(() => {
    localStorage.clear();
    const resumeReply = new Promise<unknown>((resolve) => {
      finishResume = resolve;
    });
    rpcCall = jest.fn((method: string) => {
      if (method === 'chat:resume') return resumeReply;
      if (method === 'session:status') {
        return Promise.resolve({
          success: true,
          data: {
            isActive: true,
            turnState: {
              phase: 'generating',
              revision: 12,
              backgroundTasks: [],
              sessionCrons: [],
              terminalReason: null,
            },
          },
        });
      }
      return Promise.resolve({ success: true, data: {} });
    });
    TestBed.configureTestingModule({
      providers: [
        provideSurfaceActiveTesting(),
        SessionLoaderService,
        SessionHistoryReplayer,
        SessionLivenessReconcilerService,
        HistoryPagingService,
        TabManagerService,
        TabWorkspacePartitionService,
        ConversationRegistry,
        TabSessionBinding,
        SessionLivenessRegistry,
        BatchedUpdateService,
        StreamingHandlerService,
        StreamingAccumulatorCore,
        EventDeduplicationService,
        MessageFinalizationService,
        HistoryMessageBuilder,
        ExecutionTreeBuilderService,
        TurnStateApplier,
        PermissionHandlerService,
        SessionManager,
        BackgroundAgentStore,
        AgentMonitorStore,
        { provide: ClaudeRpcService, useValue: { call: rpcCall } },
        {
          provide: VSCodeService,
          useValue: {
            isElectron: true,
            config: () => ({ workspaceRoot: workspacePath }),
          },
        },
        {
          provide: ConfirmationDialogService,
          useValue: {
            confirm: jest.fn().mockResolvedValue(true),
          },
        },
        {
          provide: MODEL_REFRESH_CONTROL,
          useValue: {
            refreshModels: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: StreamViewportController,
          useValue: {
            requestStreamResync: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    });
    loader = TestBed.inject(SessionLoaderService);
    replayer = TestBed.inject(SessionHistoryReplayer);
    streamingHandler = TestBed.inject(StreamingHandlerService);
    tabManager = TestBed.inject(TabManagerService);
    batchedUpdate = TestBed.inject(BatchedUpdateService);
    treeBuilder = TestBed.inject(ExecutionTreeBuilderService);
    subagentExecution = TestBed.inject(SubagentExecutionStore);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  function openStreamingTab(sessionId: SessionId): TabId {
    tabManager.switchWorkspace(workspacePath);
    const tabId = tabManager.openSessionTab(sessionId, 'Live session') as TabId;
    streamingHandler.processStreamEvent(
      event(sessionId, 'old-start', 'message_start', liveMessageId, {
        role: 'assistant',
      }),
      tabId,
      sessionId,
      { fanOut: false },
    );
    streamingHandler.processStreamEvent(
      event(sessionId, 'old-text', 'text_delta', liveMessageId, {
        blockIndex: 0,
        delta: 'old',
      }),
      tabId,
      sessionId,
      { fanOut: false },
    );
    batchedUpdate.flushSync();
    tabManager.markStreaming(tabId);
    expect(tab(tabId).status).toBe('streaming');
    return tabId;
  }

  it('R-F4 restores the seeded start and hidden text before a fenced live delta', async () => {
    const sessionId = SessionId.create();
    const tabId = openStreamingTab(sessionId);
    const pending = loader.switchSession(sessionId, {
      reason: 'resync',
      targetTabId: tabId,
      liveSeed: seed(
        [
          generating(sessionId, 11),
          event(sessionId, 'seed-start', 'message_start', liveMessageId, {
            role: 'assistant',
          }),
          event(sessionId, 'seed-hidden', 'text_delta', liveMessageId, {
            blockIndex: 0,
            delta: 'hidden',
          }),
        ],
        tabId,
        sessionId,
      ),
    });
    await waitForResume();
    expect(
      deliverLive(
        event(sessionId, 'live-delta', 'text_delta', liveMessageId, {
          blockIndex: 0,
          delta: 'live',
        }),
        tabId,
        sessionId,
      ),
    ).toBe(true);
    finishResume?.({ success: true, data: { events: history(sessionId) } });
    await expect(pending).resolves.toEqual({
      staleSnapshot: false,
      replayed: true,
    });
    batchedUpdate.flushSync();

    const target = tab(tabId);
    expect(target.streamingState?.eventsByMessage.get(liveMessageId)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'seed-start',
          eventType: 'message_start',
        }),
      ]),
    );
    expect(accumulatedText(tabId, liveMessageId)).toBe('hiddenlive');
    expect(target.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'history-start', role: 'assistant' }),
      ]),
    );
    expect(target.status).toBe('streaming');
    expect(target.lastTurnStateRevision).toBe(11);
    expect(rpcCall).not.toHaveBeenCalledWith(
      'session:status',
      expect.anything(),
    );
  });

  it('R-F4 status variant probes a missing seed turn state and restores streaming', async () => {
    const sessionId = SessionId.create();
    const tabId = openStreamingTab(sessionId);
    const pending = loader.switchSession(sessionId, {
      reason: 'resync',
      targetTabId: tabId,
      liveSeed: seed(
        [
          event(sessionId, 'seed-start', 'message_start', liveMessageId, {
            role: 'assistant',
          }),
          event(sessionId, 'seed-hidden', 'text_delta', liveMessageId, {
            blockIndex: 0,
            delta: 'hidden',
          }),
        ],
        tabId,
        sessionId,
      ),
    });
    await waitForResume();
    finishResume?.({ success: true, data: { events: history(sessionId) } });
    await expect(pending).resolves.toEqual({
      staleSnapshot: false,
      replayed: true,
    });
    for (let i = 0; i < 20 && tab(tabId).status !== 'streaming'; i++) {
      await Promise.resolve();
    }

    expect(rpcCall).toHaveBeenCalledWith('session:status', { sessionId });
    expect(tab(tabId).status).toBe('streaming');
    expect(tab(tabId).lastTurnStateRevision).toBe(12);
  });

  it('A-2 keeps the Task owner live through a seeded subagent continuation', async () => {
    const sessionId = SessionId.create();
    const tabId = openStreamingTab(sessionId);
    const taskHistory: FlatStreamEventUnion[] = [
      event(
        sessionId,
        'task-history-start',
        'message_start',
        historicalMessageId,
        { role: 'assistant' },
      ),
      event(sessionId, 'task-history-tool', 'tool_start', historicalMessageId, {
        toolCallId: taskToolCallId,
        toolName: 'Task',
        isTaskTool: true,
        agentType: 'researcher',
        agentDescription: 'Research topic',
      }),
      event(
        sessionId,
        'task-history-complete',
        'message_complete',
        historicalMessageId,
        { stopReason: 'end_turn' },
      ),
    ];
    const pending = loader.switchSession(sessionId, {
      reason: 'resync',
      targetTabId: tabId,
      liveSeed: seed(
        [
          generating(sessionId, 11),
          event(
            sessionId,
            'seed-agent-start',
            'agent_start',
            'subagent-message',
            {
              parentToolUseId: taskToolCallId,
              toolCallId: taskToolCallId,
              agentType: 'researcher',
              agentDescription: 'Research topic',
              agentId: 'agent-seeded',
            },
          ),
          event(
            sessionId,
            'seed-subagent-start',
            'message_start',
            'subagent-message',
            { role: 'assistant', parentToolUseId: taskToolCallId },
          ),
          event(
            sessionId,
            'seed-subagent-text',
            'text_delta',
            'subagent-message',
            { blockIndex: 0, delta: 'subagent live text' },
          ),
        ],
        tabId,
        sessionId,
      ),
    });
    await waitForResume();
    finishResume?.({ success: true, data: { events: taskHistory } });
    await expect(pending).resolves.toEqual({
      staleSnapshot: false,
      replayed: true,
    });
    deliverLive(
      event(
        sessionId,
        'later-subagent-text',
        'text_delta',
        'subagent-message',
        { blockIndex: 0, delta: ' and later' },
      ),
      tabId,
      sessionId,
    );
    batchedUpdate.flushSync();

    const target = tab(tabId);
    expect(
      target.messages.some((message) => message.id === 'task-history-start'),
    ).toBe(false);
    expect(target.streamingState?.messageEventIds).toContain(
      historicalMessageId,
    );
    expect(
      target.streamingState?.eventsByMessage
        .get('subagent-message')
        ?.map((entry) => entry.id),
    ).toEqual(['seed-agent-start']);
    expect(
      subagentExecution
        .entries()
        .get(taskToolCallId)
        ?.state?.eventsByMessage.get('subagent-message'),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'seed-subagent-start',
          parentToolUseId: taskToolCallId,
        }),
      ]),
    );
    const liveState = target.streamingState;
    if (!liveState)
      throw new Error('A-2: the Task owner has no live streaming state');
    const roots = treeBuilder.buildTree(liveState, `tab-${tabId}-assert`);
    expect(roots.map((root) => root.id)).toEqual(['task-history-start']);
    const taskNode = roots[0].children.find(
      (node) => node.toolCallId === taskToolCallId,
    );
    expect(taskNode).toBeDefined();
    const rendered = JSON.stringify(subagentExecution.treeFor(taskToolCallId));
    expect(rendered.match(/subagent live text/g)).toHaveLength(1);
    expect(rendered.match(/and later/g)).toHaveLength(1);
    expect(
      target.messages.filter((message) => message.id === roots[0].id),
    ).toHaveLength(0);
    TestBed.inject(MessageFinalizationService).finalizeCurrentMessage(tabId);
    const finalized = tab(tabId).messages;
    expect(
      finalized.filter((message) => message.id === 'task-history-start'),
    ).toHaveLength(1);
    expect(
      JSON.stringify(
        finalized.find((message) => message.id === 'task-history-start'),
      ),
    ).not.toContain('subagent live text');
    expect(
      JSON.stringify(subagentExecution.treeFor(taskToolCallId)).match(
        /subagent live text/g,
      ),
    ).toHaveLength(1);
  });

  it('resync renders a nested Task seed once beneath its materialized root', async () => {
    const sessionId = SessionId.create();
    const tabId = openStreamingTab(sessionId);
    const root = 'nested-root';
    const outer = 'toolu_outer';
    const inner = 'toolu_inner';
    const taskHistory = [
      event(sessionId, 'nested-root-start', 'message_start', root, {
        role: 'assistant',
      }),
      event(sessionId, 'nested-outer-tool', 'tool_start', root, {
        toolCallId: outer,
        toolName: 'Task',
        isTaskTool: true,
      }),
      event(sessionId, 'nested-sub-start', 'message_start', 'nested-sub', {
        role: 'assistant',
        parentToolUseId: outer,
      }),
      event(sessionId, 'nested-inner-tool', 'tool_start', 'nested-sub', {
        toolCallId: inner,
        toolName: 'Task',
        isTaskTool: true,
      }),
    ];
    const pending = loader.switchSession(sessionId, {
      reason: 'resync',
      targetTabId: tabId,
      liveSeed: seed(
        [
          generating(sessionId, 11),
          event(sessionId, 'nested-agent', 'agent_start', 'nested-leaf', {
            parentToolUseId: inner,
            toolCallId: inner,
            agentId: 'nested-agent-id',
          }),
          event(
            sessionId,
            'nested-leaf-start',
            'message_start',
            'nested-leaf',
            { role: 'assistant', parentToolUseId: inner },
          ),
          event(sessionId, 'nested-leaf-text', 'text_delta', 'nested-leaf', {
            blockIndex: 0,
            delta: 'nested live tail',
          }),
        ],
        tabId,
        sessionId,
      ),
    });
    await waitForResume();
    finishResume?.({ success: true, data: { events: taskHistory } });
    await expect(pending).resolves.toEqual({
      staleSnapshot: false,
      replayed: true,
    });
    batchedUpdate.flushSync();
    const target = tab(tabId);
    expect(
      target.messages.some((message) => message.id === 'nested-root-start'),
    ).toBe(false);
    const state = target.streamingState;
    if (!state) throw new Error('nested Task owner has no live state');
    const roots = treeBuilder.buildTree(state, `nested-${tabId}`);
    expect(roots.map((node) => node.id)).toEqual(['nested-root-start']);
    expect(roots[0].children.some((node) => node.toolCallId === outer)).toBe(
      true,
    );
    expect(JSON.stringify(roots)).not.toContain('nested live tail');
    expect(
      subagentExecution
        .entries()
        .get(outer)
        ?.state?.eventsByMessage.has('nested-leaf'),
    ).toBe(true);
    expect(
      JSON.stringify(subagentExecution.treeFor(outer)).match(
        /nested live tail/g,
      ),
    ).toHaveLength(1);
  });

  it('resync keeps two seeded Task owners live and renders each tail once', async () => {
    const sessionId = SessionId.create();
    const tabId = openStreamingTab(sessionId);
    const taskHistory = ['first', 'second'].flatMap((name) => [
      event(sessionId, `${name}-start`, 'message_start', `${name}-root`, {
        role: 'assistant',
      }),
      event(sessionId, `${name}-tool`, 'tool_start', `${name}-root`, {
        toolCallId: `${name}-task`,
        toolName: 'Task',
        isTaskTool: true,
      }),
      ...(name === 'first'
        ? [
            event(
              sessionId,
              'between-users',
              'message_start',
              'between-users',
              { role: 'user' },
            ),
          ]
        : []),
    ]);
    const liveEvents = ['first', 'second'].flatMap((name) => [
      event(sessionId, `${name}-agent`, 'agent_start', `${name}-sub`, {
        parentToolUseId: `${name}-task`,
        toolCallId: `${name}-task`,
        agentId: `${name}-agent-id`,
      }),
      event(sessionId, `${name}-sub-start`, 'message_start', `${name}-sub`, {
        role: 'assistant',
        parentToolUseId: `${name}-task`,
      }),
      event(sessionId, `${name}-sub-text`, 'text_delta', `${name}-sub`, {
        blockIndex: 0,
        delta: `${name} live tail`,
      }),
    ]);
    const pending = loader.switchSession(sessionId, {
      reason: 'resync',
      targetTabId: tabId,
      liveSeed: seed(
        [generating(sessionId, 11), ...liveEvents],
        tabId,
        sessionId,
      ),
    });
    await waitForResume();
    finishResume?.({ success: true, data: { events: taskHistory } });
    await expect(pending).resolves.toEqual({
      staleSnapshot: false,
      replayed: true,
    });
    batchedUpdate.flushSync();
    const state = tab(tabId).streamingState;
    if (!state) throw new Error('two Task owners have no live state');
    const roots = treeBuilder.buildTree(state, `two-${tabId}`);
    expect(state.messageEventIds).toEqual(
      expect.arrayContaining(['first-root', 'second-root']),
    );
    expect(roots.map((node) => node.id)).toEqual([
      'first-start',
      'second-start',
    ]);
    expect(tab(tabId).messages.map((message) => message.id)).toEqual([
      'between-users',
    ]);
    for (const name of ['first', 'second']) {
      expect(
        roots
          .find((node) => node.id === `${name}-start`)
          ?.children.some((node) => node.toolCallId === `${name}-task`),
      ).toBe(true);
      expect(JSON.stringify(roots)).not.toContain(`${name} live tail`);
      expect(
        subagentExecution
          .entries()
          .get(`${name}-task`)
          ?.state?.eventsByMessage.has(`${name}-sub`),
      ).toBe(true);
      expect(
        JSON.stringify(subagentExecution.treeFor(`${name}-task`)).match(
          new RegExp(`${name} live tail`, 'g'),
        ),
      ).toHaveLength(1);
    }
    TestBed.inject(MessageFinalizationService).finalizeCurrentMessage(tabId);
    expect(tab(tabId).messages.map((message) => message.id)).toEqual([
      'first-start',
      'between-users',
      'second-start',
    ]);
  });

  it('finalizes a non-last Task owner before later frozen rows', async () => {
    const sessionId = SessionId.create();
    const tabId = openStreamingTab(sessionId);
    const base = Date.now() - 10_000;
    const taskHistory = [
      event(sessionId, 'user-1-start', 'message_start', 'user-1', {
        role: 'user',
        timestamp: base + 100,
      }),
      event(sessionId, 'owner-start', 'message_start', 'owner', {
        role: 'assistant',
        timestamp: base + 200,
      }),
      event(sessionId, 'owner-tool', 'tool_start', 'owner', {
        toolCallId: 'owner-task',
        toolName: 'Task',
        isTaskTool: true,
        timestamp: base + 210,
      }),
      event(sessionId, 'user-2-start', 'message_start', 'user-2', {
        role: 'user',
        timestamp: base + 300,
      }),
      event(sessionId, 'assistant-2-start', 'message_start', 'assistant-2', {
        role: 'assistant',
        timestamp: base + 400,
      }),
      event(sessionId, 'assistant-2-text', 'text_delta', 'assistant-2', {
        blockIndex: 0,
        delta: 'later reply',
        timestamp: base + 410,
      }),
    ];
    const pending = loader.switchSession(sessionId, {
      reason: 'resync',
      targetTabId: tabId,
      liveSeed: seed(
        [
          generating(sessionId, 11),
          event(sessionId, 'owner-agent', 'agent_start', 'owner-sub', {
            parentToolUseId: 'owner-task',
            toolCallId: 'owner-task',
            agentId: 'owner-agent-id',
          }),
          event(sessionId, 'owner-sub-start', 'message_start', 'owner-sub', {
            role: 'assistant',
            parentToolUseId: 'owner-task',
          }),
          event(sessionId, 'owner-sub-text', 'text_delta', 'owner-sub', {
            blockIndex: 0,
            delta: 'live owner',
          }),
        ],
        tabId,
        sessionId,
      ),
    });
    await waitForResume();
    finishResume?.({ success: true, data: { events: taskHistory } });
    await expect(pending).resolves.toEqual({
      staleSnapshot: false,
      replayed: true,
    });
    TestBed.inject(MessageFinalizationService).finalizeCurrentMessage(tabId);
    const ids = tab(tabId).messages.map((message) => message.id);
    expect(ids).toEqual([
      'user-1',
      'owner-start',
      'user-2',
      'assistant-2-start',
    ]);
    expect(ids.filter((id) => id === 'owner-start')).toHaveLength(1);
  });

  it('keeps earlier finalized TodoWrite visible while a later Task owner streams', async () => {
    const sessionId = SessionId.create();
    const tabId = openStreamingTab(sessionId);
    const taskHistory = [
      event(sessionId, 'todo-root-start', 'message_start', 'todo-root', {
        role: 'assistant',
      }),
      event(sessionId, 'todo-tool', 'tool_start', 'todo-root', {
        toolCallId: 'todo-call',
        toolName: 'TodoWrite',
        toolInput: {
          todos: [
            {
              content: 'Ship fix',
              activeForm: 'Shipping fix',
              status: 'in_progress',
            },
          ],
        },
      }),
      event(sessionId, 'todo-root-complete', 'message_complete', 'todo-root', {
        stopReason: 'end_turn',
      }),
      event(sessionId, 'todo-owner-start', 'message_start', 'todo-owner', {
        role: 'assistant',
      }),
      event(sessionId, 'todo-owner-task', 'tool_start', 'todo-owner', {
        toolCallId: 'later-task',
        toolName: 'Task',
        isTaskTool: true,
      }),
    ];
    const pending = loader.switchSession(sessionId, {
      reason: 'resync',
      targetTabId: tabId,
      liveSeed: seed(
        [
          generating(sessionId, 11),
          event(sessionId, 'later-agent', 'agent_start', 'later-sub', {
            parentToolUseId: 'later-task',
            toolCallId: 'later-task',
            agentId: 'later-agent-id',
          }),
          event(sessionId, 'later-sub-start', 'message_start', 'later-sub', {
            role: 'assistant',
            parentToolUseId: 'later-task',
          }),
        ],
        tabId,
        sessionId,
      ),
    });
    await waitForResume();
    finishResume?.({ success: true, data: { events: taskHistory } });
    await expect(pending).resolves.toEqual({
      staleSnapshot: false,
      replayed: true,
    });
    batchedUpdate.flushSync();
    expect(tab(tabId).streamingState?.latestTodoWrite).toBeUndefined();
    expect(
      summarizeTodos(tab(tabId).messages, tab(tabId).streamingState),
    ).toEqual({ kind: 'known', done: 0, total: 1, active: 'Shipping fix' });
  });

  it('keeps existing messages on the tab when resync fails during session:load or chat:resume', async () => {
    const sessionId = SessionId.create();
    const tabId = openStreamingTab(sessionId);
    tabManager.setMessages(tabId, [
      {
        id: 'existing-msg-1',
        role: 'assistant',
        timestamp: new Date(),
        blocks: [],
        rawContent: 'Previous transcript message',
      },
    ]);

    rpcCall.mockImplementation((method: string) =>
      method === 'session:load'
        ? Promise.resolve({ success: false, error: 'Remote connection lost' })
        : Promise.resolve({
            success: true,
            data: { events: history(sessionId) },
          }),
    );
    await expect(
      loader.switchSession(sessionId, {
        reason: 'resync',
        targetTabId: tabId,
      }),
    ).rejects.toThrow('session:load failed');

    expect(tab(tabId).messages.map((m) => m.id)).toEqual(['existing-msg-1']);
    expect(tab(tabId).status).toBe('streaming');

    rpcCall.mockImplementation((method: string) =>
      method === 'session:load'
        ? Promise.resolve({ success: true, data: {} })
        : Promise.resolve({ success: false, error: 'Remote connection lost' }),
    );
    await expect(
      loader.switchSession(sessionId, {
        reason: 'resync',
        targetTabId: tabId,
      }),
    ).rejects.toThrow('chat:resume failed');

    expect(tab(tabId).messages.map((m) => m.id)).toEqual(['existing-msg-1']);
    expect(tab(tabId).status).toBe('streaming');
  });

  it('A replaying, B fails leaves the tab recoverable and not blank', async () => {
    const sessionId = SessionId.create();
    const tabId = openStreamingTab(sessionId);
    tabManager.setMessages(tabId, [
      {
        id: 'existing-msg-1',
        role: 'assistant',
        timestamp: new Date(),
        blocks: [],
        rawContent: 'Previous transcript message',
      },
    ]);
    const reconcileSpy = jest
      .spyOn(TestBed.inject(SessionLivenessReconcilerService), 'reconcileTab')
      .mockResolvedValue(undefined);

    // >250 events forces chunked replay so resync A wipes messages and yields mid-replay.
    const chunkedHistory: FlatStreamEventUnion[] = [
      event(sessionId, 'chunk-start', 'message_start', historicalMessageId, {
        role: 'assistant',
      }),
      ...Array.from({ length: 260 }, (_, idx) =>
        event(
          sessionId,
          `chunk-delta-${idx}`,
          'text_delta',
          historicalMessageId,
          {
            blockIndex: 0,
            delta: 'x',
          },
        ),
      ),
      event(
        sessionId,
        'chunk-complete',
        'message_complete',
        historicalMessageId,
        { role: 'assistant' },
      ),
    ];

    let loadAttempt = 0;
    rpcCall.mockImplementation((method: string) => {
      if (method === 'session:load') {
        loadAttempt += 1;
        if (loadAttempt === 2) {
          return Promise.resolve({
            success: false,
            error: 'Remote connection lost',
          });
        }
        return Promise.resolve({ success: true, data: {} });
      }
      if (method === 'chat:resume') {
        return Promise.resolve({
          success: true,
          data: {
            events: loadAttempt === 1 ? chunkedHistory : history(sessionId),
          },
        });
      }
      return Promise.resolve({ success: true, data: {} });
    });

    const resyncA = loader.switchSession(sessionId, {
      reason: 'resync',
      targetTabId: tabId,
    });

    // Wait until A has wiped the tab and entered chunked replay (status === 'resuming').
    for (let i = 0; i < 30 && tab(tabId).status !== 'resuming'; i += 1) {
      await Promise.resolve();
    }
    expect(tab(tabId).status).toBe('resuming');
    expect(tab(tabId).messages).toEqual([]);

    // Resync B supersedes A while A is mid-replay, then fails during session:load.
    const resyncB = loader.switchSession(sessionId, {
      reason: 'resync',
      targetTabId: tabId,
    });

    await expect(resyncB).rejects.toThrow('session:load failed');
    await expect(resyncA).resolves.toEqual({
      staleSnapshot: false,
      replayed: false,
    });

    // Tab is restored to its pre-wipe transcript, settled out of 'resuming', and liveness reconciled.
    expect(tab(tabId).messages.map((m) => m.id)).toEqual(['existing-msg-1']);
    expect(tab(tabId).status).toBe('loaded');
    expect(reconcileSpy).toHaveBeenCalledWith(tabId, sessionId);

    // A later retry C recovers cleanly.
    await expect(
      loader.switchSession(sessionId, {
        reason: 'resync',
        targetTabId: tabId,
      }),
    ).resolves.toEqual({ staleSnapshot: false, replayed: true });
    expect(tab(tabId).messages.map((m) => m.id)).toEqual(['history-start']);
  });

  it('keeps existing streamingState when a failed, cancelled, or unavailable resync has an empty liveSeed', async () => {
    const sessionId = SessionId.create();
    const tabId = openStreamingTab(sessionId);
    deliverLive(
      event(sessionId, 'live-start', 'message_start', liveMessageId, {
        role: 'assistant',
      }),
      tabId,
      sessionId,
    );
    deliverLive(
      event(sessionId, 'live-text', 'text_delta', liveMessageId, {
        blockIndex: 0,
        delta: 'still streaming reply',
      }),
      tabId,
      sessionId,
    );
    batchedUpdate.flushSync();
    expect(tab(tabId).streamingState?.currentMessageId).toBe(liveMessageId);

    const emptySeed = {
      events: [] as FlatStreamEventUnion[],
      apply: jest.fn(),
      liveSeedBlocks: { [liveMessageId]: 1 },
    };

    // 1. session:load failure with empty liveSeed keeps existing streamingState.
    rpcCall.mockImplementation((method: string) =>
      method === 'session:load'
        ? Promise.resolve({ success: false, error: 'offline' })
        : Promise.resolve({ success: true, data: {} }),
    );
    await expect(
      loader.switchSession(sessionId, {
        reason: 'resync',
        targetTabId: tabId,
        liveSeed: emptySeed,
      }),
    ).rejects.toThrow('session:load failed');
    expect(tab(tabId).streamingState?.currentMessageId).toBe(liveMessageId);

    // 2. cancelled chat:resume with empty liveSeed keeps existing streamingState and reports replayed: false.
    rpcCall.mockImplementation((method: string) =>
      method === 'chat:resume'
        ? Promise.resolve({ success: true, data: { cancelled: true } })
        : Promise.resolve({ success: true, data: {} }),
    );
    await expect(
      loader.switchSession(sessionId, {
        reason: 'resync',
        targetTabId: tabId,
        liveSeed: emptySeed,
      }),
    ).resolves.toEqual({ staleSnapshot: false, replayed: false });
    expect(tab(tabId).streamingState?.currentMessageId).toBe(liveMessageId);

    // 3. SESSION_FOLDER_UNAVAILABLE with empty liveSeed keeps existing streamingState and reports replayed: false.
    rpcCall.mockImplementation((method: string) =>
      method === 'chat:resume'
        ? Promise.resolve({
            success: true,
            data: { success: false, errorCode: 'SESSION_FOLDER_UNAVAILABLE' },
          })
        : Promise.resolve({ success: true, data: {} }),
    );
    await expect(
      loader.switchSession(sessionId, {
        reason: 'resync',
        targetTabId: tabId,
        liveSeed: emptySeed,
      }),
    ).resolves.toEqual({ staleSnapshot: false, replayed: false });
    expect(tab(tabId).streamingState?.currentMessageId).toBe(liveMessageId);
  });

  it('reconciles and leaves the transcript intact when a resync with no liveSeed is cancelled, unavailable, or fails on a streaming tab', async () => {
    const reconciler = TestBed.inject(SessionLivenessReconcilerService);
    const reconcileSpy = jest.spyOn(reconciler, 'reconcileTab');

    // 1. Cancelled resync with no liveSeed on a streaming tab reconciles to host idle and keeps the transcript.
    const cancelledSession = SessionId.create();
    const cancelledTab = openStreamingTab(cancelledSession);
    tabManager.setMessages(cancelledTab, [
      {
        id: 'existing-msg-1',
        role: 'assistant',
        timestamp: Date.now(),
        blocks: [],
        rawContent: 'Previous transcript message',
      },
    ]);
    rpcCall.mockImplementation((method: string) => {
      if (method === 'chat:resume') {
        return Promise.resolve({ success: true, data: { cancelled: true } });
      }
      if (method === 'session:status') {
        return Promise.resolve({
          success: true,
          data: {
            isActive: false,
            turnState: {
              phase: 'idle',
              revision: 2,
              backgroundTasks: [],
              sessionCrons: [],
              terminalReason: 'end_turn',
            },
          },
        });
      }
      return Promise.resolve({ success: true, data: {} });
    });

    await expect(
      loader.switchSession(cancelledSession, {
        reason: 'resync',
        targetTabId: cancelledTab,
      }),
    ).resolves.toEqual({ staleSnapshot: false, replayed: false });
    for (let i = 0; i < 10; i++) await Promise.resolve();

    expect(reconcileSpy).toHaveBeenCalledWith(cancelledTab, cancelledSession);
    // Existing transcript stays intact; reconcileTab applying host idle finalizes the in-flight 'old-start' reply.
    expect(tab(cancelledTab).messages.map((m) => m.id)).toEqual([
      'existing-msg-1',
      'old-start',
    ]);
    expect(tab(cancelledTab).status).toBe('loaded');

    // 2. SESSION_FOLDER_UNAVAILABLE (first hit and cached hit) with no liveSeed reconciles and keeps transcript.
    reconcileSpy.mockClear();
    const unavailableSession = SessionId.create();
    const unavailableTab = openStreamingTab(unavailableSession);
    tabManager.setMessages(unavailableTab, [
      {
        id: 'existing-msg-2',
        role: 'assistant',
        timestamp: Date.now(),
        blocks: [],
        rawContent: 'Kept across unavailable',
      },
    ]);
    rpcCall.mockImplementation((method: string) => {
      if (method === 'chat:resume') {
        return Promise.resolve({
          success: true,
          data: { success: false, errorCode: 'SESSION_FOLDER_UNAVAILABLE' },
        });
      }
      if (method === 'session:status') {
        return Promise.resolve({
          success: true,
          data: {
            isActive: true,
            turnState: {
              phase: 'generating',
              revision: 2,
              backgroundTasks: [],
              sessionCrons: [],
              terminalReason: null,
            },
          },
        });
      }
      return Promise.resolve({ success: true, data: {} });
    });

    await expect(
      loader.switchSession(unavailableSession, {
        reason: 'resync',
        targetTabId: unavailableTab,
      }),
    ).resolves.toEqual({ staleSnapshot: false, replayed: false });
    await expect(
      loader.switchSession(unavailableSession, {
        reason: 'resync',
        targetTabId: unavailableTab,
      }),
    ).resolves.toEqual({ staleSnapshot: false, replayed: false });
    for (let i = 0; i < 10; i++) await Promise.resolve();

    expect(reconcileSpy).toHaveBeenCalledTimes(2);
    expect(reconcileSpy).toHaveBeenNthCalledWith(
      1,
      unavailableTab,
      unavailableSession,
    );
    expect(reconcileSpy).toHaveBeenNthCalledWith(
      2,
      unavailableTab,
      unavailableSession,
    );
    expect(tab(unavailableTab).messages.map((m) => m.id)).toEqual([
      'existing-msg-2',
    ]);
    expect(tab(unavailableTab).status).toBe('streaming');

    // 3. Failed session:load with no liveSeed reconciles and keeps transcript.
    reconcileSpy.mockClear();
    const failedSession = SessionId.create();
    const failedTab = openStreamingTab(failedSession);
    tabManager.setMessages(failedTab, [
      {
        id: 'existing-msg-3',
        role: 'assistant',
        timestamp: Date.now(),
        blocks: [],
        rawContent: 'Kept across failure',
      },
    ]);
    rpcCall.mockImplementation((method: string) => {
      if (method === 'session:load') {
        return Promise.resolve({ success: false, error: 'offline' });
      }
      if (method === 'session:status') {
        return Promise.resolve({
          success: true,
          data: {
            isActive: false,
            turnState: {
              phase: 'idle',
              revision: 2,
              backgroundTasks: [],
              sessionCrons: [],
              terminalReason: 'end_turn',
            },
          },
        });
      }
      return Promise.resolve({ success: true, data: {} });
    });

    await expect(
      loader.switchSession(failedSession, {
        reason: 'resync',
        targetTabId: failedTab,
      }),
    ).rejects.toThrow('session:load failed');
    for (let i = 0; i < 10; i++) await Promise.resolve();

    expect(reconcileSpy).toHaveBeenCalledWith(failedTab, failedSession);
    expect(tab(failedTab).messages.map((m) => m.id)).toEqual([
      'existing-msg-3',
      'old-start',
    ]);
    expect(tab(failedTab).status).toBe('loaded');
  });
});
