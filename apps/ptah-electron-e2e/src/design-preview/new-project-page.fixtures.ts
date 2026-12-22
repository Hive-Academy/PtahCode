/**
 * Fixtures and helpers for the New Project visual flow shot
 * (`new-project-page.shot.ts`).
 *
 * The shot runs the REAL app against an isolated profile: a temporary home
 * directory, a temporary database (the launcher sets `PTAH_DB_PATH`) and a
 * scratch workspace. Only the model call that reads the user's text
 * (`harness:extract-facts`) is answered here, because it needs a configured
 * provider. Everything else, including `harness:start-new-project` and
 * `harness:get-project-state`, is the real host handler.
 *
 * Helpers live in this file so no existing support file changes.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  test as base,
  type CDPSession,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import type { ProjectState } from '@ptah-extension/shared';
import { attachAppLogsOnFailure } from '../support/attach-app-logs';
import { setTheme, type AxeTheme } from '../support/axe';
import { launchPtah } from '../support/electron-launcher';
import { UiDriver } from '../support/ui-driver';

// ---------------------------------------------------------------------------
// Paths and options
// ---------------------------------------------------------------------------

const ROOT = resolve(__dirname, '../../../..');

export const OUT_DIR = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ??
    '.ptah/specs/TASK_2026_2581_3947/screenshots/electron',
);

/** The valid ProjectState every scenario state is derived from. */
const BASE_STATE_FILE = resolve(
  ROOT,
  process.env['PTAH_SHOT_STATE_JSON'] ??
    '.ptah/specs/TASK_2026_2581_3947/prototype/v3/dashboard-data.json',
);

export const THEMES: readonly AxeTheme[] = ['dark', 'light'];

/** Viewport (CSS px) per capture width. */
export const VIEWPORTS: Readonly<
  Record<number, { width: number; height: number }>
> = {
  1280: { width: 1280, height: 900 },
  768: { width: 768, height: 1024 },
  390: { width: 390, height: 844 },
  1600: { width: 1600, height: 1000 },
  1920: { width: 1920, height: 1080 },
};

const BOOT_TIMEOUT_MS = 120_000;

/** Set `PTAH_SHOT_MOCK_START=1` when the real start call cannot run in this environment. */
export const MOCK_START = process.env['PTAH_SHOT_MOCK_START'] === '1';

// ---------------------------------------------------------------------------
// Playwright fixtures: isolated home, scratch workspace, real RPC
// ---------------------------------------------------------------------------

export interface NewProjectFixtures {
  /** Scratch workspace folder (real path) the app opens. Removed afterwards. */
  workspace: string;
  /** Isolated `os.homedir()` for the launched app. Removed afterwards. */
  ptahHome: string;
  electronApp: ElectronApplication;
  mainWindow: Page;
  /** Used for `pushEvent` and `goto` only; no RPC is faked by it. */
  ui: UiDriver;
}

function removeQuietly(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    // SQLite and file watchers can hold handles past exit on Windows; a leaked temp dir is not a failure.
  }
}

export const test = base.extend<NewProjectFixtures>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ptah-np-shot-ws-')));
    try {
      await use(dir);
    } finally {
      removeQuietly(dir);
    }
  },

  // eslint-disable-next-line no-empty-pattern
  ptahHome: async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'ptah-np-shot-home-'));
    try {
      await use(dir);
    } finally {
      removeQuietly(dir);
    }
  },

  electronApp: async ({ workspace, ptahHome }, use, testInfo) => {
    // The first non-flag argument is the workspace root (see bootstrap.ts).
    const app = await launchPtah({
      args: [workspace],
      env: { HOME: ptahHome, USERPROFILE: ptahHome },
      timeout: BOOT_TIMEOUT_MS,
    });
    try {
      await use(app);
    } finally {
      await attachAppLogsOnFailure(app, testInfo);
      await app.close().catch(() => undefined);
    }
  },

  mainWindow: async ({ electronApp }, use) => {
    await use(await electronApp.firstWindow({ timeout: BOOT_TIMEOUT_MS }));
  },

  ui: async ({ electronApp, mainWindow }, use) => {
    await mainWindow.waitForLoadState('domcontentloaded');
    await mainWindow
      .locator('ptah-electron-shell')
      .waitFor({ state: 'visible', timeout: BOOT_TIMEOUT_MS });
    await use(new UiDriver(electronApp, mainWindow));
  },
});

