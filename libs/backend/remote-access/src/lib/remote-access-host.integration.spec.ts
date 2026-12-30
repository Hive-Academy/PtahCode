import 'reflect-metadata';
import { once } from 'node:events';
import { request, type IncomingHttpHeaders } from 'node:http';
import { connect, createServer } from 'node:net';
import { RemoteAccessRpcHandlers } from './remote-access-rpc.handlers';
import { HttpHost } from './http/http-host';
import WebSocket from 'ws';
import { DeviceLimitError, DeviceStore } from './store/device-store';
import { PAIRING, TOKENS, WS_LIMITS } from './remote-access.constants';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { RemoteAccessCreatePairingCodeParamsSchema } from '@ptah-extension/shared';
import {
  createRemoteAccessService,
  type RemoteAccessOptions,
  type RemoteAccessService,
} from './service/remote-access.service';
import type { TailscaleCli, TailscaleCommand } from './tailscale/tailscale-cli';
jest.mock('@ptah-extension/vscode-core', () => ({
  TOKENS: { RPC_HANDLER: Symbol('rpc') },
}));
jest.mock('@ptah-extension/rpc-handlers', () => ({
  clientIdReference: () => 'cid#12345678',
  currentRpcSource: () => ({
    kind: 'remote',
    deviceId: 'device',
    clientId: 'client',
  }),
}));
const domain = 'node.ts.net';
const origin = 'https://' + domain;
const tailnet = 47822;
const managed = domain + ':' + tailnet;
let dir: string,
  service: RemoteAccessService,
  options: RemoteAccessOptions,
  now: number;
let cli: TailscaleCli | null;
let config: unknown;
let dns: string | null;
const log = jest.fn();
const detectCli = jest.fn(async () => cli);
const calls: string[] = [];
function web(port: number, local: number, path = '/') {
  return {
    TCP: { [port]: { HTTPS: true } },
    Web: {
      [(dns ?? domain) + ':' + port]: {
        Handlers: { [path]: { Proxy: 'http://127.0.0.1:' + local } },
      },
    },
  };
}
const funnel = { ...web(tailnet, 9999), AllowFunnel: { [managed]: true } };
async function run(command: TailscaleCommand) {
  calls.push(command.kind);
  if (command.kind === 'serve-add')
    config = web(command.tailnetPort, command.localPort);
  if (command.kind === 'serve-off') config = {};
  const stdout =
    command.kind === 'version'
      ? '1.60.0'
      : JSON.stringify(
          command.kind === 'status'
            ? {
                BackendState: 'Running',
                Self: { DNSName: dns },
                CertDomains: [domain],
              }
            : config,
        );
  return { exitCode: 0, stdout, stderr: '' };
}
function setup() {
  service = createRemoteAccessService(options);
}
function local() {
  return service.getStatus().ports.local;
}
beforeEach(async () => {
  jest.clearAllMocks();
  calls.length = 0;
  now = Date.now();
  config = {};
  dns = domain;
  cli = null;
  dir = await mkdtemp(join(tmpdir(), 'ptah-b6-'));
  await writeFile(
    join(dir, 'index.html'),
    `<meta http-equiv="Content-Security-Policy" content="connect-src 'self'"><script type="module" src="main.js"></script>`,
  );
  options = {
    testPort: 0,
    detectCli,
    writeLog: log,
    notifier: { notify: jest.fn() },
    platform: {
      userDataDir: dir,
      rendererDir: dir,
      // Resolve from this file, not process.cwd(): Nx runs Jest from the project root.
      assetsDir: resolve(
        __dirname,
        '../../../../../apps/ptah-electron/src/assets/remote-access',
      ),
      osPlatform: 'linux',
      isDevInstance: true,
      isRoot: () => false,
      onSystemResume: () => ({ dispose: jest.fn() }),
      clock: {
        now: () => now,
        setInterval: (fn, ms) => setInterval(fn, ms),
        clearInterval,
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout,
      },
    },
    gateway: {
      dispatchRpc: async (call) => ({
        type: 'rpc:response',
        correlationId: call.correlationId,
        success: true,
        data: 42,
      }),
      dispatchFireAndForget: jest.fn(),
      readStartupConfig: () => ({
        workspaceRoot: '/secret-workspace',
        workspaceName: 'work',
        platform: 'linux',
        isDevInstance: true,
        initialView: null,
        zoneChangeDetectionFallback: false,
      }),
    },
  };
  setup();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await service.shutdown({ budgetMs: 1000 });
  await rm(dir, { recursive: true, force: true });
});

