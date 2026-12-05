import { KNOWN_UNPRICED_MODELS, PRICING_MODEL_INVENTORY } from './pricing-model-inventory';
import { findExactModelPricing, findModelPricing, resetPricingMapForTesting, stripPricingEffortSuffix } from './pricing.utils';

describe('bundled pricing coverage', () => {
  beforeAll(() => resetPricingMapForTesting());
  afterAll(() => resetPricingMapForTesting());

  it.each(PRICING_MODEL_INVENTORY)('$provider / $modelId', ({ provider, modelId }) => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const effortBase = provider === 'antigravity' ? stripPricingEffortSuffix(modelId) : undefined;
      const rate = findModelPricing(modelId) ?? (effortBase ? findModelPricing(effortBase) : null);
      if (Object.hasOwn(KNOWN_UNPRICED_MODELS, modelId)) {
        expect(KNOWN_UNPRICED_MODELS[modelId]).toMatch(/\S/);
        expect(rate).toBeNull();
      } else {
        expect(rate).not.toBeNull();
        expect(rate?.inputCostPerToken).toBeGreaterThanOrEqual(0);
        expect(rate?.outputCostPerToken).toBeGreaterThanOrEqual(0);
      }
    } finally {
      warning.mockRestore();
    }
  });

  it('keeps every exception tied to a model in the inventory', () => {
    const ids = new Set(PRICING_MODEL_INVENTORY.map(({ modelId }) => modelId));
    expect(Object.keys(KNOWN_UNPRICED_MODELS).filter((id) => !ids.has(id))).toEqual([]);
  });

  it.each([
    'kimi-for-coding',
    'kimi-for-coding-highspeed',
    'kimi-code/kimi-for-coding',
    'kimi-code/kimi-for-coding-highspeed',
  ])('values the D11 alias %s at the published K2.7 Code rate', (modelId) => {
    expect(KNOWN_UNPRICED_MODELS).not.toHaveProperty(modelId);
    expect(findExactModelPricing(modelId)).toMatchObject({
      modelIdUsed: 'moonshotai/kimi-k2.7-code',
      pricing: { inputCostPerToken: 0.63e-6, outputCostPerToken: 3.5e-6, cacheReadCostPerToken: 0.15e-6 },
    });
  });

  it('keeps the distinct Kimi Code K3.1 Pro selector unpriced', () => {
    const modelId = 'kimi-code/k3.1-pro';
    expect(KNOWN_UNPRICED_MODELS[modelId]).toMatch(/\S/);
    expect(findExactModelPricing(modelId)).toBeNull();
  });
});
