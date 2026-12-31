import { redactGitWriteResult } from '../policy/remote-redactions';
import {
  MESSAGE_TYPES as M,
  REMOTE_ACCESS_RPC_METHOD_NAMES,
} from '@ptah-extension/shared';
import { dispatchRemoteRpc } from './remote-rpc-dispatch';
import { RemoteClientHub } from './remote-client-hub';
import { createRemoteLog } from '../log';
import * as registry from '../policy/remote-capability-registry';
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
const call = (method = 'session:rename', correlationId = id, params = {}) => ({
  type: 'rpc:call',
  payload: { method, correlationId, params },
});
function setup() {
  const ws = socket();
  const lines: string[] = [];
  const log = createRemoteLog(
    (line) => lines.push(line),
    () => 'cid#abcdefab',
  );
  const store = { touch: jest.fn(), confirmDevice: jest.fn() };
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
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('dispatches only the gate-normalized agent decision', async () => {
  const { gateway, run, client } = setup();
  const params = Object.freeze({ requestId: id, decision: 'always_allow' });
  await run(call('agent:permissionResponse', id, params));
  expect(gateway.dispatchRpc).toHaveBeenCalledWith(
    {
      method: 'agent:permissionResponse',
      correlationId: 'r-1',
      params: { requestId: id, decision: 'allow' },
    },
    client.source,
  );
  expect(params.decision).toBe('always_allow');
});

function withRedaction(redact: registry.RemoteRedaction) {
  jest.spyOn(registry, 'remotePolicyOf').mockReturnValue({
    policy: 'remote-fallback',
    via: 'redacted',
    redact,
  });
  return setup();
}

it('redacts successful data and drops data from failed replies', async () => {
  const redact = jest.fn(() => ({ visible: true }));
  const { gateway, run, ws } = withRedaction(redact);
  const data = { secret: 'private' };
  const envelope = { type: 'rpc:response', data };
  gateway.dispatchRpc
    .mockResolvedValueOnce(Object.freeze({ ...envelope, success: true }))
    .mockResolvedValueOnce({
      ...envelope,
      success: false,
      error: 'Unavailable',
    });
  await run(call());
  await run(call());
  expect(redact).toHaveBeenCalledTimes(1);
  expect(redact).toHaveBeenCalledWith(data);
  expect(ws.send.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
    {
      type: 'rpc:response',
      correlationId: id,
      success: true,
      data: { visible: true },
    },
    {
      type: 'rpc:response',
      correlationId: id,
      success: false,
      error: 'Unavailable',
    },
  ]);
});

it('returns only a generic failure and logs only the method if redaction throws', async () => {
  const { gateway, run, ws, lines, client } = withRedaction(() => {
    throw new Error('sensitive exception');
  });
  const event = jest.spyOn(client.log, 'event');
  gateway.dispatchRpc.mockResolvedValue({
    type: 'rpc:response',
    success: true,
    data: 'sensitive result',
  });
  await run(call());
  expect(ws.send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(ws.send.mock.calls[0][0])).toEqual({
    type: 'rpc:response',
    correlationId: id,
    success: false,
    error: 'Request failed',
  });
  expect(event).toHaveBeenCalledWith('rpc-redaction-failed', {
    method: 'session:rename',
  });
  expect(lines.join('')).not.toContain('sensitive');
});

it.each(['response', 'payload'])(
  'downgrades a chat approval in %s without mutating the frame',
  async (field) => {
    const { gateway, run, lines, client } = setup();
    const type = M.SDK_PERMISSION_RESPONSE;
    const answer = Object.freeze({
      id,
      decision: 'always_allow',
      reason: 'private',
    });
    const frame = Object.freeze({ type, [field]: answer });
    await run(frame);
    expect(gateway.dispatchFireAndForget).toHaveBeenCalledTimes(1);
    expect(gateway.dispatchFireAndForget).toHaveBeenCalledWith(
      type,
      { type, [field]: { ...answer, decision: 'allow' } },
      client.source,
    );
    expect(frame[field]).toBe(answer);
    expect(answer.decision).toBe('always_allow');
    expect(
      lines.filter((line) => line.includes('prompt-answer-downgraded')),
    ).toEqual([
      `[remote-access] prompt-answer-downgraded type=${type} promptId=cid#abcdefab`,
    ]);
    expect(lines.join('')).not.toContain('private');
    expect(lines.join('')).not.toContain(id);
  },
);

