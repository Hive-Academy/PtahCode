/** Capture resolved Connections and its drawer using the isolated real backend. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../support/real-rpc-fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/specs/TASK_2026_2464_8bf0/screens',
);
const SUFFIX = process.env['PTAH_SHOT_SUFFIX'] ?? 'after';

async function openProviders(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Settings sections' })
    .getByRole('button', { name: 'Providers', exact: true })
    .click();
}

type ShotTheme = 'dark' | 'light';

/** Selects Ptah Glass (dark) or Ptah Glass Light (light) through the theme picker. */
async function ensureTheme(page: Page, theme: ShotTheme): Promise<void> {
  if ((await page.locator('html').getAttribute('data-theme-mode')) === theme)
    return;
  await page.getByRole('button', { name: 'Change theme' }).click();
  const tile = page
    .getByRole('button', {
      name: theme === 'dark' ? 'Ptah Glass' : 'Ptah Glass Light',
      exact: true,
    })
    .first();
  // The tile sits on one of the category tabs; open each tab until it shows.
  for (const tab of ['Glass', 'Dark', 'Light']) {
    await page
      .getByRole('tablist', { name: 'Theme categories' })
      .getByRole('tab', { name: tab, exact: true })
      .click();
    if (await tile.isVisible()) break;
  }
  await tile.click();
  await page.keyboard.press('Escape');
  await page.locator(`html[data-theme-mode="${theme}"]`).waitFor();
}

/** Comma-separated list from an environment variable, or the fallback. */
function listEnv(name: string, fallback: string): string[] {
  return (process.env[name] ?? fallback)
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/** Replaces any visible text that holds the OS user name with a neutral mask (no personal labels in shots). */
async function maskPersonalText(page: Page): Promise<void> {
  const name = userInfo().username;
  await page.evaluate((secret) => {
    if (!secret) return;
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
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
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

async function expectCardFaceHit(
  page: Page,
  card: Locator,
  providerId: string,
): Promise<void> {
  const name = card.getByTestId('provider-name');
  await name.scrollIntoViewIfNeeded();
  const box = await name.boundingBox();
  if (!box) {
    throw new Error(
      `Cannot hit-test the "${providerId}" card face without a visible provider name`,
    );
  }

  const triggerElement = await card
    .getByTestId('provider-card-details-trigger')
    .elementHandle();
  try {
    const hitsTrigger = await page.evaluate(
      ({ x, y, expectedTrigger }) =>
        expectedTrigger.contains(document.elementFromPoint(x, y)),
      {
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
        expectedTrigger: triggerElement,
      },
    );
    expect(
      hitsTrigger,
      `The centre of the "${providerId}" provider name must hit its own details trigger through the card face`,
    ).toBe(true);
  } finally {
    await triggerElement.dispose();
  }
}

test('capture Settings provider connection cards and details', async ({
  ui,
  mainWindow: page,
}) => {
  mkdirSync(OUT, { recursive: true });
  const inventory = [];
  const cdp = await page.context().newCDPSession(page);
  const section = page.getByTestId('providers-connections-card');
  const cards = section.getByTestId('provider-connection-card');
  await ui.goto('settings');
  await openProviders(page);

  try {
    for (const mode of listEnv('PTAH_SHOT_THEMES', 'dark,light')) {
      const theme = mode === 'light' ? 'light' : 'dark';
      for (const size of listEnv('PTAH_SHOT_WIDTHS', '1200,800,560')) {
        const width = Number(size);
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width,
          height: 1100,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await ensureTheme(page, theme);
        await expect(section).toHaveAttribute('aria-busy', 'false', {
          timeout: 60_000,
        });
        await expect(cards.first()).toBeVisible({ timeout: 30_000 });

        const shot = async (name: 'cards' | 'drawer') => {
          await maskPersonalText(page);
          await page.mouse.move(1, 1);
          await settle(page);
          await page.screenshot({
            path: join(
              OUT,
              `providers-${name}-${theme}-${width}-${SUFFIX}.jpg`,
            ),
            type: 'jpeg',
            quality: 70,
            animations: 'disabled',
          });
        };

        await section.evaluate((el) => el.scrollIntoView({ block: 'start' }));
        await shot('cards');
        // Read only public labels. Status icons and action icons are not marks.
        const entries = await cards.evaluateAll((nodes) =>
          nodes.map((card) => {
            const label = (selector: string) =>
              card.querySelector<HTMLElement>(selector)?.innerText.trim() ?? '';
            const mark = card.querySelector(
              '[data-testid="card-avatar"], [data-testid="card-mark"], .connection-face > :first-child',
            );
            return {
              id: card
                .closest('[data-connection-id]')
                ?.getAttribute('data-connection-id'),
              title: label('[data-testid="provider-name"]'),
              avatar: label('[data-testid="card-avatar"]') || null,
              hasSvg: !!(mark?.matches('svg') || mark?.querySelector('svg')),
              status: label('[data-testid="status-badge"]'),
            };
          }),
        );

        const groupHeaders = await section
          .getByTestId('provider-vendor-group')
          .getByTestId('provider-vendor-group-header')
          .evaluateAll((headers) =>
            headers.map((header) => {
              const label = header.querySelector<HTMLElement>(
                '[data-testid="provider-vendor-group-name"]',
              );
              const mark = header.querySelector(
                'ptah-provider-mark [data-testid="provider-mark-svg"]',
              );
              return {
                name: label?.innerText.trim() ?? '',
                hasSvg: !!(mark?.matches('svg') || mark?.querySelector('svg')),
              };
            }),
          );

        const singleId = 'copilot-cli';
        const drawerId = 'anthropic';
        const pairedCard = section
          .getByTestId('provider-vendor-group')
          .locator(`[data-connection-id="${drawerId}"]`);
        await expectCardFaceHit(
          page,
          section.locator(`[data-connection-id="${singleId}"]`),
          singleId,
        );
        await expectCardFaceHit(page, pairedCard, drawerId);
        await section.evaluate((el) => el.scrollIntoView({ block: 'start' }));

        // Mirrors openCardDetails in the harness. The harness barrel pulls in
        // import.meta, which this CommonJS Playwright config cannot load.
        await pairedCard
          .getByTestId('provider-card-details-trigger')
          .click({ position: { x: 8, y: 8 } });
        await page.getByTestId('connection-detail-drawer').waitFor();
        const tabs = page.getByTestId('connection-drawer-tabs');
        const credentials = tabs.getByRole('tab', { name: 'Credentials' });
        if (
          (await credentials.isVisible()) &&
          (await credentials.isEnabled())
        ) {
          await credentials.click();
        }
        await shot('drawer');
        inventory.push({
          theme,
          width,
          cards: entries,
          groupHeaders,
          drawerId,
          tab: await tabs.getByRole('tab', { selected: true }).allInnerTexts(),
        });
        await page.getByTestId('connection-drawer-close').click();
        await page
          .getByTestId('connection-detail-drawer')
          .waitFor({ state: 'hidden' });
      }
    }
    writeFileSync(
      join(OUT, `cards-inventory-${SUFFIX}.json`),
      JSON.stringify(inventory, null, 2) + '\n',
    );
  } finally {
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await cdp.detach();
  }
});
