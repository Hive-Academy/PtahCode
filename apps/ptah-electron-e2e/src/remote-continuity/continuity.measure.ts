import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  chromium,
  expect,
  test,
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
import { FaultProxy, type FaultCounters } from './fault-proxy';

/*
 * Reconnect measurement of the paired remote browser client (TASK_2026_2647).
 * Run only via `apps/ptah-electron-e2e/scripts/run-remote-continuity.sh`.
 * Each test is one case. Results merge into baseline.json by case id, so a
 * `--grep` rerun updates only that case.
 */

const OUT_DIR = path.resolve(
  __dirname,
  '../../../../.ptah/tmp/TASK_2026_2647_a572/measurements',
);
const BASELINE = path.join(OUT_DIR, 'baseline.json');
const PROXY_PORT = Number(process.env['PTAH_CONTINUITY_PROXY_PORT'] ?? 47899);
const BG_10MIN_MS = Number(process.env['PTAH_CONTINUITY_BG10_MS'] ?? 600_000);
const SETTLE_AFTER_WAKE_MS = 50_000;
const USABLE_TIMEOUT_MS = 120_000;
const TARGET_TITLE = 'Fix flaky cart total spec';
const TRANSCRIPT_TEXT = 'Keyboard navigation works.';
const PUSH_ENV = { PTAH_E2E_REMOTE_PUSH: '1' };

type Size = 'phone' | 'desktop';
const SIZES: Record<
  Size,
  Parameters<typeof chromium.launchPersistentContext>[1]
> = {
  phone: {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
  },
  desktop: { viewport: { width: 1280, height: 800 } },
};

// ------------------------------------------------------------------ probe

/** Runs in every page before bridge.js: records what the user sees and the socket traffic. */
function probeInit(): void {
  type Ev = Record<string, unknown> & { t: number; type: string };
  const w = window as unknown as Record<string, unknown>;
  if (w['__probe']) return;
  const events: Ev[] = [];
  const frames: Array<[number, 'in' | 'out', number, string]> = [];
  const probe = {
    events,
    frames,
    hidden: false,
    wsCreated: 0,
    authenticatedOpen: (): boolean => false,
    state: null as null | Record<string, unknown>,
  };
  w['__probe'] = probe;
  const log = (type: string, data: Record<string, unknown> = {}): void => {
    events.push({ t: Date.now(), type, ...data });
  };
  const enc = new TextEncoder();
  const kind = (data: unknown): string => {
    if (typeof data !== 'string' || data.length > 200_000) return '';
    try {
      const f = JSON.parse(data) as {
        type?: unknown;
        payload?: { method?: unknown };
      };
      const t = typeof f.type === 'string' ? f.type : '';
      return t === 'rpc:call' && typeof f.payload?.method === 'string'
        ? `rpc:${f.payload.method}`
        : t;
    } catch {
      return '';
    }
  };
  const size = (data: unknown): number =>
    typeof data === 'string'
      ? enc.encode(data).length
      : data instanceof ArrayBuffer
        ? data.byteLength
        : data instanceof Blob
          ? data.size
          : 0;

  // Visibility emulation: a frozen phone tab reports hidden.
  const vis = Object.getOwnPropertyDescriptor(
    Document.prototype,
    'visibilityState',
  );
  const hid = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
  Object.defineProperty(Document.prototype, 'visibilityState', {
    configurable: true,
    get(this: Document) {
      return probe.hidden ? 'hidden' : vis?.get?.call(this);
    },
  });
  Object.defineProperty(Document.prototype, 'hidden', {
    configurable: true,
    get(this: Document) {
      return probe.hidden ? true : hid?.get?.call(this);
    },
  });

  const Orig = window.WebSocket;
  class ProbeWebSocket extends Orig {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      probe.wsCreated += 1;
      const id = probe.wsCreated;
      log('ws-new', { id });
      this.addEventListener('open', () => log('ws-open', { id }));
      this.addEventListener('close', (e) =>
        log('ws-close', { id, code: e.code, reason: e.reason }),
      );
      this.addEventListener('message', (e) => {
        const type = kind(e.data);
        frames.push([Date.now(), 'in', size(e.data), type]);
        if (type === 'auth:ok') {
          probe.authenticatedOpen = () => this.readyState === WebSocket.OPEN;
          log('ws-auth', { id });
        }
      });
    }
    override send(data: Parameters<WebSocket['send']>[0]): void {
      frames.push([Date.now(), 'out', size(data), kind(data)]);
      super.send(data);
    }
  }
  window.WebSocket = ProbeWebSocket as unknown as typeof WebSocket;

  for (const name of [
    'online',
    'offline',
    'pageshow',
    'pagehide',
    'freeze',
    'resume',
  ]) {
    window.addEventListener(name, () => log('win-' + name));
  }
  document.addEventListener('visibilitychange', () =>
    log('visibility', { state: document.visibilityState }),
  );
  window.addEventListener('message', (e: MessageEvent) => {
    const type = (e.data as { type?: unknown } | null)?.type;
    if (type === 'remote:reconnected') log('reconnected');
  });

  const target = (): string => {
    try {
      return localStorage.getItem('__probe.target') ?? '';
    } catch {
      return '';
    }
  };
  const check = (): void => {
    const overlay = document.getElementById('ptah-remote-overlay');
    const shown = !!overlay && !overlay.hidden;
    const title = shown
      ? (document.getElementById('ptah-ro-title')?.textContent ?? '')
      : '';
    const inert = !!document.querySelector('ptah-root[inert]');
    const chatEl = document.querySelector('ptah-chat-view');
    const rect = chatEl?.getBoundingClientRect();
    const chat = !!rect && rect.width > 0 && rect.height > 0;
    const want = target();
    const session =
      chat && (!want || (chatEl?.textContent ?? '').includes(want));
    const next = { shown, title, inert, chat, session };
    const prev = probe.state;
    if (
      !prev ||
      prev['shown'] !== shown ||
      prev['title'] !== title ||
      prev['inert'] !== inert ||
      prev['chat'] !== chat ||
      prev['session'] !== session
    ) {
      probe.state = next;
      log('state', next);
    }
  };
  new MutationObserver(check).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['hidden', 'inert'],
    characterData: true,
  });
  (w as { __probeCheck?: () => void }).__probeCheck = check;
}

interface ProbeEvent {
  t: number;
  type: string;
  [key: string]: unknown;
}
interface ProbeDump {
  events: ProbeEvent[];
  frames: Array<[number, 'in' | 'out', number, string]>;
  state: Record<string, unknown> | null;
}

async function dump(page: Page): Promise<ProbeDump> {
  return page.evaluate(() => {
    const p = window as unknown as {
      __probe: ProbeDump;
      __probeCheck?: () => void;
    };
    p.__probeCheck?.();
    return {
      events: p.__probe.events,
      frames: p.__probe.frames,
      state: p.__probe.state,
    };
  });
}

// ------------------------------------------------------------------ shared host and clients

interface HttpEntry {
  t: number;
  tab: string;
  url: string;
  bytes: number;
}

interface Client {
  size: Size;
  context: BrowserContext;
  page: Page;
  userDataDir: string;
}

let seed: SeededRemoteWorkspace | undefined;
let host: IsolatedElectronContext | undefined;
let proxy: FaultProxy | undefined;
let client: Client | undefined;
let chromiumVersion = 'unknown';
const httpLog: HttpEntry[] = [];

function assertInsideSandbox(): void {
  if (process.env['PTAH_MOBILE_GUARD_SANDBOX'] !== '1') {
    throw new Error(
      'Refusing to run the continuity measurement outside the sandbox. ' +
        'Run via `bash apps/ptah-electron-e2e/scripts/run-remote-continuity.sh`.',
    );
  }
}

