import 'reflect-metadata';
import type { UsageImportStatus } from '@ptah-extension/persistence-sqlite';
import { UNATTRIBUTED_MODEL_ID } from '@ptah-extension/shared';
import { codexModelKey } from './sources/codex.source';
import {
  ROOT_LISTED_PROVIDER_SOURCE_IDS,
  type RootListedSourceId,
} from './collectors/import-collector-ids';
import {
  mergeCoverage,
  planProviderReads,
  rootListedCoverageBySourceId,
} from './usage-source-gating';
import {
  PARTIAL_COVERAGE_REASON,
  rootListedProviderStatus,
  valueLedgerRows,
  type ValuationRows,
} from './usage-summary-status';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-07T12:00:00Z');

const row = (
  sourceId: string,
  fields: Partial<UsageImportStatus> = {},
): UsageImportStatus => ({
  sourceId,
  state: 'caught-up',
  windowStartMs: NOW - 90 * DAY,
  firstPassStartedAtMs: NOW - 10 * DAY,
  caughtUpAtMs: NOW - 9 * DAY,
  lastPassAtMs: NOW - 60_000,
  lastError: null,
  cycleIncomplete: false,
  malformedRecords: 0,
  skippedRecords: 0,
  updatedAtMs: NOW,
  ...fields,
});

const sourceIds = Object.values(
  ROOT_LISTED_PROVIDER_SOURCE_IDS,
) as RootListedSourceId[];

describe.each(sourceIds)('rootListedProviderStatus for %s', (sourceId) => {
  it('renders a covered caught-up cycle complete', () => {
    expect(
      rootListedProviderStatus(sourceId, row(sourceId), true, 'complete'),
    ).toMatchObject({ sourceId, status: 'complete' });
  });

  it('does not render partial coverage complete, even with a previous caught-up timestamp and no malformed rows', () => {
    const status = rootListedProviderStatus(
      sourceId,
      row(sourceId, { state: 'importing' }),
      true,
      'partial',
    );
    expect(status).toMatchObject({
      sourceId,
      status: 'partial',
      reason: PARTIAL_COVERAGE_REASON,
      reasonCode: 'importing',
      severity: 'actionable',
    });
    expect(status).not.toHaveProperty('malformedRecords');
  });

  it('renders the same row complete once a fully covered cycle finished', () => {
    expect(
      rootListedProviderStatus(
        sourceId,
        row(sourceId, { state: 'importing' }),
        true,
        'complete',
      ),
    ).toMatchObject({ status: 'complete' });
  });

  it('keeps partial coverage over a caught-up row and reports its malformed records', () => {
    expect(
      rootListedProviderStatus(
        sourceId,
        row(sourceId, { malformedRecords: 2 }),
        true,
        'partial',
      ),
    ).toMatchObject({
      status: 'partial',
      reason: PARTIAL_COVERAGE_REASON,
      malformedRecords: 2,
    });
  });

  it('never reports a partial cycle as missing', () => {
    expect(
      rootListedProviderStatus(
        sourceId,
        row(sourceId, { state: 'missing' }),
        false,
        'partial',
      ),
    ).toMatchObject({ status: 'partial', reasonCode: 'importing' });
  });

  it('keeps the stored error reason over partial coverage', () => {
    expect(
      rootListedProviderStatus(
        sourceId,
        row(sourceId, { state: 'error', lastError: 'locked' }),
        true,
        'partial',
      ),
    ).toMatchObject({
      status: 'partial',
      reason: 'locked',
      reasonCode: 'source-unreadable',
    });
  });

  it('reports a first cycle as importing whatever the coverage', () => {
    for (const coverage of ['complete', 'partial'] as const) {
      expect(
        rootListedProviderStatus(sourceId, undefined, false, coverage),
      ).toMatchObject({ status: 'partial', reasonCode: 'importing' });
    }
  });
});

describe('root-listed coverage', () => {
  it('maps coverage by provider name to the summary source ids, independently', () => {
    expect([...rootListedCoverageBySourceId({ codex: 'partial' })]).toEqual([
      ['claude-ledger', 'complete'],
      ['codex', 'partial'],
    ]);
    expect([...rootListedCoverageBySourceId({ claude: 'partial' })]).toEqual([
      ['claude-ledger', 'partial'],
      ['codex', 'complete'],
    ]);
    expect([...rootListedCoverageBySourceId(undefined)]).toEqual([
      ['claude-ledger', 'complete'],
      ['codex', 'complete'],
    ]);
  });

  it('merges coverage so one partial listing makes the cycle partial', () => {
    expect(mergeCoverage('complete', 'complete')).toBe('complete');
    expect(mergeCoverage(undefined, undefined)).toBe('complete');
    expect(mergeCoverage('complete', 'partial')).toBe('partial');
    expect(mergeCoverage('partial', undefined)).toBe('partial');
  });

  it('does not change replay filtering: Claude and Codex are never gated', () => {
    const plans = planProviderReads([], 'running', NOW - 7 * DAY, NOW, NOW);
    expect([...plans.excludeReplayProviders].sort()).toEqual([
      'grok',
      'kimi-cli',
      'opencode',
    ]);
    expect(Object.keys(plans.providers).sort()).toEqual([
      'antigravity',
      'grok',
      'kimi-cli',
      'opencode',
    ]);
  });
});

