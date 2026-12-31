/**
 * Opt-in Electron review of the bot draft review card; never a gate.
 * A replayed chat holds one `ptah_bot_propose` call; `bots:draft-get` is
 * answered from a main-process mock. All data is invented. Build first.
 * The launcher gives the app its own temporary home, so it never reads the
 * real Ptah state.
 *
 *   node scripts/verify.mjs --exec --task bot-draft-card-shots -- node node_modules/@playwright/test/cli.js test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts bot-draft-card.shot
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ElectronApplication, Locator } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { applyTheme, botsRpc, test as botsTest } from './bots.fixtures';
import {
  openSessionFromList,
  prepareCanvasWithSessions,
  type GeneratedEvent,
  type SessionFixture,
} from '../support/perf-session-fixture';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/specs/TASK_2026_2697_e736/screens',
);

const DRAFT_ID = 'draft-visual-0001';
// A zero-width space and a right-to-left override inside the instructions.
const INSTRUCTIONS = [
  'You review pull requests for the release notes.',
  'Read the diff and the linked issue.',
  'Write two short sentences for each change, in plain words.',
  'Never edit files. Never run commands that change the repository.\u200B',
  'Ask the user when a change has no linked issue.\u202E',
].join('\n');

const DRAFT = {
  draftId: DRAFT_ID,
  draftRevision: 1,
  proposedHash: 'a'.repeat(64),
  status: 'pending-review',
  operation: 'create',
  surface: 'chat',
  workspaceLabel: 'ptah-e2e-ws',
  proposer: { sessionKind: 'top-level', sessionTitle: 'Release notes bot' },
  proposed: {
    name: 'Release notes writer',
    description: 'Writes release notes from merged pull requests.',
    whyBot:
      'You asked for release notes after every merge. A bot can do this each time.',
    instructions: INSTRUCTIONS,
    scope: 'workspace',
    runtime: { kind: 'default' },
    skills: [],
    toolRequirements: { allow: ['Read', 'Grep'], deny: ['Bash'] },
    memory: 'private',
    approvalMode: 'ask',
    triggerNotes: [],
  },
  changedFields: [],
  hints: [
    {
      code: 'link',
      field: 'instructions',
      line: 2,
      detail: 'The text mentions a linked issue.',
    },
  ],
  hiddenCharacters: [
    { field: 'instructions', codePoint: 'U+200B', count: 1 },
    { field: 'instructions', codePoint: 'U+202E', count: 1 },
  ],
  diagnostics: [],
  suggested: {},
  createdAt: Date.now(),
  updatedAt: Date.now(),
  expiresAt: Date.now() + 72 * 60 * 60 * 1000,
};

interface CardCall {
  /** `null` is a proposal that failed before a draft existed. */
  draftId: string | null;
}

