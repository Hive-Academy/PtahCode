/**
 * Fan a credential removal out to every live ambient capture (#1715, B9
 * follow-up; CodeRabbit Major on PR #1723).
 *
 * ## Why more than one capture exists
 *
 * Two independent snapshots of the user's own provider environment are live
 * at once, on purpose, and each serves a different spawn path:
 *
 * - `AuthManager`'s `ambientAuthEnv` — three Anthropic names, read when a
 *   configuration rebuilds the shared `AuthEnv` carrier (chat / SDK).
 * - `AmbientEnvSeed` (`sharedAmbientEnvSeed()`) — the whole provider strip
 *   set, read when a CLI lane child's environment is composed.
 *
 * The second one only became reachable from production in B9, when
 * `cliLaneBaseEnv` started composing lane children from it. Before that it
 * was additive and unread, so binding the removal port straight to
 * `AuthManager` lost nothing.
 *
 * ## The defect this closes
 *
 * A host launched with `ANTHROPIC_API_KEY=K` has `K` in **both** captures.
 * `llm:removeApiKey('anthropic')` forgot it in `AuthManager` only, so the
 * seed kept handing `K` to every new opencode or pi child: the user deleted
 * the key and the next lane still authenticated with it.
 *
 * ## Why a fan-out rather than a re-point
 *
 * Re-pointing the port at the seed alone would close the lane leak and open
 * the chat one, because `AuthManager`'s capture is still what a configuration
 * reads. Both captures are live until B11/B12 collapse them into the
 * per-scope resolver; until then a removal has to reach both, and this is the
 * one place that knows it does.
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
