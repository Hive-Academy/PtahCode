import 'reflect-metadata';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import WebSocket from 'ws';
import { container } from 'tsyringe';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  PLATFORM_TOKENS,
  type IOutputChannel,
} from '@ptah-extension/platform-core';
import {
  AgentRpcHandlers,
  clientIdReference,
} from '@ptah-extension/rpc-handlers';
import { createRemoteAccessService } from '@ptah-extension/remote-access';
import { MESSAGE_TYPES as M } from '@ptah-extension/shared';
import {
  HANG_LOG_FILE_NAME,
  RpcHandler,
  TOKENS,
  hangBreadcrumbs,
  type Logger,
  type SentryService,
} from '@ptah-extension/vscode-core';
import {
  ElectronLoggerAdapter,
  ElectronOutputManagerAdapter,
} from '../di/electron-adapters';
import { ProcessLifecycleRecorder } from '../services/diagnostics/process-lifecycle-recorder';
import { ReplayRecorder } from '../replay/replay-recorder';
import { IpcBridge } from '../ipc/ipc-bridge';
import { ElectronRemoteGateway } from './electron-remote-gateway';

jest.mock('electron', () => ({
  app: { getGPUFeatureStatus: () => ({}) },
  ipcMain: { removeAllListeners: jest.fn(), removeHandler: jest.fn() },
}));

