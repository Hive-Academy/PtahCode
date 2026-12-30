import { RemoteClientHub } from './remote-client-hub';
import { dispatchRemoteRpc } from './remote-rpc-dispatch';
import { TOKENS } from '../remote-access.constants';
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
let hub: RemoteClientHub;
const store = { touch: jest.fn(), confirmDevice: jest.fn() };
beforeEach(() => {
  jest.useFakeTimers({ now: 0 });
  store.touch.mockClear();
  hub = new RemoteClientHub(clock, store, { event: jest.fn() });
});
afterEach(() => jest.useRealTimers());
function connect(deviceId = 'a', absoluteExpiresAt = Infinity, lastSeenAt = 0) {
  const ws = socket();
  const client = hub.open(ws);
  const accepted = hub.authenticate(client, {
    deviceId,
    absoluteExpiresAt,
    lastSeenAt,
  });
  return { client, ws, accepted };
}
it('limits pending and total connections, and a same-device connection takes over', () => {
  const sockets = Array.from({ length: 4 }, () => socket());
  const pending = sockets.map((ws) => hub.open(ws));
  const fifth = socket();
  hub.open(fifth);
  expect(fifth.close).toHaveBeenCalledWith(4429, 'too-many');
  for (const client of pending)
    expect(
      hub.authenticate(client, {
        deviceId: 'a',
        absoluteExpiresAt: 10000,
        lastSeenAt: 0,
      }),
    ).toBe(true);
  // Each same-device login evicted the one before it: one live peer remains.
  for (const ws of sockets.slice(0, 3))
    expect(ws.close).toHaveBeenCalledWith(4411, 'opened-elsewhere');
  expect(sockets[3].close).not.toHaveBeenCalled();
  expect(hub.count).toBe(1);
  const first = connect('b');
  const second = connect('b');
  expect(first.accepted).toBe(true);
  expect(second.accepted).toBe(true);
  expect(first.ws.close).toHaveBeenCalledWith(4411, 'opened-elsewhere');
  expect(second.ws.close).not.toHaveBeenCalled();
  expect(hub.count).toBe(2);
  for (let i = 0; i < 6; i++) expect(connect('d' + i).accepted).toBe(true);
  expect(hub.count).toBe(8);
  expect(connect('full').ws.close).toHaveBeenCalledWith(4429, 'too-many');
  // A same-device login at the cap takes over rather than being refused.
  const takeover = connect('d0');
  expect(takeover.accepted).toBe(true);
  expect(hub.count).toBe(8);
  hub.closeAll(4410, 'quit');
  expect(hub.hasLiveClients()).toBe(false);
});
it('arms a ten second timeout for each outstanding ping without recording activity', () => {
  const a = connect('a'),
    b = connect('b');
  jest.advanceTimersByTime(39900);
  expect(b.ws.ping).toHaveBeenCalledTimes(1);
  hub.pong(a.client);
  jest.advanceTimersByTime(100);
  expect(a.ws.terminate).not.toHaveBeenCalled();
  expect(b.ws.terminate).toHaveBeenCalled();
  expect(store.touch).not.toHaveBeenCalled();
});
it('extends idle on activity, caps at absolute expiry and checks resume', () => {
  const a = connect('a', 2000, 1000 - TOKENS.idleLifetimeMs);
  const idle = connect('b', Infinity, 1000 - TOKENS.idleLifetimeMs);
  jest.advanceTimersByTime(500);
  hub.activity(a.client);
  expect(a.client.deadline).toBe(2000);
  jest.advanceTimersByTime(500);
  expect(idle.ws.close).toHaveBeenCalledWith(4401, 'expired');
  hub.deliver({ type: 'stream' });
  jest.setSystemTime(2000);
  hub.onSystemResume();
  hub.deliver({ type: 'stream' });
  expect(a.ws.send).toHaveBeenCalledTimes(1);
  expect(a.ws.close).toHaveBeenCalledWith(4401, 'expired');
  expect(hub.hasLiveClients()).toBe(false);
});
it('still expires the 14-day idle limit while wake pings continue', async () => {
  const gateway = {
    dispatchRpc: jest.fn(),
    dispatchFireAndForget: jest.fn(),
    readStartupConfig: jest.fn(),
  };
  const a = connect('a', Infinity, 5000 - TOKENS.idleLifetimeMs);
  jest.advanceTimersByTime(2500);
  await dispatchRemoteRpc(
    { type: 'remote:ping', id: 1 },
    a.client,
    hub,
    gateway,
  );
  expect(a.ws.send).toHaveBeenCalledTimes(1);
  expect(store.touch).not.toHaveBeenCalled();
  expect(a.ws.close).not.toHaveBeenCalled();

  jest.advanceTimersByTime(1500);
  await dispatchRemoteRpc(
    { type: 'remote:ping', id: 2 },
    a.client,
    hub,
    gateway,
  );
  expect(a.ws.send).toHaveBeenCalledTimes(2);
  expect(a.ws.close).not.toHaveBeenCalled();

  jest.advanceTimersByTime(1000);
  expect(a.ws.close).toHaveBeenCalledWith(4401, 'expired');
  expect(hub.hasLiveClients()).toBe(false);
  await dispatchRemoteRpc(
    { type: 'remote:ping', id: 3 },
    a.client,
    hub,
    gateway,
  );
  expect(a.ws.send).toHaveBeenCalledTimes(2);
});
it('filters nested admin and auth pushes on a copy, serializes once and isolates failures', () => {
  const a = connect('a'),
    b = connect('b');
  const admin = { type: 'remoteAccess:status' };
  const auth = { type: 'auth:ok' };
  const chat = { type: 'chat', payload: { toJSON: jest.fn(() => 1) } };
  const batch = {
    type: 'batch',
    payload: {
      events: [
        admin,
        chat,
        auth,
        { type: 'batch', payload: { events: [admin] } },
      ],
    },
  };
  hub.deliver(admin);
  hub.deliver(auth);
  hub.deliver(batch);
  expect(chat.payload.toJSON).toHaveBeenCalledTimes(1);
  expect(batch.payload.events).toHaveLength(4);
  expect(JSON.parse(a.ws.send.mock.calls[0][0])).toEqual({
    type: 'batch',
    payload: { events: [{ type: 'chat', payload: 1 }] },
  });
  expect(b.ws.send).toHaveBeenCalledTimes(1);
  a.ws.send.mockImplementation(() => {
    throw Error();
  });
  expect(() => hub.deliver({ type: 'chat' })).not.toThrow();
  expect(b.ws.send).toHaveBeenCalledTimes(2);
  expect(() => hub.deliver({ type: 'bad', payload: BigInt(1) })).not.toThrow();
});

it('drops live Git output and cleans worktree errors including batches without changing desktop payloads', () => {
  const { ws } = connect();
  const output = {
    type: 'git:operationOutput',
    payload: { operationId: 'op', stream: 'stderr', chunk: 'canary-fragment' },
  };
  const change = {
    type: 'git:worktreeChanged',
    payload: {
      operationId: 'op',
      success: false,
      error: 'https://user:canary-password@example.test/repo',
    },
  };
  hub.deliver(output);
  hub.deliver({ type: 'batch', payload: { events: [output, change] } });
  const sent = JSON.stringify(ws.send.mock.calls);
  expect(sent).not.toContain('canary');
  expect(sent).not.toContain('git:operationOutput');
  expect(sent).toContain('git:worktreeChanged');
  expect(output.payload.chunk).toBe('canary-fragment');
  expect(change.payload.error).toContain('canary-password');
});
