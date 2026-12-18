import { ExposureMonitor, sameListener } from './exposure-monitor';
it('skips overlapping ticks, stops and probes for an absent CLI', async () => {
  jest.useFakeTimers();
  try {
    const detect = jest.fn(async () => null);
    let finish = () => {
      return;
    };
    const check = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const monitor = new ExposureMonitor(
      { now: Date.now, setInterval, clearInterval, setTimeout, clearTimeout },
      detect,
      check,
      jest.fn(),
    );
    monitor.start();
    monitor.start();
    jest.advanceTimersByTime(59999);
    expect(check).not.toHaveBeenCalled();
    jest.advanceTimersByTime(60001);
    expect(check).toHaveBeenCalledTimes(1);
    finish();
    await Promise.resolve();
    jest.advanceTimersByTime(60000);
    expect(check).toHaveBeenCalledTimes(2);
    finish();
    monitor.stop();
    expect(jest.getTimerCount()).toBe(0);
    await monitor.read();
    await monitor.read();
    expect(detect).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
});
it('compares the checked instance and both ports independently of admission', () => {
  const listener = { listenerInstanceId: 'a', localPort: 1, tailnetPort: 2 };
  expect(sameListener(listener, { ...listener })).toBe(true);
  for (const change of [
    { listenerInstanceId: 'b' },
    { localPort: 3 },
    { tailnetPort: 3 },
  ])
    expect(sameListener(listener, { ...listener, ...change })).toBe(false);
});
