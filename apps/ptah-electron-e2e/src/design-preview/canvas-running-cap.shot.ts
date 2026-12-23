/**
 * Visual gate for the `canvas.maxRunningSessions` setting (default 15, 0 = no limit):
 *  1. Settings > Context management > "Canvas sessions" group (rest, focus, a bad value, 0).
 *  2. The canvas Rail header count: "N / 15 running", "N / 50 running" and "N running" (limit 0).
 *
 * Electron only, dark and light. RPC is mocked (`settings:get` returns the stored cap), as in
 * `settings-advanced.shot.ts`. Running sessions are seeded by setting tab status through
 * `TabManagerService.setStatus`, reached via `ng.getComponent` as in `plan-limits-rail.shot.ts`.
 *
 *   node scripts/verify.mjs --exec --task canvas-cap-shots -- node node_modules/@playwright/test/cli.js test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts canvas-running-cap.shot
 * PTAH_SHOT_DIR overrides the output directory (default .ptah/tmp/canvas-cap-shots).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { CAP_KEY, WORKSPACE, capMocks } from './canvas-running-cap.fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(ROOT, process.env['PTAH_SHOT_DIR'] ?? '.ptah/tmp/canvas-cap-shots');
const HEIGHT = 1100;
const png = { type: 'png', scale: 'css', animations: 'disabled' } as const;

interface RailBoardHost {
  tabs: { setStatus(tabId: string, status: string): void };
}

async function settled(page: Page): Promise<void> {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  });
}

async function setTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  if ((await page.locator('html').getAttribute('data-theme-mode')) !== theme) {
    await page.mouse.move(2, 2);
    await expect(page.locator('ptah-tooltip-panel')).toHaveCount(0, { timeout: 5_000 });
    await page.getByRole('button', { name: 'Change theme' }).click();
    await page.getByRole('tab', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true }).click();
    // The tab alone may not switch the mode; the tile of the tab panel does. Give the tab a moment first.
    await expect(page.locator('html')).toHaveAttribute('data-theme-mode', theme, { timeout: 3_000 }).catch(async () => {
      await page
        .getByRole('tabpanel', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true })
        .getByRole('button')
        .first()
        .click();
    });
    await page.keyboard.press('Escape');
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme-mode', theme);
}

async function blur(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
}

/** Clip shot of `target` with a margin, optionally widened to also include `include`. */
async function shootPadded(page: Page, target: Locator, name: string, pad = 12, include?: Locator): Promise<void> {
  await settled(page);
  const box = await target.boundingBox();
  if (!box) throw new Error(`Missing bounds for ${name}`);
  const extra = await include?.boundingBox();
  const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  const x = Math.max(0, Math.min(box.x, extra?.x ?? box.x) - pad);
  const y = Math.max(0, Math.min(box.y, extra?.y ?? box.y) - pad);
  const right = Math.min(viewport.width, Math.max(box.x + box.width, extra ? extra.x + extra.width : 0) + pad);
  const bottom = Math.min(viewport.height, Math.max(box.y + box.height, extra ? extra.y + extra.height : 0) + pad);
  await page.screenshot({ ...png, path: join(OUT, `${name}.png`), clip: { x, y, width: right - x, height: bottom - y } });
}

