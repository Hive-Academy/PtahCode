/** "Visual reports" switch visual gate: On, Off, Blocked, Loading and Error in both themes, desktop and 390 px. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { UI_RPC_ERROR_KEY, UI_RPC_PENDING_KEY } from '../support/ui-driver';
import {
  dynamicMocks,
  staticMocks,
  visualReportsBlockedMocks,
  visualReportsOffMocks,
  WORKSPACE,
} from './settings-advanced.fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/tmp/visual-reports-shots',
);
const STATES = {
  on: {},
  off: visualReportsOffMocks,
  blocked: visualReportsBlockedMocks,
  // The list reply never arrives: the switch stays disabled.
  loading: { 'outputStyle:list': { [UI_RPC_PENDING_KEY]: true } },
  // The write fails and the re-read shows the stored value: the inline error shows.
  error: {
    'outputStyle:setVisualReports': { [UI_RPC_ERROR_KEY]: 'port closed' },
  },
};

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
  const html = page.locator('html');
  if ((await html.getAttribute('data-theme-mode')) !== theme) {
    await page.getByRole('button', { name: 'Change theme' }).click();
    await page
      .getByRole('tab', {
        name: theme === 'dark' ? 'Dark' : 'Light',
        exact: true,
      })
      .click();
    const applied = await expect(html)
      .toHaveAttribute('data-theme-mode', theme, { timeout: 3_000 })
      .then(
        () => true,
        () => false,
      );
    if (!applied) {
      const glass = page
        .getByRole('button', { name: 'Ptah Glass', exact: true })
        .first();
      await (
        (await glass.isVisible())
          ? glass
          : page.locator('button.theme-tile:visible').first()
      ).click();
    }
    await page.keyboard.press('Escape');
  }
  await expect(html).toHaveAttribute('data-theme-mode', theme);
}

/** Text contrast over the composited ancestor backgrounds (gradients and blur are not counted). */
function measure(card: Element) {
  const context = document
    .createElement('canvas')
    .getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
  const pixel = (layers: string[]): number[] => {
    for (const color of layers) {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    }
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const luminance = (rgb: number[]): number =>
    rgb
      .map((v) =>
        v / 255 <= 0.04045
          ? v / 255 / 12.92
          : ((v / 255 + 0.055) / 1.055) ** 2.4,
      )
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const texts = [
    ...card.querySelectorAll(
      'ptah-output-style-visual-reports-toggle :is(label, span)',
    ),
  ].map((span) => {
    const backgrounds: string[] = [];
    for (let node: Element | null = span; node; node = node.parentElement) {
      backgrounds.unshift(getComputedStyle(node).backgroundColor);
    }
    const [a, b] = [
      pixel(backgrounds),
      pixel([...backgrounds, getComputedStyle(span).color]),
    ].map(luminance);
    return {
      text: span.textContent?.trim().slice(0, 30),
      ratio:
        Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) /
        100,
      fontSize: getComputedStyle(span).fontSize,
      clipped:
        span.scrollWidth > span.clientWidth + 1 &&
        getComputedStyle(span).display !== 'inline',
    };
  });
  const box = (selector: string) =>
    card.querySelector(selector)?.getBoundingClientRect().toJSON();
  return {
    innerWidth: window.innerWidth,
    pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
    cardOverflow: card.scrollWidth - card.clientWidth,
    toggle: box('[data-testid="output-style-visual-reports-toggle"]'),
    newStyle: box('[data-testid="output-style-new-button"]'),
    list: box('ptah-output-style-list'),
    row: box('ptah-output-style-visual-reports-toggle > *'),
    texts,
  };
}

for (const [state, mocks] of Object.entries(STATES)) {
  test(`captures the Visual reports switch: ${state}`, async ({
    ui,
    mainWindow: page,
  }) => {
    mkdirSync(OUT, { recursive: true });
    await ui.mockRpc({ ...staticMocks, ...dynamicMocks, ...mocks });
    await ui.prepare({
      initialView: 'settings',
      workspaceRoot: WORKSPACE,
      workspaceName: 'demo-workspace',
    });
    await ui.goto('settings');
    await page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('button', { name: 'Advanced', exact: true })
      .click();

    const card = page.getByTestId('output-style-card');
    const toggle = page.getByTestId('output-style-visual-reports-toggle');
    const unavailable = state === 'blocked' || state === 'loading';
    if (state === 'loading') {
      await expect(toggle).toBeDisabled();
    } else {
      await expect(toggle).toBeChecked({
        checked: state === 'on' || state === 'error',
      });
      await expect(toggle).toBeEnabled({ enabled: state !== 'blocked' });
    }
    await expect(
      page.getByTestId('output-style-visual-reports-blocked'),
    ).toHaveCount(state === 'blocked' ? 1 : 0);
    if (state === 'error') {
      await toggle.click();
      await expect(
        page.getByTestId('output-style-visual-reports-error'),
      ).toBeVisible();
      await expect(toggle).toBeChecked();
    }

    const cdp = await page.context().newCDPSession(page);
    const metrics: unknown[] = [];
    for (const theme of ['dark', 'light'] as const) {
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await setTheme(page, theme);
      for (const width of [1440, 390]) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width,
          height: 1600,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await expect
          .poll(() => page.evaluate(() => window.innerWidth))
          .toBe(width);
        await card.scrollIntoViewIfNeeded();
        await page.evaluate(() =>
          (document.activeElement as HTMLElement | null)?.blur(),
        );
        await settled(page);
        const name = `visual-reports-${state}-${theme}-${width}`;
        await card.screenshot({
          path: join(OUT, `${name}.png`),
          animations: 'disabled',
        });
        metrics.push({ name, ...(await card.evaluate(measure)) });

        if (!unavailable) {
          // Reach the switch by keyboard, so :focus-visible applies.
          await page.getByTestId('output-style-new-button').focus();
          await page.keyboard.press('Tab');
          await expect(toggle).toBeFocused();
          await settled(page);
          await card.screenshot({
            path: join(OUT, `${name}-focus.png`),
            animations: 'disabled',
          });
          // Padded close-up: shows a ring that reaches past the card edge.
          const box = (await toggle.boundingBox()) ?? {
            x: 16,
            y: 16,
            width: 32,
            height: 20,
          };
          await page.screenshot({
            path: join(OUT, `${name}-focus-zoom.png`),
            animations: 'disabled',
            clip: {
              x: box.x - 16,
              y: box.y - 16,
              width: box.width + 150,
              height: box.height + 32,
            },
          });
        }
      }
    }
    writeFileSync(
      join(OUT, `metrics-${state}.json`),
      JSON.stringify(metrics, null, 2) + '\n',
    );
  });
}
