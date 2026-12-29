/**
 * TASK_2026_2489_1790 (upstream issue #1790): before/after capture of the TASK
 * card's four-cell digest metrics grid when the "Pending you" label wraps.
 *
 * The card lives in the session-inspector dock. The dock width is driven
 * through `InspectorDockWidthStore.commit` (the same call a drag release
 * makes, reached from `CanvasInspectorDockComponent.dock`), so the task
 * section's own container width - the `@container (max-width: 380px)`
 * container, `:host { container-type: inline-size }` - can be measured and
 * driven to the two widths the issue names: 449 px (4-across) and 290 px
 * (2x2; the dock's 300 px minimum leaves a 289 px container). Nothing is
 * faked at the DOM level: the real dock renders at the real width. The
 * themes are Anubis, Anubis Light and both glass themes, picked through the
 * real theme picker.
 *
 * Data comes from mocked RPCs, not a real task folder: the session is a real
 * canvas tab with a fake Claude-SDK session id attached through
 * `TabManagerService.attachSession` (the same seam `plan-limits-rail.shot.ts`
 * documents), and `session:getOrganization` / `tasks:getDigest` answer with
 * the fixture below. `session:list` must report `organizationAvailable: true`
 * or `ChatStore.organizationAvailable()` stays false and the TASK reader
 * never resolves a link.
 *
 * Build first (coordinator, each under the verify lock):
 *   node scripts/verify.mjs --exec --task <n1> -- npx nx run ptah-electron:build-dev
 *   node scripts/verify.mjs --exec --task <n2> -- npx nx run ptah-electron:copy-renderer-dev
 * Then capture:
 *   node scripts/verify.mjs --exec --task <n3> -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts task-card-metrics.shot
 * Optional: PTAH_SHOT_DIR overrides the output directory; PTAH_SHOT_PREFIX
 * (default "after") names the file prefix for a before/after comparison.
 */
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import {
  BATCHES_FILE,
  CARRIER_FILE,
  CONTEXT_FILE,
  DECISIONS_FILE,
} from '@ptah-extension/shared';
import { test, expect } from '../support/fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/specs/TASK_2026_2489_1790/screenshots',
);
const PREFIX = process.env['PTAH_SHOT_PREFIX'] ?? 'after';
const DOCK_WIDTH_STORAGE_KEY = 'ptah.inspector-dock-width.v1';
/** A syntactically valid session id; never a real Claude-SDK session. */
const FAKE_SESSION_ID = randomUUID();
const TASK_ID = 'TASK_2026_2489_1790';
/** The task section's container widths named by the issue. */
const CONTAINER_WIDTHS = [449, 290] as const;

interface RailBoardHost {
  tabs: { attachSession(tabId: string, sessionId: string): void };
}

interface DockHost {
  dock: { readonly widthStore: { commit(width: number): void } };
}

/** One digest matching the card's ready state; mirrors the component spec fixture. */
function taskDigest() {
  return {
    task: {
      id: TASK_ID,
      folderName: TASK_ID,
      status: 'in_progress',
      title: 'Align the TASK card metrics grid when a label wraps',
      type: 'BUGFIX',
      dependsOn: [],
      duplicates: [],
      relatesTo: [],
      labels: [],
      created: null,
      updated: null,
      frontmatterValid: true,
      validationIssues: [],
    },
    truncated: false,
    truncatedReasons: [],
    entryCount: 17,
    lastModified: Date.UTC(2026, 11, 16),
    documents: [
      {
        name: CARRIER_FILE,
        kind: 'carrier',
        group: CARRIER_FILE,
        revision: 0,
        latest: true,
        openable: true,
        readable: null,
        extraction: 'none',
        size: 50,
        mtime: 0,
      },
      {
        name: CONTEXT_FILE,
        kind: 'requirements',
        group: CONTEXT_FILE,
        revision: 0,
        latest: true,
        openable: true,
        readable: null,
        extraction: 'none',
        size: 50,
        mtime: 0,
      },
      {
        name: DECISIONS_FILE,
        kind: 'decisions',
        group: DECISIONS_FILE,
        revision: 0,
        latest: true,
        openable: true,
        readable: null,
        extraction: 'none',
        size: 50,
        mtime: 0,
      },
      {
        name: BATCHES_FILE,
        kind: 'batches',
        group: BATCHES_FILE,
        revision: 0,
        latest: true,
        openable: true,
        readable: null,
        extraction: 'none',
        size: 50,
        mtime: 0,
      },
    ],
    counts: {
      carrier: 1,
      handoff: 0,
      requirements: 1,
      design: 0,
      plan: 0,
      batches: 1,
      decisions: 1,
      reviews: 0,
      reports: 0,
      other: 0,
    },
    decisions: { rows: 12, pendingUser: 2 },
    openQuestions: 3,
  };
}

