import 'reflect-metadata';
import { container } from 'tsyringe';
import { MESSAGE_TYPES as M } from '@ptah-extension/shared';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import { TOKENS, type RpcMessage } from '@ptah-extension/vscode-core';
import { clientIdReference } from '@ptah-extension/rpc-handlers';
import { RendererMessageDispatcher } from './renderer-message-dispatcher';

const desktop = { kind: 'desktop' } as const;
const phone = {
  kind: 'remote',
  deviceId: 'phone',
  clientId: 'socket',
} as const;
const id = 'abcdefab-1234-4567-8abc-abcdefabcdef';
const sdk = Symbol.for('SdkPermissionHandler');

function setup() {
  const scope = container.createChildContainer();
  const decisions: unknown[] = [];
  const apply = (answer: unknown) => {
    if (decisions.length) return false;
    decisions.push(answer);
    return true;
  };
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const handleMessage = jest.fn(async (call: RpcMessage) => ({
    correlationId: call.correlationId,
    success: true,
    data: { success: apply(call.params) },
  }));
  const dispatcher = new RendererMessageDispatcher(
    scope,
    { handleMessage },
    () => true,
    logger,
  );
  function verify() {
    expect(decisions).toHaveLength(1);
    const logs = JSON.stringify([
      logger.info.mock.calls,
      logger.warn.mock.calls,
      logger.error.mock.calls,
    ]);
    expect(logs).toContain(clientIdReference(id));
    expect(logs).not.toMatch(
      /1234-4567|allow|deny|private|modifiedInput|free text|answers/,
    );
    expect(logger.info).toHaveBeenCalledTimes(2);
    expect(logs).toContain(
      'source=device:phone outcome=applied winner=device:phone',
    );
    expect(logs).toContain(
      'source=desktop outcome=ignored winner=device:phone',
    );
  }
  return { dispatcher, scope, apply, decisions, logger, verify, handleMessage };
}

it.each([
  SDK_TOKENS.CODEX_CHAT_ADAPTER_PORTS,
  SDK_TOKENS.PROVIDER_SESSION_CHAT_PORTS,
  TOKENS.PERMISSION_PROMPT_SERVICE,
  sdk,
])('applies one permission answer at %s', async (token) => {
  const { scope, dispatcher, apply, verify, decisions } = setup();
  scope.registerInstance(token, {
    handlePermissionResponse: apply,
    resolveRequest: apply,
    handleResponse: (_id: string, response: unknown) => apply(response),
  });
  const answer = (decision: string) => ({
    response: {
      id,
      decision,
      reason: 'private',
      modifiedInput: { text: 'free text' },
    },
  });
  await Promise.all([
    dispatcher.dispatchFireAndForget(
      M.SDK_PERMISSION_RESPONSE,
      answer('allow'),
      phone,
    ),
    dispatcher.dispatchFireAndForget(
      M.SDK_PERMISSION_RESPONSE,
      answer('deny'),
      desktop,
    ),
  ]);
  verify();
  expect(decisions[0]).toMatchObject({ id, decision: 'allow' });
});

it('applies only the first of two distinct valid question maps', async () => {
  const { scope, dispatcher, apply, verify, decisions } = setup();
  scope.registerInstance(sdk, { handleQuestionResponse: apply });
  const answer = (choice: string) => ({ payload: { id, answers: { choice } } });
  await Promise.all([
    dispatcher.dispatchFireAndForget(
      M.ASK_USER_QUESTION_RESPONSE,
      answer('private'),
      phone,
    ),
    dispatcher.dispatchFireAndForget(
      M.ASK_USER_QUESTION_RESPONSE,
      answer('free text'),
      desktop,
    ),
  ]);
  verify();
  expect(decisions).toEqual([answer('private').payload]);
});

it.each(['monitor', 'rpc'])(
  'uses inner success for concurrent %s answers',
  async (path) => {
    const { dispatcher, handleMessage, verify, decisions } = setup();
    const answer = (
      decision: string,
      source: typeof phone | typeof desktop,
    ) => {
      const params = { requestId: id, decision, reason: 'private' };
      return path === 'monitor'
        ? dispatcher.dispatchFireAndForget(
            M.AGENT_MONITOR_PERMISSION_RESPONSE,
            { payload: params },
            source,
          )
        : dispatcher.dispatchRpc(
            {
              method: 'agent:permissionResponse',
              params,
              correlationId: 'r-1',
            },
            { source, diagnostics: 'redacted' },
          );
    };
    await Promise.all([answer('allow', phone), answer('deny', desktop)]);
    verify();
    expect(decisions[0]).toMatchObject({ requestId: id, decision: 'allow' });
    if (path === 'monitor')
      expect(
        handleMessage.mock.calls.map(([call]) => call.correlationId),
      ).toEqual(['m-1', 'm-2']);
  },
);

describe('answer source of a host-only (bot) prompt', () => {
  // The SDK handler refuses any answer that is not from the host.
  const hostOnly = (_answer: unknown, source?: string) => source === 'host';

  it.each([
    [phone, 'remote', 'ignored'],
    [desktop, 'host', 'applied'],
  ] as const)(
    'passes the %o permission answer as %s and reports it %s',
    async (source, expected, outcome) => {
      const { scope, dispatcher, logger } = setup();
      const handleResponse = jest.fn(
        (_id: string, answer: unknown, from?: string) => hostOnly(answer, from),
      );
      scope.registerInstance(sdk, { handleResponse });
      const response = { id, decision: 'allow' };
      await dispatcher.dispatchFireAndForget(
        M.SDK_PERMISSION_RESPONSE,
        { response },
        source,
      );
      expect(handleResponse).toHaveBeenCalledWith(id, response, expected);
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining(`kind=permission id=${clientIdReference(id)}`),
      );
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining(`outcome=${outcome}`),
      );
    },
  );

  it.each([
    [phone, 'remote', 'ignored'],
    [desktop, 'host', 'applied'],
  ] as const)(
    'passes the %o question answer as %s and reports it %s',
    async (source, expected, outcome) => {
      const { scope, dispatcher, logger } = setup();
      const handleQuestionResponse = jest.fn(hostOnly);
      scope.registerInstance(sdk, { handleQuestionResponse });
      const payload = { id, answers: { choice: 'one' } };
      await dispatcher.dispatchFireAndForget(
        M.ASK_USER_QUESTION_RESPONSE,
        { payload },
        source,
      );
      expect(handleQuestionResponse).toHaveBeenCalledWith(payload, expected);
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining(`kind=question id=${clientIdReference(id)}`),
      );
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining(`outcome=${outcome}`),
      );
    },
  );
});

it('counts host closures and replaces structurally invalid log ids', async () => {
  const { scope, dispatcher, apply, logger } = setup();
  scope.registerInstance(sdk, { cancelRequest: apply });
  await dispatcher.dispatchFireAndForget(
    M.SDK_PERMISSION_CLOSE,
    { payload: { id: 'unsafe id', kind: 'expired' } },
    desktop,
  );
  expect(logger.info).toHaveBeenCalledWith(
    expect.stringContaining(
      'kind=closure id=<unsafe> source=desktop outcome=applied',
    ),
  );
});
