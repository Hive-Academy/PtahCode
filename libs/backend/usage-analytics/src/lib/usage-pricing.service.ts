import { inject, injectable } from 'tsyringe';
import { AUTH_PROVIDERS_TOKENS, type OpenRouterPricingService } from '@ptah-extension/auth-providers';
import { isRuntimeModelPrice, subscriptionUsagePrice, subscriptionUsageProvider, calculateMessageCost, findModelPricing, hasUnknownCacheCreationTtl, isKimiCodeSubscriptionAlias, modelPricingLookupKeys, normalizePricingModelId, pricesCacheTokens, stripPricingEffortSuffix } from '@ptah-extension/shared';
import type { CostSource, ModelPricing, SessionCostBasis } from '@ptah-extension/shared';
import type { UsageContribution } from './usage-source.types';
import { ABORTED, untilAborted } from './usage-deadline';

const CATALOG_LOOKUP_BUDGET_MS = 500;

@injectable()
export class UsagePricingService {
  // The host singleton: startup warmup and live session pricing resolve this
  // token, so Analytics joins the same catalog and in-flight lookup.
  constructor(@inject(AUTH_PROVIDERS_TOKENS.SDK_OPENROUTER_PRICING) private readonly openRouter: Pick<OpenRouterPricingService, 'getPricing' | 'ensureHydrated'>) {}

  async price(contribution: UsageContribution, catalogBudget = new AbortController()): Promise<{ costUsd: number | null; cacheSavingsUsd: number | null; costSource: CostSource; costBasis?: SessionCostBasis; priceSource: 'openrouter' | 'bundled' | 'unavailable' }> {
    if (subscriptionUsageProvider(contribution.providerId)) {
      // Subscription rates come from the shared table, which the catalog warmup
      // fills; join that warmup within the same budget before reading the table.
      await this.withinCatalogBudget(() => this.openRouter.ensureHydrated(), catalogBudget);
      const tokens = {
        input: contribution.inputUncachedTokens, output: contribution.outputTokens,
        cacheHit: contribution.cacheReadTokens, cacheCreation: contribution.cacheWriteTokens,
      };
      const price = subscriptionUsagePrice(contribution.providerId, contribution.modelId, tokens);
      const reported = contribution.reportedCostUsd;
      const hasReportedCost = reported !== undefined && Number.isFinite(reported) && reported >= 0;
      const costUsd = hasReportedCost ? reported : price.totalCost;
      const rate = price.priceProvenance ? findModelPricing(price.priceProvenance.modelIdUsed,
        tokens.input + tokens.cacheHit + tokens.cacheCreation) : null;
      const cacheSavingsUsd = rate && tokens.cacheHit === 0 ? 0 : rate?.cacheReadCostPerToken === undefined ? null
        : Math.max(0, tokens.cacheHit * (rate.inputCostPerToken - rate.cacheReadCostPerToken));
      return {
        costUsd, cacheSavingsUsd, costSource: hasReportedCost ? 'provider-reported' : costUsd === null ? 'unpriced' : 'model-priced',
        costBasis: hasReportedCost ? 'reported' : price.costBasis, priceSource: price.priceProvenance ? (isRuntimeModelPrice(price.priceProvenance.modelIdUsed) ? 'openrouter' : 'bundled') : 'unavailable',
      };
    }
    let pricing = null;
    let priceSource: 'openrouter' | 'bundled' | 'unavailable' = 'unavailable';
    const modelId = contribution.modelProviderId || contribution.modelId.includes('/')
      ? contribution.modelId
      : `${contribution.providerId}/${contribution.modelId}`;
    const base = stripPricingEffortSuffix(modelId);
    const effortBase = base && (contribution.providerId === 'antigravity' || normalizePricingModelId(base).startsWith('gemini-'))
      ? base : undefined;
    const keys = new Set([...modelPricingLookupKeys(modelId), ...modelPricingLookupKeys(effortBase ?? '')]);
    const catalogPrice = await this.withinCatalogBudget((signal) => this.findCatalogPrice(keys, signal), catalogBudget);
    if (catalogPrice !== ABORTED && catalogPrice) {
      pricing = catalogPrice;
      priceSource = 'openrouter';
    }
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
      return { costUsd: contribution.reportedCostUsd, cacheSavingsUsd, costSource: 'provider-reported', costBasis: 'reported', priceSource };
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
      return { costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', costBasis: 'unknown', priceSource: 'unavailable' };
    }
    const costUsd = calculateMessageCost(contribution.modelId, tokens, pricing);
    const costBasis = costUsd === null ? 'unknown' : kimiSubscriptionEstimate ? 'covered-by-subscription' : 'estimated';
    return { costUsd, costBasis, cacheSavingsUsd: costUsd === null ? null : cacheSavingsUsd, costSource: costUsd === null ? 'unpriced' : 'model-priced', priceSource };
  }

  /**
   * One stalled lookup switches this summary to bundled pricing. Cached
   * catalog lookups can still succeed throughout a long, healthy valuation.
   */
  private async withinCatalogBudget<T>(
    lookup: (signal: AbortSignal) => Promise<T>, catalogBudget: AbortController,
  ): Promise<T | typeof ABORTED> {
    if (catalogBudget.signal.aborted) return ABORTED;
    const timer = setTimeout(() => catalogBudget.abort(), CATALOG_LOOKUP_BUDGET_MS);
    try {
      return await untilAborted(lookup(catalogBudget.signal), catalogBudget.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  private async findCatalogPrice(keys: ReadonlySet<string>, signal: AbortSignal): Promise<ModelPricing | null> {
    try {
      for (const key of keys) {
        if (signal.aborted) break;
        const pricing = await this.openRouter.getPricing(key);
        if (pricing) return pricing;
      }
    } catch {
      // degradation-audit: reported - pricing exposes the bundled or unavailable source after a catalog failure.
      return null;
    }
    return null;
  }
}
