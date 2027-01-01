import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  chromium,
  expect,
  test,
  type Browser,
  type BrowserContext,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import {
  launchIsolated,
  rpc,
  seedWorkspace,
  type IsolatedElectronContext,
  type SeededRemoteWorkspace,
} from '../support/remote-client';

/*
 * Reproduction of two remote browser client errors (TASK_2026_2647):
 * a Markdown file link and a published HTML artifact both try to open the
 * detached Display window. Run only via
 * `bash apps/ptah-electron-e2e/scripts/run-remote-continuity.sh display-repro.measure.ts`.
 * All data is invented; the host is loopback-only in a temporary profile.
 * Raw results go to stdout as one `DISPLAY_REPRO_RESULT` JSON line.
 */

const OUT_DIR = path.resolve(
  __dirname,
  '../../../../.ptah/tmp/TASK_2026_2647_a572/display-repro',
);
const TITLE = 'Display repro report link and artifact';
const MARKER = 'Repro marker end of reply.';
const ARTIFACT_TITLE = 'Invented release dashboard';
const FENCE =
  '```ptah-ui display release\ntitle Release checklist\nstats\n  Reviewers | 2\n  Open items | 3\n```\n';

/*
 * A small tablet. The display covers the chat only below a 600 px chat host.
 * These sizes give a 640 px and a 524 px host; a 768 px wide portrait view has
 * the same layout as 720 px, so it stays above the limit and keeps the column.
 */
const TABLET_LANDSCAPE = { width: 720, height: 540 };
const TABLET_PORTRAIT = { width: 540, height: 720 };

type Size = 'phone' | 'desktop' | 'tablet';
const SIZES: Record<Size, Parameters<Browser['newContext']>[0]> = {
  phone: {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
  },
  desktop: { viewport: { width: 1280, height: 800 } },
  tablet: {
    viewport: TABLET_LANDSCAPE,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  },
};

const results: Record<string, unknown> = {};
let seed: SeededRemoteWorkspace | undefined;
let host: IsolatedElectronContext | undefined;
let browser: Browser | undefined;
let artifactId = '';
const consoleLog: Record<string, string[]> = {};

test.afterAll(async () => {
  await browser?.close().catch(() => undefined);
  await host?.app.close().catch(() => undefined);
  seed?.cleanup();
});

// ------------------------------------------------------------------ seed

function writeArtifact(userData: string, workspaceRoot: string): string {
  const root = path.join(userData, 'artifacts');
  const dir = path.join(root, artifactId);
  fs.mkdirSync(path.join(dir, '1'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '1', 'index.html'),
    '<!doctype html><html><head><title>Invented</title></head><body>' +
      '<h1>Invented release dashboard</h1><p>Seeded for the display repro. 3 open items.</p>' +
      '</body></html>\n',
    'utf8',
  );
  const record = {
    id: artifactId,
    title: ARTIFACT_TITLE,
    revision: 1,
    sessionId: 'tab-display-repro-seed',
    workspaceRoot: fs.realpathSync(workspaceRoot),
    viewerUrl: `ptah-artifact://${artifactId}/index.html`,
    createdAt: new Date(Date.now() - 300_000).toISOString(),
    savedPath: path.join(dir, '1', 'index.html'),
  };
  fs.writeFileSync(
    path.join(dir, 'metadata.json'),
    JSON.stringify(record),
    'utf8',
  );
  return dir;
}

function writeReproSession(s: SeededRemoteWorkspace): string {
  const id = randomUUID();
  const base = Date.now() - 600_000;
  let parentUuid: string | null = null;
  const lines: string[] = [];
  const push = (
    type: 'user' | 'assistant',
    message: Record<string, unknown>,
    sec: number,
  ): void => {
    const uuid = randomUUID();
    lines.push(
      JSON.stringify({
        type,
        message,
        uuid,
        parentUuid,
        timestamp: new Date(base + sec * 1000).toISOString(),
        sessionId: id,
        cwd: s.workspaceRoot,
        isSidechain: false,
        userType: 'external',
        version: '2.0.0',
      }),
    );
    parentUuid = uuid;
  };
  const assistant = (content: unknown[], sec: number): void =>
    push(
      'assistant',
      {
        id: `msg_${randomUUID().slice(0, 12)}`,
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        content,
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 900,
          output_tokens: 200,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
      sec,
    );
  const publishResult = {
    id: artifactId,
    title: ARTIFACT_TITLE,
    revision: 1,
    sessionId: 'tab-display-repro-seed',
    viewerUrl: `ptah-artifact://${artifactId}/index.html`,
    createdAt: new Date(base + 5_000).toISOString(),
    savedPath: '/invented/artifacts/index.html',
  };
  push('user', { role: 'user', content: TITLE }, 0);
  assistant(
    [
      {
        type: 'text',
        text: 'I will write the report and publish a dashboard.',
      },
    ],
    2,
  );
  assistant(
    [
      {
        type: 'tool_use',
        id: 'toolu_repro_pub',
        name: 'mcp__ptah__ptah_artifact_publish',
        input: {
          title: ARTIFACT_TITLE,
          html: '<h1>Invented release dashboard</h1>',
        },
      },
    ],
    4,
  );
  push(
    'user',
    {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'toolu_repro_pub',
          content: JSON.stringify(publishResult),
        },
      ],
    },
    5,
  );
  // The link and the fence sit in the turn-ending message: earlier messages fold under "Worked".
  assistant(
    [
      {
        type: 'text',
        text:
          'I wrote the report. Open [docs/report.md](docs/report.md) to read it.\n\n' +
          FENCE +
          `\nThe dashboard is published. ${MARKER}`,
      },
    ],
    7,
  );
  fs.writeFileSync(
    path.join(s.sessionsDir, `${id}.jsonl`),
    `${lines.join('\n')}\n`,
    'utf8',
  );
  return id;
}

