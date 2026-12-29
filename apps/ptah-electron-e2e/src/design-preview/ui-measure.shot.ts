/**
 * UI measurement, opt-in Electron design preview. NO screenshots.
 *
 * Measures typography and spacing on finished app surfaces (Settings, Setup
 * Hub, Memory tab) and on the New Project screens (start screen, understood
 * facts, project page, decision view, costly decision dialog) at a 1280x900
 * window, dark theme only. Each surface prints one line:
 *   [ui-measure] {"surface":"...", ...JSON}
 * and the full list is written to `.ptah/tmp/ui-measure.json`.
 *
 * Per surface: html/body type settings, a text histogram keyed
 * `fontSize/fontWeight/lineHeight` weighted by characters (top 8, the first
 * key is the body text size), heading roles, the smallest meta text, large
 * numbers, up to 5 cards with padding/gap/border/radius/background, the set of
 * font sizes, and an estimated line length of paragraphs.
 *
 * A surface that cannot be reached is logged as skipped; the run does not fail.
 *
 * Run (the coordinator builds first: `ptah-electron:build-dev` and
 * `ptah-electron:copy-renderer-dev`):
 *   node scripts/verify.mjs --exec --task ui-measure -- node node_modules/@playwright/test/cli.js test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts ui-measure.shot
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Locator } from '@playwright/test';
import { setTheme } from '../support/axe';
import {
  buildState,
  EXTRACTED_FACTS,
  expect,
  installRpcOverlay,
  MOCK_START,
  MOCKED_START_REPLY,
  pullOnFocus,
  SAMPLE_TEXT,
  setWizardTabStatus,
  test,
  writeProjectState,
} from './new-project-page.fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT_FILE = join(ROOT, '.ptah/tmp/ui-measure.json');

// ---------------------------------------------------------------------------
// In-page measurement (runs in the renderer; must stay self-contained)
// ---------------------------------------------------------------------------

type Measure = Record<string, unknown>;

/**
 * Measures one surface. `rootSelector` is the surface root (first match);
 * when it matches nothing the `main` element is used and the result says so.
 */
