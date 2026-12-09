import { CODEX_WARM_MAX_ATTEMPTS, CodexWarmRetry } from './codex-warm-retry';
import type { UsageSourceResult } from './usage-source.types';

const PARTIAL: UsageSourceResult = { contributions: [], status: { sourceId: 'codex', status: 'partial', reason: 'time-budget' } };
const COMPLETE: UsageSourceResult = { contributions: [], status: { sourceId: 'codex', status: 'complete' } };

describe('CodexWarmRetry', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function fixture(read: jest.Mock) {
    const sink = { notifyLedgerChanged: jest.fn() };
    const logger = { warn: jest.fn() };
    return { sink, logger, warm: new CodexWarmRetry(read, sink, logger, 1_000) };
  }

  it('reads off the caller path and notifies when the read completes', async () => {
    const read = jest.fn(async () => COMPLETE);
    const { sink, warm } = fixture(read);
    expect(warm.schedule('/home/dev/ws', 1, 2)).toBe(true);
    expect(read).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledWith('/home/dev/ws', 1, 2, expect.any(AbortSignal));
    expect(sink.notifyLedgerChanged).toHaveBeenCalledWith('codex-warm');
  });

  it('keeps one read in flight and drops requests while it runs', async () => {
    let finish: (value: UsageSourceResult) => void = () => undefined;
    const read = jest.fn(() => new Promise<UsageSourceResult>((resolve) => (finish = resolve)));
    const { sink, warm } = fixture(read);
    expect(warm.schedule('/w', 1, 2)).toBe(true);
    await jest.advanceTimersByTimeAsync(0);
    expect(warm.schedule('/w', 1, 2)).toBe(false);
    await jest.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    finish(COMPLETE);
    await jest.advanceTimersByTimeAsync(0);
    expect(sink.notifyLedgerChanged).toHaveBeenCalledTimes(1);
    expect(warm.schedule('/w', 1, 2)).toBe(true);
  });

  it('aborts a read at its budget and still notifies, since the cache progressed', async () => {
    const read = jest.fn((_w: string, _s: number, _u: number, signal: AbortSignal) =>
      new Promise<UsageSourceResult>((resolve) => signal.addEventListener('abort', () => resolve(PARTIAL))));
    const { sink, warm } = fixture(read);
    warm.schedule('/w', 1, 2);
    await jest.advanceTimersByTimeAsync(999);
    expect(sink.notifyLedgerChanged).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(sink.notifyLedgerChanged).toHaveBeenCalledTimes(1);
  });

  it(`stops after ${CODEX_WARM_MAX_ATTEMPTS} reads per process`, async () => {
    const read = jest.fn(async () => PARTIAL);
    const { sink, warm } = fixture(read);
    for (let i = 0; i < CODEX_WARM_MAX_ATTEMPTS; i++) {
      expect(warm.schedule('/w', 1, 2)).toBe(true);
      await jest.advanceTimersByTimeAsync(0);
    }
    expect(warm.schedule('/w', 1, 2)).toBe(false);
    await jest.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(CODEX_WARM_MAX_ATTEMPTS);
    expect(sink.notifyLedgerChanged).toHaveBeenCalledTimes(CODEX_WARM_MAX_ATTEMPTS);
  });

  it('logs a failed read at warn without notifying, and frees the slot', async () => {
    const read = jest.fn(async () => { throw new TypeError('boom'); });
    const { sink, logger, warm } = fixture(read);
    warm.schedule('/w', 1, 2);
    await jest.advanceTimersByTimeAsync(0);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Background Codex read failed'), { reason: 'TypeError' });
    expect(sink.notifyLedgerChanged).not.toHaveBeenCalled();
    expect(warm.schedule('/w', 1, 2)).toBe(true);
  });

  it('bounds one day range however reads end, and gives a new range its own attempts', async () => {
    const read = jest.fn(async () => COMPLETE);
    const { warm } = fixture(read);
    const day = 86_400_000;
    for (let i = 0; i < CODEX_WARM_MAX_ATTEMPTS; i++) {
      expect(warm.schedule('/w', 1, 2)).toBe(true);
      await jest.advanceTimersByTimeAsync(0);
    }
    expect(warm.schedule('/w', 1, 2)).toBe(false);
    expect(warm.schedule('/w', 40 * day, 41 * day)).toBe(true);
  });
});
