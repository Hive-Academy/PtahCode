/**
 * Voice follow-up restore and dropped-clip notices, opt-in Electron design preview
 * (TASK_2026_2691_1881). The restore runs through the coordinator's own restore
 * path and the notices through the voice loop, so no speech provider is needed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { freezeMotion } from '../docs-screenshots/_harness/shooter';
import { setTheme } from '../support/axe';
import { expect, test } from '../support/fixtures';

const output =
  process.env['CC_SHOT_OUT'] ??
  resolve(__dirname, '../../../../.ptah/tmp/visual-voice');

const WIDTHS = { normal: [1440, 900], narrow: [800, 600] } as const;
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGNQqHiAFTEMLQkAQ7ZdAdUQVF8AAAAASUVORK5CYII=';
const report: Record<string, unknown> = {};

const WORKSPACE = {
  folders: ['C:\\demo-workspace'],
  root: 'C:\\demo-workspace',
  activeFolder: 'C:\\demo-workspace',
  name: 'demo-workspace',
};

const VOICE_READY = {
  'voice:getProviderConfig': {
    ok: true,
    config: {
      sttProvider: 'elevenlabs',
      ttsProvider: 'local',
      local: { sttDownloaded: true, ttsDownloaded: true },
      elevenlabs: { apiKeyConfigured: true },
    },
  },
};

async function resize(
  app: ElectronApplication,
  page: Page,
  [width, height]: readonly [number, number],
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setResizable(true);
      if (win.isMaximized()) win.unmaximize();
      win.setContentSize(size[0], size[1]);
    },
    [width, height],
  );
  await page.waitForTimeout(500);
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
  await freezeMotion(page);
}

/** Contrast, truncation and bounds of one notice element. */
function measureNotice(notice: Locator): Promise<unknown> {
  return notice.evaluate((el) => {
    const ctx = document.createElement('canvas').getContext('2d', {
      willReadFrequently: true,
    })!;
    const rgba = (color: string): number[] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    const text =
      [...el.querySelectorAll<HTMLElement>('*'), el as HTMLElement].find(
        (node) =>
          [...node.childNodes].some(
            (child) =>
              child.nodeType === 3 && (child.textContent ?? '').length > 8,
          ),
      ) ?? (el as HTMLElement);
    const layers: number[][] = [];
    for (let node: Element | null = text; node; node = node.parentElement) {
      const colour = rgba(getComputedStyle(node).backgroundColor);
      if (colour[3] > 0) layers.push(colour);
      if (colour[3] === 255) break;
    }
    let bg = [128, 128, 128];
    for (const layer of layers.reverse())
      bg = bg.map(
        (v, i) => layer[i] * (layer[3] / 255) + v * (1 - layer[3] / 255),
      );
    const fg = rgba(getComputedStyle(text).color);
    const mixed = bg.map(
      (v, i) => fg[i] * (fg[3] / 255) + v * (1 - fg[3] / 255),
    );
    const lum = (c: number[]): number => {
      const [r, g, b] = c.map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [a, b] = [lum(mixed), lum(bg)].sort((x, y) => y - x);
    const rect = el.getBoundingClientRect();
    return {
      text: text.textContent?.trim(),
      contrast: Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100,
      opaqueBackground: layers.some((layer) => layer[3] === 255),
      fontSize: getComputedStyle(text).fontSize,
      truncated:
        text.scrollWidth > text.clientWidth + 1 && text.clientWidth > 0,
      clippedHeight:
        text.scrollHeight > text.clientHeight + 1 && text.clientHeight > 0,
      outsideWindow:
        rect.left < 0 ||
        rect.top < 0 ||
        rect.right > innerWidth ||
        rect.bottom > innerHeight,
      rect: [rect.x, rect.y, rect.width, rect.height].map(Math.round),
    };
  });
}

/** Overlaps and clipping among the visible parts of the dock. */
function measureDock(dock: Locator): Promise<unknown> {
  return dock.evaluate((host) => {
    const box = (el: Element): DOMRect => el.getBoundingClientRect();
    const parts = [
      ...host.querySelectorAll(
        'button, textarea, input, ptah-file-tag, ptah-attachment-tray img, [role="img"], ptah-alert',
      ),
    ].filter((el) => {
      const r = box(el);
      return (
        r.width > 0 &&
        r.height > 0 &&
        getComputedStyle(el).visibility !== 'hidden' &&
        getComputedStyle(el).opacity !== '0'
      );
    });
    const name = (el: Element): string =>
      el.getAttribute('aria-label') ??
      el.getAttribute('data-testid') ??
      `${el.tagName.toLowerCase()}:${el.textContent?.trim().slice(0, 30)}`;
    const overlaps: string[] = [];
    parts.forEach((a, i) =>
      parts.slice(i + 1).forEach((b) => {
        if (a.contains(b) || b.contains(a)) return;
        const x = box(a);
        const y = box(b);
        const w = Math.min(x.right, y.right) - Math.max(x.left, y.left);
        const h = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top);
        if (w > 2 && h > 2)
          overlaps.push(
            `${name(a)} x ${name(b)} ${Math.round(w)}x${Math.round(h)}`,
          );
      }),
    );
    const bounds = box(host);
    return {
      window: [innerWidth, innerHeight],
      dock: [bounds.x, bounds.y, bounds.width, bounds.height].map(Math.round),
      overlaps,
      outside: parts
        .filter((el) => {
          const r = box(el);
          return (
            r.left < -1 ||
            r.right > innerWidth + 1 ||
            r.top < -1 ||
            r.bottom > innerHeight + 1
          );
        })
        .map(name),
    };
  });
}

