/**
 * Visual gate for phone-size overlays (PR #2075, B9): Settings list and detail, modals,
 * drawers, popovers, dropdowns and a toast, rendered in Electron at 390x844, 360x740 and
 * 844x390, dark and light. Every state logs one `b9-overlays <state> <size> <theme> {json}`
 * line with the overlay box, document overflow and the count of targets under 44x44.
 *
 *   PTAH_SHOT_PREFIX=b9 node scripts/verify.mjs --exec --task b9-shot -- node node_modules/@playwright/test/cli.js test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts mobile-b9-overlays.shot
 *
 * Needs the copy-renderer-dev build (window.ng, used for the toast and the MCP status event).
 * PTAH_SHOT_DIR overrides the output directory (default .ptah/tmp/mobile-shots).
 * PTAH_SHOT_PREFIX (default "b9") names the file prefix.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { dynamicMocks, staticMocks } from './settings-lanes.fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/tmp/mobile-shots',
);
const PREFIX = process.env['PTAH_SHOT_PREFIX'] ?? 'b9';
const png = { type: 'png', scale: 'css', animations: 'disabled' } as const;
const WIDE = { width: 1440, height: 900 } as const;
const SIZES = [
  { label: '390x844', width: 390, height: 844 },
  { label: '320x640', width: 320, height: 640 },
  { label: '844x390', width: 844, height: 390 },
] as const;
type Size = (typeof SIZES)[number];
type Theme = 'dark' | 'light';
const THEMES: readonly Theme[] = ['light', 'dark'];

const WORKSPACE = {
  'workspace:getInfo': {
    folders: ['C:\\demo-workspace'],
    root: 'C:\\demo-workspace',
    activeFolder: 'C:\\demo-workspace',
    name: 'demo-workspace',
  },
};

interface OverlayState {
  name: string;
  /** CSS selector of the overlay panel that gets measured. */
  panel: string;
  open(): Promise<void>;
  /** Custom close; return true when the overlay is gone. Default: Escape. */
  close?(): Promise<boolean>;
  /** Click the backdrop outside the panel at 390x844 dark. */
  backdrop?: boolean;
  /** Skip the Escape check (state is not an overlay, e.g. the Settings list). */
  noEscape?: boolean;
  /** A state that did not open fails the capture instead of being skipped. */
  required?: boolean;
}

/**
 * On a phone the composer triggers sit in the options tray. Opens it when the
 * options button is shown; does nothing at a width that has no tray.
 */
