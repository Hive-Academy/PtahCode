/**
 * SdkPermissionHandler — attended bot run prompts (G25-1, R11).
 *
 * - The bot run policy gate stays first: a gate deny or allow never prompts.
 * - An attended run turns a tool approval and `AskUserQuestion` into a normal
 *   prompt in its tab; `ExitPlanMode` stays denied.
 * - Attendance is read live at prompt time; an unattended run denies.
 * - A bot prompt stores no "Always Allow" rule and accepts host answers only.
 * - Ordinary sessions keep their prompts unchanged.
 */
import 'reflect-metadata';
import { container } from 'tsyringe';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import {
  MESSAGE_TYPES,
  type BotRunPolicySnapshot,
  type PermissionLevel,
} from '@ptah-extension/shared';
import { SdkPermissionHandler } from './sdk-permission-handler';
import type { CallerCapProvider } from './permission/caller-cap.provider';
import { classifyToolAtLevel } from './permission/classify-tool-at-level';
import { createBotRunPolicyGate } from './permission/bot-run-policy-gate';
import { BOT_HOST_DENIED_TOOLS } from './permission/bot-host-denied-tools';
import { createGatewayApprovalGate } from './permission/gateway-approval-gate';
import {
  AUTO_EDIT_TOOLS,
  DANGEROUS_TOOLS,
  NETWORK_TOOLS,
  SAFE_TOOLS,
  SUBAGENT_TOOLS,
} from './permission/permission-tool-classifier';
import type {
  BotRunPolicyLookup,
  BotRunPolicyProvider,
} from './permission/bot-run-policy.provider';
import type {
  BotRunAttendanceLookup,
  BotRunAttendancePort,
} from './permission/bot-run-attendance.port';
import type {
  CanUseTool,
  HookInput,
  PermissionResult,
} from './types/sdk-types/claude-sdk.types';

const BOT_TAB = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const ORDINARY_TAB = '11111111-2222-4333-8444-555555555555';

type SessionIdParam = Parameters<SdkPermissionHandler['createCallback']>[0];
type TabIdParam = Parameters<SdkPermissionHandler['createCallback']>[2];
type CallbackOptions = Parameters<CanUseTool>[2];
type Ctor = ConstructorParameters<typeof SdkPermissionHandler>;

const QUESTION_INPUT = {
  questions: [
    {
      question: 'Which file?',
      header: 'File',
      multiSelect: false,
      options: [
        { label: 'a.ts', description: 'first' },
        { label: 'b.ts', description: 'second' },
      ],
    },
  ],
};

function makePolicy(
  overrides: Partial<BotRunPolicySnapshot> = {},
): BotRunPolicySnapshot {
  return {
    mode: 'ask',
    initialLevel: 'ask',
    allow: [],
    deny: [],
    hostDeny: [...BOT_HOST_DENIED_TOOLS],
    ...overrides,
  };
}

function makeHarness(
  options: {
    policy?: () => BotRunPolicySnapshot;
    attended?: (lookup: BotRunAttendanceLookup) => boolean;
    omitAttendance?: boolean;
    callerCapProvider?: CallerCapProvider;
  } = {},
) {
  const logger: MockLogger = createMockLogger();
  const sent: { type: string; payload: Record<string, unknown> }[] = [];
  const webviewManager = {
    sendMessage: jest.fn(
      async (
        _viewType: string,
        type: string,
        payload: Record<string, unknown>,
      ) => {
        sent.push({ type, payload });
        return true;
      },
    ),
  };
  const subagentRegistry = {
    getToolCallIdByAgentId: jest.fn().mockReturnValue(null),
    get: jest.fn().mockReturnValue(undefined),
  };
  const provider: BotRunPolicyProvider = {
    lookup: (ids): BotRunPolicyLookup =>
      ids.routingId === BOT_TAB || ids.sessionId === BOT_TAB
        ? {
            kind: 'active',
            botId: 'bot-1',
            runId: 'run-1',
            policy: options.policy?.() ?? makePolicy(),
          }
        : { kind: 'none' },
  };
  const isAttended = jest.fn(options.attended ?? (() => true));
  const attendance: BotRunAttendancePort | undefined = options.omitAttendance
    ? undefined
    : { isAttended };

  const handler = new SdkPermissionHandler(
    logger as unknown as Logger,
    subagentRegistry as unknown as Ctor[1],
    webviewManager as unknown as Ctor[2],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    provider,
    attendance,
    options.callerCapProvider,
  );

  const callbackFor = (
    tabId: string,
    opts: {
      levelResolver?: () => PermissionLevel;
      isBotSession?: boolean;
    } = {},
  ): CanUseTool =>
    handler.createCallback(
      tabId as SessionIdParam,
      undefined,
      tabId as TabIdParam,
      opts.levelResolver,
      tabId,
      undefined,
      undefined,
      opts.isBotSession,
    );

  const permissionRequests = () =>
    sent.filter((m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST);
  const questionRequests = () =>
    sent.filter((m) => m.type === MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST);

  return {
    handler,
    provider,
    isAttended,
    callbackFor,
    permissionRequests,
    questionRequests,
  };
}

function invoke(
  callback: CanUseTool,
  toolName: string,
  input: Record<string, unknown> = {},
  toolUseID = `tool-${toolName}`,
): Promise<PermissionResult> {
  return callback(toolName, input, {
    signal: new AbortController().signal,
    toolUseID,
  } as unknown as CallbackOptions) as Promise<PermissionResult>;
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 50 && !check(); i++) {
    await flushMicrotasks();
  }
  if (!check()) throw new Error('condition not reached');
}

