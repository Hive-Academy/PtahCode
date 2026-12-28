import { RemoteAccessSettingsStore } from '../store/remote-access-settings-store';
import { DeviceStore } from '../store/device-store';
import { HttpHost } from '../http/http-host';
import { RemoteUploadStore } from '../store/remote-upload-store';
import { request } from 'node:http';
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createRemoteAccessService,
  type RemoteAccessOptions,
  type RemoteAccessService,
} from './remote-access.service';
import type {
  TailscaleCli,
  TailscaleCommand,
} from '../tailscale/tailscale-cli';
import type {
  ClaimResult,
  MessageRefs,
  RemoteUploadClaims,
  RemoteUploadStore as BarrelUploadStore,
} from '../../index';
jest.mock('@ptah-extension/rpc-handlers', () => ({
  clientIdReference: () => 'cid#12345678',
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
      [domain + ':' + port]: {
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
        '../../../../../../apps/ptah-electron/src/assets/remote-access',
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

function deferred() {
  let release = () => {
    return;
  };
  const ready = new Promise<void>((done) => {
    release = done;
  });
  return { release, ready };
}
it('does no work while off and refuses root before detection or bind', async () => {
  const interval = jest.spyOn(options.platform.clock, 'setInterval');
  const timer = jest.spyOn(options.platform.clock, 'setTimeout');
  await service.start();
  expect(detectCli).not.toHaveBeenCalled();
  expect(interval).not.toHaveBeenCalled();
  expect(timer).not.toHaveBeenCalled();
  options.platform.isRoot = () => true;
  expect(await service.enable()).toEqual({
    ok: false,
    cause: { kind: 'root' },
  });
  expect(detectCli).not.toHaveBeenCalled();
  options.platform.isRoot = () => false;
  await service.enable();
  // The upload sweep starts with the first bind, then the exposure monitor.
  expect(interval.mock.calls.map((c) => c[1])).toEqual([60000, 60000]);
  expect(service.getStatus().urls.loopback).toBeTruthy();
  await service.disable();
  expect(service.getStatus().urls.loopback).toBeNull();
});
it('preserves both enabled store files across root startup and admin requests', async () => {
  const settings = new RemoteAccessSettingsStore(dir);
  const devices = new DeviceStore(dir, options.platform.clock, () => true);
  await settings.load();
  await settings.update({ enabled: true });
  await devices.load();
  await devices.bumpEpoch('manual');
  const snapshot = () =>
    Promise.all(
      [settings.path, devices.path].map(async (path) => ({
        inode: (await stat(path)).ino,
        content: await readFile(path, 'utf8'),
      })),
    );
  const before = await snapshot();
  options.platform.isRoot = () => true;
  expect(await service.start()).toEqual({ ok: false, cause: { kind: 'root' } });
  expect(await snapshot()).toEqual(before);
  expect(await service.disable()).toMatchObject({ ok: false });
  expect(
    await service.signOutAllDevices({ resetUnreadableStore: true }),
  ).toMatchObject({ ok: false });
  expect(service.getStatus().blockedReason).toBe('root');
  expect(await snapshot()).toEqual(before);
  expect(detectCli).not.toHaveBeenCalled();
});
it('stops before detection on failed marker clear and repeats the saved bump before retry', async () => {
  const store = new RemoteAccessSettingsStore(dir);
  await store.load();
  await store.update({
    enabled: true,
    pendingSignOut: { reason: 'manual', since: now },
  });
  const bump = jest.spyOn(DeviceStore.prototype, 'bumpEpoch');
  jest
    .spyOn(RemoteAccessSettingsStore.prototype, 'update')
    .mockRejectedValueOnce(Error());
  expect(await service.start()).toMatchObject({
    ok: false,
    cause: { kind: 'settings-unreadable' },
  });
  expect(detectCli).not.toHaveBeenCalled();
  expect(service.getStatus().urls).toEqual({ loopback: null, tailnet: null });
  await store.load();
  expect(store.current.pendingSignOut).toBeTruthy();
  expect(await service.enable()).toEqual({ ok: true });
  expect(bump).toHaveBeenCalledTimes(2);
  await store.load();
  expect(store.current.pendingSignOut).toBeNull();
});
it.each([false, true])(
  'keeps deny-all after a failed bump, settings failure=%s',
  async (double) => {
    await service.enable();
    jest
      .spyOn(DeviceStore.prototype, 'bumpEpoch')
      .mockRejectedValueOnce(Error());
    if (double)
      jest
        .spyOn(RemoteAccessSettingsStore.prototype, 'update')
        .mockRejectedValueOnce(Error());
    expect(await service.signOutAllDevices()).toEqual({
      ok: false,
      cause: double ? 'signout-and-settings-not-saved' : 'signout-not-saved',
    });
    expect(service.getStatus().enabled).toBe(false);
    expect(await service.enable()).toMatchObject({ ok: false });
    if (!double) {
      const store = new RemoteAccessSettingsStore(dir);
      await store.load();
      expect(store.current.pendingSignOut?.reason).toBe('manual');
    }
  },
);
it('requires explicit reset of corrupt device data', async () => {
  await service.enable();
  await service.disable();
  await writeFile(join(dir, 'remote-access', 'devices.json'), '{');
  setup();
  expect(await service.enable()).toMatchObject({
    ok: false,
    cause: { kind: 'store-unreadable' },
  });
  expect(await service.signOutAllDevices()).toEqual({
    ok: false,
    cause: 'signout-not-saved',
  });
  expect(
    await service.signOutAllDevices({ resetUnreadableStore: true }),
  ).toEqual({ ok: true });
  expect(await service.enable()).toEqual({ ok: true });
});
it('distinguishes a failed manual bind from an automatic transition to off', async () => {
  const bump = jest.spyOn(DeviceStore.prototype, 'bumpEpoch');
  jest
    .spyOn(HttpHost.prototype, 'listen')
    .mockRejectedValueOnce(Error('EADDRINUSE'));
  expect(await service.enable()).toMatchObject({
    ok: false,
    cause: { kind: 'port-in-use' },
  });
  expect(bump).not.toHaveBeenCalled();
  await service.enable();
  await service.shutdown({ budgetMs: 100 });
  setup();
  jest
    .spyOn(HttpHost.prototype, 'listen')
    .mockRejectedValueOnce(Error('EADDRINUSE'));
  await service.start();
  expect(bump).toHaveBeenCalledWith('port-held');
  expect(service.getStatus().enabled).toBe(false);
});
it.each([false, true])(
  'latches delayed Funnel across manual sign-out, still pending=%s',
  async (pending) => {
    await service.enable();
    await service.setManualOrigin({ origin, exclusiveUse: true });
    const entered = deferred(),
      read = deferred(),
      save = deferred();
    cli = {
      path: '/fake',
      async run(command) {
        if (command.kind === 'serve-status') {
          entered.release();
          await read.ready;
        }
        return run(command);
      },
    };
    config = funnel;
    dns = null;
    const tick = service.checkExposure();
    await entered.ready;
    if (pending)
      jest
        .spyOn(DeviceStore.prototype, 'bumpEpoch')
        .mockImplementationOnce(() => save.ready);
    const signout = service.signOutAllDevices();
    if (!pending) await signout;
    read.release();
    await tick;
    save.release();
    await signout;
    expect(service.getStatus()).toMatchObject({
      state: 'blocked',
      blockedReason: 'funnel-ptah-port',
      enabled: false,
      urls: { tailnet: null, loopback: null },
    });
    expect(service['funnelStopLatched']).toBe(true);
  },
);
it('ignores a result for a different listener and stale non-Funnel evidence', async () => {
  await service.enable();
  const entered = deferred(),
    read = deferred();
  cli = {
    path: '/fake',
    async run(command) {
      if (command.kind === 'serve-status') {
        entered.release();
        await read.ready;
      }
      return run(command);
    },
  };
  config = web(tailnet, 9999);
  const tick = service.checkExposure();
  await entered.ready;
  await service.signOutAllDevices();
  read.release();
  await tick;
  expect(service.getStatus().conflict).toBeNull();
  expect(service.getStatus().notice?.reason).toBe('manual');
});
it.each([
  { startup: true, name: domain },
  { startup: true, name: null },
  { startup: false, name: domain },
  { startup: false, name: null },
])(
  'prioritizes port conflict over a passing manual origin with DNS $name at startup=$startup',
  async ({ startup, name }) => {
    await service.enable();
    await service.setManualOrigin({ origin, exclusiveUse: true });
    if (startup) {
      await service.shutdown({ budgetMs: 100 });
      setup();
    }
    cli = { path: '/fake', run };
    dns = name;
    const manual = web(443, startup ? 47821 : local());
    config = {
      ...manual,
      TCP: { ...manual.TCP, [tailnet]: { TCPForward: '127.0.0.1:9999' } },
    };
    if (startup) await service.start();
    else await service.checkExposure();
    expect(service.getStatus()).toMatchObject({
      conflict: { port: tailnet },
      notice: { reason: 'foreign-handler' },
      urls: { tailnet: null },
    });
  },
);
it.each([true, false])(
  'persists manual withdrawal despite an unknown Funnel target at startup=%s and does not re-admit without CLI',
  async (startup) => {
    await service.enable();
    await service.setManualOrigin({ origin, exclusiveUse: true });
    if (startup) {
      await service.shutdown({ budgetMs: 1000 });
      setup();
    }
    cli = { path: '/fake', run };
    const manual = web(443, startup ? 47821 : local(), '/x');
    config = {
      ...manual,
      Web: {
        ...manual.Web,
        'other.ts.net:9999': { Handlers: { '/': { Proxy: 'unrecognized' } } },
      },
      AllowFunnel: { 'other.ts.net:9999': true },
    };
    if (startup) await service.start();
    else await service.checkExposure();
    expect(service.getStatus()).toMatchObject({
      manual: { exclusiveConfirmed: false },
      notice: { reason: 'manual-origin-changed' },
    });
    await service.shutdown({ budgetMs: 100 });
    setup();
    cli = null;
    await service.start();
    expect(service.getStatus().urls.tailnet).toBeNull();
    expect(
      await service.setManualOrigin({ origin, exclusiveUse: true }),
    ).toEqual({ ok: true });
  },
);
it('holds a manual origin through unreadable status until a fresh pass without signing out', async () => {
  await service.enable();
  await service.setManualOrigin({ origin, exclusiveUse: true });
  const epoch = service['devices'].epoch;
  cli = { path: '/fake', run };
  const manual = web(443, local());
  config = {
    ...manual,
    Web: {
      ...manual.Web,
      'other.ts.net:9999': { Handlers: { '/': { Proxy: 'unrecognized' } } },
    },
    AllowFunnel: { 'other.ts.net:9999': true },
  };
  await service.checkExposure();
  expect(service.getStatus().urls.tailnet).toBeNull();
  config = null;
  await service.checkExposure();
  expect(service.getStatus().urls.tailnet).toBeNull();
  config = manual;
  await service.checkExposure();
  expect(service.getStatus().urls.tailnet).toBe(origin);
  expect(service['devices'].epoch).toBe(epoch);
});
it('refuses a readable foreign manual path without saving confirmation', async () => {
  await service.enable();
  cli = { path: '/fake', run };
  config = web(443, local(), '/foreign');
  expect(await service.setManualOrigin({ origin, exclusiveUse: true })).toEqual(
    { ok: false, reason: 'not-exclusive' },
  );
  expect(service.getStatus().manual.origin).toBeNull();
});
it('suppresses rewritten Host without applying a mapping', async () => {
  cli = { path: '/fake', run };
  options.serveHostHeader = 'rewritten';
  setup();
  await service.enable();
  expect(service.getStatus()).toMatchObject({
    hostRewritten: true,
    urls: { tailnet: null },
  });
  expect(calls).not.toContain('serve-add');
  expect(await service.createPairingCode()).toMatchObject({ kind: 'loopback' });
});
it('offers the managed tailnet path on a release instance with the measured Host header', async () => {
  cli = { path: '/fake', run };
  options = {
    ...options,
    platform: { ...options.platform, isDevInstance: false },
  };
  setup();
  await service.enable();
  expect(service.getStatus()).toMatchObject({
    hostRewritten: false,
    // A release instance serves on the packaged tailnet port.
    urls: { tailnet: 'https://node.ts.net:47812' },
  });
  expect(calls).toContain('serve-add');
});
it.each(['managed', 'manual'])(
  'refreshes %s trust without rewriting unchanged settings',
  async (mode) => {
    if (mode === 'managed') cli = { path: '/fake', run };
    await service.enable();
    if (mode === 'manual') {
      await service.setManualOrigin({ origin, exclusiveUse: true });
      cli = { path: '/fake', run };
      config = web(443, local());
    }
    const url = mode === 'managed' ? 'https://' + managed : origin;
    expect(service.getStatus().urls.tailnet).toBe(url);
    const update = jest.spyOn(RemoteAccessSettingsStore.prototype, 'update');
    for (let i = 0; i < 4; i++) {
      now += 60_000;
      await service.checkExposure();
      expect(service.getStatus().urls.tailnet).toBe(url);
    }
    expect(update).not.toHaveBeenCalled();
  },
);
it.each([
  { reason: 'check-unknown', next: null },
  { reason: 'not-exclusive', next: {} },
])(
  'retires the active code before a $reason replacement check',
  async ({ reason, next }) => {
    cli = { path: '/fake', run };
    await service.enable();
    expect(await service.createPairingCode()).toMatchObject({ ok: true });
    expect(service['manager'].active).not.toBeNull();
    config = next;
    const replacement = service.createPairingCode();
    expect(service['manager'].active).toBeNull();
    expect(await replacement).toEqual({ ok: false, reason });
    expect(service.getStatus().pairing).toMatchObject({
      state: 'canceled',
      canceledBy: 'replaced',
    });
  },
);
it('allows immediate pairing retries until the device confirms', async () => {
  await service.enable();
  const devices = service['devices'];
  const { record } = await devices.createDevice({
    label: 'phone',
    originKind: 'tailnet',
    listenerInstanceId: null,
    epochAtCompare: devices.epoch,
  });
  expect(await service.createPairingCode()).toMatchObject({ ok: true });
  await devices.confirmDevice(record.deviceId);
  expect(await service.createPairingCode()).toEqual({
    ok: false,
    reason: 'already-paired',
  });
  expect(service['manager'].active).toBeNull();
});
it('reports not-running, not already-paired, when a live device survives a failed revoke', async () => {
  cli = { path: '/fake', run };
  await service.enable();
  const devices = service['devices'];
  await devices.createDevice({
    label: 'phone',
    originKind: 'tailnet',
    listenerInstanceId: null,
    epochAtCompare: devices.epoch,
  });
  jest.spyOn(devices, 'bumpEpoch').mockRejectedValueOnce(Error());
  await service.disable();
  expect(service['admission'].denyAll).toBe(true);
  expect(await service.createPairingCode()).toEqual({
    ok: false,
    reason: 'not-running',
  });
});
it('rechecks before issuance and revokes when a managed mapping disappears', async () => {
  cli = { path: '/fake', run };
  await service.enable();
  expect(service.getStatus().urls.tailnet).toBe('https://' + managed);
  config = null;
  expect(await service.createPairingCode()).toEqual({
    ok: false,
    reason: 'check-unknown',
  });
  config = {};
  expect(await service.createPairingCode()).toEqual({
    ok: false,
    reason: 'not-exclusive',
  });
  expect(service.getStatus().notice?.reason).toBe('origin-changed');
});
it('TASK_2026_2466_f5f4 refuses an explicit loopback scope while new connections are paused', async () => {
  cli = { path: '/fake', run };
  await service.enable();
  expect(service.getStatus().urls.tailnet).toBe('https://' + managed);
  config = null;
  now += 180_001;
  await service.checkExposure();
  expect(service.getStatus().newConnectionsPaused).toBe(true);
  expect(await service.createPairingCode({ scope: 'loopback' })).toEqual({
    ok: false,
    reason: 'check-unknown',
  });
});
it('TASK_2026_2466_f5f4 refuses an explicit loopback scope while a manual origin is unconfirmed', async () => {
  await service.enable();
  await service.setManualOrigin({ origin, exclusiveUse: true });
  cli = { path: '/fake', run };
  const manual = web(443, local(), '/x');
  config = {
    ...manual,
    Web: {
      ...manual.Web,
      'other.ts.net:9999': { Handlers: { '/': { Proxy: 'unrecognized' } } },
    },
    AllowFunnel: { 'other.ts.net:9999': true },
  };
  await service.checkExposure();
  expect(service.getStatus().manual.exclusiveConfirmed).toBe(false);
  expect(await service.createPairingCode({ scope: 'loopback' })).toEqual({
    ok: false,
    reason: 'manual-unconfirmed',
  });
});
it('checks DNS history even when serve status is unavailable', async () => {
  cli = { path: '/fake', run };
  await service.enable();
  dns = 'new.ts.net';
  config = null;
  await service.checkExposure();
  expect(service.getStatus()).toMatchObject({
    notice: { reason: 'origin-changed' },
    urls: { tailnet: null },
  });
});
it('cleans only an owned mapping while off and retains an unresolved record on mismatch', async () => {
  cli = { path: '/fake', run };
  await service.enable();
  service.closeNow();
  await service['settings'].update({ enabled: false });
  const mapping = config;
  config = web(tailnet, 9999);
  calls.length = 0;
  setup();
  await service.start();
  expect(calls).toEqual(['version', 'serve-status']);
  expect(service.getStatus()).toMatchObject({
    state: 'exposure-unresolved',
    exposure: { whileOff: true },
    removal: { kind: 'removal-skipped', reason: 'mapping-changed' },
  });
  config = mapping;
  calls.length = 0;
  setup();
  await service.start();
  expect(calls).toEqual([
    'version',
    'serve-status',
    'serve-off',
    'serve-status',
  ]);
  expect(service['settings'].current.ownership).toBeNull();
});
it('keeps the permission cause of a refused add until a retry succeeds', async () => {
  let refuse = true;
  cli = {
    path: '/fake',
    async run(command) {
      if (command.kind !== 'serve-add' || !refuse) return run(command);
      return { exitCode: 1, stdout: '', stderr: 'Access denied' };
    },
  };
  const denied = {
    state: 'local-only',
    exposure: null,
    removal: null,
    tailscale: { state: 'permission-denied' },
  };
  await service.enable();
  expect(service.getStatus()).toMatchObject(denied);
  expect(service['settings'].current.ownership).toBeNull();
  await service.checkExposure();
  expect(service.getStatus()).toMatchObject(denied);
  expect(log.mock.calls.join()).not.toContain('mapping-removed');
  await service.disable();
  refuse = false;
  await service.enable();
  expect(service.getStatus()).toMatchObject({
    state: 'tailnet-available',
    tailscale: { state: 'ready' },
  });
});
it('keeps the permission cause when a sign-out interrupts the refused add', async () => {
  cli = {
    path: '/fake',
    async run(command) {
      if (command.kind !== 'serve-add') return run(command);
      await service.signOutAllDevices();
      return { exitCode: 1, stdout: '', stderr: 'Access denied' };
    },
  };
  await service.enable();
  // The published view shows the cause at once, not after the next monitor tick.
  expect(service.getStatus().tailscale.state).toBe('permission-denied');
  await service.checkExposure();
  expect(service.getStatus().tailscale.state).toBe('permission-denied');
});
it('never reuses a confirmed manual origin if its withdrawal cannot be saved', async () => {
  await service.enable();
  await service.setManualOrigin({ origin, exclusiveUse: true });
  cli = { path: '/fake', run };
  config = web(443, local(), '/x');
  jest.spyOn(service['settings'], 'update').mockRejectedValueOnce(Error());
  await service.checkExposure();
  expect(service['admission'].denyAll).toBe(true);
  expect(service.getStatus().enabled).toBe(false);
  expect(service['settings'].current.manualOrigin).toBeNull();
});
it('retains Host suppression for matching versions and clears it on upgrade', async () => {
  const settings = new RemoteAccessSettingsStore(dir);
  await settings.load();
  await settings.update({
    hostObservation: {
      result: 'rewritten',
      appVersion: '1',
      tailscaleVersion: '1.60.0',
      at: now,
    },
  });
  options.appVersion = '1';
  cli = { path: '/fake', run };
  setup();
  await service.enable();
  expect(service.getStatus().hostRewritten).toBe(true);
  await service.shutdown({ budgetMs: 1000 });
  cli = {
    path: '/fake',
    async run(command) {
      const result = await run(command);
      return command.kind === 'version'
        ? { ...result, stdout: '1.62.0' }
        : result;
    },
  };
  setup();
  await service.start();
  expect(service.getStatus().hostRewritten).toBe(false);
  await settings.load();
  expect(settings.current.hostObservation).toBeNull();
});
it.each([true, false])(
  'manual to managed compares authority before admission, equal=%s',
  async (equal) => {
    cli = { path: '/fake', run };
    await service.enable();
    const manual = equal ? 'https://' + managed : origin;
    const owned = web(tailnet, local());
    const alternate = web(443, local());
    config = equal
      ? owned
      : {
          TCP: { ...owned.TCP, ...alternate.TCP },
          Web: { ...owned.Web, ...alternate.Web },
        };
    expect(
      await service.setManualOrigin({ origin: manual, exclusiveUse: true }),
    ).toEqual({ ok: true });
    const epoch = service['devices'].epoch;
    await service.checkExposure();
    expect(service.getStatus().mode).toBe('managed');
    expect(service['devices'].epoch).toBe(epoch + (equal ? 0 : 1));
  },
);
it('keeps the previous listener Funnel result from stopping a new bind', async () => {
  await service.enable();
  const previous = service['host']?.listenerInstanceId ?? null;
  await service.disable();
  await service.enable();
  service['observeFunnel']({
    ...service['listener'],
    listenerInstanceId: previous,
    funnel: { kind: 'funnel', target: 'ptah-port', funnelPort: tailnet },
    decision: 'blocked',
    configured: { kind: 'unknown' },
    manual: null,
    discovered: null,
    unverifiable: [],
    provenConflicts: [],
  });
  expect(service.getStatus().enabled).toBe(true);
});

describe('TASK_2026_2466_f5f4 upload store lifecycle', () => {
  const uploadsRoot = () => join(dir, 'remote-access', 'uploads');
  async function present(path: string) {
    return stat(path).then(
      () => true,
      () => false,
    );
  }
  async function reserveFile() {
    const store = service['uploads'];
    const reserved = store.reserve(store.deviceRef('phone'), {
      kind: 'file',
      contentLength: 3,
    });
    if (!reserved.ok) throw Error('reserve refused: ' + reserved.reason);
    await mkdir(reserved.dir, { recursive: true });
    await writeFile(reserved.path, 'abc');
    return { store, ...reserved };
  }
  function postUpload() {
    const authority = '127.0.0.1:' + local();
    return new Promise<number>((done, fail) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: local(),
          method: 'POST',
          path: '/api/upload',
          agent: false,
          headers: {
            host: authority,
            origin: 'http://' + authority,
            'x-ptah-upload-kind': 'file',
            'content-length': '3',
          },
        },
        (res) => {
          res.resume();
          done(res.statusCode ?? 0);
        },
      );
      req.on('error', fail);
      req.end('abc');
    });
  }

  it('wipes the uploads root once per service start, not while off or on a rebind', async () => {
    const start = jest.spyOn(RemoteUploadStore.prototype, 'start');
    const stale = join(uploadsRoot(), 'stale-device');
    await mkdir(stale, { recursive: true });
    await writeFile(join(stale, 'left.bin'), 'x');
    await service.start();
    expect(start).not.toHaveBeenCalled();
    expect(await present(stale)).toBe(true);
    expect(await service.enable()).toEqual({ ok: true });
    expect(start).toHaveBeenCalledTimes(1);
    expect(await present(uploadsRoot())).toBe(false);
    await mkdir(stale, { recursive: true });
    await service.disable();
    expect(await service.enable()).toEqual({ ok: true });
    expect(start).toHaveBeenCalledTimes(1);
    expect(await present(stale)).toBe(true);
  });

  it.each([false, true])(
    'wipes an earlier process uploads root on a sign-out before the first start, reset=%s',
    async (reset) => {
      const start = jest.spyOn(service['uploads'], 'start');
      const stale = join(uploadsRoot(), 'stale-device');
      await mkdir(stale, { recursive: true });
      await writeFile(join(stale, 'left.bin'), 'x');
      if (reset)
        await writeFile(join(dir, 'remote-access', 'devices.json'), '{');
      expect(
        await service.signOutAllDevices({ resetUnreadableStore: reset }),
      ).toEqual({ ok: true });
      expect(start).toHaveBeenCalledTimes(1);
      expect(await present(uploadsRoot())).toBe(false);
      // The sign-out started the store: the first enable does not wipe again.
      expect(await service.enable()).toEqual({ ok: true });
      expect(start).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps a sign-out pending while another caller initial uploads wipe is paused', async () => {
    const uploads = service['uploads'];
    const realStart = uploads.start.bind(uploads);
    const entered = deferred(),
      wipe = deferred(),
      trusted = deferred();
    const start = jest
      .spyOn(uploads, 'start')
      .mockImplementationOnce(async () => {
        entered.release();
        await wipe.ready;
        return realStart();
      });
    const realBump = DeviceStore.prototype.bumpEpoch;
    jest
      .spyOn(DeviceStore.prototype, 'bumpEpoch')
      .mockImplementationOnce(async function (this: DeviceStore, ...args) {
        const result = await realBump.apply(this, args);
        trusted.release();
        return result;
      });
    const enabled = service.enable();
    await entered.ready;
    let settled = false;
    const signout = service.signOutAllDevices().then((result) => {
      settled = true;
      return result;
    });
    await trusted.ready;
    for (let i = 0; i < 10; i++)
      await new Promise<void>((done) => setImmediate(done));
    expect(settled).toBe(false);
    wipe.release();
    expect(await signout).toEqual({ ok: true });
    await enabled;
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('keeps a sign-out whose uploads wipe fails, and retries the wipe on enable', async () => {
    const start = jest
      .spyOn(service['uploads'], 'start')
      .mockRejectedValueOnce(Error('EACCES'));
    expect(await service.signOutAllDevices()).toEqual({ ok: true });
    expect(await service.enable()).toEqual({ ok: true });
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('refuses to bind when the uploads root wipe fails, and retries it on the next enable', async () => {
    const start = jest
      .spyOn(service['uploads'], 'start')
      .mockRejectedValueOnce(Error('EACCES'));
    const listen = jest.spyOn(HttpHost.prototype, 'listen');
    expect(await service.enable()).toEqual({
      ok: false,
      cause: { kind: 'uploads-unreadable', path: uploadsRoot() },
    });
    expect(listen).not.toHaveBeenCalled();
    expect(service.getStatus().enabled).toBe(false);
    expect(service.getStatus().urls.loopback).toBeNull();
    expect(await service.enable()).toEqual({ ok: true });
    expect(start).toHaveBeenCalledTimes(2);
    expect(listen).toHaveBeenCalledTimes(1);
  });

  it('stops the upload sweep when the service shuts down', async () => {
    await service.enable();
    const stop = jest.spyOn(RemoteUploadStore.prototype, 'stop');
    const clear = jest.spyOn(options.platform.clock, 'clearInterval');
    await service.shutdown({ budgetMs: 1000 });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalled();
  });

  it('keeps the upload sweep across a host stop that is not a shutdown', async () => {
    await service.enable();
    const stop = jest.spyOn(RemoteUploadStore.prototype, 'stop');
    await service.disable();
    expect(stop).not.toHaveBeenCalled();
  });

  it.each(['manual', 'remote-access-off'] as const)(
    'revokes every upload before the %s trust write and deletes its directory',
    async (reason) => {
      expect(await service.enable()).toEqual({ ok: true });
      const upload = await reserveFile();
      const revokeAll = jest.spyOn(RemoteUploadStore.prototype, 'revokeAll');
      const bump = jest.spyOn(DeviceStore.prototype, 'bumpEpoch');
      expect(
        await (reason === 'manual'
          ? service.signOutAllDevices()
          : service.disable()),
      ).toEqual({ ok: true });
      expect(revokeAll).toHaveBeenCalledTimes(1);
      expect(bump).toHaveBeenCalledWith(reason);
      expect(revokeAll.mock.invocationCallOrder[0]).toBeLessThan(
        bump.mock.invocationCallOrder[0],
      );
      expect(upload.store.publish(upload.uploadId, { size: 3 })).toEqual({
        ok: false,
        reason: 'revoked',
      });
      expect(await present(upload.dir)).toBe(false);
    },
  );

  it('revokes every upload when an unreadable device store is reset', async () => {
    await mkdir(join(dir, 'remote-access'), { recursive: true });
    await writeFile(join(dir, 'remote-access', 'devices.json'), '{');
    const revokeAll = jest.spyOn(RemoteUploadStore.prototype, 'revokeAll');
    const reset = jest.spyOn(DeviceStore.prototype, 'resetUnreadable');
    expect(
      await service.signOutAllDevices({ resetUnreadableStore: true }),
    ).toEqual({ ok: true });
    expect(revokeAll).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('routes RT-06 to the service upload store instead of answering 503', async () => {
    expect(await service.enable()).toEqual({ ok: true });
    // No bearer: the store-backed endpoint refuses with 401; without a store it is 503.
    expect(await postUpload()).toBe(401);
  });

  it('exposes only the message-bound claim surface through the barrel types', async () => {
    const claims: RemoteUploadClaims = service.uploadClaims;
    const refs: MessageRefs = { files: ['missing'], images: [] };
    const result: ClaimResult = claims.claimMessage(
      claims.deviceRef('phone'),
      refs,
    );
    expect(result).toEqual({ ok: false, reason: 'missing' });
    const store: BarrelUploadStore = service['uploads'];
    expect(claims).toBe(store);
    // @ts-expect-error reservation stays with the RT-06 endpoint.
    expect(claims.reserve).toBeDefined();
  });
});
