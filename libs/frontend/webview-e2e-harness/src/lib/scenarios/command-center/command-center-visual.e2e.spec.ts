/**
 * Visual capture for TASK_2026_2461: the Command Center dock's new attach
 * menu button with two attachment chips, the "Close session" control's
 * inline confirmation while a turn is running, and the start page shown
 * after confirming the close — through the REAL ptah-extension-webview
 * bundle, Electron host, `anubis` and `anubis-light`, at 1280x800.
 *
 * Run (repo root, after building the webview app):
 *   node scripts/verify.mjs --exec --task cc-visual-webview-build -- \
 *     npx nx build ptah-extension-webview
 *   SHOT_DIR=<abs dir> node scripts/verify.mjs --exec --task cc-visual-e2e -- \
 *     npx nx run @ptah-extension/webview-e2e-harness:e2e --skip-nx-cache -- command-center-visual
 *
 * Booting directly on `initialView: 'command-center'` races Electron's own
 * startup (see `marketplace-visual.e2e.spec.ts`'s `boot()` doc comment for
 * the same hazard); this boots to `chat` and switches with `switchView`.
 *
 * The attach menu's file picker is the real `ComposerAttachmentsService.
 * pickFiles()` flow, fixtured only at its one RPC boundary (`file:pick`),
 * so the two chips come from the component's own real logic, not faked
 * internal state. The "running" state for the close-confirmation capture
 * comes from actually submitting a draft: the tab goes `streaming`
 * optimistically on the client before the (unfixtured, so unanswered) send
 * RPC would resolve, which is exactly the real "turn in flight" state.
 */
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../../test-fixtures';
import { installPostMessageBridge } from '../../postmessage-bridge';
import { installCspStub } from '../../csp-stub';
import { installHost, installRpcAutoResponder } from '../marketplace/marketplace.fixtures';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOT_DIR =
  process.env['SHOT_DIR'] ??
  resolve(HERE, '../../../../../../../.ptah/specs/TASK_2026_2461_5bca/screenshots');

const THEMES = ['anubis', 'anubis-light'] as const;
const WIDE = { width: 1280, height: 800 } as const;

test.use({ useAppBuild: true });

test.beforeAll(() => {
  mkdirSync(SHOT_DIR, { recursive: true });
});

function shotPath(state: string, theme: string): string {
  return join(SHOT_DIR, `command-center-${state}-${theme}.png`);
}

async function capture(target: Locator, path: string): Promise<void> {
  await target.screenshot({ path, animations: 'disabled' });
}

const RECENT_SESSIONS_FIXTURE = {
  sessions: [
    {
      id: 'cc-recent-1',
      name: 'Plan the release',
      lastActivityAt: 1_700_000_000_000,
      organization: { origin: 'command-center' },
    },
  ],
  hasMore: false,
  organizationAvailable: true,
  total: 1,
};

const FILE_PICK_FIXTURE = {
  files: [
    { path: '/workspace/README.md', size: 2048 },
    { path: '/workspace/src/assets/logo.png', size: 51_200 },
  ],
};

/** Boots to `chat`, installs fixtures, then switches to Command Center. */
async function boot(page: Page, fixtureUrl: string, theme: string): Promise<void> {
  await page.setViewportSize(WIDE);
  await installCspStub(page);
  const bridge = await installPostMessageBridge(page);
  await installHost(page, 'electron', 'chat');
  await page.addInitScript((value: string) => {
    try {
      localStorage.setItem('ptah-theme-v2', value);
    } catch {
      // Storage can be unavailable on the initial about:blank document.
    }
  }, theme);
  await installRpcAutoResponder(page, {
    // `ElectronLayoutService.hasWorkspaceFolders()` gates boot past "Opening
    // <workspace>" on this (see `baseMarketplaceFixtures()`'s doc comment).
    'workspace:getInfo': {
      folders: ['C:\\ptah-e2e-ws-a'],
      activeFolder: 'C:\\ptah-e2e-ws-a',
    },
    'workspace:switch': { success: true },
    'session:list': () => RECENT_SESSIONS_FIXTURE,
    'file:pick': () => FILE_PICK_FIXTURE,
  });
  await page.goto(fixtureUrl);
  await expect(page.locator('ptah-electron-shell').first()).toBeVisible();
  await bridge.inject({ type: 'switchView', payload: { view: 'command-center' } });
  await expect(page.locator('ptah-command-center-page')).toBeVisible();
}

async function startNewCommandCenterSession(page: Page): Promise<void> {
  await expect(page.locator('ptah-command-center-start')).toBeVisible();
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page.locator('ptah-command-dock')).toBeVisible();
}

for (const theme of THEMES) {
  test(`Command Center visual captures (${theme})`, async ({ page, fixtureServer }) => {
    await boot(page, fixtureServer.url, theme);
    await startNewCommandCenterSession(page);
    const dock = page.locator('ptah-command-dock');

    // (a) the attach menu replacing the old new-session button, with two
    // real attachment chips picked through the fixtured `file:pick` RPC.
    await dock.getByTestId('chat-attach-btn').click();
    await page.getByTestId('composer-attach-files').click();
    const tray = dock.locator('ptah-attachment-tray');
    await expect(tray).toContainText('README.md');
    await expect(tray).toContainText('logo.png');
    await capture(dock, shotPath('dock-attachments', theme));

    // (b) submit a draft (the tab goes `streaming` client-side at once;
    // the send RPC is unfixtured, so it never resolves and the state holds),
    // then open Close session's inline confirmation while that turn "runs".
    await dock.getByTestId('dock-type').click();
    await dock.locator('[data-testid="draft-composer"] textarea').fill('Ship the release notes');
    await dock.getByTestId('draft-send').click();
    await dock.getByTestId('dock-close-session').click();
    // The confirmation panel is a CDK overlay, portaled outside the dock's own DOM subtree, so
    // this capture is the whole page: an element-scoped shot of `dock` would crop the panel out.
    await expect(page.getByText('Close this Command Center session?')).toBeVisible();
    await page.screenshot({ path: shotPath('close-confirm', theme), animations: 'disabled' });

    // (c) confirm the close: the voice loop stops, the session detaches,
    // and the start page shows again with the recorded recent session.
    await page.getByTestId('close-session-confirm').click();
    const start = page.locator('ptah-command-center-start');
    await expect(start).toBeVisible();
    await expect(start).toContainText('Plan the release');
    await capture(page.locator('ptah-command-center-page'), shotPath('start-after-close', theme));
  });
}
