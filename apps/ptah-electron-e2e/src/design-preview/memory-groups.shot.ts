/**
 * Memory graph grouping captures: Group by, bubbles, focus and markers, with
 * an invented graph of 60 memories (memory-groups.fixtures.ts), at 390x800,
 * 820x1080 and 1920x1080 in both themes. One test per width; each launches the
 * app with a fresh profile. Opt-in only: `design-preview.config.ts`.
 *
 *   PTAH_SHOT_PHASE=after node scripts/verify.mjs --exec --task memory-groups \
 *     -- npx playwright test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts \
 *     'design-preview/memory-groups\.shot\.ts$'
 *
 * PTAH_SHOT_PHASE (default 'after') prefixes the files; PTAH_SHOT_DIR (default
 * .ptah/tmp/TASK_2026_2645_4836/shots/<phase>, git-ignored) is the output.
 * Files: `<phase>-groups-<scenario>-<theme>-<width>.png`, and for each width
 * `<phase>-groups-timing-<width>.json` with the time from the choice of Topic
 * to the first drawn group names. Never commit them.
 *
 * The group names and hulls are pixels on a canvas, so the waits read the
 * canvas layers (`data-layer`) and the text in the filter panel. The first
 * draw of the graph is measured by memory-page.shot.ts.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { setTheme } from '../support/axe';
import { test, expect } from '../support/fixtures';
import { makeGroupedGraph } from './memory-groups.fixtures';
import {
  MEMORY_NOW,
  MEMORY_WORKSPACE,
  makeMemoryStats,
} from './memory-page.fixtures';

const ROOT = resolve(__dirname, '../../../..');
const PHASE = process.env['PTAH_SHOT_PHASE'] ?? 'after';
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ??
    `.ptah/tmp/TASK_2026_2645_4836/shots/${PHASE}`,
);
const SIZES = [
  { width: 390, height: 800 },
  { width: 820, height: 1080 },
  { width: 1920, height: 1080 },
] as const;
const THEMES = ['dark', 'light'] as const;
/** The force layout runs 4 s, then the camera fits the result in 0.3 s. */
const LAYOUT_MS = 4_500;
/** A pan to a node takes 0.3 s. */
const CAMERA_MS = 400;
/** Browser budget of the topic search (Louvain) alone. */
const LOUVAIN_BUDGET_MS = 150;
const CHIP_LAYER = 'canvas[data-layer="group-chips"]';

const GRAPH = makeGroupedGraph();
const NODE_COUNT = GRAPH.nodes.length;

