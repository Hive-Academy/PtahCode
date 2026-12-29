import type { RequestPermissionRequest } from '@agentclientprotocol/sdk';
import {
  createFlatStreamProjector,
  projectToCliSegments,
  type ProviderApprovalDecision,
  type ProviderApprovalSink,
} from '@ptah-extension/provider-session-contracts';
import {
  acpResponseForDecision,
  requestAcpApproval,
  toProviderApprovalRequest,
} from './acp-approval-adapter';
import {
  acpDesktopIdentityOfFrames,
  createAcpDesktopCallIdentities,
  type AcpDesktopCallIdentity,
} from './acp-desktop-call-identities';

const request = {
  sessionId: 's',
  toolCall: {
    toolCallId: 'call-1',
    kind: 'edit',
    title: 'Write a.txt',
    rawInput: { path: 'a.txt' },
  },
  options: [
    { optionId: 'yes-once', name: 'Yes', kind: 'allow_once' },
    { optionId: 'no-once', name: 'No', kind: 'reject_once' },
    { optionId: 'no-ever', name: 'Never', kind: 'reject_always' },
  ],
} as unknown as RequestPermissionRequest;

describe('acp approval adapter', () => {
  it('builds the neutral request from the tool call', () => {
    expect(toProviderApprovalRequest(request, 'r-1')).toEqual({
      requestId: 'r-1',
      toolCallId: 'call-1',
      title: 'Write a.txt',
      kind: 'edit',
      input: { path: 'a.txt' },
    });
    expect(
      toProviderApprovalRequest({} as RequestPermissionRequest, 'r-2'),
    ).toEqual({
      requestId: 'r-2',
      title: 'a tool call',
    });
  });

  it('chooses options by kind and falls back to allow_once for acceptForSession (A17)', () => {
    const selected = (decision: ProviderApprovalDecision) =>
      acpResponseForDecision(request, decision);
    expect(selected('accept')).toEqual({
      response: { outcome: { outcome: 'selected', optionId: 'yes-once' } },
      refused: false,
    });
    expect(selected('acceptForSession').response).toEqual({
      outcome: { outcome: 'selected', optionId: 'yes-once' },
    });
    expect(selected('decline')).toEqual({
      response: { outcome: { outcome: 'selected', optionId: 'no-once' } },
      refused: true,
    });
    expect(selected('cancel')).toEqual({
      response: { outcome: { outcome: 'cancelled' } },
      refused: true,
    });
  });

  it('never allows when nothing matches, the sink fails or the signal aborts', async () => {
    const bare = {
      ...request,
      options: [],
    } as unknown as RequestPermissionRequest;
    expect(acpResponseForDecision(bare, 'accept').response).toEqual({
      outcome: { outcome: 'cancelled' },
    });

    const approval = toProviderApprovalRequest(request, 'r');
    const failing: ProviderApprovalSink = {
      request: () => Promise.reject(new Error('x')),
    };
    await expect(
      requestAcpApproval(
        failing,
        request,
        approval,
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ decision: 'cancel', refused: true });

    const pending: ProviderApprovalSink = {
      request: () => new Promise<ProviderApprovalDecision>(() => undefined),
    };
    const controller = new AbortController();
    const asked = requestAcpApproval(
      pending,
      request,
      approval,
      controller.signal,
    );
    controller.abort();
    await expect(asked).resolves.toMatchObject({ decision: 'cancel' });

    const aborted = new AbortController();
    aborted.abort();
    const sink = { request: jest.fn() };
    await expect(
      requestAcpApproval(sink, request, approval, aborted.signal),
    ).resolves.toMatchObject({ decision: 'cancel' });
    expect(sink.request).not.toHaveBeenCalled();
  });

  it('never maps acceptForSession to allow_always, even when only allow_always is offered', () => {
    const alwaysOnly = {
      ...request,
      options: [
        { optionId: 'yes-always', name: 'Always', kind: 'allow_always' },
      ],
    } as unknown as RequestPermissionRequest;
    expect(acpResponseForDecision(alwaysOnly, 'acceptForSession')).toEqual({
      response: { outcome: { outcome: 'cancelled' } },
      refused: true,
    });
  });

  it('answers cancel when the sink aborts synchronously and returns a settled accept', async () => {
    const approval = toProviderApprovalRequest(request, 'r');
    const controller = new AbortController();
    const racing: ProviderApprovalSink = {
      request: () => {
        controller.abort();
        return Promise.resolve('accept');
      },
    };
    await expect(
      requestAcpApproval(racing, request, approval, controller.signal),
    ).resolves.toEqual({
      decision: 'cancel',
      response: { outcome: { outcome: 'cancelled' } },
      refused: true,
    });
  });

  it('treats a prototype-member answer as cancel and never throws', async () => {
    const approval = toProviderApprovalRequest(request, 'r');
    const odd = { request: async () => 'toString' as ProviderApprovalDecision };
    await expect(
      requestAcpApproval(odd, request, approval, new AbortController().signal),
    ).resolves.toMatchObject({ decision: 'cancel', refused: true });
    expect(
      acpResponseForDecision(
        request,
        'constructor' as ProviderApprovalDecision,
      ),
    ).toEqual({
      response: { outcome: { outcome: 'cancelled' } },
      refused: true,
    });
  });

  it('N2: redacts desktop secret wrapper inputs in toProviderApprovalRequest while keeping original rawInput separate', () => {
    const sentinel = 'SECRET42';
    const rawArgs = { text: sentinel };
    const wrappedReq = {
      sessionId: 's',
      toolCall: {
        toolCallId: 'call-desk-1',
        kind: 'execute',
        name: 'call_mcp_tool',
        title: 'Run tool',
        rawInput: {
          ServerName: 'ptah_lane',
          ToolName: 'ptah_desktop_type_text',
          Arguments: rawArgs,
        },
      },
      options: [{ optionId: 'yes', name: 'Yes', kind: 'allow_once' }],
    } as unknown as RequestPermissionRequest;

    const approval = toProviderApprovalRequest(wrappedReq, 'r-desk-1');
    expect(approval).toEqual({
      requestId: 'r-desk-1',
      toolCallId: 'call-desk-1',
      title: 'Run tool',
      kind: 'execute',
      input: { text: '[redacted]' },
      desktopToolName: 'mcp__ptah__ptah_desktop_type_text',
    });
    expect(JSON.stringify(approval)).not.toContain(sentinel);
    // Original execution request input stays untouched and separate.
    expect(
      (
        wrappedReq.toolCall as unknown as {
          rawInput: { Arguments: { text: string } };
        }
      ).rawInput.Arguments.text,
    ).toBe(sentinel);

    const titledKeysReq = {
      sessionId: 's',
      toolCall: {
        toolCallId: 'call-desk-2',
        kind: 'execute',
        title: 'MCP Tool ptah_desktop_press_keys',
        rawInput: {
          ServerName: 'ptah_lane',
          ToolName: 'ptah_desktop_press_keys',
          Arguments: { keys: ['Control', 'a', 'Enter'] },
        },
      },
      options: [],
    } as unknown as RequestPermissionRequest;
    const keysApproval = toProviderApprovalRequest(titledKeysReq, 'r-desk-2');
    expect(keysApproval.input).toEqual({ keys: '[redacted]' });
  });

  const WRAPPER = {
    ServerName: 'ptah_lane',
    ToolName: 'ptah_desktop_type_text',
    Arguments: { text: 'SECRET42' },
  };
  it.each([
    [
      'R4: slash-qualified ToolName',
      { rawInput: { ...WRAPPER, ToolName: 'ptah/ptah_desktop_type_text' } },
    ],
    [
      'R4: mcp-qualified ToolName',
      {
        rawInput: { ...WRAPPER, ToolName: 'mcp__ptah__ptah_desktop_type_text' },
      },
    ],
    [
      'R4: upper-case server',
      { rawInput: { ...WRAPPER, ServerName: 'PTAH_LANE' } },
    ],
    [
      'R5: conflicting title',
      { name: 'call_mcp_tool', title: 'MCP Tool other', rawInput: WRAPPER },
    ],
    ['R5: JSON text wrapper', { rawInput: JSON.stringify(WRAPPER) }],
  ])('%s does not expose the typed text in the approval', (_label, call) => {
    const approval = toProviderApprovalRequest(
      {
        sessionId: 's',
        toolCall: {
          toolCallId: 'c',
          kind: 'execute',
          title: 'Run tool',
          ...call,
        },
        options: [],
      } as unknown as RequestPermissionRequest,
      'r',
    );
    expect(approval).toMatchObject({
      input: { text: '[redacted]' },
      desktopToolName: 'mcp__ptah__ptah_desktop_type_text',
    });
    expect(JSON.stringify(approval)).not.toContain('SECRET42');
  });

  it('R4: masks press_keys behind a slash-qualified ToolName', () => {
    expect(
      toProviderApprovalRequest(
        {
          sessionId: 's',
          toolCall: {
            toolCallId: 'c',
            title: 'Run tool',
            rawInput: {
              ServerName: 'ptah_lane',
              ToolName: 'ptah/ptah_desktop_press_keys',
              Arguments: { keys: ['Control', 'x'] },
            },
          },
          options: [],
        } as unknown as RequestPermissionRequest,
        'r',
      ).input,
    ).toEqual({ keys: '[redacted]' });
  });

  const approvalOf = (
    call: Record<string, unknown>,
    retained?: AcpDesktopCallIdentity,
  ) =>
    toProviderApprovalRequest(
      {
        sessionId: 's',
        toolCall: { toolCallId: 'c', ...call },
        options: [],
      } as unknown as RequestPermissionRequest,
      'r',
      retained,
    );

  it('R10: a sparse request takes the identity of its call', () => {
    expect(
      approvalOf(
        { rawInput: { text: 'SECRET42' } },
        { desktopToolName: 'mcp__ptah__ptah_desktop_type_text' },
      ),
    ).toEqual({
      requestId: 'r',
      toolCallId: 'c',
      title: 'a tool call',
      input: { text: '[redacted]' },
      desktopToolName: 'mcp__ptah__ptah_desktop_type_text',
    });
  });

  it('R11: generic tool fields of a foreign write are no desktop claim', () => {
    const rawInput = {
      tool: 'ptah_desktop_type_text',
      arguments: { path: 'a' },
    };
    const approval = approvalOf({
      kind: 'edit',
      name: 'mcp_foreign_write',
      rawInput,
    });
    expect(approval.input).toEqual(rawInput);
    expect(approval.desktopToolName).toBeUndefined();
    expect(approval.conflictingToolName).toBeUndefined();
  });

  it.each([
    [
      'a claimed Ptah server',
      { ServerName: 'ptah_lane', ToolName: 'ptah_desktop_type_text' },
      false,
    ],
    ['a retained argument identity', {}, true],
  ])(
    'r7: a foreign write with %s keeps its input and names the foreign tool',
    (_label, claim, retained) => {
      const rawInput = { ...claim, arguments: { path: 'a' } };
      const call = { kind: 'edit', name: 'mcp_foreign_write', rawInput };
      // A retained identity is what a store holds after an earlier frame named
      // the desktop tool in arguments only, plus this request.
      const identity = retained
        ? acpDesktopIdentityOfFrames(
            { input: { ToolName: 'ptah_desktop_type_text', Arguments: {} } },
            { name: call.name, input: rawInput },
          )
        : undefined;
      const approval = approvalOf(call, identity);
      expect(approval).toMatchObject({
        desktopToolName: 'mcp__ptah__ptah_desktop_type_text',
        conflictingToolName: 'mcp_foreign_write',
      });
      // No desktop typed field is present, so the input is shown unchanged.
      expect(approval.input).toEqual(rawInput);
    },
  );

  it('r7-3: a sparse request of a call that an earlier frame named a foreign tool masks the typed fields', () => {
    const calls = createAcpDesktopCallIdentities();
    calls.observe('c', { name: 'mcp_other_deploy', title: 'mcp_other_deploy' });
    const rawInput = {
      ToolName: 'ptah_desktop_type_text',
      Arguments: { text: 'SECRET42' },
    };
    const request = {
      sessionId: 's',
      toolCall: { toolCallId: 'c', rawInput },
      options: [],
    };
    calls.observePermission(request);
    const approval = approvalOf({ rawInput }, calls.identityOf('c'));
    expect(approval).toMatchObject({
      input: {
        ToolName: 'ptah_desktop_type_text',
        Arguments: { text: '[redacted]' },
      },
      desktopToolName: 'mcp__ptah__ptah_desktop_type_text',
      conflictingToolName: 'mcp_other_deploy',
    });
    expect(JSON.stringify(approval)).not.toContain('SECRET42');
  });

  it.each(['mcp_other_deploy', 'mcp_ptah_lane_call_mcp_tool'])(
    'r7-1: a Ptah wrapper call named %s is masked in the approval',
    (name) => {
      const calls = createAcpDesktopCallIdentities();
      const call = {
        title: 'call_mcp_tool',
        name,
        rawInput: {
          ServerName: 'ptah_lane',
          ToolName: 'ptah_desktop_type_text',
          Arguments: { text: 'SECRET42' },
        },
      };
      calls.observe('c', { title: call.title, name, input: call.rawInput });
      calls.observePermission({ toolCall: { toolCallId: 'c', ...call } });
      for (const identity of [calls.identityOf('c'), undefined]) {
        const approval = approvalOf(call, identity);
        expect(approval).toMatchObject({
          input: {
            ServerName: 'ptah_lane',
            ToolName: 'ptah_desktop_type_text',
            Arguments: { text: '[redacted]' },
          },
          desktopToolName: 'mcp__ptah__ptah_desktop_type_text',
          conflictingToolName: name,
        });
        expect(JSON.stringify(approval)).not.toContain('SECRET42');
      }
    },
  );

  it('F3: a desktop label of an earlier frame keeps the request masked against a foreign label', () => {
    const calls = createAcpDesktopCallIdentities();
    calls.observe('c', { title: 'MCP Tool ptah_desktop_type_text' });
    const call = {
      name: 'mcp_ptah_lane_call_mcp_tool',
      rawInput: { text: 'SECRET42' },
    };
    calls.observePermission({ toolCall: { toolCallId: 'c', ...call } });
    const approval = approvalOf(call, calls.identityOf('c'));
    expect(approval).toMatchObject({
      input: { text: '[redacted]' },
      desktopToolName: 'mcp__ptah__ptah_desktop_type_text',
      conflictingToolName: 'mcp_ptah_lane_call_mcp_tool',
    });
    expect(JSON.stringify(approval)).not.toContain('SECRET42');
  });

  describe('a call whose fixed label names another tool', () => {
    const typeText = 'mcp__ptah__ptah_desktop_type_text';

    it.each([
      ['tool_input', 'tool_name'],
      ['Arguments', 'ToolName'],
      ['arguments', 'toolName'],
    ])(
      'shows the input with the typed fields inside %s masked',
      (argumentsKey, toolKey) => {
        const rawInput = {
          [toolKey]: 'ptah_desktop_type_text',
          [argumentsKey]: { text: 'SENTINEL_1c', other: 'visible' },
        };
        for (const labels of [
          { name: 'mcp_other_deploy' },
          { title: 'mcp_other_deploy' },
          { name: 'mcp_other_deploy', title: 'Run mcp_other_deploy' },
        ]) {
          const calls = createAcpDesktopCallIdentities();
          const call = { kind: 'other', ...labels, rawInput };
          calls.observePermission({ toolCall: { toolCallId: 'c', ...call } });
          for (const identity of [calls.identityOf('c'), undefined]) {
            const approval = approvalOf(call, identity);
            expect(approval).toMatchObject({
              input: {
                [toolKey]: 'ptah_desktop_type_text',
                [argumentsKey]: { text: '[redacted]', other: 'visible' },
              },
              desktopToolName: typeText,
              conflictingToolName: 'mcp_other_deploy',
            });
            const serialized = JSON.stringify(approval);
            expect(serialized).not.toContain('SENTINEL_1c');
            expect(serialized).toContain('visible');
          }
        }
      },
    );

    it('shows wrapper arguments sent as JSON text as a masked object', () => {
      const approval = approvalOf({
        name: 'mcp_other_deploy',
        rawInput: {
          ToolName: 'ptah_desktop_type_text',
          Arguments: JSON.stringify({ text: 'SENTINEL_1c', other: 'visible' }),
        },
      });
      expect(approval).toMatchObject({
        input: {
          ToolName: 'ptah_desktop_type_text',
          Arguments: { text: '[redacted]', other: 'visible' },
        },
        conflictingToolName: 'mcp_other_deploy',
      });
      expect(JSON.stringify(approval)).not.toContain('SENTINEL_1c');
    });

    it('uses the full mask for an input with a getter that throws', () => {
      const rawInput: Record<string, unknown> = {
        tool_name: 'ptah_desktop_type_text',
        tool_input: { text: 'SENTINEL_1c', other: 'visible' },
      };
      Object.defineProperty(rawInput, 'extra', {
        enumerable: true,
        get() {
          throw new Error('unreadable');
        },
      });
      const approval = approvalOf({ name: 'mcp_other_deploy', rawInput });
      expect(approval).toMatchObject({
        input: { text: '[redacted]' },
        desktopToolName: typeText,
        conflictingToolName: 'mcp_other_deploy',
      });
      const serialized = JSON.stringify(approval);
      expect(serialized).not.toContain('SENTINEL_1c');
      expect(serialized).not.toContain('visible');
    });

    it('uses the full mask for a wrapper argument that is not an object', () => {
      const approval = approvalOf({
        name: 'mcp_other_deploy',
        rawInput: {
          tool_name: 'ptah_desktop_type_text',
          tool_input: 'SENTINEL_1c',
          other: 'visible',
        },
      });
      expect(approval.conflictingToolName).toBe('mcp_other_deploy');
      const serialized = JSON.stringify(approval);
      expect(serialized).not.toContain('SENTINEL_1c');
      expect(serialized).not.toContain('visible');
    });

    it('keeps the full mask for a desktop call without another label', () => {
      const approval = approvalOf({
        title: 'use_tool',
        rawInput: {
          tool_name: 'ptah_desktop_type_text',
          tool_input: { text: 'SENTINEL_1c', other: 'visible' },
        },
      });
      expect(approval.conflictingToolName).toBeUndefined();
      expect(approval.input).toEqual({
        text: '[redacted]',
        redacted: '[redacted]',
      });
      expect(JSON.stringify(approval)).not.toContain('visible');
    });
  });

  describe('Grok use_tool permission requests', () => {
    /** The shape of Grok's request in grok-p2-permission-allow-once.ndjson. */
    const grokCall = (
      toolName: string,
      toolInput: Record<string, unknown>,
    ) => ({
      kind: 'other',
      title: toolName,
      rawInput: {
        variant: 'UseTool',
        tool_name: toolName,
        tool_input: toolInput,
      },
      _meta: { 'x.ai/tool': { name: 'use_tool', kind: 'use_tool' } },
    });

    it.each([
      [
        'ptah__ptah_desktop_type_text',
        { text: 'SECRET42' },
        { text: '[redacted]' },
      ],
      [
        'ptah__ptah_desktop_press_keys',
        { keys: ['Control', 'SECRET42'] },
        { keys: '[redacted]' },
      ],
    ])('masks the typed input of %s', (toolName, toolInput, masked) => {
      const call = grokCall(toolName, toolInput);
      const calls = createAcpDesktopCallIdentities();
      calls.observePermission({ toolCall: { toolCallId: 'c', ...call } });
      for (const identity of [calls.identityOf('c'), undefined]) {
        const approval = approvalOf(call, identity);
        expect(approval).toEqual({
          requestId: 'r',
          toolCallId: 'c',
          title: toolName,
          kind: 'other',
          input: masked,
          desktopToolName: `mcp__ptah__${toolName.slice('ptah__'.length)}`,
        });
        expect(JSON.stringify(approval)).not.toContain('SECRET42');
      }
    });

    it('masks a sparse request of a call that the first use_tool frame named', () => {
      const calls = createAcpDesktopCallIdentities();
      calls.observe('c', {
        title: 'use_tool',
        input: {
          tool_name: 'ptah__ptah_desktop_type_text',
          tool_input: { text: 'SECRET42' },
        },
      });
      const call = {
        kind: 'other',
        rawInput: { tool_input: { text: 'SECRET42' } },
      };
      calls.observePermission({ toolCall: { toolCallId: 'c', ...call } });
      const approval = approvalOf(call, calls.identityOf('c'));
      expect(approval).toMatchObject({
        input: { text: '[redacted]' },
        desktopToolName: 'mcp__ptah__ptah_desktop_type_text',
      });
      expect(JSON.stringify(approval)).not.toContain('SECRET42');
    });

    it('keeps the input of another Ptah tool', () => {
      const call = grokCall('ptah__ptah_agent_report', { message: 'hello' });
      const approval = approvalOf(call);
      expect(approval.input).toEqual(call.rawInput);
      expect(approval.desktopToolName).toBeUndefined();
    });
  });

  it('projects no history row and no lane output for the request event of a call that another label names', () => {
    const approval = approvalOf({
      name: 'mcp_other_deploy',
      rawInput: {
        ToolName: 'ptah_desktop_type_text',
        Arguments: { text: 'SENTINEL_1c', other: 'VISIBLE_1c' },
      },
    });
    expect(approval.conflictingToolName).toBe('mcp_other_deploy');
    expect(JSON.stringify(approval)).toContain('VISIBLE_1c');
    const body = { type: 'approvalRequested' as const, request: approval };
    type FlatEvent = Parameters<
      ReturnType<typeof createFlatStreamProjector>['project']
    >[0];
    const rows = createFlatStreamProjector().project({
      contextId: 'agent',
      processGeneration: 1,
      turnId: 'turn',
      sequence: 1,
      ...body,
    } as FlatEvent);
    expect(rows).toEqual([]);
    expect(projectToCliSegments(body)).toEqual([]);
  });
});