function measureInPage(rootSelector: string): Measure {
  const found = document.querySelector<HTMLElement>(rootSelector);
  const root = found ?? document.querySelector<HTMLElement>('main');
  if (!root) return { error: `no root for ${rootSelector}` };

  const px = (value: string): number => Number.parseFloat(value) || 0;
  const round = (value: number): number => Math.round(value * 100) / 100;
  const clean = (text: string): string => text.replace(/\s+/g, ' ').trim();

  const isVisible = (element: Element): boolean => {
    const style = getComputedStyle(element);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.opacity === '0'
    ) {
      return false;
    }
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  };

  /** Alpha of a computed colour: rgb()/rgba() comma form or the `/ alpha` form. */
  const alphaOf = (color: string): number => {
    if (color === 'transparent') return 0;
    const slash = /\/\s*([\d.]+)(%?)\s*\)/.exec(color);
    if (slash) return Number(slash[1]) / (slash[2] === '%' ? 100 : 1);
    const comma = /^rgba\(\s*[^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)/.exec(color);
    if (comma) return Number(comma[1]);
    return 1;
  };

  const median = (values: number[]): number => {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2
      ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) / 2;
  };

  // --- 1. html / body ------------------------------------------------------
  const htmlStyle = getComputedStyle(document.documentElement);
  const bodyStyle = getComputedStyle(document.body);
  const firstFamily = (family: string): string =>
    family
      .split(',')[0]
      .trim()
      .replace(/^["']|["']$/g, '');
  const zoomOf = (style: CSSStyleDeclaration): string =>
    (style as unknown as { zoom?: string }).zoom ?? '';
  const variable = (name: string): string =>
    htmlStyle.getPropertyValue(name).trim() ||
    bodyStyle.getPropertyValue(name).trim();
  const document_ = {
    html: {
      fontSize: htmlStyle.fontSize,
      fontFamily: firstFamily(htmlStyle.fontFamily),
      lineHeight: htmlStyle.lineHeight,
    },
    body: {
      fontSize: bodyStyle.fontSize,
      fontFamily: firstFamily(bodyStyle.fontFamily),
      lineHeight: bodyStyle.lineHeight,
    },
    inlineZoomHtml: document.documentElement.style.zoom,
    computedZoomBody: zoomOf(bodyStyle),
    devicePixelRatio: window.devicePixelRatio,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    cssVars: {
      '--sidebar-font-size': variable('--sidebar-font-size'),
      '--compact-font-size': variable('--compact-font-size'),
    },
  };

  // --- 2. text histogram ---------------------------------------------------
  const ownChars = new Map<HTMLElement, number>();
  const histogram = new Map<string, number>();
  const sizeChars = new Map<string, number>();
  let textNodes = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = clean(node.textContent ?? '');
    const parent = node.parentElement;
    if (!text || !parent) continue;
    if (/^(SCRIPT|STYLE|NOSCRIPT)$/.test(parent.tagName)) continue;
    if (!isVisible(parent)) continue;
    const style = getComputedStyle(parent);
    const key = `${style.fontSize}/${style.fontWeight}/${style.lineHeight}`;
    histogram.set(key, (histogram.get(key) ?? 0) + text.length);
    sizeChars.set(
      style.fontSize,
      (sizeChars.get(style.fontSize) ?? 0) + text.length,
    );
    ownChars.set(parent, (ownChars.get(parent) ?? 0) + text.length);
    textNodes += 1;
  }
  const topKeys = [...histogram.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([key, chars]) => ({ key, chars }));

  // --- 3. roles ------------------------------------------------------------
  const describe = (element: HTMLElement): Measure => {
    const style = getComputedStyle(element);
    return {
      text: clean(element.textContent ?? '').slice(0, 40),
      tag: element.tagName.toLowerCase(),
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      lineHeight: style.lineHeight,
      color: style.color,
      marginBottom: style.marginBottom,
    };
  };
  const visibleWithText = (selector: string, limit: number): Measure[] =>
    [...root.querySelectorAll<HTMLElement>(selector)]
      .filter((el) => isVisible(el) && clean(el.textContent ?? '') !== '')
      .slice(0, limit)
      .map(describe);

  const textElements = [...ownChars.entries()].map(([element, chars]) => ({
    element,
    chars,
    size: px(getComputedStyle(element).fontSize),
  }));
  const metaCandidates = textElements.filter((entry) => entry.chars >= 10);
  const smallest = metaCandidates.reduce(
    (min, entry) => Math.min(min, entry.size),
    Number.POSITIVE_INFINITY,
  );
  const metaSamples = metaCandidates
    .filter((entry) => entry.size === smallest)
    .slice(0, 3)
    .map((entry) => describe(entry.element));
  const numberPattern = /^\d+( of \d+)?$/;
  const largeNumbers = textElements
    .filter(
      (entry) =>
        entry.size >= 20 &&
        numberPattern.test(clean(entry.element.textContent ?? '')),
    )
    .slice(0, 5)
    .map((entry) => describe(entry.element));
  const largestText = [...textElements]
    .filter((entry) => entry.chars >= 3)
    .sort((a, b) => b.size - a.size)
    .slice(0, 5)
    .map((entry) => describe(entry.element));

  const roles = {
    h1: visibleWithText('h1', 1),
    h2: visibleWithText('h2', 3),
    h3: visibleWithText('h3', 3),
    roleHeading: visibleWithText('[role="heading"]', 3),
    smallestMetaSize: Number.isFinite(smallest) ? `${smallest}px` : null,
    smallestMeta: metaSamples,
    largeNumbers,
    largestText,
  };

  // --- 4. cards ------------------------------------------------------------
  const cardSelector = '[class*="card"], [class*="surface"], section, article';
  const accepted: HTMLElement[] = [];
  for (const element of root.querySelectorAll<HTMLElement>(cardSelector)) {
    if (!isVisible(element)) continue;
    const box = element.getBoundingClientRect();
    if (box.width < 200 || box.height < 60) continue;
    const style = getComputedStyle(element);
    const hasBorder = ['Top', 'Right', 'Bottom', 'Left'].some(
      (side) =>
        px(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0 &&
        style.getPropertyValue(`border-${side.toLowerCase()}-style`) !== 'none',
    );
    const hasBackground = alphaOf(style.backgroundColor) > 0;
    if (hasBorder || hasBackground) accepted.push(element);
  }
  const cards = accepted.slice(0, 5).map((element) => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    const outer = element.parentElement?.closest(cardSelector) ?? null;
    return {
      tag: element.tagName.toLowerCase(),
      className: String(element.className).slice(0, 60),
      width: Math.round(box.width),
      height: Math.round(box.height),
      padding: {
        top: style.paddingTop,
        right: style.paddingRight,
        bottom: style.paddingBottom,
        left: style.paddingLeft,
      },
      gap: style.gap,
      borderWidth: style.borderTopWidth,
      borderStyle: style.borderTopStyle,
      borderRadius: style.borderTopLeftRadius,
      backgroundColor: style.backgroundColor,
      backgroundAlpha: round(alphaOf(style.backgroundColor)),
      shadow: style.boxShadow !== 'none',
      nestedInCard: !!outer && accepted.includes(outer as HTMLElement),
    };
  });

  // --- 5. surface root -----------------------------------------------------
  const paragraphs = [
    ...root.querySelectorAll<HTMLElement>('p'),
    ...textElements
      .filter((entry) => entry.chars >= 60 && entry.element.tagName !== 'P')
      .map((entry) => entry.element),
  ].filter(isVisible);
  const estimated: number[] = [];
  const measuredLine: number[] = [];
  for (const paragraph of paragraphs) {
    const text = clean(paragraph.textContent ?? '');
    if (text.length < 40) continue;
    const style = getComputedStyle(paragraph);
    const size = px(style.fontSize);
    const box = paragraph.getBoundingClientRect();
    const perLine = box.width / (size * 0.5);
    estimated.push(text.length / Math.max(1, Math.ceil(text.length / perLine)));
    const lineHeight = px(style.lineHeight) || size * 1.2;
    const lines = Math.max(1, Math.round(box.height / lineHeight));
    measuredLine.push(text.length / lines);
  }
  const rootBox = root.getBoundingClientRect();
  const surface = {
    rootFound: !!found,
    rootSelector,
    rootTag: root.tagName.toLowerCase(),
    rootWidth: Math.round(rootBox.width),
    rootHeight: Math.round(rootBox.height),
    scrollHeight: root.scrollHeight,
    textNodes,
    fontSizeSet: [...sizeChars.keys()].sort((a, b) => px(a) - px(b)),
    fontSizeCount: sizeChars.size,
    charsBySize: Object.fromEntries(
      [...sizeChars.entries()].sort((a, b) => px(a[0]) - px(b[0])),
    ),
    paragraphCount: estimated.length,
    medianCharsPerLineEstimated: round(median(estimated)),
    medianCharsPerLineMeasured: round(median(measuredLine)),
  };

  return {
    document: document_,
    textHistogramTop8: topKeys,
    roles,
    cards,
    cardCount: accepted.length,
    surface,
  };
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

test('UI measure: reference surfaces and New Project screens', async ({
  electronApp,
  mainWindow: page,
  ui,
  workspace,
}) => {
  test.setTimeout(900_000);
  const results: Measure[] = [];
  const skipped: string[] = [];
  const cdp = await page.context().newCDPSession(page);

  const measure = async (surface: string, rootSelector: string) => {
    await page.mouse.move(1, 1);
    await page.waitForTimeout(500);
    const data = await page.evaluate(measureInPage, rootSelector);
    const entry: Measure = { surface, ...data };
    results.push(entry);
    console.log(`[ui-measure] ${JSON.stringify(entry)}`);
  };

  /** Runs one step; an unreachable surface is logged and skipped, never fails the run. */
  const attempt = async (
    name: string,
    run: () => Promise<void>,
  ): Promise<void> => {
    await test.step(name, async () => {
      try {
        await run();
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        skipped.push(`${name}: ${message.split('\n')[0]}`);
        console.log(`[ui-measure] SKIPPED ${name}: ${message.split('\n')[0]}`);
      }
    });
  };

  /** Writes a project state, pulls it, and waits for `ready`. */
  const apply = async (ready: Locator): Promise<void> => {
    writeProjectState(workspace, buildState('waiting'));
    await pullOnFocus(page);
    await expect(ready).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(700);
  };

  try {
    await installRpcOverlay(electronApp, {
      'harness:extract-facts': EXTRACTED_FACTS,
      ...(MOCK_START
        ? { 'harness:start-new-project': MOCKED_START_REPLY }
        : {}),
    });
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await page.waitForTimeout(400);
    await setTheme(page, 'dark');

    // (A) Settings: two populated sections of the real app, no mocks.
    await attempt('A settings', async () => {
      await ui.goto('settings');
      const nav = page.getByRole('navigation', { name: 'Settings sections' });
      for (const section of ['Providers', 'Advanced'] as const) {
        await attempt(`A settings ${section}`, async () => {
          await nav.getByRole('button', { name: section, exact: true }).click();
          await page.waitForTimeout(800);
          // A spinner that never ends is measured as it is.
          await expect(page.locator('[aria-busy="true"]'))
            .toHaveCount(0, { timeout: 10_000 })
            .catch(() => undefined);
          await measure(`settings-${section.toLowerCase()}`, 'ptah-settings');
        });
      }
    });

    // (C) Memory tab of the Thoth shell.
    await attempt('C memory tab', async () => {
      await ui.openTab('memory');
      await measure('memory-tab', '#thoth-panel-memory');
    });

    // (B) Setup Hub: the onboarding home that the Setup menu item opens.
    await attempt('B setup hub', async () => {
      await ui.goto('onboarding');
      await expect(page.locator('ptah-onboarding-home')).toBeVisible({
        timeout: 30_000,
      });
      await measure('setup-hub', 'ptah-onboarding-home');
    });

    // (D) New screens.
    const pageRoot = page.locator('ptah-project-page');
    const waitingPanel = pageRoot.locator('ptah-waiting-panel');
    let pageOpen = false;
    await attempt('D start screen', async () => {
      await page.getByTestId('onboarding-path-link-new-project').click();
      const start = page.getByTestId('project-start');
      await expect(start).toBeVisible({ timeout: 30_000 });
      const continueButton = page.getByRole('button', {
        name: 'Continue with my text',
      });
      await expect(continueButton).toBeEnabled({ timeout: 30_000 });
      await measure('new-project-start', '[data-testid="project-start"]');

      await attempt('D understood facts', async () => {
        await page.locator('#project-start-what').fill(SAMPLE_TEXT);
        await continueButton.click();
        await expect(page.getByTestId('understood-facts')).toBeVisible({
          timeout: 30_000,
        });
        await measure(
          'new-project-understood-facts',
          '[data-testid="understood-facts"]',
        );
      });

      await page.getByRole('button', { name: 'Looks right, start' }).click();
      await expect(pageRoot).toBeVisible({ timeout: 90_000 });
      pageOpen = true;
      await setWizardTabStatus(page, 'loaded').catch(() => undefined);
    });

    if (pageOpen) {
      await attempt('D project page waiting', async () => {
        await apply(waitingPanel);
        await measure('new-project-page-waiting', 'ptah-project-page');
      });

      await attempt('D costly decision dialog', async () => {
        await pageRoot
          .locator('[data-section="decisions"]')
          .first()
          .evaluate((element) => element.scrollIntoView({ block: 'start' }));
        await waitingPanel
          .getByRole('button', { name: 'Decide now' })
          .first()
          .click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible({ timeout: 10_000 });
        await measure('new-project-costly-dialog', '[role="dialog"]');
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
      });

      await attempt('D decision view', async () => {
        await waitingPanel
          .getByRole('button', { name: /Compare options/ })
          .first()
          .click();
        await expect(pageRoot.locator('ptah-decision-view')).toBeVisible();
        await measure('new-project-decision-view', 'ptah-decision-view');
      });
    } else {
      skipped.push('project page, dialog, decision view: page did not open');
    }
  } finally {
    await cdp
      .send('Emulation.clearDeviceMetricsOverride')
      .catch(() => undefined);
    await cdp.detach().catch(() => undefined);
    mkdirSync(join(ROOT, '.ptah/tmp'), { recursive: true });
    writeFileSync(
      OUT_FILE,
      JSON.stringify({ surfaces: results, skipped }, null, 2) + '\n',
    );
    console.log(
      `[ui-measure] ${results.length} surfaces written to .ptah/tmp/ui-measure.json; ` +
        `skipped: ${skipped.length}`,
    );
    for (const line of skipped) console.log(`[ui-measure]   skipped ${line}`);
  }
});
