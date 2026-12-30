import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { serializeSkillDocument } from '@ptah-extension/shared';
import type {
  SkillJudgeCandidate,
  SkillJudgeItem,
  SkillJudgeResult,
} from '@ptah-extension/shared';
import { SkillDraftPreviewComponent } from './skill-draft-preview.component';
import { StackSkillReviewComponent } from './stack-skill-review.component';
import { StackSkillStore } from './stack-skill.store';

const pair = { provider: 'test-provider', model: 'test-model' };

function candidate(id: string): SkillJudgeCandidate {
  return {
    candidateId: `owner/repo/${id}`,
    selectionKey: `owner/repo/${id}`,
    skill: {
      source: 'owner/repo',
      skillId: id,
      name: id,
      description: `${id} description`,
      installs: 100,
      isInstalled: false,
    },
    deprecated: false,
  };
}

function item(
  name: string,
  overrides: Partial<Omit<SkillJudgeItem, 'item' | 'itemId'>> = {},
): SkillJudgeItem {
  return {
    itemId: name.toLowerCase(),
    item: {
      name,
      kind: 'framework',
      evidence: `${name} evidence`,
      sourcePhase: 'test',
    },
    registry: 'no-match',
    candidateIds: [],
    candidateAssessments: [],
    outcomes: [],
    judgedBy: 'none',
    ...overrides,
  };
}

const recommended = candidate('angular-patterns');
const rejected = candidate('angular-v1');
const judge: SkillJudgeResult = {
  method: 'decision',
  counts: { decision: 3, normal: 0, notJudged: 2 },
  items: [
    item('Angular', {
      registry: 'matched',
      candidateIds: [recommended.candidateId, rejected.candidateId],
      candidateAssessments: [
        {
          candidateId: rejected.candidateId,
          eligible: false,
          rejection: {
            reason: 'Uses obsolete Angular APIs',
            stage: 'decision',
          },
        },
      ],
      outcomes: [
        {
          verdict: 'install',
          candidateId: recommended.candidateId,
          reason: 'Matches the signal-based application',
          stage: 'decision',
        },
      ],
      judgedBy: 'decision',
    }),
    item('Routing', {
      registry: 'search-failed',
      outcomes: [
        {
          verdict: 'build',
          proposalId: 'routing',
          reason: 'Project routing conventions',
          stage: 'decision',
        },
      ],
      judgedBy: 'decision',
    }),
    item('Forms', {
      registry: 'search-failed',
      outcomes: [
        {
          verdict: 'no-skill',
          reason: 'No extra guidance needed',
          stage: 'decision',
        },
      ],
      judgedBy: 'decision',
    }),
    item('Jest'),
    item('CDK', { registry: 'search-failed' }),
  ],
  candidates: [recommended, rejected],
  proposals: [
    {
      proposalId: 'routing',
      name: 'Routing',
      description: 'Document project routing',
      itemIds: ['routing'],
    },
  ],
  stages: [],
};

function setup(result: SkillJudgeResult | null = judge) {
  const fixture = TestBed.createComponent(StackSkillReviewComponent);
  const store = TestBed.inject(StackSkillStore);
  if (result) {
    const applied = store.applyRecommendationResult({
      judge: result,
      skills: [],
      analysisPair: pair,
      detectedItems: result.items.map((entry) => entry.item),
      unmatchedItems: [],
      searchFailures: [],
      summarySource: 'structured',
    });
    if (applied.status !== 'ok')
      throw new Error('Expected the initial recommendation to apply');
    fixture.componentRef.setInput('store', store);
  }
  fixture.componentRef.setInput('runId', 'analysis-run');
  fixture.componentRef.setInput('recommendations', []);
  fixture.componentRef.setInput('searchResults', []);
  fixture.componentRef.setInput('guidanceFacts', []);
  fixture.componentRef.setInput('selectedIds', new Set<string>());
  fixture.componentRef.setInput('query', '');
  fixture.detectChanges();
  return { fixture, store, root: fixture.nativeElement as HTMLElement };
}

function button(root: ParentNode, text: string): HTMLButtonElement {
  const match = [...root.querySelectorAll('button')].find((entry) =>
    entry.textContent?.trim().startsWith(text),
  );
  if (!match) throw new Error(`Missing button: ${text}`);
  return match;
}

function expand(root: ParentNode, name: string): HTMLButtonElement {
  const expander = root.querySelector<HTMLButtonElement>(
    `button[aria-label="Details for ${name}"]`,
  );
  if (!expander) throw new Error(`Missing expander: ${name}`);
  expander.click();
  return expander;
}

async function selectStackItem(
  fixture: ComponentFixture<StackSkillReviewComponent>,
  root: ParentNode,
  itemId: string,
): Promise<HTMLSelectElement> {
  await fixture.whenStable();
  const select = root.querySelector('select');
  if (!select) throw new Error('Missing Stack item select');
  select.value = itemId;
  select.dispatchEvent(new Event('change'));
  fixture.detectChanges();
  return select;
}

function renderDraft(fixture: ComponentFixture<StackSkillReviewComponent>) {
  return fixture.debugElement
    .query(By.directive(SkillDraftPreviewComponent))
    .injector.get(SkillDraftPreviewComponent);
}

function applyPreview(store: StackSkillStore) {
  const draft = store.openDraft();
  if (!draft) throw new Error('Expected an open proposal draft');
  const body = '# Routing\n\nUse the shared navigation service.';
  store.applyDraftPreviewResult(draft, {
    ok: true,
    name: 'routing',
    description: 'Project routing',
    body,
    content: body,
    destinationSlug: 'routing',
    pairUsed: pair,
  });
}

