/**
 * Temporary captures of the onboarding Connect step and the one-button CLI install cards
 * (TASK_2026_2596_5000). Every host reply is a fixture: no installer and no sign-in runs.
 * Run from the repository root, after build-dev and copy-renderer-dev of ptah-electron:
 * node scripts/verify.mjs --exec --task visual-connect -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts onboarding-connect-check
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { CDPSession, ElectronApplication, Page } from '@playwright/test';
import { test as base, expect } from '../support/fixtures';
import { launchPtah } from '../support/electron-launcher';
import { createIsolatedPtahHome } from '../support/tray-home';
import { runAxe } from '../support/axe';
import { decodePng } from '../support/png-pixels';
import type { UiDriver } from '../support/ui-driver';
import {
  agentConfig,
  dynamicMocks,
  staticMocks,
} from './settings-lanes.fixtures';

/** The default fixture keeps the real home directory; these captures must never reach it. */
const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use) => {
    const home = createIsolatedPtahHome();
    const app = await launchPtah({
      env: {
        ...home.env,
        XDG_CONFIG_HOME: join(home.home, '.config'),
        XDG_DATA_HOME: join(home.home, '.local/share'),
        XDG_CACHE_HOME: join(home.home, '.cache'),
      },
    });
    try {
      expect(await app.evaluate(({ app: main }) => main.getPath('home'))).toBe(
        home.home,
      );
      await use(app);
    } finally {
      await app.close().catch(() => undefined);
      home.cleanup();
    }
  },
});

const OUT = resolve(
  __dirname,
  '../../../..',
  process.env['PTAH_SHOT_DIR'] ??
    '.ptah/specs/TASK_2026_2596_5000/screenshots/connect',
);
const REPORT = resolve(__dirname, '../../../../.ptah/tmp');
const ONLY = process.env['PTAH_SHOT_ONLY']?.split(',');
const THEMES = ['ptah-glass', 'ptah-glass-light'] as const;
type Theme = (typeof THEMES)[number];
/** 464 px window = 400 px of content between the two 32 px shell rails. */
const WIDTHS = [1280, 464] as const;

type Row = 'ready' | 'missing' | 'signed-out' | 'unverified';
interface Setup {
  claude?: Row | 'checking' | 'timeout' | 'local';
  codex?: Row | 'timeout';
  antigravity?: Row;
  copilot?: Row;
  kimi?: Row;
  chosen?: string;
}

const AT = '2026-10-29T09:00:00.000Z';
const session = (state: Row) => ({
  installed: state !== 'missing',
  authenticated: state === 'ready',
  ...(state === 'missing' ? {} : { version: '1.4.0' }),
  ...(state === 'unverified' ? { authenticationCheckedOnOpen: true } : {}),
  signInHint: 'Sign in in a terminal.',
});