export const expect = base.expect;

// ---------------------------------------------------------------------------
// RPC overlay: answer chosen methods, pass every other call to the real handler
// ---------------------------------------------------------------------------

/**
 * Puts a listener in front of the real `rpc` handler. A call whose method is
 * in `replies` is answered with that data; every other call reaches the real
 * handler unchanged. Calling it again merges more replies.
 */
export async function installRpcOverlay(
  app: ElectronApplication,
  replies: Record<string, unknown>,
): Promise<void> {
  await app.evaluate(({ ipcMain }, mocks) => {
    const g = globalThis as unknown as {
      __npOverlay?: { mocks: Record<string, unknown> };
    };
    if (g.__npOverlay) {
      Object.assign(g.__npOverlay.mocks, mocks);
      return;
    }
    const overlay = { mocks: { ...mocks } };
    g.__npOverlay = overlay;
    const originals = ipcMain.listeners('rpc') as ((
      ...args: unknown[]
    ) => unknown)[];
    ipcMain.removeAllListeners('rpc');
    ipcMain.on('rpc', (event, message: unknown) => {
      const envelope = (message ?? {}) as Record<string, unknown>;
      const call = (envelope['payload'] ?? envelope) as Record<string, unknown>;
      const method = call['method'];
      if (
        typeof method === 'string' &&
        Object.prototype.hasOwnProperty.call(overlay.mocks, method)
      ) {
        const correlationId = (call['correlationId'] ??
          call['requestId'] ??
          '') as string;
        event.sender.send('to-renderer', {
          type: 'rpc:response',
          correlationId,
          success: true,
          data: overlay.mocks[method],
        });
        return;
      }
      for (const original of originals) original(event, message);
    });
  }, replies);
}

// ---------------------------------------------------------------------------
// Start screen content
// ---------------------------------------------------------------------------

export const SAMPLE_TEXT =
  'A paid community where creators run their own spaces and members subscribe. ' +
  'We want to launch in three months. Members should be able to pay by card, and ' +
  'creators should get paid every month.';

/** What the mocked `harness:extract-facts` returns: three facts and two unknown ones. */
export const EXTRACTED_FACTS = {
  success: true,
  facts: [
    {
      id: 'f-what',
      label: 'What it is',
      value: 'A paid community where creators run their own spaces',
      source: 'text',
      quote: 'A paid community where creators run their own spaces',
    },
    {
      id: 'f-launch',
      label: 'When to launch',
      value: 'In about three months',
      source: 'text',
      quote: 'We want to launch in three months.',
    },
    {
      id: 'f-pay',
      label: 'How members pay',
      value: 'By card',
      source: 'text',
      quote: 'Members should be able to pay by card',
    },
    {
      id: 'f-where',
      label: 'Where it runs',
      value: null,
      source: 'unknown',
      why: 'Your text does not say if this is a website, an app or both.',
    },
    {
      id: 'f-budget',
      label: 'Budget',
      value: null,
      source: 'unknown',
      why: 'Your text does not give a budget.',
    },
  ],
  groups: [
    {
      id: 'g-creators',
      label: 'Creators',
      description: 'Run a space and set the price',
      source: 'text',
    },
    {
      id: 'g-members',
      label: 'Members',
      description: 'Subscribe and join spaces',
      source: 'text',
    },
  ],
};

/** Reply used only when `PTAH_SHOT_MOCK_START=1` replaces the real start call. */
export const MOCKED_START_REPLY = {
  success: true,
  seedPrompt: 'Start the project from the confirmed facts.',
  plugins: { enabledBundled: [], missingExternal: [], availableSkillIds: [] },
  stateSeeded: true,
};

