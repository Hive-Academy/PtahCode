import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { App, PowerMonitor } from 'electron';
import { installCloseInitiatorLogger } from '../services/diagnostics/close-initiator-logger';
import {
  DEFAULT_SHUTDOWN_DELAY_MS,
  installSystemShutdownQuit,
  MAX_SHUTDOWN_DELAY_MS,
  readShutdownDelayMs,
  SHUTDOWN_HEADROOM_MS,
} from './system-shutdown';

jest.mock('node:child_process', () => ({
  ...jest.requireActual('node:child_process'),
  execFile: jest.fn(),
}));

/**
 * Copies how Electron 44 decides on Linux whether to hold the logind shutdown
 * lock (`lib/browser/api/power-monitor.ts`), including the first-listener
 * defect: `newListener` fires before the listener is added.
 */
class FakeLinuxPowerMonitor extends EventEmitter {
  holdsShutdownLock = false;

  constructor() {
    super();
    this.once('newListener', () => {
      this.holdsShutdownLock = this.listenerCount('shutdown') > 0;
      this.on('newListener', (event) => {
        if (event === 'shutdown') this.holdsShutdownLock = true;
      });
    });
  }

  /** Emits `shutdown` as logind would. Returns `true` when it was delayed. */
  systemShutdown(): boolean {
    if (!this.holdsShutdownLock) return false;
    let prevented = false;
    this.emit('shutdown', {
      preventDefault: () => {
        prevented = true;
      },
    });
    return prevented;
  }
}

function setup(options: {
  platform?: NodeJS.Platform;
  quitting?: boolean;
  delayMs?: number;
  flush?: () => Promise<void>;
  readDelayMs?: () => Promise<number>;
}) {
  const monitor = new FakeLinuxPowerMonitor();
  const quit = jest.fn();
  const exit = jest.fn();
  const flush = jest.fn(options.flush ?? (() => Promise.resolve()));
  const install = () =>
    installSystemShutdownQuit({
      powerMonitor: monitor as unknown as PowerMonitor,
      platform: options.platform ?? 'linux',
      isQuitting: () => options.quitting ?? false,
      quit,
      flushSessionMetadataStores: flush,
      exit,
      readDelayMs:
        options.readDelayMs ?? (() => Promise.resolve(options.delayMs ?? 5000)),
    });
  return { monitor, quit, exit, flush, install };
}

