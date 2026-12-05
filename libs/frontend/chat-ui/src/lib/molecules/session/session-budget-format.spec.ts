import type { SessionBudgetState } from '@ptah-extension/shared';
import {
  budgetTooltip,
  costBudgetSuffix,
  costBudgetText,
  costTooltip,
  formatBudgetUsd,
  inspectorBudgetDisplay,
  tokensBudgetSuffix,
  tokensTooltip,
} from './session-budget-format';

const TOKENS_BUDGET: SessionBudgetState = {
  sessionId: 'session-1',
  stage: 'normal',
  unit: 'tokens',
  measure: 'tokens',
  used: 14_900_000,
  limit: 50_000_000,
  percent: 29.8,
  lowerBound: false,
  revision: 4,
  compactions: 0,
  autoHandoff: false,
};

const COST_BUDGET: SessionBudgetState = {
  ...TOKENS_BUDGET,
  unit: 'cost',
  measure: 'cost',
  used: 1,
  limit: 30,
};

const LOWER_BOUND_BUDGET: SessionBudgetState = {
  ...COST_BUDGET,
  measure: 'cost-lower-bound',
  used: 8.96,
  lowerBound: true,
};

const WEIGHTED_BUDGET: SessionBudgetState = {
  ...COST_BUDGET,
  measure: 'weighted-fallback',
  used: 6_200_000,
  limit: 9_000_000,
};

const FIGURES = { tokensLabel: '14.9M', totalCost: 38.18 };

const THRESHOLDS =
  'At 50% Ptah lowers auto-compact; at 80% you can ask the agent to wrap up and hand off.';

describe('session-budget-format', () => {
  describe('formatBudgetUsd', () => {
    it('drops cents from a whole-dollar limit', () => {
      expect(formatBudgetUsd(30)).toBe('$30');
    });

    it('keeps two decimals when the limit has cents', () => {
      expect(formatBudgetUsd(12.5)).toBe('$12.50');
    });
  });

  describe('tokensBudgetSuffix', () => {
    it('shows the token limit for a tokens budget', () => {
      expect(tokensBudgetSuffix(TOKENS_BUDGET)).toBe('/ 50.0M');
    });

    it('shows weighted tokens on the token chip with the correct tooltip', () => {
      const weighted = { ...TOKENS_BUDGET, measure: 'weighted-tokens' as const };
      expect(tokensBudgetSuffix(weighted)).toBe('/ 50.0M');
      const line = budgetTooltip(weighted, FIGURES);
      expect(line).toContain('Weighted session tokens: 29% used (14.9M of 50.0M)');
      expect(costTooltip(weighted, line)).toBeNull();
      expect(tokensTooltip(weighted, line, 'Breakdown')).toContain(line);
    });

    it('uses weighted usage even when the TOKENS chip differs', () => {
      const weighted = { ...TOKENS_BUDGET, measure: 'weighted-tokens' as const, used: 1_000_000, percent: 2 };
      expect(budgetTooltip(weighted, { ...FIGURES, tokensLabel: '10.0M' })).toContain('2% used (1.0M of 50.0M)');
    });

    it.each([null, COST_BUDGET, LOWER_BOUND_BUDGET, WEIGHTED_BUDGET])(
      'is null for any other budget: %#',
      (budget) => {
        expect(tokensBudgetSuffix(budget)).toBeNull();
      },
    );
  });

  describe('costBudgetSuffix', () => {
    it('shows the dollar limit for a cost budget', () => {
      expect(costBudgetSuffix(COST_BUDGET)).toBe('/ $30');
    });

    it.each([null, TOKENS_BUDGET, LOWER_BOUND_BUDGET, WEIGHTED_BUDGET])(
      'is null for any other budget: %#',
      (budget) => {
        expect(costBudgetSuffix(budget)).toBeNull();
      },
    );
  });

  describe('costBudgetText', () => {
    it('shows the lower bound against the limit', () => {
      expect(costBudgetText(LOWER_BOUND_BUDGET)).toBe(
        '≥ $8.96 / $30 (some models have no price)',
      );
    });

    it('shows the weighted estimate against its own limit', () => {
      expect(costBudgetText(WEIGHTED_BUDGET)).toBe(
        'est. 6.2M / 9.0M weighted tokens (no price for this model)',
      );
    });

    it.each([null, TOKENS_BUDGET, COST_BUDGET])(
      'keeps the badge for a budget the snapshot can show: %#',
      (budget) => {
        expect(costBudgetText(budget)).toBeNull();
      },
    );

    it('keeps the badge when the fallback has no used figure', () => {
      expect(costBudgetText({ ...LOWER_BOUND_BUDGET, used: null })).toBeNull();
    });
  });

  describe('budgetTooltip', () => {
    it('is null without a budget or a percent', () => {
      expect(budgetTooltip(null, FIGURES)).toBeNull();
      expect(
        budgetTooltip({ ...TOKENS_BUDGET, percent: null }, FIGURES),
      ).toBeNull();
    });

    it('tokens: uses the chip label, not the budget used figure', () => {
      expect(budgetTooltip({ ...TOKENS_BUDGET, used: 1 }, FIGURES)).toBe(
        `Raw session tokens: 29% used (14.9M of 50.0M). ${THRESHOLDS}`,
      );
    });

    it('cost: uses the snapshot total against the dollar limit', () => {
      expect(budgetTooltip(COST_BUDGET, FIGURES)).toBe(
        `Session budget: 29% used ($38.18 of $30). ${THRESHOLDS}`,
      );
    });

    it('cost-lower-bound: marks the budget used figure as a lower bound', () => {
      expect(budgetTooltip(LOWER_BOUND_BUDGET, FIGURES)).toBe(
        `Session budget: 29% used (≥ $8.96 of $30). ${THRESHOLDS}`,
      );
    });

    it('weighted-fallback: uses the weighted estimate and its limit', () => {
      expect(budgetTooltip(WEIGHTED_BUDGET, FIGURES)).toBe(
        `Session budget: 29% used (6.2M of 9.0M). ${THRESHOLDS}`,
      );
    });

    it('weighted-fallback with no used figure shows an em dash', () => {
      expect(budgetTooltip({ ...WEIGHTED_BUDGET, used: null }, FIGURES)).toBe(
        `Session budget: 29% used (— of 9.0M). ${THRESHOLDS}`,
      );
    });
  });

  describe('chip tooltips', () => {
    const LINE = 'Session budget: line';

    it('puts the budget line on COST unless the budget is in tokens', () => {
      expect(costTooltip(COST_BUDGET, LINE)).toBe(LINE);
      expect(costTooltip(WEIGHTED_BUDGET, LINE)).toBe(LINE);
      expect(costTooltip(TOKENS_BUDGET, LINE)).toBeNull();
      expect(costTooltip(null, null)).toBeNull();
    });

    it('appends the budget line to the TOKENS breakdown only for a tokens budget', () => {
      expect(tokensTooltip(TOKENS_BUDGET, LINE, 'Breakdown')).toBe(
        `Breakdown\n\n${LINE}`,
      );
      expect(tokensTooltip(COST_BUDGET, LINE, 'Breakdown')).toBe('Breakdown');
      expect(tokensTooltip(TOKENS_BUDGET, null, 'Breakdown')).toBe('Breakdown');
    });
  });
});

