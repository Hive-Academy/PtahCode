/**
 * Host-wide gate for the Codex session processes.
 *
 * The host binds one check. It runs right before each Codex App Server
 * process starts (a lane open, a catalog read, a history read, a respawn, the
 * account probe, the login client) and before the usage service and the
 * `codex login` service spawn. A throw stops the spawn. With no check bound,
 * every spawn passes.
 *
 * Not gated: the start-up probes of the executable selection, which run
 * `codex --version` and the `app-server` API-capability check. They open no
 * session and send no turn.
 */

let gate: (() => void) | undefined;

/** Errors thrown by the bound check. They must survive every rewrap. */
const refusals = new WeakSet<object>();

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

/**
 * Runs the bound check.
 * @throws the error of the bound check. It is recorded, so that
 * `isCodexSpawnRefusal` can tell it from a process failure.
 */
export function assertCodexSpawnAllowed(): void {
  try {
    gate?.();
  } catch (error: unknown) {
    const refusal =
      error instanceof Error ? error : new Error('Codex spawn refused');
    refusals.add(refusal);
    throw refusal;
  }
}

/** True for an error that the bound check threw. Callers pass it on unchanged. */
export function isCodexSpawnRefusal(error: unknown): error is Error {
  return typeof error === 'object' && error !== null && refusals.has(error);
}
