import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  chromium,
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import {
  launchIsolated,
  rpc,
  seedWorkspace,
  type IsolatedElectronContext,
  type SeededRemoteWorkspace,
} from '../support/remote-client';
import { FaultProxy } from './fault-proxy';

/*
 * Measures how two pages of one paired browser share the single device
 * connection (`connectOrYield` in remote-access/bridge.js). Two real pages in
 * one context, so the BroadcastChannel is Chromium's own. Run only via
 * `bash apps/ptah-electron-e2e/scripts/run-remote-continuity.sh hidden-peers.measure.ts`.
 *
 * "Hidden" is emulated: only `document.visibilityState` and `document.hidden`
 * change. Chromium does not throttle the timers of these pages, as it does in
 * a real background tab.
 */

const OUT_FILE = path.resolve(
  __dirname,
  '../../../../.ptah/tmp/hidden-peers-results.json',
);
const PROXY_PORT = Number(process.env['PTAH_CONTINUITY_PROXY_PORT'] ?? 47899);
/** Second proxy hop of case 5: only the links that use it can go dead. */
const RELAY_PORT = PROXY_PORT + 1;
const OPENED_ELSEWHERE = 4411;
const ELSEWHERE_TITLE = 'Opened on another tab or device';
const YIELD_WATCH_MS = 5_000;
/** The 30 s wait, both asks (550 + 100 ms) and time for the connection itself. */
const TAKEOVER_LIMIT_MS = 33_000;
const RACE_RUNS = 10;
/** Time for both pages to load before the barrier releases them together. */
const BARRIER_LEAD_MS = 5_000;

interface ProbeEvent {
  t: number;
  type: string;
  code?: number;
  waitedMs?: number;
}
interface ProbeSnapshot {
  events: ProbeEvent[];
  live: boolean;
  overlay: string | null;
}
type Row = Record<string, string | number | boolean | null>;

const rows: Row[] = [];
let seed: SeededRemoteWorkspace | undefined;
let host: IsolatedElectronContext | undefined;
let proxy: FaultProxy | undefined;
let relay: FaultProxy | undefined;
let hostPort = 0;
let browser: Browser | undefined;
let context: BrowserContext | undefined;

/** Runs before bridge.js: emulates visibility and records socket and channel traffic. */
function probeInit(options: {
  hidden: boolean;
  releaseAt: number | null;
  failFirst: boolean;
}): void {
  const events: ProbeEvent[] = [];
  let awaitingFirstFailure = options.failFirst;
  let isLive = (): boolean => false;
  const log = (type: string, data: Partial<ProbeEvent> = {}): void => {
    events.push({ t: Date.now(), type, ...data });
  };
  (window as unknown as { __peers: () => ProbeSnapshot }).__peers = () => {
    const overlay = document.getElementById('ptah-remote-overlay');
    return {
      events,
      live: isLive(),
      overlay:
        overlay && !overlay.hidden
          ? (document.getElementById('ptah-ro-title')?.textContent ?? '')
          : null,
    };
  };

  if (options.hidden) {
    Object.defineProperty(Document.prototype, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    Object.defineProperty(Document.prototype, 'hidden', {
      configurable: true,
      get: () => true,
    });
  }

  const NativeSocket = window.WebSocket;
  window.WebSocket = class extends NativeSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      // Port 9 (discard) is closed: a blocked page cannot open a new link.
      const blocked = (window as unknown as { __blockSockets?: boolean })
        .__blockSockets;
      super(blocked ? 'ws://127.0.0.1:9/' : url, protocols);
      log('ws-new');
      this.addEventListener('close', (e) => {
        awaitingFirstFailure = false;
        log('ws-close', { code: e.code });
      });
      this.addEventListener('message', (e) => {
        if (typeof e.data !== 'string' || e.data.length > 200_000) return;
        if (!e.data.includes('"auth:ok"')) return;
        if ((JSON.parse(e.data) as { type?: unknown }).type !== 'auth:ok')
          return;
        isLive = () => this.readyState === WebSocket.OPEN;
        log('ws-auth');
      });
    }
    override send(data: Parameters<WebSocket['send']>[0]): void {
      if (typeof data === 'string' && /^\{"type":"[^"]*ping"/.test(data))
        log('sent-ping');
      super.send(data);
    }
  };

  const NativeChannel = window.BroadcastChannel;
  window.BroadcastChannel = class extends NativeChannel {
    constructor(name: string) {
      super(name);
      if (name !== 'ptah-remote-page') return;
      this.addEventListener('message', (e) =>
        log(`got-${String((e.data as { t?: unknown }).t)}`),
      );
      // The bridge opens the channel just before its first ask: hold both pages here.
      const arrivedAt = Date.now();
      while (options.releaseAt !== null && Date.now() < options.releaseAt);
      log('channel', { waitedMs: Date.now() - arrivedAt });
    }
    override postMessage(message: unknown): void {
      // In 4b both pages must attempt a socket before either can yield. Restore
      // normal peer traffic on the first close, before the bridge retries.
      if (this.name === 'ptah-remote-page' && awaitingFirstFailure) return;
      log(`sent-${String((message as { t?: unknown }).t)}`);
      super.postMessage(message);
    }
  };
}

