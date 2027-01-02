/**
 * Visual check for the knowledge ingestion surfaces (TASK_2026_2577).
 *
 * Captures, in both themes:
 *   1. the Knowledge library pane of the Knowledge tab (bases, sources, counts),
 *   2. its review step, where documents are kept or excluded,
 *   3. the Setup Hub base selector before the base is on (the U8 disclosure),
 *   4. the same selector after it is on, with the decision-state control,
 *   5. the "Knowledge used" strip of a settled chat turn, expanded (U9 limit 5).
 *   6. the library pane with the base export and its memories checkbox,
 *   7. the "Imported memories" panel, with one long memory open.
 *
 * Every fixture here is synthetic. No real document, repository or path of the
 * user's machine appears in this file (U10).
 *
 * Opt-in only: `design-preview.config.ts`, never part of the e2e gate.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { KnowledgeListImportedMemoriesResult } from '@ptah-extension/shared';
import { setTheme } from '../support/axe';
import { test, expect } from '../support/fixtures';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/tmp/knowledge-shots',
);
const PHASE = process.env['PTAH_SHOT_PHASE'] ?? 'after';

const WORKSPACE = 'C:\\ptah-e2e-ws';
const BASE_ID = 'base-handbook';
const SECOND_BASE_ID = 'base-platform';
const IMPORTED_BASE_ID = 'base-handbook-imported';
const SOURCE_READY = 'src-handbook-docs';
const SOURCE_REVIEW = 'src-billing-repo';
const SOURCE_ERROR = 'src-archive-html';
const LONG_MEMORY_ID = 'memory-invoice-run';

const jpeg = {
  type: 'jpeg',
  quality: 72,
  scale: 'css',
  animations: 'disabled',
} as const;

const KNOWLEDGE_MOCKS = {
  'chat:start': { success: true },
  'knowledge:listBases': {
    bases: [
      {
        id: BASE_ID,
        name: 'Product handbook',
        description: 'Everything the team wrote about the product.',
        sourceCount: 3,
        documentCount: 128,
        excludedDocumentCount: 3,
        chunkCount: 1_420,
        conceptCount: 86,
        lastPreparedAt: 1_700_000_000_000,
        createdAt: 1_699_000_000_000,
      },
      {
        id: SECOND_BASE_ID,
        name: 'Platform notes',
        description: null,
        sourceCount: 1,
        documentCount: 12,
        chunkCount: 97,
        conceptCount: 9,
        lastPreparedAt: null,
        createdAt: 1_699_500_000_000,
      },
    ],
  },
  'knowledge:listSources': {
    sources: [
      {
        id: SOURCE_READY,
        baseId: BASE_ID,
        kind: 'markdown-folder',
        title: 'Handbook (Markdown)',
        rootPath: 'D:\\knowledge\\handbook',
        imported: false,
        importing: false,
        sourceUrl: null,
        capturedDate: '2026-11-02',
        revision: null,
        enabled: true,
        syncState: 'ready',
        lastError: null,
        lastSyncedAt: 1_700_000_000_000,
        documentCount: 96,
        excludedDocumentCount: 2,
        chunkCount: 1_104,
      },
      {
        id: SOURCE_REVIEW,
        baseId: BASE_ID,
        kind: 'local-repo',
        title: 'billing-service',
        rootPath: 'D:\\code\\billing-service',
        imported: false,
        importing: false,
        sourceUrl: null,
        capturedDate: '2026-11-14',
        revision: '9f21c4ab77e0d1b3',
        enabled: true,
        syncState: 'review',
        lastError: null,
        lastSyncedAt: null,
        documentCount: 24,
        excludedDocumentCount: 1,
        chunkCount: 268,
      },
      {
        id: SOURCE_ERROR,
        baseId: BASE_ID,
        kind: 'html-folder',
        title: 'Archived help centre',
        rootPath: 'D:\\knowledge\\help-export',
        imported: false,
        importing: false,
        sourceUrl: null,
        capturedDate: '2026-10-21',
        revision: null,
        enabled: true,
        syncState: 'error',
        lastError: 'Could not read 3 files: the folder moved or was renamed.',
        lastSyncedAt: null,
        documentCount: 8,
        chunkCount: 48,
      },
    ],
  },
  'knowledge:getReview': {
    sourceId: SOURCE_REVIEW,
    syncState: 'review',
    rejectedCount: 4,
    flaggedCount: 2,
    pendingChunkCount: 0,
    documents: [
      {
        id: 'doc-pricing',
        relativePath: 'docs/pricing.md',
        title: 'How we price the plans',
        qualityStatus: 'pass',
        qualityReason: null,
        origin: 'user-authored',
        language: 'en',
        chunkCount: 14,
        duplicateOfDocumentId: null,
        containmentRatio: null,
        redactedSecretCount: 0,
        hiddenCharacterCount: 0,
        decision: null,
        preview:
          'Every plan is billed per seat, per month. Annual plans are billed once and carry a two month discount.',
      },
      {
        id: 'doc-onboarding-draft',
        relativePath: 'docs/onboarding-draft.md',
        title: 'Onboarding (draft, unfinished)',
        qualityStatus: 'flagged',
        qualityReason:
          'Mostly headings with no text under them, and three TODO markers.',
        origin: 'user-authored',
        language: 'en',
        chunkCount: 3,
        duplicateOfDocumentId: null,
        containmentRatio: null,
        redactedSecretCount: 0,
        hiddenCharacterCount: 2,
        decision: null,
        preview:
          '# Onboarding\n\n## Step one\n\nTODO⟦U+E0041⟧\n\n## Step two\n\nTODO',
      },
      {
        id: 'doc-pricing-copy',
        relativePath: 'docs/archive/pricing-copy.md',
        title: 'How we price the plans (copy)',
        qualityStatus: 'pass',
        qualityReason: null,
        origin: 'user-authored',
        language: 'en',
        chunkCount: 14,
        duplicateOfDocumentId: 'doc-pricing',
        containmentRatio: 0.97,
        redactedSecretCount: 0,
        hiddenCharacterCount: 0,
        decision: 'exclude',
        preview:
          'Every plan is billed per seat, per month. Annual plans are billed once and carry a two month discount.',
      },
      {
        id: 'doc-runbook',
        relativePath: 'docs/runbook.md',
        title: 'On-call runbook',
        qualityStatus: 'pass',
        qualityReason: null,
        origin: 'user-authored',
        language: 'en',
        chunkCount: 21,
        duplicateOfDocumentId: null,
        containmentRatio: null,
        redactedSecretCount: 2,
        hiddenCharacterCount: 0,
        decision: null,
        preview:
          'Page the on-call engineer through the rota tool. The staging credentials in this file were redacted before storage.',
      },
    ],
  },
  'knowledge:setReviewDecision': { affectedDocumentCount: 1 },
  'knowledge:getBinding': {
    baseId: BASE_ID,
    enabled: false,
    disclosureAckAt: null,
    decisionBranch: null,
  },
  'knowledge:setBinding': {
    enabled: true,
    disclosureAckAt: 1_700_000_100_000,
    decisionBranch: 'class-accepted',
  },
  // The per-area decision states. `authentication` is product-accepted with a
  // named product, so the shot shows the name field the gate actually needs.
  'knowledge:listDecisionStates': {
    areas: ['tenancy-model', 'authentication', 'billing-model'],
    states: [
      {
        area: 'authentication',
        branch: 'product-accepted',
        choice: 'Auth0',
        className: null,
        updatedAt: 1_700_000_100_000,
      },
      {
        area: 'billing-model',
        branch: 'class-accepted',
        choice: null,
        className: 'payment processor',
        updatedAt: 1_700_000_100_000,
      },
    ],
  },
  'knowledge:setDecisionState': {
    areas: ['tenancy-model', 'authentication', 'billing-model'],
    states: [],
  },
  'knowledge:coverage': {
    rows: [],
    documentOnlyCount: 0,
    codeOnlyCount: 0,
    bothCount: 0,
  },
  'knowledge:listImportedMemories': { items: [], total: 0 },
  'knowledge:exportBase': {
    saved: false,
    failed: false,
    fileName: null,
    sourceCount: 0,
    documentCount: 0,
    memoryCount: 0,
    byteSize: 0,
  },
  'knowledge:importBase': {
    imported: false,
    base: null,
    sourceCount: 0,
    documentCount: 0,
    droppedLinkCount: 0,
    renamed: false,
    memoriesImported: 0,
    memoryDuplicateCount: 0,
  },
  'memory:restoreQuarantined': { restored: 1 },
  'memory:forget': { success: true },
  // The Memory tab around the pane.
  'memory:stats': {
    core: 3,
    recall: 5,
    archival: 2,
    codeIndex: 120,
    lastCuratedAt: 1_700_000_000_000,
  },
  'memory:list': { memories: [], total: 0 },
  'memory:searchSymbols': { items: [], total: 0 },
  'indexing:getStatus': {
    state: 'ready',
    lastIndexedAt: 1_700_000_000_000,
    pipelineEnabled: true,
  },
} as const;

/** Memories an import holds for review: each tier once, one of them long. */
const IMPORTED_MEMORIES: KnowledgeListImportedMemoriesResult = {
  items: [
    {
      id: 'memory-plain-labels',
      tier: 'core',
      kind: 'preference',
      subject: 'Button labels',
      content: 'Button labels name the action, for example "Export base".',
      request: null,
      investigated: null,
      learned: null,
      completed: null,
      nextSteps: null,
      concepts: [],
      files: [],
      passages: ['Button labels name the action, for example "Export base".'],
    },
    {
      id: LONG_MEMORY_ID,
      tier: 'recall',
      kind: 'fact',
      subject: 'How the invoice run works',
      content: [
        'The invoice run starts on the first day of each month and reads the seat count from the subscription row, not from the live member table.',
        '',
        '1. Close the open usage period of each subscription.',
        '2. Write one draft invoice per subscription.',
        '3. Compare the draft totals with the previous month and hold any invoice that changed by more than half.',
        '4. Send the remaining invoices and store the receipt of each one.',
        '',
        'A held invoice stays in draft until dev reviews it. A second run in the same month skips each subscription that already has an invoice, so the run can be repeated after a failure.',
      ].join('\n'),
      request: null,
      investigated: null,
      learned:
        'The seat count changes during the month, so the subscription row is the only stable source.',
      completed: null,
      nextSteps:
        'Ask dev whether a held invoice needs a reminder after three days.',
      concepts: [],
      files: [],
      passages: [
        'The invoice run starts on the first day of each month and reads the seat count from the subscription row, not from the live member table.',
        'Compare the draft totals with the previous month and hold any invoice that changed by more than half.',
        'A second run in the same month skips each subscription that already has an invoice, so the run can be repeated after a failure.',
      ],
    },
    {
      id: 'memory-help-centre',
      tier: 'archival',
      kind: 'event',
      subject: null,
      content: 'The archived help centre was replaced by the product handbook.',
      request: null,
      investigated: null,
      learned: null,
      completed: null,
      nextSteps: null,
      concepts: [],
      files: [],
      passages: [],
    },
  ],
  total: 3,
};