// ---------------------------------------------------------------------------
// Project state fixtures
// ---------------------------------------------------------------------------

export type StateVariant =
  'waiting' | 'working' | 'costly-decided' | 'removed-part' | 'long';

let revisionCounter = 100;

function readBaseState(): ProjectState {
  return JSON.parse(readFileSync(BASE_STATE_FILE, 'utf8')) as ProjectState;
}

/** A sentence block that fills a text field up to `chars` (limit is 1,500 per text). */
function longText(seed: string, chars: number): string {
  let text = seed;
  const filler =
    ' This sentence is only here to show how a long text wraps inside the card.';
  while (text.length + filler.length <= chars) text += filler;
  return text;
}

/** Copies `source` `count` times with unique ids, so lists grow without breaking references. */
function grow<T extends { id: string }>(
  source: readonly T[],
  count: number,
  tune: (copy: T, index: number) => void,
): T[] {
  const copies: T[] = [];
  for (let index = 0; index < count; index += 1) {
    const copy = structuredClone(source[index % source.length]);
    copy.id = `${copy.id}-x${index + 1}`.slice(0, 48);
    tune(copy, index);
    copies.push(copy);
  }
  return [...source, ...copies];
}

/**
 * One variant of the prototype state. A new `revision` and `updatedAt` every
 * call, so a pull always looks like a real update.
 *
 * - `waiting`: stage 3, one normal and two costly decisions open (the base file).
 * - `working`: nothing open and every question answered, so the page says the agent is working.
 * - `costly-decided`: both costly decisions recorded in the file, not yet confirmed on the page.
 * - `removed-part`: a second part left out of the map.
 * - `long`: long texts and long lists.
 */
export function buildState(variant: StateVariant): ProjectState {
  const state = readBaseState();
  revisionCounter += 1;
  state.revision = revisionCounter;
  state.updatedAt = new Date().toISOString();

  switch (variant) {
    case 'waiting':
      state.status = 'waiting';
      break;
    case 'working':
      state.status = 'working';
      for (const decision of state.decisions) {
        if (decision.status === 'open') decision.status = 'deferred';
      }
      for (const question of state.questions) {
        question.answer ??= 'Not decided yet';
      }
      break;
    case 'costly-decided':
      state.status = 'waiting';
      for (const decision of state.decisions) {
        if (decision.expensive === true && decision.status === 'open') {
          decision.status = 'decided';
          decision.answer = decision.options[0]?.id ?? decision.answer;
        }
      }
      break;
    case 'removed-part':
      state.status = 'waiting';
      for (const part of state.parts) {
        if (part.id === 'audit') {
          part.included = false;
          part.removable = true;
        }
      }
      break;
    case 'long':
      state.status = 'waiting';
      state.title = longText(
        'A very long project title that keeps going to show how the header wraps',
        180,
      );
      state.summary = longText('Sample data for the design check.', 900);
      for (const decision of state.decisions) {
        decision.title = longText(decision.title, 160);
        decision.explain = longText(decision.explain, 1_100);
      }
      state.risks = grow(state.risks ?? [], 24, (copy, index) => {
        copy.label = longText(`Long risk ${index + 1}.`, 240);
        copy.why = longText(copy.why, 500);
      });
      state.entities = grow(state.entities ?? [], 24, (copy, index) => {
        copy.name = `Record with a long name number ${index + 1}`;
        copy.note = longText(copy.note ?? '', 300);
      });
      state.features = grow(state.features ?? [], 20, (copy, index) => {
        copy.label = longText(`Feature ${index + 1}.`, 120);
        copy.description = longText(copy.description ?? '', 400);
      });
      break;
  }
  return state;
}

// ---------------------------------------------------------------------------
// Project state file: written into the scratch workspace, then pulled
// ---------------------------------------------------------------------------

