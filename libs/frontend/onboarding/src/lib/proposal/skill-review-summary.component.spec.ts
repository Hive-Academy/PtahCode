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

  it('shows neutral registry-order copy and only measured stats without a judge', () => {
    const { root } = setup(null);
    expect(root.getAttribute('data-testid')).toBe('skill-review-summary');
    expect(root.querySelector('p')?.textContent?.trim()).toBe(
      'Showing registry order.',
    );
    expect(
      [...root.querySelectorAll('dt')].map((label) =>
        label.textContent?.trim(),
      ),
    ).toEqual(['Stack items', 'Covered', 'Skills found']);
    expect(root.querySelector('button')).toBeNull();
  });

  it('reports unavailable AI review with the not-judged count and retains stage diagnostics', () => {
    const { fixture, root } = setup({
      ...judge,
      method: 'none',
      counts: { decision: 0, normal: 0, notJudged: 3 },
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
    expect(root.textContent).toContain(
      'AI review is unavailable. Showing registry order (3 not judged).',
    );
    root.querySelector('button')?.click();
    fixture.detectChanges();
    expect(root.textContent).toContain(
      'provider, configured-model (configured)',
    );
  });
});
