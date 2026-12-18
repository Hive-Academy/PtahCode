/**
 * Codex API lane visual capture (TASK_2026_2479_bef6). Real backend, isolated HOME and CODEX_HOME.
 * Env: PTAH_E2E_ROOT (worktree to test), PTAH_SHOT_DIR (output dir), PTAH_SHOT_SUFFIX (before|after),
 *      PTAH_SHOT_WIDTH (default 1200).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';

const E2E_ROOT = process.env['PTAH_E2E_ROOT'] as string;
const OUT = resolve(process.env['PTAH_SHOT_DIR'] as string);
const SUFFIX = process.env['PTAH_SHOT_SUFFIX'] ?? 'before';
const WIDTH = Number(process.env['PTAH_SHOT_WIDTH'] ?? '1200');
const FAKE_KEY = 'sk-test-not-a-real-key';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const fixtures = require(
  join(E2E_ROOT, 'apps/ptah-electron-e2e/src/support/real-rpc-fixtures'),
) as typeof import('../../../../../apps/ptah-electron-e2e/src/support/real-rpc-fixtures');
const { test, expect } = fixtures;

type ShotTheme = 'dark' | 'light';
const notes: Record<string, unknown>[] = [];

async function ensureTheme(page: Page, theme: ShotTheme): Promise<void> {
  if ((await page.locator('html').getAttribute('data-theme-mode')) === theme) return;
  await page.getByRole('button', { name: 'Change theme' }).click();
  const tile = page
    .getByRole('button', { name: theme === 'dark' ? 'Ptah Glass' : 'Ptah Glass Light', exact: true })
    .first();
  for (const tab of ['Glass', 'Dark', 'Light']) {
    await page.getByRole('tablist', { name: 'Theme categories' }).getByRole('tab', { name: tab, exact: true }).click();
    if (await tile.isVisible()) break;
  }
  await tile.click();
  await page.keyboard.press('Escape');
  await page.locator(`html[data-theme-mode="${theme}"]`).waitFor();
}

async function maskPersonalText(page: Page): Promise<void> {
  const name = userInfo().username;
  await page.evaluate((secret) => {
    if (!secret) return;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? '';
      if (text.toLowerCase().includes(secret.toLowerCase()))
        node.textContent = text.split(new RegExp(secret, 'ig')).join('user');
    }
  }, name);
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  });
}

async function shot(page: Page, name: string, target?: Locator): Promise<string> {
  await maskPersonalText(page);
  await page.mouse.move(1, 1);
  await settle(page);
  const file = `${name}-${SUFFIX}.png`;
  const path = join(OUT, file);
  if (target) await target.screenshot({ path, animations: 'disabled' });
  else await page.screenshot({ path, animations: 'disabled' });
  return file;
}

async function openDrawer(page: Page, section: Locator, id: string): Promise<boolean> {
  const card = section.locator(`[data-connection-id="${id}"]`);
  if ((await card.count()) === 0) {
    notes.push({ step: `open-drawer-${id}`, result: 'card-absent' });
    return false;
  }
  await card.first().scrollIntoViewIfNeeded();
  await card.first().getByTestId('provider-card-details-trigger').click({ position: { x: 8, y: 8 } });
  await page.getByTestId('connection-detail-drawer').waitFor();
  const credentials = page.getByTestId('connection-drawer-tabs').getByRole('tab', { name: 'Credentials' });
  if ((await credentials.isVisible()) && (await credentials.isEnabled())) await credentials.click();
  return true;
}

async function closeDrawer(page: Page): Promise<void> {
  await page.getByTestId('connection-drawer-close').click();
  await page.getByTestId('connection-detail-drawer').waitFor({ state: 'hidden' });
}

test('capture codex-api baseline surfaces', async ({ ui, mainWindow: page }) => {
  mkdirSync(OUT, { recursive: true });
  const files: { file: string; surface: string; theme: ShotTheme }[] = [];
  const cdp = await page.context().newCDPSession(page);
  const section = page.getByTestId('providers-connections-card');
  await ui.goto('settings');
  await page
    .getByRole('navigation', { name: 'Settings sections' })
    .getByRole('button', { name: 'Providers', exact: true })
    .click();
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: 1100, deviceScaleFactor: 1, mobile: false });
  const record = async (surface: string, theme: ShotTheme, name: string, target?: Locator) => {
    const file = await shot(page, name, target);
    files.push({ file, surface, theme });
  };

  try {
    // Phase A: key missing.
    for (const theme of ['dark', 'light'] as ShotTheme[]) {
      await ensureTheme(page, theme);
      await expect(section).toHaveAttribute('aria-busy', 'false', { timeout: 60_000 });
      await expect(section.getByTestId('provider-connection-card').first()).toBeVisible({ timeout: 30_000 });

      await section.evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await record('providers-connections-overview', theme, `providers-overview-${theme}`);

      const apiCard = section.locator('[data-connection-id="codex-api"]');
      if ((await apiCard.count()) > 0) {
        await apiCard.first().scrollIntoViewIfNeeded();
        await record('codex-api-card-key-missing', theme, `codex-api-card-missing-${theme}`, apiCard.first());
      } else notes.push({ step: 'codex-api-card', theme, result: 'absent' });

      if (await openDrawer(page, section, 'codex-api')) {
        await expect(page.getByTestId('codex-api-key-block')).toBeVisible();
        await record('codex-api-drawer-credentials-key-missing', theme, `codex-api-drawer-missing-${theme}`);
        const block = page.getByTestId('codex-api-key-block');
        await record('codex-api-key-block-key-missing', theme, `codex-api-key-block-missing-${theme}`, block);
        await closeDrawer(page);
      }

      if (await openDrawer(page, section, 'openai-codex')) {
        await page.getByTestId('credentials-codex').waitFor({ timeout: 30_000 }).catch(() => undefined);
        const signIn = page.getByTestId('codex-sign-in-block');
        notes.push({ step: 'codex-sign-in-block-testid', theme, count: await signIn.count() });
        await record('codex-subscription-drawer-credentials', theme, `codex-signin-drawer-${theme}`);
        const cred = page.getByTestId('credentials-codex');
        if ((await cred.count()) > 0)
          await record('codex-sign-in-credentials-panel', theme, `codex-signin-panel-${theme}`, cred.first());
        await closeDrawer(page);
      }

      const matrix = page.getByTestId('cli-matrix');
      if ((await matrix.count()) > 0) {
        await matrix.evaluate((el) => el.scrollIntoView({ block: 'start' }));
        await expect(matrix).toHaveAttribute('aria-busy', 'false', { timeout: 60_000 });
        const rowIds = await matrix.locator('tbody > tr[data-testid]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-testid')));
        notes.push({ step: 'cli-matrix-rows', theme, rowIds });
        await record('cli-orchestration-matrix-viewport', theme, `cli-matrix-viewport-${theme}`);
        await record('cli-orchestration-matrix-element', theme, `cli-matrix-element-${theme}`, matrix);
      } else notes.push({ step: 'cli-matrix', theme, result: 'absent' });
    }

    // Phase B: fake key saved (isolated HOME and CODEX_HOME; never a real key).
    await ensureTheme(page, 'dark');
    await section.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    if (await openDrawer(page, section, 'codex-api')) {
      const input = page.getByTestId('codex-api-key-input');
      if ((await input.count()) === 0) {
        const replace = page.getByTestId('codex-api-key-replace');
        if ((await replace.count()) > 0) await replace.click();
      }
      await input.fill(FAKE_KEY);
      await record('codex-api-drawer-key-typed', 'dark', 'codex-api-drawer-typed-dark');
      await page.getByTestId('codex-api-key-save').click();
      const confirm = page.getByTestId('codex-api-key-confirm');
      await confirm.waitFor({ timeout: 3_000 }).then(
        async () => {
          await record('codex-api-confirmation-prompt', 'dark', 'codex-api-confirm-dark');
          await confirm.click();
        },
        () => notes.push({ step: 'save-confirm', result: 'no-confirmation-prompt' }),
      );
      await page.waitForTimeout(4_000);
      notes.push({
        step: 'after-save',
        statusText: await page.getByTestId('codex-api-key-status').innerText().catch(() => null),
      });
      await closeDrawer(page);
    }
    for (const theme of ['dark', 'light'] as ShotTheme[]) {
      await ensureTheme(page, theme);
      await expect(section).toHaveAttribute('aria-busy', 'false', { timeout: 60_000 });
      await section.evaluate((el) => el.scrollIntoView({ block: 'start' }));
      const apiCard = section.locator('[data-connection-id="codex-api"]');
      if ((await apiCard.count()) > 0) {
        await apiCard.first().scrollIntoViewIfNeeded();
        await record('codex-api-card-key-saved', theme, `codex-api-card-saved-${theme}`, apiCard.first());
      }
      if (await openDrawer(page, section, 'codex-api')) {
        await page.getByTestId('codex-api-key-block').waitFor();
        await record('codex-api-drawer-credentials-key-saved', theme, `codex-api-drawer-saved-${theme}`);
        await record('codex-api-key-block-key-saved', theme, `codex-api-key-block-saved-${theme}`, page.getByTestId('codex-api-key-block'));
        // AFTER adaptation: confirmed removal prompt (new flow), cancelled afterwards.
        const del = page.getByTestId('codex-api-key-delete');
        if ((await del.count()) > 0) {
          await del.click();
          await record('codex-api-key-remove-confirm', theme, `codex-api-key-block-remove-confirm-${theme}`, page.getByTestId('codex-api-key-block'));
          await page.getByTestId('codex-api-key-block').getByRole('button', { name: 'Cancel' }).click();
        }
        await closeDrawer(page);
      }
      // AFTER adaptation: CLI matrix with the fake key saved (codex-api row/card expected to change).
      const savedMatrix = page.getByTestId('cli-matrix');
      if ((await savedMatrix.count()) > 0) {
        await savedMatrix.evaluate((el) => el.scrollIntoView({ block: 'start' }));
        await page.waitForTimeout(3_000);
        const rowIds2 = await savedMatrix.locator('tbody > tr[data-testid]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-testid')));
        notes.push({ step: 'cli-matrix-rows-key-saved', theme, rowIds: rowIds2 });
        await record('cli-matrix-key-saved', theme, `cli-matrix-element-saved-${theme}`, savedMatrix);
      }
    }
  } finally {
    writeFileSync(join(OUT, `manifest-${SUFFIX}.json`), JSON.stringify({ width: WIDTH, files, notes }, null, 2) + '\n');
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  }
});
