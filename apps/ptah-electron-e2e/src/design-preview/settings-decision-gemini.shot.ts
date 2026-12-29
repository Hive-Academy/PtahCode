/**
 * Settings > Providers decision-model row with the Gemini Decision endpoint (TASK_2026_2527_e8fa).
 * Build first: build-dev and copy-renderer-dev of ptah-electron. Run from repository root:
 * node scripts/verify.mjs --exec --task gemini-shots -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts settings-decision-gemini.shot
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import type { DecisionModelStatusDto } from '@ptah-extension/shared';
import { setTheme } from '../support/axe';
import { test, expect } from '../support/fixtures';
import {
  agentConfig,
  dynamicMocks,
  staticMocks,
} from './settings-lanes.fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/specs/TASK_2026_2527_e8fa/screens',
);

const ready: DecisionModelStatusDto = {
  selection: { kind: 'gemini-decision', model: 'gemini-decision-2' },
  locality: 'remote',
  reportsConfidence: true,
  state: 'ready',
  detail: null,
  apiKeyStored: true,
};
const noCredential: DecisionModelStatusDto = {
  ...ready,
  reportsConfidence: false,
  state: 'no-credential',
  detail: 'No Gemini API key stored',
  apiKeyStored: false,
};

async function shot(page: Page, name: string): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.screenshot({ path: join(OUT, `${name}.png`), animations: 'disabled' });
}

for (const [label, status] of [
  ['ready', ready],
  ['no-credential', noCredential],
] as const) {
  for (const theme of ['dark', 'light'] as const) {
    test(`captures gemini decision ${label} in ${theme}`, async ({
      ui,
      mainWindow: page,
    }) => {
      await ui.mockRpc({
        ...staticMocks,
        ...dynamicMocks,
        'agent:getConfig': { ...agentConfig, decisionModel: status },
      });
      await ui.prepare();
      await ui.goto('settings');
      await page
        .getByRole('navigation', { name: 'Settings sections' })
        .getByRole('button', { name: 'Providers', exact: true })
        .click();
      await setTheme(page, theme);
      const row = page.getByTestId('consumer-row-decision');
      await row.scrollIntoViewIfNeeded();
      await expect(page.getByTestId('decision-state')).toBeVisible();
      await shot(page, `gemini-decision-${label}-${theme}-row`);

      await page.getByTestId('consumer-edit-decision').click();
      await expect(page.getByTestId('decision-gemini-help')).toBeVisible();
      await expect(page.getByTestId('decision-gemini-setup')).toBeVisible();
      await shot(page, `gemini-decision-${label}-${theme}-editor`);

      // Picker open, to compare the Gemini option with the Ollama Cloud option.
      await page.locator('#decision-model-kind').click();
      await shot(page, `gemini-decision-${label}-${theme}-picker`);
      await page.keyboard.press('Escape');
    });
  }
}
