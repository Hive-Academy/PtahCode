import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService } from '@ptah-extension/core';
import {
  CanvasRunningCapService,
  PENDING_TEXT_GRACE_MS,
  SETTING_READ_DEADLINE_MS,
  SETTING_RETRY_DELAYS_MS,
} from './canvas-running-cap.service';

type Reply = { success: boolean; data?: { success: boolean; value?: unknown } };

interface Deferred {
  resolve: (reply: Reply) => void;
  reject: (error: Error) => void;
}

describe('CanvasRunningCapService', () => {
  let pending: Deferred[];
  let call: jest.Mock;

  const stored = (value: unknown): Reply => ({
    success: true,
    data: { success: true, value },
  });

  /** Let the promise chains of the service run. */
  const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  const create = () => TestBed.inject(CanvasRunningCapService);

  beforeEach(() => {
    jest.useFakeTimers();
    pending = [];
    call = jest.fn(
      () =>
        new Promise<Reply>((resolve, reject) => {
          pending.push({ resolve, reject });
        }),
    );
    TestBed.configureTestingModule({
      providers: [{ provide: ClaudeRpcService, useValue: { call } }],
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('first read', () => {
    it('starts when the service is created and is not settled until it ends', async () => {
      const service = create();
      expect(call).toHaveBeenCalledTimes(1);
      expect(call).toHaveBeenCalledWith(
        'settings:get',
        { key: 'canvas.maxRunningSessions' },
        expect.objectContaining({ timeout: expect.any(Number) }),
      );
      expect(service.limit()).toBe(15);
      expect(service.settled()).toBe(false);

      pending[0].resolve(stored(6));
      await flush();
      expect(service.limit()).toBe(6);
      expect(service.settled()).toBe(true);
    });

    it('keeps 0, which means no limit', async () => {
      const service = create();
      pending[0].resolve(stored(0));
      await flush();
      expect(service.limit()).toBe(0);
      expect(service.settled()).toBe(true);
    });

    it.each([-3, 99, 2.5, '8', null, undefined])(
      'uses 15 for the stored value %p and settles',
      async (value) => {
        const service = create();
        pending[0].resolve(stored(value));
        await flush();
        expect(service.limit()).toBe(15);
        expect(service.settled()).toBe(true);
      },
    );

    it('settles with the default 15 when the read is refused', async () => {
      const service = create();
      pending[0].resolve({ success: false });
      await flush();
      expect(service.limit()).toBe(15);
      expect(service.settled()).toBe(true);
    });

    it('settles with the default 15 when the read never answers', async () => {
      const service = create();
      expect(service.settled()).toBe(false);
      jest.advanceTimersByTime(SETTING_READ_DEADLINE_MS - 1);
      await flush();
      expect(service.settled()).toBe(false);
      jest.advanceTimersByTime(1);
      await flush();
      expect(service.settled()).toBe(true);
      expect(service.limit()).toBe(15);
    });
  });

  describe('newest request wins', () => {
    it('drops an older answer that arrives after a newer one', async () => {
      const service = create();
      pending[0].resolve(stored(15));
      await flush();

      const older = service.refresh();
      const newer = service.refresh();
      expect(pending).toHaveLength(3);
      pending[2].resolve(stored(2));
      await newer;
      expect(service.limit()).toBe(2);

      pending[1].resolve(stored(40));
      await older;
      expect(service.limit()).toBe(2);
    });

    it('drops an older answer that arrives before a newer one', async () => {
      const service = create();
      pending[0].resolve(stored(15));
      await flush();

      const older = service.refresh();
      const newer = service.refresh();
      pending[1].resolve(stored(40));
      await older;
      expect(service.limit()).toBe(15);

      pending[2].resolve(stored(3));
      await newer;
      expect(service.limit()).toBe(3);
    });

    it('does not let an older failure schedule a retry or settle', async () => {
      const service = create();
      const older = service.refresh();
      const newer = service.refresh();
      pending[1].reject(new Error('offline'));
      await older;
      jest.advanceTimersByTime(SETTING_READ_DEADLINE_MS - 1);
      await flush();
      expect(call).toHaveBeenCalledTimes(3);
      expect(service.settled()).toBe(false);
      pending[2].resolve(stored(4));
      await newer;
      expect(service.limit()).toBe(4);
      expect(service.settled()).toBe(true);
    });
  });

  describe('retry after a failed read', () => {
    it('retries a rejected read after 2 s and applies the recovered value', async () => {
      const service = create();
      pending[0].reject(new Error('host starting'));
      await flush();
      expect(service.settled()).toBe(true);
      expect(service.limit()).toBe(15);
      expect(call).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(SETTING_RETRY_DELAYS_MS[0] - 1);
      expect(call).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(1);
      expect(call).toHaveBeenCalledTimes(2);
      pending[1].resolve(stored(1));
      await flush();
      expect(service.limit()).toBe(1);

      jest.advanceTimersByTime(60_000);
      expect(call).toHaveBeenCalledTimes(2);
    });

    it('stops after two retries and keeps the last known limit', async () => {
      const service = create();
      pending[0].resolve(stored(7));
      await flush();
      const refreshed = service.refresh();
      pending[1].reject(new Error('x'));
      await refreshed;

      jest.advanceTimersByTime(SETTING_RETRY_DELAYS_MS[0]);
      pending[2].resolve({ success: false });
      await flush();
      jest.advanceTimersByTime(SETTING_RETRY_DELAYS_MS[1]);
      expect(call).toHaveBeenCalledTimes(4);
      pending[3].reject(new Error('x'));
      await flush();

      jest.advanceTimersByTime(10 * 60_000);
      expect(call).toHaveBeenCalledTimes(4);
      expect(service.limit()).toBe(7);
    });

    it('retries a read that hit the deadline', async () => {
      const service = create();
      jest.advanceTimersByTime(SETTING_READ_DEADLINE_MS);
      await flush();
      expect(service.settled()).toBe(true);
      jest.advanceTimersByTime(SETTING_RETRY_DELAYS_MS[0]);
      expect(call).toHaveBeenCalledTimes(2);
      pending[1].resolve(stored(0));
      await flush();
      expect(service.limit()).toBe(0);
    });

    it('cancels a waiting retry when a newer refresh starts', async () => {
      const service = create();
      pending[0].reject(new Error('x'));
      await flush();
      const refreshed = service.refresh();
      expect(call).toHaveBeenCalledTimes(2);
      pending[1].resolve(stored(9));
      await refreshed;
      jest.advanceTimersByTime(SETTING_RETRY_DELAYS_MS[0] * 3);
      expect(call).toHaveBeenCalledTimes(2);
      expect(service.limit()).toBe(9);
    });

    it('does not retry a read that succeeded with an invalid value', async () => {
      const service = create();
      pending[0].resolve(stored('abc'));
      await flush();
      jest.advanceTimersByTime(60_000);
      expect(call).toHaveBeenCalledTimes(1);
      expect(service.limit()).toBe(15);
    });
  });

  describe('cleanup on destroy', () => {
    it('clears every timer when the service is destroyed during the first read', () => {
      create();
      expect(jest.getTimerCount()).toBeGreaterThan(0);
      TestBed.resetTestingModule();
      expect(jest.getTimerCount()).toBe(0);
    });

    it('clears a waiting retry and starts no retry after destroy', async () => {
      const service = create();
      pending[0].reject(new Error('x'));
      await flush();
      expect(service.settled()).toBe(true);
      // The retry timer is waiting.
      expect(jest.getTimerCount()).toBe(1);
      TestBed.resetTestingModule();
      expect(jest.getTimerCount()).toBe(0);
      jest.advanceTimersByTime(10 * 60_000);
      expect(call).toHaveBeenCalledTimes(1);
    });

    it('ignores an answer that arrives after destroy', async () => {
      const service = create();
      TestBed.resetTestingModule();
      pending[0].resolve(stored(2));
      await flush();
      expect(service.limit()).toBe(15);
      expect(jest.getTimerCount()).toBe(0);
      expect(call).toHaveBeenCalledTimes(1);
    });

    it('starts no new read after destroy', async () => {
      const service = create();
      TestBed.resetTestingModule();
      await service.refresh();
      expect(call).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('clears the deadline timer of a read that a newer read replaces', async () => {
      const service = create();
      pending[0].resolve(stored(5));
      await flush();
      expect(jest.getTimerCount()).toBe(0);
      const older = service.refresh();
      expect(jest.getTimerCount()).toBe(1);
      const newer = service.refresh();
      // One deadline timer remains: the one of the newest read.
      expect(jest.getTimerCount()).toBe(1);
      pending[2].resolve(stored(6));
      await newer;
      await older;
      expect(jest.getTimerCount()).toBe(0);
    });

    it('leaves no timer after a read that ends with an answer', async () => {
      create();
      pending[0].resolve(stored(5));
      await flush();
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe('the 3 s block of the first read', () => {
    it('is not extended by repeated refresh calls', async () => {
      const service = create();
      jest.advanceTimersByTime(SETTING_READ_DEADLINE_MS - 1000);
      void service.refresh();
      jest.advanceTimersByTime(500);
      void service.refresh();
      jest.advanceTimersByTime(499);
      expect(service.settled()).toBe(false);
      jest.advanceTimersByTime(1);
      await flush();
      expect(service.settled()).toBe(true);
      expect(service.limit()).toBe(15);
    });

    it('ends at the 3 s mark even when only a newer, unanswered read is open', async () => {
      const service = create();
      jest.advanceTimersByTime(2900);
      void service.refreshOnActivation();
      jest.advanceTimersByTime(100);
      await flush();
      expect(service.settled()).toBe(true);
    });
  });

  describe('first canvas mount', () => {
    it('joins the open first read and sends one request', async () => {
      const service = create();
      const activation = service.refreshOnActivation();
      expect(call).toHaveBeenCalledTimes(1);
      pending[0].resolve(stored(4));
      await activation;
      expect(service.limit()).toBe(4);
      expect(service.settled()).toBe(true);
    });

    it('reads again on a later activation', async () => {
      const service = create();
      pending[0].resolve(stored(4));
      await flush();
      const activation = service.refreshOnActivation();
      expect(call).toHaveBeenCalledTimes(2);
      pending[1].resolve(stored(8));
      await activation;
      expect(service.limit()).toBe(8);
    });

    it('reads again when the first read has ended without an answer', async () => {
      const service = create();
      jest.advanceTimersByTime(SETTING_READ_DEADLINE_MS);
      await flush();
      const activation = service.refreshOnActivation();
      expect(call).toHaveBeenCalledTimes(2);
      pending[1].resolve(stored(3));
      await activation;
      expect(service.limit()).toBe(3);
    });
  });

  describe('delay of the passive text', () => {
    it('is false at first and true after 250 ms of an open first read', () => {
      const service = create();
      expect(service.graceElapsed()).toBe(false);
      jest.advanceTimersByTime(PENDING_TEXT_GRACE_MS - 1);
      expect(service.graceElapsed()).toBe(false);
      jest.advanceTimersByTime(1);
      expect(service.graceElapsed()).toBe(true);
    });

    it('never turns true for a reply that arrives before 250 ms', async () => {
      const service = create();
      jest.advanceTimersByTime(PENDING_TEXT_GRACE_MS - 1);
      pending[0].resolve(stored(6));
      await flush();
      expect(service.settled()).toBe(true);
      jest.advanceTimersByTime(PENDING_TEXT_GRACE_MS * 4);
      expect(service.graceElapsed()).toBe(false);
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  it('behaves the same for a remote canvas whose host refuses the read', async () => {
    const service = create();
    // A remote host that does not allow the read answers with an error.
    pending[0].resolve({ success: false });
    await flush();
    expect(service.settled()).toBe(true);
    expect(service.limit()).toBe(15);
    // The retries stay bounded.
    for (const delay of SETTING_RETRY_DELAYS_MS) {
      jest.advanceTimersByTime(delay);
      pending[pending.length - 1].resolve({ success: false });
      await flush();
    }
    jest.advanceTimersByTime(10 * 60_000);
    expect(call).toHaveBeenCalledTimes(1 + SETTING_RETRY_DELAYS_MS.length);
    expect(service.limit()).toBe(15);
  });
});
