/**
 * The captured ambient provider environment (#1715, batch B2 companion
 * artifact; O-1b/O-1c as decided at Gate 2, D-014 + D-017).
 *
 * ## What this is for
 *
 * The redesign composes every ambient child environment in three steps:
 *
 * ```
 * base    = delete(hostEnv, providerEnvStripSet())     // 1
 * ambient = pick(ambientSeed, providerEnvStripSet())   // 2
 * child   = { ...base, ...ambient, ...resolve(scope).vars }  // 3
 * ```
 *
 * Step 1 removes **every** provider name, including the user's own. Step 2
 * puts the user's own values back. This class is the only legitimate source
 * for step 2, and the reason is narrow and load-bearing:
 *
 * > **The seed is the only thing that can distinguish "the user exported
 * > this" from "Ptah wrote this".**
 *
 * Reading live `process.env` at step 2 would re-admit exactly what step 1
 * removed and silently reinstate the bug #1715 is about. This is the single
 * most defect-prone line in the design, which is why the seed is a type of
 * its own rather than a `Record` passed around.
 *
 * ## Why capturing early is sound
 *
 * The capture is purely shell-provided only because nothing has written a
 * provider variable to `process.env` before it happens. Verified against the
 * merged `#1719` tree: the only production writes of a provider auth/routing
 * global are in the three strategies (`api-key.strategy.ts:431-433`,
 * `local-native.strategy.ts:143-144`, `local-proxy.strategy.ts:91-92`), the
 * sole production caller of `strategy.configure()` is
 * `AuthManager.doConfigureAuthentication` (`auth-manager.ts:346`), and that
 * method captures at `:307` — before `clearAllAuthEnvVars()` at `:309` and
 * before the strategy runs.
 *
 * **Any change that writes a provider global earlier than the first capture
 * breaks the provenance reasoning, not merely the leak.** That is the hard
 * constraint the rest of this plan rests on.
 *
 * ## Relationship to `AuthManager`'s own capture
 *
 * `AuthManager.captureAmbientAuthEnv()` (merged in #1719) is the same idea
 * over a 3-name key space. This class is its generalisation to the whole
 * strip set, which D-017 requires: a registry-derived strip set paired with a
 * 3-name seed would silently delete every third-party ambient key — the
 * capability the user explicitly refused to remove (O-5).
 *
 * Since #1715 B14d this class is the only ambient capture: `AuthManager`
 * reads its strategies' `envSnapshot` from here, and the
 * `AMBIENT_CREDENTIAL_INVALIDATOR` fan-out reaches this seed and the per-scope
 * resolver cache only. This class implements that port so the wiring is
 * type-checked rather than hoped for.
 */

import type { AmbientCredentialInvalidatorPort } from '@ptah-extension/auth-providers-tokens';
import { ANTHROPIC_ROUTING_ENV_VAR } from '@ptah-extension/shared';
import { providerEnvStripSet } from './host-env-allowlist';

/**
 * A startup-scoped, capture-once snapshot of the user's own provider
 * environment.
 *
 * Implements {@link AmbientCredentialInvalidatorPort} so the credential
 * removal paths can be re-pointed here without changing their code. The port
 * declares the narrower `ProviderAuthEnvVar[]`; this accepts any name, which
 * is a valid implementation (a parameter may be widened) and is what the
 * widened key space needs.
 */
export class AmbientEnvSeed implements AmbientCredentialInvalidatorPort {
  private captured: Readonly<Record<string, string>> | null = null;

  /**
   * Names whose ambient value must never be handed out again, even though it
   * was captured. Held separately from {@link captured} so a removal works
   * whether or not the capture has happened yet.
   */
  private readonly forgotten = new Set<string>();

  /**
   * @param hostEnv the environment to capture from. Injected for tests; in
   * production this is `process.env` and is read **once**.
   * @param platform drives case folding, as elsewhere in this module group.
   */
  constructor(
    private readonly hostEnv: NodeJS.ProcessEnv = process.env,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  /**
   * Capture now, if it has not happened yet.
   *
   * Call this as early in host startup as possible — the guarantee is only as
   * good as the capture being earlier than any provider write. Idempotent, so
   * calling it from several bootstrap paths is safe.
   */
  capture(): void {
    this.captured ??= this.snapshot();
  }

  /**
   * The user's own provider values, as a fresh copy.
   *
   * Captures on first use, mirroring `AuthManager.captureAmbientAuthEnv`'s
   * `??=`, so a consumer that runs before {@link capture} still gets ambient
   * rather than post-write values. Forgotten names are excluded.
   */
  values(): Record<string, string> {
    this.capture();
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(this.captured ?? {})) {
      if (this.forgotten.has(this.fold(key))) continue;
      out[key] = value;
    }
    return out;
  }

