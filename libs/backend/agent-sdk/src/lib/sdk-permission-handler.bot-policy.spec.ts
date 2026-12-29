/**
 * SdkPermissionHandler — bot run policy gate (Bots phase 2b, B3a).
 *
 * Security boundary verification:
 * - Lookup is keyed by session identity (never by caller).
 * - Never reads `UnattendedSessionPolicyRegistry`.
 * - Default level is `ask`; global yolo never leaks into a bot session.
 * - `deny` and `hostDeny` win over `yolo`, SDK allow rules (via PreToolUse),
 *   stored "Always Allow" rules, and subagents (`agentID` / `agent_id`).
 * - Background-agent edit auto-approval is skipped for bot sessions.
 * - `unavailable` or `refused` policy store denies the call.
 * - Ordinary sessions (`kind: 'none'` or no provider) behave identically.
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
import { BOT_HOST_DENIED_TOOLS } from './permission/bot-host-denied-tools';
import { createBotRunPolicyGate } from './permission/bot-run-policy-gate';
import type {
  BotRunPolicyLookup,
  BotRunPolicyProvider,
} from './permission/bot-run-policy.provider';
import { UnattendedSessionPolicyRegistry } from './permission/unattended-session-policy.registry';
import type {
  CanUseTool,
  HookCallback,
  HookInput,
  PermissionResult,
} from './types/sdk-types/claude-sdk.types';

const BOT_TAB = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const ORDINARY_TAB = '11111111-2222-4333-8444-555555555555';

type SessionIdParam = Parameters<SdkPermissionHandler['createCallback']>[0];
type TabIdParam = Parameters<SdkPermissionHandler['createCallback']>[2];
type CallbackOptions = Parameters<CanUseTool>[2];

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
    lookup?: (ids: {
      routingId?: string;
      sessionId?: string;
    }) => BotRunPolicyLookup;
    omitProvider?: boolean;
    isBackgroundAgent?: boolean;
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
    getToolCallIdByAgentId: jest
      .fn()
      .mockReturnValue(options.isBackgroundAgent ? 'bg-call-1' : null),
    get: jest
      .fn()
      .mockReturnValue(
        options.isBackgroundAgent
          ? { isBackground: true, agentType: 'explore' }
          : undefined,
      ),
  };
  const unattendedRegistry = new UnattendedSessionPolicyRegistry();
  const unattendedGetSpy = jest.spyOn(unattendedRegistry, 'get');

  const provider: BotRunPolicyProvider | undefined = options.omitProvider
    ? undefined
    : {
        lookup:
          options.lookup ??
          ((ids) =>
            ids.routingId === BOT_TAB || ids.sessionId === BOT_TAB
              ? {
                  kind: 'active',
                  botId: 'bot-1',
                  runId: 'run-1',
                  policy: makePolicy(),
                }
              : { kind: 'none' }),
      };

  const handler = new SdkPermissionHandler(
    logger as unknown as Logger,
    subagentRegistry as unknown as ConstructorParameters<
      typeof SdkPermissionHandler
    >[1],
    webviewManager as unknown as ConstructorParameters<
      typeof SdkPermissionHandler
    >[2],
    unattendedRegistry,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    provider,
  );

  const callbackFor = (
    tabId: string,
    opts: {
      levelResolver?: () => PermissionLevel;
      sessionIdResolver?: () => string | undefined;
      isBotSession?: boolean;
    } = {},
  ): CanUseTool =>
    handler.createCallback(
      tabId as SessionIdParam,
      undefined,
      tabId as TabIdParam,
      opts.levelResolver,
      tabId,
      opts.sessionIdResolver,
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
    unattendedRegistry,
    unattendedGetSpy,
    callbackFor,
    permissionRequests,
    questionRequests,
  };
}

async function invoke(
  callback: CanUseTool,
  toolName: string,
  input: Record<string, unknown> = {},
  extra: { agentID?: string; toolUseID?: string } = {},
): Promise<PermissionResult> {
  const result = await callback(toolName, input, {
    signal: new AbortController().signal,
    toolUseID: extra.toolUseID ?? `tool-${toolName}`,
    requestId: extra.toolUseID ?? `tool-${toolName}`,
    ...(extra.agentID !== undefined ? { agentID: extra.agentID } : {}),
  } as unknown as CallbackOptions);
  if (result === null) {
    throw new Error(`canUseTool returned null for ${toolName}`);
  }
  return result;
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
}

describe('SdkPermissionHandler — bot run policy gate', () => {
  const handlers: SdkPermissionHandler[] = [];

  afterEach(() => {
    for (const handler of handlers.splice(0)) {
      handler.dispose();
    }
    container.clearInstances();
  });

  it('never reads UnattendedSessionPolicyRegistry for a bot session and honors deny at yolo and over SDK allow rules', async () => {
    let liveLookup: BotRunPolicyLookup = {
      kind: 'active',
      botId: 'bot-1',
      runId: 'run-1',
      policy: makePolicy({
        mode: 'auto',
        initialLevel: 'yolo',
        deny: ['Bash', 'Task'],
      }),
    };
    const h = makeHarness({ lookup: () => liveLookup });
    handlers.push(h.handler);

    // No entry registered in UnattendedSessionPolicyRegistry.
    const cb = h.callbackFor(BOT_TAB, { levelResolver: () => 'yolo' });
    const gate = createBotRunPolicyGate({
      provider: h.provider,
      getIds: () => ({ routingId: BOT_TAB }),
      next: cb,
    });
    const hook = gate.hookMatcher.hooks[0] as HookCallback;
    const signal = new AbortController().signal;

    // Simulate an SDK allow rule (where PreToolUse runs and canUseTool is skipped)
    const hookBash = await hook(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'rm -rf /' },
        tool_use_id: 'tu-1',
        session_id: 'sdk-1',
      } as unknown as HookInput,
      'tu-1',
      { signal },
    );
    expect(hookBash).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringContaining('Bash'),
      },
    });

    // Also denied on canUseTool directly, including for subagents and Task/Agent equivalence
    await expect(invoke(cb, 'Bash', { command: 'ls' })).resolves.toMatchObject({
      behavior: 'deny',
    });
    await expect(
      invoke(cb, 'Agent', {}, { agentID: 'sub-agent-1' }),
    ).resolves.toMatchObject({ behavior: 'deny' });
    await expect(
      invoke(cb, 'mcp__ptah__ptah_agent_spawn', {}, { agentID: 'sub-agent-1' }),
    ).resolves.toMatchObject({ behavior: 'deny' });
    await expect(
      invoke(cb, 'mcp__ptah__execute_code', {}),
    ).resolves.toMatchObject({ behavior: 'deny' });
    await expect(
      invoke(cb, 'mcp__ptah__ptah_memory_search', {}),
    ).resolves.toMatchObject({ behavior: 'deny' });

    // Allowed non-denied tool succeeds at yolo
    await expect(
      invoke(cb, 'Write', { file_path: '/tmp/a.ts' }),
    ).resolves.toMatchObject({ behavior: 'allow' });

    // Unattended registry was never consulted
    expect(h.unattendedGetSpy).not.toHaveBeenCalled();

    // Live lookup: raising or revoking policy takes effect on the next call
    liveLookup = { kind: 'refused', reason: 'link superseded' };
    await expect(
      invoke(cb, 'Write', { file_path: '/tmp/a.ts' }),
    ).resolves.toMatchObject({
      behavior: 'deny',
      message: expect.stringContaining('link superseded'),
    });
  });

  it('defaults to ask and ignores global yolo when levelResolver is omitted, denying instead of prompting', async () => {
    const h = makeHarness({
      lookup: () => ({
        kind: 'active',
        botId: 'bot-1',
        runId: 'run-1',
        policy: makePolicy({ mode: 'ask', initialLevel: 'ask' }),
      }),
    });
    // Global permission level is yolo, but bot policy initialLevel is ask!
    handlers.push(h.handler);
    h.handler.setPermissionLevel('yolo');

    const cb = h.callbackFor(BOT_TAB, { isBotSession: true });
    const res = await invoke(cb, 'Bash', { command: 'echo hi' });
    expect(res).toMatchObject({
      behavior: 'deny',
      interrupt: false,
      message: expect.stringMatching(
        /cannot ask for approval.*approval rules/i,
      ),
    });
    expect(h.permissionRequests()).toHaveLength(0);
    expect(h.handler.getPendingPermissionCount()).toBe(0);
  });

  it('skips background-agent edit auto-approval for bot sessions below yolo and denies without prompting', async () => {
    const h = makeHarness({
      isBackgroundAgent: true,
      lookup: () => ({
        kind: 'active',
        botId: 'bot-1',
        runId: 'run-1',
        policy: makePolicy({ mode: 'ask', initialLevel: 'ask' }),
      }),
    });
    const cb = h.callbackFor(BOT_TAB, {
      levelResolver: () => 'ask',
      isBotSession: true,
    });
    handlers.push(h.handler);
    const res = await invoke(
      cb,
      'Write',
      { file_path: '/tmp/bg.ts' },
      { agentID: 'bg-agent-1' },
    );

    // Must deny at the prompt boundary rather than auto-approving Write or waiting on a prompt
    expect(res).toMatchObject({
      behavior: 'deny',
      interrupt: false,
      message: expect.stringMatching(/cannot ask for approval/i),
    });
    expect(h.permissionRequests()).toHaveLength(0);
    expect(h.handler.getPendingPermissionCount()).toBe(0);
  });

  it('honors deny rules even after a live raise to yolo and over stored Always Allow rules', async () => {
    let liveLevel: PermissionLevel = 'ask';
    let lookup: BotRunPolicyLookup = { kind: 'none' };
    const h = makeHarness({
      lookup: () => lookup,
    });
    const ordinaryCb = h.callbackFor(BOT_TAB, {
      levelResolver: () => liveLevel,
      isBotSession: false,
    });
    handlers.push(h.handler);

    // Seed a stored Always Allow rule for Bash while the tab was an ordinary session
    const first = invoke(
      ordinaryCb,
      'Bash',
      { command: 'pwd' },
      { toolUseID: 't-1' },
    );
    await flushMicrotasks();
    const id = h.permissionRequests()[0].payload['id'] as string;
    h.handler.handleResponse(id, { id, decision: 'always_allow' });
    await expect(first).resolves.toMatchObject({ behavior: 'allow' });

    // Activate bot policy with Bash denied and raise live level to yolo
    liveLevel = 'yolo';
    lookup = {
      kind: 'active',
      botId: 'bot-1',
      runId: 'run-1',
      policy: makePolicy({ mode: 'ask', initialLevel: 'ask', deny: ['Bash'] }),
    };
    const botCb = h.callbackFor(BOT_TAB, {
      levelResolver: () => liveLevel,
      isBotSession: true,
    });
    await expect(
      invoke(botCb, 'Bash', { command: 'pwd' }, { toolUseID: 't-2' }),
    ).resolves.toMatchObject({ behavior: 'deny' });
  });

  it('enforces mode deny: allows safe reads and allow list; denies AskUserQuestion and everything else', async () => {
    const h = makeHarness({
      lookup: () => ({
        kind: 'active',
        botId: 'bot-1',
        runId: 'run-1',
        policy: makePolicy({
          mode: 'deny',
          initialLevel: 'ask',
          allow: ['Write'],
        }),
      }),
    });
    // Even if user raised live level to yolo, mode deny blocks unallowed tools
    handlers.push(h.handler);
    const cb = h.callbackFor(BOT_TAB, {
      levelResolver: () => 'yolo',
      isBotSession: true,
    });

    await expect(invoke(cb, 'Read', { file_path: 'a.ts' })).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { file_path: 'a.ts' },
    });
    await expect(invoke(cb, 'Write', { file_path: 'a.ts' })).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { file_path: 'a.ts' },
    });
    await expect(invoke(cb, 'Bash', { command: 'ls' })).resolves.toMatchObject({
      behavior: 'deny',
    });
    await expect(
      invoke(cb, 'Edit', { file_path: 'a.ts' }),
    ).resolves.toMatchObject({ behavior: 'deny' });

    // AskUserQuestion is denied immediately without opening a question card
    await expect(
      invoke(cb, 'AskUserQuestion', {
        questions: [{ question: 'Proceed?', header: 'Check', options: [] }],
      }),
    ).resolves.toMatchObject({
      behavior: 'deny',
      interrupt: false,
      message: expect.stringMatching(/cannot ask for approval/i),
    });
    expect(h.questionRequests()).toHaveLength(0);
  });

  it('denies ask-level tools, AskUserQuestion, and ExitPlanMode immediately in active bot runs while preserving safe reads, allow list, auto/yolo, and ordinary prompts', async () => {
    let policy = makePolicy({
      mode: 'ask',
      initialLevel: 'ask',
      allow: ['Edit'],
    });
    const h = makeHarness({
      lookup: (ids) =>
        ids.routingId === BOT_TAB
          ? {
              kind: 'active',
              botId: 'bot-1',
              runId: 'run-1',
              policy,
            }
          : { kind: 'none' },
    });
    handlers.push(h.handler);
    const botCb = h.callbackFor(BOT_TAB, { isBotSession: true });

    // Safe reads and explicit allow rules stay permitted
    await expect(
      invoke(botCb, 'Read', { file_path: 'README.md' }),
    ).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { file_path: 'README.md' },
    });
    await expect(invoke(botCb, 'Edit', { file_path: 'a.ts' })).resolves.toEqual(
      {
        behavior: 'allow',
        updatedInput: { file_path: 'a.ts' },
      },
    );

    // Prompt-requiring tools deny immediately without creating pending prompts
    for (const [toolName, input] of [
      ['Bash', { command: 'ls' }],
      ['Write', { file_path: 'b.ts' }],
      ['WebFetch', { url: 'https://example.com' }],
      ['mcp__other__custom', {}],
      ['CustomUnknownTool', {}],
      [
        'AskUserQuestion',
        { questions: [{ question: 'Proceed?', header: 'Check', options: [] }] },
      ],
      ['ExitPlanMode', { plan: 'step 1' }],
    ] as const) {
      await expect(
        invoke(botCb, toolName, input as Record<string, unknown>),
      ).resolves.toMatchObject({
        behavior: 'deny',
        interrupt: false,
        message: expect.stringMatching(
          /cannot ask for approval.*approval rules/i,
        ),
      });
    }
    expect(h.permissionRequests()).toHaveLength(0);
    expect(h.questionRequests()).toHaveLength(0);
    expect(h.handler.getPendingPermissionCount()).toBe(0);

    // Auto/yolo mode still allows regular tools while denying AskUserQuestion/ExitPlanMode
    policy = makePolicy({ mode: 'auto', initialLevel: 'yolo' });
    await expect(
      invoke(botCb, 'Write', { file_path: 'c.ts' }),
    ).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { file_path: 'c.ts' },
    });
    await expect(
      invoke(botCb, 'AskUserQuestion', {
        questions: [{ question: 'Proceed?', header: 'Check', options: [] }],
      }),
    ).resolves.toMatchObject({ behavior: 'deny', interrupt: false });
    await expect(
      invoke(botCb, 'ExitPlanMode', { plan: 'step 1' }),
    ).resolves.toMatchObject({ behavior: 'deny', interrupt: false });
    expect(h.permissionRequests()).toHaveLength(0);
    expect(h.questionRequests()).toHaveLength(0);

    // Non-bot ordinary session still creates interactive prompts unchanged
    const ordinaryCb = h.callbackFor(ORDINARY_TAB, {
      levelResolver: () => 'ask',
      isBotSession: false,
    });
    const pendingBash = invoke(ordinaryCb, 'Bash', { command: 'echo ok' });
    await flushMicrotasks();
    expect(h.permissionRequests()).toHaveLength(1);
    const reqId = h.permissionRequests()[0].payload['id'] as string;
    h.handler.handleResponse(reqId, { id: reqId, decision: 'allow' });
    await expect(pendingBash).resolves.toMatchObject({ behavior: 'allow' });
  });

  it('refuses tool calls when the policy store is unavailable for bot or unknown callers, but decides ordinary sessions normally', async () => {
    const h = makeHarness({
      lookup: () => ({ kind: 'unavailable', reason: 'db closed' }),
    });
    handlers.push(h.handler);

    // Bot session fails closed
    const botCb = h.callbackFor(BOT_TAB, {
      levelResolver: () => 'yolo',
      isBotSession: true,
    });
    await expect(invoke(botCb, 'Read', { file_path: 'a.ts' })).resolves.toEqual(
      {
        behavior: 'deny',
        message: 'Bot run policy unavailable: db closed',
        interrupt: false,
      },
    );

    // Unknown caller (isBotSession omitted) also stays fail-closed
    const unknownCb = h.callbackFor(BOT_TAB, { levelResolver: () => 'yolo' });
    await expect(
      invoke(unknownCb, 'Read', { file_path: 'a.ts' }),
    ).resolves.toEqual({
      behavior: 'deny',
      message: 'Bot run policy unavailable: db closed',
      interrupt: false,
    });

    // Ordinary session (isBotSession: false) continues normally even when store is unavailable
    const ordinaryCb = h.callbackFor(ORDINARY_TAB, {
      levelResolver: () => 'ask',
      isBotSession: false,
    });
    await expect(
      invoke(ordinaryCb, 'Read', { file_path: 'a.ts' }),
    ).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { file_path: 'a.ts' },
    });
    const pendingBash = invoke(ordinaryCb, 'Bash', { command: 'pwd' });
    await flushMicrotasks();
    expect(h.permissionRequests()).toHaveLength(1);
    const reqId = h.permissionRequests()[0].payload['id'] as string;
    h.handler.handleResponse(reqId, { id: reqId, decision: 'allow' });
    await expect(pendingBash).resolves.toMatchObject({ behavior: 'allow' });
  });

  it('preserves ordinary session behavior (unattended policy, background edits, global level)', async () => {
    const h = makeHarness({ isBackgroundAgent: true });
    handlers.push(h.handler);
    const cb = h.callbackFor(ORDINARY_TAB, { levelResolver: () => 'ask' });

    // Background agent edit auto-approves for an ordinary session
    await expect(
      invoke(cb, 'Write', { file_path: '/tmp/ok.ts' }, { agentID: 'bg-1' }),
    ).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { file_path: '/tmp/ok.ts' },
    });

    // Unattended registry is still consulted for ordinary sessions
    expect(h.unattendedGetSpy).toHaveBeenCalledWith(ORDINARY_TAB);
  });

  it('denies native Task and Agent subagents at both seams even with empty lists or explicit allow entries, while leaving ordinary Task auto-approval unchanged', async () => {
    for (const policy of [
      makePolicy({
        mode: 'ask',
        initialLevel: 'ask',
        allow: [],
        deny: [],
        hostDeny: [],
      }),
      makePolicy({
        mode: 'ask',
        initialLevel: 'ask',
        allow: ['Task', 'Agent'],
        deny: [],
        hostDeny: [],
      }),
      makePolicy({
        mode: 'auto',
        initialLevel: 'yolo',
        allow: ['Task', 'Agent'],
        deny: [],
        hostDeny: [],
      }),
    ]) {
      const h = makeHarness({
        lookup: (ids) =>
          ids.routingId === BOT_TAB
            ? {
                kind: 'active',
                botId: 'bot-1',
                runId: 'run-1',
                policy,
              }
            : { kind: 'none' },
      });
      handlers.push(h.handler);

      const cb = h.callbackFor(BOT_TAB, { isBotSession: true });
      const gate = createBotRunPolicyGate({
        provider: h.provider,
        getIds: () => ({ routingId: BOT_TAB }),
        next: cb,
      });
      const hook = gate.hookMatcher.hooks[0] as HookCallback;
      const signal = new AbortController().signal;

      for (const toolName of ['Task', 'Agent'] as const) {
        await expect(
          hook(
            {
              hook_event_name: 'PreToolUse',
              tool_name: toolName,
              tool_input: { prompt: 'spawn' },
              tool_use_id: `tu-${toolName}`,
              session_id: 'sdk-1',
            } as unknown as HookInput,
            `tu-${toolName}`,
            { signal },
          ),
        ).resolves.toEqual({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: expect.stringContaining(toolName),
          },
        });

        await expect(
          invoke(cb, toolName, { prompt: 'spawn' }),
        ).resolves.toMatchObject({
          behavior: 'deny',
          interrupt: false,
        });
      }

      expect(h.permissionRequests()).toHaveLength(0);
    }

    // Ordinary (non-bot) session continues to auto-approve Task without prompting.
    const ordinaryHarness = makeHarness();
    handlers.push(ordinaryHarness.handler);
    const ordinaryCb = ordinaryHarness.callbackFor(ORDINARY_TAB, {
      levelResolver: () => 'ask',
      isBotSession: false,
    });
    await expect(
      invoke(ordinaryCb, 'Task', { prompt: 'explore' }),
    ).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { prompt: 'explore' },
    });
    expect(ordinaryHarness.permissionRequests()).toHaveLength(0);
  });

  it.each<[PermissionLevel, Partial<BotRunPolicySnapshot>]>([
    ['ask', { mode: 'ask', initialLevel: 'ask' }],
    ['auto-edit', { mode: 'auto', initialLevel: 'ask' }],
    ['yolo', { mode: 'auto', initialLevel: 'yolo' }],
  ])(
    'denies Ptah desktop tools at level %s over an allow list, for subagents, and at the PreToolUse seam',
    async (level, overrides) => {
      const desktopTools = [
        'mcp__ptah__ptah_desktop_capture_screen',
        'mcp__ptah__ptah_desktop_click',
        'mcp__ptah__ptah_desktop_type_text',
        'ptah_desktop_press_keys',
        'mcp__ptah__ptah_desktop_future_tool',
        'ptah_desktop_future_tool',
      ];
      const policy = makePolicy({
        ...overrides,
        allow: [...desktopTools, 'Write'],
        deny: [],
        hostDeny: [],
      });
      const h = makeHarness({
        lookup: (ids) =>
          ids.routingId === BOT_TAB
            ? { kind: 'active', botId: 'bot-1', runId: 'run-1', policy }
            : { kind: 'none' },
      });
      handlers.push(h.handler);

      const cb = h.callbackFor(BOT_TAB, {
        levelResolver: () => level,
        isBotSession: true,
      });
      const gate = createBotRunPolicyGate({
        provider: h.provider,
        getIds: () => ({ routingId: BOT_TAB }),
        next: cb,
      });
      const hook = gate.hookMatcher.hooks[0] as HookCallback;
      const signal = new AbortController().signal;

      for (const toolName of desktopTools) {
        await expect(
          hook(
            {
              hook_event_name: 'PreToolUse',
              tool_name: toolName,
              tool_input: {},
              tool_use_id: `tu-${toolName}`,
              session_id: 'sdk-1',
            } as unknown as HookInput,
            `tu-${toolName}`,
            { signal },
          ),
        ).resolves.toEqual({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: expect.stringContaining('host policy'),
          },
        });
        await expect(invoke(cb, toolName, {})).resolves.toMatchObject({
          behavior: 'deny',
        });
        await expect(
          invoke(gate.canUseTool, toolName, {}, { agentID: 'sub-agent-1' }),
        ).resolves.toMatchObject({ behavior: 'deny' });
      }

      // A tool on the same allow list that is not host-denied stays allowed.
      await expect(
        invoke(cb, 'Write', { file_path: '/tmp/a.ts' }),
      ).resolves.toMatchObject({ behavior: 'allow' });
      expect(h.permissionRequests()).toHaveLength(0);
    },
  );

  it('leaves third-party MCP tools named like desktop tools to the normal path', async () => {
    const policy = makePolicy({
      mode: 'auto',
      initialLevel: 'yolo',
      allow: ['mcp__other__ptah_desktop_click'],
      deny: [],
      hostDeny: [],
    });
    const h = makeHarness({
      lookup: (ids) =>
        ids.routingId === BOT_TAB
          ? { kind: 'active', botId: 'bot-1', runId: 'run-1', policy }
          : { kind: 'none' },
    });
    handlers.push(h.handler);
    const cb = h.callbackFor(BOT_TAB, {
      levelResolver: () => 'yolo',
      isBotSession: true,
    });
    await expect(
      invoke(cb, 'mcp__other__ptah_desktop_click', {}),
    ).resolves.toMatchObject({ behavior: 'allow' });
  });

  it('denies Monitor and background Bash/PowerShell in canUseTool while preserving plain Bash', async () => {
    const h = makeHarness({
      lookup: () => ({
        kind: 'active',
        botId: 'bot-1',
        runId: 'run-1',
        policy: makePolicy({
          mode: 'auto',
          initialLevel: 'yolo',
          allow: ['Monitor', 'Bash', 'PowerShell'],
        }),
      }),
    });
    handlers.push(h.handler);

    const cb = h.callbackFor(BOT_TAB, { isBotSession: true });
    await expect(
      invoke(cb, 'Monitor', { command: 'watch' }),
    ).resolves.toMatchObject({
      behavior: 'deny',
    });
    for (const flag of [true, 'true', ' TRUE ', 1, 'yes']) {
      await expect(
        invoke(cb, 'Bash', { command: 'sleep 10', run_in_background: flag }),
      ).resolves.toMatchObject({
        behavior: 'deny',
        message: expect.stringContaining('run_in_background=true'),
      });
    }
    for (const flag of [false, 'false', ' False ']) {
      await expect(
        invoke(cb, 'Bash', { command: 'pwd', run_in_background: flag }),
      ).resolves.toEqual({
        behavior: 'allow',
        updatedInput: { command: 'pwd', run_in_background: flag },
      });
    }
    await expect(
      invoke(cb, 'PowerShell', {
        command: 'Start-Sleep 10',
        run_in_background: true,
      }),
    ).resolves.toMatchObject({
      behavior: 'deny',
      message: expect.stringContaining('run_in_background=true'),
    });
    await expect(invoke(cb, 'Bash', { command: 'pwd' })).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { command: 'pwd' },
    });
  });
});
