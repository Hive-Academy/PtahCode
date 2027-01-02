/**
 * Opt-in, real-backend Electron review of a bot as a normal chat tab; never a
 * gate. Build separately first. All data is invented; no provider call is made
 * (no message is ever sent). The launcher gives the app its own temporary home,
 * so it never reads the real Ptah state.
 *
 *   npx nx build-dev ptah-electron && npx nx copy-renderer-dev ptah-electron
 *   node scripts/verify.mjs --exec --task bot-tab-shots -- node node_modules/@playwright/test/cli.js test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts bot-tab.shot
 *
 * Scenarios, each in both themes: (a) the tab opened from "Talk to bot",
 * (b) the `/` menu, (c) the Bots page editor with "Past runs" open, (d) the tab
 * of a bot that was disabled afterwards.
 *
 * Further scenarios, each in both themes: (e) the rollover banner states (the
 * "Rolling over" phase, a failed rollover, the advice to start a new session),
 * (f) the tab of a bot archived afterwards, (g) the tab of a bot deleted
 * afterwards, (h) the phone width (390 px): the Bots page row with "Talk to
 * bot", the tab, a crowded banner and the `/` menu.
 *
 * A rollover needs a provider call, so (e) and (h) push whole conversation
 * snapshots through the same `bots:conversation-changed` channel that the
 * host uses; the tab then shows them as it shows a real push. The snapshot is
 * the one the real backend returned for `bots:open`, changed only in the field
 * under review (checked against the shared schema before it is sent).
 *
 * Scenarios with a live session, each in both themes, at 1280 px and at 390 px
 * (shot names end in `-phone`): (i) a running bot with an active run, a queued
 * run and a streamed reply, (j) an AskUserQuestion card that waits in the bot
 * tab, (k) a lane completion card between two bot messages. The snapshot gives
 * the tab an invented session id; the turn then arrives as the `chat:chunk` and
 * `ask-user-question:request` pushes that the host sends for a real turn.
 *
 * Not covered: the "Ptah needs you" row of the remote display sheet. The sheet
 * renders only in a paired browser, never in the Electron window.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Locator, Page, TestInfo } from '@playwright/test';
import {
  BotConversationSchema,
  BotsOpenResultSchema,
  BotsWriteResultSchema,
  MESSAGE_TYPES,
  laneEnvelopePeerLabel,
  parseAskUserQuestionRequest,
  parseLaneEnvelope,
  type AskUserQuestionRequest,
  type BotConversation,
  type FlatStreamEventUnion,
} from '@ptah-extension/shared';
import { z } from 'zod';
import type { RpcBridge } from '../support/rpc-bridge';
import type { UiDriver } from '../support/ui-driver';
import {
  applyTheme as theme,
  botsRpc as rpc,
  test,
  expect,
} from './bots.fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/tmp/bot-tab-screens',
);
// Measurements for the local review only; the folder is git-ignored.
const EVIDENCE_OUT = resolve(ROOT, '.ptah/tmp/bot-tab-shots');
const ACTIVE = 'Release notes writer';
const PAUSED = 'Dependency watcher';

for (const appearance of ['ptah-glass', 'ptah-glass-light'] as const) {
  const label = appearance === 'ptah-glass' ? 'dark' : 'light';

  test(`Bot tab design review ${label}`, async ({
    ui,
    mainWindow: page,
    rpcBridge,
    botsWorkspace,
  }, testInfo) => {
    test.setTimeout(280_000);
    mkdirSync(OUT, { recursive: true });
    mkdirSync(EVIDENCE_OUT, { recursive: true });
    const evidencePath = join(EVIDENCE_OUT, `bot-tab-review-${label}.json`);
    const evidence: Record<string, unknown> = {};
    const surface = page.locator('ptah-bots-page');
    const banner = page.locator('[data-test="bot-tab-banner"]');

    const settle = async (): Promise<void> => {
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
      });
      await page.mouse.move(2, 2);
    };
    const shoot = async (state: string): Promise<void> => {
      // A toast about the temporary home's missing embedding model would hide
      // the pickers; it is not part of the surface under review.
      for (const close of await page
        .getByRole('button', { name: /^(close|dismiss)/i })
        .all()) {
        if (await close.isVisible()) await close.click().catch(() => undefined);
      }
      await settle();
      evidence[`${state}-overflow`] = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      );
      await page.screenshot({
        path: join(OUT, `bot-tab-${state}-${label}.png`),
        animations: 'disabled',
      });
      writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n');
    };
    const box = async (name: string, locator: Locator): Promise<void> => {
      evidence[name] = (await locator.count())
        ? await locator.first().boundingBox()
        : null;
    };
    const create = async (name: string, instructions: string) => {
      const created = BotsWriteResultSchema.parse(
        await rpc(rpcBridge, 'bots:create', {
          schemaVersion: 2,
          definition: {
            name,
            description: 'Invented bot for the design review.',
            instructions,
            skills: [],
            runtime: { kind: 'default' },
            memoryScope: { kind: 'private' },
            toolRequirements: { allow: [], deny: [] },
            triggers: [],
            approvalRules: { mode: 'ask' },
          },
        }),
      );
      let { record } = created;
      if (!record.enabled) {
        record = BotsWriteResultSchema.parse(
          await rpc(rpcBridge, 'bots:set-enabled', {
            id: record.id,
            expectedRevision: record.revision,
            enabled: true,
          }),
        ).record;
      }
      return record;
    };
    const showBots = async (): Promise<void> => {
      await page.getByRole('tab', { name: 'Bots', exact: true }).click();
      await expect(surface).toBeVisible();
    };
    const row = (name: string): Locator =>
      surface
        .getByRole('navigation', { name: 'Bots', exact: true })
        .getByRole('button', { name: new RegExp(`^${name},`) });
    const talkFromRow = async (name: string): Promise<void> => {
      await showBots();
      await expect(row(name)).toBeVisible();
      await surface
        .getByRole('button', { name: `Talk to bot - ${name}`, exact: true })
        .click();
      await expect(banner).toBeVisible();
      await expect(page.locator('[data-test="bot-tab-name"]')).toHaveText(name);
    };

    const cdp = await page.context().newCDPSession(page);
    try {
      await ui.getObservedCalls('workspace:getInfo');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await expect
        .poll(() => page.evaluate(() => window.innerWidth))
        .toBe(1280);
      await theme(page, appearance);

      const active = await create(
        ACTIVE,
        'Write clear release notes from completed work. Ask before publishing.',
      );
      evidence['activeBotId'] = active.id;

      // (a) Open the bot as a chat tab from the Bots page row.
      await talkFromRow(ACTIVE);
      await shoot('a-tab');
      await box('edit-button', page.locator('[data-test="bot-tab-edit"]'));
      await box(
        'new-session-button',
        page.locator('[data-test="bot-tab-new-session"]'),
      );
      evidence['composerAria'] = await page
        .locator('textarea[role="combobox"]')
        .first()
        .evaluate((el: HTMLTextAreaElement) => ({
          readOnly: el.readOnly,
          placeholder: el.placeholder,
          label: el.id
            ? (document.querySelector(`label[for="${el.id}"]`)?.textContent ??
              null)
            : null,
        }));
      evidence['bannerText'] = await banner.innerText();

      // (b) The slash menu offers only /rollover.
      const composer = page.locator('textarea[role="combobox"]').first();
      await composer.click();
      await composer.pressSequentially('/');
      // Soft: a missing entry fails the review, but the other shots are taken.
      await expect
        .soft(page.getByRole('option').filter({ hasText: 'rollover' }))
        .toBeVisible({ timeout: 10_000 });
      await shoot('b-slash');
      evidence['slashOptions'] = await page
        .locator('[role="option"]')
        .allInnerTexts();
      await page.keyboard.press('Escape');
      await composer.fill('');

      // (c) The Bots page editor with "Past runs" open.
      await showBots();
      await row(ACTIVE).click();
      const editor = surface.getByRole('article');
      await expect(editor.getByRole('textbox', { name: /^Name/ })).toHaveValue(
        ACTIVE,
      );
      const past = surface.getByRole('button', {
        name: 'Past runs',
        exact: true,
      });
      await past.scrollIntoViewIfNeeded();
      await past.click();
      await expect(past).toHaveAttribute('aria-expanded', 'true');
      // The section sits under the save bar: scroll its body into the view.
      const history = surface.locator('[data-testid="bot-run-history"]');
      await expect(history).toBeVisible();
      await history.scrollIntoViewIfNeeded();
      await shoot('c-past-runs');

      // (d) A tab of a bot that is disabled afterwards.
      const paused = await create(
        PAUSED,
        'Review dependency changes and explain compatibility risks.',
      );
      // The page loads its roster on entry; leave and enter it again.
      await page.getByRole('tab', { name: 'Chat', exact: true }).click();
      await talkFromRow(PAUSED);
      await shoot('d-before-disable');
      BotsWriteResultSchema.parse(
        await rpc(rpcBridge, 'bots:set-enabled', {
          id: paused.id,
          expectedRevision: paused.revision,
          enabled: false,
        }),
      );
      await expect(page.locator('[data-test="bot-tab-state"]')).toContainText(
        'Disabled',
        { timeout: 20_000 },
      );
      await shoot('d-disabled');
      evidence['disabledBanner'] = await banner.innerText();
      evidence['disabledComposer'] = await page
        .locator('textarea[role="combobox"]')
        .first()
        .evaluate((el: HTMLTextAreaElement) => ({
          readOnly: el.readOnly,
          placeholder: el.placeholder,
        }));
    } finally {
      evidence['softErrors'] = testInfo.errors.map((error) => error.message);
      writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n');
      await cdp
        .send('Emulation.clearDeviceMetricsOverride')
        .catch(() => undefined);
      await cdp.detach().catch(() => undefined);
    }
  });
}

const rpcReply = z.object({ success: z.literal(true), data: z.unknown() });

/** Reads the conversation snapshot of a bot through the real `bots:open`. */
async function openConversation(
  rpcBridge: RpcBridge,
  botId: string,
  workspaceRoot: string,
): Promise<BotConversation> {
  const reply = rpcReply.parse(
    await rpcBridge.sendRpc('rpc', {
      type: 'rpc:call',
      payload: { method: 'bots:open', params: { botId, workspaceRoot } },
    }),
  );
  return BotsOpenResultSchema.parse(reply.data).conversation;
}

