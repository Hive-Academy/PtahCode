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
      reviewStatusConclusion('partial', ['Minor'], {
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
      reviewStatusConclusion('partial', ['Minor'], {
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
      reviewStatusConclusion('partial', ['Minor'], {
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
  describe('a partial review with a Critical or Major finding', () => {
    const coverage = {
      completedLenses: 3,
      totalLenses: 4,
      published: true,
    } as const;
    it('fails and says that the review is partial', () => {
      expect(reviewStatusConclusion('partial', ['Major'], coverage)).toEqual({
        state: 'failure',
        description:
          'Major finding; review partial: 3 of 4 lenses ran; their findings are posted',
      });
    });
    it('names the higher level when both occur', () => {
      expect(
        reviewStatusConclusion(
          'partial',
          ['Minor', 'Major', 'Critical'],
          coverage,
        ).description,
      ).toMatch(/^Critical finding; review partial/);
    });
    it('fails also when no lens finished but partial output was reviewed', () => {
      const result = reviewStatusConclusion('partial', ['Critical'], {
        completedLenses: 0,
        totalLenses: 4,
        salvagedLenses: 1,
        published: true,
      });
      expect(result.state).toBe('failure');
      expect(result.description).toContain('review partial');
    });
    it('names the interrupted stage', () => {
      expect(
        reviewStatusConclusion('partial', ['Major'], {
          ...coverage,
          interruption: { reason: 'deadline', stage: 'publication' },
        }).description,
      ).toBe(
        'Major finding; review stopped at publication (time limit reached): 3 of 4 lenses ran; their findings are posted',
      );
    });
    it('stays an error for Minor or Nitpick findings only', () => {
      expect(
        reviewStatusConclusion('partial', ['Minor', 'Nitpick'], coverage).state,
      ).toBe('error');
    });
    it('keeps the old text without coverage', () => {
      expect(reviewStatusConclusion('partial', ['Major']).state).toBe('error');
    });
    it('keeps the level, the partial mark and what was posted inside 140 characters', () => {
      const text = reviewStatusConclusion('partial', ['Major'], {
        ...coverage,
        verifierSalvaged: true,
        withheldFindings: 12,
        unverifiedSeverities: ['Critical', 'Major', 'Minor', 'Nitpick'],
      }).description;
      const cut = text.slice(0, 140);
      expect(
        cut.startsWith('Major finding; review partial: 3 of 4 lenses ran'),
      ).toBe(true);
      expect(cut).toContain('their findings are posted');
    });
    it('keeps the unpublished mark inside 140 characters for an interrupted review', () => {
      const text = reviewStatusConclusion('partial', ['Critical'], {
        completedLenses: 3,
        totalLenses: 4,
        published: false,
        withheldFindings: 12,
        unverifiedSeverities: ['Critical', 'Major', 'Minor', 'Nitpick'],
        interruption: { reason: 'heartbeat-failed', stage: 'verification' },
      }).description;
      expect(text.slice(0, 140)).toContain('public result unavailable');
    });
  });
  describe('verification gaps in a partial status', () => {
    it('names withheld findings and unverified severities in a fixed order', () => {
      expect(
        reviewStatusConclusion('partial', [], {
          completedLenses: 4,
          totalLenses: 4,
          published: true,
          withheldFindings: 2,
          unverifiedSeverities: ['Minor', 'Critical', 'Minor'],
        }).description,
      ).toBe(
        'Review partial: 4 of 4 lenses ran; their findings are posted; 2 withheld; unverified: Critical, Minor',
      );
    });
    it('leaves out the cut-short remark when a gap is named', () => {
      expect(
        reviewStatusConclusion('partial', [], {
          completedLenses: 4,
          totalLenses: 4,
          published: true,
          verifierSalvaged: true,
          withheldFindings: 1,
        }).description,
      ).toBe(
        'Review partial: 4 of 4 lenses ran; their findings are posted; 1 withheld',
      );
    });
    it('says nothing about gaps when there are none or the count is zero', () => {
      expect(
        reviewStatusConclusion('partial', [], {
          completedLenses: 4,
          totalLenses: 4,
          published: true,
          withheldFindings: 0,
          unverifiedSeverities: [],
        }).description,
      ).toBe('Review partial: 4 of 4 lenses ran; their findings are posted');
    });
    it('names gaps after a salvaged-lens text too', () => {
      expect(
        reviewStatusConclusion('partial', [], {
          completedLenses: 0,
          totalLenses: 4,
          salvagedLenses: 1,
          published: false,
          withheldFindings: 1,
        }).description,
      ).toBe(
        'Review partial: no lens finished; partial output of 1 lens was reviewed; public result unavailable; 1 withheld',
      );
    });
  });
});