/** One injected passage, as the host publishes it on `knowledge:injected`. */
function passage(
  chunkId: string,
  heading: string,
  excerpt: string,
  citation: Record<string, unknown>,
  vendors: readonly string[] = [],
  classes: readonly string[] = [],
) {
  return {
    chunkId,
    conceptSlug: 'billing-model',
    heading,
    excerpt,
    score: 0.72,
    vendors,
    classes,
    citation,
  };
}

function knowledgeInjected(sessionId: string, injectedAt: number) {
  return {
    type: 'knowledge:injected',
    payload: {
      sessionId,
      baseId: BASE_ID,
      decisionArea: 'billing',
      toolName: 'AskUserQuestion',
      tokenCount: 418,
      injectedAt,
      passages: [
        passage(
          'chunk-pricing-3',
          'How we price the plans',
          'Every plan is billed per seat, per month. Annual plans are billed once and carry a two month discount.',
          {
            kind: 'document',
            chunkId: 'chunk-pricing-3',
            title: 'How we price the plans',
            url: null,
            relativePath: 'docs/pricing.md',
            anchor: 'annual-plans',
            startLine: null,
            endLine: null,
            commitSha: null,
            language: null,
            origin: 'user-authored',
            extractedAt: 1_700_000_000_000,
          },
          [],
          // Class-bound: released while the billing choice is still open, so
          // the strip has to carry its `applies to:` scope label.
          ['per-seat billing'],
        ),
        passage(
          'chunk-billing-ts-40',
          'Where the seat count is read',
          'chargeForSeats() reads the seat count from the subscription row, not from the live member table.',
          {
            kind: 'code',
            chunkId: 'chunk-billing-ts-40',
            title: 'chargeForSeats',
            url: null,
            relativePath: 'src/billing.ts',
            anchor: null,
            startLine: 40,
            endLine: 72,
            commitSha: '9f21c4ab77e0d1b3',
            language: 'typescript',
            origin: 'user-authored',
            extractedAt: 1_700_000_000_000,
          },
        ),
        passage(
          'chunk-processor-compare',
          'Processor against merchant of record',
          'A payment processor leaves the tax work with you; a merchant of record takes it on and charges more per transaction.',
          {
            kind: 'document',
            chunkId: 'chunk-processor-compare',
            title: 'Choosing how to take payments',
            url: null,
            relativePath: 'docs/payments.md',
            anchor: 'processor-or-mor',
            startLine: null,
            endLine: null,
            commitSha: null,
            language: null,
            origin: 'user-authored',
            extractedAt: 1_700_000_000_000,
          },
          ['payment processor', 'merchant of record'],
        ),
      ],
    },
  };
}

