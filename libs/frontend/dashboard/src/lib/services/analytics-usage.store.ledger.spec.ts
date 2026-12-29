/**
 * AnalyticsUsageStore — `usage:ledgerChanged` refetch (TASK_2026_2422):
 * debounced, only with a loaded summary and an open view, and never beside a
 * load in flight (coalesced into one refetch after it).
 */
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { AppStateManager, ClaudeRpcService } from '@ptah-extension/core';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import {
  AnalyticsUsageStore,
  USAGE_LEDGER_REFETCH_DEBOUNCE_MS,
  USAGE_LEDGER_REFETCH_MIN_INTERVAL_MS,
} from './analytics-usage.store';
import {
  FakeRpc,
  answerUsage,
  mainUsageCalls,
  usageFact,
  usageSummary,
} from './dashboard-rpc.testing';

const PUSH = { type: MESSAGE_TYPES.USAGE_LEDGER_CHANGED, payload: { reason: 'import' } };

describe('AnalyticsUsageStore usage:ledgerChanged', () => {
  let rpc: FakeRpc;
  let store: AnalyticsUsageStore;

  /** Settle pending promises under fake timers. */
  const settle = (): Promise<void> => jest.advanceTimersByTimeAsync(0);

  async function loadOnce(): Promise<void> {
    void store.load();
    const call = mainUsageCalls(rpc).at(-1);
    if (!call) throw new Error('no main call');
    answerUsage(call, usageSummary([usageFact()], { range: 30 }));
    await settle();
  }

  beforeEach(() => {
    jest.useFakeTimers();
    rpc = new FakeRpc();
    TestBed.configureTestingModule({
      providers: [
        { provide: ClaudeRpcService, useValue: rpc },
        { provide: AppStateManager, useValue: { workspaceInfo: signal({ path: '/ws/a' }) } },
      ],
    });
    store = TestBed.inject(AnalyticsUsageStore);
  });

  afterEach(() => jest.useRealTimers());

  it('handles only usage:ledgerChanged', () => {
    expect(store.handledMessageTypes).toEqual([MESSAGE_TYPES.USAGE_LEDGER_CHANGED]);
    expect(MESSAGE_TYPES.USAGE_LEDGER_CHANGED).toBe('usage:ledgerChanged');
  });

  it('refetches the current scope once after a debounced burst, keeping the summary visible', async () => {
    store.attachView();
    await loadOnce();
    expect(mainUsageCalls(rpc)).toHaveLength(1);

    store.handleMessage(PUSH);
    await jest.advanceTimersByTimeAsync(USAGE_LEDGER_REFETCH_DEBOUNCE_MS / 2);
    store.handleMessage(PUSH);
    await jest.advanceTimersByTimeAsync(USAGE_LEDGER_REFETCH_DEBOUNCE_MS - 1);
    expect(mainUsageCalls(rpc)).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);

    const calls = mainUsageCalls(rpc);
    expect(calls).toHaveLength(2);
    expect(calls[1].params).toEqual({ range: 30, workspace: '/ws/a' });
    expect(store.summary()).not.toBeNull();
    expect(store.isSummaryStale()).toBe(true);
  });

  it('does not refetch before a summary was loaded', async () => {
    store.attachView();
    store.handleMessage(PUSH);
    await jest.advanceTimersByTimeAsync(USAGE_LEDGER_REFETCH_DEBOUNCE_MS * 2);
    expect(rpc.calls).toHaveLength(0);
  });

  it('does not refetch while no usage view is open', async () => {
    const detach = store.attachView();
    await loadOnce();
    detach();
    store.handleMessage(PUSH);
    await jest.advanceTimersByTimeAsync(USAGE_LEDGER_REFETCH_DEBOUNCE_MS * 2);
    expect(mainUsageCalls(rpc)).toHaveLength(1);
  });

  it('drops a pending refetch when the last view closes', async () => {
    const detach = store.attachView();
    await loadOnce();
    store.handleMessage(PUSH);
    detach();
    await jest.advanceTimersByTimeAsync(USAGE_LEDGER_REFETCH_DEBOUNCE_MS * 2);
    expect(mainUsageCalls(rpc)).toHaveLength(1);
  });

  it('waits for a load in flight and refetches once after it settles', async () => {
    store.attachView();
    await loadOnce();
    store.refresh();
    expect(mainUsageCalls(rpc)).toHaveLength(2);

    store.handleMessage(PUSH);
    await jest.advanceTimersByTimeAsync(USAGE_LEDGER_REFETCH_DEBOUNCE_MS);
    store.handleMessage(PUSH);
    await jest.advanceTimersByTimeAsync(USAGE_LEDGER_REFETCH_DEBOUNCE_MS);
    expect(mainUsageCalls(rpc)).toHaveLength(2);

    const inFlight = mainUsageCalls(rpc)[1];
    expect(inFlight.signal?.aborted).toBe(false);
    answerUsage(inFlight, usageSummary([usageFact()], { range: 30 }));
    await settle();
    expect(mainUsageCalls(rpc)).toHaveLength(3);
  });

  it('ignores other message types', async () => {
    store.attachView();
    await loadOnce();
    store.handleMessage({ type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED });
    await jest.advanceTimersByTimeAsync(USAGE_LEDGER_REFETCH_DEBOUNCE_MS * 2);
    expect(mainUsageCalls(rpc)).toHaveLength(1);
  });

  it('rate-limits consecutive ledger-triggered refetches to USAGE_LEDGER_REFETCH_MIN_INTERVAL_MS', async () => {
    store.attachView();
    await loadOnce();
    expect(mainUsageCalls(rpc)).toHaveLength(1);

    // First ledger push refetches promptly after debounce.
    store.handleMessage(PUSH);
    await jest.advanceTimersByTimeAsync(USAGE_LEDGER_REFETCH_DEBOUNCE_MS);
    expect(mainUsageCalls(rpc)).toHaveLength(2);
    answerUsage(mainUsageCalls(rpc)[1], usageSummary([usageFact()], { range: 30 }));
    await settle();

    // Subsequent pushes inside the cooldown window wait until the minimum interval elapses.
    store.handleMessage(PUSH);
    await jest.advanceTimersByTimeAsync(USAGE_LEDGER_REFETCH_DEBOUNCE_MS * 2);
    expect(mainUsageCalls(rpc)).toHaveLength(2);

    await jest.advanceTimersByTimeAsync(
      USAGE_LEDGER_REFETCH_MIN_INTERVAL_MS - USAGE_LEDGER_REFETCH_DEBOUNCE_MS * 2 - 1,
    );
    expect(mainUsageCalls(rpc)).toHaveLength(2);

    await jest.advanceTimersByTimeAsync(1);
    expect(mainUsageCalls(rpc)).toHaveLength(3);
  });

  it('does not refetch while hidden by another view and refreshes when analytics becomes visible again', async () => {
    TestBed.resetTestingModule();
    const currentView = signal<string>('analytics');
    TestBed.configureTestingModule({
      providers: [
        { provide: ClaudeRpcService, useValue: rpc },
        {
          provide: AppStateManager,
          useValue: { workspaceInfo: signal({ path: '/ws/a' }), currentView },
        },
      ],
    });
    store = TestBed.inject(AnalyticsUsageStore);
    store.attachView();
    await loadOnce();
    expect(mainUsageCalls(rpc)).toHaveLength(1);

    // Switching to Space keeps the dashboard mounted under [hidden], so pushes must not refetch.
    currentView.set('space');
    TestBed.flushEffects();
    store.handleMessage(PUSH);
    await jest.advanceTimersByTimeAsync(USAGE_LEDGER_REFETCH_MIN_INTERVAL_MS * 2);
    expect(mainUsageCalls(rpc)).toHaveLength(1);

    // Returning to analytics triggers the deferred refetch.
    currentView.set('analytics');
    TestBed.flushEffects();
    await jest.advanceTimersByTimeAsync(USAGE_LEDGER_REFETCH_DEBOUNCE_MS);
    expect(mainUsageCalls(rpc)).toHaveLength(2);
  });

  it('does not refetch while document.visibilityState is hidden and refreshes when visible', async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    let hidden = true;
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (hidden ? 'hidden' : 'visible'),
    });
    try {
      store.attachView();
      await loadOnce();
      expect(mainUsageCalls(rpc)).toHaveLength(1);

      store.handleMessage(PUSH);
      await jest.advanceTimersByTimeAsync(USAGE_LEDGER_REFETCH_MIN_INTERVAL_MS * 2);
      expect(mainUsageCalls(rpc)).toHaveLength(1);

      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
      await jest.advanceTimersByTimeAsync(USAGE_LEDGER_REFETCH_DEBOUNCE_MS);
      expect(mainUsageCalls(rpc)).toHaveLength(2);
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(document, 'visibilityState', originalDescriptor);
      } else {
        delete (document as unknown as Record<string, unknown>)['visibilityState'];
      }
    }
  });
});
