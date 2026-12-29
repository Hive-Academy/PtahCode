import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import type { Frame, Page } from '@playwright/test';

import { test, expect } from '../support/fixtures';

const OUT =
  process.env['PTAH_PREVIEW_OUT'] ??
  join(
    __dirname,
    '../../../../dist/apps/ptah-electron-e2e/design-preview-shots',
  );
const HEIGHT = 1000;

const repo = { owner: 'Hive-Academy', name: 'PtahCode' };
const now = Date.now();
const iso = (offsetMin: number) =>
  new Date(now + offsetMin * 60_000).toISOString();

const repositories = [
  { ...repo, enabled: true, dryRun: false, publicationPaused: false },
];

function settingsResponse(enabled: boolean) {
  return {
    settings: {
      repositories,
      maintainerLogins: [],
      pollMinutes: 10,
      globalPublicationPaused: false,
      laneCapPerPr: 6,
      confidenceFloor: 0.8,
      maxNewInline: 10,
      fallbackFamilies: [],
      ...(enabled ? { mentionReviewsEnabled: true } : {}),
    },
    hasToken: false,
    tokenStorage: 'encrypted',
    lanes: { pool: [{ lane: 'claude-code', model: null }], pins: {} },
    lanesCorrupt: false,
  };
}

const runs = [
  { prNumber: 501, prTitle: 'Add retry budget to the lane pool', trigger: 'poll' },
  { prNumber: 502, prTitle: 'Move session store to SQLite', trigger: 'manual' },
  { prNumber: 503, prTitle: 'Redesign settings drawer', trigger: 'mention' },
].map((run, index) => ({
  ...run,
  repo,
  headSha: String(index + 1).repeat(40),
  attemptId: `rvw-${run.prNumber}-01`,
  configHash: 'b'.repeat(40),
  status: 'succeeded',
  createdAt: iso(-10 - index * 20),
  startedAt: iso(-10 - index * 20),
  completedAt: iso(-6 - index * 20),
  deadlineAt: iso(50 - index * 20),
  coverage: [],
  stages: [],
}));

/** Ptah Glass (dark, the default) or Ptah Glass Light, picked in the Glass tab of the theme menu. */
async function setTheme(page: Page, mode: 'dark' | 'light'): Promise<void> {
  const html = page.locator('html');
  const theme = mode === 'dark' ? 'ptah-glass' : 'ptah-glass-light';
  if ((await html.getAttribute('data-theme')) === theme) return;
  await page.getByRole('button', { name: 'Change theme' }).click();
  await page.getByRole('tab', { name: 'Glass', exact: true }).click();
  await page
    .locator(`button.theme-tile[data-theme="${theme}"]:visible`)
    .first()
    .click();
  await page.keyboard.press('Escape').catch(() => undefined);
  await expect(html).toHaveAttribute('data-theme', theme);
  await expect(html).toHaveAttribute('data-theme-mode', mode);
  await page.waitForTimeout(500);
}

async function shoot(page: Page, name: string): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({
    path: join(OUT, `${name}.jpg`),
    type: 'jpeg',
    quality: 82,
    animations: 'disabled',
  });
}

test.describe('design preview — review mention trigger', () => {
  for (const mode of ['dark', 'light'] as const) {
    test(`captures settings, triggers and run header in ${mode}`, async ({
      ui,
      mainWindow: page,
    }) => {
      await ui.mockRpc({
        'review:listRepositories': repositories,
        'review:getSettings': settingsResponse(false),
        'review:getBotIdentity': null,
        'review:listLanes': {
          lanes: [
            {
              id: 'claude-code',
              label: 'Claude Code',
              family: 'anthropic',
              limitState: 'confirmed-room',
              catalog: {
                status: 'read',
                models: ['haiku'],
                truncated: false,
                verifiable: true,
              },
            },
          ],
          blockedModels: [],
        },
        'review:listRuns': {
          runs,
          nextCursor: null,
          poll: {
            status: 'succeeded',
            error: null,
            lastSuccessAt: iso(-1),
            lastErrorAt: null,
          },
        },
        'review:getRun': `(params) => (${JSON.stringify(runs)}).find((r) => r.attemptId === params.attemptId) ?? null`,
        'review:listFindings': { findings: [] },
      });
      await ui.prepare();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1440,
        height: HEIGHT,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await expect
        .poll(() => page.evaluate(() => window.innerWidth))
        .toBe(1440);
      await ui.goto('chat');
      await ui.goto('settings');
      await setTheme(page, mode);

      let root: Frame = page.mainFrame();
      const row = (frame: Frame, n: number) =>
        frame.locator(`button[aria-label^="PR ${n}"]`).first();
      await expect(async () => {
        await ui.pushEvent({
          type: 'switchView',
          payload: { view: 'review-runs' },
        });
        for (const frame of page.frames()) {
          if (await row(frame, 501).isVisible()) {
            root = frame;
            return;
          }
        }
        throw new Error('Review run row not found');
      }).toPass({ timeout: 30_000 });

      const prefix = `${mode}-review-mention`;
      // The native drawer renders its panel outside the component host element.
      const drawer = root.getByRole('dialog', { name: 'Review settings' });
      const checkbox = drawer.getByRole('checkbox', {
        name: 'Review on bot mention',
      });
      const help = drawer.locator('#review-mention-help');
      for (const enabled of [false, true]) {
        // Opening the drawer fetches the saved settings again.
        if (enabled) {
          await ui.mockRpc({ 'review:getSettings': settingsResponse(true) });
        }
        await root
          .getByRole('button', { name: 'Review settings', exact: true })
          .click();
        await expect(checkbox).toBeVisible();
        await expect(checkbox).toBeChecked({ checked: enabled });
        await expect(help).toContainText('@<botLogin> review');
        await help.scrollIntoViewIfNeeded();
        await expect(help).toBeVisible();
        await expect(help).toBeInViewport({ ratio: 1 });
        await expect(checkbox).toBeInViewport();
        await shoot(page, `${prefix}-${enabled ? '02-checked' : '01-unset'}`);
        await drawer
          .getByRole('button', { name: 'Close review settings' })
          .click();
        await expect(drawer).toBeHidden();
      }

      for (const [pr, label] of [
        [501, 'Poll'],
        [502, 'Manual'],
        [503, 'Mention'],
      ] as const) {
        const trigger = row(root, pr).getByTestId('review-run-trigger');
        await expect(trigger).toBeVisible();
        await expect(trigger).toHaveText(label);
      }
      await shoot(page, `${prefix}-03-list`);

      await row(root, 503).click();
      const header = root.locator('ptah-review-run-header');
      await expect(header.getByText('#503')).toBeVisible();
      await expect(header.getByText(/· Mention$/)).toBeVisible();
      await shoot(page, `${prefix}-04-detail`);
    });
  }
});
