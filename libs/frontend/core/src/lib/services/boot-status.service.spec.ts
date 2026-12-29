import { TestBed } from '@angular/core/testing';
import { MESSAGE_TYPES } from '@ptah-extension/shared';

import { BootStatusService } from './boot-status.service';
import { ClaudeRpcService, RpcResult } from './claude-rpc.service';
import { VSCodeService } from './vscode.service';

type RpcStub = { call: jest.Mock };

function configure(options: { isElectron: boolean; rpc?: RpcStub }): {
  service: BootStatusService;
  rpc: RpcStub;
} {
  const rpc: RpcStub = options.rpc ?? {
    call: jest.fn().mockResolvedValue(new RpcResult(false, undefined, 'no')),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: VSCodeService, useValue: { isElectron: options.isElectron } },
      { provide: ClaudeRpcService, useValue: rpc },
    ],
  });
  return { service: TestBed.inject(BootStatusService), rpc };
}

/**
 * Drain the microtask queue under fake timers. `await Promise.resolve()` alone
 * only advances one tick, and the watchdog path is `setInterval` → `async
 * pullReadiness` → `await rpc.call` → adopt, which is several.
 */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

function push(service: BootStatusService, payload: unknown): void {
  service.handleMessage({
    type: MESSAGE_TYPES.BOOT_READINESS_CHANGED,
    payload,
  });
}

