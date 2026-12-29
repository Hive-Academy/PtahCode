/**
 * "Continue with <provider>" banner, opt-in Electron design preview
 * (TASK_2026_2626_dc2b). Every host reply is a fixture: no provider runs.
 *
 * States: provider changed, starting, failed, usage limit with a choice, and a
 * failed start after a provider change. Each is captured in both themes, at the
 * capture width and in a chat pane as narrow as a canvas tile.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  freezeMotion,
  sizeForCapture,
} from '../docs-screenshots/_harness/shooter';
import type { Locator, Page } from '@playwright/test';
import { setTheme } from '../support/axe';
import { expect, test } from '../support/fixtures';
import { dynamicMocks, staticMocks } from './settings-lanes.fixtures';

const output =
  process.env['PTAH_SHOT_DIR'] ??
  resolve(__dirname, '../../../../.ptah/specs/TASK_2026_2626_dc2b/screenshots');

const SESSION_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3326';
const NARROW_WIDTH = 420;

const SESSIONS = {
  sessions: [
    {
      id: SESSION_ID,
      providerId: 'antigravity-cli',
      name: 'Fix the export dialog',
      messageCount: 2,
      createdAt: 1794873600000,
      lastActivityAt: 1794873600000,
      isActive: true,
    },
  ],
  total: 1,
  hasMore: false,
};

/** Provider ids by the name on the banner's button. */
const PROVIDER_IDS: readonly (readonly [RegExp, string])[] = [
  [/Codex|ChatGPT/, 'openai-codex'],
  [/OpenRouter/, 'openrouter'],
  [/Copilot/, 'copilot-cli'],
];

/**
 * Capture the banner in both themes and both widths. The window has a minimum
 * width, so the pane is narrowed: a chat is narrow in a canvas tile only.
 */
async function captureBanner(
  page: Page,
  pane: Locator,
  name: string,
): Promise<void> {
  const banner = pane.getByTestId('provider-switch-banner');
  const inlineStyle = await pane.evaluate(
    (el) => (el as HTMLElement).style.cssText,
  );
  await page.mouse.move(1, 1);
  try {
    for (const size of ['wide', 'narrow'] as const) {
      if (size === 'narrow') {
        await pane.evaluate((el, width) => {
          const { style } = el as HTMLElement;
          style.flex = `0 0 ${width}px`;
          style.minWidth = '0';
          style.maxWidth = `${width}px`;
          style.width = `${width}px`;
        }, NARROW_WIDTH);
        await expect
          .poll(() =>
            pane.evaluate((el) => Math.round(el.getBoundingClientRect().width)),
          )
          .toBe(NARROW_WIDTH);
      }
      for (const theme of ['dark', 'light'] as const) {
        await setTheme(page, theme);
        await page.evaluate(async () => {
          await document.fonts.ready;
          await new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          );
        });
        await freezeMotion(page);
        // No horizontal overflow: the row wraps in a narrow pane.
        expect(
          await banner.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        await banner.screenshot({
          path: join(output, `provider-switch-${name}-${size}-${theme}.png`),
          scale: 'css',
        });
      }
    }
  } finally {
    await pane.evaluate((el, css) => {
      (el as HTMLElement).style.cssText = css;
    }, inlineStyle);
  }
}

test('Provider switch banner', async ({
  electronApp,
  ui,
  mainWindow: page,
}) => {
  mkdirSync(output, { recursive: true });
  await ui.mockRpc({
    ...staticMocks,
    ...dynamicMocks,
    'session:list': SESSIONS,
    'session:validate': { exists: true },
    'chat:start': { success: true },
    'chat:continue': { success: true },
    'chat:carry-over-check': {
      eligible: true,
      providerId: 'claude-cli',
      providerName: 'Claude (subscription)',
    },
    'chat:carry-over': {
      success: false,
      reason: 'START_FAILED',
      error: "Couldn't start the new chat. Try again.",
    },
  });
  await ui.prepare();
  await sizeForCapture(electronApp, page);
  await ui.goto('chat');
  await page.emulateMedia({ reducedMotion: 'reduce' });

  const pane = ui.canvasPanes().first();
  const banner = pane.getByTestId('provider-switch-banner');
  const composer = pane.locator('ptah-chat-input textarea[role="combobox"]');

  async function send(prompt: string): Promise<void> {
    await composer.fill(prompt);
    await pane.getByTestId('chat-send-btn').click();
  }

  async function endTurn(tabId: string, revision: number): Promise<void> {
    await ui.pushEvent({
      type: 'chat:chunk',
      payload: {
        tabId,
        sessionId: SESSION_ID,
        event: {
          id: randomUUID(),
          eventType: 'turn_state',
          timestamp: Date.now(),
          sessionId: SESSION_ID,
          messageId: `turn-state-${revision}`,
          phase: 'idle',
          revision,
          backgroundTasks: [],
          sessionCrons: [],
          terminalReason: 'completed',
        },
      },
    });
  }

  // Provider changed: the chat was stored with Antigravity, Claude is active.
  await send('Fix the export dialog');
  await expect
    .poll(async () => (await ui.getObservedCalls('chat:start')).length)
    .toBe(1);
  const [start] = await ui.getObservedCalls('chat:start');
  const { tabId } = start.params as { tabId: string };
  await ui.pushEvent({
    type: 'session:id-resolved',
    payload: { tabId, realSessionId: SESSION_ID },
  });
  await endTurn(tabId, 1);
  await expect(banner).toHaveAttribute('data-mode', 'changed');
  await captureBanner(page, pane, 'changed');

  // A failed start keeps the old chat and allows a retry.
  await banner.getByTestId('provider-switch-continue').click();
  await expect(banner.getByTestId('provider-switch-failure')).toBeVisible();
  await captureBanner(page, pane, 'failed');

  // An accepted start waits for its session: the row stays busy.
  await ui.mockRpc({
    'chat:carry-over': {
      success: true,
      providerId: 'claude-cli',
      providerName: 'Claude (subscription)',
      historyComplete: true,
    },
  });
  await banner.getByTestId('provider-switch-continue').click();
  await expect(banner.getByTestId('provider-switch-title')).toHaveText(
    /Starting a new chat/,
  );
  await captureBanner(page, pane, 'starting');
});

