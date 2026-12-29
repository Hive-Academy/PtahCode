/**
 * Visual check for TASK_2026_2507_79f0: the tool card of `ptah_desktop_type_text`
 * shows a placeholder instead of the typed text, next to an ordinary Bash card.
 * History is replayed through `chat:resume`; all data is invented. Nothing is
 * typed or captured on the desktop.
 *
 *   node scripts/verify.mjs --exec --task desktop-redaction-visual -- node node_modules/@playwright/test/cli.js test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts desktop-text-redaction.shot
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import {
  openSessionFromList,
  prepareCanvasWithSessions,
  type GeneratedEvent,
  type SessionFixture,
} from '../support/perf-session-fixture';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(ROOT, '.ptah/specs/TASK_2026_2507_79f0/shots');
const TYPED = 'E2E-INVENTED-TYPED-VALUE';

function makeSession(): SessionFixture {
  const id = randomUUID();
  const base = Date.now() - 60_000;
  const marker = 'E2E_DESKTOP_REDACTION';
  const events: (GeneratedEvent & Record<string, unknown>)[] = [];
  const push = (at: number, event: Record<string, unknown>): void => {
    events.push({
      id: `${id}-${events.length}`,
      timestamp: at,
      sessionId: id,
      source: 'history',
      ...event,
    } as GeneratedEvent & Record<string, unknown>);
  };
  push(base, { eventType: 'message_start', messageId: 'u1', role: 'user' });
  push(base + 1, {
    eventType: 'text_delta',
    messageId: 'u1',
    blockIndex: 0,
    delta: 'Fill in the form field',
  });
  push(base + 1_000, {
    eventType: 'message_start',
    messageId: 'a1',
    role: 'assistant',
  });
  push(base + 1_100, {
    eventType: 'tool_start',
    messageId: 'a1',
    toolCallId: 'tc-type',
    toolName: 'mcp__ptah__ptah_desktop_type_text',
    isTaskTool: false,
    toolInput: { text: TYPED, entry: 'agent' },
  });
  push(base + 1_200, {
    eventType: 'tool_result',
    messageId: 'a1',
    toolCallId: 'tc-type',
    output: 'typed',
    isError: false,
  });
  push(base + 1_300, {
    eventType: 'tool_start',
    messageId: 'a1',
    toolCallId: 'tc-bash',
    toolName: 'Bash',
    isTaskTool: false,
    toolInput: { command: 'ls src' },
  });
  push(base + 1_400, {
    eventType: 'tool_result',
    messageId: 'a1',
    toolCallId: 'tc-bash',
    output: 'main.ts',
    isError: false,
  });
  push(base + 1_500, {
    eventType: 'text_delta',
    messageId: 'a1',
    blockIndex: 0,
    delta: marker,
  });
  push(base + 1_600, {
    eventType: 'message_complete',
    messageId: 'a1',
    stopReason: 'end_turn',
    tokenUsage: { input: 900, output: 120 },
    cost: 0.01,
    duration: 4000,
  });
  return {
    id,
    name: 'Desktop redaction',
    marker,
    events,
    actualCount: events.length,
    paging: {
      tail: { events: [], olderCursor: null, resumableSubagents: [] },
      olderPages: {},
    },
  };
}

async function setTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  const html = page.locator('html');
  if ((await html.getAttribute('data-theme-mode')) !== theme) {
    const name = theme === 'dark' ? 'Dark' : 'Light';
    await page.getByRole('button', { name: 'Change theme' }).click();
    await page.getByRole('tab', { name, exact: true }).click();
    // The tab only opens the panel when the mode is not applied at once.
    await expect(html)
      .toHaveAttribute('data-theme-mode', theme, { timeout: 3_000 })
      .catch(async () => {
        await page
          .getByRole('tabpanel', { name, exact: true })
          .getByRole('button')
          .first()
          .click();
      });
    await page.keyboard.press('Escape');
  }
  await expect(html).toHaveAttribute('data-theme-mode', theme);
}

test('tool card of a desktop text tool shows no typed text', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(290_000);
  mkdirSync(OUT, { recursive: true });
  const session = makeSession();
  await ui.prepare();
  await prepareCanvasWithSessions(ui, [session], { supportsPaging: false });
  await openSessionFromList(page, session.name);

  const area = page
    .locator('ptah-canvas-focus-area')
    .filter({ hasText: session.marker });
  const cards = area.locator('ptah-tool-call-item');
  await expect(cards).toHaveCount(2);
  await area.getByRole('button', { name: /Worked for .*2 tools/ }).click();
  for (const card of await cards.all()) {
    await card.locator('ptah-tool-call-header').click();
  }
  await expect(area.locator('ptah-tool-input-display')).toHaveCount(2);
  await expect(area).toContainText('ls src');
  await expect(cards.first()).toContainText('[redacted]');
  await expect(area).not.toContainText(TYPED);

  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await cards.first().scrollIntoViewIfNeeded();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((done) => setTimeout(done, 600));
    });
    await area.screenshot({
      type: 'jpeg',
      quality: 92,
      animations: 'disabled',
      path: join(OUT, `desktop-text-redaction-${theme}.jpg`),
    });
  }
});