function snapshot(page: Page): Promise<ProbeSnapshot> {
  return page.evaluate(() =>
    (window as unknown as { __peers: () => ProbeSnapshot }).__peers(),
  );
}

function count(s: ProbeSnapshot, type: string, code?: number): number {
  return s.events.filter(
    (e) => e.type === type && (code === undefined || e.code === code),
  ).length;
}

function firstAfter(
  s: ProbeSnapshot,
  type: string,
  since: number,
): number | null {
  return s.events.find((e) => e.type === type && e.t >= since)?.t ?? null;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** Poll until `done` holds, or return the last snapshots at the limit. */
async function watch(
  pages: Page[],
  limitMs: number,
  done: (snapshots: ProbeSnapshot[]) => boolean,
): Promise<ProbeSnapshot[]> {
  const end = Date.now() + limitMs;
  for (;;) {
    const snapshots = await Promise.all(pages.map(snapshot));
    if (done(snapshots) || Date.now() >= end) return snapshots;
    await sleep(50);
  }
}

async function openPage(
  hidden: boolean,
  releaseAt: number | null = null,
  failFirst = false,
): Promise<Page> {
  if (!context || !proxy) throw new Error('browser not started');
  const page = await context.newPage();
  await page.addInitScript(probeInit, { hidden, releaseAt, failFirst });
  await page.goto(`${proxy.origin}/`, { waitUntil: 'commit' });
  return page;
}

async function openLive(hidden: boolean): Promise<Page> {
  const page = await openPage(hidden);
  const [s] = await watch([page], 30_000, ([p]) => p.live);
  expect(s.live, `page did not connect: ${JSON.stringify(s)}`).toBe(true);
  return page;
}

function record(row: Row): void {
  rows.push(row);
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(rows, null, 2));
  console.log(`HIDDEN_PEERS ${JSON.stringify(row)}`);
}

