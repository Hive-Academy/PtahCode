/**
 * Phone top bar details at 320, 360 and 390 px, one test per theme:
 *  - the bell's number badge (1 and 12 notices) is fully inside the bar and
 *    the viewport, and its top row is painted by the badge, not clipped.
 *    Also checked where the compact bar is taller (480, 600 px, and an
 *    844x390 phone in landscape);
 *  - with live voice on (a chat in a hidden tab owns the microphone) the voice
 *    pill is 40 px high and the bar stays 41 px;
 *  - with a second pane requested, a phone still shows the one floating
 *    details button, because a split pane is not drawn on a compact layout.
 * Notices and the voice presence are set through the Angular debug hook.
 * Shots: <prefix>-chrome-<width>-<theme>-<state>.png.
 *
 *   node scripts/verify.mjs --exec --task phone-chrome -- node node_modules/@playwright/test/cli.js test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts mobile-phone-chrome.shot
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from '../support/fixtures';
import {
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

const SIZES = [
  TINY,
  { width: 360, height: 780 },
  { width: 390, height: 844 },
] as const;

/** Widths that still use the compact bar, whose bell button is 44 px high. */
const COMPACT_BAR_SIZES = [
  { width: 480, height: 800 },
  { width: 600, height: 800 },
  { width: 844, height: 390 },
] as const;

/** PTAH_SHOT_SOFT=1 lists every failed measure, for a before run. */
const check = (
  process.env['PTAH_SHOT_SOFT'] ? expect.soft : expect
) as typeof expect;

type DebugHook = {
  ng?: { getComponent(element: Element): unknown };
};

