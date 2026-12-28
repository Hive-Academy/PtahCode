/**
 * Opt-in Electron review of the "Talk to bot" conversation panel; never a gate.
 * Bot CRUD runs on the real backend; the six conversation RPC methods are
 * answered from main-process mocks (bots-conversation.fixtures). Build first.
 * node scripts/verify.mjs --exec --task bots-conversation-shots -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts bots-conversation.shot
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  BotsGetResultSchema,
  BotsListResultSchema,
  BotsWriteResultSchema,
} from '@ptah-extension/shared';
import { applyTheme, botsRpc } from './bots.fixtures';
import {
  conversationScene,
  expect,
  test,
  type SceneKind,
  type SceneTarget,
} from './bots-conversation.fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/specs/TASK_2026_2642_0d0c/screens',
);
const WIDTH = 1280;
const NARROW_WIDTH = 800;
const PRIMARY = 'Release notes writer';
const SECONDARY = 'Dependency watcher';

for (const appearance of ['ptah-glass', 'ptah-glass-light']) {
  test(`Bots conversation design review ${WIDTH} ${appearance}`, async ({
    ui,
    mainWindow: page,
    rpcBridge,
    botsWorkspace,
    conversationMocks,
  }, testInfo) => {
    mkdirSync(OUT, { recursive: true });
    const evidence: { image: string; overflow: boolean }[] = [];
    const evidencePath = join(
      OUT,
      `bots-conversation-review-${WIDTH}-${appearance}.json`,
    );
    const writeEvidence = () =>
      writeFileSync(
        evidencePath,
        JSON.stringify(
          {
            evidence,
            softErrors: testInfo.errors.map((error) => error.message),
          },
          null,
          2,
        ) + '\n',
      );
    const cdp = await page.context().newCDPSession(page);
    const surface = page.locator('ptah-bots-page');
    const editor = surface.getByRole('article');
    const saveBar = surface.locator('ptah-bot-save-bar');
    const panel = surface.locator('ptah-bot-conversation-panel');
    const roster = surface.getByRole('navigation', {
      name: 'Bots',
      exact: true,
    });
    const row = (label: string) =>
      roster.getByRole('button', { name: new RegExp(`^${label},`) });
    const rowTalk = (label: string) =>
      roster.getByRole('button', {
        name: `Talk to bot - ${label}`,
        exact: true,
      });

    let shotWidth = WIDTH;
    const capture = async (state: string) => {
      await expect(surface).toBeVisible();
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
      });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      );
      const image = `bots-conversation-${state}-${shotWidth}-${appearance}.png`;
      evidence.push({ image, overflow });
      writeEvidence();
      expect.soft(overflow, `${state}: no horizontal overflow`).toBe(false);
      await page.screenshot({ path: join(OUT, image), animations: 'disabled' });
    };
    const create = async (label: string, instructions: string) => {
      await surface
        .getByRole('button', { name: 'New bot', exact: true })
        .click();
      await editor.getByRole('textbox', { name: /^Name/ }).fill(label);
      await editor
        .getByRole('textbox', { name: /^Instructions/ })
        .fill(instructions);
      await saveBar
        .getByRole('button', { name: 'Create bot', exact: true })
        .click();
      await expect(saveBar.locator('span[start][role="status"]')).toContainText(
        'Saved as revision',
      );
    };
    const primaryRecord = async () => {
      const listed = BotsListResultSchema.parse(
        await botsRpc(rpcBridge, 'bots:list', { workspaceRoot: botsWorkspace }),
      );
      const summary = listed.summaries.find((bot) => bot.name === PRIMARY);
      if (!summary) throw new Error('Created bot missing from real roster');
      return BotsGetResultSchema.parse(
        await botsRpc(rpcBridge, 'bots:get', { id: summary.id }),
      ).record;
    };
    let target: SceneTarget | null = null;
    const scene = async (kind: SceneKind) => {
      if (!target) throw new Error('Scene target is not resolved yet');
      await conversationMocks.set(conversationScene(kind, target));
    };
    // The panel polls bots:status only while working; reopening re-runs
    // bots:start / status / runs for every state deterministically.
    const reopen = async () => {
      await panel.getByTestId('bot-edit-btn').click();
      await expect(panel).toBeHidden();
      await surface.getByTestId('editor-talk-to-bot').click();
      await expect(panel).toBeVisible();
    };

    try {
      // Force fixture setup before switching theme or navigating via the shell.
      await ui.getObservedCalls('workspace:getInfo');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: WIDTH,
        height: 1100,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await expect
        .poll(() => page.evaluate(() => window.innerWidth))
        .toBe(WIDTH);
      await applyTheme(page, appearance);
      await page.getByRole('tab', { name: 'Bots', exact: true }).click();
      await expect(
        surface.getByText('No bots yet', { exact: true }),
      ).toBeVisible();
      await create(
        PRIMARY,
        'Write clear release notes from completed work. Ask before publishing.',
      );
      await create(
        SECONDARY,
        'Review dependency changes and explain compatibility risks.',
      );
      const record = await primaryRecord();
      target = {
        botId: record.id,
        botName: record.name,
        workspaceRoot: botsWorkspace,
        revision: record.revision,
      };
      await scene('empty');

      await row(PRIMARY).click();
      await expect(rowTalk(PRIMARY)).toBeVisible();
      await expect(surface.getByTestId('editor-talk-to-bot')).toBeVisible();
      await capture('bots-page-with-talk-button');

      await rowTalk(PRIMARY).click();
      await expect(panel).toBeVisible();
      await expect(
        panel.getByText('No runs yet', { exact: true }),
      ).toBeVisible();
      await capture('panel-empty');

      await scene('working');
      await reopen();
      await expect(panel.getByTestId('bot-active-run')).toBeVisible();
      await expect(panel.getByTestId('bot-phase-chip')).toContainText(
        'Working',
      );
      await capture('panel-working');

      await scene('queued');
      await reopen();
      await expect(panel.getByTestId('bot-queued-item')).toHaveCount(1);
      await capture('panel-queued');

      // An active conversation now survives Talk -> Edit -> Talk, so go
      // through an idle one first: the refusal needs a fresh bots:start.
      await scene('empty');
      await reopen();
      await expect(panel.getByTestId('bot-queued-item')).toHaveCount(0, {
        timeout: 15_000,
      });
      await scene('refusal');
      await reopen();
      await expect(panel.getByTestId('bot-conversation-error')).toContainText(
        'second main provider or on a lane runtime',
      );
      await capture('panel-error-refusal');

      await scene('rollover');
      await reopen();
      await expect(panel.getByTestId('bot-rollover-prompt')).toContainText(
        'Context limit reached',
      );
      await expect(panel.getByTestId('bot-rollover-btn')).toBeEnabled();
      await capture('panel-rollover-banner');

      // A run that is still active when the bot is disabled keeps Stop
      // available; send, steer and rollover stay blocked by the reason.
      await scene('working');
      await reopen();
      await expect(panel.getByTestId('bot-active-run')).toBeVisible();
      await panel.getByTestId('bot-edit-btn').click();
      const enabledSwitch = editor.getByRole('switch', {
        name: 'Enabled',
        exact: true,
      });
      await enabledSwitch.uncheck();
      await expect(enabledSwitch).not.toBeChecked();
      await expect(surface.getByTestId('editor-talk-to-bot')).toBeVisible();
      await surface.getByTestId('editor-talk-to-bot').click();
      await expect(
        panel.getByTestId('bot-conversation-disabled'),
      ).toContainText('This bot is disabled');
      await expect(panel.getByTestId('bot-active-run')).toBeVisible();
      await expect(panel.getByTestId('bot-stop-btn')).toBeEnabled();
      await expect(panel.getByTestId('bot-send-btn')).toBeDisabled();
      await capture('panel-disabled-active-stop');

      // Narrow layout (below 960 px): the roster and the detail view are
      // separate. A disabled bot with active work keeps Talk and Stop after
      // Back and selecting the same row.
      shotWidth = NARROW_WIDTH;
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: NARROW_WIDTH,
        height: 1100,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await expect
        .poll(() => page.evaluate(() => window.innerWidth))
        .toBe(NARROW_WIDTH);
      await surface
        .getByRole('button', { name: 'Back to bots', exact: true })
        .click();
      await row(PRIMARY).click();
      await expect(surface.getByTestId('editor-talk-to-bot')).toBeVisible();
      await capture('narrow-back-same-row-talk');
      await surface.getByTestId('editor-talk-to-bot').click();
      await expect(panel.getByTestId('bot-active-run')).toBeVisible();
      await expect(panel.getByTestId('bot-stop-btn')).toBeEnabled();
      await capture('narrow-back-same-row-stop');
      shotWidth = WIDTH;
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: WIDTH,
        height: 1100,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await expect
        .poll(() => page.evaluate(() => window.innerWidth))
        .toBe(WIDTH);
      await panel.getByTestId('bot-edit-btn').click();
      await enabledSwitch.check();
      await expect(enabledSwitch).toBeChecked();
      await surface.getByTestId('editor-talk-to-bot').click();
      await expect(panel).toBeVisible();

      // Disable for real while the roster row is still the stale enabled
      // summary, then talk to it: the panel loads the disabled record.
      await scene('empty');
      await panel.getByTestId('bot-edit-btn').click();
      await row(SECONDARY).click();
      await expect(editor.getByRole('textbox', { name: /^Name/ })).toHaveValue(
        SECONDARY,
      );
      const current = await primaryRecord();
      BotsWriteResultSchema.parse(
        await botsRpc(rpcBridge, 'bots:set-enabled', {
          id: current.id,
          expectedRevision: current.revision,
          enabled: false,
        }),
      );
      await rowTalk(PRIMARY).click();
      await expect(
        panel.getByTestId('bot-conversation-disabled'),
      ).toContainText('This bot is disabled');
      await capture('panel-disabled');
    } finally {
      writeEvidence();
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await cdp.detach();
    }
  });
}
