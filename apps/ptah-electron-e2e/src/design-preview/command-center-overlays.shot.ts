/**
 * TASK_2026_2580_ac9d: every Command Center overlay must paint its first frame
 * at its trigger, never at the viewport top-left. A frame recorder reads the
 * rectangle of each visible popup in every animation frame.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sizeForCapture } from '../docs-screenshots/_harness/shooter';
import { setTheme } from '../support/axe';
import { expect, test } from '../support/fixtures';
import { seedNodes, workspace } from './command-center-nodes.fixtures';

const phase = process.env['CC_SHOT_PHASE'] ?? 'after';
const output =
  process.env['CC_SHOT_OUT'] ??
  resolve(__dirname, '../../../../.ptah/specs/TASK_2026_2580_ac9d/screenshots');

interface Frame { t: number; id: string; x: number; y: number; w: number; h: number; text: string }

test('Command Center overlays open at their trigger', async ({ electronApp, ui, mainWindow: page }) => {
  mkdirSync(output, { recursive: true });
  await ui.mockRpc({
    'workspace:getInfo': { folders: [workspace], root: workspace, activeFolder: workspace, name: 'demo-workspace' },
    'session:list': { sessions: [], hasMore: false },
  });
  await ui.prepare();
  await sizeForCapture(electronApp, page);
  await ui.goto('canvas');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await setTheme(page, 'dark');
  await ui.pushEvent({ type: 'switchView', payload: { view: 'command-center' } });
  const center = page.locator('ptah-command-center-page');
  await center.locator('ptah-command-center-start').getByRole('button', { name: /New session/i }).click();
  await expect(center.locator('ptah-command-scene canvas')).toBeVisible();
  await seedNodes(center, ui);
  await page.waitForTimeout(1500);

  await page.evaluate(() => {
    const w = window as unknown as { __frames: unknown[]; __rec: boolean };
    w.__frames = [];
    const ids = new WeakMap<Element, string>();
    let next = 0;
    const tick = (t: number) => {
      document
        .querySelectorAll('.cdk-overlay-pane, .ptah-dropdown-layer > *, .ptah-autocomplete-layer > *, #command-node-card, [popover]:popover-open:not(.cdk-overlay-popover)')
        .forEach((el) => {
          if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return;
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height) return;
          if (!ids.has(el)) ids.set(el, `${el.className.toString().slice(0, 40) || el.id}#${++next}`);
          w.__frames.push({ t: Math.round(t), id: ids.get(el), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), text: (el.textContent ?? '').trim().slice(0, 50) });
        });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  const report: { kind: string; name: string; title?: string | null; box: number[]; popups: ReturnType<typeof reduce> }[] = [];
  const take = () =>
    page.evaluate(() => {
      const w = window as unknown as { __frames: Frame[] };
      const all = w.__frames;
      w.__frames = [];
      return all;
    }) as Promise<Frame[]>;
  const reduce = (frames: Frame[]) => {
    const by = new Map<string, Frame[]>();
    for (const f of frames) by.set(f.id, [...(by.get(f.id) ?? []), f]);
    return [...by].map(([id, list]) => ({
      id, text: list[0].text,
      path: list.filter((f, i) => !i || f.x !== list[i - 1].x || f.y !== list[i - 1].y || f.w !== list[i - 1].w || f.h !== list[i - 1].h)
        .map((f) => [f.t - list[0].t, f.x, f.y, f.w, f.h]),
    }));
  };

  const targets = await page.locator('body :is(button, [title], [role="img"], [tabindex], .command-plate):visible').all();
  for (const target of targets) {
    const box = await target.boundingBox().catch(() => null);
    if (!box) continue;
    const name = await target.evaluate((el) => `${el.tagName.toLowerCase()} ${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40)}`);
    const title = await target.getAttribute('title');
    await page.mouse.move(1, 1);
    await page.waitForTimeout(250);
    await take();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(title ? 800 : 500);
    const popups = reduce(await take());
    report.push({ kind: 'hover', name, title, box: [box.x, box.y, box.width, box.height].map(Math.round), popups });
  }
  for (const target of await page.locator('body [aria-haspopup]:visible').all()) {
    const box = await target.boundingBox().catch(() => null);
    if (!box) continue;
    const name = await target.evaluate((el) => `${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40)}`);
    await take();
    await target.click({ timeout: 2000 }).catch(() => undefined);
    await page.waitForTimeout(500);
    report.push({ kind: 'click', name, box: [box.x, box.y, box.width, box.height].map(Math.round), popups: reduce(await take()) });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
  }
  writeFileSync(join(output, `${phase}-overlay-frames.json`), JSON.stringify(report));
  if (phase === 'after') {
    const popups = report.flatMap((entry) => entry.popups.map((popup) => ({ name: entry.name, path: popup.path })));
    expect(report.filter((entry) => entry.title).length).toBeGreaterThanOrEqual(10);
    // One position per popup: a second entry means that the popup moved or resized after its first paint.
    expect(popups.filter(({ path }) => path.length > 1)).toEqual([]);
    expect(report.filter((entry) => entry.title && !entry.popups.length).map((entry) => entry.name)).toEqual([]);
    const clicks = report.filter((entry) => entry.kind === 'click');
    expect(clicks.length).toBeGreaterThan(0);
    // Each clicked trigger opens a popup, and none paints in the window corner.
    expect(clicks.filter((entry) => !entry.popups.length).map((entry) => entry.name)).toEqual([]);
    expect(popups.filter(({ path }) => path[0][1] <= 1 && path[0][2] <= 1)).toEqual([]);
  }
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await page.mouse.move(1, 1);
    await center.getByRole('button', { name: 'Hands-on' }).hover();
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(output, `${phase}-command-center-${theme}.png`), scale: 'css' });
  }
});