function loop() {
  return '127.0.0.1:' + local();
}
function headers(host: string) {
  return { host, origin: (host === loop() ? 'http://' : 'https://') + host };
}
const upgrade = { Connection: 'Upgrade', Upgrade: 'websocket' };
async function send(
  path: string,
  method = 'GET',
  extra: Record<string, string> = {},
  body?: string,
) {
  const res = await new Promise<{
    status: number;
    body: string;
    headers: IncomingHttpHeaders;
  }>((done, fail) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: local(),
        path,
        method,
        agent: false,
        headers: { ...headers(loop()), ...extra },
      },
      (response) => {
        let data = '';
        response.on('data', (chunk) => (data += chunk));
        response.on('end', () =>
          done({
            status: response.statusCode ?? 0,
            body: data,
            headers: response.headers,
          }),
        );
      },
    );
    req.on('error', fail);
    req.end(body);
  });
  expect(
    Object.keys(res.headers).filter((k) =>
      /^(set-cookie|access-control-allow-)/.test(k),
    ),
  ).toEqual([]);
  expect(res.body).not.toContain('secret-workspace');
  return res;
}
function post(code: string, host = loop(), extra: Record<string, string> = {}) {
  return send(
    '/api/pair',
    'POST',
    { ...headers(host), 'content-type': 'application/json', ...extra },
    JSON.stringify({ code, label: 'browser' }),
  );
}
/**
 * Stages of every `pair-refused` host-log event captured from `cursor` on. The
 * optional `count=` tail is the per-stage throttle's summary of repeats it
 * suppressed inside the previous window.
 */