function connectMocks(setup: Setup): Record<string, unknown> {
  const claude = setup.claude ?? 'missing';
  const codex = setup.codex ?? 'signed-out';
  const chosen = setup.chosen ?? 'claude-cli';
  return {
    ...staticMocks,
    ...dynamicMocks,
    'agent:detectClis': {
      clis: [
        claude === 'missing'
          ? { cli: 'claude', installed: false, messagingMode: 'none' }
          : {
              cli: 'claude',
              installed: true,
              path: '/usr/local/bin/claude',
              version: '2.1.3 (Claude Code)',
              messagingMode: 'none',
            },
      ],
    },
    'provider:getAmbientClaudeStatus': {
      ok: true,
      status:
        claude === 'ready'
          ? { state: 'connected', checkedAt: AT }
          : claude === 'signed-out'
            ? { state: 'signed-out', checkedAt: AT }
            : {
                state: 'unknown',
                checkedAt: AT,
                reason: claude === 'missing' ? 'cli-missing' : 'timeout',
              },
    },
    'auth:getCodexReadiness': {
      binary:
        codex === 'missing'
          ? { state: 'missing' }
          : {
              state: 'found',
              path: '/usr/local/bin/codex',
              version: '0.46.0',
              source: 'installed',
            },
      signIn: {
        outcome:
          codex === 'ready'
            ? 'signed-in'
            : codex === 'timeout'
              ? 'timeout'
              : 'signed-out',
      },
      checkedAt: AT,
    },
    'auth:getAuthStatus': {
      ...staticMocks['auth:getAuthStatus'],
      authMethod: chosen === 'claude-cli' ? 'claudeCli' : 'thirdParty',
      anthropicProviderId: chosen,
      codexAuthenticated: codex === 'ready',
      providerSessionStatus: {
        antigravity: session(setup.antigravity ?? 'missing'),
        copilot: session(setup.copilot ?? 'ready'),
        kimi: session(setup.kimi ?? 'missing'),
      },
    },
    'agent:getCliInstallState': { state: null },
    'agent:installCli': `(params) => ({ ok: true, state: { providerId: params.providerId, runId: 'run-' + params.providerId, status: 'running', startedAt: 1794873600000, lines: [
      { stream: 'stdout', text: 'Downloading the native build...' },
      { stream: 'stdout', text: 'https://downloads.example.com/releases/stable/linux-x64/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.tar.gz' } ] } })`,
    'agent:cancelCliInstall': { cancelled: true },
    'agent:openCliSignIn': { ok: true },
    'auth:codexLogin': {
      success: true,
      state: { attemptId: 'shot', mode: 'browser', status: 'starting' },
    },
    'auth:codexLoginCancel': { cancelled: true },
  };
}

interface Scene {
  id: string;
  setup?: Setup;
  never?: string[];
  fail?: string[];
  act?: (page: Page, ui: UiDriver) => Promise<void>;
  widths?: readonly number[];
}

const panel = (page: Page, id: string) => page.getByTestId(`ready-${id}-panel`);
const startInstall = async (page: Page, id = 'claude') => {
  await panel(page, id)
    .getByRole('button', { name: /^Install / })
    .click();
  await expect(panel(page, id).getByTestId('ready-panel-status')).toHaveText(
    /Installing/,
  );
};
const installPush = (
  ui: UiDriver,
  providerId: string,
  patch: Record<string, unknown>,
) =>
  ui.pushEvent({
    type: 'agent:cliInstallProgress',
    payload: {
      providerId,
      runId: `run-${providerId}`,
      startedAt: 1794873600000,
      endedAt: 1794873660000,
      lines: [
        { stream: 'stdout', text: 'Downloading the native build...' },
        {
          stream: 'stderr',
          text: 'curl: (6) Could not resolve host: https://downloads.example.com/releases/stable/linux-x64/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.tar.gz',
        },
      ],
      ...patch,
    },
  });
const details = (page: Page, id: string) =>
  panel(page, id).getByTestId('ready-panel-toggle').click();