/** Pushes a snapshot like the host does after a conversation change. */
async function pushConversation(
  ui: UiDriver,
  conversation: BotConversation,
): Promise<void> {
  await ui.pushEvent({
    type: 'bots:conversation-changed',
    payload: { conversation: BotConversationSchema.parse(conversation) },
  });
}

/** An invented run of `conversation`, as the host lists it in a snapshot. */
function botRun(
  conversation: BotConversation,
  state: 'running' | 'queued',
  sequence: number,
): BotConversation['queued'][number] {
  const now = Date.now();
  return {
    id: randomUUID(),
    sequence,
    kind: 'message',
    source: 'ui',
    channel: 'tab',
    state,
    prompt: 'Summarise the changes of this week.',
    botName: conversation.botName,
    revision: conversation.currentRevision,
    config: {
      schemaVersion: 1,
      runtime: 'claude-sdk',
      providerId: 'anthropic',
      model: 'claude-sonnet-4-5-20250929',
      skills: [],
      memoryScope: { kind: 'private' },
      policy: {
        mode: 'ask',
        initialLevel: 'ask',
        allow: [],
        deny: [],
        hostDeny: [],
      },
    },
    steersRunId: null,
    sessionId: null,
    error: null,
    queuedAt: now,
    startedAt: state === 'running' ? now : null,
    endedAt: null,
  };
}

