import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  registerProviderPricing,
  resetPricingMapForTesting,
} from '@ptah-extension/shared';
import { ProviderSessionUsageLedger } from './provider-session-usage-ledger';
import {
  parseSessionUsageContribution,
  type SessionUsageSink,
  type SessionUsageTotals,
} from '../session-stats/session-usage-sink';
import {
  createPricingGate,
  readProviderSessionStats,
  createProviderSessionUsagePersistence,
  providerSessionUsageContribution,
} from './provider-session-usage-capture';

const totals: SessionUsageTotals = {
  events: 1,
  maxRevision: 1,
  durationMs: 0,
  models: [],
};

function sink(
  read: NonNullable<SessionUsageSink['readSessionUsage']>,
): SessionUsageSink {
  return {
    recordUsage: jest.fn(async () => undefined),
    resumeSession: jest.fn(async () => undefined),
    readSessionUsage: read,
  };
}

it('reads saved provider totals without reopening the session or adding a turn', async () => {
  const target = sink(
    jest.fn(async () => ({
      ...totals,
      durationMs: 500,
      models: [
        {
          modelId: 'gemini-pro',
          inputTokens: 24537,
          outputTokens: 726,
          cacheReadTokens: 35859,
          cacheCreationTokens: 0,
          knownCostMicroUsd: 1000,
          events: 1,
          unpricedEvents: 0,
          costAuthorities: ['model-priced' as const],
        },
      ],
    })),
  );
  expect(
    await readProviderSessionStats(
      'id',
      target,
      createMockLogger(),
      'antigravity',
      'antigravity-cli',
    ),
  ).toMatchObject({
    sessionId: 'id',
    messageCount: 1,
    tokenCount: 61122,
    coverage: 'partial',
    durationMs: 500,
    knownCost: 0.001,
    totalCost: null,
  });
  expect(target.readSessionUsage).toHaveBeenCalledWith(
    'id',
    'provider-session',
  );
  expect(target.resumeSession).not.toHaveBeenCalled();
});

it.each([0, 0.003])(
  'persists an incomplete Pi turn with subtotal %s as unpriced',
  (costUsd) => {
    const target = sink(async () => totals);
    const ledger = new ProviderSessionUsageLedger('session', 'unknown', false, {
      profile: 'pi',
    });
    const usage = {
      inputTokens: 100,
      outputTokens: 10,
      billingBasis: 'api-key',
      costUsd,
      incomplete: true,
    } as const;
    createProviderSessionUsagePersistence(target, createMockLogger()).record({
      sessionId: 'session',
      providerId: 'pi',
      model: 'fixture',
      usage,
      recorded: ledger.record('fixture', usage, 1, undefined),
      startedAtMs: 10,
      endedAtMs: 20,
    });
    expect(target.recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        totalCostMicroUsd: null,
        totalCostAuthority: 'unpriced',
        models: [
          expect.objectContaining({
            knownCostMicroUsd: null,
            costAuthority: 'unpriced',
          }),
        ],
      }),
    );
  },
);

it('persists the basis of a subscription valuation alongside its authority', () => {
  const event = providerSessionUsageContribution({
    sessionId: 'session',
    providerId: 'antigravity',
    model: 'gemini-4-hydrogen',
    usage: { inputTokens: 100, outputTokens: 10 },
    recorded: {
      runId: 'run',
      runTurn: 1,
      revision: 1,
      billingMode: 'subscription',
      turnPrice: {
        totalCost: 0.0003,
        costBasis: 'covered-by-subscription',
        pricingCoverage: 'full',
      },
    },
    startedAtMs: 10,
    endedAtMs: 20,
  });
  expect(event).toMatchObject({
    totalCostMicroUsd: 300,
    totalCostAuthority: 'model-priced',
    totalCostBasis: 'covered-by-subscription',
    models: [
      {
        knownCostMicroUsd: 300,
        costAuthority: 'model-priced',
        costBasis: 'covered-by-subscription',
      },
    ],
  });
});

it('keeps the rate that priced the turn on its row (issue #1782)', () => {
  registerProviderPricing({
    'zz-capture-rate': {
      inputCostPerToken: 2e-6,
      outputCostPerToken: 8e-6,
      cacheReadCostPerToken: 2e-7,
      cacheCreationCostPerToken: 2.5e-6,
      catalogVersion: 'v9',
    },
  });
  try {
    const ledger = new ProviderSessionUsageLedger(
      'session',
      'subscription',
      false,
      {
        profile: 'antigravity',
      },
    );
    const usage = { inputTokens: 100, outputTokens: 10 };
    const event = providerSessionUsageContribution({
      sessionId: 'session',
      providerId: 'antigravity',
      model: 'zz-capture-rate',
      usage,
      recorded: ledger.record('zz-capture-rate', usage, 1, undefined),
      startedAtMs: 10,
      endedAtMs: 20,
    });
    expect(event).toMatchObject({
      pricingVersion: 'v9',
      models: [
        {
          rate: {
            inputMicroUsdPerMtok: 2_000_000,
            outputMicroUsdPerMtok: 8_000_000,
            cacheReadMicroUsdPerMtok: 200_000,
            cacheCreationMicroUsdPerMtok: 2_500_000,
            source: 'openrouter',
            version: 'v9',
          },
        },
      ],
    });
  } finally {
    resetPricingMapForTesting();
  }
});

