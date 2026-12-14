import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { PairingCodeManager } from '../pairing/pairing-code-manager';
import { AdmissionControl } from '../service/admission-control';
import { AdmissionClosedError, DeviceLimitError } from '../store/device-store';
import { PAIRING } from '../remote-access.constants';
import { AllowedAuthorities } from './origin-policy';
import { pairingEndpoint } from './pairing-endpoint';
import { RefusalLog, REFUSAL_WINDOW_MS } from './refusal-log';
function deferred() {
  let resolve!: () => void, reject!: () => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function setup() {
  // A movable clock: RefusalLog throttles each refusal stage to one host-log
  // event a minute, so a test that expects two events of the SAME stage has to
  // leave that stage's window first.
  let nowMs = Date.now();
  const clock = { now: () => nowMs };
  const advance = (ms: number) => {
    nowMs += ms;
  };
  const allowed = new AllowedAuthorities(7777, clock);
  const manager = new PairingCodeManager(clock);
  // The longest allowed lifetime, so a test that steps the clock past a refusal
  // window keeps the same live code the real flow has.
  const { code } = manager.create(PAIRING.codeTtlMaxSec, { kind: 'loopback' });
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
  // A real RefusalLog on a mock sink, so every stage assertion below proves the
  // emitted host-log event, not just a call into a double.
  const log = { event: jest.fn() };
  const deps = {
    clock,
    allowed,
    admission,
    manager,
    store,
    // Widened to the dependency the endpoint declares, so a test can replace it
    // with a sink of its own without claiming to be the whole class.
    refusals: new RefusalLog(clock, log) as Pick<RefusalLog, 'record'>,
    listenerInstanceId: 'one',
    isAccepting: jest.fn(() => true),
    onPaired: jest.fn(),
    onSaveFailed: jest.fn(),
    onExchangeRejected: jest.fn(),
    onPairingChanged: jest.fn(),
  };
  function request(headers: Record<string, string> = {}) {
    const input = Object.assign(new PassThrough(), {
      headers: {
        host: 'localhost:7777',
        'content-type': 'application/json',
        ...headers,
      },
    });
    const res = { writeHead: jest.fn(), end: jest.fn(), destroyed: false };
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
    // The endpoint holds this exact object, so a test that REPLACES a top-level
    // dependency has to write through it, not through the spread copy above.
    deps,
    log,
    advance,
    bumpEpoch,
    attempt,
    request,
    body: JSON.stringify({ code, label: 'my phone' }),
  };
}
it('rejects bad media types and content lengths without attempting a code', async () => {
  const { request, attempt, log, advance } = setup();
  const media = request({ 'content-type': 'text/plain' }),
    large = request({ 'content-length': '4097' });
  await Promise.all([media.done, large.done]);
  expect(media.status()).toBe(415);
  expect(large.status()).toBe(413);
  expect(log.event).toHaveBeenNthCalledWith(1, 'pair-refused', {
    reason: 'unsupported-media-type',
  });
  expect(log.event).toHaveBeenNthCalledWith(2, 'pair-refused', {
    reason: 'too-large',
  });
  // A second `too-large` inside the same minute would be counted, not emitted.
  advance(REFUSAL_WINDOW_MS);
  const streamed = request();
  streamed.input.write(Buffer.alloc(4096));
  streamed.input.write('x');
  await streamed.done;
  expect(streamed.status()).toBe(413);
  expect(log.event).toHaveBeenNthCalledWith(3, 'pair-refused', {
    reason: 'too-large',
  });
  expect(attempt).not.toHaveBeenCalled();
});
it('counts malformed bodies and wrong codes uniformly and pauses', async () => {
  const { request, attempt, log, advance } = setup();
  for (let i = 0; i < 11; i++) {
    // One refusal window per request, so each stage is emitted rather than
    // counted and the per-request stage below stays provable. The global
    // failure window is ten minutes, so eleven minutes of refusals still pause.
    if (i > 0) advance(REFUSAL_WINDOW_MS);
    const req = request();
    req.input.end(i % 2 ? '{"code":"wrong"}' : '{');
    await req.done;
    expect(req.status()).toBe(i >= 9 ? 429 : 400);
    expect(req.res.end).toHaveBeenCalledWith(
      JSON.stringify({ reason: i >= 9 ? 'paused' : 'rejected' }),
    );
    expect(log.event).toHaveBeenNthCalledWith(i + 1, 'pair-refused', {
      reason: i >= 9 ? 'paused' : 'code',
    });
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
  expect(deps.log.event).toHaveBeenCalledWith('pair-refused', {
    reason: 'admission-closed',
  });
});
it('rejects an exchange generically when a device is already paired', async () => {
  const deps = setup();
  deps.store.createDevice.mockRejectedValue(new DeviceLimitError());
  const req = deps.request();
  req.input.end(deps.body);
  await req.done;
  expect(req.status()).toBe(400);
  expect(req.res.end).toHaveBeenCalledWith(
    JSON.stringify({ reason: 'rejected' }),
  );
  expect(deps.onExchangeRejected).toHaveBeenCalledTimes(1);
  expect(deps.onSaveFailed).not.toHaveBeenCalled();
  expect(deps.onPaired).not.toHaveBeenCalled();
  expect(deps.log.event).toHaveBeenCalledWith('pair-refused', {
    reason: 'device-limit',
  });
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
  expect(deps.log.event).toHaveBeenCalledWith('pair-refused', {
    reason: 'store-failed',
  });
});
it.each([
  ['generation', 'admission-generation'],
  ['closing', 'unavailable'],
  ['replacement', 'code-generation'],
  ['epoch', 'epoch'],
  ['a destroyed response', 'response-destroyed'],
])('revokes a save superseded by %s', async (change, stage) => {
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
  if (change === 'epoch') deps.store.epoch++;
  if (change === 'a destroyed response') req.res.destroyed = true;
  saved.resolve();
  await req.done;
  expect(req.status()).toBe(400);
  expect(deps.store.revokeDevice).toHaveBeenCalledWith('device');
  expect(deps.onPaired).not.toHaveBeenCalled();
  expect(deps.log.event).toHaveBeenCalledWith('pair-refused', {
    reason: stage,
  });
  expect(deps.log.event).toHaveBeenCalledTimes(1);
});
it('names the first matching stage when several re-checks would refuse', async () => {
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
  // A manual sign-out moves the admission generation and bumps the store epoch,
  // so both re-checks match and only the earlier one may be reported.
  await deps.admission.revoke('manual');
  expect(deps.store.epoch).toBe(1);
  saved.resolve();
  await req.done;
  expect(req.status()).toBe(400);
  expect(deps.log.event).toHaveBeenCalledTimes(1);
  expect(deps.log.event).toHaveBeenCalledWith('pair-refused', {
    reason: 'admission-generation',
  });
});
it('never carries the stage in the response body', async () => {
  const deps = setup();
  const req = deps.request();
  req.input.end('{"code":"wrong"}');
  await req.done;
  expect(req.status()).toBe(400);
  expect(req.res.end).toHaveBeenCalledTimes(1);
  expect(req.res.end).toHaveBeenCalledWith(
    JSON.stringify({ reason: 'rejected' }),
  );
  expect(deps.log.event).toHaveBeenCalledWith('pair-refused', {
    reason: 'code',
  });
});
it('refuses an authority that stops matching during the body read', async () => {
  const deps = setup();
  const req = deps.request();
  // The initial match already happened; the endpoint's own re-check after the
  // body read is the next lookup, and it misses.
  jest.spyOn(deps.allowed, 'matchHost').mockReturnValueOnce(null);
  req.input.end(deps.body);
  await req.done;
  expect(req.status()).toBe(403);
  expect(req.res.end).toHaveBeenCalledWith(
    JSON.stringify({ reason: 'forbidden' }),
  );
  expect(deps.attempt).not.toHaveBeenCalled();
  expect(deps.manager.active).not.toBeNull();
  expect(deps.log.event).toHaveBeenCalledTimes(1);
  expect(deps.log.event).toHaveBeenCalledWith('pair-refused', {
    reason: 'forbidden-host',
  });
});
it('TASK_2026_2468_8d81 names the scope stage for the right code at the wrong authority', async () => {
  const deps = setup();
  // A tailnet-scoped code presented through the loopback listener: the digest
  // matches, only the authority class does not.
  const { code } = deps.manager.create(60, {
    kind: 'tailnet',
    authority: { host: 'node.ts.net', port: 443 },
  });
  const req = deps.request();
  req.input.end(JSON.stringify({ code, label: 'my phone' }));
  await req.done;
  expect(req.status()).toBe(400);
  // Reaching this branch needs the correct live code, so the browser may be told
  // the address is wrong; a plain wrong code still gets only `rejected`.
  expect(req.res.end).toHaveBeenCalledWith(
    JSON.stringify({ reason: 'wrong-address' }),
  );
  expect(deps.log.event).toHaveBeenCalledTimes(1);
  expect(deps.log.event).toHaveBeenCalledWith('pair-refused', {
    reason: 'scope',
  });
  expect(deps.onPairingChanged).toHaveBeenCalledTimes(1);
  // The code survived, so PairingStatus keeps the panel on `active`.
  expect(deps.manager.active).not.toBeNull();
  expect(deps.onPaired).not.toHaveBeenCalled();
});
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
// The diagnostic sits behind the reply, so it can never change what the client
// gets. Found by the independent code-logic review of this task.
const brokenSink = {
  record: () => {
    throw Error('sink down');
  },
};
it('keeps the refusal status and body when the diagnostic sink throws', async () => {
  const deps = setup();
  deps.deps.refusals = brokenSink;
  const req = deps.request();
  req.input.end('{"code":"wrong"}');
  await req.done;
  expect(req.status()).toBe(400);
  expect(req.res.end).toHaveBeenCalledWith(
    JSON.stringify({ reason: 'rejected' }),
  );
});
it('still reports a failed save when the diagnostic sink throws', async () => {
  // A throwing recorder used to reject the endpoint before onSaveFailed ran, so
  // the host never reported the store path and the client got 500, not 503.
  const deps = setup();
  deps.store.createDevice.mockRejectedValue(Error());
  deps.deps.refusals = brokenSink;
  const req = deps.request();
  req.input.end(deps.body);
  await req.done;
  expect(req.status()).toBe(503);
  expect(deps.onSaveFailed).toHaveBeenCalledWith('device-file');
  expect(deps.onPaired).not.toHaveBeenCalled();
});
it('ends the response before it records the refusal', async () => {
  const deps = setup();
  const order: string[] = [];
  deps.deps.refusals = {
    record: () => {
      order.push('record');
    },
  };
  const req = deps.request();
  req.res.end.mockImplementation(() => {
    order.push('end');
  });
  req.input.end('{"code":"wrong"}');
  await req.done;
  expect(order).toEqual(['end', 'record']);
});
