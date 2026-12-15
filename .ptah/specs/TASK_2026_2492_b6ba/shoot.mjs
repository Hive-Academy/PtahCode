/**
 * Capture each final prototype in the light and the dark theme.
 *
 * Run it under the verify lock, never bare:
 *   node scripts/verify.mjs --exec --task shoot-inspector-prototypes -- \
 *     node .ptah/specs/TASK_2026_2492_b6ba/shoot.mjs
 *
 * It loads static files over file:// only. It starts no server and builds
 * nothing. The PNGs land in `shots/` beside this file and are git-ignored.
 */
import { chromium } from 'playwright';
import { mkdir, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const protoDir = join(here, 'prototypes');
const shotDir = join(here, 'shots');

const files = (await readdir(protoDir))
  // v1.html, v2.html, v2.1.html — the reviewed prototypes, not the
  // `.intern.html` originals kept beside them for the training record.
  .filter((name) => /^v\d+(\.\d+)?\.html$/.test(name))
  .sort();

if (files.length === 0) {
  console.error('No vN.html prototype found in ' + protoDir);
  process.exit(1);
}

await mkdir(shotDir, { recursive: true });

const browser = await chromium.launch();
try {
  for (const file of files) {
    const url = pathToFileURL(resolve(protoDir, file)).href;
    for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({
        viewport: { width: 760, height: 900 },
        deviceScaleFactor: 2,
        colorScheme: theme,
      });
      await page.goto(url, { waitUntil: 'load' });
      await page.evaluate(
        (mode) => document.documentElement.setAttribute('data-theme-mode', mode),
        theme,
      );
      // Let the token cascade settle before the capture.
      await page.waitForTimeout(150);
      const name = file.replace(/\.html$/, '') + '-' + theme + '.png';
      await page.screenshot({ path: join(shotDir, name), fullPage: true });
      console.log('shot ' + name);
      await page.close();
    }
  }
} finally {
  await browser.close();
}
