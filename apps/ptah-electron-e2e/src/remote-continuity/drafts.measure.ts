import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  launchIsolated,
  pairRemoteClient,
  rpc,
  seedWorkspace,
  type IsolatedElectronContext,
  type PairedRemoteClient,
  type SeededRemoteWorkspace,
} from '../support/remote-client';
import { setTheme } from '../support/axe';

/*
 * Unsent text in a paired remote browser client survives a reload and a
 * closed browser tab (TASK_2026_2715_1d49). Run only via
 * `bash apps/ptah-electron-e2e/scripts/run-remote-continuity.sh drafts.measure.ts`.
 * All data is invented; the host is loopback-only in a temporary profile and
 * no model is called (nothing is sent).
 */

const SHOTS_DIR = path.resolve(
  __dirname,
  '../../../../.ptah/tmp/shots/remote-drafts',
);
const DRAFTS_KEY_PREFIX = 'ptah.remote.drafts.v1.';
const PAIRING_ID_KEY = 'ptah.remote.pairingId.v1';
const TEXT = 'Invented unsent note: ask about the release checklist.';
const COMPOSER = '[data-testid="chat-composer"] textarea';

let seed: SeededRemoteWorkspace | undefined;
let host: IsolatedElectronContext | undefined;
let client: PairedRemoteClient | undefined;

test.afterAll(async () => {
  await client?.browser.close().catch(() => undefined);
  await host?.app.close().catch(() => undefined);
  seed?.cleanup();
});

/** The stored draft entries (one key per chat) as one string, or null when there are none. */
async function storedDrafts(page: Page): Promise<string | null> {
  return page.evaluate((prefix) => {
    const values: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key?.startsWith(prefix))
        values.push(window.localStorage.getItem(key) ?? '');
    }
    return values.length > 0 ? values.join('\n') : null;
  }, DRAFTS_KEY_PREFIX);
}

/** Leaves the first-run setup, then waits for a chat composer (`startChat` opens a new session first). */
async function reachComposer(page: Page, startChat = false): Promise<void> {
  const composer = page.locator(COMPOSER).first();
  const button = (name: string | RegExp): Locator =>
    page.getByRole('button', { name }).first();
  const skip = button('Skip');
  const create = button('Create');
  const newSession = button(/New session/);
  const visible = (target: Locator): Promise<boolean> =>
    target.isVisible().catch(() => false);
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (await visible(composer)) return;
    if (await visible(skip)) await skip.dispatchEvent('click');
    else if (startChat && (await visible(create)))
      await create.dispatchEvent('click');
    else if (startChat && (await visible(newSession)))
      await newSession.dispatchEvent('click');
    else await page.waitForTimeout(500);
  }
  await page.screenshot({ path: path.join(SHOTS_DIR, 'no-composer.png') });
  throw new Error('no chat composer became visible');
}

/** Both themes of the same screen, for the pull request: `<name>-dark.png` and `<name>-light.png`. */
async function shootBothThemes(page: Page, name: string): Promise<void> {
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await page.screenshot({
      path: path.join(SHOTS_DIR, `${name}-${theme}.png`),
    });
  }
  await setTheme(page, 'dark');
}

async function composerValue(page: Page): Promise<string> {
  await reachComposer(page);
  return page.locator(COMPOSER).first().inputValue();
}

test('unsent remote text survives reload and a closed tab, and leaves with sign-out', async () => {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  seed = seedWorkspace();
  host = await launchIsolated(seed);
  client = await pairRemoteClient(host.win);
  const { context, page } = client;

  // Type, then wait past the debounce.
  await reachComposer(page, true);
  const composer = page.locator(COMPOSER).first();
  await composer.fill(TEXT);
  await expect
    .poll(() => storedDrafts(page), { timeout: 5_000 })
    .toContain('ask about the release checklist');

  // Reload: the text is back, nothing was sent.
  await page.reload();
  await page.waitForSelector('ptah-electron-shell', { timeout: 90_000 });
  expect(await composerValue(page)).toBe(TEXT);
  await shootBothThemes(page, 'after-reload');

  // Closed browser tab, new tab in the same browser profile.
  const origin = new URL(page.url()).origin;
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto(`${origin}/`);
  await reopened.waitForSelector('ptah-electron-shell', { timeout: 90_000 });
  expect(await composerValue(reopened)).toBe(TEXT);
  await shootBothThemes(reopened, 'after-closed-tab');

  // The desktop app wrote nothing.
  expect(await storedDrafts(host.win)).toBeNull();

  // Clearing the text removes the stored draft, and a reload shows an empty composer.
  await reopened.locator(COMPOSER).first().fill('');
  await expect
    .poll(async () => (await storedDrafts(reopened)) ?? '', { timeout: 5_000 })
    .not.toContain('release checklist');
  await reopened.reload();
  await reopened.waitForSelector('ptah-electron-shell', { timeout: 90_000 });
  expect(await composerValue(reopened)).toBe('');

  // A text above the limit is not kept, and the composer says so.
  const notice = reopened.locator('[data-testid="chat-draft-not-kept"]');
  await reopened
    .locator(COMPOSER)
    .first()
    .fill('Invented long text. '.repeat(11_000));
  await expect(notice).toBeVisible({ timeout: 5_000 });
  await expect(notice).toContainText('will not be kept after a reload');
  expect(await storedDrafts(reopened)).toBeNull();
  // The isolated host shows an unrelated toast that stays over the notice.
  // Hide it for the pictures only (the page state is not touched).
  await reopened.evaluate(() => {
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.includes('Embedding model')) continue;
      let el: HTMLElement | null = node.parentElement;
      while (el && getComputedStyle(el).position !== 'fixed')
        el = el.parentElement;
      (el ?? node.parentElement)?.style.setProperty('display', 'none');
    }
  });
  // The phone composer at two widths, in both themes.
  for (const width of [320, 390]) {
    await reopened.setViewportSize({ width, height: 844 });
    await expect(notice).toBeVisible();
    const box = await notice.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= width).toBe(true);
    await shootBothThemes(reopened, `not-kept-notice-${width}`);
  }
  await reopened.setViewportSize({ width: 390, height: 844 });
  await reopened.locator(COMPOSER).first().fill('');
  await expect(notice).toBeHidden({ timeout: 5_000 });

  // Sign-out removes the stored text and the pairing id.
  const pairingId = (): Promise<string | null> =>
    reopened.evaluate(
      (key) => window.localStorage.getItem(key),
      PAIRING_ID_KEY,
    );
  expect(await pairingId()).toMatch(/^[0-9a-f]{32}$/);
  await reopened.locator(COMPOSER).first().fill(TEXT);
  await expect
    .poll(() => storedDrafts(reopened), { timeout: 5_000 })
    .toContain('release checklist');
  const out = await rpc(host.win, 'remoteAccess:signOutAllDevices');
  expect(out.success).toBe(true);
  await expect
    // The page leaves for the pairing page, so reads fail while it navigates.
    .poll(() => storedDrafts(reopened).catch(() => 'navigating'), {
      timeout: 30_000,
    })
    .toBeNull();
  await expect
    .poll(() => pairingId().catch(() => 'navigating'), { timeout: 30_000 })
    .toBeNull();
});
