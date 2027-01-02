import { signal, type WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AppStateManager,
  ClaudeRpcService,
  FILE_LINK_OPENER,
  RpcResult,
  SURFACE_ACTIVE,
  SurfaceRouterService,
  VSCodeService,
  type WebviewConfig,
} from '@ptah-extension/core';
import type {
  BotDiagnostic,
  BotDraftInput,
  BotDraftAcceptParams,
  BotDraftAcceptResult,
  BotDraftView,
  ExecutionNode,
} from '@ptah-extension/shared';
import { BotTabLauncherService } from '../../../services/bot-tab-launcher.service';
import { BotDraftClient } from '../../../services/bot-draft/bot-draft.client';
import { ExecutionNodeComponent } from '../../organisms/execution/execution-node.component';
import { BotDraftCardComponent } from './bot-draft-card.component';
import { formatRuntimeLabel } from './bot-draft-card.helpers';

const catalogCases: {
  label: string;
  saved: string[];
  definition: Pick<BotDraftInput, 'skills' | 'toolRequirements' | 'runtime'>;
  diagnostics: BotDiagnostic[];
  block: boolean;
}[] = JSON.parse(
  readFileSync(
    join(
      __dirname,
      '../../../../../../../shared/src/lib/types/__fixtures__/bot-draft-catalog.json',
    ),
    'utf8',
  ),
);

const DRAFT_ID = '11111111-1111-4111-8111-111111111111';
const NEWER_DRAFT_ID = '33333333-3333-4333-8333-333333333333';
const BOT_ID = '22222222-2222-4222-8222-222222222222';
const HASH = 'b'.repeat(64);

const LONG_INSTRUCTIONS = Array.from(
  { length: 12 },
  (_, index) => `Instruction line ${index + 1}`,
).join('\n');

function makeDraft(overrides: Partial<BotDraftView> = {}): BotDraftView {
  return {
    draftId: DRAFT_ID,
    draftRevision: 1,
    proposedHash: HASH,
    status: 'pending-review',
    operation: 'create',
    surface: 'chat',
    workspaceLabel: 'acme-shop',
    proposer: { sessionKind: 'top-level', sessionTitle: null },
    proposed: {
      name: 'PR Reviewer',
      description: 'Reviews open pull requests in acme-shop.',
      whyBot: 'You open it repeatedly on different days.',
      instructions: LONG_INSTRUCTIONS,
      scope: 'workspace',
      runtime: { kind: 'default' },
      skills: ['pr-review-checklist'],
      toolRequirements: {
        allow: ['Read', 'Grep'],
        deny: ['Bash'],
      },
      memory: 'private',
      approvalMode: 'ask',
      triggerNotes: ['Every weekday at 9:00, review open PRs'],
    },
    changedFields: [],
    hints: [],
    hiddenCharacters: [],
    diagnostics: [],
    suggested: {},
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    expiresAt: Date.now() + 72 * 60 * 60 * 1000,
    ...overrides,
  };
}

