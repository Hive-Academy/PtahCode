/**
 * Reusable populated Settings > Providers lanes shots for settings fix PRs A/B/D.
 * Run from repository root:
 *   PTAH_SHOT_DIR=<dir> node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts settings-lanes.shot
 * Build first: build-dev and copy-renderer-dev of ptah-electron.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { CDPSession, Page } from '@playwright/test';
import { setTheme } from '../support/axe';
import { test, expect } from '../support/fixtures';
import { dynamicMocks, staticMocks } from './settings-lanes.fixtures';

const ROOT = resolve(__dirname, '../../../..');
async function openProviders(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Settings sections' })
    .getByRole('button', { name: 'Providers', exact: true })
    .click();
}

async function settled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

async function setSize(
  page: Page,
  cdp: CDPSession,
  width: number,
): Promise<void> {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height: 1100,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
  await page.waitForTimeout(200);
}

const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/specs/TASK_2026_2259_f0db/screens',
);

test('captures populated Settings Providers lanes at desktop widths', async ({
  ui,
  mainWindow: page,
}) => {
  await ui.mockRpc({ ...staticMocks, ...dynamicMocks });
  await ui.prepare();
  await ui.goto('settings');
  await openProviders(page);

  const matrix = page.getByTestId('cli-matrix');
  const table = matrix.getByRole('table', { name: 'Lanes', exact: true });
  // Group headers also match tbody > tr[data-testid]; data-lane-kind is only
  // present on real lane rows, so this scopes the selector to lanes.
  const rows = table.locator('tbody > tr[data-lane-kind]');

  mkdirSync(OUT, { recursive: true });
  const metrics: {
    image: string;
    theme: 'dark' | 'light';
    expanded: boolean;
    rowCount: number;
    pageWidth: number;
    tableWidth: number;
  }[] = [];
  const cdp = await page.context().newCDPSession(page);

  async function pushMetric(
    image: string,
    theme: 'dark' | 'light',
    expanded: boolean,
  ): Promise<void> {
    metrics.push({
      image,
      theme,
      expanded,
      rowCount: await rows.count(),
      pageWidth: await page.evaluate(() => window.innerWidth),
      tableWidth: await table.evaluate(
        (element) => element.getBoundingClientRect().width,
      ),
    });
  }

  async function capture(name: string): Promise<void> {
    await table.evaluate((element) =>
      element.scrollIntoView({ block: 'center' }),
    );
    await settled(page);
    await page.screenshot({
      path: join(OUT, name),
      type: 'jpeg',
      quality: 85,
      animations: 'disabled',
    });
  }

  async function expandLane(id: string, name: string): Promise<void> {
    const card = table.getByTestId(`cli-provider-card-${id}`);
    const expander = card.getByRole('button', {
      name: `Details for ${name}`,
      exact: true,
    });
    if (await expander.isVisible()) {
      await expander.click();
    } else {
      await card
        .getByRole('button', { name: `More actions for ${name}`, exact: true })
        .click();
      await page
        .getByRole('menuitem', { name: `Details for ${name}`, exact: true })
        .click();
    }
    await expect(expander).toHaveAttribute('aria-expanded', 'true');
  }

  try {
    for (const theme of ['dark', 'light'] as const) {
      // Start each theme from a freshly prepared, collapsed state.
      if (theme === 'light') {
        await ui.prepare();
        await ui.goto('settings');
        await openProviders(page);
      }
      await setTheme(page, theme);
      await expect(page.locator('html')).toHaveAttribute(
        'data-theme-mode',
        theme,
      );
      await expect(matrix).toHaveAttribute('aria-busy', 'false');
      await expect.poll(() => rows.count()).toBeGreaterThanOrEqual(4);

      for (const width of [1440, 1920]) {
        // Remount so each width begins collapsed, even when its expander is hidden.
        if (width === 1920) {
          await ui.prepare();
          await ui.goto('settings');
          await openProviders(page);
          await setTheme(page, theme);
        }
        await setSize(page, cdp, width);
        await expect(matrix).toHaveAttribute('aria-busy', 'false');
        // One row per detected CLI: Codex, Antigravity, Claude, Copilot (disabled),
        // Cursor (not installed) and the "OpenRouter team" Ptah CLI instance.
        await expect.poll(() => rows.count()).toBe(6);
        await expect(
          table.getByTestId('cli-provider-card-codex'),
        ).toBeVisible();
        await expect(
          table.getByTestId('cli-provider-card-antigravity'),
        ).toBeVisible();
        await expect(
          table.getByTestId('cli-matrix-row-preview-openrouter'),
        ).toBeVisible();
        await expect(table.locator('.ptah-table-message-cell')).toHaveCount(0);

        // Collapsed table.
        await capture(`lanes-${width}-${theme}.jpg`);
        await pushMetric(`lanes-${width}-${theme}.jpg`, theme, false);

        // Codex expanded (original shot, preserved).
        await expandLane('codex', 'Codex');
        await expect(page.locator('#lane-detail-codex')).toBeVisible();
        await capture(`lanes-${width}-${theme}-expanded.jpg`);
        await pushMetric(`lanes-${width}-${theme}-expanded.jpg`, theme, true);

        // Antigravity details with the new Run payer row.
        await expandLane('antigravity', 'Antigravity');
        const agyDetail = page.locator('#lane-detail-antigravity');
        await expect(agyDetail).toBeVisible();
        await expect(
          agyDetail.getByTestId('lane-detail-run-payer'),
        ).toBeVisible();
        await capture(`lanes-${width}-${theme}-agy-details.jpg`);
        await pushMetric(
          `lanes-${width}-${theme}-agy-details.jpg`,
          theme,
          true,
        );

        // Open the Run payer popover. The popover is rendered in a CDK overlay,
        // so the full viewport is captured to keep both the detail and popover.
        await agyDetail
          // The accessible name names both accounts, so match its start only.
          .getByRole('button', { name: /^Copy arguments/ })
          .click();
        await expect(page.locator('.payer-menu')).toBeVisible();
        await capture(`lanes-${width}-${theme}-agy-payer-open.jpg`);
        await pushMetric(
          `lanes-${width}-${theme}-agy-payer-open.jpg`,
          theme,
          true,
        );

        // Close the popover before the next width/theme iteration.
        await page.keyboard.press('Escape');
      }
    }
    writeFileSync(
      join(OUT, 'metrics.json'),
      JSON.stringify(metrics, null, 2) + '\n',
    );
  } finally {
    await cdp.detach();
  }
});
