import 'reflect-metadata';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { container } from 'tsyringe';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { currentRpcSource } from '@ptah-extension/rpc-handlers';
import {
  MESSAGE_TYPES as M,
  REMOTE_ACCESS_RPC_METHOD_NAMES,
} from '@ptah-extension/shared';
import { RpcHandler, TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  REMOTE_ACCESS_SERVICE,
  RemoteAccessRpcHandlers,
  dispatchRemoteRpc,
  type RemoteAccessService,
} from '@ptah-extension/remote-access';
import { IpcBridge } from '../ipc/ipc-bridge';
import { ElectronRemoteGateway } from './electron-remote-gateway';
import {
  registerRemoteAccess,
  wireRemoteAccess,
} from './register-remote-access';

const listeners = new Map<string, (...args: unknown[]) => unknown>();
jest.mock('electron', () => ({
  app: { getVersion: () => 'test', getPath: () => __dirname },
  ipcMain: {
    on: (channel: string, listener: (...args: unknown[]) => unknown) =>
      listeners.set(channel, listener),
    handle: jest.fn(),
    removeHandler: jest.fn(),
    removeAllListeners: jest.fn(),
  },
}));

const hostOnly = [
  'settings:export',
  'settings:import',
  'quality:export',
  'enhancedPrompts:download',
  'file:save-dialog',
  'workspace:addFolder',
  'file:pick',
  'file:pick-images',
  'artifacts:openLink',
  'db:openBindingFolder',
  'mcpDirectory:connectOAuth',
  'auth:codexLogin',
  'agent:openCliSignIn',
  'provider:startAccountSignIn',
  'editor:openFile',
  'editor:openWorkspace',
  'editor:openMerge',
  'displayWindow:open',
  'displayWindow:close',
  'gitWindow:open',
  'gitWindow:close',
  'command:execute',
];
const correlationId = 'abcdefab-1234-4567-8abc-abcdefabcdef';
const call = (method: string, params: unknown = {}) => ({
  type: 'rpc:call',
  payload: { method, params, correlationId },
});

function setup() {
  const scope = container.createChildContainer();
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const rpc = new RpcHandler(logger as unknown as Logger, undefined, undefined);
  scope.registerInstance(TOKENS.RPC_HANDLER, rpc);
  scope.registerInstance(TOKENS.LOGGER, logger);
  scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_STATE_STORAGE, {});
  registerRemoteAccess(scope);
  const path = resolve(__dirname, '../renderer/index.html');
  const frame = { url: pathToFileURL(path).href };
  const sender = {
    id: 1,
    mainFrame: frame,
    isDestroyed: () => false,
    send: jest.fn(),
  };
  const bridge = new IpcBridge(scope, () => ({ webContents: sender }), [path]);
  bridge.initialize();
  wireRemoteAccess(scope, bridge);
  const service = scope.resolve<RemoteAccessService>(REMOTE_ACCESS_SERVICE);
  scope.resolve(RemoteAccessRpcHandlers).register();
  const gateway = new ElectronRemoteGateway(scope, bridge);
  function peer(deviceId: string) {
    const messages: unknown[] = [];
    const client = service.hub.open({
      readyState: 1,
      bufferedAmount: 0,
      ping: jest.fn(),
      terminate: jest.fn(),
      close: jest.fn(),
      send: jest.fn().mockImplementation((raw: string) => {
        messages.push(JSON.parse(raw));
      }),
    });
    service.hub.authenticate(client, {
      deviceId,
      lastSeenAt: Date.now(),
      absoluteExpiresAt: Date.now() + 60000,
    });
    return {
      messages,
      client,
      run: (frame: unknown) =>
        dispatchRemoteRpc(frame, client, service.hub, gateway),
    };
  }
  const one = peer('one'),
    two = peer('two');
  return {
    one,
    two,
    bridge,
    rpc,
    sender,
    gateway,
    scope,
    desktop: (frame: unknown) =>
      listeners.get('rpc')?.({ sender, senderFrame: sender.mainFrame }, frame),
    dispose: () => {
      one.client.dispose();
      two.client.dispose();
      service.closeNow();
      bridge.dispose();
    },
  };
}