describe('SdkPermissionHandler — attended bot run prompts', () => {
  const handlers: SdkPermissionHandler[] = [];
  const track = <T extends { handler: SdkPermissionHandler }>(h: T): T => {
    handlers.push(h.handler);
    return h;
  };

  afterEach(() => {
    for (const handler of handlers.splice(0)) {
      handler.dispose();
    }
    container.clearInstances();
  });

  it.each([
    ['Bash', 'yolo'],
    ['Edit', 'auto-edit'],
    ['TaskStop', 'yolo'],
  ] as const)('requires a host prompt for %s under %s', async (tool, level) => {
    const h = track(
      makeHarness({
        policy: () =>
          makePolicy({
            mode: 'auto',
            initialLevel: 'yolo',
            allow: [tool],
            callerCap: {
              callerSessionId: BOT_TAB,
              level: 'ask',
              deny: [],
              attended: true,
            },
          }),
        callerCapProvider: { current: () => ({ level: 'yolo', deny: [] }) },
      }),
    );
    const pending = invoke(
      h.callbackFor(BOT_TAB, { levelResolver: () => level }),
      tool,
    );
    await waitFor(() => h.permissionRequests().length === 1);
    const id = h.permissionRequests()[0].payload['id'] as string;
    expect(h.handler.isHostOnlyPrompt(id)).toBe(true);
    h.handler.handleResponse(id, { id, decision: 'deny' }, 'host');
    await expect(pending).resolves.toMatchObject({ behavior: 'deny' });
  });

  it.each<[PermissionLevel, string]>([
    ['ask', 'Read'],
    ['ask', 'Edit'],
    ['auto-edit', 'Edit'],
    ['auto-edit', 'Bash'],
    ['yolo', 'Bash'],
  ])('matches the handler shortcut at %s for %s', async (level, tool) => {
    const h = track(makeHarness());
    const pending = invoke(
      h.callbackFor(BOT_TAB, { levelResolver: () => level }),
      tool,
    );
    if (classifyToolAtLevel(level, tool) === 'ask') {
      await waitFor(() => h.permissionRequests().length === 1);
      const id = h.permissionRequests()[0].payload['id'] as string;
      h.handler.handleResponse(id, { id, decision: 'deny' }, 'host');
      await expect(pending).resolves.toMatchObject({ behavior: 'deny' });
    } else {
      await flushMicrotasks();
      expect(h.permissionRequests()).toHaveLength(0);
      await expect(pending).resolves.toMatchObject({ behavior: 'allow' });
    }
  });

  it('keeps the question flow and exit denial under a caller ask', async () => {
    const h = track(
      makeHarness({
        policy: () =>
          makePolicy({
            callerCap: {
              callerSessionId: BOT_TAB,
              level: 'ask',
              deny: [],
              attended: true,
            },
          }),
        callerCapProvider: { current: () => ({ level: 'ask', deny: [] }) },
      }),
    );
    const callback = h.callbackFor(BOT_TAB);
    const pending = invoke(callback, 'AskUserQuestion', QUESTION_INPUT);
    await waitFor(() => h.questionRequests().length === 1);
    const id = h.questionRequests()[0].payload['id'] as string;
    h.handler.handleQuestionResponse(
      { id, answers: { 'Which file?': 'b.ts' } },
      'host',
    );
    await expect(pending).resolves.toMatchObject({ behavior: 'allow' });
    await expect(invoke(callback, 'ExitPlanMode')).resolves.toMatchObject({
      behavior: 'deny',
    });
    expect(h.permissionRequests()).toHaveLength(0);
  });

  it('keeps the outer ask when the live level rises before the handler rechecks', async () => {
    const h = track(
      makeHarness({
        policy: () =>
          makePolicy({
            allow: ['Bash'],
            callerCap: {
              callerSessionId: BOT_TAB,
              level: 'yolo',
              deny: [],
              attended: true,
            },
          }),
        callerCapProvider: { current: () => ({ level: 'yolo', deny: [] }) },
      }),
    );
    const gate = createBotRunPolicyGate({
      provider: h.provider,
      getIds: () => ({ routingId: BOT_TAB }),
      callerCapProvider: { current: () => ({ level: 'ask', deny: [] }) },
      next: jest.fn().mockResolvedValue({ behavior: 'allow' }),
      prompt: h.callbackFor(BOT_TAB),
    });
    const pending = invoke(gate.canUseTool, 'Bash');
    await waitFor(() => h.permissionRequests().length === 1);
    const id = h.permissionRequests()[0].payload['id'] as string;
    h.handler.handleResponse(id, { id, decision: 'allow' }, 'host');
    await expect(pending).resolves.toMatchObject({ behavior: 'allow' });
  });

  it('honors a caller ask and host denial after the gateway cached an allow', async () => {
    const tool = 'mcp__ptah__calendar__add_event';
    let level: PermissionLevel = 'yolo';
    const callerCapProvider: CallerCapProvider = {
      current: () => ({ level, deny: [] }),
    };
    const h = track(
      makeHarness({
        policy: () =>
          makePolicy({
            delegated: true,
            mode: 'auto',
            initialLevel: 'yolo',
            allow: [tool],
            callerCap: {
              callerSessionId: ORDINARY_TAB,
              level: 'yolo',
              deny: [],
              attended: true,
            },
          }),
        callerCapProvider,
      }),
    );
    const prompt = h.callbackFor(BOT_TAB, {
      isBotSession: true,
      levelResolver: () => 'yolo',
    });
    const isGatewayTool = jest.fn((name: string) => name === tool);
    const gateway = createGatewayApprovalGate(prompt, { isGatewayTool });
    const gate = createBotRunPolicyGate({
      provider: h.provider,
      callerCapProvider,
      getIds: () => ({ routingId: BOT_TAB }),
      isAttended: h.isAttended,
      next: gateway.canUseTool,
      prompt,
    });
    const result = await gateway.hookMatcher.hooks[0](
      {
        hook_event_name: 'PreToolUse',
        session_id: BOT_TAB,
        tool_name: tool,
        tool_input: {},
        tool_use_id: 'tu',
      } as unknown as HookInput,
      'tu',
      { signal: new AbortController().signal },
    );
    expect(isGatewayTool).toHaveBeenCalledWith(tool);
    expect(result).toEqual({});
    expect(h.permissionRequests()).toHaveLength(0);

    level = 'ask';
    const pending = invoke(gate.canUseTool, tool, {}, 'tu');
    await waitFor(() => h.permissionRequests().length === 1);
    const id = h.permissionRequests()[0].payload['id'] as string;
    expect(h.handler.isHostOnlyPrompt(id)).toBe(true);
    h.handler.handleResponse(id, { id, decision: 'deny' }, 'host');
    await expect(pending).resolves.toMatchObject({ behavior: 'deny' });
  });

  it('prompts an attended run after the gate decided "ask" and applies a host answer', async () => {
    const h = track(makeHarness());
    const cb = h.callbackFor(BOT_TAB);

    const pending = invoke(cb, 'Bash', { command: 'ls' });
    await waitFor(() => h.permissionRequests().length === 1);
    const request = h.permissionRequests()[0].payload;
    expect(request['tabId']).toBe(BOT_TAB);
    expect(request['canAlwaysAllow']).toBe(false);
    expect(h.isAttended).toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'run-1', routingId: BOT_TAB }),
    );

    expect(
      h.handler.handleResponse(
        request['id'] as string,
        { id: request['id'] as string, decision: 'allow' },
        'host',
      ),
    ).toBe(true);
    await expect(pending).resolves.toMatchObject({ behavior: 'allow' });
  });

  it('keeps a gate deny a deny without a prompt or an attendance read', async () => {
    const h = track(
      makeHarness({ policy: () => makePolicy({ deny: ['Bash'] }) }),
    );
    const result = await invoke(h.callbackFor(BOT_TAB), 'Bash', {
      command: 'ls',
    });
    expect(result).toMatchObject({ behavior: 'deny' });
    expect(h.permissionRequests()).toHaveLength(0);
    expect(h.isAttended).not.toHaveBeenCalled();
  });

  it('keeps a gate allow an allow without a prompt', async () => {
    const h = track(
      makeHarness({ policy: () => makePolicy({ allow: ['Bash'] }) }),
    );
    const result = await invoke(h.callbackFor(BOT_TAB), 'Bash', {
      command: 'ls',
    });
    expect(result).toMatchObject({ behavior: 'allow' });
    expect(h.permissionRequests()).toHaveLength(0);
  });

  it('asks an AskUserQuestion of an attended run and applies a host answer', async () => {
    const h = track(makeHarness());
    const pending = invoke(
      h.callbackFor(BOT_TAB),
      'AskUserQuestion',
      QUESTION_INPUT,
    );
    await waitFor(() => h.questionRequests().length === 1);
    const id = h.questionRequests()[0].payload['id'] as string;
    expect(h.questionRequests()[0].payload['tabId']).toBe(BOT_TAB);

    expect(
      h.handler.handleQuestionResponse(
        { id, answers: { 'Which file?': 'b.ts' } },
        'host',
      ),
    ).toBe(true);
    await expect(pending).resolves.toMatchObject({
      behavior: 'allow',
      updatedInput: { answers: { 'Which file?': 'b.ts' } },
    });
  });

  it('denies ExitPlanMode in an attended run without a prompt', async () => {
    const h = track(makeHarness());
    const result = await invoke(h.callbackFor(BOT_TAB), 'ExitPlanMode', {
      plan: 'do it',
    });
    expect(result).toMatchObject({ behavior: 'deny' });
    expect(h.permissionRequests()).toHaveLength(0);
  });

  it('treats "always allow" as a one-time allow and stores no rule', async () => {
    const h = track(makeHarness());
    const cb = h.callbackFor(BOT_TAB);

    const first = invoke(cb, 'Bash', { command: 'ls' }, 'tu-1');
    await waitFor(() => h.permissionRequests().length === 1);
    const id = h.permissionRequests()[0].payload['id'] as string;
    expect(
      h.handler.handleResponse(id, { id, decision: 'always_allow' }, 'host'),
    ).toBe(true);
    await expect(first).resolves.toMatchObject({ behavior: 'allow' });

    // The next call prompts again: no rule was stored.
    const second = invoke(cb, 'Bash', { command: 'ls' }, 'tu-2');
    await waitFor(() => h.permissionRequests().length === 2);
    const secondId = h.permissionRequests()[1].payload['id'] as string;
    h.handler.handleResponse(
      secondId,
      { id: secondId, decision: 'deny' },
      'host',
    );
    await expect(second).resolves.toMatchObject({ behavior: 'deny' });
  });

  it('denies an unattended run without a prompt', async () => {
    const h = track(makeHarness({ attended: () => false }));
    const cb = h.callbackFor(BOT_TAB);
    await expect(invoke(cb, 'Bash', { command: 'ls' })).resolves.toMatchObject({
      behavior: 'deny',
    });
    await expect(
      invoke(cb, 'AskUserQuestion', QUESTION_INPUT),
    ).resolves.toMatchObject({ behavior: 'deny' });
    expect(h.permissionRequests()).toHaveLength(0);
    expect(h.questionRequests()).toHaveLength(0);
  });

  it.each<[string, Partial<BotRunPolicySnapshot>, PermissionLevel]>([
    ['direct bot at ask', {}, 'ask'],
    [
      'delegated bot at ask',
      {
        delegated: true,
        callerCap: {
          callerSessionId: BOT_TAB,
          level: 'yolo',
          deny: [],
          attended: true,
        },
      },
      'ask',
    ],
    [
      'delegated full-auto bot under a caller at ask',
      {
        mode: 'auto',
        initialLevel: 'yolo',
        delegated: true,
        callerCap: {
          callerSessionId: BOT_TAB,
          level: 'ask',
          deny: [],
          attended: true,
        },
      },
      'yolo',
    ],
  ])(
    'denies at once, with the reason, when nobody can answer for a %s',
    async (_label, overrides, level) => {
      const h = track(
        makeHarness({
          policy: () => makePolicy(overrides),
          attended: () => false,
          callerCapProvider: { current: () => ({ level: 'yolo', deny: [] }) },
        }),
      );
      const prompt = jest
        .spyOn(
          h.handler as unknown as {
            requestUserPermission: () => Promise<PermissionResult>;
          },
          'requestUserPermission',
        )
        .mockReturnValue(new Promise<PermissionResult>(() => undefined));

      let result: PermissionResult | undefined;
      void invoke(
        h.callbackFor(BOT_TAB, { levelResolver: () => level }),
        'Bash',
        {
          command: 'ls',
        },
      ).then((value) => {
        result = value;
      });
      // Microtasks only: a prompt or a timer would leave the result unset.
      for (let i = 0; i < 5; i++) await flushMicrotasks();

      expect(result).toMatchObject({ behavior: 'deny', interrupt: false });
      const message = result?.behavior === 'deny' ? result.message : '';
      expect(message).toContain('Bash');
      expect(message).toContain(
        'this bot run has no interactive surface and cannot ask for approval',
      );
      expect(h.isAttended).toHaveBeenCalledTimes(1);
      expect(prompt).not.toHaveBeenCalled();
      expect(h.permissionRequests()).toHaveLength(0);
    },
  );

  // The hook must deny exactly the calls that the handler cannot allow alone.
  it.each(['yolo', 'ask'] as const)(
    'the hook and the handler agree on every tool of an unattended delegated run under a caller at %s',
    async (level) => {
      const callerCapProvider: CallerCapProvider = {
        current: () => ({ level: 'yolo', deny: [] }),
      };
      const h = track(
        makeHarness({
          policy: () =>
            makePolicy({
              allow: ['Write', 'mcp__other__allowed', 'AskUserQuestion'],
              delegated: true,
              callerCap: {
                callerSessionId: BOT_TAB,
                level,
                deny: [],
                attended: true,
              },
            }),
          attended: () => false,
          callerCapProvider,
        }),
      );
      const gate = createBotRunPolicyGate({
        provider: h.provider,
        callerCapProvider,
        getIds: () => ({ routingId: BOT_TAB }),
        isAttended: h.isAttended,
      });
      const callback = h.callbackFor(BOT_TAB, { isBotSession: true });
      const hookDecisions: Record<string, unknown> = {};
      const handlerDecisions: Record<string, unknown> = {};
      for (const toolName of new Set([
        ...SAFE_TOOLS,
        ...DANGEROUS_TOOLS,
        ...NETWORK_TOOLS,
        ...SUBAGENT_TOOLS,
        ...AUTO_EDIT_TOOLS,
        'AskUserQuestion',
        'ExitPlanMode',
        'UnknownTool',
        'mcp__other__tool',
        'mcp__other__allowed',
        'mcp__ptah__ptah_cron_create',
      ])) {
        const output = await gate.hookMatcher.hooks[0](
          {
            hook_event_name: 'PreToolUse',
            session_id: BOT_TAB,
            tool_name: toolName,
            tool_input: {},
            tool_use_id: 'tu',
          } as unknown as HookInput,
          'tu',
          { signal: new AbortController().signal },
        );
        hookDecisions[toolName] = (
          output as { hookSpecificOutput: { permissionDecision: string } }
        ).hookSpecificOutput.permissionDecision;
        const { behavior } = await invoke(callback, toolName);
        handlerDecisions[toolName] = behavior === 'allow' ? 'ask' : 'deny';
      }

      expect(hookDecisions).toEqual(handlerDecisions);
      expect(hookDecisions).toMatchObject({ Read: 'ask', Bash: 'deny' });
      expect(h.permissionRequests()).toHaveLength(0);
    },
  );

  it('denies when the host binds no attendance port', async () => {
    const h = track(makeHarness({ omitAttendance: true }));
    await expect(
      invoke(h.callbackFor(BOT_TAB), 'Bash', { command: 'ls' }),
    ).resolves.toMatchObject({ behavior: 'deny' });
    expect(h.permissionRequests()).toHaveLength(0);
  });

  it('denies when the attendance read throws', async () => {
    const h = track(
      makeHarness({
        attended: () => {
          throw new Error('attendance store gone');
        },
      }),
    );
    await expect(
      invoke(h.callbackFor(BOT_TAB), 'Bash', { command: 'ls' }),
    ).resolves.toMatchObject({ behavior: 'deny' });
    expect(h.permissionRequests()).toHaveLength(0);
  });

  it('reads attendance live: a tab closed before the prompt denies', async () => {
    let attended = true;
    const h = track(makeHarness({ attended: () => attended }));
    const cb = h.callbackFor(BOT_TAB);

    const first = invoke(cb, 'Bash', { command: 'ls' }, 'tu-1');
    await waitFor(() => h.permissionRequests().length === 1);
    const id = h.permissionRequests()[0].payload['id'] as string;
    h.handler.handleResponse(id, { id, decision: 'allow' }, 'host');
    await expect(first).resolves.toMatchObject({ behavior: 'allow' });

    attended = false;
    await expect(
      invoke(cb, 'Bash', { command: 'ls' }, 'tu-2'),
    ).resolves.toMatchObject({ behavior: 'deny' });
    expect(h.permissionRequests()).toHaveLength(1);
  });

  it('refuses a remote or unmarked answer to a bot prompt and keeps it pending', async () => {
    const h = track(makeHarness());
    const pending = invoke(h.callbackFor(BOT_TAB), 'Bash', { command: 'ls' });
    await waitFor(() => h.permissionRequests().length === 1);
    const id = h.permissionRequests()[0].payload['id'] as string;

    expect(
      h.handler.handleResponse(id, { id, decision: 'allow' }, 'remote'),
    ).toBe(false);
    expect(h.handler.handleResponse(id, { id, decision: 'allow' })).toBe(false);
    expect(h.handler.isHostOnlyPrompt(id)).toBe(true);

    expect(h.handler.handleResponse(id, { id, decision: 'deny' }, 'host')).toBe(
      true,
    );
    await expect(pending).resolves.toMatchObject({ behavior: 'deny' });
    expect(h.handler.isHostOnlyPrompt(id)).toBe(false);
  });

  it('refuses a remote answer to a bot question', async () => {
    const h = track(makeHarness());
    const pending = invoke(
      h.callbackFor(BOT_TAB),
      'AskUserQuestion',
      QUESTION_INPUT,
    );
    await waitFor(() => h.questionRequests().length === 1);
    const id = h.questionRequests()[0].payload['id'] as string;
    const answer = { id, answers: { 'Which file?': 'a.ts' } };

    expect(h.handler.handleQuestionResponse(answer, 'remote')).toBe(false);
    expect(h.handler.handleQuestionResponse(answer)).toBe(false);
    expect(h.handler.isHostOnlyPrompt(id)).toBe(true);
    expect(h.handler.handleQuestionResponse(answer, 'host')).toBe(true);
    await expect(pending).resolves.toMatchObject({ behavior: 'allow' });
  });

  it('keeps ordinary session prompts unchanged', async () => {
    const h = track(makeHarness());
    const cb = h.callbackFor(ORDINARY_TAB);

    const first = invoke(cb, 'Bash', { command: 'ls' }, 'tu-1');
    await waitFor(() => h.permissionRequests().length === 1);
    const request = h.permissionRequests()[0].payload;
    expect(request['canAlwaysAllow']).toBe(true);
    const id = request['id'] as string;
    expect(h.handler.isHostOnlyPrompt(id)).toBe(false);
    // An unmarked answer still works for an ordinary session.
    expect(h.handler.handleResponse(id, { id, decision: 'always_allow' })).toBe(
      true,
    );
    await expect(first).resolves.toMatchObject({ behavior: 'allow' });

    // The stored rule applies to the next call of the ordinary session.
    await expect(
      invoke(cb, 'Bash', { command: 'ls' }, 'tu-2'),
    ).resolves.toMatchObject({ behavior: 'allow' });
    expect(h.permissionRequests()).toHaveLength(1);
    expect(h.isAttended).not.toHaveBeenCalled();
  });
});