/** Pushes the events of one live session into its tab, in wire order. */
function liveSession(ui: UiDriver, tabId: string, sessionId: string) {
  let clock = Date.now();
  let revision = 0;
  const base = () => ({ id: randomUUID(), timestamp: ++clock, sessionId });
  const push = (event: FlatStreamEventUnion): Promise<void> =>
    ui.pushEvent({
      type: MESSAGE_TYPES.CHAT_CHUNK,
      payload: { tabId, sessionId, event },
    });
  const phase = (next: 'generating' | 'idle'): Promise<void> =>
    push({
      ...base(),
      eventType: 'turn_state',
      messageId: `turn-state-${sessionId}`,
      phase: next,
      revision: ++revision,
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason: next === 'idle' ? 'completed' : null,
    });
  /** A bot reply; without `complete` it stays open, as in a running turn. */
  const reply = async (
    deltas: readonly string[],
    { complete }: { readonly complete: boolean },
  ): Promise<void> => {
    const messageId = `msg_${randomUUID()}`;
    const source = 'stream' as const;
    await push({
      ...base(),
      eventType: 'message_start',
      source,
      messageId,
      role: 'assistant',
    });
    for (const delta of deltas) {
      await push({
        ...base(),
        eventType: 'text_delta',
        source,
        messageId,
        delta,
        blockIndex: 0,
      });
    }
    if (!complete) return;
    await push({
      ...base(),
      eventType: 'message_complete',
      source,
      messageId,
      stopReason: 'end_turn',
      tokenUsage: { input: 900, output: 200 },
    });
  };
  /** A lane envelope, which reaches the session as the turn of a peer. */
  const laneEnvelope = async (text: string): Promise<void> => {
    const envelope = parseLaneEnvelope(text);
    if (!envelope) throw new Error('Invalid lane envelope in the fixture');
    const messageId = randomUUID();
    const source = 'complete' as const;
    await push({
      ...base(),
      eventType: 'message_start',
      source,
      messageId,
      role: 'user',
      inboundPeer: { label: laneEnvelopePeerLabel(envelope) },
    });
    await push({
      ...base(),
      eventType: 'text_delta',
      source,
      messageId,
      delta: text,
      blockIndex: 0,
    });
    await push({
      ...base(),
      eventType: 'message_complete',
      source,
      messageId,
    });
  };
  const question = async (
    questions: AskUserQuestionRequest['questions'],
  ): Promise<string> => {
    const id = randomUUID();
    const payload = parseAskUserQuestionRequest({
      id,
      toolName: 'AskUserQuestion',
      questions,
      timestamp: Date.now(),
      timeoutAt: 0,
      sessionId,
      tabId,
    });
    if (!payload) throw new Error('Invalid question request in the fixture');
    await ui.pushEvent({
      type: MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST,
      payload,
    });
    return id;
  };
  return { phase, reply, laneEnvelope, question };
}

