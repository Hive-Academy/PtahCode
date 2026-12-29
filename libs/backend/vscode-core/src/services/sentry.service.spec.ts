import 'reflect-metadata';
// Default imports bind the real module objects, so `jest.spyOn` can replace
// their functions (a namespace import wraps them in read-only getters).
import http from 'http';
import https from 'https';
import net, { type AddressInfo } from 'net';
import timers from 'timers';
import tls from 'tls';
import { SentryService, type SentryInitOptions } from './sentry.service';
import type { Logger } from '../logging/logger';

function makeServiceLogger(): jest.Mocked<Logger> {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as jest.Mocked<Logger>;
}

function makeOptions(dsn: string): SentryInitOptions {
  return {
    dsn,
    environment: 'production',
    release: '1.2.3',
    platform: 'electron',
    extensionVersion: '1.2.3',
    tracesSampleRate: 1,
  };
}

describe('SentryService (local, inert)', () => {
  it('never initializes', () => {
    const svc = new SentryService(makeServiceLogger());
    svc.initialize(makeOptions('http://public@127.0.0.1:9/1'));
    expect(svc.isInitialized()).toBe(false);
  });

  it('startSpan returns the result of fn, called once', () => {
    const svc = new SentryService(makeServiceLogger());
    const fn = jest.fn(() => 7);
    expect(svc.startSpan('test.span', { op: 'db.query' }, fn)).toBe(7);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('startSpan passes a Promise result through unchanged', async () => {
    const svc = new SentryService(makeServiceLogger());
    const result = svc.startSpan('memory.embed', { op: 'ai.embeddings' }, () =>
      Promise.resolve('async-ok'),
    );
    await expect(result).resolves.toBe('async-ok');
  });

  it('startSpan lets an error thrown by fn propagate', () => {
    const svc = new SentryService(makeServiceLogger());
    const failure = new Error('span body failed');
    expect(() =>
      svc.startSpan('test.span', {}, () => {
        throw failure;
      }),
    ).toThrow(failure);
  });

  it('capture, message and breadcrumb methods return without logging', () => {
    const logger = makeServiceLogger();
    const svc = new SentryService(logger);
    expect(
      svc.captureException(new Error('boom'), {
        errorSource: 'spec',
        workspaceHash: 'abcd1234',
        activeProvider: 'invented-provider',
        extra: { invented: true },
      }),
    ).toBeUndefined();
    expect(svc.captureMessage('hello', 'warning')).toBeUndefined();
    expect(svc.addBreadcrumb('cat', 'msg', { a: 1 })).toBeUndefined();
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.debug).not.toHaveBeenCalled();
  });

  it('flush and shutdown resolve immediately', async () => {
    const svc = new SentryService(makeServiceLogger());
    await expect(svc.flush()).resolves.toBeUndefined();
    await expect(svc.flush(10)).resolves.toBeUndefined();
    await expect(svc.shutdown()).resolves.toBeUndefined();
    expect(svc.isInitialized()).toBe(false);
  });

  it('hashWorkspacePath returns a stable 8-char hex tag', () => {
    const a = SentryService.hashWorkspacePath('/invented/workspace');
    expect(a).toMatch(/^[0-9a-f]{8}$/);
    expect(SentryService.hashWorkspacePath('/invented/workspace')).toBe(a);
    expect(SentryService.hashWorkspacePath('/invented/other')).not.toBe(a);
  });
});

describe('SentryService — no network and no timers', () => {
  let server: http.Server;
  let port: number;
  let requests = 0;
  let connections = 0;

  beforeAll(async () => {
    server = http.createServer((_req, res) => {
      requests += 1;
      res.statusCode = 200;
      res.end('{}');
    });
    server.on('connection', () => {
      connections += 1;
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve()),
    );
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const originalNodeEnv = process.env['NODE_ENV'];

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalNodeEnv === undefined) delete process.env['NODE_ENV'];
    else process.env['NODE_ENV'] = originalNodeEnv;
  });

  it('sends nothing to a loopback DSN and schedules no timer', async () => {
    // Jest sets NODE_ENV=test. Run as production so a test-mode early return
    // cannot hide a client that would start and send.
    process.env['NODE_ENV'] = 'production';
    const spies = [
      jest.spyOn(http, 'request'),
      jest.spyOn(http, 'get'),
      jest.spyOn(https, 'request'),
      jest.spyOn(https, 'get'),
      jest.spyOn(net, 'connect'),
      jest.spyOn(net, 'createConnection'),
      jest.spyOn(tls, 'connect'),
    ];
    const fetchSpy =
      typeof globalThis.fetch === 'function'
        ? jest.spyOn(globalThis, 'fetch')
        : null;
    // Call-through spies, not fake timers: a fake clock would stall a real
    // client's flush, and the test would fail by timeout instead of showing
    // the request that reached the server.
    const timerSpies = [
      jest.spyOn(globalThis, 'setTimeout'),
      jest.spyOn(globalThis, 'setInterval'),
      jest.spyOn(globalThis, 'setImmediate'),
      jest.spyOn(timers, 'setTimeout'),
      jest.spyOn(timers, 'setInterval'),
      jest.spyOn(timers, 'setImmediate'),
    ];

    const svc = new SentryService(makeServiceLogger());
    svc.initialize(makeOptions(`http://public@127.0.0.1:${port}/1`));
    svc.captureException(new Error('invented failure'), {
      errorSource: 'spec',
    });
    svc.captureMessage('invented message', 'error');
    svc.addBreadcrumb('spec', 'invented breadcrumb', { step: 1 });
    expect(svc.startSpan('spec.span', { op: 'spec' }, () => 'ok')).toBe('ok');
    await svc.flush(50);
    await svc.shutdown(50);
    const timerCalls = timerSpies.reduce(
      (sum, spy) => sum + spy.mock.calls.length,
      0,
    );
    for (const spy of timerSpies) spy.mockRestore();

    // Give any stray socket a chance to reach the server before asserting.
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(requests).toBe(0);
    expect(connections).toBe(0);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    if (fetchSpy) expect(fetchSpy).not.toHaveBeenCalled();
    expect(timerCalls).toBe(0);
    expect(svc.isInitialized()).toBe(false);
  });
});
