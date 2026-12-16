import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test as chatTest } from '../../support/fixtures';
import { test as gitTest } from '../../support/real-rpc-fixtures';
import type { UiDriver } from '../../support/ui-driver';

const BEFORE = process.env['PTAH_PREVIEW_BEFORE'] === '1';
const FOLDER_ERROR =
  "This session's folder is not available. Open its project folder and try again.";
const DRAFT = 'Please review the remaining changes.';
const OUT =
  process.env['PTAH_PREVIEW_OUT'] ??
  join(
    __dirname,
    '../../../../../dist/apps/ptah-electron-e2e/missing-worktree-preview-shots',
  );

type Mode = 'dark' | 'light';
const MODES: readonly Mode[] = ['dark', 'light'];

async function setTheme(page: Page, mode: Mode): Promise<void> {
  const theme = mode === 'dark' ? 'ptah-glass' : 'ptah-glass-light';
  const html = page.locator('html');
  if ((await html.getAttribute('data-theme')) !== theme) {
    // Same steps as `specs/theme/theme.spec.ts`: the picker is a popover that
    // stays open after a pick, and only the tiles of the active tab exist.
    const panel = page.locator('div.dropdown-content[role="dialog"]');
    const toggle = page.locator('[aria-label="Change theme"]');
    const isOpen = () => panel.evaluate((el) => el.matches(':popover-open'));
    if (!(await isOpen())) await toggle.click();
    await panel.waitFor({ state: 'visible' });
    const tile = panel.locator(`button[data-theme="${theme}"]`);
    for (const label of ['Glass', 'Light', 'Dark']) {
      const tab = panel.getByRole('tab', { name: label, exact: true });
      await tab.dispatchEvent('click');
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      if ((await tile.count()) === 1) {
        await tile.dispatchEvent('click');
        break;
      }
    }
    await expect(html).toHaveAttribute('data-theme', theme);
    await page.keyboard.press('Escape');
    if (await isOpen()) await toggle.click();
    await expect(panel).toBeHidden();
  }
  await page.waitForTimeout(600);
  await page.mouse.move(520, 520);
}

async function sizeMainWindow(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    win.setContentSize(1360, 860);
    win.setPosition(0, 0);
  });
}

async function shoot(page: Page, name: string, target?: Locator): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const options = {
    path: join(OUT, `${name}.jpg`),
    type: 'jpeg',
    quality: 85,
    animations: 'disabled',
  } as const;
  if (target) await target.screenshot(options);
  else await page.screenshot(options);
}

async function attempt(name: string, run: () => Promise<void>): Promise<boolean> {
  try {
    await run();
    console.log(`[preview] captured ${name}`);
    return true;
  } catch (error: unknown) {
    console.error(`[preview] failed ${name}`, error);
    return false;
  }
}

async function capture(
  page: Page,
  name: string,
  region: Locator,
  notice: Locator,
  verify: () => Promise<void>,
): Promise<void> {
  const failures: string[] = [];
  for (const mode of MODES) {
    const frame = `${name}-${mode}`;
    const ok = await attempt(frame, async () => {
      await setTheme(page, mode);
      await expect(region).toBeVisible();
      if (BEFORE) {
        console.log(
          `[preview] baseline ${frame}, notice visible: ${await notice.isVisible()}`,
        );
      } else {
        await verify();
      }
      await region.scrollIntoViewIfNeeded();
      await shoot(page, frame, region);
      await shoot(page, `${name}-full-${mode}`);
    });
    if (!ok) failures.push(frame);
  }
  expect(failures).toEqual([]);
}

gitTest('missing workspace in Session details', async ({
  electronApp,
  mainWindow: page,
  repo,
  rpcBridge,
  ui,
}) => {
  // Request the fixture for its backend readiness probe and Git warm-up.
  void rpcBridge;
  await sizeMainWindow(electronApp);
  await ui.goto('chat');
  const git = page.locator('ptah-inspector-git-section:visible');
  const expand = page.getByRole('button', { name: /^Expand session details/ });
  await expect(expand.or(git)).toBeVisible();
  if (await expand.isVisible()) await expand.click();
  await expect(git.getByText('Review changes')).toBeVisible();
  await page.getByRole('button', { name: 'Compact session details' }).click();
  await expect(expand).toBeVisible();

  const moved = `${repo.root}-offline`;
  renameSync(repo.root, moved);
  try {
    await expand.click();
    await expect(git).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    // Invalidate any cached stats. The renderer requests fresh data from the real host.
    await ui.pushEvent({
      type: 'git:status-update',
      payload: { workspaceRoot: repo.root },
    });
    const status = git.getByRole('status');
    await capture(page, 'missing-worktree', git, status, async () => {
      await expect(status).toHaveCount(1);
      await expect(status).toHaveText(
        'This worktree is no longer available. Ptah will check again.',
      );
      await expect(status).toBeVisible();
    });
  } finally {
    renameSync(moved, repo.root);
  }
});

// As in task-382, the first complete turn binds the fresh tile to a session.
async function bindSession(ui: UiDriver): Promise<void> {
  const sessionId = randomUUID();
  const messageId = randomUUID();
  const delta = 'The project is ready for review.';
  const events = [
    { eventType: 'message_start', role: 'assistant', source: 'complete' },
    { eventType: 'text_delta', delta, blockIndex: 0, source: 'complete' },
    { eventType: 'message_complete', source: 'complete' },
    {
      eventType: 'turn_state',
      messageId: `turn-state-${sessionId}`,
      phase: 'idle',
      revision: 1,
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason: 'completed',
    },
  ];
  for (const fields of events) {
    const event = {
      id: randomUUID(),
      timestamp: Date.now(),
      sessionId,
      messageId,
      ...fields,
    };
    await ui.pushEvent({ type: 'chat:chunk', payload: { sessionId, event } });
  }
  await expect(ui.page.getByTestId('chat-tool-output')).toContainText(delta);
  await expect(ui.page.getByTestId('chat-stop-btn')).toHaveCount(0);
}

chatTest('blocked follow-up with retained draft', async ({ electronApp, ui }) => {
  await sizeMainWindow(electronApp);
  await ui.mockRpc({
    'session:validate': { exists: true },
    'chat:continue': {
      success: false,
      errorCode: 'SESSION_FOLDER_UNAVAILABLE',
      error: FOLDER_ERROR,
    },
  });
  await ui.goto('chat');
  await bindSession(ui);
  const composer = ui.page.getByTestId('chat-composer');
  const input = composer.locator('textarea[role="combobox"]');
  const send = composer.getByTestId('chat-send-btn');
  const alert = composer.locator(
    '[data-testid="chat-folder-unavailable-notice"][role="alert"]',
  );
  await input.fill(DRAFT);
  await send.click();
  await ui.waitForObservedCall('chat:continue');
  await capture(ui.page, 'folder-unavailable-send', composer, alert, async () => {
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(FOLDER_ERROR);
    await expect(send).toBeDisabled();
    await expect(input).toHaveValue(DRAFT);
  });
});
