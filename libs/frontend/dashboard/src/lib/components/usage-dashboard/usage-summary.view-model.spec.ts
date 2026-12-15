/**
 * buildUsageViewModel — the pure fold the whole Usage tab renders from.
 * Every honesty rule of TASK_2026_707 is pinned here: unpriced cost never
 * becomes zero, shares are null (not 0) when their denominator is unknown,
 * out-of-window facts are excluded but counted, and cache savings stay
 * unknown ("—") when no fact reports them and a lower bound ("≥") when
 * only some do.
 */
import {
  UsageSummarySchema,
  type UsageFact,
  type UsageRepositoryTotals,
  type UsageSourceStatus,
  type UsageWorktreeTotals,
} from '@ptah-extension/shared';
import { buildUsageViewModel, reasonText, sourceSeverity } from './usage-summary.view-model';
import { buildCostSlices } from './usage-cost-donut.geometry';
import {
  daySpanLabel,
  enumerateDays,
  formatChartUsd,
  formatCompactTokens,
  formatCompactUsd,
  formatDayShort,
  formatPercent,
  formatUsd,
  providerDisplayName,
  usageModelDisplayName,
} from './usage-formatting';
import { usageFact, usageSummary } from '../../services/dashboard-rpc.testing';

/** Day 18: priced Anthropic Sonnet with every token class. */
const factSonnetDay18: UsageFact = usageFact({
  inputUncachedTokens: 1000,
  cacheReadTokens: 500,
  cacheWriteTokens: 200,
  outputTokens: 300,
  costUsd: 2,
});
/** Day 19: priced Anthropic Opus. */
const factOpusDay19: UsageFact = usageFact({
  day: '2026-10-19',
  modelId: 'claude-opus-4-6',
  inputUncachedTokens: 100,
  outputTokens: 100,
  costUsd: 3,
});
/** Day 19: unpriced OpenCode model. */
const factQwenDay19: UsageFact = usageFact({
  day: '2026-10-19',
  providerId: 'opencode',
  modelId: 'qwen3-coder',
  sourceId: 'opencode-ledger',
  inputUncachedTokens: 700,
  outputTokens: 300,
  costUsd: null,
  costSource: 'unpriced',
});
/** Day 21: outside the [18, 21) window of the default summary. */
const factOutOfWindow: UsageFact = usageFact({
  day: '2026-10-21',
  inputUncachedTokens: 5000,
  outputTokens: 0,
  costUsd: 4,
});

describe('usage-summary view model helpers', () => {
  it('keeps small chart cost ticks distinct instead of collapsing to $0', () => {
    const ticks = [0, 0.002, 0.004, 0.006, 0.008].map(formatChartUsd);
    expect(ticks).toEqual(['$0', '$0.002', '$0.004', '$0.006', '$0.008']);
    expect(new Set(ticks).size).toBe(ticks.length);
    expect(formatChartUsd(0.0034)).toBe('$0.0034');
    expect(formatChartUsd(2.4)).toBe(formatCompactUsd(2.4));
  });

  it('calculates the displayed before-savings multiple for $11.05 saved on $3.82 cost', () => {
    const vm = buildUsageViewModel(
      usageSummary([
        { ...factSonnetDay18, costUsd: 3.82, cacheSavingsUsd: 11.05 },
      ]),
    )!;
    expect(vm.kpis.savingsMultiple).toBeCloseTo((3.82 + 11.05) / 3.82);
    expect(vm.kpis.savingsMultiple?.toFixed(1)).toBe('3.9');
  });

  it('excludes unpriced cost from donut arcs and groups slices after the top five', () => {
    const items = [1, 2, 3, 4, 5, 6].map((cost, i) => ({
      id: String(i),
      label: `Model ${i}`,
      costUsd: cost,
      color: '#123456',
      unpriced: false,
    }));
    const slices = buildCostSlices([
      ...items,
      {
        id: 'unknown',
        label: 'Unknown',
        costUsd: null,
        color: '#654321',
        unpriced: true,
      },
    ]);
    expect(slices).toHaveLength(7);
    expect(slices.find((slice) => slice.id === 'other')?.costUsd).toBe(1);
    expect(slices.find((slice) => slice.id === 'unknown')?.percent).toBeNull();
    expect(
      slices
        .filter((slice) => slice.percent !== null)
        .reduce((sum, slice) => sum + slice.percent!, 0),
    ).toBeCloseTo(1);
  });
  it('enumerates every UTC day of a half-open window, oldest first', () => {
    expect(enumerateDays('2026-10-18', '2026-10-21')).toEqual([
      '2026-10-18',
      '2026-10-19',
      '2026-10-20',
    ]);
  });

  it('returns an empty window for an empty, reversed or invalid range', () => {
    expect(enumerateDays('2026-10-18', '2026-10-18')).toEqual([]);
    expect(enumerateDays('2026-10-20', '2026-10-18')).toEqual([]);
    expect(enumerateDays('not-a-day', '2026-10-20')).toEqual([]);
  });

  it('labels a same-year span without repeating the year', () => {
    expect(daySpanLabel(['2026-10-18', '2026-10-20'])).toBe(
      'Oct 18 – Oct 20, 2026',
    );
  });

  it('labels a cross-year span with both years', () => {
    expect(daySpanLabel(['2025-12-31', '2026-01-05'])).toBe(
      'Dec 31, 2025 – Jan 5, 2026',
    );
  });

  it('formats money, tokens, percentages and day labels compactly', () => {
    expect(formatUsd(1234.56)).toBe('$1,234.56');
    expect(formatCompactUsd(1234)).toBe('$1.2K');
    expect(formatCompactTokens(46_200_000)).toBe('46.2M');
    expect(formatCompactTokens(3200)).toBe('3.2K');
    expect(formatPercent(0.343)).toBe('34.3%');
    expect(formatDayShort('2026-10-18')).toBe('Oct 18');
  });

  it('maps known provider ids and title-cases unknown ones', () => {
    expect(providerDisplayName('anthropic')).toBe('Claude (API)');
    expect(providerDisplayName('z-ai')).toBe('Z.ai');
    expect(providerDisplayName('some-new-agent')).toBe('Some New Agent');
  });

  it('reads provider aliases as their canonical provider name', () => {
    expect(providerDisplayName('claude-cli')).toBe('Claude (subscription)');
    expect(providerDisplayName('claude-code')).toBe('Anthropic');
    expect(providerDisplayName('openai-codex')).toBe('Codex (subscription)');
    expect(providerDisplayName('codex')).toBe('Codex (subscription)');
    expect(providerDisplayName('codex-cli')).toBe('Codex (subscription)');
    expect(providerDisplayName('kimi-cli')).toBe('Kimi');
    expect(providerDisplayName('kimi')).toBe('Kimi');
    expect(providerDisplayName('antigravity')).toBe('Antigravity');
    expect(providerDisplayName('antigravity-cli')).toBe('Antigravity (subscription)');
    expect(providerDisplayName('gemini-api')).toBe('Antigravity (API)');
    expect(providerDisplayName('codex-api')).toBe('Codex (API)');
    expect(providerDisplayName('unknown')).toBe('Unattributed');
  });

  it('labels the ledger sentinel model ids instead of showing them raw', () => {
    expect(usageModelDisplayName('__unattributed__')).toBe('Unattributed model');
    expect(usageModelDisplayName('__session_residual__')).toBe('Session overhead');
    expect(
      usageModelDisplayName('claude-opus-4-6', [{ id: 'claude-opus-4-6', name: 'Claude Opus 4.6' }]),
    ).toBe('Claude Opus 4.6');
  });

  it('formats a Claude Fable ledger id and preserves a catalog display name', () => {
    const id = 'claude-fable-5-2';
    expect(usageModelDisplayName(id)).toBe('Fable 5.2');
    expect(usageModelDisplayName(`anthropic/${id}`)).toBe('Fable 5.2');
    expect(usageModelDisplayName(id, [{ id, name: 'Claude Fable 5.2' }])).toBe('Claude Fable 5.2');
  });
});

