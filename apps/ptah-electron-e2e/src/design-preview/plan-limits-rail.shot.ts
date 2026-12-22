/**
 * TASK_2026_2482_d8c6 visual review: the Orchestra Canvas rail's docked
 * session-details inspector (`ptah-inspector-limits-lanes`) at the 360px dock
 * width, dark and light, across the same six owner states as
 * `plan-limits-cards.shot.ts`.
 *
 * TASK_2026_2492 replaced the per-provider dense card with concept B
 * "Dials" (`ptah-inspector-limits-dials`): one cell per provider, one ring
 * per limit window, and a disclosure per cell.
 *
 * The inspector's docked width comes from `InspectorDockWidthStore`
 * (`inspector-dock-width.store.ts`), a root-provided service that reads
 * `localStorage['ptah.inspector-dock-width.v1']` once, in its constructor,
 * at Angular bootstrap. Setting that key after boot has no effect on an
 * already-running app (no same-document storage event), so this test writes
 * the key, then reloads the renderer — the same `webContents.reload()` /
 * `waitFor('ptah-electron-shell')` sequence `UiDriver.prepare()` already
 * uses — so the store re-reads the key as the clamped width is the one that
 * applies when the dock first opens. `INSPECTOR_MIN_WIDTH`/`MAX` are 300/560
 * (`inspector-dock-width.ts`), so 360 is a real, in-range width, not a
 * synthetic viewport override.
 *
 * FORMER BLOCKER, now worked around: a freshly created canvas session has no
 * `TabState.claudeSessionId` until its first real Claude-SDK turn completes
 * (`injectSessionStatsSource`'s `sessionId: () => sources.focusedTab()
 * ?.claudeSessionId ?? null`, wired from `canvas-inspector-dock.component.ts`
 * `injectCanvasInspectorDockState`); `session-stats-source.ts`'s `limits`
 * computed returns `null` whenever `!sessionId`, so `@if (s?.limits; as
 * limits)` in `session-inspector.component.html` never rendered
 * `ptah-inspector-limits-lanes` for an idle, never-run session, independent
 * of whether `provider:getPlanLimits` is mocked — this harness has no CLI
 * binary to run a real agent turn.
 *
 * Worked around the same way `command-center-nodes.fixtures.ts`'s
 * `seedNodes` already reaches component state in dev mode: the renderer
 * exposes `window.ng.getComponent(element)`. The rail card's host element
 * carries `[attr.data-tab-id]` (`canvas-rail-card.component.ts:89`), and
 * `CanvasRailBoardComponent` (host selector `ptah-canvas-rail-board`) holds
 * `private readonly tabs = inject(TabManagerService)`
 * (`canvas-rail-board.component.ts:348`) — a TypeScript-only `private` with
 * no runtime enforcement, so it is a plain JS property reachable from
 * `page.evaluate`. `TabManagerService` is root-provided
 * (`tab-manager.service.ts:234`), so the same singleton backs every reader
 * of `claudeSessionId` in the app (`canvas-focus-area.component.ts:65`,
 * `canvas-rail-board.component.ts:374`, `canvas-inspector-dock.
 * component.ts:64`). Its public `attachSession(tabId, sessionId)`
 * (`tab-manager.service.ts:2322`) sets `claudeSessionId` and is exactly the
 * seam `command-center-nodes.fixtures.ts` already uses for the same reason.
 * `sessionId` must satisfy `SessionId.from`'s `UUID_REGEX`
 * (`branded.types.ts:42-43,87-92`) or `attachSession` throws, hence
 * `randomUUID()` below rather than a readable label.
 *
 * A second, less obvious requirement: the rail's PLAN LIMITS section is not
 * a flat list of every provider owner (that is the Analytics grid). It
 * renders exactly one "session" tile, resolved from
 * `PlanLimitsSnapshot.sessionOwners[sessionId].ownerKey`
 * (`plan-limits.store.ts:263-268` `sessionOwner()`, consumed by
 * `session-stats-source.ts:287-306`'s `limits` computed), plus any lane-run
 * tiles from sub-agent executions (none exist for a session with no real
 * turn — see `InspectorLimitsLanesComponent.providers`,
 * `inspector-limits-lanes.component.ts:33-56`). So reusing
 * `fiveStateSnapshot`'s six owners verbatim (per the task's instruction not
 * to invent new fixture data) needs one capture per owner, each binding the
 * fake session id to that owner's key via the new
 * `fiveStateSnapshotForSession` helper added to `plan-limits-cards.
 * fixtures.ts` — not one capture showing all six at once, since the rail
 * cannot show all six simultaneously for a single session.
 * `sessionPlan()` (`plan-limit-tiles.ts:71-131`) always emits at least a
 * status tile via `statusTiles(...)` even for a windowless owner (usage-
 * only, no-source, missing-key), so every one of the six states is
 * expected to produce a non-empty session tile, including the three
 * window-bearing owners.
 *
 * Build first (coordinator, each under the verify lock):
 *   node scripts/verify.mjs --exec --task <n1> -- nx run ptah-electron:build-dev
 *   node scripts/verify.mjs --exec --task <n2> -- nx run ptah-electron:copy-renderer-dev
 * Then capture:
 *   node scripts/verify.mjs --exec --task <n3> -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts plan-limits-rail.shot
 * Optional: PTAH_SHOT_DIR overrides the output directory; PTAH_SHOT_PREFIX
 * (default "after") names the file prefix for a before/after comparison;
 * PTAH_SHOT_WIDTH (default 360) sets the dock width, from 300 to 560.
 */
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { PREVIEW_STATE_OWNERS, fiveStateSnapshotForSession, nearLimitOwner } from './plan-limits-cards.fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/specs/TASK_2026_2482_d8c6/screenshots',
);
const PREFIX = process.env['PTAH_SHOT_PREFIX'] ?? 'after';
const DOCK_WIDTH = Number(process.env['PTAH_SHOT_WIDTH'] ?? 360);
const DOCK_WIDTH_STORAGE_KEY = 'ptah.inspector-dock-width.v1';
/** A syntactically valid session id (see header comment); never a real Claude-SDK session. */
const FAKE_SESSION_ID = randomUUID();
const SESSION_LABELS = {
  'codex:pro': 'Codex Pro',
  'anthropic:max': 'Claude',
  'codex-api:key': 'Codex (API)',
  'grok:cli': 'Grok',
  'gemini:nokey': 'Antigravity (API)',
  'antigravity:7855': 'Antigravity',
} as const;