/** One session organization with a primary task link; all summary fields present. */
function sessionOrganization() {
  return {
    ok: true,
    organization: {
      priority: 'normal',
      status: 'active',
      pinned: false,
      worktreePath: null,
      branch: null,
      parentSessionId: null,
      forkOfSessionId: null,
      startedBy: 'user',
      origin: 'chat',
      tasks: [
        {
          taskId: TASK_ID,
          role: 'primary',
          source: 'user',
          createdAt: 1,
          missing: false,
        },
      ],
      prLinks: [],
      childCount: 0,
      updatedAt: 1,
      todos: null,
    },
  };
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

interface CaptureTheme {
  /** File name fragment and log label. */
  readonly slug: string;
  /** Theme category tab in the picker. */
  readonly category: 'Dark' | 'Light' | 'Glass';
  /** Theme name expected on `html[data-theme]`. */
  readonly theme: string;
  /** Tile aria-label; omitted picks the category's first tile. */
  readonly tile?: string;
}

/** The two themes the issue names plus both glass themes. */
const THEMES: readonly CaptureTheme[] = [
  { slug: 'anubis', category: 'Dark', theme: 'anubis' },
  { slug: 'anubis-light', category: 'Light', theme: 'anubis-light' },
  { slug: 'glass', category: 'Glass', theme: 'ptah-glass', tile: 'Ptah Glass' },
  {
    slug: 'glass-light',
    category: 'Glass',
    theme: 'ptah-glass-light',
    tile: 'Ptah Glass Light',
  },
];

/**
 * Pick one theme through the real theme picker. The glass themes are separate
 * tiles under the Glass category; dark and light take the category's first
 * tile (Anubis / Anubis Light).
 */
async function setTheme(page: Page, target: CaptureTheme): Promise<void> {
  // A hover tooltip left over from the previous capture can cover the trigger.
  await page.mouse.move(0, 0);
  await page.getByRole('button', { name: 'Change theme' }).click();
  await page.getByRole('tab', { name: target.category, exact: true }).click();
  const tile = target.tile
    ? page.locator(`button.theme-tile[aria-label="${target.tile}"]:visible`)
    : page.locator('button.theme-tile:visible').first();
  await tile.click();
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveAttribute(
    'data-theme',
    target.theme,
  );
}

/**
 * Drive the real dock width through `InspectorDockWidthStore.commit`, the
 * same call a drag release or key step makes. The controller's drag draft is
 * a `linkedSignal` that resets when the dock slot re-renders (a glass theme
 * switch does), so a committed width is what survives to the capture.
 */
async function setDockWidth(page: Page, width: number): Promise<void> {
  await page
    .locator('ptah-canvas-inspector-dock')
    .first()
    .evaluate((host, px) => {
      const ng = (
        window as unknown as {
          ng?: { getComponent(el: Element): DockHost };
        }
      ).ng;
      if (!ng) {
        throw new Error(
          'Angular debug API (ng.getComponent) is missing; run copy-renderer-dev',
        );
      }
      ng.getComponent(host).dock.widthStore.commit(px);
    }, width);
  await page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );
}

