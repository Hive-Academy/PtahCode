import { TestBed } from '@angular/core/testing';
import {
  SkillVerdictFilterComponent,
  type SkillVerdictFilterOption,
} from './skill-verdict-filter.component';

const allOptions: SkillVerdictFilterOption[] = [
  { value: 'all', count: 12 },
  { value: 'install', count: 8 },
  { value: 'build', count: 2 },
  { value: 'no-skill', count: 1 },
  { value: 'not-judged', count: 1 },
];

function setup(
  active: 'all' | 'install' | 'build' | 'no-skill' | 'not-judged',
  options: readonly SkillVerdictFilterOption[] = allOptions,
  hiddenCandidateCount?: number,
) {
  const fixture = TestBed.createComponent(SkillVerdictFilterComponent);
  fixture.componentRef.setInput('active', active);
  fixture.componentRef.setInput('options', options);
  if (hiddenCandidateCount !== undefined) {
    fixture.componentRef.setInput('hiddenCandidateCount', hiddenCandidateCount);
  }
  fixture.detectChanges();
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

describe('SkillVerdictFilterComponent', () => {
  it('renders every option with its label and item count', () => {
    const { root } = setup('all');
    expect(root.textContent).toContain('All 12');
    expect(root.textContent).toContain('Install 8');
    expect(root.textContent).toContain('Build 2');
    expect(root.textContent).toContain('No skill needed 1');
    expect(root.textContent).toContain('Not judged 1');
  });

  it('marks the active option and emits the clicked filter value', () => {
    const { fixture, root } = setup('all');
    const filterChange = jest.fn();
    fixture.componentInstance.filterChange.subscribe(filterChange);
    const groupButtons = Array.from(
      root.querySelectorAll<HTMLButtonElement>('[aria-pressed]'),
    );
    expect(
      groupButtons.find((button) => button.textContent?.includes('All')),
    ).toBeTruthy();
    expect(
      groupButtons
        .find((button) => button.textContent?.includes('Install'))
        ?.getAttribute('aria-pressed'),
    ).toBe('false');
    expect(
      groupButtons
        .find((button) => button.textContent?.includes('All'))
        ?.getAttribute('aria-pressed'),
    ).toBe('true');

    groupButtons
      .find((button) => button.textContent?.includes('Install'))
      ?.click();
    expect(filterChange).toHaveBeenCalledWith('install');
  });

  it('requests all candidates through an action distinct from setting a verdict', () => {
    const { fixture, root } = setup('install', allOptions, 5);
    const filterChange = jest.fn();
    const showAllRequested = jest.fn();
    fixture.componentInstance.filterChange.subscribe(filterChange);
    fixture.componentInstance.showAllRequested.subscribe(showAllRequested);
    expect(root.textContent).toContain(
      '5 more candidates are hidden by the filter.',
    );

    const showAll = Array.from(
      root.querySelectorAll<HTMLButtonElement>('button'),
    ).find((button) => button.textContent?.includes('Show all'));
    showAll?.click();
    expect(showAllRequested).toHaveBeenCalledTimes(1);
    expect(filterChange).not.toHaveBeenCalled();
  });

  it('pluralizes one hidden candidate, shows Show-all under All when hidden count is positive, and hides at zero', () => {
    const { root: singleRoot } = setup('build', allOptions, 1);
    expect(singleRoot.textContent).toContain(
      '1 more candidate is hidden by the filter.',
    );

    const { fixture: allFixture, root: allRoot } = setup('all', allOptions, 7);
    const showAllRequested = jest.fn();
    allFixture.componentInstance.showAllRequested.subscribe(showAllRequested);
    expect(allRoot.textContent).toContain(
      '7 more candidates are hidden by the filter.',
    );
    Array.from(allRoot.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.includes('Show all'))
      ?.click();
    expect(showAllRequested).toHaveBeenCalledTimes(1);

    const { root: allZeroRoot } = setup('all', allOptions, 0);
    expect(allZeroRoot.textContent).not.toContain('Show all');

    const { root: zeroRoot } = setup('not-judged', allOptions, 0);
    expect(zeroRoot.textContent).not.toContain('Show all');
  });
});
