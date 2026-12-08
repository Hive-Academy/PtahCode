/**
 * `VitalsLoadCache.invalidate` and the `usage:ledgerChanged` handler of
 * `UsageVitalsCache` (TASK_2026_2422): a push marks cached summaries stale
 * so the next read refetches, while the old answer stays visible.
 */
import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, LoggingService, RpcResult } from '@ptah-extension/core';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import { UsageVitalsCache } from './usage-vitals.cache';
import { VitalsLoadCache, vitalsReady, type VitalsLoad } from './vitals-load';

describe('VitalsLoadCache.invalidate', () => {
  it('makes the next read refetch and keeps the answer visible meanwhile', async () => {
    let resolveSecond: ((value: VitalsLoad<number>) => void) | undefined;
    const fetch = jest
      .fn<Promise<VitalsLoad<number>>, []>()
      .mockResolvedValueOnce(vitalsReady(1))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveSecond = resolve)));
    const cache = new VitalsLoadCache(fetch);

    cache.read();
    await Promise.resolve();
    await Promise.resolve();
    expect(cache.value()).toEqual(vitalsReady(1));
    cache.read();
    expect(fetch).toHaveBeenCalledTimes(1);

    cache.invalidate();
    cache.read();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(cache.value()).toEqual(vitalsReady(1));
    resolveSecond?.(vitalsReady(2));
    await Promise.resolve();
    await Promise.resolve();
    expect(cache.value()).toEqual(vitalsReady(2));
  });
});

describe('UsageVitalsCache usage:ledgerChanged', () => {
  it('refetches a cached scope on its next read after the push', async () => {
    const summary = {
      version: 1, generatedAt: '2026-10-20T12:00:00.000Z', timeZone: 'UTC',
      fromDay: '2026-10-14', untilDayExclusive: '2026-10-21', facts: [], sources: [],
      pricing: { source: 'bundled', asOf: null },
    };
    const call = jest.fn(async () => new RpcResult<unknown>(true, summary));
    TestBed.configureTestingModule({
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        { provide: LoggingService, useValue: { error: jest.fn() } },
      ],
    });
    const cache = TestBed.inject(UsageVitalsCache);
    expect(cache.handledMessageTypes).toEqual([MESSAGE_TYPES.USAGE_LEDGER_CHANGED]);

    const load = cache.summary('/ws/a', 7);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(load().status).toBe('ready');
    cache.summary('/ws/a', 7);
    expect(call).toHaveBeenCalledTimes(1);

    cache.handleMessage({ type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED });
    cache.summary('/ws/a', 7);
    expect(call).toHaveBeenCalledTimes(1);

    cache.handleMessage({ type: MESSAGE_TYPES.USAGE_LEDGER_CHANGED, payload: { reason: 'import' } });
    cache.summary('/ws/a', 7);
    expect(call).toHaveBeenCalledTimes(2);
    expect(load().status).toBe('ready');
  });
});