const CONNECT: Scene[] = [
  {
    id: 'checking',
    never: ['agent:detectClis', 'provider:getAmbientClaudeStatus'],
    setup: { claude: 'ready' },
  },
  { id: 'ready', setup: { claude: 'ready' } },
  {
    id: 'ready-several',
    setup: {
      claude: 'ready',
      codex: 'ready',
      antigravity: 'unverified',
      kimi: 'signed-out',
    },
  },
  { id: 'missing' },
  // The desktop window is at least 800 px wide; both side panels open make the column narrow.
  { id: 'window-min', widths: [800] },
  {
    id: 'window-panels',
    widths: [800, 1100],
    act: async (page) => {
      for (const name of ['Toggle Workspaces panel', 'Toggle Git panel'])
        await page.getByRole('button', { name }).first().click();
      await page.waitForTimeout(800);
    },
  },
  { id: 'signed-out', setup: { claude: 'signed-out' } },
  {
    id: 'signing-in-terminal',
    setup: { claude: 'signed-out' },
    act: async (page) => {
      await panel(page, 'claude').getByTestId('cli-setup-sign-in').click();
      await expect(
        panel(page, 'claude').getByTestId('ready-panel-status'),
      ).toHaveText(/Waiting/);
    },
  },
  {
    id: 'signing-in-codex',
    setup: { chosen: 'openai-codex' },
    act: async (page, ui) => {
      await ui.pushEvent({
        type: 'auth:codexLoginStatus',
        payload: {
          attemptId: 'shot',
          mode: 'device',
          status: 'awaiting-user',
          verificationUrl: 'https://auth.openai.com/device',
          userCode: 'PTAH-864',
          browserOpened: true,
        },
      });
      await expect(
        panel(page, 'codex').getByText('PTAH-864').first(),
      ).toBeVisible();
    },
  },
  { id: 'installing', act: (page) => startInstall(page) },
  {
    id: 'installing-details',
    act: async (page) => {
      await startInstall(page);
      await page.getByRole('button', { name: /Installer details/ }).click();
    },
  },
  {
    id: 'install-failed',
    act: async (page, ui) => {
      await startInstall(page);
      await installPush(ui, 'claude-cli', {
        status: 'failed',
        errorCode: 'exit-nonzero',
        exitCode: 1,
      });
      await expect(
        panel(page, 'claude').getByTestId('ready-panel-status'),
      ).toHaveText(/failed/);
    },
  },
  {
    id: 'install-failed-open',
    act: async (page, ui) => {
      await startInstall(page);
      await installPush(ui, 'claude-cli', {
        status: 'failed',
        errorCode: 'exit-nonzero',
        exitCode: 1,
      });
      await page.getByRole('button', { name: /Installer details/ }).click();
      await panel(page, 'claude')
        .getByRole('button', { name: 'Do it myself' })
        .click();
    },
  },
  {
    id: 'stop-failed',
    act: async (page, ui) => {
      await startInstall(page);
      await installPush(ui, 'claude-cli', {
        status: 'failed',
        errorCode: 'kill-failed',
      });
      await expect(
        panel(page, 'claude').getByTestId('ready-panel-status'),
      ).toHaveText(/May still/);
    },
  },
  { id: 'check-error', setup: { claude: 'timeout', codex: 'timeout' } },
  {
    id: 'check-error-details',
    setup: { claude: 'timeout' },
    act: (page) => details(page, 'claude'),
  },
  {
    id: 'unreadable',
    setup: { claude: 'ready' },
    fail: ['auth:getAuthStatus'],
  },
  {
    id: 'switch',
    setup: { claude: 'ready' },
    act: async (page) => {
      await page.locator('#connect-radio-openai-codex').check({ force: true });
      await expect(
        page.getByRole('group', { name: 'Confirm main connection change' }),
      ).toBeVisible();
    },
  },
  {
    id: 'ready-details',
    setup: { claude: 'ready' },
    act: (page) => details(page, 'claude'),
  },
  {
    id: 'manual-open',
    act: async (page) => {
      await details(page, 'kimi');
      await panel(page, 'kimi')
        .getByRole('button', { name: 'Do it myself' })
        .click();
    },
  },
  {
    id: 'manual-open-troubleshooting',
    act: async (page) => {
      await details(page, 'claude');
      await panel(page, 'claude')
        .getByRole('button', { name: 'Do it myself' })
        .click();
      await panel(page, 'claude').getByText('Troubleshooting').click();
    },
  },
  {
    id: 'focus-main-action',
    act: async (page) => {
      await page.locator('#connect-radio-claude-cli').focus();
      await page.keyboard.press('Tab');
    },
  },
];

const matrixAct =
  (after?: (page: Page, ui: UiDriver) => Promise<void>) =>
  async (page: Page, ui: UiDriver) => {
    await after?.(page, ui);
  };
const card = (page: Page, id: string) =>
  page.getByTestId(`cli-provider-card-${id}`);
