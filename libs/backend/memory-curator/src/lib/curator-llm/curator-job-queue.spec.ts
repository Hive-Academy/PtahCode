/**
 * `CuratorJobQueue` — one slot, three classes, cooperative slices
 * (TASK_2026_376 F4, TASK_2026_2584).
 */
import {
  CURATOR_BACKGROUND_QUEUE_LIMIT,
  CURATOR_QUEUE_CEILING_MS,
  CURATOR_QUEUE_WAIT_CEILING_MS,
  CURATOR_SLICE_MS,
  CuratorJobQueue,
  CuratorPassAbortedError,
  CuratorQueueClosedError,
  CuratorQueueFullError,
  CuratorQueueWaitTimeoutError,
  type CuratorTurn,
  type CuratorTurnStats,
} from './curator-job-queue';

function deferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Advance the fake clock and let every ready continuation run. */
function tick(ms = 0): Promise<void> {
  return jest.advanceTimersByTimeAsync(ms);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Settle to the error (or the value) without failing the test on a rejection. */
function outcome<T>(promise: Promise<T>): Promise<unknown> {
  return promise.then(
    (value) => value,
    (error: unknown) => error,
  );
}

/** A pass of `windows` windows; each window is one timer wait of `windowMs`. */
function windowedJob(
  log: string[],
  name: string,
  windows: number,
  windowMs = 30_000,
): (turn: CuratorTurn) => Promise<string> {
  return async (turn) => {
    for (let window = 1; window <= windows; window++) {
      await turn.yieldIfDue();
      log.push(`${name}${window}`);
      await sleep(windowMs);
    }
    return name;
  };
}

describe('CuratorJobQueue', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('single slot', () => {
    it('runs one job at a time, in submission order', async () => {
      const queue = new CuratorJobQueue();
      const order: string[] = [];
      const first = deferred();
      const second = deferred();

      const a = queue.run(async () => {
        order.push('a:start');
        await first.promise;
        order.push('a:end');
        return 'a';
      });
      const b = queue.run(async () => {
        order.push('b:start');
        await second.promise;
        order.push('b:end');
        return 'b';
      });

      await tick();
      // The whole point: b has not started while a is still running.
      expect(order).toEqual(['a:start']);

      first.resolve();
      await a;
      await tick();
      expect(order).toEqual(['a:start', 'a:end', 'b:start']);

      second.resolve();
      await expect(b).resolves.toBe('b');
      expect(order).toEqual(['a:start', 'a:end', 'b:start', 'b:end']);
    });

    it('never lets two jobs overlap, whatever the mix of classes', async () => {
      const queue = new CuratorJobQueue();
      let active = 0;
      let peak = 0;
      const job = async (turn: CuratorTurn): Promise<void> => {
        for (let window = 0; window < 3; window++) {
          await turn.yieldIfDue();
          active++;
          peak = Math.max(peak, active);
          await sleep(30_000);
          active--;
        }
      };
      const runs = [
        queue.run(job, { priority: 'background' }),
        queue.run(job, { priority: 'user' }),
        queue.run(job, { priority: 'close-out' }),
        queue.run(job, { priority: 'background' }),
      ];
      await tick(1_000_000);
      await Promise.all(runs);
      expect(peak).toBe(1);
      expect(queue.pending).toBe(0);
    });

    it('a failed job never takes down the queue', async () => {
      const queue = new CuratorJobQueue();

      const failing = queue.run(() =>
        Promise.reject(new Error('curate blew up')),
      );
      const following = queue.run(() => Promise.resolve('still ran'));

      await expect(failing).rejects.toThrow('curate blew up');
      await expect(following).resolves.toBe('still ran');
    });

    it('a job that throws synchronously gets its error and frees the slot', async () => {
      const queue = new CuratorJobQueue();

      const throwing = queue.run((): Promise<string> => {
        throw new Error('sync boom');
      });
      const following = queue.run(() => Promise.resolve('still ran'));

      await expect(throwing).rejects.toThrow('sync boom');
      await expect(following).resolves.toBe('still ran');
      expect(queue.pending).toBe(0);
    });

    it('reports the passes it is holding', async () => {
      const queue = new CuratorJobQueue();
      const gate = deferred();

      const a = queue.run(() => gate.promise);
      const b = queue.run(() => Promise.resolve());
      expect(queue.pending).toBe(2);
      expect(queue.waiting).toBe(1);

      gate.resolve();
      await Promise.all([a, b]);
      expect(queue.pending).toBe(0);
      expect(queue.waiting).toBe(0);
    });
  });

  describe('priority order', () => {
    it('serves user first, then close-out, then background', async () => {
      const queue = new CuratorJobQueue();
      const blocker = deferred();
      const order: string[] = [];
      const quick = (name: string) => async (): Promise<string> => {
        order.push(name);
        return name;
      };

      const first = queue.run(() => blocker.promise);
      const background = queue.run(quick('background'), {
        priority: 'background',
      });
      const closeOut = queue.run(quick('close-out'), {
        priority: 'close-out',
      });
      const user = queue.run(quick('user'), { priority: 'user' });

      blocker.resolve();
      await Promise.all([first, background, closeOut, user]);
      expect(order).toEqual(['user', 'close-out', 'background']);
    });

    it('keeps submission order inside one class', async () => {
      const queue = new CuratorJobQueue();
      const blocker = deferred();
      const order: string[] = [];
      const quick = (name: string) => async (): Promise<void> => {
        order.push(name);
      };

      const runs = [
        queue.run(() => blocker.promise, { priority: 'close-out' }),
        queue.run(quick('one'), { priority: 'close-out' }),
        queue.run(quick('two'), { priority: 'close-out' }),
        queue.run(quick('three'), { priority: 'close-out' }),
      ];
      blocker.resolve();
      await Promise.all(runs);
      expect(order).toEqual(['one', 'two', 'three']);
    });
  });

  describe('round robin', () => {
    it('yields after the slice so a waiting pass gets a first turn', async () => {
      const queue = new CuratorJobQueue();
      const log: string[] = [];

      const a = queue.run(windowedJob(log, 'a', 3));
      const b = queue.run(windowedJob(log, 'b', 3));
      const c = queue.run(windowedJob(log, 'c', 1));

      await tick(1_000_000);
      await Promise.all([a, b, c]);

      // a spends one slice (two windows) and re-enters at the tail; b does the
      // same, so c gets its first turn before a's third window. Windows of one
      // job stay in order.
      expect(log).toEqual(['a1', 'a2', 'b1', 'b2', 'c1', 'a3', 'b3']);
    });

    it('does not run a window or a job twice across yields', async () => {
      const queue = new CuratorJobQueue({ sliceMs: 30_000 });
      const invocations: Record<string, number> = {};
      const windowsSeen: Record<string, number[]> = {};
      const job =
        (name: string) =>
        async (turn: CuratorTurn): Promise<string> => {
          invocations[name] = (invocations[name] ?? 0) + 1;
          windowsSeen[name] = [];
          for (let window = 1; window <= 4; window++) {
            await turn.yieldIfDue();
            windowsSeen[name].push(window);
            await sleep(30_000);
          }
          return name;
        };

      const runs = ['a', 'b', 'c', 'd'].map((name) => queue.run(job(name)));
      await tick(2_000_000);
      await expect(Promise.all(runs)).resolves.toEqual(['a', 'b', 'c', 'd']);

      expect(invocations).toEqual({ a: 1, b: 1, c: 1, d: 1 });
      for (const name of ['a', 'b', 'c', 'd']) {
        expect(windowsSeen[name]).toEqual([1, 2, 3, 4]);
      }
    });

    it('does not yield when nobody waits', async () => {
      const queue = new CuratorJobQueue();
      const answers: boolean[] = [];

      const run = queue.run(async (turn) => {
        await sleep(CURATOR_SLICE_MS * 2);
        answers.push(await turn.yieldIfDue());
        return turn.stats().slices;
      });
      await tick(CURATOR_SLICE_MS * 2);

      await expect(run).resolves.toBe(1);
      expect(answers).toEqual([false]);
    });

    it('does not yield before the slice is spent', async () => {
      const queue = new CuratorJobQueue();
      const answers: boolean[] = [];

      const a = queue.run(async (turn) => {
        await sleep(CURATOR_SLICE_MS - 1);
        answers.push(await turn.yieldIfDue());
        await sleep(1);
        answers.push(await turn.yieldIfDue());
      });
      const b = queue.run(() => Promise.resolve());
      await tick(CURATOR_SLICE_MS);
      await Promise.all([a, b]);

      expect(answers).toEqual([false, true]);
    });

    it('does not yield to a lower class', async () => {
      const queue = new CuratorJobQueue();
      const answers: boolean[] = [];
      const order: string[] = [];

      const closeOut = queue.run(
        async (turn) => {
          await sleep(CURATOR_SLICE_MS);
          answers.push(await turn.yieldIfDue());
          order.push('close-out done');
        },
        { priority: 'close-out' },
      );
      const background = queue.run(async () => {
        order.push('background');
      });
      await tick(CURATOR_SLICE_MS);
      await Promise.all([closeOut, background]);

      expect(answers).toEqual([false]);
      expect(order).toEqual(['close-out done', 'background']);
    });

    it('yields to a higher class', async () => {
      const queue = new CuratorJobQueue();
      const answers: boolean[] = [];
      const order: string[] = [];

      const background = queue.run(async (turn) => {
        order.push('background first slice');
        await sleep(CURATOR_SLICE_MS);
        answers.push(await turn.yieldIfDue());
        order.push('background second slice');
      });
      const user = queue.run(
        async () => {
          order.push('user');
        },
        { priority: 'user' },
      );
      await tick(CURATOR_SLICE_MS);
      await Promise.all([background, user]);

      // The user pass arrived while the background pass held the slot; it
      // takes its turn at the first checkpoint after the slice.
      expect(answers).toEqual([true]);
      expect(order).toEqual([
        'background first slice',
        'user',
        'background second slice',
      ]);
    });
  });

  describe('ceilings', () => {
    it('ships bounded ceilings per class', () => {
      expect(CURATOR_QUEUE_WAIT_CEILING_MS).toBe(180_000);
      expect(CURATOR_QUEUE_CEILING_MS).toEqual({
        user: 180_000,
        'close-out': 600_000,
        background: 1_200_000,
      });
    });

    it('rejects a user pass that never gets its turn within 180 s', async () => {
      // TASK_2026_376 R1, logic finding 3. `memory:runNow` calls `curate()` with
      // no signal, so an unbounded wait is a spinner the code cannot end.
      const queue = new CuratorJobQueue();
      const blocker = deferred();
      const ran: string[] = [];

      const first = queue.run(async () => {
        ran.push('first');
        await blocker.promise;
        return 'first';
      });
      const second = queue.run(
        async () => {
          ran.push('second');
          return 'second';
        },
        { priority: 'user' },
      );
      const rejection = outcome(second);

      await tick(179_999);
      expect(queue.pending).toBe(2);
      await tick(1);
      const error = await rejection;
      expect(error).toBeInstanceOf(CuratorQueueWaitTimeoutError);
      expect((error as CuratorQueueWaitTimeoutError).waitedMs).toBe(180_000);
      expect(queue.pending).toBe(1);

      // The queue is NOT broken and the running pass is untouched.
      blocker.resolve();
      await expect(first).resolves.toBe('first');
      await tick();
      // The abandoned job is never invoked, even once its turn would come.
      expect(ran).toEqual(['first']);
      expect(queue.pending).toBe(0);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('lets a background pass wait past 180 s and drops it at 1200 s', async () => {
      const queue = new CuratorJobQueue();
      const blocker = deferred();
      const job = jest.fn(() => Promise.resolve('never'));

      const first = queue.run(() => blocker.promise);
      const waiter = queue.run(job);
      const rejection = outcome(waiter);

      await tick(180_000);
      expect(queue.pending).toBe(2);
      await tick(1_019_999);
      expect(queue.pending).toBe(2);
      await tick(1);
      const error = await rejection;
      expect(error).toBeInstanceOf(CuratorQueueWaitTimeoutError);
      expect((error as CuratorQueueWaitTimeoutError).waitedMs).toBe(1_200_000);
      expect(job).not.toHaveBeenCalled();

      blocker.resolve();
      await first;
      expect(queue.pending).toBe(0);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('drops a close-out pass at 600 s', async () => {
      const queue = new CuratorJobQueue();
      const blocker = deferred();

      const first = queue.run(() => blocker.promise);
      const waiter = queue.run(() => Promise.resolve(), {
        priority: 'close-out',
      });
      const rejection = outcome(waiter);

      await tick(599_999);
      expect(queue.pending).toBe(2);
      await tick(1);
      await expect(rejection).resolves.toBeInstanceOf(
        CuratorQueueWaitTimeoutError,
      );

      blocker.resolve();
      await first;
    });

    it('lets a later pass run normally after an abandoned one', async () => {
      // The ceiling is per waiter, so a pass submitted after the congestion
      // cleared gets its own full allowance and must not inherit the loser's.
      const queue = new CuratorJobQueue({ waitCeilingMs: 1000 });
      const blocker = deferred();

      const first = queue.run(() => blocker.promise);
      const abandoned = queue.run(() => Promise.resolve('never'));
      const rejection = outcome(abandoned);

      await tick(1001);
      await expect(rejection).resolves.toBeInstanceOf(
        CuratorQueueWaitTimeoutError,
      );

      blocker.resolve();
      await first;
      const third = queue.run(() => Promise.resolve('third'));
      await expect(third).resolves.toBe('third');
    });

    it('never drops a pass that is running or that waits for a re-grant', async () => {
      const queue = new CuratorJobQueue({ waitCeilingMs: 1000, sliceMs: 500 });
      const log: string[] = [];

      // a starts at once, so its first-turn timer is gone. It yields to the
      // user pass at 600 ms and then waits 5 s for its re-grant, five times
      // the ceiling.
      const a = queue.run(windowedJob(log, 'a', 3, 600), {
        priority: 'background',
      });
      const user = queue.run(
        async () => {
          await sleep(5000);
          return 'user';
        },
        { priority: 'user' },
      );
      await tick(20_000);

      await expect(a).resolves.toBe('a');
      await expect(user).resolves.toBe('user');
      expect(log).toEqual(['a1', 'a2', 'a3']);
    });

    it('rejects a pass past its deadline when the slot frees before its timer fires', async () => {
      const queue = new CuratorJobQueue({ waitCeilingMs: 1000 });
      const blocker = deferred();
      const job = jest.fn(() => Promise.resolve('never'));

      const first = queue.run(() => blocker.promise);
      const rejection = outcome(queue.run(job));

      // The clock passes the deadline without running timers, as when the
      // timer callback is queued behind the task that frees the slot.
      jest.setSystemTime(Date.now() + 1001);
      blocker.resolve();
      await first;

      const error = await rejection;
      expect(error).toBeInstanceOf(CuratorQueueWaitTimeoutError);
      expect((error as CuratorQueueWaitTimeoutError).waitedMs).toBe(1000);
      expect(job).not.toHaveBeenCalled();
      expect(queue.pending).toBe(0);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('still resumes a yielded pass that is past the same age', async () => {
      const queue = new CuratorJobQueue({ waitCeilingMs: 1000, sliceMs: 500 });
      const log: string[] = [];
      const gate = deferred();

      const a = queue.run(windowedJob(log, 'a', 2, 600), {
        priority: 'background',
      });
      const b = queue.run(
        async () => {
          await gate.promise;
          return 'b';
        },
        { priority: 'background' },
      );
      // a runs window 1, then yields to b, which holds the slot on the gate.
      await tick(600);
      expect(queue.pending).toBe(2);

      jest.setSystemTime(Date.now() + 5000);
      gate.resolve();

      await expect(b).resolves.toBe('b');
      await tick(2000);
      await expect(a).resolves.toBe('a');
      expect(log).toEqual(['a1', 'a2']);
    });

    it('never rejects a pass that gets its turn inside the ceiling', async () => {
      const queue = new CuratorJobQueue({ waitCeilingMs: 1000 });
      const blocker = deferred();
      const first = queue.run(() => blocker.promise);
      const second = queue.run(() => Promise.resolve('second'));

      await tick(500);
      blocker.resolve();
      await first;
      await expect(second).resolves.toBe('second');
      // The cancelled ceiling must not fire after the job started.
      await tick(5000);
      await expect(second).resolves.toBe('second');
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe('depth cap', () => {
    it('refuses the background pass that finds the waiting room full', async () => {
      const queue = new CuratorJobQueue();
      const blocker = deferred();
      const first = queue.run(() => blocker.promise);
      const waiters = Array.from(
        { length: CURATOR_BACKGROUND_QUEUE_LIMIT },
        () => queue.run(() => Promise.resolve('ok')),
      );
      expect(queue.waiting).toBe(CURATOR_BACKGROUND_QUEUE_LIMIT);

      const job = jest.fn(() => Promise.resolve('never'));
      const refused = queue.run(job);
      const error = await outcome(refused);

      expect(error).toBeInstanceOf(CuratorQueueFullError);
      expect(error).toBeInstanceOf(CuratorQueueWaitTimeoutError);
      expect((error as CuratorQueueFullError).limit).toBe(
        CURATOR_BACKGROUND_QUEUE_LIMIT,
      );
      expect(job).not.toHaveBeenCalled();
      expect(queue.pending).toBe(CURATOR_BACKGROUND_QUEUE_LIMIT + 1);

      blocker.resolve();
      await Promise.all([first, ...waiters]);
      expect(queue.pending).toBe(0);
    });

    it('still accepts user and close-out passes when full', async () => {
      const queue = new CuratorJobQueue({ backgroundLimit: 2 });
      const blocker = deferred();
      const order: string[] = [];
      const quick = (name: string) => async (): Promise<void> => {
        order.push(name);
      };

      const first = queue.run(() => blocker.promise);
      const b1 = queue.run(quick('b1'));
      const b2 = queue.run(quick('b2'));
      const refused = outcome(queue.run(quick('b3')));
      const user = queue.run(quick('user'), { priority: 'user' });
      const closeOut = queue.run(quick('close-out'), {
        priority: 'close-out',
      });

      await expect(refused).resolves.toBeInstanceOf(CuratorQueueFullError);
      blocker.resolve();
      await Promise.all([first, b1, b2, user, closeOut]);
      expect(order).toEqual(['user', 'close-out', 'b1', 'b2']);
    });

    it('does not count a pass that already started', async () => {
      const queue = new CuratorJobQueue({ backgroundLimit: 1 });
      const blocker = deferred();

      const first = queue.run(() => blocker.promise);
      const second = queue.run(() => Promise.resolve('second'));
      blocker.resolve();
      await first;
      await expect(second).resolves.toBe('second');
    });
  });

  describe('promote', () => {
    it('moves a waiting background pass ahead of its class', async () => {
      const queue = new CuratorJobQueue();
      const blocker = deferred();
      const order: string[] = [];
      const quick = (name: string) => async (): Promise<void> => {
        order.push(name);
      };

      const first = queue.run(() => blocker.promise);
      const x = queue.run(quick('x'), { key: 'x' });
      const y = queue.run(quick('y'), { key: 'y' });

      expect(queue.promote('y', 'user')).toBe(true);
      blocker.resolve();
      await Promise.all([first, x, y]);
      expect(order).toEqual(['y', 'x']);
    });

    it('gives a yielded pass the next re-entry at the promoted class', async () => {
      const queue = new CuratorJobQueue();
      const log: string[] = [];

      const a = queue.run(windowedJob(log, 'a', 4), { key: 'a' });
      const b = queue.run(windowedJob(log, 'b', 1));
      const c = queue.run(windowedJob(log, 'c', 1));

      // a yields at 60 s; b runs 60-90 s. Promote a while it waits.
      await tick(CURATOR_SLICE_MS + 1);
      expect(log).toEqual(['a1', 'a2', 'b1']);
      expect(queue.promote('a', 'user')).toBe(true);

      await tick(1_000_000);
      await Promise.all([a, b, c]);
      expect(log).toEqual(['a1', 'a2', 'b1', 'a3', 'a4', 'c1']);
    });

    it('re-enters a parked pass at the promoted class', async () => {
      const queue = new CuratorJobQueue();
      const gate = deferred<string>();
      const holder = deferred();
      const order: string[] = [];

      const a = queue.run(
        async (turn) => {
          order.push('a parks');
          const value = await turn.parkWhile(gate.promise);
          order.push(`a resumes ${value}`);
        },
        { key: 'a' },
      );
      const b = queue.run(async () => {
        order.push('b holds');
        await holder.promise;
      });
      const c = queue.run(async () => {
        order.push('c');
      });

      await tick();
      expect(order).toEqual(['a parks', 'b holds']);
      expect(queue.promote('a', 'user')).toBe(true);
      gate.resolve('open');
      await tick();
      // b still holds the slot; nothing preempts it.
      expect(order).toEqual(['a parks', 'b holds']);

      holder.resolve();
      await Promise.all([a, b, c]);
      expect(order).toEqual(['a parks', 'b holds', 'a resumes open', 'c']);
    });

    it('never lowers a class', async () => {
      const queue = new CuratorJobQueue();
      const blocker = deferred();
      const order: string[] = [];
      const quick = (name: string) => async (): Promise<void> => {
        order.push(name);
      };

      const first = queue.run(() => blocker.promise);
      const x = queue.run(quick('x'));
      const u = queue.run(quick('u'), { key: 'u', priority: 'user' });

      expect(queue.promote('u', 'background')).toBe(true);
      blocker.resolve();
      await Promise.all([first, x, u]);
      expect(order).toEqual(['u', 'x']);
    });

    it('returns false for an unknown key and for a settled pass', async () => {
      const queue = new CuratorJobQueue();
      expect(queue.promote('nothing', 'user')).toBe(false);

      await queue.run(() => Promise.resolve(), { key: 'done' });
      expect(queue.promote('done', 'user')).toBe(false);
    });

    it('returns true for the running pass and applies the class at its next re-entry', async () => {
      const queue = new CuratorJobQueue();
      const gate = deferred();
      let seen: CuratorTurnStats | null = null;

      const a = queue.run(
        async (turn) => {
          await gate.promise;
          seen = turn.stats();
        },
        { key: 'a' },
      );
      expect(queue.promote('a', 'close-out')).toBe(true);
      gate.resolve();
      await a;
      expect(seen).not.toBeNull();
      expect((seen as unknown as CuratorTurnStats).priority).toBe('close-out');
    });

    it('gives a promoted waiting pass a fresh window of the new class', async () => {
      const queue = new CuratorJobQueue();
      const blocker = deferred();

      const first = queue.run(() => blocker.promise);
      const waiter = queue.run(() => Promise.resolve(), {
        key: 'w',
        priority: 'close-out',
      });
      const rejection = outcome(waiter);

      // close-out deadline: 600 s. Promoted at 500 s, a user window ends at 680 s.
      await tick(500_000);
      expect(queue.promote('w', 'user')).toBe(true);
      await tick(179_999);
      expect(queue.pending).toBe(2);
      await tick(1);
      const error = await rejection;
      expect(error).toBeInstanceOf(CuratorQueueWaitTimeoutError);
      expect((error as CuratorQueueWaitTimeoutError).waitedMs).toBe(680_000);

      blocker.resolve();
      await first;
    });

    it('times a background pass promoted to user out one user ceiling after the promotion', async () => {
      const queue = new CuratorJobQueue();
      const blocker = deferred();

      const first = queue.run(() => blocker.promise);
      const waiter = queue.run(() => Promise.resolve(), { key: 'w' });
      const rejection = outcome(waiter);

      // The background deadline would be 1200 s; the user must not wait for it.
      await tick(10_000);
      expect(queue.promote('w', 'user')).toBe(true);
      await tick(CURATOR_QUEUE_CEILING_MS.user - 1);
      expect(queue.pending).toBe(2);
      await tick(1);
      const error = await rejection;
      expect(error).toBeInstanceOf(CuratorQueueWaitTimeoutError);
      expect((error as CuratorQueueWaitTimeoutError).waitedMs).toBe(
        10_000 + CURATOR_QUEUE_CEILING_MS.user,
      );
      expect(queue.pending).toBe(1);

      blocker.resolve();
      await first;
    });

    it('does not drop a pass at once that was promoted after a long background wait', async () => {
      const queue = new CuratorJobQueue();
      const blocker = deferred();

      const first = queue.run(() => blocker.promise);
      const waiter = queue.run(() => Promise.resolve(), { key: 'w' });
      const rejection = outcome(waiter);

      // 600 s in, a user ceiling counted from submission would be long past.
      await tick(600_000);
      expect(queue.promote('w', 'user')).toBe(true);
      await tick(0);
      expect(queue.pending).toBe(2);
      await tick(CURATOR_QUEUE_CEILING_MS.user - 1);
      expect(queue.pending).toBe(2);
      await tick(1);
      await expect(rejection).resolves.toBeInstanceOf(
        CuratorQueueWaitTimeoutError,
      );
      expect(queue.pending).toBe(1);

      blocker.resolve();
      await first;
    });
  });

  describe('parkWhile', () => {
    it('frees the slot while parked and returns the gate value', async () => {
      const queue = new CuratorJobQueue();
      const gate = deferred<string>();
      const order: string[] = [];

      const a = queue.run(async (turn) => {
        order.push('a before');
        const value = await turn.parkWhile(gate.promise);
        order.push(`a after ${value}`);
        return value;
      });
      const b = queue.run(async () => {
        order.push('b ran');
        return 'b';
      });

      await tick();
      // The slot was free while a waited for the gate.
      expect(order).toEqual(['a before', 'b ran']);
      await b;
      // A parked entry is still registered and counts as waiting.
      expect(queue.pending).toBe(1);
      expect(queue.waiting).toBe(1);

      gate.resolve('open');
      await expect(a).resolves.toBe('open');
      expect(order).toEqual(['a before', 'b ran', 'a after open']);
      expect(queue.pending).toBe(0);
    });

    it('re-enters at the tail of its class once the gate opens', async () => {
      const queue = new CuratorJobQueue();
      const gate = deferred();
      const holder = deferred();
      const order: string[] = [];

      const a = queue.run(async (turn) => {
        await turn.parkWhile(gate.promise);
        order.push('a');
      });
      const b = queue.run(async () => {
        await holder.promise;
        order.push('b');
      });
      await tick();
      const c = queue.run(async () => {
        order.push('c');
      });
      gate.resolve();
      await tick();
      holder.resolve();
      await Promise.all([a, b, c]);

      // The gate opened after c was submitted, so a is behind c.
      expect(order).toEqual(['b', 'c', 'a']);
    });

    it('rethrows a rejecting gate only after the slot is granted again', async () => {
      const queue = new CuratorJobQueue();
      const gate = deferred<string>();
      const holder = deferred();
      const order: string[] = [];

      const a = queue.run(async (turn) => {
        try {
          await turn.parkWhile(gate.promise);
        } catch (error: unknown) {
          order.push(`a caught ${(error as Error).message}`);
          throw error;
        }
      });
      const b = queue.run(async () => {
        order.push('b holds');
        await holder.promise;
        order.push('b done');
      });
      const aOutcome = outcome(a);

      await tick();
      gate.reject(new Error('gate failed'));
      await tick();
      // b has the slot; a must not run its handler outside the slot.
      expect(order).toEqual(['b holds']);

      holder.resolve();
      await b;
      const error = await aOutcome;
      expect((error as Error).message).toBe('gate failed');
      expect(order).toEqual(['b holds', 'b done', 'a caught gate failed']);
      expect(queue.pending).toBe(0);
    });
  });

  describe('caller abort while a pass waits', () => {
    it('removes a pass that has not started and never calls its job', async () => {
      const queue = new CuratorJobQueue();
      const blocker = deferred();
      const controller = new AbortController();
      const job = jest.fn(() => Promise.resolve('never'));

      const running = queue.run(() => blocker.promise);
      const waiting = outcome(queue.run(job, { signal: controller.signal }));
      controller.abort();

      await expect(waiting).resolves.toBeInstanceOf(CuratorPassAbortedError);
      expect(queue.pending).toBe(1);
      expect(jest.getTimerCount()).toBe(0);
      blocker.resolve();
      await running;
      expect(job).not.toHaveBeenCalled();
    });

    it('ends a yielded pass at once while another pass holds the slot', async () => {
      const queue = new CuratorJobQueue();
      const controller = new AbortController();
      const other = deferred();
      const log: string[] = [];

      const yielding = outcome(
        queue.run(
          async (turn) => {
            log.push('a-start');
            await sleep(CURATOR_SLICE_MS + 1);
            await turn.yieldIfDue();
            log.push('a-resumed');
            return 'a';
          },
          { signal: controller.signal },
        ),
      );
      await tick(0);
      const second = queue.run(async () => {
        log.push('b-start');
        await other.promise;
        return 'b';
      });
      await tick(CURATOR_SLICE_MS + 1);
      // `b` holds the slot; `a` waits in the line for a re-grant.
      expect(log).toEqual(['a-start', 'b-start']);

      controller.abort();
      await expect(yielding).resolves.toBeInstanceOf(CuratorPassAbortedError);
      expect(log).not.toContain('a-resumed');
      expect(queue.pending).toBe(1);

      other.resolve();
      await second;
      await tick();
      expect(queue.pending).toBe(0);
    });

    it('ends a parked pass at once, and a late gate does not bring it back', async () => {
      const queue = new CuratorJobQueue();
      const controller = new AbortController();
      const gate = deferred<string>();
      const other = deferred();

      const parked = outcome(
        queue.run((turn) => turn.parkWhile(gate.promise), {
          signal: controller.signal,
        }),
      );
      await tick(0);
      const second = queue.run(() => other.promise);
      await tick(0);

      controller.abort();
      await expect(parked).resolves.toBeInstanceOf(CuratorPassAbortedError);

      gate.resolve('late');
      await tick();
      other.resolve();
      await second;
      await tick();
      expect(queue.pending).toBe(0);
    });

    it('rejects a signal that is already aborted without calling the job', async () => {
      const queue = new CuratorJobQueue();
      const controller = new AbortController();
      controller.abort();
      const job = jest.fn(() => Promise.resolve('never'));

      await expect(
        queue.run(job, { signal: controller.signal }),
      ).rejects.toBeInstanceOf(CuratorPassAbortedError);
      expect(job).not.toHaveBeenCalled();
      expect(queue.pending).toBe(0);
    });

    it('does not queue a running pass for another turn after its caller aborted', async () => {
      const queue = new CuratorJobQueue();
      const controller = new AbortController();
      const other = deferred();

      const first = outcome(
        queue.run(
          async (turn) => {
            await sleep(CURATOR_SLICE_MS + 1);
            controller.abort();
            return turn.yieldIfDue();
          },
          { signal: controller.signal },
        ),
      );
      await tick(0);
      const second = queue.run(() => other.promise);
      await tick(CURATOR_SLICE_MS + 1);

      await expect(first).resolves.toBeInstanceOf(CuratorPassAbortedError);
      expect(queue.pending).toBe(1);
      other.resolve();
      await second;
    });

    it('does not park a running pass after its caller aborted', async () => {
      const queue = new CuratorJobQueue();
      const controller = new AbortController();
      const gate = deferred<string>();

      const first = outcome(
        queue.run(
          async (turn) => {
            controller.abort();
            return turn.parkWhile(gate.promise);
          },
          { signal: controller.signal },
        ),
      );

      await expect(first).resolves.toBeInstanceOf(CuratorPassAbortedError);
      gate.resolve('late');
      await tick();
      expect(queue.pending).toBe(0);
    });

    it('leaves a running pass to its own signal handling', async () => {
      const queue = new CuratorJobQueue();
      const controller = new AbortController();
      const release = deferred();

      const running = queue.run(
        async () => {
          await release.promise;
          return 'done';
        },
        { signal: controller.signal },
      );
      await tick(0);
      controller.abort();
      release.resolve();

      await expect(running).resolves.toBe('done');
    });
  });

  describe('cancelAll', () => {
    it('counts every cancelAll call in generation, so a wait outside the queue can tell that the queue was cancelled', () => {
      const queue = new CuratorJobQueue();
      expect(queue.generation).toBe(0);

      queue.cancelAll();
      expect(queue.generation).toBe(1);

      // Even with nothing to cancel, a later wait sees that a stop happened.
      queue.cancelAll();
      expect(queue.generation).toBe(2);
    });

    it('rejects waiting passes that never started and never calls their job', async () => {
      const queue = new CuratorJobQueue();
      const blocker = deferred();
      const job = jest.fn(() => Promise.resolve('never'));

      const running = queue.run(() => blocker.promise);
      const waiting = outcome(queue.run(job));

      queue.cancelAll();
      await expect(waiting).resolves.toBeInstanceOf(CuratorQueueClosedError);
      expect(queue.pending).toBe(1);
      expect(jest.getTimerCount()).toBe(0);

      blocker.resolve();
      await running;
      await tick();
      expect(job).not.toHaveBeenCalled();
      expect(queue.pending).toBe(0);
    });

    it('rejects the next checkpoint of a running pass', async () => {
      const queue = new CuratorJobQueue();
      const gate = deferred();

      const running = outcome(
        queue.run(async (turn) => {
          await gate.promise;
          await turn.yieldIfDue();
          return 'unreachable';
        }),
      );
      await tick();
      queue.cancelAll();
      gate.resolve();

      await expect(running).resolves.toBeInstanceOf(CuratorQueueClosedError);
      expect(queue.pending).toBe(0);
    });

    it('rejects a park of a running pass after the cancel', async () => {
      const queue = new CuratorJobQueue();
      const gate = deferred();
      const parked = deferred<string>();

      const running = outcome(
        queue.run(async (turn) => {
          await gate.promise;
          return turn.parkWhile(parked.promise);
        }),
      );
      await tick();
      queue.cancelAll();
      gate.resolve();
      // The gate is not the caller's concern any more; it must not leak.
      parked.reject(new Error('late gate failure'));

      await expect(running).resolves.toBeInstanceOf(CuratorQueueClosedError);
    });

    it('rejects a yielded pass and its yield', async () => {
      const queue = new CuratorJobQueue();
      const log: string[] = [];

      const a = outcome(queue.run(windowedJob(log, 'a', 4)));
      const b = outcome(queue.run(windowedJob(log, 'b', 4)));
      await tick(CURATOR_SLICE_MS + 1);
      // a yielded at 60 s and b holds the slot.
      expect(log).toEqual(['a1', 'a2', 'b1']);

      queue.cancelAll();
      await tick(1_000_000);

      await expect(a).resolves.toBeInstanceOf(CuratorQueueClosedError);
      await expect(b).resolves.toBeInstanceOf(CuratorQueueClosedError);
      expect(log).toEqual(['a1', 'a2', 'b1']);
      expect(queue.pending).toBe(0);
    });

    it('rejects a parked pass and ignores its gate afterwards', async () => {
      const queue = new CuratorJobQueue();
      const gate = deferred<string>();

      const parked = outcome(queue.run((turn) => turn.parkWhile(gate.promise)));
      await tick();
      expect(queue.pending).toBe(1);

      queue.cancelAll();
      await expect(parked).resolves.toBeInstanceOf(CuratorQueueClosedError);
      expect(queue.pending).toBe(0);

      gate.resolve('late');
      await tick();
      expect(queue.pending).toBe(0);
      expect(queue.waiting).toBe(0);
    });

    it('ensureOpen is a no-op while open and never gives the slot back', async () => {
      const queue = new CuratorJobQueue();
      const log: string[] = [];

      const a = queue.run(async (turn) => {
        await sleep(CURATOR_SLICE_MS + 1);
        // The slice is spent and a pass of the same class waits: a yield
        // would hand the slot over, ensureOpen must not.
        turn.ensureOpen();
        log.push('a-after-ensureOpen');
        return 'a';
      });
      const b = queue.run(() => {
        log.push('b');
        return Promise.resolve('b');
      });
      await tick(CURATOR_SLICE_MS + 1);

      await expect(a).resolves.toBe('a');
      await expect(b).resolves.toBe('b');
      // b ran only after a ended: the slot was never given back mid-pass.
      expect(log).toEqual(['a-after-ensureOpen', 'b']);
    });

    it('ensureOpen throws CuratorQueueClosedError after the cancel', async () => {
      const queue = new CuratorJobQueue();
      const gate = deferred();

      const running = outcome(
        queue.run(async (turn) => {
          await gate.promise;
          turn.ensureOpen();
          return 'unreachable';
        }),
      );
      await tick();
      queue.cancelAll();
      gate.resolve();

      await expect(running).resolves.toBeInstanceOf(CuratorQueueClosedError);
      expect(queue.pending).toBe(0);
    });

    it('stays usable afterwards', async () => {
      const queue = new CuratorJobQueue();
      const blocker = deferred();
      const log: string[] = [];

      const running = outcome(
        queue.run(async (turn) => {
          await blocker.promise;
          await turn.yieldIfDue();
        }),
      );
      const waiting = outcome(queue.run(() => Promise.resolve('never')));
      queue.cancelAll();
      await waiting;

      // A pass submitted after the cancel is a new pass in a new epoch.
      const fresh = queue.run(windowedJob(log, 'fresh', 2));
      blocker.resolve();
      await expect(running).resolves.toBeInstanceOf(CuratorQueueClosedError);
      await tick(100_000);
      await expect(fresh).resolves.toBe('fresh');
      expect(log).toEqual(['fresh1', 'fresh2']);
      expect(queue.pending).toBe(0);
    });
  });

  describe('stats', () => {
    it('reports wait, run time, slices and depth at submit', async () => {
      const queue = new CuratorJobQueue();
      const seen: CuratorTurnStats[] = [];

      const first = queue.run(async () => {
        await sleep(40_000);
      });
      await tick(10_000);
      const second = queue.run(
        async (turn) => {
          seen.push(turn.stats());
          await sleep(25_000);
          seen.push(turn.stats());
        },
        { priority: 'close-out' },
      );
      await tick(100_000);
      await Promise.all([first, second]);

      expect(seen).toEqual([
        {
          priority: 'close-out',
          waitedMs: 30_000,
          runMs: 0,
          slices: 1,
          depthAtSubmit: 1,
        },
        {
          priority: 'close-out',
          waitedMs: 30_000,
          runMs: 25_000,
          slices: 1,
          depthAtSubmit: 1,
        },
      ]);
    });

    it('counts every slice, but not the time spent waiting between them', async () => {
      const queue = new CuratorJobQueue();
      const log: string[] = [];
      let final: CuratorTurnStats | null = null;

      const a = queue.run(async (turn) => {
        await windowedJob(log, 'a', 3)(turn);
        final = turn.stats();
      });
      const b = queue.run(windowedJob(log, 'b', 1));
      await tick(1_000_000);
      await Promise.all([a, b]);

      expect(log).toEqual(['a1', 'a2', 'b1', 'a3']);
      // Two slices: a1+a2 (60 s) and a3 (30 s). b's 30 s are not a's time.
      expect(final).toEqual({
        priority: 'background',
        waitedMs: 0,
        runMs: 90_000,
        slices: 2,
        depthAtSubmit: 0,
      });
    });
  });
});
