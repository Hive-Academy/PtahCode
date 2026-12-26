/**
 * TASK_2026_2547_9da2 visual review: the complete Analytics page (full width,
 * Plan limits board, card columns) in both themes, with the same sample data
 * as the approved mock, then the Plan limits states the mock does not show.
 *
 * Build first (each under the verify lock):
 *   node scripts/verify.mjs --exec --task <n1> -- nx run ptah-electron:build-dev
 *   node scripts/verify.mjs --exec --task <n2> -- nx run ptah-electron:copy-renderer-dev
 * Then capture:
 *   node scripts/verify.mjs --exec --task <n3> -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts analytics-page.shot
 * Optional: PTAH_SHOT_DIR overrides the output directory.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { CDPSession, Page } from '@playwright/test';
import type { PlanLimitOwnerSnapshot, PlanLimitWindow } from '@ptah-extension/shared';
import { test, expect } from '../support/fixtures';
import { fiveStateSnapshot } from './plan-limits-cards.fixtures';
import { usageSummary } from './usage-dashboard.fixtures';

const OUT = resolve(
  __dirname,
  '../../../..',
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/specs/TASK_2026_2547_9da2/screenshots',
);
const HOUR = 3_600_000;
const THEMES = ['dark', 'light'] as const;
const WORKSPACE = { folders: ['/demo'], root: '/demo', activeFolder: '/demo', name: 'demo' };

type Snapshot = ReturnType<typeof fiveStateSnapshot>;

const at = (window: PlanLimitWindow, percent: number, resetsAt: number): PlanLimitWindow => ({
  ...window,
  used: { kind: 'percent', percent },
  resetsAt,
});

const family = (window: PlanLimitWindow, group: string, percent: number, resetsAt: number): PlanLimitWindow => ({
  ...at(window, percent, resetsAt),
  group,
  usedSource: 'provider-unofficial',
  resetSource: 'provider-unofficial',
});

/** The providers of the approved mock. */
function mockSnapshot(now: number): Snapshot {
  const base = fiveStateSnapshot(now);
  const by = (key: string): PlanLimitOwnerSnapshot => {
    const owner = base.owners.find((entry) => entry.owner.key === key);
    if (!owner) throw new Error(`No fixture owner ${key}`);
    return owner;
  };
  const codex = by('codex:pro');
  const api = by('codex-api:key');
  const spend = api.apiKeyUsage;
  if (!spend) throw new Error('No spend fixture');
  const period = (usd: number, requests: number, input: number, output: number, cache: number) => ({
    ...spend.cumulative,
    knownCostMicroUsd: usd * 1_000_000,
    pricedEvents: requests,
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: cache,
    cacheCreationTokens: 0,
  });
  const [fiveHour, weekly] = codex.windows;
  const make = (providerId: string, label: string, windows: PlanLimitWindow[]): PlanLimitOwnerSnapshot => ({
    ...codex,
    owner: { key: `${providerId}:x`, providerId, identityKind: 'account', label },
    windows,
  });
  return {
    ...base,
    owners: [
      { ...codex, windows: [at(fiveHour, 92, now + 1.7 * HOUR), at(weekly, 58, weekly.resetsAt ?? now)] },
      make('anthropic', 'Claude Max', [at(fiveHour, 34, now + 3.2 * HOUR), at(weekly, 47, now + 60 * HOUR)]),
      make('antigravity', 'Antigravity (subscription)', [
        family(weekly, 'Gemini Models', 64, now + 80 * HOUR),
        family(fiveHour, 'Gemini Models', 18, now + 2 * HOUR),
        family(weekly, 'Claude and GPT models', 12, now + 80 * HOUR),
        family(fiveHour, 'Claude and GPT models', 3, now + 2 * HOUR),
      ]),
      make('ollama-cloud', 'Ollama Cloud', [at(weekly, 41, now + 110 * HOUR)]),
      { ...api, apiKeyUsage: { ...spend, periods: { today: spend.cumulative, '7d': period(6.8, 31, 71_000, 20_000, 1_500_000), '30d': period(24.1, 118, 260_000, 74_000, 5_600_000) } } },
      by('grok:cli'),
    ],
  };
}

async function setTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  const mode = () => page.locator('html').getAttribute('data-theme-mode');
  if ((await mode()) !== theme) {
    const name = theme === 'dark' ? 'Dark' : 'Light';
    await page.getByRole('button', { name: 'Change theme' }).click();
    await page.getByRole('tab', { name, exact: true }).click();
    if ((await mode()) !== theme) {
      await page.getByRole('tabpanel', { name, exact: true }).getByRole('button').first().click();
    }
    await page.keyboard.press('Escape');
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme-mode', theme);
}