describe('buildUsageViewModel', () => {
  const availableModels = [{ id: 'claude-opus-4-6', name: 'Claude Opus 4.6' }];

  it('returns null when nothing has loaded', () => {
    expect(buildUsageViewModel(null)).toBeNull();
  });

  it('folds tokens, cost, shares, kpis and quality over the window', () => {
    const vm = buildUsageViewModel(
      usageSummary([
        factSonnetDay18,
        factOpusDay19,
        factQwenDay19,
        factOutOfWindow,
      ]),
      availableModels,
    )!;

    expect(vm.days).toEqual(['2026-10-18', '2026-10-19', '2026-10-20']);
    expect(vm.dateSpanLabel).toBe('Oct 18 – Oct 20, 2026');
    // Three days is not a selectable 7/30/90 range.
    expect(vm.range).toBeNull();
    expect(vm.hasUsage).toBe(true);
    expect(vm.outOfWindowFactCount).toBe(1);
    expect(vm.sources).toEqual([]);
    expect(vm.isPartial).toBe(false);

    // Total = priced facts only: 2 + 3. The unpriced fact never adds zero.
    expect(vm.totalCostUsd).toBe(5);
    // The unpriced fact makes the total a lower bound, never a full total.
    expect(vm.totalCostUnpricedFactCount).toBe(1);
    expect(vm.totalCostUnpricedTokens).toBe(1000);
    expect(vm.dayCostUnknown).toEqual([false, true, false]);

    // Providers: priced first by cost, then tokens; the unpriced one last.
    expect(vm.providers.map((p) => p.providerId)).toEqual([
      'anthropic',
      'opencode',
    ]);
    const anthropic = vm.providers[0]!;
    expect(anthropic.costUsd).toBe(5);
    expect(anthropic.shareOfCost).toBe(1);
    expect(anthropic.tokens).toBe(2200);
    expect(anthropic.hasUnpricedFacts).toBe(false);
    expect(anthropic.unpricedFactCount).toBe(0);
    expect(anthropic.unpricedTokens).toBe(0);
    const opencode = vm.providers[1]!;
    expect(opencode.costUsd).toBeNull();
    expect(opencode.shareOfCost).toBeNull();
    expect(opencode.tokens).toBe(1000);
    expect(opencode.hasUnpricedFacts).toBe(true);
    expect(opencode.unpricedFactCount).toBe(1);
    expect(opencode.unpricedTokens).toBe(1000);

    // Model rows are provider-qualified and sorted cost desc, then tokens.
    expect(vm.modelRows.map((r) => r.modelId)).toEqual([
      'claude-opus-4-6',
      'claude-sonnet-4-5',
      'qwen3-coder',
    ]);
    expect(vm.modelRows[0]!.modelDisplayName).toBe('Claude Opus 4.6');
    expect(vm.modelRows[0]!.costUsd).toBe(3);
    expect(vm.modelRows[0]!.shareOfCost).toBeCloseTo(0.6);
    expect(vm.modelRows[2]!.costUsd).toBeNull();
    expect(vm.modelRows[2]!.shareOfCost).toBeNull();
    expect(vm.modelRows[2]!.unpriced).toBe(true);

    // KPIs fold the four token classes over every in-window fact.
    expect(vm.kpis.processedTokens).toBe(3200);
    expect(vm.kpis.activeDayCount).toBe(2);
    expect(vm.kpis.processedPerActiveDay).toBe(1600);
    expect(vm.kpis.cachedInputTokens).toBe(500);
    expect(vm.kpis.cachedShareOfInput).toBeCloseTo(500 / 2300);
    expect(vm.kpis.uncachedInputTokens).toBe(1800);
    expect(vm.kpis.cacheWriteTokens).toBe(200);
    expect(vm.kpis.outputTokens).toBe(700);
    // These facts report no savings: the totals stay unknown, never zero.
    expect(vm.kpis.cacheSavingsUsd).toBeNull();
    expect(vm.kpis.cacheSavingsUnknownFactCount).toBe(3);
    expect(vm.kpis.savingsMultiple).toBeNull();

    // Quality: token shares by cost source.
    expect(vm.quality.providerReportedTokenShare).toBeCloseTo(2200 / 3200);
    expect(vm.quality.modelPricedTokenShare).toBe(0);
    expect(vm.quality.unpricedTokenShare).toBeCloseTo(1000 / 3200);
    expect(vm.quality.cacheSavingsUsd).toBeNull();
    expect(vm.quality.cacheSavingsUnknownFactCount).toBe(3);

    // Chart series: one value per day, oldest first; unpriced adds 0 cost.
    const anthropicSeries = vm.providerSeries[0]!;
    expect(anthropicSeries.costValues).toEqual([2, 3, 0]);
    expect(anthropicSeries.costUnknownByDay).toEqual([false, false, false]);
    expect(anthropicSeries.tokenValues).toEqual([2000, 200, 0]);
    const opencodeSeries = vm.providerSeries[1]!;
    expect(opencodeSeries.costValues).toEqual([0, 0, 0]);
    expect(opencodeSeries.costUnknownByDay).toEqual([false, true, false]);
    expect(opencodeSeries.tokenValues).toEqual([0, 1000, 0]);

    // Day rows: top model by cost; a day without facts stays empty.
    expect(vm.dayRows).toHaveLength(3);
    expect(vm.dayRows[0]!.costUsd).toBe(2);
    expect(vm.dayRows[0]!.shareOfCost).toBeCloseTo(0.4);
    expect(vm.dayRows[0]!.tokens).toBe(2000);
    expect(vm.dayRows[0]!.unpricedFactCount).toBe(0);
    expect(vm.dayRows[0]!.topModelId).toBe('claude-sonnet-4-5');
    expect(vm.dayRows[1]!.costUsd).toBe(3);
    expect(vm.dayRows[1]!.tokens).toBe(1200);
    expect(vm.dayRows[1]!.unpricedFactCount).toBe(1);
    expect(vm.dayRows[1]!.topModelId).toBe('claude-opus-4-6');
    expect(vm.dayRows[2]!.costUsd).toBeNull();
    expect(vm.dayRows[2]!.shareOfCost).toBeNull();
    expect(vm.dayRows[2]!.tokens).toBe(0);
    expect(vm.dayRows[2]!.topModelId).toBeNull();
  });

  it('picks the day top model by tokens when no model of the day is priced', () => {
    const vm = buildUsageViewModel(usageSummary([factQwenDay19]))!;
    expect(vm.dayRows[1]!.costUsd).toBeNull();
    expect(vm.dayRows[1]!.topModelId).toBe('qwen3-coder');
  });

  it('marks the summary partial from any non-complete source', () => {
    const vm = buildUsageViewModel(
      usageSummary([factSonnetDay18], {
        sources: [
          {
            sourceId: 'claude-ledger',
            status: 'partial',
            reason: 'one malformed line',
          },
          { sourceId: 'antigravity', status: 'complete' },
        ],
      }),
    )!;
    expect(vm.isPartial).toBe(true);
    expect(vm.sources).toHaveLength(2);
    expect(vm.emptyPartialMessage).toBe(
      'Some usage sources are unavailable for this range, so totals may be incomplete.',
    );
  });

  it('explains ledger gaps and unavailable sources separately', () => {
    const sources = [
      {
        sourceId: 'claude-ledger',
        status: 'partial' as const,
        coverageStart: '2026-10-19',
        reason: 'Historical sessions were not backfilled',
      },
      { sourceId: 'codex', status: 'unavailable' as const },
    ];
    expect(
      buildUsageViewModel(usageSummary([], { sources: [sources[0]!] }))
        ?.emptyPartialMessage,
    ).toBe('Usage before 2026-10-19 was not captured.');
    expect(
      buildUsageViewModel(usageSummary([], { sources }))?.emptyPartialMessage,
    ).toBe(
      'Usage before 2026-10-19 was not captured. Some usage sources are unavailable for this range, so totals may be incomplete.',
    );
  });

  it('keeps the SQL known-cost lower bound when a grouped fact also has unpriced turns', () => {
    const vm = buildUsageViewModel(
      usageSummary(
        [
          usageFact({
            costUsd: null,
            knownCostUsd: 2.5,
            costSource: 'unpriced',
            inputUncachedTokens: 100,
          }),
        ],
        {
          sources: [
            {
              sourceId: 'claude-ledger',
              status: 'partial',
              coverageStart: '2026-10-18',
              reason: 'Historical sessions were not backfilled',
            },
          ],
        },
      ),
    )!;

    expect(vm.totalCostUsd).toBe(2.5);
    expect(vm.totalCostUnpricedFactCount).toBe(1);
    expect(vm.providers[0]!.costUsd).toBe(2.5);
    expect(vm.providers[0]!.hasUnpricedFacts).toBe(true);
    expect(vm.providerSeries[0]!.costUnknownByDay).toEqual([
      true,
      false,
      false,
    ]);
    expect(vm.dayRows[0]!.costUsd).toBe(2.5);
    expect(vm.dayRows[0]!.unpricedFactCount).toBe(1);
    expect(vm.kpis.savingsMultiple).toBeNull();
    // The backfill caveat alone, with the range inside coverage, is info only (AC 3.6).
    expect(vm.isPartial).toBe(false);
    expect(vm.infoSources).toHaveLength(1);
  });

  it('keeps a known zero total distinct from an unknown total', () => {
    const vm = buildUsageViewModel(
      usageSummary([
        usageFact({
          inputUncachedTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          costUsd: 0,
        }),
      ]),
    )!;
    expect(vm.hasUsage).toBe(false);
    expect(vm.totalCostUsd).toBe(0);
  });

  it('reports an unknown total when no fact in range has a price', () => {
    const vm = buildUsageViewModel(usageSummary([factQwenDay19]))!;
    expect(vm.totalCostUsd).toBeNull();
    expect(vm.providers[0]!.costUsd).toBeNull();
    expect(vm.providers[0]!.shareOfCost).toBeNull();
    expect(vm.quality.unpricedTokenShare).toBe(1);
  });

  it('renders an empty window without inventing usage', () => {
    const vm = buildUsageViewModel(usageSummary([], { range: 7 }))!;
    expect(vm.range).toBe(7);
    expect(vm.days).toHaveLength(7);
    expect(vm.dateSpanLabel).toBe('Oct 14 – Oct 20, 2026');
    expect(vm.hasUsage).toBe(false);
    expect(vm.totalCostUsd).toBeNull();
    expect(vm.providers).toEqual([]);
    expect(vm.modelRows).toEqual([]);
    expect(vm.kpis.processedTokens).toBe(0);
    expect(vm.kpis.processedPerActiveDay).toBeNull();
    expect(vm.kpis.cachedShareOfInput).toBeNull();
    expect(vm.quality.providerReportedTokenShare).toBeNull();
    expect(vm.quality.unpricedTokenShare).toBeNull();
    // Empty days still get rows, all unknown/empty.
    expect(vm.dayRows).toHaveLength(7);
    expect(
      vm.dayRows.every((row) => row.costUsd === null && row.tokens === 0),
    ).toBe(true);
  });
});

