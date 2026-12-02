import { Component, TemplateRef, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type {
  SkillBuildProposal,
  SkillJudgeItem,
} from '@ptah-extension/shared';
import { SkillBuildTableComponent } from './skill-build-table.component';

const proposal: SkillBuildProposal = {
  proposalId: 'project/angular',
  name: 'Angular workspace',
  description: 'Scaffold Angular workspace tasks.',
  itemIds: ['angular'],
};
const item: SkillJudgeItem = {
  itemId: 'angular',
  item: {
    name: 'Angular',
    kind: 'framework',
    evidence: 'project.json',
    sourcePhase: 'analyze',
  },
  registry: 'search-failed',
  candidateIds: [],
  candidateAssessments: [],
  outcomes: [
    {
      verdict: 'build',
      proposalId: proposal.proposalId,
      stage: 'normal',
      reason: 'Add project conventions.',
    },
    {
      verdict: 'build',
      proposalId: 'separate',
      stage: 'decision',
      reason: 'A different proposal.',
    },
  ],
  judgedBy: 'normal',
};

@Component({
  template: `
    <ng-template #draft>
      <textarea aria-label="Draft"></textarea>
      <button type="button">Retry</button>
      <button type="button">Edit by hand</button>
    </ng-template>
  `,
})
class DraftTemplate {
  public readonly draft =
    viewChild.required<TemplateRef<{ $implicit: SkillBuildProposal }>>('draft');
}

function setup() {
  const fixture = TestBed.createComponent(SkillBuildTableComponent);
  fixture.componentRef.setInput('runId', 'run-1');
  fixture.componentRef.setInput('proposals', [proposal]);
  fixture.componentRef.setInput('items', [item]);
  fixture.detectChanges();
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

describe('SkillBuildTableComponent', () => {
  it('renders proposal facts and emits the existing preview request contract', () => {
    const { fixture, root } = setup();
    expect(root.textContent).toContain(proposal.description);
    expect(root.textContent).toContain(item.item.evidence);
    const requested = jest.fn();
    fixture.componentInstance.previewRequested.subscribe(requested);
    const opener = root.querySelector<HTMLButtonElement>(
      'td[data-column="actions"] button',
    );
    opener?.click();
    expect(requested).toHaveBeenCalledWith({
      opener,
      params: {
        runId: 'run-1',
        proposalId: proposal.proposalId,
        proposalName: proposal.name,
        items: [
          {
            itemId: item.itemId,
            name: item.item.name,
            kind: item.item.kind,
            evidence: item.item.evidence,
            buildReasons: ['Add project conventions.'],
          },
        ],
      },
    });
    const detail = root.querySelector<HTMLElement>('tr.ptah-table-detail-row');
    expect(detail?.hidden).toBe(true);
    fixture.componentRef.setInput('openRowIds', new Set([proposal.proposalId]));
    fixture.detectChanges();
    expect(detail?.hidden).toBe(false);
    expect(detail?.textContent).toContain('Search failed for this item');
    expect(detail?.textContent).toContain('Normal model:');
    expect(detail?.textContent).not.toContain('A different proposal.');
  });

  it.each([
    ['search-failed', true, false],
    ['no-match', false, true],
    ['not-searched', false, false],
  ] as const)('explains the registry status %s in proposal detail', (registry, failed, noFit) => {
    const { fixture, root } = setup();
    fixture.componentRef.setInput('items', [{ ...item, registry }]);
    fixture.componentRef.setInput('openRowIds', new Set([proposal.proposalId]));
    fixture.detectChanges();

    const detail = root.querySelector('tr.ptah-table-detail-row');
    expect(detail?.textContent?.includes('Search failed for this item')).toBe(
      failed,
    );
    expect(detail?.textContent?.includes('No registry skill fits.')).toBe(noFit);
  });

  it('explains blocked preview and shows the created path in visible detail', () => {
    const { fixture, root } = setup();
    fixture.componentRef.setInput(
      'disabledReason',
      'Another draft is being saved.',
    );
    fixture.detectChanges();
    const preview = root.querySelector<HTMLButtonElement>(
      'td[data-column="actions"] button',
    );
    const hintId = preview?.getAttribute('aria-describedby') ?? '';
    expect(preview?.disabled).toBe(true);
    expect(document.getElementById(hintId)?.textContent).toContain(
      'Another draft is being saved.',
    );
    fixture.componentRef.setInput('openRowIds', new Set([proposal.proposalId]));
    fixture.componentRef.setInput(
      'createdPaths',
      new Map([[proposal.proposalId, '.agents/skills/angular/SKILL.md']]),
    );
    fixture.detectChanges();
    expect(
      root.querySelector('tr.ptah-table-detail-row code')?.textContent,
    ).toBe('.agents/skills/angular/SKILL.md');
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      'Created at .agents/skills/angular/SKILL.md',
    );
  });

  it('keeps the mounted draft editor on Escape and focuses the expander after an accepted close', () => {
    const templateFixture = TestBed.createComponent(DraftTemplate);
    templateFixture.detectChanges();
    const { fixture, root } = setup();
    fixture.componentRef.setInput('openDraftProposalId', proposal.proposalId);
    fixture.componentRef.setInput(
      'draftPreview',
      templateFixture.componentInstance.draft(),
    );
    fixture.detectChanges();
    const opener = root.querySelector('ptah-table-row-expander button');
    const escaped = jest.fn(() =>
      fixture.componentRef.setInput('openDraftProposalId', null),
    );
    fixture.componentInstance.escapeRequested.subscribe(escaped);
    expect(root.textContent).toContain('Edit by hand');

    root
      .querySelector('textarea')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    expect(escaped).not.toHaveBeenCalled();
    const retry = root.querySelector('tr.ptah-table-detail-row button');
    retry?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.detectChanges();
    expect(escaped).toHaveBeenCalledWith({
      proposalId: proposal.proposalId,
      opener,
    });
    expect(document.activeElement).toBe(opener);
    expect(root.querySelector('textarea')).toBeNull();
  });
});