interface Contrast {
  readonly fg: string;
  readonly bg: string;
  readonly ratio: number;
  readonly fontSize: string;
}

/**
 * Approximate WCAG contrast of the text of `selector` (or its placeholder):
 * colours are read through a canvas, alpha layers and element opacity are
 * blended over the ancestors' backgrounds. Gradients and backdrop blur are not
 * modelled, so a ratio near a limit needs a look at the screenshot.
 */
async function contrastOf(
  page: Page,
  selector: string,
  pseudo?: '::placeholder',
): Promise<Contrast | null> {
  const target = page.locator(selector).first();
  if (!(await target.count())) return null;
  return target.evaluate((el: Element, pseudoElement: string | null) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('No canvas context');
    const rgba = (css: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    };
    const over = (
      top: [number, number, number, number],
      base: [number, number, number],
    ): [number, number, number] => [
      top[0] * top[3] + base[0] * (1 - top[3]),
      top[1] * top[3] + base[1] * (1 - top[3]),
      top[2] * top[3] + base[2] * (1 - top[3]),
    ];
    const chain: Element[] = [];
    for (let n: Element | null = el; n; n = n.parentElement) chain.push(n);
    let opacity = 1;
    for (const n of chain) opacity *= Number(getComputedStyle(n).opacity);
    let bg: [number, number, number] = [255, 255, 255];
    for (const n of [...chain].reverse()) {
      const layer = rgba(getComputedStyle(n).backgroundColor);
      if (layer[3] > 0) bg = over(layer, bg);
    }
    const style = getComputedStyle(el, pseudoElement);
    const fgRaw = rgba(style.color);
    fgRaw[3] *= opacity;
    const fg = over(fgRaw, bg);
    const lum = (c: [number, number, number]): number => {
      const [r, g, b] = c.map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const hi = Math.max(lum(fg), lum(bg));
    const lo = Math.min(lum(fg), lum(bg));
    const hex = (c: [number, number, number]): string =>
      '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
    return {
      fg: hex(fg),
      bg: hex(bg),
      ratio: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100,
      fontSize: style.fontSize,
    };
  }, pseudo ?? null);
}

/** What overflows or is clipped inside `selector` at the current width. */
async function clippingIn(page: Page, selector: string): Promise<unknown> {
  return page.evaluate((root) => {
    const scope = document.querySelector(root);
    if (!scope) return null;
    const width = window.innerWidth;
    const outside: string[] = [];
    const clipped: string[] = [];
    for (const el of Array.from(scope.querySelectorAll('*'))) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const label =
        el.getAttribute('data-test') ??
        `${el.tagName.toLowerCase()}:${(el.textContent ?? '').trim().slice(0, 24)}`;
      if (rect.right > width + 0.5 || rect.left < -0.5) outside.push(label);
      if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) {
        const overflow = getComputedStyle(el).overflowX;
        if (overflow !== 'visible') clipped.push(label);
      }
    }
    const box = scope.getBoundingClientRect();
    return {
      innerWidth: width,
      box: { x: box.x, width: box.width },
      outside,
      clipped,
    };
  }, selector);
}

