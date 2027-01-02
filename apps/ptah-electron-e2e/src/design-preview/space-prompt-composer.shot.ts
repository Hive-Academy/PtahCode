/**
 * Opt-in Electron visual capture for Spaces ui/message and submit-prompt (TASK_2027_078_df44, P6).
 *
 *   npx nx build-dev ptah-electron && npx nx copy-renderer-dev ptah-electron
 *   node scripts/verify.mjs --exec --task p6-shots -- npx playwright test --config apps/ptah-electron-e2e/design-preview.config.ts space-prompt-composer.shot
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  expect,
  test,
  type ElectronApplication,
  type Frame,
  type Page,
} from '@playwright/test';
import { attachAppLogsOnFailure } from '../support/attach-app-logs';
import { launchPtah } from '../support/electron-launcher';
import { RpcBridge } from '../support/rpc-bridge';
import {
  startSpaceSampleApp,
  type SpaceSampleApp,
} from '../support/spaces-sample-app/start';
import { applyTheme } from './bots.fixtures';

const REAL_BOOT_TIMEOUT_MS = 120_000;
const RPC_READY_PROBE_METHOD = 'e2e:rpc-ready-probe';
const RPC_QUIET_ROUND_TRIP_MS = 1_000;
const RPC_QUIET_STREAK = 2;
const RPC_PROBE_INTERVAL_MS = 250;
const PROMPT_TEXT = 'Why did this record change yesterday?';
const OUT_DIR = process.env['PTAH_SHOT_DIR'] ?? '.ptah/tmp/p6-shots';

async function waitForQuietEventLoop(bridge: RpcBridge): Promise<number[]> {
  const deadline = Date.now() + REAL_BOOT_TIMEOUT_MS;
  const samples: number[] = [];
  let streak = 0;

  for (;;) {
    const started = Date.now();
    const response = (await bridge.sendRpc(
      'rpc',
      {
        type: 'rpc:call',
        payload: { method: RPC_READY_PROBE_METHOD, params: {} },
      },
      Math.max(1_000, deadline - started),
    )) as { success?: boolean; error?: string } | undefined;
    const elapsed = Date.now() - started;
    samples.push(elapsed);

    const error = response?.error ?? '';
    if (response?.success !== false || !error.startsWith('Method not found')) {
      throw new Error(
        `[space-prompt-composer.shot] RPC readiness probe got an unexpected reply: ${JSON.stringify(response)}`,
      );
    }

    streak = elapsed <= RPC_QUIET_ROUND_TRIP_MS ? streak + 1 : 0;
    if (streak >= RPC_QUIET_STREAK) return samples;
    if (Date.now() >= deadline) return samples;
    await new Promise((resolve) => setTimeout(resolve, RPC_PROBE_INTERVAL_MS));
  }
}

function rmDirWindowsSafe(dir: string | undefined): void {
  if (!dir || !fs.existsSync(dir)) return;
  fs.rmSync(dir, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}

test.describe('Spaces P6 prompt composer visual capture', () => {
  let sampleApp: SpaceSampleApp;
  let electronApp: ElectronApplication;
  let page: Page;
  let rpcBridge: RpcBridge;
  let ptahHome: string;
  let userDataDir: string;
  let dbDir: string;
  let dbPath: string;
  let workspaceDir: string;

  test.beforeEach(async () => {
    test.setTimeout(180_000);
    sampleApp = await startSpaceSampleApp();
    ptahHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-space-p6-home-'));
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-space-p6-udd-'));
    dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-space-p6-db-'));
    dbPath = path.join(dbDir, 'ptah-space-p6.sqlite');
    workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-space-p6-ws-'));

    electronApp = await launchPtah({
      userDataDir,
      args: [workspaceDir],
      timeout: REAL_BOOT_TIMEOUT_MS,
      env: {
        HOME: ptahHome,
        USERPROFILE: ptahHome,
        PTAH_DB_PATH: dbPath,
        // Headless Linux has no OS keyring; this gives the run an in-memory one.
        PTAH_E2E_SPACE_TOOL_BRIDGE: '1',
      },
    });

    page = await electronApp.firstWindow({ timeout: REAL_BOOT_TIMEOUT_MS });
    await page.waitForLoadState('domcontentloaded');
    await page
      .locator('ptah-electron-shell')
      .waitFor({ state: 'visible', timeout: 60_000 });
    rpcBridge = new RpcBridge(electronApp);
    await waitForQuietEventLoop(rpcBridge);
  });

  // eslint-disable-next-line no-empty-pattern
  test.afterEach(async ({}, testInfo) => {
    try {
      if (electronApp) {
        await attachAppLogsOnFailure(electronApp, testInfo);
        await electronApp.close().catch(() => undefined);
      }
    } finally {
      await sampleApp?.stop();
      rmDirWindowsSafe(userDataDir);
      rmDirWindowsSafe(dbDir);
      rmDirWindowsSafe(workspaceDir);
      rmDirWindowsSafe(ptahHome);
    }
  });

  test('fills Space composer from app prompt without sending and captures both themes', async () => {
    test.setTimeout(180_000);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });

    // Connect the sample app from the Apps tab.
    const appsTab = page.locator(
      '[role="tablist"].electron-tabs button[role="tab"][title="Apps"]',
    );
    await expect(appsTab).toBeVisible({ timeout: 20_000 });
    await appsTab.click();

    const manageBtn = page.getByTestId('apps-manage-connections');
    await expect(manageBtn).toBeVisible({ timeout: 10_000 });
    await manageBtn.click();

    const dialog = page.getByTestId('space-connections-dialog');
    await expect(dialog).toBeVisible();

    await dialog.getByTestId('space-connect-name').fill('Sample dashboard');
    await dialog.getByTestId('space-connect-url').fill(sampleApp.mcpUrl);
    await dialog.getByTestId('space-connect-key').fill(sampleApp.appKey);
    await dialog.getByTestId('space-connect-submit').click();

    await expect(dialog.getByTestId('space-connection-row')).toHaveCount(1, {
      timeout: 20_000,
    });
    await dialog.getByTestId('space-connections-close').click();
    await expect(dialog).toBeHidden();

    // Open the Space with the chat dock CLOSED.
    const spaceTab = page.getByTestId('space-nav-tab').first();
    await expect(spaceTab).toBeVisible({ timeout: 20_000 });
    await spaceTab.click();

    const openChatBtn = page.locator('button[aria-controls="space-chat-dock"]');
    await expect(openChatBtn).toBeVisible({ timeout: 20_000 });
    await expect(openChatBtn).toHaveAttribute('aria-expanded', 'false');
    const dock = page.locator('#space-chat-dock');
    await expect(dock).toBeHidden();

    await expect
      .poll(() =>
        page.frames().some((frame) => frame.url().startsWith('ptah-space://')),
      )
      .toBe(true);
    const appFrame = page
      .frames()
      .find((frame) => frame.url().startsWith('ptah-space://')) as Frame;

    await expect(
      appFrame.locator('section[data-page="/overview"] h1'),
    ).toBeVisible({ timeout: 15_000 });

    const menuRail = page.locator('nav[aria-label="Space menu"]');
    await menuRail.getByRole('button', { name: /Records/ }).click();
    await expect(
      appFrame.locator('section[data-page="/records"] h1'),
    ).toBeVisible({ timeout: 15_000 });
    await expect(appFrame.locator('#records li')).toHaveCount(3);

    // Click "Ask about this" inside the app frame and verify dock, composer, chip, status, and transcript.
    const askButton = appFrame.getByRole('button', { name: 'Ask about this' });
    await expect(askButton).toBeVisible();
    await askButton.click();

    const promptStatus = appFrame.locator('#prompt-status');
    await expect(promptStatus).toHaveText('delivered');

    await expect(dock).toBeVisible();
    await expect(openChatBtn).toHaveAttribute('aria-expanded', 'true');

    const composer = dock.getByLabel('Message the Space agent');
    await expect(composer).toHaveValue(PROMPT_TEXT);
    await expect(composer).not.toBeFocused();

    const appChip = dock.locator('details').filter({ hasText: 'from the app' });
    await expect(appChip).toBeVisible();
    await expect(appChip.locator('summary')).toContainText(
      '1 item from the app',
    );
    await appChip.locator('summary').click();
    await expect(appChip).toContainText('Amal');

    await expect(
      dock.locator('ptah-space-chat-dock [role="status"]'),
    ).toHaveText(
      'The app added text to your message. Review it, then press Send.',
    );

    const transcript = dock.getByRole('log', {
      name: 'Space chat transcript',
    });
    await expect(transcript).toBeVisible();
    await expect(transcript.locator('> *')).toHaveCount(0);

    // Click the button a second time: composer appends the prompt after a blank line.
    await askButton.click();
    await expect(promptStatus).toHaveText('delivered');
    await expect(composer).toHaveValue(`${PROMPT_TEXT}\n\n${PROMPT_TEXT}`);

    // Remove the app items chip and verify it disappears.
    const removeChipBtn = dock.getByRole('button', {
      name: 'Remove items and location from the app',
    });
    await expect(removeChipBtn).toBeVisible();
    await removeChipBtn.click();
    await expect(removeChipBtn).toBeHidden();
    await expect(appChip).toHaveCount(0);

    // Click again before capturing so the composer is filled with the chip.
    await askButton.click();
    await expect(promptStatus).toHaveText('delivered');
    await expect(removeChipBtn).toBeVisible();
    await appChip.locator('summary').click();
    await expect(appChip).toContainText('Amal');

    fs.mkdirSync(OUT_DIR, { recursive: true });
    for (const theme of ['dark', 'light'] as const) {
      await applyTheme(
        page,
        theme === 'dark' ? 'ptah-glass' : 'ptah-glass-light',
      );
      await expect(appFrame.locator('html')).toHaveAttribute(
        'data-theme',
        theme,
      );
      await page.mouse.move(2, 2);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      });
      await page.screenshot({
        path: path.join(OUT_DIR, `space-prompt-composer-${theme}.png`),
        animations: 'disabled',
      });
    }
  });
});