test('captures the canvas running-session cap in Settings and the canvas Rail', async ({ ui, mainWindow: page }) => {
  test.setTimeout(280_000);
  mkdirSync(OUT, { recursive: true });
  const report: Record<string, unknown> = {};
  const cdp = await page.context().newCDPSession(page);
  const resize = async (width: number, height = HEIGHT): Promise<void> => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
    await settled(page);
  };

  try {
    await ui.mockRpc(capMocks(null));
    await ui.prepare({ initialView: 'settings', workspaceRoot: WORKSPACE, workspaceName: 'demo-workspace' });
    await ui.goto('settings');
    await resize(1824);

    // ---- 1. Settings > Context management > Canvas sessions -------------------------------------------
    await page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('button', { name: /context management/i })
      .click();
    const scroll = page.locator('.settings-page');
    const input = page.getByTestId(`advanced-setting-${CAP_KEY}`);
    const field = page.getByTestId(`advanced-setting-${CAP_KEY}-field`);
    const section = page.getByTestId('settings-section-canvas');
    for (let tries = 0; tries < 12 && (await input.count()) === 0; tries += 1) {
      await scroll.evaluate((element) => { element.scrollTop += element.clientHeight; });
      await settled(page);
    }
    await expect(input).toBeVisible();
    await expect(input).toHaveValue('15');
    for (const theme of ['dark', 'light'] as const) {
      await setTheme(page, theme);
      await section.scrollIntoViewIfNeeded();
      await blur(page);
      await shootPadded(page, section, `settings-canvas-group-rest-${theme}`, 16);
      // The whole viewport, so the group is seen in the Context management page flow.
      await settled(page);
      await page.screenshot({ ...png, path: join(OUT, `settings-context-management-page-${theme}.png`) });

      await input.focus();
      await shootPadded(page, section, `settings-canvas-group-focus-${theme}`, 16);

      // A value above the maximum (50): the validation error, with the draft kept and nothing saved.
      await input.fill('99');
      await input.press('Tab');
      const error = page.getByTestId(`advanced-setting-${CAP_KEY}-error`);
      await expect(error).toBeVisible();
      report[`error-text-${theme}`] = (await error.innerText()).trim();
      await shootPadded(page, section, `settings-canvas-group-error-99-${theme}`, 16);

      // Not a number, and a fraction.
      await input.fill('abc');
      await input.press('Tab');
      await expect(error).toBeVisible();
      report[`error-text-abc-${theme}`] = (await error.innerText()).trim();
      await input.fill('2.5');
      await input.press('Tab');
      await expect(error).toBeVisible();
      report[`error-text-2.5-${theme}`] = (await error.innerText()).trim();
      await shootPadded(page, section, `settings-canvas-group-error-fraction-${theme}`, 16);

      // 0 = no limit.
      await input.fill('0');
      await input.press('Tab');
      await expect(error).toHaveCount(0);
      await blur(page);
      await shootPadded(page, section, `settings-canvas-group-zero-${theme}`, 16);

      // The field help (info popover), with the group.
      const info = field.getByRole('button', { name: /^More about / });
      if (await info.count()) {
        await info.first().click();
        // The popover panel is portalled out of the field, so look it up on the page.
        const help = page.locator('[role="dialog"][aria-label^="More about Running sessions"]');
        await expect(help).toBeVisible();
        report[`help-text-${theme}`] = (await help.innerText()).trim();
        await shootPadded(page, section, `settings-canvas-group-help-${theme}`, 16, help);
        await info.first().press('Escape');
      }
      report[`hint-text-${theme}`] = (await field.innerText()).trim();
      // Restore the stored value for the next theme.
      await input.fill('15');
      await input.press('Tab');
      await blur(page);
    }

    // ---- 2. The canvas Rail running count --------------------------------------------------------------
    await resize(1824);
    await ui.goto('canvas');
    await page.locator('[data-testid="canvas-hero-new-session"]').click();
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    const railBoard = page.locator('ptah-canvas-rail-board:visible').first();
    const cards = railBoard.locator('ptah-canvas-rail [data-rail-card]');
    await expect(cards).toHaveCount(1);
    for (let created = 1; created < 12; created += 1) {
      await page.locator('[data-testid="canvas-footer-new-session"]').click();
      await page.getByRole('button', { name: 'Create', exact: true }).click();
      await expect(cards).toHaveCount(created + 1);
    }
    const rail = railBoard.locator('aside[aria-label="Sessions"]');
    const railHeader = rail.locator('header');
    const label = railHeader.locator('span.text-xs').first();

    const markRunning = async (count: number): Promise<void> => {
      const ids = await cards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-tab-id') ?? ''));
      await railBoard.evaluate(
        (host, args: { ids: string[]; count: number }) => {
          const { ng } = window as unknown as { ng?: { getComponent(element: Element): RailBoardHost } };
          if (!ng) throw new Error('Use copy-renderer-dev for Angular component access');
          const component = ng.getComponent(host);
          args.ids.forEach((id, index) => component.tabs.setStatus(id, index < args.count ? 'streaming' : 'loaded'));
        },
        { ids, count },
      );
    };
    const railShots = async (state: string, expected: RegExp): Promise<void> => {
      for (const theme of ['dark', 'light'] as const) {
        await setTheme(page, theme);
        await expect(label).toHaveText(expected);
        await page.mouse.move(2, 2);
        await settled(page);
        const box = await rail.boundingBox();
        const text = (await label.innerText()).trim();
        const metrics = await railHeader.evaluate((header) => {
          const spans = header.querySelectorAll('span.text-xs');
          const target = spans[0] as HTMLElement | undefined;
          const heading = header.querySelector('strong') as HTMLElement | null;
          const style = target ? getComputedStyle(target) : null;
          return {
            headerClientWidth: header.clientWidth,
            headerScrollWidth: header.scrollWidth,
            labelScrollWidth: target?.scrollWidth ?? null,
            labelClientWidth: target?.clientWidth ?? null,
            labelRight: target?.getBoundingClientRect().right ?? null,
            headerRight: header.getBoundingClientRect().right,
            headingClientWidth: heading?.clientWidth ?? null,
            headingScrollWidth: heading?.scrollWidth ?? null,
            color: style?.color ?? null,
            fontSize: style?.fontSize ?? null,
          };
        });
        report[`rail-${state}-${theme}`] = { text, railWidth: box?.width, ...metrics };
        await railHeader.screenshot({ ...png, path: join(OUT, `rail-header-${state}-${theme}.png`) });
        await rail.screenshot({ ...png, path: join(OUT, `rail-full-${state}-${theme}.png`) });
      }
    };

    // Default limit (15): none running, then four running, then all twelve.
    await expect(label).toHaveText('0 / 15 running');
    await markRunning(4);
    await railShots('limit15-4running', /^4 \/ 15 running$/);
    await markRunning(12);
    await railShots('limit15-12running', /^12 \/ 15 running$/);

    // Narrow rail bands at the default limit.
    for (const width of [1280, 1120, 900]) {
      await resize(width);
      await railShots(`limit15-12running-w${width}`, /^12 \/ 15 running$/);
    }
    await resize(1824);

    // Limit 50 (widest "N / L" text) and limit 0 (no "/ 0"). The limit is re-read when the canvas
    // comes back into view, so go to Settings and back after changing the stored value.
    for (const next of [50, 0]) {
      await ui.mockRpc(capMocks(next));
      await ui.goto('settings');
      await ui.goto('canvas');
      await markRunning(12);
      const expected = next === 0 ? /^12 running$/ : new RegExp(`^12 / ${next} running$`);
      await railShots(next === 0 ? 'limit0-12running' : `limit${next}-12running`, expected);
      if (next === 0) {
        await markRunning(4);
        await railShots('limit0-4running', /^4 running$/);
        for (const width of [1120, 900]) {
          await resize(width);
          await railShots(`limit0-4running-w${width}`, /^4 running$/);
        }
        await resize(1824);
      }
    }
  } finally {
    writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    // degradation-audit: optional-capability - best-effort cleanup of the preview session; the test result does not depend on it.
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
    // degradation-audit: optional-capability - best-effort cleanup of the preview session; the test result does not depend on it.
    await cdp.detach().catch(() => undefined);
  }
});