function makeSession(
  calls: readonly CardCall[] = [{ draftId: DRAFT_ID }],
  name = 'Release notes bot',
): SessionFixture {
  const id = randomUUID();
  const base = Date.now() - 60_000;
  const marker = 'E2E_BOT_DRAFT';
  const events: (GeneratedEvent & Record<string, unknown>)[] = [];
  const push = (at: number, event: Record<string, unknown>): void => {
    events.push({
      id: `${id}-${events.length}`,
      timestamp: at,
      sessionId: id,
      source: 'history',
      ...event,
    } as GeneratedEvent & Record<string, unknown>);
  };
  push(base, { eventType: 'message_start', messageId: 'u', role: 'user' });
  push(base + 1, {
    eventType: 'text_delta',
    messageId: 'u',
    blockIndex: 0,
    delta: 'Make me a bot that writes release notes',
  });
  push(base + 1_000, {
    eventType: 'message_start',
    messageId: 'a',
    role: 'assistant',
  });
  calls.forEach((call, index) => {
    push(base + 1_100 + index * 2, {
      eventType: 'tool_start',
      messageId: 'a',
      toolCallId: `tc-bot-${index}`,
      toolName: 'mcp__ptah__ptah_bot_propose',
      isTaskTool: false,
      toolInput: { draft: DRAFT.proposed },
    });
    push(base + 1_101 + index * 2, {
      eventType: 'tool_result',
      messageId: 'a',
      toolCallId: `tc-bot-${index}`,
      output: call.draftId
        ? JSON.stringify({
            draftId: call.draftId,
            status: 'pending-review',
            draftRevision: 1,
            expiresAt: new Date(DRAFT.expiresAt).toISOString(),
            diagnostics: [],
            message: 'Ptah shows this draft to the user in a review card.',
          })
        : 'INVALID_PARAMS: instructions must be at most 16000 characters.',
      isError: !call.draftId,
    });
  });
  push(base + 1_900, {
    eventType: 'text_delta',
    messageId: 'a',
    blockIndex: 0,
    delta: `${marker}\n\nI wrote a draft. Review it in the card above.`,
  });
  push(base + 2_000, {
    eventType: 'message_complete',
    messageId: 'a',
    stopReason: 'end_turn',
    tokenUsage: { input: 900, output: 200 },
  });
  return {
    id,
    name,
    marker,
    events,
    actualCount: events.length,
    paging: {
      tail: { events: [], olderCursor: null, resumableSubagents: [] },
      olderPages: {},
    },
  };
}

test('captures the bot draft review card in both themes', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(290_000);
  mkdirSync(OUT, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 2600,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const session = makeSession();
  await ui.mockRpc({ 'bots:draft-get': { draft: DRAFT } });
  await ui.prepare();
  await prepareCanvasWithSessions(ui, [session], { supportsPaging: false });
  await openSessionFromList(page, session.name);

  // The tool call sits behind the collapsed "Worked" summary of the turn.
  await page.getByRole('button', { name: /^Worked, 1 tool/ }).click();
  const card = page.locator('ptah-bot-draft-card').first();
  await expect(card).toBeVisible();
  await expect(card).toContainText('Release notes writer');

  const shoot = async (name: string): Promise<void> => {
    await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.mouse.move(2, 2);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((done) => setTimeout(done, 500));
    });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    console.log(`${name} overflow=${overflow}`);
    await card.screenshot({
      path: join(OUT, `${name}.png`),
      animations: 'disabled',
    });
  };

  for (const theme of ['dark', 'light'] as const) {
    await applyTheme(
      page,
      theme === 'dark' ? 'ptah-glass' : 'ptah-glass-light',
    );
    await shoot(`bot-draft-card-${theme}-initial`);
    // Read the whole text and open Details: the create buttons then unlock.
    const full = card.getByRole('button', { name: /Show full text/ });
    if (await full.isVisible()) await full.click();
    const details = card.getByRole('button', { name: /^Details/ });
    if (await details.isVisible()) await details.click();
    await shoot(`bot-draft-card-${theme}-expanded`);
    // Collapse again so the second theme starts from the same state.
    const less = card.getByRole('button', { name: /Hide full text|Show less/ });
    if (await less.isVisible()) await less.click();
    if (await details.isVisible()) await details.click();
  }
});

// ---------------------------------------------------------------------------
// Every state, both themes, normal and minimum window width.
// ---------------------------------------------------------------------------

const WIDTHS = [1440, 800] as const;
const THEMES = ['ptah-glass', 'ptah-glass-light'] as const;

const LONG_URL = `https://example.test/${'releases-and-changelog-entries/'.repeat(6)}index.html?ref=${'a'.repeat(60)}`;
const ARABIC =
  'اقرأ جميع طلبات الدمج ثم اكتب ملاحظات الإصدار بلغة واضحة وبسيطة دون تعديل أي ملف في المستودع.';

function view(
  draftId: string,
  patch: Record<string, unknown> = {},
  proposed: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...DRAFT,
    draftId,
    hints: [],
    hiddenCharacters: [],
    ...patch,
    proposed: {
      ...DRAFT.proposed,
      instructions: 'Read the diff.\nWrite two short sentences.',
      ...proposed,
    },
  };
}