/** Enable remote access, refuse anything that is not loopback-only, return the host port. */
async function enableLoopbackHost(win: Page): Promise<number> {
  const before = await rpc<{ state?: string }>(win, 'remoteAccess:getStatus');
  if (before.data?.state !== 'local-only') {
    const enabled = await rpc<{ ok?: boolean }>(win, 'remoteAccess:enable');
    if (!enabled.success || enabled.data?.ok !== true) {
      throw new Error(`remoteAccess:enable failed: ${JSON.stringify(enabled)}`);
    }
  }
  const status = await rpc<{
    ports?: { local?: number };
    exposure?: unknown;
    state?: string;
    urls?: { tailnet?: string | null };
  }>(win, 'remoteAccess:getStatus');
  const state = status.data?.state ?? null;
  const exposure = status.data?.exposure ?? null;
  const tailnet = status.data?.urls?.tailnet ?? null;
  if (state !== 'local-only' || exposure !== null || tailnet !== null) {
    throw new Error(
      `Refusing non-loopback remote access (state=${String(state)}, exposure=${JSON.stringify(exposure)}, tailnet=${String(tailnet)})`,
    );
  }
  const port = status.data?.ports?.local;
  if (typeof port !== 'number' || port <= 0) {
    throw new Error(`unexpected local port: ${JSON.stringify(status)}`);
  }
  return port;
}

async function ensureHost(): Promise<void> {
  if (host && proxy) return;
  assertInsideSandbox();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  seed = seedWorkspace();
  host = await launchIsolated(seed, PUSH_ENV);
  const port = await enableLoopbackHost(host.win);
  proxy = new FaultProxy({ listenPort: PROXY_PORT, targetPort: port });
  await proxy.start();
}

function attachHttpLog(page: Page, tab: string): void {
  page.on('requestfinished', (request) => {
    const entry: HttpEntry = {
      t: Date.now(),
      tab,
      url: request.url(),
      bytes: 0,
    };
    try {
      entry.url = new URL(request.url()).pathname;
    } catch {
      // Keep the raw URL.
    }
    httpLog.push(entry);
    void request
      .sizes()
      .then((s) => {
        entry.bytes =
          s.requestHeadersSize +
          s.requestBodySize +
          s.responseHeadersSize +
          s.responseBodySize;
      })
      .catch(() => undefined);
  });
}

async function openContext(
  size: Size,
  userDataDir: string,
): Promise<BrowserContext> {
  const context = await chromium.launchPersistentContext(
    userDataDir,
    SIZES[size],
  );
  await context.addInitScript(probeInit);
  return context;
}

async function waitForShell(page: Page): Promise<void> {
  await page.waitForSelector('ptah-electron-shell', { timeout: 90_000 });
}

async function mintCode(): Promise<string> {
  if (!host) throw new Error('host not started');
  await enableLoopbackHost(host.win);
  const reply = await rpc<{ code?: string; pairingCode?: { code?: string } }>(
    host.win,
    'remoteAccess:createPairingCode',
    { scope: 'loopback' },
  );
  const code = reply.data?.code ?? reply.data?.pairingCode?.code;
  if (!reply.success || !code) {
    throw new Error(`createPairingCode failed: ${JSON.stringify(reply)}`);
  }
  return code;
}

/** Pair the page's origin (the proxy) with a fresh loopback code. */
async function pairPage(page: Page): Promise<void> {
  if (!proxy) throw new Error('proxy missing');
  const code = await mintCode();
  if (!page.url().includes('/pair')) await page.goto(`${proxy.origin}/pair`);
  await page.waitForSelector('#pair-code', { timeout: 30_000 });
  await page.fill('#pair-code', code);
  await page.click('#pair-submit');
  const openLink = page.locator('#pair-open');
  await Promise.race([
    page.waitForSelector('ptah-electron-shell', { timeout: 60_000 }),
    openLink
      .waitFor({ state: 'visible', timeout: 60_000 })
      .then(() => openLink.click()),
  ]).catch(() => undefined);
  await waitForShell(page);
}

async function pairViaProxy(size: Size): Promise<Client> {
  if (!host || !proxy || !seed) throw new Error('host not started');
  const userDataDir = fs.mkdtempSync(path.join(seed.base, `chromium-${size}-`));
  const context = await openContext(size, userDataDir);
  const page = context.pages()[0] ?? (await context.newPage());
  attachHttpLog(page, 'tab1');
  await pairPage(page);
  try {
    const cdp = await context.newCDPSession(page);
    const v = (await cdp.send('Browser.getVersion')) as { product?: string };
    chromiumVersion = v.product ?? chromiumVersion;
    await cdp.detach();
  } catch {
    // Version stays unknown.
  }
  return { size, context, page, userDataDir };
}

async function getClient(size: Size): Promise<Client> {
  await ensureHost();
  if (client && client.size === size && !client.page.isClosed()) return client;
  if (client) {
    // Same browser profile and device token, new window size: the host allows
    // one loopback pairing, so the desktop cases reuse the phone's device.
    await client.context.close().catch(() => undefined);
    const context = await openContext(size, client.userDataDir);
    const page = context.pages()[0] ?? (await context.newPage());
    attachHttpLog(page, 'tab1');
    if (!proxy) throw new Error('proxy missing');
    await page.goto(`${proxy.origin}/`);
    client = { size, context, page, userDataDir: client.userDataDir };
    return client;
  }
  client = await pairViaProxy(size);
  return client;
}

test.afterAll(async () => {
  await client?.context.close().catch(() => undefined);
  await host?.app.close().catch(() => undefined);
  await proxy?.stop().catch(() => undefined);
  seed?.cleanup();
  client = undefined;
  host = undefined;
  proxy = undefined;
  seed = undefined;
});

// ------------------------------------------------------------------ UI helpers

async function domClick(page: Page, selector: string): Promise<boolean> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el instanceof HTMLElement) {
      el.click();
      return true;
    }
    return false;
  }, selector);
}

async function overlayState(
  page: Page,
): Promise<{ shown: boolean; title: string }> {
  return page.evaluate(() => {
    const o = document.getElementById('ptah-remote-overlay');
    return {
      shown: !!o && !o.hidden,
      title: document.getElementById('ptah-ro-title')?.textContent ?? '',
    };
  });
}

/** Bring a tab back to a connected shell: wait, then Retry, then a fresh load. */
async function ensureConnected(page: Page): Promise<void> {
  if (!proxy) throw new Error('proxy missing');
  proxy.setMode('normal');
  const connected = async (ms: number): Promise<boolean> =>
    page
      .waitForFunction(
        () => {
          const o = document.getElementById('ptah-remote-overlay');
          return (
            !!document.querySelector('ptah-electron-shell') && (!o || o.hidden)
          );
        },
        undefined,
        { timeout: ms },
      )
      .then(() => true)
      .catch(() => false);
  if (await connected(20_000)) return;
  await domClick(page, '#ptah-remote-overlay button:not([hidden])');
  if (await connected(20_000)) return;
  await page.goto(`${proxy.origin}/`);
  await page.waitForTimeout(3_000);
  // A host restart revokes the device (measured in host-restart): pair again.
  if (page.url().includes('/pair')) await pairPage(page);
  if (!(await connected(60_000))) {
    const o = await overlayState(page).catch(() => ({
      shown: false,
      title: '?',
    }));
    throw new Error(
      `remote client did not connect (url=${page.url()}, overlay=${o.shown ? o.title : 'hidden'})`,
    );
  }
}

async function closeDrawer(page: Page): Promise<void> {
  if (
    (await page
      .locator('[data-testid="native-drawer-panel"]:visible')
      .count()) === 0
  )
    return;
  await page.keyboard.press('Escape').catch(() => undefined);
  await page
    .waitForSelector('[data-testid="native-drawer-panel"]', {
      state: 'hidden',
      timeout: 3_000,
    })
    .catch(() => undefined);
  if (
    (await page
      .locator('[data-testid="native-drawer-panel"]:visible')
      .count()) > 0
  ) {
    await domClick(page, '[data-testid="compact-nav-menu-button"]');
  }
}

