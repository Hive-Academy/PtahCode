import { expect, test, type Page } from '@playwright/test';
import {
  launchIsolated,
  measureLayout,
  pairRemoteClient,
  seedWorkspace,
  type IsolatedElectronContext,
  type LayoutMeasurement,
  type PairedRemoteClient,
  type SeededRemoteWorkspace,
} from '../support/remote-client';

const PHONE_VIEWPORT = { width: 390, height: 844 } as const;

type MobileSurfaceId =
  | 'chat-empty'
  | 'chat-session'
  | 'tasks'
  | 'reviews'
  | 'apps'
  | 'bots'
  | 'machines'
  | 'analytics'
  | 'voice'
  | 'settings';

/**
 * Ratchet map: surfaces that still overflow at 390x844 and the batch that
 * fixes them. Each batch removes its entries; a listed surface that passes
 * fails the run so stale entries cannot linger.
 */
const KNOWN_OVERFLOW: Partial<Record<MobileSurfaceId, string>> = {};

function assertInsideSandbox(): void {
  if (process.env['PTAH_MOBILE_GUARD_SANDBOX'] !== '1') {
    throw new Error(
      'Refusing to run mobile overflow guard outside the sandbox. ' +
        'Run via `bash apps/ptah-electron-e2e/scripts/run-mobile-guard.sh`.',
    );
  }
}

async function domClick(page: Page, selector: string): Promise<boolean> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el instanceof HTMLElement) {
      el.click();
      return true;
    }
    return false;
  }, selector);
}

async function navigateViaDrawer(
  page: Page,
  surfaceTestId: string,
): Promise<void> {
  expect(
    await domClick(page, '[data-testid="compact-nav-menu-button"]'),
    'compact navigation menu button not found',
  ).toBe(true);
  await page.waitForSelector('[data-testid="native-drawer-panel"]', {
    state: 'visible',
    timeout: 10_000,
  });
  expect(
    await domClick(page, `[data-testid="${surfaceTestId}"]`),
    `drawer surface tile not found: ${surfaceTestId}`,
  ).toBe(true);
  await page.waitForSelector('[data-testid="native-drawer-panel"]', {
    state: 'detached',
    timeout: 10_000,
  });
}

function formatOverflowFailures(
  surface: MobileSurfaceId,
  m: LayoutMeasurement,
): string[] {
  const failures: string[] = [];

  if (m.scrollWidth > m.vw) {
    failures.push(
      `(a) document.scrollingElement.scrollWidth (${m.scrollWidth}) > innerWidth (${m.vw})`,
    );
  }

  if (m.interactiveOffenders.length > 0) {
    const list = m.interactiveOffenders
      .slice(0, 12)
      .map(
        (o) =>
          `${o.tag}${o.testId ? `[${o.testId}]` : ''}${o.classExcerpt ? ` class="${o.classExcerpt}"` : ''} right=${o.right}px (vw=${m.vw})`,
      )
      .join('; ');
    failures.push(
      `(b) ${m.interactiveOffenders.length} interactive element(s) extend past innerWidth + 1 (${m.vw + 1}): ${list}`,
    );
  }

  if (
    m.mainHost.found &&
    (m.mainHost.left < 0 || m.mainHost.right > m.vw + 1)
  ) {
    failures.push(
      `(c) main area ${m.mainHost.selector} bounds [${m.mainHost.left}, ${m.mainHost.right}] exceed [0, ${m.vw + 1}]`,
    );
  }

  return failures;
}

async function checkSurface(
  page: Page,
  surface: MobileSurfaceId,
): Promise<void> {
  const measurement = await measureLayout(page);

  // Missing main host is a structural/navigation failure and is never ratcheted.
  expect(
    measurement.mainHost.found,
    `[${surface}] (c) main surface host (${measurement.mainHost.selector}) not found`,
  ).toBe(true);

  const failures = formatOverflowFailures(surface, measurement);
  const expectedBatch = KNOWN_OVERFLOW[surface];

  if (expectedBatch) {
    if (failures.length > 0) {
      test.info().annotations.push({
        type: 'known-overflow',
        description: `${surface} (target ${expectedBatch}): ${failures.join(' | ')}`,
      });
      return;
    }
    // Soft, so that one run names every surface that no longer overflows.
    expect
      .soft(
        failures,
        `remove ${surface} from KNOWN_OVERFLOW (passed overflow checks; was scheduled for ${expectedBatch})`,
      )
      .not.toEqual([]);
    return;
  }

  expect(
    failures,
    `[${surface}] layout overflow detected:\n${failures.join('\n')}`,
  ).toEqual([]);
}