const SAVED = {
  ...DRAFT.proposed,
  name: 'Release notes writer',
  instructions: 'You review pull requests.\nRead the diff.\nAsk when unsure.',
  description: 'Drafts release notes.',
  toolRequirements: { allow: ['Read'], deny: ['Bash', 'Write'] },
  memory: 'private',
  approvalMode: 'ask',
  scope: 'workspace',
};

const RESULT = { botId: 'bot-visual-0001', revision: 1, enabled: false };

function views(): Record<string, Record<string, unknown>> {
  const list = [
    view(
      'd-pending',
      {
        hiddenCharacters: DRAFT.hiddenCharacters,
        hints: DRAFT.hints,
      },
      { instructions: INSTRUCTIONS },
    ),
    view(
      'd-long',
      {
        hiddenCharacters: [
          { field: 'name', codePoint: 'U+200B', count: 1 },
          { field: 'description', codePoint: 'U+202E', count: 1 },
          { field: 'instructions', codePoint: 'U+2066', count: 1 },
        ],
      },
      {
        name: 'كاتب ملاحظات الإصدار\u200B ReleaseNotesWriterWithAVeryLongName',
        description: `${ARABIC}\u202E ${LONG_URL}`,
        whyBot: `${ARABIC} ${'W'.repeat(120)}`,
        instructions: [
          ARABIC,
          LONG_URL,
          'X'.repeat(220),
          'Mixed: افتح الملف README.md ثم اقرأه.\u2066',
          ...Array.from({ length: 30 }, (_, i) => `${i + 5}. ${ARABIC}`),
        ].join('\n'),
        toolRequirements: {
          allow: [
            'Read',
            'Grep',
            'Glob',
            'WebFetch',
            'mcp__ptah__ptah_code_search_symbols',
            'mcp__a_very_long_server_name__an_even_longer_tool_name_without_spaces_at_all',
          ],
          deny: ['Bash', 'Write', 'Edit'],
        },
        skills: ['release-notes', 'technical-content-writer'],
        triggerNotes: ['Every Friday at 17:00, ' + ARABIC],
      },
    ),
    view(
      'd-update',
      {
        operation: 'update',
        rationale: 'The bot needs to edit the changelog file itself.',
        changedFields: [
          'instructions',
          'description',
          'toolRequirements',
          'memory',
          'approvalMode',
        ],
        suggested: { approvalMode: 'auto', memory: 'workspace' },
        target: {
          botId: 'bot-visual-0001',
          baseRevision: 3,
          current: SAVED,
          enabled: true,
        },
      },
      {
        instructions:
          'You review pull requests.\nRead the diff and the linked issue.\nAsk when unsure.\nWrite the changelog.',
        toolRequirements: { allow: ['Read', 'Edit', 'Bash'], deny: [] },
        memory: 'workspace',
        approvalMode: 'auto',
      },
    ),
    view('d-suggest', {
      suggested: { approvalMode: 'auto', memory: 'workspace', scope: 'user' },
    }),
    view(
      'd-blocked',
      {
        diagnostics: [
          {
            code: 'DUPLICATE_NAME',
            field: 'name',
            severity: 'error',
            message: 'A bot with this name exists.',
          },
          {
            code: 'SKILL_UNRESOLVED',
            field: 'skills',
            severity: 'error',
            message: 'Skill missing-skill is not installed.',
          },
          {
            code: 'MODEL_UNRESOLVED',
            field: 'runtime.model',
            severity: 'warning',
            message: 'The model example-model-9 is not available here.',
          },
          {
            code: 'TOOL_UNRESOLVED',
            field: 'toolRequirements',
            severity: 'warning',
            message:
              'Ptah cannot check the tool mcp__gone__tool. Check the name before you allow it.',
          },
          {
            code: 'CATALOG_UNAVAILABLE',
            severity: 'error',
            message: 'The catalog could not be read.',
          },
        ],
      },
      {
        skills: ['missing-skill'],
        runtime: { kind: 'main', model: 'example-model-9' },
        toolRequirements: { allow: ['Read', 'mcp__gone__tool'], deny: [] },
      },
    ),
    view('d-accept'),
    view('d-reject'),
    view('d-created-off', { status: 'created', result: RESULT }),
    view('d-created-on', {
      status: 'created',
      result: { ...RESULT, enabled: true },
    }),
    view('d-updated', {
      status: 'updated',
      operation: 'update',
      result: { ...RESULT, revision: 4 },
      target: {
        botId: 'bot-visual-0001',
        baseRevision: 3,
        current: SAVED,
        enabled: false,
      },
    }),
    view('d-rejected', { status: 'rejected' }),
    view('d-expired', { status: 'expired', expiresAt: Date.now() - 1000 }),
    view('d-superseded', { status: 'superseded', supersededBy: 'd-pending' }),
  ];
  return Object.fromEntries(list.map((v) => [v['draftId'] as string, v]));
}

