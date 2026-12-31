// Phase 1 helper (not product code): screenshots of the mock-up with a private
// headless Chromium. Run from the worktree root:
//   node .ptah/specs/TASK_2026_2646_36a8/mockup/shoot.cjs
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright-core');

const dir = __dirname;
const out = path.join(dir, '..', 'shots', 'mockup');
fs.mkdirSync(out, { recursive: true });
const url = 'file://' + path.join(dir, 'index.html');

const shots = [
  { name: '1-status', section: '#s1', theme: 'Dark', width: 'Desktop' },
  { name: '2-verdict', section: '#s2', theme: 'Light', width: 'Desktop' },
  { name: '3-comparison', section: '#s3', theme: 'Dark', width: 'Desktop' },
  { name: '4-plan', section: '#s4', theme: 'Dark', width: 'Phone 390 px' },
  { name: '5-decision', section: '#s5', theme: 'Light', width: 'Phone 390 px' },
  { name: '6-tasks', section: '#s6', theme: 'Dark', width: 'Desktop' },
  { name: '1-status', section: '#s1', theme: 'Light', width: 'Phone 390 px' },
];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  await page.goto(url);
  const report = [];
  for (const shot of shots) {
    await page.getByRole('button', { name: shot.theme, exact: true }).click();
    await page.getByRole('button', { name: shot.width, exact: true }).click();
    await page.waitForTimeout(250);
    const target = page.locator(shot.section);
    if ((await target.count()) === 0) { report.push(`${shot.name}: missing ${shot.section}`); continue; }
    const file = `${shot.name}-${shot.theme.toLowerCase()}-${shot.width.startsWith('Phone') ? '390' : 'desktop'}.jpg`;
    await target.screenshot({ path: path.join(out, file), type: 'jpeg', quality: 78 });
    report.push(file);
  }
  // Real 390 px viewport check (not the phone frame): horizontal overflow per section.
  await page.setViewportSize({ width: 390, height: 900 });
  await page.waitForTimeout(250);
  const overflow = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth - innerWidth,
    wide: [...document.querySelectorAll('section *')]
      .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
      .slice(0, 5)
      .map((el) => el.tagName + '.' + el.className),
  }));
  await page.screenshot({ path: path.join(out, 'viewport-390-top.jpg'), type: 'jpeg', quality: 78 });
  report.push('viewport-390-top.jpg', 'overflow: ' + JSON.stringify(overflow));
  await browser.close();
  console.log(report.join('\n'));
})().catch((error) => { console.error(error); process.exit(1); });