function mocks(): Record<string, unknown> {
  const triggers = {
    idleMs: 300_000,
    turnThreshold: 8,
    bootScan: true,
    userPromptSubmit: {
      enabled: true,
      cueList: ['remember'],
      minPromptLength: 12,
    },
    postToolUse: { enabled: true },
    turnComplete: { enabled: true },
    episode: { enabled: false },
    sessionEnd: { enabled: true },
    maxCuratesPerHour: 12,
  };
  return {
    // Shell services outside the Memory page: without a mock the e2e driver
    // answers with one generic object that lacks their required fields.
    'update:get-state': { state: { state: 'idle' } },
    'agent:listMessageReceipts': { receipts: [] },
    'agent:listParentDeliveries': { deliveries: [] },
    'session:list': { sessions: [], total: 0, hasMore: false },
    'config:models-list': { models: [], workspacePath: MEMORY_WORKSPACE },
    'space:listConnections': { connections: [] },
    'workspace:getInfo': {
      folders: [MEMORY_WORKSPACE],
      root: MEMORY_WORKSPACE,
      activeFolder: MEMORY_WORKSPACE,
      name: 'ptah-e2e-ws',
    },
    'memory:stats': makeMemoryStats(NODE_COUNT),
    'memory:list': { memories: [], total: 0 },
    'memory:search': { hits: [], bm25Only: false },
    'memory:get': { memory: null, chunks: [] },
    'memory:graph': GRAPH,
    'memory:getTriggers': { triggers, enabled: true },
    'memory:diagnostics': {
      lastRunAt: MEMORY_NOW - 3 * 3_600_000,
      lastRunStats: { outcome: 'ran', inserted: 4, merged: 2 },
      recentEvents: [],
      dbHealth: {
        memories: NODE_COUNT,
        memory_chunks: NODE_COUNT,
        memory_chunks_vec: NODE_COUNT,
        memory_chunks_fts: NODE_COUNT,
        code_symbols: 900,
        code_symbols_vec: 900,
        coherent: true,
        mismatches: [],
      },
      storage: {
        dbBytes: 12_000_000,
        reclaimableBytes: 0,
        autoVacuumIncremental: true,
        observations: {
          pendingRows: 0,
          pendingBytes: 0,
          oldestPendingAt: null,
          pendingSessions: 0,
          stuckEligibleRows: 0,
          processedRows: 120,
          processedBytesEstimate: 90_000,
          measuredAt: MEMORY_NOW - 86_400_000,
          quarantineLedgerRows: 0,
          bootScanFailuresPending: 0,
          bootScanFailuresGivenUp: 0,
        },
        retention: {
          healthVerdict: 'healthy',
          enabled: true,
          processedDays: 14,
          stuckDays: 7,
          lastRun: null,
          lastCompletedAt: MEMORY_NOW - 86_400_000,
          nextDueAt: MEMORY_NOW + 86_400_000,
          lastSkippedAt: null,
          lastSkipReason: null,
        },
        memoryLifecycle: {
          enabled: false,
          archiveAfterDays: 90,
          deleteAfterDays: 365,
          maxPerWorkspace: 5_000,
          lastNote: null,
          preview: null,
        },
      },
      triggers,
    },
    'indexing:getStatus': {
      status: {
        state: 'indexed',
        running: null,
        lastRun: null,
        workspaceFingerprint: 'fp-demo',
        gitHeadSha: 'abc1234',
        currentGitHeadSha: 'abc1234',
        lastIndexedAt: MEMORY_NOW - 2 * 3_600_000,
        symbolsEnabled: true,
        memoryEnabled: true,
        symbolsCursor: null,
        disclosureAcknowledgedAt: MEMORY_NOW - 30 * 86_400_000,
        lastDismissedStaleSha: null,
        errorMessage: null,
        codeSymbolCount: 900,
        memoryChunkCount: NODE_COUNT,
        fileCount: 60,
        vec: { ok: true },
        embedder: { ready: true },
      },
    },
    'corpus:list': { corpora: [] },
    'corpus:suggest': { suggestions: [] },
    'knowledge:listBases': { bases: [] },
    'knowledge:listSources': { sources: [] },
    'knowledge:listImportedMemories': { items: [], total: 0 },
    'knowledge:exportBase': {
      saved: false,
      failed: false,
      fileName: null,
      sourceCount: 0,
      documentCount: 0,
      memoryCount: 0,
      byteSize: 0,
    },
    'knowledge:importBase': {
      imported: false,
      base: null,
      sourceCount: 0,
      documentCount: 0,
      droppedLinkCount: 0,
      renamed: false,
      memoriesImported: 0,
      memoryDuplicateCount: 0,
    },
  };
}

const canvasHost = (page: Page): Locator =>
  page.getByTestId('memory-graph-canvas');
const rail = (page: Page): Locator => page.getByTestId('memory-graph-rail');
const summary = (page: Page): Locator =>
  page.getByTestId('memory-graph-summary');
const inspector = (page: Page): Locator => page.getByTestId('memory-inspector');

/**
 * Waits `minMs`, then until the 2D layers (group names, node labels) keep the
 * same pixels for 400 ms. `minMs` covers the timers of the renderer, which no
 * DOM state reports; the pixel check covers a slow machine.
 */
async function settleGraph(page: Page, minMs: number): Promise<void> {
  await page.evaluate(
    async ({ minMs, chipLayer }) => {
      const start = performance.now();
      let last = '';
      let changedAt = start;
      while (performance.now() - start < minMs + 15_000) {
        await new Promise((done) => setTimeout(done, 100));
        const layers = document.querySelectorAll<HTMLCanvasElement>(
          `[data-testid="memory-graph-canvas"] :is(${chipLayer}, canvas.sigma-labels)`,
        );
        const pixels = [...layers].map((layer) => layer.toDataURL()).join();
        const now = performance.now();
        if (pixels !== last) {
          last = pixels;
          changedAt = now;
        }
        if (now - start >= minMs && now - changedAt >= 400) return;
      }
      throw new Error('The graph did not settle');
    },
    { minMs, chipLayer: CHIP_LAYER },
  );
}