/** Draft RPCs get real success and error-code envelopes; the rest passes on. */
async function installDraftDispatcher(
  app: ElectronApplication,
  drafts: Record<string, unknown>,
): Promise<void> {
  await app.evaluate(({ ipcMain }, seed) => {
    const state = globalThis as typeof globalThis & {
      draftFail?: Record<string, { error: string; errorCode?: string }>;
    };
    state.draftFail = {
      'bots:draft-get:d-loadfail': {
        error: 'Draft storage is not available.',
        errorCode: 'PERSISTENCE_UNAVAILABLE',
      },
    };
    const prev = ipcMain.listeners('rpc');
    ipcMain.removeAllListeners('rpc');
    ipcMain.on('rpc', (event, message: unknown) => {
      const wrapped = message as { payload?: Record<string, unknown> };
      const body = (wrapped.payload ??
        (message as Record<string, unknown>)) as Record<string, unknown>;
      const method = String(body['method'] ?? '');
      if (!method.startsWith('bots:draft-')) {
        for (const listener of prev) listener.call(ipcMain, event, message);
        return;
      }
      const params = body['params'] as Record<string, unknown>;
      const draftId = String(params['draftId']);
      const draft = (seed as Record<string, Record<string, unknown>>)[draftId];
      const reply = (extra: Record<string, unknown>) =>
        event.sender.send('to-renderer', {
          type: 'rpc:response',
          correlationId: body['correlationId'] ?? body['requestId'],
          ...extra,
        });
      const fail = state.draftFail?.[`${method}:${draftId}`];
      if (fail) return reply({ success: false, ...fail });
      const ok = (data: unknown) => reply({ success: true, data });
      if (method === 'bots:draft-get') return ok({ draft });
      if (method === 'bots:draft-check-name') return ok({ available: true });
      if (method === 'bots:draft-reject') return ok({ status: 'rejected' });
      if (method === 'bots:draft-accept') {
        return ok({
          status: 'created',
          botId: 'bot-visual-0001',
          revision: 1,
          enabled: Boolean(params['enableAfterCreate']),
        });
      }
      return reply({ success: false, error: 'Not mocked.' });
    });
  }, drafts);
}

async function setFail(
  app: ElectronApplication,
  key: string,
  value: { error: string; errorCode?: string } | null,
): Promise<void> {
  await app.evaluate(
    (_e, input) => {
      const state = globalThis as typeof globalThis & {
        draftFail?: Record<string, unknown>;
      };
      const map = (state.draftFail ??= {});
      if (input.value) map[input.key] = input.value;
      else delete map[input.key];
    },
    { key, value },
  );
}

