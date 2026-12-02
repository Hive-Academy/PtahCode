import { TestBed } from '@angular/core/testing';
import type {
  SkillCandidateView,
  StackSkillRowView,
} from './stack-skill-table.adapters';
import { StackSkillRowDetailComponent } from './stack-skill-row-detail.component';

const primary: SkillCandidateView = {
  candidateId: 'example/angular',
  selectionKey: 'Example/Angular',
  name: 'Angular',
  repo: 'Example',
  skillId: 'Angular',
  fullId: 'registry/example/angular',
  installs: 20000,
  outcome: 'chosen',
  stage: 'decision',
  reason: 'Decision model: Matches.',
  covers: ['Angular'],
  rawEvidence: 'Angular workspace configuration',
  url: null,
  installed: true,
  description: 'Angular project workflows',
  matchedByName: false,
};
const secondary: SkillCandidateView = {
  ...primary,
  candidateId: 'example/templates',
  selectionKey: 'Example/Templates',
  name: 'Angular Templates',
  fullId: 'registry/example/templates',
  rawEvidence: 'Angular template syntax',
};
const rejected: SkillCandidateView = {
  ...primary,
  candidateId: 'example/legacy',
  selectionKey: 'Example/Legacy',
  name: 'Legacy Angular',
  fullId: 'registry/example/legacy',
  rawEvidence: 'Legacy Angular templates',
  outcome: 'rejected',
  stage: 'normal',
  reason: 'Normal model: Deprecated.',
};

const row: StackSkillRowView = {
  itemId: 'framework:angular',
  name: 'Angular',
  kind: 'framework',
  version: null,
  evidence: 'apps/renderer/project.json',
  verdicts: ['install'],
  coverage: 'covered',
  selectedCount: 1,
  totalCount: 3,
  registry: 'matched',
  originalSearchFailed: false,
  rationale: { stage: 'decision', text: 'The renderer uses Angular.' },
  primary,
  extraChosen: 1,
  candidates: [primary, secondary, rejected],
  proposalIds: [],
};

function setup() {
  const fixture = TestBed.createComponent(StackSkillRowDetailComponent);
  fixture.componentRef.setInput('row', row);
  fixture.componentRef.setInput('mode', 'judged');
  fixture.detectChanges();
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

describe('StackSkillRowDetailComponent', () => {
  it('exposes the decision and evidence as well as full IDs for every candidate outcome', () => {
    const { root } = setup();
    expect(root.textContent).toContain('1 of 3 candidates selected');
    expect(root.textContent).toContain('Decision model:');
    expect(root.textContent).toContain('The renderer uses Angular.');
    expect(root.textContent).toContain('apps/renderer/project.json');
    expect(root.textContent).toContain('Normal model: Deprecated.');
    const ids = [...root.querySelectorAll('details code')].map(
      (element) => element.textContent,
    );
    expect(ids).toEqual([primary.fullId, secondary.fullId, rejected.fullId]);
    for (const candidate of row.candidates) {
      expect(
        root.querySelector('ptah-skill-candidate-table')?.textContent,
      ).toContain(candidate.rawEvidence);
    }
  });

  it('renders optionals in the facts list as each source column hides', () => {
    const { fixture, root } = setup();
    fixture.componentRef.setInput('hiddenFacts', {
      source: true,
      installs: false,
      coverage: true,
    });
    fixture.detectChanges();
    const facts = root.querySelector('dl');
    expect(facts?.textContent).toContain('Source');
    expect(facts?.textContent).toContain('Example');
    expect(facts?.textContent).not.toContain('Installs');
    expect(facts?.textContent).toContain(row.evidence);
  });

  it('emits opener elements, retains scoped results through an error, and emits re-search', () => {
    const { fixture, root } = setup();
    const search = jest.fn();
    const manual = jest.fn();
    const retry = jest.fn();
    fixture.componentInstance.itemSearchRequested.subscribe(search);
    fixture.componentInstance.manualDraftRequested.subscribe(manual);
    fixture.componentInstance.reSearchRequested.subscribe(retry);
    const [searchOpener, manualOpener] =
      root.querySelectorAll<HTMLButtonElement>('button');
    searchOpener.click();
    manualOpener.click();
    expect(search).toHaveBeenCalledWith({
      itemId: row.itemId,
      query: row.name,
      opener: searchOpener,
    });
    expect(manual).toHaveBeenCalledWith({
      itemId: row.itemId,
      opener: manualOpener,
    });

    fixture.componentRef.setInput('scopedSearch', {
      query: row.name,
      searching: true,
      error: null,
      results: [rejected],
    });
    fixture.detectChanges();
    expect(searchOpener.disabled).toBe(true);
    expect(document.activeElement).toBe(root.querySelector('h3'));
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      'Searching for “Angular”',
    );

    fixture.componentRef.setInput('scopedSearch', {
      query: row.name,
      searching: false,
      error: 'Registry unavailable',
      results: [rejected],
    });
    fixture.detectChanges();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      'Registry unavailable',
    );
    expect(root.querySelectorAll('ptah-skill-candidate-table')).toHaveLength(2);
    searchOpener.click();
    expect(retry).toHaveBeenCalledWith({
      itemId: row.itemId,
      query: row.name,
      opener: searchOpener,
    });
  });
});
