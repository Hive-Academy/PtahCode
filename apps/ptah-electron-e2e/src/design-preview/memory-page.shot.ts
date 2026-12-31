/**
 * Memory page captures and graph measurements (TASK_2026_2645_4836).
 *
 * 1. Layout: the Graph view with 150 of 2,798 invented memories at 1280x800,
 *    1920x1080, 3440x1440 and 390x844 in both themes; at 1920x1080 also the
 *    filter panel, inspector, Graph summary, full screen, List, Timeline,
 *    Code index, Health, Knowledge Boards / Library and the Thoth sidebar; at
 *    390x844 the filter sheet and Knowledge Boards / Library.
 * 2. DOM geometry (dom.json), contrast in the renderer (contrast.json), text
 *    below 14 px (fonts.json), keyboard, full screen and reduced motion
 *    (keyboard.json).
 * 3. Measurements at 1920x1080 for 150, 1,500 and 2,800 graph nodes, 3 runs
 *    each (median in perf.json): time from the Graph tab click to the first
 *    drawn Sigma frame, rAF frame intervals over 3 s while the layout runs,
 *    and JS heap after a forced GC.
 *
 * All data is invented (memory-page.fixtures.ts); the harness launches with a
 * fresh profile and database. Opt-in only: `design-preview.config.ts`.
 *
 *   node scripts/verify.mjs --exec --task memory-shot -- npx playwright test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts \
 *     'design-preview/memory-page\.shot\.ts$'
 *
 * Do not filter with a bare `memory-page`: the filter is a regex on the
 * absolute path, and a worktree named `feat-memory-page-*` matches every
 * shot file, so the whole design-preview suite runs.
 *
 * PTAH_SHOT_PHASE (default 'before') prefixes the files; PTAH_SHOT_DIR
 * (default .ptah/tmp/TASK_2026_2645_4836/shots/<phase>, git-ignored) is the
 * output. The JSON files there hold absolute paths: never commit them.
 * PTAH_SHOT_SKIP_PERF=1 runs only the layout captures.
 * PTAH_SHOT_PERF_ONLY=1 runs only the measurements (no captures). It also
 * drives the Memory page of main before PR 1, for A/B runs with
 * PTAH_E2E_DIST_DIR. PTAH_SHOT_PERF_RUNS sets the runs per size (default 3).
 * PTAH_SHOT_PERF_VIEWPORT=<width>x<height> sets the window size of the
 * measurements (default 1920x1080), for runs at an equal canvas area.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { CDPSession, Page } from '@playwright/test';
import { setTheme } from '../support/axe';
import { test, expect } from '../support/fixtures';
import type { UiDriver } from '../support/ui-driver';
import {
  MEMORY_NOW,
  MEMORY_WORKSPACE,
  makeMemoryCorpus,
  makeMemoryGraph,
  makeMemoryList,
  makeMemoryStats,
  makeTimelineRows,
} from './memory-page.fixtures';

const ROOT = resolve(__dirname, '../../../..');
const PHASE = process.env['PTAH_SHOT_PHASE'] ?? 'before';
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ??
    `.ptah/tmp/TASK_2026_2645_4836/shots/${PHASE}`,
);
const SKIP_PERF = process.env['PTAH_SHOT_SKIP_PERF'] === '1';
const CORPUS_SIZE = 2_798;
const PERF_SIZES = [150, 1_500, 2_800] as const;
const PERF_RUNS = Number(process.env['PTAH_SHOT_PERF_RUNS'] ?? 3);
const PERF_ONLY = process.env['PTAH_SHOT_PERF_ONLY'] === '1';
const FRAME_SAMPLE_MS = 3_000;

const jpeg = {
  type: 'jpeg',
  quality: 72,
  scale: 'css',
  animations: 'disabled',
} as const;

type Size = { readonly width: number; readonly height: number };
const W1280: Size = { width: 1280, height: 800 };
const W1920: Size = { width: 1920, height: 1080 };
const W3440: Size = { width: 3440, height: 1440 };
const W390: Size = { width: 390, height: 844 };
const PERF_VIEWPORT: Size =
  parseSize(process.env['PTAH_SHOT_PERF_VIEWPORT']) ?? W1920;

/**
 * Minimap dots: one circle per memory on main, one path with all dots
 * (attribute `d` present only when there are dots) after PR 1.
 */
const MINIMAP_DOTS =
  'ptah-graph-minimap circle, ptah-graph-minimap path[data-minimap-dots][d]';

function parseSize(value: string | undefined): Size | null {
  const match = /^(\d+)x(\d+)$/.exec(value ?? '');
  return match ? { width: Number(match[1]), height: Number(match[2]) } : null;
}

const EMPTY_GRAPH = {
  nodes: [],
  edges: [],
  totalMatching: 0,
  capped: false,
  semanticAvailable: true,
  edgeCap: 900,
};

