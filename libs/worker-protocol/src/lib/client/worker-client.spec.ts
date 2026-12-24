import { WORKER_ERROR_MESSAGES } from '../errors';
import { WORKER_LIMITS, type ClientFrame } from '../frames';
import { IdSchema } from '../chat-profile';
import { ClientInbound } from '../chat-frames';
import {
  PROFILE2_PROTOCOL_RANGE,
  SUPPORTED_PROTOCOL_RANGE,
  createProfileNegotiator,
  negotiateProfile,
} from '../version';
import {
  PONG_TIMEOUT_CLOSE,
  Profile2CallError,
  WorkerClient,
  WorkerClientError,
  type WebSocketCloseEventLike,
  type WebSocketLike,
  type WebSocketMessageEventLike,
  type WorkerClientCallbacks,
  type WorkerClientOptions,
} from './worker-client';

/** In-memory socket: records what the client sends, lets the test play the worker. */
class FakeSocket implements WebSocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((event: WebSocketMessageEventLike) => void) | null = null;
  onclose: ((event: WebSocketCloseEventLike) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onpong?: (() => void) | null = null;
  ping?: () => void;

  readonly sent: string[] = [];
  readonly closeCalls: Array<{ code?: number; reason?: string }> = [];
  pings = 0;

  constructor(withPing: boolean) {
    if (withPing) {
      this.ping = () => {
        this.pings += 1;
      };
    } else {
      delete this.onpong;
    }
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
  }

  // Worker side.
  open(): void {
    this.onopen?.();
  }
  receive(data: unknown): void {
    this.onmessage?.({ data });
  }
  receiveFrame(frame: unknown): void {
    this.receive(JSON.stringify(frame));
  }
  peerClose(code: number, reason: string): void {
    this.onclose?.({ code, reason });
  }
  fail(): void {
    this.onerror?.(new Error('boom'));
  }
  pong(): void {
    this.onpong?.();
  }
  requests(): ClientFrame[] {
    return this.sent.map((text) => JSON.parse(text) as ClientFrame);
  }
  lastRequest(): ClientFrame {
    const all = this.requests();
    return all[all.length - 1];
  }
}

const HELLO_PARAMS = {
  protocol: { min: 1, max: 1 },
  client: { name: 'test-client', version: '1.0.0' },
};

const HELLO_RESULT = {
  protocol: 1,
  worker: { machineId: 'm-1', displayName: 'Box', ptahVersion: '1.2.3' },
};

function result(id: string, value: unknown) {
  return { v: 1, kind: 'res', id, ok: true, result: value };
}

interface Harness {
  client: WorkerClient;
  sockets: FakeSocket[];
  socket: () => FakeSocket;
  callbacks: Required<{
    [K in keyof WorkerClientCallbacks]: jest.Mock;
  }>;
}

function harness(
  options: {
    withPing?: boolean;
    protocolRange?: WorkerClientOptions['protocolRange'];
    negotiate?: WorkerClientOptions['negotiate'];
  } = {},
): Harness {
  const sockets: FakeSocket[] = [];
  const callbacks = {
    onEvent: jest.fn(),
    onControl: jest.fn(),
    onClose: jest.fn(),
    onPush: jest.fn(),
    onHistoryError: jest.fn(),
    onHistoryFailure: jest.fn(),
  };
  const client = new WorkerClient({
    createSocket: () => {
      const socket = new FakeSocket(options.withPing ?? false);
      sockets.push(socket);
      return socket;
    },
    callbacks,
    protocolRange: options.protocolRange,
    negotiate: options.negotiate,
  });
  return {
    client,
    sockets,
    socket: () => sockets[sockets.length - 1],
    callbacks,
  };
}

async function connected(
  options: {
    withPing?: boolean;
    protocolRange?: WorkerClientOptions['protocolRange'];
    negotiate?: WorkerClientOptions['negotiate'];
  } = {},
) {
  const h = harness(options);
  const opening = h.client.connect();
  h.socket().open();
  await opening;
  return h;
}

function expectCode(code: string) {
  return expect.objectContaining({ name: 'WorkerClientError', code });
}

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('WorkerClient connect', () => {
  it('resolves when the socket opens', async () => {
    const h = await connected();
    expect(h.client.state).toBe('open');
    expect(h.sockets).toHaveLength(1);
  });

  it('rejects CONNECTION_CLOSED when the socket closes before opening', async () => {
    const h = harness();
    const opening = h.client.connect();
    h.socket().peerClose(1006, '');
    await expect(opening).rejects.toEqual(expectCode('CONNECTION_CLOSED'));
    expect(h.client.state).toBe('closed');
    expect(h.callbacks.onClose).not.toHaveBeenCalled();
  });

  it('rejects CONNECTION_CLOSED with the cause when the factory throws', async () => {
    const cause = new Error('no transport');
    const client = new WorkerClient({
      createSocket: () => {
        throw cause;
      },
    });
    const error = await client.connect().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkerClientError);
    expect((error as WorkerClientError).code).toBe('CONNECTION_CLOSED');
    expect((error as WorkerClientError).cause).toBe(cause);
  });

  it('rejects CALL_TIMEOUT and closes the socket when it never opens', async () => {
    const h = harness();
    const opening = h.client.connect();
    const assertion = expect(opening).rejects.toEqual(
      expectCode('CALL_TIMEOUT'),
    );
    jest.advanceTimersByTime(WORKER_LIMITS.callTimeoutMs);
    await assertion;
    expect(h.socket().closeCalls).toHaveLength(1);
    // A late open on the abandoned socket changes nothing.
    h.socket().open();
    expect(h.client.state).toBe('closed');
  });

  it('opens a new socket on reconnect and ignores the old one', async () => {
    const h = await connected();
    const first = h.socket();
    first.peerClose(1001, 'going-away');
    const reopening = h.client.connect();
    const second = h.socket();
    expect(second).not.toBe(first);
    second.open();
    await reopening;

    const call = h.client.call('hello', HELLO_PARAMS);
    const id = second.lastRequest().id;
    first.receiveFrame(result(id, { wrong: true }));
    second.receiveFrame(result(id, HELLO_RESULT));
    await expect(call).resolves.toEqual(HELLO_RESULT);
    expect(h.callbacks.onClose).toHaveBeenCalledTimes(1);
  });
});

