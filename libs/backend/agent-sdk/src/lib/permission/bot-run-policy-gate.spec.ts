import type {
  BotCallerCap,
  BotCallerLevel,
  BotRunPolicySnapshot,
} from '@ptah-extension/shared';
import type { BotRunAttendanceLookup } from './bot-run-attendance.port';
import type { CallerCapProvider } from './caller-cap.provider';
import type {
  CanUseTool,
  HookCallback,
  HookInput,
  PermissionResult,
} from '../types/sdk-types/claude-sdk.types';
import {
  BOT_POLICY_ERROR_DENY_MESSAGE,
  BOT_POLICY_INACTIVE_DENY_MESSAGE,
  BOT_POLICY_NO_NEXT_CALLBACK_DENY_MESSAGE,
  BOT_POLICY_UNAVAILABLE_DENY_MESSAGE,
  createBotRunPolicyGate,
  decideBotToolCall,
} from './bot-run-policy-gate';
import type {
  BotRunPolicyLookup,
  BotRunPolicyProvider,
} from './bot-run-policy.provider';

function makePolicy(
  overrides: Partial<BotRunPolicySnapshot> = {},
): BotRunPolicySnapshot {
  return {
    mode: 'ask',
    initialLevel: 'ask',
    allow: [],
    deny: [],
    hostDeny: [],
    ...overrides,
  };
}

function makeProvider(
  lookup:
    | BotRunPolicyLookup
    | ((ids: { routingId?: string; sessionId?: string }) => BotRunPolicyLookup),
): BotRunPolicyProvider {
  return {
    lookup: (ids) => (typeof lookup === 'function' ? lookup(ids) : lookup),
  };
}

function preToolUseInput(
  toolName: string,
  extra: Partial<{
    agent_id: string;
    session_id: string;
    tool_use_id: string;
  }> = {},
): HookInput {
  return {
    hook_event_name: 'PreToolUse',
    tool_name: toolName,
    tool_input: {},
    tool_use_id: extra.tool_use_id ?? 'tu-1',
    session_id: extra.session_id ?? 'sdk-session-1',
    ...(extra.agent_id !== undefined ? { agent_id: extra.agent_id } : {}),
  } as unknown as HookInput;
}

