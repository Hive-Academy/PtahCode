/**
 * Quarantined memories on the Memory Health tab (TASK_2026_2645_4836, PR 3a).
 *
 * Captures the review list in both themes at 1920x1080 and 390x844, with and
 * without rows, and the banner for a failed restore with a failed re-read at
 * 390x844. It restores two ticked rows and asserts the restore call (one
 * workspace, the ticked ids), that those rows leave the list, and that Tab and
 * Space tick a row. The list mock is stateful, so a re-read after the restore
 * returns the remaining rows. All data is invented; the harness launches with
 * a fresh profile and database.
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
import { UI_RPC_ERROR_KEY } from '../support/ui-driver';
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

function quarantined(count: number, prefix: string) {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-q-${i}`,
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
  await ui.mockRpc({
    ...makeMemoryPageMocks(2_798),
    'memory:restoreQuarantined': `(params) => {
      const g = globalThis;
      g.__qGone = (g.__qGone ?? []).concat(params.ids);
      return { restored: params.ids.length };
    }`,
  });
  // One list per theme, so ids never repeat. The list answers like the host:
  // pages of the rows that are still quarantined, with the true total.
  const useList = async (
    rows: ReturnType<typeof quarantined>,
  ): Promise<void> => {
    await ui.mockRpc({
      'memory:listQuarantined': `(params) => {
        const gone = globalThis.__qGone ?? [];
        const rows = ${JSON.stringify(rows)}.filter((r) => !gone.includes(r.id));
        const offset = params.offset ?? 0;
        return {
          items: rows.slice(offset, offset + (params.limit ?? 50)),
          total: rows.length,
        };
      }`,
    });
  };
  await ui.prepare({
    initialView: 'chat',
    workspaceRoot: MEMORY_WORKSPACE,
    workspaceName: 'ptah-e2e-ws',
  });
  const measures: Record<string, unknown> = {};
  const images: string[] = [];
  const panel = page.locator('[data-testid="memory-quarantine-panel"]');
  const rowsLocator = page.locator('[data-testid="memory-quarantine-row"]');
  const openHealth = async (theme: 'dark' | 'light'): Promise<void> => {
    await ui.openTab('memory');
    await setTheme(page, theme);
    const tab = page.locator(
      '[data-testid="thoth-section-memory"] [role="tab"][data-tab-id="health"]',
    );
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(panel).toBeVisible();
    await expect(rowsLocator.first()).toBeVisible();
    await panel.scrollIntoViewIfNeeded();
    await settled(page);
  };
  /** Read the list again and wait until it shows the first page of this theme. */
  const reload = async (theme: string, rows: number): Promise<void> => {
    await page.locator('[data-testid="memory-quarantine-reload"]').click();
    await expect(
      page.locator('[data-testid="memory-quarantine-restore-selected"]'),
    ).toContainText('(0)');
    await expect(rowsLocator).toHaveCount(rows);
    await expect(rowsLocator.first()).toHaveAttribute(
      'data-row-id',
      `${theme}-q-0`,
    );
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
    const rows = quarantined(60, theme);
    await useList(rows);
    await resize(1920, 1080);
    await openHealth(theme);
    await reload(theme, 50);
    await expect(
      panel.locator('[data-testid="memory-quarantine-shown"]'),
    ).toHaveText('Showing 50 of 60');
    await expect(
      panel.locator('[data-testid="memory-quarantine-more"]'),
    ).toBeVisible();
    await shot(`health-quarantine-1920x1080-${theme}`);
    const boxes = page.locator(
      '[data-testid="memory-quarantine-row"] input[type="checkbox"]',
    );
    await boxes.nth(0).check();
    await boxes.nth(1).check();
    await expect(
      page.locator('[data-testid="memory-quarantine-restore-selected"]'),
    ).toContainText('(2)');
    await shot(`health-quarantine-selected-1920x1080-${theme}`);
    const before = (await ui.getObservedCalls('memory:restoreQuarantined'))
      .length;
    await page
      .locator('[data-testid="memory-quarantine-restore-selected"]')
      .click();
    await expect(
      page.locator('[data-testid="memory-quarantine-notice"]'),
    ).toHaveText('Restored 2 memories.');
    const calls = await ui.getObservedCalls('memory:restoreQuarantined');
    expect(calls).toHaveLength(before + 1);
    // One workspace and exactly the ticked ids.
    expect(calls[calls.length - 1].params).toEqual({
      workspaceRoot: MEMORY_WORKSPACE,
      ids: [`${theme}-q-0`, `${theme}-q-1`],
    });
    measures[`restoreCalls-${theme}`] = calls[calls.length - 1].params;
    // The restored rows are gone; the re-read still shows a full page.
    await expect(page.locator(`[data-row-id="${theme}-q-0"]`)).toHaveCount(0);
    await expect(page.locator(`[data-row-id="${theme}-q-1"]`)).toHaveCount(0);
    await expect(rowsLocator).toHaveCount(50);
    await expect(
      panel.locator('[data-testid="memory-quarantine-shown"]'),
    ).toHaveText('Showing 50 of 58');
    // The bulk button became disabled with the ticks gone: focus must be on
    // the Restore button of the nearest remaining row, not lost to the page.
    await expect(
      page.locator(
        `[data-row-id="${theme}-q-2"] [data-testid="memory-quarantine-restore"]`,
      ),
    ).toBeFocused();
    await expect(
      page.locator('[data-testid="memory-quarantine-restore-selected"]'),
    ).toContainText('(0)');
    await shot(`health-quarantine-restored-1920x1080-${theme}`);
    // Keyboard: from the select-all box, Tab reaches the first row box and
    // Space ticks it.
    await page.locator('[data-testid="memory-quarantine-select-all"]').focus();
    await page.keyboard.press('Tab');
    await expect(boxes.nth(0)).toBeFocused();
    await page.keyboard.press('Space');
    await expect(boxes.nth(0)).toBeChecked();
    measures[`keyboardTick-${theme}`] = true;
    // Phone width, from a clean read.
    await resize(390, 844);
    await openHealth(theme);
    await page.locator('[data-testid="memory-quarantine-reload"]').click();
    await expect(
      page.locator('[data-testid="memory-quarantine-restore-selected"]'),
    ).toContainText('(0)');
    await expect(rowsLocator).toHaveCount(50);
    await shot(`health-quarantine-390x844-${theme}`);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    measures[`phoneOverflow-${theme}`] = overflow;
    expect(overflow).toBeLessThanOrEqual(0);
    const smallText = await page.evaluate(() => {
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
    measures[`fonts-${theme}`] = smallText;
    expect(smallText).toEqual([]);
  }

  // Empty list.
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

  // A restore that fails while the list cannot be read again: one banner that
  // names both failures, at phone width.
  await resize(390, 844);
  for (const theme of ['dark', 'light'] as const) {
    const prefix = `fail-${theme}`;
    const rows = quarantined(6, prefix);
    const failure = JSON.stringify({ [UI_RPC_ERROR_KEY]: 'down' });
    await ui.mockRpc({
      'memory:restoreQuarantined': `() => {
        globalThis.__qDown = '${theme}';
        return ${failure};
      }`,
      'memory:listQuarantined': `(params) => {
        if (globalThis.__qDown === '${theme}') return ${failure};
        const rows = ${JSON.stringify(rows)};
        const offset = params.offset ?? 0;
        return {
          items: rows.slice(offset, offset + (params.limit ?? 50)),
          total: rows.length,
        };
      }`,
    });
    // Health is still open with an empty list. Reload before waiting for rows.
    await setTheme(page, theme);
    await reload(prefix, 6);
    await page
      .locator('[data-testid="memory-quarantine-row"] input[type="checkbox"]')
      .first()
      .check();
    await page
      .locator('[data-testid="memory-quarantine-restore-selected"]')
      .click();
    const banner = page.locator('[data-testid="memory-quarantine-error"]');
    await expect(banner).toContainText('the list could not be read again');
    await banner.scrollIntoViewIfNeeded();
    await shot(`health-quarantine-both-errors-390x844-${theme}`);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    measures[`bothErrorsOverflow-${theme}`] = overflow;
    expect(overflow).toBeLessThanOrEqual(0);
  }

  writeFileSync(
    join(OUT, 'run.json'),
    JSON.stringify(
      { images, measures, consoleErrors: [...new Set(consoleErrors)] },
      null,
      2,
    ),
  );
});
