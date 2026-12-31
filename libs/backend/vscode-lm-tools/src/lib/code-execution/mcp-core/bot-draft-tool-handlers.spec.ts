import { tmpdir } from 'node:os';
import {
  BotProposeToolResultSchema,
  BOT_DRAFT_TOOL_ERROR_CODES,
  BOT_DRAFT_TOOL_NAMES,
  BOT_GET_DATA_NOTE,
  BOT_DRAFT_PENDING_TOOL_MESSAGE,
  type BotDraftStatusToolResult,
  type BotDraftToolErrorCode,
  type BotGetToolResult,
  type BotListToolResult,
  type BotProposeToolResult,
} from '@ptah-extension/shared';
import type { McpCallerBinding } from '@ptah-extension/platform-core';
import {
  BOT_DRAFT_REQUEST_FAILED_MESSAGE,
  BOT_DRAFT_TOOL_ERROR_MESSAGES,
  canListBotDraftTools,
  handleBotDraftToolCall,
  BotDraftToolsPort,
  type BotDraftCaller,
  type BotDraftToolCallerContext,
  type BotSessionProbe,
} from './bot-draft-tool-handlers';
import {
  BOT_DRAFT_STATUS_TOOL_NAME,
  BOT_GET_TOOL_NAME,
  BOT_LIST_TOOL_NAME,
  BOT_PROPOSE_TOOL_NAME,
  BOT_PROPOSE_UPDATE_TOOL_NAME,
} from './bot-draft-tools';
import { applyToolResultBudget } from './tool-result-budget';

function createMockPort(): jest.Mocked<BotDraftToolsPort> {
  const listResult: BotListToolResult = {
    bots: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'PR Reviewer',
        description: 'Reviews pull requests',
        scopeKind: 'workspace',
        enabled: false,
        runtimeLabel: 'Default',
        skillIds: ['review-pr'],
        approvalMode: 'ask',
        memory: 'private',
        revision: 1,
      },
    ],
    truncated: false,
  };
  const getResult: BotGetToolResult = {
    note: BOT_GET_DATA_NOTE,
    bot: {
      ...listResult.bots[0],
      instructions: 'Review the diff carefully.',
      toolRequirements: { allow: [], deny: [] },
      inactiveTriggerNotes: [],
    },
    diagnostics: [],
  };
  const proposeResult: BotProposeToolResult = {
    draftId: '22222222-2222-4222-8222-222222222222',
    status: 'pending-review',
    draftRevision: 1,
    expiresAt: '2026-12-31T00:00:00.000Z',
    diagnostics: [],
    message: BOT_DRAFT_PENDING_TOOL_MESSAGE,
  };
  const proposeUpdateResult: BotProposeToolResult = {
    ...proposeResult,
    changedFields: ['description'],
  };
  const statusResult: BotDraftStatusToolResult = {
    draftId: '22222222-2222-4222-8222-222222222222',
    status: 'created',
    botId: '11111111-1111-4111-8111-111111111111',
    revision: 1,
    editedByUser: false,
    finalName: 'PR Reviewer',
  };

  return {
    list: jest.fn<Promise<BotListToolResult>, [unknown, BotDraftCaller]>(
      async () => listResult,
    ),
    get: jest.fn<Promise<BotGetToolResult>, [unknown, BotDraftCaller]>(
      async () => getResult,
    ),
    propose: jest.fn<Promise<BotProposeToolResult>, [unknown, BotDraftCaller]>(
      async () => proposeResult,
    ),
    proposeUpdate: jest.fn<
      Promise<BotProposeToolResult>,
      [unknown, BotDraftCaller]
    >(async () => proposeUpdateResult),
    status: jest.fn<
      Promise<BotDraftStatusToolResult>,
      [unknown, BotDraftCaller]
    >(async () => statusResult),
  };
}

function createProbe(result: boolean | Error = false): BotSessionProbe {
  return {
    isBotOrBotChild: jest.fn(async () => {
      if (result instanceof Error) throw result;
      return result;
    }),
  };
}