async function pairContext(win: Page, origin: string): Promise<void> {
  const reply = await rpc<{ code?: string; pairingCode?: { code?: string } }>(
    win,
    'remoteAccess:createPairingCode',
    { scope: 'loopback' },
  );
  const code = reply.data?.code ?? reply.data?.pairingCode?.code;
  if (!code) throw new Error(`no pairing code: ${JSON.stringify(reply)}`);
  if (!context) throw new Error('browser not started');
  const page = await context.newPage();
  await page.goto(`${origin}/pair`);
  await page.fill('#pair-code', code);
  await page.click('#pair-submit');
  const openLink = page.locator('#pair-open');
  await Promise.race([
    page.waitForSelector('ptah-electron-shell', { timeout: 60_000 }),
    openLink
      .waitFor({ state: 'visible', timeout: 60_000 })
      .then(() => openLink.click()),
  ]).catch(() => undefined);
  await page.waitForSelector('ptah-electron-shell', { timeout: 90_000 });
  await page.close();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  if (process.env['PTAH_MOBILE_GUARD_SANDBOX'] !== '1') {
    throw new Error(
      'Run via apps/ptah-electron-e2e/scripts/run-remote-continuity.sh',
    );
  }
  seed = seedWorkspace();
  host = await launchIsolated(seed);
  const enabled = await rpc<{ ok?: boolean }>(host.win, 'remoteAccess:enable');
  const status = await rpc<{
    ports?: { local?: number };
    exposure?: unknown;
    state?: string;
    urls?: { tailnet?: string | null };
  }>(host.win, 'remoteAccess:getStatus');
  const port = status.data?.ports?.local;
  if (
    enabled.data?.ok !== true ||
    status.data?.state !== 'local-only' ||
    (status.data.exposure ?? null) !== null ||
    (status.data.urls?.tailnet ?? null) !== null ||
    !port
  ) {
    throw new Error(`not a loopback-only host: ${JSON.stringify(status)}`);
  }
  proxy = new FaultProxy({ listenPort: PROXY_PORT, targetPort: port });
  await proxy.start();
  hostPort = port;
  relay = new FaultProxy({ listenPort: RELAY_PORT, targetPort: port });
  await relay.start();
  browser = await chromium.launch();
  console.log(`HIDDEN_PEERS chromium ${browser.version()}`);
  context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  await pairContext(host.win, proxy.origin);
});

test.afterEach(async () => {
  proxy?.setMode('normal');
  await Promise.all((context?.pages() ?? []).map((page) => page.close()));
  proxy?.setTarget(hostPort);
  relay?.setMode('normal');
});

test.afterAll(async () => {
  console.table(rows);
  await browser?.close().catch(() => undefined);
  await host?.app.close().catch(() => undefined);
  await proxy?.stop().catch(() => undefined);
  await relay?.stop().catch(() => undefined);
  seed?.cleanup();
});

// The live page closes at different points of the hidden page's 30 s wait.
for (const closeAfterMs of [YIELD_WATCH_MS, 20_000, 32_000]) {
  test(`case 1+2: hidden page yields, then takes over (close after ${closeAfterMs} ms)`, async () => {
    const visible = await openLive(false);
    const openedAt = Date.now();
    const hidden = await openPage(true);
    await sleep(openedAt + closeAfterMs - Date.now());
    const [a, b] = await Promise.all([snapshot(visible), snapshot(hidden)]);
    const yields = b.events.filter((e) => e.type === 'got-here');
    const firstAsk = firstAfter(b, 'sent-ask', 0);
    record({
      case: '1 yield',
      watchedMs: Date.now() - openedAt,
      aLive: a.live,
      aCloses: count(a, 'ws-close'),
      a4411: count(a, 'ws-close', OPENED_ELSEWHERE),
      bSockets: count(b, 'ws-new'),
      bAsks: count(b, 'sent-ask'),
      bAnswers: yields.length,
      firstAnswerMs:
        yields[0] && firstAsk !== null ? yields[0].t - firstAsk : null,
    });
    expect(a.live).toBe(true);
    expect(count(a, 'ws-close')).toBe(0);
    expect(count(b, 'ws-new')).toBe(0);
    expect(yields.length).toBeGreaterThan(0);

    const closedAt = Date.now();
    await visible.close();
    const [after] = await watch([hidden], TAKEOVER_LIMIT_MS, ([p]) => p.live);
    const connectedAt = firstAfter(after, 'ws-auth', closedAt);
    const lastAnswer = after.events.filter((e) => e.type === 'got-here').pop();
    record({
      case: '2 takeover',
      closeToConnectedMs: connectedAt === null ? null : connectedAt - closedAt,
      lastAnswerToConnectedMs:
        connectedAt === null || !lastAnswer ? null : connectedAt - lastAnswer.t,
      bSockets: count(after, 'ws-new'),
    });
    expect(after.live).toBe(true);
  });
}

