/**
 * Keyboard check for the medium-breakpoint Git overlay (B4, 768 x 900).
 *
 * Opens the Git drawer from the top bar with the keyboard, tabs through it,
 * asserts the focus never leaves the dialog, closes it with one Escape and
 * asserts the focus returns to the Git button. Runs in both themes.
 *
 *   node scripts/verify.mjs --exec --task b4-git -- node node_modules/@playwright/test/cli.js test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts mobile-b4-git-overlay.shot
 *
 * PTAH_SHOT_DIR overrides the output directory (default .ptah/tmp/mobile-shots).
 * PTAH_SHOT_PREFIX (default "b4") names the file prefix.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/tmp/mobile-shots',
);
const PREFIX = process.env['PTAH_SHOT_PREFIX'] ?? 'b4';
const png = { type: 'png', scale: 'css', animations: 'disabled' } as const;
const MEDIUM = { width: 768, height: 900 } as const;
const WIDE = { width: 1440, height: 900 } as const;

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
  if ((await page.locator('html').getAttribute('data-theme-mode')) === theme) {
    return;
  }
  await page.mouse.move(2, 2);
  await expect(page.locator('ptah-tooltip-panel')).toHaveCount(0, {
    timeout: 5_000,
  });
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
  await expect(page.locator('html')).toHaveAttribute('data-theme-mode', theme);
  await page.keyboard.press('Escape');
}

test('medium Git overlay: keyboard open, focus trap, one Escape, focus returns', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(240_000);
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

  const log: Record<string, unknown> = {};
  for (const theme of ['light', 'dark'] as const) {
    await resize(WIDE);
    await setTheme(page, theme);
    await resize(MEDIUM);

    const gitButton = page.locator('[data-testid="medium-git-button"]');
    await expect(gitButton).toBeVisible();
    const box = await gitButton.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);

    // Keyboard open: a real focus plus Enter, so the click has detail 0.
    await gitButton.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Git' });
    await expect(dialog).toBeVisible();
    await expect(gitButton).toHaveAttribute('aria-expanded', 'true');
    await settled(page);
    await page.screenshot({
      ...png,
      path: join(OUT, `${PREFIX}-git-medium-${theme}.png`),
    });

    // Focus starts inside the dialog and a run of Tab and Shift+Tab stays there.
    const insideDialog = (): Promise<boolean> =>
      page.evaluate(() => {
        const active = document.activeElement;
        return !!active?.closest('dialog, [role="dialog"]');
      });
    await expect.poll(insideDialog).toBe(true);
    const visited: string[] = [];
    for (let i = 0; i < 14; i += 1) {
      await page.keyboard.press(i < 10 ? 'Tab' : 'Shift+Tab');
      expect(await insideDialog()).toBe(true);
      visited.push(
        await page.evaluate(() => {
          const active = document.activeElement as HTMLElement | null;
          return (
            active?.getAttribute('data-testid') ??
            active?.getAttribute('aria-label') ??
            active?.tagName ??
            'none'
          );
        }),
      );
    }

    // One Escape closes the drawer and the focus returns to the Git button.
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(gitButton).toHaveAttribute('aria-expanded', 'false');
    await expect(gitButton).toBeFocused();

    // Reopen with the pointer and close with Escape once more.
    await gitButton.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(gitButton).toBeFocused();
    log[theme] = { visited };
  }
  console.log(`mobile-b4-git-overlay ${JSON.stringify(log)}`);
});
