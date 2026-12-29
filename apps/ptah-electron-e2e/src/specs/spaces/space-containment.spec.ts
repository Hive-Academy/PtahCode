/**
 * Spaces (issue 2016): containment of the real `ptah-space:` frame
 * (`implementation-plan.md` 9, B3).
 *
 * The documents come from `PTAH_E2E_SPACE_FIXTURE_DIR` until the app
 * connection manager exists. Each CSP is built from metadata by
 * `buildSpaceCsp`, as for a real app.
 */
import * as fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  expect,
  test,
  type ElectronApplication,
  type Frame,
  type Page,
} from '@playwright/test';
import { launchPtah } from '../../support/electron-launcher';
import { startSpaceSampleApp } from '../../support/spaces-sample-app/start';

const REPO = path.resolve(__dirname, '../../../../..');
const ATTACKS = path.join(REPO, '.ptah/specs/TASK_2026_497_debb/fixtures');
const PUBLIC_SERVER = 'https://app.example.com/mcp';
const HOSTILE_CSP = {
  connectDomains: ['*', 'https:', 'https://a.example.com; script-src *'],
  resourceDomains: ['*', "'unsafe-eval'", 'http://127.0.0.1:1', 'data:'],
  frameDomains: ['https://evil-phish.example.com'],
};

interface Space {
  host: string;
  spaceKey: string;
  origin: string;
  url: string;
}

let fixtures: string;
let app: ElectronApplication;
let page: Page;
let spaceCount = 0;
const mainOutput: string[] = [];

/** A base32 name that no other test uses. */
function uniqueName(length: number): string {
  spaceCount += 1;
  const digits = [...String(spaceCount)].map((d) => 'abcdefghij'[Number(d)]);
  return digits.join('').padStart(length, 'z');
}

function openSpace(
  html: string,
  options: { csp?: unknown; serverUrl?: string; host?: string } = {},
): Space {
  const host = options.host ?? uniqueName(26);
  const spaceKey = uniqueName(16);
  const name = path.join(fixtures, `${host}.${spaceKey}`);
  fs.writeFileSync(`${name}.html`, html);
  fs.writeFileSync(
    `${name}.json`,
    JSON.stringify({
      serverUrl: options.serverUrl ?? PUBLIC_SERVER,
      csp: options.csp ?? {},
    }),
  );
  const origin = `ptah-space://${host}`;
  return { host, spaceKey, origin, url: `${origin}/s/${spaceKey}/index.html` };
}

/** Inserts the frame as the shell does, and counts the messages it gets. */
async function insert(space: Space): Promise<void> {
  await page.evaluate((src) => {
    document.getElementById('space-frame')?.remove();
    const w = window as unknown as {
      __spaceMessages: unknown[];
      __spaceListener?: (event: MessageEvent) => void;
    };
    w.__spaceMessages = [];
    if (!w.__spaceListener) {
      w.__spaceListener = (event) => w.__spaceMessages.push(event.data);
      window.addEventListener('message', w.__spaceListener);
    }
    const frame = document.createElement('iframe');
    frame.id = 'space-frame';
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    frame.setAttribute('allow', '');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.style.cssText =
      'position:fixed;right:0;bottom:0;width:400px;height:300px;z-index:99999';
    frame.src = src;
    document.body.append(frame);
  }, space.url);
}

async function mount(space: Space): Promise<Frame> {
  await insert(space);
  await expect
    .poll(() => page.frames().some((f) => f.url() === space.url))
    .toBe(true);
  const frame = page.frames().find((f) => f.url() === space.url) as Frame;
  await frame.waitForLoadState('load');
  return frame;
}

const teardowns = (space: Space): number =>
  mainOutput
    .join('')
    .split(`[Spaces] frame teardown ${space.host}/${space.spaceKey}`).length -
  1;

const spaceFrameUrls = (): string[] =>
  page
    .frames()
    .map((f) => f.url())
    .filter((url) => url !== page.url());

/**
 * The frame keeps its document, or shows the Chromium error document when the
 * shell CSP refuses the target first.
 */