function refusalStages(cursor = 0): string[] {
  return log.mock.calls
    .slice(cursor)
    .map(
      ([line]) =>
        /^\[remote-access\] pair-refused reason=(\S+)(?: count=\d+)?$/.exec(
          String(line),
        )?.[1],
    )
    .filter((stage): stage is string => stage !== undefined);
}
async function issue(scope?: 'loopback' | 'tailnet') {
  const result = await service.createPairingCode({ scope });
  if (!result.ok) throw Error(result.reason);
  expect(JSON.stringify(service.getStatus())).not.toContain(result.code);
  return result.code;
}
async function pair(host = loop()) {
  const res = await post(await issue(), host);
  expect(res.status).toBe(200);
  return (JSON.parse(res.body) as { token: string }).token;
}
function session(token: string, host = loop()) {
  return send('/api/session', 'GET', {
    ...headers(host),
    Authorization: 'Bearer ' + token,
  });
}
async function open(host = loop()) {
  const socket = new WebSocket('ws://' + loop() + '/ws', {
    headers: headers(host),
  });
  await once(socket, 'open');
  return socket;
}
async function message(socket: WebSocket) {
  const [frame] = await once(socket, 'message');
  return JSON.parse(String(frame)) as Record<string, unknown>;
}
function auth(socket: WebSocket, token: string) {
  socket.send(JSON.stringify({ type: 'auth', token, v: 1 }));
}
async function login(token: string, host = loop()) {
  const socket = await open(host);
  auth(socket, token);
  expect(await message(socket)).toMatchObject({
    type: 'auth:ok',
    config: { workspaceRoot: '/secret-workspace' },
  });
  return socket;
}
async function closed(socket: WebSocket, code: number, reason?: string) {
  const [value, why] = await once(socket, 'close');
  expect(value).toBe(code);
  if (reason) expect(String(why)).toBe(reason);
}
async function refused(token: string, host = loop(), reason = 'revoked') {
  expect(await session(token, host)).toMatchObject({
    status: 401,
    body: JSON.stringify({ reason }),
  });
  const socket = await open(host);
  auth(socket, token);
  await closed(socket, 4401, reason);
}
async function restart() {
  await service.shutdown({ budgetMs: 1000 });
  setup();
  await service.start();
}
it.each([false, true])(
  'serializes first WebSocket login against replacement, loginFirst=%s',
  async (loginFirst) => {
    await service.enable();
    const token = await pair();
    const devices = service['devices'];
    const confirm = devices.confirmDevice.bind(devices);
    const replace = () =>
      devices.createDevice({
        label: 'replacement',
        originKind: 'tailnet',
        listenerInstanceId: null,
        epochAtCompare: devices.epoch,
      });
    // Enqueue both operations after the initial token check, before either runs.
    let creation: Promise<unknown> | undefined;
    jest.spyOn(devices, 'confirmDevice').mockImplementationOnce((id) => {
      const first = loginFirst ? confirm(id) : undefined;
      creation = Promise.allSettled([replace()]);
      return first ?? confirm(id);
    });
    const socket = await open();
    const received = jest.fn();
    socket.on('message', received);
    auth(socket, token);
    if (loginFirst) {
      const frame = await message(socket);
      expect(frame).toMatchObject({ type: 'auth:ok' });
      expect(await creation).toEqual([
        { status: 'rejected', reason: expect.any(DeviceLimitError) },
      ]);
      const closing = closed(socket, 4401, 'revoked');
      await devices.revokeDevice(String(frame.deviceId));
      await closing;
    } else {
      await closed(socket, 4401, 'revoked');
      expect(received).not.toHaveBeenCalled();
      expect(await creation).toMatchObject([{ status: 'fulfilled' }]);
    }
    expect(service['hub'].count).toBe(0);
  },
);
it('replaces immediately, closes a stale socket and refuses the superseded token', async () => {
  await service.enable();
  const token = await pair();
  // Reproduce the withdrawn implementation's live but unconfirmed socket.
  const devices = service['devices'];
  const host = service['host'];
  if (!host) throw Error('Missing listener');
  const verdict = devices.verify(token, {
    authorityClass: 'loopback',
    listenerInstanceId: host.listenerInstanceId,
  });
  jest.spyOn(devices, 'confirmDevice').mockResolvedValueOnce(verdict);
  const socket = await login(token);
  const closing = closed(socket, 4401, 'revoked');
  const replacement = await pair();
  await closing;
  await refused(token);
  (await login(replacement)).close();
});
it('H1, H10, H11 binds IPv4 promptly and serves the browser through its first RPC', async () => {
  cli = { path: '/fake', run };
  config = null;
  const start = Date.now();
  await service.enable();
  expect((await send('/')).status).toBe(200);
  expect(Date.now() - start).toBeLessThan(2000);
  expect(service['host']?.server.address()).toMatchObject({
    address: '127.0.0.1',
    family: 'IPv4',
  });
  const v6 = connect(local(), '::1');
  try {
    await expect(once(v6, 'connect')).rejects.toThrow();
  } finally {
    v6.destroy();
  }
  expect((await send('/pair')).status).toBe(200);
  const socket = await login(await pair());
  const correlationId = 'abcdefab-1234-4567-8abc-abcdefabcdef';
  socket.send(
    JSON.stringify({
      type: 'rpc:call',
      payload: { method: 'session:list', params: {}, correlationId },
    }),
  );
  expect(await message(socket)).toMatchObject({
    type: 'rpc:response',
    correlationId,
    success: true,
    data: 42,
  });
  socket.close();
});
it('H2 sweeps routes, credentials, methods and raw upgrade refusal order', async () => {
  await service.enable();
  const token = await pair();
  for (const path of [
    '/',
    '/index.html',
    '/pair',
    '/pair/pair.js',
    '/pair/pair.css',
    '/__ptah/bridge.js',
    '/__ptah/overlay.css',
    '/api/session',
    '/api/pair',
    '/ws',
  ]) {
    for (const method of ['GET', 'HEAD', 'POST', 'OPTIONS']) {
      const expected =
        path === '/ws'
          ? 405
          : path === '/api/pair'
            ? method === 'POST'
              ? 415
              : 405
            : path === '/api/session'
              ? method === 'GET'
                ? 401
                : 405
              : method === 'GET' || method === 'HEAD'
                ? 200
                : 405;
      expect([path, method, (await send(path, method)).status]).toEqual([
        path,
        method,
        expected,
      ]);
    }
  }
  for (const path of ['/./pair', '/%70air', '//ws', '/missing']) {
    for (const extra of [{}, upgrade]) {
      expect((await send(path, 'GET', extra)).status).toBe(404);
      expect(
        (await send(path, 'GET', { ...extra, host: 'bad.test' })).status,
      ).toBe(403);
    }
  }
  expect(
    (await send('/api/session', 'GET', { Cookie: 'token=' + token })).status,
  ).toBe(401);
  // P2-Q1: an identity header on a loopback Host is refused at the routing layer
  // (403, rule 'host'), before the session endpoint's own auth check runs.
  expect(
    (await send('/api/session', 'GET', { 'Tailscale-User-Login': 'user' }))
      .status,
  ).toBe(403);
  expect((await send('/api/session?token=' + token)).status).not.toBe(200);
});
it('H3 filters admin pushes alone and inside batches', async () => {
  await service.enable();
  const token = await pair();
  const sockets = [await login(token)];
  const admin = { type: 'remoteAccess:statusChanged' };
  const event = { type: 'event', payload: 'one' };
  const batch = { type: 'batch', payload: { events: [admin, event] } };
  const reads = sockets.map(
    (socket) =>
      new Promise<unknown[]>((done) => {
        const frames: unknown[] = [];
        socket.on('message', (frame) => {
          frames.push(JSON.parse(String(frame)));
          if (frames.length === 2) done(frames);
        });
      }),
  );
  for (const frame of [admin, event, batch]) service.hub.deliver(frame);
  for (const read of reads)
    expect(await read).toEqual([
      event,
      { type: 'batch', payload: { events: [event] } },
    ]);
  sockets.forEach((s) => s.close());
});
it('H4, H7, H12 manual confirmation, rewritten Host, diagnostic GET/HEAD, durable sign-out and display-only removal', async () => {
  await service.enable();
  await service.setManualOrigin({ origin, exclusiveUse: false });
  for (let i = 0; i < 10; i++) {
    expect((await post('wrong', domain)).status).toBe(403);
    expect(
      (await send('/ws', 'GET', { ...headers(domain), ...upgrade })).status,
    ).toBe(403);
  }
  await service.setManualOrigin({ origin, exclusiveUse: true });
  const token = await pair(domain);
  const socket = await login(token, domain + ':443');
  const start = Date.now();
  const closing = closed(socket, 4401, 'revoked');
  await service.signOutAllDevices();
  await closing;
  expect(Date.now() - start).toBeLessThan(1000);
  await refused(token, domain);
  // A code is issued only once no device is paired, so after the sign-out.
  const code = await issue();
  const before = service.getStatus();
  const settings = service['settings'].current;
  for (const method of ['GET', 'HEAD'])
    await send('/', method, {
      'x-forwarded-host': domain,
      'x-forwarded-proto': 'https',
    });
  expect((await post(code, loop(), { origin })).status).toBe(403);
  expect((await send('/ws', 'GET', { ...upgrade, origin })).status).toBe(403);
  expect(service.getStatus()).toEqual(before);
  expect(service['settings'].current).toEqual(settings);
  expect((await post(code, domain + ':443')).status).toBe(200);
  expect(JSON.stringify(service.getStatus())).not.toContain('offCommand');
  const result = await service.recheckManualMapping();
  if (result.result !== 'unreadable') throw Error(result.result);
  expect(service.confirmManualMappingTarget(result)).toMatchObject({
    ok: true,
    offCommand: expect.stringContaining(' off'),
  });
  expect(service.confirmManualMappingTarget(result)).toMatchObject({
    ok: false,
  });
  await restart();
  await refused(token, domain);
  expect(calls).toEqual([]);
  cli = { path: '/fake', run };
  config = web(443, local());
  expect(await service.recheckManualMapping()).toMatchObject({
    result: 'match',
    offCommand: expect.stringContaining(' off'),
  });
  await service.disable();
  expect(calls).not.toContain('serve-off');
});
it('H5 protocol, unauthorized, timeout, overflow, capacity, slow client and expiry', async () => {
  await service.enable();
  await refused('ptr1.invalid', loop(), 'invalid');
  const unauth = await open();
  unauth.send('{}');
  await closed(unauth, 4401, 'auth-required');
  const overflow = await open();
  overflow.send('x'.repeat(4097));
  await closed(overflow, 1009);
  const token = await pair();
  const bad = await login(token);
  bad.send('{}');
  await closed(bad, 4400);
  // One live connection per device: a second login takes over the first. The
  // total maxAuthenticated cap needs more devices than pairing admits, so it
  // is covered by the hub unit spec instead.
  const first = await login(token);
  const evicted = closed(first, 4411, 'opened-elsewhere');
  const second = await login(token);
  await evicted;
  expect(service.hub.count).toBe(1);
  const slow = closed(second, 4408);
  const buffered = jest
    .spyOn(WebSocket.prototype, 'bufferedAmount', 'get')
    .mockReturnValue(WS_LIMITS.backlogCloseBytes + 1);
  service.hub.deliver({ type: 'event' });
  buffered.mockRestore();
  await slow;
  now += TOKENS.idleLifetimeMs + 1;
  await refused(token, loop(), 'expired');
  const idle = await open();
  await closed(idle, 4401, 'auth-timeout');
}, 12000);
it.each(['disabled', 'quit', 'funnel'])(
  'H5 closes authenticated sockets on %s',
  async (reason) => {
    await service.enable();
    const socket = await login(await pair());
    const closing = closed(socket, 4410, reason);
    if (reason === 'disabled') await service.disable();
    else if (reason === 'quit') await service.shutdown({ budgetMs: 1000 });
    else {
      cli = { path: '/fake', run };
      config = funnel;
      await service.checkExposure();
    }
    await closing;
  },
);
it('H6 rejects old credentials after live replacement, recovery, reassignment and foreign path at startup', async () => {
  cli = { path: '/fake', run };
  await service.enable();
  const token = await pair(managed);
  const socket = await login(token, managed);
  const closing = closed(socket, 4401, 'revoked');
  config = web(tailnet, 9999);
  await service.checkExposure();
  await closing;
  expect(service.getStatus().conflict).toEqual({ port: tailnet });
  config = web(tailnet, local());
  await service.checkExposure();
  await refused(token, managed);
  const next = await pair(managed);
  await service.disable();
  config = web(tailnet, 9999);
  expect(service.getStatus().enabled).toBe(false);
  config = {};
  await service.enable();
  await refused(next, managed);
  const last = await pair(managed);
  await service.shutdown({ budgetMs: 1000 });
  config = web(tailnet, 47821, '/x');
  setup();
  await service.start();
  expect(service.getStatus().notice?.reason).toBe('foreign-handler');
  await refused(last);
  config = {};
  await service.disable();
  await service.enable();
  await refused(last, managed);
  expect((await session(await pair(managed), managed)).status).toBe(200);
});
it('H6 rechecks a changed DNS name on restart before admitting the new authority', async () => {
  cli = { path: '/fake', run };
  await service.enable();
  const old = await pair(managed);
  await service.shutdown({ budgetMs: 1000 });
  dns = 'changed.ts.net';
  const host = dns + ':' + tailnet;
  setup();
  await service.start();
  expect(service.getStatus()).toMatchObject({
    urls: { tailnet: 'https://' + host },
    notice: { reason: 'origin-changed' },
  });
  await refused(old, host);
  expect((await session(await pair(host), host)).status).toBe(200);
});
it('TASK_2026_2466_f5f4 redeems an explicitly loopback-scoped code from loopback, even with a tailnet address available', async () => {
  // createPairingCode() used to scope the one active code to tailnet whenever a
  // tailnet address existed, while the Advanced section always also showed the
  // loopback address for the same code — so pairing through that loopback
  // address got a 400 (the original repro). The scope is now explicit.
  cli = { path: '/fake', run };
  await service.enable();
  expect(service.getStatus().urls).toMatchObject({
    tailnet: 'https://' + managed,
    loopback: expect.stringContaining('127.0.0.1'),
  });
  const code = await issue('loopback');
  const res = await post(code, loop());
  expect(res.status).toBe(200);
});
it('TASK_2026_2466_f5f4 rejects a tailnet-scoped code redeemed from loopback', async () => {
  cli = { path: '/fake', run };
  await service.enable();
  const code = await issue('tailnet');
  const res = await post(code, loop());
  expect(res.status).toBe(400);
  // The characters are right and only the scope differs, so the host log names
  // the `scope` stage and the client is told the address is wrong - which it
  // could only reach by already holding the correct code.
  expect(res.body).toBe(JSON.stringify({ reason: 'wrong-address' }));
  expect(refusalStages()).toEqual(['scope']);
});
it('TASK_2026_2466_f5f4 rejects a loopback-scoped code redeemed from tailnet', async () => {
  cli = { path: '/fake', run };
  await service.enable();
  const code = await issue('loopback');
  const res = await post(code, managed);
  expect(res.status).toBe(400);
  expect(res.body).toBe(JSON.stringify({ reason: 'wrong-address' }));
  expect(refusalStages()).toEqual(['scope']);
});
it('TASK_2026_2468_8d81 a real loopback pairing succeeds and refuses nothing', async () => {
  cli = { path: '/fake', run };
  await service.enable();
  const cursor = log.mock.calls.length;
  const res = await post(await issue('loopback'), loop());
  expect(res.status).toBe(200);
  expect(JSON.parse(res.body)).toEqual(
    expect.objectContaining({ token: expect.any(String) }),
  );
  expect(refusalStages(cursor)).toEqual([]);
});
it('TASK_2026_2468_8d81 a scope mismatch with the correct code does not consume the code on its first attempt', async () => {
  cli = { path: '/fake', run };
  await service.enable();
  const code = await issue('tailnet');
  const cursor = log.mock.calls.length;
  expect((await post(code, loop())).status).toBe(400);
  expect((await post(code, managed)).status).toBe(200);
  expect(refusalStages(cursor)).toEqual(['scope']);
});
it('TASK_2026_2468_8d81 repeated scope mismatches neither destroy the code nor pause the host', async () => {
  cli = { path: '/fake', run };
  await service.enable();
  const code = await issue('tailnet');
  const cursor = log.mock.calls.length;
  for (let i = 0; i < PAIRING.attemptsPerCode; i++)
    expect((await post(code, loop())).status).toBe(400);
  // A whole attempt budget of mismatches later, the right address still pairs.
  expect((await post(code, managed)).status).toBe(200);
  // One device at a time: sign it out before the next code.
  await service.signOutAllDevices();
  const second = await issue('tailnet');
  for (let i = 0; i <= PAIRING.globalFailureLimit; i++)
    expect((await post(second, loop())).status).toBe(400);
  // More mismatches than the global failure limit, and still no 429 pause.
  expect((await post(second, managed)).status).toBe(200);
  // The whole burst costs the host log one line: the per-stage throttle emits
  // the first `scope` refusal and counts the rest, and this clock never leaves
  // that minute, so no counted summary is due yet.
  expect(refusalStages(cursor)).toEqual(['scope']);
});
it('TASK_2026_2468_8d81 a scope mismatch leaves the pairing panel active', async () => {
  cli = { path: '/fake', run };
  await service.enable();
  const code = await issue('tailnet');
  expect((await post(code, loop())).status).toBe(400);
  // The code is still live, so the panel must not fall back to `locked`.
  expect(service.getStatus().pairing.state).toBe('active');
  expect((await post(code, managed)).status).toBe(200);
});
it('TASK_2026_2468_8d81 a tailnet peer with the preserved Host header pairs a tailnet-scoped code', async () => {
  cli = { path: '/fake', run };
  await service.enable();
  const cursor = log.mock.calls.length;
  const res = await post(await issue('tailnet'), managed);
  expect(res.status).toBe(200);
  expect(refusalStages(cursor)).toEqual([]);
});
it.each([
  ['x-forwarded-for', { 'x-forwarded-for': '100.64.0.2' }],
  [
    'x-forwarded-host and proto',
    { 'x-forwarded-proto': 'https', 'x-forwarded-host': managed },
  ],
  ['tailscale-user-login', { 'tailscale-user-login': 'dev@example.invalid' }],
])(
  'TASK_2026_2468_8d81 a rewritten loopback Host with %s is refused before the pairing endpoint runs',
  async (_name, extra) => {
    cli = { path: '/fake', run };
    await service.enable();
    const code = await issue('tailnet');
    const cursor = log.mock.calls.length;
    const res = await post(code, loop(), extra);
    expect(res.status).toBe(403);
    expect(refusalStages(cursor)).toEqual([]);
    // The code was never attempted, so it still works from the tailnet authority.
    expect((await post(code, managed)).status).toBe(200);
  },
);
it('TASK_2026_2468_8d81 a manual sign-out during the device save refuses the exchange at admission-generation', async () => {
  await service.enable();
  const store = service['devices'];
  const create = store.createDevice.bind(store);
  let release = () => {
    return;
  };
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = () => {
    return;
  };
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  jest.spyOn(store, 'createDevice').mockImplementationOnce(async (input) => {
    const saved = await create(input);
    started();
    await wait;
    return saved;
  });
  const cursor = log.mock.calls.length;
  const exchange = post(await issue());
  await entered;
  const operation = service.signOutAllDevices();
  release();
  const response = await exchange;
  expect(response.status).toBe(400);
  expect(response.body).not.toContain('ptr1.');
  expect(refusalStages(cursor)).toEqual(['admission-generation']);
  await operation;
});
it('TASK_2026_2466_f5f4 rejects an invalid pairing scope at the schema', () => {
  expect(
    RemoteAccessCreatePairingCodeParamsSchema.safeParse({ scope: 'lan' })
      .success,
  ).toBe(false);
  expect(
    RemoteAccessCreatePairingCodeParamsSchema.safeParse({ scope: 'loopback' })
      .success,
  ).toBe(true);
});
it('H8 secrets stay out of logs on malformed traffic and CLI errors', async () => {
  const dummy = 'ptr1.invalidSecret';
  const code = '1234-4567';
  cli = {
    path: '/fake',
    run: async () => ({ exitCode: 1, stderr: dummy + code, stdout: '' }),
  };
  await service.enable();
  await post(code);
  await send('/%70air?token=' + dummy);
  const socket = await open();
  socket.send(JSON.stringify({ type: 'auth', code, token: dummy }));
  await closed(socket, 4401);
  expect(log).toHaveBeenCalled();
  for (const value of [dummy, code])
    expect(JSON.stringify(log.mock.calls)).not.toContain(value);
});
it('H9 binds loopback credentials to the killed instance while preserving tailnet credentials', async () => {
  // Keep one ephemeral TCP endpoint across the crash. Each new HTTP host
  // receives its accepted sockets with the very same Host and Origin.
  const endpoint = createServer((socket) => {
    if (!service['host']?.server.emit('connection', socket)) socket.destroy();
  });
  endpoint.listen(0, '127.0.0.1');
  await once(endpoint, 'listening');
  try {
    const listen = HttpHost.prototype.listen;
    jest.spyOn(HttpHost.prototype, 'listen').mockImplementation(async function (
      this: HttpHost,
      port,
    ) {
      await listen.call(this, port);
      const address = endpoint.address();
      if (!address || typeof address === 'string')
        throw Error('Missing endpoint');
      return address.port;
    });
    await service.enable();
    const host = loop();
    const token = await pair();
    (await login(token)).close();
    await service.setManualOrigin({ origin, exclusiveUse: true });
    // A store saved before the one-device limit can hold a loopback and a
    // tailnet credential together; admit the second here to cover that state.
    const legacy = jest
      .spyOn(DeviceStore.prototype, 'hasBlockingDevice')
      .mockReturnValue(false);
    const remote = await pair(domain);
    legacy.mockRestore();
    await service['host']?.stopAccepting();
    service.closeNow();
    setup();
    jest
      .spyOn(DeviceStore.prototype, 'revokeStaleLoopback')
      .mockRejectedValueOnce(Error());
    await service.start();
    expect(loop()).toBe(host);
    await refused(token);
    expect((await session(remote, domain)).status).toBe(200);
    (await login(remote, domain)).close();
  } finally {
    endpoint.close();
  }
});
it('H13 deletes trust metadata, explicitly enables and signs out before serving again', async () => {
  await service.enable();
  await service.setManualOrigin({ origin, exclusiveUse: true });
  const token = await pair(domain);
  await service.shutdown({ budgetMs: 1000 });
  await rm(join(dir, 'remote-access', 'remote-access.json'));
  setup();
  await service.start();
  expect(service.getStatus().enabled).toBe(false);
  await service.enable();
  expect(service.getStatus().notice?.reason).toBe('trust-metadata-lost');
  await service.setManualOrigin({ origin, exclusiveUse: true });
  await refused(token, domain);
  await pair(domain);
});
it('suspends only new connections after 180 s and restores the same credential', async () => {
  cli = { path: '/fake', run };
  await service.enable();
  const token = await pair(managed);
  const socket = await login(token, managed);
  config = null;
  now += 180001;
  await service.checkExposure();
  expect(service.getStatus().newConnectionsPaused).toBe(true);
  expect((await session(token, managed)).status).toBe(403);
  expect(
    (await send('/ws', 'GET', { ...headers(managed), ...upgrade })).status,
  ).toBe(403);
  expect(socket.readyState).toBe(WebSocket.OPEN);
  config = web(tailnet, local());
  await service.checkExposure();
  expect((await session(token, managed)).status).toBe(200);
  socket.close();
});
it('serializes concurrent pairing, preserves the global pause and reports failed saves', async () => {
  await service.enable();
  const code = await issue();
  expect(
    (await Promise.all([post(code), post(code)])).map((r) => r.status).sort(),
  ).toEqual([200, 400]);
  // One device at a time: sign it out before issuing more codes.
  await service.signOutAllDevices();
  for (let i = 0; i < 2; i++) {
    await issue();
    await Promise.all(Array.from({ length: 5 }, () => post('wrong')));
  }
  expect(await service.createPairingCode()).toEqual({
    ok: false,
    reason: 'paused',
  });
  service.resumePairing();
  jest
    .spyOn(DeviceStore.prototype, 'createDevice')
    .mockRejectedValueOnce(Error());
  expect((await post(await issue())).status).toBe(503);
  expect(service.getStatus().pairing.state).toBe('save-failed');
});
it.each(['cancel', 'disable', 'manual', 'failed bump'])(
  'never returns a token when %s interrupts a device save',
  async (action) => {
    await service.enable();
    const store = service['devices'];
    const create = store.createDevice.bind(store);
    let release = () => {
      return;
    };
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = () => {
      return;
    };
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    jest.spyOn(store, 'createDevice').mockImplementationOnce(async (input) => {
      const saved = await create(input);
      started();
      await wait;
      return saved;
    });
    const exchange = post(await issue());
    await entered;
    const generation = service['admission'].generation;
    if (action === 'failed bump')
      jest.spyOn(store, 'bumpEpoch').mockRejectedValueOnce(Error());
    const operation =
      action === 'cancel'
        ? service.cancelPairingCode()
        : action === 'disable'
          ? service.disable()
          : service.signOutAllDevices();
    if (action === 'disable') {
      expect(service['admission'].generation).toBeGreaterThan(generation);
      expect(service.getStatus().urls.loopback).toBeNull();
    }
    release();
    const response = await exchange;
    expect(response.status).not.toBe(200);
    expect(response.body).not.toContain('ptr1.');
    await operation;
    await store.load();
  },
);
it.each(['clear', 'change', 'detected'])(
  'withdraws manual trust on %s and rejects old credentials over HTTP and WS',
  async (action) => {
    await service.enable();
    await service.setManualOrigin({ origin, exclusiveUse: true });
    const token = await pair(domain);
    const socket = await login(token, domain);
    const closing = closed(socket, 4401, 'revoked');
    if (action === 'detected') {
      cli = { path: '/fake', run };
      config = web(443, local(), '/other');
      await service.checkExposure();
    } else
      await service.setManualOrigin({
        origin: action === 'clear' ? null : 'https://other.ts.net',
        exclusiveUse: true,
      });
    await closing;
    await refused(token);
    expect((await session(token, domain)).status).toBe(403);
  },
);
it('revokes old credentials when the port is held at startup with an ownership record', async () => {
  cli = { path: '/fake', run };
  await service.enable();
  const token = await pair(managed);
  service.closeNow();
  setup();
  cli = null;
  jest
    .spyOn(HttpHost.prototype, 'listen')
    .mockRejectedValueOnce(Error('EADDRINUSE'));
  await service.start();
  expect(service.getStatus().notice?.reason).toBe('port-held');
  await service.enable();
  await refused(token);
});
it('refuses an old token after a failed bump, failed marker clear and successful retry', async () => {
  await service.enable();
  await service.setManualOrigin({ origin, exclusiveUse: true });
  const token = await pair(domain);
  jest.spyOn(service['devices'], 'bumpEpoch').mockRejectedValueOnce(Error());
  expect(await service.signOutAllDevices()).toMatchObject({ ok: false });
  await service.shutdown({ budgetMs: 1000 });
  setup();
  jest.spyOn(service['settings'], 'update').mockRejectedValueOnce(Error());
  expect(await service.enable()).toMatchObject({
    ok: false,
    cause: { kind: 'settings-unreadable' },
  });
  expect(service.getStatus().urls.loopback).toBeNull();
  await service.enable();
  await refused(token, domain);
});