function chunk(sessionId: string, event: Record<string, unknown>) {
  return { type: 'chat:chunk', payload: { sessionId, event } };
}

function messageStart(
  sessionId: string,
  messageId: string,
  timestamp: number,
  role: 'assistant' | 'user' = 'assistant',
) {
  return chunk(sessionId, {
    id: randomUUID(),
    eventType: 'message_start',
    timestamp,
    sessionId,
    source: 'complete',
    messageId,
    role,
  });
}

function textDelta(
  sessionId: string,
  messageId: string,
  timestamp: number,
  delta: string,
) {
  return chunk(sessionId, {
    id: randomUUID(),
    eventType: 'text_delta',
    timestamp,
    sessionId,
    source: 'complete',
    messageId,
    delta,
    blockIndex: 0,
  });
}

function messageComplete(
  sessionId: string,
  messageId: string,
  timestamp: number,
) {
  return chunk(sessionId, {
    id: randomUUID(),
    eventType: 'message_complete',
    timestamp,
    sessionId,
    source: 'complete',
    messageId,
  });
}

function turnStateIdle(sessionId: string, timestamp: number) {
  return chunk(sessionId, {
    id: randomUUID(),
    eventType: 'turn_state',
    timestamp,
    sessionId,
    messageId: `turn-state-${sessionId}`,
    phase: 'idle',
    revision: 1,
    backgroundTasks: [],
    sessionCrons: [],
    terminalReason: 'completed',
  });
}

