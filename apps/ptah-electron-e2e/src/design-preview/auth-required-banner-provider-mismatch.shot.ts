/**
 * F7 (TASK_2026_2480_cfbd), opt-in Electron design preview.
 *
 * "before" = the pre-fix wording every `AUTH_REQUIRED` banner showed, including a
 * provider mismatch: "Authentication required for <name>" with the raw-id recovery
 * text. The chat:start mock reproduces the exact old `rejectStoredProviderMismatch`
 * message, which the banner component still renders unchanged for this code.
 *
 * "after" = the fixed `PROVIDER_MISMATCH` code: a dedicated "Provider mismatch"
 * header, the display-name sentence, and the "Restore the session's provider" action.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { freezeMotion, sizeForCapture } from '../docs-screenshots/_harness/shooter';
import { setTheme } from '../support/axe';
import { expect, test } from '../support/fixtures';

const output =
  process.env['F7_SHOT_OUT'] ??
  resolve(__dirname, '../../../../.ptah/specs/TASK_2026_2480_cfbd/screenshots');

const TEXTAREA = 'ptah-chat-input textarea[role="combobox"]';
const SEND_BUTTON = '[data-testid="chat-send-btn"]';
const BANNER = 'ptah-canvas-focus-area ptah-auth-required-banner';

test('Auth-required banner — provider mismatch wording (F7)', async ({
  electronApp,
  ui,
  mainWindow: page,
}) => {
  mkdirSync(output, { recursive: true });
  await ui.mockRpc({
    'chat:start': {
      success: false,
      errorCode: 'AUTH_REQUIRED',
      error:
        "Cannot resume this session: its provider (claude-cli) differs from the workspace's " +
        "active provider (openai-codex). Restore the session's provider in Settings and retry.",
      providerId: 'claude-cli',
    },
  });
  await ui.prepare();
  await sizeForCapture(electronApp, page);
  await ui.goto('chat');
  await page.emulateMedia({ reducedMotion: 'reduce' });

  const banner = page.locator(BANNER).first();

  async function send(): Promise<void> {
    const textarea = page.locator(TEXTAREA).first();
    const sendButton = page.locator(SEND_BUTTON).first();
    await textarea.fill('hello');
    await sendButton.click();
    await expect(banner).toBeVisible();
  }

  async function capture(name: string): Promise<void> {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      );
    });
    await freezeMotion(page);
    await banner.screenshot({ path: join(output, name + '.png'), scale: 'css' });
  }

  // "before": old AUTH_REQUIRED wording for a provider mismatch.
  await send();
  await setTheme(page, 'dark');
  await capture('before-dark');
  await setTheme(page, 'light');
  await capture('before-light');

  // "after": re-mock chat:start with the fixed PROVIDER_MISMATCH shape and retry.
  await ui.mockRpc({
    'chat:start': {
      success: false,
      errorCode: 'PROVIDER_MISMATCH',
      error:
        'This session runs on Claude (subscription); this workspace now uses ' +
        'Codex (subscription).',
      providerId: 'claude-cli',
    },
  });
  await page.locator('[data-testid="auth-required-banner-dismiss"], ptah-auth-required-banner button[aria-label="Dismiss"]').first().click().catch(() => undefined);
  await send();
  await setTheme(page, 'dark');
  await capture('after-dark');
  await setTheme(page, 'light');
  await capture('after-light');
});