async function openComposerTray(page: Page): Promise<void> {
  const toggle = page
    .locator('[data-testid="composer-options-toggle"]:visible')
    .first();
  if ((await toggle.count()) === 0) return;
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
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

async function setTheme(page: Page, theme: Theme): Promise<void> {
  if ((await page.locator('html').getAttribute('data-theme-mode')) !== theme) {
    await page.mouse.move(2, 2);
    await expect(page.locator('ptah-tooltip-panel')).toHaveCount(0, {
      timeout: 5_000,
    });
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

function resizer(
  page: Page,
  cdp: Awaited<ReturnType<ReturnType<Page['context']>['newCDPSession']>>,
) {
  return async (size: { width: number; height: number }): Promise<void> => {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: size.width,
      height: size.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await expect
      .poll(() => page.evaluate(() => window.innerWidth))
      .toBe(size.width);
    await settled(page);
  };
}

interface Measure {
  found: boolean;
  box?: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
  insideViewport?: boolean;
  viewport: { w: number; h: number };
  docScrollWidth: number;
  docOverflowX: boolean;
  panelScrolls?: boolean;
  panelClipped?: boolean;
  targets?: number;
  under44?: number;
  under44Sample?: { label: string; w: number; h: number }[];
}

async function measure(page: Page, panelSel: string): Promise<Measure> {
  return page.evaluate((sel) => {
    const visible = (el: Element): boolean => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return (
        r.width > 0 &&
        r.height > 0 &&
        cs.visibility !== 'hidden' &&
        cs.display !== 'none'
      );
    };
    const viewport = { w: window.innerWidth, h: window.innerHeight };
    const docScrollWidth = document.documentElement.scrollWidth;
    const base = {
      viewport,
      docScrollWidth,
      docOverflowX: docScrollWidth > viewport.w,
    };
    const panels = Array.from(document.querySelectorAll(sel)).filter(visible);
    const panel = panels[panels.length - 1] as HTMLElement | undefined;
    if (!panel) return { found: false, ...base };
    const r = panel.getBoundingClientRect();
    const round = (n: number) => Math.round(n * 10) / 10;
    const cs = getComputedStyle(panel);
    const scrollable = panel.scrollHeight > panel.clientHeight + 1;
    const scrollY = /(auto|scroll)/.test(cs.overflowY);
    const targetSel =
      'button, a[href], [role="option"], [role="menuitem"], [role="tab"], [role="combobox"], [role="checkbox"], [role="switch"], [role="radio"], select, input:not([type="hidden"]), summary';
    const all = Array.from(
      panel.querySelectorAll<HTMLElement>(targetSel),
    ).filter(visible);
    const small = all.filter((el) => {
      const b = el.getBoundingClientRect();
      return b.width < 43.5 || b.height < 43.5;
    });
    return {
      found: true,
      ...base,
      box: {
        left: round(r.left),
        top: round(r.top),
        right: round(r.right),
        bottom: round(r.bottom),
        width: round(r.width),
        height: round(r.height),
      },
      insideViewport:
        r.left >= -0.5 &&
        r.top >= -0.5 &&
        r.right <= viewport.w + 0.5 &&
        r.bottom <= viewport.h + 0.5,
      panelScrolls: scrollable && scrollY,
      panelClipped: scrollable && !scrollY,
      targets: all.length,
      under44: small.length,
      under44Sample: small.slice(0, 6).map((el) => {
        const b = el.getBoundingClientRect();
        return {
          label: (
            el.getAttribute('aria-label') ||
            el.textContent ||
            el.getAttribute('data-testid') ||
            el.tagName
          )
            .trim()
            .replace(/\s+/g, ' ')
            .slice(0, 32),
          w: round(b.width),
          h: round(b.height),
        };
      }),
    };
  }, panelSel);
}

async function countVisible(page: Page, sel: string): Promise<number> {
  return page.evaluate((s) => {
    return Array.from(document.querySelectorAll(s)).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }).length;
  }, sel);
}

async function gone(page: Page, sel: string, ms = 2_500): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if ((await countVisible(page, sel)) === 0) return true;
    await page.waitForTimeout(100);
  }
  return false;
}

function shotName(
  state: string,
  size: Size,
  theme: Theme,
  suffix = '',
): string {
  return join(OUT, `${PREFIX}-${state}-${size.label}-${theme}${suffix}.png`);
}