/** Captures the current state in both themes and returns to dark. */
async function shotBoth(
  page: Page,
  scenario: string,
  width: number,
): Promise<void> {
  for (const theme of THEMES) {
    await setTheme(page, theme);
    await page.evaluate(() => document.fonts.ready);
    await settleGraph(page, 300);
    await page.screenshot({
      path: join(OUT, `${PHASE}-groups-${scenario}-${theme}-${width}.png`),
      scale: 'css',
      animations: 'disabled',
    });
  }
  await setTheme(page, 'dark');
}

async function openRail(page: Page): Promise<void> {
  if (!(await rail(page).isVisible()))
    await page.getByTestId('memory-graph-filters').click();
  await expect(rail(page)).toBeVisible();
}

/** Closes the panel where it covers the graph; a docked panel stays open. */
async function uncoverGraph(page: Page): Promise<void> {
  const covering = page.locator('.graph-rail:is(.is-overlay, .is-sheet)');
  if ((await covering.count()) === 0) return;
  await rail(page).getByRole('button', { name: 'Close filter panel' }).click();
  await expect(rail(page)).toHaveCount(0);
}

/** Opens the "Group by" list and returns the option, not yet chosen. */
async function groupOption(page: Page, name: string): Promise<Locator> {
  await openRail(page);
  await expect(rail(page).getByText('Group by', { exact: true })).toBeVisible();
  await page.getByTestId('memory-graph-group-by').getByRole('combobox').click();
  const option = page.getByRole('option', { name, exact: true });
  await expect(option).toBeVisible();
  return option;
}

async function expectGroupsDrawn(page: Page): Promise<void> {
  await expect(page.getByText('Finding topics…')).toHaveCount(0);
  await expect(rail(page).getByText(/groups among the/)).toBeVisible();
  await expect(canvasHost(page).locator(CHIP_LAYER)).toBeAttached();
}

/** Chooses the option and times it in the page, frame by frame. */
async function timeGroupsDrawn(
  option: Locator,
): Promise<{ groupNamesDrawnMs: number; longestFrameMs: number }> {
  return option.evaluate(async (element, chipLayer) => {
    const start = performance.now();
    let frame = start;
    let longestFrameMs = 0;
    (element as HTMLElement).click();
    while (frame - start < 15_000) {
      await new Promise((done) => requestAnimationFrame(done));
      const now = performance.now();
      longestFrameMs = Math.max(longestFrameMs, now - frame);
      frame = now;
      // The layer gets its CSS size in its first draw.
      const layer = document.querySelector<HTMLCanvasElement>(chipLayer);
      if (layer?.style.width)
        return {
          groupNamesDrawnMs: Math.round(now - start),
          longestFrameMs: Math.round(longestFrameMs),
        };
    }
    throw new Error('No group names were drawn');
  }, CHIP_LAYER);
}

/** The number of memories, also the ones inside bubbles, from the canvas name. */
async function namedMemories(page: Page): Promise<number> {
  const label = (await canvasHost(page).getAttribute('aria-label')) ?? '';
  return Number(/^Memory graph, (\d+) memories/.exec(label)?.[1] ?? -1);
}

async function toggleSummary(page: Page, open: boolean): Promise<void> {
  const button = open
    ? page.getByTestId('memory-graph-summary-btn')
    : summary(page).getByRole('button', { name: 'Close graph summary' });
  await button.click();
  await expect(summary(page)).toHaveCount(open ? 1 : 0);
}

async function chooseFocus(page: Page, name: string): Promise<void> {
  const button = inspector(page).getByRole('button', { name, exact: true });
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
}

/** Parks the pointer on the toolbar text, so no node stays hovered. */
async function parkPointer(page: Page): Promise<void> {
  await page.getByTestId('memory-graph-count').hover();
  await expect(page.getByTestId('memory-graph-tooltip')).toHaveCount(0);
}

