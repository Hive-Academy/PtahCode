/**
 * Opt-in, real-backend Electron review of a bot as a normal chat tab; never a
 * gate. Build separately first. All data is invented; no provider call is made
 * (no message is ever sent). The launcher gives the app its own temporary home,
 * so it never reads the real Ptah state.
 *
 *   npx nx build-dev ptah-electron && npx nx copy-renderer-dev ptah-electron
 *   node scripts/verify.mjs --exec --task bot-tab-shots -- node node_modules/@playwright/test/cli.js test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts bot-tab.shot
 *
 * Scenarios, each in both themes: (a) the tab opened from "Talk to bot",
 * (b) the `/` menu, (c) the Bots page editor with "Past runs" open, (d) the tab
 * of a bot that was disabled afterwards.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Locator } from '@playwright/test';
import { BotsWriteResultSchema } from '@ptah-extension/shared';
import {
  applyTheme as theme,
  botsRpc as rpc,
  test,
  expect,
} from './bots.fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/tmp/bot-tab-screens',
);
// Measurements for the local review only; the folder is git-ignored.
const EVIDENCE_OUT = resolve(ROOT, '.ptah/tmp/bot-tab-shots');
const ACTIVE = 'Release notes writer';
const PAUSED = 'Dependency watcher';

for (const appearance of ['ptah-glass', 'ptah-glass-light'] as const) {
  const label = appearance === 'ptah-glass' ? 'dark' : 'light';

  test(`Bot tab design review ${label}`, async ({
    ui,
    mainWindow: page,
    rpcBridge,
    botsWorkspace,
  }, testInfo) => {
    test.setTimeout(280_000);
    mkdirSync(OUT, { recursive: true });
    mkdirSync(EVIDENCE_OUT, { recursive: true });
    const evidencePath = join(EVIDENCE_OUT, `bot-tab-review-${label}.json`);
    const evidence: Record<string, unknown> = {};
    const surface = page.locator('ptah-bots-page');
    const banner = page.locator('[data-test="bot-tab-banner"]');

    const settle = async (): Promise<void> => {
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
      });
      await page.mouse.move(2, 2);
    };
    const shoot = async (state: string): Promise<void> => {
      // A toast about the temporary home's missing embedding model would hide
      // the pickers; it is not part of the surface under review.
      for (const close of await page
        .getByRole('button', { name: /^(close|dismiss)/i })
        .all()) {
        if (await close.isVisible()) await close.click().catch(() => undefined);
      }
      await settle();
      evidence[`${state}-overflow`] = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      );
      await page.screenshot({
        path: join(OUT, `bot-tab-${state}-${label}.png`),
        animations: 'disabled',
      });
      writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n');
    };
    const box = async (name: string, locator: Locator): Promise<void> => {
      evidence[name] = (await locator.count())
        ? await locator.first().boundingBox()
        : null;
    };
    const create = async (name: string, instructions: string) => {
      const created = BotsWriteResultSchema.parse(
        await rpc(rpcBridge, 'bots:create', {
          schemaVersion: 2,
          definition: {
            name,
            description: 'Invented bot for the design review.',
            instructions,
            skills: [],
            runtime: { kind: 'default' },
            memoryScope: { kind: 'private' },
            toolRequirements: { allow: [], deny: [] },
            triggers: [],
            approvalRules: { mode: 'ask' },
          },
        }),
      );
      let { record } = created;
      if (!record.enabled) {
        record = BotsWriteResultSchema.parse(
          await rpc(rpcBridge, 'bots:set-enabled', {
            id: record.id,
            expectedRevision: record.revision,
            enabled: true,
          }),
        ).record;
      }
      return record;
    };
    const showBots = async (): Promise<void> => {
      await page.getByRole('tab', { name: 'Bots', exact: true }).click();
      await expect(surface).toBeVisible();
    };
    const row = (name: string): Locator =>
      surface
        .getByRole('navigation', { name: 'Bots', exact: true })
        .getByRole('button', { name: new RegExp(`^${name},`) });
    const talkFromRow = async (name: string): Promise<void> => {
      await showBots();
      await expect(row(name)).toBeVisible();
      await surface
        .getByRole('button', { name: `Talk to bot - ${name}`, exact: true })
        .click();
      await expect(banner).toBeVisible();
      await expect(page.locator('[data-test="bot-tab-name"]')).toHaveText(name);
    };

    const cdp = await page.context().newCDPSession(page);
    try {
      await ui.getObservedCalls('workspace:getInfo');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await expect
        .poll(() => page.evaluate(() => window.innerWidth))
        .toBe(1280);
      await theme(page, appearance);

      const active = await create(
        ACTIVE,
        'Write clear release notes from completed work. Ask before publishing.',
      );
      evidence['activeBotId'] = active.id;

      // (a) Open the bot as a chat tab from the Bots page row.
      await talkFromRow(ACTIVE);
      await shoot('a-tab');
      await box('edit-button', page.locator('[data-test="bot-tab-edit"]'));
      await box(
        'new-session-button',
        page.locator('[data-test="bot-tab-new-session"]'),
      );
      evidence['composerAria'] = await page
        .locator('textarea[role="combobox"]')
        .first()
        .evaluate((el: HTMLTextAreaElement) => ({
          readOnly: el.readOnly,
          placeholder: el.placeholder,
          label: el.id
            ? (document.querySelector(`label[for="${el.id}"]`)?.textContent ??
              null)
            : null,
        }));
      evidence['bannerText'] = await banner.innerText();

      // (b) The slash menu offers only /rollover.
      const composer = page.locator('textarea[role="combobox"]').first();
      await composer.click();
      await composer.pressSequentially('/');
      // Soft: a missing entry fails the review, but the other shots are taken.
      await expect
        .soft(page.getByRole('option').filter({ hasText: 'rollover' }))
        .toBeVisible({ timeout: 10_000 });
      await shoot('b-slash');
      evidence['slashOptions'] = await page
        .locator('[role="option"]')
        .allInnerTexts();
      await page.keyboard.press('Escape');
      await composer.fill('');

      // (c) The Bots page editor with "Past runs" open.
      await showBots();
      await row(ACTIVE).click();
      const editor = surface.getByRole('article');
      await expect(editor.getByRole('textbox', { name: /^Name/ })).toHaveValue(
        ACTIVE,
      );
      const past = surface.getByRole('button', {
        name: 'Past runs',
        exact: true,
      });
      await past.scrollIntoViewIfNeeded();
      await past.click();
      await expect(past).toHaveAttribute('aria-expanded', 'true');
      // The section sits under the save bar: scroll its body into the view.
      const history = surface.locator('[data-testid="bot-run-history"]');
      await expect(history).toBeVisible();
      await history.scrollIntoViewIfNeeded();
      await shoot('c-past-runs');

      // (d) A tab of a bot that is disabled afterwards.
      const paused = await create(
        PAUSED,
        'Review dependency changes and explain compatibility risks.',
      );
      // The page loads its roster on entry; leave and enter it again.
      await page.getByRole('tab', { name: 'Chat', exact: true }).click();
      await talkFromRow(PAUSED);
      await shoot('d-before-disable');
      BotsWriteResultSchema.parse(
        await rpc(rpcBridge, 'bots:set-enabled', {
          id: paused.id,
          expectedRevision: paused.revision,
          enabled: false,
        }),
      );
      await expect(page.locator('[data-test="bot-tab-state"]')).toContainText(
        'Disabled',
        { timeout: 20_000 },
      );
      await shoot('d-disabled');
      evidence['disabledBanner'] = await banner.innerText();
      evidence['disabledComposer'] = await page
        .locator('textarea[role="combobox"]')
        .first()
        .evaluate((el: HTMLTextAreaElement) => ({
          readOnly: el.readOnly,
          placeholder: el.placeholder,
        }));
    } finally {
      evidence['softErrors'] = testInfo.errors.map((error) => error.message);
      writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n');
      await cdp
        .send('Emulation.clearDeviceMetricsOverride')
        .catch(() => undefined);
      await cdp.detach().catch(() => undefined);
    }
  });
}
