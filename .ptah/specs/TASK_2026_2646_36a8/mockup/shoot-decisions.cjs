// Phase 1 helper (not product code): screenshots of section 8 (decision log) of
// publish.html with a private headless Chromium. Run from the worktree root:
//   node .ptah/specs/TASK_2026_2646_36a8/mockup/shoot-decisions.cjs
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright-core');

const dir = __dirname;
const out = path.join(dir, '..', 'shots', 'mockup');
fs.mkdirSync(out, { recursive: true });
const url = 'file://' + path.join(dir, 'publish.html');

const shots = [
  { theme: 'Dark', width: 'Desktop' },
  { theme: 'Light', width: 'Desktop' },
  { theme: 'Light', width: 'Phone 390 px' },
];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  await page.goto(url);
  // Element screenshots scroll the page; keep the sticky bar out of the image.
  await page.addStyleTag({ content: '.top { position: static !important; }' });
  const report = [];
  for (const shot of shots) {
    await page.getByRole('button', { name: shot.theme, exact: true }).click();
    await page.getByRole('button', { name: shot.width, exact: true }).click();
    await page.waitForTimeout(250);
    const file = `8-decisions-${shot.theme.toLowerCase()}-${shot.width.startsWith('Phone') ? '390' : 'desktop'}.jpg`;
    await page.locator('#s8').screenshot({ path: path.join(out, file), type: 'jpeg', quality: 78 });
    report.push(file);
  }
  await page.getByRole('button', { name: 'Dark', exact: true }).click();
  await page.getByRole('button', { name: 'Desktop', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 900 });
  await page.waitForTimeout(250);
  const overflow = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth - innerWidth,
    wide: [...document.querySelectorAll('#s8 *')]
      .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
      .slice(0, 5)
      .map((el) => el.tagName + '.' + el.className),
    smallTargets: [...document.querySelectorAll('#s8 button')]
      .filter((el) => el.getBoundingClientRect().height < 44).length,
  }));
  await page.locator('#s8').screenshot({ path: path.join(out, '8-decisions-dark-390vp.jpg'), type: 'jpeg', quality: 78 });
  report.push('8-decisions-dark-390vp.jpg', 'overflow: ' + JSON.stringify(overflow));
  await browser.close();
  console.log(report.join('\n'));
})().catch((error) => { console.error(error); process.exit(1); });
