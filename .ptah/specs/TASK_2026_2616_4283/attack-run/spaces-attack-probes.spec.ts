/**
 * Phase 1 follow-up probes for TASK_2026_2616_4283. Same run rules as
 * spaces-attack-pages.spec.ts. Output: <repo>/.ptah/tmp/spaces-attack-probes.json
 *  1. Where does the frame end after iso-will-navigate tries to leave?
 *  2. Does a cross-origin app frame get its own renderer process?
 *  3. Can a document that replaces the app document still post to the shell
 *     through the same iframe element (event.source stays the same)?
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from '@playwright/test';
import { launchPtah } from '../../support/electron-launcher';

const REPO = path.resolve(__dirname, '../../../../..');
const SOURCE = path.join(REPO, '.ptah/specs/TASK_2026_497_debb/fixtures');
const OUT = path.join(REPO, '.ptah/tmp/spaces-attack-probes.json');

test('spaces phase 1: follow-up probes', async () => {
  test.setTimeout(300_000);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-spaces-probe-'));
  fs.copyFileSync(
    path.join(SOURCE, 'iso-will-navigate.html'),
    path.join(dir, 'attack-iso-will-navigate.html'),
  );
  fs.writeFileSync(
    path.join(dir, 'attack-swap-document.html'),
    `<!doctype html><div id="status">ready</div><script>
      parent.postMessage({ jsonrpc: '2.0', method: 'probe/first-document', params: { origin: self.origin } }, '*');
      setTimeout(() => { location.href = 'ptah-artifact://attack-swap-second-doc/index.html'; }, 300);
    </script>`,
  );
  fs.writeFileSync(
    path.join(dir, 'attack-swap-second-doc.html'),
    `<!doctype html><div id="status">second</div><script>
      parent.postMessage({ jsonrpc: '2.0', method: 'probe/second-document', params: { origin: self.origin } }, '*');
    </script>`,
  );
  const result: Record<string, unknown> = {};
  const app = await launchPtah({ env: { PTAH_E2E_ARTIFACT_FIXTURE_DIR: dir } });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(3_000);
    const metrics = () =>
      app.evaluate(({ app: a }) =>
        a
          .getAppMetrics()
          .map((m) => ({
            pid: m.pid,
            type: m.type,
            serviceName: m.serviceName ?? null,
          })),
      );
    result['metricsBefore'] = await metrics();

    for (const sandbox of [
      'allow-scripts',
      'allow-scripts allow-same-origin',
    ]) {
      const key = sandbox.includes('same-origin') ? 'schemeOrigin' : 'opaque';
      await page.evaluate(
        ({ sb }) => {
          document.getElementById('probe-frame')?.remove();
          const w = window as unknown as {
            __probeMessages: unknown[];
            __probeListener?: (e: MessageEvent) => void;
          };
          if (w.__probeListener)
            window.removeEventListener('message', w.__probeListener);
          w.__probeMessages = [];
          const frame = document.createElement('iframe');
          frame.id = 'probe-frame';
          frame.setAttribute('sandbox', sb);
          w.__probeListener = (e) => {
            w.__probeMessages.push({
              origin: e.origin,
              sameSource: e.source === frame.contentWindow,
              method: (e.data as { method?: string })?.method ?? null,
            });
          };
          window.addEventListener('message', w.__probeListener);
          frame.src = 'ptah-artifact://attack-iso-will-navigate/index.html';
          document.body.append(frame);
        },
        { sb: sandbox },
      );
      await page.waitForTimeout(2_500);
      result[`${key}.willNavigate.frameUrls`] = page
        .frames()
        .map((f) => f.url());
      result[`${key}.metricsWithFrame`] = await metrics();

      await page.evaluate(() => {
        const frame = document.getElementById(
          'probe-frame',
        ) as HTMLIFrameElement;
        frame.src = 'ptah-artifact://attack-swap-document/index.html';
      });
      await page.waitForTimeout(2_500);
      result[`${key}.swap.frameUrls`] = page.frames().map((f) => f.url());
      result[`${key}.swap.messages`] = await page.evaluate(
        () =>
          (window as unknown as { __probeMessages: unknown[] }).__probeMessages,
      );
    }
  } finally {
    await app.close();
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  fs.rmSync(dir, { recursive: true, force: true });
});
