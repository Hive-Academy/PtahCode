import {
  MESSAGE_TYPES as M,
  REMOTE_ACCESS_RPC_METHOD_NAMES,
} from '@ptah-extension/shared';
import { dispatchRemoteRpc } from './remote-rpc-dispatch';
import { RemoteClientHub } from './remote-client-hub';
import { createRemoteLog } from '../log';
const clock = {
  now: () => Date.now(),
  setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
  clearInterval: (t: NodeJS.Timeout) => clearInterval(t),
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (t: NodeJS.Timeout) => clearTimeout(t),
};
function socket() {
  return {
    send: jest.fn(),
    ping: jest.fn(),
    close: jest.fn(),
    terminate: jest.fn(),
    bufferedAmount: 0,
    readyState: 1 as const,
  };
}
const id = 'abcdefab-1234-4567-8abc-abcdefabcdef';
const call = (method = 'session:rename', correlationId = id) => ({
  type: 'rpc:call',
  payload: { method, correlationId, params: {} },
});
function setup() {
  const ws = socket();
  const lines: string[] = [];
  const log = createRemoteLog(
    (line) => lines.push(line),
    () => 'cid#abcdefab',
  );
  const store = { touch: jest.fn() };
  const hub = new RemoteClientHub(clock, store, log);
  const client = hub.open(ws);
  hub.authenticate(client, {
    deviceId: 'dev',
    lastSeenAt: 0,
    absoluteExpiresAt: 1000,
  });
  const gateway = {
    dispatchRpc: jest
      .fn()
      .mockResolvedValue({ type: 'rpc:response', success: true }),
    dispatchFireAndForget: jest.fn(),
    readStartupConfig: jest.fn(),
  };
  return {
    client,
    ws,
    gateway,
    store,
    lines,
    run: (frame: unknown) => dispatchRemoteRpc(frame, client, hub, gateway),
  };
}
beforeEach(() => {
  jest.useFakeTimers({ now: 0 });
});
afterEach(() => {
  jest.useRealTimers();
});
it('uses host ids and restores the client id only on the reply', async () => {
  const { ws, gateway, run } = setup();
  await run(call());
  expect(gateway.dispatchRpc).toHaveBeenCalledWith(
    { method: 'session:rename', correlationId: 'r-1', params: {} },
    expect.objectContaining({ kind: 'remote', deviceId: 'dev' }),
  );
  expect(JSON.parse(ws.send.mock.calls[0][0]).correlationId).toBe(id);
  gateway.dispatchRpc.mockRejectedValue(Error('secret'));
  await run(call());
  expect(ws.send.mock.calls[1][0]).not.toContain('secret');
  expect(JSON.parse(ws.send.mock.calls[1][0]).success).toBe(false);
});
it('refuses unknown, admin, host-only and structurally unsafe calls before the gateway', async () => {
  const { ws, gateway, lines, run } = setup();
  await run(call('untrusted text'));
  await run(call(REMOTE_ACCESS_RPC_METHOD_NAMES[0]));
  await run(call('settings:import'));
  expect(JSON.parse(ws.send.mock.calls[0][0]).error).toBe('Method not found');
  expect(lines.join('')).not.toContain('untrusted text');
  expect(JSON.parse(ws.send.mock.calls[1][0]).errorCode).toBe(
    'REMOTE_FORBIDDEN',
  );
  expect(JSON.parse(ws.send.mock.calls[2][0]).errorCode).toBe('HOST_ONLY');
  await run(call('session:rename', 'bad id'));
  expect(ws.close).toHaveBeenCalledWith(4400, 'protocol');
  expect(gateway.dispatchRpc).not.toHaveBeenCalled();
});
it('drops late replies and later calls even before a timer runs', async () => {
  const { run, ws, gateway } = setup();
  const inFlight = run(call());
  jest.setSystemTime(1000);
  await inFlight;
  await run(call());
  expect(ws.send).not.toHaveBeenCalled();
  expect(ws.close).toHaveBeenCalledWith(4401, 'expired');
  expect(gateway.dispatchRpc).toHaveBeenCalledTimes(1);
});
it.each([
  { type: M.SDK_PERMISSION_RESPONSE, response: { id, decision: 'deny' } },
  { type: M.SDK_PERMISSION_RESPONSE, payload: { id, decision: 'allow' } },
  { type: M.SDK_PERMISSION_CLOSE, payload: { id, kind: 'expired' } },
  { type: M.ASK_USER_QUESTION_RESPONSE, payload: { id, answers: {} } },
  {
    type: M.AGENT_MONITOR_PERMISSION_RESPONSE,
    payload: { requestId: id, decision: 'deny' },
  },
])('validates and references prompt IDs for $type', async (frame) => {
  const { run, gateway, lines, store } = setup();
  await run(frame);
  await run({ type: frame.type, payload: {} });
  await run(JSON.parse(JSON.stringify(frame).replace(id, 'bad id')));
  await run({ type: 'unknown' });
  expect(gateway.dispatchFireAndForget).toHaveBeenCalledTimes(1);
  expect(gateway.dispatchFireAndForget).toHaveBeenCalledWith(
    frame.type,
    frame,
    expect.objectContaining({ kind: 'remote' }),
  );
  expect(store.touch).toHaveBeenCalledTimes(1);
  expect(lines.join('')).toContain('cid#');
  expect(lines.join('')).not.toContain('1234-4567');
});