describe('buildUsageViewModel cache savings', () => {
  it('aggregates savings per provider, model, day and in total when every fact reports', () => {
    const vm = buildUsageViewModel(
      usageSummary([
        { ...factSonnetDay18, cacheSavingsUsd: 1.5 },
        { ...factOpusDay19, cacheSavingsUsd: 0.5 },
        { ...factQwenDay19, cacheSavingsUsd: 0.4 },
      ]),
    )!;

    expect(vm.kpis.cacheSavingsUsd).toBeCloseTo(2.4);
    expect(vm.kpis.cacheSavingsUnknownFactCount).toBe(0);
    // Savings is fully known, but the Qwen fact has no price: the raw cost
    // denominator is only partly known, so no multiple is shown at all.
    expect(vm.kpis.savingsMultiple).toBeNull();
    expect(vm.quality.cacheSavingsUsd).toBeCloseTo(2.4);
    expect(vm.quality.cacheSavingsUnknownFactCount).toBe(0);

    expect(vm.providers[0]!.cacheSavingsUsd).toBeCloseTo(2);
    expect(vm.providers[0]!.savingsUnknownFactCount).toBe(0);
    // An unpriced fact can still report savings: the contract refine ties
    // only costUsd to costSource.
    expect(vm.providers[1]!.cacheSavingsUsd).toBeCloseTo(0.4);
    expect(vm.providers[1]!.savingsUnknownFactCount).toBe(0);
    expect(vm.modelRows[0]!.cacheSavingsUsd).toBeCloseTo(0.5);
    expect(vm.dayRows[0]!.cacheSavingsUsd).toBeCloseTo(1.5);
    expect(vm.dayRows[1]!.cacheSavingsUsd).toBeCloseTo(0.9);
    // The empty third day reports nothing.
    expect(vm.dayRows[2]!.cacheSavingsUsd).toBeNull();
  });

  it('computes the savings multiple only when cost and savings are both fully known', () => {
    const vm = buildUsageViewModel(
      usageSummary([
        { ...factSonnetDay18, cacheSavingsUsd: 1.5 },
        { ...factOpusDay19, cacheSavingsUsd: 0.5 },
        {
          ...factQwenDay19,
          costUsd: 1,
          costSource: 'model-priced',
          cacheSavingsUsd: 0.4,
        },
      ]),
    )!;

    expect(vm.totalCostUsd).toBe(6);
    expect(vm.totalCostUnpricedFactCount).toBe(0);
    expect(vm.kpis.cacheSavingsUsd).toBeCloseTo(2.4);
    expect(vm.kpis.cacheSavingsUnknownFactCount).toBe(0);
    // (6 + 2.4) / 6.
    expect(vm.kpis.savingsMultiple).toBeCloseTo(1.4);
  });

  it('marks a partially known sum as a lower bound and hides the multiple', () => {
    const vm = buildUsageViewModel(
      usageSummary([
        { ...factSonnetDay18, cacheSavingsUsd: 1.5 },
        factOpusDay19,
        factQwenDay19,
      ]),
    )!;

    expect(vm.kpis.cacheSavingsUsd).toBeCloseTo(1.5);
    expect(vm.kpis.cacheSavingsUnknownFactCount).toBe(2);
    expect(vm.kpis.savingsMultiple).toBeNull();

    const anthropic = vm.providers[0]!;
    expect(anthropic.cacheSavingsUsd).toBeCloseTo(1.5);
    expect(anthropic.savingsUnknownFactCount).toBe(1);
    const opencode = vm.providers[1]!;
    expect(opencode.cacheSavingsUsd).toBeNull();
    expect(opencode.savingsUnknownFactCount).toBe(1);

    expect(vm.modelRows[0]!.cacheSavingsUsd).toBeNull();
    expect(vm.modelRows[0]!.savingsUnknownFactCount).toBe(1);

    expect(vm.dayRows[0]!.cacheSavingsUsd).toBeCloseTo(1.5);
    expect(vm.dayRows[0]!.savingsUnknownFactCount).toBe(0);
    // Day 19 has two facts and neither reports savings.
    expect(vm.dayRows[1]!.cacheSavingsUsd).toBeNull();
    expect(vm.dayRows[1]!.savingsUnknownFactCount).toBe(2);
  });

  it('keeps every savings total null when no fact reports savings', () => {
    const vm = buildUsageViewModel(
      usageSummary([factSonnetDay18, factOpusDay19, factQwenDay19]),
    )!;

    expect(vm.kpis.cacheSavingsUsd).toBeNull();
    expect(vm.kpis.cacheSavingsUnknownFactCount).toBe(3);
    expect(vm.kpis.savingsMultiple).toBeNull();
    expect(vm.providers[0]!.cacheSavingsUsd).toBeNull();
    expect(vm.modelRows[0]!.cacheSavingsUsd).toBeNull();
    expect(vm.dayRows[0]!.cacheSavingsUsd).toBeNull();
  });

  it('aggregates savings on a zero-cost fact but computes no multiple', () => {
    const vm = buildUsageViewModel(
      usageSummary([
        usageFact({
          inputUncachedTokens: 10,
          outputTokens: 0,
          costUsd: 0,
          cacheSavingsUsd: 1,
        }),
      ]),
    )!;

    expect(vm.totalCostUsd).toBe(0);
    expect(vm.kpis.cacheSavingsUsd).toBe(1);
    expect(vm.kpis.cacheSavingsUnknownFactCount).toBe(0);
    // The multiple needs a known, positive raw cost.
    expect(vm.kpis.savingsMultiple).toBeNull();
  });
});

