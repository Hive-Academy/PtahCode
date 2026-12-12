/**
 * Command Center atmospheric nodes, opt-in Electron design preview.
 * Tab status fresh → starting, awaiting-background → awaiting input,
 * loaded → idle, draft → queued. CLI running/completed/failed keep their
 * names, stopped → cancelled, starting → unknown (workStateForStatus fallback).
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  freezeMotion,
  sizeForCapture,
} from '../docs-screenshots/_harness/shooter';
import { setTheme } from '../support/axe';
import { expect, test } from '../support/fixtures';
import {
  children,
  seedNodes,
  workspace,
} from './command-center-nodes.fixtures';

// CC_SHOT_PHASE=before runs the same scene against the base commit.
// The base has no #chip suffix, so that one assertion is skipped there.
const phase = process.env['CC_SHOT_PHASE'] ?? 'after';
const output =
  process.env['CC_SHOT_OUT'] ??
  resolve(
    __dirname,
    '../../../../.ptah/specs/TASK_2026_2456_0f92/electron-screenshots',
  );

test('Command Center atmospheric nodes', async ({
  electronApp,
  ui,
  mainWindow: page,
}) => {
  mkdirSync(output, { recursive: true });
  await ui.mockRpc({
    'workspace:getInfo': {
      folders: [workspace],
      root: workspace,
      activeFolder: workspace,
      name: 'demo-workspace',
    },
    'session:list': { sessions: [], hasMore: false },
  });
  await ui.prepare();
  await sizeForCapture(electronApp, page);
  await ui.goto('canvas');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await setTheme(page, 'dark');
  await ui.pushEvent({
    type: 'switchView',
    payload: { view: 'command-center' },
  });
  const center = page.locator('ptah-command-center-page');
  await center
    .locator('ptah-command-center-start')
    .getByRole('button', { name: /New session/i })
    .click();
  await page.mouse.move(1, 1);
  await expect(center.locator('ptah-command-scene canvas')).toBeVisible();
  await seedNodes(center, ui);

  const overlay = center.locator('ptah-command-overlay');
  await expect(overlay.locator('[data-kind="root"]')).toHaveCount(1);
  await expect(overlay.locator('[data-node-id]')).toHaveCount(10);
  for (const child of children) {
    await expect(
      overlay.locator(`[data-node-id="${child.nodeId}"]`),
    ).toHaveAttribute('aria-label', new RegExp(', ' + child.state + '$'));
  }
  if (phase === 'after') {
    await expect(
      overlay.locator('.plate-chip').filter({ hasText: '#1234' }),
    ).toBeVisible();
  }

  async function capture(name: string): Promise<void> {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      );
    });
    await page.screenshot({
      path: join(output, phase + '-' + name + '.png'),
      scale: 'css',
    });
  }

  await capture('dark-motion');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await freezeMotion(page);
  await capture('dark');
  const card = overlay.getByRole('tooltip');
  await overlay.getByRole('button', { name: /Approve rollout/ }).hover();
  await expect(card).toBeVisible();
  await expect(card).toContainText('Approve rollout');
  await capture('dark-hover');
  await page.mouse.move(1, 1);
  await expect(card).toBeHidden();
  await setTheme(page, 'light');
  await capture('light');
});