function baseMocks(): Record<string, unknown> {
  const corpus = makeMemoryCorpus(CORPUS_SIZE);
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
    // Shell services outside the Memory page. Without a mock, the e2e driver
    // answers with one generic object, which lacks the required fields of
    // these contracts and makes the renderer log errors.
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
    'memory:stats': makeMemoryStats(CORPUS_SIZE),
    'memory:list': makeMemoryList(corpus),
    'memory:search': { hits: [], bm25Only: false },
    'memory:get': { memory: null, chunks: [] },
    'memory:graph': makeMemoryGraph(corpus, 150),
    'mem:searchIndex': makeTimelineRows(corpus),
    'mem:timeline': { rows: makeTimelineRows(corpus, 11).rows, anchorIndex: 5 },
    'memory:searchSymbols': {
      items: [
        ['src/billing/invoice.ts', 'function', 'computeInvoiceTotal'],
        ['src/auth/session.ts', 'class', 'SessionStore'],
        ['src/search/ranker.ts', 'function', 'rankResults'],
        ['src/release/bump.ts', 'function', 'bumpVersion'],
        ['src/design/tokens.ts', 'variable', 'colorTokens'],
      ].map(([filePath, kind, symbolName], index) => ({
        id: `sym-${index}`,
        workspaceRoot: MEMORY_WORKSPACE,
        filePath,
        kind,
        symbolName,
        subject: `${filePath}#${symbolName}`,
        tokenCount: 120 + index * 40,
        updatedAt: MEMORY_NOW - index * 3_600_000,
      })),
      total: 67_489,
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
        codeSymbolCount: 67_489,
        memoryChunkCount: 3_120,
        fileCount: 1_842,
        vec: { ok: true },
        embedder: { ready: true },
      },
    },
    'memory:getTriggers': { triggers, enabled: true },
    'memory:diagnostics': {
      lastRunAt: MEMORY_NOW - 3 * 3_600_000,
      lastRunStats: { outcome: 'ran', inserted: 4, merged: 2 },
      recentEvents: [
        { kind: 'curator-run', timestamp: MEMORY_NOW - 3 * 3_600_000 },
        { kind: 'idle-trigger', timestamp: MEMORY_NOW - 3 * 3_600_000 - 1_000 },
      ],
      dbHealth: {
        memories: CORPUS_SIZE,
        memory_chunks: 3_120,
        memory_chunks_vec: 3_120,
        memory_chunks_fts: 3_120,
        code_symbols: 67_489,
        code_symbols_vec: 67_489,
        coherent: true,
        mismatches: [],
      },
      storage: {
        dbBytes: 412_000_000,
        reclaimableBytes: 3_000_000,
        autoVacuumIncremental: true,
        observations: {
          pendingRows: 0,
          pendingBytes: 0,
          oldestPendingAt: null,
          pendingSessions: 0,
          stuckEligibleRows: 0,
          processedRows: 1_200,
          processedBytesEstimate: 900_000,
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
    'corpus:list': {
      corpora: [
        ['billing decisions', 84],
        ['auth incidents', 31],
        ['release checklist', 22],
      ].map(([name, count], index) => ({
        id: `corpus-${index}`,
        name,
        count,
        builtAt: MEMORY_NOW - (index + 2) * 86_400_000,
        rebuiltAt: null,
        workspaceRoot: MEMORY_WORKSPACE,
      })),
    },
    'corpus:suggest': { suggestions: [] },
    'knowledge:listBases': {
      bases: [
        {
          id: 'base-demo',
          name: 'Product handbook',
          description: 'Invented handbook for the capture.',
          sourceCount: 0,
          documentCount: 0,
          chunkCount: 0,
          conceptCount: 0,
          lastPreparedAt: null,
          createdAt: MEMORY_NOW - 10 * 86_400_000,
        },
      ],
    },
    'knowledge:listSources': { sources: [] },
    'knowledge:getBinding': {
      baseId: 'base-demo',
      enabled: false,
      disclosureAckAt: null,
      decisionBranch: null,
    },
    'knowledge:listDecisionStates': { areas: [], states: [] },
    'knowledge:coverage': {
      rows: [],
      documentOnlyCount: 0,
      codeOnlyCount: 0,
      bothCount: 0,
    },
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

async function settled(page: Page): Promise<void> {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

function memorySection(page: Page) {
  return page.locator('[data-testid="thoth-section-memory"]');
}

/** Memory view tabs: graph, list, timeline, code, health (accessible names include the meta). */
async function openView(page: Page, id: string): Promise<void> {
  const tab = memorySection(page).locator(`[role="tab"][data-tab-id="${id}"]`);
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

async function waitForGraphDrawn(page: Page): Promise<void> {
  await expect(
    page
      .locator('[data-testid="memory-graph-canvas"] [data-renderer] canvas')
      .first(),
  ).toBeAttached({ timeout: 30_000 });
  await expect
    .poll(
      () =>
        page
          .locator(`[data-testid="memory-graph-canvas"] ${MINIMAP_DOTS}`)
          .count(),
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0)
    .catch(() => undefined); // the minimap is hidden at narrow widths
}

async function shot(page: Page, name: string): Promise<string> {
  await settled(page);
  const file = `${PHASE}-${name}.jpg`;
  await page.screenshot({ ...jpeg, path: join(OUT, file) });
  return file;
}

/**
 * Color and contrast helpers installed on `window.__ptahColor` (renderer
 * context). Colors are parsed through a 1x1 2D canvas, so oklch(), color()
 * and named colors resolve to sRGB like the renderer paints them.
 */
interface ColorKit {
  parse(css: string): number[];
  over(fg: number[], bg: number[]): number[];
  effectiveBg(el: Element): number[];
  ratio(a: number[], b: number[]): number;
  hex(c: number[]): string;
  visible(el: Element): boolean;
  leaves(root: Element | null): Element[];
  text(name: string, el: Element | null): Record<string, unknown> | null;
  graphic(
    name: string,
    color: string,
    bg: number[],
    alpha?: number,
    need?: number,
  ): Record<string, unknown>;
  ring(el: Element | null): Record<string, unknown> | null;
  describe(el: Element | null): Record<string, unknown> | null;
}

async function installColorKit(page: Page): Promise<void> {
  await page.evaluate(() => {
    const cv = document.createElement('canvas');
    cv.width = 1;
    cv.height = 1;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('2d context unavailable');
    const round2 = (v: number) => Math.round(v * 100) / 100;
    const parse = (css: string): number[] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = 'rgba(0, 0, 0, 0)';
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    };
    const over = (fg: number[], bg: number[]): number[] => {
      const a = fg[3];
      return [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a)).concat(1);
    };
    const effectiveBg = (el: Element): number[] => {
      const chain: Element[] = [];
      for (let n: Element | null = el; n; n = n.parentElement) chain.push(n);
      let bg = [255, 255, 255, 1];
      for (const n of chain.reverse()) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if (c[3] > 0) bg = over(c, bg);
      }
      return bg;
    };
    const lum = (c: number[]) => {
      const ch = c.slice(0, 3).map((v) => {
        const s = v / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const ratio = (a: number[], b: number[]) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return round2((hi + 0.05) / (lo + 0.05));
    };
    const hex = (c: number[]) =>
      '#' +
      c
        .slice(0, 3)
        .map((v) => Math.round(v).toString(16).padStart(2, '0'))
        .join('');
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      if (r.bottom < 0 || r.right < 0) return false;
      if (r.top > innerHeight || r.left > innerWidth) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== 'hidden' && cs.display !== 'none';
    };
    const ownText = (el: Element) =>
      Array.from(el.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent ?? '')
        .join('')
        .trim();
    const leaves = (root: Element | null): Element[] =>
      root
        ? Array.from(root.querySelectorAll('*')).filter(
            (el) => ownText(el).length > 0 && visible(el),
          )
        : [];
    const opacityOf = (el: Element) => {
      let op = 1;
      for (let n: Element | null = el; n; n = n.parentElement) {
        op *= Number.parseFloat(getComputedStyle(n).opacity) || 1;
      }
      return op;
    };
    const text = (name: string, el: Element | null) => {
      if (!el) return null;
      const cs = getComputedStyle(el);
      const raw = parse(cs.color);
      const fg = [raw[0], raw[1], raw[2], raw[3] * opacityOf(el)];
      const bg = effectiveBg(el);
      const size = Number.parseFloat(cs.fontSize);
      const weight = Number.parseInt(cs.fontWeight, 10);
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      const need = large ? 3 : 4.5;
      const value = ratio(over(fg, bg), bg);
      return {
        name,
        text: (ownText(el) || (el.textContent ?? '').trim()).slice(0, 40),
        fg: hex(over(fg, bg)),
        bg: hex(bg),
        ratio: value,
        need,
        pass: value >= need,
        fontSize: size,
        fontWeight: weight,
      };
    };
    const graphic = (
      name: string,
      color: string,
      bg: number[],
      alpha = 1,
      need = 3,
    ) => {
      const c = parse(color);
      const fg = over([c[0], c[1], c[2], c[3] * alpha], bg);
      const value = ratio(fg, bg);
      return {
        name,
        color,
        alpha: round2(c[3] * alpha),
        fg: hex(fg),
        bg: hex(bg),
        ratio: value,
        need,
        pass: value >= need,
      };
    };
    const describe = (el: Element | null) => {
      if (!el) return null;
      const h = el as HTMLElement;
      return {
        tag: el.tagName.toLowerCase(),
        testId: el.getAttribute('data-testid'),
        tabId: el.getAttribute('data-tab-id'),
        role: el.getAttribute('role'),
        label: (el.getAttribute('aria-label') ?? h.innerText ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60),
        inMemory: !!el.closest('[data-testid="thoth-section-memory"]'),
        inKnowledge: !!el.closest('[data-testid="thoth-section-knowledge"]'),
        inGraphPane: !!el.closest('.graph-pane'),
      };
    };
    const ring = (el: Element | null) => {
      if (!el) return null;
      const cs = getComputedStyle(el);
      const width = Number.parseFloat(cs.outlineWidth) || 0;
      const offset = Number.parseFloat(cs.outlineOffset) || 0;
      const hasOutline = cs.outlineStyle !== 'none' && width > 0;
      const shadow = cs.boxShadow;
      const shadowColor =
        shadow && shadow !== 'none'
          ? (/^((?:rgba?|oklch|oklab|color|hsla?)\([^)]*\)|#[0-9a-f]+|[a-z]+)/i.exec(
              shadow,
            )?.[1] ?? null)
          : null;
      const color = hasOutline ? cs.outlineColor : shadowColor;
      const inner = hasOutline ? offset < 0 : false;
      const against = inner ? el : (el.parentElement ?? el);
      const bg = effectiveBg(against);
      const ownBg = effectiveBg(el);
      return {
        visible: hasOutline || !!shadowColor,
        outline: hasOutline
          ? `${cs.outlineStyle} ${width}px ${cs.outlineColor} offset ${offset}px`
          : 'none',
        boxShadow: shadow === 'none' ? 'none' : shadow.slice(0, 120),
        ratioVsAdjacent: color ? ratio(over(parse(color), bg), bg) : null,
        adjacentBg: hex(bg),
        ratioVsElementBg: color
          ? ratio(over(parse(color), ownBg), ownBg)
          : null,
        elementBg: hex(ownBg),
      };
    };
    (window as unknown as { __ptahColor: ColorKit }).__ptahColor = {
      parse,
      over,
      effectiveBg,
      ratio,
      hex,
      visible,
      leaves,
      text,
      graphic,
      ring,
      describe,
    };
  });
}

/** Contrast of the named pairs plus every visible text leaf in the scope. */
async function measureContrast(
  page: Page,
  scope: 'memory' | 'knowledge',
): Promise<Record<string, unknown>> {
  return page.evaluate((scope) => {
    const k = (window as unknown as { __ptahColor: ColorKit }).__ptahColor;
    const rows: Record<string, unknown>[] = [];
    const add = (row: Record<string, unknown> | null) => {
      if (row) rows.push(row);
    };
    const root = document.querySelector(
      scope === 'memory'
        ? '[data-testid="thoth-section-memory"]'
        : '[data-testid="thoth-section-knowledge"]',
    );
    if (!root) return { scope, missing: true };
    const tablist = root.querySelector('[data-testid="memory-view-tablist"]');
    for (const tab of Array.from(
      root.querySelectorAll('[role="tab"][data-tab-id]'),
    )) {
      const id = tab.getAttribute('data-tab-id');
      const state =
        tab.getAttribute('aria-selected') === 'true' ? 'active' : 'inactive';
      add(
        k.text(
          `tab label ${id} (${state})`,
          tab.querySelector('[data-testid="memory-view-tab-label"]'),
        ),
      );
      for (const meta of Array.from(
        tab.querySelectorAll('span.font-mono'),
      ).filter(k.visible)) {
        add(k.text(`tab meta ${id} (${state})`, meta));
      }
      const dot = tab.querySelector('span.rounded-full');
      if (dot && k.visible(dot)) {
        add(
          k.graphic(
            `tab meta dot ${id} (${state})`,
            getComputedStyle(dot).backgroundColor,
            k.effectiveBg(tab),
          ),
        );
      }
      if (state === 'active') {
        const bar = getComputedStyle(tab).borderBottomColor;
        add(
          k.graphic(
            `active tab indicator ${id} vs tab bar`,
            bar,
            k.effectiveBg(tablist ?? root),
          ),
        );
        add(
          k.graphic(
            `active tab indicator ${id} vs active tab fill`,
            bar,
            k.effectiveBg(tab),
          ),
        );
      }
    }
    if (scope === 'memory') {
      for (const el of Array.from(
        root.querySelectorAll(
          '[data-testid="memory-stats-strip"] dt, [data-testid="memory-stats-strip"] dd',
        ),
      ).filter(k.visible)) {
        add(
          k.text(
            `stats ${el.tagName.toLowerCase() === 'dt' ? 'label' : 'value'}`,
            el,
          ),
        );
      }
      const toolbar = root.querySelector('ptah-memory-graph-toolbar');
      for (const el of k.leaves(toolbar)) add(k.text('tool strip text', el));
      const search = toolbar?.querySelector('input');
      if (search) {
        const ph = getComputedStyle(search, '::placeholder').color;
        const bg = k.effectiveBg(search);
        const row = k.graphic('tool strip search placeholder', ph, bg, 1, 4.5);
        add({ ...row, text: (search as HTMLInputElement).placeholder });
      }
      const rail = root.querySelector('[data-testid="memory-graph-rail"]');
      for (const el of k.leaves(rail)) {
        const radio = el.closest('[role="radio"]');
        const chip = el.closest('[role="group"] button');
        let cat = 'filter panel text';
        if (el.tagName === 'H3') cat = 'filter panel heading';
        else if (el.id.endsWith('-label') || el.closest('[id$="-label"]'))
          cat = 'filter panel field label';
        else if (radio)
          cat = `segmented ${radio.getAttribute('aria-checked') === 'true' ? 'checked' : 'unchecked'}`;
        else if (chip)
          cat = `chip ${(chip.textContent ?? '').includes('✓') ? 'selected' : 'unselected'}`;
        add(k.text(cat, el));
      }
      const group = rail?.querySelector('[role="radiogroup"]');
      if (group) {
        const groupBg = k.effectiveBg(group);
        for (const radio of Array.from(
          group.querySelectorAll('[role="radio"]'),
        )) {
          const checked = radio.getAttribute('aria-checked') === 'true';
          const cs = getComputedStyle(radio);
          add(
            k.graphic(
              `segmented ${checked ? 'checked' : 'unchecked'} fill vs group`,
              k.hex(k.effectiveBg(radio)),
              groupBg,
            ),
          );
          add(
            k.graphic(
              `segmented ${checked ? 'checked' : 'unchecked'} border vs group`,
              cs.borderTopColor,
              groupBg,
            ),
          );
        }
        add(
          k.graphic(
            'segmented group border vs panel',
            getComputedStyle(group).borderTopColor,
            k.effectiveBg(group.parentElement ?? group),
          ),
        );
      }
      for (const chip of Array.from(
        rail?.querySelectorAll('[role="group"] button') ?? [],
      ).slice(0, 8)) {
        const selected = (chip.textContent ?? '').includes('✓');
        const panelBg = k.effectiveBg(chip.parentElement ?? chip);
        const cs = getComputedStyle(chip);
        add(
          k.graphic(
            `chip ${selected ? 'selected' : 'unselected'} border vs panel`,
            cs.borderTopColor,
            panelBg,
          ),
        );
        add(
          k.graphic(
            `chip ${selected ? 'selected' : 'unselected'} fill vs panel`,
            k.hex(k.effectiveBg(chip)),
            panelBg,
          ),
        );
      }
      for (const el of k.leaves(
        root.querySelector('[data-testid="memory-graph-legend"]'),
      ))
        add(k.text('legend text', el));
      const host = root.querySelector('[data-testid="memory-graph-canvas"]');
      if (host) {
        const style = getComputedStyle(host);
        const token = (name: string, fallback: string) =>
          style.getPropertyValue(name).trim() || fallback;
        const light =
          document.documentElement.getAttribute('data-theme-mode') === 'light';
        const bg = k.effectiveBg(host);
        const kinds: [string, string, string, string][] = [
          [
            'fact',
            '--graph-fact',
            '--color-info',
            light ? '#7c5700' : '#5b8def',
          ],
          [
            'preference',
            '--graph-preference',
            '--color-secondary',
            light ? '#6a3fc2' : '#ab7ee8',
          ],
          [
            'event',
            '--graph-event',
            '--color-warning',
            light ? '#1f55c4' : '#e3a65b',
          ],
          [
            'entity',
            '--graph-entity',
            '--color-success',
            light ? '#0b6e62' : '#5fbf9f',
          ],
        ];
        for (const [kind, primary, secondary, fallback] of kinds) {
          add(
            k.graphic(
              `node ${kind} vs canvas`,
              token(primary, token(secondary, fallback)),
              bg,
            ),
          );
        }
        add(
          k.graphic(
            'core tier ring vs canvas',
            token(
              '--graph-tier-core',
              light ? '#945a00' : token('--color-warning', '#d5a348'),
            ),
            bg,
          ),
        );
        const floor = light ? 0.6 : 0.5;
        const edges: [string, string, string][] = [
          ['semantic', '--graph-edge-semantic', light ? '#143a8a' : '#82c4f8'],
          ['subject', '--graph-edge-subject', light ? '#613600' : '#f4b255'],
          ['session', '--graph-edge', light ? '#45433f' : '#b7bcc6'],
        ];
        for (const [kind, name, fallback] of edges) {
          add(
            k.graphic(
              `link ${kind} at min opacity ${floor} vs canvas`,
              token(name, fallback),
              bg,
              floor,
            ),
          );
        }
      }
    }
    for (const id of ['memory', 'knowledge']) {
      const tile = document.querySelector(`#thoth-tab-${id}`);
      for (const el of k.leaves(tile)) add(k.text(`sidebar ${id} tile`, el));
    }
    const seen = new Set(rows.map((r) => `${r['name']}|${r['text'] ?? ''}`));
    const others = k
      .leaves(root)
      .map((el) => k.text('page text (all leaves)', el))
      .filter(
        (r): r is Record<string, unknown> =>
          !!r && !seen.has(`${r['name']}|${r['text']}`),
      );
    const failingOthers = others.filter((r) => r['pass'] === false);
    const minOther = others.reduce<Record<string, unknown> | null>(
      (min, r) =>
        !min || (r['ratio'] as number) < (min['ratio'] as number) ? r : min,
      null,
    );
    return {
      scope,
      theme: document.documentElement.getAttribute('data-theme'),
      rows,
      allLeaves: {
        count: others.length,
        failing: failingOthers.slice(0, 30),
        min: minOther,
      },
    };
  }, scope);
}

/** Visible text below 14 px inside `root`, grouped by element shape. */
async function scanFonts(
  page: Page,
  root: string,
  state: string,
): Promise<Record<string, unknown>> {
  return page.evaluate(
    ({ root, state }) => {
      const k = (window as unknown as { __ptahColor: ColorKit }).__ptahColor;
      const scope = document.querySelector(root);
      if (!scope) return { state, root, missing: true };
      const shared =
        'ptah-select, ptah-field, ptah-rich-select, ptah-native-popover, input, select, textarea';
      const groups = new Map<string, Record<string, unknown>>();
      let min = Number.POSITIVE_INFINITY;
      let count = 0;
      for (const el of k.leaves(scope)) {
        const size = Number.parseFloat(getComputedStyle(el).fontSize);
        count++;
        min = Math.min(min, size);
        if (size >= 14) continue;
        const cls =
          typeof (el as HTMLElement).className === 'string'
            ? (el as HTMLElement).className
            : '';
        const host = el.closest('[data-testid]');
        const key = `${el.tagName.toLowerCase()}.${cls.split(/\s+/).slice(0, 6).join('.')}|${size}`;
        const entry = groups.get(key) ?? {
          selector: `${el.tagName.toLowerCase()}${cls ? '.' + cls.trim().split(/\s+/).slice(0, 6).join('.') : ''}`,
          nearestTestId: host?.getAttribute('data-testid') ?? null,
          component: (() => {
            for (let n: Element | null = el; n; n = n.parentElement) {
              if (n.tagName.includes('-')) return n.tagName.toLowerCase();
            }
            return null;
          })(),
          fontSize: size,
          inSharedFormControl: !!el.closest(shared),
          samples: [] as string[],
          count: 0,
        };
        (entry['count'] as number)++;
        const samples = entry['samples'] as string[];
        const t = (el.textContent ?? '').trim().slice(0, 30);
        if (samples.length < 3 && !samples.includes(t)) samples.push(t);
        groups.set(key, entry);
      }
      return {
        state,
        root,
        textLeaves: count,
        minFontPx: min,
        below14: [...groups.values()],
      };
    },
    { root, state },
  );
}

/** The graph frame geometry at this size. */
async function readGraphDom(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(() => {
    const rect = (el: Element | null) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        x: Math.round(r.x),
        y: Math.round(r.y),
        width: Math.round(r.width),
        height: Math.round(r.height),
        right: Math.round(r.right),
        bottom: Math.round(r.bottom),
      };
    };
    const pct = (v: number | undefined) =>
      v === undefined ? null : Math.round((v / window.innerHeight) * 1000) / 10;
    const pane = document.querySelector('.graph-pane');
    const host = document.querySelector('[data-testid="memory-graph-canvas"]');
    const sigma = host?.querySelector('[data-renderer] canvas') ?? null;
    const graphCanvas = document.querySelector('.graph-canvas');
    const frame = rect(pane);
    const canvas = rect(sigma);
    const container = rect(graphCanvas);
    const scrollers: Record<string, unknown>[] = [];
    for (let n = pane?.parentElement ?? null; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (
        n.scrollHeight > n.clientHeight + 1 ||
        n.scrollWidth > n.clientWidth + 1
      ) {
        scrollers.push({
          tag: n.tagName.toLowerCase(),
          testId: n.getAttribute('data-testid'),
          className: (n as HTMLElement).className.toString().slice(0, 80),
          overflowY: cs.overflowY,
          overflowX: cs.overflowX,
          scrollHeight: n.scrollHeight,
          clientHeight: n.clientHeight,
          scrollWidth: n.scrollWidth,
          clientWidth: n.clientWidth,
        });
      }
    }
    const panel = document.querySelector('[data-testid="thoth-section-panel"]');
    const filters = document.querySelector(
      '[data-testid="memory-graph-filters"]',
    );
    const rail = document.querySelector('.graph-rail');
    const tablist = document.querySelector(
      '[data-testid="thoth-section-memory"] [data-testid="memory-view-tablist"]',
    );
    return {
      window: { width: window.innerWidth, height: window.innerHeight },
      frame,
      sigmaCanvas: canvas,
      canvasHost: rect(host),
      canvasContainer: container,
      sigmaCanvasCount: host?.querySelectorAll('canvas').length ?? 0,
      framePercentOfWindowHeight: pct(frame?.height),
      canvasPercentOfWindowHeight: pct(canvas?.height),
      canvasFillsContainer:
        canvas && container
          ? {
              widthGap: container.width - canvas.width,
              heightGap: container.height - canvas.height,
              bottomGap: container.bottom - canvas.bottom,
              fills:
                Math.abs(container.width - canvas.width) <= 1 &&
                Math.abs(container.height - canvas.height) <= 1,
            }
          : null,
      rightGapCanvasToWindow: canvas ? window.innerWidth - canvas.right : null,
      rightGapFrameToWindow: frame ? window.innerWidth - frame.right : null,
      rightGapCanvasToFrame:
        canvas && frame ? frame.right - canvas.right : null,
      bottomGapFrameToWindow: frame ? window.innerHeight - frame.bottom : null,
      document: {
        scrollHeight: document.documentElement.scrollHeight,
        clientHeight: document.documentElement.clientHeight,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      },
      thothPanel: panel
        ? {
            scrollHeight: panel.scrollHeight,
            clientHeight: panel.clientHeight,
            scrollWidth: panel.scrollWidth,
            clientWidth: panel.clientWidth,
            scrolls: panel.scrollHeight > panel.clientHeight + 1,
          }
        : null,
      overflowingAncestors: scrollers,
      tablist: rect(tablist),
      tablistOverflow: tablist
        ? { scrollWidth: tablist.scrollWidth, clientWidth: tablist.clientWidth }
        : null,
      filtersExpanded: filters?.getAttribute('aria-expanded') ?? null,
      railMode: rail ? (rail as HTMLElement).className : null,
      rail: rect(rail),
      inspector: rect(document.querySelector('.graph-inspector')),
      toolbarText: (
        (
          document.querySelector(
            'ptah-memory-graph-toolbar',
          ) as HTMLElement | null
        )?.innerText ?? ''
      )
        .replace(/\s+/g, ' ')
        .slice(0, 300),
    };
  });
}

