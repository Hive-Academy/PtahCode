/**
 * SdkQueryOptionsBuilder — bot session policy, hook order, disallowedTools,
 * permission mode clamping, and bot-owned memory wiring (Bots phase 2b, B3b).
 */
import 'reflect-metadata';
import { container } from 'tsyringe';
import {
  MEMORY_CONTRACT_TOKENS,
  MemoryOwnershipError,
  createAdmittedBotAccess,
  type IMemoryOwnerResolver,
} from '@ptah-extension/memory-contracts';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  AISessionConfig,
  AuthEnv,
  BotRunPolicySnapshot,
} from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { fakeProviderEnvResolver } from '../auth/testing/fake-provider-env-resolver';
import { BOT_HOST_DENIED_TOOLS } from '../permission/bot-host-denied-tools';
import type {
  BotRunPolicyLookup,
  BotRunPolicyProvider,
} from '../permission/bot-run-policy.provider';
import type { SessionMetadataStore } from '../session-metadata-store';
import type { BotRunAttendancePort } from '../permission/bot-run-attendance.port';
import type { CallerCapProvider } from '../permission/caller-cap.provider';
import type {
  HookEvent,
  HookCallbackMatcher,
  HookInput,
} from '../types/sdk-types/claude-sdk.types';
import {
  BotPolicyUnavailableError,
  SdkQueryOptionsBuilder,
  type QueryConfig,
} from './sdk-query-options-builder';

const TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SESSION_ID = '11111111-2222-4333-8444-555555555555';
const WORKSPACE = '/workspace/bot-test';
const BOT_ID = 'bot-1';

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

function emptyStream() {
  return (async function* () {
    // Intentionally empty.
  })();
}

function makeHookMock() {
  return {
    createHooks: jest
      .fn()
      .mockReturnValue({} as Partial<Record<HookEvent, HookCallbackMatcher[]>>),
  };
}

function makeBuilder(
  options: {
    botRunPolicies?: BotRunPolicyProvider;
    callerCapProvider?: CallerCapProvider;
    botRunAttendance?: BotRunAttendancePort;
    storedBotId?: string;
    memoryOwnerResolver?: IMemoryOwnerResolver;
    omitMemoryOwnerResolver?: boolean;
    preExistingPreToolUse?: HookCallbackMatcher[];
    permissionCallback?: jest.Mock;
  } = {},
) {
  const logger = createMockLogger();
  const permissionCallback =
    options.permissionCallback ??
    jest.fn().mockResolvedValue({ behavior: 'allow', updatedInput: {} });
  const permissionHandler = {
    createCallback: jest.fn().mockReturnValue(permissionCallback),
    holdPageQuestions: jest.fn().mockReturnValue(jest.fn()),
    budgetSendMessageRefusal: jest.fn().mockReturnValue(undefined),
    budgetToolDenial: jest.fn().mockResolvedValue(undefined),
    logBudgetSendMessageHookDenial: jest.fn(),
  };

  const subagentHookHandler = {
    createHooks: jest.fn().mockReturnValue({
      ...(options.preExistingPreToolUse
        ? { PreToolUse: options.preExistingPreToolUse }
        : {}),
    }),
  };

  const compactionConfigProvider = {
    getConfig: jest.fn().mockReturnValue({
      enabled: false,
      contextTokenThreshold: 100_000,
    }),
  };

  const authEnv: AuthEnv = {};
  const modelService = {
    resolveModelId: jest.fn((m: string) => m || 'claude-sonnet-4'),
  };

  const memoryPromptInjector = {
    buildBlock: jest.fn().mockResolvedValue('ORDINARY RECALL'),
    buildSessionStartBlock: jest.fn().mockResolvedValue('ORDINARY START'),
    buildCorpusBlock: jest.fn().mockResolvedValue('ORDINARY CORPUS'),
    buildBotBlock: jest.fn().mockResolvedValue('BOT RECALL'),
    buildBotSessionStartBlock: jest.fn().mockResolvedValue('BOT START'),
  };

  const metadataStore = {
    get: jest.fn().mockResolvedValue(
      options.storedBotId
        ? {
            sessionId: SESSION_ID,
            name: 'Bot session',
            workspaceId: WORKSPACE,
            createdAt: 1,
            lastActiveAt: 1,
            totalCost: 0,
            totalTokens: { input: 0, output: 0 },
            botId: options.storedBotId,
          }
        : null,
    ),
  } as unknown as Pick<SessionMetadataStore, 'get'>;

  const access = createAdmittedBotAccess({
    principalBotId: BOT_ID,
    partition: { kind: 'owned', ownerBotId: BOT_ID, root: WORKSPACE },
    runRoot: WORKSPACE,
  });

  const memoryOwnerResolver: IMemoryOwnerResolver | undefined =
    options.omitMemoryOwnerResolver
      ? undefined
      : (options.memoryOwnerResolver ?? {
          resolveForSession: jest.fn().mockReturnValue({ kind: 'bot', access }),
        });

  const ctor = SdkQueryOptionsBuilder as unknown as new (
    ...args: unknown[]
  ) => SdkQueryOptionsBuilder;

  const mcpCallerCredentials = {
    issue: jest.fn().mockReturnValue('test-token'),
    revokeSubject: jest.fn(),
  };

  const builder = new ctor(
    logger as unknown as Logger,
    permissionHandler,
    subagentHookHandler,
    compactionConfigProvider,
    makeHookMock(),
    makeHookMock(),
    fakeProviderEnvResolver(authEnv),
    modelService,
    memoryPromptInjector,
    makeHookMock(),
    makeHookMock(),
    makeHookMock(),
    makeHookMock(),
    makeHookMock(),
    makeHookMock(),
    makeHookMock(),
    makeHookMock(),
    makeHookMock(),
    makeHookMock(),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    mcpCallerCredentials,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    options.botRunPolicies,
    metadataStore,
    memoryOwnerResolver,
    undefined,
    options.callerCapProvider,
    options.botRunAttendance,
  );

  return {
    builder,
    logger,
    permissionHandler,
    permissionCallback,
    subagentHookHandler,
    memoryPromptInjector,
    metadataStore,
    memoryOwnerResolver,
    mcpCallerCredentials,
    access,
  };
}