  /**
   * Drop the named ambient credentials so no later composition can resurrect
   * them, and block a future capture from picking them up again.
   *
   * Semantics preserved verbatim from #1715's merged hotfix
   * (`auth-manager.ts:457-489`), because a removal that only cleared the live
   * variable left a host launched with `ANTHROPIC_API_KEY=K` still
   * authenticating from `K` after the user deleted the key:
   *
   * - **Touches the capture only, never any live environment or `AuthEnv`.**
   *   Several providers share `ANTHROPIC_AUTH_TOKEN`, so the variable named
   *   for the provider being removed can hold the stored key of a
   *   *different*, currently configured provider. Deleting it live would
   *   strip an active credential with nothing left to reconfigure it.
   *   Blocking recapture is sufficient: the next configuration rebuilds from
   *   the snapshot this removal has already been applied to.
   * - **Credentials only.** `ANTHROPIC_BASE_URL` is routing, not a
   *   credential, and an ordinary refresh or provider switch must keep the
   *   whole snapshot. The port's own type excludes it; this runtime guard
   *   keeps that true for the widened key space too, where the type cannot.
   */
  forgetAmbientCredential(names: readonly string[]): void {
    for (const name of names) {
      if (this.fold(name) === this.fold(ANTHROPIC_ROUTING_ENV_VAR)) continue;
      this.forgotten.add(this.fold(name));
    }
  }

  /**
   * One ambient value by name, case-folded as on this platform, or
   * `undefined` when the user did not export it or has since removed it.
   */
  value(name: string): string | undefined {
    const wanted = this.fold(name);
    for (const [key, value] of Object.entries(this.values())) {
      if (this.fold(key) === wanted) return value;
    }
    return undefined;
  }

  /** Whether a name has been forgotten. For diagnostics and tests. */
  isForgotten(name: string): boolean {
    return this.forgotten.has(this.fold(name));
  }

  private snapshot(): Readonly<Record<string, string>> {
    const strip = providerEnvStripSet(this.platform);
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(this.hostEnv)) {
      if (value === undefined) continue;
      if (!strip.has(this.fold(key))) continue;
      out[key] = value;
    }
    return Object.freeze(out);
  }

  private fold(name: string): string {
    return this.platform === 'win32' ? name.toUpperCase() : name;
  }
}

/** The one process-wide seed. See {@link sharedAmbientEnvSeed}. */
let processSeed: AmbientEnvSeed | null = null;

/**
 * The process-wide ambient seed, captured on first call.
 *
 * **Use this rather than `new AmbientEnvSeed()` in any host wiring.** The
 * capture is only trustworthy if it happens before Ptah writes a provider
 * variable, and a *second* capture later in the same process would pick up
 * precisely those writes — reinstating the provenance bug this class exists
 * to prevent.
 *
 * That is not hypothetical: `registerAuthProvidersServices` runs once per
 * container, and `cli-engine/container.ts` builds a container per run, so a
 * benchmark or test process that registers twice would get a second seed
 * built from an environment the strategies had already written to
 * (`api-key.strategy.ts:431`, `local-native.strategy.ts:143`,
 * `local-proxy.strategy.ts:91`).
 *
 * Module-level state is the point: it must outlive any one container.
 */
export function sharedAmbientEnvSeed(): AmbientEnvSeed {
  if (!processSeed) {
    processSeed = new AmbientEnvSeed();
    processSeed.capture();
  }
  return processSeed;
}

/**
 * Drop the process-wide seed. **Tests only** — a test that needs a clean
 * capture calls this in `beforeEach`. Calling it in production would allow
 * exactly the late re-capture the shared accessor prevents.
 */
export function resetSharedAmbientEnvSeedForTests(): void {
  processSeed = null;
}
