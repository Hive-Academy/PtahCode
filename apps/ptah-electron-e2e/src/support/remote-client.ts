import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  _electron,
  chromium,
  type Browser,
  type BrowserContext,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { resolveElectronEntry } from './electron-launcher';
import { createScratchRepo, type ScratchRepo } from './git-scratch-repo';
import { escapeWorkspacePath } from './session-seed';

const SEEDED_SESSION_TITLES = [
  'Refactor the checkout payment method selector and add accessibility labels',
  'Fix flaky cart total spec',
  'Investigate why the production bundle grew by 400 KB after the last release',
  'Add dark mode',
  'Write release notes',
] as const;

export interface SeededRemoteWorkspace {
  readonly base: string;
  readonly home: string;
  readonly workspaceRoot: string;
  readonly userDataDir: string;
  readonly dbPath: string;
  readonly sessionsDir: string;
  readonly sessionIds: readonly string[];
  readonly sessionTitles: readonly string[];
  cleanup(): void;
}

export interface IsolatedElectronContext {
  readonly app: ElectronApplication;
  readonly win: Page;
}

export interface RpcEnvelope<T = Record<string, unknown>> {
  readonly success?: boolean;
  readonly data?: T;
  readonly error?: string;
  readonly correlationId?: string;
}

export interface PairedRemoteClient {
  readonly browser: Browser;
  readonly context: BrowserContext;
  readonly page: Page;
  readonly code: string;
  readonly port: number;
  readonly exposure: unknown;
  readonly state: string | null;
  readonly tailnetUrl: string | null;
}

export interface InteractiveOffender {
  readonly tag: string;
  readonly testId: string;
  readonly classExcerpt: string;
  readonly left: number;
  readonly right: number;
  readonly width: number;
  readonly height: number;
  readonly text: string;
}

export interface MainHostMeasurement {
  readonly found: boolean;
  readonly selector: string;
  readonly left: number;
  readonly right: number;
  readonly width: number;
}

export interface LayoutMeasurement {
  readonly vw: number;
  readonly vh: number;
  readonly scrollWidth: number;
  readonly docOverflow: number;
  readonly maxRight: number;
  readonly offRight: number;
  readonly culprits: readonly string[];
  readonly interactiveOffenders: readonly InteractiveOffender[];
  readonly mainHost: MainHostMeasurement;
  readonly controls: number;
  readonly small: number;
  readonly smallEx: readonly string[];
  readonly under24: number;
  readonly hover: number;
  readonly hoverEx: readonly string[];
  readonly cut: number;
  readonly cutEx: readonly string[];
  readonly narrow: readonly string[];
  readonly unreachable: number;
  readonly unreachableEx: readonly string[];
}