describe('decideBotToolCall', () => {
  it('passes through for an ordinary session when lookup returns none', () => {
    const decision = decideBotToolCall({
      provider: makeProvider({ kind: 'none' }),
      ids: { routingId: 'tab-1' },
      toolName: 'Bash',
      seam: 'can-use-tool',
    });
    expect(decision).toEqual({ outcome: 'pass-through', isBotSession: false });
  });

  it('denies when isBotSession is true and lookup is none or provider is missing', () => {
    expect(
      decideBotToolCall({
        provider: makeProvider({ kind: 'none' }),
        ids: { routingId: 'tab-1' },
        toolName: 'Read',
        seam: 'pre-tool-use',
        isBotSession: true,
      }),
    ).toEqual({
      outcome: 'deny',
      reason: BOT_POLICY_INACTIVE_DENY_MESSAGE,
      isBotSession: true,
    });

    expect(
      decideBotToolCall({
        provider: undefined,
        ids: { routingId: 'tab-1' },
        toolName: 'Read',
        seam: 'can-use-tool',
        isBotSession: true,
      }),
    ).toEqual({
      outcome: 'deny',
      reason: BOT_POLICY_UNAVAILABLE_DENY_MESSAGE,
      isBotSession: true,
    });
  });

  it('denies when lookup is refused or unavailable (unless explicitly marked ordinary)', () => {
    expect(
      decideBotToolCall({
        provider: makeProvider({ kind: 'refused', reason: 'superseded link' }),
        ids: { routingId: 'tab-1' },
        toolName: 'Read',
        seam: 'pre-tool-use',
      }),
    ).toEqual({
      outcome: 'deny',
      reason: 'Bot run policy refused: superseded link',
      isBotSession: true,
    });

    expect(
      decideBotToolCall({
        provider: makeProvider({ kind: 'unavailable', reason: 'sqlite busy' }),
        ids: { routingId: 'tab-1' },
        toolName: 'Read',
        seam: 'can-use-tool',
      }),
    ).toEqual({
      outcome: 'deny',
      reason: 'Bot run policy unavailable: sqlite busy',
      isBotSession: true,
    });

    const onError = jest.fn();
    expect(
      decideBotToolCall({
        provider: makeProvider({ kind: 'unavailable', reason: 'sqlite busy' }),
        ids: { routingId: 'tab-1' },
        toolName: 'Read',
        seam: 'can-use-tool',
        isBotSession: false,
        onError,
      }),
    ).toEqual({ outcome: 'pass-through', isBotSession: false });
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 'Read');
  });

  it('denies when provider.lookup throws or returns a malformed snapshot', () => {
    const onError = jest.fn();
    expect(
      decideBotToolCall({
        provider: {
          lookup: () => {
            throw new Error('store exploded');
          },
        },
        ids: { routingId: 'tab-1' },
        toolName: 'Bash',
        seam: 'pre-tool-use',
        onError,
      }),
    ).toEqual({
      outcome: 'deny',
      reason: BOT_POLICY_ERROR_DENY_MESSAGE,
      isBotSession: true,
    });
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 'Bash');

    expect(
      decideBotToolCall({
        provider: makeProvider({
          kind: 'active',
          botId: 'bot-1',
          runId: 'run-1',
          policy: null as unknown as BotRunPolicySnapshot,
        }),
        ids: { routingId: 'tab-1' },
        toolName: 'Read',
        seam: 'can-use-tool',
      }),
    ).toEqual({
      outcome: 'deny',
      reason: BOT_POLICY_UNAVAILABLE_DENY_MESSAGE,
      isBotSession: true,
    });

    for (const malformedPolicy of [
      { ...makePolicy(), mode: 'yolo' },
      { ...makePolicy(), allow: [123] },
      { ...makePolicy(), deny: ['   '] },
      { ...makePolicy(), hostDeny: [''] },
    ]) {
      expect(
        decideBotToolCall({
          provider: makeProvider({
            kind: 'active',
            botId: 'bot-1',
            runId: 'run-1',
            policy: malformedPolicy as unknown as BotRunPolicySnapshot,
          }),
          ids: { routingId: 'tab-1' },
          toolName: 'Read',
          seam: 'can-use-tool',
        }),
      ).toEqual({
        outcome: 'deny',
        reason: BOT_POLICY_UNAVAILABLE_DENY_MESSAGE,
        isBotSession: true,
      });
    }
  });

  it('denies native Task and Agent subagents at both seams even with empty lists or explicit allow entries', () => {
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
      const provider = makeProvider({
        kind: 'active',
        botId: 'bot-1',
        runId: 'run-1',
        policy,
      });
      for (const toolName of ['Task', 'Agent'] as const) {
        for (const seam of ['pre-tool-use', 'can-use-tool'] as const) {
          expect(
            decideBotToolCall({
              provider,
              ids: { routingId: 'tab-1' },
              toolName,
              seam,
            }),
          ).toMatchObject({
            outcome: 'deny',
            isBotSession: true,
          });
        }
      }
    }
  });

  it('denies host-denied and policy-denied tools even in auto (yolo) mode and when also in allow', async () => {
    const policy = makePolicy({
      mode: 'auto',
      initialLevel: 'yolo',
      allow: [
        'Bash',
        'SendMessage',
        'Workflow',
        'ScheduleWakeup',
        'mcp__ptah__execute_code',
        'mcp__ptah__ptah_memory_search',
        'mcp__ptah__ptah_agent_spawn',
        'mcp__ptah__ptah_agent_status',
        'mcp__ptah__ptah_agent_read',
        'mcp__ptah__agent_status',
        'mcp__ptah__agent_read',
        'CronCreate',
      ],
      deny: ['Bash', 'Task'],
      hostDeny: ['WebFetch'],
    });
    const provider = makeProvider({
      kind: 'active',
      botId: 'bot-1',
      runId: 'run-1',
      policy,
    });

    for (const seam of ['pre-tool-use', 'can-use-tool'] as const) {
      for (const toolName of [
        'Bash',
        'Task',
        'Agent', // Task and Agent are one tool
        'SendMessage',
        'Workflow',
        'ScheduleWakeup',
        'WebFetch',
        'mcp__ptah__execute_code',
        'mcp__ptah__ptah_memory_search',
        'mcp__ptah__ptah_agent_spawn',
        'mcp__ptah__ptah_agent_message',
        'mcp__ptah__ptah_agent_message_status',
        'mcp__ptah__ptah_agent_status',
        'mcp__ptah__ptah_agent_read',
        'mcp__ptah__agent_status',
        'mcp__ptah__agent_read',
        'mcp__ptah__ptah_session_start',
        'mcp__ptah__ptah_session_send',
        'mcp__ptah__ptah_session_stop',
        'mcp__ptah__ptah_session_handoff',
        'mcp__ptah__ptah_session_status',
        'mcp__ptah__ptah_session_read',
        'mcp__ptah__ptah_cron_create',
        'CronCreate',
        'CronDelete',
        'RemoteTrigger',
      ]) {
        const res = decideBotToolCall({
          provider,
          ids: { routingId: 'tab-1' },
          toolName,
          seam,
        });
        expect(res.outcome).toBe('deny');
      }
    }

    const gate = createBotRunPolicyGate({
      provider,
      getIds: () => ({ routingId: 'tab-1' }),
      next: jest.fn(async (_t, input) => ({
        behavior: 'allow' as const,
        updatedInput: input,
      })),
    });
    const hook = gate.hookMatcher.hooks[0] as HookCallback;
    const signal = new AbortController().signal;
    for (const toolName of [
      'SendMessage',
      'Workflow',
      'ScheduleWakeup',
      'mcp__ptah__ptah_agent_status',
      'mcp__ptah__ptah_agent_read',
      'mcp__ptah__agent_status',
      'mcp__ptah__agent_read',
    ]) {
      await expect(
        hook(preToolUseInput(toolName), `tu-${toolName}`, { signal }),
      ).resolves.toMatchObject({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
        },
      });
      await expect(
        gate.canUseTool(toolName, {}, {
          signal,
          toolUseID: `tu-${toolName}`,
        } as Parameters<CanUseTool>[2]),
      ).resolves.toMatchObject({ behavior: 'deny' });
    }
  });

  it('enforces mode deny: allows safe reads, AskUserQuestion, and allow list; denies all else', () => {
    const policy = makePolicy({
      mode: 'deny',
      initialLevel: 'ask',
      allow: ['Write', 'mcp__ptah__ptah_web_search'],
      deny: ['Grep'],
    });
    const provider = makeProvider({
      kind: 'active',
      botId: 'bot-1',
      runId: 'run-1',
      policy,
    });

    // Safe reads (except explicitly denied Grep) pass through to normal handler
    expect(
      decideBotToolCall({
        provider,
        ids: { routingId: 'tab-1' },
        toolName: 'Read',
        seam: 'can-use-tool',
      }).outcome,
    ).toBe('no-decision');
    expect(
      decideBotToolCall({
        provider,
        ids: { routingId: 'tab-1' },
        toolName: 'Grep',
        seam: 'can-use-tool',
      }).outcome,
    ).toBe('deny');

    // AskUserQuestion is allowed to reach the question UI handler
    expect(
      decideBotToolCall({
        provider,
        ids: { routingId: 'tab-1' },
        toolName: 'AskUserQuestion',
        seam: 'can-use-tool',
      }).outcome,
    ).toBe('no-decision');

    // Explicit allow list works in mode 'deny' on canUseTool, and defers in PreToolUse
    expect(
      decideBotToolCall({
        provider,
        ids: { routingId: 'tab-1' },
        toolName: 'Write',
        seam: 'can-use-tool',
      }).outcome,
    ).toBe('allow');
    expect(
      decideBotToolCall({
        provider,
        ids: { routingId: 'tab-1' },
        toolName: 'Write',
        seam: 'pre-tool-use',
      }).outcome,
    ).toBe('no-decision');
    expect(
      decideBotToolCall({
        provider,
        ids: { routingId: 'tab-1' },
        toolName: 'mcp__ptah__ptah_web_search',
        seam: 'can-use-tool',
      }).outcome,
    ).toBe('allow');

    // Everything else is denied on both seams
    for (const toolName of [
      'Bash',
      'Edit',
      'WebFetch',
      'Task',
      'Agent',
      'ExitPlanMode',
      'mcp__other__tool',
    ]) {
      expect(
        decideBotToolCall({
          provider,
          ids: { routingId: 'tab-1' },
          toolName,
          seam: 'pre-tool-use',
        }).outcome,
      ).toBe('deny');
      expect(
        decideBotToolCall({
          provider,
          ids: { routingId: 'tab-1' },
          toolName,
          seam: 'can-use-tool',
        }).outcome,
      ).toBe('deny');
    }
  });

  it('rule 4: allow returns allow in canUseTool and no-decision in PreToolUse; AskUserQuestion/ExitPlanMode keep UI path', () => {
    const provider = makeProvider({
      kind: 'active',
      botId: 'bot-1',
      runId: 'run-1',
      policy: makePolicy({
        mode: 'ask',
        allow: ['Bash', 'AskUserQuestion', 'ExitPlanMode'],
      }),
    });

    expect(
      decideBotToolCall({
        provider,
        ids: { routingId: 'tab-1' },
        toolName: 'Bash',
        seam: 'can-use-tool',
      }).outcome,
    ).toBe('allow');

    expect(
      decideBotToolCall({
        provider,
        ids: { routingId: 'tab-1' },
        toolName: 'Bash',
        seam: 'pre-tool-use',
      }).outcome,
    ).toBe('no-decision');

    for (const uiTool of ['AskUserQuestion', 'ExitPlanMode']) {
      expect(
        decideBotToolCall({
          provider,
          ids: { routingId: 'tab-1' },
          toolName: uiTool,
          seam: 'can-use-tool',
        }).outcome,
      ).toBe('no-decision');
    }
  });
});