test('case 3: a hidden page alone reconnects after a dropped link', async () => {
  const page = await openLive(true);
  for (let run = 1; run <= 3; run++) {
    await sleep(2_000);
    const droppedAt = Date.now();
    proxy?.resetAll();
    const [s] = await watch(
      [page],
      60_000,
      ([p]) => p.live && firstAfter(p, 'ws-auth', droppedAt) !== null,
    );
    const connectedAt = firstAfter(s, 'ws-auth', droppedAt);
    record({
      case: '3 alone',
      run,
      closeCode:
        s.events.find((e) => e.type === 'ws-close' && e.t >= droppedAt)?.code ??
        null,
      dropToConnectedMs: connectedAt === null ? null : connectedAt - droppedAt,
      answers: count(s, 'got-here'),
    });
    expect(s.live).toBe(true);
  }
});

/** Two hidden pages start together; `failFirst` also makes both first connections fail. */
async function race(run: number, failFirst: boolean): Promise<boolean> {
  const releaseAt = Date.now() + BARRIER_LEAD_MS;
  const pages = await Promise.all([
    openPage(true, releaseAt, failFirst),
    openPage(true, releaseAt, failFirst),
  ]);
  let startAt = releaseAt;
  let initialCloses: number[] = [];
  if (failFirst) {
    // Both pages have loaded and ask; the first connection comes 400 ms or more later.
    await sleep(releaseAt + 150 - Date.now());
    proxy?.setMode('down');
    const failed = await watch(pages, 10_000, (s) =>
      s.every((p) => count(p, 'ws-close') > 0),
    );
    initialCloses = failed.map((p) => count(p, 'ws-close'));
    expect(initialCloses).toEqual([1, 1]);
    expect(failed.map((p) => count(p, 'ws-auth'))).toEqual([0, 0]);
    startAt = Date.now();
    proxy?.setMode('normal');
  }
  await watch(pages, 60_000, (s) => s.some((p) => p.live));
  // The first run of each variant also covers the next ask of a page that yielded.
  await sleep(run === 1 ? 35_000 : 5_000);
  const end = await Promise.all(pages.map(snapshot));
  const connects = end
    .map((s) => firstAfter(s, 'ws-auth', startAt))
    .filter((t): t is number => t !== null);
  const channels = end.map((s) => s.events.find((e) => e.type === 'channel'));
  const liveCount = end.filter((s) => s.live).length;
  const stoppedCount = end.filter((s) => s.overlay === ELSEWHERE_TITLE).length;
  const bothConnected = connects.length === 2;
  record({
    case: failFirst ? '4b both fail, retry' : '4a both load',
    run,
    initialCloses: initialCloses.join('/'),
    startSkewMs: Math.abs((channels[0]?.t ?? NaN) - (channels[1]?.t ?? NaN)),
    heldAtBarrier: channels.every((c) => (c?.waitedMs ?? 0) > 0),
    firstLiveMs: connects.length ? Math.min(...connects) - startAt : null,
    bothConnected,
    live: liveCount,
    stopped: stoppedCount,
    sockets: end.map((s) => count(s, 'ws-new')).join('/'),
    answers: end.map((s) => count(s, 'got-here')).join('/'),
  });
  await Promise.all(pages.map((page) => page.close()));
  expect(channels.every((c) => (c?.waitedMs ?? 0) > 0)).toBe(true);
  const label = `case 4${failFirst ? 'b' : 'a'} run ${run}`;
  expect(stoppedCount, `${label}: both pages stopped`).toBeLessThan(2);
  expect(
    connects.length,
    `${label}: neither page authenticated`,
  ).toBeGreaterThan(0);
  expect(
    liveCount,
    `${label}: expected one live page: ${JSON.stringify(end)}`,
  ).toBe(1);
  return bothConnected;
}

for (const failFirst of [false, true]) {
  test(`case 4${failFirst ? 'b' : 'a'}: two hidden pages connect together`, async () => {
    const bothConnectedRuns: number[] = [];
    for (let run = 1; run <= RACE_RUNS; run++) {
      if (await race(run, failFirst)) bothConnectedRuns.push(run);
    }
    expect(
      bothConnectedRuns.length,
      `case 4${failFirst ? 'b' : 'a'}: both pages authenticated in runs ${bothConnectedRuns.join(', ')} (allowed once in ${RACE_RUNS})`,
    ).toBeLessThanOrEqual(1);
  });
}