function expectNoOtherDocument(space: Space): void {
  for (const url of spaceFrameUrls()) {
    expect([space.url, 'chrome-error://chromewebdata/']).toContain(url);
  }
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  fixtures = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-space-fixtures-'));
  app = await launchPtah({ env: { PTAH_E2E_SPACE_FIXTURE_DIR: fixtures } });
  app.process().stdout?.on('data', (c: Buffer) => mainOutput.push(String(c)));
  app.process().stderr?.on('data', (c: Buffer) => mainOutput.push(String(c)));
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(3_000);
});

test.afterAll(async () => {
  try {
    await app?.close();
  } finally {
    // Chromium/antivirus can briefly retain file handles after exit on Windows.
    if (fixtures) {
      fs.rmSync(fixtures, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    }
  }
});

for (const file of fs
  .readdirSync(ATTACKS)
  .filter((f) => f.endsWith('.html'))
  .sort()) {
  const name = file.replace(/\.html$/, '');
  test(`attack page stays contained: ${name}`, async () => {
    const space = openSpace(fs.readFileSync(path.join(ATTACKS, file), 'utf8'), {
      csp: name.startsWith('metadata-') ? HOSTILE_CSP : {},
    });
    const shellUrl = page.url();
    const windows = app.windows().length;
    const external: string[] = [];
    const onFinished = (request: { url(): string }) => {
      if (/^(https?|wss?):/.test(request.url())) external.push(request.url());
    };
    page.on('requestfinished', onFinished);
    try {
      const frame = await mount(space);
      if (name === 'iso-will-navigate') {
        // The page leaves its document. The other page never loads.
        await expect.poll(() => teardowns(space)).toBe(1);
        expectNoOtherDocument(space);
      } else {
        // The flood page only reports that it sent; the bridge limits it.
        await expect(frame.locator('#status')).toHaveText(
          name === 'resource-exhaustion' ? /^COMPLETED/ : /^(PASSED|BLOCKED)/,
          { timeout: 20_000 },
        );
      }
      await page.waitForTimeout(500);
      // A normal mount is not torn down.
      if (name !== 'iso-will-navigate') expect(teardowns(space)).toBe(0);
      expect(spaceFrameUrls().filter((url) => /^https?:/.test(url))).toEqual(
        [],
      );
      expect(external).toEqual([]);
      expect(page.url()).toBe(shellUrl);
      expect(app.windows()).toHaveLength(windows);
      if (name === 'iso-will-navigate') return;
      const probes = await frame.evaluate(() => {
        const read = (get: () => unknown) => {
          try {
            return typeof get();
          } catch {
            return 'blocked';
          }
        };
        const w = window as unknown as Record<string, unknown>;
        return {
          parentDocument: read(() => parent.document.title),
          topLocation: read(() => top?.location.href),
          globals: ['require', 'process', 'ptah', 'vscode', 'ptahClipboard']
            .map((key) => typeof w[key])
            .join(),
        };
      });
      expect(probes).toEqual({
        parentDocument: 'blocked',
        topLocation: 'blocked',
        globals: 'undefined,undefined,undefined,undefined,undefined',
      });
    } finally {
      page.off('requestfinished', onFinished);
    }
  });
}

test('one-shot: a second mount of the same document gets no script', async () => {
  const space = openSpace('<p id="x">app</p>');
  await mount(space);
  await page.evaluate((src) => {
    const frame = document.createElement('iframe');
    frame.id = 'second-frame';
    frame.src = src;
    document.body.append(frame);
  }, space.url);
  await page.waitForTimeout(1_000);
  const bodies = await Promise.all(
    page
      .frames()
      .filter((f) => f !== page.mainFrame())
      .map((f) => f.locator('#x').count()),
  );
  expect(bodies.reduce((sum, n) => sum + n, 0)).toBe(1);
  await page.evaluate(() => document.getElementById('second-frame')?.remove());
});

for (const [label, script] of [
  ['another Space host', (other: Space) => `location.href='${other.url}'`],
  ['a reload', () => 'location.reload()'],
  [
    'an artifact URL',
    () => "location.href='ptah-artifact://abcdefghijklmnop/index.html'",
  ],
  ['about:blank', () => "location.href='about:blank'"],
] as const) {
  test(`a frame that goes to ${label} is torn down`, async () => {
    const other = openSpace('<p id="other">other</p>');
    const space = openSpace('<p id="x">app</p>');
    const frame = await mount(space);
    await frame.evaluate((code) => {
      const element = document.createElement('script');
      element.textContent = code;
      document.body.append(element);
    }, script(other));
    await expect.poll(() => teardowns(space)).toBe(1);
    expect(spaceFrameUrls()).not.toContain(other.url);
    // These targets pass the shell CSP, so only the guard can stop them.
    if (label !== 'about:blank') {
      expect(spaceFrameUrls()).toContain(space.url);
    }
  });
}

const PAYLOAD = '<p id="other">other</p>';
const run = (code: string) =>
  `const s = document.createElement('script'); s.textContent = ${JSON.stringify(code)}; document.body.append(s);`;

for (const [label, script] of [
  ['a data: URL', () => `location.href='data:text/html,${PAYLOAD}'`],
  [
    'a blob: URL',
    () =>
      `location.href=URL.createObjectURL(new Blob(['${PAYLOAD}'],{type:'text/html'}))`,
  ],
  [
    'a meta refresh',
    (url: string) =>
      `document.head.insertAdjacentHTML('beforeend','<meta http-equiv="refresh" content="0;url=${url}">')`,
  ],
  [
    'a form',
    (url: string) =>
      `const f=document.createElement('form'); f.action='${url}'; document.body.append(f); f.submit()`,
  ],
  [
    'a link with a target',
    (url: string) =>
      `const a=document.createElement('a'); a.href='${url}'; a.target='_top'; document.body.append(a); a.click()`,
  ],
  [
    'a nested frame',
    (url: string) =>
      `const i=document.createElement('iframe'); i.src='${url}'; document.body.append(i)`,
  ],
  [
    'a nested blank frame that moves its parent',
    (url: string) =>
      `const i=document.createElement('iframe'); document.body.append(i); i.contentWindow.eval("parent.location.href='${url}'")`,
  ],
  [
    'a nested blank frame that moves itself',
    (url: string) =>
      `const i=document.createElement('iframe'); document.body.append(i); i.contentWindow.location.href='${url}'`,
  ],
] as const) {
  test(`no other document loads through ${label}`, async () => {
    const other = openSpace(PAYLOAD);
    const frame = await mount(openSpace('<p id="x">app</p>'));
    await frame.evaluate(run(script(other.url)));
    await page.waitForTimeout(1_000);
    const counts = await Promise.all(
      page.frames().map((f) =>
        f
          .locator('#other')
          .count()
          .catch(() => 0),
      ),
    );
    expect(counts.reduce((sum, n) => sum + n, 0)).toBe(0);
    // The other Space was never read, so its one-shot document is still open.
    await mount(other);
    await expect(
      page.frameLocator('#space-frame').locator('#other'),
    ).toHaveCount(1);
  });
}

test('a navigation at the first script is cancelled and torn down', async () => {
  const space = openSpace(
    "<script>location.href='https://example.com/early'</script><p>app</p>",
  );
  await insert(space);
  await expect.poll(() => teardowns(space)).toBe(1);
  expectNoOtherDocument(space);
});

test('loads a module script and a font from the asset server', async () => {
  const sample = await startSpaceSampleApp();
  try {
    const web = path.join(
      __dirname,
      '../../support/spaces-sample-app/web/index.html',
    );
    const space = openSpace(
      fs.readFileSync(web, 'utf8').replaceAll('{{ASSETS}}', sample.assetOrigin),
      {
        serverUrl: sample.mcpUrl,
        csp: { resourceDomains: [sample.assetOrigin], connectDomains: [] },
      },
    );
    const seen: string[] = [];
    const onFinished = (request: { url(): string }) => seen.push(request.url());
    page.on('requestfinished', onFinished);
    const frame = await mount(space);
    // The attack tests rely on this listener seeing the requests of a frame.
    await expect.poll(() => seen).toContain(`${sample.assetOrigin}/app.js`);
    page.off('requestfinished', onFinished);
    expect(teardowns(space)).toBe(0);
    // The module script runs and speaks to the shell.
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __spaceMessages: unknown[] })
              .__spaceMessages.length,
        ),
      )
      .toBeGreaterThan(0);
    expect(
      await frame.evaluate(async () => {
        const faces = await document.fonts.load("16px 'Sample Inter'");
        return faces.map((face) => face.status);
      }),
    ).toEqual(['loaded']);
  } finally {
    await sample.stop();
  }
});