export function projectStatePath(workspace: string): string {
  return join(workspace, '.ptah', 'project-state.json');
}

/** `null` removes the file; a string is written as it is (for a corrupt file). */
export function writeProjectState(
  workspace: string,
  content: ProjectState | string | null,
): void {
  const file = projectStatePath(workspace);
  if (content === null) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    typeof content === 'string'
      ? content
      : JSON.stringify(content, null, 2) + '\n',
    'utf8',
  );
}

export function projectStateExists(workspace: string): boolean {
  return existsSync(projectStatePath(workspace));
}

/** The page pulls the file when the window gets focus again. */
export async function pullOnFocus(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
}

/**
 * Sends `project-state:changed` with a refused change to the renderer, on the
 * same `to-renderer` channel the host uses. The root key is the workspace path
 * the way `normalizeProjectRoot` writes it.
 */
export async function pushRejectedChange(
  ui: UiDriver,
  workspace: string,
): Promise<void> {
  await ui.pushEvent({
    type: 'project-state:changed',
    payload: {
      rootKey: normalizeRoot(workspace),
      outcome: {
        kind: 'rejected',
        at: new Date().toISOString(),
        issues: [
          {
            path: 'decisions[1].options',
            message: 'A decision needs at least two options.',
          },
          {
            path: 'roadmap[3].dependsOnParts[0]',
            message: 'The part "billing-2" does not exist.',
          },
        ],
      },
    },
  });
}

/** Same rules as `normalizeProjectRoot` in `libs/shared`. */
function normalizeRoot(path: string): string {
  let key = path.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  const hasDrive = /^[A-Za-z]:/.test(key);
  if (hasDrive) key = key.toLowerCase();
  if (key.length > 1 && key.endsWith('/')) key = key.slice(0, -1);
  if (hasDrive && key.length === 2) key = `${key}/`;
  return key;
}

// ---------------------------------------------------------------------------
// Renderer access (development renderer exposes `ng`)
// ---------------------------------------------------------------------------

interface PageComponentHandle {
  tabs: { setStatus(tabId: string, status: string): void };
  tabId(): string;
}

/**
 * Sets the status of the wizard tab (`loaded`, `streaming`). The shot needs it
 * to show an agent that is working, and to quiet the tab after a first send
 * that failed without a provider. Needs the dev renderer (`ng`).
 */
export async function setWizardTabStatus(
  page: Page,
  status: 'loaded' | 'streaming',
): Promise<void> {
  await page.evaluate((next) => {
    const ng = (
      window as unknown as {
        ng?: { getComponent(element: Element): PageComponentHandle };
      }
    ).ng;
    if (!ng)
      throw new Error('Use copy-renderer-dev for Angular component access');
    const host = document.querySelector('ptah-project-page');
    if (!host) throw new Error('The project page is not on screen');
    const component = ng.getComponent(host);
    component.tabs.setStatus(component.tabId(), next);
  }, status);
}

// ---------------------------------------------------------------------------
// Screenshots
// ---------------------------------------------------------------------------

/** Replaces the OS user name in visible text with a neutral word. */
async function maskPersonalText(page: Page): Promise<void> {
  const name = userInfo().username;
  await page.evaluate((secret) => {
    if (!secret) return;
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? '';
      if (text.toLowerCase().includes(secret.toLowerCase())) {
        node.textContent = text.split(new RegExp(secret, 'ig')).join('user');
      }
    }
  }, name);
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

/** Sets the viewport and writes numbered PNGs: `NN-name-{theme}-{width}.png`. */
export class ShotKit {
  /** Every PNG written so far. */
  public readonly files: string[] = [];
  private width = 1280;

  public constructor(
    private readonly page: Page,
    private readonly cdp: CDPSession,
  ) {
    mkdirSync(OUT_DIR, { recursive: true });
  }

