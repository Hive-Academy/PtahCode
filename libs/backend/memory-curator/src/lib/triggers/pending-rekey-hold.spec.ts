import type { Logger } from '@ptah-extension/vscode-core';
import { PendingRekeyHold, type PendingRekey } from './pending-rekey-hold';

function makeLogger(): Logger & { warn: jest.Mock } {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger & { warn: jest.Mock };
}

function rekey(
  outcomes: Array<'committed' | 'refused' | Error>,
  keepHeld = true,
): PendingRekey & { retry: jest.Mock; exhausted: jest.Mock } {
  return {
    from: 'tab-1',
    retry: jest.fn(() => {
      const next = outcomes.shift() ?? new Error('busy');
      if (next instanceof Error) throw next;
      return next;
    }),
    exhausted: jest.fn(() => keepHeld),
  };
}

describe('PendingRekeyHold', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('retries after 1 s and releases the id on commit', () => {
    const hold = new PendingRekeyHold(makeLogger());
    const r = rekey(['committed']);
    hold.hold('real-1', r);

    expect(hold.isHeld('real-1')).toBe(true);
    jest.advanceTimersByTime(999);
    expect(r.retry).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(r.retry).toHaveBeenCalledTimes(1);
    expect(hold.isHeld('real-1')).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('backs off 1 s, 5 s, 30 s, then calls exhausted once and stays held', () => {
    const logger = makeLogger();
    const hold = new PendingRekeyHold(logger);
    const r = rekey([]);
    hold.hold('real-1', r);

    jest.advanceTimersByTime(1_000);
    jest.advanceTimersByTime(4_999);
    expect(r.retry).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    expect(r.retry).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(30_000);
    expect(r.retry).toHaveBeenCalledTimes(3);
    expect(r.exhausted).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(3);
    expect(hold.isHeld('real-1')).toBe(true);
    jest.advanceTimersByTime(600_000);
    expect(r.retry).toHaveBeenCalledTimes(3);
  });

  it('releases the id when exhausted reports it should not stay held', () => {
    const hold = new PendingRekeyHold(makeLogger());
    hold.hold('real-1', rekey([], false));
    jest.advanceTimersByTime(36_000);
    expect(hold.isHeld('real-1')).toBe(false);
  });

  it('keeps a refused retry held without more attempts', () => {
    const hold = new PendingRekeyHold(makeLogger());
    const r = rekey(['refused']);
    hold.hold('real-1', r);
    jest.advanceTimersByTime(60_000);
    expect(r.retry).toHaveBeenCalledTimes(1);
    expect(r.exhausted).not.toHaveBeenCalled();
    expect(hold.isHeld('real-1')).toBe(true);
  });

  it('clear() cancels the timers and keeps the ids held', () => {
    const hold = new PendingRekeyHold(makeLogger());
    const r = rekey(['committed']);
    hold.hold('real-1', r);
    hold.clear();
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(60_000);
    expect(r.retry).not.toHaveBeenCalled();
    expect(hold.isHeld('real-1')).toBe(true);
  });

  it('holdRefused() holds the id with no retry scheduled', () => {
    const hold = new PendingRekeyHold(makeLogger());
    hold.holdRefused('real-1');
    expect(hold.isHeld('real-1')).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(600_000);
    expect(hold.isHeld('real-1')).toBe(true);
  });

  it('holdRefused() refuses a pending hold: its retry never runs', () => {
    const hold = new PendingRekeyHold(makeLogger());
    const r = rekey(['committed']);
    hold.hold('real-1', r);
    hold.holdRefused('real-1');
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(60_000);
    expect(r.retry).not.toHaveBeenCalled();
    expect(r.exhausted).not.toHaveBeenCalled();
    expect(hold.isHeld('real-1')).toBe(true);
  });

  it('a later hold() of a refused id schedules nothing', () => {
    const hold = new PendingRekeyHold(makeLogger());
    hold.holdRefused('real-1');
    const r = rekey(['committed']);
    hold.hold('real-1', r);
    jest.advanceTimersByTime(60_000);
    expect(r.retry).not.toHaveBeenCalled();
    expect(hold.isHeld('real-1')).toBe(true);
  });

  it('ignores a second hold of the same id and release() cancels its retry', () => {
    const hold = new PendingRekeyHold(makeLogger());
    const first = rekey(['committed']);
    const second = rekey(['committed']);
    hold.hold('real-1', first);
    hold.hold('real-1', second);
    hold.release('real-1');
    jest.advanceTimersByTime(60_000);
    expect(first.retry).not.toHaveBeenCalled();
    expect(second.retry).not.toHaveBeenCalled();
    expect(hold.isHeld('real-1')).toBe(false);
  });
});
