import { questionCardsFor } from './project-question-cards';

describe('questionCardsFor', () => {
  const wizard = { workflow: 'harness-new-project' as const };

  it('returns page for a wizard tab on a host with the project page', () => {
    expect(questionCardsFor(wizard, true)).toBe('page');
  });

  it('returns cards for a wizard tab on a host without the project page', () => {
    expect(questionCardsFor(wizard, false)).toBe('cards');
  });

  it.each([
    ['another workflow', { workflow: 'harness-configure' as const }],
    ['no workflow', {}],
    ['no tab', null],
  ])('returns undefined for %s on either host', (_label, tab) => {
    expect(questionCardsFor(tab, true)).toBeUndefined();
    expect(questionCardsFor(tab, false)).toBeUndefined();
  });
});
