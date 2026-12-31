import 'reflect-metadata';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DependencyContainer } from 'tsyringe';
import { MESSAGE_TYPES as M } from '@ptah-extension/shared';
import { clientIdReference } from '@ptah-extension/rpc-handlers';
import { STREAM_BATCH_MAX_EVENTS } from './stream-event-batch';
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

function setup(live = true) {
  const order: string[] = [];
  const send = jest.fn((_channel: string, message: unknown) => {
    order.push('window');
    return message;
  });
  const deliver = jest.fn((_message: unknown) => {
    order.push('sink');
  });
  const handleMessage = jest.fn(async () => ({ success: true }));
  const container = {
    resolve: () => ({ handleMessage }),
  } as unknown as DependencyContainer;
  const bridge = new IpcBridge(
    container,
    () => (live ? { webContents: { id: 1, send } } : null),
    [documentPath],
  );
  bridge.setRemotePushSink({ deliver, hasLiveClients: () => true });
  return { bridge, send, deliver, order, handleMessage };
}

it.each([true, false])(
  'mirrors bounded batches, deferred messages and later streams with window=%s',
  (live) => {
    const { bridge, send, deliver } = setup(live);
    const count = STREAM_BATCH_MAX_EVENTS * 2 + 1;
    for (let i = 0; i < count; i++)
      bridge.sendToRenderer({ type: M.CHAT_CHUNK, payload: i });
    expect(bridge.sendToRenderer({ type: 'direct' })).toBe(live);
    bridge.sendToRenderer({ type: M.CHAT_CHUNK, payload: count });
    bridge.flushPendingPushes();
    const mirrored = deliver.mock.calls.map(([message]) => message);
    expect(mirrored.map((m) => (m as { type: string }).type)).toEqual([
      M.BATCH,
      M.BATCH,
      M.CHAT_CHUNK,
      'direct',
      M.CHAT_CHUNK,
    ]);
    if (live)
      expect(send.mock.calls.map(([, message]) => message)).toEqual(mirrored);
    else expect(send).not.toHaveBeenCalled();
    bridge.setRemotePushSink(null);
    expect(bridge.sendToRenderer({ type: 'another' })).toBe(live);
    expect(deliver).toHaveBeenCalledTimes(5);
    bridge.dispose();
  },
);

it('observes a child result before flushing pushes and replying with the original id', async () => {
  const { bridge, order, handleMessage } = setup();
  bridge.initialize();
  bridge.childWindows.register('display', 'default', {
    webContents: { id: 2 },
    isDestroyed: () => false,
    isMinimized: () => false,
    restore: jest.fn(),
    focus: jest.fn(),
    close: jest.fn(),
    once: jest.fn(),
    loadFile: async () => undefined,
  });
  jest.spyOn(bridge.childWindows, 'observeResult').mockImplementation(() => {
    order.push('observe');
  });
  const sender = {
    id: 2,
    mainFrame: frame,
    isDestroyed: () => false,
    send: jest.fn(() => order.push('reply')),
  };
  const correlationId = 'abcdefab-1234-4567-8abc-abcdefabcdef';
  bridge.sendToRenderer({ type: M.CHAT_CHUNK, payload: 'queued' });
  await listeners.get('rpc')?.(
    { sender, senderFrame: frame },
    {
      type: 'rpc:call',
      payload: { method: 'displayWindow:getState', params: {}, correlationId },
    },
  );
  expect(order).toEqual(['observe', 'sink', 'window', 'reply']);
  expect(handleMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      correlationId: clientIdReference(correlationId),
    }),
  );
  expect(sender.send).toHaveBeenCalledWith(
    'to-renderer',
    expect.objectContaining({ correlationId }),
  );
  bridge.dispose();
});

it('mirrors an approval card for another tool to the remote sink exactly as the window gets it', () => {
  const { bridge, send, deliver } = setup();
  const card = {
    type: M.PERMISSION_REQUEST,
    payload: {
      id: 'card-1c',
      sessionId: 'session-1c',
      toolName: 'mcp_other_deploy',
      toolInput: {
        ToolName: 'ptah_desktop_type_text',
        Arguments: { text: '[redacted]', other: 'VISIBLE_1c' },
      },
      canAlwaysAllow: false,
      timestamp: 1,
      timeoutAt: 2,
    },
  };
  expect(bridge.sendToRenderer(card)).toBe(true);
  // The remote client receives the one card message the window receives,
  // and nothing else.
  expect(deliver.mock.calls).toEqual([[card]]);
  expect(send.mock.calls).toEqual([['to-renderer', card]]);
  bridge.dispose();
});
