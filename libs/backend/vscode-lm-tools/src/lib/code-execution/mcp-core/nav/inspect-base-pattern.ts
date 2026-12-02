/**
 * Git ref accepted as `ptah_inspect` git `base`: 1-200 characters from
 * `[A-Za-z0-9._/-]`, never starting with a hyphen (so it cannot be read as a
 * git option). The advertised schema and the server-side Zod check both use
 * this source. It has no lookaround and no `\p{...}` class, so RE2-based
 * clients (Go, e.g. antigravity) accept the published tool schema.
 *
 * Kept in a leaf module so the tool-description builder can import it
 * without importing the inspect handler.
 */
export const INSPECT_GIT_BASE_PATTERN_SOURCE =
  '^[A-Za-z0-9._/][A-Za-z0-9._/-]{0,199}$';

export const INSPECT_GIT_BASE_PATTERN = new RegExp(
  INSPECT_GIT_BASE_PATTERN_SOURCE,
);
