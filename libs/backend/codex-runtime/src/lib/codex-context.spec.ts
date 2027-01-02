import { codexRequestSchemas } from './codex-protocol-validator';
import { childEventParent } from './codex-context';
import { RuntimeContext } from './codex-context';
import {
  CODEX_OUTBOUND_FRAME_BYTES,
  CodexRequestRejectedError,
} from './codex-app-server-process';
import { CodexEventTranslator } from './codex-event-translator';
import {
  assertCodexSpawnAllowed,
  bindCodexSpawnGate,
} from './codex-spawn-gate';
import { buildCodexExecutionProfile } from './codex-execution-profile';
import {
  buildCodexThreadConfig,
  mergeCodexApiProviderConfig,
} from './codex-mcp-config';
import { CodexPermissionRuleStore } from './codex-permission-rule-store';
import type {
  CodexApprovalRequest,
  CodexExecutionProfile,
  CodexRuntimeEvent,
  CodexUserInputAnswer,
} from './codex-runtime.types';
import { CodexChildBudgetTap } from './codex-child-budget-tap';
import { settleCodexChildBudgetEvent } from './codex-child-budget-observer';
import { DEFAULT_AGENT_BUDGET_SETTINGS } from '@ptah-extension/shared';

describe('skill command discovery', () => {
  it('forces a disk rescan for explicit skill resolution without changing ordinary catalog reads', async () => {
    const request = jest.fn(async () => ({
      data: [
        {
          skills: [
            {
              name: 'session-handoff',
              path: '/work/.agents/skills/session-handoff/SKILL.md',
              enabled: true,
              pluginId: null,
            },
          ],
        },
      ],
    }));
    const context = Object.assign(Object.create(RuntimeContext.prototype), {
      state: 'idle',
      profile: { cwd: '/work' },
      process: { request },
    }) as RuntimeContext;

    await expect(
      context.resolveSkillCommand('/session-handoff', {
        forceReload: true,
        timeoutMs: 3_000,
      }),
    ).resolves.toEqual({
      type: 'skill',
      name: 'session-handoff',
      path: '/work/.agents/skills/session-handoff/SKILL.md',
    });
    expect(request).toHaveBeenNthCalledWith(
      1,
      'skills/list',
      {
        cwds: ['/work'],
        forceReload: true,
      },
      3_000,
    );

    await expect(context.listSkillCommands('/work')).resolves.toEqual([
      'session-handoff',
    ]);
    expect(request).toHaveBeenNthCalledWith(
      2,
      'skills/list',
      {
        cwds: ['/work'],
      },
      undefined,
    );
  });
});

describe('tools-off Codex item admission', () => {
  it.each([
    { type: 'plan', id: 'plan', text: 'example' },
    { type: 'imageView', id: 'image', path: 'fixture.png' },
    { type: 'futureTool', id: 'new-tool' },
  ])('rejects $type before translation can drop or reclassify it', (item) => {
    const context = Object.assign(Object.create(RuntimeContext.prototype), {
      profile: { consumer: 'background', background: { toolPolicy: 'none' } },
    }) as RuntimeContext;
    const notify = Reflect.get(context, 'onNotification');
    expect(() =>
      Reflect.apply(notify, context, [
        {
          method: 'item/started',
          params: { threadId: 'thread', turnId: 'turn', item, startedAtMs: 0 },
        },
      ]),
    ).toThrow('Codex tools-off thread reported tool activity');
  });
});

it.each([
  ['unauthorized', 'unauthorized'],
  ['rateLimitExceeded', 'rateLimitExceeded'],
  [
    { responseTooManyFailedAttempts: { httpStatusCode: 429 } },
    'rateLimitExceeded',
  ],
])(
  'keeps a safe typed Codex background terminal code for %j',
  (codexErrorInfo, code) => {
    const admitEvent = jest.fn();
    const context = Object.assign(Object.create(RuntimeContext.prototype), {
      profile: { consumer: 'background', background: { toolPolicy: 'none' } },
      state: 'running',
      committedIdentity: {
        contextId: 'context',
        processGeneration: 1,
        threadId: 'thread',
      },
      translator: new CodexEventTranslator('context', 1),
      limitedNativeChildren: new Set(),
      terminalTurns: new Set(),
      admitEvent,
    }) as RuntimeContext;
    Reflect.apply(Reflect.get(context, 'onNotification'), context, [
      {
        method: 'turn/completed',
        params: {
          threadId: 'thread',
          turn: {
            id: 'turn',
            items: [],
            status: 'failed',
            error: { codexErrorInfo, message: 'private provider detail' },
          },
        },
      },
    ]);
    expect(admitEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'terminal',
        error: expect.objectContaining({ code }),
      }),
      undefined,
    );
    expect(JSON.stringify(admitEvent.mock.calls)).not.toContain(
      'private provider detail',
    );
  },
);