/** A shot session of one test: naming, evidence, creating bots, navigation. */
function review(name: string, label: string, page: Page, rpcBridge: RpcBridge) {
  mkdirSync(OUT, { recursive: true });
  mkdirSync(EVIDENCE_OUT, { recursive: true });
  const evidencePath = join(EVIDENCE_OUT, `bot-tab-${name}-${label}.json`);
  const evidence: Record<string, unknown> = {};
  const surface = page.locator('ptah-bots-page');
  const banner = page.locator('[data-test="bot-tab-banner"]');
  const state = page.locator('[data-test="bot-tab-state"]');
  const composer = page.locator('textarea[role="combobox"]').first();

  const flush = (): void =>
    writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n');
  const shoot = async (shot: string): Promise<void> => {
    for (const close of await page
      .getByRole('button', { name: /^(close|dismiss)/i })
      .all()) {
      if (await close.isVisible()) await close.click().catch(() => undefined);
    }
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      );
    });
    await page.mouse.move(2, 2);
    evidence[`${shot}-overflow`] = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    evidence[`${shot}-clipping`] = await clippingIn(
      page,
      '[data-test="bot-tab-banner"]',
    );
    await page.screenshot({
      path: join(OUT, `bot-tab-${shot}-${label}.png`),
      animations: 'disabled',
    });
    flush();
  };
  const create = async (botName: string, instructions: string) => {
    const created = BotsWriteResultSchema.parse(
      await rpc(rpcBridge, 'bots:create', {
        schemaVersion: 2,
        definition: {
          name: botName,
          description: 'Invented bot for the design review.',
          instructions,
          skills: [],
          runtime: { kind: 'default' },
          memoryScope: { kind: 'private' },
          toolRequirements: { allow: [], deny: [] },
          triggers: [],
          approvalRules: { mode: 'ask' },
        },
      }),
    );
    let { record } = created;
    if (!record.enabled) {
      record = BotsWriteResultSchema.parse(
        await rpc(rpcBridge, 'bots:set-enabled', {
          id: record.id,
          expectedRevision: record.revision,
          enabled: true,
        }),
      ).record;
    }
    return record;
  };
  const showBots = async (): Promise<void> => {
    const tab = page.getByRole('tab', { name: 'Bots', exact: true });
    if (await tab.isVisible()) {
      await tab.click();
    } else {
      // The phone layout replaces the tab strip with the navigation drawer.
      await page.locator('[data-testid="compact-nav-menu-button"]').click();
      await page.locator('[data-testid="nav-surface-bots"]').click();
    }
    await expect(surface).toBeVisible();
  };
  const talkButton = (botName: string): Locator =>
    surface.getByRole('button', {
      name: `Talk to bot - ${botName}`,
      exact: true,
    });
  const talkFromRow = async (botName: string): Promise<void> => {
    await showBots();
    await expect(talkButton(botName)).toBeVisible();
    await talkButton(botName).click();
    await expect(banner).toBeVisible();
    await expect(page.locator('[data-test="bot-tab-name"]')).toHaveText(
      botName,
    );
  };
  /** A focus ring shows only after the keyboard was used, so press a key first. */
  const focusWithKeyboard = async (target: Locator): Promise<void> => {
    await page.keyboard.press('Shift');
    await target.focus();
    await expect(target).toBeFocused();
  };
  return {
    evidence,
    flush,
    shoot,
    create,
    showBots,
    talkButton,
    talkFromRow,
    focusWithKeyboard,
    surface,
    banner,
    state,
    composer,
  };
}

const THEMES = [
  ['ptah-glass', 'dark'],
  ['ptah-glass-light', 'light'],
] as const;