test('captures the TASK card metrics grid at 449px and 290px in four themes', async ({
  ui,
  mainWindow: page,
  electronApp,
}) => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  // The dock is capped by the window width minus the tile area's 360 px
  // floor; a 1200 px window clamps the 449 px target in the Anubis themes.
  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(1600, 1000);
  });
  await ui.mockRpc({
    'session:list': {
      sessions: [],
      total: 0,
      hasMore: false,
      organizationAvailable: true,
    },
    'session:getOrganization': sessionOrganization(),
    'tasks:getDigest': { digest: taskDigest() },
  });
  await ui.prepare();

  // A known dock width at boot keeps the first open deterministic; the width
  // is then driven through `dock.preview` for each capture.
  await page.evaluate(
    ({ key, width }: { key: string; width: string }) =>
      localStorage.setItem(key, width),
    { key: DOCK_WIDTH_STORAGE_KEY, width: '480' },
  );
  await page.evaluate(() => location.reload());
  await page.locator('ptah-electron-shell').waitFor({ state: 'visible' });

  await ui.goto('canvas');
  await page.locator('[data-testid="canvas-hero-new-session"]').click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  const railBoard = page.locator('ptah-canvas-rail-board:visible').first();
  const railCards = railBoard.locator('ptah-canvas-rail [data-rail-card]');
  await expect(railCards).toHaveCount(1);
  const tabId = await railCards.first().getAttribute('data-tab-id');
  if (!tabId) throw new Error('Rail card has no data-tab-id');

  // Force the fake Claude-SDK session id onto the tab: the TASK reader resolves
  // its organization by `tab.claudeSessionId`, and this harness cannot run a
  // real agent turn.
  await railBoard.evaluate(
    (host, args: { tabId: string; sessionId: string }) => {
      const { ng } = window as unknown as {
        ng?: { getComponent(element: Element): RailBoardHost };
      };
      if (!ng)
        throw new Error('Use copy-renderer-dev for Angular component access');
      ng.getComponent(host).tabs.attachSession(args.tabId, args.sessionId);
    },
    { tabId, sessionId: FAKE_SESSION_ID },
  );

  // At a wide window the inspector may already be docked; the compact rail's
  // expand button only exists while it is not.
  const expand = railBoard.locator(
    '[data-inspector-rail] [data-inspector-expand]',
  );
  if (await expand.count()) await expand.click();
  const dock = railBoard.locator('[data-inspector-dock]');
  await expect(dock).toBeVisible();
  const section = dock.locator('ptah-inspector-task-section');
  await expect(section).toBeVisible({ timeout: 15_000 });
  await expect(
    section.locator('[data-testid="task-stat-pending"]'),
  ).toBeVisible({
    timeout: 15_000,
  });
  const statsWell = section.locator('.task-stats').locator('..');

  for (const target of CONTAINER_WIDTHS) {
    // Dock width -> task section width is a linear offset; converge in a few
    // steps so the container is exactly the width named by the issue.
    let dockWidth = target;
    for (let attempt = 0; attempt < 4; attempt++) {
      await setDockWidth(page, dockWidth);
      const measured = await section.evaluate((el) => el.clientWidth);
      if (measured === target) break;
      dockWidth += target - measured;
    }
    const containerWidth = await section.evaluate((el) => el.clientWidth);
    console.log(
      `task-card width settled: target=${target} container=${containerWidth}`,
    );

    for (const theme of THEMES) {
      await setTheme(page, theme);
      await settled(page);
      const measured = await section.evaluate((el) => el.clientWidth);
      const columns = await section
        .locator('.task-stats')
        .evaluate(
          (el) => getComputedStyle(el).gridTemplateColumns.split(' ').length,
        );
      const cells = await section.locator('.task-stat').evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          const label = el.querySelector<HTMLElement>('span:nth-child(2)');
          const value = el.querySelector<HTMLElement>('.tabular-nums');
          return {
            x: Math.round(r.left),
            width: Math.round(r.width),
            labelHeight: label
              ? Math.round(label.getBoundingClientRect().height)
              : null,
            valueTop: value
              ? Math.round(value.getBoundingClientRect().top)
              : null,
          };
        }),
      );
      console.log(
        `task-card target=${target} container=${measured} columns=${columns} theme=${theme.slug} cells=${JSON.stringify(cells)}`,
      );
      const suffix = `${target}-${theme.slug}`;
      await statsWell.screenshot({
        path: join(OUT, `${PREFIX}-task-stats-${suffix}.png`),
        animations: 'disabled',
      });
      await section.screenshot({
        path: join(OUT, `${PREFIX}-task-card-${suffix}.png`),
        animations: 'disabled',
      });
    }
  }
});
