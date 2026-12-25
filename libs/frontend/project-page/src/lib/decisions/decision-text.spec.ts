import type {
  ProjectDecisionOption,
  ProjectPart,
} from '@ptah-extension/shared';
import {
  costlyLabel,
  decisionLede,
  optionMeaning,
  optionTitle,
  stageAnswer,
  taxNotice,
  unconfirmedItems,
} from './decision-text';

describe('costlyLabel (isCostlyDecision)', () => {
  it('words an `expensive` decision', () => {
    expect(costlyLabel({ expensive: true })).toBe('Costly to change');
  });

  it('words an `expensiveAfter` decision, also when `expensive` is false', () => {
    expect(
      costlyLabel({ expensive: false, expensiveAfter: 'first-users' }),
    ).toBe('Costly to change after the first users');
    expect(costlyLabel({ expensive: false, expensiveAfter: 'launch' })).toBe(
      'Costly to change after launch',
    );
  });

  it('gives no marker when neither is set', () => {
    expect(costlyLabel({ expensive: false })).toBeNull();
  });
});

describe('taxNotice', () => {
  it('returns the data line and the advice sentence after it', () => {
    const notice = taxNotice({
      explain:
        'Rules differ by country. Ptah gives no tax or legal advice. Confirm this with a tax adviser before you decide. Next.',
    });
    expect(notice).toBe(
      'Ptah gives no tax or legal advice. Confirm this with a tax adviser before you decide.',
    );
  });

  it('adds nothing when the data has no such line', () => {
    expect(taxNotice({ explain: 'Pick a database.' })).toBeNull();
  });
});

describe('unconfirmedItems', () => {
  const options = [
    {
      id: 'convex',
      label: 'Convex',
      description: '',
      costNow: '',
      costLater: '',
      profile: {
        leave: 'Export a zip. Whether the zip holds files is not confirmed.',
      },
    },
    {
      id: 'custom',
      label: 'Custom application',
      description: '',
      costNow: '',
      costLater: '',
      profile: {
        cost: 'Not researched.',
        limits: 'Not researched.',
        lockIn: 'Not researched.',
        leave: 'Not researched.',
      },
    },
  ] as ProjectDecisionOption[];
  const parts = [
    {
      id: 'files',
      name: 'Files',
      pathMap: { convex: { how: 'partly', note: 'Limits are not confirmed.' } },
    },
  ] as unknown as ProjectPart[];

  it('lists every "not confirmed" and "not researched" line, named by option', () => {
    expect(unconfirmedItems(options, parts)).toEqual([
      'Convex, leaving: Whether the zip holds files is not confirmed.',
      'Convex, files: Limits are not confirmed.',
      'Custom application: cost, limits, lock-in and leaving are not researched.',
    ]);
  });
});

describe('stageAnswer', () => {
  const decision = {
    id: 'd',
    title: 'Q?',
    options: [{ id: 'a', label: 'A' }],
  } as never;

  it('stages in the chat box when a tab is known, and never sends', () => {
    const outbox = {
      draftDecision: jest.fn().mockReturnValue(true),
      composeDrafted: jest.fn(),
    };
    expect(stageAnswer(outbox, '/r', 'tab', decision, 'a')).toBe(true);
    expect(outbox.composeDrafted).toHaveBeenCalledWith('/r', 'tab');
  });

  it('stays on the page without a tab', () => {
    const outbox = {
      draftDecision: jest.fn().mockReturnValue(true),
      composeDrafted: jest.fn(),
    };
    stageAnswer(outbox, '/r', null, decision, 'a');
    expect(outbox.composeDrafted).not.toHaveBeenCalled();
  });

  it('does not compose when nothing was drafted', () => {
    const outbox = {
      draftDecision: jest.fn().mockReturnValue(false),
      composeDrafted: jest.fn(),
    };
    expect(stageAnswer(outbox, '/r', 'tab', decision, 'zz')).toBe(false);
    expect(outbox.composeDrafted).not.toHaveBeenCalled();
  });
});

describe('option and decision wording by depth', () => {
  const option = {
    label: 'Shared tables, a community id on every row',
    description: 'All communities share the same tables.',
    simple: {
      label: 'Everyone in one shared store',
      meaning: 'Cheaper to run.',
    },
  };

  it('shows the plain label and meaning in Simple view, never the technical label', () => {
    expect(optionTitle(option, true)).toBe('Everyone in one shared store');
    expect(optionMeaning(option, true)).toBe('Cheaper to run.');
  });

  it('shows the real label and description in Technical view', () => {
    expect(optionTitle(option, false)).toBe(option.label);
    expect(optionMeaning(option, false)).toBe(option.description);
  });

  it('falls back to the real words when the option has no plain text', () => {
    const bare = { label: 'Supabase', description: 'Hosted Postgres.' };
    expect(optionTitle(bare, true)).toBe('Supabase');
    expect(optionMeaning(bare, true)).toBe('Hosted Postgres.');
  });

  it('leads with the plain text in Simple view and the technical text otherwise', () => {
    const d = {
      explain: 'A tenant is one community.',
      simple: { what: 'Keep groups apart.', meaning: 'Trust matters.' },
    };
    expect(decisionLede(d, true)).toBe('Keep groups apart. Trust matters.');
    expect(decisionLede(d, false)).toBe('A tenant is one community.');
    expect(decisionLede({ explain: 'Only this.' }, true)).toBe('Only this.');
  });
});
