/**
 * Opt-in Electron review of the bot draft review card; never a gate.
 * A replayed chat holds one `ptah_bot_propose` call; `bots:draft-get` is
 * answered from a main-process mock. All data is invented. Build first.
 * The run uses a new temporary HOME so it never reads the real Ptah state.
 *
 *   node scripts/verify.mjs --exec --task bot-draft-card-shots -- node node_modules/@playwright/test/cli.js test \
 *     --config apps/ptah-electron-e2e/design-preview.config.ts bot-draft-card.shot
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, expect } from '../support/fixtures';
import { applyTheme } from './bots.fixtures';
import {
  openSessionFromList,
  prepareCanvasWithSessions,
  type GeneratedEvent,
  type SessionFixture,
} from '../support/perf-session-fixture';

// A new empty HOME, set before the app starts: the launcher inherits it.
const TEMP_HOME = mkdtempSync(join(tmpdir(), 'ptah-bot-draft-home-'));
process.env['HOME'] = TEMP_HOME;
process.env['USERPROFILE'] = TEMP_HOME;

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

function makeSession(): SessionFixture {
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
  push(base + 1_100, {
    eventType: 'tool_start',
    messageId: 'a',
    toolCallId: 'tc-bot',
    toolName: 'mcp__ptah__ptah_bot_propose',
    isTaskTool: false,
    toolInput: { draft: DRAFT.proposed },
  });
  push(base + 1_200, {
    eventType: 'tool_result',
    messageId: 'a',
    toolCallId: 'tc-bot',
    output: JSON.stringify({
      draftId: DRAFT_ID,
      status: 'pending-review',
      draftRevision: 1,
      expiresAt: new Date(DRAFT.expiresAt).toISOString(),
      diagnostics: [],
      message: 'Ptah shows this draft to the user in a review card.',
    }),
    isError: false,
  });
  push(base + 1_300, {
    eventType: 'text_delta',
    messageId: 'a',
    blockIndex: 0,
    delta: `${marker}\n\nI wrote a draft. Review it in the card above.`,
  });
  push(base + 1_400, {
    eventType: 'message_complete',
    messageId: 'a',
    stopReason: 'end_turn',
    tokenUsage: { input: 900, output: 200 },
  });
  return {
    id,
    name: 'Release notes bot',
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