test('Provider switch banner at a usage limit', async ({
  electronApp,
  ui,
  mainWindow: page,
}) => {
  mkdirSync(output, { recursive: true });
  await ui.mockRpc({
    ...staticMocks,
    ...dynamicMocks,
    'session:list': {
      ...SESSIONS,
      sessions: SESSIONS.sessions.map((row) => ({
        ...row,
        providerId: 'claude-cli',
      })),
    },
    'session:validate': { exists: true },
    'chat:start': { success: true },
    'chat:carry-over-check': { eligible: false },
  });
  await ui.prepare();
  await sizeForCapture(electronApp, page);
  await ui.goto('chat');
  await page.emulateMedia({ reducedMotion: 'reduce' });

  const pane = ui.canvasPanes().first();
  const banner = pane.getByTestId('provider-switch-banner');
  await pane
    .locator('ptah-chat-input textarea[role="combobox"]')
    .fill('Fix the export dialog');
  await pane.getByTestId('chat-send-btn').click();
  await expect
    .poll(async () => (await ui.getObservedCalls('chat:start')).length)
    .toBe(1);
  const [start] = await ui.getObservedCalls('chat:start');
  const { tabId } = start.params as { tabId: string };
  await ui.pushEvent({
    type: 'session:id-resolved',
    payload: { tabId, realSessionId: SESSION_ID },
  });
  await ui.pushEvent({
    type: 'session:turnFailed',
    payload: {
      sessionId: SESSION_ID,
      cwd: 'C:\\ptah-e2e-ws',
      lastAssistantMessage: "You've hit your session limit \u00b7 resets 3pm",
      error: 'rate_limit',
      errorDetails: null,
      terminalReason: null,
      timestamp: Date.now(),
    },
  });
  await ui.pushEvent({
    type: 'chat:chunk',
    payload: {
      tabId,
      sessionId: SESSION_ID,
      event: {
        id: randomUUID(),
        eventType: 'turn_state',
        timestamp: Date.now(),
        sessionId: SESSION_ID,
        messageId: 'turn-state-1',
        phase: 'failed',
        revision: 1,
        backgroundTasks: [],
        sessionCrons: [],
      },
    },
  });
  await expect(banner).toHaveAttribute('data-mode', 'limit');
  await expect(banner.getByTestId('provider-switch-continue')).toBeVisible();
  await captureBanner(page, pane, 'limit');

  // The change is saved, then the start fails: the text names both providers.
  const continueButton = banner.getByTestId('provider-switch-continue');
  const label = ((await continueButton.textContent()) ?? '').trim();
  const providerId = PROVIDER_IDS.find(([name]) => name.test(label))?.[1];
  if (!providerId) throw new Error(`No provider id for "${label}"`);
  const providerName = label.replace(/^Continue with\s+/, '');
  await ui.mockRpc({
    'auth:saveSettings': { success: true },
    'auth:getAuthStatus': {
      ...staticMocks['auth:getAuthStatus'],
      authMethod: 'thirdParty',
      anthropicProviderId: providerId,
    },
    'chat:carry-over-check': { eligible: true, providerId, providerName },
    'chat:carry-over': {
      success: false,
      reason: 'START_FAILED',
      error: "Couldn't start the new chat. Try again.",
    },
  });
  await continueButton.click();
  await expect(banner.getByTestId('provider-switch-failure')).toContainText(
    `The provider is now ${providerName}`,
  );
  await captureBanner(page, pane, 'changed-start-failed');
});