for (const theme of ['light', 'dark'] as const) {
  test(`keeps the phone top bar details in bounds in the ${theme} theme`, async ({
    ui,
    mainWindow: page,
  }) => {
    test.setTimeout(400_000);
    mkdirSync(OUT, { recursive: true });
    const resize = await openDemoSession(ui, page);
    await resize(WIDE);
    await setTheme(page, theme);
    const firstTab = await freshSession(ui, page, resize);
    const secondTab = await freshSession(ui, page, resize);
    const log: Record<string, unknown> = {};

    /** Adds request notices until the bell counts `to` of them. */
    const seed = (from: number, to: number) =>
      page.evaluate(
        ([start, end]) => {
          const { ng } = window as unknown as DebugHook;
          if (!ng) throw new Error('Use copy-renderer-dev for Angular access');
          const host = Array.from(
            document.querySelectorAll('ptah-notification-center'),
          ).find((el) => (el as HTMLElement).offsetParent !== null);
          if (!host) throw new Error('No visible notification center');
          const store = (
            ng.getComponent(host) as {
              store: { notifications: { upsert(item: unknown): void } };
            }
          ).store;
          for (let index = start; index < end; index++) {
            store.notifications.upsert({
              key: `badge-${index}`,
              generation: 1,
              kind: 'lane-permission',
              source: 'lane',
              workspacePath: '/workspace/a',
              workspaceName: 'a',
              severity: 'warning',
              title: `Notice ${index}`,
              actions: [],
              actionable: false,
              soundEligible: false,
            });
          }
        },
        [from, to],
      );

    const bar = page.locator('[data-testid="compact-top-bar"]');
    const shotTop = (width: number, state: string) =>
      page.screenshot({
        ...png,
        path: join(OUT, `${PREFIX}-chrome-${width}-${theme}-${state}.png`),
        clip: { x: 0, y: 0, width, height: 120 },
      });

    // Bell badge, with 1 and then 12 notices.
    let seeded = 0;
    for (const count of [1, 12]) {
      await seed(seeded, count);
      seeded = count;
      for (const size of [...SIZES, ...COMPACT_BAR_SIZES]) {
        await resize(size);
        await closeSheet(page);
        await settled(page);
        const badge = page.locator('[data-testid="notification-count-badge"]');
        await check(badge).toBeVisible();
        const barBox = await bar.boundingBox();
        const badgeBox = await badge.boundingBox();
        if (!barBox || !badgeBox) throw new Error('No box for bar or badge');
        const topHit = await page.evaluate(
          ([x, y]) => {
            const hit = document.elementFromPoint(x, y);
            return hit?.closest('[data-testid="notification-count-badge"]')
              ? 'badge'
              : (hit?.tagName ?? 'none');
          },
          [badgeBox.x + badgeBox.width / 2, badgeBox.y + 1],
        );
        const tag = `${size.width}px/${count} notices`;
        log[tag] = {
          barTop: barBox.y,
          badgeTop: badgeBox.y,
          badgeRight: badgeBox.x + badgeBox.width,
          topHit,
        };
        check(
          badgeBox.y,
          `${tag}: badge top inside the bar`,
        ).toBeGreaterThanOrEqual(barBox.y);
        check(
          badgeBox.y + badgeBox.height,
          `${tag}: badge bottom inside the bar`,
        ).toBeLessThanOrEqual(barBox.y + barBox.height);
        check(
          badgeBox.x + badgeBox.width,
          `${tag}: badge right edge inside the viewport`,
        ).toBeLessThanOrEqual(size.width);
        check(topHit, `${tag}: top row of the badge is painted`).toBe('badge');
        await shotTop(size.width, `bell-${count}`);
      }
    }

    // Live voice on: the pill is 40 px and the bar stays 41 px.
    await page.evaluate(() => {
      const { ng } = window as unknown as DebugHook;
      if (!ng) throw new Error('Use copy-renderer-dev for Angular access');
      const host = Array.from(
        document.querySelectorAll('ptah-command-center-voice-indicator'),
      ).find((el) => (el as HTMLElement).offsetParent !== null);
      if (!host) throw new Error('No visible voice indicator');
      const owner = (
        ng.getComponent(host) as {
          voiceOwner: { _presence: { set(value: unknown): void } };
        }
      ).voiceOwner;
      owner._presence.set({
        ownerTabId: 'hidden-chat',
        surface: 'chat',
        state: 'listening',
        micOpen: true,
        muted: false,
      });
    });
    for (const size of SIZES) {
      await resize(size);
      await closeSheet(page);
      await settled(page);
      const pill = page.locator(
        'ptah-command-center-voice-indicator:visible > div',
      );
      await check(pill).toBeVisible();
      const pillBox = await pill.boundingBox();
      const barBox = await bar.boundingBox();
      if (!pillBox || !barBox) throw new Error('No box for pill or bar');
      const tag = `${size.width}px voice on`;
      log[tag] = { pill: pillBox.height, bar: barBox.height };
      check(pillBox.height, `${tag}: pill height`).toBeCloseTo(40, 0);
      check(barBox.height, `${tag}: bar height`).toBeLessThanOrEqual(41.5);
      check(
        await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        ),
        `${tag}: no sideways page scroll`,
      ).toBeLessThanOrEqual(0);
      await shotTop(size.width, 'voice-on');
    }

    // A second pane requested: a phone keeps one floating details button.
    // The other pane must be a tab that is not the focused one (the last one
    // created), or the board treats the request as invalid and drops it.
    check(firstTab).not.toBe(secondTab);
    const boardState = () =>
      page.evaluate(() => {
        const { ng } = window as unknown as DebugHook;
        if (!ng) throw new Error('Use copy-renderer-dev for Angular access');
        const host = Array.from(
          document.querySelectorAll('ptah-canvas-rail-board'),
        ).find((el) => (el as HTMLElement).offsetParent !== null);
        if (!host) throw new Error('No visible canvas rail board');
        const board = ng.getComponent(host) as {
          otherTabId(): string | null;
          splitDisplayed(): boolean;
          splitVisible(): boolean;
        };
        return {
          other: board.otherTabId(),
          requested: board.splitDisplayed(),
          drawn: board.splitVisible(),
        };
      });
    await page.evaluate((first) => {
      const { ng } = window as unknown as DebugHook;
      if (!ng) throw new Error('Use copy-renderer-dev for Angular access');
      const host = Array.from(
        document.querySelectorAll('ptah-canvas-rail-board'),
      ).find((el) => (el as HTMLElement).offsetParent !== null);
      if (!host) throw new Error('No visible canvas rail board');
      (
        ng.getComponent(host) as { otherTabId: { set(id: string): void } }
      ).otherTabId.set(first);
    }, firstTab);
    for (const size of SIZES) {
      await resize(size);
      await closeSheet(page);
      await settled(page);
      const tag = `${size.width}px split requested`;
      const state = await boardState();
      check(state.other, `${tag}: the other pane is still requested`).toBe(
        firstTab,
      );
      check(state.requested, `${tag}: a split is requested`).toBe(true);
      check(state.drawn, `${tag}: a phone draws no split pane`).toBe(false);
      const details = page.locator('[data-details-trigger]:visible');
      await check(details, `${tag}: one details button`).toHaveCount(1);
      const floating = await details
        .first()
        .evaluate((el) => !!el.parentElement?.classList.contains('absolute'));
      log[tag] = { ...state, floating };
      check(floating, `${tag}: the details button floats`).toBe(true);
    }
    console.log(
      `mobile-phone-chrome ${PREFIX} ${theme} ${JSON.stringify(log)}`,
    );
  });
}
