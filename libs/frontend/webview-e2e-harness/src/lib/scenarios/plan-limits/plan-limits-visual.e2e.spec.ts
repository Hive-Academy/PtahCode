/**
 * Visual capture for TASK_2026_596 (Phase 6 visual review): the session stats
 * inspector with plan-limit and lane tiles, and the dashboard provider account
 * card, through the REAL ptah-extension-webview bundle in `anubis` and
 * `anubis-light` at 280, 360 and 440 px.
 *
 * Run (cwd libs/frontend/webview-e2e-harness; needs
 * dist/apps/ptah-extension-webview built from the tree under review):
 *   SHOT_DIR=<abs dir> npx playwright test --config=playwright.config.ts \
 *     plan-limits-visual --workers=2
 *
 * Files are named `<surface>-<state>-<theme>-<width>.png`. The clock is fixed
 * at {@link NOW} and the zone at {@link TIME_ZONE}, so every reset time and
 * "in 3h 10m" text is the same on every run.
 *
 * Flow per theme and width: boot on the pop-out session path, which loads one
 * session through `session:load` + `chat:resume` (two restored lane runs);
 * push three live lane runs over `agent-monitor:*`; capture the restored
 * cards, which include the configured Ollama Cloud account but no card for
 * the unused Grok account; then capture the inspector's
 * "Near" alert from the `provider:getPlanLimits` answer; push one
 * `planLimits:changed` (the session moves to Opus, whose weekly window is at
 * its limit) and capture the "At limit" alert; open one plan
 * tile and one lane tile. Last, the next `provider:getPlanLimits` pull fails
 * while the snapshot is held: the inspector and dashboard card each show the
 * neutral "Refresh failed — showing last observed data" notice
 * (`*-refresh-failed-*`).
 */
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../../test-fixtures';
import { installPostMessageBridge } from '../../postmessage-bridge';
import { installCspStub } from '../../csp-stub';
import { installRpcAutoResponder } from '../marketplace/marketplace.fixtures';
import {
  DASHBOARD_SNAPSHOT,
  LIVE_LANE_MESSAGES,
  LOCALE,
  NOW,
  PULL_TRIGGER_MESSAGE,
  PUSHED_SNAPSHOT,
  RPC_SNAPSHOT,
  TIME_ZONE,
  installTheme,
  installWorkspaceHost,
  planLimitsFixtures,
  type PlanLimitsRpcControl,
} from './plan-limits.fixtures';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOT_DIR =
  process.env['SHOT_DIR'] ??
  resolve(
    HERE,
    '../../../../../../../.ptah/specs/TASK_2026_596_0a19/screenshots',
  );

const WIDTHS = [280, 360, 440] as const;
const HEIGHT = 900;
const THEMES = ['anubis', 'anubis-light'] as const;

test.use({ useAppBuild: true, timezoneId: TIME_ZONE, locale: LOCALE });

test.beforeAll(() => {
  mkdirSync(SHOT_DIR, { recursive: true });
});

function shotPath(
  surface: string,
  state: string,
  theme: string,
  width: number,
): string {
  return join(SHOT_DIR, `${surface}-${state}-${theme}-${width}.png`);
}

/**
 * Grows the viewport until `target` fits below its scroll container's top.
 * Both surfaces live in an inner scroll container, so an element screenshot
 * of anything taller than the viewport is clipped blank at the bottom. Width
 * never changes, so the layout under review is the same; only the height
 * grows, never shrinks.
 */
async function fitViewportHeight(
  page: Page,
  target: Locator,
  width: number,
): Promise<void> {
  const needed = await target.evaluate((el) => {
    let scrolled = 0;
    for (let p = el.parentElement; p; p = p.parentElement)
      scrolled += p.scrollTop;
    const rect = el.getBoundingClientRect();
    return Math.ceil(rect.top + scrolled + rect.height + 48);
  });
  const current = page.viewportSize()?.height ?? HEIGHT;
  if (needed > current) await page.setViewportSize({ width, height: needed });
}