function writeReport(s: SeededRemoteWorkspace): void {
  const docs = path.join(s.workspaceRoot, 'docs');
  fs.mkdirSync(path.join(docs, 'img'), { recursive: true });
  fs.writeFileSync(
    path.join(docs, 'report.md'),
    '# Invented quarterly report\n\n' +
      'Summary of invented numbers.\n\n' +
      '- Orders: 1200\n- Returns: 34\n- Open items: 3\n\n' +
      '![Local chart](img/chart.png)\n\n' +
      '![Remote badge](https://example.com/badge.png)\n',
    'utf8',
  );
  // 1x1 transparent PNG.
  fs.writeFileSync(
    path.join(docs, 'img', 'chart.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    ),
  );
}

// ------------------------------------------------------------------ probe

/** Runs before bridge.js in the remote page: records RPC calls, responses and pushes. */
function remoteProbe(): void {
  const w = window as unknown as Record<string, unknown>;
  if (w['__dp']) return;
  const dp = {
    calls: [] as unknown[],
    responses: [] as unknown[],
    pushes: [] as unknown[],
  };
  w['__dp'] = dp;
  const origSend = WebSocket.prototype.send;
  WebSocket.prototype.send = function (
    this: WebSocket,
    data: Parameters<WebSocket['send']>[0],
  ) {
    try {
      if (typeof data === 'string') {
        const m = JSON.parse(data) as {
          type?: string;
          payload?: { method?: string; correlationId?: string };
        };
        if (m?.type === 'rpc:call') {
          dp.calls.push({
            t: Date.now(),
            method: m.payload?.method,
            id: m.payload?.correlationId,
          });
        }
      }
    } catch {
      // Not JSON.
    }
    return origSend.call(this, data);
  };
  window.addEventListener(
    'message',
    (e: MessageEvent) => {
      const d = e.data as Record<string, unknown> | null;
      if (!d || typeof d !== 'object') return;
      if (d['type'] === 'rpc:response') {
        let data = '';
        try {
          data = JSON.stringify(d['data'] ?? null).slice(0, 400);
        } catch {
          data = '?';
        }
        dp.responses.push({
          t: Date.now(),
          id: d['correlationId'],
          success: d['success'],
          error: d['error'],
          errorCode: d['errorCode'],
          data,
        });
      } else {
        dp.pushes.push({ t: Date.now(), type: d['type'] });
      }
    },
    true,
  );
}

/** Same listener for the Electron desktop window, installed after load. */
async function installDesktopProbe(win: Page): Promise<void> {
  await win.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    if (w['__dp']) return;
    const dp = {
      calls: [] as unknown[],
      responses: [] as unknown[],
      pushes: [] as unknown[],
    };
    w['__dp'] = dp;
    try {
      const host = w['vscode'] as { postMessage: (m: unknown) => void };
      const orig = host.postMessage.bind(host);
      host.postMessage = (m: unknown) => {
        const msg = m as {
          type?: string;
          payload?: { method?: string; correlationId?: string };
        };
        if (msg?.type === 'rpc:call') {
          dp.calls.push({
            t: Date.now(),
            method: msg.payload?.method,
            id: msg.payload?.correlationId,
          });
        }
        orig(m);
      };
    } catch {
      // Frozen bridge: responses only.
    }
    window.addEventListener('message', (e: MessageEvent) => {
      const d = e.data as Record<string, unknown> | null;
      if (!d || typeof d !== 'object') return;
      if (d['type'] === 'rpc:response') {
        dp.responses.push({
          t: Date.now(),
          id: d['correlationId'],
          success: d['success'],
          error: d['error'],
          errorCode: d['errorCode'],
        });
      } else {
        dp.pushes.push({ t: Date.now(), type: d['type'] });
      }
    });
  });
}

interface RpcEntry {
  t: number;
  method?: string;
  id?: string;
  success?: boolean;
  error?: unknown;
  errorCode?: unknown;
  data?: string;
}

async function rpcSince(
  page: Page,
  since: number,
): Promise<{
  calls: string[];
  failed: RpcEntry[];
  all: RpcEntry[];
  pushes: string[];
}> {
  return page.evaluate((t0) => {
    const dp = (
      window as unknown as {
        __dp?: {
          calls: RpcEntry[];
          responses: RpcEntry[];
          pushes: Array<{ t: number; type: string }>;
        };
      }
    ).__dp;
    if (!dp) return { calls: [], failed: [], all: [], pushes: [] };
    const methods = new Map<string, string>();
    for (const c of dp.calls) if (c.id && c.method) methods.set(c.id, c.method);
    const all = dp.responses
      .filter((r) => r.t >= t0)
      .map((r) => ({ ...r, method: (r.id && methods.get(r.id)) || undefined }));
    return {
      calls: dp.calls.filter((c) => c.t >= t0).map((c) => String(c.method)),
      failed: all.filter((r) => r.success === false),
      all,
      pushes: dp.pushes.filter((p) => p.t >= t0).map((p) => p.type),
    };
  }, since) as Promise<{
    calls: string[];
    failed: RpcEntry[];
    all: RpcEntry[];
    pushes: string[];
  }>;
}