for (const [appearance, label] of THEMES) {
  // (e) rollover banner states, (f) archived bot, (g) deleted bot.
  test(`Bot tab states design review ${label}`, async ({
    ui,
    mainWindow: page,
    rpcBridge,
    botsWorkspace,
  }, testInfo) => {
    test.setTimeout(280_000);
    const r = review('states', label, page, rpcBridge);
    const cdp = await page.context().newCDPSession(page);
    try {
      await ui.getObservedCalls('workspace:getInfo');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await expect
        .poll(() => page.evaluate(() => window.innerWidth))
        .toBe(1280);
      await theme(page, appearance);

      const bot = await r.create(
        ACTIVE,
        'Write clear release notes from completed work. Ask before publishing.',
      );
      await r.talkFromRow(ACTIVE);
      const conversation = await openConversation(
        rpcBridge,
        bot.id,
        botsWorkspace,
      );
      r.evidence['conversationPhase'] = conversation.phase;
      const newSession = page.locator('[data-test="bot-tab-new-session"]');

      // (e1) The "Rolling over" phase, as the host pushes it during a rollover.
      await pushConversation(ui, { ...conversation, phase: 'rolling-over' });
      await expect(r.state).toContainText('Rolling over');
      await r.shoot('e1-rolling-over');
      r.evidence['e1-banner'] = await r.banner.innerText();
      r.evidence['e1-newSessionDisabled'] = await newSession.isDisabled();
      r.evidence['e1-newSessionTitle'] = await newSession.getAttribute('title');
      r.evidence['e1-contrast-state'] = await contrastOf(
        page,
        '[data-test="bot-tab-state"] span',
      );
      r.evidence['e1-contrast-newSession'] = await contrastOf(
        page,
        '[data-test="bot-tab-new-session"]',
      );

      // (e2) A rollover that failed: the host keeps the reason in the snapshot.
      await pushConversation(ui, {
        ...conversation,
        phase: 'idle',
        lastRolloverFailure:
          'The summary of this session could not be written.',
      });
      const failure = page.locator('[data-test="bot-tab-rollover-failure"]');
      await expect(failure).toBeVisible();
      await r.shoot('e2-rollover-failed');
      r.evidence['e2-failure'] = await failure.innerText();
      r.evidence['e2-contrast-failure'] = await contrastOf(
        page,
        '[data-test="bot-tab-rollover-failure"]',
      );

      // (e3) The advice to start a new session once the token limit is near.
      await pushConversation(ui, {
        ...conversation,
        phase: 'idle',
        rolloverPrompt: { usedTokens: 182_340, limitTokens: 200_000 },
      });
      const advice = page.locator('[data-test="bot-tab-rollover-advice"]');
      await expect(advice).toBeVisible();
      await r.shoot('e3-rollover-advice');
      r.evidence['e3-advice'] = await advice.innerText();
      r.evidence['e3-startDisabled'] = await page
        .locator('[data-test="bot-tab-rollover-start"]')
        .isDisabled();
      r.evidence['e3-contrast-advice'] = await contrastOf(
        page,
        '[data-test="bot-tab-rollover-advice"] p',
      );
      r.evidence['e3-contrast-start'] = await contrastOf(
        page,
        '[data-test="bot-tab-rollover-start"]',
      );

      // Focus rings on the banner actions and the composer.
      await r.focusWithKeyboard(page.locator('[data-test="bot-tab-edit"]'));
      await r.shoot('e4-focus-edit-bot');
      await r.focusWithKeyboard(r.composer);
      await r.shoot('e5-focus-composer');
      await pushConversation(ui, conversation);
      await expect(advice).toHaveCount(0);

      // (f) A bot archived while its tab is open.
      const archived = BotsWriteResultSchema.parse(
        await rpc(rpcBridge, 'bots:archive', {
          id: bot.id,
          expectedRevision: bot.revision,
        }),
      ).record;
      r.evidence['archivedRecord'] = {
        id: archived.id,
        revision: archived.revision,
      };
      await expect(r.state).toContainText('Archived', { timeout: 20_000 });
      await r.shoot('f-archived');
      r.evidence['f-banner'] = await r.banner.innerText();
      r.evidence['f-composer'] = await r.composer.evaluate(
        (el: HTMLTextAreaElement) => ({
          readOnly: el.readOnly,
          disabled: el.disabled,
          placeholder: el.placeholder,
          ariaLabel: el.getAttribute('aria-label'),
          ariaDescribedBy: el.getAttribute('aria-describedby'),
        }),
      );
      r.evidence['f-contrast-state'] = await contrastOf(
        page,
        '[data-test="bot-tab-state"] span',
      );
      r.evidence['f-contrast-placeholder'] = await contrastOf(
        page,
        'textarea[role="combobox"]',
        '::placeholder',
      );
      await r.focusWithKeyboard(r.composer);
      await r.shoot('f-focus-composer');

      // (g) A bot deleted while its tab is open.
      const doomed = await r.create(
        'Retired helper',
        'Answer questions about a retired process. Invented for the review.',
      );
      await page.getByRole('tab', { name: 'Chat', exact: true }).click();
      await r.talkFromRow('Retired helper');
      await r.shoot('g-before-delete');
      await rpc(rpcBridge, 'bots:delete', {
        id: doomed.id,
        expectedRevision: doomed.revision,
        retention: { memory: 'keep', history: 'keep' },
      });
      await expect(r.state).toContainText('Deleted', { timeout: 20_000 });
      await r.shoot('g-deleted');
      r.evidence['g-banner'] = await r.banner.innerText();
      r.evidence['g-composer'] = await r.composer.evaluate(
        (el: HTMLTextAreaElement) => ({
          readOnly: el.readOnly,
          disabled: el.disabled,
          placeholder: el.placeholder,
        }),
      );
      r.evidence['g-contrast-placeholder'] = await contrastOf(
        page,
        'textarea[role="combobox"]',
        '::placeholder',
      );
    } finally {
      r.evidence['softErrors'] = testInfo.errors.map((error) => error.message);
      r.flush();
      await cdp
        .send('Emulation.clearDeviceMetricsOverride')
        .catch(() => undefined);
      await cdp.detach().catch(() => undefined);
    }
  });

  // (h) The phone width.
  test(`Bot tab phone design review ${label}`, async ({
    ui,
    mainWindow: page,
    rpcBridge,
    botsWorkspace,
  }, testInfo) => {
    test.setTimeout(280_000);
    const r = review('phone', label, page, rpcBridge);
    const LONG = 'Release notes writer for the quarterly platform changelog';
    const cdp = await page.context().newCDPSession(page);
    try {
      await ui.getObservedCalls('workspace:getInfo');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await expect
        .poll(() => page.evaluate(() => window.innerWidth))
        .toBe(1280);
      await theme(page, appearance);
      const bot = await r.create(
        LONG,
        'Write clear release notes from completed work. Ask before publishing.',
      );

      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(390);

      // (h1) The Bots page row with its "Talk to bot" button.
      await r.showBots();
      await expect(r.talkButton(LONG)).toBeVisible();
      await r.shoot('h1-bots-row');
      r.evidence['h1-talkBox'] = await r.talkButton(LONG).boundingBox();
      r.evidence['h1-clipping'] = await clippingIn(page, 'ptah-bots-page');

      // (h2) The tab: banner and composer.
      await r.talkButton(LONG).click();
      await expect(r.banner).toBeVisible();
      await r.shoot('h2-tab');
      r.evidence['h2-banner'] = await r.banner.innerText();
      r.evidence['h2-boxes'] = {
        banner: await r.banner.boundingBox(),
        edit: await page.locator('[data-test="bot-tab-edit"]').boundingBox(),
        newSession: await page
          .locator('[data-test="bot-tab-new-session"]')
          .boundingBox(),
        composer: await r.composer.boundingBox(),
      };

      // (h3) A crowded banner: working, queued run, config, advice, failure.
      const conversation = await openConversation(
        rpcBridge,
        bot.id,
        botsWorkspace,
      );
      await pushConversation(ui, {
        ...conversation,
        phase: 'working',
        activeRun: botRun(conversation, 'running', 1),
        queued: [botRun(conversation, 'queued', 2)],
        rolloverPrompt: { usedTokens: 182_340, limitTokens: 200_000 },
        lastRolloverFailure:
          'The summary of this session could not be written.',
      });
      await expect(r.state).toContainText('Working');
      await expect(
        page.locator('[data-test="bot-tab-rollover-failure"]'),
      ).toBeVisible();
      await r.shoot('h3-crowded-banner');
      r.evidence['h3-banner'] = await r.banner.innerText();
      r.evidence['h3-bannerBox'] = await r.banner.boundingBox();
      await pushConversation(ui, conversation);

      // (h4) The `/` menu in the narrow composer.
      await r.composer.click();
      await r.composer.pressSequentially('/');
      await expect
        .soft(page.getByRole('option').filter({ hasText: 'rollover' }))
        .toBeVisible({ timeout: 10_000 });
      await r.shoot('h4-slash');
      r.evidence['h4-slashOptions'] = await page
        .locator('[role="option"]')
        .allInnerTexts();
      r.evidence['h4-slashBox'] = await page
        .locator('[role="listbox"]')
        .first()
        .boundingBox()
        .catch(() => null);
      await page.keyboard.press('Escape');
      await r.composer.fill('');

      // (h5) Focus rings at the phone width.
      await r.focusWithKeyboard(page.locator('[data-test="bot-tab-edit"]'));
      await r.shoot('h5-focus-edit-bot');
      await r.focusWithKeyboard(r.composer);
      await r.shoot('h6-focus-composer');
    } finally {
      r.evidence['softErrors'] = testInfo.errors.map((error) => error.message);
      r.flush();
      await cdp
        .send('Emulation.clearDeviceMetricsOverride')
        .catch(() => undefined);
      await cdp.detach().catch(() => undefined);
    }
  });
}