async function sessionOpen(page: Page): Promise<boolean> {
  return page.evaluate(
    (args) => {
      const el = document.querySelector('ptah-chat-view');
      const r = el?.getBoundingClientRect();
      const text = el?.textContent ?? '';
      return (
        !!r &&
        r.width > 0 &&
        r.height > 0 &&
        text.includes(args.title) &&
        text.includes(args.body)
      );
    },
    { title: TARGET_TITLE, body: TRANSCRIPT_TEXT },
  );
}

async function openTargetSession(page: Page, size: Size): Promise<void> {
  await page.evaluate(
    (t) => localStorage.setItem('__probe.target', t),
    TARGET_TITLE,
  );
  if (await sessionOpen(page)) return;
  // Phone: the Chat surface sits in the compact drawer; desktop: try the tile directly.
  if (!(await domClick(page, '[data-testid="nav-surface-chat"]'))) {
    if (await domClick(page, '[data-testid="compact-nav-menu-button"]')) {
      await page
        .waitForSelector('[data-testid="native-drawer-panel"]', {
          state: 'visible',
          timeout: 10_000,
        })
        .catch(() => undefined);
      await domClick(page, '[data-testid="nav-surface-chat"]');
      await page
        .waitForSelector('[data-testid="native-drawer-panel"]', {
          state: 'detached',
          timeout: 10_000,
        })
        .catch(() => undefined);
    }
  }
  await page.waitForTimeout(1_500);
  await domClick(page, '[aria-label^="Dismiss Embedding"]');
  const opened =
    (await domClick(page, '[data-testid=canvas-empty-board-history]')) ||
    (await domClick(page, '[data-testid=rail-previous-sessions]'));
  if (!opened) throw new Error('no previous-sessions entry point found');
  await page.waitForTimeout(1_200);
  // The phone list hides titles behind a narrow layout; select at desktop width.
  if (size === 'phone')
    await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(500);
  await page.getByText(TARGET_TITLE).last().click();
  await page.waitForSelector('ptah-chat-view', {
    state: 'visible',
    timeout: 15_000,
  });
  await page.waitForTimeout(2_000);
  if (
    (await page.locator('[data-testid=previous-sessions-close]').count()) > 0
  ) {
    await domClick(page, '[data-testid=previous-sessions-close]');
  }
  if (size === 'phone') await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(1_000);
  await page.waitForFunction(
    (args) => {
      const text = document.querySelector('ptah-chat-view')?.textContent ?? '';
      return text.includes(args.title) && text.includes(args.body);
    },
    { title: TARGET_TITLE, body: TRANSCRIPT_TEXT },
    { timeout: 20_000 },
  );
}

interface ViewState {
  sessionOpen: boolean;
  scrollTop: number | null;
  scrollRange: number | null;
  draft: string | null;
  panelOpen: boolean;
}

/** The scrollable element of the chat view with the largest scroll range. */
async function scrollInfo(
  page: Page,
  setMiddle: boolean,
): Promise<{ top: number; range: number } | null> {
  return page.evaluate((middle) => {
    const root = document.querySelector('ptah-chat-view');
    if (!root) return null;
    let best: HTMLElement | null = null;
    let bestRange = 0;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>('*'))) {
      const range = el.scrollHeight - el.clientHeight;
      if (range <= 4) continue;
      const oy = getComputedStyle(el).overflowY;
      if (oy !== 'auto' && oy !== 'scroll') continue;
      if (range > bestRange) {
        best = el;
        bestRange = range;
      }
    }
    if (!best) return { top: 0, range: 0 };
    if (middle) best.scrollTop = Math.round(bestRange / 2);
    return { top: Math.round(best.scrollTop), range: bestRange };
  }, setMiddle);
}

async function readDraft(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const areas = Array.from(document.querySelectorAll('textarea')).filter(
      (a) => a.getBoundingClientRect().height > 0,
    );
    return areas.length ? areas[areas.length - 1].value : null;
  });
}

async function readState(page: Page): Promise<ViewState> {
  const scroll = await scrollInfo(page, false).catch(() => null);
  return {
    sessionOpen: await sessionOpen(page).catch(() => false),
    scrollTop: scroll?.top ?? null,
    scrollRange: scroll?.range ?? null,
    draft: await readDraft(page).catch(() => null),
    panelOpen:
      (await page
        .locator('[data-testid="native-drawer-panel"]:visible')
        .count()) > 0,
  };
}

/** Known "before" state: session open, scrolled to the middle, a draft, the drawer open (phone). */
async function prepare(
  page: Page,
  size: Size,
  caseId: string,
  withPanel: boolean,
): Promise<ViewState> {
  await ensureConnected(page);
  await closeDrawer(page);
  await openTargetSession(page, size);
  await scrollInfo(page, true);
  await page.waitForTimeout(600);
  const composer = page.locator('textarea:visible').last();
  await composer.click();
  await composer.fill(`draft-probe-${caseId}`);
  await page.waitForTimeout(400);
  if (
    withPanel &&
    (await page
      .locator('[data-testid="compact-nav-menu-button"]:visible')
      .count()) > 0
  ) {
    await domClick(page, '[data-testid="compact-nav-menu-button"]');
    await page
      .waitForSelector('[data-testid="native-drawer-panel"]', {
        state: 'visible',
        timeout: 10_000,
      })
      .catch(() => undefined);
  }
  await page.waitForTimeout(400);
  return readState(page);
}

// ------------------------------------------------------------------ measurement

interface TrafficWindow {
  http: { n: number; bytes: number; paths: string[] };
  ws: {
    framesIn: number;
    bytesIn: number;
    framesOut: number;
    bytesOut: number;
  };
  proxy: FaultCounters | null;
}

interface CaseResult {
  id: string;
  size: Size;
  ok: boolean;
  error?: string;
  faultStart: number;
  faultEnd: number;
  tConnectedMs: number | null;
  tUsableMs: number | null;
  tUsableFirstMs: number | null;
  unusableSpansAfterFaultEnd: Array<[number, number | null]>;
  titles: Array<{ dt: number; title: string }>;
  wsOpened: number;
  wsCloses: Array<{ dt: number; code: unknown; reason: unknown }>;
  reconnectedEvents: number;
  traffic: TrafficWindow | null;
  before: ViewState | null;
  after: ViewState | null;
  stateLost: string[];
  notes: string[];
  extra: Record<string, unknown>;
}

