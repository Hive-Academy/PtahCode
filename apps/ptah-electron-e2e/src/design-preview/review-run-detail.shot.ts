import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import type { Frame, Page } from '@playwright/test';

import { test, expect } from '../support/fixtures';

/**
 * Design preview capture for the review run-detail pane (TASK_2026_2383).
 * Covers empty / running / failed / partial runs in dark and light, plus a
 * narrow and a wide window. All RPC calls use the e2e fake listener.
 * Output: JPG files in PTAH_PREVIEW_OUT (default: dist/.../design-preview-shots).
 */
const OUT =
  process.env['PTAH_PREVIEW_OUT'] ??
  join(
    __dirname,
    '../../../../dist/apps/ptah-electron-e2e/design-preview-shots',
  );
const HEIGHT = 1000;

const repo = { owner: 'Hive-Academy', name: 'PtahCode' };
const now = Date.now();
const iso = (offsetMin: number) =>
  new Date(now + offsetMin * 60_000).toISOString();

const base = {
  repo,
  headSha: 'a'.repeat(40),
  trigger: 'poll' as const,
  configHash: 'b'.repeat(40),
  deadlineAt: iso(50),
  coverage: [],
};

const stage = (
  name: string,
  status: string,
  extra: Record<string, unknown> = {},
) => ({
  name,
  status,
  family: null,
  scope: null,
  durationMs: null,
  error: null,
  artifactPath: null,
  ...extra,
});

const lens = (
  lane: string,
  model: string,
  status: string,
  durationMs: number | null,
  extra: Record<string, unknown> = {},
) =>
  stage('lens-attempt', status, {
    family: lane,
    scope: 'correctness-lifecycle',
    lane,
    model,
    durationMs,
    ...extra,
  });

const running = {
  ...base,
  prNumber: 501,
  prTitle: 'Add retry budget to the lane pool',
  attemptId: 'rvw-501-01',
  status: 'running',
  createdAt: iso(-4),
  startedAt: iso(-4),
  completedAt: null,
  stages: [
    stage('discovery', 'succeeded', { durationMs: 2_100 }),
    stage('context', 'succeeded', { durationMs: 8_400 }),
    lens('codex', 'gpt-5.5-codex', 'running', null),
    lens('kimi', 'kimi-k2', 'queued', null),
  ],
};

const failed = {
  ...base,
  prNumber: 502,
  prTitle: 'Move session store to SQLite',
  attemptId: 'rvw-502-01',
  status: 'failed',
  failure: {
    stage: 'lanes',
    code: 'lane-failed',
    message: 'All lens lanes stopped before they wrote output.',
  },
  headRetry: {
    failureCount: 2,
    nextEligibleAt: iso(35),
    automaticRetriesStopped: false,
  },
  statusSync: {
    state: 'failure',
    description: 'Ptah review failed: no lens lane finished.',
    syncedState: 'pending',
    pending: true,
    retryAt: iso(5),
    error: 'GitHub rejected the token (401 Bad credentials).',
    kind: 'auth',
  },
  createdAt: iso(-30),
  startedAt: iso(-30),
  completedAt: iso(-22),
  stages: [
    stage('discovery', 'succeeded', { durationMs: 1_900 }),
    stage('context', 'succeeded', { durationMs: 7_200 }),
    lens('codex', 'gpt-5.5-codex', 'failed', 41_000, {
      error: 'Usage limit reached for this plan.',
      stop: { cause: 'usage-limit', resetAt: iso(95), limitCheckSkipped: false },
    }),
    lens('kimi', 'kimi-k2', 'failed', 900_000, {
      error: 'Lane did not finish within 15 minutes.',
      stop: { cause: 'timeout', resetAt: null, limitCheckSkipped: false },
      ranModels: ['kimi-k2-turbo'],
    }),
    lens('gemini', 'gemini-3-pro', 'failed', 3_200, {
      error: 'Authentication expired.',
      stop: { cause: 'auth', resetAt: null, limitCheckSkipped: true },
    }),
    stage('verification', 'skipped'),
    stage('publication', 'skipped'),
  ],
};

const partial = {
  ...base,
  prNumber: 503,
  prTitle: 'Redesign settings drawer',
  attemptId: 'rvw-503-01',
  status: 'partial',
  postedCount: 4,
  suppressedCount: 1,
  statusSync: {
    state: 'success',
    description: 'Ptah review finished with 4 findings.',
    syncedState: 'pending',
    pending: true,
    retryAt: iso(3),
    error: 'GitHub rate limit; retry scheduled.',
    kind: 'rate-limit',
  },
  createdAt: iso(-90),
  startedAt: iso(-90),
  completedAt: iso(-80),
  stages: [
    stage('discovery', 'succeeded', { durationMs: 2_000 }),
    stage('context', 'succeeded', { durationMs: 6_500 }),
    lens('codex', 'gpt-5.5-codex', 'succeeded', 182_000),
    lens('kimi', 'kimi-k2', 'succeeded', 240_000, {
      ranModels: ['kimi-k2', 'kimi-k2-turbo'],
    }),
    lens('gemini', 'gemini-3-pro', 'failed', 12_000, {
      error: 'Output did not match the findings schema.',
      stop: { cause: 'output-invalid', resetAt: null, limitCheckSkipped: false },
    }),
    stage('verification', 'succeeded', { durationMs: 54_000 }),
    stage('publication', 'succeeded', { durationMs: 3_100 }),
  ],
};

