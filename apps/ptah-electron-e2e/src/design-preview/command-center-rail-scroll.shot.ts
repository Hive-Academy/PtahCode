/**
 * Command Center rail Live pane with an overflowing orchestrator transcript,
 * opt-in Electron design preview (TASK_2026_2493). Captures the rail in both
 * themes and records every element under the rail that is an active vertical
 * scroller (overflow-y auto/scroll and scrollHeight > clientHeight). The Live
 * pane must own exactly one: the transcript's `.chat-scroll-container`.
 * The ordinary chat page is captured as the regression baseline.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Locator } from '@playwright/test';
import {
  freezeMotion,
  sizeForCapture,
} from '../docs-screenshots/_harness/shooter';
import { setTheme } from '../support/axe';
import { expect, test } from '../support/fixtures';
import type { UiDriver } from '../support/ui-driver';

const phase = process.env['CC_SHOT_PHASE'] ?? 'after';
if (phase !== 'before' && phase !== 'after') {
  throw new Error(
    `CC_SHOT_PHASE must be "before" or "after", got ${JSON.stringify(phase)}`,
  );
}
const output =
  process.env['CC_SHOT_OUT'] ??
  resolve(__dirname, '../../../../.ptah/specs/TASK_2026_2493_a8a0/screenshots');

const PARAGRAPH =
  'The orchestrator reviewed the delegated work, compared the lane results ' +
  'against the plan and recorded the next step. Each turn here is long ' +
  'enough to wrap over several lines in the narrow rail.';

/** Streams `count` settled assistant turns into the active (unbound) tab. */
async function seedTranscript(ui: UiDriver, count: number): Promise<void> {
  const sessionId = randomUUID();
  let t = Date.now();
  const send = (event: Record<string, unknown>) =>
    ui.pushEvent({
      type: 'chat:chunk',
      payload: {
        sessionId,
        event: {
          id: randomUUID(),
          timestamp: t++,
          sessionId,
          source: 'complete',
          ...event,
        },
      },
    });
  for (let index = 0; index < count; index++) {
    const userId = randomUUID();
    await send({ eventType: 'message_start', messageId: userId, role: 'user' });
    await send({
      eventType: 'text_delta',
      messageId: userId,
      blockIndex: 0,
      delta: `Prompt ${index + 1}: what changed?`,
    });
    const messageId = randomUUID();
    await send({
      eventType: 'message_start',
      source: 'complete',
      messageId,
      role: 'assistant',
    });
    await send({
      eventType: 'text_delta',
      source: 'complete',
      messageId,
      delta: `Turn ${index + 1}. ${PARAGRAPH}`,
      blockIndex: 0,
    });
    await send({
      eventType: 'message_complete',
      source: 'complete',
      messageId,
      stopReason: 'end_turn',
      tokenUsage: { input: 1, output: 1 },
    });
  }
  await send({
    eventType: 'turn_state',
    messageId: `turn-state-${sessionId}`,
    phase: 'idle',
    revision: 1,
    backgroundTasks: [],
    sessionCrons: [],
    terminalReason: 'completed',
  });
}

interface ScrollerReport {
  readonly path: string;
  readonly overflowY: string;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly scrollbarWidth: number;
}

