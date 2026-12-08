import 'reflect-metadata';
import { container as rootContainer } from 'tsyringe';
import {
  CompositeSessionUsageSink,
  PLATFORM_TOKENS,
  type IStateStorage,
  type SessionUsageContribution,
  type SessionUsageSink,
} from '@ptah-extension/platform-core';
import type { Logger } from '../logging/logger';
import { LANE_SPEND_STORAGE_KEY, LaneSpendLedgerService } from '../services/lane-spend-ledger.service';
import { registerLaneSpendServices } from './register-lane-spend';
import { LANE_SPEND_LEDGER, LANE_SPEND_READER } from './tokens';

function memoryStorage(): IStateStorage {
  const values = new Map<string, unknown>();
  return {
    get: <T>(key: string, fallback?: T) => (values.has(key) ? values.get(key) : fallback) as T,
    update: async (key: string, value: unknown) => { values.set(key, value); },
    keys: () => [...values.keys()],
  } as IStateStorage;
}

const apiKeyEvent: SessionUsageContribution = {
  ownerKey: 'owner-1', billingMode: 'api-key',
  sessionId: 's', producer: 'sdk-owner', runId: 'run', turnId: '1', eventKey: 'run#1',
  parentSessionId: null, subagentId: null, providerId: null, occurredAtMs: 1_000,
  revision: 1, models: [{ modelId: 'claude-sonnet-5-5', inputTokens: 10, outputTokens: 5,
    cacheReadTokens: 0, cacheCreationTokens: 0, knownCostMicroUsd: 42, costAuthority: 'model-priced' }],
  totalCostMicroUsd: 42, totalCostAuthority: 'model-priced', pricingVersion: null,
};

describe('registerLaneSpendServices', () => {
  function setup() {
    const container = rootContainer.createChildContainer();
    const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() } as unknown as Logger;
    const storage = memoryStorage();
    container.register(PLATFORM_TOKENS.STATE_STORAGE, { useValue: storage });
    const sqliteSink: jest.Mocked<SessionUsageSink> = {
      recordUsage: jest.fn().mockResolvedValue(undefined),
      flush: jest.fn().mockResolvedValue(undefined),
    };
    // What registerSessionStoreServices binds first.
    container.register(PLATFORM_TOKENS.SESSION_USAGE_SINK, { useValue: sqliteSink });
    const ledger = registerLaneSpendServices(container, sqliteSink, logger);
    return { container, sqliteSink, ledger, storage };
  }

  it('binds the ledger under both lane spend tokens', () => {
    const { container, ledger } = setup();
    expect(ledger).toBeInstanceOf(LaneSpendLedgerService);
    expect(container.resolve(LANE_SPEND_LEDGER)).toBe(ledger);
    expect(container.resolve(LANE_SPEND_READER)).toBe(ledger);
  });

  it('supersedes the plain sink with a fan-out that reaches the sqlite sink and the ledger', async () => {
    const { container, sqliteSink, ledger } = setup();
    const sink = container.resolve<SessionUsageSink>(PLATFORM_TOKENS.SESSION_USAGE_SINK);
    expect(sink).toBeInstanceOf(CompositeSessionUsageSink);
    await sink.recordUsage(apiKeyEvent);
    await sink.flush?.();
    expect(sqliteSink.recordUsage).toHaveBeenCalledWith(apiKeyEvent);
    expect((await ledger.readSpend('owner-1', 2_000)).cumulative?.knownCostMicroUsd).toBe(42);
  });

  it('writes no ledger row for a subscription event', async () => {
    const { container, sqliteSink, storage } = setup();
    const sink = container.resolve<SessionUsageSink>(PLATFORM_TOKENS.SESSION_USAGE_SINK);
    await sink.recordUsage({ ...apiKeyEvent, billingMode: 'subscription' });
    await sink.flush?.();
    expect(sqliteSink.recordUsage).toHaveBeenCalledTimes(1);
    expect(storage.get(LANE_SPEND_STORAGE_KEY)).toBeUndefined();
  });
});