function writeSeededSession(
  sessionsDir: string,
  workspaceRoot: string,
  title: string,
  index: number,
  longFile: string,
): string {
  const id = randomUUID();
  const timestamp = (seconds: number): string =>
    new Date(
      Date.now() - (index + 1) * 3_600_000 + seconds * 1000,
    ).toISOString();

  let parentUuid: string | null = null;
  const lines: string[] = [];

  const push = (
    type: 'user' | 'assistant',
    message: Record<string, unknown>,
    seconds: number,
  ): void => {
    const uuid = randomUUID();
    lines.push(
      JSON.stringify({
        type,
        message,
        uuid,
        parentUuid,
        timestamp: timestamp(seconds),
        sessionId: id,
        cwd: workspaceRoot,
        isSidechain: false,
        userType: 'external',
        version: '2.0.0',
      }),
    );
    parentUuid = uuid;
  };

  const assistant = (content: unknown[], seconds: number): void => {
    push(
      'assistant',
      {
        id: `msg_${randomUUID().slice(0, 12)}`,
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        content,
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 1200,
          output_tokens: 350,
          cache_read_input_tokens: 9000,
          cache_creation_input_tokens: 500,
        },
      },
      seconds,
    );
  };

  push('user', { role: 'user', content: title }, 0);
  assistant(
    [{ type: 'text', text: `I will look at \`${longFile}\` first.` }],
    2,
  );
  assistant(
    [
      {
        type: 'tool_use',
        id: `toolu_${index}a`,
        name: 'Bash',
        input: {
          command:
            'npx jest --config apps/storefront/jest.config.ts --runTestsByPath src/features/checkout/components/payment-method-selector/payment-method-selector.component.spec.ts',
          description: 'Run the selector spec',
        },
      },
    ],
    3,
  );
  push(
    'user',
    {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: `toolu_${index}a`,
          content:
            'PASS src/features/checkout/components/payment-method-selector/payment-method-selector.component.spec.ts (4.12 s)\nTests: 12 passed, 12 total',
        },
      ],
    },
    4,
  );
  assistant(
    [
      {
        type: 'text',
        text:
          '## Summary\n\nThe selector now exposes labels. See https://example.com/a/very/long/unbreakable/url/that/keeps/going/and/going?query=checkout-redesign-accessibility-audit\n\n' +
          '| File | Change | Lines | Status |\n| --- | --- | --- | --- |\n' +
          '| payment-method-selector.component.ts | Added aria labels and keyboard support | +42 / -7 | done |\n' +
          '| checkout.service.ts | Extracted validation into a pure function | +18 / -30 | done |\n\n' +
          '```ts\nexport const reallyLongIdentifierNameForTheSelectedPaymentMethod = computed(() => this.methods().find((method) => method.id === this.selectedId()));\n```\n\n' +
          '- Keyboard navigation works.\n- Screen reader output verified.',
      },
    ],
    6,
  );

  fs.writeFileSync(
    path.join(sessionsDir, `${id}.jsonl`),
    `${lines.join('\n')}\n`,
    'utf8',
  );
  return id;
}

/**
 * Create an isolated HOME, XDG dirs, a scratch git workspace with realistic
 * diffs/branches, and seeded Claude CLI session JSONL files.
 */
