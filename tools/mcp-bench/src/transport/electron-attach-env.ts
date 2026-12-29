/**
 * The environment names of the Electron attach path.
 *
 * They live in their own module so the isolated launchers can strip them from
 * a child environment without importing `electron-host.ts`, which imports
 * `host-launcher.ts` (TASK_2026_2498). `electron-host.ts` re-exports both
 * names, so callers keep one import site.
 */

/** The URL of the running desktop app the bench attaches to. */
export const ELECTRON_URL_ENV = 'PTAH_BENCH_ELECTRON_URL';

/** The caller credential of that app, supplied by the operator. */
export const ELECTRON_TOKEN_ENV = 'PTAH_BENCH_ELECTRON_TOKEN';

/**
 * What no isolated child may inherit. A bench host and every agent it spawns
 * run on a throwaway home and mint their own credentials, so an attach
 * credential left in the runner's shell has no use there and must not travel.
 */
export const ATTACH_ENV_KEYS: readonly string[] = [
  ELECTRON_TOKEN_ENV,
  ELECTRON_URL_ENV,
];
