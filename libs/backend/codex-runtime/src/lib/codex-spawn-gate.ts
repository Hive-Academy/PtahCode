/**
 * Host-wide gate for the Codex App Server process spawn.
 *
 * The host binds one check, and `CodexRuntime` runs it right before every
 * process it spawns: a lane open, a model catalog read, a history read and a
 * respawn. A throw stops the spawn. With no check bound, every spawn passes.
 */

let gate: (() => void) | undefined;

/**
 * Binds the check of the host. Returns the release function, which unbinds
 * the check only while it is still the bound one.
 */
export function bindCodexSpawnGate(check: () => void): () => void {
  gate = check;
  return () => {
    if (gate === check) gate = undefined;
  };
}

/** Runs the bound check. @throws whatever the bound check throws. */
export function assertCodexSpawnAllowed(): void {
  gate?.();
}