it('forwards a permission answer with the remote client source, never as the desktop', async () => {
  // The host maps any non-desktop source to a remote answer, which a bot
  // run's prompt refuses; the frame cannot pick its own source.
  const { gateway, run, client } = setup();
  const type = M.SDK_PERMISSION_RESPONSE;
  await run({ type, response: { id, decision: 'allow' }, source: 'desktop' });
  expect(gateway.dispatchFireAndForget).toHaveBeenCalledTimes(1);
  const [, , source] = gateway.dispatchFireAndForget.mock.calls[0];
  expect(source).toEqual(client.source);
  expect(source).toEqual({
    kind: 'remote',
    deviceId: 'dev',
    clientId: expect.any(String),
  });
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
  expect(lines.join('')).not.toContain('prompt-answer-downgraded');
});

describe('wake probe dispatch (remote:ping)', () => {
  it('replies only with { type: remote:pong, id } via client.send without touching activity or heartbeat', async () => {
    const { ws, store, gateway, client } = setup();
    const hub = { activity: jest.fn() };
    const sendSpy = jest.spyOn(client, 'send');
    client.pingSentAt = 123;

    await dispatchRemoteRpc(
      { type: 'remote:ping', id: 7 },
      client,
      hub,
      gateway,
    );

    expect(sendSpy).toHaveBeenCalledWith({ type: 'remote:pong', id: 7 });
    expect(ws.send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(ws.send.mock.calls[0][0])).toEqual({
      type: 'remote:pong',
      id: 7,
    });
    expect(hub.activity).not.toHaveBeenCalled();
    expect(store.touch).not.toHaveBeenCalled();
    expect(gateway.dispatchRpc).not.toHaveBeenCalled();
    expect(gateway.dispatchFireAndForget).not.toHaveBeenCalled();
    expect(client.pingSentAt).toBe(123);
    expect(ws.close).not.toHaveBeenCalled();
  });

  it('ignores malformed probes without closing and without consuming the rate-limit slot', async () => {
    const { run, ws } = setup();
    for (const bad of [
      { type: 'remote:ping' },
      { type: 'remote:ping', id: 0 },
      { type: 'remote:ping', id: -2 },
      { type: 'remote:ping', id: 1.5 },
      { type: 'remote:ping', id: Number.MAX_SAFE_INTEGER + 1 },
      { type: 'remote:ping', id: '1' },
      { type: 'remote:ping', id: 1, extra: 'no' },
    ]) {
      await run(bad);
    }
    expect(ws.send).not.toHaveBeenCalled();
    expect(ws.close).not.toHaveBeenCalled();

    await run({ type: 'remote:ping', id: 1 });
    expect(ws.send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(ws.send.mock.calls[0][0])).toEqual({
      type: 'remote:pong',
      id: 1,
    });
  });

  it('rate-limits excess probes to at most one pong per second per client without closing', async () => {
    const { run, ws, client } = setup();
    client.authenticate({
      deviceId: 'dev',
      lastSeenAt: 0,
      absoluteExpiresAt: 10_000,
    });
    await run({ type: 'remote:ping', id: 1 });
    await run({ type: 'remote:ping', id: 2 });
    jest.advanceTimersByTime(999);
    await run({ type: 'remote:ping', id: 3 });
    expect(ws.send).toHaveBeenCalledTimes(1);
    expect(ws.close).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    await run({ type: 'remote:ping', id: 4 });
    expect(ws.send).toHaveBeenCalledTimes(2);
    expect(JSON.parse(ws.send.mock.calls[1][0])).toEqual({
      type: 'remote:pong',
      id: 4,
    });
  });

  it('refuses pong when client is not deliverable or has expired', async () => {
    const { run, ws } = setup();
    jest.setSystemTime(1000);
    await run({ type: 'remote:ping', id: 1 });
    expect(ws.send).not.toHaveBeenCalled();
    expect(ws.close).toHaveBeenCalledWith(4401, 'expired');
  });
});

it('masks credentials in failed Git RPC envelopes', async () => {
  const { gateway, run, ws } = withRedaction(redactGitWriteResult);
  gateway.dispatchRpc.mockResolvedValue({
    type: 'rpc:response',
    success: false,
    error: 'fatal: https://user:push-canary-password@example.test/repo.git',
    data: { stderr: 'push-canary-password' },
  });
  await run(call('git:push'));
  expect(JSON.parse(ws.send.mock.calls[0][0])).toEqual({
    type: 'rpc:response',
    correlationId: id,
    success: false,
    error: 'fatal: https://example.test/repo.git',
  });
});
