/** Privacy section of the Advanced settings tab (#1695). The coordinator runs this Electron spec. */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import {
  dynamicMocks,
  staticMocks,
  WORKSPACE,
} from './settings-advanced.fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/tmp/privacy-shots',
);
const PHASE = process.env['PTAH_SHOT_PHASE'] ?? 'after';
const jpeg = {
  type: 'jpeg',
  quality: 80,
  scale: 'css',
  animations: 'disabled',
} as const;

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
      await page
        .getByRole('tabpanel', {
          name: theme === 'dark' ? 'Dark' : 'Light',
          exact: true,
        })
        .getByRole('button')
        .first()
        .click();
    }
    await page.keyboard.press('Escape');
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme-mode', theme);
}

test('captures the Privacy error-reporting toggle in both themes', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(180_000);
  mkdirSync(OUT, { recursive: true });
  await ui.mockRpc({ ...staticMocks, ...dynamicMocks });
  await ui.prepare({
    initialView: 'settings',
    workspaceRoot: WORKSPACE,
    workspaceName: 'demo-workspace',
  });
  await ui.goto('settings');
  await page
    .getByRole('navigation', { name: 'Settings sections' })
    .getByRole('button', { name: 'Advanced', exact: true })
    .click();

  const section = page.getByTestId('privacy-section');
  await section.scrollIntoViewIfNeeded();
  await expect(section).toBeVisible();
  await expect(section).toContainText('Privacy');
  // Off unless the user opted in: the default state of the desktop app.
  const toggle = page.getByTestId('advanced-setting-sentry.enabled');
  await expect(toggle).not.toBeChecked();
  await expect(
    page.getByTestId('advanced-setting-sentry.enabled-state'),
  ).toHaveText('Disabled');

  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await section.scrollIntoViewIfNeeded();
    await settled(page);
    await section.screenshot({
      ...jpeg,
      path: join(OUT, `privacy-${theme}-${PHASE}.jpg`),
    });
    await toggle.focus();
    await settled(page);
    await section.screenshot({
      ...jpeg,
      path: join(OUT, `privacy-toggle-focus-${theme}-${PHASE}.jpg`),
    });
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
    });
  }
});
