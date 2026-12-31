/**
 * Visual check: lane cards of failed lanes that are history read neutral, a current failure stays
 * red or amber. One session replayed through `chat:resume` with four cards; all data is invented.
 *
 *   node scripts/verify.mjs --exec --task lane-stale-cards-visual -- node node_modules/@playwright/test/cli.js test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts lane-stale-cards.shot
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
const OUT = resolve(ROOT, '.ptah/tmp/lane-stale-cards-shots');

function notice(
  agentId: string,
  agent: string,
  status: string,
  verdict: string,
  task: string,
): string {
  const deliverable =
    verdict === 'delivered'
      ? '- report.md — 812 bytes'
      : '- report.md — MISSING';
  return [
    `<agent-lane-completed agent-id="${agentId}" agent="${agent}" cli="codex" status="${status}" verdict="${verdict}">`,
    `Lane ${agent} finished: ${status} (exit code ${status === 'failed' ? 1 : 0}) after 2m 5s.`,
    `Task: ${task}`,
    'Deliverables:',
    deliverable,
    'Reports sent by this lane before it ended: 0.',
    `CLI Session ID: session-${agentId} — pass it as resume_session_id to continue this lane instead of respawning it.`,
    '</agent-lane-completed>',
  ].join('\n');
}

function makeSession(): SessionFixture {
  const id = randomUUID();
  const base = Date.now() - 600_000;
  const marker = 'E2E_LANE_STALE';
  const events: (GeneratedEvent & Record<string, unknown>)[] = [];
  let at = base;
  const push = (event: Record<string, unknown>): void => {
    at += 100;
    events.push({
      id: `${id}-${events.length}`,
      timestamp: at,
      sessionId: id,
      source: 'history',
      ...event,
    } as GeneratedEvent & Record<string, unknown>);
  };
  const user = (key: string, text: string, peer?: string): void => {
    push({
      eventType: 'message_start',
      messageId: key,
      role: 'user',
      ...(peer ? { inboundPeer: { label: peer } } : {}),
    });
    push({
      eventType: 'text_delta',
      messageId: key,
      blockIndex: 0,
      delta: text,
    });
  };
  const assistant = (key: string, text: string): void => {
    push({ eventType: 'message_start', messageId: key, role: 'assistant' });
    push({
      eventType: 'text_delta',
      messageId: key,
      blockIndex: 0,
      delta: text,
    });
    push({
      eventType: 'message_complete',
      messageId: key,
      stopReason: 'end_turn',
      tokenUsage: { input: 900, output: 120 },
      cost: 0.01,
      duration: 4000,
    });
  };

  user('u1', 'Review the first change set');
  user(
    'n1',
    notice('lane-a', 'Codex CLI', 'failed', 'failed', 'Review change set one'),
    'codex · Codex CLI',
  );
  assistant('r1', `${marker} The first review failed.`);
  user('u2', 'Try again and review the second change set');
  user(
    'n2',
    notice('lane-b', 'Codex G4', 'failed', 'failed', 'Review change set two'),
    'codex · Codex G4',
  );
  user(
    'n3',
    notice(
      'lane-c',
      'Codex G9',
      'completed',
      'no-deliverable',
      'Review change set three',
    ),
    'codex · Codex G9',
  );
  user(
    'n4',
    notice(
      'lane-b',
      'Codex G4',
      'completed',
      'delivered',
      'Review change set two',
    ),
    'codex · Codex G4',
  );
  assistant('r2', `${marker} Second round finished.`);
  return {
    id,
    name: 'lane-stale',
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
    await page.mouse.move(2, 2);
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await expect(page.locator('ptah-tooltip-panel')).toHaveCount(0);
    await page.getByRole('button', { name: 'Change theme' }).click();
    await page
      .getByRole('tab', {
        name: theme === 'dark' ? 'Dark' : 'Light',
        exact: true,
      })
      .click();
    await expect(html)
      .toHaveAttribute('data-theme-mode', theme, { timeout: 3_000 })
      .catch(async () => {
        await page
          .getByRole('tabpanel', {
            name: theme === 'dark' ? 'Dark' : 'Light',
            exact: true,
          })
          .getByRole('button')
          .first()
          .click();
      });
    await page.keyboard.press('Escape');
  }
  await expect(html).toHaveAttribute('data-theme-mode', theme);
}

test('captures stale and current lane failure cards in both themes', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(290_000);
  mkdirSync(OUT, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const session = makeSession();
  await ui.prepare();
  await prepareCanvasWithSessions(ui, [session], { supportsPaging: false });
  await openSessionFromList(page, session.name);

  const cards = page.locator('ptah-lane-event');
  await expect(cards).toHaveCount(4);
  const chips = await cards.evaluateAll((nodes) =>
    nodes.map((node) => ({
      text: (node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 140),
      tone: node.querySelector('[data-tone]')?.getAttribute('data-tone'),
    })),
  );
  console.log(`lane-cards ${JSON.stringify(chips)}`);

  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await cards.nth(1).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.mouse.move(2, 2);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((done) => setTimeout(done, 600));
    });
    await page.screenshot({
      type: 'jpeg',
      quality: 92,
      scale: 'css',
      animations: 'disabled',
      path: join(OUT, `lane-stale-cards-${theme}.jpg`),
    });
  }
});
