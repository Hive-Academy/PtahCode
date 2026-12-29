import { reviewStatusConclusion } from './review-status-conclusion';

describe('reviewStatusConclusion', () => {
  it('fails for accepted Critical or Major findings', () => {
    expect(reviewStatusConclusion('complete', ['Major']).state).toBe('failure');
    expect(
      reviewStatusConclusion('complete', ['Critical', 'Minor']).state,
    ).toBe('failure');
  });
  it('succeeds with a note for only low-severity findings', () => {
    expect(reviewStatusConclusion('complete', ['Minor', 'Nitpick'])).toEqual({
      state: 'success',
      description: 'Review complete; Minor or Nitpick findings noted',
    });
  });
  it('succeeds for a complete clean review', () => {
    expect(reviewStatusConclusion('complete', []).state).toBe('success');
  });
  it.each([
    'partial',
    'cancelled',
    'skipped',
    'dry-run',
    'publication-blocked',
  ] as const)('%s is never success', (outcome) => {
    expect(reviewStatusConclusion(outcome, []).state).toBe('error');
  });
  it('says no lens ran when a partial review reviewed nothing', () => {
    expect(
      reviewStatusConclusion('partial', [], {
        completedLenses: 0,
        totalLenses: 4,
        published: false,
      }),
    ).toEqual({
      state: 'error',
      description: 'Review incomplete: no lens ran',
    });
  });
  it('says partial output was reviewed when lenses were salvaged and no lens completed', () => {
    expect(
      reviewStatusConclusion('partial', ['Major'], {
        completedLenses: 0,
        totalLenses: 4,
        salvagedLenses: 2,
        published: true,
      }),
    ).toEqual({
      state: 'error',
      description:
        'Review partial: no lens finished; partial output of 2 lenses was reviewed; accepted findings are posted',
    });
    expect(
      reviewStatusConclusion('partial', [], {
        completedLenses: 0,
        totalLenses: 4,
        salvagedLenses: 1,
        published: false,
      }).description,
    ).toBe(
      'Review partial: no lens finished; partial output of 1 lens was reviewed; public result unavailable',
    );
  });
  it('does not claim a salvage when no lens completed and none was salvaged, even if published', () => {
    expect(
      reviewStatusConclusion('partial', [], {
        completedLenses: 0,
        totalLenses: 3,
        salvagedLenses: 0,
        published: true,
      }).description,
    ).toBe('Review incomplete: no lens ran');
    expect(
      reviewStatusConclusion('partial', [], {
        completedLenses: 0,
        totalLenses: 3,
        published: true,
      }).description,
    ).toBe('Review incomplete: no lens ran');
  });
  it('gives a reason when only the verifier batch was salvaged', () => {
    expect(
      reviewStatusConclusion('partial', ['Major'], {
        completedLenses: 4,
        totalLenses: 4,
        verifierSalvaged: true,
        published: true,
      }).description,
    ).toBe(
      'Review partial: 4 of 4 lenses ran; verification was cut short; their findings are posted',
    );
  });
  it('counts the lenses that ran and says when their findings are posted', () => {
    expect(
      reviewStatusConclusion('partial', ['Major'], {
        completedLenses: 3,
        totalLenses: 4,
        published: true,
      }),
    ).toEqual({
      state: 'error',
      description:
        'Review partial: 3 of 4 lenses ran; their findings are posted',
    });
    expect(
      reviewStatusConclusion('partial', [], {
        completedLenses: 2,
        totalLenses: 4,
        published: false,
      }),
    ).toEqual({
      state: 'error',
      description:
        'Review partial: 2 of 4 lenses ran; public result unavailable',
    });
  });
  it('clamps impossible lens counts', () => {
    expect(
      reviewStatusConclusion('partial', [], {
        completedLenses: 9,
        totalLenses: 4,
        published: false,
      }).description,
    ).toBe('Review partial: 4 of 4 lenses ran; public result unavailable');
  });
  it('keeps the old partial text without coverage', () => {
    expect(reviewStatusConclusion('partial', []).description).toBe(
      'Review partial; public result unavailable',
    );
  });
  it('names the stage an interrupted attempt did not finish, so it never reads as a pass', () => {
    expect(
      reviewStatusConclusion('partial', [], {
        completedLenses: 4,
        totalLenses: 4,
        published: false,
        interruption: { reason: 'deadline', stage: 'publication' },
      }),
    ).toEqual({
      state: 'error',
      description:
        'Review stopped at publication (time limit reached): 4 of 4 lenses ran; public result unavailable',
    });
    expect(
      reviewStatusConclusion('partial', [], {
        completedLenses: 0,
        totalLenses: 4,
        published: false,
        interruption: { reason: 'lease-lost', stage: 'context' },
      }).description,
    ).toBe('Review stopped at context (queue lease lost): no lens ran');
  });
  it('reports fatal failure', () => {
    expect(reviewStatusConclusion('failed', []).state).toBe('failure');
  });
});
