import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { PairingCodeManager } from '../pairing/pairing-code-manager';
import { AdmissionControl } from '../service/admission-control';
import { AdmissionClosedError } from '../store/device-store';
import { AllowedAuthorities } from './origin-policy';
import { pairingEndpoint } from './pairing-endpoint';
function deferred() {
  let resolve!: () => void, reject!: () => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function setup() {
  const clock = { now: Date.now };
  const allowed = new AllowedAuthorities(7777, clock);
  const manager = new PairingCodeManager(clock);
  const { code } = manager.create(60, { kind: 'loopback' });
  const attempt = jest.spyOn(manager, 'attempt');
  const store = {
    path: 'device-file',
    epoch: 0,
    createDevice: jest.fn().mockResolvedValue({
      token: 'secret',
      record: {
        deviceId: 'device',
        absoluteExpiresAt: 123,
        label: 'my phone',
      },
    }),
    revokeDevice: jest.fn().mockResolvedValue(undefined),
  };
  const bumpEpoch = jest.fn().mockImplementation(async () => {
    store.epoch++;
  });
  const admission = new AdmissionControl({
    allowlist: allowed,
    bumpEpoch,
    cancelCode: jest.fn(),
    closeAll: jest.fn(),
    stopAccepting: jest.fn(),
    fallback: jest.fn().mockResolvedValue(undefined),
  });
  const deps = {
    clock,
    allowed,
    admission,
    manager,
    store,
    listenerInstanceId: 'one',
    isAccepting: jest.fn(() => true),
    onPaired: jest.fn(),
    onSaveFailed: jest.fn(),
    onExchangeRejected: jest.fn(),
  };
  function request(headers: Record<string, string> = {}) {
    const input = Object.assign(new PassThrough(), {
      headers: {
        host: 'localhost:7777',
        'content-type': 'application/json',
        ...headers,
      },
    });
    const res = { writeHead: jest.fn(), end: jest.fn() };
    const matched = allowed.matchHost(input.headers.host);
    if (!matched) throw Error();
    const done = pairingEndpoint(
      input as unknown as IncomingMessage,
      res as unknown as ServerResponse,
      matched,
      deps,
    );
    return { input, res, done, status: () => res.writeHead.mock.calls[0][0] };
  }
  return {
    ...deps,
    bumpEpoch,
    attempt,
    request,
    body: JSON.stringify({ code, label: 'my phone' }),
  };
}
it('rejects bad media types and content lengths without attempting a code', async () => {
  const { request, attempt } = setup();
  const media = request({ 'content-type': 'text/plain' }),
    large = request({ 'content-length': '4097' });
  await Promise.all([media.done, large.done]);
  expect(media.status()).toBe(415);
  expect(large.status()).toBe(413);
  const streamed = request();
  streamed.input.write(Buffer.alloc(4096));
  streamed.input.write('x');
  await streamed.done;
  expect(streamed.status()).toBe(413);
  expect(attempt).not.toHaveBeenCalled();
});
it('counts malformed bodies and wrong codes uniformly and pauses', async () => {
  const { request, attempt } = setup();
  for (let i = 0; i < 11; i++) {
    const req = request();
    req.input.end(i % 2 ? '{"code":"wrong"}' : '{');
    await req.done;
    expect(req.status()).toBe(i >= 9 ? 429 : 400);
    expect(req.res.end).toHaveBeenCalledWith(
      JSON.stringify({ reason: i >= 9 ? 'paused' : 'rejected' }),
    );
  }
  expect(attempt).toHaveBeenCalledTimes(10);
});
it('rejects a sign-out after compare without reporting a save failure', async () => {
  const deps = setup();
  deps.store.createDevice.mockImplementationOnce(async () => {
    await deps.admission.revoke('manual');
    throw new AdmissionClosedError();
  });
  const req = deps.request();
  req.input.end(deps.body);
  await req.done;
  expect(req.status()).toBe(400);
  expect(req.res.end).toHaveBeenCalledWith(
    JSON.stringify({ reason: 'rejected' }),
  );
  expect(deps.manager.active).toBeNull();
  expect(deps.onExchangeRejected).toHaveBeenCalledTimes(1);
  expect(deps.onSaveFailed).not.toHaveBeenCalled();
  expect(deps.onPaired).not.toHaveBeenCalled();
});
it('reports a failed save without returning a token or reviving the code', async () => {
  const deps = setup();
  deps.store.createDevice.mockRejectedValue(Error());
  const req = deps.request();
  req.input.end(deps.body);
  await req.done;
  expect(req.status()).toBe(503);
  expect(deps.manager.active).toBeNull();
  expect(deps.onSaveFailed).toHaveBeenCalledWith('device-file');
  expect(deps.onPaired).not.toHaveBeenCalled();
});
it.each(['generation', 'closing', 'replacement'])(
  'revokes a save superseded by %s',
  async (change) => {
    const deps = setup();
    const started = deferred(),
      saved = deferred();
    deps.store.createDevice.mockImplementation(async () => {
      started.resolve();
      await saved.promise;
      return { token: 'secret', record: { deviceId: 'device' } };
    });
    const req = deps.request();
    req.input.end(deps.body);
    await started.promise;
    if (change === 'generation') await deps.admission.revoke('manual');
    if (change === 'closing') deps.isAccepting.mockReturnValue(false);
    if (change === 'replacement') deps.manager.cancel('user');
    saved.resolve();
    await req.done;
    expect(req.status()).toBe(400);
    expect(deps.store.revokeDevice).toHaveBeenCalledWith('device');
    expect(deps.onPaired).not.toHaveBeenCalled();
  },
);
it.each([true, false])(
  'waits for overlapping sign-outs during body read, last save = %s',
  async (success) => {
    const deps = setup();
    const first = deferred(),
      second = deferred();
    deps.bumpEpoch
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const req = deps.request();
    req.input.write(deps.body.slice(0, 2));
    const a = deps.admission.revoke('manual'),
      b = deps.admission.revoke('manual');
    req.input.end(deps.body.slice(2));
    first.resolve();
    await a;
    await new Promise((resolve) => setImmediate(resolve));
    expect(deps.attempt).not.toHaveBeenCalled();
    deps.store.epoch = 2;
    if (success) second.resolve();
    else second.reject();
    await b;
    await req.done;
    if (!success) {
      expect(req.status()).toBe(503);
      expect(deps.manager.active).not.toBeNull();
      expect(deps.attempt).not.toHaveBeenCalled();
      return;
    }
    expect(req.status()).toBe(200);
    expect(req.res.writeHead.mock.calls[0][1]['Cache-Control']).toBe(
      'no-store',
    );
    expect(deps.store.createDevice).toHaveBeenCalledWith({
      epochAtCompare: 2,
      label: 'my phone',
      originKind: 'loopback',
      listenerInstanceId: 'one',
    });
    expect(deps.onPaired).toHaveBeenCalledWith('my phone');
  },
);
