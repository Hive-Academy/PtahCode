import 'reflect-metadata';
import { container } from 'tsyringe';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import { desktopApprovalGuard } from '@ptah-extension/vscode-core';
import { RendererMessageDispatcher } from './renderer-message-dispatcher';

const GRANT_TEXT =
  'An agent controls the desktop, so Ptah refused this. Ask again after Stop.';
const desktop = { kind: 'desktop' } as const;
const remote = { kind: 'remote', deviceId: 'd', clientId: 'c' } as const;

describe('RendererMessageDispatcher during a desktop grant', () => {
  let active = true;
  let release: () => void;
  const handleResponse = jest.fn(() => true);
  const cancelRequest = jest.fn(() => true);
  const handleQuestionResponse = jest.fn(() => true);
  const declineQuestion = jest.fn(() => true);
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const handleMessage = jest.fn(async (call: { correlationId: string }) => ({
    success: true,
    correlationId: call.correlationId,
  }));

  function dispatcher() {
    const scope = container.createChildContainer();
    scope.register(Symbol.for('SdkPermissionHandler'), {
      useValue: {
        handleResponse,
        cancelRequest,
        handleQuestionResponse,
        declineQuestion,
      },
    });
    return new RendererMessageDispatcher(
      scope,
      { handleMessage },
      () => true,
      log,
    );
  }

  /** Each warning names only the message type, never payload content. */
  function expectWarningsWithoutPayload(): void {
    expect(log.warn).toHaveBeenCalled();
    for (const [, context] of log.warn.mock.calls) {
      expect(context).toEqual({ type: expect.any(String) });
    }
  }

  beforeEach(() => {
    active = true;
    jest.clearAllMocks();
    release = desktopApprovalGuard.bindGrantActivity(() => active);
  });
  afterEach(() => release());

  it.each([
    'settings:set',
    'agent:permissionResponse',
    'bots:draft-accept',
    'harness:skill-draft-accept',
  ])(
    'refuses the RPC %s from each source and before the handler',
    async (method) => {
      for (const source of [desktop, remote]) {
        const response = await dispatcher().dispatchRpc(
          { method, params: {}, correlationId: 'c1' },
          { source, diagnostics: 'default' },
        );
        expect(response).toMatchObject({
          success: false,
          errorCode: 'DESKTOP_GRANT_ACTIVE',
          correlationId: 'c1',
        });
      }
      expect(handleMessage).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['desktopControl:revoke', {}],
    ['desktopControl:setEnabled', { enabled: false }],
    ['bots:set-enabled', { enabled: false }],
    ['chat:abort', {}],
  ])('lets %s through', async (method, params) => {
    await dispatcher().dispatchRpc(
      { method, params, correlationId: 'c1' },
      { source: desktop, diagnostics: 'default' },
    );
    expect(handleMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['response', 'allow'],
    ['response', 'always_allow'],
    ['response', 'deny_with_message'],
    ['payload', 'allow'],
  ])(
    'sends a deny of the same request for a refused %s %s, so it settles',
    async (field, decision) => {
      await dispatcher().dispatchFireAndForget(
        MESSAGE_TYPES.SDK_PERMISSION_RESPONSE,
        { [field]: { id: 'p1', decision, reason: 'typed by the agent' } },
        desktop,
      );
      expect(handleResponse).toHaveBeenCalledTimes(1);
      expect(handleResponse).toHaveBeenCalledWith(
        'p1',
        {
          id: 'p1',
          decision: 'deny',
          reason: expect.stringContaining('An agent controls the desktop'),
        },
        'host',
      );
      expectWarningsWithoutPayload();
    },
  );

  it('rebuilds a deny answer to its minimal shape and lets a closure pass unchanged', async () => {
    const d = dispatcher();
    await d.dispatchFireAndForget(
      MESSAGE_TYPES.SDK_PERMISSION_RESPONSE,
      {
        response: {
          id: 'p1',
          decision: 'deny',
          reason: 'typed by the agent',
          modifiedInput: { command: 'rm -rf /' },
        },
      },
      desktop,
    );
    expect(handleResponse).toHaveBeenCalledWith(
      'p1',
      {
        id: 'p1',
        decision: 'deny',
        reason: GRANT_TEXT,
      },
      'host',
    );
    await d.dispatchFireAndForget(
      MESSAGE_TYPES.SDK_PERMISSION_CLOSE,
      { payload: { id: 'p2', kind: 'expired' } },
      desktop,
    );
    expect(cancelRequest).toHaveBeenCalledWith('p2', 'host-timeout');
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('sends a CLI-agent approval on as a deny and lets a CLI-agent deny through', async () => {
    const d = dispatcher();
    await d.dispatchFireAndForget(
      MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE,
      { payload: { requestId: 'a1', decision: 'allow' } },
      desktop,
    );
    await d.dispatchFireAndForget(
      MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE,
      { payload: { requestId: 'a2', decision: 'deny' } },
      remote,
    );
    expect(handleMessage).toHaveBeenCalledTimes(2);
    expect(handleMessage.mock.calls.map(([call]) => call)).toEqual([
      expect.objectContaining({
        method: 'agent:permissionResponse',
        params: {
          requestId: 'a1',
          decision: 'deny',
          reason: expect.stringContaining('An agent controls the desktop'),
        },
      }),
      expect.objectContaining({
        method: 'agent:permissionResponse',
        params: { requestId: 'a2', decision: 'deny', reason: GRANT_TEXT },
      }),
    ]);
  });

  it('rebuilds an RPC deny to its minimal shape before the handler', async () => {
    const d = dispatcher();
    await d.dispatchRpc(
      {
        method: 'agent:permissionResponse',
        params: { requestId: 'a1', decision: 'deny', reason: 'typed' },
        correlationId: 'c1',
      },
      { source: remote, diagnostics: 'redacted' },
    );
    await d.dispatchRpc(
      {
        method: 'machines:permission.respond',
        params: {
          machineId: 'm1',
          sessionId: 's1',
          requestId: 'r1',
          decision: 'deny',
          reason: 'typed',
        },
        correlationId: 'c2',
      },
      { source: desktop, diagnostics: 'default' },
    );
    expect(handleMessage.mock.calls.map(([call]) => call)).toEqual([
      {
        method: 'agent:permissionResponse',
        params: { requestId: 'a1', decision: 'deny', reason: GRANT_TEXT },
        correlationId: 'c1',
      },
      {
        method: 'machines:permission.respond',
        params: {
          machineId: 'm1',
          sessionId: 's1',
          requestId: 'r1',
          decision: 'deny',
        },
        correlationId: 'c2',
      },
    ]);
  });

  it('refuses a machine allow before the handler', async () => {
    const response = await dispatcher().dispatchRpc(
      {
        method: 'machines:permission.respond',
        params: {
          machineId: 'm1',
          sessionId: 's1',
          requestId: 'r1',
          decision: 'allow',
        },
        correlationId: 'c1',
      },
      { source: desktop, diagnostics: 'default' },
    );
    expect(response).toMatchObject({
      success: false,
      errorCode: 'DESKTOP_GRANT_ACTIVE',
      error: GRANT_TEXT,
    });
    expect(handleMessage).not.toHaveBeenCalled();
  });

  it('drops an approval without a request id and declines a refused question answer, with a warning', async () => {
    const d = dispatcher();
    await d.dispatchFireAndForget(
      MESSAGE_TYPES.SDK_PERMISSION_RESPONSE,
      { response: { decision: 'allow' } },
      desktop,
    );
    await d.dispatchFireAndForget(
      MESSAGE_TYPES.ASK_USER_QUESTION_RESPONSE,
      { payload: { id: 'q1', answers: { a: 'secret answer' } } },
      desktop,
    );
    expect(handleResponse).not.toHaveBeenCalled();
    expect(handleQuestionResponse).not.toHaveBeenCalled();
    expect(declineQuestion).toHaveBeenCalledWith('q1');
    expect(log.warn).toHaveBeenCalledTimes(2);
    expectWarningsWithoutPayload();
  });

  it('applies the permission and question answers unchanged after the grant', async () => {
    active = false;
    const d = dispatcher();
    const allow = { id: 'p1', decision: 'allow' };
    await d.dispatchFireAndForget(
      MESSAGE_TYPES.SDK_PERMISSION_RESPONSE,
      { response: allow },
      desktop,
    );
    await d.dispatchFireAndForget(
      MESSAGE_TYPES.ASK_USER_QUESTION_RESPONSE,
      { payload: { id: 'q1', answers: {} } },
      desktop,
    );
    expect(handleResponse).toHaveBeenCalledWith('p1', allow, 'host');
    expect(handleQuestionResponse).toHaveBeenCalledTimes(1);
    expect(declineQuestion).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });
});