describe('repository usage view model', () => {
  it('keeps unknown coverage and labels repository cost as a known subtotal', () => {
    const summary = UsageSummarySchema.parse({
      version: 1,
      generatedAt: '2026-10-20T12:00:00.000Z',
      timeZone: 'UTC',
      fromDay: '2026-10-20',
      untilDayExclusive: '2026-10-21',
      facts: [],
      sources: [],
      pricing: { source: 'unavailable', asOf: null },
      repositories: [
        {
          repositoryId: 'repo-1',
          worktreePaths: ['/work/tree'],
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: null,
          cacheWriteTokens: 0,
          knownCostMicroUsd: 250000,
          hasUnknownTokens: true,
        },
      ],
    });
    expect(buildUsageViewModel(summary)?.repositories).toEqual([
      expect.objectContaining({
        repositoryId: 'repo-1',
        displayName: 'repo-1',
        worktreePaths: ['/work/tree'],
        recordedTokens: 15,
        knownCostUsd: 0.25,
        knownCostLabel: '$0.25',
        hasUnknownTokens: true,
      }),
    ]);
  });

  it('keeps repository known cost and workspace known cost independent', () => {
    const summary = UsageSummarySchema.parse({
      version: 1,
      generatedAt: '2026-10-20T12:00:00.000Z',
      timeZone: 'UTC',
      fromDay: '2026-10-20',
      untilDayExclusive: '2026-10-21',
      facts: [usageFact({ day: '2026-10-20', costUsd: 4 })],
      sources: [],
      pricing: { source: 'unavailable', asOf: null },
      repositories: [
        {
          repositoryId: '/work/ptah-extension.git',
          worktreePaths: [],
          inputTokens: 1_200_000,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          knownCostMicroUsd: 5_000_000,
          valuationPartialReason: 'Other worktree valuation reached its time budget',
          hasUnknownTokens: false,
        },
        {
          repositoryId: 'repo-unpriced',
          worktreePaths: [],
          inputTokens: 1,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          knownCostMicroUsd: null,
          hasUnknownTokens: false,
        },
      ],
    });
    const view = buildUsageViewModel(summary);
    expect(view?.totalCostUsd).toBe(4);
    const [priced, unpriced] = view?.repositories ?? [];
    expect(priced).toEqual(expect.objectContaining({
      displayName: 'ptah-extension',
      knownCostUsd: 5,
      knownCostLabel: '$5.00',
      valuationPartialReason: 'Other worktree valuation reached its time budget',
    }));
    expect(unpriced).toEqual(expect.objectContaining({
      knownCostUsd: null,
      knownCostLabel: 'No priced cost recorded',
    }));
  });

  it('accepts an older summary without repository totals', () => {
    const summary = UsageSummarySchema.parse({
      version: 1,
      generatedAt: '2026-10-20T12:00:00.000Z',
      timeZone: 'UTC',
      fromDay: '2026-10-20',
      untilDayExclusive: '2026-10-21',
      facts: [],
      sources: [],
      pricing: { source: 'unavailable', asOf: null },
    });
    expect(buildUsageViewModel(summary)?.repositories).toEqual([]);
  });

  const repository = (over: Partial<UsageRepositoryTotals>): UsageRepositoryTotals => ({
    repositoryId: 'C:\\projects\\PtahCode\\.git',
    worktreePaths: [],
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    knownCostMicroUsd: null,
    hasUnknownTokens: false,
    ...over,
  });
  const worktree = (path: string, tokens: number, micro: number | null): UsageWorktreeTotals => ({
    path,
    inputTokens: tokens,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    knownCostMicroUsd: micro,
    hasUnknownTokens: micro === null,
  });

  it('names a git common dir by its folder and sorts merged worktree totals by cost', () => {
    const vm = buildUsageViewModel({
      ...usageSummary([]),
      repositories: [repository({
        worktreePaths: ['C:/a/main', 'C:\\A\\Main\\', 'C:\\a\\wt-zero', 'C:\\a\\wt-unpriced'],
        worktreeCount: 3,
        worktrees: [
          worktree('C:\\a\\wt-unpriced', 900, null),
          worktree('C:\\a\\wt-zero', 50, 0),
          worktree('C:/a/main', 10, 1_000_000),
          worktree('C:\\A\\Main\\', 5, 500_000),
        ],
      })],
    })!;
    const [row] = vm.repositories;
    expect(row!.displayName).toBe('PtahCode');
    expect(row!.worktreeCount).toBe(3);
    expect(row!.worktreeCapped).toBe(false);
    expect(row!.worktreeUnavailableReason).toBeUndefined();
    expect(row!.worktreeRows.map((w) => [w.label, w.tokens, w.knownCostUsd])).toEqual([
      // Merged rows show the smaller stored path, as the store's MIN() does.
      ['main', 15, 1.5],
      ['wt-zero', 50, 0],
      ['wt-unpriced', 900, null],
    ]);
    expect(row!.worktreeRows[0]!.path).toBe('C:/a/main');
    expect(row!.worktreeRows[0]!.key).toBe('c:/a/main');
  });

  it('falls back to de-duplicated paths without numbers and keeps POSIX case', () => {
    const vm = buildUsageViewModel({
      ...usageSummary([]),
      repositories: [repository({
        repositoryId: '/home/u/repo/.git',
        worktreePaths: ['/w/b', '/w/a/', '/w/a', '/w/A'],
        worktreeCount: 1200,
        worktreeTotalsUnavailableReason: 'stopped after the 2 s time budget',
      })],
    })!;
    const [row] = vm.repositories;
    expect(row!.displayName).toBe('repo');
    expect(row!.worktreeRows.map((w) => [w.path, w.tokens, w.knownCostUsd])).toEqual([
      ['/w/a', null, null],
      ['/w/A', null, null],
      ['/w/b', null, null],
    ]);
    expect(row!.worktreeCount).toBe(1200);
    expect(row!.worktreeCapped).toBe(true);
    expect(row!.worktreeUnavailableReason).toBe('stopped after the 2 s time budget');
  });

  it('never reports fewer worktrees than the rows it lists', () => {
    const vm = buildUsageViewModel({
      ...usageSummary([]),
      repositories: [repository({
        worktreePaths: ['C:/a/one', 'C:/a/two', 'C:/a/three'],
        worktreeCount: 2,
        worktrees: [worktree('C:/a/one', 1, 1), worktree('C:/a/two', 2, 2), worktree('C:/a/three', 3, 3)],
      })],
    })!;
    expect(vm.repositories[0]!.worktreeRows).toHaveLength(3);
    expect(vm.repositories[0]!.worktreeCount).toBe(3);
    expect(vm.repositories[0]!.worktreeCapped).toBe(false);
  });

  it('tells repositories and worktrees with the same folder name apart by parent folder', () => {
    const vm = buildUsageViewModel({
      ...usageSummary([]),
      repositories: [
        repository({
          repositoryId: 'C:\\projects\\PtahCode\\.git',
          worktrees: [
            worktree('C:\\projects\\PtahCode', 3, 3),
            worktree('C:\\work\\one\\fix', 2, 2),
            worktree('C:\\work\\two\\fix', 1, 1),
          ],
        }),
        repository({ repositoryId: 'D:\\clones\\PtahCode\\.git' }),
        repository({ repositoryId: '/srv/other.git' }),
      ],
    })!;
    expect(vm.repositories.map((r) => [r.displayName, r.displayDetail])).toEqual([
      ['PtahCode', 'projects'],
      ['PtahCode', 'clones'],
      ['other', null],
    ]);
    expect(vm.repositories[0]!.worktreeRows.map((w) => [w.label, w.detail])).toEqual([
      ['PtahCode', null],
      ['fix', 'one'],
      ['fix', 'two'],
    ]);
  });

  it('counts de-duplicated paths when an older summary has no worktree count', () => {
    const vm = buildUsageViewModel({
      ...usageSummary([]),
      repositories: [repository({ worktreePaths: ['C:/x/wt', 'c:\\X\\WT'] })],
    })!;
    expect(vm.repositories[0]!.worktreeCount).toBe(1);
    expect(vm.repositories[0]!.worktreeCapped).toBe(false);
    expect(vm.repositories[0]!.worktreeRows).toHaveLength(1);
  });
});

