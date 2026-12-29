/**
 * Visual check for TASK_2026_2651: a `ptah-ui` stats block reads "not detected" for
 * `$tests.*` in a turn without tests, and keeps a real 0 when a test run failed.
 * History is replayed through `chat:resume`; all data is invented.
 *
 *   node scripts/verify.mjs --exec --task tests-not-run-visual -- node node_modules/@playwright/test/cli.js test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts tests-not-run.shot
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { TurnChangeSet } from '@ptah-extension/shared';
import { test, expect } from '../support/fixtures';
import {
  openSessionFromList,
  prepareCanvasWithSessions,
  type GeneratedEvent,
  type SessionFixture,
} from '../support/perf-session-fixture';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(ROOT, '.ptah/specs/TASK_2026_2651_4b0a/shots');
const WORKSPACE = 'C:\\ptah-e2e-ws';

const BLOCK = [
  '```ptah-ui',
  'stats',
  '  Files changed | $diff.files',
  '  Tests passed | $tests.passed',
  '  Prompt cost | $usage.cost',
  '```',
].join('\n');

function makeSession(
  label: string,
  failedTest: boolean,
): { session: SessionFixture; changeSet: TurnChangeSet } {
  const id = randomUUID();
  const base = Date.now() - 60_000;
  const marker = `E2E_${label}`;
  const events: (GeneratedEvent & Record<string, unknown>)[] = [];
  const push = (at: number, event: Record<string, unknown>): void => {
    events.push({
      id: `${id}-${events.length}`,
      timestamp: at,
      sessionId: id,
      source: 'history',
      ...event,
    } as GeneratedEvent & Record<string, unknown>);
  };
  const userId = `${label}-u`;
  const messageId = `${label}-a`;
  push(base, { eventType: 'message_start', messageId: userId, role: 'user' });
  push(base + 1, {
    eventType: 'text_delta',
    messageId: userId,
    blockIndex: 0,
    delta: 'Tidy the date helpers',
  });
  push(base + 1_000, {
    eventType: 'message_start',
    messageId,
    role: 'assistant',
  });
  if (failedTest) {
    push(base + 1_100, {
      eventType: 'tool_start',
      messageId,
      toolCallId: 'tc-test',
      toolName: 'Bash',
      isTaskTool: false,
      toolInput: { command: 'npx jest helpers' },
    });
    push(base + 1_200, {
      eventType: 'tool_result',
      messageId,
      toolCallId: 'tc-test',
      output: 'Tests:       1 failed, 1 total',
      isError: true,
    });
  }
  push(base + 1_300, {
    eventType: 'text_delta',
    messageId,
    blockIndex: 0,
    delta: `${marker}\n\n${BLOCK}\n`,
  });
  push(base + 1_400, {
    eventType: 'message_complete',
    messageId,
    stopReason: 'end_turn',
    tokenUsage: { input: 1200, output: 340 },
    cost: 0.0421,
    duration: 8200,
  });
  return {
    session: {
      id,
      name: label,
      marker,
      events,
      actualCount: events.length,
      paging: {
        tail: { events: [], olderCursor: null, resumableSubagents: [] },
        olderPages: {},
      },
    },
    changeSet: {
      sessionId: id,
      workspaceRoot: WORKSPACE,
      turnStartedAt: base + 500,
      turnEndedAt: base + 5_000,
      files: [
        { path: 'src/helpers.ts', status: 'M', additions: 12, deletions: 3 },
        { path: 'src/dates.ts', status: 'A', additions: 40, deletions: 0 },
      ],
      truncatedCount: 0,
      totals: { files: 2, additions: 52, deletions: 3 },
      countsUnavailable: false,
    },
  };
}

async function setTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  const html = page.locator('html');
  if ((await html.getAttribute('data-theme-mode')) !== theme) {
    await page.mouse.move(2, 2);
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await expect(page.locator('ptah-tooltip-panel')).toHaveCount(0);
    await page.getByRole('button', { name: 'Change theme' }).click();
    await page
      .getByRole('tab', {
        name: theme === 'dark' ? 'Dark' : 'Light',
        exact: true,
      })
      .click();
    await expect(html)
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
  await expect(html).toHaveAttribute('data-theme-mode', theme);
}

/** Text, wrapping, overflow and contrast facts for every leaf text of a block. */
async function measure(block: Locator): Promise<unknown> {
  return block.evaluate((host) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const paint = (colors: string[]): number[] => {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, 1, 1);
      for (const color of colors) {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
      }
      return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3));
    };
    const luminance = (rgb: number[]): number => {
      const [r, g, b] = rgb.map((v) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const blockRect = host.getBoundingClientRect();
    const texts = Array.from(host.querySelectorAll<HTMLElement>('*'))
      .filter((el) =>
        Array.from(el.childNodes).some(
          (n) => n.nodeType === 3 && n.textContent?.trim(),
        ),
      )
      .map((el) => {
        const backgrounds: string[] = [];
        for (let at: Element | null = el; at; at = at.parentElement) {
          backgrounds.unshift(getComputedStyle(at).backgroundColor);
        }
        const style = getComputedStyle(el);
        const bg = paint(backgrounds);
        const fg = paint([...backgrounds, style.color]);
        const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = Array.from(range.getClientRects());
        return {
          text: el.textContent!.trim(),
          font: `${style.fontSize}/${style.fontWeight}`,
          contrast: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100,
          lines: new Set(lines.map((r) => Math.round(r.top))).size,
          clipped: el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0,
          outsideBlock: lines.some(
            (r) =>
              r.right > blockRect.right + 0.5 || r.left < blockRect.left - 0.5,
          ),
          offViewport: lines.some((r) => r.right > window.innerWidth + 0.5),
        };
      });
    return {
      viewport: window.innerWidth,
      block: [Math.round(blockRect.left), Math.round(blockRect.right)],
      blockOverflow: host.scrollWidth - host.clientWidth,
      documentOverflow:
        document.documentElement.scrollWidth - window.innerWidth,
      texts,
    };
  });
}

