/**
 * Visual gate for the compact chat layout (TASK_2026_2643_ff4c).
 *
 * Captures the Orchestra Canvas with one session, in Electron, at a narrow
 * viewport (390 x 844) and a wide viewport (1440 x 900), dark and light.
 * A second test folds the composer at 320 and 390 px and measures Stop.
 * The narrow shots show the one-row header, the compact composer and the
 * status line. The audit sweep takes a 390 px shot of the other routed
 * surfaces. RPC is mocked as in `plan-limits-rail.shot.ts`.
 * The last two tests capture the phone chrome (top bar, agent dock, composer
 * tray) at 390 x 844 and 360 x 780, light and dark, plus a 500 px dock check.
 *
 *   node scripts/verify.mjs --exec --task mobile-shots -- node node_modules/@playwright/test/cli.js test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts mobile-chat-layout.shot
 *
 * PTAH_SHOT_DIR overrides the output directory (default .ptah/tmp/mobile-shots).
 * PTAH_SHOT_PREFIX (default "after") names the file prefix for before/after.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { visibleNewSessionTrigger } from '../support/new-session-trigger';
import type { ElectronView } from '../support/ui-driver';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/tmp/mobile-shots',
);
const PREFIX = process.env['PTAH_SHOT_PREFIX'] ?? 'after';
const png = { type: 'png', scale: 'css', animations: 'disabled' } as const;
const NARROW = { width: 390, height: 844 } as const;
const SMALL = { width: 360, height: 740 } as const;
const PHONES = [
  { width: 390, height: 844 },
  { width: 360, height: 780 },
] as const;
const TINY = { width: 320, height: 640 } as const;
const WIDE = { width: 1440, height: 900 } as const;
const AUDIT_VIEWS: readonly ElectronView[] = [
  'dashboard',
  'settings',
  'tasks',
  'marketplace',
  'thoth',
  'review-runs',
];

async function settled(page: Page): Promise<void> {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

async function setTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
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

test('captures the compact chat layout at narrow and wide widths', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(290_000);
  mkdirSync(OUT, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const resize = async (size: {
    width: number;
    height: number;
  }): Promise<void> => {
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
  await expect(
    page
      .locator('ptah-canvas-rail-board:visible')
      .first()
      .locator('[data-rail-card]'),
  ).toHaveCount(1);

  const metrics: Record<string, unknown> = {};
  // Dark last, so the audit sweep below runs in the dark theme.
  for (const theme of ['light', 'dark'] as const) {
    await resize(WIDE);
    await setTheme(page, theme);
    await settled(page);
    await page.screenshot({
      ...png,
      path: join(OUT, `${PREFIX}-chat-wide-${theme}.png`),
    });

    await resize(NARROW);
    // The wide layout opens the session details dock; at the narrow size it becomes a sheet.
    const sheet = page.locator('[data-compact-sheet]');
    if ((await sheet.count()) > 0) {
      await sheet
        .getByRole('button', { name: /close|collapse/i })
        .first()
        .click();
      await expect(sheet).toHaveCount(0);
    }
    await settled(page);
    await page.screenshot({
      ...png,
      path: join(OUT, `${PREFIX}-chat-narrow-${theme}.png`),
    });
    await resize(SMALL);
    await page.screenshot({
      ...png,
      path: join(OUT, `${PREFIX}-chat-small-${theme}.png`),
    });
    await resize(TINY);
    await page.screenshot({
      ...png,
      path: join(OUT, `${PREFIX}-chat-tiny-${theme}.png`),
    });
    await resize(NARROW);
    metrics[`narrow-${theme}`] = await page.evaluate(() => {
      const box = (selector: string) => {
        const element = document.querySelector(selector);
        const rect = element?.getBoundingClientRect();
        return rect
          ? { top: Math.round(rect.top), height: Math.round(rect.height) }
          : null;
      };
      return {
        topBar: box('[data-testid="compact-top-bar"]'),
        laneTabs: box('ptah-canvas-lane-tabs'),
        composer: box('.ptah-composer'),
        statusLine: box('.ptah-composer-status-line'),
        detailsTrigger: box('[data-details-trigger]'),
      };
    });
  }
  console.log(`mobile-chat-layout ${PREFIX} ${JSON.stringify(metrics)}`);

  // Audit sweep: other routed surfaces at the narrow size, dark theme only.
  for (const view of AUDIT_VIEWS) {
    try {
      await ui.goto(view);
      await settled(page);
      await page.screenshot({
        ...png,
        path: join(OUT, `${PREFIX}-audit-${view}-narrow.png`),
      });
    } catch (error) {
      console.log(
        `mobile-chat-layout audit ${view} skipped: ${(error as Error).message.split('\n')[0]}`,
      );
    }
  }
});

interface Box {
  left: number;
  right: number;
  width: number;
  height: number;
}

interface FoldedBarMetrics {
  viewport: number;
  card: { left: number; right: number };
  row: { clientWidth: number; scrollWidth: number };
  expand: Box;
  divider: Box;
  stop: Box & { visible: boolean };
  controls: Record<string, Box>;
}

/**
 * Stop must never be clipped by the folded bar at 320 px, with MCP, peer send
 * and a voice playback button in the row. MCP, peer send and Stop are real. The
 * playback button needs a live voice reply, which this harness cannot start, so
 * the test adds a copy of a real icon button (same classes, same compact rules)
 * to the row at the spot where the template projects it. The metrics log marks it.
 */
