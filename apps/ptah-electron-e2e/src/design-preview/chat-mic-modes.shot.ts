/**
 * Microphone modes in the chat live voice stage, opt-in Electron design preview
 * (TASK_2026_2717_2156). It never calls a model and never opens a real
 * microphone: `getUserMedia` is replaced by a silent stream that counts its
 * calls, and the speech provider config is mocked. The profile is the temporary
 * HOME of the `electronApp` fixture, so the real `~/.ptah` is never read.
 *
 * It checks the three mode buttons (present, in order, reachable with Tab),
 * that choosing hands-free presses it, and that the choice survives a reload
 * without the microphone opening. Captures go to `.ptah/tmp/shots` (git-ignored)
 * in both themes at the container widths 320 and 390.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Locator } from '@playwright/test';
import {
  freezeMotion,
  sizeForCapture,
} from '../docs-screenshots/_harness/shooter';
import { setTheme } from '../support/axe';
import { expect, test } from '../support/fixtures';

const output =
  process.env['CC_SHOT_OUT'] ??
  resolve(__dirname, '../../../../.ptah/tmp/shots');

const WIDTHS = [320, 390] as const;
const MODES = ['tap', 'ptt', 'hands-free'] as const;

interface MicProbe {
  __e2eMicOpens?: number;
}

interface VoiceStore {
  setMicState(state: string): void;
  micState(): string;
}

interface Stage {
  store(): VoiceStore;
}

test('Chat voice stage microphone modes', async ({
  electronApp,
  ui,
  mainWindow: page,
}) => {
  mkdirSync(output, { recursive: true });

  // Count every microphone request, from the first script of each page load, so
  // that "the reload did not open the microphone" is a real measurement.
  await page.addInitScript(() => {
    const probe = window as unknown as MicProbe;
    probe.__e2eMicOpens = 0;
    const devices = navigator.mediaDevices;
    if (!devices) return;
    devices.getUserMedia = async () => {
      probe.__e2eMicOpens = (probe.__e2eMicOpens ?? 0) + 1;
      return new AudioContext().createMediaStreamDestination().stream;
    };
  });

  await ui.mockRpc({
    'workspace:getInfo': {
      folders: ['C:\\demo-workspace'],
      root: 'C:\\demo-workspace',
      activeFolder: 'C:\\demo-workspace',
      name: 'demo-workspace',
    },
    'session:list': { sessions: [], hasMore: false },
    'voice:getProviderConfig': {
      ok: true,
      config: {
        sttProvider: 'elevenlabs',
        ttsProvider: 'local',
        local: { sttDownloaded: true, ttsDownloaded: true },
        elevenlabs: { apiKeyConfigured: true },
      },
    },
  });
  await ui.prepare();
  await sizeForCapture(electronApp, page);
  await ui.goto('chat');
  await page.emulateMedia({ reducedMotion: 'reduce' });

  const composer = page.getByTestId('chat-composer').first();
  await expect(composer).toBeVisible();

  const micOpens = (): Promise<number | undefined> =>
    page.evaluate(() => (window as unknown as MicProbe).__e2eMicOpens);

  async function capture(name: string, target: Locator): Promise<void> {
    await page.mouse.move(1, 1);
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
      });
      await freezeMotion(page);
      await target.screenshot({
        path: join(output, `chat-mic-modes-${name}-${theme}.png`),
        scale: 'css',
      });
    }
  }

  /** Narrow the composer container and capture it, nothing may overflow. */
  async function captureWidths(name: string): Promise<void> {
    for (const width of WIDTHS) {
      await composer.evaluate((host, px) => {
        host.style.width = `${px}px`;
      }, width);
      await capture(`${name}-${width}`, composer);
      const overflow = await composer.evaluate(
        (host) => host.scrollWidth - host.clientWidth,
      );
      expect(overflow, `no overflow at ${width}px`).toBeLessThanOrEqual(0);
    }
    await composer.evaluate((host) => {
      host.style.width = '';
    });
  }

  /** The speech consent only shows on the first microphone of a profile. */
  async function turnLiveVoiceOn(): Promise<void> {
    await composer.getByTestId('chat-live-voice-toggle').click();
    const consent = page.getByRole('dialog', {
      name: 'Send your voice to the cloud?',
    });
    const asked = await consent
      .waitFor({ state: 'visible', timeout: 5_000 })
      .then(() => true)
      .catch(() => false);
    if (asked) {
      await consent.getByRole('button', { name: 'Continue' }).click();
    }
    await expect(composer.getByTestId('chat-voice-stage')).toBeVisible();
  }

  function modeGroup(): Locator {
    return composer
      .getByTestId('chat-voice-stage')
      .getByRole('group', { name: 'Microphone mode' });
  }

  function modeButton(mode: (typeof MODES)[number]): Locator {
    return modeGroup().locator(`button[data-mic-mode-option="${mode}"]`);
  }

  // 1. Turn live voice on and look at the group.
  await expect(composer.getByTestId('chat-voice-stage')).toHaveCount(0);
  await turnLiveVoiceOn();
  await expect(modeGroup()).toBeVisible();
  await expect(modeGroup().locator('button[data-mic-mode-option]')).toHaveCount(
    3,
  );
  const order = await modeGroup()
    .locator('button[data-mic-mode-option]')
    .evaluateAll((buttons) =>
      buttons.map((b) => b.getAttribute('data-mic-mode-option')),
    );
  expect(order).toEqual([...MODES]);

  // A new profile starts in tap.
  await expect(modeButton('tap')).toHaveAttribute('aria-pressed', 'true');
  await expect(modeButton('hands-free')).toHaveAttribute(
    'aria-pressed',
    'false',
  );

  // 2. Keyboard: the three buttons follow each other in the Tab order.
  await modeButton('tap').focus();
  await expect(modeButton('tap')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(modeButton('ptt')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(modeButton('hands-free')).toBeFocused();

  // 3. A running capture locks the group, so rest the microphone first, the
  //    way chat-live-voice.shot.ts drives the state store.
  await composer.locator('ptah-chat-voice-stage').evaluate((host) => {
    const { ng } = window as unknown as {
      ng?: { getComponent(element: Element): Stage };
    };
    if (!ng)
      throw new Error('Use copy-renderer-dev for Angular component access');
    ng.getComponent(host).store().setMicState('idle');
  });
  await expect(modeButton('hands-free')).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );
  // 3b. Push to talk: a bare Space typed in the text field stays a space, it
  //     neither starts the microphone nor enters a held state.
  await modeButton('ptt').press('Enter');
  await expect(modeButton('ptt')).toHaveAttribute('aria-pressed', 'true');
  const opensBefore = await micOpens();
  expect(opensBefore, 'the init script defines the counter').toBeDefined();
  const textarea = composer.locator('textarea').first();
  await textarea.click();
  await page.keyboard.type('two words');
  await expect(textarea).toHaveValue('two words');
  expect(await micOpens(), 'typing Space did not open the microphone').toBe(
    opensBefore,
  );
  const micStateAfterTyping = await composer
    .locator('ptah-chat-voice-stage')
    .evaluate((host) => {
      const { ng } = window as unknown as {
        ng?: { getComponent(element: Element): Stage };
      };
      if (!ng)
        throw new Error('Use copy-renderer-dev for Angular component access');
      return ng.getComponent(host).store().micState();
    });
  expect(micStateAfterTyping, 'no listening or held state').toBe('idle');
  await textarea.fill('');

  await modeButton('hands-free').press('Enter');
  await expect(modeButton('hands-free')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(modeButton('tap')).toHaveAttribute('aria-pressed', 'false');
  await expect(modeButton('ptt')).toHaveAttribute('aria-pressed', 'false');
  await captureWidths('hands-free');

  // 4. Reload: the choice stays, and nothing opens the microphone.
  await page.evaluate(() => location.reload());
  await page.locator('ptah-electron-shell').waitFor({ state: 'visible' });
  await ui.goto('chat');
  await expect(composer).toBeVisible();
  await page.waitForTimeout(1_500);
  expect(
    await micOpens(),
    'the init script counts the microphone requests of this page load',
  ).toBe(0);
  await expect(composer.getByTestId('chat-voice-stage')).toHaveCount(0);

  await turnLiveVoiceOn();
  await expect(modeButton('hands-free')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(modeButton('tap')).toHaveAttribute('aria-pressed', 'false');
  await captureWidths('after-reload');

  // 5. Hands-free while listening: the Cancel button joins the controls row.
  await composer.locator('ptah-chat-voice-stage').evaluate((host) => {
    const { ng } = window as unknown as {
      ng?: { getComponent(element: Element): Stage };
    };
    if (!ng)
      throw new Error('Use copy-renderer-dev for Angular component access');
    ng.getComponent(host).store().setMicState('hands-free-listening');
  });
  await expect(composer.getByTestId('chat-voice-cancel-draft')).toBeVisible();
  await captureWidths('hands-free-listening');
});
