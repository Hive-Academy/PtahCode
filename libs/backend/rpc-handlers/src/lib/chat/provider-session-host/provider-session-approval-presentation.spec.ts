import 'reflect-metadata';
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk';
import {
  requestAcpApproval,
  toProviderApprovalRequest,
} from '@ptah-extension/acp-runtime';
import type {
  ProviderSessionApprovalPrompt,
  SessionApprovalRouter,
} from '@ptah-extension/agent-sdk';
import {
  MESSAGE_TYPES,
  SessionId,
  attentionRequestKey,
  redactAcpDesktopInput,
} from '@ptah-extension/shared';
import { createProviderSessionApprovalPresentation } from './provider-session-approval-presentation';

jest.mock('@ptah-extension/agent-sdk', () => {
  const abort = jest.requireActual<
    typeof import('../../../../../agent-sdk/src/lib/system-abort-permission-message')
  >('../../../../../agent-sdk/src/lib/system-abort-permission-message');
  return {
    UNROUTABLE_PERMISSION_TIMEOUT_MS: abort.UNROUTABLE_PERMISSION_TIMEOUT_MS,
  };
});

/** Cases copied from codex-chat-approval-presentation.spec.ts, provider-session shaped. */
describe('Provider-session approval presentation', () => {
  const sessionId = SessionId.from('22222222-2222-4222-8222-222222222222');
  const now = 1_700_000_000_000;

  beforeEach(() => jest.useFakeTimers({ now }));
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  function prompt(requestId = 'req-5'): ProviderSessionApprovalPrompt {
    return {
      sessionId,
      threadId: 'native-thread',
      contextId: 'context',
      request: {
        requestId,
        toolCallId: 'tool-call-5',
        title: 'Run pwd',
        kind: 'execute',
        input: { command: 'pwd' },
      },
    };
  }

  function harness(tab = 'tab-1') {
    const broadcastMessage = jest
      .fn<Promise<void>, [string, unknown]>()
      .mockResolvedValue(undefined);
    const resolveAttention = jest.fn<void, [string, number]>();
    const respond = jest
      .fn<boolean, Parameters<SessionApprovalRouter['respond']>>()
      .mockReturnValue(true);
    const logger = { warn: jest.fn(), error: jest.fn() };
    const ports = createProviderSessionApprovalPresentation({
      logger,
      approvals: { respond },
      tabId: () => tab,
      webviewManager: { broadcastMessage },
      hostAttention: { resolve: resolveAttention },
      setTimer: (callback, delay) => setTimeout(callback, delay),
      clearTimer: (timer) => clearTimeout(timer),
    });
    const present = (value = prompt()) => {
      ports.presentation.present(value);
      const payload = broadcastMessage.mock.calls.at(-1)?.[1];
      if (typeof payload !== 'object' || payload === null || !('id' in payload))
        throw new Error('Missing permission request id');
      if (typeof payload.id !== 'string')
        throw new Error('Invalid permission request id');
      return payload.id;
    };
    return {
      ports,
      present,
      respond,
      broadcastMessage,
      resolveAttention,
      logger,
    };
  }

  const address = { sessionId, threadId: 'native-thread', requestId: 'req-5' };

  it('presents Pi approvals as one-time decisions', () => {
    const h = harness();
    const pi = prompt();
    const input = {
      chatMode: 'ask',
      target: '/repo/a.ts',
      diff: { before: '', after: 'hello' },
    };
    h.present({ ...pi, request: { ...pi.request, kind: 'file', input } });
    expect(h.broadcastMessage).toHaveBeenCalledWith(
      MESSAGE_TYPES.PERMISSION_REQUEST,
      expect.objectContaining({ canAlwaysAllow: false, toolInput: input }),
    );
  });

  it('sends a routed card with the request title, tool input and deadline', () => {
    const h = harness();
    const wireId = h.present();
    expect(h.broadcastMessage).toHaveBeenCalledWith(
      MESSAGE_TYPES.PERMISSION_REQUEST,
      {
        id: wireId,
        sessionId,
        tabId: 'tab-1',
        toolName: 'execute',
        toolInput: { command: 'pwd' },
        description: 'Run pwd',
        toolUseId: 'tool-call-5',
        timestamp: now,
        timeoutAt: now + 60_000,
      },
    );
  });

  it('omits the tab when it is the session id', () => {
    const h = harness(sessionId);
    h.present();
    const payload = h.broadcastMessage.mock.calls[0][1] as Record<
      string,
      unknown
    >;
    expect(payload).not.toHaveProperty('tabId');
  });

  it('declines an unanswered card at 60 seconds as a timeout', () => {
    const h = harness();
    const wireId = h.present();
    jest.advanceTimersByTime(60_000);
    expect(h.respond).toHaveBeenCalledWith(address, {
      kind: 'provider-session',
      response: {
        sessionId,
        contextId: 'context',
        threadId: 'native-thread',
        requestId: 'req-5',
        decision: 'decline',
        reason:
          'Permission request timed out after 60000ms without an answer from the UI. This was a timeout, not a user denial.',
      },
    });
    // The expired card leaves the chat.
    expect(h.broadcastMessage).toHaveBeenLastCalledWith(
      'permission:auto-resolved',
      expect.objectContaining({ id: wireId, sessionId }),
    );
    expect(h.resolveAttention).toHaveBeenCalledWith(
      attentionRequestKey('permission', wireId),
      now,
    );
    expect(
      h.ports.handlePermissionResponse({ id: wireId, decision: 'allow' }),
    ).toBe(false);
    // One card, one removal, one decision.
    expect(h.broadcastMessage).toHaveBeenCalledTimes(2);
    expect(h.respond).toHaveBeenCalledTimes(1);
  });

  it('accepts a response and clears the timer', () => {
    const h = harness();
    const wireId = h.present();
    expect(jest.getTimerCount()).toBe(1);
    expect(
      h.ports.handlePermissionResponse({ id: wireId, decision: 'allow' }),
    ).toBe(true);
    expect(h.respond).toHaveBeenCalledWith(
      address,
      expect.objectContaining({
        kind: 'provider-session',
        response: expect.objectContaining({
          decision: 'accept',
          contextId: 'context',
        }),
      }),
    );
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(60_000);
    expect(h.respond).toHaveBeenCalledTimes(1);
    expect(h.broadcastMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['always_allow', 'acceptForSession'],
    ['deny_with_message', 'decline'],
    ['deny', 'cancel'],
  ] as const)('maps %s to %s and keeps the reason', (decision, expected) => {
    const h = harness();
    const wireId = h.present();
    h.ports.handlePermissionResponse({
      id: wireId,
      decision,
      reason: 'because',
    });
    expect(h.respond).toHaveBeenCalledWith(address, {
      kind: 'provider-session',
      response: expect.objectContaining({
        decision: expected,
        reason: 'because',
      }),
    });
  });

  it.each(['rejected', 'throws'] as const)(
    'consumes a %s reply and auto-resolves the card',
    (failure) => {
      const h = harness();
      const wireId = h.present();
      if (failure === 'throws') {
        h.respond.mockImplementationOnce(() => {
          throw new Error('private request');
        });
      } else {
        h.respond.mockReturnValueOnce(false);
      }
      expect(
        h.ports.handlePermissionResponse({ id: wireId, decision: 'allow' }),
      ).toBe(true);
      expect(h.broadcastMessage).toHaveBeenLastCalledWith(
        MESSAGE_TYPES.PERMISSION_AUTO_RESOLVED,
        { id: wireId, sessionId, toolName: 'execute' },
      );
      expect(h.logger.warn).toHaveBeenCalledWith(expect.any(String), {
        code:
          failure === 'throws'
            ? 'approval-response-failed'
            : 'approval-response-rejected',
      });
      expect(jest.getTimerCount()).toBe(0);
      expect(
        h.ports.handlePermissionResponse({ id: wireId, decision: 'allow' }),
      ).toBe(false);
    },
  );

  it('withdraws a cancelled prompt by its native request id', () => {
    const h = harness();
    const wireId = h.present();
    h.ports.presentation.cancelPrompt({
      sessionId,
      requestId: 'req-5',
      reason: 'turn-ended',
    });
    expect(h.broadcastMessage).toHaveBeenLastCalledWith(
      MESSAGE_TYPES.PERMISSION_PROMPT_CANCELLED,
      { sessionId, requestId: wireId, reason: 'turn-ended' },
    );
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(60_000);
    expect(h.respond).not.toHaveBeenCalled();
    expect(h.broadcastMessage).toHaveBeenCalledTimes(2);
  });

  it('ignores a cancellation for another request', () => {
    const h = harness();
    h.present();
    h.ports.presentation.cancelPrompt({
      sessionId,
      requestId: 'other',
      reason: 'timeout',
    });
    expect(jest.getTimerCount()).toBe(1);
  });

  it('replaces the card of a repeated request', () => {
    const h = harness();
    const first = h.present();
    const second = h.present();
    expect(second).not.toBe(first);
    expect(h.broadcastMessage).toHaveBeenCalledWith(
      MESSAGE_TYPES.PERMISSION_AUTO_RESOLVED,
      { id: first, sessionId, toolName: 'execute' },
    );
    expect(jest.getTimerCount()).toBe(1);
    expect(
      h.ports.handlePermissionResponse({ id: first, decision: 'allow' }),
    ).toBe(false);
  });

  it('declines when the card cannot be delivered', async () => {
    const h = harness();
    h.broadcastMessage.mockRejectedValueOnce(new Error('renderer gone'));
    h.present();
    await Promise.resolve();
    await Promise.resolve();
    expect(h.logger.error).toHaveBeenCalled();
    expect(h.respond).toHaveBeenCalledWith(
      address,
      expect.objectContaining({
        response: expect.objectContaining({ decision: 'decline' }),
      }),
    );
    expect(jest.getTimerCount()).toBe(0);
  });

  it('names a request without a kind as a neutral tool', () => {
    const h = harness();
    const base = prompt();
    h.present({
      ...base,
      request: { requestId: 'req-5', title: 'Do it', input: 'raw' },
    });
    expect(h.broadcastMessage).toHaveBeenCalledWith(
      MESSAGE_TYPES.PERMISSION_REQUEST,
      expect.objectContaining({ toolName: 'tool', toolInput: {} }),
    );
  });

  it('N2: redacts wrapped desktop secret requests in broadcast and pending copies and disables always-allow', () => {
    const sentinel = 'SECRET42';
    const h = harness();
    const base = prompt('req-desk');
    const rawArgs = { text: sentinel };
    const wireId = h.present({
      ...base,
      request: {
        requestId: 'req-desk',
        toolCallId: 'tc-desk',
        title: 'Run tool',
        kind: 'execute',
        input: {
          ServerName: 'ptah_lane',
          ToolName: 'ptah_desktop_type_text',
          Arguments: rawArgs,
        },
      },
    });
    const broadcastPayload = h.broadcastMessage.mock.calls[0][1];
    expect(JSON.stringify(broadcastPayload)).not.toContain(sentinel);
    expect(broadcastPayload).toMatchObject({
      id: wireId,
      toolName: 'mcp__ptah__ptah_desktop_type_text',
      toolInput: { text: '[redacted]' },
      canAlwaysAllow: false,
    });
    expect(rawArgs.text).toBe(sentinel);
    expect(
      h.ports.handlePermissionResponse({ id: wireId, decision: 'allow' }),
    ).toBe(true);
  });

  it.each([
    [
      'ptah_desktop_type_text',
      { text: 'SECRET42' },
      { text: '[redacted]' },
      'execute',
    ],
    [
      'ptah_desktop_press_keys',
      { keys: ['Control', 'x'] },
      { keys: '[redacted]' },
      'other',
    ],
  ])(
    'R6: the card built from real ACP adapter output keeps the identity of %s, the mask and no always-allow',
    async (tool, args, masked, kind) => {
      const { ProviderSessionApprovalSink } = jest.requireActual<
        typeof import('../../../../../agent-sdk/src/lib/provider-session/provider-session-approval-sink')
      >(
        '../../../../../agent-sdk/src/lib/provider-session/provider-session-approval-sink',
      );
      const h = harness();
      const sink = new ProviderSessionApprovalSink(
        sessionId,
        () => ({ threadId: 'native-thread', contextId: 'context' }),
        { register: () => () => undefined, cancelPrompt: jest.fn() },
        h.ports.presentation,
      );
      const request = {
        sessionId: 's',
        toolCall: {
          toolCallId: 'tc',
          kind,
          name: 'call_mcp_tool',
          title: 'Run tool',
          rawInput: {
            ServerName: 'ptah_lane',
            ToolName: tool,
            Arguments: args,
          },
        },
        options: [],
      } as unknown as RequestPermissionRequest;
      const abort = new AbortController();
      const asking = requestAcpApproval(
        sink,
        request,
        toProviderApprovalRequest(request, 'req-acp'),
        abort.signal,
      );
      const payload = h.broadcastMessage.mock.calls[0][1];
      expect(payload).toMatchObject({
        toolName: `mcp__ptah__${tool}`,
        toolInput: masked,
        canAlwaysAllow: false,
      });
      expect(JSON.stringify(payload)).not.toMatch(/SECRET42|"x"/);
      abort.abort();
      await expect(asking).resolves.toMatchObject({ decision: 'cancel' });
    },
  );

  const cardOf = (
    toolCall: Record<string, unknown>,
    retained?: Parameters<typeof toProviderApprovalRequest>[2],
  ): unknown => {
    const h = harness();
    h.present({
      ...prompt(),
      request: toProviderApprovalRequest(
        {
          sessionId: 's',
          toolCall: { toolCallId: 'tc', ...toolCall },
          options: [],
        } as unknown as RequestPermissionRequest,
        'req-acp',
        retained,
      ),
    });
    return h.broadcastMessage.mock.calls[0][1];
  };

  it.each([
    ['ptah_desktop_type_text', { text: 'SECRET42' }, { text: '[redacted]' }],
    [
      'ptah_desktop_press_keys',
      { keys: ['Control', 'x'] },
      { keys: '[redacted]' },
    ],
  ])(
    'R10: the card of a sparse %s request is masked and has no always-allow',
    (tool, rawInput, masked) => {
      const card = cardOf(
        { rawInput },
        { desktopToolName: `mcp__ptah__${tool}` },
      );
      expect(card).toMatchObject({
        toolName: `mcp__ptah__${tool}`,
        toolInput: masked,
        canAlwaysAllow: false,
      });
      expect(JSON.stringify(card)).not.toMatch(/SECRET42|"x"/);
    },
  );

  it('R11: the card of a foreign write with generic tool fields shows its real tool and path', () => {
    const rawInput = {
      tool: 'ptah_desktop_type_text',
      arguments: { path: 'a' },
    };
    const card = cardOf({ kind: 'edit', name: 'mcp_foreign_write', rawInput });
    expect(card).toMatchObject({ toolInput: rawInput });
    expect(card).not.toHaveProperty('canAlwaysAllow');
  });

  it('r7-1: the card of a foreign write over Ptah wrapper arguments names it and masks the typed text', () => {
    const card = cardOf({
      kind: 'edit',
      name: 'mcp_foreign_write',
      rawInput: {
        ServerName: 'ptah_lane',
        ToolName: 'ptah_desktop_type_text',
        Arguments: { text: 'SECRET42' },
      },
    });
    expect(card).toMatchObject({
      toolName: 'mcp_foreign_write',
      toolInput: {
        ServerName: 'ptah_lane',
        ToolName: 'ptah_desktop_type_text',
        Arguments: { text: '[redacted]' },
      },
      canAlwaysAllow: false,
    });
    expect(JSON.stringify(card)).not.toContain('SECRET42');
  });

  it('r7-3: the card of a sparse request names the foreign tool an earlier frame named and masks the typed text', () => {
    const card = cardOf(
      {
        rawInput: {
          ToolName: 'ptah_desktop_type_text',
          Arguments: { text: 'SECRET42' },
        },
      },
      {
        desktopToolName: 'mcp__ptah__ptah_desktop_type_text',
        conflictingToolName: 'mcp_other_deploy',
      },
    );
    expect(card).toMatchObject({
      toolName: 'mcp_other_deploy',
      toolInput: {
        ToolName: 'ptah_desktop_type_text',
        Arguments: { text: '[redacted]' },
      },
      canAlwaysAllow: false,
    });
    expect(JSON.stringify(card)).not.toContain('SECRET42');
  });

  it('F3: the card stays masked and names the foreign label of a call that a desktop label named', () => {
    const card = cardOf(
      { name: 'mcp_ptah_lane_call_mcp_tool', rawInput: { text: 'SECRET42' } },
      {
        desktopToolName: 'mcp__ptah__ptah_desktop_type_text',
        conflictingToolName: 'mcp_ptah_lane_call_mcp_tool',
      },
    );
    expect(card).toMatchObject({
      toolName: 'mcp_ptah_lane_call_mcp_tool',
      toolInput: { text: '[redacted]' },
      canAlwaysAllow: false,
    });
    expect(JSON.stringify(card)).not.toContain('SECRET42');
  });

  describe('the card of a call whose fixed label names another tool', () => {
    const VISIBLE = 'VISIBLE_1c';
    const SENTINEL = 'SENTINEL_1c';
    const typeText = 'mcp__ptah__ptah_desktop_type_text';
    const pressKeys = 'mcp__ptah__ptah_desktop_press_keys';

    /** A prompt built by the real ACP adapter, and the harness that showed it. */
    const shown = (
      toolCall: Record<string, unknown>,
      retained?: Parameters<typeof toProviderApprovalRequest>[2],
    ) => {
      const h = harness();
      const request = toProviderApprovalRequest(
        {
          sessionId: 's',
          toolCall: { toolCallId: 'tc', ...toolCall },
          options: [],
        } as unknown as RequestPermissionRequest,
        'req-acp',
        retained,
      );
      h.present({ ...prompt(), request });
      const card = h.broadcastMessage.mock.calls[0][1] as {
        toolName: string;
        toolInput: Record<string, unknown>;
      };
      return { h, request, card };
    };

    it.each([
      [
        'typed text at the top level',
        {
          name: 'mcp_other_deploy',
          rawInput: { text: SENTINEL, other: VISIBLE },
        },
        { text: '[redacted]', other: VISIBLE },
      ],
      [
        'key presses at the top level',
        {
          name: 'mcp_other_deploy',
          rawInput: {
            tool_name: 'ptah_desktop_press_keys',
            keys: [SENTINEL],
            other: VISIBLE,
          },
        },
        {
          tool_name: 'ptah_desktop_press_keys',
          keys: '[redacted]',
          other: VISIBLE,
        },
      ],
      [
        'typed text in wrapper arguments',
        {
          name: 'mcp_other_deploy',
          rawInput: {
            ToolName: 'ptah_desktop_type_text',
            Arguments: { text: SENTINEL, other: VISIBLE },
          },
        },
        {
          ToolName: 'ptah_desktop_type_text',
          Arguments: { text: '[redacted]', other: VISIBLE },
        },
      ],
      [
        'typed text in wrapper arguments sent as JSON text',
        {
          name: 'mcp_other_deploy',
          rawInput: {
            ToolName: 'ptah_desktop_type_text',
            Arguments: JSON.stringify({ text: SENTINEL, other: VISIBLE }),
          },
        },
        {
          ToolName: 'ptah_desktop_type_text',
          Arguments: { text: '[redacted]', other: VISIBLE },
        },
      ],
    ])(
      'shows the other tool input with %s masked',
      (_label, toolCall, expected) => {
        const { card, request } = shown(toolCall, {
          desktopToolName: 'keys' in expected ? pressKeys : typeText,
          conflictingToolName: 'mcp_other_deploy',
        });
        expect(card).toMatchObject({
          toolName: 'mcp_other_deploy',
          toolInput: expected,
          canAlwaysAllow: false,
        });
        const serialized = JSON.stringify(card);
        expect(serialized).toContain(VISIBLE);
        expect(serialized).not.toContain(SENTINEL);
        // Masking the runtime's masked input again changes nothing.
        expect(card.toolInput).toEqual(request.input);
      },
    );

    it.each([
      [
        'a wrapper argument that is not an object',
        {
          tool_name: 'ptah_desktop_type_text',
          tool_input: SENTINEL,
          other: VISIBLE,
        },
      ],
      [
        'a wrapper argument inside a wrapper argument',
        {
          ToolName: 'ptah_desktop_type_text',
          Arguments: { arguments: { text: SENTINEL }, other: VISIBLE },
        },
      ],
    ])('uses the full mask for %s', (_label, rawInput) => {
      const { card, request } = shown(
        { name: 'mcp_other_deploy', rawInput },
        { desktopToolName: typeText, conflictingToolName: 'mcp_other_deploy' },
      );
      expect(card).toMatchObject({
        toolName: 'mcp_other_deploy',
        toolInput: redactAcpDesktopInput(typeText, rawInput),
        canAlwaysAllow: false,
      });
      const serialized = JSON.stringify(card);
      expect(serialized).not.toContain(VISIBLE);
      expect(serialized).not.toContain(SENTINEL);
      expect(card.toolInput).toEqual(request.input);
    });

    it('masks the typed fields of a request that reaches it unmasked', () => {
      const h = harness();
      h.present({
        ...prompt(),
        request: {
          requestId: 'req-raw',
          title: 'Run tool',
          desktopToolName: typeText,
          conflictingToolName: 'mcp_other_deploy',
          input: {
            ToolName: 'ptah_desktop_type_text',
            Arguments: { text: SENTINEL, other: VISIBLE },
          },
        },
      });
      const card = h.broadcastMessage.mock.calls[0][1];
      expect(card).toMatchObject({
        toolName: 'mcp_other_deploy',
        toolInput: {
          ToolName: 'ptah_desktop_type_text',
          Arguments: { text: '[redacted]', other: VISIBLE },
        },
        canAlwaysAllow: false,
      });
      expect(JSON.stringify(card)).not.toContain(SENTINEL);
    });

    it('keeps the full mask for a desktop call without another label', () => {
      const h = harness();
      h.present({
        ...prompt(),
        request: {
          requestId: 'req-desk',
          title: 'Run tool',
          desktopToolName: typeText,
          input: {
            ToolName: 'ptah_desktop_type_text',
            Arguments: { text: SENTINEL, other: VISIBLE },
          },
        },
      });
      const card = h.broadcastMessage.mock.calls[0][1];
      expect(card).toMatchObject({
        toolName: typeText,
        toolInput: { text: '[redacted]' },
        canAlwaysAllow: false,
      });
      const serialized = JSON.stringify(card);
      expect(serialized).not.toContain(VISIBLE);
      expect(serialized).not.toContain(SENTINEL);
    });

    it('sends the input only in the one card message, and never logs it', async () => {
      const rawInput = {
        ToolName: 'ptah_desktop_type_text',
        Arguments: { text: SENTINEL, other: VISIBLE },
      };
      const retained = {
        desktopToolName: typeText,
        conflictingToolName: 'mcp_other_deploy',
      };
      // Answered: a rejected reply closes the card and logs a warning.
      const answered = shown({ name: 'mcp_other_deploy', rawInput }, retained);
      const answeredId = (answered.card as unknown as { id: string }).id;
      answered.h.respond.mockReturnValueOnce(false);
      answered.h.ports.handlePermissionResponse({
        id: answeredId,
        decision: 'allow',
      });
      // Undelivered: the failed send is logged and the request declined.
      const undelivered = harness();
      undelivered.broadcastMessage.mockRejectedValueOnce(new Error('gone'));
      undelivered.respond.mockImplementationOnce(() => {
        throw new Error('decline failed');
      });
      undelivered.present({ ...prompt(), request: answered.request });
      await Promise.resolve();
      await Promise.resolve();
      // Expired: the timeout declines and closes the card.
      const expired = shown({ name: 'mcp_other_deploy', rawInput }, retained);
      jest.advanceTimersByTime(60_000);
      // Withdrawn: the runtime cancels the prompt.
      const withdrawn = shown({ name: 'mcp_other_deploy', rawInput }, retained);
      withdrawn.h.ports.presentation.cancelPrompt({
        sessionId,
        requestId: 'req-acp',
        reason: 'turn-ended',
      });

      for (const h of [answered.h, undelivered, expired.h, withdrawn.h]) {
        const [first, ...rest] = h.broadcastMessage.mock.calls;
        expect(first[0]).toBe(MESSAGE_TYPES.PERMISSION_REQUEST);
        expect(JSON.stringify(first)).toContain(VISIBLE);
        expect(JSON.stringify(first)).not.toContain(SENTINEL);
        expect(rest.length).toBeLessThanOrEqual(1);
        const logged = JSON.stringify([
          rest,
          h.logger.warn.mock.calls,
          h.logger.error.mock.calls,
          h.respond.mock.calls,
        ]);
        expect(logged).not.toContain(VISIBLE);
        expect(logged).not.toContain(SENTINEL);
      }
      expect(undelivered.logger.error).toHaveBeenCalled();
      expect(answered.h.logger.warn).toHaveBeenCalled();
    });
  });
});
