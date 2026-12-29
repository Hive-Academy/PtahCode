import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  ClaudeRpcService,
  VSCodeService,
  WorkspaceScopeService,
} from '@ptah-extension/core';
import {
  MESSAGE_TYPES,
  type HarnessSkillDraftView,
  type RpcUserErrorCode,
} from '@ptah-extension/shared';
import { MarketplaceInventoryStore } from '../../data/marketplace-inventory.store';
import { SkillDraftsReviewComponent } from './skill-drafts-review.component';

function ok<T>(data: T) {
  return {
    success: true,
    data,
    error: undefined as string | undefined,
    errorCode: undefined as RpcUserErrorCode | undefined,
    isSuccess: (): boolean => data !== undefined,
  };
}

function fail(error: string, errorCode?: RpcUserErrorCode) {
  return {
    success: false,
    data: undefined,
    error,
    errorCode,
    isSuccess: (): boolean => false,
  };
}

function makeDraft(
  overrides: Partial<HarnessSkillDraftView> = {},
): HarnessSkillDraftView {
  return {
    draftId: 'draft-1',
    skillId: 'ptah-harness-helper',
    name: 'release-helper',
    description: 'Automates release checklist validation.',
    scope: 'workspace',
    workspaceRoot: '/repo/ptah',
    workspaceName: 'PtahCode',
    destinationPath:
      '/repo/ptah/.ptah/plugins/ptah-harness-release-helper/SKILL.md',
    allowedTools: ['Read', 'Grep'],
    content: '# Release Helper\nRun checks before tagging.\n',
    contentHash: 'hash-v1',
    hiddenCharacters: [],
    proposedBy: { kind: 'agent', sessionId: 'session-1234567890' },
    createdAt: '2026-12-28T10:15:00.000Z',
    conflict: 'none',
    ...overrides,
  };
}

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('Expected element to be rendered');
  }
  return value;
}

