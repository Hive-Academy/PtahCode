import 'reflect-metadata';
import { registerProviderPricing, resetPricingMapForTesting } from '@ptah-extension/shared';
import { UsagePricingService } from './usage-pricing.service';
import type { UsageContribution } from './usage-source.types';

const row: UsageContribution = {
  key: 'one', timestampMs: Date.now(), providerId: 'anthropic', modelId: 'missing-model-xyz',
  inputUncachedTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0,
  outputTokens: 2, sourceId: 'test',
};

describe('UsagePricingService', () => {
  const router = {
    getPricing: jest.fn<Promise<null | { inputCostPerToken: number; outputCostPerToken: number; cacheReadCostPerToken?: number; cacheCreationCostPerToken?: number }>, [string]>(),
    ensureHydrated: jest.fn<Promise<boolean>, []>(),
  };
  const service = new UsagePricingService(router);

  afterEach(resetPricingMapForTesting);
  beforeEach(() => {
    router.getPricing.mockReset();
    router.ensureHydrated.mockReset().mockResolvedValue(false);
  });

  const kimiAlias = { ...row, providerId: 'kimi-cli', modelId: 'kimi-for-coding',
    inputUncachedTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000 };

  it('joins the catalog warmup before reading the subscription rate on a cold start', async () => {
    router.ensureHydrated.mockImplementation(async () => {
      registerProviderPricing({ 'moonshotai/kimi-k2.7-code': {
        inputCostPerToken: 0.63e-6, outputCostPerToken: 3.5e-6, cacheReadCostPerToken: 0.15e-6,
      } });
      return true;
    });
    const result = await service.price(kimiAlias);
    expect(router.ensureHydrated).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ costSource: 'model-priced', priceSource: 'openrouter' });
    expect(result.costUsd).toBeCloseTo(4.28, 9);
  });

  it('falls back to the bundled subscription rate when the catalog warmup outlasts the budget', async () => {
    router.ensureHydrated.mockReturnValue(new Promise(() => undefined));
    const deadline = new AbortController();
    const result = await service.price(kimiAlias, deadline);
    expect(deadline.signal.aborted).toBe(true);
    expect(result).toMatchObject({ costSource: 'model-priced', priceSource: 'bundled' });
    expect(result.costUsd).toBeCloseTo(4.28, 9);
    // The expired budget is shared: later rows skip the lookup.
    expect(await service.price(kimiAlias, deadline)).toEqual(result);
    expect(router.ensureHydrated).toHaveBeenCalledTimes(1);
  });

  it('keeps provider reported subscription spend after joining the catalog warmup', async () => {
    expect(await service.price({ ...kimiAlias, reportedCostUsd: 0.42 })).toMatchObject({
      costUsd: 0.42, costSource: 'provider-reported', costBasis: 'reported',
    });
    expect(router.ensureHydrated).toHaveBeenCalledTimes(1);
  });

  it('uses provider reported spend before any model estimate', async () => {
    router.getPricing.mockResolvedValue({ inputCostPerToken: 0.01, outputCostPerToken: 0.02, cacheReadCostPerToken: 0.002 });
    expect(await service.price({ ...row, reportedCostUsd: 0.42 })).toMatchObject({
      costUsd: 0.42, cacheSavingsUsd: 0, costSource: 'provider-reported',
    });
  });

  it.each([
    'kimi-for-coding',
    'kimi-for-coding-highspeed',
    'kimi-code/kimi-for-coding',
    'kimi-code/kimi-for-coding-highspeed',
  ])('prices the D11 Kimi alias %s from the canonical catalog key', async (modelId) => {
    const contribution = { ...row, providerId: 'kimi-cli', modelId,
      inputUncachedTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000 };
    router.getPricing.mockResolvedValue(null);
    const bundled = await service.price(contribution);
    expect(router.getPricing).not.toHaveBeenCalled();
    expect(bundled).toMatchObject({
      costSource: 'model-priced', priceSource: 'bundled', costBasis: 'covered-by-subscription',
    });
    expect(bundled.costUsd).toBeCloseTo(4.28, 9);
    registerProviderPricing({ 'moonshotai/kimi-k2.7-code': {
      inputCostPerToken: 0.63e-6, outputCostPerToken: 3.5e-6, cacheReadCostPerToken: 0.15e-6,
    } });
    const runtime = await service.price(contribution);
    expect(runtime).toMatchObject({ costSource: 'model-priced', priceSource: 'openrouter' });
    expect(runtime.costUsd).toBeCloseTo(4.28, 9);
  });

  it('marks unknown models unpriced', async () => {
    router.getPricing.mockResolvedValue(null);
    expect(await service.price(row)).toMatchObject({ costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced' });
  });

  it.each(['gemini-4-neon', 'claude-opus-5-5-medium', 'gemini-4-hydrogen-high'])(
    'prices %s from its bundled card when the shared catalog deadline expires',
    async (modelId) => {
      router.getPricing.mockReturnValue(new Promise(() => undefined));
      const deadline = new AbortController();
      const contribution = { ...row, providerId: 'antigravity', modelId, cacheReadTokens: 100 };
      const result = await service.price(contribution, deadline);
      expect(deadline.signal.aborted).toBe(false);
      expect(result).toMatchObject({ priceSource: 'bundled', costSource: 'model-priced' });
      expect(result.costUsd).toBeGreaterThan(0);
      expect(await service.price(contribution, deadline)).toEqual(result);
      expect(router.getPricing).not.toHaveBeenCalled();
    },
  );
  it('marks bundled Claude writes with an unknown TTL split unpriced', async () => {
    router.getPricing.mockResolvedValue(null);
    expect(await service.price({ ...row, modelId: 'claude-sonnet-5-5', cacheWriteTokens: 10 })).toMatchObject({
      costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced',
    });
    expect(await service.price({ ...row, modelId: 'claude-sonnet-5-5' })).toMatchObject({ costSource: 'model-priced' });
  });
  it('keeps catalog-hydrated Claude writes unpriced unless provider cost is reported', async () => {
    router.getPricing.mockResolvedValue({ inputCostPerToken: 0.01, outputCostPerToken: 0.02, cacheCreationCostPerToken: 0.03 });
    const usage = { ...row, modelId: 'claude-sonnet-5-5', cacheWriteTokens: 10 };
    expect(await service.price(usage)).toMatchObject({ costUsd: null, costSource: 'unpriced' });
    expect(await service.price({ ...usage, reportedCostUsd: 0.42 })).toMatchObject({ costUsd: 0.42, costSource: 'provider-reported' });
  });

  it('computes cache savings for priced reported usage', async () => {
    router.getPricing.mockResolvedValue({ inputCostPerToken: 0.01, outputCostPerToken: 0.02, cacheReadCostPerToken: 0.002 });
    expect(await service.price({ ...row, cacheReadTokens: 10, reportedCostUsd: 0.5 })).toMatchObject({ costUsd: 0.5, cacheSavingsUsd: 0.08 });
  });

  it('uses provider-qualified OpenRouter pricing', async () => {
    router.getPricing.mockResolvedValue({ inputCostPerToken: 0.01, outputCostPerToken: 0.02 });
    expect(await service.price(row)).toMatchObject({ costUsd: 0.14, costSource: 'model-priced', priceSource: 'openrouter' });
    expect(router.getPricing).toHaveBeenCalledWith('anthropic/missing-model-xyz');
  });

  it.each([
    ['antigravity', 'gemini-4-hydrogen-high', 'google/gemini-4-hydrogen'],
    ['kimi-cli', 'kimi-k2.5', 'moonshotai/kimi-k2.5'],
    ['antigravity', 'Opus 5.5 (medium)', 'anthropic/claude-opus-5-5'],
  ])('uses the published catalog key for %s model %s', async (providerId, modelId, key) => {
    const rate = { inputCostPerToken: 0.01, outputCostPerToken: 0.02 };
    // OpenRouter hydration registers each qualified ID and its native spelling.
    registerProviderPricing({ [key]: rate, [key.slice(key.indexOf('/') + 1)]: rate });
    expect(await service.price({ ...row, providerId, modelId })).toMatchObject({
      costUsd: 0.14, costSource: 'model-priced', priceSource: 'openrouter',
    });
  });

  it.each([
    ['antigravity', 'gemini-4-hydrogen-high', 0.00003],
    ['kimi-cli', 'kimi-k2.6', 0.000013],
  ])('uses bundled pricing offline for %s model %s', async (providerId, modelId, costUsd) => {
    router.getPricing.mockRejectedValue(new Error('offline'));
    expect(await service.price({ ...row, providerId, modelId })).toMatchObject({
      costUsd, costSource: 'model-priced', priceSource: 'bundled',
    });
  });

  it('prices Claude Haiku 5.5 using the row context size instead of staying unpriced', async () => {
    router.getPricing.mockResolvedValue(null);
    expect(await service.price({
      ...row, modelId: 'claude-haiku-5-5',
      inputUncachedTokens: 50_000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 100,
    })).toMatchObject({ costSource: 'model-priced', priceSource: 'bundled' });
  });
});