async function boot(
  app: ElectronApplication,
  page: Page,
  ui: {
    mockRpc(map: object): Promise<unknown>;
    prepare(): Promise<unknown>;
    goto(view: 'canvas' | 'chat'): Promise<unknown>;
  },
  view: 'canvas' | 'chat',
  extra: object = {},
): Promise<void> {
  mkdirSync(output, { recursive: true });
  await ui.mockRpc({
    'workspace:getInfo': WORKSPACE,
    'session:list': { sessions: [], hasMore: false },
    ...extra,
  });
  await ui.prepare();
  await resize(app, page, WIDTHS.normal);
  await ui.goto(view);
  await page.emulateMedia({ reducedMotion: 'reduce' });
}

test('Command Center dock restore, states and notices', async ({
  electronApp,
  ui,
  mainWindow: page,
}) => {
  await boot(electronApp, page, ui as never, 'canvas', VOICE_READY);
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
  const dock = center.locator('ptah-command-dock');
  await expect(dock).toBeVisible();

  /** Runs `body` with the page controller of the Command Center. */
  async function drive(body: string, arg: unknown = null): Promise<void> {
    await center.evaluate(
      (host, { body, arg }) => {
        const { ng } = window as unknown as {
          ng: { getComponent(element: Element): { page: unknown } };
        };
        const component = ng.getComponent(host);
        new Function('page', 'arg', body)(component.page, arg);
        (
          window as unknown as { ng: { applyChanges(c: object): void } }
        ).ng.applyChanges(component as object);
      },
      { body, arg },
    );
  }

  async function capture(
    name: string,
    opts: {
      window?: boolean;
      notice?: boolean;
      before?: () => Promise<void>;
    } = {},
  ): Promise<void> {
    await page.mouse.move(1, 1);
    for (const theme of ['dark', 'light'] as const) {
      await setTheme(page, theme);
      await opts.before?.();
      await dock.scrollIntoViewIfNeeded();
      await settle(page);
      const key = `${name}-${theme}`;
      report[key] = {
        dock: await measureDock(dock),
        notice: opts.notice
          ? await measureNotice(center.locator('.page-toast'))
          : undefined,
      };
      if (opts.window)
        await page.screenshot({
          path: join(output, `${key}-window.png`),
          scale: 'css',
        });
      else
        await dock.screenshot({
          path: join(output, `${key}.png`),
          scale: 'css',
        });
    }
  }

  const reset = `page.store.setToast(null); page.store.setMicState('idle');
    page.store.setVoiceOutputState('silent'); page.store.setVoiceActive(false);`;

  for (const [width, size] of Object.entries(WIDTHS)) {
    await resize(electronApp, page, size);
    await drive(reset);
    await capture(`cc-${width}-idle`, { window: true });
    await drive(
      `${reset} page.store.setVoiceActive(true); page.store.setMicState('narrating');`,
    );
    await capture(`cc-${width}-listening`);
    await drive(
      `${reset} page.store.setVoiceActive(true); page.store.setVoiceOutputState('speaking');`,
    );
    await capture(`cc-${width}-speaking`);
    await drive(
      `${reset} page.service.tabs.markStreaming(page.store.markedTabId());`,
    );
    await capture(`cc-${width}-queued`, {
      window: true,
      notice: true,
      before: () =>
        drive(
          `page.store.setToast({ message: 'Sent as a follow-up.', tone: 'info' });`,
        ),
    });
    await drive(`page.service.tabs.markLoaded(page.store.markedTabId());
      page.service.tabs.markTabIdle(page.store.markedTabId()); ${reset}`);

    const notices: Record<string, [string, string]> = {
      'control-en': ['control', 'No'],
      'control-ar': ['control', 'لا'],
      'control-ar-stop': ['control', 'وقف'],
      ack: ['acknowledgement', ''],
    };
    for (const [key, args] of Object.entries(notices)) {
      await capture(`cc-${width}-notice-${key}`, {
        window: true,
        notice: true,
        before: () =>
          drive(
            `page.store.setToast(null); page.voice.notifyDroppedClip(arg[0], arg[1]);`,
            args,
          ),
      });
    }
    await drive(reset);
  }

  const file = (name: string) => ({
    path: `C:\\demo-workspace\\${name}`,
    name,
    size: 2048,
    type: 'text',
    isLarge: false,
    tokenEstimate: 500,
  });
  const image = (id: string) => ({
    id,
    data: PNG,
    mediaType: 'image/png',
    dataUrl: `data:image/png;base64,${PNG}`,
    name: `${id}.png`,
  });
  const cases = {
    few: {
      text: 'Also check the owner spec before you finish.',
      failed: true,
      files: ['notes.md', 'owner.spec.ts'],
      images: ['screen-1'],
    },
    many: {
      text: 'راجع ملف owner.spec.ts قبل أن تنهي العمل، ثم شغّل الاختبارات مرة أخرى.\nThen report which of the three tests still fail and why they do.',
      failed: false,
      files: [
        'notes.md',
        'owner.spec.ts',
        'a-very-long-file-name-for-the-voice-session-loop-regression-cases.spec.ts',
        'تقرير-الاختبارات.md',
        'package.json',
        'README.md',
      ],
      images: ['screen-1', 'screen-2', 'screen-3', 'screen-4'],
    },
  };

  const chips = dock.locator('ptah-attachment-tray ptah-file-tag');
  const pictures = dock.locator('ptah-attachment-tray [role="img"]');
  for (const [width, size] of Object.entries(WIDTHS)) {
    await resize(electronApp, page, size);
    for (const [caseName, data] of Object.entries(cases)) {
      await drive(
        `${reset} page.store.setSendError(null);
         page.voice.cancelDraft(); page.store.setToast(null);
         const tray = page.coordinator.attachmentsProvider;
         page.coordinator.restoreQueuedSend({ content: arg.text,
           attachments: { files: arg.files, images: arg.images },
           failed: arg.failed }, page.store.markedTabId(), null);`,
        {
          text: data.text,
          failed: data.failed,
          files: data.files.map(file),
          images: data.images.map(image),
        },
      );
      await expect(chips).toHaveCount(data.files.length);
      await expect(pictures).toHaveCount(data.images.length);
      const name = `cc-${width}-restored-${caseName}`;
      await capture(name, { window: true });
      await capture(`${name}-dock`);
      // The image remove control shows on hover.
      await pictures.first().hover();
      for (const theme of ['dark', 'light'] as const) {
        await setTheme(page, theme);
        await settle(page);
        await dock.screenshot({
          path: join(output, `${name}-hover-${theme}.png`),
          scale: 'css',
        });
      }
      // Each restored item can be removed with its own control.
      await chips.first().getByRole('button').last().click();
      await expect(chips).toHaveCount(data.files.length - 1);
      await dock
        .locator('ptah-attachment-tray')
        .getByRole('button', { name: /remove.*screen-1/i })
        .click();
      await expect(pictures).toHaveCount(data.images.length - 1);
      await capture(`${name}-after-remove`);
      // Empty the tray for the next case.
      for (let n = await chips.count(); n > 0; n--)
        await chips.first().getByRole('button').last().click();
      for (let n = await pictures.count(); n > 0; n--)
        await dock
          .locator('ptah-attachment-tray')
          .getByRole('button', { name: /remove/i })
          .first()
          .click();
    }
  }
  writeFileSync(
    join(output, 'measure-command-center.json'),
    JSON.stringify(report, null, 1),
  );
});

