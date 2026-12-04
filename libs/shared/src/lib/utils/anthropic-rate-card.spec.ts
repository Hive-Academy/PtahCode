import { DEFAULT_MODEL_PRICING } from './pricing.utils';
import { ANTHROPIC_RATE_CARD, findAnthropicRate } from './anthropic-rate-card';

describe('dated Anthropic rates', () => {
  it.each([
    ['claude-opus-5-5', 4, 20, 5, .20], ['claude-sonnet-5-5', 2, 10, 2.5, .10],
    ['claude-fable-5-2', 8, 40, 10, .20], ['claude-fable-5-1', 10, 50, 12.5, .25],
    ['claude-opus-4-8', 5, 25, 6.25, .50], ['claude-opus-4-7', 5, 25, 6.25, .50],
    ['claude-opus-4-6', 5, 25, 6.25, .50], ['claude-opus-4-5', 5, 25, 6.25, .50],
    ['claude-opus-4-1', 15, 75, 18.75, 1.50], ['claude-opus-4', 15, 75, 18.75, 1.50],
    ['claude-sonnet-4-6', 3, 15, 3.75, .30], ['claude-sonnet-4-5', 3, 15, 3.75, .30],
    ['claude-sonnet-4', 3, 15, 3.75, .30],
    ['claude-haiku-4-5', 1, 5, 1.25, .10],
  ])('prices %s in per-token units', (id, input, output, write, read) => {
    const rate = findAnthropicRate(String(id));
    expect(rate).toMatchObject({ inputCostPerToken: Number(input) * 1e-6, outputCostPerToken: Number(output) * 1e-6,
      cacheCreationCostPerToken: Number(write) * 1e-6, cacheReadCostPerToken: Number(read) * 1e-6,
      catalogVersion: '2026-11-18' });
  });
  it.each([undefined, NaN, -1, Infinity, 100_000.5, 100_000])('uses the Haiku base tier for context %s', context => {
    expect(findAnthropicRate('claude-haiku-5-5', context)).toMatchObject({
      inputCostPerToken: .10 * 1e-6, outputCostPerToken: .50 * 1e-6,
      cacheCreationCostPerToken: .125 * 1e-6, cacheReadCostPerToken: .01 * 1e-6,
    });
  });
  it('uses the Haiku high tier above the boundary', () => {
    expect(findAnthropicRate('claude-haiku-5-5', 100_001)).toMatchObject({
      inputCostPerToken: .50 * 1e-6, outputCostPerToken: 2.50 * 1e-6,
      cacheCreationCostPerToken: .625 * 1e-6, cacheReadCostPerToken: .05 * 1e-6,
    });
  });
  it('bundles sixteen unconditional model IDs', () => {
    expect(Object.keys(ANTHROPIC_RATE_CARD).sort()).toEqual([
      'claude-fable-5-1', 'claude-fable-5-2', 'claude-haiku-4-5',
      'claude-opus-4', 'claude-opus-4-1', 'claude-opus-4-5', 'claude-opus-4-6',
      'claude-opus-4-7', 'claude-opus-4-8', 'claude-opus-5', 'claude-opus-5-5',
      'claude-sonnet-4', 'claude-sonnet-4-5', 'claude-sonnet-4-6',
      'claude-sonnet-5', 'claude-sonnet-5-5',
    ]);
    expect(DEFAULT_MODEL_PRICING['claude-haiku-5-5']).toBeUndefined();
  });
  it.each(['claude-opus', 'claude-opus-5-5-20261118', 'anthropic/claude-opus-5-5', 'constructor'])('rejects non-exact ID %s', id => {
    expect(findAnthropicRate(id)).toBeNull();
  });
});
