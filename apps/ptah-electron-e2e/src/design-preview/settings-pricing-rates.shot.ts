/**
 * Issue #1782 visual check: the Pricing row of an API-key owner's plan-limit
 * card details, showing the applied rate per model. The same build renders the
 * "before" state (`PTAH_SHOT_PREFIX=before` leaves the spend record without
 * model rates, so the row keeps its generic Pricing line) and the "after"
 * state, in both themes.
 *
 * Build first (coordinator, each under the verify lock):
 *   node scripts/verify.mjs --exec --task <n1> -- npx nx run ptah-electron:build-dev
 *   node scripts/verify.mjs --exec --task <n2> -- npx nx run ptah-electron:copy-renderer-dev
 * Then capture:
 *   node scripts/verify.mjs --exec --task <n3> -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts settings-pricing-rates.shot
 * Optional: PTAH_SHOT_DIR overrides the output directory; PTAH_SHOT_PREFIX
 * (default "after") names the file prefix.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { fiveStateSnapshot } from './plan-limits-cards.fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/specs/TASK_2026_2491_1782/screenshots',
);
const PREFIX = process.env['PTAH_SHOT_PREFIX'] ?? 'after';
const WIDTH = 1440;
const HEIGHT = 2200;

const RATES = [
  {
    modelId: 'claude-sonnet-5-5',
    observedAtMs: 0,
    rate: {
      inputMicroUsdPerMtok: 3_000_000,
      outputMicroUsdPerMtok: 15_000_000,
      cacheReadMicroUsdPerMtok: 300_000,
      cacheCreationMicroUsdPerMtok: 3_750_000,
      source: 'bundled' as const,
      version: '2026-11-18',
    },
  },
  {
    modelId: 'gpt-6-sol',
    observedAtMs: 0,
    rate: {
      inputMicroUsdPerMtok: 1_250_000,
      outputMicroUsdPerMtok: 10_000_000,
      cacheReadMicroUsdPerMtok: 125_000,
      cacheCreationMicroUsdPerMtok: null,
      source: 'openrouter' as const,
      version: null,
    },
  },
];

async function setTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  if ((await page.locator('html').getAttribute('data-theme-mode')) !== theme) {
    await page.getByRole('button', { name: 'Change theme' }).click();
    await page
      .getByRole('tab', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true })
      .click();
    if ((await page.locator('html').getAttribute('data-theme-mode')) !== theme) {
      await page
        .getByRole('tabpanel', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true })
        .getByRole('button')
        .first()
        .click();
    }
    await page.keyboard.press('Escape');
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme-mode', theme);
}

test('captures the Pricing row with per-model rates in both themes', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  const now = Date.now();
  const snapshot = fiveStateSnapshot(now);
  const withRates = {
    ...snapshot,
    owners: snapshot.owners.map((entry) =>
      entry.owner.providerId === 'codex-api' && entry.apiKeyUsage
        ? {
            ...entry,
            apiKeyUsage: {
              ...entry.apiKeyUsage,
              ...(PREFIX === 'before'
                ? {}
                : { modelRates: RATES.map((rate) => ({ ...rate, observedAtMs: now })) }),
            },
          }
        : entry,
    ),
  };
  await ui.mockRpc({
    'workspace:getInfo': {
      folders: ['C:\\demo-workspace'],
      root: 'C:\\demo-workspace',
      activeFolder: 'C:\\demo-workspace',
      name: 'demo-workspace',
    },
    'provider:getPlanLimits': withRates,
  });
  await ui.prepare();
  await ui.goto('dashboard');
  const panel = page.locator('ptah-plan-limits-panel');
  await expect(panel).toBeVisible();

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: WIDTH,
    height: HEIGHT,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(WIDTH);

  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    const card = panel
      .locator('ptah-plan-limit-card')
      .filter({ hasText: 'Codex (API)' });
    await card.getByTestId('plan-limit-details').click();
    const details = page.getByTestId('plan-limit-details-panel');
    await expect(details).toBeVisible();
    // The evidence is the rendered row, not only the PNG: the after state names
    // each model and its rate, the before state keeps the generic line.
    if (PREFIX === 'before') {
      await expect(details).toContainText('USD, from model rates per million tokens when each turn completed.');
    } else {
      await expect(details).toContainText('Pricing · claude-sonnet-5-5');
      await expect(details).toContainText('In $3/M · Out $15/M · Cache read $0.3/M · Cache write $3.75/M');
      await expect(details).toContainText('Pricing · gpt-6-sol');
    }
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      );
    });
    await details.screenshot({
      path: join(OUT, `${PREFIX}-pricing-row-${theme}.png`),
      animations: 'disabled',
    });
    await page.keyboard.press('Escape');
    await expect(details).toHaveCount(0);
  }
});