export function seedWorkspace(): SeededRemoteWorkspace {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-mob-'));
  let repo: ScratchRepo | undefined;
  try {
    const home = path.join(base, 'home');
    const userDataDir = path.join(base, 'udd');
    const dbPath = path.join(base, 'ptah.db');
    fs.mkdirSync(path.join(home, '.config'), { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });

    repo = createScratchRepo();
    const longFile =
      'src/features/checkout/components/payment-method-selector/payment-method-selector.component.ts';
    repo.write(longFile, 'export const a = 1;\nexport const b = 2;\n');
    repo.write('README.md', '# Acme storefront\n');
    repo.write('src/index.ts', 'console.log("hello");\n');
    repo.git('add', '-A');
    repo.git(
      'commit',
      '-m',
      'feat: initial storefront with checkout and payment method selector',
    );
    repo.git(
      'branch',
      'feature/very-long-branch-name-for-checkout-redesign-2026',
    );
    repo.write(
      longFile,
      'export const a = 10;\nexport const b = 2;\nexport const reallyLongIdentifierNameForTheSelectedPaymentMethod = "card_visa_debit_international";\n',
    );
    repo.write('src/index.ts', 'console.log("hello world");\n');
    repo.write('docs/new-notes.md', 'notes\n');
    repo.git('add', 'src/index.ts');

    const workspaceRoot = path.resolve(repo.root);
    const sessionsDir = path.join(
      home,
      '.claude',
      'projects',
      escapeWorkspacePath(workspaceRoot),
    );
    fs.mkdirSync(sessionsDir, { recursive: true });

    const sessionIds = SEEDED_SESSION_TITLES.map((title, index) =>
      writeSeededSession(sessionsDir, workspaceRoot, title, index, longFile),
    );

    const activeRepo = repo;
    return {
      base,
      home,
      workspaceRoot,
      userDataDir,
      dbPath,
      sessionsDir,
      sessionIds,
      sessionTitles: SEEDED_SESSION_TITLES,
      cleanup: () => {
        activeRepo.cleanup();
        try {
          fs.rmSync(base, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup of temp directories.
        }
      },
    };
  } catch (error) {
    repo?.cleanup();
    try {
      fs.rmSync(base, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of temp directories on failure.
    }
    throw error;
  }
}

/**
 * Launch the built Electron app against an isolated home, XDG dirs, userData,
 * and SQLite DB path with NODE_ENV=development and PTAH_E2E=1.
 */
export async function launchIsolated(
  seed: SeededRemoteWorkspace,
  extraEnv: Record<string, string> = {},
): Promise<IsolatedElectronContext> {
  const entry = resolveElectronEntry();
  if (!fs.existsSync(entry)) {
    throw new Error(
      `[remote-client] Electron entry not found at ${entry}. Run \`npx nx build-dev ptah-electron && npx nx copy-renderer-dev ptah-electron\` first.`,
    );
  }

  const env: Record<string, string | undefined> = { ...process.env };
  delete env['ELECTRON_RUN_AS_NODE'];

  // Strip inherited PTAH_* path/mode overrides (e.g. PTAH_SETTINGS_DIR,
  // PTAH_SESSIONS_DB_PATH, PTAH_CONFIG_PATH, PTAH_MCP_INTENT_PATH) and provider
  // home overrides so the isolated guard Electron process cannot read or mutate
  // real user config/sessions outside the temp HOME and bwrap tmpfs mounts.
  for (const key of Object.keys(env)) {
    if (key.startsWith('PTAH_')) delete env[key];
  }
  for (const key of [
    'CLAUDE_CONFIG_DIR',
    'CODEX_HOME',
    'GROK_HOME',
    'KIMI_CODE_HOME',
  ]) {
    delete env[key];
  }

  Object.assign(env, {
    NODE_ENV: 'development',
    PTAH_NO_DEVTOOLS: '1',
    PTAH_E2E: '1',
    HOME: seed.home,
    USERPROFILE: seed.home,
    XDG_CONFIG_HOME: path.join(seed.home, '.config'),
    XDG_CACHE_HOME: path.join(seed.home, '.cache'),
    XDG_DATA_HOME: path.join(seed.home, '.local', 'share'),
    PTAH_DB_PATH: seed.dbPath,
  });
  Object.assign(env, extraEnv);

  // A real window by default: Electron exits at launch under
  // `--ozone-platform=headless` on Linux (TASK_2026_2617 audit). Opt in with
  // PTAH_MOBILE_GUARD_HEADLESS=1 where that platform works.
  const headlessArgs =
    process.env['PTAH_MOBILE_GUARD_HEADLESS'] === '1'
      ? ['--ozone-platform=headless']
      : [];

  const app = await _electron.launch({
    args: [
      entry,
      '--no-sandbox',
      `--user-data-dir=${seed.userDataDir}`,
      ...headlessArgs,
      seed.workspaceRoot,
    ],
    env: env as Record<string, string>,
    timeout: 120_000,
  });

  try {
    const win = await app.firstWindow({ timeout: 120_000 });
    await win.waitForURL(
      (url) => url.pathname.endsWith('/renderer/index.html'),
      { timeout: 120_000 },
    );
    await win.waitForSelector('ptah-electron-shell', { timeout: 120_000 });
    return { app, win };
  } catch (error) {
    await app.close().catch(() => undefined);
    throw error;
  }
}

/** Dispatch a renderer-to-main RPC through `window.vscode.postMessage`. */
export async function rpc<T = Record<string, unknown>>(
  win: Page,
  method: string,
  params: Record<string, unknown> = {},
  timeout = 60_000,
): Promise<RpcEnvelope<T>> {
  return win.evaluate(
    (args) =>
      new Promise<RpcEnvelope<T>>((resolve, reject) => {
        const correlationId = `mob-${Math.random().toString(36).slice(2)}`;
        const timer = setTimeout(
          () => reject(new Error(`rpc timeout: ${args.method}`)),
          args.timeout,
        );
        const onMessage = (event: MessageEvent): void => {
          const data = event.data as RpcEnvelope<T> | undefined;
          if (data?.correlationId !== correlationId) return;
          clearTimeout(timer);
          window.removeEventListener('message', onMessage);
          resolve(data);
        };
        window.addEventListener('message', onMessage);
        const host = window as unknown as {
          vscode: { postMessage: (message: unknown) => void };
        };
        host.vscode.postMessage({
          type: 'rpc:call',
          payload: {
            method: args.method,
            params: args.params,
            correlationId,
          },
        });
      }),
    { method, params, timeout },
  );
}

/**
 * Enable remote access, mint a loopback-scoped pairing code, open a mobile
 * Chromium context (`isMobile`, `hasTouch`, DPR 3) on `http://127.0.0.1:<port>/pair`,
 * and submit the pairing code until `ptah-electron-shell` renders.
 */
export async function pairRemoteClient(
  win: Page,
  viewport: { width: number; height: number } = { width: 390, height: 844 },
): Promise<PairedRemoteClient> {
  const enabled = await rpc<{ ok?: boolean }>(win, 'remoteAccess:enable');
  if (!enabled.success || enabled.data?.ok !== true) {
    throw new Error(`remoteAccess:enable failed: ${JSON.stringify(enabled)}`);
  }

  const status = await rpc<{
    ports?: { local?: number };
    exposure?: unknown;
    state?: string;
    urls?: { tailnet?: string | null };
  }>(win, 'remoteAccess:getStatus');

  // Loopback safety check before minting a pairing code or opening Chromium:
  // the guard must never run against a non-local or Tailscale-exposed host.
  const state = status.data?.state ?? null;
  const exposure = status.data?.exposure ?? null;
  const tailnetUrl = status.data?.urls?.tailnet ?? null;
  if (state !== 'local-only' || exposure !== null || tailnetUrl !== null) {
    throw new Error(
      `Refusing to pair non-loopback remote access (state=${String(state)}, exposure=${JSON.stringify(exposure)}, tailnet=${String(tailnetUrl)})`,
    );
  }

  const port = status.data?.ports?.local;
  if (typeof port !== 'number' || port <= 0) {
    throw new Error(
      `unexpected local port in remoteAccess:getStatus: ${JSON.stringify(status)}`,
    );
  }

  const codeReply = await rpc<{
    code?: string;
    pairingCode?: { code?: string };
  }>(win, 'remoteAccess:createPairingCode', { scope: 'loopback' });
  if (!codeReply.success) {
    throw new Error(
      `remoteAccess:createPairingCode failed: ${JSON.stringify(codeReply)}`,
    );
  }
  const code =
    codeReply.data?.code ?? codeReply.data?.pairingCode?.code ?? undefined;
  if (!code) {
    throw new Error(
      `no pairing code in reply: ${JSON.stringify(codeReply.data)}`,
    );
  }

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport,
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 3,
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/pair`);
    await page.fill('#pair-code', code);
    await page.click('#pair-submit');

    const openLink = page.locator('#pair-open');
    await Promise.race([
      page.waitForSelector('ptah-electron-shell', { timeout: 60_000 }),
      openLink
        .waitFor({ state: 'visible', timeout: 60_000 })
        .then(() => openLink.click()),
    ]).catch(() => undefined);
    await page.waitForSelector('ptah-electron-shell', { timeout: 90_000 });

    return {
      browser,
      context,
      page,
      code,
      port,
      exposure: status.data?.exposure ?? null,
      state: status.data?.state ?? null,
      tailnetUrl: status.data?.urls?.tailnet ?? null,
    };
  } catch (error) {
    await browser.close().catch(() => undefined);
    throw error;
  }
}

/**
 * Measure layout overflow, visible interactive element bounds, main surface
 * host bounds, touch target sizes, and clipped/unreachable controls on a page.
 */
export async function measureLayout(page: Page): Promise<LayoutMeasurement> {
  return page.evaluate((): LayoutMeasurement => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const scrollingEl = document.scrollingElement ?? document.documentElement;
    const scrollWidth = scrollingEl.scrollWidth;

    const isVisible = (el: Element): boolean => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        style.visibility !== 'hidden' &&
        !el.closest('[inert], [aria-hidden="true"]')
      );
    };

    const describe = (el: Element): string => {
      const id =
        el.getAttribute('data-testid') ||
        el.getAttribute('data-test') ||
        el.getAttribute('aria-label') ||
        '';
      const cls = (typeof el.className === 'string' ? el.className : '')
        .trim()
        .split(/\s+/)
        .slice(0, 4)
        .join('.');
      return `${el.tagName.toLowerCase()}${id ? `[${id.slice(0, 40)}]` : ''}${cls ? `.${cls.slice(0, 70)}` : ''}`;
    };

    // Exempt only intentional horizontal scrollers that lie inside the viewport:
    //   1. `pre`, `[role="tablist"]`, or a table scroll wrapper marked `[data-guard-scroll-x]`
    //      with computed `overflow-x` in `auto|scroll`, OR
    //   2. an ancestor whose computed `overflow-x` is `auto|scroll` AND `overflow-y` is
    //      `hidden|clip`.
    // Vertical panels (`overflow-y: auto|scroll`) compute `overflow-x: auto` per CSS
    // rules, so they intentionally receive NO exemption here.
    const nearestHorizontalScroller = (el: Element): Element | null => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        const style = getComputedStyle(p);
        const ox = style.overflowX;
        const oy = style.overflowY;
        if (ox !== 'auto' && ox !== 'scroll') continue;
        const isIntentionalMarker = p.matches(
          'pre, [role="tablist"], [data-guard-scroll-x]',
        );
        const isHorizontalOnly = oy === 'hidden' || oy === 'clip';
        if (isIntentionalMarker || isHorizontalOnly) return p;
      }
      return null;
    };

    const inLegitimateScroller = (el: Element): boolean => {
      const scroller = nearestHorizontalScroller(el);
      if (!scroller) return false;
      const sr = scroller.getBoundingClientRect();
      return sr.left >= -1 && sr.right <= vw + 1;
    };

    const all = [...document.body.querySelectorAll('*')].filter(isVisible);
    const off = all.filter(
      (el) =>
        el.getBoundingClientRect().right > vw + 1 &&
        !el.closest('ptah-aurora-effect, svg'),
    );
    const offTop = off
      .filter((el) => !el.parentElement || !off.includes(el.parentElement))
      .concat(
        off.filter((el) => {
          const parent = el.parentElement;
          return (
            parent !== null &&
            off.includes(parent) &&
            parent.getBoundingClientRect().right <= vw + 1
          );
        }),
      );

    const interactiveSelector =
      'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"]';
    const controls = all.filter((el) => el.matches(interactiveSelector));

    const interactiveOffenders: InteractiveOffender[] = controls
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.right > vw + 1 && !inLegitimateScroller(el);
      })
      .map((el) => {
        const rect = el.getBoundingClientRect();
        const testId =
          el.getAttribute('data-testid') ||
          el.getAttribute('data-test') ||
          el.getAttribute('aria-label') ||
          '';
        const classExcerpt = (
          typeof el.className === 'string' ? el.className : ''
        )
          .trim()
          .split(/\s+/)
          .slice(0, 4)
          .join(' ')
          .slice(0, 70);
        return {
          tag: el.tagName.toLowerCase(),
          testId,
          classExcerpt,
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          text: (el.textContent ?? '').trim().slice(0, 40),
        };
      });

    const configHost = document.querySelector(
      '[data-test="configuration-surface-host"]',
    );
    const routedHost = configHost
      ? null
      : document.querySelector('[data-shell-surface]');
    const hostEl = configHost ?? routedHost;
    const hostRect = hostEl?.getBoundingClientRect();
    const mainHost: MainHostMeasurement =
      hostEl && hostRect
        ? {
            found: true,
            selector: configHost
              ? '[data-test="configuration-surface-host"]'
              : '[data-shell-surface]',
            left: Math.round(hostRect.left),
            right: Math.round(hostRect.right),
            width: Math.round(hostRect.width),
          }
        : {
            found: false,
            selector: '[data-test="configuration-surface-host"]',
            left: 0,
            right: 0,
            width: 0,
          };

    const small = controls.filter((el) => {
      const rect = el.getBoundingClientRect();
      return rect.width < 44 || rect.height < 44;
    });

    const unreachable: string[] = [];
    for (const el of controls) {
      const rect = el.getBoundingClientRect();
      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;
      const scroll = inLegitimateScroller(el);
      if (cx > vw || cx < 0) {
        if (!scroll)
          unreachable.push(`${describe(el)} offscreen x=${Math.round(cx)}`);
        continue;
      }
      if (cy > vh || cy < 0) continue;

      let clip: Element | null = null;
      for (
        let p = el.parentElement;
        p && p !== document.body;
        p = p.parentElement
      ) {
        const style = getComputedStyle(p);
        const pr = p.getBoundingClientRect();
        if (style.overflowX !== 'visible' && (cx > pr.right || cx < pr.left)) {
          clip = p;
          break;
        }
      }
      if (clip) {
        unreachable.push(
          `${describe(el)} clipped-x by ${describe(clip)}${scroll ? ' (scrollable)' : ''}`,
        );
        continue;
      }
      const hit = document.elementFromPoint(cx, cy);
      if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) {
        unreachable.push(`${describe(el)} covered by ${describe(hit)}`);
      }
    }

    const hover = [...document.body.querySelectorAll('*')].filter((el) => {
      const cls = typeof el.className === 'string' ? el.className : '';
      if (
        !/(group-hover|peer-hover|hover:opacity-100|hover:visible)/.test(cls)
      ) {
        return false;
      }
      if (!/(^|\s)(opacity-0|invisible|hidden)(\s|$)/.test(cls)) return false;
      const style = getComputedStyle(el);
      return (
        style.opacity === '0' ||
        style.visibility === 'hidden' ||
        style.display === 'none'
      );
    });

    const cut = all.filter((el) => {
      const style = getComputedStyle(el);
      const hasClip =
        style.textOverflow === 'ellipsis' ||
        style.overflow === 'hidden' ||
        style.overflowX === 'hidden' ||
        style.webkitLineClamp !== 'none';
      if (!hasClip) return false;
      return (
        el.childElementCount <= 1 &&
        Boolean(el.textContent?.trim()) &&
        el.clientWidth > 0 &&
        el.scrollWidth > el.clientWidth + 1 &&
        !el.closest('.sr-only')
      );
    });

    const narrow = all.filter(
      (el) =>
        el.childElementCount === 0 &&
        (el.textContent?.trim().length ?? 0) > 20 &&
        el.getBoundingClientRect().width < 90 &&
        el.getBoundingClientRect().height > 60,
    );

    const uniq = (items: string[], limit: number): string[] =>
      [...new Set(items)].slice(0, limit);

    return {
      vw,
      vh,
      scrollWidth,
      docOverflow: scrollWidth - vw,
      maxRight:
        Math.round(
          Math.max(vw, ...off.map((el) => el.getBoundingClientRect().right)),
        ) - vw,
      offRight: off.length,
      culprits: uniq(
        offTop.map(
          (el) =>
            `${describe(el)} r=${Math.round(el.getBoundingClientRect().right)}${inLegitimateScroller(el) ? ' (in scroller)' : ''}`,
        ),
        8,
      ),
      interactiveOffenders,
      mainHost,
      controls: controls.length,
      small: small.length,
      smallEx: uniq(
        small.map((el) => {
          const rect = el.getBoundingClientRect();
          return `${describe(el)} ${Math.round(rect.width)}x${Math.round(rect.height)}`;
        }),
        10,
      ),
      under24: small.filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width < 24 || rect.height < 24;
      }).length,
      hover: hover.length,
      hoverEx: uniq(hover.map(describe), 5),
      cut: cut.length,
      cutEx: uniq(
        cut.map(
          (el) =>
            `"${(el.textContent ?? '').trim().slice(0, 40)}" ${el.clientWidth}/${el.scrollWidth}`,
        ),
        6,
      ),
      narrow: uniq(
        narrow.map(
          (el) =>
            `"${(el.textContent ?? '').trim().slice(0, 40)}" ${Math.round(el.getBoundingClientRect().width)}px wide`,
        ),
        4,
      ),
      unreachable: unreachable.length,
      unreachableEx: uniq(unreachable, 10),
    };
  });
}