describe('StackSkillReviewComponent judged review', () => {
  it('uses the full-width layout and bar only when a judged result exists', () => {
    const { fixture, store, root } = setup(null);
    expect(root.querySelector('.skills-layout--judged')).toBeNull();
    expect(
      root.querySelector('ptah-skill-selection-rail[data-layout="rail"]'),
    ).not.toBeNull();
    store.setJudge(judge);
    fixture.componentRef.setInput('store', store);
    fixture.detectChanges();
    expect(root.querySelector('.skills-layout--judged')).not.toBeNull();
    expect(
      root.querySelector('ptah-skill-selection-rail[data-layout="bar"]'),
    ).not.toBeNull();
  });

  it('filters by verdict, pins the open proposal, and returns to All from the hidden count', () => {
    const { fixture, root, store } = setup();
    const requested = jest.fn();
    fixture.componentInstance.draftPreviewRequested.subscribe(requested);
    expand(root, 'Angular');
    fixture.detectChanges();
    expect(
      root.querySelector('ptah-stack-skill-row-detail')?.textContent,
    ).toContain('Matches the signal-based application');
    button(root, 'Preview draft').click();
    fixture.detectChanges();
    expect(requested).toHaveBeenCalledWith({
      params: expect.objectContaining({
        runId: 'analysis-run',
        proposalId: 'routing',
        items: [
          expect.objectContaining({
            buildReasons: ['Project routing conventions'],
          }),
        ],
      }),
      revision: store.openDraft()?.revision,
      previewRequestSeq: store.openDraft()?.previewRequestSeq,
    });
    button(root, 'No skill needed').click();
    fixture.detectChanges();
    expect(store.verdictFilter()).toBe('no-skill');
    expect(
      root.querySelector('input[aria-label="Select angular-patterns"]'),
    ).toBeNull();
    expect(
      root.querySelector('ptah-skill-build-table ptah-skill-draft-preview'),
    ).not.toBeNull();
    expect(button(root, 'Cancel')).toBeDefined();
    expect(
      root.querySelector('table[aria-label="Other candidates"]'),
    ).toBeNull();
    button(root, 'Show all').click();
    fixture.detectChanges();
    expect(store.verdictFilter()).toBe('all');
    expect(
      root.querySelector('table[aria-label="Other candidates"]'),
    ).not.toBeNull();
  });

  it('clears both active filters when showing all counted candidates', async () => {
    const second = candidate('rxjs-patterns');
    const { fixture, root, store } = setup({
      ...judge,
      items: [
        judge.items[0],
        item('RxJS', {
          registry: 'matched',
          candidateIds: [second.candidateId],
          outcomes: [
            {
              verdict: 'install',
              candidateId: second.candidateId,
              reason: 'Covers reactive streams',
              stage: 'decision',
            },
          ],
          judgedBy: 'decision',
        }),
      ],
      candidates: [recommended, rejected, second],
      counts: { decision: 2, normal: 0, notJudged: 0 },
      proposals: [],
    });
    await selectStackItem(fixture, root, 'angular');
    button(root, 'Install').click();
    fixture.detectChanges();
    const installCards = () =>
      root.querySelector('[aria-label="Stack items and chosen skills"]');
    expect(store.activeItemId()).toBe('angular');
    expect(store.verdictFilter()).toBe('install');
    expect(installCards()?.textContent).toContain('angular-patterns');
    expect(installCards()?.textContent).not.toContain('rxjs-patterns');
    expect(root.querySelector('[aria-label="Other candidates"]')).toBeNull();

    expect(store.hiddenPoolCandidateCount()).toBe(1);
    button(root, 'Show all').click();
    fixture.detectChanges();
    expect(store.activeItemId()).toBeNull();
    expect(store.verdictFilter()).toBe('all');
    expect(installCards()?.textContent).toContain('rxjs-patterns');
    expect(
      root.querySelector('[aria-label="Other candidates"]')?.textContent,
    ).toContain('angular-v1');
    expect(root.textContent).not.toContain('hidden by the filter');
  });

  it('keeps Install and rejection reasons per item when candidates are shared', () => {
    const { fixture, root } = setup({
      ...judge,
      items: [
        judge.items[0],
        item('Forms', {
          registry: 'matched',
          candidateIds: [recommended.candidateId, rejected.candidateId],
          candidateAssessments: [
            {
              candidateId: recommended.candidateId,
              eligible: false,
              rejection: {
                reason: 'Does not cover form validation',
                stage: 'decision',
              },
            },
            {
              candidateId: rejected.candidateId,
              eligible: false,
              rejection: {
                reason: 'Requires template-driven forms',
                stage: 'decision',
              },
            },
          ],
          outcomes: [
            {
              verdict: 'no-skill',
              reason: 'No extra guidance needed',
              stage: 'decision',
            },
          ],
          judgedBy: 'decision',
        }),
      ],
      counts: { decision: 2, normal: 0, notJudged: 0 },
      proposals: [],
    });
    expand(root, 'Angular');
    expand(root, 'Forms');
    fixture.detectChanges();
    const install = root.querySelector(
      '[aria-label="Stack items and chosen skills"]',
    );
    expect(install?.textContent).toContain(
      'Matches the signal-based application',
    );
    const itemRows = root.querySelector(
      'table[aria-label="Candidates for Forms"]',
    );
    expect(itemRows?.textContent).toMatch(
      /angular-patterns[\s\S]*Rejected[\s\S]*Does not cover form validation/i,
    );

    const other = root.querySelector('[aria-label="Other candidates"]');
    if (!other) throw new Error('Expected residual candidates');
    other.closest('details')?.setAttribute('open', '');
    fixture.detectChanges();
    expect(other.textContent).toContain(
      'Rejected for Angular. Uses obsolete Angular APIs',
    );
    expect(other.textContent).toContain(
      'Rejected for Forms. Requires template-driven forms',
    );
  });

  it('keeps judge-rejected candidates reachable with a reason and canonical selection', () => {
    const { fixture, root, store } = setup();
    fixture.componentInstance.selectionToggled.subscribe((key) =>
      store.toggle(key),
    );
    const candidates = root.querySelector<HTMLUListElement>(
      'table[aria-label="Other candidates"]',
    );
    if (!candidates) throw new Error('Expected residual candidates');
    candidates.closest('details')?.setAttribute('open', '');
    fixture.detectChanges();
    expect(candidates.textContent).toContain('Uses obsolete Angular APIs');
    candidates
      .querySelector<HTMLInputElement>('input[type="checkbox"]')
      ?.click();
    fixture.detectChanges();
    expect(store.isCandidateSelected(rejected.candidateId)).toBe(true);
  });

  it.each([false, true])(
    'shows the no-judge registry or outage state (search failed: %s)',
    (failed) => {
      const registryItem = item(
        'Angular',
        failed
          ? {
              registry: 'search-failed',
              registryFailure: {
                kind: 'timed-out',
                reason: 'Registry timed out',
              },
            }
          : {
              registry: 'matched',
              candidateIds: [recommended.candidateId],
            },
      );
      const { fixture, root, store } = setup({
        method: 'none',
        counts: { decision: 0, normal: 0, notJudged: 1 },
        items: [registryItem],
        candidates: failed ? [] : [recommended],
        proposals: [],
        stages: [],
      });
      expand(root, 'Angular');
      fixture.detectChanges();
      if (failed) {
        fixture.componentRef.setInput('searchFailures', [
          { item: 'Angular', reason: 'Registry timed out' },
        ]);
        fixture.detectChanges();
        expect(
          root.querySelector('ul[aria-label="Skill search failures"]'),
        ).not.toBeNull();
        expect(
          root.querySelector('ptah-stack-skill-row-detail')?.textContent,
        ).toContain('Search failed');
      } else {
        expect(
          root.querySelector('table[aria-label="Candidates for Angular"]'),
        ).not.toBeNull();
      }
      expect(root.textContent).toContain(
        'AI review is unavailable. Showing registry order (1 not judged).',
      );
      expect(
        root.querySelector('table[aria-label="Other candidates"]'),
      ).toBeNull();
      expect(store.selectedCandidateIds().size).toBe(0);
      expect(button(root, 'Search for Angular')).toBeDefined();
    },
  );

  it('discloses search failures on Build and No-skill outcomes', () => {
    const { fixture, root } = setup();
    const build = root.querySelector('ptah-skill-build-table');
    if (!build) throw new Error('Missing build table');
    expand(build, judge.proposals[0].name);
    expand(root, 'Routing');
    expand(root, 'Forms');
    fixture.detectChanges();
    expect(root.querySelector('ptah-skill-build-table')?.textContent).toContain(
      'Search failed for this item, so no registry skill was checked.',
    );
    const details = [...root.querySelectorAll('ptah-stack-skill-row-detail')];
    expect(details).toHaveLength(2);
    expect(
      details.every((detail) => detail.textContent?.includes('Failed')),
    ).toBe(true);
    expect(root.querySelector('input[aria-label="Select Routing"]')).toBeNull();
  });

  it('opens a manual draft for each item status without automatically opening forms', async () => {
    const { fixture, root, store } = setup();
    expect(root.querySelector('ptah-skill-draft-preview')).toBeNull();
    for (const { item: stackItem, itemId } of judge.items) {
      expand(root, stackItem.name);
      fixture.detectChanges();
      const opener = root.querySelector<HTMLButtonElement>(
        `[aria-label="Write a skill by hand for ${stackItem.name}"]`,
      );
      expect(opener).not.toBeNull();
      opener?.click();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(store.openDraft()).toMatchObject({
        key: `manual:${itemId}`,
        mode: 'edit',
        body: expect.stringContaining(stackItem.evidence),
      });
      expect(renderDraft(fixture).mode()).toBe('edit');
      const input = root.querySelector('ptah-skill-draft-preview input');
      expect(input).not.toBeNull();
      expect({ itemId, focused: document.activeElement === input }).toEqual({
        itemId,
        focused: true,
      });
      button(root, 'Cancel').click();
      fixture.detectChanges();
      expect(document.activeElement).toBe(opener);
    }
  });

  it('shows both F29 blockers and keeps approvals tied to the selection', () => {
    const { fixture, root, store } = setup();
    fixture.componentInstance.selectionToggled.subscribe((key) =>
      store.toggle(key),
    );
    expand(root, 'Angular');
    store.openConsent([]);
    store.approve(recommended.selectionKey);
    fixture.detectChanges();
    expect(root.textContent).toContain(store.draftBlockedReason());
    expect(button(root, 'Preview draft').getAttribute('aria-disabled')).toBe(
      'true',
    );
    button(root, 'Preview draft').click();
    expect(store.openDraft()).toBeNull();
    expect(
      root.querySelector<HTMLButtonElement>(
        '[aria-label="Write a skill by hand for Angular"]',
      )?.disabled,
    ).toBe(true);
    root
      .querySelector<HTMLInputElement>(
        'input[aria-label="Select angular-patterns"]',
      )
      ?.click();
    fixture.detectChanges();
    expect(store.consentOpen()).toBe(false);
    expect(store.preview()).toEqual([]);
    expect(store.approvedIds().size).toBe(0);
    button(root, 'Preview draft').click();
    fixture.detectChanges();
    expect(
      root.querySelector('[data-testid="skill-install-blocked-reason"]')
        ?.textContent,
    ).toContain(store.installBlockedReason());
    expect(
      root.querySelector<HTMLButtonElement>(
        '[data-testid="skill-install-primary"]',
      )?.disabled,
    ).toBe(true);
  });

  it.each(['Routing', 'Forms', 'Jest'])(
    'keeps the manual draft opener for %s focusable and disabled after Create',
    (itemName) => {
      const { fixture, root, store } = setup();
      expand(root, itemName);
      fixture.detectChanges();
      const opener = root.querySelector<HTMLButtonElement>(
        `[aria-label="Write a skill by hand for ${itemName}"]`,
      );
      if (!opener) throw new Error('Expected a manual draft opener');
      const draftOpened = jest.spyOn(store, 'openManualDraft');
      opener.click();
      fixture.detectChanges();
      button(root, 'Create skill').click();
      const draft = store.openDraft();
      if (!draft?.submitted) throw new Error('Expected a submitted draft');
      store.completeCreateDraft(draft.revision, '/workspace/manual/SKILL.md');
      fixture.detectChanges();

      expect(opener.getAttribute('aria-disabled')).toBe('true');
      expect(opener.disabled).toBe(false);
      expect(document.activeElement).toBe(opener);
      opener.click();
      expect(draftOpened).toHaveBeenCalledTimes(1);
      expect(store.openDraft()).toBeNull();
    },
  );

  it('binds used slugs, creates the previewed bytes, and returns focus to the row opener', () => {
    const { fixture, root, store } = setup();
    const create = jest.fn();
    fixture.componentInstance.draftCreateRequested.subscribe(create);
    store.recordCreatedSkillSlug('already-used');
    const opener = button(root, 'Preview draft');
    opener.click();
    applyPreview(store);
    store.updateDraftFields({
      name: '  routing  ',
      description: '  Project routing  ',
      body: '---\nname: keep-user-text\n---\nEdited draft',
    });
    fixture.detectChanges();
    expect(renderDraft(fixture).usedSlugs()).toEqual(['already-used']);
    const preview = root.querySelector(
      'ptah-skill-draft-preview pre',
    )?.textContent;
    button(root, 'Create skill').click();
    const draft = store.openDraft();
    if (!draft?.submitted) throw new Error('Expected the submitted draft');
    const { revision, submitted } = draft;
    expect(create).toHaveBeenCalledWith({
      revision,
      submitted: expect.objectContaining({
        name: 'routing',
        description: 'Project routing',
        slug: 'routing',
      }),
    });
    expect(serializeSkillDocument(submitted).content).toBe(preview);
    store.completeCreateDraft(revision, '/workspace/routing/SKILL.md');
    fixture.detectChanges();
    expect(root.querySelector('ptah-skill-draft-preview')).toBeNull();
    expect(root.textContent).toContain(
      'Created at /workspace/routing/SKILL.md',
    );
    expect(document.activeElement).toBe(opener);
    expect(opener.getAttribute('aria-disabled')).toBe('true');
  });

  it('confirms dirty per-item search before closing the draft and emits its item identity', () => {
    const { fixture, root, store } = setup();
    expand(root, 'Angular');
    fixture.detectChanges();
    const searched = jest.fn();
    fixture.componentInstance.itemSearchRequested.subscribe(searched);
    button(root, 'Preview draft').click();
    applyPreview(store);
    store.updateDraftFields({ description: 'Unsaved description' });
    fixture.detectChanges();
    const dialog = root.querySelector('dialog');
    if (!dialog) throw new Error('Expected the discard dialog');
    Object.assign(dialog, {
      showModal: () => {
        dialog.open = true;
      },
      close: () => {
        dialog.open = false;
      },
    });
    button(root, 'Search for Angular').click();
    expect(dialog.open).toBe(true);
    expect(searched).not.toHaveBeenCalled();
    button(dialog, 'Keep editing').click();
    expect(store.openDraft()?.description).toBe('Unsaved description');
    button(root, 'Search for Angular').click();
    button(dialog, 'Discard edits').click();
    fixture.detectChanges();
    expect(store.openDraft()).toBeNull();
    expect(searched).toHaveBeenCalledWith({
      itemId: 'angular',
      query: 'Angular',
    });
  });

  it.each(['stack', 'build'])(
    'keeps edited text through rerender and restores the %s expander after dirty Escape',
    async (kind) => {
      const { fixture, root, store } = setup();
      const stack = kind === 'stack';
      const table = root.querySelector(
        stack ? 'ptah-stack-skill-table' : 'ptah-skill-build-table',
      );
      if (!table) throw new Error('Missing row table');
      const name = stack ? 'Angular' : judge.proposals[0].name;
      const expander = expand(table, name);
      fixture.detectChanges();
      button(table, stack ? 'Write a skill by hand' : 'Preview draft').click();
      if (!stack) applyPreview(store);
      store.setDraftMode('edit');
      store.updateDraftFields({
        description: 'Edited description',
        body: 'Edited body',
      });
      fixture.detectChanges();

      const draft = root.querySelector('ptah-skill-draft-preview');
      const text = draft?.querySelector('textarea');
      if (!text) throw new Error('Missing draft body');
      store.toggle(recommended.selectionKey);
      fixture.detectChanges();
      expect(draft?.querySelector('textarea')).toBe(text);
      expect(root.querySelector('ptah-skill-draft-preview textarea')).toBe(
        text,
      );
      await fixture.whenStable();
      expect(text.value).toBe('Edited body');

      const dialog = root.querySelector('dialog');
      if (!dialog) throw new Error('Missing discard dialog');
      text.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      expect(dialog.open).toBe(false);
      draft
        ?.querySelector('input')
        ?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
      expect(dialog.open).toBe(true);
      button(dialog, 'Keep editing').click();
      fixture.detectChanges();
      expect(store.openDraft()?.description).toBe('Edited description');
      expect(expander.getAttribute('aria-expanded')).toBe('true');

      if (stack) {
        draft
          ?.querySelector('input')
          ?.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
          );
      } else {
        expander.click();
      }
      expect(dialog.open).toBe(true);
      button(dialog, 'Discard edits').click();
      fixture.detectChanges();
      expect(store.openDraft()).toBeNull();
      expect(expander.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(expander);
    },
  );

  it('keeps the row open when skill creation blocks closing its draft', () => {
    const { fixture, root, store } = setup();
    const expander = expand(root, 'Angular');
    fixture.detectChanges();
    button(root, 'Write a skill by hand').click();
    fixture.detectChanges();
    button(root, 'Create skill').click();
    fixture.detectChanges();
    expect(store.openDraft()?.busy).toBe(true);
    expander.click();
    fixture.detectChanges();
    expect(root.querySelector('dialog')?.open).toBe(false);
    expect(expander.getAttribute('aria-expanded')).toBe('true');
    expect(store.openDraft()?.busy).toBe(true);
  });

  it('filters Analyze fallback recommendations and returns focus when Show all disappears', async () => {
    const { fixture, root } = setup(null);
    fixture.componentRef.setInput('headingLevel', 1);
    fixture.componentRef.setInput(
      'detectedItems',
      judge.items.map(({ item }) => item),
    );
    fixture.componentRef.setInput('recommendations', [
      {
        skill: recommended.skill,
        evidence: 'Angular',
        score: 1,
      },
    ]);
    fixture.detectChanges();
    const rows = () =>
      root.querySelectorAll('table[aria-label="Recommended skills"] tbody tr');
    expect(rows()).toHaveLength(1);
    const forms = judge.items.find(({ item }) => item.name === 'Forms');
    if (!forms) throw new Error('Missing Forms fixture');
    const select = await selectStackItem(
      fixture,
      root,
      forms.item.kind + ':Forms',
    );
    expect(rows()).toHaveLength(0);
    expect(root.textContent).toContain('No recommended skills cover Forms.');
    const reset = button(root, 'Show all');
    reset.focus();
    reset.click();
    fixture.detectChanges();
    expect(rows()).toHaveLength(1);
    expect(reset.isConnected).toBe(false);
    expect(document.activeElement).toBe(select);
  });

  it('omits the pool denominator in empty and load-error states', () => {
    const { fixture, root, store } = setup(null);
    fixture.componentRef.setInput('store', store);
    fixture.detectChanges();
    const railCount = () =>
      root.querySelector('[data-selection-count]')?.textContent;
    expect(railCount()?.trim()).toBe('0 selected');

    store.setJudge(judge);
    fixture.detectChanges();
    expect(railCount()).toMatch(/of \d+ selected/);
    fixture.componentRef.setInput('loadError', true);
    fixture.componentRef.setInput('error', 'Could not load skills');
    fixture.detectChanges();
    expect(railCount()?.trim()).toBe('0 selected');
  });

  it('offers to continue without skills when retained IDs have no candidates', () => {
    const { fixture, root, store } = setup({
      ...judge,
      items: [],
      candidates: [],
      proposals: [],
    });
    store.setSelectedIds(new Set(['owner/repo/old-skill']));
    const skip = jest.fn();
    fixture.componentInstance.skip.subscribe(skip);
    fixture.detectChanges();

    expect(root.textContent).toContain('No skills found for this stack.');
    expect(
      root.querySelector('[data-selection-count]')?.textContent?.trim(),
    ).toBe('0 selected');
    button(root, 'Continue without skills').click();
    expect(skip).toHaveBeenCalledTimes(1);
    expect(store.selectedIds().size).toBe(1);
  });

  it('does not preview retained IDs that are absent from a non-empty pool', () => {
    const { fixture, root, store } = setup();
    store.setSelectedIds(new Set(['owner/repo/old-skill']));
    const skip = jest.fn();
    const requested = jest.fn();
    fixture.componentInstance.skip.subscribe(skip);
    fixture.componentInstance.continueRequested.subscribe(requested);
    fixture.detectChanges();

    expect(
      root.querySelector('[data-selection-count]')?.textContent?.trim(),
    ).toBe('0 of 2 selected');
    button(root, 'Continue without skills').click();

    expect(skip).toHaveBeenCalledTimes(1);
    expect(requested).not.toHaveBeenCalled();
    expect(store.selectedIds().size).toBe(1);
  });

  it('counts only pooled skills in the rail and install button for mixed selections', () => {
    const { fixture, root, store } = setup();
    store.setSelectedIds(
      new Set(['owner/repo/angular-patterns', 'owner/repo/old-skill']),
    );
    const skip = jest.fn();
    const requested = jest.fn();
    fixture.componentInstance.skip.subscribe(skip);
    fixture.componentInstance.continueRequested.subscribe(requested);
    fixture.detectChanges();

    expect(
      root.querySelector('[data-selection-count]')?.textContent?.trim(),
    ).toBe('1 of 2 selected');
    expect(root.querySelector('[data-selected-list]')?.textContent).toContain(
      'angular-patterns',
    );
    expect(
      root.querySelector('[data-selected-list]')?.textContent,
    ).not.toContain('owner/repo/old-skill');
    button(root, 'Install 1 skill and continue').click();

    expect(requested).toHaveBeenCalledTimes(1);
    expect(skip).not.toHaveBeenCalled();
  });

  it('shows the loading state, not the load-error state, during a normal first load', () => {
    const { fixture, root } = setup(null);
    // The host sets `loadError` optimistically before a first load's RPC has
    // resolved, so the in-flight `loading` state must take precedence.
    fixture.componentRef.setInput('loadError', true);
    fixture.componentRef.setInput('loading', true);
    fixture.componentRef.setInput('stackLoading', true);
    fixture.detectChanges();
    const table = root.querySelector('ptah-stack-skill-table');
    if (!table) throw new Error('Missing ptah-stack-skill-table');
    expect(table.querySelector('[role="alert"]')).toBeNull();
    const status = table.querySelector('[role="status"]');
    expect(status?.textContent).toContain('Loading your stack');
  });

  it('opens a blank manual draft in the empty state and allows another skill after Create', () => {
    const { fixture, root, store } = setup({
      ...judge,
      method: 'none',
      items: [],
      candidates: [],
      proposals: [],
      counts: { decision: 0, normal: 0, notJudged: 0 },
    });
    expect(root.textContent).toContain('No skills found for this stack.');
    expect(root.querySelector('ptah-skill-review-summary')).toBeNull();
    const search = root.querySelector('[aria-labelledby="search-title"]');
    if (!search) throw new Error('Missing search controls');
    const opener = button(search, 'Write a skill by hand');
    store.openConsent([]);
    fixture.detectChanges();
    expect(opener.disabled).toBe(true);
    expect(store.openBlankManualDraft().status).toBe('blocked');
    store.closeConsent();
    fixture.detectChanges();
    opener.click();
    fixture.detectChanges();
    const first = store.openDraft();
    expect(first).toMatchObject({
      kind: 'manual',
      itemId: null,
      coveredItemIds: [],
      mode: 'edit',
      name: '',
      description: '',
      body: '',
    });
    store.updateDraftFields({ name: 'first-skill', body: '# First skill' });
    expect(store.openBlankManualDraft().status).toBe('confirm-dirty');
    fixture.detectChanges();
    button(search, 'Create skill').click();
    const revision = store.openDraft()?.revision;
    if (revision === undefined) throw new Error('Expected a submitted draft');
    expect(store.openBlankManualDraft().status).toBe('busy');
    store.completeCreateDraft(revision, '/workspace/first-skill/SKILL.md');
    fixture.detectChanges();
    expect(document.activeElement).toBe(opener);
    opener.click();
    fixture.detectChanges();
    expect(store.openDraft()?.key).not.toBe(first?.key);
    expect(store.openDraft()?.body).toBe('');
    expect(renderDraft(fixture).usedSlugs()).toEqual(['first-skill']);
  });

  it('shows Show-all under All verdict when an item filter hides candidates and clears the item filter', async () => {
    const second = candidate('rxjs-patterns');
    const { fixture, root, store } = setup({
      ...judge,
      items: [
        judge.items[0],
        item('RxJS', {
          registry: 'matched',
          candidateIds: [second.candidateId],
          outcomes: [
            {
              verdict: 'install',
              candidateId: second.candidateId,
              reason: 'Covers reactive streams',
              stage: 'decision',
            },
          ],
          judgedBy: 'decision',
        }),
      ],
      candidates: [recommended, rejected, second],
      counts: { decision: 2, normal: 0, notJudged: 0 },
      proposals: [],
    });
    await selectStackItem(fixture, root, 'angular');
    fixture.detectChanges();
    expect(store.verdictFilter()).toBe('all');
    expect(store.activeItemId()).toBe('angular');
    button(root, 'Show all').click();
    fixture.detectChanges();
    expect(store.activeItemId()).toBeNull();
    expect(root.textContent).not.toContain('Show all');
  });

  it('hides Show all while a pinned draft row keeps the sole chosen skill reachable', async () => {
    const shared = candidate('shared-skill');
    const { fixture, root, store } = setup({
      method: 'decision',
      counts: { decision: 2, normal: 0, notJudged: 0 },
      items: [
        item('Angular', {
          registry: 'matched',
          candidateIds: [],
          outcomes: [
            {
              verdict: 'no-skill',
              reason: 'Not needed for Angular',
              stage: 'decision',
            },
          ],
          judgedBy: 'decision',
        }),
        item('RxJS', {
          registry: 'matched',
          candidateIds: [shared.candidateId],
          candidateAssessments: [
            { candidateId: shared.candidateId, eligible: true },
          ],
          outcomes: [
            {
              verdict: 'install',
              candidateId: shared.candidateId,
              reason: 'Covers RxJS streams',
              stage: 'decision',
            },
          ],
          judgedBy: 'decision',
        }),
      ],
      candidates: [shared],
      proposals: [],
      stages: [],
    });

    expand(root, 'RxJS');
    fixture.detectChanges();
    const draftOpener = root.querySelector<HTMLButtonElement>(
      'button[aria-label="Write a skill by hand for RxJS"]',
    );
    if (!draftOpener) throw new Error('Missing RxJS manual draft opener');
    draftOpener.click();
    fixture.detectChanges();

    await selectStackItem(fixture, root, 'angular');
    fixture.detectChanges();

    expect(store.verdictFilter()).toBe('all');
    expect(store.activeItemId()).toBe('angular');
    expect(
      root.querySelectorAll('td[ptahColumn="skill"] input[type="checkbox"]'),
    ).toHaveLength(1);
    expect(store.hiddenPoolCandidateCount()).toBe(0);
    expect(root.textContent).not.toContain('Show all');

    store.closeDraft();
    fixture.detectChanges();

    expect(
      root.querySelectorAll('td[ptahColumn="skill"] input[type="checkbox"]'),
    ).toHaveLength(0);
    expect(store.hiddenPoolCandidateCount()).toBe(1);
    expect(button(root, 'Show all')).toBeTruthy();
  });

  it('updates Show-all when per-item manual search renders or clears a pool candidate', async () => {
    const shared = candidate('shared-skill');
    const outsidePool = candidate('outside-pool').skill;
    const { fixture, root, store } = setup({
      method: 'decision',
      counts: { decision: 2, normal: 0, notJudged: 0 },
      items: [
        item('Angular', {
          registry: 'matched',
          candidateIds: [],
          outcomes: [
            {
              verdict: 'no-skill',
              reason: 'Not needed for Angular',
              stage: 'decision',
            },
          ],
          judgedBy: 'decision',
        }),
        item('RxJS', {
          registry: 'matched',
          candidateIds: [shared.candidateId],
          candidateAssessments: [
            { candidateId: shared.candidateId, eligible: true },
          ],
          outcomes: [
            {
              verdict: 'install',
              candidateId: shared.candidateId,
              reason: 'Covers RxJS streams',
              stage: 'decision',
            },
          ],
          judgedBy: 'decision',
        }),
      ],
      candidates: [shared],
      proposals: [],
      stages: [],
    });

    await selectStackItem(fixture, root, 'angular');
    fixture.detectChanges();
    expect(store.verdictFilter()).toBe('all');
    expect(store.activeItemId()).toBe('angular');
    expect(button(root, 'Show all')).toBeTruthy();

    expand(root, 'Angular');
    fixture.detectChanges();

    // Non-pool search result renders on Angular's row without changing hidden pool count.
    store.setItemSearchResults('angular', [outsidePool]);
    fixture.detectChanges();
    expect(
      root.querySelectorAll(
        'table[aria-label^="Search results for "] [data-testid="skill-candidate-row"]',
      ),
    ).toHaveLength(1);
    expect(store.hiddenPoolCandidateCount()).toBe(1);
    expect(button(root, 'Show all')).toBeTruthy();

    // Pool candidate returned for Angular renders a selectable card and drops hidden count to 0.
    store.setItemSearchResults('angular', [shared.skill]);
    fixture.detectChanges();
    expect(
      root.querySelectorAll(
        'table[aria-label^="Search results for "] [data-testid="skill-candidate-row"]',
      ),
    ).toHaveLength(1);
    expect(store.hiddenPoolCandidateCount()).toBe(0);
    expect(root.textContent).not.toContain('Show all');

    // Clearing Angular's search results removes the card and restores the hidden count to 1.
    store.clearItemSearchResults('angular');
    fixture.detectChanges();
    expect(
      root.querySelectorAll(
        'table[aria-label^="Search results for "] [data-testid="skill-candidate-row"]',
      ),
    ).toHaveLength(0);
    expect(store.hiddenPoolCandidateCount()).toBe(1);
    expect(button(root, 'Show all')).toBeTruthy();
  });

  it('preserves itemId when searching from a duplicate-named judged unmatched row', () => {
    const { fixture, root } = setup({
      ...judge,
      items: [
        {
          ...item('Shared', {
            outcomes: [
              {
                verdict: 'no-skill',
                reason: 'First shared',
                stage: 'decision',
              },
            ],
            judgedBy: 'decision',
          }),
          itemId: 'framework:shared',
        },
        {
          ...item('Shared', {
            outcomes: [
              {
                verdict: 'no-skill',
                reason: 'Second shared',
                stage: 'decision',
              },
            ],
            judgedBy: 'decision',
          }),
          itemId: 'pattern:shared',
          item: {
            name: 'Shared',
            kind: 'pattern',
            evidence: 'pattern evidence',
            sourcePhase: 'test',
          },
        },
      ],
      candidates: [],
      proposals: [],
      counts: { decision: 2, normal: 0, notJudged: 0 },
    });
    const itemSearched = jest.fn();
    const generalSearched = jest.fn();
    fixture.componentInstance.itemSearchRequested.subscribe(itemSearched);
    fixture.componentInstance.searchRequested.subscribe(generalSearched);
    const expanders = [
      ...root.querySelectorAll<HTMLButtonElement>(
        'button[aria-label="Details for Shared"]',
      ),
    ];
    expanders.forEach((expander) => expander.click());
    fixture.detectChanges();
    const searchButtons = [
      ...root.querySelectorAll<HTMLButtonElement>(
        'ptah-stack-skill-row-detail button',
      ),
    ].filter((btn) => btn.textContent?.includes('Search for Shared'));
    expect(searchButtons).toHaveLength(2);
    searchButtons[1]?.click();
    expect(itemSearched).toHaveBeenCalledWith({
      itemId: 'pattern:shared',
      query: 'Shared',
    });
    expect(generalSearched).not.toHaveBeenCalled();
  });

  it('keeps stack item order and sorts candidate tables and the selection rail by installs descending', () => {
    const makeCand = (
      id: string,
      installs: number,
      source = 'owner/repo',
    ): SkillJudgeCandidate => ({
      candidateId: `${source}/${id}`.toLowerCase(),
      selectionKey: `${source}/${id}`,
      skill: {
        source,
        skillId: id,
        name: id,
        description: `${id} description`,
        installs,
        isInstalled: false,
      },
      deprecated: false,
    });

    const installLow = makeCand('install-low', 40);
    const installHigh = makeCand('install-high', 9500);
    const installMid = makeCand('install-mid', 600);
    const resLow = makeCand('res-low', 10);
    const resHigh = makeCand('res-high', 5200);
    const resMid = makeCand('res-mid', 310);
    const njLow = makeCand('nj-low', 25);
    const njHigh = makeCand('nj-high', 4100);
    const njMid = makeCand('nj-mid', 290);

    const { fixture, root, store } = setup({
      method: 'mixed',
      counts: { decision: 3, normal: 0, notJudged: 1 },
      items: [
        item('FirstItem', {
          registry: 'matched',
          candidateIds: [installLow.candidateId, resLow.candidateId],
          outcomes: [
            {
              verdict: 'install',
              candidateId: installLow.candidateId,
              reason: 'First stack item has low installs',
              stage: 'decision',
            },
          ],
          judgedBy: 'decision',
        }),
        item('SecondItem', {
          registry: 'matched',
          candidateIds: [installMid.candidateId, resMid.candidateId],
          outcomes: [
            {
              verdict: 'install',
              candidateId: installMid.candidateId,
              reason: 'Second stack item has mid installs',
              stage: 'decision',
            },
          ],
          judgedBy: 'decision',
        }),
        item('ThirdItem', {
          registry: 'matched',
          candidateIds: [installHigh.candidateId, resHigh.candidateId],
          outcomes: [
            {
              verdict: 'install',
              candidateId: installHigh.candidateId,
              reason: 'Third stack item has highest installs',
              stage: 'decision',
            },
          ],
          judgedBy: 'decision',
        }),
        item('NotJudgedItem', {
          registry: 'matched',
          candidateIds: [
            njLow.candidateId,
            njMid.candidateId,
            njHigh.candidateId,
          ],
          outcomes: [],
          judgedBy: 'none',
        }),
      ],
      candidates: [
        installLow,
        installMid,
        installHigh,
        resLow,
        resMid,
        resHigh,
        njLow,
        njMid,
        njHigh,
      ],
      proposals: [],
      stages: [],
    });

    store.setItemSearchResults('notjudgeditem', [
      makeCand('manual-low', 15).skill,
      makeCand('manual-top', 7700).skill,
      makeCand('manual-mid', 480).skill,
    ]);
    fixture.componentRef.setInput('searchResults', [
      makeCand('search-low', 5).skill,
      makeCand('search-high', 3300).skill,
      makeCand('search-mid', 220).skill,
    ]);
    fixture.detectChanges();

    expand(root, 'NotJudgedItem');
    fixture.detectChanges();
    const cardNames = (selector: string): string[] =>
      [...root.querySelectorAll(`${selector} input[type="checkbox"]`)].map(
        (el) => (el.getAttribute('aria-label') ?? '').replace(/^Select /, ''),
      );

    expect(
      cardNames(
        'table[aria-label="Stack items and chosen skills"] td[ptahColumn="skill"]',
      ),
    ).toEqual(['install-low', 'install-mid', 'install-high', 'manual-top']);
    expect(cardNames('table[aria-label="Other candidates"]')).toEqual([
      'res-high',
      'res-mid',
      'res-low',
    ]);
    expect(
      cardNames('table[aria-label="Candidates for NotJudgedItem"]'),
    ).toEqual([
      'manual-top',
      'nj-high',
      'manual-mid',
      'nj-mid',
      'nj-low',
      'manual-low',
    ]);
    expect(
      cardNames('table[aria-label="Search results for NotJudgedItem"]'),
    ).toEqual(['manual-top', 'manual-mid', 'manual-low']);
    expect(cardNames('table[aria-label="Search results skills"]')).toEqual([
      'search-high',
      'search-mid',
      'search-low',
    ]);
    expect(
      [
        ...root.querySelectorAll(
          'ptah-skill-selection-rail button[aria-label^="Remove "]',
        ),
      ].map((el) =>
        (el.getAttribute('aria-label') ?? '').replace(/^Remove /, ''),
      ),
    ).toEqual(['install-high', 'install-mid', 'install-low']);
  });

  it('orders filteredRecommendations and otherResults by installs descending in non-judged mode', () => {
    const { fixture, root } = setup(null);
    fixture.componentRef.setInput('recommendations', [
      {
        skill: {
          source: 'owner/repo',
          skillId: 'rec-low',
          name: 'rec-low',
          description: '',
          installs: 25,
          isInstalled: false,
        },
        evidence: 'Angular',
        score: 999,
      },
      {
        skill: {
          source: 'owner/repo',
          skillId: 'rec-high',
          name: 'rec-high',
          description: '',
          installs: 8400,
          isInstalled: false,
        },
        evidence: 'Angular',
        score: 1,
      },
      {
        skill: {
          source: 'owner/repo',
          skillId: 'rec-mid',
          name: 'rec-mid',
          description: '',
          installs: 540,
          isInstalled: false,
        },
        evidence: 'Angular',
        score: 50,
      },
    ]);
    fixture.componentRef.setInput('searchResults', [
      {
        source: 'owner/repo',
        skillId: 'other-low',
        name: 'other-low',
        description: '',
        installs: 12,
        isInstalled: false,
      },
      {
        source: 'owner/repo',
        skillId: 'other-high',
        name: 'other-high',
        description: '',
        installs: 2100,
        isInstalled: false,
      },
    ]);
    fixture.detectChanges();

    const cardNames = (selector: string): string[] =>
      [...root.querySelectorAll(`${selector} input[type="checkbox"]`)].map(
        (el) => (el.getAttribute('aria-label') ?? '').replace(/^Select /, ''),
      );

    expect(cardNames('table[aria-label="Recommended skills"]')).toEqual([
      'rec-high',
      'rec-mid',
      'rec-low',
    ]);
    expect(cardNames('table[aria-label="Search results skills"]')).toEqual([
      'other-high',
      'other-low',
    ]);

    // [M1] Non-judged selection rail sorts by installs DESC regardless of Set insertion order
    fixture.componentRef.setInput(
      'selectedIds',
      new Set([
        'owner/repo/other-low',
        'owner/repo/rec-low',
        'owner/repo/other-high',
        'owner/repo/rec-high',
      ]),
    );
    fixture.detectChanges();
    expect(
      [
        ...root.querySelectorAll(
          'ptah-skill-selection-rail button[aria-label^="Remove "]',
        ),
      ].map((el) =>
        (el.getAttribute('aria-label') ?? '').replace(/^Remove /, ''),
      ),
    ).toEqual(['rec-high', 'other-high', 'rec-low', 'other-low']);
  });

  it('[M1] keeps selection rail ordered by installs DESC after toggling a higher-install skill in judged mode', () => {
    const makeCand = (id: string, installs: number): SkillJudgeCandidate => ({
      candidateId: `owner/repo/${id}`,
      selectionKey: `owner/repo/${id}`,
      skill: {
        source: 'owner/repo',
        skillId: id,
        name: id,
        description: `${id} description`,
        installs,
        isInstalled: false,
      },
      deprecated: false,
    });
    const lowInstall = makeCand('low-install', 50);
    const midInstall = makeCand('mid-install', 400);
    const hugeResidual = makeCand('huge-residual', 12_500);

    const { fixture, root, store } = setup({
      method: 'decision',
      counts: { decision: 2, normal: 0, notJudged: 0 },
      items: [
        item('Alpha', {
          registry: 'matched',
          candidateIds: [lowInstall.candidateId, hugeResidual.candidateId],
          outcomes: [
            {
              verdict: 'install',
              candidateId: lowInstall.candidateId,
              reason: 'Selected by judge',
              stage: 'decision',
            },
          ],
          judgedBy: 'decision',
        }),
        item('Beta', {
          registry: 'matched',
          candidateIds: [midInstall.candidateId],
          outcomes: [
            {
              verdict: 'install',
              candidateId: midInstall.candidateId,
              reason: 'Selected by judge',
              stage: 'decision',
            },
          ],
          judgedBy: 'decision',
        }),
      ],
      candidates: [lowInstall, midInstall, hugeResidual],
      proposals: [],
      stages: [],
    });

    const railNames = (): string[] =>
      [
        ...root.querySelectorAll(
          'ptah-skill-selection-rail button[aria-label^="Remove "]',
        ),
      ].map((el) =>
        (el.getAttribute('aria-label') ?? '').replace(/^Remove /, ''),
      );

    expect(railNames()).toEqual(['mid-install', 'low-install']);

    // Toggle a higher-install residual skill; it must move ahead of mid-install and low-install
    store.toggle(hugeResidual.selectionKey);
    fixture.detectChanges();
    expect(railNames()).toEqual([
      'huge-residual',
      'mid-install',
      'low-install',
    ]);
  });
});