/** Clipping, overflow, small targets and text contrast inside one card. */
function measure(el: Element): {
  width: number;
  overflowing: string[];
  lowContrast: string[];
  buttons: string[];
} {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const paint = (colors: string[]): number[] => {
    ctx.clearRect(0, 0, 1, 1);
    for (const color of colors) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
    }
    return Array.from(ctx.getImageData(0, 0, 1, 1).data);
  };
  const lum = (rgb: number[]) => {
    const [r, g, b] = rgb.slice(0, 3).map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const card = el.querySelector('article') ?? el;
  const box = card.getBoundingClientRect();
  const overflowing: string[] = [];
  const lowContrast = new Set<string>();
  const buttons: string[] = [];
  for (const node of Array.from(card.querySelectorAll<HTMLElement>('*'))) {
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const style = getComputedStyle(node);
    const label = `${node.tagName.toLowerCase()}.${node.getAttribute('class') ?? ''} "${(node.textContent ?? '').trim().slice(0, 40)}"`;
    const scrolls = /(auto|scroll)/.test(style.overflowX);
    if (rect.right > box.right + 1 && !node.closest('.bd-scroll'))
      overflowing.push(
        `past-card ${Math.round(rect.right - box.right)}px ${label}`,
      );
    else if (
      !scrolls &&
      node.clientWidth > 1 &&
      node.scrollWidth > node.clientWidth + 1 &&
      !['INPUT', 'SELECT', 'TEXTAREA', 'svg'].includes(node.tagName)
    )
      overflowing.push(
        `inner ${node.scrollWidth - node.clientWidth}px ${label}`,
      );
    else if (scrolls && node.scrollWidth > node.clientWidth + 1)
      overflowing.push(
        `h-scroll ${node.scrollWidth - node.clientWidth}px ${label}`,
      );
    if (node.tagName === 'BUTTON')
      buttons.push(
        `${(node.textContent ?? '').trim()} ${Math.round(rect.width)}x${Math.round(rect.height)}${(node as HTMLButtonElement).disabled ? ' disabled' : ''}`,
      );
    const ownText = Array.from(node.childNodes).some(
      (c) => c.nodeType === 3 && (c.textContent ?? '').trim(),
    );
    if (!ownText || node.closest('button:disabled')) continue;
    const layers: string[] = [];
    for (let n: Element | null = node; n; n = n.parentElement)
      layers.unshift(getComputedStyle(n).backgroundColor);
    const bg = paint([
      getComputedStyle(document.body).backgroundColor,
      ...layers,
    ]);
    const fg = paint([`rgb(${bg[0]} ${bg[1]} ${bg[2]})`, style.color]);
    const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x);
    const ratio = (hi + 0.05) / (lo + 0.05);
    if (ratio < 4.5)
      lowContrast.add(`${ratio.toFixed(2)} ${style.fontSize} ${label}`);
  }
  return {
    width: Math.round(box.width),
    overflowing: overflowing.slice(0, 12),
    lowContrast: [...lowContrast].slice(0, 20),
    buttons,
  };
}

