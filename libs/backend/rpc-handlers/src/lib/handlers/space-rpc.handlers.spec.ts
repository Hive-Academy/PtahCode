import 'reflect-metadata';
import type { ISpaceHost } from '@ptah-extension/platform-core';
import type { SpaceConnection } from '@ptah-extension/shared';
import { RpcHandler, type Logger } from '@ptah-extension/vscode-core';
import type { SentryService } from '@ptah-extension/vscode-core';
import { runWithRpcSource } from '../remote-access';
import { SpaceRpcHandlers } from './space-rpc.handlers';

const KEY = 'fixture-app-key-7f3a';
const ID = '6f1c2f0e-3a55-4b7e-9d55-0f3f5c1a2b3c';
const INSTANCE_ID = '2b4e8d1a-6c99-4e11-8a22-1c4f9a2b3c4d';
const SPACE_ID = `${ID}:open_dashboard`;

const connection: SpaceConnection = {
  id: ID,
  name: 'Desk',
  serverUrl: 'https://app.example.com/mcp',
  createdAt: 1,
  keyState: 'set',
};

function setup(overrides: Partial<ISpaceHost> = {}) {
  const host: jest.Mocked<ISpaceHost> = {
    listConnections: jest.fn(async () => [connection]),
    saveConnection: jest.fn(async (_params) => ({
      ok: true as const,
      connection,
    })),
    removeConnection: jest.fn(async (_id) => ({
      ok: true as const,
      warning: null,
    })),
    listSpaces: jest.fn(async (_params) => ({ spaces: [], connections: [] })),
    openSpace: jest.fn(async (_params) => ({
      ok: false as const,
      reason: 'not-found' as const,
      message: 'missing',
    })),
    appRequest: jest.fn(async (_params) => ({ ok: true as const, result: {} })),
    closeSpace: jest.fn(async (_params) => ({ closed: true })),
    bindSession: jest.fn(async (_params) => ({ ok: true })),
    resolveNavigateResult: jest.fn(async (_params) => ({ ok: true })),
    reportSpaceState: jest.fn(async (_params) => ({ ok: true })),
    ...(overrides as Partial<jest.Mocked<ISpaceHost>>),
  };
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const captureException = jest.fn();
  const rpc = new RpcHandler(
    logger as unknown as Logger,
    { captureException } as unknown as SentryService,
    undefined,
  );
  new SpaceRpcHandlers(rpc, host).register();
  const call = (
    method: string,
    params: unknown,
    kind: 'desktop' | 'remote' = 'desktop',
  ) =>
    runWithRpcSource(
      (kind === 'desktop'
        ? { kind, windowId: 1 }
        : { kind, deviceId: 'd', clientId: 'c' }) as Parameters<
        typeof runWithRpcSource
      >[0],
      () => rpc.handleMessage({ method, params, correlationId: 'c-1' }),
    );
  const output = () =>
    JSON.stringify([
      logger.debug.mock.calls,
      logger.info.mock.calls,
      logger.warn.mock.calls,
      logger.error.mock.calls.map((args) =>
        args.map((arg: unknown) =>
          arg instanceof Error ? `${arg.message}\n${arg.stack}` : arg,
        ),
      ),
      captureException.mock.calls,
    ]);
  return { call, host, rpc, captureException, output };
}