interface RailBoardHost {
  tabs: { attachSession(tabId: string, sessionId: string): void };
}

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
    // `ptah-tooltip-panel` carries no `pointer-events: none`, so a tooltip
    // left open under the pointer swallows the next click. Park the pointer
    // in a dead corner and wait for every panel to close before clicking.
    await page.mouse.move(2, 2);
    await expect(page.locator('ptah-tooltip-panel')).toHaveCount(0, {
      timeout: 5_000,
    });
    await page.getByRole('button', { name: 'Change theme' }).click();
    await page
      .getByRole('tab', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true })
      .click();
    if ((await page.locator('html').getAttribute('data-theme-mode')) !== theme) {
      await page
        .getByRole('tabpanel', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true })
        .getByRole('button')
        .first()
        .click();
    }
    await page.keyboard.press('Escape');
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme-mode', theme);
}

/** Three cards: the families card and the card with a request count each take a full row. */
const STATES = [
  ...PREVIEW_STATE_OWNERS.map((state) => ({ ...state, threeCards: false })),
  { key: 'antigravity:7855', slug: 'three-cards', threeCards: true },
] as const;

for (const state of STATES) {
  test(`captures the rail session-details dock, ${state.slug} state, both themes at ${DOCK_WIDTH}px`, async ({
    ui,
    mainWindow: page,
  }) => {
    test.setTimeout(300_000);
    mkdirSync(OUT, { recursive: true });
    const now = Date.now();
    await ui.mockRpc({
      'workspace:getInfo': {
        folders: ['C:\\demo-workspace'],
        root: 'C:\\demo-workspace',
        activeFolder: 'C:\\demo-workspace',
        name: 'demo-workspace',
      },
      'provider:getPlanLimits': fiveStateSnapshotForSession(
        now, FAKE_SESSION_ID, state.key, state.threeCards ? [nearLimitOwner(now)] : [],
      ),
    });
    await ui.prepare();

    // Commit the dock width, then reload so InspectorDockWidthStore's
    // constructor re-reads it before any session or dock exists.
    await page.evaluate(
      ({ key, width }: { key: string; width: string }) => {
        localStorage.setItem(key, width);
        localStorage.removeItem('ptah.inspector-limit-view.v1');
      },
      { key: DOCK_WIDTH_STORAGE_KEY, width: String(DOCK_WIDTH) },
    );
    await page.evaluate(() => location.reload());
    await page.locator('ptah-electron-shell').waitFor({ state: 'visible' });

    // The rail's PLAN LIMITS section only renders once the app-wide
    // `PlanLimitsStore` has a cached snapshot (`session-stats-source.ts`:
    // `limits = computed(() => ... if (!sessionId || !limitsSnapshot) return null`).
    // The Dashboard route is confirmed (plan-limits-cards.shot.ts) to trigger
    // that store's fetch on mount; visiting it once primes the singleton store
    // before the rail session even exists, since the store outlives route
    // navigation.
    await ui.goto('dashboard');
    await expect(page.locator('ptah-plan-limits-panel')).toBeVisible();

    await ui.goto('canvas');
    await page.locator('[data-testid="canvas-hero-new-session"]').click();
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    const railBoard = page.locator('ptah-canvas-rail-board:visible').first();
    const railCards = railBoard.locator('ptah-canvas-rail [data-rail-card]');
    await expect(railCards).toHaveCount(1);
    const tabId = await railCards.first().getAttribute('data-tab-id');
    if (!tabId) throw new Error('Rail card has no data-tab-id');

    // Force the fake Claude-SDK session id onto the tab — see header
    // comment for why a real agent turn cannot be run in this harness.
    await railBoard.evaluate(
      (host, args: { tabId: string; sessionId: string }) => {
        const { ng } = window as unknown as {
          ng?: { getComponent(element: Element): RailBoardHost };
        };
        if (!ng) throw new Error('Use copy-renderer-dev for Angular component access');
        ng.getComponent(host).tabs.attachSession(args.tabId, args.sessionId);
      },
      { tabId, sessionId: FAKE_SESSION_ID },
    );

    const sidebarRail = railBoard.locator('[data-inspector-rail]');
    await sidebarRail.locator('[data-inspector-expand]').click();
    const dock = railBoard.locator('[data-inspector-dock]');
    await expect(dock).toBeVisible();
    const limits = dock.locator('ptah-inspector-limits-lanes');
    await expect(limits).toBeVisible({ timeout: 15_000 });
    const sessionCell = limits.locator('[data-testid="limit-cell"][data-provider-id="session-provider"]');
    const toggle = limits.getByTestId('limits-view-toggle');

    for (const theme of ['dark', 'light'] as const) {
      await setTheme(page, theme);
      await settled(page);
      await expect(sessionCell).toBeVisible();
      await expect(
        sessionCell.getByTestId('limit-cell-name').getByText(SESSION_LABELS[state.key], { exact: true }),
      ).toBeVisible();
      const box = await dock.boundingBox();
      console.log(
        `plan-limits-rail ${state.slug} ${theme} dock-width=${Math.round(box?.width ?? 0)} (target ${DOCK_WIDTH})`,
      );
      await dock.screenshot({
        path: join(OUT, `${PREFIX}-rail-dense-${state.slug}-${theme}.png`),
        animations: 'disabled',
      });
      await toggle.getByRole('button', { name: 'Bars', exact: true }).click();
      await expect(limits.getByTestId('limits-ledger')).toBeVisible();
      await page.mouse.move(2, 2);
      await settled(page);
      await dock.screenshot({
        path: join(OUT, `${PREFIX}-rail-ledger-${state.slug}-${theme}.png`),
        animations: 'disabled',
      });

      // TASK_2026_2537_175d comparison crops: the PLAN LIMITS section alone,
      // Bars and Dials, with the session provider's detail closed and open.
      const section = async (name: string): Promise<void> => {
        // A click leaves focus on the disclosure, and focus opens its tooltip.
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.mouse.move(2, 2);
        await settled(page);
        await limits.screenshot({
          path: join(OUT, `${PREFIX}-limits-${name}-${state.slug}-${theme}.jpeg`),
          type: 'jpeg',
          quality: 82,
          animations: 'disabled',
        });
      };
      const ledgerProvider = limits.locator(
        '[data-testid="limit-provider"][data-provider-id="session-provider"]',
      );
      await section('bars-closed');
      await ledgerProvider.getByTestId('limit-cell-disclose').click();
      await expect(ledgerProvider.getByTestId('limit-detail')).toBeVisible();
      await section('bars-open');
      await ledgerProvider.getByTestId('limit-cell-disclose').click();
      await expect(ledgerProvider.getByTestId('limit-detail')).toBeHidden();

      await toggle.getByRole('button', { name: 'Dials', exact: true }).click();
      await expect(sessionCell).toBeVisible();
      await section('dials-closed');
      // An open panel must not resize or move the neighbor cell.
      const neighborBox = () =>
        limits.getByTestId('limits-dials').evaluate((grid) => {
          const origin = grid.getBoundingClientRect();
          // The no-source state has one cell, so its list is empty.
          return [...grid.querySelectorAll('[data-testid="limit-cell"] > .cell')].slice(1).map((cell) => {
            const rect = cell.getBoundingClientRect();
            return [rect.x - origin.x, rect.y - origin.y, rect.width, rect.height].map(Math.round);
          });
        });
      const closedNeighbor = await neighborBox();
      await sessionCell.getByTestId('limit-cell-disclose').click();
      await expect(sessionCell.getByTestId('limit-detail')).toBeVisible();
      await section('dials-open');
      const openNeighbor = await neighborBox();
      // The second card shares the row: same place, same size. A later card
      // can move down with its row, but it keeps its size.
      // A wide session card has no neighbor in its row (its top is 0 in the grid).
      if (closedNeighbor[0]?.[1] === 0) expect(openNeighbor[0]).toEqual(closedNeighbor[0]);
      expect(openNeighbor.map((box) => box.slice(2))).toEqual(closedNeighbor.map((box) => box.slice(2)));
      await sessionCell.getByTestId('limit-cell-disclose').click();
      await expect(sessionCell.getByTestId('limit-detail')).toBeHidden();
    }
  });
}
