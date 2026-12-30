/** Ptah-observed API spend, never provider balance or subscription allowance.
 * All instants are epoch milliseconds UTC. Costs use integer micro USD.
 */
export interface LaneSpendPeriod {
  readonly startAt: number;
  readonly endAt: number;
  readonly knownCostMicroUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
  readonly pricedEvents: number;
  readonly unpricedEvents: number;
}
/**
 * The rate that priced one model row, captured when the usage was recorded so
 * a later price change cannot rewrite history. Token rates are integer
 * micro-USD per million tokens; every rate is nullable because a supplier may
 * publish only some of them (an unknown rate is never zero).
 */
export interface AppliedModelRate {
  readonly inputMicroUsdPerMtok: number | null;
  readonly outputMicroUsdPerMtok: number | null;
  readonly cacheReadMicroUsdPerMtok: number | null;
  readonly cacheCreationMicroUsdPerMtok: number | null;
  /** Where the rate came from; 'unavailable' when no rate priced the row. */
  readonly source: 'openrouter' | 'bundled' | 'unavailable';
  /** Non-secret catalog version the rate came from, when the supplier gives one. */
  readonly version: string | null;
}

/** The latest applied rate of one model, as the Pricing row shows it. */
export interface LaneModelRate {
  readonly modelId: string;
  readonly rate: AppliedModelRate;
  /** When the latest row carrying this rate was recorded. */
  readonly observedAtMs: number;
}

export interface ApiLaneSpend {
  readonly kind: 'api-spend';
  readonly availability: 'available' | 'unavailable';
  readonly revision: number;
  readonly asOf: number;
  readonly periods: { readonly today: LaneSpendPeriod; readonly '7d': LaneSpendPeriod; readonly '30d': LaneSpendPeriod } | null;
  readonly cumulative: LaneSpendPeriod | null;
  readonly coverage: 'complete' | 'partial' | 'none';
  readonly budget: { readonly limitMicroUsd: number; readonly period: 'today' | '7d' | '30d'; readonly exceeded: boolean } | null;
  readonly creditEvidence: readonly { readonly occurredAtMs: number; readonly kind: 'credit-exhausted' | 'rate-limited' }[];
  /**
   * The latest applied rate per model, sorted by model id. Absent when the
   * ledger holds no rate (rows recorded before rates were stored).
   */
  readonly modelRates?: readonly LaneModelRate[];
}
export interface PlanLaneUsage {
  readonly kind: 'plan';
  readonly windows: readonly import('./plan-limit.types').PlanLimitWindow[];
}
export type LaneSpend = ApiLaneSpend | PlanLaneUsage;