interface RunResult {
  firstDrawMs: number;
  /** Time until the Sigma canvas exists (the renderer is mounted). */
  canvasMs: number;
  /** Time until the minimap has dots, -1 when it is hidden at this width. */
  minimapMs: number;
  meanFrameMs: number;
  p95FrameMs: number;
  maxFrameMs: number;
  frames: number;
  heapUsedMB: number;
  timedOut: boolean;
  canvasWidth: number;
  canvasHeight: number;
}

/** Click the Graph tab in the page, wait for the first drawn frame, sample frames. */
async function measureGraph(page: Page, cdp: CDPSession): Promise<RunResult> {
  const timing = await page.evaluate(
    async ({ sampleMs, minimapDots }) => {
      const section = document.querySelector(
        '[data-testid="thoth-section-memory"]',
      );
      // By accessible name, which holds before and after the new view tabs.
      const tab = Array.from(
        section?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [],
      ).find((el) =>
        (el.getAttribute('aria-label') ?? el.textContent ?? '')
          .trim()
          .startsWith('Graph'),
      );
      if (!tab) throw new Error('Graph tab not found');
      const raf = () =>
        new Promise<number>((done) => requestAnimationFrame(done));
      const t0 = performance.now();
      tab.click();
      let timedOut = false;
      let canvas: Element | null | undefined;
      let canvasMs = -1;
      let minimapMs = -1;
      for (;;) {
        await raf();
        const host = document.querySelector(
          '[data-testid="memory-graph-canvas"]',
        );
        canvas = host?.querySelector('[data-renderer] canvas');
        const dots = host?.querySelectorAll(minimapDots).length ?? 0;
        if (canvas && canvasMs < 0) canvasMs = performance.now() - t0;
        if (dots > 0 && minimapMs < 0) minimapMs = performance.now() - t0;
        // The canvas announces the loaded graph at every width; the minimap is
        // hidden in a narrow frame, so its dots cannot decide readiness.
        const loaded = host
          ?.querySelector('[data-testid="memory-graph-live"]')
          ?.textContent?.includes('Graph loaded');
        if (canvas && loaded) break;
        if (performance.now() - t0 > 30_000) {
          timedOut = true;
          break;
        }
      }
      await raf();
      await raf();
      const firstDrawMs = performance.now() - t0;
      if (minimapMs < 0 && document.querySelector(minimapDots))
        minimapMs = firstDrawMs;
      const box = canvas?.getBoundingClientRect();
      const stamps: number[] = [];
      const start = performance.now();
      while (performance.now() - start < sampleMs) stamps.push(await raf());
      const intervals = stamps.slice(1).map((t, i) => t - stamps[i]);
      const sorted = [...intervals].sort((a, b) => a - b);
      const mean =
        intervals.reduce((a, b) => a + b, 0) / Math.max(1, intervals.length);
      return {
        firstDrawMs,
        canvasMs,
        minimapMs,
        meanFrameMs: mean,
        p95FrameMs: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
        maxFrameMs: sorted[sorted.length - 1] ?? 0,
        frames: intervals.length,
        timedOut,
        canvasWidth: Math.round(box?.width ?? 0),
        canvasHeight: Math.round(box?.height ?? 0),
      };
    },
    { sampleMs: FRAME_SAMPLE_MS, minimapDots: MINIMAP_DOTS },
  );
  await cdp.send('HeapProfiler.collectGarbage');
  const heap = (await cdp.send('Runtime.getHeapUsage')) as { usedSize: number };
  return { ...timing, heapUsedMB: heap.usedSize / 1_048_576 };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const round = (value: number) => Math.round(value * 10) / 10;

async function openMemory(ui: UiDriver, page: Page): Promise<void> {
  await ui.openTab('memory');
  await expect(memorySection(page)).toBeVisible();
}

/** `ui.openTab` re-applies the stored theme; captures re-apply the theme under test. */
let themeUnderTest: 'dark' | 'light' = 'dark';
async function applyTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  themeUnderTest = theme;
  await setTheme(page, theme);
}