describe('native child event admission', () => {
  it('does not seed an unreported child model from the observed root model', () => {
    const translator = new CodexEventTranslator('context', 1);
    translator.setThreadModel('root', 'gpt-4o');
    const context = Object.assign(Object.create(RuntimeContext.prototype), {
      committedIdentity: {
        contextId: 'context',
        processGeneration: 1,
        threadId: 'root',
      },
      translator,
      knownChildParents: new Map<string, string>(),
      childParentThreads: new Map<string, string>(),
      pendingChildParents: new Map<string, string>(),
      childTools: new Map<string, string>(),
      limitedNativeChildren: new Set<string>(),
      earlyChildEvents: new Map<string, CodexRuntimeEvent[]>(),
      earlyChildCount: 0,
      options: {
        logger: { info: jest.fn(), debug: jest.fn(), error: jest.fn() },
      },
    }) as RuntimeContext;
    Reflect.apply(Reflect.get(context, 'linkChild'), context, [
      'child',
      'spawn',
    ]);
    const counts = {
      inputTokens: 12,
      cachedInputTokens: 0,
      outputTokens: 4,
      reasoningOutputTokens: 0,
      totalTokens: 16,
    };
    const childUsage = translator.translate({
      method: 'thread/tokenUsage/updated',
      params: {
        threadId: 'child',
        turnId: 'turn',
        tokenUsage: { last: counts, total: counts },
      },
    });
    expect(childUsage[0]).not.toHaveProperty('evidence.modelId');
  });
  it('links two children on first notification, charges each terminal once, and accepts a later spawn confirmation', () => {
    const logger = {
      error: jest.fn(),
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
    };
    const context = Object.assign(Object.create(RuntimeContext.prototype), {
      committedIdentity: {
        contextId: 'context',
        processGeneration: 1,
        threadId: 'root',
      },
      state: 'running',
      activeTurn: 'root-turn',
      profile: { consumer: 'chat', contextId: 'context' },
      translator: new CodexEventTranslator('context', 1),
      childTools: new Map<string, string>(),
      childParentThreads: new Map<string, string>(),
      childTurns: new Map<string, string>(),
      knownChildParents: new Map<string, string>(),
      nativeChildren: new Map(),
      limitedNativeChildren: new Set(),
      pendingNativeTerminals: [] as CodexRuntimeEvent[],
      pendingSpawns: new Map<string, Set<string>>(),
      pendingChildParents: new Map<string, string>(),
      earlyChildEvents: new Map<string, CodexRuntimeEvent[]>(),
      earlyChildCount: 0,
      unlinkedMethodsLogged: new Set<string>(),
      rootTerminalPending: false,
      terminalTurns: new Set<string>(),
      targets: new Map(),
      asyncQuestionItems: new Set(),
      subscribers: new Set(),
      turnController: new AbortController(),
      sequence: 0,
      options: { logger },
    }) as RuntimeContext;
    const feed = (method: string, params: Record<string, unknown>): void => {
      Reflect.apply(Reflect.get(context, 'onNotification'), context, [
        { method, params },
      ]);
    };
    context.events(new AbortController().signal);
    const subscriber = [
      ...(Reflect.get(context, 'subscribers') as Set<{
        queue: CodexRuntimeEvent[];
      }>),
    ][0];
    const events = () => subscriber?.queue ?? [];
    const spawn = (id: string, receivers: string[]) => ({
      type: 'collabAgentToolCall',
      id,
      senderThreadId: 'root',
      receiverThreadIds: receivers,
      status: 'inProgress',
      tool: 'spawnAgent',
      agentsStates: {},
      prompt: 'Inspect',
    });
    const counts = {
      inputTokens: 30,
      cachedInputTokens: 0,
      outputTokens: 10,
      reasoningOutputTokens: 0,
      totalTokens: 40,
    };
    // Round 4 wire order: no thread/started. Parent activity is interleaved.
    feed('thread/status/changed', {
      threadId: 'child-a',
      status: { type: 'active' },
    });
    feed('thread/settings/updated', {
      threadId: 'child-a',
      threadSettings: { model: 'gpt-5' },
    });
    feed('mcpServer/startupStatus/updated', { threadId: 'child-a' });
    feed('turn/started', {
      threadId: 'child-a',
      turn: {
        id: 'turn-a',
        status: 'inProgress',
        items: [],
      },
    });
    feed('item/started', {
      threadId: 'root',
      turnId: 'root-turn',
      startedAtMs: 1,
      item: spawn('spawn-a', ['child-a']),
    });
    feed('item/started', {
      threadId: 'child-a',
      turnId: 'turn-a',
      startedAtMs: 1,
      item: { type: 'agentMessage', id: 'msg-a', text: '' },
    });
    feed('item/completed', {
      threadId: 'child-a',
      turnId: 'turn-a',
      completedAtMs: 2,
      item: { type: 'agentMessage', id: 'msg-a', text: 'done' },
    });
    feed('item/agentMessage/delta', {
      threadId: 'child-a',
      turnId: 'turn-a',
      itemId: 'msg-a',
      delta: 'done',
    });
    feed('turn/moderationMetadata', { threadId: 'child-a', turnId: 'turn-a' });
    feed('thread/tokenUsage/updated', {
      threadId: 'child-a',
      turnId: 'turn-a',
      tokenUsage: { last: counts, total: counts, modelContextWindow: 200000 },
    });
    feed('turn/completed', {
      threadId: 'child-a',
      turn: { id: 'turn-a', status: 'completed', items: [] },
    });
    feed('item/started', {
      threadId: 'root',
      turnId: 'root-turn',
      startedAtMs: 3,
      item: spawn('spawn-b', ['child-b']),
    });
    feed('turn/started', {
      threadId: 'child-b',
      turn: {
        id: 'turn-b',
        status: 'inProgress',
        items: [],
      },
    });
    feed('thread/tokenUsage/updated', {
      threadId: 'child-b',
      turnId: 'turn-b',
      model: 'gpt-4o',
      tokenUsage: { last: counts, total: counts },
    });
    feed('turn/completed', {
      threadId: 'child-b',
      turn: { id: 'turn-b', status: 'completed', items: [] },
    });
    const tap = new CodexChildBudgetTap(DEFAULT_AGENT_BUDGET_SETTINGS);
    const decisions = events().map((event) =>
      settleCodexChildBudgetEvent(event, tap, logger),
    );
    expect(decisions.filter(Boolean)).toHaveLength(2);
    expect(
      events().filter(
        (event) =>
          event.type === 'terminal' && event.threadId.startsWith('child-'),
      ),
    ).toEqual([
      expect.objectContaining({
        threadId: 'child-a',
        parentThreadId: 'root',
        parentToolUseId: 'spawn-a',
        evidence: expect.objectContaining({ modelId: 'gpt-5' }),
      }),
      expect.objectContaining({
        threadId: 'child-b',
        parentThreadId: 'root',
        parentToolUseId: 'spawn-b',
        evidence: expect.objectContaining({ modelId: 'gpt-4o' }),
      }),
    ]);
    expect(
      logger.info.mock.calls.filter(
        ([message]) => message === 'Codex child linked',
      ),
    ).toHaveLength(2);
    feed('turn/started', {
      threadId: 'child-a',
      turn: {
        id: 'turn-a-2',
        status: 'inProgress',
        items: [],
      },
    });
    expect(
      logger.info.mock.calls.filter(
        ([message]) => message === 'Codex child linked',
      ),
    ).toHaveLength(2);
    expect(logger.debug).toHaveBeenCalledWith('Codex child relinked', {
      childThreadId: 'child-a',
    });
    expect(logger.debug).toHaveBeenCalledWith(
      'Codex child thread notification',
      expect.objectContaining({
        method: 'thread/status/changed',
        fields: 'status,threadId',
      }),
    );
  });
  it('routes buffered child frames without settling the root and prunes the child', () => {
    const context = Object.assign(Object.create(RuntimeContext.prototype), {
      committedIdentity: {
        contextId: 'context',
        processGeneration: 1,
        threadId: 'root',
      },
      state: 'running',
      activeTurn: 'root-turn',
      profile: { consumer: 'chat', contextId: 'context' },
      translator: new CodexEventTranslator('context', 1),
      childTools: new Map<string, string>(),
      childParentThreads: new Map<string, string>(),
      childTurns: new Map<string, string>(),
      knownChildParents: new Map<string, string>(),
      pendingSpawns: new Map<string, Set<string>>(),
      earlyChildEvents: new Map<string, CodexRuntimeEvent[]>(),
      earlyChildCount: 0,
      rootTerminalPending: false,
      terminalTurns: new Set<string>(),
      targets: new Map(),
      asyncQuestionItems: new Set<string>(),
      subscribers: new Set(),
      nativeChildren: new Map(),
      limitedNativeChildren: new Set(),
      pendingNativeTerminals: [] as CodexRuntimeEvent[],
      turnController: new AbortController(),
      sequence: 0,
      finishCompact: jest.fn(),
      pendingChildParents: new Map<string, string>(),
      unlinkedMethodsLogged: new Set<string>(),
      options: {
        logger: { error: jest.fn(), debug: jest.fn(), info: jest.fn() },
      },
    }) as RuntimeContext;
    const feed = (method: string, params: Record<string, unknown>) => {
      const validParams =
        method === 'item/started'
          ? { ...params, startedAtMs: 1_000 }
          : method === 'item/completed'
            ? { ...params, completedAtMs: 1_000 }
            : params;
      Reflect.apply(Reflect.get(context, 'onNotification'), context, [
        { method, params: validParams },
      ]);
    };
    const subscription = context.events(new AbortController().signal);
    const subscriber = [
      ...(Reflect.get(context, 'subscribers') as Set<{
        queue: CodexRuntimeEvent[];
      }>),
    ][0];
    const events = () => subscriber?.queue ?? [];
    const spawn = {
      type: 'collabAgentToolCall',
      id: 'spawn',
      senderThreadId: 'root',
      receiverThreadIds: [] as string[],
      status: 'inProgress',
      tool: 'spawnAgent',
      agentsStates: {},
      prompt: 'Inspect',
    };
    // The protocol can announce the thread before the parent spawn item.
    feed('thread/started', {
      thread: { id: 'prelinked', parentThreadId: 'root' },
    });
    feed('item/started', {
      threadId: 'root',
      turnId: 'root-turn',
      item: { ...spawn, id: 'prelink-spawn' },
    });
    expect(Reflect.get(context, 'childTools')).toHaveProperty('size', 1);
    expect(
      (Reflect.get(context, 'childTools') as Map<string, string>).get(
        'prelinked',
      ),
    ).toBe('prelink-spawn');
    feed('item/completed', {
      threadId: 'root',
      turnId: 'root-turn',
      item: { ...spawn, id: 'prelink-spawn', status: 'completed' },
    });
    (Reflect.get(context, 'childTools') as Map<string, string>).delete(
      'prelinked',
    );
    feed('item/started', {
      threadId: 'root',
      turnId: 'root-turn',
      item: spawn,
    });
    feed('item/completed', {
      threadId: 'foreign',
      turnId: 'foreign-turn',
      item: { type: 'agentMessage', id: 'foreign-text', text: 'foreign' },
    });
    feed('turn/completed', {
      threadId: 'foreign',
      turn: { id: 'foreign-turn', status: 'completed', items: [] },
    });
    feed('item/completed', {
      threadId: 'child',
      turnId: 'child-turn',
      item: { type: 'agentMessage', id: 'early-text', text: 'early' },
    });
    for (let index = 0; index < 100; index += 1)
      feed('item/agentMessage/delta', {
        threadId: 'child',
        turnId: 'child-turn',
        itemId: 'stream',
        delta: 'x',
      });
    expect(Reflect.get(context, 'earlyChildCount')).toBeLessThan(10);
    expect(events().some((event) => event.threadId === 'child')).toBe(true);
    feed('item/started', {
      threadId: 'root',
      turnId: 'root-turn',
      item: {
        type: 'subAgentActivity',
        id: 'activity',
        agentPath: '/root/readme_inspection',
        agentThreadId: 'child',
        kind: 'started',
      },
    });
    expect(
      events().filter(
        (event) => event.threadId === 'child' && event.type === 'textFinal',
      ),
    ).toHaveLength(1);
    feed('item/completed', {
      threadId: 'root',
      turnId: 'root-turn',
      item: { ...spawn, status: 'completed', receiverThreadIds: ['child'] },
    });
    expect(
      events().filter(
        (event) => event.threadId === 'child' && event.type === 'textFinal',
      ),
    ).toHaveLength(1);
    expect(events()).toContainEqual(
      expect.objectContaining({
        threadId: 'child',
        type: 'textFinal',
        text: 'early',
        parentToolUseId: 'child',
      }),
    );
    expect(
      (Reflect.get(context, 'childTools') as Map<string, string>).get('child'),
    ).toBe('spawn');
    expect(events().some((event) => event.threadId === 'foreign')).toBe(true);
    feed('item/started', {
      threadId: 'root',
      turnId: 'root-turn',
      item: { ...spawn, id: 'spawn-nested' },
    });
    feed('thread/started', {
      thread: {
        id: 'thread-linked',
        parentThreadId: 'root',
        cliVersion: '1.0.0',
        createdAt: 1,
        updatedAt: 1,
        cwd: '/work',
        ephemeral: false,
        modelProvider: 'openai',
        preview: '',
        projectId: null,
        sessionId: 'session',
        source: 'appServer',
        status: { type: 'idle' },
        turns: [],
      },
    });
    expect(Reflect.get(context, 'childTools')).toEqual(
      new Map([
        ['child', 'spawn'],
        ['thread-linked', 'spawn-nested'],
      ]),
    );
    feed('item/started', {
      threadId: 'child',
      turnId: 'child-turn',
      item: {
        type: 'fileChange',
        id: 'child-edit',
        status: 'inProgress',
        changes: [{ path: '/work/a.ts', diff: '+a', kind: { type: 'add' } }],
      },
    });
    expect(Reflect.get(context, 'targets')).toEqual(
      new Map([['child-edit', { kind: 'fileChange', paths: ['/work/a.ts'] }]]),
    );
    feed('item/started', {
      threadId: 'child',
      turnId: 'child-turn',
      item: {
        ...spawn,
        id: 'child-spawn',
        senderThreadId: 'child',
        receiverThreadIds: ['grandchild'],
      },
    });
    feed('item/completed', {
      threadId: 'grandchild',
      turnId: 'grandchild-turn',
      item: { type: 'agentMessage', id: 'grandchild-text', text: 'deep' },
    });
    expect(events()).toContainEqual(
      expect.objectContaining({
        threadId: 'grandchild',
        parentToolUseId: 'child-spawn',
      }),
    );
    feed('turn/completed', {
      threadId: 'grandchild',
      turn: { id: 'grandchild-turn', status: 'completed', items: [] },
    });
    feed('item/completed', {
      threadId: 'child',
      turnId: 'child-turn',
      item: { type: 'contextCompaction', id: 'child-compact' },
    });
    expect(Reflect.get(context, 'finishCompact')).not.toHaveBeenCalled();
    feed('turn/completed', {
      threadId: 'child',
      turn: { id: 'child-turn', status: 'completed', items: [] },
    });
    const trailingCounts = {
      inputTokens: 1,
      outputTokens: 1,
      cachedInputTokens: 0,
      reasoningOutputTokens: 0,
      totalTokens: 2,
    };
    feed('thread/tokenUsage/updated', {
      threadId: 'child',
      turnId: 'child-turn',
      tokenUsage: {
        last: trailingCounts,
        total: trailingCounts,
        modelContextWindow: 200000,
      },
    });
    expect(events()).toContainEqual(
      expect.objectContaining({
        type: 'usage',
        threadId: 'child',
        parentToolUseId: 'spawn',
      }),
    );
    expect(Reflect.get(context, 'activeTurn')).toBe('root-turn');
    expect(Reflect.get(context, 'state')).toBe('running');
    expect(Reflect.get(context, 'childTools')).toEqual(
      new Map([
        ['child', 'spawn'],
        ['thread-linked', 'spawn-nested'],
      ]),
    );
    feed('turn/completed', {
      threadId: 'root',
      turn: { id: 'root-turn', status: 'completed', items: [] },
    });
    expect(Reflect.get(context, 'state')).toBe('running');
    feed('turn/completed', {
      threadId: 'thread-linked',
      turn: { id: 'linked-turn', status: 'completed', items: [] },
    });
    expect(Reflect.get(context, 'state')).toBe('idle');
    expect(Reflect.get(context, 'activeTurn')).toBeUndefined();
    expect(Reflect.get(context, 'earlyChildEvents')).toEqual(new Map());
    clearTimeout(Reflect.get(context, 'compactTimer'));
    void subscription;
  });
  it('nests only linked child threads and leaves the root lifecycle separate', () => {
    const linked = new Map([
      ['child', 'spawn-1'],
      ['grandchild', 'spawn-2'],
    ]);
    expect(childEventParent('root', 'root', linked)).toBeUndefined();
    expect(childEventParent('child', 'root', linked)).toBe('spawn-1');
    expect(childEventParent('grandchild', 'root', linked)).toBe('spawn-2');
    expect(childEventParent('foreign', 'root', linked)).toBeNull();
  });

  it('logs the early child buffer overflow once per root turn', () => {
    const logger = {
      error: jest.fn(),
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
    };
    const context = Object.assign(Object.create(RuntimeContext.prototype), {
      committedIdentity: {
        contextId: 'context',
        processGeneration: 1,
        threadId: 'root',
      },
      state: 'running',
      activeTurn: 'root-turn',
      profile: { consumer: 'chat', contextId: 'context' },
      translator: new CodexEventTranslator('context', 1),
      childTools: new Map<string, string>(),
      limitedNativeChildren: new Set<string>(),
      childParentThreads: new Map<string, string>(),
      childTurns: new Map<string, string>(),
      knownChildParents: new Map<string, string>(),
      pendingSpawns: new Map<string, Set<string>>(),
      pendingChildParents: new Map<string, string>(),
      unlinkedMethodsLogged: new Set<string>(),
      earlyChildEvents: new Map<string, CodexRuntimeEvent[]>(),
      earlyChildCount: 0,
      earlyChildOverflowLogged: false,
      rootTerminalPending: false,
      terminalTurns: new Set<string>(),
      targets: new Map(),
      asyncQuestionItems: new Set<string>(),
      subscribers: new Set(),
      turnController: new AbortController(),
      sequence: 0,
      options: { logger },
    }) as RuntimeContext;
    const feed = (method: string, params: Record<string, unknown>) => {
      const validParams =
        method === 'item/completed'
          ? { ...params, completedAtMs: 1_000 }
          : params;
      Reflect.apply(Reflect.get(context, 'onNotification'), context, [
        { method, params: validParams },
      ]);
    };
    const feedUnlinked = (count: number) => {
      for (let index = 0; index < count; index++)
        Reflect.apply(Reflect.get(context, 'bufferEarlyChild'), context, [
          {
            type: 'textFinal',
            contextId: 'context',
            processGeneration: 1,
            threadId: 'child',
            turnId: 'child-turn',
            sequence: index,
            itemId: `child-text-${index}`,
            text: 'early',
          },
        ]);
    };
    feedUnlinked(520);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(Reflect.get(context, 'earlyChildCount')).toBe(128);
    feed('turn/completed', {
      threadId: 'root',
      turn: { id: 'root-turn', status: 'completed', items: [] },
    });
    expect(Reflect.get(context, 'earlyChildEvents')).toEqual(new Map());
    expect(logger.warn).toHaveBeenCalledWith(
      'Codex unlinked child events dropped',
      expect.objectContaining({ threadIds: '["child"]', count: 128 }),
    );
    // The cleared buffer lets a later root turn report its own overflow.
    feedUnlinked(520);
    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(Reflect.get(context, 'earlyChildCount')).toBe(128);
  });
});

