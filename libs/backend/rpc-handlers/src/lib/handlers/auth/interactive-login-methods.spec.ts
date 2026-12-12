import 'reflect-metadata';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  createMockRpcHandler,
  createMockSentryService,
} from '@ptah-extension/vscode-core/testing';
import type {
  CodexHomeSnapshot,
  CodexLoginState,
} from '@ptah-extension/shared';
import { createFakeCodexLogin } from '../../../test-utils/codex-fakes';
import {
  InteractiveLoginMethods,
  type InteractiveLoginMethodsDeps,
} from './interactive-login-methods';

const sentinel = 'sentinel-codex-login';
const initial: CodexLoginState = {
  attemptId: '1',
  mode: 'device',
  status: 'running',
};

function setup(homeAccount: CodexHomeSnapshot['homeAccount'], runner = false) {
  const rpc = createMockRpcHandler();
  const login = createFakeCodexLogin(initial);
  const broadcastMessage = jest.fn(async () => undefined);
  const logger = createMockLogger();
  const sentry = createMockSentryService();
  const runAuthCommand = jest.fn(async () => ({
    success: false,
    error: sentinel,
  }));
  const settled = jest.fn();
  const snapshot = jest.fn(async (): Promise<CodexHomeSnapshot> => ({
    homeAccount,
    installed: true,
    busy: false,
    revision: 4,
    ptahActivated: false,
    activeAccountConfirmed: false,
  }));
  const transition = jest.fn(async (_home, _revision, _action, perform) =>
    perform(),
  );
  const methods = new InteractiveLoginMethods({
    rpcHandler: rpc,
    logger,
    sentryService: sentry,
    webviewManager: { broadcastMessage },
    codexLogin: runner ? undefined : login,
    platformCommands: { runAuthCommand },
    codexHomeAuth: {
      snapshot,
      transition,
    },
    statusCache: {
      duringCodexTransition: (run: () => Promise<boolean>) =>
        run().finally(settled),
    },
  } as unknown as InteractiveLoginMethodsDeps);
  methods.registerCodexLogin();
  methods.registerCodexLoginCancel();
  const call = async (
    params: Record<string, unknown>,
    method = 'auth:codexLogin',
  ) => {
    const result = await rpc.handleMessage({
      method,
      params,
      correlationId: 'login',
    });
    expect(result.success).toBe(true);
    expect(
      JSON.stringify(
        [
          result,
          broadcastMessage.mock.calls,
          logger.error.mock.calls,
          logger.warn.mock.calls,
          sentry.captureException.mock.calls,
          runAuthCommand.mock.calls,
        ],
        (_key, value) => (value instanceof Error ? value.message : value),
      ),
    ).not.toContain(sentinel);
    return result.data;
  };
  return {
    call,
    login,
    transition,
    settled,
    runAuthCommand,
    broadcastMessage,
    snapshot,
  };
}

describe('ChatGPT login consent', () => {
  it.each([{}, { confirmation: 'B' }])(
    'refuses restart %j before the active attempt settles',
    async (extra) => {
      const h = setup('signedOut');
      expect(await h.call({ expectedRevision: 4 })).toMatchObject({
        success: true,
      });
      const busy = {
        homeAccount: 'unknown',
        installed: true,
        busy: true,
        revision: 5,
        reason: 'stale',
        ptahActivated: false,
        activeAccountConfirmed: false,
      } as const;
      h.snapshot.mockResolvedValueOnce(busy);
      expect(
        await h.call({ expectedRevision: 4, restart: true, ...extra }),
      ).toEqual({ success: false, reason: 'busy', codexHome: busy });
      expect(h.settled).not.toHaveBeenCalled();
      expect(h.transition).toHaveBeenCalledTimes(1);
      expect(h.login.start).toHaveBeenCalledTimes(1);
      expect(h.login.cancel).not.toHaveBeenCalled();
      h.login.emit({ ...initial, status: 'cancelled' });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(h.settled).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['unknown', 'apiKey'] as const)(
    'requires fresh B even on restart for %s',
    async (kind) => {
      const h = setup(kind);
      for (const params of [
        {},
        { expectedRevision: 4, restart: true },
        { expectedRevision: 0, confirmation: 'B' },
        { expectedRevision: 4, confirmation: 'F' },
      ]) {
        expect(await h.call(params)).toMatchObject({
          success: false,
          reason: 'confirmation-required',
        });
      }
      expect(h.transition).not.toHaveBeenCalled();
      expect(h.login.start).not.toHaveBeenCalled();
      expect(
        await h.call({ expectedRevision: 4, confirmation: 'B', restart: true }),
      ).toMatchObject({ success: true, state: initial });
      expect(h.settled).not.toHaveBeenCalled();
      h.login.cancel.mockImplementation(() => {
        h.login.emit({ ...initial, status: 'cancelled' });
        return true;
      });
      expect(await h.call({}, 'auth:codexLoginCancel')).toEqual({
        cancelled: true,
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(h.settled).toHaveBeenCalledTimes(1);
      expect(h.login.loginWithApiKey).not.toHaveBeenCalled();
      expect(h.login.start).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['chatgpt', 'signedOut'] as const)(
    'runs directly on %s with fixed errors',
    async (kind) => {
      const h = setup(kind);
      h.login.start.mockResolvedValueOnce({
        ...initial,
        status: 'failed',
        error: sentinel,
      });
      expect(await h.call({ expectedRevision: 4 })).toMatchObject({
        success: false,
      });
      expect(h.settled).toHaveBeenCalledTimes(1);
      h.login.start.mockRejectedValueOnce(new Error(sentinel));
      expect(await h.call({ expectedRevision: 4 })).toMatchObject({
        success: false,
      });
    },
  );

  it('guards the host command too and drops raw runner errors', async () => {
    const h = setup('apiKey', true);
    await h.call({ expectedRevision: 4 });
    expect(h.runAuthCommand).not.toHaveBeenCalled();
    expect(
      await h.call({ expectedRevision: 4, confirmation: 'B' }),
    ).toMatchObject({ success: false });
    expect(h.runAuthCommand).toHaveBeenCalledTimes(1);
  });
});
