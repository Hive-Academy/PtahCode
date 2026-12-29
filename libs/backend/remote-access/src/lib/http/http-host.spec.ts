import { once } from 'node:events';
import WebSocket from 'ws';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { request } from 'node:http';
import { HttpHost, type HttpHostOptions } from './http-host';
import { AllowedAuthorities } from './origin-policy';
import { AdmissionControl } from '../service/admission-control';
import { PairingCodeManager } from '../pairing/pairing-code-manager';
import { RemoteClientHub } from '../ws/remote-client-hub';
import { DeviceStore } from '../store/device-store';
import { TOKENS, HTTP_LIMITS, PAIRING } from '../remote-access.constants';
const clock = {
  now: () => Date.now(),
  setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
  clearInterval: (t: NodeJS.Timeout) => clearInterval(t),
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (t: NodeJS.Timeout) => clearTimeout(t),
};
const host = '127.0.0.1:7777';
let options: HttpHostOptions,
  server: HttpHost,
  port: number,
  dir: string,
  store: DeviceStore;
let now: number;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ptah-host-'));
  now = Date.now();
  store = new DeviceStore(dir, { now: () => now }, () => true);
  await store.load();
  const allowed = new AllowedAuthorities(7777, clock);
  const log = { event: jest.fn() };
  options = {
    store,
    allowed,
    clock,
    log,
    manager: new PairingCodeManager(clock),
    rendererDir: dir,
    assetsDir: resolve(
      __dirname,
      '../../../../../../apps/ptah-electron/src/assets/remote-access',
    ),
    hub: new RemoteClientHub(clock, store, log),
    gateway: {
      dispatchRpc: jest.fn(),
      dispatchFireAndForget: jest.fn(),
      readStartupConfig: jest.fn(),
    },
    onPaired: jest.fn(),
    onSaveFailed: jest.fn(),
    admission: new AdmissionControl({
      allowlist: allowed,
      stopAccepting: jest.fn(),
      closeAll: jest.fn(),
      cancelCode: jest.fn(),
      bumpEpoch: jest.fn(),
      fallback: jest.fn(),
    }),
  };
  server = new HttpHost(options);
  port = await server.listen(0);
});
afterEach(async () => {
  await server.stopAccepting();
  await rm(dir, { recursive: true, force: true });
});
function send(
  path: string,
  method = 'GET',
  headers: Record<string, string> = {},
  upgrade = false,
  body?: string,
) {
  return new Promise<{
    status: number;
    headers: Record<string, unknown>;
    body: string;
  }>((done, fail) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        agent: false,
        headers: {
          host,
          ...(upgrade ? { Connection: 'Upgrade', Upgrade: 'websocket' } : {}),
          ...headers,
        },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () =>
          done({ status: res.statusCode ?? 0, headers: res.headers, body }),
        );
      },
    );
    req.on('error', fail);
    req.end(body);
  });
}
it('binds only IPv4 loopback with bounded request and header timeouts', () => {
  for (const value of ['localhost', '0.0.0.0', '::', '::1'])
    expect(() => new HttpHost({ ...options, host: value })).toThrow();
  expect(server.server.address()).toMatchObject({
    address: '127.0.0.1',
    family: 'IPv4',
    port,
  });
  expect(server.server.requestTimeout).toBe(HTTP_LIMITS.requestTimeoutMs);
  expect(server.server.headersTimeout).toBe(HTTP_LIMITS.headersTimeoutMs);
  expect(server.server.keepAliveTimeout).toBe(HTTP_LIMITS.keepAliveTimeoutMs);
  expect(server.server.maxHeadersCount).toBe(64);
  expect(server.server.maxConnections).toBe(64);
});
it.each([true, false])(
  'classifies Host first, then path and method, upgrade=%s',
  async (upgrade) => {
    expect(
      (await send('/%2e%2e/ws', 'GET', { host: 'bad.example' }, upgrade))
        .status,
    ).toBe(403);
    expect((await send('/%2e%2e/ws', 'GET', {}, upgrade)).status).toBe(404);
    expect((await send('/ws', 'POST', {}, upgrade)).status).toBe(405);
    expect((await send('/ws', 'GET', {}, upgrade)).status).toBe(
      upgrade ? 403 : 405,
    );
  },
);
it('serves the browser variant, assets and headers and refuses cross-origin pairing without counting', async () => {
  await writeFile(
    join(dir, 'index.html'),
    `<meta http-equiv="Content-Security-Policy" content="connect-src 'self'">`,
  );
  await writeFile(join(dir, 'main-ABCDEFGH.js'), 'content');
  const attempt = jest.spyOn(options.manager, 'attempt');
  const response = await send('/api/pair', 'POST', {
    origin: 'https://wrong.example',
  });
  expect(response.status).toBe(403);
  expect(attempt).not.toHaveBeenCalled();
  expect((await send('/')).body).toContain('bridge.js');
  expect((await send('/index.html', 'HEAD')).body).toBe('');
  for (const path of [
    '/pair',
    '/pair/pair.js',
    '/pair/pair.css',
    '/__ptah/bridge.js',
    '/__ptah/overlay.css',
  ]) {
    const asset = await send(path);
    expect(asset.status).toBe(200);
    expect(asset.headers['cache-control']).toBe('no-store');
    expect(asset.headers['set-cookie']).toBeUndefined();
    expect(asset.headers['access-control-allow-origin']).toBeUndefined();
  }
  expect((await send('/main-ABCDEFGH.js')).headers['cache-control']).toContain(
    'immutable',
  );
  expect((await send('/missing', 'OPTIONS')).status).toBe(404);
  expect((await send('/api/session', 'OPTIONS')).status).toBe(405);
});
it('blocks a loopback Host carrying forwarded headers (P2-Q1), without cancelling a tailnet code', async () => {
  const authority = { host: 'ptah.example', port: 443 };
  options.allowed.setManual(authority, true);
  options.manager.create(60, { kind: 'tailnet', authority });
  const active = options.manager.active;
  for (const method of ['GET', 'HEAD']) {
    const result = await send('/pair', method, {
      'x-forwarded-host': 'ptah.example',
      'x-forwarded-proto': 'https',
    });
    expect(result.status).toBe(403);
    expect(options.manager.active).toEqual(active);
    expect(options.allowed.matchHost('ptah.example')?.class).toBe(
      'tailnet-manual',
    );
  }
  // The diagnostic that exists to catch exactly this pattern still fires even though the
  // request is now refused, not served.
  expect(options.log.event).toHaveBeenCalledWith('host-observation', {
    result: 'rewritten',
  });
});
it('refuses a loopback request carrying any X-Forwarded-* header, not only the common ones (P2-Q1)', async () => {
  const origin = 'http://' + host;
  const cases = [
    ['/', 'GET', {}],
    ['/api/upload', 'POST', { origin }],
  ] as const;
  // Baseline: without a proxy header neither request is refused with 403.
  for (const [path, method, base] of cases)
    expect((await send(path, method, { ...base })).status).not.toBe(403);
  for (const name of ['x-forwarded-port', 'x-forwarded-foo'])
    for (const [path, method, base] of cases)
      expect(
        (await send(path, method, { ...base, [name]: '443' })).status,
      ).toBe(403);
});
it('observe() never logs a raw Host, forwarded or identity header value', async () => {
  const secretHost = 'evil-secret-host.example';
  const secretForwardedHost = 'forwarded-secret-value.example';
  const secretTailscaleUser = 'tailscale-secret-user.example';
  // A matching manual authority so the forwarded-host value actually reaches the log call,
  // instead of being filtered out before `log.event` is ever invoked.
  options.allowed.setManual({ host: secretForwardedHost, port: 443 }, true);
  await send('/', 'GET', { host: secretHost }); // wholly unmatched Host: generic 'http' log only
  await send('/', 'GET', {
    'x-forwarded-host': secretForwardedHost,
    'x-forwarded-proto': 'https',
  }); // loopback Host + forwarded headers: refused (P2-Q1) and logs 'host-observation'
  await send('/', 'GET', { 'tailscale-user-login': secretTailscaleUser }); // refused (P2-Q1)
  const calls = (options.log.event as jest.Mock).mock.calls;
  expect(calls.filter(([event]) => event === 'host-observation')).toEqual([
    ['host-observation', { result: 'rewritten' }],
  ]);
  const logged = JSON.stringify(calls);
  for (const secret of [secretHost, secretForwardedHost, secretTailscaleUser])
    expect(logged).not.toContain(secret);
});
it('observe() stays rate-limited to once a minute under a flood of qualifying refusals', async () => {
  options.allowed.setManual({ host: 'ptah.example', port: 443 }, true);
  for (let i = 0; i < 20; i++)
    await send('/', 'GET', {
      'x-forwarded-host': 'ptah.example',
      'x-forwarded-proto': 'https',
    });
  const observed = (options.log.event as jest.Mock).mock.calls.filter(
    ([event]) => event === 'host-observation',
  );
  expect(observed).toHaveLength(1);
});
it('TASK_2026_2468_8d81 throttles pairing refusals per stage under a flood', async () => {
  const origin = 'http://' + host;
  // 415 never reaches attempt(), so the pairing attempt budget bounds nothing
  // here: only the listener's own RefusalLog does.
  for (let i = 0; i < 20; i++)
    expect(
      (
        await send('/api/pair', 'POST', {
          origin,
          'content-type': 'text/plain',
        })
      ).status,
    ).toBe(415);
  const large = await send(
    '/api/pair',
    'POST',
    { origin, 'content-type': 'application/json' },
    false,
    'x'.repeat(PAIRING.bodyMaxBytes + 1),
  );
  expect(large.status).toBe(413);
  // One line for the whole 415 flood, and the rarer 413 is not buried by it.
  expect(
    (options.log.event as jest.Mock).mock.calls.filter(
      ([event]) => event === 'pair-refused',
    ),
  ).toEqual([
    ['pair-refused', { reason: 'unsupported-media-type' }],
    ['pair-refused', { reason: 'too-large' }],
  ]);
});
it('pairs, checks the bearer and authenticates on the same listener', async () => {
  const { code } = options.manager.create(60, { kind: 'loopback' });
  const origin = 'http://' + host;
  const paired = await send(
    '/api/pair',
    'POST',
    { origin, 'content-type': 'application/json', 'user-agent': 'Firefox/100' },
    false,
    JSON.stringify({ code }),
  );
  expect(paired.status).toBe(200);
  expect(options.onPaired).toHaveBeenCalledWith('Firefox');
  const { token, deviceId } = JSON.parse(paired.body);
  expect(
    (await send('/api/session', 'GET', { authorization: 'Bearer ' + token }))
      .status,
  ).toBe(200);
  options.gateway.readStartupConfig = () => ({
    workspaceRoot: '/',
    workspaceName: 'workspace',
    platform: 'linux',
    initialView: null,
    isDevInstance: false,
    zoneChangeDetectionFallback: false,
  });
  const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', {
    origin,
    headers: { Host: host },
  });
  try {
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'auth', v: 1, token }));
    const [reply] = await once(ws, 'message');
    expect(JSON.parse(reply.toString())).toMatchObject({
      type: 'auth:ok',
      deviceId,
    });
  } finally {
    ws.terminate();
  }
});
it('GET /api/session refuses expired tokens without queuing expiry writes', async () => {
  const { token } = await store.createDevice({
    label: 'phone',
    originKind: 'loopback',
    listenerInstanceId: server.listenerInstanceId,
    epochAtCompare: 0,
  });
  const mark = jest.spyOn(store, 'markExpired');
  now += TOKENS.idleLifetimeMs;
  const result = await send('/api/session', 'GET', {
    authorization: 'Bearer ' + token,
  });
  expect(result.status).toBe(401);
  expect(result.body).toBe('{"reason":"expired"}');
  expect(mark).not.toHaveBeenCalled();
});