describe('native activity cycle linkage', () => {
  function harness() {
    const logger = {
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
    const context = Object.assign(Object.create(RuntimeContext.prototype), {
      committedIdentity: { threadId: 'root' },
      profile: { contextId: 'ctx' },
      generation: 1,
      knownChildParents: new Map<string, string>(),
      childParentThreads: new Map<string, string>(),
      childTools: new Map<string, string>(),
      pendingChildParents: new Map<string, string>(),
      earlyChildEvents: new Map<string, CodexRuntimeEvent[]>(),
      earlyChildCount: 0,
      nativeChildren: new Map(),
      limitedNativeChildren: new Set(),
      unlinkedMethodsLogged: new Set<string>(),
      childTurns: new Map<string, string>(),
      options: { logger },
      pendingNativeTerminals: [] as CodexRuntimeEvent[],
      subscribers: new Set(),
      sequence: 0,
      terminalTurns: new Set<string>(),
    }) as RuntimeContext;
    const activity = (
      kind: 'started' | 'interacted' | 'completed',
      turnId: string,
    ) => ({
      type: 'subagentActivity',
      contextId: 'ctx',
      processGeneration: 1,
      threadId: 'root',
      turnId,
      sequence: 1,
      activityId: `call-${turnId}`,
      cardToolCallId: `call-${turnId}`,
      agentThreadId: 'child',
      agentPath: '/root/native_vortex',
      kind,
      cycleOrdinal: 0,
      cycleId: '',
    });
    const apply = (
      kind: 'started' | 'interacted' | 'completed',
      turnId: string,
    ) =>
      Reflect.apply(Reflect.get(context, 'applyNativeActivity'), context, [
        activity(kind, turnId),
      ]) as CodexRuntimeEvent | undefined;
    return { context, logger, apply };
  }

  it('reuses the first card on a later parent turn and increments the cycle', () => {
    const h = harness();
    const first = h.apply('started', 'turn-1');
    const next = h.apply('interacted', 'turn-2');
    expect(first).toMatchObject({
      cardToolCallId: 'call-turn-1',
      cycleOrdinal: 1,
      cycleId: 'child:1',
    });
    expect(next).toMatchObject({
      cardToolCallId: 'call-turn-1',
      cycleOrdinal: 2,
      cycleId: 'child:2',
    });
    expect(h.apply('interacted', 'turn-2')).toBeUndefined();
  });

  it('logs a non-started activity for an unknown child', () => {
    const h = harness();
    expect(h.apply('completed', 'parent')).toBeUndefined();
    expect(h.logger.debug).toHaveBeenCalledWith(
      'Codex native activity for unknown child',
      { agentThreadId: 'child', kind: 'completed' },
    );
  });

  it('flushes pre-activity child events with the canonical card id', () => {
    const h = harness();
    const subscriber = {
      queue: [] as CodexRuntimeEvent[],
      wake: jest.fn(),
      closed: false,
      release: jest.fn(),
    };
    Reflect.get(h.context, 'subscribers').add(subscriber);
    const event: CodexRuntimeEvent = {
      type: 'textFinal',
      contextId: 'ctx',
      processGeneration: 1,
      threadId: 'child',
      turnId: 'child-turn',
      sequence: 1,
      itemId: 'message',
      text: 'answer',
    };
    Reflect.apply(Reflect.get(h.context, 'bufferEarlyChild'), h.context, [
      event,
    ]);
    h.apply('started', 'turn-1');
    Reflect.apply(Reflect.get(h.context, 'linkChild'), h.context, [
      'child',
      'call-turn-1',
      'root',
    ]);
    expect(Reflect.get(h.context, 'earlyChildCount')).toBe(0);
    expect(Reflect.get(h.context, 'childTools').get('child')).toBe(
      'call-turn-1',
    );
    expect(subscriber.queue).toContainEqual(
      expect.objectContaining({
        type: 'textFinal',
        parentToolUseId: 'call-turn-1',
        parentThreadId: 'root',
      }),
    );
  });

  it('admits activity before buffered child items and exactly one terminal', () => {
    const h = harness();
    Object.assign(h.context, {
      translator: new CodexEventTranslator('ctx', 1),
      state: 'running',
      activeTurn: 'parent',
      pendingSpawns: new Map(),
      unlinkedMethodsLogged: new Set(),
      targets: new Map(),
    });
    const queue: CodexRuntimeEvent[] = [];
    Reflect.get(h.context, 'subscribers').add({
      queue,
      wake: jest.fn(),
      release: jest.fn(),
    });
    const feed = (method: string, params: Record<string, unknown>) =>
      Reflect.apply(Reflect.get(h.context, 'onNotification'), h.context, [
        {
          method,
          params:
            method === 'item/started'
              ? { ...params, startedAtMs: 1 }
              : method === 'item/completed'
                ? { ...params, completedAtMs: 1 }
                : params,
        },
      ]);
    feed('turn/started', {
      threadId: 'child',
      turn: { id: 'child-turn', status: 'inProgress', items: [] },
    });
    feed('item/completed', {
      threadId: 'child',
      turnId: 'child-turn',
      item: { type: 'agentMessage', id: 'msg', text: 'answer' },
    });
    feed('turn/completed', {
      threadId: 'child',
      turn: { id: 'child-turn', status: 'completed', items: [] },
    });
    feed('item/started', {
      threadId: 'root',
      turnId: 'parent',
      item: {
        type: 'subAgentActivity',
        id: 'card',
        agentThreadId: 'child',
        agentPath: '/root/child',
        kind: 'started',
      },
    });
    expect(queue.map((event) => event.type)).toEqual([
      'subagentActivity',
      'textFinal',
      'terminal',
    ]);
    expect(queue.filter((event) => event.type === 'terminal')).toEqual([
      expect.objectContaining({
        parentToolUseId: 'card',
        native: expect.objectContaining({ cycleId: 'child:1' }),
      }),
    ]);
  });

  it('replays a native terminal to the next subscriber once', async () => {
    const h = harness();
    h.apply('started', 'parent');
    Reflect.apply(Reflect.get(h.context, 'linkChild'), h.context, [
      'child',
      'call-parent',
    ]);
    Reflect.apply(Reflect.get(h.context, 'bindChildTurn'), h.context, [
      'child',
      'child-turn',
    ]);
    const terminal: CodexRuntimeEvent = {
      type: 'terminal',
      contextId: 'ctx',
      processGeneration: 1,
      threadId: 'child',
      turnId: 'child-turn',
      sequence: 0,
      status: 'completed',
    };
    Reflect.apply(Reflect.get(h.context, 'admitEvent'), h.context, [
      terminal,
      'call-parent',
    ]);
    const stream = h.context.events(new AbortController().signal);
    const events = stream[Symbol.asyncIterator]();
    await expect(events.next()).resolves.toMatchObject({
      value: {
        type: 'terminal',
        parentToolUseId: 'call-parent',
        native: { cycleId: 'child:1' },
      },
    });
    await events.return?.();
    expect(Reflect.get(h.context, 'pendingNativeTerminals')).toHaveLength(0);
    h.context.events(new AbortController().signal);
    const later = [
      ...(Reflect.get(h.context, 'subscribers') as Set<{
        queue: CodexRuntimeEvent[];
      }>),
    ][0];
    expect(later?.queue).toEqual([]);
  });

  it('finishes the root after the last non-native child while a native link remains', () => {
    const h = harness();
    h.apply('started', 'parent');
    Object.assign(h.context, {
      activeTurn: 'parent',
      state: 'running',
      rootTerminalPending: true,
      turnController: new AbortController(),
      targets: new Map(),
      asyncQuestionItems: new Set(),
      pendingSpawns: new Map(),
      pendingChildParents: new Map(),
      followUps: new Set(),
    });
    Reflect.get(h.context, 'childTools').set('child', 'card');
    Reflect.get(h.context, 'childTools').set('v1-child', 'spawn');
    Reflect.apply(Reflect.get(h.context, 'admitEvent'), h.context, [
      {
        type: 'terminal',
        contextId: 'ctx',
        processGeneration: 1,
        threadId: 'v1-child',
        turnId: 'v1-turn',
        sequence: 1,
        status: 'completed',
      },
      'spawn',
    ]);
    expect(Reflect.get(h.context, 'activeTurn')).toBeUndefined();
    expect(Reflect.get(h.context, 'rootTerminalPending')).toBe(false);
  });

  it('evicts the oldest terminal native child before an active child', () => {
    const h = harness();
    for (let index = 0; index < 256; index++) {
      const id = `child-${index}`;
      const state = {
        cardToolCallId: id,
        parentThreadId: 'root',
        agentPath: id,
        lastActivityKind: 'started',
        cycleOrdinal: 1,
        cycleId: `${id}:1`,
        seenActivityKeys: new Set(),
        turnCycleByTurnId: new Map(),
        ...(index === 1 ? { lastTerminalKey: 'done' } : {}),
      };
      Reflect.get(h.context, 'nativeChildren').set(id, state);
    }
    const event: CodexRuntimeEvent = {
      type: 'subagentActivity',
      contextId: 'ctx',
      processGeneration: 1,
      threadId: 'root',
      turnId: 'parent',
      sequence: 0,
      activityId: 'new',
      cardToolCallId: 'new',
      agentThreadId: 'new',
      agentPath: '/new',
      kind: 'started',
      cycleId: '',
      cycleOrdinal: 0,
    };
    const admitted = Reflect.apply(
      Reflect.get(h.context, 'applyNativeActivity'),
      h.context,
      [event],
    );
    expect(admitted).toMatchObject({ cardToolCallId: 'new', cycleId: 'new:1' });
    expect(admitted).not.toHaveProperty('limitMessage');
    expect(h.logger.warn).not.toHaveBeenCalled();
    const children = Reflect.get(h.context, 'nativeChildren') as Map<
      string,
      unknown
    >;
    expect(children.size).toBe(256);
    expect(children.has('child-0')).toBe(true);
    expect(children.has('child-1')).toBe(false);
    expect(children.has('new')).toBe(true);
  });

  it('shows a 257th child as limited when all 256 have active cycles after earlier terminals', () => {
    const h = harness();
    Object.assign(h.context, {
      translator: new CodexEventTranslator('ctx', 1),
      state: 'running',
      activeTurn: 'parent',
      targets: new Map(),
    });
    const queue: CodexRuntimeEvent[] = [];
    Reflect.get(h.context, 'subscribers').add({
      queue,
      wake: jest.fn(),
      release: jest.fn(),
    });
    const children = Reflect.get(h.context, 'nativeChildren') as Map<
      string,
      unknown
    >;
    for (let index = 0; index < 256; index++) {
      const id = `old-${index}`;
      children.set(id, {
        cardToolCallId: id,
        parentThreadId: 'root',
        agentPath: '/old',
        lastActivityKind: 'completed',
        lastTerminalKey: JSON.stringify([id, `${id}:1`, 'completed']),
        cycleOrdinal: 1,
        cycleId: `${id}:1`,
        seenActivityKeys: new Set(),
        turnCycleByTurnId: new Map(),
      });
      Reflect.apply(Reflect.get(h.context, 'applyNativeActivity'), h.context, [
        {
          type: 'subagentActivity',
          contextId: 'ctx',
          processGeneration: 1,
          threadId: 'root',
          turnId: 'parent',
          sequence: 0,
          activityId: `restart-${index}`,
          cardToolCallId: id,
          agentThreadId: id,
          agentPath: '/old',
          kind: 'interacted',
          cycleId: '',
          cycleOrdinal: 0,
        },
      ]);
    }
    Reflect.apply(Reflect.get(h.context, 'onNotification'), h.context, [
      {
        method: 'item/started',
        params: {
          threadId: 'root',
          turnId: 'parent',
          startedAtMs: 1,
          item: {
            type: 'subAgentActivity',
            id: 'new-card',
            agentThreadId: 'new',
            agentPath: '/root/new',
            kind: 'started',
          },
        },
      },
    ]);
    expect(queue).toContainEqual(
      expect.objectContaining({
        type: 'subagentActivity',
        agentThreadId: 'new',
        cardToolCallId: 'new-card',
        kind: 'started',
        limitMessage:
          'Not tracked: native child limit (256) reached; the child may still be running.',
      }),
    );
    expect(children.size).toBe(256);
    expect(children.has('old-0')).toBe(true);
    expect(children.has('old-255')).toBe(true);
    expect(children.has('new')).toBe(false);
    expect(Reflect.get(h.context, 'childTools').has('new')).toBe(false);
    expect(h.logger.warn).toHaveBeenCalledWith(
      'Codex native child cache overflow',
      expect.objectContaining({ agentThreadId: 'new' }),
    );
  });

  it('keeps a limited native child unlinked and settled for later activity and events', () => {
    const h = harness();
    Object.assign(h.context, {
      translator: new CodexEventTranslator('ctx', 1),
      state: 'running',
      activeTurn: 'parent',
      targets: new Map(),
    });
    const queue: CodexRuntimeEvent[] = [];
    Reflect.get(h.context, 'subscribers').add({
      queue,
      wake: jest.fn(),
      release: jest.fn(),
    });
    const children = Reflect.get(h.context, 'nativeChildren') as Map<
      string,
      {
        lastTerminalKey?: string;
      }
    >;
    for (let index = 0; index < 256; index++)
      children.set(`old-${index}`, {
        cardToolCallId: `old-${index}`,
        parentThreadId: 'root',
        agentPath: '/old',
        lastActivityKind: 'started',
        cycleOrdinal: 1,
        cycleId: `old-${index}:1`,
        seenActivityKeys: new Set(),
        turnCycleByTurnId: new Map(),
      } as never);
    const childTools = Reflect.get(h.context, 'childTools') as Map<
      string,
      string
    >;
    // A spawn hint linked the child before its activity arrived.
    Reflect.apply(Reflect.get(h.context, 'linkChild'), h.context, [
      'new',
      'other-spawn',
      'root',
    ]);
    expect(childTools.get('new')).toBe('other-spawn');
    const activity = (kind: string, turnId: string) => ({
      method: 'item/started',
      params: {
        threadId: 'root',
        turnId,
        startedAtMs: 1,
        item: {
          type: 'subAgentActivity',
          id: `new-${kind}`,
          agentThreadId: 'new',
          agentPath: '/root/new',
          kind,
        },
      },
    });
    const notify = (frame: unknown) =>
      Reflect.apply(Reflect.get(h.context, 'onNotification'), h.context, [
        frame,
      ]);
    notify(activity('started', 'parent'));
    expect(childTools.has('new')).toBe(false);
    expect(Reflect.get(h.context, 'knownChildParents').has('new')).toBe(false);
    // The child's own events stay unlinked: no self-link, no buffer.
    Object.assign(h.context, {
      pendingSpawns: new Map([['root', new Set(['other-spawn'])]]),
    });
    notify({
      method: 'item/completed',
      params: {
        threadId: 'new',
        turnId: 'new-turn',
        completedAtMs: 2,
        item: { type: 'agentMessage', id: 'msg', text: 'hidden' },
      },
    });
    expect(childTools.has('new')).toBe(false);
    expect(Reflect.get(h.context, 'earlyChildEvents').has('new')).toBe(false);
    // Room in the cache must not reopen the settled card as a tracked cycle.
    const freed = children.get('old-0');
    if (freed) freed.lastTerminalKey = 'done';
    notify(activity('started', 'parent-2'));
    notify(activity('completed', 'parent-2'));
    expect(children.has('new')).toBe(false);
    expect(children.has('old-0')).toBe(true);
    expect(queue.filter((event) => event.type === 'subagentActivity')).toEqual([
      expect.objectContaining({
        agentThreadId: 'new',
        kind: 'started',
        limitMessage:
          'Not tracked: native child limit (256) reached; the child may still be running.',
      }),
    ]);
    expect(queue.some((event) => event.threadId === 'new')).toBe(false);
    expect(h.logger.warn).toHaveBeenCalledTimes(1);
  });

  it('admits native activity while an unrelated spawn is pending', () => {
    const h = harness();
    Object.assign(h.context, {
      translator: new CodexEventTranslator('ctx', 1),
      state: 'running',
      activeTurn: 'parent',
      targets: new Map(),
      pendingSpawns: new Map([['root', new Set(['other-spawn'])]]),
    });
    const queue: CodexRuntimeEvent[] = [];
    Reflect.get(h.context, 'subscribers').add({
      queue,
      wake: jest.fn(),
      release: jest.fn(),
    });
    // A child event that arrives before the activity stays buffered until the link.
    Reflect.apply(Reflect.get(h.context, 'bufferEarlyChild'), h.context, [
      {
        type: 'textFinal',
        contextId: 'ctx',
        processGeneration: 1,
        threadId: 'child',
        turnId: 'child-turn',
        sequence: 1,
        itemId: 'early',
        text: 'early answer',
      },
    ]);
    Reflect.apply(Reflect.get(h.context, 'onNotification'), h.context, [
      {
        method: 'item/started',
        params: {
          threadId: 'root',
          turnId: 'parent',
          startedAtMs: 1,
          item: {
            type: 'subAgentActivity',
            id: 'card',
            agentThreadId: 'child',
            agentPath: '/root/child',
            kind: 'started',
          },
        },
      },
    ]);
    const activity = queue.findIndex(
      (event) => event.type === 'subagentActivity',
    );
    const early = queue.findIndex((event) => event.type === 'textFinal');
    expect(activity).toBeGreaterThanOrEqual(0);
    expect(early).toBeGreaterThan(activity);
    expect(queue[early]).toMatchObject({ parentToolUseId: 'card' });
    expect(queue.some((event) => event.parentToolUseId === 'other-spawn')).toBe(
      false,
    );
    expect(Reflect.get(h.context, 'childTools').get('child')).toBe('card');
  });

  it('keeps a resumed active cycle out of eviction after an older terminal turn', () => {
    const h = harness();
    Reflect.apply(Reflect.get(h.context, 'seedSubagentActivity'), h.context, [
      {
        rootThreadId: 'root',
        threads: [
          {
            id: 'root',
            parentThreadId: null,
            turns: [
              {
                id: 'parent-1',
                status: 'completed',
                items: [
                  {
                    type: 'subAgentActivity',
                    id: 'card',
                    agentThreadId: 'child',
                    agentPath: '/root/child',
                    kind: 'started',
                  },
                ],
              },
              {
                id: 'parent-2',
                status: 'inProgress',
                items: [
                  {
                    type: 'subAgentActivity',
                    id: 'again',
                    agentThreadId: 'child',
                    agentPath: '/root/child',
                    kind: 'interacted',
                  },
                ],
              },
            ],
          },
          {
            id: 'child',
            parentThreadId: 'root',
            turns: [
              { id: 'child-1', status: 'completed', items: [] },
              { id: 'child-2', status: 'inProgress', items: [] },
            ],
          },
        ],
      },
    ]);
    const children = Reflect.get(h.context, 'nativeChildren') as Map<
      string,
      {
        lastTerminalKey?: string;
        cycleId: string;
        turnCycleByTurnId: Map<string, string>;
      }
    >;
    const child = children.get('child');
    expect(child?.cycleId).toBe('child:2');
    expect(child?.turnCycleByTurnId.get('child-1')).toBe('child:1');
    expect(child?.turnCycleByTurnId.get('child-2')).toBe('child:2');
    expect(child?.lastTerminalKey).toBeUndefined();
    for (let index = 0; index < 255; index++)
      children.set(`done-${index}`, {
        cardToolCallId: `done-${index}`,
        parentThreadId: 'root',
        agentPath: '/done',
        lastActivityKind: 'completed',
        lastTerminalKey: 'done',
        cycleOrdinal: 1,
        cycleId: `done-${index}:1`,
        seenActivityKeys: new Set(),
        turnCycleByTurnId: new Map(),
      } as never);
    Reflect.apply(Reflect.get(h.context, 'applyNativeActivity'), h.context, [
      {
        type: 'subagentActivity',
        contextId: 'ctx',
        processGeneration: 1,
        threadId: 'root',
        turnId: 'parent-2',
        sequence: 0,
        activityId: 'new',
        cardToolCallId: 'new',
        agentThreadId: 'new',
        agentPath: '/new',
        kind: 'started',
        cycleId: '',
        cycleOrdinal: 0,
      },
    ]);
    expect(children.has('child')).toBe(true);
    expect(children.has('done-0')).toBe(false);
    expect(children.has('new')).toBe(true);
  });

  it('nests child notifications that arrive after the activity link', () => {
    const h = harness();
    const subscriber = {
      queue: [] as CodexRuntimeEvent[],
      wake: jest.fn(),
      closed: false,
      release: jest.fn(),
    };
    Reflect.get(h.context, 'subscribers').add(subscriber);
    h.apply('started', 'turn-1');
    Reflect.apply(Reflect.get(h.context, 'linkChild'), h.context, [
      'child',
      'call-turn-1',
      'root',
    ]);
    const event: CodexRuntimeEvent = {
      type: 'textFinal',
      contextId: 'ctx',
      processGeneration: 1,
      threadId: 'child',
      turnId: 'child-turn',
      sequence: 1,
      itemId: 'message',
      text: 'answer',
    };
    Reflect.apply(Reflect.get(h.context, 'admitEvent'), h.context, [
      event,
      'call-turn-1',
    ]);
    expect(subscriber.queue).toContainEqual(
      expect.objectContaining({
        type: 'textFinal',
        parentToolUseId: 'call-turn-1',
        parentThreadId: 'root',
      }),
    );
  });

  it('ignores an unbound terminal and a late terminal from an older child turn', () => {
    const h = harness();
    h.apply('started', 'parent-1');
    Reflect.apply(Reflect.get(h.context, 'linkChild'), h.context, [
      'child',
      'call-parent-1',
      'root',
    ]);
    const terminal = (turnId: string): CodexRuntimeEvent => ({
      type: 'terminal',
      contextId: 'ctx',
      processGeneration: 1,
      threadId: 'child',
      turnId,
      sequence: 1,
      status: 'completed',
    });
    Reflect.apply(Reflect.get(h.context, 'admitEvent'), h.context, [
      terminal('unbound'),
      'call-parent-1',
    ]);
    expect(Reflect.get(h.context, 'terminalTurns').size).toBe(0);
    Reflect.apply(Reflect.get(h.context, 'bindChildTurn'), h.context, [
      'child',
      'old-turn',
    ]);
    h.apply('interacted', 'parent-2');
    Reflect.apply(Reflect.get(h.context, 'admitEvent'), h.context, [
      terminal('old-turn'),
      'call-parent-1',
    ]);
    expect(Reflect.get(h.context, 'terminalTurns').size).toBe(0);
  });

  it('lets structured failure override completed only within its bound cycle', () => {
    const h = harness();
    h.apply('started', 'parent-1');
    Reflect.apply(Reflect.get(h.context, 'linkChild'), h.context, [
      'child',
      'call-parent-1',
      'root',
    ]);
    Reflect.apply(Reflect.get(h.context, 'bindChildTurn'), h.context, [
      'child',
      'child-1',
    ]);
    h.apply('completed', 'parent-1');
    const failure: CodexRuntimeEvent = {
      type: 'terminal',
      contextId: 'ctx',
      processGeneration: 1,
      threadId: 'child',
      turnId: 'child-1',
      sequence: 1,
      status: 'failed',
    };
    Reflect.apply(Reflect.get(h.context, 'admitEvent'), h.context, [
      failure,
      'call-parent-1',
    ]);
    const native = Reflect.get(h.context, 'nativeChildren').get('child');
    expect(native.lastTerminalKey).toContain('failed');
    h.apply('interacted', 'parent-2');
    const before = native.lastTerminalKey;
    Reflect.apply(Reflect.get(h.context, 'admitEvent'), h.context, [
      { ...failure, sequence: 2 },
      'call-parent-1',
    ]);
    expect(native.lastTerminalKey).toBe(before);
  });

  it('seeds the first card and completed terminal from parent history', () => {
    const h = harness();
    const history = {
      rootThreadId: 'root',
      threads: [
        {
          id: 'root',
          turns: [
            {
              id: 'parent-turn',
              items: [
                {
                  type: 'subAgentActivity',
                  id: 'spawn',
                  agentThreadId: 'child',
                  agentPath: '/root/native_vortex',
                  kind: 'started',
                },
                {
                  type: 'subAgentActivity',
                  id: 'done',
                  agentThreadId: 'child',
                  agentPath: '/root/native_vortex',
                  kind: 'completed',
                },
              ],
            },
          ],
        },
      ],
    };
    Reflect.apply(Reflect.get(h.context, 'seedSubagentActivity'), h.context, [
      history,
    ]);
    expect(Reflect.get(h.context, 'childTools').get('child')).toBe('spawn');
    expect(
      Reflect.apply(Reflect.get(h.context, 'applyNativeActivity'), h.context, [
        {
          type: 'subagentActivity',
          contextId: 'ctx',
          processGeneration: 1,
          threadId: 'root',
          turnId: 'parent-turn',
          sequence: 1,
          activityId: 'done',
          cardToolCallId: 'done',
          agentThreadId: 'child',
          agentPath: '/root/native_vortex',
          kind: 'completed',
          cycleOrdinal: 0,
          cycleId: '',
        },
      ]),
    ).toBeUndefined();
  });

  it('seeds nested subAgentActivity from child threads', () => {
    const h = harness();
    const history = {
      rootThreadId: 'root',
      threads: [
        {
          id: 'root',
          parentThreadId: null,
          turns: [
            {
              id: 'parent-turn',
              items: [
                {
                  type: 'subAgentActivity',
                  id: 'spawn-child',
                  agentThreadId: 'child',
                  agentPath: '/root/vortex',
                  kind: 'started',
                },
              ],
            },
          ],
        },
        {
          id: 'child',
          parentThreadId: 'root',
          turns: [
            {
              id: 'child-turn',
              items: [
                {
                  type: 'subAgentActivity',
                  id: 'spawn-grandchild',
                  agentThreadId: 'grandchild',
                  agentPath: '/root/vortex/nested',
                  kind: 'started',
                },
                {
                  type: 'subAgentActivity',
                  id: 'done-grandchild',
                  agentThreadId: 'grandchild',
                  agentPath: '/root/vortex/nested',
                  kind: 'completed',
                },
              ],
            },
          ],
        },
      ],
    };
    Reflect.apply(Reflect.get(h.context, 'seedSubagentActivity'), h.context, [
      history,
    ]);
    // Verify root child is linked
    expect(Reflect.get(h.context, 'childTools').get('child')).toBe(
      'spawn-child',
    );
    // Verify grandchild from nested thread is also seeded
    const nativeChildren = Reflect.get(h.context, 'nativeChildren') as Map<
      string,
      unknown
    >;
    expect(nativeChildren.has('grandchild')).toBe(true);
    const grandchildState = nativeChildren.get('grandchild');
    expect(grandchildState).toMatchObject({
      agentPath: '/root/vortex/nested',
      lastActivityKind: 'completed',
    });
  });

  it('rejects late approvals for child turns recorded as terminal via !terminalTurns.has(turnId) guard', () => {
    const h = harness();
    h.apply('started', 'parent-1');
    Reflect.apply(Reflect.get(h.context, 'linkChild'), h.context, [
      'child',
      'call-parent-1',
      'root',
    ]);
    Reflect.apply(Reflect.get(h.context, 'bindChildTurn'), h.context, [
      'child',
      'child-turn-1',
    ]);

    const childTools = Reflect.get(h.context, 'childTools') as Map<
      string,
      string
    >;
    const childTurns = Reflect.get(h.context, 'childTurns') as Map<
      string,
      string
    >;
    const terminalTurns = Reflect.get(
      h.context,
      'terminalTurns',
    ) as Set<string>;

    const isChildTurnBefore = (threadId: string, turnId: string) =>
      childTools.has(threadId) &&
      childTurns.get(threadId) === turnId &&
      !terminalTurns.has(turnId);

    expect(isChildTurnBefore('child', 'child-turn-1')).toBe(true);

    const terminal: CodexRuntimeEvent = {
      type: 'terminal',
      contextId: 'ctx',
      processGeneration: 1,
      threadId: 'child',
      turnId: 'child-turn-1',
      sequence: 1,
      status: 'completed',
    };
    Reflect.apply(Reflect.get(h.context, 'admitEvent'), h.context, [
      terminal,
      'call-parent-1',
    ]);

    expect(terminalTurns.has('child-turn-1')).toBe(true);

    const isChildTurnAfter = (threadId: string, turnId: string) =>
      childTools.has(threadId) &&
      childTurns.get(threadId) === turnId &&
      !terminalTurns.has(turnId);

    expect(isChildTurnAfter('child', 'child-turn-1')).toBe(false);
  });

  it('demonstrates guard is necessary: without !terminalTurns.has(turnId), late approval would be accepted', () => {
    const h = harness();
    h.apply('started', 'parent-1');
    Reflect.apply(Reflect.get(h.context, 'linkChild'), h.context, [
      'child',
      'call-parent-1',
      'root',
    ]);
    Reflect.apply(Reflect.get(h.context, 'bindChildTurn'), h.context, [
      'child',
      'child-turn-2',
    ]);

    const terminal: CodexRuntimeEvent = {
      type: 'terminal',
      contextId: 'ctx',
      processGeneration: 1,
      threadId: 'child',
      turnId: 'child-turn-2',
      sequence: 1,
      status: 'completed',
    };
    Reflect.apply(Reflect.get(h.context, 'admitEvent'), h.context, [
      terminal,
      'call-parent-1',
    ]);

    const terminalTurns = Reflect.get(
      h.context,
      'terminalTurns',
    ) as Set<string>;
    const childTools = Reflect.get(h.context, 'childTools') as Map<
      string,
      string
    >;
    const childTurns = Reflect.get(h.context, 'childTurns') as Map<
      string,
      string
    >;

    const isChildTurnWithoutGuard = (threadId: string, turnId: string) =>
      childTools.has(threadId) && childTurns.get(threadId) === turnId;

    expect(isChildTurnWithoutGuard('child', 'child-turn-2')).toBe(true);

    const isChildTurnWithGuard = (threadId: string, turnId: string) =>
      childTools.has(threadId) &&
      childTurns.get(threadId) === turnId &&
      !terminalTurns.has(turnId);

    expect(isChildTurnWithGuard('child', 'child-turn-2')).toBe(false);
  });
});

it('flushes v1 child notifications once toolStarted supplies agentThreadIds', () => {
  const logger = {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const context = Object.assign(Object.create(RuntimeContext.prototype), {
    committedIdentity: {
      contextId: 'ctx',
      processGeneration: 1,
      threadId: 'root',
    },
    state: 'running',
    activeTurn: 'parent',
    translator: new CodexEventTranslator('ctx', 1),
    childTools: new Map(),
    childParentThreads: new Map(),
    knownChildParents: new Map(),
    pendingChildParents: new Map(),
    pendingSpawns: new Map(),
    nativeChildren: new Map(),
    limitedNativeChildren: new Set(),
    earlyChildEvents: new Map(),
    earlyChildCount: 0,
    childTurns: new Map(),
    terminalTurns: new Set(),
    unlinkedMethodsLogged: new Set(),
    targets: new Map(),
    subscribers: new Set(),
    sequence: 0,
    options: { logger },
  }) as RuntimeContext;
  const queue: CodexRuntimeEvent[] = [];
  Reflect.get(context, 'subscribers').add({
    queue,
    wake: jest.fn(),
    release: jest.fn(),
  });
  const feed = (method: string, params: Record<string, unknown>) =>
    Reflect.apply(Reflect.get(context, 'onNotification'), context, [
      {
        method,
        params:
          method === 'item/started'
            ? { ...params, startedAtMs: 1 }
            : method === 'item/completed'
              ? { ...params, completedAtMs: 1 }
              : params,
      },
    ]);
  feed('item/completed', {
    threadId: 'child',
    turnId: 'child-turn',
    item: { type: 'agentMessage', id: 'msg', text: 'early' },
  });
  feed('item/started', {
    threadId: 'root',
    turnId: 'parent',
    item: {
      type: 'collabAgentToolCall',
      id: 'spawn',
      senderThreadId: 'root',
      receiverThreadIds: ['child'],
      status: 'inProgress',
      tool: 'spawnAgent',
      agentsStates: {},
      prompt: 'Inspect',
    },
  });
  expect(
    queue.filter(
      (event) => event.type === 'textFinal' && event.threadId === 'child',
    ),
  ).toEqual([
    expect.objectContaining({ parentToolUseId: 'spawn', text: 'early' }),
  ]);
});

describe('CodexContext thread frame boundary', () => {
  const profileInput = {
    session: {
      contextId: 'context',
      providerId: 'codex',
      workspaceId: 'workspace',
      cwd: '/work',
      model: 'model',
      permissionLevel: 'ask',
      systemPrompt: 'System',
      developerPrompt: 'Developer',
    },
    defaultHome: '/home',
    paths: {
      platform: 'posix',
      baseDirectory: '/',
      entries: {
        '/work': { kind: 'directory', realpath: '/work' },
        '/home': { kind: 'directory', realpath: '/home' },
      },
    },
  } as const;

  function wireContext(profile: CodexExecutionProfile) {
    const config = buildCodexThreadConfig(profile);
    const api =
      profile.apiProvider &&
      mergeCodexApiProviderConfig(config, profile.apiProvider);
    const materializeEnv = jest.fn();
    const logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
    const request = jest
      .fn()
      .mockResolvedValueOnce({
        thread: { id: 'root', turns: [] },
        model: 'model',
      })
      .mockResolvedValueOnce({
        turn: { id: 'first', status: 'completed', items: [] },
      })
      .mockResolvedValueOnce({
        turn: { id: 'second', status: 'inProgress', items: [] },
      });
    const store = {
      persist: jest.fn(),
      markInactive: jest.fn(),
      read: jest.fn(),
    };
    store.persist.mockResolvedValue(undefined);
    const context = new RuntimeContext(
      {
        spawner: { spawnProcess: jest.fn() },
        selectionSnapshot: {
          selectForOpen: jest.fn(),
          current: jest.fn(),
          activateFallback: jest.fn(),
          markUnsupported: jest.fn(),
        },
        executable: {
          path: '/codex',
          version: 'test',
          source: 'bundled',
          reason: 'test',
        },
        store,
        sink: { request: jest.fn() },
        clock: { now: jest.fn(), setTimeout: jest.fn() },
        logger,
        ...(api && {
          modelProvider: api.modelProvider,
          apiCredential: { revision: 1, materializeEnv },
        }),
      },
      new CodexPermissionRuleStore(),
      profile,
      1,
      api?.config ?? config,
      jest.fn(),
    );
    const exited = Promise.resolve();
    Reflect.set(context, 'process', {
      start: jest.fn(),
      close: jest.fn(),
      request,
      exited,
      verifiedCodexHome: '/home',
    });
    return { context, request, store, exited, logger, materializeEnv };
  }

  function apiFixture() {
    const admitChatDispatch = jest.fn().mockResolvedValue(true);
    const profile = buildCodexExecutionProfile({
      ...profileInput,
      session: {
        ...profileInput.session,
        providerId: 'codex-api',
        consumer: 'chat',
      },
    });
    const admittedProfile = { ...profile, admitChatDispatch };
    const fixture = wireContext(admittedProfile);
    fixture.request
      .mockReset()
      .mockResolvedValueOnce({
        thread: { id: 'root', turns: [] },
        modelProvider: 'ptah-api',
        model: 'model',
      })
      .mockResolvedValueOnce({
        turn: { id: 'turn', status: 'inProgress', items: [] },
      });
    const identity = {
      threadId: 'root',
      processGeneration: 0,
      contextId: 'context',
      workspaceId: 'workspace',
      normalizedHome: '/home',
      providerId: 'codex-api',
      apiTransport: 'env-key' as const,
      profileFingerprint: profile.profileFingerprint,
    };
    return { ...fixture, identity, admitChatDispatch };
  }

  it('preserves the API transport in the fingerprint after a policy update', async () => {
    const { context } = apiFixture();
    const expected = buildCodexExecutionProfile({
      ...profileInput,
      session: {
        ...profileInput.session,
        providerId: 'codex-api',
        consumer: 'chat',
        permissionLevel: 'plan',
      },
    });
    await context.open();
    await context.updateNextTurn({ permissionLevel: 'plan' });
    expect(context.identity.profileFingerprint).toBe(
      expected.profileFingerprint,
    );
    expect(context.identity.apiTransport).toBe('env-key');
    await context.close();
  });

  it('refuses API open without a host admission callback', async () => {
    const { context, request } = wireContext(
      buildCodexExecutionProfile({
        ...profileInput,
        session: {
          ...profileInput.session,
          providerId: 'codex-api',
          consumer: 'chat',
        },
      }),
    );
    await expect(context.open()).rejects.toMatchObject({
      code: 'codexApiKeyUnavailable',
    });
    expect(request).not.toHaveBeenCalled();
    await context.close();
  });

  it('refuses a custom provider response on a subscription thread', async () => {
    const { context, request, store } = wireContext(
      buildCodexExecutionProfile({
        ...profileInput,
        session: {
          ...profileInput.session,
          providerId: 'openai-codex',
          consumer: 'chat',
        },
      }),
    );
    request
      .mockReset()
      .mockResolvedValue({ thread: { id: 'root' }, modelProvider: 'ptah-api' });
    await expect(context.open()).rejects.toMatchObject({
      code: 'codexApiProviderUnsupported',
    });
    expect(store.persist).not.toHaveBeenCalled();
    await context.close();
  });

  it.each(['thread/start', 'thread/resume'])(
    'binds %s and billing to the verified API child',
    async (method) => {
      const {
        context,
        request,
        store,
        identity,
        admitChatDispatch,
        materializeEnv,
      } = apiFixture();
      expect(await context.readBillingMode()).toBe('unknown');
      await context.open(method === 'thread/start' ? undefined : identity);
      expect(request).toHaveBeenCalledWith(
        method,
        expect.objectContaining({
          modelProvider: 'ptah-api',
          config: expect.objectContaining({
            model_providers: {
              'ptah-api': expect.objectContaining({
                env_key: 'PTAH_CODEX_API_KEY',
                base_url: 'https://api.openai.com/v1',
              }),
            },
          }),
        }),
      );
      expect(store.persist).toHaveBeenCalledWith({
        ...identity,
        processGeneration: 1,
      });
      expect(await context.readBillingMode()).toBe('api-key');
      await context.startTurn({ text: 'hello' });
      expect(request.mock.calls.map(([name]) => name)).toEqual([
        method,
        'turn/start',
      ]);
      expect(admitChatDispatch).toHaveBeenCalledTimes(3);
      expect(admitChatDispatch).toHaveBeenCalledWith('/home', 'codex-api');
      expect(materializeEnv).not.toHaveBeenCalled();
      await context.close();
      expect(await context.readBillingMode()).toBe('unknown');
    },
  );

  it.each([{ providerId: 'openai-codex' }, { apiTransport: undefined }])(
    'rejects contradictory resume %j before startup',
    async (patch) => {
      const { context, identity, request } = apiFixture();
      await expect(context.open({ ...identity, ...patch })).rejects.toThrow(
        'different Codex provider',
      );
      expect(context['process'].start).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
      await context.close();
    },
  );

  it('sends four images of the composer size limit and refuses a turn above the frame limit', async () => {
    const { context, request, logger } = apiFixture();
    await context.open(undefined);
    logger.warn.mockClear();
    const image = {
      type: 'image' as const,
      mediaType: 'image/png',
      // 5 MB decoded is about 7 MB of base64.
      data: 'A'.repeat(Math.ceil((5 * 1024 * 1024) / 3) * 4),
    };
    // Five such images do not fit in one frame. The turn is refused before
    // any write, so the shared process is not torn down.
    await expect(
      context.startTurn({
        text: 'five',
        attachments: [image, image, image, image, image],
      }),
    ).rejects.toMatchObject({
      name: 'CodexTurnTooLargeError',
      reason: 'images',
      message: expect.stringContaining('fewer or smaller images'),
    });
    const text = 'x'.repeat(33 * 1024 * 1024);
    await expect(context.startTurn({ text })).rejects.toMatchObject({
      name: 'CodexTurnTooLargeError',
      reason: 'text',
    });
    expect(request.mock.calls.map(([name]) => name)).toEqual(['thread/start']);
    await context.startTurn({
      text: 'four',
      attachments: [image, image, image, image],
    });
    await expect(context.steer({ text }, 'turn')).rejects.toMatchObject({
      name: 'CodexTurnTooLargeError',
      reason: 'text',
    });
    expect(request.mock.calls.map(([name]) => name)).toEqual([
      'thread/start',
      'turn/start',
    ]);
    // Count the ASCII payloads separately to avoid serializing large copies.
    const imageBytes =
      Buffer.byteLength(
        JSON.stringify([
          { type: 'text', text: 'five' },
          ...Array.from({ length: 5 }, () => ({
            type: 'image',
            url: 'data:image/png;base64,',
          })),
        ]),
      ) +
      5 * image.data.length;
    const textBytes =
      Buffer.byteLength(JSON.stringify([{ type: 'text', text: '' }])) +
      text.length;
    const inputWarning = (
      method: string,
      category: string,
      byteSize: number,
    ) => [
      'Codex turn refused',
      {
        method,
        stage: 'input',
        category,
        byteSize,
        limitBytes: CODEX_OUTBOUND_FRAME_BYTES - 256 * 1024,
      },
    ];
    expect(JSON.stringify(logger.warn.mock.calls).length).toBeLessThan(1024);
    expect(logger.warn.mock.calls).toStrictEqual([
      inputWarning('turn/start', 'images', imageBytes),
      inputWarning('turn/start', 'text', textBytes),
      inputWarning('turn/steer', 'text', textBytes),
    ]);
    await context.close();
  });

  it.each([true, false])(
    'refuses provider fallback before persisting (resume %s)',
    async (resume) => {
      const { context, identity, request, store } = apiFixture();
      request
        .mockReset()
        .mockResolvedValue({ thread: { id: 'root' }, modelProvider: 'openai' });
      await expect(
        context.open(resume ? identity : undefined),
      ).rejects.toMatchObject({
        code: 'codexApiProviderUnsupported',
      });
      expect(store.persist).not.toHaveBeenCalled();
      expect(context['process'].close).toHaveBeenCalled();
      await context.close();
    },
  );

  it.each(['open', 'start', 'steer', 'feedback', 'compact'])(
    'closes on failed API admission at %s without dispatching or retaining the cause',
    async (operation) => {
      const { context, admitChatDispatch, request, logger } = apiFixture();
      if (operation !== 'open') await context.open();
      if (operation === 'steer' || operation === 'feedback')
        await context.startTurn({ text: 'hello' });
      request.mockClear();
      const sentinel = 'sk-test-fake-0000';
      admitChatDispatch.mockRejectedValueOnce(new Error(sentinel));
      if (operation === 'feedback') {
        await context['deliverDenialFeedback']('feedback', 'turn');
      } else {
        const result =
          operation === 'open'
            ? context.open()
            : operation === 'compact'
              ? context.compact()
              : operation === 'start'
                ? context.startTurn({ text: 'start' })
                : context.steer({ text: 'steer' });
        await expect(result).rejects.toMatchObject({
          message: 'codexApiKeyUnavailable',
        });
        await expect(result).rejects.not.toHaveProperty('cause');
      }
      expect(request).not.toHaveBeenCalled();
      expect(context['process'].close).toHaveBeenCalled();
      expect(
        JSON.stringify(
          Object.values(logger).map((fn) => fn.mock.calls),
        ).includes(sentinel),
      ).toBe(false);
      await context.close();
    },
  );

  it.each(['startTurn', 'steer'] as const)(
    'refuses %s after delayed payer admission without closing the context',
    async (operation) => {
      const { context, admitChatDispatch, request } = apiFixture();
      await context.open();
      if (operation === 'steer') await context.startTurn({ text: 'initial' });
      request.mockClear();
      let releasePayer!: (admitted: boolean) => void;
      let payerEntered!: () => void;
      const entered = new Promise<void>((resolve) => {
        payerEntered = resolve;
      });
      admitChatDispatch.mockImplementationOnce(() => {
        payerEntered();
        return new Promise<boolean>((resolve) => {
          releasePayer = resolve;
        });
      });
      const refusal = Object.assign(new Error('Desktop grant active'), {
        code: 'DESKTOP_GRANT_ACTIVE',
      });
      let grantActive = false;
      const beforeSubmit = jest.fn(() => {
        if (grantActive) throw refusal;
      });
      const pending = context[operation]({ text: 'refused', beforeSubmit });
      await entered;
      expect(beforeSubmit).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
      grantActive = true;
      releasePayer(true);
      await expect(pending).rejects.toBe(refusal);
      await expect(pending).rejects.toMatchObject({
        code: 'DESKTOP_GRANT_ACTIVE',
      });
      expect(beforeSubmit).toHaveBeenCalledTimes(1);
      expect(request).not.toHaveBeenCalled();
      expect(context['process'].close).not.toHaveBeenCalled();
      request.mockResolvedValueOnce(
        operation === 'steer'
          ? { turnId: 'turn' }
          : { turn: { id: 'turn', status: 'inProgress', items: [] } },
      );
      await expect(
        context[operation]({ text: 'retry' }),
      ).resolves.toMatchObject({ turnId: 'turn' });
      await context.close();
    },
  );

  it.each(['startTurn', 'steer'] as const)(
    'submits %s normally after delayed payer admission without a callback',
    async (operation) => {
      const { context, admitChatDispatch, request } = apiFixture();
      await context.open();
      if (operation === 'steer') await context.startTurn({ text: 'initial' });
      request.mockClear();
      let releasePayer!: (admitted: boolean) => void;
      let payerEntered!: () => void;
      const entered = new Promise<void>((resolve) => {
        payerEntered = resolve;
      });
      admitChatDispatch.mockImplementationOnce(() => {
        payerEntered();
        return new Promise<boolean>((resolve) => {
          releasePayer = resolve;
        });
      });
      if (operation === 'steer')
        request.mockResolvedValueOnce({ turnId: 'turn' });
      const pending = context[operation]({ text: 'accepted' });
      await entered;
      expect(request).not.toHaveBeenCalled();
      releasePayer(true);
      await expect(pending).resolves.toMatchObject({ turnId: 'turn' });
      expect(request).toHaveBeenCalledTimes(1);
      expect(request).toHaveBeenCalledWith(
        operation === 'steer' ? 'turn/steer' : 'turn/start',
        expect.objectContaining({
          input: expect.arrayContaining([
            expect.objectContaining({ text: 'accepted' }),
          ]),
        }),
      );
      expect(context['process'].close).not.toHaveBeenCalled();
      await context.close();
    },
  );

  it.each(['model', 'permission', 'revocation'])(
    'refuses %s drift during native payer admission',
    async (field) => {
      const { context, admitChatDispatch, request } = apiFixture();
      await context.open();
      let approved = true;
      admitChatDispatch.mockImplementationOnce(async () => {
        approved = false;
        return true;
      });
      request.mockClear();
      const guarded = {
        text: 'turn',
        checkBeforeDispatch: () => {
          if (!approved) throw new Error(field);
        },
      };
      await expect(context.startTurn(guarded)).rejects.toThrow(field);
      expect(request).not.toHaveBeenCalledWith('turn/start', expect.anything());
      await context.startTurn({ text: 'unguarded' });
      expect(request).toHaveBeenCalledWith('turn/start', expect.anything());
      await context.close();
    },
  );

  it('passes the native child route to the synchronous admission check', async () => {
    const { context } = apiFixture();
    await context.open();
    await context.updateNextTurn({
      permissionLevel: 'plan',
      model: 'selected',
    });
    const checkBeforeDispatch = jest.fn(() => {
      throw new Error('withdrawn');
    });
    const turn = { text: 'test', checkBeforeDispatch };
    await expect(context.startTurn(turn)).rejects.toThrow('withdrawn');
    expect(checkBeforeDispatch).toHaveBeenCalledWith({
      target: 'codex-api',
      model: 'selected',
      network: false,
      permission: 'plan',
      cwd: expect.any(String),
    });
    await context.close();
  });

  it('reports the effective next-turn sandbox, live model and permission', async () => {
    const { context } = apiFixture();
    await context.open();
    await context.updateNextTurn({
      permissionLevel: 'plan',
      model: 'selected',
    });
    expect(context.effectiveRoute()).toEqual({
      target: 'codex-api',
      model: 'selected',
      network: 'deny',
      permission: 'plan',
    });
    await context.updateNextTurn({ permissionLevel: 'yolo' });
    expect(context.effectiveRoute()).toMatchObject({
      network: 'allow',
      permission: 'yolo',
    });
    await context.close();
    expect(context.effectiveRoute()).toBeUndefined();
  });

  it('rechecks the generation after an asynchronous API host admission', async () => {
    const { context, admitChatDispatch } = apiFixture();
    await context.open();
    admitChatDispatch.mockImplementationOnce(async () => {
      Reflect.set(context, 'generation', 2);
      return true;
    });
    expect(await context.readBillingMode()).toBe('unknown');
    expect(context['process'].close).toHaveBeenCalled();
    await context.close();
  });
  it('forwards the process exit receipt', () => {
    const profile = buildCodexExecutionProfile({
      ...profileInput,
      session: { ...profileInput.session, consumer: 'chat' },
    });
    const { context, exited } = wireContext(profile);
    expect(context.exited).toBe(exited);
  });

  it.each(['default', 'none'] as const)(
    'opens and runs an ephemeral background thread with tool policy %s',
    async (toolPolicy) => {
      const profile = buildCodexExecutionProfile({
        ...profileInput,
        session: {
          ...profileInput.session,
          consumer: 'background',
          codexSandboxMode: 'danger-full-access',
          background: {
            toolPolicy,
            disabledUserMcpServers: ['ptah', 'remote'],
          },
        },
      });
      const { context, request, store } = wireContext(profile);
      const toolsOff = toolPolicy === 'none';
      await context.open();
      expect(request).toHaveBeenNthCalledWith(1, 'thread/start', {
        approvalPolicy: 'never',
        approvalsReviewer: 'user',
        baseInstructions: 'System',
        developerInstructions: 'Developer',
        cwd: '/work',
        model: 'model',
        sandbox: toolsOff ? 'read-only' : 'workspace-write',
        ephemeral: true,
        config: {
          agents: { enabled: false },
          features: {
            plugins: false,
            apps: false,
            ...(toolsOff
              ? {
                  shell_tool: false,
                  unified_exec: false,
                  apply_patch_freeform: false,
                }
              : {}),
          },
          skills: { include_instructions: false },
          web_search: 'disabled',
          approval_policy: 'never',
          ...(toolsOff
            ? {
                mcp_servers: {
                  ptah: { enabled: false },
                  remote: { enabled: false },
                },
              }
            : {
                sandbox_workspace_write: {
                  network_access: false,
                  writable_roots: ['/work'],
                  exclude_slash_tmp: true,
                  exclude_tmpdir_env_var: true,
                },
              }),
        },
      });
      expect(context.identity.threadId).toBe('root');

      const expectedTurn = {
        threadId: 'root',
        input: [{ type: 'text', text: 'hello' }],
        approvalPolicy: 'never',
        approvalsReviewer: 'user',
        cwd: '/work',
        effort: null,
        model: 'model',
        sandboxPolicy: toolsOff
          ? { type: 'readOnly', networkAccess: false }
          : {
              type: 'workspaceWrite',
              networkAccess: false,
              writableRoots: ['/work'],
              excludeSlashTmp: true,
              excludeTmpdirEnvVar: true,
            },
      };
      const outputSchema = {
        type: 'object',
        properties: { answer: { type: 'string' } },
        required: ['answer'],
      };
      await context.startTurn({ text: 'hello', outputSchema });
      expect(request).toHaveBeenNthCalledWith(2, 'turn/start', {
        ...expectedTurn,
        outputSchema,
      });
      await context.updateNextTurn({ permissionLevel: 'yolo' });
      await context.startTurn({ text: 'hello' });
      expect(request).toHaveBeenNthCalledWith(3, 'turn/start', expectedTurn);
      await context.close();
      expect(store.persist).not.toHaveBeenCalled();
      expect(store.markInactive).not.toHaveBeenCalled();
    },
  );

  it.each(['chat', 'gateway', 'lane', 'usage'] as const)(
    'preserves the serialized %s thread and turn payloads',
    async (consumer) => {
      const lane = consumer === 'lane';
      const profile = buildCodexExecutionProfile({
        ...profileInput,
        session: {
          ...profileInput.session,
          consumer,
          codexSandboxMode: 'workspace-write-no-network',
          ...(lane
            ? { lane: { suppressedTools: [], explicitFullAccess: false } }
            : {
                mcpServers: [
                  {
                    name: 'local',
                    transport: 'stdio',
                    command: 'server',
                    args: [],
                    envReferences: {},
                  },
                ],
              }),
        },
      });
      const { context, request, store } = wireContext(profile);
      await context.open();
      await context.startTurn({ text: 'hello' });
      await context.close();

      const usage = consumer === 'usage';
      const approvalPolicy = lane
        ? 'never'
        : usage
          ? {
              granular: {
                mcp_elicitations: true,
                rules: true,
                sandbox_approval: true,
                request_permissions: true,
                skill_approval: true,
              },
            }
          : 'untrusted';
      expect(JSON.stringify(request.mock.calls)).toBe(
        JSON.stringify([
          [
            'thread/start',
            {
              approvalPolicy,
              approvalsReviewer: 'user',
              baseInstructions: 'System',
              developerInstructions: 'Developer',
              config: lane
                ? {
                    agents: { enabled: false },
                    features: { plugins: false, apps: false },
                    skills: { include_instructions: false },
                    web_search: 'disabled',
                    approval_policy: 'never',
                  }
                : { 'mcp_servers.local': { command: 'server', args: [] } },
              cwd: '/work',
              model: 'model',
              sandbox: usage ? 'read-only' : 'workspace-write',
            },
          ],
          [
            'turn/start',
            {
              threadId: 'root',
              input: [{ type: 'text', text: 'hello' }],
              approvalPolicy,
              approvalsReviewer: 'user',
              cwd: '/work',
              effort: null,
              model: 'model',
              sandboxPolicy: usage
                ? { type: 'readOnly', networkAccess: false }
                : {
                    type: 'workspaceWrite',
                    networkAccess: false,
                    writableRoots: ['/work'],
                  },
            },
          ],
        ]),
      );
      expect(store.persist).toHaveBeenCalledWith(context.identity);
      expect(store.markInactive).toHaveBeenCalledWith(context.identity);
    },
  );

  it.each(['thread/start', 'thread/resume'] as const)(
    'reports native settings from %s and subsequent root settings frames',
    async (method) => {
      const request = jest
        .fn()
        .mockResolvedValueOnce({
          thread: { id: 'root', turns: [] },
          model: 'server/model',
          reasoningEffort: 'server-effort',
        })
        .mockResolvedValueOnce({ turn: { id: 'turn', status: 'inProgress' } });
      const sandboxPolicy = { mode: 'read-only', networkAccess: false };
      const identity = {
        threadId: 'root',
        contextId: 'context',
        processGeneration: 1,
        normalizedHome: '/home',
        workspaceId: '/work',
        providerId: 'openai-codex',
        profileFingerprint: 'fp',
      };
      const context = Object.assign(Object.create(RuntimeContext.prototype), {
        state: 'opening',
        generation: 1,
        operation: Promise.resolve(),
        process: { start: jest.fn(), request, verifiedCodexHome: '/home' },
        profile: {
          ...identity,
          cwd: '/work',
          instructionSources: [],
          attachments: [],
          model: 'requested-model',
          approvalPolicy: 'never',
          sandboxPolicy,
        },
        settings: { model: 'requested-model', effort: 'low' },
        levelPolicy: { approvalPolicy: 'never', sandboxPolicy },
        options: {
          store: { persist: jest.fn().mockResolvedValue(undefined) },
          logger: { debug: jest.fn() },
        },
        translator: new CodexEventTranslator('context', 1),
        terminalTurns: new Set<string>(),
        childTools: new Map([['child', 'spawn']]),
        nativeChildren: new Map(),
        unlinkedMethodsLogged: new Set<string>(),
      }) as RuntimeContext;
      await context.open(method === 'thread/resume' ? identity : undefined);
      expect(request).toHaveBeenNthCalledWith(
        1,
        method,
        expect.objectContaining({ model: 'requested-model' }),
      );
      expect(context.reportedSettings()).toEqual({
        model: 'server/model',
        effort: 'server-effort',
      });

      await context.startTurn({
        text: 'hello',
        preservePendingUserInput: true,
      });
      expect(request).toHaveBeenNthCalledWith(
        2,
        'turn/start',
        expect.objectContaining({ model: 'requested-model', effort: 'low' }),
      );
      expect(context.reportedSettings()).toEqual({
        model: 'server/model',
        effort: 'server-effort',
      });

      const settingsUpdate = (
        threadId: string,
        threadSettings: Record<string, unknown>,
      ) => {
        Reflect.apply(Reflect.get(context, 'onNotification'), context, [
          {
            method: 'thread/settings/updated',
            params: { threadId, threadSettings },
          },
        ]);
      };
      settingsUpdate('child', { model: 'child-model', effort: 'child-effort' });
      expect(context.reportedSettings()).toEqual({
        model: 'server/model',
        effort: 'server-effort',
      });
      settingsUpdate('root', {
        model: 'server/new-model',
        effort: 'new-effort',
      });
      expect(context.reportedSettings()).toEqual({
        model: 'server/new-model',
        effort: 'new-effort',
      });
      settingsUpdate('root', {
        model: 'server/new-model',
        reasoningEffort: 'another-effort',
      });
      expect(context.reportedSettings().effort).toBe('another-effort');
      settingsUpdate('root', { model: 'server/model-only' });
      expect(context.reportedSettings()).toEqual({
        model: 'server/model-only',
        effort: 'another-effort',
      });
      settingsUpdate('root', {
        model: 'server/model-only',
        effort: null,
        reasoningEffort: ' high ',
      });
      expect(context.reportedSettings().effort).toBe('high');
      settingsUpdate('root', {
        model: 'server/model-only',
        effort: '  ',
        reasoningEffort: 'low',
      });
      expect(context.reportedSettings().effort).toBe('low');
      settingsUpdate('root', { model: 'server/model-only', effort: '' });
      expect(context.reportedSettings().effort).toBeNull();
      settingsUpdate('root', { model: 'server/new-model', effort: null });
      expect(context.reportedSettings().effort).toBeNull();
    },
  );

  it('refuses a changed turn before sending a steer request', async () => {
    const request = jest.fn();
    const context = Object.assign(Object.create(RuntimeContext.prototype), {
      state: 'idle',
      activeTurn: undefined,
      serialize: (operation: () => Promise<unknown>) => operation(),
      process: { request },
    }) as RuntimeContext;
    await expect(
      context.steer({ text: 'follow-up' }, 'old-turn'),
    ).rejects.toMatchObject({
      method: 'turn/steer',
      code: 'codexTurnNoLongerActive',
    } satisfies Partial<CodexRequestRejectedError>);
    expect(request).not.toHaveBeenCalled();
  });
  it('keeps nested lane config on both parsed thread methods', () => {
    const config = {
      agents: { enabled: false },
      features: { plugins: false, apps: false },
      skills: { include_instructions: false },
      web_search: 'disabled',
      approval_policy: 'never',
      mcp_servers: {
        ptah: { url: 'http://localhost:4823', tool_timeout_sec: 960 },
      },
    };
    const start = codexRequestSchemas['thread/start'].params.parse({
      cwd: '/work',
      model: 'model',
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
      sandbox: 'workspace-write',
      config,
    });
    const resume = codexRequestSchemas['thread/resume'].params.parse({
      ...start,
      threadId: 'thread-1',
    });
    expect(start.config).toEqual(config);
    expect(resume.config).toEqual(config);
    expect(start.config).not.toHaveProperty(['mcp_servers.ptah']);
  });
});

describe('RuntimeContext readBillingMode', () => {
  it.each([
    [{ type: 'apiKey' }, 'api-key'],
    [{ type: 'chatgpt' }, 'subscription'],
    [{ type: 'amazonBedrock' }, 'unknown'],
    [null, 'unknown'],
  ])('maps account %j to %s', async (account, mode) => {
    const request = jest.fn().mockResolvedValue({ account });
    const context = Object.assign(Object.create(RuntimeContext.prototype), {
      process: { request },
    }) as RuntimeContext;
    await expect(context.readBillingMode()).resolves.toBe(mode);
    expect(request).toHaveBeenCalledWith(
      'account/read',
      { refreshToken: false },
      10_000,
      { timeoutScope: 'request' },
    );
  });
});

describe('RuntimeContext listModels', () => {
  it('preserves native entries, explicit empty effort lists, and omitted effort fields', async () => {
    const request = jest.fn().mockResolvedValue({
      data: [
        {
          id: 'catalog-key',
          model: 'server/model',
          defaultReasoningEffort: 'native-default',
          supportedReasoningEfforts: [
            { reasoningEffort: 'native-new' },
            { reasoningEffort: 'native-default' },
          ],
        },
        { id: 'empty', model: 'empty', supportedReasoningEfforts: [] },
        { id: 'absent', model: 'absent' },
      ],
    });
    const context = Object.assign(Object.create(RuntimeContext.prototype), {
      state: 'idle',
      operation: Promise.resolve(),
      process: { request },
    }) as RuntimeContext;
    const [native, empty, absent] = await context.listModels();
    expect(native).toMatchObject({
      id: 'catalog-key',
      model: 'server/model',
      defaultEffort: 'native-default',
      supportedEfforts: ['native-new', 'native-default'],
    });
    expect(empty).toHaveProperty('supportedEfforts', []);
    expect(absent).toBeDefined();
    expect(absent).not.toHaveProperty('supportedEfforts');
    expect(absent).not.toHaveProperty('defaultEffort');
  });
});

describe('RuntimeContext userInputAsync lifecycle', () => {
  function createAsyncQuestionHarness() {
    const logger = {
      error: jest.fn(),
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
    };
    let resolveAnswer:
      ((value: Record<string, { answers: string[] }>) => void) | undefined;
    let observedSignal: AbortSignal | undefined;
    const pendingQuestions: {
      request: CodexApprovalRequest;
      signal: AbortSignal;
      resolve: (value: Record<string, { answers: string[] }>) => void;
    }[] = [];
    const requestUserInput = jest.fn(
      (request: CodexApprovalRequest, signal: AbortSignal) => {
        observedSignal = signal;
        return new Promise<Record<string, { answers: string[] }>>((resolve) => {
          resolveAnswer = resolve;
          pendingQuestions.push({ request, signal, resolve });
        });
      },
    );
    let nextTurnNumber = 2;
    const request = jest.fn(async (method: string) => {
      if (method === 'turn/start') {
        const id = `turn-${nextTurnNumber++}`;
        return { turn: { id, status: 'inProgress', items: [] } };
      }
      if (method === 'turn/steer') {
        return { turnId: `turn-${nextTurnNumber - 1}` };
      }
      return {};
    });
    const context = Object.assign(Object.create(RuntimeContext.prototype), {
      committedIdentity: {
        contextId: 'context',
        processGeneration: 1,
        threadId: 'root',
        normalizedHome: '/home',
        workspaceId: '/work',
        providerId: 'openai-codex',
        profileFingerprint: 'fp',
      },
      state: 'running',
      activeTurn: 'turn-1',
      profile: {
        consumer: 'chat',
        contextId: 'context',
        normalizedHome: '/home',
        workspaceId: '/work',
        cwd: '/work',
        providerId: 'openai-codex',
        permissionLevel: 'ask',
        attachments: [],
      },
      settings: { permissionLevel: 'ask' },
      levelPolicy: {
        approvalPolicy: 'never',
        sandboxPolicy: {
          mode: 'read-only',
          networkAccess: false,
          writableRoots: [],
        },
      },
      wirePermissionLevel: 'ask',
      operation: Promise.resolve(),
      revision: 0,
      turnRevision: 0,
      sentInitialInput: true,
      turnHistory: true,
      onFailure: jest.fn(),
      translator: new CodexEventTranslator('context', 1),
      childTools: new Map<string, string>(),
      limitedNativeChildren: new Set<string>(),
      childParentThreads: new Map<string, string>(),
      childTurns: new Map<string, string>(),
      knownChildParents: new Map<string, string>(),
      pendingSpawns: new Map<string, Set<string>>(),
      pendingChildParents: new Map<string, string>(),
      unlinkedMethodsLogged: new Set<string>(),
      earlyChildEvents: new Map<string, CodexRuntimeEvent[]>(),
      earlyChildCount: 0,
      earlyChildOverflowLogged: false,
      rootTerminalPending: false,
      terminalTurns: new Set<string>(),
      targets: new Map(),
      asyncQuestionItems: new Set<string>(),
      subscribers: new Set(),
      followUps: new Set(),
      turnController: new AbortController(),
      contextController: new AbortController(),
      asyncInputController: new AbortController(),
      sequence: 0,
      process: {
        close: jest.fn(async () => undefined),
        request,
      },
      release: jest.fn(),
      options: {
        logger,
        requestUserInput,
        store: { markInactive: jest.fn(async () => undefined) },
      },
    }) as RuntimeContext;
    const feed = (method: string, params: Record<string, unknown>): void => {
      Reflect.apply(Reflect.get(context, 'onNotification'), context, [
        { method, params },
      ]);
    };
    return {
      context,
      logger,
      request,
      requestUserInput,
      pendingQuestions,
      feed,
      signal: () => observedSignal,
      answer: (value: Record<string, { answers: string[] }>) =>
        resolveAnswer?.(value),
    };
  }

  it('keeps userInputAsync pending after finishActiveTurn and routes post-turn answers to the handler', async () => {
    const h = createAsyncQuestionHarness();
    const delivered: CodexUserInputAnswer[] = [];
    h.context.setUserInputAnswerHandler(async (answer) => {
      delivered.push(answer);
    });
    h.feed('item/completed', {
      threadId: 'root',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'q-item',
        text: 'Pick one',
        delivery: 'async',
        questions: [{ title: 'Deploy?', options: ['Yes', 'No'] }],
      },
    });
    expect(h.requestUserInput).toHaveBeenCalledTimes(1);
    expect(h.signal()?.aborted).toBe(false);

    h.feed('turn/completed', {
      threadId: 'root',
      turn: { id: 'turn-1', status: 'completed', items: [] },
    });
    expect(Reflect.get(h.context, 'state')).toBe('idle');
    expect(h.signal()?.aborted).toBe(false);

    h.answer({ 'q-item:0': { answers: ['Yes'] } });
    await Promise.resolve();
    await Promise.resolve();
    expect(delivered).toEqual([
      {
        threadId: 'root',
        turnId: 'turn-1',
        itemId: 'q-item',
        text: 'User has answered your questions: "Deploy?"="Yes". You can now continue with the user\'s answers in mind.',
      },
    ]);
  });

  it('aborts pending userInputAsync on close() and cancelPendingUserInput()', async () => {
    const first = createAsyncQuestionHarness();
    const handler = jest.fn(async () => undefined);
    first.context.setUserInputAnswerHandler(handler);
    first.feed('item/completed', {
      threadId: 'root',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'q-close',
        text: 'Pick one',
        delivery: 'async',
        questions: [{ title: 'Deploy?' }],
      },
    });
    first.feed('turn/completed', {
      threadId: 'root',
      turn: { id: 'turn-1', status: 'completed', items: [] },
    });
    expect(first.signal()?.aborted).toBe(false);
    await first.context.close();
    expect(first.signal()?.aborted).toBe(true);
    first.answer({ 'q-close:0': { answers: ['Yes'] } });
    await Promise.resolve();
    expect(handler).not.toHaveBeenCalled();

    const second = createAsyncQuestionHarness();
    second.feed('item/completed', {
      threadId: 'root',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'q-stop',
        text: 'Pick one',
        delivery: 'async',
        questions: [{ title: 'Stop?' }],
      },
    });
    second.feed('turn/completed', {
      threadId: 'root',
      turn: { id: 'turn-1', status: 'completed', items: [] },
    });
    expect(second.signal()?.aborted).toBe(false);
    second.context.cancelPendingUserInput();
    expect(second.signal()?.aborted).toBe(true);
  });

  it('preserves pending questions when a replacement turn is aborted before admission', async () => {
    const h = createAsyncQuestionHarness();
    h.feed('item/completed', {
      threadId: 'root',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'q-abort',
        text: 'Pick one',
        delivery: 'async',
        questions: [{ title: 'Choice?' }],
      },
    });
    h.feed('turn/completed', {
      threadId: 'root',
      turn: { id: 'turn-1', status: 'completed', items: [] },
    });
    const controller = new AbortController();
    controller.abort();
    await expect(
      h.context.startTurn({ text: 'replacement', signal: controller.signal }),
    ).rejects.toThrow('Codex turn aborted');
    expect(h.signal()?.aborted).toBe(false);
    expect(h.request).not.toHaveBeenCalled();
  });

  it('starts a follow-up when the selected turn ends before an async answer can steer', async () => {
    const h = createAsyncQuestionHarness();
    h.feed('item/completed', {
      threadId: 'root',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'q-late',
        text: 'Pick one',
        delivery: 'async',
        questions: [{ title: 'Choice?' }],
      },
    });
    let release: (() => void) | undefined;
    Reflect.set(
      h.context,
      'operation',
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    h.answer({ 'q-late:0': { answers: ['Yes'] } });
    await Promise.resolve();
    h.feed('turn/completed', {
      threadId: 'root',
      turn: { id: 'turn-1', status: 'completed', items: [] },
    });
    release?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.request).toHaveBeenCalledWith(
      'turn/start',
      expect.objectContaining({
        input: [
          expect.objectContaining({
            type: 'text',
            text: expect.stringContaining('Choice?'),
          }),
        ],
      }),
    );
  });

  it('keeps a second pending userInputAsync question answerable after the first starts an answer-delivery turn, while a user turn cancels pending questions', async () => {
    const h = createAsyncQuestionHarness();
    h.feed('item/completed', {
      threadId: 'root',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'q-1',
        text: 'First question',
        delivery: 'async',
        questions: [{ title: 'Database?', options: ['Postgres', 'SQLite'] }],
      },
    });
    h.feed('item/completed', {
      threadId: 'root',
      turnId: 'turn-1',
      completedAtMs: 3,
      item: {
        type: 'agentMessage',
        id: 'q-2',
        text: 'Second question',
        delivery: 'async',
        questions: [{ title: 'Deploy target?', options: ['Fly', 'AWS'] }],
      },
    });
    h.feed('item/completed', {
      threadId: 'root',
      turnId: 'turn-1',
      completedAtMs: 4,
      item: {
        type: 'agentMessage',
        id: 'q-3',
        text: 'Third question',
        delivery: 'async',
        questions: [{ title: 'CI?', options: ['GitHub', 'GitLab'] }],
      },
    });
    expect(h.pendingQuestions).toHaveLength(3);

    h.feed('turn/completed', {
      threadId: 'root',
      turn: { id: 'turn-1', status: 'completed', items: [] },
    });
    expect(Reflect.get(h.context, 'state')).toBe('idle');

    h.pendingQuestions[0].resolve({ 'q-1:0': { answers: ['Postgres'] } });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(h.request).toHaveBeenCalledTimes(1);
    expect(h.request).toHaveBeenNthCalledWith(
      1,
      'turn/start',
      expect.objectContaining({
        threadId: 'root',
        input: [
          {
            type: 'text',
            text: 'User has answered your questions: "Database?"="Postgres". You can now continue with the user\'s answers in mind.',
          },
        ],
      }),
    );
    expect(h.pendingQuestions[1].signal.aborted).toBe(false);
    expect(h.pendingQuestions[2].signal.aborted).toBe(false);

    h.feed('turn/completed', {
      threadId: 'root',
      turn: { id: 'turn-2', status: 'completed', items: [] },
    });

    h.pendingQuestions[1].resolve({ 'q-2:0': { answers: ['Fly'] } });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(h.request).toHaveBeenCalledTimes(2);
    expect(h.request).toHaveBeenNthCalledWith(
      2,
      'turn/start',
      expect.objectContaining({
        threadId: 'root',
        input: [
          {
            type: 'text',
            text: 'User has answered your questions: "Deploy target?"="Fly". You can now continue with the user\'s answers in mind.',
          },
        ],
      }),
    );
    expect(h.pendingQuestions[2].signal.aborted).toBe(false);

    h.feed('turn/completed', {
      threadId: 'root',
      turn: { id: 'turn-3', status: 'completed', items: [] },
    });

    await h.context.startTurn({ text: 'User starts a new turn' });
    expect(h.pendingQuestions[2].signal.aborted).toBe(true);
  });

  it('still aborts turnController on finishActiveTurn for synchronous server requests', () => {
    const h = createAsyncQuestionHarness();
    const turnSignal = (
      Reflect.get(h.context, 'turnController') as AbortController
    ).signal;
    expect(turnSignal.aborted).toBe(false);
    h.feed('turn/completed', {
      threadId: 'root',
      turn: { id: 'turn-1', status: 'completed', items: [] },
    });
    expect(turnSignal.aborted).toBe(true);
  });
});

