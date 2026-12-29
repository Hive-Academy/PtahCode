/**
 * TASK_2026_2492 visual review: the TASK section of the rail's docked session
 * inspector (`ptah-inspector-task-section`) at the 360px dock width, dark and
 * light, for one linked task.
 *
 * Why this file exists: no design-preview scenario rendered a linked task, so
 * the compact TASK row of TASK_2026_2492 had unit and markup tests only and no
 * capture. The user asked for a before-and-after of BOTH sidebar sections, and
 * a comparison needs a scenario that runs on `origin/main` as well. This file
 * therefore uses nothing the new components added: it stubs the two reads the
 * section makes and screenshots the component by its selector, which both
 * revisions share.
 *
 * The section reads a linked task in two steps
 * (`session-task-reader.ts`, `session-organization-cache.store.ts`):
 *   1. `session:getOrganization` gives the session's task links; the lead link
 *      is the `primary` one.
 *   2. `tasks:getDigest` gives that task's folder digest.
 * Both are stubbed here, so the rendered row is a pure function of the fixture
 * below and never touches a real task folder.
 *
 * The rail flow (new session, fake Claude-SDK session id forced onto the tab,
 * dock opened at 360px) is the one `plan-limits-rail.shot.ts` established; see
 * that file's header for why each step is needed.
 *
 * Build first, then capture (each under the verify lock):
 *   node scripts/verify.mjs --exec --task <n1> -- nx run ptah-electron:build-dev
 *   node scripts/verify.mjs --exec --task <n2> -- nx run ptah-electron:copy-renderer-dev
 *   node scripts/verify.mjs --exec --task <n3> -- npx playwright test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts inspector-task-row
 * PTAH_SHOT_DIR overrides the output directory; PTAH_SHOT_PREFIX (default
 * "after") names the file prefix for a before-and-after comparison.
 */
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { fiveStateSnapshotForSession } from './plan-limits-cards.fixtures';
import {
  BATCHES_FILE,
  CARRIER_FILE,
  IMPLEMENTATION_PLAN_FILE,
  TASK_DESCRIPTION_FILE,
} from '@ptah-extension/shared';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/specs/TASK_2026_2482_d8c6/screenshots',
);
const PREFIX = process.env['PTAH_SHOT_PREFIX'] ?? 'after';
const DOCK_WIDTH = 360;
const DOCK_WIDTH_STORAGE_KEY = 'ptah.inspector-dock-width.v1';
/** A syntactically valid session id; never a real Claude-SDK session. */
const FAKE_SESSION_ID = randomUUID();
const WORKSPACE_ROOT = 'C:\\demo-workspace';
const TASK_ID = 'TASK_2026_2492_b6ba';
/** Fixed so every run prints the same age. */
const TASK_MTIME = Date.UTC(2026, 11, 16, 9, 0, 0);

/** One document of the digest; the counts below must agree with this list. */
function doc(name: string, kind: string) {
  return {
    name,
    kind,
    group: name,
    revision: 0,
    latest: true,
    openable: true,
    readable: null,
    extraction: 'none',
    size: 2048,
    mtime: TASK_MTIME,
  };
}

const TASK_SUMMARY = {
  id: TASK_ID,
  folderName: TASK_ID,
  status: 'in_progress',
  type: 'FEATURE',
  title: 'Compact chat stats sidebar',
  dependsOn: [],
  duplicates: [],
  relatesTo: [],
  labels: ['design', 'chat-ui'],
  created: null,
  updated: null,
  frontmatterValid: true,
  validationIssues: [],
};

const ORGANIZATION = {
  ok: true,
  organization: {
    priority: 'normal',
    status: 'in_progress',
    pinned: false,
    worktreePath: WORKSPACE_ROOT,
    branch: 'feat/chat-stats-sidebar-compact',
    parentSessionId: null,
    forkOfSessionId: null,
    startedBy: 'user',
    origin: 'chat',
    tasks: [
      {
        taskId: TASK_ID,
        role: 'primary',
        source: 'manual',
        createdAt: TASK_MTIME,
        missing: false,
        resolution: {
          resolvedFrom: 'workspace',
          root: WORKSPACE_ROOT,
          branch: 'feat/chat-stats-sidebar-compact',
          searchedWorktrees: false,
          otherWorktreeCount: 0,
        },
      },
    ],
    prLinks: [],
    childCount: 0,
    updatedAt: TASK_MTIME,
    todos: null,
  },
};

const DIGEST = {
  digest: {
    task: TASK_SUMMARY,
    truncated: false,
    truncatedReasons: [],
    entryCount: 14,
    lastModified: TASK_MTIME,
    documents: [
      doc(CARRIER_FILE, 'carrier'),
      doc(TASK_DESCRIPTION_FILE, 'requirements'),
      doc('design-brief.md', 'design'),
      doc(IMPLEMENTATION_PLAN_FILE, 'plan'),
      doc(BATCHES_FILE, 'batches'),
    ],
    counts: {
      carrier: 1,
      handoff: 0,
      requirements: 1,
      design: 1,
      plan: 1,
      batches: 1,
      decisions: 0,
      reviews: 0,
      reports: 0,
      other: 0,
    },
  },
};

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
    // `ptah-tooltip-panel` carries no `pointer-events: none`, so a tooltip left
    // open under the pointer swallows the next click (see plan-limits-rail).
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

test('captures the rail session-details TASK section, both themes at 360px', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  const now = Date.now();
  await ui.mockRpc({
    'workspace:getInfo': {
      folders: [WORKSPACE_ROOT],
      root: WORKSPACE_ROOT,
      activeFolder: WORKSPACE_ROOT,
      name: 'demo-workspace',
    },
    'provider:getPlanLimits': fiveStateSnapshotForSession(now, FAKE_SESSION_ID, 'stale'),
    // `organizationAvailable` gates every task-link read
    // (`chat.store.ts`: organizationAvailable -> sessionLoader).
    'session:list': {
      sessions: [
        {
          id: FAKE_SESSION_ID,
          name: 'demo session',
          messageCount: 2,
          createdAt: TASK_MTIME,
          lastActivityAt: TASK_MTIME,
          isActive: false,
          organization: ORGANIZATION.organization,
        },
      ],
      total: 1,
      hasMore: false,
      organizationAvailable: true,
    },
    'session:getOrganization': ORGANIZATION,
    'tasks:getDigest': DIGEST,
  });
  await ui.prepare();

  await page.evaluate(
    ({ key, width }: { key: string; width: string }) => localStorage.setItem(key, width),
    { key: DOCK_WIDTH_STORAGE_KEY, width: String(DOCK_WIDTH) },
  );
  await page.evaluate(() => location.reload());
  await page.locator('ptah-electron-shell').waitFor({ state: 'visible' });

  // Priming the singleton PlanLimitsStore, as plan-limits-rail.shot.ts does.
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
  const taskSection = dock.locator('ptah-inspector-task-section');
  await expect(taskSection).toBeVisible({ timeout: 15_000 });
  // The section renders the linked task, not an absence card.
  await expect(taskSection).toContainText('Compact chat stats sidebar', {
    timeout: 15_000,
  });

  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await settled(page);
    const box = await taskSection.boundingBox();
    console.log(
      `inspector-task-row ${theme} section-height=${Math.round(box?.height ?? 0)}`,
    );
    await taskSection.screenshot({
      path: join(OUT, `${PREFIX}-task-section-${theme}.png`),
      animations: 'disabled',
    });
  }
});
