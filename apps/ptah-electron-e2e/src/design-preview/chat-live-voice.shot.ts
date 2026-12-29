/**
 * Live voice in the chat composer, opt-in Electron design preview
 * (TASK_2026_2565_7d85). It drives the state store of the voice session, so no
 * microphone and no speech provider is needed. Each state is captured in both
 * themes, plus the narrow widths of design-spec 3.8.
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
  resolve(__dirname, '../../../../.ptah/tmp/voice-shots');

/** The parts of the voice state store that a capture sets. */
interface VoiceState {
  mic?: 'idle' | 'narrating' | 'sending' | 'error';
  output?: 'silent' | 'speaking' | 'paused' | 'muted';
  session?: 'idle' | 'running';
  caption?: string;
  denied?: boolean;
  failedClip?: boolean;
}

interface VoiceStore {
  setMicState(state: string): void;
  setVoiceOutputState(state: string): void;
  setSessionStatus(status: string): void;
  setCaption(role: string, text: string): void;
  clearCaption(): void;
  setDraft(draft: object): void;
  draft(): { segments: object[] };
  setVoiceError(error: { kind: string; message: string } | null): void;
  updateLevels(input: number, output: number): void;
}

interface Stage {
  store(): VoiceStore;
}

const STATES: Record<string, VoiceState> = {
  ready: {},
  listening: { mic: 'narrating' },
  transcribing: { mic: 'sending' },
  speaking: {
    output: 'speaking',
    caption: 'Three tests fail in the owner spec.',
  },
  working: { session: 'running' },
  muted: { output: 'muted' },
  blocked: { mic: 'error', denied: true },
};

test('Chat composer with live voice', async ({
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
  // A silent stream stands in for the device.
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () =>
      new AudioContext().createMediaStreamDestination().stream;
  });

  const composer = page.getByTestId('chat-composer').first();
  await expect(composer).toBeVisible();

  async function capture(name: string, target = composer): Promise<void> {
    await page.mouse.move(1, 1);
    for (const theme of ['dark', 'light'] as const) {
      await setTheme(page, theme);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
      });
      await freezeMotion(page);
      await target.screenshot({
        path: join(output, `chat-voice-${name}-${theme}.png`),
        scale: 'css',
      });
    }
  }

  await capture('off');

  // Speech goes to a cloud provider, so the first microphone needs a consent.
  await composer.getByTestId('chat-live-voice-toggle').click();
  const consent = page.getByRole('dialog', {
    name: 'Send your voice to the cloud?',
  });
  await expect(consent).toBeVisible();
  await capture('consent', consent.locator('.modal-box'));
  await consent.getByRole('button', { name: 'Continue' }).click();
  const stage = composer.locator('ptah-chat-voice-stage');
  await expect(stage).toBeVisible();
  await expect(composer.getByTestId('chat-voice-status')).toContainText(
    'Listening',
  );

  async function show(state: VoiceState): Promise<void> {
    await stage.evaluate((host, next) => {
      const { ng } = window as unknown as {
        ng?: { getComponent(element: Element): Stage };
      };
      if (!ng)
        throw new Error('Use copy-renderer-dev for Angular component access');
      const store = ng.getComponent(host).store();
      store.setMicState(next.mic ?? 'idle');
      store.setVoiceOutputState(next.output ?? 'silent');
      store.setSessionStatus(next.session ?? 'idle');
      store.setVoiceError(
        next.denied
          ? { kind: 'mic-denied', message: 'Microphone permission was denied.' }
          : null,
      );
      if (next.caption) store.setCaption('agent', next.caption);
      else store.clearCaption();
      const draft = store.draft();
      const segments = next.failedClip
        ? [
            {
              kind: 'clip',
              id: { generation: 0, seq: 1 },
              state: 'failed',
              text: '',
            },
          ]
        : [];
      store.setDraft({ ...draft, segments, failedClip: !!next.failedClip });
    }, state);
  }

  for (const [name, state] of Object.entries(STATES)) {
    await show(state);
    await capture(name);
  }

  // The folded bar: the tab streams and the composer is idle.
  await show({});
  await page.keyboard.press('Escape');
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await composer.evaluate((host) => {
    const { ng } = window as unknown as {
      ng: {
        getComponent(element: Element): {
          tabManager: {
            activeTabId(): string;
            markStreaming(tabId: string): void;
          };
          voiceSession(): { loop: { cancelDraft(): void } };
        };
      };
    };
    const input = ng.getComponent(host.closest('ptah-chat-input') as Element);
    input.voiceSession().loop.cancelDraft();
    input.tabManager.markStreaming(input.tabManager.activeTabId());
  });
  await expect(composer.getByTestId('chat-composer-full')).toHaveAttribute(
    'inert',
    '',
  );
  for (const [name, state] of Object.entries({
    working: STATES['working'],
    speaking: STATES['speaking'],
  })) {
    await show(state);
    await capture(`folded-${name}`);
  }
  await composer.getByTestId('composer-compact-expand').click();

  // Container widths of design-spec 3.8; the orb must shrink and nothing may overflow.
  for (const width of [600, 380]) {
    await composer.evaluate((host, px) => {
      host.style.width = `${px}px`;
    }, width);
    await show(STATES['speaking']);
    await capture(`speaking-${width}`);
    const overflow = await composer.evaluate(
      (host) => host.scrollWidth - host.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  }

  await composer.evaluate((host) => {
    host.style.width = '';
  });
  await show({ failedClip: true });
  await expect(
    composer.getByRole('button', { name: 'Retry the transcription' }),
  ).toBeVisible();
  await capture('failed-clip');
  await show(STATES['speaking']);

  // The model stopped writing the spoken block.
  await composer.evaluate((host) => {
    host.style.width = '';
    const { ng } = window as unknown as {
      ng: {
        getComponent(element: Element): {
          voiceSession(): { blocklessReplies: { set(count: number): void } };
        };
      };
    };
    ng.getComponent(host.closest('ptah-chat-input') as Element)
      .voiceSession()
      .blocklessReplies.set(3);
  });
  await capture('written-reply');

  // The marks of the owner: rail card, split pane and titlebar chip.
  const rail = page.locator('ptah-canvas-rail:visible').first();
  const mark = 'ptah-session-voice-mark';
  await expect(rail.locator(mark)).toHaveCount(1);
  // The owner is in view, so the titlebar has nothing to add.
  await expect(
    page.locator('ptah-command-center-voice-indicator button'),
  ).toHaveCount(0);
  await rail
    .locator('[data-testid="rail-new-session"]')
    .or(page.getByRole('button', { name: 'New session' }))
    .first()
    .click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  const cards = rail.locator('[data-rail-card]');
  await expect(cards).toHaveCount(2);
  const chip = page.locator('ptah-command-center-voice-indicator');
  await expect(
    chip.getByRole('button', { name: /^Speaking, .*, open / }),
  ).toBeVisible();
  await capture('chip', chip);
  await capture('rail', rail);
  await rail.getByRole('button', { name: 'Collapse rail' }).click();
  await expect(rail.locator('.rail-collapsed ' + mark)).toHaveCount(1);
  await capture('rail-collapsed', rail);
  await rail.getByRole('button', { name: 'Expand rail' }).click();
  await ui.openRailCardBeside(cards.filter({ has: page.locator(mark) }));
  await expect(ui.canvasPanes()).toHaveCount(2);
  await expect(
    ui.canvasPanes().locator('ptah-canvas-focus-area ' + mark),
  ).toHaveCount(1);
  await expect(chip.locator('button')).toHaveCount(0);
  await capture('split', page.locator('ptah-canvas-rail-board:visible'));
});