describe('WorkerClient request/response correlation', () => {
  it('sends a v1 req frame with the validated params', async () => {
    const h = await connected();
    void h.client.call('hello', HELLO_PARAMS);
    const frame = h.socket().lastRequest();
    expect(frame).toEqual({
      v: 1,
      kind: 'req',
      id: expect.any(String),
      method: 'hello',
      params: HELLO_PARAMS,
    });
    expect(frame.id.length).toBeLessThanOrEqual(
      WORKER_LIMITS.maxRequestIdLength,
    );
  });

  it('settles each call with its own answer when answers arrive out of order', async () => {
    const h = await connected();
    const hello = h.client.call('hello', HELLO_PARAMS);
    const stop = h.client.call('session.stop', { sessionId: 's-1' });
    const [helloReq, stopReq] = h.socket().requests();
    expect(helloReq.id).not.toBe(stopReq.id);

    h.socket().receiveFrame(result(stopReq.id, { stopped: true }));
    h.socket().receiveFrame(result(helloReq.id, HELLO_RESULT));

    await expect(stop).resolves.toEqual({ stopped: true });
    await expect(hello).resolves.toEqual(HELLO_RESULT);
    expect(h.client.inFlight).toBe(0);
  });

  it('rejects with the worker code, local fixed copy, ref and allow-listed detail', async () => {
    const h = await connected();
    const call = h.client.call('session.continue', {
      sessionId: 's-1',
      prompt: 'hi',
    });
    h.socket().receiveFrame({
      v: 1,
      kind: 'res',
      id: h.socket().lastRequest().id,
      ok: false,
      error: {
        code: 'SESSION_DRIVEN_ELSEWHERE',
        message: 'raw text from /home/user/secret',
        ref: 'r-42',
        detail: { holder: { label: 'Desktop', pid: 77 }, hostname: 'box' },
      },
    });
    const error = (await call.catch((e: unknown) => e)) as WorkerClientError;
    expect(error).toBeInstanceOf(WorkerClientError);
    expect(error.code).toBe('SESSION_DRIVEN_ELSEWHERE');
    expect(error.message).toBe(WORKER_ERROR_MESSAGES.SESSION_DRIVEN_ELSEWHERE);
    expect(error.ref).toBe('r-42');
    expect(error.detail).toEqual({ holder: { label: 'Desktop' } });
  });

  it('drops ref and detail on PAIRING_REJECTED', async () => {
    const h = await connected();
    const call = h.client.call('pair.exchange', {
      code: 'ABCD-EFGH',
      clientName: 'laptop',
    });
    h.socket().receiveFrame({
      v: 1,
      kind: 'res',
      id: h.socket().lastRequest().id,
      ok: false,
      error: {
        code: 'PAIRING_REJECTED',
        message: 'x',
        ref: 'r-1',
        detail: { sessionId: 's' },
      },
    });
    const error = (await call.catch((e: unknown) => e)) as WorkerClientError;
    expect(error.code).toBe('PAIRING_REJECTED');
    expect(error.ref).toBeUndefined();
    expect(error.detail).toBeUndefined();
  });

  it('rejects INTERNAL when the result does not match the method table', async () => {
    const h = await connected();
    const call = h.client.call('session.stop', { sessionId: 's-1' });
    h.socket().receiveFrame(
      result(h.socket().lastRequest().id, { stopped: 'yes' }),
    );
    await expect(call).rejects.toEqual(expectCode('INTERNAL'));
    expect(h.client.state).toBe('open');
  });

  it('rejects INVALID_PARAMS locally and sends nothing', async () => {
    const h = await connected();
    const call = h.client.call('session.stop', {
      sessionId: 's-1',
      extra: true,
    } as unknown as { sessionId: string });
    await expect(call).rejects.toEqual(expectCode('INVALID_PARAMS'));
    expect(h.socket().sent).toHaveLength(0);
  });

  it('rejects NOT_CONNECTED before connect and after close', async () => {
    const h = harness();
    await expect(h.client.call('hello', HELLO_PARAMS)).rejects.toEqual(
      expectCode('NOT_CONNECTED'),
    );
    const opened = await connected();
    opened.client.close();
    await expect(opened.client.call('hello', HELLO_PARAMS)).rejects.toEqual(
      expectCode('NOT_CONNECTED'),
    );
  });

  it('treats a send that throws as connection loss', async () => {
    const h = await connected();
    const first = h.client.call('hello', HELLO_PARAMS);
    const second = h.client.call('machine.info', {});
    const firstFails = expect(first).rejects.toEqual(
      expectCode('CONNECTION_CLOSED'),
    );
    const secondFails = expect(second).rejects.toEqual(
      expectCode('CONNECTION_CLOSED'),
    );
    const cause = new Error('socket closing');
    h.socket().send = () => {
      throw cause;
    };

    const error = (await h.client
      .call('hello', HELLO_PARAMS)
      .catch((e: unknown) => e)) as WorkerClientError;
    expect(error.code).toBe('CONNECTION_CLOSED');
    expect(error.cause).toBe(cause);
    // The other waiting calls fail at once, not after their 30 s timers.
    await firstFails;
    await secondFails;
    expect(h.client.inFlight).toBe(0);
    expect(h.client.state).toBe('closed');
    expect(jest.getTimerCount()).toBe(0);
    expect(h.socket().closeCalls).toHaveLength(1);
    expect(h.callbacks.onClose).toHaveBeenCalledTimes(1);
    expect(h.callbacks.onClose).toHaveBeenCalledWith({
      code: 1006,
      reason: 'socket-error',
      local: true,
    });
    await expect(h.client.call('hello', HELLO_PARAMS)).rejects.toEqual(
      expectCode('NOT_CONNECTED'),
    );
    // A close event the socket emits later is not reported again.
    h.socket().peerClose(1006, '');
    expect(h.callbacks.onClose).toHaveBeenCalledTimes(1);
  });
});