async function setSize(page: Page, cdp: CDPSession, width: number, height: number): Promise<void> {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
  // The charts and the container queries settle after the resize.
  await page.waitForTimeout(600);
}

/** Board elements whose text does not fit; a title truncates by design. */
const overflow = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll('.board-row, .board-row *')]
      .filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline' && !el.closest('.board-head, .sr-only'))
      .map((el) => `${el.className}: ${el.textContent?.trim().slice(0, 40)}`),
  );

test('captures the Analytics page at five widths in both themes', async ({ ui, mainWindow: page }) => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  const now = Date.now();
  await ui.mockRpc({
    'workspace:getInfo': WORKSPACE,
    'analytics:spendSummary': usageSummary(now),
    'provider:getPlanLimits': mockSnapshot(now),
  });
  await ui.prepare();
  await ui.goto('dashboard');
  await expect(page.getByTestId('usage-chart-svg')).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  const report: Record<string, string[]> = {};
  for (const theme of THEMES) {
    await setTheme(page, theme);
    for (const width of [900, 1200, 1440, 1920, 2560]) {
      await setSize(page, cdp, width, 1200);
      // Fit the window to the content, so one capture holds the whole page.
      const height = await page.evaluate(() => {
        const top = document.querySelector('ptah-page-header')?.getBoundingClientRect().top ?? 0;
        const grid = document.querySelector('ptah-usage-dashboard')?.getBoundingClientRect();
        return Math.ceil((grid?.bottom ?? 0) - top) + 80;
      });
      await setSize(page, cdp, width, height);
      expect(await overflow(page), `${theme} ${width}`).toEqual([]);
      await page.screenshot({ path: join(OUT, `page-${theme}-${width}.png`), animations: 'disabled' });
      report[`${theme}-${width}`] = await page.evaluate(() =>
        [...document.querySelectorAll('ptah-plan-limits-panel, .board-row, .usage-cards section, [data-testid="usage-repository"], [data-testid="usage-provider-row"]')].map((el) => {
          const r = el.getBoundingClientRect();
          return `${el.getAttribute('aria-label') ?? el.getAttribute('data-testid') ?? el.tagName} x${Math.round(r.x)} y${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`;
        }),
      );
    }
  }
  writeFileSync(join(OUT, 'measurements.json'), JSON.stringify(report, null, 1));
});

test('captures the Plan limits states that the mock does not show', async ({ ui, mainWindow: page }) => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  const now = Date.now();
  const mock = mockSnapshot(now);
  const states = fiveStateSnapshot(now);
  const long = 'Northwind Research and Development Laboratories Enterprise Account (subscription)';
  const renamed = (owner: PlanLimitOwnerSnapshot, index: number): PlanLimitOwnerSnapshot => ({
    ...owner,
    owner: { ...owner.owner, key: `${owner.owner.key}:${index}`, label: index % 2 ? long : owner.owner.label },
  });
  const cases: Record<string, Snapshot> = {
    states,
    single: { ...mock, owners: mock.owners.slice(0, 1) },
    many: { ...mock, owners: [...mock.owners, ...states.owners].map(renamed) },
    empty: { ...mock, owners: [] },
  };
  await ui.mockRpc({ 'workspace:getInfo': WORKSPACE, 'analytics:spendSummary': usageSummary(now), 'provider:getPlanLimits': cases['states'] });
  await ui.prepare();
  await ui.goto('dashboard');
  const panel = page.locator('ptah-plan-limits-panel');
  const cdp = await page.context().newCDPSession(page);
  for (const [name, snapshot] of Object.entries(cases)) {
    await ui.mockRpc({ 'provider:getPlanLimits': snapshot });
    await page.getByRole('button', { name: 'Refresh' }).first().click();
    await expect(panel.locator('[aria-busy="true"]')).toHaveCount(0);
    await expect(panel.getByTestId('plan-limit-board-row')).toHaveCount(snapshot.owners.length);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      for (const width of [900, 1440]) {
        await setSize(page, cdp, width, 2600);
        expect(await overflow(page), `${name} ${theme} ${width}`).toEqual([]);
        await panel.screenshot({ path: join(OUT, `limits-${name}-${theme}-${width}.png`), animations: 'disabled' });
      }
    }
  }
});
