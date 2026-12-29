import 'reflect-metadata';
import { container } from 'tsyringe';
import { BackgroundWorkGovernor, TOKENS } from '@ptah-extension/vscode-core';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import { SessionTurnStateRegistry } from './helpers/session-turn-state.registry';
import { TurnStateForegroundSource } from './helpers/turn-state-foreground-source';
import { PermissionRequestSchema } from '@ptah-extension/shared/schemas';

import {
  SdkPermissionHandler,
  type PermissionPromptLifecycleEvent,
} from './sdk-permission-handler';

interface SentMessage {
  viewType: string;
  type: string;
  payload: Record<string, unknown>;
}

function asLogger(mock: MockLogger): Logger {
  return mock as unknown as Logger;
}

interface PermissionRequestPayload {
  id: string;
  toolName: string;
  sessionId?: string;
  tabId?: string;
}

interface AskUserQuestionPayload {
  id: string;
  toolName: 'AskUserQuestion';
  sessionId?: string;
  tabId?: string;
  agentId?: string;
}

function makeHandler(
  hostAttention?: { resolve(key: string, generation: number): void },
  agentProcessManager?: {
    findAgentInfo(
      agentId: string,
    ):
      | { parentSessionId?: string; startedAt?: string; status?: string }
      | undefined;
  } | null,
  budgetMonitor?: ConstructorParameters<typeof SdkPermissionHandler>[6],
  targetToolCallId?: string,
  deliver?: (message: SentMessage) => boolean | Promise<boolean>,
): {
  handler: SdkPermissionHandler;
  logger: MockLogger;
  sent: SentMessage[];
} {
  const logger = createMockLogger();
  const sent: SentMessage[] = [];

  const webviewManager = {
    sendMessage: jest.fn(
      async (
        viewType: string,
        type: string,
        payload: Record<string, unknown>,
      ) => {
        sent.push({ viewType, type, payload });
        return deliver ? deliver({ viewType, type, payload }) : true;
      },
    ),
  };

  container.clearInstances();
  container.registerInstance(TOKENS.WEBVIEW_MANAGER, webviewManager);

  const subagentRegistry = {
    getToolCallIdByAgentId: jest.fn().mockReturnValue(null),
    getToolCallIdByName: jest.fn().mockReturnValue(targetToolCallId ?? null),
    get: jest.fn().mockReturnValue(undefined),
  };

  const handler = new SdkPermissionHandler(
    asLogger(logger),
    subagentRegistry as unknown as ConstructorParameters<
      typeof SdkPermissionHandler
    >[1],
    webviewManager as unknown as ConstructorParameters<
      typeof SdkPermissionHandler
    >[2],
    undefined,
    hostAttention,
    agentProcessManager === null
      ? undefined
      : (agentProcessManager ?? {
          findAgentInfo: () => ({
            parentSessionId: '11111111-2222-4333-8444-555555555555',
            startedAt: '2026-11-07T10:00:00.000Z',
            status: 'running',
          }),
        }),
    budgetMonitor,
  );

  return { handler, logger, sent };
}

describe('SDK SendMessage budget gate', () => {
  const session = asSessionId('11111111-2222-4333-8444-555555555555');
  it.each([
    [849, false, 'allow'],
    [850, false, 'allow'],
    [1000, false, 'allow'],
    [1000, true, 'deny'],
  ] as const)(
    'routes %s tokens (stopped=%s) as %s',
    async (contextTokens, stopped, behavior) => {
      const monitor = {
        getAgentBudgetState: jest.fn(() => ({
          contextTokens,
          stopped,
          stopState: stopped ? ('stopped' as const) : ('none' as const),
          handoffTokens: 1000,
          warningRatio: 0.85,
        })),
      };
      const { handler, logger } = makeHandler(undefined, undefined, monitor);
      handler.setPermissionLevel('yolo');
      const result = await handler.createCallback(session)(
        'SendMessage',
        { to: 'agent-1', message: 'private payload' },
        {
          signal: new AbortController().signal,
          toolUseID: 'send-1',
          requestId: 'send-1',
        },
      );
      expect(result?.behavior).toBe(behavior);
      if (behavior === 'deny')
        expect(result).toEqual(expect.objectContaining({ interrupt: false }));
      expect(monitor.getAgentBudgetState).toHaveBeenCalledWith(
        'agent-1',
        session,
      );
      expect(logger.debug).toHaveBeenCalledWith(
        '[SdkPermissionHandler] Permission decision',
        expect.objectContaining({
          sessionId: session,
          toolUseID: 'send-1',
          toolName: 'SendMessage',
          route: behavior === 'deny' ? 'deny' : 'auto-allow',
          interrupt: false,
        }),
      );
      expect(
        JSON.stringify(
          logger.debug.mock.calls.filter(
            ([name]) => name === '[SdkPermissionHandler] Permission decision',
          ),
        ),
      ).not.toContain('private payload');
    },
  );

  it('allows an unknown target', async () => {
    const { handler } = makeHandler(undefined, undefined, {
      getAgentBudgetState: () => undefined,
    });
    handler.setPermissionLevel('yolo');
    expect(
      (
        await handler.createCallback(session)(
          'SendMessage',
          { to: 'missing' },
          {
            signal: new AbortController().signal,
            toolUseID: 'send-2',
            requestId: 'send-2',
          },
        )
      )?.behavior,
    ).toBe('allow');
  });

  it('resolves a teammate name to its spawning tool call before checking the budget', async () => {
    const monitor = {
      getAgentBudgetState: jest.fn(() => ({
        contextTokens: 850,
        stopped: false,
        stopState: 'none' as const,
        handoffTokens: 1000,
        warningRatio: 0.85,
      })),
    };
    const { handler } = makeHandler(
      undefined,
      undefined,
      monitor,
      'tool-call-1',
    );
    handler.setPermissionLevel('yolo');
    const result = await handler.createCallback(session)(
      'SendMessage',
      { to: 'reviewer' },
      {
        signal: new AbortController().signal,
        toolUseID: 'send-3',
        requestId: 'send-3',
      },
    );
    expect(result?.behavior).toBe('allow');
    expect(monitor.getAgentBudgetState).toHaveBeenCalledWith(
      'tool-call-1',
      session,
    );
  });

  it('denies a stopped teammate by name after the registry has discarded it', async () => {
    const monitor = {
      getAgentBudgetState: jest.fn(() => ({
        contextTokens: null,
        stopped: true,
        stopState: 'stopped' as const,
        handoffTokens: 1000,
        warningRatio: 0.85,
      })),
    };
    const { handler } = makeHandler(undefined, undefined, monitor);
    const result = await handler.createCallback(session)(
      'SendMessage',
      { to: 'reviewer' },
      {
        signal: new AbortController().signal,
        toolUseID: 'send-4',
        requestId: 'send-4',
      },
    );
    expect(result).toEqual(
      expect.objectContaining({ behavior: 'deny', interrupt: false }),
    );
    expect(monitor.getAgentBudgetState).toHaveBeenCalledWith(
      'reviewer',
      session,
    );
  });

  it('denies while a handoff is being finalized even with low context', async () => {
    const { handler } = makeHandler(undefined, undefined, {
      getAgentBudgetState: () => ({
        contextTokens: 0,
        stopped: true,
        stopState: 'pending',
        lifecycle: 'finalizing',
        handoffTokens: 1000,
        warningRatio: 0.85,
      }),
    });
    const result = await handler.createCallback(session)(
      'SendMessage',
      { to: 'reviewer' },
      {
        signal: new AbortController().signal,
        toolUseID: 'pending-send',
        requestId: 'pending-send',
      },
    );
    expect(result).toEqual(
      expect.objectContaining({ behavior: 'deny', interrupt: false }),
    );
  });

  it('allows steering an agent that was asked for a handoff', async () => {
    const { handler } = makeHandler(undefined, undefined, {
      getAgentBudgetState: () => ({
        contextTokens: 850,
        stopped: false,
        warned: true,
        stopState: 'none',
        running: true,
        lifecycle: 'asked',
        handoffTokens: 1000,
        warningRatio: 0.85,
      }),
    });
    handler.setPermissionLevel('yolo');
    expect(
      (
        await handler.createCallback(session)(
          'SendMessage',
          { to: 'reviewer' },
          {
            signal: new AbortController().signal,
            toolUseID: 'send-5',
            requestId: 'send-5',
          },
        )
      )?.behavior,
    ).toBe('allow');
  });

  it.each([{}, { to: 42 }])(
    'keeps the existing policy when to is missing or not a string',
    async (input) => {
      const monitor = { getAgentBudgetState: jest.fn() };
      const { handler } = makeHandler(undefined, undefined, monitor);
      handler.setPermissionLevel('yolo');
      expect(
        (
          await handler.createCallback(session)('SendMessage', input, {
            signal: new AbortController().signal,
            toolUseID: 'send-6',
            requestId: 'send-6',
          })
        )?.behavior,
      ).toBe('allow');
      expect(monitor.getAgentBudgetState).not.toHaveBeenCalled();
    },
  );

  it('shares the advisory allowance with the PreToolUse route for a legacy budget pause', () => {
    if (!session) throw new Error('Expected a valid fixture session');
    const monitor = {
      getAgentBudgetState: jest.fn(() => ({
        contextTokens: 1200,
        stopped: false,
        stopState: 'none' as const,
        running: true,
        admission: 'paused' as const,
        handoffTokens: 1000,
        warningRatio: 0.85,
      })),
    };
    const { handler } = makeHandler(undefined, undefined, monitor);
    const refusal = handler.budgetSendMessageRefusal('paused-agent', session);
    expect(refusal).toBeUndefined();
  });

  it('shares the budget refusal with the PreToolUse route and logs its denial', () => {
    if (!session) throw new Error('Expected a valid fixture session');
    const monitor = {
      getAgentBudgetState: jest.fn(() => ({
        contextTokens: null,
        stopped: true,
        stopState: 'stopped' as const,
        handoffTokens: 1000,
        warningRatio: 0.85,
      })),
    };
    const { handler, logger } = makeHandler(undefined, undefined, monitor);
    expect(
      handler.budgetSendMessageRefusal('stopped-agent', session),
    ).toContain('Start a new agent');
    handler.logBudgetSendMessageHookDenial(session, undefined, 'send-hook');
    expect(logger.debug).toHaveBeenCalledWith(
      '[SdkPermissionHandler] Permission decision',
      expect.objectContaining({
        sessionId: session,
        toolUseID: 'send-hook',
        toolName: 'SendMessage',
        route: 'deny',
        decisionSource: 'subagent-budget',
        interrupt: false,
      }),
    );
  });
});

describe('SdkPermissionHandler published prompt lifecycle', () => {
  const event: PermissionPromptLifecycleEvent = {
    phase: 'resolved',
    requestId: 'codex-request-1',
    routingHint: 'gw-conversation-1',
    toolName: 'Bash',
    outcome: 'denied',
  };

  it('delivers a published event to a registered listener', () => {
    const { handler } = makeHandler();
    const listener = jest.fn();
    handler.onPromptLifecycle(listener);

    handler.publishPromptLifecycle(event);

    expect(listener).toHaveBeenCalledWith(event);
  });

  it('continues publishing when an earlier listener throws', () => {
    const { handler, logger } = makeHandler();
    const listener = jest.fn();
    handler.onPromptLifecycle(() => {
      throw new Error('listener failed');
    });
    handler.onPromptLifecycle(listener);

    expect(() => handler.publishPromptLifecycle(event)).not.toThrow();
    expect(listener).toHaveBeenCalledWith(event);
    expect(logger.warn).toHaveBeenCalledWith(
      '[SdkPermissionHandler] prompt lifecycle listener threw',
      { error: 'listener failed' },
    );
  });
});