/** Route socket calls through the real method checks and service. */
function remoteAdministration() {
  const methods = new Map<string, (params: unknown) => Promise<unknown>>();
  new RemoteAccessRpcHandlers(
    {
      registerMethod: (name, handler) => {
        methods.set(name, handler as (params: unknown) => Promise<unknown>);
      },
    },
    service,
  ).register();
  let complete!: (value: unknown) => void;
  let fail!: (error: unknown) => void;
  const completed = new Promise((resolve, reject) => {
    complete = resolve;
    fail = reject;
  });
  options.gateway.dispatchRpc = async (call) => {
    try {
      const handler = methods.get(call.method);
      if (!handler) throw new Error('Unregistered method');
      const data = await handler(call.params);
      complete(data);
      return {
        type: 'rpc:response',
        correlationId: call.correlationId,
        success: true,
        data,
      };
    } catch (error) {
      fail(error);
      throw error;
    }
  };
  return completed;
}

it('a device signs out itself and another live device, revoking both tokens', async () => {
  await service.enable();
  const token = await pair();
  const own = await login(token);
  // Pairing admits one device today. Seed a second through the real store to
  // exercise the hub's all-device revocation independently of that limit.
  const devices = service['devices'];
  const cap = jest.spyOn(devices, 'hasBlockingDevice').mockReturnValue(false);
  const host = service['host'];
  if (!host) throw new Error('Missing listener');
  const other = await devices.createDevice({
    label: 'other',
    originKind: 'loopback',
    listenerInstanceId: host.listenerInstanceId,
    epochAtCompare: devices.epoch,
  });
  cap.mockRestore();
  const peer = await login(other.token);
  expect(service.hub.count).toBe(2);
  const completed = remoteAdministration();
  const closing = [closed(own, 4401, 'revoked'), closed(peer, 4401, 'revoked')];
  own.send(
    JSON.stringify({
      type: 'rpc:call',
      payload: {
        method: 'remoteAccess:signOutAllDevices',
        params: {},
        correlationId: 'sign-out',
      },
    }),
  );
  await Promise.all(closing);
  await expect(completed).resolves.toMatchObject({ ok: true });
  expect(service.hub.count).toBe(0);
  await refused(token);
  await refused(other.token);
});

it('a device disables remote access and closes admission with 4410 disabled', async () => {
  await service.enable();
  const token = await pair();
  const socket = await login(token);
  const port = local();
  const completed = remoteAdministration();
  const closing = closed(socket, 4410, 'disabled');
  socket.send(
    JSON.stringify({
      type: 'rpc:call',
      payload: {
        method: 'remoteAccess:disable',
        params: {},
        correlationId: 'disable',
      },
    }),
  );
  await closing;
  await expect(completed).resolves.toMatchObject({ ok: true });
  expect(service.getStatus()).toMatchObject({
    enabled: false,
    state: 'stopped',
  });
  expect(service.hub.count).toBe(0);
  const probe = connect({ host: '127.0.0.1', port });
  try {
    const [error] = await once(probe, 'error');
    expect(error).toMatchObject({ code: 'ECONNREFUSED' });
  } finally {
    probe.destroy();
  }
});