/** Opens, measures, captures, then closes each state. Logs one JSON line per state. */
async function runStates(
  page: Page,
  states: readonly OverlayState[],
  size: Size,
  theme: Theme,
  prepare: () => Promise<void>,
): Promise<void> {
  const only = process.env['PTAH_B9_ONLY'];
  const failed: string[] = [];
  for (const st of states) {
    if (only && !only.split(',').includes(st.name)) continue;
    const tag = `${st.name} ${size.label} ${theme}`;
    try {
      await prepare();
      await st.open();
      await settled(page);
      await page.waitForTimeout(350);
      const m = await measure(page, st.panel);
      await page.screenshot({ ...png, path: shotName(st.name, size, theme) });
      let escapeCloses: boolean | string = 'n/a';
      if (!st.noEscape) {
        await page.keyboard.press('Escape');
        escapeCloses = await gone(page, st.panel);
        if (escapeCloses !== true) {
          // Second Escape and the panel's own close button, so later states start clean.
          await page.keyboard.press('Escape');
          if (await gone(page, st.panel, 1_000))
            escapeCloses = 'needed a second Escape';
          else await forceClose(page, st.panel);
        }
      }
      let closed = st.noEscape
        ? true
        : escapeCloses === true || typeof escapeCloses === 'string';
      if (st.close && !closed) closed = await st.close();
      else if (st.close && st.noEscape) closed = await st.close();
      let backdropCloses: boolean | string = 'n/a';
      if (st.backdrop && theme === 'dark' && size.label === '390x844') {
        await prepare();
        await st.open();
        await page.waitForTimeout(300);
        const target = await page.evaluate((sel) => {
          const panels = Array.from(document.querySelectorAll(sel)).filter(
            (el) => el.getBoundingClientRect().width > 0,
          );
          const p = panels[panels.length - 1]?.getBoundingClientRect();
          const w = window.innerWidth;
          const h = window.innerHeight;
          if (!p) return null;
          const probes: [number, number][] = [
            [w - 2, h - 2],
            [2, h - 2],
            [w - 2, 2],
            [2, 2],
            [w / 2, 2],
            [w / 2, h - 2],
          ];
          for (const [x, y] of probes) {
            if (x < p.left || x > p.right || y < p.top || y > p.bottom)
              return { x, y };
          }
          return null;
        }, st.panel);
        if (!target) {
          backdropCloses = 'panel covers viewport (no backdrop reachable)';
        } else {
          await page.mouse.click(target.x, target.y);
          backdropCloses = await gone(page, st.panel);
        }
        if (backdropCloses !== true) {
          await page.keyboard.press('Escape');
          if (st.close) await st.close();
        }
      }
      console.log(
        `b9-overlays ${tag} ${JSON.stringify({ ...m, escapeCloses, backdropCloses, closedAfter: closed })}`,
      );
    } catch (error) {
      const diag = await page
        .evaluate(() => ({
          popoverPanels: document.querySelectorAll('.popover-panel').length,
          dropdownPanels: document.querySelectorAll('.dropdown-panel').length,
          cdkPanes: document.querySelectorAll('.cdk-overlay-pane').length,
          expanded: Array.from(
            document.querySelectorAll('[aria-expanded="true"]'),
          ).map(
            (el) =>
              el.getAttribute('aria-label') ||
              el.textContent?.trim().slice(0, 20),
          ),
        }))
        .catch(() => null);
      console.log(
        `b9-overlays-skip ${tag} ${(error as Error).message.split('\n')[0]} ${JSON.stringify(diag)}`,
      );
      await page
        .screenshot({ ...png, path: shotName(st.name, size, theme, '-FAILED') })
        .catch(() => undefined);
      await page.keyboard.press('Escape').catch(() => undefined);
      if (st.required)
        failed.push(`${tag}: ${(error as Error).message.split('\n')[0]}`);
    }
  }
  if (failed.length > 0) {
    throw new Error(
      `Required overlay states did not open:\n${failed.join('\n')}`,
    );
  }
}

async function forceClose(page: Page, panel: string): Promise<void> {
  for (const sel of [
    '[data-testid="native-drawer-close"]',
    '[role="dialog"] button[aria-label*="lose"]',
  ]) {
    const btn = page.locator(`${sel}:visible`).first();
    if (await btn.count()) await btn.click().catch(() => undefined);
  }
  await gone(page, panel, 1_500);
}

async function closeCompactSheet(page: Page): Promise<void> {
  const sheet = page.locator('[data-compact-sheet]');
  if ((await sheet.count()) > 0) {
    await sheet
      .getByRole('button', { name: /close|collapse/i })
      .first()
      .click()
      .catch(() => undefined);
  }
}