const cardInstall = async (page: Page, id: string) => {
  await card(page, id)
    .getByRole('button', { name: /^Install / })
    .click();
  await expect(card(page, id).getByRole('progressbar')).toBeVisible();
};
const MATRIX: Scene[] = [
  { id: 'cli-missing', act: matrixAct() },
  {
    id: 'cli-installing',
    act: matrixAct((page) => cardInstall(page, 'codex')),
  },
  {
    id: 'cli-failed',
    act: matrixAct(async (page, ui) => {
      await cardInstall(page, 'codex');
      await installPush(ui, 'openai-codex', {
        status: 'failed',
        errorCode: 'exit-nonzero',
        exitCode: 1,
      });
      await expect(
        card(page, 'codex').getByRole('button', { name: /^Retry/ }),
      ).toBeVisible();
    }),
  },
  {
    id: 'cli-stopped',
    act: matrixAct(async (page, ui) => {
      await cardInstall(page, 'codex');
      await installPush(ui, 'openai-codex', { status: 'cancelled' });
      await expect(card(page, 'codex')).toContainText('Install cancelled');
    }),
  },
  {
    id: 'cli-installed',
    act: matrixAct(async (page, ui) => {
      await cardInstall(page, 'codex');
      const clis = [
        agentConfig.detectedClis[0],
        ...missingClis.filter((entry) => entry.cli !== 'codex'),
      ];
      await ui.mockRpc({
        'agent:detectClis': { clis },
        'agent:getConfig': { ...agentConfig, detectedClis: clis },
      });
      await installPush(ui, 'openai-codex', { status: 'succeeded' });
      await expect(
        page.locator('tr[data-testid="cli-provider-card-codex"]'),
      ).toBeVisible();
    }),
  },
  {
    id: 'cli-guide',
    act: matrixAct(async (page) => {
      await page.getByTestId('lanes-strip-install-kimi').click();
      await expect(
        page.getByRole('button', { name: /Close guide/ }),
      ).toBeVisible();
    }),
  },
];
const missingClis = [
  agentConfig.detectedClis[1],
  ...(
    [
      'codex',
      'copilot',
      'antigravity',
      'kimi',
      'opencode',
      'pi',
      'grok',
    ] as const
  ).map((cli) => ({ cli, installed: false, messagingMode: 'none' as const })),
] as typeof agentConfig.detectedClis;

/** Drops or fails chosen RPC methods in front of the UiDriver responder. */
async function setFaults(
  app: ElectronApplication,
  never: string[],
  fail: string[],
): Promise<void> {
  await app.evaluate(
    ({ ipcMain }, faults) => {
      const g = globalThis as unknown as {
        __faults?: { never: string[]; fail: string[] };
      };
      const first = !g.__faults;
      g.__faults = faults;
      if (!first) return;
      const inner = ipcMain.listeners('rpc') as ((...a: unknown[]) => void)[];
      ipcMain.removeAllListeners('rpc');
      ipcMain.on('rpc', (event, message) => {
        const payload = (message?.payload ?? message) as {
          method?: string;
          correlationId?: string;
        };
        const method = payload?.method ?? '';
        if (g.__faults?.never.includes(method)) return;
        if (g.__faults?.fail.includes(method)) {
          event.sender.send('to-renderer', {
            type: 'rpc:response',
            correlationId: payload.correlationId,
            success: false,
            error: 'fixture failure',
          });
          return;
        }
        for (const listener of inner) listener(event, message);
      });
    },
    { never, fail },
  );
}