describe('RuntimeContext chat admission', () => {
  const refusalOfGate = (): Error => {
    const release = bindCodexSpawnGate(() => {
      throw new Error('A desktop grant is active.');
    });
    try {
      assertCodexSpawnAllowed();
    } catch (error: unknown) {
      return error as Error;
    } finally {
      release();
    }
    throw new Error('the gate did not refuse');
  };
  const admission = (admitChatDispatch: () => Promise<boolean>) => {
    const onFailure = jest.fn();
    const context = Object.assign(Object.create(RuntimeContext.prototype), {
      state: 'idle',
      profile: {
        normalizedHome: '/home',
        providerId: 'openai-codex',
        admitChatDispatch,
      },
      process: { verifiedCodexHome: '/home' },
      readBillingMode: jest.fn(async () => 'subscription'),
      onFailure,
    }) as RuntimeContext;
    const require = (): Promise<void> =>
      Reflect.apply(Reflect.get(context, 'requireChatPayer'), context, []);
    return { onFailure, require };
  };

  it('passes a spawn gate refusal on and keeps the context alive', async () => {
    const refusal = refusalOfGate();
    const { onFailure, require } = admission(async () => {
      throw refusal;
    });
    await expect(require()).rejects.toBe(refusal);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('still fails the context when the account is not admitted', async () => {
    const { onFailure, require } = admission(async () => false);
    await expect(require()).rejects.toThrow('Codex account unavailable');
    expect(onFailure).toHaveBeenCalledTimes(1);
  });
});
