import 'reflect-metadata';
import { ProviderSessionUsageLedger } from '@ptah-extension/agent-sdk';
import {
  resetPricingMapForTesting,
  updatePricingMap,
} from '@ptah-extension/shared';
import { piRestoredStats } from './pi-restored-stats';

function receipt(turn: string, billingBasis: 'local' | 'api-key') {
  return {
    turn,
    model: 'fixture',
    billingBasis,
    state: 'observed' as const,
    counts: { input: 2, output: 1, cacheRead: 0, cacheWrite: 0 },
  };
}

describe('restored Pi billing', () => {
  it('prices the one-hour subset of cache writes across observed steps', () => {
    updatePricingMap({
      fixture: {
        inputCostPerToken: 1e-6,
        outputCostPerToken: 2e-6,
        cacheCreationCostPerToken: 3e-6,
        cacheCreation1hCostPerToken: 5e-6,
      },
    });
    try {
      const step = {
        ...receipt('a', 'api-key'),
        counts: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 10,
          cacheWrite1h: 4,
        },
      };
      const stats = piRestoredStats('fixture', {
        turnCount: 1,
        receipts: [step, step],
      });
      expect(stats?.totalCost).toBeCloseTo(12 * 3e-6 + 8 * 5e-6, 9);
    } finally {
      resetPricingMapForTesting();
    }
  });
  it('uses the journal binding when the model changed after the last receipt', () => {
    expect(
      piRestoredStats('fixture', {
        turnCount: 1,
        model: 'next',
        receipts: [receipt('a', 'local')],
      })?.model,
    ).toBe('next');
  });
  it.each(['local', 'api-key'] as const)(
    'attributes observed %s receipts and counts each turn once',
    (basis) => {
      const stats = piRestoredStats('fixture', {
        turnCount: 1,
        receipts: [receipt('a', basis), receipt('a', basis)],
      });
      expect(stats).toMatchObject({
        piBillingBasis: basis,
        turnCount: 1,
        tokenCount: 6,
      });
    },
  );
  it('preserves host attribution when counts are unavailable and when receipts share a turn', () => {
    const pending = {
      ...receipt('a', 'local'),
      state: 'pending' as const,
      counts: null,
    };
    expect(
      piRestoredStats('fixture', {
        turnCount: 1,
        receipts: [receipt('a', 'local'), pending],
      }),
    ).toMatchObject({
      pricingCoverage: 'partial',
      tokenCount: 3,
      knownCost: 0,
      totalCost: null,
    });
    expect(
      piRestoredStats('fixture', { turnCount: 1, receipts: [pending] }),
    ).toMatchObject({
      piBillingBasis: 'local',
      coverage: 'partial',
    });
    expect(
      piRestoredStats('fixture', {
        turnCount: 1,
        receipts: [receipt('a', 'local'), receipt('a', 'api-key')],
      })?.piBillingBasis,
    ).toBe('mixed');
  });
  it('never prices conflicting receipts using the last basis', () => {
    const record = jest.spyOn(ProviderSessionUsageLedger.prototype, 'record');
    const mixed = [receipt('a', 'local'), receipt('a', 'api-key')];
    const forward = piRestoredStats('fixture', {
      turnCount: 1,
      receipts: mixed,
    });
    const reverse = piRestoredStats('fixture', {
      turnCount: 1,
      receipts: mixed.reverse(),
    });
    const bases = record.mock.calls.map((call) => call[1].billingBasis);
    record.mockRestore();
    expect(bases).toEqual([undefined, undefined]);
    expect(forward).toEqual(reverse);
    expect(forward).toMatchObject({ piBillingBasis: 'mixed', tokenCount: 6 });
  });
  it.each([true, false])(
    'matches live per-model costs when the incomplete receipt comes first: %s',
    (first) => {
      const observed = receipt('a', 'local');
      const missing = { ...observed, state: 'pending' as const, counts: null };
      const ledger = new ProviderSessionUsageLedger(
        'fixture',
        'unknown',
        false,
        { profile: 'pi' },
      );
      const live = ledger.record(
        observed.model,
        {
          inputTokens: 2,
          outputTokens: 1,
          billingBasis: 'local',
          incomplete: true,
        },
        0,
        undefined,
      ).snapshot;
      const restored = piRestoredStats('fixture', {
        turnCount: 1,
        receipts: first ? [missing, observed] : [observed, missing],
      });
      expect(live.modelUsageList?.[0].costUSD).toBeNull();
      expect(restored?.modelUsageList).toEqual(live.modelUsageList);
      expect(
        piRestoredStats('fixture', { turnCount: 1, receipts: [missing] }),
      ).toMatchObject({
        pricingCoverage: 'partial',
        knownCost: 0,
        modelUsageList: [{ costUSD: null, inputTokens: 0 }],
      });
    },
  );
  it('recognizes both sources and omits attribution for missing turns', () => {
    const receipts = [receipt('a', 'local'), receipt('b', 'api-key')];
    expect(
      piRestoredStats('fixture', { turnCount: 2, receipts })?.piBillingBasis,
    ).toBe('mixed');
    expect(
      piRestoredStats('fixture', { turnCount: 3, receipts }),
    ).not.toHaveProperty('piBillingBasis');
    expect(
      piRestoredStats('fixture', { turnCount: 1, receipts: [] }),
    ).not.toHaveProperty('piBillingBasis');
  });
});