describe('Electron remote dispatch', () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => {
    h = setup();
  });
  afterEach(() => h.dispose());

  it('keeps three interleaved sources through callbacks and replies only to the caller', async () => {
    h.rpc.registerMethod('session:list', async () => {
      const before = currentRpcSource();
      await new Promise<void>((done) => setImmediate(done));
      return [before, currentRpcSource()];
    });
    const frame = call('session:list');
    await Promise.all([h.one.run(frame), h.desktop(frame), h.two.run(frame)]);
    for (const peer of [h.one, h.two]) {
      expect(peer.messages).toEqual([
        expect.objectContaining({
          correlationId,
          data: [peer.client.source, peer.client.source],
        }),
      ]);
    }
    expect(h.sender.send).toHaveBeenCalledWith(
      'to-renderer',
      expect.objectContaining({
        correlationId,
        data: [
          { kind: 'desktop', windowId: h.sender.id },
          { kind: 'desktop', windowId: h.sender.id },
        ],
      }),
    );
    expect(currentRpcSource()).toEqual({ kind: 'internal' });
  });

  it('flushes all pushes before replying, keeping admin events on the desktop', async () => {
    const admin = { type: 'remoteAccess:statusChanged', payload: 'private' };
    const mixed = {
      type: M.BATCH,
      payload: { events: [admin, { type: 'public' }] },
    };
    h.rpc.registerMethod('session:list', async () => {
      h.bridge.sendToRenderer(admin);
      h.bridge.sendToRenderer(mixed);
      for (let i = 0; i < 130; i++)
        h.bridge.sendToRenderer({ type: M.CHAT_CHUNK, payload: i });
      return true;
    });
    await h.one.run(call('session:list'));
    expect(h.one.messages.slice(0, -1)).toEqual(h.two.messages);
    expect(h.two.messages).toHaveLength(4);
    expect(h.one.messages.at(-1)).toMatchObject({
      type: 'rpc:response',
      correlationId,
    });
    expect(h.two.messages[0]).toEqual({
      type: M.BATCH,
      payload: { events: [{ type: 'public' }] },
    });
    expect(h.sender.send).toHaveBeenCalledWith('to-renderer', mixed);
    expect(mixed.payload.events).toHaveLength(2);
  });

  it('rejects all 22 native methods before a dialog or read, while desktop dispatch is unchanged', async () => {
    const dialog = jest.fn(),
      read = jest.fn();
    const invoke = jest.fn(async (method: string) => {
      if (method === 'settings:import') {
        dialog();
        read();
      }
      return true;
    });
    for (const method of hostOnly) {
      h.rpc.registerMethod(method, async () => invoke(method));
      await h.one.run(call(method));
      expect(h.one.messages.at(-1)).toMatchObject({ errorCode: 'HOST_ONLY' });
    }
    expect(invoke).not.toHaveBeenCalled();
    expect(dialog).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    for (const method of hostOnly) await h.desktop(call(method));
    expect(invoke).toHaveBeenCalledTimes(22);
    expect(dialog).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('passes both auto-approve values and a mixed patch to the handler', async () => {
    const write = jest.fn(async (params: unknown) => params);
    h.rpc.registerMethod('settings:set', write);
    h.rpc.registerMethod('agent:setConfig', write);
    const frames = [
      ...[false, true].map((value) =>
        call('settings:set', {
          key: 'agentOrchestration.codexAutoApprove',
          value,
        }),
      ),
      call('agent:setConfig', {
        codexAutoApprove: true,
        codexReasoningEffort: 'high',
      }),
    ];
    for (const frame of frames) {
      await h.one.run(frame);
    }
    expect(write.mock.calls.map(([params]) => params)).toEqual(
      frames.map((f) => f.payload.params),
    );
    write.mockClear();
    for (const frame of frames) await h.desktop(frame);
    expect(write.mock.calls.map(([params]) => params)).toEqual(
      frames.map((f) => f.payload.params),
    );
  });

  it('refuses a remote workspace parameter outside the registered folders before the handler runs', async () => {
    h.scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
      getWorkspaceFolders: () => [__dirname],
    });
    const handler = jest.fn(async () => true);
    h.rpc.registerMethod('workspace:switch', handler);
    h.rpc.registerMethod('chat:start', handler);
    for (const frame of [
      call('workspace:switch', { path: resolve(__dirname, '..') }),
      call('chat:start', { workspacePath: resolve(__dirname, '../..') }),
    ]) {
      await h.one.run(frame);
      expect(h.one.messages.at(-1)).toEqual({
        type: 'rpc:response',
        success: false,
        correlationId,
        error: 'This workspace is unavailable remotely.',
        errorCode: 'REMOTE_FORBIDDEN',
      });
    }
    expect(handler).not.toHaveBeenCalled();
    await h.one.run(call('workspace:switch', { path: __dirname }));
    expect(h.one.messages.at(-1)).toMatchObject({ success: true });
    await h.desktop(call('chat:start', { workspacePath: '/' }));
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it.each([
    'indexing:start',
    'indexing:resume',
    'indexing:setPipelineEnabled',
    'indexing:dismissStale',
    'indexing:acknowledgeDisclosure',
  ])(
    '%s admits only open roots and dispatches the registered spelling',
    async (method) => {
      const base = mkdtempSync(join(tmpdir(), 'ptah-indexing-'));
      try {
        const registered = join(base, 'repo');
        mkdirSync(join(registered, 'sub'), { recursive: true });
        const alias = join(base, 'alias');
        symlinkSync(registered, alias, 'dir');
        h.scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
          getWorkspaceFolders: () => [registered],
        });
        const handler = jest.fn(async (params: unknown) => params);
        h.rpc.registerMethod(method, handler);
        await h.one.run(
          call(method, { workspaceRoot: join(registered, 'sub') }),
        );
        expect(h.one.messages.at(-1)).toMatchObject({
          success: false,
          errorCode: 'REMOTE_FORBIDDEN',
        });
        expect(handler).not.toHaveBeenCalled();
        for (const workspaceRoot of [registered, alias]) {
          await h.one.run(call(method, { workspaceRoot, enabled: true }));
          expect(h.one.messages.at(-1)).toMatchObject({ success: true });
          expect(handler.mock.calls.at(-1)?.[0]).toEqual({
            workspaceRoot: registered,
            enabled: true,
          });
        }
        await h.desktop(
          call(method, { workspaceRoot: join(registered, 'sub') }),
        );
        expect(handler.mock.calls.at(-1)?.[0]).toEqual({
          workspaceRoot: join(registered, 'sub'),
        });
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
  );

  it('dispatches a remote switch through a symlink alias with the registered spelling only', async () => {
    const base = mkdtempSync(join(tmpdir(), 'ptah-switch-'));
    try {
      const registered = join(base, 'repo');
      mkdirSync(registered);
      mkdirSync(join(base, 'other'));
      symlinkSync(registered, join(base, 'alias'), 'dir');
      h.scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
        getWorkspaceFolders: () => [registered],
      });
      const handler = jest.fn(async (params: unknown) => params);
      h.rpc.registerMethod('workspace:switch', handler);
      await h.one.run(
        call('workspace:switch', { path: join(base, 'alias'), extra: 1 }),
      );
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0][0]).toEqual({ path: registered, extra: 1 });
      expect(h.one.messages.at(-1)).toMatchObject({ success: true });
      for (const path of [join(base, 'other'), join(base, 'alias', 'x')]) {
        await h.one.run(call('workspace:switch', { path }));
        expect(h.one.messages.at(-1)).toMatchObject({
          success: false,
          errorCode: 'REMOTE_FORBIDDEN',
        });
      }
      expect(handler).toHaveBeenCalledTimes(1);
      await h.desktop(call('workspace:switch', { path: join(base, 'alias') }));
      expect(handler.mock.calls[1][0]).toEqual({ path: join(base, 'alias') });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it.each(['remoteAccess:disable', 'remoteAccess:signOutAllDevices'])(
    'dispatches %s to the host from a paired device',
    async (method) => {
      const service = h.scope.resolve<RemoteAccessService>(
        REMOTE_ACCESS_SERVICE,
      );
      const operation =
        method === 'remoteAccess:disable' ? 'disable' : 'signOutAllDevices';
      const handler = jest
        .spyOn(service, operation)
        .mockResolvedValue({ ok: true });
      await h.one.run(call(method));
      expect(handler).toHaveBeenCalledTimes(1);
      expect(h.one.messages.at(-1)).toMatchObject({
        success: true,
        data: { ok: true },
      });
      await h.one.run(call(method, { resetUnreadableStore: true }));
      expect(h.one.messages.at(-1)).toMatchObject({
        success: false,
        errorCode: 'REMOTE_FORBIDDEN',
      });
      expect(handler).toHaveBeenCalledTimes(1);
      handler.mockRestore();
    },
  );

  it('serves admin methods only on desktop and drops wizard messages before the gateway', async () => {
    for (const method of REMOTE_ACCESS_RPC_METHOD_NAMES.filter(
      (name) =>
        name !== 'remoteAccess:disable' &&
        name !== 'remoteAccess:signOutAllDevices',
    )) {
      await h.one.run(call(method));
      expect(h.one.messages.at(-1)).toMatchObject({
        errorCode: 'REMOTE_FORBIDDEN',
      });
    }
    await h.desktop(call('remoteAccess:getStatus'));
    expect(h.sender.send).toHaveBeenCalledWith(
      'to-renderer',
      expect.objectContaining({ success: true }),
    );
    const dispatch = jest.spyOn(h.gateway, 'dispatchFireAndForget');
    await h.one.run({ type: M.SETUP_WIZARD_COMPLETE });
    expect(dispatch).not.toHaveBeenCalled();
  });
});