test('Chat live voice dropped-clip notices', async ({
  electronApp,
  ui,
  mainWindow: page,
}) => {
  const chat: Record<string, unknown> = {};
  await boot(electronApp, page, ui as never, 'chat', VOICE_READY);
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () =>
      new AudioContext().createMediaStreamDestination().stream;
  });
  const composer = page.getByTestId('chat-composer').first();
  await composer.getByTestId('chat-live-voice-toggle').click();
  await page
    .getByRole('dialog', { name: 'Send your voice to the cloud?' })
    .getByRole('button', { name: 'Continue' })
    .click();
  const stage = composer.locator('ptah-chat-voice-stage');
  await expect(stage).toBeVisible();

  for (const [width, size] of Object.entries(WIDTHS)) {
    await resize(electronApp, page, size);
    for (const [key, args] of Object.entries({
      'control-ar': ['control', 'لا'],
      ack: ['acknowledgement', ''],
    })) {
      for (const theme of ['dark', 'light'] as const) {
        await setTheme(page, theme);
        await composer.evaluate((host, [reason, word]) => {
          const { ng } = window as unknown as {
            ng: {
              getComponent(element: Element): {
                voiceSession(): {
                  store: { setToast(toast: null): void };
                  loop: { notifyDroppedClip(r: string, w: string): void };
                };
              };
              applyChanges(c: object): void;
            };
          };
          const input = ng.getComponent(
            host.closest('ptah-chat-input') as Element,
          );
          input.voiceSession().store.setToast(null);
          input.voiceSession().loop.notifyDroppedClip(reason, word);
          ng.applyChanges(input);
        }, args);
        const notice = stage.getByText(
          key === 'ack' ? /Ignored a short/ : /Stopped\. Say it again/,
        );
        await expect(notice).toBeVisible();
        await settle(page);
        const name = `chat-${width}-notice-${key}-${theme}`;
        chat[name] = await measureNotice(notice.locator('..'));
        await composer.screenshot({
          path: join(output, `${name}.png`),
          scale: 'css',
        });
      }
    }
  }
  writeFileSync(
    join(output, 'measure-chat.json'),
    JSON.stringify(chat, null, 1),
  );
});