it('keeps pairing failures, malformed frames, prompt ids and handler errors out of host sinks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ptah-b7-'));
  const code = '1234-4567';
  const dummy = 'ptr1.ABCDEFGHJKMN.' + 'Z'.repeat(43);
  const uuid = 'abcdefab-1234-4567-8abc-abcdefabcdef';
  const lines: string[] = [];
  const channel = {
    name: 'Ptah',
    appendLine: (line: string) => lines.push(line),
  } as unknown as IOutputChannel;
  const logger = new ElectronLoggerAdapter(
    new ElectronOutputManagerAdapter(channel),
  );
  const debug = jest.spyOn(logger, 'debug');
  const breadcrumbs = jest.spyOn(hangBreadcrumbs, 'begin');
  const captureException = jest.fn();
  const rpc = new RpcHandler(
    logger as unknown as Logger,
    { captureException } as unknown as SentryService,
    undefined,
  );
  const scope = container.createChildContainer();
  scope.registerInstance(TOKENS.RPC_HANDLER, rpc);
  scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_STATE_STORAGE, {});
  scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
    getWorkspaceRoot: () => dir,
  });
  const handleResponse = jest.fn(() => false);
  scope.registerInstance(SDK_TOKENS.SDK_PERMISSION_HANDLER, { handleResponse });
  const agent = new AgentRpcHandlers(
    ...([
      logger,
      rpc,
      {},
      {},
      {},
      {},
      {},
      { get: () => true },
      {},
      scope,
      {},
      {},
      {},
      {},
    ] as unknown as ConstructorParameters<typeof AgentRpcHandlers>),
  );
  agent.register();
  rpc.registerMethod('session:list', async () => {
    throw Error(code + dummy);
  });
  let replay = '';
  const recorder = new ReplayRecorder({
    outputPath: join(dir, 'test.json'),
    writeFile: (_, text) => {
      replay = text;
    },
  });
  const bridge = new IpcBridge(
    scope,
    () => ({ webContents: { id: 1, send: jest.fn() } }),
    [],
    recorder,
    logger,
  );
  const globals = globalThis as Record<string, unknown>;
  const previous = globals['__PTAH_REPLAY_RECORDER__'];
  globals['__PTAH_REPLAY_RECORDER__'] = true;
  const service = createRemoteAccessService({
    testPort: 0,
    detectCli: async () => null,
    writeLog: (line) => logger.info(line),
    notifier: {
      notify: (type, payload) => bridge.sendToRenderer({ type, payload }),
    },
    gateway: new ElectronRemoteGateway(scope, bridge),
    platform: {
      userDataDir: dir,
      rendererDir: dir,
      assetsDir: resolve(__dirname, '../assets/remote-access'),
      osPlatform: 'linux',
      isDevInstance: true,
      isRoot: () => false,
      onSystemResume: () => ({ dispose: jest.fn() }),
      clock: {
        now: Date.now,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
      },
    },
  });
  bridge.setRemotePushSink(service.hub);
  const lifecycle = new ProcessLifecycleRecorder({
    logsPath: dir,
    getLogger: () => logger,
  });
  const sockets: WebSocket[] = [];
  try {
    expect(await service.enable()).toMatchObject({ ok: true });
    const origin = 'http://127.0.0.1:' + service.getStatus().ports.local;
    const post = (value: string) =>
      fetch(origin + '/api/pair', {
        method: 'POST',
        headers: {
          origin,
          'content-type': 'application/json',
          connection: 'close',
        },
        body: JSON.stringify({ code: value, label: 'test' }),
      });
    expect((await post(code)).ok).toBe(false);
    const open = async () => {
      const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws', {
        origin,
      });
      sockets.push(ws);
      await once(ws, 'open');
      return ws;
    };
    const bad = await open();
    bad.send(JSON.stringify({ type: 'auth', token: dummy, code }));
    expect((await once(bad, 'close'))[0]).toBe(4401);
    const issue = await service.createPairingCode();
    if (!issue.ok) throw Error(issue.reason);
    const result = await post(issue.code);
    expect(result.ok).toBe(true);
    const { token } = (await result.json()) as { token: string };
    const socket = await open();
    const send = (frame: unknown) => socket.send(JSON.stringify(frame));
    const next = async () =>
      JSON.parse(
        String(
          (
            await once(socket, 'message', { signal: AbortSignal.timeout(2000) })
          )[0],
        ),
      ) as Record<string, unknown>;
    send({ type: 'auth', v: 1, token });
    expect(await next()).toMatchObject({ type: 'auth:ok' });
    for (const id of [code, dummy, uuid]) {
      const params = {
        requestId: id,
        decision: 'deny',
        reason: 'private answer',
      };
      send({
        type: M.SDK_PERMISSION_RESPONSE,
        response: { id, decision: 'deny' },
      });
      send({ type: M.AGENT_MONITOR_PERMISSION_RESPONSE, payload: params });
      send({
        type: 'rpc:call',
        payload: {
          method: 'agent:permissionResponse',
          params,
          correlationId: id,
        },
      });
      expect(await next()).toMatchObject({ correlationId: id, success: true });
      send({
        type: 'rpc:call',
        payload: { method: 'session:list', params: {}, correlationId: id },
      });
      const reply = await next();
      expect(reply).toMatchObject({ correlationId: id, success: false });
      expect(reply['error']).not.toContain(code);
      expect(reply['error']).not.toContain(dummy);
    }
    expect(handleResponse).toHaveBeenCalledTimes(9);
    expect(captureException).toHaveBeenCalledTimes(3);
    expect(breadcrumbs).toHaveBeenCalledWith('rpc', 'agent:permissionResponse');
    const window = Object.assign(new EventEmitter(), {
      id: 1,
      webContents: new EventEmitter(),
    });
    lifecycle.attachWindow(
      window as unknown as Parameters<typeof lifecycle.attachWindow>[0],
    );
    window.webContents.emit('console-message', {
      level: 'error',
      message: dummy,
      lineNumber: 1,
      sourceId: 'renderer',
    });
    window.emit('unresponsive');
    const hang = await readFile(join(dir, HANG_LOG_FILE_NAME), 'utf8');
    expect(hang).toContain('window-unresponsive');
    bridge.sendToRenderer({ type: 'public-event' });
    recorder.flush();
    expect(replay).toContain('public-event');
    expect(lines.join('')).toContain('[REDACTED]');
    const logs = JSON.stringify(
      [
        lines,
        hang,
        replay,
        debug.mock.calls,
        breadcrumbs.mock.calls,
        captureException.mock.calls,
      ],
      (_, value: unknown) => (value instanceof Error ? value.stack : value),
    );
    for (const id of [code, dummy, uuid])
      expect(logs).toContain(clientIdReference(id));
    for (const value of [
      code,
      dummy,
      uuid,
      'private answer',
      token,
      issue.code,
    ])
      expect(logs).not.toContain(value);
  } finally {
    for (const socket of sockets) socket.terminate();
    await service.shutdown({ budgetMs: 1000 });
    lifecycle.dispose();
    bridge.dispose();
    globals['__PTAH_REPLAY_RECORDER__'] = previous;
    jest.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  }
});
