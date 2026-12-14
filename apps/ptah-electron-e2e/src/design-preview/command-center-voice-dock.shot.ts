/**
 * Command Center dock, opt-in Electron design preview.
 * TASK_2026_2471: the new "End voice" icon button (data-testid="dock-end-voice")
 * in the dock-corner-end group only renders while `voiceActive()` is true. This
 * shot captures the dock idle (voiceActive=false, the pre-existing look) and
 * revealed (voiceActive=true, the new control) states, in both themes.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  freezeMotion,
  sizeForCapture,
} from '../docs-screenshots/_harness/shooter';
import { setTheme } from '../support/axe';
import { expect, test } from '../support/fixtures';

const output =
  process.env['CC_SHOT_OUT'] ??
  resolve(
    __dirname,
    '../../../../.ptah/specs/TASK_2026_2471_bf3a/screenshots',
  );

interface CommandPage {
  page: {
    store: { setVoiceActive(active: boolean): void };
  };
}

test('Command Center dock, voice active toggle', async ({
  electronApp,
  ui,
  mainWindow: page,
}) => {
  mkdirSync(output, { recursive: true });
  await ui.mockRpc({
    'workspace:getInfo': {
      folders: ['C:\\demo-workspace'],
      root: 'C:\\demo-workspace',
      activeFolder: 'C:\\demo-workspace',
      name: 'demo-workspace',
    },
    'session:list': { sessions: [], hasMore: false },
  });
  await ui.prepare();
  await sizeForCapture(electronApp, page);
  await ui.goto('canvas');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await ui.pushEvent({
    type: 'switchView',
    payload: { view: 'command-center' },
  });
  const center = page.locator('ptah-command-center-page');
  await center
    .locator('ptah-command-center-start')
    .getByRole('button', { name: /New session/i })
    .click();
  await page.mouse.move(1, 1);
  await expect(center.locator('ptah-command-scene canvas')).toBeVisible();

  const dock = center.locator('ptah-command-dock');
  await expect(dock).toBeVisible();

  async function setVoiceActive(active: boolean): Promise<void> {
    await center.evaluate((host, value) => {
      const { ng } = window as unknown as {
        ng?: { getComponent(element: Element): CommandPage };
      };
      if (!ng)
        throw new Error('Use copy-renderer-dev for Angular component access');
      ng.getComponent(host).page.store.setVoiceActive(value);
    }, active);
  }

  async function capture(name: string): Promise<void> {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      );
    });
    await freezeMotion(page);
    await dock.screenshot({
      path: join(output, name + '.png'),
      scale: 'css',
    });
  }

  // "before" = idle dock, voiceActive=false (pre-existing look, no end-voice control).
  await setVoiceActive(false);
  await expect(dock.locator('[data-testid="dock-end-voice"]')).toHaveCount(0);
  await setTheme(page, 'dark');
  await capture('before-dark');
  await setTheme(page, 'light');
  await capture('before-light');

  // "after" = voiceActive=true, the new "End voice" control is revealed.
  await setVoiceActive(true);
  const endVoice = dock.getByRole('button', { name: 'End voice' });
  await expect(endVoice).toBeVisible();
  await setTheme(page, 'dark');
  await expect(endVoice).toBeVisible();
  await capture('after-dark');
  await setTheme(page, 'light');
  await expect(endVoice).toBeVisible();
  await capture('after-light');
});
