/**
 * Settings > Advanced > Browser profiles, and the approval card of a long browser script.
 *
 * Run from the repository root, after the Electron dev build and the renderer copy:
 * node scripts/verify.mjs --exec --task browser-profiles-shots -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts settings-browser-profiles.shot
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { CDPSession, Locator, Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import {
  dynamicMocks,
  staticMocks,
  WORKSPACE,
} from './settings-advanced.fixtures';
import {
  RIGHTS,
  scriptRequest,
  states,
} from './settings-browser-profiles.fixtures';

const OUT = resolve(
  __dirname,
  '../../../..',
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/tmp/browser-profiles-shots',
);
const THEMES = ['dark', 'light'] as const;
type Theme = (typeof THEMES)[number];
const png = { type: 'png', scale: 'css', animations: 'disabled' } as const;

async function settled(page: Page): Promise<void> {
  await expect(page.locator('[aria-busy="true"]:visible')).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

async function setTheme(page: Page, theme: Theme): Promise<void> {
  if ((await page.locator('html').getAttribute('data-theme-mode')) !== theme) {
    await page.getByRole('button', { name: 'Change theme' }).click();
    await page
      .getByRole('tab', {
        name: theme === 'dark' ? 'Dark' : 'Light',
        exact: true,
      })
      .click();
    if (
      (await page.locator('html').getAttribute('data-theme-mode')) !== theme
    ) {
      const glass = page
        .getByRole('button', { name: 'Ptah Glass', exact: true })
        .first();
      await (
        (await glass.isVisible())
          ? glass
          : page.locator('button.theme-tile:visible').first()
      ).click();
    }
    await page.keyboard.press('Escape');
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme-mode', theme);
}

async function resize(
  page: Page,
  cdp: CDPSession,
  width: number,
  height: number,
): Promise<void> {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
  await settled(page);
}

/** Makes the window as tall as the page, so one image shows all of it. */
async function shootWhole(
  page: Page,
  cdp: CDPSession,
  target: Locator,
  width: number,
  name: string,
): Promise<void> {
  await resize(page, cdp, width, 1000);
  const height = await page
    .locator('.settings-page')
    .evaluate((element) =>
      Math.ceil(
        element.scrollHeight + window.innerHeight - element.clientHeight,
      ),
    );
  await resize(page, cdp, width, Math.min(6000, height));
  await target.screenshot({ ...png, path: join(OUT, `${name}.png`) });
  await resize(page, cdp, width, 1000);
}

test('captures the browser profiles page and the browser approval card', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(240_000);
  mkdirSync(OUT, { recursive: true });
  const mocks = { ...staticMocks, ...dynamicMocks };
  await ui.mockRpc({
    ...mocks,
    'browserProfile:getState': states.off,
    'browserProfile:save': { success: false, widenings: RIGHTS },
  });
  await ui.prepare({
    initialView: 'settings',
    workspaceRoot: WORKSPACE,
    workspaceName: 'demo-workspace',
  });
  await ui.goto('settings');

  const nav = page.getByRole('navigation', { name: 'Settings sections' });
  const screen = page.locator('ptah-browser-profiles-page');
  const open = async (state: keyof typeof states): Promise<void> => {
    await ui.mockRpc({ 'browserProfile:getState': states[state] });
    await nav.getByRole('button', { name: 'Advanced', exact: true }).click();
    await nav
      .getByRole('button', { name: 'Browser profiles', exact: true })
      .click();
    await expect(screen.getByTestId('browser-profiles-enabled')).toBeVisible();
  };

  const cdp = await page.context().newCDPSession(page);
  try {
    await resize(page, cdp, 1440, 1000);

    await open('off');
    await expect(screen.getByTestId('browser-profiles-effective')).toHaveText(
      'Off now',
    );
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await shootWhole(
        page,
        cdp,
        screen,
        1440,
        `browser-profiles-off-${theme}`,
      );
    }

    await open('configured');
    await expect(screen.getByTestId('browser-profile-work')).toBeVisible();
    for (const theme of THEMES) {
      await setTheme(page, theme);
      for (const width of [1440, 784]) {
        await shootWhole(
          page,
          cdp,
          screen,
          width,
          `browser-profiles-configured-${theme}-${width}`,
        );
      }
      await resize(page, cdp, 1440, 1000);
    }

    await open('pending');
    const banner = screen.getByTestId('browser-profiles-pending');
    await expect(banner.locator('li')).toHaveText(RIGHTS);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await settled(page);
      await page.screenshot({
        ...png,
        path: join(OUT, `browser-profiles-pending-${theme}.png`),
      });
    }

    await open('configured');
    await screen.locator('#browser-downloads-shop').click();
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await screen.getByTestId('browser-profiles-save').click();
      await expect(
        page.getByTestId('browser-rights-dialog').locator('li'),
      ).toHaveText(RIGHTS);
      await expect(page.getByTestId('browser-rights-cancel')).toBeFocused();
      await settled(page);
      await page.screenshot({
        ...png,
        path: join(OUT, `browser-profiles-dialog-${theme}.png`),
      });
      await page.getByTestId('browser-rights-cancel').click();
    }
    await expect(screen.getByText('Unsaved changes')).toBeVisible();

    await ui.goto('canvas');
    await page.locator('[data-testid="canvas-hero-new-session"]').click();
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    const tabId = await page
      .locator('ptah-canvas-rail [data-rail-card]')
      .first()
      .getAttribute('data-tab-id');
    if (!tabId) throw new Error('Rail card has no data-tab-id');
    await ui.pushEvent({
      type: 'permission:request',
      payload: scriptRequest(tabId),
    });
    const card = page.locator('ptah-permission-request-card:visible').first();
    await expect(card.getByTestId('browser-approval-origin')).toContainText(
      'https://tickets.example.com',
    );
    await expect(
      card.getByTestId('browser-approval-scroll-hint'),
    ).toContainText(/Scroll to read all [\d,]+ characters/);
    await expect(card.locator('[data-hidden-character]')).toHaveText([
      'U+202E',
      'U+200B',
    ]);
    await expect(
      card.getByRole('button', { name: /always allow/i }),
    ).toHaveCount(0);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await settled(page);
      await card.screenshot({
        ...png,
        path: join(OUT, `browser-approval-card-${theme}.png`),
      });
    }
  } finally {
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await cdp.detach();
  }
});
