/**
 * Command Center Stop control, opt-in Electron design preview.
 * TASK_2026_2553_03d0: `stopAvailable()` goes true the instant a reply is
 * queued or synthesizing, before any audio is audible, and a Stop confirmed
 * while nothing streams on the backend skips `chat:abort` instead of
 * reporting a false failure. This shot captures the Stop control visible
 * pre-audio, and the page right after a confirmed local-only Stop, in both
 * themes -- checking in particular that no error toast appears and that
 * `chat:abort` was never called.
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
  resolve(__dirname, '../../../../.ptah/specs/TASK_2026_2553_03d0/visual');

interface CommandPage {
  page: {
    store: { setVoiceSpeechQueued(queued: boolean): void };
  };
}

test('Command Center Stop control, local-only stop during queued speech', async ({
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

  async function setSpeechQueued(queued: boolean): Promise<void> {
    await center.evaluate((host, value) => {
      const { ng } = window as unknown as {
        ng?: { getComponent(element: Element): CommandPage };
      };
      if (!ng)
        throw new Error('Use copy-renderer-dev for Angular component access');
      ng.getComponent(host).page.store.setVoiceSpeechQueued(value);
    }, queued);
  }

  async function capture(name: string): Promise<void> {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      );
    });
    await freezeMotion(page);
    await center.screenshot({
      path: join(output, name + '.png'),
      scale: 'css',
    });
  }

  const stopButton = center.getByTestId('work-stop');
  const confirmButton = center.getByTestId('work-stop-confirm');
  const toast = center.locator('.page-toast');

  for (const theme of ['light', 'dark'] as const) {
    // Simulate a reply queued/synthesizing with nothing streaming on the
    // backend -- the pre-audible window gap (c) covered.
    await setSpeechQueued(true);
    await setTheme(page, theme);
    await expect(stopButton).toBeVisible();
    await expect(stopButton).toBeEnabled();
    await expect(toast).toHaveCount(0);
    await capture(`stop-visible-${theme}`);

    // TASK_2026_2553_03d0 defect 1: the composer must still read as an
    // ordinary send here -- stopAvailable is wide, but turnAbortable (what
    // the composer's followUp reads) stays narrow, since no backend turn
    // runs.
    await center.getByTestId('dock-type').click();
    const draftInput = center.locator('textarea');
    await draftInput.fill('Check the build again');
    const sendButton = center.getByTestId('draft-send');
    await expect(sendButton).toHaveText('Send');
    await expect(center.getByTestId('draft-hint')).toHaveCount(0);
    await capture(`composer-normal-${theme}`);
    await draftInput.fill('');
    await center.getByTestId('dock-type').click();

    await stopButton.click();
    await expect(confirmButton).toBeVisible();
    await confirmButton.click();

    // Nothing streamed on the backend, so chat:abort must never fire, and
    // stopWork's local-only path must not surface a failure toast. Once
    // silenceSpeech() clears the (simulated) pending speech, stopAvailable
    // goes false again and the whole Work group unmounts.
    await expect(stopButton).toHaveCount(0);
    const abortCalls = await ui.getObservedCalls('chat:abort');
    expect(abortCalls.length).toBe(0);
    await expect(toast).toHaveCount(0);
    await capture(`stop-after-click-${theme}`);
  }
});
