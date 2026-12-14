/**
 * Neutral contract for Codex usage import roots.
 *
 * It lives here, and not in `usage-analytics`, because both `auth-providers` (which produces the
 * roots) and `usage-analytics` (which consumes them) already depend on this library, while
 * `auth-providers` must never depend on `usage-analytics`. One declaration keeps the producer and
 * the consumer from drifting apart.
 */

/** A Codex usage root, resolved to exactly one account reference. */
export interface CodexImportRoot {
  /** Absolute path of the `sessions` directory to scan. */
  readonly root: string;
  /** Non-secret account reference. Legacy roots use `'ambient'`. */
  readonly accountRef: string;
  readonly routeFingerprint: string;
  /**
   * Canonical home that owns `root`. A reader revalidates a cached root by recomputing the route
   * fingerprint of this path. Absent on a legacy payload, which is then not revalidated.
   */
  readonly homePath?: string;
}

/**
 * Whether a root listing covered every account history the host knows about.
 *
 * `'partial'` means at least one root was omitted, truncated, dropped or left stale, so a pass built
 * from this listing must not be reported as complete and must not advance a provider watermark.
 */
export type CodexImportCoverage = 'complete' | 'partial';

/** The result of listing Codex usage roots: the roots plus how complete that list is. */
export interface CodexRootListing {
  readonly roots: readonly CodexImportRoot[];
  readonly coverage: CodexImportCoverage;
}