describe('usage source classification and coverage markers', () => {
  // Default summary window: 2026-10-18 .. 2026-10-20.
  const build = (sources: UsageSourceStatus[]) =>
    buildUsageViewModel(usageSummary([factSonnetDay18], { sources }))!;

  it('keeps a healthy Claude-only state free of notes and markers (AC 3.6)', () => {
    const vm = build([{
      sourceId: 'claude-ledger', status: 'complete', coverageStart: '2026-10-01',
      reason: 'subagent counts unavailable', reasonCode: 'permanent-caveat', severity: 'info',
    }]);
    expect(vm.isPartial).toBe(false);
    expect(vm.actionableSources).toEqual([]);
    expect(vm.infoSources.map((n) => n.text)).toEqual(['subagent counts unavailable']);
    expect(vm.notRecordedDays).toEqual(['none', 'none', 'none']);
    expect(vm.notRecordedProviders).toEqual([[], [], []]);
    expect(vm.emptyPartialMessage).toBe('');
  });

  it('uses the backend severity and reason code for readable text', () => {
    const vm = build([
      { sourceId: 'grok', status: 'partial', reasonCode: 'time-budget', severity: 'actionable' },
      { sourceId: 'kimi-cli', status: 'partial', reasonCode: 'malformed-records', malformedRecords: 3, severity: 'actionable' },
      { sourceId: 'opencode', status: 'unavailable', reasonCode: 'no-local-history', severity: 'info' },
    ]);
    expect(vm.isPartial).toBe(true);
    expect(vm.actionableSources).toEqual([
      { sourceId: 'grok', displayName: 'Grok', text: 'stopped after its 10 s time budget; totals may be low' },
      { sourceId: 'kimi-cli', displayName: 'Kimi', text: 'skipped 3 unreadable records; totals may be low' },
    ]);
    expect(vm.infoSources).toEqual([
      { sourceId: 'opencode', displayName: 'OpenCode', text: 'no local history found' },
    ]);
  });

  it('classifies an older summary with the legacy heuristic', () => {
    const sources: UsageSourceStatus[] = [
      { sourceId: 'claude-ledger', status: 'partial', reason: 'fact-limit' },
      { sourceId: 'ollama-cloud', status: 'unavailable', reason: 'No dated local model usage history is available' },
      { sourceId: 'codex', status: 'unavailable', reason: 'Codex session store missing' },
      { sourceId: 'grok', status: 'partial', reason: 'one malformed line' },
      { sourceId: 'antigravity', status: 'complete' },
    ];
    expect(sources.map(sourceSeverity)).toEqual(['actionable', 'info', 'info', 'actionable', null]);
    expect(reasonText(sources[0]!)).toBe('reached the usage row limit; totals may be low');
    expect(reasonText({ sourceId: 'x', status: 'partial', reason: 'time-budget' }))
      .toBe('stopped after its 10 s time budget; totals may be low');
    const vm = build(sources);
    expect(vm.actionableSources.map((n) => n.sourceId)).toEqual(['claude-ledger', 'grok']);
    expect(vm.infoSources.map((n) => n.sourceId)).toEqual(['ollama-cloud', 'codex']);
  });

  it('marks days before a source starts recording, as a quiet note rather than a warning', () => {
    const vm = build([
      { sourceId: 'claude-ledger', status: 'complete', coverageStart: '2026-10-19', severity: 'info', reasonCode: 'permanent-caveat', reason: 'subagent counts unavailable' },
      { sourceId: 'grok', status: 'complete', coverageStart: '2026-10-20' },
      { sourceId: 'ollama-cloud', status: 'unavailable', reasonCode: 'no-dated-source', severity: 'info' },
    ]);
    expect(vm.notRecordedDays).toEqual(['full', 'partial', 'none']);
    expect(vm.notRecordedProviders).toEqual([['Claude', 'Grok'], ['Grok'], []]);
    // A young but healthy source is never actionable and raises no badge.
    expect(vm.isPartial).toBe(false);
    expect(vm.actionableSources).toEqual([]);
    expect(vm.infoSources).toEqual([
      { sourceId: 'claude-ledger', displayName: 'Claude', text: 'subagent counts unavailable; recorded since Oct 19' },
      { sourceId: 'grok', displayName: 'Grok', text: 'recorded since Oct 20' },
      { sourceId: 'ollama-cloud', displayName: 'Ollama Cloud', text: 'no dated local usage history is available' },
    ]);
    expect(vm.emptyPartialMessage).toBe(
      'Usage before 2026-10-19 was not captured. Some usage sources are unavailable for this range, so totals may be incomplete.',
    );
  });

  it('shows no badge for a complete source whose recording started inside the range', () => {
    const vm = build([{ sourceId: 'claude-ledger', status: 'complete', coverageStart: '2026-10-19' }]);
    expect(vm.isPartial).toBe(false);
    expect(vm.actionableSources).toEqual([]);
    expect(vm.infoSources.map((n) => n.text)).toEqual(['recorded since Oct 19']);
    // The days themselves stay marked on the chart.
    expect(vm.notRecordedDays).toEqual(['full', 'none', 'none']);
  });

  it('does not count an info source that recorded nothing as recording every day', () => {
    const vm = build([
      { sourceId: 'claude-ledger', status: 'complete', coverageStart: '2026-10-20' },
      { sourceId: 'ollama-cloud', status: 'partial', reasonCode: 'no-dated-source', severity: 'info' },
    ]);
    // Without the fix, ollama-cloud would turn these full days into partial ones.
    expect(vm.notRecordedDays).toEqual(['full', 'full', 'none']);
    expect(vm.notRecordedProviders[0]).toEqual(['Claude']);
  });

  it('treats a source without a coverage start as covering every day', () => {
    const vm = build([
      { sourceId: 'claude-ledger', status: 'complete', coverageStart: '2026-10-20' },
      { sourceId: 'codex', status: 'complete' },
    ]);
    expect(vm.notRecordedDays).toEqual(['partial', 'partial', 'none']);
  });

  it('joins an actionable status and its coverage gap into one entry', () => {
    const vm = build([
      { sourceId: 'grok', status: 'partial', coverageStart: '2026-10-19', reasonCode: 'importing', severity: 'actionable' },
    ]);
    expect(vm.actionableSources).toEqual([{
      sourceId: 'grok',
      displayName: 'Grok',
      text: 'still importing history; earlier days may be incomplete; recorded since Oct 19',
    }]);
  });

  it('renders an older summary without coverage as before: no markers', () => {
    const vm = build([]);
    expect(vm.notRecordedDays).toEqual(['none', 'none', 'none']);
    expect(vm.actionableSources).toEqual([]);
    expect(vm.infoSources).toEqual([]);
    expect(vm.isPartial).toBe(false);
  });
});