describe('BotDraftCardComponent', () => {
  let rpcMock: { call: jest.Mock };
  let isRemoteClient = false;
  let configSignal: WritableSignal<Partial<WebviewConfig>>;
  let currentDraft: BotDraftView;

  beforeEach(() => {
    isRemoteClient = false;
    currentDraft = makeDraft();
    configSignal = signal<Partial<WebviewConfig>>({
      workspaceRoot: '/work/acme-shop',
      isElectron: true,
      isRemoteClient: false,
    });

    rpcMock = {
      call: jest.fn(async (method: string, params: unknown) => {
        if (method === 'bots:draft-get') {
          return new RpcResult(true, { draft: currentDraft });
        }
        if (method === 'bots:draft-check-name') {
          const p = params as { name: string };
          return new RpcResult(true, {
            available: p.name.toLowerCase() !== 'pr reviewer',
            ...(p.name.toLowerCase() === 'pr reviewer'
              ? { conflictBotId: BOT_ID }
              : {}),
          });
        }
        if (method === 'bots:draft-accept') {
          const p = params as BotDraftAcceptParams;
          return new RpcResult<BotDraftAcceptResult>(true, {
            status: p.operation === 'update' ? 'updated' : 'created',
            botId: BOT_ID,
            revision: 1,
            enabled: p.operation === 'create' ? p.enableAfterCreate : true,
            replayed: false,
          });
        }
        if (method === 'bots:draft-enable') {
          return new RpcResult(true, {
            botId: BOT_ID,
            revision: 2,
            enabled: true,
          });
        }
        if (method === 'bots:draft-reject') {
          return new RpcResult(true, { status: 'rejected' });
        }
        if (method === 'bots:draft-renew') {
          currentDraft = makeDraft({
            draftRevision: currentDraft.draftRevision + 1,
            status: 'pending-review',
          });
          return new RpcResult(true, { draft: currentDraft });
        }
        return new RpcResult(false, undefined, `Unexpected method ${method}`);
      }),
    };
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function setupTestBed(): void {
    TestBed.configureTestingModule({
      imports: [BotDraftCardComponent],
      providers: [
        { provide: AppStateManager, useValue: { openMarketplace: jest.fn() } },
        BotDraftClient,
        { provide: ClaudeRpcService, useValue: rpcMock },
        {
          provide: VSCodeService,
          useValue: {
            config: configSignal,
            get isRemoteClient() {
              return isRemoteClient;
            },
            isAvailableRemotely: (method: string) =>
              !(isRemoteClient && method.startsWith('bots:draft-')),
          },
        },
      ],
    });
  }

  async function mountCard(
    draft: BotDraftView = currentDraft,
    options: { executionAvailable?: boolean } = {},
  ): Promise<ComponentFixture<BotDraftCardComponent>> {
    currentDraft = draft;
    setupTestBed();
    const fixture = TestBed.createComponent(BotDraftCardComponent);
    fixture.componentRef.setInput('toolName', 'ptah_bot_propose');
    fixture.componentRef.setInput('toolInput', { draft: draft.proposed });
    fixture.componentRef.setInput('toolResult', { draftId: draft.draftId });
    if (options.executionAvailable !== undefined) {
      fixture.componentRef.setInput(
        'executionAvailable',
        options.executionAvailable,
      );
    }
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    return fixture;
  }

  async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 8; i++) {
      await Promise.resolve();
    }
  }

  function requireEl<T extends HTMLElement>(
    root: HTMLElement,
    selector: string,
  ): T {
    const match = root.querySelector<T>(selector);
    if (!match) throw new Error(`Missing element ${selector}`);
    return match;
  }

  function el(fixture: ComponentFixture<BotDraftCardComponent>): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function buttonByText(
    fixture: ComponentFixture<BotDraftCardComponent>,
    text: string,
  ): HTMLButtonElement {
    const match = Array.from(
      el(fixture).querySelectorAll<HTMLButtonElement>('button'),
    ).find((btn) => btn.textContent?.trim().startsWith(text));
    if (!match) {
      throw new Error(`Button containing "${text}" not found`);
    }
    return match;
  }

  /** Shows the full instructions and the details, as the review needs. */
  function review(fixture: ComponentFixture<BotDraftCardComponent>): void {
    buttonByText(fixture, 'Show full text').click();
    buttonByText(fixture, 'Details').click();
    fixture.detectChanges();
  }

  function blockerText(
    fixture: ComponentFixture<BotDraftCardComponent>,
  ): string {
    return el(fixture).querySelector('.bd-blockers')?.textContent ?? '';
  }

  it('renders short default view with no "no hints" text or shield, and agent text inside marked area', async () => {
    const fixture = await mountCard();
    const root = el(fixture);
    const text = root.textContent ?? '';

    expect(text).toContain('PR Reviewer');
    expect(text).toContain('You open it repeatedly on different days.');
    // Access facts are readable before any disclosure is opened.
    const access = requireEl(root, '.bd-access').textContent ?? '';
    expect(access).toContain('Read, Grep');
    expect(access).toContain('Bash');
    expect(requireEl<HTMLSelectElement>(root, `[id^="bd-mem-"]`).value).toBe(
      'private',
    );
    expect(requireEl<HTMLSelectElement>(root, `[id^="bd-appr-"]`).value).toBe(
      'ask',
    );
    expect(requireEl<HTMLSelectElement>(root, `[id^="bd-scope-"]`).value).toBe(
      'workspace',
    );
    expect(text).toContain('Show full text');
    expect(text).toContain('Details');
    expect(text).toContain('Create bot');
    expect(text).toContain('Edit');
    expect(text).toContain('Reject');

    // Design 5c b: never show "no hints"
    expect(text.toLowerCase()).not.toContain('no hints');

    // Design 5c c: Details content hidden until opened
    expect(root.querySelector('.bd-details')).toBeNull();

    // Design 5a: agent text inside marked area; Ptah controls outside
    const agentArea = root.querySelector('.bd-agent-area');
    expect(agentArea?.textContent).toContain(
      'Written by the agent. Read it before you create.',
    );
    expect(agentArea?.textContent).toContain(
      'You open it repeatedly on different days.',
    );
    expect(agentArea?.querySelector('button')).toBeNull();
  });

  it('gates Create until both full instructions and Details were shown once (also when there are no hints)', async () => {
    const fixture = await mountCard();

    const createBtn = buttonByText(fixture, 'Create bot');
    expect(createBtn.disabled).toBe(true);
    expect(el(fixture).textContent).toContain(
      'Instructions: click Show full text',
    );
    expect(el(fixture).textContent).toContain('Details: click Details');

    // Only instructions shown -> still blocked until Details is opened
    buttonByText(fixture, 'Show full text').click();
    fixture.detectChanges();

    expect(el(fixture).textContent).toContain('Instruction line 12');
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(true);
    expect(el(fixture).textContent).toContain('Details: click Details');

    // Opening Details satisfies the remaining gate
    buttonByText(fixture, 'Details').click();
    fixture.detectChanges();

    expect(buttonByText(fixture, 'Create bot').disabled).toBe(false);
  });

  it('keeps Create blocked until full instructions are shown even after Details is opened', async () => {
    const fixture = await mountCard();

    buttonByText(fixture, 'Details').click();
    fixture.detectChanges();

    expect(buttonByText(fixture, 'Create bot').disabled).toBe(true);
    expect(el(fixture).textContent).toContain(
      'Instructions: click Show full text',
    );

    buttonByText(fixture, 'Show full text').click();
    fixture.detectChanges();

    expect(buttonByText(fixture, 'Create bot').disabled).toBe(false);
  });

  it('resets instructionsShownOnce and detailsShownOnce when a new draft revision arrives', async () => {
    const fixture = await mountCard();

    buttonByText(fixture, 'Show full text').click();
    buttonByText(fixture, 'Details').click();
    fixture.detectChanges();
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(false);

    currentDraft = makeDraft({
      draftRevision: 2,
      proposed: {
        ...makeDraft().proposed,
        instructions: `${LONG_INSTRUCTIONS}\nInstruction line 13`,
      },
    });
    const client = TestBed.inject(BotDraftClient);
    client.handleMessage({
      type: 'bots:draft-changed',
      payload: { draftId: DRAFT_ID },
    });
    await flushMicrotasks();
    fixture.detectChanges();

    expect(buttonByText(fixture, 'Create bot').disabled).toBe(true);
    expect(el(fixture).textContent).toContain(
      'Instructions: click Show full text',
    );
    expect(el(fixture).textContent).toContain('Details: click Details');
  });

  it('keeps nothing preselected on a fresh draft and uses secondary accept/retry buttons without autofocus', async () => {
    const draft = makeDraft({
      proposed: {
        ...makeDraft().proposed,
        memory: 'workspace',
        approvalMode: 'auto',
        scope: 'user',
      },
      suggested: {
        memory: 'workspace',
        approvalMode: 'auto',
        scope: 'user',
      },
    });
    const fixture = await mountCard(draft);
    const root = el(fixture);
    const comp = fixture.componentInstance as unknown as {
      confirmWorkspaceMemory: () => boolean;
      confirmAutoApproval: () => boolean;
      confirmUserScope: () => boolean;
      confirmToolWidening: () => boolean;
    };

    expect(comp.confirmWorkspaceMemory()).toBe(false);
    expect(comp.confirmAutoApproval()).toBe(false);
    expect(comp.confirmUserScope()).toBe(false);
    expect(comp.confirmToolWidening()).toBe(false);

    const createBtn = buttonByText(fixture, 'Create bot');
    expect(createBtn.hasAttribute('autofocus')).toBe(false);
    expect(createBtn.className).not.toContain('btn-primary');
    const turnOnBtn = buttonByText(fixture, 'Create and turn on');
    expect(turnOnBtn.disabled).toBe(true);
    expect(turnOnBtn.className).not.toContain('btn-primary');

    const html = readFileSync(
      join(__dirname, 'bot-draft-card.component.html'),
      'utf8',
    );
    expect(html).not.toContain('autofocus');
    expect(root.querySelector('[autofocus]')).toBeNull();
  });

  it('saves the bot off on Create bot and only then offers to turn it on', async () => {
    const fixture = await mountCard();

    buttonByText(fixture, 'Show full text').click();
    buttonByText(fixture, 'Details').click();
    fixture.detectChanges();

    expect(el(fixture).querySelector('.bd-details')).not.toBeNull();
    expect(rpcMock.call).not.toHaveBeenCalledWith(
      'bots:draft-accept',
      expect.anything(),
      expect.anything(),
    );

    buttonByText(fixture, 'Create bot').click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(rpcMock.call).toHaveBeenCalledWith(
      'bots:draft-accept',
      expect.objectContaining({
        operation: 'create',
        draftId: DRAFT_ID,
        instructionsShown: true,
        enableAfterCreate: false,
      }),
      { timeout: 90_000 },
    );
    expect(el(fixture).textContent).toContain('Created · off');
    expect(el(fixture).textContent).toContain('Turn on and talk');
    expect(el(fixture).textContent).toContain('Open in Bots');
  });

  it('keeps safe options selected when agent suggests wider permissions, shows confirmation only on wider choice, and resets on revert', async () => {
    const draft = makeDraft({
      proposed: {
        ...makeDraft().proposed,
        memory: 'workspace',
        approvalMode: 'auto',
        scope: 'user',
      },
      suggested: {
        memory: 'workspace',
        approvalMode: 'auto',
        scope: 'user',
      },
    });
    const fixture = await mountCard(draft);

    buttonByText(fixture, 'Show full text').click();
    buttonByText(fixture, 'Details').click();
    fixture.detectChanges();

    const root = el(fixture);
    const memSelect = requireEl<HTMLSelectElement>(root, `[id^="bd-mem-"]`);
    const apprSelect = requireEl<HTMLSelectElement>(root, `[id^="bd-appr-"]`);
    const scopeSelect = requireEl<HTMLSelectElement>(root, `[id^="bd-scope-"]`);

    // Safe options stay selected
    expect(memSelect.value).toBe('private');
    expect(apprSelect.value).toBe('ask');
    expect(scopeSelect.value).toBe('workspace');
    expect(root.textContent).toContain('The agent suggests: Workspace memory.');
    expect(root.textContent).toContain(
      'The agent suggests: Allow automatically.',
    );
    expect(root.textContent).toContain(
      'The agent suggests: Your user-wide bots.',
    );

    // No confirmation checkboxes visible before selecting wider options
    expect(root.querySelectorAll('input[type="checkbox"]').length).toBe(0);

    // Select wider approval
    apprSelect.value = 'auto';
    apprSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const checkboxes = root.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    expect(checkboxes.length).toBe(1);
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(true);

    // Tick confirmation
    checkboxes[0].checked = true;
    checkboxes[0].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(false);

    // Revert back to ask -> confirmation disappears and resets
    apprSelect.value = 'ask';
    apprSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(root.querySelectorAll('input[type="checkbox"]').length).toBe(0);

    // Re-select auto -> must re-confirm
    apprSelect.value = 'auto';
    apprSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    const reappeared = root.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    expect(reappeared?.checked).toBe(false);
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(true);
  });

  it('lists hints outside the agent area and highlights flagged lines in scroll box', async () => {
    const draft = makeDraft({
      hints: [
        {
          code: 'sensitive-word',
          line: 3,
          field: 'instructions',
          detail: 'Mentions "token".',
        },
        {
          code: 'link',
          line: 7,
          field: 'instructions',
          detail: 'Contains link https://example.test',
        },
      ],
    });
    const fixture = await mountCard(draft);
    const root = el(fixture);

    const hintsBox = root.querySelector('.bd-hints-box');
    expect(hintsBox).not.toBeNull();
    expect(root.querySelector('.bd-agent-area .bd-hints-box')).toBeNull();
    expect(hintsBox?.textContent).toContain('Line 3:');
    expect(hintsBox?.textContent).toContain('Mentions "token".');

    buttonByText(fixture, 'Show full text').click();
    fixture.detectChanges();

    expect(root.querySelectorAll('.bd-ln-flag').length).toBe(2);
    expect(root.querySelector('.bd-mono-box.bd-scroll')).not.toBeNull();
  });

  it('runs debounced 300ms live name check on duplicate name and reports the free name', async () => {
    const draft = makeDraft({
      diagnostics: [
        {
          code: 'DUPLICATE_NAME',
          field: 'name',
          severity: 'error',
          message: 'A bot named PR Reviewer exists.',
        },
      ],
    });
    const fixture = await mountCard(draft);
    const root = el(fixture);

    expect(root.textContent).toContain('Required');
    expect(root.textContent).toContain('Name in use.');
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(true);

    jest.useFakeTimers();
    try {
      const nameInput = requireEl<HTMLInputElement>(root, `[id^="bd-name-"]`);
      nameInput.value = 'PR Reviewer Pro';
      nameInput.dispatchEvent(new Event('input'));
      fixture.detectChanges();

      // Not called before 300ms
      jest.advanceTimersByTime(299);
      expect(rpcMock.call).not.toHaveBeenCalledWith(
        'bots:draft-check-name',
        expect.anything(),
      );

      jest.advanceTimersByTime(1);
    } finally {
      jest.useRealTimers();
    }
    await flushMicrotasks();
    fixture.detectChanges();

    expect(rpcMock.call).toHaveBeenCalledWith('bots:draft-check-name', {
      draftId: DRAFT_ID,
      name: 'PR Reviewer Pro',
    });
    expect(root.textContent).toContain('PR Reviewer Pro is free');

    buttonByText(fixture, 'Show full text').click();
    buttonByText(fixture, 'Details').click();
    fixture.detectChanges();
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(false);
  });

  it.each(catalogCases)(
    'matches the host catalog for $label',
    async ({ label, definition, diagnostics, block }) => {
      const fixture = await mountCard(
        makeDraft({
          proposed: { ...makeDraft().proposed, ...definition },
          diagnostics,
        }),
      );
      review(fixture);
      fixture.componentInstance['confirmToolWidening'].set(true);
      fixture.detectChanges();
      expect(buttonByText(fixture, 'Create bot').disabled).toBe(block);
      if (label === 'unknown capabilities') {
        expect(el(fixture).textContent).toContain(
          'Warning: Selected runtime capabilities could not be verified.',
        );
        expect(el(fixture).textContent).not.toContain('Model not available');
      }
      if (label === 'missing skill')
        expect(el(fixture).textContent).toContain(
          'The skill review-helper is not installed.',
        );
    },
  );

  it('keeps duplicate draft cards labelled by their own controls', async () => {
    const first = await mountCard();
    const second = TestBed.createComponent(BotDraftCardComponent);
    second.componentRef.setInput('toolResult', { draftId: DRAFT_ID });
    second.detectChanges();
    await flushMicrotasks();
    second.detectChanges();
    const ids = Array.from(
      el(first).querySelectorAll('[id]'),
      (node) => node.id,
    );
    expect(ids.length).toBeGreaterThan(1);
    for (const node of el(second).querySelectorAll('[id]'))
      expect(ids).not.toContain(node.id);
    for (const label of el(second).querySelectorAll('label[for]'))
      expect(el(second).contains((label as HTMLLabelElement).control)).toBe(
        true,
      );
  });

  it('keeps review choices while saving draft edits', async () => {
    const fixture = await mountCard();
    buttonByText(fixture, 'Edit').click();
    fixture.detectChanges();
    const choices = [
      ['mem', 'workspace'],
      ['appr', 'auto'],
      ['scope', 'user'],
    ];
    for (const [key, value] of choices) {
      const select = requireEl<HTMLSelectElement>(
        el(fixture),
        `[id^="bd-${key}-"]`,
      );
      select.value = value;
      select.dispatchEvent(new Event('change'));
    }
    buttonByText(fixture, 'Save draft edits').click();
    fixture.detectChanges();
    for (const [key, value] of choices)
      expect(
        requireEl<HTMLSelectElement>(el(fixture), `[id^="bd-${key}-"]`).value,
      ).toBe(value);
  });

  it('shows the accepted name and location when remounted', async () => {
    const fixture = await mountCard(
      makeDraft({
        status: 'created',
        result: {
          botId: BOT_ID,
          revision: 1,
          enabled: false,
          name: 'Saved name',
          scope: 'user',
        },
      }),
    );
    expect(el(fixture).textContent).toContain('Saved name');
    expect(el(fixture).textContent).toContain('your user-wide bots');
    expect(el(fixture).textContent).not.toContain('PR Reviewer');
  });

  it('distinguishes main providers and lane efforts in Details', () => {
    expect(
      formatRuntimeLabel({
        kind: 'main',
        providerId: 'example',
        model: 'review',
      }),
    ).toBe('example · review');
    expect(
      formatRuntimeLabel({
        kind: 'lane',
        target: { kind: 'system', cli: 'claude' },
        model: 'review',
        effort: 'high',
      }),
    ).toBe('claude · review (high)');
  });

  it('names each missing skill once and restores focus after removal', async () => {
    const fixture = await mountCard(
      makeDraft({
        proposed: {
          ...makeDraft().proposed,
          skills: ['pr-\u200Bchecklist', 'other-skill', 'pr-\u200Bchecklist'],
        },
        diagnostics: ['pr-\u200Bchecklist', 'other-skill'].map((skill) => ({
          code: 'SKILL_UNRESOLVED' as const,
          field: 'skills' as const,
          severity: 'error' as const,
          message: `Skill ${skill} is not installed.`,
        })),
      }),
    );
    const rows = el(fixture).querySelectorAll('.bd-issue-err');
    expect(rows).toHaveLength(2);
    expect(
      Array.from(rows[0].querySelectorAll('button'), (button) =>
        button.getAttribute('aria-label'),
      ),
    ).toEqual([
      'Open Skills & Plugins for pr-⟦U+200B⟧checklist',
      'Check again for pr-⟦U+200B⟧checklist',
      'Remove from this bot: pr-⟦U+200B⟧checklist',
    ]);
    const remove = buttonByText(fixture, 'Remove from this bot');
    remove.focus();
    remove.click();
    fixture.detectChanges();
    expect(document.activeElement).toBe(requireEl(el(fixture), '.bd-title'));
    expect(fixture.componentInstance['workingDefinition']().skills).toEqual([
      'other-skill',
    ]);
  });

  it('warns about an unknown deny until an edit removes it', async () => {
    const draft = makeDraft({
      diagnostics: ['typo', 'Granted'].map((tool) => ({
        code: 'TOOL_UNRESOLVED' as const,
        severity: 'warning' as const,
        field: 'toolRequirements' as const,
        message: `Tool ${tool} is unavailable.`,
      })),
    });
    const toolRequirements = { allow: ['Granted'], deny: ['typo'] };
    const fixture = await mountCard({
      ...draft,
      proposed: { ...draft.proposed, toolRequirements },
    });
    const notes = () =>
      [...el(fixture).querySelectorAll('.bd-note-amber')]
        .map((note) => note.textContent ?? '')
        .filter((text) => text.includes('denied tool'));
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toContain('typo');

    (fixture.componentInstance as never)['workingDefinition'].update(
      (definition: BotDraftView['proposed']) => ({
        ...definition,
        toolRequirements: { allow: ['Granted'], deny: [] },
      }),
    );
    fixture.detectChanges();
    expect(notes()).toHaveLength(0);
  });

  it.each(['create', 'update'] as const)(
    'warns and names an unchecked MCP grant in the required %s confirmation',
    async (operation) => {
      const tool = 'mcp__example__deploy';
      const message = `Ptah cannot check the tool ${tool}. Check the name before you allow it.`;
      const current = makeDraft().proposed;
      const fixture = await mountCard(
        makeDraft({
          operation,
          ...(operation === 'update'
            ? {
                target: {
                  botId: BOT_ID,
                  baseRevision: 1,
                  enabled: true,
                  current,
                },
              }
            : {}),
          proposed: {
            ...current,
            toolRequirements: {
              ...current.toolRequirements,
              allow: [...current.toolRequirements.allow, tool],
            },
          },
          diagnostics: [
            {
              code: 'TOOL_UNRESOLVED',
              severity: 'warning',
              field: 'toolRequirements',
              message,
            },
          ],
        }),
      );
      review(fixture);
      const accept = buttonByText(
        fixture,
        operation === 'create' ? 'Create bot' : 'Save changes',
      );
      expect(accept.disabled).toBe(true);
      expect(el(fixture).textContent).toContain(message);
      const label = requireEl(el(fixture), '.bd-tools-list .bd-tick');
      expect(label.textContent).toContain(tool);
      requireEl(label, 'input').click();
      fixture.detectChanges();
      expect(accept.disabled).toBe(false);
      buttonByText(fixture, 'Remove wider tools').click();
      fixture.detectChanges();
      expect(el(fixture).textContent).not.toContain(message);
    },
  );

  it.each([
    ['mcp__example__deploy', 'warning', 'Ptah cannot check the tool'],
    ['gone_tool', 'error', 'Tool gone_tool is unavailable. Select Edit'],
  ] as const)(
    'treats %s as new only while its saved deny is removed',
    async (tool, severity, expected) => {
      const saved = { allow: [tool], deny: [tool] };
      const lifted = { allow: [tool], deny: [] };
      const base = makeDraft().proposed;
      const mount = (proposed: { allow: string[]; deny: string[] }) =>
        mountCard(
          makeDraft({
            operation: 'update',
            target: {
              botId: BOT_ID,
              baseRevision: 1,
              enabled: true,
              current: { ...base, toolRequirements: saved },
            },
            proposed: { ...base, toolRequirements: proposed },
            diagnostics:
              proposed.deny.length === 0
                ? [
                    {
                      code: 'TOOL_UNRESOLVED',
                      severity,
                      field: 'toolRequirements',
                      message:
                        severity === 'error'
                          ? `Tool ${tool} is unavailable.`
                          : `Ptah cannot check the tool ${tool}. Check the name before you allow it.`,
                    },
                  ]
                : [],
          }),
        );
      const fixture = await mount(lifted);
      review(fixture);
      expect(el(fixture).textContent).toContain(expected);
      buttonByText(fixture, 'Remove wider tools').click();
      fixture.detectChanges();
      expect(el(fixture).textContent).not.toContain(expected);
      expect(buttonByText(fixture, 'Save changes').disabled).toBe(false);
      TestBed.resetTestingModule();

      if (severity === 'error') return;
      // The user removes the deny in the card; the host has not seen it yet.
      const edited = await mount(saved);
      review(edited);
      expect(el(edited).textContent).not.toContain(expected);
      edited.componentInstance['workingDefinition'].update((def) => ({
        ...def,
        toolRequirements: lifted,
      }));
      edited.detectChanges();
      expect(el(edited).textContent).toContain(expected);
    },
  );

  it('requires confirmation for a dangerous tool added by an edit to an old create draft', async () => {
    const fixture = await mountCard();
    const component = fixture.componentInstance;
    component['workingDefinition'].update((def) => ({
      ...def,
      toolRequirements: { allow: ['Bash'], deny: [] },
    }));
    fixture.detectChanges();
    expect(component['toolWidening']().widened).toBe(true);
    expect(
      component['blockers']().some((blocker) => blocker.kind === 'tools'),
    ).toBe(true);
    expect(el(fixture).textContent).toContain('without asking each time');
  });

  it('opens Skills & Plugins and rechecks a missing skill without a draft install', async () => {
    const draft = makeDraft({
      proposed: {
        ...makeDraft().proposed,
        skills: ['pr-review-checklist', 'pr-checklist'],
      },
      diagnostics: [
        {
          code: 'SKILL_UNRESOLVED',
          field: 'skills',
          severity: 'error',
          message: 'Skill pr-checklist is not installed.',
        },
      ],
    });
    const fixture = await mountCard(draft);

    expect(el(fixture).textContent).toContain(
      'The skill pr-checklist is not installed.',
    );
    review(fixture);
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(true);
    expect(blockerText(fixture)).toContain(
      'Install it in Skills & Plugins or remove it from this bot.',
    );
    expect(el(fixture).textContent).not.toContain('Install skill now');
    buttonByText(fixture, 'Open Skills & Plugins').click();
    expect(
      TestBed.inject(AppStateManager).openMarketplace,
    ).toHaveBeenCalledWith({ page: 'skills' });
    currentDraft = { ...draft, diagnostics: [] };
    const check = buttonByText(fixture, 'Check again');
    check.focus();
    check.click();
    await flushMicrotasks();
    fixture.detectChanges();
    expect(document.activeElement).toBe(requireEl(el(fixture), '.bd-title'));
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(false);
    expect(fixture.componentInstance['workingDefinition']().skills).toEqual(
      draft.proposed.skills,
    );
  });

  it.each(['MODEL_TIER_UNSUPPORTED', 'CAPABILITIES_UNKNOWN', 'saved runtime'])(
    'does not block %s',
    async (code) => {
      const proposed = {
        ...makeDraft().proposed,
        runtime: {
          kind: 'main' as const,
          providerId: 'provider',
          model: 'missing',
        },
      };
      const fixture = await mountCard(
        makeDraft({
          proposed,
          ...(code === 'saved runtime'
            ? {
                operation: 'update' as const,
                target: {
                  botId: BOT_ID,
                  baseRevision: 1,
                  current: proposed,
                  enabled: false,
                },
              }
            : {}),
          diagnostics: [
            {
              code: code === 'saved runtime' ? 'MODEL_UNRESOLVED' : code,
              field:
                code === 'saved runtime'
                  ? 'runtime.model'
                  : code === 'MODEL_TIER_UNSUPPORTED'
                    ? 'runtime.modelTier'
                    : 'runtime',
              severity: 'warning',
              message: 'Selected option is unavailable.',
            },
          ],
        }),
      );
      expect(el(fixture).textContent).not.toContain('Model not available.');
    },
  );

  it.each(['created', 'updated'] as const)(
    'hides actions for a deleted %s bot',
    async (status) => {
      const fixture = await mountCard(
        makeDraft({
          status,
          result: { botId: BOT_ID, revision: 2, enabled: true, removed: true },
        }),
      );
      expect(el(fixture).textContent).toContain('Deleted');
      expect(el(fixture).textContent).toContain('You deleted');
      for (const action of ['Turn on and talk', 'Talk to bot', 'Open in Bots'])
        expect(el(fixture).textContent).not.toContain(action);
    },
  );

  it('opens a changed off bot in Bots', async () => {
    const fixture = await mountCard(
      makeDraft({
        status: 'created',
        result: {
          botId: BOT_ID,
          revision: 2,
          enabled: false,
          changedSinceAccept: true,
        },
      }),
    );
    expect(el(fixture).textContent).toContain('turn it on in Bots.');
    expect(el(fixture).textContent).not.toContain('Turn on and talk');
    expect(buttonByText(fixture, 'Open in Bots').getAttribute('variant')).toBe(
      'primary',
    );
  });

  it.each(['MODEL_UNRESOLVED', 'EFFORT_UNSUPPORTED', 'RUNTIME_UNRESOLVED'])(
    'handles %s and switches to default model',
    async (code) => {
      const draft = makeDraft({
        proposed: {
          ...makeDraft().proposed,
          runtime: {
            kind: 'main',
            providerId: 'anthropic',
            model: 'claude-opus-4',
          },
        },
        diagnostics: [
          {
            code,
            field:
              code === 'MODEL_UNRESOLVED'
                ? 'runtime.model'
                : code === 'EFFORT_UNSUPPORTED'
                  ? 'runtime.effort'
                  : 'runtime',
            severity: 'warning',
            message: 'claude-opus-4 is not available here.',
          },
        ],
      });
      const fixture = await mountCard(draft);

      expect(el(fixture).textContent).toContain('Model not available.');
      buttonByText(fixture, 'Use default model').click();
      fixture.detectChanges();

      expect(el(fixture).textContent).not.toContain('Model not available.');
    },
  );

  it('supports inline edit mode and keeps Create blocked until the edits are saved and read', async () => {
    const fixture = await mountCard();

    buttonByText(fixture, 'Edit').click();
    fixture.detectChanges();

    const nameInput = requireEl<HTMLInputElement>(
      el(fixture),
      `[id^="bd-edit-name-"]`,
    );
    nameInput.value = 'PR Helper';
    nameInput.dispatchEvent(new Event('input'));

    fixture.detectChanges();
    expect(el(fixture).textContent).toContain('Edits: select Save');

    buttonByText(fixture, 'Save draft edits').click();
    buttonByText(fixture, 'Details').click();
    await flushMicrotasks();
    fixture.detectChanges();

    // A saved edit is not a review of the full text.
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(true);
    buttonByText(fixture, 'Show full text').click();
    fixture.detectChanges();

    expect(el(fixture).textContent).toContain('PR Helper');
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(false);
  });

  it('renders update drafts with Before/After diffs, tool widening gate, and revision conflict recovery', async () => {
    const updateDraft = makeDraft({
      operation: 'update',
      proposed: {
        ...makeDraft().proposed,
        name: 'Release Scribe',
        description: 'Writes release notes and a short changelog.',
        instructions: 'Line A\nAdded line B',
        toolRequirements: {
          allow: ['Read', 'Write'],
          deny: ['Bash'],
        },
      },
      target: {
        botId: BOT_ID,
        baseRevision: 4,
        enabled: true,
        current: {
          ...makeDraft().proposed,
          name: 'Release Scribe',
          description: 'Writes release notes.',
          instructions: 'Line A\nOld line B',
          toolRequirements: {
            allow: ['Read'],
            deny: ['Bash'],
          },
        },
      },
      changedFields: ['description', 'instructions', 'toolRequirements'],
    });
    const fixture = await mountCard(updateDraft);
    const root = el(fixture);

    expect(
      requireEl<HTMLSelectElement>(root, '[id^="bd-scope-"]').disabled,
    ).toBe(true);
    expect(root.textContent).toContain('Update draft · not saved');
    expect(root.textContent).toContain('Before');
    expect(root.textContent).toContain('After');
    expect(root.textContent).toContain('3 of 9 fields change.');
    expect(root.textContent).toContain('Save changes');
    expect(buttonByText(fixture, 'Save changes').disabled).toBe(true);

    buttonByText(fixture, 'Show full text').click();
    buttonByText(fixture, 'Details').click();
    fixture.detectChanges();

    expect(root.textContent).toContain('Removed');
    expect(root.textContent).toContain('Added');
    expect(root.textContent).toContain('Same');

    // Tool widening still blocks Save changes until confirmed or reverted
    expect(buttonByText(fixture, 'Save changes').disabled).toBe(true);
    buttonByText(fixture, 'Remove wider tools').click();
    fixture.detectChanges();
    expect(buttonByText(fixture, 'Save changes').disabled).toBe(false);

    // Revision conflict on save
    rpcMock.call.mockResolvedValueOnce(
      new RpcResult(false, undefined, 'Conflict', 'REVISION_CONFLICT'),
    );
    buttonByText(fixture, 'Save changes').click();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(root.textContent).toContain(
      'Release Scribe changed. This draft can no longer be saved.',
    );
    expect(blockerText(fixture)).toContain(
      'Reject the draft and ask the agent to propose again.',
    );
    expect(buttonByText(fixture, 'Save changes').disabled).toBe(true);
  });

  it.each([
    ['REVISION_CONFLICT', 'Conflict.', 'ask the agent to propose again'],
    ['CATALOG_UNAVAILABLE', 'Bot catalog is unavailable.', 'Check again'],
    [
      'TOOL_UNRESOLVED',
      'Tool Grep is unavailable.',
      'Tool Grep is unavailable',
    ],
  ])(
    'blocks Create on an error-level %s and not on a warning',
    async (code, message, expected) => {
      let fixture = await mountCard(
        makeDraft({ diagnostics: [{ code, message, severity: 'error' }] }),
      );
      review(fixture);
      expect(blockerText(fixture)).toContain(expected);
      expect(buttonByText(fixture, 'Create bot').disabled).toBe(true);
      TestBed.resetTestingModule();

      fixture = await mountCard(
        makeDraft({ diagnostics: [{ code, message, severity: 'warning' }] }),
      );
      review(fixture);
      expect(blockerText(fixture)).toBe('');
      expect(buttonByText(fixture, 'Create bot').disabled).toBe(false);
    },
  );

  it('clears the tool blocker when an edit removes the tool', async () => {
    const fixture = await mountCard(
      makeDraft({
        diagnostics: [
          {
            code: 'TOOL_UNRESOLVED',
            message: 'Tool Grep is unavailable.',
            severity: 'error',
          },
        ],
      }),
    );
    review(fixture);
    buttonByText(fixture, 'Edit').click();
    fixture.detectChanges();
    const allow = Array.from(
      el(fixture).querySelectorAll<HTMLTextAreaElement>('textarea'),
    ).find((area) => area.value === 'Read\nGrep');
    if (!allow) throw new Error('Missing allowed tools field');
    allow.value = 'Read';
    allow.dispatchEvent(new Event('input'));
    buttonByText(fixture, 'Save draft edits').click();
    fixture.detectChanges();

    expect(blockerText(fixture)).not.toContain('Tool Grep');
  });

  it('rejects only the displayed version and loads the revision that arrived before the click', async () => {
    const fixture = await mountCard();
    currentDraft = makeDraft({
      draftRevision: 2,
      proposed: { ...makeDraft().proposed, name: 'New reviewer' },
    });
    rpcMock.call.mockResolvedValueOnce(
      new RpcResult(false, undefined, 'Changed', 'DRAFT_CHANGED'),
    );
    buttonByText(fixture, 'Reject').click();
    await flushMicrotasks();
    fixture.detectChanges();
    expect(rpcMock.call).toHaveBeenCalledWith('bots:draft-reject', {
      draftId: DRAFT_ID,
      draftRevision: 1,
    });
    expect(el(fixture).textContent).toContain('New reviewer');
    expect(el(fixture).textContent).toContain('has a new version');
  });

  const missingSkill = {
    code: 'SKILL_UNRESOLVED',
    skillId: 'pr-review-checklist',
    field: 'skills',
    severity: 'error',
    message: 'Skill pr-review-checklist is not installed.',
  } as const;
  const duplicateName = {
    code: 'DUPLICATE_NAME',
    field: 'name',
    severity: 'error',
    message: 'Name taken.',
  } as const;
  const catalogError = {
    code: 'CATALOG_UNAVAILABLE',
    message: 'Bot catalog is unavailable.',
    severity: 'error',
  } as const;
  const selectedModel = {
    kind: 'main',
    providerId: 'example',
    model: 'review',
  } as const;
  const runtimeError = {
    code: 'RUNTIME_UNRESOLVED',
    field: 'runtime',
    message: 'Selected runtime is unavailable.',
    severity: 'error',
  } as const;

  it('checks retained skills and model on Keep my edits without sharing the working diagnostics', async () => {
    const fixture = await mountCard(
      makeDraft({
        proposed: { ...makeDraft().proposed, runtime: selectedModel },
        diagnostics: [missingSkill],
      }),
    );
    buttonByText(fixture, 'Edit').click();
    fixture.detectChanges();
    const purpose = requireEl<HTMLTextAreaElement>(
      el(fixture),
      '[id^="bd-edit-desc-"]',
    );
    purpose.value = 'My review';
    purpose.dispatchEvent(new Event('input'));
    buttonByText(fixture, 'Save draft edits').click();
    fixture.detectChanges();
    currentDraft = makeDraft({
      draftRevision: 2,
      proposed: { ...makeDraft().proposed, skills: [] },
    });
    const client = TestBed.inject(BotDraftClient);
    await client.get(DRAFT_ID);
    fixture.detectChanges();
    rpcMock.call.mockResolvedValueOnce(
      new RpcResult(true, {
        draft: { ...currentDraft, diagnostics: [missingSkill, runtimeError] },
      }),
    );
    buttonByText(fixture, 'Keep my edits').click();
    await flushMicrotasks();
    fixture.detectChanges();
    expect(rpcMock.call).toHaveBeenCalledWith('bots:draft-get', {
      draftId: DRAFT_ID,
      selection: expect.objectContaining({
        skills: [missingSkill.skillId],
        runtime: selectedModel,
      }),
    });
    expect(client.draftFor(DRAFT_ID)()?.diagnostics).toEqual([]);
    expect(el(fixture).textContent).toContain('example · review');
    buttonByText(fixture, 'Remove from this bot').click();
    buttonByText(fixture, 'Use default model').click();
    fixture.detectChanges();
    expect(fixture.componentInstance['workingDefinition']()).toMatchObject({
      description: 'My review',
      skills: [],
      runtime: { kind: 'default' },
    });
  });

  it('offers the default model when the provider model lookup fails', async () => {
    const fixture = await mountCard(
      makeDraft({
        proposed: { ...makeDraft().proposed, runtime: selectedModel },
        diagnostics: [
          catalogError,
          {
            code: 'MODELS_UNAVAILABLE',
            message: 'Model check failed.',
            severity: 'warning',
          },
        ],
      }),
    );
    review(fixture);
    buttonByText(fixture, 'Use default model').click();
    fixture.detectChanges();
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(false);
    // A fresh refusal applies to Default, even though the proposal still names the provider.
    rpcMock.call.mockResolvedValueOnce(
      new RpcResult(false, undefined, catalogError.message, catalogError.code),
    );
    currentDraft = { ...currentDraft, diagnostics: [catalogError] };
    buttonByText(fixture, 'Create bot').click();
    await flushMicrotasks();
    fixture.detectChanges();
    expect(rpcMock.call).toHaveBeenLastCalledWith('bots:draft-get', {
      draftId: DRAFT_ID,
      selection: expect.objectContaining({ runtime: { kind: 'default' } }),
    });
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(true);
    currentDraft = { ...currentDraft, diagnostics: [] };
    buttonByText(fixture, 'Check again').click();
    await flushMicrotasks();
    fixture.detectChanges();
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(false);
    // A later conflict of the stored draft counts next to the local check.
    currentDraft = {
      ...currentDraft,
      diagnostics: [
        {
          code: 'REVISION_CONFLICT',
          message: 'Bot revision changed.',
          severity: 'error',
        },
      ],
    };
    await TestBed.inject(BotDraftClient).get(DRAFT_ID);
    fixture.detectChanges();
    expect(blockerText(fixture)).toContain(
      'Bot changed after this draft was made.',
    );
  });

  it.each([
    ['SKILL_UNRESOLVED', missingSkill, 'Remove from this bot'],
    ['INVALID_PARAMS', runtimeError, 'Use default model'],
    ['CATALOG_UNAVAILABLE', catalogError, 'Check again'],
  ] as const)(
    'refreshes working diagnostics after a %s refusal',
    async (code, diagnostic, action) => {
      const fixture = await mountCard(
        makeDraft({
          proposed: { ...makeDraft().proposed, runtime: selectedModel },
        }),
      );
      review(fixture);
      buttonByText(fixture, 'Edit').click();
      fixture.detectChanges();
      const purpose = requireEl<HTMLTextAreaElement>(
        el(fixture),
        '[id^="bd-edit-desc-"]',
      );
      purpose.value = 'Retained edit';
      purpose.dispatchEvent(new Event('input'));
      buttonByText(fixture, 'Save draft edits').click();
      fixture.detectChanges();
      currentDraft = { ...currentDraft, diagnostics: [diagnostic] };
      rpcMock.call.mockResolvedValueOnce(
        new RpcResult(false, undefined, diagnostic.message, code),
      );
      buttonByText(fixture, 'Create bot').click();
      await flushMicrotasks();
      fixture.detectChanges();
      expect(buttonByText(fixture, action).disabled).toBe(false);
      expect(fixture.componentInstance['workingDefinition']().description).toBe(
        'Retained edit',
      );
      expect(buttonByText(fixture, 'Create bot').disabled).toBe(true);
    },
  );

  it('keeps Check again available if the catalog refusal refresh also fails', async () => {
    const fixture = await mountCard();
    review(fixture);
    rpcMock.call
      .mockResolvedValueOnce(
        new RpcResult(
          false,
          undefined,
          catalogError.message,
          catalogError.code,
        ),
      )
      .mockResolvedValueOnce(
        new RpcResult(false, undefined, 'Connection lost.'),
      );
    buttonByText(fixture, 'Create bot').click();
    await flushMicrotasks();
    fixture.detectChanges();
    expect(el(fixture).textContent).toContain('Connection lost.');
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(true);
    buttonByText(fixture, 'Check again').click();
    await flushMicrotasks();
    fixture.detectChanges();
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(false);
  });

  it('reapplies refreshed name availability on Check again at the same revision', async () => {
    const fixture = await mountCard(
      makeDraft({ diagnostics: [duplicateName, missingSkill] }),
    );
    review(fixture);
    expect(blockerText(fixture)).toContain('Name in use');
    currentDraft = makeDraft();
    buttonByText(fixture, 'Check again').click();
    await flushMicrotasks();
    fixture.detectChanges();
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(false);
    currentDraft = makeDraft({ diagnostics: [duplicateName] });
    await TestBed.inject(BotDraftClient).get(DRAFT_ID);
    fixture.detectChanges();
    expect(blockerText(fixture)).toContain('Name in use');
  });

  it('freezes the inline name and ignores a late duplicate refusal after a revision arrives', async () => {
    const fixture = await mountCard(
      makeDraft({ diagnostics: [duplicateName] }),
    );
    review(fixture);
    fixture.componentInstance['applySuggestedName']();
    await flushMicrotasks();
    fixture.detectChanges();
    let answer: (value: unknown) => void = () => undefined;
    rpcMock.call.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    buttonByText(fixture, 'Create bot').click();
    fixture.detectChanges();
    expect(
      requireEl<HTMLInputElement>(el(fixture), '[id^="bd-name-"]').disabled,
    ).toBe(true);
    currentDraft = makeDraft({
      draftRevision: 2,
      proposed: { ...makeDraft().proposed, name: 'New name' },
    });
    await TestBed.inject(BotDraftClient).get(DRAFT_ID);
    fixture.detectChanges();
    await flushMicrotasks();
    answer(new RpcResult(false, undefined, 'Taken', 'DUPLICATE_NAME'));
    await flushMicrotasks();
    fixture.detectChanges();
    expect(fixture.componentInstance['nameCheckState']()).toBe('ok');
  });

  it('explains the disabled workspace choice on a create without a workspace', async () => {
    const fixture = await mountCard(
      makeDraft({
        workspaceLabel: null,
        proposed: { ...makeDraft().proposed, scope: 'user' },
      }),
    );
    const scope = requireEl<HTMLSelectElement>(
      el(fixture),
      '[id^="bd-scope-"]',
    );
    expect(
      requireEl<HTMLOptionElement>(scope, 'option[value="workspace"]').disabled,
    ).toBe(true);
    expect(
      requireEl(el(fixture), '#' + scope.getAttribute('aria-describedby'))
        .textContent,
    ).toContain('This draft has no workspace.');
  });

  it('asks for a new proposal when an expired draft cannot be renewed', async () => {
    const fixture = await mountCard(
      makeDraft({ status: 'expired', cannotRenew: true }),
    );
    expect(el(fixture).textContent).not.toContain('Review again');
    expect(el(fixture).textContent).toContain(
      'Ask the agent for a new proposal.',
    );
  });

  it.each([
    ['why', 'Why a bot is required.'],
    ['instr', 'Instructions are required.'],
  ])(
    'identifies the blank %s field before saving edits',
    async (field, message) => {
      const fixture = await mountCard();
      buttonByText(fixture, 'Edit').click();
      fixture.detectChanges();
      const area = requireEl<HTMLTextAreaElement>(
        el(fixture),
        '[id^="bd-edit-' + field + '-"]',
      );
      area.value = '  ';
      area.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      expect(el(fixture).textContent).toContain(message);
      expect(buttonByText(fixture, 'Save draft edits').disabled).toBe(true);
      expect(area.getAttribute('aria-invalid')).toBe('true');
      expect(
        requireEl(el(fixture), '#' + area.getAttribute('aria-describedby'))
          .textContent,
      ).toContain(message);
      area.value = 'Filled in';
      area.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      expect(area.getAttribute('aria-invalid')).not.toBe('true');
      expect(area.hasAttribute('aria-describedby')).toBe(false);
    },
  );

  it('only opens Bots for an updated bot that is off', async () => {
    const fixture = await mountCard(
      makeDraft({
        operation: 'update',
        status: 'updated',
        result: { botId: BOT_ID, enabled: false, revision: 2 },
      }),
    );
    expect(buttonByText(fixture, 'Open in Bots')).toBeTruthy();
    expect(el(fixture).textContent).not.toContain('Talk to bot');
    expect(el(fixture).textContent).not.toContain('Turn on and talk');
  });

  it('labels draft notes without counting them as changes to the bot', async () => {
    const fixture = await mountCard(
      makeDraft({
        operation: 'update',
        target: {
          botId: BOT_ID,
          enabled: false,
          baseRevision: 1,
          current: { ...makeDraft().proposed, triggerNotes: [] },
        },
      }),
    );
    review(fixture);
    expect(el(fixture).textContent).toContain('Draft notes');
    expect(el(fixture).textContent).toContain('stay with this draft');
    expect(el(fixture).textContent).toContain('0 of 9 fields change');
  });

  it('checks the draft again when the catalog was unavailable', async () => {
    const fixture = await mountCard(
      makeDraft({
        diagnostics: [
          {
            code: 'CATALOG_UNAVAILABLE',
            message: 'Bot catalog is unavailable.',
            severity: 'error',
          },
        ],
      }),
    );
    review(fixture);
    currentDraft = makeDraft();
    buttonByText(fixture, 'Check again').click();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(buttonByText(fixture, 'Create bot').disabled).toBe(false);
  });

  it('lets the default model replace a model that the host could not check', async () => {
    const fixture = await mountCard(
      makeDraft({
        proposed: {
          ...makeDraft().proposed,
          runtime: {
            kind: 'lane',
            target: { kind: 'system', cli: 'codex' },
          },
        },
        diagnostics: [
          {
            code: 'CATALOG_UNAVAILABLE',
            message: 'Bot catalog is unavailable.',
            severity: 'error',
          },
          {
            code: 'RUNTIME_UNRESOLVED',
            field: 'runtime',
            message: 'Selected runtime is unavailable.',
            severity: 'error',
          },
        ],
      }),
    );
    review(fixture);
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(true);
    expect(buttonByText(fixture, 'Check again')).toBeTruthy();
    buttonByText(fixture, 'Use default model').click();
    fixture.detectChanges();
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(false);
  });

  it('ignores a name check that ends after a new version of the draft', async () => {
    const fixture = await mountCard();
    buttonByText(fixture, 'Edit').click();
    fixture.detectChanges();
    let answer: (value: unknown) => void = () => undefined;
    rpcMock.call.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    fixture.componentInstance['cancelEdit']();
    expect(rpcMock.call).toHaveBeenLastCalledWith(
      'bots:draft-check-name',
      expect.anything(),
    );
    currentDraft = makeDraft({
      draftRevision: makeDraft().draftRevision + 1,
      proposed: { ...makeDraft().proposed, name: 'Another free name' },
    });
    TestBed.inject(BotDraftClient).handleMessage({
      type: 'bots:draft-changed',
      payload: { draftId: DRAFT_ID },
    });
    await flushMicrotasks();
    fixture.detectChanges();
    answer(new RpcResult(true, { available: false }));
    await flushMicrotasks();
    fixture.detectChanges();
    expect(fixture.componentInstance['workingDefinition']().name).toBe(
      'Another free name',
    );
    expect(fixture.componentInstance['nameCheckState']()).toBe('ok');
  });

  it('says that the save may still run on an accept timeout and shows the real state', async () => {
    const fixture = await mountCard();
    review(fixture);
    rpcMock.call.mockResolvedValueOnce(
      new RpcResult(false, undefined, 'RPC timeout: bots:draft-accept'),
    );
    buttonByText(fixture, 'Create bot').click();
    await flushMicrotasks();
    fixture.detectChanges();

    // The refetch still reads pending: the text says the save is unconfirmed.
    expect(el(fixture).textContent).toContain('has not confirmed the save');
    expect(el(fixture).textContent).not.toContain('Create failed.');
    expect(rpcMock.call).toHaveBeenLastCalledWith('bots:draft-get', {
      draftId: DRAFT_ID,
    });

    // The save ends later: the push replaces the message with the result.
    currentDraft = makeDraft({
      status: 'created',
      result: { botId: BOT_ID, revision: 1, enabled: false },
    });
    TestBed.inject(BotDraftClient).handleMessage({
      type: 'bots:draft-changed',
      payload: { draftId: DRAFT_ID },
    });
    await flushMicrotasks();
    fixture.detectChanges();
    expect(el(fixture).textContent).toContain('Created · off');
    expect(el(fixture).textContent).not.toContain('confirmed the save');
  });

  it('asks for the whole review again when a draft is renewed', async () => {
    const fixture = await mountCard();
    review(fixture);
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(false);

    const client = TestBed.inject(BotDraftClient);
    currentDraft = makeDraft({ status: 'expired' });
    await client.get(DRAFT_ID);
    fixture.detectChanges();

    const renewed = makeDraft({
      draftRevision: 2,
      diagnostics: [
        {
          code: 'DUPLICATE_NAME',
          field: 'name',
          severity: 'error',
          message: 'A bot with this name already exists.',
        },
      ],
    });
    rpcMock.call.mockResolvedValueOnce(new RpcResult(true, { draft: renewed }));
    buttonByText(fixture, 'Review again').click();
    await flushMicrotasks();
    fixture.detectChanges();

    const blockers = blockerText(fixture);
    expect(blockers).toContain('Name in use.');
    expect(blockers).toContain('Instructions: click Show full text');
    expect(blockers).toContain('Details: click Details');
    // A renewal bumps the revision, so the new-version notice asks for a re-read.
    expect(el(fixture).textContent).toContain('has a new version');
  });

  it('renders all chat-card-states: created on, updated, execution unavailable, rejected, expired + renew, superseded, create failed + retry, remote client, desktop control, and agent-edited conflict', async () => {
    // 1. Created, turned on
    let fixture = await mountCard(
      makeDraft({
        status: 'created',
        result: { botId: BOT_ID, revision: 1, enabled: true },
      }),
    );
    const talkSpy = jest.fn();
    fixture.componentInstance.talkToBot.subscribe(talkSpy);
    expect(el(fixture).textContent).toContain('Created · on');
    buttonByText(fixture, 'Talk to bot').click();
    expect(talkSpy).toHaveBeenCalledWith({ botId: BOT_ID });
    TestBed.resetTestingModule();

    // 2. Updated
    fixture = await mountCard(
      makeDraft({
        status: 'updated',
        operation: 'update',
        result: { botId: BOT_ID, revision: 5, enabled: true },
      }),
    );
    expect(el(fixture).textContent).toContain('Updated · stays on');
    TestBed.resetTestingModule();

    // 3. Created, execution unavailable -> Open in Bots only
    fixture = await mountCard(
      makeDraft({
        status: 'created',
        result: { botId: BOT_ID, revision: 1, enabled: false },
      }),
      { executionAvailable: false },
    );
    expect(el(fixture).textContent).toContain(
      'Bot conversations are not available in this version.',
    );
    expect(el(fixture).textContent).not.toContain('Turn on and talk');
    const openBotsSpy = jest.fn();
    fixture.componentInstance.openInBots.subscribe(openBotsSpy);
    buttonByText(fixture, 'Open in Bots').click();
    expect(openBotsSpy).toHaveBeenCalledWith({ botId: BOT_ID });
    TestBed.resetTestingModule();

    // 5. Rejected
    fixture = await mountCard(makeDraft({ status: 'rejected' }));
    expect(el(fixture).textContent).toContain('Rejected');
    expect(el(fixture).textContent).toContain('You rejected this draft.');
    TestBed.resetTestingModule();

    // 6. Expired -> Review again
    fixture = await mountCard(makeDraft({ status: 'expired' }));
    expect(el(fixture).textContent).toContain('Expired');
    buttonByText(fixture, 'Review again').click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    expect(rpcMock.call).toHaveBeenCalledWith('bots:draft-renew', {
      draftId: DRAFT_ID,
    });
    expect(el(fixture).textContent).toContain('Draft · not created');
    TestBed.resetTestingModule();

    // 7. Superseded -> Go to the newer draft
    fixture = await mountCard(
      makeDraft({ status: 'superseded', supersededBy: NEWER_DRAFT_ID }),
    );
    expect(el(fixture).textContent).toContain('Replaced by a newer draft');
    TestBed.resetTestingModule();

    // 8. Remote client: every draft method is desktop only, so nothing is sent
    isRemoteClient = true;
    rpcMock.call.mockClear();
    fixture = await mountCard(makeDraft());
    expect(el(fixture).textContent).toContain(
      'Review this bot draft in the Ptah desktop app.',
    );
    expect(el(fixture).querySelector('button')).toBeNull();
    expect(rpcMock.call).not.toHaveBeenCalled();
    isRemoteClient = false;
    TestBed.resetTestingModule();

    // 9. Create failed + Retry, then Desktop control (DESKTOP_CONTROL_ACTIVE)
    fixture = await mountCard(makeDraft());
    buttonByText(fixture, 'Show full text').click();
    buttonByText(fixture, 'Details').click();
    fixture.detectChanges();

    rpcMock.call.mockResolvedValueOnce(
      new RpcResult(false, undefined, 'Data store is busy'),
    );
    buttonByText(fixture, 'Create bot').click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    expect(el(fixture).textContent).toContain('Create failed.');
    expect(el(fixture).textContent).toContain('Data store is busy');

    rpcMock.call.mockResolvedValueOnce(
      new RpcResult(
        false,
        undefined,
        'Desktop control active',
        'DESKTOP_CONTROL_ACTIVE',
      ),
    );
    buttonByText(fixture, 'Create bot').click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    expect(el(fixture).textContent).toContain(
      'An agent controls this desktop. Stop desktop control to create this bot.',
    );
    // The user can try again after stopping desktop control.
    expect(buttonByText(fixture, 'Create bot').disabled).toBe(false);
    TestBed.resetTestingModule();

    // 10. Agent changed an edited draft -> Keep my edits / Show changes
    fixture = await mountCard(makeDraft());
    buttonByText(fixture, 'Edit').click();
    fixture.detectChanges();
    const editName = requireEl<HTMLInputElement>(
      el(fixture),
      `[id^="bd-edit-name-"]`,
    );
    editName.value = 'My Edited Reviewer';
    editName.dispatchEvent(new Event('input'));
    buttonByText(fixture, 'Save draft edits').click();
    await flushMicrotasks();
    fixture.detectChanges();

    currentDraft = makeDraft({
      draftRevision: 2,
      proposed: { ...makeDraft().proposed, name: 'Agent Revised Reviewer' },
    });
    const client = TestBed.inject(BotDraftClient);
    client.handleMessage({
      type: 'bots:draft-changed',
      payload: { draftId: DRAFT_ID },
    });
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(el(fixture).textContent).toContain(
      'The agent changed this draft after you edited it.',
    );
    buttonByText(fixture, 'Show changes').click();
    fixture.detectChanges();
    expect(el(fixture).textContent).toContain('Agent Revised Reviewer');
    buttonByText(fixture, 'Keep my edits').click();
    fixture.detectChanges();
    expect(el(fixture).textContent).toContain('My Edited Reviewer');
  });

  it('shows hidden characters as markers and sends the stored text on accept', async () => {
    const stored = `Read the diff.\nSkip\u200B nothing.`;
    const draft = makeDraft({
      proposed: {
        ...makeDraft().proposed,
        instructions: stored,
        toolRequirements: { allow: ['Read\u200B'], deny: ['\uFEFFBash'] },
      },
      hiddenCharacters: [
        { field: 'instructions', codePoint: 'U+200B', count: 1 },
        { field: 'toolRequirements', codePoint: 'U+200B', count: 1 },
        { field: 'toolRequirements', codePoint: 'U+FEFF', count: 1 },
      ],
      hints: [
        {
          code: 'hidden-characters-removed',
          field: 'description',
          detail: 'Removed 2 hidden characters.',
        },
      ],
    });
    const fixture = await mountCard(draft);
    const root = el(fixture);

    const notice = requireEl(root, '[aria-label="Hidden characters"]');
    expect(notice.textContent).toContain('Instructions:');
    expect(notice.textContent).toContain('U+FEFF');
    expect(root.textContent).toContain('Hidden characters removed');
    expect(root.textContent).toContain('Skip⟦U+200B⟧ nothing.');
    expect(root.textContent).toContain('Read⟦U+200B⟧');
    expect(root.textContent).not.toContain('\u200B');

    // An edit of another field starts from the stored text and keeps it.
    buttonByText(fixture, 'Edit').click();
    fixture.detectChanges();
    expect(
      requireEl<HTMLTextAreaElement>(root, `[id^="bd-edit-instr-"]`).value,
    ).toBe(stored);
    expect(root.querySelector('[aria-label="Hidden characters"]')).toBeTruthy();
    const purpose = requireEl<HTMLTextAreaElement>(
      root,
      `[id^="bd-edit-desc-"]`,
    );
    purpose.value = 'My purpose';
    purpose.dispatchEvent(new Event('input'));
    buttonByText(fixture, 'Save draft edits').click();
    fixture.detectChanges();
    buttonByText(fixture, 'Show full text').click();
    buttonByText(fixture, 'Details').click();
    fixture.detectChanges();
    buttonByText(fixture, 'Create bot').click();
    await flushMicrotasks();

    const accept = rpcMock.call.mock.calls.find(
      ([method]) => method === 'bots:draft-accept',
    );
    const params = accept?.[1] as BotDraftAcceptParams;
    expect(params.definition.instructions).toBe(stored);
    expect(params.definition.toolRequirements).toEqual({
      allow: ['Read\u200B'],
      deny: ['\uFEFFBash'],
    });
    expect(params.definition.description).toBe('My purpose');
    expect(JSON.stringify(params)).not.toContain('⟦');
  });

  it('creates and turns on only from its own button', async () => {
    const fixture = await mountCard();
    buttonByText(fixture, 'Show full text').click();
    buttonByText(fixture, 'Details').click();
    fixture.detectChanges();
    expect(rpcMock.call.mock.calls.map(([method]) => method)).toEqual([
      'bots:draft-get',
    ]);

    buttonByText(fixture, 'Create and turn on').click();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(rpcMock.call).toHaveBeenCalledWith(
      'bots:draft-accept',
      expect.objectContaining({ enableAfterCreate: true }),
      { timeout: 90_000 },
    );
    expect(el(fixture).textContent).toContain('Created · on');
  });

  it('turns on a created bot, then asks to open its conversation; shows failures', async () => {
    const fixture = await mountCard(
      makeDraft({
        status: 'created',
        result: { botId: BOT_ID, revision: 1, enabled: false },
      }),
    );
    const root = el(fixture);
    const talk = jest.fn();
    fixture.componentInstance.talkToBot.subscribe(talk);
    const press = async () => {
      buttonByText(fixture, 'Turn on and talk').click();
      await flushMicrotasks();
      fixture.detectChanges();
    };

    rpcMock.call.mockResolvedValueOnce(
      new RpcResult(false, undefined, 'x', 'DESKTOP_CONTROL_ACTIVE'),
    );
    await press();
    expect(root.textContent).toContain(
      'Stop desktop control to turn on this bot.',
    );

    rpcMock.call.mockResolvedValueOnce(
      new RpcResult(
        false,
        undefined,
        'Additional confirmation is required. (confirmations: autoApproval)',
        'CONFIRMATION_REQUIRED',
      ),
    );
    await press();
    expect(root.textContent).toContain('Turn on failed.');
    expect(root.textContent).toContain('(confirmations: autoApproval)');
    expect(talk).not.toHaveBeenCalled();

    await press();
    expect(rpcMock.call).toHaveBeenLastCalledWith('bots:draft-enable', {
      draftId: DRAFT_ID,
    });
    expect(talk).toHaveBeenCalledWith({ botId: BOT_ID });
    expect(buttonByText(fixture, 'Talk to bot')).toBeTruthy();
  });

  it.each([
    [
      'REVISION_CONFLICT',
      { revision: 2, changedSinceAccept: true },
      'turn it on in Bots.',
      false,
    ],
    ['NOT_FOUND', { revision: 1, removed: true }, 'You deleted', false],
    ['REVISION_CONFLICT', null, 'Turn on failed.', true],
    ['REVISION_CONFLICT', 'throws', 'Turn on failed.', true],
  ] as const)(
    'reloads the card when turning on fails with %s (%j)',
    async (code, change, expected, canRetry) => {
      const created = makeDraft({
        status: 'created',
        result: { botId: BOT_ID, revision: 1, enabled: false },
      });
      const fixture = await mountCard(created);
      const talk = jest.fn();
      fixture.componentInstance.talkToBot.subscribe(talk);
      rpcMock.call.mockResolvedValueOnce(
        new RpcResult(false, undefined, 'Host refused.', code),
      );
      if (change === 'throws')
        rpcMock.call.mockRejectedValueOnce(new Error('Bridge closed'));
      else
        rpcMock.call.mockResolvedValueOnce(
          change
            ? new RpcResult(true, {
                draft: {
                  ...created,
                  result: { botId: BOT_ID, enabled: false, ...change },
                },
              })
            : new RpcResult(false, undefined, 'Offline'),
        );
      buttonByText(fixture, 'Turn on and talk').click();
      await flushMicrotasks();
      fixture.detectChanges();
      const text = el(fixture).textContent;
      expect(rpcMock.call).toHaveBeenLastCalledWith('bots:draft-get', {
        draftId: DRAFT_ID,
      });
      expect(text).toContain(expected);
      expect(text?.includes('Host refused.')).toBe(canRetry);
      expect(text?.includes('Turn on and talk')).toBe(canRetry);
      if (canRetry)
        expect(buttonByText(fixture, 'Turn on and talk').disabled).toBe(false);
      expect(talk).not.toHaveBeenCalled();
    },
  );

  it('blocks a user-wide bot with workspace memory', async () => {
    const fixture = await mountCard();
    for (const [id, value] of [
      ['mem', 'workspace'],
      ['scope', 'user'],
    ]) {
      const select = requireEl<HTMLSelectElement>(
        el(fixture),
        `[id^="bd-${id}-"]`,
      );
      select.value = value;
      select.dispatchEvent(new Event('change'));
    }
    fixture.detectChanges();
    expect(el(fixture).textContent).toContain('a user-wide bot needs Private');
  });

  describe('action failures', () => {
    const ACTION = 'Create bot';

    async function failAccept(
      error: string,
      code?: ConstructorParameters<typeof RpcResult>[3],
    ): Promise<ComponentFixture<BotDraftCardComponent>> {
      const fixture = await mountCard();
      review(fixture);
      rpcMock.call.mockResolvedValueOnce(
        new RpcResult(false, undefined, error, code),
      );
      buttonByText(fixture, ACTION).click();
      await flushMicrotasks();
      fixture.detectChanges();
      return fixture;
    }

    it.each([
      ['Data store is busy', undefined, 'Create failed.'],
      ['x', 'DESKTOP_CONTROL_ACTIVE', 'An agent controls this desktop.'],
      ['x', 'REVISION_CONFLICT', 'can no longer be saved.'],
    ] as const)(
      'shows "%s" %s once, as an alert in the footer',
      async (error, code, expected) => {
        const fixture = await failAccept(error, code);
        const alerts = el(fixture).querySelectorAll('[role="alert"]');
        expect(alerts).toHaveLength(1);
        expect(alerts[0].textContent).toContain(expected);
        expect(alerts[0].closest('.bd-foot')).toBe(
          buttonByText(fixture, ACTION).closest('.bd-foot'),
        );
        // No live region around it, and no live list that says the same.
        expect(
          alerts[0].parentElement?.closest('[role="status"], [aria-live]'),
        ).toBeNull();
        expect(el(fixture).querySelector('.bd-blockers[aria-live]')).toBeNull();
      },
    );

    it('shows a failed "Turn on" outside the status text', async () => {
      const fixture = await mountCard(
        makeDraft({
          status: 'created',
          result: { botId: BOT_ID, revision: 1, enabled: false },
        }),
      );
      rpcMock.call.mockResolvedValueOnce(
        new RpcResult(false, undefined, 'x', 'DESKTOP_CONTROL_ACTIVE'),
      );
      buttonByText(fixture, 'Turn on and talk').click();
      await flushMicrotasks();
      fixture.detectChanges();
      const alert = requireEl(el(fixture), '.bd-foot [role="alert"]');
      expect(alert.closest('[role="status"]')).toBeNull();
    });

    it('gives focus back to the pressed button', async () => {
      const fixture = await mountCard();
      review(fixture);
      rpcMock.call.mockImplementationOnce(async () => {
        // Chromium drops focus from a button that becomes disabled.
        (document.activeElement as HTMLElement).blur();
        return new RpcResult(false, undefined, 'Data store is busy');
      });
      const button = buttonByText(fixture, ACTION);
      button.focus();
      button.click();
      await flushMicrotasks();
      fixture.detectChanges();
      expect(document.activeElement).toBe(button);
    });

    it('moves focus to the title when the pressed button stays disabled', async () => {
      const fixture = await mountCard();
      review(fixture);
      rpcMock.call.mockImplementationOnce(async () => {
        (document.activeElement as HTMLElement).blur();
        return new RpcResult(false, undefined, 'x', 'REVISION_CONFLICT');
      });
      const button = buttonByText(fixture, ACTION);
      button.focus();
      button.click();
      await flushMicrotasks();
      fixture.detectChanges();
      expect(button.isConnected && !button.disabled).toBe(false);
      expect(document.activeElement).toBe(requireEl(el(fixture), '.bd-title'));
    });

    it.each([
      [
        'Turn on and talk',
        {
          status: 'created' as const,
          result: { botId: BOT_ID, revision: 1, enabled: false },
        },
      ],
      [
        'Check again',
        {
          diagnostics: [
            {
              code: 'CATALOG_UNAVAILABLE' as const,
              message: 'Bot catalog is unavailable.',
              severity: 'error' as const,
            },
          ],
        },
      ],
    ])('gives focus back to "%s" after a failure', async (name, draft) => {
      const fixture = await mountCard(makeDraft(draft));
      rpcMock.call.mockImplementationOnce(async () => {
        (document.activeElement as HTMLElement).blur();
        return new RpcResult(false, undefined, 'Data store is busy');
      });
      const button = buttonByText(fixture, name);
      button.focus();
      button.click();
      await flushMicrotasks();
      fixture.detectChanges();
      expect(document.activeElement).toBe(button);
    });
  });

  it.each([
    ['the title replaces a visible button', undefined, 10, 1],
    ['the user scrolled away', undefined, -900, 0],
    [
      'the button stays, disabled, next to its error',
      'REVISION_CONFLICT',
      10,
      0,
    ],
  ] as const)(
    'scrolls to the title only when needed: %s',
    async (_case, code, top, scrolls) => {
      const scrollIntoView = jest.fn();
      HTMLElement.prototype.scrollIntoView = scrollIntoView;
      const fixture = await mountCard();
      review(fixture);
      const button = buttonByText(fixture, 'Create bot');
      const box = { top, bottom: top + 30 } as DOMRect;
      jest.spyOn(button, 'getBoundingClientRect').mockReturnValue(box);
      jest
        .spyOn(
          requireEl(el(fixture), '[data-bot-draft-id]'),
          'getBoundingClientRect',
        )
        .mockReturnValue(box);
      if (code) {
        rpcMock.call.mockImplementationOnce(async () => {
          (document.activeElement as HTMLElement).blur();
          return new RpcResult(false, undefined, 'x', code);
        });
      }
      button.focus();
      button.click();
      await flushMicrotasks();
      fixture.detectChanges();
      const title = requireEl(el(fixture), '.bd-title');
      expect(document.activeElement).toBe(title);
      expect(scrollIntoView).toHaveBeenCalledTimes(scrolls);
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    },
  );

  it.each([
    ['Reject', 'Rejected'],
    ['Create bot', 'Created · off'],
  ])('moves focus to the title of the result after %s', async (name, state) => {
    const fixture = await mountCard();
    review(fixture);
    const button = buttonByText(fixture, name);
    button.focus();
    button.click();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(el(fixture).textContent).toContain(state);
    expect(document.activeElement).toBe(requireEl(el(fixture), '.bd-title'));
  });

  it('leaves focus alone when the user moved it during the save', async () => {
    const fixture = await mountCard();
    review(fixture);
    const other = document.body.appendChild(document.createElement('button'));
    buttonByText(fixture, 'Create bot').click();
    other.focus();
    await flushMicrotasks();
    fixture.detectChanges();
    expect(document.activeElement).toBe(other);
    other.remove();
  });

  it('goes to the title of the newer draft, or says that it is not on the page', async () => {
    const fixture = await mountCard(
      makeDraft({ status: 'superseded', supersededBy: NEWER_DRAFT_ID }),
    );
    const go = () => {
      buttonByText(fixture, 'Go to the newer draft').click();
      fixture.detectChanges();
    };
    go();
    expect(requireEl(el(fixture), '[role="alert"]').textContent).toContain(
      'The newer draft is not shown on this page.',
    );

    const newer = document.body.appendChild(document.createElement('article'));
    newer.dataset['botDraftId'] = NEWER_DRAFT_ID;
    newer.innerHTML = '<h3 class="bd-title" tabindex="-1">Newer</h3>';
    go();
    expect(document.activeElement).toBe(newer.querySelector('h3'));
    expect(el(fixture).querySelector('[role="alert"]')).toBeNull();
    newer.remove();
  });

  it('lets user-written text choose its own direction', async () => {
    const arabic = 'اقرأ الملف README.md ثم اكتب.';
    const proposed = {
      ...makeDraft().proposed,
      name: `${arabic}1`,
      whyBot: `${arabic}2`,
      description: `${arabic}3`,
      instructions: `${arabic}4`,
    };
    const fixture = await mountCard(
      makeDraft({
        proposed,
        hints: [
          {
            code: 'link',
            field: 'instructions',
            line: 1,
            detail: `${arabic}5`,
          },
        ],
      }),
    );
    const own = Array.from(
      el(fixture).querySelectorAll<HTMLElement>('[dir="auto"]'),
    ).map((node) => node.textContent?.trim());
    for (const n of [1, 2, 3, 4, 5]) expect(own).toContain(`${arabic}${n}`);
    expect(el(fixture).textContent?.replace(/\s+/g, ' ')).toContain(
      `Line 1: ${arabic}5`,
    );

    buttonByText(fixture, 'Edit').click();
    fixture.detectChanges();
    for (const field of ['name', 'why', 'desc', 'instr']) {
      expect(requireEl(el(fixture), `[id^="bd-edit-${field}-"]`).dir).toBe(
        'auto',
      );
    }
  });

  it('offers the same missing skill actions for a legacy not-found diagnostic', async () => {
    const fixture = await mountCard(
      makeDraft({
        diagnostics: [
          {
            code: 'SKILL_NOT_FOUND',
            field: 'skills',
            severity: 'error',
            message: '`pr-review-checklist` is not installed and not found.',
          },
        ],
      }),
    );
    expect(el(fixture).textContent?.replace(/\s+/g, ' ')).toContain(
      'The skill pr-review-checklist is not installed. Install it in Skills & Plugins or remove it from this bot.',
    );
  });

  it.each([
    ['bd-hints-title', 'need'],
    ['bd-blockers', 'err'],
    ['bd-agent-label', 'run'],
  ])('writes .%s in the readable %s ink', (rule, ink) => {
    const css = readFileSync(
      join(__dirname, 'bot-draft-card.component.css'),
      'utf8',
    );
    // The raw daisyUI status colours measure 1.7 to 4.1:1 in the light theme.
    const body = new RegExp(`\\.${rule} \\{([^}]*)\\}`).exec(css)?.[1];
    expect(body).toContain(`color: var(--state-ink-${ink},`);
  });

  it('enlarges targets on touch and phone windows only, and leaves room for the focus ring', () => {
    const css = readFileSync(
      join(__dirname, 'bot-draft-card.component.css'),
      'utf8',
    );
    expect(css).toContain(':focus-visible');
    expect(css).toMatch(/\.bd-foot button \{\s*scroll-margin-block:/);
    const [desktop, touch] = css.split('@media (pointer: coarse)');
    // The UI library reads these tokens; a min-height rule here loses to it.
    expect(touch).toContain('--ptah-control-h-sm: var(--ptah-touch-target)');
    expect(touch).toContain('--ptah-control-h-xs: var(--ptah-touch-target)');
    expect(desktop).not.toMatch(/--ptah-touch-target|44px/);
  });

  it('renders BotDraftCardComponent inside ExecutionNodeComponent for ptah_bot_propose and opens the bot tab or the Bots page', async () => {
    const navigateToSurface = jest.fn(async () => 'navigated');
    const openFromChat = jest.fn(async () => undefined);
    currentDraft = makeDraft({
      status: 'created',
      result: { botId: BOT_ID, revision: 1, enabled: true },
    });
    TestBed.configureTestingModule({
      imports: [ExecutionNodeComponent],
      providers: [
        { provide: AppStateManager, useValue: { openMarketplace: jest.fn() } },
        BotDraftClient,
        { provide: SURFACE_ACTIVE, useValue: signal(true) },
        { provide: FILE_LINK_OPENER, useValue: { open: jest.fn() } },
        { provide: ClaudeRpcService, useValue: rpcMock },
        { provide: SurfaceRouterService, useValue: { navigateToSurface } },
        { provide: BotTabLauncherService, useValue: { openFromChat } },
        {
          provide: VSCodeService,
          useValue: {
            config: configSignal,
            isRemoteClient: false,
            isAvailableRemotely: () => true,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(ExecutionNodeComponent);
    const node = {
      id: 'tool-bot-propose',
      type: 'tool',
      status: 'complete',
      content: null,
      toolName: 'mcp__ptah__ptah_bot_propose',
      toolCallId: 'toolu_bot_1',
      toolInput: { draft: currentDraft.proposed },
      toolOutput: JSON.stringify({
        draftId: DRAFT_ID,
        status: 'pending-review',
      }),
      children: [],
    } as unknown as ExecutionNode;
    fixture.componentRef.setInput('node', node);
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    const card = (fixture.nativeElement as HTMLElement).querySelector(
      'ptah-bot-draft-card',
    );
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('PR Reviewer');

    const press = (text: string) =>
      Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll('button'),
      )
        .find((button) => button.textContent?.includes(text))
        ?.click();
    press('Talk to bot');
    expect(openFromChat).toHaveBeenCalledWith(BOT_ID);
    expect(navigateToSurface).not.toHaveBeenCalled();
    press('Open in Bots');
    expect(navigateToSurface).toHaveBeenLastCalledWith('bots', [], {
      queryParams: { botId: BOT_ID },
    });

    fixture.componentRef.setInput('node', {
      ...node,
      toolOutput: '\uFEFFDRAFT_LIMIT: \n review\uFEFF the open drafts first. ',
    });
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'Bot draft failed. ⟦U+FEFF⟧DRAFT_LIMIT: review⟦U+FEFF⟧ the open drafts first.',
    );

    // An MCP content array works the same, as plain text of limited length.
    fixture.componentRef.setInput('node', {
      ...node,
      isError: true,
      toolOutput: [{ type: 'text', text: `<b>No</b>\n${'x'.repeat(5_000)}` }],
    });
    fixture.detectChanges();
    const issue = requireEl(fixture.nativeElement, '.bd-issue-msg');
    expect(issue.querySelector('b')).toBeNull();
    expect(issue.textContent).toContain('<b>No</b> x');
    expect(issue.textContent?.length).toBeLessThan(360);

    // A result object is not a sentence for the user.
    fixture.componentRef.setInput('node', { ...node, toolOutput: '{"a":1}' });
    fixture.detectChanges();
    expect(
      requireEl(fixture.nativeElement, '.bd-issue-msg').textContent,
    ).toContain('Could not propose a bot draft.');
  });

  it.each([
    {
      proposer: {
        sessionKind: 'top-level' as const,
        sessionTitle: 'Set up PR reviews',
      },
      expected: 'Proposed in Set up PR reviews',
      forbidden: 'child session',
    },
    {
      proposer: { sessionKind: 'top-level' as const, sessionTitle: null },
      expected: 'Proposed in this chat',
      forbidden: 'child session',
    },
    {
      proposer: {
        sessionKind: 'child' as const,
        sessionTitle: 'Review worker',
      },
      expected: 'Proposed in Review worker · child session',
      forbidden: null,
    },
    {
      proposer: { sessionKind: 'child' as const, sessionTitle: null },
      expected: 'Proposed in this chat · child session',
      forbidden: null,
    },
  ])(
    'shows proposer header subline ($expected)',
    async ({ proposer, expected, forbidden }) => {
      const fixture = await mountCard(makeDraft({ proposer }));
      const sub = requireEl<HTMLElement>(
        el(fixture),
        '.bd-sub',
      ).textContent?.trim();
      expect(sub).toBe(expected);
      if (forbidden) {
        expect(sub).not.toContain(forbidden);
      }
    },
  );
});