describe('createBotRunPolicyGate', () => {
  it('builds a matcher-less PreToolUse hook that denies main and subagent calls', async () => {
    const provider = makeProvider({
      kind: 'active',
      botId: 'bot-1',
      runId: 'run-1',
      policy: makePolicy({
        mode: 'auto',
        initialLevel: 'yolo',
        deny: ['Bash'],
      }),
    });
    const gate = createBotRunPolicyGate({
      provider,
      getIds: () => ({ routingId: 'tab-1' }),
    });
    expect(gate.hookMatcher.matcher).toBeUndefined();
    const hook = gate.hookMatcher.hooks[0] as HookCallback;
    const signal = new AbortController().signal;

    await expect(
      hook(preToolUseInput('Bash'), 'tu-1', { signal }),
    ).resolves.toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringContaining('Bash'),
      },
    });

    // Subagent call (agent_id set) is also denied
    await expect(
      hook(
        preToolUseInput('mcp__ptah__ptah_agent_spawn', { agent_id: 'sub-1' }),
        'tu-2',
        { signal },
      ),
    ).resolves.toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringContaining('ptah_agent_spawn'),
      },
    });

    // Allowed/non-denied tool returns empty hook output so downstream hooks still run
    await expect(
      hook(preToolUseInput('Read'), 'tu-3', { signal }),
    ).resolves.toEqual({});
  });

  describe('hook of a below-full-auto bot', () => {
    const setup = (
      overrides: Partial<BotRunPolicySnapshot>,
      live?: BotCallerLevel,
      attendance: {
        isAttended?: (lookup: BotRunAttendanceLookup) => boolean;
      } = { isAttended: () => true },
    ) => {
      const onError = jest.fn();
      const allowed = async (
        _tool: string,
        input: Record<string, unknown>,
      ): Promise<PermissionResult> => ({
        behavior: 'allow',
        updatedInput: input,
      });
      const next = jest.fn(allowed);
      const prompt = jest.fn(allowed);
      const gate = createBotRunPolicyGate({
        provider: makeProvider({
          kind: 'active',
          botId: 'bot-1',
          runId: 'run-1',
          policy: makePolicy(overrides),
        }),
        callerCapProvider: live
          ? { current: () => ({ level: live, deny: [] }) }
          : undefined,
        ...attendance,
        getIds: () => ({ routingId: 'tab-1' }),
        next,
        prompt,
        onError,
      });
      const signal = new AbortController().signal;
      return {
        next,
        prompt,
        onError,
        hook: (toolName: string) =>
          gate.hookMatcher.hooks[0](preToolUseInput(toolName), 'tu', {
            signal,
          }),
        call: (toolName: string) =>
          gate.canUseTool(
            toolName,
            {},
            { signal, toolUseID: 'tu', requestId: 'req' },
          ),
      };
    };
    const hookDecision = (permissionDecision: 'ask' | 'deny') => ({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision,
        permissionDecisionReason: expect.any(String),
      },
    });
    const cap = (overrides: Partial<BotCallerCap> = {}): BotCallerCap => ({
      callerSessionId: 'caller',
      level: 'yolo',
      deny: [],
      attended: true,
      ...overrides,
    });

    // An attended delegated run sends every call to canUseTool with a hook
    // `ask`; a direct bot's hook stays silent.
    it.each<
      [
        string,
        string,
        Partial<BotRunPolicySnapshot>,
        BotCallerLevel | undefined,
      ]
    >([
      ['direct', 'gives no decision for', {}, undefined],
      [
        'delegated',
        'sends to canUseTool',
        { delegated: true, callerCap: cap() },
        'yolo',
      ],
    ])(
      'the hook of a %s ask bot %s every call that is not denied',
      async (label, _effect, overrides, live) => {
        const { hook, call, next, prompt } = setup(
          { allow: ['Write'], deny: ['Edit'], ...overrides },
          live,
        );
        for (const toolName of ['Bash', 'Write', 'Read', 'mcp__other__tool']) {
          await expect(hook(toolName)).resolves.toEqual(
            label === 'direct' ? {} : hookDecision('ask'),
          );
        }
        await expect(hook('Edit')).resolves.toEqual(hookDecision('deny'));

        await expect(call('Write')).resolves.toMatchObject({
          behavior: 'allow',
        });
        expect(next).not.toHaveBeenCalled();
        await call('Bash');
        expect(next).toHaveBeenCalledTimes(1);
        expect(prompt).not.toHaveBeenCalled();
      },
    );

    const NO_SURFACE =
      'this bot run has no interactive surface and cannot ask for approval';
    const throwing = () => {
      throw new Error('attendance store gone');
    };

    it.each<[string, { isAttended?: () => boolean }]>([
      ['nobody attends the run', { isAttended: () => false }],
      ['the attendance check is missing', {}],
      ['the attendance check throws', { isAttended: throwing }],
    ])(
      'the hook of a delegated ask bot denies a call that needs an answer when %s',
      async (_label, attendance) => {
        const { hook, onError } = setup(
          { allow: ['Write'], delegated: true, callerCap: cap() },
          'yolo',
          attendance,
        );
        for (const toolName of [
          'Bash',
          'mcp__other__tool',
          'AskUserQuestion',
          'ExitPlanMode',
        ]) {
          const output = await hook(toolName);
          expect(output).toEqual(hookDecision('deny'));
          expect(JSON.stringify(output)).toContain(toolName);
          expect(JSON.stringify(output)).toContain(NO_SURFACE);
        }
        expect(onError).toHaveBeenCalledTimes(
          attendance.isAttended === throwing ? 4 : 0,
        );
        // The bot's own rules allow these without an answer.
        for (const toolName of ['Read', 'Skill', 'Write']) {
          await expect(hook(toolName)).resolves.toEqual(hookDecision('ask'));
        }
      },
    );

    it('the hook checks attendance for the run of the call', async () => {
      const isAttended = jest.fn(() => true);
      const { hook } = setup({ delegated: true, callerCap: cap() }, 'yolo', {
        isAttended,
      });
      await expect(hook('Bash')).resolves.toEqual(hookDecision('ask'));
      expect(isAttended).toHaveBeenCalledWith({
        runId: 'run-1',
        routingId: 'tab-1',
        sessionId: expect.any(String),
      });
    });

    it('the hook denies a caller ask in an unattended run, allowed tools included', async () => {
      const { hook } = setup(
        { allow: ['Write'], delegated: true, callerCap: cap({ level: 'ask' }) },
        'yolo',
        { isAttended: () => false },
      );
      const output = await hook('Write');
      expect(output).toEqual(hookDecision('deny'));
      expect(JSON.stringify(output)).toContain(NO_SURFACE);
    });

    it('a direct bot hook gives no decision when nobody attends the run', async () => {
      const isAttended = jest.fn(() => false);
      const { hook } = setup({}, undefined, { isAttended });
      await expect(hook('Bash')).resolves.toEqual({});
      expect(isAttended).not.toHaveBeenCalled();
    });

    it('names the tool and the reason at both seams when the caller is unattended', async () => {
      const { hook, call, prompt } = setup(
        { delegated: true, callerCap: cap({ level: 'ask', attended: false }) },
        'yolo',
      );
      const output = await hook('Bash');
      expect(output).toEqual(hookDecision('deny'));
      for (const text of ['Bash', NO_SURFACE]) {
        expect(JSON.stringify(output)).toContain(text);
        await expect(call('Bash')).resolves.toMatchObject({
          behavior: 'deny',
          message: expect.stringContaining(text),
        });
      }
      expect(prompt).not.toHaveBeenCalled();
    });

    const autoEditPolicy = {
      delegated: true,
      mode: 'auto',
      initialLevel: 'ask',
      callerCap: cap({ level: 'auto-edit' }),
    } as const;

    it.each(['Edit', 'Write', 'NotebookEdit'])(
      'lets an automatic bot use %s under an auto-edit cap without a prompt',
      async (tool) => {
        const { hook, call, next, prompt } = setup(
          autoEditPolicy,
          'auto-edit',
          { isAttended: () => false },
        );
        await expect(hook(tool)).resolves.toEqual(hookDecision('ask'));
        await expect(call(tool)).resolves.toMatchObject({ behavior: 'allow' });
        expect(next).not.toHaveBeenCalled();
        expect(prompt).not.toHaveBeenCalled();
      },
    );

    it('retains caller prompts and denials under an auto-edit cap', async () => {
      const shell = setup(autoEditPolicy, 'yolo');
      await expect(shell.hook('Bash')).resolves.toEqual(hookDecision('ask'));
      await shell.call('Bash');
      expect(shell.prompt).toHaveBeenCalledTimes(1);

      const ask = setup(autoEditPolicy, 'ask');
      await expect(ask.hook('Edit')).resolves.toEqual(hookDecision('ask'));
      await ask.call('Edit');
      expect(ask.prompt).toHaveBeenCalledTimes(1);

      for (const denied of [
        setup(autoEditPolicy, 'plan'),
        setup({ ...autoEditPolicy, deny: ['Edit'] }, 'auto-edit'),
        setup({ ...autoEditPolicy, hostDeny: ['Edit'] }, 'auto-edit'),
      ]) {
        await expect(denied.hook('Edit')).resolves.toEqual(
          hookDecision('deny'),
        );
        await expect(denied.call('Edit')).resolves.toMatchObject({
          behavior: 'deny',
        });
        expect(denied.prompt).not.toHaveBeenCalled();
      }
    });

    it('a full-auto bot without a caller ask gives no hook decision', async () => {
      const fullAuto = { mode: 'auto', initialLevel: 'yolo' } as const;
      await expect(setup(fullAuto).hook('Bash')).resolves.toEqual({});
      await expect(
        setup({ ...fullAuto, delegated: true, callerCap: cap() }, 'yolo').hook(
          'Bash',
        ),
      ).resolves.toEqual({});
    });

    it.each<
      [string, Partial<BotRunPolicySnapshot>, BotCallerLevel | undefined]
    >([
      ['direct', {}, undefined],
      ['delegated', { delegated: true, callerCap: cap() }, 'yolo'],
    ])(
      'a %s deny-mode bot keeps its denials at both seams',
      async (label, overrides, live) => {
        const { hook, call, next } = setup(
          { mode: 'deny', allow: ['Write'], ...overrides },
          live,
        );
        await expect(hook('Bash')).resolves.toEqual(hookDecision('deny'));
        await expect(call('Bash')).resolves.toMatchObject({ behavior: 'deny' });
        await expect(hook('Write')).resolves.toEqual(
          label === 'direct' ? {} : hookDecision('ask'),
        );
        await expect(call('Write')).resolves.toMatchObject({
          behavior: 'allow',
        });
        expect(next).not.toHaveBeenCalled();
      },
    );

    it.each<[string, BotCallerLevel, BotCallerLevel]>([
      ['stored', 'ask', 'yolo'],
      ['live', 'yolo', 'ask'],
    ])(
      'a full-auto bot under a %s caller ask prompts when attended and denies when not',
      async (_label, stored, live) => {
        const policyFor = (attended: boolean) =>
          ({
            mode: 'auto',
            initialLevel: 'yolo',
            delegated: true,
            callerCap: cap({ level: stored, attended }),
          }) as const;

        const attended = setup(policyFor(true), live);
        await expect(attended.hook('Bash')).resolves.toEqual(
          hookDecision('ask'),
        );
        await attended.call('Bash');
        expect(attended.prompt).toHaveBeenCalledTimes(1);
        expect(attended.next).not.toHaveBeenCalled();

        const unattended = setup(policyFor(false), live);
        await expect(unattended.hook('Bash')).resolves.toEqual(
          hookDecision('deny'),
        );
        await expect(unattended.call('Bash')).resolves.toMatchObject({
          behavior: 'deny',
        });
        expect(unattended.prompt).not.toHaveBeenCalled();
      },
    );
  });

  it('passes hookInput.session_id when getIds().sessionId is absent and fails closed on throw', async () => {
    const lookupSpy = jest.fn((): BotRunPolicyLookup => ({ kind: 'none' }));
    const onError = jest.fn();
    const gate = createBotRunPolicyGate({
      provider: { lookup: lookupSpy },
      getIds: () => ({ routingId: 'tab-1' }),
      onError,
    });
    const hook = gate.hookMatcher.hooks[0] as HookCallback;
    const signal = new AbortController().signal;

    const denied = await hook(
      preToolUseInput('Read', { session_id: 'sdk-99' }),
      'tu-1',
      { signal },
    );
    expect(lookupSpy).toHaveBeenCalledWith({
      routingId: 'tab-1',
      sessionId: 'sdk-99',
    });
    expect(denied).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: BOT_POLICY_INACTIVE_DENY_MESSAGE,
      },
    });

    const throwingGate = createBotRunPolicyGate({
      provider: makeProvider({ kind: 'none' }),
      getIds: () => {
        throw new Error('ids crashed');
      },
      onError,
    });
    const throwingHook = throwingGate.hookMatcher.hooks[0] as HookCallback;
    await expect(
      throwingHook(preToolUseInput('Read'), 'tu-2', { signal }),
    ).resolves.toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: BOT_POLICY_ERROR_DENY_MESSAGE,
      },
    });
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 'Read');
  });

  it('delegates canUseTool to next on no-decision and fails closed without next', async () => {
    const provider = makeProvider({
      kind: 'active',
      botId: 'bot-1',
      runId: 'run-1',
      policy: makePolicy({ mode: 'ask', allow: ['Write'], deny: ['Bash'] }),
    });
    const next = jest.fn<ReturnType<CanUseTool>, Parameters<CanUseTool>>(
      async (_tool, input): Promise<PermissionResult> => ({
        behavior: 'allow',
        updatedInput: input,
      }),
    );
    const gate = createBotRunPolicyGate({
      provider,
      getIds: () => ({ routingId: 'tab-1' }),
      next,
    });
    const ctx = {
      signal: new AbortController().signal,
      toolUseID: 'tu-1',
    } as Parameters<CanUseTool>[2];

    await expect(
      gate.canUseTool('Bash', { command: 'ls' }, ctx),
    ).resolves.toMatchObject({ behavior: 'deny' });
    expect(next).not.toHaveBeenCalled();

    await expect(
      gate.canUseTool('Write', { file_path: 'a.ts' }, ctx),
    ).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { file_path: 'a.ts' },
    });
    expect(next).not.toHaveBeenCalled();

    await expect(
      gate.canUseTool('Edit', { file_path: 'a.ts' }, ctx),
    ).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { file_path: 'a.ts' },
    });
    expect(next).toHaveBeenCalledTimes(1);

    const noNextGate = createBotRunPolicyGate({
      provider,
      getIds: () => ({ routingId: 'tab-1' }),
    });
    await expect(
      noNextGate.canUseTool('Edit', { file_path: 'a.ts' }, ctx),
    ).resolves.toEqual({
      behavior: 'deny',
      message: BOT_POLICY_NO_NEXT_CALLBACK_DENY_MESSAGE,
      interrupt: false,
    });
  });

  it('denies Task and Agent on both hookMatcher and canUseTool with empty or explicitly allowing bot policy, while passing ordinary sessions through', async () => {
    const signal = new AbortController().signal;
    const ctx = { signal, toolUseID: 'tu-sub' } as Parameters<CanUseTool>[2];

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
    ]) {
      const next = jest.fn<ReturnType<CanUseTool>, Parameters<CanUseTool>>(
        async (_tool, input): Promise<PermissionResult> => ({
          behavior: 'allow',
          updatedInput: input,
        }),
      );
      const gate = createBotRunPolicyGate({
        provider: makeProvider({
          kind: 'active',
          botId: 'bot-1',
          runId: 'run-1',
          policy,
        }),
        getIds: () => ({ routingId: 'tab-1' }),
        next,
      });
      const hook = gate.hookMatcher.hooks[0] as HookCallback;

      for (const toolName of ['Task', 'Agent'] as const) {
        await expect(
          hook(preToolUseInput(toolName), `tu-${toolName}`, { signal }),
        ).resolves.toEqual({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: expect.stringContaining(toolName),
          },
        });
        await expect(
          gate.canUseTool(toolName, { prompt: 'sub' }, ctx),
        ).resolves.toMatchObject({ behavior: 'deny' });
      }
      expect(next).not.toHaveBeenCalled();
    }

    // Ordinary (non-bot) session remains pass-through at both seams.
    const ordinaryNext = jest.fn<
      ReturnType<CanUseTool>,
      Parameters<CanUseTool>
    >(async (_tool, input): Promise<PermissionResult> => ({
      behavior: 'allow',
      updatedInput: input,
    }));
    const ordinaryGate = createBotRunPolicyGate({
      provider: makeProvider({ kind: 'none' }),
      getIds: () => ({ routingId: 'ordinary-tab' }),
      isBotSession: false,
      next: ordinaryNext,
    });
    const ordinaryHook = ordinaryGate.hookMatcher.hooks[0] as HookCallback;

    await expect(
      ordinaryHook(preToolUseInput('Task'), 'tu-ord-1', { signal }),
    ).resolves.toEqual({});
    await expect(
      ordinaryHook(preToolUseInput('Agent'), 'tu-ord-2', { signal }),
    ).resolves.toEqual({});
    await expect(
      ordinaryGate.canUseTool('Task', { prompt: 'ok' }, ctx),
    ).resolves.toEqual({ behavior: 'allow', updatedInput: { prompt: 'ok' } });
    expect(ordinaryNext).toHaveBeenCalledTimes(1);
  });

  it('enforces summary noTools=true before safe-tool, AskUserQuestion, and allow exceptions at both seams', async () => {
    const next = jest.fn<ReturnType<CanUseTool>, Parameters<CanUseTool>>(
      async (_tool, input): Promise<PermissionResult> => ({
        behavior: 'allow',
        updatedInput: input,
      }),
    );
    const policy = makePolicy({
      mode: 'deny',
      initialLevel: 'ask',
      allow: ['Read', 'Write', 'AskUserQuestion'],
      deny: ['Bash'],
      noTools: true,
    });
    const gate = createBotRunPolicyGate({
      provider: makeProvider({
        kind: 'active',
        botId: 'bot-1',
        runId: 'run-summary',
        policy,
      }),
      getIds: () => ({ routingId: 'tab-1', sessionId: 'sdk-1' }),
      next,
    });
    const hook = gate.hookMatcher.hooks[0] as HookCallback;
    const signal = new AbortController().signal;
    const ctx = { signal, toolUseID: 'tu-1', requestId: 'req-1' };

    for (const toolName of ['Read', 'AskUserQuestion', 'Write', 'TaskStop']) {
      await expect(
        hook(preToolUseInput(toolName), `tu-sum-${toolName}`, { signal }),
      ).resolves.toEqual({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: expect.stringContaining(toolName),
        },
      });
      await expect(gate.canUseTool(toolName, {}, ctx)).resolves.toMatchObject({
        behavior: 'deny',
      });
    }
    expect(next).not.toHaveBeenCalled();

    // Ordinary deny-mode run without noTools still permits safe tools and AskUserQuestion.
    const ordinaryBotProvider = makeProvider({
      kind: 'active',
      botId: 'bot-1',
      runId: 'run-ordinary',
      policy: makePolicy({
        mode: 'deny',
        initialLevel: 'ask',
        allow: ['Write'],
      }),
    });
    expect(
      decideBotToolCall({
        provider: ordinaryBotProvider,
        ids: { routingId: 'tab-1' },
        toolName: 'Read',
        seam: 'can-use-tool',
      }).outcome,
    ).toBe('no-decision');
    expect(
      decideBotToolCall({
        provider: ordinaryBotProvider,
        ids: { routingId: 'tab-1' },
        toolName: 'AskUserQuestion',
        seam: 'can-use-tool',
      }).outcome,
    ).toBe('no-decision');
  });

  describe('Monitor and background shell prohibitions (R4)', () => {
    it('denies Monitor and background Bash/PowerShell at both seams even when allow-listed', async () => {
      const next = jest.fn(
        async (_name: string, input: Record<string, unknown>) => ({
          behavior: 'allow' as const,
          updatedInput: input,
        }),
      );
      const policy = makePolicy({
        mode: 'auto',
        initialLevel: 'yolo',
        allow: ['Monitor', 'Bash', 'PowerShell'],
      });
      const gate = createBotRunPolicyGate({
        provider: makeProvider({
          kind: 'active',
          botId: 'bot-1',
          runId: 'run-r4',
          policy,
        }),
        getIds: () => ({ routingId: 'tab-1', sessionId: 'sdk-1' }),
        next,
      });
      const hook = gate.hookMatcher.hooks[0] as HookCallback;
      const signal = new AbortController().signal;
      const ctx = { signal, toolUseID: 'tu-r4', requestId: 'req-r4' };

      await expect(
        hook(
          {
            ...preToolUseInput('Monitor'),
            tool_input: { command: 'watch' },
          } as unknown as HookInput,
          'tu-mon',
          { signal },
        ),
      ).resolves.toMatchObject({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
        },
      });
      await expect(
        gate.canUseTool('Monitor', { command: 'watch' }, ctx),
      ).resolves.toMatchObject({ behavior: 'deny' });

      for (const [toolName, flag] of ['Bash', 'PowerShell'].flatMap((name) =>
        [true, 'true', ' TRUE ', 1, 'yes'].map(
          (value) => [name, value] as const,
        ),
      )) {
        const bgInput = { command: 'sleep 10', run_in_background: flag };
        await expect(
          hook(
            {
              ...preToolUseInput(toolName),
              tool_input: bgInput,
            } as unknown as HookInput,
            `tu-bg-${toolName}-${String(flag)}`,
            { signal },
          ),
        ).resolves.toMatchObject({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: expect.stringContaining(
              'run_in_background=true',
            ),
          },
        });
        await expect(
          gate.canUseTool(toolName, bgInput, ctx),
        ).resolves.toMatchObject({
          behavior: 'deny',
          message: expect.stringContaining('run_in_background=true'),
        });
      }
      expect(next).not.toHaveBeenCalled();

      // A foreground flag follows plain bot rules at both seams.
      for (const flag of [false, 'false', ' False ', undefined]) {
        const fgInput = { command: 'ls', run_in_background: flag };
        const fgDecision = await gate.canUseTool('Bash', fgInput, ctx);
        expect(fgDecision?.behavior).not.toBe('deny');
        expect(
          decideBotToolCall({
            provider: makeProvider({
              kind: 'active',
              botId: 'bot-1',
              runId: 'run-r4',
              policy,
            }),
            ids: { routingId: 'tab-1' },
            toolName: 'Bash',
            toolInput: fgInput,
            seam: 'pre-tool-use',
          }).outcome,
        ).not.toBe('deny');
      }

      // Plain Bash and missing/non-object inputs follow plain bot rules.
      expect(
        decideBotToolCall({
          provider: makeProvider({
            kind: 'active',
            botId: 'bot-1',
            runId: 'run-r4',
            policy,
          }),
          ids: { routingId: 'tab-1' },
          toolName: 'Bash',
          toolInput: { command: 'ls' },
          seam: 'can-use-tool',
        }).outcome,
      ).toBe('allow');
      expect(
        decideBotToolCall({
          provider: makeProvider({
            kind: 'active',
            botId: 'bot-1',
            runId: 'run-r4',
            policy,
          }),
          ids: { routingId: 'tab-1' },
          toolName: 'Bash',
          toolInput: 'not-an-object',
          seam: 'can-use-tool',
        }).outcome,
      ).toBe('allow');
      expect(
        decideBotToolCall({
          provider: makeProvider({
            kind: 'active',
            botId: 'bot-1',
            runId: 'run-r4',
            policy,
          }),
          ids: { routingId: 'tab-1' },
          toolName: 'Bash',
          seam: 'can-use-tool',
        }).outcome,
      ).toBe('allow');
    });
  });
});

