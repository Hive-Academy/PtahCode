/**
 * Issue #1782: a ledger row that kept the rate it was priced with is valued
 * from that rate, so a later catalog price change cannot rewrite history. A
 * row without a complete stored rate keeps the old catalog valuation.
 */
import 'reflect-metadata';
import { valueLedgerRows, type ValuationRows } from './usage-summary-status';

type ValuationRow = ValuationRows[number];

function row(overrides: Partial<ValuationRow> = {}): ValuationRow {
  return {
    rowId: 1,
    revision: 1,
    timestampMs: 1_000,
    providerId: 'anthropic',
    modelId: 'claude-sonnet-5-5',
    accountRef: 'ambient',
    nativeSessionId: 'session-1',
    inputTokens: 1_000,
    outputTokens: 100,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    needsPrice: 1,
    costBasis: null,
    inputRateMicroUsdPerMtok: null,
    outputRateMicroUsdPerMtok: null,
    cacheReadRateMicroUsdPerMtok: null,
    cacheCreationRateMicroUsdPerMtok: null,
    pricingSource: null,
    ...overrides,
  };
}

const storedRate = {
  inputRateMicroUsdPerMtok: 3_000_000,
  outputRateMicroUsdPerMtok: 15_000_000,
  cacheReadRateMicroUsdPerMtok: 300_000,
  cacheCreationRateMicroUsdPerMtok: 3_750_000,
  pricingSource: 'bundled',
};

function priceStub() {
  return {
    price: jest.fn(async () => ({
      costUsd: 0.5,
      cacheSavingsUsd: null,
      costSource: 'model-priced' as const,
      priceSource: 'openrouter' as const,
    })),
  };
}

async function value(overrides: Partial<ValuationRow> = {}) {
  const pricing = priceStub();
  const result = await valueLedgerRows(
    [row(overrides)],
    new Map(),
    pricing,
    new AbortController().signal,
    new AbortController(),
  );
  return { ...result, pricing };
}

describe('valueLedgerRows with stored model rates', () => {
  it('values a row from its stored rate instead of the current catalog', async () => {
    const { overrides, priceSource, pricing } = await value({ rowId: 7, ...storedRate });
    // 1000 input at $3/M + 100 output at $15/M, from the stored rate only.
    expect(overrides).toEqual([
      { rowId: 7, revision: 1, timestampMs: 1_000, modelId: undefined, costMicroUsd: 4_500, costBasis: 'estimated' },
    ]);
    expect(priceSource).toBe('bundled');
    expect(pricing.price).not.toHaveBeenCalled();
  });

  it('keeps the stored cost basis for a subscription-covered row', async () => {
    const { overrides } = await value({ ...storedRate, costBasis: 'covered-by-subscription' });
    expect(overrides[0]?.costBasis).toBe('covered-by-subscription');
  });

  it('keeps the old catalog valuation for a row without a stored rate', async () => {
    const { overrides, priceSource, pricing } = await value();
    expect(pricing.price).toHaveBeenCalledTimes(1);
    expect(overrides).toEqual([
      { rowId: 1, revision: 1, timestampMs: 1_000, modelId: undefined, costMicroUsd: 500_000, costBasis: undefined },
    ]);
    expect(priceSource).toBe('openrouter');
  });

  it('falls back to the catalog when the stored rate misses a used bucket', async () => {
    const { overrides, pricing } = await value({
      ...storedRate,
      cacheReadRateMicroUsdPerMtok: null,
      cacheReadTokens: 500,
    });
    expect(pricing.price).toHaveBeenCalledTimes(1);
    expect(overrides[0]?.costMicroUsd).toBe(500_000);
  });

  it('never values an old row that has neither a rate nor a usable model', async () => {
    const { overrides, pricing } = await value({ modelId: 'unknown', pricingSource: null });
    expect(pricing.price).not.toHaveBeenCalled();
    expect(overrides).toEqual([]);
  });
});