async function capture(target: Locator, path: string): Promise<void> {
  await target.screenshot({ path, animations: 'disabled' });
}

/** Common page setup: fixed clock, CSP stub, bridge, theme. */
async function preparePage(page: Page, theme: string, width: number) {
  await page.setViewportSize({ width, height: HEIGHT });
  await page.clock.setFixedTime(new Date(NOW));
  await installCspStub(page);
  const bridge = await installPostMessageBridge(page);
  await installTheme(page, theme);
  return bridge;
}

test.describe('plan limits > session inspector', () => {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      test(`session inspector ${theme} ${width}`, async ({
        page,
        fixtureServer,
      }) => {
        const bridge = await preparePage(page, theme, width);
        await installWorkspaceHost(page, 'chat');
        const rpc: PlanLimitsRpcControl = { failPulls: false };
        await installRpcAutoResponder(
          page,
          planLimitsFixtures(RPC_SNAPSHOT, rpc),
        );
        await page.goto(fixtureServer.url);

        // The session loads through session:load + chat:resume into the Rail
        // board's focused pane (`ptah-canvas-focus-area`, rendered only for a
        // visible board); the main panel's own chat view stays mounted but hidden.
        const tile = page.locator('ptah-canvas-focus-area');
        const board = page.locator('ptah-canvas-rail-board:visible').first();
        const inspectorExpand = board.locator(
          '[data-inspector-rail] [data-inspector-expand]',
        );

        for (const message of LIVE_LANE_MESSAGES) {
          await bridge.inject(message);
        }
        // Restored and live runs auto-open the agent panel, which overlays
        // the whole tile at these widths. Close it as a user would.
        const agentPanel = tile.locator('ptah-agent-monitor-panel');
        await agentPanel.locator('button[aria-label="Close panel"]').click();
        // ChatView keeps the panel host mounted so its sidebar tab can reopen it;
        // closing collapses the panel's inner surface instead of hiding the host.
        await expect(agentPanel.locator('aside')).toHaveClass(/\bw-0\b/);

        // The sidebar's compact rail renders only while the sidebar is closed.
        // In a compact (phone-size) window the rail is replaced by the
        // "Session details" opener of the focused pane.
        if (await inspectorExpand.isVisible()) {
          await inspectorExpand.click();
        } else {
          const detailsOpener = board.locator('[data-details-trigger]').first();
          if (await detailsOpener.isVisible()) {
            await detailsOpener.click();
          }
        }
        const inspector = board
          .locator('ptah-session-inspector:visible')
          .first();
        const stats = inspector.locator(
          '[data-testid="inspector-session-stats"]',
        );
        const limits = inspector.locator('ptah-inspector-limits-lanes');
        await expect(stats).toBeVisible({ timeout: 15_000 });

        // (a) RPC snapshot: Sonnet session, 5-hour window at 94%. The Plan
        // limits section owns the notice; the stats show no plan-limit row.
        //
        // TASK_2026_2492 (V2 "Dials"): the section is one tile (cell) per
        // provider, with one ring dial (gauge) per limit window. The gauge
        // carries the bare number, so the percent is read from the
        // accessible name, which states it in words.
        const cluster = (id: string) =>
          limits.locator(
            `[data-testid="limit-cell"][data-provider-id="${id}"]`,
          );
        const sessionCluster = cluster('session-provider');
        const chip = (windowKey: string) =>
          limits.locator(
            `[data-testid="limit-gauge"][data-window-key="${windowKey}"]`,
          );
        const planTile = (windowKey: string) => chip(windowKey).first();
        await expect(sessionCluster.locator('.cell-name')).toBeVisible();
        await expect(planTile('five_hour')).toHaveAttribute(
          'aria-label',
          /94 percent used/,
        );
        await expect(planTile('five_hour')).toContainText('94');
        await expect(stats).not.toContainText('5-hour');
        const providerRows = limits.locator('[data-testid="limit-cell"]');
        const providerRow = (cli: string) => cluster(`provider:${cli}`);
        await expect(providerRows).toHaveCount(7);
        await expect(providerRow('codex')).toContainText('38');
        // A provider with no plan window still reports what it does know.
        // The digest is its whole reading, so it rides on the provider's own
        // row and never degrades to "No source".
        const opencodeUsage = providerRow('opencode').locator(
          '[data-testid="limit-usage"]',
        );
        await expect(opencodeUsage).toHaveText(/^Usage only · /);
        await expect(providerRow('opencode')).not.toContainText('No source');
        await expect(
          providerRow('opencode').locator(
            '[data-testid="limit-gauge"][data-window-key]',
          ),
        ).toHaveCount(0);
        await expect(limits).toContainText('Usage not tracked');
        const cloud = limits.locator(
          '[data-testid="limit-cell"][data-provider-id^="provider:owner:ollama-cloud#"]',
        );
        await expect(cloud).toContainText('40');
        // No run of this chat binds the Grok owner and it has no plan reading,
        // so it gets no card (Analytics still lists it with its reason).
        await expect(
          limits.locator(
            '[data-testid="limit-cell"][data-provider-id^="provider:owner:grok#"]',
          ),
        ).toHaveCount(0);
        await expect(limits).not.toContainText(
          'Grok does not report plan limits.',
        );
        // The restored cards, including the two that this task brings back.
        await fitViewportHeight(page, limits, width);
        await capture(
          limits,
          shotPath('session-inspector', 'restored', theme, width),
        );
        await page.setViewportSize({ width, height: HEIGHT });
        // A multi-account provider's notice ("Multiple accounts") is the
        // reason line under the grid, visible whether or not the cell is
        // open; opening the cell additionally lists each account's own
        // window reading. Open it, read both, then close it again.
        const ptahCli = providerRow('ptah-cli');
        const ptahCliDisclose = ptahCli.locator(
          '[data-testid="limit-cell-disclose"]',
        );
        await expect(
          limits.locator(
            '[data-testid="limits-dials-reason"][data-provider-id="provider:ptah-cli"]',
          ),
        ).toContainText('Multiple accounts');
        await ptahCliDisclose.click();
        await expect(
          ptahCli.locator('[data-testid="limit-detail"]'),
        ).toBeVisible();
        await expect(
          ptahCli.locator('[data-testid="limit-detail-owner"]').first(),
        ).toBeVisible();
        await fitViewportHeight(page, limits, width);
        await capture(
          limits,
          shotPath('session-limits', 'ledger-open', theme, width),
        );
        await page.setViewportSize({ width, height: HEIGHT });
        await ptahCliDisclose.click();
        await expect(
          ptahCli.locator('[data-testid="limit-detail"]'),
        ).toBeHidden();
        await capture(
          stats,
          shotPath('session-inspector', 'near', theme, width),
        );

        // Push path: one planLimits:changed replaces the snapshot.
        await bridge.inject({
          type: 'planLimits:changed',
          payload: PUSHED_SNAPSHOT,
        });
        await expect(planTile('weekly_model:opus')).toBeVisible();
        await capture(
          stats,
          shotPath('session-inspector', 'at-limit', theme, width),
        );
        await capture(tile, shotPath('chat-tile', 'at-limit', theme, width));

        // (b) Session plan gauges and one cell per CLI family.
        const planTiles = sessionCluster.locator('[data-testid="limit-gauge"]');
        await expect(providerRows).toHaveCount(7);
        await expect(planTiles.first()).toBeVisible();
        await expect(providerRow('ptah-cli')).toBeVisible();
        const agents = inspector.locator('ptah-inspector-agents-section');
        await expect(
          agents.locator('[data-testid="agents-count"]'),
        ).toContainText(/\d+ CLI/);
        await fitViewportHeight(page, limits, width);
        await capture(
          limits,
          shotPath('session-limits', 'all-tiles', theme, width),
        );

        // (c) The Opus limit is visible in the compact plan list; inspect the Codex review run in AGENTS.
        const opusTile = planTile('weekly_model:opus');
        await expect(opusTile).toBeVisible();
        // The gauge shows the bare number; the accessible name says the state.
        await expect(opusTile).toContainText('100');
        await expect(opusTile).toHaveAttribute('aria-label', /limit reached/);

        const reviewRow = agents
          .locator('[data-agent-key]')
          .filter({ hasText: 'Codex' })
          .filter({ hasText: 'review' });
        await expect(
          reviewRow.locator('[data-testid="agent-row-tokens"]'),
        ).toContainText('10.1k');

        await fitViewportHeight(page, limits, width);
        await capture(
          limits,
          shotPath('session-limits', 'compact-at-limit', theme, width),
        );
        await capture(
          opusTile,
          shotPath('plan-tile', 'at-limit', theme, width),
        );
        await capture(agents, shotPath('lane-tile', 'review', theme, width));

        // (d) A failed pull while the pushed snapshot is held. A run on a new
        // owner widens this surface's scope, so the store pulls once more.
        const refreshNotice = limits.locator(
          '[data-testid="limits-refresh-failed"]',
        );
        await expect(refreshNotice).toHaveCount(0);
        rpc.failPulls = true;
        await bridge.inject(PULL_TRIGGER_MESSAGE);
        await expect(refreshNotice).toHaveAttribute('role', 'status');
        await expect(refreshNotice).toContainText(
          'Refresh failed — showing last observed data',
        );
        await expect(planTile('weekly_model:opus')).toBeVisible();
        await expect(refreshNotice).toBeVisible();
        await capture(
          limits,
          shotPath('session-limits', 'refresh-failed', theme, width),
        );
      });
    }
  }
});