describe('valueLedgerRows with stored model rates', () => {
  type ValuationRow = ValuationRows[number];

  function valuationRow(overrides: Partial<ValuationRow> = {}): ValuationRow {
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

  async function value(
    overrides: Partial<ValuationRow> = {},
    models: ReadonlyMap<string, string | null> = new Map(),
  ) {
    const pricing = priceStub();
    const result = await valueLedgerRows(
      [valuationRow(overrides)],
      models,
      pricing,
      new AbortController().signal,
      new AbortController(),
    );
    return { ...result, pricing };
  }

  it('values a row from its stored rate instead of the current catalog', async () => {
    const { overrides, priceSource, pricing } = await value({
      rowId: 7,
      ...storedRate,
    });
    // 1000 input at $3/M + 100 output at $15/M, from the stored rate only.
    expect(overrides).toEqual([
      {
        rowId: 7,
        revision: 1,
        timestampMs: 1_000,
        modelId: undefined,
        costMicroUsd: 4_500,
        costBasis: 'estimated',
      },
    ]);
    expect(priceSource).toBe('bundled');
    expect(pricing.price).not.toHaveBeenCalled();
  });

  it('keeps the stored cost basis for a subscription-covered row', async () => {
    const { overrides } = await value({
      ...storedRate,
      costBasis: 'covered-by-subscription',
    });
    expect(overrides[0]?.costBasis).toBe('covered-by-subscription');
  });

  it('keeps the old catalog valuation for a row without a stored rate', async () => {
    const { overrides, priceSource, pricing } = await value();
    expect(pricing.price).toHaveBeenCalledTimes(1);
    expect(overrides).toEqual([
      {
        rowId: 1,
        revision: 1,
        timestampMs: 1_000,
        modelId: undefined,
        costMicroUsd: 500_000,
        costBasis: undefined,
      },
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
    const { overrides, pricing } = await value({
      modelId: 'unknown',
      pricingSource: null,
    });
    expect(pricing.price).not.toHaveBeenCalled();
    expect(overrides).toEqual([]);
  });

  describe('for an unattributed Codex replay row', () => {
    const codexRow = {
      providerId: 'openai-codex',
      modelId: UNATTRIBUTED_MODEL_ID,
      nativeSessionId: 'thread-1',
      producer: 'transcript-replay',
    };
    const models = new Map([[codexModelKey('ambient', 'thread-1'), 'gpt-5']]);

    it('does not put the head-of-file model on a row whose model was withdrawn', async () => {
      const { overrides, pricing } = await value(
        { ...codexRow, cacheWriteTokens: 0 },
        models,
      );
      expect(pricing.price).not.toHaveBeenCalled();
      expect(overrides).toEqual([]);
    });

    it('still resolves the model of a legacy row without a cache-write count', async () => {
      const { overrides } = await value(
        { ...codexRow, cacheWriteTokens: null, needsPrice: 0 },
        models,
      );
      expect(overrides).toMatchObject([{ rowId: 1, modelId: 'gpt-5' }]);
    });

    it('still resolves the model of a row from another producer that reports no cache writes', async () => {
      const { overrides } = await value(
        { ...codexRow, producer: 'codex-checkpoint', cacheWriteTokens: 0 },
        models,
      );
      expect(overrides).toMatchObject([{ rowId: 1, modelId: 'gpt-5' }]);
    });

    it('leaves a withdrawn row with a positive cache-write count unresolved', async () => {
      const { overrides, pricing } = await value(
        { ...codexRow, cacheWriteTokens: 40 },
        models,
      );
      expect(pricing.price).not.toHaveBeenCalled();
      expect(overrides).toEqual([]);
    });

    it('resolves only the legacy rows of a thread that also has withdrawn rows', async () => {
      const { overrides } = await valueLedgerRows(
        [
          valuationRow({ ...codexRow, rowId: 1, cacheWriteTokens: null }),
          valuationRow({ ...codexRow, rowId: 2, cacheWriteTokens: 0 }),
          valuationRow({ ...codexRow, rowId: 3, cacheWriteTokens: 40 }),
        ],
        models,
        priceStub(),
        new AbortController().signal,
        new AbortController(),
      );
      expect(overrides).toMatchObject([{ rowId: 1, modelId: 'gpt-5' }]);
      expect(overrides).toHaveLength(1);
    });
  });
});