/** Every element under `root` that currently shows a vertical scrollbar. */
async function activeScrollers(root: Locator): Promise<ScrollerReport[]> {
  return root.evaluate((host) => {
    const describe = (el: Element): string => {
      const parts: string[] = [];
      let node: Element | null = el;
      while (node && node !== host.parentElement) {
        const cls = [...node.classList].slice(0, 4).join('.');
        parts.unshift(node.tagName.toLowerCase() + (cls ? '.' + cls : ''));
        node = node.parentElement;
      }
      return parts.join(' > ');
    };
    return [host, ...host.querySelectorAll('*')]
      .filter((el) => {
        const style = getComputedStyle(el);
        return (
          (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
          el.scrollHeight > el.clientHeight &&
          (el as HTMLElement).offsetParent !== null
        );
      })
      .map((el) => {
        const html = el as HTMLElement;
        return {
          path: describe(el),
          overflowY: getComputedStyle(el).overflowY,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          scrollbarWidth: html.offsetWidth - html.clientWidth,
        };
      });
  });
}

test('Command Center rail Live pane, one transcript scroller', async ({
  electronApp,
  ui,
  mainWindow: page,
}) => {
  mkdirSync(output, { recursive: true });
  const report: Record<string, unknown> = { phase };
  await ui.mockRpc({
    'workspace:getInfo': {
      folders: ['C:\\demo-workspace'],
      root: 'C:\\demo-workspace',
      activeFolder: 'C:\\demo-workspace',
      name: 'demo-workspace',
    },
    'session:list': { sessions: [], hasMore: false },
  });
  await ui.prepare();
  await sizeForCapture(electronApp, page);
  await ui.goto('canvas');
  await page.emulateMedia({ reducedMotion: 'reduce' });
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

  await seedTranscript(ui, 40);
  const rail = center.locator('.rail');
  const scroller = rail.locator('[data-testid="chat-transcript-scroller"]');
  await expect(scroller).toBeVisible();
  await expect(scroller).toContainText('Turn 40.');
  await freezeMotion(page);

  async function capture(target: Locator, name: string): Promise<void> {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      );
    });
    await target.screenshot({
      path: join(output, `${phase}-${name}.png`),
      scale: 'css',
    });
  }

  report['railScrollers'] = await activeScrollers(rail);
  report['escapers'] = await scroller.evaluate((el) =>
    [...el.querySelectorAll('*')]
      .filter((child) => {
        const pos = getComputedStyle(child).position;
        if (pos !== 'absolute' && pos !== 'fixed') return false;
        const parent = (child as HTMLElement).offsetParent;
        return !parent || !el.contains(parent);
      })
      .slice(0, 10)
      .map((child) => {
        const box = child.getBoundingClientRect();
        return `${child.tagName.toLowerCase()}.${[...child.classList].join('.')} pos=${getComputedStyle(child).position} offsetParent=${(child as HTMLElement).offsetParent?.tagName.toLowerCase()}.${[...((child as HTMLElement).offsetParent?.classList ?? [])].slice(0, 3).join('.')} top=${Math.round(box.top)} h=${Math.round(box.height)} parent=${child.parentElement?.tagName.toLowerCase()}.${[...(child.parentElement?.classList ?? [])].join('.')}`;
      }),
  );
  // `.rail-scroll.live` is `overflow: hidden`, so `activeScrollers` never sees
  // it: hidden overflow draws no scrollbar, but it can still CLIP real
  // content. Measure it directly so a regression that makes it too short
  // fails loudly instead of passing as "one scroller, zero escapers".
  report['railLiveClip'] = await rail.locator('.rail-scroll.live').evaluate(
    (el) => ({ clientHeight: el.clientHeight, scrollHeight: el.scrollHeight }),
  );
  report['railChain'] = await scroller.evaluate((el) => {
    const chain: string[] = [];
    let node: Element | null = el;
    while (node && !node.classList.contains('rail')) {
      const style = getComputedStyle(node);
      chain.push(
        `${node.tagName.toLowerCase()}.${[...node.classList].slice(0, 3).join('.')} ` +
          `oy=${style.overflowY} client=${node.clientHeight} scroll=${node.scrollHeight}`,
      );
      node = node.parentElement;
    }
    return chain;
  });
  await setTheme(page, 'dark');
  await capture(rail, 'rail-dark');
  await setTheme(page, 'light');
  await capture(rail, 'rail-light');
  await capture(center, 'command-center-light');

  await ui.goto('chat');
  await seedTranscript(ui, 40);
  const chatScroller = page
    .locator('[data-testid="chat-transcript-scroller"]')
    .filter({ hasText: 'Turn 40.' })
    .first();
  await expect(chatScroller).toBeVisible();
  report['chatPageScrollers'] = await activeScrollers(
    page.locator('ptah-chat-view').filter({ has: chatScroller }).first(),
  );
  await setTheme(page, 'dark');
  await page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );
  await page.screenshot({
    path: join(output, `${phase}-chat-page-dark.png`),
    scale: 'css',
  });

  writeFileSync(
    join(output, `${phase}-scrollers.json`),
    JSON.stringify(report, null, 2),
  );
  // CC_SHOT_PHASE=before records the defect (two scrollers) without failing.
  if (phase === 'after') {
    const owners = (report['railScrollers'] as ScrollerReport[]).map(
      (entry) => entry.path,
    );
    expect(owners).toHaveLength(1);
    expect(owners[0]).toMatch(/chat-scroll-container$/);
    expect(report['escapers']).toEqual([]);
    // `overflow: hidden` draws no scrollbar, so an `activeScrollers` pass
    // alone would not catch the rail silently clipping the transcript.
    const railClip = report['railLiveClip'] as {
      clientHeight: number;
      scrollHeight: number;
    };
    expect(railClip.scrollHeight).toBeLessThanOrEqual(railClip.clientHeight);

    const chatOwners = (report['chatPageScrollers'] as ScrollerReport[]).map(
      (entry) => entry.path,
    );
    expect(chatOwners).toHaveLength(1);
    expect(chatOwners[0]).toMatch(/chat-scroll-container$/);
  }
});