const PRIVILEGED_SESSION: BotDraftToolCallerContext = {
  sessionId: 'session-tab-1',
  binding: {
    kind: 'session',
    sessionId: 'session-tab-1',
    capability: 'privileged',
    workspaceRoot: '/repo/project',
  },
  capability: 'privileged',
  workspaceRoot: '/repo/project',
  surface: 'chat',
};

describe('bot-draft-tool-handlers', () => {
  describe('port and probe absence', () => {
    it.each(BOT_DRAFT_TOOL_NAMES)(
      '%s returns UNAVAILABLE when BotDraftToolsPort is absent',
      async (toolName) => {
        const reply = await handleBotDraftToolCall(
          toolName,
          {},
          PRIVILEGED_SESSION,
          {
            botSessionProbe: createProbe(false),
            getParentSessionId: () => null,
          },
        );
        expect(reply).toEqual({
          isError: true,
          errorCode: 'UNAVAILABLE',
          text: 'Bots are not available in this host.',
        });
      },
    );

    it.each(BOT_DRAFT_TOOL_NAMES)(
      '%s returns UNAVAILABLE when BotSessionProbe is absent',
      async (toolName) => {
        const port = createMockPort();
        const reply = await handleBotDraftToolCall(
          toolName,
          {},
          PRIVILEGED_SESSION,
          { botDraftTools: port },
        );
        expect(reply).toEqual({
          isError: true,
          errorCode: 'UNAVAILABLE',
          text: 'Bots are not available in this host.',
        });
        expect(port.list).not.toHaveBeenCalled();
        expect(port.propose).not.toHaveBeenCalled();
      },
    );
  });

  describe('caller gate matrix (fail closed)', () => {
    it('allows a privileged interactive top-level session and an ordinary child session when probe returns false', async () => {
      const port = createMockPort();
      const probe = createProbe(false);
      const isChildCaller = jest.fn(async (id: string) => id === 'child-tab-9');
      const getParentSessionId = jest.fn(async (id: string) =>
        id === 'child-tab-9' ? 'session-tab-1' : null,
      );
      const getSessionTitle = jest.fn(async (id: string) =>
        id === 'child-tab-9' ? 'Child Research' : 'Top Tab',
      );
      const ordinaryChild: BotDraftToolCallerContext = {
        sessionId: 'child-tab-9',
        binding: {
          kind: 'session',
          sessionId: 'child-tab-9',
          capability: 'privileged',
          workspaceRoot: '/repo/worktree-9',
        },
        capability: 'privileged',
        workspaceRoot: '/repo/worktree-9',
      };

      const topReply = await handleBotDraftToolCall(
        BOT_LIST_TOOL_NAME,
        {},
        PRIVILEGED_SESSION,
        {
          botDraftTools: port,
          botSessionProbe: probe,
          isChildCaller,
          getParentSessionId,
          getSessionTitle,
        },
      );
      expect(topReply.isError).toBe(false);
      expect(port.list).toHaveBeenLastCalledWith(
        {},
        {
          sessionId: 'session-tab-1',
          rootSessionId: 'session-tab-1',
          sessionKind: 'top-level',
          sessionTitle: 'Top Tab',
          workspaceRoot: '/repo/project',
          surface: 'chat',
        },
      );

      const childReply = await handleBotDraftToolCall(
        BOT_LIST_TOOL_NAME,
        {},
        ordinaryChild,
        {
          botDraftTools: port,
          botSessionProbe: probe,
          isChildCaller,
          getParentSessionId,
          getSessionTitle,
        },
      );
      expect(childReply.isError).toBe(false);
      expect(port.list).toHaveBeenLastCalledWith(
        {},
        {
          sessionId: 'child-tab-9',
          rootSessionId: 'session-tab-1',
          sessionKind: 'child',
          sessionTitle: 'Child Research',
          workspaceRoot: '/repo/worktree-9',
          surface: 'chat',
        },
      );

      for (const caller of [PRIVILEGED_SESSION, ordinaryChild]) {
        expect(
          await canListBotDraftTools(caller, {
            botDraftTools: port,
            botSessionProbe: probe,
            isChildCaller,
            getParentSessionId,
            getSessionTitle,
          }),
        ).toBe(true);
      }
      expect(probe.isBotOrBotChild).toHaveBeenCalledWith('session-tab-1');
      expect(probe.isBotOrBotChild).toHaveBeenCalledWith('child-tab-9');
    });

    it.each<[string, BotDraftToolCallerContext]>([
      [
        'limited read-only capability',
        {
          ...PRIVILEGED_SESSION,
          capability: 'read-only',
          binding: {
            kind: 'session',
            sessionId: 'session-tab-1',
            capability: 'read-only',
          },
        },
      ],
      [
        'limited lane-report capability',
        {
          ...PRIVILEGED_SESSION,
          capability: 'lane-report',
          binding: {
            kind: 'session',
            sessionId: 'session-tab-1',
            capability: 'lane-report',
          },
        },
      ],
      [
        'CLI lane via agent binding',
        {
          sessionId: 'session-tab-1',
          agentId: 'lane-1',
          binding: {
            kind: 'agent',
            agentId: 'lane-1',
            capability: 'privileged',
          },
          capability: 'privileged',
          workspaceRoot: '/repo/project',
        },
      ],
      [
        'CLI lane via callerAgentId without binding',
        {
          sessionId: 'session-tab-1',
          agentId: 'claude-lane-2',
          capability: 'privileged',
          workspaceRoot: '/repo/project',
        },
      ],
      [
        'gateway gw- session in context and binding',
        {
          sessionId: 'gw-conv-42',
          binding: {
            kind: 'session',
            sessionId: 'gw-conv-42',
            capability: 'privileged',
          },
          capability: 'privileged',
          workspaceRoot: '/repo/project',
        },
      ],
      [
        'gateway gw- session without binding',
        {
          sessionId: 'gw-telegram-7',
          capability: 'privileged',
          workspaceRoot: '/repo/project',
        },
      ],
      [
        'no session id (anonymous)',
        {
          capability: 'privileged',
        },
      ],
      [
        'blank session id',
        {
          sessionId: '   ',
          binding: {
            kind: 'session',
            sessionId: '   ',
            capability: 'privileged',
          },
          capability: 'privileged',
        },
      ],
      [
        'workspace binding without session',
        {
          binding: {
            kind: 'workspace',
            workspaceRoot: '/repo/project',
            capability: 'privileged',
          } satisfies McpCallerBinding,
          capability: 'privileged',
          workspaceRoot: '/repo/project',
        },
      ],
      [
        'internal-query binding without session',
        {
          binding: {
            kind: 'internal-query',
            workspaceRoot: '/repo/project',
            capability: 'privileged',
          },
          capability: 'privileged',
          workspaceRoot: '/repo/project',
        },
      ],
      [
        'mismatched URL sessionId and binding sessionId',
        {
          sessionId: 'other-tab',
          binding: {
            kind: 'session',
            sessionId: 'session-tab-1',
            capability: 'privileged',
          },
          capability: 'privileged',
        },
      ],
    ])('refuses %s with NO_REVIEW_SURFACE', async (_label, caller) => {
      const port = createMockPort();
      const probe = createProbe(false);
      const isChildCaller = () => false;
      for (const toolName of BOT_DRAFT_TOOL_NAMES) {
        const reply = await handleBotDraftToolCall(toolName, {}, caller, {
          botDraftTools: port,
          botSessionProbe: probe,
          isChildCaller,
          getParentSessionId: () => null,
        });
        expect(reply).toEqual({
          isError: true,
          errorCode: 'NO_REVIEW_SURFACE',
          text: 'Bot drafts need a chat session the user can see.',
        });
      }
      expect(
        await canListBotDraftTools(caller, {
          botDraftTools: port,
          botSessionProbe: probe,
          isChildCaller,
          getParentSessionId: () => null,
        }),
      ).toBe(false);
      expect(port.list).not.toHaveBeenCalled();
      expect(port.propose).not.toHaveBeenCalled();
    });

    it('fails closed with NO_REVIEW_SURFACE when isChildCaller or getParentSessionId throws', async () => {
      const port = createMockPort();
      const probe = createProbe(false);
      const logger = { warn: jest.fn() };

      const failingCases: Array<{
        isChildCaller?: (sessionId: string) => boolean | Promise<boolean>;
        getParentSessionId?: (sessionId: string) => string | null | undefined;
      }> = [
        {
          isChildCaller: async () => {
            throw new Error('spawner offline /tmp/secret');
          },
        },
        {
          isChildCaller: () => true,
          getParentSessionId: () => {
            throw new Error('parent store error');
          },
        },
      ];

      for (const testCase of failingCases) {
        for (const toolName of BOT_DRAFT_TOOL_NAMES) {
          const reply = await handleBotDraftToolCall(
            toolName,
            {},
            PRIVILEGED_SESSION,
            {
              botDraftTools: port,
              botSessionProbe: probe,
              isChildCaller: testCase.isChildCaller,
              getParentSessionId: testCase.getParentSessionId,
              logger,
            },
          );
          expect(reply).toEqual({
            isError: true,
            errorCode: 'NO_REVIEW_SURFACE',
            text: 'Bot drafts need a chat session the user can see.',
          });
        }
        expect(
          await canListBotDraftTools(PRIVILEGED_SESSION, {
            botDraftTools: port,
            botSessionProbe: probe,
            isChildCaller: testCase.isChildCaller,
            getParentSessionId: testCase.getParentSessionId,
            logger,
          }),
        ).toBe(false);
      }

      expect(logger.warn).toHaveBeenCalled();
      expect(port.list).not.toHaveBeenCalled();
      expect(port.propose).not.toHaveBeenCalled();
    });

    it('refuses a child of a bot session even if only the root session is flagged by BotSessionProbe', async () => {
      const port = createMockPort();
      const probe: BotSessionProbe = {
        isBotOrBotChild: jest.fn(async (id: string) => id === 'bot-root-1'),
      };
      const reply = await handleBotDraftToolCall(
        BOT_PROPOSE_TOOL_NAME,
        { draft: {} },
        PRIVILEGED_SESSION,
        {
          botDraftTools: port,
          botSessionProbe: probe,
          isChildCaller: () => true,
          getParentSessionId: (id) =>
            id === 'session-tab-1' ? 'bot-root-1' : null,
        },
      );
      expect(reply).toEqual({
        isError: true,
        errorCode: 'BOT_SESSION_REFUSED',
        text: 'A bot cannot create or change bots.',
      });
      expect(port.propose).not.toHaveBeenCalled();
    });

    it('refuses bot sessions and bot child sessions when BotSessionProbe returns true', async () => {
      const port = createMockPort();
      const probe = createProbe(true);
      const isChildCaller = () => false;
      for (const toolName of BOT_DRAFT_TOOL_NAMES) {
        const reply = await handleBotDraftToolCall(
          toolName,
          {},
          PRIVILEGED_SESSION,
          {
            botDraftTools: port,
            botSessionProbe: probe,
            isChildCaller,
            getParentSessionId: () => null,
          },
        );
        expect(reply).toEqual({
          isError: true,
          errorCode: 'BOT_SESSION_REFUSED',
          text: 'A bot cannot create or change bots.',
        });
      }
      expect(
        await canListBotDraftTools(PRIVILEGED_SESSION, {
          botDraftTools: port,
          botSessionProbe: probe,
          isChildCaller,
          getParentSessionId: () => null,
        }),
      ).toBe(false);
      expect(port.list).not.toHaveBeenCalled();
      expect(port.propose).not.toHaveBeenCalled();
    });

    it('fails closed with BOT_SESSION_REFUSED and logs when BotSessionProbe throws', async () => {
      const port = createMockPort();
      const probe = createProbe(new Error('sqlite busy at /tmp/secret.db'));
      const isChildCaller = () => false;
      const logger = { warn: jest.fn() };
      const reply = await handleBotDraftToolCall(
        BOT_PROPOSE_TOOL_NAME,
        { draft: {} },
        PRIVILEGED_SESSION,
        {
          botDraftTools: port,
          botSessionProbe: probe,
          isChildCaller,
          getParentSessionId: () => null,
          logger,
        },
      );
      expect(reply).toEqual({
        isError: true,
        errorCode: 'BOT_SESSION_REFUSED',
        text: 'A bot cannot create or change bots.',
      });
      expect(reply.text).not.toContain('/tmp/secret.db');
      expect(logger.warn).toHaveBeenCalled();
      expect(
        await canListBotDraftTools(PRIVILEGED_SESSION, {
          botDraftTools: port,
          botSessionProbe: probe,
          isChildCaller,
          getParentSessionId: () => null,
          logger,
        }),
      ).toBe(false);
    });
  });

  describe('argument guard and success JSON passthrough', () => {
    it.each([null, undefined, 'string', 42, true, ['array']])(
      'rejects non-object arguments (%p) with INVALID_PARAMS without calling port',
      async (badArgs) => {
        const port = createMockPort();
        const probe = createProbe(false);
        const reply = await handleBotDraftToolCall(
          BOT_PROPOSE_TOOL_NAME,
          badArgs,
          PRIVILEGED_SESSION,
          {
            botDraftTools: port,
            botSessionProbe: probe,
            isChildCaller: () => false,
            getParentSessionId: () => null,
          },
        );
        expect(reply).toEqual({
          isError: true,
          errorCode: 'INVALID_PARAMS',
          text: BOT_DRAFT_TOOL_ERROR_MESSAGES.INVALID_PARAMS,
        });
        expect(port.propose).not.toHaveBeenCalled();
      },
    );

    it('forwards raw arguments and host-bound caller to all five port methods and returns JSON', async () => {
      const port = createMockPort();
      const probe = createProbe(false);
      const cases: Array<{
        toolName: string;
        args: Record<string, unknown>;
        method: keyof BotDraftToolsPort;
      }> = [
        {
          toolName: BOT_LIST_TOOL_NAME,
          args: { scopeFilter: 'current', search: 'review' },
          method: 'list',
        },
        {
          toolName: BOT_GET_TOOL_NAME,
          args: { id: '11111111-1111-4111-8111-111111111111' },
          method: 'get',
        },
        {
          toolName: BOT_PROPOSE_TOOL_NAME,
          args: { draft: { name: 'PR Reviewer' }, clientKey: 'k1' },
          method: 'propose',
        },
        {
          toolName: BOT_PROPOSE_UPDATE_TOOL_NAME,
          args: {
            botId: '11111111-1111-4111-8111-111111111111',
            expectedRevision: 1,
            changes: { description: 'Updated' },
            rationale: 'Clearer scope',
          },
          method: 'proposeUpdate',
        },
        {
          toolName: BOT_DRAFT_STATUS_TOOL_NAME,
          args: { draftId: '22222222-2222-4222-8222-222222222222' },
          method: 'status',
        },
      ];

      for (const testCase of cases) {
        const reply = await handleBotDraftToolCall(
          testCase.toolName,
          testCase.args,
          PRIVILEGED_SESSION,
          {
            botDraftTools: port,
            botSessionProbe: probe,
            isChildCaller: () => false,
            getParentSessionId: () => null,
          },
        );
        expect(reply.isError).toBe(false);
        expect(port[testCase.method]).toHaveBeenCalledWith(testCase.args, {
          sessionId: 'session-tab-1',
          rootSessionId: 'session-tab-1',
          sessionKind: 'top-level',
          sessionTitle: null,
          workspaceRoot: '/repo/project',
          surface: 'chat',
        });
        const expectedResult = await (
          port[testCase.method] as jest.Mock
        ).mock.results.at(-1)?.value;
        expect(JSON.parse(reply.text)).toEqual(expectedResult);
      }
    });

    describe.each([
      [BOT_PROPOSE_TOOL_NAME, 'propose'],
      [BOT_PROPOSE_UPDATE_TOOL_NAME, 'proposeUpdate'],
    ] as const)('%s with many long diagnostics', (toolName, method) => {
      const replyFor = async (
        id: (index: number) => string,
        count: number,
      ): Promise<string> => {
        const port = createMockPort();
        const base = await port.propose({}, {} as BotDraftCaller);
        port[method].mockResolvedValue({
          ...base,
          changedFields: ['skills', 'toolRequirements'],
          diagnostics: Array.from({ length: count }, (_, i) => ({
            code: 'TOOL_UNRESOLVED',
            message: `Tool ${id(i)} is unavailable.`,
            field: 'toolRequirements',
            severity: 'warning' as const,
          })),
        });
        const reply = await handleBotDraftToolCall(
          toolName,
          {},
          PRIVILEGED_SESSION,
          {
            botDraftTools: port,
            botSessionProbe: createProbe(false),
            isChildCaller: () => false,
            getParentSessionId: () => null,
          },
        );
        expect(reply.isError).toBe(false);
        const budgeted = await applyToolResultBudget({
          toolName,
          text: reply.text,
          requestId: 1,
          spoolRoot: tmpdir(),
        });
        expect(budgeted.text).toBe(reply.text);
        return budgeted.text;
      };

      it.each([
        ['unpaired surrogates', (i: number) => `${i}`.padEnd(200, '\uD800')],
        [
          'rare characters',
          (i: number) => String.fromCharCode(0x3400 + i).repeat(200),
        ],
        [
          'plain ids',
          (i: number) => `mcp__server__tool_${i}_`.padEnd(200, 'x7'),
        ],
      ])('keeps the reply whole with %s', async (_name, id) => {
        const parsed = JSON.parse(await replyFor(id, 76));
        expect(parsed.draftId).toBe('22222222-2222-4222-8222-222222222222');
        const omitted = 76 - parsed.diagnostics.length;
        expect(omitted).toBeGreaterThan(0);
        expect(parsed.diagnostics.length).toBeGreaterThan(0);
        expect(parsed.message).toContain(
          `${omitted} more diagnostics are shown in the review card.`,
        );
        expect(BotProposeToolResultSchema.safeParse(parsed).success).toBe(true);
      });

      it('leaves an ordinary reply unchanged', async () => {
        const parsed = JSON.parse(await replyFor((i) => `Tool${i}`, 64));
        expect(parsed.diagnostics).toHaveLength(64);
        expect(parsed.message).not.toContain('more diagnostics');
      });
    });

    it('passes workspaceRoot: null when session workspace is unknown or blank', async () => {
      const port = createMockPort();
      const probe = createProbe(false);
      await handleBotDraftToolCall(
        BOT_LIST_TOOL_NAME,
        {},
        {
          sessionId: 'session-no-ws',
          binding: {
            kind: 'session',
            sessionId: 'session-no-ws',
            capability: 'privileged',
          },
          capability: 'privileged',
          workspaceRoot: '   ',
        },
        {
          botDraftTools: port,
          botSessionProbe: probe,
          isChildCaller: () => false,
          getParentSessionId: () => null,
        },
      );
      expect(port.list).toHaveBeenCalledWith(
        {},
        {
          sessionId: 'session-no-ws',
          rootSessionId: 'session-no-ws',
          sessionKind: 'top-level',
          sessionTitle: null,
          workspaceRoot: null,
          surface: 'chat',
        },
      );
    });
  });

  describe('error mapping', () => {
    it.each(BOT_DRAFT_TOOL_ERROR_CODES)(
      'passes fixed message for contract error code %s',
      async (code: BotDraftToolErrorCode) => {
        const port = createMockPort();
        const fixedMessage = `Fixed message for ${code}`;
        port.propose.mockRejectedValueOnce({ code, message: fixedMessage });
        const reply = await handleBotDraftToolCall(
          BOT_PROPOSE_TOOL_NAME,
          {},
          PRIVILEGED_SESSION,
          {
            botDraftTools: port,
            botSessionProbe: createProbe(false),
            isChildCaller: () => false,
            getParentSessionId: () => null,
          },
        );
        expect(reply).toEqual({
          isError: true,
          errorCode: code,
          text: fixedMessage,
        });
      },
    );

    it('falls back to default fixed message when contract error has blank message', async () => {
      const port = createMockPort();
      port.propose.mockRejectedValueOnce({ code: 'DRAFT_LIMIT', message: ' ' });
      const reply = await handleBotDraftToolCall(
        BOT_PROPOSE_TOOL_NAME,
        {},
        PRIVILEGED_SESSION,
        {
          botDraftTools: port,
          botSessionProbe: createProbe(false),
          isChildCaller: () => false,
          getParentSessionId: () => null,
        },
      );
      expect(reply).toEqual({
        isError: true,
        errorCode: 'DRAFT_LIMIT',
        text: BOT_DRAFT_TOOL_ERROR_MESSAGES.DRAFT_LIMIT,
      });
    });

    it('masks unknown and non-tool-code errors with fixed fallback and logs detail', async () => {
      const port = createMockPort();
      const logger = { warn: jest.fn() };
      port.get.mockRejectedValueOnce(
        new Error('SQLITE_CANTOPEN /Users/alice/private.db'),
      );
      const reply = await handleBotDraftToolCall(
        BOT_GET_TOOL_NAME,
        { id: 'x' },
        PRIVILEGED_SESSION,
        {
          botDraftTools: port,
          botSessionProbe: createProbe(false),
          isChildCaller: () => false,
          getParentSessionId: () => null,
          logger,
        },
      );
      expect(reply).toEqual({
        isError: true,
        text: BOT_DRAFT_REQUEST_FAILED_MESSAGE,
      });
      expect(reply.text).not.toContain('/Users/alice');
      expect(logger.warn).toHaveBeenCalledWith(
        '[MCP] bot draft tool request failed',
        expect.objectContaining({
          tool: BOT_GET_TOOL_NAME,
          error: 'SQLITE_CANTOPEN /Users/alice/private.db',
        }),
      );

      // An RPC-only error code like PERSISTENCE_UNAVAILABLE is not in BOT_DRAFT_TOOL_ERROR_CODES.
      port.status.mockRejectedValueOnce({
        code: 'PERSISTENCE_UNAVAILABLE',
        message: 'Bot draft storage is unavailable.',
      });
      const rpcErrorReply = await handleBotDraftToolCall(
        BOT_DRAFT_STATUS_TOOL_NAME,
        { draftId: 'x' },
        PRIVILEGED_SESSION,
        {
          botDraftTools: port,
          botSessionProbe: createProbe(false),
          isChildCaller: () => false,
          getParentSessionId: () => null,
          logger,
        },
      );
      expect(rpcErrorReply).toEqual({
        isError: true,
        text: BOT_DRAFT_REQUEST_FAILED_MESSAGE,
      });
    });

    it('returns NOT_FOUND when called with an unknown tool name', async () => {
      const reply = await handleBotDraftToolCall(
        'ptah_bot_unknown',
        {},
        PRIVILEGED_SESSION,
        {
          botDraftTools: createMockPort(),
          botSessionProbe: createProbe(false),
          isChildCaller: () => false,
          getParentSessionId: () => null,
        },
      );
      expect(reply).toEqual({
        isError: true,
        errorCode: 'NOT_FOUND',
        text: BOT_DRAFT_TOOL_ERROR_MESSAGES.NOT_FOUND,
      });
    });
  });
});
