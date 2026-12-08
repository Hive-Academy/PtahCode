/**
 * Path-containment predicate — the single source of truth for "is this path
 * inside one of these authorized roots?".
 *
 * The POLICY (which roots are authorized) is decided by the caller, which owns
 * workspace discovery; the MECHANISM (lexical containment of a candidate within
 * that root set) lives here as a pure function so any sink can re-validate a
 * caller-supplied path WITHOUT taking a dependency on workspace state
 * (TASK_2026_191 F4). `isAuthorizedWorkspace` in `rpc-handlers` is the
 * RPC-boundary consumer.
 *
 * Pure and `process.platform`-aware — like `workspace-path-guards.ts` in this
 * directory. Not a port: no `PLATFORM_TOKENS` entry, no adapter.
 */

import * as path from 'path';

/**
 * Canonicalize a path for lexical containment comparison:
 * resolve with the TARGET platform's path rules → (win32 only) forward-slashes
 * and lowercase → strip trailing slash.
 *
 * win32: `path.win32` resolves both separators. POSIX: `legacy` rewrites `\`
 * to `/` first (tolerant reading); otherwise `\` stays a file-name character
 * as `fs` sees it. `isContainedIn` requires both readings to agree
 * (TASK_2026_2424): the legacy reading alone made `/ws/a\b/../../x` look like
 * `/ws/x` (inside) while `fs` opens `/x`.
 *
 * LEXICAL ONLY (TASK_2026_191 F1): uses `path.resolve`, NOT `fs.realpath`, so a
 * junction/symlink inside an authorized root that points outward passes
 * containment. Deliberately accepted, not a defect: `realpath` would add a
 * filesystem call, throw on a not-yet-existing path, and make this predicate
 * impure — the same trade-off TASK_2026_174 used to exclude it.
 *
 * Case fold is win32-ONLY (TASK_2026_191 F2): folding case unconditionally would
 * let `/WORKSPACE/x` match an authorized `/workspace` on a case-sensitive
 * filesystem. Mirrors `normalize` in `workspace-path-guards.ts`.
 */
function normalize(
  p: string,
  platform: NodeJS.Platform,
  legacy = false,
): string {
  if (platform === 'win32') {
    return path.win32
      .resolve(p)
      .replace(/\\/g, '/')
      .toLowerCase()
      .replace(/\/+$/, '');
  }
  // POSIX host reading: `\` is a file-name character. Legacy reading: `\` is
  // rewritten to `/` first — the tolerant form persisted keys and drifted
  // inputs (JSON round-trips, Windows-origin strings) still rely on.
  const input = legacy ? p.replace(/\\/g, '/') : p;
  return path.posix.resolve(input).replace(/\/+$/, '');
}

function containedUnder(
  candidate: string,
  base: string,
  platform: NodeJS.Platform,
  legacy: boolean,
): boolean {
  const target = normalize(candidate, platform, legacy);
  const root = normalize(base, platform, legacy);
  return target === root || target.startsWith(root + '/');
}

/**
 * Whether `candidate` is equal to, or a descendant of, `base`. The separator
 * boundary check (`base + '/'`) prevents `/foo/bar` from matching the sibling
 * `/foo/barbaz`.
 *
 * "Both must agree" (TASK_2026_2424): on win32 both separators are real, so one
 * reading suffices. On POSIX the candidate must be inside the root under the
 * legacy reading AND the host reading, so `/ws/a/../../private` (host:
 * `/private`) is refused while drift-tolerant inputs that stay inside under
 * both readings are kept.
 */
function isContainedIn(
  candidate: string,
  base: string,
  platform: NodeJS.Platform,
): boolean {
  if (platform === 'win32')
    return containedUnder(candidate, base, platform, false);
  return (
    containedUnder(candidate, base, platform, true) &&
    containedUnder(candidate, base, platform, false)
  );
}

/**
 * Whether `candidate` is contained within ANY of `roots` (equal to a root or a
 * descendant of one). Fail-closed: an empty/falsy `candidate` or an empty
 * `roots` set returns `false`.
 *
 * @param candidate The path to test.
 * @param roots     The authorized root set, decided by the caller (for
 *                  `isAuthorizedWorkspace`, the open workspace folders).
 * @param platform  Node platform string; defaults to `process.platform` so tests
 *                  can drive it explicitly and stay OS-independent.
 */
export function isPathWithinRoots(
  candidate: string,
  roots: readonly string[],
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!candidate) return false;
  if (!roots || roots.length === 0) return false;
  return roots.some(
    (root) => !!root && isContainedIn(candidate, root, platform),
  );
}