test('remote phone client 390x844 overflow guard across all surfaces', async () => {
  assertInsideSandbox();

  let seed: SeededRemoteWorkspace | undefined;
  let electronCtx: IsolatedElectronContext | undefined;
  let remote: PairedRemoteClient | undefined;

  try {
    seed = seedWorkspace();
    electronCtx = await launchIsolated(seed);
    remote = await pairRemoteClient(electronCtx.win, PHONE_VIEWPORT);

    // Safety check: loopback / local-only exposure only, never Tailscale.
    expect(remote.state).toBe('local-only');
    expect(remote.exposure).toBeNull();
    expect(remote.tailnetUrl).toBeNull();

    const page = remote.page;
    await page.waitForTimeout(3_000);

    // 1. Canvas (Chat, empty)
    await navigateViaDrawer(page, 'nav-surface-chat');
    await page.waitForSelector('ptah-orchestra-canvas', {
      state: 'attached',
      timeout: 15_000,
    });
    await page.waitForTimeout(1_000);
    await domClick(page, '[aria-label^="Dismiss Embedding"]');
    await checkSurface(page, 'chat-empty');

    // 2. Canvas (Chat, with a seeded session open)
    expect(
      await domClick(page, '[data-testid=canvas-empty-board-history]'),
      'canvas history button not found',
    ).toBe(true);
    await page.waitForTimeout(1_200);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(500);
    await page.getByText('Refactor the checkout').last().click();
    await page.waitForSelector('ptah-chat-view', {
      state: 'visible',
      timeout: 15_000,
    });
    await page.waitForTimeout(2_500);
    if (
      (await page.locator('[data-testid=previous-sessions-close]').count()) > 0
    ) {
      await domClick(page, '[data-testid=previous-sessions-close]');
    }
    await page.setViewportSize(PHONE_VIEWPORT);
    await page.waitForTimeout(1_000);
    await expect(
      page.locator('ptah-chat-view'),
      'chat-session view is not visible',
    ).toBeVisible();
    // A session that opens but does not load would measure as an empty chat.
    await expect(
      page.locator('ptah-chat-view').getByText('Keyboard navigation works.'),
      'the seeded transcript did not render',
    ).toBeVisible();
    await checkSurface(page, 'chat-session');

    // 3-9. Main workspace surfaces via the compact navigation drawer
    const drawerSurfaces: ReadonlyArray<
      readonly [MobileSurfaceId, string, string]
    > = [
      ['tasks', 'nav-surface-tasks', 'ptah-tasks-view'],
      ['reviews', 'nav-surface-review-runs', 'ptah-review-runs-page'],
      ['apps', 'nav-surface-apps', 'ptah-apps-page'],
      ['bots', 'nav-surface-bots', 'ptah-bots-page'],
      ['machines', 'nav-surface-machines', 'ptah-machines-view'],
      ['analytics', 'nav-surface-analytics', 'ptah-dashboard-grid'],
      ['voice', 'nav-surface-command-center', 'ptah-command-center-page'],
    ];

    for (const [surfaceId, tileTestId, surfaceSelector] of drawerSurfaces) {
      await navigateViaDrawer(page, tileTestId);
      await page.waitForSelector(surfaceSelector, {
        state: 'attached',
        timeout: 15_000,
      });
      await page.waitForTimeout(2_500);
      await checkSurface(page, surfaceId);
    }

    // 10. Settings via the compact More menu
    expect(
      await domClick(page, '[data-testid="compact-more-menu-button"]'),
      'compact More menu button not found',
    ).toBe(true);
    await page.waitForSelector('[data-test=config-menu-item-settings]', {
      state: 'visible',
      timeout: 10_000,
    });
    expect(
      await domClick(page, '[data-test=config-menu-item-settings]'),
      'settings config menu item not found',
    ).toBe(true);
    await page.waitForSelector('ptah-settings', {
      state: 'attached',
      timeout: 15_000,
    });
    await page.waitForSelector('ptah-settings-layout', {
      state: 'visible',
      timeout: 15_000,
    });
    await page.waitForTimeout(2_500);
    await checkSurface(page, 'settings');
    const sections = page.locator(
      '[data-testid="settings-layout-item"] button',
    );
    const sectionCount = await sections.count();
    expect(sectionCount, 'compact settings sections').toBeGreaterThan(0);
    for (let index = 0; index < sectionCount; index++) {
      const section = sections.nth(index);
      const label = (await section.textContent())?.trim() || String(index);
      await section.click();
      const back = page.locator('[data-testid="settings-layout-compact-back"]');
      await back.waitFor({ state: 'visible' });
      await page.waitForTimeout(2_500);
      await test.step(`Settings: ${label}`, async () => {
        await checkSurface(page, 'settings');
      });
      await back.click();
      await sections.nth(index).waitFor({ state: 'visible' });
    }
  } finally {
    await remote?.browser.close().catch(() => undefined);
    await electronCtx?.app.close().catch(() => undefined);
    seed?.cleanup();
  }
});
