import 'reflect-metadata';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DependencyContainer } from 'tsyringe';
import {
  MESSAGE_TYPES,
  REMOTE_ACCESS_RPC_METHOD_NAMES,
} from '@ptah-extension/shared';
import { ReplayRecorder } from '../replay/replay-recorder';
import { IpcBridge } from './ipc-bridge';

const listeners = new Map<string, (...args: unknown[]) => unknown>();
jest.mock('electron', () => ({
  ipcMain: {
    on: (channel: string, listener: (...args: unknown[]) => unknown) =>
      listeners.set(channel, listener),
    handle: jest.fn(),
    removeHandler: jest.fn(),
    removeAllListeners: jest.fn(),
  },
}));
const documentPath = resolve(__dirname, '../renderer/index.html');
const frame = { url: pathToFileURL(documentPath).href };

it('excludes admin traffic and both permission answers before every replay tap', async () => {
  const globals = globalThis as Record<string, unknown>;
  const previous = globals['__PTAH_REPLAY_RECORDER__'];
  globals['__PTAH_REPLAY_RECORDER__'] = true;
  let written = '';
  const recorder = new ReplayRecorder({
    outputPath: resolve(__dirname, 'unused.json'),
    writeFile: (_, data) => {
      written = data;
    },
  });
  const calls = jest.spyOn(recorder, 'recordRpcCall');
  const results = jest.spyOn(recorder, 'recordRpcResult');
  const pushes = jest.spyOn(recorder, 'recordPush');
  const code = '1234-4567';
  let pending = true;
  const handleMessage = jest.fn(async ({ method }: { method: string }) => {
    if (method === 'agent:permissionResponse') {
      const success = pending;
      pending = false;
      return { success: true, data: { success } };
    }
    return {
      success: true,
      data: method === 'settings:get' ? 'ordinary' : code,
    };
  });
  const container = {
    resolve: () => ({ handleMessage }),
  } as unknown as DependencyContainer;
  const sender = {
    id: 1,
    mainFrame: frame,
    send: jest.fn(),
    isDestroyed: () => false,
  };
  const bridge = new IpcBridge(
    container,
    () => ({ webContents: sender }),
    [documentPath],
    recorder,
  );
  try {
    bridge.initialize();
    const call = (method: string, params: unknown) =>
      listeners.get('rpc')?.(
        { sender, senderFrame: frame },
        { type: 'rpc:call', payload: { method, params, correlationId: code } },
      );
    for (const method of REMOTE_ACCESS_RPC_METHOD_NAMES)
      await call(method, { code });
    await call('space:saveConnection', { key: code });
    expect(sender.send).toHaveBeenCalledWith(
      'to-renderer',
      expect.objectContaining({ data: code }),
    );
    for (const decision of ['allow', 'deny'])
      await call('agent:permissionResponse', {
        requestId: code,
        decision,
        reason: 'private',
        modifiedInput: { key: 'sensitive' },
      });
    expect(pending).toBe(false);
    const admin = { type: 'remoteAccess:statusChanged', payload: code };
    bridge.sendToRenderer(admin);
    const batch = {
      type: MESSAGE_TYPES.BATCH,
      payload: { events: [admin, { type: 'ordinary-event' }] },
    };
    bridge.sendToRenderer(batch);
    expect(batch.payload.events).toHaveLength(2);
    expect(calls).not.toHaveBeenCalled();
    expect(results).not.toHaveBeenCalled();
    expect(pushes).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(pushes.mock.calls)).not.toContain(code);
    await call('settings:get', {});
    expect(calls).toHaveBeenCalledWith(
      'settings:get',
      {},
      expect.stringMatching(/^cid#/),
    );
    recorder.flush();
    expect(written).toContain('ordinary-event');
    expect(written).toContain('settings:get');
    expect(written).not.toMatch(
      /1234-4567|remoteAccess:|agent:permissionResponse|private|sensitive/,
    );
  } finally {
    bridge.dispose();
    globals['__PTAH_REPLAY_RECORDER__'] = previous;
  }
});