it.each([
  {
    inputTokens: 100_000,
    expectedCostMicroUsd: 10_000,
    inputRate: 100_000,
    outputRate: 500_000,
  },
  {
    inputTokens: 100_001,
    expectedCostMicroUsd: 50_000,
    inputRate: 500_000,
    outputRate: 2_500_000,
  },
])(
  'stores the Haiku 5.5 tier applied at $inputTokens input tokens with no contextTokens',
  ({ inputTokens, expectedCostMicroUsd, inputRate, outputRate }) => {
    const ledger = new ProviderSessionUsageLedger(
      'session',
      'subscription',
      false,
      {
        profile: 'antigravity',
      },
    );
    const usage = { inputTokens, outputTokens: 0 };
    const event = providerSessionUsageContribution({
      sessionId: 'session',
      providerId: 'antigravity',
      model: 'claude-haiku-5-5',
      usage,
      recorded: ledger.record('claude-haiku-5-5', usage, 1, undefined),
      startedAtMs: 10,
      endedAtMs: 20,
    });
    expect(event).toMatchObject({
      models: [
        {
          knownCostMicroUsd: expectedCostMicroUsd,
          rate: {
            inputMicroUsdPerMtok: inputRate,
            outputMicroUsdPerMtok: outputRate,
            source: 'bundled',
          },
        },
      ],
    });
  },
);

it('persists explicit Gemini basis, launch owner and replay identity through the sink boundary', () => {
  const target = sink(async () => totals);
  const persistence = createProviderSessionUsagePersistence(
    target,
    createMockLogger(),
  );
  const usage = {
    inputTokens: 100,
    outputTokens: 10,
    cacheReadTokens: 4,
    cacheWriteTokens: 3,
  };
  const ledger = new ProviderSessionUsageLedger('session', 'api-key', false, {
    profile: 'antigravity',
  });
  const turn = {
    sessionId: 'session',
    providerId: 'gemini-api',
    ownerKey: 'gemini-api#credential:first',
    model: 'claude-sonnet-5-5',
    usage,
    startedAtMs: 10,
    endedAtMs: 20,
    recorded: ledger.record('claude-sonnet-5-5', usage, 10, undefined),
  };
  persistence.record(turn);
  expect(target.recordUsage).toHaveBeenCalledTimes(1);
  expect(target.recordUsage).toHaveBeenCalledWith(
    expect.objectContaining({
      ownerKey: turn.ownerKey,
      billingMode: 'api-key',
      totalCostBasis: 'estimated',
      eventKey: ledger.runId + '#1',
      totalCostMicroUsd: expect.any(Number),
      models: [
        expect.objectContaining({
          costBasis: 'estimated',
          cacheReadTokens: 4,
          cacheCreationTokens: 3,
        }),
      ],
    }),
  );
  const replay = providerSessionUsageContribution(turn);
  expect(replay['eventKey']).toBe(ledger.runId + '#1');
  const reopened = new ProviderSessionUsageLedger('session', 'api-key', true, {
    seed: { ...totals, maxRevision: turn.recorded.revision },
  });
  const next = providerSessionUsageContribution({
    ...turn,
    ownerKey: 'gemini-api#credential:second',
    model: 'missing',
    recorded: reopened.record('missing', usage, 10, undefined),
  });
  expect(next).toMatchObject({
    ownerKey: 'gemini-api#credential:second',
    totalCostMicroUsd: null,
    totalCostBasis: 'unknown',
    totalCostAuthority: 'unpriced',
  });
  expect(next['eventKey']).not.toBe(replay['eventKey']);
  expect(next['revision']).toBeGreaterThan(turn.recorded.revision);
  for (const providerId of ['antigravity-cli', 'openai-codex']) {
    expect(
      providerSessionUsageContribution({ ...turn, providerId }),
    ).not.toHaveProperty('ownerKey');
  }
  const sentinel = 'sentinel-raw-key';
  expect(
    JSON.stringify(
      providerSessionUsageContribution({ ...turn, ownerKey: sentinel }),
    ),
  ).not.toContain(sentinel);
});

