import { formatUsageCost, formatUsageTokens, usageDetailsText } from './session-usage-format';
import type { UsageState } from './session-usage-totals';

function figure(value: number | null, state: UsageState = 'exact') {
  return { value, state, causes: [] };
}

describe('session usage formatting', () => {
  it.each([
    [0.0496, 'exact', '$0.05'],
    [0.148, 'lower-bound', '≥$0.15'],
    [0.004, 'exact', '<$0.01'],
    [0.004, 'estimate', '<$0.01'],
    [0, 'exact', '$0.00'],
    [0.086, 'lower-bound', '≥$0.09'],
    [0.29, 'exact', '$0.29'],
    [0.005, 'exact', '$0.01'],
    [1.005, 'exact', '$1.01'],
    [0.00999, 'both', '≥ ~$0.01'],
    [9.999, 'estimate', '~$10.00'],
    [10, 'exact', '$10.00'],
    [10.994, 'lower-bound', '≥$10.99'],
    [1e-7, 'lower-bound', '<$0.01+'],
    [0.004, 'lower-bound', '<$0.01+'],
    [0.004, 'both', '<$0.01+'],
    [0, 'lower-bound', '≥$0.00'],
  ] satisfies [number, UsageState, string][])('rounds %s (%s) to cents as %s', (value, state, expected) => {
    expect(formatUsageCost(figure(value, state))).toBe(expected);
  });

  it.each([
    [0.0496, 'exact'],
    [0.148, 'lower-bound'],
    [17.548, 'estimate'],
  ] satisfies [number, UsageState][])('shows the label amount of %s (%s) in the tooltip', (value, state) => {
    const amount = formatUsageCost(figure(value, state)).replace(/^[≥~ ]+/, '');
    expect(usageDetailsText(figure(value, state), 'cost', 'Session')).toContain(amount);
  });

  it('floors compact tokens without crossing the next unit and includes the marker', () => {
    expect(formatUsageTokens(figure(999_999, 'lower-bound'))).toBe('≥999.9k');
    expect(formatUsageTokens(figure(2_999_999, 'estimate'))).toBe('~2.9M');
    expect(formatUsageTokens(figure(1_030_000_000, 'both'))).toBe('≥ ~1.0B');
    expect(formatUsageTokens(figure(0))).toBe('0');
  });

  it('renders missing figures with an em dash', () => {
    expect(formatUsageTokens(figure(null, 'unknown'))).toBe('—');
    expect(formatUsageCost(figure(null, 'unknown'))).toBe('—');
  });

  it('speaks the full reported value, scope, and causes', () => {
    expect(usageDetailsText({
      ...figure(0.086, 'both'), causes: ['Some SDK usage could not be counted'],
    }, 'cost', 'Session')).toBe('Session: at least about $0.09. Some SDK usage could not be counted');
    expect(usageDetailsText(figure(12_345, 'estimate'), 'tokens', 'Orchestrator'))
      .toBe('Orchestrator: about 12,345 tokens');
    expect(usageDetailsText(figure(0, 'lower-bound'), 'tokens', 'SDK'))
      .toBe('SDK: at least 0 tokens');
  });

  it.each([
    [0.1, '$0.10'],
    [12.5, '$12.50'],
    [0, '$0.00'],
    [0.00000003, 'less than $0.01'],
    [0.0496, '$0.05'],
    [17.548, '$17.55'],
    [1234.56789, '$1,234.57'],
  ])('speaks cost %s as the rounded value %s', (value, expected) => {
    expect(usageDetailsText(figure(value), 'cost', 'Session')).toBe(`Session: ${expected}`);
  });

  it.each([
    [0.00000003, 'less than $0.01 known, plus cost not counted'],
    [0.148, 'at least $0.15'],
    [17.548, 'at least $17.55'],
  ])('rounds a cost lower bound %s like the label: %s', (value, expected) => {
    expect(usageDetailsText(figure(value, 'lower-bound'), 'cost', 'Session')).toBe(`Session: ${expected}`);
  });
});
