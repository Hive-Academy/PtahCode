/**
 * New Project visual flow, opt-in Electron design preview.
 *
 * Drives the real start screen, then the project page the start call opens
 * beside the chat, in both themes. Pictures go to
 * `.ptah/specs/TASK_2026_2581_3947/screenshots/electron/` (git-ignored) as
 * `NN-name-{light|dark}-{1280|768|390}.png`, in priority order, each written
 * as soon as it exists. One failing scenario is recorded and the next one
 * still runs; the test fails at the end with the list.
 *
 * Run (the coordinator builds first: `ptah-electron:build-dev` and
 * `ptah-electron:copy-renderer-dev`):
 *   node node_modules/@playwright/test/cli.js test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts new-project-page.shot
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { runAxe, setTheme, type AxeViolation } from '../support/axe';
import {
  EXTRACTED_FACTS,
  expect,
  installRpcOverlay,
  MOCK_START,
  MOCKED_START_REPLY,
  OUT_DIR,
  projectStateExists,
  pullOnFocus,
  pushRejectedChange,
  SAMPLE_TEXT,
  setWizardTabStatus,
  ShotKit,
  test,
  THEMES,
  writeProjectState,
  buildState,
  findTextOverlaps,
  forceResumedBanner,
} from './new-project-page.fixtures';

const PAGE = 'ptah-project-page';

test('New Project: start screen, project page, narrow tabs, banners', async ({
  electronApp,
  mainWindow: page,
  ui,
  workspace,
}, testInfo) => {
  test.setTimeout(900_000);
  const failures: string[] = [];
  const cdp = await page.context().newCDPSession(page);
  const kit = new ShotKit(page, cdp);

  const scenario = async (
    name: string,
    run: () => Promise<void>,
  ): Promise<void> => {
    await test.step(name, async () => {
      try {
        await run();
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push(`${name}: ${message.split('\n')[0]}`);
        console.log(`[new-project-shot] FAILED ${name}: ${message}`);
      }
    });
  };

  /** Writes a state (or removes or corrupts the file), pulls it, and waits for `ready`. */
  const apply = async (
    content: Parameters<typeof writeProjectState>[1],
    ready?: Locator,
  ): Promise<void> => {
    writeProjectState(workspace, content);
    await pullOnFocus(page);
    if (ready) await expect(ready).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(700);
  };

  const pageRoot = page.locator(PAGE);
  const waitingPanel = pageRoot.locator('ptah-waiting-panel');
  const backToOverview = async (): Promise<void> => {
    if (await pageRoot.locator('ptah-decision-view').count()) {
      await pageRoot
        .getByRole('button', { name: 'Back to the page' })
        .first()
        .click();
      await expect(pageRoot.locator('ptah-decision-view')).toHaveCount(0);
    }
  };
  /** The top of the page: the title, the summary strip and the first decisions. */
  const scrollPageTop = async (): Promise<void> => {
    await pageRoot.evaluate((root) => {
      (root.parentElement as HTMLElement).scrollTop = 0;
    });
    await page.waitForTimeout(300);
  };
  const scrollSectionIntoView = async (section: string): Promise<void> => {
    await pageRoot
      .locator(`[data-section="${section}"]`)
      .first()
      .evaluate((element) => element.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(300);
  };

  /** Logs the left edges of the strip cells and the room below the page content. */
  const logGeometry = async (tag: string): Promise<void> => {
    const rows = await pageRoot.evaluate((root) => {
      const out: string[] = [];
      const strip = root.querySelector('[data-testid="dashboard-header"]');
      for (const cell of Array.from(
        strip?.querySelectorAll('article.cell') ?? [],
      )) {
        const edges: string[] = [];
        for (const el of Array.from(
          cell.querySelectorAll('h2, p, button, .gauge-title'),
        )) {
          const range = document.createRange();
          range.selectNodeContents(el);
          const rect = range.getBoundingClientRect();
          const box = el.getBoundingClientRect();
          edges.push(
            `${el.tagName.toLowerCase()} box=${box.left.toFixed(1)} text=${rect.left.toFixed(1)}`,
          );
        }
        out.push(edges.join(' | '));
      }
      const scroller = root.parentElement as HTMLElement;
      const last = root.lastElementChild as HTMLElement | null;
      out.push(
        `scroller client=${scroller.clientHeight} scroll=${scroller.scrollHeight} top=${scroller.scrollTop} ` +
          `scrollerBottom=${Math.round(scroller.getBoundingClientRect().bottom)} ` +
          `lastBottom=${last ? Math.round(last.getBoundingClientRect().bottom) : -1} window=${window.innerHeight}`,
      );
      for (
        let el: HTMLElement | null = root.parentElement;
        el;
        el = el.parentElement
      ) {
        if (el.scrollHeight > el.clientHeight || el.scrollTop > 0) {
          out.push(
            `ancestor ${el.tagName.toLowerCase()}.${String(el.className).slice(0, 50)} client=${el.clientHeight} scroll=${el.scrollHeight} top=${Math.round(el.scrollTop)} overflowY=${getComputedStyle(el).overflowY}`,
          );
        }
      }
      const h2 = root.querySelector('[data-testid="dashboard-header"] h2');
      if (h2) {
        const cs = getComputedStyle(h2);
        out.push(
          `h2 style: indent=${cs.textIndent} padL=${cs.paddingLeft} marginL=${cs.marginLeft} display=${cs.display} ls=${cs.letterSpacing} cls=${h2.className}`,
        );
      }
      return out;
    });
    for (const row of rows)
      console.log(`[new-project-shot] geo ${tag}: ${row}`);
  };

  const noOverlap = async (tag: string): Promise<void> => {
    const rows = await findTextOverlaps(page);
    console.log(`[new-project-shot] overlap ${tag}: ${rows.length}`);
    for (const row of rows) console.log(`[new-project-shot]   ${row}`);
    // Soft check: the pictures are still written, so the clash can be seen.
    if (rows.length > 0) failures.push(`text overlaps at ${tag}`);
  };

  try {
    // The real answers for everything except the one call that needs a provider.
    await installRpcOverlay(electronApp, {
      'harness:extract-facts': EXTRACTED_FACTS,
      ...(MOCK_START
        ? { 'harness:start-new-project': MOCKED_START_REPLY }
        : {}),
    });
    await kit.viewport(1280);
    await ui.goto('onboarding');
    await page.getByTestId('onboarding-path-link-new-project').click();
    const start = page.getByTestId('project-start');
    await expect(start).toBeVisible({ timeout: 30_000 });
    const text = page.locator('#project-start-what');
    const continueButton = page.getByRole('button', {
      name: 'Continue with my text',
    });
    // The page checks the folder first; the button works when that is done.
    await expect(continueButton).toBeEnabled({ timeout: 30_000 });

    // (1) start screen, empty
    await scenario('01 start screen empty', async () => {
      await kit.shot('01', 'start-empty');
    });

    // (2) start screen, sample text typed
    await scenario('02 start screen with text', async () => {
      await text.fill(SAMPLE_TEXT);
      await kit.shot('02', 'start-text');
    });

    // (3) understood facts
    await scenario('03 understood facts', async () => {
      await text.fill(SAMPLE_TEXT);
      await continueButton.click();
      const facts = page.getByTestId('understood-facts');
      await expect(facts).toBeVisible({ timeout: 30_000 });
      await kit.shot('03', 'understood-facts');
    });

    // Start for real: the host seeds the file and the page opens beside the chat.
    await page.getByRole('button', { name: 'Looks right, start' }).click();
    await expect(pageRoot).toBeVisible({ timeout: 90_000 });
    console.log(
      `[new-project-shot] start call ${MOCK_START ? 'MOCKED' : 'real'}; seeded file present: ${projectStateExists(workspace)}`,
    );
    // The first chat send fails without a provider and leaves the tab as it is.
    await setWizardTabStatus(page, 'loaded').catch((error: unknown) =>
      console.log(`[new-project-shot] tab status not set: ${String(error)}`),
    );

    // The page reads the real seeded file at least once before the fixtures take over.
    await scenario('04a page as seeded by the host', async () => {
      await page.waitForTimeout(1_000);
      await kit.shot('04a', 'page-seeded');
    });

    // (4) waiting for the user, dashboard header and waiting panel
    await scenario('04 page waiting', async () => {
      await apply(buildState('waiting'), waitingPanel);
      console.log(
        `[new-project-shot] page host width: ${await page
          .getByTestId('page-host')
          .evaluate((el) =>
            Math.round(el.getBoundingClientRect().width),
          )}px; ` +
          `status: ${await page.getByTestId('page-status').innerText()}`,
      );
      const offenders = await pageRoot.evaluate((root) => {
        const host = root.closest('ptah-project-page-host') ?? root;
        const limit = host.getBoundingClientRect().right + 1;
        const rows: string[] = [];
        for (const el of Array.from(root.querySelectorAll('*'))) {
          const box = el.getBoundingClientRect();
          if (box.width > 0 && box.right > limit) {
            rows.push(
              `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)} w=${Math.round(box.width)} right=${Math.round(box.right)}`,
            );
          }
        }
        return [`limit=${Math.round(limit)}`, ...rows.slice(0, 25)];
      });
      const chain = await pageRoot.evaluate((root) => {
        const rows: string[] = [];
        let el: Element | null = root;
        while (el && rows.length < 18) {
          const box = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          rows.push(
            `${el.tagName.toLowerCase()} L=${Math.round(box.left)} R=${Math.round(box.right)} W=${Math.round(box.width)} pos=${style.position} ovx=${style.overflowX}`,
          );
          el = el.parentElement;
        }
        for (const aside of Array.from(
          document.querySelectorAll('aside, [class*="inspector"]'),
        ).slice(0, 4)) {
          const box = aside.getBoundingClientRect();
          rows.push(
            `aside ${aside.tagName.toLowerCase()}.${String(aside.className).slice(0, 40)} L=${Math.round(box.left)} R=${Math.round(box.right)}`,
          );
        }
        return rows;
      });
      console.log(`[new-project-shot] ancestors:\n${chain.join('\n')}`);
      console.log(
        `[new-project-shot] overflow probe:\n${offenders.join('\n')}`,
      );
      await scrollPageTop();
      await noOverlap('04 overview 1280');
      await kit.shot('04', 'page-waiting');
    });

    // (5) map and risks
    await scenario('05 map and risks', async () => {
      await scrollPageTop();
      await logGeometry('04 top');
      await scrollSectionIntoView('map');
      await noOverlap('05 map 1280');
      await logGeometry('05 map');
      await kit.shot('05', 'page-map');
      await scrollSectionIntoView('risks');
      await logGeometry('05 risks');
      await kit.shot('05', 'page-risks');
    });

    // (6) costly decision dialog
    await scenario('06 costly decision dialog', async () => {
      await scrollSectionIntoView('decisions');
      await waitingPanel
        .getByRole('button', { name: 'Decide now' })
        .first()
        .click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      await kit.shot('06', 'costly-dialog');
      // The chosen state: ring, dot and the primary card edge.
      await dialog.getByRole('radio').nth(1).check();
      await page.waitForTimeout(300);
      await kit.shot('06', 'costly-dialog-selected');
      // Escape means "Decide later": nothing is answered.
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    });

    // (7) decision view, Simple and Technical
    await scenario('07 decision view', async () => {
      await scrollSectionIntoView('decisions');
      await waitingPanel
        .getByRole('button', { name: /Compare options/ })
        .first()
        .click();
      await expect(pageRoot.locator('ptah-decision-view')).toBeVisible();
      for (const depth of ['simple', 'technical'] as const) {
        await pageRoot.locator(`[role="radio"][data-depth="${depth}"]`).click();
        await page.waitForTimeout(400);
        await kit.shot('07', `decision-${depth}`);
      }
      await backToOverview();
    });

    // (8) agent working
    await scenario('08 agent working', async () => {
      await apply(buildState('working'));
      await setWizardTabStatus(page, 'streaming');
      await page.waitForTimeout(500);
      await scrollSectionIntoView('overview');
      console.log(
        `[new-project-shot] working status badge: ${await page.getByTestId('page-status').innerText()}`,
      );
      await kit.shot('08', 'page-working');
      await setWizardTabStatus(page, 'loaded');
    });

    // (9) empty page: the file is gone
    await scenario('09 empty page', async () => {
      await apply(null, page.getByTestId('page-missing'));
      await kit.shot('09', 'page-empty');
    });

    // (10) narrow: Page and Chat tabs
    await scenario('10 narrow tabs', async () => {
      await apply(buildState('waiting'), waitingPanel);
      const host = page.getByTestId('page-host');
      for (const width of [768, 390] as const) {
        await kit.viewport(width);
        const pageTab = host.getByRole('tab', { name: 'Page' });
        const chatTab = host.getByRole('tab', { name: /^Chat/ });
        await expect(pageTab).toBeVisible({ timeout: 10_000 });
        await pageTab.click();
        const wide = await pageRoot.evaluate((root) => {
          const scroller = root.parentElement as HTMLElement;
          const limit = scroller.getBoundingClientRect().right + 1;
          const rows: string[] = [
            `scroller W=${Math.round(scroller.getBoundingClientRect().width)} scrollW=${scroller.scrollWidth} limit=${Math.round(limit)}`,
          ];
          for (const el of Array.from(root.querySelectorAll('*'))) {
            const box = el.getBoundingClientRect();
            if (box.width > 0 && box.right > limit) {
              rows.push(
                `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 50)} w=${Math.round(box.width)} right=${Math.round(box.right)}`,
              );
            }
          }
          const chain: string[] = [];
          let node: Element | null = root.querySelector(
            '[data-section="overview"]',
          );
          while (node && chain.length < 14) {
            const cs = getComputedStyle(node);
            chain.push(
              `${node.tagName.toLowerCase()}.${String(node.className).slice(0, 30)} w=${Math.round(node.getBoundingClientRect().width)} disp=${cs.display} cols=${cs.gridTemplateColumns.slice(0, 40)} minw=${cs.minWidth} ct=${cs.containerType}`,
            );
            node = node.parentElement;
          }
          return [...rows.slice(0, 4), ...chain];
        });
        console.log(
          `[new-project-shot] narrow ${width} overflow:\n${wide.join('\n')}`,
        );
        await noOverlap(`10 narrow ${width}`);
        await kit.shot('10', 'narrow-page');
        await chatTab.click();
        await page.waitForTimeout(400);
        await kit.shot('10', 'narrow-chat');
        await pageTab.click();
      }
      await kit.viewport(1280);
    });

    // (11) error and refused-change banners; stalled runs last (see below)
    await scenario('11a invalid file banner', async () => {
      await apply(
        '{ "schemaVersion": 1, "title": ',
        page.getByTestId('banner-invalid'),
      );
      await scrollPageTop();
      await kit.shot('11', 'banner-invalid');
      await apply(buildState('waiting'));
    });
    await scenario('11b refused change banner', async () => {
      await pushRejectedChange(ui, workspace);
      await expect(page.getByTestId('banner-rejected')).toBeVisible({
        timeout: 15_000,
      });
      await scrollPageTop();
      await kit.shot('11', 'banner-rejected');
      // A newer state clears the refusal.
      await apply(buildState('waiting'));
    });

    // (12) long content
    await scenario('12 long content', async () => {
      await apply(buildState('long'), waitingPanel);
      await scrollSectionIntoView('overview');
      await kit.shot('12', 'long-top');
      await scrollSectionIntoView('risks');
      await kit.shot('12', 'long-risks');
      await scrollSectionIntoView('data');
      await kit.shot('12', 'long-data');
    });

    // Other variants of the state
    await scenario('13 costly decision recorded by Ptah', async () => {
      await apply(buildState('costly-decided'), waitingPanel);
      await scrollSectionIntoView('decisions');
      await kit.shot('13', 'costly-recorded');
    });
    await scenario('14 removed part on the map', async () => {
      await apply(buildState('removed-part'), waitingPanel);
      await scrollSectionIntoView('map');
      await kit.shot('14', 'map-removed-part');
    });

    // Real keyboard focus and the chat during the wizard tab
    await scenario('15 keyboard focus and no question card', async () => {
      await apply(buildState('waiting'), waitingPanel);
      await scrollSectionIntoView('overview');
      await kit.shot('15', 'focus-ring', async () => {
        // Start from a place that holds no focus, then Tab like a user.
        await pageRoot.getByTestId('page-title').click();
        await page.mouse.move(1, 1);
        for (let press = 0; press < 5; press += 1) {
          await page.keyboard.press('Tab');
        }
        const focused = await page.evaluate(() => {
          const active = document.activeElement;
          return {
            tag: active?.tagName ?? null,
            label:
              active?.getAttribute('aria-label') ??
              active?.textContent?.trim().slice(0, 40) ??
              null,
            focusVisible: active?.matches(':focus-visible') ?? false,
            inPage: !!active?.closest('ptah-project-page'),
          };
        });
        console.log(
          `[new-project-shot] focus after Tab x5: ${JSON.stringify(focused)}`,
        );
        expect(
          focused.focusVisible,
          'the focused element shows a focus ring',
        ).toBe(true);
      });
      // The agent asks through the page, never with a question card.
      await expect(page.locator('ptah-question-card')).toHaveCount(0);
    });

    // Axe at 1280 and 390 on the waiting page, reported not enforced
    await scenario('16 axe', async () => {
      await apply(buildState('waiting'), waitingPanel);
      const report: Record<string, AxeViolation[]> = {};
      for (const width of [1280, 390] as const) {
        await kit.viewport(width);
        for (const theme of THEMES) {
          await setTheme(page, theme);
          await page.waitForTimeout(400);
          report[`${theme}-${width}`] = await runAxe(
            page,
            'ptah-project-page-host',
          );
        }
      }
      await kit.viewport(1280);
      const total = Object.values(report).reduce(
        (sum, list) => sum + list.length,
        0,
      );
      console.log(`[new-project-shot] axe violations: ${total}`);
      for (const [key, list] of Object.entries(report)) {
        for (const violation of list) {
          console.log(
            `[new-project-shot] axe ${key} ${violation.id} (${violation.impact}): ` +
              `${violation.nodes
                .map((node) => node.target)
                .slice(0, 5)
                .join(' | ')}`,
          );
        }
      }
      const file = join(OUT_DIR, 'axe-report.json');
      writeFileSync(file, JSON.stringify(report, null, 2) + '\n');
      await testInfo.attach('axe-report', {
        path: file,
        contentType: 'application/json',
      });
    });

    // Stalled last: the fake clock that moves time forward cannot be removed again.
    // (18) one large window: the two-pane layout (page beside the chat)
    await scenario('18 large window', async () => {
      await apply(buildState('waiting'), waitingPanel);
      for (const width of [1600, 1920] as const) {
        await kit.viewport(width);
        console.log(
          `[new-project-shot] large ${width}: host ${await page
            .getByTestId('page-host')
            .evaluate((el) => Math.round(el.getBoundingClientRect().width))}px`,
        );
        await scrollPageTop();
        await noOverlap(`18 overview ${width}`);
        await kit.shot('18', 'large-page');
        await scrollSectionIntoView('map');
        await noOverlap(`18 map ${width}`);
        await kit.shot('18', 'large-map');
      }
      await kit.viewport(1280);
    });

    // (19) the term popover, (20) learn more
    await scenario('19 term popover', async () => {
      await apply(buildState('waiting'), waitingPanel);
      const term = pageRoot.locator('ptah-term-button button').first();
      await term.scrollIntoViewIfNeeded();
      await term.click();
      await page.waitForTimeout(400);
      await kit.shot('19', 'term-popover');
      await page.keyboard.press('Escape');
    });
    // (19b) the same popover in a narrow window: the note must stay inside it
    await scenario('19b term popover narrow', async () => {
      await kit.viewport(390);
      try {
        await apply(buildState('waiting'), waitingPanel);
        const term = pageRoot.locator('ptah-term-button button').first();
        await term.scrollIntoViewIfNeeded();
        await term.click();
        await page.waitForTimeout(400);
        const box = await pageRoot
          .getByTestId('term-panel')
          .first()
          .evaluate((el) => {
            const r = el.getBoundingClientRect();
            return { left: r.left, right: r.right, width: window.innerWidth };
          });
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(box.width);
        await kit.shot('19', 'term-popover-narrow');
        await page.keyboard.press('Escape');
      } finally {
        await kit.viewport(1280);
      }
    });
    await scenario('20 learn more', async () => {
      await apply(buildState('waiting'), waitingPanel);
      await scrollSectionIntoView('decisions');
      await waitingPanel
        .getByRole('button', { name: /Compare options/ })
        .first()
        .click();
      const learn = pageRoot.getByTestId('decision-learn');
      await learn.scrollIntoViewIfNeeded();
      await learn.locator('summary').click();
      await page.waitForTimeout(400);
      await kit.shot('20', 'learn-more');
      await backToOverview();
    });

    // (21) remove a part, then undo
    await scenario('21 removed part with undo', async () => {
      // Removing a part that is already off changes nothing, so switch it on first.
      const withEvents = buildState('waiting');
      for (const part of withEvents.parts) {
        if (part.id === 'events') part.included = true;
      }
      await apply(withEvents, waitingPanel);
      await scrollSectionIntoView('map');
      await pageRoot
        .locator('ptah-system-map li[data-part="events"] button.node')
        .first()
        .click();
      await pageRoot
        .getByRole('button', { name: /^Remove/ })
        .first()
        .click();
      await page.waitForTimeout(400);
      await kit.shot('21', 'map-part-removed-undo');
      await pageRoot.getByRole('button', { name: /^Undo/ }).first().click();
      await page.waitForTimeout(400);
      await kit.shot('21', 'map-part-restored');
    });

    // (23) the same part panel in Simple view: plain words, notes behind "Technical details"
    await scenario('23 map part panel, Simple view', async () => {
      await apply(buildState('waiting'), waitingPanel);
      await pageRoot.locator('[role="radio"][data-depth="simple"]').click();
      await page.waitForTimeout(300);
      await scrollSectionIntoView('map');
      // The map keeps its selection between scenarios (21 left this part open),
      // and a second click would close the panel: click only a part that is not open.
      const node = pageRoot
        .locator('ptah-system-map li[data-part="events"] button.node')
        .first();
      if ((await node.getAttribute('aria-pressed')) !== 'true') {
        await node.click();
      }
      const panel = () => pageRoot.getByTestId('map-detail');
      await expect(panel().getByTestId('part-simple')).toBeVisible();
      await page.waitForTimeout(300);
      await panel().scrollIntoViewIfNeeded();
      await expect(panel().getByTestId('part-technical')).toBeVisible();
      await page.waitForTimeout(400);
      await kit.shot('23', 'map-part-simple');
      // The disclosure open: the role and the coverage notes sit inside it.
      await panel().getByTestId('part-technical').locator('summary').click();
      await page.waitForTimeout(300);
      await kit.shot('23', 'map-part-simple-details-open');
      // Back to Technical for the scenarios that follow.
      await pageRoot.locator('[role="radio"][data-depth="technical"]').click();
      await page.waitForTimeout(300);
    });

    // (22) the Resumed banner (latched through the dev handle)
    await scenario('22 resumed banner', async () => {
      await apply(buildState('waiting'), waitingPanel);
      await forceResumedBanner(page);
      await expect(page.getByTestId('banner-resumed')).toBeVisible({
        timeout: 10_000,
      });
      await scrollPageTop();
      await kit.shot('22', 'banner-resumed');
    });

    await scenario('17 stalled', async () => {
      await apply(buildState('working'));
      await page.clock.install({ time: new Date() });
      await setWizardTabStatus(page, 'streaming');
      await page.clock.fastForward('06:00');
      await expect(page.getByTestId('banner-stalled')).toBeVisible({
        timeout: 15_000,
      });
      await scrollPageTop();
      await kit.shot('17', 'banner-stalled');
    });
  } finally {
    await cdp
      .send('Emulation.clearDeviceMetricsOverride')
      .catch(() => undefined);
    await cdp.detach().catch(() => undefined);
    console.log(
      `[new-project-shot] ${kit.files.length} pictures in ${OUT_DIR}; ` +
        `failed scenarios: ${failures.length}`,
    );
    for (const line of failures) console.log(`[new-project-shot]   ${line}`);
  }
  expect(
    failures,
    'scenarios that failed (pictures of the others are written)',
  ).toEqual([]);
});
