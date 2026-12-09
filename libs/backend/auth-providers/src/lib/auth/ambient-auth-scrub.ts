/**
 * The one remaining `process.env` write of the auth path (#1715, D-1).
 *
 * `AuthManager` used to delete the three Anthropic identity names from
 * `process.env` on every configure. That wipe function is gone (D-015), but
 * its protection is kept: a spawn that bypasses child-env composition and
 * inherits raw `process.env` must not inherit the user's own key. So the
 * names are deleted once, at startup, right after the ambient seed has
 * captured them — the seed stays their only source from then on.
 *
 * Deletes only names the seed holds, and never writes a value.
 */

import type { AmbientEnvSeed } from '@ptah-extension/agent-sdk';
import { PROVIDER_IDENTITY_ENV_VARS } from '@ptah-extension/shared';

export function scrubAmbientAuthFromProcessEnv(
  seed: Pick<AmbientEnvSeed, 'value'>,
  env: NodeJS.ProcessEnv = process.env,
): void {
  for (const name of PROVIDER_IDENTITY_ENV_VARS) {
    if (seed.value(name) !== undefined) delete env[name];
  }
}