describe('SkillDraftsReviewComponent', () => {
  let fixture: ComponentFixture<SkillDraftsReviewComponent>;
  let calls: { method: string; params: unknown }[];
  let responders: Map<string, (params: unknown) => unknown>;
  let vscodeStub: { isElectron: boolean; isRemoteClient: boolean };
  let inventoryMock: { notifyContentChanged: jest.Mock };
  let workspaceGeneration: ReturnType<typeof signal<number>>;

  const q = <T extends Element = HTMLElement>(selector: string): T | null =>
    fixture.nativeElement.querySelector(selector);
  const qa = <T extends Element = HTMLElement>(selector: string): T[] =>
    Array.from(fixture.nativeElement.querySelectorAll(selector));

  const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
    fixture.detectChanges();
  };

  const mount = async (): Promise<void> => {
    fixture = TestBed.createComponent(SkillDraftsReviewComponent);
    fixture.detectChanges();
    await settle();
  };

  const click = async (element: HTMLElement): Promise<void> => {
    element.click();
    await settle();
  };

  beforeEach(() => {
    calls = [];
    responders = new Map();
    vscodeStub = { isElectron: true, isRemoteClient: false };
    inventoryMock = { notifyContentChanged: jest.fn() };
    workspaceGeneration = signal(0);

    responders.set('harness:skill-drafts-list', () => ok({ drafts: [] }));

    TestBed.configureTestingModule({
      providers: [
        {
          provide: ClaudeRpcService,
          useValue: {
            call: jest.fn((method: string, params: unknown) => {
              calls.push({ method, params });
              const handler = responders.get(method);
              return Promise.resolve(
                handler ? handler(params) : fail(`No responder for ${method}`),
              );
            }),
          },
        },
        { provide: VSCodeService, useValue: vscodeStub },
        { provide: MarketplaceInventoryStore, useValue: inventoryMock },
        {
          provide: WorkspaceScopeService,
          useValue: { generation: workspaceGeneration.asReadonly() },
        },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('renders nothing when there are no pending drafts', async () => {
    await mount();

    expect(q('[data-testid="skill-drafts-review"]')).toBeNull();
    expect(calls).toEqual([
      { method: 'harness:skill-drafts-list', params: {} },
    ]);
  });

  it('renders destination text, badges, metadata, and tools for both workspace and user scopes', async () => {
    const workspaceDraft = makeDraft({
      draftId: 'draft-ws',
      name: 'ws-skill',
      scope: 'workspace',
      workspaceName: 'MyProject',
      destinationPath: '/repo/myproject/.ptah/plugins/ws/SKILL.md',
      allowedTools: ['Read', 'Bash'],
    });
    const userDraft = makeDraft({
      draftId: 'draft-user',
      name: 'global-skill',
      scope: 'user',
      workspaceRoot: null,
      workspaceName: null,
      destinationPath: '/home/user/.ptah/plugins/global/SKILL.md',
      allowedTools: [],
      proposedBy: { kind: 'agent', sessionId: null },
    });
    responders.set('harness:skill-drafts-list', () =>
      ok({ drafts: [workspaceDraft, userDraft] }),
    );

    await mount();

    expect(q('#skill-drafts-review-heading')?.textContent?.trim()).toBe(
      'Waiting for your review',
    );
    expect(q('[data-testid="skill-drafts-count"]')?.textContent?.trim()).toBe(
      '2',
    );

    const cards = qa('[data-testid="skill-draft-card"]');
    expect(cards).toHaveLength(2);

    const wsCard = cards[0];
    expect(
      wsCard
        .querySelector('[data-testid="skill-draft-name"]')
        ?.textContent?.trim(),
    ).toBe('ws-skill');
    expect(
      wsCard
        .querySelector('[data-testid="skill-draft-status-tag"]')
        ?.textContent?.trim(),
    ).toBe('Draft, not installed');
    const wsScope = must(
      wsCard.querySelector('[data-testid="skill-draft-scope"]'),
    );
    expect(wsScope.textContent?.trim()).toBe(
      'Where: This workspace · MyProject',
    );
    expect(wsScope.getAttribute('data-tone')).toBe('neutral');
    expect(
      wsCard
        .querySelector('[data-testid="skill-draft-destination-path"]')
        ?.textContent?.trim(),
    ).toBe('/repo/myproject/.ptah/plugins/ws/SKILL.md');
    expect(
      wsCard
        .querySelector('[data-testid="skill-draft-proposer"]')
        ?.textContent?.trim(),
    ).toContain('Proposed by an agent');
    expect(
      wsCard
        .querySelector('[data-testid="skill-draft-proposer"]')
        ?.textContent?.trim(),
    ).toContain('session-');
    expect(
      wsCard
        .querySelector('[data-testid="skill-draft-created-at"]')
        ?.textContent?.trim(),
    ).toBeTruthy();
    expect(
      Array.from(
        wsCard.querySelectorAll('[data-testid="skill-draft-tool-badge"]'),
      ).map((el) => el.textContent?.trim()),
    ).toEqual(['Read', 'Bash']);

    const userCard = cards[1];
    const userScope = must(
      userCard.querySelector('[data-testid="skill-draft-scope"]'),
    );
    expect(userScope.textContent?.trim()).toBe(
      'Where: All projects on this computer',
    );
    expect(userScope.getAttribute('data-tone')).toBe('warn');
    expect(
      userCard
        .querySelector('[data-testid="skill-draft-proposer"]')
        ?.textContent?.trim(),
    ).toBe('Proposed by an agent (Unknown session)');
    expect(
      userCard
        .querySelector('[data-testid="skill-draft-no-tools"]')
        ?.textContent?.trim(),
    ).toBe('No extra tools requested');
  });

  it('renders content as plain text inside <pre> so HTML tags stay literal', async () => {
    const htmlDraft = makeDraft({
      content: 'Use <b>bold</b> and <script>alert(1)</script> safely.',
    });
    responders.set('harness:skill-drafts-list', () =>
      ok({ drafts: [htmlDraft] }),
    );
    await mount();

    await click(must(q('[data-testid="skill-draft-toggle-content"]')));

    const pre = must(q<HTMLPreElement>('[data-testid="skill-draft-content"]'));
    expect(pre.tagName).toBe('PRE');
    expect(pre.textContent).toBe(
      'Use <b>bold</b> and <script>alert(1)</script> safely.',
    );
    expect(pre.querySelector('b')).toBeNull();
    expect(pre.querySelector('script')).toBeNull();
    expect(pre.querySelector('a')).toBeNull();
    expect(q('[data-testid="skill-draft-card"]')?.textContent).toContain(
      'Written by an agent. Read it before you accept.',
    );
  });

  it('reveals hidden characters in <pre> and shows the hidden character warning', async () => {
    const hiddenDraft = makeDraft({
      content: 'Hello\u200Bworld\u202E!',
      hiddenCharacters: [
        { codePoint: 'U+200B', count: 1 },
        { codePoint: 'U+202E', count: 1 },
      ],
    });
    responders.set('harness:skill-drafts-list', () =>
      ok({ drafts: [hiddenDraft] }),
    );
    await mount();

    const warning = must(q('[data-testid="skill-draft-hidden-warning"]'));
    expect(warning.textContent?.trim()).toBe(
      'This text contains 2 hidden characters. They are shown as ⟦U+XXXX⟧.',
    );

    await click(must(q('[data-testid="skill-draft-toggle-content"]')));

    const pre = must(q('[data-testid="skill-draft-content"]'));
    expect(pre.textContent).toContain('⟦U+200B⟧');
    expect(pre.textContent).toContain('⟦U+202E⟧');
  });

  it('reveals hidden characters in name, description, destination path, workspace name, and tool badges while keeping content warning count unchanged', async () => {
    const spoofedDraft = makeDraft({
      name: 'helper\u200B\u202Eskill',
      description: 'Desc\u200Dwith hidden',
      workspaceName: 'My\u200BProject',
      destinationPath: '/repo/ws/\u202Eplugins/SKILL.md',
      allowedTools: ['Read\u200B'],
      content: 'Clean\u200Bbody',
      hiddenCharacters: [{ codePoint: 'U+200B', count: 1 }],
    });
    responders.set('harness:skill-drafts-list', () =>
      ok({ drafts: [spoofedDraft] }),
    );
    await mount();

    expect(q('[data-testid="skill-draft-name"]')?.textContent?.trim()).toBe(
      'helper⟦U+200B⟧⟦U+202E⟧skill',
    );
    expect(
      q('[data-testid="skill-draft-description"]')?.textContent?.trim(),
    ).toBe('Desc⟦U+200D⟧with hidden');
    expect(q('[data-testid="skill-draft-scope"]')?.textContent?.trim()).toBe(
      'Where: This workspace · My⟦U+200B⟧Project',
    );
    expect(
      q('[data-testid="skill-draft-destination-path"]')?.textContent?.trim(),
    ).toBe('/repo/ws/⟦U+202E⟧plugins/SKILL.md');
    expect(
      qa('[data-testid="skill-draft-tool-badge"]').map((el) =>
        el.textContent?.trim(),
      ),
    ).toEqual(['Read⟦U+200B⟧']);
    expect(
      q('[data-testid="skill-draft-hidden-warning"]')?.textContent?.trim(),
    ).toBe(
      'This text contains 1 hidden character. They are shown as ⟦U+XXXX⟧.',
    );
  });

  it('disables Accept until content is opened, and keeps buttons non-primary and non-autofocused', async () => {
    const draft = makeDraft();
    responders.set('harness:skill-drafts-list', () => ok({ drafts: [draft] }));
    await mount();

    const acceptBtn = must(
      q<HTMLButtonElement>('[data-testid="skill-draft-accept"]'),
    );
    const discardBtn = must(
      q<HTMLButtonElement>('[data-testid="skill-draft-discard"]'),
    );

    expect(acceptBtn.disabled).toBe(true);
    expect(discardBtn.disabled).toBe(false);
    expect(acceptBtn.hasAttribute('autofocus')).toBe(false);
    expect(discardBtn.hasAttribute('autofocus')).toBe(false);
    expect(acceptBtn.classList.contains('btn-primary')).toBe(false);
    expect(discardBtn.classList.contains('btn-primary')).toBe(false);
    expect(document.activeElement).not.toBe(acceptBtn);
    expect(document.activeElement).not.toBe(discardBtn);
    expect(q('[data-testid="skill-draft-review-hint"]')?.textContent).toContain(
      'Open the full content',
    );

    await click(must(q('[data-testid="skill-draft-toggle-content"]')));
    expect(acceptBtn.disabled).toBe(false);
  });

  it('loads nothing and shows no drafts section or error on a remote client', async () => {
    vscodeStub.isRemoteClient = true;
    const draft = makeDraft();
    responders.set('harness:skill-drafts-list', () => ok({ drafts: [draft] }));
    await mount();

    workspaceGeneration.set(1);
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'harness:skill-drafts-changed',
          payload: { draftId: draft.draftId },
        },
      }),
    );
    await settle();

    expect(calls).toEqual([]);
    expect(q('[data-testid="skill-drafts-review"]')).toBeNull();
    expect(q('[data-testid="skill-drafts-load-error"]')).toBeNull();
    expect(q('[data-testid="skill-drafts-retry"]')).toBeNull();
  });

  it('sends draftId and contentHash on Accept, shows success, reloads drafts, and refreshes inventory', async () => {
    const draft = makeDraft({
      draftId: 'draft-abc',
      name: 'my-draft-skill',
      contentHash: 'sha256-exact-hash',
    });
    let currentDrafts: HarnessSkillDraftView[] = [draft];
    responders.set('harness:skill-drafts-list', () =>
      ok({ drafts: currentDrafts }),
    );
    responders.set('harness:skill-draft-accept', () => {
      currentDrafts = [];
      return ok({
        skillId: 'ptah-harness-my-draft-skill',
        skillPath: '/repo/ptah/.ptah/plugins/ptah-harness-my-draft-skill',
        scope: 'workspace',
      });
    });

    await mount();
    await click(must(q('[data-testid="skill-draft-toggle-content"]')));
    await click(must(q('[data-testid="skill-draft-accept"]')));

    expect(calls).toContainEqual({
      method: 'harness:skill-draft-accept',
      params: {
        draftId: 'draft-abc',
        contentHash: 'sha256-exact-hash',
      },
    });
    expect(q('[data-testid="skill-draft-success"]')?.textContent).toContain(
      'my-draft-skill',
    );
    expect(q('[data-testid="skill-draft-card"]')).toBeNull();
    expect(inventoryMock.notifyContentChanged).toHaveBeenCalledTimes(1);
  });

  it('shows no banner for an accept that finished after a workspace switch, but still refreshes the inventory', async () => {
    const draft = makeDraft({ draftId: 'draft-switch' });
    let currentDrafts: HarnessSkillDraftView[] = [draft];
    responders.set('harness:skill-drafts-list', () =>
      ok({ drafts: currentDrafts }),
    );
    responders.set('harness:skill-draft-accept', () => {
      currentDrafts = [];
      workspaceGeneration.set(workspaceGeneration() + 1);
      return ok({
        skillId: 'ptah-harness-switch',
        skillPath: '/repo/ptah/.ptah/plugins/ptah-harness-switch',
        scope: 'workspace',
      });
    });

    await mount();
    await click(must(q('[data-testid="skill-draft-toggle-content"]')));
    await click(must(q('[data-testid="skill-draft-accept"]')));
    await settle();

    expect(q('[data-testid="skill-draft-success"]')).toBeNull();
    expect(q('[data-testid="skill-drafts-section-error"]')).toBeNull();
    expect(inventoryMock.notifyContentChanged).toHaveBeenCalledTimes(1);
  });

  it('reloads and asks the user to review again on SKILL_DRAFT_CHANGED', async () => {
    const v1 = makeDraft({ draftId: 'draft-1', contentHash: 'hash-v1' });
    const v2 = makeDraft({
      draftId: 'draft-1',
      contentHash: 'hash-v2',
      content: 'Updated content v2',
    });
    let currentDrafts = [v1];
    responders.set('harness:skill-drafts-list', () =>
      ok({ drafts: currentDrafts }),
    );
    responders.set('harness:skill-draft-accept', () => {
      currentDrafts = [v2];
      return fail('unrelated raw error text', 'SKILL_DRAFT_CHANGED');
    });

    await mount();
    await click(must(q('[data-testid="skill-draft-toggle-content"]')));
    await click(must(q('[data-testid="skill-draft-accept"]')));

    expect(q('[data-testid="skill-draft-error"]')?.textContent?.trim()).toBe(
      'The draft changed. Review it again.',
    );
    // Re-locked until the user expands the updated draft content.
    expect(
      must(q<HTMLButtonElement>('[data-testid="skill-draft-accept"]')).disabled,
    ).toBe(true);
    expect(q('[data-testid="skill-draft-content"]')).toBeNull();
  });

  it('shows non-changed accept errors inline on the card', async () => {
    const draft = makeDraft();
    responders.set('harness:skill-drafts-list', () => ok({ drafts: [draft] }));
    responders.set('harness:skill-draft-accept', () =>
      fail('Disk write failed'),
    );

    await mount();
    await click(must(q('[data-testid="skill-draft-toggle-content"]')));
    await click(must(q('[data-testid="skill-draft-accept"]')));

    expect(q('[data-testid="skill-draft-error"]')?.textContent).toContain(
      'Disk write failed',
    );
  });

  it('shows fixed copy without clearing opened state on SKILL_DESTINATION_UNSAFE', async () => {
    const draft = makeDraft({ draftId: 'draft-unsafe' });
    responders.set('harness:skill-drafts-list', () => ok({ drafts: [draft] }));
    responders.set('harness:skill-draft-accept', () =>
      fail('raw detail', 'SKILL_DESTINATION_UNSAFE'),
    );

    await mount();
    await click(must(q('[data-testid="skill-draft-toggle-content"]')));
    await click(must(q('[data-testid="skill-draft-accept"]')));

    expect(q('[data-testid="skill-draft-error"]')?.textContent?.trim()).toBe(
      'Ptah cannot write this skill: its folder is a link or lies outside the plugins folder.',
    );
    expect(q('[data-testid="skill-draft-content"]')).not.toBeNull();
  });

  it('reloads the list and shows fixed copy on SKILL_EXISTS at accept', async () => {
    const draft = makeDraft({ draftId: 'draft-exists', conflict: 'none' });
    let currentDrafts: HarnessSkillDraftView[] = [draft];
    responders.set('harness:skill-drafts-list', () =>
      ok({ drafts: currentDrafts }),
    );
    responders.set('harness:skill-draft-accept', () => {
      currentDrafts = [{ ...draft, conflict: 'exists' }];
      return fail('raw path error', 'SKILL_EXISTS');
    });

    await mount();
    await click(must(q('[data-testid="skill-draft-toggle-content"]')));
    await click(must(q('[data-testid="skill-draft-accept"]')));

    const listCalls = calls.filter(
      (call) => call.method === 'harness:skill-drafts-list',
    );
    expect(listCalls).toHaveLength(2);
    expect(q('[data-testid="skill-draft-error"]')?.textContent?.trim()).toBe(
      'A skill with this name already exists. Discard this draft.',
    );
    expect(q('[data-testid="skill-draft-conflict"]')).not.toBeNull();
    expect(
      must(q<HTMLButtonElement>('[data-testid="skill-draft-accept"]')).disabled,
    ).toBe(true);
  });

  it('reloads the list and shows fixed copy on SKILL_DRAFT_WORKSPACE_MISMATCH at accept', async () => {
    const draft = makeDraft({ draftId: 'draft-workspace-mismatch' });
    responders.set('harness:skill-drafts-list', () => ok({ drafts: [draft] }));
    responders.set('harness:skill-draft-accept', () =>
      fail('raw path error', 'SKILL_DRAFT_WORKSPACE_MISMATCH'),
    );

    await mount();
    await click(must(q('[data-testid="skill-draft-toggle-content"]')));
    await click(must(q('[data-testid="skill-draft-accept"]')));

    expect(
      calls.filter((call) => call.method === 'harness:skill-drafts-list'),
    ).toHaveLength(2);
    expect(q('[data-testid="skill-draft-error"]')?.textContent?.trim()).toBe(
      'This draft belongs to a different workspace or no workspace is open.',
    );
  });

  it('shows a section-level notice and refreshes inventory when accept writes SKILL.md but projection fails', async () => {
    const draft = makeDraft({
      draftId: 'draft-proj-fail',
      name: 'proj-skill',
    });
    let currentDrafts: HarnessSkillDraftView[] = [draft];
    responders.set('harness:skill-drafts-list', () =>
      ok({ drafts: currentDrafts }),
    );
    responders.set('harness:skill-draft-accept', () => {
      currentDrafts = [];
      return ok({
        skillId: 'proj-skill',
        skillPath: '/repo/ptah/.ptah/plugins/ptah-harness-proj-skill/SKILL.md',
        scope: 'workspace',
        projection: {
          ok: false,
          message: 'claude target was not detected',
        },
      });
    });

    await mount();
    await click(must(q('[data-testid="skill-draft-toggle-content"]')));
    await click(must(q('[data-testid="skill-draft-accept"]')));

    expect(
      q('[data-testid="skill-drafts-section-error"]')?.textContent?.trim(),
    ).toBe(
      'Skill installed. Ptah could not copy it to every CLI yet: claude target was not detected',
    );
    expect(q('[data-testid="skill-draft-success"]')).toBeNull();
    expect(q('[data-testid="skill-draft-card"]')).toBeNull();
    expect(inventoryMock.notifyContentChanged).toHaveBeenCalledTimes(1);
  });

  it('disables Accept and shows conflict note when conflict !== none', async () => {
    const draft = makeDraft({ conflict: 'exists' });
    responders.set('harness:skill-drafts-list', () => ok({ drafts: [draft] }));
    await mount();

    await click(must(q('[data-testid="skill-draft-toggle-content"]')));

    expect(q('[data-testid="skill-draft-conflict"]')?.textContent?.trim()).toBe(
      'A skill with this name already exists. Accept is not possible; discard this draft.',
    );
    expect(
      must(q<HTMLButtonElement>('[data-testid="skill-draft-accept"]')).disabled,
    ).toBe(true);
    expect(
      must(q<HTMLButtonElement>('[data-testid="skill-draft-discard"]'))
        .disabled,
    ).toBe(false);
  });

  it('calls harness:skill-draft-discard and reloads the list on Discard', async () => {
    const draft = makeDraft({ draftId: 'draft-discard-1' });
    let currentDrafts: HarnessSkillDraftView[] = [draft];
    responders.set('harness:skill-drafts-list', () =>
      ok({ drafts: currentDrafts }),
    );
    responders.set('harness:skill-draft-discard', () => {
      currentDrafts = [];
      return ok({ discarded: true });
    });

    await mount();
    await click(must(q('[data-testid="skill-draft-discard"]')));

    expect(calls).toContainEqual({
      method: 'harness:skill-draft-discard',
      params: { draftId: 'draft-discard-1' },
    });
    expect(q('[data-testid="skill-drafts-review"]')).toBeNull();
  });

  it('reloads drafts when harness:skill-drafts-changed push arrives', async () => {
    let currentDrafts: HarnessSkillDraftView[] = [];
    responders.set('harness:skill-drafts-list', () =>
      ok({ drafts: currentDrafts }),
    );
    await mount();
    expect(q('[data-testid="skill-drafts-review"]')).toBeNull();

    currentDrafts = [makeDraft({ name: 'pushed-skill' })];
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: MESSAGE_TYPES.HARNESS_SKILL_DRAFTS_CHANGED,
          payload: { draftId: 'draft-1' },
        },
      }),
    );
    await settle();

    expect(q('[data-testid="skill-draft-name"]')?.textContent?.trim()).toBe(
      'pushed-skill',
    );
  });

  it('resets content-opened state when a push changes contentHash or removes a draft', async () => {
    const v1 = makeDraft({ draftId: 'draft-1', contentHash: 'hash-v1' });
    const v2 = makeDraft({
      draftId: 'draft-1',
      contentHash: 'hash-v2',
      content: 'Changed skill instructions',
    });
    let currentDrafts: HarnessSkillDraftView[] = [v1];
    responders.set('harness:skill-drafts-list', () =>
      ok({ drafts: currentDrafts }),
    );
    await mount();

    await click(must(q('[data-testid="skill-draft-toggle-content"]')));
    expect(
      must(q<HTMLButtonElement>('[data-testid="skill-draft-accept"]')).disabled,
    ).toBe(false);

    // Push replaces draft contentHash -> must collapse and disable Accept again.
    currentDrafts = [v2];
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: MESSAGE_TYPES.HARNESS_SKILL_DRAFTS_CHANGED,
          payload: { draftId: 'draft-1' },
        },
      }),
    );
    await settle();

    expect(q('[data-testid="skill-draft-content"]')).toBeNull();
    expect(
      must(q<HTMLButtonElement>('[data-testid="skill-draft-accept"]')).disabled,
    ).toBe(true);

    // Re-open v2, then draft disappears and reappears with v2 hash -> must still reset.
    await click(must(q('[data-testid="skill-draft-toggle-content"]')));
    expect(
      must(q<HTMLButtonElement>('[data-testid="skill-draft-accept"]')).disabled,
    ).toBe(false);

    currentDrafts = [];
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: MESSAGE_TYPES.HARNESS_SKILL_DRAFTS_CHANGED,
          payload: { draftId: 'draft-1' },
        },
      }),
    );
    await settle();

    currentDrafts = [v2];
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: MESSAGE_TYPES.HARNESS_SKILL_DRAFTS_CHANGED,
          payload: { draftId: 'draft-1' },
        },
      }),
    );
    await settle();

    expect(q('[data-testid="skill-draft-content"]')).toBeNull();
    expect(
      must(q<HTMLButtonElement>('[data-testid="skill-draft-accept"]')).disabled,
    ).toBe(true);
  });

  it('reloads and shows replacement/removal notice when Accept fails with SKILL_DRAFT_NOT_FOUND', async () => {
    const draft = makeDraft({ draftId: 'draft-gone' });
    let currentDrafts: HarnessSkillDraftView[] = [draft];
    responders.set('harness:skill-drafts-list', () =>
      ok({ drafts: currentDrafts }),
    );
    responders.set('harness:skill-draft-accept', () => {
      currentDrafts = [];
      return fail('draft does not exist', 'SKILL_DRAFT_NOT_FOUND');
    });

    await mount();
    await click(must(q('[data-testid="skill-draft-toggle-content"]')));
    await click(must(q('[data-testid="skill-draft-accept"]')));

    expect(
      q('[data-testid="skill-drafts-section-error"]')?.textContent?.trim(),
    ).toBe('This draft was replaced or removed. Review the current list.');
    expect(q('[data-testid="skill-draft-card"]')).toBeNull();
  });

  it('shows a load error alert and non-autofocused Retry button when listing fails with no drafts', async () => {
    responders.set('harness:skill-drafts-list', () => fail('RPC timed out'));

    await mount();

    const alert = must(q('[data-testid="skill-drafts-load-error"]'));
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain(
      'Could not load skill drafts for review. RPC timed out',
    );

    const retryBtn = must(
      q<HTMLButtonElement>('[data-testid="skill-drafts-retry"]'),
    );
    expect(retryBtn.getAttribute('type')).toBe('button');
    expect(retryBtn.getAttribute('aria-label')).toBe(
      'Retry loading skill drafts',
    );
    expect(retryBtn.disabled).toBe(false);
    expect(retryBtn.hasAttribute('autofocus')).toBe(false);
    expect(document.activeElement).not.toBe(retryBtn);
    expect(retryBtn.textContent?.trim()).toBe('Retry');
    expect(q('[data-testid="skill-drafts-review"]')).toBeNull();
  });

  it('disables Retry with loading state while reloading, then shows drafts and hides the alert on success', async () => {
    const draft = makeDraft({ draftId: 'draft-retry', name: 'retried-skill' });
    let resolveRetry: ((value: unknown) => void) | null = null;
    let attempt = 0;

    const rpc = TestBed.inject(ClaudeRpcService) as unknown as {
      call: jest.Mock;
    };
    rpc.call.mockImplementation((method: string, params: unknown) => {
      calls.push({ method, params });
      if (method === 'harness:skill-drafts-list') {
        attempt += 1;
        if (attempt === 1) {
          return Promise.resolve(fail('Host disconnected'));
        }
        return new Promise((resolve) => {
          resolveRetry = resolve;
        });
      }
      return Promise.resolve(fail(`No responder for ${method}`));
    });

    await mount();
    expect(q('[data-testid="skill-drafts-load-error"]')).not.toBeNull();

    const retryBtn = must(
      q<HTMLButtonElement>('[data-testid="skill-drafts-retry"]'),
    );
    retryBtn.click();
    fixture.detectChanges();

    expect(
      calls.filter((c) => c.method === 'harness:skill-drafts-list'),
    ).toHaveLength(2);
    const busyRetryBtn = must(
      q<HTMLButtonElement>('[data-testid="skill-drafts-retry"]'),
    );
    expect(busyRetryBtn.disabled).toBe(true);
    expect(busyRetryBtn.querySelector('.loading-spinner')).not.toBeNull();

    resolveRetry?.(ok({ drafts: [draft] }));
    await settle();

    expect(q('[data-testid="skill-drafts-load-error"]')).toBeNull();
    expect(q('[data-testid="skill-drafts-review"]')).not.toBeNull();
    expect(q('[data-testid="skill-draft-name"]')?.textContent?.trim()).toBe(
      'retried-skill',
    );
  });

  it('clears previous workspace drafts when workspace generation changes and list fails', async () => {
    const ws1Draft = makeDraft({
      draftId: 'draft-ws-1',
      name: 'ws1-skill',
    });
    responders.set('harness:skill-drafts-list', () =>
      ok({ drafts: [ws1Draft] }),
    );

    await mount();
    expect(qa('[data-testid="skill-draft-card"]')).toHaveLength(1);
    expect(q('[data-testid="skill-draft-name"]')?.textContent?.trim()).toBe(
      'ws1-skill',
    );

    responders.set('harness:skill-drafts-list', () => fail('Host unavailable'));
    workspaceGeneration.set(1);
    fixture.detectChanges();
    await settle();

    expect(qa('[data-testid="skill-draft-card"]')).toHaveLength(0);
    expect(q('[data-testid="skill-drafts-review"]')).toBeNull();
    const alert = must(q('[data-testid="skill-drafts-load-error"]'));
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain(
      'Could not load skill drafts for review. Host unavailable',
    );
  });
});
