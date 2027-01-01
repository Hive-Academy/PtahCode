import 'reflect-metadata';
import type { SessionLifecycleManager } from '@ptah-extension/agent-sdk';
import type { BotDelegationsStopResult } from '@ptah-extension/bots';
import {
  BOT_CALLER_END_GRACE_MS,
  BOT_CALLER_END_LONG_RETRY_MS,
  BOT_CALLER_END_RETRY_DELAYS_MS,
  stopDelegationsWhenCallerEnds,
} from './bot-delegation-caller-end';

type CallerRecord = NonNullable<ReturnType<SessionLifecycleManager['find']>>;

type SessionRebound = Parameters<
  SessionLifecycleManager['onRealSessionIdRebound']
>[0];

const RECORD = { tabId: 'tab-1', realSessionId: 'sdk-1' } as CallerRecord;
const FAILED: BotDelegationsStopResult = {
  stoppedRuns: 0,
  failedConversationIds: ['conversation-1'],
};
const STOPPED: BotDelegationsStopResult = {
  stoppedRuns: 1,
  failedConversationIds: [],
};

const LAST_RETRY_DELAY_MS =
  BOT_CALLER_END_RETRY_DELAYS_MS[BOT_CALLER_END_RETRY_DELAYS_MS.length - 1];

describe('stopDelegationsWhenCallerEnds', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  /** `active` holds the caller ids that still have delegated runs. */
  function watch(...ids: string[]) {
    const active = new Set(ids);
    let live = false;
    let replacedId: string | undefined;
    let onRemoved: ((record: CallerRecord) => void) | undefined;
    let onRebound: SessionRebound | undefined;
    const stop = jest.fn(async (id: string) => {
      active.delete(id);
      return STOPPED;
    });
    const fail = jest.fn(async (id: string) => {
      active.delete(id);
      return ['conversation-1'];
    });
    const logger = { error: jest.fn() };
    const dispose = stopDelegationsWhenCallerEnds({
      lifecycle: {
        find: (id) => (live && id !== replacedId ? RECORD : undefined),
        onRecordRemoved: (listener) => {
          onRemoved = listener;
          return () => {
            onRemoved = undefined;
          };
        },
        onRealSessionIdRebound: (listener) => {
          onRebound = listener;
          return () => {
            onRebound = undefined;
          };
        },
      },
      runs: {
        countDelegationRuns: ({ callerSessionId }) =>
          active.has(String(callerSessionId)) ? 1 : 0,
      },
      delegation: () => ({
        stopDelegationsOfCaller: stop,
        failDelegationsOfCaller: fail,
      }),
      logger,
    });
    return {
      active,
      stop,
      fail,
      logger,
      dispose,
      end: () => {
        live = false;
        onRemoved?.(RECORD);
      },
      goOn: () => {
        live = true;
      },
      /** The live session goes on with the id `sdk-2` instead of `sdk-1`. */
      rebind: () => {
        live = true;
        replacedId = 'sdk-1';
        onRebound?.({
          tabId: 'tab-1',
          oldSessionId: 'sdk-1',
          newSessionId: 'sdk-2',
          ownerToken: 'token',
        });
      },
      isWatching: () => onRemoved !== undefined || onRebound !== undefined,
    };
  }

  const afterGrace = () =>
    jest.advanceTimersByTimeAsync(BOT_CALLER_END_GRACE_MS);
  const afterRetry = (index: number) =>
    jest.advanceTimersByTimeAsync(BOT_CALLER_END_RETRY_DELAYS_MS[index]);
  const afterEverything = () => jest.advanceTimersByTimeAsync(600_000);

  it.each(['tab-1', 'sdk-1'])(
    'stops the active runs of an ended caller known as %s',
    async (id) => {
      const s = watch(id);
      s.end();
      await afterGrace();
      expect(s.stop.mock.calls).toEqual([[id]]);
      await afterEverything();
      expect(s.stop).toHaveBeenCalledTimes(1);
      expect(s.fail).not.toHaveBeenCalled();
    },
  );

  it('does nothing for a session without delegated runs', async () => {
    const s = watch();
    s.end();
    await afterEverything();
    expect(s.stop).not.toHaveBeenCalled();
  });

  it('keeps the runs when the session registers a new query', async () => {
    const s = watch('tab-1');
    s.end();
    s.goOn();
    await afterEverything();
    expect(s.stop).not.toHaveBeenCalled();
  });

  it.each([
    ['reports a failed run', async () => FAILED],
    [
      'is rejected',
      async () => {
        throw new Error('store closed');
      },
    ],
  ])('retries once when the first stop %s', async (_name, firstStop) => {
    const s = watch('tab-1');
    s.stop.mockImplementationOnce(firstStop);
    s.end();
    await afterGrace();
    expect(s.logger.error).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(BOT_CALLER_END_RETRY_DELAYS_MS[0] - 1);
    expect(s.stop).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(s.stop).toHaveBeenCalledTimes(2);
    await afterEverything();
    expect(s.stop).toHaveBeenCalledTimes(2);
    expect(s.fail).not.toHaveBeenCalled();
    expect(s.logger.error).toHaveBeenCalledTimes(1);
  });

  it('fails the runs visibly after the last retry', async () => {
    const s = watch('tab-1');
    s.stop.mockResolvedValue(FAILED);
    s.end();
    await afterGrace();
    await afterRetry(0);
    await afterRetry(1);
    expect(s.stop).toHaveBeenCalledTimes(3);
    expect(s.fail).not.toHaveBeenCalled();
    await afterRetry(2);
    expect(s.stop).toHaveBeenCalledTimes(4);
    expect(s.fail.mock.calls).toEqual([['tab-1']]);
    expect(s.logger.error).toHaveBeenCalledTimes(5);
    await afterEverything();
    expect(s.stop).toHaveBeenCalledTimes(4);
    expect(s.fail).toHaveBeenCalledTimes(1);
  });

  describe('when the failed state cannot be written', () => {
    /** Ends a caller whose stops all failed, up to the first failed write. */
    async function firstWriteFailed() {
      const s = watch('tab-1');
      s.stop.mockResolvedValue(FAILED);
      s.fail.mockRejectedValueOnce(new Error('store closed'));
      s.end();
      await afterGrace();
      for (const index of BOT_CALLER_END_RETRY_DELAYS_MS.keys()) {
        await afterRetry(index);
      }
      expect(s.fail).toHaveBeenCalledTimes(1);
      s.logger.error.mockClear();
      return s;
    }

    it('writes it again after the last retry delay', async () => {
      const s = await firstWriteFailed();
      await jest.advanceTimersByTimeAsync(LAST_RETRY_DELAY_MS - 1);
      expect(s.fail).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(s.fail).toHaveBeenCalledTimes(2);
      await afterEverything();
      expect(s.fail).toHaveBeenCalledTimes(2);
      expect(s.stop).toHaveBeenCalledTimes(4);
      expect(s.logger.error).toHaveBeenCalledTimes(1);
    });

    it('keeps trying at a long interval and logs once', async () => {
      const s = await firstWriteFailed();
      s.fail.mockRejectedValue(new Error('store closed'));
      await jest.advanceTimersByTimeAsync(LAST_RETRY_DELAY_MS * 3);
      expect(s.fail).toHaveBeenCalledTimes(4);
      expect(jest.getTimerCount()).toBe(1);
      await jest.advanceTimersByTimeAsync(BOT_CALLER_END_LONG_RETRY_MS * 2);
      expect(s.fail).toHaveBeenCalledTimes(6);
      expect(s.logger.error.mock.calls).toEqual([
        [
          expect.stringContaining('Failed to mark'),
          expect.objectContaining({ message: 'store closed' }),
        ],
      ]);
      s.fail.mockResolvedValueOnce(['conversation-1']);
      await jest.advanceTimersByTimeAsync(BOT_CALLER_END_LONG_RETRY_MS);
      expect(s.fail).toHaveBeenCalledTimes(7);
      await afterEverything();
      expect(s.fail).toHaveBeenCalledTimes(7);
      expect(jest.getTimerCount()).toBe(0);
    });

    it.each<[string, (s: ReturnType<typeof watch>) => void]>([
      ['the caller is live again', (s) => s.goOn()],
      ['the watch is disposed', (s) => s.dispose()],
    ])('does not write it again when %s', async (_name, change) => {
      const s = await firstWriteFailed();
      expect(jest.getTimerCount()).toBe(1);
      change(s);
      await afterEverything();
      expect(s.fail).toHaveBeenCalledTimes(1);
      expect(s.logger.error).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    });

    it('tries again when the run is already failed but its session goes on', async () => {
      const s = await firstWriteFailed();
      s.active.clear();
      await jest.advanceTimersByTimeAsync(LAST_RETRY_DELAY_MS);
      expect(s.fail).toHaveBeenCalledTimes(2);
      await afterEverything();
      expect(s.fail).toHaveBeenCalledTimes(2);
      expect(s.logger.error).toHaveBeenCalledTimes(1);
    });

    it('logs nothing when the next attempt finds nothing left to fail', async () => {
      const s = await firstWriteFailed();
      s.active.clear();
      s.fail.mockResolvedValueOnce([]);
      await afterEverything();
      expect(s.fail).toHaveBeenCalledTimes(2);
      expect(s.logger.error).not.toHaveBeenCalled();
    });

    it('goes on with the session when the caller came back and ended again', async () => {
      const s = await firstWriteFailed();
      s.active.clear();
      s.stop.mockClear();
      s.stop.mockResolvedValue(STOPPED);
      s.goOn();
      await afterEverything();
      expect(s.stop).not.toHaveBeenCalled();
      s.end();
      await afterGrace();
      expect(s.stop.mock.calls).toEqual([['tab-1']]);
      s.end();
      await afterEverything();
      expect(s.stop).toHaveBeenCalledTimes(1);
      expect(s.fail).toHaveBeenCalledTimes(1);
    });

    it('starts no retry when it is disposed during the write', async () => {
      const s = watch('tab-1');
      s.stop.mockResolvedValue(FAILED);
      s.fail.mockImplementation(async () => {
        s.dispose();
        throw new Error('store closed');
      });
      s.end();
      await afterEverything();
      expect(s.fail).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  it('stops the runs of the old id when a live session gets a new id', async () => {
    const s = watch('sdk-1', 'sdk-2', 'tab-1');
    s.rebind();
    await jest.advanceTimersByTimeAsync(BOT_CALLER_END_GRACE_MS - 1);
    expect(s.stop).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(s.stop.mock.calls).toEqual([['sdk-1']]);
    await afterEverything();
    expect(s.stop).toHaveBeenCalledTimes(1);
  });

  it('removes both subscriptions when it is disposed', () => {
    const s = watch('sdk-1');
    expect(s.isWatching()).toBe(true);
    s.dispose();
    expect(s.isWatching()).toBe(false);
  });

  it('stops retrying when the caller is live again', async () => {
    const s = watch('tab-1');
    s.stop.mockResolvedValue(FAILED);
    s.end();
    await afterGrace();
    s.goOn();
    await afterEverything();
    expect(s.stop).toHaveBeenCalledTimes(1);
    expect(s.fail).not.toHaveBeenCalled();
  });

  it('does not fail the runs of a caller that came back during the last stop', async () => {
    const s = watch('tab-1');
    s.stop.mockImplementation(async () => {
      if (s.stop.mock.calls.length === 4) s.goOn();
      return FAILED;
    });
    s.end();
    await afterEverything();
    expect(s.stop).toHaveBeenCalledTimes(4);
    expect(s.fail).not.toHaveBeenCalled();
  });

  it('skips the first stop when the runs ended during the grace period', async () => {
    const s = watch('tab-1');
    s.end();
    s.active.clear();
    await afterEverything();
    expect(s.stop).not.toHaveBeenCalled();
    expect(s.fail).not.toHaveBeenCalled();
  });

  it('retries session cleanup after the last run has settled', async () => {
    const s = watch('tab-1');
    s.stop.mockResolvedValueOnce(FAILED).mockResolvedValueOnce({
      stoppedRuns: 0,
      failedConversationIds: [],
    });
    s.end();
    await afterGrace();
    s.active.clear();
    await afterRetry(0);
    expect(s.stop.mock.calls).toEqual([['tab-1'], ['tab-1']]);

    s.end();
    await afterEverything();
    expect(s.stop).toHaveBeenCalledTimes(2);
    expect(s.fail).not.toHaveBeenCalled();
  });

  it('keeps one retry sequence when the caller ends again', async () => {
    const s = watch('tab-1');
    s.stop.mockResolvedValue(FAILED);
    s.end();
    await afterGrace();
    s.goOn();
    s.end();
    await afterEverything();
    expect(s.stop).toHaveBeenCalledTimes(5);
    expect(s.fail).toHaveBeenCalledTimes(1);
  });

  it('starts no retry after it is disposed', async () => {
    const s = watch('tab-1');
    s.stop.mockResolvedValue(FAILED);
    s.end();
    await afterGrace();
    s.dispose();
    await afterEverything();
    expect(s.stop).toHaveBeenCalledTimes(1);
  });
});