describe('buildUsageViewModel provider aliases', () => {
  it('merges provider aliases into one canonical row and legend entry', () => {
    const vm = buildUsageViewModel(
      usageSummary([
        usageFact({ providerId: 'anthropic', costUsd: 1 }),
        usageFact({ providerId: 'claude-cli', costUsd: 2 }),
        usageFact({ providerId: 'openai-codex', modelId: 'gpt-5-codex', costUsd: 3 }),
        usageFact({ providerId: 'codex', modelId: 'gpt-5-codex', costUsd: 4 }),
      ]),
    )!;

    expect(vm.providers.map((p) => [p.providerId, p.displayName, p.costUsd])).toEqual([
      ['openai-codex', 'Codex (subscription)', 7],
      ['anthropic', 'Anthropic', 3],
    ]);
    expect(vm.providerSeries.map((s) => s.providerId)).toEqual(['openai-codex', 'anthropic']);
    // One model row per canonical provider and model, not per alias.
    expect(vm.modelRows.map((m) => [m.providerId, m.modelId])).toEqual(
      expect.arrayContaining([
        ['openai-codex', 'gpt-5-codex'],
        ['anthropic', 'claude-sonnet-4-5'],
      ]),
    );
    expect(vm.modelRows).toHaveLength(2);
  });

  it('labels unattributed provider rows and sentinel model rows', () => {
    const vm = buildUsageViewModel(
      usageSummary([
        usageFact({ providerId: 'unknown', modelId: '__unattributed__', costUsd: 1 }),
        usageFact({ providerId: 'unknown', modelId: '__session_residual__', costUsd: 2 }),
      ]),
    )!;

    expect(vm.providers.map((p) => p.displayName)).toEqual(['Unattributed']);
    expect(vm.modelRows.map((m) => m.modelDisplayName).sort()).toEqual([
      'Session overhead',
      'Unattributed model',
    ]);
    expect(vm.dayRows[0]!.topModelDisplayName).toBe('Session overhead');
  });

  it('attributes an unknown-provider Claude model to Anthropic', () => {
    const vm = buildUsageViewModel(
      usageSummary([usageFact({ providerId: 'unknown', modelId: 'claude-opus-4-6' })]),
    )!;
    expect(vm.providers.map((p) => p.providerId)).toEqual(['anthropic']);
  });
});