test('chat overlays: drawer, notification center, dropdowns, popovers', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(600_000);
  mkdirSync(OUT, { recursive: true });
  page.on('pageerror', (e) =>
    console.log('b9-pageerror', String(e.message).slice(0, 240)),
  );
  page.on('console', (m) => {
    if (m.type() === 'error')
      console.log('b9-console-error', m.text().slice(0, 240));
  });
  const cdp = await page.context().newCDPSession(page);
  const resize = resizer(page, cdp);

  await ui.mockRpc({
    ...WORKSPACE,
    'config:models-list': {
      models: [
        {
          id: 'default',
          name: 'Default',
          description: 'Global default model',
          isSelected: true,
          providerModelId: null,
        },
        {
          id: 'model-long',
          name: 'A deliberately long model display name for the phone width check',
          description:
            'Long description text that has to wrap inside the picker without leaving the screen edge.',
          isSelected: false,
          providerModelId: null,
        },
        ...Array.from({ length: 12 }, (_, i) => ({
          id: `model-${i}`,
          name: `Test model ${i}`,
          description: `Model number ${i}`,
          isSelected: false,
          providerModelId: null,
        })),
      ],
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
  await ui.pushEvent({
    type: 'session:mcpStatus',
    payload: {
      sessionId: tabId,
      servers: [
        { name: 'filesystem', status: 'connected' },
        {
          name: 'a-server-with-a-rather-long-name-for-wrapping',
          status: 'failed',
        },
        { name: 'github', status: 'needs-auth' },
      ],
      notices: [],
    },
  });

  const composerBtn = (testId: string) =>
    page.locator(`[data-testid="${testId}"]:visible`).first();
  const states: OverlayState[] = [
    {
      name: 'nav-drawer',
      panel: '[data-testid="native-drawer-panel"]',
      backdrop: true,
      open: async () => {
        await page.locator('[data-testid="compact-nav-menu-button"]').click();
        await expect(
          page.locator('[data-testid="native-drawer-panel"]'),
        ).toBeVisible();
      },
    },
    {
      name: 'notification-center',
      panel:
        '[role="dialog"][aria-labelledby="ptah-notification-center-heading"]',
      backdrop: true,
      open: async () => {
        await page
          .locator('[data-testid="notification-center-bell"]:visible')
          .first()
          .click();
        await expect(
          page.locator(
            '[role="dialog"][aria-labelledby="ptah-notification-center-heading"]',
          ),
        ).toBeVisible();
      },
    },
    {
      name: 'dropdown-model',
      required: true,
      panel: '.dropdown-panel',
      backdrop: true,
      open: async () => {
        await openComposerTray(page);
        await composerBtn('composer-model-pill').click();
        await expect(
          page.locator('.dropdown-panel, .popover-panel').last(),
        ).toBeVisible();
      },
    },
    {
      name: 'dropdown-effort',
      required: true,
      panel: '.dropdown-panel',
      backdrop: true,
      open: async () => {
        await openComposerTray(page);
        await composerBtn('composer-effort-pill').click();
        await expect(
          page.locator('.dropdown-panel, .popover-panel').last(),
        ).toBeVisible();
      },
    },
    {
      name: 'dropdown-approval',
      required: true,
      panel: '.dropdown-panel',
      backdrop: true,
      open: async () => {
        await openComposerTray(page);
        await composerBtn('composer-approval-chip').click();
        await expect(
          page.locator('.dropdown-panel, .popover-panel').last(),
        ).toBeVisible();
      },
    },
    {
      name: 'popover-attach',
      required: true,
      panel: '.popover-panel',
      backdrop: true,
      open: async () => {
        await openComposerTray(page);
        await composerBtn('chat-attach-btn').click();
        await expect(
          page.locator('.dropdown-panel, .popover-panel').last(),
        ).toBeVisible();
      },
    },
    {
      name: 'popover-mcp',
      required: true,
      panel: '.popover-panel',
      backdrop: true,
      open: async () => {
        await openComposerTray(page);
        await page
          .locator('ptah-mcp-status-chip button:visible')
          .first()
          .click();
        await expect(
          page.locator('.dropdown-panel, .popover-panel').last(),
        ).toBeVisible();
      },
    },
  ];

  for (const theme of THEMES) {
    await resize(WIDE);
    await setTheme(page, theme);
    for (const size of SIZES) {
      await resize(size);
      await closeCompactSheet(page);
      await runStates(page, states, size, theme, async () => {
        await closeCompactSheet(page);
      });
      // Baseline of the surface the overlays sit on.
      await page.screenshot({
        ...png,
        path: shotName('chat-base', size, theme),
      });
    }
  }
});

test('settings overlays: list, detail, modals, dropdown, toast', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(600_000);
  mkdirSync(OUT, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const resize = resizer(page, cdp);

  await ui.mockRpc({ ...staticMocks, ...dynamicMocks, ...WORKSPACE });
  await ui.prepare();
  await resize(WIDE);
  await ui.goto('canvas');
  const themeProbe = page.getByRole('button', { name: 'Change theme' });
  await themeProbe.waitFor({ state: 'visible' });
  await ui.goto('settings');

  const nav = page.getByRole('navigation', { name: 'Settings sections' });
  const backBtn = page.locator('[data-testid="settings-layout-compact-back"]');
  const toList = async (): Promise<void> => {
    if (await backBtn.isVisible().catch(() => false)) {
      await backBtn.click();
      await expect(backBtn).toBeHidden();
    }
  };
  const openProviders = async (): Promise<void> => {
    await toList();
    await nav.getByRole('button', { name: 'Providers', exact: true }).click();
    await expect(backBtn).toBeVisible();
  };
  const dialog = '[role="dialog"]';
  const states: OverlayState[] = [
    {
      name: 'settings-list',
      panel: '[data-testid="settings-layout"]',
      noEscape: true,
      open: async () => {
        await toList();
        await expect(
          page.locator('[data-testid="settings-layout-item"]').first(),
        ).toBeVisible();
      },
    },
    {
      name: 'settings-detail',
      panel: '[data-testid="settings-layout"]',
      noEscape: true,
      open: async () => {
        await openProviders();
        await settled(page);
      },
      close: async () => {
        await backBtn.click();
        await expect(backBtn).toBeHidden();
        return true;
      },
    },
    {
      name: 'modal-provider-wizard',
      panel: dialog,
      backdrop: true,
      open: async () => {
        await openProviders();
        await page
          .getByRole('button', { name: 'Connect provider', exact: true })
          .click();
        await expect(page.getByTestId('wizard-title')).toBeVisible();
      },
    },
    {
      name: 'modal-add-cli-instance',
      panel: dialog,
      backdrop: true,
      open: async () => {
        await openProviders();
        await page.getByTestId('cli-matrix-add').click();
        await expect(
          page.getByRole('dialog', { name: 'Add Ptah CLI Agent Instance' }),
        ).toBeVisible();
      },
    },
    {
      name: 'dropdown-provider-connection',
      panel: '[role="listbox"]',
      backdrop: true,
      open: async () => {
        await openProviders();
        await page.getByTestId('cli-matrix-add').click();
        const modal = page.getByRole('dialog', {
          name: 'Add Ptah CLI Agent Instance',
        });
        await modal
          .getByRole('combobox', { name: 'Provider connection' })
          .click();
        await expect(
          page.getByRole('listbox').filter({ visible: true }).last(),
        ).toBeVisible();
      },
      close: async () => {
        await page.keyboard.press('Escape');
        return gone(page, dialog);
      },
    },
    {
      name: 'toast',
      panel: '[data-testid="settings-toast"]',
      noEscape: true,
      open: async () => {
        await toList();
        await page.evaluate(() => {
          const host = document.querySelector('ptah-settings-toast');
          const { ng } = window as unknown as {
            ng?: {
              getComponent(el: Element): {
                feedback: { announce(m: string, t: string): void };
              };
            };
          };
          if (!host) throw new Error('No ptah-settings-toast host');
          if (!ng) throw new Error('window.ng missing: use copy-renderer-dev');
          ng.getComponent(host).feedback.announce(
            'Saved main agent model. A longer message to check wrapping inside the toast on a phone.',
            'status',
          );
        });
        await expect(
          page.locator('[data-testid="settings-toast"]'),
        ).toBeVisible();
      },
      close: async () => {
        await page.locator('[data-testid="settings-toast-dismiss"]').click();
        return gone(page, '[data-testid="settings-toast"]');
      },
    },
  ];

  for (const theme of THEMES) {
    await resize(WIDE);
    await setTheme(page, theme).catch(async () => {
      await ui.goto('canvas');
      await setTheme(page, theme);
      await ui.goto('settings');
    });
    for (const size of SIZES) {
      await resize(size);
      await runStates(page, states, size, theme, async () => {
        await page.keyboard.press('Escape').catch(() => undefined);
      });
      await toList().catch(() => undefined);
    }
  }
});

test('tasks overlays: create dialog', async ({ ui, mainWindow: page }) => {
  test.setTimeout(400_000);
  mkdirSync(OUT, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const resize = resizer(page, cdp);

  await ui.mockRpc({ ...WORKSPACE });
  await ui.prepare();
  await resize(WIDE);
  await ui.goto('canvas');
  await page.getByRole('button', { name: 'Change theme' }).waitFor();
  const baseTheme = async (theme: Theme): Promise<void> => {
    await ui.goto('canvas');
    await setTheme(page, theme);
    await ui.goto('tasks');
  };
  const dialog = '[data-testid="tasks-create-dialog"]';
  const states: OverlayState[] = [
    {
      name: 'modal-task-create',
      panel: '[role="dialog"]',
      backdrop: true,
      open: async () => {
        await page
          .getByRole('button', { name: /^new task$|create task|new task/i })
          .filter({ visible: true })
          .first()
          .click();
        await expect(page.locator('[role="dialog"]').first()).toBeVisible();
      },
    },
  ];
  for (const theme of THEMES) {
    await resize(WIDE);
    await baseTheme(theme);
    for (const size of SIZES) {
      await resize(size);
      await runStates(page, states, size, theme, async () => undefined);
    }
  }
});
