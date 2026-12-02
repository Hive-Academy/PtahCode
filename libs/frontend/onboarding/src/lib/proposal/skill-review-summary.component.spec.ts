import { TestBed } from '@angular/core/testing';
import type { SkillJudgeResult } from '@ptah-extension/shared';
import { PtahTableComponent } from '@ptah-extension/ui';
import { SkillReviewSummaryComponent } from './skill-review-summary.component';

const judge: Pick<SkillJudgeResult, 'method' | 'counts' | 'stages'> = {
  method: 'normal',
  counts: { decision: 0, normal: 2, notJudged: 1 },
  stages: [
    {
      stage: 'decision',
      status: 'failed',
      category: 'invalid-output',
      pairConfigured: { provider: 'provider', model: 'configured-model' },
      pairAttempted: { provider: 'provider', model: 'attempted-model' },
      itemsJudged: 0,
      invalidItemIds: [],
      detail: 'Invalid verdict for the item.',
    },
    {
      stage: 'normal',
      status: 'used',
      pairUsed: { provider: 'provider', model: 'used-model' },
      itemsJudged: 2,
      invalidItemIds: [],
    },
  ],
};

function setup(method: typeof judge | null = judge) {
  const fixture = TestBed.createComponent(SkillReviewSummaryComponent);
  fixture.componentRef.setInput('counts', {
    items: 3,
    covered: 2,
    build: 1,
    noSkill: 0,
    pool: 45,
  });
  fixture.componentRef.setInput('judge', method);
  fixture.detectChanges();
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

describe('SkillReviewSummaryComponent', () => {
  afterEach(() => jest.restoreAllMocks());

  it('shows five counts and the partial AI method summary', () => {
    const { root } = setup();
    expect(
      [...root.querySelectorAll('dt')].map((label) =>
        label.textContent?.trim(),
      ),
    ).toEqual([
      'Stack items',
      'Covered',
      'To build',
      'No skill needed',
      'Skills found',
    ]);
    expect(
      [...root.querySelectorAll('dd')].map((count) =>
        count.textContent?.trim(),
      ),
    ).toEqual(['3', '2', '1', '0', '45']);
    expect(root.querySelector('p')?.textContent).toContain(
      'Picked by AI. Decision model: 0 items. Normal model: 2 items. Not judged: 1 item.',
    );
    expect(root.querySelector('table')).toBeNull();
  });

  it('keeps stage facts in Details when the provider and model column hides', () => {
    jest
      .spyOn(PtahTableComponent.prototype, 'isColumnHidden')
      .mockImplementation((id) => id === 'model');
    const { fixture, root } = setup();
    const button = root.querySelector('button');
    const id = button?.getAttribute('aria-controls');
    const details = root.querySelector<HTMLElement>(`[id="${id}"]`);
    expect(details?.hidden).toBe(true);
    expect(
      setup().root.querySelector('button')?.getAttribute('aria-controls'),
    ).not.toBe(id);

    button?.click();
    fixture.detectChanges();
    expect(button?.getAttribute('aria-expanded')).toBe('true');
    expect(details?.hidden).toBe(false);
    expect(details?.querySelector('table')?.getAttribute('aria-label')).toBe(
      'Review stages',
    );
    expect(
      details?.querySelector('td[data-column="detail"]')?.textContent,
    ).toContain('Model: provider, attempted-model (attempted)');
    expect(details?.textContent).toContain('invalid output');
    expect(details?.textContent).toContain('Invalid verdict for the item.');
    expect(details?.textContent).toContain('provider, used-model (used)');

    button?.click();
    fixture.detectChanges();
    expect(details?.hidden).toBe(true);
    expect(button?.getAttribute('aria-controls')).toBe(id);
  });

  it('shows the registry-order fallback and retains stage diagnostics when present', () => {
    const { root } = setup(null);
    const fallback =
      'Sorted by registry installs. The AI did not judge these skills.';
    expect(root.textContent).toContain(fallback);
    expect(root.querySelector('button')).toBeNull();

    const noJudge = setup({
      ...judge,
      method: 'none',
      stages: [
        {
          stage: 'decision',
          status: 'skipped',
          category: 'no-work',
          pairConfigured: { provider: 'provider', model: 'configured-model' },
          itemsJudged: 0,
          invalidItemIds: [],
        },
      ],
    });
    expect(noJudge.root.textContent).toContain(fallback);
    noJudge.root.querySelector('button')?.click();
    noJudge.fixture.detectChanges();
    expect(noJudge.root.textContent).toContain(
      'provider, configured-model (configured)',
    );
  });
});
