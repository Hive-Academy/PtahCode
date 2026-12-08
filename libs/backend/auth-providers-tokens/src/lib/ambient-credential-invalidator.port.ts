/**
 * Invalidation of ambient (shell-supplied) provider credentials.
 *
 * `AuthManager` captures `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` /
 * `ANTHROPIC_BASE_URL` once, before its first clean-slate wipe, and reuses
 * that capture for every later configuration so a refresh or provider switch
 * keeps working. A credential-removal path therefore has to say explicitly
 * that a credential is gone: deleting the live variable and the stored slots
 * does not reach the capture, and without this the next configuration would
 * authenticate from the key the user just removed (GitHub issue #1715).
 *
 * This is a port, not the manager: a shared RPC-handler library depends on
 * this narrow contract and its token rather than on `AuthManager` itself, so
 * the handler libraries keep no dependency on the auth implementation and no
 * host has to order its composition phases around one.
 */

import type { ProviderAuthEnvVar } from '@ptah-extension/shared';

export interface AmbientCredentialInvalidatorPort {
  /**
   * Drop the named ambient credentials, so no later configuration can
   * resurrect them. The removal is permanent for the life of the process.
   *
   * Takes credential variables only. `ANTHROPIC_BASE_URL` is routing rather
   * than a credential, and an ordinary refresh must keep the whole capture.
   */
  forgetAmbientCredential(names: readonly ProviderAuthEnvVar[]): void;
}
