export const FALLBACK_TIMEOUT_MS = 8_000;
export const FALLBACK_CACHE_MS = 30_000;
export const FALLBACK_PARSE_BACKOFF_MS = 30 * 60_000;
export const FALLBACK_SHORT_BACKOFF_MS = 5 * 60_000;
/**
 * Backoff after the first timeout of a run key in this process. A cold CLI
 * start at app launch often times out once; a short wait lets the next read
 * retry soon. A repeat timeout (no success between) uses the short backoff.
 */
export const FALLBACK_COLD_TIMEOUT_BACKOFF_MS = 30_000;
export const FALLBACK_MAX_OUTPUT_BYTES = 64 * 1024;
export const FALLBACK_CLOSE_GRACE_MS = 500;
export const FALLBACK_TREE_KILL_TIMEOUT_MS = 2_000;
