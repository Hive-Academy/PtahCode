import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect } from '../support/fixtures';
import { visibleNewSessionTrigger } from '../support/new-session-trigger';
import type { UiDriver } from '../support/ui-driver';

/** Shared setup of the mobile chat layout captures (not a test file). */
const ROOT = resolve(__dirname, '../../../..');
export const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/tmp/mobile-shots',
);
export const PREFIX = process.env['PTAH_SHOT_PREFIX'] ?? 'after';
export const png = {
  type: 'png',
  scale: 'css',
  animations: 'disabled',
} as const;
export const NARROW = { width: 390, height: 844 } as const;
export const TINY = { width: 320, height: 640 } as const;
export const WIDE = { width: 1440, height: 900 } as const;

export async function settled(page: Page): Promise<void> {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

export async function setTheme(
  page: Page,
  theme: 'dark' | 'light',
): Promise<void> {
  if ((await page.locator('html').getAttribute('data-theme-mode')) !== theme) {
    await page.mouse.move(2, 2);
    await expect(page.locator('ptah-tooltip-panel')).toHaveCount(0, {
      timeout: 5_000,
    });
    // The compact top bar has no theme toggle; the wide layout does.
    await page.getByRole('button', { name: 'Change theme' }).click();
    await page
      .getByRole('tab', {
        name: theme === 'dark' ? 'Dark' : 'Light',
        exact: true,
      })
      .click();
    await expect(page.locator('html'))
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
  await expect(page.locator('html')).toHaveAttribute('data-theme-mode', theme);
}

export type Size = { width: number; height: number };
export type Resize = (size: Size) => Promise<void>;

/**
 * Mocks the demo workspace, opens one session on the Orchestra Canvas at the
 * wide size, and returns the viewport resizer the tests use from there on.
 */
export async function openDemoSession(
  ui: UiDriver,
  page: Page,
): Promise<Resize> {
  const cdp = await page.context().newCDPSession(page);
  const resize: Resize = async (size) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      ...size,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await expect
      .poll(() => page.evaluate(() => window.innerWidth))
      .toBe(size.width);
    await settled(page);
  };
  await ui.mockRpc({
    'workspace:getInfo': {
      folders: ['C:\\demo-workspace'],
      root: 'C:\\demo-workspace',
      activeFolder: 'C:\\demo-workspace',
      name: 'demo-workspace',
    },
  });
  await ui.prepare();
  await resize(WIDE);
  await ui.goto('canvas');
  await page.locator('[data-testid="canvas-hero-new-session"]').click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  return resize;
}

/** A teammate name far longer than the dock pill, for the 320 px dock check. */
export const LONG_AGENT =
  'software-architect-reviewing-the-long-running-migration-plan';

/** Closes the compact sheet when the viewport change opened it. */
export async function closeSheet(page: Page): Promise<void> {
  const sheet = page.locator('[data-compact-sheet]');
  if ((await sheet.count()) === 0) return;
  await sheet
    .getByRole('button', { name: /close|collapse/i })
    .first()
    .click();
  await expect(sheet).toHaveCount(0);
}

/**
 * A new session with 24 agents and one failed MCP server, started at the wide
 * size. Returns its tab id.
 */
export async function freshSession(
  ui: UiDriver,
  page: Page,
  resize: Resize,
  longName = false,
): Promise<string> {
  await resize(WIDE);
  await (await visibleNewSessionTrigger(page)).click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await settled(page);
  const tabId = await seedAgents(page, 0, longName);
  await ui.pushEvent({
    type: 'session:mcpStatus',
    payload: {
      sessionId: tabId,
      servers: [
        { name: 'docs', status: 'connected' },
        { name: 'broken', status: 'failed' },
      ],
      notices: [],
    },
  });
  return tabId;
}

/**
 * Gives the active session 24 background agents (the first `finished` of them
 * done), so the dock has something to fold. Returns the active tab id. The
 * roster only lists agents of the tab's own session, so the tab gets one.
 */
export async function seedAgents(
  page: Page,
  finished = 0,
  longName = false,
): Promise<string> {
  const tabId = await page.evaluate(
    ({ finishedCount, withLongName, longAgent }) => {
      const { ng } = window as unknown as {
        ng?: { getComponent(element: Element): unknown };
      };
      if (!ng)
        throw new Error('Use copy-renderer-dev for Angular component access');
      for (const host of Array.from(
        document.querySelectorAll('ptah-canvas-lane-tabs'),
      )) {
        const lane = ng.getComponent(host) as {
          roster?: {
            tabManager?: {
              activeTabId(): string | null;
              attachSession(tabId: string, sessionId: string): void;
            };
            background?: {
              onStarted(event: object): void;
              onCompleted(event: object): void;
            };
          };
        };
        const store = lane?.roster?.background;
        const tabs = lane?.roster?.tabManager;
        const id = tabs?.activeTabId();
        if (!store || !tabs || !id) continue;
        const sessionId = crypto.randomUUID();
        tabs.attachSession(id, sessionId);
        const now = Date.now();
        for (let index = 0; index < 24; index++) {
          const base = {
            toolCallId: `${sessionId}-tc-${index}`,
            agentId: `agent${index}-${sessionId.slice(0, 4)}`,
            agentType: index % 2 ? 'Explore' : 'software-architect',
            teammateName:
              withLongName && index === 23 ? longAgent : `agent-${index}`,
            sessionId,
            timestamp: now - (30 - index) * 1000,
          };
          store.onStarted({ ...base, eventType: 'background_agent_started' });
          if (index < finishedCount) {
            store.onCompleted({
              ...base,
              eventType: 'background_agent_completed',
              timestamp: now - (20 - index) * 1000,
            });
          }
        }
        return id;
      }
      return null;
    },
    { finishedCount: finished, withLongName: longName, longAgent: LONG_AGENT },
  );
  if (!tabId) throw new Error('No lane tabs to seed');
  return tabId;
}