for (const size of SIZES) {
  const { width } = size;
  test(`captures memory groups at ${width}`, async ({
    ui,
    mainWindow: page,
    rendererConsoleErrors,
  }) => {
    mkdirSync(OUT, { recursive: true });
    await ui.mockRpc(mocks());
    await ui.prepare({
      initialView: 'chat',
      workspaceRoot: MEMORY_WORKSPACE,
      workspaceName: 'ptah-e2e-ws',
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      ...size,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);

    await ui.openTab('memory');
    await setTheme(page, 'dark');
    const tab = page
      .getByTestId('thoth-section-memory')
      .locator('[role="tab"][data-tab-id="graph"]');
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(
      canvasHost(page).locator('[data-renderer] canvas').first(),
    ).toBeAttached();
    await expect.poll(() => namedMemories(page)).toBe(NODE_COUNT);
    // Boot errors from before the mocks do not belong to the Memory page.
    const bootErrors = rendererConsoleErrors.length;

    await test.step('group by Subject', async () => {
      await (await groupOption(page, 'Subject')).click();
      await expectGroupsDrawn(page);
      await settleGraph(page, LAYOUT_MS);
      await shotBoth(page, 'panel', width);
      await uncoverGraph(page);
      await parkPointer(page);
      await shotBoth(page, 'subject', width);
    });

    await test.step('group by Topic', async () => {
      // From None, so the group layer does not exist when the clock starts.
      await (await groupOption(page, 'None')).click();
      await expect(canvasHost(page).locator(CHIP_LAYER)).toHaveCount(0);
      const option = await groupOption(page, 'Topic (automatic)');
      const timing = await timeGroupsDrawn(option);
      writeFileSync(
        join(OUT, `${PHASE}-groups-timing-${width}.json`),
        JSON.stringify(
          {
            width,
            nodes: NODE_COUNT,
            edges: GRAPH.edges.length,
            // Click to first drawn names: module load, Louvain and drawing.
            ...timing,
            louvainBudgetMs: LOUVAIN_BUDGET_MS,
          },
          null,
          2,
        ),
      );
      await expectGroupsDrawn(page);
      await uncoverGraph(page);
      await parkPointer(page);
      await settleGraph(page, LAYOUT_MS);
      await shotBoth(page, 'topic', width);
    });

    await test.step('focus around one memory', async () => {
      // N steps to the first memory by subject: the hub of "annual plans".
      await canvasHost(page).focus();
      await page.keyboard.press('n');
      await page.keyboard.press('Enter');
      await expect(inspector(page)).toBeVisible();
      await chooseFocus(page, 'Focus within 1 step');
      await settleGraph(page, CAMERA_MS);
      await shotBoth(page, 'focus-1', width);
      await chooseFocus(page, 'Focus within 2 steps');
      await shotBoth(page, 'focus-2', width);
      await chooseFocus(page, 'Focus off');
      await inspector(page)
        .getByRole('button', { name: 'Close inspector' })
        .click();
      await expect(inspector(page)).toHaveCount(0);
      await canvasHost(page).focus();
      await page.keyboard.press('0');
    });

    await test.step('marker rings', async () => {
      await toggleSummary(page, true);
      const chip = summary(page).getByRole('button', {
        name: /^Near duplicate \(\d+\)$/,
      });
      await chip.click();
      await expect(chip).toHaveAttribute('aria-pressed', 'true');
      await settleGraph(page, CAMERA_MS);
      await shotBoth(page, 'marker-summary', width);
      await toggleSummary(page, false);
      await parkPointer(page);
      await shotBoth(page, 'marker', width);
      await toggleSummary(page, true);
      await chip.click();
      await expect(chip).toHaveAttribute('aria-pressed', 'false');
      await toggleSummary(page, false);
    });

    await test.step('collapse to bubbles, open one, close it', async () => {
      await openRail(page);
      const collapse = rail(page).getByLabel('Collapse groups to bubbles');
      await collapse.click();
      await expect(collapse).toBeChecked();
      await uncoverGraph(page);
      // Bubbles have no group areas, so the layer with the group names goes away.
      await expect(canvasHost(page).locator(CHIP_LAYER)).toHaveCount(0);
      await parkPointer(page);
      await settleGraph(page, LAYOUT_MS);
      await shotBoth(page, 'bubbles', width);

      // N pans to the first bubble, which puts it in the center of the canvas.
      await canvasHost(page).focus();
      await page.keyboard.press('n');
      await expect(page.getByTestId('memory-graph-live')).toContainText(
        'Press Enter to open it.',
      );
      await settleGraph(page, CAMERA_MS);
      const box = await canvasHost(page).boundingBox();
      if (!box) throw new Error('The graph canvas has no box');
      const center = {
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
      };
      await page.mouse.move(center.x, center.y, { steps: 4 });
      await expect(page.getByTestId('memory-graph-tooltip')).toContainText(
        'Click to open.',
      );
      await page.mouse.click(center.x, center.y);
      await expect(page.getByTestId('memory-graph-live')).toContainText(
        'Opened group',
      );
      await parkPointer(page);
      await settleGraph(page, LAYOUT_MS);
      await shotBoth(page, 'bubble-open', width);

      await canvasHost(page).focus();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('memory-graph-live')).toContainText(
        'Group closed',
      );
      await settleGraph(page, LAYOUT_MS);
      await shotBoth(page, 'bubble-closed', width);
    });

    await test.step('no renderer error', () => {
      expect(rendererConsoleErrors.slice(bootErrors)).toEqual([]);
    });
  });
}