describe('WorkerClient per-call timeout', () => {
  it('rejects CALL_TIMEOUT after 30 s and ignores the late answer', async () => {
    const h = await connected();
    const call = h.client.call('hello', HELLO_PARAMS);
    const id = h.socket().lastRequest().id;
    const assertion = expect(call).rejects.toEqual(expectCode('CALL_TIMEOUT'));

    jest.advanceTimersByTime(WORKER_LIMITS.callTimeoutMs - 1);
    expect(h.client.inFlight).toBe(1);
    jest.advanceTimersByTime(1);
    await assertion;
    expect(h.client.inFlight).toBe(0);

    h.socket().receiveFrame(result(id, HELLO_RESULT));
    expect(h.client.state).toBe('open');
    expect(h.socket().closeCalls).toHaveLength(0);
  });

  it('clears the timer of a call that was answered', async () => {
    const h = await connected();
    const call = h.client.call('hello', HELLO_PARAMS);
    h.socket().receiveFrame(result(h.socket().lastRequest().id, HELLO_RESULT));
    await call;
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('WorkerClient in-flight cap', () => {
  it('refuses the 65th waiting call and accepts again once one settles', async () => {
    const h = await connected();
    const calls = Array.from(
      { length: WORKER_LIMITS.maxInFlightRequests },
      () => h.client.call('session.stop', { sessionId: 's-1' }),
    );
    expect(h.client.inFlight).toBe(64);

    await expect(
      h.client.call('session.stop', { sessionId: 's-1' }),
    ).rejects.toEqual(expectCode('TOO_MANY_IN_FLIGHT'));
    expect(h.socket().sent).toHaveLength(64);

    h.socket().receiveFrame(
      result(h.socket().requests()[0].id, { stopped: true }),
    );
    await calls[0];
    void h.client.call('session.stop', { sessionId: 's-1' });
    expect(h.socket().sent).toHaveLength(65);
    expect(h.client.inFlight).toBe(64);
  });
});

describe('WorkerClient close and error paths', () => {
  it('fails pending calls and reports a peer close once', async () => {
    const h = await connected();
    const call = h.client.call('hello', HELLO_PARAMS);
    h.socket().peerClose(4409, 'version-mismatch');
    h.socket().peerClose(4409, 'version-mismatch');

    await expect(call).rejects.toEqual(expectCode('CONNECTION_CLOSED'));
    expect(h.callbacks.onClose).toHaveBeenCalledTimes(1);
    expect(h.callbacks.onClose).toHaveBeenCalledWith({
      code: 4409,
      reason: 'version-mismatch',
      local: false,
    });
    expect(h.client.state).toBe('closed');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('closes locally with 1000 and fails pending calls', async () => {
    const h = await connected();
    const call = h.client.call('hello', HELLO_PARAMS);
    h.client.close();

    await expect(call).rejects.toEqual(expectCode('CONNECTION_CLOSED'));
    expect(h.socket().closeCalls).toEqual([
      { code: 1000, reason: 'client-close' },
    ]);
    expect(h.callbacks.onClose).toHaveBeenCalledWith({
      code: 1000,
      reason: 'client-close',
      local: true,
    });
    // The socket's own close event that follows is not reported again.
    h.socket().peerClose(1000, 'client-close');
    expect(h.callbacks.onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    [4409, 'version-mismatch'],
    [4410, 'revoked'],
    [1000, 'normal-closure'],
    [1001, 'going-away'],
    [1011, 'internal-error'],
    [3999, 'connection-closed'],
  ])(
    'reports close %d with the fixed reason %s, never the peer text',
    async (code, reason) => {
      const h = await connected();
      h.socket().peerClose(code, '/home/user/.ssh/id_ed25519 token=abc');
      expect(h.callbacks.onClose).toHaveBeenCalledWith({
        code,
        reason,
        local: false,
      });
    },
  );

  it('treats a socket error as the end of the connection', async () => {
    const h = await connected();
    const call = h.client.call('hello', HELLO_PARAMS);
    h.socket().fail();

    await expect(call).rejects.toEqual(expectCode('CONNECTION_CLOSED'));
    expect(h.socket().closeCalls).toHaveLength(1);
    expect(h.callbacks.onClose).toHaveBeenCalledWith({
      code: 1006,
      reason: 'socket-error',
      local: true,
    });
  });
});

describe('WorkerClient transport close that throws', () => {
  function throwingClose(socket: FakeSocket): void {
    socket.close = (code?: number, reason?: string) => {
      socket.closeCalls.push({ code, reason });
      throw new Error('close failed');
    };
  }

  it('still fails pending calls and reports once on a socket error', async () => {
    const h = await connected();
    throwingClose(h.socket());
    const call = h.client.call('hello', HELLO_PARAMS);
    expect(() => h.socket().fail()).not.toThrow();

    await expect(call).rejects.toEqual(expectCode('CONNECTION_CLOSED'));
    expect(h.socket().closeCalls).toHaveLength(1);
    expect(h.callbacks.onClose).toHaveBeenCalledTimes(1);
    expect(h.client.state).toBe('closed');
  });

  it('still rejects connect with CALL_TIMEOUT when the socket never opens', async () => {
    const h = harness();
    const opening = h.client.connect();
    throwingClose(h.socket());
    const assertion = expect(opening).rejects.toEqual(
      expectCode('CALL_TIMEOUT'),
    );
    expect(() =>
      jest.advanceTimersByTime(WORKER_LIMITS.callTimeoutMs),
    ).not.toThrow();
    await assertion;
    expect(h.socket().closeCalls).toHaveLength(1);
    expect(h.client.state).toBe('closed');
  });

  it('still closes locally and on a protocol error', async () => {
    const local = await connected();
    throwingClose(local.socket());
    expect(() => local.client.close()).not.toThrow();
    expect(local.callbacks.onClose).toHaveBeenCalledTimes(1);

    const broken = await connected();
    throwingClose(broken.socket());
    expect(() => broken.socket().receive('{nope')).not.toThrow();
    expect(broken.callbacks.onClose).toHaveBeenCalledWith({
      code: 4400,
      reason: 'protocol-error',
      local: true,
    });
  });
});

describe('WorkerClient malformed inbound frames', () => {
  const malformed: Array<[string, unknown]> = [
    ['not JSON', '{not json'],
    ['a binary message', new Uint8Array([1, 2, 3])],
    ['a JSON value of the wrong shape', JSON.stringify({ v: 1, kind: 'nope' })],
    ['a wrong envelope version', JSON.stringify({ ...result('1', {}), v: 2 })],
    [
      'an evt of a type outside SESSION_EVENT_TYPES',
      JSON.stringify({
        v: 1,
        kind: 'evt',
        sessionId: 's-1',
        epoch: 'e-1',
        seq: 1,
        type: 'chat:unknown',
        ts: 1,
        payload: {},
      }),
    ],
    [
      'a ctl frame with an invalid payload',
      JSON.stringify({ v: 1, kind: 'ctl', type: 'goodbye', payload: {} }),
    ],
    ['an oversized message', 'x'.repeat(WORKER_LIMITS.maxPayloadBytes + 1)],
    [
      'a message over 1 MiB in UTF-8 bytes but not in UTF-16 units',
      JSON.stringify({
        v: 1,
        kind: 'evt',
        sessionId: 's-1',
        epoch: 'e-1',
        seq: 1,
        type: 'chat:chunk',
        ts: 1,
        payload: { text: 'é'.repeat(WORKER_LIMITS.maxPayloadBytes / 2) },
      }),
    ],
  ];

  it.each(malformed)(
    'closes 4400 protocol-error on %s',
    async (_label, data) => {
      const h = await connected();
      const call = h.client.call('hello', HELLO_PARAMS);
      h.socket().receive(data);

      await expect(call).rejects.toEqual(expectCode('CONNECTION_CLOSED'));
      expect(h.socket().closeCalls).toEqual([
        { code: 4400, reason: 'protocol-error' },
      ]);
      expect(h.callbacks.onClose).toHaveBeenCalledWith({
        code: 4400,
        reason: 'protocol-error',
        local: true,
      });
      expect(h.callbacks.onEvent).not.toHaveBeenCalled();
    },
  );
});

describe('WorkerClient callbacks', () => {
  it('hands evt frames to onEvent and ctl frames to onControl', async () => {
    const h = await connected();
    const evt = {
      v: 1,
      kind: 'evt',
      sessionId: 's-1',
      epoch: 'e-1',
      seq: 3,
      type: 'chat:chunk',
      ts: 10,
      payload: { text: 'hi' },
    };
    const ctl = {
      v: 1,
      kind: 'ctl',
      type: 'resync-required',
      payload: { sessionId: 's-1' },
    };
    h.socket().receiveFrame(evt);
    h.socket().receiveFrame(ctl);
    expect(h.callbacks.onEvent).toHaveBeenCalledWith(evt);
    expect(h.callbacks.onControl).toHaveBeenCalledWith(ctl);
  });
});

describe('WorkerClient liveness', () => {
  it('pings every 20 s while pongs come back', async () => {
    const h = await connected({ withPing: true });
    jest.advanceTimersByTime(WORKER_LIMITS.pingIntervalMs - 1);
    expect(h.socket().pings).toBe(0);
    jest.advanceTimersByTime(1);
    expect(h.socket().pings).toBe(1);

    h.socket().pong();
    jest.advanceTimersByTime(WORKER_LIMITS.pingIntervalMs);
    expect(h.socket().pings).toBe(2);
    h.socket().pong();
    expect(h.client.state).toBe('open');
    expect(jest.getTimerCount()).toBe(1);
  });

  it('drops the connection when no pong arrives within 10 s', async () => {
    const h = await connected({ withPing: true });
    jest.advanceTimersByTime(WORKER_LIMITS.pingIntervalMs);
    expect(h.socket().pings).toBe(1);
    // A call made after the ping is still waiting when the pong deadline hits.
    const call = h.client.call('hello', HELLO_PARAMS);
    const assertion = expect(call).rejects.toEqual(
      expectCode('CONNECTION_CLOSED'),
    );
    jest.advanceTimersByTime(WORKER_LIMITS.pongTimeoutMs);

    await assertion;
    expect(h.client.state).toBe('closed');
    expect(h.socket().closeCalls).toHaveLength(1);
    expect(h.callbacks.onClose).toHaveBeenCalledWith(PONG_TIMEOUT_CLOSE);
  });

  it('treats a ping that throws as connection loss inside the timer', async () => {
    const h = await connected({ withPing: true });
    h.socket().ping = () => {
      throw new Error('transport gone');
    };
    const call = h.client.call('hello', HELLO_PARAMS);
    const assertion = expect(call).rejects.toEqual(
      expectCode('CONNECTION_CLOSED'),
    );

    expect(() =>
      jest.advanceTimersByTime(WORKER_LIMITS.pingIntervalMs),
    ).not.toThrow();
    await assertion;
    expect(h.client.state).toBe('closed');
    expect(jest.getTimerCount()).toBe(0);
    expect(h.socket().closeCalls).toHaveLength(1);
    expect(h.callbacks.onClose).toHaveBeenCalledTimes(1);
    expect(h.callbacks.onClose).toHaveBeenCalledWith({
      code: 1006,
      reason: 'socket-error',
      local: true,
    });
  });

  it('drops the connection on a pong timeout when close throws', async () => {
    const h = await connected({ withPing: true });
    h.socket().close = () => {
      throw new Error('close failed');
    };
    jest.advanceTimersByTime(WORKER_LIMITS.pingIntervalMs);
    expect(() =>
      jest.advanceTimersByTime(WORKER_LIMITS.pongTimeoutMs),
    ).not.toThrow();
    expect(h.client.state).toBe('closed');
    expect(h.callbacks.onClose).toHaveBeenCalledWith(PONG_TIMEOUT_CLOSE);
  });

  it('ignores an unsolicited pong', async () => {
    const h = await connected({ withPing: true });
    h.socket().pong();
    jest.advanceTimersByTime(WORKER_LIMITS.pingIntervalMs);
    expect(h.socket().pings).toBe(1);
  });

  it('runs no liveness timer on a socket without ping', async () => {
    const h = await connected({ withPing: false });
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(WORKER_LIMITS.pingIntervalMs * 3);
    expect(h.client.state).toBe('open');
  });
});

describe('WorkerClient opt-in profile negotiation and controller.bind', () => {
  const CTRL_ID = IdSchema.parse('ctrl-1');

  async function authClient(h: Harness, workspaceIds: string[] = ['ws-1']) {
    const call = h.client.call('auth', { token: 'tok-1' });
    h.socket().receiveFrame(
      result(h.socket().lastRequest().id, {
        role: 'client',
        tokenId: 'token-1',
        grant: { machineId: 'm-1', workspaceIds },
      }),
    );
    await call;
  }

  it('keeps default protocol range 1..1 and selects highest intersection when opted in', () => {
    expect(SUPPORTED_PROTOCOL_RANGE).toEqual({ min: 1, max: 1 });
    expect(PROFILE2_PROTOCOL_RANGE).toEqual({ min: 1, max: 2 });

    expect(negotiateProfile({ min: 1, max: 2 })).toBe(1);
    expect(negotiateProfile({ min: 2, max: 2 })).toBeNull();
    expect(negotiateProfile({ min: 1, max: 2 }, PROFILE2_PROTOCOL_RANGE)).toBe(
      2,
    );
    expect(negotiateProfile({ min: 1, max: 1 }, PROFILE2_PROTOCOL_RANGE)).toBe(
      1,
    );
    expect(negotiateProfile({ min: 2, max: 5 }, PROFILE2_PROTOCOL_RANGE)).toBe(
      2,
    );
    expect(
      negotiateProfile({ min: 3, max: 4 }, PROFILE2_PROTOCOL_RANGE),
    ).toBeNull();
    expect(
      negotiateProfile({ min: 2, max: 1 }, PROFILE2_PROTOCOL_RANGE),
    ).toBeNull();
    expect(
      negotiateProfile({ min: 0, max: 2 }, PROFILE2_PROTOCOL_RANGE),
    ).toBeNull();
    expect(
      negotiateProfile({ min: 1.5, max: 2 }, PROFILE2_PROTOCOL_RANGE),
    ).toBeNull();
    expect(
      negotiateProfile({ min: Number.NaN, max: 2 }, PROFILE2_PROTOCOL_RANGE),
    ).toBeNull();
    expect(negotiateProfile({ min: 1, max: 2 }, { min: 1, max: 3 })).toBeNull();

    const optIn = createProfileNegotiator(PROFILE2_PROTOCOL_RANGE);
    expect(optIn({ min: 1, max: 2 })).toBe(2);
    expect(optIn({ min: 1, max: 1 })).toBe(1);
  });

  it('refuses profile 2 on a default 1..1 client and never sends controller.bind to v1', async () => {
    const h = await connected();
    await expect(
      h.client.call('hello', {
        protocol: { min: 2, max: 2 },
        client: { name: 'desktop', version: '2.1.5' },
      }),
    ).rejects.toEqual(expectCode('VERSION_MISMATCH'));
    expect(h.socket().sent).toHaveLength(0);

    // Even if hello offers 1..2 on a default 1..1 client, a worker reply of 2 is rejected.
    const badUpgrade = h.client.call('hello', {
      protocol: PROFILE2_PROTOCOL_RANGE,
      client: { name: 'desktop', version: '2.1.5' },
    });
    h.socket().receiveFrame(
      result(h.socket().lastRequest().id, { ...HELLO_RESULT, protocol: 2 }),
    );
    await expect(badUpgrade).rejects.toEqual(expectCode('VERSION_MISMATCH'));
    expect(h.client.profile).toBe(1);

    // On an authenticated v1 socket, controller.bind is rejected locally and never sent.
    await authClient(h);
    const sentBefore = h.socket().sent.length;
    await expect(
      h.client.callV2('controller.bind', { controllerId: CTRL_ID }),
    ).rejects.toMatchObject({
      name: 'Profile2CallError',
      code: 'UNSUPPORTED',
    });
    expect(h.socket().sent).toHaveLength(sentBefore);
  });

  it('allows controller.bind after v2 auth before work.watch and routes Push2 frames', async () => {
    const h = await connected({ protocolRange: PROFILE2_PROTOCOL_RANGE });
    expect(h.client.inboundScope).toEqual({
      generation: 1,
      authenticated: false,
      profile: 1,
    });

    const hello = h.client.call('hello', {
      protocol: PROFILE2_PROTOCOL_RANGE,
      client: { name: 'desktop', version: '2.1.5' },
    });
    h.socket().receiveFrame(
      result(h.socket().lastRequest().id, { ...HELLO_RESULT, protocol: 2 }),
    );
    await hello;
    expect(h.client.inboundScope).toEqual({
      generation: 1,
      authenticated: false,
      profile: 2,
    });

    // Before auth: controller.bind is refused locally and sends nothing.
    const beforeAuthSent = h.socket().sent.length;
    await expect(
      h.client.callV2('controller.bind', { controllerId: CTRL_ID }),
    ).rejects.toMatchObject({
      name: 'Profile2CallError',
      code: 'NOT_PERMITTED',
    });
    expect(h.socket().sent).toHaveLength(beforeAuthSent);

    await authClient(h);
    expect(h.client.inboundScope).toEqual({
      generation: 1,
      authenticated: true,
      profile: 2,
    });

    // Before controller.bind: work.watch is refused locally and sends nothing.
    const beforeWatchSent = h.socket().sent.length;
    await expect(
      h.client.callV2('work.watch', { epoch: 'e-1', revision: 0 }),
    ).rejects.toMatchObject({
      name: 'Profile2CallError',
      code: 'NOT_PERMITTED',
    });
    expect(h.socket().sent).toHaveLength(beforeWatchSent);

    // controller.bind succeeds and unlocks work.watch.
    const bind = h.client.callV2('controller.bind', { controllerId: CTRL_ID });
    h.socket().receiveFrame({
      v: 1,
      kind: 'res',
      id: h.socket().lastRequest().id,
      ok: true,
      result: { bound: true },
      meta: { now: 100 },
    });
    await expect(bind).resolves.toEqual({ bound: true });
    expect(h.client.controllerBound).toBe(true);

    const watch = h.client.callV2('work.watch', { epoch: 'e-1', revision: 0 });
    h.socket().receiveFrame({
      v: 1,
      kind: 'res',
      id: h.socket().lastRequest().id,
      ok: true,
      result: { epoch: 'e-1', revision: 1, items: [], next: null },
      meta: { now: 101 },
    });
    await expect(watch).resolves.toEqual({
      epoch: 'e-1',
      revision: 1,
      items: [],
      next: null,
    });

    // Profile 2 Push2 control frame routes to onPush, while inline worker:baseline closes 4400.
    const push = {
      v: 1,
      kind: 'ctl',
      type: 'capacity.changed',
      payload: { limit: 4, used: 1, revision: 1 },
    };
    h.socket().receiveFrame(push);
    expect(h.callbacks.onPush).toHaveBeenCalledWith(push);

    h.socket().receiveFrame({
      v: 1,
      kind: 'evt',
      sessionId: 's-1',
      epoch: 'e-1',
      seq: 1,
      type: 'worker:baseline',
      ts: 1,
      payload: { events: [], historyMark: { count: 0, lastEventId: null } },
    });
    expect(h.client.state).toBe('closed');
    expect(h.socket().closeCalls).toEqual([
      { code: 4400, reason: 'protocol-error' },
    ]);
    expect(h.client.inboundScope).toEqual({
      generation: 1,
      authenticated: false,
      profile: 1,
    });
  });

  it('falls back to v1 when an opted-in client meets a v1 worker and never sends controller.bind', async () => {
    const h = await connected({ protocolRange: PROFILE2_PROTOCOL_RANGE });
    const hello = h.client.call('hello', {
      protocol: PROFILE2_PROTOCOL_RANGE,
      client: { name: 'desktop', version: '2.1.5' },
    });
    h.socket().receiveFrame(result(h.socket().lastRequest().id, HELLO_RESULT));
    await hello;
    expect(h.client.profile).toBe(1);

    await authClient(h);
    const sentBefore = h.socket().sent.length;
    await expect(
      h.client.callV2('controller.bind', { controllerId: CTRL_ID }),
    ).rejects.toBeInstanceOf(Profile2CallError);
    expect(h.socket().sent).toHaveLength(sentBefore);
  });
});

describe('WorkerClient authenticated v1 history opt-in (8 MiB boundary)', () => {
  function makeSizedBaseline(sessionId: string, targetBytes: number): string {
    const base = {
      v: 1,
      kind: 'evt',
      sessionId,
      epoch: 'e-1',
      seq: 1,
      type: 'worker:baseline',
      ts: 1,
      payload: {
        events: [
          {
            id: 'h-1',
            eventType: 'text_delta',
            timestamp: 1,
            sessionId,
            messageId: 'm-1',
            delta: '',
            blockIndex: 0,
          },
        ],
        historyMark: { count: 1, lastEventId: 'h-1' },
      },
    };
    const overhead = Buffer.byteLength(JSON.stringify(base));
    base.payload.events[0].delta = 'a'.repeat(targetBytes - overhead);
    const encoded = JSON.stringify(base);
    expect(Buffer.byteLength(encoded)).toBe(targetBytes);
    return encoded;
  }

  function makeSizedSnapshotRes(id: string, targetBytes: number): string {
    const base = {
      v: 1,
      kind: 'res',
      id,
      ok: true,
      result: {
        mode: 'snapshot',
        events: [
          {
            id: 'h-1',
            eventType: 'text_delta',
            timestamp: 1,
            sessionId: 's-1',
            messageId: 'm-1',
            delta: '',
            blockIndex: 0,
          },
        ],
        live: false,
      },
    };
    const overhead = Buffer.byteLength(JSON.stringify(base));
    base.result.events[0].delta = 'b'.repeat(targetBytes - overhead);
    const encoded = JSON.stringify(base);
    expect(Buffer.byteLength(encoded)).toBe(targetBytes);
    return encoded;
  }

  async function authenticatedV1(enableLarge: boolean) {
    const h = await connected();
    // Opt-in cannot be enabled before auth.
    expect(h.client.enableAuthenticatedV1History()).toBe(false);
    const auth = h.client.call('auth', { token: 'tok-1' });
    h.socket().receiveFrame(
      result(h.socket().lastRequest().id, {
        role: 'client',
        tokenId: 't-1',
        grant: { machineId: 'm-1', workspaceIds: ['ws-1'] },
      }),
    );
    await auth;
    if (enableLarge) {
      expect(h.client.enableAuthenticatedV1History(999)).toBe(false);
      expect(h.client.enableAuthenticatedV1History()).toBe(true);
    }
    return h;
  }

  async function attachV1Log(h: Harness, sessionId: string) {
    const attach = h.client.call('session.attach', { sessionId });
    h.socket().receiveFrame(
      result(h.socket().lastRequest().id, {
        mode: 'log',
        epoch: 'e-1',
        fromSeq: 0,
        headSeq: 1,
      }),
    );
    await attach;
  }

  it('stays off by default and rejects 1 MiB + 1 byte before parsing', async () => {
    const h = await authenticatedV1(false);
    await attachV1Log(h, 's-1');
    const frame = makeSizedBaseline('s-1', ClientInbound.normalBytes + 1);
    const parseSpy = jest.spyOn(JSON, 'parse');
    try {
      h.socket().receive(frame);
      expect(parseSpy).not.toHaveBeenCalled();
    } finally {
      parseSpy.mockRestore();
    }
    expect(h.client.state).toBe('closed');
    expect(h.socket().closeCalls).toEqual([
      { code: 4400, reason: 'protocol-error' },
    ]);
  });

  it('accepts an in-flight large baseline until the v1 detach reply', async () => {
    const h = await authenticatedV1(true);
    await attachV1Log(h, 's-1');
    const detach = h.client
      .call('session.detach', { sessionId: 's-1' })
      .catch((error: unknown) => error);
    const requestId = h.socket().lastRequest().id;
    h.socket().receive(makeSizedBaseline('s-1', ClientInbound.normalBytes + 1));
    expect(h.client.state).toBe('open');
    expect(h.callbacks.onEvent).toHaveBeenCalledTimes(1);
    h.socket().receiveFrame(result(requestId, {}));
    await expect(detach).resolves.toEqual({});
    h.socket().receive(makeSizedBaseline('s-1', ClientInbound.normalBytes + 1));
    expect(h.client.state).toBe('closed');
  });

  it('accepts exact 8 MiB baseline for attached session and exact 8 MiB snapshot for pending attach', async () => {
    const h = await authenticatedV1(true);
    await attachV1Log(h, 's-1');

    // Exact 1 MiB + 1 and exact 8 MiB baselines for attached session succeed.
    h.socket().receive(makeSizedBaseline('s-1', ClientInbound.normalBytes + 1));
    h.socket().receive(
      makeSizedBaseline('s-1', ClientInbound.authenticatedV1HistoryBytes),
    );
    expect(h.callbacks.onEvent).toHaveBeenCalledTimes(2);
    expect(h.client.state).toBe('open');

    // Exact 8 MiB snapshot response for a pending session.attach succeeds.
    const snapCall = h.client.call('session.attach', { sessionId: 's-2' });
    const snapId = h.socket().lastRequest().id;
    h.socket().receive(
      makeSizedSnapshotRes(snapId, ClientInbound.authenticatedV1HistoryBytes),
    );
    const res = await snapCall;
    expect(res.mode).toBe('snapshot');
    expect(h.client.state).toBe('open');
  });

  it('rejects 8 MiB + 1 byte before JSON.parse including multi-byte UTF-8', async () => {
    const h = await authenticatedV1(true);
    await attachV1Log(h, 's-1');
    const oversized = makeSizedBaseline(
      's-1',
      ClientInbound.authenticatedV1HistoryBytes + 1,
    );
    const parseSpy = jest.spyOn(JSON, 'parse');
    try {
      h.socket().receive(oversized);
      expect(parseSpy).not.toHaveBeenCalled();
    } finally {
      parseSpy.mockRestore();
    }
    expect(h.client.state).toBe('closed');

    // Multi-byte UTF-8: fewer than 8 MiB UTF-16 code units, but > 8 MiB UTF-8 bytes.
    const h2 = await authenticatedV1(true);
    await attachV1Log(h2, 's-1');
    const utf8Oversized = JSON.stringify({
      v: 1,
      kind: 'evt',
      sessionId: 's-1',
      epoch: 'e-1',
      seq: 1,
      type: 'worker:baseline',
      ts: 1,
      payload: {
        events: [
          {
            id: 'h-1',
            eventType: 'text_delta',
            timestamp: 1,
            sessionId: 's-1',
            messageId: 'm-1',
            delta: 'é'.repeat(ClientInbound.authenticatedV1HistoryBytes / 2),
            blockIndex: 0,
          },
        ],
        historyMark: { count: 1, lastEventId: 'h-1' },
      },
    });
    expect(utf8Oversized.length).toBeLessThan(
      ClientInbound.authenticatedV1HistoryBytes,
    );
    expect(Buffer.byteLength(utf8Oversized)).toBeGreaterThan(
      ClientInbound.authenticatedV1HistoryBytes,
    );
    const parseSpy2 = jest.spyOn(JSON, 'parse');
    try {
      h2.socket().receive(utf8Oversized);
      expect(parseSpy2).not.toHaveBeenCalled();
    } finally {
      parseSpy2.mockRestore();
    }
    expect(h2.client.state).toBe('closed');
  });

  it('refuses >1 MiB frames that are not an attached baseline or pending attach snapshot', async () => {
    // 1. Baseline for an unattached session.
    const h1 = await authenticatedV1(true);
    h1.socket().receive(
      makeSizedBaseline('unattached', ClientInbound.normalBytes + 1),
    );
    expect(h1.client.state).toBe('closed');

    // 2. Baseline after session.detach.
    const h2 = await authenticatedV1(true);
    await attachV1Log(h2, 's-1');
    const detach = h2.client.call('session.detach', { sessionId: 's-1' });
    h2.socket().receiveFrame(result(h2.socket().lastRequest().id, {}));
    await detach;
    h2.socket().receive(
      makeSizedBaseline('s-1', ClientInbound.normalBytes + 1),
    );
    expect(h2.client.state).toBe('closed');

    // 3. Non-baseline evt > 1 MiB for an attached session.
    const h3 = await authenticatedV1(true);
    await attachV1Log(h3, 's-1');
    h3.socket().receiveFrame({
      v: 1,
      kind: 'evt',
      sessionId: 's-1',
      epoch: 'e-1',
      seq: 2,
      type: 'chat:chunk',
      ts: 2,
      payload: { text: 'x'.repeat(ClientInbound.normalBytes) },
    });
    expect(h3.client.state).toBe('closed');

    // 4. >1 MiB res for a non-attach method.
    const h4 = await authenticatedV1(true);
    const listCall = h4.client.call('workspaces.list', {});
    const listId = h4.socket().lastRequest().id;
    h4.socket().receive(
      makeSizedSnapshotRes(listId, ClientInbound.normalBytes + 1),
    );
    await expect(listCall).rejects.toEqual(expectCode('CONNECTION_CLOSED'));
    expect(h4.client.state).toBe('closed');

    // 5. >1 MiB res for a timed-out attach ID.
    const h5 = await authenticatedV1(true);
    const timedOut = h5.client.call('session.attach', { sessionId: 's-1' });
    const timedOutId = h5.socket().lastRequest().id;
    const assertion = expect(timedOut).rejects.toEqual(
      expectCode('CALL_TIMEOUT'),
    );
    jest.advanceTimersByTime(WORKER_LIMITS.callTimeoutMs);
    await assertion;
    h5.socket().receive(
      makeSizedSnapshotRes(timedOutId, ClientInbound.normalBytes + 1),
    );
    expect(h5.client.state).toBe('closed');
  });

  it('clears the v1 history opt-in on close and refuses enabling on profile 2', async () => {
    const h = await authenticatedV1(true);
    expect(h.client.authenticatedV1HistoryEnabled).toBe(true);
    h.client.close();
    expect(h.client.authenticatedV1HistoryEnabled).toBe(false);

    // Reconnect: opt-in remains off until explicitly enabled after re-auth.
    const reopen = h.client.connect();
    h.socket().open();
    await reopen;
    expect(h.client.authenticatedV1HistoryEnabled).toBe(false);
    expect(h.client.enableAuthenticatedV1History()).toBe(false);

    // Profile 2 never permits enabling the v1 large history opt-in.
    const v2 = await connected({ protocolRange: PROFILE2_PROTOCOL_RANGE });
    const hello = v2.client.call('hello', {
      protocol: PROFILE2_PROTOCOL_RANGE,
      client: { name: 'desktop', version: '2.1.5' },
    });
    v2.socket().receiveFrame(
      result(v2.socket().lastRequest().id, { ...HELLO_RESULT, protocol: 2 }),
    );
    await hello;
    const auth = v2.client.call('auth', { token: 'tok-1' });
    v2.socket().receiveFrame(
      result(v2.socket().lastRequest().id, {
        role: 'client',
        tokenId: 't-1',
        grant: { machineId: 'm-1', workspaceIds: ['ws-1'] },
      }),
    );
    await auth;
    expect(v2.client.enableAuthenticatedV1History()).toBe(false);
  });
});
