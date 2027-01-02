/** Search index progress in Settings > Providers > Background models. Both themes. */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { setTheme } from '../support/axe';
import { test, expect } from '../support/fixtures';
import {
  dynamicMocks,
  staticMocks,
  WORKSPACE,
} from './settings-advanced.fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/tmp/embedding-shots',
);
const PHASE = process.env['PTAH_SHOT_PHASE'] ?? 'after';
const jpeg = {
  type: 'jpeg',
  quality: 72,
  scale: 'css',
  animations: 'disabled',
} as const;

async function settled(page: Page): Promise<void> {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

async function blur(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
  });
}

/** Element shot with a margin, so a floated label above the box border is not cut. */
async function shootPadded(
  page: Page,
  target: Locator,
  name: string,
  pad = 12,
  include?: Locator,
): Promise<void> {
  await settled(page);
  const box = await target.boundingBox();
  if (!box) throw new Error(`Missing bounds for ${name}`);
  const extra = await include?.boundingBox();
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  const x = Math.max(0, Math.min(box.x, extra?.x ?? box.x) - pad);
  const y = Math.max(0, Math.min(box.y, extra?.y ?? box.y) - pad);
  const right = Math.min(
    viewport.width,
    Math.max(box.x + box.width, extra ? extra.x + extra.width : 0) + pad,
  );
  const bottom = Math.min(
    viewport.height,
    Math.max(box.y + box.height, extra ? extra.y + extra.height : 0) + pad,
  );
  await page.screenshot({
    ...jpeg,
    path: join(OUT, `${name}-${PHASE}.jpg`),
    clip: { x, y, width: right - x, height: bottom - y },
  });
}

/** Frame the bottom of the embedding row where progress appears. */
async function shootRow(page: Page, row: Locator, name: string): Promise<void> {
  await row.evaluate((element) => element.scrollIntoView({ block: 'end' }));
  await settled(page);
  const box = await row.boundingBox();
  if (!box) throw new Error(`Missing bounds for ${name}`);
  const bottom = Math.min(
    box.y + box.height,
    await page.evaluate(() => window.innerHeight),
  );
  const top = Math.max(0, box.y, bottom - 420);
  await page.screenshot({
    ...jpeg,
    path: join(OUT, `${name}.jpg`),
    clip: {
      x: box.x,
      y: top,
      width: box.width,
      height: bottom - top,
    },
  });
}

const job = {
  jobId: 'shot-job',
  generation: 1,
  sequence: 4,
  memory: { done: 1840, total: 2600 },
  code: { done: 21400, total: 62500 },
};
const states = {
  embedding: { ...job, stage: 'embedding' },
  retiring: { ...job, stage: 'retiring' },
  failed: { ...job, stage: 'failed', reasonCode: 'offline' },
};

for (const [state, reembed] of Object.entries(states)) {
  for (const theme of ['dark', 'light'] as const) {
    test(`captures the ${state} index progress panel, ${theme}`, async ({
      ui,
      mainWindow: page,
    }) => {
      test.setTimeout(120_000);
      mkdirSync(OUT, { recursive: true });
      await ui.mockRpc({
        ...staticMocks,
        ...dynamicMocks,
        'embedder:settings': {
          workspaceRevision: 'shot-workspace-rev',
          config: { providerId: 'local' },
          revision: 1,
          consentRequired: false,
          optedIn: false,
          hasKey: false,
          effectiveProvider: 'local',
        },
        'embedder:status': {
          status: { ready: true, downloading: false, reembed },
        },
      });
      await ui.prepare({
        initialView: 'settings',
        workspaceRoot: WORKSPACE,
        workspaceName: 'demo-workspace',
      });
      await ui.goto('settings');
      await page
        .getByRole('navigation', { name: 'Settings sections' })
        .getByRole('button', { name: 'Providers', exact: true })
        .click();
      const provider = page
        .locator('section[aria-label="Background models"]')
        .getByTestId('background-embedding-model');
      const host = provider.locator(
        'ptah-embedding-provider ptah-memory-index-progress',
      );
      const panel = host.locator('section');
      await setTheme(page, theme);
      await panel.scrollIntoViewIfNeeded();
      await expect(panel).toContainText('Unique code blocks');
      await blur(page);
      await shootPadded(page, panel, `index-progress-${state}-${theme}`);
      // Capture the embedding model with and without progress.
      await shootRow(page, provider, `embedding-model-${state}-${theme}-after`);
      await host.evaluate((element) => {
        (element as HTMLElement).style.display = 'none';
      });
      await shootRow(
        page,
        provider,
        `embedding-model-${state}-${theme}-before`,
      );
      await host.evaluate((element) => {
        (element as HTMLElement).style.display = '';
      });
    });
  }
}