const lum = (c: number[]) => {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** Lowest text contrast against the pixels really painted behind each visible text line. */
async function pixelContrast(page: Page, root: string) {
  const lines = await page.evaluate((selector) => {
    const scope = document.querySelector(selector);
    if (!scope) return [];
    const ctx = document
      .createElement('canvas')
      .getContext('2d', { willReadFrequently: true });
    if (!ctx) return [];
    const rgba = (css: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    const out: {
      text: string;
      color: number[];
      size: number;
      box: number[];
    }[] = [];
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const el = node.parentElement;
      const text = node.textContent?.trim();
      if (
        !el ||
        !text ||
        el.closest('.sr-only,.compact-label') ||
        !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      )
        continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const style = getComputedStyle(el);
      for (const r of range.getClientRects()) {
        if (
          r.width < 3 ||
          r.height < 6 ||
          r.top < 0 ||
          r.bottom > innerHeight ||
          r.right > innerWidth
        )
          continue;
        const hit = document.elementFromPoint(
          r.x + r.width / 2,
          r.y + r.height / 2,
        );
        if (!hit || !(hit === el || el.contains(hit) || hit.contains(el)))
          continue;
        out.push({
          text: text.slice(0, 50),
          color: rgba(style.color),
          size: parseFloat(style.fontSize),
          box: [r.x, r.y, r.width, r.height],
        });
      }
    }
    return out;
  }, root);
  const hide = await page.addStyleTag({
    content:
      '*,*::before,*::after{text-shadow:none!important;color:transparent!important;-webkit-text-fill-color:transparent!important}',
  });
  const width = await page.evaluate(() => innerWidth);
  const png = decodePng(await page.screenshot({ animations: 'disabled' }));
  await hide.evaluate((el) => (el as HTMLStyleElement).remove());
  return lines
    .map(({ box, color, ...rest }) => {
      let min = 99;
      const [x, y, w, h] = box.map((v) => Math.round((v * png.width) / width));
      for (let py = y + 2; py < y + h - 2; py++) {
        for (let px = x; px < x + w; px++) {
          const i = (py * png.width + px) * 4;
          const bg = [png.data[i], png.data[i + 1], png.data[i + 2]];
          const a = color[3] / 255;
          const fg = bg.map((v, k) => color[k] * a + v * (1 - a));
          const [l1, l2] = [lum(fg), lum(bg)];
          min = Math.min(
            min,
            (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05),
          );
        }
      }
      return { ...rest, ratio: Math.round(min * 100) / 100 };
    })
    .sort((a, b) => a.ratio - b.ratio);
}

/** Layout facts: horizontal scroll, clipped text, buttons with fill, sizes. */
async function layout(page: Page, root: string) {
  return page.evaluate((selector) => {
    const scope = document.querySelector<HTMLElement>(selector);
    if (!scope) return null;
    const seen = (el: Element) =>
      el.checkVisibility() && el.getBoundingClientRect().width > 1;
    const name = (el: Element) =>
      el.getAttribute('aria-label') ??
      el.textContent?.trim().slice(0, 60) ??
      '';
    const all = [...scope.querySelectorAll<HTMLElement>('*')].filter(seen);
    const scrollers: string[] = [];
    for (let el: HTMLElement | null = scope; el; el = el.parentElement)
      if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0)
        scrollers.push(
          `${el.tagName}.${el.className} ${el.scrollWidth}>${el.clientWidth}`,
        );
    return {
      scopeWidth: scope.getBoundingClientRect().width,
      scrollers,
      overflowing: all
        .filter(
          (el) =>
            el.scrollWidth > el.clientWidth + 1 &&
            el.clientWidth > 1 &&
            getComputedStyle(el).display !== 'inline',
        )
        .map(
          (el) =>
            `${el.tagName}.${String(el.className).slice(0, 60)} "${name(el)}" ${el.scrollWidth}>${el.clientWidth}`,
        ),
      outside: all
        .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
        .map((el) => `${el.tagName} "${name(el)}"`),
      buttons: all
        .filter((el) => el.matches('button,a,summary,input'))
        .map((el) => {
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return {
            name: name(el),
            variant: el.getAttribute('variant') ?? '',
            cls: String(el.className).slice(0, 120),
            size: `${Math.round(r.width)}x${Math.round(r.height)}`,
            fill:
              s.backgroundImage === 'none'
                ? s.backgroundColor
                : s.backgroundImage.slice(0, 90),
            color: s.color,
            font: s.fontSize,
          };
        }),
      headings: all
        .filter((el) => /^H[1-6]$/.test(el.tagName))
        .map((el) => `${el.tagName} ${name(el)}`),
      text: scope.innerText.replace(/\n+/g, ' | ').slice(0, 2500),
    };
  }, root);
}

