/**
 * Test-only push seam for the remote continuity harness (TASK_2026_2647).
 *
 * Unpackaged builds with `PTAH_E2E=1` and `PTAH_E2E_REMOTE_PUSH=1` expose
 * `globalThis.__ptahE2eRemotePush.send(message)`. It hands an invented host
 * push to `IpcBridge.sendToRenderer`, the same boundary that provider stream
 * events, questions and permission requests use, so the stream queue, the
 * desktop window and the remote client hub all see it. Packaged builds and
 * every launch without both flags install nothing.
 */
export const E2E_REMOTE_PUSH_GLOBAL = '__ptahE2eRemotePush';

export interface E2eRemotePushTarget {
  sendToRenderer(message: unknown): boolean;
}

export function shouldInstallE2eRemotePushHook(
  isPackaged: boolean,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return (
    isPackaged === false &&
    env['PTAH_E2E'] === '1' &&
    env['PTAH_E2E_REMOTE_PUSH'] === '1'
  );
}

export function installE2eRemotePushHook(
  target: E2eRemotePushTarget,
  isPackaged: boolean,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (!shouldInstallE2eRemotePushHook(isPackaged, env)) return false;
  (globalThis as Record<string, unknown>)[E2E_REMOTE_PUSH_GLOBAL] =
    Object.freeze({
      send: (message: unknown): boolean => target.sendToRenderer(message),
    });
  return true;
}
