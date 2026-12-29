/**
 * Visual gate for the compact chat layout (TASK_2026_2643_ff4c).
 *
 * Captures the Orchestra Canvas with one session, in Electron, at a narrow
 * viewport (390 x 844) and a wide viewport (1440 x 900), dark and light.
 * A second test folds the composer at 320 and 390 px and measures Stop.
 * The narrow shots show the one-row header, the compact composer and the
 * status line. The audit sweep takes a 390 px shot of the other routed
 * surfaces. RPC is mocked as in `plan-limits-rail.shot.ts`.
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
