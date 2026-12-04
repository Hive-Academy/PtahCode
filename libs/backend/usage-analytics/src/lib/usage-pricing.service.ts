import { inject, injectable } from 'tsyringe';
import { OpenRouterPricingService } from '@ptah-extension/auth-providers';
import { calculateMessageCost, findModelPricing, hasUnknownCacheCreationTtl, isKimiCodeSubscriptionAlias, modelPricingLookupKeys, normalizePricingModelId, pricesCacheTokens, stripPricingEffortSuffix } from '@ptah-extension/shared';
import type { CostSource } from '@ptah-extension/shared';
import type { UsageContribution } from './usage-source.types';

@injectable()
export class UsagePricingService {
  constructor(@inject(OpenRouterPricingService) private readonly openRouter: Pick<OpenRouterPricingService, 'getPricing'>) {}

  async price(contribution: UsageContribution): Promise<{ costUsd: number | null; cacheSavingsUsd: number | null; costSource: CostSource; priceSource: 'openrouter' | 'bundled' | 'unavailable' }> {
    let pricing = null;
    let priceSource: 'openrouter' | 'bundled' | 'unavailable' = 'unavailable';
    const modelId = contribution.modelProviderId || contribution.modelId.includes('/')
      ? contribution.modelId
      : `${contribution.providerId}/${contribution.modelId}`;
    const base = stripPricingEffortSuffix(modelId);
    const effortBase = base && (contribution.providerId === 'antigravity' || normalizePricingModelId(base).startsWith('gemini-'))
      ? base : undefined;
    const keys = new Set([...modelPricingLookupKeys(modelId), ...modelPricingLookupKeys(effortBase ?? '')]);
    try {
      for (const key of keys) {
        pricing = await this.openRouter.getPricing(key);
        if (pricing) {
          priceSource = 'openrouter';
          break;
        }
      }
    } catch { /* The bundled card is the offline fallback. */ }
    if (!pricing) {
      const contextTokens = contribution.inputUncachedTokens + contribution.cacheReadTokens + contribution.cacheWriteTokens;
      pricing = findModelPricing(modelId, contextTokens) ??
        (effortBase ? findModelPricing(effortBase, contextTokens) : null);
      if (pricing) priceSource = 'bundled';
    }
    const savings = pricing?.inputCostPerToken !== undefined && contribution.cacheReadTokens === 0 ? 0
      : pricing?.inputCostPerToken !== undefined && pricing.cacheReadCostPerToken !== undefined
        ? Math.max(0, contribution.cacheReadTokens * (pricing.inputCostPerToken - pricing.cacheReadCostPerToken)) : null;
    const cacheSavingsUsd = savings !== null && Number.isFinite(savings) ? savings : null;
    if (contribution.reportedCostUsd !== undefined && Number.isFinite(contribution.reportedCostUsd) && contribution.reportedCostUsd >= 0) {
      return { costUsd: contribution.reportedCostUsd, cacheSavingsUsd, costSource: 'provider-reported', priceSource };
    }
    // D11 values the published K2.7 Code buckets even if the catalog omits cache writes.
    const kimiSubscriptionEstimate = isKimiCodeSubscriptionAlias(modelId);
    const tokens = {
      input: contribution.inputUncachedTokens, output: contribution.outputTokens,
      cacheHit: contribution.cacheReadTokens,
      cacheCreation: kimiSubscriptionEstimate && pricing?.cacheCreationCostPerToken === undefined
        ? 0 : contribution.cacheWriteTokens,
    };
    if (!pricing || !pricesCacheTokens(pricing, tokens) || hasUnknownCacheCreationTtl(normalizePricingModelId(effortBase ?? modelId), tokens, pricing)) {
      return { costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' };
    }
    const costUsd = calculateMessageCost(contribution.modelId, tokens, pricing);
    return { costUsd, cacheSavingsUsd: costUsd === null ? null : cacheSavingsUsd, costSource: costUsd === null ? 'unpriced' : 'model-priced', priceSource };
  }
}