/** A hidden page with a live link through the relay, and a hidden page that yields to it. */
async function openYieldedPair(): Promise<[Page, Page]> {
  proxy?.setTarget(RELAY_PORT);
  const holder = await openLive(true);
  const waiter = await openPage(true);
  const [s] = await watch([waiter], 10_000, ([p]) => count(p, 'got-here') > 0);
  expect(count(s, 'got-here'), 'second page did not yield').toBe(1);
  return [holder, waiter];
}

/*
 * Dead link without a close: the relay stops to forward both ways and keeps
 * the sockets open. New connections go past the relay, straight to the host.
 * `blockHolder` also makes every new socket of the holder fail, so only the
 * waiting page can connect.
 */
for (const blockHolder of [false, true]) {
  for (const faultAfterMs of [2_000, 14_000, 26_000]) {
    test(`case 5${blockHolder ? 'b' : 'a'}: dead link of the hidden holder (fault ${faultAfterMs} ms after the yield)`, async () => {
      const pages = await openYieldedPair();
      await sleep(faultAfterMs);
      if (blockHolder) {
        await pages[0].evaluate(() => {
          (window as unknown as { __blockSockets: boolean }).__blockSockets =
            true;
        });
      }
      const faultAt = Date.now();
      relay?.setMode('blackhole');
      proxy?.setTarget(hostPort);
      const reconnected = (s: ProbeSnapshot): number | null =>
        firstAfter(s, 'ws-auth', faultAt);
      await watch(pages, 90_000, (s) =>
        s.some((p) => p.live && reconnected(p) !== null),
      );
      // Long enough for the next ask of the page that yields.
      await sleep(35_000);
      const [a, b] = await Promise.all(pages.map(snapshot));
      const since = (t: number | null): number | null =>
        t === null ? null : t - faultAt;
      const pingAt = firstAfter(a, 'sent-ping', faultAt);
      record({
        case: blockHolder ? '5b dead, A blocked' : '5a dead link',
        faultAfterMs,
        askMs: since(firstAfter(b, 'sent-ask', faultAt)),
        probeMs: since(pingAt),
        aGaveUpMs: since(firstAfter(a, 'sent-ask', faultAt)),
        aConnectedMs: since(reconnected(a)),
        bConnectedMs: since(reconnected(b)),
        aLive: a.live,
        bLive: b.live,
        a4411: count(a, 'ws-close', OPENED_ELSEWHERE),
        b4411: count(b, 'ws-close', OPENED_ELSEWHERE),
        aSockets: count(a, 'ws-new'),
        bSockets: count(b, 'ws-new'),
        aOverlay: a.overlay,
        bOverlay: b.overlay,
      });
      expect([a.live, b.live]).toEqual([!blockHolder, blockHolder]);
      expect(count(a, 'ws-close', OPENED_ELSEWHERE)).toBe(0);
      expect(count(b, 'ws-close', OPENED_ELSEWHERE)).toBe(0);
    });
  }
}

test('case 5 control: a healthy hidden holder keeps its link', async () => {
  const pages = await openYieldedPair();
  await sleep(95_000);
  const [a, b] = await Promise.all(pages.map(snapshot));
  record({
    case: '5c healthy',
    aLive: a.live,
    aCloses: count(a, 'ws-close'),
    aSockets: count(a, 'ws-new'),
    aPings: count(a, 'sent-ping'),
    bSockets: count(b, 'ws-new'),
    bAsks: count(b, 'sent-ask'),
    bAnswers: count(b, 'got-here'),
  });
  expect(a.live).toBe(true);
  expect(count(a, 'ws-close')).toBe(0);
  expect(count(b, 'ws-new')).toBe(0);
  expect(count(b, 'got-here')).toBeGreaterThanOrEqual(3);
});