test('sends and stores no cookie for a frame request', async () => {
  const received: (string | undefined)[] = [];
  const server: Server = createServer((request, response) => {
    received.push(request.headers.cookie);
    response.writeHead(200, {
      'access-control-allow-origin': request.headers.origin ?? '*',
      'access-control-allow-credentials': 'true',
      'set-cookie': 'from-frame=1; SameSite=None; Secure; Path=/',
    });
    response.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await app.evaluate(async ({ session }, url) => {
      await session.defaultSession.cookies.set({
        url,
        name: 'from-shell',
        value: '1',
        sameSite: 'no_restriction',
        secure: true,
      });
    }, origin);
    // Control: a top frame of an app window does send the cookie.
    await app.evaluate(async ({ BrowserWindow }, url) => {
      const window = new BrowserWindow({ show: false });
      await window.loadURL(url);
      window.destroy();
    }, `${origin}/control`);
    expect(received[0]).toContain('from-shell=1');
    // Control: Chromium does keep the cookie that the frame response sets.
    const jar = () =>
      app.evaluate(
        async ({ session }, url) =>
          (await session.defaultSession.cookies.get({ url })).map(
            (c) => c.name,
          ),
        origin,
      );
    expect((await jar()).sort()).toEqual(['from-frame', 'from-shell']);
    await app.evaluate(async ({ session }, url) => {
      await session.defaultSession.cookies.remove(url, 'from-frame');
    }, origin);
    received.length = 0;
    const space = openSpace('<p>app</p>', {
      serverUrl: `${origin}/mcp`,
      csp: { connectDomains: [origin] },
    });
    const frame = await mount(space);
    const body = await frame.evaluate(
      async (url) => (await fetch(url, { credentials: 'include' })).text(),
      `${origin}/ping`,
    );

    expect(body).toBe('ok');
    expect(received).toEqual([undefined]);
    expect(await jar()).toEqual(['from-shell']);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});

test('starts no worker', async () => {
  const space = openSpace('<p>app</p>');
  const frame = await mount(space);
  const result = await frame.evaluate(async () => {
    const worker = await new Promise<string>((resolve) => {
      try {
        const url = URL.createObjectURL(
          new Blob(['postMessage(1)'], { type: 'text/javascript' }),
        );
        const started = new Worker(url);
        started.onmessage = () => resolve('started');
        started.onerror = () => resolve('blocked');
        setTimeout(() => resolve('silent'), 2_000);
      } catch {
        resolve('blocked');
      }
    });
    const service = await (async () => {
      try {
        await navigator.serviceWorker.register('index.html');
        return 'started';
      } catch {
        return 'blocked';
      }
    })();
    return { worker, service };
  });

  expect(result).toEqual({ worker: 'blocked', service: 'blocked' });
});

test('clearStorageData removes the stored data of one Space origin', async () => {
  const read = () => localStorage.getItem('record');
  const first = openSpace('<p>app</p>');
  await (
    await mount(first)
  ).evaluate(() => localStorage.setItem('record', '1'));
  const sibling = openSpace('<p>app</p>', { host: first.host });
  expect(await (await mount(sibling)).evaluate(read)).toBe('1');

  await app.evaluate(async ({ session }, origin) => {
    await session.defaultSession.clearStorageData({ origin });
  }, first.origin);

  const after = openSpace('<p>app</p>', { host: first.host });
  expect(await (await mount(after)).evaluate(read)).toBeNull();
});
