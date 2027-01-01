/**
 * Whether a desktop control grant is active, for code that cannot import the
 * host (the ACP mapper and approval adapter). The host binds the probe when it
 * binds the approval guard. Without a probe no grant is active.
 */
let probe: (() => boolean) | undefined;

/** Binds the probe; returns the function that removes it again. */
export function bindDesktopGrantActivityProbe(
  isActive: () => boolean,
): () => void {
  probe = isActive;
  return () => {
    if (probe === isActive) probe = undefined;
  };
}

/** True while a grant is active. A probe that throws counts as active. */
export function isDesktopGrantActive(): boolean {
  if (probe === undefined) return false;
  try {
    return probe();
  } catch {
    // degradation-audit: optional-capability - a probe that throws cannot rule
    // a grant out, so the caller hides values as it does during a grant.
    return true;
  }
}