/** Interpret probe events relative to the fault end. */
function analyse(
  d: ProbeDump,
  faultStart: number,
  faultEnd: number,
  windowEnd: number,
  requireReplacementAuth = false,
) {
  const allStates = d.events.filter((e) => e.type === 'state');
  let states = allStates;
  if (requireReplacementAuth) {
    // The old session can stay painted throughout the probe. Count it as
    // unavailable from wake until the new socket authenticates.
    const auth = d.events.find((e) => e.type === 'ws-auth' && e.t >= faultEnd);
    const atAuth = auth && [...states].reverse().find((e) => e.t <= auth.t);
    states = auth ? allStates.filter((e) => e.t > auth.t) : [];
    if (auth && atAuth) states.unshift({ ...atAuth, t: auth.t });
  }
  const connected = (e: ProbeEvent | undefined): boolean =>
    !!e && !e['shown'] && !e['inert'];
  const usable = (e: ProbeEvent | undefined): boolean =>
    connected(e) && !!e?.['session'];
  const at = (t: number): ProbeEvent | undefined =>
    [...states].reverse().find((e) => e.t <= t);
  const lastRise = (
    pred: (e: ProbeEvent | undefined) => boolean,
  ): { last: number | null; first: number | null } => {
    let cur = pred(at(faultEnd));
    let first: number | null = cur ? 0 : null;
    let last: number | null = cur ? 0 : null;
    for (const e of states.filter((s) => s.t > faultEnd && s.t <= windowEnd)) {
      const next = pred(e);
      if (next && !cur) {
        const dt = e.t - faultEnd;
        last = dt;
        if (first === null) first = dt;
      }
      if (!next && cur) last = null;
      cur = next;
    }
    return { last: cur ? last : null, first };
  };
  const spans: Array<[number, number | null]> = [];
  let open: number | null = usable(at(faultEnd)) ? null : 0;
  for (const e of states.filter((s) => s.t > faultEnd && s.t <= windowEnd)) {
    if (!usable(e) && open === null) open = e.t - faultEnd;
    if (usable(e) && open !== null) {
      spans.push([open, e.t - faultEnd]);
      open = null;
    }
  }
  if (open !== null) spans.push([open, null]);
  const inRange = (e: ProbeEvent): boolean =>
    e.t >= faultStart && e.t <= windowEnd;
  return {
    tConnectedMs: lastRise(connected).last,
    tUsableMs: lastRise(usable).last,
    tUsableFirstMs: lastRise(usable).first,
    spans,
    // Titles keep the original events: an overlay shown before the new socket
    // authenticates must be reported at its own time.
    titles: allStates
      .filter((e) => inRange(e) && e['shown'])
      .map((e) => ({ dt: e.t - faultEnd, title: String(e['title']) }))
      .filter((v, i, arr) => i === 0 || arr[i - 1].title !== v.title),
    wsOpened: d.events.filter((e) => e.type === 'ws-new' && inRange(e)).length,
    wsCloses: d.events
      .filter((e) => e.type === 'ws-close' && inRange(e))
      .map((e) => ({
        dt: e.t - faultEnd,
        code: e['code'],
        reason: e['reason'],
      })),
    reconnected: d.events.filter((e) => e.type === 'reconnected' && inRange(e))
      .length,
  };
}

async function waitUsable(
  page: Page,
  timeout = USABLE_TIMEOUT_MS,
): Promise<boolean> {
  return page
    .waitForFunction(
      () => {
        const p = window as unknown as {
          __probe?: { state: Record<string, unknown> | null };
          __probeCheck?: () => void;
        };
        p.__probeCheck?.();
        const s = p.__probe?.state;
        return !!s && !s['shown'] && !s['inert'] && !!s['session'];
      },
      undefined,
      { timeout, polling: 100 },
    )
    .then(() => true)
    .catch(() => false);
}

async function shot(page: Page, name: string): Promise<void> {
  await page
    .screenshot({
      path: path.join(OUT_DIR, `${name}.png`),
      scale: 'css',
      timeout: 10_000,
    })
    .catch(() => undefined);
}

function traffic(
  d: ProbeDump,
  from: number,
  to: number,
  tab: string | string[],
): TrafficWindow {
  const tabs = Array.isArray(tab) ? tab : [tab];
  const http = httpLog.filter(
    (h) => tabs.includes(h.tab) && h.t >= from && h.t <= to,
  );
  const fr = d.frames.filter(([t]) => t >= from && t <= to);
  const sum = (dir: 'in' | 'out'): [number, number] => {
    const f = fr.filter(([, d2]) => d2 === dir);
    return [f.length, f.reduce((a, [, , b]) => a + b, 0)];
  };
  const [framesIn, bytesIn] = sum('in');
  const [framesOut, bytesOut] = sum('out');
  return {
    http: {
      n: http.length,
      bytes: http.reduce((a, h) => a + h.bytes, 0),
      paths: [...new Set(http.map((h) => h.url))].slice(0, 12),
    },
    ws: { framesIn, bytesIn, framesOut, bytesOut },
    proxy: proxy ? proxy.counters() : null,
  };
}

function compare(
  before: ViewState | null,
  after: ViewState | null,
  caseId: string,
): string[] {
  if (!before || !after) return ['state not read'];
  const lost: string[] = [];
  if (before.sessionOpen && !after.sessionOpen) lost.push('session');
  if (
    before.scrollTop !== null &&
    after.scrollTop !== null &&
    Math.abs(after.scrollTop - before.scrollTop) > 8
  ) {
    lost.push(`scroll (${before.scrollTop} -> ${after.scrollTop})`);
  }
  if (before.draft === `draft-probe-${caseId}` && after.draft !== before.draft)
    lost.push('draft');
  if (before.panelOpen && !after.panelOpen) lost.push('panel');
  return lost;
}

function record(result: CaseResult): void {
  let all: {
    chromium?: string;
    generatedAt?: string;
    cases: Record<string, CaseResult>;
  } = { cases: {} };
  try {
    all = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  } catch {
    // First run.
  }
  all.cases = all.cases ?? {};
  all.cases[result.id] = result;
  all.chromium = chromiumVersion;
  all.generatedAt = new Date().toISOString();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(BASELINE, `${JSON.stringify(all, null, 2)}\n`);
}

interface FaultContext {
  c: Client;
  page: Page;
  caseId: string;
  notes: string[];
  extra: Record<string, unknown>;
  /** Called by the fault right after the fault begins (pushes while the client is away). */
  during?: () => Promise<void>;
}

interface CaseSpec {
  id: string;
  size: Size;
  timeoutMs?: number;
  withPanel?: boolean;
  /** Settle time after the first usable moment, to catch a late drop. */
  settleMs?: number;
  /** Prepare extra content (pushes) before the fault. */
  beforeFault?: (ctx: FaultContext) => Promise<void>;
  /** Run the fault; return the page to observe and the fault start time. Fault end is the return time. */
  fault: (ctx: FaultContext) => Promise<{
    page: Page;
    faultStart: number;
    faultEnd?: number;
    /** The fault already reset the proxy counters at the window boundary. */
    countersReset?: boolean;
  }>;
  /** Host pushes while the fault is active. */
  duringFault?: (ctx: FaultContext) => Promise<void>;
  /** Extra checks after recovery. */
  afterRecovery?: (ctx: FaultContext) => Promise<void>;
  requireReplacementAuth?: boolean;
  checkWindow?: (
    ctx: FaultContext,
    summary: ReturnType<typeof analyse>,
    dump: ProbeDump,
    wake: number,
  ) => boolean;
}

