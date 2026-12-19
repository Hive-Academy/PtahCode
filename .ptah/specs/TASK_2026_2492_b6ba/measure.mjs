/**
 * Measure each prototype, so the comparison rests on numbers.
 *
 *   node .ptah/specs/TASK_2026_2492_b6ba/measure.mjs
 *
 * Reports, per prototype, the rendered height of the PLAN LIMITS section and
 * of the TASKS section, collapsed and with every disclosure open, plus the
 * count of elements a keyboard reaches. Run it under the verify lock, as the
 * screenshot step is run.
 */
import { readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const protoDir = join(here, 'prototypes');

const files = (await readdir(protoDir))
  .filter((name) => /^v\d+(\.\d+)?\.html$/.test(name))
  .sort();

const measure = () => {
  const panels = [...document.querySelectorAll('.panel')];
  const height = (index) => (panels[index] ? Math.round(panels[index].getBoundingClientRect().height) : 0);
  return {
    limits: height(0),
    tasks: height(1),
    focusable: document.querySelectorAll(
      '.inspector button, .inspector [tabindex="0"], .inspector a[href]',
    ).length,
  };
};

const browser = await chromium.launch();
const rows = [];
try {
  for (const file of files) {
    const page = await browser.newPage({ viewport: { width: 760, height: 900 } });
    await page.goto(pathToFileURL(resolve(protoDir, file)).href, { waitUntil: 'load' });
    const closed = await page.evaluate(measure);
    for (const button of await page.$$('.disclose')) await button.click();
    await page.waitForTimeout(100);
    const open = await page.evaluate(measure);
    rows.push({ file, ...closed, limitsOpen: open.limits });
    await page.close();
  }
} finally {
  await browser.close();
}

console.log('file        limits  tasks  total  limits-open  focusable');
for (const r of rows) {
  console.log(
    `${r.file.padEnd(11)} ${String(r.limits).padStart(5)}  ${String(r.tasks).padStart(5)}  ` +
      `${String(r.limits + r.tasks).padStart(5)}  ${String(r.limitsOpen).padStart(11)}  ${String(r.focusable).padStart(9)}`,
  );
}