it('does not echo rejected sink input into logs or errors', async () => {
  const sentinel = 'sentinel-rejected-input';
  const logger = createMockLogger();
  const recordUsage = jest
    .fn()
    .mockRejectedValueOnce(new Error(sentinel))
    .mockImplementationOnce(() => {
      throw new Error(sentinel);
    });
  const capture = createProviderSessionUsagePersistence(
    { ...sink(async () => null), recordUsage },
    logger,
  );
  const usage = { inputTokens: 10, outputTokens: 3, costUsd: 0.001 };
  const ledger = new ProviderSessionUsageLedger('s', 'api-key', false);
  for (let i = 0; i < 2; i++) {
    capture.record({
      sessionId: 's',
      providerId: 'gemini-api',
      ownerKey: 'gemini-api#credential:first',
      usage,
      startedAtMs: 1,
      endedAtMs: 2,
      recorded: ledger.record('model', usage, 1, undefined),
    });
  }
  await Promise.resolve();
  expect(logger.error).toHaveBeenCalledTimes(2);
  for (const [, error] of logger.error.mock.calls)
    expect(String(error)).not.toContain(sentinel);
  expect(
    JSON.stringify([recordUsage.mock.calls, logger.error.mock.calls]),
  ).not.toContain(sentinel);
});

describe('provider-session usage restore', () => {
  it('keeps the model cost unknown after an incomplete Pi turn and a priced turn across resume', () => {
    const live = new ProviderSessionUsageLedger('session', 'unknown', false, {
      profile: 'pi',
    });
    const usage = {
      inputTokens: 100,
      outputTokens: 10,
      billingBasis: 'api-key',
      costUsd: 0.003,
    } as const;
    const incomplete = { ...usage, incomplete: true } as const;
    const recorded = live.record('fixture', incomplete, 1, undefined);
    const row = parseSessionUsageContribution(
      providerSessionUsageContribution({
        sessionId: 'session',
        providerId: 'pi',
        model: 'fixture',
        usage: incomplete,
        recorded,
        startedAtMs: 1,
        endedAtMs: 2,
      }),
    )?.models[0];
    if (!row) throw new Error('Missing persisted model row');
    // SQLite counts a model event as unpriced when its persisted cost is NULL.
    const resumed = new ProviderSessionUsageLedger('session', 'unknown', true, {
      profile: 'pi',
      seed: {
        ...totals,
        models: [
          {
            modelId: row.modelId,
            inputTokens: row.inputTokens ?? 0,
            outputTokens: row.outputTokens ?? 0,
            cacheReadTokens: row.cacheReadTokens ?? 0,
            cacheCreationTokens: row.cacheCreationTokens ?? 0,
            knownCostMicroUsd: row.knownCostMicroUsd,
            events: 1,
            unpricedEvents: Number(row.knownCostMicroUsd === null),
            costAuthorities: [row.costAuthority],
          },
        ],
      },
    });
    const expected = live.record('fixture', usage, 1, undefined).snapshot
      .modelUsageList;
    expect(expected).toEqual([
      expect.objectContaining({ costUSD: null, inputTokens: 200 }),
    ]);
    expect(
      resumed.record('fixture', usage, 1, undefined).snapshot.modelUsageList,
    ).toEqual(expected);
  });

  it('resumes without a seed after its timeout and still reports a late failure once', async () => {
    const logger = createMockLogger();
    let fail!: (error: Error) => void;
    const persistence = createProviderSessionUsagePersistence(
      sink(() => new Promise((_resolve, reject) => (fail = reject))),
      logger,
      10,
    );
    await expect(persistence.restore('s1')).resolves.toBeNull();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    fail(new Error('locked'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('reads the seed again on the next resume after a timeout', async () => {
    const logger = createMockLogger();
    let calls = 0;
    const persistence = createProviderSessionUsagePersistence(
      sink(() =>
        ++calls === 1 ? new Promise(() => undefined) : Promise.resolve(totals),
      ),
      logger,
      10,
    );
    await expect(persistence.restore('s1')).resolves.toBeNull();
    await expect(persistence.restore('s1')).resolves.toEqual(totals);
  });

  it('logs a failure before the timeout once, as an error', async () => {
    const logger = createMockLogger();
    const persistence = createProviderSessionUsagePersistence(
      sink(async () => {
        throw new Error('locked');
      }),
      logger,
      1_000,
    );
    await expect(persistence.restore('s1')).resolves.toBeNull();
    await new Promise((resolve) => setImmediate(resolve));
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('createPricingGate', () => {
  afterEach(() => jest.useRealTimers());

  it('waits at most its bound, once, for a catalog that never hydrates', async () => {
    jest.useFakeTimers();
    const ensureHydrated = jest.fn(() => new Promise<boolean>(() => undefined));
    const gate = createPricingGate({ ensureHydrated }, createMockLogger());
    let settled = false;
    void gate().then(() => (settled = true));
    await jest.advanceTimersByTimeAsync(2_999);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    await gate();
    expect(ensureHydrated).toHaveBeenCalledTimes(1);
  });

  it('does not wait without a pricing provider', async () => {
    await expect(
      createPricingGate(null, createMockLogger())(),
    ).resolves.toBeUndefined();
  });
});