async function visibleMessages(
  page: Page,
): Promise<Array<{ sel: string; text: string }>> {
  return page.evaluate(() => {
    const out: Array<{ sel: string; text: string }> = [];
    const seen = new Set<string>();
    for (const el of Array.from(
      document.querySelectorAll(
        '[role="alert"],[role="status"],.alert,.toast,[data-testid*="error"],[data-testid*="banner"],[data-testid*="missing"]',
      ),
    )) {
      const r = el.getBoundingClientRect();
      const text = ((el as HTMLElement).innerText ?? '').trim();
      if (r.width <= 0 || r.height <= 0 || !text || seen.has(text)) continue;
      seen.add(text);
      out.push({
        sel:
          el.getAttribute('data-testid') ??
          el.getAttribute('role') ??
          String(el.className).slice(0, 40),
        text: text.slice(0, 300),
      });
    }
    return out;
  });
}

async function bodyLines(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    (document.body.innerText ?? '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0),
  );
}

function newLines(before: string[], after: string[]): string[] {
  const seen = new Set(before);
  return after.filter((l) => !seen.has(l)).slice(0, 40);
}

async function windowsOf(
  app: ElectronApplication,
): Promise<
  Array<{ id: number; title: string; url: string; visible: boolean }>
> {
  return app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((w) => ({
      id: w.id,
      title: w.getTitle(),
      url: w.webContents.getURL(),
      visible: w.isVisible(),
    })),
  );
}

async function frames(
  page: Page,
): Promise<Array<{ src: string; testid: string | null }>> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('iframe')).map((f) => ({
      src: f.getAttribute('src') ?? f.src,
      testid:
        f.getAttribute('data-testid') ??
        f.closest('[data-testid]')?.getAttribute('data-testid') ??
        null,
    })),
  );
}

async function presence(page: Page): Promise<Record<string, number>> {
  return page.evaluate(() => {
    const vis = (sel: string): number =>
      Array.from(document.querySelectorAll(sel)).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }).length;
    return {
      turnArtifact: vis('[data-testid="chat-turn-artifact"]'),
      turnArtifactReadonly: vis('[data-testid="chat-turn-artifact-readonly"]'),
      artifactCard: vis('[data-testid="artifact-card"]'),
      artifactCardOpen: vis('[data-testid="artifact-card-open"]'),
      artifactViewer: vis('[data-testid="artifact-viewer"]'),
      artifactViewerError: vis('[data-testid="artifact-viewer-error"]'),
      displayPanelArtifactViewer: vis(
        '[data-testid="display-panel-artifact-viewer"]',
      ),
      displayPanelArtifactMissing: vis(
        '[data-testid="display-panel-artifact-missing"]',
      ),
      displayChip: vis('[data-testid="ptah-ui-display-chip-open"]'),
      toolArtifactLine: vis('[data-testid="tool-artifact-line"]'),
      reportLink: Array.from(
        document.querySelectorAll('ptah-chat-view a'),
      ).filter(
        (a) =>
          (a.textContent ?? '').includes('docs/report.md') &&
          a.getBoundingClientRect().width > 0,
      ).length,
      reportHeadingShown: Array.from(document.querySelectorAll('h1,h2')).filter(
        (h) => (h.textContent ?? '').includes('Invented quarterly report'),
      ).length,
    };
  });
}

function relevantConsole(key: string): string[] {
  return (consoleLog[key] ?? [])
    .filter((l) =>
      /ptah-artifact|artifact|display|error|refus|denied|not allowed|CSP|Content Security/i.test(
        l,
      ),
    )
    .slice(-30);
}

async function shot(page: Page, name: string): Promise<string> {
  const file = path.join(OUT_DIR, `${name}.png`);
  await page.screenshot({ path: file }).catch(() => undefined);
  return path.basename(file);
}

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

function attachConsole(page: Page, key: string): void {
  consoleLog[key] = consoleLog[key] ?? [];
  page.on('console', (m) =>
    consoleLog[key].push(`[${m.type()}] ${m.text().slice(0, 400)}`),
  );
  page.on('pageerror', (e) =>
    consoleLog[key].push(`[pageerror] ${e.message.slice(0, 400)}`),
  );
  page.on('requestfailed', (r) =>
    consoleLog[key].push(
      `[requestfailed] ${r.url().slice(0, 200)} ${r.failure()?.errorText ?? ''}`,
    ),
  );
}

// ------------------------------------------------------------------ host and pairing

async function enableLoopbackHost(win: Page): Promise<number> {
  const before = await rpc<{ state?: string }>(win, 'remoteAccess:getStatus');
  if (before.data?.state !== 'local-only') {
    // The dev port (47821) is fixed: wait while another isolated run holds it.
    const deadline = Date.now() + 480_000;
    for (;;) {
      const enabled = await rpc<{ ok?: boolean; cause?: { kind?: string } }>(
        win,
        'remoteAccess:enable',
      );
      if (enabled.success && enabled.data?.ok === true) break;
      if (
        enabled.data?.cause?.kind !== 'port-in-use' ||
        Date.now() > deadline
      ) {
        throw new Error(
          `remoteAccess:enable failed: ${JSON.stringify(enabled)}`,
        );
      }
      results['portWaits'] = Number(results['portWaits'] ?? 0) + 1;
      await win.waitForTimeout(10_000);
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
      `Refusing non-loopback remote access (state=${String(state)})`,
    );
  }
  const port = status.data?.ports?.local;
  if (typeof port !== 'number' || port <= 0)
    throw new Error(`unexpected local port: ${JSON.stringify(status)}`);
  return port;
}

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
/** The host allows one paired client: the desktop size reuses the phone's stored pairing. */
let pairedState: StorageState | undefined;