test('keeps Stop whole in the folded bar at 320 and 390 px', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(240_000);
  mkdirSync(OUT, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const resize = async (size: {
    width: number;
    height: number;
  }): Promise<void> => {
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
  const board = page.locator('ptah-canvas-rail-board:visible').first();
  await expect(board.locator('[data-rail-card]')).toHaveCount(1);
  const tabId = await board
    .locator('[data-rail-card]')
    .first()
    .getAttribute('data-tab-id');
  if (!tabId) throw new Error('Rail card has no data-tab-id');

  // 9999 servers connected and two that need action: the label (9999/10001) is wider than the row
  // can hold, so the chip must clip it and keep Stop whole.
  const servers = [
    ...Array.from({ length: 9999 }, (_, i) => ({
      name: `server-${i}`,
      status: 'connected',
    })),
    { name: 'broken-a', status: 'failed' },
    { name: 'broken-b', status: 'needs-auth' },
  ];
  await ui.pushEvent({
    type: 'session:mcpStatus',
    payload: { sessionId: tabId, servers, notices: [] },
  });
  // Streaming folds the composer into the one-row bar.
  await board.evaluate((host, id: string) => {
    const { ng } = window as unknown as {
      ng?: {
        getComponent(element: Element): {
          tabs: { setStatus(tabId: string, status: string): void };
        };
      };
    };
    if (!ng)
      throw new Error('Use copy-renderer-dev for Angular component access');
    ng.getComponent(host).tabs.setStatus(id, 'streaming');
  }, tabId);

  const metrics: Record<string, FoldedBarMetrics> = {};
  for (const theme of ['light', 'dark'] as const) {
    await resize(WIDE);
    await setTheme(page, theme);
    for (const size of [TINY, NARROW]) {
      await resize(size);
      const sheet = page.locator('[data-compact-sheet]');
      if ((await sheet.count()) > 0) {
        await sheet
          .getByRole('button', { name: /close|collapse/i })
          .first()
          .click();
        await expect(sheet).toHaveCount(0);
      }
      const bar = page
        .locator('[data-testid="composer-compact-bar"]:visible')
        .first();
      await expect(bar).toBeVisible();
      await expect(bar.locator('[data-testid="chat-stop-btn"]')).toBeVisible();
      await expect(bar.locator('ptah-mcp-status-chip button')).toBeVisible();
      // The label is the one under test: the chip must show the wide count.
      await expect(bar.locator('ptah-mcp-status-chip button')).toContainText(
        '9999/10001',
      );
      await expect(
        bar.locator('[data-testid="peer-session-send-trigger"]'),
      ).toBeVisible();
      // Synthetic playback button: a copy of a real icon button, placed first among the actions.
      await bar.evaluate((card) => {
        card
          .querySelectorAll('[data-testid="chat-voice-compact-pause"]')
          .forEach((n) => n.remove());
        const source = document.querySelector<HTMLElement>(
          '[data-testid="chat-live-voice-toggle"]',
        );
        const controls = card.querySelector(
          '[data-testid="composer-compact-status-controls"]',
        );
        if (!source || !controls) throw new Error('missing source or controls');
        const copy = source.cloneNode(true) as HTMLElement;
        copy.setAttribute('data-testid', 'chat-voice-compact-pause');
        copy.removeAttribute('id');
        copy.classList.add('flex-shrink-0');
        controls.before(copy);
      });
      await settled(page);
      const key = `${size.width}-${theme}`;
      metrics[key] = await bar.evaluate((card): FoldedBarMetrics => {
        const rect = (el: Element | null) => {
          const r = el?.getBoundingClientRect();
          if (!r) throw new Error('element missing');
          return r;
        };
        const row = card.querySelector('.ptah-compact-row') as HTMLElement;
        const stop = rect(card.querySelector('[data-testid="chat-stop-btn"]'));
        const cardRect = rect(card);
        // Raw values: rounding can hide a sub-pixel overlap or a 43.99 px target.
        const at = (r: DOMRect): Box => ({
          left: r.left,
          right: r.right,
          width: r.width,
          height: r.height,
        });
        const hit = document.elementFromPoint(
          stop.left + stop.width / 2,
          stop.top + stop.height / 2,
        );
        return {
          viewport: window.innerWidth,
          card: at(cardRect),
          row: { clientWidth: row.clientWidth, scrollWidth: row.scrollWidth },
          expand: at(
            rect(card.querySelector('[data-testid="composer-compact-expand"]')),
          ),
          divider: at(
            rect(
              card.querySelector(
                '[data-testid="composer-compact-stop-divider"]',
              ),
            ),
          ),
          stop: {
            ...at(stop),
            // The point at Stop's centre belongs to Stop: nothing covers or clips it.
            visible: !!hit?.closest('[data-testid="chat-stop-btn"]'),
          },
          controls: {
            playback: at(
              rect(
                card.querySelector('[data-testid="chat-voice-compact-pause"]'),
              ),
            ),
            mcp: at(rect(card.querySelector('ptah-mcp-status-chip button'))),
            peer: at(
              rect(
                card.querySelector('[data-testid="peer-session-send-trigger"]'),
              ),
            ),
          },
        };
      });
      await page.screenshot({
        ...png,
        path: join(OUT, `${PREFIX}-folded-${size.width}-${theme}.png`),
      });
    }
  }
  console.log(`mobile-chat-layout ${PREFIX} folded ${JSON.stringify(metrics)}`);
  for (const [key, m] of Object.entries(metrics)) {
    expect(m.stop.visible, `${key}: Stop is hit-testable`).toBe(true);
    expect(m.stop.right, `${key}: Stop inside the card`).toBeLessThanOrEqual(
      m.card.right,
    );
    expect(
      m.stop.right,
      `${key}: Stop inside the viewport`,
    ).toBeLessThanOrEqual(m.viewport);
    expect(
      m.row.scrollWidth,
      `${key}: row does not overflow`,
    ).toBeLessThanOrEqual(m.row.clientWidth);
    // Siblings must not overlap: MCP ends before Peer, Peer ends before Stop.
    expect(
      m.controls['mcp'].right,
      `${key}: MCP ends before Peer`,
    ).toBeLessThanOrEqual(m.controls['peer'].left);
    expect(
      m.controls['peer'].right,
      `${key}: Peer ends before Stop`,
    ).toBeLessThanOrEqual(m.stop.left);
    expect(
      m.controls['peer'].right,
      `${key}: Peer ends before the divider`,
    ).toBeLessThanOrEqual(m.divider.left);
    expect(
      m.divider.right,
      `${key}: divider ends before Stop`,
    ).toBeLessThanOrEqual(m.stop.left);
    // Touch targets: every folded button keeps at least 44 px in both axes.
    for (const [name, c] of Object.entries({
      ...m.controls,
      expand: m.expand,
      stop: m.stop,
    })) {
      expect(c.width, `${key}: ${name} width`).toBeGreaterThanOrEqual(44);
      expect(c.height, `${key}: ${name} height`).toBeGreaterThanOrEqual(44);
    }
  }
});

/**
 * Phone chrome (TASK: mobile chat header, tiles and composer): the one-row top
 * bar, the agent dock folded into the agent in view plus "+N", and the
 * composer with its options tray, at 390 x 844 and 360 x 780, both themes.
 * The session gets 24 running and finished background agents so the dock has
 * something to fold. Shots: <prefix>-phone-<width>-<theme>-{closed,tray,menu}.png.
 */
test('captures the phone header, agent dock and composer tray', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(290_000);
  mkdirSync(OUT, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const resize = async (size: {
    width: number;
    height: number;
  }): Promise<void> => {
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
  await expect(
    page
      .locator('ptah-canvas-rail-board:visible')
      .first()
      .locator('[data-rail-card]'),
  ).toHaveCount(1);

  // 24 background agents, the first 8 finished: the dock must fold them.
  const seeded = await page.evaluate(() => {
    const { ng } = window as unknown as {
      ng?: { getComponent(element: Element): unknown };
    };
    if (!ng)
      throw new Error('Use copy-renderer-dev for Angular component access');
    const hosts = Array.from(
      document.querySelectorAll('ptah-canvas-lane-tabs'),
    );
    for (const host of hosts) {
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
      if (!store) continue;
      // The roster only lists agents of the tab's own session.
      const tabs = lane.roster?.tabManager;
      const tabId = tabs?.activeTabId();
      if (!tabs || !tabId) continue;
      tabs.attachSession(tabId, '11111111-2222-4333-8444-555555555555');
      const now = Date.now();
      for (let index = 0; index < 24; index++) {
        const base = {
          toolCallId: `tc-${index}`,
          agentId: `agent${index}`,
          agentType: index % 2 ? 'Explore' : 'software-architect',
          teammateName: `agent-${index}`,
          sessionId: '11111111-2222-4333-8444-555555555555',
          timestamp: now - (30 - index) * 1000,
        };
        store.onStarted({ ...base, eventType: 'background_agent_started' });
        if (index < 8) {
          store.onCompleted({
            ...base,
            eventType: 'background_agent_completed',
            timestamp: now - (20 - index) * 1000,
          });
        }
      }
      return true;
    }
    return false;
  });
  console.log(`mobile-chat-layout ${PREFIX} seeded agents: ${seeded}`);

  const metrics: Record<string, unknown> = {};
  for (const theme of ['light', 'dark'] as const) {
    await resize(WIDE);
    await setTheme(page, theme);
    for (const size of PHONES) {
      await resize(size);
      const sheet = page.locator('[data-compact-sheet]');
      if ((await sheet.count()) > 0) {
        await sheet
          .getByRole('button', { name: /close|collapse/i })
          .first()
          .click();
        await expect(sheet).toHaveCount(0);
      }
      await settled(page);
      const tag = `${PREFIX}-phone-${size.width}-${theme}`;
      await page.screenshot({ ...png, path: join(OUT, `${tag}-closed.png`) });

      const toggle = page.locator('[data-testid="composer-options-toggle"]');
      // The baseline build has no options button (before capture).
      const hasTray = (await toggle.count()) > 0;
      if (hasTray) {
        await expect(toggle).toBeVisible();
        await toggle.click();
        await settled(page);
        await page.screenshot({ ...png, path: join(OUT, `${tag}-tray.png`) });
      }
      metrics[`${size.width}-${theme}`] = await page.evaluate(() => {
        const box = (selector: string) => {
          const element = document.querySelector(selector);
          const rect = element?.getBoundingClientRect();
          return rect
            ? {
                left: Math.round(rect.left),
                right: Math.round(rect.right),
                top: Math.round(rect.top),
                height: Math.round(rect.height),
              }
            : null;
        };
        return {
          viewport: window.innerWidth,
          pageOverflowX:
            document.documentElement.scrollWidth - window.innerWidth,
          topBar: box('[data-testid="compact-top-bar"]'),
          dockChips: document.querySelectorAll(
            'ptah-canvas-lane-tabs [role="tab"]',
          ).length,
          laneTabs: box('ptah-canvas-lane-tabs'),
          composer: box('.ptah-composer'),
          textarea: box('.ptah-composer textarea'),
          send: box('[data-testid="chat-send-btn"]'),
          toggle: box('[data-testid="composer-options-toggle"]'),
          tray: box('.ptah-composer-extras'),
        };
      });
      if (hasTray) {
        await toggle.click();
        await settled(page);
      }

      const more = page.locator('ptah-agent-dock-menu button[aria-haspopup]');
      if ((await more.count()) > 0) {
        await more.first().click();
        await page.screenshot({ ...png, path: join(OUT, `${tag}-menu.png`) });
        await page.keyboard.press('Escape');
      }
    }
  }
  console.log(`mobile-chat-layout ${PREFIX} phone ${JSON.stringify(metrics)}`);
});

/**
 * Round two checks for the phone chrome: the dock stays unfolded at a 500 px
 * viewport and folds at 390 and 360 px; a failed MCP server marks the closed
 * options button; the tray closes after a send. Shots:
 * <prefix>-r2-<width>-<theme>-{closed,tray,sent}.png.
 */
test('round two: dock line, MCP mark and tray after send', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(290_000);
  mkdirSync(OUT, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const resize = async (size: {
    width: number;
    height: number;
  }): Promise<void> => {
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
  await expect(
    page
      .locator('ptah-canvas-rail-board:visible')
      .first()
      .locator('[data-rail-card]'),
  ).toHaveCount(1);

  /** A new session with 24 agents and one failed MCP server. Wide layout only. */
  const freshSession = async (): Promise<void> => {
    await resize(WIDE);
    await (await visibleNewSessionTrigger(page)).click();
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await settled(page);
    const tabId = await page.evaluate(() => {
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
            background?: { onStarted(event: object): void };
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
          store.onStarted({
            eventType: 'background_agent_started',
            toolCallId: `${sessionId}-tc-${index}`,
            agentId: `agent${index}-${sessionId.slice(0, 4)}`,
            agentType: 'Explore',
            teammateName: `agent-${index}`,
            sessionId,
            timestamp: now - (30 - index) * 1000,
          });
        }
        return id;
      }
      return null;
    });
    if (!tabId) throw new Error('No lane tabs to seed');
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
  };

  const metrics: Record<string, unknown> = {};
  const views = [
    { width: 500, height: 900 },
    { width: 390, height: 844 },
    { width: 360, height: 780 },
  ] as const;
  for (const theme of ['light', 'dark'] as const) {
    await resize(WIDE);
    await setTheme(page, theme);
    for (const size of views) {
      await freshSession();
      await resize(size);
      const sheet = page.locator('[data-compact-sheet]');
      if ((await sheet.count()) > 0) {
        await sheet
          .getByRole('button', { name: /close|collapse/i })
          .first()
          .click();
        await expect(sheet).toHaveCount(0);
      }
      await settled(page);
      const tag = `${PREFIX}-r2-${size.width}-${theme}`;
      const mark = page.locator('[data-testid="composer-options-attention"]');
      const toggle = page.locator('[data-testid="composer-options-toggle"]');
      const row: Record<string, unknown> = {
        dockChips: await page
          .locator('ptah-canvas-lane-tabs:visible [role="tab"]')
          .count(),
        optionsToggle: await toggle.count(),
        attentionMark: await mark.count(),
        attentionLabel:
          (await toggle.count()) > 0
            ? await toggle.first().getAttribute('aria-label')
            : null,
      };
      await page.screenshot({ ...png, path: join(OUT, `${tag}-closed.png`) });
      if ((await toggle.count()) > 0) {
        await toggle.click();
        await settled(page);
        row['markWhileOpen'] = await mark.count();
        row['trayOpenBeforeSend'] = await page
          .locator('.ptah-composer-toolbar[data-options-open]')
          .count();
        await page.screenshot({ ...png, path: join(OUT, `${tag}-tray.png`) });
        await page.locator('.ptah-composer textarea').fill('hello');
        await page.locator('[data-testid="chat-send-btn"]').click();
        await settled(page);
        row['trayOpenAfterSend'] = await page
          .locator('.ptah-composer-toolbar[data-options-open]')
          .count();
        await page.screenshot({ ...png, path: join(OUT, `${tag}-sent.png`) });
      }
      metrics[`${size.width}-${theme}`] = row;
    }
  }
  console.log(`mobile-chat-layout ${PREFIX} r2 ${JSON.stringify(metrics)}`);
});