async function runCase(spec: CaseSpec): Promise<void> {
  test.setTimeout(spec.timeoutMs ?? 420_000);
  const c = await getClient(spec.size);
  const notes: string[] = [];
  const extra: Record<string, unknown> = {};
  const ctx: FaultContext = { c, page: c.page, caseId: spec.id, notes, extra };
  const duringFault = spec.duringFault;
  ctx.during = duringFault ? () => duringFault(ctx) : undefined;
  let before: ViewState | null = null;
  let faultStart = Date.now();
  let faultEnd = faultStart;
  let page = c.page;
  let accepted: boolean | undefined;
  try {
    before = await prepare(page, spec.size, spec.id, spec.withPanel ?? true);
    if (spec.beforeFault) await spec.beforeFault(ctx);
    if (spec.checkWindow) proxy?.reset();
    const out = await spec.fault(ctx);
    page = out.page;
    ctx.page = page;
    faultStart = out.faultStart;
    faultEnd = out.faultEnd ?? Date.now();
    if (!spec.checkWindow && !out.countersReset) proxy?.reset();
    const duringShot = (async () => {
      await page
        .waitForFunction(
          () => {
            const o = document.getElementById('ptah-remote-overlay');
            return !!o && !o.hidden;
          },
          undefined,
          { timeout: 2_500 },
        )
        .catch(() => undefined);
      if (!extra['duringShotTaken']) await shot(page, `${spec.id}-during`);
    })();
    const ok = await waitUsable(page);
    await duringShot;
    const firstUsable = Date.now();
    if (!ok)
      notes.push(
        `not usable within ${USABLE_TIMEOUT_MS / 1000} s after the fault ended`,
      );
    await page.waitForTimeout(5_000);
    const windowEnd = Date.now();
    const d1 = await dump(page);
    const t = traffic(
      d1,
      faultEnd,
      windowEnd,
      (extra['tab'] as string) ?? 'tab1',
    );
    let settled = true;
    if (spec.settleMs) {
      await page.waitForTimeout(
        Math.max(0, faultEnd + spec.settleMs - Date.now()),
      );
      if (!(await waitUsable(page, 60_000))) {
        settled = false;
        notes.push('not usable at the end of the settle window');
      }
    }
    if (spec.afterRecovery) await spec.afterRecovery(ctx);
    const finalEnd = Date.now();
    const d = await dump(page);
    const a = analyse(
      d,
      faultStart,
      faultEnd,
      finalEnd,
      spec.requireReplacementAuth,
    );
    const passed = spec.checkWindow?.(ctx, a, d, faultEnd) ?? true;
    accepted = ok && settled && passed;
    const after = await readState(page);
    await shot(page, `${spec.id}-after`);
    extra['firstUsableWallMs'] = firstUsable - faultEnd;
    record({
      id: spec.id,
      size: spec.size,
      ok: accepted,
      faultStart,
      faultEnd,
      tConnectedMs: a.tConnectedMs,
      tUsableMs: a.tUsableMs,
      tUsableFirstMs: a.tUsableFirstMs,
      unusableSpansAfterFaultEnd: a.spans,
      titles: a.titles,
      wsOpened: a.wsOpened,
      wsCloses: a.wsCloses,
      reconnectedEvents: a.reconnected,
      traffic: t,
      before,
      after,
      stateLost: compare(before, after, spec.id),
      notes,
      extra,
    });
  } catch (error) {
    record({
      id: spec.id,
      size: spec.size,
      ok: false,
      error:
        error instanceof Error ? error.message.slice(0, 600) : String(error),
      faultStart,
      faultEnd,
      tConnectedMs: null,
      tUsableMs: null,
      tUsableFirstMs: null,
      unusableSpansAfterFaultEnd: [],
      titles: [],
      wsOpened: 0,
      wsCloses: [],
      reconnectedEvents: 0,
      traffic: null,
      before,
      after: null,
      stateLost: [],
      notes,
      extra,
    });
    throw error;
  } finally {
    proxy?.setMode('normal');
  }
  // After the result is saved: a case with an acceptance value must not pass
  // the run when it misses that value.
  if (spec.checkWindow) {
    expect(accepted, `${spec.id}: acceptance values missed`).toBe(true);
  }
}

// ------------------------------------------------------------------ faults