async function pair(
  size: Size,
): Promise<{ context: BrowserContext; page: Page; port: number }> {
  if (!host) throw new Error('host missing');
  const port = await enableLoopbackHost(host.win);
  if (pairedState) {
    browser ??= await chromium.launch();
    const context = await browser.newContext({
      ...SIZES[size],
      storageState: pairedState,
    });
    await context.addInitScript(remoteProbe);
    const page = await context.newPage();
    attachConsole(page, size);
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForSelector('ptah-electron-shell', { timeout: 90_000 });
    return { context, page, port };
  }
  const reply = await rpc<{ code?: string; pairingCode?: { code?: string } }>(
    host.win,
    'remoteAccess:createPairingCode',
    {
      scope: 'loopback',
    },
  );
  const code = reply.data?.code ?? reply.data?.pairingCode?.code;
  if (!reply.success || !code)
    throw new Error(`createPairingCode failed: ${JSON.stringify(reply)}`);
  browser ??= await chromium.launch();
  const context = await browser.newContext(SIZES[size]);
  await context.addInitScript(remoteProbe);
  const page = await context.newPage();
  attachConsole(page, size);
  await page.goto(`http://127.0.0.1:${port}/pair`);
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
  return { context, page, port };
}

async function sessionShown(page: Page): Promise<boolean> {
  return page.evaluate(
    (args) => {
      const views = Array.from(document.querySelectorAll('ptah-chat-view'));
      return views.some((el) => {
        const r = el.getBoundingClientRect();
        const text = el.textContent ?? '';
        return r.width > 0 && r.height > 0 && text.includes(args.marker);
      });
    },
    { marker: MARKER },
  );
}

/** Clicks the transcript anchor whose text is docs/report.md; returns its href. */
async function clickReportLink(page: Page): Promise<unknown> {
  const link = page
    .locator('ptah-chat-view a', { hasText: 'docs/report.md' })
    .first();
  const info = await link
    .evaluate((a) => ({
      href: a.getAttribute('href'),
      outer: a.outerHTML.slice(0, 300),
    }))
    .catch((e) => ({ href: null, outer: String(e).slice(0, 200) }));
  await link.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => undefined);
  await link.click({ timeout: 10_000 });
  return info;
}

async function openSession(page: Page, size: Size | 'electron'): Promise<void> {
  if (await sessionShown(page)) return;
  if (
    size === 'electron' &&
    (await domClick(page, '[data-testid="onboarding-back-to-chat"]'))
  ) {
    await page.waitForTimeout(2_000);
  }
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
  if (!opened) {
    // Fallback: a session list that shows titles directly (desktop sidebar).
    const direct = page.getByText(TITLE).first();
    if ((await direct.count()) > 0 && (await direct.isVisible())) {
      await direct.click();
      await page.waitForTimeout(2_000);
      if (await sessionShown(page)) return;
    }
    const ids = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid]'))
        .filter((el) => el.getBoundingClientRect().width > 0)
        .map((el) => el.getAttribute('data-testid'))
        .filter((v, i, a) => a.indexOf(v) === i)
        .slice(0, 80),
    );
    results[`openSession-${size}-testids`] = ids;
    await shot(page, `debug-open-${size}`);
    throw new Error('no previous-sessions entry point found');
  }
  await page.waitForTimeout(1_200);
  if (size === 'phone')
    await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(500);
  await page.getByText(TITLE).last().click();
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
    (m) =>
      Array.from(document.querySelectorAll('ptah-chat-view')).some((el) =>
        (el.textContent ?? '').includes(m),
      ),
    MARKER,
    { timeout: 20_000 },
  );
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

async function hostPush(message: unknown): Promise<unknown> {
  if (!host) throw new Error('host missing');
  return host.app.evaluate((_e, msg) => {
    const hook = (globalThis as Record<string, unknown>)[
      '__ptahE2eRemotePush'
    ] as { send(m: unknown): boolean } | undefined;
    if (!hook)
      throw new Error('push hook not installed (needs PTAH_E2E_REMOTE_PUSH=1)');
    return hook.send(msg);
  }, message);
}

function artifactPush(sessionId: string): unknown {
  return {
    type: 'artifact:published',
    payload: {
      id: artifactId,
      title: ARTIFACT_TITLE,
      revision: 1,
      sessionId,
      viewerUrl: `ptah-artifact://${artifactId}/index.html`,
      createdAt: new Date().toISOString(),
    },
  };
}

function questionPush(tabId: string): unknown {
  return {
    type: 'ask-user-question:request',
    payload: {
      id: randomUUID(),
      toolName: 'AskUserQuestion',
      questions: [
        {
          question: 'Which release channel should the demo use?',
          header: 'Channel',
          options: [
            { label: 'Stable', description: 'Invented option one' },
            { label: 'Beta', description: 'Invented option two' },
          ],
          multiSelect: false,
        },
      ],
      timestamp: Date.now(),
      timeoutAt: 0,
      tabId,
    },
  };
}

