/**
 * Fan a credential removal out to every live ambient capture (#1715, B9
 * follow-up; CodeRabbit Major on PR #1723).
 *
 * ## Why more than one target exists
 *
 * Since B14d (#1715, D-036) `AmbientEnvSeed` (`sharedAmbientEnvSeed()`) is
 * the only ambient capture: every chat, one-shot and lane child env, and
 * `AuthManager`'s strategy `envSnapshot`, read it. But the per-scope
 * `ProviderEnvResolver` caches resolutions built from it, and a cache hit
 * would keep handing a deleted credential out. So a removal must reach the
 * seed and the resolver cache both, and this is the one place that knows it
 * does.
 *
 * ## The defect this closes
 *
 * A host launched with `ANTHROPIC_API_KEY=K` has `K` in the seed. A removal
 * that reached only one target left the other serving `K`: the user deleted
 * the key and the next child still authenticated with it.
 *
 * Each target keeps its own semantics — credentials only, never a live
 * environment, recapture blocked rather than values deleted — so this class
 * adds no policy of its own. It must not: `ANTHROPIC_BASE_URL` is routing and
 * both targets deliberately refuse to forget it (O-7).
 */

import type { AmbientCredentialInvalidatorPort } from '@ptah-extension/auth-providers-tokens';
import type { ProviderAuthEnvVar } from '@ptah-extension/shared';

/**
 * An {@link AmbientCredentialInvalidatorPort} that forwards to several
 * others.
 *
 * Forwarding is unconditional and every target is called even if one throws,
 * because a half-applied removal is the leak this exists to prevent: a target
 * that failed to forget would keep serving the deleted credential while the
 * caller believed the removal had succeeded. The first error is re-thrown
 * after the fan-out so the caller still sees the failure.
 */
export class CompositeAmbientCredentialInvalidator
  implements AmbientCredentialInvalidatorPort
{
  private readonly targets: readonly AmbientCredentialInvalidatorPort[];

  constructor(...targets: readonly AmbientCredentialInvalidatorPort[]) {
    this.targets = targets;
  }

  forgetAmbientCredential(names: readonly ProviderAuthEnvVar[]): void {
    let firstError: unknown;
    for (const target of this.targets) {
      try {
        target.forgetAmbientCredential(names);
      } catch (error) {
        firstError ??= error;
      }
    }
    if (firstError !== undefined) throw firstError;
  }
}