async function setHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((h) => {
    (window as unknown as { __probe: { hidden: boolean } }).__probe.hidden = h;
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

/** Phone in the background: hidden, frozen, packets go nowhere. */
function background(durationMs: number): CaseSpec['fault'] {
  return async ({ c, page, extra, notes, during }) => {
    const cdp = await c.context.newCDPSession(page);
    await setHidden(page, true);
    const faultStart = Date.now();
    proxy?.setMode('blackhole');
    try {
      await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
      extra['frozen'] = true;
    } catch (error) {
      extra['frozen'] = false;
      notes.push(`CDP freeze failed: ${String(error).slice(0, 160)}`);
    }
    await during?.();
    await new Promise((r) =>
      setTimeout(r, Math.max(0, faultStart + durationMs - Date.now())),
    );
    const wake = Date.now();
    proxy?.setMode('normal');
    await cdp
      .send('Page.setWebLifecycleState', { state: 'active' })
      .catch(() => undefined);
    await cdp.detach().catch(() => undefined);
    await setHidden(page, false);
    return { page, faultStart, faultEnd: wake };
  };
}

const netOffOn: CaseSpec['fault'] = async ({ c, page, extra }) => {
  const faultStart = Date.now();
  await c.context.setOffline(true);
  await page.waitForTimeout(2_000);
  const d = await dump(page);
  extra['setOfflineAloneClosedWs'] = d.events.some(
    (e) => e.type === 'ws-close' && e.t >= faultStart,
  );
  extra['offlineEventFired'] = d.events.some(
    (e) => e.type === 'win-offline' && e.t >= faultStart,
  );
  if (!extra['offlineEventFired'])
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  proxy?.setMode('down');
  await page.waitForTimeout(8_000);
  await shot(page, 'net-off-on-during');
  extra['duringShotTaken'] = true;
  await page.waitForTimeout(10_000);
  proxy?.setMode('normal');
  const onlineFrom = Date.now();
  extra['backAt'] = onlineFrom;
  await c.context.setOffline(false);
  await page.waitForTimeout(200);
  const d2 = await dump(page);
  extra['onlineEventFired'] = d2.events.some(
    (e) => e.type === 'win-online' && e.t >= onlineFrom,
  );
  if (!extra['onlineEventFired'])
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
  return { page, faultStart, faultEnd: onlineFrom };
};

const netChange: CaseSpec['fault'] = async ({ page, during }) => {
  const faultStart = Date.now();
  // Counters start at the window boundary, before the sockets are destroyed.
  proxy?.reset();
  proxy?.resetAll();
  await during?.();
  // The fault itself is instant: time counts from the reset.
  return { page, faultStart, faultEnd: faultStart, countersReset: true };
};

const reload: CaseSpec['fault'] = async ({ page, during }) => {
  const faultStart = Date.now();
  // Counters start at the window boundary, before the document request.
  proxy?.reset();
  const reloading = page.reload({ waitUntil: 'commit' });
  await during?.();
  await reloading;
  return { page, faultStart, faultEnd: faultStart, countersReset: true };
};

const browserReopen: CaseSpec['fault'] = async (ctx) => {
  if (!proxy) throw new Error('proxy missing');
  const faultStart = Date.now();
  // Counters start at the window boundary, before the document request.
  proxy.reset();
  await ctx.c.context.close();
  await ctx.during?.();
  const context = await openContext(ctx.c.size, ctx.c.userDataDir);
  const page = context.pages()[0] ?? (await context.newPage());
  attachHttpLog(page, 'tab1');
  ctx.c.context = context;
  ctx.c.page = page;
  ctx.extra['relaunchMs'] = Date.now() - faultStart;
  await page.goto(`${proxy.origin}/`, { waitUntil: 'commit' });
  return { page, faultStart, faultEnd: faultStart, countersReset: true };
};

const hostRestart: CaseSpec['fault'] = async ({ page, extra }) => {
  if (!host || !seed || !proxy) throw new Error('host missing');
  extra['oldPort'] = proxy.target;
  const faultStart = Date.now();
  await host.app.close();
  await page.waitForTimeout(2_500);
  await shot(page, 'host-restart-during');
  extra['duringShotTaken'] = true;
  await page.waitForTimeout(2_500);
  host = await launchIsolated(seed, PUSH_ENV);
  const port = await enableLoopbackHost(host.win);
  extra['hostDownMs'] = Date.now() - faultStart;
  extra['newHostPortSame'] = port === (extra['oldPort'] ?? port);
  proxy.setTarget(port);
  return { page, faultStart };
};

const secondTab: CaseSpec['fault'] = async ({ c, page, extra }) => {
  if (!proxy) throw new Error('proxy missing');
  const faultStart = Date.now();
  const tab2 = await c.context.newPage();
  attachHttpLog(tab2, 'tab2');
  extra['tab'] = 'tab2';
  await tab2.goto(`${proxy.origin}/`, { waitUntil: 'commit' });
  extra['tab1Page'] = undefined;
  secondTabFirst = page;
  return { page: tab2, faultStart, faultEnd: faultStart };
};
let secondTabFirst: Page | undefined;

// ------------------------------------------------------------------ cases

async function visibleWake(page: Page, requireAuth = false): Promise<number> {
  return page.evaluate((checkAuth) => {
    if (document.visibilityState !== 'visible') throw new Error('hidden wake');
    const { __probe } = window as unknown as {
      __probe: { authenticatedOpen: () => boolean };
    };
    if (checkAuth && !__probe.authenticatedOpen()) {
      throw new Error('wake requires an authenticated OPEN socket');
    }
    const wake = Date.now();
    window.dispatchEvent(new Event('focus'));
    return wake;
  }, requireAuth);
}

async function readyForWake(page: Page): Promise<void> {
  await page.bringToFront();
  // Let any focus probe from bringing the tab forward finish first.
  await page.waitForTimeout(1_500);
}

async function waitForSocketEvent(
  page: Page,
  type: 'ws-new' | 'ws-auth',
  since: number,
  timeout: number,
): Promise<boolean> {
  return page
    .waitForFunction(
      (args) => {
        const { __probe } = window as unknown as { __probe: ProbeDump };
        return __probe.events.some(
          (e) => e.type === args.type && e.t >= args.since,
        );
      },
      { type, since },
      { timeout, polling: 50 },
    )
    .then(() => true)
    .catch(() => false);
}

const deadOpenWake: CaseSpec = {
  id: 'dead-open-wake',
  requireReplacementAuth: true,
  size: 'phone',
  withPanel: false,
  fault: async ({ page, extra }) => {
    if (!proxy) throw new Error('proxy missing');
    await readyForWake(page);
    const faultStart = Date.now();
    proxy.setMode('blackhole');
    const wake = await visibleWake(page, true);
    // The constructor runs even while the proxy blocks the new handshake.
    // Allow the full adaptive deadline (4–8 s) plus scheduling margin.
    const replaced = await waitForSocketEvent(page, 'ws-new', wake, 9_000);
    proxy.setMode('normal');
    extra['restoredMs'] = Date.now() - wake;
    if (replaced) await waitForSocketEvent(page, 'ws-auth', wake, 30_000);
    return { page, faultStart, faultEnd: wake };
  },
  checkWindow: ({ extra }, a, d, wake) => {
    const events = d.events.filter((e) => e.t >= wake);
    const replacement = events.find((e) => e.type === 'ws-new');
    const auth = events.find(
      (e) => e.type === 'ws-auth' && e['id'] === replacement?.['id'],
    );
    const ping = d.frames.find(
      ([t, dir, , type]) =>
        t >= wake && dir === 'out' && type === 'remote:ping',
    );
    extra['replacementMs'] = replacement ? replacement.t - wake : null;
    extra['authMs'] = auth ? auth.t - wake : null;
    if (!replacement || !auth || !ping) return false;
    return (
      a.tUsableMs !== null &&
      a.wsOpened === 1 &&
      replacement.t - ping[0] >= 4_000 &&
      replacement.t - wake <= 9_000 &&
      !a.wsCloses.some((e) => e.dt < replacement.t - wake) &&
      !d.frames.some(
        ([t, dir]) => dir === 'in' && t >= wake && t < replacement.t,
      )
    );
  },
};

const slowWakes: CaseSpec = {
  id: 'slow-wakes-20',
  size: 'phone',
  withPanel: false,
  fault: async ({ page, extra }) => {
    if (!proxy) throw new Error('proxy missing');
    await readyForWake(page);
    proxy.setSlowDelay(1_500);
    proxy.setMode('slow');
    const faultStart = Date.now();
    const wakes: number[] = [];
    for (let i = 0; i < 20; i++) {
      wakes.push(await visibleWake(page, i === 0));
      // Allow 3 s round trip and the 1.25 s interval after a pong.
      await page.waitForTimeout(4_500);
    }
    extra['wakeOffsetsMs'] = wakes.map((t) => t - faultStart);
    proxy.setMode('normal');
    return { page, faultStart, faultEnd: wakes[0] };
  },
  checkWindow: ({ extra }, a, d, wake) => {
    const pongs = d.frames.filter(
      ([t, dir, , type]) => t >= wake && dir === 'in' && type === 'remote:pong',
    );
    extra['pongs'] = pongs.length;
    return (
      pongs.length > 0 &&
      a.wsOpened === 0 &&
      a.wsCloses.length === 0 &&
      a.reconnected === 0 &&
      a.tUsableMs !== null
    );
  },
};

const bg = (id: string, size: Size, ms: number): CaseSpec => ({
  id,
  size,
  timeoutMs: ms + 420_000,
  settleMs: SETTLE_AFTER_WAKE_MS,
  fault: background(ms),
});

const BASE_CASES: CaseSpec[] = [
  deadOpenWake,
  slowWakes,
  bg('bg-10s', 'phone', 10_000),
  bg('bg-1min', 'phone', 60_000),
  bg('bg-10min', 'phone', BG_10MIN_MS),
  { id: 'net-off-on', size: 'phone', fault: netOffOn },
  { id: 'net-change', size: 'phone', fault: netChange },
  { id: 'reload', size: 'phone', fault: reload },
  { id: 'browser-reopen', size: 'phone', fault: browserReopen },
  {
    id: 'host-restart',
    size: 'phone',
    fault: hostRestart,
    afterRecovery: async ({ page, extra }) => {
      // Not usable on its own: record what the user sees, then tap Retry once.
      const o = await overlayState(page);
      extra['overlayAtEnd'] = o;
      extra['urlAtEnd'] = page.url();
      if (!o.shown) return;
      const tap = Date.now();
      await domClick(page, '#ptah-remote-overlay button:not([hidden])');
      extra['retryToUsableMs'] = (await waitUsable(page, 60_000))
        ? Date.now() - tap
        : null;
      extra['overlayAfterRetry'] = await overlayState(page);
      extra['urlAfterRetry'] = page.url();
    },
  },
  {
    id: 'second-tab',
    size: 'phone',
    fault: secondTab,
    afterRecovery: async ({ extra, c }) => {
      const first = secondTabFirst;
      if (first && !first.isClosed()) {
        extra['tab1Overlay'] = await overlayState(first);
        extra['tab1Dump'] = analyse(
          await dump(first),
          0,
          0,
          Date.now(),
        ).titles.slice(-3);
        await shot(first, 'second-tab-tab1');
      }
      // Leave one tab: close the first, keep the second as the client page.
      if (first && !first.isClosed()) await first.close();
      c.page = c.context.pages()[c.context.pages().length - 1];
    },
  },
  bg('desktop-bg-1min', 'desktop', 60_000),
  { id: 'desktop-reload', size: 'desktop', fault: reload },
  { id: 'desktop-browser-reopen', size: 'desktop', fault: browserReopen },
];

// ------------------------------------------------------------------ simulated host pushes

/*
 * Pushes are invented (no provider, no model call). They enter at
 * IpcBridge.sendToRenderer through the test-only hook
 * (apps/ptah-electron/src/remote-access/e2e-remote-push-hook.ts), so the
 * desktop window and the remote client hub both receive them. Shapes follow
 * apps/ptah-electron/src/replay/__fixtures__/chat-tool-call.json and the
 * parsers in libs/shared/src/lib/types/permission.parsers.ts.
 */
async function hostPush(message: unknown): Promise<void> {
  if (!host) throw new Error('host missing');
  const sent = await host.app.evaluate((_electron, msg) => {
    const hook = (globalThis as Record<string, unknown>)[
      '__ptahE2eRemotePush'
    ] as { send(m: unknown): boolean } | undefined;
    if (!hook)
      throw new Error('push hook not installed (needs PTAH_E2E_REMOTE_PUSH=1)');
    return hook.send(msg);
  }, message);
  if (sent === false) throw new Error('push hook returned false');
}

function sessionId(): string {
  if (!seed) throw new Error('seed missing');
  return seed.sessionIds[1];
}

async function activeTabId(page: Page): Promise<string | undefined> {
  return page.evaluate(() => {
    const tab = document.querySelector(
      '[data-testid="native-tab"][aria-selected="true"][data-tab-id]',
    );
    const fromTab = tab?.getAttribute('data-tab-id');
    if (fromTab) return fromTab;
    const transcripts = Array.from(
      document.querySelectorAll('ptah-chat-transcript[data-tab-id]'),
    ).filter((el) => el.getBoundingClientRect().height > 0);
    return transcripts[0]?.getAttribute('data-tab-id') ?? undefined;
  });
}

const STREAM_COUNT = 10;
const marker = (caseId: string, i: number): string =>
  `[${caseId}-c${String(i + 1).padStart(2, '0')}]`;

function chunk(
  tabId: string | undefined,
  event: Record<string, unknown>,
): unknown {
  const sid = sessionId();
  return {
    type: 'chat:chunk',
    payload: {
      ...(tabId ? { tabId } : {}),
      sessionId: sid,
      event: { sessionId: sid, timestamp: Date.now(), ...event },
    },
  };
}

function streamPushes(caseId: string, tabId: string | undefined) {
  const messageId = `probe-msg-${caseId}-${Date.now()}`;
  const rev = Math.floor(Date.now() / 1000);
  const text = (i: number) =>
    chunk(tabId, {
      id: `${messageId}-t${i}`,
      eventType: 'text_delta',
      messageId,
      blockIndex: 0,
      delta: `${marker(caseId, i)} Invented reply part ${i + 1}. `,
    });
  return {
    start: [
      chunk(tabId, {
        id: `${messageId}-gen`,
        eventType: 'turn_state',
        messageId: `turn-state-${sessionId()}`,
        phase: 'generating',
        revision: rev,
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: null,
      }),
      chunk(tabId, {
        id: `${messageId}-start`,
        eventType: 'message_start',
        messageId,
        role: 'assistant',
      }),
      ...[0, 1, 2, 3, 4].map(text),
    ],
    rest: [
      ...[5, 6, 7, 8, 9].map(text),
      chunk(tabId, {
        id: `${messageId}-done`,
        eventType: 'message_complete',
        messageId,
      }),
      chunk(tabId, {
        id: `${messageId}-idle`,
        eventType: 'turn_state',
        messageId: `turn-state-${sessionId()}`,
        phase: 'idle',
        revision: rev + 1,
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: 'completed',
        lastAssistantMessage: 'Invented reply.',
      }),
      {
        type: 'session:turnEnded',
        payload: {
          sessionId: sessionId(),
          cwd: seed?.workspaceRoot ?? '',
          lastAssistantMessage: 'Invented reply.',
          backgroundTasks: [],
          sessionCrons: [],
          terminalReason: 'completed',
          timestamp: Date.now(),
        },
      },
    ],
  };
}

async function pushAll(messages: unknown[], gapMs = 120): Promise<void> {
  for (const m of messages) {
    await hostPush(m);
    await new Promise((r) => setTimeout(r, gapMs));
  }
}

async function streamView(page: Page, caseId: string) {
  const markers = Array.from({ length: STREAM_COUNT }, (_v, i) =>
    marker(caseId, i),
  );
  return page.evaluate((markers) => {
    const text = Array.from(document.querySelectorAll('ptah-chat-view'))
      .map((el) => el.textContent ?? '')
      .join(' ');
    const live = Array.from(
      document.querySelectorAll('[data-testid="turn-live-status"]'),
    ).some((el) => (el.textContent ?? '').includes('Working'));
    return {
      seen: markers.filter((m) => text.includes(m)).map((m) => m.slice(-4, -1)),
      streamingIndicator:
        live ||
        document.querySelectorAll('[data-testid="streaming-empty-cursor"]')
          .length > 0,
    };
  }, markers);
}

const uuid = (): string => crypto.randomUUID();

function questionPush(id: string, tabId: string | undefined): unknown {
  return {
    type: 'ask-user-question:request',
    payload: {
      id,
      toolName: 'AskUserQuestion',
      timestamp: Date.now(),
      timeoutAt: 0,
      sessionId: sessionId(),
      ...(tabId ? { tabId } : {}),
      questions: [
        {
          question: 'Which invented option should the probe pick?',
          header: 'Probe pick',
          multiSelect: false,
          options: [
            { label: 'Alpha', description: 'Invented first' },
            { label: 'Beta', description: 'Invented second' },
          ],
        },
      ],
    },
  };
}

function permissionPush(id: string, tabId: string | undefined): unknown {
  return {
    type: 'permission:request',
    payload: {
      id,
      toolName: 'Bash',
      toolInput: { command: 'echo invented-probe' },
      timestamp: Date.now(),
      description: 'Invented probe command',
      timeoutAt: 0,
      sessionId: sessionId(),
      ...(tabId ? { tabId } : {}),
    },
  };
}

const cardSelector = (kind: 'question' | 'permission', id: string): string =>
  kind === 'question'
    ? `ptah-question-card[data-request-id="${id}"]`
    : `ptah-permission-request-card[data-request-id="${id}"]`;

async function cardVisible(
  page: Page,
  selector: string,
  timeout = 5_000,
): Promise<boolean> {
  return page
    .locator(selector)
    .first()
    .waitFor({ state: 'visible', timeout })
    .then(() => true)
    .catch(() => false);
}

/** Answer a card; report whether a response frame left on an open socket. */
async function answerCard(
  page: Page,
  kind: 'question' | 'permission',
  id: string,
) {
  const sel = cardSelector(kind, id);
  const visible = await cardVisible(page, sel, 8_000);
  if (!visible) return { visible, clicked: false };
  const clickAt = Date.now();
  try {
    if (kind === 'question') {
      await page
        .locator(`${sel} input[type=radio][value="Alpha"]`)
        .first()
        .check({ force: true });
      await page.locator(`${sel} button:has-text("Submit")`).first().click();
    } else {
      await page
        .locator(`${sel} button[aria-label="Allow this request once"]`)
        .first()
        .click();
    }
  } catch (error) {
    return { visible, clicked: false, clickError: String(error).slice(0, 200) };
  }
  await page.waitForTimeout(1_500);
  const d = await dump(page);
  const type =
    kind === 'question'
      ? 'ask-user-question:response'
      : 'chat:permission-response';
  const sentFrame = d.frames.some(
    ([t, dir, , k]) => t >= clickAt && dir === 'out' && k === type,
  );
  const socketOpen = await page.evaluate(() => {
    const p = (
      window as unknown as {
        __probe: { events: Array<{ type: string; id?: number }> };
      }
    ).__probe;
    const opened = p.events
      .filter((e) => e.type === 'ws-open')
      .map((e) => e.id);
    const closed = new Set(
      p.events.filter((e) => e.type === 'ws-close').map((e) => e.id),
    );
    return opened.some((id) => !closed.has(id));
  });
  const errorText = await page.evaluate(() =>
    Array.from(
      document.querySelectorAll(
        '[role="alert"], .toast, [data-testid*="error"]',
      ),
    )
      .map((el) => (el.textContent ?? '').trim())
      .filter(Boolean)
      .slice(0, 3),
  );
  return {
    visible,
    clicked: true,
    cardGoneAfterClick: (await page.locator(sel).count()) === 0,
    responseFrameSent: sentFrame,
    socketOpenAtCheck: socketOpen,
    errorText,
  };
}

type PushFault = 'bg-1min' | 'net-change' | 'reload' | 'browser-reopen';
const PUSH_FAULTS: Record<
  PushFault,
  Pick<CaseSpec, 'fault' | 'settleMs' | 'timeoutMs'>
> = {
  'bg-1min': {
    fault: background(60_000),
    settleMs: SETTLE_AFTER_WAKE_MS,
    timeoutMs: 480_000,
  },
  'net-change': { fault: netChange },
  reload: { fault: reload },
  'browser-reopen': { fault: browserReopen },
};

function streamCase(f: PushFault): CaseSpec {
  return {
    id: `stream-${f}`,
    size: 'phone',
    withPanel: false,
    ...PUSH_FAULTS[f],
    beforeFault: async (ctx) => {
      const tabId = await activeTabId(ctx.page);
      ctx.extra['tabId'] = tabId ?? null;
      const pushes = streamPushes(ctx.caseId, tabId);
      ctx.extra['pending'] = pushes.rest;
      await pushAll(pushes.start);
      await ctx.page.waitForTimeout(1_500);
      ctx.extra['streamBeforeFault'] = await streamView(ctx.page, ctx.caseId);
    },
    duringFault: async (ctx) => {
      // A burst, so every push leaves while the client is away.
      await pushAll(ctx.extra['pending'] as unknown[], 0);
      delete ctx.extra['pending'];
    },
    afterRecovery: async (ctx) => {
      await ctx.page.waitForTimeout(3_000);
      ctx.extra['streamAfterRecovery'] = await streamView(ctx.page, ctx.caseId);
      ctx.extra['expectedChunks'] = STREAM_COUNT;
    },
  };
}

function cardCase(kind: 'question' | 'permission', f: PushFault): CaseSpec {
  return {
    id: `${kind}-${f}`,
    size: 'phone',
    withPanel: false,
    ...PUSH_FAULTS[f],
    beforeFault: async (ctx) => {
      const tabId = await activeTabId(ctx.page);
      const id = uuid();
      ctx.extra['tabId'] = tabId ?? null;
      ctx.extra['requestId'] = id;
      await hostPush(
        kind === 'question'
          ? questionPush(id, tabId)
          : permissionPush(id, tabId),
      );
      ctx.extra['cardShownBeforeFault'] = await cardVisible(
        ctx.page,
        cardSelector(kind, id),
        8_000,
      );
    },
    afterRecovery: async (ctx) => {
      await ctx.page.waitForTimeout(2_000);
      ctx.extra['answer'] = await answerCard(
        ctx.page,
        kind,
        String(ctx.extra['requestId']),
      );
    },
  };
}

const questionWhileAway: CaseSpec = {
  id: 'question-pushed-while-away-bg-1min',
  size: 'phone',
  withPanel: false,
  ...PUSH_FAULTS['bg-1min'],
  duringFault: async (ctx) => {
    const id = uuid();
    ctx.extra['requestId'] = id;
    ctx.extra['tabId'] =
      (await activeTabId(ctx.page).catch(() => undefined)) ?? null;
    await hostPush(
      questionPush(id, (ctx.extra['tabId'] as string | null) ?? undefined),
    );
    // The desktop window gets the same push: record that it shows the card.
    if (host)
      ctx.extra['desktopShowsCard'] = await cardVisible(
        host.win,
        cardSelector('question', id),
        5_000,
      );
  },
  afterRecovery: async (ctx) => {
    await ctx.page.waitForTimeout(3_000);
    ctx.extra['cardShownAfterRecovery'] = await cardVisible(
      ctx.page,
      cardSelector('question', String(ctx.extra['requestId'])),
      3_000,
    );
  },
};

const PUSH_CASES: CaseSpec[] = [];
for (const f of Object.keys(PUSH_FAULTS) as PushFault[]) {
  PUSH_CASES.push(
    streamCase(f),
    cardCase('question', f),
    cardCase('permission', f),
  );
}
PUSH_CASES.push(questionWhileAway);

const PHONE_BASE = BASE_CASES.filter((c) => c.size === 'phone');
const DESKTOP_BASE = BASE_CASES.filter((c) => c.size === 'desktop');
const SECOND_TAB = PHONE_BASE.filter((c) => c.id === 'second-tab');

for (const spec of [
  ...PHONE_BASE.filter((c) => c.id !== 'second-tab'),
  ...PUSH_CASES,
  ...SECOND_TAB,
]) {
  test(spec.id, async () => {
    await runCase(spec);
  });
}

// ------------------------------------------------------------------ weak network, two tabs

test('weak-network-two-tabs', async () => {
  test.setTimeout(300_000);
  const c = await getClient('phone');
  if (!proxy) throw new Error('proxy missing');
  await ensureConnected(c.page);
  // Slow first, then the second tab of the same device opens inside the window.
  const start = Date.now();
  proxy.reset();
  proxy.setSlowDelay(Number(process.env['PTAH_CONTINUITY_SLOW_MS'] ?? 1500));
  proxy.setMode('slow');
  const tab2 = await c.context.newPage();
  attachHttpLog(tab2, 'tab2');
  await tab2.goto(`${proxy.origin}/`, { waitUntil: 'commit', timeout: 60_000 });
  await tab2.waitForTimeout(30_000);
  await shot(c.page, 'weak-network-two-tabs-tab1-during');
  await shot(tab2, 'weak-network-two-tabs-tab2-during');
  await c.page.bringToFront();
  await visibleWake(c.page);
  await tab2.waitForTimeout(30_000);
  proxy.setMode('normal');
  const end = Date.now();
  await tab2.waitForTimeout(3_000);
  const observedUntil = Date.now();
  const [first, second] = await Promise.all([dump(c.page), dump(tab2)]);
  const summarize = async (page: Page, d: ProbeDump) => {
    const inWin = d.events.filter((e) => e.t >= start && e.t <= observedUntil);
    const a = analyse(d, start, end, observedUntil);
    return {
      wsCloses: a.wsCloses,
      reconnected: a.reconnected,
      authenticated: inWin.filter((e) => e.type === 'ws-auth').length,
      wsOpened: inWin.filter((e) => e.type === 'ws-new').length,
      wsOpen: inWin.filter((e) => e.type === 'ws-open').length,
      wsClosed: inWin.filter((e) => e.type === 'ws-close').length,
      closeCodes: inWin
        .filter((e) => e.type === 'ws-close')
        .map(
          (e) =>
            `${String(e['code'])}${e['reason'] ? ' ' + String(e['reason']) : ''}`,
        ),
      titles: inWin
        .filter((e) => e.type === 'state' && e['shown'])
        .map((e) => String(e['title']))
        .filter((v, i, a) => i === 0 || a[i - 1] !== v),
      endOverlay: await overlayState(page),
    };
  };
  const tab1 = await summarize(c.page, first);
  const owner = await summarize(tab2, second);
  const wsCloses = [...tab1.wsCloses, ...owner.wsCloses].sort(
    (a, b) => a.dt - b.dt,
  );
  const combined = traffic(
    { events: [], state: null, frames: [...first.frames, ...second.frames] },
    start,
    observedUntil,
    ['tab1', 'tab2'],
  );
  await shot(c.page, 'weak-network-two-tabs-tab1-after');
  await shot(tab2, 'weak-network-two-tabs-tab2-after');
  await tab2.close();
  const accepted =
    tab1.wsOpened === 0 &&
    tab1.wsClosed === 1 &&
    tab1.wsCloses[0].code === 4411 &&
    tab1.reconnected === 0 &&
    owner.wsOpened === 1 &&
    owner.wsOpen === 1 &&
    owner.authenticated === 1 &&
    owner.wsClosed === 0 &&
    !owner.endOverlay.shown;
  record({
    id: 'weak-network-two-tabs',
    size: 'phone',
    ok: accepted,
    faultStart: start,
    faultEnd: end,
    tConnectedMs: null,
    tUsableMs: null,
    tUsableFirstMs: null,
    unusableSpansAfterFaultEnd: [],
    titles: [],
    wsOpened: tab1.wsOpened + owner.wsOpened,
    wsCloses,
    reconnectedEvents: tab1.reconnected + owner.reconnected,
    traffic: combined,
    before: null,
    after: null,
    stateLost: [],
    notes: [
      `slow mode ${proxy ? 'on' : ''} 60 s, delay per chunk both directions`,
    ],
    extra: { perTab: { tab1, tab2: owner } },
  });
  expect(accepted, 'weak-network-two-tabs: acceptance values missed').toBe(
    true,
  );
});

for (const spec of DESKTOP_BASE) {
  test(spec.id, async () => {
    await runCase(spec);
  });
}