describe('SdkPermissionHandler host attention resolution', () => {
  it('waits briefly for a seeded lane record before routing its prompt', async () => {
    jest.useFakeTimers();
    try {
      const findAgentInfo = jest
        .fn()
        .mockReturnValueOnce(undefined)
        .mockReturnValue({
          parentSessionId: 'parent-session',
          startedAt: '2026-11-07T10:00:00.000Z',
          status: 'running',
        });
      const { handler, sent } = makeHandler(undefined, { findAgentInfo });
      const pending = handler.createCallback(
        asSessionId('11111111-2222-4333-8444-555555555555'),
        () => 'agent-seeded',
      )(
        'Bash',
        { command: 'ls' },
        {
          signal: new AbortController().signal,
          toolUseID: 'lane-seeded',
          requestId: 'lane-seeded',
        },
      );
      await jest.advanceTimersByTimeAsync(25);
      const request = sent.find(
        (message) =>
          message.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
      )?.payload;
      expect(request).toMatchObject({
        agentId: 'agent-seeded',
        parentSessionId: 'parent-session',
      });
      expect(findAgentInfo).toHaveBeenCalledTimes(2);
      const requestId = request?.['requestId'];
      if (typeof requestId !== 'string')
        throw new Error('Missing routed request ID');
      handler.handleResponse(requestId, { id: requestId, decision: 'allow' });
      await expect(pending).resolves.toMatchObject({ behavior: 'allow' });
    } finally {
      jest.useRealTimers();
    }
  });
  it('captures the live lane owner and generation in the dispatched prompt', async () => {
    const { handler, sent } = makeHandler(undefined, {
      findAgentInfo: () => ({
        parentSessionId: 'parent-session',
        startedAt: '2026-11-07T10:00:00.000Z',
        status: 'running',
      }),
    });
    const pending = handler.createCallback(
      asSessionId('11111111-2222-4333-8444-555555555555'),
      () => 'agent-1',
    )(
      'Bash',
      { command: 'ls' },
      {
        signal: new AbortController().signal,
        toolUseID: 'lane-route',
        requestId: 'lane-route',
      },
    );
    await flushMicrotasks();
    const request = sent.find(
      (message) =>
        message.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
    )?.payload;
    expect(request).toMatchObject({
      agentId: 'agent-1',
      parentSessionId: 'parent-session',
      laneGeneration: '2026-11-07T10:00:00.000Z',
    });
    expect(handler.getPendingCliAgentPermissions()).toEqual([request]);
    handler.handleResponse(request!['requestId'] as string, {
      id: request!['requestId'] as string,
      decision: 'allow',
    });
    await pending;
    expect(handler.getPendingCliAgentPermissions()).toEqual([]);
  });
  it('denies an SDK lane prompt when its process record is unavailable', async () => {
    const { handler, sent } = makeHandler(undefined, {
      findAgentInfo: () => undefined,
    });
    const pending = handler.createCallback(
      asSessionId('11111111-2222-4333-8444-555555555555'),
      () => 'agent-early',
    )(
      'Bash',
      { command: 'ls' },
      {
        signal: new AbortController().signal,
        toolUseID: 'lane-early',
        requestId: 'lane-early',
      },
    );
    await expect(pending).resolves.toMatchObject({ behavior: 'deny' });
    expect(
      sent.some(
        (message) =>
          message.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
      ),
    ).toBe(false);
  });
  it('denies an SDK lane prompt when the host omits the owner port', async () => {
    const { handler, sent } = makeHandler(undefined, null);
    const pending = handler.createCallback(
      asSessionId('11111111-2222-4333-8444-555555555555'),
      () => 'agent-unowned',
    )(
      'Bash',
      { command: 'ls' },
      {
        signal: new AbortController().signal,
        toolUseID: 'lane-unowned',
        requestId: 'lane-unowned',
      },
    );
    await expect(pending).resolves.toMatchObject({ behavior: 'deny' });
    expect(
      sent.some(
        (message) =>
          message.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
      ),
    ).toBe(false);
  });
  it('resolves a lane answer from another surface with the lane key', async () => {
    const hostAttention = { resolve: jest.fn() };
    const { handler, sent } = makeHandler(hostAttention);
    const pending = handler.createCallback(
      asSessionId('11111111-2222-4333-8444-555555555555'),
      () => 'agent-1',
    )(
      'Bash',
      { command: 'ls' },
      {
        signal: new AbortController().signal,
        toolUseID: 'lane-attention',
        requestId: 'lane-attention',
      },
    );
    await flushMicrotasks();
    const request = sent.find(
      (message) =>
        message.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
    )?.payload;
    expect(request).toBeDefined();
    handler.handleResponse(request!['requestId'] as string, {
      id: request!['requestId'] as string,
      decision: 'allow',
    });
    await pending;
    expect(hostAttention.resolve).toHaveBeenCalledTimes(1);
    expect(hostAttention.resolve).toHaveBeenCalledWith(
      `lane-permission:${request!['requestId']}`,
      request!['timestamp'],
    );
  });
  it.each(['response', 'abort', 'cleanup'] as const)(
    'resolves a permission on %s once',
    async (settlement) => {
      const hostAttention = { resolve: jest.fn() };
      const { handler, sent } = makeHandler(hostAttention);
      const controller = new AbortController();
      const pending = handler.createCallback(
        asSessionId('11111111-2222-4333-8444-555555555555'),
      )(
        'Bash',
        { command: 'ls' },
        {
          signal: controller.signal,
          toolUseID: 'host-attention',
          requestId: 'host-attention',
        },
      );
      await flushMicrotasks();
      const request = sent.find(
        (message) => message.type === MESSAGE_TYPES.PERMISSION_REQUEST,
      )?.payload;
      expect(request).toBeDefined();
      if (settlement === 'response')
        handler.handleResponse(request!['id'] as string, {
          id: request!['id'] as string,
          decision: 'allow',
        });
      if (settlement === 'abort') controller.abort();
      if (settlement === 'cleanup') handler.cleanupPendingPermissions();
      await pending;
      expect(hostAttention.resolve).toHaveBeenCalledTimes(1);
      expect(hostAttention.resolve).toHaveBeenCalledWith(
        `permission:${request!['id']}`,
        request!['timestamp'],
      );
      handler.handleResponse(request!['id'] as string, {
        id: request!['id'] as string,
        decision: 'deny',
      });
      expect(hostAttention.resolve).toHaveBeenCalledTimes(1);
    },
  );
});

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

type SessionIdParam = Parameters<SdkPermissionHandler['createCallback']>[0];
type TabIdParam = Parameters<SdkPermissionHandler['createCallback']>[2];

function asSessionId(s: string): SessionIdParam {
  return s as SessionIdParam;
}
function asTabId(s: string): TabIdParam {
  return s as TabIdParam;
}

describe('permission ownership regression', () => {
  it('keeps a tool-wide rule in one chat as its SDK session ID rotates', async () => {
    const { handler, sent } = makeHandler();
    const tabA = 'aaaaaaaa-1111-4111-8111-111111111111';
    const tabB = 'bbbbbbbb-2222-4222-8222-222222222222';
    let realSessionId: string | undefined;
    const callbackA = handler.createCallback(
      asSessionId(tabA),
      undefined,
      asTabId(tabA),
      undefined,
      tabA,
      () => realSessionId,
    );
    const options = (id: string) => ({
      signal: new AbortController().signal,
      toolUseID: id,
      requestId: id,
    });
    const prompts = () =>
      sent.filter(
        (message) => message.type === MESSAGE_TYPES.PERMISSION_REQUEST,
      );

    try {
      const first = callbackA(
        'Bash',
        { command: 'printf first > first.txt' },
        options('first'),
      );
      await flushMicrotasks();
      expect(prompts()).toHaveLength(1);
      const firstId = String(prompts()[0].payload['id']);
      expect(
        handler.handleResponse(firstId, {
          id: firstId,
          decision: 'always_allow',
        }),
      ).toBe(true);
      await expect(first).resolves.toMatchObject({ behavior: 'allow' });

      realSessionId = 'cccccccc-3333-4333-8333-333333333333';
      const afterResolution = callbackA(
        'Bash',
        { command: 'printf second > second.txt' },
        options('second'),
      );
      await flushMicrotasks();
      expect(prompts()).toHaveLength(1);
      await expect(afterResolution).resolves.toMatchObject({
        behavior: 'allow',
      });

      realSessionId = 'dddddddd-4444-4444-8444-444444444444';
      const afterRotation = callbackA(
        'Bash',
        { command: 'printf third > third.txt' },
        options('third'),
      );
      await flushMicrotasks();
      expect(prompts()).toHaveLength(1);
      await expect(afterRotation).resolves.toMatchObject({ behavior: 'allow' });

      const callbackB = handler.createCallback(
        asSessionId(tabB),
        undefined,
        asTabId(tabB),
        undefined,
        tabB,
        () => 'eeeeeeee-5555-4555-8555-555555555555',
      );
      const otherChat = callbackB(
        'Bash',
        { command: 'printf other > other.txt' },
        options('other'),
      );
      await flushMicrotasks();
      expect(prompts()).toHaveLength(2);
      const otherId = String(prompts()[1].payload['id']);
      expect(
        handler.handleResponse(otherId, { id: otherId, decision: 'deny' }),
      ).toBe(true);
      await expect(otherChat).resolves.toMatchObject({ behavior: 'deny' });
    } finally {
      handler.cleanupPendingPermissions();
    }
  });

  it('consumes only a live response and keeps Always Allow in its session', async () => {
    const { handler, sent } = makeHandler();
    try {
      const sessionA = asSessionId('11111111-2222-4333-8444-555555555555');
      const sessionB = asSessionId('22222222-3333-4444-8555-666666666666');
      const a = handler.createCallback(sessionA)(
        'Bash',
        { command: 'echo a' },
        {
          signal: new AbortController().signal,
          toolUseID: 'tool-a',
          requestId: 'tool-a',
        },
      );
      const b = handler.createCallback(sessionB)(
        'Bash',
        { command: 'echo b' },
        {
          signal: new AbortController().signal,
          toolUseID: 'tool-b',
          requestId: 'tool-b',
        },
      );
      await flushMicrotasks();
      const prompts = sent.filter(
        (message) => message.type === MESSAGE_TYPES.PERMISSION_REQUEST,
      );
      const idA = prompts[0].payload['id'] as string;
      const idB = prompts[1].payload['id'] as string;
      expect(
        handler.handleResponse(idA, { id: idA, decision: 'always_allow' }),
      ).toBe(true);
      await a;
      expect(handler.handleResponse(idA, { id: idA, decision: 'allow' })).toBe(
        false,
      );
      let bSettled = false;
      void b.then(() => {
        bSettled = true;
      });
      await flushMicrotasks();
      expect(bSettled).toBe(false);
      expect(handler.handleResponse(idB, { id: idB, decision: 'deny' })).toBe(
        true,
      );
      await b;
    } finally {
      handler.cleanupPendingPermissions();
    }
  });

  it('treats a sessionless Always Allow as an explicit one-time Allow', async () => {
    const { handler, logger, sent } = makeHandler();
    const lifecycle: PermissionPromptLifecycleEvent[] = [];
    handler.onPromptLifecycle((event) => {
      lifecycle.push(event);
    });
    try {
      const tab = asTabId('33333333-4444-4555-8666-777777777777');
      const callback = handler.createCallback(undefined, undefined, tab);
      const options = (id: string) => ({
        signal: new AbortController().signal,
        toolUseID: id,
        requestId: id,
      });
      const first = callback('Bash', { command: 'echo 1' }, options('tool-1'));
      const sibling = callback(
        'Bash',
        { command: 'echo 2' },
        options('tool-2'),
      );
      await flushMicrotasks();
      const prompts = () =>
        sent.filter(
          (message) => message.type === MESSAGE_TYPES.PERMISSION_REQUEST,
        );
      expect(prompts()).toHaveLength(2);
      const firstId = prompts()[0].payload['id'] as string;
      const siblingId = prompts()[1].payload['id'] as string;

      expect(
        handler.handleResponse(firstId, {
          id: firstId,
          decision: 'always_allow',
        }),
      ).toBe(true);
      await expect(first).resolves.toMatchObject({ behavior: 'allow' });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('applies once; no rule created'),
        expect.objectContaining({ requestId: firstId, toolName: 'Bash' }),
      );
      expect(
        sent.some(
          (message) => message.type === MESSAGE_TYPES.PERMISSION_AUTO_RESOLVED,
        ),
      ).toBe(false);
      expect(lifecycle).toContainEqual(
        expect.objectContaining({
          phase: 'resolved',
          requestId: firstId,
          outcome: 'allowed',
        }),
      );

      let siblingSettled = false;
      void sibling.then(() => {
        siblingSettled = true;
      });
      await flushMicrotasks();
      expect(siblingSettled).toBe(false);
      expect(
        handler.handleResponse(siblingId, { id: siblingId, decision: 'deny' }),
      ).toBe(true);
      await sibling;

      const next = callback('Bash', { command: 'echo 3' }, options('tool-3'));
      await flushMicrotasks();
      expect(prompts()).toHaveLength(3);
      const nextId = prompts()[2].payload['id'] as string;
      expect(
        handler.handleResponse(nextId, { id: nextId, decision: 'allow' }),
      ).toBe(true);
      await next;
    } finally {
      handler.cleanupPendingPermissions();
    }
  });

  it('waits for a lane id before routing a prompt with a UUID parent session', async () => {
    const { handler, sent } = makeHandler();
    try {
      const lane: { id: string | undefined } = { id: undefined };
      const pending = handler.createCallback(
        asSessionId('11111111-2222-4333-8444-555555555555'),
        () => lane.id,
      )(
        'Bash',
        { command: 'ls' },
        {
          signal: new AbortController().signal,
          toolUseID: 'tool-lane',
          requestId: 'tool-lane',
        },
      );
      await flushMicrotasks();
      expect(
        sent.some(
          (message) => message.type === MESSAGE_TYPES.PERMISSION_REQUEST,
        ),
      ).toBe(false);
      lane.id = 'lane-1';
      await new Promise<void>((resolve) => setTimeout(resolve, 35));
      await flushMicrotasks();
      const message = sent.find(
        (item) => item.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
      );
      expect(message?.payload['agentId']).toBe('lane-1');
      const id = message?.payload['requestId'] as string;
      expect(handler.handleResponse(id, { id, decision: 'allow' })).toBe(true);
      await pending;
    } finally {
      handler.cleanupPendingPermissions();
    }
  });
});