botsTest(
  'captures every bot draft card state at both widths',
  async ({ ui, electronApp, mainWindow: page, rpcBridge, botsWorkspace }) => {
    botsTest.setTimeout(900_000);
    mkdirSync(OUT, { recursive: true });
    const report: Record<string, unknown> = {};
    const save = () =>
      writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
    const cdp = await page.context().newCDPSession(page);
    const resize = async (width: number, height = 2600) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await expect
        .poll(() => page.evaluate(() => window.innerWidth))
        .toBe(width);
    };
    const settle = () =>
      page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((done) => setTimeout(done, 350));
      });
    await resize(1440);

    // A real saved bot, so "Open in Bots" lands on a real page.
    const created = (await botsRpc(rpcBridge, 'bots:create', {
      schemaVersion: 2,
      definition: {
        name: 'Release notes writer',
        description: 'Writes release notes from merged pull requests.',
        instructions: 'Read the diff. Write two short sentences.',
        scope: { kind: 'workspace', workspaceRoot: botsWorkspace },
        skills: [],
        runtime: { kind: 'default' },
        memoryScope: { kind: 'private' },
        toolRequirements: { allow: ['Read'], deny: ['Bash'] },
        triggers: [],
        approvalRules: { mode: 'ask' },
      },
    })) as Record<string, unknown>;
    report['createdBotKeys'] = Object.keys(created);
    const botId = JSON.stringify(created).match(/"(?:id|botId)":"([^"]+)"/)![1];

    const drafts = views();
    for (const draft of Object.values(drafts)) {
      const result = draft['result'] as Record<string, unknown> | undefined;
      if (result) draft['result'] = { ...result, botId };
    }
    const ids = [...Object.keys(drafts), 'd-loadfail'];
    const session = makeSession(
      [...ids.map((draftId) => ({ draftId })), { draftId: null }],
      'Bot draft states',
    );
    await installDraftDispatcher(electronApp, drafts);
    await prepareCanvasWithSessions(ui, [session], { supportsPaging: false });
    await openSessionFromList(page, session.name);
    await page.getByRole('button', { name: /^Worked, \d+ tool/ }).click();

    const byId = (id: string) =>
      page.locator(`ptah-bot-draft-card:has([data-bot-draft-id="${id}"])`);
    await expect(byId('d-superseded')).toContainText('Replaced');

    const matrix = async (name: string, card: Locator) => {
      for (const theme of THEMES) {
        await resize(1440);
        await applyTheme(page, theme);
        for (const width of WIDTHS) {
          await resize(width);
          await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
          await page.mouse.move(2, 2);
          await settle();
          const key = `${name}-${theme === 'ptah-glass' ? 'dark' : 'light'}-${width}`;
          report[key] = {
            pageOverflow: await page.evaluate(
              () => document.documentElement.scrollWidth - window.innerWidth,
            ),
            ...(await card.evaluate(measure)),
          };
          await card.screenshot({
            path: join(OUT, `${key}.png`),
            animations: 'disabled',
          });
        }
      }
      await resize(1440);
      save();
    };
    const expand = async (card: Locator) => {
      const full = card.getByRole('button', { name: /Show full text/ });
      if (await full.isVisible()) await full.click();
      const details = card.getByRole('button', { name: /^Details/ });
      if ((await details.getAttribute('aria-expanded')) !== 'true')
        await details.click();
    };

    for (const id of [
      'd-created-off',
      'd-created-on',
      'd-updated',
      'd-rejected',
      'd-expired',
      'd-superseded',
      'd-loadfail',
    ]) {
      const card =
        id === 'd-loadfail'
          ? page
              .locator('ptah-bot-draft-card')
              .filter({ hasText: 'Could not load draft' })
          : byId(id);
      await matrix(id, card);
    }
    await matrix(
      'd-toolfail',
      page
        .locator('ptah-bot-draft-card')
        .filter({ hasText: 'Bot draft failed' }),
    );
    for (const id of [
      'd-pending',
      'd-long',
      'd-update',
      'd-suggest',
      'd-blocked',
    ]) {
      await matrix(`${id}-initial`, byId(id));
      await expand(byId(id));
      await matrix(`${id}-expanded`, byId(id));
    }

    // Accept blocked by desktop control, then a generic failure, then success.
    const accept = byId('d-accept');
    const turnOn = accept.getByRole('button', { name: 'Create and turn on' });
    const createOnly = accept.getByRole('button', {
      name: 'Create bot',
      exact: true,
    });
    report['before-read'] = {
      createDisabled: await createOnly.isDisabled(),
      turnOnDisabled: await turnOn.isDisabled(),
    };
    await expand(accept);
    report['after-read'] = {
      createClass: await createOnly.getAttribute('class'),
      turnOnClass: await turnOn.getAttribute('class'),
      focused: await page.evaluate(() =>
        document.activeElement?.textContent?.trim().slice(0, 40),
      ),
    };

    // Keyboard order and visible focus, starting at the Details button.
    for (const theme of THEMES) {
      await resize(1440);
      await applyTheme(page, theme);
      for (const width of WIDTHS) {
        await resize(width, width === 800 ? 700 : 900);
        const mode = `${theme === 'ptah-glass' ? 'dark' : 'light'}-${width}`;
        const details = accept.getByRole('button', { name: /^Details/ });
        await details.focus();
        await page.keyboard.press('Shift+Tab');
        const stops: unknown[] = [];
        for (let i = 0; i < 16; i++) {
          await page.keyboard.press('Tab');
          await settle();
          const stop = await accept.evaluate((host) => {
            const el = document.activeElement as HTMLElement;
            if (!host.contains(el)) return null;
            const s = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            const top = document.elementFromPoint(
              r.x + r.width / 2,
              r.y + r.height / 2,
            );
            return {
              name: (el.getAttribute('aria-label') || el.textContent || el.id)
                .trim()
                .slice(0, 50),
              tag: el.tagName,
              outline: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`,
              shadow: s.boxShadow.slice(0, 80),
              obscured: !(top === el || el.contains(top)),
            };
          });
          if (!stop) break;
          stops.push(stop);
          if (stop.tag === 'BUTTON') {
            const box = await page.evaluate(() => {
              const r = document.activeElement!.getBoundingClientRect();
              return { x: r.x, y: r.y, width: r.width, height: r.height };
            });
            await page.screenshot({
              path: join(
                OUT,
                `focus-${mode}-${String(i).padStart(2, '0')}.png`,
              ),
              clip: {
                x: Math.max(0, box.x - 120),
                y: Math.max(0, box.y - 24),
                width: Math.min(
                  width - Math.max(0, box.x - 120),
                  box.width + 240,
                ),
                height: box.height + 48,
              },
            });
          }
        }
        report[`focus-${mode}`] = stops;
      }
    }
    await resize(1440);

    await setFail(electronApp, 'bots:draft-accept:d-accept', {
      error: 'An agent controls this desktop.',
      errorCode: 'DESKTOP_CONTROL_ACTIVE',
    });
    await turnOn.click();
    await expect(accept).toContainText('An agent controls this desktop');
    await matrix('d-accept-desktop-control', accept);
    await setFail(electronApp, 'bots:draft-accept:d-accept', {
      error: 'Ptah could not write the bot. Try again.',
      errorCode: 'PERSISTENCE_UNAVAILABLE',
    });
    await createOnly.click();
    await expect(accept).toContainText('Create failed');
    await settle();
    report['after-fail-focus'] = await page.evaluate(() =>
      document.activeElement?.textContent?.trim().slice(0, 40),
    );
    await matrix('d-accept-error', accept);

    const rejected = byId('d-reject');
    await rejected.getByRole('button', { name: 'Reject' }).click();
    await expect(rejected).toContainText(/Rejected/);
    report['after-reject-focus'] = await page.evaluate(
      () => document.activeElement?.tagName,
    );
    await matrix('d-reject-after', rejected);

    await setFail(electronApp, 'bots:draft-accept:d-accept', null);
    await createOnly.click();
    await expect(accept).toContainText('is off');
    report['after-accept-focus'] = await page.evaluate(
      () => document.activeElement?.tagName,
    );
    await matrix('d-accept-after', accept);

    await byId('d-superseded')
      .getByRole('button', { name: 'Go to the newer draft' })
      .click();
    await settle();
    report['newer-draft-focus'] = await page.evaluate(() => ({
      tag: document.activeElement?.tagName,
      inside: document.activeElement
        ?.closest('[data-bot-draft-id]')
        ?.getAttribute('data-bot-draft-id'),
    }));
    save();

    // The Bots page opened from the card.
    const offCard = byId('d-created-off');
    for (const [label, button] of [
      ['open', 'Open in Bots'],
      ['talk', 'Talk to bot'],
    ] as const) {
      const source = label === 'open' ? offCard : byId('d-created-on');
      for (const theme of THEMES) {
        for (const width of WIDTHS) {
          await resize(1440);
          await page.getByRole('tab', { name: 'Chat', exact: true }).click();
          await applyTheme(page, theme);
          await resize(width, width === 800 ? 700 : 900);
          if (!(await source.isVisible())) {
            const worked = page.getByRole('button', {
              name: /^Worked, \d+ tool/,
            });
            if ((await worked.getAttribute('aria-expanded')) !== 'true')
              await worked.click();
          }
          await source.getByRole('button', { name: button }).click();
          await expect(page.locator('ptah-bots-page')).toBeVisible();
          await settle();
          await settle();
          const key = `bots-${label}-${theme === 'ptah-glass' ? 'dark' : 'light'}-${width}`;
          report[key] = {
            pageOverflow: await page.evaluate(
              () => document.documentElement.scrollWidth - window.innerWidth,
            ),
            text: (await page.locator('ptah-bots-page').innerText()).slice(
              0,
              600,
            ),
          };
          await page.screenshot({
            path: join(OUT, `${key}.png`),
            animations: 'disabled',
          });
          save();
        }
      }
    }
  },
);

botsTest(
  'probes what the user sees right after a failed accept',
  async ({ ui, electronApp, mainWindow: page }) => {
    botsTest.setTimeout(290_000);
    mkdirSync(OUT, { recursive: true });
    const cdp = await page.context().newCDPSession(page);
    const session = makeSession([{ draftId: 'd-accept' }], 'Bot draft probe');
    await installDraftDispatcher(electronApp, views());
    await prepareCanvasWithSessions(ui, [session], { supportsPaging: false });
    await openSessionFromList(page, session.name);
    await page.getByRole('button', { name: /^Worked, 1 tool/ }).click();
    const card = page.locator('ptah-bot-draft-card');
    await card.getByRole('button', { name: /Show full text/ }).click();
    await card.getByRole('button', { name: /^Details/ }).click();
    const report: Record<string, unknown> = {};
    for (const [width, height] of [
      [1440, 900],
      [800, 600],
    ]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
      for (const [name, errorCode, text] of [
        ['desktop', 'DESKTOP_CONTROL_ACTIVE', 'An agent controls this desktop'],
        ['error', 'PERSISTENCE_UNAVAILABLE', 'Create failed'],
      ]) {
        await setFail(electronApp, 'bots:draft-accept:d-accept', {
          error: 'Ptah could not write the bot. Try again.',
          errorCode,
        });
        const button = card.getByRole('button', {
          name: 'Create and turn on',
        });
        await button.scrollIntoViewIfNeeded();
        await button.click();
        const banner = card.getByRole('alert').filter({ hasText: text });
        await expect(banner).toBeVisible();
        await page.waitForTimeout(600);
        report[`${name}-${width}x${height}`] = {
          banner: await banner.boundingBox(),
          button: await button.boundingBox(),
          bannerInViewport: await banner.evaluate((el) => {
            const r = el.getBoundingClientRect();
            const top = document.elementFromPoint(
              r.x + r.width / 2,
              r.y + r.height / 2,
            );
            return el.contains(top);
          }),
          buttonStyle: await button.evaluate((el) => ({
            height: getComputedStyle(el).height,
            minHeight: getComputedStyle(el).minHeight,
            cardWidth: el.closest('article')?.getBoundingClientRect().width,
          })),
        };
        await page.screenshot({
          path: join(OUT, `after-click-${name}-${width}x${height}.png`),
          animations: 'disabled',
        });
      }
    }
    // Touch at desktop width: the controls grow, a mouse desktop keeps 32 px.
    await cdp.send('Emulation.setTouchEmulationEnabled', {
      enabled: true,
      maxTouchPoints: 1,
    });
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await page.waitForTimeout(600);
    report['touch-1440x900'] = await card.evaluate((el) => ({
      coarse: matchMedia('(pointer: coarse)').matches,
      heights: Array.from(el.querySelectorAll('button, select')).map(
        (node) =>
          `${node.textContent?.trim().slice(0, 24)} ${Math.round(node.getBoundingClientRect().height)}`,
      ),
    }));
    await card.screenshot({
      path: join(OUT, 'touch-1440x900.png'),
      animations: 'disabled',
    });
    writeFileSync(join(OUT, 'probe.json'), JSON.stringify(report, null, 2));
  },
);
