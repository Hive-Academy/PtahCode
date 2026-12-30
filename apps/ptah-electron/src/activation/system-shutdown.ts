import { execFile } from 'node:child_process';
import type { PowerMonitor } from 'electron';

/** The logind default for `InhibitDelayMaxSec`. */
export const DEFAULT_SHUTDOWN_DELAY_MS = 5000;
/**
 * Longer than all quit budgets of `shutdown.ts` together (48.5 s); raise it if
 * they grow past it. Without a cap, `InhibitDelayMaxSec=infinity` exceeds the
 * largest `setTimeout` delay, which then fires after 1 ms.
 */
export const MAX_SHUTDOWN_DELAY_MS = 60_000;
/**
 * The normal quit may run until this long before logind stops waiting. Late,
 * because the last flush saves only what the quit has staged by then. The flush
 * may use half of it; the rest is for the exit.
 */
export const SHUTDOWN_HEADROOM_MS = 500;
const DELAY_READ_TIMEOUT_MS = 500;

export interface SystemShutdownQuitDeps {
  powerMonitor: PowerMonitor;
  platform: NodeJS.Platform;
  /** `true` once the `will-quit` sequence has started. */
  isQuitting: () => boolean;
  /** `app.quit()`. */
  quit: () => void;
  /** Writes the staged session metadata. Used only when the quit overruns. */
  flushSessionMetadataStores: () => Promise<void>;
  /** `app.exit(0)`. Used only when the quit overruns. */
  exit: () => void;
  /** Override for tests. Defaults to {@link readShutdownDelayMs}. */
  readDelayMs?: () => Promise<number>;
}

/**
 * How long logind waits for delay locks. When it cannot be read, the logind
 * default is used, which is too long for a host with a shorter limit.
 */
export function readShutdownDelayMs(): Promise<number> {
  return new Promise((resolve) => {
    const useDefault = (reason: string): void => {
      console.warn(
        `[Ptah Electron] Could not read the system shutdown delay (${reason}); ` +
          `assuming ${DEFAULT_SHUTDOWN_DELAY_MS} ms.`,
      );
      resolve(DEFAULT_SHUTDOWN_DELAY_MS);
    };
    try {
      execFile(
        'busctl',
        [
          '--system',
          'get-property',
          'org.freedesktop.login1',
          '/org/freedesktop/login1',
          'org.freedesktop.login1.Manager',
          'InhibitDelayMaxUSec',
        ],
        { timeout: DELAY_READ_TIMEOUT_MS, windowsHide: true },
        (error, stdout) => {
          if (error) return useDefault(error.message);
          const micros = /^t (\d+)\s*$/.exec(stdout);
          if (!micros) return useDefault('unexpected output');
          resolve(Math.min(Number(micros[1]) / 1000, MAX_SHUTDOWN_DELAY_MS));
        },
      );
    } catch (error: unknown) {
      // `spawn` can throw at once. A rejection here would remove the deadline.
      useDefault(error instanceof Error ? error.message : String(error));
    }
  });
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
 * Some quit budgets are longer than that. A quit that is still running shortly
 * before the limit is ended with a last metadata flush and `app.exit()`, which
 * is better than the abort that follows when logind stops waiting.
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

  // Read now, so that the shutdown does not have to wait for it.
  const delayMs = (deps.readDelayMs ?? readShutdownDelayMs)();
  let deadlineStarted = false;
  const onShutdown = (event: { preventDefault: () => void }): void => {
    event.preventDefault();
    // Once only: a repeated signal must not extend the deadline.
    if (!deadlineStarted) {
      deadlineStarted = true;
      void exitBeforeDelayEnds(deps, delayMs);
    }
    // A second `app.quit()` during a deferred quit ends the process before its
    // cleanup is done. The lock is held, so the running quit can finish.
    if (!deps.isQuitting()) deps.quit();
  };
  // Electron passes an event, but its typings declare no parameter.
  deps.powerMonitor.on('shutdown', onShutdown as () => void);
}

async function exitBeforeDelayEnds(
  deps: SystemShutdownQuitDeps,
  delayMs: Promise<number>,
): Promise<void> {
  const startedAt = performance.now();
  const limitMs = await delayMs;
  const remainingMs = Math.max(0, limitMs - (performance.now() - startedAt));
  // Less than the usual headroom when less than a second is left.
  const headroomMs = Math.min(SHUTDOWN_HEADROOM_MS, remainingMs / 2);
  await wait(remainingMs - headroomMs);

  console.warn(
    '[Ptah Electron] The quit overran the system shutdown delay; exiting now.',
  );
  try {
    await Promise.race([
      deps.flushSessionMetadataStores(),
      wait(headroomMs / 2),
    ]);
  } catch (error: unknown) {
    console.warn(
      '[Ptah Electron] Session metadata flush failed at system shutdown:',
      error instanceof Error ? error.message : String(error),
    );
  } finally {
    deps.exit();
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