/** One observed action: click or push, then what the page, the RPCs and the host windows show. */
async function observe(
  page: Page,
  key: string,
  label: string,
  action: () => Promise<unknown>,
  waitMs = 4_000,
): Promise<Record<string, unknown>> {
  if (!host) throw new Error('host missing');
  const winsBefore = await windowsOf(host.app);
  const linesBefore = await bodyLines(page);
  const consoleMark = (consoleLog[key] ?? []).length;
  const t0 = await page.evaluate(() => Date.now());
  let actionResult: unknown;
  let actionError: string | null = null;
  try {
    actionResult = await action();
  } catch (error) {
    actionError = String(error).slice(0, 300);
  }
  await page.waitForTimeout(waitMs);
  const rpcInfo = await rpcSince(page, t0);
  const winsAfter = await windowsOf(host.app);
  return {
    label,
    actionResult,
    actionError,
    visibleMessages: await visibleMessages(page),
    newText: newLines(linesBefore, await bodyLines(page)),
    rpcCalls: rpcInfo.calls,
    rpcFailed: rpcInfo.failed,
    rpcResponses: rpcInfo.all.map(
      (r) =>
        `${r.method ?? r.id}:${String(r.success)}${r.error ? ` ${String(r.error)}` : ''}${r.errorCode ? ` [${String(r.errorCode)}]` : ''}`,
    ),
    pushes: rpcInfo.pushes,
    presence: await presence(page),
    iframes: await frames(page),
    hostWindowsBefore: winsBefore.length,
    hostWindowsAfter: winsAfter.length,
    hostWindows: winsAfter,
    console: (consoleLog[key] ?? [])
      .slice(consoleMark)
      .filter((l) =>
        /ptah-artifact|artifact|display|error|refus|denied|CSP|Content Security|warn/i.test(
          l,
        ),
      )
      .slice(0, 25),
  };
}

async function step<T>(
  name: string,
  fn: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await fn();
  } catch (error) {
    results[`${name}:error`] = String(error).slice(0, 500);
    return undefined;
  }
}

// ------------------------------------------------------------------ remote steps