async function focusOrder(page: Page, root: string, stops: number) {
  await page.evaluate((selector) => {
    const heading = document.querySelector<HTMLElement>(
      `${selector} h1, ${selector}`,
    );
    heading?.focus();
  }, root);
  const order: unknown[] = [];
  for (let i = 0; i < stops; i++) {
    await page.keyboard.press('Tab');
    order.push(
      await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const near = el.closest('label') ?? el;
        const s = getComputedStyle(el);
        const p = getComputedStyle(near);
        const r = el.getBoundingClientRect();
        const footer = document
          .querySelector('ptah-ready-step-frame footer')
          ?.getBoundingClientRect();
        return {
          el: `${el.tagName} ${el.id || el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 40)}`,
          outline: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`,
          shadow: s.boxShadow.slice(0, 120),
          labelShadow: near === el ? '' : p.boxShadow.slice(0, 120),
          underFooter: Boolean(
            footer &&
            !el.closest('footer') &&
            r.bottom > footer.top &&
            r.top < footer.bottom,
          ),
        };
      }),
    );
  }
  return order;
}

for (const theme of THEMES) {
  test(`connect and CLI cards, ${theme}`, async ({
    ui,
    electronApp,
    mainWindow: page,
  }) => {
    test.setTimeout(1_500_000);
    mkdirSync(OUT, { recursive: true });
    const cdp = await page.context().newCDPSession(page);
    const report: Record<string, unknown> = {};
    const problems: string[] = [];
    for (const [kind, scenes] of [
      ['connect', CONNECT],
      ['matrix', MATRIX],
    ] as const) {
      for (const scene of scenes) {
        if (ONLY && !ONLY.includes(scene.id)) continue;
        for (const width of scene.widths ?? WIDTHS) {
          const key = `${scene.id}-${theme === 'ptah-glass' ? 'dark' : 'light'}-${width}`;
          try {
            report[key] = await capture(
              page,
              ui,
              electronApp,
              cdp,
              kind,
              scene,
              theme,
              width,
              key,
            );
          } catch (error: unknown) {
            problems.push(`${key}: ${String(error).slice(0, 500)}`);
            await page
              .screenshot({ path: join(OUT, `FAILED-${key}.png`) })
              .catch(() => undefined);
          }
        }
      }
    }
    writeFileSync(
      join(REPORT, `onboarding-connect-${theme}${ONLY ? '-partial' : ''}.json`),
      JSON.stringify({ problems, report }, null, 1),
    );
    expect(problems).toEqual([]);
  });
}

async function capture(
  page: Page,
  ui: UiDriver,
  app: ElectronApplication,
  cdp: CDPSession,
  kind: 'connect' | 'matrix',
  scene: Scene,
  theme: Theme,
  width: number,
  key: string,
) {
  const size = async (height: number) =>
    cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  await size(800);
  await ui.mockRpc(
    kind === 'connect'
      ? connectMocks(scene.setup ?? {})
      : {
          ...connectMocks({ claude: 'ready' }),
          'agent:detectClis': { clis: missingClis },
          'agent:getConfig': {
            ...agentConfig,
            detectedClis: missingClis,
            disabledClis: [],
          },
          'ptahCli:list': { agents: [] },
        },
  );
  await setFaults(app, scene.never ?? [], scene.fail ?? []);
  await page.evaluate(
    ([name, first]) => {
      localStorage.setItem('ptah-theme-v2', name);
      if (first) localStorage.removeItem('ptah.onboarding.v1');
      else
        localStorage.setItem(
          'ptah.onboarding.v1',
          JSON.stringify({ shownAt: '2026-10-29T09:00:00.000Z' }),
        );
    },
    [theme, kind === 'connect'] as const,
  );
  await ui.prepare();
  let root: string;
  if (kind === 'connect') {
    root = 'ptah-ready-connection-step';
    await expect(page.getByTestId('ready-connection-step')).toBeVisible();
    if (scene.id !== 'checking')
      await expect(
        page.getByTestId('ready-panel-status').filter({ hasText: 'Checking' }),
      ).toHaveCount(0);
  } else {
    root = '[data-testid="cli-matrix"]';
    await ui.goto('settings');
    const nav = page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('button', { name: 'Providers', exact: true });
    if (await nav.isVisible()) await nav.click();
    else
      await ui.pushEvent({
        type: 'switchView',
        payload: { view: 'settings', tab: 'providers' },
      } as never);
    await expect(page.getByTestId('lanes-strip')).toBeVisible();
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await scene.act?.(page, ui);
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  const at800 = await layout(page, root);
  await page.screenshot({
    path: join(OUT, `${key}.png`),
    animations: 'disabled',
  });
  // The tall frame shows the whole page and lets the pixel check read every line.
  await size(kind === 'connect' ? 1500 : 1300);
  if (kind === 'matrix')
    await page
      .getByTestId('lanes-strip')
      .evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(250);
  await page.screenshot({
    path: join(OUT, `${key}-full.png`),
    animations: 'disabled',
  });
  const bar = await page.evaluate((selector) => {
    const el = document.querySelector(`${selector} progress`);
    if (!el) return null;
    const s = getComputedStyle(el);
    return {
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
      animation: s.animation,
      running: el.getAnimations({ subtree: true }).map((a) => a.playState),
      image: s.backgroundImage.slice(0, 200),
      position: s.backgroundPosition,
      track: s.backgroundColor,
    };
  }, root);
  if (scene.id === 'installing')
    await page.screenshot({ path: join(OUT, `${key}-live.png`) });
  if (scene.id === 'missing') {
    await panel(page, 'claude')
      .getByRole('button', { name: /^Install / })
      .hover();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(OUT, `${key}-hover.png`) });
    await page.mouse.move(0, 0);
  }
  // The heading's focus ring would cross the text below it and distort the pixel check.
  await page.evaluate(() =>
    (document.activeElement as HTMLElement | null)?.blur(),
  );
  const contrast = await pixelContrast(page, root);
  const axe = await runAxe(page, root);
  const overlaps = await page.evaluate((selector) => {
    const texts: { text: string; r: DOMRect; el: Element }[] = [];
    const walker = document.createTreeWalker(
      document.querySelector(selector) ?? document.body,
      NodeFilter.SHOW_TEXT,
    );
    while (walker.nextNode()) {
      const el = walker.currentNode.parentElement;
      const text = walker.currentNode.textContent?.trim();
      if (
        !el ||
        !text ||
        el.closest('.sr-only,.compact-label,footer') ||
        !el.checkVisibility()
      )
        continue;
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      for (const r of range.getClientRects())
        if (r.width > 3) texts.push({ text, r, el });
    }
    const hits = new Set<string>();
    texts.forEach((a, i) =>
      texts.slice(i + 1).forEach((b) => {
        const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (a.el !== b.el && w > 2 && h > 5)
          hits.add(`"${a.text.slice(0, 40)}" x "${b.text.slice(0, 40)}"`);
      }),
    );
    return [...hits];
  }, root);
  await size(800);
  const focus = [
    'missing',
    'switch',
    'manual-open',
    'install-failed',
    'cli-missing',
  ].includes(scene.id)
    ? await focusOrder(page, root, 26)
    : undefined;
  if (scene.id === 'missing') {
    await page.screenshot({
      path: join(OUT, `${key}-tabbed.png`),
      animations: 'disabled',
    });
  }
  return {
    overlaps,
    bar,
    layout: at800,
    lowestContrast: contrast.slice(0, 8),
    axe: axe.map((v) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes.slice(0, 6),
    })),
    focus,
  };
}
