import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AppStateManager, ClaudeRpcService, LoggingService, RpcResult } from '@ptah-extension/core';
import { MESSAGE_TYPES, type UsageSummary } from '@ptah-extension/shared';
import {
  USAGE_VITALS_LEDGER_INVALIDATE_MIN_INTERVAL_MS,
  USAGE_VITALS_MAX_ENTRIES,
  USAGE_VITALS_ERROR_RETRY_MAX_MS,
  USAGE_VITALS_ERROR_RETRY_MS,
  USAGE_VITALS_TIMEOUT_MS,
  UsageVitalsCache,
} from './usage-vitals.cache';
import { VITALS_READY_TTL_MS } from './vitals-load';

const SUMMARY: UsageSummary = {
  version: 1,
  generatedAt: '2026-10-26T12:00:00.000Z',
  timeZone: 'UTC',
  fromDay: '2026-10-20',
  untilDayExclusive: '2026-10-27',
  facts: [],
  sources: [],
  pricing: { source: 'bundled', asOf: null },
};

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe('UsageVitalsCache', () => {
  let call: jest.Mock;
  let logger: { error: jest.Mock; warn: jest.Mock; info: jest.Mock };
  let cache: UsageVitalsCache;

  beforeEach(() => {
    jest.useFakeTimers();
    call = jest.fn(async () => new RpcResult(true, SUMMARY));
    logger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() };
    TestBed.configureTestingModule({
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        { provide: LoggingService, useValue: logger },
      ],
    });
    cache = TestBed.inject(UsageVitalsCache);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.useRealTimers();
  });

  it('shares one call per scope and range, with the 40 s timeout', async () => {
    const first = cache.summary('/ws', 7);
    const second = cache.summary('/ws', 7);
    await flush();

    expect(first).toBe(second);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith(
      'analytics:spendSummary',
      { range: 7, workspace: '/ws' },
      { timeout: USAGE_VITALS_TIMEOUT_MS },
    );
    expect(first()).toEqual({ status: 'ready', value: SUMMARY });
  });

  it('shares an entry between spellings of one workspace path', async () => {
    const first = cache.summary('D:\\Projects\\Ptah\\', 90);
    const second = cache.summary('d:/projects/ptah', 90);
    await flush();

    expect(first).toBe(second);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith(
      'analytics:spendSummary',
      { range: 90, workspace: 'D:\\Projects\\Ptah\\' },
      { timeout: USAGE_VITALS_TIMEOUT_MS },
    );
  });

  it('keeps separate entries per key and omits the workspace for all scopes', async () => {
    cache.summary(null, 90);
    cache.summary('', 90);
    cache.summary('/ws', 90);
    cache.summary('/ws', 7);
    await flush();

    expect(call).toHaveBeenCalledTimes(3);
    expect(call).toHaveBeenCalledWith(
      'analytics:spendSummary',
      { range: 90 },
      { timeout: USAGE_VITALS_TIMEOUT_MS },
    );
  });

  it('evicts the least recently read entry past the cap', async () => {
    const kept = cache.summary('/ws-0', 90);
    for (let i = 1; i <= USAGE_VITALS_MAX_ENTRIES; i++) {
      if (i === USAGE_VITALS_MAX_ENTRIES) cache.summary('/ws-0', 90);
      cache.summary(`/ws-${i}`, 90);
    }
    await flush();
    expect(call).toHaveBeenCalledTimes(USAGE_VITALS_MAX_ENTRIES + 1);

    expect(cache.summary('/ws-0', 90)).toBe(kept);
    cache.summary('/ws-1', 90);
    expect(call).toHaveBeenCalledTimes(USAGE_VITALS_MAX_ENTRIES + 2);
  });

  it('refetches once the ready answer is older than the TTL', async () => {
    cache.summary(null, 7);
    await flush();
    jest.advanceTimersByTime(VITALS_READY_TTL_MS);
    cache.summary(null, 7);

    expect(call).toHaveBeenCalledTimes(2);
  });

  it('keeps a known-cost lower bound on an unpriced fact', async () => {
    const summary: UsageSummary = {
      ...SUMMARY,
      facts: [{
        day: '2026-10-26',
        providerId: 'anthropic',
        modelId: 'claude',
        inputUncachedTokens: 10,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        costUsd: null,
        knownCostUsd: 2.5,
        cacheSavingsUsd: null,
        costSource: 'unpriced',
        sourceId: 'claude-ledger',
      }],
    };
    call.mockResolvedValueOnce(new RpcResult(true, summary));
    const state = cache.summary('/ws', 7);
    await flush();

    const result = state();
    expect(result).toEqual({ status: 'ready', value: summary });
    expect(result.status === 'ready' && result.value.facts[0]?.knownCostUsd).toBe(2.5);
  });

  it('accepts a summary with source reason codes and worktree totals', async () => {
    const summary: UsageSummary = {
      ...SUMMARY,
      sources: [{
        sourceId: 'grok',
        status: 'partial',
        reason: 'Import in progress',
        severity: 'info',
        reasonCode: 'importing',
      }],
      repositories: [{
        repositoryId: '/repo',
        worktreePaths: ['/repo', '/repo-wt'],
        inputTokens: 30,
        outputTokens: 12,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        knownCostMicroUsd: 4500,
        hasUnknownTokens: false,
        worktreeCount: 2,
        worktrees: [{
          path: '/repo-wt',
          inputTokens: 10,
          outputTokens: 4,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          knownCostMicroUsd: 1500,
          hasUnknownTokens: false,
        }],
      }],
    };
    call.mockResolvedValueOnce(new RpcResult(true, summary));
    const state = cache.summary('/repo', 90);
    await flush();

    expect(state()).toEqual({ status: 'ready', value: summary });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('treats a summary that fails the schema as an error', async () => {
    call.mockResolvedValueOnce(
      new RpcResult(true, {
        ...SUMMARY,
        facts: [{ day: '2026-10-26', providerId: 'anthropic' }],
      }),
    );
    const state = cache.summary('/ws', 90);
    await flush();

    expect(state()).toEqual({ status: 'error' });
    expect(logger.warn).toHaveBeenCalledWith(
      'UsageVitalsCache',
      'Usage summary result is invalid',
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('reports a failed call as error and retries after the retry floor', async () => {
    call.mockResolvedValueOnce(
      new RpcResult(false, undefined, 'boom', 'PERSISTENCE_UNAVAILABLE'),
    );
    const state = cache.summary('/ws', 90);
    await flush();

    expect(state()).toEqual({ status: 'error' });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      'UsageVitalsCache',
      'Usage summary RPC failed',
      { errorCode: 'PERSISTENCE_UNAVAILABLE' },
    );
    expect(logger.error).not.toHaveBeenCalled();

    jest.advanceTimersByTime(USAGE_VITALS_ERROR_RETRY_MS - 1);
    cache.summary('/ws', 90);
    expect(call).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    cache.summary('/ws', 90);
    await flush();
    expect(call).toHaveBeenCalledTimes(2);
    expect(state()).toEqual({ status: 'ready', value: SUMMARY });
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(
      'UsageVitalsCache',
      'Usage summary RPC recovered',
      { failedAttempts: 1 },
    );
  });

  it('keeps one request in flight and doubles the delay after repeated failures', async () => {
    let finish: ((value: RpcResult<UsageSummary>) => void) | undefined;
    call.mockImplementationOnce(() => new Promise<RpcResult<UsageSummary>>((resolve) => { finish = resolve; }));
    call.mockResolvedValueOnce(new RpcResult(false, undefined, 'boom'));
    cache.summary('/ws', 90);
    cache.summary('/ws', 90);
    expect(call).toHaveBeenCalledTimes(1);
    finish?.(new RpcResult<UsageSummary>(false, undefined, 'boom'));
    await flush();
    jest.advanceTimersByTime(USAGE_VITALS_ERROR_RETRY_MS);
    cache.summary('/ws', 90);
    await flush();
    expect(call).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(USAGE_VITALS_ERROR_RETRY_MS);
    cache.summary('/ws', 90);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('reports a rejected call as error', async () => {
    call.mockRejectedValueOnce(new Error('transport'));
    const state = cache.summary(null, 90);
    await flush();

    expect(state()).toEqual({ status: 'error' });
    expect(logger.warn).toHaveBeenCalledWith(
      'UsageVitalsCache',
      'Usage summary RPC rejected',
      { errorType: 'Error' },
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('preserves the doubled retry floor across ledger invalidation', async () => {
    call.mockResolvedValue(
      new RpcResult(false, undefined, 'unavailable', 'PERSISTENCE_UNAVAILABLE'),
    );
    cache.summary('/ws', 90);
    await flush();
    jest.advanceTimersByTime(USAGE_VITALS_ERROR_RETRY_MS);
    cache.summary('/ws', 90);
    await flush();
    expect(call).toHaveBeenCalledTimes(2);

    jest.advanceTimersByTime(USAGE_VITALS_ERROR_RETRY_MS);
    cache.handleMessage({ type: MESSAGE_TYPES.USAGE_LEDGER_CHANGED });
    jest.advanceTimersByTime(USAGE_VITALS_ERROR_RETRY_MS - 1);
    cache.summary('/ws', 90);
    await flush();
    expect(call).toHaveBeenCalledTimes(2);

    jest.advanceTimersByTime(1);
    cache.summary('/ws', 90);
    await flush();
    expect(call).toHaveBeenCalledTimes(3);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('treats a closed workspace as empty without a failure episode', async () => {
    call.mockResolvedValueOnce(
      new RpcResult(false, undefined, 'closed', 'WORKSPACE_NOT_OPEN'),
    );
    const state = cache.summary(null, 7);
    await flush();
    expect(state()).toEqual({ status: 'empty' });
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('backs off exponentially (30s -> 60s -> 2m -> 4m -> 5m cap) and logs once per failure episode', async () => {
    call.mockResolvedValue(
      new RpcResult(false, undefined, 'unavailable', 'PERSISTENCE_UNAVAILABLE'),
    );

    expect(USAGE_VITALS_ERROR_RETRY_MAX_MS).toBe(300_000);
    const scheduleMs = [30_000, 60_000, 120_000, 240_000, 300_000, 300_000];

    cache.summary('/ws', 90);
    await flush();
    expect(call).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      'UsageVitalsCache',
      'Usage summary RPC failed',
      { errorCode: 'PERSISTENCE_UNAVAILABLE' },
    );

    let expectedCalls = 1;
    for (const delayMs of scheduleMs) {
      jest.advanceTimersByTime(delayMs - 1);
      cache.summary('/ws', 90);
      await flush();
      expect(call).toHaveBeenCalledTimes(expectedCalls);

      jest.advanceTimersByTime(1);
      cache.summary('/ws', 90);
      await flush();
      expectedCalls++;
      expect(call).toHaveBeenCalledTimes(expectedCalls);
    }

    // No per-poll error or warn spam during the entire episode.
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('logs recovery once on success and resets both backoff and logging for a future episode', async () => {
    call
      .mockResolvedValueOnce(
        new RpcResult(false, undefined, 'down', 'PERSISTENCE_UNAVAILABLE'),
      )
      .mockResolvedValueOnce(
        new RpcResult(false, undefined, 'still down', 'PERSISTENCE_UNAVAILABLE'),
      )
      .mockResolvedValueOnce(new RpcResult(true, SUMMARY))
      .mockResolvedValueOnce(new RpcResult(true, SUMMARY))
      .mockResolvedValueOnce(
        new RpcResult(false, undefined, 'down again', 'PERSISTENCE_UNAVAILABLE'),
      );

    // Episode 1: two failures (30s then 60s), single warn.
    const state = cache.summary('/ws', 90);
    await flush();
    jest.advanceTimersByTime(USAGE_VITALS_ERROR_RETRY_MS);
    cache.summary('/ws', 90);
    await flush();
    expect(call).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledTimes(1);

    // Recovery after 60s backoff -> single info log with failedAttempts: 2.
    jest.advanceTimersByTime(USAGE_VITALS_ERROR_RETRY_MS * 2);
    cache.summary('/ws', 90);
    await flush();
    expect(call).toHaveBeenCalledTimes(3);
    expect(state()).toEqual({ status: 'ready', value: SUMMARY });
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(
      'UsageVitalsCache',
      'Usage summary RPC recovered',
      { failedAttempts: 2 },
    );

    // Steady-state refresh does not log recovery again.
    jest.advanceTimersByTime(VITALS_READY_TTL_MS);
    cache.summary('/ws', 90);
    await flush();
    expect(call).toHaveBeenCalledTimes(4);
    expect(logger.info).toHaveBeenCalledTimes(1);

    // Episode 2: fresh failure logs a new warn and restarts backoff at 30s.
    jest.advanceTimersByTime(VITALS_READY_TTL_MS);
    cache.summary('/ws', 90);
    await flush();
    expect(call).toHaveBeenCalledTimes(5);
    expect(logger.warn).toHaveBeenCalledTimes(2);

    call.mockResolvedValueOnce(new RpcResult(true, SUMMARY));
    jest.advanceTimersByTime(USAGE_VITALS_ERROR_RETRY_MS - 1);
    cache.summary('/ws', 90);
    expect(call).toHaveBeenCalledTimes(5);

    jest.advanceTimersByTime(1);
    cache.summary('/ws', 90);
    await flush();
    expect(call).toHaveBeenCalledTimes(6);
    expect(logger.info).toHaveBeenCalledTimes(2);
  });

  it('skips fetching when the document is hidden and fetches once visible', async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    let hidden = true;
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (hidden ? 'hidden' : 'visible'),
    });
    try {
      const state = cache.summary('/ws', 7);
      await flush();
      expect(call).not.toHaveBeenCalled();
      expect(state()).toEqual({ status: 'loading' });

      hidden = false;
      cache.summary('/ws', 7);
      await flush();
      expect(call).toHaveBeenCalledTimes(1);
      expect(state()).toEqual({ status: 'ready', value: SUMMARY });
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(document, 'visibilityState', originalDescriptor);
      } else {
        delete (document as unknown as Record<string, unknown>)['visibilityState'];
      }
    }
  });

  it('skips fetching when a non-vitals view such as space or analytics is active', async () => {
    TestBed.resetTestingModule();
    const currentView = signal<string>('space');
    const workspaceInfo = signal<{ path: string } | null>({ path: '/ws' });
    TestBed.configureTestingModule({
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        { provide: LoggingService, useValue: logger },
        { provide: AppStateManager, useValue: { currentView, workspaceInfo } },
      ],
    });
    cache = TestBed.inject(UsageVitalsCache);

    cache.summary('/ws', 7);
    await flush();
    expect(call).not.toHaveBeenCalled();

    currentView.set('analytics');
    cache.summary('/ws', 7);
    await flush();
    expect(call).not.toHaveBeenCalled();

    currentView.set('chat');
    cache.summary('/ws', 7);
    await flush();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('rate-limits repeated usage:ledgerChanged invalidations', async () => {
    cache.summary('/ws', 7);
    await flush();
    expect(call).toHaveBeenCalledTimes(1);

    // First invalidation applies immediately.
    cache.handleMessage({ type: MESSAGE_TYPES.USAGE_LEDGER_CHANGED });
    cache.summary('/ws', 7);
    await flush();
    expect(call).toHaveBeenCalledTimes(2);

    // A second push inside the rate-limit window does not trigger an immediate refetch.
    jest.advanceTimersByTime(5_000);
    cache.handleMessage({ type: MESSAGE_TYPES.USAGE_LEDGER_CHANGED });
    cache.summary('/ws', 7);
    await flush();
    expect(call).toHaveBeenCalledTimes(2);

    // Once the rate-limit window elapses, the deferred invalidation allows refetch.
    jest.advanceTimersByTime(USAGE_VITALS_LEDGER_INVALIDATE_MIN_INTERVAL_MS);
    cache.summary('/ws', 7);
    await flush();
    expect(call).toHaveBeenCalledTimes(3);
  });
});