  public async viewport(width: 1920 | 1600 | 1280 | 768 | 390): Promise<void> {
    const size = VIEWPORTS[width];
    await this.cdp.send('Emulation.setDeviceMetricsOverride', {
      ...size,
      deviceScaleFactor: 1,
      mobile: false,
    });
    this.width = width;
    await this.page.waitForTimeout(400);
  }

  /** One picture per theme, dark first. `prepare` runs before each (for focus, scroll and similar). */
  public async shot(
    nn: string,
    name: string,
    prepare?: (theme: AxeTheme) => Promise<void>,
  ): Promise<void> {
    for (const theme of THEMES) {
      await setTheme(this.page, theme);
      if (prepare) await prepare(theme);
      await maskPersonalText(this.page);
      await this.page.mouse.move(1, 1);
      await settle(this.page);
      const file = join(OUT_DIR, `${nn}-${name}-${theme}-${this.width}.png`);
      await this.page.screenshot({
        path: file,
        animations: 'disabled',
        caret: 'hide',
      });
      this.files.push(file);
      console.log(`[new-project-shot] wrote ${file}`);
    }
  }
}

/**
 * Latches the "Resumed" banner. The real rule needs a tab that an earlier run
 * of the app launched; the shot cannot restart the app, so it sets the latch
 * through the dev handle (the rule itself is covered by a unit test).
 */
export async function forceResumedBanner(page: Page): Promise<void> {
  await page.evaluate(() => {
    const ng = (
      window as unknown as {
        ng?: {
          getComponent(element: Element): {
            resumedLatched: { set(value: boolean): void };
          };
        };
      }
    ).ng;
    const host = document.querySelector('ptah-project-page');
    if (!ng || !host) throw new Error('Dev renderer or project page missing');
    ng.getComponent(host).resumedLatched.set(true);
  });
}

export interface OverlapRow {
  readonly a: string;
  readonly b: string;
  readonly overlap: string;
}

/**
 * Text boxes of the page that overlap each other, and text wider than the
 * page. Leaf text elements only; a box that holds another is not a clash.
 */
export async function findTextOverlaps(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const root = document.querySelector('ptah-project-page');
    if (!root) return ['project page not found'];
    const rootBox = root.getBoundingClientRect();
    const boxes: { name: string; r: DOMRect; node: Node }[] = [];
    const rows: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.textContent ?? '').trim();
      const el = node.parentElement;
      if (!text || !el) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      // Text cut off by `overflow: hidden` (line clamp, ellipsis) is not seen,
      // so only the part inside every clipping ancestor counts.
      const clips: DOMRect[] = [];
      for (
        let up: HTMLElement | null = el;
        up && up !== root;
        up = up.parentElement
      ) {
        const o = getComputedStyle(up);
        if (o.overflowX !== 'visible' || o.overflowY !== 'visible') {
          clips.push(up.getBoundingClientRect());
        }
      }
      for (const raw of Array.from(range.getClientRects())) {
        let left = raw.left;
        let top = raw.top;
        let right = raw.right;
        let bottom = raw.bottom;
        for (const c of clips) {
          left = Math.max(left, c.left);
          top = Math.max(top, c.top);
          right = Math.min(right, c.right);
          bottom = Math.min(bottom, c.bottom);
        }
        if (right - left < 2 || bottom - top < 2) continue;
        const r = new DOMRect(left, top, right - left, bottom - top);
        boxes.push({
          name: `${el.tagName.toLowerCase()}:${text.slice(0, 24)}`,
          r,
          node,
        });
        if (r.right > rootBox.right + 1) {
          rows.push(
            `wider than page: ${el.tagName.toLowerCase()}:${text.slice(0, 24)}`,
          );
        }
      }
    }
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        // Rects of one text node are its own lines, not a clash.
        if (boxes[i].node === boxes[j].node) continue;
        const a = boxes[i].r;
        const b = boxes[j].r;
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 3 && h > 3) {
          rows.push(
            `${boxes[i].name} x ${boxes[j].name} (${Math.round(w)}x${Math.round(h)})`,
          );
        }
      }
    }
    return rows.slice(0, 20);
  });
}