const runs = [running, failed, partial];

/** Ptah Glass (dark, the default) or Ptah Glass Light, picked in the Glass tab of the theme menu. */
async function setTheme(page: Page, mode: 'dark' | 'light'): Promise<void> {
  const html = page.locator('html');
  const theme = mode === 'dark' ? 'ptah-glass' : 'ptah-glass-light';
  if ((await html.getAttribute('data-theme')) === theme) return;
  await page.getByRole('button', { name: 'Change theme' }).click();
  await page.getByRole('tab', { name: 'Glass', exact: true }).click();
  await page.locator(`button.theme-tile[data-theme="${theme}"]:visible`).first().click();
  await page.keyboard.press('Escape').catch(() => undefined);
  await expect(html).toHaveAttribute('data-theme', theme);
  await expect(html).toHaveAttribute('data-theme-mode', mode);
  await page.waitForTimeout(500);
}

async function shoot(page: Page, name: string): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({
    path: join(OUT, `${name}.jpg`),
    type: 'jpeg',
    quality: 82,
    animations: 'disabled',
  });
}

test.describe('design preview — review run detail', () => {
  test('captures empty, running, failed and partial runs', async ({
    ui,
    mainWindow: page,
  }) => {
    await ui.mockRpc({
      'review:listRepositories': [
        { ...repo, enabled: true, dryRun: false, publicationPaused: false },
      ],
      'review:listRuns': {
        runs,
        nextCursor: null,
        poll: {
          status: 'succeeded',
          error: null,
          lastSuccessAt: iso(-1),
          lastErrorAt: null,
        },
      },
      'review:getRun': `(params) => (${JSON.stringify(runs)}).find((r) => r.attemptId === params.attemptId) ?? null`,
      'review:listFindings': { findings: [] },
      // Live lane state for the "Now at limit" chip (F3): codex is still at its limit.
      'review:listLanes': {
        lanes: ['codex', 'kimi', 'gemini'].map((id) => ({
          id,
          label: id,
          family: id,
          limitState: id === 'codex' ? 'at-limit' : 'confirmed-room',
          catalog: { status: 'read', models: [], truncated: false, verifiable: false },
        })),
        blockedModels: [],
      },
    });
    await ui.prepare();
    const cdp = await page.context().newCDPSession(page);
    const setWidth = async (width: number) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height: HEIGHT,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await expect
        .poll(() => page.evaluate(() => window.innerWidth))
        .toBe(width);
    };
    await setWidth(1440);
    await ui.goto('chat');

    let root: Frame = page.mainFrame();
    const row = (n: number) =>
      root.locator(`button[aria-label^="PR ${n}"]`).first();
    const openReviews = async () => {
      await expect(async () => {
        await ui.pushEvent({
          type: 'switchView',
          payload: { view: 'review-runs' },
        });
        for (const frame of page.frames()) {
          if ((await frame.locator('button[aria-label^="PR 501"]').count()) > 0) {
            root = frame;
            return;
          }
        }
        throw new Error('run row not found');
      }).toPass({ timeout: 30_000 });
    };
    // The theme menu is in the Settings header, not on the Reviews page.
    const switchTheme = async (mode: 'dark' | 'light') => {
      await ui.goto('settings');
      await setTheme(page, mode);
      await openReviews();
    };
    await openReviews();

    const detail = root.locator('ptah-review-run-detail').first();
    const open = async (n: number) => {
      await row(n).click();
      await expect(detail.getByText(`#${n}`).first()).toBeVisible();
      // Run 502 stopped on a usage limit: wait for the live lane read (F3) so the chip is in the shot.
      if (n === 502) await expect(detail.locator('[data-testid="review-cause-now-at-limit"]').first()).toBeVisible();
    };

    for (const mode of ['dark', 'light'] as const) {
      if (mode === 'light') await switchTheme(mode);
      await shoot(page, `${mode}-1440-01-empty`);
      await open(501);
      await shoot(page, `${mode}-1440-02-running`);
      await open(502);
      await shoot(page, `${mode}-1440-03-failed`);
      await page.mouse.move(900, 700);
      await page.mouse.wheel(0, 2000);
      await shoot(page, `${mode}-1440-04-failed-lanes`);
      await open(503);
      await shoot(page, `${mode}-1440-05-partial`);
      await page.mouse.move(900, 700);
      await page.mouse.wheel(0, 2000);
      await shoot(page, `${mode}-1440-06-partial-lanes`);
    }

    await switchTheme('dark');
    for (const width of [960, 1920]) {
      await setWidth(width);
      await open(502);
      await shoot(page, `dark-${width}-03-failed`);
      await open(503);
      await shoot(page, `dark-${width}-05-partial`);
    }
  });
});