/**
 * Frozen picture (PR #2214): forgets memories while "Freeze" is on, so the
 * number of groups changes without a layout, then presses `0`. Run alone with
 * `--grep "frozen picture"`.
 */
const ids = (subject: string): string[] =>
  GRAPH.nodes.filter((node) => node.subject === subject).map((node) => node.id);
/** The smallest topic (5 memories): three fewer and it is under the minimum. */
const SMALL_TOPIC = ids('alert routing');
/** Two cliques only, so that forgetting one of them leaves exactly one bubble. */
const CLIQUES = [SMALL_TOPIC, ids('color tokens').slice(0, 5)];
const TWO_TOPICS = {
  ...GRAPH,
  nodes: GRAPH.nodes.filter((node) => CLIQUES.flat().includes(node.id)),
  edges: CLIQUES.flatMap((members) =>
    members.flatMap((source, index) =>
      members.slice(index + 1).map((target) => ({
        source,
        target,
        kind: 'semantic' as const,
        weight: 0.9,
      })),
    ),
  ),
  totalMatching: CLIQUES.flat().length,
};

/**
 * Forgets `targets` one by one through the inspector. `N` walks the memories;
 * a bubble opens only when its name matches `bubble`.
 */
async function forgetInInspector(
  page: Page,
  targets: readonly string[],
  bubble: RegExp,
): Promise<void> {
  const left = new Set(targets);
  const live = page.getByTestId('memory-graph-live');
  for (let step = 0; step < 250 && left.size > 0; step++) {
    await canvasHost(page).focus();
    await page.keyboard.press('n');
    await page.waitForTimeout(150);
    const said = (await live.textContent()) ?? '';
    if (said.includes('Press Enter to open it.')) {
      if (bubble.test(said)) await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      continue;
    }
    await page.keyboard.press('Enter');
    await expect(inspector(page)).toBeVisible();
    const forget = inspector(page).getByTestId('memory-entry-forget');
    const label = (await forget.getAttribute('aria-label')) ?? '';
    const id = label.replace('Forget entry ', '');
    if (!left.has(id)) {
      await inspector(page)
        .getByRole('button', { name: 'Close inspector' })
        .click();
      continue;
    }
    const before = await namedMemories(page);
    await forget.click();
    await inspector(page)
      .getByRole('button', { name: 'Forget', exact: true })
      .click();
    await expect.poll(() => namedMemories(page)).toBe(before - 1);
    left.delete(id);
    const close = inspector(page).getByRole('button', {
      name: 'Close inspector',
    });
    if (await close.isVisible()) await close.click();
    await expect(inspector(page)).toHaveCount(0);
  }
  expect([...left], 'memories not reached').toEqual([]);
}

async function fitGraph(page: Page): Promise<void> {
  await canvasHost(page).focus();
  await page.keyboard.press('0');
  await parkPointer(page);
  await settleGraph(page, CAMERA_MS + 300);
}

const FROZEN_CASES = [
  { name: 'open', width: 1920, height: 1080, graph: GRAPH },
  { name: 'bubbles', width: 1920, height: 1080, graph: GRAPH },
  { name: 'one-bubble', width: 1920, height: 1080, graph: TWO_TOPICS },
  { name: 'narrow', width: 390, height: 800, graph: GRAPH },
] as const;

