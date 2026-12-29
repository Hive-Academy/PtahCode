import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DependencyContainer } from 'tsyringe';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import { currentRpcSource } from '@ptah-extension/rpc-handlers';
import { ReplayRecorder } from '../replay/replay-recorder';
import { IpcBridge } from './ipc-bridge';

const nativeContents = new Map<number, Contents>();
const listeners = new Map<string, (...args: unknown[]) => unknown>();
jest.mock('electron', () => ({
  webContents: { fromId: (id: number) => nativeContents.get(id) },
  ipcMain: {
    on: (channel: string, listener: (...args: unknown[]) => unknown) =>
      listeners.set(channel, listener),
    handle: jest.fn(),
    removeHandler: jest.fn(),
    removeAllListeners: jest.fn(),
  },
}));

const documentPath = resolve(__dirname, '../renderer/index.html');

class Contents extends EventEmitter {
  mainFrame = { url: pathToFileURL(documentPath).href };
  destroyed = false;
  send = jest.fn();
  constructor(readonly id: number) {
    super();
  }
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    this.destroyed = true;
    this.emit('destroyed');
  }
  reload() {
    this.mainFrame = { ...this.mainFrame };
    this.emit('did-navigate');
  }
}

function setup() {
  const owner = new Contents(1);
  const successor = new Contents(2);
  nativeContents.set(owner.id, owner);
  nativeContents.set(successor.id, successor);
  let current = owner;
  const handleMessage = jest.fn(async () => ({
    success: true,
    data: currentRpcSource(),
  }));
  const container = { resolve: () => ({ handleMessage }) };
  const recorder = new ReplayRecorder({
    outputPath: resolve(__dirname, 'unused.json'),
    writeFile: jest.fn(),
  });
  const recordPush = jest
    .spyOn(recorder, 'recordPush')
    .mockImplementation(() => undefined);
  const bridge = new IpcBridge(
    container as unknown as DependencyContainer,
    () => ({
      webContents: {
        id: current.id,
        send: current.send,
        isDestroyed: () => current.destroyed,
      },
    }),
    [documentPath],
    recorder,
  );
  const deliver = jest.fn();
  bridge.setRemotePushSink({ deliver, hasLiveClients: () => true });
  return {
    bridge,
    owner,
    successor,
    deliver,
    recordPush,
    replace: () => {
      current = successor;
    },
  };
}

it('takes identity from the sender across reload and replacement despite renderer-supplied IDs', async () => {
  const { bridge, owner, successor, replace } = setup();
  bridge.initialize();
  async function call(sender: Contents) {
    await listeners.get('rpc')?.(
      { sender, senderFrame: sender.mainFrame },
      {
        type: 'rpc:call',
        windowId: 99,
        payload: {
          method: 'test:get',
          params: { windowId: 99 },
          correlationId: 'example',
        },
      },
    );
    expect(sender.send).toHaveBeenLastCalledWith(
      'to-renderer',
      expect.objectContaining({
        data: { kind: 'desktop', windowId: sender.id },
      }),
    );
  }
  expect(bridge.mainWindowId()).toBe(owner.id);
  await call(owner);
  owner.reload();
  await call(owner);
  expect(bridge.mainWindowId()).toBe(owner.id);
  replace();
  expect(bridge.mainWindowId()).toBe(successor.id);
  await call(successor);
});

it('sends only to the captured document and requires recapture after reload', () => {
  const { bridge, owner, deliver, recordPush } = setup();
  const flag = jest.replaceProperty(
    globalThis as Record<string, unknown>,
    '__PTAH_REPLAY_RECORDER__',
    true,
  );
  const send = bridge.captureWindowSender(owner.id);
  const message = {
    type: MESSAGE_TYPES.BATCH,
    payload: { events: [{ type: 'example' }] },
  };
  expect(send?.(message)).toBe(true);
  expect(owner.send).toHaveBeenCalledWith('to-renderer', message);
  owner.reload();
  expect(send?.(message)).toBe(false);
  expect(bridge.captureWindowSender(owner.id)?.(message)).toBe(true);
  expect(owner.send).toHaveBeenCalledTimes(2);
  expect(deliver).not.toHaveBeenCalled();
  expect(recordPush).not.toHaveBeenCalled();
  bridge.sendToRenderer({ type: 'ordinary' });
  expect(recordPush).toHaveBeenCalledTimes(1);
  flag.restore();
});

it('drops queued delivery after destruction even when a successor exists', async () => {
  const { bridge, owner, successor, replace, deliver, recordPush } = setup();
  const destroyed = jest.fn();
  expect(bridge.onWindowDestroyed(owner.id, destroyed)).toBe(true);
  const send = bridge.captureWindowSender(owner.id);
  const queued = Promise.resolve().then(() => send?.({ type: 'example' }));
  owner.destroy();
  expect(destroyed).toHaveBeenCalledTimes(1);
  expect(bridge.mainWindowId()).toBeNull();
  expect(send?.({})).toBe(false);
  replace();
  expect(await queued).toBe(false);
  expect(bridge.captureWindowSender(owner.id)).toBeNull();
  expect(successor.send).not.toHaveBeenCalled();
  expect(owner.send).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
  expect(recordPush).not.toHaveBeenCalled();
});

it('stops delivery on replacement while still observing the original owner until destruction', () => {
  const { bridge, owner, successor, replace } = setup();
  const destroyed = jest.fn();
  const send = bridge.captureWindowSender(owner.id);
  expect(bridge.onWindowDestroyed(owner.id, destroyed)).toBe(true);
  replace();
  expect(send?.({ type: 'example' })).toBe(false);
  expect(owner.send).not.toHaveBeenCalled();
  expect(successor.send).not.toHaveBeenCalled();
  expect(destroyed).not.toHaveBeenCalled();
  owner.destroy();
  expect(destroyed).toHaveBeenCalledTimes(1);
});