function activeProvider(
  policy: BotRunPolicySnapshot = makePolicy(),
  botId = BOT_ID,
): BotRunPolicyProvider {
  return {
    lookup: jest.fn((): BotRunPolicyLookup => ({
      kind: 'active',
      botId,
      runId: 'run-1',
      policy,
    })),
  };
}

async function runPreToolUseHook(
  result: QueryConfig,
  index: number,
  toolName: string,
) {
  const matcher = result.options.hooks?.PreToolUse?.[index];
  if (!matcher) throw new Error(`Missing PreToolUse matcher at ${index}`);
  const hook = matcher.hooks[0];
  return hook(
    {
      hook_event_name: 'PreToolUse',
      session_id: SESSION_ID,
      tool_name: toolName,
      tool_input: {},
      tool_use_id: `tu-${toolName}`,
    } as unknown as HookInput,
    `tu-${toolName}`,
    { signal: new AbortController().signal },
  );
}

describe('SdkQueryOptionsBuilder — bot policy & memory wiring', () => {
  afterEach(() => {
    container.clearInstances();
  });

  describe('start/resume lookup table', () => {
    it.each<
      [
        string,
        BotRunPolicyLookup | undefined,
        string | undefined,
        string | undefined,
      ]
    >([
      ['none + config botId', { kind: 'none' }, BOT_ID, undefined],
      [
        'unavailable + config botId',
        { kind: 'unavailable', reason: 'sqlite busy' },
        BOT_ID,
        undefined,
      ],
      ['missing provider + config botId', undefined, BOT_ID, undefined],
      ['none + stored botId marker', { kind: 'none' }, undefined, BOT_ID],
      [
        'unavailable + stored botId marker',
        { kind: 'unavailable', reason: 'sqlite busy' },
        undefined,
        BOT_ID,
      ],
      [
        'refused + botId',
        { kind: 'refused', reason: 'superseded' },
        BOT_ID,
        undefined,
      ],
      [
        'refused without botId',
        { kind: 'refused', reason: 'dead bot' },
        undefined,
        undefined,
      ],
    ])(
      'refuses %s with BOT_POLICY_UNAVAILABLE',
      async (_label, lookup, configBotId, storedBotId) => {
        const provider: BotRunPolicyProvider | undefined = lookup
          ? { lookup: jest.fn(() => lookup) }
          : undefined;
        const { builder, memoryPromptInjector } = makeBuilder({
          botRunPolicies: provider,
          storedBotId,
        });

        let caught: unknown;
        try {
          await builder.build({
            userMessageStream: emptyStream(),
            abortController: new AbortController(),
            sessionId: storedBotId ? SESSION_ID : TAB_ID,
            resumeSessionId: storedBotId ? SESSION_ID : undefined,
            sessionConfig: {
              model: 'claude-sonnet-4',
              projectPath: WORKSPACE,
              tabId: TAB_ID,
              ...(configBotId ? { botId: configBotId } : {}),
            } as AISessionConfig,
          });
        } catch (err) {
          caught = err;
        }

        expect(caught).toBeInstanceOf(BotPolicyUnavailableError);
        expect((caught as { code?: string }).code).toBe(
          'BOT_POLICY_UNAVAILABLE',
        );
        expect(
          memoryPromptInjector.buildSessionStartBlock,
        ).not.toHaveBeenCalled();
        expect(memoryPromptInjector.buildBlock).not.toHaveBeenCalled();
      },
    );

    it('warns and continues as ordinary session with isBotSession=false when unavailable without botId', async () => {
      const provider: BotRunPolicyProvider = {
        lookup: jest.fn(() => ({
          kind: 'unavailable',
          reason: 'db unavailable',
        })),
      };
      const { builder, logger, permissionHandler, memoryPromptInjector } =
        makeBuilder({ botRunPolicies: provider });

      const result = await builder.build({
        userMessageStream: emptyStream(),
        abortController: new AbortController(),
        sessionId: TAB_ID,
        initialUserQuery: 'Explain the ordinary chat workspace',
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: WORKSPACE,
          tabId: TAB_ID,
        },
      });

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('unavailable'),
        expect.objectContaining({ reason: 'db unavailable' }),
      );
      expect(permissionHandler.createCallback).toHaveBeenCalledWith(
        TAB_ID,
        undefined,
        TAB_ID,
        undefined,
        TAB_ID,
        undefined,
        undefined,
        false,
      );
      expect(memoryPromptInjector.buildSessionStartBlock).toHaveBeenCalledWith(
        WORKSPACE,
      );
      expect(memoryPromptInjector.buildBlock).toHaveBeenCalledWith(
        'Explain the ordinary chat workspace',
        WORKSPACE,
      );
      expect(
        memoryPromptInjector.buildBotSessionStartBlock,
      ).not.toHaveBeenCalled();
      expect(memoryPromptInjector.buildBotBlock).not.toHaveBeenCalled();
      expect(result.botInitialLevel).toBeUndefined();
    });

    it('leaves ordinary sessions unchanged when lookup is none without botId', async () => {
      const {
        builder,
        permissionHandler,
        memoryPromptInjector,
        subagentHookHandler,
      } = makeBuilder({
        botRunPolicies: { lookup: jest.fn(() => ({ kind: 'none' })) },
      });

      const result = await builder.build({
        userMessageStream: emptyStream(),
        abortController: new AbortController(),
        sessionId: TAB_ID,
        initialUserQuery: 'Ordinary question for session',
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: WORKSPACE,
          tabId: TAB_ID,
        },
      });

      expect(permissionHandler.createCallback).toHaveBeenCalledWith(
        TAB_ID,
        undefined,
        TAB_ID,
        undefined,
        TAB_ID,
        undefined,
        undefined,
        false,
      );
      // `Workflow` is default-off for all sessions via `CLAUDE_BUILTIN_TOOL_IDS`;
      // every bot-only host denial stays absent for ordinary sessions.
      for (const denied of BOT_HOST_DENIED_TOOLS) {
        if (denied === 'Workflow') continue;
        expect(result.options.disallowedTools).not.toContain(denied);
      }
      expect(result.options.disallowedTools).not.toContain('Task');
      expect(result.options.disallowedTools).not.toContain('Agent');
      expect(subagentHookHandler.createHooks).toHaveBeenCalledWith(
        WORKSPACE,
        TAB_ID,
        undefined,
        { memoryContext: true },
      );
      expect(memoryPromptInjector.buildSessionStartBlock).toHaveBeenCalled();
      expect(
        memoryPromptInjector.buildBotSessionStartBlock,
      ).not.toHaveBeenCalled();
    });

    it('leaves hosts without a bot provider untouched (6 createCallback args)', async () => {
      const { builder, permissionHandler } = makeBuilder({
        botRunPolicies: undefined,
      });

      await builder.build({
        userMessageStream: emptyStream(),
        abortController: new AbortController(),
        sessionId: TAB_ID,
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: WORKSPACE,
          tabId: TAB_ID,
        },
      });

      expect(permissionHandler.createCallback).toHaveBeenCalledWith(
        TAB_ID,
        undefined,
        TAB_ID,
        undefined,
        TAB_ID,
        undefined,
      );
    });
  });

  describe('active bot session enforcement', () => {
    it('places bot PreToolUse hook FIRST ahead of every other hook including command-center and subagent hooks', async () => {
      const preExistingHook: HookCallbackMatcher = {
        matcher: 'Read',
        hooks: [jest.fn().mockResolvedValue({})],
      };
      const { builder, permissionHandler } = makeBuilder({
        botRunPolicies: activeProvider(
          makePolicy({ mode: 'auto', initialLevel: 'yolo', deny: ['Bash'] }),
        ),
        preExistingPreToolUse: [preExistingHook],
      });

      const result = await builder.build({
        userMessageStream: emptyStream(),
        abortController: new AbortController(),
        sessionId: TAB_ID,
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: WORKSPACE,
          tabId: TAB_ID,
          botId: BOT_ID,
          sessionRole: 'command-center',
        },
      });

      expect(permissionHandler.createCallback).toHaveBeenCalledWith(
        TAB_ID,
        undefined,
        TAB_ID,
        undefined,
        TAB_ID,
        undefined,
        undefined,
        true,
      );

      const preHooks = result.options.hooks?.PreToolUse ?? [];
      expect(preHooks.length).toBeGreaterThan(2);
      // Index 0 is matcher-less bot policy hook.
      expect(preHooks[0]?.matcher).toBeUndefined();
      expect(preHooks[preHooks.length - 1]).toBe(preExistingHook);

      const deniedOutput = await runPreToolUseHook(result, 0, 'Bash');
      expect(deniedOutput).toMatchObject({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
        },
      });

      const hostDeniedOutput = await runPreToolUseHook(
        result,
        0,
        'mcp__ptah__ptah_agent_spawn',
      );
      expect(hostDeniedOutput).toMatchObject({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
        },
      });
    });

    it('appends BOT_HOST_DENIED_TOOLS and policy.deny to disallowedTools and enforces canUseTool deny', async () => {
      const { builder, permissionCallback } = makeBuilder({
        botRunPolicies: activeProvider(
          makePolicy({
            mode: 'auto',
            initialLevel: 'yolo',
            deny: ['Bash', 'mcp__ptah__write_note'],
          }),
        ),
      });

      const result = await builder.build({
        userMessageStream: emptyStream(),
        abortController: new AbortController(),
        sessionId: TAB_ID,
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: WORKSPACE,
          tabId: TAB_ID,
          botId: BOT_ID,
        },
      });

      for (const tool of BOT_HOST_DENIED_TOOLS) {
        expect(result.options.disallowedTools).toContain(tool);
      }
      expect(result.options.disallowedTools).toContain('Bash');
      expect(result.options.disallowedTools).toContain('mcp__ptah__write_note');

      const decision = await result.options.canUseTool?.(
        'Bash',
        {},
        {
          signal: new AbortController().signal,
          toolUseID: 'tu-1',
          requestId: 'req-tu-1',
        },
      );
      expect(decision).toMatchObject({ behavior: 'deny' });
      expect(permissionCallback).not.toHaveBeenCalled();
    });

    it.each<[string, Partial<BotRunPolicySnapshot>]>([
      [
        'empty tool lists in default ask mode',
        { mode: 'ask', initialLevel: 'ask', allow: [], deny: [], hostDeny: [] },
      ],
      [
        'explicit allow entries for delegation, messaging, scheduling, and agent inspection tools',
        {
          mode: 'auto',
          initialLevel: 'yolo',
          allow: [
            'Task',
            'Agent',
            'SendMessage',
            'Workflow',
            'ScheduleWakeup',
            'mcp__ptah__ptah_agent_status',
            'mcp__ptah__ptah_agent_read',
            'mcp__ptah__agent_status',
            'mcp__ptah__agent_read',
          ],
          deny: [],
          hostDeny: [],
        },
      ],
    ])(
      'blocks host-denied delegation, messaging, scheduling, and cross-session read tools in disallowedTools and both runtime seams with %s',
      async (_label, overrides) => {
        const { builder, permissionCallback } = makeBuilder({
          botRunPolicies: activeProvider(makePolicy(overrides)),
        });

        const result = await builder.build({
          userMessageStream: emptyStream(),
          abortController: new AbortController(),
          sessionId: TAB_ID,
          sessionConfig: {
            model: 'claude-sonnet-4',
            projectPath: WORKSPACE,
            tabId: TAB_ID,
            botId: BOT_ID,
          },
        });

        const blockedTools = [
          'Task',
          'Agent',
          'SendMessage',
          'Workflow',
          'ScheduleWakeup',
          'mcp__ptah__ptah_agent_status',
          'mcp__ptah__ptah_agent_read',
          'mcp__ptah__agent_status',
          'mcp__ptah__agent_read',
        ] as const;

        for (const toolName of blockedTools) {
          expect(result.options.disallowedTools).toContain(toolName);
          const hookOut = await runPreToolUseHook(result, 0, toolName);
          expect(hookOut).toMatchObject({
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
            },
          });

          const decision = await result.options.canUseTool?.(
            toolName,
            { prompt: 'subagent' },
            {
              signal: new AbortController().signal,
              toolUseID: `tu-${toolName}`,
              requestId: `req-${toolName}`,
            },
          );
          expect(decision).toMatchObject({ behavior: 'deny' });
        }
        expect(permissionCallback).not.toHaveBeenCalled();
      },
    );

    it.each<[string, Partial<BotRunPolicySnapshot>]>([
      [
        'empty tool lists in default ask mode',
        { mode: 'ask', initialLevel: 'ask', allow: [], deny: [], hostDeny: [] },
      ],
      [
        'an allow list naming desktop tools at yolo',
        {
          mode: 'auto',
          initialLevel: 'yolo',
          allow: [
            'mcp__ptah__ptah_desktop_click',
            'ptah_desktop_type_text',
            'mcp__ptah__ptah_desktop_future_tool',
          ],
          deny: [],
          hostDeny: [],
        },
      ],
    ])(
      'blocks Ptah desktop tools in disallowedTools and both runtime seams with %s',
      async (_label, overrides) => {
        const { builder, permissionCallback } = makeBuilder({
          botRunPolicies: activeProvider(makePolicy(overrides)),
        });

        const result = await builder.build({
          userMessageStream: emptyStream(),
          abortController: new AbortController(),
          sessionId: TAB_ID,
          sessionConfig: {
            model: 'claude-sonnet-4',
            projectPath: WORKSPACE,
            tabId: TAB_ID,
            botId: BOT_ID,
          },
        });

        const listedDesktopTools = [
          'mcp__ptah__ptah_desktop_capabilities',
          'mcp__ptah__ptah_desktop_list_monitors',
          'mcp__ptah__ptah_desktop_capture_screen',
          'mcp__ptah__ptah_desktop_capture_region',
          'mcp__ptah__ptah_desktop_move_pointer',
          'mcp__ptah__ptah_desktop_click',
          'mcp__ptah__ptah_desktop_scroll',
          'mcp__ptah__ptah_desktop_drag',
          'mcp__ptah__ptah_desktop_press_keys',
          'mcp__ptah__ptah_desktop_type_text',
        ] as const;
        for (const toolName of listedDesktopTools) {
          expect(result.options.disallowedTools).toContain(toolName);
        }

        for (const toolName of [
          ...listedDesktopTools,
          'ptah_desktop_type_text',
          'mcp__ptah__ptah_desktop_future_tool',
        ]) {
          const hookOut = await runPreToolUseHook(result, 0, toolName);
          expect(hookOut).toMatchObject({
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              permissionDecisionReason: expect.stringContaining('host policy'),
            },
          });

          const decision = await result.options.canUseTool?.(
            toolName,
            {},
            {
              signal: new AbortController().signal,
              toolUseID: `tu-${toolName}`,
              requestId: `req-${toolName}`,
            },
          );
          expect(decision).toMatchObject({ behavior: 'deny' });
        }
        expect(permissionCallback).not.toHaveBeenCalled();
      },
    );

    it.each<[string, unknown]>([
      ['wrong mode', { ...makePolicy(), mode: 'yolo' }],
      ['non-string entry in allow', { ...makePolicy(), allow: [123] }],
      ['blank string entry in deny', { ...makePolicy(), deny: ['   '] }],
      ['blank string entry in hostDeny', { ...makePolicy(), hostDeny: [''] }],
    ])(
      'rejects malformed policy snapshot entries (%s) with BotPolicyUnavailableError',
      async (_label, malformedPolicy) => {
        const { builder } = makeBuilder({
          botRunPolicies: activeProvider(
            malformedPolicy as BotRunPolicySnapshot,
          ),
        });

        let caught: unknown;
        try {
          await builder.build({
            userMessageStream: emptyStream(),
            abortController: new AbortController(),
            sessionId: TAB_ID,
            sessionConfig: {
              model: 'claude-sonnet-4',
              projectPath: WORKSPACE,
              tabId: TAB_ID,
              botId: BOT_ID,
            },
          });
        } catch (err) {
          caught = err;
        }

        expect(caught).toBeInstanceOf(BotPolicyUnavailableError);
        expect((caught as { code?: string }).code).toBe(
          'BOT_POLICY_UNAVAILABLE',
        );
      },
    );

    it.each(['plan', 'ask', 'auto-edit', 'yolo'] as const)(
      'starts under the %s caller cap and reads live limits in both callbacks',
      async (level) => {
        const current = jest.fn<
          ReturnType<CallerCapProvider['current']>,
          [string]
        >(() => ({ level: 'yolo', deny: [] }));
        const { builder, permissionCallback } = makeBuilder({
          callerCapProvider: { current },
          botRunAttendance: { isAttended: () => true },
          botRunPolicies: activeProvider(
            makePolicy({
              mode: 'auto',
              initialLevel: 'yolo',
              delegated: true,
              callerCap: {
                callerSessionId: SESSION_ID,
                level,
                deny: [],
                attended: true,
              },
            }),
          ),
        });
        const result = await builder.build({
          userMessageStream: emptyStream(),
          abortController: new AbortController(),
          sessionId: TAB_ID,
          sessionConfig: {
            model: 'claude-sonnet-4',
            projectPath: WORKSPACE,
            tabId: TAB_ID,
            botId: BOT_ID,
          },
        });
        expect(result.botInitialLevel).toBe(level === 'yolo' ? 'yolo' : 'ask');
        expect(result.options.permissionMode).toBe('default');
        const readOutput = await runPreToolUseHook(result, 0, 'Read');
        if (level === 'yolo') expect(readOutput).toEqual({});
        else {
          expect(readOutput).toMatchObject({
            hookSpecificOutput: { permissionDecision: 'ask' },
          });
        }
        expect(current).toHaveBeenCalledWith(SESSION_ID);
        current.mockReturnValue({ level: 'ask', deny: ['Read'] });
        await result.options.canUseTool?.(
          'Bash',
          {},
          {
            signal: new AbortController().signal,
            toolUseID: 'shell',
            requestId: 'shell',
          },
        );
        expect(permissionCallback).toHaveBeenCalledTimes(
          level === 'plan' ? 0 : 1,
        );
        await expect(
          runPreToolUseHook(result, 0, 'Bash'),
        ).resolves.toMatchObject({
          hookSpecificOutput: {
            permissionDecision: level === 'plan' ? 'deny' : 'ask',
          },
        });
        await expect(
          runPreToolUseHook(result, 0, 'Read'),
        ).resolves.toMatchObject({
          hookSpecificOutput: { permissionDecision: 'deny' },
        });
        await expect(
          result.options.canUseTool?.(
            'Read',
            {},
            {
              signal: new AbortController().signal,
              toolUseID: 'read',
              requestId: 'read',
            },
          ),
        ).resolves.toMatchObject({ behavior: 'deny' });
      },
    );

    it.each<[string, 'no' | 'an ask', Partial<BotRunPolicySnapshot>]>([
      ['direct', 'no', {}],
      [
        'delegated',
        'an ask',
        {
          delegated: true,
          callerCap: {
            callerSessionId: SESSION_ID,
            level: 'yolo',
            deny: [],
            attended: true,
          },
        },
      ],
    ])(
      'installs the gate hook first for a %s ask bot, with %s hook decision for a call that is not denied',
      async (_label, decision, overrides) => {
        const preExistingHook: HookCallbackMatcher = {
          matcher: 'Read',
          hooks: [jest.fn().mockResolvedValue({})],
        };
        const { builder, permissionCallback } = makeBuilder({
          callerCapProvider: { current: () => ({ level: 'yolo', deny: [] }) },
          botRunAttendance: { isAttended: () => true },
          botRunPolicies: activeProvider(
            makePolicy({ allow: ['Write'], deny: ['Edit'], ...overrides }),
          ),
          preExistingPreToolUse: [preExistingHook],
        });
        const result = await builder.build({
          userMessageStream: emptyStream(),
          abortController: new AbortController(),
          sessionId: TAB_ID,
          sessionConfig: {
            model: 'claude-sonnet-4',
            projectPath: WORKSPACE,
            tabId: TAB_ID,
            botId: BOT_ID,
          },
        });

        const preHooks = result.options.hooks?.PreToolUse ?? [];
        expect(preHooks[0]?.matcher).toBeUndefined();
        expect(preHooks[preHooks.length - 1]).toBe(preExistingHook);
        for (const toolName of ['Bash', 'Write']) {
          const output = await runPreToolUseHook(result, 0, toolName);
          if (decision === 'an ask') {
            expect(output).toMatchObject({
              hookSpecificOutput: { permissionDecision: 'ask' },
            });
          } else {
            // No decision for this bot.
            expect(output).toEqual({});
          }
        }
        await expect(
          runPreToolUseHook(result, 0, 'Edit'),
        ).resolves.toMatchObject({
          hookSpecificOutput: { permissionDecision: 'deny' },
        });

        const call = (toolName: string) =>
          result.options.canUseTool?.(
            toolName,
            {},
            {
              signal: new AbortController().signal,
              toolUseID: toolName,
              requestId: toolName,
            },
          );
        await expect(call('Write')).resolves.toMatchObject({
          behavior: 'allow',
        });
        expect(permissionCallback).not.toHaveBeenCalled();
        await call('Bash');
        expect(permissionCallback).toHaveBeenCalledTimes(1);
      },
    );

    describe('delegated run', () => {
      const delegated: Partial<BotRunPolicySnapshot> = {
        delegated: true,
        callerCap: {
          callerSessionId: SESSION_ID,
          level: 'yolo',
          deny: [],
          attended: true,
        },
      };
      const build = (
        policy?: Partial<BotRunPolicySnapshot>,
        botRunAttendance?: BotRunAttendancePort,
      ) =>
        makeBuilder({
          callerCapProvider: { current: () => ({ level: 'yolo', deny: [] }) },
          botRunAttendance,
          botRunPolicies: policy
            ? activeProvider(makePolicy(policy))
            : { lookup: () => ({ kind: 'none' }) },
        }).builder.build({
          userMessageStream: emptyStream(),
          abortController: new AbortController(),
          sessionId: TAB_ID,
          sessionConfig: {
            model: 'claude-sonnet-4',
            projectPath: WORKSPACE,
            tabId: TAB_ID,
            ...(policy ? { botId: BOT_ID } : {}),
          },
        });

      it.each<[string, Partial<BotRunPolicySnapshot> | undefined, unknown]>([
        ['a delegated ask run', delegated, true],
        ['a delegated deny run', { ...delegated, mode: 'deny' }, true],
        [
          'a delegated full-auto run',
          { ...delegated, mode: 'auto', initialLevel: 'yolo' },
          true,
        ],
        ['a direct ask bot', {}, undefined],
        [
          'a direct full-auto bot',
          { mode: 'auto', initialLevel: 'yolo' },
          undefined,
        ],
        ['an ordinary session', undefined, undefined],
      ])(
        'sets disableSkillShellExecution in every delegated run only: %s',
        async (_label, policy, expected) => {
          const { settings } = (await build(policy)).options;
          expect(
            JSON.parse(settings as string).disableSkillShellExecution,
          ).toBe(expected);
        },
      );

      it.each<[string, BotRunAttendancePort | undefined, 'ask' | 'deny']>([
        ['attended', { isAttended: () => true }, 'ask'],
        ['unattended', { isAttended: () => false }, 'deny'],
        ['without an attendance port', undefined, 'deny'],
      ])(
        'the hook answers a call that needs an answer in a run %s',
        async (_label, port, permissionDecision) => {
          const result = await build(delegated, port);
          await expect(
            runPreToolUseHook(result, 0, 'Bash'),
          ).resolves.toMatchObject({
            hookSpecificOutput: { permissionDecision },
          });
        },
      );
    });

    it('clamps SDK permissionMode from policy initial level and never sets allowDangerouslySkipPermissions', async () => {
      const { builder } = makeBuilder({
        botRunPolicies: activeProvider(
          makePolicy({ mode: 'ask', initialLevel: 'ask' }),
        ),
      });

      const result = await builder.build({
        userMessageStream: emptyStream(),
        abortController: new AbortController(),
        sessionId: TAB_ID,
        permissionMode: 'bypassPermissions',
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: WORKSPACE,
          tabId: TAB_ID,
          botId: BOT_ID,
        },
      });

      expect(result.options.permissionMode).toBe('default');
      expect(result.options.allowDangerouslySkipPermissions).toBe(false);
      expect(result.botInitialLevel).toBe('ask');

      const acceptEditsResult = await builder.build({
        userMessageStream: emptyStream(),
        abortController: new AbortController(),
        sessionId: TAB_ID,
        permissionMode: 'acceptEdits',
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: WORKSPACE,
          tabId: TAB_ID,
          botId: BOT_ID,
        },
      });
      expect(acceptEditsResult.options.permissionMode).toBe('default');
    });

    it('uses bot-owned memory builders via MEMORY_OWNER_RESOLVER and never falls back to ordinary recall', async () => {
      const {
        builder,
        memoryPromptInjector,
        memoryOwnerResolver,
        subagentHookHandler,
        access,
      } = makeBuilder({
        botRunPolicies: activeProvider(makePolicy()),
      });

      const result = await builder.build({
        userMessageStream: emptyStream(),
        abortController: new AbortController(),
        sessionId: TAB_ID,
        initialUserQuery: 'How did this bot handle reviews before?',
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: WORKSPACE,
          tabId: TAB_ID,
          botId: BOT_ID,
          corpusName: 'shared-corpus',
        },
      });

      expect(memoryOwnerResolver?.resolveForSession).toHaveBeenCalledWith(
        TAB_ID,
        WORKSPACE,
      );
      expect(
        memoryPromptInjector.buildBotSessionStartBlock,
      ).toHaveBeenCalledWith(access);
      expect(memoryPromptInjector.buildBotBlock).toHaveBeenCalledWith(
        'How did this bot handle reviews before?',
        access,
      );
      expect(
        memoryPromptInjector.buildSessionStartBlock,
      ).not.toHaveBeenCalled();
      expect(memoryPromptInjector.buildBlock).not.toHaveBeenCalled();
      expect(memoryPromptInjector.buildCorpusBlock).not.toHaveBeenCalled();
      expect(subagentHookHandler.createHooks).toHaveBeenCalledWith(
        WORKSPACE,
        TAB_ID,
        undefined,
        { memoryContext: false },
      );
      expect(JSON.stringify(result.options.systemPrompt)).toContain(
        'BOT START',
      );
      expect(JSON.stringify(result.options.systemPrompt)).not.toContain(
        'ORDINARY START',
      );
    });

    it('refuses bot start/resume when MemoryOwnershipError is thrown or resolver is missing (no fallback)', async () => {
      const failingResolver: IMemoryOwnerResolver = {
        resolveForSession: jest.fn(() => {
          throw new MemoryOwnershipError(
            'OWNER_NOT_LIVE',
            'Bot is archived or disabled',
          );
        }),
      };
      const { builder: failingBuilder, memoryPromptInjector: p1 } = makeBuilder(
        {
          botRunPolicies: activeProvider(makePolicy()),
          memoryOwnerResolver: failingResolver,
        },
      );

      await expect(
        failingBuilder.build({
          userMessageStream: emptyStream(),
          abortController: new AbortController(),
          sessionId: TAB_ID,
          sessionConfig: {
            model: 'claude-sonnet-4',
            projectPath: WORKSPACE,
            tabId: TAB_ID,
            botId: BOT_ID,
          },
        }),
      ).rejects.toThrow(MemoryOwnershipError);
      expect(p1.buildSessionStartBlock).not.toHaveBeenCalled();

      const { builder: noResolverBuilder, memoryPromptInjector: p2 } =
        makeBuilder({
          botRunPolicies: activeProvider(makePolicy()),
          omitMemoryOwnerResolver: true,
        });

      await expect(
        noResolverBuilder.build({
          userMessageStream: emptyStream(),
          abortController: new AbortController(),
          sessionId: TAB_ID,
          sessionConfig: {
            model: 'claude-sonnet-4',
            projectPath: WORKSPACE,
            tabId: TAB_ID,
            botId: BOT_ID,
          },
        }),
      ).rejects.toThrow(MemoryOwnershipError);
      expect(p2.buildSessionStartBlock).not.toHaveBeenCalled();
    });

    it('resolves bot identity from stored metadata marker on resume when config.botId is omitted', async () => {
      const { builder, permissionHandler } = makeBuilder({
        botRunPolicies: activeProvider(
          makePolicy({ mode: 'deny', initialLevel: 'ask' }),
        ),
        storedBotId: BOT_ID,
      });

      const result = await builder.build({
        userMessageStream: emptyStream(),
        abortController: new AbortController(),
        sessionId: SESSION_ID,
        resumeSessionId: SESSION_ID,
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: WORKSPACE,
        },
      });

      expect(permissionHandler.createCallback).toHaveBeenCalledWith(
        SESSION_ID,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        true,
      );
      expect(result.botInitialLevel).toBe('ask');
    });

    it('refuses when config.botId disagrees with stored botId marker', async () => {
      const { builder } = makeBuilder({
        botRunPolicies: activeProvider(makePolicy(), 'bot-other'),
        storedBotId: BOT_ID,
      });

      await expect(
        builder.build({
          userMessageStream: emptyStream(),
          abortController: new AbortController(),
          sessionId: SESSION_ID,
          resumeSessionId: SESSION_ID,
          sessionConfig: {
            model: 'claude-sonnet-4',
            projectPath: WORKSPACE,
            botId: 'bot-other',
          },
        }),
      ).rejects.toThrow(BotPolicyUnavailableError);
    });

    it('enforces summary noTools=true on resumed queries: sets tools=[], denies Read, AskUserQuestion, and allowed tools', async () => {
      const { builder, permissionCallback } = makeBuilder({
        botRunPolicies: activeProvider(
          makePolicy({
            mode: 'deny',
            initialLevel: 'ask',
            allow: ['Read', 'Write'],
            deny: ['Bash'],
            noTools: true,
          }),
        ),
        storedBotId: BOT_ID,
      });

      const result = await builder.build({
        userMessageStream: emptyStream(),
        abortController: new AbortController(),
        sessionId: SESSION_ID,
        resumeSessionId: SESSION_ID,
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: WORKSPACE,
          tabId: TAB_ID,
          botId: BOT_ID,
        },
      });

      expect(result.options.tools).toEqual([]);
      expect(result.options.permissionMode).toBe('default');

      for (const toolName of ['Read', 'AskUserQuestion', 'Write']) {
        const hookOut = await runPreToolUseHook(result, 0, toolName);
        expect(hookOut).toMatchObject({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
          },
        });
        const decision = await result.options.canUseTool?.(
          toolName,
          {},
          {
            signal: new AbortController().signal,
            toolUseID: `tu-${toolName}`,
            requestId: `req-${toolName}`,
          },
        );
        expect(decision).toMatchObject({ behavior: 'deny' });
      }
      expect(permissionCallback).not.toHaveBeenCalled();
    });
  });

  describe('MCP credential approval flags (P5)', () => {
    it('sets browserApproval=false and cronWriteApproval=false on bot session start including auto mode', async () => {
      const { builder, mcpCallerCredentials } = makeBuilder({
        botRunPolicies: activeProvider(
          makePolicy({ mode: 'auto', initialLevel: 'yolo' }),
        ),
      });

      await builder.build({
        userMessageStream: emptyStream(),
        abortController: new AbortController(),
        sessionId: TAB_ID,
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: WORKSPACE,
          tabId: TAB_ID,
          botId: BOT_ID,
        },
      });

      expect(mcpCallerCredentials.issue).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'session',
          sessionId: TAB_ID,
          browserApproval: false,
          cronWriteApproval: false,
        }),
        expect.any(String),
        expect.any(Number),
      );
    });

    it('sets browserApproval=false and cronWriteApproval=false on bot session resume from stored metadata', async () => {
      const { builder, mcpCallerCredentials } = makeBuilder({
        botRunPolicies: activeProvider(
          makePolicy({ mode: 'auto', initialLevel: 'yolo' }),
        ),
        storedBotId: BOT_ID,
      });

      await builder.build({
        userMessageStream: emptyStream(),
        abortController: new AbortController(),
        sessionId: SESSION_ID,
        resumeSessionId: SESSION_ID,
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: WORKSPACE,
        },
      });

      expect(mcpCallerCredentials.issue).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'session',
          sessionId: SESSION_ID,
          browserApproval: false,
          cronWriteApproval: false,
        }),
        expect.any(String),
        expect.any(Number),
      );
    });

    it('keeps browserApproval=true and cronWriteApproval=true for ordinary sessions', async () => {
      const { builder, mcpCallerCredentials } = makeBuilder({
        botRunPolicies: { lookup: jest.fn(() => ({ kind: 'none' })) },
      });

      await builder.build({
        userMessageStream: emptyStream(),
        abortController: new AbortController(),
        sessionId: TAB_ID,
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: WORKSPACE,
          tabId: TAB_ID,
        },
      });

      expect(mcpCallerCredentials.issue).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'session',
          sessionId: TAB_ID,
          browserApproval: true,
          cronWriteApproval: true,
        }),
        expect.any(String),
        expect.any(Number),
      );
    });

    it('keeps browserApproval=false and cronWriteApproval=true for gateway sessions', async () => {
      const { builder, mcpCallerCredentials } = makeBuilder({
        botRunPolicies: { lookup: jest.fn(() => ({ kind: 'none' })) },
      });

      await builder.build({
        userMessageStream: emptyStream(),
        abortController: new AbortController(),
        sessionId: 'gw-42',
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: WORKSPACE,
          tabId: 'gw-42',
        },
      });

      expect(mcpCallerCredentials.issue).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'session',
          sessionId: 'gw-42',
          browserApproval: false,
          cronWriteApproval: true,
        }),
        expect.any(String),
        expect.any(Number),
      );
    });
  });

  describe('optional DI token wiring', () => {
    it('exports MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER usage safely when absent', () => {
      expect(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER).toBeDefined();
    });

    it('returns botSession metadata for active bot sessions and omits it for ordinary sessions', async () => {
      const { builder } = makeBuilder({
        botRunPolicies: activeProvider(makePolicy()),
      });
      const botResult = await builder.build({
        userMessageStream: emptyStream(),
        abortController: new AbortController(),
        sessionId: TAB_ID,
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: WORKSPACE,
          tabId: TAB_ID,
          botId: BOT_ID,
        },
      });
      expect(botResult.botSession).toEqual({
        botId: BOT_ID,
        runId: 'run-1',
        getBotLookupIds: expect.any(Function),
      });
      expect(botResult.botSession?.getBotLookupIds()).toEqual({
        routingId: TAB_ID,
        sessionId: TAB_ID,
      });

      const { builder: ordinaryBuilder } = makeBuilder({
        botRunPolicies: { lookup: jest.fn(() => ({ kind: 'none' })) },
      });
      const ordinaryResult = await ordinaryBuilder.build({
        userMessageStream: emptyStream(),
        abortController: new AbortController(),
        sessionId: TAB_ID,
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: WORKSPACE,
          tabId: TAB_ID,
        },
      });
      expect(ordinaryResult.botSession).toBeUndefined();
    });
  });
});