describe('BootStatusService', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
    jest.useRealTimers();
  });

  it('defaults to ready/settled before any RPC resolves', () => {
    const { service } = configure({ isElectron: true });

    expect(service.readiness()).toBe('ready');
    expect(service.phase()).toBe('settled');
    expect(service.isBooting()).toBe(false);
    expect(service.isBlockingBoot()).toBe(false);
    expect(service.hasFailed()).toBe(false);
    expect(service.detail()).toBeUndefined();
  });

  it('does not pull at all outside Electron', () => {
    const rpc: RpcStub = { call: jest.fn() };
    const { service } = configure({ isElectron: false, rpc });

    expect(rpc.call).not.toHaveBeenCalled();
    expect(service.readiness()).toBe('ready');
  });

  it('pulls boot:getReadiness once in Electron and adopts the snapshot', async () => {
    const rpc: RpcStub = {
      call: jest.fn().mockResolvedValue(
        new RpcResult(true, {
          readiness: 'warming',
          phase: 'database',
          detail: 'Opening a 1.0 GB database',
          startedAt: 1000,
        }),
      ),
    };
    const { service } = configure({ isElectron: true, rpc });

    await Promise.resolve();
    await Promise.resolve();

    expect(rpc.call).toHaveBeenCalledTimes(1);
    expect(rpc.call.mock.calls[0][0]).toBe('boot:getReadiness');
    expect(service.isBooting()).toBe(true);
    expect(service.phase()).toBe('database');
    expect(service.detail()).toBe('Opening a 1.0 GB database');
  });

  it('leaves the ready default when the pull rejects', async () => {
    const rpc: RpcStub = {
      call: jest.fn().mockRejectedValue(new Error('no such method')),
    };
    const { service } = configure({ isElectron: true, rpc });

    await Promise.resolve();
    await Promise.resolve();

    expect(service.readiness()).toBe('ready');
    expect(service.isBooting()).toBe(false);
  });

  it('leaves the ready default when the pull answers unsuccessfully', async () => {
    const rpc: RpcStub = {
      call: jest
        .fn()
        .mockResolvedValue(new RpcResult(false, undefined, 'unavailable')),
    };
    const { service } = configure({ isElectron: true, rpc });

    await Promise.resolve();
    await Promise.resolve();

    expect(service.readiness()).toBe('ready');
  });

  it('does not let a late pull overwrite a push that already landed', async () => {
    let resolvePull: (value: unknown) => void = () => undefined;
    const rpc: RpcStub = {
      call: jest.fn().mockReturnValue(
        new Promise((resolve) => {
          resolvePull = resolve;
        }),
      ),
    };
    const { service } = configure({ isElectron: true, rpc });

    push(service, {
      readiness: 'warming',
      phase: 'sessions',
      startedAt: 10,
    });

    resolvePull(
      new RpcResult(true, {
        readiness: 'warming',
        phase: 'starting',
        startedAt: 10,
      }),
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(service.phase()).toBe('sessions');
  });

  describe('replayed early pushes (renderer bootstrap buffer)', () => {
    function replay(service: BootStatusService, payload: unknown): void {
      service.handleMessage({
        type: MESSAGE_TYPES.BOOT_READINESS_CHANGED,
        payload,
        replayed: true,
      });
    }

    it('does not let a replayed stale push rewind a newer pulled snapshot', async () => {
      const rpc: RpcStub = {
        call: jest
          .fn()
          .mockResolvedValue(
            new RpcResult(true, {
              readiness: 'ready',
              phase: 'settled',
              startedAt: 10,
            }),
          ),
      };
      const { service } = configure({ isElectron: true, rpc });
      await flushMicrotasks();

      replay(service, {
        readiness: 'warming',
        phase: 'database',
        startedAt: 10,
      });

      expect(service.readiness()).toBe('ready');
      expect(service.isBooting()).toBe(false);
    });

    it('adopts a replayed push when no snapshot has arrived yet', () => {
      const { service } = configure({
        isElectron: true,
        rpc: { call: jest.fn().mockReturnValue(new Promise(() => undefined)) },
      });

      replay(service, {
        readiness: 'warming',
        phase: 'database',
        startedAt: 10,
      });

      expect(service.isBooting()).toBe(true);
      expect(service.phase()).toBe('database');
    });

    it('still lets a live push move the state backwards', async () => {
      const rpc: RpcStub = {
        call: jest
          .fn()
          .mockResolvedValue(
            new RpcResult(true, {
              readiness: 'ready',
              phase: 'settled',
              startedAt: 10,
            }),
          ),
      };
      const { service } = configure({ isElectron: true, rpc });
      await flushMicrotasks();

      push(service, { readiness: 'warming', phase: 'database', startedAt: 10 });

      expect(service.isBooting()).toBe(true);
    });
  });

  it('flips isBooting on a warming push and clears it on a ready push', () => {
    const { service } = configure({ isElectron: true });

    push(service, { readiness: 'warming', phase: 'starting', startedAt: 5 });
    expect(service.isBooting()).toBe(true);

    push(service, { readiness: 'ready', phase: 'settled', startedAt: 5 });
    expect(service.isBooting()).toBe(false);
  });

  it('blocks the shell only before the harness phase', () => {
    const { service } = configure({ isElectron: true });

    push(service, { readiness: 'warming', phase: 'starting', startedAt: 5 });
    expect(service.isBlockingBoot()).toBe(true);

    push(service, { readiness: 'warming', phase: 'database', startedAt: 5 });
    expect(service.isBlockingBoot()).toBe(true);

    push(service, { readiness: 'warming', phase: 'harness', startedAt: 5 });
    expect(service.isBlockingBoot()).toBe(false);
    expect(service.isBooting()).toBe(true);

    push(service, { readiness: 'warming', phase: 'index', startedAt: 5 });
    expect(service.isBlockingBoot()).toBe(false);
  });

  it('reports a failed boot without blocking', () => {
    const { service } = configure({ isElectron: true });

    push(service, {
      readiness: 'failed',
      phase: 'database',
      detail: 'Database is locked',
      startedAt: 5,
    });

    expect(service.hasFailed()).toBe(true);
    expect(service.isBooting()).toBe(false);
    expect(service.isBlockingBoot()).toBe(false);
    expect(service.detail()).toBe('Database is locked');
  });

  it.each([
    ['a non-object payload', 'nope'],
    [
      'an unknown readiness',
      { readiness: 'sleepy', phase: 'database', startedAt: 1 },
    ],
    [
      'an unknown phase',
      { readiness: 'warming', phase: 'quantum', startedAt: 1 },
    ],
    [
      'a non-finite startedAt',
      { readiness: 'warming', phase: 'database', startedAt: NaN },
    ],
    ['a missing startedAt', { readiness: 'warming', phase: 'database' }],
    [
      'a non-string detail',
      { readiness: 'warming', phase: 'database', startedAt: 1, detail: 7 },
    ],
  ])('drops %s', (_label, payload) => {
    const { service } = configure({ isElectron: true });

    push(service, payload);

    expect(service.readiness()).toBe('ready');
    expect(service.phase()).toBe('settled');
  });

  it('ignores a message it does not handle', () => {
    const { service } = configure({ isElectron: true });

    service.handleMessage({
      type: 'chat:messageChunk',
      payload: { readiness: 'warming', phase: 'database', startedAt: 1 },
    });

    expect(service.isBooting()).toBe(false);
  });

  it('declares the boot readiness and boot progress wire strings', () => {
    const { service } = configure({ isElectron: true });

    expect(service.handledMessageTypes).toEqual([
      'boot:readinessChanged',
      'boot:progress',
      'remote:reconnected',
    ]);
  });

  it('derives elapsed time from startedAt', () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(9000);
    const { service } = configure({ isElectron: true });

    push(service, { readiness: 'warming', phase: 'database', startedAt: 6500 });

    expect(service.elapsedMs()).toBe(2500);
    nowSpy.mockRestore();
  });

  // ── Watchdog (logic review F-1: a lost push must not strand the renderer) ──

  it('re-pulls while warming and adopts a ready answer the push never delivered', async () => {
    jest.useFakeTimers();
    const call = jest
      .fn()
      .mockResolvedValueOnce(
        new RpcResult(true, {
          readiness: 'warming',
          phase: 'database',
          startedAt: 1,
        }),
      )
      .mockResolvedValue(
        new RpcResult(true, {
          readiness: 'ready',
          phase: 'settled',
          startedAt: 1,
        }),
      );
    const { service } = configure({ isElectron: true, rpc: { call } });

    await flushMicrotasks();
    expect(service.isBooting()).toBe(true);
    expect(call).toHaveBeenCalledTimes(1);

    // No further push ever arrives — the watchdog is the only way out.
    jest.advanceTimersByTime(2000);
    await flushMicrotasks();

    expect(call).toHaveBeenCalledTimes(2);
    expect(service.isBooting()).toBe(false);
    expect(service.phase()).toBe('settled');
    jest.useRealTimers();
  });

  it('stops re-pulling once readiness is no longer warming', async () => {
    jest.useFakeTimers();
    const call = jest
      .fn()
      .mockResolvedValueOnce(
        new RpcResult(true, {
          readiness: 'warming',
          phase: 'database',
          startedAt: 1,
        }),
      )
      .mockResolvedValue(
        new RpcResult(true, {
          readiness: 'ready',
          phase: 'settled',
          startedAt: 1,
        }),
      );
    const { service } = configure({ isElectron: true, rpc: { call } });

    await flushMicrotasks();
    jest.advanceTimersByTime(2000);
    await flushMicrotasks();
    expect(service.isBooting()).toBe(false);
    const callsAtSettle = call.mock.calls.length;

    jest.advanceTimersByTime(20000);
    await flushMicrotasks();

    expect(call).toHaveBeenCalledTimes(callsAtSettle);
    jest.useRealTimers();
  });

  it('does not pile up a second pull while one is still on the wire (TASK startup-rpc-timeouts)', async () => {
    jest.useFakeTimers();
    let rejectSecond: ((error: Error) => void) | undefined;
    const call = jest
      .fn()
      // Pull #1: resolves immediately with `warming`, which arms the watchdog.
      .mockResolvedValueOnce(
        new RpcResult(true, {
          readiness: 'warming',
          phase: 'database',
          startedAt: 1,
        }),
      )
      // Pull #2: the watchdog's first re-pull. Held open to simulate a
      // main-process stall that outlives one 2 s watchdog period.
      .mockImplementationOnce(
        () =>
          new Promise<RpcResult<unknown>>((_resolve, reject) => {
            rejectSecond = reject;
          }),
      )
      .mockResolvedValue(
        new RpcResult(true, {
          readiness: 'ready',
          phase: 'settled',
          startedAt: 1,
        }),
      );
    configure({ isElectron: true, rpc: { call } });

    await flushMicrotasks();
    expect(call).toHaveBeenCalledTimes(1);

    // Watchdog tick #1 dispatches pull #2, which stays pending.
    jest.advanceTimersByTime(2000);
    await flushMicrotasks();
    expect(call).toHaveBeenCalledTimes(2);

    // Watchdog tick #2 lands while pull #2 is still on the wire: without the
    // in-flight guard this would dispatch a third, overlapping RPC.
    jest.advanceTimersByTime(2000);
    await flushMicrotasks();
    expect(call).toHaveBeenCalledTimes(2);

    // A failed pull also releases the guard.
    rejectSecond?.(new Error('RPC timeout'));
    await flushMicrotasks();

    jest.advanceTimersByTime(2000);
    await flushMicrotasks();
    expect(call).toHaveBeenCalledTimes(3);
    jest.useRealTimers();
  });

  it('never starts the watchdog outside Electron', async () => {
    jest.useFakeTimers();
    const call = jest.fn();
    const { service } = configure({ isElectron: false, rpc: { call } });

    service.handleMessage({
      type: MESSAGE_TYPES.BOOT_READINESS_CHANGED,
      payload: { readiness: 'warming', phase: 'database', startedAt: 1 },
    });
    jest.advanceTimersByTime(20000);
    await flushMicrotasks();

    expect(call).not.toHaveBeenCalled();
    jest.useRealTimers();
  });

  it('ignores a watchdog pull that answers an older phase than the last push', async () => {
    jest.useFakeTimers();
    const call = jest
      .fn()
      .mockResolvedValueOnce(
        new RpcResult(true, {
          readiness: 'warming',
          phase: 'database',
          startedAt: 1,
        }),
      )
      .mockResolvedValue(
        new RpcResult(true, {
          readiness: 'warming',
          phase: 'starting',
          startedAt: 1,
        }),
      );
    const { service } = configure({ isElectron: true, rpc: { call } });

    await flushMicrotasks();
    push(service, { readiness: 'warming', phase: 'sessions', startedAt: 1 });

    jest.advanceTimersByTime(2000);
    await flushMicrotasks();

    expect(call).toHaveBeenCalledTimes(2);
    expect(service.phase()).toBe('sessions');
    jest.useRealTimers();
  });

  it('accepts a watchdog pull that is further along than the last push', async () => {
    jest.useFakeTimers();
    const call = jest
      .fn()
      .mockResolvedValueOnce(
        new RpcResult(true, {
          readiness: 'warming',
          phase: 'database',
          startedAt: 1,
        }),
      )
      .mockResolvedValue(
        new RpcResult(true, {
          readiness: 'warming',
          phase: 'index',
          startedAt: 1,
        }),
      );
    const { service } = configure({ isElectron: true, rpc: { call } });

    await flushMicrotasks();
    push(service, { readiness: 'warming', phase: 'harness', startedAt: 1 });

    jest.advanceTimersByTime(2000);
    await flushMicrotasks();

    expect(service.phase()).toBe('index');
    jest.useRealTimers();
  });

  it('lets a push move the state backwards — the host is always authoritative', () => {
    const { service } = configure({ isElectron: true });

    push(service, { readiness: 'warming', phase: 'index', startedAt: 1 });
    push(service, {
      readiness: 'failed',
      phase: 'database',
      detail: 'Migration failed',
      startedAt: 1,
    });

    expect(service.hasFailed()).toBe(true);
    expect(service.phase()).toBe('database');
  });

  it('clears the watchdog on destroy', async () => {
    jest.useFakeTimers();
    const clearSpy = jest.spyOn(global, 'clearInterval');
    const call = jest.fn().mockResolvedValue(
      new RpcResult(true, {
        readiness: 'warming',
        phase: 'database',
        startedAt: 1,
      }),
    );
    configure({ isElectron: true, rpc: { call } });
    await flushMicrotasks();

    TestBed.resetTestingModule();

    expect(clearSpy).toHaveBeenCalled();
    clearSpy.mockRestore();
    jest.useRealTimers();
  });

  it('never reports negative elapsed time when the host clock is ahead', () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1000);
    const { service } = configure({ isElectron: true });

    push(service, { readiness: 'warming', phase: 'database', startedAt: 5000 });

    expect(service.elapsedMs()).toBe(0);
    nowSpy.mockRestore();
  });

  describe('hostSteps (boot:progress)', () => {
    function step(
      stepId: 'verify' | 'restore' | 'agents',
      state: 'active' | 'done' | 'failed',
      extra: Record<string, number> = {},
    ): Record<string, unknown> {
      return {
        stepId,
        index: ['verify', 'restore', 'agents'].indexOf(stepId),
        total: 3,
        state,
        startedAt: 1_000,
        ...extra,
      };
    }

    function progress(service: BootStatusService, payload: unknown): void {
      service.handleMessage({ type: MESSAGE_TYPES.BOOT_PROGRESS, payload });
    }

    it('handles the boot:progress message type', () => {
      const { service } = configure({ isElectron: true });

      expect(service.handledMessageTypes).toContain(
        MESSAGE_TYPES.BOOT_PROGRESS,
      );
    });

    it('is null until the first valid step, then lists all three in order', () => {
      const { service } = configure({ isElectron: true });
      expect(service.hostSteps()).toBeNull();

      progress(service, step('restore', 'active', { done: 1, count: 4 }));

      expect(service.hostSteps()).toEqual([
        { stepId: 'verify', state: 'pending' },
        {
          stepId: 'restore',
          state: 'active',
          done: 1,
          count: 4,
          startedAt: 1_000,
        },
        { stepId: 'agents', state: 'pending' },
      ]);
    });

    it('folds transitions and never regresses a done step to active', () => {
      const { service } = configure({ isElectron: true });

      progress(service, step('verify', 'active'));
      progress(service, step('verify', 'done', { elapsedMs: 300 }));
      // A replay after a reload, or a stale pull, re-sends an older state.
      progress(service, step('verify', 'active'));
      progress(service, step('verify', 'failed', { elapsedMs: 5 }));

      expect(service.hostSteps()?.[0]).toEqual({
        stepId: 'verify',
        state: 'done',
        elapsedMs: 300,
        startedAt: 1_000,
      });
    });

    it('never lowers the count of an active step', () => {
      const { service } = configure({ isElectron: true });

      progress(service, step('restore', 'active', { done: 3, count: 4 }));
      progress(service, step('restore', 'active', { done: 1, count: 4 }));
      expect(service.hostSteps()?.[1]).toMatchObject({ done: 3 });

      progress(service, step('restore', 'active', { done: 4, count: 4 }));
      expect(service.hostSteps()?.[1]).toMatchObject({ done: 4 });
    });

    it('drops an invalid payload and keeps the current steps', () => {
      const { service } = configure({ isElectron: true });
      progress(service, step('verify', 'active'));
      const before = service.hostSteps();

      progress(service, { ...step('verify', 'done'), extra: true });
      progress(service, step('agents', 'active', { done: 5, count: 2 }));
      progress(service, { stepId: 'unknown', state: 'done' });
      progress(service, null);

      expect(service.hostSteps()).toBe(before);
    });

    it('folds the steps of the boot:getReadiness pull (missed replay)', async () => {
      const rpc: RpcStub = {
        call: jest.fn().mockResolvedValue(
          new RpcResult(true, {
            readiness: 'warming',
            phase: 'harness',
            startedAt: 1,
            steps: [
              step('verify', 'done', { elapsedMs: 120 }),
              { stepId: 'restore', state: 'bogus' },
              step('agents', 'active'),
            ],
          }),
        ),
      };
      const { service } = configure({ isElectron: true, rpc });

      await flushMicrotasks();

      expect(service.hostSteps()?.map((s) => s.state)).toEqual([
        'done',
        'pending',
        'active',
      ]);
      expect(service.phase()).toBe('harness');
    });

    it('lets a pull and the push arrive in either order', async () => {
      let resolvePull: (value: RpcResult<unknown>) => void = () => undefined;
      const rpc: RpcStub = {
        call: jest.fn().mockReturnValue(
          new Promise<RpcResult<unknown>>((resolve) => {
            resolvePull = resolve;
          }),
        ),
      };
      const { service } = configure({ isElectron: true, rpc });

      // The push lands while the pull is on the wire with older snapshots.
      progress(service, step('verify', 'done', { elapsedMs: 90 }));
      progress(service, step('restore', 'active', { done: 2, count: 4 }));
      resolvePull(
        new RpcResult(true, {
          readiness: 'ready',
          phase: 'settled',
          startedAt: 1,
          steps: [
            step('verify', 'active'),
            step('restore', 'active', { done: 1, count: 4 }),
            step('agents', 'done', { elapsedMs: 10 }),
          ],
        }),
      );
      await flushMicrotasks();

      expect(service.hostSteps()?.map((s) => s.state)).toEqual([
        'done',
        'active',
        'done',
      ]);
      expect(service.hostSteps()?.[1]).toMatchObject({ done: 2 });
    });

    it('keeps pulling after ready while a step is unsettled, then stops', async () => {
      jest.useFakeTimers();
      const readyWith = (agents: 'active' | 'done') =>
        new RpcResult(true, {
          readiness: 'ready',
          phase: 'settled',
          startedAt: 1,
          steps: [
            step('verify', 'done'),
            step('restore', 'done'),
            step('agents', agents),
          ],
        });
      const call = jest
        .fn()
        .mockResolvedValueOnce(readyWith('active'))
        .mockResolvedValue(readyWith('done'));
      const { service } = configure({ isElectron: true, rpc: { call } });
      await flushMicrotasks();
      expect(call).toHaveBeenCalledTimes(1);
      expect(service.hostSteps()?.[2]?.state).toBe('active');

      jest.advanceTimersByTime(2000);
      await flushMicrotasks();
      expect(call).toHaveBeenCalledTimes(2);
      expect(service.hostSteps()?.every((s) => s.state === 'done')).toBe(true);

      jest.advanceTimersByTime(10_000);
      await flushMicrotasks();
      expect(call).toHaveBeenCalledTimes(2);
      jest.useRealTimers();
    });

    it('stops re-pulling a step that never settles after a bounded window', async () => {
      jest.useFakeTimers();
      const call = jest.fn().mockResolvedValue(
        new RpcResult(true, {
          readiness: 'ready',
          phase: 'settled',
          startedAt: 1,
          steps: [step('agents', 'active')],
        }),
      );
      configure({ isElectron: true, rpc: { call } });
      await flushMicrotasks();

      for (let i = 0; i < 31; i++) {
        jest.advanceTimersByTime(2000);
        await flushMicrotasks();
      }
      const afterWindow = call.mock.calls.length;
      expect(afterWindow).toBeGreaterThan(1);

      jest.advanceTimersByTime(20_000);
      await flushMicrotasks();
      expect(call).toHaveBeenCalledTimes(afterWindow);
      jest.useRealTimers();
    });

    it('makes one bounded retry after a pull spans the step deadline', async () => {
      jest.useFakeTimers();
      const active = new RpcResult(true, {
        readiness: 'ready',
        phase: 'settled',
        startedAt: 1,
        steps: [step('agents', 'active')],
      });
      const timeout = () =>
        new Promise((_resolve, reject) => {
          setTimeout(() => reject(new Error('RPC timeout')), 15_000);
        });
      const call = jest.fn().mockResolvedValue(active);
      const { service } = configure({ isElectron: true, rpc: { call } });
      await jest.advanceTimersByTimeAsync(56_000);
      call.mockImplementation(timeout);

      await jest.advanceTimersByTimeAsync(2_000);
      const beforeDeadline = call.mock.calls.length;
      await jest.advanceTimersByTimeAsync(15_000);
      expect(call).toHaveBeenCalledTimes(beforeDeadline);

      await jest.advanceTimersByTimeAsync(1_000);
      expect(call).toHaveBeenCalledTimes(beforeDeadline + 1);
      expect(call).toHaveBeenLastCalledWith(
        'boot:getReadiness',
        {},
        { timeout: 15_000 },
      );
      expect(
        service.hostSteps()?.find(({ stepId }) => stepId === 'agents')?.state,
      ).toBe('active');

      await jest.advanceTimersByTimeAsync(30_000);
      expect(call).toHaveBeenCalledTimes(beforeDeadline + 1);
    });

    it('retries a pull that times out between the deadline and the next tick', async () => {
      jest.useFakeTimers();
      const call = jest.fn().mockResolvedValue(
        new RpcResult(true, {
          readiness: 'warming',
          phase: 'database',
          startedAt: 1,
          steps: [step('agents', 'active')],
        }),
      );
      const { service } = configure({ isElectron: true, rpc: { call } });
      await jest.advanceTimersByTimeAsync(500);
      push(service, { readiness: 'ready', phase: 'settled', startedAt: 1 });
      await jest.advanceTimersByTimeAsync(44_500);
      call.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            setTimeout(() => reject(new Error('RPC timeout')), 15_000);
          }),
      );

      // The pull at 46s times out at 61s, between the 60.5s deadline and the 62s tick.
      await jest.advanceTimersByTimeAsync(16_000);
      const beforeRetry = call.mock.calls.length;
      await jest.advanceTimersByTimeAsync(2_000);

      expect(call).toHaveBeenCalledTimes(beforeRetry + 1);
    });

    it('does not re-pull after ready when no host step is known', async () => {
      jest.useFakeTimers();
      const call = jest
        .fn()
        .mockResolvedValue(
          new RpcResult(true, {
            readiness: 'ready',
            phase: 'settled',
            startedAt: 1,
          }),
        );
      configure({ isElectron: true, rpc: { call } });
      await flushMicrotasks();

      jest.advanceTimersByTime(10_000);
      await flushMicrotasks();

      expect(call).toHaveBeenCalledTimes(1);
      jest.useRealTimers();
    });

    it('keeps hostSteps null when the pull carries no steps', async () => {
      const rpc: RpcStub = {
        call: jest.fn().mockResolvedValue(
          new RpcResult(true, {
            readiness: 'ready',
            phase: 'settled',
            startedAt: 1,
          }),
        ),
      };
      const { service } = configure({ isElectron: true, rpc });

      await flushMicrotasks();

      expect(service.hostSteps()).toBeNull();
    });

    it('re-pulls boot:getReadiness on REMOTE_RECONNECTED while still booting or unsettled, and skips when settled', async () => {
      const call = jest
        .fn()
        .mockResolvedValueOnce(
          new RpcResult(false, undefined, 'Remote connection lost'),
        )
        .mockResolvedValueOnce(
          new RpcResult(true, {
            readiness: 'ready',
            phase: 'settled',
            startedAt: 1,
          }),
        );
      const { service } = configure({ isElectron: true, rpc: { call } });
      await flushMicrotasks();
      expect(call).toHaveBeenCalledTimes(1);

      // Initial pull failed (no snapshot yet): reconnect must re-pull.
      service.handleMessage({ type: MESSAGE_TYPES.REMOTE_RECONNECTED });
      await flushMicrotasks();
      expect(call).toHaveBeenCalledTimes(2);
      expect(service.isBooting()).toBe(false);

      // Once settled with no unsettled steps, another reconnect does not re-pull.
      service.handleMessage({ type: MESSAGE_TYPES.REMOTE_RECONNECTED });
      await flushMicrotasks();
      expect(call).toHaveBeenCalledTimes(2);
    });
  });
});
