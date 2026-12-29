/**
 * TASK_2026_2482_d8c6 visual review: Analytics "Plan limits" grid
 * (`ptah-plan-limits-panel`, `ptah-plan-limit-card[layout="rings"]`) at
 * 1440px, dark and light, across six owner states (at-limit, stale,
 * usage-only-with-evidence, no-source, missing-key, families).
 *
 * Build first (coordinator, each under the verify lock):
 *   node scripts/verify.mjs --exec --task <n1> -- nx run ptah-electron:build-dev
 *   node scripts/verify.mjs --exec --task <n2> -- nx run ptah-electron:copy-renderer-dev
 * Then capture:
 *   node scripts/verify.mjs --exec --task <n3> -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts plan-limits-cards.shot
 * Optional: PTAH_SHOT_DIR overrides the output directory;
 * PTAH_SHOT_PREFIX (default "after") names the file prefix, so the same file
 * captures both sides of a before/after comparison by re-running with
 * PTAH_SHOT_PREFIX=before against a different build.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { PREVIEW_STATE_OWNERS, fiveStateSnapshot } from './plan-limits-cards.fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/specs/TASK_2026_2482_d8c6/screenshots',
);
const PREFIX = process.env['PTAH_SHOT_PREFIX'] ?? 'after';
const WIDTH = 1440;
const HEIGHT = 2200;
const CHIP_PROVIDERS = new Set(['grok']);

async function settled(page: Page): Promise<void> {
  // Scoped to the plan-limits panel, not the whole page: the Usage dashboard
  // region on the same Analytics route stays "Loading usage" forever here
  // because this shot deliberately never mocks `analytics:spendSummary` (out
  // of scope for this review), and that is a separate, independent region.
  await expect(page.locator('ptah-plan-limits-panel [aria-busy="true"]')).toHaveCount(0);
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

test('captures the Analytics Plan limits grid in both themes at 1440px, six owner states', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  const snapshot = fiveStateSnapshot(Date.now());
  expect(snapshot.owners.map(entry => entry.owner.key)).toEqual(PREVIEW_STATE_OWNERS.map(state => state.key));
  await ui.mockRpc({
    'workspace:getInfo': {
      folders: ['C:\\demo-workspace'],
      root: 'C:\\demo-workspace',
      activeFolder: 'C:\\demo-workspace',
      name: 'demo-workspace',
    },
    'provider:getPlanLimits': snapshot,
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
    await settled(page);
    for (const { owner } of snapshot.owners) {
      const provider = `[data-provider="${owner.providerId}"]`;
      if (CHIP_PROVIDERS.has(owner.providerId)) {
        await expect(panel.locator(`[data-testid="provider-limit-chip"]${provider}`), owner.key).toBeVisible();
      } else {
        const card = panel.locator(`[data-testid="provider-limit-card"]${provider}`);
        await expect(card.getByTestId('plan-limit-board-row'), owner.key).toBeVisible();
      }
    }
    const box = await panel.boundingBox();
    console.log(`plan-limits-cards ${theme} width=${WIDTH} content=${Math.round(box?.width ?? 0)}`);
    await panel.screenshot({
      path: join(OUT, `${PREFIX}-analytics-rings-${theme}.png`),
      animations: 'disabled',
    });
  }
});