describe('SdkPermissionHandler - createCallback use-case contracts', () => {
  afterEach(() => {
    container.clearInstances();
    jest.clearAllMocks();
  });

  it('createCallback - UC1 new session: prompt.tabId equals tabId arg, prompt.sessionId equals routingId', async () => {
    const { handler, sent } = makeHandler();

    const TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const ROUTING_ID = TAB_ID;
    const callback = handler.createCallback(
      asSessionId(ROUTING_ID),
      undefined,
      asTabId(TAB_ID),
    );

    const ac = new AbortController();
    const pending = callback(
      'Bash',
      { command: 'ls' },
      {
        signal: ac.signal,
        toolUseID: 'tool-uc1',
        requestId: 'tool-uc1',
      },
    );

    await flushMicrotasks();

    const broadcast = sent.find(
      (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
    );
    expect(broadcast).toBeDefined();
    const payload = broadcast!.payload as unknown as PermissionRequestPayload;
    expect(payload.tabId).toBe(TAB_ID);
    expect(payload.sessionId).toBe(ROUTING_ID);

    ac.abort();
    await pending;
  });

  it('createCallback - UC2 resumed session: prompt.tabId equals explicit tabId arg, prompt.sessionId equals real SDK UUID', async () => {
    const { handler, sent } = makeHandler();

    const REAL_SESSION_UUID = '11111111-2222-4333-8444-555555555555';
    const EXPLICIT_TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const callback = handler.createCallback(
      asSessionId(REAL_SESSION_UUID),
      undefined,
      asTabId(EXPLICIT_TAB_ID),
    );

    const ac = new AbortController();
    const pending = callback(
      'Write',
      { file_path: '/tmp/x', content: 'y' },
      {
        signal: ac.signal,
        toolUseID: 'tool-uc2',
        requestId: 'tool-uc2',
      },
    );

    await flushMicrotasks();

    const broadcast = sent.find(
      (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
    );
    expect(broadcast).toBeDefined();
    const payload = broadcast!.payload as unknown as PermissionRequestPayload;
    expect(payload.tabId).toBe(EXPLICIT_TAB_ID);
    expect(payload.sessionId).toBe(REAL_SESSION_UUID);

    ac.abort();
    await pending;
  });

  it('createCallback - UC3 CLI path (no tabId): prompt.tabId is undefined, prompt.sessionId equals real SDK UUID', async () => {
    const { handler, sent } = makeHandler();

    const REAL_SESSION_UUID = '11111111-2222-4333-8444-555555555555';
    const callback = handler.createCallback(asSessionId(REAL_SESSION_UUID));

    const ac = new AbortController();
    const pending = callback(
      'Bash',
      { command: 'echo' },
      {
        signal: ac.signal,
        toolUseID: 'tool-uc3',
        requestId: 'tool-uc3',
      },
    );

    await flushMicrotasks();

    const broadcast = sent.find(
      (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
    );
    expect(broadcast).toBeDefined();
    const payload = broadcast!.payload as unknown as PermissionRequestPayload;
    expect(payload.tabId).toBeUndefined();
    expect(payload.sessionId).toBe(REAL_SESSION_UUID);

    ac.abort();
    await pending;
  });
});

describe('webviewManager.sendMessage is invoked for facade request paths', () => {
  afterEach(() => {
    container.clearInstances();
    jest.clearAllMocks();
  });

  it('requestUserPermission path: invokes webviewManager.sendMessage with PERMISSION_REQUEST and a populated payload', async () => {
    const { handler, sent } = makeHandler();

    const SESSION_ID = '11111111-2222-4333-8444-555555555555';
    const TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const callback = handler.createCallback(
      asSessionId(SESSION_ID),
      undefined,
      asTabId(TAB_ID),
    );

    const ac = new AbortController();
    const pending = callback(
      'Bash',
      { command: 'ls' },
      {
        signal: ac.signal,
        toolUseID: 'tool-request-path',
        requestId: 'tool-request-path',
      },
    );

    await flushMicrotasks();

    const broadcast = sent.find(
      (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
    );
    expect(broadcast).toBeDefined();
    expect(broadcast!.viewType).toBe('ptah.main');
    const payload = broadcast!.payload as unknown as PermissionRequestPayload;
    expect(payload.toolName).toBe('Bash');
    expect(typeof payload.id).toBe('string');
    expect(payload.tabId).toBe(TAB_ID);
    expect(payload.sessionId).toBe(SESSION_ID);

    ac.abort();
    await pending;
  });

  it('sendCliAgentPermissionRequest path: invokes webviewManager.sendMessage with AGENT_MONITOR_PERMISSION_REQUEST when a cliAgentResolver returns an id', async () => {
    const { handler, sent } = makeHandler();

    const SESSION_ID = '11111111-2222-4333-8444-555555555555';
    const callback = handler.createCallback(
      asSessionId(SESSION_ID),
      () => 'agent-id-123',
    );

    const ac = new AbortController();
    const pending = callback(
      'Bash',
      { command: 'ls' },
      {
        signal: ac.signal,
        toolUseID: 'tool-cli-agent-path',
        requestId: 'tool-cli-agent-path',
      },
    );

    await flushMicrotasks();

    const broadcast = sent.find(
      (m) => m.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
    );
    expect(broadcast).toBeDefined();
    expect(broadcast!.viewType).toBe('ptah.main');
    const payload = broadcast!.payload as unknown as {
      requestId: string;
      agentId: string;
      toolName: string;
    };
    expect(payload.agentId).toBe('agent-id-123');
    expect(payload.toolName).toBe('Bash');
    expect(typeof payload.requestId).toBe('string');

    ac.abort();
    await pending;
  });

  it('AskUserQuestion delegation: facade routes AskUserQuestion through child service and broadcasts ASK_USER_QUESTION_REQUEST', async () => {
    const { handler, sent } = makeHandler();

    const SESSION_ID = '11111111-2222-4333-8444-555555555555';
    const callback = handler.createCallback(asSessionId(SESSION_ID));

    const ac = new AbortController();
    const pending = callback(
      'AskUserQuestion',
      {
        questions: [
          {
            question: 'Continue?',
            header: 'Confirm',
            options: [{ label: 'Yes' }, { label: 'No' }],
          },
        ],
      },
      {
        signal: ac.signal,
        toolUseID: 'tool-ask',
        requestId: 'tool-ask',
      },
    );

    await flushMicrotasks();

    const broadcast = sent.find(
      (m) => m.type === MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST,
    );
    expect(broadcast).toBeDefined();
    const payload = broadcast!.payload as unknown as AskUserQuestionPayload;
    expect(payload.toolName).toBe('AskUserQuestion');

    ac.abort();
    await pending;
  });

  it('ExitPlanMode delegation: facade routes ExitPlanMode through child service and emits PERMISSION_REQUEST with toolName ExitPlanMode', async () => {
    const { handler, sent } = makeHandler();

    const SESSION_ID = '11111111-2222-4333-8444-555555555555';
    const callback = handler.createCallback(asSessionId(SESSION_ID));

    const ac = new AbortController();
    const pending = callback(
      'ExitPlanMode',
      { plan: 'go' },
      {
        signal: ac.signal,
        toolUseID: 'tool-exit-plan',
        requestId: 'tool-exit-plan',
      },
    );

    await flushMicrotasks();

    const broadcast = sent.find(
      (m) =>
        m.type === MESSAGE_TYPES.PERMISSION_REQUEST &&
        (m.payload as unknown as PermissionRequestPayload).toolName ===
          'ExitPlanMode',
    );
    expect(broadcast).toBeDefined();

    ac.abort();
    await pending;
  });
});

describe('SdkPermissionHandler - PermissionRequest tabId stamping', () => {
  afterEach(() => {
    container.clearInstances();
    jest.clearAllMocks();
  });

  it('stamps tabId only when explicit tabId arg present (no sessionId fallback for permission route)', async () => {
    const { handler, sent } = makeHandler();

    const ROUTING_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const callback = handler.createCallback(asSessionId(ROUTING_ID));

    const ac = new AbortController();
    const pending = callback(
      'Bash',
      { command: 'ls' },
      {
        signal: ac.signal,
        toolUseID: 'tool-use-1',
        requestId: 'tool-use-1',
      },
    );

    await flushMicrotasks();

    const broadcast = sent.find(
      (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
    );
    expect(broadcast).toBeDefined();
    const payload = broadcast!.payload as unknown as PermissionRequestPayload;
    expect(payload.tabId).toBeUndefined();
    expect(payload.sessionId).toBe(ROUTING_ID);

    ac.abort();
    await pending;
  });

  it('prefers explicit tabId argument over sessionId (resumed-session path)', async () => {
    const { handler, sent } = makeHandler();

    const REAL_SESSION_UUID = '11111111-2222-4333-8444-555555555555';
    const EXPLICIT_TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const callback = handler.createCallback(
      asSessionId(REAL_SESSION_UUID),
      undefined,
      asTabId(EXPLICIT_TAB_ID),
    );

    const ac = new AbortController();
    const pending = callback(
      'Write',
      { file_path: '/tmp/x', content: 'y' },
      {
        signal: ac.signal,
        toolUseID: 'tool-use-2',
        requestId: 'tool-use-2',
      },
    );

    await flushMicrotasks();

    const broadcast = sent.find(
      (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
    );
    expect(broadcast).toBeDefined();
    const payload = broadcast!.payload as unknown as PermissionRequestPayload;
    expect(payload.tabId).toBe(EXPLICIT_TAB_ID);
    expect(payload.sessionId).toBe(REAL_SESSION_UUID);

    ac.abort();
    await pending;
  });

  it('emits PermissionRequest with undefined tabId when no routing context available (sub-agent / CLI path)', async () => {
    const { handler, sent } = makeHandler();

    const callback = handler.createCallback(undefined, undefined, undefined);

    const ac = new AbortController();
    const pending = callback(
      'Bash',
      { command: 'echo' },
      {
        signal: ac.signal,
        toolUseID: 'tool-use-3',
        requestId: 'tool-use-3',
      },
    );

    await flushMicrotasks();

    const broadcast = sent.find(
      (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
    );
    expect(broadcast).toBeDefined();
    const payload = broadcast!.payload as unknown as PermissionRequestPayload;
    expect(payload.tabId).toBeUndefined();
    expect(payload.sessionId).toBeUndefined();

    ac.abort();
    await pending;
  });
});

// The surface-workflow regression (TASK_2026_317). `SdkQueryOptionsBuilder`
// pins the routing ids at build time, when a NEW session has no SDK UUID yet,
// so it falls back to the caller's tabId. For a chat tab that is harmless. For
// a New Project / harness surface that tabId is a CORRELATION id, and stamping
// it on both fields left the prompt unroutable: the question surfaced on
// whichever canvas tile was focused, and `chat:pending-questions` — which
// looks up by real session id — could never replay it after a reload.
describe('SdkPermissionHandler - live session id resolution', () => {
  const CORRELATION_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const REAL_SESSION_UUID = '11111111-2222-4333-8444-555555555555';

  afterEach(() => {
    container.clearInstances();
    jest.clearAllMocks();
  });

  it('stamps the resolved SDK session id on a permission request, keeping the correlation id as tabId', async () => {
    const { handler, sent } = makeHandler();
    // Stands in for the SessionRecord the real resolver closes over.
    const record: { realSessionId: string | null } = { realSessionId: null };
    const callback = handler.createCallback(
      asSessionId(CORRELATION_ID),
      undefined,
      asTabId(CORRELATION_ID),
      undefined,
      CORRELATION_ID,
      () => record.realSessionId ?? undefined,
    );

    // The SDK `init` message lands between callback creation and the first
    // tool call — which is the whole point of resolving live.
    record.realSessionId = REAL_SESSION_UUID;

    const ac = new AbortController();
    const pending = callback(
      'Bash',
      { command: 'ls' },
      {
        signal: ac.signal,
        toolUseID: 'tool-use-live-1',
        requestId: 'tool-use-live-1',
      },
    );
    await flushMicrotasks();

    const payload = sent.find(
      (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
    )?.payload as unknown as PermissionRequestPayload;
    expect(payload.sessionId).toBe(REAL_SESSION_UUID);
    expect(payload.tabId).toBe(CORRELATION_ID);

    ac.abort();
    await pending;
  });

  describe('AskUserQuestion lane id', () => {
    const LANE_SESSION_ID = '11111111-2222-4333-8444-555555555555';
    const QUESTION_INPUT = {
      questions: [
        {
          question: 'Continue?',
          header: 'Confirm',
          options: [{ label: 'Yes' }, { label: 'No' }],
        },
      ],
    };

    async function askAndCapture(
      cliAgentResolver?: () => string | undefined,
    ): Promise<AskUserQuestionPayload> {
      const { handler, sent } = makeHandler();
      const callback = handler.createCallback(
        asSessionId(LANE_SESSION_ID),
        cliAgentResolver,
      );
      const ac = new AbortController();
      const pending = callback('AskUserQuestion', QUESTION_INPUT, {
        signal: ac.signal,
        toolUseID: 'tool-lane-ask',
        requestId: 'tool-lane-ask',
      });
      await flushMicrotasks();
      const broadcast = sent.find(
        (m) => m.type === MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST,
      );
      expect(broadcast).toBeDefined();
      ac.abort();
      await pending;
      return broadcast!.payload as unknown as AskUserQuestionPayload;
    }

    it('carries the resolved lane agentId on a lane question', async () => {
      const payload = await askAndCapture(() => 'lane-agent-42');
      expect(payload.agentId).toBe('lane-agent-42');
      expect(payload.sessionId).toBe(LANE_SESSION_ID);
    });

    it('sends a main chat question without an agentId key', async () => {
      const payload = await askAndCapture();
      expect('agentId' in payload).toBe(false);
      expect(payload.sessionId).toBe(LANE_SESSION_ID);
    });

    it('sends the question without an agentId when the lane id is unresolved', async () => {
      const payload = await askAndCapture(() => undefined);
      expect('agentId' in payload).toBe(false);
    });
  });

  it('stamps the resolved SDK session id on an AskUserQuestion request', async () => {
    const { handler, sent } = makeHandler();
    const callback = handler.createCallback(
      asSessionId(CORRELATION_ID),
      undefined,
      asTabId(CORRELATION_ID),
      undefined,
      CORRELATION_ID,
      () => REAL_SESSION_UUID,
    );

    const ac = new AbortController();
    const pending = callback(
      'AskUserQuestion',
      {
        questions: [
          {
            question: 'Which audience?',
            header: 'Audience',
            multiSelect: false,
            options: [
              { label: 'Devs', description: 'developers' },
              { label: 'Ops', description: 'operators' },
            ],
          },
        ],
      },
      {
        signal: ac.signal,
        toolUseID: 'tool-use-live-2',
        requestId: 'tool-use-live-2',
      },
    );
    await flushMicrotasks();

    const payload = sent.find(
      (m) => m.type === MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST,
    )?.payload as unknown as AskUserQuestionPayload;
    expect(payload.sessionId).toBe(REAL_SESSION_UUID);
    expect(payload.tabId).toBe(CORRELATION_ID);

    ac.abort();
    await pending;
  });

  it('makes the question findable by REAL session id, which is what chat:pending-questions asks for', async () => {
    const { handler } = makeHandler();
    const callback = handler.createCallback(
      asSessionId(CORRELATION_ID),
      undefined,
      asTabId(CORRELATION_ID),
      undefined,
      CORRELATION_ID,
      () => REAL_SESSION_UUID,
    );

    const ac = new AbortController();
    const pending = callback(
      'AskUserQuestion',
      {
        questions: [
          {
            question: 'Which stack?',
            header: 'Stack',
            multiSelect: false,
            options: [
              { label: 'Node', description: 'node' },
              { label: 'Deno', description: 'deno' },
            ],
          },
        ],
      },
      {
        signal: ac.signal,
        toolUseID: 'tool-use-live-3',
        requestId: 'tool-use-live-3',
      },
    );
    await flushMicrotasks();

    expect(handler.listPendingQuestions(REAL_SESSION_UUID)).toHaveLength(1);
    // The correlation id still resolves it too — the registry matches on
    // either field, so session teardown keyed on the tab id still works.
    expect(handler.listPendingQuestions(CORRELATION_ID)).toHaveLength(1);

    ac.abort();
    await pending;
  });

  it('falls back to the build-time id while the SDK session id is still unknown', async () => {
    const { handler, sent } = makeHandler();
    const callback = handler.createCallback(
      asSessionId(CORRELATION_ID),
      undefined,
      asTabId(CORRELATION_ID),
      undefined,
      CORRELATION_ID,
      () => undefined, // no `init` yet
    );

    const ac = new AbortController();
    const pending = callback(
      'Bash',
      { command: 'ls' },
      {
        signal: ac.signal,
        toolUseID: 'tool-use-live-4',
        requestId: 'tool-use-live-4',
      },
    );
    await flushMicrotasks();

    const payload = sent.find(
      (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
    )?.payload as unknown as PermissionRequestPayload;
    expect(payload.sessionId).toBe(CORRELATION_ID);

    ac.abort();
    await pending;
  });

  it('ignores a resolver that returns a non-UUID rather than stamping garbage', async () => {
    const { handler, sent } = makeHandler();
    const callback = handler.createCallback(
      asSessionId(CORRELATION_ID),
      undefined,
      asTabId(CORRELATION_ID),
      undefined,
      CORRELATION_ID,
      () => 'not-a-uuid',
    );

    const ac = new AbortController();
    const pending = callback(
      'Bash',
      { command: 'ls' },
      {
        signal: ac.signal,
        toolUseID: 'tool-use-live-5',
        requestId: 'tool-use-live-5',
      },
    );
    await flushMicrotasks();

    const payload = sent.find(
      (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
    )?.payload as unknown as PermissionRequestPayload;
    expect(payload.sessionId).toBe(CORRELATION_ID);

    ac.abort();
    await pending;
  });
});

describe('SdkPermissionHandler - cleanupPendingPermissions keying', () => {
  afterEach(() => {
    container.clearInstances();
    jest.clearAllMocks();
  });

  it('cleanupPendingPermissions - keying by tabId cleans interactive-path requests', async () => {
    const { handler, sent } = makeHandler();

    const TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const SESSION_UUID = '11111111-2222-4333-8444-555555555555';
    const callback = handler.createCallback(
      asSessionId(SESSION_UUID),
      undefined,
      asTabId(TAB_ID),
    );

    const pending = callback(
      'Bash',
      { command: 'ls' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-cleanup-tab',
        requestId: 'tool-cleanup-tab',
      },
    );

    await flushMicrotasks();
    expect(sent.some((m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST)).toBe(
      true,
    );

    handler.cleanupPendingPermissions(TAB_ID);

    const result = await pending;
    expect(result).toMatchObject({ behavior: 'deny' });
  });

  it('keepPlanMode by the old session id keeps the card and plan mode of the new one', async () => {
    const { handler, sent } = makeHandler();
    const TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const OLD_UUID = '11111111-2222-4333-8444-555555555555';
    const NEW_UUID = '22222222-2222-4333-8444-555555555555';
    const settled: string[] = [];
    const ask = (uuid: string) =>
      void handler
        .createCallback(asSessionId(uuid), undefined, asTabId(TAB_ID))(
          'Bash',
          { command: 'ls' },
          {
            signal: new AbortController().signal,
            toolUseID: uuid,
            requestId: uuid,
          },
        )
        .then(() => settled.push(uuid));
    ask(OLD_UUID);
    ask(NEW_UUID);
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    await settle();

    handler.cleanupPendingPermissions(OLD_UUID, { keepPlanMode: true });
    await settle();
    expect(settled).toEqual([OLD_UUID]);
    expect(sent.some((m) => m.type === MESSAGE_TYPES.PLAN_MODE_CHANGED)).toBe(
      false,
    );
    handler.cleanupPendingPermissions(TAB_ID);
  });

  it('cleanupPendingPermissions - keying by sessionId cleans CLI-path requests', async () => {
    const { handler, sent } = makeHandler();

    const SESSION_UUID = '11111111-2222-4333-8444-555555555555';
    const callback = handler.createCallback(asSessionId(SESSION_UUID));

    const pending = callback(
      'Bash',
      { command: 'ls' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-cleanup-session',
        requestId: 'tool-cleanup-session',
      },
    );

    await flushMicrotasks();
    expect(sent.some((m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST)).toBe(
      true,
    );

    handler.cleanupPendingPermissions(SESSION_UUID);

    const result = await pending;
    expect(result).toMatchObject({ behavior: 'deny' });
  });

  it('keeps an approval pending when the Pi question in the same tab is cancelled', async () => {
    const { handler } = makeHandler();
    const session = asSessionId('11111111-2222-4333-8444-555555555555');
    const tab = asTabId('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
    if (!session || !tab) throw new Error('Invalid fixture');
    const callback = handler.createCallback(session, undefined, tab);
    const approval = callback(
      'Bash',
      { command: 'ls' },
      {
        signal: new AbortController().signal,
        toolUseID: 'approval',
        requestId: 'approval',
      },
    );
    await flushMicrotasks();
    const controller = new AbortController();
    const question = handler.askPiQuestion(
      { questions: [] },
      'question',
      session,
      controller.signal,
      tab,
    );
    controller.abort();
    await expect(question).resolves.toMatchObject({ behavior: 'deny' });
    expect(handler.getPendingPermissionCount(session)).toBe(1);
    handler.cleanupPendingPermissions(session);
    await approval;
  });

  it('cleanupPendingPermissions - all-cleanup (no arg) clears both interactive and CLI requests', async () => {
    const { handler } = makeHandler();

    const TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const SESSION_UUID = '11111111-2222-4333-8444-555555555555';
    const CLI_SESSION = 'cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa';

    const interactiveCallback = handler.createCallback(
      asSessionId(SESSION_UUID),
      undefined,
      asTabId(TAB_ID),
    );
    const interactivePending = interactiveCallback(
      'Bash',
      { command: 'ls' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-all-interactive',
        requestId: 'tool-all-interactive',
      },
    );

    const cliCallback = handler.createCallback(asSessionId(CLI_SESSION));
    const cliPending = cliCallback(
      'Write',
      { file_path: '/tmp/x', content: 'y' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-all-cli',
        requestId: 'tool-all-cli',
      },
    );

    await flushMicrotasks();

    handler.cleanupPendingPermissions();

    const [interactiveResult, cliResult] = await Promise.all([
      interactivePending,
      cliPending,
    ]);

    expect(interactiveResult).toMatchObject({ behavior: 'deny' });
    expect(cliResult).toMatchObject({ behavior: 'deny' });
  });

  // TASK_2026_295: `if (sessionId)` sent '' down the no-arg branch, so a caller
  // that lost its id nuked every pending permission in the process — an
  // unrelated live session received a systemAbort deny, which the model reads
  // as the user refusing the tool.
  it('cleanupPendingPermissions - an empty sessionId must NOT take the global branch', async () => {
    const { handler } = makeHandler();

    const OTHER_SESSION = 'cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa';
    const callback = handler.createCallback(asSessionId(OTHER_SESSION));
    const pending = callback(
      'Bash',
      { command: 'ls' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-empty-cleanup',
        requestId: 'tool-empty-cleanup',
      },
    );

    await flushMicrotasks();

    handler.cleanupPendingPermissions('');
    await flushMicrotasks();

    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await flushMicrotasks();
    expect(settled).toBe(false);

    // The unrelated request is still live and still resolvable on its own terms.
    handler.cleanupPendingPermissions(OTHER_SESSION);
    await expect(pending).resolves.toMatchObject({ behavior: 'deny' });
  });
});

describe('SdkPermissionHandler - per-session level resolver', () => {
  afterEach(() => {
    container.clearInstances();
    jest.clearAllMocks();
  });

  it('auto-approves a dangerous tool when the session resolver returns yolo', async () => {
    const { handler, sent } = makeHandler();

    const callback = handler.createCallback(
      asSessionId('11111111-2222-4333-8444-555555555555'),
      undefined,
      undefined,
      () => 'yolo',
    );

    const result = await callback(
      'Bash',
      { command: 'rm -rf /' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-yolo',
        requestId: 'tool-yolo',
      },
    );

    expect(result).toMatchObject({ behavior: 'allow' });
    expect(
      sent.find((m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST),
    ).toBeUndefined();
  });

  it('isolates sessions: a yolo session auto-approves while an ask session still prompts', async () => {
    const { handler, sent } = makeHandler();

    // Same handler, two sessions with independent resolvers — the global
    // _permissionLevel field is untouched (defaults to 'ask').
    const yoloCallback = handler.createCallback(
      asSessionId('aaaaaaaa-1111-4111-8111-111111111111'),
      undefined,
      undefined,
      () => 'yolo',
    );
    const askCallback = handler.createCallback(
      asSessionId('bbbbbbbb-2222-4222-8222-222222222222'),
      undefined,
      undefined,
      () => 'ask',
    );

    const yoloResult = await yoloCallback(
      'Bash',
      { command: 'ls' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-iso-yolo',
        requestId: 'tool-iso-yolo',
      },
    );
    expect(yoloResult).toMatchObject({ behavior: 'allow' });

    const ac = new AbortController();
    const askPending = askCallback(
      'Bash',
      { command: 'ls' },
      {
        signal: ac.signal,
        toolUseID: 'tool-iso-ask',
        requestId: 'tool-iso-ask',
      },
    );
    await flushMicrotasks();

    // The ask session was NOT auto-approved by the other session's yolo — it
    // routed a permission prompt to the UI.
    expect(
      sent.filter((m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST),
    ).toHaveLength(1);

    ac.abort();
    await askPending;
  });

  describe('AskUserQuestion on a page-questions tab', () => {
    const SESSION_ID = '22222222-3333-4444-8555-666666666666';
    const TAB_ID = 'tab-page';
    const QUESTION_INPUT = {
      questions: [
        {
          question: 'Continue?',
          header: 'Confirm',
          options: [{ label: 'Yes' }, { label: 'No' }],
        },
      ],
    };
    const DENY_MESSAGE =
      'Do not ask here. Add the question to the project page with ptah_project_state_update (questions) and go on.';

    async function ask(
      handler: ReturnType<typeof makeHandler>['handler'],
      routingHint: string,
      signal: AbortSignal,
    ) {
      const callback = handler.createCallback(
        asSessionId(SESSION_ID),
        undefined,
        undefined,
        undefined,
        routingHint,
      );
      return callback('AskUserQuestion', QUESTION_INPUT, {
        signal,
        toolUseID: 'tool-page-ask',
        requestId: 'tool-page-ask',
      });
    }

    it('denies the call without a card for a registered tab', async () => {
      const { handler, sent } = makeHandler();
      handler.holdPageQuestions(TAB_ID);
      const result = await ask(handler, TAB_ID, new AbortController().signal);
      expect(result).toEqual({
        behavior: 'deny',
        message: DENY_MESSAGE,
        interrupt: false,
      });
      expect(
        sent.find((m) => m.type === MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST),
      ).toBeUndefined();
    });

    it('keeps the card for another tab and for a released tab', async () => {
      const { handler, sent } = makeHandler();
      const release = handler.holdPageQuestions(TAB_ID);
      const ac = new AbortController();
      const other = ask(handler, 'tab-other', ac.signal);
      await flushMicrotasks();
      expect(
        sent.filter((m) => m.type === MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST),
      ).toHaveLength(1);
      release();
      const released = ask(handler, TAB_ID, ac.signal);
      await flushMicrotasks();
      expect(
        sent.filter((m) => m.type === MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST),
      ).toHaveLength(2);
      ac.abort();
      await Promise.all([other, released]);
    });

    it('stays registered until every holder released the tab', async () => {
      const { handler } = makeHandler();
      const first = handler.holdPageQuestions(TAB_ID);
      const second = handler.holdPageQuestions(TAB_ID);
      first();
      first();
      const result = await ask(handler, TAB_ID, new AbortController().signal);
      expect(result).toMatchObject({ behavior: 'deny', message: DENY_MESSAGE });
      second();
    });

    it('checks pageQuestionHint without needing routingHint', async () => {
      const { handler, sent } = makeHandler();
      const release = handler.holdPageQuestions(TAB_ID);
      const callback = handler.createCallback(
        asSessionId(SESSION_ID),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        TAB_ID,
      );
      const denied = await callback('AskUserQuestion', QUESTION_INPUT, {
        signal: new AbortController().signal,
        toolUseID: 'tool-page-hint',
        requestId: 'tool-page-hint',
      });
      expect(denied).toEqual({
        behavior: 'deny',
        message: DENY_MESSAGE,
        interrupt: false,
      });
      expect(sent).toEqual([]);

      release();
      const ac = new AbortController();
      const pending = callback('AskUserQuestion', QUESTION_INPUT, {
        signal: ac.signal,
        toolUseID: 'tool-page-hint-released',
        requestId: 'tool-page-hint-released',
      });
      await flushMicrotasks();
      expect(
        sent.filter((m) => m.type === MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST),
      ).toHaveLength(1);
      ac.abort();
      await pending;
    });
  });

  it('AskUserQuestion bypasses yolo auto-approval: a yolo session still routes the question to the UI', async () => {
    const { handler, sent } = makeHandler();

    // YOLO auto-approves ordinary tools, but AskUserQuestion is an interactive
    // tool that MUST still reach the UI — the handler intercepts it BEFORE the
    // yolo auto-approve branch. Regression guard for the YOLO→'default'
    // permission-mode fix (which keeps canUseTool in the loop).
    const callback = handler.createCallback(
      asSessionId('dddddddd-4444-4444-8444-444444444444'),
      undefined,
      undefined,
      () => 'yolo',
    );

    const ac = new AbortController();
    const pending = callback(
      'AskUserQuestion',
      {
        questions: [
          {
            question: 'Continue?',
            header: 'Confirm',
            options: [{ label: 'Yes' }, { label: 'No' }],
          },
        ],
      },
      {
        signal: ac.signal,
        toolUseID: 'tool-yolo-ask',
        requestId: 'tool-yolo-ask',
      },
    );

    await flushMicrotasks();

    const broadcast = sent.find(
      (m) => m.type === MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST,
    );
    expect(broadcast).toBeDefined();
    expect(
      (broadcast!.payload as unknown as AskUserQuestionPayload).toolName,
    ).toBe('AskUserQuestion');
    // It was NOT silently auto-approved like an ordinary yolo tool call.
    expect(
      sent.find((m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST),
    ).toBeUndefined();

    ac.abort();
    await pending;
  });

  it('ExitPlanMode bypasses yolo auto-approval: a yolo session still routes the plan prompt to the UI', async () => {
    const { handler, sent } = makeHandler();

    const callback = handler.createCallback(
      asSessionId('eeeeeeee-5555-4555-8555-555555555555'),
      undefined,
      undefined,
      () => 'yolo',
    );

    const ac = new AbortController();
    const pending = callback(
      'ExitPlanMode',
      { plan: 'go' },
      {
        signal: ac.signal,
        toolUseID: 'tool-yolo-exit-plan',
        requestId: 'tool-yolo-exit-plan',
      },
    );

    await flushMicrotasks();

    const broadcast = sent.find(
      (m) =>
        m.type === MESSAGE_TYPES.PERMISSION_REQUEST &&
        (m.payload as unknown as PermissionRequestPayload).toolName ===
          'ExitPlanMode',
    );
    expect(broadcast).toBeDefined();

    ac.abort();
    await pending;
  });

  it('falls back to the global level when no resolver is supplied (CLI path)', async () => {
    const { handler, sent } = makeHandler();
    handler.setPermissionLevel('yolo');

    const callback = handler.createCallback(
      asSessionId('cccccccc-3333-4333-8333-333333333333'),
    );

    const result = await callback(
      'Bash',
      { command: 'ls' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-cli-global',
        requestId: 'tool-cli-global',
      },
    );

    expect(result).toMatchObject({ behavior: 'allow' });
    expect(
      sent.find((m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST),
    ).toBeUndefined();
  });
});

describe('SdkPermissionHandler - F2 unroutable deny-timeout (TASK_2026_155, Task 1.4)', () => {
  afterEach(() => {
    container.clearInstances();
    jest.clearAllMocks();
  });

  it('unroutable request (no UUID sessionId, gw-* tabId) with no response resolves deny after 60s, cleans up pendingRequests/pendingRequestContext, and logs a warn', async () => {
    jest.useFakeTimers();
    try {
      const { handler, sent, logger } = makeHandler();
      // sessionId is a gateway routing id, NOT a UUID -> unroutable (broadcast
      // fallback case per context.md F2). No tabId either.
      const callback = handler.createCallback(
        asSessionId('gw-conv-1'),
        undefined,
        undefined,
      );

      const ac = new AbortController();
      const pending = callback(
        'Bash',
        { command: 'ls' },
        {
          signal: ac.signal,
          toolUseID: 'tool-unroutable',
          requestId: 'tool-unroutable',
        },
      );

      await flushMicrotasks();
      const broadcast = sent.find(
        (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
      );
      expect(broadcast).toBeDefined();
      const requestId = (
        broadcast!.payload as unknown as PermissionRequestPayload
      ).id;

      // The 60s unroutable deny timer must be armed (and only that one).
      expect(jest.getTimerCount()).toBe(1);

      await jest.advanceTimersByTimeAsync(60_000);

      const result = (await pending) as unknown as DenyResult;
      expect(result.behavior).toBe('deny');

      // A timeout is a system abort, not a refusal — nobody ever saw the
      // prompt. interrupt:true is what makes the CLI swap in its canned
      // "the user doesn't want to take this action" string, which is how this
      // path used to read to the model as a deliberate deny (TASK_2026_247).
      expect(result.interrupt).toBe(false);
      expect(result.origin).toBe('host-timeout');
      expect(result.message).toMatch(
        /^Ptah host closed the permission request for Bash because the request timed out/,
      );
      expect(result.message).toContain(HOST_CONTINUATION);

      const warnedTimeout = (logger.warn as jest.Mock).mock.calls.some((call) =>
        String(call[0]).toLowerCase().includes('timed out'),
      );
      expect(warnedTimeout).toBe(true);

      const internal = handler as unknown as {
        pendingRequests: Map<string, unknown>;
        pendingRequestContext: Map<string, unknown>;
      };
      expect(handler.cancelRequest(requestId, 'host-timeout')).toBe(false);
      expect(internal.pendingRequests.has(requestId)).toBe(false);
      expect(internal.pendingRequestContext.has(requestId)).toBe(false);
      expect(jest.getTimerCount()).toBe(0);

      ac.abort();
    } finally {
      jest.useRealTimers();
    }
  });

  // TASK_2026_295: a CLI-agent request has no UUID session or tab, but
  // sendPermissionRequest routes it to the agent monitor panel by agentId, the
  // panel renders it, and the answer returns via agent:permissionResponse →
  // handleResponse(requestId) — a round trip that involves no session or tab.
  // Classifying it unroutable gave the user a real, visible prompt that
  // auto-denied itself after 60s.
  it('a CLI-agent request is routable: it goes to the agent monitor panel, outlives the 60s unroutable window, and stays answerable', async () => {
    jest.useFakeTimers();
    try {
      const { handler, sent } = makeHandler();
      const callback = handler.createCallback(
        // No UUID session id and no tabId — the parentless ptah-cli spawn.
        undefined,
        () => 'agent-cli-7',
        undefined,
      );

      const ac = new AbortController();
      const pending = callback(
        'Bash',
        { command: 'ls' },
        {
          signal: ac.signal,
          toolUseID: 'tool-cli-agent',
          requestId: 'tool-cli-agent',
        },
      );

      await flushMicrotasks();

      const monitorMessage = sent.find(
        (m) => m.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
      );
      if (!monitorMessage) {
        throw new Error(
          'expected an AGENT_MONITOR_PERMISSION_REQUEST to be sent',
        );
      }
      const agentPayload = monitorMessage.payload as unknown as {
        requestId: string;
        agentId: string;
        timeoutAt: number;
      };
      expect(agentPayload.agentId).toBe('agent-cli-7');
      // Bounded, not infinite: `timeoutAt` is a real future instant, and the
      // ceiling is far beyond the 60s unroutable window this route used to be
      // wrongly charged.
      expect(agentPayload.timeoutAt).toBeGreaterThan(Date.now() + 60_000);
      expect(jest.getTimerCount()).toBe(1);

      // The Wave 1 invariant, unchanged: 60s must NOT auto-deny this prompt.
      // The user is looking at a real card and gets to answer it.
      await jest.advanceTimersByTimeAsync(120_000);
      let settled = false;
      void pending.then(() => {
        settled = true;
      });
      await flushMicrotasks();
      expect(settled).toBe(false);

      // And the user's eventual answer still resolves it, keyed on requestId
      // alone — the path agent:permissionResponse takes.
      handler.handleResponse(agentPayload.requestId, {
        id: agentPayload.requestId,
        decision: 'allow',
      });

      const result = (await pending) as unknown as { behavior: string };
      expect(result.behavior).toBe('allow');

      ac.abort();
    } finally {
      jest.useRealTimers();
    }
  });

  // TASK_2026_295 Wave 2: making the CLI-agent route "routable" also handed it
  // `timeoutAt = 0` and no timer, i.e. an unbounded wait. The only remaining net
  // was the `delivered === false` branch, which is a TRANSPORT check —
  // `postMessage` succeeding reports `delivered: true` even when
  // `AgentMonitorStore.onPermissionRequest` parks the prompt in
  // `_pendingPermissionBuffer` because the agent card has not spawned. That
  // buffer has no TTL and is drained only by the matching `onAgentSpawned`, so a
  // crash or webview reload between `setAgentId()` and that event left the SDK
  // stream stalled on a tool call forever. Bounded failure beats unbounded.
  it('a CLI-agent request whose card never appears is denied at the ceiling instead of waiting forever', async () => {
    jest.useFakeTimers();
    try {
      const { handler, logger } = makeHandler();
      const callback = handler.createCallback(
        undefined,
        () => 'agent-cli-orphan',
        undefined,
      );

      const ac = new AbortController();
      const pending = callback(
        'Bash',
        { command: 'ls' },
        {
          signal: ac.signal,
          toolUseID: 'tool-cli-orphan',
          requestId: 'tool-cli-orphan',
        },
      );

      await flushMicrotasks();

      // Nobody ever answers — the card was buffered and never drained.
      await jest.advanceTimersByTimeAsync(10 * 60 * 1000);

      const result = (await pending) as unknown as DenyResult;
      expect(result.behavior).toBe('deny');
      // A timeout is a system abort, not a refusal — same contract as the
      // unroutable window, so the model is not told the user objected.
      expect(result.interrupt).toBe(false);
      expect(result.origin).toBe('host-timeout');
      expect(result.message).toMatch(
        /^Ptah host closed the permission request for Bash because the request timed out/,
      );
      expect(result.message).toContain(HOST_CONTINUATION);

      const warnedTimeout = (logger.warn as jest.Mock).mock.calls.some((call) =>
        String(call[0]).toLowerCase().includes('timed out'),
      );
      expect(warnedTimeout).toBe(true);

      const internal = handler as unknown as {
        pendingRequests: Map<string, unknown>;
        pendingRequestContext: Map<string, unknown>;
      };
      expect(internal.pendingRequests.size).toBe(0);
      expect(internal.pendingRequestContext.size).toBe(0);

      ac.abort();
    } finally {
      jest.useRealTimers();
    }
  });

  it('emits prompt lifecycle events with the raw routing hint: requested (unroutable, 60s) then resolved timed-out (TASK_2026_271 #1)', async () => {
    jest.useFakeTimers();
    try {
      const { handler } = makeHandler();
      const seen: Array<Record<string, unknown>> = [];
      const unsubscribe = handler.onPromptLifecycle((e) => {
        seen.push(e as unknown as Record<string, unknown>);
      });
      const callback = handler.createCallback(
        undefined,
        undefined,
        undefined,
        undefined,
        'gw-conv-9',
      );

      const ac = new AbortController();
      const pending = callback(
        'Write',
        { file_path: '/tmp/a', content: 'x' },
        { signal: ac.signal, toolUseID: 'tool-lc', requestId: 'tool-lc' },
      );
      await flushMicrotasks();

      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({
        phase: 'requested',
        routingHint: 'gw-conv-9',
        toolName: 'Write',
        routable: false,
        timeoutMs: 60_000,
      });

      await jest.advanceTimersByTimeAsync(60_000);
      await pending;

      expect(seen).toHaveLength(2);
      expect(seen[1]).toMatchObject({
        phase: 'resolved',
        routingHint: 'gw-conv-9',
        toolName: 'Write',
        outcome: 'timed-out',
      });
      expect(seen[1]['requestId']).toBe(seen[0]['requestId']);

      unsubscribe();
      ac.abort();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a routable prompt answered allow emits requested (routable, no timeout) then resolved allowed', async () => {
    const { handler, sent } = makeHandler();
    const seen: Array<Record<string, unknown>> = [];
    handler.onPromptLifecycle((e) => {
      seen.push(e as unknown as Record<string, unknown>);
    });
    const TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const callback = handler.createCallback(
      asSessionId(TAB_ID),
      undefined,
      asTabId(TAB_ID),
      undefined,
      TAB_ID,
    );
    const ac = new AbortController();
    const pending = callback(
      'Bash',
      { command: 'ls' },
      { signal: ac.signal, toolUseID: 'tool-lc2', requestId: 'tool-lc2' },
    );
    await flushMicrotasks();
    const requestId = (
      sent.find((m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST)!
        .payload as unknown as PermissionRequestPayload
    ).id;
    expect(seen[0]).toMatchObject({ phase: 'requested', routable: true });
    expect(seen[0]['timeoutMs']).toBeUndefined();

    handler.handleResponse(requestId, { id: requestId, decision: 'allow' });
    await pending;
    expect(seen[1]).toMatchObject({ phase: 'resolved', outcome: 'allowed' });
  });

  it('routed request (valid UUID sessionId) stays answerable while its owner is present', async () => {
    jest.useFakeTimers();
    try {
      const { handler, sent } = makeHandler();
      const ROUTABLE_SESSION = '11111111-2222-4333-8444-555555555555';
      const callback = handler.createCallback(asSessionId(ROUTABLE_SESSION));

      const ac = new AbortController();
      const pending = callback(
        'Bash',
        { command: 'ls' },
        {
          signal: ac.signal,
          toolUseID: 'tool-routable',
          requestId: 'tool-routable',
        },
      );

      await flushMicrotasks();
      const broadcast = sent.find(
        (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
      );
      expect(broadcast).toBeDefined();
      const requestId = (
        broadcast!.payload as unknown as PermissionRequestPayload
      ).id;

      // The verified owner may take time to decide; session teardown settles the wait.
      expect(jest.getTimerCount()).toBe(0);

      await jest.advanceTimersByTimeAsync(120_000);

      const internal = handler as unknown as {
        pendingRequests: Map<string, unknown>;
      };
      expect(internal.pendingRequests.has(requestId)).toBe(true);

      // Cleanup so the promise settles and the test does not leak a pending
      // await; this is NOT part of the assertion — the request never denied
      // itself, we abort it ourselves.
      ac.abort();
      const result = await pending;
      expect(result).toMatchObject({ behavior: 'deny', interrupt: false });
    } finally {
      jest.useRealTimers();
    }
  });

  it('a real response arriving before the timeout clears the timer — no double-resolve, no leaked timer', async () => {
    jest.useFakeTimers();
    try {
      const { handler, sent } = makeHandler();
      const callback = handler.createCallback(
        asSessionId('gw-conv-9'),
        undefined,
        undefined,
      );

      const ac = new AbortController();
      const pending = callback(
        'Bash',
        { command: 'ls' },
        {
          signal: ac.signal,
          toolUseID: 'tool-early-response',
          requestId: 'tool-early-response',
        },
      );

      await flushMicrotasks();
      const broadcast = sent.find(
        (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
      );
      expect(broadcast).toBeDefined();
      const requestId = (
        broadcast!.payload as unknown as PermissionRequestPayload
      ).id;

      // The 60s unroutable deny timer is armed before the response arrives.
      expect(jest.getTimerCount()).toBe(1);

      handler.handleResponse(requestId, { id: requestId, decision: 'allow' });

      const result = await pending;
      expect(result).toMatchObject({ behavior: 'allow' });

      // clearTimer() ran as part of the resolve wrapper — no leaked timer.
      expect(jest.getTimerCount()).toBe(0);

      // Advancing past the original 60s window must not throw or re-resolve
      // (Promise settles once; a leaked timer would show up as a non-zero
      // getTimerCount() above, which is the load-bearing assertion here).
      await expect(
        jest.advanceTimersByTimeAsync(60_000),
      ).resolves.toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('PermissionRequestSchema - UUID validation', () => {
  const BASE_VALID = {
    id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    toolName: 'Bash',
    toolInput: { command: 'ls' },
    timestamp: Date.now(),
    description: 'test',
    timeoutAt: 0,
  };

  it('PermissionRequestSchema rejects non-UUID tabId at parse time', () => {
    const result = PermissionRequestSchema.safeParse({
      ...BASE_VALID,
      tabId: 'not-a-uuid',
    });
    expect(result.success).toBe(false);
  });

  it('PermissionRequestSchema rejects non-UUID sessionId at parse time', () => {
    const result = PermissionRequestSchema.safeParse({
      ...BASE_VALID,
      sessionId: 'not-a-uuid',
    });
    expect(result.success).toBe(false);
  });

  it('PermissionRequestSchema accepts valid UUID tabId and sessionId', () => {
    const result = PermissionRequestSchema.safeParse({
      ...BASE_VALID,
      tabId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      sessionId: '11111111-2222-4333-8444-555555555555',
    });
    expect(result.success).toBe(true);
  });

  it('PermissionRequestSchema accepts missing optional tabId and sessionId', () => {
    const result = PermissionRequestSchema.safeParse(BASE_VALID);
    expect(result.success).toBe(true);
  });
});

// ===========================================================================
// TASK_2026_247 — a system abort must not launder itself as a user denial.
//
// Both halves are asserted in contrast, because the whole defect is that the
// two were INDISTINGUISHABLE at the tool-result layer: a teardown-deny and a
// human deny produced byte-identical `{ behavior: 'deny', interrupt: true }`,
// so the CLI substituted its canned "The user doesn't want to take this action
// right now. STOP what you are doing..." string and the agent stopped working.
// Asserting only one side cannot tell them apart and would not catch that.
// ===========================================================================

const HOST_CONTINUATION =
  'The user did not deny it. Do not stop. Continue with other work and ask for permission again if the action is still needed.';

interface DenyResult {
  behavior: string;
  message?: string;
  interrupt?: boolean;
  origin?: string;
}

describe('SdkPermissionHandler - system abort vs user deny mapping', () => {
  afterEach(() => {
    container.clearInstances();
    jest.clearAllMocks();
  });

  const TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const SESSION_UUID = '11111111-2222-4333-8444-555555555555';

  function startRequest(handler: SdkPermissionHandler, sent: SentMessage[]) {
    const callback = handler.createCallback(
      asSessionId(SESSION_UUID),
      undefined,
      asTabId(TAB_ID),
    );
    return callback(
      'Bash',
      { command: 'ls' },
      {
        signal: new AbortController().signal,
        toolUseID: `tool-${sent.length}`,
        requestId: `tool-${sent.length}`,
      },
    );
  }

  function requestIdOf(sent: SentMessage[]): string {
    const broadcast = sent.find(
      (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
    );
    expect(broadcast).toBeDefined();
    return (broadcast!.payload as unknown as PermissionRequestPayload).id;
  }

  const NO_HOST_WORDING =
    /denied by user|user denied permission|SYSTEM ABORT|Extension deactivated/i;

  it('a teardown-closed request yields interrupt:false and Ptah-labeled copy', async () => {
    const { handler, sent } = makeHandler();
    const pending = startRequest(handler, sent);
    await flushMicrotasks();

    // Teardown path — nobody clicked anything.
    handler.cleanupPendingPermissions(TAB_ID);

    const result = (await pending) as unknown as DenyResult;

    expect(result.behavior).toBe('deny');

    // interrupt:true is what makes the CLI swap in its canned user-denial
    // string. A host-closed request MUST NOT take that path.
    expect(result.interrupt).toBe(false);
    expect(result.origin).toBe('host-teardown');
    expect(result.message).toMatch(
      /^Ptah host closed the permission request for Bash because the session ended/,
    );
    expect(result.message).not.toMatch(NO_HOST_WORDING);
    expect(result.message).toContain(HOST_CONTINUATION);
  });

  it('a genuine user deny still yields interrupt:true and the user’s own reason', async () => {
    const { handler, sent } = makeHandler();
    const pending = startRequest(handler, sent);
    await flushMicrotasks();

    const requestId = requestIdOf(sent);
    handler.handleResponse(requestId, {
      id: requestId,
      decision: 'deny',
      reason: 'I do not want you running shell commands here',
    });

    const result = (await pending) as unknown as DenyResult;

    expect(result.behavior).toBe('deny');
    // A real refusal keeps the hard-stop semantics — the agent SHOULD stop.
    expect(result.interrupt).toBe(true);
    expect(result.message).toBe(
      'I do not want you running shell commands here',
    );
    // It must NOT be relabelled as a host action.
    expect(result.message).not.toMatch(/Ptah host/);
  });

  it('the global (no-arg) cleanup also relabels its denials as host actions', async () => {
    const { handler, sent } = makeHandler();
    const pending = startRequest(handler, sent);
    await flushMicrotasks();

    handler.cleanupPendingPermissions();

    const result = (await pending) as unknown as DenyResult;
    expect(result.behavior).toBe('deny');
    expect(result.interrupt).toBe(false);
    expect(result.origin).toBe('host-teardown');
    expect(result.message).toMatch(
      /^Ptah host closed the permission request for Bash because the session ended/,
    );
    expect(result.message).not.toMatch(NO_HOST_WORDING);
    expect(result.message).toContain(HOST_CONTINUATION);
  });

  it('dispose() resolves pending requests as a non-interrupting host-shutdown deny', async () => {
    const { handler, sent } = makeHandler();
    const pending = startRequest(handler, sent);
    await flushMicrotasks();

    handler.dispose();

    const result = (await pending) as unknown as DenyResult;
    expect(result.behavior).toBe('deny');
    expect(result.interrupt).toBe(false);
    expect(result.origin).toBe('host-disposal');
    expect(result.message).toMatch(/the host shut down/);
    expect(result.message).not.toMatch(NO_HOST_WORDING);
    expect(result.message).toContain(HOST_CONTINUATION);
  });

  it.each([true, false])(
    'an aborted signal yields host teardown (aborted before delivery: %s)',
    async (preAborted) => {
      const { handler, sent } = makeHandler();
      const ac = new AbortController();
      if (preAborted) ac.abort();
      const pending = handler.createCallback(
        asSessionId(SESSION_UUID),
        undefined,
        asTabId(TAB_ID),
      )(
        'Bash',
        { command: 'ls' },
        { signal: ac.signal, toolUseID: 'abort-tool', requestId: 'abort-tool' },
      );
      await flushMicrotasks();
      expect(
        sent.some(
          (message) => message.type === MESSAGE_TYPES.PERMISSION_REQUEST,
        ),
      ).toBe(!preAborted);
      if (!preAborted) ac.abort();

      const result = (await pending) as unknown as DenyResult;
      expect(result.behavior).toBe('deny');
      expect(result.interrupt).toBe(false);
      expect(result.origin).toBe('host-teardown');
      expect(result.message).toBe(
        'Ptah closed the permission request because the tool call was interrupted.',
      );
    },
  );

  it('a webview payload cannot claim a host origin on a user deny', async () => {
    const { handler, sent } = makeHandler();
    const pending = startRequest(handler, sent);
    await flushMicrotasks();

    const requestId = requestIdOf(sent);
    handler.handleResponse(requestId, {
      id: requestId,
      decision: 'deny',
      reason: 'No shell here',
      origin: 'host-timeout',
    } as never);

    const result = (await pending) as unknown as DenyResult;
    expect(result.interrupt).toBe(true);
    expect(result.message).toBe('No shell here');
    expect(result.origin).toBeUndefined();
  });

  it('preserves explicit deny_with_message and its non-interrupting feedback', async () => {
    const { handler, sent } = makeHandler();
    const pending = startRequest(handler, sent);
    await flushMicrotasks();
    const id = requestIdOf(sent);
    expect(
      handler.handleResponse(id, {
        id,
        decision: 'deny_with_message',
        reason: 'Use Read first',
      }),
    ).toBe(true);
    await expect(pending).resolves.toMatchObject({
      behavior: 'deny',
      interrupt: false,
      message: expect.stringContaining(`User's message: "Use Read first"`),
    });
    expect(await pending).not.toHaveProperty('origin');
  });

  it.each(['host-timeout', 'host-delivery-failed', 'host-teardown'] as const)(
    'settles through %s when a host cancels during delivery',
    async (origin) => {
      const { handler, logger, sent } = makeHandler(
        undefined,
        undefined,
        undefined,
        undefined,
        ({ type, payload }) => {
          if (type === MESSAGE_TYPES.PERMISSION_REQUEST) {
            expect(handler.cancelRequest(payload['id'] as string, origin)).toBe(
              true,
            );
          }
          return true;
        },
      );
      const pending = startRequest(handler, sent);
      await flushMicrotasks();
      const id = requestIdOf(sent);
      expect(
        handler.handleResponse(id, {
          id,
          decision: 'deny',
          reason: 'late private reason',
        }),
      ).toBe(false);
      expect(logger.warn).toHaveBeenCalledWith(
        '[SdkPermissionHandler] Dropped late or unknown permission response',
        { requestId: id },
      );
      await expect(pending).resolves.toMatchObject({
        behavior: 'deny',
        interrupt: false,
        origin,
        message: expect.stringContaining(HOST_CONTINUATION),
      });
    },
  );

  it('clears the backend timer when the renderer expiry wins', async () => {
    jest.useFakeTimers();
    try {
      const { handler, sent } = makeHandler();
      const pending = handler.createCallback(asSessionId('gw-conv-1'))(
        'Bash',
        { command: 'ls' },
        {
          signal: new AbortController().signal,
          toolUseID: 'tool-1',
          requestId: 'tool-1',
        },
      );
      await flushMicrotasks();
      const id = requestIdOf(sent);
      expect(jest.getTimerCount()).toBe(1);
      expect(handler.cancelRequest(id, 'host-timeout')).toBe(true);
      await expect(pending).resolves.toMatchObject({
        behavior: 'deny',
        origin: 'host-timeout',
        interrupt: false,
        message: expect.stringContaining(
          'the request timed out. The user did not deny it.',
        ),
      });
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([false, true])(
    'closes an undelivered prompt (send rejected: %s)',
    async (reject) => {
      const { handler, sent } = makeHandler(
        undefined,
        undefined,
        undefined,
        undefined,
        () => {
          if (reject) return Promise.reject(new Error('Delivery failed'));
          return false;
        },
      );
      await expect(startRequest(handler, sent)).resolves.toMatchObject({
        behavior: 'deny',
        origin: 'host-delivery-failed',
        interrupt: false,
        message: expect.stringContaining(
          'the prompt could not be shown. The user did not deny it.',
        ),
      });
    },
  );

  it('a lane whose identity never attaches gets a non-interrupting Ptah deny', async () => {
    jest.useFakeTimers();
    try {
      const { handler } = makeHandler();
      const pending = handler.createCallback(
        asSessionId(SESSION_UUID),
        () => undefined,
      )(
        'Bash',
        { command: 'ls' },
        {
          signal: new AbortController().signal,
          toolUseID: 'lane-tool',
          requestId: 'lane-tool',
        },
      );
      await jest.advanceTimersByTimeAsync(10_100);

      const result = (await pending) as unknown as DenyResult;
      expect(result.behavior).toBe('deny');
      expect(result.interrupt).toBe(false);
      expect(result.origin).toBe('host-delivery-failed');
      expect(result.message).toMatch(
        /^Ptah host closed the permission request for Bash because the prompt could not be shown/,
      );
      expect(result.message).not.toMatch(NO_HOST_WORDING);
      expect(result.message).toContain(HOST_CONTINUATION);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('CLI lane callback level override', () => {
  it('routes a Claude-tab lane prompt only to its parent session scope', async () => {
    const parentSessionId = '11111111-2222-4333-8444-555555555555';
    const { handler, sent } = makeHandler(undefined, {
      findAgentInfo: () => ({
        parentSessionId,
        startedAt: '2026-11-07T10:00:00.000Z',
        status: 'running',
      }),
    });
    const abort = new AbortController();
    const pending = handler.createCallback(
      asSessionId(parentSessionId),
      () => 'claude-lane',
    )(
      'Bash',
      { command: 'ls' },
      {
        signal: abort.signal,
        toolUseID: 'claude-lane-tool',
        requestId: 'claude-lane-tool',
      },
    );
    await flushMicrotasks();
    expect(
      sent.filter(
        (message) =>
          message.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
      ),
    ).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          agentId: 'claude-lane',
          parentSessionId,
        }),
      }),
    ]);
    expect(
      sent.some((message) => message.type === MESSAGE_TYPES.PERMISSION_REQUEST),
    ).toBe(false);
    abort.abort();
    await pending;
  });

  it('routes a child chat prompt inline to its own session', async () => {
    const childSessionId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const { handler, sent } = makeHandler();
    const abort = new AbortController();
    const pending = handler.createCallback(asSessionId(childSessionId))(
      'Bash',
      { command: 'ls' },
      {
        signal: abort.signal,
        toolUseID: 'child-tool',
        requestId: 'child-tool',
      },
    );
    await flushMicrotasks();
    expect(
      sent.filter(
        (message) => message.type === MESSAGE_TYPES.PERMISSION_REQUEST,
      ),
    ).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({ sessionId: childSessionId }),
      }),
    ]);
    expect(
      sent.some(
        (message) =>
          message.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
      ),
    ).toBe(false);
    abort.abort();
    await pending;
  });

  it('denies an ownerless lane without delivering its prompt to another session', async () => {
    const { handler, sent } = makeHandler(undefined, {
      findAgentInfo: () => ({
        startedAt: '2026-11-07T10:00:00.000Z',
        status: 'running',
      }),
    });
    await expect(
      handler.createCallback(
        asSessionId('11111111-2222-4333-8444-555555555555'),
        () => 'ownerless-lane',
      )(
        'Bash',
        { command: 'ls' },
        {
          signal: new AbortController().signal,
          toolUseID: 'ownerless-tool',
          requestId: 'ownerless-tool',
        },
      ),
    ).resolves.toMatchObject({ behavior: 'deny' });
    expect(
      sent.filter(
        (message) =>
          message.type === MESSAGE_TYPES.PERMISSION_REQUEST ||
          message.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
      ),
    ).toEqual([]);
  });

  it('ignores an answer keyed to another request while the lane prompt is pending', async () => {
    const { handler, sent } = makeHandler();
    const abort = new AbortController();
    const pending = handler.createCallback(
      asSessionId('11111111-2222-4333-8444-555555555555'),
      () => 'lane-1',
    )(
      'Bash',
      { command: 'ls' },
      {
        signal: abort.signal,
        toolUseID: 'keyed-tool',
        requestId: 'keyed-tool',
      },
    );
    await flushMicrotasks();
    const request = sent.find(
      (message) =>
        message.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
    )?.payload;
    const requestId = request?.['requestId'];
    if (typeof requestId !== 'string') throw new Error('Missing lane request');
    expect(
      handler.handleResponse('different-request', {
        id: 'different-request',
        decision: 'allow',
      }),
    ).toBe(false);
    expect(handler.getPendingCliAgentPermissions()).toEqual([request]);
    handler.handleResponse(requestId, { id: requestId, decision: 'allow' });
    await expect(pending).resolves.toMatchObject({ behavior: 'allow' });
  });

  it('denies a plan-level lane write without emitting an approval prompt', async () => {
    const { handler, sent } = makeHandler();
    const abort = new AbortController();
    const pending = handler.createCallback(
      asSessionId('11111111-2222-4333-8444-555555555555'),
      () => 'plan-lane',
      undefined,
      () => 'plan',
    )(
      'Write',
      { file_path: '/tmp/lane', content: 'x' },
      {
        signal: abort.signal,
        toolUseID: 'plan-write',
        requestId: 'plan-write',
      },
    );
    await flushMicrotasks();
    abort.abort();
    await expect(pending).resolves.toMatchObject({
      behavior: 'deny',
      message: expect.stringContaining('BLOCKED: plan mode'),
    });
    expect(
      sent.filter(
        (message) =>
          message.type === MESSAGE_TYPES.PERMISSION_REQUEST ||
          message.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
      ),
    ).toEqual([]);
  });
  it.each([
    ['ExitPlanMode', { plan: 'go' }, 'deny'],
    ['WebFetch', { url: 'https://example.com' }, 'deny'],
    ['mcp__other__write', { value: 1 }, 'deny'],
    ['SomeUnknownTool', {}, 'deny'],
    ['mcp__ptah__ptah_agent_spawn', { task: 'write files' }, 'deny'],
    ['mcp__ptah__execute_code', { code: 'ptah.help()' }, 'deny'],
    ['mcp__ptah__ptah_git_worktree_add', { branch: 'x' }, 'deny'],
    ['mcp__ptah__ptah_web_search', { query: 'x' }, 'deny'],
    [
      'mcp__ptah__ptah_agent_report',
      { message: 'BLOCKED: plan mode' },
      'allow',
    ],
    ['mcp__ptah__ptah_search_files', { pattern: '*.ts' }, 'allow'],
    [
      'mcp__ptah__ptah_agent_message_ack',
      { messageId: 'm1', state: 'read' },
      'allow',
    ],
  ] as const)(
    'decides %s for a plan-level lane without an approval prompt',
    async (toolName, input, behavior) => {
      const { handler, sent } = makeHandler();
      const result = await handler.createCallback(
        asSessionId('11111111-2222-4333-8444-555555555555'),
        () => 'plan-lane',
        undefined,
        () => 'plan',
      )(
        toolName,
        { ...input },
        {
          signal: new AbortController().signal,
          toolUseID: `plan-${toolName}`,
          requestId: `plan-${toolName}`,
        },
      );
      expect(result).toMatchObject(
        behavior === 'deny'
          ? { behavior, message: expect.stringContaining('BLOCKED: plan mode') }
          : { behavior },
      );
      expect(
        sent.filter(
          (message) =>
            message.type === MESSAGE_TYPES.PERMISSION_REQUEST ||
            message.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
        ),
      ).toEqual([]);
    },
  );
  it.each([
    'mcp__ptah__ptah_agent_message_ack',
    'mcp__ptah__ptah_agent_report',
    'mcp__ptah__ptah_agent_message_status',
  ])(
    'allows the lane-own tool %s for an ask-level lane without a prompt (L5)',
    async (toolName) => {
      const { handler, sent } = makeHandler();
      const result = await handler.createCallback(
        asSessionId('11111111-2222-4333-8444-555555555555'),
        () => 'ask-lane',
        undefined,
        () => 'ask',
      )(
        toolName,
        { messageId: 'm1', state: 'read' },
        {
          signal: new AbortController().signal,
          toolUseID: `ask-${toolName}`,
          requestId: `ask-${toolName}`,
        },
      );
      expect(result).toMatchObject({ behavior: 'allow' });
      expect(
        sent.filter(
          (message) =>
            message.type === MESSAGE_TYPES.PERMISSION_REQUEST ||
            message.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
        ),
      ).toEqual([]);
    },
  );
  it('keeps the prompt for other Ptah tools of an ask-level lane, and for the ack outside a lane', async () => {
    const { handler, sent } = makeHandler();
    const abort = new AbortController();
    const lane = handler.createCallback(
      asSessionId('11111111-2222-4333-8444-555555555555'),
      () => 'ask-lane',
      undefined,
      () => 'ask',
    )(
      'mcp__ptah__ptah_agent_message',
      { agentId: 'x', message: 'y' },
      {
        signal: abort.signal,
        toolUseID: 'ask-send',
        requestId: 'ask-send',
      },
    );
    const main = handler.createCallback(
      asSessionId('11111111-2222-4333-8444-555555555555'),
      undefined,
      undefined,
      () => 'ask',
    )(
      'mcp__ptah__ptah_agent_message_ack',
      { messageId: 'm1', state: 'read' },
      {
        signal: abort.signal,
        toolUseID: 'main-ack',
        requestId: 'main-ack',
      },
    );
    await flushMicrotasks();
    const prompts = sent.filter(
      (message) =>
        message.type === MESSAGE_TYPES.PERMISSION_REQUEST ||
        message.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
    );
    expect(prompts.length).toBe(2);
    abort.abort();
    await Promise.allSettled([lane, main]);
  });
  it('keeps the prompt for a plan-level interactive session (no lane resolver)', async () => {
    const { handler, sent } = makeHandler();
    const abort = new AbortController();
    const pending = handler.createCallback(
      asSessionId('11111111-2222-4333-8444-555555555555'),
      undefined,
      undefined,
      () => 'plan',
    )(
      'Write',
      { file_path: '/tmp/chat', content: 'x' },
      {
        signal: abort.signal,
        toolUseID: 'chat-plan-write',
        requestId: 'chat-plan-write',
      },
    );
    await flushMicrotasks();
    expect(
      sent.some((message) => message.type === MESSAGE_TYPES.PERMISSION_REQUEST),
    ).toBe(true);
    abort.abort();
    await pending.catch(() => undefined);
  });
  it.each(['plan', 'ask'] as const)(
    'does not auto-approve Bash for a %s lane under global yolo',
    async (laneLevel) => {
      const { handler } = makeHandler();
      handler.setPermissionLevel('yolo');
      const abort = new AbortController();
      const callback = handler.createCallback(
        asSessionId('11111111-2222-4333-8444-555555555555'),
        undefined,
        undefined,
        () => laneLevel,
      );
      const pending = callback(
        'Bash',
        { command: 'echo test' },
        {
          signal: abort.signal,
          toolUseID: `lane-${laneLevel}`,
          requestId: `lane-${laneLevel}`,
        },
      );
      await flushMicrotasks();
      abort.abort();
      expect(await pending).not.toMatchObject({ behavior: 'allow' });
    },
  );

  it('auto-approves a file edit for an auto-edit lane under global ask', async () => {
    const { handler } = makeHandler();
    handler.setPermissionLevel('ask');
    const callback = handler.createCallback(
      asSessionId('11111111-2222-4333-8444-555555555555'),
      undefined,
      undefined,
      () => 'auto-edit',
    );
    await expect(
      callback(
        'Write',
        { file_path: '/tmp/lane', content: 'x' },
        {
          signal: new AbortController().signal,
          toolUseID: 'lane-edit',
          requestId: 'lane-edit',
        },
      ),
    ).resolves.toMatchObject({ behavior: 'allow' });
  });
});

describe('SdkPermissionHandler - paused tool gate (TASK_2026_2297_920a)', () => {
  const session = asSessionId('11111111-2222-4333-8444-555555555555');
  const opts = (id: string) => ({
    signal: new AbortController().signal,
    toolUseID: id,
    requestId: id,
  });
  const notice = {
    actor: 'ptah-budget-monitor',
    action: 'paused',
    reason: 'context-ceiling',
    nextStep: 'handoff',
  } as never;

  function makePausedHandler(
    disposition: {
      phase: 'running' | 'asked-handoff' | 'paused';
      notice?: never;
    },
    monitor?: unknown,
  ) {
    const made = makeHandler(undefined, undefined, monitor as never);
    const lookup = jest.fn(() => disposition);
    (made.handler as unknown as { toolDisposition: unknown }).toolDisposition =
      { lookup };
    made.handler.setPermissionLevel('yolo');
    return { ...made, lookup };
  }

  it('denies a work tool of a paused session without interrupting and without user or stop wording', async () => {
    const { handler, lookup } = makePausedHandler({ phase: 'paused', notice });
    const result = await handler.createCallback(session)(
      'Bash',
      { command: 'ls' },
      opts('p-1'),
    );
    expect(result).toEqual(
      expect.objectContaining({ behavior: 'deny', interrupt: false }),
    );
    const message = (result as { message: string }).message;
    expect(message).toMatch(/^Ptah /);
    expect(message).not.toMatch(/\buser\b|\bstop/i);
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({ sdkSessionId: session }),
    );
  });

  it('uses a generic Ptah sentence when the paused disposition has no notice', async () => {
    const { handler } = makePausedHandler({ phase: 'paused' });
    const result = await handler.createCallback(session)(
      'Write',
      {},
      opts('p-2'),
    );
    expect((result as { message: string }).message).toMatch(/^Ptah paused/);
  });

  it.each([
    'Read',
    'Grep',
    'mcp__ptah__ptah_session_handoff',
    'mcp__ptah__ptah_session_handoff_ack',
    'mcp__ptah__ptah_agent_report',
  ])('keeps %s allowed while paused', async (tool) => {
    const { handler } = makePausedHandler({ phase: 'paused', notice });
    const result = await handler.createCallback(session)(tool, {}, opts('p-3'));
    expect(result?.behavior).toBe('allow');
  });

  it.each(['TaskStop', 'KillShell', 'TaskCreate', 'TaskUpdate'])(
    'denies the task-changing tool %s while paused with the Ptah reason, without interrupting',
    async (tool) => {
      const { handler } = makePausedHandler({ phase: 'paused' });
      const direct = await handler.budgetToolDenial(
        tool,
        {},
        session,
        undefined,
        undefined,
      );
      expect(direct).toMatch(/^Ptah paused/);
      const result = await handler.createCallback(session)(
        tool,
        {},
        opts('p-stop'),
      );
      expect(result).toEqual(
        expect.objectContaining({ behavior: 'deny', interrupt: false }),
      );
      expect((result as { message: string }).message).toMatch(/^Ptah paused/);
    },
  );

  it.each(['running', 'asked-handoff'] as const)(
    'changes nothing for a %s session',
    async (phase) => {
      const { handler } = makePausedHandler({ phase });
      const result = await handler.createCallback(session)(
        'Bash',
        { command: 'ls' },
        opts('p-4'),
      );
      expect(result?.behavior).toBe('allow');
    },
  );

  it('returns the monitor text for a paused subagent', async () => {
    const checkPausedTool = jest.fn(async () => 'Ptah paused this subagent.');
    const { handler } = makePausedHandler(
      { phase: 'running' },
      { getAgentBudgetState: () => undefined, checkPausedTool },
    );
    const result = await handler.createCallback(session)(
      'Bash',
      {},
      { ...opts('p-5'), agentID: 'agent-1' },
    );
    expect(result).toEqual({
      behavior: 'deny',
      message: 'Ptah paused this subagent.',
      interrupt: false,
    });
    expect(checkPausedTool).toHaveBeenCalledWith(
      session,
      'agent-1',
      'Bash',
      {},
    );
  });

  it('does not consult the monitor for the main thread', async () => {
    const checkPausedTool = jest.fn(async () => 'Ptah paused this subagent.');
    const { handler } = makePausedHandler(
      { phase: 'running' },
      { getAgentBudgetState: () => undefined, checkPausedTool },
    );
    await handler.createCallback(session)('Bash', {}, opts('p-6'));
    expect(checkPausedTool).not.toHaveBeenCalled();
  });
});

describe('SdkPermissionHandler - prompt wait state (background-work signal)', () => {
  const TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const SESSION_UUID = '11111111-2222-4333-8444-555555555555';
  const QUESTION_INPUT = {
    questions: [
      {
        question: 'Which audience?',
        header: 'Audience',
        multiSelect: false,
        options: [
          { label: 'Devs', description: 'developers' },
          { label: 'Ops', description: 'operators' },
        ],
      },
    ],
  };

  afterEach(() => {
    container.clearInstances();
    jest.clearAllMocks();
  });

  it('reports a permission prompt by tab id and by session id, and clears on answer', async () => {
    const { handler, sent } = makeHandler();
    const changes = jest.fn();
    handler.onPromptWaitChange(changes);
    expect(handler.isSessionWaitingOnPrompt(TAB_ID)).toBe(false);

    const pending = handler.createCallback(
      asSessionId(SESSION_UUID),
      undefined,
      asTabId(TAB_ID),
    )(
      'Bash',
      { command: 'ls' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-wait-1',
        requestId: 'tool-wait-1',
      },
    );
    await flushMicrotasks();

    expect(handler.isSessionWaitingOnPrompt(TAB_ID)).toBe(true);
    expect(handler.isSessionWaitingOnPrompt(SESSION_UUID)).toBe(true);
    expect(handler.isSessionWaitingOnPrompt('other')).toBe(false);
    expect(changes).toHaveBeenCalledTimes(1);

    const request = sent.find(
      (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
    )?.payload as unknown as { id: string };
    handler.handleResponse(request.id, {
      id: request.id,
      decision: 'allow',
    });
    await pending;

    expect(handler.isSessionWaitingOnPrompt(TAB_ID)).toBe(false);
    expect(handler.isSessionWaitingOnPrompt(SESSION_UUID)).toBe(false);
    expect(changes).toHaveBeenCalledTimes(2);
  });

  it('clears when the prompt is aborted', async () => {
    const { handler } = makeHandler();
    const ac = new AbortController();
    const pending = handler.createCallback(
      asSessionId(SESSION_UUID),
      undefined,
      asTabId(TAB_ID),
    )(
      'Bash',
      { command: 'ls' },
      { signal: ac.signal, toolUseID: 'tool-wait-2', requestId: 'tool-wait-2' },
    );
    await flushMicrotasks();
    expect(handler.isSessionWaitingOnPrompt(TAB_ID)).toBe(true);
    ac.abort();
    await pending;
    expect(handler.isSessionWaitingOnPrompt(TAB_ID)).toBe(false);
  });

  it('reports an AskUserQuestion wait and clears it on answer', async () => {
    const { handler, sent } = makeHandler();
    const changes = jest.fn();
    handler.onPromptWaitChange(changes);
    const pending = handler.createCallback(
      asSessionId(SESSION_UUID),
      undefined,
      asTabId(TAB_ID),
    )('AskUserQuestion', QUESTION_INPUT, {
      signal: new AbortController().signal,
      toolUseID: 'tool-wait-q',
      requestId: 'tool-wait-q',
    });
    await flushMicrotasks();

    expect(handler.isSessionWaitingOnPrompt(TAB_ID)).toBe(true);
    expect(changes).toHaveBeenCalled();

    const request = sent.find(
      (m) => m.type === MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST,
    )?.payload as unknown as { id: string };
    handler.handleQuestionResponse({
      id: request.id,
      answers: { 'Which audience?': 'Devs' },
    });
    await pending;
    expect(handler.isSessionWaitingOnPrompt(TAB_ID)).toBe(false);
  });

  it('keeps a session waiting while a second prompt is open, and survives a throwing listener', async () => {
    const { handler } = makeHandler();
    handler.onPromptWaitChange(() => {
      throw new Error('listener failed');
    });
    const acA = new AbortController();
    const acB = new AbortController();
    const callback = handler.createCallback(
      asSessionId(SESSION_UUID),
      undefined,
      asTabId(TAB_ID),
    );
    const a = callback(
      'Bash',
      { command: 'a' },
      { signal: acA.signal, toolUseID: 'tool-a', requestId: 'tool-a' },
    );
    const b = callback(
      'Bash',
      { command: 'b' },
      { signal: acB.signal, toolUseID: 'tool-b', requestId: 'tool-b' },
    );
    await flushMicrotasks();
    acA.abort();
    await a;
    expect(handler.isSessionWaitingOnPrompt(TAB_ID)).toBe(true);
    acB.abort();
    await b;
    expect(handler.isSessionWaitingOnPrompt(TAB_ID)).toBe(false);
  });

  it('does not count a CLI lane prompt as a wait of the parent session', async () => {
    const { handler } = makeHandler();
    const ac = new AbortController();
    const pending = handler.createCallback(
      asSessionId(SESSION_UUID),
      () => 'lane-agent-1',
      asTabId(TAB_ID),
    )(
      'Bash',
      { command: 'ls' },
      { signal: ac.signal, toolUseID: 'tool-lane', requestId: 'tool-lane' },
    );
    await flushMicrotasks();
    expect(handler.getPendingPermissionCount(SESSION_UUID)).toBe(1);
    expect(handler.isSessionWaitingOnPrompt(SESSION_UUID)).toBe(false);
    expect(handler.isSessionWaitingOnPrompt(TAB_ID)).toBe(false);
    ac.abort();
    await pending;
  });
});

/**
 * The real chain the code indexer waits on: turn registry -> foreground source
 * -> governor, with the real permission handler as the prompt source. A turn
 * parked on a prompt must not hold background work, and answering must hold it
 * again.
 */
describe('SdkPermissionHandler - governor integration (approval wait)', () => {
  const TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const SESSION_UUID = '11111111-2222-4333-8444-555555555555';

  afterEach(() => {
    container.clearInstances();
    jest.clearAllMocks();
  });

  it('keeps the governor clear while a turn waits on a prompt and busy again once answered', async () => {
    const { handler, logger, sent } = makeHandler();
    const turns = new SessionTurnStateRegistry();
    const governor = new BackgroundWorkGovernor(logger as never);
    // The provider throws once, as in Electron where the handler cannot be
    // built yet when the governor subscribes.
    let ready = false;
    governor.addForegroundSource(
      new TurnStateForegroundSource(
        turns,
        logger as never,
        undefined,
        undefined,
        () => {
          if (!ready) throw new Error('webview manager not registered yet');
          return handler;
        },
      ),
    );
    expect(governor.isClear()).toBe(true);

    ready = true;
    turns.markGenerating(TAB_ID);
    expect(governor.state).toBe('foreground-busy');

    const pending = handler.createCallback(
      asSessionId(SESSION_UUID),
      undefined,
      asTabId(TAB_ID),
    )(
      'Bash',
      { command: 'ls' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-gov',
        requestId: 'tool-gov',
      },
    );
    await flushMicrotasks();
    expect(governor.state).toBe('clear');
    await expect(governor.whenClear({ lane: 'test' })).resolves.toBe('clear');

    const request = sent.find(
      (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
    )?.payload as unknown as { id: string };
    handler.handleResponse(request.id, { id: request.id, decision: 'allow' });
    await pending;
    expect(governor.state).toBe('foreground-busy');

    turns.forceIdle(TAB_ID);
    expect(governor.state).toBe('clear');
    governor.dispose();
  });
});

describe('SdkPermissionHandler - askPiPlan', () => {
  const SESSION_ID = '11111111-2222-4333-8444-555555555555';
  const TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  afterEach(() => {
    container.clearInstances();
    jest.clearAllMocks();
  });

  function makePlanHandler(options?: {
    deliver?: (message: SentMessage) => boolean | Promise<boolean>;
    notifyAll?: jest.Mock;
  }) {
    const logger = createMockLogger();
    const sent: SentMessage[] = [];
    const webviewManager = {
      sendMessage: jest.fn(
        async (
          viewType: string,
          type: string,
          payload: Record<string, unknown>,
        ) => {
          sent.push({ viewType, type, payload });
          return options?.deliver
            ? options.deliver({ viewType, type, payload })
            : true;
        },
      ),
    };
    const subagentRegistry = {
      getToolCallIdByAgentId: jest.fn().mockReturnValue(null),
      getToolCallIdByName: jest.fn().mockReturnValue(null),
      get: jest.fn().mockReturnValue(undefined),
    };
    const planApprovals = options?.notifyAll
      ? ({ notifyAll: options.notifyAll } as unknown as ConstructorParameters<
          typeof SdkPermissionHandler
        >[10])
      : undefined;
    const handler = new SdkPermissionHandler(
      asLogger(logger),
      subagentRegistry as unknown as ConstructorParameters<
        typeof SdkPermissionHandler
      >[1],
      webviewManager as unknown as ConstructorParameters<
        typeof SdkPermissionHandler
      >[2],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      planApprovals,
    );
    return { handler, sent, logger };
  }

  it('routes ExitPlanMode to the Pi tab, notifies planApprovals on approval, and does not broadcast global PLAN_MODE_CHANGED', async () => {
    const notifyAll = jest.fn();
    const { handler, sent } = makePlanHandler({ notifyAll });
    const session = asSessionId(SESSION_ID);
    const tab = asTabId(TAB_ID);
    if (!session || !tab) throw new Error('Invalid fixture');

    const pending = handler.askPiPlan(
      { plan: '# Plan\n- Ship feature' },
      'pi-plan-1',
      session,
      new AbortController().signal,
      tab,
    );
    await flushMicrotasks();

    const request = sent.find(
      (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
    )?.payload;
    expect(request).toMatchObject({
      toolName: 'ExitPlanMode',
      toolUseId: 'pi-plan-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      canAlwaysAllow: false,
      timeoutAt: 0,
      toolInput: { plan: '# Plan\n- Ship feature' },
    });

    const requestId = String(request?.['id']);
    handler.handleResponse(requestId, { id: requestId, decision: 'allow' });

    await expect(pending).resolves.toMatchObject({
      behavior: 'allow',
      updatedInput: { plan: '# Plan\n- Ship feature' },
    });
    expect(notifyAll).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      plan: '# Plan\n- Ship feature',
    });
    expect(sent.some((m) => m.type === MESSAGE_TYPES.PLAN_MODE_CHANGED)).toBe(
      false,
    );
  });

  it('returns the user rejection reason without notifying planApprovals', async () => {
    const notifyAll = jest.fn();
    const { handler, sent } = makePlanHandler({ notifyAll });
    const session = asSessionId(SESSION_ID);
    const tab = asTabId(TAB_ID);
    if (!session || !tab) throw new Error('Invalid fixture');

    const pending = handler.askPiPlan(
      { plan: '# Plan' },
      'pi-plan-deny',
      session,
      new AbortController().signal,
      tab,
    );
    await flushMicrotasks();

    const requestId = String(
      sent.find((m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST)?.payload[
        'id'
      ],
    );
    handler.handleResponse(requestId, {
      id: requestId,
      decision: 'deny_with_message',
      reason: 'Add rollback steps first',
    });

    await expect(pending).resolves.toMatchObject({
      behavior: 'deny',
      message: expect.stringContaining('Add rollback steps first'),
    });
    expect(notifyAll).not.toHaveBeenCalled();
  });

  it('cancels cleanly on abort without disturbing other sessions pending prompts', async () => {
    const notifyAll = jest.fn();
    const { handler, sent } = makePlanHandler({ notifyAll });
    const session = asSessionId(SESSION_ID);
    const tab = asTabId(TAB_ID);
    const otherSession = asSessionId('22222222-3333-4444-8555-666666666666');
    const otherTab = asTabId('bbbbbbbb-cccc-4ddd-8eee-ffffffffffff');
    if (!session || !tab || !otherSession || !otherTab)
      throw new Error('Invalid fixture');

    const otherPending = handler.createCallback(
      otherSession,
      undefined,
      otherTab,
    )(
      'Bash',
      { command: 'ls' },
      {
        signal: new AbortController().signal,
        toolUseID: 'other-tool',
        requestId: 'other-tool',
      },
    );
    const ac = new AbortController();
    const planPending = handler.askPiPlan(
      { plan: '# Plan' },
      'pi-plan-abort',
      session,
      ac.signal,
      tab,
    );
    await flushMicrotasks();

    ac.abort();
    await expect(planPending).resolves.toMatchObject({
      behavior: 'deny',
    });
    expect(notifyAll).not.toHaveBeenCalled();
    expect(handler.getPendingPermissionCount(otherSession)).toBe(1);

    handler.cleanupPendingPermissions(otherSession);
    await otherPending;
    expect(
      sent.some(
        (m) =>
          m.type === MESSAGE_TYPES.PERMISSION_REQUEST &&
          m.payload['toolUseId'] === 'pi-plan-abort',
      ),
    ).toBe(true);
  });

  it('denies cleanly when delivery to the webview fails or tabId is invalid', async () => {
    const notifyAll = jest.fn();
    const { handler, sent } = makePlanHandler({
      deliver: () => false,
      notifyAll,
    });
    const session = asSessionId(SESSION_ID);
    const tab = asTabId(TAB_ID);
    if (!session || !tab) throw new Error('Invalid fixture');

    const badTabResult = await handler.askPiPlan(
      { plan: '# Plan' },
      'pi-plan-bad-tab',
      session,
      new AbortController().signal,
      'not-a-uuid' as never,
    );
    expect(badTabResult).toMatchObject({
      behavior: 'deny',
      message: 'No active chat tab for this plan approval.',
    });
    expect(sent).toHaveLength(0);

    const deliveryResult = await handler.askPiPlan(
      { plan: '# Plan' },
      'pi-plan-undelivered',
      session,
      new AbortController().signal,
      tab,
    );
    expect(deliveryResult).toMatchObject({ behavior: 'deny' });
    expect(notifyAll).not.toHaveBeenCalled();
  });

  it('sets canAlwaysAllow false for ptah_desktop_* tools, never stores a reusable rule, and keeps raw input only in the execution result', async () => {
    const sentinel = 'SENTINEL-hunter2-xyz';
    const sessionId = asSessionId('11111111-2222-4333-8444-555555555555');
    const tabId = asTabId('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
    if (!sessionId || !tabId) throw new Error('Invalid fixture');
    const { handler, sent, logger } = makeHandler();
    const callback = handler.createCallback(
      sessionId,
      undefined,
      tabId,
      () => 'ask',
    );

    const ac1 = new AbortController();
    const firstPromise = callback(
      'mcp__ptah__ptah_desktop_type_text',
      { text: sentinel },
      { signal: ac1.signal, toolUseID: 'tu-d1', requestId: 'req-d1' },
    );
    await flushMicrotasks();

    const firstReq = sent.find(
      (m) =>
        m.type === MESSAGE_TYPES.PERMISSION_REQUEST &&
        m.payload['toolUseId'] === 'tu-d1',
    );
    expect(firstReq?.payload).toMatchObject({
      canAlwaysAllow: false,
      toolInput: { text: '[redacted]' },
    });
    expect(
      JSON.stringify(
        (
          handler as unknown as {
            pendingRequestContext: Map<string, unknown>;
          }
        ).pendingRequestContext.get(String(firstReq?.payload['id'])),
      ),
    ).not.toContain(sentinel);

    handler.handleResponse(String(firstReq?.payload['id']), {
      id: String(firstReq?.payload['id']),
      decision: 'always_allow',
    });
    await expect(firstPromise).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { text: sentinel },
    });
    expect(handler.getPermissionRules()).toHaveLength(0);

    // Distinct call must still prompt (not auto-allowed by the prior always_allow).
    const ac2 = new AbortController();
    const secondPromise = callback(
      'mcp__ptah__ptah_desktop_type_text',
      { text: 'SECOND-SECRET' },
      { signal: ac2.signal, toolUseID: 'tu-d2', requestId: 'req-d2' },
    );
    await flushMicrotasks();
    const secondReq = sent.find(
      (m) =>
        m.type === MESSAGE_TYPES.PERMISSION_REQUEST &&
        m.payload['toolUseId'] === 'tu-d2',
    );
    expect(secondReq?.payload).toMatchObject({ canAlwaysAllow: false });
    ac2.abort();
    await secondPromise;

    // Non-secret desktop tool (ptah_desktop_click) also forbids always-allow.
    const ac3 = new AbortController();
    const clickPromise = callback(
      'ptah_desktop_click',
      { button: 'left', clickCount: 1 },
      { signal: ac3.signal, toolUseID: 'tu-d3', requestId: 'req-d3' },
    );
    await flushMicrotasks();
    const clickReq = sent.find(
      (m) =>
        m.type === MESSAGE_TYPES.PERMISSION_REQUEST &&
        m.payload['toolUseId'] === 'tu-d3',
    );
    expect(clickReq?.payload).toMatchObject({ canAlwaysAllow: false });
    ac3.abort();
    await clickPromise;

    expect(
      JSON.stringify([
        logger.debug.mock.calls,
        logger.info.mock.calls,
        logger.warn.mock.calls,
        logger.error.mock.calls,
      ]),
    ).not.toContain(sentinel);
  });

  it('N7: masks scalar and array inputs for desktop secret tools in the emitted permission payload', async () => {
    const sentinel = 'SECRET42';
    const sessionId = asSessionId('11111111-1111-4111-8111-111111111111');
    const tabId = asTabId('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
    if (!sessionId || !tabId) throw new Error('Invalid fixture');
    const { handler, sent } = makeHandler();
    const callback = handler.createCallback(
      sessionId,
      undefined,
      tabId,
      () => 'ask',
    );

    const acScalar = new AbortController();
    const pScalar = callback(
      'ptah_desktop_type_text',
      sentinel as unknown as Record<string, unknown>,
      {
        signal: acScalar.signal,
        toolUseID: 'tu-scalar',
        requestId: 'req-scalar',
      },
    );
    await flushMicrotasks();
    const scalarReq = sent.find(
      (m) =>
        m.type === MESSAGE_TYPES.PERMISSION_REQUEST &&
        m.payload['toolUseId'] === 'tu-scalar',
    );
    expect(scalarReq?.payload).toMatchObject({
      toolInput: { text: '[redacted]' },
      canAlwaysAllow: false,
    });
    expect(JSON.stringify(scalarReq?.payload)).not.toContain(sentinel);
    acScalar.abort();
    await pScalar;

    const acArray = new AbortController();
    const pArray = callback(
      'ptah_desktop_press_keys',
      [sentinel] as unknown as Record<string, unknown>,
      { signal: acArray.signal, toolUseID: 'tu-array', requestId: 'req-array' },
    );
    await flushMicrotasks();
    const arrayReq = sent.find(
      (m) =>
        m.type === MESSAGE_TYPES.PERMISSION_REQUEST &&
        m.payload['toolUseId'] === 'tu-array',
    );
    expect(arrayReq?.payload).toMatchObject({
      toolInput: { keys: '[redacted]' },
      canAlwaysAllow: false,
    });
    expect(JSON.stringify(arrayReq?.payload)).not.toContain(sentinel);
    acArray.abort();
    await pArray;
  });
});
