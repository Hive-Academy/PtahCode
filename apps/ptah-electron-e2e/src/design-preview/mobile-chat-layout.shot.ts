/**
 * Visual gate for the compact chat layout (TASK_2026_2643_ff4c).
 *
 * Captures the Orchestra Canvas with one session, in Electron, at a narrow
 * viewport (390 x 844) and a wide viewport (1440 x 900), dark and light.
 * The narrow shots show the one-row header, the compact composer and the
 * status line. The audit sweep takes a 390 px shot of the other routed
 * surfaces. RPC is mocked as in `plan-limits-rail.shot.ts`.
 *
 *   node scripts/verify.mjs --exec --task mobile-shots -- node node_modules/@playwright/test/cli.js test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts mobile-chat-layout.shot
 *
 * PTAH_SHOT_DIR overrides the output directory (default .ptah/tmp/mobile-shots).
 * PTAH_SHOT_PREFIX (default "after") names the file prefix for before/after.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import type { ElectronView } from '../support/ui-driver';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/tmp/mobile-shots',
);
const PREFIX = process.env['PTAH_SHOT_PREFIX'] ?? 'after';
const png = { type: 'png', scale: 'css', animations: 'disabled' } as const;
const NARROW = { width: 390, height: 844 } as const;
const SMALL = { width: 360, height: 740 } as const;
const WIDE = { width: 1440, height: 900 } as const;
const AUDIT_VIEWS: readonly ElectronView[] = [
  'dashboard',
  'settings',
  'tasks',
  'marketplace',
  'thoth',
  'review-runs',
];

async function settled(page: Page): Promise<void> {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

async function setTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  if ((await page.locator('html').getAttribute('data-theme-mode')) !== theme) {
    await page.mouse.move(2, 2);
    await expect(page.locator('ptah-tooltip-panel')).toHaveCount(0, {
      timeout: 5_000,
    });
    // The compact top bar has no theme toggle; the wide layout does.
    await page.getByRole('button', { name: 'Change theme' }).click();
    await page
      .getByRole('tab', {
        name: theme === 'dark' ? 'Dark' : 'Light',
        exact: true,
      })
      .click();
    await expect(page.locator('html'))
      .toHaveAttribute('data-theme-mode', theme, { timeout: 3_000 })
      .catch(async () => {
        await page
          .getByRole('tabpanel', {
            name: theme === 'dark' ? 'Dark' : 'Light',
            exact: true,
          })
          .getByRole('button')
          .first()
          .click();
      });
    await page.keyboard.press('Escape');
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme-mode', theme);
}

test('captures the compact chat layout at narrow and wide widths', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(290_000);
  mkdirSync(OUT, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const resize = async (size: {
    width: number;
    height: number;
  }): Promise<void> => {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      ...size,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await expect
      .poll(() => page.evaluate(() => window.innerWidth))
      .toBe(size.width);
    await settled(page);
  };

  await ui.mockRpc({
    'workspace:getInfo': {
      folders: ['C:\\demo-workspace'],
      root: 'C:\\demo-workspace',
      activeFolder: 'C:\\demo-workspace',
      name: 'demo-workspace',
    },
  });
  await ui.prepare();
  await resize(WIDE);
  await ui.goto('canvas');
  await page.locator('[data-testid="canvas-hero-new-session"]').click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(
    page
      .locator('ptah-canvas-rail-board:visible')
      .first()
      .locator('[data-rail-card]'),
  ).toHaveCount(1);

  const metrics: Record<string, unknown> = {};
  // Dark last, so the audit sweep below runs in the dark theme.
  for (const theme of ['light', 'dark'] as const) {
    await resize(WIDE);
    await setTheme(page, theme);
    await settled(page);
    await page.screenshot({
      ...png,
      path: join(OUT, `${PREFIX}-chat-wide-${theme}.png`),
    });

    await resize(NARROW);
    // The wide layout opens the session details dock; at the narrow size it becomes a sheet.
    const sheet = page.locator('[data-compact-sheet]');
    if ((await sheet.count()) > 0) {
      await sheet
        .getByRole('button', { name: /close|collapse/i })
        .first()
        .click();
      await expect(sheet).toHaveCount(0);
    }
    await settled(page);
    await page.screenshot({
      ...png,
      path: join(OUT, `${PREFIX}-chat-narrow-${theme}.png`),
    });
    await resize(SMALL);
    await page.screenshot({
      ...png,
      path: join(OUT, `${PREFIX}-chat-small-${theme}.png`),
    });
    await resize(NARROW);
    metrics[`narrow-${theme}`] = await page.evaluate(() => {
      const box = (selector: string) => {
        const element = document.querySelector(selector);
        const rect = element?.getBoundingClientRect();
        return rect
          ? { top: Math.round(rect.top), height: Math.round(rect.height) }
          : null;
      };
      return {
        topBar: box('[data-testid="compact-top-bar"]'),
        laneTabs: box('ptah-canvas-lane-tabs'),
        composer: box('.ptah-composer'),
        statusLine: box('.ptah-composer-status-line'),
        detailsTrigger: box('[data-details-trigger]'),
      };
    });
  }
  console.log(`mobile-chat-layout ${PREFIX} ${JSON.stringify(metrics)}`);

  // Audit sweep: other routed surfaces at the narrow size, dark theme only.
  for (const view of AUDIT_VIEWS) {
    try {
      await ui.goto(view);
      await settled(page);
      await page.screenshot({
        ...png,
        path: join(OUT, `${PREFIX}-audit-${view}-narrow.png`),
      });
    } catch (error) {
      console.log(
        `mobile-chat-layout audit ${view} skipped: ${(error as Error).message.split('\n')[0]}`,
      );
    }
  }
});
