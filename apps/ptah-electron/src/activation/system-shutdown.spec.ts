import { EventEmitter } from 'node:events';
import type { App, PowerMonitor } from 'electron';
import { installCloseInitiatorLogger } from '../services/diagnostics/close-initiator-logger';
import { installSystemShutdownQuit } from './system-shutdown';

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

function setup(options: { platform?: NodeJS.Platform; quitting?: boolean }) {
  const monitor = new FakeLinuxPowerMonitor();
  const quit = jest.fn();
  const install = () =>
    installSystemShutdownQuit({
      powerMonitor: monitor as unknown as PowerMonitor,
      platform: options.platform ?? 'linux',
      isQuitting: () => options.quitting ?? false,
      quit,
    });
  return { monitor, quit, install };
}

describe('installSystemShutdownQuit', () => {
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
});
