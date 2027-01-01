/**
 * Capture of the tasks "excluded folders" drawer with its "Pull-request check"
 * section showing the two newer skip reasons, "Open phases" (`open-phases`) and
 * "Phase table unreadable" (`phases-unreadable`), next to the older reasons.
 *
 * The real renderer runs in Electron. Only the RPCs are mocked:
 * `tasks:board` answers with an empty board plus three excluded folders (so the
 * status rail shows the "excluded folder(s) - see why" trigger), and
 * `tasks:prScanStatus` answers with non-zero counts. The theme is picked through
 * the real theme picker (Anubis dark and Anubis Light).
 *
 * Build first (coordinator, each under the verify lock):
 *   node scripts/verify.mjs --exec --task <n1> -- npx nx run ptah-electron:build-dev
 *   node scripts/verify.mjs --exec --task <n2> -- npx nx run ptah-electron:copy-renderer-dev
 * Then capture:
 *   node scripts/verify.mjs --exec --task <n3> -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts task-pr-scan-drawer.shot
 * Optional: PTAH_SHOT_DIR overrides the output directory.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/specs/phase-hold-drawer/screenshots',
);

interface CaptureTheme {
  /** File name fragment and log label. */
  readonly slug: string;
  /** Theme category tab in the picker. */
  readonly category: 'Dark' | 'Light';
  /** Theme name expected on `html[data-theme]`. */
  readonly theme: string;
}

const THEMES: readonly CaptureTheme[] = [
  { slug: 'anubis', category: 'Dark', theme: 'anubis' },
  { slug: 'anubis-light', category: 'Light', theme: 'anubis-light' },
];

/** An empty board that still reports three excluded folders by name. */
function boardWithExclusions() {
  return {
    columns: {
      backlog: [],
      in_progress: [],
      in_review: [],
      blocked: [],
      done: [],
      cancelled: [],
    },
    excluded: [
      { folderName: 'TASK_2026_501', reason: 'no_carrier' },
      { folderName: 'TASK_2026_502', reason: 'yaml_unparseable' },
      { folderName: 'notes-scratch', reason: 'no_frontmatter' },
    ],
    excludedCount: 3,
    specsDirExists: true,
  };
}

/** Non-zero counts for the two new reasons plus a few older ones. */
function prScanStatus() {
  return {
    lastScanAt: Date.now() - 4 * 60_000,
    skipped: {
      'no-session-link': 5,
      'no-branch': 3,
      'invalid-frontmatter': 1,
      'ineligible-status': 7,
      'open-phases': 2,
      'phases-unreadable': 1,
    },
  };
}

/** Pick one theme through the real theme picker. */
async function setTheme(page: Page, target: CaptureTheme): Promise<void> {
  await page.mouse.move(0, 0);
  await page.getByRole('button', { name: 'Change theme' }).click();
  await page.getByRole('tab', { name: target.category, exact: true }).click();
  await page.locator('button.theme-tile:visible').first().click();
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveAttribute(
    'data-theme',
    target.theme,
  );
}

async function settled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

test('captures the PR-scan drawer with the open-phases and phases-unreadable reasons in two themes', async ({
  ui,
  mainWindow: page,
  electronApp,
}) => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(1400, 1000);
  });
  await ui.mockRpc({
    'tasks:board': boardWithExclusions(),
    'tasks:prScanStatus': prScanStatus(),
    'tasks:getViews': { views: [], activeViewId: null, skipped: 0 },
  });
  await ui.prepare();

  for (const theme of THEMES) {
    await ui.goto('canvas');
    await setTheme(page, theme);
    await ui.goto('tasks');
    await expect(page.locator('ptah-tasks-view')).toBeVisible();

    const trigger = page.locator('[data-testid="tasks-excluded-trigger"]');
    await expect(trigger).toBeVisible();
    await trigger.click();

    const panel = page.locator('[data-testid="native-drawer-panel"]');
    await expect(panel).toBeVisible();
    const openPhases = panel.locator(
      '[data-testid="tasks-pr-skip-open-phases"]',
    );
    const unreadable = panel.locator(
      '[data-testid="tasks-pr-skip-phases-unreadable"]',
    );
    await expect(openPhases).toBeVisible();
    await expect(unreadable).toBeVisible();
    await expect(openPhases).toContainText('Open phases');
    await expect(unreadable).toContainText('Phase table unreadable');
    await settled(page);

    // Overflow / truncation check on the two new cards and their sentences.
    const fit = await panel
      .locator(
        '[data-testid^="tasks-pr-skip-"]:not([data-testid="tasks-pr-skip-count"])',
      )
      .evaluateAll((cards) =>
        cards.map((card) => ({
          id: card.getAttribute('data-testid'),
          clippedX: card.scrollWidth > card.clientWidth,
          clippedY: card.scrollHeight > card.clientHeight,
          height: Math.round(card.getBoundingClientRect().height),
        })),
      );
    console.log(
      `pr-scan-drawer theme=${theme.slug} fit=${JSON.stringify(fit)}`,
    );

    await page.screenshot({
      path: join(OUT, `pr-scan-drawer-${theme.slug}.png`),
      animations: 'disabled',
    });
    await panel.locator('[data-testid="tasks-pr-check"]').screenshot({
      path: join(OUT, `pr-scan-section-${theme.slug}.png`),
      animations: 'disabled',
    });

    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  }
});
