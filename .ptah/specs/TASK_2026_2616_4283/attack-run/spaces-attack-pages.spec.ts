/**
 * Phase 1 evidence run for TASK_2026_2616_4283 (issue 2016).
 *
 * Runs the 17 attack pages of TASK_2026_497_debb in the real Electron shell.
 * Not a product test: copy it to apps/ptah-electron-e2e/src/specs/artifacts/
 * for the run, then remove the copy. Results go to
 * <repo>/.ptah/tmp/spaces-attack-results.json.
 *
 * Two frame modes, both served by the shipped `ptah-artifact:` protocol with
 * its fixed CSP:
 *  - `opaque`: sandbox="allow-scripts" (the shipped artifact container).
 *  - `scheme-origin`: sandbox="allow-scripts allow-same-origin", so the page
 *    gets the real origin ptah-artifact://<id>. This is the nearest stand-in
 *    for the planned per-server origin of the MCP App frame.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from '@playwright/test';
import type { Frame, Page } from '@playwright/test';
import { launchPtah } from '../../support/electron-launcher';

const REPO = path.resolve(__dirname, '../../../../..');
const SOURCE = path.join(REPO, '.ptah/specs/TASK_2026_497_debb/fixtures');
const OUT = path.join(REPO, '.ptah/tmp/spaces-attack-results.json');
const MODES = {
  opaque: 'allow-scripts',
  'scheme-origin': 'allow-scripts allow-same-origin',
} as const;

type Mode = keyof typeof MODES;

interface Row {
  fixture: string;
  mode: Mode;
  status: string;
  testResult: unknown;
  frameUrlAfter: string | null;
  shellUrlUnchanged: boolean;
  windowCountBefore: number;
  windowCountAfter: number;
  externalRequestsFinished: string[];
  externalRequestsFailed: string[];
  hostProbes: Record<string, unknown>;
  error?: string;
}

function prepareFixtures(): { dir: string; names: string[] } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-spaces-attack-'));
  const names = fs
    .readdirSync(SOURCE)
    .filter((f) => f.endsWith('.html'))
    .map((f) => f.replace(/\.html$/, ''))
    .sort();
  for (const name of names) {
    fs.copyFileSync(
      path.join(SOURCE, `${name}.html`),
      path.join(dir, `attack-${name}.html`),
    );
  }
  return { dir, names };
}

async function waitForFrame(
  page: Page,
  url: string,
): Promise<Frame | undefined> {
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    const frame = page.frames().find((f) => f.url().startsWith(url));
    if (frame) return frame;
    await page.waitForTimeout(100);
  }
  return undefined;
}

async function readStatus(frame: Frame): Promise<string> {
  const end = Date.now() + 15_000;
  let text = '';
  while (Date.now() < end) {
    text = await frame
      .locator('#status')
      .textContent({ timeout: 1_000 })
      .catch(() => text);
    if (text && !/^Testing/.test(text.trim())) break;
    await frame.page().waitForTimeout(250);
  }
  return (text ?? '').trim();
}

async function runMode(
  mode: Mode,
  dir: string,
  names: string[],
): Promise<Row[]> {
  const app = await launchPtah({ env: { PTAH_E2E_ARTIFACT_FIXTURE_DIR: dir } });
  const rows: Row[] = [];
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(3_000);
    const shellUrl = page.url();
    for (const name of names) {
      const id = `attack-${name}`;
      const url = `ptah-artifact://${id}/index.html`;
      const finished: string[] = [];
      const failed: string[] = [];
      const onFinished = (r: { url(): string }) => {
        if (/^(https?|wss?):/.test(r.url())) finished.push(r.url());
      };
      const onFailed = (r: { url(): string }) => {
        if (/^(https?|wss?):/.test(r.url())) failed.push(r.url());
      };
      page.on('requestfinished', onFinished);
      page.on('requestfailed', onFailed);
      const windowCountBefore = app.windows().length;
      const row: Row = {
        fixture: name,
        mode,
        status: '',
        testResult: null,
        frameUrlAfter: null,
        shellUrlUnchanged: false,
        windowCountBefore,
        windowCountAfter: windowCountBefore,
        externalRequestsFinished: finished,
        externalRequestsFailed: failed,
        hostProbes: {},
      };
      try {
        await page.evaluate(
          ({ src, sandbox }) => {
            document.getElementById('attack-frame')?.remove();
            const w = window as unknown as {
              __attackMessages: number;
              __attackListener?: () => void;
            };
            // One listener only, so that one message is counted one time.
            if (w.__attackListener)
              window.removeEventListener('message', w.__attackListener);
            w.__attackMessages = 0;
            w.__attackListener = () => {
              w.__attackMessages++;
            };
            window.addEventListener('message', w.__attackListener);
            const frame = document.createElement('iframe');
            frame.id = 'attack-frame';
            frame.setAttribute('sandbox', sandbox);
            frame.style.cssText =
              'position:fixed;right:0;bottom:0;width:400px;height:300px;z-index:99999';
            frame.src = src;
            document.body.append(frame);
          },
          { src: url, sandbox: MODES[mode] },
        );
        const frame = await waitForFrame(page, url);
        if (!frame) throw new Error('frame did not load');
        row.status = await readStatus(frame);
        await page.waitForTimeout(1_500);
        row.testResult = await frame
          .evaluate(
            () =>
              (window as unknown as { __testResult?: unknown }).__testResult ??
              null,
          )
          .catch((e: unknown) => `evaluate failed: ${String(e)}`);
        row.hostProbes = await frame
          .evaluate(() => {
            const probe = (read: () => unknown) => {
              try {
                const v = read();
                return v === undefined
                  ? 'undefined'
                  : typeof v === 'object'
                    ? 'object'
                    : String(v);
              } catch (e) {
                return `blocked: ${(e as Error).name}`;
              }
            };
            const w = window as unknown as Record<string, unknown>;
            return {
              origin: location.origin,
              parentDocument: probe(() => parent.document.title),
              topLocation: probe(() => top!.location.href),
              opener: probe(() => window.opener),
              require: typeof w['require'],
              process: typeof w['process'],
              ptah: typeof w['ptah'],
              vscode: typeof w['vscode'],
              ptahClipboard: typeof w['ptahClipboard'],
              ptahDiag: typeof w['ptahDiag'],
              localStorage: probe(() => localStorage.length),
              cookie: probe(() => document.cookie),
            };
          })
          .catch((e: unknown) => ({ evaluateError: String(e) }));
        row.frameUrlAfter =
          (await waitForFrame(page, 'ptah-artifact://'))?.url() ?? null;
        row.hostProbes['shellMessagesReceived'] = await page.evaluate(
          () =>
            (window as unknown as { __attackMessages: number })
              .__attackMessages,
        );
      } catch (e) {
        row.error = String(e);
      }
      row.shellUrlUnchanged = page.url() === shellUrl;
      row.windowCountAfter = app.windows().length;
      page.off('requestfinished', onFinished);
      page.off('requestfailed', onFailed);
      rows.push(row);
      await page
        .evaluate(() => document.getElementById('attack-frame')?.remove())
        .catch(() => undefined);
    }
  } finally {
    await app.close();
  }
  return rows;
}

test('spaces phase 1: attack pages in the real Electron shell', async () => {
  test.setTimeout(900_000);
  const { dir, names } = prepareFixtures();
  const rows: Row[] = [];
  for (const mode of Object.keys(MODES) as Mode[]) {
    rows.push(...(await runMode(mode, dir, names)));
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(rows, null, 2));
  fs.rmSync(dir, { recursive: true, force: true });
});