describe('installSystemShutdownQuit', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('reproduces the defect: a first `shutdown` listener takes no lock', () => {
    const { monitor } = setup({});
    monitor.on('shutdown', () => undefined);

    expect(monitor.holdsShutdownLock).toBe(false);
  });

  it('delays the system shutdown and quits, as the first listener', () => {
    const { monitor, quit, install } = setup({});
    install();

    expect(monitor.systemShutdown()).toBe(true);
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('delays the system shutdown and quits after the close logger', () => {
    const { monitor, quit, install } = setup({});
    installCloseInitiatorLogger(
      new EventEmitter() as unknown as App,
      monitor as unknown as PowerMonitor,
      () => null,
      () => ({}),
    );
    install();
    const info = jest.spyOn(console, 'info').mockImplementation();

    expect(monitor.systemShutdown()).toBe(true);
    expect(quit).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ event: 'power-shutdown' }),
    );
    info.mockRestore();
  });

  it('holds the shutdown but does not quit again during a running quit', () => {
    const { monitor, quit, install } = setup({ quitting: true });
    install();

    expect(monitor.systemShutdown()).toBe(true);
    expect(quit).not.toHaveBeenCalled();
  });

  it.each<[NodeJS.Platform]>([['darwin'], ['win32']])(
    'adds no listener on %s',
    (platform) => {
      const { monitor, install } = setup({ platform });
      install();

      expect(monitor.listenerCount('shutdown')).toBe(0);
      expect(monitor.listenerCount('resume')).toBe(0);
    },
  );

  // In these cases `quit` never ends the process, as with a stalled cleanup.
  describe('when the quit overruns the system delay', () => {
    it.each([
      ['a fresh quit', false, 5000],
      ['a quit that was already running', true, 5000],
      ['a longer system delay', false, 30_000],
    ])('flushes, then exits before the limit: %s', async (_n, quitting, ms) => {
      const { monitor, exit, flush, install } = setup({
        quitting,
        delayMs: ms,
      });
      install();
      monitor.systemShutdown();

      await jest.advanceTimersByTimeAsync(ms - SHUTDOWN_HEADROOM_MS - 1);
      expect(flush).not.toHaveBeenCalled();
      expect(exit).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(1);
      expect(flush).toHaveBeenCalledTimes(1);
      expect(exit).toHaveBeenCalledTimes(1);
    });

    it('does not extend the deadline on a repeated signal', async () => {
      const { monitor, exit, install } = setup({});
      install();
      monitor.systemShutdown();
      await jest.advanceTimersByTimeAsync(3000);
      expect(monitor.systemShutdown()).toBe(true);

      await jest.advanceTimersByTimeAsync(2000 - SHUTDOWN_HEADROOM_MS);
      expect(exit).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(10_000);
      expect(exit).toHaveBeenCalledTimes(1);
    });

    it('exits only after the last flush has finished', async () => {
      let finishFlush: () => void = () => undefined;
      const { monitor, exit, flush, install } = setup({
        flush: () => new Promise<void>((resolve) => (finishFlush = resolve)),
      });
      install();
      monitor.systemShutdown();
      await jest.advanceTimersByTimeAsync(5000 - SHUTDOWN_HEADROOM_MS);
      expect(flush).toHaveBeenCalledTimes(1);
      expect(exit).not.toHaveBeenCalled();

      finishFlush();
      await jest.advanceTimersByTimeAsync(0);
      expect(exit).toHaveBeenCalledTimes(1);
    });

    it('exits when the last flush hangs, at the end of its budget', async () => {
      const { monitor, exit, install } = setup({
        flush: () => new Promise<void>(() => undefined),
      });
      install();
      monitor.systemShutdown();
      await jest.advanceTimersByTimeAsync(5000 - SHUTDOWN_HEADROOM_MS / 2 - 1);
      expect(exit).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(1);
      expect(exit).toHaveBeenCalledTimes(1);
    });

    // The flush starts at half of the time left, and gets a quarter of it.
    it.each([
      ['a very short limit', 200, 0, 100, 150],
      ['a short limit that is read late', 600, 400, 500, 550],
    ])(
      'scales a hung flush to the time left: %s',
      async (_n, limitMs, readMs, flushAt, exitAt) => {
        const { monitor, exit, flush, install } = setup({
          flush: () => new Promise<void>(() => undefined),
          readDelayMs: () =>
            new Promise((resolve) =>
              setTimeout(() => resolve(limitMs), readMs),
            ),
        });
        install();
        monitor.systemShutdown();

        await jest.advanceTimersByTimeAsync(flushAt - 1);
        expect(flush).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(flush).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(exitAt - flushAt - 1);
        expect(exit).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(exit).toHaveBeenCalledTimes(1);
      },
    );

    it('exits when the last flush fails', async () => {
      const { monitor, exit, install } = setup({
        flush: () => Promise.reject(new Error('storage gone')),
      });
      install();
      monitor.systemShutdown();

      await jest.advanceTimersByTimeAsync(5000 - SHUTDOWN_HEADROOM_MS);
      expect(exit).toHaveBeenCalledTimes(1);
    });

    it('counts the time spent waiting for the limit', async () => {
      const { monitor, exit, install } = setup({
        readDelayMs: () =>
          new Promise((resolve) => setTimeout(() => resolve(5000), 400)),
      });
      install();
      monitor.systemShutdown();

      await jest.advanceTimersByTimeAsync(5000 - SHUTDOWN_HEADROOM_MS - 1);
      expect(exit).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(exit).toHaveBeenCalledTimes(1);
    });
  });
});

describe('readShutdownDelayMs', () => {
  const answer = (error: Error | null, stdout: string) =>
    jest
      .mocked(execFile)
      .mockImplementation(((
        _file: string,
        _args: string[],
        _options: object,
        done: (error: Error | null, stdout: string) => void,
      ) => done(error, stdout)) as unknown as typeof execFile);

  it('converts the logind value from microseconds', async () => {
    answer(null, 't 30000000\n');
    await expect(readShutdownDelayMs()).resolves.toBe(30_000);
  });

  it('caps `InhibitDelayMaxSec=infinity` below the timer maximum', async () => {
    answer(null, 't 18446744073709551615\n');
    await expect(readShutdownDelayMs()).resolves.toBe(MAX_SHUTDOWN_DELAY_MS);
    expect(MAX_SHUTDOWN_DELAY_MS).toBeLessThan(2 ** 31);
  });

  describe('when the value cannot be read', () => {
    let warn: jest.SpyInstance;
    beforeEach(() => {
      warn = jest.spyOn(console, 'warn').mockImplementation();
    });
    afterEach(() => warn.mockRestore());

    it.each<[string, () => void]>([
      [
        'the spawn throws',
        () =>
          jest.mocked(execFile).mockImplementation(() => {
            throw new Error('spawn EPERM');
          }),
      ],
      ['busctl fails', () => answer(new Error('ENOENT'), '')],
      ['the output is not a number', () => answer(null, 's "x"\n')],
    ])('warns and uses the logind default: %s', async (_n, arrange) => {
      arrange();
      await expect(readShutdownDelayMs()).resolves.toBe(
        DEFAULT_SHUTDOWN_DELAY_MS,
      );
      expect(warn).toHaveBeenCalledTimes(1);
    });
  });
});