async function settled(page: Page): Promise<void> {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

async function capture(
  page: Page,
  target: Locator,
  name: string,
): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  await settled(page);
  await target.screenshot({ ...jpeg, path: join(OUT, `${name}-${PHASE}.jpg`) });
}

/** Moves keyboard focus to one control and captures it with a margin around it. */
async function captureFocus(
  page: Page,
  target: Locator,
  name: string,
): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  // A key press first, so the browser treats the focus as keyboard focus.
  await page.keyboard.press('Shift');
  await target.focus();
  await settled(page);
  const box = await target.boundingBox();
  if (box === null) throw new Error(`No box for ${name}`);
  const margin = 24;
  const x = Math.max(0, box.x - margin);
  const y = Math.max(0, box.y - margin);
  await page.screenshot({
    ...jpeg,
    path: join(OUT, `${name}-${PHASE}.jpg`),
    clip: {
      x,
      y,
      width: Math.min(box.width + margin * 2, 1200 - x),
      height: box.height + margin * 2,
    },
  });
}

for (const theme of ['dark', 'light'] as const) {
  test(`captures the knowledge library, the base selector and the used strip, ${theme}`, async ({
    ui,
    mainWindow: page,
  }) => {
    test.setTimeout(240_000);
    mkdirSync(OUT, { recursive: true });

    await ui.mockRpc({ ...KNOWLEDGE_MOCKS });
    await ui.prepare({
      initialView: 'chat',
      workspaceRoot: WORKSPACE,
      workspaceName: 'ptah-e2e-ws',
    });

    // 1. The "Knowledge used" strip of a turn (U9 limit 5).
    //
    // The prompt is SENT from the composer rather than pushed: a `message_start`
    // with `role: 'user'` is treated as an echo of a prompt the renderer already
    // has, so a pushed one creates no user bubble and the turn keeps a null
    // start — and an injection is attributed to the window that starts there.
    // The answer is then streamed in, which is also what binds the tab to a
    // session.
    await ui.goto('chat');
    await setTheme(page, theme);
    const composer = page
      .locator('ptah-chat-input textarea[role="combobox"]:visible')
      .first();
    await composer.fill('How do we bill annual plans?');
    await page.getByRole('button', { name: 'Send message' }).first().click();
    await ui.waitForObservedCall('chat:start');

    // The tab is still unbound after a mocked `chat:start`, so the first
    // streamed event binds it to this session id, exactly as a new tile picks
    // up its first turn in production.
    const sessionId = randomUUID();
    const messageId = randomUUID();
    const t0 = Date.now();
    await ui.pushEvent(messageStart(sessionId, messageId, t0));
    await ui.pushEvent(
      textDelta(
        sessionId,
        messageId,
        t0 + 1,
        'Your handbook prices per seat per month, and the seat count comes from the subscription row rather than the live member table.',
      ),
    );
    await ui.pushEvent(messageComplete(sessionId, messageId, t0 + 2));
    await ui.pushEvent(knowledgeInjected(sessionId, t0 + 3));
    await ui.pushEvent(turnStateIdle(sessionId, t0 + 4));

    const strip = page.locator('[data-testid="knowledge-used-strip"]');
    await expect(strip).toBeVisible();
    const toggle = page.locator('[data-testid="knowledge-used-toggle"]');
    await expect(toggle).toContainText('Knowledge used · 3 passages');
    await toggle.click();
    const panel = page.locator('[data-testid="knowledge-used-panel"]');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('docs/pricing.md');
    await expect(panel).toContainText('src/billing.ts:40-72');
    await expect(panel).toContainText(
      'compares payment processor and merchant of record',
    );
    // The class label the gate decision added: a class-bound passage reaches
    // the model under an open choice, so the strip must say what it is scoped
    // to.
    await expect(panel).toContainText('applies to: per-seat billing');
    await capture(
      page,
      page.locator('[data-testid="chat-tool-output"]').first(),
      `knowledge-used-strip-${theme}`,
    );

    // 2. The Knowledge library pane of the Knowledge tab.
    await ui.openTab('knowledge');
    await setTheme(page, theme);
    await page
      .locator(
        '[data-testid="thoth-section-knowledge"] [data-tab-id="library"]',
      )
      .click();
    const pane = page.locator('[data-testid="knowledge-library-pane"]');
    await expect(pane).toBeVisible();
    await expect(
      page.locator('[data-testid="knowledge-source-list"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-testid="knowledge-base-counts"]'),
    ).toContainText('128 documents');
    await capture(page, pane, `knowledge-library-${theme}`);

    // 3. The review step of the source that is waiting for a verdict.
    await page
      .locator(`[data-testid="knowledge-review-${SOURCE_REVIEW}"]`)
      .click();
    const review = page.locator('[data-testid="knowledge-review-section"]');
    await expect(review).toBeVisible();
    await expect(review).toContainText('docs/pricing.md');
    await capture(page, review, `knowledge-review-${theme}`);

    // 4. The Setup Hub selector, before the base is on: the U8 disclosure.
    await ui.goto('onboarding');
    await setTheme(page, theme);
    const selector = page.locator('[data-testid="knowledge-base-selector"]');
    await expect(selector).toBeVisible();
    await expect(
      page.locator('[data-testid="knowledge-disclosure"]'),
    ).toContainText('sent to your chat model');
    await capture(page, selector, `knowledge-selector-off-${theme}`);

    // 5. The same selector after the user acknowledges and turns it on.
    await page.locator('[data-testid="knowledge-acknowledge"]').check();
    await page.locator('[data-testid="knowledge-turn-on"]').click();
    await expect(page.locator('[data-testid="knowledge-on"]')).toBeVisible();
    await capture(page, selector, `knowledge-selector-on-${theme}`);
  });

  test(`captures the base export and the imported memories, ${theme}`, async ({
    ui,
    mainWindow: page,
  }) => {
    test.setTimeout(240_000);
    mkdirSync(OUT, { recursive: true });

    await ui.mockRpc({
      ...KNOWLEDGE_MOCKS,
      'knowledge:listImportedMemories': IMPORTED_MEMORIES,
    });
    await ui.prepare({
      initialView: 'chat',
      workspaceRoot: WORKSPACE,
      workspaceName: 'ptah-e2e-ws',
    });

    await ui.openTab('knowledge');
    await setTheme(page, theme);
    await page
      .locator(
        '[data-testid="thoth-section-knowledge"] [data-tab-id="library"]',
      )
      .click();
    const pane = page.locator('[data-testid="knowledge-library-pane"]');
    await expect(pane).toBeVisible();

    // 6. The export row: enabled by the stored source, with memories included.
    await expect(
      page.locator('[data-testid="knowledge-export-base"]'),
    ).toBeEnabled();
    const includeMemories = page.locator(
      '[data-testid="knowledge-export-include-memories"]',
    );
    await includeMemories.check();
    await expect(includeMemories).toBeChecked();
    const imported = page.locator(
      '[data-testid="knowledge-imported-memories"]',
    );
    await expect(
      imported.locator('[data-testid^="knowledge-accept-memory-"]'),
    ).toHaveCount(3);
    await capture(page, pane, `knowledge-exchange-${theme}`);

    // 7. The held memories, with the long one open: full text and passages.
    const longMemory = imported.locator(
      `[data-testid="knowledge-imported-memory-${LONG_MEMORY_ID}"]`,
    );
    await longMemory.locator('summary').click();
    await expect(longMemory).toContainText('Passages used in search');
    await capture(page, imported, `knowledge-imported-memories-${theme}`);
  });

  test(`captures the export and import receipts, the memory review and the running rows, ${theme}`, async ({
    ui,
    mainWindow: page,
  }) => {
    test.setTimeout(240_000);
    mkdirSync(OUT, { recursive: true });

    const importedBase = {
      id: IMPORTED_BASE_ID,
      name: 'Product handbook (2)',
      description: 'Everything the team wrote about the product.',
      sourceCount: 1,
      documentCount: 40,
      chunkCount: 0,
      conceptCount: 0,
      lastPreparedAt: null,
      createdAt: 1_700_100_000_000,
    };
    const importedSource = {
      id: 'src-imported-handbook',
      baseId: IMPORTED_BASE_ID,
      kind: 'markdown-folder',
      title: 'Handbook (Markdown)',
      rootPath: 'handbook',
      imported: true,
      importing: false,
      sourceUrl: null,
      capturedDate: '2026-11-02',
      revision: null,
      enabled: true,
      syncState: 'review',
      lastError: null,
      lastSyncedAt: null,
      documentCount: 40,
      chunkCount: 0,
    };

    await ui.mockRpc({
      ...KNOWLEDGE_MOCKS,
      'knowledge:listImportedMemories': IMPORTED_MEMORIES,
    });
    await ui.prepare({
      initialView: 'chat',
      workspaceRoot: WORKSPACE,
      workspaceName: 'ptah-e2e-ws',
    });

    await ui.openTab('knowledge');
    await setTheme(page, theme);
    await page
      .locator(
        '[data-testid="thoth-section-knowledge"] [data-tab-id="library"]',
      )
      .click();
    const pane = page.locator('[data-testid="knowledge-library-pane"]');
    await expect(pane).toBeVisible();

    // 8. The export receipt, with the memories of this workspace in the file.
    await ui.mockRpc({
      'knowledge:exportBase': {
        saved: true,
        failed: false,
        fileName: 'product-handbook.ptahkb',
        sourceCount: 3,
        documentCount: 128,
        memoryCount: 5,
        byteSize: 482_113,
      },
    });
    await page
      .locator('[data-testid="knowledge-export-include-memories"]')
      .check();
    await page.locator('[data-testid="knowledge-export-base"]').click();
    const exportReceipt = page.locator(
      '[data-testid="knowledge-export-receipt"]',
    );
    await expect(exportReceipt).toContainText('product-handbook.ptahkb');
    await capture(page, pane, `knowledge-export-receipt-${theme}`);
    // The whole window, to see how the pane sits in the tab and whether the
    // right edge of its content is reachable (the pane screenshot above is
    // cut at the box of the pane).
    await settled(page);
    await page.screenshot({
      ...jpeg,
      path: join(OUT, `knowledge-export-receipt-window-${theme}-${PHASE}.jpg`),
    });

    // 9. The import receipt: a renamed base, dropped links and held memories.
    await ui.mockRpc({
      'knowledge:listBases': {
        bases: [...KNOWLEDGE_MOCKS['knowledge:listBases'].bases, importedBase],
      },
      'knowledge:listSources': { sources: [importedSource] },
      'knowledge:importBase': {
        imported: true,
        base: importedBase,
        sourceCount: 1,
        documentCount: 40,
        droppedLinkCount: 2,
        renamed: true,
        memoriesImported: 3,
        memoryDuplicateCount: 1,
      },
    });
    await page.locator('[data-testid="knowledge-import-base"]').click();
    const importReceipt = page.locator(
      '[data-testid="knowledge-import-receipt"]',
    );
    await expect(importReceipt).toContainText('held for review');
    await expect(
      page.locator('[data-testid="knowledge-imported-memories"]'),
    ).toBeVisible();
    await capture(page, pane, `knowledge-import-receipt-${theme}`);
    await captureFocus(
      page,
      page.locator('[data-testid="knowledge-import-base"]'),
      `knowledge-focus-import-${theme}`,
    );
    await captureFocus(
      page,
      page.locator('[data-testid="knowledge-accept-all-memories"]'),
      `knowledge-focus-accept-all-${theme}`,
    );
    await captureFocus(
      page,
      page.locator(
        '[data-testid="knowledge-accept-memory-memory-plain-labels"]',
      ),
      `knowledge-focus-accept-${theme}`,
    );

    // 10. Accept one held memory: the memory review receipt.
    await ui.mockRpc({
      'knowledge:listImportedMemories': {
        items: IMPORTED_MEMORIES.items.slice(1),
        total: 2,
      },
      'memory:restoreQuarantined': { restored: 1 },
    });
    await page
      .locator('[data-testid="knowledge-accept-memory-memory-plain-labels"]')
      .click();
    const reviewReceipt = page.locator(
      '[data-testid="knowledge-memory-review-receipt"]',
    );
    await expect(reviewReceipt).toContainText('Accepted');
    await capture(page, pane, `knowledge-memory-accept-receipt-${theme}`);

    // 11. A source that is running (with Stop) and an import that is still
    //     being written (no Stop, Delete disabled).
    await ui.mockRpc({
      'knowledge:listSources': {
        sources: [
          {
            ...importedSource,
            id: 'src-running-docs',
            baseId: IMPORTED_BASE_ID,
            imported: false,
            title: 'Handbook (Markdown)',
            rootPath: 'D:\\knowledge\\handbook',
            syncState: 'running',
          },
          {
            ...importedSource,
            id: 'src-importing-docs',
            title: 'Platform notes (importing)',
            syncState: 'running',
            importing: true,
          },
        ],
      },
    });
    // Leave the base and come back, so the sources are read again.
    await page
      .locator(`[data-testid="knowledge-base-chip-${SECOND_BASE_ID}"]`)
      .click();
    await page
      .locator(`[data-testid="knowledge-base-chip-${IMPORTED_BASE_ID}"]`)
      .click();
    const runningRow = page.locator(
      '[data-testid="knowledge-source-row-src-running-docs"]',
    );
    await expect(runningRow).toBeVisible();
    await expect(
      page.locator('[data-testid="knowledge-cancel-src-running-docs"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-testid="knowledge-delete-src-importing-docs"]'),
    ).toBeDisabled();
    await capture(
      page,
      page.locator('[data-testid="knowledge-source-list"]'),
      `knowledge-source-running-${theme}`,
    );
    await captureFocus(
      page,
      page.locator('[data-testid="knowledge-cancel-src-running-docs"]'),
      `knowledge-focus-stop-${theme}`,
    );
  });
}
