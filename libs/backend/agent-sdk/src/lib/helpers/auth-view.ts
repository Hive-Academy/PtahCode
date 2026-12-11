/**
 * The auth projection of a composed child environment (#1715, B14a).
 *
 * A reader that decides something from "the auth env" (direct Anthropic or
 * not, which base URL, which tier model) must decide it from what the child
 * will actually run with, not from a value assembled some other way. That is
 * {@link composeChildEnv} with an empty host env: the ambient seed after the
 * withheld names are removed, then the scope's resolved vars.
 *
 * Going through `composeChildEnv` rather than re-merging by hand is the
 * point. A direct-Anthropic resolution declares no `ANTHROPIC_BASE_URL`, so
 * the user's own gateway arrives from the seed (O-7) and must be visible to
 * `isDirectAnthropic`. A third-party route withholds the user's own Anthropic
 * key, so the view must not show it either.
 */

import {
  AUTH_ENV_KEYS,
  type AuthEnv,
  type AuthEnvKey,
  type ResolvedProviderEnv,
} from '@ptah-extension/shared';
import type { AmbientEnvSeed } from './ambient-env-seed';
import { composeChildEnv } from './compose-child-env';

/**
 * The frozen `AuthEnv` view of the child env a scope runs with.
 *
 * Total: `resolved` was already validated by `createResolvedProviderEnv`.
 * On Windows a name is matched case-insensitively and reported under its
 * canonical `AuthEnv` spelling; `composeChildEnv` has already collapsed any
 * duplicate casings, so at most one value exists per name.
 */
export function authViewOf(
  seed: AmbientEnvSeed,
  resolved: ResolvedProviderEnv,
  platform: NodeJS.Platform = process.platform,
): Readonly<AuthEnv> {
  const child = composeChildEnv({}, seed, resolved, platform);
  const fold = (name: string) =>
    platform === 'win32' ? name.toUpperCase() : name;
  const canonical = new Map<string, AuthEnvKey>(
    AUTH_ENV_KEYS.map((key) => [fold(key), key]),
  );
  const view: AuthEnv = {};
  for (const [name, value] of Object.entries(child)) {
    const key = canonical.get(fold(name));
    if (key) view[key] = value;
  }
  return Object.freeze(view);
}