/** Drive ThemeService (dev build `ng` handle), so glass attributes follow. */
async function setServiceTheme(page: Page, name: string): Promise<void> {
  await page.evaluate((name) => {
    const ng = (
      window as unknown as { ng?: { getComponent(el: Element): unknown } }
    ).ng;
    if (!ng) throw new Error('Angular debug handle missing');
    for (const element of Array.from(document.querySelectorAll('*'))) {
      if (!element.tagName.includes('-')) continue;
      const component = ng.getComponent(element) as Record<
        string,
        unknown
      > | null;
      for (const value of Object.values(component ?? {})) {
        const service = value as {
          setTheme?: (theme: string) => void;
          currentTheme?: unknown;
        } | null;
        if (typeof service?.setTheme === 'function' && service.currentTheme) {
          service.setTheme(name);
          return;
        }
      }
    }
    throw new Error('No component exposes ThemeService');
  }, name);
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.getAttribute('data-theme')),
    )
    .toBe(name);
}

async function openKnowledge(
  ui: UiDriver,
  page: Page,
  view: 'boards' | 'library',
): Promise<void> {
  await ui.openTab('knowledge');
  await setTheme(page, themeUnderTest);
  const section = page.locator('[data-testid="thoth-section-knowledge"]');
  await expect(section).toBeVisible();
  const tab = section.locator(`[role="tab"][data-tab-id="${view}"]`);
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

const focused = (page: Page): Promise<Record<string, unknown>> =>
  page.evaluate((): Record<string, unknown> => {
    const k = (window as unknown as { __ptahColor: ColorKit }).__ptahColor;
    return {
      ...k.describe(document.activeElement),
      ring: k.ring(document.activeElement),
    };
  });

/** First draw, frame intervals and heap per graph size; writes perf.json. */
async function measurePerf(
  ui: UiDriver,
  page: Page,
  cdp: CDPSession,
  resize: (size: Size) => Promise<void>,
): Promise<void> {
  const perf: Record<string, unknown> = {
    phase: PHASE,
    viewport: PERF_VIEWPORT,
    runsPerSize: PERF_RUNS,
    frameSampleMs: FRAME_SAMPLE_MS,
    method:
      'Reload; open Memory with an empty graph; switch to List; mock N nodes; click Graph in the page; first draw = Sigma canvas present and graph announced as loaded, then 2 rAFs; medians exclude timed-out runs; frames = rAF intervals over 3 s after first draw; heap = CDP HeapProfiler.collectGarbage then Runtime.getHeapUsage.usedSize.',
    sizes: {} as Record<string, unknown>,
  };
  for (const size of PERF_SIZES) {
    const sizeCorpus = makeMemoryCorpus(size);
    const graph = makeMemoryGraph(sizeCorpus, size);
    const runs: RunResult[] = [];
    for (let run = 0; run < PERF_RUNS; run++) {
      await ui.mockRpc({ 'memory:graph': EMPTY_GRAPH });
      await ui.prepare({
        initialView: 'chat',
        workspaceRoot: MEMORY_WORKSPACE,
        workspaceName: 'ptah-e2e-ws',
      });
      await resize(PERF_VIEWPORT);
      await openMemory(ui, page);
      // The view tab is remembered per session; make sure the Graph view is the one mounted.
      await openView(page, 'graph');
      await expect(
        page.locator('[data-testid="memory-graph-empty"]'),
      ).toBeVisible({ timeout: 30_000 });
      await openView(page, 'list');
      await ui.mockRpc({ 'memory:graph': graph });
      await settled(page);
      runs.push(await measureGraph(page, cdp));
    }
    const completed = runs.filter((r) => !r.timedOut);
    const withMinimap = completed.filter((r) => r.minimapMs >= 0);
    /** Null when no run gives the value. */
    const medianOf = (
      pick: (run: RunResult) => number,
      from: readonly RunResult[] = completed,
    ): number | null => (from.length ? round(median(from.map(pick))) : null);
    (perf['sizes'] as Record<string, unknown>)[String(size)] = {
      nodes: graph.nodes.length,
      edges: graph.edges.length,
      canvas: `${runs[0].canvasWidth}x${runs[0].canvasHeight}`,
      timedOutRuns: runs.length - completed.length,
      median: {
        firstDrawMs: medianOf((r) => r.firstDrawMs),
        canvasMs: medianOf((r) => r.canvasMs),
        minimapMs: medianOf((r) => r.minimapMs, withMinimap),
        meanFrameMs: medianOf((r) => r.meanFrameMs),
        p95FrameMs: medianOf((r) => r.p95FrameMs),
        maxFrameMs: medianOf((r) => r.maxFrameMs),
        heapUsedMB: medianOf((r) => r.heapUsedMB),
      },
      runs: runs.map((r) => ({
        ...r,
        firstDrawMs: round(r.firstDrawMs),
        meanFrameMs: round(r.meanFrameMs),
        p95FrameMs: round(r.p95FrameMs),
        maxFrameMs: round(r.maxFrameMs),
        heapUsedMB: round(r.heapUsedMB),
      })),
    };
    writeFileSync(join(OUT, 'perf.json'), JSON.stringify(perf, null, 2));
  }
}

test('captures the Memory page and measures the graph', async ({
  ui,
  mainWindow: page,
  rendererConsoleErrors,
}) => {
  test.setTimeout(PERF_RUNS * PERF_SIZES.length * 60_000 + 1_200_000);
  mkdirSync(OUT, { recursive: true });
  const consoleErrors: string[] = [];
  const stepErrors: string[] = [];
  // Each console error is tagged with the step that was running, so a
  // boot error from before the mocks is not read as a Memory page error.
  let currentStep = 'boot, before the mocks';
  page.on('console', (message) => {
    if (message.type() === 'error')
      consoleErrors.push(`[${currentStep}] ${message.text().slice(0, 400)}`);
  });
  page.on('pageerror', (error) =>
    consoleErrors.push(
      `[${currentStep}] pageerror: ${error.message.slice(0, 400)}`,
    ),
  );
  /** A failed capture step is recorded and the run continues. */
  const step = async (name: string, fn: () => Promise<void>): Promise<void> => {
    const previous = currentStep;
    currentStep = name;
    try {
      await fn();
    } catch (error) {
      stepErrors.push(
        `${name}: ${(error as Error).message.split('\n')[0].slice(0, 300)}`,
      );
    } finally {
      currentStep = previous;
    }
  };

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('HeapProfiler.enable');
  const resize = async (size: Size): Promise<void> => {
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
  const graphTab = (id: string) =>
    memorySection(page).locator(`[role="tab"][data-tab-id="${id}"]`);
  const backToGraph = async (): Promise<void> => {
    await openMemory(ui, page);
    await setTheme(page, themeUnderTest);
    await openView(page, 'graph');
    await waitForGraphDrawn(page);
    await page.waitForTimeout(1_000);
  };

  const corpus = makeMemoryCorpus(CORPUS_SIZE);
  const capped = makeMemoryGraph(corpus, 150);
  await ui.mockRpc(baseMocks());
  if (PERF_ONLY) {
    currentStep = 'performance only';
    await measurePerf(ui, page, cdp, resize);
    writeFileSync(
      join(OUT, 'run.json'),
      JSON.stringify({ consoleErrors: [...new Set(consoleErrors)] }, null, 2),
    );
    return;
  }
  currentStep = 'reload with mocks';
  await ui.prepare({
    initialView: 'chat',
    workspaceRoot: MEMORY_WORKSPACE,
    workspaceName: 'ptah-e2e-ws',
  });
  currentStep = 'first Memory graph at 1920';
  await resize(W1920);
  await openMemory(ui, page);
  await openView(page, 'graph');
  await waitForGraphDrawn(page);
  // The force layout stops after 4 s; capture the settled graph.
  await page.waitForTimeout(5_000);
  await installColorKit(page);

  const images: string[] = [];
  const dom: Record<string, unknown> = {
    graph: {
      nodes: capped.nodes.length,
      edges: capped.edges.length,
      totalMatching: capped.totalMatching,
    },
  };
  const contrast: Record<string, unknown> = {};
  const fonts: Record<string, unknown>[] = [];
  const keyboard: Record<string, unknown> = {};
  const motion: Record<string, unknown> = {};
  const sizes = [
    ['1920x1080', W1920],
    ['1280x800', W1280],
    ['3440x1440', W3440],
    ['390x844', W390],
  ] as const;

  // 1. Default Graph view at every size, both themes; geometry in dark.
  for (const theme of ['dark', 'light'] as const) {
    await applyTheme(page, theme);
    await page.waitForTimeout(800);
    for (const [label, size] of sizes) {
      await step(`graph ${label} ${theme}`, async () => {
        await resize(size);
        await page.waitForTimeout(1_000);
        images.push(await shot(page, `graph-${label}-${theme}`));
        if (theme === 'dark') dom[label] = await readGraphDom(page);
      });
    }
  }

  // 2. States at 1920x1080, both themes.
  for (const theme of ['dark', 'light'] as const) {
    await resize(W1920);
    await applyTheme(page, theme);
    await page.waitForTimeout(800);
    const filters = page.locator('[data-testid="memory-graph-filters"]');
    await step(`filters ${theme}`, async () => {
      const wasOpen = (await filters.getAttribute('aria-expanded')) === 'true';
      dom[`filtersDefaultOpen-1920x1080-${theme}`] = wasOpen;
      if (!wasOpen) await filters.click();
      await expect(
        page.locator('[data-testid="memory-graph-rail"]'),
      ).toBeVisible();
      await page.waitForTimeout(500);
      images.push(await shot(page, `filters-open-1920x1080-${theme}`));
    });
    await step(`contrast memory ${theme}`, async () => {
      contrast[`memory-${theme}`] = await measureContrast(page, 'memory');
    });
    if (theme === 'dark') {
      await step('fonts graph', async () => {
        fonts.push(
          await scanFonts(
            page,
            '[data-testid="thoth-section-memory"]',
            'graph + filter panel 1920',
          ),
        );
        fonts.push(
          await scanFonts(
            page,
            '[data-testid="thoth-section-nav"]',
            'thoth sidebar (shell, info)',
          ),
        );
      });
    }
    await step(`summary ${theme}`, async () => {
      await page.locator('[data-testid="memory-graph-summary-btn"]').click();
      await expect(
        page.locator('[data-testid="memory-graph-summary"]'),
      ).toBeVisible();
      await page.waitForTimeout(400);
      images.push(await shot(page, `summary-open-1920x1080-${theme}`));
      if (theme === 'dark') {
        fonts.push(
          await scanFonts(
            page,
            '[data-testid="thoth-section-memory"]',
            'graph summary open',
          ),
        );
      }
      await page.locator('[data-testid="memory-graph-summary-btn"]').click();
      await expect(
        page.locator('[data-testid="memory-graph-summary"]'),
      ).toHaveCount(0);
    });
    await step(`inspector ${theme}`, async () => {
      const host = page.locator('[data-testid="memory-graph-canvas"]');
      await host.focus();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
      const inspector = page.locator('[data-testid="memory-inspector"]');
      try {
        await expect(inspector).toBeVisible({ timeout: 3_000 });
        keyboard[`inspectorOpenedBy-${theme}`] =
          'ArrowRight + Enter on the canvas';
      } catch {
        await page.locator('[data-testid="memory-graph-summary-btn"]').click();
        await page
          .locator('[data-testid="memory-graph-summary"] ol button')
          .first()
          .click();
        await expect(inspector).toBeVisible();
        keyboard[`inspectorOpenedBy-${theme}`] =
          'Graph summary > Most connected (keyboard path failed)';
      }
      keyboard[`inspectorFocusAfterOpen-${theme}`] = await focused(page);
      await page.waitForTimeout(500);
      images.push(await shot(page, `inspector-open-1920x1080-${theme}`));
      if (theme === 'dark') {
        dom['inspector-1920x1080'] = await readGraphDom(page);
        fonts.push(
          await scanFonts(
            page,
            '[data-testid="thoth-section-memory"]',
            'inspector open',
          ),
        );
      }
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      if (await inspector.isVisible()) await page.keyboard.press('Escape');
      await expect(inspector).toHaveCount(0);
      keyboard[`inspectorFocusAfterClose-${theme}`] = await focused(page);
      if (
        await page.locator('[data-testid="memory-graph-summary"]').isVisible()
      ) {
        await page.locator('[data-testid="memory-graph-summary-btn"]').click();
      }
    });
    await step(`keyboard ${theme}`, async () => {
      await page.evaluate(() =>
        (document.activeElement as HTMLElement | null)?.blur(),
      );
      const stops: Record<string, unknown>[] = [];
      let reachedTabs = -1;
      for (let i = 0; i < 60; i++) {
        await page.keyboard.press('Tab');
        const f = await focused(page);
        stops.push(f);
        if (f['tabId'] && f['inMemory']) {
          reachedTabs = i + 1;
          break;
        }
      }
      keyboard[`tabStopsToViewTabs-${theme}`] = {
        pressesToReachViewTabs: reachedTabs,
        stops,
      };
      if (reachedTabs > 0) {
        await page.keyboard.press('ArrowRight');
        await page.waitForTimeout(500);
        const afterRight = await focused(page);
        const listSelected =
          await graphTab('list').getAttribute('aria-selected');
        await page.keyboard.press('ArrowLeft');
        await page.waitForTimeout(500);
        const afterLeft = await focused(page);
        const graphSelected =
          await graphTab('graph').getAttribute('aria-selected');
        await page.keyboard.press('End');
        const afterEnd = await focused(page);
        await page.keyboard.press('Home');
        const afterHome = await focused(page);
        await openView(page, 'graph');
        await waitForGraphDrawn(page);
        await page.waitForTimeout(800);
        await graphTab('graph').focus();
        const after: Record<string, unknown>[] = [];
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press('Tab');
          after.push(await focused(page));
        }
        keyboard[`viewTabArrows-${theme}`] = {
          afterRight,
          listSelected,
          afterLeft,
          graphSelected,
          afterEnd,
          afterHome,
          nextTwelveStopsFromGraphTab: after,
        };
      }
    });
    await step(`fullscreen ${theme}`, async () => {
      const button = page.locator('[data-testid="memory-graph-fullscreen"]');
      const isFull = async () =>
        (await page.locator('.graph-pane.is-fullscreen').count()) > 0;
      /** Selection as the graph state and the canvas input see it (dev build `ng` handle). */
      const selection = () =>
        page.evaluate(() => {
          const ngx = (
            window as unknown as { ng?: { getComponent(el: Element): unknown } }
          ).ng;
          const view = document.querySelector('ptah-memory-graph-view');
          const canvasEl = document.querySelector('ptah-memory-graph-canvas');
          const viewCmp =
            view && ngx
              ? (ngx.getComponent(view) as {
                  state?: { selectedIds?: () => string[] };
                })
              : null;
          const canvasCmp =
            canvasEl && ngx
              ? (ngx.getComponent(canvasEl) as { selectedIds?: () => string[] })
              : null;
          return {
            stateSelectedIds: viewCmp?.state?.selectedIds?.().length ?? null,
            canvasSelectedIds: canvasCmp?.selectedIds?.().length ?? null,
            inspectorOpen:
              document.querySelectorAll('[data-testid="memory-inspector"]')
                .length > 0,
          };
        });
      const before = await selection();
      await button.focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('.graph-pane.is-fullscreen')).toHaveCount(1);
      await page.waitForTimeout(800);
      const onEnter = await focused(page);
      images.push(await shot(page, `fullscreen-1920x1080-${theme}`));
      // Escape with focus where entering put it (the canvas).
      const selectionAtEscape = await selection();
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      const exitedByEscapeFromCanvas = !(await isFull());
      const focusAfterCanvasEscape = await focused(page);
      let exitedViaButton = false;
      if (!exitedByEscapeFromCanvas) {
        await button.click();
        await page.waitForTimeout(300);
        exitedViaButton = !(await isFull());
      }
      // Tab trap, then Escape from a control inside the frame.
      await button.focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('.graph-pane.is-fullscreen')).toHaveCount(1);
      await page.waitForTimeout(500);
      const trap: boolean[] = [];
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press('Tab');
        trap.push(
          await page.evaluate(
            () => !!document.activeElement?.closest('.graph-pane'),
          ),
        );
      }
      for (let i = 0; i < 5; i++) {
        await page.keyboard.press('Shift+Tab');
        trap.push(
          await page.evaluate(
            () => !!document.activeElement?.closest('.graph-pane'),
          ),
        );
      }
      const focusBeforeEscape = await focused(page);
      let escapes = 0;
      while ((await isFull()) && escapes < 4) {
        await page.keyboard.press('Escape');
        escapes++;
        await page.waitForTimeout(250);
      }
      const exited = !(await isFull());
      const focusAfterExit = await focused(page);
      if (!exited) await button.click();
      keyboard[`fullscreen-${theme}`] = {
        selectionBefore: before,
        selectionAtEscape,
        focusOnEnter: onEnter,
        exitedByEscapeFromCanvas,
        focusAfterCanvasEscape,
        exitedViaButton,
        tabPressesInside: trap.filter(Boolean).length,
        tabPressesTotal: trap.length,
        focusBeforeEscape,
        escapesToExit: escapes,
        exited,
        focusAfterExit,
      };
      await expect(page.locator('.graph-pane.is-fullscreen')).toHaveCount(0);
    });
    for (const view of ['list', 'timeline', 'code', 'health'] as const) {
      await step(`${view} ${theme}`, async () => {
        await openView(page, view);
        await page.waitForTimeout(1_200);
        images.push(await shot(page, `${view}-1920x1080-${theme}`));
        if (theme === 'dark') {
          fonts.push(
            await scanFonts(
              page,
              '[data-testid="thoth-section-memory"]',
              `${view} view`,
            ),
          );
        }
      });
    }
    await step(`knowledge ${theme}`, async () => {
      await openKnowledge(ui, page, 'boards');
      await page.waitForTimeout(1_000);
      images.push(await shot(page, `knowledge-boards-1920x1080-${theme}`));
      contrast[`knowledge-boards-${theme}`] = await measureContrast(
        page,
        'knowledge',
      );
      if (theme === 'dark') {
        fonts.push(
          await scanFonts(
            page,
            '[data-testid="thoth-section-knowledge"]',
            'knowledge boards',
          ),
        );
        dom['knowledge-1920x1080'] = await page.evaluate(() => {
          const panel = document.querySelector(
            '[data-testid="thoth-section-panel"]',
          );
          return {
            panel: panel
              ? {
                  scrollHeight: panel.scrollHeight,
                  clientHeight: panel.clientHeight,
                }
              : null,
            tabs: Array.from(
              document.querySelectorAll(
                '[data-testid="thoth-section-knowledge"] [role="tab"]',
              ),
            ).map((t) => t.getAttribute('aria-label')),
            sidebarKnowledge:
              (
                document.querySelector(
                  '#thoth-tab-knowledge',
                ) as HTMLElement | null
              )?.innerText ?? null,
            sidebarMemory:
              (
                document.querySelector(
                  '#thoth-tab-memory',
                ) as HTMLElement | null
              )?.innerText ?? null,
          };
        });
      }
      const nav = page.locator('[data-testid="thoth-section-nav"]');
      await nav.screenshot({
        ...jpeg,
        path: join(OUT, `${PHASE}-thoth-sidebar-1920x1080-${theme}.jpg`),
      });
      images.push(`${PHASE}-thoth-sidebar-1920x1080-${theme}.jpg`);
      await openKnowledge(ui, page, 'library');
      await page.waitForTimeout(1_200);
      images.push(await shot(page, `knowledge-library-1920x1080-${theme}`));
      contrast[`knowledge-library-${theme}`] = await measureContrast(
        page,
        'knowledge',
      );
      if (theme === 'dark') {
        fonts.push(
          await scanFonts(
            page,
            '[data-testid="thoth-section-knowledge"]',
            'knowledge library',
          ),
        );
      }
    });
    await step(`back to graph ${theme}`, backToGraph);
  }

  // 3. Phone, both themes.
  for (const theme of ['dark', 'light'] as const) {
    await applyTheme(page, theme);
    await resize(W390);
    await page.waitForTimeout(800);
    await step(`phone filters ${theme}`, async () => {
      const filtersBtn = page.locator('[data-testid="memory-graph-filters"]');
      const railState = () =>
        page.evaluate(() => ({
          rail: !!document.querySelector('[data-testid="memory-graph-rail"]'),
          expanded:
            document
              .querySelector('[data-testid="memory-graph-filters"]')
              ?.getAttribute('aria-expanded') ?? null,
          active: (
            document.activeElement?.getAttribute('data-testid') ??
            document.activeElement?.tagName ??
            ''
          ).toString(),
        }));
      const before = await railState();
      // An "open" choice made at a wide size can already show the sheet here.
      if (!before.rail) await filtersBtn.click();
      const timeline: Record<string, unknown>[] = [];
      for (const wait of [0, 100, 300, 1_000]) {
        await page.waitForTimeout(wait);
        timeline.push({ afterMs: wait, ...(await railState()) });
      }
      keyboard[`phoneFilterSheet-${theme}`] = { before, timeline };
      if (
        !(await page.locator('[data-testid="memory-graph-rail"]').isVisible())
      ) {
        // Second attempt with the keyboard, to separate a click problem from a closing panel.
        await filtersBtn.focus();
        await page.keyboard.press('Enter');
        await page.waitForTimeout(300);
        keyboard[`phoneFilterSheetKeyboard-${theme}`] = await railState();
      }
      images.push(await shot(page, `filter-sheet-390x844-${theme}`));
      if (theme === 'dark') {
        dom['filter-sheet-390x844'] = await readGraphDom(page);
        fonts.push(
          await scanFonts(
            page,
            '[data-testid="thoth-section-memory"]',
            'phone filter sheet',
          ),
        );
      }
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      if (await page.locator('[data-testid="memory-graph-rail"]').isVisible()) {
        await page
          .locator('[data-testid="memory-graph-rail"]')
          .getByRole('button', { name: 'Done' })
          .click();
      }
    });
    await step(`phone knowledge ${theme}`, async () => {
      await openKnowledge(ui, page, 'boards');
      await page.waitForTimeout(1_000);
      images.push(await shot(page, `knowledge-boards-390x844-${theme}`));
      await openKnowledge(ui, page, 'library');
      await page.waitForTimeout(1_200);
      images.push(await shot(page, `knowledge-library-390x844-${theme}`));
      if (theme === 'dark') {
        dom['knowledge-390x844'] = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          section: (() => {
            const s = document.querySelector(
              '[data-testid="thoth-section-knowledge"]',
            );
            return s
              ? { scrollWidth: s.scrollWidth, clientWidth: s.clientWidth }
              : null;
          })(),
        }));
        fonts.push(
          await scanFonts(
            page,
            '[data-testid="thoth-section-knowledge"]',
            'phone knowledge library',
          ),
        );
      }
    });
    await step(`phone back ${theme}`, backToGraph);
  }

  // 4. prefers-reduced-motion: drawer and panel transitions.
  await applyTheme(page, 'dark');
  const readMotion = async (selector: string) =>
    page.evaluate((selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const cs = getComputedStyle(el);
      return {
        selector,
        transitionDuration: cs.transitionDuration,
        transitionProperty: cs.transitionProperty,
        animationName: cs.animationName,
        reduceMatches: matchMedia('(prefers-reduced-motion: reduce)').matches,
      };
    }, selector);
  for (const mode of ['no-preference', 'reduce'] as const) {
    await step(`motion ${mode}`, async () => {
      await cdp.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: mode }],
      });
      await resize(W1280);
      await page.waitForTimeout(600);
      const filters = page.locator('[data-testid="memory-graph-filters"]');
      if ((await filters.getAttribute('aria-expanded')) !== 'true')
        await filters.click();
      await expect(
        page.locator('[data-testid="memory-graph-rail"]'),
      ).toBeVisible();
      const overlay = await readMotion('.graph-rail');
      await filters.click();
      await resize(W1920);
      await page.waitForTimeout(600);
      const host = page.locator('[data-testid="memory-graph-canvas"]');
      await host.focus();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
      await expect(
        page.locator('[data-testid="memory-inspector"]'),
      ).toBeVisible();
      const inspector = await readMotion('.graph-inspector');
      const tab = await readMotion(
        '[data-testid="thoth-section-memory"] [role="tab"][aria-selected="true"]',
      );
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      if (await page.locator('[data-testid="memory-inspector"]').isVisible())
        await page.keyboard.press('Escape');
      motion[mode] = {
        overlayFilterPanel1280: overlay,
        inspectorDrawer1920: inspector,
        activeViewTab: tab,
      };
    });
  }
  await cdp.send('Emulation.setEmulatedMedia', { features: [] });

  writeFileSync(join(OUT, 'dom.json'), JSON.stringify(dom, null, 2));
  writeFileSync(join(OUT, 'contrast.json'), JSON.stringify(contrast, null, 2));
  writeFileSync(join(OUT, 'fonts.json'), JSON.stringify(fonts, null, 2));
  writeFileSync(
    join(OUT, 'keyboard.json'),
    JSON.stringify({ keyboard, motion }, null, 2),
  );

  // 5. Performance, same method as the before run.
  if (!SKIP_PERF) await measurePerf(ui, page, cdp, resize);

  // 6. ptah-glass at 1920x1080, canvas after resize / full screen / theme
  // switch, Clusters mode, search states. Runs after the measurements so the
  // extra theme and view states cannot change them.
  await ui.mockRpc(baseMocks());
  await ui.prepare({
    initialView: 'chat',
    workspaceRoot: MEMORY_WORKSPACE,
    workspaceName: 'ptah-e2e-ws',
  });
  await resize(W1920);
  await openMemory(ui, page);
  await openView(page, 'graph');
  await waitForGraphDrawn(page);
  await page.waitForTimeout(5_000);
  await installColorKit(page);
  const extra: Record<string, unknown> = {};
  const filtersButton = page.locator('[data-testid="memory-graph-filters"]');
  const setFilters = async (open: boolean): Promise<void> => {
    if (
      ((await filtersButton.getAttribute('aria-expanded')) === 'true') !==
      open
    ) {
      await filtersButton.click();
    }
    await page.waitForTimeout(400);
  };
  const themeAttributes = () =>
    page.evaluate(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      mode: document.documentElement.getAttribute('data-theme-mode'),
      glass: document.documentElement.getAttribute('data-glass'),
    }));
  for (const name of ['ptah-glass', 'ptah-glass-light'] as const) {
    await step(`glass ${name}`, async () => {
      await setServiceTheme(page, name);
      await page.waitForTimeout(1_200);
      extra[`attributes-${name}`] = await themeAttributes();
      images.push(await shot(page, `${name}-graph-1920x1080`));
      await setFilters(true);
      images.push(await shot(page, `${name}-filters-open-1920x1080`));
      contrast[`memory-${name}`] = await measureContrast(page, 'memory');
      await setFilters(false);
      const tab = memorySection(page).locator(
        '[role="tab"][data-tab-id="graph"]',
      );
      await tab.focus();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowLeft');
      await page.waitForTimeout(800);
      extra[`tabFocusRing-${name}`] = await focused(page);
      images.push(await shot(page, `${name}-tab-focus-1920x1080`));
      await waitForGraphDrawn(page);
    });
  }
  for (const theme of ['dark', 'light'] as const) {
    await step(`canvas states ${theme}`, async () => {
      await applyTheme(page, theme);
      await resize(W1920);
      await page.waitForTimeout(1_000);
      await resize(W1280);
      await page.waitForTimeout(1_000);
      await resize(W1920);
      await page.waitForTimeout(1_000);
      images.push(await shot(page, `after-window-resize-1920x1080-${theme}`));
      const button = page.locator('[data-testid="memory-graph-fullscreen"]');
      await button.click();
      await expect(page.locator('.graph-pane.is-fullscreen')).toHaveCount(1);
      await page.waitForTimeout(800);
      extra[`fullscreenGeometry-${theme}`] = await page.evaluate(() => {
        const pane = document.querySelector(
          '.graph-pane.is-fullscreen',
        ) as HTMLElement;
        const r = pane.getBoundingClientRect();
        const top = document.elementFromPoint(
          window.innerWidth - 8,
          window.innerHeight / 2,
        );
        return {
          pane: { x: r.x, y: r.y, width: r.width, height: r.height },
          rightEdgeInsidePane: !!top && pane.contains(top),
        };
      });
      await button.click();
      await expect(page.locator('.graph-pane.is-fullscreen')).toHaveCount(0);
      await page.waitForTimeout(1_000);
      images.push(await shot(page, `after-fullscreen-exit-1920x1080-${theme}`));
    });
    await step(`clusters ${theme}`, async () => {
      await setFilters(true);
      const groupBy = async (name: string): Promise<void> => {
        await page
          .getByTestId('memory-graph-group-by')
          .getByRole('combobox')
          .click();
        await page.getByRole('option', { name, exact: true }).click();
      };
      await groupBy('Subject');
      await page.waitForTimeout(2_000);
      images.push(await shot(page, `clusters-1920x1080-${theme}`));
      await groupBy('None');
      await page.waitForTimeout(1_000);
      await setFilters(false);
    });
  }
  await step('search states', async () => {
    await applyTheme(page, 'dark');
    const search = page.locator('[data-testid="memory-graph-search"]');
    extra['matchLineWithoutQuery'] = await page
      .locator('[data-testid="memory-graph-match-line"]')
      .count();
    await search.fill('zzqx-no-such-memory');
    await page.waitForTimeout(800);
    images.push(await shot(page, `search-no-match-1920x1080-dark`));
    await search.fill('');
    await resize(W390);
    await page.waitForTimeout(1_000);
    images.push(await shot(page, `phone-graph-390x844-dark`));
    dom['phone-after-resize-390x844'] = await readGraphDom(page);
    await page.locator('[data-testid="memory-graph-search-toggle"]').click();
    await page.waitForTimeout(500);
    images.push(await shot(page, `phone-search-open-390x844-dark`));
    await page.keyboard.press('Escape');
  });
  writeFileSync(join(OUT, 'extra.json'), JSON.stringify(extra, null, 2));
  writeFileSync(join(OUT, 'dom.json'), JSON.stringify(dom, null, 2));
  writeFileSync(join(OUT, 'contrast.json'), JSON.stringify(contrast, null, 2));

  const calls = await ui.getAllObservedCalls();
  const methods = [...new Set(calls.map((call) => call.method))].sort();
  writeFileSync(
    join(OUT, 'run.json'),
    JSON.stringify(
      {
        images,
        stepErrors,
        rpcMethodsCalled: methods,
        // Errors from app launch come before this test installs its mocks.
        consoleErrors: [
          ...new Set([
            ...rendererConsoleErrors.map((text) => `[app launch] ${text}`),
            ...consoleErrors,
          ]),
        ],
      },
      null,
      2,
    ),
  );
  expect(stepErrors, 'capture steps that failed').toEqual([]);
});