interface LiveBotFixtures {
  readonly ui: UiDriver;
  readonly page: Page;
  readonly rpcBridge: RpcBridge;
  readonly workspace: string;
  readonly errors: TestInfo['errors'];
}

interface LiveBot {
  readonly r: ReturnType<typeof review>;
  /** The opened snapshot, with the session id of `session`. */
  readonly conversation: BotConversation;
  readonly session: ReturnType<typeof liveSession>;
  /** The transcript of the bot tab. Other open tabs keep their own. */
  readonly transcriptSelector: string;
  readonly transcript: Locator;
}

const WIDTHS = [
  { suffix: '', width: 1280, height: 900 },
  { suffix: '-phone', width: 390, height: 844 },
] as const;

const LANE_COMPLETED = [
  '<agent-lane-completed agent-id="lane-release-check" agent="Changelog checker" cli="codex" status="completed" verdict="delivered">',
  'Lane Changelog checker finished: completed (exit code 0) after 2m 5s.',
  'Task: Check the draft release notes against the change list.',
  'Deliverables:',
  '- changelog-check.md — 812 bytes',
  'Reports sent by this lane before it ended: 0.',
  '</agent-lane-completed>',
].join('\n');

for (const [appearance, label] of THEMES) {
  for (const { suffix, width, height } of WIDTHS) {
    const at = suffix ? `${label} ${width} px` : label;

    /** Opens the tab of a new bot and gives it a live, invented session. */
    const withLiveBot = async (
      name: string,
      { ui, page, rpcBridge, workspace, errors }: LiveBotFixtures,
      run: (live: LiveBot) => Promise<void>,
    ): Promise<void> => {
      const r = review(`${name}${suffix}`, label, page, rpcBridge);
      const cdp = await page.context().newCDPSession(page);
      const resize = async (w: number, h: number): Promise<void> => {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: w,
          height: h,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(w);
      };
      try {
        await ui.getObservedCalls('workspace:getInfo');
        await resize(1280, 900);
        await theme(page, appearance);
        const bot = await r.create(
          ACTIVE,
          'Write clear release notes from completed work. Ask before publishing.',
        );
        if (width !== 1280) await resize(width, height);
        await r.talkFromRow(ACTIVE);
        const opened = await openConversation(rpcBridge, bot.id, workspace);
        const link = opened.activeLink;
        if (!link) throw new Error('The bot conversation has no active link');
        const sessionId = randomUUID();
        const conversation: BotConversation = {
          ...opened,
          activeLink: { ...link, sessionId },
        };
        const transcriptSelector = `ptah-chat-transcript[data-tab-id="${link.tabId}"]`;
        await run({
          r,
          conversation,
          session: liveSession(ui, link.tabId, sessionId),
          transcriptSelector,
          transcript: page.locator(transcriptSelector),
        });
      } finally {
        r.evidence['softErrors'] = errors.map((error) => error.message);
        r.flush();
        await cdp
          .send('Emulation.clearDeviceMetricsOverride')
          .catch(() => undefined);
        await cdp.detach().catch(() => undefined);
      }
    };

    // (i) A running bot: an active run, a queued run and a reply that streams.
    test(`Bot tab running design review ${at}`, async ({
      ui,
      mainWindow: page,
      rpcBridge,
      botsWorkspace: workspace,
    }, { errors }) => {
      test.setTimeout(280_000);
      await withLiveBot(
        'running',
        { ui, page, rpcBridge, workspace, errors },
        async ({
          r,
          conversation,
          session,
          transcript,
          transcriptSelector,
        }) => {
          await pushConversation(ui, {
            ...conversation,
            phase: 'working',
            activeRun: botRun(conversation, 'running', 1),
            queued: [botRun(conversation, 'queued', 2)],
          });
          await session.phase('generating');
          await session.reply(
            [
              'I read the changes of this week. ',
              'Here is the first part of the draft:\n\n',
              '- **Search** finds a document by its heading.\n',
              '- **Export** keeps the column order of the table.\n\n',
              'I now check the remaining changes',
            ],
            { complete: false },
          );
          await expect(r.state).toContainText('Working');
          await expect(transcript).toContainText(
            'I now check the remaining changes',
          );
          await r.shoot(`i-running${suffix}`);
          r.evidence['i-banner'] = await r.banner.innerText();
          r.evidence['i-bannerBox'] = await r.banner.boundingBox();
          r.evidence['i-transcript-clipping'] = await clippingIn(
            page,
            transcriptSelector,
          );
        },
      );
    });

    // (j) A question of the bot that waits for the user.
    test(`Bot tab question design review ${at}`, async ({
      ui,
      mainWindow: page,
      rpcBridge,
      botsWorkspace: workspace,
    }, { errors }) => {
      test.setTimeout(280_000);
      await withLiveBot(
        'question',
        { ui, page, rpcBridge, workspace, errors },
        async ({ r, conversation, session, transcript }) => {
          await pushConversation(ui, {
            ...conversation,
            phase: 'working',
            activeRun: botRun(conversation, 'running', 1),
          });
          await session.phase('generating');
          await session.reply(
            ['The draft is ready. I need one decision before I finish it.'],
            { complete: true },
          );
          const id = await session.question([
            {
              question: 'Which release channel are these notes for?',
              header: 'Channel',
              multiSelect: false,
              options: [
                {
                  label: 'Stable',
                  description: 'Short notes for all users.',
                },
                {
                  label: 'Beta',
                  description: 'Longer notes with the known limits.',
                },
              ],
            },
          ]);
          const card = page.locator(
            `ptah-question-card[data-request-id="${id}"]`,
          );
          await expect(card).toBeVisible();
          await expect(card).toContainText('Which release channel');
          await expect(transcript).toContainText('The draft is ready.');
          await card.scrollIntoViewIfNeeded();
          await r.shoot(`j-question${suffix}`);
          r.evidence['j-banner'] = await r.banner.innerText();
          r.evidence['j-cardBox'] = await card.boundingBox();
          r.evidence['j-card-clipping'] = await clippingIn(
            page,
            'ptah-question-card',
          );
        },
      );
    });

    // (k) A lane completion between two bot messages.
    test(`Bot tab lane design review ${at}`, async ({
      ui,
      mainWindow: page,
      rpcBridge,
      botsWorkspace: workspace,
    }, { errors }) => {
      test.setTimeout(280_000);
      await withLiveBot(
        'lane',
        { ui, page, rpcBridge, workspace, errors },
        async ({ r, conversation, session, transcript }) => {
          await pushConversation(ui, conversation);
          await session.phase('generating');
          await session.reply(
            [
              'The draft is ready. I started a lane that checks it against the change list.',
            ],
            { complete: true },
          );
          await session.phase('idle');
          // The completion of the lane starts the next turn of the session.
          await session.phase('generating');
          await session.laneEnvelope(LANE_COMPLETED);
          await session.reply(
            ['The check found no missing change. The notes are complete.'],
            { complete: true },
          );
          await session.phase('idle');

          const card = transcript.locator('[data-testid="lane-event"]');
          await expect(card).toHaveCount(1);
          await expect(card).toContainText('Changelog checker');
          await expect(transcript).toContainText('I started a lane');
          await expect(transcript).toContainText('The notes are complete.');
          await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
          await r.shoot(`k-lane${suffix}`);
          r.evidence['k-card'] = await card.innerText();
          r.evidence['k-cardBox'] = await card.boundingBox();
          r.evidence['k-card-clipping'] = await clippingIn(
            page,
            '[data-testid="lane-event"]',
          );
        },
      );
    });
  }
}
