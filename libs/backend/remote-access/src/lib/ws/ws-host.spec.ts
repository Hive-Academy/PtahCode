import { createServer } from 'node:http';
import { connect, type Socket } from 'node:net';
import { once } from 'node:events';
import WebSocket from 'ws';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import { WsHost } from './ws-host';
import { RemoteClientHub } from './remote-client-hub';
import { buildRemoteCapabilitySnapshot } from '../policy/remote-capability-snapshot';
import { WS_LIMITS } from '../remote-access.constants';
const clock = {
  now: () => Date.now(),
  setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
  clearInterval: (t: NodeJS.Timeout) => clearInterval(t),
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (t: NodeJS.Timeout) => clearTimeout(t),
};
const auth = JSON.stringify({ type: 'auth', token: 'secret' });
const call = JSON.stringify({
  type: 'rpc:call',
  payload: { method: 'session:rename', correlationId: 'c' },
});
const config = {
  workspaceRoot: '/root',
  workspaceName: 'name',
  platform: 'linux' as const,
  initialView: null,
  zoneChangeDetectionFallback: false,
  isDevInstance: false,
};
const verify = jest.fn();
const confirmDevice = jest.fn();
const gateway = {
  readStartupConfig: jest.fn(() => ({ ...config, secret: 'never' }) as const),
  dispatchRpc: jest.fn(),
  dispatchFireAndForget: jest.fn(),
};
let server: ReturnType<typeof createServer>, port: number, hub: RemoteClientHub;
const sockets = new Set<Socket>();
beforeEach(async () => {
  jest.clearAllMocks();
  const verdict = {
    ok: true,
    record: {
      deviceId: 'dev',
      absoluteExpiresAt: Date.now() + 60000,
      lastSeenAt: Date.now(),
    },
  };
  verify.mockReturnValue(verdict);
  confirmDevice.mockResolvedValue(verdict);
  gateway.dispatchRpc.mockResolvedValue({
    type: 'rpc:response',
    success: true,
  });
  hub = new RemoteClientHub(
    clock,
    {
      touch: jest.fn(),
      confirmDevice,
    },
    { event: jest.fn() },
  );
  const host = new WsHost({
    gateway,
    store: { verify },
    hub,
    listenerInstanceId: 'current',
  });
  server = createServer();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (req, raw, head) =>
    host.upgrade(req, raw as Socket, head, {
      scheme: 'http',
      class: 'loopback',
      authority: { host: '127.0.0.1', port },
    }),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error();
  port = address.port;
});
afterEach(async () => {
  hub.closeAll(4410, 'quit');
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
async function open() {
  const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws');
  await once(ws, 'open');
  return ws;
}
async function signedIn() {
  const ws = await open();
  const reply = once(ws, 'message');
  ws.send(auth);
  const [data] = await reply;
  const frame = JSON.parse(data.toString()) as { capabilities: unknown };
  expect(frame).toMatchObject({
    type: 'auth:ok',
    v: 1,
    features: ['ping'],
    config,
  });
  expect(frame.capabilities).toStrictEqual(buildRemoteCapabilitySnapshot());
  expect(data.toString()).not.toContain('never');
  expect(ws.extensions).toBe('');
  return ws;
}
async function closed(ws: WebSocket) {
  const [code, reason] = await once(ws, 'close');
  return [code, reason.toString()];
}
it.each([
  '{',
  '{}',
  call,
  '{"type":"auth","token":"secret","v":2}',
  Buffer.from(auth),
])('requires auth as first text message %#', async (frame) => {
  const ws = await open();
  ws.send(frame);
  expect(await closed(ws)).toEqual([4401, 'auth-required']);
  expect(verify).not.toHaveBeenCalled();
});
it('never admits a client when confirmation persistence fails', async () => {
  confirmDevice.mockRejectedValueOnce(Error('write failed'));
  const ws = await open();
  const received = jest.fn();
  ws.on('message', received);
  ws.send(auth);
  await closed(ws);
  expect(received).not.toHaveBeenCalled();
  expect(hub.count).toBe(0);
});
async function pendingLogin() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  const pending = new Promise<unknown>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  confirmDevice.mockReturnValueOnce(pending);
  const ws = await open();
  const received = jest.fn();
  ws.on('message', received);
  const closing = closed(ws);
  // A pong proves the server has processed both preceding frames.
  const pong = once(ws, 'pong');
  ws.send(auth);
  ws.send(call);
  ws.ping();
  await pong;
  expect(confirmDevice).toHaveBeenCalledWith('dev');
  expect(received).not.toHaveBeenCalled();
  expect(gateway.dispatchRpc).not.toHaveBeenCalled();
  return {
    ws,
    closing,
    received,
    accept: () => resolve(verify.mock.results.at(-1)?.value),
    revoke: () => resolve({ ok: false, reason: 'revoked' }),
    fail: () => reject(Error('write failed')),
  };
}
it('dispatches buffered RPCs only after confirmation succeeds', async () => {
  const login = await pendingLogin();
  expect(hub.count).toBe(0);
  const reply = once(login.ws, 'message');
  login.accept();
  const [data] = await reply;
  expect(data.toString()).toContain('auth:ok');
  expect(gateway.dispatchRpc).toHaveBeenCalledTimes(1);
  expect(hub.count).toBe(1);
});
it.each(['revoke', 'fail'] as const)(
  'drops buffered RPCs and preserves the live peer on confirmation %s',
  async (outcome) => {
    const peer = await signedIn();
    const login = await pendingLogin();
    login[outcome]();
    const result = await login.closing;
    if (outcome === 'revoke') expect(result).toEqual([4401, 'revoked']);
    else expect(result[0]).toBe(1006);
    expect(login.received).not.toHaveBeenCalled();
    expect(gateway.dispatchRpc).not.toHaveBeenCalled();
    expect(peer.readyState).toBe(WebSocket.OPEN);
    expect(hub.count).toBe(1);
  },
);
describe('permission answers', () => {
  const answer = JSON.stringify({
    type: MESSAGE_TYPES.SDK_PERMISSION_RESPONSE,
    payload: { id: 'request-1', decision: 'allow' },
  });

  it('come only from a paired and authenticated device', async () => {
    const stranger = await open();
    stranger.send(answer);
    expect(await closed(stranger)).toEqual([4401, 'auth-required']);

    verify.mockReturnValueOnce({ ok: false, reason: 'revoked' });
    const unpaired = await open();
    unpaired.send(auth);
    unpaired.send(answer);
    expect((await closed(unpaired))[0]).toBe(4401);

    const login = await pendingLogin();
    login.ws.send(answer);
    login.revoke();
    await login.closing;
    expect(gateway.dispatchFireAndForget).not.toHaveBeenCalled();

    const device = await signedIn();
    const pong = once(device, 'pong');
    device.send(answer);
    device.ping();
    await pong;
    expect(gateway.dispatchFireAndForget).toHaveBeenCalledTimes(1);
    expect(gateway.dispatchFireAndForget).toHaveBeenCalledWith(
      MESSAGE_TYPES.SDK_PERMISSION_RESPONSE,
      expect.objectContaining({
        payload: { id: 'request-1', decision: 'allow' },
      }),
      expect.objectContaining({ kind: 'remote', deviceId: 'dev' }),
    );
  });
});
it('closes with 1009 on pending overflow and discards buffered RPCs', async () => {
  const login = await pendingLogin();
  login.ws.send(call.padEnd(WS_LIMITS.preAuthRawBytes));
  expect((await login.closing)[0]).toBe(1009);
  login.accept();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(login.received).not.toHaveBeenCalled();
  expect(gateway.dispatchRpc).not.toHaveBeenCalled();
  expect(hub.count).toBe(0);
});
it.each(['accept', 'fail'] as const)(
  'preserves closeAll and drops buffered RPCs on late confirmation %s',
  async (outcome) => {
    const login = await pendingLogin();
    hub.closeAll(4410, 'quit');
    login[outcome]();
    expect(await login.closing).toEqual([4410, 'quit']);
    expect(login.received).not.toHaveBeenCalled();
    expect(gateway.dispatchRpc).not.toHaveBeenCalled();
    expect(hub.count).toBe(0);
  },
);
it('times out silent peers', async () => {
  expect(await closed(await open())).toEqual([4401, 'auth-timeout']);
}, 10000);
it('uses default expiry recording on WS verification and sends the refusal', async () => {
  verify.mockReturnValueOnce({ ok: false, reason: 'expired' });
  const ws = await open();
  ws.send(auth);
  expect(await closed(ws)).toEqual([4401, 'expired']);
  expect(verify).toHaveBeenCalledWith('secret', {
    authorityClass: 'loopback',
    listenerInstanceId: 'current',
  });
});
it('accepts fragmented auth and closes malformed post-auth messages with 4400', async () => {
  const ws = await open();
  ws.send(auth.slice(0, 5), { fin: false });
  ws.send(auth.slice(5));
  await once(ws, 'message');
  ws.send('{');
  expect(await closed(ws)).toEqual([4400, 'protocol']);
});
it('keeps the existing connection alive when a replacement handshake fails', async () => {
  const a = await signedIn();
  gateway.readStartupConfig.mockImplementationOnce(() => {
    throw Error('boom');
  });
  const b = await open();
  b.send(auth);
  await closed(b);
  expect(a.readyState).toBe(WebSocket.OPEN);
  expect(hub.count).toBe(1);
});

// RFC 6455 client frame with a zero mask, to put exact wire bytes in the upgrade head.
function masked(text: string) {
  const body = Buffer.from(text);
  const header = Buffer.alloc(body.length < 126 ? 6 : 8);
  header[0] = 0x81;
  header[1] = 0x80 | Math.min(body.length, 126);
  if (body.length >= 126) header.writeUInt16BE(body.length, 2);
  return Buffer.concat([header, body]);
}
async function rawUpgrade(head: Buffer, until: (data: Buffer) => boolean) {
  const socket = connect(port, '127.0.0.1');
  await once(socket, 'connect');
  const request = Buffer.from(
    [
      'GET /ws HTTP/1.1',
      'Host: 127.0.0.1:' + port,
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Version: 13',
      'Sec-WebSocket-Key: MTIzNDU2Nzg5MDEyMzQ1Ng==',
      '',
      '',
    ].join('\r\n'),
  );
  socket.write(Buffer.concat([request, head]));
  let data = Buffer.alloc(0);
  try {
    for await (const chunk of socket) {
      data = Buffer.concat([data, chunk]);
      if (until(data)) return data;
    }
    throw Error('Unexpected disconnect');
  } finally {
    socket.destroy();
  }
}
it('parses coalesced auth and RPC in order at exactly 4096 bytes', async () => {
  const rpc = masked(call);
  const head = Buffer.concat([masked(auth.padEnd(4096 - 8 - rpc.length)), rpc]);
  expect(head.length).toBe(4096);
  const data = await rawUpgrade(head, (b) => b.includes('rpc:response'));
  expect(data.indexOf('auth:ok')).toBeGreaterThan(0);
  expect(data.indexOf('auth:ok')).toBeLessThan(data.indexOf('rpc:response'));
  expect(gateway.dispatchRpc).toHaveBeenCalledTimes(1);
});
it('latches overflow in the upgrade head and sends 1009 without authenticating', async () => {
  const head = Buffer.concat([
    masked(auth),
    masked(call),
    Buffer.alloc(4097),
  ]).subarray(0, 4097);
  const data = await rawUpgrade(head, (b) =>
    b.includes(Buffer.from([0x88, 2, 3, 0xf1])),
  );
  expect(data.includes('auth:ok')).toBe(false);
  expect(verify).not.toHaveBeenCalled();
  expect(gateway.dispatchRpc).not.toHaveBeenCalled();
});
it('stops fragmented input crossing the raw byte budget after upgrade', async () => {
  const ws = await open();
  // Each masked fragment has an eight byte header at these lengths.
  ws.send(auth.padEnd(2040), { fin: false });
  ws.send(' '.repeat(2041));
  expect((await closed(ws))[0]).toBe(1009);
  expect(verify).not.toHaveBeenCalled();
  expect(gateway.dispatchRpc).not.toHaveBeenCalled();
}, 10000);
it('delivers one 20 MiB reply on an idle connection', async () => {
  const ws = await signedIn();
  const size = 20 * 1024 * 1024;
  gateway.dispatchRpc.mockResolvedValueOnce({
    type: 'rpc:response',
    success: true,
    data: 'a'.repeat(size),
  });
  ws.send(call);
  const [raw] = await once(ws, 'message');
  const reply = JSON.parse(raw.toString());
  expect(reply.data).toHaveLength(size);
  expect(reply.correlationId).toBe('c');
  ws.close();
  await closed(ws);
}, 15000);
it('accepts 32 MiB and several attachments below the boundary', async () => {
  const ws = await signedIn();
  ws.send(call.padEnd(WS_LIMITS.maxPayloadBytes));
  await once(ws, 'message');
  const images = Array<string>(3).fill('A'.repeat(7 * 1024 * 1024));
  ws.send(
    JSON.stringify({
      type: 'rpc:call',
      payload: {
        method: 'session:rename',
        correlationId: 'c',
        params: { images },
      },
    }),
  );
  await once(ws, 'message');
  expect(gateway.dispatchRpc).toHaveBeenCalledTimes(2);
  ws.close();
  await closed(ws);
}, 20000);
it.each([false, true])(
  'closes over-limit payloads, fragmented=%s',
  async (fragmented) => {
    const ws = await signedIn();
    const data = 'x'.repeat(WS_LIMITS.maxPayloadBytes);
    if (fragmented) {
      ws.send(data, { fin: false });
      ws.send('x');
    } else ws.send(data + 'x');
    expect((await closed(ws))[0]).toBe(1009);
    expect(gateway.dispatchRpc).not.toHaveBeenCalled();
  },
  20000,
);
describe('wake probe (remote:ping)', () => {
  it('closes unauthenticated remote:ping with 4401 auth-required and sends no pong', async () => {
    const ws = await open();
    const received = jest.fn();
    ws.on('message', received);
    ws.send(JSON.stringify({ type: 'remote:ping', id: 1 }));
    expect(await closed(ws)).toEqual([4401, 'auth-required']);
    expect(received).not.toHaveBeenCalled();
  });

  it('answers valid post-auth remote:ping with remote:pong and ignores malformed or excess probes', async () => {
    const ws = await signedIn();
    const reply = once(ws, 'message');
    ws.send(JSON.stringify({ type: 'remote:ping', id: 9 }));
    const [raw] = await reply;
    expect(JSON.parse(raw.toString())).toEqual({
      type: 'remote:pong',
      id: 9,
    });

    // Excess and malformed probes are ignored without closing the socket.
    ws.send(JSON.stringify({ type: 'remote:ping', id: 10 }));
    ws.send(JSON.stringify({ type: 'remote:ping', id: 0 }));
    ws.send(JSON.stringify({ type: 'remote:ping', id: 11, extra: true }));

    // Subsequent RPC still succeeds, proving the socket stayed open.
    const rpcReply = once(ws, 'message');
    ws.send(call);
    const [rpcRaw] = await rpcReply;
    expect(JSON.parse(rpcRaw.toString())).toMatchObject({
      type: 'rpc:response',
      correlationId: 'c',
      success: true,
    });
    ws.close();
    await closed(ws);
  });
});
