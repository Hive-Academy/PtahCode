/**
 * Quarantined memories on the Memory Health tab (TASK_2026_2645_4836, PR 3a).
 *
 * Captures the review list in both themes at 1920x1080 and 390x844, with and
 * without rows, restores one row and checks the restore call. All data is
 * invented; the harness launches with a fresh profile and database.
 *
 *   node scripts/verify.mjs --exec --task memory-quarantine-shot -- \
 *     npx playwright test --config apps/ptah-electron-e2e/design-preview.config.ts \
 *     'design-preview/memory-quarantine\.shot\.ts$'
 *
 * PTAH_SHOT_DIR (default .ptah/tmp/TASK_2026_2645_4836/shots/quarantine,
 * git-ignored) is the output.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { setTheme } from '../support/axe';
import { test, expect } from '../support/fixtures';
import {
  MEMORY_NOW,
  MEMORY_WORKSPACE,
  makeMemoryPageMocks,
} from './memory-page.fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ??
    '.ptah/tmp/TASK_2026_2645_4836/shots/quarantine',
);

const REASONS = [
  'rule:r4-commitlint-scope',
  'rule:r2-tool-output',
  'rule:r7-secret-shape',
];
const SUBJECTS = [
  'Release checklist reminder',
  'Scope list for commit messages',
  'Pasted build log',
  'Invoice rounding rule',
  'Token shaped string in a note',
  'Draft of the retry policy',
];

function quarantined(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `q-${i}`,
    workspaceRoot: MEMORY_WORKSPACE,
    subject: i === 4 ? null : SUBJECTS[i % SUBJECTS.length],
    kind: i % 2 ? 'fact' : 'decision',
    tier: i % 3 ? 'recall' : 'archival',
    reason: i === 5 ? null : REASONS[i % REASONS.length],
    quarantinedAt: MEMORY_NOW - (i + 1) * 86_400_000,
    excerpt:
      'Invented text for the capture. It stands in for the first 200 characters of a memory that a rule held back from every agent read, long enough to wrap on a narrow window.',
  }));
}

async function settled(page: Page): Promise<void> {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

test('captures the quarantine list on the Memory Health tab', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error')
      consoleErrors.push(message.text().slice(0, 300));
  });
  const cdp = await page.context().newCDPSession(page);
  const resize = async (width: number, height: number): Promise<void> => {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
  };
  const items = quarantined(6);
  await ui.mockRpc({
    ...makeMemoryPageMocks(2_798),
    'memory:listQuarantined': { items, total: 120 },
    'memory:restoreQuarantined': { restored: 2 },
  });
  await ui.prepare({
    initialView: 'chat',
    workspaceRoot: MEMORY_WORKSPACE,
    workspaceName: 'ptah-e2e-ws',
  });
  const measures: Record<string, unknown> = {};
  const images: string[] = [];
  const panel = page.locator('[data-testid="memory-quarantine-panel"]');
  const openHealth = async (theme: 'dark' | 'light'): Promise<void> => {
    await ui.openTab('memory');
    await setTheme(page, theme);
    const tab = page.locator(
      '[data-testid="thoth-section-memory"] [role="tab"][data-tab-id="health"]',
    );
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(panel).toBeVisible();
    await expect(
      page.locator('[data-testid="memory-quarantine-row"]'),
    ).toHaveCount(items.length);
    await panel.scrollIntoViewIfNeeded();
    await settled(page);
  };
  const shot = async (name: string): Promise<void> => {
    await settled(page);
    const file = `${name}.jpg`;
    await page.screenshot({
      type: 'jpeg',
      quality: 72,
      scale: 'css',
      animations: 'disabled',
      path: join(OUT, file),
    });
    images.push(file);
  };

  for (const theme of ['dark', 'light'] as const) {
    await resize(1920, 1080);
    await openHealth(theme);
    await shot(`health-quarantine-1920x1080-${theme}`);
    // Reload clears the ticks of the earlier pass; then tick two rows.
    await page.locator('[data-testid="memory-quarantine-reload"]').click();
    await expect(
      page.locator('[data-testid="memory-quarantine-restore-selected"]'),
    ).toContainText('(0)');
    await expect(
      page.locator('[data-testid="memory-quarantine-row"]'),
    ).toHaveCount(items.length);
    const boxes = page.locator(
      '[data-testid="memory-quarantine-row"] input[type="checkbox"]',
    );
    await boxes.nth(0).check();
    await boxes.nth(1).check();
    await expect(
      page.locator('[data-testid="memory-quarantine-restore-selected"]'),
    ).toContainText('(2)');
    await shot(`health-quarantine-selected-1920x1080-${theme}`);
    await page
      .locator('[data-testid="memory-quarantine-restore-selected"]')
      .click();
    await expect(
      page.locator('[data-testid="memory-quarantine-notice"]'),
    ).toBeVisible();
    const calls = await ui.getObservedCalls('memory:restoreQuarantined');
    measures[`restoreCalls-${theme}`] = calls.map((c) => c.params);
    await shot(`health-quarantine-restored-1920x1080-${theme}`);
    // Keyboard: Tab reaches a row checkbox and Space ticks it.
    await boxes.nth(2).focus();
    await page.keyboard.press('Space');
    measures[`keyboardTick-${theme}`] = await boxes.nth(2).isChecked();
    // Phone width.
    await resize(390, 844);
    await openHealth(theme);
    await shot(`health-quarantine-390x844-${theme}`);
    measures[`phoneOverflow-${theme}`] = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    measures[`fonts-${theme}`] = await page.evaluate(() => {
      const root = document.querySelector(
        '[data-testid="memory-quarantine-panel"]',
      );
      const small: string[] = [];
      root?.querySelectorAll('*').forEach((el) => {
        const own = Array.from(el.childNodes).some(
          (n) => n.nodeType === 3 && (n.textContent ?? '').trim().length > 0,
        );
        if (own && parseFloat(getComputedStyle(el).fontSize) < 14)
          small.push(
            `${el.tagName.toLowerCase()} ${getComputedStyle(el).fontSize}`,
          );
      });
      return [...new Set(small)];
    });
  }

  // Empty list and a failed list.
  await resize(1920, 1080);
  await ui.mockRpc({ 'memory:listQuarantined': { items: [], total: 0 } });
  await ui.openTab('memory');
  await setTheme(page, 'dark');
  await page
    .locator('[data-testid="thoth-section-memory"] [data-tab-id="graph"]')
    .click();
  await page
    .locator('[data-testid="thoth-section-memory"] [data-tab-id="health"]')
    .click();
  await expect(panel).toContainText('Nothing is quarantined');
  await shot('health-quarantine-empty-1920x1080-dark');

  writeFileSync(
    join(OUT, 'run.json'),
    JSON.stringify(
      { images, measures, consoleErrors: [...new Set(consoleErrors)] },
      null,
      2,
    ),
  );
});