async function remoteRun(size: Size): Promise<void> {
  const r: Record<string, unknown> = {};
  results[size] = r;
  const { context, page } = await pair(size);
  try {
    await openSession(page, size);
    r['tabId'] = await activeTabId(page);
    r['initialPresence'] = await presence(page);
    r['initialArtifactsList'] = (await rpcSince(page, 0)).all.filter(
      (x) => x.method === 'artifacts:list',
    );
    await shot(page, `1-session-${size}`);

    // Step 2: the Markdown file link.
    await step(`${size}:2`, async () => {
      r['step2_link'] = await observe(
        page,
        size,
        'click docs/report.md link',
        async () => {
          return clickReportLink(page);
        },
      );
      await shot(page, `2-link-${size}`);
    });

    // Step 3: push artifact:published for the open tab.
    await step(`${size}:3`, async () => {
      const tabId = (await activeTabId(page)) ?? String(r['tabId'] ?? '');
      r['step3_push'] = await observe(
        page,
        size,
        `push artifact:published sessionId=${tabId}`,
        () => hostPush(artifactPush(tabId)),
      );
      await shot(page, `3-push-${size}`);
      const open = page
        .locator('[data-testid="artifact-card-open"]:visible')
        .first();
      if ((await open.count()) > 0) {
        r['step3_open'] = await observe(
          page,
          size,
          'click artifact-card-open',
          () => open.click({ timeout: 10_000 }),
        );
        await shot(page, `3-open-${size}`);
        const full = page
          .locator('[data-testid="artifact-card-fullscreen"]:visible')
          .first();
        if ((await full.count()) > 0) {
          r['step3_fullscreen'] = await observe(
            page,
            size,
            'click artifact-card-fullscreen',
            () => full.click({ timeout: 10_000 }),
          );
          await shot(page, `3-fullscreen-${size}`);
        }
      } else {
        r['step3_open'] = 'no visible artifact-card-open';
      }
    });

    // Step 4: the ptah-ui display chip.
    await step(`${size}:4`, async () => {
      await page.keyboard.press('Escape').catch(() => undefined);
      const chip = page
        .locator('ptah-chat-view [data-testid="ptah-ui-display-chip-open"]')
        .first();
      if ((await chip.count()) > 0) {
        r['step4_chip'] = await observe(
          page,
          size,
          'click ptah-ui display chip',
          async () => {
            await chip
              .scrollIntoViewIfNeeded({ timeout: 5_000 })
              .catch(() => undefined);
            await chip
              .click({ timeout: 10_000 })
              .catch(() =>
                domClick(
                  page,
                  'ptah-chat-view [data-testid="ptah-ui-display-chip-open"]',
                ),
              );
            return chip
              .evaluate((el) => (el as HTMLElement).innerText.trim())
              .catch(() => null);
          },
        );
      } else {
        r['step4_chip'] = {
          label: 'no visible ptah-ui-display-chip-open',
          presence: await presence(page),
        };
      }
      await shot(page, `4-chip-${size}`);
    });

    // Step 4b: the in-page display sheet at phone widths, in both themes.
    if (size === 'phone') {
      await step(`${size}:4b`, async () => {
        const sheet: Record<string, unknown> = {};
        r['step4b_sheet'] = sheet;
        const probe = (): Promise<Record<string, unknown>> =>
          page.evaluate(() => {
            const el = document.querySelector('ptah-remote-display-sheet');
            const box = (sel: string): unknown => {
              const b = el?.querySelector(sel);
              const r = b?.getBoundingClientRect();
              return r
                ? { w: Math.round(r.width), h: Math.round(r.height) }
                : null;
            };
            const active = document.activeElement as HTMLElement | null;
            const chat = document.querySelector('ptah-chat-view');
            const inertHost = chat?.querySelector('[inert]');
            return {
              sheetShown: !!el,
              role: el?.firstElementChild?.getAttribute('role') ?? null,
              activeLabel:
                active?.getAttribute('aria-label') ?? active?.tagName ?? null,
              activeInSheet: !!(active && el?.contains(active)),
              chatInert: !!inertHost,
              inertOwner: inertHost
                ? inertHost.tagName +
                  '.' +
                  String(inertHost.className).slice(0, 60) +
                  (inertHost.hasAttribute('data-glass-surface')
                    ? ' [chat column]'
                    : '')
                : null,
              close: box('[aria-label="Close display"]'),
              pin: box(
                '[data-testid="remote-display-pin"], button[aria-pressed]',
              ),
              pills: box('.dp-pill'),
              docOverflowX:
                document.documentElement.scrollWidth > window.innerWidth,
              text: (el as HTMLElement | null)?.innerText.slice(0, 160) ?? null,
            };
          });
        const light = async (on: boolean): Promise<void> => {
          await page.evaluate((mode) => {
            const root = document.documentElement;
            root.setAttribute('data-theme', mode ? 'anubis-light' : 'anubis');
            root.setAttribute('data-theme-mode', mode ? 'light' : 'dark');
          }, on);
          await page.waitForTimeout(600);
        };
        const chipSel =
          'ptah-chat-view [data-testid="ptah-ui-display-chip-open"]';
        for (const width of [390, 360]) {
          await page.setViewportSize({ width, height: 844 });
          await page.waitForTimeout(500);
          // The chip step left the sheet open at 390; reopen after a close.
          if (!(await page.locator('ptah-remote-display-sheet').count())) {
            await domClick(page, chipSel);
            await page.waitForTimeout(800);
          }
          for (const mode of ['dark', 'light'] as const) {
            await light(mode === 'light');
            sheet[`chip-${width}-${mode}`] = await probe();
            await shot(page, `v-chip-${width}-${mode}`);
          }
          await light(false);
          // Escape closes the sheet; focus must return to a real element.
          await page.keyboard.press('Escape');
          await page.waitForTimeout(600);
          sheet[`afterEscape-${width}`] = await probe();
          // The report card opens the "not available" note.
          const open = page
            .locator('[data-testid="artifact-card-open"]:visible')
            .first();
          if ((await open.count()) > 0) {
            await open.click({ timeout: 10_000 }).catch(() => undefined);
            await page.waitForTimeout(800);
            for (const mode of ['dark', 'light'] as const) {
              await light(mode === 'light');
              sheet[`note-${width}-${mode}`] = await probe();
              await shot(page, `v-note-${width}-${mode}`);
            }
            await light(false);
            const other = page.getByText('Show other displays').first();
            if ((await other.count()) > 0) {
              await other.click({ timeout: 5_000 }).catch(() => undefined);
              await page.waitForTimeout(600);
              sheet[`afterShowOther-${width}`] = await probe();
              await shot(page, `v-after-other-${width}`);
            }
          } else {
            sheet[`note-${width}`] = 'no visible artifact-card-open';
          }
          await page.keyboard.press('Escape');
          await page.waitForTimeout(400);
        }
        sheet['hostWindows'] = (await windowsOf(host!.app)).length;
        await page.setViewportSize({ width: 390, height: 844 });
      });
    }

    // Step 4c: a question that arrives while the sheet covers the chat.
    if (size === 'phone') {
      await step(`${size}:4c`, async () => {
        const out: Record<string, unknown> = {};
        r['step4c_needsYou'] = out;
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(400);
        const chipSel =
          'ptah-chat-view [data-testid="ptah-ui-display-chip-open"]';
        if (!(await page.locator('ptah-remote-display-sheet').count())) {
          await domClick(page, chipSel);
          await page.waitForTimeout(800);
        }
        const tabId = (await activeTabId(page)) ?? '';
        const state = (): Promise<Record<string, unknown>> =>
          page.evaluate(() => {
            const sheet = document.querySelector('ptah-remote-display-sheet');
            const live = sheet?.querySelector('[role="status"]');
            const btn = Array.from(
              sheet?.querySelectorAll('button') ?? [],
            ).find((b) => /go to chat/i.test(b.textContent ?? ''));
            const rect = btn?.getBoundingClientRect();
            const active = document.activeElement as HTMLElement | null;
            return {
              sheetShown: !!sheet,
              statusText:
                (live as HTMLElement | null)?.innerText?.trim() ?? null,
              goToChat: rect
                ? { w: Math.round(rect.width), h: Math.round(rect.height) }
                : null,
              activeLabel:
                active?.getAttribute('aria-label') ?? active?.tagName ?? null,
              questionInChat: (
                document.querySelector('ptah-chat-view')?.textContent ?? ''
              ).includes('Which release channel'),
              docOverflowX:
                document.documentElement.scrollWidth > window.innerWidth,
            };
          });
        out['before'] = await state();
        await hostPush(questionPush(tabId));
        await page.waitForTimeout(1_200);
        out['arrived'] = await state();
        for (const mode of ['dark', 'light'] as const) {
          await page.evaluate((light) => {
            const root = document.documentElement;
            root.setAttribute('data-theme', light ? 'anubis-light' : 'anubis');
            root.setAttribute('data-theme-mode', light ? 'light' : 'dark');
          }, mode === 'light');
          await page.waitForTimeout(500);
          await shot(page, `v-needs-you-390-${mode}`);
        }
        await page.evaluate(() => {
          const root = document.documentElement;
          root.setAttribute('data-theme', 'anubis');
          root.setAttribute('data-theme-mode', 'dark');
        });
        const go = page.getByRole('button', { name: /go to chat/i }).first();
        out['goClick'] = await go
          .click({ timeout: 5_000 })
          .then(() => 'clicked')
          .catch((e) => String(e).slice(0, 200));
        await page.waitForTimeout(800);
        out['after'] = await state();
        await shot(page, 'v-needs-you-after-go-390');
      });
    }

    // Step 5: reload.
    await step(`${size}:5`, async () => {
      const t0 = await page.evaluate(() => Date.now());
      await page.reload();
      await page.waitForSelector('ptah-electron-shell', { timeout: 90_000 });
      await page.waitForTimeout(6_000);
      const restored = await sessionShown(page);
      if (!restored)
        await openSession(page, size).catch(
          (e) => (r['step5_reopenError'] = String(e).slice(0, 200)),
        );
      await page.waitForTimeout(3_000);
      const info = await rpcSince(page, 0);
      r['step5_reload'] = {
        sessionRestoredByReload: restored,
        tabId: await activeTabId(page),
        artifactsList: info.all.filter((x) => x.method === 'artifacts:list'),
        failed: info.failed,
        presence: await presence(page),
        visibleMessages: await visibleMessages(page),
        tSinceReloadMs: (await page.evaluate(() => Date.now())) - t0,
      };
      await shot(page, `5-reload-${size}`);
    });

    // Light theme: only when a UI control exists for it.
    if (size === 'phone') {
      r['themeControl'] = await page.evaluate(() =>
        Array.from(
          document.querySelectorAll('button,[role="button"],[role="menuitem"]'),
        )
          .filter((el) =>
            /theme|light mode|dark mode/i.test(
              `${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''}`,
            ),
          )
          .map(
            (el) =>
              el.getAttribute('aria-label') ?? el.getAttribute('title') ?? '',
          )
          .slice(0, 5),
      );
      const ctl = page
        .locator('[aria-label*="theme" i]:visible, [title*="theme" i]:visible')
        .first();
      if ((await ctl.count()) > 0) {
        await ctl.click({ timeout: 5_000 }).catch(() => undefined);
        await page.waitForTimeout(1_500);
        r['themeAfter'] = await page.evaluate(() =>
          document.documentElement.getAttribute('data-theme'),
        );
        await shot(page, `light-${size}`);
      }
    }
    r['consoleRelevant'] = relevantConsole(size);
  } finally {
    pairedState ??= await context.storageState().catch(() => undefined);
    await context.close().catch(() => undefined);
  }
}

