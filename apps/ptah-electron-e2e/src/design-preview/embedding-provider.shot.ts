/** Workspace embedding consent and the write-only key field in Settings. */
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

async function capture(
  page: Page,
  panel: Locator,
  name: string,
): Promise<void> {
  await panel.scrollIntoViewIfNeeded();
  await settled(page);
  await panel.screenshot({ ...jpeg, path: join(OUT, `${name}-${PHASE}.jpg`) });
}

for (const theme of ['dark', 'light'] as const) {
  test(`captures embedding consent and key editor, ${theme}`, async ({
    ui,
    mainWindow: page,
  }) => {
    test.setTimeout(120_000);
    mkdirSync(OUT, { recursive: true });
    const endpoint =
      'https://embeddings.example.org/team/engineering/search/v1/embeddings';
    await ui.mockRpc({
      ...staticMocks,
      ...dynamicMocks,
      'embedder:status': { status: { ready: true, downloading: false } },
      'embedder:settings': {
        workspaceRevision: 'demo',
        revision: 1,
        config: {
          providerId: 'openai-compat',
          endpoint,
          model: 'text-embedding-3-small',
          dimension: 1536,
        },
        effectiveProvider: 'local',
        consentRequired: true,
        optedIn: false,
        hasKey: true,
        reasonCode: 'consent-required',
      },
    });
    await ui.prepare({
      initialView: 'settings',
      workspaceRoot: WORKSPACE,
      workspaceName: 'demo-workspace',
    });
    await ui.goto('settings');
    await setTheme(page, theme);
    const navigation = page.getByRole('navigation', {
      name: 'Settings sections',
    });
    await navigation
      .getByRole('button', { name: 'Advanced', exact: true })
      .click();
    const row = page.getByTestId('fine-tuning-row-memory-upkeep');
    await row.locator('button[aria-expanded]').first().click();
    const provider = page.locator(
      'ptah-embedding-provider section[aria-label="Embedding provider"]',
    );
    const warning = provider.locator('#embedding-warning');
    await expect(warning).toContainText(WORKSPACE);
    await expect(warning).toContainText(endpoint);
    await expect(provider.getByRole('checkbox')).not.toBeChecked();
    await capture(page, provider, `embedding-provider-${theme}`);
    await navigation
      .getByRole('button', { name: 'Providers', exact: true })
      .click();
    const editor = page.locator('ptah-embedding-key section');
    await expect(editor).toContainText(endpoint);
    await expect(editor.getByLabel('New API key')).toHaveValue('');
    await capture(page, editor, `embedding-key-${theme}`);
  });
}
