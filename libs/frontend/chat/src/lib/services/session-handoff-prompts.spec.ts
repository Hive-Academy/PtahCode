import type { SessionBudgetState } from '@ptah-extension/shared';
import { buildHandoffAdvisory } from './session-handoff-prompts';

const BUDGET: SessionBudgetState = {
  sessionId: '11111111-1111-4111-8111-111111111111',
  stage: 'handoff',
  unit: 'tokens',
  measure: 'tokens',
  used: 41_200_000,
  limit: 50_000_000,
  percent: 82.4,
  lowerBound: false,
  revision: 9,
  compactions: 0,
  autoHandoff: true,
};

describe('buildHandoffAdvisory', () => {
  it('describes the token budget when handoff was requested', () => {
    expect(buildHandoffAdvisory(BUDGET).split('\n')[0]).toBe(
      'Ptah budget monitor requested a handoff when this session reached 41.2M tokens (82.4% of its 50.0M-token budget).',
    );
  });

  it('uses dollars for a cost budget', () => {
    const budget: SessionBudgetState = {
      ...BUDGET,
      unit: 'cost',
      measure: 'cost',
      used: 8.96,
      limit: 10,
      percent: 89.6,
    };

    expect(buildHandoffAdvisory(budget).split('\n')[0]).toBe(
      'Ptah budget monitor requested a handoff when this session reached $8.96 (89.6% of its $10 budget).',
    );
  });

  it.each(['percent', 'limit'] as const)('uses just the measured amount when %s is missing', (field) => {
    const budget = { ...BUDGET };
    Reflect.deleteProperty(budget, field);

    expect(buildHandoffAdvisory(budget).split('\n')[0]).toBe(
      'Ptah budget monitor requested a handoff when this session reached 41.2M tokens.',
    );
  });

  it('uses just the measured amount when percent is null', () => {
    expect(buildHandoffAdvisory({ ...BUDGET, percent: null }).split('\n')[0]).toBe(
      'Ptah budget monitor requested a handoff when this session reached 41.2M tokens.',
    );
  });

  it.each([null, { ...BUDGET, used: null, percent: null }])(
    'omits numbers when there is no usage figure (%j)',
    (budget) => {
      expect(buildHandoffAdvisory(budget).split('\n')[0]).toBe(
        'Ptah budget monitor requested a handoff based on this session’s budget.',
      );
    },
  );
});
