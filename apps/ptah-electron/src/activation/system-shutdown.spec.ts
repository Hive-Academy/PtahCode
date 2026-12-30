import { EventEmitter } from 'node:events';
import type { App, PowerMonitor } from 'electron';
import { installCloseInitiatorLogger } from '../services/diagnostics/close-initiator-logger';
import {
  installSystemShutdownQuit,
  SHUTDOWN_EXIT_HEADROOM_MS,
  SHUTDOWN_FLUSH_BUDGET_MS,
} from './system-shutdown';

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
      readDelayMs: () => Promise.resolve(options.delayMs ?? 5000),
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

      await jest.advanceTimersByTimeAsync(ms - SHUTDOWN_EXIT_HEADROOM_MS - 1);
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

      await jest.advanceTimersByTimeAsync(1000);
      expect(exit).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(10_000);
      expect(exit).toHaveBeenCalledTimes(1);
    });

    it.each<[string, () => Promise<void>, number]>([
      [
        'hangs',
        () => new Promise<void>(() => undefined),
        SHUTDOWN_FLUSH_BUDGET_MS,
      ],
      ['fails', () => Promise.reject(new Error('storage gone')), 0],
    ])('still exits when the last flush %s', async (_n, flush, extraMs) => {
      const { monitor, exit, install } = setup({ flush });
      install();
      monitor.systemShutdown();

      await jest.advanceTimersByTimeAsync(
        5000 - SHUTDOWN_EXIT_HEADROOM_MS + extraMs,
      );
      expect(exit).toHaveBeenCalledTimes(1);
    });
  });
});