// ------------------------------------------------------------------ tablet rotation

/** The agent writes a display block in a live turn; the turn stays open. */
function displayTurnPushes(tabId: string): unknown[] {
  const sessionId = String(results['sessionId']);
  const messageId = `probe-msg-pin-${Date.now()}`;
  const chunk = (event: Record<string, unknown>): unknown => ({
    type: 'chat:chunk',
    payload: {
      tabId,
      sessionId,
      event: { sessionId, timestamp: Date.now(), ...event },
    },
  });
  return [
    chunk({
      id: `${messageId}-gen`,
      eventType: 'turn_state',
      messageId: `turn-state-${sessionId}`,
      phase: 'generating',
      revision: Math.floor(Date.now() / 1000),
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason: null,
    }),
    chunk({
      id: `${messageId}-start`,
      eventType: 'message_start',
      messageId,
      role: 'assistant',
    }),
    chunk({
      id: `${messageId}-text`,
      eventType: 'text_delta',
      messageId,
      blockIndex: 0,
      delta: `Here is the checklist.\n\n${FENCE}\nI continue with the release. `,
    }),
  ];
}

/**
 * Step 4d: an agent-opened display on a tablet that turns from landscape to
 * portrait. Without the pin it must not cover the chat; with the pin it must.
 */
async function pinRotationRun(): Promise<void> {
  const out: Record<string, unknown> = {
    landscape: TABLET_LANDSCAPE,
    portrait: TABLET_PORTRAIT,
  };
  results['step4d_pinRotation'] = out;
  const { context, page } = await pair('tablet');
  try {
    // The previous-sessions list is reached at a wide size, as on the phone.
    await page.setViewportSize({ width: 1280, height: 800 });
    await openSession(page, 'tablet');
    const sheet = page.locator('ptah-remote-display-sheet:visible');
    const needsYou = sheet.getByRole('status').first();
    const pin = page.getByTestId('remote-display-pin');
    const rotate = async (
      name: string,
      viewport: { width: number; height: number },
    ): Promise<void> => {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(1_000);
      out[name] = await page.evaluate(() => {
        const width = (selector: string): number | null => {
          const el = Array.from(document.querySelectorAll(selector)).find(
            (e) => e.getBoundingClientRect().width > 0,
          );
          return el ? Math.round(el.getBoundingClientRect().width) : null;
        };
        return {
          chatWidth: width('ptah-chat-view'),
          sheetWidth: width('ptah-remote-display-sheet'),
        };
      });
    };
    const bothThemes = async (name: string): Promise<void> => {
      for (const mode of ['light', 'dark'] as const) {
        await page.evaluate((light) => {
          const root = document.documentElement;
          root.setAttribute('data-theme', light ? 'anubis-light' : 'anubis');
          root.setAttribute('data-theme-mode', light ? 'light' : 'dark');
        }, mode === 'light');
        await page.waitForTimeout(600);
        await shot(page, `${name}-${mode}`);
      }
    };

    await rotate('beforeDisplay', TABLET_LANDSCAPE);
    await expect(sheet).toHaveCount(0);

    // The agent opens the display, so it shows as a column.
    const tabId = (await activeTabId(page)) ?? '';
    for (const message of displayTurnPushes(tabId)) {
      await hostPush(message);
      await page.waitForTimeout(150);
    }
    await expect(sheet).toHaveAttribute('role', 'region');
    await rotate('agentOpenedLandscape', TABLET_LANDSCAPE);

    // Control: without the pin the display must not cover the chat.
    await rotate('controlPortrait', TABLET_PORTRAIT);
    await expect(sheet).toHaveCount(0);
    await shot(page, 'v-pin-control-portrait-dark');
    await rotate('controlLandscape', TABLET_LANDSCAPE);
    await expect(sheet).toHaveAttribute('role', 'region');

    await pin.click();
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    await bothThemes('v-pin-landscape');

    await rotate('pinnedPortrait', TABLET_PORTRAIT);
    await expect(sheet).toHaveAttribute('role', 'dialog');
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    await expect(needsYou).toHaveText('');
    await bothThemes('v-pin-portrait');

    await hostPush(questionPush(tabId));
    await expect(needsYou).toHaveText('Ptah needs you: a question is waiting.');
    await expect(sheet).toHaveAttribute('role', 'dialog');
    await bothThemes('v-pin-portrait-needs-you');
    out['passed'] = true;
  } catch (error) {
    await shot(page, 'debug-pin-rotation');
    throw error;
  } finally {
    await context.close().catch(() => undefined);
  }
}