describe('inspectorBudgetDisplay', () => {
  it('uses the state numerator and floors a lower bound for a raw-token measure', () => {
    const display = inspectorBudgetDisplay({ ...TOKENS_BUDGET, used: 1_299, percent: 12.99, lowerBound: true });
    expect(display).toMatchObject({
      label: 'Raw session tokens', numerator: '≥1.2k', limitText: '50.0M',
      percentText: '12%', lowerBound: true, tone: 'gold',
    });
    expect(display.detail).toContain('at least 12% used. at least 1,299 of 50,000,000');
  });

  it('rounds full cost amounts in the accessible detail', () => {
    const display = inspectorBudgetDisplay({ ...COST_BUDGET, used: 17.548, limit: 30.129 });
    expect(display.detail).toContain('$17.55 of $30.13');
    expect(display.detail).not.toContain('17.548');
  });

  it('rounds a cost lower bound to cents in the detail and rounds the limit', () => {
    const display = inspectorBudgetDisplay({
      ...COST_BUDGET, measure: 'cost-lower-bound', used: 17.548, limit: 30.129, lowerBound: true,
    });
    expect(display.detail).toContain('at least $17.55 of $30.13');
  });

  it('rounds a sub-cent cost lower bound like the label', () => {
    const display = inspectorBudgetDisplay({
      ...COST_BUDGET, measure: 'cost-lower-bound', used: 0.0042, limit: 30, lowerBound: true,
    });
    expect(display.numerator).toBe('<$0.01+');
    expect(display.detail).toContain('less than $0.01 known, plus cost not counted of $30.00');
    expect(display.detail).not.toContain('at least less');
  });

  it('uses the fallback limit and discloses SDK scope even when cost is the configured unit', () => {
    const display = inspectorBudgetDisplay(WEIGHTED_BUDGET);
    expect(display).toMatchObject({
      label: 'Weighted tokens in place of cost', numerator: '6.2M', limitText: '9.0M',
    });
    expect(display.detail).toContain('SDK usage only, CLI lanes are not counted');
  });
});

// Review fix: the face and the detail use the same cents result.
describe('session-budget-format cents consistency', () => {
  it('rounds $1.005 to $1.01 on the face and in the detail', () => {
    const display = inspectorBudgetDisplay({ ...COST_BUDGET, used: 1.005, percent: 3.35 });
    expect(display.numerator).toBe('$1.01');
    expect(display.detail).toContain('$1.01 of $30.00');
  });

  it('shows a sub-cent amount as <$0.01 in both forms', () => {
    const display = inspectorBudgetDisplay({ ...COST_BUDGET, used: 0.003, percent: 0.01 });
    expect(display.numerator).toBe('<$0.01');
    expect(display.detail).toContain('less than $0.01 of $30.00');
  });

  it('never uses four decimals for a sub-cent chip lower bound', () => {
    expect(costBudgetText({ ...LOWER_BOUND_BUDGET, used: 0.003 })).toBe(
      '<$0.01+ / $30 (some models have no price)',
    );
    expect(budgetTooltip({ ...LOWER_BOUND_BUDGET, used: 0.003 }, FIGURES)).toContain('(<$0.01+ of $30)');
  });
});