describe('SpaceRpcHandlers', () => {
  it('binds chat sessions and acknowledges only well-formed navigation results', async () => {
    const { call, host } = setup();
    const binding = { sessionId: ID, spaceInstanceId: INSTANCE_ID };
    const outcome = { requestId: INSTANCE_ID, result: { path: '/records' } };
    expect(await call('space:bindSession', binding)).toMatchObject({
      success: true,
    });
    expect(host.bindSession).toHaveBeenCalledWith(binding);
    expect(await call('space:navigateResult', outcome)).toMatchObject({
      success: true,
    });
    expect(host.resolveNavigateResult).toHaveBeenCalledWith(outcome);
    expect(await call('space:bindSession', binding, 'remote')).toMatchObject({
      success: false,
    });
    expect(await call('space:navigateResult', outcome, 'remote')).toMatchObject(
      { success: false },
    );
    expect(
      await call('space:navigateResult', {
        ...outcome,
        error: { code: -32603, message: 'closed' },
      }),
    ).toMatchObject({ success: false });
    expect(host.bindSession).toHaveBeenCalledTimes(1);
    expect(host.resolveNavigateResult).toHaveBeenCalledTimes(1);
  });

  it('registers exactly its method list', () => {
    const { rpc } = setup();
    expect(rpc.getRegisteredMethods().sort()).toEqual(
      [...SpaceRpcHandlers.METHODS].sort(),
    );
  });

  it('delegates valid calls', async () => {
    const { call, host } = setup();
    expect(await call('space:listConnections', {})).toMatchObject({
      success: true,
      data: { connections: [connection] },
    });
    await call('space:saveConnection', {
      name: '  Desk ',
      serverUrl: 'https://app.example.com/mcp',
      key: KEY,
    });
    expect(host.saveConnection).toHaveBeenLastCalledWith({
      name: 'Desk',
      serverUrl: 'https://app.example.com/mcp',
      key: KEY,
    });
    await call('space:saveConnection', { connectionId: ID, key: KEY });
    expect(host.saveConnection).toHaveBeenLastCalledWith({
      connectionId: ID,
      key: KEY,
    });
    expect(
      await call('space:removeConnection', { connectionId: ID }),
    ).toMatchObject({ success: true, data: { ok: true, warning: null } });
    expect(host.removeConnection).toHaveBeenCalledWith(ID);

    expect(await call('space:list', {})).toMatchObject({
      success: true,
      data: { spaces: [], connections: [] },
    });
    expect(host.listSpaces).toHaveBeenCalledWith({});

    await call('space:open', { spaceId: SPACE_ID, path: '/records' });
    expect(host.openSpace).toHaveBeenCalledWith({
      spaceId: SPACE_ID,
      path: '/records',
    });

    await call('space:appRequest', {
      instanceId: INSTANCE_ID,
      method: 'tools/call',
      params: { name: 'list_records', arguments: { limit: 5 } },
    });
    expect(host.appRequest).toHaveBeenCalledWith({
      instanceId: INSTANCE_ID,
      method: 'tools/call',
      params: { name: 'list_records', arguments: { limit: 5 } },
    });

    await call('space:appRequest', {
      instanceId: INSTANCE_ID,
      method: 'resources/read',
      params: { uri: 'ui://ptah-sample/dashboard' },
    });
    expect(host.appRequest).toHaveBeenLastCalledWith({
      instanceId: INSTANCE_ID,
      method: 'resources/read',
      params: { uri: 'ui://ptah-sample/dashboard' },
    });

    await call('space:close', { instanceId: INSTANCE_ID });
    expect(host.closeSpace).toHaveBeenCalledWith({ instanceId: INSTANCE_ID });

    await call('space:reportState', { spaceId: SPACE_ID, path: '/records' });
    expect(host.reportSpaceState).toHaveBeenCalledWith({
      spaceId: SPACE_ID,
      path: '/records',
    });

    await call('space:reportState', { spaceId: SPACE_ID, menuChanged: true });
    expect(host.reportSpaceState).toHaveBeenLastCalledWith({
      spaceId: SPACE_ID,
      menuChanged: true,
    });
  });

  it.each([
    ['space:listConnections', { extra: 1 }],
    ['space:saveConnection', {}],
    ['space:saveConnection', { name: 'Desk' }],
    ['space:saveConnection', { name: ' ', serverUrl: 'https://a.example' }],
    ['space:saveConnection', { name: 'a\nb', serverUrl: 'https://a.example' }],
    ['space:saveConnection', { connectionId: ID }],
    ['space:saveConnection', { connectionId: 'x', key: KEY }],
    [
      'space:saveConnection',
      { connectionId: ID, key: KEY, serverUrl: 'https://other.example' },
    ],
    ['space:saveConnection', { connectionId: ID, key: `${KEY}\r\nX: 1` }],
    ['space:saveConnection', { connectionId: ID, key: '' }],
    ['space:removeConnection', {}],
    ['space:removeConnection', { connectionId: '../x' }],
    ['space:list', { extra: 1 }],
    ['space:list', { connectionId: 'not-a-uuid' }],
    ['space:open', {}],
    ['space:open', { spaceId: 'bad' }],
    ['space:open', { spaceId: SPACE_ID, path: '//evil.example' }],
    ['space:open', { spaceId: SPACE_ID, extra: true }],
    ['space:appRequest', {}],
    [
      'space:appRequest',
      {
        instanceId: INSTANCE_ID,
        method: 'tools/list',
        params: {},
      },
    ],
    [
      'space:appRequest',
      {
        instanceId: INSTANCE_ID,
        method: 'tools/call',
        params: { name: 'bad tool name!' },
      },
    ],
    [
      'space:appRequest',
      {
        instanceId: INSTANCE_ID,
        method: 'resources/read',
        params: { uri: '' },
      },
    ],
    ['space:close', {}],
    ['space:close', { instanceId: 'bad', extra: 1 }],
    ['space:reportState', {}],
    ['space:reportState', { spaceId: SPACE_ID, path: 'relative' }],
    ['space:reportState', { spaceId: SPACE_ID, menuChanged: false }],
    [
      'space:reportState',
      { spaceId: SPACE_ID, path: '/ok', menuChanged: true },
    ],
    ['space:reportState', { spaceId: SPACE_ID, path: '/ok', extra: 1 }],
  ])('refuses invalid params of %s: %j', async (method, params) => {
    const { call, host, output } = setup();
    const response = await call(method, params);
    expect(response).toMatchObject({
      success: false,
      errorCode: 'INVALID_PARAMS',
    });
    expect(host.saveConnection).not.toHaveBeenCalled();
    expect(host.removeConnection).not.toHaveBeenCalled();
    expect(host.openSpace).not.toHaveBeenCalled();
    expect(host.appRequest).not.toHaveBeenCalled();
    expect(host.closeSpace).not.toHaveBeenCalled();
    expect(host.reportSpaceState).not.toHaveBeenCalled();
    expect(JSON.stringify(response) + output()).not.toContain(KEY);
  });

  it('answers the desktop only', async () => {
    const { call, host } = setup();
    for (const method of SpaceRpcHandlers.METHODS) {
      expect(await call(method, {}, 'remote')).toMatchObject({
        success: false,
        errorCode: 'REMOTE_FORBIDDEN',
      });
    }
    expect(host.listConnections).not.toHaveBeenCalled();
    expect(host.listSpaces).not.toHaveBeenCalled();
    expect(host.openSpace).not.toHaveBeenCalled();
    expect(host.appRequest).not.toHaveBeenCalled();
  });

  it('keeps the key out of results, logs and reports when the host fails', async () => {
    const fail = () => {
      const error = new Error(`write failed: ${KEY}`);
      error.name = KEY;
      return Promise.reject(error);
    };
    const { call, captureException, output } = setup({
      listConnections: fail,
      saveConnection: fail,
      removeConnection: fail,
      listSpaces: fail,
      openSpace: fail,
      appRequest: fail,
      closeSpace: fail,
      reportSpaceState: fail,
    });
    const responses = [
      await call('space:listConnections', {}),
      await call('space:saveConnection', { connectionId: ID, key: KEY }),
      await call('space:removeConnection', { connectionId: ID }),
      await call('space:list', {}),
      await call('space:open', { spaceId: SPACE_ID }),
      await call('space:appRequest', {
        instanceId: INSTANCE_ID,
        method: 'tools/call',
        params: { name: 'list_records' },
      }),
      await call('space:close', { instanceId: INSTANCE_ID }),
      await call('space:reportState', { spaceId: SPACE_ID, path: '/ok' }),
    ];
    expect(responses.every((response) => !response.success)).toBe(true);
    expect(JSON.stringify(responses) + output()).not.toContain(KEY);
    expect(captureException).not.toHaveBeenCalled();
  });
});