describe('delegated caller limits', () => {
  const callerCap: BotCallerCap = {
    callerSessionId: 'caller',
    level: 'yolo',
    deny: [],
    attended: true,
  };
  const policy = makePolicy({
    mode: 'deny',
    allow: ['Bash'],
    delegated: true,
    callerCap,
  });

  it.each(['can-use-tool', 'pre-tool-use'] as const)(
    '%s enforces both policies',
    (seam) => {
      const live = { ...callerCap };
      const current = jest.fn(() => live);
      const decide = (
        overrides: Partial<BotRunPolicySnapshot> = {},
        toolName = 'Bash',
      ) =>
        decideBotToolCall({
          provider: makeProvider({
            kind: 'active',
            botId: 'bot',
            runId: 'run',
            policy: { ...policy, ...overrides },
          }),
          callerCapProvider: { current },
          ids: {},
          toolName,
          seam,
        }).outcome;
      const allow = seam === 'can-use-tool' ? 'allow' : 'ask';
      expect(decide()).toBe(allow);
      expect(current).toHaveBeenCalledWith(callerCap.callerSessionId);
      expect(decide({ deny: ['Bash'] })).toBe('deny');
      expect(decide({ available: [] })).toBe('deny');
      expect(decide({ available: ['Bash'] })).toBe(allow);
      expect(decide({ available: null })).toBe(allow);
      expect(decide({ callerCap: { ...callerCap, deny: ['Bash'] } })).toBe(
        'deny',
      );
      live.deny = ['Bash'];
      expect(decide()).toBe('deny');
      live.deny = [];
      live.level = 'ask';
      expect(decide()).toBe('ask');
      expect(decide({ allow: [] })).toBe('deny');
      expect(decide({ callerCap: { ...callerCap, attended: false } })).toBe(
        'deny',
      );
      expect(decide({ mode: 'auto', initialLevel: 'yolo' })).toBe('ask');
      live.level = 'plan';
      expect(decide()).toBe('deny');
      expect(decide({}, 'Read')).toBe(
        seam === 'can-use-tool' ? 'no-decision' : 'ask',
      );
      live.level = 'yolo';
      expect(
        decide({
          delegated: false,
          callerCap: { ...callerCap, level: 'ask' },
        }),
      ).toBe('ask');
      expect(decide({ callerCap: { ...callerCap, level: 'plan' } })).toBe(
        'deny',
      );
      expect(decide({ callerCap: undefined })).toBe('deny');
      expect(decide({ callerCap: undefined }, 'Read')).toBe('deny');
    },
  );

  it('fails closed on ask without a prompt handler even if next allows', async () => {
    const gate = createBotRunPolicyGate({
      provider: makeProvider({
        kind: 'active',
        botId: 'bot',
        runId: 'run',
        policy,
      }),
      getIds: () => ({}),
      callerCapProvider: { current: () => ({ level: 'ask', deny: [] }) },
      next: jest.fn().mockResolvedValue({ behavior: 'allow' }),
    });
    await expect(
      gate.canUseTool(
        'Bash',
        {},
        {
          signal: new AbortController().signal,
          toolUseID: 'shell',
          requestId: 'shell',
        },
      ),
    ).resolves.toMatchObject({ behavior: 'deny' });
  });

  it.each<[string, CallerCapProvider | undefined]>([
    ['missing', undefined],
    ['gone', { current: () => undefined }],
    [
      'unreadable',
      {
        current: () => {
          throw new Error('offline');
        },
      },
    ],
    [
      'invalid',
      { current: () => ({ level: 'unknown' as BotCallerLevel, deny: [] }) },
    ],
  ])(
    'blocks even reads at both seams when caller is %s',
    async (_, callerCapProvider) => {
      const gate = createBotRunPolicyGate({
        provider: makeProvider({
          kind: 'active',
          botId: 'bot',
          runId: 'run',
          policy,
        }),
        getIds: () => ({}),
        callerCapProvider,
        next: jest.fn().mockResolvedValue({ behavior: 'allow' }),
      });
      const signal = new AbortController().signal;
      await expect(
        gate.hookMatcher.hooks[0](preToolUseInput('Read'), 'read', { signal }),
      ).resolves.toMatchObject({
        hookSpecificOutput: { permissionDecision: 'deny' },
      });
      await expect(
        gate.canUseTool(
          'Read',
          {},
          { signal, toolUseID: 'read', requestId: 'read' },
        ),
      ).resolves.toMatchObject({ behavior: 'deny' });
    },
  );
});
