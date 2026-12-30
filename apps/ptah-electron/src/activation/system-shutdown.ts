import type { PowerMonitor } from 'electron';

export interface SystemShutdownQuitDeps {
  powerMonitor: PowerMonitor;
  platform: NodeJS.Platform;
  /** `true` once the `will-quit` sequence has started. */
  isQuitting: () => boolean;
  /** `app.quit()`. */
  quit: () => void;
}

/**
 * Quit the app when Linux powers off or reboots, before systemd kills it.
 *
 * Without this, systemd ends the GPU process and the compositor while the main
 * process still runs. Chromium cannot restart the GPU process, aborts with
 * SIGTRAP ("GPU process isn't usable. Goodbye."), and the `will-quit` cleanup
 * never runs.
 *
 * Electron holds a logind delay lock while `shutdown` has a listener.
 * `preventDefault()` keeps that lock until this process exits, so logind waits
 * for the quit, for at most its `InhibitDelayMaxSec` (5 s by default).
 *
 * Linux only: macOS sends its own quit request, and Windows has no `shutdown`
 * event.
 */
export function installSystemShutdownQuit(deps: SystemShutdownQuitDeps): void {
  if (deps.platform !== 'linux') return;

  // Electron counts the `shutdown` listeners from inside `newListener`, which
  // fires before the listener is added. A `shutdown` listener that is the first
  // listener of any kind is therefore counted as zero, and Electron takes no
  // lock and never emits the event. Any earlier listener avoids that.
  deps.powerMonitor.on('resume', () => undefined);

  const onShutdown = (event: { preventDefault: () => void }): void => {
    event.preventDefault();
    // A second `app.quit()` during a deferred quit ends the process before its
    // cleanup is done. The lock is held, so the running quit can finish.
    if (!deps.isQuitting()) deps.quit();
  };
  // Electron passes an event, but its typings declare no parameter.
  deps.powerMonitor.on('shutdown', onShutdown as () => void);
}