test.describe('plan limits > dashboard plan limits panel', () => {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      test(`plan limits panel ${theme} ${width}`, async ({
        page,
        fixtureServer,
      }) => {
        await preparePage(page, theme, width);
        await installWorkspaceHost(page, 'analytics');
        const rpc: PlanLimitsRpcControl = { failPulls: false };
        await installRpcAutoResponder(
          page,
          planLimitsFixtures(DASHBOARD_SNAPSHOT, rpc),
        );
        await page.goto(fixtureServer.url);

        const card = page.locator('ptah-plan-limits-panel');
        // Every owner renders once: a compact limit card when it has a
        // reading (the selected provider first), else a chip.
        const tiles = card.locator(
          '[data-testid="provider-limit-card"], [data-testid="provider-limit-chip"]',
        );
        await expect(tiles).toHaveCount(DASHBOARD_SNAPSHOT.owners.length, {
          timeout: 15_000,
        });
        await expect(
          card.getByText('a retry delay, not a plan reset', { exact: false }),
        ).toBeVisible();
        await fitViewportHeight(page, card, width);
        await capture(card, shotPath('dashboard-card', 'owners', theme, width));

        // A failed Refresh keeps every tile and says so, neutrally.
        const refreshNotice = card.locator('[data-testid="refresh-failed"]');
        await expect(refreshNotice).toHaveCount(0);
        rpc.failPulls = true;
        // The one page-toolbar Refresh reloads usage and plan limits.
        await page.locator('[data-testid="dashboard-refresh"]').click();
        await expect(refreshNotice.getByRole('status')).toBeVisible();
        await expect(refreshNotice).toContainText(
          'Refresh failed — showing last observed data',
        );
        await expect(tiles).toHaveCount(DASHBOARD_SNAPSHOT.owners.length);
        await fitViewportHeight(page, card, width);
        await capture(
          card,
          shotPath('dashboard-card', 'refresh-failed', theme, width),
        );
      });
    }
  }
});
