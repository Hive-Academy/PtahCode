/**
 * Phone chrome states at 320, 360, 390 and 500 px, one test per theme: the
 * tray closed and open, an attach menu open (then Escape), live voice on,
 * Stop while streaming (open card, then folded bar), a long agent name
 * selected, and the 480 px line crossed with a menu open. Each state asserts
 * what is visible and where, and takes a shot:
 * <prefix>-states-<width>-<theme>-<state>.png. A browser cannot switch live
 * voice on without a microphone, so that state sets the toolbar attribute the
 * template sets, and the shot shows what the CSS does with it.
 *
 *   node scripts/verify.mjs --exec --task mobile-states -- node node_modules/@playwright/test/cli.js test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts mobile-chat-states.shot
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import {
  NARROW,
  OUT,
  PREFIX,
  TINY,
  WIDE,
  closeSheet,
  freshSession,
  openDemoSession,
  png,
  setTheme,
  settled,
} from './mobile-chat-layout.fixtures';

for (const theme of ['light', 'dark'] as const) {
  test(`checks the phone chrome states in the ${theme} theme`, async ({
    ui,
    mainWindow: page,
  }) => {
    test.setTimeout(590_000);
    mkdirSync(OUT, { recursive: true });
    const resize = await openDemoSession(ui, page);
    await resize(WIDE);
    await setTheme(page, theme);
    const sizes = [
      TINY,
      { width: 360, height: 780 },
      NARROW,
      { width: 500, height: 900 },
    ] as const;
    const log: Record<string, unknown> = {};
    const trayLog: Record<string, unknown> = {};

    for (const size of sizes) {
      const isPhone = size.width < 480;
      const key = `${size.width}`;
      const tag = `${PREFIX}-states-${key}-${theme}`;
      const tabId = await freshSession(ui, page, resize, true);
      await resize(size);
      await closeSheet(page);
      await settled(page);

      const toggle = page.locator('[data-testid="composer-options-toggle"]');
      const attach = page.locator('[data-testid="chat-attach-btn"]');
      const send = page.locator('[data-testid="chat-send-btn"]');
      const model = page.locator('.ptah-composer-model-group');
      const toolbar = page.locator('.ptah-composer-toolbar[data-phone]');
      const shot = (state: string) =>
        page.screenshot({ ...png, path: join(OUT, `${tag}-${state}.png`) });
      /** Vertical centre of the first visible match. */
      const centre = async (locator: Locator): Promise<number> => {
        const box = await locator.first().boundingBox();
        if (!box) throw new Error('No box for a locator that should show');
        return box.y + box.height / 2;
      };
      const sameRow = async (a: Locator, b: Locator, what: string) =>
        expect(
          Math.abs((await centre(a)) - (await centre(b))),
          `${key}/${theme}: ${what} share a row`,
        ).toBeLessThanOrEqual(6);

      // Closed tray.
      await expect(send).toBeVisible();
      if (isPhone) {
        await expect(toggle).toBeVisible();
        await expect(attach).toBeHidden();
        await expect(model).toBeHidden();
        await sameRow(toggle, send, 'options button and Send');
        // Voice off: the mic stays out of the closed tray.
        await expect(
          page.locator('[data-testid="chat-live-voice-toggle"]:visible'),
          `${key}/${theme}: no mic with the tray closed and voice off`,
        ).toHaveCount(0);
      } else {
        await expect(toggle).toHaveCount(0);
        await expect(attach).toBeVisible();
      }
      // Top bar on a phone: 41 px with its border, every button 40 px.
      const topBar = page.locator('[data-testid="compact-top-bar"]');
      const barBox = await topBar.boundingBox();
      const barButtons: Record<string, { w: number; h: number }> = {};
      if (isPhone) {
        expect(
          barBox?.height ?? 0,
          `${key}/${theme}: top bar height`,
        ).toBeLessThanOrEqual(41.5);
        for (const [name, selector] of Object.entries({
          nav: '[data-testid="compact-nav-menu-button"]',
          bell: '[data-testid="notification-center-bell"]',
          more: '[data-testid="compact-more-menu-button"]',
        })) {
          const box = await topBar.locator(selector).first().boundingBox();
          if (!box) throw new Error(`No box for the ${name} button`);
          barButtons[name] = {
            w: Math.round(box.width),
            h: Math.round(box.height),
          };
          expect(
            box.width,
            `${key}/${theme}: ${name} button width`,
          ).toBeLessThanOrEqual(40.5);
          expect(
            box.height,
            `${key}/${theme}: ${name} button height`,
          ).toBeLessThanOrEqual(40.5);
        }
        // The details button keeps its 36 px look, with a 40 px hit area that
        // reaches up and to the right, and not left over the lane tabs.
        const details = page.locator('[data-details-trigger]:visible').first();
        const detailsBox = await details.boundingBox();
        if (!detailsBox) throw new Error('No box for the details button');
        const hitAt = (x: number, y: number) =>
          page.evaluate(
            ([px, py]) =>
              !!document
                .elementFromPoint(px, py)
                ?.closest('[data-details-trigger]'),
            [x, y],
          );
        const midY = detailsBox.y + detailsBox.height / 2;
        const right = detailsBox.x + detailsBox.width;
        expect(
          await hitAt(right + 3, midY),
          `${key}/${theme}: details hit area right of the button`,
        ).toBe(true);
        expect(
          await hitAt(detailsBox.x + detailsBox.width / 2, detailsBox.y - 3),
          `${key}/${theme}: details hit area above the button`,
        ).toBe(true);
        expect(
          await hitAt(detailsBox.x - 3, midY),
          `${key}/${theme}: details hit area does not cover the lane tabs`,
        ).toBe(false);
      }
      await shot('closed');

      // Open tray.
      if (isPhone) {
        await toggle.click();
        await settled(page);
        await expect(attach).toBeVisible();
        await expect(model).toBeVisible();
        await expect(
          page.locator('.ptah-composer-extras ptah-mcp-status-chip button'),
        ).toBeVisible();
        await expect(send).toBeVisible();
        // Every control the open tray must hold is visible and inside the
        // card. The live voice toggle is also a 44 px touch target.
        const card = await page
          .locator('[data-testid="chat-composer-form"]:visible')
          .first()
          .boundingBox();
        if (!card) throw new Error('No box for the composer card');
        const trayControls: Record<string, Locator> = {
          attach,
          permission: page.locator(
            '.ptah-composer-toolbar ptah-autopilot-popover button',
          ),
          delegate: page.locator(
            '[data-testid="composer-delegate-first-switch"]',
          ),
          mcp: page.locator(
            '.ptah-composer-extras ptah-mcp-status-chip button',
          ),
          peer: page.locator(
            '.ptah-composer-extras ptah-peer-session-send button',
          ),
          auth: page.locator(
            '.ptah-composer-extras [data-testid="composer-auth-label"]',
          ),
          voice: page.locator(
            '.ptah-composer-extras [data-testid="chat-live-voice-toggle"]',
          ),
          model: page.locator(
            '.ptah-composer-model-group ptah-model-selector button',
          ),
          effort: page.locator(
            '.ptah-composer-model-group ptah-effort-selector button',
          ),
        };
        for (const [name, control] of Object.entries(trayControls)) {
          const target = control.first();
          await expect(
            target,
            `${key}/${theme}: ${name} in the open tray`,
          ).toBeVisible();
          const box = await target.boundingBox();
          if (!box) throw new Error(`No box for the ${name} control`);
          expect(
            box.x,
            `${key}/${theme}: ${name} left edge in the card`,
          ).toBeGreaterThanOrEqual(card.x - 1);
          expect(
            box.x + box.width,
            `${key}/${theme}: ${name} right edge in the card`,
          ).toBeLessThanOrEqual(card.x + card.width + 1);
          expect(
            box.y,
            `${key}/${theme}: ${name} top edge in the card`,
          ).toBeGreaterThanOrEqual(card.y - 1);
          expect(
            box.y + box.height,
            `${key}/${theme}: ${name} bottom edge in the card`,
          ).toBeLessThanOrEqual(card.y + card.height + 1);
          if (name === 'voice') {
            expect(
              box.width,
              `${key}/${theme}: voice toggle width`,
            ).toBeGreaterThanOrEqual(44);
            expect(
              box.height,
              `${key}/${theme}: voice toggle height`,
            ).toBeGreaterThanOrEqual(44);
          }
        }
        const authBox = await trayControls['auth'].first().boundingBox();
        const voiceBox = await trayControls['voice'].first().boundingBox();
        trayLog[key] = {
          voiceOwnRow:
            !!authBox &&
            !!voiceBox &&
            voiceBox.y >= authBox.y + authBox.height - 2,
        };
        await shot('tray');
      }

      // Attach menu open, then Escape: focus ends on the visible trigger.
      await attach.click();
      const menuItem = page.getByRole('menuitem', { name: /Attach files/ });
      await expect(menuItem).toBeVisible();
      await shot('menu');
      await page.keyboard.press('Escape');
      await expect(menuItem).toBeHidden();
      await expect(attach).toBeVisible();
      await expect(attach).toBeFocused();
      if (isPhone) {
        await toggle.click();
        await settled(page);
        await expect(attach).toBeHidden();
      }

      // Live voice on: the off switch is on the first row, tray closed.
      const voice = page.locator('[data-testid="chat-live-voice-toggle"]');
      if (isPhone && (await voice.count()) > 0) {
        await toolbar.evaluate((el) => el.setAttribute('data-voice-on', ''));
        await expect(voice).toBeVisible();
        await sameRow(voice, send, 'live voice switch and Send');
        await shot('voice');
        await toolbar.evaluate((el) => el.removeAttribute('data-voice-on'));
        await expect(voice).toBeHidden();
      }

      // Stop while streaming, in the open card and in the folded bar.
      await page
        .locator('ptah-canvas-rail-board')
        .first()
        .evaluate((host, id: string) => {
          const { ng } = window as unknown as {
            ng?: {
              getComponent(element: Element): {
                tabs: { setStatus(tabId: string, status: string): void };
              };
            };
          };
          if (!ng) throw new Error('Use copy-renderer-dev for Angular access');
          ng.getComponent(host).tabs.setStatus(id, 'streaming');
        }, tabId);
      // Focus still rests in the composer, so the card stays open: Stop is on
      // the first row, next to the options button and Send.
      const cardStop = page.locator(
        '.ptah-composer-toolbar [data-testid="chat-stop-btn"]',
      );
      await expect(cardStop).toBeVisible();
      await expect(send).toBeVisible();
      if (isPhone) {
        await sameRow(toggle, cardStop, 'options button and Stop');
        await sameRow(cardStop, send, 'Stop and Send');
      }
      await shot('stop-card');
      // Focus leaves the composer and the card folds into the one-row bar.
      await page.evaluate(() =>
        (document.activeElement as HTMLElement | null)?.blur(),
      );
      const bar = page
        .locator('[data-testid="composer-compact-bar"]:visible')
        .first();
      await expect(bar).toBeVisible();
      const stop = bar.locator('[data-testid="chat-stop-btn"]');
      await expect(stop).toBeVisible();
      const stopBox = await stop.boundingBox();
      expect(
        (stopBox?.x ?? 0) + (stopBox?.width ?? 0),
        `${key}/${theme}: Stop inside the viewport`,
      ).toBeLessThanOrEqual(size.width);
      await shot('stop');

      // A long agent name selected: "+N" stays on the dock row.
      const dock = page.locator('ptah-canvas-lane-tabs:visible').first();
      const more = dock.locator('ptah-agent-dock-menu button[aria-haspopup]');
      let dockRow: unknown = 'not folded';
      // The seeded agents overflow on a phone, so "+N" must exist there.
      if (isPhone) {
        await expect(
          more.first(),
          `${key}/${theme}: dock "+N" on a phone`,
        ).toBeVisible();
      }
      if ((await more.count()) > 0) {
        const longTab = dock.getByRole('tab', { name: /migration-plan/ });
        if ((await longTab.count()) > 0) {
          // Wide enough that the dock shows it without the menu.
          await longTab.first().click();
        } else {
          await more.first().click();
          await page
            .getByRole('menuitemradio', { name: /migration-plan/ })
            .click();
        }
        await settled(page);
        const picked = dock.locator('[role="tab"][aria-selected="true"]');
        await expect(picked).toContainText(/software-architect/);
        await expect(more.first()).toBeVisible();
        const height = (await dock.boundingBox())?.height ?? 0;
        // Above 480 px the dock keeps its own wrapping; only a phone is held to one row.
        if (isPhone) {
          await sameRow(picked, more, 'selected agent and "+N"');
          expect(height, `${key}/${theme}: dock height`).toBeLessThan(60);
        }
        dockRow = { height: Math.round(height) };
      }
      await shot('longagent');

      log[key] = {
        bar: { height: barBox?.height, buttons: barButtons },
        stop: stopBox && {
          x: Math.round(stopBox.x),
          width: Math.round(stopBox.width),
        },
        dockRow,
        pageOverflowX: await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        ),
      };

      // Crossing the 480 px line with a menu open (once, from the 390 px run).
      if (size.width === NARROW.width) {
        await freshSession(ui, page, resize);
        await resize({ width: 500, height: 900 });
        await closeSheet(page);
        await attach.click();
        await expect(menuItem).toBeVisible();
        await resize(NARROW);
        await expect(
          page.locator('.ptah-composer-toolbar[data-options-open]'),
        ).toHaveCount(1);
        await expect(attach).toBeVisible();
        await expect(menuItem).toBeVisible();
        await shot('cross-menu');
        await page.keyboard.press('Escape');
        await expect(attach).toBeFocused();
        await toggle.focus();
        await resize({ width: 500, height: 900 });
        await expect(page.locator('.ptah-composer textarea')).toBeFocused();
        await shot('cross-wide');
      }
    }
    console.log(
      `mobile-chat-layout ${PREFIX} states-${theme} ${JSON.stringify(log)} tray ${JSON.stringify(trayLog)}`,
    );
  });
}