for (const scenario of FROZEN_CASES) {
  const { name, width, height, graph } = scenario;
  test(`frozen picture: ${name} at ${width}`, async ({
    ui,
    mainWindow: page,
    rendererConsoleErrors,
  }) => {
    mkdirSync(OUT, { recursive: true });
    await ui.mockRpc({
      ...mocks(),
      'memory:graph': graph,
      'memory:forget': { success: true },
    });
    await ui.prepare({
      initialView: 'chat',
      workspaceRoot: MEMORY_WORKSPACE,
      workspaceName: 'ptah-e2e-ws',
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
    await ui.openTab('memory');
    await setTheme(page, 'dark');
    await page
      .getByTestId('thoth-section-memory')
      .locator('[role="tab"][data-tab-id="graph"]')
      .click();
    await expect.poll(() => namedMemories(page)).toBe(graph.nodes.length);
    const bootErrors = rendererConsoleErrors.length;
    const counts: Record<string, string> = {};
    const record = async (step: string): Promise<void> => {
      await openRail(page);
      counts[step] =
        (await rail(page)
          .getByText(/groups? among the/)
          .textContent()
          .catch(() => null)) ?? 'no group line';
      await uncoverGraph(page);
      await parkPointer(page);
    };
    const shot = async (step: string): Promise<void> => {
      await parkPointer(page);
      await shotBoth(page, `frozen-${name}-${step}`, width);
    };
    const toggleRail = async (action: () => Promise<void>): Promise<void> => {
      await openRail(page);
      await action();
      await uncoverGraph(page);
      await parkPointer(page);
    };
    const freeze = (): Promise<void> =>
      toggleRail(() => page.getByTestId('memory-graph-freeze').click());
    const collapse = (): Promise<void> =>
      toggleRail(() =>
        rail(page).getByLabel('Collapse groups to bubbles').click(),
      );
    const groupBy = async (option: string): Promise<void> => {
      await (await groupOption(page, option)).click();
      await expect(page.getByText('Finding topics…')).toHaveCount(0);
      await uncoverGraph(page);
      await parkPointer(page);
      await settleGraph(page, LAYOUT_MS);
    };

    await groupBy('Topic (automatic)');
    if (name === 'bubbles' || name === 'one-bubble') {
      await collapse();
      await settleGraph(page, LAYOUT_MS);
    }
    await fitGraph(page);
    await record('1-before');
    await shot('1-before-freeze');
    await freeze();
    await shot('2-frozen');

    // The bubble of the small topic is named after its subject or its words.
    // Under the minimum size, the rest of the topic is in "Other topics".
    const smallBubble = /alert|routing|dashboard|metrics|other/i;
    const targets =
      name === 'one-bubble' ? SMALL_TOPIC : SMALL_TOPIC.slice(0, 3);
    await forgetInInspector(page, targets, smallBubble);
    if (name === 'one-bubble') {
      // Close the group that the forgetting opened: only bubbles stay.
      await canvasHost(page).focus();
      await page.keyboard.press('Escape');
    }
    await settleGraph(page, CAMERA_MS + 300);
    await record('3-after-forget');
    await shot('3-after-forget');
    await fitGraph(page);
    await shot('4-after-forget-fit');

    if (name === 'open') {
      await collapse();
      await settleGraph(page, CAMERA_MS + 300);
      await shot('5-frozen-collapse');
      await fitGraph(page);
      await shot('6-frozen-collapse-fit');
      await collapse();
      await settleGraph(page, CAMERA_MS + 300);
      await groupBy('Subject');
      await record('7-subject');
      await shot('7-frozen-subject');
      await groupBy('None');
      await shot('8-frozen-none');
      await groupBy('Topic (automatic)');
      await record('9-topic-again');
      await fitGraph(page);
      await shot('9-frozen-topic-again-fit');
    }
    if (name === 'narrow') {
      await collapse();
      await fitGraph(page);
      await shot('5-frozen-collapse-fit');
      await collapse();
    }
    if (name === 'bubbles') {
      await canvasHost(page).focus();
      await page.keyboard.press('Escape');
      await settleGraph(page, CAMERA_MS + 300);
      await fitGraph(page);
      await shot('5-frozen-group-closed-fit');
      await groupBy('Subject');
      await fitGraph(page);
      await shot('6-frozen-subject-fit');
      await groupBy('Topic (automatic)');
      await fitGraph(page);
      await shot('7-frozen-topic-again-fit');
    }
    await freeze();
    await settleGraph(page, LAYOUT_MS);
    await shot('10-unfrozen');
    await fitGraph(page);
    await shot('11-unfrozen-fit');

    const errors = rendererConsoleErrors.slice(bootErrors);
    writeFileSync(
      join(OUT, `${PHASE}-frozen-${name}-${width}.json`),
      JSON.stringify({ counts, errors, bootErrors }, null, 2),
    );
    expect(errors).toEqual([]);
  });
}