// ------------------------------------------------------------------ desktop control

async function desktopControl(): Promise<void> {
  if (!host) throw new Error('host missing');
  const r: Record<string, unknown> = {};
  results['electron'] = r;
  const win = host.win;
  attachConsole(win, 'electron');
  r['viewportAtStart'] = await win.evaluate(() => ({
    w: window.innerWidth,
    h: window.innerHeight,
  }));
  await host.app
    .evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(1280, 860),
    )
    .catch(() => undefined);
  await win.waitForTimeout(1_000);
  await installDesktopProbe(win);
  await openSession(win, 'electron');
  const tabId = await activeTabId(win);
  r['tabId'] = tabId;
  r['viewport'] = await win.evaluate(() => ({
    w: window.innerWidth,
    h: window.innerHeight,
  }));
  await shot(win, '6-session-electron');

  const displayShot = async (name: string): Promise<unknown> => {
    const pages = host?.app.windows() ?? [];
    const other = pages.filter((p) => p !== win);
    const out: unknown[] = [];
    for (const [i, p] of other.entries()) {
      await p.waitForTimeout(1_500);
      out.push({
        url: p.url(),
        iframes: await frames(p).catch(() => []),
        text: (await p
          .evaluate(() => (document.body.innerText ?? '').slice(0, 400))
          .catch(() => '')) as string,
        shot: await shot(p, `${name}-${i}`),
      });
    }
    return out;
  };

  await step('electron:2', async () => {
    r['step2_link'] = await observe(
      win,
      'electron',
      'click docs/report.md link (desktop)',
      async () => {
        return clickReportLink(win);
      },
      5_000,
    );
    await shot(win, '6-link-electron');
    r['step2_displayWindows'] = await displayShot('6-link-display-window');
  });

  await step('electron:3', async () => {
    const t = (await activeTabId(win)) ?? tabId ?? '';
    r['step3_push'] = await observe(
      win,
      'electron',
      `push artifact:published sessionId=${t} (desktop)`,
      () => hostPush(artifactPush(t)),
      5_000,
    );
    await shot(win, '6-push-electron');
    r['step3_displayWindows'] = await displayShot('6-push-display-window');
    const open = win
      .locator('[data-testid="artifact-card-open"]:visible')
      .first();
    if ((await open.count()) > 0) {
      r['step3_open'] = await observe(
        win,
        'electron',
        'click artifact-card-open (desktop)',
        () => open.click({ timeout: 10_000 }),
        5_000,
      );
      await shot(win, '6-open-electron');
      r['step3_openDisplayWindows'] = await displayShot(
        '6-open-display-window',
      );
    } else {
      r['step3_open'] = 'no visible artifact-card-open';
    }
  });
  r['consoleRelevant'] = relevantConsole('electron');
}

// ------------------------------------------------------------------ test

test('display-repro', async () => {
  test.setTimeout(590_000);
  if (process.env['PTAH_MOBILE_GUARD_SANDBOX'] !== '1') {
    throw new Error(
      'Refusing to run outside the sandbox. Use run-remote-continuity.sh.',
    );
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  artifactId = randomUUID();
  seed = seedWorkspace();
  writeReport(seed);
  writeArtifact(seed.userDataDir, seed.workspaceRoot);
  results['sessionId'] = writeReproSession(seed);
  results['artifactId'] = artifactId;

  host = await launchIsolated(seed, { PTAH_E2E_REMOTE_PUSH: '1' });
  const userData = await host.app.evaluate(({ app }) =>
    app.getPath('userData'),
  );
  results['userData'] = userData;
  if (path.resolve(userData) !== path.resolve(seed.userDataDir)) {
    if (path.resolve(userData).startsWith(path.resolve(seed.base) + path.sep)) {
      results['artifactDir'] = writeArtifact(userData, seed.workspaceRoot);
    } else {
      results['artifactDir'] =
        `skipped: userData outside the temp base (${userData})`;
    }
  }
  results['hostWindowsAtStart'] = await windowsOf(host.app);

  await step('phone', () => remoteRun('phone'));
  await step('tablet:4d', () => pinRotationRun());
  await step('desktop', () => remoteRun('desktop'));
  await step('electron', () => desktopControl());

  // One JSON line for the log; repro.md is written from it.
  console.log(`DISPLAY_REPRO_RESULT ${JSON.stringify(results)}`);
  // The rotation step is a check, not only a measure.
  expect(results['tablet:4d:error']).toBeUndefined();
});
