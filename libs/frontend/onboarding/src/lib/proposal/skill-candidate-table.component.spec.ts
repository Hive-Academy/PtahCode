import { TestBed } from '@angular/core/testing';
import { PtahTableComponent } from '@ptah-extension/ui';
import {
  SkillCandidateTableComponent,
  type SkillCandidateColumn,
} from './skill-candidate-table.component';
import type { SkillCandidateView } from './stack-skill-table.adapters';

const entry: SkillCandidateView = {
  candidateId: 'example/skills/angular',
  selectionKey: 'Example/Skills/Angular',
  name: 'Angular',
  repo: 'Example/Skills',
  skillId: 'Angular',
  fullId: 'registry/Angular',
  installs: 12400,
  outcome: 'chosen',
  stage: 'decision',
  reason: 'Decision model: Matches the project.',
  covers: ['Angular', 'Nx'],
  rawEvidence: null,
  url: 'https://skills.sh/example/skills/angular',
  installed: true,
  description: 'Skill description',
  matchedByName: false,
};

const columns: readonly SkillCandidateColumn[] = [
  'select',
  'skill',
  'source',
  'installs',
  'outcome',
  'covers',
  'link',
];

function setup(entries: readonly SkillCandidateView[] = [entry]) {
  const fixture = TestBed.createComponent(SkillCandidateTableComponent);
  fixture.componentRef.setInput('entries', entries);
  fixture.componentRef.setInput('columns', columns);
  fixture.componentRef.setInput('label', 'Candidate skills');
  fixture.detectChanges();
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

describe('SkillCandidateTableComponent', () => {
  afterEach(() => jest.restoreAllMocks());

  it('describes the checkbox at every width even without a reason column', () => {
    const hidden = new Set<string>();
    jest
      .spyOn(PtahTableComponent.prototype, 'isColumnHidden')
      .mockImplementation((id) => hidden.has(id));
    const { fixture, root } = setup();
    const checkbox = root.querySelector('input');
    const metaId = checkbox?.getAttribute('aria-describedby');
    const meta = root.querySelector(`[id="${metaId}"]`);
    expect(checkbox?.getAttribute('aria-label')).toBe('Select Angular');
    expect(meta?.textContent).toContain('Example/Skills');
    expect(meta?.textContent).toContain('12,400 installs');
    expect(meta?.textContent).toContain('Chosen');
    expect(meta?.textContent).toContain(entry.reason);
    expect(meta?.textContent).toContain('Angular');
    expect(meta?.textContent).toContain('registry/Angular');
    expect(meta?.querySelector('.sr-only')?.textContent).toContain(
      'Example/Skills',
    );

    hidden.add('source');
    hidden.add('installs');
    hidden.add('covers');
    fixture.componentRef.setInput(
      'selectedKeys',
      new Set([entry.selectionKey]),
    );
    fixture.detectChanges();
    expect(root.querySelector('input')).toBe(checkbox);
    expect(root.querySelector(`[id="${metaId}"]`)).toBe(meta);
    expect(checkbox?.checked).toBe(true);
    expect(
      root.querySelector<HTMLElement>('td[data-column="source"]')?.hidden,
    ).toBe(true);
    expect(
      [...(meta?.querySelectorAll(':scope > span:not(.sr-only)') ?? [])]
        .map((element) => element.textContent)
        .join(' '),
    ).toContain('12,400 installs');
  });

  it('gives the same candidate distinct checkbox and description ids in two tables', () => {
    const ids = [setup().root, setup().root].map((root) => {
      const checkbox = root.querySelector('input');
      const descriptionId = checkbox?.getAttribute('aria-describedby');
      expect(checkbox?.id).toBeTruthy();
      expect(descriptionId).toBeTruthy();
      expect(root.querySelector(`[id="${descriptionId}"]`)).not.toBeNull();
      return { checkboxId: checkbox?.id, descriptionId };
    });
    expect(ids[0].checkboxId).not.toBe(ids[1].checkboxId);
    expect(ids[0].descriptionId).not.toBe(ids[1].descriptionId);
  });

  it('keeps installed candidates selectable and describes the reinstall action', () => {
    const { root } = setup([
      entry,
      { ...entry, candidateId: 'other', installed: false },
    ]);
    const [installed, available] = root.querySelectorAll('input');
    const hint = 'Installed. Selecting it reinstalls it.';
    expect(installed.disabled).toBe(false);
    expect(
      root.querySelector(`[id="${installed.getAttribute('aria-describedby')}"]`)
        ?.textContent,
    ).toContain(hint);
    expect(
      root.querySelector(`[id="${available.getAttribute('aria-describedby')}"]`)
        ?.textContent,
    ).not.toContain(hint);
  });

  it('emits the case-preserving selection key and disables selection while busy', () => {
    const { fixture, root } = setup();
    const toggle = jest.fn();
    fixture.componentInstance.toggleSkill.subscribe(toggle);
    root.querySelector('input')?.click();
    expect(toggle).toHaveBeenCalledWith(entry.selectionKey);

    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    expect(root.querySelector('input')?.disabled).toBe(true);
    root.querySelector('input')?.click();
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it('shows native table headers, exact installs and only valid HTTPS links', () => {
    const { root } = setup([
      entry,
      { ...entry, candidateId: 'other', url: 'javascript:void(0)' },
    ]);
    expect(root.querySelector('table')?.getAttribute('aria-label')).toBe(
      'Candidate skills',
    );
    expect(root.querySelector('th[scope="row"]')?.textContent).toContain(
      'Skill description',
    );
    const installs = root.querySelector('td[data-column="installs"]');
    expect(
      installs?.querySelector('[aria-hidden="true"]')?.textContent,
    ).toContain('12.4k');
    expect(installs?.getAttribute('title')).toBe('12,400 installs');
    const links = root.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0].href).toBe(entry.url);
    expect(links[0].getAttribute('aria-label')).toBe(
      'View Angular on skills.sh',
    );
    expect(links[0].rel).toBe('noopener noreferrer');
  });
});
