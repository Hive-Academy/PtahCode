/**
 * Command Center Retry-speech toast, opt-in Electron design preview.
 * TASK_2026_2553_03d0 round 7 attack review touched the `retry-speech`
 * toast's clearing logic (on dispatch, on supersession, on exit), which
 * depends on a real failed-attempt record this harness does not drive end
 * to end (that is covered by `command-voice-loop.spec.ts`'s unit tests).
 * This shot is a pure rendering check: the toast and the Stop control can
 * both be live at once (a queued reply and an unrelated already-failed
 * one), and this captures that they render correctly, together, in both
 * themes.
 */
import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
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
    store: {
      setVoiceSpeechQueued(queued: boolean): void;
      setToast(
        toast: {
          message: string;
          tone: 'info' | 'success' | 'warning' | 'error';
          action?: 'retry-speech' | 'retry-decline' | 'undo';
        } | null,
      ): void;
    };
  };
}

test('Command Center retry-speech toast renders correctly alongside Stop', async ({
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

  async function setState(options: {
    speechQueued: boolean;
    toast: {
      message: string;
      tone: 'info' | 'success' | 'warning' | 'error';
      action?: 'retry-speech' | 'retry-decline' | 'undo';
    } | null;
  }): Promise<void> {
    await center.evaluate((host, value) => {
      const { ng } = window as unknown as {
        ng?: { getComponent(element: Element): CommandPage };
      };
      if (!ng)
        throw new Error('Use copy-renderer-dev for Angular component access');
      const { page: cmdPage } = ng.getComponent(host);
      cmdPage.store.setVoiceSpeechQueued(value.speechQueued);
      cmdPage.store.setToast(value.toast);
    }, options);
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
  const toast = center.locator('.page-toast');
  const retryButton = toast.getByRole('button', { name: 'Retry speech' });

  for (const theme of ['light', 'dark'] as const) {
    // A queued reply (Stop control live) and an unrelated already-failed
    // reply (Retry toast live) at the same time -- both controls can be on
    // screen together, and must not visually collide.
    await setState({
      speechQueued: true,
      toast: {
        message: 'Could not speak the reply.',
        tone: 'error',
        action: 'retry-speech',
      },
    });
    await setTheme(page, theme);
    await expect(stopButton).toBeVisible();
    await expect(toast).toBeVisible();
    await expect(retryButton).toBeVisible();
    await capture(`retry-speech-with-stop-${theme}`);

    await setState({ speechQueued: false, toast: null });
  }
});