for (const spec of [
  { suffix: '', expected: 'not detected', label: 'NOTESTS', failed: false },
  { suffix: '-failed', expected: '0', label: 'FAILEDTEST', failed: true },
]) {
  test(`captures the tests tile reading ${spec.expected}`, async ({
    ui,
    mainWindow: page,
  }) => {
    test.setTimeout(290_000);
    mkdirSync(OUT, { recursive: true });
    const cdp = await page.context().newCDPSession(page);
    const resize = async (width: number, height: number): Promise<void> => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await expect
        .poll(() => page.evaluate(() => window.innerWidth))
        .toBe(width);
    };

    const item = { ...spec, ...makeSession(spec.label, spec.failed) };
    await ui.mockRpc({
      'git:turnChangeSets': `(params) => ({ changeSets: [${JSON.stringify(item.changeSet)}].filter((s) => s.sessionId === params.sessionId) })`,
    });
    await resize(1440, 1000);

    await ui.prepare();
    await prepareCanvasWithSessions(ui, [item.session], {
      supportsPaging: false,
    });
    await openSessionFromList(page, item.session.name);
    const block = page
      .locator('ptah-canvas-focus-area')
      .filter({ hasText: item.session.marker })
      .locator('ptah-ui-block')
      .first();
    await expect(block).toContainText('Files changed');
    await expect(block).toContainText('$0.04');
    await expect
      .poll(async () =>
        (await block.innerText()).replace(/\s+/g, ' ').toLowerCase(),
      )
      .toContain(`tests passed ${item.expected} `);

    for (const theme of ['dark', 'light'] as const) {
      await resize(1440, 1000);
      await setTheme(page, theme);
      for (const width of [1440, 390] as const) {
        await resize(width, width === 390 ? 844 : 1000);
        if (width === 390) {
          const close = page.getByRole('button', {
            name: 'Close session details',
          });
          if (await close.isVisible()) await close.click();
          await expect(close).toBeHidden();
        }
        await block.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await page.mouse.move(2, 2);
        await page.evaluate(async () => {
          await document.fonts.ready;
          await new Promise((done) => setTimeout(done, 600));
        });
        await expect(block).toBeInViewport({ ratio: 1 });
        // Fails when a drawer or overlay covers the block.
        await block.click({ trial: true });
        const name = `tests-not-run-${theme}-${width}${item.suffix}`;
        console.log(`${name} ${JSON.stringify(await measure(block))}`);
        const shot = {
          type: 'jpeg',
          quality: 92,
          scale: 'css',
          animations: 'disabled',
        } as const;
        await page.screenshot({ ...shot, path: join(OUT, `${name}.jpg`) });
        await block.screenshot({
          ...shot,
          path: join(OUT, `${name}-block.jpg`),
        });
      }
    }
  });
}
